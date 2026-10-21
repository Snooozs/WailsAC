#!/usr/bin/env node
// Equivalence of the server hot-path shortcuts found with `npm run bench:server`. Each one is run in a
// real Lua VM (fengari) next to the code it replaced, frozen below as REFERENCE_*, over randomized
// inputs, and must give the same answers, the same native/helper calls in the same order and the
// same state afterwards:
//   1. hasGameplayBypass compares the group lists through sets built once per list instead of
//      lowercasing every listed identifier on every call.
//   2. The gameplay lanes' bypassed() cache accepts an entry age it already accepted for the same
//      `now` without recomputing it.
//   3. The vehicle telekinesis scan reads its limits once per scan and the distance since the last
//      scan once per vehicle.
//   4. sanitizeClientLiveState rebuilds a live_state's fingerprint triple from the last one the
//      player had accepted when the frame repeats it, instead of matching and sorting it again.
//   5. sendClientInit skips decoding the heartbeat key batch when its JSON equals the text the
//      current batch was last checked against (the second fire of every join).
// The one assumption (1) relies on is pinned at the end: a group's lists are fresh copies made by
// validateRuntimeSettings and nothing writes into them afterwards.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { lua, lauxlib, lualib, to_luastring, to_jsstring } from "fengari";

const server = readFileSync(new URL("../Wails/stuff/server/server.lua", import.meta.url), "utf8").replace(/\r\n?/g, "\n");

function between(start, end, inclusiveEnd = false) {
  const first = server.indexOf(start);
  assert.ok(first >= 0, `missing start marker: ${start}`);
  const last = server.indexOf(end, first + start.length);
  assert.ok(last > first, `missing end marker: ${end}`);
  return server.slice(first, inclusiveEnd ? last + end.length : last);
}

// ---- the replaced code, verbatim from 52a6712 ---------------------------------------------------
const REFERENCE_HAS_GAMEPLAY_BYPASS = String.raw`function WailsSessionSecurityPrivate.hasGameplayBypass(src, detectionType)
    src = tonumber(src)
    if not src or src <= 0 or GetPlayerName(src) == nil then return false end
    -- Self-protection is not exemptible, so the answer is no before any group is consulted.
    if type(detectionType) == 'string'
        and WailsSessionSecurityPrivate.nonExemptibleDetections[detectionType] == true
    then
        return false
    end
    local groups = Wails.RuntimeSettings and Wails.RuntimeSettings.BypassGroups
    if type(groups) ~= 'table' or #groups == 0 then return false end

    local identifierSet = nil
    for groupIndex = 1, #groups do
        local group = groups[groupIndex]
        if type(group) == 'table' and group.enabled == true then
            -- Scope first: a group that does not cover this detection cannot exempt it, so its
            -- membership never even needs resolving.
            local covers = group.allDetections == true
            if not covers and type(detectionType) == 'string' and type(group.detections) == 'table' then
                for index = 1, #group.detections do
                    if group.detections[index] == detectionType then covers = true break end
                end
            end
            -- nil detectionType asks "exempt from anything", so any live scope counts.
            if not covers and detectionType == nil then
                covers = type(group.detections) == 'table' and #group.detections > 0
            end
            if covers then
                if identifierSet == nil then
                    identifierSet = {}
                    local ok, identifiers = trustedPcall(GetPlayerIdentifiers, src)
                    if ok and type(identifiers) == 'table' then
                        for index = 1, #identifiers do
                            local value = identifiers[index]
                            if type(value) == 'string' then identifierSet[value:lower()] = true end
                        end
                    end
                end
                if type(group.identifiers) == 'table' then
                    for index = 1, #group.identifiers do
                        local wanted = group.identifiers[index]
                        if type(wanted) == 'string' and identifierSet[wanted:lower()] then
                            return true
                        end
                    end
                end
                -- Optional and off by default. Only a server whose owner typed an ACE object into
                -- the panel reaches this, and it is the last thing tried rather than the first.
                if type(group.aceObjects) == 'table' then
                    for index = 1, #group.aceObjects do
                        local object = group.aceObjects[index]
                        if type(object) == 'string' and #object > 0 then
                            local aceOk, allowed = trustedPcall(
                                WailsSessionSecurityPrivate.isPlayerAceAllowed,
                                tostring(src),
                                object
                            )
                            if aceOk and allowed == true then return true end
                        end
                    end
                end
            end
        end
    end
    return false
end

`;
const REFERENCE_BYPASSED = String.raw`    local function bypassed(src, detectionType, nowHint)
        if type(detectionType) ~= 'string' or detectionType == '' then return false end
        local numericSrc = tonumber(src)
        if numericSrc == nil or numericSrc <= 0 then return false end
        local revision = WailsSessionSecurityPrivate.gameplayBypassPolicyGeneration
        local connectionEpoch = WailsSessionSecurityPrivate.connectionEpochs[numericSrc] or 0
        local cached = bypassScopeCache[numericSrc]
        local now = type(nowHint) == 'number' and nowHint or GetGameTimer()
        -- Fast path, and the reason this function was worth touching at all: the entity and damage
        -- handlers ask about several scopes for the SAME player in one event, and the 250ms lane
        -- asks four times per player per tick. Every one of those used to run validPlayer first,
        -- which means a GetPlayerName native call across the Lua/C boundary, before it was allowed
        -- to look at the cache it was going to hit anyway. On 64 slots that alone was roughly 2500
        -- native calls a second spent proving something the cache entry already proves.
        --
        -- An entry that still matches this player's connection epoch and the current policy
        -- revision was necessarily built while they were connected, and it cannot outlive them:
        -- clearPlayerState drops it from playerDropped, and the 250ms lane drops it again for any
        -- source whose ped has gone. So the probe would only ever repeat a proof already in hand.
        if cached ~= nil
            and cached.revision == revision
            and cached.connectionEpoch == connectionEpoch
            and WailsSessionSecurityPrivate.timerElapsed(now, cached.checkedAt) <= BYPASS_SCOPE_CACHE_TTL_MS
        then
            local fastResult = cached.scopes[detectionType]
            if fastResult ~= nil then return fastResult end
        end
        -- Slow path keeps the full probe: building or refreshing an entry still has to establish
        -- that this source is a real connected player before anything is cached against it.
        src = validPlayer(numericSrc)
        if src == nil then return false end
        if not cached or cached.revision ~= revision or cached.connectionEpoch ~= connectionEpoch
            or WailsSessionSecurityPrivate.timerElapsed(now, cached.checkedAt) > BYPASS_SCOPE_CACHE_TTL_MS
        then
            cached = {
                revision = revision,
                connectionEpoch = connectionEpoch,
                checkedAt = now,
                scopes = {},
            }
            bypassScopeCache[src] = cached
        end
        local cachedResult = cached.scopes[detectionType]
        if cachedResult ~= nil then return cachedResult end
        local result = WailsSessionSecurityPrivate.hasGameplayBypass(src, detectionType)
        cached.scopes[detectionType] = result == true
        return result == true
    end

`;
const REFERENCE_TELEKINESIS_SCAN = String.raw`    function serverLaneState.scanVehicleTelekinesis(now)
        local lane = serverLaneState
        if not enabled('AntiVehicleTelekinesis') then
            lane.telekinesisLast, lane.telekinesisStruck, lane.recentExplosions = {}, {}, {}
            return
        end
        local vehiclesOk, vehicles = pcall(GetAllVehicles)
        if not vehiclesOk or type(vehicles) ~= 'table' then return end
        local seen, struck, candidates, fast = {}, {}, {}, {}
        for _, vehicle in ipairs(vehicles) do
            local last = lane.telekinesisLast[vehicle]
            local coordsOk, coords = pcall(GetEntityCoords, vehicle)
            -- Most vehicles are parked. One whose position did not change since the last scan keeps
            -- its last speed instead of a second native read, but at most telekinesisSpeedReuse
            -- scans in a row, so a car that only gains velocity (pinned against a wall) is still
            -- read within 600ms.
            local speedOk, speed, speedAge = true, nil, 0
            if coordsOk and coords and last and type(last.speed) == 'number'
                and last.speedAge < lane.telekinesisSpeedReuse and #(coords - last.pos) < 0.05
            then
                speed, speedAge = last.speed, last.speedAge + 1
            else
                speedOk, speed = pcall(GetEntitySpeed, vehicle)
            end
            if coordsOk and coords and speedOk and type(speed) == 'number' and speed == speed then
                local sample = {
                    handle = vehicle, pos = coords, speed = speed, speedAge = speedAge, at = now, dragStreak = 0,
                    anchor = last and last.anchor or nil,
                }
                seen[vehicle] = sample
                local struckUntil = lane.telekinesisStruck[vehicle]
                if struckUntil and now < struckUntil then struck[vehicle] = struckUntil end
                if speed >= lane.telekinesisRamSpeed then fast[#fast + 1] = sample end
                local elapsed = last and now - last.at or 0
                if last and elapsed > 0 and elapsed <= lane.telekinesisMaxGapMs and not struck[vehicle] then
                    sample.prev = last.pos
                    local gained = speed - last.speed
                    if gained >= lane.telekinesisLaunchDelta and speed >= lane.telekinesisLaunchSpeed
                        and gained * 1000 / elapsed >= lane.telekinesisLaunchAccel
                    then
                        sample.kind = 'launch'
                        sample.gained, sample.elapsed = gained, elapsed
                        candidates[#candidates + 1] = sample
                    elseif speed < lane.telekinesisDragMaxSpeed and last.speed < lane.telekinesisDragMaxSpeed
                        and #(coords - last.pos) * 1000 / elapsed >= lane.telekinesisDragRate
                    then
                        -- Owner read only here: the streak must belong to one client throughout.
                        local ownerOk, owner = pcall(NetworkGetEntityOwner, vehicle)
                        sample.owner = ownerOk and owner or nil
                        local continued = last.dragStreak > 0 and sample.owner ~= nil and sample.owner == last.owner
                        sample.dragStreak = continued and last.dragStreak + 1 or 1
                        sample.dragFrom = continued and last.dragFrom or last.pos
                        sample.dragAt = now
                        sample.rate = #(coords - last.pos) * 1000 / elapsed
                        if sample.dragStreak >= lane.telekinesisDragSamples then
                            sample.kind = 'drag'
                            candidates[#candidates + 1] = sample
                        end
                    elseif last.dragStreak > 0 and speed < lane.telekinesisDragMaxSpeed
                        and #(coords - last.pos) < 0.05
                        and WailsSessionSecurityPrivate.timerElapsed(now, last.dragAt) <= lane.telekinesisDragHoldMs
                    then
                        sample.dragStreak, sample.dragFrom, sample.dragAt = last.dragStreak, last.dragFrom, last.dragAt
                        sample.owner, sample.rate = last.owner, last.rate
                    end
                end
                -- The parking spot a grabbed car goes back to: where it last stood still for
                -- telekinesisAnchorMs. Driving it off forgets the spot, so a car parked somewhere
                -- new is never sent back to where it stood an hour ago.
                if last and speed < 0.5 and #(coords - last.pos) < 0.2 then
                    sample.stillSince = last.stillSince or last.at
                    if now - sample.stillSince >= lane.telekinesisAnchorMs
                        and (sample.anchor == nil or #(coords - sample.anchor.pos) > 0.5)
                    then
                        local rotationOk, rotation = pcall(GetEntityRotation, vehicle)
                        sample.anchor = { pos = coords, rot = rotationOk and rotation or nil }
                    end
                elseif speed >= lane.telekinesisDriveSpeed and sample.kind == nil then
                    sample.anchor = nil
                end
            end
        end
        lane.telekinesisLast = seen
        -- Judged after the walk: the ban below can yield, and the verdicts need the whole scan's
        -- fast vehicles to rule out a collision.
        for _, sample in ipairs(candidates) do
            local vehicle = sample.handle
            local ownerOk, owner = pcall(NetworkGetEntityOwner, vehicle)
            local ownerPed = ownerOk and type(owner) == 'number' and owner > 0 and GetPlayerPed(owner) or 0
            local attachedOk, attachedTo = pcall(GetEntityAttachedTo, vehicle)
            local typeOk, vehicleType = pcall(GetVehicleType, vehicle)
            if ownerPed and ownerPed ~= 0 and attachedOk and attachedTo == 0
                and typeOk and vehicleType ~= 'train'
                and not struck[vehicle]
                and not vehicleHasAnyOccupant(vehicle)
                and (sample.kind == 'drag' or not serverLaneState.telekinesisExplained(sample, now, fast))
                and activeFor(owner, 'AntiVehicleTelekinesis')
                and WailsSessionSecurityPrivate.hasActionGrant(owner, 'entity') ~= true
                and not WailsSessionSecurityPrivate.hasClientReportActionWindow(owner, 'AntiVehicleTelekinesis')
            then
                struck[vehicle] = now + lane.telekinesisRestoreMs[#lane.telekinesisRestoreMs] + 1000
                local launch = sample.kind == 'launch'
                local anchor = sample.anchor
                WailsSessionSecurityPrivate.recordCheatIncident(owner, sample.pos)
                if sample.prev then WailsSessionSecurityPrivate.recordCheatIncident(owner, sample.prev) end
                serverLaneState.restoreVehicle(
                    vehicle,
                    anchor and anchor.pos or (launch and sample.prev or sample.dragFrom),
                    anchor and anchor.rot or nil
                )
                local confirmed, count = strikeState(
                    foreignEntityEventStrikes, owner, launch and 'telekinesis-launch' or 'telekinesis-drag',
                    launch and lane.telekinesisLaunchStrikes or lane.telekinesisDragStrikes, lane.telekinesisWindowMs
                )
                if launch then
                    logPlayerDev(owner, ('returned empty vehicle launched to %.0f m/s (+%.0f in %d ms) %d/%d'):format(
                        sample.speed, sample.gained, sample.elapsed, count, lane.telekinesisLaunchStrikes
                    ))
                    if confirmed then
                        ban(owner, 'AntiVehicleTelekinesis', ('Launched %d empty vehicles faster than physics allows (last +%.0f m/s in %d ms)'):format(
                            count, sample.gained, sample.elapsed
                        ))
                    end
                else
                    logPlayerDev(owner, ('returned empty vehicle dragged at %.1f m/s with zero velocity %d/%d'):format(
                        sample.rate, count, lane.telekinesisDragStrikes
                    ))
                    if confirmed then
                        ban(owner, 'AntiVehicleTelekinesis', ('Dragged %d empty vehicles by position without velocity (last %.1f m/s)'):format(
                            count, sample.rate
                        ))
                    end
                end
            end
        end
        lane.telekinesisStruck = struck
    end
`;

