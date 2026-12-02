
function WailsSessionSecurityPrivate.isCriticalInstalledEventName(eventName)
    if type(eventName) ~= 'string' then return true end
    local normalized = eventName:lower()
    for _, marker in ipairs({
        'admin', 'money', 'cash', 'bank', 'billing', 'inventory', 'item', 'weapon', 'vehicle',
        'garage', 'job', 'group', 'permission', 'role', 'ban', 'kick', 'delete', 'give', 'remove',
        'purchase', 'reward', 'transfer', 'spawn', 'revive', 'handcuff', 'craft', 'payout',
        'deposit', 'withdraw', 'salary', 'payment',
    }) do
        if normalized:find(marker, 1, true) then return true end
    end
    return false
end

function WailsSessionSecurityPrivate.installedEventCallsiteVerified(
    originResource,
    runtimeKind,
    eventName,
    sourceFile,
    sourceLine,
    rpcName
)
    local resource = WailsSessionSecurityPrivate.sharedInstallerResourceCatalog[originResource]
    if not resource or resource.status ~= 'instrumented' then return false end
    if sourceFile == WailsSessionSecurityPrivate.ESCROW_CALLSITE_FILE then
        return WailsSessionSecurityPrivate.isEscrowInstalledResource(originResource)
    end
    local eventKey = runtimeKind .. '\0' .. eventName .. '\0' .. sourceFile .. '\0' .. tostring(sourceLine)
    if rpcName then
        local rpcKey = runtimeKind .. '\0' .. rpcName .. '\0' .. sourceFile .. '\0' .. tostring(sourceLine)
        return resource.rpcOutgoing[rpcKey] == true or resource.outgoing[eventKey] == true
    end
    if resource.outgoing[eventKey] == true then return true end
    return resource.exact ~= true
        and not WailsSessionSecurityPrivate.isCriticalInstalledEventName(eventName)
        and WailsSessionSecurityPrivate.isStartupInstalledEventName(eventName)
end

function WailsSessionSecurityPrivate.isStartupInstalledEventName(eventName)
    if type(eventName) ~= 'string' then return false end
    local normalized = eventName:lower()
    for _, marker in ipairs({
        'setupcharacter', 'multicharacter', ':setup', 'character:init',
        'initialize', 'initialise', ':init', ':ready', ':loaded', 'playerloaded',
        'loadplayer', 'session:start', 'session:ready', 'playerjoining',
    }) do
        if normalized:find(marker, 1, true) then return true end
    end
    return false
end

function WailsSessionSecurityPrivate.installedEventDestinationVerified(
    invokingResource,
    runtimeKind,
    eventName,
    rpcName
)
    local resource = WailsSessionSecurityPrivate.sharedInstallerResourceCatalog[invokingResource]
    if not resource or resource.status ~= 'instrumented' then return false end
    if resource.handlers[runtimeKind .. '\0' .. eventName] == true then return true end
    if WailsSessionSecurityPrivate.isEscrowInstalledResource(invokingResource) then return true end
    return resource.exact ~= true and rpcName == nil
        and not WailsSessionSecurityPrivate.isCriticalInstalledEventName(eventName)
        and WailsSessionSecurityPrivate.isStartupInstalledEventName(eventName)
end

function WailsSessionSecurityPrivate.installedRpcDestinationVerified(rpcName, eventName)
    local luaKey = 'lua\0' .. rpcName
    local jsKey = 'js\0' .. rpcName
    for _, resource in pairs(WailsSessionSecurityPrivate.sharedInstallerResourceCatalog) do
        if resource.status == 'instrumented'
            and (resource.rpcHandlers[luaKey] == true or resource.rpcHandlers[jsKey] == true)
        then
            return true
        end
    end
    return false
end

function WailsSessionSecurityPrivate.isAutoClientLoaderResource(invokingResource)
    if Wails.RuntimeSettings.AutoClientLoader ~= true
        or not WailsSessionSecurityPrivate.isInstalledIntegrationResource(invokingResource)
    then
        return false
    end
    local markerOk, marker = trustedPcall(
        GetResourceMetadata,
        invokingResource,
        'wails_auto_clientloader',
        0
    )
    return markerOk and marker == '1'
end

function WailsSessionSecurityPrivate.beginAutoClientLoaderBootstrap(src, invokingResource)
    if not WailsSessionSecurityPrivate.isAutoClientLoaderResource(invokingResource) then return false end
    local connectionEpoch = WailsSessionSecurityPrivate.connectionEpochs[src]
    if connectionEpoch == nil or GetPlayerName(src) == nil then return false end
    local state = WailsSessionSecurityPrivate.autoClientLoaderBootstraps[src]
    if not state or state.connectionEpoch ~= connectionEpoch then
        state = { connectionEpoch = connectionEpoch, resources = {} }
        WailsSessionSecurityPrivate.autoClientLoaderBootstraps[src] = state
    end
    state.resources[invokingResource] = {
        phase = 'bootstrap',
        expiresAt = (GetGameTimer() + 10000) % WailsSessionSecurityPrivate.timerModulus,
    }
    return true
end

function WailsSessionSecurityPrivate.completeAutoClientLoaderBootstrap(src, invokingResource, failed)
    local state = WailsSessionSecurityPrivate.autoClientLoaderBootstraps[src]
    if not state or state.connectionEpoch ~= WailsSessionSecurityPrivate.connectionEpochs[src]
        or type(state.resources) ~= 'table'
    then
        return false
    end
    local entry = state.resources[invokingResource]
    if type(entry) ~= 'table' or entry.phase == 'strict' then return false end
    if failed == true then
        entry.phase = 'strict'
        entry.expiresAt = nil
    else
        entry.phase = 'draining'
        entry.expiresAt = (GetGameTimer() + 3000) % WailsSessionSecurityPrivate.timerModulus
    end
    return true
end

function WailsSessionSecurityPrivate.promoteAutoClientLoaderBootstrap(src, invokingResource)
    local state = WailsSessionSecurityPrivate.autoClientLoaderBootstraps[src]
    if not state or state.connectionEpoch ~= WailsSessionSecurityPrivate.connectionEpochs[src]
        or type(state.resources) ~= 'table'
    then
        return false
    end
    local entry = state.resources[invokingResource]
    if type(entry) ~= 'table' then return false end
    entry.phase = 'strict'
    entry.expiresAt = nil
    return true
end

