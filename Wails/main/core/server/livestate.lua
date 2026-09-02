
-- ===========================================================================
-- Live-state broadcast (ehemals stuff/server/live-state.lua)
--
-- Broadcasts a live "who's online right now" snapshot (position, health, ping, status,
-- weapon/ammo/vehicle/speed) to the Panel every LIVE_STATE_INTERVAL_MS, powering the Players
-- "Live" tab and the map. Separate from the heartbeat above (aggregate counts only, 15s) and
-- from the historical roster sync — this is ephemeral, latest-snapshot-only data (Redis + short
-- TTL on the ingress-api side, never persisted to Postgres).
--
-- Runs entirely server-side: OneSync syncs entity state server-side, so GetEntityCoords/etc.
-- work for any connected player's ped without a client round-trip. Wails.GetTrustedPlayerState
-- is the server-authoritative counterpart to the client invoker: a hooked client-side native
-- lies to any client-side check; this reads the identical state server-side (different process,
-- unreachable from a client-side mod menu). This section only exposes trustworthy reads, it does
-- not judge or report anything (no ban calls here — deliberately out of scope).
-- ===========================================================================

--- Reads one player's live, server-authoritative state via OneSync. Returns nil (instead of a
--- half-filled table) if their ped isn't valid yet. Every native beyond the core set is guarded
--- with a function-existence check — some documented server natives turned out to be
--- unregistered server-side (confirmed empirically), so nothing is assumed available without a
--- guard; an unavailable native just omits that one field instead of failing the whole read.
--
--- Wrapped in an immediately-invoked function so the optional-native lookups and the two vector
--- readers below live as private upvalues instead of being redone on every call. This is read once
--- per player by the live-state broadcast and once per player per second by the movement lane, so
--- on 64 slots it runs roughly 96 times a second; each run used to do nine `type(_G.Name)` probes
--- for natives whose availability is fixed the moment the artifact starts, and allocate two
--- throwaway closures just to index a vector.
---
--- It stays ONE top-level local, deliberately: this file's main function is at its 200-local
--- ceiling and an extra chunk-scoped local stops the resource from loading outright.
local readTrustedPlayerState = (function()
    -- Resolved on first use rather than at load time: this chunk runs before the runtime has
    -- necessarily registered every server native, and the original per-call probe existed precisely
    -- because some documented ones turn out to be unregistered server-side. Availability cannot
    -- change afterwards, so probing once and remembering is equivalent to probing every time.
    local optional = nil
    local function optionalNatives()
        if optional ~= nil then return optional end
        local resolved = {}
        for _, name in ipairs({
            'GetVehiclePedIsIn', 'IsPedInAnyVehicle', 'IsPedSwimming', 'GetEntitySpeed',
            'GetEntityVelocity', 'GetSelectedPedWeapon', 'GetAmmoInPedWeapon', 'GetEntityModel',
            'GetPedArmour', 'GetEntityHeading',
        }) do
            local fn = _G[name]
            resolved[name] = type(fn) == 'function' and fn or false
        end
        optional = resolved
        return optional
    end
    -- Hoisted so the vector reads stop allocating a closure per call. They are pure accessors with
    -- no captured state, which is why sharing them is safe here - unlike the capsule constructors in
    -- the client's gameplay fence, nothing about trust depends on their identity.
    local function readVectorXYZ(vector) return vector.x, vector.y, vector.z end
    local function readVectorZ(vector) return vector.z end

    return function(playerId)
    -- GetPlayers() returns source ids as strings. Normalize once before every server-native call:
    -- some OneSync builds coerce the string while others reject it, which used to turn a single
    -- live player into an empty dashboard snapshot even though the heartbeat still counted them.
    local targetId = tonumber(playerId)
    if not targetId or targetId < 1 then return nil end
    local natives = optionalNatives()

    local pedOk, ped = trustedPcall(GetPlayerPed, targetId)
    if not pedOk or type(ped) ~= 'number' or ped ~= ped
        or math.abs(ped) >= math.huge or ped == 0
    then
        return nil
    end

    local coordsOk, coords = trustedPcall(GetEntityCoords, ped)
    if not coordsOk or not coords then return nil end
    local vectorOk, x, y, z = trustedPcall(readVectorXYZ, coords)
    if not vectorOk
        or type(x) ~= 'number' or type(y) ~= 'number' or type(z) ~= 'number'
        or x ~= x or y ~= y or z ~= z
        or math.abs(x) >= math.huge or math.abs(y) >= math.huge or math.abs(z) >= math.huge
    then
        return nil
    end

    -- GetEntityHealth is ~0-200 with 100 being "dead" for peds, not 0 — normalize to 0-100.
    -- Optional OneSync getters must not suppress the whole player record when a specific artifact
    -- does not expose one of them server-side. The live dashboard is display-only; an omitted
    -- value therefore has a safe neutral fallback and is never used by a detection or a ban.
    local healthOk, rawHealth = trustedPcall(GetEntityHealth, ped)
    local health = healthOk and type(rawHealth) == 'number' and rawHealth == rawHealth
        and math.abs(rawHealth) < math.huge
        and math.max(0, rawHealth - 100)
        or 0

    -- OneSync can replicate IsPedInAnyVehicle(false) one or more frames after the ped is already
    -- moving with a vehicle. Query the concrete vehicle handle independently so ordinary driving
    -- cannot be classified as on-foot movement with stale ped velocity.
    local vehicleEntity = 0
    local vehicleProbeKnown = false
    if natives.GetVehiclePedIsIn then
        local vehicleOk, value = trustedPcall(natives.GetVehiclePedIsIn, ped, false)
        if vehicleOk and type(value) == 'number' and value == value
            and math.abs(value) < math.huge and value == math.floor(value) and value >= 0
        then
            vehicleEntity = value
            vehicleProbeKnown = true
        end
    end
    local anyVehicle = false
    if natives.IsPedInAnyVehicle then
        local inVehicleOk, value = trustedPcall(natives.IsPedInAnyVehicle, ped, false)
        anyVehicle = inVehicleOk and value == true
    end
    local inVehicle = vehicleEntity ~= 0 or anyVehicle
    -- A positive vehicle result is authoritative. A negative result is usable for NoClip only when
    -- the concrete vehicle getter itself completed; IsPedInAnyVehicle(false) alone is the delayed
    -- OneSync value which caused the reported false ban.
    local vehicleStateKnown = vehicleProbeKnown or inVehicle

    local status = 'ON_FOOT'
    if health <= 0 then
        status = 'DEAD'
    elseif natives.IsPedSwimming and natives.IsPedSwimming(ped) then
        status = 'SWIMMING'
    elseif inVehicle then
        status = 'IN_VEHICLE'
    end

    local speed = nil
    if natives.GetEntitySpeed then
        local ok, result = pcall(natives.GetEntitySpeed, ped)
        if ok and type(result) == 'number' and result == result
            and math.abs(result) < math.huge
        then
            speed = result
        end
    end

    -- Keep the replicated vertical component separate from scalar speed. During a legitimate
    -- fall, OneSync may advance coordinates before GetEntitySpeed catches up; the signed Z
    -- direction still lets the server classify a descent without trusting client telemetry.
    local verticalVelocity = nil
    if natives.GetEntityVelocity then
        local velocityOk, velocity = trustedPcall(natives.GetEntityVelocity, ped)
        if velocityOk and velocity ~= nil then
            local componentOk, velocityZ = trustedPcall(readVectorZ, velocity)
            if componentOk and type(velocityZ) == 'number' and velocityZ == velocityZ
                and math.abs(velocityZ) < math.huge
            then
                verticalVelocity = velocityZ
            end
        end
    end

    local weapon = nil
    local ammo = nil
    if natives.GetSelectedPedWeapon then
        local ok, weaponHash = pcall(natives.GetSelectedPedWeapon, ped)
        if ok and weaponHash then
            weapon = tostring(weaponHash)
            if natives.GetAmmoInPedWeapon then
                local ammoOk, ammoValue = pcall(natives.GetAmmoInPedWeapon, ped, weaponHash)
                if ammoOk then ammo = ammoValue end
            end
        end
    end

    local vehicle = nil
    if vehicleEntity ~= 0 then
        local modelOk, model = pcall(GetEntityModel, vehicleEntity)
        local vSpeedOk, vSpeed = pcall(GetEntitySpeed, vehicleEntity)
        local vHealthOk, vHealth = pcall(GetEntityHealth, vehicleEntity)
        vehicle = {
            model = modelOk and tostring(model) or nil,
            speed = vSpeedOk and vSpeed or nil,
            health = vHealthOk and vHealth or nil,
        }
    end

    local nameOk, playerName = trustedPcall(GetPlayerName, targetId)
    if not nameOk or type(playerName) ~= 'string' or #playerName == 0 then return nil end

    local licenseOk, playerLicense = trustedPcall(GetPlayerIdentifierByType, targetId, 'license')
    if not licenseOk or type(playerLicense) ~= 'string' or #playerLicense == 0 then
        playerLicense = 'unknown:' .. tostring(targetId)
    end

    local pingOk, ping = trustedPcall(GetPlayerPing, targetId)
    if not pingOk or type(ping) ~= 'number' then ping = 0 end

    local armor = 0
    if natives.GetPedArmour then
        local armorOk, value = trustedPcall(natives.GetPedArmour, ped)
        if armorOk and type(value) == 'number' then armor = value end
    end

    local heading = 0
    if natives.GetEntityHeading then
        local headingOk, value = trustedPcall(natives.GetEntityHeading, ped)
        if headingOk and type(value) == 'number' then heading = value end
    end

    return {
        id = targetId,
        ped = ped,
        license = playerLicense,
        connectionEpoch = WailsSessionSecurityPrivate.ensureConnectionEpoch(targetId),
        resourceBootId = WailsSessionSecurityPrivate.resourceBootId,
        name = playerName,
        ping = ping,
        health = health,
        armor = armor,
        heading = heading,
        position = { x = x, y = y, z = z },
        status = status,
        vehicleStateKnown = vehicleStateKnown,
        speed = speed,
        verticalVelocity = verticalVelocity,
        weapon = weapon,
        ammo = ammo,
        vehicle = vehicle,
    }
    end
end)()

