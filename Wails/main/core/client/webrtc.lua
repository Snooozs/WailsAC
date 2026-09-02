
-- ----------------------------------------------------------------------------
-- [3/3] Client WebRTC glue — thin relay between the NUI page (web/ui.js) and the
-- server webrtc section. Never touches the WebRTC/WebGL logic itself, just moves
-- JSON both directions across the NUI boundary. Routed through Wails.Native.
-- ----------------------------------------------------------------------------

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

-- Evidence clips are created by the NUI's local ring buffer only after the server asks for a
-- capture as part of a pending ban. The NUI never receives a target player id: FXServer's event
-- `source` remains the authoritative identity on the server-side upload path.
-- Note: this can only ever confirm that TriggerServerEvent was actually called, not that FXServer
-- accepted the resulting network event - a payload big enough to overflow the reliable-event size
-- ceiling still fires this callback with success = true, since that failure happens beneath Lua's
-- visibility (see AGENTS.md's evidence-upload debugging history). What this DOES fix: the
-- callback used to report success = true unconditionally even when the `if` below was false and
-- TriggerServerEvent was never called at all (no SessionToken yet, or a malformed NUI payload) -
-- ui.js had no way to tell "sent, might have been dropped" apart from "never sent", which cost
-- real debugging time chasing the wrong half of the pipeline.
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
    -- `sendReceipt` is local browser/Lua backpressure metadata, never part of the authenticated
    -- server payload. The browser waits for ui.js to finish WebCrypto + the NUI packet callback
    -- before posting the next chunk, so a bounded queue cannot silently discard evidence.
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
        -- Zero acknowledges the locally durable begin phase. Positive values acknowledge the
        -- next chunk index, so ui.js never lets separate latent transfers overtake each other.
        -- Keep this aligned with the server/browser 4MiB / 16KiB contract: a valid capture may
        -- finish at nextChunk 256, especially for a five-second 720p/40fps high-motion clip.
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

-- Session toast. Cosmetic mirror of the server's bootstrap admission: 'loading' while the player
-- sits in the spawn solo bucket, 'admitted' once server.lua released them into their real routing
-- bucket. Deliberately NOT gated on gameplayProofEnabled or any capability — it drives no capture,
-- reads no state and returns no value to the server, so a client that drops or fakes it changes
-- nothing. Admission itself stays server-authoritative in server.lua's spawn isolation.
secureControlHandlers.session_gate = function(data)
    if data.phase ~= 'loading' and data.phase ~= 'admitted' then return false, 'invalid_phase' end
    return internalSendNUIMessage({ type = 'wails_session_toast', phase = data.phase })
end

-- Private Panel message. It arrives inside the same authenticated per-player control session as
-- the join toast and WebRTC commands, then crosses only the local client -> NUI boundary. This is
-- cosmetic and has no client acknowledgement that could influence server-side state.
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

-- Ban/kick overlay for trusted staff. Recipient selection happens exclusively on the FXServer via
-- the live Wails.Bypass ACE; this client only validates the authenticated control payload and
-- mirrors it into its own NUI. No acknowledgement can influence the enforcement that already ran.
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