const REFERENCE_SANITIZE_CLIENT_LIVE_STATE = String.raw`local function sanitizeClientLiveState(data)
    if type(data) ~= 'table' then return nil end
    local state = {}
    if type(data.fps) == 'number' and data.fps == data.fps
        and data.fps >= 1 and data.fps <= 1000
    then
        state.fps = math.floor(data.fps)
    end
    if type(data.speed) == 'number' and data.speed == data.speed and data.speed >= 0 and data.speed <= 1000 then
        state.speed = data.speed
    end
    if type(data.weapon) == 'string' and #data.weapon > 0 and #data.weapon <= 64 then
        state.weapon = data.weapon
    end
    if type(data.ammo) == 'number' and data.ammo == data.ammo and data.ammo >= 0 and data.ammo <= 100000 then
        state.ammo = math.floor(data.ammo)
    end
    -- Raw GetEntityHealth range (0-200ish, 100 = dead baseline), left unnormalized here just like
    -- weapon/ammo above; the telemetry-divergence comparison normalizes both sides together with
    -- the same max(0, raw-100) rule readTrustedPlayerState already uses.
    if type(data.health) == 'number' and data.health == data.health
        and data.health >= 0 and data.health <= 1000
    then
        state.health = data.health
    end
    if type(data.position) == 'table' then
        local px, py, pz = data.position.x, data.position.y, data.position.z
        if type(px) == 'number' and type(py) == 'number' and type(pz) == 'number'
            and px == px and py == py and pz == pz
            and math.abs(px) <= 20000 and math.abs(py) <= 20000 and math.abs(pz) <= 20000
        then
            state.position = { x = px, y = py, z = pz }
        end
    end
    if data.vehicle == false then
        state.vehicle = false
    elseif type(data.vehicle) == 'table' then
        local vehicle = {}
        if type(data.vehicle.model) == 'string' and #data.vehicle.model > 0 and #data.vehicle.model <= 64 then
            vehicle.model = data.vehicle.model
        end
        if type(data.vehicle.speed) == 'number' and data.vehicle.speed == data.vehicle.speed and data.vehicle.speed >= 0 and data.vehicle.speed <= 1000 then
            vehicle.speed = data.vehicle.speed
        end
        if type(data.vehicle.health) == 'number' and data.vehicle.health == data.vehicle.health and data.vehicle.health >= 0 and data.vehicle.health <= 100000 then
            vehicle.health = math.floor(data.vehicle.health)
        end
        if next(vehicle) then state.vehicle = vehicle end
    end
    -- GetGameplayCamRot(2) in degrees, only for the camera anti-spoof comparison.
    if type(data.camRot) == 'table' then
        local cx, cz = data.camRot.x, data.camRot.z
        if type(cx) == 'number' and type(cz) == 'number' and cx == cx and cz == cz
            and math.abs(cx) <= 360 and math.abs(cz) <= 360
        then
            state.camRot = { x = cx, z = cz, scriptCam = data.camRot.scriptCam == true }
        end
    end
    -- Skip conditions the client's gameplay lanes exempt on, only for AntiSkipStateSpoof.
    if type(data.skip) == 'table' then
        state.skip = {
            cutscene = data.skip.cutscene == true,
            playerSwitch = data.skip.playerSwitch == true,
            spectator = data.skip.spectator == true,
            dead = data.skip.dead == true,
            inVehicle = data.skip.inVehicle == true,
            swimming = data.skip.swimming == true,
            attached = data.skip.attached == true,
        }
        local model = data.skip.model
        if type(model) == 'number' and model >= 0 and model < 4294967296 and model == math.floor(model) then
            state.skip.model = model
        end
    end
    if type(data.extraIdentifiers) == 'table' and #data.extraIdentifiers <= 3 then
        local identifiers = {}
        local seen = {}
        for index = 1, #data.extraIdentifiers do
            local candidate = data.extraIdentifiers[index]
            local value = type(candidate) == 'table' and candidate.value or nil
            local identifierType = type(candidate) == 'table' and candidate.type or nil
            local valid = type(value) == 'string'
                and not seen[value]
                and (
                    (identifierType == 'HWID' and #value == 68 and value:match('^fid:[0-9a-f]+$'))
                    or (identifierType == 'OTHER' and #value == 68 and value:match('^sid:[0-9a-f]+$'))
                    or (identifierType == 'OTHER' and #value == 69 and value:match('^sid2:[0-9a-f]+$'))
                )
            if not valid then
                return nil
            end
            seen[value] = true
            identifiers[#identifiers + 1] = { type = identifierType, value = value }
        end
        if #identifiers == 3 then
            table.sort(identifiers, function(a, b) return a.value < b.value end)
            state.extraIdentifiers = identifiers
            state.identifierSignature = identifiers[1].value .. '|' .. identifiers[2].value
                .. '|' .. identifiers[3].value
        end
    end
    return state
end
`;

const REFERENCE_INIT_KEY_BATCH = String.raw`    local heartbeatKeyBatchJson = ingress():wailsHeartbeatKeyBatch(src)
    local decodedKeys = decodeHeartbeatKeyBatchJson(heartbeatKeyBatchJson)
    if decodedKeys then
        -- Only reset the replay counter/batch when the batch actually changed (compared by its
        -- first key). wails:init legitimately fires more than once per connection for the SAME
        -- batch: playerJoining AND the client's own wails:requestInit both fire on every normal
        -- join, not just a resource restart (see wails:requestInit's own comment further below),
        -- and wailsHeartbeatKeyBatch returns the same batch both times unless the session was
        -- actually destroyed (rotateToken branch above). Resetting on every fire raced against the
        -- already-running heartbeat thread: a heartbeat accepted between the two same-batch
        -- wails:init sends got rejected as "replay" the moment the second reset landed after it,
        -- since the client also restarts its own counter at 0. The server-driven refill below is
        -- append-only and never resets this batch mid-session.
        local existing = heartbeatKeyBatches[src]
        if existing and existing.fingerprint ~= decodedKeys[1] then
            -- A key domain may never change underneath an already-issued session token. Carrying
            -- Ready/pulse/report state across that boundary creates a mixed cryptographic session;
            -- reconnect is the only atomic reset across Lua and the Node transport runtime.
            heartbeatContainment.isolate(src)
            local state = transportWatch[src]
            if state then state.banning = true end
            ingress():wailsTransportDestroySession(src)
            DropPlayer(src, '[WailsAC]\nClient protection session changed.\nPlease reconnect.')
            return
        end
        if not existing then
            heartbeatKeyBatches[src] = {
                keys = decodedKeys,
                startCounter = 0,
                fingerprint = decodedKeys[1],
                issuedAt = GetGameTimer(),
            }
            heartbeatCounters[src] = 0
            heartbeatLastCounterAt[src] = nil
        end
        -- heartbeatLastSeenAt is deliberately NOT seeded here. It must only ever be set by a real
        -- accepted heartbeat (see the event handler below) - seeding it at connect time was exactly
        -- the bug that caused false bans on join: sendClientInit fires long before a client on a
        -- content-heavy server has necessarily finished streaming in, and the periodic miss-check
        -- had no way to tell "hasn't sent one yet" apart from "stopped sending". The player instead
        -- stays isolated (transportWatch[src].spawnIsolation/heartbeatDeadline, see
        -- newTransportWatchState/markSpawnedIfMoved above) until their first real heartbeat lands.
    else
        heartbeatKeyBatches[src] = nil
        heartbeatCounters[src] = nil
        heartbeatLastCounterAt[src] = nil
        logDev('failed to obtain client heartbeat key batch for ' .. tostring(src))
        ingress():wailsTransportDestroySession(src)
        local state = transportWatch[src]
        if state then state.banning = true end
        DropPlayer(src, '[WailsAC] Heartbeat key initialization failed. Please reconnect shortly.')
        return
    end
`;

// ---- the shipped code ---------------------------------------------------------------------------
const shippedBypassBlock = between(
  "WailsSessionSecurityPrivate.bypassListSets = {",
  "function WailsSessionSecurityPrivate.resolveBoundPlayerTarget",
);
const shippedBypassed = between("    local function bypassed(src, detectionType, nowHint)", "    local function activeFor(");
// The TTL is a deliberate behaviour choice (owner-approved 2026-10-05: 1s -> 5s), not a shortcut, so
// the reference takes the shipped value instead of freezing it. The shortcuts must hold at any TTL.
const bypassTtlMatch = server.match(/local BYPASS_SCOPE_CACHE_TTL_MS = (\d+)/);
assert.ok(bypassTtlMatch, "bypassed() TTL constant must exist");
const bypassTtlMs = Number(bypassTtlMatch[1]);
assert.equal(bypassTtlMs, 5000, "bypass scope cache TTL is 5s (owner decision 2026-10-05)");
const validPlayer = between("    local function validPlayer(src)", "    local function bypassed(src, detectionType, nowHint)");
const timerHelpers = between(
  "function WailsSessionSecurityPrivate.timerDelta(later, earlier)",
  "function WailsSessionSecurityPrivate.timerReached(now, deadline)",
);
const shippedSanitize = between("local function sanitizeClientLiveState(data, src)", "local PLAYER_LIVE_STATE_DEVLOG = {");
const shippedInitKeyBatch = between("    local heartbeatKeyBatchJson = ingress():wailsHeartbeatKeyBatch(src)\n", "\n    TriggerClientEvent(\n        'wails:init',");
const keyBatchDecoders = between("local hexToBytesServer = (function()", "local function decodeTransportSessionIdentity");
const telekinesisHelpers = between("    function serverLaneState.recordExplosion(data)", "    function serverLaneState.scanVehicleTelekinesis(now)");
const shippedScan = between(
  "    function serverLaneState.scanVehicleTelekinesis(now)",
  "    CreateThread(function()\n        while true do\n            Wait(serverLaneState.telekinesisScanMs)",
);
const vehicleHasAnyOccupant = between("    local function vehicleHasAnyOccupant(vehicle)", "    function serverLaneState.scanRemoteVehicleControl(now)");
const strikeState = between(
  "    local function strikeState(storage, src, key, threshold, windowMs)",
  "        return true, state.count\n    end",
  true,
);
const telekinesisConstants = between("        telekinesisScanMs = 150,", "        telekinesisStruck = {},", true);
const nonExemptibleBlock = server.slice(server.indexOf("nonExemptibleDetections = {"));
const nonExemptibleTypes = [
  ...nonExemptibleBlock.slice(0, nonExemptibleBlock.indexOf("},")).matchAll(/(\w+) = true,/g),
].map((match) => match[1]);
assert.ok(nonExemptibleTypes.includes("AntiCheatTamper"));

// The Luraph attribute calls in the extracted functions need the same dev shim server.lua opens with.
const LPH_DEV_SHIM = "LPH_ATTRIBUTES = function() end VM = function() end PRESET = function() end NONE = false FAST = false ";

function run(label, source) {
  const L = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(L);
  try {
    const loaded = lauxlib.luaL_loadstring(L, to_luastring(LPH_DEV_SHIM + source));
    assert.equal(loaded, lua.LUA_OK, loaded === lua.LUA_OK ? "" : `${label} must compile: ${to_jsstring(lua.lua_tostring(L, -1))}`);
    const ran = lua.lua_pcall(L, 0, 1, 0);
    assert.equal(ran, lua.LUA_OK, ran === lua.LUA_OK ? "" : `${label}: ${to_jsstring(lua.lua_tostring(L, -1))}`);
    return to_jsstring(lua.lua_tostring(L, -1));
  } finally {
    lua.lua_close(L);
  }
}

/** A Lua long-bracket string literal of text, with a level no line in it can close. */
function luaLong(text) {
  let level = 1;
  while (text.includes(`]${"=".repeat(level)}]`)) level++;
  return `[${"=".repeat(level)}[\n${text}]${"=".repeat(level)}]`;
}

const RNG = `
local rngState = 20261004
local function rand(n)
    rngState = (rngState * 16807.0) % 2147483647.0
    return math.floor(rngState / 2147483647.0 * n) + 1
end
local function pick(list) return list[rand(#list)] end
local function chance(p) return rand(1000) <= p * 1000 end
`;

