// Tamper enforcement (owner decision 2026-10-01): a confirmed AntiCheatTamper ban additionally tells
// the client to quit itself if it is still running 5s later, and to freeze its Lua runtime 2s after
// that. The properties that keep this from ever hitting a clean player:
//
//   1. Only the server arms it, only for AntiCheatTamper - the client never arms it from its own
//      findings. DevMode is deliberately no exemption (owner decision).
//   2. The frame is sent before the ban pipeline closes the encrypted control session.
//   3. On the client: nothing happens until 5s after the frame, QuitGame is issued exactly once, the
//      freeze only after 7s, regardless of DevMode.
import assert from "node:assert/strict";
import fs from "node:fs";
import { lua, lauxlib, lualib, to_luastring, to_jsstring } from "fengari";

const read = (rel) => fs.readFileSync(new URL(rel, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const client = read("../Wails/stuff/client/client.lua");
const server = read("../Wails/stuff/server/server.lua");

// --- server -----------------------------------------------------------------------------------
assert.equal(server.split("'tamper_enforce'").length - 1, 1, "exactly one server sender of tamper_enforce");
const banStart = server.indexOf("local function reportAndBanPlayer(src, detectionType, reason, dropIfOffline, onDurable)");
assert.ok(banStart > 0);
const banBody = server.slice(banStart, server.indexOf("\nend\n", banStart));
const sendAt = banBody.indexOf("'tamper_enforce'");
assert.ok(sendAt > 0, "tamper_enforce must be sent from reportAndBanPlayer");
assert.match(
  banBody,
  /if detectionType == 'AntiCheatTamper' then\s*\n\s*pcall\(sendSecureControl, src, 'tamper_enforce', \{\}\)/,
  "only an AntiCheatTamper ban arms the client, and DevMode does not exempt it",
);
for (const later of ["local function markTerminal()", "dropForDetection(detectionType, 'kick')", "placePlayerInSoloSession("]) {
  const at = banBody.indexOf(later);
  assert.ok(at > sendAt, `tamper_enforce must go out before ${later} (sendSecureControl refuses a banning session)`);
}
assert.match(server, /local function sendSecureControl\(src, messageType, payload, lane\)\s*\n\s*local state = transportWatch\[src\]\s*\n\s*if not state or not state\.ready or state\.banning/,
  "the ordering above matters because a banning session refuses control frames");

// --- client -----------------------------------------------------------------------------------
const blockStart = client.indexOf("do\n    local TE = {");
assert.ok(blockStart > 0, "tamper enforcement block not found");
const block = client.slice(blockStart, client.indexOf("\nend\n", blockStart) + 5);
assert.equal(client.split("secureControlHandlers.tamper_enforce").length - 1, 1, "one handler, no client-side arming path");
assert.match(block, /\n\s+privatePinnedNative\('QuitGame'\)\(\)\n/, "QuitGame is a literal pinned call on its own line");
assert.match(client, /local PROTECTED_DYNAMIC_FUNCTION_NAMES = \{\s*\n\s*'GetGameTimer', 'GetFrameTime', 'GetCurrentResourceName', 'PlayerPedId', 'PlayerId', 'GetPlayerPed', 'QuitGame',/);
assert.match(block, /threadRuntime\.create\(function\(\)/, "the enforcement runs in a registered Wails thread");
assert.doesNotMatch(block, /reportTamper|latchedTamperFindings|pendingTamperFindings/,
  "the client must never arm this from its own findings");

const vector = `
local now = 1000
local quits = 0
local clientDevMode = false
local secureControlHandlers = {}
local threadFn
local threadRuntime = { create = function(fn) threadFn = fn end }
local function readClientTimer() return now end
local function privatePinnedNative(name)
  assert(name == 'QuitGame')
  return function() quits = quits + 1 end
end
local Trusted = { type = type, Citizen = { Wait = function(ms) coroutine.yield(ms) end } }
${block}
assert(type(threadFn) == 'function' and type(secureControlHandlers.tamper_enforce) == 'function')

local function scenario(armAt, devMode, devModeAfterArm, untilMs, secondArmAt)
  now, quits, clientDevMode = 1000, 0, devMode
  -- fresh block state per scenario
  secureControlHandlers = {}
  threadFn = nil
  local chunk = assert(load([==[${block.replace(/\]==\]/g, "")}]==], 'block', 't', setmetatable({
    TE = nil,
    secureControlHandlers = secureControlHandlers,
    threadRuntime = threadRuntime,
    readClientTimer = readClientTimer,
    privatePinnedNative = privatePinnedNative,
    Trusted = Trusted,
  }, { __index = function(_, key)
    if key == 'clientDevMode' then return clientDevMode end
    return _G[key]
  end })))
  chunk()
  local co = coroutine.create(threadFn)
  local frozen = false
  debug.sethook(co, function() error('frozen-runtime', 0) end, '', 200000)
  local armed, rearmed = false, false
  while now < untilMs do
    if not armed and armAt and now >= armAt then
      assert(secureControlHandlers.tamper_enforce({}) == true)
      armed = true
      if devModeAfterArm then clientDevMode = true end
    end
    if armed and not rearmed and secondArmAt and now >= secondArmAt then
      assert(secureControlHandlers.tamper_enforce({}) == true)
      rearmed = true
    end
    local ok, waited = coroutine.resume(co)
    if not ok then
      assert(waited == 'frozen-runtime', tostring(waited))
      frozen = true
      break
    end
    now = now + (waited or 0)
  end
  return quits, frozen, now
end

-- Never armed: nothing, however long it runs.
local q, f = scenario(nil, false, false, 60000)
assert(q == 0 and f == false)

-- DevMode is no exemption (owner decision): armed in DevMode, or DevMode switched on after
-- arming, the game still quits once and the runtime still freezes.
q, f = scenario(2000, true, false, 60000)
assert(q == 1 and f == true, 'DevMode at arm time must not disarm')
q, f = scenario(2000, false, true, 60000)
assert(q == 1 and f == true, 'DevMode after arming must not disarm')

-- Armed: no quit before 5s, exactly one QuitGame, freeze only from 7s on.
local q4, f4 = scenario(2000, false, false, 2000 + 4999)
assert(q4 == 0 and f4 == false, 'nothing may happen before 5s')
local q5, f5, t5 = scenario(2000, false, false, 2000 + 6999)
assert(q5 == 1 and f5 == false, 'QuitGame once between 5s and 7s: ' .. q5)
local q7, f7, t7 = scenario(2000, false, false, 2000 + 20000)
assert(q7 == 1 and f7 == true, 'frozen from 7s on')
assert(t7 - 2000 >= 7000 and t7 - 2000 < 7500, 'froze at ' .. (t7 - 2000))

-- A second frame neither re-arms nor delays anything: still one QuitGame, still frozen 7s after
-- the FIRST frame.
local q8, f8, t8 = scenario(2000, false, false, 2000 + 20000, 2000 + 4000)
assert(q8 == 1 and f8 == true, 'second frame must not add a QuitGame')
assert(t8 - 2000 >= 7000 and t8 - 2000 < 7500, 'second frame delayed the freeze to ' .. (t8 - 2000))
return 'PASS'
`;
const L = lauxlib.luaL_newstate();
lualib.luaL_openlibs(L);
const loaded = lauxlib.luaL_loadstring(L, to_luastring(vector));
assert.equal(loaded, lua.LUA_OK, loaded === lua.LUA_OK ? "" : to_jsstring(lua.lua_tostring(L, -1)));
const ran = lua.lua_pcall(L, 0, 1, 0);
assert.equal(ran, lua.LUA_OK, ran === lua.LUA_OK ? "" : to_jsstring(lua.lua_tostring(L, -1)));
lua.lua_close(L);
console.log("Tamper enforcement: PASS (server-armed AntiCheatTamper only, sent before the session closes, DevMode is no exemption; client quits once after 5s and freezes after 7s)");