-- This export is intentionally pure OneSync state. Never add client-reported fallback values here:
-- future server-side checks rely on every returned field being read in the FXServer process.
Wails.GetTrustedPlayerState = readTrustedPlayerState

exports('GetTrustedPlayerState', function(serverId)
    local targetId = tonumber(serverId)
    if not targetId or GetPlayerName(targetId) == nil then return nil end
    return readTrustedPlayerState(targetId)
end)

-- Reserve the diagnostic state slot before the public Wails table is metatable-locked below.
-- The state table itself remains mutable; only the top-level API table is protected.
Wails.NativeWatch = Wails.NativeWatch or {}

-- This is the only intentionally public server-side Wails API slot. Freeze and periodically restore
-- it so same-environment code cannot silently replace the trusted OneSync reader while keeping the
-- public table identity unchanged.
local trustedGetTrustedPlayerState = readTrustedPlayerState
local trustedServerWailsTable = Wails
local SERVER_WAILS_METATABLE_LOCK = 'Wails:server-locked'
local serverWailsMetatable = {
    __newindex = function(_, key)
        logDev('blocked server Wails API mutation: ' .. tostring(key))
    end,
    __metatable = SERVER_WAILS_METATABLE_LOCK,
}
setmetatable(trustedServerWailsTable, serverWailsMetatable)

