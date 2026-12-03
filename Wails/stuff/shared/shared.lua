local isServer = IsDuplicityVersion()
local lastObservation = {}

local currentResourceName = GetCurrentResourceName()
local guardOnly = type(currentResourceName) == 'string' and currentResourceName:lower() == 'monitor'
if isServer and guardOnly then return end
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
local originalGetGameTimer = GetGameTimer
local originalCreateThread = CreateThread
local originalWait = Wait
local originalCitizenCreateThreadNow = originalType(Citizen) == 'table' and Citizen.CreateThreadNow or nil
local originalCitizenCreateThread = originalType(Citizen) == 'table' and Citizen.CreateThread or nil
local originalGetConvar = GetConvar
local originalPerformHttpRequest = PerformHttpRequest
local originalGetNumResourceMetadata = GetNumResourceMetadata
local originalGetResourceMetadata = GetResourceMetadata
local originalGetResourceState = GetResourceState
local capturedLoadResourceFile = LoadResourceFile
local originalRegisterNuiCallback = RegisterNuiCallback
local originalExports = exports
local originalCitizenInternals = {}
local originalCitizenWrappedApi = {}
if originalType(Citizen) == 'table' then
    for _, memberName in ipairs({
        'InvokeNative', 'InvokeNative2', 'SubmitBoundaryStart', 'SubmitBoundaryEnd',
        'CanonicalizeRef', 'GetFunctionReference', 'InvokeFunctionReference',
        'DuplicateFunctionReference', 'DeleteFunctionReference', 'Graph',
        'PointerValueFloat', 'PointerValueFloatInitialized', 'PointerValueInt',
        'PointerValueIntInitialized', 'PointerValueVector', 'ResultAsFloat', 'ResultAsInteger',
        'ResultAsLong', 'ResultAsObject2', 'ResultAsString', 'ResultAsVector', 'ReturnResultAnyway',
    }) do
        local original = originalRawget(Citizen, memberName)
        if originalType(original) == 'function' then originalCitizenInternals[memberName] = original end
    end
    for _, memberName in ipairs({
        'Await', 'SetTimeout', 'ClearTimeout', 'Trace',
    }) do
        local original = originalRawget(Citizen, memberName)
        if originalType(original) == 'function' then originalCitizenWrappedApi[memberName] = original end
    end
end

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
                originalPcall(callback, queued[index], function() end)
            end
            return nil
        end
    end
end

if not isServer
    and originalType(originalGetNumResourceMetadata) == 'function'
    and originalType(originalGetResourceMetadata) == 'function'
then
    local markerOk, marker = originalPcall(originalGetResourceMetadata, currentResourceName, 'wails_auto_clientloader', 0)
    local countOk, count = originalPcall(originalGetNumResourceMetadata, currentResourceName, 'clientloader_nui')
    local registerUpper = RegisterNUICallback
    local registerLower = RegisterNuiCallback
    local register = originalType(registerUpper) == 'function' and registerUpper or registerLower
    if markerOk and marker == '1' and countOk and originalType(count) == 'number' and count > 0
        and originalType(register) == 'function'
    then
        local held = {}
        for index = 0, (count > 64 and 64 or count) - 1 do
            local nameOk, name = originalPcall(originalGetResourceMetadata, currentResourceName, 'clientloader_nui', index)
            if nameOk and originalType(name) == 'string' and #name >= 1 and #name <= 64 and held[name] == nil
                and not (name == 'nuiReady' and originalStringLower(currentResourceName) == 'esx_multicharacter')
            then
                local slot = { pending = {} }
                held[name] = slot
                register(name, function(body, respond)
                    if originalType(slot.callback) == 'function' then return slot.callback(body, respond) end
                    if #slot.pending >= 8 then
                        originalPcall(respond, { ok = false, error = 'nui_callback_pending_overflow' })
                        return nil
                    end
                    slot.pending[#slot.pending + 1] = { body = body, respond = respond }
                    return nil
                end)
            end
        end
        local function holdUntilRegistered(original)
            if originalType(original) ~= 'function' then return original end
            return function(callbackType, callback)
                local slot = held[callbackType]
                if slot == nil or slot.callback ~= nil or originalType(callback) ~= 'function' then
                    return original(callbackType, callback)
                end
                slot.callback = callback
                local queued = slot.pending
                slot.pending = {}
                for index = 1, #queued do originalPcall(callback, queued[index].body, queued[index].respond) end
                return nil
            end
        end
        RegisterNUICallback = holdUntilRegistered(registerUpper)
        RegisterNuiCallback = holdUntilRegistered(registerLower)
    end
end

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
local ignoredEventCache = { entries = {}, count = 0, resetAt = nil }

local routingSecretState = { value = nil, askedAt = nil, perSender = {}, tracked = 0 }

local privateRouting = {
    active = false, decoy = nil, askedAt = nil, retrying = false,
    decoyDispatchers = {}, plaintext = {}, plaintextTracked = 0,
}

function routingSecretState.client()
    if routingSecretState.value ~= nil then return routingSecretState.value end
    local now = originalType(originalGetGameTimer) == 'function' and originalGetGameTimer() or 0
    local asked = routingSecretState.askedAt
    if asked ~= nil and now >= asked and now - asked < 1000 then return nil end
    routingSecretState.askedAt = now
    local secret = nil
    originalPcall(function() secret = originalExports.Wails:GetRoutingSecret() end)
    if originalType(secret) == 'string' and #secret == 32 and originalStringFind(secret, '^[0-9a-f]+$') ~= nil then
        routingSecretState.value = secret
    end
    return routingSecretState.value
end

function routingSecretState.server(sender, refresh)
    local now = originalGetGameTimer()
    local entry = routingSecretState.perSender[sender]
    if entry ~= nil and now >= entry.at then
        local age = now - entry.at
        if age < (entry.secret and 5000 or 2000) and not (refresh and age >= 1000) then
            return entry.secret
        end
    end
    local secret = false
    originalPcall(function() secret = originalExports.Wails:RoutingSecretFor(sender) end)
    if originalType(secret) ~= 'string' or #secret ~= 32 then secret = false end
    if entry == nil then
        routingSecretState.tracked = routingSecretState.tracked + 1
        if routingSecretState.tracked > 4096 then
            routingSecretState.perSender, routingSecretState.tracked = {}, 1
        end
    end
    routingSecretState.perSender[sender] = { secret = secret, at = now }
    return secret
end

local dropDiagnostics = { reportedAt = {}, tracked = 0, notReadyCount = 0, notReadySample = nil }
function dropDiagnostics.report(kind, eventName, detail, target)
    if not wailsRuntimeExportsReady then return end
    if originalType(eventName) ~= 'string' or eventName == '' then eventName = '?' end
    eventName = originalStringSub(eventName, 1, 96)
    local now = originalType(originalGetGameTimer) == 'function' and originalGetGameTimer() or 0
    local key = kind .. '\0' .. eventName
    local last = dropDiagnostics.reportedAt[key]
    if last and now >= last and now - last < 30000 then return end
    if last == nil then
        dropDiagnostics.tracked = dropDiagnostics.tracked + 1
        if dropDiagnostics.tracked > 256 then dropDiagnostics.reportedAt, dropDiagnostics.tracked = {}, 1 end
    end
    dropDiagnostics.reportedAt[key] = now
    originalPcall(function()
        originalExports.Wails:ReportInstalledDrop(kind, eventName, originalTostring(detail or ''), target)
    end)
end
function dropDiagnostics.invoker()
    local ok, invoker = originalPcall(originalGetInvokingResource)
    return 'from ' .. originalTostring(ok and invoker or 'unknown')
end
function dropDiagnostics.source()
    local ok, value = originalPcall(originalRawget, _G, 'source')
    if not ok then return ' src=?' end
    return ' src=' .. originalStringSub(originalTostring(value), 1, 24) .. ' (' .. originalType(value) .. ')'
end
function dropDiagnostics.notReady(eventName)
    if not wailsRuntimeStartedOnce then return end
    dropDiagnostics.notReadyCount = dropDiagnostics.notReadyCount + 1
    if originalType(eventName) == 'string' then dropDiagnostics.notReadySample = eventName end
end
function dropDiagnostics.flushNotReady()
    local count = dropDiagnostics.notReadyCount
    if count < 1 or originalType(originalCreateThread) ~= 'function' then return end
    local sample = dropDiagnostics.notReadySample
    dropDiagnostics.notReadyCount, dropDiagnostics.notReadySample = 0, nil
    originalCreateThread(function()
        dropDiagnostics.report('wails-not-ready', sample, ('%d event(s) dropped'):format(count))
    end)
end

local function refreshInstalledRuntimeReadiness()
    if isServer or wailsProviderExportsReady and targetRuntimeBootstrapComplete then
        wailsRuntimeExportsReady = true
        wailsRuntimeStartedOnce = true
        dropDiagnostics.flushNotReady()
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
                originalCreateThread(function()
                    originalWait(0)
                    targetRuntimeBootstrapComplete = true
                    refreshInstalledRuntimeReadiness()
                end)
            elseif not isServer then
                targetRuntimeBootstrapComplete = true
                refreshInstalledRuntimeReadiness()
            end
        end
    end)
    originalAddEventHandler(stopEventName, function(stoppedResource)
        if stoppedResource == 'Wails' then
            wailsProviderExportsReady = false
            wailsRuntimeExportsReady = false
            ignoredEventCache.entries, ignoredEventCache.count, ignoredEventCache.resetAt = {}, 0, nil
            routingSecretState.value, routingSecretState.askedAt = nil, nil
            routingSecretState.perSender, routingSecretState.tracked = {}, 0
            if privateRouting.onWailsStop then privateRouting.onWailsStop() end
        end
    end)
elseif not isServer then
    wailsProviderExportsReady = true
    targetRuntimeBootstrapComplete = true
    refreshInstalledRuntimeReadiness()
end
if not isServer and originalType(originalTriggerEvent) == 'function' then
    originalPcall(originalTriggerEvent, installedRuntimeProbeEvent, currentResourceName)
end

-- one answer per event name: false = not a valid name, true = valid and nothing special, else a record of
-- flags. names are picked by injected code too, so the table is bounded and long names are never stored
local eventNameMemo = { records = {}, count = 0 }
local validEventName = function(eventName)
    local record = eventNameMemo.records[eventName]
    if record == nil then record = eventNameMemo.describe(eventName) end
    return record ~= false
