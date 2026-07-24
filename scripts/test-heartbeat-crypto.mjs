#!/usr/bin/env node
// Executes the REAL heartbeat crypto - client.lua's heartbeatSeal and server.lua's
// heartbeatOpen, extracted verbatim, not reimplemented - in an actual Lua 5.3 VM (fengari) and
// validates it two ways: (1) byte-for-byte against Node's native chacha20-poly1305 (a real,
// independent, production implementation - not a self-consistency check), and (2) a full
// client-seals / server-opens round trip using the exact production functions, including tamper
// rejection.
//
// Why this exists, and why it matters more than it looks: this heartbeat shipped THREE real bugs
// before this test existed, and self-consistency testing (encrypt then decrypt with the same
// function recovers the plaintext) caught none of them:
//   1. The server stored the ingress.js-returned hex STRING itself as "the key" instead of
//      decoding it - every heartbeat decrypted to garbage against the wrong 64-byte "key".
//   2. The original pasted ChaCha20's quarter_round only ever reassigned two of its four words -
//      half the 32-byte key and the nonce/counter never got mixed by any of the 20 rounds, and
//      leaked back out of the keystream doubled (mod 2^32) - recoverable to ~31 bits per word
//      from a single observed packet.
//   3. Even after fixing #2, the fallback bit-math (no bit32/bit library) silently corrupted
//      results in a Lua build with 32-bit (not 64-bit) integers, because an addition/multiplication
//      that stays in Lua's native integer subtype can overflow before the "%2^32" masking pattern
//      used throughout this code ever runs.
// All three were only found by comparing against an INDEPENDENT reference (Node's real crypto
// module), not by re-reading the Lua or by round-tripping it against itself. That is what this
// test does, permanently, so a future change here can't reintroduce any of them unnoticed.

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

// The full, real client-side crypto block: hex helpers, nonce generator, ChaCha20, Poly1305,
// heartbeatSeal - verbatim from client.lua, nothing reimplemented here. Contiguous in the client
// file (all added together), unlike the server file - see below.
const clientCryptoBlock = extract(client, "local function hexToBytes(hex)", "local zumserver = trustedTriggerServerEvent");

// Server-side pieces are NOT contiguous in the file (hexToBytesServer sits near sendClientInit,
// far above ichpusteRauch/Poly1305/heartbeatOpen), so each is extracted separately and reassembled
// in dependency order below - concatenating hexToBytesServer..."-- Client sends every 5s" like the
// client side would also drag in sendClientInit, the whole watchdog loop, etc., which reference
// FXServer globals (AddEventHandler, DropPlayer, ...) this sandbox doesn't have.
const serverHexHelper = extract(server, "local function hexToBytesServer(hex)", "local function sendClientInit(src, rotateToken)");
const serverChachaAndPoly = extract(
  server,
  "local function ichpusteRauchrauswien",
  "-- Client sends every 5s",
);
const serverCryptoBlock = `${serverHexHelper}\n${serverChachaAndPoly}`;

function runLua(script) {
  const L = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(L);
  const status = lauxlib.luaL_dostring(L, Buffer.from(script, "binary"));
  if (status !== lua.LUA_OK) {
    throw new Error("Lua execution failed: " + lua.lua_tojsstring(L, -1));
  }
  return lua.lua_tojsstring(L, -1);
}

function luaStringLiteral(buf) {
  // \ddd decimal escapes, zero-padded to exactly 3 digits - Lua's \ddd escape greedily consumes
  // up to 3 decimal digits, so unpadded escapes back-to-back get misparsed into the wrong bytes.
  let out = '"';
  for (const b of buf) out += "\\" + String(b).padStart(3, "0");
  out += '"';
  return out;
}

function hexToBytesJs(hex) {
  return Buffer.from(hex, "hex");
}

// --- Part 1: client seal vs Node's real chacha20-poly1305, byte for byte -------------------

function sealWithLua(keyHex, nonceHex, plaintext) {
  const script = `
${clientCryptoBlock}
local function bytesToHexOut(s)
    local parts = {}
    for i = 1, #s do parts[i] = ('%02x'):format(string.byte(s,i)) end
    return table.concat(parts)
end
local key = hexToBytes(${JSON.stringify(keyHex)})
local nonce = hexToBytes(${JSON.stringify(nonceHex)})
local ct, tag = heartbeatSeal(key, nonce, ${luaStringLiteral(plaintext)})
return bytesToHexOut(ct) .. "|" .. bytesToHexOut(tag)
`;
  const [ctHex, tagHex] = runLua(script).split("|");
  return { ciphertext: hexToBytesJs(ctHex), tag: hexToBytesJs(tagHex) };
}