// ---- 1. hasGameplayBypass -----------------------------------------------------------------------
{
  const instance = (source) => `(function()
    local Wails = sharedWails
    local function GetPlayerName(src) return identifiersBySrc[src] and ('player' .. src) or nil end
    local function GetPlayerIdentifiers(src)
        log[#log + 1] = 'ids:' .. tostring(src)
        local list = identifiersBySrc[src] or {}
        local copy = {}
        for i = 1, #list do copy[i] = list[i] end
        return copy
    end
    local function trustedPcall(...) return pcall(...) end
    local WailsSessionSecurityPrivate = {
        isPlayerAceAllowed = function(src, object)
            log[#log + 1] = 'ace:' .. tostring(src) .. ':' .. tostring(object)
            return aceGrants[tostring(src) .. '|' .. tostring(object)] == true
        end,
        nonExemptibleDetections = { ${nonExemptibleTypes.map((type) => `${type} = true`).join(", ")} },
        connectionEpochs = sharedEpochs,
    }
    ${source}
    return function(newLog, ...) log = newLog return WailsSessionSecurityPrivate.hasGameplayBypass(...) end
end)()`;
  // withEpochs = false: no connection epoch exists, so the per-connection identifier cache cannot
  // engage and the shipped code must match the reference call for call, GetPlayerIdentifiers
  // included. withEpochs = true: every player has an epoch and a new identifier list always comes
  // with a new epoch (a reconnect), as on FXServer; answers and ACE calls must still match, and
  // GetPlayerIdentifiers may run at most once per (source, epoch) - except for a temporary
  // connection handle above 65535, which is never cached.
  const program = (withEpochs) => `${RNG}
local log
identifiersBySrc, aceGrants, sharedWails, sharedEpochs = {}, {}, { RuntimeSettings = {} }, {}
local withEpochs = ${withEpochs}
local nextEpoch = 0
local shipped = ${instance(shippedBypassBlock)}
local reference = ${instance(REFERENCE_HAS_GAMEPLAY_BYPASS)}

local identifierPool = {}
for i = 1, 14 do identifierPool[i] = ('license:%040x'):format(i * 7919) end
identifierPool[#identifierPool + 1] = 'discord:123456789012345678'
identifierPool[#identifierPool + 1] = 'steam:11000010aBcDeF0'
local function cased(value)
    if chance(0.5) then return value:upper() end
    if chance(0.3) then return value:lower() end
    return value
end
local detectionNames = { 'NoClip', 'AimBot', 'Teleport', 'SpeedHack', 'AntiCheatTamper', 'AntiVanity', 'Manuell', 'AntiKill', 'SuspiciousDropReason' }
local aceNames = { 'staff.ace', '', 'group.admin', 'wails.staff' }

local function randomList(pool, maxCount, mapper, allowJunk)
    local list = {}
    for i = 1, rand(maxCount + 1) - 1 do
        list[#list + 1] = mapper and mapper(pick(pool)) or pick(pool)
    end
    if allowJunk and chance(0.1) then list[#list + 1] = 42 end
    return list
end
local function randomGroup()
    if chance(0.05) then return 'not a table' end
    return {
        name = 'g' .. rand(100),
        enabled = chance(0.8),
        allDetections = chance(0.3),
        identifiers = randomList(identifierPool, 6, cased, true),
        aceObjects = chance(0.3) and randomList(aceNames, 2) or {},
        detections = randomList(detectionNames, 4, nil, true),
    }
end
local function randomGroups()
    if chance(0.1) then return nil end
    local groups = {}
    for i = 1, rand(5) - 1 do groups[i] = randomGroup() end
    return groups
end
local srcs = { 1, 2, 3, 4, 5, 6, 70000 }
local function randomPlayers()
    identifiersBySrc = {}
    for _, src in ipairs(srcs) do
        if chance(0.85) then identifiersBySrc[src] = randomList(identifierPool, 4, cased, true) end
        if withEpochs then
            nextEpoch = nextEpoch + 1
            sharedEpochs[src] = identifiersBySrc[src] and nextEpoch or nil
        end
    end
    aceGrants = {}
    for src = 1, 6 do
        for _, ace in ipairs(aceNames) do
            if chance(0.15) then aceGrants[src .. '|' .. ace] = true end
        end
    end
end

local function withoutIds(list)
    local out = {}
    for _, entry in ipairs(list) do
        if entry:sub(1, 4) ~= 'ids:' then out[#out + 1] = entry end
    end
    return table.concat(out, ',')
end
local idReads, idReadsByEpoch, tempReads, tempAsks = 0, {}, 0, 0
local calls, trues = 0, 0
for round = 1, 400 do
    if round % 25 == 1 then randomPlayers() end
    sharedWails.RuntimeSettings.BypassGroups = randomGroups()
    for step = 1, 40 do
        local groups = sharedWails.RuntimeSettings.BypassGroups
        if groups and #groups > 0 and chance(0.15) then
            -- In-place flips, as an operator's live policy edit never does but the existing tests do.
            local group = groups[rand(#groups)]
            if type(group) == 'table' then
                if chance(0.5) then group.enabled = not group.enabled else group.allDetections = not group.allDetections end
                -- Replacing a list (never editing one in place) is what a new policy snapshot does.
                if chance(0.2) then group.identifiers = randomList(identifierPool, 6, cased, true) end
                if chance(0.2) then group.detections = randomList(detectionNames, 4, nil, true) end
            end
        end
        local src = pick({ 1, 2, 3, 4, 5, 6, 7, '2', 0, -3, 'x', 70000 })
        local detectionType = pick({ 'NoClip', 'AimBot', 'Teleport', 'SpeedHack', 'AntiCheatTamper', 'Manuell', 'AntiKill', 'Unknown', '', false })
        if detectionType == false then detectionType = nil end
        local logA, logB = {}, {}
        local a = shipped(logA, src, detectionType)
        local b = reference(logB, src, detectionType)
        calls = calls + 1
        if a then trues = trues + 1 end
        if a ~= b then error(('hasGameplayBypass differs at round %d step %d: shipped=%s reference=%s'):format(round, step, tostring(a), tostring(b))) end
        if not withEpochs then
            if table.concat(logA, ',') ~= table.concat(logB, ',') then
                error(('call sequence differs at round %d: %s / %s'):format(round, table.concat(logA, ','), table.concat(logB, ',')))
            end
        else
            if withoutIds(logA) ~= withoutIds(logB) then
                error(('ACE call sequence differs at round %d: %s / %s'):format(round, table.concat(logA, ','), table.concat(logB, ',')))
            end
            local readsHere = 0
            for _, entry in ipairs(logA) do
                if entry:sub(1, 4) == 'ids:' then readsHere = readsHere + 1 end
            end
            if readsHere > 1 then error('more than one identifier read in one call') end
            local numeric = tonumber(src)
            if numeric == 70000 and identifiersBySrc[70000] then
                local referenceReads = 0
                for _, entry in ipairs(logB) do
                    if entry:sub(1, 4) == 'ids:' then referenceReads = referenceReads + 1 end
                end
                if readsHere ~= referenceReads then error('a temporary connection handle must never be cached') end
                tempAsks = tempAsks + referenceReads
                tempReads = tempReads + readsHere
            elseif readsHere > 0 then
                local key = tostring(numeric) .. '@' .. tostring(sharedEpochs[numeric])
                if idReadsByEpoch[key] then error('identifiers read twice for one connection: ' .. key) end
                idReadsByEpoch[key] = true
                idReads = idReads + 1
            end
        end
    end
end
assert(trues > 500 and trues < calls - 500, 'the vectors must exercise both answers: ' .. trues .. '/' .. calls)
if withEpochs then
    assert(idReads > 20, 'the epoch vector must build identifier sets: ' .. idReads)
    assert(tempAsks > 20, 'the epoch vector must exercise a temporary handle: ' .. tempAsks)
end
return calls .. ':' .. trues .. ':' .. idReads
`;
  const result = run("hasGameplayBypass differential", program(false));
  console.log(`hasGameplayBypass: shipped == reference over ${result.split(":")[0]} calls (${result.split(":")[1]} exempt)`);
  const epochResult = run("hasGameplayBypass per-connection identifier cache", program(true));
  const [epochCalls, epochTrues, epochReads] = epochResult.split(":");
  console.log(`hasGameplayBypass with epochs: same answers over ${epochCalls} calls (${epochTrues} exempt), ${epochReads} identifier reads, one per connection`);
}

// ---- 2. bypassed() cache ------------------------------------------------------------------------
{
  const instance = (source) => `(function()
    local bypassScopeCache = {}
    local BYPASS_SCOPE_CACHE_TTL_MS = ${bypassTtlMs}
    local WailsSessionSecurityPrivate = setmetatable({
        hasGameplayBypass = function(src, detectionType)
            log[#log + 1] = tostring(src) .. ':' .. tostring(detectionType)
            return truth[tostring(src) .. ':' .. tostring(detectionType)] == true
        end,
    }, { __index = sharedP })
    ${validPlayer}
    ${source}
    local function dump()
        local keys = {}
        for src in pairs(bypassScopeCache) do keys[#keys + 1] = src end
        table.sort(keys)
        local out = {}
        for _, src in ipairs(keys) do
            local entry = bypassScopeCache[src]
            local scopes = {}
            for scope, value in pairs(entry.scopes) do scopes[#scopes + 1] = scope .. '=' .. tostring(value) end
            table.sort(scopes)
            out[#out + 1] = ('%s{%s,%s,%s,%s}'):format(tostring(src), tostring(entry.revision),
                tostring(entry.connectionEpoch), tostring(entry.checkedAt), table.concat(scopes, ';'))
        end
        return table.concat(out, ' ')
    end
    return function(newLog, ...) log = newLog return bypassed(...) end, dump
end)()`;
  const program = `${RNG}
local log
clock, players, truth = 4294960000.0, {}, {}
function GetGameTimer() return clock end
function GetPlayerName(src) return players[src] and 'p' or nil end
sharedP = { timerModulus = 4294967296, timerHalfRange = 2147483648, gameplayBypassPolicyGeneration = 1, connectionEpochs = {}, bypassGroupsUseAce = function() return true end }
do
    local WailsSessionSecurityPrivate = sharedP
    ${timerHelpers}
end
local shipped, shippedDump = ${instance(shippedBypassed)}
local reference, referenceDump = ${instance(REFERENCE_BYPASSED)}

local scopes = { 'NoClip', 'AimBot', 'Teleport', 'SpeedHack', 'AntiKill', 'SuspiciousDropReason', '', false }
local calls = 0
for src = 1, 5 do players[src] = true sharedP.connectionEpochs[src] = src end
for step = 1, 15000 do
    local r = rand(100)
    if r <= 40 then
        -- same tick: nothing moves
    elseif r <= 75 then clock = clock + 250
    elseif r <= 85 then clock = clock + pick({ 1, 999, 1000, 1001, 750, 4999, 5000, 5001 })
    elseif r <= 90 then clock = clock + pick({ 5000, 100000, -40, -2000 })
    elseif r <= 93 then sharedP.gameplayBypassPolicyGeneration = sharedP.gameplayBypassPolicyGeneration + 1
    elseif r <= 96 then
        local src = rand(6)
        players[src] = not players[src] or nil
        if players[src] then sharedP.connectionEpochs[src] = (sharedP.connectionEpochs[src] or 0) + 10 end
    else
        truth[rand(6) .. ':' .. pick({ 'NoClip', 'AimBot', 'Teleport', 'SpeedHack', 'AntiKill', 'SuspiciousDropReason' })] = chance(0.5)
    end
    if clock >= 4294967296 then clock = clock - 4294967296 end
    if clock < 0 then clock = clock + 4294967296 end
    local src = pick({ 1, 2, 3, 4, 5, 6, '3', 0, -1, 'x' })
    local scope = pick(scopes)
    if scope == false then scope = nil end
    local hint = pick({ nil, clock, clock, 'bad', clock - 1 })
    local logA, logB = {}, {}
    local a = shipped(logA, src, scope, hint)
    local b = reference(logB, src, scope, hint)
    calls = calls + 1
    if a ~= b then error(('bypassed differs at step %d: %s vs %s'):format(step, tostring(a), tostring(b))) end
    if table.concat(logA, ',') ~= table.concat(logB, ',') then
        error(('hasGameplayBypass calls differ at step %d: %s / %s'):format(step, table.concat(logA, ','), table.concat(logB, ',')))
    end
    local stateA, stateB = shippedDump(), referenceDump()
    if stateA ~= stateB then error(('cache differs at step %d:\\n%s\\n%s'):format(step, stateA, stateB)) end
end
return tostring(calls)
`;
  const calls = run("bypassed differential", program);
  console.log(`bypassed(): shipped == reference over ${calls} calls (answers, helper calls, cache state)`);
}

