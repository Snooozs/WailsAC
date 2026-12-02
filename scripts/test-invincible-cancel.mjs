#!/usr/bin/env node
// Anti-Invincible V2 (V289) bans a target whose health never drops under four damaging hits from two
// players. A server resource that cancels those hits (a safezone script, a server's own anticheat) makes
// an honest victim look exactly like that. Since 2026-12-02 a hit does not count when the event was
// already cancelled when Wails' handler ran, or when an instrumented server resource reported it as
// cancelled (shared.lua's late weaponDamageEvent sentinel, export ReportCancelledHit).
//
// The shipped weaponDamageEvent handler and the shipped helpers run in a real Lua VM (fengari), in the
// simulated world of test-damage-handler.mjs, then every rule is mutated once and must fail here.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { lua, lauxlib, lualib, to_luastring, to_jsstring } from "fengari";

const normalize = (text) => text.replace(/\r\n?/g, "\n");
const server = normalize(readFileSync(new URL("../Wails/stuff/server/server.lua", import.meta.url), "utf8"));
const sharedLua = normalize(readFileSync(new URL("../Wails/stuff/shared/shared.lua", import.meta.url), "utf8"));
const damageTest = normalize(readFileSync(new URL("./test-damage-handler.mjs", import.meta.url), "utf8"));

function between(text, start, end, label) {
  const first = text.indexOf(start);
  assert.ok(first >= 0, `missing start marker (${label}): ${start}`);
  const last = text.indexOf(end, first + start.length);
  assert.ok(last > first, `missing end marker (${label}): ${end}`);
  return text.slice(first, last);
}
const handler = between(server, "    AddEventHandler('weaponDamageEvent', function(sender, data)", "    local function entityRateExceeded(", "handler");
const helpers = between(server, "WailsSessionSecurityPrivate.cancelledHits = {}", "WailsSessionSecurityPrivate.txAdminStates = {}", "helpers");
const exportSource = between(server, "exports('ReportCancelledHit'", "exports('ConsumeInstalledServerEvent'", "export");
// the world of the differential test: vectors, spec and build(), reused as they are
const world = between(damageTest, "local V = {}", "local function operations()", "world");

function luaLong(text) {
  let level = 1;
  while (text.includes(`]${"=".repeat(level)}]`)) level++;
  return `[${"=".repeat(level)}[\n${text}]${"=".repeat(level)}]`;
}

function run(label, source) {
  const L = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(L);
  try {
    const loaded = lauxlib.luaL_loadstring(L, to_luastring(source));
    assert.equal(loaded, lua.LUA_OK, loaded === lua.LUA_OK ? "" : `${label} must compile: ${to_jsstring(lua.lua_tostring(L, -1))}`);
    const ran = lua.lua_pcall(L, 0, 1, 0);
    assert.equal(ran, lua.LUA_OK, ran === lua.LUA_OK ? "" : `${label}: ${to_jsstring(lua.lua_tostring(L, -1))}`);
    return to_jsstring(lua.lua_tostring(L, -1));
  } finally {
    lua.lua_close(L);
  }
}