function nodeSeal(key, nonce, plaintext) {
  const cipher = crypto.createCipheriv("chacha20-poly1305", key, nonce, { authTagLength: 16 });
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return { ciphertext, tag };
}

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
for (const [label, plaintext] of fixedCases) {
  const key = crypto.randomBytes(32);
  const nonce = crypto.randomBytes(12);
  const lua_ = sealWithLua(key.toString("hex"), nonce.toString("hex"), plaintext);
  const node_ = nodeSeal(key, nonce, plaintext);
  assert.equal(lua_.ciphertext.toString("hex"), node_.ciphertext.toString("hex"), `ciphertext mismatch: ${label}`);
  assert.equal(lua_.tag.toString("hex"), node_.tag.toString("hex"), `tag mismatch: ${label}`);
  checked++;
}

for (let i = 0; i < 25; i++) {
  const key = crypto.randomBytes(32);
  const nonce = crypto.randomBytes(12);
  const plaintext = crypto.randomBytes(Math.floor(Math.random() * 40));
  const lua_ = sealWithLua(key.toString("hex"), nonce.toString("hex"), plaintext);
  const node_ = nodeSeal(key, nonce, plaintext);
  assert.equal(lua_.ciphertext.toString("hex"), node_.ciphertext.toString("hex"), `ciphertext mismatch: random#${i}`);
  assert.equal(lua_.tag.toString("hex"), node_.tag.toString("hex"), `tag mismatch: random#${i}`);
  checked++;
}

console.log(`Client heartbeatSeal matches Node's real chacha20-poly1305: PASS (${checked} cases)`);

// --- Part 2: full client-seals / server-opens round trip, using the real production functions --

function fullRoundTrip(keyHex, nonceHex, plaintext) {
  const script = `
${clientCryptoBlock}
${serverCryptoBlock}
local function bytesToHexOut(s)
    local parts = {}
    for i = 1, #s do parts[i] = ('%02x'):format(string.byte(s,i)) end
    return table.concat(parts)
end
local key = hexToBytes(${JSON.stringify(keyHex)})
local nonce = hexToBytes(${JSON.stringify(nonceHex)})
local ct, tag = heartbeatSeal(key, nonce, ${luaStringLiteral(Buffer.from(plaintext))})
local ok, opened = pcall(heartbeatOpen, key, nonce, ct, tag)
if not ok then return "ERROR:" .. tostring(opened) end
return "OK:" .. opened
`;
  return runLua(script);
}

for (let i = 0; i < 15; i++) {
  const key = crypto.randomBytes(32);
  const nonce = crypto.randomBytes(12);
  const counter = i + 1;
  const plaintext = `${counter}:${i % 2}`;
  const result = fullRoundTrip(key.toString("hex"), nonce.toString("hex"), plaintext);
  assert.equal(result, `OK:${plaintext}`, `round trip #${i} failed: ${result}`);
}
console.log("Client seal -> server open full round trip (production functions): PASS (15 cases)");

// --- Part 3: tamper rejection - a flipped ciphertext/tag byte must fail authentication -------

function tamperTest(mutate) {
  const key = crypto.randomBytes(32);
  const nonce = crypto.randomBytes(12);
  const plaintext = "42:0";
  const script = `
${clientCryptoBlock}
${serverCryptoBlock}
local function hexOut(s)
    local parts = {}
    for i = 1, #s do parts[i] = ('%02x'):format(string.byte(s,i)) end
    return table.concat(parts)
end
local key = hexToBytes(${JSON.stringify(key.toString("hex"))})
local nonce = hexToBytes(${JSON.stringify(nonce.toString("hex"))})
local ct, tag = heartbeatSeal(key, nonce, ${luaStringLiteral(Buffer.from(plaintext))})
MUTATE
local ok, opened = pcall(heartbeatOpen, key, nonce, ct, tag)
if not ok then return "ERROR" end
if opened == nil then return "REJECTED" end
return "ACCEPTED:" .. tostring(opened)
`.replace("MUTATE", mutate);
  return runLua(script);
}

const tamperResults = {
  "flipped ciphertext byte": tamperTest("ct = string.char(string.byte(ct,1) ~ 1) .. string.sub(ct,2)"),
  "flipped tag byte": tamperTest("tag = string.char(string.byte(tag,1) ~ 1) .. string.sub(tag,2)"),
  "truncated tag": tamperTest("tag = string.sub(tag,1,15)"),
  "empty tag": tamperTest("tag = ''"),
};

for (const [label, result] of Object.entries(tamperResults)) {
  assert.ok(
    result === "REJECTED" || result === "ERROR",
    `tamper case "${label}" was NOT rejected (got: ${result}) - authentication is not working`,
  );
}
console.log("Tamper rejection (flipped ciphertext/tag, truncated/empty tag): PASS");

console.log("\nWails heartbeat crypto end-to-end validation (real Lua VM + Node oracle): PASS");