// ---- 2b. activeFor() answers a fresh cache hit itself -------------------------------------------
// activeFor asked bypassed() every time, a second PRESET(FAST) call per scope and player on every
// 250ms tick, and every call from an event handler (which passes no time) read the timer inside it as
// well. A hit on an entry that is current for this very `now` (the caller's, or one timer read in
// activeFor) now returns from activeFor with the same stored answer. Everything else still goes
// through bypassed(), so the cache is only ever written there. Compared with the frozen pair (old
// activeFor over the frozen bypassed()), strictly: nil and false are different answers, and the cache
// must be the same afterwards.
const REFERENCE_ACTIVE_FOR = String.raw`    local function activeFor(src, detectionType, nowHint)
        return WailsSessionSecurityPrivate.authConfigurationReady
            and detectionConfig[detectionType] == true
            and not bypassed(src, detectionType, nowHint)
    end
`;
const shippedActiveFor = between("    local function activeFor(src, detectionType, nowHint)", "    local function policyNumber(name)");
{
  const harness = (shippedActiveSource, aceFree = false, shippedBypassedSource = shippedBypassed) => `${RNG}
local log
local aceFree = ${aceFree}
clock, players, truth = 4294960000.0, {}, {}
detectionConfig = {}
function GetGameTimer() return clock end
function GetPlayerName(src) return players[src] and 'p' or nil end
sharedP = { timerModulus = 4294967296, timerHalfRange = 2147483648, gameplayBypassPolicyGeneration = 1, connectionEpochs = {}, holder = {}, bypassGroupsUseAce = function() return not aceFree end }
do
    local WailsSessionSecurityPrivate = sharedP
    ${timerHelpers}
end
local function instance(bypassedSource, activeSource)
    return (function()
        local bypassScopeCache = {}
        local BYPASS_SCOPE_CACHE_TTL_MS = ${bypassTtlMs}
        local WailsSessionSecurityPrivate = setmetatable({
            hasGameplayBypass = function(src, detectionType)
                log[#log + 1] = tostring(src) .. ':' .. tostring(detectionType)
                if aceFree then
                    -- without ACE objects the answer is a function of policy, player and connection only
                    return (src * 7 + #tostring(detectionType) + (sharedP.connectionEpochs[src] or 0)
                        + sharedP.gameplayBypassPolicyGeneration + (sharedP.holder[src] or 0)) % 3 == 0
                end
                return truth[tostring(src) .. ':' .. tostring(detectionType)] == true
            end,
        }, { __index = sharedP })
        local detectionConfig = detectionConfig
        ${validPlayer}
        local load = load
        local chunk = bypassedSource .. '\\n' .. activeSource .. '\\nreturn bypassed, activeFor'
        local bypassed, activeFor = load(
            'local bypassScopeCache, BYPASS_SCOPE_CACHE_TTL_MS, WailsSessionSecurityPrivate, detectionConfig, validPlayer, GetPlayerName, GetGameTimer, LPH_ATTRIBUTES, PRESET, FAST = ...\\n' .. chunk
        )(bypassScopeCache, BYPASS_SCOPE_CACHE_TTL_MS, WailsSessionSecurityPrivate, detectionConfig, validPlayer, GetPlayerName, GetGameTimer, LPH_ATTRIBUTES, PRESET, FAST)
        local function dump()
            local keys = {}
            for src in pairs(bypassScopeCache) do keys[#keys + 1] = src end
            table.sort(keys)
            local out = {}
            for _, src in ipairs(keys) do
                local entry = bypassScopeCache[src]
                local scopes = {}
                for scope, value in pairs(entry.scopes) do scopes[#scopes + 1] = scope .. '=' .. tostring(value) end
                table.sort(scopes)
                out[#out + 1] = ('%s{%s,%s,%s,%s}'):format(tostring(src), tostring(entry.revision),
                    tostring(entry.connectionEpoch), tostring(entry.checkedAt), table.concat(scopes, ';'))
            end
            return table.concat(out, ' ')
        end
        local function drop(src) bypassScopeCache[src] = nil end
        return function(newLog, ...) log = newLog return activeFor(...) end, dump, drop
    end)()
end
local reference, referenceDump, referenceDrop = instance(${luaLong(REFERENCE_BYPASSED)}, ${luaLong(REFERENCE_ACTIVE_FOR)})
local shipped, shippedDump, shippedDrop = instance(${luaLong(shippedBypassedSource)}, ${luaLong(shippedActiveSource)})

local scopes = { 'NoClip', 'AimBot', 'Teleport', 'SpeedHack', 'AntiKill', 'SuspiciousDropReason', '', false }
local calls, hits, shippedAsks, referenceAsks = 0, 0, 0, 0
local lastCall = nil
-- A connection epoch is never handed out twice, as on the server.
local epochCounter = 100
local function newEpoch() epochCounter = epochCounter + 10 return epochCounter end
for src = 1, 5 do players[src] = true sharedP.connectionEpochs[src] = src end
sharedP.authConfigurationReady = true
for _, name in ipairs({ 'NoClip', 'AimBot', 'Teleport', 'SpeedHack', 'AntiKill', 'SuspiciousDropReason' }) do detectionConfig[name] = true end
local function compare(step, src, scope, hint)
    local logA, logB = {}, {}
    local a = shipped(logA, src, scope, hint)
    local b = reference(logB, src, scope, hint)
    calls = calls + 1
    if #logA == 0 and a ~= nil then hits = hits + 1 end
    shippedAsks, referenceAsks = shippedAsks + #logA, referenceAsks + #logB
    if a ~= b then error(('activeFor differs at step %d: %s vs %s'):format(step, tostring(a), tostring(b))) end
    -- A policy without ACE objects may keep an entry past its age limit, so only the answers have to
    -- match there; with ACE objects the helper calls and the cache must match too.
    if aceFree then return end
    if table.concat(logA, ',') ~= table.concat(logB, ',') then
        error(('hasGameplayBypass calls differ at step %d: %s / %s'):format(step, table.concat(logA, ','), table.concat(logB, ',')))
    end
    local stateA, stateB = shippedDump(), referenceDump()
    if stateA ~= stateB then error(('cache differs at step %d:\\n%s\\n%s'):format(step, stateA, stateB)) end
end
for step = 1, 20000 do
    local r = rand(100)
    -- Without ACE objects only the age limit separates the two, so let it expire more often than
    -- the policy or a connection changes.
    if aceFree and r > 90 and chance(0.85) then r = 90 end
    if aceFree and chance(0.02) then
        -- a connecting handle nobody tracks (no epoch) goes to another player
        sharedP.holder[6] = (sharedP.holder[6] or 0) + 1
        sharedP.connectionEpochs[6] = nil
        players[6] = true
    end
    if r <= 45 then
        -- same tick: nothing moves, the answers come from the cache
    elseif r <= 75 then clock = clock + 250
    elseif r <= 85 then clock = clock + pick({ 1, 999, 1000, 1001, 750, 4999, 5000, 5001 })
    elseif r <= 90 then clock = clock + pick({ 5000, 100000, -40, -2000 })
    elseif r <= 92 then
        -- fill an entry for this very tick, change what it was built under, then ask again
        local src, scope = rand(5), pick({ 'NoClip', 'AimBot', 'Teleport', 'SpeedHack', 'AntiKill', 'SuspiciousDropReason' })
        compare(step, src, scope, clock)
        if r == 91 then
            sharedP.gameplayBypassPolicyGeneration = sharedP.gameplayBypassPolicyGeneration + 1
        else
            sharedP.connectionEpochs[src] = newEpoch()
        end
        compare(step, src, scope, clock)
    elseif r <= 94 then
        local src = rand(6)
        players[src] = not players[src] or nil
        if players[src] then
            sharedP.connectionEpochs[src] = newEpoch()
        else
            -- playerDropped clears the answers of the slot before anyone can ask again
            shippedDrop(src)
            referenceDrop(src)
        end
    elseif r <= 96 then
        local ready = pick({ true, true, true, false, 'unset' })
        if ready == 'unset' then ready = nil end
        sharedP.authConfigurationReady = ready
    elseif r <= 98 then
        local value = pick({ true, true, false, 'unset', 1 })
        if value == 'unset' then value = nil end
        detectionConfig[pick({ 'NoClip', 'AimBot', 'Teleport', 'SpeedHack', 'AntiKill', 'SuspiciousDropReason', '' })] = value
    elseif aceFree then
        -- the only way an answer changes without ACE objects: a new policy
        sharedP.gameplayBypassPolicyGeneration = sharedP.gameplayBypassPolicyGeneration + 1
    else
        truth[rand(6) .. ':' .. pick({ 'NoClip', 'AimBot', 'Teleport', 'SpeedHack', 'AntiKill', 'SuspiciousDropReason' })] = chance(0.5)
    end
    if clock >= 4294967296 then clock = clock - 4294967296 end
    if clock < 0 then clock = clock + 4294967296 end
    local src = pick({ 1, 2, 3, 4, 5, 6, 1, 2, 3, '3', 0, -1, 'x', 2.0 })
    local scope = pick(scopes)
    if scope == false then scope = nil end
    local hint = pick({ clock, clock, clock, clock, nil, 'bad', clock - 1 })
    if lastCall and chance(0.4) then
        -- ask the same question again right after whatever just changed (the same tick)
        src, scope, hint = lastCall.src, lastCall.scope, lastCall.hint
        if type(hint) == 'number' and chance(0.7) then hint = clock end
    end
    lastCall = { src = src, scope = scope, hint = hint }
    compare(step, src, scope, hint)
end
return calls .. ':' .. hits .. ':' .. shippedAsks .. ':' .. referenceAsks
`;
  const result = run("activeFor differential", harness(shippedActiveFor));
  const [activeCalls, activeHits] = result.split(":").map(Number);
  assert.ok(activeHits > 2000, `the vectors must reach the cache-hit path (${activeHits})`);
  // ACE objects in the policy: the age limit stays, so the helper calls and the cache match to the letter.
  const [, , aceShippedAsks, aceReferenceAsks] = result.split(":").map(Number);
  assert.equal(aceShippedAsks, aceReferenceAsks, "with ACE objects every entry is rebuilt at the age limit, as before");
  const acePolicyMutation = shippedBypassed.replace(
    "\n                and not WailsSessionSecurityPrivate.bypassGroupsUseAce()", "");
  assert.notEqual(acePolicyMutation, shippedBypassed, "mutation anchor missing: renews although ACE objects are used");
  assert.throws(() => run("bypassed mutation renews with ACE", harness(shippedActiveFor, false, acePolicyMutation)),
    /differ/, "mutation not caught: renews although ACE objects are used");
  // No ACE objects: an entry past its age limit is kept (same revision, same connection) and renewed
  // instead of rebuilt. The answers are the same, there are far fewer helper calls.
  const aceFreeResult = run("activeFor ACE-free policy", harness(shippedActiveFor, true)).split(":").map(Number);
  const [, , freeShippedAsks, freeReferenceAsks] = aceFreeResult;
  assert.ok(freeShippedAsks * 2 < freeReferenceAsks, `no ACE objects, no rebuilds (${freeShippedAsks} of ${freeReferenceAsks} asks)`);
  const aceFreeMutations = [
    // Epoch 0 is a connection nobody tracks yet (a connecting temporary handle); another player can get
    // the same handle, so such an entry still ends at the age limit.
    ["renews a connection without an epoch", (s) => s.replace("\n                and connectionEpoch ~= 0", "")],
    ["renews across connections", (s) => s.replace("                and cached.connectionEpoch == connectionEpoch\n                and connectionEpoch ~= 0\n", "                and connectionEpoch ~= 0\n")],
    ["renews across policies", (s) => s.replace("            if cached ~= nil\n                and cached.revision == revision\n                and cached.connectionEpoch == connectionEpoch\n                and connectionEpoch ~= 0\n", "            if cached ~= nil\n                and cached.connectionEpoch == connectionEpoch\n                and connectionEpoch ~= 0\n")],
  ];
  for (const [name, mutate] of aceFreeMutations) {
    const mutated = mutate(shippedBypassed);
    assert.notEqual(mutated, shippedBypassed, `mutation anchor missing: ${name}`);
    assert.throws(() => run(`bypassed mutation ${name}`, harness(shippedActiveFor, true, mutated)), /differ/, `mutation not caught: ${name}`);
  }
  // The question itself: does the policy list an ACE object anywhere? Memoised per group list.
  const shippedUseAce = between("function WailsSessionSecurityPrivate.bypassGroupsUseAce()", "function WailsSessionSecurityPrivate.hasGameplayBypass(");
  const aceProgram = (source) => `
local WailsSessionSecurityPrivate = { bypassAceMemo = setmetatable({}, { __mode = 'k' }) }
Wails = {}
${source}
local P = WailsSessionSecurityPrivate
local scans = 0
local function counted(items)
    return setmetatable({}, { __len = function() scans = scans + 1 return #items end, __index = items })
end
local function check(name, expected)
    local got = P.bypassGroupsUseAce()
    if got ~= expected then error(('bypassGroupsUseAce differs for %s: %s'):format(name, tostring(got))) end
end
Wails.RuntimeSettings = nil check('no settings', false)
Wails.RuntimeSettings = {} check('no groups key', false)
Wails.RuntimeSettings = { BypassGroups = 'x' } check('groups not a table', false)
Wails.RuntimeSettings = { BypassGroups = {} } check('no groups', false)
Wails.RuntimeSettings = { BypassGroups = { { enabled = true, identifiers = { 'a' }, aceObjects = {} } } } check('empty ACE list', false)
Wails.RuntimeSettings = { BypassGroups = { { enabled = true, identifiers = { 'a' } }, 'junk', { aceObjects = 7 } } } check('malformed entries', false)
Wails.RuntimeSettings = { BypassGroups = { { enabled = true, aceObjects = { 'staff' } } } } check('one ACE object', true)
Wails.RuntimeSettings = { BypassGroups = { { enabled = true, aceObjects = {} }, { enabled = false, aceObjects = { 'staff' } } } } check('a disabled group still counts', true)
Wails.RuntimeSettings = { BypassGroups = { { enabled = true }, { enabled = true }, { aceObjects = { 'late' } } } } check('the last group', true)
-- the same list is scanned once; a new snapshot brings a new list and is scanned again
local list = { { enabled = true, aceObjects = counted({ 'staff' }) } }
Wails.RuntimeSettings = { BypassGroups = list }
check('memo first', true) check('memo second', true) check('memo third', true)
if scans ~= 1 then error('the same group list was scanned ' .. scans .. ' times, want 1') end
Wails.RuntimeSettings = { BypassGroups = { { enabled = true, aceObjects = counted({}) } } }
check('new list without ACE', false) check('new list without ACE again', false)
if scans ~= 2 then error('a new group list must be scanned once more, scans=' .. scans) end
return 'ok'
`;
  assert.equal(run("bypassGroupsUseAce", aceProgram(shippedUseAce)), "ok");
  const aceMutations = [
    ["an empty list counts", (s) => s.replace("#group.aceObjects > 0", "true")],
    ["only the first group counts", (s) => s.replace("            uses = true\n            break\n        end\n    end", "            uses = true\n            break\n        end\n        break\n    end")],
    ["nothing is memoised", (s) => s.replace("    memo[groups] = uses\n", "")],
    ["a non-table is ACE", (s) => s.replace("if type(groups) ~= 'table' then return false end", "if type(groups) ~= 'table' then return true end")],
  ];
  for (const [name, mutate] of aceMutations) {
    const mutated = mutate(shippedUseAce);
    assert.notEqual(mutated, shippedUseAce, `mutation anchor missing: ${name}`);
    assert.throws(() => run(`bypassGroupsUseAce mutation ${name}`, aceProgram(mutated)), /differs|scanned|scan/, `mutation not caught: ${name}`);
  }
  const activeMutations = [
    ["hit ignores freshness", (s) => s.replace("if cached.freshAt == nowHint\n                and cached.revision", "if cached.revision")],
    ["a missing hint is taken as the cached time", (s) => s.replace("if nowHint == nil then nowHint = GetGameTimer() end", "if nowHint == nil then nowHint = cached.freshAt end")],
    ["hit ignores the revision", (s) => s.replace("\n                and cached.revision == P.gameplayBypassPolicyGeneration", "")],
    ["hit ignores the connection epoch", (s) => s.replace("\n                and cached.connectionEpoch == (P.connectionEpochs[src] or 0)", "")],
    ["hit returns the raw answer", (s) => s.replace("return not answer end", "return answer end")],
    ["hit ignores the switch", (s) => s.replace("if detectionConfig[detectionType] ~= true then return false end", "")],
    ["hit forgets the readiness", (s) => s.replace("if not ready then return ready end", "")],
    ["readiness folded to false", (s) => s.replace("if not ready then return ready end", "if not ready then return false end")],
  ];
  for (const [name, mutate] of activeMutations) {
    const mutated = mutate(shippedActiveFor);
    assert.notEqual(mutated, shippedActiveFor, `mutation anchor missing: ${name}`);
    assert.throws(() => run(`activeFor mutation ${name}`, harness(mutated)), /differ/, `mutation not caught: ${name}`);
  }
  console.log(`activeFor(): shipped == reference over ${activeCalls} calls (${activeHits} answered without bypassed()), ${activeMutations.length} mutations caught; without ACE objects ${freeShippedAsks} helper calls instead of ${freeReferenceAsks}, ${aceFreeMutations.length + 1 + aceMutations.length} more mutations caught`);
}

