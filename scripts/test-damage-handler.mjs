#!/usr/bin/env node
// The weaponDamageEvent handler reads what it needs to know about the hit entity once. It used to ask
// the engine for the same facts (does the entity exist, is it a player's ped, who owns it, what type is
// it, does the shooter's ped exist) up to seven times per bullet, and a gunfight is the one place a
// server runs this handler hundreds of times a second (bench:server with BENCH_DAMAGE_RATE).
//
// The shipped handler is run in a real Lua VM (fengari) next to the frozen original
// (scripts/reference-lua/weapon-damage-handler.lua) over randomized bullets in a simulated world and
// must do exactly the same: the same cancels, bans, strikes, client events, log lines, incident records
// and thread results, with the same state in every table afterwards. Natives are pure functions of the
// world here (the handler is allowed to ask fewer questions, not to get other answers); a ban changes
// the world while the pipeline would be waiting on evidence, the one place the handler can yield, so a
// fact read before that point must not be trusted after it.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { lua, lauxlib, lualib, to_luastring, to_jsstring } from "fengari";

const normalize = (text) => text.replace(/\r\n?/g, "\n");
const server = normalize(readFileSync(new URL("../Wails/stuff/server/server.lua", import.meta.url), "utf8"));
const referenceFile = normalize(readFileSync(new URL("./reference-lua/weapon-damage-handler.lua", import.meta.url), "utf8"));

const START = "    AddEventHandler('weaponDamageEvent', function(sender, data)";
const END = "    local function entityRateExceeded(";
function between(text, start, end) {
  const first = text.indexOf(start);
  assert.ok(first >= 0, `missing start marker: ${start}`);
  const last = text.indexOf(end, first + start.length);
  assert.ok(last > first, `missing end marker: ${end}`);
  return text.slice(first, last);
}
const shipped = between(server, START, END);
const reference = referenceFile.slice(referenceFile.indexOf(START));
assert.ok(reference.startsWith(START), "reference handler fixture");
assert.notEqual(shipped, reference, "the shipped handler is expected to differ from the frozen one");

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

