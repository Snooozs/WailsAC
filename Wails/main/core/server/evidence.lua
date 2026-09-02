
-- ===========================================================================
-- WebRTC relay (ehemals stuff/server/webrtc.lua)
--
-- Forwards WebRTC signaling both directions between the Panel and a specific player's NUI.
-- FiveM -> Panel: request/reply via Wails.CallIngress. Panel -> FiveM: server push
-- (TriggerEvent('wails:push:<type>', ...) from ingress.js), each targeted at one specific
-- player (data.playerId), never broadcast.
-- ===========================================================================

-- Safe JSON decode for all downstream/client payloads: json.decode succeeds on scalars too
-- (e.g. '5' / 'true' / 'null'), so a subsequent field index like data.streamId would raise
-- "attempt to index a number value". Return nil unless the payload decodes to a table.
local function decodeJsonTable(payloadJson)
    if type(payloadJson) ~= 'string' or #payloadJson == 0 or #payloadJson > 196608 then return nil end
    local ok, data = pcall(json.decode, payloadJson)
    if not ok or type(data) ~= 'table' then return nil end
    return data
end

-- Panel configuration changes are pushed over the already-authenticated ingress socket so an
-- open server session does not keep a stale gameplay-proof setting until its next reconnect.
AddEventHandler('wails:push:configuration:update', function(capability, payloadJson)
    if not guardInternalEvent(capability, 'wails:push:configuration:update') then return end
    if not WailsSessionSecurityPrivate.authConfigurationReady then
        WailsSessionSecurityPrivate.resyncAfterControlPlaneFault(
            'configuration push raced the authenticated snapshot'
        )
        return
    end
    local data = decodeJsonTable(payloadJson)
    local function rejectUpdate(reason)
        logDev('rejected authenticated configuration update: ' .. tostring(reason))
        WailsSessionSecurityPrivate.resyncAfterControlPlaneFault(
            'authenticated configuration update was malformed'
        )
    end
    if not data or data.type ~= 'configuration:update' then
        rejectUpdate('invalid envelope')
        return
    end

    local allowedFields = {
        type = true,
        policyRevision = true,
        configuration = true,
        runtimeSettings = true,
        gameplayProofEnabled = true,
        legacyDetectionPolicy = true,
    }
    for key in pairs(data) do
        if not allowedFields[key] then
            rejectUpdate('unknown field')
            return
        end
    end

    local policy = WailsSessionSecurityPrivate.validatePolicySnapshot(data)
    if not policy then
        rejectUpdate('invalid field value')
        return
    end

    local currentRevision = WailsSessionSecurityPrivate.controlPlanePolicyRevision
    if policy.policyRevision <= currentRevision then
        logDev(
            ('ignored stale/duplicate policy push: received=%d current=%d'):format(
                policy.policyRevision,
                currentRevision
            )
        )
        return
    end
    if policy.policyRevision ~= currentRevision + 1 then
        -- A missing revision proves at least one downstream notification was lost. Do not guess
        -- which partial state is newest: close admission immediately and ask the DB-backed
        -- getPolicy path for one full authoritative snapshot.
        WailsSessionSecurityPrivate.policySynchronized = false
        lockProtectionGate('authenticated policy revision gap')
        CreateThread(function()
            WailsSessionSecurityPrivate.synchronizePolicy()
        end)
        return
    end

    local previousIgnoredScripts = json.encode(Wails.RuntimeSettings.IgnoredScripts or {})
    local previousAutoClientLoader = Wails.RuntimeSettings.AutoClientLoader == true
    if not WailsSessionSecurityPrivate.commitPolicySnapshot(policy, true) then return end
    WailsSessionSecurityPrivate.policySynchronized = true
    logDev('policy updated at revision ' .. tostring(policy.policyRevision))
    if (
        previousIgnoredScripts ~= json.encode(Wails.RuntimeSettings.IgnoredScripts or {})
        or previousAutoClientLoader ~= (Wails.RuntimeSettings.AutoClientLoader == true)
    ) and not WailsSessionSecurityPrivate.sharedInstallerSkipAutomaticForBoot
    then
        local autoClientLoaderChanged = previousAutoClientLoader
            ~= (Wails.RuntimeSettings.AutoClientLoader == true)
        CreateThread(function()
            WailsSessionSecurityPrivate.runSharedInstaller('install', autoClientLoaderChanged)
        end)
    end
end)

-- NUI -> client -> server evidence relay. Every phase must match a capture the server itself
-- initiated for this exact source; a client can never upload arbitrary evidence for another
-- player or attach a clip to a ban of its choosing.
function WailsSessionSecurityPrivate.failEvidenceCapture(src, capture, reason, retryable)
    if pendingEvidenceCaptures[src] ~= capture then return false end
    pendingEvidenceCaptures[src] = nil
    pcall(function()
        ingress():wailsTransportSetEvidenceWindow(src, capture.captureId, false)
    end)
    logDev(('evidence capture aborted src=%s: %s'):format(tostring(src), tostring(reason)))
    capture.promise:resolve({
        cached = false,
        retryable = retryable == true,
        failureCode = WailsSessionSecurityPrivate.boundedPublicDiagnostic(reason, 160),
    })
    return true
end

local clientEvidenceFailureCodes = {
    clip_empty = true,
    clip_too_large = true,
    gameplay_proof_disabled = true,
    recorder_unavailable = true,
    transport_failed = true,
    capture_failed = true,
}