// ---- 3. vehicle telekinesis scan ----------------------------------------------------------------
{
  const instance = (scanSource) => `(function()
    local log, bans, logs, incidents, restores = {}, {}, {}, {}, {}
    local foreignEntityEventStrikes = {}
    local function enabled(name) return sharedEnabled[name] == true end
    local function activeFor(src, name) return enabled(name) and not bypass[src] end
    local function ban(src, detection, reason) bans[#bans + 1] = src .. '|' .. detection .. '|' .. reason end
    local function logPlayerDev(src, message) logs[#logs + 1] = src .. '|' .. message end
    local function GetGameTimer() return clock end
    local function pcallLogged(name, fn)
        return function(...)
            local args = { ... }
            for i = 1, #args do args[i] = tostring(args[i]) end
            log[#log + 1] = name .. '(' .. table.concat(args, ',') .. ')'
            return fn(...)
        end
    end
    local GetAllVehicles = pcallLogged('GetAllVehicles', world.GetAllVehicles)
    local GetEntityCoords = pcallLogged('GetEntityCoords', world.GetEntityCoords)
    local GetEntitySpeed = pcallLogged('GetEntitySpeed', world.GetEntitySpeed)
    local NetworkGetEntityOwner = pcallLogged('NetworkGetEntityOwner', world.NetworkGetEntityOwner)
    local GetEntityRotation = pcallLogged('GetEntityRotation', world.GetEntityRotation)
    local GetEntityAttachedTo = pcallLogged('GetEntityAttachedTo', world.GetEntityAttachedTo)
    local GetVehicleType = pcallLogged('GetVehicleType', world.GetVehicleType)
    local GetPedInVehicleSeat = pcallLogged('GetPedInVehicleSeat', world.GetPedInVehicleSeat)
    local GetPlayerPed = world.GetPlayerPed
    local WailsSessionSecurityPrivate = {
        timerModulus = 4294967296, timerHalfRange = 2147483648,
        hasActionGrant = function(src, action) return grants[src] == true end,
        hasClientReportActionWindow = function(src) return windows[src] == true end,
        recordCheatIncident = function(src, pos) incidents[#incidents + 1] = src .. '@' .. world.fmt(pos) end,
    }
    ${timerHelpers}
    ${strikeState}
    ${vehicleHasAnyOccupant}
    local serverLaneState = {
${telekinesisConstants}
        recentExplosions = {},
        recentExplosionNext = 1,
    }
    ${telekinesisHelpers}
    function serverLaneState.restoreVehicle(vehicle, target, rotation)
        restores[#restores + 1] = tostring(vehicle) .. '>' .. (target and world.fmt(target) or 'nil') .. '/' .. (rotation and world.fmt(rotation) or 'nil')
    end
${scanSource}
    local function dumpSample(sample)
        local keys = {}
        -- rest and anchorFar are caches the shipped scan keeps on a sample; they are checked against
        -- what they cache in dump() below, so the state comparison leaves them out
        for key in pairs(sample) do
            if key ~= 'rest' and key ~= 'anchorFar' then keys[#keys + 1] = key end
        end
        table.sort(keys)
        local out = {}
        for _, key in ipairs(keys) do
            local value = sample[key]
            if type(value) == 'table' and getmetatable(value) == world.V then value = world.fmt(value)
            elseif type(value) == 'table' then value = '{' .. dumpSample(value) .. '}' end
            out[#out + 1] = key .. '=' .. tostring(value)
        end
        return table.concat(out, ',')
    end
    local function dump()
        local handles = {}
        for handle in pairs(serverLaneState.telekinesisLast) do handles[#handles + 1] = handle end
        table.sort(handles)
        local out = {}
        for _, handle in ipairs(handles) do
            local sample = serverLaneState.telekinesisLast[handle]
            -- a cached flag must always equal the value it stands for
            if sample.rest ~= nil and sample.rest ~= (sample.anchor ~= nil and sample.dragStreak == 0 and sample.kind == nil) then
                error('rest flag is stale on vehicle ' .. handle)
            end
            if sample.anchorFar ~= nil and sample.anchorFar ~= (#(sample.pos - sample.anchor.pos) > 0.5) then
                error('anchor distance is stale on vehicle ' .. handle)
            end
            out[#out + 1] = handle .. ':' .. dumpSample(sample)
        end
        local struck = {}
        for handle, untilAt in pairs(serverLaneState.telekinesisStruck) do struck[#struck + 1] = handle .. '<' .. untilAt end
        table.sort(struck)
        return table.concat(out, '\\n') .. '\\nstruck ' .. table.concat(struck, ' ')
            .. '\\ncalls ' .. table.concat(log, ' ') .. '\\nbans ' .. table.concat(bans, ' ')
            .. '\\nlogs ' .. table.concat(logs, ' ') .. '\\nincidents ' .. table.concat(incidents, ' ')
            .. '\\nrestores ' .. table.concat(restores, ' ')
    end
    return function(now)
        log = {}
        serverLaneState.scanVehicleTelekinesis(now)
        return dump()
    end, serverLaneState
end)()`;
  const telekinesisPrefix = (shippedSource) => `${RNG}
clock, sharedEnabled, bypass, grants, windows = 1000000.0, { AntiVehicleTelekinesis = true }, {}, {}, {}
world = { V = {} }
local V = world.V
local function vec(x, y, z) return setmetatable({ x = x, y = y, z = z }, V) end
V.__sub = function(a, b) return vec(a.x - b.x, a.y - b.y, a.z - b.z) end
V.__len = function(a) return math.sqrt(a.x * a.x + a.y * a.y + a.z * a.z) end
function vector3(x, y, z) return vec(x, y, z) end
function world.fmt(v) return ('%.4f,%.4f,%.4f'):format(v.x, v.y, v.z) end
local vehicles = {}
local function newVehicle(handle)
    vehicles[handle] = {
        pos = vec(rand(60) * 1.0, rand(60) * 1.0, 30.0), speed = 0.0, owner = rand(6) - 1, attached = 0,
        vtype = chance(0.05) and 'train' or 'automobile', driver = 0, mode = 'parked',
        sticky = chance(0.6),
    }
end
for handle = 1, 40 do newVehicle(handle * 4) end
function world.GetAllVehicles()
    local list = {}
    for handle in pairs(vehicles) do list[#list + 1] = handle end
    table.sort(list)
    return list
end
function world.GetEntityCoords(v)
    local e = vehicles[v]
    if not e or e.coordsFail then error('no entity') end
    return vec(e.pos.x, e.pos.y, e.pos.z)
end
function world.GetEntitySpeed(v)
    local e = vehicles[v]
    if not e then error('no entity') end
    if e.nanSpeed then return 0 / 0 end
    return e.speed
end
function world.NetworkGetEntityOwner(v) return vehicles[v] and vehicles[v].owner or -1 end
function world.GetEntityRotation(v) return vec(0.0, 0.0, (v * 7) % 360 * 1.0) end
function world.GetEntityAttachedTo(v) return vehicles[v] and vehicles[v].attached or 0 end
function world.GetVehicleType(v) return vehicles[v] and vehicles[v].vtype or 'automobile' end
function world.GetPedInVehicleSeat(v, seat) return seat == -1 and vehicles[v] and vehicles[v].driver or 0 end
function world.GetPlayerPed(src) return src > 0 and src < 6 and src * 100 or 0 end

local shipped, shippedLane = ${instance(shippedSource)}
local reference, referenceLane = ${instance(REFERENCE_TELEKINESIS_SCAN)}
`;
  const telekinesisProgram = (shippedSource) => telekinesisPrefix(shippedSource) + `
local launches, drags = 0, 0
local restKept, farKept = 0, 0
for scan = 1, 2500 do
    clock = clock + pick({ 150, 150, 150, 150, 16, 140, 160, 300, 1200, 0, 5, 2 })
    for handle, e in pairs(vehicles) do
        e.coordsFail, e.nanSpeed = chance(0.01), chance(0.01)
        local r = rand(1000)
        -- Most parked cars stay parked for a long time: only a car that has been still for the anchor
        -- time takes the in-place paths, and the random walk below almost never leaves one alone that long.
        if e.sticky and (e.mode == 'parked' or e.mode == 'creep') and rand(100) <= 96 then r = 999 end
        if r <= 15 then e.mode = 'drive'
        elseif r <= 30 then e.mode = 'drag'
        elseif r <= 35 then e.mode = 'launch'
        elseif r <= 55 then e.mode = 'parked'
        elseif r <= 75 then e.mode = 'jitter'
        elseif r <= 100 then e.mode = 'pinned'
        elseif r <= 125 then e.mode = 'creep'
        elseif r <= 135 then e.mode = 'bump' end
        if e.mode == 'bump' then
            -- Thrown for one scan, then lying still where it landed: the next scan finds the same
            -- position and a speed under the still limit, but the sample behind it carries a verdict.
            e.speed = 40.0
            e.pos = vec(e.pos.x, e.pos.y, e.pos.z + 6.0)
            e.owner = 0   -- nobody to strike: the sample keeps its verdict kind and no strike blocks the refresh
            e.mode = 'parked'
        elseif e.mode == 'creep' then
            -- Parked, but the position moves by less than the reuse (0.05) and still (0.2) limits, at the
            -- scan gaps (16 ms .. 1200 ms) where such a step is, or is not, a drag rate.
            e.speed = chance(0.9) and 0.0 or 0.3
            if chance(0.5) then e.pos = vec(e.pos.x + pick({ 0.01, 0.03, 0.049, 0.05, 0.06, 0.1, 0.19, 0.21 }), e.pos.y, e.pos.z) end
            if chance(0.15) then e.mode = 'parked' end
        elseif e.mode == 'parked' then
            e.speed = chance(0.9) and 0.0 or 0.3
        elseif e.mode == 'pinned' then
            -- Not moving but reporting speed (against a wall): around the drive (3) and ram (10) limits.
            e.speed = pick({ 0.0, 0.2, 2.9, 3.0, 3.5, 5.0, 9.9, 10.0, 12.0, 18.0 })
        elseif e.mode == 'jitter' then
            -- Around every distance threshold of the walk: 0.05 (reuse/hold), 0.2 (still), 0.5 (anchor).
            e.pos = vec(e.pos.x + pick({ 0.0, 0.01, 0.04, 0.06, 0.12, 0.19, 0.21, 0.3, 0.49, 0.51, 0.8 }), e.pos.y, e.pos.z)
            e.speed = pick({ 0.0, 0.0, 0.2, 0.49, 0.51, 0.9, 1.1 })
        elseif e.mode == 'drive' then
            e.speed = rand(25) * 1.0
            e.pos = vec(e.pos.x + e.speed * 0.15, e.pos.y, e.pos.z)
        elseif e.mode == 'drag' then
            e.speed = chance(0.8) and 0.0 or 0.5
            -- A drag streak, then scans that find no new position (held) or only a small one.
            if chance(0.6) then e.pos = vec(e.pos.x + rand(3) * 1.0, e.pos.y + 0.5, e.pos.z)
            elseif chance(0.5) then e.pos = vec(e.pos.x + pick({ 0.02, 0.04, 0.07, 0.15 }), e.pos.y, e.pos.z) end
        elseif e.mode == 'launch' then
            e.speed = e.speed + rand(40) * 1.0
            e.pos = vec(e.pos.x, e.pos.y, e.pos.z + e.speed * 0.15)
            if chance(0.3) then e.mode = 'parked' end
        end
        if chance(0.01) then e.owner = rand(6) - 1 end
        if chance(0.005) then e.driver = e.driver == 0 and 7 or 0 end
        if chance(0.005) then e.attached = e.attached == 0 and 99 or 0 end
    end
    if chance(0.02) then
        local handle = pick(world.GetAllVehicles())
        vehicles[handle] = nil
        newVehicle(handle + 1000 + scan * 4)
    end
    if chance(0.01) then sharedEnabled.AntiVehicleTelekinesis = not sharedEnabled.AntiVehicleTelekinesis end
    if chance(0.02) then bypass[rand(6) - 1] = chance(0.5) end
    if chance(0.02) then grants[rand(6) - 1] = chance(0.5) end
    if chance(0.01) then
        local e = vehicles[pick(world.GetAllVehicles())]
        if e then
            shippedLane.recordExplosion({ posX = e.pos.x, posY = e.pos.y, posZ = e.pos.z })
            referenceLane.recordExplosion({ posX = e.pos.x, posY = e.pos.y, posZ = e.pos.z })
        end
    end
    local a = shipped(clock)
    local b = reference(clock)
    if a ~= b then error(('telekinesis scan differs at scan %d:\\n--- shipped\\n%s\\n--- reference\\n%s'):format(scan, a, b)) end
    local _, launchCount = a:gsub('launched', '')
    local _, dragCount = a:gsub('dragged', '')
    launches, drags = launchCount, dragCount
    for _, kept in pairs(shippedLane.telekinesisLast) do
        if kept.rest == true then restKept = restKept + 1 end
        if kept.anchorFar ~= nil then farKept = farKept + 1 end
    end
end
assert(launches > 0 and drags > 0, 'the vectors must reach both verdicts: ' .. launches .. '/' .. drags)
assert(restKept > 1000 and farKept > 200, 'the shortcut was never taken: ' .. restKept .. '/' .. farKept)
return launches .. ':' .. drags
`;
  // The random walk above reaches the refresh rarely and never in the corners, so one car is also
  // walked through them by hand, scan by scan, next to the reference.
  const telekinesisScenario = (shippedSource) => telekinesisPrefix(shippedSource) + `
for handle in pairs(vehicles) do vehicles[handle] = nil end
local function step(label, dt)
    clock = clock + dt
    local a, b = shipped(clock), reference(clock)
    if a ~= b then error(('telekinesis scenario differs at %s:\\n--- shipped\\n%s\\n--- reference\\n%s'):format(label, a, b)) end
end
vehicles[4] = { pos = vec(10.0, 10.0, 30.0), speed = 0.0, owner = 0, attached = 0, vtype = 'automobile', driver = 0, mode = 'parked' }
local e = vehicles[4]
-- Parked long enough to hold an anchor, then through several speed re-reads (a creeping engine reads 0.3).
for i = 1, 40 do
    e.speed = (i % 5 == 0) and 0.3 or 0.0
    step('park ' .. i, 150)
end
e.speed = 0.0
-- Thrown for one scan (verdict launch, nobody to strike), then lying still where it landed.
e.speed = 40.0; e.pos = vec(10.0, 10.0, 36.0)
step('bump', 150)
e.speed = 0.0
for i = 1, 12 do step('after bump ' .. i, 150) end
for i = 1, 30 do step('settle ' .. i, 150) end
-- Sub-0.05 steps at gaps where that is, and is not, a drag rate.
for _, gap in ipairs({ 5, 150, 2, 16, 150, 5 }) do
    e.pos = vec(e.pos.x + 0.049, e.pos.y, e.pos.z)
    step('creep ' .. gap, gap)
    for i = 1, 6 do step('hold ' .. gap .. ' ' .. i, 150) end
end
-- Lifted by a metre and left there: the spot is re-anchored once it has been still long enough, at
-- whichever scan (fast, or speed read) that falls on.
for wait = 17, 26 do
    e.pos = vec(e.pos.x, e.pos.y, e.pos.z + 1.0)
    step('lift ' .. wait, 150)
    for i = 1, wait do step('lifted ' .. wait .. ' ' .. i, 150) end
end
-- A gap over the limit, and a gap of zero.
for i = 1, 6 do step('before long gap ' .. i, 150) end
step('long gap', 1200)
step('zero gap', 0)
for i = 1, 8 do step('after gap ' .. i, 150) end
-- Thrown with a player to strike: the open strike keeps the car out of the refresh.
e.owner = 2
e.speed = 40.0; e.pos = vec(e.pos.x, e.pos.y, e.pos.z + 6.0)
step('strike', 150)
e.speed = 0.0
for i = 1, 14 do step('struck ' .. i, 150) end
return 'ok'
`;
  assert.equal(run("telekinesis scenario", telekinesisScenario(shippedScan)), "ok");
  const result = run("telekinesis scan differential", telekinesisProgram(shippedScan));
  console.log(`telekinesis scan: shipped == reference over 2500 scans (state, native calls, verdicts; ${result.split(":")[0]} launch / ${result.split(":")[1]} drag log lines)`);
  // A parked car that stays parked is refreshed in place on the scan that reads its speed. Every
  // condition and every field of that shortcut has to matter to the comparison above, or the
  // comparison does not cover it. Two checks are deliberately not on this list because no input can
  // reach them: a sample with a verdict kind (launch) is always followed by a scan that reuses its
  // speed, and only samples that were fast carry `rammer`, which clears the anchor the refresh needs.
  // They stay in the shortcut so that it does not depend on that argument.
  const parkedMutations = [
    ["refresh keeps the old speed", (s) => s.replace("                                last.speed = speed\n", "")],
    ["refresh keeps the old speed age", (s) => s.replace("last.speedAge = speedAge\n                                last.at = now", "last.at = now")],
    ["refresh keeps the old time", (s) => s.replace("                                last.at = now\n                                last.stillSince = stillSince", "                                last.stillSince = stillSince")],
    ["refresh forgets the previous position", (s) => s.replace("                                last.prev = last.pos\n                                last.pos = coords\n                                last.speed", "                                last.pos = coords\n                                last.speed")],
    ["refresh forgets the still timer", (s) => s.replace("                                last.stillSince = stillSince\n                                seen[vehicle] = last", "                                seen[vehicle] = last")],
    ["a car that crept counts as parked", (s) => s.replace("if moved == 0 and fastParkedOk then", "if moved ~= nil and moved < 0.05 and fastParkedOk then")],
    ["refresh ignores the speed", (s) => s.replace("if rest and parkedRefreshOk and speed < 0.5 and last.rammer == nil", "if rest and parkedRefreshOk and last.rammer == nil")],
    ["parked ignores a missing anchor", (s) => s.replace("rest = last.anchor ~= nil and last.dragStreak == 0 and last.kind == nil", "rest = last.dragStreak == 0 and last.kind == nil")],
    ["parked ignores a drag streak", (s) => s.replace("rest = last.anchor ~= nil and last.dragStreak == 0 and last.kind == nil", "rest = last.anchor ~= nil and last.kind == nil")],
    ["parked flag is never rebuilt", (s) => s.replace("                    if rest == nil then\n", "                    if rest == nil and last.dragStreak == nil then\n")],
    ["refresh ignores an open strike", (s) => s.replace("last.rammer == nil\n                        and struckSamples[vehicle] == nil\n                    then\n                        local gap", "last.rammer == nil\n                    then\n                        local gap")],
    ["fast path ignores an open strike", (s) => s.replace("if rest and last.speedAge < speedReuse and struckSamples[vehicle] == nil then", "if rest and last.speedAge < speedReuse then")],
    ["fast path ignores the speed age", (s) => s.replace("if rest and last.speedAge < speedReuse and struckSamples[vehicle] == nil then", "if rest and struckSamples[vehicle] == nil then")],
    ["refresh ignores the gap limit", (s) => s.replace("if gap > 0 and gap <= maxGapMs then", "if gap > 0 then")],
    ["refresh ignores a stale gap", (s) => s.replace("if gap > 0 and gap <= maxGapMs then", "if gap <= maxGapMs then")],
    ["refresh skips the re-anchor", (s) => s.replace("                            if not far then", "                            if true then")],
    ["fast path skips the re-anchor", (s) => s.replace("                                if far then settled = false end", "                                if false then settled = false end")],
    ["anchor distance limit is wrong", (s) => s.replace("far = #(coords - last.anchor.pos) > 0.5\n                                    last.anchorFar = far\n                                end\n                                if far then", "far = #(coords - last.anchor.pos) > 0.55\n                                    last.anchorFar = far\n                                end\n                                if far then")],
    ["anchor distance cached forever across anchors", (s) => s.replace("sample.anchor = { pos = coords, rot = rotationOk and rotation or nil }", "sample.anchor = { pos = coords, rot = rotationOk and rotation or nil }\n                            sample.anchorFar = true")],
  ];
  const caughtBy = (mutated, program) => {
    try {
      run("telekinesis mutation", program(mutated));
      return false;
    } catch (error) {
      return /differs|attempt to index|stale|never taken/.test(String(error.message));
    }
  };
  for (const [name, mutate] of parkedMutations) {
    const mutated = mutate(shippedScan);
    assert.notEqual(mutated, shippedScan, `mutation anchor missing: ${name}`);
    assert.ok(caughtBy(mutated, telekinesisScenario) || caughtBy(mutated, telekinesisProgram), `mutation not caught: ${name}`);
  }
  console.log(`telekinesis scan: parked-car refresh pinned by ${parkedMutations.length} mutations`);
}

