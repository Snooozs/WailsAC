local isServer = IsDuplicityVersion()
local lastObservation = {}

-- Every managed resource loads this file before its own scripts. Keep the public FiveM event API
-- compatible and switch it in two phases: the original route stays live while the Wails session is
-- bootstrapping, then every call requires its exact authenticated intent. Holding framework start
-- traffic until the later ready milestone deadlocks FiveM on "Awaiting scripts". Local server
-- TriggerEvent calls keep their normal source=0 path and are deliberately not gated.
local currentResourceName = GetCurrentResourceName()
local originalAddEventHandler = AddEventHandler
local originalRemoveEventHandler = RemoveEventHandler
local originalRegisterNetEvent = RegisterNetEvent
local originalRegisterServerEvent = RegisterServerEvent
local originalTriggerEvent = TriggerEvent
local originalTriggerServerEvent = TriggerServerEvent
local originalTriggerLatentServerEvent = TriggerLatentServerEvent
local originalGetInvokingResource = GetInvokingResource
local originalRawget = rawget
local originalPcall = pcall
local originalError = error
local originalType = type
local originalTostring = tostring
local originalDebugGetInfo = originalType(debug) == 'table' and debug.getinfo or nil
local originalStringSub = string.sub
local originalStringGsub = string.gsub
local originalStringFind = string.find
local originalStringLower = string.lower
local originalMathFloor = math.floor
local originalTablePack = table.pack
local originalTableUnpack = table.unpack
local originalSelect = select
local originalGetGameTimer = GetGameTimer
local originalCreateThread = CreateThread
local originalWait = Wait
local originalCitizenCreateThreadNow = originalType(Citizen) == 'table' and Citizen.CreateThreadNow or nil
local originalGetConvar = GetConvar
local originalPerformHttpRequest = PerformHttpRequest
local originalGetNumResourceMetadata = GetNumResourceMetadata
local originalGetResourceMetadata = GetResourceMetadata
local originalGetResourceState = GetResourceState
local originalRegisterNuiCallback = RegisterNuiCallback

-- FiveM starts a resource's NUI page while its manifest scripts are still being initialized.
-- Because this installed hook is deliberately the first client script, the ESX multicharacter
-- page can issue its one-shot `nuiReady` request before client/main.lua has registered the real
-- callback. FiveM then returns an empty response, fetchNui().json() rejects, and ESX waits forever
-- on a readiness flag that can no longer be set. A pending NUI response can itself keep FiveM's
-- script-initialization batch open, so acknowledge the browser immediately with valid JSON and
-- replay only the body into ESX's callback once it exists. This is local NUI bootstrap
-- compatibility; it does not bypass client-to-server authorization or the installed whitelist.
if not isServer
    and originalStringLower(currentResourceName or '') == 'esx_multicharacter'
    and originalType(originalRegisterNuiCallback) == 'function'
    and originalType(originalGetNumResourceMetadata) == 'function'
then
    local uiCountOk, uiCount = originalPcall(
        originalGetNumResourceMetadata,
        currentResourceName,
        'ui_page'
    )
    if uiCountOk and originalType(uiCount) == 'number' and uiCount > 0 then
        local targetNuiReadyCallback = nil
        local pendingNuiReady = {}
        local pendingNuiReadyCount = 0

        originalRegisterNuiCallback('nuiReady', function(body, respond)
            if originalType(targetNuiReadyCallback) == 'function' then
                return targetNuiReadyCallback(body, respond)
            end
            if pendingNuiReadyCount >= 8 then
                originalPcall(respond, { ok = false, error = 'nui_ready_pending_overflow' })
                return nil
            end
            pendingNuiReadyCount = pendingNuiReadyCount + 1
            pendingNuiReady[pendingNuiReadyCount] = body
            originalPcall(respond, 1)
            return nil
        end)

        RegisterNuiCallback = function(callbackType, callback)
            if callbackType ~= 'nuiReady' or originalType(callback) ~= 'function' then
                return originalRegisterNuiCallback(callbackType, callback)
            end
            targetNuiReadyCallback = callback
            local queued = pendingNuiReady
            local queuedCount = pendingNuiReadyCount
            pendingNuiReady = {}
            pendingNuiReadyCount = 0
            for index = 1, queuedCount do
                -- The browser request was already completed above. The real callback only needs
                -- to set ESX's local readiness flag; its response is intentionally discarded.
                originalPcall(callback, queued[index], function() end)
            end
            return nil
        end
    end
end

-- Cfx marks a resource as `started` before every queued client chunk has necessarily reached its
-- export declarations. Treating GetResourceState('Wails') as export readiness made every injected
-- manifest synchronously resolve an event-backed export while Wails was still initializing and
-- could keep the whole client batch on "Awaiting scripts". The client therefore uses an explicit
-- local handshake emitted only after Wails registered the installer exports. The server keeps its
-- ordinary resource-state lifecycle because its dependency order is synchronous.
local installedRuntimeProbeEvent = '__cfx_internal:wails:installed-runtime-probe'
local installedRuntimeReadyEvent = '__cfx_internal:wails:installed-runtime-ready'
local wailsProviderExportsReady = false
local targetRuntimeBootstrapComplete = isServer
local wailsRuntimeExportsReady = false
if isServer then
    wailsRuntimeExportsReady = originalType(originalGetResourceState) ~= 'function'
    if not wailsRuntimeExportsReady then
        local stateOk, state = originalPcall(originalGetResourceState, 'Wails')
        wailsRuntimeExportsReady = stateOk and state == 'started'
    end
end
local wailsRuntimeStartedOnce = wailsRuntimeExportsReady
local function refreshInstalledRuntimeReadiness()
    if isServer or wailsProviderExportsReady and targetRuntimeBootstrapComplete then
        wailsRuntimeExportsReady = true
        wailsRuntimeStartedOnce = true
    end
end
if originalType(originalAddEventHandler) == 'function' then
    local startEventName = isServer and 'onServerResourceStart' or 'onClientResourceStart'
    local stopEventName = isServer and 'onServerResourceStop' or 'onClientResourceStop'
    if not isServer then
        originalAddEventHandler(installedRuntimeReadyEvent, function()
            local invokingOk, invokingResource = originalPcall(originalGetInvokingResource)
            if not invokingOk or invokingResource ~= 'Wails' then return end
            wailsProviderExportsReady = true
            refreshInstalledRuntimeReadiness()
        end)
    end
    originalAddEventHandler(startEventName, function(startedResource)
        if isServer and startedResource == 'Wails' then
            wailsRuntimeExportsReady = true
            wailsRuntimeStartedOnce = true
            return
        end
        if startedResource == currentResourceName then
            if isServer and originalType(originalGetResourceState) == 'function' then
                local stateOk, state = originalPcall(originalGetResourceState, 'Wails')
                if stateOk and state == 'started' then
                    wailsRuntimeExportsReady = true
                    wailsRuntimeStartedOnce = true
                end
            elseif not isServer and originalType(originalCreateThread) == 'function'
                and originalType(originalWait) == 'function'
            then
                -- This handler was prepended before the target's own lifecycle handlers. Defer
                -- one scheduler turn so those handlers retain native bootstrap semantics too.
                originalCreateThread(function()
                    originalWait(0)
                    targetRuntimeBootstrapComplete = true
                    refreshInstalledRuntimeReadiness()
                end)
            elseif not isServer then
                -- Deterministic non-FiveM/test runtimes do not provide scheduler primitives.
                targetRuntimeBootstrapComplete = true
                refreshInstalledRuntimeReadiness()
            end
        end
    end)
    originalAddEventHandler(stopEventName, function(stoppedResource)
        if stoppedResource == 'Wails' then
            wailsProviderExportsReady = false
            wailsRuntimeExportsReady = false
        end
    end)
