-- Luraph v15 function attributes (VM(NONE), PRESET(FAST), ERROR_HANDLING) are consumed at compile time; the dev shim
-- at the top of this file makes them no-ops for unobfuscated runs and is stripped from the Luraph upload.
--
-- What is VM(NONE) in this file (2026-10-02, owner call): the pass-through layer every
-- event, thread start and hooked native of the resource runs through - readiness, name and ignore
-- checks, switch checks, entity helpers, the observation throttle, the forward to the original.
-- Everything that decides or reports stays virtualized: the stack walks (managedCallerInfo,
-- provenance.*), the block decisions, the reports to Wails, the slot and executor guards, the
-- routing signature. A pass-through never tail-calls into code that runs provenance.check: that walk
-- skips its callsite check when the outermost shared.lua frame was reached by a tail call.


-- BEGIN LPH DEV SHIM (unobfuscated runs only; the build strips these lines from the Luraph upload)
-- Luraph v15 consumes LPH_ATTRIBUTES(...) at compile time and reserves these names. Unobfuscated, each
-- attribute call is an ordinary call to a no-op. (Globals, not locals: this file is at the 200-local limit.)
if not LPH_OBFUSCATED then
    LPH_ATTRIBUTES = function() end
    VM = function() end
    PRESET = function() end
    ERROR_HANDLING = function() end
    -- Attribute arguments must be defined: reading an undefined global after the bootstrap trips the
    -- public deny gate, and `deny` itself carries an attribute call, so it would recurse without end.
    NONE = false
    FAST = false
end
-- END LPH DEV SHIM
LPH_ATTRIBUTES(ERROR_HANDLING(false))
local isServer = IsDuplicityVersion()
local lastObservation = {}

-- Every managed resource loads this file before its own scripts. Keep the public FiveM event API
-- compatible and switch it in two phases: the original route stays live while the Wails session is
-- bootstrapping, then every call requires its exact authenticated intent. Holding framework start
-- traffic until the later ready milestone deadlocks FiveM on "Awaiting scripts". Local server
-- TriggerEvent calls keep their normal source=0 path and are deliberately not gated.
local currentResourceName = GetCurrentResourceName()
-- txAdmin's monitor runs its core on the server and its admin menu events through its own
-- client->server route. There this file only guards natives, threads and the executor API on the
-- client: no event bridge, no observations, nothing server-side.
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
-- The Citizen table object itself, not one of its members: no legitimate script ever has a reason
-- to reassign the global `Citizen` wholesale, unlike some of its individual members (Tier B below),
-- so this is even less ambiguous than Tier A - see the watcher block at the end of this file.
local originalCitizenTable = Citizen
local originalGetConvar = GetConvar
local originalPerformHttpRequest = PerformHttpRequest
local originalGetNumResourceMetadata = GetNumResourceMetadata
local originalGetResourceMetadata = GetResourceMetadata
local originalGetResourceState = GetResourceState
local originalRegisterNuiCallback = RegisterNuiCallback
-- Every exports.Wails:X(...) call below (including the tamper reports the watcher at the end of
-- this file sends) previously went through the LIVE `exports` global at call time. A cheat that
-- hooks `exports` inside this resource could silently swallow or spoof any of them - capturing the
-- raw reference here, before anything else in this resource has run, closes that hole for free.
local originalExports = exports
local originalCitizenInternals = {}
local originalCitizenWrappedApi = {}
if originalType(Citizen) == 'table' then
    for _, memberName in ipairs({
        -- Internal native-dispatch/marshalling primitives: normal resource/framework code has no
        -- legitimate reason to reassign these, only the generated native wrappers and the runtime
        -- itself call them. See AGENTS.md's shared.lua cross-resource watcher plan, Tier A.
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
        -- Occasionally wrapped by legitimate debounce/promise/logging utilities, so these need
        -- live-server false-positive data before their guard flag can flip to true. Same plan,
        -- Tier B.
        'Await', 'SetTimeout', 'ClearTimeout', 'Trace',
    }) do
        local original = originalRawget(Citizen, memberName)
        if originalType(original) == 'function' then originalCitizenWrappedApi[memberName] = original end
    end
end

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