// ---- 4. live_state extraIdentifiers memo -------------------------------------------------------
// sanitizeClientLiveState rebuilds the fingerprint triple from the last one a player had accepted
// when the frame repeats it. Shipped (with src) against the reference over frames that repeat,
// reorder, retype, corrupt and swap triples between players, compared field by field.
{
  const harness = (mutation) => `
local WailsSessionSecurityPrivate = { liveStateIdentifierMemo = {} }
${RNG}
local referenceSanitize, shippedSanitize
do
${REFERENCE_SANITIZE_CLIENT_LIVE_STATE}
referenceSanitize = sanitizeClientLiveState
end
do
${mutation ? mutation(shippedSanitize) : shippedSanitize}
shippedSanitize = sanitizeClientLiveState
end

local function dump(value)
    if type(value) ~= 'table' then return tostring(value) end
    local keys = {}
    for key in pairs(value) do keys[#keys + 1] = key end
    table.sort(keys, function(a, b) return tostring(a) < tostring(b) end)
    local parts = {}
    for _, key in ipairs(keys) do parts[#parts + 1] = tostring(key) .. '=' .. dump(value[key]) end
    return '{' .. table.concat(parts, ',') .. '}'
end

local function hex(n)
    local digits = {}
    for i = 1, n do local d = rand(16) digits[i] = ('0123456789abcdef'):sub(d, d) end
    return table.concat(digits)
end
-- A pool of valid fingerprints per kind, plus near misses.
local pool = {}
for i = 1, 6 do
    pool[#pool + 1] = { type = 'HWID', value = 'fid:' .. hex(64) }
    pool[#pool + 1] = { type = 'OTHER', value = 'sid:' .. hex(64) }
    pool[#pool + 1] = { type = 'OTHER', value = 'sid2:' .. hex(64) }
end
local function variant(entry)
    local roll = rand(100)
    if roll <= 85 then return { type = entry.type, value = entry.value } end
    if roll <= 89 then return { type = entry.type == 'HWID' and 'OTHER' or 'HWID', value = entry.value } end
    if roll <= 92 then return { type = entry.type, value = entry.value:sub(1, -2) .. 'g' } end
    if roll <= 95 then return entry.value end
    if roll <= 97 then return { value = entry.value } end
    return { type = entry.type, value = entry.value:upper() }
end

local triples = {}
for i = 1, 12 do triples[i] = { pick(pool), pick(pool), pick(pool) } end
local last = {}
local compared, memoHits, withIdentifiers = 0, 0, 0
for step = 1, 12000 do
    local src = rand(6)
    local base
    if last[src] and chance(0.8) then base = last[src] else base = pick(triples) last[src] = base end
    local list = {}
    local order = chance(0.85) and { 1, 2, 3 } or pick({ { 2, 1, 3 }, { 3, 2, 1 }, { 1, 3, 2 } })
    for i = 1, 3 do list[i] = variant(base[order[i]]) end
    if chance(0.04) then list[4] = variant(pick(pool)) end
    if chance(0.03) then list[3] = nil end
    local data = {
        fps = chance(0.9) and rand(240) or 'x',
        speed = rand(40) * 0.5,
        health = chance(0.95) and rand(200) or 0 / 0,
        position = chance(0.9) and { x = rand(4000) - 2000, y = rand(4000) - 2000, z = rand(100) } or { x = 1 },
        vehicle = chance(0.3) and { model = 'adder', speed = rand(60), health = rand(1000) } or (chance(0.5) and false or nil),
        camRot = chance(0.9) and { x = rand(180) - 90, z = rand(360) - 180, scriptCam = chance(0.1) } or nil,
        skip = chance(0.9) and { dead = chance(0.05), inVehicle = chance(0.3), model = rand(4000000) } or nil,
        extraIdentifiers = chance(0.97) and list or nil,
    }
    local before = WailsSessionSecurityPrivate.liveStateIdentifierMemo[src]
    local a = dump(referenceSanitize(data))
    local b = dump(shippedSanitize(data, src))
    if a ~= b then
        error(('step %d src %d differs:\\n  reference %s\\n  shipped   %s'):format(step, src, a, b))
    end
    compared = compared + 1
    if before ~= nil and before == WailsSessionSecurityPrivate.liveStateIdentifierMemo[src] and b:find('identifierSignature=', 1, true) then
        memoHits = memoHits + 1
    end
    if b:find('identifierSignature=', 1, true) then withIdentifiers = withIdentifiers + 1 end
end
return ('%d %d %d'):format(compared, memoHits, withIdentifiers)
`;
  const [compared, memoHits, withIdentifiers] = run("live_state memo", harness()).split(" ").map(Number);
  assert.equal(compared, 12000);
  assert.ok(memoHits > 2000, `the memo must actually be used (hits ${memoHits})`);
  assert.ok(withIdentifiers > memoHits + 300, `the full path must still run too (${withIdentifiers} with identifiers, ${memoHits} from the memo)`);
  // Mutations: a memo that checks too little must diverge.
  const mutations = [
    ["values only", (s) => s.replace("and c1.type == memo.inType[1] and c1.value == memo.inValue[1]", "and c1.value == memo.inValue[1]")],
    ["order ignored", (s) => s.replace("and c2.type == memo.inType[2] and c2.value == memo.inValue[2]", "and true")
      .replace("and c3.type == memo.inType[3] and c3.value == memo.inValue[3]", "and true")],
    ["count ignored", (s) => s.replace("if memo and type(given) == 'table' and #given == 3 then", "if memo and type(given) == 'table' and #given >= 2 then")],
    ["unsorted signature", (s) => s.replace("state.identifierSignature = memo.signature", "state.identifierSignature = memo.inValue[1] .. '|' .. memo.inValue[2] .. '|' .. memo.inValue[3]")],
  ];
  for (const [name, mutate] of mutations) {
    const mutated = mutate(shippedSanitize);
    assert.notEqual(mutated, shippedSanitize, `mutation anchor missing: ${name}`);
    assert.throws(() => run(`live_state memo mutation ${name}`, harness(() => mutated)), /differs/, `mutation not caught: ${name}`);
  }
  console.log(`live_state identifiers: shipped == reference over ${compared} frames (${memoHits} from the memo, ${withIdentifiers} with a triple), ${mutations.length} mutations caught`);
}