const program = (shippedSource, dev, events, scripted) => String.raw`
local rngState = 20261021
local function rand(n)
    rngState = (rngState * 16807.0) % 2147483647.0
    return math.floor(rngState / 2147483647.0 * n) + 1
end
local function pick(list) return list[rand(#list)] end
local function chance(p) return rand(1000) <= p * 1000 end

local V = {}
local function vec(x, y, z) return setmetatable({ x = x, y = y, z = z }, V) end
V.__sub = function(a, b) return vec(a.x - b.x, a.y - b.y, a.z - b.z) end
V.__len = function(a) return math.sqrt(a.x * a.x + a.y * a.y + a.z * a.z) end

local FISTS, PISTOL, RIFLE, SNIPER, GRENADE, FIRE, ROCKET = 2725352035, 453432689, 3220176749, 100416529, 2481070269, 3750660587, 2982836145
local EXPLOSION = 539292904
local VEHICLE_GUN = 1834887169
local WEAPONS = { FISTS, FISTS, PISTOL, PISTOL, PISTOL, RIFLE, SNIPER, GRENADE, FIRE, EXPLOSION, ROCKET, VEHICLE_GUN, 3452007600,
    849905853, 1003267566, 133987706, 2339582971, 911657153, 0 }
local NAMES = { 'AntiKill', 'AntiSuperPunch', 'AntiSpoofedBullets', 'AntiRemoteKill', 'AntiIllegalHits', 'AntiAimlessHits',
    'AntiVehicleExplode', 'AntiSkipStateSpoof', 'AntiLongRangeHits', 'AntiReplicatedVehicleGodmode', 'Anti-Invincible V2',
    'AntiVehicleGodmode', 'CancelAllExplosions', 'CancelAllFires' }

-- one world description, built once, instantiated for each handler
local spec = { players = {}, handles = {}, netIds = {} }
for id = 1, 5 do spec.players[id] = { ped = id * 10, held = pick({ PISTOL, RIFLE, FISTS, 0 }), vehicle = 0 } end
local function addHandle(handle, etype, isPlayer, owner)
    spec.handles[handle] = {
        etype = etype, isPlayer = isPlayer, owner = owner, exists = true,
        x = rand(900) * 1.0, y = rand(900) * 1.0, z = 30.0, health = 200, body = 1000.0, engine = 1000.0, seats = {},
    }
end
for id = 1, 5 do addHandle(id * 10, 1, true, id) end
-- (an ambient ped is given a "driver" too, which no real ped has: it only makes a branch that wrongly
-- treats every hit entity as a vehicle show up as a difference)
for handle = 101, 108 do
    local driver = rand(4)
    addHandle(handle, 1, false, driver)
    spec.handles[handle].seats[-1] = driver * 10
end
for handle = 201, 206 do addHandle(handle, 2, false, rand(6) - 1) end
for handle = 301, 303 do addHandle(handle, 3, false, rand(6) - 1) end
-- four vehicles with a player at the wheel, close to that player, so that a shot at one reaches the lane
-- that watches a driver's vehicle for hits that never hurt it
for driver = 1, 4 do
    local vehicle, ped = 200 + driver, driver * 10
    spec.handles[vehicle].seats[-1] = ped
    spec.handles[vehicle].owner = driver
    spec.handles[vehicle].x, spec.handles[vehicle].y = spec.handles[ped].x + 5.0, spec.handles[ped].y
end
addHandle(999, 1, false, -1)
spec.handles[999].exists = false
for handle in pairs(spec.handles) do spec.netIds[handle] = handle end
spec.netIds[7001], spec.netIds[7002] = 0, 0

local function copy(value)
    if type(value) ~= 'table' or getmetatable(value) == V then return value end
    local out = {}
    for k, v in pairs(value) do out[k] = copy(v) end
    return out
end

local function ser(value, depth)
    depth = depth or 0
    if depth > 6 then return '...' end
    if type(value) == 'table' then
        if getmetatable(value) == V then return ('v(%.2f,%.2f,%.2f)'):format(value.x, value.y, value.z) end
        local keys = {}
        for k in pairs(value) do keys[#keys + 1] = k end
        table.sort(keys, function(a, b) return tostring(a) < tostring(b) end)
        local out = {}
        for _, k in ipairs(keys) do out[#out + 1] = tostring(k) .. '=' .. ser(value[k], depth + 1) end
        return '{' .. table.concat(out, ',') .. '}'
    end
    if type(value) == 'number' then return ('%.4f'):format(value) end
    return tostring(value)
end

local function build(source, devFlag)
    local I = { log = {}, pending = {} }
    local function L(...)
        local t = table.pack(...)
        for i = 1, t.n do t[i] = tostring(t[i]) end
        I.log[#I.log + 1] = table.concat(t, '|', 1, t.n)
    end
    local world = { players = {}, handles = copy(spec.handles), netIds = copy(spec.netIds), epochs = {}, grants = {},
        bypass = {}, active = {}, enabled = {}, aiming = {}, clock = 1000000, lastHit = 0, lastSender = 0 }
    for id, p in pairs(spec.players) do
        world.players[id] = copy(p)
        world.epochs[id] = id * 3
    end
    for handle, h in pairs(world.handles) do h.pos = vec(h.x, h.y, h.z) end
    for _, name in ipairs(NAMES) do world.active[name] = true world.enabled[name] = true end
    I.world = world

    local env = setmetatable({}, { __index = function(_, name)
        local value = _G[name]
        if value == nil then error('handler used an undefined global: ' .. tostring(name), 2) end
        return value
    end })
    env.os = { time = function() return 1700000000 end }
    env.DEV = devFlag
    env.weaponHistory, env.spoofedBulletStrikes, env.spoofedBulletChallengeSequences = {}, {}, {}
    env.foreignEntityEventStrikes, env.invincibleShots, env.clientLiveState = {}, {}, {}
    env.sessionTokens = setmetatable({}, { __index = function(_, src) return 'token' .. src end })
    env.ignoredSpoofedBulletWeapons = { [GRENADE] = true, [FIRE] = true, [ROCKET] = true }
    local aggregateCalls, rateCalls = {}, {}
    local P = {
        legacyDetectionPolicy = { CancelAllExplosions = true, CancelAllFires = true },
        deadPlayersByAttacker = {},
        connectionEpochs = world.epochs,
        timerElapsed = function(later, earlier) local d = later - earlier if d < 0 then d = 0 end return d end,
        hasActionGrant = function(src, action) return world.grants[tostring(src) .. action] end,
        hasClientReportActionWindow = function() return false end,
        clientHolderExcuses = function() return false end,
        recordCheatIncident = function(attacker, position, victim) L('incident', attacker, position, victim) end,
    }
    env.WailsSessionSecurityPrivate = P
    local lane = {
        skipHitMarginMs = 500, componentRangeModifier = 1.25, rangeFactor = 2, rangeSlack = 30, vehicleShooterRadius = 120,
        vehicleHits = {}, vehicleGodmodeWindowMs = 20000, vehicleGodmodeHits = 2, vehicleGodmodeSenders = 2, vehicleGodmodeMinMs = 0,
    }
    local function verdict(kind, ...)
        local t = table.pack(...)
        local sum = #kind
        for i = 1, t.n do
            local v = t[i]
            if type(v) == 'number' then sum = sum + math.floor(v) % 97 elseif type(v) == 'boolean' then sum = sum + (v and 3 or 1) end
        end
        L(kind, ...)
        return sum % 4 == 0
    end
    lane.judgeRemoteKill = function(...) return verdict('judgeRemoteKill', ...) end
    lane.judgeIllegalHit = function(...) return verdict('judgeIllegalHit', ...) end
    lane.judgeVehicleHit = function(...) return verdict('judgeVehicleHit', ...) end
    -- the armored-model exemption has its own behaviour test (test-server-lanes.mjs, real helper and handler)
    lane.armoredVehicle = function() return false end
    env.serverLaneState = lane
    env.serverLaneWeaponInfo = function(w)
        w = w % 4294967296
        if w == PISTOL then return 120 elseif w == RIFLE then return 120 elseif w == SNIPER then return 400 end
        return nil
    end
    env.validPlayer = function(src)
        src = tonumber(src)
        return src and src > 0 and world.players[src] ~= nil and src or nil
    end
    env.enabled = function(name) return world.enabled[name] == true end
    env.bypassed = function(src, name) return world.bypass[tostring(src) .. name] == true end
    env.activeFor = function(src, name) return world.active[name] == true and not world.bypass[tostring(src) .. name] end
    env.strikeState = function(storage, src, key, threshold, windowMs)
        local bySrc = storage[src]
        if not bySrc then bySrc = {} storage[src] = bySrc end
        local s = bySrc[key]
        if not s then s = { count = 0 } bySrc[key] = s end
        s.count = s.count + 1
        L('strike', src, key, threshold, windowMs, s.count)
        return s.count >= threshold, s.count
    end
    env.exceedsRate = function(src, key, limit, windowMs)
        local id = tostring(src) .. key
        rateCalls[id] = (rateCalls[id] or 0) + 1
        L('rate', src, key, limit, windowMs, rateCalls[id])
        return rateCalls[id] > limit
    end
    env.aggregateRateExceeded = function(src, kind, limit, skip)
        local id = tostring(src) .. kind
        aggregateCalls[id] = (aggregateCalls[id] or 0) + 1
        L('aggregate', src, kind, limit, skip)
        return aggregateCalls[id] % 83 == 0
    end
    env.CancelEvent = function() L('cancel') end
    env.logPlayerDev = function(src, message) L('dev', src, message) end
    env.TriggerClientEvent = function(...) L('trigger', ...) end
    env.ban = function(src, detection, reason)
        L('ban', src, detection, reason)
        -- the ban pipeline waits for evidence capture: the world moves on while the handler is suspended
        I.bans = (I.bans or 0) + 1
        local variant = I.bans % 4
        local h = world.handles[world.lastHit]
        if h then
            if variant == 0 or variant == 2 then h.exists = not h.exists end
            if variant == 1 or variant == 2 then h.isPlayer = not h.isPlayer end
            if variant ~= 0 then h.owner = ((src + #detection) % 5) + 1 end
        end
        local shooter = world.players[world.lastSender]
        if shooter and math.floor(I.bans / 4) % 2 == 1 and world.handles[shooter.ped] then
            world.handles[shooter.ped].exists = not world.handles[shooter.ped].exists
        end
        return true
    end
    env.GetPlayerName = function(src) return world.players[src] and ('player' .. src) or nil end
    env.GetGameTimer = function() return world.clock end
    env.Wait = function() end
    env.CreateThread = function(fn) I.pending[#I.pending + 1] = fn end
    local function handle(h) return world.handles[h] end
    env.GetPlayerPed = function(src) local p = world.players[src] return p and p.ped or 0 end
    env.NetworkGetEntityFromNetworkId = function(n) return world.netIds[n] or 0 end
    env.DoesEntityExist = function(h) local e = handle(h) return e ~= nil and e.exists == true end
    env.IsPedAPlayer = function(h) local e = handle(h) return e ~= nil and e.isPlayer == true end
    env.NetworkGetEntityOwner = function(h) local e = handle(h) return e and e.owner or -1 end
    env.GetEntityType = function(h) local e = handle(h) return e and e.etype or 0 end
    env.GetEntityCoords = function(h) local e = handle(h) return e and e.pos or vec(0, 0, 0) end
    env.GetEntityHealth = function(h) local e = handle(h) return e and e.health or 0 end
    env.GetPedArmour = function() return 0 end
    env.GetSelectedPedWeapon = function(h)
        for _, p in pairs(world.players) do if p.ped == h then return p.held end end
        return 0
    end
    env.GetVehiclePedIsIn = function(h)
        for _, p in pairs(world.players) do if p.ped == h then return p.vehicle end end
        return 0
    end
    env.IsPedInAnyVehicle = function(h) return env.GetVehiclePedIsIn(h) ~= 0 end
    env.GetPedInVehicleSeat = function(v, seat) local e = handle(v) return e and e.seats[seat] or 0 end
    env.GetVehicleBodyHealth = function(v) local e = handle(v) return e and e.body or 1000.0 end
    env.GetVehicleEngineHealth = function(v) local e = handle(v) return e and e.engine or 1000.0 end
    env.IsPlayerFreeAiming = function(src) return world.aiming[src] end
    env.AddEventHandler = function(name, fn) assert(name == 'weaponDamageEvent') I.handler = fn end
    local chunk, problem = load(source, '=handler', 't', env)
    if not chunk then error(problem) end
    chunk()
    I.env = env
    I.state = function()
        local handles = {}
        for handle, h in pairs(world.handles) do
            handles[#handles + 1] = handle .. ':' .. tostring(h.exists) .. tostring(h.isPlayer) .. tostring(h.owner)
        end
        table.sort(handles)
        return table.concat(handles, ',') .. ser({
            strikes = env.foreignEntityEventStrikes, spoofed = env.spoofedBulletStrikes,
            challenges = env.spoofedBulletChallengeSequences, invincible = env.invincibleShots,
            live = env.clientLiveState, vehicleHits = lane.vehicleHits, dead = P.deadPlayersByAttacker,
            rates = rateCalls, aggregate = aggregateCalls,
        })
    end
    return I
end

local function operations()
    local ops = {}
    for _ = 1, rand(6) do
        local kind = rand(10)
        if kind == 1 then ops[#ops + 1] = { 'held', rand(5), pick({ PISTOL, RIFLE, FISTS, 0, SNIPER, GRENADE }) }
        elseif kind == 2 then ops[#ops + 1] = { 'exists', pick({ 10, 20, 30, 101, 102, 201, 202, 301 }), chance(0.8) }
        elseif kind == 3 then ops[#ops + 1] = { 'owner', pick({ 10, 20, 30, 40, 101, 201, 202, 301 }), pick({ -1, 1, 2, 3, 4, 5, 9 }) }
        elseif kind == 4 then ops[#ops + 1] = { 'vehicle', rand(5), pick({ 0, 0, 201, 202, 203 }) }
        elseif kind == 5 then ops[#ops + 1] = { 'seat', pick({ 201, 202, 203, 204 }), pick({ 10, 20, 30, 40, 50, 0 }) }
        elseif kind == 6 then ops[#ops + 1] = { 'active', pick({ 'AntiKill', 'AntiSuperPunch', 'AntiSpoofedBullets', 'AntiRemoteKill', 'AntiIllegalHits',
            'AntiAimlessHits', 'AntiVehicleExplode', 'AntiSkipStateSpoof', 'AntiLongRangeHits', 'AntiReplicatedVehicleGodmode', 'Anti-Invincible V2' }), chance(0.75) }
        elseif kind == 7 then ops[#ops + 1] = { 'grant', rand(5) .. pick({ 'weapon', 'protection' }), chance(0.3) }
        elseif kind == 8 then ops[#ops + 1] = { 'aiming', rand(5), pick({ true, false, 0 }) }
        elseif kind == 9 then ops[#ops + 1] = { 'health', pick({ 10, 20, 30, 40, 50, 101, 102 }), pick({ 50, 100, 101, 150, 200 }) }
        else ops[#ops + 1] = { 'isPlayer', pick({ 101, 102, 201, 301 }), chance(0.2) } end
    end
    ops[#ops + 1] = { 'clock', pick({ 0, 100, 300, 800, 1000 }) }
    ops[#ops + 1] = { 'coords', pick({ 10, 20, 30, 40, 50, 101, 201 }), rand(900) * 1.0, rand(900) * 1.0 }
    -- the drivers' world drifts with the random operations above; pull it back often so that a shot at a
    -- driver's vehicle regularly meets the conditions of the lane that watches it
    if chance(0.5) then ops[#ops + 1] = { 'realign' } end
    if chance(0.5) then ops[#ops + 1] = { 'near', pick({ 10, 20, 30, 40, 50 }), pick({ 201, 202, 203, 204 }) } end
    if chance(0.5) then ops[#ops + 1] = { 'live', rand(5), pick({ 0, 100, 600, 2000 }) } end
    return ops
end
local function apply(I, ops)
    local world = I.world
    for _, op in ipairs(ops) do
        local kind, a, b, c = op[1], op[2], op[3], op[4]
        if kind == 'held' then world.players[a].held = b
        elseif kind == 'exists' then world.handles[a].exists = b
        elseif kind == 'owner' then world.handles[a].owner = b
        elseif kind == 'vehicle' then world.players[a].vehicle = b
        elseif kind == 'seat' then world.handles[a].seats[-1] = b
        elseif kind == 'active' then world.active[a] = b
        elseif kind == 'grant' then world.grants[a] = b
        elseif kind == 'aiming' then world.aiming[a] = b
        elseif kind == 'health' then world.handles[a].health = b
        elseif kind == 'isPlayer' then world.handles[a].isPlayer = b
        elseif kind == 'clock' then world.clock = world.clock + a
        elseif kind == 'coords' then world.handles[a].pos = vec(b, c, 30.0)
        elseif kind == 'realign' then
            for driver = 1, 4 do
                world.handles[driver * 10].owner = driver
                world.handles[driver * 10].isPlayer = true
                world.handles[driver * 10].exists = true
                world.handles[200 + driver].owner = driver
                world.handles[200 + driver].exists = true
                world.handles[200 + driver].isPlayer = false
                world.handles[200 + driver].seats[-1] = driver * 10
            end
        elseif kind == 'near' then
            local target = world.handles[b].pos
            world.handles[a].pos = vec(target.x + 10.0, target.y, target.z)
        elseif kind == 'senderGone' then
            world.handles[world.players[a].ped].exists = false
        elseif kind == 'live' then
            I.env.clientLiveState[a] = { receivedAt = world.clock - b }
        end
    end
end

local function event()
    local sender = pick({ 1, 2, 3, 4, 5, 1, 2, 3, 6, '2', 0, -1 })
    local targets = { 10, 20, 30, 40, 50, 101, 102, 103, 201, 202, 203, 204, 301, 999, 0, 7001 }
    local hit = pick(targets)
    if tonumber(sender) and tonumber(sender) >= 1 and tonumber(sender) <= 5 and chance(0.08) then hit = tonumber(sender) * 10 end
    local data = {
        weaponType = pick(WEAPONS),
        weaponDamage = pick({ 0, 1, 26, 100, 200, 512, 999, 1000, 9999 }),
        damageFlags = pick({ 0, 1, 513, 454, 522, 525312, 524288, 198, 524810, 8339382, 1581104, 16, 2642962, 1500000, 3 }),
        hitComponent = pick({ 0, 20, 5, 0 }),
        damageType = pick({ 3, 3, 3, 10, 1, 2 }),
        actionResultId = pick({ 0, 0, 1 }),
        parentGlobalId = pick({ -1, 0, 0, 0, 1, 10, 20, 201 }),
        damageTime = pick({ 0, 300000, 100 }),
        hitGlobalId = pick({ hit, hit, hit, hit, 0, 'x', false }),
        silenced = chance(0.25), willKill = chance(0.25), hasImpactDir = chance(0.25), f133 = chance(0.1),
        overrideDefaultDamage = chance(0.1),
    }
    if chance(0.3) then
        -- tuples the first block of the handler knows by heart, and the shapes of an ordinary hit
        local tuple = pick({
            { FISTS, 522, 26, 3, 0 }, { FISTS, 454, 0, 3, 0 }, { FISTS, 525312, 50, 3, 0 }, { PISTOL, 3, 26, 3, 0 },
            { RIFLE, 524290, 30, 10, 0 }, { PISTOL, 513, 26, 3, 0 }, { RIFLE, 1, 26, 3, 0 }, { PISTOL, 3, 26, 3, 10 },
        })
        data.weaponType, data.damageFlags, data.weaponDamage, data.damageType, data.parentGlobalId = tuple[1], tuple[2], tuple[3], tuple[4], tuple[5]
        if tuple[2] == 454 then data.hitComponent = 20 end
    end
    if chance(0.05) then data.weaponType = nil end
    if chance(0.04) then data = pick({ false, 'x', 7 }) end
    return sender, data, hit
end

local reference = build(${luaLong(reference)}, ${dev})
local shipped = build(${luaLong(shippedSource)}, ${dev})

local compared, errors, bans, cancels, yields = 0, 0, 0, 0, 0
local step = 0
local function runEvent(ops, sender, data, hit)
    step = step + 1
    if tonumber(sender) and reference.world.players[tonumber(sender)] and chance(0.08) then
        -- the shooter's ped is gone
        ops[#ops + 1] = { 'senderGone', tonumber(sender) }
    end
    if tonumber(sender) and reference.world.players[tonumber(sender)] and reference.world.handles[hit] and chance(0.4) then
        -- the shooter stands next to what it hits
        ops[#ops + 1] = { 'near', reference.world.players[tonumber(sender)].ped, hit }
    end
    apply(reference, ops)
    apply(shipped, ops)
    reference.world.lastHit, shipped.world.lastHit = hit, hit
    reference.world.lastSender, shipped.world.lastSender = tonumber(sender) or 0, tonumber(sender) or 0
    -- a held weapon that matches the payload half of the time, so the mismatch lanes are not the only road
    if type(data) == 'table' and chance(0.5) then
        local p = reference.world.players[tonumber(sender)]
        if p then
            p.held = data.weaponType or p.held
            shipped.world.players[tonumber(sender)].held = p.held
        end
    end
    local function drive(I)
        I.log = {}
        local copyOfData = copy(data)
        local ok = pcall(I.handler, sender, copyOfData)
        local threadResults = {}
        for index, fn in ipairs(I.pending) do
            local threadOk, result = pcall(fn)
            threadResults[#threadResults + 1] = index .. ':' .. tostring(threadOk)
        end
        I.pending = {}
        return ok, table.concat(I.log, '\n') .. '\nthreads ' .. table.concat(threadResults, ',')
    end
    local okA, logA = drive(reference)
    local okB, logB = drive(shipped)
    compared = compared + 1
    if okA ~= okB then error(('handler errors differ at step %d: reference=%s shipped=%s'):format(step, tostring(okA), tostring(okB))) end
    if not okA then errors = errors + 1 end
    if logA ~= logB then
        error(('handler output differs at step %d (sender %s):\n--- reference\n%s\n--- shipped\n%s'):format(step, tostring(sender), logA, logB))
    end
    -- the tables only grow, so a difference stays visible; look at them every few bullets and after every
    -- bullet that ended in the suspending ban
    if step % 15 == 0 or logA:find('AntiReplicatedVehicleGodmode', 1, true) then
        local stateA, stateB = reference.state(), shipped.state()
        if stateA ~= stateB then
            error(('handler state differs at step %d:\n--- reference\n%s\n--- shipped\n%s'):format(step, stateA, stateB))
        end
    end
    local _, banCount = logA:gsub('\nban|', '\n')
    if logA:sub(1, 4) == 'ban|' then banCount = banCount + 1 end
    bans = bans + banCount
    local _, cancelCount = logA:gsub('cancel', 'cancel')
    cancels = cancels + cancelCount
    if logA:find('ban|%d+|AntiReplicatedVehicleGodmode') then yields = yields + 1 end
end
for _ = 1, ${events} do runEvent(operations(), event()) end

-- A vehicle's driver is only banned for hits that never hurt the vehicle when two different players have
-- shot it one after the other; that ban is the one place the handler is suspended mid-way, with the world
-- free to change underneath it. Random bullets reach it about once in a thousand, so build the pairs.
local function bullet(sender, vehicle)
    return sender, {
        weaponType = PISTOL, weaponDamage = 26, damageFlags = 3, damageType = 3, parentGlobalId = 0,
        hitComponent = 0, hitGlobalId = vehicle, damageTime = 12345, willKill = false,
    }, vehicle
end
for _ = 1, ${scripted} do
    local driver = rand(4)
    local vehicle = 200 + driver
    local first, second = rand(5), rand(5)
    local prepare = {
        { 'realign' }, { 'near', first * 10, vehicle }, { 'near', second * 10, vehicle },
        { 'active', 'AntiReplicatedVehicleGodmode', true }, { 'active', 'Anti-Invincible V2', chance(0.85) },
        { 'active', 'AntiKill', chance(0.5) }, { 'health', vehicle, pick({ 200, 120, 90 }) },
        { 'clock', 100 },
    }
    if chance(0.5) then prepare[#prepare + 1] = { 'vehicle', first, 0 } end
    runEvent(prepare, bullet(first, vehicle))
    runEvent({ { 'clock', pick({ 100, 700, 25000 }) }, { 'near', second * 10, vehicle } }, bullet(second, vehicle))
end
return table.concat({ compared, errors, bans, cancels, yields }, ':')
`;

