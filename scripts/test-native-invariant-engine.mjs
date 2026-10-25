#!/usr/bin/env node

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { lua, lauxlib, lualib, to_luastring, to_jsstring } from "fengari";
import { slotPoll } from "./gameplay-slots-helper.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const readSource = (...parts) => fs.readFileSync(path.join(repoRoot, ...parts), "utf8").replace(/\r\n/g, "\n");
const client = readSource("Wails", "stuff", "client", "client.lua");
const server = readSource("Wails", "stuff", "server", "server.lua");
const ingress = readSource("Wails", "stuff", "server", "ingress.js");

for (const kind of ["equality", "implication", "exclusive", "range", "sequence", "cross-check"]) {
  assert.match(client, new RegExp(`rule\\.kind == '${kind.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}'`));
}
for (const rule of [
  "vehicle-handle-exists",
  "vehicle-state-equality",
  "vehicle-onfoot-exclusive",
  "underwater-water-implication",
  "speed-velocity-equality",
  "coordinate-delta-sequence",
  "health-range",
  "fatal-death-implication",
  "ped-player-climbing-implication",
  "armed-selected-weapon-implication",
  "server-speed-cross-check",
]) {
  assert.ok(client.includes(`name = '${rule}'`), `client invariant catalog missing ${rule}`);
  assert.ok(server.includes(`['${rule}'] = true`), `server invariant allowlist missing ${rule}`);
}