// ---- 4b. runtime parity lane --------------------------------------------------------------------
// judgeRuntimeParity runs once a second per player and asked observeTelemetryDivergence about all twelve
// fields every time, built 'parity-' .. field twelve times, and called runtimeParityAgrees (a string
// dispatch) three times per field. Now: kind names are built once, plain fields compare inline, and a
// field that is not different and has no open mismatch is not asked about at all (the lane remembers
// which fields it left with an open mismatch). Same bans, same disconnects and same open mismatches as
// the frozen function, over random Lua/JS frames that agree, diverge on one field, go stale and reconnect.
const REFERENCE_JUDGE_RUNTIME_PARITY = String.raw`function WailsSessionSecurityPrivate.judgeRuntimeParity(src, now, ban)
    local P = WailsSessionSecurityPrivate
    local limits = P.runtimeParityLimits
    local lane = P.runtimeParityLane(src)
    lane.watchSince = lane.watchSince or now
    if lane.forged then
        lane.forged, lane.forgedSince, lane.forgedCount = nil, nil, nil
        if lane.forgedJudgedAt == nil
            or P.timerElapsed(now, lane.forgedJudgedAt) >= P.telemetryClaimLimits.rejudgeMs
        then
            lane.forgedJudgedAt = now
            ban(src, 'AntiNativeSpoof', 'A second source kept writing to the runtime parity lane')
        end
        return
    end
    if lane.token == nil then
        if P.timerElapsed(now, lane.watchSince) >= limits.bindDeadlineMs then
            lane.watchSince = now
            P.disconnectClientSession(src, '[WailsAC]\nClient protection lane missing.\nPlease reconnect.')
        end
        return
    end
    local live = clientLiveState[src]
    local luaFresh = type(live) == 'table' and type(live.receivedAt) == 'number'
        and P.timerElapsed(now, live.receivedAt) <= limits.freshMs
    if P.timerElapsed(now, lane.lastAt) >= limits.silenceMs then
        if luaFresh then
            lane.lastAt = now
            P.disconnectClientSession(src, '[WailsAC]\nClient protection lane stopped.\nPlease reconnect.')
        end
        return
    end
    if luaFresh and (lane.lua == nil or lane.lua.at ~= live.receivedAt) then
        lane.luaPrevious, lane.lua = lane.lua, P.runtimeParityLuaSample(live)
    end
    local lua, luaPrevious, js, jsPrevious = lane.lua, lane.luaPrevious, lane.js, lane.jsPrevious
    local comparable = luaFresh and lua ~= nil and luaPrevious ~= nil and js ~= nil and jsPrevious ~= nil
        and P.timerElapsed(now, js.at) <= limits.freshMs
        and P.timerElapsed(lua.at, luaPrevious.at) <= limits.pairGapMs
        and P.timerElapsed(js.at, jsPrevious.at) <= limits.pairGapMs
    for _, field in ipairs(P.runtimeParityFields) do
        local different = false
        if comparable then
            local a, b, c, d = luaPrevious[field], lua[field], jsPrevious[field], js[field]
            different = a ~= nil and b ~= nil and c ~= nil and d ~= nil
                and not (field == 'camRot' and (a.scriptCam or b.scriptCam or c.scriptCam or d.scriptCam))
                and P.runtimeParityAgrees(field, a, b, true)
                and P.runtimeParityAgrees(field, c, d, true)
                and not P.runtimeParityAgrees(field, b, d, false)
        end
        if P.observeTelemetryDivergence(src, 'parity-' .. field, different, now, limits.spanMs) then
            ban(src, 'AntiNativeSpoof', ('Lua runtime reported %s=%s while the independent runtime read %s'):format(
                field,
                P.describeRuntimeParityValue(field, lua[field]),
                P.describeRuntimeParityValue(field, js[field])
            ))
            return
        end
    end
end
`;
{
  const parityBlock = between(
    "-- BEGIN client telemetry vs. OneSync divergence (speed/position/health)",
    "-- END client telemetry vs. OneSync divergence",
  );
  const shippedJudge = between("function WailsSessionSecurityPrivate.judgeRuntimeParity(src, now, ban)", "-- END client telemetry vs. OneSync divergence");
  assert.ok(parityBlock.includes(shippedJudge), "the shipped judge sits inside the parity block");
  const referenceBlock = parityBlock.replace(shippedJudge, () => REFERENCE_JUDGE_RUNTIME_PARITY);
  assert.notEqual(referenceBlock, parityBlock);
  const harness = (shippedBlock) => `${RNG}
local function build(block)
    local clientLiveState = {}
    local out = {}
    local WailsSessionSecurityPrivate = { connectionEpochs = {}, timerModulus = 4294967296, timerHalfRange = 2147483648 }
    ${timerHelpers}
    function WailsSessionSecurityPrivate.disconnectClientSession(src, message)
        out[#out + 1] = 'disconnect ' .. src .. ' ' .. (message:gsub('\\n', ' '))
    end
    local P = WailsSessionSecurityPrivate
    local chunk = load('local WailsSessionSecurityPrivate, clientLiveState = ...\\n' .. block .. '\\nreturn true')
    chunk(WailsSessionSecurityPrivate, clientLiveState)
    local function ban(src, detection, reason) out[#out + 1] = 'ban ' .. src .. ' ' .. detection .. ' ' .. reason end
    local vm = { P = P, live = clientLiveState, out = out, ban = ban, observed = 0 }
    local observe = P.observeTelemetryDivergence
    P.observeTelemetryDivergence = function(...)
        vm.observed = vm.observed + 1
        return observe(...)
    end
    return vm
end
local reference, shipped = build(${luaLong(referenceBlock)}), build(${luaLong(shippedBlock)})

local function dumpState(vm)
    local parts = {}
    for src = 1, 3 do
        local epoch = vm.P.connectionEpochs[src]
        local bySrc = vm.P.telemetryClaimState[src]
        if bySrc then
            local kinds = {}
            for kind in pairs(bySrc) do kinds[#kinds + 1] = kind end
            table.sort(kinds)
            for _, kind in ipairs(kinds) do
                local s = bySrc[kind]
                -- an empty state, or one left by an earlier connection, is not an open mismatch
                if s.connectionEpoch == epoch and (s.mismatchSince ~= nil or s.judgedAt ~= nil) then
                    parts[#parts + 1] = ('%d/%s{%s,%s}'):format(src, kind, tostring(s.mismatchSince), tostring(s.judgedAt))
                end
            end
        end
        local lane = vm.P.runtimeParity[src]
        if lane then
            parts[#parts + 1] = ('lane%d{%s,%s,%s,%s,%s,%s,%s}'):format(src, tostring(lane.epoch), tostring(lane.token),
                tostring(lane.sequence), tostring(lane.lastAt), tostring(lane.watchSince), tostring(lane.forged),
                tostring(lane.forgedJudgedAt))
        end
    end
    parts[#parts + 1] = table.concat(vm.out, '|')
    return table.concat(parts, ' ')
end

local TOKEN = ('a'):rep(32)
local clock = 100000.0
local world = {}
for src = 1, 3 do
    for _, vm in ipairs({ reference, shipped }) do vm.P.connectionEpochs[src] = src end
    world[src] = { regime = 'same', seq = 0, token = TOKEN, weapon = 1000, health = 150, model = 77,
        x = 10.0, y = 20.0, z = 30.0, camX = 5.0, camZ = 90.0 }
end
local regimes = { 'same', 'same', 'same', 'weapon', 'model', 'health', 'position', 'camRot', 'flag', 'flag2', 'bind' }
local FLAGS = { 'cutscene', 'playerSwitch', 'spectator', 'dead', 'inVehicle', 'swimming', 'attached' }
local steps, bans, clears = 0, 0, 0
for step = 1, 9000 do
    clock = clock + pick({ 250, 500, 900, 1000, 1000, 1000, 1100, 1500, 2500, 3500, 6000 })
    local src = rand(3)
    local w = world[src]
    local roll = rand(100)
    if roll <= 8 then w.regime = pick(regimes) end
    if roll > 8 and roll <= 14 then w.weapon = w.weapon + 1 end
    if roll > 14 and roll <= 18 then w.x = w.x + pick({ 0.2, 0.6, 4.0 }) end
    if roll > 18 and roll <= 21 then w.camZ = (w.camZ + pick({ 10.0, 40.0, 200.0 })) % 360 end
    if roll == 22 then
        for _, vm in ipairs({ reference, shipped }) do vm.P.connectionEpochs[src] = vm.P.connectionEpochs[src] + 10 end
        w.token = ('b'):rep(31) .. string.char(97 + rand(6))
    end
    local lua = {
        receivedAt = clock, health = w.health, weapon = w.weapon, position = { x = w.x, y = w.y, z = w.z },
        camRot = { x = w.camX, z = w.camZ, scriptCam = chance(0.02) },
        skip = { model = w.model },
    }
    for _, flag in ipairs(FLAGS) do lua.skip[flag] = chance(0.03) end
    local js = {
        health = w.health, weapon = w.weapon, model = w.model, position = { x = w.x, y = w.y, z = w.z },
        camRot = { x = w.camX, z = w.camZ, scriptCam = chance(0.02) },
    }
    for _, flag in ipairs(FLAGS) do js[flag] = lua.skip[flag] end
    if w.regime == 'weapon' then js.weapon = js.weapon + 5
    elseif w.regime == 'model' then js.model = js.model + 1
    elseif w.regime == 'health' then js.health = js.health + 25
    elseif w.regime == 'position' then js.position.x = js.position.x + 6.0
    elseif w.regime == 'camRot' then js.camRot.z = (js.camRot.z + 45.0) % 360
    elseif w.regime == 'flag' then js.dead = not js.dead
    elseif w.regime == 'flag2' then js.inVehicle = not js.inVehicle; js.swimming = not js.swimming end
    local deliverLive = chance(0.85)
    for _, vm in ipairs({ reference, shipped }) do
        if deliverLive then
            local copy = { receivedAt = lua.receivedAt, health = lua.health, weapon = lua.weapon,
                position = { x = lua.position.x, y = lua.position.y, z = lua.position.z },
                camRot = { x = lua.camRot.x, z = lua.camRot.z, scriptCam = lua.camRot.scriptCam }, skip = {} }
            for k, v in pairs(lua.skip) do copy.skip[k] = v end
            vm.live[src] = copy
        end
    end
    if chance(0.85) and w.regime ~= 'bind' then
        w.seq = w.seq + 1
        local seq = chance(0.02) and 0 or w.seq
        for _, vm in ipairs({ reference, shipped }) do
            vm.P.acceptRuntimeParitySample(src, w.token, seq, {
                health = js.health, weapon = js.weapon, model = js.model,
                position = { x = js.position.x, y = js.position.y, z = js.position.z },
                camRot = { x = js.camRot.x, z = js.camRot.z, scriptCam = js.camRot.scriptCam },
                cutscene = js.cutscene, playerSwitch = js.playerSwitch, spectator = js.spectator, dead = js.dead,
                inVehicle = js.inVehicle, swimming = js.swimming, attached = js.attached,
            }, clock)
        end
    elseif chance(0.05) then
        -- a second writer, with its own token
        for _, vm in ipairs({ reference, shipped }) do vm.P.acceptRuntimeParitySample(src, ('c'):rep(32), 1, js, clock) end
    end
    local before = #reference.out
    local a = reference.P.judgeRuntimeParity(src, clock, reference.ban)
    local b = shipped.P.judgeRuntimeParity(src, clock, shipped.ban)
    steps = steps + 1
    if a ~= b then error(('parity lane returns differ at step %d: %s vs %s'):format(step, tostring(a), tostring(b))) end
    local da, db = dumpState(reference), dumpState(shipped)
    if da ~= db then error(('parity lane differs at step %d:\\n  reference %s\\n  shipped   %s'):format(step, da, db)) end
    if #reference.out > before and reference.out[#reference.out]:find('^ban ') then bans = bans + 1 end
    local anyOpen = false
    for kind, state in pairs(reference.P.telemetryClaimState[src] or {}) do
        if state.mismatchSince ~= nil then anyOpen = true end
    end
    if not anyOpen and shipped.P.runtimeParity[src] and shipped.P.runtimeParity[src].armed then clears = clears + 1 end
end
return steps .. ':' .. bans .. ':' .. clears .. ':' .. reference.observed .. ':' .. shipped.observed
`;
  const [steps, bans, clears, referenceAsks, shippedAsks] = run("runtime parity lane", harness(parityBlock)).split(":").map(Number);
  assert.equal(steps, 9000);
  assert.ok(bans > 10, `the vectors must confirm mismatches (${bans})`);
  assert.ok(clears > 500, `the vectors must close mismatches again (${clears})`);
  // The point of the change: fields that are not different and have nothing to close are not asked about.
  assert.ok(shippedAsks * 4 < referenceAsks, `the lane must stop asking about quiet fields (${shippedAsks} of ${referenceAsks})`);
  const parityMutations = [
    ["a cleared mismatch is never reported", (s) => s.replace("if different or armed[field] then", "if different then")],
    ["a mismatch is never remembered", (s) => s.replace("armed[field] = different and not confirmed", "armed[field] = false")],
    ["plain fields compare one side only", (s) => s.replace("different = a == b and c == d and b ~= d", "different = a == b and b ~= d")],
    ["plain fields ignore the second pair", (s) => s.replace("different = a == b and c == d and b ~= d", "different = c == d and b ~= d")],
    ["plain fields ignore the divergence", (s) => s.replace("different = a == b and c == d and b ~= d", "different = a == b and c == d")],
    ["structured fields compare inline", (s) => s.replace("if structured[field] then", "if false then")],
    ["one kind for every field", (s) => s.replace("P.observeTelemetryDivergence(src, kinds[field], different", "P.observeTelemetryDivergence(src, 'parity-health', different")],
  ];
  for (const [name, mutate] of parityMutations) {
    const mutated = parityBlock.replace(shippedJudge, () => mutate(shippedJudge));
    assert.notEqual(mutated, parityBlock, `mutation anchor missing: ${name}`);
    assert.throws(() => run(`parity lane mutation ${name}`, harness(mutated)), /differ/, `mutation not caught: ${name}`);
  }
  // Remembering a mismatch for ever is harmless to the answers (the extra asks are no-ops), so only the
  // count of asks can tell it apart.
  const foreverArmed = parityBlock.replace(shippedJudge, () => shippedJudge.replace("armed[field] = different and not confirmed", "armed[field] = true"));
  assert.notEqual(foreverArmed, parityBlock, "mutation anchor missing: a mismatch is remembered for ever");
  const [, , , foreverReferenceAsks, foreverShippedAsks] = run("parity lane mutation forever", harness(foreverArmed)).split(":").map(Number);
  assert.equal(foreverReferenceAsks, referenceAsks, "the reference asks the same however the shipped lane is changed");
  assert.ok(foreverShippedAsks > shippedAsks * 1.2, `a lane that never lets go of a field must show up in the count of asks (${foreverShippedAsks} against ${shippedAsks})`);
  console.log(`runtime parity lane: shipped == reference over ${steps} judgments (${bans} bans, ${clears} closed mismatches, ${shippedAsks} asks instead of ${referenceAsks}), ${parityMutations.length + 1} mutations caught`);
}

