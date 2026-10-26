#!/usr/bin/env node
// In-game admin panel, resource side. The server block (P.ingame in server.lua) runs as real Lua
// against a stubbed world: who may open the panel, which actions need which right, what a query may
// carry back, and that every action only uses Wails action grants. ingress.js, client.lua, ui.js and
// the Panel are pinned as source relations. Static only, never a live FXServer or client result.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { lua, lauxlib, lualib, to_luastring, to_jsstring } from "fengari";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (...parts) => fs.readFileSync(path.join(repoRoot, ...parts), "utf8").replace(/\r\n?/g, "\n");
const serverLua = read("Wails", "stuff", "server", "server.lua");
const clientLua = read("Wails", "stuff", "client", "client.lua");
const ingressJs = read("Wails", "stuff", "server", "ingress.js");
const uiJs = read("Wails", "web", "ui.js");
const ingameTypes = read("Panel", "packages", "types", "src", "ingame.ts");
const panelTypes = read("Panel", "packages", "types", "src", "index.ts");
const workRateLimits = read("Panel", "apps", "ingress-api", "src", "work-rate-limits.ts");
const wsProtocol = read("Panel", "apps", "ingress-api", "src", "ws-protocol.ts");
const downstream = read("Panel", "apps", "ingress-api", "src", "downstream-delivery.ts");
const hub = read("Panel", "apps", "server", "src", "realtime", "hub.ts");
const members = read("Panel", "apps", "server", "src", "routes", "members.ts");
const ingameQuery = read("Panel", "apps", "ingress-api", "src", "ingame.ts");

function runLua(source) {
  const state = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(state);
  const loadStatus = lauxlib.luaL_loadstring(state, to_luastring(source));
  const loadError = loadStatus === lua.LUA_OK ? "" : to_jsstring(lua.lua_tostring(state, -1));
  assert.equal(loadStatus, lua.LUA_OK, `Lua vector must compile: ${loadError}`);
  const runStatus = lua.lua_pcall(state, 0, 0, 0);
  const runError = runStatus === lua.LUA_OK ? "" : to_jsstring(lua.lua_tostring(state, -1));
  lua.lua_close(state);
  return { ok: runStatus === lua.LUA_OK, error: runError };
}

function mutate(text, from, to) {
  assert.equal(text.split(from).length - 1, 1, `mutation anchor must occur exactly once: ${from.slice(0, 70)}`);
  return text.replace(from, () => to);
}

function between(text, startMarker, endMarker) {
  const start = text.indexOf(startMarker);
  assert.ok(start >= 0, `block start missing: ${startMarker.slice(0, 60)}`);
  const end = text.indexOf(endMarker, start);
  assert.ok(end > start, `block end missing: ${endMarker.slice(0, 60)}`);
  return text.slice(start, end);
}

const block = between(
  serverLua,
  ";(function()\n    local P = WailsSessionSecurityPrivate\n    local I = {",
  ";(function()\n    local rateWindows = {}",
);