-- Auto Clientloader resources go further: their client scripts arrive seconds after the NUI page
-- loaded, so a page that announces itself once on load (esx_identity's `ready`) reaches no callback
-- and its script waits forever. The installer records the literal callback names of the converted
-- scripts as `clientloader_nui`. Hold those requests here, with their original responder, and hand
-- them to the real callback once the delivered script registers it. Local NUI bootstrap
-- compatibility only, like the block above; nothing here reaches the server.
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
            -- esx_multicharacter's nuiReady already has its own handling above.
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
-- Wails' answer to IsInstalledEventIgnored, per event name (see isIgnoredEvent). Declared here so
-- the Wails stop handler below can drop it.
local ignoredEventCache = { entries = {}, count = 0, resetAt = nil }

-- The routing secret that makes the tokenized-event signature more than obfuscation. The
-- substitution seed is published in GlobalState, so anyone can derive every routing name and a
-- well-formed `stamp:sequence`; the secret is what a client cannot read from there (see
-- client.lua GetRoutingSecret and server.lua pushRoutingSecret). One table: the main chunk's
-- 200-local budget, and the Wails stop handler drops all of it.
local routingSecretState = { value = nil, askedAt = nil, perSender = {}, tracked = 0 }

-- Private routing (opt-in on the server through the convar wails_decoy_seed, off by default). The
-- server then publishes a DECOY seed under the well-known GlobalState key plus the mode flag
-- `wailsEventRoutingMode = 'private'`, and hands the real seed only to integrated resources: the
-- server VMs through the RoutingSeeds export, the client VMs through client.lua's GetRoutingSeed.
-- Code that reads the key derives decoy routes; the server registers a handler on each, and a
-- trigger on one is conclusive because no honest resource ever derives from it. In public routing
-- (the default) none of this runs. One table for the main chunk's 200-local budget; the methods are
-- defined below the substitution state they touch.
local privateRouting = {
    active = false, decoy = nil, askedAt = nil, retrying = false,
    decoyDispatchers = {}, plaintext = {}, plaintextTracked = 0,
}

-- Client: the secret Wails gave this client, or nil. Wails refuses to hand it to a resource the
-- installer did not integrate. A failed ask is repeated at most once a second.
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

-- Server: the secret to enforce for this sender, or false while Wails does not enforce for them.
-- Wails answers false on any refusal, so every failure here is "do not enforce". An enforced answer
-- is trusted for 5s, an unenforced one for 2s; `refresh` re-asks once the entry is a second old,
-- which is what a mismatch does before it is believed (a reused server id, a rotated secret).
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

-- Every place in this file that swallows an event reports it here, throttled per kind and event,
-- and Wails writes it to the devlog. Diagnostics only: nothing in this table decides whether an
-- event passes. Drops were silent before, which left "menus do not open" on a customer server
-- without a single log line. One table, not a row of locals: the main chunk's 200-local budget.
local dropDiagnostics = { reportedAt = {}, tracked = 0, notReadyCount = 0, notReadySample = nil }
-- `target` is the player a server-side drop concerns (the event's sender); the client ignores it.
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
-- While Wails is not ready nothing can be reported, so the drops are counted and reported once it
-- is back (a `restart Wails` swallows every event of every managed resource until then).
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
            ignoredEventCache.entries, ignoredEventCache.count, ignoredEventCache.resetAt = {}, 0, nil
            routingSecretState.value, routingSecretState.askedAt = nil, nil
            routingSecretState.perSender, routingSecretState.tracked = {}, 0
            if privateRouting.onWailsStop then privateRouting.onWailsStop() end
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

local wailsRuntimeBootstrapPending = function() LPH_ATTRIBUTES(VM(NONE))
    return not wailsRuntimeExportsReady and not wailsRuntimeStartedOnce
end

local validEventName = function(eventName) LPH_ATTRIBUTES(VM(NONE))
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
local isCfxLocalExportEvent = function(eventName) LPH_ATTRIBUTES(VM(NONE))
    return validEventName(eventName)
        and originalStringSub(eventName, 1, 13) == '__cfx_export_'
end

-- ---------------------------------------------------------------------------
-- Event tokenization (ported 1:1 from the owner-supplied WaveShield source)
-- ---------------------------------------------------------------------------
-- Their model does not decide whether an event was legitimate; it makes the legitimate route
-- unguessable. Every protected event is registered twice: under a substituted name that carries a
-- per-trigger signature, and under its own plaintext name, which no longer routes anywhere and
-- exists purely so that a client triggering it identifies itself.
--
-- That is what removes this codebase's route-policy false positives (esx_status:update and every
-- other resource that builds its event names at runtime): the wrapper sees the handler at
-- registration time, so nothing has to be inventoried by the installer scan in advance.
--
-- The cipher is WaveShield's own deterministic monoalphabetic substitution over printable ASCII,
-- kept byte-for-byte on the owner's explicit instruction. It is obfuscation of the routing name,
-- not a confidentiality boundary: the seed it derives from sits in GlobalState and any client reads
-- it. A `stamp:sequence` signature built from the seed alone is therefore forgeable too; the
-- per-player routing secret appended to it (routingSecretState) is what the server enforces, and
-- the server stays authoritative regardless.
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
    -- Table replacement preserves unmapped bytes and literal percent signs in one C call.
    -- Parentheses keep the original single-result contract (gsub also returns a match count).
    return (originalStringGsub(originalTostring(value), '.', table_))
end

local function eventTokenizationReady()
    return eventSubstitution ~= nil and eventInverseSubstitution ~= nil
end

-- The plaintext name never appears on the wire once this resolves.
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

-- The seed is published by Wails once per resource boot, so a restart reshuffles every routing
-- name. Until it arrives the wrappers below keep the pre-tokenization route alive: holding traffic
-- here would deadlock FiveM on "Awaiting scripts", which is the same trap the file header warns
-- about.
function privateRouting.mode()
    local mode = nil
    originalPcall(function() mode = GlobalState.wailsEventRoutingMode end)
    return mode == 'private'
end

function privateRouting.valid(seed, exactLength)
    return originalType(seed) == 'string' and #seed >= 16 and (exactLength == nil or #seed == exactLength)
end

-- Adopts the real seed from Wails. false: not available yet, and nothing has changed.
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
    -- The server writes the mode flag before the seed key, so a seed that is a decoy shows up here.
    if privateRouting.mode() then return privateRouting.acquire() end
    eventSubstitution, eventInverseSubstitution = generateSubstitution(seed)
    return true
end

-- Follow the seed instead of reading it once. It changes with every Wails boot, and the managed
-- block carries no dependency on Wails (2026-09-27), so a resource above `ensure Wails` in
-- server.cfg registers its handlers before any seed exists, and every resource outlives a
-- `restart Wails`. Read once, such a server resource kept no routing names (or the old ones) while
-- clients sent the new ones: every client->server event of that resource vanished for the rest of
-- the boot, without a log line - menus waiting on a server answer simply never opened. The server
-- branch registers a listener that re-registers its routes; the client only needs the new names.
local tokenSeedListeners = {}
function privateRouting.runListeners()
    for index = 1, #tokenSeedListeners do originalPcall(tokenSeedListeners[index]) end
end
-- A server VM that cannot reach Wails' RoutingSeeds the moment the seed key changes must not be left
-- without routes for the rest of the boot (the 2026-10-03 failure): retry for twenty seconds, then
-- run the listeners once it answers.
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
            -- The key now holds the decoy; never derive from it. Ask Wails for the real seed.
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

local isIgnoredEvent = function(eventName) LPH_ATTRIBUTES(VM(NONE))
    if not validEventName(eventName) then return false end
    if ignoredEventExact[eventName] == true
        or ((trustedOxCallbackProtocol or trustedXlibCallbackProtocol)
            and isTrustedFrameworkCallbackEvent(eventName))
    then
        return true
    end
    for index = 1, #ignoredEventPrefixes do
        local prefix = ignoredEventPrefixes[index]
        if originalStringSub(eventName, 1, #prefix) == prefix then return true end
    end
    if not wailsRuntimeExportsReady then return false end
    -- Every event this resource receives, triggers or sends to the server reaches this line, and it
    -- used to cost an export call into Wails each time. Wails' answer depends only on this resource
    -- and the policy's IgnoredEvents, so it is cached per event name. The cache is dropped every 5s
    -- (a policy change lands within 5s), on Wails stop, and past 1024 names (injected code chooses
    -- its own names). A failed call is not cached: it keeps answering false and asks again.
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

-- Framework callback systems multiplex many business actions over one Cfx event. Bind the
-- concrete callback name as a route discriminator; authorizing esx:triggerServerCallback alone
-- must never authorize every ESX callback. Unknown transports remain ordinary events.
local function installedRpcName(eventName, name)
    if not validEventName(eventName) then return nil end
    local normalized = originalStringLower(eventName)
    local isRpcTransport = normalized == 'esx:triggerservercallback'
        or normalized == 'qbcore:server:triggercallback'
        or normalized == 'ox_lib:validatecallback'
    if not isRpcTransport then return nil end
    if originalType(name) ~= 'string' or #name < 1 or #name > 160
        or originalStringFind(name, '[%z\r\n]') ~= nil
    then
        return false
    end
    return name
end

-- Set by the client branch below: the managed-caller walk, reused by the injection guard at the end.
local clientManagedCallerInfo = nil
-- Set by the client branch below: the full-stack provenance check used by the injection and thread
-- guards at the end (AntiCodeInjection / AntiThreadInjection).
local clientCallerProvenance = nil
-- Set by the client branch below: judges the function that replaced a watched global slot.
local clientFunctionProvenance = nil
-- Set by the injection guard at the end; called by the client TriggerServerEvent wrappers.
local reportInjectedServerEvent = nil
-- Which of Wails' guard detections are on, polled from Wails every 5s by the guard loop at the
-- end. The guards below only report; Wails decides. With a switch off every report is refused, so
-- the stack walks and slot reads behind it are skipped. Starts on, and a failed poll keeps the last
-- answer: anything Wails cannot answer keeps today's behaviour.
local installedGuardSwitches = { codeInjection = true, threadInjection = true, executorApi = true }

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

    -- Replay ledger for routing signatures, per resource, exactly as WaveShield keeps it. A
    -- signature is single-use: the time window below bounds how long an intercepted one is worth
    -- anything, and this makes replaying it within that window a ban rather than a free trigger.
    local fanoutProtectedEvent
    local tokenizedDispatchers = {}
    -- One flat ledger keyed by sender, event and signature. A player reaches any one resource only
    -- now and then, so a ledger nested per sender and event built and later pruned two tables for
    -- almost every event. The key is injective: the sender is a number (no ':'), the event name is
    -- length-prefixed, and the signature takes the rest.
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

    -- The tokenized route: the only name legitimate traffic ever reaches the server on.
    local function dispatchTokenizedEvent(eventName, signature, ...)
        local sender = tonumber(source)
        if not sender or sender <= 0 then return nil end
        -- Private routing clears the substitution while Wails is stopped; the routes under the old
        -- names are dead then, and there is nothing to decode a signature with.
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
        -- Client signatures are stamped with GetNetworkTime(), which FiveM synchronises to this
        -- server's clock, so comparing against GetGameTimer() here is the same time base.
        -- Rejected silently: a late packet is ordinary network behaviour, not evidence.
        local stampNumber = tonumber(stamp)
        if not stampNumber or math.abs(originalGetGameTimer() - stampNumber) > 10000 then
            dropDiagnostics.report('signature-stale', eventName, stampNumber
                and ('stamp off by %dms'):format(math.floor(originalGetGameTimer() - stampNumber))
                or 'unreadable stamp', sender)
            return nil
        end
        -- The seed alone forges everything above, so this is the actual check. It runs only while
        -- Wails enforces for this sender (the client acknowledged its secret); until then the
        -- signature is judged exactly as before. A mismatch is re-asked once before it is believed.
        -- It drops and logs, it never bans: the same event from an honest client lost in a race costs
        -- one event, a ban would cost a customer a player.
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

    -- WaveShield's honeypot, replacing the route-policy check that used to sit here. Once
    -- tokenization is live no legitimate client ever reaches a plaintext name: the wrapped
    -- TriggerServerEvent sends to convertEvent(name), so arriving here means the caller went around
    -- it. Before the seed lands the plaintext route is still the real one, so it must stay open -
    -- banning during that window would ban every joiner. Virtualized; true means drop it.
    local function plaintextRouteRejected(sender, eventName)
        refreshEventSubstitution()
        if privateRouting.active and eventTokenizationReady() and tokenizedDispatchers[eventName] ~= nil then
            -- Private routing: this client may not hold the real seed yet. Wails decides; only
            -- 'ban' falls through to the honeypot below.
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

    local dispatchProtectedEvent = function(eventName, ...) LPH_ATTRIBUTES(VM(NONE))
        local sender = tonumber(source)
        if sender and sender > 0 and networkEvents[eventName] == true
            and not isIgnoredEvent(eventName)
            and plaintextRouteRejected(sender, eventName)
        then
            return nil
        end

        return fanoutProtectedEvent(eventName, ...)
    end

    -- Hands one dispatch to every registered handler; the pass-through layer.
    fanoutProtectedEvent = function(eventName, ...) LPH_ATTRIBUTES(VM(NONE))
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
        -- Built once per callback list rather than concatenated for every handler of every dispatch.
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
                    -- FiveM's native event routine starts every registered handler in its own
                    -- CreateThreadNow coroutine. Preserve that yield/error isolation after the
                    -- one-per-dispatch authorization step instead of serializing siblings here.
                    originalCitizenCreateThreadNow(function()
                        callback(originalTableUnpack(packedArgs, 1, packedArgs.n))
                    end, threadName)
                else
                    -- Non-FiveM test/fallback runtimes may not expose the scheduler primitive.
                    callback(originalTableUnpack(packedArgs, 1, packedArgs.n))
                end
            end
        end
        return nil
    end

    -- What Wails says a plaintext arrival from this sender means (private routing only): 'allow',
    -- 'ban' or 'drop'. Only 'allow' is cached, for a second; a refusal or error answers 'allow'.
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

    -- The decoy route of a protected event: the name a client derives from the seed in GlobalState.
    -- Nothing honest ever sends on it, so a trigger is a report, whatever it carries.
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

    -- Registered lazily: a handler added before the seed lands would otherwise keep only its
    -- plaintext route for the rest of the boot, and every trigger against it would then look like
    -- an attack once tokenization goes live.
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
            function(...) LPH_ATTRIBUTES(VM(NONE)) return dispatchProtectedEvent(eventName, ...) end
        )
        if not ok then
            protectedEventDispatchers[eventName] = nil
            originalError(registration, 0)
        end
        protectedEventDispatchers[eventName] = registration or true
        return true
    end

    -- A new seed (Wails started after this resource, or restarted): drop the routes under the old
    -- names and register every protected event under the new ones. Without this, the events this
    -- resource registered before the seed existed never got a route at all.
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
            -- The seed is published while Wails' own chunk is still loading, before its exports
            -- answer; report once it is up, for at most ten seconds.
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
            if wailsRuntimeBootstrapPending() then return originalGetConvar(varName, ...) end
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
            if wailsRuntimeBootstrapPending() then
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

    -- Escrowed Lua reports every one of its frames as source "=?" (short_src "?", currentline -1,
    -- real linedefined/lastlinedefined), measured on a live client and server 2026-10-05. Such a frame
    -- names neither a file nor a line, so a resource the installer marked as escrowed (manifest key
    -- wails_shared_escrow) is attributed to by that source alone. Assigned below, once the
    -- provenance table exists; in an unmarked resource "=?" stays an unexplained chunk.
    local ESCROW_SOURCE = '=?'
    local ESCROW_CALLSITE_FILE = '?escrow'
    local isEscrowResource
    local externalCallsiteVerified

    local function managedCallerInfo(nativeName)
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
            -- No file and no line to hand over: the server verifies this caller by resource alone.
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

    clientManagedCallerInfo = managedCallerInfo

    -- Full-stack provenance for AntiCodeInjection. managedCallerInfo stops at the first frame of this
    -- resource because an event intent needs only that frame; injected code that calls a native
    -- through a framework helper puts exactly such a frame on the stack. Here every Lua frame must be
    -- accounted for, and a frame naming a file has to agree with that file: a chunk name is whatever
    -- the executor chose, the file this client downloaded is not. Captured at load, before any
    -- injected code can replace LoadResourceFile or the string library.
    local provenance = {
        ownPrefix = '@' .. originalStringLower(currentResourceName or '') .. '/',
        ownExact = {}, ownPatterns = {}, externalResources = {},
        files = {}, frames = {}, frameCount = 0, callsites = {},
        loadResourceFile = LoadResourceFile, getInfo = originalDebugGetInfo,
        gmatch = string.gmatch, match = string.match, toNumber = tonumber,
    }
    -- This file's own chunk name as the runtime reports it, not as it is expected to be spelled.
    -- Called directly: through pcall, level 1 would be pcall itself.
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

    -- The installer's marker, read once (manifest metadata does not change inside a running VM).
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

    -- ox_lib loads imports/<module>/ lazily and names the chunk after no real file: its own loader
    -- (resource/init.lua) '@ox_lib/<module>/<context>.lua', the init.lua other resources include
    -- '@ox_lib/imports/<module>/<context>.lua', both over shared.lua .. '\n' .. <context>.lua. Such a
    -- frame is judged against exactly that text (path '\1<module>/<context>', see provenance.file),
    -- so a line or a function header the module does not have is still forged.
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

    -- class, resource to read the file from, path inside it. Uncached; see provenance.classify.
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
        -- An escrowed frame: attributed to this resource, with no file or line to check it against.
        if source == ESCROW_SOURCE then return isEscrowResource() and 'opaque' or 'foreign' end
        if originalStringSub(lower, 1, 1) ~= '@' then return 'foreign' end
        local slash = originalStringFind(lower, '/', 2, true)
        if not slash then return 'foreign' end
        -- './client/main.lua' is declared as 'client/main.lua'; the chunk name may keep the dots.
        local path = originalStringGsub(originalStringGsub(originalStringSub(name, slash + 1), '^%./', ''), '/%./', '/')
        if originalStringSub(lower, 1, slash) == provenance.ownPrefix then
            local relative = originalStringLower(path)
            -- An unreadable manifest cannot tell a declared file from a forged one: not judged.
            if not provenance.manifestKnown or provenance.declared(relative) then
                return 'own', currentResourceName, path
            end
            if provenance.ownPrefix == '@ox_lib/' then
                local module, context = provenance.oxLibModule(path, false)
                local dir = module and originalStringLower('imports/' .. module .. '/')
                -- The globs match any module name; ox_lib loads nothing for a module with no text.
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
            if prefix == '@ox_lib/' then
                local module, context = provenance.oxLibModule(path, true)
                if module then return 'external', resourceName, '\1' .. module .. '/' .. context end
            end
            return 'external', resourceName, path
        end
        return 'foreign'
    end

    -- Every guarded native call and every local TriggerEvent classifies each frame of its stack, and
    -- the answer depends only on the chunk name and on manifest data read once at load. Cached per
    -- chunk name; bounded because injected code picks its own names, past the bound it is computed.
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
        -- A file that is not Lua text at all (escrow ciphertext starts with FXAP, a precompiled chunk
        -- has NUL bytes) cannot be checked against a line: not judged. The readable files of an
        -- escrowed resource (escrow_ignore) are judged like any other file.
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

    -- A frame's claim against its file: the line exists and a function starts on its header line.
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

    -- The direct caller's line has to name the native, InvokeNative or an alias the file assigns
    -- it to. A file that never names it at all (obfuscated or built dynamically) is not judged.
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

    -- Bridge intents follow the rule natives already use: a file of a declared external resource is
    -- the caller when its call line names the native (or an alias the file assigns it to). The file
    -- must be readable and the frame must pass the same header check as every other file; a chunk
    -- name alone is never enough.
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

    -- nil when every frame is accounted for, else the finding. allowRuntimeCaller: thread starts
    -- whose direct caller is the Cfx runtime itself (its SetTimeout starts a thread).
    function provenance.check(nativeName, allowRuntimeCaller)
        local getInfo = provenance.getInfo
        if originalType(getInfo) ~= 'function' then return nil end
        local accounted, direct, wrapperTail = false, nil, false
        -- Level 2 up: this file's own frames (this function, the guard, the wrapper) are skipped
        -- by class, so the walk does not depend on how deep the guard is nested.
        for level = 2, 100 do
            local info = getInfo(level, 'Slt')
            if originalType(info) ~= 'table' then break end
            -- Native frames (C; 'J' in fengari) carry no chunk name of their own.
            if info.what == 'Lua' or info.what == 'main' then
                local class, resourceName, path = provenance.classify(info.source)
                if class == 'foreign' or class == 'forged-file' then
                    return class == 'foreign' and 'injected' or class
                end
                if resourceName then
                    local verdict = provenance.frameVerdict(info, resourceName, path)
                    if verdict ~= true then return verdict end
                end
                if class == 'shared' then
                    if direct == nil then wrapperTail = info.istailcall == true end
                elseif direct == nil then
                    direct = { class = class, resourceName = resourceName, path = path,
                        line = provenance.toNumber(info.currentline) or -1 }
                end
                if class == 'own' or class == 'external' or class == 'loader' or class == 'wails'
                    or class == 'opaque'
                then
                    accounted = true
                end
            end
        end
        if direct == nil then return 'injected' end
        if direct.class ~= 'own' and direct.class ~= 'external' and direct.class ~= 'loader'
            and direct.class ~= 'wails' and direct.class ~= 'opaque'
            and not (allowRuntimeCaller and direct.class == 'runtime')
        then
            return 'injected'
        end
        if not accounted and not (allowRuntimeCaller and direct.class == 'runtime') then return 'injected' end
        if not wrapperTail and (direct.class == 'own' or direct.class == 'external') then
            local byNative = provenance.callsites[nativeName]
            if not byNative then
                byNative = {}
                provenance.callsites[nativeName] = byNative
            end
            local siteKey = direct.path .. '\0' .. direct.line
            local ok = byNative[siteKey]
            if ok == nil then
                ok = provenance.callsite(direct.resourceName, direct.path, direct.line, nativeName)
                byNative[siteKey] = ok
            end
            if not ok then return 'forged-callsite' end
        end
        return nil
    end
    clientCallerProvenance = provenance.check

    -- Who replaced a global slot: the replacing function's own chunk, judged like a stack frame.
    -- A native function (C) carries no chunk and is not judged: `print = Citizen.Trace` is legal.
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

    -- Pass-through check: is this dispatch the server's own net event. Runs for every net event.
    local authoritativeServerCallback = function() LPH_ATTRIBUTES(VM(NONE))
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

    -- A local trigger this wrapper blocks is reported when its sender cannot be legitimate: the
    -- txAdmin monitor (menus inject TriggerEvent('esx_ambulancejob:revive') and friends there; txAdmin
    -- itself only raises chat suggestions and its freecam hooks locally), or a resource that is not
    -- running at all. Throttled per event.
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

    -- The decision for a net event that is neither the server's nor ignored: virtualized. Same
    -- conditions in the same order as the single wrapper had; true means drop the dispatch.
    local function foreignLocalDispatchBlocked(eventName)
        if not installedResourceCrossResourceLocalCallback(eventName)
            and localEventDispatchActive[eventName] ~= true
        then
            reportForeignLocalTrigger(eventName)
            return true
        end
        return false
    end

    local function guardedClientHandler(eventName, callback)
        if type(callback) ~= 'function' then return callback end
        return function(...) LPH_ATTRIBUTES(VM(NONE))
            -- A target resource can initialize before Wails in the client resource order. Until
            -- the provider's own start event completes, this wrapper must stay transparent so
            -- framework bootstrap traffic is not held behind an authorization bridge that does
            -- not exist yet.
            if wailsRuntimeBootstrapPending() then return callback(...) end
            if not wailsRuntimeExportsReady then
                dropDiagnostics.notReady(eventName)
                return nil
            end
            if clientNetworkEvents[eventName] == true
                and not isIgnoredEvent(eventName)
                and not authoritativeServerCallback()
                and foreignLocalDispatchBlocked(eventName)
            then
                dropDiagnostics.report('local-dispatch-blocked', eventName)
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

    -- AntiCodeInjection for local events. Menus revive through the framework by injecting
    -- TriggerEvent('esx_ambulancejob:revive') into es_extended or the ambulance script; the receiver
    -- trusts a local event from an instrumented resource, and the handler then revives from the
    -- script's own file with a valid witness. Only the sender's stack tells injected code apart, so
    -- every local trigger runs the full provenance walk. Wails answers true only while the detection
    -- is on, and only then is the event dropped. The report is throttled per event and finding; the
    -- walk and the block decision are per call.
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

    -- txAdmin's monitor only carries the guard block: its own events stay untouched, injected ones
    -- (the menus' favourite target) go through the same walk.
    -- injectedLocalTriggerBlocked answers false at once while AntiCodeInjection is off; the
    -- pass-throughs below read the switch first so that case never leaves them.
    if guardOnly and type(originalTriggerEvent) == 'function' then
        TriggerEvent = function(eventName, ...) LPH_ATTRIBUTES(VM(NONE))
            if originalType(eventName) == 'string' and not isCfxLocalExportEvent(eventName)
                and installedGuardSwitches.codeInjection
                and injectedLocalTriggerBlocked(eventName)
            then
                return nil
            end
            return originalTriggerEvent(eventName, ...)
        end
    end

    -- A local trigger into a network-registered handler: managed-caller provenance, then the
    -- dispatch with the local-dispatch flag held. Virtualized.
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
        TriggerEvent = function(eventName, ...) LPH_ATTRIBUTES(VM(NONE))
            if wailsRuntimeBootstrapPending() then
                return originalTriggerEvent(eventName, ...)
            end
            if not wailsRuntimeExportsReady then
                dropDiagnostics.notReady(eventName)
                return nil
            end
            if not validEventName(eventName) then return nil end
            if isCfxLocalExportEvent(eventName) or isIgnoredEvent(eventName) then
                return originalTriggerEvent(eventName, ...)
            end
            if installedGuardSwitches.codeInjection and injectedLocalTriggerBlocked(eventName) then
                return nil
            end
            -- A purely local event cannot enter a network-registered handler. Preserve ordinary
            -- framework initialization even when its source is an external manifest chunk; only
            -- local dispatch into a net-safe event needs managed-caller provenance.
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
        -- Pre-Wails calls have already taken the native route in the outer wrapper. From this point
        -- onward the caller is proven and may temporarily retain its route only while the live
        -- provider finishes exposing its opaque bridge.
        if type(authorizer) ~= 'function' then return nil, 'pending' end
        local ok, result = originalPcall(authorizer, eventName, caller.file, caller.line, rpcName or '')
        if ok ~= true then
            -- A Wails resource restart invalidates the previously returned closure while target
            -- resource VMs keep running. Drop the stale cache and preserve this startup call; the
            -- next invocation probes the new bridge.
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

        -- Send on the tokenized name once the seed is available, with the routing signature as the
        -- leading argument. Staying on the plaintext name until then is not a weakness: the server
        -- only treats a plaintext arrival as an attack once it holds the same seed, so both sides
        -- switch over together.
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
        dropDiagnostics.report('server-event-dropped', record.eventName, bootstrapState or 'refused')
        return nil
    end

    -- WaveShield's GenerateEventSignature. GetNetworkTime is synchronised to the server's clock,
    -- which is what lets the server validate the stamp against its own GetGameTimer; the sequence
    -- makes two triggers inside the same millisecond distinct so neither looks like a replay of
    -- the other.
    local routingSequence = math.random(1000, 9999)
    local lastRoutingStamp = 0

    generateRoutingSignature = function()
        local stamp = 0
        originalPcall(function() stamp = GetNetworkTime() end)
        if originalType(stamp) ~= 'number' or stamp <= lastRoutingStamp then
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

    -- The managed send: caller walk, injected-caller report, authorization and dispatch. Virtualized.
    -- Reached from the pass-throughs below by tail call, so managedCallerInfo sees the resource's
    -- caller at the same stack level as before.
    local function sendManagedServerEvent(eventName, ...)
        local caller = managedCallerInfo('TriggerServerEvent')
        -- No frame of this resource's files: authorizeInstalledServerEvent drops it below. Say so.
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
        TriggerServerEvent = function(eventName, ...) LPH_ATTRIBUTES(VM(NONE))
            if wailsRuntimeBootstrapPending() then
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
        TriggerLatentServerEvent = function(eventName, bps, ...) LPH_ATTRIBUTES(VM(NONE))
            if wailsRuntimeBootstrapPending() then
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

    -- The raw network bridges. Cfx implements TriggerServerEvent as msgpack_pack_args plus a global
    -- lookup of TriggerServerEventInternal, so the wrappers above are only one way in: a resource that
    -- packs its own payload and calls the bridge (sky_phone's bridge/network.lua does, for its only
    -- callback channel) never reaches them, arrives under its plaintext name without a signature and
    -- trips the plaintext route. The bridges get the same decision as the public API, applied to the
    -- packed payload: tokenized name, routing signature as the leading argument, the managed-caller
    -- and bridge-intent steps for a call from the resource itself. Calls this file already routed
    -- (the public wrappers forward through here), ignored events and anything before the seed lands
    -- go to the primitive untouched.
    --
    -- The signature is spliced into the payload bytes: a packed call is one MessagePack array of its
    -- arguments, so the leading element goes in behind the array header. Decoding and re-encoding
    -- would change nil holes and number types, and costs a pass over every callback. The layout is
    -- probed against msgpack.pack_args when this file loads; if the runtime does not produce it the
    -- bridges stay untouched, which is the behaviour from before this block existed.
    -- One table, one local: this is the client branch's main scope and it is close to the 200-local
    -- limit.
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

    -- Returns the payload with `element` (a short ASCII string) as a new first argument, or nil when
    -- the payload is not an array this function can extend.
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

    -- First argument of a packed call when it is a string: the callback name an RPC transport
    -- (esx:triggerServerCallback and friends) carries, which the bridge intent binds to.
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

    -- The managed send for a bridge call: caller walk, injected-caller report, authorization,
    -- dispatch. Virtualized, like sendManagedServerEvent, and reached by tail call for the same
    -- reason: managedCallerInfo has to see the resource's own frame.
    function bridge.sendManaged(latent, eventName, payload, bps)
        local caller = managedCallerInfo(latent and 'TriggerLatentServerEvent' or 'TriggerServerEvent')
        if originalType(caller) ~= 'table' and reportInjectedServerEvent then
            reportInjectedServerEvent(latent and 'TriggerLatentServerEvent' or 'TriggerServerEvent', eventName)
        end
        local args = { n = 0 }
        -- Only an RPC transport has a callback name to bind; installedRpcName answers nil for the rest.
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

    -- Whether this call is one this file has to route: not already a routed name, not ignored, and
    -- the seed is there. Pass-through layer, no decisions beyond that.
    bridge.eligible = function(eventName, payload) LPH_ATTRIBUTES(VM(NONE))
        if originalType(payload) ~= 'string' or not validEventName(eventName) then return false end
        if not refreshEventSubstitution() then return false end
        if unconvertEvent(eventName) ~= nil then return false end
        return not isIgnoredEvent(eventName)
    end

    if bridge.layoutOk then
        rawset(_G, 'TriggerServerEventInternal', function(eventName, payload, payloadLength) LPH_ATTRIBUTES(VM(NONE))
            if not bridge.eligible(eventName, payload) then
                return bridge.raw(eventName, payload, payloadLength)
            end
            if wailsRuntimeBootstrapPending() then
                return bridge.sendRouted(false, eventName, payload, nil)
            end
            if not wailsRuntimeExportsReady then
                dropDiagnostics.notReady(eventName)
                return nil
            end
            return bridge.sendManaged(false, eventName, payload, nil)
        end)
        rawset(_G, 'TriggerLatentServerEventInternal', function(eventName, payload, payloadLength, bps) LPH_ATTRIBUTES(VM(NONE))
            if not bridge.eligible(eventName, payload) then
                return bridge.rawLatent(eventName, payload, payloadLength, bps)
            end
            if wailsRuntimeBootstrapPending() then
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

local observationDetailKey = function(nativeName, detail) LPH_ATTRIBUTES(VM(NONE))
    -- Movement destinations on a 10m grid: a script moving the player every frame is still
    -- throttled, a jump to somewhere new is not.
    if originalType(detail) == 'table' and detail.x ~= nil and detail.y ~= nil then
        return originalTostring(originalMathFloor((tonumber(detail.x) or 0) / 10)) .. ':'
            .. originalTostring(originalMathFloor((tonumber(detail.y) or 0) / 10))
    end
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

local vehicleStateDetail = function(vehicle, value) LPH_ATTRIBUTES(VM(NONE))
    local entityNetId = nil
    if originalType(NetworkGetNetworkIdFromEntity) == 'function' and vehicle and vehicle ~= 0 then
        local ok, result = originalPcall(NetworkGetNetworkIdFromEntity, vehicle)
        if ok then entityNetId = tonumber(result) end
    end
    return { entityNetId = entityNetId, value = value }
end

-- Argument pickers for the hooks below: which argument is the observed detail. Shared, so the
-- per-call resolvers are not a closure each.
local hookArgument = {
    first = function(value) LPH_ATTRIBUTES(VM(NONE)) return value end,
    second = function(_, value) LPH_ATTRIBUTES(VM(NONE)) return value end,
    third = function(_, _, value) LPH_ATTRIBUTES(VM(NONE)) return value end,
    fourth = function(_, _, _, value) LPH_ATTRIBUTES(VM(NONE)) return value end,
    fifth = function(_, _, _, _, value) LPH_ATTRIBUTES(VM(NONE)) return value end,
    yes = function() LPH_ATTRIBUTES(VM(NONE)) return true end,
    no = function() LPH_ATTRIBUTES(VM(NONE)) return false end,
    -- A false toggle cannot travel as the detail on the client (sendObservation sends the target in
    -- its place), so the client side gets 1/0. The server keeps the boolean its rules evaluate.
    toggle = function(_, value) LPH_ATTRIBUTES(VM(NONE))
        if isServer then return value end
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
    -- Invincibility a script holds on the player (creator, spawn protection) excuses AntiInvincible.
    SetEntityInvincible = true, SetPlayerInvincible = true, SetEntityCanBeDamaged = true,
    -- Attribution and the settle window excuse a camera from the freecam checks.
    CreateCam = true, CreateCamera = true, CreateCamWithParams = true, CreateCameraWithParams = true,
    DestroyCam = true, DestroyAllCams = true, RenderScriptCams = true,
    -- A resource that dresses the player excuses that change from AntiChangeOutfit; a menu's
    -- "change outfit" from injected code must not. Scripts call these in bursts, so they stay out of
    -- the injection guard and only withhold the witness (client.lua's OutfitObservationNatives).
    SetPedComponentVariation = true, SetPedPropIndex = true, ClearPedProp = true, ClearAllPedProps = true,
    SetPedRandomComponentVariation = true, SetPedRandomProps = true, SetPedDefaultComponentVariation = true,
    -- A plate an integrated resource sets on the occupied vehicle excuses AntiVehiclePlateChanger
    -- (client.lua's recordInstalledPlateAction); one set from injected code must not.
    SetVehicleNumberPlateText = true,
    -- Infinite ammo and stamina a script grants itself (arena and minigame servers) excuse
    -- InfiniteAmmo/AntiNoReload and AntiInfiniteStamina (client.lua's installedAmmoHolders and
    -- installedStaminaActionAt); the same calls from injected code must not.
    SetPedInfiniteAmmo = true, SetPedInfiniteAmmoClip = true,
    RestorePlayerStamina = true, ResetPlayerStamina = true,
}

-- The send half of an observation: the provenance flag and the export call. Virtualized.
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
    -- An observation the server turns into a witness or an attribution, made by code the provenance
    -- walk does not account for (injected or forged), is flagged; Wails refuses it while
    -- AntiCodeInjection is on. The injection guard below reports these natives itself.
    local unmanaged = nil
    if provenanceCheckedNatives[nativeName] == true and originalType(clientCallerProvenance) == 'function' then
        local callerOk, finding = originalPcall(clientCallerProvenance, nativeName, false)
        unmanaged = callerOk and finding ~= nil or nil
        -- SetPedMoveRateOverride runs every frame and stays out of the per-call guard; its throttled
        -- observation (once per 5s) is where an injected call is reported.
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

-- The pass-through half: readiness and the per-native throttle, then the send as a statement (not a
-- tail call - sendObservation runs provenance.check, see the note at the top of this file).
local observe = function(action, nativeName, target, detail) LPH_ATTRIBUTES(VM(NONE))
    if not wailsRuntimeExportsReady then return end
    local now = GetGameTimer()
    if action ~= 'entity' then
        -- Server-side observations are per player, so the throttle has to be keyed per player too.
        -- Keyed by native alone, the common framework pattern of looping over GetPlayers() and
        -- calling the same native for each of them (teleport, protection, model) collapsed into a
        -- single observation: everyone after the first player got no authorised-action window and
        -- could be banned for an action their own server performed. The interval itself is
        -- unchanged, so a single player can still trigger no more observations than before.
        -- lastObservation therefore grows with natives x player slots, which is bounded by
        -- maxClients and holds two small values per entry.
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
        -- Overwrite the existing entry rather than replacing it. lastObservation grows with
        -- natives x player slots and every accepted observation used to allocate a fresh
        -- two-field table for a key that almost always already had one. The entry is private to
        -- this throttle and is only ever read through the comparison above, so rewriting the two
        -- fields is indistinguishable from swapping the table.
        if originalType(previous) == 'table' then
            previous.at, previous.detail = now, detailKey
        else
            lastObservation[observationKey] = { at = now, detail = detailKey }
        end
    end
    sendObservation(action, nativeName, target, detail)
end

-- The entity helpers below only answer "which player does this call act on"; pass-through layer.
local clientPed = function(entity) LPH_ATTRIBUTES(VM(NONE))
    return not isServer and entity == PlayerPedId() and entity or nil
end

local clientPlayer = function(player) LPH_ATTRIBUTES(VM(NONE))
    return not isServer and player == PlayerId() and player or nil
end

local serverPlayerForPed = function(ped) LPH_ATTRIBUTES(VM(NONE))
    if not isServer or not ped or ped == 0 or type(IsPedAPlayer) ~= 'function'
        or not IsPedAPlayer(ped) or type(NetworkGetEntityOwner) ~= 'function'
    then
        return nil
    end
    return NetworkGetEntityOwner(ped)
end

local playerPedTarget = function(ped) LPH_ATTRIBUTES(VM(NONE))
    if isServer then return serverPlayerForPed(ped) end
    return clientPed(ped)
end

local playerTarget = function(player) LPH_ATTRIBUTES(VM(NONE))
    if isServer then
        local target = tonumber(player)
        return target and target > 0 and GetPlayerName(target) ~= nil and target or nil
    end
    return clientPlayer(player)
end

local vehicleTarget = function(vehicle) LPH_ATTRIBUTES(VM(NONE))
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

-- In monitor nothing is observed: txAdmin's own teleports and heals must never mint a witness, and
-- the injection guard below wraps the untouched natives there.
-- On the client Wails acts on exactly the provenance-checked observations (the server's witnesses
-- and weapon attributions, client.lua's script-camera tracking) and dropped every other one, so only
-- those natives get an observing hook there; the injection guard still wraps the rest.
local function installHook(nativeName, action, predicate, detailResolver)
    if guardOnly then return end
    if not isServer and provenanceCheckedNatives[nativeName] ~= true then return end
    local original = _G[nativeName]
    if type(original) ~= 'function' then return end
    _G[nativeName] = function(...) LPH_ATTRIBUTES(VM(NONE))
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
    -- Entity intents are a server-side authority; a client one was never acted on.
    if not isServer then return end
    local original = _G[nativeName]
    if type(original) ~= 'function' then return end
    _G[nativeName] = function(...) LPH_ATTRIBUTES(VM(NONE))
        local ok, model = pcall(modelResolver, ...)
        if ok and model ~= nil then observe('entity', nativeName, true, model) end
        return original(...)
    end
end

local entityModel = function(entity) LPH_ATTRIBUTES(VM(NONE))
    if type(GetEntityModel) ~= 'function' or not entity or entity == 0 then return nil end
    return GetEntityModel(entity)
end

-- Where the native sends the player: the server excuses a teleport only if it lands there.
local coordinateDestination = function(_, x, y, z) LPH_ATTRIBUTES(VM(NONE))
    x, y, z = tonumber(x), tonumber(y), tonumber(z)
    if isServer or not x or not y or not z then return nil end
    return { x = x, y = y, z = z }
end
local vehicleDestination = function(_, vehicle) LPH_ATTRIBUTES(VM(NONE))
    if isServer or type(GetEntityCoords) ~= 'function' or not vehicle or vehicle == 0 then return nil end
    local ok, coords = pcall(GetEntityCoords, vehicle)
    if not ok or coords == nil then return nil end
    return { x = coords.x, y = coords.y, z = coords.z }
end
installHook('SetPedCoordsKeepVehicle', 'movement', playerPedTarget, coordinateDestination)
for _, nativeName in ipairs({ 'SetPedIntoVehicle', 'TaskWarpPedIntoVehicle' }) do
    installHook(nativeName, 'movement', playerPedTarget, vehicleDestination)
end
-- A script moving the player's own vehicle moves the player with it (garage, interior, impound).
-- Server side only the driver counts: an empty car's network owner is just whoever stands nearby.
local movedPlayerTarget = function(entity) LPH_ATTRIBUTES(VM(NONE))
    if not isServer then
        -- playerPedTarget then vehicleTarget, with the one PlayerPedId() read they both made.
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
if not isServer then
    installHook('NetworkStartSoloTutorialSession', 'tutorial', nil, hookArgument.yes)
    installHook('NetworkEndTutorialSession', 'tutorial', nil, hookArgument.no)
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
installHook('SetEntityVisible', 'appearance', playerPedTarget, hookArgument.second)
installHook('SetEntityAlpha', 'appearance', playerPedTarget, hookArgument.second)
installHook('ResetEntityAlpha', 'appearance', playerPedTarget, hookArgument.no)
installHook('SetPedCanRagdoll', 'appearance', playerPedTarget, hookArgument.second)
installHook('SetPedCanRagdollFromPlayerImpact', 'appearance', playerPedTarget, hookArgument.second)

for _, nativeName in ipairs({
    'SetEntityHealth', 'ResurrectPed', 'ReviveInjuredPed',
}) do
    installHook(nativeName, 'protection', playerPedTarget)
end
installHook('SetEntityProofs', 'protection', playerPedTarget, function(
    _, bulletProof, fireProof, explosionProof, collisionProof, meleeProof,
    steamProof, p7, drownProof
) LPH_ATTRIBUTES(VM(NONE))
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
    -- (ped, toggle, weapon) and (ped, toggle): the holder is kept per resource, ped and weapon.
    local ammoState = function(_, toggle, weapon) LPH_ATTRIBUTES(VM(NONE))
        return { on = toggle == true or toggle == 1, weapon = weapon }
    end
    installHook('SetPedInfiniteAmmo', 'weapon', playerPedTarget, ammoState)
    installHook('SetPedInfiniteAmmoClip', 'weapon', playerPedTarget, ammoState)
end
-- A sprint, swim or move-rate multiplier above the default keeps AntiReplicatedFastRun's lower band
-- quiet for the player. SetPedMoveRateOverride has to be called every frame to hold, so each is
-- observed at most once per 5s: the witness window is minutes long.
if not isServer then
    local speedObservedAt = {}
    local boostedTarget = function(nativeName, target, value) LPH_ATTRIBUTES(VM(NONE))
        value = tonumber(value)
        if not target or not value or value <= 1.0 then return nil end
        local now = originalType(originalGetGameTimer) == 'function' and originalGetGameTimer() or 0
        local last = speedObservedAt[nativeName]
        if last and now >= last and now - last < 5000 then return nil end
        speedObservedAt[nativeName] = now
        return target
    end
    installHook('SetRunSprintMultiplierForPlayer', 'stamina', function(player, multiplier) LPH_ATTRIBUTES(VM(NONE))
        return boostedTarget('SetRunSprintMultiplierForPlayer', clientPlayer(player), multiplier)
    end)
    installHook('SetSwimMultiplierForPlayer', 'stamina', function(player, multiplier) LPH_ATTRIBUTES(VM(NONE))
        return boostedTarget('SetSwimMultiplierForPlayer', clientPlayer(player), multiplier)
    end)
    installHook('SetPedMoveRateOverride', 'stamina', function(ped, rate) LPH_ATTRIBUTES(VM(NONE))
        return boostedTarget('SetPedMoveRateOverride', clientPed(ped), rate)
    end)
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
installHook('SetVehicleHandlingFloat', 'vehicle', vehicleTarget, function(vehicle, _, field, value) LPH_ATTRIBUTES(VM(NONE))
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
-- Same first two parameters as GiveWeaponToPed and the same meaning. Framework spawn loadouts
-- reach for it constantly (ESX job scripts in particular), and without the hook every weapon
-- handed over this way was unattributed by construction - the player was then banned for their
-- own loadout. The server normalises it back to GiveWeaponToPed before pushing the attribution.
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

-- Client-only from here; of the observing hooks only the camera ones install (see installHook).
if not isServer then
    for _, nativeName in ipairs({
        'SetWeaponDamageModifier', 'SetWeaponDamageModifierThisFrame', 'N_0x4757f00bc6323cfe',
    }) do
        installHook(nativeName, 'weapon', nil, function(weaponHash, value) LPH_ATTRIBUTES(VM(NONE))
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
            _G[nativeName] = function(cameraType, ...) LPH_ATTRIBUTES(VM(NONE))
                local handle = original(cameraType, ...)
                pcall(observe, 'camera', nativeName, true, { handle = handle, cameraType = cameraType })
                return handle
            end
        end
    end
    installHook('DestroyCam', 'camera', nil, hookArgument.first)
    installHook('DestroyAllCams', 'camera')
    installHook('RenderScriptCams', 'camera', nil, function(render, ease, easeTime) LPH_ATTRIBUTES(VM(NONE))
        return { toggle = render, ease = ease, easeTime = easeTime }
    end)
    installHook('NetworkSetInSpectatorMode', 'camera', nil, hookArgument.first)
    installHook('NetworkSetInSpectatorModeExtended', 'camera', nil, hookArgument.first)
    installHook('SetNightvision', 'camera', nil, hookArgument.first)
    installHook('SetSeethrough', 'camera', nil, hookArgument.first)

    for _, nativeName in ipairs({
        'DisplayOnscreenKeyboard', 'DisplayOnscreenKeyboardWithLongerInitialString',
        'UpdateOnscreenKeyboard', 'SetMouseCursorActiveThisFrame', 'ShowCursorThisFrame',
        'DisableAllControlActions', 'DisableControlAction', 'RequestScaleformMovie', 'RequestScaleformMovie_2',
    }) do
        installHook(nativeName, 'ui')
    end
    installHook('RequestStreamedTextureDict', 'ui', nil, hookArgument.first)
    installHook('DrawSprite', 'ui', nil, hookArgument.first)
    installHook('CreateRuntimeTxd', 'ui', nil, hookArgument.first)

    for _, nativeName in ipairs({
        'MumbleSetTalkerProximity', 'NetworkSetTalkerProximity', 'MumbleSetAudioOutputDistance',
    }) do
        installHook(nativeName, 'voice', nil, hookArgument.first)
    end

    -- Injection guard (AntiCodeInjection). Spawn/kill natives are only ever called by this
    -- resource's own files; code a menu injected into the resource (MachoInjectResource and the
    -- like) runs in a chunk that is none of them, so no frame on the stack belongs to the resource.
    -- Installed last so it wraps every hook above, and on Citizen.InvokeNative for menus that call
    -- the hash directly. A tripwire, not a wall: injected code shares this Lua state. Wails decides
    -- whether the finding counts (its own switch, off by default).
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
        -- What injected threads in the leaked Macho menus do once they run: take over entities,
        -- throw and attach them, jack, delete, spectate, ragdoll and godmode.
        NetworkRequestControlOfEntity = 0xB69317BF5E782347, AttachEntityToEntity = 0x6B9BBD38AB0796DF,
        AttachEntityToEntityPhysically = 0xC3675780C92F90F9, ClearPedTasksImmediately = 0xAAA34F8A7CB32098,
        SetEntityVelocity = 0x1C99BB7B6E96D16F, ApplyForceToEntity = 0xC5F68BE9613E2D18,
        SetVehicleForwardSpeed = 0xAB54A438726D25D5, TaskEnterVehicle = 0xC20E50AA46D09CA8,
        DeleteEntity = 0xAE3CBE5BF394C9C9, NetworkSetInSpectatorMode = 0x423DE3854BB50894,
        SetPedToRagdoll = 0xAE99FB955581844A, SetEntityInvincible = 0x3882114BDE571AD4,
        SetPlayerInvincible = 0x239528EACDC3E7DE, SetEntityProofs = 0xFAEE099C6F890BB8,
        SetEntityVisible = 0xEA1C610A04DB6BBB, GiveWeaponComponentToPed = 0xD966D51AA5B28BB9,
        -- Every other native this file hooks, without a hash (named calls only). Natives scripts
        -- call every frame stay out: SetPedMoveRateOverride, SetVehicleEngineTorqueMultiplier,
        -- SetWeaponDamageModifierThisFrame, DrawSprite, the control/cursor/keyboard/scaleform/
        -- texture-dict requests. client.lua's InstalledInjectionNativeNames mirrors this list.
        SetEntityCoords = false, SetEntityCoordsNoOffset = false, SetPedCoordsKeepVehicle = false,
        SetPedIntoVehicle = false, TaskWarpPedIntoVehicle = false, StartPlayerTeleport = false,
        NetworkStartSoloTutorialSession = false, NetworkEndTutorialSession = false,
        SetPlayerModel = false, SetVehicleNumberPlateText = false, SetDefaultVehicleNumberPlateTextPattern = false,
        SetEntityAlpha = false, ResetEntityAlpha = false, SetPedCanRagdoll = false,
        SetPedCanRagdollFromPlayerImpact = false, SetEntityHealth = false, ResurrectPed = false,
        ReviveInjuredPed = false, SetEntityCanBeDamaged = false, NetworkResurrectLocalPlayer = false,
        RestorePlayerStamina = false, ResetPlayerStamina = false, SetRunSprintMultiplierForPlayer = false,
        SetSwimMultiplierForPlayer = false, SetVehicleFixed = false, SetVehicleDeformationFixed = false,
        SetVehicleEngineHealth = false, SetVehicleBodyHealth = false, SetVehiclePetrolTankHealth = false,
        ModifyVehicleTopSpeed = false, SetVehicleEnginePowerMultiplier = false, SetVehicleCheatPowerIncrease = false,
        SetVehicleGravityAmount = false, SetVehicleHandlingFloat = false, AddAmmoToPed = false,
        AddAmmoToPedByType = false, AddPedAmmo = false, RefillAmmoInstantly = false, PedSkipNextReloading = false,
        SetAmmoInClip = false, SetPedAmmo = false, SetPedAmmoByType = false, RemoveWeaponFromPed = false,
        RemoveAllPedWeapons = false, ClonePedEx = false, SetWeaponDamageModifier = false,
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
    local injectionGuardHashes = {}
    local injectionReportedAt = {}
    local function reportInjectedCall(nativeName)
        if not wailsRuntimeExportsReady or not installedGuardSwitches.codeInjection
            or originalType(clientCallerProvenance) ~= 'function'
        then
            return
        end
        local ok, finding = originalPcall(clientCallerProvenance, nativeName, false)
        if not ok or finding == nil then return end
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
    -- reportInjectedCall returns at once unless Wails is ready and AntiCodeInjection is on; the
    -- pass-throughs read both first. The call stays a statement (see the note at the top).
    for nativeName, hash in pairs(injectionGuardNatives) do
        if hash then injectionGuardHashes[hash] = nativeName end
        local original = _G[nativeName]
        if originalType(original) == 'function' then
            _G[nativeName] = function(...) LPH_ATTRIBUTES(VM(NONE))
                if wailsRuntimeExportsReady and installedGuardSwitches.codeInjection then
                    reportInjectedCall(nativeName)
                end
                return original(...)
            end
        end
    end
    local originalInvokeNative = originalCitizenInternals.InvokeNative
    if originalType(originalInvokeNative) == 'function' and originalType(Citizen) == 'table' then
        local guardedInvokeNative = function(hash, ...) LPH_ATTRIBUTES(VM(NONE))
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
        -- The Tier A watcher below compares against this table: our wrapper is the expected slot.
        originalCitizenInternals.InvokeNative = guardedInvokeNative
    end

    -- AntiExecutorApi and AntiThreadInjection. One table, not a row of locals: this block shares the
    -- main chunk's 200-local budget. The menus call MachoHookNative and friends inside code they
    -- inject, so the executor hands its API to the target runtime, either as globals or in an
    -- environment it passes along (MachoInjectResource2). No legitimate script defines these names.
    local executorGuard = {
        apiNames = {
            'MachoHookNative', 'MachoUnhookNative', 'MachoInjectResource', 'MachoInjectResource2',
            'MachoInjectResource4', 'MachoInjectResourceRaw', 'MachoInjectThread', 'MachoIsolatedInject',
            'MachoInjectJavaScript', 'MachoResourceStop', 'MachoResourceStart', 'MachoResourceInjectable',
            'MachoBlockEvent', 'MachoCreateDui', 'MachoSendDuiMessage', 'MachoWebRequest',
            'MachoLockLogger', 'MachoMenuNotification', 'MachoPremiumWriteMemoryAdress', 'Macho9HookNative',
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
    function executorGuard.scan(environment, where) LPH_ATTRIBUTES(PRESET(FAST))
        if originalType(environment) ~= 'table' then return end
        for index = 1, #executorGuard.apiNames do
            local apiName = executorGuard.apiNames[index]
            local readOk, value = originalPcall(originalRawget, environment, apiName)
            if readOk and value ~= nil then executorGuard.report(apiName, where) end
        end
    end
    -- A thread started from code with no frame of this resource's files. Most injected payloads
    -- begin with CreateThread(function() ... end); this sees them before they do anything. The
    -- Cfx runtime's own scripts are never injected code.
    function executorGuard.checkThread(kind)
        -- The walk also feeds AntiExecutorApi (the injected code's environment is scanned below).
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
    -- checkThread returns at once unless Wails is ready and one of its two switches is on; the
    -- pass-through reads them first. A direct statement call, so checkThread's stack level 3 is
    -- still the thread's starter.
    function executorGuard.wrap(kind, original)
        if originalType(original) ~= 'function' then return nil end
        return function(...) LPH_ATTRIBUTES(VM(NONE))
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
            -- The Tier B watcher below compares against this table: our wrapper is the expected slot.
            originalCitizenWrappedApi.SetTimeout = executorGuard.citizenSetTimeout
        end
    end

    -- Global slot watch (AntiCodeInjection). Menus hook in Lua by replacing a slot of the resource
    -- they were injected into: a weapon or health getter, print, Citizen.Trace, a debug function.
    -- Every watched slot is snapshot here, after all of this file's own wrappers; a later change is
    -- judged by the replacing function's own chunk, like a stack frame. A wrapper from a file the
    -- resource declares is legitimate, one from injected or forged code is not. A native (C)
    -- replacement carries no chunk and is not judged. One table, one local (200-local budget).
    -- Each target is read with two rawgets in the loop itself (library, member) instead of through a
    -- closure per slot: about 340 slots per resource per pass, one pass every 5s.
    local slotWatch = { reported = {}, groups = {}, groupByLibrary = {} }
    function slotWatch.add(name, libraryName, key)
        local container = libraryName and originalRawget(_G, libraryName) or _G
        if originalType(container) ~= 'table' then return end
        local value = originalRawget(container, key)
        if value ~= nil then
            -- One group per container (the globals, or one library) with parallel arrays, so the pass
            -- reads the container once per group and then does one rawget and one compare per slot.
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
    -- Natives resolve lazily through _G's metatable; pin them so a replacement shows as a change.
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
    }
    for nativeName in pairs(injectionGuardNatives) do slotWatch.natives[#slotWatch.natives + 1] = nativeName end
    for _, nativeName in ipairs(slotWatch.natives) do
        local resolvedOk, resolved = originalPcall(function() return _G[nativeName] end)
        if resolvedOk and originalType(resolved) == 'function' and originalRawget(_G, nativeName) == nil then
            rawset(_G, nativeName, resolved)
        end
        slotWatch.add(nativeName, nil, nativeName)
    end
    -- A slot whose value changed: remember the new value, judge the replacing function by its own
    -- chunk, report once per slot.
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
    function slotWatch.check() LPH_ATTRIBUTES(PRESET(FAST))
        -- Skipped while AntiCodeInjection is off. `known` stays at the last judged value, so a hook
        -- installed meanwhile is still judged on the first check after the switch comes on.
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
            -- The common pass is one rawget and one compare per slot and nothing else. A missing
            -- container reads every slot as nil.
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
        originalExports('WailsIsAlive', function() LPH_ATTRIBUTES(VM(NONE))
            return true, wailsAliveHeartbeat
        end)
    end)
    -- The once-a-second driver runs in every instrumented resource, so it is pass-through layer: it
    -- only schedules and copies Wails' three guard booleans. The executor scan and the slot watch it
    -- calls stay virtualized (statements, never tail calls).
    if originalType(originalCreateThread) == 'function' and originalType(originalWait) == 'function' then
        originalCreateThread(function() LPH_ATTRIBUTES(VM(NONE))
            local tick = 0
            while true do
                originalWait(1000)
                wailsAliveHeartbeat = originalType(originalGetGameTimer) == 'function'
                    and originalGetGameTimer() or 0
                tick = tick + 1
                -- Every 5s (owner call 2026-10-02, was 2s), one tick after the executor scan.
                if tick % 5 == 1 and wailsRuntimeExportsReady then
                    local polled, codeInjection, threadInjection, executorApi = originalPcall(function()
                        return originalExports.Wails:InstalledGuardState()
                    end)
                    if polled and originalType(codeInjection) == 'boolean'
                        and originalType(threadInjection) == 'boolean' and originalType(executorApi) == 'boolean'
                    then
                        installedGuardSwitches.codeInjection = codeInjection
                        installedGuardSwitches.threadInjection = threadInjection
                        installedGuardSwitches.executorApi = executorApi
                    end
                end
                if tick % 5 == 0 and installedGuardSwitches.executorApi then
                    executorGuard.scan(executorGuard.resourceGlobals, 'global')
                end
                -- Every 5s (owner call 2026-10-02 under Rule 2, was every second), on its own tick of
                -- the five. A slot swapped and restored inside 5s is not seen; `known` keeps the
                -- last judged value, so a swap that stays is judged on the next pass.
                if tick % 5 == 2 then slotWatch.check() end
            end
        end)
    end
end