const program = (handlerSource, helperSource) => String.raw`
local rngState = 4242
local function rand(n)
    rngState = (rngState * 16807.0) % 2147483647.0
    return math.floor(rngState / 2147483647.0 * n) + 1
end
local function pick(list) return list[rand(#list)] end
local function chance(p) return rand(1000) <= p * 1000 end
${world}

local PISTOL_HASH = 453432689
local function scenario(mode)
    local I = build(${luaLong(handlerSource)}, false)
    local w, env = I.world, I.env
    local P = env.WailsSessionSecurityPrivate
    for _, name in ipairs(NAMES) do w.active[name] = false w.enabled[name] = false end
    w.active['Anti-Invincible V2'], w.enabled['Anti-Invincible V2'] = true, true
    -- the victim (player 2) stands next to both shooters (players 1 and 3) and never loses health
    w.handles[20].pos = vec(100.0, 100.0, 30.0)
    w.handles[10].pos = vec(110.0, 100.0, 30.0)
    w.handles[30].pos = vec(90.0, 100.0, 30.0)
    w.handles[20].health, w.handles[20].owner, w.handles[20].isPlayer, w.handles[20].exists = 200, 2, true, true
    w.players[1].held, w.players[3].held = PISTOL_HASH, PISTOL_HASH

    -- the shipped helpers, bound to this world's P
    local cancelledNow = false
    local helperEnv = setmetatable({ WailsSessionSecurityPrivate = P }, { __index = env })
    if mode == 'no-native' then
        helperEnv.WasEventCanceled = false
    else
        helperEnv.WasEventCanceled = function() return cancelledNow end
    end
    P.timerDelta = function(later, earlier) return later - earlier end
    local chunk = assert(load(${luaLong(helperSource)}, '=helpers', 't', helperEnv))
    chunk()
    local exported
    helperEnv.trustedGetInvokingResource = function() return helperEnv.invoker end
    helperEnv.exports = function(name, fn) exported = fn end
    P.isLiveInstalledHookResource = function(resource) return resource == 'core' end
    assert(load(${luaLong(exportSource)}, '=export', 't', helperEnv))()

    local bans = 0
    local function shoot(sender, cancel)
        w.clock = w.clock + 250
        cancelledNow = cancel == 'before'
        I.log = {}
        I.handler(sender, {
            weaponType = PISTOL_HASH, weaponDamage = 26, damageFlags = 3, damageType = 3, parentGlobalId = 0,
            hitComponent = 0, hitGlobalId = 20, damageTime = 1, willKill = false,
        })
        cancelledNow = false
        if cancel == 'after' then helperEnv.invoker = 'core' exported(sender, 20) end
        if cancel == 'foreign' then helperEnv.invoker = 'random_resource' exported(sender, 20) end
        for _, line in ipairs(I.log) do if line:find('^ban|2|Anti%-Invincible V2') then bans = bans + 1 end end
        local pending = I.pending
        I.pending = {}
        w.clock = w.clock + 800
        for _, fn in ipairs(pending) do
            I.log = {}
            fn()
            for _, line in ipairs(I.log) do if line:find('^ban|2|Anti%-Invincible V2') then bans = bans + 1 end end
        end
    end
    local plan = {
        none = { nil, nil, nil, nil },
        before = { 'before', 'before', 'before', 'before' },
        after = { 'after', 'after', 'after', 'after' },
        foreign = { 'foreign', 'foreign', 'foreign', 'foreign' },
        stale = { nil, nil, nil, nil },
        ['no-native'] = { 'before', 'before', 'before', 'before' },
        mixed = { nil, 'after', nil, 'after' },
        epoch = { nil, nil, nil, nil },
    }
    local steps = plan[mode]
    if mode == 'stale' or mode == 'epoch' then
        -- both shooters were reported cancelled: 3.2 s too early, or before the victim reconnected
        helperEnv.invoker = 'core'
        exported(1, 20)
        exported(3, 20)
        if mode == 'stale' then w.clock = w.clock + 3200 else w.epochs[2] = w.epochs[2] + 1 end
    end
    for index = 1, 4 do shoot(index % 2 == 1 and 1 or 3, steps[index]) end
    local entry = P.cancelledHits[2]
    return ('%s=%d:%s'):format(mode, bans, entry and tostring(entry.count) or 'nil')
end
local out = {}
for _, mode in ipairs({ 'none', 'before', 'after', 'foreign', 'stale', 'no-native', 'mixed', 'epoch' }) do
    out[#out + 1] = scenario(mode)
end
-- the helper on its own: shape checks
local P = { connectionEpochs = { [2] = 6, [4] = 9 }, cancelledHits = {}, timerDelta = function(a, b) return a - b end }
local clock = 5000
local env = setmetatable({
    WailsSessionSecurityPrivate = P, WasEventCanceled = false,
    GetPlayerName = function(src) return (src == 1 or src == 2) and 'p' or nil end,
    NetworkGetEntityFromNetworkId = function(n) return ({ [20] = 20, [77] = 77 })[n] or 0 end,
    IsPedAPlayer = function(h) return h == 20 end,
    NetworkGetEntityOwner = function(h) return h == 20 and 2 or 4 end,
    GetGameTimer = function() return clock end,
}, { __index = _G })
assert(load(${luaLong(helperSource)}, '=helpers', 't', env))()
local shapes = {
    P.recordCancelledHit(1, 20), P.recordCancelledHit(9, 20), P.recordCancelledHit(1, 77),
    P.recordCancelledHit(1, 0), P.recordCancelledHit(1, 70000), P.recordCancelledHit(1, 20.5),
    P.recordCancelledHit('1', 20), P.recordCancelledHit(1, '20'),
    P.hitCancelledElsewhere(2, 1, 5000), P.hitCancelledElsewhere(2, 1, 5101), P.hitCancelledElsewhere(2, 1, 2000),
    P.hitCancelledElsewhere(2, 1, 1999), P.hitCancelledElsewhere(2, 9, 5000), P.hitCancelledElsewhere(2, 1),
    (function()
        P.connectionEpochs[2] = 7
        local afterReconnect = P.hitCancelledElsewhere(2, 1, 5000)
        P.connectionEpochs[2] = 6
        return afterReconnect
    end)(),
}
for index = 1, #shapes do shapes[index] = tostring(shapes[index]) end
out[#out + 1] = table.concat(shapes, ',')
return table.concat(out, ' ')
`;