const BOOT = "b".repeat(64);
const prelude = `
local now = 1000000
local sent, grants, coords, frozen, drops, bans, logs, queries, unbans, handlers, threads = {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {}
local secureMessageHandlers = {}
local players, discord, license, health = {}, {}, {}, {}
local supported, rateBlocked = true, false
local queryResponder = function() return { ok = false, error = 'unavailable' } end
local unbanResult = { ok = true }
local lastPayload, pendingResult = nil, nil
local revived = {}

source = 0
WAILS_VERSION = '0.4.81'
json = { encode = function(value) lastPayload = value return 'q' end }
Wails = { internalEvent = function(name) return 'internal:' .. name end }
function GetGameTimer() return now end
function GetPlayers()
  local list = {}
  for src in pairs(players) do list[#list + 1] = src end
  table.sort(list)
  for index, src in ipairs(list) do list[index] = tostring(src) end
  return list
end
function GetPlayerName(src) return players[tonumber(src)] end
function GetPlayerIdentifierByType(src, kind)
  if kind == 'discord' then return discord[src] and ('discord:' .. discord[src]) or nil end
  if kind == 'license' then return license[src] end
  return nil
end
function GetPlayerPed(src) return players[src] and (1000 + src) or 0 end
function GetEntityCoords(ped) return { x = ped * 1.0, y = 2.0, z = 3.0 } end
function GetEntityHealth(ped) return health[ped - 1000] or 200 end
function GetVehiclePedIsIn() return 0 end
function ClearPedTasksImmediately() end
function SetEntityCoords(ped, x, y, z) coords[#coords + 1] = { ped = ped, x = x, y = y, z = z } end
function FreezeEntityPosition(ped, value) frozen[#frozen + 1] = { ped = ped, value = value } end
function DropPlayer(src, reason) drops[#drops + 1] = { src = src, reason = reason } end
function GetConvar(_, default) return default end
function GetConvarInt(_, default) return 64 end
function logDev(message) logs[#logs + 1] = message end
function guardInternalEvent() return true end
function allowRequest() return not rateBlocked end
function AddEventHandler(name, fn) handlers[name] = fn end
function sendSecureControl(src, kind, payload)
  sent[#sent + 1] = { src = src, kind = kind, payload = payload }
  return true
end
function reportAndBanPlayer(src, detectionType, reason, dropIfOffline)
  bans[#bans + 1] = { src = src, detectionType = detectionType, reason = reason, drop = dropIfOffline }
end
function CreateThread(fn)
  local thread = { co = coroutine.create(fn), wakeAt = now }
  threads[#threads + 1] = thread
  local ok, wait = coroutine.resume(thread.co)
  assert(ok, tostring(wait))
  thread.wakeAt = coroutine.status(thread.co) == 'suspended' and (now + (tonumber(wait) or 0)) or nil
end
function Wait(ms) coroutine.yield(ms) end

local ingressExports = {}
function ingressExports:wailsIngameSupported() return supported end
function ingressExports:wailsIngameQuery(queryJson, requestId)
  queries[#queries + 1] = lastPayload
  pendingResult = queryResponder(lastPayload)
end
function ingressExports:wailsUnban(banId)
  unbans[#unbans + 1] = banId
  pendingResult = unbanResult
end
function ingressExports:wailsCreateBanId() return '00000000-0000-4000-8000-000000000001' end
local function ingress() return ingressExports end
local function callIngress(exportFn, _, ...)
  pendingResult = nil
  local args = { ... }
  exportFn(args[1], 'r1')
  return pendingResult
end

local function readPlayerState(playerId)
  local id = tonumber(playerId)
  return {
    id = id, name = players[id], license = license[id], connectionEpoch = 1, status = 'ON_FOOT',
    health = 100, armor = 0, ping = 30, fps = 60, speed = 0, weapon = nil, ammo = nil,
    position = { x = 1.0, y = 2.0, z = 3.0 }, heading = 0,
    ip = '203.0.113.7', identifiers = { 'ip:203.0.113.7', license[id] },
  }
end

local WailsSessionSecurityPrivate = {
  admittedAt = {}, connectionEpochs = {}, resourceBootId = '${BOOT}', reviveWitnesses = {},
  webrtcClientSessions = {}, screenshots = { setIngameLease = function() end, latest = {} },
}
local P = WailsSessionSecurityPrivate
function P.timerElapsed(later, earlier)
  local delta = later - earlier
  return delta >= 0 and delta or 0
end
function P.grantPlayerAction(target, action, durationMs, scope)
  grants[#grants + 1] = { target = target, action = action, ms = durationMs, uses = scope and scope.remainingUses }
  return true
end
function P.resolveBoundPlayerTarget(data, field)
  local src = data[field]
  if type(src) ~= 'number' or players[src] == nil then return nil end
  if data.playerLicense ~= license[src] or data.connectionEpoch ~= P.connectionEpochs[src] then return nil end
  if data.resourceBootId ~= P.resourceBootId then return nil end
  return src
end
function P.refreshBanListSafely() end
function P.fireFrameworkRevive(target) revived[#revived + 1] = target return true end
function P.notifyGameplayBypassHolders() end
function P.validWebrtcStreamId(id) return type(id) == 'string' and #id == 36 end
function P.registerWebrtcStream(target, streamId)
  local state = P.webrtcClientSessions[target] or { streams = {} }
  P.webrtcClientSessions[target] = state
  local stream = { phase = 'signaling', lastSeenAt = now }
  state.streams[streamId] = stream
  return stream
end
function P.removeWebrtcStream(target, streamId) P.webrtcClientSessions[target].streams[streamId] = nil end
function P.requireWebrtcStream(target, streamId)
  local state = P.webrtcClientSessions[target]
  return state and state.streams[streamId] or nil
end

local function join(src, name, discordId)
  players[src] = name
  discord[src] = discordId
  license[src] = 'license:' .. string.rep(tostring(src % 10), 40)
  P.admittedAt[src] = now
  P.connectionEpochs[src] = 1
end
local function advance(ms)
  local target = now + ms
  while now < target do
    now = now + 50
    for _, thread in ipairs(threads) do
      if thread.wakeAt and coroutine.status(thread.co) == 'suspended' and now >= thread.wakeAt then
        local ok, wait = coroutine.resume(thread.co)
        assert(ok, tostring(wait))
        thread.wakeAt = coroutine.status(thread.co) == 'suspended' and (now + (tonumber(wait) or 0)) or nil
      end
    end
  end
end
local function admins(list)
  queryResponder = function(payload)
    if payload.kind == 'admins' then return { ok = true, data = { admins = list } } end
    if payload.kind == 'turn' then return { ok = true, data = { iceServers = {} } } end
    return { ok = false, error = 'unavailable' }
  end
end
local function msg(src, body) secureMessageHandlers.ingame_admin(src, body) end
local function lastFor(src, t)
  for index = #sent, 1, -1 do
    local entry = sent[index]
    if entry.src == src and entry.kind == 'ingame_admin' and entry.payload.t == t then return entry.payload end
  end
end
local function target(src) return { target = src, license = license[src], epoch = 1 } end
local function act(src, id, action, extra, who)
  local body = target(who)
  body.op = 'action'
  body.id = id
  body.action = action
  for key, value in pairs(extra or {}) do body[key] = value end
  msg(src, body)
  return lastFor(src, 'action')
end
local function serialize(value, seen)
  seen = seen or {}
  if type(value) ~= 'table' then return tostring(value) end
  if seen[value] then return '' end
  seen[value] = true
  local parts = {}
  for key, inner in pairs(value) do parts[#parts + 1] = tostring(key) .. '=' .. serialize(inner, seen) end
  return '{' .. table.concat(parts, ',') .. '}'
end
local OWNER, MOD, STAFF, PLAYER, VICTIM = 1, 2, 3, 4, 5
local function boot()
  join(OWNER, 'Owner', '100000000000000001')
  join(MOD, 'Moderator', '100000000000000002')
  join(STAFF, 'Staff', '100000000000000003')
  join(PLAYER, 'Player', '100000000000000004')
  join(VICTIM, 'Victim', '100000000000000005')
  admins({
    { discordId = '100000000000000001', name = 'Owner', bans = true, reasons = true },
    { discordId = '100000000000000002', name = 'Moderator', bans = true, reasons = false },
    { discordId = '100000000000000003', name = 'Staff', bans = false, reasons = false },
    { discordId = 'abc', name = 'Bad id', bans = true, reasons = true },
    { discordId = '12345', name = 'Too short', bans = true, reasons = true },
  })
  P.ingame.refreshAdmins()
end
`;

