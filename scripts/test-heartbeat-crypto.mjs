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
import { installDevShim } from "./lph-dev-shim.mjs";
installDevShim(lauxlib);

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
const clientPolyBlock = extract(client, "local POLY_LIMB_BITS = 13", "local zumserver = trustedTriggerServerEvent");

// Server-side Poly1305 block plus the new position-indexed key lookup, verbatim. heartbeatKeyForCounter
// reads the module-level `heartbeatKeyBatches` table (defined much earlier in the real file) - the
// test scripts below inject their own local table with that exact name before calling it.
const serverPolyAndLookup = extract(server, "local POLY_LIMB_BITS = 13", "local function maybeRefillHeartbeatKeys(src, batch, counter)");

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
local LPH_ATTRIBUTES, VM, PRESET, ERROR_HANDLING = function() end, function() end, function() end, function() end
local LPH_ATTRIBUTES, VM, PRESET, ERROR_HANDLING = function() end, function() end, function() end, function() end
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

// ---------------------------------------------------------------------------
// hexToBytes: the shipped gsub form must decode exactly what the per-byte loop it replaced did.
//
// This one is worth proving rather than reviewing. A wails:init and every key refill decode a batch
// of 320 hex-encoded 32-byte keys, and the old shape spent two library calls and a table append per
// byte - about 150k virtualized operations inside one frame, per batch, on the client, and once per
// PLAYER on the server. The replacement hands the whole key to string.gsub with a 1024-entry pair
// table, so the loop disappears into one C call.
//
// The risk in that swap is not speed, it is acceptance: gsub scans for matches anywhere, while the
// loop stepped over ALIGNED pairs. They coincide only because matches are non-overlapping and
// left-to-right, so exactly #hex/2 two-character matches must tile the string with no gaps. That
// argument is the whole correctness case, so it is checked against the real reference here rather
// than asserted in a comment - both shipped copies, over inputs chosen to break the tiling.
// ---------------------------------------------------------------------------
{
  const clientHex = extract(
    client,
    "local hexToBytes = (function()",
    "local function decodeHeartbeatKeyBatch(keys)",
  );
  const serverHex = extract(
    server,
    "local hexToBytesServer = (function()",
    "local function decodeHeartbeatKeyBatchJson(batchJson)",
  );

  const adversarial = [
    "", "a", "abc", "zz", "0g", "g0", "000g", "zz00", "00zz", "0 0",
    "00", "ff", "FF", "aB", "Ab", "deadBEEF", "0123456789abcdefABCDEF",
    crypto.randomBytes(32).toString("hex"),
    crypto.randomBytes(32).toString("hex").toUpperCase(),
    "0".repeat(512),
  ];
  // Every single byte in all four case spellings, so no pair is missing from the map.
  for (let byte = 0; byte < 256; byte++) {
    adversarial.push(byte.toString(16).padStart(2, "0"));
    adversarial.push(byte.toString(16).padStart(2, "0").toUpperCase());
  }

  const caseList = adversarial
    .map((value) => `'${value.replace(/\\/g, "\\\\\\\\").replace(/'/g, "\\'")}'`)
    .join(", ");

  for (const [label, block, name] of [
    ["client", clientHex, "hexToBytes"],
    ["server", serverHex, "hexToBytesServer"],
  ]) {
    const script = `
      local Trusted = {
        type = type, string = string, table = table, tonumber = tonumber,
      }
      local LPH_ATTRIBUTES, VM, PRESET, ERROR_HANDLING = function() end, function() end, function() end, function() end
      local LPH_ATTRIBUTES, VM, PRESET, ERROR_HANDLING = function() end, function() end, function() end, function() end
      ${block}

      -- The implementation this replaced, verbatim.
      local function reference(hex)
        if type(hex) ~= 'string' or #hex == 0 or #hex % 2 ~= 0 then return nil end
        local parts = {}
        for i = 1, #hex, 2 do
          local byte = tonumber(string.sub(hex, i, i + 1), 16)
          if not byte then return nil end
          parts[#parts + 1] = string.char(byte)
        end
        return table.concat(parts)
      end

      local cases = { ${caseList} }
      local checked = 0
      for index = 1, #cases do
        local expected = reference(cases[index])
        local actual = ${name}(cases[index])
        if expected ~= actual then
          error('case ' .. index .. ' (' .. string.format('%q', cases[index]) .. '): expected '
            .. tostring(expected and #expected) .. ' bytes, got ' .. tostring(actual and #actual))
        end
        checked = checked + 1
      end
      return 'checked=' .. checked
    `;
    const result = runLua(script);
    assert.equal(result, `checked=${adversarial.length}`, `${label} hexToBytes equivalence`);
  }
  console.log(
    `hexToBytes gsub rewrite matches the per-byte reference: PASS `
      + `(client + server, ${adversarial.length} inputs each)`,
  );
}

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

// --- Part 2b: independent oracle ---------------------------------------------------------------
//
// The cross-check above only proves the two Lua ports agree with each other, and they are ports of
// each other - a shared mistake passes it. The RFC vector is a real external oracle but it is one
// 34-byte message, so it exercises three full blocks and one partial and nothing else.
//
// This is a second implementation written straight from RFC 8439 §2.5.1 in BigInt: no limbs, no
// carry chain, no packing tricks, so it shares no machinery with the code under test and cannot
// share its bugs. It runs over every length across the block boundaries the offset-addressed
// accumulator now has to get right on its own, plus the sizes a real heartbeat produces.
const POLY_P = (1n << 130n) - 5n;
function poly1305Reference(message, otk) {
  let r = 0n;
  for (let i = 15; i >= 0; i--) r = (r << 8n) | BigInt(otk[i]);
  r &= 0x0ffffffc0ffffffc0ffffffc0fffffffn;
  let s = 0n;
  for (let i = 31; i >= 16; i--) s = (s << 8n) | BigInt(otk[i]);
  let accumulator = 0n;
  for (let offset = 0; offset < message.length; offset += 16) {
    const chunk = message.subarray(offset, Math.min(offset + 16, message.length));
    let n = 0n;
    for (let i = chunk.length - 1; i >= 0; i--) n = (n << 8n) | BigInt(chunk[i]);
    n |= 1n << BigInt(8 * chunk.length);
    accumulator = ((accumulator + n) * r) % POLY_P;
  }
  accumulator = (accumulator + s) & ((1n << 128n) - 1n);
  const tag = Buffer.alloc(16);
  for (let i = 0; i < 16; i++) tag[i] = Number((accumulator >> BigInt(8 * i)) & 0xffn);
  return tag;
}
// Sanity-check the oracle itself against the published vector before trusting it as one.
assert.equal(
  poly1305Reference(rfcMessage, rfcKey).toString("hex"),
  rfcExpectedTag.toString("hex"),
  "BigInt Poly1305 oracle does not reproduce the RFC 8439 §2.5.2 vector",
);

const oracleLengths = new Set();
for (let length = 0; length <= 80; length++) oracleLengths.add(length);
for (const length of [127, 128, 129, 255, 256, 257, 400, 450, 512, 513]) oracleLengths.add(length);
let oracleChecked = 0;
for (const length of oracleLengths) {
  const otk = crypto.randomBytes(32);
  const message = crypto.randomBytes(length);
  const expected = poly1305Reference(message, otk).toString("hex");
  assert.equal(
    macWithLua(clientPolyBlock, otk, message).toString("hex"),
    expected,
    `client poly1305Mac disagrees with the RFC oracle at ${length} bytes`,
  );
  assert.equal(
    macWithLua(serverPolyAndLookup, otk, message).toString("hex"),
    expected,
    `server poly1305Mac disagrees with the RFC oracle at ${length} bytes`,
  );
  oracleChecked++;
}
console.log(
  `Client and server poly1305Mac match an independent BigInt RFC 8439 oracle: `
    + `PASS (${oracleChecked} lengths x2, every block boundary 0-80 plus heartbeat sizes)`,
);

