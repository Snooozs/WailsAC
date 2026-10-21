#!/usr/bin/env node

// Code/data watermark (AGENTS.md "Resource-Interlock"): owner-triggered from the Panel, purely
// forensic. Runs the shipped server.lua handler in a real Lua VM - NOT a live FXServer test.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { lua, lauxlib, lualib, to_luastring, to_jsstring } from "fengari";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const serverLua = fs.readFileSync(path.join(ROOT, "Wails/stuff/server/server.lua"), "utf8").replace(/\r\n/g, "\n");
const ingressJs = fs.readFileSync(path.join(ROOT, "Wails/stuff/server/ingress.js"), "utf8").replace(/\r\n/g, "\n");

const between = (source, start, end) => {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from);
  assert.ok(from >= 0 && to > from, `markers not found: ${start} .. ${end}`);
  return source.slice(from, to);
};

const handlerBlock = between(
  serverLua,
  "WailsSessionSecurityPrivate.watermarkFilePath = 'stuff/server/.wails-watermark'",
  "\nend)\n",
) + "\nend)";
assert.match(handlerBlock, /AddEventHandler\(Wails\.internalEvent\('wails:push:license_watermark'\), function\(capability, payloadJson\)/);
assert.match(handlerBlock, /if not guardInternalEvent\(capability, 'wails:push:license_watermark'\) then return end/);
// Never one of the checked/updated file sets - a watermark write must not be able to interact
// with the anti-crack hash check, the updater, or the resource-interlock mesh.
const integrityBlock = between(serverLua, "local INTEGRITY_CHECK_FILES = {", "local function verifyIntegrity()");
const updateBlock = between(serverLua, "local UPDATE_REQUIRED_FILES = {", "local function checkMetatables()");
const interlockBlock = between(serverLua, "WailsSessionSecurityPrivate.interlockFiles = {", "WailsSessionSecurityPrivate.interlockFail");
for (const block of [integrityBlock, updateBlock, interlockBlock]) {
  assert.doesNotMatch(block, /\.wails-watermark/, "the watermark file must never join a checked/managed file set");
}

assert.match(ingressJs, /'license_watermark',\r?\n\]\);/);

function runLua(setup, run) {
  const source = `
local events = {}
local files = {}
local resourceName = 'Wails'
-- Minimal json shim (fengari has no FiveM 'json' global): only what this handler needs. Tests
-- below pass raw JSON text directly (no encode round-trip), so decode only has to cover these
-- literal shapes: {"value":"<64 hex>"}, {"value":123}, {}.
local json = {
  decode = function(s)
    if s == '{}' then return {} end
    local numeric = s:match('^{"value":(%d+)}$')
    if numeric then return { value = tonumber(numeric) } end
    local str = s:match('^{"value":"([^"]*)"}$')
    if str then return { value = str } end
    return {}
  end,
}
local function guardInternalEvent(capability, eventName)
  events[#events + 1] = { 'guard', capability, eventName }
  return capability == 'good-capability'
end
local function logDev(msg) events[#events + 1] = { 'log', msg } end
local function decodeJsonTable(payloadJson)
  local ok, decoded = pcall(json.decode, payloadJson)
  if not ok or type(decoded) ~= 'table' then return nil end
  return decoded
end
local trustedSaveResourceFile = function(_, p, content) files[p] = content; return true end
local trustedLoadResourceFile = function(_, p) return files[p] end
local WailsSessionSecurityPrivate = {}
local Wails = { internalEvent = function(name) return name end }
${setup}
${handlerBlock}
${run}
`;
  const state = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(state);
  try {
    const compiled = lauxlib.luaL_loadstring(state, to_luastring(source));
    assert.equal(compiled, lua.LUA_OK, compiled === lua.LUA_OK ? "" : `watermark vector must compile: ${to_jsstring(lua.lua_tostring(state, -1))}`);
    const ran = lua.lua_pcall(state, 0, 0, 0);
    assert.equal(ran, lua.LUA_OK, ran === lua.LUA_OK ? "" : to_jsstring(lua.lua_tostring(state, -1)));
  } finally {
    lua.lua_close(state);
  }
}

const good = "a".repeat(64);
const goodPayload = `{"value":"${good}"}`;
runLua("local handlers = {}\nlocal function AddEventHandler(name, fn) handlers[name] = fn end", `
assert(handlers['wails:push:license_watermark'], 'must register the push handler')
handlers['wails:push:license_watermark']('good-capability', '${goodPayload}')
assert(files['stuff/server/.wails-watermark'] == '${good}', 'must write the exact value to the watermark file')
`);

runLua("local handlers = {}\nlocal function AddEventHandler(name, fn) handlers[name] = fn end", `
-- foreign/invalid capability: guardInternalEvent rejects, no write happens
handlers['wails:push:license_watermark']('bad-capability', '${goodPayload}')
assert(files['stuff/server/.wails-watermark'] == nil, 'a rejected capability must never write')
`);

const badPayloads = [
  `{"value":"${"a".repeat(63)}"}`, // too short
  `{"value":"${"a".repeat(65)}"}`, // too long
  `{"value":"${"g".repeat(64)}"}`, // not hex
  `{"value":123}`, // not a string
  `{}`, // missing entirely
];
for (const bad of badPayloads) {
  runLua("local handlers = {}\nlocal function AddEventHandler(name, fn) handlers[name] = fn end", `
handlers['wails:push:license_watermark']('good-capability', '${bad}')
assert(files['stuff/server/.wails-watermark'] == nil, 'a malformed payload must never be written')
`);
}

runLua(
  // a save that reports success but a readback mismatch (e.g. disk desync) must not claim
  // success - override before the handler closure captures it, not after.
  "local handlers = {}\nlocal function AddEventHandler(name, fn) handlers[name] = fn end\n"
    + "local trustedSaveResourceFile = function(_, p, content) files[p] = 'something-else'; return true end",
  `
handlers['wails:push:license_watermark']('good-capability', '${goodPayload}')
assert(files['stuff/server/.wails-watermark'] == 'something-else', 'the write itself still happened')
local sawMismatchLog = false
for _, e in ipairs(events) do
  if e[1] == 'log' and tostring(e[2]):find('readback mismatch', 1, true) then sawMismatchLog = true end
end
assert(sawMismatchLog, 'a readback mismatch must be logged, not silently accepted as success')
`,
);

console.log("License watermark: PASS (payload validation, same-resource guard, write+readback, never joins the integrity/update/interlock file sets)");
