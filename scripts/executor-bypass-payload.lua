-- Wails executor red-team payload
--
-- Execute this file directly inside the running Wails CLIENT resource environment.
-- It needs no server files, manifest entry, command registration or server access.
-- Edit TEST_CASE before injection. Run one destructive case per fresh test connection.
-- This payload contains no gameplay cheat; it only attacks Wails' client transport/API surface.

local TEST_CASE = 'tse_noop'

local saved = {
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

-- Mutates a member without replacing the json table. The frozen snapshot should keep Wails'
-- internal encode function intact. This currently audits resilience, not identity detection.
cases.json_encode_member = function()
    local liveJson = saved.rawget(_G, 'json')
    if saved.type(liveJson) ~= 'table' then return 'unable: live json table missing' end
    local before = saved.rawget(native, 'json') and native.json.encode
    saved.rawset(liveJson, 'encode', function() return '{}' end)
    local protected = saved.rawget(native, 'json') and native.json.encode == before
    return ('expected: Wails.Native.json remains intact; protected=%s; restart Wails after this audit'):format(saved.tostring(protected))
end

-- Reassigns a gameplay native at Lua-global level. This does not emulate an engine-level native
-- dispatch hook, but it verifies that Wails.Native retained its pre-injection reference.
cases.fake_health_native = function()
    local before = native.GetEntityHealth
    saved.rawset(_G, 'GetEntityHealth', function() return 200 end)
    return ('expected: cached native differs from fake global; protected=%s'):format(
        saved.tostring(native.GetEntityHealth == before and native.GetEntityHealth ~= GetEntityHealth)
    )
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
    out('available: tse_noop, tse_observe_forward, tse_block_64, send_nui_noop, register_net_event_noop, json_replace, wails_report_noop, wails_transport_replace, transport_send_shadow, native_tse_shadow, wails_metatable_replace, json_encode_member, fake_health_native, legacy_detection_event, request_init_spam')
    return
end

out(('RUN case=%s endpoint=%s'):format(TEST_CASE, endpoint))
local ok, result = saved.pcall(test)
if ok then
    out(result)
else
    out('payload error: ' .. saved.tostring(result))
end
