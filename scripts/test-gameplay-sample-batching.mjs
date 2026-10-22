// Gameplay sample batching (client.lua): aimBot, freeCam and internalCheat take several samples per
// gameplay fence cycle instead of committing one cycle per sample. Two properties must hold, and
// both fail silently if they drift:
//
//  1. Every yield between two samples of a batch is a resumeOnly crossing of the fence
//     (`waitForGameplayDetection(name, ms, true)`), never a raw Citizen.Wait. The post-yield fence is
//     what repairs a swapped worker local before the next sample reads it (the TOCTOU path the
//     inline legacy authority vector in test-wails-security.mjs exercises). A raw wait inside a
//     batch would let one forged cell live for the rest of the batch without any finding.
//  2. A batch ends inside GAMEPLAY_SAMPLE_BATCH_MS and the budget stays far below the server's
//     30s gameplay-pulse stall window, so each worker still proves a cycle about once a second.
import assert from "node:assert/strict";
import fs from "node:fs";

const client = fs
  .readFileSync(new URL("../Wails/stuff/client/client.lua", import.meta.url), "utf8")
  .replace(/\r\n/g, "\n");
const server = fs
  .readFileSync(new URL("../Wails/stuff/server/server.lua", import.meta.url), "utf8")
  .replace(/\r\n/g, "\n");

const budgetMatch = client.match(/^Trusted\.GAMEPLAY_SAMPLE_BATCH_MS = (\d+)$/m);
assert.ok(budgetMatch, "GAMEPLAY_SAMPLE_BATCH_MS must be a literal on Trusted");
const budgetMs = Number(budgetMatch[1]);
const stallMatch = server.match(/^local HEARTBEAT_FAST_SECURITY_PULSE_TIMEOUT_MS = (\d+)$/m);
assert.ok(stallMatch, "could not read HEARTBEAT_FAST_SECURITY_PULSE_TIMEOUT_MS");
const stallMs = Number(stallMatch[1]);
assert.ok(budgetMs >= 250, "a batch budget below the slowest sample interval would never batch");
assert.ok(
  budgetMs * 10 <= stallMs,
  `GAMEPLAY_SAMPLE_BATCH_MS (${budgetMs}) must stay an order of magnitude inside the server's gameplay pulse stall window (${stallMs})`,
);

function workerBlock(name, endMarker) {
  const end = client.indexOf(endMarker);
  assert.ok(end > 0, `${name} worker end not found`);
  const start = client.lastIndexOf("threadRuntime.create(", end);
  assert.ok(start > 0 && start < end, `${name} worker start not found`);
  return client.slice(start, end + endMarker.length);
}

const workers = [
  ["aimBot", workerBlock("aimBot", "    end, 'aimBot')")],
  ["freeCam", workerBlock("freeCam", "        end, 'freeCam')")],
  ["internalCheat", workerBlock("internalCheat", "        end, 'internalCheat')")],
];

for (const [name, block] of workers) {
  // Exactly one fresh cycle per batch, opened at the top of the loop.
  const fresh = block.match(new RegExp(`waitForGameplayDetection\\(\\s*'${name}',[^)]*?\\)`, "g")) || [];
  const resume = block.match(new RegExp(`waitForGameplayDetection\\('${name}', nextWaitMs, true\\)`, "g")) || [];
  assert.equal(resume.length, 1, `${name}: the in-batch wait must be a resumeOnly fence crossing`);
  assert.equal(fresh.length - resume.length, 1, `${name}: exactly one fresh fence cycle per batch`);
  assert.equal(
    (block.match(new RegExp(`commitGameplayDetection\\('${name}'`, "g")) || []).length,
    1,
    `${name}: exactly one commit per batch`,
  );
  // No raw yield inside the batch. aimBot keeps its disabled back-off, which happens only after the
  // batch has committed - exactly as it did before batching.
  const rawWaits = block.match(/Trusted\.Citizen\.Wait\(/g) || [];
  if (name === "aimBot") {
    assert.equal(rawWaits.length, 1, "aimBot: only the post-commit disabled back-off may wait raw");
    assert.match(
      block,
      /commitGameplayDetection\('aimBot', cycleOk, cycleError\)[\s\S]*if not aimBotActive then Trusted\.Citizen\.Wait\(9000\) end/,
    );
  } else {
    assert.equal(rawWaits.length, 0, `${name}: no raw Citizen.Wait inside the worker`);
  }
  // The batch is bounded by the shared budget, measured from the batch start.
  assert.match(
    block,
    /\((?:native\('GetGameTimer', 0\)|nowMs) - batchStartedAt\) % 4294967296 \+ nextWaitMs\s*\n\s*> Trusted\.GAMEPLAY_SAMPLE_BATCH_MS/,
    `${name}: the batch must end inside GAMEPLAY_SAMPLE_BATCH_MS (wrap-safe)`,
  );
  // A failed sample ends the batch before anything else runs, so the commit reports it.
  assert.match(block, /if not cycleOk/, `${name}: a failed sample must end the batch`);
}

// The sample spacing inside a batch is the spacing the worker used before batching.
assert.match(
  workers[0][1],
  /local nextWaitMs = aimIntervalFast and Trusted\.math\.random\(75, 135\)\s*\n\s*or Trusted\.math\.random\(900, 1100\)/,
);
assert.match(workers[0][1], /aimIntervalFast = aimPollFast\s*\n\s*local nextWaitMs/);
assert.match(workers[1][1], /local nextWaitMs = Trusted\.math\.random\(FC\.pollMinMs, FC\.pollMaxMs\)/);
assert.match(workers[2][1], /local nextWaitMs = IC\.owned and IC\.openPollMs or IC\.pollMs/);

console.log(
  `Gameplay sample batching: PASS (3 workers; resumeOnly in-batch waits, one commit per batch, ${budgetMs}ms budget vs ${stallMs}ms stall window)`,
);