function scenario(name, body, source = block) {
  const result = runLua(`${prelude}\n${source}\n${body}`);
  assert.ok(result.ok, `${name}: ${result.error}`);
}

function rejects(name, body, source) {
  const result = runLua(`${prelude}\n${source}\n${body}`);
  assert.equal(result.ok, false, `mutation must fail: ${name}`);
}

const scenarios = {
  adminListAndOpen: `
    boot()
    assert(P.ingame.admins['100000000000000001'], 'owner listed')
    assert(P.ingame.admins['abc'] == nil and P.ingame.admins['12345'] == nil, 'malformed discord ids are dropped')
    msg(PLAYER, { op = 'open' })
    local denied = lastFor(PLAYER, 'state')
    assert(denied and denied.ok == false and denied.reason == 'no_access', 'a player without the right is refused')
    assert(P.ingame.open[PLAYER] == nil, 'no open entry for a refused player')
    msg(STAFF, { op = 'open' })
    local state = lastFor(STAFF, 'state')
    assert(state and state.ok == true, 'staff opens the panel')
    assert(state.admin.bans == false and state.admin.reasons == false, 'staff flags are passed as they are')
    assert(state.server.self == STAFF, 'the panel learns its own server id')
    assert(lastFor(STAFF, 'roster'), 'the roster follows the state')
  `,
  notAdmitted: `
    boot()
    P.admittedAt[OWNER] = nil
    msg(OWNER, { op = 'open' })
    assert(lastFor(OWNER, 'state') == nil, 'a player who is not admitted gets no answer')
  `,
  rateLimited: `
    boot()
    rateBlocked = true
    msg(OWNER, { op = 'open' })
    assert(lastFor(OWNER, 'state') == nil, 'the rate bucket drops the message')
  `,
  rosterHasNoIp: `
    boot()
    msg(OWNER, { op = 'open' })
    for _, entry in ipairs(sent) do
      local text = serialize(entry.payload)
      assert(not text:find('203.0.113.7', 1, true), 'no IP may leave the server: ' .. text:sub(1, 200))
    end
    local roster = lastFor(OWNER, 'roster')
    local allowed = { id = 1, n = 1, l = 1, e = 1, s = 1, h = 1, a = 1, p = 1, f = 1, sp = 1, w = 1, am = 1, v = 1, x = 1, y = 1, z = 1, hd = 1, fr = 1, t = 1 }
    for _, player in ipairs(roster.players) do
      for key in pairs(player) do assert(allowed[key], 'unexpected roster field ' .. tostring(key)) end
    end
  `,
  actionNeedsOpenPanel: `
    boot()
    local reply = act(STAFF, 1, 'goto', nil, VICTIM)
    assert(reply == nil, 'no action before the panel is open')
    assert(lastFor(STAFF, 'closed').reason == 'expired', 'a closed panel is told it expired')
    assert(#coords == 0 and #grants == 0, 'nothing ran')
  `,
  reconnectExpires: `
    boot()
    msg(STAFF, { op = 'open' })
    P.connectionEpochs[STAFF] = 2
    act(STAFF, 1, 'goto', nil, VICTIM)
    assert(#coords == 0, 'an open entry from an earlier connection is not valid')
  `,
  nonAdminActsIgnored: `
    boot()
    msg(PLAYER, { op = 'open' })
    act(PLAYER, 1, 'kick', nil, VICTIM)
    act(PLAYER, 2, 'ban', { reason = 'x' }, VICTIM)
    act(PLAYER, 3, 'unban', { banId = 'abc' }, VICTIM)
    advance(100)
    assert(#drops == 0 and #bans == 0 and #unbans == 0 and #grants == 0, 'a player without the right does nothing')
    msg(STAFF, { op = 'open' })
    P.ingame.admins['100000000000000003'] = nil
    act(STAFF, 4, 'kick', nil, VICTIM)
    act(STAFF, 5, 'goto', nil, VICTIM)
    assert(#drops == 0 and #coords == 0, 'an open panel whose right is gone does nothing')
    assert(P.ingame.open[STAFF] == nil and lastFor(STAFF, 'closed').reason == 'revoked', 'and is closed')
  `,
  staffActions: `
    boot()
    msg(STAFF, { op = 'open' })
    local reply = act(STAFF, 1, 'goto', nil, VICTIM)
    assert(reply.ok == true, 'goto works')
    assert(coords[#coords].ped == 1000 + STAFF, 'goto moves the admin')
    assert(grants[#grants].target == STAFF and grants[#grants].action == 'movement', 'goto grants movement to the admin')
    reply = act(STAFF, 2, 'bring', nil, VICTIM)
    assert(reply.ok == true and coords[#coords].ped == 1000 + VICTIM, 'bring moves the target')
    assert(grants[#grants].target == VICTIM and grants[#grants].action == 'movement', 'bring grants movement to the target')
    reply = act(STAFF, 3, 'freeze', nil, VICTIM)
    assert(reply.ok == true and frozen[#frozen].value == true, 'freeze works')
    assert(P.ingame.frozen[VICTIM] == 1, 'frozen state is tracked')
    local function rosterFrozen(id)
      for _, entry in ipairs(P.ingame.roster()) do if entry.id == id then return entry.fr end end
    end
    assert(rosterFrozen(VICTIM) == true, 'the roster carries the frozen flag')
    advance(2100)
    local pushed = lastFor(STAFF, 'roster')
    local found = false
    for _, entry in ipairs(pushed.players) do if entry.id == VICTIM and entry.fr == true then found = true end end
    assert(found, 'the periodic roster push carries the frozen flag')
    act(STAFF, 31, 'unfreeze', nil, VICTIM)
    assert(rosterFrozen(VICTIM) == nil, 'unfreeze clears the flag')
    act(STAFF, 32, 'freeze', nil, VICTIM)
    reply = act(STAFF, 4, 'kick', { reason = 'stop it\\nnow' }, VICTIM)
    assert(reply.ok == true and drops[#drops].src == VICTIM, 'kick drops the target')
    assert(drops[#drops].reason:find('stop it now', 1, true), 'the kick reason is cleaned and shown')
    reply = act(STAFF, 5, 'kick', nil, STAFF)
    assert(reply.ok == false and reply.error == 'self', 'no kick on yourself')
    health[VICTIM] = 0
    reply = act(STAFF, 6, 'heal', nil, VICTIM)
    assert(reply.ok == true and revived[#revived] == VICTIM, 'a dead player is revived through the framework event')
  `,
  staleTarget: `
    boot()
    msg(STAFF, { op = 'open' })
    local body = target(VICTIM)
    body.op, body.id, body.action, body.license = 'action', 9, 'kick', 'license:other'
    msg(STAFF, body)
    local reply = lastFor(STAFF, 'action')
    assert(reply.ok == false and reply.error == 'stale_target', 'a wrong license is a stale target')
    assert(#drops == 0, 'nobody was kicked')
  `,
  banNeedsManageBans: `
    boot()
    msg(STAFF, { op = 'open' })
    local reply = act(STAFF, 1, 'ban', { reason = 'cheating' }, VICTIM)
    advance(100)
    assert(reply.ok == false and reply.error == 'no_permission', 'staff without Manage bans cannot ban')
    assert(#bans == 0, 'no ban ran')
    reply = act(STAFF, 2, 'unban', { banId = 'abc' }, VICTIM)
    assert(reply.ok == false and reply.error == 'no_permission', 'staff without Manage bans cannot unban')
    assert(#unbans == 0, 'no unban ran')
  `,
  banWithRight: `
    boot()
    msg(MOD, { op = 'open' })
    local reply = act(MOD, 1, 'ban', { reason = '   ' }, VICTIM)
    assert(reply.ok == false and reply.error == 'reason_required', 'a ban needs a reason')
    reply = act(MOD, 2, 'ban', { reason = 'aimbot' }, VICTIM)
    advance(100)
    assert(reply.ok == true, 'moderator bans')
    assert(#bans == 1 and bans[1].src == VICTIM and bans[1].detectionType == 'Manuell', 'the ban runs through the one pipeline')
    assert(bans[1].reason == 'In-game ban by Moderator: aimbot', 'the reason names the admin: ' .. bans[1].reason)
    reply = act(MOD, 3, 'unban', { banId = 'bad id!' }, VICTIM)
    assert(reply.ok == false and reply.error == 'invalid_ban', 'a malformed ban id is refused')
    unbanResult = { ok = true, data = { banId = 'abc-123' } }
    act(MOD, 4, 'unban', { banId = 'abc-123' }, VICTIM)
    advance(100)
    reply = lastFor(MOD, 'action')
    assert(#unbans == 1 and unbans[1] == 'abc-123' and reply.ok == true, 'moderator unbans')
  `,
  grantsOnly: `
    boot()
    msg(OWNER, { op = 'open' })
    act(OWNER, 1, 'spectate', nil, VICTIM)
    advance(4000)
    act(OWNER, 2, 'goto', nil, VICTIM)
    act(OWNER, 3, 'freeze', nil, VICTIM)
    act(OWNER, 4, 'heal', nil, VICTIM)
    local allowed = { movement = true, appearance = true, camera = true, protection = true }
    assert(#grants > 0, 'actions grant')
    for _, grant in ipairs(grants) do
      assert(allowed[grant.action], 'unexpected grant ' .. tostring(grant.action))
      assert(grant.ms <= 5000 and grant.uses <= 8, 'grants stay short')
    end
    assert(lastFor(OWNER, 'spectate').on == true, 'spectate starts')
    assert(lastFor(OWNER, 'spectate_pos'), 'the spectator gets the target position')
  `,
  queryRedaction: `
    boot()
    queryResponder = function(payload)
      if payload.kind == 'bans' then
        return { ok = true, data = { active = 1, bans = { { id = 'b1', playerName = 'X', reason = 'secret reason', detectionType = 'NoClip' } } } }
      end
      if payload.kind == 'logs' then
        return { ok = true, data = { logs = {
          { severity = 'detection', message = 'secret detection', category = 'NoClip' },
          { severity = 'info', message = 'joined', category = 'Connection' },
        } } }
      end
      return { ok = true, data = {} }
    end
    msg(MOD, { op = 'open' })
    msg(MOD, { op = 'query', id = 1, kind = 'bans' })
    msg(MOD, { op = 'query', id = 2, kind = 'logs', severity = 'all' })
    advance(100)
    local text = serialize(sent)
    assert(not text:find('secret reason', 1, true), 'ban reasons stay hidden without the reasons right')
    assert(not text:find('secret detection', 1, true), 'detection log text stays hidden without the reasons right')
    assert(text:find('joined', 1, true), 'info logs pass')
    P.ingame.queryCache = {}
    msg(OWNER, { op = 'open' })
    msg(OWNER, { op = 'query', id = 3, kind = 'bans' })
    advance(100)
    local reply = lastFor(OWNER, 'result')
    assert(reply.data.bans[1].reason == 'secret reason', 'the owner sees reasons')
    local before = #queries
    msg(OWNER, { op = 'query', id = 4, kind = 'admins' })
    msg(OWNER, { op = 'query', id = 5, kind = 'turn' })
    advance(100)
    for index = before + 1, #queries do
      assert(queries[index].kind ~= 'turn' and queries[index].kind ~= 'admins', 'the NUI page cannot ask for admins or TURN credentials')
    end
  `,
  revocation: `
    boot()
    msg(STAFF, { op = 'open' })
    assert(P.ingame.open[STAFF], 'open')
    admins({ { discordId = '100000000000000001', name = 'Owner', bans = true, reasons = true } })
    handlers['internal:wails:push:ingame:refresh']('cap')
    advance(100)
    assert(P.ingame.open[STAFF] == nil, 'a removed admin is closed')
    assert(lastFor(STAFF, 'closed').reason == 'revoked', 'and told why')
    act(STAFF, 1, 'goto', nil, VICTIM)
    assert(#coords == 0, 'and can do nothing afterwards')
  `,
  streamIce: `
    boot()
    msg(STAFF, { op = 'open' })
    msg(MOD, { op = 'open' })
    local body = target(VICTIM)
    body.op, body.ref = 'stream_start', 1
    msg(STAFF, body)
    local issued = lastFor(STAFF, 'stream')
    assert(issued and issued.ev == 'issued', 'the stream is issued')
    local before = #sent
    local good = { candidate = 'candidate:1 1 udp 1 203.0.113.9 50000 typ relay raddr 0.0.0.0 rport 0', sdpMid = '0', sdpMLineIndex = 0 }
    msg(STAFF, { op = 'stream_ice', streamId = issued.streamId, candidates = { good, { candidate = 'bad\\nline' }, { candidate = '' } } })
    local forwarded = {}
    for index = before + 1, #sent do
      if sent[index].kind == 'webrtc_ice_candidate' then forwarded[#forwarded + 1] = sent[index] end
    end
    assert(#forwarded == 1, 'only the valid candidate is forwarded, got ' .. #forwarded)
    assert(forwarded[1].src == VICTIM and forwarded[1].payload.streamId == issued.streamId, 'it goes to the watched player')
    assert(forwarded[1].payload.candidate.sdpMLineIndex == 0 and forwarded[1].payload.candidate.sdpMid == '0', 'fields kept')
    before = #sent
    msg(MOD, { op = 'stream_ice', streamId = issued.streamId, candidates = { good } })
    for index = before + 1, #sent do assert(sent[index].kind ~= 'webrtc_ice_candidate', 'another admin cannot use this stream') end
    local self = target(STAFF)
    self.op, self.ref = 'stream_start', 2
    msg(STAFF, self)
    assert(lastFor(STAFF, 'stream').ev == 'issued' and lastFor(STAFF, 'stream').target == STAFF, 'an admin may watch themselves')
  `,
  avatar: `
    join(OWNER, 'Owner', '100000000000000001')
    join(STAFF, 'Staff', '100000000000000003')
    admins({
      { discordId = '100000000000000001', name = 'snoozs', avatar = 'https://cdn.discordapp.com/avatars/100000000000000001/a_1b2c.png', bans = true, reasons = true },
      { discordId = '100000000000000003', name = 'Staff', avatar = 'https://evil.example/cdn.discordapp.com/avatars/1/a.png', bans = false, reasons = false },
    })
    P.ingame.refreshAdmins()
    msg(OWNER, { op = 'open' })
    msg(STAFF, { op = 'open' })
    assert(lastFor(OWNER, 'state').admin.avatar == 'https://cdn.discordapp.com/avatars/100000000000000001/a_1b2c.png', 'a Discord CDN picture is passed on')
    assert(lastFor(OWNER, 'state').admin.name == 'snoozs', 'the Panel name is passed on')
    assert(lastFor(STAFF, 'state').admin.avatar == nil, 'any other picture URL is dropped')
    assert(P.ingame.avatar('https://cdn.discordapp.com/embed/avatars/3.png'), 'default Discord avatars pass')
    assert(not P.ingame.avatar('https://cdn.discordapp.com/avatars/1/a.png?size=64'), 'query strings are dropped')
    assert(not P.ingame.avatar('https://cdn.discordapp.com/avatars/1/a.svg'), 'other file types are dropped')
  `,
  unsupportedPanel: `
    boot()
    supported = false
    P.ingame.admins = {}
    msg(OWNER, { op = 'open' })
    local state = lastFor(OWNER, 'state')
    assert(state.ok == false and state.reason == 'unavailable', 'an older Panel is reported as unavailable')
  `,
};