// Reuse the same loaded MAC closures across alternating keys and odd/even block counts.
// The block scratch buffers must stay local to a call, including zero/maximal carry cases.
const scratchCases = [];
for (const byte of [0, 255, 85]) {
  for (const length of [0, 1, 15, 16, 17, 32, 33, 450, 512, 513, 2048]) {
    const key = Buffer.alloc(32, byte);
    const message = Buffer.alloc(length, 255 - byte);
    scratchCases.push(`{ ${luaStringLiteral(message)}, ${luaStringLiteral(key)}, ${luaStringLiteral(poly1305Reference(message, key))} }`);
  }
}
for (const source of [clientPolyBlock, serverPolyAndLookup]) {
  assert.equal(runLua(`
    local LPH_ATTRIBUTES, VM, PRESET, ERROR_HANDLING = function() end, function() end, function() end, function() end
    local Trusted = { string = string, math = math, table = table }
    ${source}
    local cases = { ${scratchCases.join(",")} }
    for pass = 1, 2 do
      for index = 1, #cases do
        local case = cases[pass == 1 and index or (#cases - index + 1)]
        assert(poly1305Mac(case[1], case[2]) == case[3], 'scratch reuse case ' .. index)
      end
    end
    return 'ok'
  `), "ok");
}
console.log("Poly1305 scratch reuse: PASS (both runtimes, alternating keys/lengths, zero/maximal carries)");

// Exercise every convolution term independently, including wrapped terms multiplied by five.
// BigInt is independent of the Lua limb layout; poisoned scratch catches reads before writes.
{
  const modulus = (1n << 130n) - 5n;
  const integer = limbs => limbs.reduce((value, limb, index) => value + (BigInt(limb) << BigInt(13 * index)), 0n);
  const cases = [];
  function addCase(h, block, r) {
    let expected = ((integer(h) + integer(block)) * integer(r)) % modulus;
    const limbs = [];
    for (let index = 0; index < 10; index++) {
      limbs.push(Number(expected & 8191n));
      expected >>= 13n;
    }
    // Production limb splitting uses float modulus. Match that subtype: Fengari integers are 32-bit.
    cases.push(`{${[h, block, r, limbs].map(values => `{${values.map(value => `${value}.0`).join(",")}}`).join(",")}}`);
  }
  for (let i = 0; i < 10; i++) {
    for (let j = 0; j < 10; j++) {
      const h = Array(10).fill(0), block = Array(10).fill(0), r = Array(10).fill(0);
      h[i] = block[i] = r[j] = 8191;
      addCase(h, block, r);
    }
  }
  for (const value of [0, 1, 8190, 8191]) {
    addCase(Array(10).fill(value), Array(10).fill(value), Array(10).fill(value));
  }
  for (let sample = 0; sample < 64; sample++) {
    const limbs = () => Array.from({length: 10}, () => crypto.randomInt(8192));
    addCase(limbs(), limbs(), limbs());
  }
  for (const [side, source] of [["client", clientPolyBlock], ["server", serverPolyAndLookup]]) {
    assert.equal(runLua(`
      local LPH_ATTRIBUTES, VM, PRESET, ERROR_HANDLING = function() end, function() end, function() end, function() end
      local Trusted = { math = math, string = string, table = table }
      ${source}
      local scratch, out = {}, {}
      for index = 0, 18 do scratch[index] = -999 end
      for caseIndex, case in ipairs({${cases.join(",\n")}}) do
        polyBlock(case[1], case[2], scratch, out, table.unpack(case[3]))
        for index = 1, 10 do
          assert(out[index] >= 0 and out[index] < 8192 and out[index] == math.floor(out[index]))
        end
        local reduced = polyLimbsGE(out, POLY_P_LIMBS) and polyLimbsSub(out, POLY_P_LIMBS) or out
        for index = 1, 10 do assert(reduced[index] == case[4][index], '${side}: block product ' .. caseIndex) end
      end
      return 'ok'
    `), "ok");
  }
  console.log(`Poly1305 block multiplication: PASS (${cases.length} BigInt cases x2; all 100 limb pairs, carries and scratch reuse)`);
}

// --- Part 3: heartbeatKeyForCounter position-based indexing (server.lua, new logic) ----------

