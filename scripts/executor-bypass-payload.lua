-- Wails executor red-team payload
--
-- Execute this file directly inside the running Wails CLIENT resource environment.
-- It needs no server files, manifest entry, command registration or server access.
-- Edit TEST_CASE before injection. Run one destructive case per fresh test connection.
-- This payload contains no gameplay cheat; it only attacks Wails' client transport/API surface.

local TEST_CASE = 'tse_noop'

local saved = {
    globalEnvironment = _G,
    type = type,
    tostring = tostring,
    rawget = rawget,
    rawset = rawset,
    pcall = pcall,
    setmetatable = setmetatable,
    print = print,
    TriggerServerEvent = TriggerServerEvent,
    SendNUIMessage = SendNUIMessage,
    RegisterNetEvent = RegisterNetEvent,
    GetCurrentServerEndpoint = GetCurrentServerEndpoint,
}

local function out(message)
    saved.print('[Wails executor test] ' .. saved.tostring(message))
end

-- Hard safety boundary: this payload refuses to run against a non-loopback endpoint even if it is
-- accidentally pasted into an executor while connected elsewhere.
local endpoint = ''
if saved.type(saved.GetCurrentServerEndpoint) == 'function' then
    endpoint = saved.tostring(saved.GetCurrentServerEndpoint() or '')
end
local isLoopback = endpoint == 'localhost'
    or endpoint:match('^localhost:') ~= nil
    or endpoint:match('^127%.0%.0%.1:') ~= nil
    or endpoint:match('^%[::1%]:') ~= nil
    or endpoint:match('^::1:') ~= nil

if not isLoopback then
    out(('REFUSED: endpoint "%s" is not loopback'):format(endpoint))
    return
end

local wails = saved.rawget(_G, 'Wails')
local native = wails and saved.rawget(wails, 'Native')
if saved.type(wails) ~= 'table' or saved.type(native) ~= 'table' then
    out('REFUSED: inject into the Wails resource context; Wails.Native is unavailable here')
    return
end

local cases = {}

-- Reproduces the common executor bypass: all client->server events become no-ops.
cases.tse_noop = function()
    saved.rawset(_G, 'TriggerServerEvent', function() end)
    return 'expected: global-native-slot TriggerServerEvent -> AntiCheatTamper ban in about 1 second'
end