elseif not isServer then
    -- A deterministic unit runtime without Cfx's lifecycle API cannot participate in the
    -- handshake; keep those isolated compatibility vectors on their historical strict path.
    wailsProviderExportsReady = true
    targetRuntimeBootstrapComplete = true
    refreshInstalledRuntimeReadiness()
end
if not isServer and originalType(originalTriggerEvent) == 'function' then
    -- Race-free in both directions: an already-ready Wails answers this probe; a Wails client
    -- still executing its chunk broadcasts the same ready event when its exports become callable.
    originalPcall(originalTriggerEvent, installedRuntimeProbeEvent, currentResourceName)
end

local function wailsRuntimeBootstrapPending()
    return not wailsRuntimeExportsReady and not wailsRuntimeStartedOnce
end

local function validEventName(eventName)
    return type(eventName) == 'string'
        and #eventName >= 1
        and #eventName <= 160
        and eventName:find('[%z\r\n]') == nil
end

-- Keep FiveM's bootstrap/control-plane events on their native route. WaveShield excludes these
-- exact events and prefixes as well; protecting them can stop map/session initialization before
-- the player's framework has reached a state where protected business events can be authorized.
local ignoredEventExact = {
    ['onResourceStarting'] = true,
    ['mumbleDisconnected'] = true,
    ['entityDamaged'] = true,
    ['onClientResourceStart'] = true,
    ['onResourceStop'] = true,
    ['gameEventTriggered'] = true,
    ['onClientResourceStop'] = true,
    ['populationPedCreating'] = true,
    ['mumbleConnected'] = true,
    ['onServerResourceStart'] = true,
    ['onServerResourceStop'] = true,
    ['onResourceListRefresh'] = true,
    ['playerConnecting'] = true,
    ['playerDropped'] = true,
    ['playerJoining'] = true,
    ['rconCommand'] = true,
    ['weaponDamageEvent'] = true,
    ['vehicleComponentControlEvent'] = true,
    ['ptFxEvent'] = true,
    ['removeAllWeaponsEvent'] = true,
    ['removeWeaponEvent'] = true,
    ['startProjectileEvent'] = true,
    ['giveWeaponEvent'] = true,
    ['clearPedTasksEvent'] = true,
    ['fireEvent'] = true,
    ['respawnPlayerPedEvent'] = true,
    ['explosionEvent'] = true,
    ['entityCreated'] = true,
    ['entityCreating'] = true,
    ['entityRemoved'] = true,
    ['playerEnteredScope'] = true,
    ['playerLeftScope'] = true,
    ['hostingSession'] = true,
    ['hostedSession'] = true,
    ['sessionHostResult'] = true,
    ['getMapDirectives'] = true,
    ['playerSpawned'] = true,
    ['onClientMapStart'] = true,
    ['onClientMapStop'] = true,
    ['onClientGameTypeStart'] = true,
    ['onClientGameTypeStop'] = true,
    ['onMapStart'] = true,
    ['onMapStop'] = true,
    ['onGameTypeStart'] = true,
    ['onGameTypeStop'] = true,
    ['CEvent'] = true,
}
local ignoredEventPrefixes = {
    '__wails_clientloader:',
    '__cfx_internal:',
    '__cfx_nui:',
    'txaLogger:',
    'txsv:',
    'baseevents:',
    'mapmanager:',
    'pmc__callback_retval:',
    '_WS:webrtc:',
}

-- ox_lib/esx_lib callbacks are a two-event protocol: a library-owned validation event followed by
-- a dynamically named __ox_cb_/__xLib_cb_ route. Static callsite inventory cannot represent the
-- second half. Preserve the complete native protocol only in VMs whose manifest explicitly loads
-- the trusted Lua framework in this VM's client/server lane (or in the framework resource itself);
-- unrelated resources and opposite-side metadata retain Wails authorization for the same names.
local trustedOxCallbackProtocol = originalStringLower(currentResourceName or '') == 'ox_lib'
local trustedXlibCallbackProtocol = originalStringLower(currentResourceName or '') == 'es_extended'
    or originalStringLower(currentResourceName or '') == 'esx_lib'
if originalType(originalGetNumResourceMetadata) == 'function'
    and originalType(originalGetResourceMetadata) == 'function'
then
    local metadataKeys = isServer
        and { 'server_script', 'shared_script' }
        or { 'client_script', 'shared_script' }
    for keyIndex = 1, #metadataKeys do
        local metadataKey = metadataKeys[keyIndex]
        local countOk, count = originalPcall(
            originalGetNumResourceMetadata,
            currentResourceName,
            metadataKey
        )
        if countOk and originalType(count) == 'number' and count == originalMathFloor(count)
            and count >= 0 and count <= 1024
        then
            for index = 0, count - 1 do
                local valueOk, value = originalPcall(
                    originalGetResourceMetadata,
                    currentResourceName,
                    metadataKey,
                    index
                )
                if valueOk and originalType(value) == 'string' then
                    local normalized = originalStringLower(originalStringGsub(value, '\\', '/'))
                    if normalized == '@ox_lib/init.lua' then trustedOxCallbackProtocol = true end
                    if normalized == '@esx_lib/imports.lua' then
                        trustedXlibCallbackProtocol = true
                    end
                end
            end
        end
    end
end

local function isTrustedFrameworkCallbackEvent(eventName)
    if not validEventName(eventName) then return false end
    local normalized = originalStringLower(eventName)
    local trustedSources = nil
    if trustedOxCallbackProtocol and (
        normalized == 'ox_lib:validatecallback'
        or originalStringSub(normalized, 1, 8) == '__ox_cb_'
    ) then
        trustedSources = {
            ['@ox_lib/imports/callback/client.lua'] = true,
            ['@ox_lib/imports/callback/server.lua'] = true,
        }
        if normalized == 'ox_lib:validatecallback' then
            trustedSources['@ox_lib/resource/callbacks/shared.lua'] = true
        end
    elseif trustedXlibCallbackProtocol and (
        normalized == 'xlib:validatecallback'
        or originalStringSub(normalized, 1, 10) == '__xlib_cb_'
    ) then
        trustedSources = {
            ['@esx_lib/imports/callback/client.lua'] = true,
            ['@esx_lib/imports/callback/server.lua'] = true,
        }
        if normalized == 'xlib:validatecallback' then
            trustedSources['@esx_lib/resource/callback/shared.lua'] = true
        end
    end
    if not trustedSources or originalType(originalDebugGetInfo) ~= 'function' then return false end
    for level = 3, 16 do
        local info = originalDebugGetInfo(level, 'S')
        if not info then break end
        local sourceName = info.short_src or info.source
        if originalType(sourceName) == 'string' then
            sourceName = originalStringGsub(sourceName, '\\', '/')
            if originalStringSub(sourceName, 1, 2) == '@@' then
                sourceName = originalStringSub(sourceName, 2)
            end
            sourceName = originalStringLower(sourceName)
            if trustedSources[sourceName] == true then return true end
        end
    end
    return false
end

-- Cfx exports are resolved over the local event bus. Keep this separate from
-- ignoredEventPrefixes: those prefixes are also consulted by the network-event wrappers, while
-- an export lookup must bypass only the client-local TriggerEvent callsite guard.
local function isCfxLocalExportEvent(eventName)
    return validEventName(eventName)
        and originalStringSub(eventName, 1, 13) == '__cfx_export_'
end