CreateThread(function()
    local trustedDebugGetMetatable = debug and debug.getmetatable
    local trustedDebugSetMetatable = debug and debug.setmetatable
    while true do
        Wait(1000)
        if trustedRawget(trustedServerWailsTable, 'GetTrustedPlayerState') ~= trustedGetTrustedPlayerState then
            trustedRawset(trustedServerWailsTable, 'GetTrustedPlayerState', trustedGetTrustedPlayerState)
            logDev('restored server Wails.GetTrustedPlayerState')
        end
        if trustedDebugGetMetatable and trustedDebugSetMetatable then
            local ok, current = trustedPcall(trustedDebugGetMetatable, trustedServerWailsTable)
            if not ok or current ~= serverWailsMetatable then
                trustedPcall(trustedDebugSetMetatable, trustedServerWailsTable, serverWailsMetatable)
                logDev('restored server Wails metatable')
            end
        end
    end
end)

-- Panel-only view model. Some OneSync builds omit speed/ammo/model reads, so the live dashboard may
-- use the authenticated client's bounded display snapshot as a fallback. This function must never
-- be consumed by detections or ban decisions.
local function readPlayerState(playerId)
    local state = readTrustedPlayerState(playerId)
    if not state then return nil end

    -- `ped`, vehicleStateKnown and verticalVelocity are deliberately retained by
    -- Wails.GetTrustedPlayerState for server-side authority checks below, but are not part of the
    -- Panel wire contract. The ingress uses a strict schema, so no internal field may be forwarded.
    state.ped = nil
    state.vehicleStateKnown = nil
    state.verticalVelocity = nil

    local clientState = clientLiveState[tonumber(playerId)]
    if clientState then
        if clientState.fps ~= nil then state.fps = clientState.fps end
        if clientState.speed ~= nil then state.speed = clientState.speed end
        if clientState.weapon ~= nil then state.weapon = clientState.weapon end
        if clientState.ammo ~= nil then state.ammo = clientState.ammo end
        if clientState.vehicle ~= nil then state.vehicle = clientState.vehicle ~= false and clientState.vehicle or nil end
    end

    return state
end

-- Wrapped so the ingress dispatch closure is built once instead of once per broadcast. It captures
-- nothing, so hoisting it changes only the allocation; the call still goes through callIngress with
-- the same request id and timeout. One top-level local either way, which this file cannot exceed.
local broadcastLiveState = (function()
    local function dispatchLiveState(playersJson, requestId)
        ingress():wailsSyncLiveState(playersJson, requestId)
    end
    return function()
    local connectedPlayers = GetPlayers()
    local players = {}

    for _, playerId in ipairs(connectedPlayers) do
        local ok, state = pcall(readPlayerState, playerId)
        if ok and state then
            -- Direct index rather than table.insert: this runs once per connected player on every
            -- broadcast, and table.insert is a function call plus a length probe to do the same
            -- thing. The counter is local, so the length is already known.
            players[#players + 1] = state
        elseif not ok then
            -- readPlayerState threw (some native call failed) — logged so a dropped player is
            -- visible instead of just silently missing from the batch.
            logDev(('live-state: failed to read player %s: %s'):format(tostring(playerId), tostring(state)))
        end
        -- ok and not state means GetPlayerPed was 0 (still spawning) — expected, not logged.
    end

    local result = callIngress(
        dispatchLiveState,
        10000,
        json.encode(players)
    )

    if not result.ok then
        logDev('live-state broadcast failed: ' .. tostring(result.error or 'unknown error'))
    end
    end
end)()

-- Live-state loop with dynamic interval
CreateThread(function()
    while true do
        Wait(getLiveStateInterval())
        if ingress():wailsIsConnected() then
            broadcastLiveState()
        end
    end
end)
