// NUI liveness watchdog (armed: feeds reportTamper -> the unconditional wails:nativeTampered ban
// path) source-derived regression pin. Extracts the real block from client.lua verbatim and drives
// it through a coroutine standing in for the thread scheduler, so this tests the shipped Lua, not
// a re-implementation of it.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { lua, lauxlib, lualib, to_luastring, to_jsstring } from "fengari";

const client = readFileSync(new URL("../Wails/stuff/client/client.lua", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const start = client.indexOf("-- NUI liveness watchdog");
const end = client.indexOf("\ninternalRegisterNetEvent(AUTHORITATIVE_CLIENT_EVENTS.detectionReportAck)", start);
assert.ok(start > 0 && end > start, "nuiLiveness block markers must be found");
const snippet = client.slice(start, end);
assert.match(snippet, /local nuiLiveness = \{/);
assert.match(snippet, /internalRegisterNUICallback\('secure_transport_liveness_confirm'/);
assert.match(snippet, /threadRuntime\.create\(function\(\)/);
assert.match(snippet, /reportTamper\('nui-liveness', 'confirm-timeout'\)/, "a confirmed miss streak must feed the real tamper pipeline, not just a log line");

const vector = `
local sentMessages, tamperReports, callbacks = {}, {}, {}
transportBrowserReady = false
transportBrowserCapability = nil
transportEpoch = 1
HEARTBEAT_SEND_INTERVAL_MS = 2000
local Trusted = { type = type, tostring = tostring, Citizen = { Wait = function(ms) coroutine.yield() end } }
local function internalRegisterNUICallback(name, fn) callbacks[name] = fn end
local function internalSendNUIMessage(msg) sentMessages[#sentMessages + 1] = msg end
local function reportTamper(context, key) tamperReports[#tamperReports + 1] = context .. ':' .. key end
local capturedThreadFn
local threadRuntime = { create = function(fn) capturedThreadFn = fn end }

${snippet}

assert(capturedThreadFn ~= nil, 'thread body must be captured')
local co = coroutine.create(capturedThreadFn)
local function tick()
    local ok, err = coroutine.resume(co)
    assert(ok, err)
end
local function confirm(capability, nonce)
    local result
    callbacks['secure_transport_liveness_confirm']({ browserCapability = capability, nonce = nonce }, function(r) result = r end)
    return result
end
local function missTicks(n) for _ = 1, n do tick() end end

local cases = 0
tick() -- prime: first resume only reaches the first Wait()
assert(#sentMessages == 0, 'no challenge before the coroutine has actually run a tick')
cases = cases + 1

tick() -- still not ready
assert(#sentMessages == 0, 'no challenge while transportBrowserReady is false')
cases = cases + 1

transportBrowserReady = true
transportBrowserCapability = 'cap-a'
tick()
assert(#sentMessages == 1 and sentMessages[1].type == 'secure_transport_liveness_challenge', 'first ready tick issues a challenge')
assert(sentMessages[1].browserCapability == 'cap-a')
assert(#tamperReports == 0, 'no report before any miss')
cases = cases + 1

local ok1 = confirm('cap-a', sentMessages[1].data.nonce)
assert(ok1.success == true, 'a matching confirm must succeed')
cases = cases + 1

local replay = confirm('cap-a', sentMessages[1].data.nonce)
assert(replay.success == false, 'a confirm for an already-consumed nonce must be rejected')
cases = cases + 1

tick()
assert(#sentMessages == 2, 'confirmed challenge is followed by a fresh one')
assert(#tamperReports == 0, 'confirmed roundtrip reports nothing')
cases = cases + 1

missTicks(4) -- misses 1..4: must stay silent (missStrikes = 5)
assert(#tamperReports == 0, 'must not report before the strike threshold')
cases = cases + 1
tick() -- miss 5: crosses the threshold
assert(#tamperReports == 1 and tamperReports[1] == 'nui-liveness:confirm-timeout', 'the fifth consecutive miss must report exactly once')
cases = cases + 1
tick() -- miss 6: must not repeat the report every tick
assert(#tamperReports == 1, 'a live miss streak must not report again every tick')
cases = cases + 1

local lastPending = sentMessages[#sentMessages]
confirm('cap-a', lastPending.data.nonce)
tick()
assert(#tamperReports == 1, 'recovery must not add another report')
cases = cases + 1

missTicks(5) -- a fresh 5-miss streak must be able to report again (not latched forever)
assert(#tamperReports == 2, 'an independent later miss streak must report again')
cases = cases + 1

transportBrowserCapability = 'cap-b' -- simulates an NUI reload issuing a new browser capability
tick()
assert(#tamperReports == 2, 'a capability change must reset the miss streak silently, not report immediately')
cases = cases + 1

local wrongNonce = confirm('cap-b', 'not-the-real-nonce')
assert(wrongNonce.success == false, 'a wrong nonce must never be accepted')
cases = cases + 1

local wrongCap = confirm('cap-a', sentMessages[#sentMessages].data.nonce)
assert(wrongCap.success == false, 'a stale capability must never be accepted after rotation')
cases = cases + 1

return cases
`;

const state = lauxlib.luaL_newstate();
lualib.luaL_openlibs(state);
const compiled = lauxlib.luaL_loadstring(state, to_luastring(vector));
assert.equal(compiled, lua.LUA_OK, compiled === lua.LUA_OK ? "" : to_jsstring(lua.lua_tostring(state, -1)));
const ran = lua.lua_pcall(state, 0, 1, 0);
assert.equal(ran, lua.LUA_OK, ran === lua.LUA_OK ? "" : to_jsstring(lua.lua_tostring(state, -1)));
const cases = lua.lua_tointeger(state, -1);
lua.lua_close(state);
assert.equal(cases, 14);
console.log(`NUI liveness watchdog (real Lua VM): PASS (${cases} cases; capability rotation, miss-streak debounce, tamper-report wiring)`);