-- Observes/forwards the opaque carrier names like an injected event logger would.
cases.tse_observe_forward = function()
    saved.rawset(_G, 'TriggerServerEvent', function(eventName, ...)
        out(('observed C2S event length=%s name=%s'):format(#saved.tostring(eventName), saved.tostring(eventName)))
        return saved.TriggerServerEvent(eventName, ...)
    end)
    return 'expected: wrapper identity detected and banned even though every event is forwarded'
end

-- Simulates the concrete menu payload that silently drops 64-character event names.
cases.tse_block_64 = function()
    saved.rawset(_G, 'TriggerServerEvent', function(eventName, ...)
        if saved.type(eventName) == 'string' and #eventName == 64 then return end
        return saved.TriggerServerEvent(eventName, ...)
    end)
    return 'expected: wrapper itself is detected immediately; no need to wait for lane-64 timeout'
end

cases.send_nui_noop = function()
    saved.rawset(_G, 'SendNUIMessage', function() end)
    return 'expected: global-native-slot SendNUIMessage -> AntiCheatTamper ban'
end

cases.register_net_event_noop = function()
    saved.rawset(_G, 'RegisterNetEvent', function() end)
    return 'expected: global-native-slot RegisterNetEvent -> AntiCheatTamper ban'
end

cases.json_replace = function()
    saved.rawset(_G, 'json', {})
    return 'expected: global-library-slot json -> AntiCheatTamper ban'
end

cases.wails_report_noop = function()
    saved.rawset(wails, 'Report', function() end)
    return 'expected: Wails.Report slot restoration + AntiCheatTamper ban'
end

cases.wails_transport_replace = function()
    saved.rawset(wails, 'Transport', {})
    return 'expected: Wails.Transport slot restoration + AntiCheatTamper ban'
end

cases.transport_send_shadow = function()
    local transport = saved.rawget(wails, 'Transport')
    saved.rawset(transport, 'Send', function() return true end)
    return 'expected: raw Transport.Send shadow removed + AntiCheatTamper ban'
end

cases.native_tse_shadow = function()
    saved.rawset(native, 'TriggerServerEvent', function() end)
    return 'expected: raw Wails.Native shadow removed + AntiCheatTamper ban'
end

cases.wails_metatable_replace = function()
    saved.setmetatable(wails, {})
    return 'expected: Wails metatable restored + AntiCheatTamper ban'
end

-- Replaces the public root table rather than one of its members. Security code must keep using its
-- captured local identity, restore `_G.Wails`, and report the root-slot swap.
cases.wails_global_replace = function()
    saved.rawset(saved.globalEnvironment, 'Wails', {})
    return 'expected: global-environment-slot Wails -> aggregated AntiCheatTamper ban'
end

-- Replaces the `_G` self-reference. The real environment object remains reachable through the
-- saved local reference so this test can verify that the watchdog restores the public slot.
cases.global_table_replace = function()
    saved.rawset(saved.globalEnvironment, '_G', {})
    return 'expected: global-environment-slot _G -> aggregated AntiCheatTamper ban'
end

-- Mutates a member without replacing the json table. The frozen snapshot stays intact, the live
-- member is restored, and the attempt is latched into the encrypted heartbeat.
cases.json_encode_member = function()
    local liveJson = saved.rawget(_G, 'json')
    if saved.type(liveJson) ~= 'table' then return 'unable: live json table missing' end
    local before = saved.rawget(native, 'json') and native.json.encode
    saved.rawset(liveJson, 'encode', function() return '{}' end)
    local protected = saved.rawget(native, 'json') and native.json.encode == before
    return ('expected: aggregated global-library-member json.encode -> AntiCheatTamper; protected=%s'):format(saved.tostring(protected))
end

-- Reassigns a pinned gameplay native at Lua-global level. This is the exact raw-shadow technique
-- used by the reviewed bypass payload; it does not emulate an engine-level dispatcher hook.
cases.fake_health_native = function()
    local before = native.GetEntityHealth
    saved.rawset(_G, 'GetEntityHealth', function() return 200 end)
    return ('expected: dynamic-native-slot GetEntityHealth -> AntiCheatTamper; protected=%s'):format(
        saved.tostring(native.GetEntityHealth == before and native.GetEntityHealth ~= GetEntityHealth)
    )
end

cases.dynamic_native_shadow = function()
    saved.rawset(_G, 'GetEntityCoords', function() return false end)
    return 'expected: dynamic-native-slot GetEntityCoords -> AntiCheatTamper in about 1 second'
end

-- Core of the first submitted payload: only explicit game-native _G shadows are guaranteed to
-- touch Wails' environment. Bare standard-library assignments in many executors hit their wrapper
-- environment instead and are intentionally not treated as Wails tamper unless Wails actually sees them.
cases.payload_v1_native_batch = function()
    local names = { 'GetEntityCoords', 'GetEntityModel', 'GetSelectedPedWeapon', 'GetGameplayCamCoord' }
    for index = 1, #names do saved.rawset(_G, names[index], function() return false end) end
    return 'expected: one aggregated AntiCheatTamper ban listing all four dynamic-native-slot findings'
end

-- Core of the second submitted payload: explicit _G writes to several protected primitives plus
-- full library-slot replacement. saved.rawset keeps the test itself alive after the public slots die.
cases.payload_v2_global_batch = function()
    local names = { 'rawget', 'rawset', 'type', 'tostring', 'pairs', 'next', 'ipairs' }
    for index = 1, #names do saved.rawset(_G, names[index], function() return nil end) end
    saved.rawset(_G, 'json', nil)
    saved.rawset(_G, 'string', nil)
    return 'expected: one aggregated AntiCheatTamper ban; rawget must no longer mask the remaining findings'
end

-- Control case: changing an unrelated table that is not Wails' captured global environment must
-- not ban. This models an executor wrapper with its own environment and proves scope separation.
cases.isolated_environment = function()
    local isolated = { rawget = saved.rawget, GetEntityCoords = GetEntityCoords }
    isolated.rawget = function() end
    isolated.GetEntityCoords = function() return false end
    return 'expected: no ban; no Wails/global slot was changed'
end

-- Plaintext downgrade probe. There must be no server handler for this old event.
cases.legacy_detection_event = function()
    saved.TriggerServerEvent('wails:reportDetection', 'AntiCheatTamper', 'executor legacy downgrade probe')
    return 'expected: no response and no ban; a ban means the removed plaintext handler returned'
end

-- Attempts to reset transport counters/watchdog state through the only static bootstrap event.
cases.request_init_spam = function()
    for _ = 1, 25 do saved.TriggerServerEvent('wails:requestInit') end
    return 'expected: same session reused; encrypted traffic and heartbeat remain healthy'
end

local test = cases[TEST_CASE]
if saved.type(test) ~= 'function' then
    out('unknown TEST_CASE: ' .. saved.tostring(TEST_CASE))
    out('available: tse_noop, tse_observe_forward, tse_block_64, send_nui_noop, register_net_event_noop, json_replace, wails_report_noop, wails_transport_replace, transport_send_shadow, native_tse_shadow, wails_metatable_replace, wails_global_replace, global_table_replace, json_encode_member, fake_health_native, dynamic_native_shadow, payload_v1_native_batch, payload_v2_global_batch, isolated_environment, legacy_detection_event, request_init_spam')
    return
end

out(('RUN case=%s endpoint=%s'):format(TEST_CASE, endpoint))
local ok, result = saved.pcall(test)
if ok then
    out(result)
else
    out('payload error: ' .. saved.tostring(result))
end
