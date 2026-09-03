// Contracts for the split Lua sources under Wails/main/ and the assembler in front of the build.
//
// The split is only safe because assembling the parts reproduces the two shipped chunks
// byte-for-byte. Everything here defends that claim, and every checker gets a negative control -
// a gate that cannot fail proves nothing, and this one guards the file the whole anticheat is.
import assert from "node:assert";
import fs from "node:fs";
import path from "node:path";
import {
  REPO, MAIN, readOrder, listPartsOnDisk, findManifestProblems, assemble, compileProblem,
} from "./build-lua-sources.mjs";
import { assembledPathFor, LUA_CHUNKS } from "./lua-chunk-paths.mjs";

const order = readOrder();
const readPart = (p) => fs.readFileSync(path.join(MAIN, p), "utf8");
const listed = new Set(Object.values(order).flat());
const onDisk = listPartsOnDisk();

// --- manifest completeness, with both failure directions exercised -------------------------------
assert.deepEqual(findManifestProblems(listed, onDisk), [],
  "every part on disk must be listed in order.json and vice versa");

assert.deepEqual(
  findManifestProblems(new Set(["a.lua"]), new Set(["a.lua", "client/stray.lua"])),
  ["Wails/main/client/stray.lua exists but is not in order.json - it would never be loaded"],
  "an unlisted part must be caught: it would silently never be loaded");
assert.deepEqual(
  findManifestProblems(new Set(["a.lua", "client/gone.lua"]), new Set(["a.lua"])),
  ["order.json lists client/gone.lua, which does not exist"],
  "a listed-but-absent part must be caught");

// --- byte identity: the assembled chunk IS what gets shipped -------------------------------------
for (const [relative, parts] of Object.entries(order)) {
  const assembled = assemble(parts, readPart);
  const written = fs.readFileSync(assembledPathFor(relative), "utf8");
  assert.equal(assembled, written,
    `${relative} must equal the concatenation of its ${parts.length} parts, byte for byte`);
  assert.equal(compileProblem(assembled, relative), null,
    `${relative} must compile in a real Lua VM`);
}

// Nothing may be inserted between parts. If the assembler ever grew a separator or a header, the
// equality above would still hold for a freshly written file - so pin the joining rule itself.
for (const [relative, parts] of Object.entries(order)) {
  const total = parts.reduce((n, p) => n + Buffer.byteLength(readPart(p)), 0);
  assert.equal(total, Buffer.byteLength(fs.readFileSync(assembledPathFor(relative))),
    `${relative}: parts must account for every byte - the assembler adds nothing between them`);
}

// --- the compile gate must actually catch the failure it exists for ------------------------------
// AGENTS.md Falle 1: both chunks sit exactly on Lua's 200-active-locals ceiling, and going over it
// makes the resource fail to load rather than merely misbehave.
{
  const under = Array.from({ length: 200 }, (_, i) => `local a${i} = ${i}`).join("\n");
  const over = Array.from({ length: 201 }, (_, i) => `local a${i} = ${i}`).join("\n");
  assert.equal(compileProblem(under, "200 locals"), null, "200 top-level locals must still compile");
  const problem = compileProblem(over, "201 locals");
  assert.ok(problem && /too many local variables/.test(problem),
    `201 top-level locals must be rejected by the compile gate, got: ${problem}`);
  assert.ok(compileProblem("local x = ", "truncated"), "a truncated chunk must be rejected");
}

// --- load order is security-critical -------------------------------------------------------------
// The native invoker must be the first thing in the client environment (nothing may reassign a
// global before it snapshots), and the coroutine-enrollment seal must be the literal last statement.
const clientParts = order["stuff/client/client.lua"];
assert.equal(clientParts[0], "core/client/invoker.lua",
  "the native invoker must be the first part of the client chunk");
assert.equal(clientParts[clientParts.length - 1], "core/client/seal.lua",
  "the coroutine-enrollment seal must be the last part of the client chunk");