local function handleSecureEvidenceUpload(src, data)
    if type(data) ~= 'table' then
        logDev('evidence upload REJECTED src=' .. tostring(src) .. ': invalid decrypted payload')
        return
    end
    local capture = pendingEvidenceCaptures[src]
    if not capture then
        logDev('evidence upload REJECTED src=' .. tostring(src) .. ': no pending capture (already finalized/expired/cleared?)')
        return
    end
    if data.captureId ~= capture.captureId then
        logDev(('evidence upload REJECTED src=%d: captureId mismatch (got %s, expected %s)'):format(src, tostring(data.captureId), tostring(capture.captureId)))
        return
    end
    if type(data.phase) ~= 'string' then
        logDev('evidence upload REJECTED src=' .. tostring(src) .. ': missing/invalid phase field')
        return
    end

    -- A capture failure is not a ban failure. This authenticated, capture-bound phase closes the
    -- local evidence window immediately so the already-durable ban can continue without waiting
    -- for requestBanEvidence's 45-second safety timeout. It intentionally bypasses the evidence
    -- rate bucket: a player who is already being banned can only discard their optional clip and
    -- accelerate their own kick, never affect another source or cancel the basis ban.
    if data.phase == 'abort' then
        local failureCode = type(data.failureCode) == 'string'
            and clientEvidenceFailureCodes[data.failureCode] == true
            and data.failureCode
            or 'invalid_failure_code'
        WailsSessionSecurityPrivate.failEvidenceCapture(
            src,
            capture,
            'authenticated client capture failure: ' .. failureCode,
            failureCode == 'transport_failed'
        )
        return
    end

    if not gameplayProofEnabled then
        logDev('evidence upload REJECTED src=' .. tostring(src) .. ': gameplay proof disabled')
        WailsSessionSecurityPrivate.failEvidenceCapture(src, capture, 'gameplay proof disabled during capture')
        return
    end
    -- Diagnostic only (temporary): every early-return in this handler needs a terminal outcome.
    -- The NUI callback confirms local enqueue/crypto completion, not application-level acceptance
    -- here, so a rejected capture must resolve the ban worker instead of leaving it until timeout.
    if not allowRequest(src, 'evidence') then
        logDev('evidence upload REJECTED src=' .. tostring(src) .. ': rate limited')
        WailsSessionSecurityPrivate.failEvidenceCapture(src, capture, 'evidence upload rate limited')
        return
    end

    logDev(('evidence upload src=%d phase=%s%s'):format(
        src, data.phase,
        data.phase == 'chunk' and (' kind=' .. tostring(data.kind) .. ' chunkIndex=' .. tostring(data.chunkIndex) .. ' base64Len=' .. tostring(data.chunkBase64 and #data.chunkBase64)) or ''
    ))

    if data.phase == 'begin' then
        if capture.phase ~= 'awaiting_begin'
            or type(data.mimeType) ~= 'string'
            or #data.mimeType < 1
            or #data.mimeType > 64
        then
            logDev('evidence upload REJECTED src=' .. tostring(src) .. ': begin phase invalid mimeType')
            WailsSessionSecurityPrivate.failEvidenceCapture(src, capture, 'invalid or duplicate begin phase')
            return
        end
        local payload = json.encode({
            captureId = capture.captureId,
            playerId = src,
            -- Freeze identity at the durable ban boundary. Reading the numeric source again here
            -- could attach a late chunk to a replacement connection after source reuse.
            playerName = capture.playerName,
            playerLicense = capture.playerLicense,
            detectionType = capture.detectionType,
            reason = capture.reason,
            mimeType = data.mimeType,
        })
        local ok, deliveredOrErr = pcall(function() return ingress():wailsEvidenceStart(payload) end)
        if not ok then
            logDev('evidence upload begin phase THREW src=' .. tostring(src) .. ': ' .. tostring(deliveredOrErr))
            WailsSessionSecurityPrivate.failEvidenceCapture(src, capture, 'begin relay threw')
        elseif deliveredOrErr == false then
            logDev('evidence upload begin phase NOT CACHED src=' .. tostring(src))
            WailsSessionSecurityPrivate.failEvidenceCapture(src, capture, 'local spool begin failed')
        else
            capture.phase = 'streaming'
            capture.beganAt = GetGameTimer()
            -- All evidence phases use separate latent transfers. A local NUI send receipt proves
            -- only that Cfx accepted the transfer, not that the server processed it before the
            -- next transfer. Explicitly acknowledge the durable begin boundary before ui.js sends
            -- chunk zero, otherwise a faster chunk can overtake begin and abort a valid capture.
            local acknowledged = sendSecureControl(src, 'evidence_upload_ack', {
                captureId = capture.captureId,
                nextChunk = capture.nextChunk,
            })
            if not acknowledged then
                WailsSessionSecurityPrivate.failEvidenceCapture(
                    src,
                    capture,
                    'failed to acknowledge locally cached evidence begin'
                )
                return
            end
        end
    elseif data.phase == 'chunk' then
        if capture.phase ~= 'streaming'
            or type(data.chunkIndex) ~= 'number'
            or data.chunkIndex < 0
            or data.chunkIndex ~= math.floor(data.chunkIndex)
            or data.chunkIndex ~= capture.nextChunk
            or data.chunkIndex >= WailsSessionSecurityPrivate.maxEvidenceCaptureChunks
        then
            logDev('evidence upload REJECTED src=' .. tostring(src) .. ': chunk phase invalid chunkIndex ' .. tostring(data.chunkIndex))
            WailsSessionSecurityPrivate.failEvidenceCapture(src, capture, 'out-of-order or invalid chunk')
            return
        end
        -- ui.js's 32KiB raw latent chunk base64-encodes to 43692 chars. 46000 leaves strict
        -- encoding margin and stays under ingress.js's 64KiB evidence_upload kind limit, which is
        -- the ceiling that actually bites first - well before the 192KiB transport frame cap.
        if type(data.chunkBase64) ~= 'string'
            or #data.chunkBase64 == 0
            or #data.chunkBase64 > 46000
            or data.chunkBase64:match('^[A-Za-z0-9+/]+=?=?$') == nil
            or capture.base64Bytes + #data.chunkBase64
                > WailsSessionSecurityPrivate.maxEvidenceCaptureBase64Bytes
        then
            logDev('evidence upload REJECTED src=' .. tostring(src) .. ': chunk phase invalid chunkBase64 length ' .. tostring(data.chunkBase64 and #data.chunkBase64))
            WailsSessionSecurityPrivate.failEvidenceCapture(
                src,
                capture,
                'chunk encoding or capture byte budget invalid'
            )
            return
        end
        local payload = json.encode({
            captureId = capture.captureId,
            chunkIndex = data.chunkIndex,
            chunkBase64 = data.chunkBase64,
        })
        local ok, deliveredOrErr = pcall(function() return ingress():wailsEvidenceChunk(payload) end)
        if not ok then
            logDev('evidence upload chunk ' .. tostring(data.chunkIndex) .. ' THREW src=' .. tostring(src) .. ': ' .. tostring(deliveredOrErr))
            WailsSessionSecurityPrivate.failEvidenceCapture(src, capture, 'chunk relay threw')
        elseif deliveredOrErr == false then
            logDev('evidence upload chunk ' .. tostring(data.chunkIndex) .. ' NOT CACHED src=' .. tostring(src))
            WailsSessionSecurityPrivate.failEvidenceCapture(src, capture, 'local spool chunk failed')
        else
            capture.base64Bytes = capture.base64Bytes + #data.chunkBase64
            capture.nextChunk = capture.nextChunk + 1
            capture.lastChunkAt = GetGameTimer()
            if capture.firstChunkAt == nil then capture.firstChunkAt = capture.lastChunkAt end
            -- Replace the browser's former blind 20ms-per-frame throttle with a real bounded
            -- application window. The acknowledgement is emitted only after ingress.js accepted
            -- this chunk into the local FXServer spool; one latent frame may be in flight.
            if capture.nextChunk % WailsSessionSecurityPrivate.evidenceAckWindowChunks == 0 then
                local acknowledged = sendSecureControl(src, 'evidence_upload_ack', {
                    captureId = capture.captureId,
                    nextChunk = capture.nextChunk,
                })
                if not acknowledged then
                    WailsSessionSecurityPrivate.failEvidenceCapture(
                        src,
                        capture,
                        'failed to acknowledge locally cached evidence window'
                    )
                    return
                end
            end
        end
    elseif data.phase == 'finalize' then
        -- 4MiB max clip / 16KiB latent chunks (see ui.js and ingress handlers) = 256 chunks.
        if capture.phase ~= 'streaming'
            or type(data.totalChunks) ~= 'number'
            or data.totalChunks < 0
            or data.totalChunks > WailsSessionSecurityPrivate.maxEvidenceCaptureChunks
            or data.totalChunks ~= math.floor(data.totalChunks)
            or data.totalChunks ~= capture.nextChunk
        then
            logDev('evidence upload REJECTED src=' .. tostring(src) .. ': finalize phase invalid totalChunks ' .. tostring(data.totalChunks))
            WailsSessionSecurityPrivate.failEvidenceCapture(src, capture, 'invalid finalize phase')
            return
        end
        capture.phase = 'finalizing'
        capture.finalizeAt = GetGameTimer()
        -- No separate screenshot phase anymore. Finalize now waits only for ingress.js to fsync
        -- and atomically mark the local clip complete; remote ingress upload is replayed from that
        -- durable server cache and no longer owns the player's kick latency.
        local payload = json.encode({
            captureId = capture.captureId,
            totalChunks = math.floor(data.totalChunks),
        })
        local result = callIngress(function(payloadJson, requestId)
            ingress():wailsEvidenceFinalize(payloadJson, requestId)
        end, 15000, payload)

        -- callIngress yields. The old connection may drop and a new player can reuse this numeric
        -- source with its own capture before the finalize ACK returns. Only the exact capture object
        -- that started this await may clear/resolve the slot; playerDropped/timeout already resolve
        -- the old promise independently.
        local stillCurrentCapture = pendingEvidenceCaptures[src] == capture
        local windowCloseOk, windowClosed = pcall(function()
            return ingress():wailsTransportSetEvidenceWindow(src, capture.captureId, false)
        end)
        if stillCurrentCapture and (not windowCloseOk or windowClosed ~= true) then
            logDev('failed to close evidence transport window for ' .. tostring(src))
        end
        if not stillCurrentCapture then return end
        pendingEvidenceCaptures[src] = nil
        local resultData = type(result) == 'table' and result.ok == true
            and type(result.data) == 'table'
            and result.data
            or nil
        local cachedCaptureId = resultData and resultData.captureId or nil
        local cached = resultData and resultData.cached or nil
        local videoBytes = resultData and resultData.videoBytes or nil
        local evidenceHash = resultData and resultData.evidenceHash or nil
        local evidenceValid = cached == true
            and cachedCaptureId == capture.captureId
            and type(videoBytes) == 'number'
            and videoBytes == math.floor(videoBytes)
            and videoBytes >= 1
            and videoBytes <= (4 * 1024 * 1024)
            and type(evidenceHash) == 'string'
            and #evidenceHash == 64
            and evidenceHash:match('^[a-f0-9]+$') ~= nil
        if evidenceValid then
            logDev('evidence cached locally src=' .. tostring(src) .. ': ' .. capture.captureId)
            capture.promise:resolve({
                captureId = capture.captureId,
                cached = true,
                videoBytes = videoBytes,
                evidenceHash = evidenceHash,
            })
        else
            local resultError = type(result) == 'table' and result.error or 'finalize_failed'
            logDev('evidence capture failed for ' .. tostring(src) .. ': ' .. tostring(resultError))
            capture.promise:resolve(nil)
        end
    else
        WailsSessionSecurityPrivate.failEvidenceCapture(src, capture, 'unknown evidence phase')
    end
end
secureMessageHandlers.evidence_upload = handleSecureEvidenceUpload

local function sanitizeClientLiveState(data)
    if type(data) ~= 'table' then return nil end
    local state = {}
    if type(data.fps) == 'number' and data.fps == data.fps
        and data.fps >= 1 and data.fps <= 1000
    then
        state.fps = math.floor(data.fps)
    end
    if type(data.speed) == 'number' and data.speed == data.speed and data.speed >= 0 and data.speed <= 1000 then
        state.speed = data.speed
    end
    if type(data.weapon) == 'string' and #data.weapon > 0 and #data.weapon <= 64 then
        state.weapon = data.weapon
    end
    if type(data.ammo) == 'number' and data.ammo == data.ammo and data.ammo >= 0 and data.ammo <= 100000 then
        state.ammo = math.floor(data.ammo)
    end
    if data.vehicle == false then
        state.vehicle = false
    elseif type(data.vehicle) == 'table' then
        local vehicle = {}
        if type(data.vehicle.model) == 'string' and #data.vehicle.model > 0 and #data.vehicle.model <= 64 then
            vehicle.model = data.vehicle.model
        end
        if type(data.vehicle.speed) == 'number' and data.vehicle.speed == data.vehicle.speed and data.vehicle.speed >= 0 and data.vehicle.speed <= 1000 then
            vehicle.speed = data.vehicle.speed
        end
        if type(data.vehicle.health) == 'number' and data.vehicle.health == data.vehicle.health and data.vehicle.health >= 0 and data.vehicle.health <= 100000 then
            vehicle.health = math.floor(data.vehicle.health)
        end
        if next(vehicle) then state.vehicle = vehicle end
    end
    if type(data.extraIdentifiers) == 'table' and #data.extraIdentifiers <= 3 then
        local identifiers = {}
        local seen = {}
        for index = 1, #data.extraIdentifiers do
            local candidate = data.extraIdentifiers[index]
            local value = type(candidate) == 'table' and candidate.value or nil
            local identifierType = type(candidate) == 'table' and candidate.type or nil
            local valid = type(value) == 'string'
                and not seen[value]
                and (
                    (identifierType == 'HWID' and #value == 68 and value:match('^fid:[0-9a-f]+$'))
                    or (identifierType == 'OTHER' and #value == 68 and value:match('^sid:[0-9a-f]+$'))
                    or (identifierType == 'OTHER' and #value == 69 and value:match('^sid2:[0-9a-f]+$'))
                )
            if not valid then
                return nil
            end
            seen[value] = true
            identifiers[#identifiers + 1] = { type = identifierType, value = value }
        end
        if #identifiers == 3 then
            table.sort(identifiers, function(a, b) return a.value < b.value end)
            state.extraIdentifiers = identifiers
            local signatureParts = {}
            for index = 1, #identifiers do signatureParts[index] = identifiers[index].value end
            state.identifierSignature = table.concat(signatureParts, '|')
        end
    end
    return state
end

-- Client telemetry payload values are display-only and separately rate-limited. They are never a
-- trusted input for detections or bans. A frame only counts as the second liveness channel if it
-- also carries the Lua-side monotonic counter that the authenticated heartbeat later corroborates;
-- a NUI-side loop of fresh AES-GCM live_state frames can no longer stand in for the real Lua thread.
local PLAYER_LIVE_STATE_DEVLOG = {
    maxEntries = 8,
    maxMessageLength = 512,
    severities = { info = true, ok = true, warn = true, dev = true },
}

local function collectLiveStateDevLogs(src, entries)
    if type(entries) ~= 'table' then return end
    local count = math.min(#entries, PLAYER_LIVE_STATE_DEVLOG.maxEntries)
    for index = 1, count do
        local entry = entries[index]
        if type(entry) == 'table'
            and type(entry.severity) == 'string'
            and PLAYER_LIVE_STATE_DEVLOG.severities[entry.severity]
            and type(entry.message) == 'string'
            and #entry.message > 0
        then
            -- Keep client text explicitly marked and server-timestamped. It is diagnostic data,
            -- never a detection input, and only reaches the staff-only player-devlog stream.
            pushPlayerDevLog(src, entry.severity, 'client: ' .. entry.message:sub(1, PLAYER_LIVE_STATE_DEVLOG.maxMessageLength))
        end
    end
end

local function handleSecureLiveState(src, data)
    if not allowRequest(src, 'livestate') then return end
    local luaCounter = type(data) == 'table' and data.luaCounter or nil
    if type(luaCounter) ~= 'string' or #luaCounter == 0 or #luaCounter > 20 or luaCounter:find('%D') then
        logDev('ignoring live_state from ' .. tostring(src) .. ': missing lua counter')
        return
    end
    luaCounter = tonumber(luaCounter)
    if not luaCounter or luaCounter < 1 or luaCounter > 1000000000000 then
        logDev('ignoring live_state from ' .. tostring(src) .. ': invalid lua counter')
        return
    end

    local lastLuaCounter = secureLiveStateCounters[src] or 0
    if luaCounter <= lastLuaCounter then
        logDev(('ignoring replayed/out-of-order live_state from %s: %s <= %s'):format(
            tostring(src),
            tostring(luaCounter),
            tostring(lastLuaCounter)
        ))
        return
    end

    local state = sanitizeClientLiveState(data)
    if state then
        local previousIdentifierSignature = clientLiveState[src] and clientLiveState[src].identifierSignature or nil
        secureLiveStateCounters[src] = luaCounter
        clientLiveState[src] = state
        local acceptedAt = GetGameTimer()
        WailsSessionSecurityPrivate.noteBootstrapWatchdogTick(acceptedAt)
        noteAcceptedLiveState(src, acceptedAt)
        collectLiveStateDevLogs(src, data.devLogs)
        -- Player diagnostics share this already authenticated lane instead of opening another
        -- client-triggered event. The actual panel upload runs in a separate thread so ingress
        -- latency cannot delay live-state liveness accounting.
        flushPlayerDevLogForSource(src)
        if state.identifierSignature and state.identifierSignature ~= previousIdentifierSignature then
            Wails.SyncPlayerIdentifiers(src, true)
        end
    end
end
secureMessageHandlers.live_state = handleSecureLiveState

-- Stores one authenticated client claim about which ped the client thinks it is driving. It makes
-- no decision: the OneSync sampler is the only place that compares it against the server's own
-- read. A malformed or replayed body is dropped silently and is never enforcement evidence - an
-- authenticated frame with a bad body proves a broken or mixed runtime session, not a cheat.
secureMessageHandlers.ped_identity = function(src, body)
    if not allowRequest(src, 'pedidentity') or type(body) ~= 'table' then return end
    local sequence = tonumber(body.seq)
    local model = tonumber(body.model)
    local netId = tonumber(body.netId)
    if not sequence or sequence ~= math.floor(sequence) or sequence < 1 or sequence > 2147483647
        or not model or model ~= math.floor(model)
        or model < -2147483648 or model > 4294967295
        or not netId or netId ~= math.floor(netId) or netId < 0 or netId > 4294967295
    then
        return
    end
    local epoch = WailsSessionSecurityPrivate.connectionEpochs[src]
    if epoch == nil then return end
    local previous = WailsSessionSecurityPrivate.pedIdentitySamples[src]
    -- Strictly increasing per connection. Without this a replayed frame could supply the second
    -- "independent" confirmation the lane requires from what is really one observation.
    if type(previous) == 'table' and previous.connectionEpoch == epoch
        and type(previous.sequence) == 'number' and sequence <= previous.sequence
    then
        return
    end
    if model < 0 then model = model + 4294967296 end
    WailsSessionSecurityPrivate.pedIdentitySamples[src] = {
        connectionEpoch = epoch,
        sequence = sequence,
        model = model,
        netId = netId,
        receivedAt = GetGameTimer(),
    }
end

function WailsSessionSecurityPrivate.validWebrtcStreamId(streamId)
    return type(streamId) == 'string'
        and #streamId == 36
        and streamId:sub(9, 9) == '-'
        and streamId:sub(14, 14) == '-'
        and streamId:sub(19, 19) == '-'
        and streamId:sub(24, 24) == '-'
        and streamId:match('^[0-9a-f%-]+$') ~= nil
        and #streamId:gsub('-', '') == 32
end

function WailsSessionSecurityPrivate.pruneWebrtcStreams(src, now)
    local state = WailsSessionSecurityPrivate.webrtcClientSessions[src]
    if not state then return nil end
    for streamId, stream in pairs(state.streams) do
        local elapsed = WailsSessionSecurityPrivate.timerElapsed(now, stream.lastSeenAt)
        local expired = (
            (stream.phase == nil or stream.phase == 'signaling')
            and elapsed > WailsSessionSecurityPrivate.webrtcSignalingTtlMs
        ) or (
            stream.phase == 'closing'
            and elapsed > WailsSessionSecurityPrivate.webrtcClosingTtlMs
        )
        if expired then
            -- A registry lease may expire, but the NUI PeerConnection does not disappear with the
            -- Lua table entry. Close it through the encrypted channel before releasing the slot;
            -- otherwise four forgotten five-minute streams can coexist with four newly-issued ones.
            local stopped = sendSecureControl(src, 'webrtc_stop_stream', { streamId = streamId })
            state.streams[streamId] = nil
            state.streamCount = math.max(0, state.streamCount - 1)
            if not stopped then
                state.cleanupFailed = true
                WailsSessionSecurityPrivate.disconnectClientSession(
                    src,
                    '[WailsAC]\nWebRTC stream cleanup failed.\nPlease reconnect.'
                )
                return state
            end
        end
    end
    return state
end

function WailsSessionSecurityPrivate.registerWebrtcStream(src, streamId)
    if not WailsSessionSecurityPrivate.validWebrtcStreamId(streamId) then
        return nil, 'invalid stream id'
    end
    local now = GetGameTimer()
    local state = WailsSessionSecurityPrivate.pruneWebrtcStreams(src, now)
    if not state then
        state = {
            streams = {},
            streamCount = 0,
            inFlight = 0,
            queue = {},
            queuedBytes = 0,
            drainRunning = false,
            cleanupFailed = false,
        }
        WailsSessionSecurityPrivate.webrtcClientSessions[src] = state
    end
    if state.cleanupFailed then return nil, 'stream cleanup failed' end
    local stream = state.streams[streamId]
    if stream then
        if stream.phase == 'signaling' then stream.lastSeenAt = now end
        return stream
    end
    if state.streamCount >= WailsSessionSecurityPrivate.webrtcMaxActiveStreams then
        return nil, 'active stream limit reached'
    end
    stream = { lastSeenAt = now, phase = 'signaling' }
    state.streams[streamId] = stream
    state.streamCount = state.streamCount + 1
    return stream
end

function WailsSessionSecurityPrivate.requireWebrtcStream(src, streamId)
    if not WailsSessionSecurityPrivate.validWebrtcStreamId(streamId) then return nil end
    local state = WailsSessionSecurityPrivate.pruneWebrtcStreams(src, GetGameTimer())
    if state and state.cleanupFailed then return nil, state end
    local stream = state and state.streams[streamId] or nil
    return stream, state
end

function WailsSessionSecurityPrivate.removeWebrtcStream(src, streamId)
    local state = WailsSessionSecurityPrivate.webrtcClientSessions[src]
    if not state or not state.streams[streamId] then return end
    state.streams[streamId] = nil
    state.streamCount = math.max(0, state.streamCount - 1)
end

function WailsSessionSecurityPrivate.purgeWebrtcQueueForStream(state, streamId)
    if type(state) ~= 'table' or type(state.queue) ~= 'table' then return end
    local retained = {}
    local retainedBytes = 0
    for _, item in ipairs(state.queue) do
        if item.streamId ~= streamId then
            retained[#retained + 1] = item
            retainedBytes = retainedBytes + #item.payload
        end
    end
    state.queue = retained
    state.queuedBytes = retainedBytes
end

function WailsSessionSecurityPrivate.abortWebrtcStream(src, state, streamId, reason)
    if WailsSessionSecurityPrivate.webrtcClientSessions[src] ~= state then return end
    WailsSessionSecurityPrivate.purgeWebrtcQueueForStream(state, streamId)
    if not state.streams[streamId] then return end
    local stopped = sendSecureControl(src, 'webrtc_stop_stream', { streamId = streamId })
    WailsSessionSecurityPrivate.removeWebrtcStream(src, streamId)
    if not stopped and GetPlayerName(src) ~= nil then
        WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nWebRTC signaling failed.\nPlease reconnect.'
        )
    end
    logDev(('webrtc: aborted stream %s for %s: %s'):format(
        tostring(streamId),
        tostring(src),
        tostring(reason)
    ))
end

function WailsSessionSecurityPrivate.drainWebrtcQueue(src, state)
    while WailsSessionSecurityPrivate.webrtcClientSessions[src] == state
        and #state.queue > 0
    do
        local item = table.remove(state.queue, 1)
        state.queuedBytes = math.max(0, state.queuedBytes - #item.payload)
        state.inFlight = 1
        local result = callIngress(
            function(payloadJson, requestId)
                ingress():wailsSyncWebrtcEvent(payloadJson, requestId)
            end,
            10000,
            item.payload
        )
        state.inFlight = 0
        if WailsSessionSecurityPrivate.webrtcClientSessions[src] ~= state then return end
        if type(result) ~= 'table' or result.ok ~= true then
            local resultError = type(result) == 'table' and result.error or 'invalid result'
            logDev(('failed to relay WebRTC client event (%s): %s'):format(
                tostring(item.eventType),
                tostring(resultError or 'unknown error')
            ))
            WailsSessionSecurityPrivate.abortWebrtcStream(
                src,
                state,
                item.streamId,
                'ingress relay failed'
            )
        end
    end
    if WailsSessionSecurityPrivate.webrtcClientSessions[src] == state then
        state.drainRunning = false
    end
end

function WailsSessionSecurityPrivate.enqueueWebrtcEvent(src, state, item)
    if WailsSessionSecurityPrivate.webrtcClientSessions[src] ~= state
        or type(item) ~= 'table'
        or type(item.payload) ~= 'string'
    then
        return false
    end
    if #state.queue >= WailsSessionSecurityPrivate.webrtcMaxQueuedEvents
        or state.queuedBytes + #item.payload
            > WailsSessionSecurityPrivate.webrtcMaxQueuedBytes
    then
        return false
    end
    state.queue[#state.queue + 1] = item
    state.queuedBytes = state.queuedBytes + #item.payload
    if not state.drainRunning then
        state.drainRunning = true
        CreateThread(function()
            WailsSessionSecurityPrivate.drainWebrtcQueue(src, state)
        end)
    end
    return true
end

function WailsSessionSecurityPrivate.hasOnlyTableKeys(value, allowed)
    if type(value) ~= 'table' then return false end
    for key in pairs(value) do
        if allowed[key] ~= true then return false end
    end
    return true
end

function WailsSessionSecurityPrivate.isJsonNull(value)
    if value == nil then return true end
    if type(json) ~= 'table' then return false end
    local sentinel = trustedRawget(json, 'null')
    return sentinel ~= nil and value == sentinel
end

function WailsSessionSecurityPrivate.validWebrtcClientEvent(eventType, data)
    if type(data) ~= 'table'
        or not WailsSessionSecurityPrivate.validWebrtcStreamId(data.streamId)
    then
        return false
    end
    if eventType == 'answer' then
        return WailsSessionSecurityPrivate.hasOnlyTableKeys(data, { streamId = true, answer = true })
            and type(data.answer) == 'table'
            and WailsSessionSecurityPrivate.hasOnlyTableKeys(data.answer, { type = true, sdp = true })
            and data.answer.type == 'answer'
            and type(data.answer.sdp) == 'string'
            and #data.answer.sdp >= 1
            and #data.answer.sdp <= 96 * 1024
    end
    if eventType == 'ice_candidate' then
        if not WailsSessionSecurityPrivate.hasOnlyTableKeys(
            data,
            { streamId = true, candidate = true }
        ) or type(data.candidate) ~= 'table'
            or not WailsSessionSecurityPrivate.hasOnlyTableKeys(data.candidate, {
                candidate = true,
                sdpMid = true,
                sdpMLineIndex = true,
                usernameFragment = true,
            })
            or type(data.candidate.candidate) ~= 'string'
            or #data.candidate.candidate < 1
            or #data.candidate.candidate > 16384
        then
            return false
        end
        if not WailsSessionSecurityPrivate.isJsonNull(data.candidate.sdpMid)
            and (type(data.candidate.sdpMid) ~= 'string' or #data.candidate.sdpMid > 256)
        then
            return false
        end
        if not WailsSessionSecurityPrivate.isJsonNull(data.candidate.sdpMLineIndex)
            and (type(data.candidate.sdpMLineIndex) ~= 'number'
                or data.candidate.sdpMLineIndex ~= math.floor(data.candidate.sdpMLineIndex)
                or data.candidate.sdpMLineIndex < 0
                or data.candidate.sdpMLineIndex > 65535)
        then
            return false
        end
        return WailsSessionSecurityPrivate.isJsonNull(data.candidate.usernameFragment)
            or (type(data.candidate.usernameFragment) == 'string'
                and #data.candidate.usernameFragment <= 256)
    end
    if eventType == 'stream_started' then
        return WailsSessionSecurityPrivate.hasOnlyTableKeys(data, { streamId = true })
    end
    if eventType == 'stream_stopped' then
        return WailsSessionSecurityPrivate.hasOnlyTableKeys(
            data,
            { streamId = true, reason = true }
        ) and (data.reason == nil
            or (type(data.reason) == 'string' and #data.reason >= 1 and #data.reason <= 256))
    end
    if eventType == 'stream_error' then
        return WailsSessionSecurityPrivate.hasOnlyTableKeys(
            data,
            { streamId = true, error = true }
        ) and type(data.error) == 'string'
            and #data.error >= 1
            and #data.error <= 512
    end
    return false
end

local function relayToTargetPlayer(payloadJson, messageType, streamAction)
    local data = decodeJsonTable(payloadJson)
    if not data then
        logDev(('webrtc: bad push payload for %s'):format(messageType))
        return
    end

    local playerId, targetError = WailsSessionSecurityPrivate.resolveBoundPlayerTarget(data, 'playerId')
    if not playerId then
        logDev(('webrtc: rejected %s push: %s'):format(messageType, tostring(targetError)))
        return
    end
    if not WailsSessionSecurityPrivate.validWebrtcStreamId(data.streamId) then
        logDev(('webrtc: rejected %s push with invalid stream id'):format(messageType))
        return false
    end
    local registeredNew = false
    if streamAction == 'start' then
        local existing = WailsSessionSecurityPrivate.requireWebrtcStream(playerId, data.streamId)
        local stream, streamError =
            WailsSessionSecurityPrivate.registerWebrtcStream(playerId, data.streamId)
        if not stream then
            logDev(('webrtc: rejected %s push: %s'):format(messageType, tostring(streamError)))
            return false
        end
        registeredNew = existing == nil
    elseif streamAction == 'stop' then
        -- An authorized stop must remain valid for an active issued stream even after the
        -- signaling lease elapsed. Normal active streams have no signaling traffic after setup;
        -- pruning them before this lookup used to discard the only binding and leave the NUI peer
        -- running forever.
        local playerState = WailsSessionSecurityPrivate.webrtcClientSessions[playerId]
        if not playerState or not playerState.streams[data.streamId] then
            logDev(('webrtc: rejected %s push for unissued stream'):format(messageType))
            return false
        end
    else
        local stream = WailsSessionSecurityPrivate.requireWebrtcStream(playerId, data.streamId)
        if not stream or stream.phase == 'closing' then
            logDev(('webrtc: rejected %s push for unissued or closing stream'):format(messageType))
            return false
        end
        if stream.phase == 'signaling' then stream.lastSeenAt = GetGameTimer() end
    end

    -- Re-encode inside the encrypted per-player control session; no static client event remains.
    if not sendSecureControl(playerId, messageType, data) then
        if registeredNew then
            WailsSessionSecurityPrivate.removeWebrtcStream(playerId, data.streamId)
        end
        logDev(('webrtc: encrypted push failed for %s to %s'):format(messageType, tostring(playerId)))
        return false
    end
    if streamAction == 'stop' then
        local playerState = WailsSessionSecurityPrivate.webrtcClientSessions[playerId]
        local stream = playerState and playerState.streams[data.streamId] or nil
        if stream then
            stream.phase = 'closing'
            stream.lastSeenAt = GetGameTimer()
        end
    end
    return true
end

AddEventHandler('wails:push:webrtc:start_stream_request', function(capability, payloadJson)
    if not guardInternalEvent(capability, 'wails:push:webrtc:start_stream_request') then return end
    local data = decodeJsonTable(payloadJson)
    if not data then
        logDev('webrtc: bad start-stream probe payload')
        return
    end

    -- `probeId` only exists on the private heartbeat-recovery path. Bind the Panel-created
    -- stream id before it reaches the NUI, so a later connected status must match both values.
    -- Ordinary staff-initiated multistream traffic has no probeId and keeps its old behavior.
    if data.probeId ~= nil then
        local playerId = WailsSessionSecurityPrivate.resolveBoundPlayerTarget(data, 'playerId')
        local probe = playerId and heartbeatWebrtcProbes[playerId] or nil
        if type(data.probeId) ~= 'string' or type(data.streamId) ~= 'string'
            or not probe or probe.probeId ~= data.probeId
            or probe.playerLicense ~= data.playerLicense
            or probe.connectionEpoch ~= data.connectionEpoch
            or probe.resourceBootId ~= data.resourceBootId
            or os.time() * 1000 > probe.deadlineAt
        then
            logDev('webrtc: rejected mismatched or expired heartbeat probe stream request')
            return
        end
        if relayToTargetPlayer(payloadJson, 'webrtc_start_stream', 'start') then
            probe.streamId = data.streamId
        end
        return
    end
    relayToTargetPlayer(payloadJson, 'webrtc_start_stream', 'start')
end)

AddEventHandler('wails:push:webrtc:offer', function(capability, payloadJson)
    if not guardInternalEvent(capability, 'wails:push:webrtc:offer') then return end
    relayToTargetPlayer(payloadJson, 'webrtc_offer')
end)

AddEventHandler('wails:push:webrtc:ice_candidate_remote', function(capability, payloadJson)
    if not guardInternalEvent(capability, 'wails:push:webrtc:ice_candidate_remote') then return end
    relayToTargetPlayer(payloadJson, 'webrtc_ice_candidate')
end)

AddEventHandler('wails:push:webrtc:stop_stream', function(capability, payloadJson)
    if not guardInternalEvent(capability, 'wails:push:webrtc:stop_stream') then return end
    relayToTargetPlayer(payloadJson, 'webrtc_stop_stream', 'stop')
end)

local function handleSecureWebrtcClientEvent(src, body)
    if not allowRequest(src, 'webrtc') then
        WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nWebRTC signaling rate exceeded.\nPlease reconnect.'
        )
        return
    end
    if not WailsSessionSecurityPrivate.hasOnlyTableKeys(
        body,
        { eventType = true, data = true }
    ) or type(body.eventType) ~= 'string'
        or #body.eventType > 64
        or type(body.data) ~= 'table'
    then
        logDev('webrtc: invalid decrypted client payload')
        return
    end
    local eventType = body.eventType
    local data = body.data
    local stream, playerState =
        WailsSessionSecurityPrivate.requireWebrtcStream(src, data.streamId)
    if not stream then
        logDev(('webrtc: bad client event payload (%s)'):format(tostring(eventType)))
        return
    end

    if eventType == 'heartbeat_probe_health' then
        if stream.phase == 'closing' then return end
        handleHeartbeatWebrtcProbeHealth(src, data)
        return
    end
    if not WailsSessionSecurityPrivate.validWebrtcClientEvent(eventType, data) then
        logDev(('webrtc: rejected invalid or unsupported client event (%s)'):format(
            tostring(eventType)
        ))
        return
    end
    if stream.phase == 'closing'
        and eventType ~= 'stream_stopped'
        and eventType ~= 'stream_error'
    then
        logDev(('webrtc: rejected non-terminal event for closing stream %s'):format(
            tostring(data.streamId)
        ))
        return
    end
    if stream.phase == 'signaling' then stream.lastSeenAt = GetGameTimer() end

    local payloadOk, payload = pcall(json.encode, {
        eventType = eventType,
        streamId = data.streamId,
        data = data,
    })
    if not payloadOk or type(payload) ~= 'string' or #payload > 128 * 1024 then
        logDev(('webrtc: failed to encode bounded client event (%s)'):format(tostring(eventType)))
        return
    end

    local queued = WailsSessionSecurityPrivate.enqueueWebrtcEvent(src, playerState, {
        eventType = eventType,
        streamId = data.streamId,
        payload = payload,
    })
    if not queued then
        -- Never silently drop a valid answer/Trickle-ICE burst. A bounded overflow aborts this
        -- server-issued stream, releases its queue entries and closes the NUI peer.
        WailsSessionSecurityPrivate.abortWebrtcStream(
            src,
            playerState,
            data.streamId,
            'bounded signaling queue overflow'
        )
        return
    end
    if eventType == 'stream_started' then
        stream.phase = 'active'
        stream.lastSeenAt = GetGameTimer()
    end
    if eventType == 'stream_stopped' or eventType == 'stream_error' then
        WailsSessionSecurityPrivate.removeWebrtcStream(src, data.streamId)
    end
end
secureMessageHandlers.webrtc_client_event = handleSecureWebrtcClientEvent

-- Panel-initiated ban of a connected player (dashboard Live-Players tab → downstream push, same
-- generic channel as remote console / WebRTC). The Panel is the trust boundary (owner/admin auth
-- on the route), so this is safe to act on directly. Target is the live player's FXServer server
-- id; it runs through the normal pipeline (Panel ban record + drop + local identifier cache so the
-- player can't rejoin). A stale id (player already left) is a harmless no-op.
AddEventHandler('wails:push:player:ban', function(capability, payloadJson)
    if not guardInternalEvent(capability, 'wails:push:player:ban') then return end
    local data = decodeJsonTable(payloadJson)
    if not data then return end

    local serverId, targetError = WailsSessionSecurityPrivate.resolveBoundPlayerTarget(data, 'serverId')
    if not serverId then
        logDev('player:ban rejected stale target: ' .. tostring(targetError))
        return
    end

    if type(data.reason) ~= 'string'
        or #data.reason < 1
        or #data.reason > 300
        or data.reason:find('[%z\r\n]')
        or data.reason:find('%S') == nil
    then
        logDev('player:ban rejected malformed reason')
        return
    end
    local reason = data.reason
    reportAndBanPlayer(serverId, 'Manuell', reason, true)
end)

-- Panel-initiated kick uses the same connection-bound target identity as a live ban but never
-- enters the ban pipeline or identifier cache. The player may reconnect immediately.
AddEventHandler('wails:push:player:kick', function(capability, payloadJson)
    if not guardInternalEvent(capability, 'wails:push:player:kick') then return end
    local data = decodeJsonTable(payloadJson)
    if not data then return end

    local serverId, targetError = WailsSessionSecurityPrivate.resolveBoundPlayerTarget(data, 'serverId')
    if not serverId then
        logDev('player:kick rejected stale target: ' .. tostring(targetError))
        return
    end

    WailsSessionSecurityPrivate.notifyGameplayBypassHolders(
        'kick',
        GetPlayerName(serverId) or ('#' .. serverId),
        'Admin Kick'
    )
    DropPlayer(serverId, '[WailsAC]\nYou were kicked by a server administrator.')
end)

-- Panel-initiated private messages use the same connection-bound target identity as live
-- moderation actions. Delivery then enters this player's encrypted server-to-client control
-- session and the client mirrors it into the existing NUI page; there is no broadcast event.
AddEventHandler('wails:push:player:message', function(capability, payloadJson)
    if not guardInternalEvent(capability, 'wails:push:player:message') then return end
    local data = decodeJsonTable(payloadJson)
    if not data then return end

    local serverId, targetError = WailsSessionSecurityPrivate.resolveBoundPlayerTarget(data, 'serverId')
    if not serverId then
        logDev('player:message rejected stale target: ' .. tostring(targetError))
        return
    end

    if type(data.message) ~= 'string'
        or #data.message < 1
        or #data.message > 300
        or data.message:find('[%c]')
        or data.message:find('%S') == nil
    then
        logDev('player:message rejected malformed message')
        return
    end

    if type(data.sender) ~= 'string'
        or #data.sender < 1
        or #data.sender > 64
        or data.sender:find('[%c]')
        or data.sender:find('%S') == nil
    then
        logDev('player:message rejected malformed sender')
        return
    end

    if not sendSecureControl(serverId, 'admin_message', {
        sender = data.sender,
        message = data.message,
    }) then
        logDev('player:message encrypted NUI delivery failed')
    end
end)