const EVENTS = Number(process.env.DAMAGE_EVENTS || 2500);
const SCRIPTED = Number(process.env.DAMAGE_SCRIPTED || 250);
function check(dev, source = shipped, events = EVENTS, scripted = SCRIPTED) {
  return run(`damage handler differential (DEV=${dev})`, program(source, dev, events, scripted));
}

const [compared, errors, bans, cancels, yields] = check(false).split(":").map(Number);
assert.equal(compared, EVENTS + SCRIPTED * 2);
assert.ok(bans > 40, `the vectors must reach bans (${bans})`);
assert.ok(cancels > 100, `the vectors must reach cancels (${cancels})`);
assert.ok(yields > 10, `the vectors must reach the ban that suspends the handler (${yields})`);
assert.ok(errors < EVENTS * 0.06, `the vectors must not mostly error (${errors})`);
const [, , devBans] = check(true, shipped, 1200, 100).split(":").map(Number);
assert.ok(devBans > 10, "DEV run reaches bans too");

// Every shortcut has to matter to the comparison above, or the comparison does not cover it.
const mutations = [
  ["the owner of any live entity counts as a hit player", (s) => s.replace("local hitOwner = hitIsPlayerPed and validPlayer(", "local hitOwner = hitLive and validPlayer(")],
  ["a hit entity counts as live without asking", (s) => s.replace("local hitLive = hitEntity ~= 0 and DoesEntityExist(hitEntity)", "local hitLive = hitEntity ~= 0")],
  ["the shooter's ped counts as live without asking", (s) => s.replace("local senderPedLive = senderPed and senderPed ~= 0 and DoesEntityExist(senderPed)", "local senderPedLive = senderPed and senderPed ~= 0")],
  ["the entity type is read without the shooter's ped", (s) => s.replace("local hitType = hitExists and senderPedValid and GetEntityType(hitEntity) or nil", "local hitType = hitExists and GetEntityType(hitEntity) or nil")],
  ["the long range check judges any entity", (s) => s.replace("if hitExists and senderPedValid and hitIsPlayerPed and activeFor(sender, 'AntiLongRangeHits') then", "if hitExists and senderPedValid and activeFor(sender, 'AntiLongRangeHits') then")],
  ["the vehicle branch runs for any hit entity", (s) => s.replace("if hitType == 2 and damage > 0 then", "if hitType ~= nil and damage > 0 then")],
  ["the skip-state mark applies to any entity type", (s) => s.replace("if hitType == 1 and serverLaneWeaponInfo(weaponType)", "if hitType ~= nil and serverLaneWeaponInfo(weaponType)")],
  ["the punch distance check ignores the hit entity", (s) => s.replace("flags == 522 and hitLive and senderPed ~= 0", "flags == 522 and senderPed ~= 0")],
  ["the weapon mismatch lane ignores the owner", (s) => s.replace("and hitIsPlayerPed and hitOwner ~= sender", "and hitIsPlayerPed")],
  ["the weapon mismatch lane ignores the shooter's ped", (s) => s.replace("            and senderPedLive\n            and not WailsSessionSecurityPrivate.hasActionGrant(sender, 'weapon')\n        then\n            local payload", "            and not WailsSessionSecurityPrivate.hasActionGrant(sender, 'weapon')\n        then\n            local payload")],
  ["a ban that suspends the handler is not noted", (s) => s.replace("                        mayHaveYielded = true\n", "")],
  ["the shooter's ped is not read again after a suspension", (s) => s.replace("        if mayHaveYielded then\n            senderPedExists =", "        if false then\n            senderPedExists =")],
  ["the invincibility lane trusts the target from before a suspension", (s) => s.replace("            if mayHaveYielded then\n                targetPed =", "            if false then\n                targetPed =")],
  ["the invincibility lane ignores the shooter's ped", (s) => s.replace("            if target and senderPedExists then", "            if target then")],
  ["the first hit-player record ignores the owner", (s) => s.replace("        if hitOwner and hitOwner ~= sender then\n            WailsSessionSecurityPrivate.recordCheatIncident(", "        if hitOwner then\n            WailsSessionSecurityPrivate.recordCheatIncident(")],
];
const uncaught = [];
for (const [name, mutate] of mutations) {
  const mutated = mutate(shipped);
  assert.notEqual(mutated, shipped, `mutation anchor missing: ${name}`);
  try {
    check(false, mutated, 1200, SCRIPTED);
    uncaught.push(name);
  } catch (error) {
    if (!/differs|differ/.test(String(error.message))) throw error;
  }
}
assert.deepEqual(uncaught, [], `mutations not caught: ${uncaught.join("; ")}`);

console.log(`weaponDamageEvent: shipped == reference over ${compared} bullets (${bans} bans, ${cancels} cancels, ${yields} suspended by a ban; ${errors} errored identically), ${mutations.length} mutations caught`);
