-- Development bridge: lets a local agent run Lua in this client and read its state.
--
-- This is remote code execution into the game by design. It is gated three ways: the resource is
-- never shipped, it refuses to start without an explicit server convar, and the loopback server it
-- talks to requires a shared token. On a Wails-protected test server the account doing the testing
-- must be in a Panel Bypass group (see README), or the anticheat will correctly treat this as
-- what it looks like.

if IsDuplicityVersion() then return end

if GetConvar('wails_testbridge_enabled', '0') ~= '1' then
    print('[wails_testbridge] disabled (set wails_testbridge_enabled to 1 on the server to enable)')
    return
end

local bridgePort = tonumber(GetConvar('wails_testbridge_port', '0')) or 0
local bridgeToken = GetConvar('wails_testbridge_token', '')
if bridgePort <= 0 or bridgePort > 65535 or #bridgeToken < 8 then
    print('[wails_testbridge] missing or invalid wails_testbridge_port / wails_testbridge_token')
    return
end

print(('[wails_testbridge] ACTIVE - a local agent can execute Lua in this client (port %d)'):format(bridgePort))

local function currentState()
    local ped = PlayerPedId()
    local coords = GetEntityCoords(ped)
    local vehicle = GetVehiclePedIsIn(ped, false)
    return {
        serverId = GetPlayerServerId(PlayerId()),
        ped = ped,
        coords = { x = coords.x, y = coords.y, z = coords.z },
        heading = GetEntityHeading(ped),
        health = GetEntityHealth(ped),
        armour = GetPedArmour(ped),
        inVehicle = vehicle ~= 0,
        vehicleModel = vehicle ~= 0 and GetEntityModel(vehicle) or nil,
        resourceCount = GetNumResources(),
        gameTimer = GetGameTimer(),
    }
end

RegisterNUICallback('bridge_hello', function(_, cb)
    cb({
        serverId = GetPlayerServerId(PlayerId()),
        endpoint = GetCurrentServerEndpoint() or 'unknown',
    })
end)

RegisterNUICallback('bridge_command', function(command, cb)
    if type(command) ~= 'table' or type(command.kind) ~= 'string' then
        cb({ ok = false, error = 'invalid_command' })
        return
    end

    if command.kind == 'state' then
        local ok, state = pcall(currentState)
        cb(ok and { ok = true, value = state } or { ok = false, error = tostring(state) })
        return
    end

    if command.kind ~= 'exec' then
        cb({ ok = false, error = 'unknown_kind' })
        return
    end

    local chunk, compileError = load(command.body, '@@testbridge', 't')
    if not chunk then
        cb({ ok = false, error = 'compile_error: ' .. tostring(compileError) })
        return
    end
    local ok, value = pcall(chunk)
    if not ok then
        cb({ ok = false, error = 'runtime_error: ' .. tostring(value) })
        return
    end
    -- Only values the NUI layer can serialise come back; anything else is described instead.
    local valueType = type(value)
    if valueType == 'function' or valueType == 'userdata' or valueType == 'thread' then
        cb({ ok = true, value = ('<%s>'):format(valueType) })
        return
    end
    cb({ ok = true, value = value })
end)

CreateThread(function()
    -- The NUI page is only reachable once the frame exists; a short wait avoids a lost first config.
    Wait(1000)
    SendNUIMessage({ type = 'bridge_config', port = bridgePort, token = bridgeToken })
end)
