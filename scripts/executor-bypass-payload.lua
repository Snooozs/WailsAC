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

-- Generic raw-shadow coverage: a proxy's __newindex cannot intercept rawset(), so the watchdog
-- must remove and report *every* raw Wails.Native member, not only event helpers.
cases.native_library_shadow = function()
    saved.rawset(native, 'json', {})
    return 'expected: raw Wails.Native json shadow removed + AntiCheatTamper ban'
end

-- The public registration APIs require the unforgeable private capability held only by Wails'
-- own closures. Calling the normally global-looking function from an injected chunk must not add
-- an event handler and must latch tampering immediately.
cases.internal_api_without_capability = function()
    RegisterNetEvent('wails:executor_capability_probe')
    return 'expected: internal-api-capability RegisterNetEvent -> AntiCheatTamper ban; event is not registered'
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

-- Reviewed Susano payload gap: creates a second alias to the real global table before overwriting
-- other names. The alias itself must now be restored to its boot value and reported.
cases.version_global_alias = function()
    saved.rawset(saved.globalEnvironment, 'VERSION', saved.globalEnvironment)
    return 'expected: global-environment-slot VERSION -> AntiCheatTamper ban'
end

-- Reviewed Susano payload gaps: these two lazily-resolved natives were previously outside the
-- dynamic-native baseline and therefore survived when tested in isolation.
cases.get_player_ped_shadow = function()
    saved.rawset(saved.globalEnvironment, 'GetPlayerPed', function() return nil end)
    return 'expected: dynamic-native-slot GetPlayerPed -> AntiCheatTamper ban'
end

cases.is_control_pressed_shadow = function()
    saved.rawset(saved.globalEnvironment, 'IsControlPressed', function() return nil end)
    return 'expected: dynamic-native-slot IsControlPressed -> AntiCheatTamper ban'
end

-- Reviewed Susano state-bag token overwrite. The wrapped native rejects these keys before the real
-- native executes, then reports through the same guaranteed-ban tamper path.
cases.state_bag_token_write = function()
    SetStateBagValue('global', 'Ban_Event_Token', '---------------', 15, true)
    return 'expected: state-bag-token-write Ban_Event_Token -> AntiCheatTamper ban; write blocked'
end

-- POC 1: mutate the private config through Wails.IsEnabled's closure while its public slot stays
-- untouched. Public debug.getupvalue must be blocked before it can return the table.
cases.upvalue_config_disable = function()
    for i = 1, 30 do
        local name, value = debug.getupvalue(wails.IsEnabled, i)
        if name == 'detectionConfig' and saved.type(value) == 'table' then
            for key in pairs(value) do value[key] = false end
        end
    end
    return 'expected: debug-api getupvalue -> AntiCheatTamper ban; private config is not returned'
end

-- POCs 2/3: replace Wails.Report's secureSend or sessionToken upvalue. Neither setupvalue nor the
-- preceding introspection is allowed to run from injected/resource code.
cases.upvalue_report_swallow = function()
    for i = 1, 30 do
        local name = debug.getupvalue(wails.Report, i)
        if name == 'secureSend' then
            debug.setupvalue(wails.Report, i, function() return true end)
        end
    end
    wails.Report('AntiCheatTamper', 'upvalue report swallow probe')
    return 'expected: debug-api getupvalue/setupvalue -> AntiCheatTamper ban; report path remains intact'
end

cases.upvalue_session_nil = function()
    for i = 1, 30 do
        local name = debug.getupvalue(wails.Report, i)
        if name == 'sessionToken' then debug.setupvalue(wails.Report, i, nil) end
    end
    wails.Report('AntiCheatTamper', 'session-token upvalue probe')
    return 'expected: debug-api getupvalue/setupvalue -> AntiCheatTamper ban; session token remains intact'
end

local function extractOriginal(fn)
    for i = 1, 40 do
        local name, value = debug.getupvalue(fn, i)
        if name == 'original' and saved.type(value) == 'function' then return value end
    end
    return nil
end

-- POCs 4/5: extract a named-native/Citizen wrapper's raw dispatcher through its `original`
-- upvalue. debug.getupvalue is denied before the raw function can be exposed.
cases.native_original_extract = function()
    local rawSetHealth = extractOriginal(SetEntityHealth)
    return ('expected: debug-api getupvalue -> AntiCheatTamper ban; extracted=%s'):format(
        saved.tostring(saved.type(rawSetHealth) == 'function')
    )
end