// ---- 5. heartbeat key batch memo in sendClientInit ---------------------------------------------
// The second sendClientInit of a join gets the same batch JSON as the first; the shipped block skips
// the decode when the text equals the one the current batch was last checked against. Shipped and
// reference run the same sequence of batches, rotations, refills and broken JSON per player and must
// make the same calls and leave the same batch state behind.
{
  const harness = (mutation) => `
local LPH_ATTRIBUTES, VM, PRESET, ERROR_HANDLING = function() end, function() end, function() end, function() end
${RNG}
-- json.decode for what ingress.js sends: an array of strings, or garbage that must fail.
local json = {}
function json.decode(text)
    if type(text) ~= 'string' or text:sub(1, 1) ~= '[' or text:sub(-1) ~= ']' then error('bad json') end
    local out, body = {}, text:sub(2, -2)
    if body == '' then return out end
    for item in (body .. ','):gmatch('(.-),') do
        local value = item:match('^"([^"]*)"$')
        if not value then
            if item == '7' then value = 7 else error('bad item') end
        end
        out[#out + 1] = value
    end
    return out
end
${keyBatchDecoders}

local function instance(block)
    local calls = {}
    local clock = 1000
    local heartbeatKeyBatches, heartbeatCounters, heartbeatLastCounterAt, transportWatch = {}, {}, {}, {}
    local batchJsonFor = {}
    local WailsSessionSecurityPrivate = { heartbeatKeyBatchMemo = {} }
    local heartbeatContainment = { isolate = function(src) calls[#calls + 1] = 'isolate ' .. src end }
    local function ingress()
        return {
            wailsHeartbeatKeyBatch = function(_, src) return batchJsonFor[src] end,
            wailsTransportDestroySession = function(_, src) calls[#calls + 1] = 'destroy ' .. src end,
        }
    end
    local function GetGameTimer() clock = clock + 7 return clock end
    local function DropPlayer(src, reason) calls[#calls + 1] = 'drop ' .. src .. ' ' .. reason end
    local function logDev(text) calls[#calls + 1] = 'log ' .. text end
    local env = setmetatable({
        heartbeatKeyBatches = heartbeatKeyBatches, heartbeatCounters = heartbeatCounters,
        heartbeatLastCounterAt = heartbeatLastCounterAt, transportWatch = transportWatch,
        WailsSessionSecurityPrivate = WailsSessionSecurityPrivate, heartbeatContainment = heartbeatContainment,
        ingress = ingress, GetGameTimer = GetGameTimer, DropPlayer = DropPlayer, logDev = logDev,
        decodeHeartbeatKeyBatchJson = decodeHeartbeatKeyBatchJson, tostring = tostring,
    }, { __index = _G })
    local step = assert(load('local src = ...\\n' .. block .. '\\nreturn "sent"', 'block', 't', env))
    return {
        calls = calls, batches = heartbeatKeyBatches, counters = heartbeatCounters,
        lastCounterAt = heartbeatLastCounterAt, transportWatch = transportWatch, jsonFor = batchJsonFor,
        run = function(src) return step(src) end,
    }
end

local function hexOf(raw)
    return (raw:gsub('.', function(c) return ('%02x'):format(c:byte()) end))
end
local function dumpState(vm)
    local parts = {}
    for src = 1, 4 do
        local batch = vm.batches[src]
        if batch then
            local keys = {}
            for i = 1, #batch.keys do keys[i] = type(batch.keys[i]) == 'string' and hexOf(batch.keys[i]):sub(1, 8) or tostring(batch.keys[i]) end
            parts[#parts + 1] = ('%d:{%s|%s|%s|%s}'):format(src, table.concat(keys, ','),
                type(batch.fingerprint) == 'string' and hexOf(batch.fingerprint):sub(1, 8) or tostring(batch.fingerprint),
                tostring(batch.startCounter), tostring(batch.issuedAt))
        else
            parts[#parts + 1] = src .. ':-'
        end
        parts[#parts + 1] = ('c=%s l=%s w=%s'):format(tostring(vm.counters[src]), tostring(vm.lastCounterAt[src]),
            vm.transportWatch[src] and tostring(vm.transportWatch[src].banning) or '-')
    end
    parts[#parts + 1] = table.concat(vm.calls, ';')
    return table.concat(parts, ' ')
end

local function key()
    local hex = {}
    for i = 1, 64 do local d = rand(16) hex[i] = ('0123456789abcdef'):sub(d, d) end
    return table.concat(hex)
end
local batches = {}
for i = 1, 5 do
    local list = {}
    for k = 1, 3 + rand(4) do list[k] = '"' .. key() .. '"' end
    batches[i] = '[' .. table.concat(list, ',') .. ']'
end
batches[#batches + 1] = '["' .. key() .. '","abc"]'   -- an entry that does not decode to 32 bytes
batches[#batches + 1] = '["' .. key() .. '",7]'       -- a non-string entry
batches[#batches + 1] = 'nonsense'                    -- not JSON
batches[#batches + 1] = '[]'                          -- empty

local reference = instance(REFERENCE)
local shipped = instance(SHIPPED)
local hits = 0
for stepIndex = 1, 6000 do
    local src = rand(4)
    local roll = rand(100)
    local json
    if roll <= 70 and reference.jsonFor[src] then
        json = reference.jsonFor[src]                 -- the second fire of a join, or a later re-init
    elseif roll <= 92 then
        json = batches[rand(5)]
    elseif roll <= 97 then
        json = batches[5 + rand(4)]
    else
        json = nil
    end
    reference.jsonFor[src], shipped.jsonFor[src] = json, json
    -- Between fires: a rotation drops the batch, a refill appends keys or (defensively) moves the
    -- fingerprint, a broken session marks transportWatch.
    local between = rand(100)
    for _, vm in ipairs({ reference, shipped }) do
        if between <= 6 then
            vm.batches[src] = nil
        elseif between <= 12 and vm.batches[src] then
            vm.batches[src].keys[#vm.batches[src].keys + 1] = ('k'):rep(32)
        elseif between <= 14 and vm.batches[src] then
            vm.batches[src].fingerprint = ('f'):rep(32)
        elseif between <= 16 then
            vm.transportWatch[src] = { banning = false }
        end
    end
    local before = shipped.batches[src]
    local a = reference.run(src)
    local b = shipped.run(src)
    if a ~= b then error(('step %d src %d differs: %s vs %s'):format(stepIndex, src, tostring(a), tostring(b))) end
    local da, db = dumpState(reference), dumpState(shipped)
    if da ~= db then error(('step %d src %d differs:\\n  reference %s\\n  shipped   %s'):format(stepIndex, src, da, db)) end
    if before ~= nil and a == 'sent' and before == shipped.batches[src] then hits = hits + 1 end
end
return tostring(hits)
`.replace("local reference = instance(REFERENCE)", () => "local reference = instance(" + luaLong(REFERENCE_INIT_KEY_BATCH) + ")")
   .replace("local shipped = instance(SHIPPED)", () => "local shipped = instance(" + luaLong(mutation ? mutation(shippedInitKeyBatch) : shippedInitKeyBatch) + ")");
  const hits = Number(run("key batch memo", harness()));
  assert.ok(hits > 1200, `repeated batches must reach the memo path (${hits})`);
  const mutations = [
    ["memo ignores the text", (s) => s.replace("if batchMemo and batchMemo.json == heartbeatKeyBatchJson then", "if batchMemo then")],
    ["memo trusts the stored fingerprint", (s) => s.replace("decodedKeys = batchMemo.firstKey", "decodedKeys = { currentBatch.fingerprint }")],
    ["memo of the wrong key", (s) => s.replace("firstKey = { decodedKeys[1] },", "firstKey = { decodedKeys[#decodedKeys] },")],
  ];
  for (const [name, mutate] of mutations) {
    const mutated = mutate(shippedInitKeyBatch);
    assert.notEqual(mutated, shippedInitKeyBatch, `mutation anchor missing: ${name}`);
    assert.throws(() => run(`key batch memo mutation ${name}`, harness(() => mutated)), /differs/, `mutation not caught: ${name}`);
  }
  console.log(`sendClientInit key batch: shipped == reference over 6000 fires (${hits} from the memo), ${mutations.length} mutations caught`);
}

// ---- pin: nothing writes into a bypass group's lists --------------------------------------------
{
  assert.doesNotMatch(server, /\.(identifiers|detections|aceObjects)\[[^\]\n]*\]\s*=(?!=)/,
    "a bypass group list must never be written in place: hasGameplayBypass keys its sets on the list");
  assert.doesNotMatch(server, /table\.(insert|remove|sort)\(\s*[\w.\[\]]*\.(identifiers|detections|aceObjects)\b/,
    "a bypass group list must never be modified in place");
  assert.match(server, /lists\[listName\] = copied/, "validateRuntimeSettings must keep copying each list");
}

// ---- pin: Luraph classes of the shared server helpers --------------------------------------------
// bench:server, 32 players, every detection on: these five were 22 % of the virtualised instructions.
// The time arithmetic holds no secret, so it runs unvirtualised. The bypass chokepoints stay
// virtualised (PRESET(FAST) only lightens the passes), because a stubbed activeFor/bypassed would
// silence every gameplay lane at once. None of them may become VM(NONE), and the helper bodies are
// pinned by the differential tests above.
{
  const header = (signature) => {
    const at = server.indexOf(signature);
    assert.ok(at >= 0, `missing: ${signature}`);
    return server.slice(at, server.indexOf("\n", at));
  };
  for (const signature of [
    "function WailsSessionSecurityPrivate.timerDelta(later, earlier)",
    "function WailsSessionSecurityPrivate.timerElapsed(later, earlier)",
    "function WailsSessionSecurityPrivate.timerReached(now, deadline)",
    // a hash range check and one modulo: no secret, no decision, 3.9k virtualised instructions a second
    "function WailsSessionSecurityPrivate.normalizeWeaponHash(value)",
  ]) {
    assert.match(header(signature), /LPH_ATTRIBUTES\(VM\(NONE\)\)$/, `${signature} must run unvirtualised`);
  }
  for (const signature of [
    "    local function bypassed(src, detectionType, nowHint)",
    "    local function activeFor(src, detectionType, nowHint)",
    "function WailsSessionSecurityPrivate.hasGameplayBypass(src, detectionType)",
  ]) {
    assert.match(header(signature), /LPH_ATTRIBUTES\(PRESET\(FAST\)\)$/, `${signature} must stay virtualised with the lighter preset`);
  }
}

console.log("Server hot-path shortcuts: PASS (bypass group sets, bypass cache age, telekinesis scan locals, live_state identifier memo, key batch memo, Luraph classes)");