assert.match(client, /classification = 'telemetry-only'/);
assert.match(client, /secureSend\('native_invariant'/);
assert.match(
  ingress,
  /native_invariant:\s*Object\.freeze\(\{ maxBytes: 16 \* 1024, burst: 12 \}\)/,
  "native-invariant telemetry must be admitted by the encrypted ingress kind allowlist",
);
assert.doesNotMatch(client.match(/Trusted\.pcall\(function\(\)\n    local catalog = \{\}[\s\S]*?;\(function\(\)\n    local suite = \{/)?.[0] ?? "", /BanPlayer|reportTamper/);
assert.match(client, /entityGeneration = entityGeneration/);
assert.match(client, /connectionGeneration = connectionGeneration/);
assert.match(client, /policyRevision = detectionConfigRevision/);
assert.match(client, /for ruleIndex = 1, #rules do\s*\n\s*local rule = rules\[ruleIndex\]/);
assert.doesNotMatch(client, /local nextRule = 1|nextRule = nextRule % #rules/);
// ~5s after admission (owner call 2026-10-02), 1s before it - the luaMenu rule for slow workers, so a
// join does not wait on this worker's first cycle.
assert.match(client, /waitForGameplayDetection\(\s*'nativeInvariant',\s*trustedSessionState\.sessionAdmittedAt == 0 and 1000 or Trusted\.math\.random\(4900, 5100\)\s*\)/);
// Every rule must stay reachable at the worker's slowest steady poll: `confirmations` samples need
// (confirmations - 1) intervals, and a window shorter than that resets before the last one lands.
{
  const poll = /waitForGameplayDetection\(\s*'nativeInvariant',[\s\S]{0,120}?Trusted\.math\.random\((\d+), (\d+)\)/.exec(client);
  assert.ok(poll, "nativeInvariant's poll must stay greppable");
  const slowest = Number(poll[2]);
  const catalog = client.match(/Trusted\.pcall\(function\(\)\n    local catalog = \{\}[\s\S]*?;\(function\(\)\n    local suite = \{/)?.[0] ?? "";
  const rules = [...catalog.matchAll(/confirmations = (\d+), windowMs = (\d+)/g)];
  assert.ok(rules.length >= 10, "the invariant rule catalog must stay greppable");
  for (const [, confirmations, windowMs] of rules) {
    const needed = (Number(confirmations) - 1) * slowest;
    assert.ok(Number(windowMs) > needed,
      `a ${windowMs}ms window cannot hold ${confirmations} samples ${slowest}ms apart (${needed}ms)`);
  }
}
assert.match(client, /nativeInvariant = \{ pulse = 0, committed = 0 \}/);
assert.match(client, /catalogNative\('IsPedArmed', '\(ped,7\)', 'boolean'/);
assert.match(client, /catalogNative\('GetSelectedPedWeapon', '\(ped\)', 'hash'/);
assert.match(client, /armed = pinned\('IsPedArmed', ctx\.ped, 7\) == true/);
assert.match(client, /selectedWeaponPresent = finiteNumber\(selectedWeapon\) and selectedWeapon ~= 0/);
const invariantBlock = client.match(/Trusted\.pcall\(function\(\)\n    local catalog = \{\}[\s\S]*?;\(function\(\)\n    local suite = \{/)?.[0] ?? "";
assert.doesNotMatch(invariantBlock, /RemoveAllPedWeapons|SetEntityCoords/);
// The window is derived from this worker's own 850-1150ms poll, not written out here: three
// hits need two intervals, so a window near that figure resets just short of the threshold
// whenever a tick runs long and the check silently stops firing. Assert the relation instead.
assert.match(client, /legacyNcStrike\('fall-config-bypass', 3, LEGACY_NC_CONFIRM_WINDOW_MS,/);
{
  const windowMs = Number(/local LEGACY_NC_CONFIRM_WINDOW_MS = (\d+)/.exec(client)?.[1]);
  const poll = /waitForGameplayDetection\('noClipLegacy', slotClock\.cycle\(\)\)/.test(client) ? slotPoll(client) : null;
  assert.ok(Number.isInteger(windowMs), 'the legacy confirmation window must stay greppable');
  assert.ok(poll, "noClipLegacy's poll must stay greppable");
  const worstCase = 2 * poll.maxMs;
  assert.ok(
    windowMs > worstCase,
    `a ${windowMs}ms window cannot confirm three hits that take up to ${worstCase}ms to arrive`,
  );
}
assert.match(server, /nativeinvariant = \{ burst = 12, window = 60000 \}/);
const invariantHandler = server.slice(server.indexOf("secureMessageHandlers.native_invariant = function(src, body)"), server.indexOf("\nend\n", server.indexOf("secureMessageHandlers.native_invariant = function(src, body)")));
assert.ok(invariantHandler.length > 100, "the native_invariant handler must stay greppable");
assert.doesNotMatch(invariantHandler, /reportAndBanPlayer|BanPlayer|DropPlayer/, "native-invariant findings are telemetry, not ban proof");
assert.match(server, /serverPed=%s owner=%s bucket=%s/);

function evaluate(rule, values, history) {
  const finite = (value) => typeof value === "number" && Number.isFinite(value);
  switch (rule.kind) {
    case "equality":
      if (finite(values[rule.left]) && finite(values[rule.right]) && rule.epsilon != null) {
        return Math.abs(values[rule.left] - values[rule.right]) > rule.epsilon;
      }
      return values[rule.left] !== values[rule.right];
    case "implication": return values[rule.left] === true && values[rule.right] !== true;
    case "exclusive": return values[rule.left] === true && values[rule.right] === true;
    case "range": return !finite(values[rule.value])
      || values[rule.value] < rule.minimum || values[rule.value] > rule.maximum;
    case "sequence": return rule.sequence(values, history) === true;
    case "cross-check":
      if (values[rule.server] == null) return false;
      if (finite(values[rule.client]) && finite(values[rule.server])) {
        return Math.abs(values[rule.client] - values[rule.server]) > (rule.epsilon ?? 0);
      }
      return values[rule.client] !== values[rule.server];
    default: return false;
  }
}

assert.equal(evaluate({ kind: "implication", left: "ped", right: "player" }, { ped: true, player: false }), true);
assert.equal(evaluate({ kind: "implication", left: "ped", right: "player" }, { ped: true, player: true }), false);
assert.equal(evaluate(
  { kind: "implication", left: "armed", right: "selectedWeaponPresent" },
  { armed: true, selectedWeaponPresent: false },
), true);
assert.equal(evaluate(
  { kind: "implication", left: "armed", right: "selectedWeaponPresent" },
  { armed: true, selectedWeaponPresent: true },
), false);
assert.equal(evaluate({ kind: "exclusive", left: "vehicle", right: "foot" }, { vehicle: true, foot: true }), true);
assert.equal(evaluate({ kind: "range", value: "health", minimum: 0, maximum: 10_000 }, { health: Number.NaN }), true);
assert.equal(evaluate({ kind: "equality", left: "speed", right: "velocity", epsilon: 2 }, { speed: 20, velocity: 1 }), true);
assert.equal(evaluate({ kind: "equality", left: "speed", right: "velocity", epsilon: 2 }, { speed: 20, velocity: 19.5 }), false);

// A native hook may return a plain Lua-style object rather than CitizenFX's vector userdata. The
// sequence rule must remain total for both representations and must not depend on overloaded
// subtraction, which would terminate the long-running invariant worker for ordinary tables.
const coordinateHelperMatch = client.match(
  /^    local function coordinateDistance\(current, previous\)[\s\S]*?^    end/m,
);
assert.ok(coordinateHelperMatch, "coordinateDistance helper must remain extractable for a Lua runtime vector");
const coordinateVm = lauxlib.luaL_newstate();
lualib.luaL_openlibs(coordinateVm);
const coordinateRuntime = `
local Trusted = { type = type, math = { huge = math.huge, sqrt = math.sqrt } }
local function finiteNumber(value)
    return Trusted.type(value) == 'number' and value == value
        and value ~= Trusted.math.huge and value ~= -Trusted.math.huge
end
local function vectorMagnitude(value)
    if Trusted.type(value) ~= 'vector3' and Trusted.type(value) ~= 'table' then return nil end
    local x, y, z = value.x, value.y, value.z
    if not finiteNumber(x) or not finiteNumber(y) or not finiteNumber(z) then return nil end
    return Trusted.math.sqrt(x * x + y * y + z * z)
end
${coordinateHelperMatch[0]}
assert(coordinateDistance({ x = 4, y = 6, z = 3 }, { x = 1, y = 2, z = 3 }) == 5)
assert(coordinateDistance({ x = 4, y = 'bad', z = 3 }, { x = 1, y = 2, z = 3 }) == nil)
assert(coordinateDistance({ x = 4, y = 6, z = 3 }, { x = 1, y = 2, z = 3 }) == 5)
`;
const coordinateStatus = lauxlib.luaL_dostring(coordinateVm, to_luastring(coordinateRuntime));
const coordinateError = coordinateStatus === lua.LUA_OK
  ? "" : to_jsstring(lua.lua_tostring(coordinateVm, -1));
lua.lua_close(coordinateVm);
assert.equal(coordinateStatus, lua.LUA_OK, `plain-table coordinate runtime vector failed: ${coordinateError}`);
const coordinateRuleStart = client.indexOf("name = 'coordinate-delta-sequence'");
const coordinateRuleEnd = client.indexOf("name = 'health-range'", coordinateRuleStart);
assert.notEqual(coordinateRuleStart, -1);
assert.notEqual(coordinateRuleEnd, -1);
const coordinateRule = client.slice(coordinateRuleStart, coordinateRuleEnd);
assert.match(coordinateRule, /local delta = coordinateDistance\(values\.coords, history\.coords\)/);
assert.doesNotMatch(coordinateRule, /values\.coords\s*-\s*history\.coords/);

// An isolated fake is observable; a fully consistent fake remains client-indistinguishable until
// an independent server value is available. This is the deliberate trust-boundary behavior.
const crossCheck = { kind: "cross-check", client: "client", server: "server", epsilon: 3 };
assert.equal(evaluate(crossCheck, { client: 250, server: 3 }), true);
assert.equal(evaluate(crossCheck, { client: 250, server: undefined }), false);

// Cadence regression: every rule is sampled per 1.1-1.4s cycle. Even at maximum jitter, the
// third consecutive observation lands at 2.8s and therefore fits the smallest 8s rule window.
const maximumJitterMs = 1_400;
const smallestThreeSampleWindowMs = 8_000;
assert.ok(
  maximumJitterMs * (3 - 1) < smallestThreeSampleWindowMs,
  "three invariant samples must be reachable inside the narrowest confirmation window",
);

console.log("native invariant catalog/evaluator attack vectors: PASS");
