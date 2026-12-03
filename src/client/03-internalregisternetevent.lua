
internalRegisterNetEvent(AUTHORITATIVE_CLIENT_EVENTS.actionGrantUpdate)
internalAddEventHandler(AUTHORITATIVE_CLIENT_EVENTS.actionGrantUpdate, function(
    token,
    revision,
    action,
    durationMs,
    remainingUses,
    nativeName,
    detail,
    originResource
)
    if not isAuthoritativeServerEvent('action-grant-update') or token ~= sessionToken then return end
    if Trusted.type(revision) ~= 'number' or revision ~= Trusted.math.floor(revision)
        or revision <= trustedSessionState.actionGrantRevision or revision > 1000000000000
        or Trusted.type(action) ~= 'string' or Trusted.allowedActionGrants[action] ~= true
        or Trusted.type(durationMs) ~= 'number' or durationMs ~= Trusted.math.floor(durationMs)
        or durationMs < 0 or durationMs > 5000
        or Trusted.type(remainingUses) ~= 'number' or remainingUses ~= Trusted.math.floor(remainingUses)
        or remainingUses < 0 or remainingUses > 8
        or nativeName ~= nil and (Trusted.type(nativeName) ~= 'string' or #nativeName > 96)
        or originResource ~= nil and (Trusted.type(originResource) ~= 'string' or #originResource > 128)
    then
        Trusted.ReportClientProtocolFailure('invalid-action-grant')
        return
    end
    trustedSessionState.actionGrantRevision = revision
    if durationMs == 0 then
        trustedSessionState.actionGrants[action] = nil
    else
        trustedSessionState.actionGrants[action] = {
            expiresAt = (privatePinnedNative('GetGameTimer')() + durationMs) % 4294967296,
            remainingUses = remainingUses,
            nativeName = nativeName,
            detail = detail,
            resource = originResource,
        }
    end
end)

internalRegisterNetEvent(AUTHORITATIVE_CLIENT_EVENTS.movementRebase)
internalAddEventHandler(AUTHORITATIVE_CLIENT_EVENTS.movementRebase, function(token, sequence, pedNetId, x, y, z)
    if not isAuthoritativeServerEvent('movement-rebase') or not sessionToken or token ~= sessionToken then return end
    if Trusted.type(sequence) ~= 'number' or sequence ~= Trusted.math.floor(sequence)
        or sequence <= (trustedSessionState.movementRebaseSequence or 0) or sequence > 1000000000000
        or Trusted.type(pedNetId) ~= 'number' or pedNetId ~= Trusted.math.floor(pedNetId)
        or pedNetId < 1 or pedNetId > 65535
        or Trusted.type(x) ~= 'number' or not (Trusted.math.abs(x) <= 50000)
        or Trusted.type(y) ~= 'number' or not (Trusted.math.abs(y) <= 50000)
        or Trusted.type(z) ~= 'number' or not (Trusted.math.abs(z) <= 50000)
    then
        return
    end
    trustedSessionState.movementRebaseSequence = sequence
    local ped = protectedDynamicFunctions.PlayerPedId()
    if ped == 0 then return end
    local netOk, currentNetId = Trusted.pcall(protectedDynamicFunctions.NetworkGetNetworkIdFromEntity, ped)
    if not netOk or currentNetId ~= pedNetId then return end
    Trusted.noteInstalledMovement({ x = x, y = y }, privatePinnedNative('GetGameTimer')(), ped, true)
end)

internalRegisterNetEvent('wails:init')
internalAddEventHandler('wails:init', function(
    token,
    config,
    transportConfigJson,
    heartbeatKeyBatchJson,
    gameplayProof,
    configRevision,
    proofRevision,
    nativeWatchRevisionEnvelope,
    nativeWatchEnabledEnvelope,
    legacyPolicyEnvelope,
    devModeEnvelope,
    routingEnvelope
)
    if not isAuthoritativeServerEvent('wails:init') then
        return
    end
    local cleanConfig = sanitizeDetectionConfig(config)
    local cleanLegacyPolicy = Trusted.sanitizeLegacyDetectionPolicy(legacyPolicyEnvelope)
    if Trusted.type(token) ~= 'string'
        or #token ~= 32
        or Trusted.string.match(token, '^[A-Za-z0-9]+$') == nil
        or not cleanConfig
        or not cleanLegacyPolicy
        or not Trusted.legacyDetectionPolicyCompatible(cleanConfig, cleanLegacyPolicy)
        or Trusted.type(gameplayProof) ~= 'boolean'
        or not isValidPolicyRevision(configRevision)
        or not isValidPolicyRevision(proofRevision)
        or Trusted.type(nativeWatchRevisionEnvelope) ~= 'number'
        or nativeWatchRevisionEnvelope ~= Trusted.math.floor(nativeWatchRevisionEnvelope)
        or nativeWatchRevisionEnvelope < 0
        or nativeWatchRevisionEnvelope > 1000000000000
        or Trusted.type(nativeWatchEnabledEnvelope) ~= 'boolean'
    then
        Trusted.ReportClientProtocolFailure('invalid-init-envelope')
        return
    end
    if not Trusted.validRoutingEnvelope(routingEnvelope) then
        Trusted.ReportClientProtocolFailure('invalid-routing-envelope')
        return
    end
    local tokenChanged = sessionToken ~= token
    if sessionToken == token
        and (configRevision < detectionConfigRevision or proofRevision < gameplayProofRevision)
    then
        return
    end
    if sessionToken == token
        and configRevision == detectionConfigRevision
        and (
            not detectionConfigsEqual(cleanConfig, detectionConfig)
            or detectionConfigFingerprint(cleanConfig, cleanLegacyPolicy)
                ~= detectionConfigFingerprint(detectionConfig, trustedSessionState.legacyDetectionPolicy)
        )
    then
        Trusted.ReportClientProtocolFailure('init-config-revision-collision')
        return
    end
    if sessionToken == token
        and proofRevision == gameplayProofRevision
        and gameplayProof ~= gameplayProofEnabled
    then
        Trusted.ReportClientProtocolFailure('init-gameplay-proof-revision-collision')
        return
    end
    if not tokenChanged
        and nativeWatchRevisionEnvelope == nativeWatchRevision
        and nativeWatchEnabledEnvelope ~= nativeWatchExpectedEnabled
    then
        Trusted.ReportClientProtocolFailure('native-watch-init-revision-collision')
        return
    end

    local decodeOk, hexKeys = Trusted.pcall(Trusted.json.decode, heartbeatKeyBatchJson)
    local decodedKeys = (decodeOk and Trusted.type(hexKeys) == 'table') and decodeHeartbeatKeyBatch(hexKeys) or nil
    if not decodedKeys then
        Trusted.ReportClientProtocolFailure('invalid-heartbeat-key-batch')
        return
    end
    if sessionToken == token
        and heartbeatSessionFingerprint ~= nil
        and heartbeatSessionFingerprint ~= decodedKeys[1]
    then
        Trusted.ReportClientProtocolFailure('heartbeat-batch-without-session-rotation')
        return
    end
    if not installTransportConfig(transportConfigJson) then
        Trusted.ReportClientProtocolFailure('invalid-transport-config')
        return
    end

    if tokenChanged then
        if #pendingDetectionReports == 0 then
            detectionReportAlreadySent = false
            trustedDetectionReportAlreadySent = false
        end
        clientFullyInitialized = false
        trustedClientFullyInitialized = false
    end
    if pendingBrowserRotationCapability ~= nil
        and pendingBrowserRotationCapability == transportBrowserCapability
    then
        heartbeatBrowserCapability = pendingBrowserRotationCapability
        pendingBrowserRotationCapability = nil
    elseif heartbeatBrowserCapability == nil and transportBrowserCapability ~= nil then
        heartbeatBrowserCapability = transportBrowserCapability
    end
    sessionToken = token
    trustedSessionState.token = token
    Trusted.storeRoutingEnvelope(routingEnvelope)
    if tokenChanged then
        trustedSessionState.actionGrants = {}
        trustedSessionState.actionGrantRevision = 0
        trustedSessionState.movementRebaseSequence = 0
        trustedSessionState.installedMovement = nil
        trustedSessionState.installedActionBuckets = {}
        trustedSessionState.installedSchedulerTamperBuckets = {}
        trustedSessionState.installedNetworkObservationTimes = {}
        trustedSessionState.installedAllowedWeapons = {}
        trustedSessionState.expectedResources = {}
        trustedSessionState.resourceHeartbeats = {}
        trustedSessionState.resourceCatalogReady = false
        trustedSessionState.resourceCatalogGraceUntil = 0
        trustedSessionState.installedEventBridgeBuckets = {}
        trustedSessionState.installedEventBridgeSequences = {}
    end
    detectionConfig = cleanConfig
    trustedSessionState.legacyDetectionPolicy = cleanLegacyPolicy
    Trusted.applyNpcPopulationPolicy(cleanLegacyPolicy.DisableNPCPopulation == true)
    updateDetectionConfigBaseline(detectionConfig)
    detectionConfigRevision = configRevision
    trustedDetectionConfigRevision = configRevision
    gameplayProofEnabled = gameplayProof == true
    trustedGameplayProofEnabled = gameplayProofEnabled
    clientDevMode = devModeEnvelope == true
    Trusted.PROFILER_SCOPES = Trusted.PROFILER_SCOPES_BUILD or clientDevMode == true
    if Trusted.PROFILER_SCOPES then Trusted.PROFILER_SCOPES_ANY = true end
    Trusted.devLog(Trusted.string.format(
        'init applied: configRevision=%s proofRevision=%s gameplayProof=%s nativeWatch=%s policyKeys=%s',
        Trusted.tostring(configRevision),
        Trusted.tostring(proofRevision),
        gameplayProofEnabled and 'on' or 'off',
        nativeWatchEnabledEnvelope and 'on' or 'off',
        Trusted.tostring(nativeWatchRevisionEnvelope)
    ))
    gameplayProofRevision = proofRevision
    trustedGameplayProofRevision = proofRevision
    trustedWailsTable.DetectionConfig = makeReadonlyConfigView(detectionConfig)
    trustedDetectionConfigView = trustedWailsTable.DetectionConfig
    if tokenChanged or nativeWatchRevisionEnvelope >= nativeWatchRevision then
        nativeWatchRevision = nativeWatchRevisionEnvelope
        nativeWatchExpectedEnabled = nativeWatchEnabledEnvelope
        Trusted.profilingActive = nativeWatchEnabledEnvelope == true
        if setNativeWatchEnabled then setNativeWatchEnabled(nativeWatchEnabledEnvelope) end
    end

    if heartbeatSessionFingerprint ~= decodedKeys[1] then
        heartbeatKeyBatch = decodedKeys
        heartbeatBatchStartCounter = 0
        heartbeatCounter = 0
        heartbeatSessionFingerprint = decodedKeys[1]
    end
    ensureHeartbeatThreadStarted()
    local preReadyPending, preReadyReason, preReadyIntact = takePreReadyMandatoryReport()
    if preReadyIntact ~= true then
        reportTamper('wails-private-state-leak', 'pre-ready-mandatory-report')
    elseif preReadyPending and Trusted.type(trustedBanPlayer) == 'function' then
        trustedBanPlayer('AntiTriggerClientEvent', preReadyReason)
    end
    Trusted.pcall(Trusted.flushRuntimeMeasurements)
    local bootstrapFault = Trusted.nativeExecBootstrapFault
    if bootstrapFault ~= nil then
        Trusted.nativeExecBootstrapFault = nil
        reportScriptError('native-exec-bootstrap', bootstrapFault)
    end
end)

threadRuntime.create(function()
    Trusted.Citizen.Wait(0)
    internalTriggerServerEvent('wails:requestInit', clientBootGeneration, transportBrowserCapability)
end)

threadRuntime.create(function() LPH_ATTRIBUTES(PRESET(FAST))
    while true do
        Trusted.Citizen.Wait(1000)
        if sessionToken then
            local heartbeatCompletedAt = Trusted.lastHeartbeatCompletedAt
            if Trusted.type(heartbeatCompletedAt) == 'number' and heartbeatCompletedAt > 0 then
                local sinceHeartbeat = (readClientTimer() - heartbeatCompletedAt) % 4294967296
                if sinceHeartbeat < 250 then
                    Trusted.Citizen.Wait(250 - sinceHeartbeat)
                elseif trustedSessionState.sessionAdmittedAt ~= 0
                    and sinceHeartbeat >= HEARTBEAT_SEND_INTERVAL_MS - 400
                    and sinceHeartbeat < HEARTBEAT_SEND_INTERVAL_MS + 250
                then
                    Trusted.Citizen.Wait(HEARTBEAT_SEND_INTERVAL_MS + 250 - sinceHeartbeat)
                end
            end
            local profileStartedAt = nativeWatchExpectedEnabled and readClientTimer() or 0
            if clientDevMode and Trusted.type(Trusted.collectgarbage) == 'function' then
                Trusted.pcall(function()
                    local gc = Trusted.collectgarbage
                    local kb = gc('count')
                    local probe = Trusted.gcProbe
                    if not probe then probe = { last = kb, samples = 0 }; Trusted.gcProbe = probe end
                    probe.samples = probe.samples + 1
                    if kb < probe.last - 32 then
                        Trusted.devLog(Trusted.string.format('gc probe: heap %.0fKB, collected %.0fKB since last sample',
                            kb, probe.last - kb))
                    elseif probe.samples % 10 == 0 then
                        Trusted.devLog(Trusted.string.format('gc probe: heap %.0fKB', kb))
                    end
                    probe.last = kb

                end)
            end
            if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin('liveState') end
            Trusted.pcall(function() LPH_ATTRIBUTES(PRESET(FAST))
                local ped = protectedDynamicFunctions.PlayerPedId()
                local weaponHash = protectedDynamicFunctions.GetSelectedPedWeapon(ped)
                if weaponHash ~= 0 and weaponHash ~= -1569615261 then Trusted.ownArmedSeenAt = readClientTimer() end
                local nextLiveStateCounter = liveStateCounter + 1
                local fps = nil
                local getFrameTime = protectedDynamicFunctions.GetFrameTime
                if Trusted.type(getFrameTime) == 'function' then
                    local frameTimeOk, frameTime = Trusted.pcall(getFrameTime)
                    if frameTimeOk and Trusted.type(frameTime) == 'number'
                        and frameTime == frameTime and frameTime > 0 and frameTime <= 1
                    then
                        local sampledFps = Trusted.math.floor((1.0 / frameTime) + 0.5)
                        if sampledFps >= 1 and sampledFps <= 1000 then fps = sampledFps end
                    end
                end
                local pedCoordsOk, pedCoords = Trusted.pcall(protectedDynamicFunctions.GetEntityCoords, ped)
                local state = {
                    luaCounter = Trusted.tostring(nextLiveStateCounter),
                    fps = fps,
                    speed = protectedDynamicFunctions.GetEntitySpeed(ped),
                    weapon = Trusted.tostring(weaponHash),
                    ammo = protectedDynamicFunctions.GetAmmoInPedWeapon(ped, weaponHash),
                    health = protectedDynamicFunctions.GetEntityHealth(ped),
                    vehicle = false,
                }
                if pedCoordsOk and pedCoords then
                    state.position = { x = pedCoords.x, y = pedCoords.y, z = pedCoords.z }
                end
                local camRotOk, camRot = Trusted.pcall(protectedDynamicFunctions.GetGameplayCamRot, 2)
                local renderingOk, renderingCam = Trusted.pcall(protectedDynamicFunctions.GetRenderingCam)
                if camRotOk and camRot then
                    state.camRot = {
                        x = camRot.x,
                        z = camRot.z,
                        scriptCam = not renderingOk or renderingCam ~= -1,
                    }
                end
                local cutsceneOk, cutscene = Trusted.pcall(protectedDynamicFunctions.IsCutscenePlaying)
                local switchOk, playerSwitch = Trusted.pcall(protectedDynamicFunctions.IsPlayerSwitchInProgress)
                state.skip = {
                    cutscene = cutsceneOk and (cutscene == true or cutscene == 1),
                    playerSwitch = switchOk and (playerSwitch == true or playerSwitch == 1),
                }
                local inVehicleOk, inVehicle, handleOk, handle = false, nil, false, nil
                do
                    local spectatorOk, spectator = Trusted.pcall(protectedDynamicFunctions.NetworkIsInSpectatorMode)
                    state.skip.spectator = spectatorOk and (spectator == true or spectator == 1)
                    local dyingOk, dying = Trusted.pcall(protectedDynamicFunctions.IsPedDeadOrDying, ped, true)
                    local deadOk, dead = Trusted.pcall(protectedDynamicFunctions.IsEntityDead, ped)
                    state.skip.dead = (dyingOk and (dying == true or dying == 1))
                        or (deadOk and (dead == true or dead == 1))
                    inVehicleOk, inVehicle = Trusted.pcall(protectedDynamicFunctions.IsPedInAnyVehicle, ped, false)
                    local vehicleClaim = inVehicleOk and (inVehicle == true or inVehicle == 1)
                    if vehicleClaim then
                        handleOk, handle = Trusted.pcall(protectedDynamicFunctions.GetVehiclePedIsIn, ped, false)
                        if handleOk and Trusted.type(handle) == 'number' and handle ~= 0 then
                            local networkedOk, networked = Trusted.pcall(protectedDynamicFunctions.NetworkGetEntityIsNetworked, handle)
                            vehicleClaim = networkedOk and (networked == true or networked == 1)
                        end
                    end
                    state.skip.inVehicle = vehicleClaim
                    local swimmingOk, swimming = Trusted.pcall(protectedDynamicFunctions.IsPedSwimming, ped)
                    state.skip.swimming = swimmingOk and (swimming == true or swimming == 1)
                    local modelOk, model = Trusted.pcall(protectedDynamicFunctions.GetEntityModel, ped)
                    if modelOk and Trusted.type(model) == 'number' and model == Trusted.math.floor(model) then
                        state.skip.model = model % 4294967296
                    end
                    local attachedOk, attached = Trusted.pcall(protectedDynamicFunctions.IsEntityAttached, ped)
                    local attachClaim = attachedOk and (attached == true or attached == 1)
                        and not (inVehicleOk and (inVehicle == true or inVehicle == 1))
                    if attachClaim then
                        local parentOk, parent = Trusted.pcall(protectedDynamicFunctions.GetEntityAttachedTo, ped)
                        if parentOk and Trusted.type(parent) == 'number' and parent ~= 0 then
                            local networkedOk, networked = Trusted.pcall(protectedDynamicFunctions.NetworkGetEntityIsNetworked, parent)
                            attachClaim = networkedOk and (networked == true or networked == 1)
                        end
                    end
                    state.skip.attached = attachClaim
                end
                if #supplementaryIdentifiers == 3 then
                    state.extraIdentifiers = supplementaryIdentifiers
                end
                local queuedDevLogCount = #pendingLiveStateDevLogs
                if queuedDevLogCount > 0 then
                    state.devLogs = {}
                    for index = 1, queuedDevLogCount do state.devLogs[index] = pendingLiveStateDevLogs[index] end
                end
                if inVehicleOk and inVehicle then
                    local vehicle = handle
                    if not handleOk then vehicle = protectedDynamicFunctions.GetVehiclePedIsIn(ped, false) end
                    if vehicle and vehicle ~= 0 then
                        state.vehicle = {
                            model = Trusted.tostring(protectedDynamicFunctions.GetEntityModel(vehicle)),
                            speed = protectedDynamicFunctions.GetEntitySpeed(vehicle),
                            health = protectedDynamicFunctions.GetEntityHealth(vehicle),
                        }
                    end
                end
                if secureSend('live_state', state, 'normal') then
                    liveStateCounter = nextLiveStateCounter
                    local pendingCount = #pendingLiveStateDevLogs
                    local removeCount = Trusted.math.min(queuedDevLogCount, pendingCount)
                    local remaining = pendingCount - removeCount
                    for index = 1, remaining do
                        pendingLiveStateDevLogs[index] = pendingLiveStateDevLogs[index + removeCount]
                    end
                    for index = remaining + 1, pendingCount do pendingLiveStateDevLogs[index] = nil end
                end
            end)
            if nativeWatchExpectedEnabled then Trusted.clientProfiler.record('live-state', profileStartedAt) end
            if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end
        end
    end
end)

local trustedBanPlayerBody = function(detectionType, reason)
    heartbeatTamperReason(true)
    local reportPending = #pendingDetectionReports > 0
    if detectionReportAlreadySent ~= reportPending
        or trustedDetectionReportAlreadySent ~= reportPending
    then
        detectionReportAlreadySent = reportPending
        trustedDetectionReportAlreadySent = reportPending
        if reportTamper then reportTamper('detection-report-state', 'latch-invariant') end
    end
    if not sessionToken then
        if detectionType == 'AntiTriggerClientEvent'
            and Trusted.type(reason) == 'string'
        then
            return setPreReadyMandatoryReport(reason)
        end
        return false
    end
    if detectionType ~= 'AntiCheatTamper'
        and detectionType ~= 'AntiTriggerClientEvent'
        and not clientFullyInitialized
    then
        return false
    end
    local reportId, isNewReport = notePendingDetectionReport(detectionType, reason)
    if not reportId then return false end
    if not isNewReport then return true end
    detectionReportAlreadySent = true
    trustedDetectionReportAlreadySent = true
    secureSend('detection_report', {
        reportId = reportId,
        detectionType = detectionType,
        reason = reason,
        configRevision = detectionConfigRevision,
    }, 'critical')
    return true
end
trustedWailsTable.BanPlayer = trustedBanPlayerBody
trustedBanPlayer = trustedWailsTable.BanPlayer
trustedDebugReferenceBaseline.banPlayerAuthorityA = trustedBanPlayer
trustedDebugReferenceBaseline.banPlayerAuthorityB = trustedBanPlayer
trustedDebugReferenceBaseline.banPlayerAuthorityC = trustedBanPlayer
trustedDebugReferenceBaseline.banPlayerAuthorityD = trustedBanPlayer
trustedDebugReferenceBaseline.banPlayerAuthorityE = trustedBanPlayer

local trustedIsEnabledBody = function(detectionType)
    if detectionConfig ~= trustedDetectionConfig then
        detectionConfig = trustedDetectionConfig
        if reportTamper then reportTamper('detection-config-upvalue', 'identity') end
    end
    local expected = Trusted.rawget(trustedDetectionConfigSnapshot, detectionType)
    if Trusted.rawget(trustedDetectionConfig, detectionType) ~= expected then
        Trusted.rawset(trustedDetectionConfig, detectionType, expected)
        if reportTamper then
            reportTamper('detection-config-upvalue', Trusted.tostring(detectionType))
        end
    end
    if detectionType == 'AntiCheatTamper' or detectionType == 'AntiVanity' then return true end
    if not clientFullyInitialized then return false end
    if trustedSessionState.sessionAdmittedAt == 0 then
        local initializedAt = trustedSessionState.fullyInitializedAt
        if initializedAt == 0 or readClientTimer() - initializedAt < 300000 then return false end
    end
    return expected == true
end
trustedWailsTable.IsEnabled = trustedIsEnabledBody
trustedIsEnabled = trustedWailsTable.IsEnabled
local isDetectionEnabled = function(detectionType)
    securityThreadPulses.gameplayDecision = securityThreadPulses.gameplayDecision + 1
    return trustedIsEnabledBody(detectionType)
end
local trustedIsDetectionEnabled = isDetectionEnabled

threadRuntime.create(function()
    local sequence = 0
    while true do
        Trusted.Citizen.Wait(4000)
        if sessionToken and trustedIsEnabledBody('AntiPedModelChange') then
            Trusted.pcall(function()
                local ped = protectedDynamicFunctions.PlayerPedId()
                if Trusted.type(ped) ~= 'number' or ped == 0 then return end
                local model = protectedDynamicFunctions.GetEntityModel(ped)
                local netId = protectedDynamicFunctions.NetworkGetNetworkIdFromEntity(ped)
                if Trusted.type(model) ~= 'number' or model ~= Trusted.math.floor(model)
                    or Trusted.type(netId) ~= 'number' or netId ~= Trusted.math.floor(netId)
                then
                    return
                end
                sequence = sequence + 1
                secureSend('ped_identity', {
                    seq = Trusted.tostring(sequence),
                    model = Trusted.tostring(model),
                    netId = Trusted.tostring(netId),
                }, 'normal')
            end)
        end
    end
end)

trustedWailsTable.Functions = {}
trustedFunctions = trustedWailsTable.Functions

local function captureStableUpvalues(fn, excludedNames)
    local baseline = {}
    if Trusted.type(Trusted.debug.getupvalue) ~= 'function' then return baseline end
    for i = 1, 30 do
        local name, value = Trusted.debug.getupvalue(fn, i)
        if not name then break end
        if not excludedNames or not excludedNames[name] then
            baseline[i] = { name = name, value = value }
        end
    end
    return baseline
end

local publicClosureBaselines = {
    {
        label = 'BanPlayer',
        fn = trustedBanPlayer,
        upvalues = captureStableUpvalues(trustedBanPlayer, {
            sessionToken = true,
            secureSend = true,
            detectionReportAlreadySent = true,
            trustedDetectionReportAlreadySent = true,
            clientFullyInitialized = true,
            trustedClientFullyInitialized = true,
            detectionConfigRevision = true,
            trustedDetectionConfigRevision = true,
        }),
    },
    {
        label = 'heartbeatTamperReason',
        fn = heartbeatTamperReason,
        upvalues = captureStableUpvalues(heartbeatTamperReason, {
            canonicalCount = true,
            canonicalCountMirror = true,
            canonicalSequence = true,
            canonicalSequenceMirror = true,
            sessionToken = true,
        }),
    },
    {
        label = 'IsEnabled',
        fn = trustedIsEnabled,
        upvalues = captureStableUpvalues(trustedIsEnabled, {
            detectionConfig = true,
            trustedDetectionConfig = true,
            trustedDetectionConfigSnapshot = true,
            clientFullyInitialized = true,
            trustedClientFullyInitialized = true,
        }),
    },
    {
        label = 'isDetectionEnabled',
        fn = trustedIsDetectionEnabled,
        upvalues = captureStableUpvalues(trustedIsDetectionEnabled),
    },
    {
        label = 'secureSend',
        fn = trustedSecureSend,
        upvalues = captureStableUpvalues(trustedSecureSend, {
            transportSessionId = true,
            transportEpoch = true,
            transportBrowserReady = true,
            transportBrowserCapability = true,
        }),
    },
    {
        label = 'chunkEnvironmentGuard',
        fn = chunkEnvironmentGuard,
        upvalues = captureStableUpvalues(chunkEnvironmentGuard),
    },
    {
        label = 'internalTriggerServerEvent',
        fn = internalTriggerServerEvent,
        upvalues = captureStableUpvalues(internalTriggerServerEvent),
    },
}

do
    local auditTargets = {
        { trustedBanPlayerBody, {
            'sessionToken', 'secureSend', 'detectionReportAlreadySent', 'trustedDetectionReportAlreadySent',
            'clientFullyInitialized', 'trustedClientFullyInitialized', 'detectionConfigRevision',
            'trustedDetectionConfigRevision',
        } },
        { trustedIsEnabledBody, {
            'detectionConfig', 'trustedDetectionConfig', 'trustedDetectionConfigSnapshot',
            'clientFullyInitialized', 'trustedClientFullyInitialized',
        } },
        { trustedSecureSend, { 'transportSessionId', 'transportEpoch' } },
        { heartbeatTamperReason, { 'sessionToken' } },
    }
    local wanted, found = 0, 0
    if Trusted.type(Trusted.debug.getupvalue) == 'function' then
        for targetIndex = 1, #auditTargets do
            local names = {}
            for index = 1, 30 do
                local readOk, name = Trusted.pcall(Trusted.debug.getupvalue, auditTargets[targetIndex][1], index)
                if not readOk or name == nil then break end
                names[name] = true
            end
            local targets = auditTargets[targetIndex][2]
            for nameIndex = 1, #targets do
                wanted = wanted + 1
                if names[targets[nameIndex]] then found = found + 1 end
            end
        end
    end
    if found < wanted then
        queueLiveStateDevLog('warn', Trusted.string.format(
            'closure upvalue audit by name resolves %d of %d targets', found, wanted
        ))
    end
end

local restoreNamedUpvalue = function(fn, functionName, targetName, expectedValue, scans) LPH_ATTRIBUTES(PRESET(FAST))
    if Trusted.type(Trusted.debug.getupvalue) ~= 'function' then return true end
    if Trusted.type(fn) ~= 'function' then return false end
    local scan = scans[fn]
    if not scan then
        scan = {}
        scans[scan] = 1
        scans[fn] = scan
    end
    local knownIndex = scan[targetName]
    for i = knownIndex or scans[scan], knownIndex or 30 do
        local readOk, name, value = Trusted.pcall(Trusted.debug.getupvalue, fn, i)
        if not readOk then return false end
        if knownIndex and name ~= targetName then return false end
        if not name then
            scans[scan] = 31
            return true
        end
        if not knownIndex then
            if scan[name] == nil then scan[name] = i end
            scans[scan] = i + 1
        end
        if name == targetName then
            if value ~= expectedValue then
                if reportTamper then reportTamper('closure-upvalue', functionName .. '.' .. targetName) end
                if Trusted.type(Trusted.debug.setupvalue) ~= 'function' then return false end
                local repairOk = Trusted.pcall(Trusted.debug.setupvalue, fn, i, expectedValue)
                local verifyOk, verifyName, verifyValue =
                    Trusted.pcall(Trusted.debug.getupvalue, fn, i)
                return repairOk and verifyOk and verifyName == targetName and verifyValue == expectedValue
            end
            return true
        end
    end
    return true
end

verifyTrustedPublicClosures = function(part) LPH_ATTRIBUTES(PRESET(FAST))
    verifyTrustedDebugReferences()
    local closureIntegrityOk = true

    if sessionToken ~= trustedSessionState.token then
        sessionToken = trustedSessionState.token
        if reportTamper then reportTamper('closure-upvalue', 'BanPlayer.sessionToken') end
    end
    if transportSessionId ~= trustedSessionState.transportSessionId then
        transportSessionId = trustedSessionState.transportSessionId
        if reportTamper then reportTamper('closure-upvalue', 'secureSend.transportSessionId') end
    end
    if transportEpoch ~= trustedSessionState.transportEpoch then
        transportEpoch = trustedSessionState.transportEpoch
        if reportTamper then reportTamper('closure-upvalue', 'secureSend.transportEpoch') end
    end
    if secureSend ~= trustedSecureSend then
        secureSend = trustedSecureSend
        if reportTamper then reportTamper('closure-upvalue', 'BanPlayer.secureSend') end
    end
    if detectionReportAlreadySent ~= trustedDetectionReportAlreadySent then
        detectionReportAlreadySent = trustedDetectionReportAlreadySent
        if reportTamper then reportTamper('closure-upvalue', 'BanPlayer.detectionReportAlreadySent') end
    end
    if clientFullyInitialized ~= trustedClientFullyInitialized then
        clientFullyInitialized = trustedClientFullyInitialized
        if reportTamper then reportTamper('closure-upvalue', 'IsEnabled.clientFullyInitialized') end
    end
    if isDetectionEnabled ~= trustedIsDetectionEnabled then
        isDetectionEnabled = trustedIsDetectionEnabled
        if reportTamper then reportTamper('closure-upvalue', 'legacy-gate.isDetectionEnabled') end
    end
    if trustedDetectionConfig ~= trustedSessionState.detectionConfig then
        trustedDetectionConfig = trustedSessionState.detectionConfig
        if reportTamper then reportTamper('closure-upvalue', 'IsEnabled.trustedDetectionConfig') end
    end
    if trustedDetectionConfigSnapshot ~= trustedSessionState.detectionConfigSnapshot then
        trustedDetectionConfigSnapshot = trustedSessionState.detectionConfigSnapshot
        if reportTamper then
            reportTamper('closure-upvalue', 'IsEnabled.trustedDetectionConfigSnapshot')
        end
    end
    if detectionConfig ~= trustedDetectionConfig then
        detectionConfig = trustedDetectionConfig
        if reportTamper then reportTamper('closure-upvalue', 'IsEnabled.detectionConfig') end
    end
    if detectionConfigRevision ~= trustedDetectionConfigRevision then
        detectionConfigRevision = trustedDetectionConfigRevision
        if reportTamper then reportTamper('closure-upvalue', 'BanPlayer.detectionConfigRevision') end
    end
    if gameplayProofRevision ~= trustedGameplayProofRevision then
        gameplayProofRevision = trustedGameplayProofRevision
        if reportTamper then reportTamper('closure-upvalue', 'heartbeat.gameplayProofRevision') end
    end
    if gameplayProofEnabled ~= trustedGameplayProofEnabled then
        gameplayProofEnabled = trustedGameplayProofEnabled
        if reportTamper then reportTamper('closure-upvalue', 'evidence.gameplayProofEnabled') end
    end

    if part == 1 or part == 2 then
        local upvalueScans = {}
        if part == 1 then
            closureIntegrityOk = restoreNamedUpvalue(
                trustedBanPlayerBody, 'BanPlayer', 'sessionToken', trustedSessionState.token, upvalueScans
            ) and closureIntegrityOk
            closureIntegrityOk = restoreNamedUpvalue(
                trustedBanPlayerBody, 'BanPlayer', 'secureSend', trustedSecureSend, upvalueScans
            ) and closureIntegrityOk
            closureIntegrityOk = restoreNamedUpvalue(
                trustedBanPlayerBody, 'BanPlayer', 'detectionReportAlreadySent', trustedDetectionReportAlreadySent, upvalueScans
            ) and closureIntegrityOk
            closureIntegrityOk = restoreNamedUpvalue(
                trustedBanPlayerBody,
                'BanPlayer',
                'trustedDetectionReportAlreadySent',
                trustedDetectionReportAlreadySent,
                upvalueScans
            ) and closureIntegrityOk
            closureIntegrityOk = restoreNamedUpvalue(
                trustedBanPlayerBody, 'BanPlayer', 'clientFullyInitialized', trustedClientFullyInitialized, upvalueScans
            ) and closureIntegrityOk
            closureIntegrityOk = restoreNamedUpvalue(
                trustedBanPlayerBody,
                'BanPlayer',
                'trustedClientFullyInitialized',
                trustedClientFullyInitialized,
                upvalueScans
            ) and closureIntegrityOk
            closureIntegrityOk = restoreNamedUpvalue(
                trustedBanPlayerBody, 'BanPlayer', 'detectionConfigRevision', trustedDetectionConfigRevision, upvalueScans
            ) and closureIntegrityOk
            closureIntegrityOk = restoreNamedUpvalue(
                trustedBanPlayerBody,
                'BanPlayer',
                'trustedDetectionConfigRevision',
                trustedDetectionConfigRevision,
                upvalueScans
            ) and closureIntegrityOk
        else
            closureIntegrityOk = restoreNamedUpvalue(
                trustedIsEnabledBody, 'IsEnabled', 'detectionConfig', trustedDetectionConfig, upvalueScans
            ) and closureIntegrityOk
            closureIntegrityOk = restoreNamedUpvalue(
                trustedIsEnabledBody,
                'IsEnabled',
                'trustedDetectionConfig',
                trustedSessionState.detectionConfig,
                upvalueScans
            ) and closureIntegrityOk
            closureIntegrityOk = restoreNamedUpvalue(
                trustedIsEnabledBody,
                'IsEnabled',
                'trustedDetectionConfigSnapshot',
                trustedSessionState.detectionConfigSnapshot,
                upvalueScans
            ) and closureIntegrityOk
            closureIntegrityOk = restoreNamedUpvalue(
                trustedIsEnabledBody, 'IsEnabled', 'clientFullyInitialized', trustedClientFullyInitialized, upvalueScans
            ) and closureIntegrityOk
            closureIntegrityOk = restoreNamedUpvalue(
                trustedIsEnabledBody,
                'IsEnabled',
                'trustedClientFullyInitialized',
                trustedClientFullyInitialized,
                upvalueScans
            ) and closureIntegrityOk
            closureIntegrityOk = restoreNamedUpvalue(
                trustedSecureSend,
                'secureSend',
                'transportSessionId',
                trustedSessionState.transportSessionId,
                upvalueScans
            ) and closureIntegrityOk
            closureIntegrityOk = restoreNamedUpvalue(
                trustedSecureSend,
                'secureSend',
                'transportEpoch',
                trustedSessionState.transportEpoch,
                upvalueScans
            ) and closureIntegrityOk
            closureIntegrityOk = restoreNamedUpvalue(
                heartbeatTamperReason,
                'heartbeatTamperReason',
                'sessionToken',
                trustedSessionState.token,
                upvalueScans
            ) and closureIntegrityOk
        end
        return closureIntegrityOk
    end

    if part == 3 then
        for key, expected in Trusted.next, trustedDetectionConfigSnapshot do
            if Trusted.rawget(trustedDetectionConfig, key) ~= expected then
                Trusted.rawset(trustedDetectionConfig, key, expected)
                if reportTamper then reportTamper('detection-config-upvalue', Trusted.tostring(key)) end
            end
        end
        for key in Trusted.next, trustedDetectionConfig do
            if Trusted.rawget(trustedDetectionConfigSnapshot, key) == nil then
                Trusted.rawset(trustedDetectionConfig, key, nil)
                if reportTamper then reportTamper('detection-config-upvalue', Trusted.tostring(key)) end
            end
        end
        return closureIntegrityOk
    end

    local executionContextOk = verifySecurityCoroutineContext('wails-watchdog')
    if Trusted.type(Trusted.debug.getupvalue) == 'function' then
        for i = 1, #publicClosureBaselines do
            local closure = publicClosureBaselines[i]
            for index, expected in Trusted.next, closure.upvalues do
                local readOk, currentName, currentValue =
                    Trusted.pcall(Trusted.debug.getupvalue, closure.fn, index)
                if not readOk or currentName ~= expected.name or currentValue ~= expected.value then
                    if reportTamper then
                        local context = expected.name == '_ENV'
                            and 'critical-closure-environment'
                            or 'public-closure-upvalue'
                        reportTamper(context, closure.label .. '.' .. Trusted.tostring(expected.name))
                    end
                    local repairOk = false
                    if readOk
                        and currentName == expected.name
                        and Trusted.type(Trusted.debug.setupvalue) == 'function'
                    then
                        repairOk = Trusted.pcall(Trusted.debug.setupvalue, closure.fn, index, expected.value)
                        local verifyOk, verifyName, verifyValue =
                            Trusted.pcall(Trusted.debug.getupvalue, closure.fn, index)
                        repairOk = repairOk
                            and verifyOk
                            and verifyName == expected.name
                            and verifyValue == expected.value
                    end
                    if not repairOk then closureIntegrityOk = false end
                end
            end
        end
    end

    local hookOk = clearCurrentDebugHook('wails-watchdog')
    return executionContextOk and hookOk and closureIntegrityOk
end

local webrtcBrowserCapability = nil
local webrtcBrowserCandidate = nil
local webrtcBrowserChallenge = nil
local webrtcBrowserChallengeCounter = 0

local function sendWebrtcNuiMessage(message)
    if Trusted.type(webrtcBrowserCapability) ~= 'string' or Trusted.type(message) ~= 'table' then
        return false
    end
    message.browserCapability = webrtcBrowserCapability
    return internalSendNUIMessage(message)
end

internalRegisterNetEvent(AUTHORITATIVE_CLIENT_EVENTS.gameplayProofUpdate)
internalAddEventHandler(AUTHORITATIVE_CLIENT_EVENTS.gameplayProofUpdate, function(token, revision, enabled)
    if not isAuthoritativeServerEvent('gameplay-proof-update') or token ~= sessionToken then return end
    if not isValidPolicyRevision(revision) or Trusted.type(enabled) ~= 'boolean' then
        Trusted.ReportClientProtocolFailure('invalid-gameplay-proof')
        return
    end
    if revision < gameplayProofRevision then return end
    if revision == gameplayProofRevision and enabled ~= gameplayProofEnabled then
        Trusted.ReportClientProtocolFailure('gameplay-proof-revision-collision')
        return
    end
    gameplayProofEnabled = enabled
    trustedGameplayProofEnabled = enabled
    gameplayProofRevision = revision
    trustedGameplayProofRevision = revision
    if Trusted.type(webrtcBrowserCapability) == 'string' then
        sendWebrtcNuiMessage({ type = 'gameplay_proof_config', data = { enabled = enabled } })
    end
end)

local function issueWebrtcBrowserChallenge(candidate)
    if transportBrowserReady ~= true
        or Trusted.type(transportBrowserCapability) ~= 'string'
        or Trusted.type(sessionToken) ~= 'string'
        or Trusted.type(transportSessionId) ~= 'string'
        or Trusted.type(transportEpoch) ~= 'number'
    then
        return false
    end
    local now = readClientTimer()
    if Trusted.type(webrtcBrowserChallenge) == 'table' then
        local age = (now - webrtcBrowserChallenge.issuedAt) % 4294967296
        if age <= 2000 and webrtcBrowserCandidate ~= candidate then return false end
    end
    webrtcBrowserChallengeCounter = webrtcBrowserChallengeCounter + 1
    webrtcBrowserCandidate = candidate
    local challengeValue = Trusted.string.format(
        '%s:%d:%s:%s:%s:%d',
        transportSessionId,
        transportEpoch,
        sessionToken,
        transportBrowserCapability,
        candidate,
        webrtcBrowserChallengeCounter
    )
    webrtcBrowserChallenge = {
        value = challengeValue,
        issuedAt = now,
        attempts = 0,
        sessionId = transportSessionId,
        epoch = transportEpoch,
    }
    internalSendNUIMessage({
        type = 'webrtc_capability_challenge',
        browserCapability = candidate,
        data = { challenge = challengeValue },
    })
    return true
end

internalRegisterNUICallback('webrtc_browser_ready', function(data, cb)
    if Trusted.type(data) ~= 'table'
        or Trusted.type(data.browserCapability) ~= 'string'
        or #data.browserCapability ~= 64
        or not Trusted.string.match(data.browserCapability, '^[0-9a-f]+$')
    then
        cb({ success = false, error = 'invalid_browser_capability' })
        return
    end
    if not issueWebrtcBrowserChallenge(data.browserCapability) then
        cb({ success = false, error = 'transport_browser_pending' })
        return
    end
    cb({ success = true, challengePosted = true })
end)

internalRegisterNUICallback('webrtc_browser_confirm', function(data, cb)
    local challenge = webrtcBrowserChallenge
    local challengeAge = Trusted.type(challenge) == 'table'
        and (readClientTimer() - challenge.issuedAt) % 4294967296 or 4294967295
    if Trusted.type(data) ~= 'table' or Trusted.type(challenge) ~= 'table'
        or data.browserCapability ~= webrtcBrowserCandidate
        or Trusted.type(data.challenge) ~= 'string'
        or data.challenge ~= challenge.value
        or challengeAge > 2000
        or challenge.sessionId ~= transportSessionId
        or challenge.epoch ~= transportEpoch
        or challenge.attempts >= 3
    then
        if Trusted.type(challenge) == 'table' then
            challenge.attempts = challenge.attempts + 1
            if challenge.attempts >= 3 or challengeAge > 2000 then
                webrtcBrowserCandidate = nil
                webrtcBrowserChallenge = nil
            end
        end
        cb({ success = false, error = 'invalid_browser_challenge' })
        return
    end
    webrtcBrowserCapability = webrtcBrowserCandidate
    webrtcBrowserCandidate = nil
    webrtcBrowserChallenge = nil
    cb({ success = true })
end)

internalRegisterNUICallback('webrtc_event', function(data, cb)
    if Trusted.type(data) ~= 'table'
        or Trusted.type(webrtcBrowserCapability) ~= 'string'
        or data.browserCapability ~= webrtcBrowserCapability
        or Trusted.type(data.eventType) ~= 'string'
        or #data.eventType < 1
        or #data.eventType > 64
        or Trusted.type(data.data) ~= 'table'
    then
        cb({ success = false, error = 'invalid_payload' })
        return
    end
    local sent = secureSend('webrtc_client_event', { eventType = data.eventType, data = data.data }, 'normal')
    cb(sent and { success = true } or { success = false, error = 'transport_unavailable' })
end)

internalRegisterNUICallback('evidence_dev_log', function(data, cb)
    if Trusted.type(data) ~= 'table'
        or Trusted.type(webrtcBrowserCapability) ~= 'string'
        or data.browserCapability ~= webrtcBrowserCapability
        or Trusted.type(data.message) ~= 'string'
        or #data.message < 1
        or #data.message > 480
    then
        cb({ success = false, error = 'invalid_payload' })
        return
    end
    local message = Trusted.string.gsub(data.message, '[%z\r\n]', ' ')
    queueLiveStateDevLog('dev', 'evidence: ' .. message)
    cb({ success = true })
end)

internalRegisterNUICallback('evidence_upload', function(data, cb)
    local isCaptureAbort = Trusted.type(data) == 'table' and data.phase == 'abort'
    if not gameplayProofEnabled and not isCaptureAbort then
        cb({ success = false, error = 'gameplay_proof_disabled' })
        return
    end
    if not sessionToken then
        cb({ success = false, error = 'no_session_token' })
        return
    end
    if Trusted.type(data) ~= 'table'
        or Trusted.type(webrtcBrowserCapability) ~= 'string'
        or data.browserCapability ~= webrtcBrowserCapability
        or Trusted.type(data.sendReceipt) ~= 'string'
        or #data.sendReceipt ~= 32
        or Trusted.string.match(data.sendReceipt, '^[0-9a-f]+$') == nil
    then
        cb({ success = false, error = 'invalid_payload' })
        return
    end
    local payload = {
        captureId = data.captureId,
        phase = data.phase,
        mimeType = data.mimeType,
        chunkIndex = data.chunkIndex,
        chunkBase64 = data.chunkBase64,
        totalChunks = data.totalChunks,
        failureCode = data.failureCode,
    }
    local sent = secureSend('evidence_upload', payload, 'bulk', nil, data.sendReceipt, 'latent')
    cb(sent and { success = true } or { success = false, error = 'transport_unavailable' })
end)

secureControlHandlers.evidence_upload_ack = function(data)
    if Trusted.type(data.captureId) ~= 'string'
        or #data.captureId > 128
        or Trusted.string.match(data.captureId, '^%d+%-%d+%-%d+$') == nil
        or Trusted.type(data.nextChunk) ~= 'number'
        or data.nextChunk ~= Trusted.math.floor(data.nextChunk)
        or data.nextChunk < 0
        or data.nextChunk > 256
    then
        return false, 'invalid_evidence_upload_ack'
    end
    return sendWebrtcNuiMessage({
        type = 'evidence_upload_ack',
        data = {
            captureId = data.captureId,
            nextChunk = data.nextChunk,
        },
    })
end

secureControlHandlers.evidence_capture = function(data)
    if not gameplayProofEnabled then return false, 'gameplay_proof_disabled' end
    if Trusted.type(data.captureId) ~= 'string' or #data.captureId > 128 then return false, 'invalid_capture_id' end
    return sendWebrtcNuiMessage({ type = 'capture_evidence', data = { captureId = data.captureId } })
end

-- Own closure: keeps the chunk's 200-locals budget untouched.
;(function()
    Trusted.screenshot = { pendingNonce = nil }
    local JPEG_BASE64_MAX = 54616 -- same limit as ingress.js KIND_LIMITS.screenshot

    secureControlHandlers.screenshot_request = function(data)
        local nonce = data.nonce
        if Trusted.type(nonce) ~= 'string'
            or #nonce ~= 32
            or Trusted.string.match(nonce, '^[0-9a-f]+$') == nil
        then
            return false, 'invalid_screenshot_request'
        end
        Trusted.screenshot.pendingNonce = nonce
        return sendWebrtcNuiMessage({ type = 'capture_screenshot', data = { nonce = nonce } })
    end

    internalRegisterNUICallback('screenshot_result', function(data, cb)
        if Trusted.type(data) ~= 'table'
            or Trusted.type(webrtcBrowserCapability) ~= 'string'
            or data.browserCapability ~= webrtcBrowserCapability
            or Trusted.type(data.nonce) ~= 'string'
            or data.nonce ~= Trusted.screenshot.pendingNonce
        then
            cb({ success = false, error = 'invalid_payload' })
            return
        end
        Trusted.screenshot.pendingNonce = nil

        local payload = { nonce = data.nonce, ok = data.ok == true }
        if payload.ok then
            if Trusted.type(data.jpeg) ~= 'string'
                or #data.jpeg < 16
                or #data.jpeg > JPEG_BASE64_MAX
                or Trusted.string.find(data.jpeg, '[^A-Za-z0-9+/=]') ~= nil
            then
                cb({ success = false, error = 'invalid_image' })
                return
            end
            payload.jpeg = data.jpeg
        else
            payload.reason = data.reason == 'error' and 'error' or 'blank'
        end
        local sent = secureSend('screenshot', payload, 'bulk', nil, nil, 'latent')
        cb(sent and { success = true } or { success = false, error = 'transport_unavailable' })
    end)
end)()

secureControlHandlers.webrtc_start_stream = function(data)
    return sendWebrtcNuiMessage({ type = 'start_stream', data = {
        streamId = data.streamId,
        iceServers = data.iceServers,
        probeId = data.probeId,
    } })
end

secureControlHandlers.webrtc_offer = function(data)
    return sendWebrtcNuiMessage({ type = 'webrtc_offer', data = { offer = data.offer, streamId = data.streamId } })
end

secureControlHandlers.webrtc_ice_candidate = function(data)
    return sendWebrtcNuiMessage({ type = 'webrtc_ice_candidate', data = { candidate = data.candidate, streamId = data.streamId } })
end

secureControlHandlers.webrtc_stop_stream = function(data)
    return sendWebrtcNuiMessage({ type = 'stop_stream', data = { streamId = data.streamId } })
end

secureControlHandlers.session_gate = function(data)
    if data.phase ~= 'loading' and data.phase ~= 'admitted' and data.phase ~= 'hidden' then
        return false, 'invalid_phase'
    end
    if data.admitted == true and trustedSessionState.sessionAdmittedAt == 0 then
        local timerOk, admittedAt = Trusted.pcall(privatePinnedNative('GetGameTimer'))
        if timerOk and Trusted.type(admittedAt) == 'number' then
            trustedSessionState.sessionAdmittedAt = admittedAt % 4294967296
        end
    end
    return internalSendNUIMessage({ type = 'wails_session_toast', phase = data.phase })
end

secureControlHandlers.admin_message = function(data)
    if Trusted.type(data.sender) ~= 'string'
        or #data.sender < 1
        or #data.sender > 64
        or Trusted.string.find(data.sender, '[%c]')
        or Trusted.string.find(data.sender, '%S') == nil
    then
        return false, 'invalid_sender'
    end
    if Trusted.type(data.message) ~= 'string'
        or #data.message < 1
        or #data.message > 300
        or Trusted.string.find(data.message, '[%c]')
        or Trusted.string.find(data.message, '%S') == nil
    then
        return false, 'invalid_message'
    end
    return internalSendNUIMessage({
        type = 'wails_admin_message',
        sender = data.sender,
        message = data.message,
    })
end

secureControlHandlers.ban_notify = function(data)
    if data.action ~= 'ban' and data.action ~= 'kick' then return false, 'invalid_action' end
    if Trusted.type(data.player) ~= 'string'
        or #data.player < 1
        or #data.player > 256
        or Trusted.string.find(data.player, '[%c]')
        or Trusted.string.find(data.player, '%S') == nil
    then
        return false, 'invalid_player'
    end
    if Trusted.type(data.reason) ~= 'string'
        or #data.reason < 1
        or #data.reason > 256
        or Trusted.string.find(data.reason, '[%c]')
        or Trusted.string.find(data.reason, '%S') == nil
    then
        return false, 'invalid_reason'
    end
    if Trusted.type(data.occurredAt) ~= 'number'
        or data.occurredAt ~= Trusted.math.floor(data.occurredAt)
        or data.occurredAt < 0
        or data.occurredAt > 4102444800
    then
        return false, 'invalid_occurred_at'
    end
    return internalSendNUIMessage({
        type = 'wails_ban_notify',
        action = data.action,
        player = data.player,
        reason = data.reason,
        occurredAt = data.occurredAt,
    })
end

secureControlHandlers.vehicle_lock_result = function(data)
    if Trusted.type(data.netId) ~= 'number' or data.netId ~= Trusted.math.floor(data.netId) or data.netId <= 0 then
        return false, 'invalid_net_id'
    end
    if Trusted.type(data.ok) ~= 'boolean' then return false, 'invalid_ok' end
    return true
end

do
    local R = { secret = nil, seed = nil }
    function Trusted.validRoutingEnvelope(envelope)
        if envelope == nil then return true end
        if Trusted.type(envelope) ~= 'table' then return false end
        local secret, seed = envelope.secret, envelope.seed
        if Trusted.type(secret) ~= 'string' or #secret ~= 32
            or Trusted.string.match(secret, '^[0-9a-f]+$') == nil
        then
            return false
        end
        if seed ~= nil and (Trusted.type(seed) ~= 'string' or #seed ~= 64
            or Trusted.string.match(seed, '^[0-9a-f]+$') == nil)
        then
            return false
        end
        return true
    end
    function Trusted.storeRoutingEnvelope(envelope)
        if Trusted.type(envelope) == 'table' then
            R.secret, R.seed = envelope.secret, envelope.seed
        end
    end
    function Trusted.sendRoutingAck()
        if R.secret ~= nil then secureSend('routing_secret_ack', { secret = R.secret }, 'critical') end
    end
    if Trusted.registerInstalledActionExport then
        Trusted.registerInstalledActionExport('GetRoutingSecret', function()
            if R.secret == nil or Trusted.managedObservationResource(false) == nil then return nil end
            return R.secret
        end)
        Trusted.registerInstalledActionExport('GetRoutingSeed', function()
            if R.seed == nil or Trusted.managedObservationResource(false) == nil then return nil end
            return R.seed
        end)
    end
end

do
    local H = {
        DURATION_MS = 10000,
        FADE_OUT_MS = 1800,
        active = nil,
    }
    function H.native(name, fallback, ...)
        local fn = protectedDynamicFunctions[name]
        if Trusted.type(fn) ~= 'function' then return fallback end
        local ok, value = Trusted.pcall(fn, ...)
        if not ok then return fallback end
        return value
    end
    H.CLOWN_MODEL = H.native('GetHashKey', 0, 's_m_y_clown_01')
    function H.createTexture()
        if Trusted.type(privatePinnedNative('CreateRuntimeTxd')) == 'function' then
            H.txd = privatePinnedNative('CreateRuntimeTxd')('wails_ban_hologram')
        end
        H.texture = nil
        if H.txd and H.logoFileReady() then
            local texture = H.native('CreateRuntimeTextureFromImage', nil, H.txd, 'logo', 'web/logo.png')
            if texture ~= nil and texture ~= 0 and texture ~= false then H.texture = texture end
        end
    end

    function H.logoFileReady()
        local nameOk, ownName = Trusted.pcall(protectedDynamicFunctions.GetCurrentResourceName)
        if not nameOk or Trusted.type(ownName) ~= 'string' or ownName == '' then return false end
        local readOk, content = Trusted.pcall(protectedDynamicFunctions.LoadResourceFile, ownName, 'web/logo.png')
        return readOk and Trusted.type(content) == 'string' and #content > 8
            and Trusted.string.sub(content, 1, 4) == '\137PNG'
    end

    function H.isFiniteCoordinate(value)
        return Trusted.type(value) == 'number' and value == value and Trusted.math.abs(value) < Trusted.math.huge
    end

    function H.worldToScreen(x, y, z)
        local ok, onScreen, sx, sy = Trusted.pcall(privatePinnedNative('World3dToScreen2d'), x, y, z)
        if not ok or (onScreen ~= true and onScreen ~= 1) then return nil end
        if Trusted.type(sx) ~= 'number' or Trusted.type(sy) ~= 'number' then return nil end
        return sx, sy
    end

    function H.deleteClown()
        local active = H.active
        if active and active.clownPed and H.native('DoesEntityExist', false, active.clownPed) then
            if Trusted.type(privatePinnedNative('DeleteEntity')) == 'function' then
                privatePinnedNative('DeleteEntity')(active.clownPed)
            end
        end
    end

    function H.spawnClown(x, y, z)
        H.native('RequestModel', nil, H.CLOWN_MODEL)
        local attempts = 0
        while not H.native('HasModelLoaded', false, H.CLOWN_MODEL) and attempts < 100 do
            Trusted.Citizen.Wait(10)
            attempts = attempts + 1
        end
        if not H.native('HasModelLoaded', false, H.CLOWN_MODEL) then return nil end
        if Trusted.type(privatePinnedNative('CreatePed')) ~= 'function' then return nil end
        local ped = privatePinnedNative('CreatePed')(4, H.CLOWN_MODEL, x, y, z - 1.4, 0.0, false, false)
        if Trusted.type(ped) ~= 'number' or ped == 0 then return nil end
        if Trusted.type(privatePinnedNative('SetEntityInvincible')) == 'function' then
            privatePinnedNative('SetEntityInvincible')(ped, true)
        end
        H.native('SetBlockingOfNonTemporaryEvents', nil, ped, true)
        if Trusted.type(privatePinnedNative('SetEntityCollision')) == 'function' then
            privatePinnedNative('SetEntityCollision')(ped, false, false)
        end
        if Trusted.type(privatePinnedNative('FreezeEntityPosition')) == 'function' then
            privatePinnedNative('FreezeEntityPosition')(ped, true)
        end
        H.native('TaskStartScenarioInPlace', nil, ped, 'WORLD_HUMAN_STAND_IMPATIENT', 0, true)
        H.native('SetModelAsNoLongerNeeded', nil, H.CLOWN_MODEL)
        return ped
    end

    function H.drawLogo(x, y, z, size, r, g, b, a)
        if not H.texture then return end
        local sx, sy = H.worldToScreen(x, y, z)
        if not sx then return end
        local resOk, resX, resY = Trusted.pcall(privatePinnedNative('GetActiveScreenResolution'))
        if not resOk or Trusted.type(resX) ~= 'number' or Trusted.type(resY) ~= 'number' or resY == 0 then
            return
        end
        H.native('DrawSprite', nil, 'wails_ban_hologram', 'logo', sx, sy, size, size * (resX / resY), 0.0, r, g, b, a)
    end

    function H.drawText3D(x, y, z, text, scale, r, g, b, a)
        local sx, sy = H.worldToScreen(x, y, z)
        if not sx then return end
        H.native('SetTextScale', nil, scale, scale)
        H.native('SetTextFont', nil, 4)
        H.native('SetTextProportional', nil, true)
        H.native('SetTextColour', nil, r, g, b, a)
        H.native('SetTextDropshadow', nil, 0, 0, 0, 0, 255)
        H.native('SetTextEdge', nil, 2, 0, 0, 0, 150)
        H.native('SetTextEntry', nil, 'STRING')
        H.native('SetTextCentre', nil, true)
        H.native('AddTextComponentString', nil, text)
        H.native('DrawText', nil, sx, sy)
    end

    function H.drawRing(x, y, z, radius, r, g, b, a)
        H.native('DrawMarker', nil, 1, x, y, z, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0,
            radius, radius, 0.06, r, g, b, a, false, true, 2, true, nil, nil, false)
    end

    secureControlHandlers.ban_hologram = function(data)
        if not H.isFiniteCoordinate(data.x) or not H.isFiniteCoordinate(data.y) or not H.isFiniteCoordinate(data.z) then
            return false, 'invalid_position'
        end
        H.pendingPosition = { x = data.x, y = data.y, z = data.z }
        return true
    end

    threadRuntime.create(function()
        H.createTexture()
        while true do
            if H.pendingPosition then
                local pos = H.pendingPosition
                H.pendingPosition = nil
                H.deleteClown()
                local now = privatePinnedNative('GetGameTimer')()
                H.active = { x = pos.x, y = pos.y, z = pos.z, expiresAt = now + H.DURATION_MS, clownPed = nil }
                H.active.clownPed = H.spawnClown(pos.x, pos.y, pos.z)
            end
            if H.active then
                Trusted.Citizen.Wait(0)
                local now = privatePinnedNative('GetGameTimer')()
                if now >= H.active.expiresAt then
                    H.deleteClown()
                    H.active = nil
                else
                    local x, y, z = H.active.x, H.active.y, H.active.z
                    local remaining = H.active.expiresAt - now
                    local fade = remaining < H.FADE_OUT_MS and (remaining / H.FADE_OUT_MS) or 1.0
                    local clownAlpha = Trusted.math.floor(230 * fade)
                    local baseZ = z - 0.9
                    local beamHeight = 1.4
                    local scanT1 = (now % 1400) / 1400
                    local scanT2 = (scanT1 + 0.5) % 1.0
                    local scanAlpha1 = Trusted.math.floor(Trusted.math.sin(scanT1 * Trusted.math.pi) * 180 * fade)
                    local scanAlpha2 = Trusted.math.floor(Trusted.math.sin(scanT2 * Trusted.math.pi) * 180 * fade)
                    H.drawRing(x, y, baseZ + scanT1 * beamHeight, 1.0, 120, 240, 255, scanAlpha1)
                    H.drawRing(x, y, baseZ + scanT2 * beamHeight, 1.0, 120, 240, 255, scanAlpha2)
                    if H.active.clownPed and H.native('DoesEntityExist', false, H.active.clownPed) then
                        if Trusted.type(privatePinnedNative('SetEntityAlpha')) == 'function' then
                            privatePinnedNative('SetEntityAlpha')(H.active.clownPed, clownAlpha, false)
                        end
                    end
                    H.drawLogo(x, y, z + 1.75, 0.18, 80, 220, 255, Trusted.math.floor(235 * fade))
                    H.drawText3D(x, y, z + 1.5, '[WAILS-AC]', 0.4, 255, 60, 60, Trusted.math.floor(235 * fade))
                    H.drawText3D(
                        x, y, z + 1.3, 'This Player was banned by our anticheat system',
                        0.3, 210, 240, 255, Trusted.math.floor(220 * fade)
                    )
                end
            else
                Trusted.Citizen.Wait(400)
            end
        end
    end)
end

do
    local E = {
        enabled = false,
        MARGIN = 0.12,
        CHECK_EVERY = 7,
        ROSTER_MS = 1000,
        GATE_MS = 500,
        LOOP_WAIT_MS = 3,
        IDLE_WAIT_MS = 1000,
        MAX_PEDS = 256,
        FAULT_LIMIT = 20,
        FAULT_WINDOW_MS = 10000,
        errorWindowAt = 0,
        OCCLUDED = 1, INVISIBLE = 2, OFFSCREEN = 3,
        list = {}, ids = {}, reasons = {}, toHide = {},
        hideCount = 0, frames = 0, errors = 0,
        rosterAt = 0, gateAt = 0, statsAt = 0,
        suspended = true, faulted = false, bound = false,
        polls = 0, offscreenPolls = 0, hides = 0,
    }

    function E.native(name, fallback, ...)
        local fn = protectedDynamicFunctions[name]
        if Trusted.type(fn) ~= 'function' then return fallback end
        local ok, value = Trusted.pcall(fn, ...)
        if not ok then return fallback end
        return value
    end

    function E.isTrue(value) return value == true or value == 1 end
    function E.isFalse(value) return value == false or value == 0 end

    function E.elapsed(now, since)
        return (now - since) % 4294967296
    end

    function E.bind()
        local names = {
            'GetActivePlayers', 'GetPlayerPed', 'PlayerId', 'IsEntityOccluded', 'IsEntityVisible',
            'GetScreenCoordFromWorldCoord', 'GetGameTimer',
        }
        for i = 1, #names do
            if Trusted.type(privatePinnedNative(names[i])) ~= 'function' then return false end
        end
        if Trusted.type(privatePinnedNative('SetEntityCoords')) ~= 'function' then return false end
        E.fnActivePlayers = privatePinnedNative('GetActivePlayers')
        E.fnPlayerPed = privatePinnedNative('GetPlayerPed')
        E.fnPlayerId = privatePinnedNative('PlayerId')
        E.fnOccluded = privatePinnedNative('IsEntityOccluded')
        E.fnVisible = privatePinnedNative('IsEntityVisible')
        E.fnScreen = privatePinnedNative('GetScreenCoordFromWorldCoord')
        E.fnNetCoords = privatePinnedNative('NetworkGetPlayerCoords')
        if Trusted.type(E.fnNetCoords) ~= 'function' then E.fnNetCoords = nil end
        return true
    end

    function E.isSuspended()
        if trustedSessionState.sessionAdmittedAt == 0 then return true end
        if E.isTrue(E.native('NetworkIsInSpectatorMode', false)) then return true end
        if E.isTrue(E.native('IsCutscenePlaying', false)) then return true end
        if E.isTrue(E.native('IsPlayerSwitchInProgress', false)) then return true end
        return false
    end

    function E.onScreen(id)
        local fnNet = E.fnNetCoords
        if not fnNet then return true end
        local coords = fnNet(id)
        if coords == nil then return true end
        local x, y, z = coords.x, coords.y, coords.z
        if Trusted.type(x) ~= 'number' or Trusted.type(y) ~= 'number' or Trusted.type(z) ~= 'number' then
            return true
        end
        if x == 0.0 and y == 0.0 and z == 0.0 then return true end
        local ret, sx, sy = E.fnScreen(x, y, z)
        if not E.isTrue(ret) then return false end
        if Trusted.type(sx) ~= 'number' or Trusted.type(sy) ~= 'number' then return true end
        local margin = E.MARGIN
        return sx > -margin and sx < 1.0 + margin and sy > -margin and sy < 1.0 + margin
    end

    function E.refreshRoster()
        local players = E.fnActivePlayers()
        if Trusted.type(players) ~= 'table' then return end
        local myId = E.fnPlayerId()
        local list, ids, reasons = {}, {}, {}
        for i = 1, #players do
            local id = players[i]
            if id ~= myId and #list < E.MAX_PEDS then
                local ped = E.fnPlayerPed(id)
                if Trusted.type(ped) == 'number' and ped ~= 0 then
                    list[#list + 1] = ped
                    ids[#ids + 1] = id
                    reasons[ped] = E.reasons[ped]
                end
            end
        end
        E.list, E.ids, E.reasons = list, ids, reasons
    end

    function E.sweep()
        local list, ids, reasons, toHide = E.list, E.ids, E.reasons, E.toHide
        local frames, every = E.frames, E.CHECK_EVERY
        local fnOccluded, fnVisible = E.fnOccluded, E.fnVisible
        local isTrue, isFalse = E.isTrue, E.isFalse
        local hideCount = 0
        for i = 1, #list do
            local ped = list[i]
            local reason = reasons[ped]
            local poll = (frames + i) % every == 0
            local skip = false

            if E.fnNetCoords and poll then
                E.polls = E.polls + 1
                if not E.onScreen(ids[i]) then
                    reasons[ped] = E.OFFSCREEN
                    E.offscreenPolls = E.offscreenPolls + 1
                    skip = true
                elseif reason == E.OFFSCREEN then
                    reason = nil
                end
            elseif reason == E.OFFSCREEN then
                skip = true
            end

            if not skip and (reason ~= nil or poll) then
                local hide = false
                if reason == E.INVISIBLE then
                    if isFalse(fnVisible(ped)) then
                        hide = true
                    elseif isTrue(fnOccluded(ped)) then
                        hide, reason = true, E.OCCLUDED
                    else
                        reason = nil
                    end
                else
                    if isTrue(fnOccluded(ped)) then
                        hide, reason = true, E.OCCLUDED
                    elseif isFalse(fnVisible(ped)) then
                        hide, reason = true, E.INVISIBLE
                    else
                        reason = nil
                    end
                end
                reasons[ped] = reason
                if hide then
                    hideCount = hideCount + 1
                    toHide[hideCount] = ped
                end
            end
        end
        E.hideCount = hideCount
    end

    function E.clearState()
        E.list, E.ids, E.reasons = {}, {}, {}
        E.hideCount = 0
        E.rosterAt = 0
    end

    Trusted.IsAntiEspHidden = function(ped)
        local reason = E.reasons[ped]
        return reason == E.OCCLUDED or reason == E.INVISIBLE
    end

    secureControlHandlers.anti_esp = function(data)
        if Trusted.type(data.enabled) ~= 'boolean' then return false, 'invalid_enabled' end
        E.enabled = data.enabled
        if not data.enabled then E.faulted = false end
        return true
    end

    threadRuntime.create(function()
        E.bound = E.bind()
        while true do
            if not E.enabled or not E.bound or E.faulted then
                if #E.list > 0 then E.clearState() end
                Trusted.Citizen.Wait(E.IDLE_WAIT_MS)
            else
                local now = privatePinnedNative('GetGameTimer')()
                if E.elapsed(now, E.gateAt) >= E.GATE_MS then
                    E.gateAt = now
                    E.suspended = E.isSuspended()
                end
                if E.suspended then
                    if #E.list > 0 then E.clearState() end
                    Trusted.Citizen.Wait(250)
                else
                    if E.elapsed(now, E.rosterAt) >= E.ROSTER_MS then
                        E.rosterAt = now
                        Trusted.pcall(E.refreshRoster)
                    end
                    if #E.list == 0 then
                        Trusted.Citizen.Wait(500)
                    else
                        E.hideCount = 0
                        if not Trusted.pcall(E.sweep) then
                            E.hideCount = 0
                            if E.elapsed(now, E.errorWindowAt) > E.FAULT_WINDOW_MS then
                                E.errorWindowAt, E.errors = now, 0
                            end
                            E.errors = E.errors + 1
                            if E.errors >= E.FAULT_LIMIT then
                                E.faulted = true
                                Trusted.devLog('anti-esp: stopped after repeated sweep errors')
                            end
                        end
                        for i = 1, E.hideCount do
                            -- literal call on its own line, the native exec guard reads this line. dont wrap it in a pcall
                            privatePinnedNative('SetEntityCoords')(E.toHide[i], 0.0, 0.0, 0.0, false, false, false, false)
                        end
                        E.hides = E.hides + E.hideCount
                        E.hideCount = 0
                        E.frames = E.frames + 1

                        if E.statsAt == 0 then E.statsAt = now end
                        if clientDevMode and E.elapsed(now, E.statsAt) >= 5000 then
                            local secs = E.elapsed(now, E.statsAt) / 1000
                            E.statsAt = now
                            Trusted.devLog(Trusted.string.format(
                                'anti-esp: peds=%d hides/s=%.0f passes/s=%.0f offscreen=%.0f%% gate=%s',
                                #E.list, E.hides / secs, E.frames / secs,
                                E.offscreenPolls * 100 / Trusted.math.max(E.polls, 1),
                                E.fnNetCoords and 'on' or 'off'
                            ))
                            E.hides, E.frames, E.polls, E.offscreenPolls = 0, 0, 0, 0
                        end
                        Trusted.Citizen.Wait(E.LOOP_WAIT_MS)
                    end
                end
            end
        end
    end)
end

do
    local V = { pendingHealth = nil }
    secureControlHandlers.victim_restore = function(data)
        local health = data.health
        if Trusted.type(health) ~= 'number' or health ~= Trusted.math.floor(health) or health < 101 or health > 200 then
            return false, 'invalid_health'
        end
        V.pendingHealth = health
        return true
    end
    threadRuntime.create(function()
        while true do
            if V.pendingHealth then
                local health = V.pendingHealth
                V.pendingHealth = nil
                local ped = privatePinnedNative('PlayerPedId')()
                if Trusted.type(privatePinnedNative('SetEntityHealth')) == 'function' then
                    privatePinnedNative('SetEntityHealth')(ped, health)
                end
            end
            Trusted.Citizen.Wait(1000)
        end
    end)
end

-- In-game admin panel (F10). The server decides who may open it and checks every request; this block
-- only moves messages between the encrypted control channel and the NUI page, holds the NUI focus and
-- runs spectate, whose natives must stay in this registered thread.
do
    local G = {
        open = false,
        focus = false,
        toggle = false,
        waitingSince = nil,
        pendingState = nil,
        token = nil,
        keepaliveAt = 0,
        spec = nil,
        specStart = nil,
        specStop = false,
        back = nil,
        specMoveAt = 0,
        SPEC_FAR = 100.0,
        OPS = {
            keepalive = true, roster = true, query = true, action = true, shots = true,
            stream_start = true, stream_offer = true, stream_ice = true, stream_stop = true,
        },
    }

    function G.read(name, fallback, ...)
        local fn = protectedDynamicFunctions[name]
        if Trusted.type(fn) ~= 'function' then return fallback end
        local ok, value = Trusted.pcall(fn, ...)
        if not ok then return fallback end
        return value
    end

    function G.toNui(data)
        return internalSendNUIMessage({ type = 'wails_ingame', token = G.token, data = data })
    end

    function G.newToken()
        local parts = {}
        for index = 1, 4 do parts[index] = Trusted.string.format('%08x', Trusted.math.random(0, 0x7fffffff)) end
        return Trusted.table.concat(parts)
    end

    function G.send(payload, priority)
        return secureSend('ingame_admin', payload, priority or 'critical')
    end

    function G.closeLocal()
        G.open = false
        G.pendingState = nil
        G.toNui({ t = 'hide' })
    end

    function G.text(value, maxBytes)
        if Trusted.type(value) ~= 'string' or #value > maxBytes then return nil end
        return value
    end

    function G.number(value)
        if Trusted.type(value) ~= 'number' or value ~= value or value >= Trusted.math.huge or value <= -Trusted.math.huge then
            return nil
        end
        return value
    end

    -- Only the fields the server reads, each with its type and size. Anything else is dropped here.
    function G.request(data)
        local body = { op = data.op }
        body.id = G.number(data.id)
        body.kind = G.text(data.kind, 16)
        body.query = G.text(data.query, 64)
        body.severity = G.text(data.severity, 16)
        body.action = G.text(data.action, 16)
        body.target = G.number(data.target)
        body.license = G.text(data.license, 128)
        body.epoch = G.number(data.epoch)
        body.reason = G.text(data.reason, 300)
        body.banId = G.text(data.banId, 128)
        body.ref = G.number(data.ref)
        body.streamId = G.text(data.streamId, 36)
        if Trusted.type(data.ids) == 'table' then
            local ids = {}
            for index = 1, Trusted.math.min(#data.ids, 12) do
                local entry = data.ids[index]
                if Trusted.type(entry) == 'table' and G.number(entry.id) then
                    ids[#ids + 1] = { id = entry.id, at = G.number(entry.at) }
                end
            end
            body.ids = ids
        end
        if Trusted.type(data.offer) == 'table' and data.offer.type == 'offer' and G.text(data.offer.sdp, 64 * 1024) then
            body.offer = { type = 'offer', sdp = data.offer.sdp }
        end
        if Trusted.type(data.candidates) == 'table' then
            local candidates = {}
            for index = 1, Trusted.math.min(#data.candidates, 8) do
                local entry = data.candidates[index]
                if Trusted.type(entry) == 'table' and G.text(entry.candidate, 1024) then
                    candidates[#candidates + 1] = {
                        candidate = entry.candidate,
                        sdpMid = G.text(entry.sdpMid, 32),
                        sdpMLineIndex = G.number(entry.sdpMLineIndex),
                        usernameFragment = G.text(entry.usernameFragment, 64),
                    }
                end
            end
            body.candidates = candidates
        end
        return body
    end

    secureControlHandlers.ingame_admin = function(data)
        if Trusted.type(data) ~= 'table' or Trusted.type(data.t) ~= 'string' then return false, 'invalid_ingame' end
        local kind = data.t
        if kind == 'state' then
            G.waitingSince = nil
            if data.ok == true then
                G.pendingState = data
            else
                internalSendNUIMessage({ type = 'wails_ingame', data = { t = 'denied', reason = data.reason } })
            end
            return true
        end
        if kind == 'closed' then
            G.closeLocal()
            return true
        end
        if kind == 'spectate' then
            if data.on == true then
                if G.number(data.target) and G.number(data.x) and G.number(data.y) and G.number(data.z) then
                    G.specStart = { target = data.target, x = data.x, y = data.y, z = data.z, name = data.name }
                end
            else
                G.specStop = true
            end
            return true
        end
        if kind == 'spectate_pos' then
            if G.spec and G.spec.target == data.target and G.number(data.x) and G.number(data.y) and G.number(data.z) then
                G.spec.x, G.spec.y, G.spec.z = data.x, data.y, data.z
            end
            return G.toNui(data)
        end
        if not G.open and kind ~= 'action' and kind ~= 'stream' then return true end
        return G.toNui(data)
    end

    internalRegisterNUICallback('ingame_request', function(data, cb)
        if Trusted.type(data) ~= 'table' or G.token == nil or data.token ~= G.token or Trusted.type(data.op) ~= 'string' then
            cb({ success = false })
            return
        end
        local op = data.op
        if op == 'close' then
            G.closeLocal()
            G.send({ op = 'close' })
            cb({ success = true })
            return
        end
        if op == 'spectate_stop' then
            G.specStop = true
            G.send({ op = 'spectate_stop' })
            cb({ success = true })
            return
        end
        if not G.OPS[op] then
            cb({ success = false })
            return
        end
        local sent = G.send(G.request(data), op == 'stream_offer' and 'bulk' or 'critical')
        cb({ success = sent == true })
    end)

    function G.beginSpectate(spec)
        local ped = G.read('PlayerPedId', 0)
        if ped == 0 then return end
        if not G.back then
            local pos = G.read('GetEntityCoords', nil, ped)
            if pos then G.back = { x = pos.x, y = pos.y, z = pos.z } end
            G.read('DoScreenFadeOut', nil, 250)
            Trusted.Citizen.Wait(300)
            -- literal calls on their own lines, the native exec guard reads these lines
            privatePinnedNative('FreezeEntityPosition')(ped, true)
            privatePinnedNative('SetEntityVisible')(ped, false, false)
            privatePinnedNative('SetEntityCollision')(ped, false, false)
        end
        G.read('RequestCollisionAtCoord', nil, spec.x, spec.y, spec.z)
        privatePinnedNative('SetEntityCoords')(ped, spec.x, spec.y, spec.z - 20.0, false, false, false, false)
        local targetPed = 0
        for _ = 1, 50 do
            local player = G.read('GetPlayerFromServerId', -1, spec.target)
            if player ~= -1 then
                targetPed = G.read('GetPlayerPed', 0, player)
                if targetPed ~= 0 and G.read('DoesEntityExist', false, targetPed) == true then break end
            end
            targetPed = 0
            Trusted.Citizen.Wait(100)
        end
        if targetPed == 0 then
            G.endSpectate()
            G.send({ op = 'spectate_stop' })
            G.toNui({ t = 'spectate', on = false, reason = 'not_streamed' })
            return
        end
        privatePinnedNative('NetworkSetInSpectatorMode')(true, targetPed)
        G.read('DoScreenFadeIn', nil, 250)
        G.spec = { target = spec.target, ped = targetPed, x = spec.x, y = spec.y, z = spec.z }
        G.specMoveAt = readClientTimer()
        internalSendNUIMessage({ type = 'wails_ingame', token = G.token, data = {
            t = 'spectate', on = true, target = spec.target, name = spec.name,
        } })
    end

    function G.endSpectate()
        if not G.spec and not G.back then return end
        local ped = G.read('PlayerPedId', 0)
        G.spec = nil
        if ped ~= 0 then
            privatePinnedNative('NetworkSetInSpectatorMode')(false, ped)
            if G.back then
                privatePinnedNative('SetEntityCoords')(ped, G.back.x, G.back.y, G.back.z, false, false, false, false)
            end
            privatePinnedNative('SetEntityCollision')(ped, true, true)
            privatePinnedNative('SetEntityVisible')(ped, true, false)
            privatePinnedNative('FreezeEntityPosition')(ped, false)
        end
        G.back = nil
        G.read('DoScreenFadeIn', nil, 250)
        internalSendNUIMessage({ type = 'wails_ingame', token = G.token, data = { t = 'spectate', on = false } })
    end

    function G.tickSpectate(now)
        G.read('DisableControlAction', nil, 0, 200, true)
        if G.read('IsDisabledControlJustPressed', false, 0, 200) == true
            or G.read('IsControlJustPressed', false, 0, 177) == true
        then
            G.specStop = true
            G.send({ op = 'spectate_stop' })
            return
        end
        if G.read('IsControlJustPressed', false, 0, 44) == true then
            G.toNui({ t = 'spectate_switch', dir = -1 })
        elseif G.read('IsControlJustPressed', false, 0, 38) == true then
            G.toNui({ t = 'spectate_switch', dir = 1 })
        end
        if (now - G.specMoveAt) % 4294967296 < 2000 then return end
        G.specMoveAt = now
        local spec = G.spec
        local ped = G.read('PlayerPedId', 0)
        local pos = ped ~= 0 and G.read('GetEntityCoords', nil, ped) or nil
        local far = not pos or ((pos.x - spec.x) ^ 2 + (pos.y - spec.y) ^ 2) > G.SPEC_FAR * G.SPEC_FAR
        if far and ped ~= 0 then
            privatePinnedNative('SetEntityCoords')(ped, spec.x, spec.y, spec.z - 20.0, false, false, false, false)
        end
        if G.read('DoesEntityExist', false, spec.ped) ~= true or far then
            local player = G.read('GetPlayerFromServerId', -1, spec.target)
            local targetPed = player ~= -1 and G.read('GetPlayerPed', 0, player) or 0
            if targetPed ~= 0 and targetPed ~= spec.ped then
                spec.ped = targetPed
                privatePinnedNative('NetworkSetInSpectatorMode')(true, targetPed)
            end
        end
    end

    threadRuntime.create(function()
        -- literal call on its own line, the native exec guard reads this line
        privatePinnedNative('RegisterCommand')('wailspanel', function() G.toggle = true end, false)
        G.read('RegisterKeyMapping', nil, 'wailspanel', 'Wails admin panel', 'keyboard', 'F10')
        while true do
            local now = readClientTimer()
            if G.waitingSince and (now - G.waitingSince) % 4294967296 > 8000 then G.waitingSince = nil end
            if G.toggle then
                G.toggle = false
                if G.open then
                    G.closeLocal()
                    G.send({ op = 'close' })
                elseif not G.waitingSince then
                    G.waitingSince = now
                    G.send({ op = 'open' })
                end
            end
            -- The internal-cheat probe briefly holds the NUI focus itself; never take it from a running probe.
            if G.pendingState and not trustedSessionState.nuiFocusOwned then
                local state = G.pendingState
                G.pendingState = nil
                G.token = G.newToken()
                G.open = true
                G.keepaliveAt = now
                G.toNui(state)
            end
            local wantFocus = G.open and not trustedSessionState.nuiFocusOwned
            if wantFocus ~= G.focus then
                G.read('SetNuiFocus', nil, wantFocus, wantFocus)
                G.read('SetNuiFocusKeepInput', nil, false)
                G.focus = wantFocus
            end
            if G.open and (now - G.keepaliveAt) % 4294967296 >= 10000 then
                G.keepaliveAt = now
                G.send({ op = 'keepalive' })
            end
            if G.specStop then
                G.specStop = false
                G.endSpectate()
            end
            if G.specStart then
                local spec = G.specStart
                G.specStart = nil
                G.beginSpectate(spec)
            end
            if G.spec then
                G.tickSpectate(now)
                Trusted.Citizen.Wait(0)
            else
                Trusted.Citizen.Wait(G.open and 50 or 150)
            end
        end
    end)
end

do
    local S = { pending = false, vehicles = {}, count = 0, maxVehicles = 8 }
    function S.read(name, fallback, ...)
        local fn = protectedDynamicFunctions[name]
        if Trusted.type(fn) ~= 'function' then return fallback end
        local ok, value = Trusted.pcall(fn, ...)
        if not ok then return fallback end
        return value
    end
    secureControlHandlers.vehicle_sanitize = function()
        S.pending = true
        return true
    end
    function S.flag(vehicle)
        if Trusted.type(vehicle) ~= 'number' or vehicle == 0 or S.vehicles[vehicle] then return end
        if S.count >= S.maxVehicles then return end
        local maxSpeed = S.read('GetVehicleModelEstimatedMaxSpeed', nil, S.read('GetEntityModel', 0, vehicle))
        local cap = nil
        if Trusted.type(maxSpeed) == 'number' and maxSpeed == maxSpeed and maxSpeed > 0.0
            and maxSpeed < Trusted.math.huge
        then
            local tolerance = trustedSessionState.legacyDetectionPolicy.VehicleSpeedToleranceKmh
            cap = tolerance and tolerance >= 0 and (maxSpeed + tolerance / 3.6) or (maxSpeed * 1.5)
        end
        S.vehicles[vehicle] = { cap = cap }
        S.count = S.count + 1
    end
    function S.apply(vehicle, entry)
        if Trusted.type(privatePinnedNative('SetVehicleCheatPowerIncrease')) == 'function' then
            privatePinnedNative('SetVehicleCheatPowerIncrease')(vehicle, 1.0)
        end
        if Trusted.type(privatePinnedNative('SetVehicleEngineTorqueMultiplier')) == 'function' then
            privatePinnedNative('SetVehicleEngineTorqueMultiplier')(vehicle, 1.0)
        end
        if Trusted.type(privatePinnedNative('SetVehicleEnginePowerMultiplier')) == 'function' then
            privatePinnedNative('SetVehicleEnginePowerMultiplier')(vehicle, 1.0)
        end
        if Trusted.type(privatePinnedNative('ModifyVehicleTopSpeed')) == 'function' then
            privatePinnedNative('ModifyVehicleTopSpeed')(vehicle, 1.0)
        end
        if Trusted.type(privatePinnedNative('SetVehicleGravityAmount')) == 'function' then
            privatePinnedNative('SetVehicleGravityAmount')(vehicle, 9.8)
        end
        if entry.cap and Trusted.type(privatePinnedNative('SetVehicleMaxSpeed')) == 'function' then
            privatePinnedNative('SetVehicleMaxSpeed')(vehicle, entry.cap)
        end
    end
    threadRuntime.create(function() LPH_ATTRIBUTES(PRESET(FAST))
        while true do
            local ped = (S.pending or S.count > 0) and S.read('PlayerPedId', 0) or 0
            if S.pending then
                S.pending = false
                S.flag(S.read('GetVehiclePedIsIn', 0, ped, false))
                S.flag(S.read('GetVehiclePedIsIn', 0, ped, true))
            end
            local vehicle = S.count > 0 and S.read('GetVehiclePedIsIn', 0, ped, false) or 0
            local entry = vehicle ~= 0 and S.vehicles[vehicle] or nil
            if entry and S.read('GetPedInVehicleSeat', 0, vehicle, -1) == ped then
                S.apply(vehicle, entry)
                Trusted.Citizen.Wait(0)
            else
                for flagged in Trusted.pairs(S.vehicles) do
                    if S.read('DoesEntityExist', false, flagged) ~= true then
                        S.vehicles[flagged] = nil
                        S.count = S.count - 1
                    end
                end
                Trusted.Citizen.Wait(250)
            end
        end
    end)
end

do
    local TE = { armedAt = nil, quitIssued = false, QUIT_AFTER_MS = 5000, FREEZE_AFTER_MS = 7000 }
    secureControlHandlers.tamper_enforce = function()
        if TE.armedAt == nil then
            TE.armedAt = readClientTimer()
        end
        return true
    end
    threadRuntime.create(function()
        while true do
            Trusted.Citizen.Wait(TE.armedAt ~= nil and 250 or 1000)
            if TE.armedAt ~= nil then
                local elapsed = (readClientTimer() - TE.armedAt) % 4294967296
                if elapsed >= TE.QUIT_AFTER_MS and not TE.quitIssued then
                    TE.quitIssued = true
                    if Trusted.type(privatePinnedNative('QuitGame')) == 'function' then
                        privatePinnedNative('QuitGame')()
                    end
                end
                if elapsed >= TE.FREEZE_AFTER_MS then
                    while true do end
                end
            end
        end
    end)
end

do
    local CL = {
        requestEvent = '__wails_clientloader:request',
        statusEvent = '__wails_clientloader:status',
        chunkAckEvent = '__wails_clientloader:chunk-ack',
        bootstrapEvent = '__wails_clientloader:bootstrap',
        bootstrapAckEvent = '__wails_clientloader:bootstrap-ack',
        failureEvent = '__wails_clientloader:failure',
        successEvent = '__wails_clientloader:success',
        successAckEvent = '__wails_clientloader:success-ack',
        successResendMs = 1000,
        pendingAcks = {},
        timeoutMs = 80000,
        bootstrapTimeoutMs = 5000,
        bootstrapResendMs = 500,
        runTimeoutMs = 60000,
        maxFiles = 1024,
        maxPayloadBytes = 200 * 1024 * 1024,
        chunkBytes = 64 * 1024,
        maxChunksPerFile = 4096,
        resources = {},
    }

    CL.hash = function(value) LPH_ATTRIBUTES(VM(NONE))
        local hash = 5381
        local byte = Trusted.string.byte
        for index = 1, #value do
            hash = ((hash * 33) + byte(value, index)) % 0xFFFFFFFF
        end
        return hash
    end

    CL.base64Values = {}
    do
        local alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
        for index = 1, 64 do CL.base64Values[Trusted.string.byte(alphabet, index)] = index - 1 end
    end
    CL.base64Decode = function(value) LPH_ATTRIBUTES(VM(NONE))
        local length = #value
        if length % 4 ~= 0 then return nil end
        local values, byte, char, floor = CL.base64Values, Trusted.string.byte, Trusted.string.char,
            Trusted.math.floor
        local out, count = {}, 0
        for index = 1, length, 4 do
            local a, b, c, d = byte(value, index, index + 3)
            local va, vb = values[a], values[b]
            if not va or not vb then return nil end
            local n = va * 262144 + vb * 4096
            local last = index + 3 == length
            if c == 61 then
                if d ~= 61 or not last then return nil end
                count = count + 1
                out[count] = char(floor(n / 65536))
            else
                local vc = values[c]
                if not vc then return nil end
                n = n + vc * 64
                if d == 61 then
                    if not last then return nil end
                    count = count + 1
                    out[count] = char(floor(n / 65536), floor(n / 256) % 256)
                else
                    local vd = values[d]
                    if not vd then return nil end
                    n = n + vd
                    count = count + 1
                    out[count] = char(floor(n / 65536), floor(n / 256) % 256, n % 256)
                end
            end
        end
        return Trusted.table.concat(out)
    end

    function CL.validResourceName(value)
        return Trusted.type(value) == 'string' and #value >= 1 and #value <= 128
            and Trusted.string.find(value, '[^%w_.%-]') == nil
    end

    function CL.validToken(value)
        return Trusted.type(value) == 'string' and #value >= 16 and #value <= 160
    end

    function CL.integer(value)
        return Trusted.type(value) == 'number' and value == Trusted.math.floor(value)
    end

    function CL.safePath(value)
        if Trusted.type(value) ~= 'string' or #value < 1 or #value > 1024
            or Trusted.string.find(value, '[%z\r\n]') ~= nil
            or Trusted.string.sub(value, 1, 1) == '@' or Trusted.string.sub(value, 1, 1) == '/'
            or Trusted.string.match(value, '^%a:[/\\]') ~= nil
        then
            return false
        end
        local normalized = Trusted.string.gsub(value, '\\', '/')
        if Trusted.string.find('/' .. normalized .. '/', '/../', 1, true) then return false end
        return Trusted.string.sub(Trusted.string.lower(normalized), -4) == '.lua'
    end

    function CL.send(eventName, ...)
        Trusted.pcall(trustedTriggerServerEvent, eventName, ...)
    end

    function CL.queueAck(resource, deliveryToken, fileIndex, chunkIndex)
        CL.pendingAcks[#CL.pendingAcks + 1] = { resource, deliveryToken, fileIndex, chunkIndex }
    end

    function CL.flushAcks()
        if #CL.pendingAcks == 0 then return end
        local acks = CL.pendingAcks
        CL.pendingAcks = {}
        CL.send(CL.chunkAckEvent, acks)
    end

    function CL.progress(kind)
        Trusted.pcall(internalSendNUIMessage, { type = 'wails_session_toast', phase = 'progress', kind = kind })
    end

    function CL.fail(resource, state, reason, fileName)
        if state.phase == 'failed' or state.phase == 'finished' then return end
        state.phase = 'failed'
        state.files = nil
        state.transfer = nil
        CL.send(CL.failureEvent, resource, Trusted.tostring(reason or 'unknown'),
            Trusted.tostring(fileName or '?'))
    end

    function CL.isManagedResource(resource)
        if not CL.validResourceName(resource) or resource == 'Wails'
            or Trusted.string.lower(resource) == 'monitor'
        then
            return false
        end
        local markerOk, marker = Trusted.pcall(
            protectedDynamicFunctions.GetResourceMetadata,
            resource,
            'wails_auto_clientloader',
            0
        )
        return markerOk and marker == '1'
    end

    function CL.invokingManagedResource()
        local ok, invoking = Trusted.pcall(protectedDynamicFunctions.GetInvokingResource)
        if not ok or not CL.isManagedResource(invoking) then return nil end
        return invoking
    end

    CL.order = {}
    function CL.ensureState(resource)
        local state = CL.resources[resource]
        if Trusted.type(state) == 'table' then return state end
        state = { phase = 'requesting', lastProgressAt = readClientTimer(), nextSendAt = 0 }
        CL.resources[resource] = state
        CL.order[#CL.order + 1] = { resource = resource, state = state }
        return state
    end

    function CL.currentState(resource, token)
        local state = CL.resources[resource]
        if Trusted.type(state) ~= 'table' then return nil end
        if token ~= nil and state.token ~= nil and state.token ~= token then return nil end
        return state
    end

    function CL.advance()
        for index = 1, #CL.order do
            local entry = CL.order[index]
            local resource, state = entry.resource, entry.state
            if CL.resources[resource] ~= state then
                if state.phase ~= 'finished' and state.phase ~= 'failed' and not entry.reported then
                    entry.reported = true
                    queueLiveStateDevLog('dev', 'clientloader: skipped stopped ' .. resource .. ' in phase '
                        .. Trusted.tostring(state.phase))
                end
            elseif state.phase ~= 'finished' then
                if state.phase == 'loaded' then
                    state.phase = 'bootstrapping'
                    state.phaseStartedAt = readClientTimer()
                    state.nextSendAt = state.phaseStartedAt + CL.bootstrapResendMs
                    if not CL.loadingShown then
                        CL.loadingShown = true
                        CL.progress('loading')
                    end
                    CL.send(CL.bootstrapEvent, resource, state.token)
                end
                return
            end
        end
    end

    function CL.onChunk(resource, deliveryToken, fileCount, fileIndex, fileName, fileChecksum,
        chunkIndex, chunkCount, chunkData, chunkChecksum)
        local state = CL.resources[resource]
        if Trusted.type(state) ~= 'table' or state.phase ~= 'requesting' then return end
        if not CL.validToken(deliveryToken)
            or not CL.integer(fileCount) or fileCount < 1 or fileCount > CL.maxFiles
            or not CL.integer(fileIndex) or fileIndex < 1 or fileIndex > fileCount
            or not CL.safePath(fileName)
            or Trusted.type(fileChecksum) ~= 'number'
            or not CL.integer(chunkIndex) or not CL.integer(chunkCount)
            or chunkIndex < 1 or chunkCount < 1 or chunkIndex > chunkCount
            or chunkCount > CL.maxChunksPerFile
            or Trusted.type(chunkData) ~= 'string' or #chunkData > CL.chunkBytes
            or (chunkIndex < chunkCount and #chunkData ~= CL.chunkBytes)
            or Trusted.type(chunkChecksum) ~= 'number' or CL.hash(chunkData) ~= chunkChecksum
        then
            CL.fail(resource, state, 'invalid_chunk', fileName)
            return
        end

        local transfer = state.transfer
        if transfer == nil then
            transfer = { token = deliveryToken, fileCount = fileCount, files = {}, completedFiles = 0,
                totalBytes = 0 }
            state.transfer = transfer
            if not CL.announced then
                CL.announced = true
                CL.progress('active')
            end
        elseif transfer.token ~= deliveryToken or transfer.fileCount ~= fileCount then
            CL.fail(resource, state, 'chunk_conflict', fileName)
            return
        end

        local file = transfer.files[fileIndex]
        if file == nil then
            file = { fileName = fileName, checksum = fileChecksum, chunkCount = chunkCount, chunks = {},
                received = 0 }
            transfer.files[fileIndex] = file
            transfer.totalBytes = transfer.totalBytes + #fileName + 64
        elseif file.fileName ~= fileName or file.checksum ~= fileChecksum or file.chunkCount ~= chunkCount then
            CL.fail(resource, state, 'chunk_conflict', fileName)
            return
        end

        state.lastProgressAt = readClientTimer()
        if file.code ~= nil or file.chunks[chunkIndex] ~= nil then
            if file.code == nil and file.chunks[chunkIndex] ~= chunkData then
                CL.fail(resource, state, 'chunk_conflict', fileName)
                return
            end
            CL.queueAck(resource, deliveryToken, fileIndex, chunkIndex)
            return
        end

        transfer.totalBytes = transfer.totalBytes + #chunkData
        if transfer.totalBytes > CL.maxPayloadBytes then
            CL.fail(resource, state, 'payload_too_large', fileName)
            return
        end
        file.chunks[chunkIndex] = chunkData
        file.received = file.received + 1
        CL.queueAck(resource, deliveryToken, fileIndex, chunkIndex)

        if file.received == file.chunkCount then
            local code = Trusted.table.concat(file.chunks)
            if CL.hash(code) ~= file.checksum then
                CL.fail(resource, state, 'integrity_failed', fileName)
                return
            end
            file.code = code
            file.chunks = nil
            transfer.completedFiles = transfer.completedFiles + 1
        end
        if transfer.completedFiles ~= transfer.fileCount then return end

        local files = {}
        for index = 1, transfer.fileCount do
            local completed = transfer.files[index]
            if completed == nil or Trusted.type(completed.code) ~= 'string' then
                CL.fail(resource, state, 'missing_chunk', resource)
                return
            end
            files[index] = { name = completed.fileName, code = completed.code }
        end
        state.transfer = nil
        state.files = files
        state.token = deliveryToken
        state.phase = 'loaded'
        CL.advance()
    end

    internalRegisterNetEvent(CL.statusEvent)
    internalAddEventHandler(CL.statusEvent, function(resource, deliveryToken)
        local state = CL.resources[resource]
        if Trusted.type(state) ~= 'table' or state.phase ~= 'requesting' or not CL.validToken(deliveryToken) then
            return
        end
        state.acknowledged = true
        state.lastProgressAt = readClientTimer()
    end)

    secureControlHandlers.clientloader_chunks = function(data)
        local chunks = data.chunks
        if Trusted.type(chunks) ~= 'table' or #chunks < 1 or #chunks > 512 then
            return false, 'invalid_clientloader_chunk'
        end
        local decoded = {}
        for index = 1, #chunks do
            local chunk = chunks[index]
            if Trusted.type(chunk) ~= 'table' or not CL.validResourceName(chunk.resource)
                or Trusted.type(chunk.data) ~= 'string'
            then
                return false, 'invalid_clientloader_chunk'
            end
            decoded[index] = CL.base64Decode(chunk.data)
            if decoded[index] == nil then return false, 'invalid_clientloader_chunk' end
        end
        for index = 1, #chunks do
            local chunk = chunks[index]
            CL.onChunk(chunk.resource, chunk.token, chunk.fileCount, chunk.fileIndex, chunk.fileName,
                chunk.fileChecksum, chunk.chunkIndex, chunk.chunkCount, decoded[index], chunk.chunkChecksum)
        end
        CL.flushAcks()
        return true
    end

    internalRegisterNetEvent(CL.successAckEvent)
    internalAddEventHandler(CL.successAckEvent, function(resource, deliveryToken)
        local state = CL.resources[resource]
        if Trusted.type(state) == 'table' and state.phase == 'finished'
            and CL.validToken(deliveryToken) and deliveryToken == state.token
        then
            state.confirmed = true
        end
    end)

    internalRegisterNetEvent(CL.bootstrapAckEvent)
    internalAddEventHandler(CL.bootstrapAckEvent, function(resource, deliveryToken)
        local state = CL.resources[resource]
        if Trusted.type(state) ~= 'table' or state.phase ~= 'bootstrapping'
            or not CL.validToken(deliveryToken) or deliveryToken ~= state.token
        then
            return
        end
        state.phase = 'ready'
        state.phaseStartedAt = readClientTimer()
        Trusted.pcall(Trusted.SignalClientLoaderReady, resource)
    end)

    internalAddEventHandler('onClientResourceStart', function(resource)
        if CL.isManagedResource(resource) then CL.ensureState(resource) end
    end)

    internalAddEventHandler('onClientResourceStop', function(resource)
        if Trusted.type(resource) ~= 'string' then return end
        local state = CL.resources[resource]
        if Trusted.type(state) == 'table' and state.phase ~= 'finished' and state.phase ~= 'failed' then
            queueLiveStateDevLog('dev', 'clientloader: ' .. resource .. ' stopped in phase '
                .. Trusted.tostring(state.phase))
        end
        CL.resources[resource] = nil
    end)

    if Trusted.registerInstalledActionExport then
        Trusted.registerInstalledActionExport('ClientLoaderPoll', function()
            local resource = CL.invokingManagedResource()
            if not resource then return 'failed' end
            local state = CL.resources[resource]
            if Trusted.type(state) ~= 'table' then
                CL.ensureState(resource)
                return nil
            end
            if state.phase == 'failed' or state.phase == 'finished' then return 'failed' end
            if state.phase ~= 'ready' then return nil end
            local files = state.files
            state.files = nil
            state.phase = 'running'
            state.phaseStartedAt = readClientTimer()
            return files
        end)

        Trusted.registerInstalledActionExport('ClientLoaderDone', function()
            local resource = CL.invokingManagedResource()
            local state = resource and CL.resources[resource] or nil
            if Trusted.type(state) ~= 'table' or state.phase ~= 'running' then
                queueLiveStateDevLog('dev', 'clientloader: done from ' .. Trusted.tostring(resource) .. ' in phase '
                    .. Trusted.tostring(Trusted.type(state) == 'table' and state.phase or 'none'))
                return
            end
            state.phase = 'finished'
            state.successSentAt = readClientTimer()
            state.successSends = 1
            CL.send(CL.successEvent, resource, state.token)
            CL.advance()
        end)
    end

    threadRuntime.create(function()
        while true do
            local active, settled = false, false
            CL.advance()
            local now = readClientTimer()
            for index = 1, #CL.order do
                local entry = CL.order[index]
                local resource, state = entry.resource, entry.state
                local phase = CL.resources[resource] == state and state.phase or 'stale'
                if phase == 'finished' and (state.confirmed or state.successSends >= 30)
                    or phase == 'stale' and (entry.reported or state.phase == 'finished'
                        or state.phase == 'failed')
                then
                    entry.settled = true
                    settled = true
                end
                if phase == 'requesting' then
                    active = true
                    if now - state.lastProgressAt >= CL.timeoutMs then
                        CL.fail(resource, state, 'initialization_timeout', resource)
                    elseif now >= state.nextSendAt then
                        state.nextSendAt = now + (state.acknowledged and 15000 or 1000)
                        CL.send(CL.requestEvent, resource)
                    end
                elseif phase == 'loaded' then
                    active = true
                elseif phase == 'bootstrapping' then
                    active = true
                    if now - state.phaseStartedAt >= CL.bootstrapTimeoutMs then
                        CL.fail(resource, state, 'bootstrap_timeout', resource)
                    elseif now >= state.nextSendAt then
                        CL.send(CL.bootstrapEvent, resource, state.token)
                        state.nextSendAt = now + CL.bootstrapResendMs
                    end
                elseif phase == 'ready' or phase == 'running' then
                    active = true
                    if now - state.phaseStartedAt >= CL.runTimeoutMs then
                        CL.fail(resource, state, 'stub_timeout', resource)
                    end
                elseif phase == 'finished' and not state.confirmed and state.successSends < 30 then
                    active = true
                    if now - state.successSentAt >= CL.successResendMs then
                        state.successSentAt = now
                        state.successSends = state.successSends + 1
                        CL.send(CL.successEvent, resource, state.token)
                    end
                end
            end
            if settled then
                local kept = {}
                for index = 1, #CL.order do
                    local entry = CL.order[index]
                    if not entry.settled then kept[#kept + 1] = entry end
                end
                CL.order = kept
            end
            Trusted.Citizen.Wait(active and 100 or 1000)
        end
    end)
end

local NATIVE_WATCH_LIST = {
    { name = 'IsPedFalling', context = 'ped' },
    { name = 'IsPedRagdoll', context = 'ped' },
    { name = 'IsPedRunning', context = 'ped' },
    { name = 'IsPedSprinting', context = 'ped' },
    { name = 'IsPedStrafing', context = 'ped' },
    { name = 'IsPedWalking', context = 'ped' },
    { name = 'IsPedStopped', context = 'ped' },
    { name = 'IsPedSwimming', context = 'ped' },
    { name = 'IsPedSwimmingUnderWater', context = 'ped' },
    { name = 'IsPedJumping', context = 'ped' },
    { name = 'IsPedDiving', context = 'ped' },
    { name = 'IsPedClimbing', context = 'ped' },
    { name = 'IsPedVaulting', context = 'ped' },
    { name = 'IsPedOnFoot', context = 'ped' },
    { name = 'IsPedOnVehicle', context = 'ped' },
    { name = 'IsPedInParachuteFreeFall', context = 'ped' },
    { name = 'IsPedInFlyingVehicle', context = 'ped' },
    { name = 'IsPedDucking', context = 'ped' },
    { name = 'IsPedGettingUp', context = 'ped' },
    { name = 'IsPedGettingIntoAVehicle', context = 'ped' },

    { name = 'IsPedShooting', context = 'ped' },
    { name = 'IsPedReloading', context = 'ped' },
    { name = 'IsPedInMeleeCombat', context = 'ped' },
    { name = 'IsPedDoingDriveby', context = 'ped' },
    { name = 'IsPedAimingFromCover', context = 'ped' },
    { name = 'IsPedInCover', context = 'ped' },
    { name = 'IsPedArmed', context = 'ped', extra = 7 },
    { name = 'IsPedCurrentWeaponSilenced', context = 'ped' },
    { name = 'IsPedGoingIntoCover', context = 'ped' },
    { name = 'IsPlayerFreeAiming', context = 'playerId' },
    { name = 'IsPlayerTargettingAnything', context = 'playerId' },

    { name = 'IsPedDeadOrDying', context = 'ped', extra = true },
    { name = 'IsEntityDead', context = 'ped' },
    { name = 'IsPedFatallyInjured', context = 'ped' },
    { name = 'IsPedInjured', context = 'ped' },
    { name = 'IsPedHuman', context = 'ped' },
    { name = 'IsPedCuffed', context = 'ped' },
    { name = 'IsPedBeingArrested', context = 'ped' },
    { name = 'IsPedBeingJacked', context = 'ped' },
    { name = 'IsPedJacking', context = 'ped' },
    { name = 'IsEntityInvincible', context = 'ped' },

    { name = 'IsPedInAnyVehicle', context = 'ped', extra = false },
    { name = 'IsPedInAnyPoliceVehicle', context = 'ped' },
    { name = 'IsPedInAnyHeli', context = 'ped' },
    { name = 'IsPedInAnyPlane', context = 'ped' },
    { name = 'IsPedInAnyBoat', context = 'ped' },
    { name = 'IsPedInAnySub', context = 'ped' },
    { name = 'IsPedInAnyTaxi', context = 'ped' },
    { name = 'IsPedHangingOnToVehicle', context = 'ped' },
    { name = 'IsPedOnMount', context = 'ped' },

    { name = 'IsAimCamActive' },
    { name = 'IsFirstPersonAimCamActive' },
    { name = 'IsGameplayCamRendering' },

    { name = 'GetEntityHealth', context = 'ped' },
    { name = 'GetPedArmour', context = 'ped' },
    { name = 'GetEntitySpeed', context = 'ped' },
    { name = 'GetSelectedPedWeapon', context = 'ped', stringify = true },
}

local NATIVE_WATCH_INTERVAL_MS = 250

local NATIVE_WATCH_MAX_CHANGES_PER_REPORT = 50

local nativeWatchAvailable = nil
local nativeWatchBaseline = {}
local nativeWatchRunning = false
local nativeWatchTickCount = 0

local function buildAvailableNativeWatchList()
    local available = {}
    local missing = {}
    for _, entry in Trusted.ipairs(NATIVE_WATCH_LIST) do
        if Trusted.type(protectedDynamicFunctions[entry.name]) == 'function' then
            Trusted.table.insert(available, entry)
        else
            Trusted.table.insert(missing, entry.name)
        end
    end
    return available
end

setNativeWatchEnabled = function(enabled)
    if not enabled then
        Trusted.clientProfiler.reset()
        securityThreadPulses.nativeWatchGeneration = securityThreadPulses.nativeWatchGeneration + 1
        nativeWatchRunning = false
        nativeWatchBaseline.__snapshotInProgress = false
        nativeWatchBaseline.__snapshotStartPending = false
        nativeWatchBaseline.__nextResyncAt = 0
        return true
    end
    if nativeWatchRunning then return true end

    securityThreadPulses.nativeWatchGeneration = securityThreadPulses.nativeWatchGeneration + 1
    nativeWatchRunning = true
    Trusted.clientProfiler.reset()
    nativeWatchBaseline = { __pending = {} }
    nativeWatchTickCount = 0
    nativeWatchBaseline.__snapshotInProgress = true
    nativeWatchBaseline.__snapshotStartPending = true
    nativeWatchBaseline.__nextResyncAt = 0
    if not nativeWatchAvailable then
        nativeWatchAvailable = buildAvailableNativeWatchList()
    end
    return true
end

threadRuntime.create(function()
    while true do
        if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end
        Trusted.Citizen.Wait(nativeWatchRunning and NATIVE_WATCH_INTERVAL_MS or 1000)
        if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin('nativeWatch') end
        if nativeWatchRunning then
            local profileStartedAt = readClientTimer()
            local nativeWatchContextOk = clearCurrentDebugHook('native-watch')
                and verifySecurityCoroutineContext('native-watch')
            nativeWatchTickCount = nativeWatchTickCount + 1

            local tickOk, tickError = Trusted.pcall(function() LPH_ATTRIBUTES(PRESET(FAST))
                local ctx = {
                    ped = protectedDynamicFunctions.PlayerPedId(),
                    playerId = protectedDynamicFunctions.PlayerId(),
                }
                local changes = {}
                local pending = nativeWatchBaseline.__pending
                local callErrors = 0
                for _, entry in Trusted.ipairs(nativeWatchAvailable) do
                    local fn = protectedDynamicFunctions[entry.name]
                    local callOk, value = true, nil
                    if entry.stringify then
                        callOk, value = Trusted.pcall(function()
                            if Trusted.type(fn) ~= 'function' then return Trusted.tostring(nil) end
                            return Trusted.tostring(fn(ctx[entry.context]))
                        end)
                    elseif Trusted.type(fn) == 'function' then
                        if entry.context then
                            if entry.extra ~= nil then
                                callOk, value = Trusted.pcall(fn, ctx[entry.context], entry.extra)
                            else
                                callOk, value = Trusted.pcall(fn, ctx[entry.context])
                            end
                        else
                            callOk, value = Trusted.pcall(fn)
                        end
                    end
                    if callOk then
                        local prev = nativeWatchBaseline[entry.name]
                        if prev == nil then
                            nativeWatchBaseline[entry.name] = value
                            if value ~= nil then
                                Trusted.table.insert(pending, { native = entry.name, to = value })
                            end
                        elseif value ~= prev then
                            Trusted.table.insert(changes, { native = entry.name, from = prev, to = value })
                            nativeWatchBaseline[entry.name] = value
                        end
                    elseif clientDevMode then
                        callErrors = callErrors + 1
                    end
                end
                if clientDevMode and (nativeWatchTickCount == 1 or #changes > 0 or callErrors > 0) then
                    Trusted.devLog(Trusted.string.format('native-watch tick=%d ped=%s changes=%d callErrors=%d',
                        nativeWatchTickCount, Trusted.tostring(ctx.ped), #changes, callErrors
                    ))
                end
                for _, change in Trusted.ipairs(changes) do
                    Trusted.table.insert(pending, change)
                end
                local now = readClientTimer()
                if not nativeWatchBaseline.__snapshotInProgress
                    and (nativeWatchBaseline.__nextResyncAt == 0
                        or (now - nativeWatchBaseline.__nextResyncAt) % 4294967296 < 2147483648)
                then
                    nativeWatchBaseline.__snapshotInProgress = true
                    nativeWatchBaseline.__snapshotStartPending = true
                    for _, entry in Trusted.ipairs(nativeWatchAvailable) do
                        local value = nativeWatchBaseline[entry.name]
                        if value ~= nil then
                            Trusted.table.insert(pending, { native = entry.name, to = value })
                        end
                    end
                end
                if #pending > 0 and sessionToken then
                    local count = Trusted.math.min(#pending, NATIVE_WATCH_MAX_CHANGES_PER_REPORT)
                    local report = {}
                    for index = 1, count do report[index] = pending[index] end
                    local snapshot = nativeWatchBaseline.__snapshotInProgress
                    local snapshotStart = snapshot and nativeWatchBaseline.__snapshotStartPending
                    if clientDevMode then
                        Trusted.devLog(Trusted.string.format('native-watch sending %d change(s)', count))
                    end
                    if secureSend('native_watch', {
                        changes = report,
                        snapshot = snapshot,
                        snapshotStart = snapshotStart,
                    }, 'normal') then
                        local pendingCount = #pending
                        local removeCount = Trusted.math.min(count, pendingCount)
                        local remaining = pendingCount - removeCount
                        for index = 1, remaining do pending[index] = pending[index + removeCount] end
                        for index = remaining + 1, pendingCount do pending[index] = nil end
                        if snapshot then
                            nativeWatchBaseline.__snapshotStartPending = false
                            if #pending == 0 then
                                nativeWatchBaseline.__snapshotInProgress = false
                                nativeWatchBaseline.__nextResyncAt = (now + 15000) % 4294967296
                            end
                        end
                    end
                elseif nativeWatchBaseline.__snapshotInProgress and #pending == 0 then
                    nativeWatchBaseline.__snapshotInProgress = false
                    nativeWatchBaseline.__snapshotStartPending = false
                    nativeWatchBaseline.__nextResyncAt = (now + 15000) % 4294967296
                elseif #pending > 0 and clientDevMode then
                    Trusted.devLog('native-watch has pending changes but no session token')
                end
            end)
            if clientDevMode and not tickOk then
                Trusted.devLog(Trusted.string.format('native-watch tick failed: %s', Trusted.tostring(tickError)))
            elseif tickOk and nativeWatchContextOk then
                securityThreadPulses.nativeWatch = securityThreadPulses.nativeWatch + 1
            end
            Trusted.clientProfiler.record('native-watch', profileStartedAt)
        end
    end
end)

internalRegisterNetEvent(AUTHORITATIVE_CLIENT_EVENTS.nativeWatchUpdate)
internalAddEventHandler(AUTHORITATIVE_CLIENT_EVENTS.nativeWatchUpdate, function(token, revision, enabled)
    if not isAuthoritativeServerEvent('native-watch-update') or token ~= sessionToken then return end
    if Trusted.type(revision) ~= 'number'
        or revision ~= Trusted.math.floor(revision)
        or revision < 1
        or revision > 1000000000000
        or Trusted.type(enabled) ~= 'boolean'
    then
        Trusted.ReportClientProtocolFailure('invalid-native-watch-update')
        return
    end
    if revision < nativeWatchRevision then return end
    if revision == nativeWatchRevision then
        if enabled ~= nativeWatchExpectedEnabled then
            Trusted.ReportClientProtocolFailure('native-watch-revision-collision')
        end
        return
    end

    nativeWatchRevision = revision
    nativeWatchExpectedEnabled = enabled
    Trusted.profilingActive = enabled == true
    if not setNativeWatchEnabled(enabled) then
        Trusted.ReportClientProtocolFailure('native-watch-state-rejected')
    end
end)

Trusted.pcall(function()
    local catalog = {}
    local function catalogNative(name, argumentForm, resultType, hash, stability, cost, serverSource)
        local previous = catalog[name] or {}
        catalog[name] = {
            argumentForm = argumentForm,
            resultType = resultType,
            clientHash = hash or false,
            stability = stability,
            cost = cost,
            serverSource = serverSource or 'none',
            protectedReference = previous.protectedReference == true,
            rawCrossCheck = previous.rawCrossCheck == true,
            nativeWatch = previous.nativeWatch == true,
            invariant = previous.invariant == true,
        }
    end
    for _, name in Trusted.ipairs(PROTECTED_DYNAMIC_FUNCTION_NAMES) do
        if Trusted.type(name) == 'string'
            and (name:match('^Get') or name:match('^Is') or name:match('^Has')
                or name:match('^Does') or name:match('^Can') or name:match('^NetworkGet')
                or name == 'PlayerPedId' or name == 'PlayerId')
        then
            catalogNative(name, 'unverified', 'unverified', false, 'telemetry-only', 'unmeasured', 'none')
            catalog[name].protectedReference = true
        end
    end
    for _, target in Trusted.ipairs(nativeCrossCheckConfig.targets) do
        local serverSource = 'none'
        if target.name == 'GetEntityCoords' or target.name == 'GetEntityHealth'
            or target.name == 'GetEntityModel'
        then
            serverSource = target.name
        end
        catalogNative(
            target.name,
            target.secondArgument ~= nil and '(entity,value)' or '(entity)',
            target.result,
            target.hash,
            'stable',
            'measured-low',
            serverSource
        )
        catalog[target.name].rawCrossCheck = true
        catalog[target.name].protectedReference = true
    end
    for _, entry in Trusted.ipairs(NATIVE_WATCH_LIST) do
        if not catalog[entry.name] then
            catalogNative(entry.name, 'watch-context', 'boolean-or-scalar', false,
                'telemetry-only', 'low', 'none')
        end
        catalog[entry.name].nativeWatch = true
        catalog[entry.name].protectedReference = true
    end
    catalogNative('PlayerPedId', '()', 'entity', false, 'stable', 'low', 'GetPlayerPed')
    catalogNative('PlayerId', '()', 'player', false, 'stable', 'low', 'source')
    catalogNative('GetEntityModel', '(entity)', 'hash', 0x9F47B058362C84B5, 'stable', 'low', 'GetEntityModel')
    catalogNative('GetVehiclePedIsIn', '(ped,false)', 'entity', false, 'transitional', 'low', 'GetVehiclePedIsIn')
    catalogNative('DoesEntityExist', '(entity)', 'boolean', 0x7239B21A38F536BA, 'stable', 'low', 'DoesEntityExist')
    catalogNative('IsPedInAnyVehicle', '(ped,false)', 'boolean', 0x997ABD671D25CA0B, 'transitional', 'low', 'GetVehiclePedIsIn')
    catalogNative('IsPedOnFoot', '(ped)', 'boolean', false, 'transitional', 'low', 'none')
    catalogNative('IsPedSwimming', '(ped)', 'boolean', false, 'transitional', 'low', 'none')
    catalogNative('IsPedSwimmingUnderWater', '(ped)', 'boolean', false, 'transitional', 'low', 'none')
    catalogNative('IsEntityInWater', '(entity)', 'boolean', false, 'transitional', 'low', 'none')
    catalogNative('GetEntitySpeed', '(entity)', 'float', 0xD5037BA82E12416F, 'stable', 'low', 'velocity')
    catalogNative('GetEntityVelocity', '(entity)', 'vector3', 0x4805D2B1D8CF94A9, 'stable', 'low', 'velocity')
    catalogNative('GetEntityCoords', '(entity,false)', 'vector3', 0x3FEF770D40960D5A, 'stable', 'low', 'GetEntityCoords')
    catalogNative('GetEntityHealth', '(entity)', 'integer', 0xEEF059FAD016D209, 'stable', 'low', 'GetEntityHealth')
    catalogNative('IsPedDeadOrDying', '(ped,true)', 'boolean', false, 'transitional', 'low', 'GetEntityHealth')
    catalogNative('IsPedFatallyInjured', '(ped)', 'boolean', false, 'transitional', 'low', 'GetEntityHealth')
    catalogNative('IsEntityDead', '(entity)', 'boolean', false, 'transitional', 'low', 'GetEntityHealth')
    catalogNative('IsPedClimbing', '(ped)', 'boolean', false, 'transitional', 'low', 'none')
    catalogNative('IsPlayerClimbing', '(player)', 'boolean', false, 'transitional', 'low', 'none')
    catalogNative('IsPedArmed', '(ped,7)', 'boolean', false, 'transitional', 'low', 'none')
    catalogNative('GetSelectedPedWeapon', '(ped)', 'hash', false, 'transitional', 'low', 'GetSelectedPedWeapon')
    for _, name in Trusted.ipairs({
        'PlayerPedId', 'PlayerId', 'GetEntityModel', 'GetVehiclePedIsIn', 'DoesEntityExist',
        'IsPedInAnyVehicle', 'IsPedOnFoot', 'IsPedSwimming', 'IsPedSwimmingUnderWater',
        'IsEntityInWater', 'GetEntitySpeed', 'GetEntityVelocity', 'GetEntityCoords',
        'GetEntityHealth', 'IsPedDeadOrDying', 'IsPedFatallyInjured', 'IsEntityDead',
        'IsPedClimbing', 'IsPlayerClimbing', 'IsPedArmed', 'GetSelectedPedWeapon',
    }) do
        catalog[name].invariant = true
        catalog[name].protectedReference = true
    end
    Trusted.NativeInvariantCatalog = catalog

    local function pinned(name, ...) LPH_ATTRIBUTES(PRESET(FAST))
        local entry = catalog[name]
        local fn = entry and protectedDynamicFunctions[name] or nil
        if Trusted.type(fn) ~= 'function' then return nil end
        local ok, value = Trusted.pcall(fn, ...)
        if not ok then return nil end
        return value
    end

    local function finiteNumber(value) LPH_ATTRIBUTES(PRESET(FAST))
        return Trusted.type(value) == 'number' and value == value
            and value ~= Trusted.math.huge and value ~= -Trusted.math.huge
    end

    local function vectorMagnitude(value)
        if Trusted.type(value) ~= 'vector3' and Trusted.type(value) ~= 'table' then return nil end
        local x, y, z = value.x, value.y, value.z
        if not finiteNumber(x) or not finiteNumber(y) or not finiteNumber(z) then return nil end
        return Trusted.math.sqrt(x * x + y * y + z * z)
    end

    local function coordinateDistance(current, previous)
        if vectorMagnitude(current) == nil or vectorMagnitude(previous) == nil then return nil end
        local dx = current.x - previous.x
        local dy = current.y - previous.y
        local dz = current.z - previous.z
        return Trusted.math.sqrt(dx * dx + dy * dy + dz * dz)
    end

    local function compactValue(value)
        local valueType = Trusted.type(value)
        if valueType == 'boolean' or valueType == 'number' or valueType == 'string' then
            return Trusted.tostring(value):sub(1, 96)
        end
        if valueType == 'vector3' or valueType == 'table' then
            local x, y, z = value.x, value.y, value.z
            if finiteNumber(x) and finiteNumber(y) and finiteNumber(z) then
                return Trusted.string.format('%.3f,%.3f,%.3f', x, y, z)
            end
        end
        return valueType
    end

    local function evaluateRule(rule, values, history)
        if rule.kind == 'equality' then
            local left, right = values[rule.left], values[rule.right]
            if finiteNumber(left) and finiteNumber(right) and rule.epsilon then
                return Trusted.math.abs(left - right) > rule.epsilon
            end
            return left ~= right
        end
        if rule.kind == 'implication' then
            return values[rule.left] == true and values[rule.right] ~= true
        end
        if rule.kind == 'exclusive' then
            return values[rule.left] == true and values[rule.right] == true
        end
        if rule.kind == 'range' then
            local value = values[rule.value]
            return not finiteNumber(value) or value < rule.minimum or value > rule.maximum
        end
        if rule.kind == 'sequence' then
            if Trusted.type(rule.sequence) ~= 'function' then return false end
            return rule.sequence(values, history) == true
        end
        if rule.kind == 'cross-check' then
            local clientValue, serverValue = values[rule.client], values[rule.server]
            if serverValue == nil then return false end
            if finiteNumber(clientValue) and finiteNumber(serverValue) then
                return Trusted.math.abs(clientValue - serverValue) > (rule.epsilon or 0)
            end
            return clientValue ~= serverValue
        end
        return false
    end

    local rules = {
        {
            name = 'vehicle-handle-exists', kind = 'implication', left = 'vehiclePresent', right = 'vehicleExists',
            classification = 'stable', securityClass = 'integrity', confirmations = 3, windowMs = 12000,
            sample = function(ctx)
                local vehicle = pinned('GetVehiclePedIsIn', ctx.ped, false) or 0
                return { vehicle = vehicle, vehiclePresent = vehicle ~= 0,
                    vehicleExists = vehicle == 0 or pinned('DoesEntityExist', vehicle) == true }
            end,
        },
        {
            name = 'vehicle-state-equality', kind = 'equality', left = 'inVehicle', right = 'vehiclePresent',
            classification = 'transitional', securityClass = 'gameplay', detection = 'NoClip',
            confirmations = 3, windowMs = 12000,
            sample = function(ctx)
                local vehicle = pinned('GetVehiclePedIsIn', ctx.ped, false) or 0
                return { vehicle = vehicle, vehiclePresent = vehicle ~= 0,
                    inVehicle = pinned('IsPedInAnyVehicle', ctx.ped, false) == true }
            end,
        },
        {
            name = 'vehicle-onfoot-exclusive', kind = 'exclusive', left = 'inVehicle', right = 'onFoot',
            classification = 'transitional', securityClass = 'gameplay', detection = 'NoClip',
            confirmations = 3, windowMs = 12000,
            sample = function(ctx) return {
                inVehicle = pinned('IsPedInAnyVehicle', ctx.ped, false) == true,
                onFoot = pinned('IsPedOnFoot', ctx.ped) == true,
            } end,
        },
        {
            name = 'underwater-water-implication', kind = 'implication', left = 'underwater', right = 'waterState',
            classification = 'transitional', securityClass = 'gameplay', detection = 'NoClip',
            confirmations = 3, windowMs = 15000,
            sample = function(ctx)
                local swimming = pinned('IsPedSwimming', ctx.ped) == true
                local inWater = pinned('IsEntityInWater', ctx.ped) == true
                return { underwater = pinned('IsPedSwimmingUnderWater', ctx.ped) == true,
                    swimming = swimming, inWater = inWater, waterState = swimming or inWater }
            end,
        },
        {
            name = 'speed-velocity-equality', kind = 'equality', left = 'speed', right = 'velocityMagnitude', epsilon = 2.0,
            classification = 'stable', securityClass = 'gameplay', detection = 'NoClip',
            confirmations = 3, windowMs = 15000,
            sample = function(ctx) return {
                speed = pinned('GetEntitySpeed', ctx.ped),
                velocityMagnitude = vectorMagnitude(pinned('GetEntityVelocity', ctx.ped)),
            } end,
        },
        {
            name = 'coordinate-delta-sequence', kind = 'sequence',
            classification = 'telemetry-only', securityClass = 'gameplay', detection = 'NoClip',
            confirmations = 2, windowMs = 20000,
            sample = function(ctx) return {
                coords = pinned('GetEntityCoords', ctx.ped, false),
                speed = pinned('GetEntitySpeed', ctx.ped),
            } end,
            sequence = function(values, history)
                if not history or not finiteNumber(values.speed) then return false end
                local dt = (values.sampleAt - history.sampleAt) % 4294967296
                if dt < 250 or dt > 30000 then return false end
                local delta = coordinateDistance(values.coords, history.coords)
                if not finiteNumber(delta) then return false end
                values.coordinateDelta = delta
                values.allowedDelta = values.speed * (dt / 1000) + 12.0
                return delta > values.allowedDelta
            end,
        },
        {
            name = 'health-range', kind = 'range', value = 'health', minimum = 0, maximum = 10000,
            classification = 'stable', securityClass = 'integrity', confirmations = 3, windowMs = 15000,
            sample = function(ctx) return { health = pinned('GetEntityHealth', ctx.ped) } end,
        },
        {
            name = 'fatal-death-implication', kind = 'implication', left = 'fatal', right = 'deadState',
            classification = 'transitional', securityClass = 'gameplay', detection = 'AntiInvincible',
            confirmations = 3, windowMs = 15000,
            sample = function(ctx)
                local deadOrDying = pinned('IsPedDeadOrDying', ctx.ped, true) == true
                local entityDead = pinned('IsEntityDead', ctx.ped) == true
                return { fatal = pinned('IsPedFatallyInjured', ctx.ped) == true,
                    deadOrDying = deadOrDying, entityDead = entityDead, deadState = deadOrDying or entityDead }
            end,
        },
        {
            name = 'ped-player-climbing-implication', kind = 'implication', left = 'pedClimbing', right = 'playerClimbing',
            classification = 'telemetry-only', securityClass = 'gameplay', detection = 'NoClip',
            confirmations = 3, windowMs = 15000,
            sample = function(ctx) return {
                pedClimbing = pinned('IsPedClimbing', ctx.ped) == true,
                playerClimbing = pinned('IsPlayerClimbing', ctx.playerId) == true,
            } end,
        },
        {
            name = 'armed-selected-weapon-implication', kind = 'implication',
            left = 'armed', right = 'selectedWeaponPresent',
            classification = 'telemetry-only', securityClass = 'integrity',
            confirmations = 3, windowMs = 12000,
            sample = function(ctx)
                local selectedWeapon = pinned('GetSelectedPedWeapon', ctx.ped)
                return {
                    armed = pinned('IsPedArmed', ctx.ped, 7) == true,
                    selectedWeapon = selectedWeapon,
                    selectedWeaponPresent = finiteNumber(selectedWeapon) and selectedWeapon ~= 0,
                }
            end,
        },
        {
            name = 'server-speed-cross-check', kind = 'cross-check', client = 'speed', server = 'serverSpeed', epsilon = 3.0,
            classification = 'telemetry-only', securityClass = 'gameplay', detection = 'NoClip',
            confirmations = 3, windowMs = 15000,
            sample = function(ctx) return { speed = pinned('GetEntitySpeed', ctx.ped), serverSpeed = nil } end,
        },
    }

    local states = {}
    local entityGeneration, connectionGeneration = 0, 0
    local lastPed, lastModel, lastVehicle, lastSession = 0, 0, 0, nil
    local diagnosticCooldownMs = 30000

    threadRuntime.create(function() LPH_ATTRIBUTES(PRESET(FAST))
        local ruleContext = { ped = 0, playerId = -1, model = 0, vehicle = 0 }
        while true do
            waitForGameplayDetection(
                'nativeInvariant',
                trustedSessionState.sessionAdmittedAt == 0 and 1000 or Trusted.math.random(4900, 5100)
            )
            local startedAt = readClientTimer()
            local ped = pinned('PlayerPedId') or 0
            local playerId = pinned('PlayerId') or -1
            local model = ped ~= 0 and (pinned('GetEntityModel', ped) or 0) or 0
            local vehicle = ped ~= 0 and (pinned('GetVehiclePedIsIn', ped, false) or 0) or 0
            if sessionToken ~= lastSession then
                connectionGeneration = connectionGeneration + 1
                lastSession = sessionToken
                states = {}
            end
            if ped ~= lastPed or model ~= lastModel or vehicle ~= lastVehicle then
                entityGeneration = entityGeneration + 1
                lastPed, lastModel, lastVehicle = ped, model, vehicle
                states = {}
            end
            ruleContext.ped = ped
            ruleContext.playerId = playerId
            ruleContext.model = model
            ruleContext.vehicle = vehicle
            for ruleIndex = 1, #rules do
                local rule = rules[ruleIndex]
                local enabled = rule.securityClass == 'integrity'
                    or not rule.detection or isDetectionEnabled(rule.detection)
                if enabled and ped ~= 0 and playerId >= 0 then
                    local values = rule.sample(ruleContext) or {}
                    values.sampleAt = startedAt
                    local state = states[rule.name]
                    if not state then
                        state = { series = 0, firstAt = startedAt, lastResetReason = 'generation', history = nil }
                        states[rule.name] = state
                    end
                    local violation = evaluateRule(rule, values, state.history)
                    state.history = values
                    if violation then
                        if state.series == 0 or (startedAt - state.firstAt) % 4294967296 > rule.windowMs then
                            local resetReason = state.series == 0 and 'series-start' or 'window'
                            state.series = 1
                            state.firstAt = startedAt
                            state.lastResetReason = resetReason
                        else
                            state.series = state.series + 1
                        end
                        if state.series >= rule.confirmations
                            and (not state.lastReportedAt
                                or (startedAt - state.lastReportedAt) % 4294967296 >= diagnosticCooldownMs)
                            and sessionToken
                        then
                            state.lastReportedAt = startedAt
                            local leftKey = rule.left or rule.value or rule.client or 'coordinateDelta'
                            local rightKey = rule.right or rule.server or 'allowedDelta'
                            secureSend('native_invariant', {
                                rule = rule.name,
                                classification = rule.classification,
                                securityClass = rule.securityClass,
                                left = compactValue(values[leftKey]),
                                right = compactValue(values[rightKey]),
                                entityGeneration = entityGeneration,
                                connectionGeneration = connectionGeneration,
                                policyRevision = detectionConfigRevision,
                                sampleAt = startedAt,
                                series = state.series,
                                resetReason = state.lastResetReason,
                                elapsedMs = (readClientTimer() - startedAt) % 4294967296,
                            }, 'normal')
                        end
                    else
                        state.series = 0
                        state.firstAt = startedAt
                        state.lastResetReason = 'clean-sample'
                    end
                else
                    states[rule.name] = nil
                end
            end
            commitGameplayDetection('nativeInvariant', true)
        end
    end, 'nativeInvariant')
end)
