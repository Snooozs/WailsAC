#!/usr/bin/env node
// Validates the heartbeat's authentication (redesigned 2026-07-24: Poly1305-only, no ChaCha20/
// encryption at all - the counter needs authenticity, not confidentiality, so encrypting it was
// solving a problem this heartbeat never had). Runs the REAL production poly1305Mac from
// client.lua and server.lua, and server.lua's REAL heartbeatKeyForCounter, in an actual Lua 5.3 VM
// (fengari) - nothing reimplemented here.
//
// poly1305Mac's block/limb arithmetic itself is BYTE-FOR-BYTE UNCHANGED by this redesign (only its
// call site changed: no more AEAD pad16/length framing, just a bare message) - it was already
// validated against Node's real chacha20-poly1305 across 49 fixed/random cases before this
// redesign (see git history). Re-deriving that same Node cross-validation here would mean
// reimplementing raw ChaCha20 in this test just to get an independent one-time key, which is out
// of proportion to what actually changed. Instead:
//   1. The RFC 8439 §2.5.2 published test vector - authoritative, independent, and it exercises
//      EXACTLY the new usage pattern (a bare message, no AEAD framing).
//   2. Client vs server poly1305Mac cross-consistency across many random cases - this codebase
//      keeps two separate copies of this function (client.lua/server.lua), and a copy silently
//      drifting out of sync with the other is a real, previously-seen risk class here.
//   3. Direct tests of heartbeatKeyForCounter's position-based indexing (server.lua) - this is
//      genuinely new logic (replacing FIFO/nonce-based key selection) that no earlier test covers,
//      including the specific case this design exists for: a gap in the counter sequence (an
//      ordinary lost heartbeat packet) must NOT desync key lookups for counters after the gap.
//   4. Tamper rejection - a flipped plaintext or tag byte must produce a different tag.

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { lua, lauxlib, lualib } from "fengari";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const read = (relativePath) => fs.readFileSync(path.join(ROOT, relativePath), "utf8");

const client = read("Wails/stuff/client/client.lua");
const server = read("Wails/stuff/server/server.lua");

function extract(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  assert.notEqual(start, -1, `missing block start: ${startMarker}`);
  const end = source.indexOf(endMarker, start + startMarker.length);
  assert.notEqual(end, -1, `missing block end after ${startMarker}: ${endMarker}`);
  return source.slice(start, end);
}

// The complete Poly1305 block, verbatim from client.lua.
const clientPolyBlock = extract(client, "local POLY_LIMB_BITS = 13", "-- zumserver:");

// Server-side Poly1305 block plus the new position-indexed key lookup, verbatim. heartbeatKeyForCounter
// reads the module-level `heartbeatKeyBatches` table (defined much earlier in the real file) - the
// test scripts below inject their own local table with that exact name before calling it.
const serverPolyAndLookup = extract(server, "local POLY_LIMB_BITS = 13", "-- Client sends every 2s");

function runLua(script) {
  const L = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(L);
  const status = lauxlib.luaL_dostring(L, Buffer.from(script, "binary"));
  if (status !== lua.LUA_OK) {
    throw new Error("Lua execution failed: " + lua.lua_tojsstring(L, -1));
  }
  return lua.lua_tojsstring(L, -1);
}

// \ddd decimal escapes, zero-padded to exactly 3 digits - Lua's \ddd escape greedily consumes up to
// 3 decimal digits, so unpadded escapes back-to-back get misparsed into the wrong bytes.
function luaStringLiteral(buf) {
  let out = '"';
  for (const b of buf) out += "\\" + String(b).padStart(3, "0");
  out += '"';
  return out;
}

function hexToBytesJs(hex) {
  return Buffer.from(hex, "hex");
}

