
-- Automatically installed client hooks may only name the native that just ran. Wails derives the
-- category, binds the observation to this exact authenticated source/session and owns the fixed
-- three-second lifetime. Entity and particle calls become exact one-shot type/hash intents rather
-- than a reusable blanket grant. There is deliberately no client-selected target or duration.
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
    ) or not allowRequest(src, 'installed') or type(nativeName) ~= 'string'
        or not WailsSessionSecurityPrivate.isInstalledIntegrationResource(originResource)
    then
        return
    end
    local action = WailsSessionSecurityPrivate.installedActionNativeCategories[nativeName]
    if type(action) ~= 'string' then return end
    -- This event originates on a player-controlled client. A metadata marker proves only that the
    -- named resource is installed; it does not prove that its wrapped native actually ran. Keep
    -- the validated message as bounded telemetry, but never turn it into an action grant,
    -- persistent exception or entity intent. Authoritative integrations use the server-side
    -- ObserveInstalledAction/GrantPlayerAction exports, whose invoking resource is derived inside
    -- the server VM.
    --
    -- The single exception is the movement category, and it is not a grant: it records a bounded,
    -- single-use, budgeted witness that only the server's own OneSync Teleport lane may consume.
    -- Client-side framework teleports have no server-side native call to observe, so without this
    -- the sampler adjudicated every one of them as an ungranted displacement.
    if action == 'movement' then
        WailsSessionSecurityPrivate.recordClientMovementWitness(src, originResource)
    elseif nativeName == 'SetPlayerModel' then
        -- Same exception, same shape, for the same unreachable-grant reason - but keyed on the
        -- exact native, not on its `appearance` category. Six other natives share that category
        -- (SetEntityVisible/SetEntityAlpha/ResetEntityAlpha/SetPedCanRagdoll/... and the plate
        -- setters) and several of them are called constantly by ordinary framework code, so a
        -- category-wide witness would let anything running inside an instrumented resource mint a
        -- steady supply of them. Only a ped model replacement records one, and only the
        -- AntiPedModelChange lane may spend it.
        WailsSessionSecurityPrivate.recordClientAppearanceWitness(src, originResource)
    elseif nativeName == 'SetNuiFocus' then
        -- Third instance, same shape, keyed on the exact native rather than its `ui` category for
        -- the same reason as SetPlayerModel: eleven other natives share `ui` and several of them
        -- (ShowCursorThisFrame, DisableControlAction, DrawSprite) run every frame in ordinary
        -- framework code, so a category-wide witness would let anything inside an instrumented
        -- resource mint an unlimited supply. Only a call that actually takes focus reaches here -
        -- shared.lua's predicate drops the release call - and only the AntiNuiFocus lane may spend
        -- one.
        WailsSessionSecurityPrivate.recordClientNuiFocusWitness(src, originResource)
    end
end)

-- Managed client resources must announce the exact outbound event immediately before Cfx queues
-- it. The announcement is bound to the live Wails token + transport identity and can only create a
-- short, resource-scoped intent. The installed server handler consumes that intent before calling
-- the resource callback once the client has confirmed readiness. Before that synchronized switch,
-- shared.lua/js deliberately keep the original bootstrap route live, matching WaveShield.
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