assert.ok(readPart(clientParts[clientParts.length - 1]).includes("lockPublicThreadCreation"),
  "the last client part must still be the thread-creation seal");

// The detection parts of each fused IIFE live strictly between its opening and closing fragment.
for (const [relative, prefix] of [["stuff/client/client.lua", "client/"], ["stuff/server/server.lua", "server/"]]) {
  const parts = order[relative];
  const open = parts.indexOf(`${prefix}_open.lua`);
  const close = parts.indexOf(`${prefix}_close.lua`);
  assert.ok(open >= 0 && close > open, `${relative}: ${prefix}_open.lua must precede ${prefix}_close.lua`);
  for (const part of parts.filter((p) => p.startsWith(prefix) && !p.endsWith("_open.lua") && !p.endsWith("_close.lua"))) {
    const at = parts.indexOf(part);
    // noclip_* are complete top-level statements and deliberately sit after the IIFE closes.
    if (at > close) {
      assert.ok(part.includes("noclip"), `${part} sits after ${prefix}_close.lua but is not a standalone worker`);
    }
  }
}

// --- the split sources must never reach the artifact ---------------------------------------------
// Wails/ is copied recursively into dist/Wails. Without this exclusion the build would ship the
// plaintext anticheat next to its own obfuscated output, and carry files that are absent from the
// integrity list and the signed bundle.
{
  const build = fs.readFileSync(path.join(REPO, "scripts", "build-resource.mjs"), "utf8");
  assert.ok(/SOURCE_ONLY_DIR_RELS\s*=\s*\[[^\]]*"main"/s.test(build),
    "build-resource.mjs must declare Wails/main as source-only");
  assert.ok(/SOURCE_ONLY_DIR_RELS\.some\(withinDirectory\)/.test(build),
    "shouldCopyResourceEntry must actually apply the source-only exclusion");
}

// --- the generated chunks must not exist in the source tree --------------------------------------
// A committed copy made every one-line detection change carry a second, 900 KB diff in the fused
// chunk, which is most of what the split was for. They are assembled into dist/lua/ instead, and
// build-resource.mjs places them at their real artifact paths.
for (const chunk of LUA_CHUNKS) {
  const inSourceTree = path.join(REPO, "Wails", chunk.key);
  assert.ok(!fs.existsSync(inSourceTree),
    `${chunk.key} must not exist in the source tree - it is generated into dist/lua/`);
  assert.ok(fs.existsSync(assembledPathFor(chunk.key)),
    `${chunk.key} must be assembled into dist/lua/ - run: npm run build:lua`);
}

// build-resource.mjs is the only thing allowed to put them back at their artifact paths, and it
// must fail loudly rather than emit a resource that is missing its two Lua chunks.
{
  const build = fs.readFileSync(path.join(REPO, "scripts", "build-resource.mjs"), "utf8");
  assert.ok(/assembledPathFor/.test(build),
    "build-resource.mjs must source the chunks from the assembled output, not from Wails/");
  assert.ok(/has not been assembled|npm run build:lua/.test(build),
    "build-resource.mjs must tell the operator to assemble rather than ship an incomplete artifact");
}

// The artifact still consists of exactly the two assembled chunks; the split must not have invented
// a third loaded Lua file behind the manifest's back.
{
  const manifest = fs.readFileSync(path.join(REPO, "Wails", "fxmanifest.lua"), "utf8");
  assert.ok(manifest.includes("'stuff/client/client.lua'"), "fxmanifest must still load stuff/client/client.lua");
  assert.ok(manifest.includes("'stuff/server/server.lua'"), "fxmanifest must still load stuff/server/server.lua");
  assert.ok(!manifest.includes("main/"), "fxmanifest must not reference the split sources");
}

const partCount = Object.values(order).reduce((n, a) => n + a.length, 0);
console.log(`split Lua source assembly: PASS (${partCount} parts -> ${Object.keys(order).length} chunks, byte-identical)`);