for (const [name, body] of Object.entries(scenarios)) scenario(name, body);
console.log(`In-game admin server block (real Lua VM): PASS (${Object.keys(scenarios).length} scenarios)`);

const mutations = [
  ["ban without Manage bans", scenarios.banNeedsManageBans, "            if not admin.bans then return I.reply(src, body, false, 'no_permission') end\n            local reason", "            local reason"],
  ["unban without Manage bans", scenarios.banNeedsManageBans, "            if not admin.bans then return I.reply(src, body, false, 'no_permission') end\n            local banId", "            local banId"],
  ["reasons not stripped", scenarios.queryRedaction, "                copy.reason = nil\n", ""],
  ["detection logs not redacted", scenarios.queryRedaction, "if I.REDACTED_SEVERITIES[copy.severity] then copy.message = I.REDACTED end", ""],
  ["admission not required", scenarios.notAdmitted, "        if type(P.admittedAt[src]) ~= 'number' then return end\n", ""],
  ["no admin check", scenarios.nonAdminActsIgnored, "        if not admin then\n            if entry then I.closeFor(src, 'revoked') end\n            return\n        end", ""],
  ["no epoch check", scenarios.reconnectExpires, "if not entry or entry.epoch ~= P.connectionEpochs[src] then", "if not entry then"],
  ["no stale target check", scenarios.staleTarget, "        if not target then return I.reply(src, body, false, 'stale_target') end\n        if target == src", "        target = target or body.target\n        if target == src"],
  ["revocation not applied", scenarios.revocation, "                if not I.adminFor(src) then I.closeFor(src, 'revoked') end", ""],
  ["roster leaks ip", scenarios.rosterHasNoIp, "                    hd = state.heading,", "                    hd = state.heading, ip = state.ip,"],
  ["turn query allowed", scenarios.queryRedaction, "QUERY_KINDS = { lookup = true,", "QUERY_KINDS = { turn = true, lookup = true,"],
  ["ban reason not required", scenarios.banWithRight, "            if not reason then return I.reply(src, body, false, 'reason_required') end\n", ""],
  ["self kick allowed", scenarios.staffActions, "        if target == src and action ~= 'heal'", "        if false and target == src and action ~= 'heal'"],
];
for (const [name, body, from, to] of mutations) rejects(name, body, mutate(block, from, to));
console.log(`In-game admin mutations: PASS (${mutations.length} rejected)`);