end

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
function eventNameMemo.describe(eventName)
    if originalType(eventName) ~= 'string' or #eventName > 160 then return false end
    local record = false
    if #eventName >= 1 and originalStringFind(eventName, '[%z\r\n]') == nil then
        record = true
        local exact = ignoredEventExact[eventName] == true
        local prefix = false
        for index = 1, #ignoredEventPrefixes do
            local candidate = ignoredEventPrefixes[index]
            if originalStringSub(eventName, 1, #candidate) == candidate then
                prefix = true
                break
            end
        end
        local normalized = originalStringLower(eventName)
        local oxCallback = normalized == 'ox_lib:validatecallback'
        local ox = oxCallback or originalStringSub(normalized, 1, 8) == '__ox_cb_'
        local xlib = normalized == 'xlib:validatecallback' or originalStringSub(normalized, 1, 10) == '__xlib_cb_'
        local export = originalStringSub(eventName, 1, 13) == '__cfx_export_'
        local rpc = oxCallback or normalized == 'esx:triggerservercallback'
            or normalized == 'qbcore:server:triggercallback'
        if exact or prefix or ox or xlib or export or rpc then
            record = { exact = exact, prefix = prefix, ox = ox, xlib = xlib, export = export, rpc = rpc }
        end
    end
    if eventNameMemo.count >= 2048 then eventNameMemo.records, eventNameMemo.count = {}, 0 end
    eventNameMemo.records[eventName] = record
    eventNameMemo.count = eventNameMemo.count + 1
    return record
end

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

local isCfxLocalExportEvent = function(eventName)
    local record = eventNameMemo.records[eventName]
    if record == nil then record = eventNameMemo.describe(eventName) end
    if record == true or record == false then return false end
    return record.export
end

local eventSubstitution, eventInverseSubstitution = nil, nil

local function generateSubstitution(key)
    local blacklist = { ['^'] = true, [' '] = true, ['\\'] = true }
    local alphabet = ''
    for index = 32, 126 do
        local char = string.char(index)
        if not blacklist[char] then alphabet = alphabet .. char end
    end

    local substitution, inverse = {}, {}
    local shuffled = {}
    for index = 1, #alphabet do shuffled[index] = originalStringSub(alphabet, index, index) end

    local hash = 0
    for index = 1, #key do
        hash = (hash * 31 + key:byte(index)) % 2 ^ 32
    end

    for index = 1, #shuffled do
        local swapWith = (hash % (#shuffled - index + 1)) + index
        shuffled[index], shuffled[swapWith] = shuffled[swapWith], shuffled[index]
        hash = hash + index
    end

    for index = 1, #alphabet do
        local plain = originalStringSub(alphabet, index, index)
        substitution[plain] = shuffled[index]
        inverse[shuffled[index]] = plain
    end
    return substitution, inverse
end

local function substituteString(value, table_)
    return (originalStringGsub(originalTostring(value), '.', table_))
end

local function eventTokenizationReady()
    return eventSubstitution ~= nil and eventInverseSubstitution ~= nil
end

local function convertEvent(eventName)
    if not (eventSubstitution ~= nil and eventInverseSubstitution ~= nil) then return nil end
    local tokenName, substitution = '_WS:' .. originalTostring(eventName), eventSubstitution
    return (originalStringGsub(originalTostring(tokenName), '.', substitution))
end

local function unconvertEvent(tokenName)
    if not eventTokenizationReady() then return nil end
    local decoded = substituteString(tokenName, eventInverseSubstitution)
    if originalStringSub(decoded, 1, 4) ~= '_WS:' then return nil end
    return originalStringSub(decoded, 5)
end

function privateRouting.mode()
    local mode = nil
    originalPcall(function() mode = GlobalState.wailsEventRoutingMode end)
    return mode == 'private'
end

function privateRouting.valid(seed, exactLength)
    return originalType(seed) == 'string' and #seed >= 16 and (exactLength == nil or #seed == exactLength)
end

function privateRouting.acquire()
    if isServer then
        local seeds = nil
        originalPcall(function() seeds = originalExports.Wails:RoutingSeeds() end)
        if originalType(seeds) ~= 'table' or not privateRouting.valid(seeds.real)
            or not privateRouting.valid(seeds.decoy)
        then
            return false
        end
        eventSubstitution, eventInverseSubstitution = generateSubstitution(seeds.real)
        privateRouting.decoy = (generateSubstitution(seeds.decoy))
    else
        local now = originalType(originalGetGameTimer) == 'function' and originalGetGameTimer() or 0
        local asked = privateRouting.askedAt
        if asked ~= nil and now >= asked and now - asked < 500 then return false end
        privateRouting.askedAt = now
        local seed = nil
        originalPcall(function() seed = originalExports.Wails:GetRoutingSeed() end)
        if not privateRouting.valid(seed, 64) or originalStringFind(seed, '^[0-9a-f]+$') == nil then return false end
        eventSubstitution, eventInverseSubstitution = generateSubstitution(seed)
    end
    privateRouting.active = true
    return true
end

function privateRouting.onWailsStop()
    if not privateRouting.active then return end
    eventSubstitution, eventInverseSubstitution, privateRouting.decoy = nil, nil, nil
    privateRouting.active, privateRouting.askedAt = false, nil
    privateRouting.plaintext, privateRouting.plaintextTracked = {}, 0
end

local function refreshEventSubstitution()
    if eventTokenizationReady() then return true end
    if privateRouting.mode() then return privateRouting.acquire() end
    local seed = nil
    originalPcall(function() seed = GlobalState.wailsEventSubstitutionSeed end)
    if originalType(seed) ~= 'string' or #seed < 16 then return false end
    if privateRouting.mode() then return privateRouting.acquire() end
    eventSubstitution, eventInverseSubstitution = generateSubstitution(seed)
    return true
end

local tokenSeedListeners = {}
function privateRouting.runListeners()
    for index = 1, #tokenSeedListeners do originalPcall(tokenSeedListeners[index]) end
end
function privateRouting.retry()
    if not isServer or privateRouting.retrying or originalType(originalCreateThread) ~= 'function'
        or originalType(originalWait) ~= 'function'
    then
        return
    end
    privateRouting.retrying = true
    originalCreateThread(function()
        for _ = 1, 40 do
            originalWait(500)
            if privateRouting.acquire() or eventTokenizationReady() then
                privateRouting.runListeners()
                break
            end
        end
        privateRouting.retrying = false
    end)
end
if originalType(AddStateBagChangeHandler) == 'function' then
    originalPcall(AddStateBagChangeHandler, 'wailsEventSubstitutionSeed', 'global', function(_, _, value)
        if privateRouting.mode() then
            eventSubstitution, eventInverseSubstitution, privateRouting.decoy = nil, nil, nil
            privateRouting.askedAt = nil
            if privateRouting.acquire() then
                privateRouting.runListeners()
            else
                privateRouting.retry()
            end
            return
        end
        privateRouting.active, privateRouting.decoy = false, nil
        if originalType(value) == 'string' and #value >= 16 then
            eventSubstitution, eventInverseSubstitution = generateSubstitution(value)
        else
            eventSubstitution, eventInverseSubstitution = nil, nil
        end
        privateRouting.runListeners()
    end)
end

local isIgnoredEvent = function(eventName)
    local record = eventNameMemo.records[eventName]
    if record == nil then record = eventNameMemo.describe(eventName) end
    if record == false then return false end
    if record ~= true then
        if record.exact then return true end
        if ((record.ox and trustedOxCallbackProtocol) or (record.xlib and trustedXlibCallbackProtocol))
            and isTrustedFrameworkCallbackEvent(eventName)
        then
            return true
        end
        if record.prefix then return true end
    end
    if not wailsRuntimeExportsReady then return false end
    local cache, now = ignoredEventCache, nil
    if originalType(originalGetGameTimer) == 'function' then now = originalGetGameTimer() end
    if originalType(now) ~= 'number' or cache.resetAt == nil or now < cache.resetAt
        or now - cache.resetAt >= 5000 or cache.count >= 1024
    then
        cache.entries, cache.count, cache.resetAt = {}, 0, now
    end
    local cached = cache.entries[eventName]
    if cached ~= nil then return cached end
    local configuredIgnored = false
    local answered = originalPcall(function()
        configuredIgnored = originalExports.Wails:IsInstalledEventIgnored(eventName) == true
    end)
    if answered and originalType(now) == 'number' then
        cache.entries[eventName] = configuredIgnored
        cache.count = cache.count + 1
    end
    return configuredIgnored
end

local function installedRpcName(eventName, name)
    local record = eventNameMemo.records[eventName]
    if record == nil then record = eventNameMemo.describe(eventName) end
    if record == true or record == false or not record.rpc then return nil end
    if originalType(name) ~= 'string' or #name < 1 or #name > 160
        or originalStringFind(name, '[%z\r\n]') ~= nil
    then
        return false
    end
    return name
end

local clientCallerProvenance = nil
local clientFunctionProvenance = nil
local clientChunkClassifier = nil
local reportInjectedServerEvent = nil
local installedGuardSwitches = { codeInjection = true, threadInjection = true, executorApi = true }
-- Call sites the provenance walk accepted, sent to Wails so the server can compare them with its own copy of
-- the file (AntiLoadInjection, beta). Off until Wails says the switch is on.
local callsiteAttestation = { enabled = false, seen = {}, seenCount = 0, queue = {}, queued = 0 }
function callsiteAttestation.note(resource, path, line, defined, last, nativeName, tail)
    local key = resource .. '\0' .. path .. '\0' .. line .. '\0' .. defined .. '\0' .. nativeName
        .. (tail and '\0t' or '')
    if callsiteAttestation.seen[key] ~= nil or callsiteAttestation.seenCount >= 4096 then return end
    callsiteAttestation.seen[key] = true
    callsiteAttestation.seenCount = callsiteAttestation.seenCount + 1
    if callsiteAttestation.queued >= 256 then return end
    callsiteAttestation.queued = callsiteAttestation.queued + 1
    callsiteAttestation.queue[callsiteAttestation.queued] = { resource, path, line, defined, last, nativeName, tail == true }
end
function callsiteAttestation.flush()
    local queued = callsiteAttestation.queued
    if queued == 0 then return end
    local queue, batch, rest = callsiteAttestation.queue, {}, {}
    for index = 1, queued do
        if index <= 64 then batch[index] = queue[index] else rest[index - 64] = queue[index] end
    end
    callsiteAttestation.queue = rest
    callsiteAttestation.queued = queued > 64 and queued - 64 or 0
    originalPcall(function()
        return originalExports.Wails:AttestInstalledCallsites(batch)
    end)
end

if isServer then
    local networkEvents = {}
    local protectedEventCallbacks = {}
    local protectedEventCallbacksDirty = {}
    local protectedEventDispatchers = {}
    local protectedHandlerEntries = {}
    local nextProtectedHandlerHandle = -1

    local fanoutProtectedEvent
    local tokenizedDispatchers = {}
    local routingSignatures = {}
    local routingSignatureCleanup = 0

    local function consumeRoutingSignature(sender, eventName, signature)
        local now = originalGetGameTimer()
        local key = sender .. ':' .. #eventName .. ':' .. eventName .. signature
        if routingSignatures[key] ~= nil then return false end
        routingSignatures[key] = now
        if now - routingSignatureCleanup > 10000 then
            routingSignatureCleanup = now
            for entry, stamp in pairs(routingSignatures) do
                if now - stamp > 10000 then routingSignatures[entry] = nil end
            end
        end
        return true
    end

    local function reportEventViolation(sender, violation, eventName)
        originalPcall(function()
            originalExports.Wails:ReportInstalledEventViolation(sender, violation, eventName)
        end)
    end

    local function dispatchTokenizedEvent(eventName, signature, ...)
        local sender = tonumber(source)
        if not sender or sender <= 0 then return nil end
        if eventInverseSubstitution == nil then return nil end

        if originalType(signature) ~= 'string' then
            reportEventViolation(sender, 'signature_missing', eventName)
            return nil
        end
        local decoded = substituteString(signature, eventInverseSubstitution)
        local stamp, sequence, presentedSecret = string.match(decoded or '', '([^:]+):([^:]+):?([^:]*)')
        if not stamp or not sequence then
            reportEventViolation(sender, 'signature_malformed', eventName)
            return nil
        end
        local stampNumber = tonumber(stamp)
        if not stampNumber or math.abs(originalGetGameTimer() - stampNumber) > 10000 then
            dropDiagnostics.report('signature-stale', eventName, stampNumber
                and ('stamp off by %dms'):format(math.floor(originalGetGameTimer() - stampNumber))
                or 'unreadable stamp', sender)
            return nil
        end
        local enforcedSecret = routingSecretState.server(sender, false)
        if enforcedSecret ~= false and presentedSecret ~= enforcedSecret then
            enforcedSecret = routingSecretState.server(sender, true)
            if enforcedSecret ~= false and presentedSecret ~= enforcedSecret then
                dropDiagnostics.report('routing-secret', eventName,
                    presentedSecret == '' and 'secret missing' or 'secret mismatch', sender)
                return nil
            end
        end
        if not consumeRoutingSignature(sender, eventName, decoded) then
            reportEventViolation(sender, 'signature_replayed', eventName)
            return nil
        end
        return eventName, ...
    end

    local function plaintextRouteRejected(sender, eventName)
        refreshEventSubstitution()
        if privateRouting.active and eventTokenizationReady() and tokenizedDispatchers[eventName] ~= nil then
            local state = privateRouting.plaintextState(sender)
            if state == 'allow' then return false end
            if state == 'drop' then
                dropDiagnostics.report('routing-plaintext', eventName, 'seed never acknowledged', sender)
                return true
            end
        end
        if eventTokenizationReady() and tokenizedDispatchers[eventName] ~= nil then
            reportEventViolation(sender, 'plaintext_route', eventName)
            return true
        end
        return false
    end

    local dispatchProtectedEvent = function(eventName, ...)
        local sender = tonumber(source)
        if sender and sender > 0 and networkEvents[eventName] == true
            and not isIgnoredEvent(eventName)
            and plaintextRouteRejected(sender, eventName)
        then
            return nil
        end

        return fanoutProtectedEvent(eventName, ...)
    end

    fanoutProtectedEvent = function(eventName, ...)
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
        local threadName = callbacks.threadName
        if threadName == nil then
            threadName = 'event ' .. eventName .. ' [wails-installed-dispatch]'
            callbacks.threadName = threadName
        end
        for index = 1, callbackCount do
            local entry = callbacks[index]
            if entry.active == true then
                local callback = entry.callback
                if type(originalCitizenCreateThreadNow) == 'function' then
                    originalCitizenCreateThreadNow(function()
                        callback(originalTableUnpack(packedArgs, 1, packedArgs.n))
                    end, threadName)
                else
                    callback(originalTableUnpack(packedArgs, 1, packedArgs.n))
                end
            end
        end
        return nil
    end

    function privateRouting.plaintextState(sender)
        local now = originalGetGameTimer()
        local entry = privateRouting.plaintext[sender]
        if entry ~= nil and now >= entry.at and now - entry.at < 1000 then return 'allow' end
        local state = 'allow'
        originalPcall(function() state = originalExports.Wails:PlaintextRouteState(sender) end)
        if state ~= 'ban' and state ~= 'drop' then
            state = 'allow'
            if entry == nil then
                privateRouting.plaintextTracked = privateRouting.plaintextTracked + 1
                if privateRouting.plaintextTracked > 4096 then
                    privateRouting.plaintext, privateRouting.plaintextTracked = {}, 1
                end
            end
            privateRouting.plaintext[sender] = { at = now }
        end
        return state
    end

    function privateRouting.ensureDecoy(eventName)
        if privateRouting.decoy == nil or privateRouting.decoyDispatchers[eventName] ~= nil then return end
        if originalType(originalRegisterNetEvent) ~= 'function' then return end
        local decoyName = (originalStringGsub('_WS:' .. originalTostring(eventName), '.', privateRouting.decoy))
        privateRouting.decoyDispatchers[eventName] = true
        local ok, registration = originalPcall(function()
            originalRegisterNetEvent(decoyName)
            return originalAddEventHandler(decoyName, function()
                local sender = tonumber(source)
                if sender and sender > 0 then reportEventViolation(sender, 'decoy_route', eventName) end
            end)
        end)
        privateRouting.decoyDispatchers[eventName] = ok and (registration or true) or nil
    end

    local function ensureTokenizedDispatcher(eventName)
        if tokenizedDispatchers[eventName] ~= nil then return true end
        if not eventTokenizationReady() then return false end
        if originalType(originalRegisterNetEvent) ~= 'function' then return false end
        local tokenName = convertEvent(eventName)
        if originalType(tokenName) ~= 'string' then return false end
        tokenizedDispatchers[eventName] = true
        local ok, registration = originalPcall(function()
            originalRegisterNetEvent(tokenName)
            return originalAddEventHandler(tokenName, function(signature, ...)
                local verified = dispatchTokenizedEvent(eventName, signature, ...)
                if verified == nil then return nil end
                return fanoutProtectedEvent(eventName, ...)
            end)
        end)
        if not ok then
            tokenizedDispatchers[eventName] = nil
            return false
        end
        tokenizedDispatchers[eventName] = registration or true
        privateRouting.ensureDecoy(eventName)
        return true
    end

    local function ensureProtectedDispatcher(eventName)
        refreshEventSubstitution()
        ensureTokenizedDispatcher(eventName)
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

    tokenSeedListeners[#tokenSeedListeners + 1] = function()
        local stale = {}
        for eventName, registration in pairs(tokenizedDispatchers) do
            stale[#stale + 1] = { name = eventName, registration = registration }
        end
        for index = 1, #stale do
            local registration = stale[index].registration
            if registration ~= true and type(originalRemoveEventHandler) == 'function' then
                originalPcall(originalRemoveEventHandler, registration)
            end
            tokenizedDispatchers[stale[index].name] = nil
        end
        for eventName, registration in pairs(privateRouting.decoyDispatchers) do
            if registration ~= true and type(originalRemoveEventHandler) == 'function' then
                originalPcall(originalRemoveEventHandler, registration)
            end
            privateRouting.decoyDispatchers[eventName] = nil
        end
        if not eventTokenizationReady() then return end
        local registered = 0
        for eventName in pairs(protectedEventDispatchers) do
            if ensureTokenizedDispatcher(eventName) then registered = registered + 1 end
        end
        if registered > 0 and type(originalCreateThread) == 'function' and type(originalWait) == 'function' then
            originalCreateThread(function()
                for _ = 1, 20 do
                    if wailsRuntimeExportsReady then break end
                    originalWait(500)
                end
                dropDiagnostics.report('routes-reregistered', currentResourceName,
                    ('%d route(s) registered, %d replaced'):format(registered, #stale))
            end)
        end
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
            if not wailsRuntimeExportsReady and not wailsRuntimeStartedOnce then return originalGetConvar(varName, ...) end
            if not wailsRuntimeExportsReady then return '' end
            local blocked = false
            originalPcall(function()
                blocked = originalExports.Wails:CheckInstalledConvarAccess(varName, 'lua') == true
            end)
            if blocked then return '' end
            return originalGetConvar(varName, ...)
        end
    end
    if type(originalPerformHttpRequest) == 'function' then
        PerformHttpRequest = function(url, callback, method, data, headers, ...)
            if not wailsRuntimeExportsReady and not wailsRuntimeStartedOnce then
                return originalPerformHttpRequest(url, callback, method, data, headers, ...)
            end
            if not wailsRuntimeExportsReady then return nil end
            local blocked = false
            originalPcall(function()
                blocked = originalExports.Wails:CheckInstalledHttpRequest(url) == true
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

    local ESCROW_SOURCE = '=?'
    local ESCROW_CALLSITE_FILE = '?escrow'
    local isEscrowResource
    local externalCallsiteVerified

    -- raw chunk name -> relative file of this resource, only for names that already passed every check below
    local ownSourceFiles = { files = {}, count = 0 }

    local function managedCallerInfo(nativeName)
        if originalType(originalDebugGetInfo) ~= 'function' then return false end
        local expectedPrefix = '@' .. currentResourceName .. '/'
        for level = 3, 100 do
            local info = originalDebugGetInfo(level, 'Sl')
            if not info then break end
            local knownFile = ownSourceFiles.files[info.source]
            if knownFile ~= nil then
                local knownLine = tonumber(info.currentline)
                if knownLine and knownLine == originalMathFloor(knownLine)
                    and knownLine >= 1 and knownLine <= 10000000
                then
                    return { file = knownFile, line = knownLine }
                end
            end
            local sourceName = info.source
            if originalType(sourceName) == 'string'
                and originalStringSub(sourceName, 1, 2) == '@@'
                and originalStringSub(sourceName, 1, 16) ~= '@@clientloader: '
            then
                sourceName = originalStringSub(sourceName, 2)
            end
            if sourceName == ESCROW_SOURCE and isEscrowResource() then
                return { file = ESCROW_CALLSITE_FILE, line = 1, opaque = true }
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
                    if originalType(info.source) == 'string' then
                        if ownSourceFiles.count >= 512 then ownSourceFiles.files, ownSourceFiles.count = {}, 0 end
                        ownSourceFiles.files[info.source] = relativeSource
                        ownSourceFiles.count = ownSourceFiles.count + 1
                    end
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
            local externalLine = externalCallsiteVerified and externalCallsiteVerified(info, sourceName, nativeName)
            if externalLine then return { file = sourceName, line = externalLine } end
        end
        return false
    end

    local provenance = {
        ownPrefix = '@' .. originalStringLower(currentResourceName or '') .. '/',
        ownExact = {}, ownPatterns = {}, externalResources = {},
        files = {}, frames = {}, frameCount = 0, callsites = {},
        moduleLibraries = { ['@ox_lib/'] = true, ['@esx_lib/'] = true },
        loadResourceFile = LoadResourceFile, getInfo = originalDebugGetInfo,
        gmatch = string.gmatch, match = string.match, toNumber = tonumber,
    }
    if originalType(originalDebugGetInfo) == 'function' then
        local selfInfo = originalDebugGetInfo(1, 'S')
        provenance.selfSource = originalType(selfInfo) == 'table' and selfInfo.source or nil
    end
    function provenance.globPattern(glob)
        local escaped = originalStringGsub(glob, '[%^%$%(%)%%%.%[%]%+%-%?]', '%%%0')
        escaped = originalStringGsub(escaped, '%*%*/?', '\1')
        escaped = originalStringGsub(escaped, '%*', '[^/]*')
        escaped = originalStringGsub(escaped, '\1', '.*')
        return '^' .. escaped .. '$'
    end
    if originalType(originalGetNumResourceMetadata) == 'function'
        and originalType(originalGetResourceMetadata) == 'function'
    then
        for _, metadataKey in ipairs({ 'client_script', 'shared_script', 'file' }) do
            local countOk, count = originalPcall(originalGetNumResourceMetadata, currentResourceName, metadataKey)
            if countOk and originalType(count) == 'number' and count == originalMathFloor(count)
                and count >= 0 and count <= 1024
            then
                if metadataKey == 'client_script' then provenance.manifestKnown = true end
                for index = 0, count - 1 do
                    local valueOk, value = originalPcall(originalGetResourceMetadata, currentResourceName, metadataKey, index)
                    if valueOk and originalType(value) == 'string' and #value >= 1 and #value <= 512 then
                        value = originalStringLower(originalStringGsub(value, '\\', '/'))
                        if originalStringSub(value, 1, 1) == '@' then
                            local slash = originalStringFind(value, '/', 2, true)
                            if value == '@wails/stuff/clientloader/clientloader.lua' then
                                provenance.loaderStubDeclared = true
                                value = nil
                            elseif slash and originalStringSub(value, 1, slash) == provenance.ownPrefix then
                                value = originalStringSub(value, slash + 1)
                            elseif slash and originalStringSub(value, 1, 13) ~= '@wails/stuff/' then
                                provenance.externalResources[originalStringSub(value, 1, slash)] = true
                                value = nil
                            else
                                value = nil
                            end
                        end
                        value = value and normalizeDeclaredClientSource(value) or nil
                        if value and originalStringFind(value, '*', 1, true) then
                            provenance.ownPatterns[#provenance.ownPatterns + 1] = provenance.globPattern(value)
                        elseif value then
                            provenance.ownExact[value] = true
                        end
                    end
                end
            end
        end
    end

    local escrowMarked = nil
    isEscrowResource = function()
        if escrowMarked ~= nil then return escrowMarked end
        escrowMarked = false
        if originalType(originalGetResourceMetadata) == 'function' then
            local ok, marker = originalPcall(originalGetResourceMetadata, currentResourceName, 'wails_shared_escrow', 0)
            escrowMarked = ok and marker == '1'
        end
        return escrowMarked
    end

    function provenance.declared(relative)
        if provenance.ownExact[relative] then return true end
        for index = 1, #provenance.ownPatterns do
            if originalStringFind(relative, provenance.ownPatterns[index]) then return true end
        end
        return false
    end

    function provenance.oxLibModule(path, imported)
        local module, context = provenance.match(path,
            imported and '^imports/([%w_]+)/(%a+)%.lua$' or '^([%w_]+)/(%a+)%.lua$')
        if not module or (context ~= 'client' and context ~= 'server') then return nil end
        return module, context
    end
    function provenance.composeOxLibModule(resourceName, module, context)
        local dir = 'imports/' .. module .. '/'
        local chunk = provenance.loadResourceFile(resourceName, dir .. context .. '.lua')
        local shared = provenance.loadResourceFile(resourceName, dir .. 'shared.lua')
        if originalType(chunk) ~= 'string' then chunk = nil end
        if originalType(shared) == 'string' then
            chunk = chunk and (shared .. '\n' .. chunk) or shared
        end
        return chunk
    end

    function provenance.classifyUncached(source)
        if originalType(source) ~= 'string' then return 'foreign' end
        if source == provenance.selfSource then
            local selfName = originalStringLower(originalStringGsub(source, '\\', '/'))
            if originalStringSub(selfName, 1, 2) == '@@' then selfName = originalStringSub(selfName, 2) end
            if selfName == '@wails/stuff/shared/shared.lua' then return 'shared', 'Wails', 'stuff/shared/shared.lua' end
            return 'shared'
        end
        if originalStringSub(source, 1, 16) == '@@clientloader: ' then
            local relativeSource = normalizeDeclaredClientSource(originalStringSub(source, 17))
            return relativeSource and declaredClientloaderSources[relativeSource] == true and 'loader' or 'forged-file'
        end
        local name = originalStringGsub(source, '\\', '/')
        if originalStringSub(name, 1, 2) == '@@' then name = originalStringSub(name, 2) end
        local lower = originalStringLower(name)
        if originalStringSub(lower, 1, 10) == '@citizen:/' or originalStringSub(lower, 1, 9) == 'citizen:/' then
            return 'runtime'
        end
        if lower == '@wails/stuff/shared/shared.lua' then return 'shared', 'Wails', 'stuff/shared/shared.lua' end
        if lower == '@wails/stuff/clientloader/clientloader.lua' then
            if not provenance.loaderStubDeclared then return 'forged-file' end
            return 'wails', 'Wails', 'stuff/clientloader/clientloader.lua'
        end
        if source == ESCROW_SOURCE then return isEscrowResource() and 'opaque' or 'foreign' end
        if originalStringSub(lower, 1, 1) ~= '@' then return 'foreign' end
        local slash = originalStringFind(lower, '/', 2, true)
        if not slash then return 'foreign' end
        local path = originalStringGsub(originalStringGsub(originalStringSub(name, slash + 1), '^%./', ''), '/%./', '/')
        if originalStringSub(lower, 1, slash) == provenance.ownPrefix then
            local relative = originalStringLower(path)
            if not provenance.manifestKnown or provenance.declared(relative) then
                return 'own', currentResourceName, path
            end
            if provenance.moduleLibraries[provenance.ownPrefix] then
                local module, context = provenance.oxLibModule(path, false)
                local dir = module and originalStringLower('imports/' .. module .. '/')
                if dir and (provenance.declared(dir .. 'shared.lua') or provenance.declared(dir .. context .. '.lua'))
                    and provenance.file(currentResourceName, '\1' .. module .. '/' .. context)
                then
                    return 'own', currentResourceName, '\1' .. module .. '/' .. context
                end
            end
            return 'forged-file'
        end
        local prefix = originalStringSub(lower, 1, slash)
        if provenance.externalResources[prefix] then
            local resourceName = originalStringSub(name, 2, slash - 1)
            if provenance.moduleLibraries[prefix] then
                local module, context = provenance.oxLibModule(path, true)
                if module then return 'external', resourceName, '\1' .. module .. '/' .. context end
            end
            return 'external', resourceName, path
        end
        return 'foreign'
    end

    provenance.classified, provenance.classifiedCount = {}, 0
    function provenance.classify(source)
        if originalType(source) ~= 'string' then return 'foreign' end
        local cached = provenance.classified[source]
        if cached then return cached[1], cached[2], cached[3] end
        local class, resourceName, path = provenance.classifyUncached(source)
        if provenance.classifiedCount < 512 then
            provenance.classifiedCount = provenance.classifiedCount + 1
            provenance.classified[source] = { class, resourceName, path }
        end
        return class, resourceName, path
    end

    function provenance.file(resourceName, path)
        local key = resourceName .. '\0' .. path
        local cached = provenance.files[key]
        if cached ~= nil then return cached or nil end
        local ok, text
        local module, context = provenance.match(path, '^\1([%w_]+)/(%a+)$')
        if module then
            ok, text = originalPcall(provenance.composeOxLibModule, resourceName, module, context)
        else
            ok, text = originalPcall(provenance.loadResourceFile, resourceName, path)
        end
        if not ok or originalType(text) ~= 'string' or #text == 0 or #text > 8388608
            or originalStringSub(text, 1, 4) == 'FXAP' or originalStringFind(text, '\0', 1, true) ~= nil
        then
            provenance.files[key] = false
            return nil
        end
        local lines, count, position = {}, 0, 1
        while true do
            local lineEnd = originalStringFind(text, '\n', position, true)
            count = count + 1
            lines[count] = originalStringSub(text, position, (lineEnd or (#text + 1)) - 1)
            if not lineEnd then break end
            position = lineEnd + 1
        end
        local entry = { text = text, lines = lines, count = count, names = {} }
        provenance.files[key] = entry
        return entry
    end

    function provenance.frameVerdict(info, resourceName, path)
        local currentLine = provenance.toNumber(info.currentline) or -1
        local lineDefined = provenance.toNumber(info.linedefined) or -1
        local byLine = provenance.frames[info.source]
        local key = currentLine * 16777216 + lineDefined
        if byLine and byLine[key] ~= nil then return byLine[key] end
        local verdict = true
        local entry = provenance.file(resourceName, path)
        if entry and currentLine >= 1 then
            if currentLine > entry.count or lineDefined > entry.count then
                verdict = 'forged-line'
            elseif info.what == 'Lua' and lineDefined >= 1
                and not originalStringFind(entry.lines[lineDefined], 'function', 1, true)
            then
                verdict = 'forged-function'
            end
        end
        if provenance.frameCount >= 8192 then provenance.frames, provenance.frameCount = {}, 0 end
        if not provenance.frames[info.source] then provenance.frames[info.source] = {} end
        provenance.frames[info.source][key] = verdict
        provenance.frameCount = provenance.frameCount + 1
        return verdict
    end

    function provenance.callsite(resourceName, path, line, nativeName)
        local entry = provenance.file(resourceName, path)
        if not entry or line < 1 or line > entry.count then return true end
        local names = entry.names[nativeName]
        if names == nil then
            names = false
            if originalStringFind(entry.text, nativeName, 1, true)
                or originalStringFind(entry.text, 'InvokeNative', 1, true)
            then
                names = { nativeName, 'InvokeNative' }
                for alias in provenance.gmatch(entry.text, '([%w_%.:]+)%s*=%s*[%w_%.]-' .. nativeName .. '%f[^%w_]') do
                    local last = provenance.match(alias, '([%w_]+)$')
                    if last and last ~= nativeName and #names < 34 then names[#names + 1] = last end
                end
            end
            entry.names[nativeName] = names
        end
        if names == false then return true end
        local text = entry.lines[line]
        for index = 1, #names do
            if originalStringFind(text, names[index], 1, true) then return true end
        end
        return false
    end

    externalCallsiteVerified = function(info, source, nativeName)
        if originalType(nativeName) ~= 'string' or originalType(source) ~= 'string' then return nil end
        local class, resourceName, path = provenance.classify(source)
        if class ~= 'external' then return nil end
        local line = provenance.toNumber(info.currentline)
        if not line or line ~= originalMathFloor(line) or line < 1 or line > 10000000 then return nil end
        local entry = provenance.file(resourceName, path)
        if not entry or line > entry.count then return nil end
        if provenance.frameVerdict(info, resourceName, path) ~= true then return nil end
        if provenance.callsite(resourceName, path, line, nativeName) ~= true then return nil end
        if entry.names[nativeName] == false then return nil end
        return line
    end

    -- never call this in a tail call (return f(...)), the resource frame is gone then
    function provenance.check(nativeName, allowRuntimeCaller)
        local getInfo = provenance.getInfo
        if originalType(getInfo) ~= 'function' then return nil end
        local classified, toNumber = provenance.classified, provenance.toNumber
        local badClass = provenance.badClass
        local frames = provenance.frames
        local haveDirect, wrapperTail = false, false
        local directClass, directResource, directPath, directLine, directDefined, directLast
        for level = 2, 100 do
            local info = getInfo(level, 'Slt')
            if originalType(info) ~= 'table' then break end
            local what = info.what
            if what == 'Lua' or what == 'main' then
                local source = info.source
                local cached = classified[source]
                if not cached then cached = { provenance.classify(source) } end
                local class, resourceName, path = cached[1], cached[2], cached[3]
                if badClass[class] then
                    return class == 'foreign' and 'injected' or class
                end
                local currentLine
                if resourceName then
                    currentLine = toNumber(info.currentline) or -1
                    local byLine = frames[source]
                    local verdict = byLine and byLine[currentLine * 16777216 + (toNumber(info.linedefined) or -1)]
                    if verdict == nil then
                        verdict = provenance.frameVerdict(info, resourceName, path)
                        frames = provenance.frames
                    end
                    if verdict ~= true then return verdict end
                end
                if not haveDirect then
                    if class == 'shared' then
                        wrapperTail = info.istailcall == true
                    else
                        haveDirect = true
                        directClass, directResource, directPath = class, resourceName, path
                        directLine = currentLine or toNumber(info.currentline) or -1
                        directDefined = toNumber(info.linedefined) or -1
                        directLast = toNumber(info.lastlinedefined) or -1
                    end
                end
            end
        end
        if not haveDirect then return 'injected' end
        if directClass ~= 'own' and directClass ~= 'external' and directClass ~= 'loader'
            and directClass ~= 'wails' and directClass ~= 'opaque'
            and not (allowRuntimeCaller and directClass == 'runtime')
        then
            return 'injected'
        end
        if not wrapperTail and (directClass == 'own' or directClass == 'external') then
            local byNative = provenance.callsites[nativeName]
            if not byNative then
                byNative = {}
                provenance.callsites[nativeName] = byNative
            end
            local byPath = byNative[directPath]
            if not byPath then
                byPath = {}
                byNative[directPath] = byPath
            end
            local ok = byPath[directLine]
            if ok == nil then
                ok = provenance.callsite(directResource, directPath, directLine, nativeName)
                byPath[directLine] = ok
            end
            if not ok then return 'forged-callsite' end
        end
        if callsiteAttestation.enabled and (directClass == 'own' or directClass == 'external')
            and originalType(directPath) == 'string' and originalStringSub(directPath, 1, 1) ~= '\1'
        then
            callsiteAttestation.note(directResource, directPath, directLine, directDefined, directLast, nativeName, wrapperTail)
        end
        return nil
    end
    provenance.badClass = { foreign = true, ['forged-file'] = true }
    clientCallerProvenance = provenance.check

    function provenance.judgeFunction(fn)
        local getInfo = provenance.getInfo
        if originalType(getInfo) ~= 'function' or originalType(fn) ~= 'function' then return nil end
        local info = getInfo(fn, 'S')
        if originalType(info) ~= 'table' or (info.what ~= 'Lua' and info.what ~= 'main') then return nil end
        local class, resourceName, path = provenance.classify(info.source)
        if class == 'foreign' then return 'injected' end
        if class == 'forged-file' then return class end
        if resourceName then
            local lineDefined = provenance.toNumber(info.linedefined) or -1
            local entry = provenance.file(resourceName, path)
            if entry and lineDefined >= 1 then
                if lineDefined > entry.count then return 'forged-line' end
                if not originalStringFind(entry.lines[lineDefined], 'function', 1, true) then
                    return 'forged-function'
                end
            end
        end
        return nil
    end
    clientFunctionProvenance = provenance.judgeFunction
    clientChunkClassifier = function(source)
        local cached = provenance.classified[source]
        if cached then return cached[1], cached[2], cached[3] end
        return provenance.classifyUncached(source)
    end

    local authoritativeServerCallback = function()
        if type(originalRawget) ~= 'function' or originalRawget(_G, 'source') ~= 65535
            or type(originalGetInvokingResource) ~= 'function'
        then
            return false
        end
        local ok, invokingResource = pcall(originalGetInvokingResource)
        return ok and (invokingResource == nil or invokingResource == false)
    end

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

    local foreignTriggerReportedAt = {}
    local function reportForeignLocalTrigger(eventName)
        if not wailsRuntimeExportsReady or type(originalGetInvokingResource) ~= 'function' then return end
        local invokingOk, invokingResource = originalPcall(originalGetInvokingResource)
        if not invokingOk or originalType(invokingResource) ~= 'string'
            or #invokingResource < 1 or #invokingResource > 64
        then
            return
        end
        if invokingResource == 'monitor' then
            if originalStringSub(eventName, 1, 5) == 'chat:' or originalStringSub(eventName, 1, 8) == 'freecam:' then
                return
            end
        else
            local stateOk, invokingState = originalPcall(originalGetResourceState, invokingResource)
            if not stateOk or invokingState == 'started' or invokingState == 'starting'
                or invokingState == 'stopping'
            then
                return
            end
        end
        local now = originalType(originalGetGameTimer) == 'function' and originalGetGameTimer() or 0
        local last = foreignTriggerReportedAt[eventName]
        if last and now >= last and now - last < 5000 then return end
        local tracked = 0
        for _ in pairs(foreignTriggerReportedAt) do tracked = tracked + 1 end
        if tracked >= 256 then foreignTriggerReportedAt = {} end
        foreignTriggerReportedAt[eventName] = now
        originalPcall(function()
            originalExports.Wails:ReportInstalledForeignTrigger(eventName, invokingResource)
        end)
    end

    local txAdminChatSuggestionEvents = {
        ['chat:addSuggestion'] = true, ['chat:addSuggestions'] = true, ['chat:removeSuggestion'] = true,
    }
    local function txAdminChatSuggestion(eventName)
        if txAdminChatSuggestionEvents[eventName] ~= true or type(originalGetInvokingResource) ~= 'function' then
            return false
        end
        local invokingOk, invokingResource = originalPcall(originalGetInvokingResource)
        return invokingOk and invokingResource == 'monitor'
    end

    local function foreignLocalDispatchBlocked(eventName)
        if not installedResourceCrossResourceLocalCallback(eventName)
            and localEventDispatchActive[eventName] ~= true
            and not txAdminChatSuggestion(eventName)
        then
            reportForeignLocalTrigger(eventName)
            return true
        end
        return false
    end

    local function guardedClientHandler(eventName, callback)
        if type(callback) ~= 'function' then return callback end
        return function(...)
            if not wailsRuntimeExportsReady and not wailsRuntimeStartedOnce then return callback(...) end
            if not wailsRuntimeExportsReady then
                dropDiagnostics.notReady(eventName)
                return nil
            end
            if clientNetworkEvents[eventName] == true
                and not authoritativeServerCallback()
                and not isIgnoredEvent(eventName)
                and foreignLocalDispatchBlocked(eventName)
            then
                dropDiagnostics.report('local-dispatch-blocked', eventName, dropDiagnostics.invoker() .. dropDiagnostics.source())
                return
            end
            return callback(...)
        end
    end

    if not guardOnly and type(originalAddEventHandler) == 'function' then
        AddEventHandler = function(eventName, callback)
            if not validEventName(eventName) or isIgnoredEvent(eventName) then
                return originalAddEventHandler(eventName, callback)
            end
            return originalAddEventHandler(eventName, guardedClientHandler(eventName, callback))
        end
    end
    if not guardOnly and type(originalRegisterNetEvent) == 'function' then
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

    local localTriggerDecisions = { at = {}, blocked = {}, count = 0 }
    local function injectedLocalTriggerBlocked(eventName)
        if not wailsRuntimeExportsReady or not installedGuardSwitches.codeInjection
            or originalType(clientCallerProvenance) ~= 'function'
            or originalType(eventName) ~= 'string' or #eventName < 1 or #eventName > 96
        then
            return false
        end
        local ok, finding = originalPcall(clientCallerProvenance, 'TriggerEvent', true)
        if not ok or finding == nil then return false end
        local key = eventName .. '\0' .. finding
        local now = originalType(originalGetGameTimer) == 'function' and originalGetGameTimer() or 0
        local last = localTriggerDecisions.at[key]
        if last and now >= last and now - last < 5000 then return localTriggerDecisions.blocked[key] == true end
        if last == nil then
            localTriggerDecisions.count = localTriggerDecisions.count + 1
            if localTriggerDecisions.count > 256 then
                localTriggerDecisions.at, localTriggerDecisions.blocked, localTriggerDecisions.count = {}, {}, 1
            end
        end
        localTriggerDecisions.at[key] = now
        local reportOk, accepted = originalPcall(function()
            return originalExports.Wails:ReportInstalledInjection('TriggerEvent', eventName, finding)
        end)
        local blocked = reportOk and accepted == true
        localTriggerDecisions.blocked[key] = blocked
        return blocked
    end

    if guardOnly and type(originalTriggerEvent) == 'function' then
        TriggerEvent = function(eventName, ...)
            if originalType(eventName) == 'string' and not isCfxLocalExportEvent(eventName)
                and installedGuardSwitches.codeInjection
                and injectedLocalTriggerBlocked(eventName)
            then
                return nil
            end
            return originalTriggerEvent(eventName, ...)
        end
    end

    local function triggerNetEventLocally(eventName, ...)
        if not managedCallerInfo('TriggerEvent') then
            dropDiagnostics.report('local-trigger-no-caller', eventName)
            return nil
        end
        local previousDispatch = localEventDispatchActive[eventName]
        if clientNetworkEvents[eventName] == true then localEventDispatchActive[eventName] = true end
        local results = originalTablePack(originalPcall(originalTriggerEvent, eventName, ...))
        localEventDispatchActive[eventName] = previousDispatch
        if results[1] ~= true then originalError(results[2], 0) end
        return originalTableUnpack(results, 2, results.n)
    end

    if not guardOnly and type(originalTriggerEvent) == 'function' then
        TriggerEvent = function(eventName, ...)
            if not wailsRuntimeExportsReady and not wailsRuntimeStartedOnce then
                return originalTriggerEvent(eventName, ...)
            end
            if not wailsRuntimeExportsReady then
                dropDiagnostics.notReady(eventName)
                return nil
            end
            local record = eventNameMemo.records[eventName]
            if record == nil then record = eventNameMemo.describe(eventName) end
            if record == false then return nil end
            if (record ~= true and record.export) or isIgnoredEvent(eventName) then
                return originalTriggerEvent(eventName, ...)
            end
            if installedGuardSwitches.codeInjection and injectedLocalTriggerBlocked(eventName) then
                return nil
            end
            if clientNetworkEvents[eventName] ~= true then
                return originalTriggerEvent(eventName, ...)
            end
            return triggerNetEventLocally(eventName, ...)
        end
    end

    local installedEventAuthorizer = nil
    local installedEventAuthorizerProbeRetryMs = 250
    local lastInstalledEventAuthorizerProbeAt = nil
    local function acquireInstalledEventAuthorizer()
        if not wailsRuntimeExportsReady then return nil end
        if type(installedEventAuthorizer) == 'function' then return installedEventAuthorizer end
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
            return originalExports.Wails:RegisterInstalledEventBridge('lua')
        end)
        if ok and type(authorizer) == 'function' then
            installedEventAuthorizer = authorizer
            lastInstalledEventAuthorizerProbeAt = nil
        end
        return installedEventAuthorizer
    end

    local function authorizeInstalledServerEvent(eventName, caller, packedArgs)
        if not validEventName(eventName) then return false, 'invalid-name' end
        local rpcName = installedRpcName(eventName, packedArgs[1])
        if rpcName == false then return false, 'invalid-callback-name' end
        if type(caller) ~= 'table' then return false, 'no-managed-caller' end
        local authorizer = acquireInstalledEventAuthorizer()
        if type(authorizer) ~= 'function' then return nil, 'pending' end
        local ok, result = originalPcall(authorizer, eventName, caller.file, caller.line, rpcName or '')
        if ok ~= true then
            installedEventAuthorizer = nil
            lastInstalledEventAuthorizerProbeAt = nil
            return nil, 'pending'
        end
        if result == true then return true end
        if result == 'pending' then return nil, 'pending' end
        return false, 'bridge-refused'
    end

    local generateRoutingSignature

    local function dispatchInstalledServerEvent(record)
        local originalTrigger = record.latent and originalTriggerLatentServerEvent or originalTriggerServerEvent
        if type(originalTrigger) ~= 'function' then return nil end

        local sendName = record.eventName
        local signature = nil
        refreshEventSubstitution()
        if eventTokenizationReady() then
            local tokenName = convertEvent(record.eventName)
            if originalType(tokenName) == 'string' then
                sendName = tokenName
                signature = generateRoutingSignature()
            end
        end

        local results
        if record.latent then
            if signature ~= nil then
                results = originalTablePack(originalPcall(
                    originalTrigger,
                    sendName,
                    record.bps,
                    signature,
                    originalTableUnpack(record.args, 1, record.args.n)
                ))
            else
                results = originalTablePack(originalPcall(
                    originalTrigger,
                    sendName,
                    record.bps,
                    originalTableUnpack(record.args, 1, record.args.n)
                ))
            end
        elseif signature ~= nil then
            results = originalTablePack(originalPcall(
                originalTrigger,
                sendName,
                signature,
                originalTableUnpack(record.args, 1, record.args.n)
            ))
        else
            results = originalTablePack(originalPcall(
                originalTrigger,
                sendName,
                originalTableUnpack(record.args, 1, record.args.n)
            ))
        end
        if results[1] ~= true then originalError(results[2], 0) end
        return originalTableUnpack(results, 2, results.n)
    end

    local function authorizeAndDispatchInstalledServerEvent(record)
        local bootstrapAllowed, bootstrapState = authorizeInstalledServerEvent(
            record.eventName,
            record.caller,
            record.args
        )
        if bootstrapAllowed == true or bootstrapState == 'pending' then
            return dispatchInstalledServerEvent(record)
        end
        dropDiagnostics.report('server-event-dropped', record.eventName, bootstrapState or 'refused')
        return nil
    end

    local routingSequence = math.random(1000, 9999)
    local lastRoutingStamp = 0

    generateRoutingSignature = function()
        local stampOk, stamp = originalPcall(GetNetworkTime)
        if not stampOk or originalType(stamp) ~= 'number' or stamp <= lastRoutingStamp then
            stamp = lastRoutingStamp + 1
        end
        lastRoutingStamp = stamp
        routingSequence = routingSequence + 1
        if routingSequence > 65535 then routingSequence = 1000 end
        local plain = string.format('%d:%d', stamp, routingSequence)
        local secret = routingSecretState.client()
        if secret ~= nil then plain = plain .. ':' .. secret end
        return substituteString(plain, eventSubstitution)
    end

    local function bootstrapServerSend(originalTrigger, eventName, bps, latent, ...)
        refreshEventSubstitution()
        if not eventTokenizationReady() or isIgnoredEvent(eventName) then
            if latent then return originalTrigger(eventName, bps, ...) end
            return originalTrigger(eventName, ...)
        end
        local tokenName = convertEvent(eventName)
        if originalType(tokenName) ~= 'string' then
            if latent then return originalTrigger(eventName, bps, ...) end
            return originalTrigger(eventName, ...)
        end
        local signature = generateRoutingSignature()
        if latent then return originalTrigger(tokenName, bps, signature, ...) end
        return originalTrigger(tokenName, signature, ...)
    end

    local function sendManagedServerEvent(eventName, ...)
        local caller = managedCallerInfo('TriggerServerEvent')
        if originalType(caller) ~= 'table' and reportInjectedServerEvent then
            reportInjectedServerEvent('TriggerServerEvent', eventName)
        end
        local record = { eventName = eventName, caller = caller, args = originalTablePack(...), latent = false }
        return authorizeAndDispatchInstalledServerEvent(record)
    end
    local function sendManagedLatentServerEvent(eventName, bps, ...)
        local caller = managedCallerInfo('TriggerLatentServerEvent')
        if originalType(caller) ~= 'table' and reportInjectedServerEvent then
            reportInjectedServerEvent('TriggerLatentServerEvent', eventName)
        end
        local record = { eventName = eventName, caller = caller, args = originalTablePack(...), bps = bps, latent = true }
        return authorizeAndDispatchInstalledServerEvent(record)
    end

    if not guardOnly and type(originalTriggerServerEvent) == 'function' then
        TriggerServerEvent = function(eventName, ...)
            if not wailsRuntimeExportsReady and not wailsRuntimeStartedOnce then
                return bootstrapServerSend(originalTriggerServerEvent, eventName, nil, false, ...)
            end
            if not wailsRuntimeExportsReady then
                dropDiagnostics.notReady(eventName)
                return nil
            end
            if isIgnoredEvent(eventName) then return originalTriggerServerEvent(eventName, ...) end
            return sendManagedServerEvent(eventName, ...)
        end
    end
    if not guardOnly and type(originalTriggerLatentServerEvent) == 'function' then
        TriggerLatentServerEvent = function(eventName, bps, ...)
            if not wailsRuntimeExportsReady and not wailsRuntimeStartedOnce then
                return bootstrapServerSend(originalTriggerLatentServerEvent, eventName, bps, true, ...)
            end
            if not wailsRuntimeExportsReady then
                dropDiagnostics.notReady(eventName)
                return nil
            end
            if isIgnoredEvent(eventName) then return originalTriggerLatentServerEvent(eventName, bps, ...) end
            return sendManagedLatentServerEvent(eventName, bps, ...)
        end
    end

    local bridge = { byte = string.byte, char = string.char, layoutOk = false }
    originalPcall(function()
        bridge.raw = _G.TriggerServerEventInternal
        bridge.rawLatent = _G.TriggerLatentServerEventInternal
    end)
    if not guardOnly and originalType(bridge.raw) == 'function'
        and originalType(bridge.rawLatent) == 'function' and originalType(msgpack) == 'table'
    then
        local twoOk, two = originalPcall(function() return msgpack.pack_args('a', 'b') end)
        local noneOk, none = originalPcall(function() return msgpack.pack_args() end)
        bridge.layoutOk = twoOk and noneOk and two == '\146\161a\161b' and none == '\144'
    end

    function bridge.prepend(payload, element)
        local length = #element
        if length > 255 then return nil end
        local head = bridge.byte(payload, 1)
        if head == nil then return nil end
        local packed = (length < 32 and bridge.char(160 + length) or bridge.char(217, length)) .. element
        if head >= 144 and head <= 158 then
            return bridge.char(head + 1) .. packed .. originalStringSub(payload, 2)
        elseif head == 159 then
            return '\220\0\16' .. packed .. originalStringSub(payload, 2)
        elseif head == 220 then
            local high, low = bridge.byte(payload, 2, 3)
            if low == nil then return nil end
            local count = high * 256 + low + 1
            if count > 65535 then return '\221\0\1\0\0' .. packed .. originalStringSub(payload, 4) end
            return bridge.char(220, originalMathFloor(count / 256), count % 256) .. packed
                .. originalStringSub(payload, 4)
        elseif head == 221 then
            local b1, b2, b3, b4 = bridge.byte(payload, 2, 5)
            if b4 == nil then return nil end
            local count = ((b1 * 256 + b2) * 256 + b3) * 256 + b4 + 1
            if count > 4294967295 then return nil end
            return bridge.char(221, originalMathFloor(count / 16777216) % 256,
                originalMathFloor(count / 65536) % 256, originalMathFloor(count / 256) % 256, count % 256)
                .. packed .. originalStringSub(payload, 6)
        end
        return nil
    end

    function bridge.firstString(payload)
        local head = bridge.byte(payload, 1)
        local offset
        if head == nil then return nil
        elseif head >= 145 and head <= 159 then offset = 2
        elseif head == 220 then offset = 4
        elseif head == 221 then offset = 6
        else return nil end
        local marker = bridge.byte(payload, offset)
        if marker == nil then return nil end
        local length, start
        if marker >= 160 and marker <= 191 then length, start = marker - 160, offset + 1
        elseif marker == 217 then length, start = bridge.byte(payload, offset + 1), offset + 2
        else return nil end
        if length == nil or #payload < start + length - 1 then return nil end
        return originalStringSub(payload, start, start + length - 1)
    end

    function bridge.sendRouted(latent, eventName, payload, bps)
        local sendName, sendPayload = eventName, payload
        refreshEventSubstitution()
        if eventTokenizationReady() then
            local tokenName = convertEvent(eventName)
            if originalType(tokenName) == 'string' then
                local signed = bridge.prepend(payload, generateRoutingSignature())
                if signed == nil then
                    dropDiagnostics.report('server-event-dropped', eventName, 'bridge-payload-unreadable')
                    return nil
                end
                sendName, sendPayload = tokenName, signed
            end
        end
        if latent then return bridge.rawLatent(sendName, sendPayload, #sendPayload, bps) end
        return bridge.raw(sendName, sendPayload, #sendPayload)
    end

    function bridge.sendManaged(latent, eventName, payload, bps)
        local caller = managedCallerInfo(latent and 'TriggerLatentServerEvent' or 'TriggerServerEvent')
        if originalType(caller) ~= 'table' and reportInjectedServerEvent then
            reportInjectedServerEvent(latent and 'TriggerLatentServerEvent' or 'TriggerServerEvent', eventName)
        end
        local args = { n = 0 }
        if installedRpcName(eventName, 'probe') ~= nil then
            local first = bridge.firstString(payload)
            if first ~= nil then args[1], args.n = first, 1 end
        end
        local allowed, state = authorizeInstalledServerEvent(eventName, caller, args)
        if allowed == true or state == 'pending' then
            return bridge.sendRouted(latent, eventName, payload, bps)
        end
        dropDiagnostics.report('server-event-dropped', eventName, state or 'refused')
        return nil
    end

    bridge.eligible = function(eventName, payload)
        if originalType(payload) ~= 'string' or not validEventName(eventName) then return false end
        if not refreshEventSubstitution() then return false end
        if unconvertEvent(eventName) ~= nil then return false end
        return not isIgnoredEvent(eventName)
    end

    if bridge.layoutOk then
        rawset(_G, 'TriggerServerEventInternal', function(eventName, payload, payloadLength)
            if not bridge.eligible(eventName, payload) then
                return bridge.raw(eventName, payload, payloadLength)
            end
            if not wailsRuntimeExportsReady and not wailsRuntimeStartedOnce then
                return bridge.sendRouted(false, eventName, payload, nil)
            end
            if not wailsRuntimeExportsReady then
                dropDiagnostics.notReady(eventName)
                return nil
            end
            return bridge.sendManaged(false, eventName, payload, nil)
        end)
        rawset(_G, 'TriggerLatentServerEventInternal', function(eventName, payload, payloadLength, bps)
            if not bridge.eligible(eventName, payload) then
                return bridge.rawLatent(eventName, payload, payloadLength, bps)
            end
            if not wailsRuntimeExportsReady and not wailsRuntimeStartedOnce then
                return bridge.sendRouted(true, eventName, payload, bps)
            end
            if not wailsRuntimeExportsReady then
                dropDiagnostics.notReady(eventName)
                return nil
            end
            return bridge.sendManaged(true, eventName, payload, bps)
        end)
    end
end

local persistentObservationNatives = {
    NetworkStartSoloTutorialSession = true, NetworkEndTutorialSession = true,
    SetEntityVisible = true, SetEntityAlpha = true, ResetEntityAlpha = true,
    SetEntityProofs = true, SetEntityCanBeDamaged = true, SetEntityInvincible = true,
    SetPlayerInvincible = true, SetPedCanRagdoll = true, SetPedCanRagdollFromPlayerImpact = true,
    NetworkSetInSpectatorMode = true, NetworkSetInSpectatorModeExtended = true,
    RenderScriptCams = true, SetNightvision = true, SetSeethrough = true,
    ModifyVehicleTopSpeed = true, SetVehicleEnginePowerMultiplier = true,
    SetVehicleCheatPowerIncrease = true, SetVehicleEngineTorqueMultiplier = true,
    SetVehicleGravityAmount = true, SetVehicleHandlingFloat = true,
    GiveWeaponToPed = true, GiveDelayedWeaponToPed = true,
    RemoveWeaponFromPed = true, RemoveAllPedWeapons = true,
    SetWeaponDamageModifier = true, SetWeaponDamageModifierThisFrame = true,
    N_0x4757f00bc6323cfe = true, MumbleSetTalkerProximity = true,
    NetworkSetTalkerProximity = true, MumbleSetAudioOutputDistance = true,
}

local observationDetailKey = function(nativeName, detail)
    if originalType(detail) ~= 'table' then return originalTostring(detail) end
    if detail.x ~= nil and detail.y ~= nil then
        return originalTostring(originalMathFloor((tonumber(detail.x) or 0) / 10)) .. ':'
            .. originalTostring(originalMathFloor((tonumber(detail.y) or 0) / 10))
    end
    if detail.entityNetId ~= nil then
        return originalTostring(detail.entityNetId) .. ':' .. originalTostring(detail.value)
    end
    if nativeName == 'SetEntityProofs' then
        return originalTostring(detail.bulletProof) .. ':' .. originalTostring(detail.fireProof)
            .. ':' .. originalTostring(detail.explosionProof) .. ':' .. originalTostring(detail.collisionProof)
            .. ':' .. originalTostring(detail.meleeProof) .. ':' .. originalTostring(detail.steamProof)
            .. ':' .. originalTostring(detail.p7) .. ':' .. originalTostring(detail.drownProof)
    end
    if nativeName == 'SetVehicleHandlingFloat' then
        return originalTostring(detail.field) .. ':' .. originalTostring(detail.value)
    end
    return originalTostring(detail)
end

local vehicleStateDetail = function(vehicle, value)
    local entityNetId = nil
    if originalType(NetworkGetNetworkIdFromEntity) == 'function' and vehicle and vehicle ~= 0 then
        local ok, result = originalPcall(NetworkGetNetworkIdFromEntity, vehicle)
        if ok then entityNetId = tonumber(result) end
    end
    return { entityNetId = entityNetId, value = value }
end

local hookArgument = {
    startupFlags = {
        SetEntityInvincible = true, SetEntityCanBeDamaged = true, SetPlayerInvincible = true,
        SetPlayerWeaponDamageModifier = true, SetPlayerMeleeWeaponDamageModifier = true,
    },
    pendingFlags = {},
    first = function(value) return value end,
    second = function(_, value) return value end,
    third = function(_, _, value) return value end,
    fourth = function(_, _, _, value) return value end,
    fifth = function(_, _, _, _, value) return value end,
    yes = function() return true end,
    no = function() return false end,
    toggle = function(_, value)
        if isServer then return value end
        return (value == true or value == 1) and 1 or 0
    end,
    flag = function(value)
        return (value == true or value == 1) and 1 or 0
    end,
}

local provenanceCheckedNatives = {
    GiveWeaponToPed = true, GiveDelayedWeaponToPed = true,
    SetEntityCoords = true, SetEntityCoordsNoOffset = true, SetPedCoordsKeepVehicle = true,
    SetPedIntoVehicle = true, TaskWarpPedIntoVehicle = true, StartPlayerTeleport = true,
    SetPlayerModel = true, SetEntityHealth = true, ResurrectPed = true, ReviveInjuredPed = true,
    NetworkResurrectLocalPlayer = true,
    SetRunSprintMultiplierForPlayer = true, SetSwimMultiplierForPlayer = true, SetPedMoveRateOverride = true,
    SetEntityInvincible = true, SetPlayerInvincible = true, SetEntityCanBeDamaged = true,
    CreateCam = true, CreateCamera = true, CreateCamWithParams = true, CreateCameraWithParams = true,
    DestroyCam = true, DestroyAllCams = true, RenderScriptCams = true,
    SetWeaponRecoilShakeAmplitude = true, SetEntityProofs = true,
    SetPedComponentVariation = true, SetPedPropIndex = true, ClearPedProp = true, ClearAllPedProps = true,
    SetPedRandomComponentVariation = true, SetPedRandomProps = true, SetPedDefaultComponentVariation = true,
    SetVehicleNumberPlateText = true,
    SetPedInfiniteAmmo = true, SetPedInfiniteAmmoClip = true,
    RestorePlayerStamina = true, ResetPlayerStamina = true,
    NetworkStartSoloTutorialSession = true, NetworkEndTutorialSession = true,
    SetEntityVisible = true, SetEntityAlpha = true, ResetEntityAlpha = true, SetPedCanRagdoll = true,
    NetworkSetInSpectatorMode = true, NetworkSetInSpectatorModeExtended = true,
    SetNightvision = true, SetSeethrough = true,
    ModifyVehicleTopSpeed = true, SetVehicleEnginePowerMultiplier = true, SetVehicleCheatPowerIncrease = true,
    SetVehicleEngineTorqueMultiplier = true, SetVehicleHandlingFloat = true,
    SetWeaponDamageModifier = true, N_0x4757f00bc6323cfe = true,
    MumbleSetTalkerProximity = true, NetworkSetTalkerProximity = true,
    RequestStreamedTextureDict = true,
    FreezeEntityPosition = true, SetEntityCollision = true, SetVehicleTyresCanBurst = true,
    SetPlayerWeaponDamageModifier = true, SetPlayerMeleeWeaponDamageModifier = true,
    SetPlayerWeaponDefenseModifier = true, SetPlayerWeaponDefenseModifier_2 = true,
    SetPlayerMeleeWeaponDefenseModifier = true, SetPlayerMaxArmour = true,
    SetPedArmour = true, AddArmourToPed = true, SetPedMaxHealth = true, SetEntityMaxHealth = true,
    SetSuperJumpThisFrame = true, SetVehicleFuelLevel = true, SetVehicleCustomPrimaryColour = true,
    AttachEntityToEntity = true, DetachEntity = true, SetEntityVelocity = true, ApplyForceToEntity = true,
}

local function sendObservation(action, nativeName, target, detail)
    if isServer then
        if action == 'entity' then
            pcall(function()
                originalExports.Wails:ObserveInstalledAction(nativeName, detail)
            end)
            return
        end
        target = tonumber(target)
        if not target or target <= 0 or GetPlayerName(target) == nil then return end
        pcall(function()
            originalExports.Wails:ObserveInstalledAction(nativeName, target, detail)
        end)
        return
    end
    local unmanaged = nil
    if provenanceCheckedNatives[nativeName] == true and originalType(clientCallerProvenance) == 'function' then
        local callerOk, finding = originalPcall(clientCallerProvenance, nativeName, false)
        unmanaged = callerOk and finding ~= nil or nil
        if unmanaged and nativeName == 'SetPedMoveRateOverride' then
            pcall(function()
                originalExports.Wails:ReportInstalledInjection(nativeName, nil, finding)
            end)
        end
    end
    pcall(function()
        originalExports.Wails:ObserveInstalledAction(nativeName, detail ~= nil and detail or target, unmanaged)
    end)
end

function hookArgument.deferFlag(nativeName, target, detail)
    if isServer or wailsRuntimeStartedOnce or not hookArgument.startupFlags[nativeName]
        or originalType(clientCallerProvenance) ~= 'function' or originalType(originalCreateThread) ~= 'function'
        or originalType(originalWait) ~= 'function' or originalType(originalGetGameTimer) ~= 'function'
    then
        return
    end
    local ok, finding = originalPcall(clientCallerProvenance, nativeName, false)
    if not ok or finding ~= nil then return end
    hookArgument.pendingFlags[nativeName] = { target = target, detail = detail, at = originalGetGameTimer() }
    if hookArgument.waitingFlags then return end
    hookArgument.waitingFlags = true
    originalCreateThread(function()
        for _ = 1, 120 do
            if wailsRuntimeExportsReady then break end
            originalWait(250)
        end
        hookArgument.waitingFlags = false
        local pending = hookArgument.pendingFlags
        hookArgument.pendingFlags = {}
        if not wailsRuntimeExportsReady then return end
        local now, ped, player = originalGetGameTimer(), PlayerPedId(), PlayerId()
        for name, entry in pairs(pending) do
            local currentTarget = (name == 'SetEntityInvincible' or name == 'SetEntityCanBeDamaged') and ped or player
            if entry.target == currentTarget and (now - entry.at) % 4294967296 <= 30000 then
                originalPcall(function()
                    originalExports.Wails:ObserveInstalledAction(name, entry.detail, false)
                end)
            end
        end
    end)
end

local observe = function(action, nativeName, target, detail)
    if not wailsRuntimeExportsReady then
        hookArgument.deferFlag(nativeName, target, detail)
        return
    end
    hookArgument.pendingFlags[nativeName] = nil
    local now = GetGameTimer()
    if action ~= 'entity' then
        local observationKey = action .. '\0' .. nativeName
        if isServer then
            observationKey = observationKey .. '\0' .. originalTostring(tonumber(target) or target)
        end
        local detailKey = observationDetailKey(nativeName, detail)
        local previous = lastObservation[observationKey]
        local minimumInterval = persistentObservationNatives[nativeName] == true and 1000 or 250
        if originalType(previous) == 'table' and previous.detail == detailKey
            and now >= previous.at and now - previous.at < minimumInterval
        then
            return
        end
        if originalType(previous) == 'table' then
            previous.at, previous.detail = now, detailKey
        else
            lastObservation[observationKey] = { at = now, detail = detailKey }
        end
    end
    sendObservation(action, nativeName, target, detail)
end

local clientPed = function(entity)
    return not isServer and entity == PlayerPedId() and entity or nil
end

local clientPlayer = function(player)
    return not isServer and player == PlayerId() and player or nil
end

local serverPlayerForPed = function(ped)
    if not isServer or not ped or ped == 0 or type(IsPedAPlayer) ~= 'function'
        or not IsPedAPlayer(ped) or type(NetworkGetEntityOwner) ~= 'function'
    then
        return nil
    end
    return NetworkGetEntityOwner(ped)
end

local playerPedTarget = isServer and serverPlayerForPed or clientPed

local playerTarget = function(player)
    if isServer then
        local target = tonumber(player)
        return target and target > 0 and GetPlayerName(target) ~= nil and target or nil
    end
    return clientPlayer(player)
end

local vehicleTarget = function(vehicle)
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
    if guardOnly then return end
    if not isServer and provenanceCheckedNatives[nativeName] ~= true then return end
    local original = _G[nativeName]
    if type(original) ~= 'function' then return end
    _G[nativeName] = function(...)
        local target = true
        if predicate then
            local ok, result = pcall(predicate, ...)
            target = ok and result or nil
        end
        if target then
            local detail = nil
            if detailResolver then
                local detailOk, resolvedDetail = pcall(detailResolver, ...)
                if detailOk then detail = resolvedDetail end
            end
            observe(action, nativeName, target, detail)
        end
        return original(...)
    end
end

local function installEntityIntentHook(nativeName, modelResolver)
    if guardOnly then return end
    if not isServer then return end
    local original = _G[nativeName]
    if type(original) ~= 'function' then return end
    _G[nativeName] = function(...)
        local ok, model = pcall(modelResolver, ...)
        if ok and model ~= nil then observe('entity', nativeName, true, model) end
        return original(...)
    end
end

local entityModel = function(entity)
    if type(GetEntityModel) ~= 'function' or not entity or entity == 0 then return nil end
    return GetEntityModel(entity)
end

local coordinateDestination = function(entity, x, y, z)
    x, y, z = tonumber(x), tonumber(y), tonumber(z)
    if not x or not y or not z then return nil end
    local detail = { x = x, y = y, z = z }
    if not isServer and type(GetVehiclePedIsIn) == 'function' then
        local ped = PlayerPedId()
        local vehicle = GetVehiclePedIsIn(ped, false)
        if vehicle ~= 0 and (entity == ped or entity == vehicle) then
            detail.vehicleNetId = vehicleStateDetail(vehicle).entityNetId
        end
    end
    return detail
end
local vehicleDestination = function(_, vehicle)
    if type(GetEntityCoords) ~= 'function' or not vehicle or vehicle == 0 then return nil end
    local ok, coords = pcall(GetEntityCoords, vehicle)
    if not ok or coords == nil then return nil end
    return { x = coords.x, y = coords.y, z = coords.z, vehicleNetId = vehicleStateDetail(vehicle).entityNetId }
end
installHook('SetPedCoordsKeepVehicle', 'movement', playerPedTarget, coordinateDestination)
for _, nativeName in ipairs({ 'SetPedIntoVehicle', 'TaskWarpPedIntoVehicle' }) do
    installHook(nativeName, 'movement', playerPedTarget, vehicleDestination)
end
local movedPlayerTarget = function(entity)
    if not isServer then
        local ped = PlayerPedId()
        if entity == ped then return entity end
        if not entity or entity == 0 then return nil end
        return type(GetVehiclePedIsIn) == 'function' and entity == GetVehiclePedIsIn(ped, false)
            and entity or nil
    end
    local target = playerPedTarget(entity)
    if target or not entity or entity == 0 then return target end
    if type(GetPedInVehicleSeat) ~= 'function' then return nil end
    return serverPlayerForPed(GetPedInVehicleSeat(entity, -1))
end
for _, nativeName in ipairs({ 'SetEntityCoords', 'SetEntityCoordsNoOffset' }) do
    installHook(nativeName, 'movement', movedPlayerTarget, coordinateDestination)
end
installHook('StartPlayerTeleport', 'movement', playerTarget, coordinateDestination)
if not isServer and not guardOnly then
    -- Frameworks start the session while their scripts load, before Wails answers: the state is kept and sent later.
    local tutorialHold = { state = nil, waiting = false }
    local function sendTutorialState()
        local state = tutorialHold.state
        if state == nil then return end
        pcall(function()
            originalExports.Wails:ObserveInstalledAction(
                state and 'NetworkStartSoloTutorialSession' or 'NetworkEndTutorialSession', state, nil)
        end)
    end
    for _, nativeName in ipairs({ 'NetworkStartSoloTutorialSession', 'NetworkEndTutorialSession' }) do
        local original = _G[nativeName]
        local starting = nativeName == 'NetworkStartSoloTutorialSession'
        if type(original) == 'function' then
            _G[nativeName] = function(...)
                local managed = not starting
                if starting and originalType(clientCallerProvenance) == 'function' then
                    local ok, finding = originalPcall(clientCallerProvenance, nativeName, false)
                    managed = ok and finding == nil
                end
                if managed then
                    tutorialHold.state = starting
                    if wailsRuntimeExportsReady then
                        sendTutorialState()
                    elseif not tutorialHold.waiting and originalType(originalCreateThread) == 'function'
                        and originalType(originalWait) == 'function'
                    then
                        tutorialHold.waiting = true
                        originalCreateThread(function()
                            for _ = 1, 600 do
                                if wailsRuntimeExportsReady then break end
                                originalWait(500)
                            end
                            tutorialHold.waiting = false
                            if wailsRuntimeExportsReady then sendTutorialState() end
                        end)
                    end
                end
                return original(...)
            end
        end
    end
end

installHook('SetPlayerModel', 'appearance', playerTarget)
for _, nativeName in ipairs({
    'SetPedComponentVariation', 'SetPedPropIndex', 'ClearPedProp', 'ClearAllPedProps',
    'SetPedRandomComponentVariation', 'SetPedRandomProps', 'SetPedDefaultComponentVariation',
}) do
    installHook(nativeName, 'appearance', playerPedTarget)
end
installHook('SetVehicleNumberPlateText', 'appearance', vehicleTarget)
if not isServer then installHook('SetDefaultVehicleNumberPlateTextPattern', 'appearance') end
installHook('SetEntityVisible', 'appearance', playerPedTarget, hookArgument.toggle)
installHook('SetEntityAlpha', 'appearance', playerPedTarget, hookArgument.second)
installHook('ResetEntityAlpha', 'appearance', playerPedTarget, hookArgument.no)
installHook('SetPedCanRagdoll', 'appearance', playerPedTarget, hookArgument.toggle)
installHook('SetPedCanRagdollFromPlayerImpact', 'appearance', playerPedTarget, hookArgument.second)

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
installHook('SetEntityCanBeDamaged', 'protection', playerPedTarget, hookArgument.toggle)
installHook('SetEntityInvincible', 'protection', playerPedTarget, hookArgument.toggle)
if not isServer then installHook('NetworkResurrectLocalPlayer', 'protection') end
installHook('SetPlayerInvincible', 'protection', playerTarget, hookArgument.toggle)

for _, nativeName in ipairs({ 'RestorePlayerStamina', 'ResetPlayerStamina' }) do
    installHook(nativeName, 'stamina', playerTarget)
end
if not isServer then
    local ammoState = function(_, toggle, weapon)
        return { on = toggle == true or toggle == 1, weapon = weapon }
    end
    installHook('SetPedInfiniteAmmo', 'weapon', playerPedTarget, ammoState)
    installHook('SetPedInfiniteAmmoClip', 'weapon', playerPedTarget, ammoState)
end
if not isServer then
    local speedObservedAt = {}
    local boostedTarget = function(nativeName, target, value)
        value = tonumber(value)
        if not target or not value or value <= 1.0 then return nil end
        local now = originalType(originalGetGameTimer) == 'function' and originalGetGameTimer() or 0
        local last = speedObservedAt[nativeName]
        if last and now >= last and now - last < 5000 then return nil end
        speedObservedAt[nativeName] = now
        return target
    end
    installHook('SetRunSprintMultiplierForPlayer', 'stamina', function(player, multiplier)
        return boostedTarget('SetRunSprintMultiplierForPlayer', clientPlayer(player), multiplier)
    end)
    installHook('SetSwimMultiplierForPlayer', 'stamina', function(player, multiplier)
        return boostedTarget('SetSwimMultiplierForPlayer', clientPlayer(player), multiplier)
    end)
    installHook('SetPedMoveRateOverride', 'stamina', function(ped, rate)
        return boostedTarget('SetPedMoveRateOverride', clientPed(ped), rate)
    end)
end

for _, nativeName in ipairs({
    'SetVehicleFixed', 'SetVehicleDeformationFixed', 'SetVehicleEngineHealth',
    'SetVehicleBodyHealth', 'SetVehiclePetrolTankHealth',
}) do
    installHook(nativeName, 'vehicle', vehicleTarget)
end
local frameVehicleNatives = { SetVehicleCheatPowerIncrease = true, SetVehicleEngineTorqueMultiplier = true }
local frameVehicleSeenAt = {}
for _, nativeName in ipairs({
    'ModifyVehicleTopSpeed', 'SetVehicleEnginePowerMultiplier', 'SetVehicleCheatPowerIncrease',
    'SetVehicleEngineTorqueMultiplier', 'SetVehicleGravityAmount',
}) do
    installHook(nativeName, 'vehicle', (isServer or not frameVehicleNatives[nativeName]) and vehicleTarget
        or function(vehicle)
            local now = originalGetGameTimer()
            local last = frameVehicleSeenAt[nativeName]
            if last and now >= last and now - last < 500 then return nil end
            frameVehicleSeenAt[nativeName] = now
            return vehicleTarget(vehicle)
        end, vehicleStateDetail)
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
installHook('GiveWeaponToPed', 'weapon', playerPedTarget, hookArgument.second)
installHook('GiveDelayedWeaponToPed', 'weapon', playerPedTarget, hookArgument.second)
installHook('RemoveWeaponFromPed', 'weapon', playerPedTarget, hookArgument.second)
installHook('RemoveAllPedWeapons', 'weapon', playerPedTarget, hookArgument.yes)

installEntityIntentHook('CreateObject', hookArgument.first)
installEntityIntentHook('CreateObjectNoOffset', hookArgument.first)
installEntityIntentHook('CreateVehicle', hookArgument.first)
installEntityIntentHook('CreateVehicleServerSetter', hookArgument.first)
installEntityIntentHook('CreatePed', hookArgument.second)
installEntityIntentHook('CreatePedInsideVehicle', hookArgument.third)
installEntityIntentHook('ClonePed', entityModel)
installEntityIntentHook('ClonePedEx', entityModel)

if not isServer then
    for _, nativeName in ipairs({
        'SetWeaponDamageModifier', 'SetWeaponDamageModifierThisFrame', 'N_0x4757f00bc6323cfe',
        'SetWeaponRecoilShakeAmplitude',
    }) do
        installHook(nativeName, 'weapon', nil, function(weaponHash, value)
            return { weaponHash = weaponHash, value = value }
        end)
    end
    installHook('CreateWeaponObject', 'weapon')

    installHook('NetworkRegisterEntityAsNetworked', 'entity')
    installEntityIntentHook('AddExplosion', hookArgument.fourth)
    installEntityIntentHook('AddOwnedExplosion', hookArgument.fifth)
    for _, nativeName in ipairs({
        'StartNetworkedParticleFxLoopedOnEntity', 'StartNetworkedParticleFxLoopedOnEntityBone',
        'StartNetworkedParticleFxNonLoopedAtCoord', 'StartNetworkedParticleFxNonLoopedOnEntity',
        'StartNetworkedParticleFxNonLoopedOnEntityBone', 'StartNetworkedParticleFxNonLoopedOnPedBone',
    }) do
        installEntityIntentHook(nativeName, hookArgument.first)
    end

    for _, nativeName in ipairs({
        'CreateCam', 'CreateCamera', 'CreateCamWithParams', 'CreateCameraWithParams',
    }) do
        local original = _G[nativeName]
        if not guardOnly and type(original) == 'function' then
            _G[nativeName] = function(cameraType, ...)
                local handle = original(cameraType, ...)
                pcall(observe, 'camera', nativeName, true, { handle = handle, cameraType = cameraType })
                return handle
            end
        end
    end
    installHook('DestroyCam', 'camera', nil, hookArgument.first)
    installHook('DestroyAllCams', 'camera')
    installHook('RenderScriptCams', 'camera', nil, function(render, ease, easeTime)
        return { toggle = render, ease = ease, easeTime = easeTime }
    end)
    installHook('NetworkSetInSpectatorMode', 'camera', nil, hookArgument.flag)
    installHook('NetworkSetInSpectatorModeExtended', 'camera', nil, hookArgument.flag)
    installHook('SetNightvision', 'camera', nil, hookArgument.flag)
    installHook('SetSeethrough', 'camera', nil, hookArgument.flag)

    for _, nativeName in ipairs({
        'DisplayOnscreenKeyboard', 'DisplayOnscreenKeyboardWithLongerInitialString',
        'UpdateOnscreenKeyboard', 'SetMouseCursorActiveThisFrame', 'ShowCursorThisFrame',
        'DisableAllControlActions', 'DisableControlAction', 'RequestScaleformMovie', 'RequestScaleformMovie_2',
    }) do
        installHook(nativeName, 'ui')
    end
    if not guardOnly and type(_G['RequestStreamedTextureDict']) == 'function' then
        -- Only the stock menu dictionaries are reported, each at most every 30 s. A request made before
        -- Wails answers is kept and sent later.
        local menuTextureDicts = {
            commonmenu = true, commonmenutu = true, mpleaderboard = true, mpinventory = true, mplobby = true,
        }
        local menuTextureHold = { sentAt = {}, pending = {}, waiting = false }
        local function sendMenuTexture(name)
            pcall(function()
                originalExports.Wails:ObserveInstalledAction('RequestStreamedTextureDict', name, nil)
            end)
        end
        local original = _G['RequestStreamedTextureDict']
        _G['RequestStreamedTextureDict'] = function(textureDict, ...)
            local name = originalType(textureDict) == 'string' and originalStringLower(textureDict) or nil
            if name and menuTextureDicts[name] == true then
                local now = originalGetGameTimer()
                local last = menuTextureHold.sentAt[name]
                if not last or now < last or now - last >= 30000 then
                    local managed = true
                    if originalType(clientCallerProvenance) == 'function' then
                        local ok, finding = originalPcall(clientCallerProvenance, 'RequestStreamedTextureDict', false)
                        managed = ok and finding == nil
                    end
                    if not managed then
                        menuTextureHold.sentAt[name] = now - 29000
                    elseif wailsRuntimeExportsReady then
                        menuTextureHold.sentAt[name] = now
                        sendMenuTexture(name)
                    else
                        menuTextureHold.sentAt[name] = now - 29000
                        menuTextureHold.pending[name] = true
                        if not menuTextureHold.waiting and originalType(originalCreateThread) == 'function'
                            and originalType(originalWait) == 'function'
                        then
                            menuTextureHold.waiting = true
                            originalCreateThread(function()
                                for _ = 1, 600 do
                                    if wailsRuntimeExportsReady then break end
                                    originalWait(500)
                                end
                                menuTextureHold.waiting = false
                                if not wailsRuntimeExportsReady then return end
                                for pendingName in pairs(menuTextureHold.pending) do
                                    menuTextureHold.sentAt[pendingName] = originalGetGameTimer()
                                    sendMenuTexture(pendingName)
                                end
                                menuTextureHold.pending = {}
                            end)
                        end
                    end
                end
            end
            return original(textureDict, ...)
        end
    end
    installHook('DrawSprite', 'ui', nil, hookArgument.first)
    installHook('CreateRuntimeTxd', 'ui', nil, hookArgument.first)

    for _, nativeName in ipairs({
        'MumbleSetTalkerProximity', 'NetworkSetTalkerProximity', 'MumbleSetAudioOutputDistance',
    }) do
        installHook(nativeName, 'voice', nil, hookArgument.first)
    end

    -- States a script sets on the own ped, the own player or the vehicle it drives. A repeat of the same
    -- value inside a second stops here, ahead of the observation path: scripts call these in loops.
    local steadySeen = {}
    local function steady(key, target, value)
        if not target then return nil end
        if not wailsRuntimeExportsReady then return hookArgument.startupFlags[key] and target or nil end
        local now = originalGetGameTimer()
        local seen = steadySeen[key]
        if seen and seen.target == target and seen.value == value and now >= seen.at and now - seen.at < 1000 then
            return nil
        end
        if seen then
            seen.target, seen.value, seen.at = target, value, now
        else
            steadySeen[key] = { target = target, value = value, at = now }
        end
        return target
    end
    local function steadyPedFlag(nativeName)
        local key = nativeName .. ':ped'
        return function(entity, toggle) return steady(key, clientPed(entity), hookArgument.flag(toggle)) end
    end
    local function steadyVehicleFlag(nativeName)
        local key = nativeName .. ':vehicle'
        return function(entity, toggle) return steady(key, vehicleTarget(entity), hookArgument.flag(toggle)) end
    end
    local function steadyPedValue(nativeName)
        return function(entity, value) return steady(nativeName, clientPed(entity), value) end
    end
    local function steadyPlayerValue(nativeName)
        return function(player, value) return steady(nativeName, clientPlayer(player), value) end
    end
    local function vehicleFlagDetail(vehicle, toggle)
        return vehicleStateDetail(vehicle, hookArgument.flag(toggle))
    end
    local function vehicleHeldDetail(vehicle)
        return vehicleStateDetail(vehicle, 1)
    end
    for _, nativeName in ipairs({ 'FreezeEntityPosition', 'SetEntityCollision' }) do
        installHook(nativeName, 'appearance', steadyPedFlag(nativeName), hookArgument.toggle)
        installHook(nativeName, 'appearance', steadyVehicleFlag(nativeName), vehicleFlagDetail)
    end
    for _, nativeName in ipairs({ 'SetEntityInvincible', 'SetEntityCanBeDamaged' }) do
        installHook(nativeName, 'protection', steadyVehicleFlag(nativeName), vehicleFlagDetail)
    end
    installHook('SetVehicleTyresCanBurst', 'vehicle', steadyVehicleFlag('SetVehicleTyresCanBurst'), vehicleFlagDetail)
    for _, nativeName in ipairs({
        'SetPlayerWeaponDamageModifier', 'SetPlayerMeleeWeaponDamageModifier', 'SetPlayerWeaponDefenseModifier',
        'SetPlayerWeaponDefenseModifier_2', 'SetPlayerMeleeWeaponDefenseModifier',
    }) do
        installHook(nativeName, 'weapon', steadyPlayerValue(nativeName), hookArgument.second)
    end
    installHook('SetPlayerMaxArmour', 'protection', steadyPlayerValue('SetPlayerMaxArmour'), hookArgument.second)
    for _, nativeName in ipairs({ 'SetPedArmour', 'AddArmourToPed', 'SetPedMaxHealth', 'SetEntityMaxHealth' }) do
        installHook(nativeName, 'protection', steadyPedValue(nativeName), hookArgument.second)
    end
    installHook('SetSuperJumpThisFrame', 'stamina', function(player)
        return steady('SetSuperJumpThisFrame', clientPlayer(player), 1)
    end, hookArgument.yes)
    -- Fuel scripts write the level all the time. Only a level above the stock tank matters, and a normal
    -- level only after this resource reported a high one.
    local fuelHigh = false
    installHook('SetVehicleFuelLevel', 'vehicle', function(vehicle, level)
        local high = originalType(level) == 'number' and level > 150.0
        if not high and not fuelHigh then return nil end
        local target = steady('SetVehicleFuelLevel', vehicleTarget(vehicle), high and 1 or 0)
        if target then fuelHigh = high end
        return target
    end, vehicleStateDetail)
    installHook('SetVehicleCustomPrimaryColour', 'vehicle', function(vehicle)
        return steady('SetVehicleCustomPrimaryColour', vehicleTarget(vehicle), 1)
    end, vehicleHeldDetail)
    installHook('AttachEntityToEntity', 'entity', function(vehicle)
        return steady('vehicle-attached', vehicleTarget(vehicle), 1)
    end, vehicleHeldDetail)
    installHook('DetachEntity', 'entity', function(vehicle)
        return steady('vehicle-attached', vehicleTarget(vehicle), 0)
    end, function(vehicle) return vehicleStateDetail(vehicle, 0) end)
    installHook('SetEntityVelocity', 'stamina', function(entity, x, y, z)
        if originalType(x) ~= 'number' or originalType(y) ~= 'number' or originalType(z) ~= 'number'
            or x * x + y * y + z * z <= 90.25
        then
            return nil
        end
        return steady('SetEntityVelocity', clientPed(entity), 1)
    end, hookArgument.yes)
    installHook('ApplyForceToEntity', 'stamina', function(entity)
        return steady('ApplyForceToEntity', clientPed(entity), 1)
    end, hookArgument.yes)

    -- A script acting on another player's ped, or creating a networked entity, tells Wails which resource
    -- did it: at most one announcement per native and target (or model) in 250 ms, never for the own ped
    -- and never from code the provenance check does not explain.
    local announceSeen, announceCount = {}, 0
    local function announce(nativeName, value)
        if not wailsRuntimeExportsReady then return end
        if originalType(value) == 'string' then value = GetHashKey(value) end
        if originalType(value) ~= 'number' then return end
        local key = nativeName .. ':' .. value
        local now = originalGetGameTimer()
        local last = announceSeen[key]
        if last and now >= last and now - last < 250 then return end
        if not last then
            if announceCount >= 256 then announceSeen, announceCount = {}, 0 end
            announceCount = announceCount + 1
        end
        announceSeen[key] = now
        if originalType(clientCallerProvenance) == 'function' then
            local callerOk, finding = originalPcall(clientCallerProvenance, nativeName, false)
            if not callerOk or finding ~= nil then return end
        end
        pcall(function()
            originalExports.Wails:AnnounceInstalledIntent(nativeName, value)
        end)
    end
    local function foreignPlayerServerId(entity)
        if not entity or entity == 0 or entity == PlayerPedId() or not IsPedAPlayer(entity) then return nil end
        local player = NetworkGetPlayerIndexFromPed(entity)
        if originalType(player) ~= 'number' or player < 0 then return nil end
        local serverId = GetPlayerServerId(player)
        return originalType(serverId) == 'number' and serverId > 0 and serverId or nil
    end
    for _, nativeName in ipairs({
        'ClearPedTasksImmediately', 'ClearPedTasks', 'RemoveWeaponFromPed', 'RemoveAllPedWeapons', 'GiveWeaponToPed',
    }) do
        local original = _G[nativeName]
        if not guardOnly and originalType(original) == 'function' then
            _G[nativeName] = function(entity, ...)
                local targetOk, target = originalPcall(foreignPlayerServerId, entity)
                if targetOk and target then originalPcall(announce, nativeName, target) end
                return original(entity, ...)
            end
        end
    end
    local function networked(flag) return flag == true or flag == 1 end
    for nativeName, networkedModel in pairs({
        CreateVehicle = function(model, _, _, _, _, isNetwork) return networked(isNetwork) and model or nil end,
        CreatePed = function(_, model, _, _, _, _, isNetwork) return networked(isNetwork) and model or nil end,
        CreatePedInsideVehicle = function(_, _, model, _, isNetwork) return networked(isNetwork) and model or nil end,
        CreateObject = function(model, _, _, _, isNetwork) return networked(isNetwork) and model or nil end,
        CreateObjectNoOffset = function(model, _, _, _, isNetwork) return networked(isNetwork) and model or nil end,
    }) do
        local original = _G[nativeName]
        if not guardOnly and originalType(original) == 'function' then
            _G[nativeName] = function(...)
                local modelOk, model = originalPcall(networkedModel, ...)
                if modelOk and model then originalPcall(announce, nativeName, model) end
                return original(...)
            end
        end
    end

    local vehicleTuningGuardEnabled = false
    local vehicleTuningGuardNatives = {
        SetVehicleModKit = false, SetVehicleMod = false, ToggleVehicleMod = false, SetVehicleColours = false,
        SetVehicleExtraColours = false, SetVehicleCustomPrimaryColour = false,
        SetVehicleCustomSecondaryColour = false, SetVehicleWindowTint = false, SetVehicleWheelType = false,
        SetVehicleLivery = false, SetVehicleNeonLightEnabled = false, SetVehicleNeonLightsColour = false,
        SetVehicleXenonLightsColour = false, SetVehicleTyreSmokeColor = false,
    }
    local injectionGuardNatives = {
        CreateVehicle = 0xAF35D0D2583051B0, CreatePed = 0xD49F9B0955C367DE,
        CreatePedInsideVehicle = 0x7DD959874C1FD534, CreateObject = 0x509D5878EB39E842,
        CreateObjectNoOffset = 0x9A294B2138ABB884, ClonePed = 0xEF29A16337FACADB,
        AddExplosion = 0xE3AD2BDBAEE269AC, AddOwnedExplosion = 0x172AA1B624FA1013,
        ShootSingleBulletBetweenCoords = 0x867654CBC7606F2C,
        ShootSingleBulletBetweenCoordsIgnoreEntity = 0xE3A7742E0B7A2F8B,
        ShootSingleBulletBetweenCoordsIgnoreEntityNew = 0xBFE5756E7407064A,
        StartScriptFire = 0x6B83617E04503888, StartEntityFire = 0xF6A9D9708F6F23DF,
        ApplyDamageToPed = 0x697157CED63F18D4, GiveWeaponToPed = 0xBF0FD6E56C964FCB,
        GiveDelayedWeaponToPed = 0xB282DC6EBD803C75, NetworkExplodeVehicle = 0x301A42153C9AD707,
        ExplodeVehicle = 0xBA71116ADF5B514C, ExplodePedHead = 0x2D05CED3A38D0F3A,
        NetworkRequestControlOfEntity = 0xB69317BF5E782347, AttachEntityToEntity = 0x6B9BBD38AB0796DF,
        AttachEntityToEntityPhysically = 0xC3675780C92F90F9, ClearPedTasksImmediately = 0xAAA34F8A7CB32098,
        SetEntityVelocity = 0x1C99BB7B6E96D16F, ApplyForceToEntity = 0xC5F68BE9613E2D18,
        SetVehicleForwardSpeed = 0xAB54A438726D25D5, TaskEnterVehicle = 0xC20E50AA46D09CA8,
        DeleteEntity = 0xAE3CBE5BF394C9C9, NetworkSetInSpectatorMode = 0x423DE3854BB50894,
        SetPedToRagdoll = 0xAE99FB955581844A, SetEntityInvincible = 0x3882114BDE571AD4,
        SetPlayerInvincible = 0x239528EACDC3E7DE, SetEntityProofs = 0xFAEE099C6F890BB8,
        SetEntityVisible = 0xEA1C610A04DB6BBB, GiveWeaponComponentToPed = 0xD966D51AA5B28BB9,
        SetEntityCoords = 0x06843DA7060A026B, SetEntityCoordsNoOffset = 0x239A3351AC1DA385,
        SetPedCoordsKeepVehicle = 0x9AFEFF481A85AB2E, SetPedIntoVehicle = 0xF75B0D629E1C063D,
        TaskWarpPedIntoVehicle = 0x9A7D091411C5F684, StartPlayerTeleport = 0xAD15F075A4DA0FDE,
        NetworkStartSoloTutorialSession = false, NetworkEndTutorialSession = false,
        SetPlayerModel = 0x00A1CADD00108836, SetVehicleNumberPlateText = false, SetDefaultVehicleNumberPlateTextPattern = false,
        SetEntityAlpha = 0x44A0870B7E92D7C0, ResetEntityAlpha = 0x9B1E824FFBB7027A, SetPedCanRagdoll = 0xB128377056A54E2A,
        SetPedCanRagdollFromPlayerImpact = false, SetEntityHealth = 0x6B76DC1F3AE6E6A3, ResurrectPed = 0x71BC8E838B9C6035,
        ReviveInjuredPed = 0x8D8ACD8388CD99CE, SetEntityCanBeDamaged = 0x1760FFA8AB074D66,
        NetworkResurrectLocalPlayer = 0xEA23C49EAA83ACFB,
        RestorePlayerStamina = 0xA352C1B864CAFD33, ResetPlayerStamina = 0xA6F312FCCE9C1DFE,
        SetRunSprintMultiplierForPlayer = 0x6DB47AA77FD94E09,
        SetSwimMultiplierForPlayer = 0xA91C6F0FF7D16A13, SetVehicleFixed = 0x115722B1B9C14C1C, SetVehicleDeformationFixed = false,
        SetVehicleEngineHealth = 0x45F6D8EEF34ABEF1, SetVehicleBodyHealth = 0xB77D05AC8C78AADB, SetVehiclePetrolTankHealth = false,
        ModifyVehicleTopSpeed = 0x93A3996368C94158, SetVehicleEnginePowerMultiplier = false,
        SetVehicleCheatPowerIncrease = 0xB59E4BD37AE292DB,
        SetVehicleGravityAmount = false, SetVehicleHandlingFloat = false, AddAmmoToPed = 0x78F0424C34306220,
        AddAmmoToPedByType = false, AddPedAmmo = false, RefillAmmoInstantly = false, PedSkipNextReloading = false,
        SetAmmoInClip = false, SetPedAmmo = 0x14E56BC5B5DB6A19, SetPedAmmoByType = false,
        RemoveWeaponFromPed = 0x4899CB088EDF59B8,
        RemoveAllPedWeapons = 0xF25DF915FA38C5F3, ClonePedEx = false, SetWeaponDamageModifier = false,
        N_0x4757f00bc6323cfe = false, CreateWeaponObject = false, NetworkRegisterEntityAsNetworked = false,
        StartNetworkedParticleFxLoopedOnEntity = false, StartNetworkedParticleFxLoopedOnEntityBone = false,
        StartNetworkedParticleFxNonLoopedAtCoord = false, StartNetworkedParticleFxNonLoopedOnEntity = false,
        StartNetworkedParticleFxNonLoopedOnEntityBone = false, StartNetworkedParticleFxNonLoopedOnPedBone = false,
        CreateCam = false, CreateCamera = false, CreateCamWithParams = false, CreateCameraWithParams = false,
        DestroyCam = false, DestroyAllCams = false, RenderScriptCams = false,
        NetworkSetInSpectatorModeExtended = false, SetNightvision = false, SetSeethrough = false,
        DisplayOnscreenKeyboard = false, DisplayOnscreenKeyboardWithLongerInitialString = false,
        CreateRuntimeTxd = false, MumbleSetTalkerProximity = false, NetworkSetTalkerProximity = false,
        MumbleSetAudioOutputDistance = false,
    }
    if vehicleTuningGuardEnabled == true then
        for nativeName in pairs(vehicleTuningGuardNatives) do injectionGuardNatives[nativeName] = false end
    end
    local injectionGuardHashes = {}
    local injectionReportedAt = {}
    local function reportInjectedCall(nativeName, skipCallsite)
        if not wailsRuntimeExportsReady or not installedGuardSwitches.codeInjection
            or originalType(clientCallerProvenance) ~= 'function'
        then
            return
        end
        local ok, finding = originalPcall(clientCallerProvenance, nativeName, false)
        if not ok or finding == nil then return end
        if skipCallsite == true and finding == 'forged-callsite' then return end
        local throttleKey = nativeName .. ':' .. finding
        local now = originalType(originalGetGameTimer) == 'function' and originalGetGameTimer() or 0
        local last = injectionReportedAt[throttleKey]
        if last and now >= last and now - last < 5000 then return end
        injectionReportedAt[throttleKey] = now
        originalPcall(function()
            originalExports.Wails:ReportInstalledInjection(nativeName, nil, finding)
        end)
    end
    local injectionEventReportedAt, injectionEventCount = {}, 0
    reportInjectedServerEvent = function(nativeName, eventName)
        if not wailsRuntimeExportsReady or not installedGuardSwitches.codeInjection
            or originalType(eventName) ~= 'string'
            or #eventName < 1 or #eventName > 96
        then
            return
        end
        local now = originalType(originalGetGameTimer) == 'function' and originalGetGameTimer() or 0
        local last = injectionEventReportedAt[eventName]
        if last and now >= last and now - last < 5000 then return end
        if last == nil then
            injectionEventCount = injectionEventCount + 1
            if injectionEventCount > 256 then injectionEventReportedAt, injectionEventCount = {}, 1 end
        end
        injectionEventReportedAt[eventName] = now
        originalPcall(function()
            originalExports.Wails:ReportInstalledInjection(nativeName, eventName)
        end)
    end
    for nativeName, hash in pairs(injectionGuardNatives) do
        if hash then injectionGuardHashes[hash] = nativeName end
        local original = _G[nativeName]
        if originalType(original) == 'function' then
            _G[nativeName] = function(...)
                if wailsRuntimeExportsReady and installedGuardSwitches.codeInjection then
                    reportInjectedCall(nativeName)
                end
                return original(...)
            end
        end
    end
    local originalInvokeNative = originalCitizenInternals.InvokeNative
    if originalType(originalInvokeNative) == 'function' and originalType(Citizen) == 'table' then
        local guardedInvokeNative = function(hash, ...)
            if wailsRuntimeExportsReady and installedGuardSwitches.codeInjection then
                local nativeName = injectionGuardHashes[hash]
                if nativeName == nil and originalType(hash) == 'string' then
                    nativeName = injectionGuardHashes[tonumber(hash)]
                end
                if nativeName ~= nil then reportInjectedCall(nativeName) end
            end
            return originalInvokeNative(hash, ...)
        end
        Citizen.InvokeNative = guardedInvokeNative
        originalCitizenInternals.InvokeNative = guardedInvokeNative
    end

    if originalType(Citizen) == 'table' then
        local nativeHandleNames = setmetatable({}, { __mode = 'k' })
        local function guardedNameForHash(hash)
            local nativeName = injectionGuardHashes[hash]
            if nativeName == nil and originalType(hash) == 'string' then
                nativeName = injectionGuardHashes[tonumber(hash)]
            end
            return nativeName
        end
        local originalInvokeNative2 = originalCitizenInternals.InvokeNative2
        if originalType(originalInvokeNative2) == 'function' then
            local guardedInvokeNative2 = function(handle, ...)
                if wailsRuntimeExportsReady and installedGuardSwitches.codeInjection then
                    local nativeName = nativeHandleNames[handle]
                    if nativeName == nil then nativeName = guardedNameForHash(handle) end
                    if nativeName ~= nil then reportInjectedCall(nativeName, true) end
                end
                return originalInvokeNative2(handle, ...)
            end
            Citizen.InvokeNative2 = guardedInvokeNative2
        end
        local originalGetNative = originalRawget(Citizen, 'GetNative')
        if originalType(originalGetNative) == 'function' then
            local guardedGetNative = function(hash, ...)
                local handle = originalGetNative(hash, ...)
                local nativeName = guardedNameForHash(hash)
                if nativeName ~= nil then
                    local handleType = originalType(handle)
                    if handleType == 'function' or handleType == 'userdata' or handleType == 'table' then
                        nativeHandleNames[handle] = nativeName
                    end
                    if wailsRuntimeExportsReady and installedGuardSwitches.codeInjection then
                        reportInjectedCall(nativeName, true)
                    end
                end
                return handle
            end
            Citizen.GetNative = guardedGetNative
        end
        local originalLoadNative = originalRawget(Citizen, 'LoadNative')
        if originalType(originalLoadNative) == 'function' then
            local guardedLoadNative = function(name, ...)
                if wailsRuntimeExportsReady and installedGuardSwitches.codeInjection
                    and originalType(name) == 'string' and injectionGuardNatives[name] ~= nil
                then
                    reportInjectedCall(name, true)
                end
                return originalLoadNative(name, ...)
            end
            Citizen.LoadNative = guardedLoadNative
        end
    end

    local executorGuard = {
        apiNames = {
            'MachoHookNative', 'MachoUnhookNative', 'MachoInjectResource', 'MachoInjectResource2',
            'MachoInjectResource4', 'MachoInjectResourceRaw', 'MachoInjectThread', 'MachoIsolatedInject',
            'MachoInjectJavaScript', 'MachoResourceStop', 'MachoResourceStart', 'MachoResourceInjectable',
            'MachoBlockEvent', 'MachoCreateDui', 'MachoSendDuiMessage', 'MachoWebRequest',
            'MachoLockLogger', 'MachoMenuNotification', 'MachoPremiumWriteMemoryAdress', 'Macho9HookNative',
            'ambani',
        },
        reported = {},
        threadReportedAt = {},
        resourceGlobals = _G,
        getUpvalue = originalType(debug) == 'table' and debug.getupvalue or nil,
    }
    function executorGuard.report(apiName, where)
        if not wailsRuntimeExportsReady or executorGuard.reported[apiName] then return end
        executorGuard.reported[apiName] = true
        originalPcall(function()
            originalExports.Wails:ReportInstalledExecutorApi(apiName, where)
        end)
    end
    function executorGuard.scan(environment, where)
        if originalType(environment) ~= 'table' then return end
        local apiNames = executorGuard.apiNames
        for index = 1, #apiNames do
            local apiName = apiNames[index]
            local value = originalRawget(environment, apiName)
            if value ~= nil then
                if apiName ~= 'ambani'
                    or originalType(value) == 'table' and originalType(originalRawget(value, 'InjectResource')) == 'function'
                then
                    executorGuard.report(apiName, where)
                end
            end
        end
    end
    function executorGuard.checkThread(kind)
        if not wailsRuntimeExportsReady
            or not (installedGuardSwitches.threadInjection or installedGuardSwitches.executorApi)
            or originalType(clientCallerProvenance) ~= 'function'
        then
            return
        end
        local callerOk, finding = originalPcall(clientCallerProvenance, kind, true)
        if not callerOk or finding == nil then return end
        local info = originalType(originalDebugGetInfo) == 'function' and originalDebugGetInfo(3, 'Sf') or nil
        local source = originalType(info) == 'table' and info.source or nil
        if originalType(source) == 'string' and (originalStringSub(source, 1, 9) == 'citizen:/'
            or originalStringSub(source, 1, 10) == '@citizen:/')
        then
            return
        end
        if originalType(info) == 'table' and originalType(info.func) == 'function'
            and originalType(executorGuard.getUpvalue) == 'function'
        then
            for index = 1, 64 do
                local upOk, name, value = originalPcall(executorGuard.getUpvalue, info.func, index)
                if not upOk or name == nil then break end
                if name == '_ENV' then
                    if value ~= executorGuard.resourceGlobals then executorGuard.scan(value, 'env') end
                    break
                end
            end
        end
        local now = originalType(originalGetGameTimer) == 'function' and originalGetGameTimer() or 0
        local last = executorGuard.threadReportedAt[kind .. ':' .. finding]
        if last and now >= last and now - last < 5000 then return end
        executorGuard.threadReportedAt[kind .. ':' .. finding] = now
        originalPcall(function()
            originalExports.Wails:ReportInstalledThreadInjection(kind, finding)
        end)
    end
    function executorGuard.wrap(kind, original)
        if originalType(original) ~= 'function' then return nil end
        return function(...)
            if wailsRuntimeExportsReady
                and (installedGuardSwitches.threadInjection or installedGuardSwitches.executorApi)
            then
                executorGuard.checkThread(kind)
            end
            return original(...)
        end
    end
    executorGuard.createThread = executorGuard.wrap('CreateThread', originalCreateThread)
    if executorGuard.createThread then CreateThread = executorGuard.createThread end
    executorGuard.setTimeout = executorGuard.wrap('SetTimeout', originalRawget(_G, 'SetTimeout'))
    if executorGuard.setTimeout then SetTimeout = executorGuard.setTimeout end
    if originalType(Citizen) == 'table' then
        executorGuard.citizenCreateThread = executorGuard.wrap('CreateThread', originalCitizenCreateThread)
        if executorGuard.citizenCreateThread then Citizen.CreateThread = executorGuard.citizenCreateThread end
        executorGuard.citizenSetTimeout = executorGuard.wrap('SetTimeout', originalCitizenWrappedApi.SetTimeout)
        if executorGuard.citizenSetTimeout then
            Citizen.SetTimeout = executorGuard.citizenSetTimeout
            originalCitizenWrappedApi.SetTimeout = executorGuard.citizenSetTimeout
        end
    end

    -- Reports below go to ReportInstalledDynamicGuard, which only logs to the dev console until client.lua
    -- enforces them (Trusted.ENFORCE_DYNAMIC_GUARDS). Installed before slotWatch so its baseline is these wrappers.
    if not guardOnly then
        local dynamicGuard = { sampledAt = {}, reportedAt = {}, tracked = 0 }
        function dynamicGuard.due(key, minimumMs)
            local now = originalType(originalGetGameTimer) == 'function' and originalGetGameTimer() or 0
            local last = dynamicGuard.sampledAt[key]
            if last and now >= last and now - last < minimumMs then return false end
            dynamicGuard.sampledAt[key] = now
            return true
        end
        local function emitDynamicGuard(name, finding)
            local throttleKey = name .. ':' .. finding
            local now = originalType(originalGetGameTimer) == 'function' and originalGetGameTimer() or 0
            local last = dynamicGuard.reportedAt[throttleKey]
            if last and now >= last and now - last < 5000 then return end
            if last == nil then
                dynamicGuard.tracked = dynamicGuard.tracked + 1
                if dynamicGuard.tracked > 64 then dynamicGuard.reportedAt, dynamicGuard.tracked = {}, 1 end
            end
            dynamicGuard.reportedAt[throttleKey] = now
            originalPcall(function()
                originalExports.Wails:ReportInstalledDynamicGuard(name, finding)
            end)
        end
        local function reportDynamicGuard(name, searchName, skipCallsite, allowRuntime)
            if not wailsRuntimeExportsReady or not installedGuardSwitches.codeInjection
                or originalType(clientCallerProvenance) ~= 'function'
            then
                return
            end
            local ok, finding = originalPcall(clientCallerProvenance, searchName, allowRuntime == true)
            if not ok or finding == nil then return end
            if skipCallsite == true and finding == 'forged-callsite' then return end
            emitDynamicGuard(name, finding)
        end
        local function reportForgedChunkName(name, chunkName)
            if originalType(clientChunkClassifier) ~= 'function' or originalType(chunkName) ~= 'string'
                or #chunkName < 2 or #chunkName > 512 or originalStringSub(chunkName, 1, 1) ~= '@'
            then
                return
            end
            local ok, class = originalPcall(clientChunkClassifier, chunkName)
            if ok and class == 'forged-file' then emitDynamicGuard(name, 'forged-file') end
        end
        function dynamicGuard.checkLoad(_, chunkName)
            reportDynamicGuard('load', 'load', true, true)
            reportForgedChunkName('load', chunkName)
        end

        for _, loadName in ipairs({ 'load', 'loadstring' }) do
            local originalLoadFunction = originalRawget(_G, loadName)
            if originalType(originalLoadFunction) == 'function' then
                _G[loadName] = function(...)
                    if wailsRuntimeExportsReady and installedGuardSwitches.codeInjection then
                        originalPcall(dynamicGuard.checkLoad, ...)
                    end
                    return originalLoadFunction(...)
                end
            end
        end

        function dynamicGuard.checkResourceFile()
            if dynamicGuard.due('LoadResourceFile', 250) then
                reportDynamicGuard('LoadResourceFile', 'LoadResourceFile', true, true)
            end
        end
        function dynamicGuard.checkNative(nativeName)
            reportDynamicGuard(nativeName, nativeName, false, false)
        end

        local originalLoadResourceFile = LoadResourceFile
        if originalType(originalLoadResourceFile) == 'function' then
            _G.LoadResourceFile = function(...)
                if wailsRuntimeExportsReady and installedGuardSwitches.codeInjection then
                    originalPcall(dynamicGuard.checkResourceFile)
                end
                return originalLoadResourceFile(...)
            end
        end

        -- scripts call these in loops, so a native is judged at most four times a second
        local hasGameTimer = originalType(originalGetGameTimer) == 'function'
        local sampledAt = dynamicGuard.sampledAt
        for _, nativeName in ipairs({
            'FreezeEntityPosition', 'SetEntityCollision', 'SetPlayerControl', 'SetVehicleDoorsLocked',
            'SetVehicleDoorsLockedForAllPlayers', 'SetNetworkIdCanMigrate',
            'NetworkSetEntityInvisibleToNetwork', 'SetPlayerWeaponDamageModifier',
            'SetPlayerMeleeWeaponDamageModifier',
        }) do
            local originalNative = _G[nativeName]
            if originalType(originalNative) == 'function' then
                _G[nativeName] = function(...)
                    if wailsRuntimeExportsReady and installedGuardSwitches.codeInjection then
                        -- dynamicGuard.due, in place: most calls end here without a pcall or a second function
                        local now = hasGameTimer and originalGetGameTimer() or 0
                        local last = sampledAt[nativeName]
                        if not (last and now >= last and now - last < 250) then
                            sampledAt[nativeName] = now
                            originalPcall(dynamicGuard.checkNative, nativeName)
                        end
                    end
                    return originalNative(...)
                end
            end
        end

        -- Wails' client exports are for this file alone. exports.Wails becomes a raw key (other exports keep the
        -- untouched Cfx lookup, no cost) and this file moves to a twin of the exports table without the key.
        originalPcall(function()
            if originalType(originalDebugGetInfo) ~= 'function' or originalType(getmetatable) ~= 'function'
                or originalType(setmetatable) ~= 'function' or originalType(rawset) ~= 'function'
            then
                return
            end
            local selfInfo = originalDebugGetInfo(1, 'S')
            local selfSource = originalType(selfInfo) == 'table' and selfInfo.source or nil
            local exportsMeta = getmetatable(originalExports)
            if originalType(selfSource) ~= 'string' or originalType(exportsMeta) ~= 'table'
                or originalType(originalRawget(exportsMeta, '__index')) ~= 'function'
                or originalType(originalRawget(exportsMeta, '__call')) ~= 'function'
                or originalRawget(originalExports, 'Wails') ~= nil
            then
                return
            end
            local realWails = exportsMeta.__index(originalExports, 'Wails')
            if originalType(realWails) ~= 'table' then return end
            local internalExports = setmetatable({}, exportsMeta)
            local guardProxy = setmetatable({}, {
                __index = function(_, exportName)
                    if wailsRuntimeExportsReady and installedGuardSwitches.codeInjection then
                        local caller = originalDebugGetInfo(2, 'S')
                        if originalType(caller) == 'table' and caller.source ~= selfSource then
                            originalPcall(reportDynamicGuard, 'WailsExports', 'Wails', false, false)
                        end
                    end
                    return realWails[exportName]
                end,
                __newindex = function() originalError('cannot set values on an export resource') end,
            })
            rawset(originalExports, 'Wails', guardProxy)
            originalExports = internalExports
        end)
    end

    local slotWatch = { reported = {}, groups = {}, groupByLibrary = {} }
    function slotWatch.add(name, libraryName, key)
        local container = libraryName and originalRawget(_G, libraryName) or _G
        if originalType(container) ~= 'table' then return end
        local value = originalRawget(container, key)
        if value ~= nil then
            local groupKey = libraryName or false
            local group = slotWatch.groupByLibrary[groupKey]
            if group == nil then
                group = { library = libraryName, keys = {}, names = {}, knowns = {} }
                slotWatch.groupByLibrary[groupKey] = group
                slotWatch.groups[#slotWatch.groups + 1] = group
            end
            local slot = #group.keys + 1
            group.keys[slot], group.names[slot], group.knowns[slot] = key, name, value
        end
    end
    for _, name in ipairs({
        'print', 'load', 'pcall', 'xpcall', 'error', 'assert', 'tostring', 'tonumber', 'type',
        'rawget', 'rawset', 'rawequal', 'rawlen', 'setmetatable', 'getmetatable', 'next', 'pairs',
        'ipairs', 'select', 'require', 'collectgarbage',
        'CreateThread', 'CreateThreadNow', 'Wait', 'SetTimeout', 'ClearTimeout', 'AddEventHandler',
        'RemoveEventHandler', 'RegisterNetEvent', 'RegisterServerEvent', 'TriggerEvent',
        'TriggerServerEvent', 'TriggerLatentServerEvent', 'RegisterNUICallback', 'RegisterNuiCallback',
        'TriggerServerEventInternal', 'TriggerLatentServerEventInternal',
        'SendNUIMessage', 'SendNuiMessage', 'GetCurrentResourceName', 'GetInvokingResource',
        'LoadResourceFile', 'GetResourceState', 'GetResourceMetadata',
    }) do
        slotWatch.add(name, nil, name)
    end
    for _, libraryName in ipairs({
        'Citizen', 'debug', 'string', 'table', 'math', 'coroutine', 'os', 'io', 'utf8', 'json', 'msgpack',
    }) do
        local library = originalRawget(_G, libraryName)
        if originalType(library) == 'table' then
            for memberName, value in pairs(library) do
                if originalType(memberName) == 'string' and originalType(value) == 'function' then
                    slotWatch.add(libraryName .. '.' .. memberName, libraryName, memberName)
                end
            end
        end
    end
    slotWatch.natives = {
        'PlayerPedId', 'GetPlayerPed', 'GetEntityCoords', 'GetEntityHealth', 'GetEntityMaxHealth',
        'GetPedArmour', 'GetEntitySpeed', 'GetEntityVelocity', 'GetEntityHeading', 'IsEntityVisible',
        'GetEntityAlpha', 'GetPlayerInvincible', 'GetEntityProofs', 'IsPedDeadOrDying', 'IsEntityDead',
        'IsPedRagdoll', 'IsPedFalling', 'IsPedSwimming', 'IsPedInAnyVehicle', 'GetVehiclePedIsIn',
        'GetCurrentPedWeapon', 'GetSelectedPedWeapon', 'HasPedGotWeapon', 'IsPedArmed',
        'GetAmmoInPedWeapon', 'GetAmmoInClip', 'GetMaxAmmoInClip', 'GetWeaponClipSize',
        'GetBestPedWeapon', 'GetPedAmmoTypeFromWeapon', 'GetWeaponDamage', 'GetWeaponDamageType',
        'GetWeaponTypeGroup', 'GetPedCurrentWeaponEntityIndex', 'GetWeaponObjectFromPed',
        'GetGameplayCamCoord', 'GetGameplayCamRot', 'GetFinalRenderedCamCoord', 'GetFinalRenderedCamRot',
        'GetEntityHeightAboveGround', 'NetworkIsInSpectatorMode', 'IsCutsceneActive', 'IsCutscenePlaying',
        'GetPlayerName', 'GetPlayerServerId', 'GetGameTimer', 'IsControlPressed', 'IsDisabledControlPressed',
        'IsControlJustPressed', 'IsDisabledControlJustPressed', 'GetEntityModel', 'GetEntityAttachedTo',
        'IsEntityAttached', 'GetEntityCollisionDisabled', 'IsEntityPositionFrozen', 'NetworkGetEntityOwner',
        'ExecuteCommand', 'GetStateBagValue', 'SetStateBagValue',
    }
    for nativeName in pairs(injectionGuardNatives) do slotWatch.natives[#slotWatch.natives + 1] = nativeName end
    for _, nativeName in ipairs(slotWatch.natives) do
        local resolvedOk, resolved = originalPcall(function() return _G[nativeName] end)
        if resolvedOk and originalType(resolved) == 'function' and originalRawget(_G, nativeName) == nil then
            rawset(_G, nativeName, resolved)
        end
        slotWatch.add(nativeName, nil, nativeName)
    end
    function slotWatch.judge(group, index, current)
        group.knowns[index] = current
        local name = group.names[index]
        local judged, finding = originalPcall(clientFunctionProvenance, current)
        if judged and finding and not slotWatch.reported[name] then
            slotWatch.reported[name] = true
            originalPcall(function()
                originalExports.Wails:ReportInstalledGlobalHook(name, finding)
            end)
        end
    end
    function slotWatch.check()
        if not wailsRuntimeExportsReady or not installedGuardSwitches.codeInjection
            or originalType(clientFunctionProvenance) ~= 'function'
        then
            return
        end
        local globals, readSlot = _G, originalRawget
        local groups = slotWatch.groups
        for groupIndex = 1, #groups do
            local group = groups[groupIndex]
            local libraryName = group.library
            local container = globals
            if libraryName ~= nil then
                container = readSlot(globals, libraryName)
                if originalType(container) ~= 'table' then container = false end
            end
            local keys, knowns = group.keys, group.knowns
            if container then
                for index = 1, #keys do
                    local current = readSlot(container, keys[index])
                    if current ~= knowns[index] then slotWatch.judge(group, index, current) end
                end
            else
                for index = 1, #keys do
                    if knowns[index] ~= nil then slotWatch.judge(group, index, nil) end
                end
            end
        end
    end

    local wailsAliveHeartbeat = type(originalGetGameTimer) == 'function' and originalGetGameTimer() or 0
    originalPcall(function()
        originalExports('WailsIsAlive', function()
            return true, wailsAliveHeartbeat
        end)
    end)
    if originalType(originalCreateThread) == 'function' and originalType(originalWait) == 'function' then
        originalCreateThread(function()
            local tick = 0
            while true do
                originalWait(1000)
                wailsAliveHeartbeat = originalType(originalGetGameTimer) == 'function'
                    and originalGetGameTimer() or 0
                tick = tick + 1
                if tick % 5 == 1 and wailsRuntimeExportsReady then
                    local polled, codeInjection, threadInjection, executorApi, loadInjection = originalPcall(function()
                        return originalExports.Wails:InstalledGuardState()
                    end)
                    if polled and originalType(codeInjection) == 'boolean'
                        and originalType(threadInjection) == 'boolean' and originalType(executorApi) == 'boolean'
                    then
                        installedGuardSwitches.codeInjection = codeInjection
                        installedGuardSwitches.threadInjection = threadInjection
                        installedGuardSwitches.executorApi = executorApi
                        callsiteAttestation.enabled = loadInjection == true
                    end
                end
                if tick % 5 == 3 and callsiteAttestation.enabled and wailsRuntimeExportsReady then
                    callsiteAttestation.flush()
                end
                if tick % 5 == 0 and installedGuardSwitches.executorApi then
                    executorGuard.scan(executorGuard.resourceGlobals, 'global')
                end
                if tick % 5 == 2 then slotWatch.check() end
            end
        end)
    end
end

-- BEGIN cancelled hit sentinel
if isServer and originalType(originalAddEventHandler) == 'function'
    and originalType(capturedLoadResourceFile) == 'function'
    and originalType(originalGetNumResourceMetadata) == 'function'
    and originalType(originalGetResourceMetadata) == 'function'
    and originalType(originalCitizenWrappedApi.SetTimeout) == 'function'
    and originalType(WasEventCanceled) == 'function'
then
    local wasEventCanceled = WasEventCanceled
    local cancelsDamage = false
    local countOk, count = originalPcall(originalGetNumResourceMetadata, currentResourceName, 'server_script')
    if countOk and originalType(count) == 'number' and count >= 0 and count <= 1024 then
        for index = 0, count - 1 do
            local pathOk, scriptPath = originalPcall(originalGetResourceMetadata, currentResourceName, 'server_script', index)
            if pathOk and originalType(scriptPath) == 'string' and originalStringSub(scriptPath, 1, 1) ~= '@' then
                if originalStringFind(scriptPath, '*', 1, true) then
                    cancelsDamage = true
                    break
                end
                local textOk, text = originalPcall(capturedLoadResourceFile, currentResourceName, scriptPath)
                if textOk and originalType(text) == 'string'
                    and originalStringFind(text, 'CancelEvent', 1, true)
                    and originalStringFind(text, 'weaponDamageEvent', 1, true)
                then
                    cancelsDamage = true
                    break
                end
            end
        end
    end
    if cancelsDamage then
        originalCitizenWrappedApi.SetTimeout(0, function()
            originalAddEventHandler('weaponDamageEvent', function(sender, data)
                local cancelledOk, cancelled = originalPcall(wasEventCanceled)
                if not cancelledOk or not (cancelled == true or cancelled == 1) then return end
                if originalType(data) ~= 'table' or originalType(data.hitGlobalId) ~= 'number' then return end
                originalPcall(function()
                    originalExports.Wails:ReportCancelledHit(sender, data.hitGlobalId)
                end)
            end)
        end)
    end
end
-- END cancelled hit sentinel