-- Auto Clientloader uses one server broker in Wails. Target resources contain only a tiny client
-- bootstrap; the server reads and caches the manifest-declared Lua files centrally. This avoids one
-- Luraph/server VM per managed resource. Small payloads keep the direct path; larger payloads use
-- checksummed 64-KiB chunks, one ordered transfer per player, and acknowledge/resend only missing
-- chunks. Discovery starts after the authenticated Wails session is ready, while each transfer gets
-- its own deadline from the moment it actually begins.
WailsSessionSecurityPrivate.autoClientLoaderBroker = {
    requestEvent = '__wails_clientloader:request',
    chunkAckEvent = '__wails_clientloader:chunk-ack',
    bootstrapEvent = '__wails_clientloader:bootstrap',
    bootstrapAckEvent = '__wails_clientloader:bootstrap-ack',
    failureEvent = '__wails_clientloader:failure',
    successEvent = '__wails_clientloader:success',
    timeoutMs = 80000,
    resendMs = 3000,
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

-- Drops every per-player memory of one resource so its next bootstrap request is served from
-- scratch. `finished` is cleared too: it only means "everything expected has been delivered", and a
-- restarted resource makes that untrue again.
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

WailsSessionSecurityPrivate.finishAutoClientLoaderPlayer = function(targetId, state)
    if not WailsSessionSecurityPrivate.autoClientLoaderStateCurrent(targetId, state) then return false end
    for targetResource in pairs(state.expected) do
        if state.completed[targetResource] ~= true then return false end
    end
    state.finished = true
    state.transferQueue = {}
    state.delivered = {}
    logPlayerDev(targetId, 'auto clientloader verified all resources; broker stopped for this player')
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
        Wait(WailsSessionSecurityPrivate.autoClientLoaderBroker.timeoutMs)
        if not WailsSessionSecurityPrivate.autoClientLoaderStateCurrent(targetId, state)
            or state.completed[targetResource] == true
            or state.delivered[targetResource] ~= delivery
        then
            return
        end
        -- The transfer worker blocks on this delivery until the client reports it executed. Mark
        -- the timeout before failing so that wait can never outlive the player it belongs to.
        delivery.deadlineExpired = true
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

WailsSessionSecurityPrivate.sendAutoClientLoaderStatus = function(
    targetId,
    targetResource,
    delivery
)
    TriggerClientEvent(
        '__wails_clientloader:status:' .. targetResource,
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
        local chunkDelayMs = math.max(1, math.ceil((broker.chunkBytes * 1000) / safeBps))
        while WailsSessionSecurityPrivate.autoClientLoaderStateCurrent(targetId, state) do
            local targetResource = table.remove(state.transferQueue, 1)
            if targetResource == nil then break end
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
                local responseEvent = '__wails_clientloader:payload-chunk:' .. targetResource
                while WailsSessionSecurityPrivate.autoClientLoaderStateCurrent(targetId, state)
                    and state.completed[targetResource] ~= true
                    and not WailsSessionSecurityPrivate.autoClientLoaderAllChunksAcknowledged(delivery)
                do
                    local sent = 0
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
                        for chunkIndex = 1, chunkCount do
                            if delivery.ackedChunks[fileIndex][chunkIndex] ~= true then
                                local firstByte = (chunkIndex - 1) * broker.chunkBytes + 1
                                local chunkData = entry.fileCode:sub(
                                    firstByte,
                                    firstByte + broker.chunkBytes - 1
                                )
                                TriggerClientEvent(
                                    responseEvent,
                                    targetId,
                                    delivery.token,
                                    #delivery.prepared.files,
                                    fileIndex,
                                    entry.fileName,
                                    entry.checksum,
                                    chunkIndex,
                                    chunkCount,
                                    chunkData,
                                    WailsSessionSecurityPrivate.autoClientLoaderHash(chunkData)
                                )
                                sent = sent + 1
                                Wait(chunkDelayMs)
                                if not WailsSessionSecurityPrivate.autoClientLoaderStateCurrent(
                                    targetId,
                                    state
                                ) then
                                    break
                                end
                            end
                        end
                        if not WailsSessionSecurityPrivate.autoClientLoaderStateCurrent(
                            targetId,
                            state
                        ) then
                            break
                        end
                    end
                    if sent == 0 then break end
                    -- Resend after the interval, but stop idling the moment the client is done.
                    -- Waiting the full interval unconditionally cost every resource ~3s even when
                    -- it had acknowledged and executed within milliseconds, which turned join time
                    -- into O(resources x resendMs) once delivery became strictly serial.
                    local waited = 0
                    while waited < broker.resendMs
                        and WailsSessionSecurityPrivate.autoClientLoaderStateCurrent(targetId, state)
                        and state.completed[targetResource] ~= true
                        and not WailsSessionSecurityPrivate.autoClientLoaderAllChunksAcknowledged(delivery)
                    do
                        Wait(50)
                        waited = waited + 50
                    end
                end
                -- Chunks acknowledged only proves delivery. Hold the queue until the client reports
                -- that the payload executed, so the next resource cannot run before this one - which
                -- is the whole point of preserving request order.
                while WailsSessionSecurityPrivate.autoClientLoaderStateCurrent(targetId, state)
                    and state.completed[targetResource] ~= true
                    and delivery.deadlineExpired ~= true
                do
                    Wait(100)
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
        logPlayerDev(targetId, ('auto clientloader request accepted for %s'):format(targetResource))
    end
    prepared = delivery.prepared
    WailsSessionSecurityPrivate.sendAutoClientLoaderStatus(targetId, targetResource, delivery)

    -- Every payload is queued, regardless of size. Request arrival order is FiveM's own resource
    -- start order, which is dependency order, so preserving it is what keeps a dependent resource
    -- from running before the core whose exports it takes at file scope. The small-payload direct
    -- send that used to live here overtook the queue and inverted exactly that.
    if delivery.transferStarted ~= true and state.queuedResources[targetResource] ~= true then
        state.queuedResources[targetResource] = true
        state.transferQueue[#state.transferQueue + 1] = targetResource
        WailsSessionSecurityPrivate.startAutoClientLoaderTransferWorker(targetId, state)
    end
end)

RegisterNetEvent(WailsSessionSecurityPrivate.autoClientLoaderBroker.chunkAckEvent)
AddEventHandler(WailsSessionSecurityPrivate.autoClientLoaderBroker.chunkAckEvent, function(
    resourceValue,
    deliveryToken,
    fileIndex,
    chunkIndex
)
    local targetId = tonumber(source)
    if not targetId or not allowRequest(targetId, 'clientloaderack') then return end
    local targetResource = WailsSessionSecurityPrivate.normalizeAutoClientLoaderResource(resourceValue)
    local state = targetId and WailsSessionSecurityPrivate.autoClientLoaderBroker.players[targetId] or nil
    local delivery = state and targetResource and state.delivered[targetResource] or nil
    if not targetId or targetId <= 0 or not targetResource
        or not WailsSessionSecurityPrivate.autoClientLoaderStateCurrent(targetId, state)
        or type(delivery) ~= 'table' or delivery.transferStarted ~= true
        or type(deliveryToken) ~= 'string' or deliveryToken ~= delivery.token
        or type(fileIndex) ~= 'number' or fileIndex ~= math.floor(fileIndex)
        or type(chunkIndex) ~= 'number' or chunkIndex ~= math.floor(chunkIndex)
        or not WailsSessionSecurityPrivate.isAutoClientLoaderSessionReady(targetId)
    then
        return
    end
    local entry = delivery.prepared.files[fileIndex]
    local chunkCount = entry
        and WailsSessionSecurityPrivate.autoClientLoaderFileChunkCount(entry.fileCode) or nil
    if not chunkCount or fileIndex < 1 or fileIndex > #delivery.prepared.files
        or chunkIndex < 1 or chunkIndex > chunkCount
    then
        return
    end
    delivery.ackedChunks[fileIndex] = delivery.ackedChunks[fileIndex] or {}
    delivery.ackedChunks[fileIndex][chunkIndex] = true
    delivery.lastProgressAt = GetGameTimer()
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
    if not targetId or not allowRequest(targetId, 'clientloader') then return end
    local targetResource = WailsSessionSecurityPrivate.normalizeAutoClientLoaderResource(resourceValue)
    local state = targetId and WailsSessionSecurityPrivate.autoClientLoaderBroker.players[targetId] or nil
    local delivery = state and targetResource and state.delivered[targetResource] or nil
    if not WailsSessionSecurityPrivate.autoClientLoaderStateCurrent(targetId, state)
        or not delivery or delivery.bootstrapStarted ~= true
        or type(deliveryToken) ~= 'string' or deliveryToken ~= delivery.token
    then
        return
    end
    if not WailsSessionSecurityPrivate.completeAutoClientLoaderBootstrap(targetId, targetResource, false) then
        state.failed = true
        DropPlayer(targetId, '[WailsAC]\nAuto Clientloader session changed while loading.\nPlease reconnect.')
        return
    end
    state.completed[targetResource] = true
    state.delivered[targetResource] = nil
    state.queuedResources[targetResource] = nil
    logPlayerDev(targetId, ('auto clientloader completed %s'):format(targetResource))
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

-- A resource that starts while players are connected must be servable again. Without this the
-- broker still held completed/delivered state from the previous start, returned early on the fresh
-- bootstrap's request, and the client - which now arms its own deadline - failed after 80s and
-- dropped every affected player. `restart <resource>` is a routine admin action.
AddEventHandler('onResourceStart', function(startedResource)
    if type(startedResource) ~= 'string' then return end
    WailsSessionSecurityPrivate.autoClientLoaderBroker.payloads[startedResource] = nil
    WailsSessionSecurityPrivate.forgetAutoClientLoaderResource(startedResource)
end)

-- Compatibility exports remain same-resource/invoking-resource bound for one update cycle. New
-- managed manifests use only the central broker above.
exports('IsAutoClientLoaderReady', function(serverId)
    local invokingResource = trustedGetInvokingResource()
    local targetId = tonumber(serverId)
    if not WailsSessionSecurityPrivate.isAutoClientLoaderResource(invokingResource) then
        return false
    end
    return WailsSessionSecurityPrivate.isAutoClientLoaderSessionReady(targetId)
end)

-- The target resource validates its own one-time delivery token before calling these exports.
-- GetInvokingResource binds every transition to that exact managed resource; the client can neither
-- open another resource's bootstrap lane nor extend the deadline directly.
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

local function isClientDetectionReady(src)
    local state = crossChannelLiveness[src]
    return state ~= nil and state.clientReadyIssued == true
end