// ---- Contracts across files -------------------------------------------------------------------------
assert.match(clientLua, /secureSend\('ingame_admin'/, "client.lua sends the ingame_admin kind");
assert.match(ingressJs, /ingame_admin: Object\.freeze\(\{ maxBytes:/, "ingress.js KIND_LIMITS knows ingame_admin");
assert.match(serverLua, /ingameadmin\s*=\s*\{\s*burst\s*=/, "server.lua RATE_LIMITS has the ingameadmin class");
assert.match(serverLua, /secureMessageHandlers\.ingame_admin = function/, "server.lua handles ingame_admin");
assert.match(ingressJs, /'ingame:refresh'/, "ingress.js accepts the ingame:refresh push type");
assert.match(serverLua, /Wails\.internalEvent\('wails:push:ingame:refresh'\)/, "server.lua handles the refresh push on the capability name");
assert.match(downstream, /"ingame:refresh"/, "downstream-delivery allows ingame:refresh");
assert.match(hub, /"ingame:refresh"/, "the hub requires delivery of ingame:refresh");
assert.match(ingameTypes, /INGAME_REFRESH_PUSH_TYPE = "ingame:refresh"/, "types name the push type");
assert.match(wsProtocol, /"ingameQuery"/, "ws-protocol knows ingameQuery");
assert.match(members, /"INGAME_PANEL"/, "members route accepts INGAME_PANEL");
assert.match(panelTypes, /if \(permission === "INGAME_PANEL"\) return permissions\.includes\("INGAME_PANEL"\);/, "ALL never implies INGAME_PANEL");
assert.match(ingameQuery, /isIngameVisibleIdentifier/, "the Panel filters identifiers for the in-game panel");
assert.match(ingameTypes, /return type\.toLowerCase\(\) !== "ip";/, "IP identifiers are never visible in game");
const capacity = Number(workRateLimits.match(/ingameQuery:\s*\{\s*capacity:\s*(\d+)/)[1]);
const budget = Number(block.match(/BUDGET = (\d+),/)[1]);
assert.ok(budget < capacity, `the resource budget (${budget}/min) must stay under the Panel work budget (${capacity}/min)`);
assert.match(uiJs, /=== WAILS INGAME ADMIN PANEL \(browser\) START ===/, "ui.js carries the panel");
const uiHtml = read("Wails", "web", "ui.html");
assert.match(uiHtml, /img-src 'self' data: blob: https:\/\/wailsac\.eu https:\/\/cdn\.discordapp\.com;/, "the NUI CSP allows exactly wailsac.eu and Discord's CDN for images");
assert.match(ingameTypes, /export function ingameAvatar/, "the Panel filters admin pictures to Discord's CDN");
assert.match(uiJs, /const AVATAR_URL = \/\^https:\\\/\\\/cdn\\\.discordapp\\\.com/, "the page checks the picture URL again");
assert.ok(!/\sstyle="/.test(between(uiJs, "=== WAILS INGAME ADMIN PANEL (browser) START ===", "=== WAILS INGAME ADMIN PANEL (browser) END ===")), "no inline style attributes under the NUI CSP");
console.log("In-game admin contracts: PASS");