local function isIgnoredEvent(eventName)
    if not validEventName(eventName) then return false end
    if ignoredEventExact[eventName] == true or isTrustedFrameworkCallbackEvent(eventName) then return true end
    for index = 1, #ignoredEventPrefixes do
        local prefix = ignoredEventPrefixes[index]
        if originalStringSub(eventName, 1, #prefix) == prefix then return true end
    end
    if not wailsRuntimeExportsReady then return false end
    local configuredIgnored = false
    originalPcall(function()
        configuredIgnored = exports.Wails:IsInstalledEventIgnored(eventName) == true
    end)
    if configuredIgnored then return true end
    return false
end

-- Framework callback systems multiplex many business actions over one Cfx event. Bind the
-- concrete callback name as a route discriminator; authorizing esx:triggerServerCallback alone
-- must never authorize every ESX callback. Unknown transports remain ordinary events.
local function installedRpcName(eventName, ...)
    if not validEventName(eventName) then return nil end
    local normalized = originalStringLower(eventName)
    local isRpcTransport = normalized == 'esx:triggerservercallback'
        or normalized == 'qbcore:server:triggercallback'
        or normalized == 'ox_lib:validatecallback'
    if not isRpcTransport then return nil end
    local name = originalSelect(1, ...)
    if originalType(name) ~= 'string' or #name < 1 or #name > 160
        or originalStringFind(name, '[%z\r\n]') ~= nil
    then
        return false
    end
    return name
end

if isServer then
    local networkEvents = {}
    local protectedEventCallbacks = {}
    local protectedEventCallbacksDirty = {}
    local protectedEventDispatchers = {}
    local protectedHandlerEntries = {}
    local nextProtectedHandlerHandle = -1

    local function describePayload(...)
        local packed = originalTablePack(...)
        local seen = {}
        local bytes = 0
        local maxDepth = 0
        local valid = packed.n <= 32
        local function visit(value, depth)
            if not valid then return end
            if depth > 6 then valid = false return end
            if depth > maxDepth then maxDepth = depth end
            local valueType = type(value)
            if valueType == 'nil' or valueType == 'boolean' then
                bytes = bytes + 1
            elseif valueType == 'number' then
                if value ~= value or value == math.huge or value == -math.huge then valid = false return end
                bytes = bytes + 8
            elseif valueType == 'string' then
                bytes = bytes + #value
            elseif valueType == 'vector2' or valueType == 'vector3' or valueType == 'vector4' then
                bytes = bytes + 32
            elseif valueType == 'table' then
                if seen[value] then valid = false return end
                seen[value] = true
                local count = 0
                for key, child in pairs(value) do
                    count = count + 1
                    if count > 256 then valid = false break end
                    visit(key, depth + 1)
                    visit(child, depth + 1)
                    if bytes > 65536 then valid = false break end
                end
                seen[value] = nil
            else
                valid = false
            end
            if bytes > 65536 then valid = false end
        end
        for index = 1, packed.n do visit(packed[index], 1) end
        return { count = packed.n, bytes = bytes, depth = maxDepth, valid = valid }
    end

    local function dispatchProtectedEvent(eventName, ...)
        local sender = tonumber(source)
        if sender and sender > 0 and networkEvents[eventName] == true
            and not isIgnoredEvent(eventName)
        then
            local allowed = false
            local payload = describePayload(...)
            payload.rpcName = installedRpcName(eventName, ...)
            originalPcall(function()
                allowed = exports.Wails:ConsumeInstalledServerEvent(
                    eventName,
                    sender,
                    'lua',
                    payload
                ) == true
            end)
            -- This dispatcher is invoked once for every real Cfx event delivery. Authorizing
            -- here (rather than in each sibling handler with a same-tick cache) means a replay
            -- in the same scheduler tick still needs and consumes its own intent.
            if not allowed then return nil end
        end

        local callbacks = protectedEventCallbacks[eventName]
        if type(callbacks) ~= 'table' then return nil end
        if protectedEventCallbacksDirty[eventName] == true then
            local activeCallbacks = {}
            for index = 1, #callbacks do
                local entry = callbacks[index]
                if type(entry) == 'table' and entry.active == true then
                    activeCallbacks[#activeCallbacks + 1] = entry
                end
            end
            callbacks = activeCallbacks
            protectedEventCallbacks[eventName] = callbacks
            protectedEventCallbacksDirty[eventName] = nil
        end

        local packedArgs = originalTablePack(...)
        local callbackCount = #callbacks
        for index = 1, callbackCount do
            local entry = callbacks[index]
            if entry.active == true then
                local callback = entry.callback
                if type(originalCitizenCreateThreadNow) == 'function' then
                    -- FiveM's native event routine starts every registered handler in its own
                    -- CreateThreadNow coroutine. Preserve that yield/error isolation after the
                    -- one-per-dispatch authorization step instead of serializing siblings here.
                    originalCitizenCreateThreadNow(function()
                        callback(originalTableUnpack(packedArgs, 1, packedArgs.n))
                    end, 'event ' .. eventName .. ' [wails-installed-dispatch]')
                else
                    -- Non-FiveM test/fallback runtimes may not expose the scheduler primitive.
                    callback(originalTableUnpack(packedArgs, 1, packedArgs.n))
                end
            end
        end
        return nil
    end

    local function ensureProtectedDispatcher(eventName)
        if protectedEventDispatchers[eventName] ~= nil then return true end
        if type(originalAddEventHandler) ~= 'function' then return false end
        protectedEventDispatchers[eventName] = true
        local ok, registration = originalPcall(
            originalAddEventHandler,
            eventName,
            function(...) return dispatchProtectedEvent(eventName, ...) end
        )
        if not ok then
            protectedEventDispatchers[eventName] = nil
            originalError(registration, 0)
        end
        protectedEventDispatchers[eventName] = registration or true
        return true
    end

    local function addProtectedEventHandler(eventName, callback)
        if type(callback) ~= 'function' then
            return originalAddEventHandler(eventName, callback)
        end
        if not ensureProtectedDispatcher(eventName) then return nil end
        local handle = { key = nextProtectedHandlerHandle, name = eventName }
        nextProtectedHandlerHandle = nextProtectedHandlerHandle - 1
        local entry = { active = true, callback = callback, eventName = eventName, handle = handle }
        local callbacks = protectedEventCallbacks[eventName]
        if type(callbacks) ~= 'table' then
            callbacks = {}
            protectedEventCallbacks[eventName] = callbacks
        end
        callbacks[#callbacks + 1] = entry
        protectedHandlerEntries[handle] = entry
        return handle
    end

    if type(originalAddEventHandler) == 'function' then
        AddEventHandler = function(eventName, callback)
            if not validEventName(eventName) or isIgnoredEvent(eventName) then
                return originalAddEventHandler(eventName, callback)
            end
            return addProtectedEventHandler(eventName, callback)
        end
    end

    if type(originalRemoveEventHandler) == 'function' then
        RemoveEventHandler = function(handle)
            local entry = protectedHandlerEntries[handle]
            if type(entry) == 'table' then
                entry.active = false
                protectedHandlerEntries[handle] = nil
                local hasActiveCallbacks = false
                for index = 1, #(protectedEventCallbacks[entry.eventName] or {}) do
                    local sibling = protectedEventCallbacks[entry.eventName][index]
                    if type(sibling) == 'table' and sibling.active == true then
                        hasActiveCallbacks = true
                        break
                    end
                end
                if hasActiveCallbacks then
                    protectedEventCallbacksDirty[entry.eventName] = true
                else
                    protectedEventCallbacks[entry.eventName] = nil
                    protectedEventCallbacksDirty[entry.eventName] = nil
                    local dispatcherHandle = protectedEventDispatchers[entry.eventName]
                    if dispatcherHandle ~= true then
                        originalRemoveEventHandler(dispatcherHandle)
                        protectedEventDispatchers[entry.eventName] = nil
                    end
                end
                return nil
            end
            return originalRemoveEventHandler(handle)
        end
    end

    local function registerProtectedNetEvent(registerFunction, eventName, callback)
        if not validEventName(eventName) or isIgnoredEvent(eventName) then
            return registerFunction(eventName, callback)
        end
        networkEvents[eventName] = true
        local registration = registerFunction(eventName)
        if type(callback) == 'function' then
            return addProtectedEventHandler(eventName, callback)
        end
        return registration
    end

    if type(originalRegisterNetEvent) == 'function' then
        RegisterNetEvent = function(eventName, callback)
            return registerProtectedNetEvent(originalRegisterNetEvent, eventName, callback)
        end
    end
    if type(originalRegisterServerEvent) == 'function' then
        RegisterServerEvent = function(eventName, callback)
            return registerProtectedNetEvent(originalRegisterServerEvent, eventName, callback)
        end
    end
    if type(originalGetConvar) == 'function' then
        GetConvar = function(varName, ...)
            if wailsRuntimeBootstrapPending() then return originalGetConvar(varName, ...) end
            if not wailsRuntimeExportsReady then return '' end
            local blocked = false
            originalPcall(function()
                blocked = exports.Wails:CheckInstalledConvarAccess(varName, 'lua') == true
            end)
            if blocked then return '' end
            return originalGetConvar(varName, ...)
        end
    end
    if type(originalPerformHttpRequest) == 'function' then
        PerformHttpRequest = function(url, callback, method, data, headers, ...)
            if wailsRuntimeBootstrapPending() then
                return originalPerformHttpRequest(url, callback, method, data, headers, ...)
            end
            if not wailsRuntimeExportsReady then return nil end
            local blocked = false
            originalPcall(function()
                blocked = exports.Wails:CheckInstalledHttpRequest(url) == true
            end)
            if blocked then return nil end
            return originalPerformHttpRequest(url, callback, method, data, headers, ...)
        end
    end
else
    local clientNetworkEvents = {}
    local localEventDispatchActive = {}
    local declaredClientloaderSources = {}
    local declaredExternalClientSources = {}
    local declaredExternalClientPrefixes = {}

    local function normalizeDeclaredClientSource(value)
        if originalType(value) ~= 'string' or #value < 1 or #value > 512
            or originalStringFind(value, '[%z\r\n]') ~= nil
        then
            return nil
        end
        value = originalStringGsub(value, '\\', '/')
        value = originalStringGsub(value, '^%./', '')
        if originalStringSub(value, 1, 1) == '@'
            or originalStringSub(value, 1, 1) == '/'
            or originalStringFind(value, '^%a:') ~= nil
            or value == '..'
            or originalStringSub(value, 1, 3) == '../'
            or originalStringFind(value, '/../', 1, true) ~= nil
            or originalStringSub(value, -3) == '/..'
        then
            return nil
        end
        return value
    end

    -- Some frameworks expose only a small bootstrap file as shared_script and declare the actual
    -- client Lua files through custom `clientloader` metadata. FiveM then executes those declared
    -- files with sources such as `@@clientloader: scripts/core/client/main.lua`, not `@core/...`.
    -- Bind only exact, manifest-declared paths to this resource; an arbitrary executor-selected
    -- chunk name must not become a managed caller merely by using the clientloader prefix.
    if originalType(originalGetNumResourceMetadata) == 'function'
        and originalType(originalGetResourceMetadata) == 'function'
    then
        local countOk, count = originalPcall(originalGetNumResourceMetadata, currentResourceName, 'clientloader')
        if countOk and originalType(count) == 'number'
            and count == originalMathFloor(count) and count >= 0 and count <= 1024
        then
            for index = 0, count - 1 do
                local metadataOk, sourcePath = originalPcall(
                    originalGetResourceMetadata,
                    currentResourceName,
                    'clientloader',
                    index
                )
                sourcePath = metadataOk and normalizeDeclaredClientSource(sourcePath) or nil
                if sourcePath and originalStringLower(originalStringSub(sourcePath, -4)) == '.lua' then
                    declaredClientloaderSources[sourcePath] = true
                end
            end
        end
        local externalMetadataKeys = { 'client_script', 'shared_script' }
        for metadataKeyIndex = 1, 2 do
            local metadataKey = externalMetadataKeys[metadataKeyIndex]
            local metadataCountOk, metadataCount = originalPcall(
                originalGetNumResourceMetadata,
                currentResourceName,
                metadataKey
            )
            if metadataCountOk and originalType(metadataCount) == 'number'
                and metadataCount == originalMathFloor(metadataCount)
                and metadataCount >= 0 and metadataCount <= 1024
            then
                for index = 0, metadataCount - 1 do
                    local metadataOk, sourcePath = originalPcall(
                        originalGetResourceMetadata,
                        currentResourceName,
                        metadataKey,
                        index
                    )
                    if metadataOk and originalType(sourcePath) == 'string' then
                        sourcePath = originalStringGsub(sourcePath, '\\', '/')
                        local sourceLower = originalStringLower(sourcePath)
                        if originalStringSub(sourcePath, 1, 1) == '@'
                            and originalStringSub(sourceLower, 1, 20) ~= '@wails/stuff/shared/'
                            and originalStringSub(sourceLower, -4) == '.lua'
                            and #sourcePath <= 512
                            and not originalStringFind(sourcePath, '[%z\r\n]')
                            and not originalStringFind(sourcePath, '../', 1, true)
                        then
                            local wildcardAt = originalStringFind(sourcePath, '*', 1, true)
                            if wildcardAt then
                                local prefix = originalStringSub(sourcePath, 1, wildcardAt - 1)
                                if #prefix >= 3 and originalStringFind(prefix, '/', 2, true) then
                                    declaredExternalClientPrefixes[#declaredExternalClientPrefixes + 1] = prefix
                                end
                            else
                                declaredExternalClientSources[sourcePath] = true
                            end
                        end
                    end
                end
            end
        end
    end

    local function managedCallerInfo()
        if originalType(originalDebugGetInfo) ~= 'function' then return false end
        local expectedPrefix = '@' .. currentResourceName .. '/'
        -- WaveShield gathers the complete Lua stack (up to 100 frames). Export proxies and
        -- framework callback layers can put the originating resource beyond a shallow scan.
        for level = 3, 100 do
            local info = originalDebugGetInfo(level, 'Sl')
            if not info then break end
            local sourceName = info.source
            -- Cfx names ordinary resource chunks with a double-at Lua source (`@@core/file.lua`)
            -- so debug.short_src is rendered as `@core/file.lua`. Keep the full, non-truncated
            -- source for callsite lines but normalize that one Cfx display marker before matching
            -- the owning resource. A declared `@@clientloader: ...` chunk is a separate format and
            -- remains bound to its exact manifest metadata below.
            if originalType(sourceName) == 'string'
                and originalStringSub(sourceName, 1, 2) == '@@'
                and originalStringSub(sourceName, 1, 16) ~= '@@clientloader: '
            then
                sourceName = originalStringSub(sourceName, 2)
            end
            if originalType(sourceName) == 'string'
                and originalStringSub(sourceName, 1, #expectedPrefix) == expectedPrefix
            then
                local relativeSource = originalStringGsub(
                    originalStringSub(sourceName, #expectedPrefix + 1),
                    '\\',
                    '/'
                )
                local line = tonumber(info.currentline)
                if #relativeSource >= 1 and #relativeSource <= 512
                    and not originalStringFind(relativeSource, '[%z\r\n]')
                    and not originalStringFind(relativeSource, '../', 1, true)
                    and line and line == originalMathFloor(line) and line >= 1 and line <= 10000000
                then
                    return { file = relativeSource, line = line }
                end
            end
            if originalType(sourceName) == 'string'
                and declaredExternalClientSources[sourceName] == true
            then
                local line = tonumber(info.currentline)
                if line and line == originalMathFloor(line) and line >= 1 and line <= 10000000 then
                    return { file = sourceName, line = line }
                end
            end
            if originalType(sourceName) == 'string' then
                for prefixIndex = 1, #declaredExternalClientPrefixes do
                    local prefix = declaredExternalClientPrefixes[prefixIndex]
                    if originalStringSub(sourceName, 1, #prefix) == prefix
                        and originalStringLower(originalStringSub(sourceName, -4)) == '.lua'
                    then
                        local line = tonumber(info.currentline)
                        if line and line == originalMathFloor(line)
                            and line >= 1 and line <= 10000000
                        then
                            return { file = sourceName, line = line }
                        end
                    end
                end
            end
            if originalType(sourceName) == 'string'
                and originalStringSub(sourceName, 1, 16) == '@@clientloader: '
            then
                local relativeSource = normalizeDeclaredClientSource(originalStringSub(sourceName, 17))
                local line = tonumber(info.currentline)
                if relativeSource and declaredClientloaderSources[relativeSource] == true
                    and line and line == originalMathFloor(line) and line >= 1 and line <= 10000000
                then
                    return { file = relativeSource, line = line }
                end
            end
        end
        return false
    end

    local function authoritativeServerCallback()
        if type(originalRawget) ~= 'function' or originalRawget(_G, 'source') ~= 65535
            or type(originalGetInvokingResource) ~= 'function'
        then
            return false
        end
        local ok, invokingResource = pcall(originalGetInvokingResource)
        return ok and (invokingResource == nil or invokingResource == false)
    end

    -- Local Cfx events legitimately cross resource/VM boundaries (for example
    -- es_extended -> skinchanger). The sender-side localEventDispatchActive flag is intentionally
    -- VM-local and cannot authorize the receiver. Accept that receiver path only when Cfx names a
    -- different, currently running resource whose live manifest carries this exact integration
    -- marker. Server-originated events, same-VM raw calls and uninstrumented callers retain their
    -- existing independent checks below.
    local function installedResourceCrossResourceLocalCallback(eventName)
        if not validEventName(eventName) then return false end
        if type(originalGetInvokingResource) ~= 'function'
            or type(originalGetResourceMetadata) ~= 'function'
            or type(originalGetResourceState) ~= 'function'
        then
            return false
        end
        local invokingOk, invokingResource = originalPcall(originalGetInvokingResource)
        if not invokingOk or originalType(invokingResource) ~= 'string'
            or #invokingResource < 1 or #invokingResource > 128
            or originalStringLower(invokingResource) == originalStringLower(currentResourceName or '')
        then
            return false
        end
        local markerOk, marker = originalPcall(
            originalGetResourceMetadata,
            invokingResource,
            'wails_shared_integration',
            0
        )
        if not markerOk or marker ~= '6' then return false end
        local stateOk, resourceState = originalPcall(originalGetResourceState, invokingResource)
        return stateOk and (resourceState == 'started' or resourceState == 'starting')
    end

    local function guardedClientHandler(eventName, callback)
        if type(callback) ~= 'function' then return callback end
        return function(...)
            -- A target resource can initialize before Wails in the client resource order. Until
            -- the provider's own start event completes, this wrapper must stay transparent so
            -- framework bootstrap traffic is not held behind an authorization bridge that does
            -- not exist yet.
            if wailsRuntimeBootstrapPending() then return callback(...) end
            if not wailsRuntimeExportsReady then return nil end
            if clientNetworkEvents[eventName] == true
                and not isIgnoredEvent(eventName)
                and not authoritativeServerCallback()
                and not installedResourceCrossResourceLocalCallback(eventName)
                and localEventDispatchActive[eventName] ~= true
            then
                return
            end
            return callback(...)
        end
    end

    if type(originalAddEventHandler) == 'function' then
        AddEventHandler = function(eventName, callback)
            if not validEventName(eventName) or isIgnoredEvent(eventName) then
                return originalAddEventHandler(eventName, callback)
            end
            return originalAddEventHandler(eventName, guardedClientHandler(eventName, callback))
        end
    end
    if type(originalRegisterNetEvent) == 'function' then
        RegisterNetEvent = function(eventName, callback)
            if not validEventName(eventName) or isIgnoredEvent(eventName) then
                return originalRegisterNetEvent(eventName, callback)
            end
            clientNetworkEvents[eventName] = true
            local registration = originalRegisterNetEvent(eventName)
            if type(callback) == 'function' then
                return originalAddEventHandler(eventName, guardedClientHandler(eventName, callback))
            end
            return registration
        end
    end

    if type(originalTriggerEvent) == 'function' then
        TriggerEvent = function(eventName, ...)
            if wailsRuntimeBootstrapPending() then
                return originalTriggerEvent(eventName, ...)
            end
            if not wailsRuntimeExportsReady then return nil end
            if not validEventName(eventName) then return nil end
            if isCfxLocalExportEvent(eventName) or isIgnoredEvent(eventName) then
                return originalTriggerEvent(eventName, ...)
            end
            -- A purely local event cannot enter a network-registered handler. Preserve ordinary
            -- framework initialization even when its source is an external manifest chunk; only
            -- local dispatch into a net-safe event needs managed-caller provenance.
            if clientNetworkEvents[eventName] ~= true then
                return originalTriggerEvent(eventName, ...)
            end
            if not managedCallerInfo() then return nil end
            local previousDispatch = localEventDispatchActive[eventName]
            if clientNetworkEvents[eventName] == true then localEventDispatchActive[eventName] = true end
            local results = originalTablePack(originalPcall(originalTriggerEvent, eventName, ...))
            localEventDispatchActive[eventName] = previousDispatch
            if results[1] ~= true then originalError(results[2], 0) end
            return originalTableUnpack(results, 2, results.n)
        end
    end

    local installedEventAuthorizer = nil
    local installedEventAuthorizerProbeRetryMs = 250
    local lastInstalledEventAuthorizerProbeAt = nil
    local function acquireInstalledEventAuthorizer()
        if not wailsRuntimeExportsReady then return nil end
        if type(installedEventAuthorizer) == 'function' then return installedEventAuthorizer end
        -- Wails can be earlier in server.cfg yet still be loading its client export while a
        -- managed framework fires its first callback. Probe at most four times per second while
        -- that call continues over the server-owned bootstrap route.
        if type(originalGetGameTimer) == 'function' then
            local now = originalGetGameTimer()
            if type(now) == 'number' and lastInstalledEventAuthorizerProbeAt ~= nil then
                local elapsed = now >= lastInstalledEventAuthorizerProbeAt
                    and now - lastInstalledEventAuthorizerProbeAt
                    or 4294967296 - lastInstalledEventAuthorizerProbeAt + now
                if elapsed < installedEventAuthorizerProbeRetryMs then return nil end
            end
            if type(now) == 'number' then lastInstalledEventAuthorizerProbeAt = now end
        end
        local ok, authorizer = pcall(function()
            return exports.Wails:RegisterInstalledEventBridge('lua')
        end)
        if ok and type(authorizer) == 'function' then
            installedEventAuthorizer = authorizer
            lastInstalledEventAuthorizerProbeAt = nil
        end
        return installedEventAuthorizer
    end

    local function authorizeInstalledServerEvent(eventName, caller, packedArgs)
        if not validEventName(eventName) then return false end
        local rpcName = installedRpcName(eventName, originalTableUnpack(packedArgs, 1, packedArgs.n))
        if rpcName == false then return false end
        if type(caller) ~= 'table' then return false end
        local authorizer = acquireInstalledEventAuthorizer()
        -- Pre-Wails calls have already taken the native route in the outer wrapper. From this point
        -- onward the caller is proven and may temporarily retain its route only while the live
        -- provider finishes exposing its opaque bridge.
        if type(authorizer) ~= 'function' then return nil, 'pending' end
        local results = originalTablePack(originalPcall(authorizer, eventName, caller.file, caller.line, rpcName or ''))
        if results[1] ~= true then
            -- A Wails resource restart invalidates the previously returned closure while target
            -- resource VMs keep running. Drop the stale cache and preserve this startup call; the
            -- next invocation probes the new bridge.
            installedEventAuthorizer = nil
            lastInstalledEventAuthorizerProbeAt = nil
            return nil, 'pending'
        end
        if results[2] == true then return true end
        if results[2] == 'pending' then return nil, 'pending' end
        return false
    end

    local function dispatchInstalledServerEvent(record)
        local originalTrigger = record.latent and originalTriggerLatentServerEvent or originalTriggerServerEvent
        if type(originalTrigger) ~= 'function' then return nil end
        local results
        if record.latent then
            results = originalTablePack(originalPcall(
                originalTrigger,
                record.eventName,
                record.bps,
                originalTableUnpack(record.args, 1, record.args.n)
            ))
        else
            results = originalTablePack(originalPcall(
                originalTrigger,
                record.eventName,
                originalTableUnpack(record.args, 1, record.args.n)
            ))
        end
        if results[1] ~= true then originalError(results[2], 0) end
        return originalTableUnpack(results, 2, results.n)
    end

    local function authorizeAndDispatchInstalledServerEvent(record)
        -- The original event path must remain live until Wails has delivered the session-bound
        -- bridge. Otherwise framework startup requests are held behind the very player bootstrap
        -- they are required to complete, leaving FiveM on "Awaiting scripts". The server owns the
        -- synchronized switch and accepts this path only while protection is not ready.
        local bootstrapAllowed, bootstrapState = authorizeInstalledServerEvent(
            record.eventName,
            record.caller,
            record.args
        )
        if bootstrapAllowed == true or bootstrapState == 'pending' then
            return dispatchInstalledServerEvent(record)
        end
        return nil
    end

    if type(originalTriggerServerEvent) == 'function' then
        TriggerServerEvent = function(eventName, ...)
            if wailsRuntimeBootstrapPending() then
                return originalTriggerServerEvent(eventName, ...)
            end
            if not wailsRuntimeExportsReady then return nil end
            if isIgnoredEvent(eventName) then return originalTriggerServerEvent(eventName, ...) end
            local caller = managedCallerInfo()
            local record = { eventName = eventName, caller = caller, args = originalTablePack(...), latent = false }
            return authorizeAndDispatchInstalledServerEvent(record)
        end
    end
    if type(originalTriggerLatentServerEvent) == 'function' then
        TriggerLatentServerEvent = function(eventName, bps, ...)
            if wailsRuntimeBootstrapPending() then
                return originalTriggerLatentServerEvent(eventName, bps, ...)
            end
            if not wailsRuntimeExportsReady then return nil end
            if isIgnoredEvent(eventName) then return originalTriggerLatentServerEvent(eventName, bps, ...) end
            local caller = managedCallerInfo()
            local record = { eventName = eventName, caller = caller, args = originalTablePack(...), bps = bps, latent = true }
            return authorizeAndDispatchInstalledServerEvent(record)
        end
    end
end

local persistentObservationNatives = {
    SetEntityVisible = true, SetEntityAlpha = true, ResetEntityAlpha = true,
    SetEntityProofs = true, SetEntityCanBeDamaged = true, SetEntityInvincible = true,
    SetPlayerInvincible = true, SetPedCanRagdoll = true, SetPedCanRagdollFromPlayerImpact = true,
    NetworkSetInSpectatorMode = true, NetworkSetInSpectatorModeExtended = true,
    RenderScriptCams = true, SetNightvision = true, SetSeethrough = true,
    ModifyVehicleTopSpeed = true, SetVehicleEnginePowerMultiplier = true,
    SetVehicleCheatPowerIncrease = true, SetVehicleEngineTorqueMultiplier = true,
    SetVehicleGravityAmount = true, SetVehicleHandlingFloat = true,
    GiveWeaponToPed = true, RemoveWeaponFromPed = true, RemoveAllPedWeapons = true,
    SetWeaponDamageModifier = true, SetWeaponDamageModifierThisFrame = true,
    N_0x4757f00bc6323cfe = true, MumbleSetTalkerProximity = true,
    NetworkSetTalkerProximity = true, MumbleSetAudioOutputDistance = true,
}

local function observationDetailKey(nativeName, detail)
    if originalType(detail) == 'table' and detail.entityNetId ~= nil then
        return originalTostring(detail.entityNetId) .. ':' .. originalTostring(detail.value)
    end
    if nativeName == 'SetEntityProofs' and originalType(detail) == 'table' then
        return originalTostring(detail.bulletProof) .. ':' .. originalTostring(detail.fireProof)
            .. ':' .. originalTostring(detail.explosionProof) .. ':' .. originalTostring(detail.collisionProof)
            .. ':' .. originalTostring(detail.meleeProof) .. ':' .. originalTostring(detail.steamProof)
            .. ':' .. originalTostring(detail.p7) .. ':' .. originalTostring(detail.drownProof)
    end
    if nativeName == 'SetVehicleHandlingFloat' and originalType(detail) == 'table' then
        return originalTostring(detail.field) .. ':' .. originalTostring(detail.value)
    end
    return originalTostring(detail)
end

local function vehicleStateDetail(vehicle, value)
    local entityNetId = nil
    if originalType(NetworkGetNetworkIdFromEntity) == 'function' and vehicle and vehicle ~= 0 then
        local ok, result = originalPcall(NetworkGetNetworkIdFromEntity, vehicle)
        if ok then entityNetId = tonumber(result) end
    end
    return { entityNetId = entityNetId, value = value }
end

-- Optional instrumentation profiler. Off unless `wails_instrumentation_profile` is 1, because the
-- question it answers - what wrapping a per-frame native actually costs - only comes up while
-- tuning, and the answer belongs in a measurement rather than in an argument.
--
-- Counting is per call; timing is not. Two clock reads per observation would cost more than the
-- thing being measured, and GetGameTimer only resolves milliseconds. The window instead closes with
-- one calibration run over the real throttle and multiplies the measured per-call cost by the calls
-- that actually happened.
local instrumentationProfile = {
    enabled = nil,
    windowStartedAt = 0,
    windowMs = 60000,
    calls = 0,
    byNative = {},
}

local function instrumentationProfileEnabled()
    if instrumentationProfile.enabled == nil then
        instrumentationProfile.enabled = originalType(originalGetConvar) == 'function'
            and originalGetConvar('wails_instrumentation_profile', '0') == '1'
    end
    return instrumentationProfile.enabled
end

-- Returns true when this observation is inside its throttle window and must be dropped.
--
-- Nested tables rather than a concatenated key, because this runs on the caller's frame. DrawSprite
-- and RequestStreamedTextureDict are per-frame natives that a HUD calls dozens of times per frame,
-- and building "action\0native\0target" allocated a fresh string on every one of them - including
-- the overwhelming majority that the throttle then discards. Lookups cost the same, the garbage
-- does not.
--
-- Server-side observations are per player, so the throttle is keyed per player as well. Keyed by
-- native alone, the common framework pattern of looping over GetPlayers() and calling the same
-- native for each of them (teleport, protection, model) collapsed into a single observation:
-- everyone after the first player got no authorised-action window and could be banned for an action
-- their own server performed. The interval is unchanged, so a single player still triggers no more
-- observations than before, and the table grows with natives x player slots, bounded by maxClients.
local function throttleObservation(action, nativeName, target, detail, now)
    local observedActions = lastObservation[nativeName]
    if observedActions == nil then
        observedActions = {}
        lastObservation[nativeName] = observedActions
    end
    local observedTargets = observedActions[action]
    if observedTargets == nil then
        observedTargets = {}
        observedActions[action] = observedTargets
    end
    -- One shared slot on the client, which only ever observes itself; the numeric server id on the
    -- server, used directly as a table key so no string is built for it either.
    local observationSlot = true
    if isServer then observationSlot = tonumber(target) or target or true end
    local detailKey = observationDetailKey(nativeName, detail)
    local previous = observedTargets[observationSlot]
    local minimumInterval = persistentObservationNatives[nativeName] == true and 1000 or 250
    if originalType(previous) == 'table' and previous.detail == detailKey
        and now >= previous.at and now - previous.at < minimumInterval
    then
        return true
    end
    if originalType(previous) == 'table' then
        -- Reuse the record instead of replacing it: the pass-through path runs on the caller's
        -- frame too.
        previous.at = now
        previous.detail = detailKey
    else
        observedTargets[observationSlot] = { at = now, detail = detailKey }
    end
    return false
end

local function reportInstrumentationProfile(now)
    local calls = instrumentationProfile.calls
    -- Reset the window before calibrating so the calibration itself is never counted or re-entered.
    instrumentationProfile.calls = 0
    instrumentationProfile.windowStartedAt = now
    local counted = instrumentationProfile.byNative
    instrumentationProfile.byNative = {}

    local perCallMs = 0
    if calls > 0 and originalType(os) == 'table' and originalType(os.clock) == 'function' then
        local samples = 2000
        -- A dedicated native name keeps the calibration out of the live throttle records, and
        -- calling the throttle directly keeps it away from ObserveInstalledAction entirely.
        local startedAt = os.clock()
        for index = 1, samples do
            throttleObservation('ui', '__wails_profile_calibration', 1, index, now)
        end
        perCallMs = ((os.clock() - startedAt) * 1000) / samples
        lastObservation['__wails_profile_calibration'] = nil
    end

    local parts = {}
    for nativeName, count in pairs(counted) do
        parts[#parts + 1] = nativeName .. '=' .. tostring(count)
    end
    table.sort(parts)
    print(('[wails_instrumentation] %s calls=%d perCallMs=%.5f estimatedMsPerMinute=%.1f %s'):format(
        GetCurrentResourceName and GetCurrentResourceName() or '?',
        calls,
        perCallMs,
        calls * perCallMs,
        table.concat(parts, ' ')
    ))
end

local function observe(action, nativeName, target, detail)
    if not wailsRuntimeExportsReady then return end
    local now = GetGameTimer()
    if instrumentationProfileEnabled() then
        instrumentationProfile.calls = instrumentationProfile.calls + 1
        instrumentationProfile.byNative[nativeName] =
            (instrumentationProfile.byNative[nativeName] or 0) + 1
        if instrumentationProfile.windowStartedAt == 0 then
            instrumentationProfile.windowStartedAt = now
        elseif now - instrumentationProfile.windowStartedAt >= instrumentationProfile.windowMs then
            reportInstrumentationProfile(now)
        end
    end
    if action ~= 'entity' and throttleObservation(action, nativeName, target, detail, now) then
        return
    end
    if isServer then
        if action == 'entity' then
            pcall(function()
                exports.Wails:ObserveInstalledAction(nativeName, detail)
            end)
            return
        end
        target = tonumber(target)
        if not target or target <= 0 or GetPlayerName(target) == nil then return end
        pcall(function()
            exports.Wails:ObserveInstalledAction(nativeName, target, detail)
        end)
        return
    end
    pcall(function()
        exports.Wails:ObserveInstalledAction(nativeName, detail ~= nil and detail or target)
    end)
end

local function clientPed(entity)
    return not isServer and entity == PlayerPedId() and entity or nil
end

local function clientPlayer(player)
    return not isServer and player == PlayerId() and player or nil
end

local function serverPlayerForPed(ped)
    if not isServer or not ped or ped == 0 or type(IsPedAPlayer) ~= 'function'
        or not IsPedAPlayer(ped) or type(NetworkGetEntityOwner) ~= 'function'
    then
        return nil
    end
    return NetworkGetEntityOwner(ped)
end

local function playerPedTarget(ped)
    if isServer then return serverPlayerForPed(ped) end
    return clientPed(ped)
end

local function playerTarget(player)
    if isServer then
        local target = tonumber(player)
        return target and target > 0 and GetPlayerName(target) ~= nil and target or nil
    end
    return clientPlayer(player)
end

local function vehicleTarget(vehicle)
    if not vehicle or vehicle == 0 then return nil end
    if isServer then
        if type(NetworkGetEntityOwner) == 'function' then
            local owner = tonumber(NetworkGetEntityOwner(vehicle))
            if owner and owner > 0 then return owner end
        end
        if type(GetPedInVehicleSeat) ~= 'function' then return nil end
        return serverPlayerForPed(GetPedInVehicleSeat(vehicle, -1))
    end
    local ped = PlayerPedId()
    return type(GetVehiclePedIsIn) == 'function' and vehicle == GetVehiclePedIsIn(ped, false)
        and vehicle or nil
end

local function installHook(nativeName, action, predicate, detailResolver)
    local original = _G[nativeName]
    if type(original) ~= 'function' then return end
    _G[nativeName] = function(...)
        local target = true
        if predicate then
            local ok, result = pcall(predicate, ...)
            target = ok and result or nil
        end
        local detail = nil
        if detailResolver then
            local detailOk, resolvedDetail = pcall(detailResolver, ...)
            if detailOk then detail = resolvedDetail end
        end
        if target then observe(action, nativeName, target, detail) end
        return original(...)
    end
end

local function installEntityIntentHook(nativeName, modelResolver)
    local original = _G[nativeName]
    if type(original) ~= 'function' then return end
    _G[nativeName] = function(...)
        local ok, model = pcall(modelResolver, ...)
        if ok and model ~= nil then observe('entity', nativeName, true, model) end
        return original(...)
    end
end

local function entityModel(entity)
    if type(GetEntityModel) ~= 'function' or not entity or entity == 0 then return nil end
    return GetEntityModel(entity)
end

for _, nativeName in ipairs({
    'SetEntityCoords', 'SetEntityCoordsNoOffset', 'SetPedCoordsKeepVehicle',
    'SetPedIntoVehicle', 'TaskWarpPedIntoVehicle',
}) do
    installHook(nativeName, 'movement', playerPedTarget)
end
installHook('StartPlayerTeleport', 'movement', playerTarget)

installHook('SetPlayerModel', 'appearance', playerTarget)
installHook('SetVehicleNumberPlateText', 'appearance', vehicleTarget)
if not isServer then installHook('SetDefaultVehicleNumberPlateTextPattern', 'appearance') end
installHook('SetEntityVisible', 'appearance', playerPedTarget, function(_, toggle) return toggle end)
installHook('SetEntityAlpha', 'appearance', playerPedTarget, function(_, alpha) return alpha end)
installHook('ResetEntityAlpha', 'appearance', playerPedTarget, function() return false end)
installHook('SetPedCanRagdoll', 'appearance', playerPedTarget, function(_, toggle) return toggle end)
installHook('SetPedCanRagdollFromPlayerImpact', 'appearance', playerPedTarget, function(_, toggle) return toggle end)

for _, nativeName in ipairs({
    'SetEntityHealth', 'ResurrectPed', 'ReviveInjuredPed',
}) do
    installHook(nativeName, 'protection', playerPedTarget)
end
installHook('SetEntityProofs', 'protection', playerPedTarget, function(
    _, bulletProof, fireProof, explosionProof, collisionProof, meleeProof,
    steamProof, p7, drownProof
)
    return {
        bulletProof = bulletProof, fireProof = fireProof, explosionProof = explosionProof,
        collisionProof = collisionProof, meleeProof = meleeProof, steamProof = steamProof,
        p7 = p7, drownProof = drownProof,
    }
end)
installHook('SetEntityCanBeDamaged', 'protection', playerPedTarget, function(_, toggle) return toggle end)
installHook('SetEntityInvincible', 'protection', playerPedTarget, function(_, toggle) return toggle end)
if not isServer then installHook('NetworkResurrectLocalPlayer', 'protection') end
installHook('SetPlayerInvincible', 'protection', playerTarget, function(_, toggle) return toggle end)

for _, nativeName in ipairs({ 'RestorePlayerStamina', 'ResetPlayerStamina' }) do
    installHook(nativeName, 'stamina', playerTarget)
end

for _, nativeName in ipairs({
    'SetVehicleFixed', 'SetVehicleDeformationFixed', 'SetVehicleEngineHealth',
    'SetVehicleBodyHealth', 'SetVehiclePetrolTankHealth',
}) do
    installHook(nativeName, 'vehicle', vehicleTarget)
end
for _, nativeName in ipairs({
    'ModifyVehicleTopSpeed', 'SetVehicleEnginePowerMultiplier', 'SetVehicleCheatPowerIncrease',
    'SetVehicleEngineTorqueMultiplier', 'SetVehicleGravityAmount',
}) do
    installHook(nativeName, 'vehicle', vehicleTarget, vehicleStateDetail)
end
installHook('SetVehicleHandlingFloat', 'vehicle', vehicleTarget, function(vehicle, _, field, value)
    local detail = vehicleStateDetail(vehicle, value)
    detail.field = field
    return detail
end)

for _, nativeName in ipairs({
    'AddAmmoToPed', 'AddAmmoToPedByType', 'AddPedAmmo', 'RefillAmmoInstantly',
    'PedSkipNextReloading', 'SetAmmoInClip',
    'SetPedAmmo', 'SetPedAmmoByType',
}) do
    installHook(nativeName, 'weapon', playerPedTarget)
end
installHook('GiveWeaponToPed', 'weapon', playerPedTarget, function(_, weaponHash) return weaponHash end)
installHook('RemoveWeaponFromPed', 'weapon', playerPedTarget, function(_, weaponHash) return weaponHash end)
installHook('RemoveAllPedWeapons', 'weapon', playerPedTarget, function() return true end)

installEntityIntentHook('CreateObject', function(model) return model end)
installEntityIntentHook('CreateObjectNoOffset', function(model) return model end)
installEntityIntentHook('CreateVehicle', function(model) return model end)
installEntityIntentHook('CreateVehicleServerSetter', function(model) return model end)
installEntityIntentHook('CreatePed', function(_, model) return model end)
installEntityIntentHook('CreatePedInsideVehicle', function(_, _, model) return model end)
installEntityIntentHook('ClonePed', entityModel)
installEntityIntentHook('ClonePedEx', entityModel)

if not isServer then
    for _, nativeName in ipairs({
        'SetWeaponDamageModifier', 'SetWeaponDamageModifierThisFrame', 'N_0x4757f00bc6323cfe',
    }) do
        installHook(nativeName, 'weapon', nil, function(weaponHash, value)
            return { weaponHash = weaponHash, value = value }
        end)
    end
    installHook('CreateWeaponObject', 'weapon')

    installHook('NetworkRegisterEntityAsNetworked', 'entity')
    installEntityIntentHook('AddExplosion', function(_, _, _, explosionType) return explosionType end)
    installEntityIntentHook('AddOwnedExplosion', function(_, _, _, _, explosionType) return explosionType end)
    for _, nativeName in ipairs({
        'StartNetworkedParticleFxLoopedOnEntity', 'StartNetworkedParticleFxLoopedOnEntityBone',
        'StartNetworkedParticleFxNonLoopedAtCoord', 'StartNetworkedParticleFxNonLoopedOnEntity',
        'StartNetworkedParticleFxNonLoopedOnEntityBone', 'StartNetworkedParticleFxNonLoopedOnPedBone',
    }) do
        installEntityIntentHook(nativeName, function(effectName) return effectName end)
    end

    for _, nativeName in ipairs({
        'CreateCam', 'CreateCamera', 'CreateCamWithParams', 'CreateCameraWithParams',
        'DestroyCam', 'DestroyAllCams',
    }) do
        installHook(nativeName, 'camera')
    end
    installHook('RenderScriptCams', 'camera', nil, function(render, ease, easeTime)
        return { toggle = render, ease = ease, easeTime = easeTime }
    end)
    installHook('NetworkSetInSpectatorMode', 'camera', nil, function(toggle) return toggle end)
    installHook('NetworkSetInSpectatorModeExtended', 'camera', nil, function(toggle) return toggle end)
    installHook('SetNightvision', 'camera', nil, function(toggle) return toggle end)
    installHook('SetSeethrough', 'camera', nil, function(toggle) return toggle end)

    for _, nativeName in ipairs({
        'DisplayOnscreenKeyboard', 'DisplayOnscreenKeyboardWithLongerInitialString',
        'UpdateOnscreenKeyboard', 'SetMouseCursorActiveThisFrame', 'ShowCursorThisFrame',
        'DisableAllControlActions', 'DisableControlAction', 'RequestScaleformMovie', 'RequestScaleformMovie_2',
    }) do
        installHook(nativeName, 'ui')
    end
    installHook('RequestStreamedTextureDict', 'ui', nil, function(textureDict) return textureDict end)
    installHook('DrawSprite', 'ui', nil, function(textureDict) return textureDict end)
    installHook('CreateRuntimeTxd', 'ui', nil, function(textureDict) return textureDict end)

    for _, nativeName in ipairs({
        'MumbleSetTalkerProximity', 'NetworkSetTalkerProximity', 'MumbleSetAudioOutputDistance',
    }) do
        installHook(nativeName, 'voice', nil, function(distance) return distance end)
    end

    local wailsAliveHeartbeat = type(originalGetGameTimer) == 'function' and originalGetGameTimer() or 0
    originalPcall(function()
        exports('WailsIsAlive', function()
            return true, wailsAliveHeartbeat
        end)
    end)
    if originalType(originalCreateThread) == 'function' and originalType(originalWait) == 'function' then
        originalCreateThread(function()
            while true do
                originalWait(1000)
                wailsAliveHeartbeat = originalType(originalGetGameTimer) == 'function'
                    and originalGetGameTimer() or 0
            end
        end)
    end
end
