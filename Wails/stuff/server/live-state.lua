-- Broadcasts a live "who's online right now" snapshot (position, health, ping, status, and now
-- weapon/ammo/vehicle/speed) to the Panel every LIVE_STATE_INTERVAL_MS, powering the Players
-- "Live" tab and the map. Separate from stuff/server/main.lua's heartbeat (aggregate counts
-- only, 15s) and separate from the historical roster sync (stuff/server/main.lua's "players"
-- message) — this is ephemeral, latest-snapshot-only data, stored in Redis with a short TTL on
-- the ingress-api side, never persisted to Postgres. See CLAUDE.md for the storage rationale.
--
-- Runs entirely server-side: OneSync (already declared in fxmanifest.lua's dependencies) syncs
-- entity state server-side, so GetEntityCoords/GetEntityHealth/etc. work for any connected
-- player's ped without needing a client round-trip.
--
-- Uses Wails.CallIngress/Wails.Ingress (exposed by stuff/server/main.lua, which must load first
-- — see fxmanifest.lua's server_scripts order) for the same requestId/TriggerEvent delivery
-- pattern as every other ingress call, since FXServer's Lua<->JS promise bridge can't be trusted
-- for the return value directly (see stuff/server/ingress.js header).
--
-- Wails.GetTrustedPlayerState (below) exists for a second reason beyond the Panel feed: it's
-- the server-authoritative counterpart to stuff/client/invoker.lua. The client-side native
-- invoker protects against same-Lua-environment tampering, but structurally cannot protect
-- against a mod menu hooking the actual native dispatch below the Lua VM — a hooked client-side
-- GetEntityHealth lies to any client-side check the exact same way it lies to the player's own
-- game. This function reads the identical state server-side instead, via OneSync, which a
-- client-side mod menu cannot touch (different process). Any future check that needs to trust
-- a value should call this instead of relying on what the client reports about itself — this
-- file only exposes the trustworthy reads, it does not itself judge or report anything (no
-- Wails.Report calls here — that's deliberately out of scope for this file).

local LIVE_STATE_INTERVAL_MS = 2000

--- Reads one player's live, server-authoritative state via OneSync. Returns nil (instead of a
--- half-filled table) if their ped isn't valid yet (still loading/spawning) so a single bad
--- read can't corrupt the batch. Every native beyond the original core set is guarded with a
--- function-existence check — IsEntityDead/IsPedDeadOrDying already turned out to be
--- unregistered server-side despite being documented as available (confirmed empirically
--- against a real server, not assumed), so nothing here is assumed available without a guard;
--- an unavailable native just omits that one field instead of failing the whole read.
local function readPlayerState(playerId)
    local ped = GetPlayerPed(playerId)
    if not ped or ped == 0 then return nil end

    local coords = GetEntityCoords(ped)
    -- GetEntityHealth is ~0-200 with 100 being "dead" for peds, not 0 — normalize to 0-100.
    local health = math.max(0, GetEntityHealth(ped) - 100)

    local status = 'ON_FOOT'
    local inVehicle = type(IsPedInAnyVehicle) == 'function' and IsPedInAnyVehicle(ped, false)
    if health <= 0 then
        status = 'DEAD'
    elseif type(IsPedSwimming) == 'function' and IsPedSwimming(ped) then
        status = 'SWIMMING'
    elseif inVehicle then
        status = 'IN_VEHICLE'
    end

    local speed = nil
    if type(GetEntitySpeed) == 'function' then
        local ok, result = pcall(GetEntitySpeed, ped)
        if ok then speed = result end
    end

    local weapon = nil
    local ammo = nil
    if type(GetSelectedPedWeapon) == 'function' then
        local ok, weaponHash = pcall(GetSelectedPedWeapon, ped)
        if ok and weaponHash then
            weapon = tostring(weaponHash)
            if type(GetAmmoInPedWeapon) == 'function' then
                local ammoOk, ammoValue = pcall(GetAmmoInPedWeapon, ped, weaponHash)
                if ammoOk then ammo = ammoValue end
            end
        end
    end

    local vehicle = nil
    if inVehicle and type(GetVehiclePedIsIn) == 'function' then
        local ok, vehicleEntity = pcall(GetVehiclePedIsIn, ped, false)
        if ok and vehicleEntity and vehicleEntity ~= 0 then
            local modelOk, model = pcall(GetEntityModel, vehicleEntity)
            local vSpeedOk, vSpeed = pcall(GetEntitySpeed, vehicleEntity)
            local vHealthOk, vHealth = pcall(GetEntityHealth, vehicleEntity)
            vehicle = {
                model = modelOk and tostring(model) or nil,
                speed = vSpeedOk and vSpeed or nil,
                health = vHealthOk and vHealth or nil,
            }
        end
    end

    return {
        id = tonumber(playerId),
        license = GetPlayerIdentifierByType(playerId, 'license') or ('unknown:' .. playerId),
        name = GetPlayerName(playerId),
        ping = GetPlayerPing(playerId),
        health = health,
        armor = GetPedArmour(ped),
        heading = GetEntityHeading(ped),
        position = { x = coords.x, y = coords.y, z = coords.z },
        status = status,
        speed = speed,
        weapon = weapon,
        ammo = ammo,
        vehicle = vehicle,
    }
end

Wails.GetTrustedPlayerState = readPlayerState

local function broadcastLiveState()
    local connectedPlayers = GetPlayers()
    local players = {}
    for _, playerId in ipairs(connectedPlayers) do
        local ok, state = pcall(readPlayerState, playerId)
        if ok and state then
            table.insert(players, state)
        elseif not ok then
            -- readPlayerState threw (some native call failed) — logged so a dropped player is
            -- visible instead of just silently missing from the batch.
            print(('^1[Wails]^7 live-state: failed to read player %s: %s'):format(tostring(playerId), tostring(state)))
        end
        -- ok and not state means GetPlayerPed was 0 (still spawning) — expected, not logged.
    end

    local result = Wails.CallIngress(
        function(playersJson, requestId) Wails.Ingress():wailsSyncLiveState(playersJson, requestId) end,
        10000,
        json.encode(players)
    )
    if not result.ok then
        print(('^1[Wails]^7 Live-state broadcast failed: %s'):format(result.error or 'unknown error'))
    end
end

CreateThread(function()
    while true do
        Wait(LIVE_STATE_INTERVAL_MS)
        if Wails.Ingress and Wails.Ingress():wailsIsConnected() then
            broadcastLiveState()
        end
    end
end)