function callHeartbeatKeyForCounter(batchKeysHex, startCounter, counter) {
  // heartbeatKeyForCounter closes over heartbeatKeyBatches as an upvalue at definition time, so
  // this local MUST be declared before splicing in serverPolyAndLookup - declaring it after would
  // silently resolve to an undeclared global instead (nil), not the local below.
  const script = `
local heartbeatKeyBatches = {
    [1] = { startCounter = ${startCounter}, keys = { ${batchKeysHex.map((h) => luaStringLiteral(hexToBytesJs(h))).join(",")} } },
}
local LPH_ATTRIBUTES, VM, PRESET, ERROR_HANDLING = function() end, function() end, function() end, function() end
local LPH_ATTRIBUTES, VM, PRESET, ERROR_HANDLING = function() end, function() end, function() end, function() end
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

// --- Part 5: exact production v9 serializer -> MAC -> production parser wire roundtrip --------

const clientFingerprintBlock = extract(
  client,
  "local detectionConfigFingerprint = function(config, legacyPolicy) LPH_ATTRIBUTES(VM(NONE))",
  "local function isValidPolicyRevision",
);
const serverFingerprintBlock = extract(
  server,
  "WailsSessionSecurityPrivate.detectionConfigFingerprint = function(config, legacyPolicy) LPH_ATTRIBUTES(PRESET(FAST))",
  "function WailsSessionSecurityPrivate.recordDetectionConfigSnapshot",
);
const clientV9SerializerBlock = extract(
  client,
  "                local configProfileStartedAt = nativeWatchExpectedEnabled and readClientTimer() or 0",
  "                local macProfileStartedAt = nativeWatchExpectedEnabled and readClientTimer() or 0",
);
const serverV9ParserBlock = extract(
  server,
  "    local sessionPart, transportSessionIdPart, transportSessionEpochPart,",
  "    if type(sessionPart) ~= 'string'",
);
const serverGenerationValidationBlock = extract(
  server,
  "function WailsSessionSecurityPrivate.validClientBootGeneration",
  "WailsSessionSecurityPrivate.detectionFingerprintKeyPlans = setmetatable({}, { __mode = 'k' })",
);
const serverHeartbeatPulseShapeBlock = extract(
  server,
  "local HEARTBEAT_SECURITY_PULSE_MAX",
  "local function validateHeartbeatSecurityPulses",
);
const serverV9ShapeGuardBlock = extract(
  server,
  "    local sessionPart, transportSessionIdPart, transportSessionEpochPart,",
  "    local key = heartbeatKeyForCounter(src, counter)",
);

function fingerprintWithLua(fingerprintBlock, assignments, isServer, legacyPolicyLua = "{}") {
  const script = `
local Trusted = {
    next = next,
    type = type,
    tostring = tostring,
    table = { sort = table.sort },
    string = { byte = string.byte, format = string.format },
}
Trusted.detectionFingerprintKeyPlans = {}
Trusted.detectionFingerprintDigests = { count = 0 }
local WailsSessionSecurityPrivate = { detectionFingerprintKeyPlans = {} }
local LPH_ATTRIBUTES, VM, PRESET, ERROR_HANDLING = function() end, function() end, function() end, function() end
local LPH_ATTRIBUTES, VM, PRESET, ERROR_HANDLING = function() end, function() end, function() end, function() end
${fingerprintBlock}
local config = {}
${assignments.map(([key, value]) => `config[${luaStringLiteral(Buffer.from(key, "utf8"))}] = ${value ? "true" : "false"}`).join("\n")}
local legacyPolicy = ${legacyPolicyLua}
return ${isServer ? "WailsSessionSecurityPrivate.detectionConfigFingerprint" : "detectionConfigFingerprint"}(config, legacyPolicy)
`;
  return runLua(script);
}

const configOrderA = [["NoClip", true], ["AntiTamper", false], ["Zeta", true]];
const configOrderB = [...configOrderA].reverse();
const clientFingerprint = fingerprintWithLua(clientFingerprintBlock, configOrderA, false);
const serverFingerprint = fingerprintWithLua(serverFingerprintBlock, configOrderA, true);
assert.equal(clientFingerprint, serverFingerprint, "client/server config fingerprints must match");
assert.equal(
  fingerprintWithLua(clientFingerprintBlock, configOrderB, false),
  clientFingerprint,
  "client fingerprint must be independent of table insertion/iteration order",
);
assert.equal(
  fingerprintWithLua(serverFingerprintBlock, configOrderB, true),
  serverFingerprint,
  "server fingerprint must be independent of table insertion/iteration order",
);
assert.notEqual(
  fingerprintWithLua(clientFingerprintBlock, [["NoClip", false], ["AntiTamper", false], ["Zeta", true]], false),
  clientFingerprint,
  "changing a policy boolean must change the fingerprint",
);
assert.notEqual(
  fingerprintWithLua(clientFingerprintBlock, [["NoClipX", true], ["AntiTamper", false], ["Zeta", true]], false),
  clientFingerprint,
  "changing a policy key/length must change the fingerprint",
);
assert.notEqual(
  fingerprintWithLua(clientFingerprintBlock, configOrderA, false, "{ WeaponBlacklist = { 'WEAPON_RPG' } }"),
  clientFingerprint,
  "changing the nested legacy policy must change the fingerprint",
);

function fingerprintCacheVector(fingerprintBlock, isServer) {
  return runLua(`
local sortCalls = 0
local originalSort = table.sort
local function countedSort(values, comparator)
    sortCalls = sortCalls + 1
    return originalSort(values, comparator)
end
table.sort = countedSort
local Trusted = {
    next = next,
    type = type,
    tostring = tostring,
    table = { sort = countedSort },
    string = { byte = string.byte, format = string.format },
    detectionFingerprintKeyPlans = {},
    detectionFingerprintDigests = { count = 0 },
}
local WailsSessionSecurityPrivate = { detectionFingerprintKeyPlans = {} }
local LPH_ATTRIBUTES, VM, PRESET, ERROR_HANDLING = function() end, function() end, function() end, function() end
local LPH_ATTRIBUTES, VM, PRESET, ERROR_HANDLING = function() end, function() end, function() end, function() end
${fingerprintBlock}
local fingerprint = ${isServer ? "WailsSessionSecurityPrivate.detectionConfigFingerprint" : "detectionConfigFingerprint"}
local config = { NoClip = true, AntiTamper = false }
local legacyPolicy = { WeaponBlacklist = { 'WEAPON_RPG', 'WEAPON_RAILGUN' } }
local first = fingerprint(config, legacyPolicy)
local firstSortCalls = sortCalls
local second = fingerprint(config, legacyPolicy)
local secondSortCalls = sortCalls
config.NoClip = false
local valueMutation = fingerprint(config, legacyPolicy)
config.Extra = true
local keyMutation = fingerprint(config, legacyPolicy)
local keyMutationSortCalls = sortCalls
return table.concat({
    first, second, valueMutation, keyMutation,
    tostring(firstSortCalls), tostring(secondSortCalls), tostring(keyMutationSortCalls),
}, '|')
`);
}

for (const [label, block, isServer] of [
  ["client", clientFingerprintBlock, false],
  ["server", serverFingerprintBlock, true],
]) {
  const [first, second, valueMutation, keyMutation, firstSorts, secondSorts, keyMutationSorts]
    = fingerprintCacheVector(block, isServer).split("|");
  assert.equal(second, first, `${label} cached key plan must preserve the exact fingerprint`);
  assert.notEqual(valueMutation, first, `${label} cache must not hide a value mutation`);
  assert.notEqual(keyMutation, valueMutation, `${label} cache must not hide a key-set mutation`);
  assert.equal(secondSorts, firstSorts, `${label} unchanged tables must not be sorted again`);
  if (label === "client") {
    assert.equal(
      keyMutationSorts,
      secondSorts,
      "client fingerprint plans must rebuild without handing private keys to table.sort",
    );
  } else {
    assert.ok(Number(keyMutationSorts) > Number(secondSorts), `${label} changed key sets must rebuild their plan`);
  }
}

// A new key is not necessarily last in next/pairs order. The previous invalidation set plan=nil
// and then dereferenced plan.lookup on the next key, killing a heartbeat instead of rebuilding.
// Exercise every insertion position using the real iterator, and compare warm plans with fresh
// tables. Nested policy tables need the same invalidation as the top-level detection config.
function fingerprintMutationVector(fingerprintBlock, isServer) {
  return runLua(`
local Trusted = {
    next = next, type = type, tostring = tostring,
    table = { sort = table.sort }, string = { byte = string.byte, format = string.format },
    detectionFingerprintKeyPlans = {},
    detectionFingerprintDigests = { count = 0 },
}
local WailsSessionSecurityPrivate = { detectionFingerprintKeyPlans = {} }
local LPH_ATTRIBUTES, VM, PRESET, ERROR_HANDLING = function() end, function() end, function() end, function() end
local LPH_ATTRIBUTES, VM, PRESET, ERROR_HANDLING = function() end, function() end, function() end, function() end
${fingerprintBlock}
local fingerprint = ${isServer ? "WailsSessionSecurityPrivate.detectionConfigFingerprint" : "detectionConfigFingerprint"}
local function copy(value)
    if type(value) ~= 'table' then return value end
    local result = {}
    for key, child in pairs(value) do result[key] = copy(child) end
    return result
end
local checks, positions = 0, {}
for targetIndex = 1, 2 do
    for moved = 0, 4 do
        local config, policy = {}, { List = {} }
        local target = targetIndex == 1 and config or policy.List
        for index = 1, 4 do target['Known' .. index] = true end
        local first = fingerprint(config, policy)
        target.Extra = true
        for index = 1, moved do
            local key = 'Known' .. index
            target[key] = nil
            target[key] = true
        end
        local position = 0
        for key in pairs(target) do
            position = position + 1
            if key == 'Extra' then positions[position] = true end
        end
        local function assertFresh(previous)
            local current = fingerprint(config, policy)
            assert(current ~= nil and current ~= previous, 'live mutation must change fingerprint')
            assert(current == fingerprint(copy(config), copy(policy)), 'warm plan must equal fresh walk')
            checks = checks + 1
            return current
        end
        local changed = assertFresh(first)
        target.Extra = false
        changed = assertFresh(changed)
        target.Known2 = nil
        changed = assertFresh(changed)
        -- Same count, different membership, including more than one unknown key.
        target.Known1, target.Known3 = nil, nil
        target.ReplacementA, target.ReplacementB = true, false
        changed = assertFresh(changed)
        target.NewBeforeInvalid = true
        target[true] = false
        assert(fingerprint(config, policy) == nil, 'rebuild must still reject unsupported later keys')
        checks = checks + 1
    end
end
for position = 1, 5 do assert(positions[position], 'unreached enumeration position ' .. position) end
return tostring(checks)
`);
}

for (const [label, block, isServer] of [
  ["client", clientFingerprintBlock, false],
  ["server", serverFingerprintBlock, true],
]) {
  assert.equal(fingerprintMutationVector(block, isServer), "50",
    `${label} fingerprint invalidation must cover all key positions without stale values`);
}

// The client caches each string/number digest by value; the server recomputes. On a config the
// size of the real defaults, a warm client, a cold client and the server must agree, a changed
// entry (same length, swapped order, other number) must change all three alike, a string and a
// number with the same text must differ, and a cache reset must not move the result.
assert.equal(runLua(`
local Trusted = {
    next = next, type = type, tostring = tostring,
    table = { sort = table.sort }, string = { byte = string.byte, format = string.format },
    detectionFingerprintKeyPlans = {},
    detectionFingerprintDigests = { count = 0 },
}
local WailsSessionSecurityPrivate = { detectionFingerprintKeyPlans = {} }
local LPH_ATTRIBUTES, VM, PRESET, ERROR_HANDLING = function() end, function() end, function() end, function() end
local LPH_ATTRIBUTES, VM, PRESET, ERROR_HANDLING = function() end, function() end, function() end, function() end
${clientFingerprintBlock}
${serverFingerprintBlock}
local server = WailsSessionSecurityPrivate.detectionConfigFingerprint
local config, policy = {}, { Objects = {}, Vehicles = {}, Nested = { Inner = { 'a', 'bb', 1.5, -2, 0, true } } }
for index = 1, 140 do config['Detection' .. index] = index % 3 == 0 end
for index = 1, 212 do policy.Objects[index] = 'prop_object_' .. (100 + index) end
for index = 1, 146 do policy.Vehicles[index] = 'VEHICLE_' .. (index * 7) end
policy.Threshold, policy.Tolerance, policy.Ratio, policy.Big = 2, -1, 1.25, 4294967295
policy.Zero, policy.NegativeZero, policy.NotANumber = 0, -0.0, 0 / 0
local function agree(label)
    local warm = detectionConfigFingerprint(config, policy)
    local countAfterWarm = Trusted.detectionFingerprintDigests.count
    assert(detectionConfigFingerprint(config, policy) == warm, label .. ': repeated warm call')
    assert(Trusted.detectionFingerprintDigests.count == countAfterWarm, label .. ': a warm call must only hit the cache')
    local saved = Trusted.detectionFingerprintDigests
    Trusted.detectionFingerprintDigests = { count = 0 }
    local cold = detectionConfigFingerprint(config, policy)
    Trusted.detectionFingerprintDigests = saved
    assert(warm ~= nil and warm == cold, label .. ': warm ' .. tostring(warm) .. ' vs cold ' .. tostring(cold))
    assert(warm == server(config, policy), label .. ': client ' .. warm .. ' vs server ' .. tostring(server(config, policy)))
    return warm
end
local seen = {}
local function changed(label)
    local value = agree(label)
    assert(not seen[value], label .. ': must change the fingerprint')
    seen[value] = true
end
changed('baseline')
policy.Objects[100] = 'prop_object_999'
changed('same-length string replaced')
policy.Objects[1], policy.Objects[2] = policy.Objects[2], policy.Objects[1]
changed('two list entries swapped')
policy.Ratio = 1.5
changed('number changed')
policy.Threshold = '2.000000'
changed('number replaced by its own formatted text')
config.Detection7 = not config.Detection7
changed('boolean flipped')
policy.Nested.Inner[2] = 'cc'
changed('nested string changed')
Trusted.detectionFingerprintDigests.count = 99999
local beforeReset = detectionConfigFingerprint(config, policy)
assert(Trusted.detectionFingerprintDigests.count < 99999, 'an oversized digest cache must be dropped')
assert(beforeReset == server(config, policy), 'a cache reset must not move the fingerprint')
return 'PASS'
`), "PASS");
console.log("Config fingerprint digest cache (warm == cold == server on default-sized lists): PASS");

// fengari wraps integers at 32 bits and formats -0.0 as "0.000000"; Lua 5.4 does neither. When the
// real Lua 5.4 that `npm run bench:client` builds is present, run the same client/server comparison
// there too, including the signed-zero case only it can observe. CI usually has no such binary.
{
  const realLua = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "node_modules", ".cache",
    "wails-bench-client", "lua-5.4.7", "src", "lua");
  if (fs.existsSync(realLua)) {
    const { execFileSync } = await import("node:child_process");
    const output = execFileSync(realLua, ["-"], { encoding: "utf8", input: `
local Trusted = { next = next, type = type, tostring = tostring, string = { byte = string.byte, format = string.format },
    detectionFingerprintKeyPlans = {}, detectionFingerprintDigests = { count = 0 } }
local WailsSessionSecurityPrivate = { detectionFingerprintKeyPlans = {} }
local LPH_ATTRIBUTES, VM, PRESET, ERROR_HANDLING = function() end, function() end, function() end, function() end
local LPH_ATTRIBUTES, VM, PRESET, ERROR_HANDLING = function() end, function() end, function() end, function() end
${clientFingerprintBlock}
${serverFingerprintBlock}
assert(math.type(1) == 'integer' and string.format('%.6f', -0.0) == '-0.000000', 'not a real Lua 5.4')
local server = WailsSessionSecurityPrivate.detectionConfigFingerprint
local config, policy = { NoClip = true, AimBot = false }, { Objects = {}, Values = { 1.25, -1, 2^62 } }
for index = 1, 212 do policy.Objects[index] = 'prop_object_' .. index end
policy.NegativeZero, policy.Zero = -0.0, 0
for round = 1, 3 do
    assert(detectionConfigFingerprint(config, policy) == server(config, policy), 'round ' .. round)
    policy.Objects[round] = 'changed_' .. round
end
io.write('PASS')
` });
    assert.equal(output, "PASS");
    console.log("Config fingerprint client == server in real Lua 5.4 (exact integers, signed zero): PASS");
  } else {
    console.log("Config fingerprint in real Lua 5.4: skipped (run `npm run bench:client` once to build it)");
  }
}

function serializeV9WithProductionLua() {
  const script = `
local Trusted = {
    tostring = tostring,
    next = next,
    type = type,
    rawget = rawget,
    rawset = rawset,
    pcall = pcall,
    math = { floor = math.floor },
    table = { sort = table.sort, concat = table.concat },
    string = { byte = string.byte, format = string.format },
    -- Temporary DEBUG-PROFILERSCOPE helpers bracketing the heartbeat's config/mac/send lanes.
    profilerScopeBegin = function() end,
    profilerScopeEnd = function() end,
}
Trusted.detectionFingerprintKeyPlans = {}
Trusted.detectionFingerprintDigests = { count = 0 }
local LPH_ATTRIBUTES, VM, PRESET, ERROR_HANDLING = function() end, function() end, function() end, function() end
local LPH_ATTRIBUTES, VM, PRESET, ERROR_HANDLING = function() end, function() end, function() end, function() end
${clientFingerprintBlock}
local sessionToken = "0123456789abcdef0123456789abcdef"
local transportSessionId = "${"b2".repeat(16)}"
local transportEpoch = 77
local clientBootGeneration = "BootGenerationA17"
local heartbeatBrowserCapability = "${"a1".repeat(32)}"
local heartbeatCounter = 101
local tamperCount = 2
local liveStateCounter = 303
local clientFullyInitialized = true
local detectionConfigRevision = 404
local detectionConfig = { NoClip = true, AntiTamper = false, Zeta = true }
local trustedSessionState = { legacyDetectionPolicy = {} }
local gameplayProofRevision = 505
local gameplayProofEnabled = false
local clientDevMode = true
local nativeWatchRevision = 606
local nativeWatchExpectedEnabled = true
local securityThreadPulses = {
    nativeWatch = 707,
    heartbeat = 808,
    chunkEnvironment = 909,
    globalWatchdog = 1001,
    nativeExecWatchdog = 1102,
    nativeCrossCheck = 1203,
    gameplayThread = 1304,
    gameplayDecision = 1405,
}
local function gameplayPulseReader() return 1304, true end
local privateInternalApis = { GameplayThreadPulseReader = gameplayPulseReader }
local trustedDebugReferenceBaseline = { gameplayThreadPulseReader = gameplayPulseReader }
local nativeSnapshot = { __wailsGameplayThreadPulseReader = gameplayPulseReader }
local function reportTamper() error("unexpected clean heartbeat tamper") end
local function heartbeatTamperReason() return "tamper:A" end
local function heartbeatDetectionReportWitness() return "77,404,NoClip,reason-code" end
local function readClientTimer() return 100 end
Trusted.clientProfiler = { record = function() end }
${clientV9SerializerBlock}
return plaintext
`;
  return runLua(script);
}

function parseV9WithProductionLua(plaintext) {
  const script = `
${serverV9ParserBlock}
if sessionPart == nil then return "NIL" end
return table.concat({
    sessionPart,
    transportSessionIdPart,
    tostring(transportSessionEpoch),
    bootGeneration,
    browserGenerationPart,
    tostring(counter),
    tostring(tamperCount),
    tamperFinding,
    reportWitness,
    tostring(liveStateCounter),
    clientReadyWitness and "1" or "0",
    tostring(configRevision),
    configFingerprintPart,
    tostring(proofRevision),
    proofEnabled and "1" or "0",
    tostring(nativeWatchRevision),
    nativeWatchEnabled and "1" or "0",
    tostring(nativeWatchPulse),
    tostring(heartbeatPulse),
    tostring(chunkPulse),
    tostring(globalPulse),
    tostring(nativeExecPulse),
    tostring(crossCheckPulse),
    tostring(gameplayPulse),
    tostring(gameplayDecisionPulse),
    clientDevMode and "1" or "0",
}, string.char(31))
`;
  return runLua(`local plaintext = ${luaStringLiteral(Buffer.from(plaintext, "utf8"))}\n${script}`);
}

function validateV9ShapeWithProductionLua(plaintext) {
  const script = `
local WailsSessionSecurityPrivate = {}
${serverGenerationValidationBlock}
${serverHeartbeatPulseShapeBlock}
local function logMalformedHeartbeatPacket() end
WailsSessionSecurityPrivate.disconnectClientSession = function()
    return "REJECT"
end
local src = 1
local tag = string.rep("0", 32)
local identityToken = "0123456789abcdef0123456789abcdef"
local identityTransportSessionId = "${"b2".repeat(16)}"
local identityTransportSessionEpoch = 77
${serverV9ShapeGuardBlock}
return "ACCEPT"
`;
  return runLua(`local plaintext = ${luaStringLiteral(Buffer.from(plaintext, "utf8"))}\n${script}`);
}

function replaceV9Field(plaintext, index, value) {
  const fields = plaintext.split("|");
  assert.equal(fields.length, 27, "v9 test fixture must contain the prefix plus 26 fields");
  fields[index] = value;
  return fields.join("|");
}

const productionV9Plaintext = serializeV9WithProductionLua();
const expectedV9Fields = [
  "0123456789abcdef0123456789abcdef",
  "b2".repeat(16),
  "77",
  "BootGenerationA17",
  "a1".repeat(32),
  "101",
  "2",
  "tamper:A",
  "77,404,NoClip,reason-code",
  "303",
  "1",
  "404",
  clientFingerprint,
  "505",
  "0",
  "606",
  "1",
  "707",
  "808",
  "909",
  "1001",
  "1102",
  "1203",
  "1304",
  "1405",
  // Dev mode: server-owned state the client only mirrors, authenticated so an overwritten local
  // is provable rather than merely suspected.
  "1",
];
assert.deepEqual(
  parseV9WithProductionLua(productionV9Plaintext).split(String.fromCharCode(31)),
  expectedV9Fields,
  "production v9 serializer/parser field order drifted",
);

const productionWireKey = crypto.randomBytes(32);
const productionWireBytes = Buffer.from(productionV9Plaintext, "utf8");
const productionClientTag = macWithLua(clientPolyBlock, productionWireKey, productionWireBytes);
const productionServerTag = macWithLua(serverPolyAndLookup, productionWireKey, productionWireBytes);
assert.equal(
  productionClientTag.toString("hex"),
  productionServerTag.toString("hex"),
  "the exact serialized v9 frame must authenticate identically on client and server",
);
assert.equal(
  parseV9WithProductionLua(productionV9Plaintext.replace(/\|[^|]+$/, "")),
  "NIL",
  "a v9 frame missing its last witness field must not parse",
);
assert.equal(
  parseV9WithProductionLua(`${productionV9Plaintext}|extra`),
  "NIL",
  "a v9 frame with an extra field must not parse",
);
assert.equal(
  parseV9WithProductionLua(productionV9Plaintext.replace(/^v9\|/, "v8|")),
  "NIL",
  "a legacy protocol prefix must not enter the v9 parser",
);
const reorderedFields = productionV9Plaintext.split("|");
[reorderedFields[18], reorderedFields[19]] = [reorderedFields[19], reorderedFields[18]];
const reorderedPlaintext = reorderedFields.join("|");
assert.notEqual(
  macWithLua(serverPolyAndLookup, productionWireKey, Buffer.from(reorderedPlaintext, "utf8")).toString("hex"),
  productionClientTag.toString("hex"),
  "reordering two syntactically valid witnesses must invalidate the original frame tag",
);
assert.equal(
  validateV9ShapeWithProductionLua(productionV9Plaintext),
  "ACCEPT",
  "the production v9 fixture must pass the exact server shape guard",
);
for (const [label, invalidPlaintext] of [
  ["proofEnabled outside the binary domain", replaceV9Field(productionV9Plaintext, 15, "2")],
  ["nativeWatchEnabled outside the binary domain", replaceV9Field(productionV9Plaintext, 17, "2")],
  ["config revision above the protocol maximum", replaceV9Field(productionV9Plaintext, 12, "1000000000001")],
  ["heartbeat pulse above the protocol maximum", replaceV9Field(productionV9Plaintext, 19, "1000000000001")],
  ["zero tamper count with a finding", replaceV9Field(productionV9Plaintext, 7, "0")],
  [
    "positive tamper count without a finding",
    replaceV9Field(replaceV9Field(productionV9Plaintext, 7, "1"), 8, "-"),
  ],
]) {
  assert.equal(
    validateV9ShapeWithProductionLua(invalidPlaintext),
    "REJECT",
    `production v9 shape guard must reject ${label}`,
  );
}

// --- Part 6: exact bounded policy-history semantics (multiple updates, copy, TTL, wrap) --------

const timerSource = extract(server, "function WailsSessionSecurityPrivate.timerDelta(",
  "function WailsSessionSecurityPrivate.ensureConnectionEpoch(").replace(/\r\n/g, "\n");
const deltaBody = extract(timerSource, "    local delta =", "    return delta\nend");
assert.ok(timerSource.includes("function WailsSessionSecurityPrivate.timerElapsed(later, earlier) LPH_ATTRIBUTES(VM(NONE))\n"
  + deltaBody + "    return delta >= 0 and delta or 0\nend"),
"elapsed must retain exactly the delta arithmetic and all live modulus/half-range reads");
assert.equal((server.match(/function WailsSessionSecurityPrivate\.timerDelta\(/g) || []).length, 1);
assert.doesNotMatch(server, /timerDelta\s*=|rawset\([^\n]*['"]timerDelta['"]/,
  "timerDelta must not become a replaceable policy hook behind the inlined arithmetic");
const pulseValidator = extract(server, "local HEARTBEAT_SECURITY_PULSE_MAX =",
  "local function validateNativeWatchPulse(");
const timerEquivalenceResult = runLua(`
local WailsSessionSecurityPrivate = {}
${timerSource}
local newElapsed = WailsSessionSecurityPrivate.timerElapsed
local originalDelta = WailsSessionSecurityPrivate.timerDelta
local function oldElapsed(later, earlier)
    local delta = WailsSessionSecurityPrivate.timerDelta(later, earlier)
    return delta >= 0 and delta or 0
end
local trace, calls, failAt, token = {}, 0, 0, {}
WailsSessionSecurityPrivate.timerDelta = function(...)
    calls = calls + 1
    return originalDelta(...)
end
local function note(label)
    trace[#trace + 1] = label
    if #trace == failAt then error(token, 0) end
end
setmetatable(WailsSessionSecurityPrivate, { __index = function(_, key)
    note(key)
    if key == 'timerModulus' then return 4294967296 end
    if key == 'timerHalfRange' then return 2147483648 end
end })
local function encode(value)
    if value == token then return 'error-token' end
    if type(value) == 'table' then return 'boxed:' .. tostring(value.value) end
    if type(value) == 'string' then value = value:gsub('^.-:%d+: ', '') end
    return type(value) .. ':' .. tostring(value)
end
local function resultText(result)
    local out = { tostring(result.n) }
    for index = 1, result.n do out[#out + 1] = encode(result[index]) end
    return table.concat(out, '|')
end
local boxMeta, box = {}, nil
local function number(value) return type(value) == 'table' and value.value or value end
box = function(value) return setmetatable({ value = value }, boxMeta) end
boxMeta.__mod = function(a, b) note('mod'); return box(number(a) % number(b)) end
boxMeta.__sub = function(a, b) note('sub'); return box(number(a) - number(b)) end
boxMeta.__le = function(a, b) note('le'); return number(a) <= number(b) end
local function execute(fn, later, earlier, failure)
    trace, calls, failAt = {}, 0, failure
    local result = table.pack(pcall(fn, later, earlier))
    assert(calls == (fn == oldElapsed and 1 or 0), 'one forwarding call removed even on error paths')
    return resultText(result) .. '/' .. table.concat(trace, ',')
end
local values = table.pack(nil, false, true, {}, function() end, 'bad', '12',
    -8589934593.0, -4294967296.0, -2147483648.0, -1, -0.5, 0, 0.5, 1,
    2147483647.0, 2147483648.0, 2147483649.0, 4294967295.0, 4294967296.0,
    4294967297.0, 8589934592.0, 9007199254740991.0, math.huge, -math.huge, 0 / 0,
    math.mininteger, math.maxinteger)
local scalarCases = 0
for a = 1, values.n do for b = 1, values.n do
    assert(execute(newElapsed, values[a], values[b], 0) == execute(oldElapsed, values[a], values[b], 0),
        'elapsed value/error equivalence: ' .. a .. '/' .. b)
    scalarCases = scalarCases + 1
end end
for _, pair in ipairs({ { 5, 2 }, { 2, 5 }, { 0, 2147483648.0 }, { 50, 4294967200.0 } }) do
    for failure = 0, 13 do
        assert(execute(newElapsed, box(pair[1]), box(pair[2]), failure)
            == execute(oldElapsed, box(pair[1]), box(pair[2]), failure), 'metamethod/field-read order')
        scalarCases = scalarCases + 1
    end
end
failAt = 0
assert(newElapsed(50, 4294967200.0) == 146 and newElapsed(1, 2) == 0)
assert(newElapsed(2147483648.0, 0) == 0 and newElapsed(2147483647.0, 0) == 2147483647.0)
assert(newElapsed(1.5, 0.25) == 1.25 and newElapsed(0 / 0, 0) == 0)

local heartbeatKeyBatches, DEV, logs = {}, true, {}
local function logPlayerDev(src, message) logs[#logs + 1] = src .. ':' .. message end
${pulseValidator}
local function pulseRun(fn, target, change, acceptedAt, invalidStamp)
    WailsSessionSecurityPrivate.timerElapsed = fn
    heartbeatKeyBatches, logs, trace, calls, failAt = { [1] = {} }, {}, {}, 0, 0
    local pulses = {}; for _, field in ipairs(HEARTBEAT_SECURITY_PULSE_FIELDS) do pulses[field.key] = 10 end
    assert(validateHeartbeatSecurityPulses(1, 100, pulses))
    local state = heartbeatKeyBatches[1].securityPulses
    local originals = {}; for _, field in ipairs(HEARTBEAT_SECURITY_PULSE_FIELDS) do originals[field.key] = state[field.key] end
    for index, field in ipairs(HEARTBEAT_SECURITY_PULSE_FIELDS) do
        pulses[field.key] = 11
        if index == target then
            pulses[field.key] = 10 + change
            if invalidStamp then state[field.key].lastAdvancedAt = 'invalid' end
        end
    end
    local result = table.pack(pcall(validateHeartbeatSecurityPulses, 1, acceptedAt, pulses))
    if target == 0 then
        assert(result.n == 5 and result[1] and result[2] and result[5], 'seven healthy lanes advance')
        assert(calls == (fn == oldElapsed and 7 or 0), 'seven forwarding calls removed per healthy heartbeat')
    end
    local out = { resultText(result), table.concat(logs, ','), table.concat(trace, ',') }
    for _, field in ipairs(HEARTBEAT_SECURITY_PULSE_FIELDS) do
        local entry = state[field.key]
        assert(entry == originals[field.key], 'pulse-state identity changed')
        out[#out + 1] = field.key .. ':' .. tostring(entry.value) .. ':'
            .. tostring(entry.lastAdvancedAt) .. ':' .. tostring(entry.advanced)
    end
    return table.concat(out, '|')
end
local pulseCases = 0
for target = 0, 7 do for _, change in ipairs({ -1, 0, 1 }) do
    for _, acceptedAt in ipairs({ 200, 30100, 30101, 75101, 4294967290.0, 50 }) do
        for _, invalidStamp in ipairs({ false, true }) do
            assert(pulseRun(newElapsed, target, change, acceptedAt, invalidStamp)
                == pulseRun(oldElapsed, target, change, acceptedAt, invalidStamp), 'pulse result/state/error changed')
            pulseCases = pulseCases + 1
        end
    end
end end
return scalarCases .. ',' .. pulseCases
`);
assert.equal(timerEquivalenceResult, "840,288");
console.log("Server elapsed timer arithmetic: PASS (840 value/error/metamethod cases + 288 heartbeat pulse cases; seven inner calls removed per healthy heartbeat)");

// Only the iterator headers change: the private seven-lane list never escapes or gains holes.
const numericPulseLoop = /for index = 1, #HEARTBEAT_SECURITY_PULSE_FIELDS do\r?\n\s+local field = HEARTBEAT_SECURITY_PULSE_FIELDS\[index\]/g;
assert.equal([...pulseValidator.matchAll(numericPulseLoop)].length, 5);
assert.doesNotMatch(pulseValidator, /ipairs\(HEARTBEAT_SECURITY_PULSE_FIELDS\)/);
assert.equal((server.match(/HEARTBEAT_SECURITY_PULSE_FIELDS/g) || []).length, 11,
  "the private dense lane list must remain confined to its declaration and five read-only walks");
const oldPulseValidator = pulseValidator.replace(numericPulseLoop,
  "for _, field in ipairs(HEARTBEAT_SECURITY_PULSE_FIELDS) do");
const pulseFactory = (source) => `function(context)
    local heartbeatKeyBatches, DEV = context.batches, context.dev
    local function logPlayerDev(src, message)
        context.logs[#context.logs + 1] = src .. ':' .. message
        if context.mode == 'log-error' then error(context.token, 0) end
    end
    local function ipairs(values)
        context.starts = context.starts + 1
        local iterator, state, index = originalIpairs(values)
        return function(...)
            context.steps = context.steps + 1
            return iterator(...)
        end, state, index
    end
    local WailsSessionSecurityPrivate = { timerElapsed = function(later, earlier)
        context.timers = context.timers + 1
        context.trace[#context.trace + 1] = 'timer:' .. tostring(earlier)
        if context.mode == 'timer-error' and context.timers == context.lane then error(context.token, 0) end
        return elapsed(later, earlier)
    end }
    ${source}
    assert(#HEARTBEAT_SECURITY_PULSE_FIELDS == 7)
    for index = 1, 7 do assert(HEARTBEAT_SECURITY_PULSE_FIELDS[index].key == names[index]) end
    return validateHeartbeatSecurityPulses
end`;
const pulseLoopResult = runLua(`
local originalIpairs = ipairs
local names = { 'heartbeat', 'chunk', 'global', 'nativeExec', 'crossCheck', 'gameplay', 'gameplayDecision' }
local WailsSessionSecurityPrivate = { timerModulus = 4294967296, timerHalfRange = 2147483648 }
${timerSource}
local elapsed = WailsSessionSecurityPrivate.timerElapsed
local factories = { ${pulseFactory(oldPulseValidator)}, ${pulseFactory(pulseValidator)} }
local function execute(factory, old, mode, lane, dev, now)
    local context = { batches = { [1] = { securityPulses = {} } }, mode = mode, lane = lane,
        dev = dev, starts = 0, steps = 0, timers = 0, trace = {}, logs = {}, token = {} }
    local state, pulses, originals, backings = context.batches[1].securityPulses, {}, {}, {}
    for index, name in originalIpairs(names) do
        pulses[name] = (mode == 'pending' or mode == 'log-error') and 10 or 11
        local backing = { value = 10, lastAdvancedAt = 100, advanced = false }
        backings[name] = backing
        state[name] = setmetatable({}, {
            __index = function(_, key)
                context.trace[#context.trace + 1] = 'read:' .. name .. ':' .. key
                return backing[key]
            end,
            __newindex = function(_, key, value)
                context.trace[#context.trace + 1] = 'write:' .. name .. ':' .. key .. ':' .. tostring(value)
                if mode == 'write-error' and index == lane and key == 'value' then error(context.token, 0) end
                backing[key] = value
            end,
        })
        originals[name] = state[name]
        if index == lane then
            if mode == 'missing-lane' then state[name] = nil end
            if mode == 'nil-pulse' or mode == 'read-error' then pulses[name] = nil end
            if mode == 'false-pulse' then pulses[name] = false end
            if mode == 'bad-pulse' then pulses[name] = 'bad' end
            if mode == 'regression' then pulses[name] = 9 end
            if mode == 'stationary' then pulses[name] = 10 end
            if mode == 'bad-stamp' then backing.lastAdvancedAt = 'bad' end
        end
    end
    setmetatable(pulses, { __index = function(_, key)
        context.trace[#context.trace + 1] = 'pulse-read:' .. key
        if mode == 'read-error' then error(context.token, 0) end
    end })
    if mode == 'missing-batch' then context.batches[1] = nil end
    if mode == 'initialize' then context.batches[1].securityPulses = nil end
    local fn, output = factory(context), {}
    for round = 1, 2 do
        local result = table.pack(pcall(fn, 1, now, pulses))
        if mode == 'healthy' and round == 1 then
            assert(result.n == 5 and result[1] == true and result[2] == true and result[5] == true)
            assert(context.starts == (old and 3 or 0) and context.steps == (old and 24 or 0),
                'three iterator factories and 24 iterator calls disappear on an established healthy heartbeat')
        end
        if mode == 'initialize' and round == 1 then
            assert(result.n == 5 and result[1] == true and result[2] == true and result[5] == false)
            assert(context.starts == (old and 2 or 0) and context.steps == (old and 9 or 0))
        end
        output[#output + 1] = tostring(result.n)
        for index = 1, result.n do
            local value = result[index]
            if value == context.token then value = 'error-token'
            elseif type(value) == 'string' then value = value:gsub('^.-:%d+: ', '') end
            output[#output + 1] = type(value) .. ':' .. tostring(value)
        end
    end
    local current = context.batches[1] and context.batches[1].securityPulses
    if mode ~= 'initialize' and mode ~= 'missing-batch' then assert(current == state) end
    for _, name in originalIpairs(names) do
        local entry = current and current[name]
        if entry then
            if mode ~= 'initialize' then assert(entry == originals[name]); entry = backings[name] end
            output[#output + 1] = name .. ':' .. tostring(entry.value) .. ':' .. tostring(entry.lastAdvancedAt)
                .. ':' .. tostring(entry.advanced)
        else output[#output + 1] = name .. ':missing' end
    end
    if mode == 'pending' and dev then assert(#context.logs <= 1, 'unchanged pending lanes log only once') end
    output[#output + 1] = 'announced:' .. tostring(current and current.announcedPendingLanes)
    output[#output + 1] = table.concat(context.logs, ',')
    output[#output + 1] = table.concat(context.trace, ',')
    return table.concat(output, '|')
end
local cases = 0
for _, mode in originalIpairs({ 'healthy', 'missing-batch', 'initialize', 'pending', 'missing-lane',
    'nil-pulse', 'false-pulse', 'bad-pulse', 'regression', 'stationary', 'bad-stamp', 'timer-error',
    'read-error', 'write-error', 'log-error' }) do
    for lane = 0, 7 do for _, dev in originalIpairs({ false, true }) do
        for _, now in originalIpairs({ 200, 30100, 30101, 75100, 75101, 50 }) do
            assert(execute(factories[1], true, mode, lane, dev, now)
                == execute(factories[2], false, mode, lane, dev, now),
                mode .. '/' .. lane .. '/' .. tostring(dev) .. '/' .. now)
            cases = cases + 1
        end
    end end
end
return tostring(cases)
`);
assert.equal(pulseLoopResult, "1440");
console.log("Server pulse iterator removal: PASS (1440 two-round value/error/state/log-order cases; 3 ipairs + 24 iterator calls removed per healthy heartbeat)");

// The batch is private: init stores only the decoder's fresh dense 32-byte-string array;
// rotation/drop discard it, and only append plus the two fresh-array compactions write keys.
const refillSource = extract(server, "local function maybeRefillHeartbeatKeys(",
  "local function normalizeDetectionReportId(").replace(/\r\n/g, "\n");
const offsetAppend = "    local keyCount = #batch.keys\n"
  + "    local firstCounter = batch.startCounter + keyCount + 1\n"
  + "    for i = 1, #rawKeys do\n        batch.keys[keyCount + i] = rawKeys[i]\n    end\n";
const previousAppend = "    local firstCounter = batch.startCounter + #batch.keys + 1\n"
  + "    for i = 1, #rawKeys do\n        batch.keys[#batch.keys + 1] = rawKeys[i]\n    end\n";
assert.equal(refillSource.split(offsetAppend).length, 2);
const oldRefillSource = refillSource.replace(offsetAppend, previousAppend);
assert.doesNotMatch(refillSource, /table\.move/);
assert.equal((server.match(/heartbeatKeyBatches\[src\]\s*=/g) || []).length, 4);
assert.match(server, /heartbeatKeyBatches\[src\] = \{\s*keys = decodedKeys,/);
assert.equal((server.match(/(?:batch|heartbeatBatch)\.keys(?:\[[^\n]*\])?\s*=/g) || []).length, 3);
const keyDecoderSource = extract(server, "local function decodeHeartbeatKeyBatchJson(",
  "local function decodeTransportSessionIdentity(");
const acceptedKeyCompaction = extract(server, "    local usedKeyIndex = heartbeatBatch and",
  "    maybeRefillHeartbeatKeys(src, heartbeatBatch, counter)");
const refillFactory = (source) => `function(context)
    local sessionTokens = context.tokens
    local HEARTBEAT_KEY_REFILL_THRESHOLD, HEARTBEAT_KEY_REFILL_EVENT = 60, 'key-refill'
    local function keyLength(keys) context.lengthReads = context.lengthReads + 1; return #keys end
    local function GetGameTimer()
        context.note('clock'); if context.mode == 'clock-error' then error(context.token, 0) end
        return context.now
    end
    local WailsSessionSecurityPrivate = { timerElapsed = function(later, earlier)
        context.note('elapsed:' .. later .. ':' .. earlier)
        if context.mode == 'timer-error' then error(context.token, 0) end
        return elapsed(later, earlier)
    end }
    local function logDev(message)
        context.note('log:' .. message)
        if context.mode == 'log-error' then error(context.token, 0) end
    end
    local function TriggerClientEvent(...)
        local args = table.pack(...)
        context.note('send:' .. args.n .. ':' .. table.concat(args, '|', 1, args.n))
        if context.mode == 'send-error' then error(context.token, 0) end
    end
    local function ingress()
        context.note('resolve')
        if context.mode == 'resolve-error' then error(context.token, 0) end
        return { wailsHeartbeatKeyRefill = function(_, src)
            context.note('ingress:' .. src); context.issued = context.issued + 1
            if context.mode == 'ingress-error' then error(context.token, 0) end
            if context.mode == 'ingress-nil' then return nil end
            if context.mode == 'ingress-false' then return false end
            return 'packet:' .. context.issued, 'unused-extra-result'
        end }
    end
    -- Substitute only Cfx's JSON boundary. The real production decoder validates every key.
    local json = { decode = function(value)
        context.note('decode:' .. value)
        if context.mode == 'decode-error' or context.mode == 'log-error' then error(context.token, 0) end
        if context.mode == 'decoded-nil' then return nil end
        if context.mode == 'decoded-scalar' then return 123 end
        if context.mode == 'decoded-empty' then return {} end
        local values = {}
        for index = 1, context.added do
            local key = makeKey(index + context.issued * 641)
            values[index] = (key:gsub('.', function(byte) return string.format('%02x', string.byte(byte)) end))
        end
        if context.mode == 'decoded-gap' then values = { values[1], nil, values[1], values[1] } end
        if context.mode == 'bad-hex' then values[1] = 'zz' .. values[1]:sub(3) end
        if context.mode == 'short-key' then values[1] = values[1]:sub(3) end
        if context.mode == 'long-key' then values[1] = values[1] .. '00' end
        return values
    end }
    ${keyDecoderSource}
    ${source}
    return maybeRefillHeartbeatKeys
end`;
const refillResult = runLua(`
local LPH_ATTRIBUTES, VM, PRESET, ERROR_HANDLING = function() end, function() end, function() end, function() end
${extract(server, "local hexToBytesServer = (function()", "local function decodeHeartbeatKeyBatchJson(batchJson)")}
local WailsSessionSecurityPrivate = { timerModulus = 4294967296, timerHalfRange = 2147483648 }
${timerSource}
local elapsed = WailsSessionSecurityPrivate.timerElapsed
local function makeKey(index) return string.rep(string.char(index % 256), 31) .. string.char(math.floor(index / 256) % 256) end
local factories = { ${refillFactory(oldRefillSource)}, ${refillFactory(refillSource)},
    ${refillFactory(oldRefillSource.replaceAll("#batch.keys", "keyLength(batch.keys)"))},
    ${refillFactory(refillSource.replaceAll("#batch.keys", "keyLength(batch.keys)"))} }
local function execute(factory, options)
    local originalKeys, metadata = {}, {}
    for index = 1, options.count do originalKeys[index] = makeKey(index) end
    local batch = { keys = originalKeys, startCounter = options.start or 0, fingerprint = 'unchanged',
        securityPulses = metadata, issuedAt = 12, refillAttemptAt = options.attempt }
    if options.pending then
        batch.pendingRefill = { firstCounter = options.pending, lastSentAt = options.sent or 100, json = 'original-json' }
    end
    local context = { mode = options.mode or 'good', added = options.added or 320,
        tokens = {}, token = {}, issued = 0, lengthReads = 0, trace = {} }
    local aliases, pendingAliases = { originalKeys }, {}
    local function id(list, value)
        if not value then return 0 end
        for index = 1, #list do if list[index] == value then return index end end
        list[#list + 1] = value; return #list
    end
    local function snapshot()
        assert(batch.securityPulses == metadata and batch.fingerprint == 'unchanged' and batch.issuedAt == 12)
        local parts = { tostring(batch.startCounter), tostring(batch.refillAttemptAt),
            'keys:' .. id(aliases, batch.keys), 'pending:' .. id(pendingAliases, batch.pendingRefill) }
        for _, keys in ipairs(aliases) do
            assert(getmetatable(keys) == nil)
            for index = 1, #keys do assert(type(keys[index]) == 'string' and #keys[index] == 32) end
            parts[#parts + 1] = #keys .. ':' .. table.concat(keys)
        end
        for _, pending in ipairs(pendingAliases) do
            parts[#parts + 1] = pending.firstCounter .. ':' .. pending.lastSentAt .. ':' .. pending.json
        end
        return table.concat(parts, '/')
    end
    context.note = function(label) context.trace[#context.trace + 1] = label .. '/' .. snapshot() end
    local fn, steps = factory(context), options.steps or { { options.now or 10000, options.counter or 1 } }
    for index, step in ipairs(steps) do
        context.now = step[1]; context.tokens[7] = 'current-token-' .. index
        local counter, heartbeatBatch = step[2], batch
        if options.missing then heartbeatBatch = nil end
        if options.accepted then ${acceptedKeyCompaction} end
        local result = table.pack(pcall(fn, 7, heartbeatBatch, counter))
        if options.missing then assert(result.n == 1 and result[1] == true and #context.trace == 0) end
        local values = { tostring(result.n) }
        for slot = 1, result.n do
            local value = result[slot]
            if value == context.token then value = 'error-token'
            elseif type(value) == 'string' then value = value:gsub('^.-:%d+: ', '') end
            values[#values + 1] = type(value) .. ':' .. tostring(value)
        end
        context.note('result:' .. table.concat(values, '|'))
    end
    return table.concat(context.trace, '\\n'), context.lengthReads, batch
end
local cases = 0
local function check(options)
    assert(execute(factories[1], options) == execute(factories[2], options),
        (options.mode or 'good') .. ':' .. options.count .. ':' .. tostring(options.counter))
    cases = cases + 1
end
for _, count in ipairs({ 0, 1, 59, 60, 255, 256, 320, 640 }) do
    for _, consumed in ipairs({ 0, 1, 255, 256, count }) do
        if consumed <= count then for _, added in ipairs({ 1, 320 }) do
            check({ count = count, start = 1000, counter = 1000 + consumed, added = added })
        end end
    end
end
for _, mode in ipairs({ 'clock-error', 'resolve-error', 'ingress-error', 'ingress-nil', 'ingress-false',
    'decode-error', 'decoded-nil', 'decoded-scalar', 'decoded-empty', 'decoded-gap', 'bad-hex',
    'short-key', 'long-key', 'send-error', 'log-error' }) do
    for _, accepted in ipairs({ false, true }) do
        check({ count = 320, counter = 261, mode = mode, accepted = accepted })
    end
end
check({ count = 0, missing = true, mode = 'clock-error' })
for _, mode in ipairs({ 'good', 'timer-error', 'send-error' }) do
    for _, now in ipairs({ 5099, 5100, 10099, 10100 }) do
        check({ count = 320, counter = 261, pending = 321, sent = 100, now = now, mode = mode })
        check({ count = 320, counter = 261, attempt = 100, now = now, mode = mode })
    end
end
check({ count = 640, counter = 321, pending = 321 })
check({ count = 320, counter = 261, attempt = 4294967200.0, now = 50 })
check({ count = 320, counter = 261, pending = 321, sent = 4294967200.0, now = 50 })
for _, accepted in ipairs({ false, true }) do
    check({ count = 320, accepted = accepted, steps = {
        { 522000, 261 }, { 526999, 262 }, { 527000, 264 }, { 642000, 321 },
        { 1162000, 581 }, { 1282000, 641 }, { 1802000, 901 },
    } })
end
local options = { count = 320, counter = 261 }
local oldTrace, oldReads = execute(factories[3], options)
local newTrace, newReads, result = execute(factories[4], options)
assert(oldTrace == execute(factories[1], options) and newTrace == execute(factories[2], options))
assert(oldReads == 323 and newReads == 3, 'exactly 320 length reads removed without metatables on key arrays')
assert(result.startCounter == 261 and #result.keys == 379 and result.pendingRefill.firstCounter == 321)
for index = 1, 59 do assert(result.keys[index] == makeKey(index + 261)) end
for index = 1, 320 do assert(result.keys[59 + index] == makeKey(index + 641)) end
return cases .. ':320'
`);
assert.equal(refillResult, "120:320");
console.log("Server heartbeat refill offset append: PASS (120 complete refill/lifecycle cases; 320 length reads removed per 320-key append)");

const serverPolicyHistoryBlock = extract(
  server,
  "function WailsSessionSecurityPrivate.timerDelta",
  "WailsSessionSecurityPrivate.bytesToHex = (function()",
);
const policyHistoryResult = runLua(`
local now = 100
local function GetGameTimer() return now end
local LPH_ATTRIBUTES, VM, PRESET, ERROR_HANDLING = function() end, function() end, function() end, function() end
local LPH_ATTRIBUTES, VM, PRESET, ERROR_HANDLING = function() end, function() end, function() end, function() end
local WailsSessionSecurityPrivate = {
    timerModulus = 4294967296,
    timerHalfRange = 2147483648,
    connectionEpochs = {},
    nextConnectionEpoch = 0,
    detectionConfigRevision = 10,
    detectionConfigHistory = {},
    detectionConfigHistoryTtlMs = 120000,
    detectionConfigHistoryMax = 32,
}
${serverPolicyHistoryBlock}

local revision10 = { NoClip = true }
WailsSessionSecurityPrivate.recordDetectionConfigSnapshot(revision10, 10)
revision10.NoClip = false
WailsSessionSecurityPrivate.detectionConfigRevision = 11
local revision11 = { NoClip = false, AntiTamper = true }
WailsSessionSecurityPrivate.recordDetectionConfigSnapshot(revision11, 11)
WailsSessionSecurityPrivate.detectionConfigRevision = 12
local current = { NoClip = true, AntiTamper = true, Zeta = false }
local resolved10 = WailsSessionSecurityPrivate.resolveDetectionConfig(10, current)
local resolved11 = WailsSessionSecurityPrivate.resolveDetectionConfig(11, current)
local resolved12 = WailsSessionSecurityPrivate.resolveDetectionConfig(12, current)
local copyHeld = resolved10 and resolved10.NoClip == true
local multiUpdateHeld = resolved11 and resolved11.NoClip == false and resolved11.AntiTamper == true
local currentHeld = resolved12 == current

now = 120100
local expiredAtBoundary = WailsSessionSecurityPrivate.resolveDetectionConfig(10, current) == nil

WailsSessionSecurityPrivate.detectionConfigHistory = {}
WailsSessionSecurityPrivate.detectionConfigHistoryMax = 3
WailsSessionSecurityPrivate.detectionConfigHistoryTtlMs = 1000000
now = 200000
for revision = 1, 4 do
    WailsSessionSecurityPrivate.recordDetectionConfigSnapshot({ [tostring(revision)] = true }, revision)
end
WailsSessionSecurityPrivate.detectionConfigRevision = 5
local evictedOldest = WailsSessionSecurityPrivate.resolveDetectionConfig(1, {}) == nil
local retainedNext = WailsSessionSecurityPrivate.resolveDetectionConfig(2, {}) ~= nil
local bounded = #WailsSessionSecurityPrivate.detectionConfigHistory == 3

WailsSessionSecurityPrivate.detectionConfigHistory = {}
WailsSessionSecurityPrivate.detectionConfigHistoryMax = 32
WailsSessionSecurityPrivate.detectionConfigHistoryTtlMs = 200
WailsSessionSecurityPrivate.detectionConfigRevision = 20
now = 4294967200
WailsSessionSecurityPrivate.recordDetectionConfigSnapshot({ Wrap = true }, 19)
now = 50
local wrapStillValid = WailsSessionSecurityPrivate.resolveDetectionConfig(19, {}) ~= nil
now = 200
local wrapExpired = WailsSessionSecurityPrivate.resolveDetectionConfig(19, {}) == nil

return table.concat({
    tostring(copyHeld),
    tostring(multiUpdateHeld),
    tostring(currentHeld),
    tostring(expiredAtBoundary),
    tostring(evictedOldest),
    tostring(retainedNext),
    tostring(bounded),
    tostring(wrapStillValid),
    tostring(wrapExpired),
}, ",")
`);
assert.equal(
  policyHistoryResult,
  "true,true,true,true,true,true,true,true,true",
  "bounded config history must preserve exact snapshots across updates, eviction, TTL and timer wrap",
);

console.log("Config fingerprint client/server semantics + ordering/mutation vectors: PASS");
console.log("Heartbeat v9 production serializer/MAC/parser wire roundtrip: PASS");
console.log("Heartbeat v9 production shape guard negative semantics: PASS");
console.log("Bounded policy revision history semantics (copy/TTL/eviction/wrap): PASS");
console.log("\nWails heartbeat authentication end-to-end validation (real Lua VM + RFC oracle): PASS");