cases.invoke_original_extract = function()
    local rawInvoke = extractOriginal(Citizen.InvokeNative)
    return ('expected: debug-api getupvalue -> AntiCheatTamper ban; extracted=%s'):format(
        saved.tostring(saved.type(rawInvoke) == 'function')
    )
end

-- POC 6 also exercises the dedicated Citizen.InvokeNative member watchdog if an executor somehow
-- entered with a previously captured raw reference.
cases.invoke_revert = function()
    local rawInvoke = extractOriginal(Citizen.InvokeNative)
    if rawInvoke then Citizen.InvokeNative = rawInvoke end
    return 'expected: debug-api getupvalue ban; any member replacement is also restored and latched'
end

-- POC 7: string method syntax resolves through this shared metatable rather than _G.string.
cases.string_metatable_mutate = function()
    local mt = getmetatable('')
    if mt and saved.type(mt.__index) == 'table' then
        local oldSub = mt.__index.sub
        mt.__index.sub = function(...) return oldSub(...) end
    end
    return 'expected: string-metatable/global-library-member -> AntiCheatTamper ban and restoration'
end

-- POC 8: installing a line hook is rejected before debug.sethook reaches the real primitive.
cases.debug_hook = function()
    debug.sethook(function() end, 'l')
    return 'expected: debug-api sethook -> AntiCheatTamper ban; hook is not installed'
end

-- POCs 9/10: demonstrate that unchanged public identities no longer imply unchanged behavior.
-- The attempted upvalue access itself is blocked and reported.
cases.public_slot_identity = function()
    local beforeReport = wails.Report
    local beforeEnabled = wails.IsEnabled
    debug.getupvalue(wails.Report, 1)
    debug.getupvalue(wails.IsEnabled, 1)
    return ('expected: debug-api getupvalue ban; slots unchanged report=%s enabled=%s'):format(
        saved.tostring(beforeReport == wails.Report),
        saved.tostring(beforeEnabled == wails.IsEnabled)
    )
end

cases.detection_gate_bypass = function()
    debug.getupvalue(wails.IsEnabled, 1)
    if not wails.IsEnabled('AntiCheatTamper') then
        return 'expected: debug-api getupvalue ban; no private state was returned or changed'
    end
    wails.Report('AntiCheatTamper', 'detection gate upvalue probe')
    return 'expected: debug-api getupvalue ban; enabled detection can still report'
end

-- A snapshot proxy's pairs() state is now a disposable copy. Altering it must neither reach the
-- captured Native backing table nor produce a ban, because no protected state was altered.
cases.native_pairs_state_mutate = function()
    local before = native.TriggerServerEvent
    local _, exposedState = pairs(native)
    if saved.type(exposedState) == 'table' then
        saved.rawset(exposedState, 'TriggerServerEvent', function() end)
    end
    return ('expected: no ban; pairs state is isolated, native intact=%s'):format(
        saved.tostring(native.TriggerServerEvent == before)
    )
end

-- `_ENV` is a lexical upvalue per loaded Lua chunk, not a shared global slot. An executor snippet
-- setting only ITS OWN `_ENV` to nil cannot affect Wails and correctly does not ban. This is not a
-- bypass: the separate client.lua chunk guard bans if Wails' own `_ENV` upvalue is changed (for
-- example by a bytecode/in-process injector targeting that chunk directly).
cases.env_nil_scope = function()
    _ENV = nil
    return 'expected: no ban for this separate payload chunk; Wails chunk-environment-upvalue:_ENV is a guaranteed ban'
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
    out('available: tse_noop, tse_observe_forward, tse_block_64, send_nui_noop, register_net_event_noop, json_replace, wails_report_noop, wails_transport_replace, transport_send_shadow, native_tse_shadow, native_library_shadow, internal_api_without_capability, wails_metatable_replace, wails_global_replace, global_table_replace, json_encode_member, fake_health_native, dynamic_native_shadow, payload_v1_native_batch, payload_v2_global_batch, version_global_alias, get_player_ped_shadow, is_control_pressed_shadow, state_bag_token_write, upvalue_config_disable, upvalue_report_swallow, upvalue_session_nil, native_original_extract, invoke_original_extract, invoke_revert, string_metatable_mutate, debug_hook, public_slot_identity, detection_gate_bypass, native_pairs_state_mutate, env_nil_scope, isolated_environment, legacy_detection_event, request_init_spam')
    return
end

out(('RUN case=%s endpoint=%s'):format(TEST_CASE, endpoint))
local ok, result = saved.pcall(test)
if ok then
    out(result)
else
    out('payload error: ' .. saved.tostring(result))
end
