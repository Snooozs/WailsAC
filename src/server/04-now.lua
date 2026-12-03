end

CreateThread(function() LPH_ATTRIBUTES(PRESET(FAST))
    while true do
        Wait(CLIENT_HEARTBEAT_CHECK_INTERVAL_MS)
        local now = GetGameTimer()
        local schedulerGraceActive, monitorElapsed =
            WailsSessionSecurityPrivate.noteHeartbeatMonitorTick(now)
        if monitorElapsed > WailsSessionSecurityPrivate.heartbeatMonitorHitchThresholdMs then
            logDev(('heartbeat monitor scheduler hitch: elapsed_ms=%d grace_ms=%d'):format(
                monitorElapsed,
                WailsSessionSecurityPrivate.heartbeatMonitorHitchGraceMs
            ))
        end
        for src, lastSeenAt in pairs(heartbeatLastSeenAt) do
            local checkOk, checkError = pcall(function() LPH_ATTRIBUTES(PRESET(FAST))
            if schedulerGraceActive then
                heartbeatMissPending[src] = nil
            elseif WailsSessionSecurityPrivate.timerElapsed(now, lastSeenAt)
                > CLIENT_HEARTBEAT_MISS_THRESHOLD_MS
            then
                local pending = heartbeatMissPending[src]
                if type(pending) ~= 'table' or pending.lastSeenAt ~= lastSeenAt then
                    pending = { lastSeenAt = lastSeenAt, confirmations = 1 }
                    heartbeatMissPending[src] = pending
                    if not heartbeatContainment.isolate(src) then
                        WailsSessionSecurityPrivate.disconnectClientSession(
                            src,
                            '[WailsAC]\nHeartbeat containment failed.\nPlease reconnect.'
                        )
                    end
                else
                    pending.confirmations = math.min(
                        WailsSessionSecurityPrivate.heartbeatMissConfirmations,
                        (tonumber(pending.confirmations) or 1) + 1
                    )
                end

                if pending.confirmations >= WailsSessionSecurityPrivate.heartbeatMissConfirmations then
                    heartbeatMissPending[src] = nil
                    heartbeatWebrtcProbes[src] = nil
                    heartbeatLastSeenAt[src] = nil
                    local liveStateStillActive = didLiveStateOutliveHeartbeat(src, lastSeenAt, now)
                    WailsSessionSecurityPrivate.logProtectionChannelDesync(
                        src,
                        liveStateStillActive
                            and 'heartbeat_stale_live_state_active'
                            or 'heartbeat_stale_all_channels',
                        ('confirmations=%d stale_ms=%d monitor_ms=%d'):format(
                            pending.confirmations,
                            WailsSessionSecurityPrivate.timerElapsed(now, lastSeenAt),
                            monitorElapsed
                        )
                    )
                    WailsSessionSecurityPrivate.disconnectClientSession(
                        src,
                        liveStateStillActive
                            and '[WailsAC]\nClient protection channels desynchronized.\nPlease reconnect.'
                            or '[WailsAC]\nHeartbeat timed out.\nPlease reconnect.'
                    )
                end
            else
                heartbeatMissPending[src] = nil
                local heartbeatBatch = heartbeatKeyBatches[src]
                local policyLagActive = heartbeatBatch ~= nil
                    and heartbeatBatch.policyLagCount ~= nil
                if not policyLagActive and not heartbeatContainment.restore(src) then
                    WailsSessionSecurityPrivate.disconnectClientSession(
                        src,
                        '[WailsAC]\nHeartbeat containment could not be released.\nPlease reconnect.'
                    )
                end
            end
            end)
            if not checkOk then
                logPlayerWarn(src, ('Heartbeat monitor recovered from an internal check error: %s'):format(
                    tostring(checkError):sub(1, 160)
                ))
            end
        end
    end
end)

WailsSessionSecurityPrivate.retryableEvidenceTransportFaults = {
    replay = true,
    frame_rate_exceeded = true,
    message_kind_rate_exceeded = true,
}

WailsSessionSecurityPrivate.logOnlyTransportFaults = {
    detection_report_rate_exceeded = true,
    screenshot_rate_exceeded = true,
    ingame_admin_rate_exceeded = true,
    installed_holder_rate_exceeded = true,
    installed_intent_rate_exceeded = true,
    callsite_attest_rate_exceeded = true,
}

AddEventHandler(Wails.internalEvent('wails:transport:v2:violation'), function(
    capability,
    src,
    reason,
    detail,
    authenticated,
    transportSessionId,
    transportSessionEpoch
)
    if not guardInternalEvent(capability, 'wails:transport:v2:violation') then return end
    src = tonumber(src)
    if not src or GetPlayerName(src) == nil then return end
    local state = transportWatch[src]
    if not state or state.banning then return end
    if transportSessionId ~= state.transportSessionId
        or transportSessionEpoch ~= state.transportSessionEpoch
        or state.connectionEpoch ~= WailsSessionSecurityPrivate.connectionEpochs[src]
    then
        logPlayerDev(src, 'ignored stale secure-transport violation for a replaced connection')
        return
    end
    logPlayerDev(src, ('secure transport violation src=%s reason=%s detail=%s authenticated=%s'):format(
        src,
        tostring(reason),
        tostring(detail),
        tostring(authenticated == true)
    ))
    if WailsSessionSecurityPrivate.logOnlyTransportFaults[reason] == true then return end
    local pendingCapture = pendingEvidenceCaptures[src]
    if pendingCapture
        and WailsSessionSecurityPrivate.retryableEvidenceTransportFaults[reason] == true
        and type(WailsSessionSecurityPrivate.failEvidenceCapture) == 'function'
        and WailsSessionSecurityPrivate.failEvidenceCapture(
            src,
            pendingCapture,
            'retryable secure transport fault: ' .. tostring(reason),
            true
        )
    then
        logPlayerWarn(src, ('Evidence transport will retry after %s for %s.'):format(
            WailsSessionSecurityPrivate.boundedPublicDiagnostic(reason, 64),
            tostring(src)
        ))
        return
    end
    disconnectForTransportProtocolFault(
        src,
        state,
        ('%s (authenticated=%s)'):format(tostring(reason), tostring(authenticated == true))
    )
end)

CreateThread(function() LPH_ATTRIBUTES(PRESET(FAST))
    local LATE_INIT_SCAN_INTERVAL_MS = 1000
    local lateInitScanAt = 0
    while true do
        Wait(TRANSPORT_LOOP_INTERVAL_MS)
        local now = GetGameTimer()
        WailsSessionSecurityPrivate.noteBootstrapWatchdogTick(now)

        if not protectionGateOpen then
            for _, state in pairs(transportWatch) do
                if state.spawned and not state.ready then
                    state.initDeadline = now + TRANSPORT_INIT_TIMEOUT_MS
                end
            end
        else
            if WailsSessionSecurityPrivate.timerReached(now, lateInitScanAt) then
                lateInitScanAt = now + LATE_INIT_SCAN_INTERVAL_MS
                for _, playerId in ipairs(GetPlayers()) do
                    local src = tonumber(playerId)
                    if src and not sessionTokens[src] then
                        sendClientInit(src, true)
                    end
                end
            end

            for src in pairs(sessionTokens) do
                if GetPlayerName(src) == nil then
                    sessionTokens[src] = nil
                    transportWatch[src] = nil
                    ingress():wailsTransportDestroySession(src)
                else
                    local state = transportWatch[src]
                    if not state then
                        state = newTransportWatchState(src)
                        transportWatch[src] = state
                    end

                    local steadyLiveness = crossChannelLiveness[src]
                    -- Every check below needs a missing handshake or a missing readiness confirmation.
                    if not (state.banning or (state.ready and steadyLiveness and steadyLiveness.clientReadyConfirmed)) then
                        if not state.banning and not state.ready and not state.spawned then
                            markSpawnedIfMoved(src, state, now)
                        end

                        local liveness = crossChannelLiveness[src]
                        if not state.banning and not WailsSessionSecurityPrivate.reassertBootstrapIsolation(src, state, now) then
                            state.banning = true
                            DropPlayer(src, '[WailsAC]\nClient protection isolation could not be reasserted. Please reconnect.')
                        end

                        if not state.banning
                            and not state.ready
                            and WailsSessionSecurityPrivate.timerReached(now, state.initDeadline)
                        then
                            state.banning = true
                            logPlayerDev(src, 'transport bootstrap never completed; disconnecting')
                            pcall(WailsSessionSecurityPrivate.noteJoinTimeout, src, 'bootstrap')
                            WailsSessionSecurityPrivate.emitSupportNotice(
                                'Bootstrap timeout',
                                ('A client did not finish the secure handshake within %ds of spawning and was disconnected (reached: %s). No ban was issued.'):format(
                                    math.floor(TRANSPORT_INIT_TIMEOUT_MS / 1000),
                                    WailsSessionSecurityPrivate.supportStageSummary(state)
                                )
                            )
                            DropPlayer(src, '[WailsAC]\nHeartbeat could not start (2).\nPlease reconnect.')
                        end

                        if not state.banning
                            and (not liveness or not liveness.clientReadyConfirmed)
                            and WailsSessionSecurityPrivate.timerReached(now, state.heartbeatDeadline)
                        then
                            state.banning = true
                            logPlayerDev(src, 'client readiness never confirmed; disconnecting')
                            pcall(WailsSessionSecurityPrivate.noteJoinTimeout, src, 'readiness')
                            WailsSessionSecurityPrivate.emitSupportNotice(
                                'Readiness timeout',
                                ('A client did not confirm readiness within %ds and was disconnected (reached: %s). No ban was issued.'):format(
                                    math.floor(HEARTBEAT_FIRST_MISS_GRACE_MS / 1000),
                                    WailsSessionSecurityPrivate.supportStageSummary(state)
                                )
                            )
                            DropPlayer(src, '[WailsAC]\nClient protection did not become ready.\nPlease reconnect.')
                        end
                    end
                end
            end
        end
    end
end)

RegisterNetEvent('wails:transportInitFailed')
AddEventHandler('wails:transportInitFailed', function(
    code,
    detail,
    token,
    transportSessionId,
    transportSessionEpoch
)
    local src = source
    local state = transportWatch[src]
    if not WailsSessionSecurityPrivate.matchesCurrentPublicSession(
        src,
        token,
        transportSessionId,
        transportSessionEpoch
    ) or state.ready then
        return
    end
    logPlayerWarn(src, ('Secure client transport failed to initialize for %s: %s (%s)'):format(
        tostring(src),
        WailsSessionSecurityPrivate.boundedPublicDiagnostic(code, 96),
        WailsSessionSecurityPrivate.boundedPublicDiagnostic(detail, 160)
    ))
    WailsSessionSecurityPrivate.disconnectClientSession(
        src,
        '[WailsAC]\nHeartbeat could not start (4).\nPlease reconnect.'
    )
end)

RegisterNetEvent('wails:clientProtocolFailure')
AddEventHandler('wails:clientProtocolFailure', function(
    code,
    detail,
    token,
    transportSessionId,
    transportSessionEpoch
)
    local src = source
    if not WailsSessionSecurityPrivate.matchesCurrentPublicSession(
        src,
        token,
        transportSessionId,
        transportSessionEpoch
    ) then
        return
    end
    logPlayerWarn(src, ('Client rejected an authoritative protection update: %s (%s)'):format(
        WailsSessionSecurityPrivate.boundedPublicDiagnostic(code, 96),
        WailsSessionSecurityPrivate.boundedPublicDiagnostic(detail, 160)
    ))
    WailsSessionSecurityPrivate.disconnectClientSession(
        src,
        '[WailsAC]\nClient protection update failed.\nPlease reconnect.'
    )
end)

RegisterNetEvent('wails:installedActionObservation')
AddEventHandler('wails:installedActionObservation', function(
    originResource,
    nativeName,
    detail,
    token,
    transportSessionId,
    transportSessionEpoch
)
    local src = source
    if not WailsSessionSecurityPrivate.matchesCurrentPublicSession(
        src,
        token,
        transportSessionId,
        transportSessionEpoch
    ) or type(nativeName) ~= 'string' then
        return
    end
    local weaponHandover = nativeName == 'GiveWeaponToPed' or nativeName == 'GiveDelayedWeaponToPed'
    if not allowRequest(src, weaponHandover and 'installedweapon' or 'installed') then
        if weaponHandover then logPlayerDev(src, 'weapon handover observation refused: rate limit') end
        return
    end
    if not WailsSessionSecurityPrivate.isInstalledIntegrationResource(originResource) then
        if weaponHandover then
            logPlayerDev(src, ('weapon handover observation refused: %s is not an integrated resource (manifest marker, resource state or IgnoredScripts)'):format(
                type(originResource) == 'string' and originResource:sub(1, 64):gsub('[^%w_.%-]', '?') or 'unknown'
            ))
        end
        pcall(WailsSessionSecurityPrivate.noteScriptAction, src, 'client', originResource, nativeName,
            WailsSessionSecurityPrivate.installedActionNativeCategories[nativeName], 'not-integrated')
        return
    end
    local action = WailsSessionSecurityPrivate.installedActionNativeCategories[nativeName]
    if type(action) ~= 'string' then return end
    pcall(WailsSessionSecurityPrivate.noteScriptAction, src, 'client', originResource, nativeName, action, 'observed')
    if action == 'movement' then
        WailsSessionSecurityPrivate.recordClientMovementWitness(src, originResource, detail, nativeName)
    elseif nativeName == 'SetRunSprintMultiplierForPlayer' or nativeName == 'SetSwimMultiplierForPlayer'
        or nativeName == 'SetPedMoveRateOverride'
    then
        WailsSessionSecurityPrivate.recordClientSprintWitness(src, originResource)
    elseif nativeName == 'SetPlayerModel' then
        WailsSessionSecurityPrivate.recordClientAppearanceWitness(src, originResource)
    elseif nativeName == 'GiveWeaponToPed' or nativeName == 'GiveDelayedWeaponToPed' then
        WailsSessionSecurityPrivate.recordClientWeaponWitness(src, originResource, detail)
    elseif nativeName == 'SetEntityHealth' or nativeName == 'ResurrectPed'
        or nativeName == 'ReviveInjuredPed' or nativeName == 'NetworkResurrectLocalPlayer'
    then
        WailsSessionSecurityPrivate.recordClientHealthRefillWitness(src, originResource, nativeName)
    end
end)

WailsSessionSecurityPrivate.isInstalledEventProtectionReady = function(src)
    local state = crossChannelLiveness[src]
    return state ~= nil and state.clientReadyConfirmed == true