function WailsSessionSecurityPrivate.allowAutoClientLoaderBootstrapEvent(
    src,
    invokingResource,
    runtimeKind,
    eventName,
    payload
)
    local state = WailsSessionSecurityPrivate.autoClientLoaderBootstraps[src]
    if not state or state.connectionEpoch ~= WailsSessionSecurityPrivate.connectionEpochs[src]
        or type(state.resources) ~= 'table'
        or not WailsSessionSecurityPrivate.isAutoClientLoaderResource(invokingResource)
    then
        return false
    end
    local entry = state.resources[invokingResource]
    if type(entry) ~= 'table' or entry.phase ~= 'bootstrap' and entry.phase ~= 'draining'
        or type(entry.expiresAt) ~= 'number'
    then
        return false
    end
    local now = GetGameTimer()
    if WailsSessionSecurityPrivate.timerReached(now, entry.expiresAt) then
        entry.phase = 'strict'
        entry.expiresAt = nil
        return false
    end

    local rpcName = type(payload) == 'table'
        and WailsSessionSecurityPrivate.normalizeInstalledRpcName(payload.rpcName) or nil
    if rpcName ~= nil or WailsSessionSecurityPrivate.isCriticalInstalledEventName(eventName) then
        return false
    end
    local resource = WailsSessionSecurityPrivate.sharedInstallerResourceCatalog[invokingResource]
    if not resource or resource.status ~= 'instrumented'
        or not WailsSessionSecurityPrivate.installedEventDestinationVerified(
            invokingResource,
            runtimeKind,
            eventName
        )
    then
        return false
    end
    local prefix = runtimeKind .. '\0' .. eventName .. '\0'
    local outgoingVerified = false
    for callsiteKey in pairs(resource.outgoing) do
        if callsiteKey:sub(1, #prefix) == prefix then
            outgoingVerified = true
            break
        end
    end
    if not outgoingVerified then return false end
    local policyAllowed = WailsSessionSecurityPrivate.allowInstalledEventPolicy(
        src,
        invokingResource,
        invokingResource,
        eventName,
        nil,
        payload
    )
    return policyAllowed == true
end

function WailsSessionSecurityPrivate.allowInstalledEventPolicy(
    src,
    originResource,
    invokingResource,
    eventName,
    rpcName,
    payload
)
    if type(payload) ~= 'table' or payload.valid ~= true
        or type(payload.count) ~= 'number' or payload.count ~= math.floor(payload.count)
        or payload.count < 0 or payload.count > 32
        or type(payload.bytes) ~= 'number' or payload.bytes ~= math.floor(payload.bytes)
        or payload.bytes < 0 or payload.bytes > 65536
        or type(payload.depth) ~= 'number' or payload.depth ~= math.floor(payload.depth)
        or payload.depth < 0 or payload.depth > 6
    then
        return false, 'payload'
    end
    local criticalEvent = WailsSessionSecurityPrivate.isCriticalInstalledEventName(eventName)
        or rpcName ~= nil and WailsSessionSecurityPrivate.isCriticalInstalledEventName(rpcName)
    if criticalEvent then
        if payload.count > 16 or payload.bytes > 16384 or payload.depth > 4 then
            return false, 'critical-payload'
        end
        local transportState = transportWatch[src]
        local ped = GetPlayerPed(src)
        if not transportState or transportState.ready ~= true or sessionTokens[src] == nil
            or not ped or ped == 0 or not DoesEntityExist(ped)
            or NetworkGetEntityOwner(ped) ~= src
            or type(GetPlayerRoutingBucket(src)) ~= 'number'
        then
            return false, 'critical-player-state'
        end
    end
    local now = GetGameTimer()
    WailsSessionSecurityPrivate.sweepInstalledEventTables(now)
    local function consumeBucket(key, limit, windowMs)
        local bucket = WailsSessionSecurityPrivate.installedEventPolicyBuckets[key]
        if not bucket or now < bucket.startedAt or now - bucket.startedAt >= windowMs then
            if not bucket then
                WailsSessionSecurityPrivate.installedEventPolicyBucketCount =
                    WailsSessionSecurityPrivate.installedEventPolicyBucketCount + 1
            end
            bucket = { startedAt = now, count = 0, windowMs = windowMs }
            WailsSessionSecurityPrivate.installedEventPolicyBuckets[key] = bucket
        end
        bucket.count = bucket.count + 1
        return bucket.count <= limit
    end
    if not consumeBucket(tostring(src) .. '\0aggregate', 120, 5000) then return false, 'aggregate-rate' end
    local exactKey = table.concat({
        tostring(src), originResource, invokingResource, eventName, rpcName or '-'
    }, '\0')
    if not consumeBucket(exactKey, criticalEvent and 20 or 40, 5000) then return false, 'event-rate' end
    return true
end

function WailsSessionSecurityPrivate.sweepInstalledEventTables(now)
    local P = WailsSessionSecurityPrivate
    if P.installedEventPolicyBucketCount + P.installedEventRejectLogCount < 1024 then return end
    if now >= P.installedEventSweptAt and now - P.installedEventSweptAt < 1000 then return end
    P.installedEventSweptAt = now
    local keptBuckets = 0
    for key, bucket in pairs(P.installedEventPolicyBuckets) do
        if now < bucket.startedAt or now - bucket.startedAt >= (bucket.windowMs or 5000) then
            P.installedEventPolicyBuckets[key] = nil
        else
            keptBuckets = keptBuckets + 1
        end
    end
    P.installedEventPolicyBucketCount = keptBuckets
    local keptLogs = 0
    for key, last in pairs(P.installedEventRejectLogs) do
        if now < last or now - last >= 5000 then
            P.installedEventRejectLogs[key] = nil
        else
            keptLogs = keptLogs + 1
        end
    end
    P.installedEventRejectLogCount = keptLogs
end

function WailsSessionSecurityPrivate.noteInstalledEventRejection(src, reason, eventName, resource)
    eventName = tostring(eventName):sub(1, 160)
    resource = tostring(resource):sub(1, 128)
    local key = table.concat({ tostring(src), tostring(reason), eventName, resource }, '\0')
    local now = GetGameTimer()
    WailsSessionSecurityPrivate.sweepInstalledEventTables(now)
    local last = WailsSessionSecurityPrivate.installedEventRejectLogs[key]
    if last and now >= last and now - last < 5000 then return end
    if last == nil then
        WailsSessionSecurityPrivate.installedEventRejectLogCount =
            WailsSessionSecurityPrivate.installedEventRejectLogCount + 1
    end
    WailsSessionSecurityPrivate.installedEventRejectLogs[key] = now
    if type(WailsSessionSecurityPrivate.logInstalledEventReject) == 'function' then
        WailsSessionSecurityPrivate.logInstalledEventReject(src, reason, eventName, resource)
    end
end

function WailsSessionSecurityPrivate.recordInstalledServerEventIntent(
    src,
    originResource,
    runtimeKind,
    eventName,
    sourceFile,
    sourceLine,
    rpcName,
    sequence
)
    if type(src) ~= 'number' or src <= 0
        or runtimeKind ~= 'lua' and runtimeKind ~= 'js'
        or type(eventName) ~= 'string' or #eventName < 1 or #eventName > 160
        or eventName:find('[%z\r\n]') ~= nil
        or not WailsSessionSecurityPrivate.normalizeInstalledSourcePath(sourceFile)
        or WailsSessionSecurityPrivate.normalizeInstalledRpcName(rpcName) == false
        or type(sourceLine) ~= 'number' or sourceLine ~= math.floor(sourceLine)
        or sourceLine < 1 or sourceLine > 10000000
        or type(sequence) ~= 'number' or sequence ~= math.floor(sequence)
        or sequence < 1 or sequence > 9007199254740991
        or not WailsSessionSecurityPrivate.isInstalledIntegrationResource(originResource)
    then
        return false
    end
    sourceFile = WailsSessionSecurityPrivate.normalizeInstalledSourcePath(sourceFile)
    rpcName = WailsSessionSecurityPrivate.normalizeInstalledRpcName(rpcName)
    local connectionEpoch = WailsSessionSecurityPrivate.connectionEpochs[src]
    if connectionEpoch == nil then return false end
    local state = WailsSessionSecurityPrivate.installedServerEventIntents[src]
    if not state or state.connectionEpoch ~= connectionEpoch then
        state = { connectionEpoch = connectionEpoch, events = {}, eventCount = 0, sequences = {} }
        WailsSessionSecurityPrivate.installedServerEventIntents[src] = state
    end
    local bridgeKey = originResource .. '\0' .. runtimeKind
    local lastSequence = state.sequences[bridgeKey] or 0
    if sequence <= lastSequence then return false end
    local callsiteVerified = WailsSessionSecurityPrivate.installedEventCallsiteVerified(
        originResource,
        runtimeKind,
        eventName,
        sourceFile,
        sourceLine,
        rpcName
    )
    if not callsiteVerified then
        WailsSessionSecurityPrivate.noteInstalledEventRejection(src, 'unverified-callsite', eventName, originResource)
        WailsSessionSecurityPrivate.emitEventDropNotice(originResource, eventName)
        return false
    end

    local now = GetGameTimer()
    local queue = state.events[eventName]
    if not queue then
        if state.eventCount >= 128 then return false end
        queue = {}
        state.events[eventName] = queue
        state.eventCount = state.eventCount + 1
    end
    for index = #queue, 1, -1 do
        if WailsSessionSecurityPrivate.timerReached(now, queue[index].expiresAt) then
            table.remove(queue, index)
        end
    end
    while #queue >= 8 do table.remove(queue, 1) end
    state.sequences[bridgeKey] = sequence
    queue[#queue + 1] = {
        expiresAt = (now + 1500) % WailsSessionSecurityPrivate.timerModulus,
        originResource = originResource,
        originRuntime = runtimeKind,
        sourceFile = sourceFile,
        sourceLine = sourceLine,
        rpcName = rpcName,
        sequence = sequence,
        callsiteVerified = callsiteVerified,
        consumedResources = {},
    }
    return true
end
function WailsSessionSecurityPrivate.consumeInstalledServerEventIntent(src, invokingResource, runtimeKind, eventName, payload)
    if type(src) ~= 'number' or src <= 0
        or runtimeKind ~= 'lua' and runtimeKind ~= 'js'
        or type(eventName) ~= 'string' or #eventName < 1 or #eventName > 160
        or eventName:find('[%z\r\n]') ~= nil
        or not WailsSessionSecurityPrivate.isLiveInstalledHookResource(invokingResource)
    then
        return false
    end
    local rpcName = type(payload) == 'table'
        and WailsSessionSecurityPrivate.normalizeInstalledRpcName(payload.rpcName) or nil
    if type(payload) == 'table' and payload.rpcName ~= nil and rpcName == false then return false end
    local state = WailsSessionSecurityPrivate.installedServerEventIntents[src]
    if not state or state.connectionEpoch ~= WailsSessionSecurityPrivate.connectionEpochs[src] then
        return false
    end
    local queue = state.events[eventName]
    if not queue then return false end
    local now = GetGameTimer()
    for index = #queue, 1, -1 do
        local intent = queue[index]
        if WailsSessionSecurityPrivate.timerReached(now, intent.expiresAt) then
            table.remove(queue, index)
        end
    end
    if #queue == 0 then
        state.events[eventName] = nil
        state.eventCount = math.max(0, state.eventCount - 1)
        return false
    end
    for index = 1, #queue do
        local intent = queue[index]
        if intent.rpcName == rpcName and intent.consumedResources[invokingResource] ~= true then
            local destinationVerified = WailsSessionSecurityPrivate.installedEventDestinationVerified(
                invokingResource,
                runtimeKind,
                eventName,
                rpcName
            )
            local rpcDestinationVerified = rpcName == nil
                or WailsSessionSecurityPrivate.installedRpcDestinationVerified(rpcName, eventName)
                or WailsSessionSecurityPrivate.isEscrowInstalledResource(invokingResource)
            if not intent.callsiteVerified or not destinationVerified or not rpcDestinationVerified then
                WailsSessionSecurityPrivate.noteInstalledEventRejection(
                    src,
                    'unverified-route',
                    eventName,
                    invokingResource
                )
                return false
            end
            local policyAllowed, policyReason = WailsSessionSecurityPrivate.allowInstalledEventPolicy(
                src,
                intent.originResource,
                invokingResource,
                eventName,
                rpcName,
                payload
            )
            if not policyAllowed then
                WailsSessionSecurityPrivate.noteInstalledEventRejection(
                    src,
                    policyReason,
                    eventName,
                    invokingResource
                )
                return false
            end
            intent.consumedResources[invokingResource] = true
            return true
        end
    end
    return false
end
function WailsSessionSecurityPrivate.broadcastClientPolicy()
    for _, playerId in ipairs(GetPlayers()) do
        local target = tonumber(playerId)
        if target then
            WailsSessionSecurityPrivate.pushDetectionConfig(target)
            WailsSessionSecurityPrivate.pushGameplayProof(target)
            local pushAntiEsp = WailsSessionSecurityPrivate.pushAntiEsp
            if type(pushAntiEsp) == 'function' then pcall(pushAntiEsp, target) end
        end
    end
end
function WailsSessionSecurityPrivate.validatePolicySnapshot(snapshot)
    if type(snapshot) ~= 'table'
        or type(snapshot.policyRevision) ~= 'number'
        or snapshot.policyRevision ~= math.floor(snapshot.policyRevision)
        or snapshot.policyRevision < 1
        or snapshot.policyRevision > 2147483647
        or type(snapshot.gameplayProofEnabled) ~= 'boolean'
    then
        return nil
    end
    local cleanConfig =
        WailsSessionSecurityPrivate.validateDetectionConfiguration(snapshot.configuration)
    local cleanRuntimeSettings =
        WailsSessionSecurityPrivate.validateRuntimeSettings(snapshot.runtimeSettings)
    local legacyPolicySource = snapshot.legacyDetectionPolicy
        or WailsSessionSecurityPrivate.disabledLegacyDetectionPolicyFallback()
    local cleanLegacyPolicy =
        WailsSessionSecurityPrivate.validateLegacyDetectionPolicy(legacyPolicySource)
    if not cleanConfig or not cleanRuntimeSettings or not cleanLegacyPolicy
        or not WailsSessionSecurityPrivate.legacyDetectionPolicyCompatible(cleanConfig, cleanLegacyPolicy)
    then
        return nil
    end
    return {
        policyRevision = snapshot.policyRevision,
        configuration = cleanConfig,
        runtimeSettings = cleanRuntimeSettings,
        gameplayProofEnabled = snapshot.gameplayProofEnabled,
        legacyDetectionPolicy = cleanLegacyPolicy,
    }
end

function WailsSessionSecurityPrivate.sharedInstallerSettingsFingerprint(runtimeSettings)
    runtimeSettings = type(runtimeSettings) == 'table' and runtimeSettings or {}
    local ignored = {}
    for _, value in ipairs(runtimeSettings.IgnoredScripts or {}) do
        if type(value) == 'string' then ignored[#ignored + 1] = value:lower() end
    end
    table.sort(ignored)
    return (runtimeSettings.AutoClientLoader == true and '1' or '0')
        .. '\0' .. table.concat(ignored, '\0')
end

function WailsSessionSecurityPrivate.commitPolicySnapshot(snapshot, broadcast)
    if type(snapshot) ~= 'table' then return false end
    local enforceNpcPopulationRequirement = WailsSessionSecurityPrivate.enforceNpcPopulationRequirement
    if type(enforceNpcPopulationRequirement) == 'function'
        and not enforceNpcPopulationRequirement(snapshot.legacyDetectionPolicy)
    then
        return false
    end
    local previousConfig = detectionConfig
    local previousConfigRevision = WailsSessionSecurityPrivate.detectionConfigRevision
    local previousPolicyRevision = WailsSessionSecurityPrivate.controlPlanePolicyRevision
    local previousInstallerSettings =
        WailsSessionSecurityPrivate.sharedInstallerSettingsFingerprint(Wails.RuntimeSettings)
    local previousAutoClientLoader = type(Wails.RuntimeSettings) == 'table'
        and Wails.RuntimeSettings.AutoClientLoader == true
    local effectiveGameplayProofEnabled = snapshot.gameplayProofEnabled == true
    local disablePendingEvidence = gameplayProofEnabled
        and not effectiveGameplayProofEnabled

    if broadcast then
        WailsSessionSecurityPrivate.recordDetectionConfigSnapshot(
            previousConfig,
            previousConfigRevision
        )
    end
    detectionConfig = snapshot.configuration
    WailsSessionSecurityPrivate.legacyDetectionPolicy = snapshot.legacyDetectionPolicy
    Wails.RuntimeSettings = snapshot.runtimeSettings
    WailsSessionSecurityPrivate.gameplayBypassPolicyGeneration =
        WailsSessionSecurityPrivate.gameplayBypassPolicyGeneration + 1
    WailsSessionSecurityPrivate.applyRuntimeAdminSettings(snapshot.runtimeSettings)
    WailsSessionSecurityPrivate.reconcileFxServerDetectionProtections(detectionConfig)
    WailsSessionSecurityPrivate.applyBlockedNetGameEvents(detectionConfig)
    WailsSessionSecurityPrivate.logPolicySnapshot(snapshot, 'policy applied')
    gameplayProofEnabled = effectiveGameplayProofEnabled
    WailsSessionSecurityPrivate.controlPlanePolicyRevision = snapshot.policyRevision

    local currentInstallerSettings =
        WailsSessionSecurityPrivate.sharedInstallerSettingsFingerprint(Wails.RuntimeSettings)
    if previousPolicyRevision == 0 then
        WailsSessionSecurityPrivate.sharedInstallerReconcilePending = true
        if WailsSessionSecurityPrivate.sharedInstallerAdmissionState ~= 'restart_pending' then
            WailsSessionSecurityPrivate.sharedInstallerAdmissionState = 'pending'
        end
    elseif previousInstallerSettings ~= currentInstallerSettings then
        WailsSessionSecurityPrivate.sharedInstallerReconcilePending = true
        WailsSessionSecurityPrivate.sharedInstallerForceRestartPending =
            WailsSessionSecurityPrivate.sharedInstallerForceRestartPending
            or previousAutoClientLoader ~= (Wails.RuntimeSettings.AutoClientLoader == true)
        if WailsSessionSecurityPrivate.sharedInstallerAdmissionState ~= 'restart_pending' then
            WailsSessionSecurityPrivate.sharedInstallerAdmissionState = 'pending'
        end
    elseif WailsSessionSecurityPrivate.sharedInstallerPolicyRevision == previousPolicyRevision then
        WailsSessionSecurityPrivate.sharedInstallerPolicyRevision = snapshot.policyRevision
    end

    if not broadcast then return true end
    WailsSessionSecurityPrivate.detectionConfigRevision = previousConfigRevision + 1
    WailsSessionSecurityPrivate.gameplayProofRevision =
        WailsSessionSecurityPrivate.gameplayProofRevision + 1
    if disablePendingEvidence then
        for captureSrc, capture in pairs(pendingEvidenceCaptures) do
            pendingEvidenceCaptures[captureSrc] = nil
            trustedPcall(function()
                exports[resourceName]:wailsTransportSetEvidenceWindow(
                    captureSrc,
                    capture.captureId,
                    false
                )
            end)
            capture.promise:resolve(nil)
        end
    end
    WailsSessionSecurityPrivate.broadcastClientPolicy()
    return true
end

local function getCrossChannelLiveness(src) LPH_ATTRIBUTES(PRESET(FAST))
    local state = crossChannelLiveness[src]
    if state then return state end
    state = {
        liveStateTotal = 0,
        liveStateEstablished = false,
        heartbeatTotal = 0,
        heartbeatEstablished = false,
        clientReadyIssued = false,
        clientReadyConfirmed = false,
        installedEventCompatibilityUntil =
            (GetGameTimer() + 120000) % WailsSessionSecurityPrivate.timerModulus,
        lastHeartbeatAt = 0,
        lastLiveStateAt = 0,
        liveStateSuccessesSinceHeartbeat = 0,
        heartbeatSuccessesSinceLiveState = 0,
        counterLeadConfirmations = 0,
        counterLeadFirstAt = 0,
    }
    crossChannelLiveness[src] = state
    return state
end

WailsSessionSecurityPrivate.isHeartbeatSchedulerGraceActive = function(now) LPH_ATTRIBUTES(PRESET(FAST))
    if WailsSessionSecurityPrivate.heartbeatSchedulerGraceUntil == 0 then return false end
    if WailsSessionSecurityPrivate.timerReached(
        now,
        WailsSessionSecurityPrivate.heartbeatSchedulerGraceUntil
    ) then
        WailsSessionSecurityPrivate.heartbeatSchedulerGraceUntil = 0
        return false
    end
    return true
end

WailsSessionSecurityPrivate.resetCrossChannelDesyncConfirmations = function(state)
    if type(state) ~= 'table' then return end
    state.liveStateSuccessesSinceHeartbeat = 0
    state.heartbeatSuccessesSinceLiveState = 0
    state.counterLeadConfirmations = 0
    state.counterLeadFirstAt = 0
end

WailsSessionSecurityPrivate.openHeartbeatSchedulerGrace = function(now)
    WailsSessionSecurityPrivate.heartbeatSchedulerGraceUntil =
        (now + WailsSessionSecurityPrivate.heartbeatMonitorHitchGraceMs)
            % WailsSessionSecurityPrivate.timerModulus
    for src in pairs(heartbeatMissPending) do
        heartbeatMissPending[src] = nil
    end
    for _, state in pairs(crossChannelLiveness) do
        WailsSessionSecurityPrivate.resetCrossChannelDesyncConfirmations(state)
    end
end

WailsSessionSecurityPrivate.noteHeartbeatMonitorTick = function(now)
    local elapsed = WailsSessionSecurityPrivate.timerElapsed(
        now,
        WailsSessionSecurityPrivate.heartbeatMonitorLastCheckAt
    )
    WailsSessionSecurityPrivate.heartbeatMonitorLastCheckAt = now
    if elapsed > WailsSessionSecurityPrivate.heartbeatMonitorHitchThresholdMs then
        WailsSessionSecurityPrivate.openHeartbeatSchedulerGrace(now)
        return true, elapsed
    end
    return WailsSessionSecurityPrivate.isHeartbeatSchedulerGraceActive(now), elapsed
end

local function noteAcceptedHeartbeat(
    src,
    acceptedAt,
    clientReadyWitness,
    securityPulsesReady,
    policyCurrent,
    schedulerGraceActive
) LPH_ATTRIBUTES(PRESET(FAST))
    local state = getCrossChannelLiveness(src)
    local watchState = transportWatch[src]
    if state.heartbeatTotal == 0 then
        WailsSessionSecurityPrivate.logBootstrapStage(
            src,
            watchState,
            'first_heartbeat',
            'authenticated=true'
        )
    end
    state.heartbeatTotal = state.heartbeatTotal + 1
    if clientReadyWitness then
        if not state.clientReadyConfirmed then
            WailsSessionSecurityPrivate.logBootstrapStage(
                src,
                watchState,
                'ready_confirmed',
                ('heartbeat_total=%d live_state_total=%d'):format(
                    state.heartbeatTotal,
                    state.liveStateTotal
                )
            )
        end
        state.clientReadyConfirmed = true
    end
    if state.heartbeatTotal >= REQUIRED_HEARTBEAT_SUCCESSES
        and state.liveStateEstablished
        and securityPulsesReady
        and policyCurrent
        and not state.clientReadyConfirmed
    then
        state.clientReadyIssued = true
        WailsSessionSecurityPrivate.clearAdmissionFailures(GetPlayerIdentifierByType(src, 'license'))
        WailsSessionSecurityPrivate.logBootstrapStage(
            src,
            watchState,
            'ready_issued',
            ('heartbeat_total=%d live_state_total=%d'):format(
                state.heartbeatTotal,
                state.liveStateTotal
            )
        )
        TriggerClientEvent(HEARTBEAT_READY_EVENT, src, sessionTokens[src], state.heartbeatTotal)
    end
    if state.heartbeatTotal >= CROSS_CHANNEL_REQUIRED_SUCCESSES then
        state.heartbeatEstablished = true
    end
    state.lastHeartbeatAt = acceptedAt
    state.liveStateSuccessesSinceHeartbeat = 0
    if schedulerGraceActive
        or not state.liveStateEstablished or state.lastLiveStateAt == 0 or
       WailsSessionSecurityPrivate.timerElapsed(acceptedAt, state.lastLiveStateAt)
            <= CLIENT_HEARTBEAT_MISS_THRESHOLD_MS then
        state.heartbeatSuccessesSinceLiveState = 0
        return false
    end

    state.heartbeatSuccessesSinceLiveState = state.heartbeatSuccessesSinceLiveState + 1
    return state.heartbeatSuccessesSinceLiveState >= CROSS_CHANNEL_REQUIRED_SUCCESSES
end

WailsSessionSecurityPrivate.noteLiveStateCounterLead = function(
    state,
    acceptedAt,
    acceptedLiveStateCounter,
    heartbeatLiveStateCounter,
    schedulerGraceActive
) LPH_ATTRIBUTES(PRESET(FAST))
    local lead = type(acceptedLiveStateCounter) == 'number'
        and type(heartbeatLiveStateCounter) == 'number'
        and (acceptedLiveStateCounter - heartbeatLiveStateCounter)
        or 0
    if schedulerGraceActive or lead <= WailsSessionSecurityPrivate.liveStateHeartbeatCounterSlack then
        state.counterLeadConfirmations = 0
        state.counterLeadFirstAt = 0
        return false, lead
    end
    if state.counterLeadConfirmations == 0 then
        state.counterLeadFirstAt = acceptedAt
    end
    state.counterLeadConfirmations = state.counterLeadConfirmations + 1
    return state.counterLeadConfirmations
            >= WailsSessionSecurityPrivate.crossChannelCounterLeadConfirmations
        and WailsSessionSecurityPrivate.timerElapsed(acceptedAt, state.counterLeadFirstAt)
            >= WailsSessionSecurityPrivate.crossChannelCounterLeadMinMs,
        lead
end

local function noteAcceptedLiveState(src, acceptedAt) LPH_ATTRIBUTES(PRESET(FAST))
    local state = getCrossChannelLiveness(src)
    local watchState = transportWatch[src]
    if state.liveStateTotal == 0 then
        WailsSessionSecurityPrivate.logBootstrapStage(
            src,
            watchState,
            'first_live_state',
            'authenticated=true'
        )
    end
    state.liveStateTotal = state.liveStateTotal + 1
    state.lastLiveStateAt = acceptedAt
    if state.liveStateTotal >= CROSS_CHANNEL_REQUIRED_SUCCESSES then
        if not state.liveStateEstablished then
            WailsSessionSecurityPrivate.logBootstrapStage(
                src,
                watchState,
                'live_state_established',
                ('frames=%d'):format(state.liveStateTotal)
            )
            TriggerClientEvent(WailsSessionSecurityPrivate.heartbeatNowEvent, src, sessionTokens[src])
        end
        state.liveStateEstablished = true
    end
    state.liveStateSuccessesSinceHeartbeat = state.liveStateSuccessesSinceHeartbeat + 1
    state.heartbeatSuccessesSinceLiveState = 0
end

local function didLiveStateOutliveHeartbeat(src, lastHeartbeatAt, now)
    local state = crossChannelLiveness[src]
    return state ~= nil
        and state.heartbeatEstablished
        and state.liveStateEstablished
        and state.lastHeartbeatAt == lastHeartbeatAt
        and WailsSessionSecurityPrivate.timerDelta(state.lastLiveStateAt, lastHeartbeatAt) > 0
        and state.liveStateSuccessesSinceHeartbeat >= CROSS_CHANNEL_REQUIRED_SUCCESSES
        and WailsSessionSecurityPrivate.timerElapsed(now, state.lastLiveStateAt)
            <= CROSS_CHANNEL_LIVE_STATE_FRESHNESS_MS
end

local bannedIdentifiers = {}
local BAN_REFRESH_INTERVAL_MS = 10000
WailsSessionSecurityPrivate.lastBanSnapshot = nil
WailsSessionSecurityPrivate.BAN_SNAPSHOT_REUSE_MAX_MS = 300000
local banListLoaded = false
local protectionGateOpen = false
local protectionLockdownAnnounced = false
local refreshBanList
WailsSessionSecurityPrivate.cacheBannedIdentifier = function(identifier, cacheEntry)
    if identifier == nil then return false end
    bannedIdentifiers[identifier] = cacheEntry
    WailsSessionSecurityPrivate.banCacheAdditiveRevision =
        WailsSessionSecurityPrivate.banCacheAdditiveRevision + 1
    return true
end

local DEV = false

local AUTO_UPDATE = true

WailsSessionSecurityPrivate.applyRuntimeAdminSettings = function(runtimeSettings)
    if type(runtimeSettings) ~= 'table' then return end
    DEV = runtimeSettings.DevMode == true
    WailsSessionSecurityPrivate.devMode = DEV
    AUTO_UPDATE = runtimeSettings.AutoUpdate == true
end

local WAILS_TAG = '^0[^1Wails^0] '

local DEVLOG_STATE = {
    serverMaxBuffer = 200,
    serverBuffer = {},
    playerMaxBuffer = 100,
    playerMaxBuffers = 128,
    playerBuffers = {},
    playerLicenseBySource = {},
    playerBufferCount = 0,
    playerFlushInFlight = {},
}

local function pushDevLog(severity, message)
    if #DEVLOG_STATE.serverBuffer >= DEVLOG_STATE.serverMaxBuffer then table.remove(DEVLOG_STATE.serverBuffer, 1) end
    DEVLOG_STATE.serverBuffer[#DEVLOG_STATE.serverBuffer + 1] = {
        severity = severity,
        message = tostring(message),
        atMs = os.time() * 1000,
    }
end

local function pushPlayerDevLog(src, severity, message)
    src = tonumber(src)
    if not src then return end
    local playerLicense = DEVLOG_STATE.playerLicenseBySource[src] or GetPlayerIdentifierByType(src, 'license')
    local playerName = GetPlayerName(src)
    if type(playerLicense) ~= 'string' or #playerLicense == 0 or type(playerName) ~= 'string' or #playerName == 0 then return end

    local buffer = DEVLOG_STATE.playerBuffers[playerLicense]
    if not buffer then
        if DEVLOG_STATE.playerBufferCount >= DEVLOG_STATE.playerMaxBuffers then return end
        buffer = { playerLicense = playerLicense, playerName = playerName, entries = {} }
        DEVLOG_STATE.playerBuffers[playerLicense] = buffer
        DEVLOG_STATE.playerBufferCount = DEVLOG_STATE.playerBufferCount + 1
    else
        buffer.playerName = playerName
    end
    DEVLOG_STATE.playerLicenseBySource[src] = playerLicense
    if #buffer.entries >= DEVLOG_STATE.playerMaxBuffer then table.remove(buffer.entries, 1) end
    buffer.entries[#buffer.entries + 1] = {
        severity = severity,
        message = tostring(message),
        atMs = os.time() * 1000,
    }
end

local function log(msg) print(WAILS_TAG .. msg); pushDevLog('info', msg) end
local function logOk(msg) print(WAILS_TAG .. msg .. '^7'); pushDevLog('ok', msg) end
local function logWarn(msg) print(WAILS_TAG .. '^1' .. msg .. '^7'); pushDevLog('warn', msg) end
local function logDev(msg) if DEV then print('^8[Wails:dev]^7 ' .. tostring(msg)) end; pushDevLog('dev', msg) end

function WailsSessionSecurityPrivate.logPolicySnapshot(snapshot, label)
    if not DEV or type(snapshot) ~= 'table' then return end
    label = tostring(label or 'policy')
    local function dump(name, value)
        local encodeOk, encoded = pcall(json.encode, value)
        if not encodeOk or type(encoded) ~= 'string' then
            logDev(('%s %s: <unencodable>'):format(label, name))
            return
        end
        local keyCount = 0
        if type(value) == 'table' then
            for _ in pairs(value) do keyCount = keyCount + 1 end
        end
        logDev(('%s %s: %d keys, %d bytes'):format(label, name, keyCount, #encoded))
        for offset = 1, #encoded, 400 do
            logDev('  ' .. encoded:sub(offset, offset + 399))
        end
    end
    dump('configuration', snapshot.configuration)
    dump('runtimeSettings', snapshot.runtimeSettings)
    dump('legacyDetectionPolicy', snapshot.legacyDetectionPolicy)
    logDev(('%s revision=%s gameplayProof=%s'):format(
        label,
        tostring(snapshot.policyRevision),
        tostring(snapshot.gameplayProofEnabled)
    ))
end
logPlayerDev = function(src, msg) logDev(msg); pushPlayerDevLog(src, 'dev', msg) end
local function logPlayerWarn(src, msg) logWarn(msg); pushPlayerDevLog(src, 'warn', msg) end
WailsSessionSecurityPrivate.logProtectionChannelDesync = function(src, code, details)
    logPlayerDev(src, ('protection channel reconnect: code=%s %s'):format(
        WailsSessionSecurityPrivate.boundedPublicDiagnostic(code, 64),
        WailsSessionSecurityPrivate.boundedPublicDiagnostic(details or '', 180)
    ))
end
WailsSessionSecurityPrivate.logInstalledEventReject = function(src, reason, eventName, resource)
    logPlayerDev(src, ('installed event blocked: %s | %s | %s'):format(
        tostring(reason),
        WailsSessionSecurityPrivate.boundedPublicDiagnostic(eventName, 80),
        WailsSessionSecurityPrivate.boundedPublicDiagnostic(resource, 80)
    ))
end
WailsSessionSecurityPrivate.logBootstrapStage = function(src, state, stage, details) LPH_ATTRIBUTES(PRESET(FAST))
    if type(state) ~= 'table'
        or state.connectionEpoch ~= WailsSessionSecurityPrivate.connectionEpochs[src]
        or type(stage) ~= 'string'
    then
        return
    end
    if type(state.bootstrapStageLogs) ~= 'table' then state.bootstrapStageLogs = {} end
    if state.bootstrapStageLogs[stage] then return end
    state.bootstrapStageLogs[stage] = true
    local startedAt = tonumber(state.bootstrapStartedAt)
    local elapsed = startedAt
        and WailsSessionSecurityPrivate.timerElapsed(GetGameTimer(), startedAt)
        or nil
    logPlayerDev(src, ('client bootstrap stage=%s%s%s'):format(
        WailsSessionSecurityPrivate.boundedPublicDiagnostic(stage, 48),
        elapsed and (' at=%dms'):format(elapsed) or '',
        details and (' ' .. WailsSessionSecurityPrivate.boundedPublicDiagnostic(details, 180)) or ''
    ))
end

local function truncate(s, n)
    s = tostring(s)
    if #s <= n then return s end
    return s:sub(1, n) .. '...'
end

local function printConnectedBanner(serverName)
    local enabled = 0
    for _, on in pairs(detectionConfig) do
        if on == true then enabled = enabled + 1 end
    end
end

local LIVE_STATE_INTERVALS = { base = 2000, max = 5000, min = 1000 }

local function getLiveStateInterval()
    local playerCount = #GetPlayers()
    if playerCount <= 16 then
        return LIVE_STATE_INTERVALS.min
    elseif playerCount <= 32 then
        return LIVE_STATE_INTERVALS.base
    elseif playerCount <= 64 then
        return 3000
    else
        return LIVE_STATE_INTERVALS.max
    end
end

local MAX_REASON_LENGTH = 256

local function clampReasonBytes(reason)
    if #reason <= MAX_REASON_LENGTH then return reason end
    local out = reason:sub(1, MAX_REASON_LENGTH)
    local i = #out
    while i > 0 do
        local b = out:byte(i)
        if b < 0x80 or b >= 0xC0 then
            local need = (b < 0x80 and 1) or (b < 0xE0 and 2) or (b < 0xF0 and 3) or 4
            if (#out - i + 1) < need then
                out = out:sub(1, i - 1)
            end
            break
        end
        i = i - 1
    end
    return out
end

local function sanitizeReason(reason)
    if type(reason) ~= 'string' then return 'Detection' end
    reason = clampReasonBytes(reason)
    if reason == '' or not reason:find('%S') then return 'Detection' end
    if type(utf8) ~= 'table' or type(utf8.len) ~= 'function' then return 'Detection' end
    local validUtf8, length = pcall(utf8.len, reason)
    if not validUtf8 or length == nil then return 'Detection' end
    return reason
end

-- 64 lives in 3 places: here, validateAdmissionIdentifiers and handlers.ts in ingress-api
WailsSessionSecurityPrivate.MAX_PLAYER_IDENTIFIERS = 64

local IDENTIFIER_TYPE_MAP = {
    steam = 'STEAM',
    discord = 'DISCORD',
    license = 'LICENSE',
    license2 = 'LICENSE2',
    fivem = 'FIVEM',
    ip = 'IP',
    xbl = 'XBL',
    live = 'LIVE',
}

function Wails.GetPlayerSecurityIdentifiers(src, includeClientFingerprints)
    local identifiers = {}
    local seen = {}

    local function append(identifierType, value)
        if type(value) ~= 'string' or #value == 0 or seen[value] then return end
        seen[value] = true
        identifiers[#identifiers + 1] = { type = identifierType, value = value }
    end

    local tokenIdentifiers = {}
    for _, value in ipairs(GetPlayerIdentifiers(src)) do
        local identifierType = value:match('^([^:]+):')
        identifierType = identifierType and identifierType:lower() or nil
        append((identifierType and IDENTIFIER_TYPE_MAP[identifierType]) or 'OTHER', value)
    end

    if includeClientFingerprints and clientLiveState[src] and type(clientLiveState[src].extraIdentifiers) == 'table' then
        for _, identifier in ipairs(clientLiveState[src].extraIdentifiers) do
            append(identifier.type, identifier.value)
        end
    end

    local tokenCount = GetNumPlayerTokens(src)
    for index = 0, tokenCount - 1 do
        local token = GetPlayerToken(src, index)
        if type(token) == 'string' and #token > 0 and not seen['hwid:' .. token] then
            tokenIdentifiers[#tokenIdentifiers + 1] = 'hwid:' .. token
        end
    end
    table.sort(tokenIdentifiers)
    for index = 1, #tokenIdentifiers do
        if #identifiers >= WailsSessionSecurityPrivate.MAX_PLAYER_IDENTIFIERS then break end
        append('HWID', tokenIdentifiers[index])
    end

    return identifiers
end

local banInProgress = {}

-- new message kind: also KIND_LIMITS in ingress.js and secureMessageHandlers below
local RATE_LIMITS = {
    detection = { burst = 12, window = 10000 },
    installed = { burst = 80, window = 10000 },
    installedweapon = { burst = 48, window = 10000 },
    installedEvent = { burst = 512, window = 10000 },
    webrtc = { burst = 32, window = 10000 },
    nativewatch = { burst = 60, window = 10000 },
    nativeinvariant = { burst = 12, window = 60000 },
    installeddrop = { burst = 30, window = 60000 },
    installedholder = { burst = 90, window = 60000 },
    installedintent = { burst = 100, window = 60000 },
    callsiteattest = { burst = 30, window = 60000 },
    livestate = { burst = 12, window = 10000 },
    pedidentity = { burst = 8, window = 10000 },
    heartbeat = { burst = 15, window = 10000 },
    heartbeatMalformedLog = { burst = 2, window = 10000 },
    evidence = { burst = 264, window = 10000 },
    init = { burst = 2, window = 10000 },
    clientloader = { burst = 1024, window = 10000 },
    clientloaderack = { burst = 2048, window = 10000 },
    vehiclelock = { burst = 8, window = 10000 },
    routingsecret = { burst = 4, window = 30000 },
    screenshot = { burst = 3, window = 10000 },
    ingameadmin = { burst = 40, window = 10000 },
}
local rateBuckets = {}

local function allowRequest(src, class) LPH_ATTRIBUTES(PRESET(FAST))
    local cfg = RATE_LIMITS[class]
    local buckets = rateBuckets[class]
    if not buckets then
        buckets = {}
        rateBuckets[class] = buckets
    end
    local now = GetGameTimer()
    local bucket = buckets[src]
    if not bucket then
        bucket = { tokens = cfg.burst, lastRefillAt = now }
        buckets[src] = bucket
    end
    local refillElapsed = WailsSessionSecurityPrivate.timerElapsed(now, bucket.lastRefillAt)
    if refillElapsed >= cfg.window then
        bucket.tokens = cfg.burst
        bucket.lastRefillAt = now
    end
    if bucket.tokens <= 0 then return false end
    bucket.tokens = bucket.tokens - 1
    return true
end

WailsSessionSecurityPrivate.interlockFiles = {
    'stuff/server/server.lua',
    'fxmanifest.lua',
    'stuff/server/ingress.js',
    'stuff/client/client.lua',
    'stuff/clientloader/clientloader.lua',
    'stuff/shared/shared.lua',
    'stuff/shared/shared.js',
    'web/ui.html',
    'web/ui.js',
}
WailsSessionSecurityPrivate.interlockFail = function(code)
    print(('[Wails] Fatal resource error %s: a Wails file is missing or not running. Reinstall Wails from the panel.'):format(tostring(code)))
    trustedPcall(function() exports[resourceName]:wailsInterlockFail(code) end)
    local osTable = os
    if type(osTable) == 'table' and type(osTable.exit) == 'function' then trustedPcall(osTable.exit, 1) end
    local junk = {}
    for index = 1, 256 do
        junk[index] = ('local v%x = function(a, b) return a ~ 0x%x end'):format(
            math.random(0, 0xffffff), math.random(0, 0xffffff))
    end
    junk[#junk + 1] = 'end end'
    trustedPcall(trustedSaveResourceFile, resourceName, WailsSessionSecurityPrivate.interlockFiles[1],
        table.concat(junk, '\n'), -1)
    trustedPcall(trustedExecuteCommand, 'quit')
end
do
    for _, path in ipairs(WailsSessionSecurityPrivate.interlockFiles) do
        local readOk, content = trustedPcall(trustedLoadResourceFile, resourceName, path)
        if not readOk or type(content) ~= 'string' or #content == 0 then
            WailsSessionSecurityPrivate.interlockViolation = 'E3'
            break
        end
    end
end
do
    local rotation = 0
    local function sweepOnePeer()
        local files = WailsSessionSecurityPrivate.interlockFiles
        rotation = rotation % #files + 1
        local function unreadable()
            local readOk, content = trustedPcall(trustedLoadResourceFile, resourceName, files[rotation])
            return not readOk or type(content) ~= 'string' or #content == 0
        end
        if unreadable() then
            Citizen.SetTimeout(2000, function()
                if unreadable() then WailsSessionSecurityPrivate.interlockFail('E6') end
                Citizen.SetTimeout(8000, sweepOnePeer)
            end)
            return
        end
        Citizen.SetTimeout(8000, sweepOnePeer)
    end
    Citizen.SetTimeout(8000, sweepOnePeer)
end

local function ingress() return exports[resourceName] end
local internalCapabilityOk, internalEventCapability = trustedPcall(function()
    WailsSessionSecurityPrivate.resourceBootId = ingress():wailsResourceBootId()
    return ingress():wailsInternalCapability()
end)
do
    local function randomSeed()
        local ok, first, second = trustedPcall(function()
            return ingress():wailsRoutingSecret(), ingress():wailsRoutingSecret()
        end)
        if ok and type(first) == 'string' and type(second) == 'string' and #first == 32 and #second == 32
            and (first .. second):match('^[0-9a-f]+$') ~= nil
        then
            return first .. second
        end
        return nil
    end
    local decoyRequested = false
    trustedPcall(function() decoyRequested = GetConvarInt('wails_decoy_seed', 0) == 1 end)
    local realSeed, decoySeed = nil, nil
    if decoyRequested then
        realSeed, decoySeed = randomSeed(), randomSeed()
        if realSeed == nil or decoySeed == nil or realSeed == decoySeed then realSeed, decoySeed = nil, nil end
    end
    exports('RoutingSeeds', function()
        local invokingResource = trustedGetInvokingResource()
        local seeds = WailsSessionSecurityPrivate.routingSeeds
        if seeds == nil or not WailsSessionSecurityPrivate.isInstalledIntegrationResource(invokingResource) then
            return false
        end
        return { real = seeds.real, decoy = seeds.decoy }
    end)
    if realSeed ~= nil then
        WailsSessionSecurityPrivate.routingSeeds = { real = realSeed, decoy = decoySeed }
        trustedPcall(function() GlobalState.wailsEventRoutingMode = 'private' end)
        trustedPcall(function() GlobalState.wailsEventSubstitutionSeed = decoySeed end)
    else
        if decoyRequested then
            print('[Wails] wails_decoy_seed is set but no random seed could be created; routing stays public.')
        end
        trustedPcall(function() GlobalState.wailsEventRoutingMode = nil end)
        local seedOk, seed = trustedPcall(function()
            return ingress():wailsResourceBootId()
        end)
        if seedOk and type(seed) == 'string' and #seed == 64 then
            trustedPcall(function() GlobalState.wailsEventSubstitutionSeed = seed end)
        end
    end
end
if not internalCapabilityOk
    or type(internalEventCapability) ~= 'string'
    or #internalEventCapability ~= 64
    or type(WailsSessionSecurityPrivate.resourceBootId) ~= 'string'
    or #WailsSessionSecurityPrivate.resourceBootId ~= 64
    or WailsSessionSecurityPrivate.resourceBootId:match('^[0-9a-f]+$') == nil
    or WailsSessionSecurityPrivate.interlockViolation ~= nil
then
    WailsSessionSecurityPrivate.interlockFail(WailsSessionSecurityPrivate.interlockViolation or 'E1')
    print('[Wails] Wails is stopping: ingress internal capability initialization failed.')
    AddEventHandler('playerConnecting', function(_, _, deferrals)
        deferrals.defer()
        Wait(0)
        deferrals.done('[WailsAC] Server protection is unavailable because its internal capability failed.')
    end)
    do
        local players = GetPlayers()
        for _, playerId in ipairs(players) do
            DropPlayer(
                tonumber(playerId),
                '[WailsAC] Server protection is unavailable because its internal capability failed.'
            )
        end
    end
    return
end

local function isTrustedInternalEvent(capability) LPH_ATTRIBUTES(PRESET(FAST))
    if capability ~= internalEventCapability then return false end
    local ok, invokingResource = trustedPcall(trustedGetInvokingResource)
    return ok and invokingResource == resourceName
end

local function guardInternalEvent(capability, eventName) LPH_ATTRIBUTES(PRESET(FAST))
    if isTrustedInternalEvent(capability) then return true end
    logDev('blocked untrusted internal event: ' .. tostring(eventName))
    return false
end

function Wails.internalEvent(baseName)
    return baseName .. ':' .. internalEventCapability
end

local pendingRequests = {}
local nextRequestId = 0

local function newRequestId()
    nextRequestId = nextRequestId + 1
    return ('r%d'):format(nextRequestId)
end

local function callIngress(exportFn, timeoutMs, ...)
    local requestId = newRequestId()

    local argCount = select('#', ...)
    local args = { ... }
    args[argCount + 1] = requestId

    local p = promise.new()
    pendingRequests[requestId] = p
    exportFn(table.unpack(args, 1, argCount + 1))

    Citizen.SetTimeout(timeoutMs, function()
        if pendingRequests[requestId] then
            pendingRequests[requestId] = nil
            p:resolve({ ok = false, error = 'timeout waiting for ingress.js result' })
        end
    end)

    return Citizen.Await(p)
end

function WailsSessionSecurityPrivate.emitPanelLog(severity, category, message)
    if severity ~= 'info' and severity ~= 'warning' then severity = 'info' end
    if type(category) ~= 'string' or category == '' or type(message) ~= 'string' or message == '' then
        return false
    end
    message = message:gsub('[%c]', ' ')
    if #message > 512 then message = message:sub(1, 512) end
    local encodeOk, payload = pcall(json.encode, {
        { severity = severity, category = category, message = message },
    })
    if not encodeOk or type(payload) ~= 'string' then return false end
    CreateThread(function()
        if not ingress():wailsIsConnected() then return end
        local result = callIngress(function(logsJson, requestId)
            ingress():wailsReportLogs(logsJson, requestId)
        end, 10000, payload)
        if not result.ok then
            logDev('failed to report panel log: ' .. tostring(result.error or 'unknown error'))
        end
    end)
    return true
end

WailsSessionSecurityPrivate.supportGateRules = {
    { 'waiting for the first license server response', 'License server not answering yet; retrying' },
    { 'license server is unavailable', 'License server not answering; retrying' },
    { 'previous session of this server is still closing', 'Previous session still closing on the license server; reconnecting' },
    { 'offline protection grace expired', 'License server unreachable for too long; protection paused until it reconnects' },
    { 'offline ban', 'Offline ban records need operator attention; see the FXServer console' },
    { 'ban list refresh', 'Ban list refresh failed; retrying' },
    { 'policy revision gap', 'Policy is being resynchronized with the license server' },
    { 'shared installer changes require a full FXServer restart', 'Shared integration change pending; a full FXServer restart is required' },
    { 'shared installer', 'Shared integration is not ready; check the FXServer console' },
    { 'required server.cfg permissions are missing', 'server.cfg is missing required Wails permissions' },
    { 'signed resource update is required', 'Signed resource update required; auto-update is disabled' },
    { 'verified resource update is pending restart', 'Verified resource update pending; restart the server' },
    { 'update-only session returned no signed update', 'Resource update required; no signed update available yet' },
}
WailsSessionSecurityPrivate.supportRefusalCodes = {
    no_license_for_ip = true,
    license_banned = true,
    license_expired = true,
    rate_limited = true,
    session_rejected = true,
    protocol_upgrade_required = true,
    policy_schema_upgrade_required = true,
    auth_protocol_malformed = true,
}
function WailsSessionSecurityPrivate.supportGateText(reason)
    reason = tostring(reason or '')
    local refusalCode = reason:match('license server refused the connection %((.-)%)')
    if refusalCode and WailsSessionSecurityPrivate.supportRefusalCodes[refusalCode] then
        return 'License server refused the connection: ' .. refusalCode
    end
    for _, rule in ipairs(WailsSessionSecurityPrivate.supportGateRules) do
        if reason:find(rule[1], 1, true) then return rule[2] end
    end
    return 'Protection is paused; details are only available with DevMode enabled'
end

WailsSessionSecurityPrivate.supportBootstrapStages = {
    { 'isolated', 'connected' },
    { 'spawn_observed', 'spawned' },
    { 'transport_ready', 'secure channel up' },
    { 'first_heartbeat', 'first heartbeat' },
    { 'first_live_state', 'first status update' },
    { 'live_state_established', 'status updates flowing' },
    { 'ready_confirmed', 'ready confirmed' },
}
function WailsSessionSecurityPrivate.supportStageSummary(state)
    local reached = {}
    local seen = type(state) == 'table' and state.bootstrapStageLogs or nil
    if type(seen) == 'table' then
        for _, stage in ipairs(WailsSessionSecurityPrivate.supportBootstrapStages) do
            if seen[stage[1]] then reached[#reached + 1] = stage[2] end
        end
    end
    if #reached == 0 then return 'none' end
    return table.concat(reached, ', ')
end

WailsSessionSecurityPrivate.supportNoticeWindowMs = 300000
WailsSessionSecurityPrivate.supportNoticeLastAt = {}
WailsSessionSecurityPrivate.supportNoticeSuppressed = {}
function WailsSessionSecurityPrivate.emitSupportNotice(category, message)
    local now = GetGameTimer()
    local last = WailsSessionSecurityPrivate.supportNoticeLastAt[category]
    if last and WailsSessionSecurityPrivate.timerElapsed(now, last) < WailsSessionSecurityPrivate.supportNoticeWindowMs then
        WailsSessionSecurityPrivate.supportNoticeSuppressed[category] =
            (WailsSessionSecurityPrivate.supportNoticeSuppressed[category] or 0) + 1
        return false
    end
    WailsSessionSecurityPrivate.supportNoticeLastAt[category] = now
    local suppressed = WailsSessionSecurityPrivate.supportNoticeSuppressed[category]
    WailsSessionSecurityPrivate.supportNoticeSuppressed[category] = nil
    if suppressed and suppressed > 0 then
        message = ('%s (+%d more since the last notice)'):format(message, suppressed)
    end
    return WailsSessionSecurityPrivate.emitPanelLog('warning', category, message)
end

-- BEGIN setup guidance
WailsSessionSecurityPrivate.setupState = { blocker = nil }
WailsSessionSecurityPrivate.setupRemindDelaysMs = { 60000, 300000, 300000, 300000 }
WailsSessionSecurityPrivate.setupRemindLaterMs = 1800000
WailsSessionSecurityPrivate.setupRefusalCodes = {
    no_license_for_ip = 'no_license_for_ip',
    license_expired = 'license_expired',
    license_banned = 'license_banned',
    protocol_upgrade_required = 'resource_outdated',
    policy_schema_upgrade_required = 'resource_outdated',
    auth_protocol_malformed = 'resource_outdated',
}
WailsSessionSecurityPrivate.setupSessionCodes = {
    no_license_for_ip = true,
    license_expired = true,
    license_banned = true,
    resource_outdated = true,
    license_server_unreachable = true,
}
WailsSessionSecurityPrivate.setupFullRestartLine =
    'Restart the whole server (stop and start FXServer, or "Restart Server" in txAdmin). Restarting only the resource is not enough.'

function WailsSessionSecurityPrivate.setupFolderLabel(name)
    local label = tostring(name or ''):gsub('[%c"]', '?')
    if #label > 64 then label = label:sub(1, 64) end
    return label
end

function WailsSessionSecurityPrivate.setupLines(code, detail)
    local P = WailsSessionSecurityPrivate
    if code == 'folder_name' then
        return {
            ('This folder is named "%s". Wails only runs from a folder named exactly "Wails" (capital W).'):format(
                P.setupFolderLabel(detail)
            ),
            '  1. Stop the server.',
            '  2. Rename the folder to Wails, so that resources/Wails/fxmanifest.lua exists.',
            '  3. Keep "ensure Wails" in server.cfg and start the server again.',
        }
    elseif code == 'permissions' then
        local lines = { 'server.cfg is missing lines that Wails needs. Put them above "ensure Wails":' }
        for line in tostring(detail or ''):gmatch('[^\n]+') do
            if #lines < 4 then lines[#lines + 1] = '  ' .. line end
        end
        lines[#lines + 1] = 'Then: ' .. P.setupFullRestartLine
        return lines
    elseif code == 'restart_required' then
        return {
            'server.cfg is complete, but the new lines are not active yet.',
            P.setupFullRestartLine,
        }
    elseif code == 'no_license_for_ip' then
        return {
            'This server is not linked to a Wails license yet.',
            '  1. Open https://wailsac.eu and sign in.',
            '  2. Open your server and go to Server Details.',
            ('  3. Enter this as Server IP, without a port: %s'):format(tostring(detail or 'unknown')),
            'Wails connects by itself a few seconds after you save. No restart needed.',
        }
    elseif code == 'license_expired' then
        return {
            'The Wails license of this server has expired. Players cannot join until it is active again.',
            'Check the license at https://wailsac.eu or open a ticket on the Wails Discord.',
            'Wails connects by itself once the license is active. No restart needed.',
        }
    elseif code == 'license_banned' then
        return {
            'The Wails license of this server is suspended. Players cannot join.',
            'Only Wails support can lift a suspension: open a ticket on the Wails Discord.',
        }
    elseif code == 'resource_outdated' then
        return {
            'This copy of Wails is too old for the license server.',
            'Wails tries to update itself. If this message keeps coming back, download the latest version',
            'at https://wailsac.eu/dashboard/download and replace the Wails folder with it.',
        }
    elseif code == 'license_server_unreachable' then
        return {
            'Wails cannot reach its license server from this machine.',
            'Check that this server may open outgoing HTTPS connections (firewall or hoster).',
            'Wails keeps retrying by itself. No restart needed.',
        }
    end
    return {}
end

function WailsSessionSecurityPrivate.setupNote(code, detail, announce)
    local P = WailsSessionSecurityPrivate
    if type(code) ~= 'string' then return false end
    detail = detail ~= nil and tostring(detail) or nil
    local current = P.setupState.blocker
    if current and current.code == code and current.detail == detail then return false end
    P.setupState.blocker = { code = code, detail = detail, since = GetGameTimer(), reminders = 0 }
    if announce == true then
        for _, line in ipairs(P.setupLines(code, detail)) do logWarn(line) end
    end
    return true
end

function WailsSessionSecurityPrivate.setupClear(code)
    local P = WailsSessionSecurityPrivate
    local blocker = P.setupState.blocker
    if not blocker then return false end
    if code == nil then
        if not P.setupSessionCodes[blocker.code] then return false end
    elseif blocker.code ~= code then
        return false
    end
    P.setupState.blocker = nil
    return true
end

function WailsSessionSecurityPrivate.setupRefusal(failure)
    local P = WailsSessionSecurityPrivate
    if type(failure) ~= 'table' then return false end
    local code = P.setupRefusalCodes[tostring(failure.errorCode or '')]
    if not code then return false end
    local detail = nil
    if code == 'no_license_for_ip' then
        detail = tostring(failure.callerIp or '')
        if #detail < 2 or #detail > 45 or detail:find('[^%x:%.]') then detail = 'unknown' end
    end
    P.setupNote(code, detail, true)
    return true
end

function WailsSessionSecurityPrivate.setupRemind(now)
    local P = WailsSessionSecurityPrivate
    local blocker = P.setupState.blocker
    if not blocker then return false end
    local delay = P.setupRemindDelaysMs[blocker.reminders + 1] or P.setupRemindLaterMs
    if P.timerElapsed(now, blocker.remindedAt or blocker.since) < delay then return false end
    blocker.remindedAt = now
    blocker.reminders = blocker.reminders + 1
    logWarn('Reminder: Wails is not protecting this server yet. Type "wails status" for a checklist.')
    for _, line in ipairs(P.setupLines(blocker.code, blocker.detail)) do logWarn(line) end
    return true
end

function WailsSessionSecurityPrivate.setupJoinHint()
    if WailsSessionSecurityPrivate.setupState.blocker == nil then return '' end
    return '\nServer owner: type "wails status" in the server console.'
end

function WailsSessionSecurityPrivate.setupReport(facts)
    local P = WailsSessionSecurityPrivate
    facts = type(facts) == 'table' and facts or {}
    local lines = { ('Wails Anticheat v%s - status'):format(tostring(facts.version or '?')) }
    local steps = nil
    local function add(mark, text) lines[#lines + 1] = ('[%s] %s'):format(mark, text) end
    local blocker = type(facts.blocker) == 'table' and facts.blocker or nil
    local blockerCode = blocker and blocker.code or nil
    local folderOk = facts.resourceName == 'Wails'

    if folderOk then
        add('OK', 'Folder name is Wails')
    else
        add('!!', ('Folder is named "%s", it has to be "Wails"'):format(P.setupFolderLabel(facts.resourceName)))
        steps = P.setupLines('folder_name', facts.resourceName)
    end

    if facts.permissionsReady == true then
        add('OK', 'server.cfg lines are in place')
    elseif blockerCode == 'permissions' then
        add('!!', 'server.cfg is missing lines that Wails needs')
        steps = steps or P.setupLines(blockerCode, blocker.detail)
    elseif blockerCode == 'restart_required' then
        add('!!', 'server.cfg is complete, but the server was not restarted fully yet')
        steps = steps or P.setupLines(blockerCode, blocker.detail)
    else
        add('..', 'server.cfg lines: not checked yet')
    end

    local connected = facts.connected == true
    if connected and facts.sessionMode == 'update_only' then
        add('!!', 'Connected, but this copy of Wails is outdated and only receives its update')
    elseif connected then
        add('OK', 'Connected to the license server')
    elseif blockerCode == 'no_license_for_ip' then
        add('!!', ('Not linked to a license yet (this server\'s IP: %s)'):format(tostring(blocker.detail or 'unknown')))
    elseif blockerCode == 'license_expired' then
        add('!!', 'The license of this server has expired')
    elseif blockerCode == 'license_banned' then
        add('!!', 'The license of this server is suspended')
    elseif blockerCode == 'resource_outdated' then
        add('!!', 'This copy of Wails is too old for the license server')
    elseif blockerCode == 'license_server_unreachable' then
        add('!!', 'The license server cannot be reached from this machine')
    elseif not folderOk or facts.permissionsReady ~= true then
        add('..', 'License server: waits for the points above')
    else
        add('..', 'License server: connecting')
    end
    if not connected and blockerCode and P.setupSessionCodes[blockerCode] then
        steps = steps or P.setupLines(blockerCode, blocker.detail)
    end

    local restartPending = false
    if connected then
        add(facts.banListLoaded == true and 'OK' or '..',
            facts.banListLoaded == true and 'Ban list is loaded' or 'Ban list is loading')
        local installerState = facts.installerState
        if installerState == 'strict_ready' or installerState == 'compatibility_ready' then
            add('OK', 'Script integration is ready')
        elseif installerState == 'restart_pending' then
            restartPending = true
            add('!!', 'Script integration changed files; the server needs one full restart')
        else
            add('..', 'Script integration is being prepared')
        end
        if facts.updatePending == true then
            restartPending = true
            add('!!', 'An update was installed; the server needs one full restart')
        end
        if facts.sessionMode == 'full' and type(facts.enabledDetections) == 'number' then
            if facts.enabledDetections < 1 then
                add('!!', 'No detection is switched on. Open Configuration in the dashboard.')
            else
                add('OK', ('%d detection(s) switched on in the dashboard'):format(facts.enabledDetections))
            end
        end
    end

    if facts.gateOpen == true then
        lines[#lines + 1] = ('Protection is ACTIVE. %d player(s) online.'):format(tonumber(facts.players) or 0)
        if facts.offline == true then
            lines[#lines + 1] = 'The connection to the license server is interrupted right now; Wails is reconnecting.'
        end
        return lines, true
    end

    lines[#lines + 1] = 'Protection is NOT active. Players cannot join until this is fixed.'
    if not steps then
        if restartPending then
            steps = { P.setupFullRestartLine }
        else
            if type(facts.gateText) == 'string' and facts.gateText ~= '' then
                lines[#lines + 1] = 'Reason: ' .. facts.gateText
            end
            steps = {
                'Wait a minute and type "wails status" again.',
                'If nothing changes, open a ticket on the Wails Discord and paste this output.',
            }
        end
    end
    lines[#lines + 1] = 'What to do:'
    for _, line in ipairs(steps) do lines[#lines + 1] = line end
    return lines, false
end
-- END setup guidance

AddEventHandler(Wails.internalEvent('wails:internal:result'), function(capability, requestId, resultJson)
    if not isTrustedInternalEvent(capability) then
        logDev('blocked untrusted wails:internal:result event')
        return
    end
    local p = pendingRequests[requestId]
    if not p then return end
    pendingRequests[requestId] = nil
    local ok, decoded = pcall(json.decode, resultJson)
    p:resolve(ok and decoded or { ok = false, error = 'bad result JSON: ' .. tostring(resultJson) })
end)

AddEventHandler(Wails.internalEvent('wails:internal:fatal'), function(capability, reason)
    if not isTrustedInternalEvent(capability) then return end
    local lock = WailsSessionSecurityPrivate.lockProtectionGate
    if type(lock) == 'function' then
        lock(tostring(reason or 'ingress runtime fault'), true)
    end
end)

local function flushPlayerDevLogBuffer(playerLicense)
    local buffer = DEVLOG_STATE.playerBuffers[playerLicense]
    if not buffer or #buffer.entries == 0 or DEVLOG_STATE.playerFlushInFlight[playerLicense] or not ingress():wailsIsConnected() then return end
    DEVLOG_STATE.playerFlushInFlight[playerLicense] = true

    CreateThread(function()
        local batchCount = #buffer.entries
        local batch = {}
        for index = 1, batchCount do batch[index] = buffer.entries[index] end
        local encodeOk, batchJson = pcall(json.encode, batch)
        if encodeOk then
            local result = callIngress(
                function(payload, scope, license, playerName, requestId)
                    ingress():wailsReportDevLogs(payload, scope, license, playerName, requestId)
                end,
                12000,
                batchJson,
                'PLAYER',
                buffer.playerLicense,
                buffer.playerName
            )
            if result.ok then
                local entryCount = #buffer.entries
                local removeCount = math.min(batchCount, entryCount)
                local remaining = entryCount - removeCount
                for index = 1, remaining do
                    buffer.entries[index] = buffer.entries[index + removeCount]
                end
                for index = remaining + 1, entryCount do buffer.entries[index] = nil end
                if #buffer.entries == 0 then
                    DEVLOG_STATE.playerBuffers[playerLicense] = nil
                    DEVLOG_STATE.playerBufferCount = DEVLOG_STATE.playerBufferCount - 1
                end
            end
        end
        DEVLOG_STATE.playerFlushInFlight[playerLicense] = nil
    end)
end

local function flushPlayerDevLogForSource(src)
    if DEVLOG_STATE.playerBufferCount == 0 then return end
    local playerLicense = DEVLOG_STATE.playerLicenseBySource[tonumber(src)] or GetPlayerIdentifierByType(src, 'license')
    if type(playerLicense) == 'string' then flushPlayerDevLogBuffer(playerLicense) end
end

local DEVLOG_FLUSH_INTERVAL_MS = 30000
CreateThread(function()
    while true do
        Wait(DEVLOG_FLUSH_INTERVAL_MS)
        if #DEVLOG_STATE.serverBuffer > 0 and ingress():wailsIsConnected() then
            local batch = {}
            for index, entry in ipairs(DEVLOG_STATE.serverBuffer) do batch[index] = entry end
            local encodeOk, batchJson = pcall(json.encode, batch)
            if encodeOk then
                local result = callIngress(
                    function(payload, requestId)
                        ingress():wailsReportDevLogs(payload, 'SERVER', nil, nil, requestId)
                    end,
                    12000,
                    batchJson
                )
                if result.ok then
                    local batchCount = #batch
                    local entryCount = #DEVLOG_STATE.serverBuffer
                    local removeCount = math.min(batchCount, entryCount)
                    local remaining = entryCount - removeCount
                    for index = 1, remaining do
                        DEVLOG_STATE.serverBuffer[index] = DEVLOG_STATE.serverBuffer[index + removeCount]
                    end
                    for index = remaining + 1, entryCount do DEVLOG_STATE.serverBuffer[index] = nil end
                end
            else
                logDev('failed to encode devlog batch for flush')
            end
        end
    end
end)

local function lockProtectionGate(reason, hard)
    reason = tostring(reason or 'unknown reason')
    if hard == true and not WailsSessionSecurityPrivate.protectionHardLockReason then
        WailsSessionSecurityPrivate.protectionHardLockReason = reason
    end
    local wasOpen = protectionGateOpen
    protectionGateOpen = false
    WailsSessionSecurityPrivate.protectionGateReason = reason
    if wasOpen or not protectionLockdownAnnounced then
        protectionLockdownAnnounced = true
        pushDevLog('warn', 'Protection gate closed: ' .. reason)
        WailsSessionSecurityPrivate.emitSupportNotice(
            'Protection gate',
            'Protection paused: ' .. WailsSessionSecurityPrivate.supportGateText(reason)
        )
    end

    for _, playerId in ipairs(GetPlayers()) do
        local src = tonumber(playerId)
        if src then
            local state = transportWatch[src]
            if state then state.banning = true end
            DropPlayer(src, '[WailsAC] Server protection is temporarily unavailable. Please try again shortly.')
        end
    end
end
WailsSessionSecurityPrivate.lockProtectionGate = lockProtectionGate

WailsSessionSecurityPrivate.enforceNpcPopulationRequirement = function(policy)
    if type(policy) ~= 'table' or policy.DisableNPCPopulation ~= true then return true end

    local populationState = string.lower(tostring(GetConvar('onesync_population', 'true')))
    if populationState == 'false' then return true end

    local reason = 'DisableNPCPopulation requires onesync_population false'
    lockProtectionGate(reason, true)
    logWarn('Wails is stopping because DisableNPCPopulation is enabled but OneSync Population is still active.')
    logWarn('Add this line before "ensure Wails" in server.cfg, then restart FXServer:')
    logWarn('  set onesync_population false')
    local stopped = trustedPcall(StopResource, resourceName)
    if not stopped then
        logWarn('Wails could not stop itself automatically; protection remains hard-locked.')
    end
    return false
end

local OFFLINE_STATE = {
    graceMs = 120000,
    briefInterruptionThresholdMs = 1000,
    banQueueMax = 200,
    active = false,
    deadline = 0,
    deadlineEnforced = false,
    announced = false,
    interruptionActive = false,
    interruptionStartedAt = 0,
    interruptionReason = nil,
    pendingBans = {},
    reconcileIdentifiers = {},
    spoolPath = 'stuff/server/.offline-ban-spool.json',
    spoolPaths = {
        'stuff/server/.offline-ban-spool.a.json',
        'stuff/server/.offline-ban-spool.b.json',
    },
    spoolGeneration = 0,
    spoolActiveSlot = nil,
    removedRecords = setmetatable({}, { __mode = 'k' }),
    recordOwners = setmetatable({}, { __mode = 'k' }),
    faultPath = 'stuff/server/.offline-ban-spool.fault',
    spoolHealthy = true,
    queueOverflowed = false,
    overflowRecord = nil,
    faultLatched = false,
    faultReason = nil,
    faultRecord = nil,
    announcedUploadQueueSize = nil,
    announcedReconciliationFailure = false,
}

OFFLINE_STATE.validBanId = function(value)
    return type(value) == 'string'
        and #value == 36
        and value:sub(9, 9) == '-'
        and value:sub(14, 14) == '-'
        and value:sub(19, 19) == '-'
        and value:sub(24, 24) == '-'
        and value:match('^[0-9a-fA-F%-]+$') ~= nil
end

OFFLINE_STATE.ensureBanId = function(record)
    if type(record) ~= 'table' then return false, false end
    if OFFLINE_STATE.validBanId(record.banId) then return true, false end
    if record.banId ~= nil then return false, false end
    local idOk, banId = pcall(function()
        return ingress():wailsCreateBanId()
    end)
    if not idOk or not OFFLINE_STATE.validBanId(banId) then return false, false end
    record.banId = banId
    return true, true
end

OFFLINE_STATE.isDenseArray = function(value, maxLength)
    if type(value) ~= 'table' then return false end
    local expectedLength = #value
    if expectedLength > maxLength then return false end
    local seen = 0
    for index in pairs(value) do
        if type(index) ~= 'number'
            or index ~= math.floor(index)
            or index < 1
            or index > expectedLength
        then
            return false
        end
        seen = seen + 1
    end
    return seen == expectedLength
end

OFFLINE_STATE.validSpoolRecord = function(record)
    if type(record) ~= 'table'
        or (record.banId ~= nil and not OFFLINE_STATE.validBanId(record.banId))
        or type(record.playerLicense) ~= 'string'
        or #record.playerLicense < 1
        or #record.playerLicense > 512
        or type(record.playerName) ~= 'string'
        or #record.playerName < 1
        or #record.playerName > 256
        or type(record.reason) ~= 'string'
        or #record.reason < 1
        or #record.reason > 4096
        or type(record.detectionType) ~= 'string'
        or #record.detectionType < 1
        or #record.detectionType > 64
        or not OFFLINE_STATE.isDenseArray(record.identifiers, 64)
        or not OFFLINE_STATE.isDenseArray(record.banIdentifiers, 64)
        or (record.ruleVersion ~= nil
            and (type(record.ruleVersion) ~= 'string' or #record.ruleVersion > 64))
        or (record.evidenceUrl ~= nil
            and (type(record.evidenceUrl) ~= 'string'
                or #record.evidenceUrl < 1
                or #record.evidenceUrl > 2048
                or record.evidenceUrl:match('^https?://[^%s]+$') == nil))
        or (record.evidenceHash ~= nil
            and (type(record.evidenceHash) ~= 'string'
                or #record.evidenceHash ~= 64
                or record.evidenceHash:match('^[a-fA-F0-9]+$') == nil))
        or (record.evidenceCaptureId ~= nil
            and (type(record.evidenceCaptureId) ~= 'string'
                or #record.evidenceCaptureId < 5
                or #record.evidenceCaptureId > 96
                or record.evidenceCaptureId:match('^%d+%-%d+%-%d+$') == nil))
        or (record.operationPriority ~= nil
            and (type(record.operationPriority) ~= 'number'
                or record.operationPriority ~= math.floor(record.operationPriority)
                or record.operationPriority < 1
                or record.operationPriority > 3))
        or (record.expiresAtUnix ~= nil
            and (type(record.expiresAtUnix) ~= 'number'
                or record.expiresAtUnix ~= math.floor(record.expiresAtUnix)
                or record.expiresAtUnix < 0
                or record.expiresAtUnix > 10000000000000))
    then
        return false
    end
    for _, identifiers in ipairs({ record.identifiers, record.banIdentifiers }) do
        for _, identifier in ipairs(identifiers) do
            if type(identifier) ~= 'table'
                or type(identifier.type) ~= 'string'
                or type(identifier.value) ~= 'string'
                or #identifier.type < 1
                or #identifier.type > 32
                or #identifier.value < 1
                or #identifier.value > 512
            then
                return false
            end
        end
    end
    return true
end

OFFLINE_STATE.spoolChecksum = function(payload)
    if type(payload) ~= 'string' then return nil end
    local a, b = 1, 0
    for index = 1, #payload do
        a = (a + string.byte(payload, index)) % 65521
        b = (b + a) % 65521
    end
    return ('%08x:%08x'):format(#payload, (b * 65536) + a)
end

OFFLINE_STATE.validStoredSpoolState = function(stored)
    if type(stored) ~= 'table'
        or stored.version ~= 1
        or not OFFLINE_STATE.isDenseArray(
            stored.pendingBans,
            OFFLINE_STATE.banQueueMax
        )
        or (stored.overflowed ~= nil and type(stored.overflowed) ~= 'boolean')
        or (stored.overflowed == true
            and not OFFLINE_STATE.validSpoolRecord(stored.overflowRecord))
        or (stored.overflowed ~= true and stored.overflowRecord ~= nil)
        or (stored.faulted ~= nil and type(stored.faulted) ~= 'boolean')
        or (stored.faulted == true
            and (type(stored.faultReason) ~= 'string'
                or #stored.faultReason < 1
                or #stored.faultReason > 4096))
        or (stored.faulted == true
            and stored.faultRecord ~= nil
            and not OFFLINE_STATE.validSpoolRecord(stored.faultRecord))
        or (stored.faulted ~= true
            and (stored.faultReason ~= nil or stored.faultRecord ~= nil))
    then
        return false
    end
    for _, record in ipairs(stored.pendingBans) do
        if not OFFLINE_STATE.validSpoolRecord(record) then return false end
    end
    return true
end

OFFLINE_STATE.decodeSpoolSnapshot = function(payload)
    if type(payload) ~= 'string' or #payload > (8 * 1024 * 1024) then return nil end
    local envelopeOk, envelope = pcall(json.decode, payload)
    if not envelopeOk
        or type(envelope) ~= 'table'
        or envelope.version ~= 2
        or type(envelope.generation) ~= 'number'
        or envelope.generation ~= math.floor(envelope.generation)
        or envelope.generation < 1
        or envelope.generation > 9007199254740991
        or type(envelope.state) ~= 'string'
        or #envelope.state > (4 * 1024 * 1024)
        or type(envelope.checksum) ~= 'string'
        or envelope.checksum ~= OFFLINE_STATE.spoolChecksum(envelope.state)
    then
        return nil
    end
    local stateOk, stored = pcall(json.decode, envelope.state)
    if not stateOk or not OFFLINE_STATE.validStoredSpoolState(stored) then return nil end
    return stored, envelope.generation, envelope.state
end

OFFLINE_STATE.applyStoredSpoolState = function(stored)
    OFFLINE_STATE.pendingBans = stored.pendingBans
    OFFLINE_STATE.queueOverflowed = stored.overflowed == true
    OFFLINE_STATE.overflowRecord = stored.overflowRecord
    if stored.faulted == true then
        OFFLINE_STATE.faultLatched = true
        OFFLINE_STATE.faultReason = stored.faultReason
        if stored.faultRecord ~= nil then
            OFFLINE_STATE.faultRecord = stored.faultRecord
        end
    end
    if OFFLINE_STATE.overflowRecord then
        OFFLINE_STATE.cacheRecordForReconciliation(OFFLINE_STATE.overflowRecord)
    end
    if OFFLINE_STATE.faultRecord then
        OFFLINE_STATE.cacheRecordForReconciliation(OFFLINE_STATE.faultRecord)
    end
    for _, record in ipairs(OFFLINE_STATE.pendingBans) do
        OFFLINE_STATE.cacheRecordForReconciliation(record)
    end
    if #OFFLINE_STATE.pendingBans > 0
        or OFFLINE_STATE.queueOverflowed
        or OFFLINE_STATE.faultLatched
    then
        OFFLINE_STATE.active = true
        OFFLINE_STATE.deadline = GetGameTimer() + OFFLINE_STATE.graceMs
        OFFLINE_STATE.deadlineEnforced = OFFLINE_STATE.faultLatched
        OFFLINE_STATE.announced = false
    end
end

OFFLINE_STATE.saveFailureText = function(callOk, result)
    if callOk then return 'SaveResourceFile returned false' end
    return (tostring(result):gsub('[%c]', ' '):sub(1, 200))
end

OFFLINE_STATE.latchRecordLossFault = function(reason, record)
    reason = tostring(reason or 'offline ban record loss risk'):gsub('[\r\n]', ' ')
    if not OFFLINE_STATE.faultLatched then
        OFFLINE_STATE.faultLatched = true
        OFFLINE_STATE.faultReason = reason
    end
    if record ~= nil and OFFLINE_STATE.faultRecord == nil then
        OFFLINE_STATE.faultRecord = record
        OFFLINE_STATE.cacheRecordForReconciliation(record)
    end
    logWarn('Ban records could not be saved: ' .. reason
        .. '. Protection is locked and every player is disconnected.'
        .. ' Check free disk space and write permissions on the Wails folder.')
    lockProtectionGate('offline ban persistence requires operator reconciliation', true)
    local markerOk, marker = pcall(json.encode, {
        version = 1,
        reason = OFFLINE_STATE.faultReason or reason,
        record = OFFLINE_STATE.faultRecord,
    })
    if not markerOk or type(marker) ~= 'string' then
        OFFLINE_STATE.spoolHealthy = false
        logWarn('The ban fault marker could not be encoded.')
        return false
    end
    local writeOk, saved = pcall(
        trustedSaveResourceFile,
        resourceName,
        OFFLINE_STATE.faultPath,
        marker,
        -1
    )
    if not writeOk or saved == false then
        OFFLINE_STATE.spoolHealthy = false
        logWarn(('Saving %s failed (%s).'):format(
            OFFLINE_STATE.faultPath,
            OFFLINE_STATE.saveFailureText(writeOk, saved)
        ))
        return false
    end
    local readOk, markerReadback = pcall(
        trustedLoadResourceFile,
        resourceName,
        OFFLINE_STATE.faultPath
    )
    if not readOk or markerReadback ~= marker then
        OFFLINE_STATE.spoolHealthy = false
        logWarn(('Readback of %s did not match what was written.'):format(OFFLINE_STATE.faultPath))
        return false
    end
    logWarn(('The ban fault marker was written to %s and is read again on every start.')
        :format(OFFLINE_STATE.faultPath))
    return true
end

OFFLINE_STATE.persistSpool = function(atRiskRecord)
    local encodeOk, statePayload = pcall(json.encode, {
        version = 1,
        overflowed = OFFLINE_STATE.queueOverflowed,
        overflowRecord = OFFLINE_STATE.overflowRecord,
        faulted = OFFLINE_STATE.faultLatched,
        faultReason = OFFLINE_STATE.faultReason,
        faultRecord = OFFLINE_STATE.faultRecord,
        pendingBans = OFFLINE_STATE.pendingBans,
    })
    if not encodeOk
        or type(statePayload) ~= 'string'
        or #statePayload > (4 * 1024 * 1024)
        or not OFFLINE_STATE.validStoredSpoolState((function()
            local ok, decoded = pcall(json.decode, statePayload)
            return ok and decoded or nil
        end)())
    then
        OFFLINE_STATE.spoolHealthy = false
        OFFLINE_STATE.latchRecordLossFault(
            'offline ban spool could not be encoded',
            atRiskRecord
        )
        return false
    end

    local generation = OFFLINE_STATE.spoolGeneration + 1
    if generation > 9007199254740991 then
        OFFLINE_STATE.spoolHealthy = false
        OFFLINE_STATE.latchRecordLossFault(
            'offline ban spool generation exhausted',
            atRiskRecord
        )
        return false
    end
    local targetSlot = OFFLINE_STATE.spoolActiveSlot == 1 and 2 or 1
    local snapshotOk, snapshotPayload = pcall(json.encode, {
        version = 2,
        generation = generation,
        checksum = OFFLINE_STATE.spoolChecksum(statePayload),
        state = statePayload,
    })
    if not snapshotOk
        or type(snapshotPayload) ~= 'string'
        or #snapshotPayload > (8 * 1024 * 1024)
    then
        OFFLINE_STATE.spoolHealthy = false
        OFFLINE_STATE.latchRecordLossFault(
            'offline ban snapshot could not be encoded',
            atRiskRecord
        )
        return false
    end

    local saveOk, saved = pcall(
        trustedSaveResourceFile,
        resourceName,
        OFFLINE_STATE.spoolPaths[targetSlot],
        snapshotPayload,
        -1
    )
    if not saveOk or saved == false then
        OFFLINE_STATE.spoolHealthy = false
        logWarn(('Saving %s failed (%s).'):format(
            OFFLINE_STATE.spoolPaths[targetSlot],
            OFFLINE_STATE.saveFailureText(saveOk, saved)
        ))
        OFFLINE_STATE.latchRecordLossFault(
            'offline ban spool could not be persisted',
            atRiskRecord
        )
        return false
    end

    local readOk, verifiedPayload = pcall(
        trustedLoadResourceFile,
        resourceName,
        OFFLINE_STATE.spoolPaths[targetSlot]
    )
    local verifiedGeneration, verifiedState = nil, nil
    if readOk then
        local verifiedStored
        verifiedStored, verifiedGeneration, verifiedState =
            OFFLINE_STATE.decodeSpoolSnapshot(verifiedPayload)
        if not verifiedStored then verifiedGeneration, verifiedState = nil, nil end
    end
    if not readOk
        or verifiedPayload ~= snapshotPayload
        or verifiedGeneration ~= generation
        or verifiedState ~= statePayload
    then
        OFFLINE_STATE.spoolHealthy = false
        logWarn(('Readback of %s did not match what was written.'):format(OFFLINE_STATE.spoolPaths[targetSlot]))
        OFFLINE_STATE.latchRecordLossFault(
            'offline ban snapshot failed byte-exact readback verification',
            atRiskRecord
        )
        return false
    end

    OFFLINE_STATE.spoolActiveSlot = targetSlot
    OFFLINE_STATE.spoolGeneration = generation
    OFFLINE_STATE.spoolHealthy = true
    return true
end

OFFLINE_STATE.loadSpool = function()
    local legacyMigrationNeeded = false
    local markerReadOk, faultMarker = pcall(
        trustedLoadResourceFile,
        resourceName,
        OFFLINE_STATE.faultPath
    )
    if not markerReadOk then
        OFFLINE_STATE.spoolHealthy = false
        return false
    end
    if faultMarker == '' then
        OFFLINE_STATE.faultLatched = true
        OFFLINE_STATE.faultReason = 'offline ban fault marker is empty or truncated'
        OFFLINE_STATE.spoolHealthy = false
        return false
    end
    if faultMarker ~= nil then
        if type(faultMarker) ~= 'string' or #faultMarker > (1024 * 1024) then
            OFFLINE_STATE.spoolHealthy = false
            return false
        end
        OFFLINE_STATE.faultLatched = true
        local markerDecodeOk, markerData = pcall(json.decode, faultMarker)
        if markerDecodeOk
            and type(markerData) == 'table'
            and markerData.version == 1
            and type(markerData.reason) == 'string'
            and #markerData.reason >= 1
            and #markerData.reason <= 512
            and (markerData.record == nil
                or OFFLINE_STATE.validSpoolRecord(markerData.record))
        then
            OFFLINE_STATE.faultReason = markerData.reason
            OFFLINE_STATE.faultRecord = markerData.record
        else
            OFFLINE_STATE.faultReason = faultMarker:sub(1, 512)
        end
    end

    local candidates = {}
    local anySlotPresent = false
    for slot, path in ipairs(OFFLINE_STATE.spoolPaths) do
        local readOk, payload = pcall(trustedLoadResourceFile, resourceName, path)
        if not readOk then
            OFFLINE_STATE.spoolHealthy = false
            return false
        end
        if payload ~= nil and payload ~= '' then
            anySlotPresent = true
            local stored, generation, statePayload =
                OFFLINE_STATE.decodeSpoolSnapshot(payload)
            if stored then
                candidates[#candidates + 1] = {
                    slot = slot,
                    stored = stored,
                    generation = generation,
                    statePayload = statePayload,
                }
            end
        end
    end

    local selected = nil
    for _, candidate in ipairs(candidates) do
        if not selected or candidate.generation > selected.generation then
            selected = candidate
        elseif candidate.generation == selected.generation
            and candidate.statePayload ~= selected.statePayload
        then
            OFFLINE_STATE.spoolHealthy = false
            return false
        end
    end

    if selected then
        OFFLINE_STATE.spoolActiveSlot = selected.slot
        OFFLINE_STATE.spoolGeneration = selected.generation
        OFFLINE_STATE.applyStoredSpoolState(selected.stored)
    elseif anySlotPresent then
        OFFLINE_STATE.spoolHealthy = false
        return false
    else
        local legacyReadOk, legacyPayload = pcall(
            trustedLoadResourceFile,
            resourceName,
            OFFLINE_STATE.spoolPath
        )
        if not legacyReadOk then
            OFFLINE_STATE.spoolHealthy = false
            return false
        end
        if legacyPayload ~= nil and legacyPayload ~= '' then
            if type(legacyPayload) ~= 'string' or #legacyPayload > (4 * 1024 * 1024) then
                OFFLINE_STATE.spoolHealthy = false
                return false
            end
            local legacyDecodeOk, legacyStored = pcall(json.decode, legacyPayload)
            if not legacyDecodeOk or not OFFLINE_STATE.validStoredSpoolState(legacyStored) then
                OFFLINE_STATE.spoolHealthy = false
                return false
            end
            OFFLINE_STATE.applyStoredSpoolState(legacyStored)
            legacyMigrationNeeded = true
        end
    end

    local banIdsMigrated = false
    local recordsToMigrate = {}
    for _, record in ipairs(OFFLINE_STATE.pendingBans) do
        recordsToMigrate[#recordsToMigrate + 1] = record
    end
    if OFFLINE_STATE.overflowRecord then
        recordsToMigrate[#recordsToMigrate + 1] = OFFLINE_STATE.overflowRecord
    end
    if OFFLINE_STATE.faultRecord then
        recordsToMigrate[#recordsToMigrate + 1] = OFFLINE_STATE.faultRecord
    end
    for _, record in ipairs(recordsToMigrate) do
        local idReady, assigned = OFFLINE_STATE.ensureBanId(record)
        if not idReady then
            OFFLINE_STATE.spoolHealthy = false
            return false
        end
        if assigned then
            banIdsMigrated = true
            OFFLINE_STATE.cacheRecordForReconciliation(record)
        end
    end
    if (banIdsMigrated or legacyMigrationNeeded) and not OFFLINE_STATE.persistSpool() then
        return false
    end

    OFFLINE_STATE.spoolHealthy = true
    if OFFLINE_STATE.faultLatched then
        OFFLINE_STATE.active = true
        OFFLINE_STATE.deadlineEnforced = true
        OFFLINE_STATE.latchRecordLossFault(OFFLINE_STATE.faultReason)
    end
    return true
end

OFFLINE_STATE.PERMANENT_UPLOAD_ERRORS = {
    invalid_body = true,
    ban_id_conflict = true,
}
OFFLINE_STATE.PENDING_OVERLAY_MAX_MS = 21600000

OFFLINE_STATE.cacheRecordForReconciliation = function(record)
    if type(record) ~= 'table' then return end
    local cacheEntry = {
        category = record.detectionType or 'Banned',
        banId = OFFLINE_STATE.validBanId(record.banId) and record.banId or nil,
    }
    local identifiers = type(record.banIdentifiers) == 'table' and record.banIdentifiers or {}
    for _, identifier in ipairs(identifiers) do
        local value = type(identifier) == 'table' and identifier.value or identifier
        if type(value) == 'string' and value ~= '' then
            OFFLINE_STATE.reconcileIdentifiers[value] = {
                cacheEntry = cacheEntry,
                pending = true,
                startedAt = GetGameTimer(),
            }
        end
    end
    if type(record.playerLicense) == 'string'
        and record.playerLicense ~= ''
        and not record.playerLicense:match('^unknown:')
    then
        OFFLINE_STATE.reconcileIdentifiers[record.playerLicense] = {
            cacheEntry = cacheEntry,
            pending = true,
            startedAt = GetGameTimer(),
        }
    end
end

OFFLINE_STATE.markRecordUploaded = function(record)
    if type(record) ~= 'table' then return end
    local expiresAt = GetGameTimer() + 300000
    local function mark(identifier)
        local overlay = type(identifier) == 'string'
            and OFFLINE_STATE.reconcileIdentifiers[identifier]
            or nil
        if overlay then
            overlay.pending = false
            overlay.expiresAt = expiresAt
        end
    end
    for _, identifier in ipairs(
        type(record.banIdentifiers) == 'table' and record.banIdentifiers or {}
    ) do
        mark(type(identifier) == 'table' and identifier.value or identifier)
    end
    if type(record.playerLicense) == 'string'
        and not record.playerLicense:match('^unknown:')
    then
        mark(record.playerLicense)
    end
end

OFFLINE_STATE.mergeReconciliationOverlay = function(target, authoritativeSnapshot)
    if type(target) ~= 'table' or type(authoritativeSnapshot) ~= 'table' then return false end
    for identifier, overlay in pairs(OFFLINE_STATE.reconcileIdentifiers) do
        if authoritativeSnapshot[identifier] ~= nil then
            OFFLINE_STATE.reconcileIdentifiers[identifier] = nil
        elseif overlay.pending ~= true
            and type(overlay.expiresAt) == 'number'
            and WailsSessionSecurityPrivate.timerReached(GetGameTimer(), overlay.expiresAt)
        then
            OFFLINE_STATE.reconcileIdentifiers[identifier] = nil
        elseif overlay.pending == true
            and type(overlay.startedAt) == 'number'
            and WailsSessionSecurityPrivate.timerElapsed(GetGameTimer(), overlay.startedAt)
                >= OFFLINE_STATE.PENDING_OVERLAY_MAX_MS
        then
            OFFLINE_STATE.reconcileIdentifiers[identifier] = nil
            logWarn(('A queued ban could not be delivered to the panel for %d hours and is no '
                .. 'longer being enforced locally. Check the panel connection and re-ban if '
                .. 'needed.'):format(OFFLINE_STATE.PENDING_OVERLAY_MAX_MS / 3600000))
        else
            target[identifier] = overlay.cacheEntry
        end
    end
    return true
end

OFFLINE_STATE.recordKey = function(record)
    local recordKey = tostring(record.playerLicense or '')
    if recordKey == '' or recordKey:match('^unknown:') then
        local firstIdentifier = type(record.banIdentifiers) == 'table'
            and record.banIdentifiers[1]
            or nil
        recordKey = firstIdentifier
            and tostring(firstIdentifier.value or firstIdentifier)
            or recordKey
    end
    return recordKey
end

OFFLINE_STATE.recordPriority = function(record)
    if type(record) ~= 'table' then return 1 end
    if type(record.operationPriority) == 'number'
        and record.operationPriority == math.floor(record.operationPriority)
        and record.operationPriority >= 1
        and record.operationPriority <= 3
    then
        return record.operationPriority
    end
    return record.detectionType == 'AntiCheatTamper' and 3 or 1
end

OFFLINE_STATE.claimRecord = function(record, owner)
    if type(record) ~= 'table' or owner == nil then return false end
    local current = OFFLINE_STATE.recordOwners[record]
    if current ~= nil and current ~= owner then return false end
    OFFLINE_STATE.recordOwners[record] = owner
    return true
end

OFFLINE_STATE.releaseRecord = function(record, owner)
    if type(record) == 'table' and OFFLINE_STATE.recordOwners[record] == owner then
        OFFLINE_STATE.recordOwners[record] = nil
        return true
    end
    return false
end

local function queueOfflineBan(record)
    local idReady = OFFLINE_STATE.ensureBanId(record)
    if not idReady then
        OFFLINE_STATE.latchRecordLossFault('ban ID allocation failed before durable staging', record)
        return false, nil
    end
    if not OFFLINE_STATE.validSpoolRecord(record) then
        OFFLINE_STATE.latchRecordLossFault('invalid ban record reached durable staging', record)
        return false, nil
    end
    OFFLINE_STATE.cacheRecordForReconciliation(record)
    if not OFFLINE_STATE.active then
        OFFLINE_STATE.active = true
        OFFLINE_STATE.deadline = GetGameTimer() + OFFLINE_STATE.graceMs
        OFFLINE_STATE.deadlineEnforced = false
        OFFLINE_STATE.announced = false
        OFFLINE_STATE.localBanOnly = true
    end
    if OFFLINE_STATE.faultLatched then
        lockProtectionGate('offline ban persistence requires operator reconciliation', true)
        return false, nil
    end
    local recordKey = OFFLINE_STATE.recordKey(record)
    for index, queued in ipairs(OFFLINE_STATE.pendingBans) do
        local queuedKey = OFFLINE_STATE.recordKey(queued)
        if queuedKey == recordKey then
            if OFFLINE_STATE.recordPriority(record) > OFFLINE_STATE.recordPriority(queued) then
                OFFLINE_STATE.pendingBans[index] = record
                if OFFLINE_STATE.persistSpool(record) then return true, record end
                return false, nil
            end
            return true, queued
        end
    end
    if OFFLINE_STATE.queueOverflowed and OFFLINE_STATE.overflowRecord then
        if OFFLINE_STATE.recordKey(OFFLINE_STATE.overflowRecord) == recordKey then
            if OFFLINE_STATE.recordPriority(record)
                > OFFLINE_STATE.recordPriority(OFFLINE_STATE.overflowRecord)
            then
                OFFLINE_STATE.overflowRecord = record
                if OFFLINE_STATE.persistSpool(record) then return true, record end
                return false, nil
            end
            return true, OFFLINE_STATE.overflowRecord
        end

        OFFLINE_STATE.latchRecordLossFault(
            'second distinct record exceeded the durable offline ban queue',
            record
        )
        OFFLINE_STATE.persistSpool()
        return false, nil
    end
    if #OFFLINE_STATE.pendingBans >= OFFLINE_STATE.banQueueMax then
        OFFLINE_STATE.queueOverflowed = true
        OFFLINE_STATE.overflowRecord = record
        if not OFFLINE_STATE.persistSpool(record) then return false, nil end
        lockProtectionGate('offline ban queue capacity exceeded')
        return true, record
    end
    OFFLINE_STATE.pendingBans[#OFFLINE_STATE.pendingBans + 1] = record
    if OFFLINE_STATE.persistSpool(record) then return true, record end
    return false, nil
end

OFFLINE_STATE.validBanAckData = function(result, expectedBanId)
    local data = type(result) == 'table' and result.ok == true and result.data or nil
    local banId = type(data) == 'table' and data.banId or nil
    if type(banId) ~= 'string'
        or #banId < 1
        or #banId > 128
        or not banId:find('%S')
        or banId:find('[%z\r\n]')
    then
        return nil
    end
    if expectedBanId ~= nil and banId ~= expectedBanId then return nil end
    return data
end

OFFLINE_STATE.validEvidenceAckData = function(result)
    local data = type(result) == 'table' and result.ok == true and result.data or nil
    local evidenceUrl = type(data) == 'table' and data.evidenceUrl or nil
    local evidenceHash = type(data) == 'table' and data.evidenceHash or nil
    if type(evidenceUrl) ~= 'string'
        or #evidenceUrl < 1
        or #evidenceUrl > 2048
        or evidenceUrl:match('^https?://[^%s]+$') == nil
        or evidenceUrl:find('[%z\r\n]')
        or type(evidenceHash) ~= 'string'
        or evidenceHash:match('^[a-f0-9]+$') == nil
        or #evidenceHash ~= 64
        or data.screenshotReady ~= true
    then
        return nil
    end
    return data
end

OFFLINE_STATE.encodeIngressBan = function(record)
    return pcall(json.encode, {
        banId = record.banId,
        playerLicense = record.playerLicense,
        playerName = record.playerName,
        identifiers = record.identifiers,
        banIdentifiers = record.banIdentifiers,
        reason = record.reason,
        detectionType = record.detectionType,
        ruleVersion = record.ruleVersion,
        evidenceUrl = record.evidenceUrl,
        evidenceHash = record.evidenceHash,
        expiresAtUnix = record.expiresAtUnix,
    })
end

OFFLINE_STATE.clearEvidenceReference = function(record, captureId, reason)
    if type(record) ~= 'table' or record.evidenceCaptureId ~= captureId then return true end
    record.evidenceCaptureId = nil
    if not OFFLINE_STATE.persistSpool(record) then
        record.evidenceCaptureId = captureId
        return false
    end
    pcall(function()
        ingress():wailsEvidenceAbort(captureId)
        ingress():wailsEvidenceDeleteCached(captureId)
    end)
    logDev(('cached evidence omitted for %s: %s'):format(
        tostring(record.playerName),
        tostring(reason or 'capture unavailable')
    ))
    return true
end

OFFLINE_STATE.resolveCachedEvidence = function(record)
    local captureId = type(record) == 'table' and record.evidenceCaptureId or nil
    if captureId == nil then return true end
    if not ingress():wailsIsConnected() then return false end

    local result = callIngress(function(id, requestId)
        ingress():wailsEvidenceUploadCached(id, requestId)
    end, 38000, captureId)
    local evidence = OFFLINE_STATE.validEvidenceAckData(result)
    if evidence then
        local previousUrl = record.evidenceUrl
        local previousHash = record.evidenceHash
        record.evidenceUrl = evidence.evidenceUrl
        record.evidenceHash = evidence.evidenceHash
        record.evidenceCaptureId = nil
        if not OFFLINE_STATE.persistSpool(record) then
            record.evidenceUrl = previousUrl
            record.evidenceHash = previousHash
            record.evidenceCaptureId = captureId
            return false
        end
        local deleteOk, deleted = pcall(function()
            return ingress():wailsEvidenceDeleteCached(captureId)
        end)
        if not deleteOk or deleted ~= true then
            logDev('failed to retire uploaded local evidence ' .. tostring(captureId))
        end
        logDev(('cached ban evidence uploaded: %s | %s'):format(
            tostring(record.playerName),
            tostring(captureId)
        ))
        return true
    end

    local resultError = type(result) == 'table' and tostring(result.error or '') or ''
    local errorCode = type(result) == 'table' and tostring(result.errorCode or '') or ''
    local permanentLocalFailure = errorCode == 'local_evidence_missing'
        or errorCode == 'local_evidence_corrupt'
        or errorCode == 'local_evidence_invalid'
        or errorCode == 'remote_evidence_conflict'
        or resultError == 'gameplay_proof_disabled'
        or resultError == 'evidence_conflict'
        or resultError == 'evidence_hash_mismatch'
    if permanentLocalFailure then
        return OFFLINE_STATE.clearEvidenceReference(
            record,
            captureId,
            errorCode ~= '' and errorCode or resultError
        )
    end
    logDev(('cached evidence upload deferred for %s: %s'):format(
        tostring(record.playerName),
        resultError ~= '' and resultError or errorCode ~= '' and errorCode or 'temporary error'
    ))
    return false
end

OFFLINE_STATE.removeDurableRecord = function(record)
    if OFFLINE_STATE.removedRecords[record] then return true end

    local pendingBefore = {}
    for index, pending in ipairs(OFFLINE_STATE.pendingBans) do
        pendingBefore[index] = pending
    end
    local overflowedBefore = OFFLINE_STATE.queueOverflowed
    local overflowRecordBefore = OFFLINE_STATE.overflowRecord
    local found = false
    for index, pending in ipairs(OFFLINE_STATE.pendingBans) do
        if pending == record then
            table.remove(OFFLINE_STATE.pendingBans, index)
            found = true
            break
        end
    end
    if not found and OFFLINE_STATE.overflowRecord == record then
        OFFLINE_STATE.overflowRecord = nil
        OFFLINE_STATE.queueOverflowed = false
        found = true
    end
    if not found then
        local recordKey = OFFLINE_STATE.recordKey(record)
        for _, pending in ipairs(OFFLINE_STATE.pendingBans) do
            if OFFLINE_STATE.recordKey(pending) == recordKey then return false, 'superseded' end
        end
        if OFFLINE_STATE.overflowRecord
            and OFFLINE_STATE.recordKey(OFFLINE_STATE.overflowRecord) == recordKey
        then
            return false, 'superseded'
        end
        OFFLINE_STATE.latchRecordLossFault(
            'acknowledged ban was missing from the durable queue',
            record
        )
        return false, 'missing'
    end

    if OFFLINE_STATE.queueOverflowed
        and OFFLINE_STATE.overflowRecord
        and #OFFLINE_STATE.pendingBans < OFFLINE_STATE.banQueueMax
    then
        OFFLINE_STATE.pendingBans[#OFFLINE_STATE.pendingBans + 1] =
            OFFLINE_STATE.overflowRecord
        OFFLINE_STATE.overflowRecord = nil
        OFFLINE_STATE.queueOverflowed = false
    end
    if not OFFLINE_STATE.persistSpool(record) then
        OFFLINE_STATE.pendingBans = pendingBefore
        OFFLINE_STATE.queueOverflowed = overflowedBefore
        OFFLINE_STATE.overflowRecord = overflowRecordBefore
        OFFLINE_STATE.cacheRecordForReconciliation(record)
        return false, 'persist'
    end
    OFFLINE_STATE.removedRecords[record] = true
    OFFLINE_STATE.markRecordUploaded(record)
    return true
end

OFFLINE_STATE.abandonRejectedRecord = function(record, resultError)
    local label = ('%s | %s'):format(
        tostring(record.playerName),
        tostring(record.detectionType or 'Banned')
    )
    logWarn(('The panel rejected a queued ban (%s) as invalid: %s. It has been dropped and is no '
        .. 'longer enforced locally. This is a bug, not a connection problem - please report it.')
        :format(label, tostring(resultError)))
    OFFLINE_STATE.markRecordUploaded(record)
    OFFLINE_STATE.removeDurableRecord(record)
end

local function flushOneOfflineBan(record)
    local owner = {}
    if not OFFLINE_STATE.claimRecord(record, owner) then
        logDev('queued offline ban is still owned by a live worker; deferring it')
        return false
    end

    if not OFFLINE_STATE.resolveCachedEvidence(record) then
        OFFLINE_STATE.releaseRecord(record, owner)
        return false
    end

    local encodeOk, payload = OFFLINE_STATE.encodeIngressBan(record)
    if not encodeOk then
        logDev('failed to encode queued offline ban, keeping it queued: ' .. tostring(payload))
        OFFLINE_STATE.releaseRecord(record, owner)
        return false
    end

    local result = callIngress(function(banJson, requestId)
        ingress():wailsReportBan(banJson, requestId)
    end, 12000, payload)
    if OFFLINE_STATE.validBanAckData(result, record.banId) then
        local removed, removeReason = OFFLINE_STATE.removeDurableRecord(record)
        OFFLINE_STATE.releaseRecord(record, owner)
        if not removed and removeReason ~= 'superseded' then return false end
        logDev(('ban synced to panel: %s | %s'):format(
            tostring(record.playerName),
            ('%s | BAN-ID: %s'):format(tostring(record.reason), tostring(record.banId))
        ))
        return true
    end

    OFFLINE_STATE.releaseRecord(record, owner)
    if type(result) == 'table' and result.ok == true then
        logDev('malformed ingress acknowledgement for queued offline ban; keeping it queued')
    else
        local resultError = type(result) == 'table' and result.error or 'unknown error'
        if OFFLINE_STATE.PERMANENT_UPLOAD_ERRORS[resultError] == true then
            OFFLINE_STATE.abandonRejectedRecord(record, resultError)
            return false
        end
        logDev('failed to upload queued offline ban, keeping it queued: ' .. tostring(resultError))
    end
    return false
end

local function flushOfflineBanQueue()
    if OFFLINE_STATE.queueOverflowed
        and OFFLINE_STATE.overflowRecord
        and #OFFLINE_STATE.pendingBans < OFFLINE_STATE.banQueueMax
    then
        local promotedRecord = OFFLINE_STATE.overflowRecord
        local pendingBefore = {}
        for index, pending in ipairs(OFFLINE_STATE.pendingBans) do
            pendingBefore[index] = pending
        end
        OFFLINE_STATE.pendingBans[#OFFLINE_STATE.pendingBans + 1] = promotedRecord
        OFFLINE_STATE.overflowRecord = nil
        OFFLINE_STATE.queueOverflowed = false
        if not OFFLINE_STATE.persistSpool(promotedRecord) then
            OFFLINE_STATE.pendingBans = pendingBefore
            OFFLINE_STATE.overflowRecord = promotedRecord
            OFFLINE_STATE.queueOverflowed = true
            OFFLINE_STATE.cacheRecordForReconciliation(promotedRecord)
            return false
        end
    end
    if #OFFLINE_STATE.pendingBans == 0 then
        OFFLINE_STATE.announcedUploadQueueSize = nil
        OFFLINE_STATE.announcedReconciliationFailure = false
        return OFFLINE_STATE.spoolHealthy
            and not OFFLINE_STATE.queueOverflowed
            and not OFFLINE_STATE.faultLatched
    end
    local queue = {}
    for index, record in ipairs(OFFLINE_STATE.pendingBans) do queue[index] = record end
    local replayQueue = {}
    for _, record in ipairs(queue) do
        if OFFLINE_STATE.recordOwners[record] == nil then
            replayQueue[#replayQueue + 1] = record
        end
    end
    if #replayQueue == 0 then
        local busyMarker = -#queue
        if OFFLINE_STATE.announcedUploadQueueSize ~= busyMarker then
            OFFLINE_STATE.announcedUploadQueueSize = busyMarker
            logDev(('deferring %d durably staged ban(s) owned by live worker(s)'):format(#queue))
        end
        return false, 'busy'
    end
    if OFFLINE_STATE.announcedUploadQueueSize ~= #replayQueue then
        OFFLINE_STATE.announcedUploadQueueSize = #replayQueue
        if #replayQueue == 1 and ingress():wailsIsConnected() then
            logDev('syncing 1 durably recorded ban to the panel')
        else
            logWarn(('Reconciling %d durably queued ban(s)...'):format(#replayQueue))
        end
    else
        logDev(('retrying %d durable ban reconciliation upload(s)'):format(#replayQueue))
    end
    local allResolved = true
    for _, record in ipairs(replayQueue) do
        if not flushOneOfflineBan(record) then allResolved = false end
    end
    if not allResolved
        or not OFFLINE_STATE.spoolHealthy
        or OFFLINE_STATE.queueOverflowed
        or OFFLINE_STATE.faultLatched
    then
        return false, 'failed'
    end
    if #OFFLINE_STATE.pendingBans ~= 0 then
        return false, 'busy'
    end
    OFFLINE_STATE.announcedReconciliationFailure = false
    return true
end

WailsSessionSecurityPrivate.PANEL_UPDATE_REASON = 'panel update in progress'
WailsSessionSecurityPrivate.connectionLostReason = function()
    local ok, panelUpdate = pcall(function() return ingress():wailsLastCloseWasPanelUpdate() end)
    if ok and panelUpdate == true then return WailsSessionSecurityPrivate.PANEL_UPDATE_REASON end
    return 'license server connection lost'
end

WailsSessionSecurityPrivate.announceControlPlaneInterruption = function(now)
    if not OFFLINE_STATE.interruptionActive or OFFLINE_STATE.announced then
        return false
    end
    local elapsed = WailsSessionSecurityPrivate.timerElapsed(
        now,
        OFFLINE_STATE.interruptionStartedAt
    )
    if elapsed < OFFLINE_STATE.briefInterruptionThresholdMs then return false end
    OFFLINE_STATE.announced = true
    if OFFLINE_STATE.interruptionReason == WailsSessionSecurityPrivate.PANEL_UPDATE_REASON then
        logWarn('The Wails panel is being updated. Reconnecting automatically...')
        return true
    end
    logWarn(('License server connection lost; waiting for recovery (%s).'):format(
        tostring(OFFLINE_STATE.interruptionReason or 'unknown reason')
    ))
    return true
end

WailsSessionSecurityPrivate.finishControlPlaneInterruption = function()
    if not OFFLINE_STATE.interruptionActive then return end
    local now = GetGameTimer()
    local elapsed = WailsSessionSecurityPrivate.timerElapsed(
        now,
        OFFLINE_STATE.interruptionStartedAt
    )
    WailsSessionSecurityPrivate.announceControlPlaneInterruption(now)
    local wasAnnounced = OFFLINE_STATE.announced
    local reason = tostring(OFFLINE_STATE.interruptionReason or 'unknown reason')
    OFFLINE_STATE.interruptionActive = false
    OFFLINE_STATE.interruptionStartedAt = 0
    OFFLINE_STATE.interruptionReason = nil
    OFFLINE_STATE.announced = false
    if wasAnnounced and reason == WailsSessionSecurityPrivate.PANEL_UPDATE_REASON then
        logOk(('Panel update finished; reconnected after %.1f seconds.'):format(elapsed / 1000))
    elseif wasAnnounced then
        logOk(('Reconnected after %.1f seconds.'):format(elapsed / 1000))
    else
        logDev(('brief license-server interruption recovered in %dms: %s'):format(
            math.floor(elapsed),
            reason
        ))
    end
end

local function enterOfflineModeOrLockGate(reason)
    local now = GetGameTimer()
    if not OFFLINE_STATE.interruptionActive then
        OFFLINE_STATE.localBanOnly = false
        OFFLINE_STATE.interruptionActive = true
        OFFLINE_STATE.interruptionStartedAt = now
        OFFLINE_STATE.interruptionReason = tostring(reason or 'unknown reason')
        OFFLINE_STATE.announced = false
    end

    if not protectionGateOpen then
        lockProtectionGate(reason)
        return
    end

    if not OFFLINE_STATE.active then
        OFFLINE_STATE.active = true
        OFFLINE_STATE.deadline = now + OFFLINE_STATE.graceMs
        OFFLINE_STATE.deadlineEnforced = false
    end

    WailsSessionSecurityPrivate.announceControlPlaneInterruption(now)
    if not OFFLINE_STATE.deadlineEnforced
        and WailsSessionSecurityPrivate.timerReached(now, OFFLINE_STATE.deadline)
    then
        OFFLINE_STATE.deadlineEnforced = true
        lockProtectionGate(reason)
    end
end

WailsSessionSecurityPrivate.resyncAfterControlPlaneFault = function(reason)
    WailsSessionSecurityPrivate.controlPlaneResyncGeneration =
        WailsSessionSecurityPrivate.controlPlaneResyncGeneration + 1
    WailsSessionSecurityPrivate.authConfigurationReady = false
    WailsSessionSecurityPrivate.policySynchronized = false
    WailsSessionSecurityPrivate.integrityAccepted = false
    WailsSessionSecurityPrivate.controlPlaneSessionMode = nil
    WailsSessionSecurityPrivate.bootPreflightComplete = false
    WailsSessionSecurityPrivate.bootPreflightGeneration = nil
    pcall(function() ingress():wailsDisconnect('control_plane_resync') end)
    lockProtectionGate(reason or 'authenticated control-plane update was malformed', true)
end

CreateThread(function()
    while true do
        Wait(250)
        local now = GetGameTimer()
        WailsSessionSecurityPrivate.announceControlPlaneInterruption(now)
        if OFFLINE_STATE.active
            and not OFFLINE_STATE.deadlineEnforced
            and WailsSessionSecurityPrivate.timerReached(now, OFFLINE_STATE.deadline)
        then
            OFFLINE_STATE.deadlineEnforced = true
            lockProtectionGate('offline protection grace expired')
        end
    end
end)

local function checkRequiredServerPermissions()
    local missing = {}
    local workerPermissionReadyAfterRestart = false
    local permissionRepairRestartScheduled = false

    local childCheckOk, childProcessAllowed = pcall(function()
        return ingress():wailsHasUnsafeChildProcessPermission()
    end)
    if not childCheckOk or childProcessAllowed ~= true then
        missing[#missing + 1] = 'add_unsafe_child_process_permission "Wails"'
    end

    local workerCheckOk, workerAllowed = pcall(function()
        return ingress():wailsHasUnsafeWorkerPermission()
    end)
    if not workerCheckOk or workerAllowed ~= true then
        if childCheckOk and childProcessAllowed == true then
            local repairOk, repairStatus = pcall(function()
                return ingress():wailsEnsureUnsafeWorkerPermissionConfig()
            end)
            if repairOk and repairStatus == 'worker_permission_added' then
                workerPermissionReadyAfterRestart = true
                logWarn('Wails added add_unsafe_worker_permission "Wails" directly below its existing child-process permission in server.cfg.')
            elseif repairOk and repairStatus == 'worker_permission_present_in_cfg' then
                workerPermissionReadyAfterRestart = true
                logWarn('The worker permission already exists next to the child-process permission but is not active yet.')
            else
                logWarn('Wails could not safely add its worker permission automatically ('
                    .. tostring(repairStatus or 'worker_permission_repair_failed') .. ').')
            end

            if workerPermissionReadyAfterRestart then
                if GetResourceState('monitor') ~= 'started' then
                    logWarn('No txAdmin monitor is active. Restart the complete FXServer process manually.')
                else
                    local scheduleOk, scheduled = pcall(function()
                        return ingress():wailsRestartAfterSharedInstall()
                    end)
                    if scheduleOk and scheduled == true then
                        permissionRepairRestartScheduled = true
                        logWarn('FXServer restarts automatically in 5 seconds to activate the worker permission.')
                    else
                        logWarn('Auto-restart failed. Restart the complete FXServer process manually.')
                    end
                end
            end
        end
        missing[#missing + 1] = 'add_unsafe_worker_permission "Wails"'
    end

    if #missing == 0 then
        WailsSessionSecurityPrivate.requiredServerPermissionsReady = true
        return true
    end

    lockProtectionGate('required server.cfg permissions are missing', true)
    if permissionRepairRestartScheduled then
        logWarn('Protection remains closed until txAdmin completes the automatic FXServer restart.')
    elseif workerPermissionReadyAfterRestart then
        logWarn('The worker permission is written but is not active. Restart the complete FXServer process manually.')
        pcall(WailsSessionSecurityPrivate.setupNote, 'restart_required', nil, false)
    else
        logWarn('Wails cannot start until these lines exist before "ensure Wails" in server.cfg:')
        for _, line in ipairs(missing) do
            logWarn('  ' .. line)
        end
        logWarn('Restart FXServer after updating server.cfg. A resource restart alone is not sufficient.')
        pcall(WailsSessionSecurityPrivate.setupNote, 'permissions', table.concat(missing, '\n'), false)
    end
    return false
end

WailsSessionSecurityPrivate.isProtectionReadyForAdmission = function(requireOpenGate)
    if (requireOpenGate ~= false and not protectionGateOpen)
        or WailsSessionSecurityPrivate.protectionHardLockReason
        or WailsSessionSecurityPrivate.fxServerDetectionProtectionsReady ~= true
        or WailsSessionSecurityPrivate.fxServerDetectionProtectionRetryScheduled
        or not WailsSessionSecurityPrivate.requiredServerPermissionsReady
        or not WailsSessionSecurityPrivate.authConfigurationReady
        or not WailsSessionSecurityPrivate.policySynchronized
        or not WailsSessionSecurityPrivate.integrityAccepted
        or not WailsSessionSecurityPrivate.bootPreflightComplete
        or (WailsSessionSecurityPrivate.sharedInstallerAdmissionState ~= 'strict_ready'
            and WailsSessionSecurityPrivate.sharedInstallerAdmissionState ~= 'compatibility_ready')
        or WailsSessionSecurityPrivate.updatePending
        or not banListLoaded
        or ((OFFLINE_STATE.active or #OFFLINE_STATE.pendingBans ~= 0)
            and not WailsSessionSecurityPrivate.localBanAdmissionWindow())
        or not OFFLINE_STATE.spoolHealthy
        or OFFLINE_STATE.queueOverflowed
        or OFFLINE_STATE.faultLatched
    then
        return false
    end
    local connectedOk, connected = pcall(function() return ingress():wailsIsConnected() end)
    return connectedOk and connected == true
end

WailsSessionSecurityPrivate.localBanAdmissionWindow = function()
    if OFFLINE_STATE.localBanOnly ~= true
        or OFFLINE_STATE.interruptionActive
        or OFFLINE_STATE.faultLatched
        or OFFLINE_STATE.queueOverflowed
        or OFFLINE_STATE.spoolHealthy ~= true
    then
        return false
    end
    return not WailsSessionSecurityPrivate.timerReached(GetGameTimer(), OFFLINE_STATE.deadline)
end

local function openProtectionGate()
    if not WailsSessionSecurityPrivate.isProtectionReadyForAdmission(false) then return false end
    if protectionGateOpen then return true end
    protectionGateOpen = true
    protectionLockdownAnnounced = false
    logOk('Anticheat started successfully.')
    return true
end
WailsSessionSecurityPrivate.openProtectionGate = openProtectionGate

local hasConnectedBefore = false
local function connect()
    WailsSessionSecurityPrivate.authConfigurationReady = false
    WailsSessionSecurityPrivate.policySynchronized = false
    local resyncGeneration = WailsSessionSecurityPrivate.controlPlaneResyncGeneration
    local reconnecting = hasConnectedBefore
    local result = callIngress(function(version, requestId)
        ingress():wailsConnect(version, requestId)
    end, 12000, WAILS_VERSION)

    if not result.ok then
        local setupOk, setupAnnounced = pcall(WailsSessionSecurityPrivate.setupRefusal, result)
        if setupOk and setupAnnounced == true then result.setupAnnounced = true end
        local retryAfterMs = tonumber(result.retryAfterMs)
        if retryAfterMs
            and retryAfterMs >= 250
            and retryAfterMs <= 300000
        then
            WailsSessionSecurityPrivate.requestedReconnectDelayMs =
                math.floor(retryAfterMs)
        end
        local hardAuthErrors = {
            protocol_upgrade_required = 'resource authentication protocol is unsupported',
            policy_schema_upgrade_required = 'resource policy schema is unsupported',
            auth_protocol_malformed = 'authenticated control-plane protocol was malformed',
        }
        local hardReason = hardAuthErrors[tostring(result.errorCode or '')]
        if hardReason and not WailsSessionSecurityPrivate.attemptSelfHealUpdate(hardReason) then
            lockProtectionGate(hardReason, true)
        end
        logDev('connect failed: ' .. tostring(result.error or 'unknown error'))
        return false, result
    end
    local socketOk, socketConnected = pcall(function() return ingress():wailsIsConnected() end)
    if WailsSessionSecurityPrivate.controlPlaneResyncGeneration ~= resyncGeneration
        or not socketOk
        or socketConnected ~= true
    then
        pcall(function() ingress():wailsDisconnect('superseded_auth') end)
        return false, { ok = false, error = 'connection_superseded_during_auth' }
    end

    local authenticatedPolicy =
        WailsSessionSecurityPrivate.validatePolicySnapshot(result)
    if not authenticatedPolicy
        or type(result.connectionAttemptId) ~= 'string'
        or #result.connectionAttemptId ~= 24
        or not result.connectionAttemptId:match('^[0-9a-f]+$')
        -- 5 = AUTH_PROTOCOL_VERSION, same number in auth-protocol.ts and ingress.js
        or result.protocolVersion ~= 5
        or result.policySchemaVersion ~= 1
        or (result.sessionMode ~= 'full' and result.sessionMode ~= 'update_only')
        or (WailsSessionSecurityPrivate.controlPlanePolicyRevision > 0
            and authenticatedPolicy.policyRevision
                < WailsSessionSecurityPrivate.controlPlanePolicyRevision)
    then
        WailsSessionSecurityPrivate.resyncAfterControlPlaneFault(
            'authenticated configuration was malformed'
        )
        return false, { ok = false, error = 'malformed_authenticated_configuration' }
    end

    if not WailsSessionSecurityPrivate.commitPolicySnapshot(authenticatedPolicy, reconnecting) then
        return false, { ok = false, error = 'npc_population_requirement_failed' }
    end
    WailsSessionSecurityPrivate.controlPlaneSessionMode = result.sessionMode
    WailsSessionSecurityPrivate.authConfigurationReady = true
    WailsSessionSecurityPrivate.policySynchronized = true
    if result.sessionMode == 'full' then
        pcall(DeleteResourceKvp, WailsSessionSecurityPrivate.selfHealVersionKvp)
    end
    local readyOk, markedReady = pcall(function()
        return ingress():wailsMarkAuthReady(result.connectionAttemptId)
    end)
    if not readyOk or markedReady ~= true then
        WailsSessionSecurityPrivate.resyncAfterControlPlaneFault(
            'authenticated socket commit acknowledgement failed'
        )
        return false, { ok = false, error = 'auth_commit_ack_failed' }
    end
    if WailsSessionSecurityPrivate.controlPlaneResyncGeneration ~= resyncGeneration
        or not WailsSessionSecurityPrivate.authConfigurationReady
    then
        return false, { ok = false, error = 'connection_superseded_after_auth_commit' }
    end
    WailsSessionSecurityPrivate.controlPlaneConnectionEpoch =
        WailsSessionSecurityPrivate.controlPlaneConnectionEpoch + 1
    WailsSessionSecurityPrivate.requestedReconnectDelayMs = 0
    pcall(WailsSessionSecurityPrivate.setupClear)

    logDev('connected; policy contents were dumped by the accepted snapshot above')
    if not hasConnectedBefore then
        hasConnectedBefore = true
        printConnectedBanner(result.serverName or '?')
    elseif OFFLINE_STATE.interruptionActive and not OFFLINE_STATE.announced then
        logDev('license-server socket restored during brief-interruption window')
    elseif OFFLINE_STATE.interruptionReason ~= WailsSessionSecurityPrivate.PANEL_UPDATE_REASON then
        logOk('Trying to reconnect to the license server...')
    end
    return true
end