function macWithLua(polyBlock, otk, message) {
  const script = `
local LPH_JIT_MAX = function(fn) return fn end
-- client.lua snapshots these helpers at bootstrap.  The extracted production
-- Poly1305 block deliberately uses those locals rather than the live libraries,
-- so supply equivalent immutable bindings in this isolated Lua VM.
local trustedTableConcat = table.concat
-- Both stub styles provided: server.lua still uses the individual trustedX locals below
-- (untouched by the 2026-07-25 client.lua-only Trusted-table rename - see CLAUDE.md), while
-- client.lua's extracted poly block now references Trusted.string.*/Trusted.math.* instead.
-- Whichever block gets spliced in below finds the names it actually needs.
local trustedStringSub = string.sub
local trustedStringByte = string.byte
local trustedStringChar = string.char
local trustedMathFloor = math.floor
local trustedMathMin = math.min
local Trusted = {
    string = { sub = string.sub, byte = string.byte, char = string.char },
    math = { floor = math.floor, min = math.min },
    table = { concat = table.concat },
}
${polyBlock}
local function bytesToHexOut(s)
    local parts = {}
    for i = 1, #s do parts[i] = ('%02x'):format(string.byte(s,i)) end
    return table.concat(parts)
end
return bytesToHexOut(poly1305Mac(${luaStringLiteral(message)}, ${luaStringLiteral(otk)}))
`;
  return hexToBytesJs(runLua(script));
}

// --- Part 1: client poly1305Mac vs the RFC 8439 §2.5.2 published test vector -----------------

const rfcKey = Buffer.from([
  0x85, 0xd6, 0xbe, 0x78, 0x57, 0x55, 0x6d, 0x33, 0x7f, 0x44, 0x52, 0xfe, 0x42, 0xd5, 0x06, 0xa8,
  0x01, 0x03, 0x80, 0x8a, 0xfb, 0x0d, 0xb2, 0xfd, 0x4a, 0xbf, 0xf6, 0xaf, 0x41, 0x49, 0xf5, 0x1b,
]);
const rfcMessage = Buffer.from("Cryptographic Forum Research Group", "ascii");
const rfcExpectedTag = Buffer.from([
  0xa8, 0x06, 0x1d, 0xc1, 0x30, 0x51, 0x36, 0xc6, 0xc2, 0x2b, 0x8b, 0xaf, 0x0c, 0x01, 0x27, 0xa9,
]);

const rfcTag = macWithLua(clientPolyBlock, rfcKey, rfcMessage);
assert.equal(rfcTag.toString("hex"), rfcExpectedTag.toString("hex"), "RFC 8439 §2.5.2 test vector mismatch");
console.log("Client poly1305Mac matches the RFC 8439 §2.5.2 published test vector: PASS");

// --- Part 2: client vs server poly1305Mac cross-consistency, fixed + random cases ------------

const fixedCases = [
  ["empty", Buffer.alloc(0)],
  ["1 byte", Buffer.from("A")],
  ["heartbeat counter:flag", Buffer.from("1:0")],
  ["heartbeat large counter", Buffer.from("123456789:1")],
  ["exactly 16 bytes", Buffer.from("0123456789ABCDEF")],
  ["15 bytes", Buffer.from("012345678901234")],
  ["17 bytes", Buffer.from("0123456789ABCDEFG")],
];

let checked = 0;
for (const [label, message] of fixedCases) {
  const otk = crypto.randomBytes(32);
  const clientTag = macWithLua(clientPolyBlock, otk, message);
  const serverTag = macWithLua(serverPolyAndLookup, otk, message);
  assert.equal(clientTag.toString("hex"), serverTag.toString("hex"), `client/server tag mismatch: ${label}`);
  checked++;
}

for (let i = 0; i < 25; i++) {
  const otk = crypto.randomBytes(32);
  const message = crypto.randomBytes(Math.floor(Math.random() * 40));
  const clientTag = macWithLua(clientPolyBlock, otk, message);
  const serverTag = macWithLua(serverPolyAndLookup, otk, message);
  assert.equal(clientTag.toString("hex"), serverTag.toString("hex"), `client/server tag mismatch: random#${i}`);
  checked++;
}