end

function WailsSessionSecurityPrivate.validInstalledEventPayload(payload)
    return type(payload) == 'table' and payload.valid == true
        and payload.rpcName ~= false
        and type(payload.count) == 'number' and payload.count == math.floor(payload.count)
        and payload.count >= 0 and payload.count <= 32
        and type(payload.bytes) == 'number' and payload.bytes == math.floor(payload.bytes)
        and payload.bytes >= 0 and payload.bytes <= 65536
        and type(payload.depth) == 'number' and payload.depth == math.floor(payload.depth)
        and payload.depth >= 0 and payload.depth <= 6
end

function WailsSessionSecurityPrivate.hasExactInstalledEventOrigin(_, eventName)
    local luaPrefix = 'lua\0' .. eventName .. '\0'
    local jsPrefix = 'js\0' .. eventName .. '\0'
    for _, resource in pairs(WailsSessionSecurityPrivate.sharedInstallerResourceCatalog) do
        if resource.status == 'instrumented' then
            for callsiteKey in pairs(resource.outgoing) do
                if callsiteKey:sub(1, #luaPrefix) == luaPrefix
                    or callsiteKey:sub(1, #jsPrefix) == jsPrefix
                then
                    return true
                end
            end
        end
    end
    return false
end

function WailsSessionSecurityPrivate.allowInstalledEventJoinCompatibility(
    src,
    invokingResource,
    runtimeKind,
    eventName,
    payload
)
    if WailsSessionSecurityPrivate.sharedInstallerAdmissionState ~= 'compatibility_ready'
        or not WailsSessionSecurityPrivate.validInstalledEventPayload(payload)
    then
        return false
    end
    local state = crossChannelLiveness[src]
    if not state or type(state.installedEventCompatibilityUntil) ~= 'number'
        or WailsSessionSecurityPrivate.timerReached(
            GetGameTimer(),
            state.installedEventCompatibilityUntil
        )
    then
        return false
    end
    local rpcName = WailsSessionSecurityPrivate.normalizeInstalledRpcName(payload.rpcName)
    local resource = WailsSessionSecurityPrivate.sharedInstallerResourceCatalog[invokingResource]
    if not resource or resource.status ~= 'instrumented' or resource.exact == true
        or rpcName ~= nil or WailsSessionSecurityPrivate.isCriticalInstalledEventName(eventName)
        or not WailsSessionSecurityPrivate.isStartupInstalledEventName(eventName)
        or WailsSessionSecurityPrivate.hasExactInstalledEventOrigin(runtimeKind, eventName)
    then
        return false
    end
    local allowed = WailsSessionSecurityPrivate.allowInstalledEventPolicy(
        src,
        invokingResource,
        invokingResource,
        eventName,
        nil,
        payload
    )
    return allowed == true
end

WailsSessionSecurityPrivate.autoClientLoaderBroker = {
    requestEvent = '__wails_clientloader:request',
    chunkAckEvent = '__wails_clientloader:chunk-ack',
    bootstrapEvent = '__wails_clientloader:bootstrap',
    bootstrapAckEvent = '__wails_clientloader:bootstrap-ack',
    failureEvent = '__wails_clientloader:failure',
    successEvent = '__wails_clientloader:success',
    successAckEvent = '__wails_clientloader:success-ack',
    timeoutMs = 80000,
    resendMs = 3000,
    chunkWindow = 16,
    frameBytes = 100 * 1024,
    maxFiles = 1024,
    maxPayloadBytes = 200 * 1024 * 1024,
    chunkBytes = 64 * 1024,
    maxChunksPerFile = 4096,
    latentBps = GetConvarInt('wails_clientloader_bps', 4 * 1024 * 1024),
    payloads = {},
    players = {},
}

WailsSessionSecurityPrivate.normalizeAutoClientLoaderResource = function(value)
    if type(value) ~= 'string' or #value < 1 or #value > 128 or value:find('[^%w_.%-]') then
        return nil
    end
    if value:lower() == 'monitor' then return nil end
    return value
end

WailsSessionSecurityPrivate.autoClientLoaderSafePath = function(value)
    if type(value) ~= 'string'
        or #value < 1
        or #value > 1024
        or value:find('[%z\r\n]')
        or value:sub(1, 1) == '@'
        or value:sub(1, 1) == '/'
        or value:match('^%a:[/\\]')
    then
        return false
    end
    local normalized = value:gsub('\\', '/')
    for segment in normalized:gmatch('[^/]+') do
        if segment == '..' then return false end
    end
    return normalized:lower():sub(-4) == '.lua'
end

WailsSessionSecurityPrivate.autoClientLoaderHash = function(value)
    local hash = 5381
    for index = 1, #value do
        hash = ((hash * 33) + string.byte(value, index)) % 0xFFFFFFFF
    end
    return hash
end

WailsSessionSecurityPrivate.base64Alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
WailsSessionSecurityPrivate.base64Encode = function(value) LPH_ATTRIBUTES(VM(NONE))
    local alphabet = WailsSessionSecurityPrivate.base64Alphabet
    local sub, byte, floor = string.sub, string.byte, math.floor
    local out, length = {}, #value
    for index = 1, length, 3 do
        local a, b, c = byte(value, index, index + 2)
        local n = a * 65536 + (b or 0) * 256 + (c or 0)
        local c1, c2 = floor(n / 262144) % 64, floor(n / 4096) % 64
        local c3, c4 = floor(n / 64) % 64, n % 64
        out[#out + 1] = sub(alphabet, c1 + 1, c1 + 1) .. sub(alphabet, c2 + 1, c2 + 1)
            .. (b and sub(alphabet, c3 + 1, c3 + 1) or '=')
            .. (c and sub(alphabet, c4 + 1, c4 + 1) or '=')
    end
    return table.concat(out)
end

WailsSessionSecurityPrivate.prepareAutoClientLoaderPayload = function(targetResource)
    local cached = WailsSessionSecurityPrivate.autoClientLoaderBroker.payloads[targetResource]
    if cached then return cached end
    if not WailsSessionSecurityPrivate.isAutoClientLoaderResource(targetResource) then
        return nil, 'resource_not_managed'
    end

    local countOk, metadataCount = trustedPcall(
        GetNumResourceMetadata,
        targetResource,
        'clientloader'
    )
    metadataCount = countOk and tonumber(metadataCount) or nil
    if not metadataCount or metadataCount ~= math.floor(metadataCount)
        or metadataCount < 1 or metadataCount > WailsSessionSecurityPrivate.autoClientLoaderBroker.maxFiles
    then
        return nil, 'invalid_metadata_count'
    end

    local payload = {}
    local payloadBytes = 0
    for metadataIndex = 0, metadataCount - 1 do
        local metadataOk, fileName = trustedPcall(
            GetResourceMetadata,
            targetResource,
            'clientloader',
            metadataIndex
        )
        if not metadataOk or not WailsSessionSecurityPrivate.autoClientLoaderSafePath(fileName) then
            return nil, 'invalid_path'
        end
        local readOk, fileCode = trustedPcall(trustedLoadResourceFile, targetResource, fileName)
        if not readOk or type(fileCode) ~= 'string' then
            return nil, 'file_unavailable'
        end
        payloadBytes = payloadBytes + #fileName + #fileCode + 64
        if payloadBytes > WailsSessionSecurityPrivate.autoClientLoaderBroker.maxPayloadBytes then
            return nil, 'payload_too_large'
        end
        payload[#payload + 1] = {
            fileName = fileName,
            fileCode = fileCode,
            checksum = WailsSessionSecurityPrivate.autoClientLoaderHash(fileCode),
        }
    end

    cached = { files = payload, bytes = payloadBytes }
    WailsSessionSecurityPrivate.autoClientLoaderBroker.payloads[targetResource] = cached
    return cached
end

WailsSessionSecurityPrivate.isAutoClientLoaderSessionReady = function(targetId)
    if Wails.RuntimeSettings.AutoClientLoader ~= true
        or not protectionGateOpen
        or not targetId
        or targetId ~= math.floor(targetId)
        or GetPlayerName(targetId) == nil
        or type(sessionTokens[targetId]) ~= 'string'
    then
        return false
    end
    local transportState = transportWatch[targetId]
    return transportState ~= nil
        and transportState.ready == true
        and transportState.banning ~= true
        and transportState.connectionEpoch == WailsSessionSecurityPrivate.connectionEpochs[targetId]
end

WailsSessionSecurityPrivate.collectAutoClientLoaderResources = function()
    local resources = {}
    local countOk, resourceCount = trustedPcall(GetNumResources)
    resourceCount = countOk and tonumber(resourceCount) or 0
    if not resourceCount or resourceCount < 0 or resourceCount > 2048 then return resources end
    for resourceIndex = 0, resourceCount - 1 do
        local nameOk, targetResource = trustedPcall(GetResourceByFindIndex, resourceIndex)
        if nameOk and WailsSessionSecurityPrivate.normalizeAutoClientLoaderResource(targetResource)
            and WailsSessionSecurityPrivate.isAutoClientLoaderResource(targetResource)
        then
            resources[targetResource] = true
        end
    end
    return resources
end

WailsSessionSecurityPrivate.forgetAutoClientLoaderResource = function(targetResource)
    for _, state in pairs(WailsSessionSecurityPrivate.autoClientLoaderBroker.players) do
        if type(state) == 'table' then
            state.completed[targetResource] = nil
            state.delivered[targetResource] = nil
            state.requested[targetResource] = nil
            state.queuedResources[targetResource] = nil
            if state.finished == true then state.finished = false end
        end
    end
end

WailsSessionSecurityPrivate.autoClientLoaderStateCurrent = function(targetId, state)
    return type(state) == 'table'
        and WailsSessionSecurityPrivate.autoClientLoaderBroker.players[targetId] == state
        and state.failed ~= true
        and state.finished ~= true
        and GetPlayerName(targetId) ~= nil
end

WailsSessionSecurityPrivate.failAutoClientLoaderPlayer = function(targetId, state, reason, missing)
    if not WailsSessionSecurityPrivate.autoClientLoaderStateCurrent(targetId, state) then return false end
    state.failed = true
    state.transferQueue = {}
    for targetResource, delivery in pairs(state.delivered or {}) do
        if type(delivery) == 'table' and delivery.bootstrapStarted == true then
            WailsSessionSecurityPrivate.completeAutoClientLoaderBootstrap(
                targetId,
                targetResource,
                true
            )
        end
    end
    print(('[Wails] Auto Clientloader %s for player %d%s.'):format(
        tostring(reason or 'failed'),
        targetId,
        type(missing) == 'table' and #missing > 0 and ('; missing: ' .. table.concat(missing, ', ')) or ''
    ))
    DropPlayer(targetId, '[WailsAC]\nAuto Clientloader could not initialize this server.\nPlease reconnect.')
    return true
end

WailsSessionSecurityPrivate.autoClientLoaderReleaseReady = function(targetId)
    if Wails.RuntimeSettings.AutoClientLoader ~= true then return true end
    local state = WailsSessionSecurityPrivate.trackAutoClientLoaderPlayer(targetId)
    if not state then return true end
    if state.failed then return false end
    return state.finished == true or next(state.expected) == nil
end

WailsSessionSecurityPrivate.finishAutoClientLoaderPlayer = function(targetId, state)
    if not WailsSessionSecurityPrivate.autoClientLoaderStateCurrent(targetId, state) then return false end
    for targetResource in pairs(state.expected) do
        if state.completed[targetResource] ~= true then return false end
    end
    state.finished = true
    state.transferQueue = {}
    state.delivered = {}
    logPlayerDev(targetId, 'auto clientloader verified all resources; broker stopped for this player')
    TriggerClientEvent(WailsSessionSecurityPrivate.heartbeatNowEvent, targetId, sessionTokens[targetId])
    return true
end

WailsSessionSecurityPrivate.startAutoClientLoaderDiscoveryDeadline = function(targetId, state)
    if not WailsSessionSecurityPrivate.autoClientLoaderStateCurrent(targetId, state)
        or state.discoveryStarted == true
    then
        return
    end
    state.discoveryStarted = true
    CreateThread(function()
        Wait(WailsSessionSecurityPrivate.autoClientLoaderBroker.timeoutMs)
        if not WailsSessionSecurityPrivate.autoClientLoaderStateCurrent(targetId, state) then return end
        local missing = {}
        for targetResource in pairs(state.expected) do
            if state.requested[targetResource] ~= true then missing[#missing + 1] = targetResource end
        end
        if #missing == 0 then return end
        table.sort(missing)
        WailsSessionSecurityPrivate.failAutoClientLoaderPlayer(
            targetId,
            state,
            'did not receive every managed resource request',
            missing
        )
    end)
end

WailsSessionSecurityPrivate.startAutoClientLoaderDeliveryDeadline = function(
    targetId,
    state,
    targetResource,
    delivery
)
    if delivery.deadlineStarted == true then return end
    delivery.deadlineStarted = true
    delivery.startedAt = GetGameTimer()
    CreateThread(function()
        local completions
        repeat
            completions = state.completions
            Wait(WailsSessionSecurityPrivate.autoClientLoaderBroker.timeoutMs)
            if not WailsSessionSecurityPrivate.autoClientLoaderStateCurrent(targetId, state)
                or state.completed[targetResource] == true
                or state.delivered[targetResource] ~= delivery
            then
                return
            end
        until state.completions == completions
        WailsSessionSecurityPrivate.failAutoClientLoaderPlayer(
            targetId,
            state,
            ('timed out while transferring %s'):format(targetResource),
            { targetResource }
        )
    end)
end

WailsSessionSecurityPrivate.autoClientLoaderFileChunkCount = function(fileCode)
    if type(fileCode) ~= 'string' then return nil end
    return math.max(1, math.ceil(
        #fileCode / WailsSessionSecurityPrivate.autoClientLoaderBroker.chunkBytes
    ))
end

WailsSessionSecurityPrivate.autoClientLoaderAllChunksAcknowledged = function(delivery)
    if type(delivery) ~= 'table' or type(delivery.prepared) ~= 'table'
        or type(delivery.prepared.files) ~= 'table'
    then
        return false
    end
    for fileIndex, entry in ipairs(delivery.prepared.files) do
        local chunkCount = WailsSessionSecurityPrivate.autoClientLoaderFileChunkCount(entry.fileCode)
        local acknowledgements = delivery.ackedChunks[fileIndex]
        if not chunkCount or type(acknowledgements) ~= 'table' then return false end
        for chunkIndex = 1, chunkCount do
            if acknowledgements[chunkIndex] ~= true then return false end
        end
    end
    return true
end

WailsSessionSecurityPrivate.logAutoClientLoaderStep = function(targetId, state, step, targetResource)
    if state.firstRequestAt == nil then state.firstRequestAt = GetGameTimer() end
    logPlayerDev(targetId, ('auto clientloader %s %s at=%dms'):format(
        step,
        targetResource,
        WailsSessionSecurityPrivate.timerElapsed(GetGameTimer(), state.firstRequestAt)
    ))
end

WailsSessionSecurityPrivate.sendAutoClientLoaderStatus = function(
    targetId,
    targetResource,
    delivery
)
    TriggerClientEvent(
        '__wails_clientloader:status',
        targetId,
        targetResource,
        delivery.token
    )
end

WailsSessionSecurityPrivate.startAutoClientLoaderTransferWorker = function(targetId, state)
    if not WailsSessionSecurityPrivate.autoClientLoaderStateCurrent(targetId, state)
        or state.transferWorkerRunning == true
    then
        return
    end
    state.transferWorkerRunning = true
    CreateThread(function()
        local broker = WailsSessionSecurityPrivate.autoClientLoaderBroker
        local safeBps = math.max(1024, tonumber(broker.latentBps) or 1024)
        local inFlight = {}
        local pending, pendingBytes = {}, 0
        local function playerCurrent()
            return WailsSessionSecurityPrivate.autoClientLoaderStateCurrent(targetId, state)
        end
        local function wanted(item)
            return state.delivered[item.resource] == item.delivery and state.completed[item.resource] ~= true
        end
        local function pause(ms)
            Wait(ms)
            for index = 1, #inFlight do inFlight[index].age = inFlight[index].age + ms end
        end
        local function sendFrames(items)
            local index = 1
            while index <= #items do
                local frame, chunks, bytes = {}, {}, 0
                while index <= #items and (#chunks == 0 or bytes + items[index].bytes <= broker.frameBytes) do
                    local item = items[index]
                    item.age = 0
                    item.frame = frame
                    chunks[#chunks + 1] = item.payload
                    bytes = bytes + item.bytes
                    index = index + 1
                end
                sendSecureControl(targetId, 'clientloader_chunks', { chunks = chunks })
                pause(math.max(1, math.ceil((bytes * 1000) / safeBps)))
            end
        end
        local function settle()
            local outstanding, overdue = {}, {}
            for _, item in ipairs(inFlight) do
                if wanted(item) then
                    local acknowledged = item.delivery.ackedChunks[item.fileIndex]
                    if not (acknowledged and acknowledged[item.chunkIndex] == true) then
                        outstanding[#outstanding + 1] = item
                        if item.age >= broker.resendMs then overdue[#overdue + 1] = item end
                    elseif item.delivery.transferLogged ~= true
                        and WailsSessionSecurityPrivate.autoClientLoaderAllChunksAcknowledged(item.delivery)
                    then
                        item.delivery.transferLogged = true
                        WailsSessionSecurityPrivate.logAutoClientLoaderStep(targetId, state, 'transferred', item.resource)
                    end
                end
            end
            inFlight = outstanding
            if #overdue > 0 and playerCurrent() then sendFrames(overdue) end
            local frames, count = {}, 0
            for _, item in ipairs(inFlight) do
                if not frames[item.frame] then
                    frames[item.frame] = true
                    count = count + 1
                end
            end
            return count
        end
        local function flush()
            while playerCurrent() and settle() >= broker.chunkWindow do pause(50) end
            local items = {}
            for _, item in ipairs(pending) do
                if wanted(item) then items[#items + 1] = item end
            end
            pending, pendingBytes = {}, 0
            if #items == 0 or not playerCurrent() then return end
            for _, item in ipairs(items) do inFlight[#inFlight + 1] = item end
            sendFrames(items)
        end

        while playerCurrent() do
            local targetResource = table.remove(state.transferQueue, 1)
            if targetResource == nil then
                if #pending > 0 then
                    flush()
                elseif settle() == 0 then
                    break
                else
                    pause(50)
                end
            else
                state.queuedResources[targetResource] = nil
                local delivery = state.delivered[targetResource]
                if type(delivery) == 'table' and state.completed[targetResource] ~= true then
                    delivery.transferStarted = true
                    WailsSessionSecurityPrivate.startAutoClientLoaderDeliveryDeadline(
                        targetId,
                        state,
                        targetResource,
                        delivery
                    )
                    for fileIndex, entry in ipairs(delivery.prepared.files) do
                        local chunkCount = WailsSessionSecurityPrivate.autoClientLoaderFileChunkCount(
                            entry.fileCode
                        )
                        if not chunkCount or chunkCount > broker.maxChunksPerFile then
                            WailsSessionSecurityPrivate.failAutoClientLoaderPlayer(
                                targetId,
                                state,
                                'encountered an invalid chunk count',
                                { targetResource }
                            )
                            break
                        end
                        delivery.ackedChunks[fileIndex] = delivery.ackedChunks[fileIndex] or {}
                        local chunkChecksums = entry.chunkChecksums
                        if chunkChecksums == nil then
                            chunkChecksums = {}
                            entry.chunkChecksums = chunkChecksums
                        end
                        local chunkEncoded = entry.chunkEncoded
                        if chunkEncoded == nil then
                            chunkEncoded = {}
                            entry.chunkEncoded = chunkEncoded
                        end
                        for chunkIndex = 1, chunkCount do
                            if delivery.ackedChunks[fileIndex][chunkIndex] ~= true then
                                local firstByte = (chunkIndex - 1) * broker.chunkBytes + 1
                                local chunkChecksum = chunkChecksums[chunkIndex]
                                local encoded = chunkEncoded[chunkIndex]
                                if chunkChecksum == nil or encoded == nil then
                                    local chunkData = entry.fileCode:sub(
                                        firstByte,
                                        firstByte + broker.chunkBytes - 1
                                    )
                                    if chunkChecksum == nil then
                                        chunkChecksum = WailsSessionSecurityPrivate.autoClientLoaderHash(chunkData)
                                        chunkChecksums[chunkIndex] = chunkChecksum
                                    end
                                    if encoded == nil then
                                        encoded = WailsSessionSecurityPrivate.base64Encode(chunkData)
                                        chunkEncoded[chunkIndex] = encoded
                                    end
                                end
                                local item = {
                                    resource = targetResource,
                                    delivery = delivery,
                                    fileIndex = fileIndex,
                                    chunkIndex = chunkIndex,
                                    age = 0,
                                    bytes = #encoded + #entry.fileName + #targetResource
                                        + #delivery.token + 256,
                                    payload = {
                                        resource = targetResource,
                                        token = delivery.token,
                                        fileCount = #delivery.prepared.files,
                                        fileIndex = fileIndex,
                                        fileName = entry.fileName,
                                        fileChecksum = entry.checksum,
                                        chunkIndex = chunkIndex,
                                        chunkCount = chunkCount,
                                        data = encoded,
                                        chunkChecksum = chunkChecksum,
                                    },
                                }
                                if #pending > 0 and pendingBytes + item.bytes > broker.frameBytes then flush() end
                                pending[#pending + 1] = item
                                pendingBytes = pendingBytes + item.bytes
                            end
                        end
                        if not playerCurrent() or state.delivered[targetResource] ~= delivery then break end
                    end
                end
            end
        end
        state.transferWorkerRunning = false
        if WailsSessionSecurityPrivate.autoClientLoaderStateCurrent(targetId, state)
            and #state.transferQueue > 0
        then
            WailsSessionSecurityPrivate.startAutoClientLoaderTransferWorker(targetId, state)
        end
    end)
end

WailsSessionSecurityPrivate.trackAutoClientLoaderPlayer = function(targetId)
    if Wails.RuntimeSettings.AutoClientLoader ~= true or not targetId or targetId <= 0 then return nil end
    local connectionEpoch = WailsSessionSecurityPrivate.ensureConnectionEpoch(targetId)
    local state = WailsSessionSecurityPrivate.autoClientLoaderBroker.players[targetId]
    if state and state.connectionEpoch == connectionEpoch then return state end
    state = {
        connectionEpoch = connectionEpoch,
        expected = WailsSessionSecurityPrivate.collectAutoClientLoaderResources(),
        delivered = {},
        completed = {},
        completions = 0,
        requested = {},
        transferQueue = {},
        queuedResources = {},
        failed = false,
        finished = false,
    }
    WailsSessionSecurityPrivate.autoClientLoaderBroker.players[targetId] = state
    CreateThread(function()
        while WailsSessionSecurityPrivate.autoClientLoaderStateCurrent(targetId, state) do
            if WailsSessionSecurityPrivate.isAutoClientLoaderSessionReady(targetId) then
                WailsSessionSecurityPrivate.startAutoClientLoaderDiscoveryDeadline(targetId, state)
                return
            end
            Wait(250)
        end
    end)
    return state
end

RegisterNetEvent(WailsSessionSecurityPrivate.autoClientLoaderBroker.requestEvent)
AddEventHandler(WailsSessionSecurityPrivate.autoClientLoaderBroker.requestEvent, function(resourceValue)
    local targetId = tonumber(source)
    if not targetId or not allowRequest(targetId, 'clientloader') then return end
    local targetResource = WailsSessionSecurityPrivate.normalizeAutoClientLoaderResource(resourceValue)
    if not targetId or targetId <= 0 or not targetResource
        or not WailsSessionSecurityPrivate.isAutoClientLoaderResource(targetResource)
    then
        return
    end
    local state = WailsSessionSecurityPrivate.trackAutoClientLoaderPlayer(targetId)
    if not state or state.failed or state.finished or state.completed[targetResource] then return end
    state.expected[targetResource] = true
    if not WailsSessionSecurityPrivate.isAutoClientLoaderSessionReady(targetId) then return end
    state.requested[targetResource] = true
    WailsSessionSecurityPrivate.startAutoClientLoaderDiscoveryDeadline(targetId, state)

    local prepared, preparationError = WailsSessionSecurityPrivate.prepareAutoClientLoaderPayload(targetResource)
    if not prepared then
        WailsSessionSecurityPrivate.failAutoClientLoaderPlayer(
            targetId,
            state,
            ('could not prepare %s: %s'):format(targetResource, tostring(preparationError)),
            { targetResource }
        )
        return
    end

    local delivery = state.delivered[targetResource]
    if not delivery then
        delivery = {
            token = generateToken(),
            prepared = prepared,
            ackedChunks = {},
        }
        state.delivered[targetResource] = delivery
        WailsSessionSecurityPrivate.logAutoClientLoaderStep(targetId, state, 'request accepted for', targetResource)
    end
    prepared = delivery.prepared
    WailsSessionSecurityPrivate.sendAutoClientLoaderStatus(targetId, targetResource, delivery)

    if delivery.transferStarted ~= true and state.queuedResources[targetResource] ~= true then
        state.queuedResources[targetResource] = true
        state.transferQueue[#state.transferQueue + 1] = targetResource
        WailsSessionSecurityPrivate.startAutoClientLoaderTransferWorker(targetId, state)
    end
end)

RegisterNetEvent(WailsSessionSecurityPrivate.autoClientLoaderBroker.chunkAckEvent)
AddEventHandler(WailsSessionSecurityPrivate.autoClientLoaderBroker.chunkAckEvent, function(acks)
    local targetId = tonumber(source)
    if not targetId or not allowRequest(targetId, 'clientloaderack') then return end
    local state = WailsSessionSecurityPrivate.autoClientLoaderBroker.players[targetId]
    if type(acks) ~= 'table' or #acks < 1 or #acks > 512
        or not WailsSessionSecurityPrivate.autoClientLoaderStateCurrent(targetId, state)
        or not WailsSessionSecurityPrivate.isAutoClientLoaderSessionReady(targetId)
    then
        return
    end
    local now = GetGameTimer()
    for index = 1, #acks do
        local ack = acks[index]
        local targetResource = type(ack) == 'table'
            and WailsSessionSecurityPrivate.normalizeAutoClientLoaderResource(ack[1]) or nil
        local delivery = targetResource and state.delivered[targetResource] or nil
        local fileIndex, chunkIndex = type(ack) == 'table' and ack[3] or nil, type(ack) == 'table' and ack[4] or nil
        if type(delivery) == 'table' and delivery.transferStarted == true
            and type(ack[2]) == 'string' and ack[2] == delivery.token
            and type(fileIndex) == 'number' and fileIndex == math.floor(fileIndex)
            and type(chunkIndex) == 'number' and chunkIndex == math.floor(chunkIndex)
        then
            local entry = delivery.prepared.files[fileIndex]
            local chunkCount = entry
                and WailsSessionSecurityPrivate.autoClientLoaderFileChunkCount(entry.fileCode) or nil
            if chunkCount and chunkIndex >= 1 and chunkIndex <= chunkCount then
                delivery.ackedChunks[fileIndex] = delivery.ackedChunks[fileIndex] or {}
                delivery.ackedChunks[fileIndex][chunkIndex] = true
                delivery.lastProgressAt = now
            end
        end
    end
end)

RegisterNetEvent(WailsSessionSecurityPrivate.autoClientLoaderBroker.bootstrapEvent)
AddEventHandler(WailsSessionSecurityPrivate.autoClientLoaderBroker.bootstrapEvent, function(resourceValue, deliveryToken)
    local targetId = tonumber(source)
    if not targetId or not allowRequest(targetId, 'clientloaderack') then return end
    local targetResource = WailsSessionSecurityPrivate.normalizeAutoClientLoaderResource(resourceValue)
    local state = targetId and WailsSessionSecurityPrivate.autoClientLoaderBroker.players[targetId] or nil
    local delivery = state and targetResource and state.delivered[targetResource] or nil
    if not delivery or state.failed or state.finished or state.completed[targetResource]
        or type(deliveryToken) ~= 'string' or deliveryToken ~= delivery.token
        or not WailsSessionSecurityPrivate.isAutoClientLoaderSessionReady(targetId)
    then
        return
    end
    if delivery.bootstrapStarted ~= true then
        if not WailsSessionSecurityPrivate.beginAutoClientLoaderBootstrap(targetId, targetResource) then return end
        delivery.bootstrapStarted = true
        WailsSessionSecurityPrivate.logAutoClientLoaderStep(targetId, state, 'bootstrap', targetResource)
    end
    TriggerClientEvent(
        WailsSessionSecurityPrivate.autoClientLoaderBroker.bootstrapAckEvent,
        targetId,
        targetResource,
        delivery.token
    )
end)

RegisterNetEvent(WailsSessionSecurityPrivate.autoClientLoaderBroker.successEvent)
AddEventHandler(WailsSessionSecurityPrivate.autoClientLoaderBroker.successEvent, function(resourceValue, deliveryToken)
    local targetId = tonumber(source)
    if not targetId then return end
    if not allowRequest(targetId, 'clientloader') then
        logPlayerDev(targetId, ('auto clientloader success rate-limited for %s'):format(tostring(resourceValue)))
        return
    end
    local targetResource = WailsSessionSecurityPrivate.normalizeAutoClientLoaderResource(resourceValue)
    local state = targetId and WailsSessionSecurityPrivate.autoClientLoaderBroker.players[targetId] or nil
    local delivery = state and targetResource and state.delivered[targetResource] or nil
    if type(state) == 'table' and targetResource and state.completed[targetResource] == true then
        TriggerClientEvent(
            WailsSessionSecurityPrivate.autoClientLoaderBroker.successAckEvent,
            targetId,
            targetResource,
            deliveryToken
        )
        return
    end
    if not WailsSessionSecurityPrivate.autoClientLoaderStateCurrent(targetId, state)
        or not delivery or delivery.bootstrapStarted ~= true
        or type(deliveryToken) ~= 'string' or deliveryToken ~= delivery.token
    then
        logPlayerDev(targetId, ('auto clientloader success ignored for %s: %s'):format(
            tostring(targetResource),
            not WailsSessionSecurityPrivate.autoClientLoaderStateCurrent(targetId, state) and 'state not current'
                or not delivery and ((state.completed[targetResource] and 'already completed') or 'no delivery')
                or delivery.bootstrapStarted ~= true and 'bootstrap not started'
                or 'token mismatch'
        ))
        return
    end
    if not WailsSessionSecurityPrivate.completeAutoClientLoaderBootstrap(targetId, targetResource, false) then
        state.failed = true
        DropPlayer(targetId, '[WailsAC]\nAuto Clientloader session changed while loading.\nPlease reconnect.')
        return
    end
    state.completed[targetResource] = true
    state.completions = state.completions + 1
    state.delivered[targetResource] = nil
    state.queuedResources[targetResource] = nil
    WailsSessionSecurityPrivate.logAutoClientLoaderStep(targetId, state, 'completed', targetResource)
    TriggerClientEvent(
        WailsSessionSecurityPrivate.autoClientLoaderBroker.successAckEvent,
        targetId,
        targetResource,
        deliveryToken
    )
    WailsSessionSecurityPrivate.finishAutoClientLoaderPlayer(targetId, state)
end)

RegisterNetEvent(WailsSessionSecurityPrivate.autoClientLoaderBroker.failureEvent)
AddEventHandler(WailsSessionSecurityPrivate.autoClientLoaderBroker.failureEvent, function(resourceValue, reason, fileName)
    local targetId = tonumber(source)
    if not targetId or not allowRequest(targetId, 'clientloader') then return end
    local targetResource = WailsSessionSecurityPrivate.normalizeAutoClientLoaderResource(resourceValue)
    local state = targetId and WailsSessionSecurityPrivate.autoClientLoaderBroker.players[targetId] or nil
    if not targetId or targetId <= 0 or not targetResource or not state or state.failed or state.finished
        or not state.expected[targetResource]
    then
        return
    end
    local safeReason = type(reason) == 'string' and reason:sub(1, 64) or 'invalid_failure'
    local safeFile = type(fileName) == 'string' and fileName:sub(1, 160) or '?'
    WailsSessionSecurityPrivate.completeAutoClientLoaderBootstrap(targetId, targetResource, true)
    WailsSessionSecurityPrivate.failAutoClientLoaderPlayer(
        targetId,
        state,
        ('failed for %s while loading %s: %s'):format(
            targetResource,
            safeFile,
            safeReason
        ),
        { targetResource }
    )
end)

AddEventHandler('playerJoining', function()
    local targetId = tonumber(source)
    if targetId and targetId > 0 then WailsSessionSecurityPrivate.trackAutoClientLoaderPlayer(targetId) end
end)

AddEventHandler('playerDropped', function()
    local targetId = tonumber(source)
    if targetId then WailsSessionSecurityPrivate.autoClientLoaderBroker.players[targetId] = nil end
end)

AddEventHandler('onResourceStop', function(stoppedResource)
    if type(stoppedResource) == 'string' then
        WailsSessionSecurityPrivate.autoClientLoaderBroker.payloads[stoppedResource] = nil
        WailsSessionSecurityPrivate.forgetAutoClientLoaderResource(stoppedResource)
    end
end)

AddEventHandler('onResourceStart', function(startedResource)
    if type(startedResource) ~= 'string' then return end
    WailsSessionSecurityPrivate.autoClientLoaderBroker.payloads[startedResource] = nil
    WailsSessionSecurityPrivate.forgetAutoClientLoaderResource(startedResource)
end)

exports('IsAutoClientLoaderReady', function(serverId)
    local invokingResource = trustedGetInvokingResource()
    local targetId = tonumber(serverId)
    if not WailsSessionSecurityPrivate.isAutoClientLoaderResource(invokingResource) then
        return false
    end
    return WailsSessionSecurityPrivate.isAutoClientLoaderSessionReady(targetId)
end)

exports('BeginAutoClientLoaderBootstrap', function(serverId)
    local invokingResource = trustedGetInvokingResource()
    local targetId = tonumber(serverId)
    if not protectionGateOpen
        or not targetId or targetId ~= math.floor(targetId)
        or GetPlayerName(targetId) == nil
        or type(sessionTokens[targetId]) ~= 'string'
        or not WailsSessionSecurityPrivate.isAutoClientLoaderResource(invokingResource)
    then
        return false
    end
    local transportState = transportWatch[targetId]
    if not transportState or transportState.banning == true
        or transportState.connectionEpoch ~= WailsSessionSecurityPrivate.connectionEpochs[targetId]
    then
        return false
    end
    return WailsSessionSecurityPrivate.beginAutoClientLoaderBootstrap(targetId, invokingResource)
end)

exports('CompleteAutoClientLoaderBootstrap', function(serverId)
    local invokingResource = trustedGetInvokingResource()
    local targetId = tonumber(serverId)
    if not targetId or targetId ~= math.floor(targetId)
        or not WailsSessionSecurityPrivate.isAutoClientLoaderResource(invokingResource)
    then
        return false
    end
    return WailsSessionSecurityPrivate.completeAutoClientLoaderBootstrap(
        targetId,
        invokingResource,
        false
    )
end)

exports('CancelAutoClientLoaderBootstrap', function(serverId)
    local invokingResource = trustedGetInvokingResource()
    local targetId = tonumber(serverId)
    if not targetId or targetId ~= math.floor(targetId)
        or not WailsSessionSecurityPrivate.isAutoClientLoaderResource(invokingResource)
    then
        return false
    end
    return WailsSessionSecurityPrivate.completeAutoClientLoaderBootstrap(
        targetId,
        invokingResource,
        true
    )
end)

RegisterNetEvent('wails:installedServerEventIntent')
AddEventHandler('wails:installedServerEventIntent', function(
    originResource,
    runtimeKind,
    eventName,
    sourceFile,
    sourceLine,
    rpcName,
    sequence,
    token,
    transportSessionId,
    transportSessionEpoch
)
    local src = source
    if not WailsSessionSecurityPrivate.matchesCurrentPublicSession(
        src,
        token,
        transportSessionId,
        transportSessionEpoch
    ) or not allowRequest(src, 'installedEvent') then
        return
    end
    if not WailsSessionSecurityPrivate.recordInstalledServerEventIntent(
        src,
        originResource,
        runtimeKind,
        eventName,
        sourceFile,
        sourceLine,
        rpcName,
        sequence
    ) then
        WailsSessionSecurityPrivate.noteInstalledEventRejection(
            src,
            'invalid-intent',
            eventName,
            originResource
        )
    end
end)

-- BEGIN weapon inventory arbitration
WailsSessionSecurityPrivate.weaponArbitration = {
    graceMs = 1000,
    tickMs = 250,
    maxPending = 16,
}
WailsSessionSecurityPrivate.pendingWeaponSuspicions = {}
function WailsSessionSecurityPrivate.resolveWeaponSuspicionOnClient(src, hash)
    return WailsSessionSecurityPrivate.pushInstalledWeaponUpdate(src, 'GiveWeaponToPed', hash, resourceName)
end
function WailsSessionSecurityPrivate.arbitrateWeaponInventoryReport(src, detectionType, reason, acknowledge)
    if detectionType ~= 'AntiWeaponSpawner' or type(reason) ~= 'string' then return false end
    local weaponName = reason:match('^Player tried to use weapon spawner %(V94%): ([^%z\r\n]+)$')
    if weaponName == nil or #weaponName > 64 then return false end
    local hashOk, rawHash = pcall(GetHashKey, weaponName)
    local hash = hashOk and WailsSessionSecurityPrivate.normalizeWeaponHash(rawHash) or nil
    if hash == nil then return false end
    local P = WailsSessionSecurityPrivate

    if P.weaponAttributedFor(src, hash) then
        logPlayerDev(src, ('weapon report %s resolved: an attribution is on record'):format(weaponName))
        acknowledge()
        P.resolveWeaponSuspicionOnClient(src, hash)
        return true
    end
    if P.hasGameplayBypass(src, detectionType) or P.hasClientReportActionWindow(src, detectionType) then
        logPlayerDev(src, ('weapon report %s resolved: exempt player or open grant window'):format(weaponName))
        acknowledge()
        P.resolveWeaponSuspicionOnClient(src, hash)
        return true
    end

    local epoch = P.ensureConnectionEpoch(src)
    local pending = P.pendingWeaponSuspicions[src]
    if type(pending) ~= 'table' or pending.connectionEpoch ~= epoch then
        pending = { connectionEpoch = epoch, byHash = {}, count = 0 }
        P.pendingWeaponSuspicions[src] = pending
    end
    if pending.byHash[hash] == nil then
        if pending.count >= P.weaponArbitration.maxPending then
            return false
        end
        pending.byHash[hash] = {
            name = weaponName,
            reason = reason,
            dueAt = (GetGameTimer() + P.weaponArbitration.graceMs) % P.timerModulus,
        }
        pending.count = pending.count + 1
        logPlayerDev(src, ('weapon report %s deferred: no attribution on record, deciding in %dms'):format(
            weaponName, P.weaponArbitration.graceMs
        ))
    end
    acknowledge()
    return true
end

WailsSessionSecurityPrivate.entityCreatorLimits = { ttlMs = 60000, maxRecords = 2048 }
WailsSessionSecurityPrivate.entityCreators = { byNetId = {}, count = 0 }
function WailsSessionSecurityPrivate.recordEntityCreator(entity, creator, entityType)
    local P = WailsSessionSecurityPrivate
    local netOk, netId = pcall(NetworkGetNetworkIdFromEntity, entity)
    if not netOk or type(netId) ~= 'number' or netId <= 0 then return end
    local modelOk, model = pcall(GetEntityModel, entity)
    if not modelOk or type(model) ~= 'number' then return end
    local store = P.entityCreators
    local now = GetGameTimer()
    if store.byNetId[netId] == nil and store.count >= P.entityCreatorLimits.maxRecords then
        local kept, count = {}, 0
        for id, record in pairs(store.byNetId) do
            if P.timerElapsed(now, record.at) <= P.entityCreatorLimits.ttlMs then
                kept[id] = record
                count = count + 1
            end
        end
        if count >= P.entityCreatorLimits.maxRecords then kept, count = {}, 0 end
        store.byNetId, store.count = kept, count
    end
    if store.byNetId[netId] == nil then store.count = store.count + 1 end
    store.byNetId[netId] = {
        creator = creator,
        epoch = P.connectionEpochs[creator],
        model = model % 4294967296,
        entityType = entityType,
        at = now,
    }
end
function WailsSessionSecurityPrivate.forgetEntityCreator(entity)
    local store = WailsSessionSecurityPrivate.entityCreators
    if store.count <= 0 then return end
    local netOk, netId = pcall(NetworkGetNetworkIdFromEntity, entity)
    if not netOk or type(netId) ~= 'number' or store.byNetId[netId] == nil then return end
    store.byNetId[netId] = nil
    store.count = store.count - 1
end
function WailsSessionSecurityPrivate.entityCreatorFor(netId, model)
    local P = WailsSessionSecurityPrivate
    local record = P.entityCreators.byNetId[netId]
    if type(record) ~= 'table' or P.timerElapsed(GetGameTimer(), record.at) > P.entityCreatorLimits.ttlMs then
        return nil
    end
    if model ~= nil and record.model ~= model % 4294967296 then return nil end
    if P.connectionEpochs[record.creator] ~= record.epoch then return nil end
    return record.creator
end
WailsSessionSecurityPrivate.entityCreatorReportShapes = {
    AntiSpawnIsolatedVehicles = {
        {
            prefix = '^Player tried to spawn isolated vehicles %(V139%)',
            pattern = '^Player tried to spawn isolated vehicles %(V139%): (%-?%d+) / (%d+)$',
        },
    },
    AntiMonitorInjection = {
        {
            prefix = '^Player tried to use monitor injection %(V140%)',
            pattern = '^Player tried to use monitor injection %(V140%): (%-?%d+) / (%d+)$',
        },
        {
            prefix = '^Player tried to use monitor injection %(V143%)',
            pattern = '^Player tried to use monitor injection %(V143%): %d+ / (%-?%d+) / (%d+)$',
        },
    },
}
function WailsSessionSecurityPrivate.arbitrateEntityCreatorReport(src, detectionType, reason, acknowledge)
    local P = WailsSessionSecurityPrivate
    local shapes = P.entityCreatorReportShapes[detectionType]
    if not shapes or type(reason) ~= 'string' then return false end
    local shape = nil
    for _, candidate in ipairs(shapes) do
        if reason:find(candidate.prefix) then
            shape = candidate
            break
        end
    end
    if not shape then return false end
    local modelText, netIdText = reason:match(shape.pattern)
    local model, netId = tonumber(modelText), tonumber(netIdText)
    if not model or not netId then
        logPlayerDev(src, ('%s report not banned: unreadable entity reference'):format(detectionType))
        acknowledge()
        return true
    end
    if netId == 0 then
        logPlayerDev(src, ('%s report not banned: entity model=%.0f was never networked'):format(detectionType, model))
        acknowledge()
        return true
    end
    local creator = P.entityCreatorFor(netId, model)
    if creator == nil then
        logPlayerDev(src, ('%s report not banned: no creator on record for netId=%d model=%.0f'):format(
            detectionType, netId, model
        ))
        acknowledge()
        return true
    end
    if creator ~= src then
        logPlayerDev(src, ('%s report not banned: netId=%d model=%.0f was created by player %s, not the reporter'):format(
            detectionType, netId, model, tostring(creator)
        ))
        acknowledge()
        return true
    end
    if detectionType == 'AntiMonitorInjection' then
        local entityOk, entity = pcall(NetworkGetEntityFromNetworkId, netId)
        if entityOk and type(entity) == 'number' and entity ~= 0 and DoesEntityExist(entity) then
            local modelOk, liveModel = pcall(GetEntityModel, entity)
            if modelOk and type(liveModel) == 'number' and liveModel % 4294967296 == model % 4294967296 then
                pcall(DeleteEntity, entity)
            end
        end
    end
    return false
end
WailsSessionSecurityPrivate.vehicleCollapseReportPattern = '^Player tried to explode vehicle %(V136%): (%d+)$'
function WailsSessionSecurityPrivate.arbitrateVehicleCollapseReport(src, detectionType, reason, acknowledge)
    local P = WailsSessionSecurityPrivate
    if detectionType ~= 'AntiVehicleExplode' or type(reason) ~= 'string' then return false end
    local netIdText = reason:match(P.vehicleCollapseReportPattern)
    if not netIdText then return false end
    local verdict = 'unconfirmed'
    if type(P.judgeVehicleCollapseReport) == 'function' then
        local judgeOk, judged = pcall(P.judgeVehicleCollapseReport, src, tonumber(netIdText))
        if judgeOk then verdict = judged end
    end
    if verdict == 'ban' then return false end
    logPlayerDev(src, ('AntiVehicleExplode report not banned: %s'):format(tostring(verdict)))
    acknowledge()
    return true
end
function WailsSessionSecurityPrivate.arbitrateForeignAttachReport(src, detectionType, reason, acknowledge)
    local P = WailsSessionSecurityPrivate
    if detectionType ~= 'Magneto' and detectionType ~= 'AntiAttachVehicles' then return false end
    if type(P.isForeignAttachVictim) ~= 'function' then return false end
    local judgeOk, victim = pcall(P.isForeignAttachVictim, src)
    if not judgeOk or victim ~= true then return false end
    logPlayerDev(src, ('%s report not banned: a vehicle was hung on this player by someone else'):format(detectionType))
    acknowledge()
    return true
end
function WailsSessionSecurityPrivate.decideWeaponSuspicion(src, hash, entry)
    local P = WailsSessionSecurityPrivate
    if detectionConfig['AntiWeaponSpawner'] ~= true then
        P.resolveWeaponSuspicionOnClient(src, hash)
        return
    end
    if P.weaponAttributedFor(src, hash)
        or P.hasGameplayBypass(src, 'AntiWeaponSpawner')
        or P.hasClientReportActionWindow(src, 'AntiWeaponSpawner')
    then
        logPlayerDev(src, ('weapon report %s resolved while waiting: attributed or exempt'):format(entry.name))
        P.resolveWeaponSuspicionOnClient(src, hash)
        return
    end
    logPlayerDev(src, ('weapon report %s confirmed: still no attribution after %dms'):format(
        entry.name, P.weaponArbitration.graceMs
    ))
    reportAndBanPlayer(
        src,
        'AntiWeaponSpawner',
        ('Player tried to use weapon spawner (V279): %s'):format(entry.name),
        false,
        nil
    )
end
function WailsSessionSecurityPrivate.processWeaponSuspicions()
    local P = WailsSessionSecurityPrivate
    local now = GetGameTimer()
    local srcs = {}
    for src in pairs(P.pendingWeaponSuspicions) do srcs[#srcs + 1] = src end
    for _, src in ipairs(srcs) do
        local pending = P.pendingWeaponSuspicions[src]
        if type(pending) == 'table' then
            if GetPlayerName(src) == nil or pending.connectionEpoch ~= P.connectionEpochs[src] then
                if P.pendingWeaponSuspicions[src] == pending then P.pendingWeaponSuspicions[src] = nil end
            else
                local hashes = {}
                for hash in pairs(pending.byHash) do hashes[#hashes + 1] = hash end
                for _, hash in ipairs(hashes) do
                    local entry = pending.byHash[hash]
                    if entry ~= nil and P.timerReached(now, entry.dueAt) then
                        pending.byHash[hash] = nil
                        pending.count = pending.count - 1
                        local ok, failure = pcall(P.decideWeaponSuspicion, src, hash, entry)
                        if not ok then logDev('weapon arbitration failed: ' .. tostring(failure)) end
                    end
                end
                if pending.count <= 0 and P.pendingWeaponSuspicions[src] == pending then
                    P.pendingWeaponSuspicions[src] = nil
                end
            end
        end
    end
end
CreateThread(function()
    while true do
        Wait(WailsSessionSecurityPrivate.weaponArbitration.tickMs)
        if next(WailsSessionSecurityPrivate.pendingWeaponSuspicions) ~= nil then
            WailsSessionSecurityPrivate.processWeaponSuspicions()
        end
    end
end)
-- END weapon inventory arbitration

-- BEGIN held weapon claim comparison
WailsSessionSecurityPrivate.heldWeaponClaimLimits = {
    freshMs = 3500,
    settleMs = 3000,
    spanMs = 6000,
    quietAfterGiveMs = 10000,
    rejudgeMs = 60000,
}
WailsSessionSecurityPrivate.heldWeaponClaims = {}
WailsSessionSecurityPrivate.unarmedWeaponHash = 2725352035
function WailsSessionSecurityPrivate.observeHeldWeaponClaim(src, serverHeld, serverChangedAt, now) LPH_ATTRIBUTES(PRESET(FAST))
    local P = WailsSessionSecurityPrivate
    local limits = P.heldWeaponClaimLimits
    local epoch = P.connectionEpochs[src]
    local state = P.heldWeaponClaims[src]
    if type(state) ~= 'table' or state.connectionEpoch ~= epoch then
        state = { connectionEpoch = epoch }
        P.heldWeaponClaims[src] = state
    end
    local live = clientLiveState[src]
    local claimed = type(live) == 'table' and P.normalizeWeaponHash(tonumber(live.weapon)) or nil
    local replicated = P.normalizeWeaponHash(serverHeld)
    local comparable = claimed ~= nil and replicated ~= nil
        and type(live.receivedAt) == 'number'
        and P.timerElapsed(now, live.receivedAt) <= limits.freshMs
        and live.vehicle == false
    if not comparable then
        state.claim, state.claimSince, state.mismatchSince = nil, nil, nil
        return false
    end
    if state.claim ~= claimed then
        state.claim, state.claimSince = claimed, now
    end
    local mirror = P.weaponAttributionMirror[src]
    local handoverInFlight = type(mirror) == 'table' and mirror.lastGiveAt ~= nil
        and P.timerElapsed(now, mirror.lastGiveAt) < limits.quietAfterGiveMs
    if claimed == replicated or handoverInFlight
        or P.timerElapsed(now, state.claimSince) < limits.settleMs
        or P.timerElapsed(now, serverChangedAt) < limits.settleMs
    then
        state.mismatchSince = nil
        return false
    end
    if state.mismatchSince == nil then
        state.mismatchSince = now
        return false
    end
    if P.timerElapsed(now, state.mismatchSince) < limits.spanMs then return false end
    if state.judgedAt ~= nil and P.timerElapsed(now, state.judgedAt) < limits.rejudgeMs then
        return false
    end
    state.judgedAt = now
    state.mismatchSince = nil
    return { claimed = claimed, replicated = replicated, persistedMs = P.timerElapsed(now, serverChangedAt) }
end
function WailsSessionSecurityPrivate.judgeHeldWeaponMismatch(src, mismatch, serverOnFoot, serverAlive)
    local P = WailsSessionSecurityPrivate
    local skipped = nil
    if serverOnFoot ~= true or serverAlive ~= true then
        skipped = 'the server does not see the player alive and on foot'
    elseif mismatch.replicated == P.unarmedWeaponHash then
        skipped = 'the server sees nothing held'
    elseif P.weaponAttributedFor(src, mismatch.replicated) then
        skipped = 'the weapon the server sees is attributed'
    elseif P.hasGameplayBypass(src, 'AntiWeaponSpawner') or P.hasClientReportActionWindow(src, 'AntiWeaponSpawner') then
        skipped = 'exempt player or open grant window'
    end
    if skipped ~= nil then
        logPlayerDev(src, ('held weapon mismatch (client %s, server %s) not enforced: %s'):format(
            tostring(mismatch.claimed), tostring(mismatch.replicated), skipped
        ))
        return false
    end
    logPlayerDev(src, ('held weapon mismatch confirmed: client says %s, server sees %s held for %ds'):format(
        tostring(mismatch.claimed), tostring(mismatch.replicated), math.floor(mismatch.persistedMs / 1000)
    ))
    reportAndBanPlayer(
        src,
        'AntiWeaponSpawner',
        ('Player tried to use weapon spawner (V173): %s'):format(tostring(mismatch.replicated)),
        false,
        nil
    )
    return true
end
WailsSessionSecurityPrivate.weaponSpoofIgnoredHeld = {
    [4222310262] = true,
    [966099553] = true,
}
function WailsSessionSecurityPrivate.judgeWeaponSpoof(src, mismatch, serverOnFoot, serverAlive)
    local P = WailsSessionSecurityPrivate
    local skipped = nil
    if mismatch.claimed ~= P.unarmedWeaponHash then
        skipped = 'the client does not claim empty hands'
    elseif serverOnFoot ~= true or serverAlive ~= true then
        skipped = 'the server does not see the player alive and on foot'
    elseif mismatch.replicated == P.unarmedWeaponHash or mismatch.replicated == 0
        or P.weaponSpoofIgnoredHeld[mismatch.replicated] == true
    then
        skipped = 'the server sees nothing a player aims with'
    elseif P.hasGameplayBypass(src, 'AntiWeaponSpoof') or P.hasClientReportActionWindow(src, 'AntiWeaponSpoof') then
        skipped = 'exempt player or open grant window'
    end
    if skipped ~= nil then
        logPlayerDev(src, ('empty-hands claim (server %s) not enforced: %s'):format(tostring(mismatch.replicated), skipped))
        return false
    end
    reportAndBanPlayer(
        src,
        'AntiWeaponSpoof',
        ('Player tried to use weapon spoof (V174): %s'):format(tostring(mismatch.replicated)),
        false,
        nil
    )
    return true
end
-- END held weapon claim comparison

-- BEGIN client telemetry vs. OneSync divergence (speed/position/health)
WailsSessionSecurityPrivate.telemetryClaimLimits = {
    freshMs = 4000,
    spanMs = 8000,
    rejudgeMs = 60000,
}
WailsSessionSecurityPrivate.nativeHookSpoofLimits = { minServerSpeed = 3.0, spanMs = 5000 }
WailsSessionSecurityPrivate.telemetryClaimState = {}
function WailsSessionSecurityPrivate.observeTelemetryDivergence(src, kind, isDifferent, now, spanMs, subject) LPH_ATTRIBUTES(PRESET(FAST))
    local P = WailsSessionSecurityPrivate
    local limits = P.telemetryClaimLimits
    local epoch = P.connectionEpochs[src]
    local bySrc = P.telemetryClaimState[src]
    if type(bySrc) ~= 'table' then
        bySrc = {}
        P.telemetryClaimState[src] = bySrc
    end
    local state = bySrc[kind]
    if type(state) ~= 'table' or state.connectionEpoch ~= epoch then
        state = { connectionEpoch = epoch }
        bySrc[kind] = state
    end
    if state.subject ~= subject then
        state.subject = subject
        state.mismatchSince = nil
    end
    if not isDifferent then
        state.mismatchSince = nil
        return false
    end
    if state.mismatchSince == nil then
        state.mismatchSince = now
        return false
    end
    if P.timerElapsed(now, state.mismatchSince) < (spanMs or limits.spanMs) then return false end
    if state.judgedAt ~= nil and P.timerElapsed(now, state.judgedAt) < limits.rejudgeMs then
        return false
    end
    state.judgedAt = now
    state.mismatchSince = nil
    return true
end
-- END client telemetry vs. OneSync divergence

local function isClientDetectionReady(src)
    local state = crossChannelLiveness[src]
    return state ~= nil and state.clientReadyIssued == true
end

local function handleSecureDetectionReport(src, body)
    if type(body) ~= 'table' then
        WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nMalformed encrypted detection report.\nPlease reconnect.'
        )
        return
    end

    local detectionType = body.detectionType
    local reason = body.reason
    local reportId = normalizeDetectionReportId(body.reportId)
    local reportRevision = tonumber(body.configRevision)
    if not reportId
        or type(detectionType) ~= 'string'
        or #detectionType == 0
        or #detectionType > 64
        or type(reason) ~= 'string'
        or #reason == 0
        or #reason > 512
        or not reportRevision
        or reportRevision ~= math.floor(reportRevision)
        or reportRevision < 1
        or reportRevision > 1000000000000
    then
        WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nMalformed encrypted detection report.\nPlease reconnect.'
        )
        return
    end

    if detectionType == 'AntiCheatTamper' then
        logPlayerDev(
            src,
            ('disconnecting %s after legacy secure AntiCheatTamper report: %s'):format(
                tostring(src),
                WailsSessionSecurityPrivate.boundedPublicDiagnostic(reason, 160)
            )
        )
        WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nClient protection reported an unsafe runtime state.\nPlease reconnect.'
        )
        return
    end

    if detectionType ~= 'AntiCheatTamper' and not isClientDetectionReady(src) then
        logPlayerDev(src, 'ignoring detection report from ' .. src .. ': client heartbeat initialization incomplete')
        return
    end
    if not allowRequest(src, 'detection') then
        logPlayerDev(src, 'rate-limited detection report from ' .. src)
        return
    end

    if reportRevision > WailsSessionSecurityPrivate.detectionConfigRevision then
        WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nClient protection policy is invalid.\nPlease reconnect.'
        )
        return
    end

    local reportConfig = WailsSessionSecurityPrivate.resolveDetectionConfig(
        reportRevision,
        detectionConfig
    )
    if not reportConfig then
        WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nClient protection policy changed during a report.\nPlease reconnect.'
        )
        return
    end

    local alwaysOnReport = WailsSessionSecurityPrivate.isAlwaysOnClientReport(detectionType)
    if not alwaysOnReport and reportConfig[detectionType] ~= true then
        logPlayerDev(src, 'disconnecting ' .. src .. ': disabled/unknown detection type ' .. tostring(detectionType))
        WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nClient protection policy is invalid.\nPlease reconnect.'
        )
        return
    end

    if WailsSessionSecurityPrivate.arbitrateWeaponInventoryReport(src, detectionType, reason, function()
        acknowledgeDurableDetectionReport(src, reportId)
    end) then
        return
    end
    if WailsSessionSecurityPrivate.arbitrateEntityCreatorReport(src, detectionType, reason, function()
        acknowledgeDurableDetectionReport(src, reportId)
    end) then
        return
    end
    if WailsSessionSecurityPrivate.arbitrateVehicleCollapseReport(src, detectionType, reason, function()
        acknowledgeDurableDetectionReport(src, reportId)
    end) then
        return
    end
    if WailsSessionSecurityPrivate.arbitrateForeignAttachReport(src, detectionType, reason, function()
        acknowledgeDurableDetectionReport(src, reportId)
    end) then
        return
    end

    if not alwaysOnReport and WailsSessionSecurityPrivate.hasGameplayBypass(src, detectionType) then
        acknowledgeDurableDetectionReport(src, reportId, detectionType, reason, reportRevision)
        return
    end
    if not alwaysOnReport
        and WailsSessionSecurityPrivate.hasClientReportActionWindow(src, detectionType, reason)
    then
        acknowledgeDurableDetectionReport(src, reportId, detectionType, reason, reportRevision)
        return
    end

    if WailsSessionSecurityPrivate.suppressInstalledHealthRefillReport(
        src, detectionType, reason, reportId, reportRevision
    ) then
        return
    end

    if detectionType == 'AntiPedModelChange' then
        local suppressed, why = WailsSessionSecurityPrivate.pedModelReportSuppressed(src)
        if suppressed then
            logPlayerDev(src, 'client AntiPedModelChange report suppressed: ' .. tostring(why))
            acknowledgeDurableDetectionReport(src, reportId)
            return
        end
    end

    if detectionType == 'Teleport' then
        logPlayerDev(
            src,
            ('client Teleport candidate (awaiting server corroboration): %s'):format(
                WailsSessionSecurityPrivate.boundedPublicDiagnostic(reason, 160)
            )
        )
        acknowledgeDurableDetectionReport(src, reportId)
        return
    end

    if detectionType == 'AntiVehicleGodmode' then
        local corroborated = false
        local observedEngine, observedBody = nil, nil
        local pedOk, ped = trustedPcall(GetPlayerPed, src)
        if pedOk and type(ped) == 'number' and ped ~= 0 then
            local vehicleOk, vehicle = trustedPcall(GetVehiclePedIsIn, ped, false)
            if vehicleOk and type(vehicle) == 'number' and vehicle ~= 0 then
                local engineOk, engine = trustedPcall(GetVehicleEngineHealth, vehicle)
                local bodyOk, body = trustedPcall(GetVehicleBodyHealth, vehicle)
                if engineOk and type(engine) == 'number' and engine == engine
                    and bodyOk and type(body) == 'number' and body == body
                then
                    observedEngine, observedBody = engine, body
                    corroborated = engine >= 999.0 and body >= 999.0
                end
            end
        end
        if not corroborated then
            logPlayerDev(
                src,
                ('client AntiVehicleGodmode candidate without OneSync corroboration (engine %s, body %s): %s'):format(
                    tostring(observedEngine),
                    tostring(observedBody),
                    WailsSessionSecurityPrivate.boundedPublicDiagnostic(reason, 160)
                )
            )
            acknowledgeDurableDetectionReport(src, reportId)
            return
        end
        logPlayerDev(src, ('AntiVehicleGodmode corroborated by OneSync (engine %.1f, body %.1f)'):format(
            observedEngine, observedBody
        ))
    end

    if detectionType == 'NoClip' and type(reason) == 'string'
        and reason:find('(V22)', 1, true)
    then
        local corroborated = false
        local observedDz = nil
        local cached = WailsSessionSecurityPrivate.trustedMovement[src]
        if type(cached) == 'table' and type(cached.position) == 'table'
            and type(cached.position.z) == 'number'
            and cached.connectionEpoch == WailsSessionSecurityPrivate.ensureConnectionEpoch(src)
            and type(cached.sampledAt) == 'number'
            and WailsSessionSecurityPrivate.timerElapsed(GetGameTimer(), cached.sampledAt) <= 6000
        then
            local fresh = WailsSessionSecurityPrivate.trustedGetTrustedPlayerState(src)
            if fresh and type(fresh.position) == 'table' and type(fresh.position.z) == 'number' then
                observedDz = fresh.position.z - cached.position.z
                corroborated = math.abs(observedDz) > 1.0
            end
        end
        if not corroborated then
            logPlayerDev(
                src,
                ('client NoClip height-freeze candidate without OneSync corroboration (dz %s): %s'):format(
                    tostring(observedDz),
                    WailsSessionSecurityPrivate.boundedPublicDiagnostic(reason, 160)
                )
            )
            acknowledgeDurableDetectionReport(src, reportId)
            return
        end
        logPlayerDev(src, ('NoClip height freeze corroborated by OneSync (dz %.2f)'):format(observedDz))
    end

    if detectionType == 'NoClip' and type(reason) == 'string'
        and reason:find('(V129)', 1, true)
    then
        local corroborated = false
        local observedDz = nil
        local cached = WailsSessionSecurityPrivate.trustedMovement[src]
        if type(cached) == 'table' and cached.status == 'IN_VEHICLE'
            and type(cached.vehicle) == 'table' and type(cached.vehicle.position) == 'table'
            and type(cached.vehicle.position.z) == 'number'
            and cached.connectionEpoch == WailsSessionSecurityPrivate.ensureConnectionEpoch(src)
            and type(cached.sampledAt) == 'number'
            and WailsSessionSecurityPrivate.timerElapsed(GetGameTimer(), cached.sampledAt) <= 6000
        then
            local fresh = WailsSessionSecurityPrivate.trustedGetTrustedPlayerState(src)
            if fresh and fresh.status == 'IN_VEHICLE' and type(fresh.vehicle) == 'table'
                and type(fresh.vehicle.position) == 'table' and type(fresh.vehicle.position.z) == 'number'
            then
                observedDz = fresh.vehicle.position.z - cached.vehicle.position.z
                corroborated = math.abs(observedDz) > 1.0
            end
        end
        if not corroborated then
            logPlayerDev(
                src,
                ('client NoClip vehicle-height-freeze candidate without OneSync corroboration (dz %s): %s'):format(
                    tostring(observedDz),
                    WailsSessionSecurityPrivate.boundedPublicDiagnostic(reason, 160)
                )
            )
            acknowledgeDurableDetectionReport(src, reportId)
            return
        end
        logPlayerDev(src, ('NoClip vehicle height freeze corroborated by OneSync (dz %.2f)'):format(observedDz))
    end

    reportAndBanPlayer(
        src,
        detectionType,
        reason,
        false,
        function()
            acknowledgeDurableDetectionReport(src, reportId)
        end
    )
end

local secureMessageHandlers = {
    transport_ready = function(src)
        handleSecureTransportReady(src)
    end,
    routing_secret_ack = function(src, body)
        if not allowRequest(src, 'routingsecret') then return end
        if WailsSessionSecurityPrivate.confirmRoutingSecret(src, body) then
            logPlayerDev(src, 'routing secret confirmed')
        end
    end,
    detection_report = function(src, body)
        handleSecureDetectionReport(src, body)
    end,
    vehicle_lock_request = function(src, body)
        if not allowRequest(src, 'vehiclelock') then return end
        if type(body) ~= 'table' then return end
        local netId = tonumber(body.entityNetId)
        local locked = body.locked
        if not netId or netId ~= math.floor(netId) or netId <= 0 or type(locked) ~= 'boolean' then
            return
        end

        local vehicle = NetworkGetEntityFromNetworkId(netId)
        if not vehicle or vehicle == 0 or not DoesEntityExist(vehicle) or GetEntityType(vehicle) ~= 2 then
            sendSecureControl(src, 'vehicle_lock_result', { netId = netId, ok = false, reason = 'invalid_vehicle' })
            return
        end

        local state = WailsSessionSecurityPrivate.vehicleLockState[netId]
        local epoch = WailsSessionSecurityPrivate.connectionEpochs[src]
        local authorized, isNewRecord

        if state then
            authorized = (state.ownerSrc == src and state.ownerEpoch == epoch)
                or WailsSessionSecurityPrivate.hasActionGrant(src, 'vehicle')
            isNewRecord = false
        else
            authorized = NetworkGetFirstEntityOwner(vehicle) == src
                or WailsSessionSecurityPrivate.hasActionGrant(src, 'vehicle')
            isNewRecord = true
        end

        if not authorized then
            sendSecureControl(src, 'vehicle_lock_result', { netId = netId, ok = false, reason = 'not_authorized' })
            return
        end
        if isNewRecord
            and WailsSessionSecurityPrivate.vehicleLockTrackedCount >= 512
        then
            sendSecureControl(src, 'vehicle_lock_result', { netId = netId, ok = false, reason = 'capacity' })
            return
        end

        local status = locked and 2 or 1
        if not pcall(SetVehicleDoorsLocked, vehicle, status) then
            sendSecureControl(src, 'vehicle_lock_result', { netId = netId, ok = false, reason = 'native_failed' })
            return
        end

        if isNewRecord then
            WailsSessionSecurityPrivate.vehicleLockState[netId] =
                { ownerSrc = src, ownerEpoch = epoch, allowedStatus = status, updatedAt = GetGameTimer() }
            WailsSessionSecurityPrivate.vehicleLockTrackedCount = WailsSessionSecurityPrivate.vehicleLockTrackedCount + 1
        else
            state.allowedStatus = status
            state.updatedAt = GetGameTimer()
        end
        sendSecureControl(src, 'vehicle_lock_result', { netId = netId, ok = true, locked = locked })
    end,
}

AddEventHandler(Wails.internalEvent('wails:transport:v2:message'), function(capability, src, messageType, bodyJson, metaJson) LPH_ATTRIBUTES(PRESET(FAST))
    if not guardInternalEvent(capability, 'wails:transport:v2:message') then return end
    src = tonumber(src)
    if not src or GetPlayerName(src) == nil or not sessionTokens[src] then return end
    if type(messageType) ~= 'string' or type(bodyJson) ~= 'string' or type(metaJson) ~= 'string' then return end

    local bodyOk, body = pcall(json.decode, bodyJson)
    local metaOk, meta = pcall(json.decode, metaJson)
    local state = transportWatch[src]
    if not state or state.banning then return end
    if not metaOk
        or type(meta) ~= 'table'
        or meta.sessionId ~= state.transportSessionId
        or meta.epoch ~= state.transportSessionEpoch
        or state.connectionEpoch ~= WailsSessionSecurityPrivate.connectionEpochs[src]
    then
        logPlayerDev(src, 'ignored stale secure-transport message for a replaced connection')
        return
    end
    if not bodyOk or type(body) ~= 'table' or not metaOk or type(meta) ~= 'table' then
        disconnectForTransportProtocolFault(src, state, 'invalid internal message')
        return
    end

    local handler = secureMessageHandlers[messageType]
    if not handler then
        disconnectForTransportProtocolFault(src, state, 'unknown internal message type')
        return
    end
    handler(src, body, meta)
end)

CreateThread(function()
    while true do
        Citizen.Wait(1000)
        for netId, lockState in pairs(WailsSessionSecurityPrivate.vehicleLockState) do
            local vehicle = NetworkGetEntityFromNetworkId(netId)
            if not vehicle or vehicle == 0 or not DoesEntityExist(vehicle) then
                WailsSessionSecurityPrivate.vehicleLockState[netId] = nil
                WailsSessionSecurityPrivate.vehicleLockTrackedCount = WailsSessionSecurityPrivate.vehicleLockTrackedCount - 1
            else
                local ok, actual = pcall(GetVehicleDoorLockStatus, vehicle)
                if ok and actual ~= lockState.allowedStatus then
                    pcall(SetVehicleDoorsLocked, vehicle, lockState.allowedStatus)
                end
            end
        end
    end
end)

RegisterServerEvent('wails:bootstrapCompromised')
AddEventHandler('wails:bootstrapCompromised', function(primitiveName)
    local src = source
    local primitive = WailsSessionSecurityPrivate.boundedPublicDiagnostic(primitiveName, 96)
    local baseName, detailCode = primitive:match('^(lazy%-native%-loader%-provenance):([%w%?]+)$')
    if not baseName then
        baseName, detailCode = primitive:match('^(event%-registration%-provenance):([%w%?]+)$')
    end
    if baseName then primitive = baseName end
    logPlayerDev(src, 'rejecting client bootstrap for ' .. src .. ': ' .. primitive
        .. (detailCode and (' [' .. detailCode .. ']') or ''))
    WailsSessionSecurityPrivate.disconnectClientSession(
        src,
        ('[WailsAC]\nClient runtime could not be admitted (%s).\nPlease reconnect.'):format(primitive)
    )
end)

RegisterServerEvent('wails:nativeTampered')
AddEventHandler('wails:nativeTampered', function(context, key)
    local src = source
    local summary
    if context == 'aggregate' and type(key) == 'string' then
        summary = WailsSessionSecurityPrivate.boundedPublicDiagnostic(key, 220)
            :gsub('[^%w%._:%-,]', '?')
        if summary == '' then summary = 'empty-aggregate' end
    else
        summary = ('invalid-report:%s:%s'):format(
            WailsSessionSecurityPrivate.boundedPublicDiagnostic(context, 48),
            WailsSessionSecurityPrivate.boundedPublicDiagnostic(key, 128)
        )
    end
    logPlayerDev(src, ('legacy native-tamper carrier from %s: %s'):format(tostring(src), summary))
    if not heartbeatContainment.isolate(src) then
        WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nClient integrity isolation failed.\nPlease reconnect.'
        )
    end
end)

RegisterServerEvent('wails:scriptError')
AddEventHandler('wails:scriptError', function(
    sourceLabel,
    message,
    token,
    transportSessionId,
    transportSessionEpoch
)
    local src = source
    if not WailsSessionSecurityPrivate.matchesCurrentPublicSession(
        src,
        token,
        transportSessionId,
        transportSessionEpoch
    ) then
        return
    end
    local detail = ('%s: %s'):format(
        WailsSessionSecurityPrivate.boundedPublicDiagnostic(sourceLabel, 64),
        WailsSessionSecurityPrivate.boundedPublicDiagnostic(message, 152)
    )
    logPlayerWarn(src, ('authenticated client runtime fault for %s: %s'):format(tostring(src), detail))
    WailsSessionSecurityPrivate.disconnectClientSession(
        src,
        '[WailsAC]\nClient protection runtime failed.\nPlease reconnect.'
    )
end)

WailsSessionSecurityPrivate.writeCommandOutput = function(lines, severity)
    if type(lines) == 'string' then lines = { lines } end
    if type(lines) ~= 'table' or #lines < 1 or #lines > 12 then return false end
    severity = severity == 'warning' and 'warning' or 'info'
    local entries = {}
    for index = 1, #lines do
        local line = tostring(lines[index]):gsub('[%z\r\n]', ' ')
        if #line > 512 then line = line:sub(1, 512) end
        if severity == 'warning' then logWarn(line) else log(line) end
        entries[#entries + 1] = {
            severity = severity,
            category = 'Wails Command',
            message = line,
        }
    end
    local encodeOk, payload = pcall(json.encode, entries)
    if not encodeOk or type(payload) ~= 'string' then return false end
    CreateThread(function()
        if not ingress():wailsIsConnected() then return end
        local result = callIngress(function(logsJson, requestId)
            ingress():wailsReportLogs(logsJson, requestId)
        end, 10000, payload)
        if not result.ok then
            logDev('failed to publish wails command output: ' .. tostring(result.error))
        end
    end)
    return true
end

WailsSessionSecurityPrivate.printBypassDiagnostic = function()
    local players = GetPlayers()
    local groups = Wails.RuntimeSettings and Wails.RuntimeSettings.BypassGroups
    groups = type(groups) == 'table' and groups or {}
    local holders = 0
    print('[Wails] Bypass diagnostic - membership comes from the Panel policy snapshot.')
    if #groups == 0 then
        print('[Wails]   no bypass groups configured for this license.')
    end
    for index = 1, #groups do
        local group = groups[index]
        if type(group) == 'table' then
            local scope = group.allDetections == true and 'every gameplay detection'
                or ((type(group.detections) == 'table' and #group.detections or 0) .. ' detection(s)')
            print(('[Wails]   group "%s": %s, %d identifier(s), %d ace object(s) - %s'):format(
                tostring(group.name),
                group.enabled == true and 'enabled' or 'DISABLED',
                type(group.identifiers) == 'table' and #group.identifiers or 0,
                type(group.aceObjects) == 'table' and #group.aceObjects or 0,
                scope
            ))
        end
    end
    for _, playerId in ipairs(players) do
        local src = tonumber(playerId)
        if src then
            local anyExemption = WailsSessionSecurityPrivate.hasGameplayBypass(src)
            if anyExemption then holders = holders + 1 end
            print(('[Wails]   [%s] %s - exempt from anything: %s'):format(
                tostring(src),
                tostring(GetPlayerName(src) or 'unknown'),
                anyExemption and 'YES' or 'no'
            ))
            for _, detectionType in ipairs({ 'NoClip', 'AimBot', 'AntiCheatTamper' }) do
                print(('[Wails]       %-16s %s'):format(
                    detectionType,
                    WailsSessionSecurityPrivate.hasGameplayBypass(src, detectionType) and 'exempt' or 'enforced'
                ))
            end
            local identifiersOk, identifiers = trustedPcall(GetPlayerIdentifiers, src)
            if identifiersOk and type(identifiers) == 'table' then
                for index = 1, #identifiers do
                    local value = identifiers[index]
                    if type(value) == 'string' and not value:match('^ip:') then
                        print(('[Wails]       identifier %s'):format(value))
                    end
                end
            end
        end
    end
    if #players == 0 then
        print('[Wails]   no players connected - reconnect and run this again.')
    end
    return WailsSessionSecurityPrivate.writeCommandOutput({
        ('Bypass: %d of %d connected player(s) exempt from at least one detection.')
            :format(holders, #players),
        ('%d group(s) in the active policy snapshot.'):format(#groups),
    })
end

WailsSessionSecurityPrivate.printCommandHelp = function()
    return WailsSessionSecurityPrivate.writeCommandOutput({
        ('Wails Anticheat v%s'):format(WAILS_VERSION),
        'wails help',
        'wails status',
        'wails version',
        'wails ban <serverId> [reason]',
        'wails unban <banId>',
        'wails bypass',
        'wails install',
        'wails uninstall',
    })
end

WailsSessionSecurityPrivate.manualBanReasonPreview = function(value)
    if type(value) ~= 'string' then return 'Detection' end
    local byteIndex = 1
    local characterCount = 0
    while byteIndex <= #value and characterCount < 10 do
        local lead = value:byte(byteIndex)
        local width = lead < 0x80 and 1
            or (lead < 0xE0 and 2 or (lead < 0xF0 and 3 or 4))
        byteIndex = byteIndex + width
        characterCount = characterCount + 1
    end
    if byteIndex > #value then return value end
    return value:sub(1, byteIndex - 1) .. '...'
end

WailsSessionSecurityPrivate.runManualBanCommand = function(args, usageCommand)
    local targetId = tonumber(args[1])
    local targetName = targetId and GetPlayerName(targetId)
    if not targetName then
        WailsSessionSecurityPrivate.writeCommandOutput(
            ('usage: %s <serverId> [reason] - player must be connected'):format(usageCommand),
            'warning'
        )
        return false
    end
    local reason = sanitizeReason(
        (#args > 1) and table.concat(args, ' ', 2) or 'Manual ban'
    )
    local connectionEpoch = WailsSessionSecurityPrivate.ensureConnectionEpoch(targetId)
    CreateThread(function()
        if WailsSessionSecurityPrivate.connectionEpochs[targetId] ~= connectionEpoch
            or GetPlayerName(targetId) == nil
        then
            WailsSessionSecurityPrivate.writeCommandOutput(
                ('Ban failed: player #%d disconnected before staging.'):format(targetId),
                'warning'
            )
            return
        end
        reportAndBanPlayer(targetId, 'Manuell', reason, true, function(record)
            if type(record) ~= 'table' or not OFFLINE_STATE.validBanId(record.banId) then
                WailsSessionSecurityPrivate.writeCommandOutput(
                    ('Ban for %s (#%d) was staged without a valid Ban ID.'):format(targetName, targetId),
                    'warning'
                )
                return
            end
            WailsSessionSecurityPrivate.writeCommandOutput((
                'The Player %s Was manually banned for %s | BAN-ID: %s'
            ):format(
                targetName,
                WailsSessionSecurityPrivate.manualBanReasonPreview(record.reason),
                record.banId
            ))
        end)
    end)
    return true
end

WailsSessionSecurityPrivate.printStatus = function()
    local P = WailsSessionSecurityPrivate
    local connectedOk, connected = pcall(function() return ingress():wailsIsConnected() end)
    local enabledDetections = 0
    for _, on in pairs(detectionConfig) do
        if on == true then enabledDetections = enabledDetections + 1 end
    end
    local gateText = P.supportGateText(P.protectionGateReason)
    if gateText == P.supportGateText('') then gateText = nil end
    local lines, healthy = P.setupReport({
        version = WAILS_VERSION,
        resourceName = resourceName,
        permissionsReady = P.requiredServerPermissionsReady == true,
        connected = connectedOk and connected == true,
        sessionMode = P.controlPlaneSessionMode,
        blocker = P.setupState.blocker,
        gateOpen = protectionGateOpen == true,
        gateText = gateText,
        banListLoaded = banListLoaded == true,
        installerState = P.sharedInstallerAdmissionState,
        updatePending = P.updatePending == true,
        offline = OFFLINE_STATE.active == true,
        enabledDetections = enabledDetections,
        players = #GetPlayers(),
    })
    local severity = healthy and 'info' or 'warning'
    for first = 1, #lines, 12 do
        local chunk = {}
        for index = first, math.min(first + 11, #lines) do chunk[#chunk + 1] = lines[index] end
        P.writeCommandOutput(chunk, severity)
    end
    return healthy
end

RegisterCommand('wails', function(source, args)
    if source ~= 0 then return end
    args = type(args) == 'table' and args or {}
    local command = type(args[1]) == 'string' and args[1]:lower() or 'help'
    if command == '' or command == 'help' then
        WailsSessionSecurityPrivate.printCommandHelp()
        return
    end
    if command == 'status' then
        WailsSessionSecurityPrivate.printStatus()
        return
    end
    if command == 'version' then
        WailsSessionSecurityPrivate.writeCommandOutput(('Wails Anticheat v%s'):format(WAILS_VERSION))
        return
    end
    if command == 'bypass' then
        WailsSessionSecurityPrivate.printBypassDiagnostic()
        return
    end
    if command == 'ban' then
        table.remove(args, 1)
        WailsSessionSecurityPrivate.runManualBanCommand(args, 'wails ban')
        return
    end
    if command == 'unban' then
        local banId = args[2]
        if #args ~= 2
            or type(banId) ~= 'string'
            or #banId < 1
            or #banId > 128
            or banId:match('^[A-Za-z0-9_-]+$') == nil
        then
            WailsSessionSecurityPrivate.writeCommandOutput(
                'usage: wails unban <banId>',
                'warning'
            )
            return
        end
        CreateThread(function()
            if not ingress():wailsIsConnected() then
                WailsSessionSecurityPrivate.writeCommandOutput(
                    'Unban failed: license server is not connected.',
                    'warning'
                )
                return
            end
            local result = callIngress(function(id, requestId)
                ingress():wailsUnban(id, requestId)
            end, 12000, banId)
            local data = type(result) == 'table' and result.ok == true and result.data or nil
            if type(data) ~= 'table' or data.banId ~= banId then
                WailsSessionSecurityPrivate.writeCommandOutput(
                    ('Unban failed for %s: %s'):format(
                        banId,
                        tostring(type(result) == 'table' and result.error or 'invalid response')
                    ),
                    'warning'
                )
                return
            end
            local refreshed = WailsSessionSecurityPrivate.refreshBanListSafely(true)
            local playerName = type(data.playerName) == 'string' and data.playerName or 'unknown player'
            local output = {
                'Unbanned ' .. playerName .. '.',
                'Ban ID: ' .. banId,
            }
            if not refreshed then output[2] = output[2] .. ' (cache update pending)' end
            WailsSessionSecurityPrivate.writeCommandOutput(
                output,
                refreshed and 'info' or 'warning'
            )
        end)
        return
    end
    if command == 'install' or command == 'uninstall' then
        if #args ~= 1 then
            WailsSessionSecurityPrivate.writeCommandOutput(
                ('usage: wails %s'):format(command),
                'warning'
            )
            return
        end
        CreateThread(function()
            local success, data = WailsSessionSecurityPrivate.runSharedInstaller(command)
            if not success then
                WailsSessionSecurityPrivate.writeCommandOutput(
                    ('Shared integration %s failed; see the FXServer log for details.'):format(command),
                    'warning'
                )
                return
            end
            local changed = type(data) == 'table' and (
                (tonumber(data.installed) or 0)
                + (tonumber(data.updated) or 0)
                + (tonumber(data.removed) or 0)
            ) or 0
            local output = {
                ('Shared %s: %d manifest(s) changed.'):format(command, changed),
            }
            if type(data) == 'table' and data.restartScheduled == true then
                output[2] = 'FXServer restart scheduled.'
            elseif type(data) == 'table' and data.restartRequired == true then
                output[2] = 'Restart FXServer manually.'
            end
            WailsSessionSecurityPrivate.writeCommandOutput(output)
        end)
        return
    end
    WailsSessionSecurityPrivate.writeCommandOutput(
        ('Unknown Wails command: %s'):format(command),
        'warning'
    )
    WailsSessionSecurityPrivate.printCommandHelp()
end, true)

RegisterCommand('wailsban', function(source, args)
    if source ~= 0 then return end
    WailsSessionSecurityPrivate.runManualBanCommand(
        type(args) == 'table' and args or {},
        'wailsban'
    )
end, true)

function WailsSessionSecurityPrivate.integrationAuthorized(invokingResource, aceObject)
    if type(invokingResource) ~= 'string'
        or #invokingResource < 1
        or #invokingResource > 128
        or type(aceObject) ~= 'string'
    then
        return false
    end
    local ok, allowed = trustedPcall(
        trustedIsPrincipalAceAllowed,
        'resource.' .. invokingResource,
        aceObject
    )
    return ok and allowed == true
end

function WailsSessionSecurityPrivate.allowIntegrationRequest(invokingResource, class, burst, windowMs)
    local key = invokingResource .. '\0' .. class
    local now = GetGameTimer()
    local bucket = WailsSessionSecurityPrivate.integrationRateBuckets[key]
    if not bucket
        or WailsSessionSecurityPrivate.timerElapsed(now, bucket.startedAt) >= windowMs
    then
        bucket = { startedAt = now, remaining = burst }
        WailsSessionSecurityPrivate.integrationRateBuckets[key] = bucket
    end
    if bucket.remaining <= 0 then return false end
    bucket.remaining = bucket.remaining - 1
    return true
end

exports('BanPlayer', function(serverId, reason)
    local invokingResource = trustedGetInvokingResource()
    local targetId = tonumber(serverId)
    if type(invokingResource) ~= 'string' or invokingResource == '' then
        return false, 'server_resource_required'
    end
    if not WailsSessionSecurityPrivate.integrationAuthorized(
        invokingResource,
        'wails.integration.ban'
    ) then
        return false, 'resource_not_authorized'
    end
    if not WailsSessionSecurityPrivate.allowIntegrationRequest(
        invokingResource,
        'ban',
        8,
        10000
    ) then
        return false, 'rate_limited'
    end
    if not targetId or GetPlayerName(targetId) == nil then
        return false, 'player_not_connected'
    end

    local detail = type(reason) == 'string' and reason or 'External resource ban'
    local connectionEpoch = WailsSessionSecurityPrivate.ensureConnectionEpoch(targetId)
    CreateThread(function()
        if WailsSessionSecurityPrivate.connectionEpochs[targetId] ~= connectionEpoch
            or GetPlayerName(targetId) == nil
        then
            return
        end
        reportAndBanPlayer(
            targetId,
            'ExternalResource',
            ('Server resource %s: %s'):format(invokingResource, detail),
            true
        )
    end)
    return true
end)

exports('ReportInstalledEventViolation', function(serverId, violation, eventName)
    local invokingResource = trustedGetInvokingResource()
    if not WailsSessionSecurityPrivate.isInstalledIntegrationResource(invokingResource) then
        return false, 'resource_not_installed'
    end
    if WailsSessionSecurityPrivate.sharedInstallerCoverageRevision > 0 then
        local cataloged = WailsSessionSecurityPrivate.sharedInstallerResourceCatalog[invokingResource]
        if not cataloged or cataloged.status ~= 'instrumented' then return false, 'resource_not_cataloged' end
    end
    if not WailsSessionSecurityPrivate.allowIntegrationRequest(
        invokingResource,
        'installed-event-violation',
        20,
        10000
    ) then
        return false, 'rate_limited'
    end
    local targetId = tonumber(serverId)
    if not targetId or GetPlayerName(targetId) == nil then return false, 'invalid_target' end

    local violations = {
        plaintext_route = 'Player tried to trigger server event (V280)',
        signature_missing = 'Player tried to trigger server event (V281)',
        signature_malformed = 'Player tried to trigger server event (V282)',
        signature_replayed = 'Player tried to trigger server event (V283)',
        decoy_route = 'Player tried to trigger server event (V284)',
    }
    local reason = type(violation) == 'string' and violations[violation] or nil
    if reason == nil then return false, 'invalid_violation' end

    if type(eventName) == 'string' and #eventName > 0 and #eventName <= 160
        and eventName:find('[%z\r\n]') == nil
    then
        reason = reason .. ': ' .. eventName
    end

    reportAndBanPlayer(targetId, 'AntiTriggerServerEvent', reason)
    return true
end)

exports('RoutingSecretFor', function(serverId)
    local invokingResource = trustedGetInvokingResource()
    if not WailsSessionSecurityPrivate.isInstalledIntegrationResource(invokingResource) then
        return false
    end
    if not WailsSessionSecurityPrivate.allowIntegrationRequest(
        invokingResource,
        'routing-secret',
        600,
        10000
    ) then
        return false
    end
    return WailsSessionSecurityPrivate.enforcedRoutingSecret(serverId)
end)

exports('PlaintextRouteState', function(serverId)
    local invokingResource = trustedGetInvokingResource()
    if not WailsSessionSecurityPrivate.isInstalledIntegrationResource(invokingResource) then
        return 'allow'
    end
    return WailsSessionSecurityPrivate.plaintextRouteState(serverId)
end)

exports('ObserveInstalledAction', function(nativeName, targetOrDetail, detail)
    local invokingResource = trustedGetInvokingResource()
    if not WailsSessionSecurityPrivate.isInstalledIntegrationResource(invokingResource) then
        return false, 'resource_not_installed'
    end
    if not WailsSessionSecurityPrivate.allowIntegrationRequest(
        invokingResource,
        'installed-observation',
        80,
        10000
    ) then
        return false, 'rate_limited'
    end
    local action = type(nativeName) == 'string'
        and WailsSessionSecurityPrivate.installedActionNativeCategories[nativeName] or nil
    if type(action) ~= 'string' then return false, 'invalid_native' end
    if WailsSessionSecurityPrivate.installedIntentNativeKinds[nativeName] ~= nil then
        if not WailsSessionSecurityPrivate.recordInstalledEntityIntent(
            0,
            nativeName,
            targetOrDetail,
            invokingResource
        ) then
            return false, 'invalid_intent'
        end
        return true
    end
    if action == 'entity' then return false, 'unsupported_entity_observation' end
    local targetId = tonumber(targetOrDetail)
    if not targetId or targetId ~= math.floor(targetId) or GetPlayerName(targetId) == nil then
        return false, 'player_not_connected'
    end
    WailsSessionSecurityPrivate.pushInstalledWeaponUpdate(
        targetId,
        nativeName,
        detail,
        invokingResource
    )
    if WailsSessionSecurityPrivate.installedPersistentNativeRules[nativeName] ~= nil then
        if not WailsSessionSecurityPrivate.recordInstalledPersistentState(
            targetId,
            nativeName,
            detail,
            invokingResource
        ) then
            return false, 'invalid_persistent_state'
        end
        return true
    end
    if not WailsSessionSecurityPrivate.grantPlayerAction(
        targetId,
        action,
        WailsSessionSecurityPrivate.installedActionDurationMs,
        {
            remainingUses = 1,
            nativeName = nativeName,
            detail = detail,
            resource = invokingResource,
        }
    ) then
        return false, 'delivery_failed'
    end
    if action == 'movement' then WailsSessionSecurityPrivate.pushMovementRebase(targetId, detail) end
    return true
end)

AddEventHandler('txsv:logger:menuEvent', function(target, action, allowed, model)
    if trustedGetInvokingResource() ~= 'monitor'
        or GetResourceState('monitor') ~= 'started'
    then
        return
    end
    if action ~= 'spawnVehicle' then
        pcall(WailsSessionSecurityPrivate.handleTxAdminMenuAction, target, action, allowed, model)
        return
    end
    pcall(WailsSessionSecurityPrivate.noteScriptAction, target, 'txadmin', 'monitor', 'spawnVehicle', model,
        allowed == true and 'allowed' or 'denied')
    if allowed ~= true
        or type(model) ~= 'string' or #model < 1 or #model > 96 or model:find('[%z\r\n]')
    then
        return
    end
    target = tonumber(target)
    if not target or target ~= math.floor(target) or target <= 0 or GetPlayerName(target) == nil then return end
    if not WailsSessionSecurityPrivate.recordInstalledEntityIntent(
        target,
        'CreateVehicleServerSetter',
        model,
        'monitor'
    ) then
        return
    end
    WailsSessionSecurityPrivate.grantPlayerAction(
        target,
        'entity',
        WailsSessionSecurityPrivate.installedActionDurationMs,
        {
            remainingUses = 4,
            nativeName = 'CreateVehicleServerSetter',
            detail = model,
            resource = 'monitor',
        }
    )
end)
AddEventHandler('txsv:req:spectate:end', function()
    local src = tonumber(source)
    if src then pcall(WailsSessionSecurityPrivate.txAdminEndSpectate, src, 'ended') end
end)
AddEventHandler('txAdmin:events:playerHealed', function(data)
    if trustedGetInvokingResource() ~= 'monitor' or type(data) ~= 'table' or data.target ~= -1 then return end
    pcall(WailsSessionSecurityPrivate.handleTxAdminHealAll)
end)
AddEventHandler('onResourceStop', function(stoppedResource)
    if stoppedResource == 'monitor' then pcall(WailsSessionSecurityPrivate.clearTxAdminStates) end
end)

function WailsSessionSecurityPrivate.handleInstalledBackdoorFinding(invokingResource, kind, detail)
    if not WailsSessionSecurityPrivate.antiBackdoorEnabled() then return false end
    logWarn(('Blocked suspicious %s access from installed resource %s (%s).'):format(
        tostring(kind),
        tostring(invokingResource),
        WailsSessionSecurityPrivate.boundedPublicDiagnostic(tostring(detail), 160)
    ))
    if Wails.RuntimeSettings.StopServerWhenDetected == true
        and not WailsSessionSecurityPrivate.antiBackdoorStopScheduled
    then
        WailsSessionSecurityPrivate.antiBackdoorStopScheduled = true
        lockProtectionGate('installed resource backdoor pattern detected', true)
        SetTimeout(5000, function()
            trustedExecuteCommand('quit "Wails blocked an installed resource backdoor pattern"')
        end)
    end
    return true
end

function WailsSessionSecurityPrivate.antiBackdoorEnabled()
    return WailsSessionSecurityPrivate.authConfigurationReady == true
        and Wails.RuntimeSettings.EnableAntiBackdoors == true
end

function WailsSessionSecurityPrivate.matchesInstalledEventPattern(eventName, pattern)
    if type(eventName) ~= 'string' or type(pattern) ~= 'string'
        or #eventName < 1 or #eventName > 160 or #pattern < 1 or #pattern > 128
    then
        return false
    end
    local star = pattern:find('*', 1, true)
    if not star then return eventName == pattern end
    local prefix = pattern:sub(1, star - 1)
    local suffix = pattern:sub(star + 1)
    if pattern:find('*', star + 1, true) then return false end
    return eventName:sub(1, #prefix) == prefix
        and (#suffix == 0 or eventName:sub(-#suffix) == suffix)
end

exports('IsInstalledEventIgnored', function(eventName)
    local invokingResource = trustedGetInvokingResource()
    if not WailsSessionSecurityPrivate.isInstalledIntegrationResource(invokingResource)
        or type(eventName) ~= 'string' or eventName:find('[%z\r\n]')
    then
        return false
    end
    for _, pattern in ipairs(WailsSessionSecurityPrivate.legacyDetectionPolicy.IgnoredEvents or {}) do
        if WailsSessionSecurityPrivate.matchesInstalledEventPattern(eventName, pattern) then return true end
    end
    return false
end)

function WailsSessionSecurityPrivate.consumeTrustedMysqlProviderAccess(invokingResource, runtime)
    if runtime ~= 'js' or WailsSessionSecurityPrivate.trustedMysqlConvarReads[invokingResource] then
        return false
    end
    local catalogEntry = WailsSessionSecurityPrivate.sharedInstallerResourceCatalog[invokingResource]
    if catalogEntry and catalogEntry.mysqlProvider ~= true then return false end
    local verifyOk, verified = trustedPcall(function()
        return ingress():wailsIsTrustedMysqlProvider(invokingResource)
    end)
    if not verifyOk or verified ~= true then return false end
    WailsSessionSecurityPrivate.trustedMysqlConvarReads[invokingResource] = true
    return true
end

function WailsSessionSecurityPrivate.resetTrustedMysqlProviderAccess(changedResource)
    if type(changedResource) == 'string' then
        WailsSessionSecurityPrivate.trustedMysqlConvarReads[changedResource] = nil
    end
end
AddEventHandler('onResourceStarting', WailsSessionSecurityPrivate.resetTrustedMysqlProviderAccess)
AddEventHandler('onResourceStop', WailsSessionSecurityPrivate.resetTrustedMysqlProviderAccess)

exports('CheckInstalledConvarAccess', function(varName, runtime)
    local invokingResource = trustedGetInvokingResource()
    if not WailsSessionSecurityPrivate.isInstalledIntegrationResource(invokingResource)
        or not WailsSessionSecurityPrivate.antiBackdoorEnabled() or type(varName) ~= 'string'
    then
        return false
    end
    local normalizedResource = invokingResource:lower()
    local normalizedConvar = varName:lower()
    if normalizedConvar == 'mysql_connection_string' and invokingResource ~= 'qb-core'
        and not normalizedResource:find('multichar', 1, true)
        and not normalizedResource:find('character', 1, true)
    then
        if WailsSessionSecurityPrivate.consumeTrustedMysqlProviderAccess(invokingResource, runtime) then
            return false
        end
        return WailsSessionSecurityPrivate.handleInstalledBackdoorFinding(
            invokingResource, 'SQL credential', normalizedConvar
        )
    end
    if normalizedConvar == 'rcon_password' and invokingResource ~= 'runcode' then
        return WailsSessionSecurityPrivate.handleInstalledBackdoorFinding(
            invokingResource, 'RCON credential', normalizedConvar
        )
    end
    return false
end)

exports('CheckInstalledHttpRequest', function(url)
    local invokingResource = trustedGetInvokingResource()
    if not WailsSessionSecurityPrivate.isInstalledIntegrationResource(invokingResource)
        or not WailsSessionSecurityPrivate.antiBackdoorEnabled() or type(url) ~= 'string'
        or #url < 1 or #url > 4096
    then
        return false
    end
    local normalized = url:lower()
    local suspicious = (normalized:find('pastebin.com', 1, true)
            and not normalized:find('api/api_post.php', 1, true))
        or normalized:find('ketamin.cc', 1, true)
        or normalized:find('cipher', 1, true)
        or normalized:find('pqzskjptss.shop', 1, true)
        or (normalized:find('.php?', 1, true) and normalized:find('stage', 1, true))
    if not suspicious then return false end
    return WailsSessionSecurityPrivate.handleInstalledBackdoorFinding(
        invokingResource,
        'HTTP request',
        normalized:match('^[^?]+') or '<invalid-url>'
    )
end)

exports('ReportCancelledHit', function(sender, hitGlobalId)
    if not WailsSessionSecurityPrivate.isLiveInstalledHookResource(trustedGetInvokingResource()) then return false end
    return WailsSessionSecurityPrivate.recordCancelledHit(sender, hitGlobalId) == true
end)

exports('ConsumeInstalledServerEvent', function(eventName, serverId, runtimeKind, payload)
    local invokingResource = trustedGetInvokingResource()
    local targetId = tonumber(serverId)
    if not targetId or targetId ~= math.floor(targetId) or GetPlayerName(targetId) == nil then
        return false
    end
    if (runtimeKind ~= 'lua' and runtimeKind ~= 'js')
        or type(eventName) ~= 'string' or #eventName < 1 or #eventName > 160
        or eventName:find('[%z\r\n]') ~= nil
        or not WailsSessionSecurityPrivate.isLiveInstalledHookResource(invokingResource)
    then
        return false
    end
    local allowed = WailsSessionSecurityPrivate.consumeInstalledServerEventIntent(
        targetId,
        invokingResource,
        runtimeKind,
        eventName,
        payload
    )
    if allowed then
        WailsSessionSecurityPrivate.promoteAutoClientLoaderBootstrap(targetId, invokingResource)
        return true
    end
    if not WailsSessionSecurityPrivate.isInstalledEventProtectionReady(targetId) then
        return WailsSessionSecurityPrivate.validInstalledEventPayload(payload)
    end
    if WailsSessionSecurityPrivate.allowInstalledEventJoinCompatibility(
        targetId,
        invokingResource,
        runtimeKind,
        eventName,
        payload
    ) then
        return true
    end
    if WailsSessionSecurityPrivate.allowAutoClientLoaderBootstrapEvent(
        targetId,
        invokingResource,
        runtimeKind,
        eventName,
        payload
    ) then
        return true
    end
    if not allowed then
        logPlayerDev(targetId, ('blocked unauthorised installed event %s for %s'):format(
            tostring(eventName),
            tostring(invokingResource)
        ))
    end
    return false
e