function check(handlerSource = handler, helperSource = helpers) {
  return run("invincible cancel", program(handlerSource, helperSource));
}

const expected = [
  "none=1:nil",
  "before=0:nil",
  "after=0:2",
  "foreign=1:nil",
  "stale=1:2",
  "no-native=1:nil",
  "mixed=0:1",
  "epoch=1:2",
  "true,false,false,false,false,false,true,false,true,false,true,false,false,false,false",
].join(" ");
assert.equal(check(), expected,
  "a hit cancelled before Wails' handler or reported cancelled by an instrumented resource never counts toward V289");

const mutations = [
  ["the handler ignores a cancel seen during the event", "handler",
    "                and not (WailsSessionSecurityPrivate.hitCancelledElsewhere\n                    and WailsSessionSecurityPrivate.hitCancelledElsewhere(target, sender))\n", ""],
  ["the deferred count ignores reported cancels", "handler",
    "                        or (WailsSessionSecurityPrivate.hitCancelledElsewhere\n                            and WailsSessionSecurityPrivate.hitCancelledElsewhere(target, sender, hitAt))\n", ""],
  ["a cancel report never expires", "helpers", "return delta >= -100 and delta <= P.cancelledHitWindowMs", "return delta >= -100"],
  ["an older cancel report excuses a later hit", "helpers", "return delta >= -100 and delta <= P.cancelledHitWindowMs", "return delta <= P.cancelledHitWindowMs"],
  ["a cancel by one shooter excuses every shooter", "helpers", "    local at = entry.senders[sender]\n", "    local at = next(entry.senders) and entry.senders[next(entry.senders)]\n"],
  ["a cancel survives a reconnect", "helpers", "if type(entry) ~= 'table' or entry.connectionEpoch ~= P.connectionEpochs[target] then return false end", "if type(entry) ~= 'table' then return false end"],
  ["a non-player hit is recorded", "helpers", "    if not playerOk or not (isPlayer == true or isPlayer == 1) then return false end\n", ""],
];
let caught = 0;
for (const [name, where, from, to] of mutations) {
  const handlerSource = where === "handler" ? handler.replace(from, to) : handler;
  const helperSource = where === "helpers" ? helpers.replace(from, to) : helpers;
  assert.ok(where === "handler" ? handlerSource !== handler : helperSource !== helpers, `mutation anchor missing: ${name}`);
  let result;
  try { result = check(handlerSource, helperSource); } catch (error) { result = `error: ${error.message}`; }
  assert.notEqual(result, expected, `mutation survived: ${name}`);
  caught++;
}

// shared.lua: the sentinel exists only on the server, only in a resource whose own server code cancels a
// weaponDamageEvent, is registered after the resource's own handlers, and reports only a cancelled hit.
const sentinel = between(sharedLua, "-- BEGIN cancelled hit sentinel", "-- END cancelled hit sentinel", "sentinel");
assert.match(sentinel, /^-- BEGIN cancelled hit sentinel\nif isServer and/);
assert.match(sentinel, /originalStringFind\(text, 'CancelEvent', 1, true\)\s*and originalStringFind\(text, 'weaponDamageEvent', 1, true\)/);
assert.match(sentinel, /SetTimeout\(0, function\(\)/);
assert.match(sentinel, /if not cancelledOk or not \(cancelled == true or cancelled == 1\) then return end/);
assert.match(sentinel, /originalExports\.Wails:ReportCancelledHit\(sender, data\.hitGlobalId\)/);
console.log(`Anti-Invincible V2 cancelled hits (real Lua VM): PASS (8 scenarios, 15 helper shapes, ${caught} mutations caught)`);