console.log(`Client and server poly1305Mac agree byte-for-byte: PASS (${checked} cases)`);

// --- Part 3: heartbeatKeyForCounter position-based indexing (server.lua, new logic) ----------

function callHeartbeatKeyForCounter(batchKeysHex, startCounter, counter) {
  // heartbeatKeyForCounter closes over heartbeatKeyBatches as an upvalue at definition time, so
  // this local MUST be declared before splicing in serverPolyAndLookup - declaring it after would
  // silently resolve to an undeclared global instead (nil), not the local below.
  const script = `
local heartbeatKeyBatches = {
    [1] = { startCounter = ${startCounter}, keys = { ${batchKeysHex.map((h) => luaStringLiteral(hexToBytesJs(h))).join(",")} } },
}
local LPH_JIT_MAX = function(fn) return fn end
${serverPolyAndLookup}
local key = heartbeatKeyForCounter(1, ${counter})
if key == nil then return "NIL" end
local parts = {}
for i = 1, #key do parts[i] = ('%02x'):format(string.byte(key,i)) end
return table.concat(parts)
`;
  return runLua(script);
}

const kA = crypto.randomBytes(32).toString("hex");
const kB = crypto.randomBytes(32).toString("hex");
const kC = crypto.randomBytes(32).toString("hex");
const batch = [kA, kB, kC]; // startCounter = 0 -> counter 1 => kA, counter 2 => kB, counter 3 => kC

assert.equal(callHeartbeatKeyForCounter(batch, 0, 1), kA, "counter 1 should map to the first batch key");
assert.equal(callHeartbeatKeyForCounter(batch, 0, 2), kB, "counter 2 should map to the second batch key");
assert.equal(callHeartbeatKeyForCounter(batch, 0, 3), kC, "counter 3 should map to the third batch key");
// The whole point of position-based (not FIFO/consumption-order) indexing: a gap in the counter
// sequence - exactly what one ordinary lost heartbeat packet looks like - must not shift or break
// the lookup for counters after the gap.
assert.equal(
  callHeartbeatKeyForCounter(batch, 0, 3),
  kC,
  "counter 3 must still map to the third key even if counter 2 was never looked up (simulated packet loss)",
);
assert.equal(callHeartbeatKeyForCounter(batch, 0, 4), "NIL", "a counter beyond the batch must return nil, not the wrong key");
assert.equal(callHeartbeatKeyForCounter(batch, 0, 0), "NIL", "a counter at/before the batch start must return nil");
assert.equal(callHeartbeatKeyForCounter(batch, 10, 11), kA, "indexing must respect a non-zero batch start counter");
console.log("heartbeatKeyForCounter position-based indexing (incl. simulated packet loss): PASS");

// --- Part 4: tamper rejection - a flipped message/tag byte must produce a different tag -------

function tamperTest(mutateMessage) {
  const otk = crypto.randomBytes(32);
  const message = Buffer.from("42:0");
  const realTag = macWithLua(clientPolyBlock, otk, message);
  const mutated = Buffer.from(message);
  mutateMessage(mutated);
  const mutatedTag = macWithLua(clientPolyBlock, otk, mutated);
  return realTag.toString("hex") !== mutatedTag.toString("hex");
}

assert.ok(
  tamperTest((buf) => {
    buf[0] ^= 1;
  }),
  "flipping a plaintext byte must change the resulting tag",
);
assert.ok(
  tamperTest((buf) => {
    buf[buf.length - 1] ^= 1;
  }),
  "flipping the tamper-flag byte must change the resulting tag",
);
console.log("Tamper rejection (flipped plaintext byte changes the tag): PASS");

console.log("\nWails heartbeat authentication end-to-end validation (real Lua VM + RFC oracle): PASS");
