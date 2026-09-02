
-- ---------------------------------------------------------------------------
-- Detection reports from clients / bans
-- ---------------------------------------------------------------------------

function WailsSessionSecurityPrivate.reviveRecentVictims(attacker)
    local victims = WailsSessionSecurityPrivate.deadPlayersByAttacker[attacker]
    WailsSessionSecurityPrivate.deadPlayersByAttacker[attacker] = nil
    if type(victims) ~= 'table' then return end
    local reviveEvent = WailsSessionSecurityPrivate.legacyDetectionPolicy.ClientReviveEvent
    if type(reviveEvent) ~= 'string' or reviveEvent == '' then
        reviveEvent = 'esx_ambulancejob:revive'
    end
    if #reviveEvent > 160 or reviveEvent:find('[%z\r\n]') then return end
    local now = os.time()
    for index = 1, #victims do
        local entry = victims[index]
        if type(entry) == 'table' and type(entry.target) == 'number'
            and GetPlayerName(entry.target) ~= nil and type(entry.at) == 'number'
            and now - entry.at >= 0 and now - entry.at <= 300
        then
            TriggerClientEvent(reviveEvent, entry.target)
        end
    end
end

-- Evidence is best-effort and never delays a ban indefinitely. The client keeps the rolling video
-- locally; only this server-initiated request allows it to upload a clip for the player who is
-- about to be banned. ingress.js first finalizes the clip into its restart-stable local spool;
-- reaching the external ingress and producing the final URL is a separate reconnect-safe step.
-- One line per capture with every phase boundary, so a slow ban can be attributed instead of
-- estimated. Dev channel only: this is diagnostics, not operator information.
function WailsSessionSecurityPrivate.logEvidenceTiming(capture)
    if not DEV or type(capture) ~= 'table' or type(capture.requestedAt) ~= 'number' then return end
    local function since(from, to)
        if type(from) ~= 'number' or type(to) ~= 'number' then return 'n/a' end
        return ('%dms'):format((to - from) % 4294967296)
    end
    local doneAt = GetGameTimer()
    logDev(('evidence timing %s: request->begin=%s begin->firstChunk=%s stream=%s chunks=%d lastChunk->finalize=%s finalize=%s total=%s')
        :format(
            tostring(capture.captureId),
            since(capture.requestedAt, capture.beganAt),
            since(capture.beganAt, capture.firstChunkAt),
            since(capture.firstChunkAt, capture.lastChunkAt),
            tonumber(capture.nextChunk) or 0,
            since(capture.lastChunkAt, capture.finalizeAt),
            since(capture.finalizeAt, doneAt),
            since(capture.requestedAt, doneAt)
        ))
end

local function requestBanEvidence(src, banRecord, captureId)
    if GetPlayerName(src) == nil or not gameplayProofEnabled then return nil end
    -- A stronger operation can supersede an evidence-waiting ban for the same source. Never
    -- overwrite the first capture's promise/window: its late timeout/finalize continuation would
    -- otherwise clear or resolve the replacement capture.
    if pendingEvidenceCaptures[src] ~= nil then
        logDev('skipping overlapping evidence capture for ' .. tostring(src))
        return nil
    end
    local concurrentCaptures = 0
    for _ in pairs(pendingEvidenceCaptures) do
        concurrentCaptures = concurrentCaptures + 1
    end
    if concurrentCaptures >= WailsSessionSecurityPrivate.maxConcurrentEvidenceCaptures then
        logDev('skipping evidence capture: global capture limit reached')
        return nil
    end

    if type(banRecord) ~= 'table'
        or type(captureId) ~= 'string'
        or captureId:match('^%d+%-%d+%-%d+$') == nil
    then
        return nil
    end
    local capture = {
        captureId = captureId,
        promise = promise.new(),
        -- Phase clocks. The ban pipeline blocks on this capture, so its phases ARE the player's
        -- kick latency; without them the only way to explain a slow ban is guesswork.
        requestedAt = GetGameTimer(),
        beganAt = nil,
        firstChunkAt = nil,
        lastChunkAt = nil,
        finalizeAt = nil,
        playerName = banRecord.playerName,
        playerLicense = banRecord.playerLicense,
        detectionType = banRecord.detectionType,
        reason = banRecord.reason,
        phase = 'awaiting_begin',
        nextChunk = 0,
        base64Bytes = 0,
    }
    pendingEvidenceCaptures[src] = capture
    local windowOk, windowOpened = pcall(function()
        return ingress():wailsTransportSetEvidenceWindow(src, capture.captureId, true)
    end)
    if not windowOk or windowOpened ~= true then
        pendingEvidenceCaptures[src] = nil
        logDev('failed to open evidence transport window for ' .. tostring(src))
        return nil
    end
    if not sendSecureControl(src, 'evidence_capture', { captureId = capture.captureId }) then
        pendingEvidenceCaptures[src] = nil
        pcall(function()
            ingress():wailsTransportSetEvidenceWindow(src, capture.captureId, false)
        end)
        logDev('failed to send encrypted evidence capture request to ' .. tostring(src))
        return nil
    end

    -- Must stay comfortably longer than the finalize phase's own 15000ms ingress timeout (see
    -- handleSecureEvidenceUpload's 'finalize' branch) plus room for begin+all chunks to land first —
    -- otherwise this fires before a legitimately-slow-but-successful capture finishes, and
    -- `pendingEvidenceCaptures[src]` gets cleared out from under EVERY later phase of that
    -- capture (begin/chunk/finalize all key off this same entry), silently black-holing the
    -- rest of the upload. Reviewed 2026-07-17: 12000ms was shorter than the 15000ms finalize
    -- timeout it was supposed to bound.
    -- Worst-case allowed capture: 5s recording + 256 serial 16KiB latent chunks with a durable ACK
    -- after each transfer + a 15s finalize await. Keep enough scheduler/network margin so one that
    -- satisfies every individual limit is not discarded by this outer deadline.
    SetTimeout(75000, function()
        local stillPending = pendingEvidenceCaptures[src] == capture
        pcall(function()
            ingress():wailsTransportSetEvidenceWindow(src, capture.captureId, false)
        end)
        if not stillPending then return end
        pendingEvidenceCaptures[src] = nil
        capture.promise:resolve(nil)
    end)

    local awaited = Citizen.Await(capture.promise)
    WailsSessionSecurityPrivate.logEvidenceTiming(capture)
    return awaited
end

--- Shared by every path that ends in a ban: resolves the player's identifiers, reports the ban
--- to ingress-api, and drops them on success. `src` is always the real triggering player's
--- server ID (FXServer sets this from the actual network connection — a client cannot spoof it
--- to point at someone else), so this is safe to call without any additional verification.
--- placePlayerInSoloSession/restorePlayerFromSoloSession/BAN_SOLO_BUCKET_BASE live earlier in this
--- file (shared with the pre-spawn isolation guard - see their declaration for why).
local function reportAndBanPlayer(src, detectionType, reason, dropIfOffline, onDurable)
    src = tonumber(src)
    if not src or GetPlayerName(src) == nil then return end
    reason = sanitizeReason(reason) -- single choke point: every ban path is length/UTF-8 clamped here
    local playerName = GetPlayerName(src) or ('#' .. src)
    local notificationReason = detectionType == 'Manuell' and reason or tostring(detectionType)
    local notificationSent = false
    local configuredBanMessage = type(Wails.RuntimeSettings.BanMessage) == 'string'
        and Wails.RuntimeSettings.BanMessage or 'You have been banned from this server.'
    local function dropForDetection(currentDetectionType, action, dropMessage)
        if not notificationSent then
            notificationSent = true
            WailsSessionSecurityPrivate.notifyGameplayBypassHolders(action, playerName, notificationReason)
        end
        DropPlayer(src, dropMessage or (configuredBanMessage .. '\nReason: ' .. tostring(currentDetectionType)))
    end

    -- Match WaveShield's enforcement contract: only an authenticated exact-true value persists a
    -- ban. Disabled or unavailable policy switches detections to kick-only before durable state.
    if Wails.RuntimeSettings.EnableBans ~= true then
        logPlayerWarn(src, ('kick-only detection: type=%s reason=%s'):format(
            tostring(detectionType),
            WailsSessionSecurityPrivate.boundedPublicDiagnostic(reason, 160)
        ))
        if type(onDurable) == 'function' then
            local callbackOk, callbackError = pcall(onDurable, { kickOnly = true })
            if not callbackOk then logDev('kick-only detection callback failed: ' .. tostring(callbackError)) end
        end
        dropForDetection(detectionType, 'kick')
        return
    end

    -- Dedupe normal repeats, but never let a slow evidence-enabled gameplay ban swallow a later,
    -- stronger infrastructure-tamper signal. The stronger operation supersedes the old one and
    -- drops immediately; every async continuation below is bound to this connection epoch.
    local existingOperation = banInProgress[src]
    local operationPriority = detectionType == 'AntiCheatTamper' and 3
        or (dropIfOffline == true and 2 or 1)
    if existingOperation then
        if operationPriority > (existingOperation.priority or 1) then
            existingOperation.superseded = true
        else
            -- Repeated encrypted/heartbeat delivery may carry a different report ID for the same
            -- already-staged ban. It is safe to ACK only after that existing operation crossed the
            -- durable boundary.
            if existingOperation.durable == true and type(onDurable) == 'function' then
                local callbackOk, callbackError = pcall(
                    onDurable,
                    existingOperation.durableRecord
                )
                if not callbackOk then
                    logDev('durable ban callback failed: ' .. tostring(callbackError))
                end
            end
            return
        end
    end
    local connectionEpoch = WailsSessionSecurityPrivate.ensureConnectionEpoch(src)
    local operation = {
        detectionType = detectionType,
        priority = operationPriority,
        connectionEpoch = connectionEpoch,
        superseded = false,
        durable = false,
        durableRecord = nil,
    }
    banInProgress[src] = operation
    local function sameConnection()
        return not operation.superseded
            and banInProgress[src] == operation
            and WailsSessionSecurityPrivate.connectionEpochs[src] == connectionEpoch
            and GetPlayerName(src) ~= nil
    end
    local function markTerminal()
        if not sameConnection() then return false end
        local state = transportWatch[src]
        if state then state.banning = true end
        return true
    end
    local identifiers = Wails.GetPlayerSecurityIdentifiers(src, true)
    local banIdentifiers = {}
    local banIdentifierValues = {}
    local includeIpInBan = Wails.RuntimeSettings.BanIpAddress == true
    for _, identifier in ipairs(identifiers) do
        if includeIpInBan or identifier.type ~= 'IP' then
            banIdentifiers[#banIdentifiers + 1] = identifier
            banIdentifierValues[#banIdentifierValues + 1] = identifier.value
        end
    end

    local playerLicense = GetPlayerIdentifierByType(src, 'license') or ('unknown:' .. src)
    local banDurationDays = math.min(36500, math.max(0, math.floor(tonumber(Wails.RuntimeSettings.BanDuration) or 0)))
    local banExpiresAtUnix = banDurationDays > 0 and (os.time() + (banDurationDays * 86400)) or nil
    local banPipelineStartedAt = GetGameTimer()
    local banIsolatedAt = nil
    local function banLatency(from, to)
        if type(from) ~= 'number' then return 'n/a' end
        return ('%dms'):format(((to or GetGameTimer()) - from) % 4294967296)
    end
    pushPlayerDevLog(src, 'warn', ('ban pipeline started: detectionType=%s'):format(tostring(detectionType)))
    -- A ban can disconnect the client before its next live_state tick. Flush this final, already
    -- attributed diagnostic immediately so the player investigation trail is not lost on drop.
    flushPlayerDevLogBuffer(playerLicense)

    -- Establish containment before any evidence or ingress await. If the routing-bucket
    -- postcondition cannot be proven, switch to immediate enforcement instead of leaving the
    -- player active while an asynchronous ban pipeline continues.
    local banIsolation = placePlayerInSoloSession(src, BAN_SOLO_BUCKET_BASE, 'ban', 300)
    banIsolatedAt = GetGameTimer()
    WailsSessionSecurityPrivate.reviveRecentVictims(src)
    local enforcedImmediately = not gameplayProofEnabled
        or detectionType == 'AntiCheatTamper'
        or not banIsolation.active

    local banRecord = {
        playerLicense = playerLicense,
        playerName = playerName,
        identifiers = identifiers,
        banIdentifiers = banIdentifiers,
        reason = reason,
        detectionType = detectionType,
        operationPriority = operationPriority,
        ruleVersion = WAILS_VERSION,
        expiresAtUnix = banExpiresAtUnix,
    }
    -- This is the acceptance boundary: persist the basis ban before an ACK can make the client
    -- discard its report, before optional evidence yields, and before any network request starts.
    local staged
    staged, banRecord = queueOfflineBan(banRecord)
    if not staged or not banRecord then
        logDev('failed to durably stage ban for ' .. tostring(src))
        for _, id in ipairs(banIdentifierValues) do
            WailsSessionSecurityPrivate.cacheBannedIdentifier(id, { category = detectionType })
        end
        if markTerminal() then
            dropForDetection(detectionType, 'kick')
        end
        return
    end
    local recordOwned = OFFLINE_STATE.claimRecord(banRecord, operation)
    local function releaseRecord()
        if recordOwned then
            OFFLINE_STATE.releaseRecord(banRecord, operation)
            recordOwned = false
        end
    end
    operation.durable = true
    operation.durableRecord = banRecord
    operation.banId = banRecord.banId
    if type(onDurable) == 'function' then
        local callbackOk, callbackError = pcall(onDurable, banRecord)
        if not callbackOk then
            logDev('durable ban callback failed: ' .. tostring(callbackError))
        end
    end

    if not recordOwned then
        -- Another live/reconnect worker already owns this exact durable record. It is safe to ACK
        -- the report and enforce locally, but starting a second evidence/ban request would create
        -- duplicate Panel rows or race the active capture.
        for _, id in ipairs(banIdentifierValues) do
            WailsSessionSecurityPrivate.cacheBannedIdentifier(
                id,
                { category = banRecord.detectionType, banId = banRecord.banId }
            )
        end
        logDev('durable ban record already in flight; skipping duplicate remote work')
        if markTerminal() then
            dropForDetection(banRecord.detectionType, 'ban')
        end
        return
    end

    -- The local cache becomes authoritative at the same durable boundary, not after the remote
    -- round-trip. Reconnects therefore remain blocked throughout evidence capture and upload.
    for _, id in ipairs(banIdentifierValues) do
        WailsSessionSecurityPrivate.cacheBannedIdentifier(
            id,
            { category = banRecord.detectionType, banId = banRecord.banId }
        )
    end
    -- Evidence is an update to an already-safe basis record. The capture id is committed first,
    -- then the clip is fsynced into ingress.js's local resource spool. This path intentionally runs
    -- even while the external ingress socket is offline; only the later remote replay needs it.
    if not enforcedImmediately
        and gameplayProofEnabled
        and banRecord.detectionType ~= 'AntiCheatTamper'
        and banRecord.evidenceUrl == nil
        and banRecord.evidenceCaptureId == nil
    then
        -- One bounded retry covers a transient latent-event replay/rate fault without allowing a
        -- player to postpone enforcement indefinitely. Every attempt gets its own CSPRNG capture
        -- id and durable spool reference; a partial first clip is deleted before the next window.
        for attempt = 1, WailsSessionSecurityPrivate.maxEvidenceCaptureAttempts do
            local captureTimer = GetGameTimer() % 4294967296
            local captureIdOk, captureId = pcall(function()
                return ingress():wailsCreateEvidenceCaptureId(src, captureTimer)
            end)
            if not captureIdOk
                or type(captureId) ~= 'string'
                or #captureId > 96
                or captureId:match('^%d+%-%d+%-%d+$') == nil
            then
                captureId = nil
                logDev('failed to create a CSPRNG evidence capture id for ' .. tostring(src))
            end
            -- Evidence is optional. The already-durable basis ban proceeds without opening a
            -- client upload window if the local secure-id primitive is unavailable.
            if captureId == nil then break end

            banRecord.evidenceCaptureId = captureId
            if not OFFLINE_STATE.persistSpool(banRecord) then
                banRecord.evidenceCaptureId = nil
                logDev('failed to stage local evidence reference for ' .. tostring(src))
                if markTerminal() then
                    dropForDetection(banRecord.detectionType, 'ban')
                end
                releaseRecord()
                return
            end

            local evidence = requestBanEvidence(src, banRecord, captureId)
            if operation.superseded then
                pcall(function()
                    ingress():wailsEvidenceAbort(captureId)
                    ingress():wailsEvidenceDeleteCached(captureId)
                end)
                releaseRecord()
                return
            end
            if evidence
                and evidence.cached == true
                and evidence.captureId == captureId
            then
                break
            end

            local retryable = type(evidence) == 'table' and evidence.retryable == true
            if not OFFLINE_STATE.clearEvidenceReference(
                banRecord,
                captureId,
                'client capture did not reach the local durable boundary'
            ) then
                if markTerminal() then
                    dropForDetection(banRecord.detectionType, 'ban')
                end
                releaseRecord()
                return
            end
            if not retryable
                or attempt >= WailsSessionSecurityPrivate.maxEvidenceCaptureAttempts
                or not sameConnection()
            then
                break
            end
            logPlayerWarn(src, ('Retrying gameplay evidence capture for %s (attempt %d/%d).'):format(
                tostring(src),
                attempt + 1,
                WailsSessionSecurityPrivate.maxEvidenceCaptureAttempts
            ))
            Wait(250)
        end
    end

    if operation.superseded then
        releaseRecord()
        return
    end

    -- A normal gameplay ban becomes enforceable at the durable local boundary, not after the
    -- evidence server has derived its screenshot or acknowledged the Panel row. At this point the
    -- five-second recorder has stopped (or the disconnected prefix was preserved), the identifier
    -- cache already blocks reconnects, and the A/B ban spool owns every remaining remote step.
    -- Release ownership, start the ordinary replay worker and drop immediately; the worker uploads
    -- evidence and creates the Panel ban without keeping the isolated player in-game for seconds.
    if not enforcedImmediately then
        log(('^1BANNED^7 %s ^8|^7 %s ^8|^7 BAN-ID: %s'):format(
            playerName,
            banRecord.detectionType,
            banRecord.banId
        ))
        logDev(('ban latency: detect->isolated=%s detect->drop=%s'):format(
            banLatency(banPipelineStartedAt, banIsolatedAt),
            banLatency(banPipelineStartedAt)
        ))
        local shouldDrop = markTerminal()
        releaseRecord()
        CreateThread(function()
            Citizen.Wait(0)
            if ingress():wailsIsConnected() then flushOfflineBanQueue() end
        end)
        if shouldDrop then dropForDetection(banRecord.detectionType, 'ban') end
        return
    end

    if not ingress():wailsIsConnected() then
        log(('^1BANNED (offline, queued)^7 %s ^8|^7 %s ^8|^7 BAN-ID: %s'):format(
            playerName,
            banRecord.detectionType,
            banRecord.banId
        ))
        if markTerminal() then
            dropForDetection(banRecord.detectionType, 'ban')
        end
        releaseRecord()
        return
    end

    -- Immediate enforcement must not wait for evidence or a solo bucket. Start the ban request on
    -- the authenticated ingress socket first, then drop the player in the same tick. The request is
    -- awaited from a separate thread because DropPlayer can stop the current player event before a
    -- synchronous Citizen.Await() gets a chance to observe the Panel response.
    if enforcedImmediately then
        local encodeOk, payload = OFFLINE_STATE.encodeIngressBan(banRecord)
        if not encodeOk then
            logDev('failed to encode ban payload for ' .. tostring(src) .. ': ' .. tostring(payload))
            if markTerminal() then
                dropForDetection(banRecord.detectionType, 'ban')
            end
            releaseRecord()
            return
        end
        local requestId = newRequestId()
        local banPromise = promise.new()
        pendingRequests[requestId] = banPromise
        local exportOk, startError = pcall(function()
            ingress():wailsReportBan(payload, requestId)
        end)
        if exportOk then
            Citizen.SetTimeout(12000, function()
                if pendingRequests[requestId] then
                    pendingRequests[requestId] = nil
                    banPromise:resolve({ ok = false, error = 'timeout waiting for ingress.js result' })
                end
            end)
        else
            pendingRequests[requestId] = nil
            banPromise = nil
        end
        if not banPromise then
            logDev('failed to start ban report after immediate drop: ' .. tostring(startError))
            if markTerminal() then
                dropForDetection(banRecord.detectionType, 'ban')
            end
            releaseRecord()
            return
        end
        CreateThread(function()
            local result = Citizen.Await(banPromise)
            local resultData = OFFLINE_STATE.validBanAckData(result, banRecord.banId)
            if resultData then
                if not operation.superseded then
                    local removed, removeReason =
                        OFFLINE_STATE.removeDurableRecord(banRecord)
                    if removed then
                        local appealDiscordUrl = type(resultData.appealDiscordUrl) == 'string'
                            and #resultData.appealDiscordUrl <= 2048
                            and resultData.appealDiscordUrl
                            or nil
                        local cacheEntry = {
                            category = banRecord.detectionType,
                            banId = resultData.banId,
                            appealDiscordUrl = appealDiscordUrl,
                        }
                        for _, id in ipairs(banIdentifierValues) do
                            WailsSessionSecurityPrivate.cacheBannedIdentifier(id, cacheEntry)
                        end
                        log(('^1BANNED^7 %s ^8|^7 %s ^8|^7 BAN-ID: %s'):format(
                            playerName,
                            banRecord.detectionType,
                            banRecord.banId
                        ))
                        logDev(('ban latency: detect->isolated=%s detect->drop=%s'):format(
                            banLatency(banPipelineStartedAt, banIsolatedAt),
                            banLatency(banPipelineStartedAt)
                        ))
                    elseif removeReason ~= 'superseded' then
                        enterOfflineModeOrLockGate('durable ban acknowledgement could not be committed')
                    end
                end
            elseif type(result) == 'table' and result.ok == true then
                logDev('malformed ingress acknowledgement for immediate ban; keeping it queued')
                enterOfflineModeOrLockGate('malformed ban acknowledgement')
            else
                local resultError = type(result) == 'table' and result.error or 'unknown error'
                logDev('failed to report immediate ban to ingress-api: ' .. tostring(resultError))
                -- Same reasoning as flushOneOfflineBan: a definitive rejection leaves the record queued and
                -- its identifiers locally blocked forever, because no later snapshot can ever confirm a ban
                -- the panel refused to create.
                if OFFLINE_STATE.PERMANENT_UPLOAD_ERRORS[resultError] == true then
                    OFFLINE_STATE.abandonRejectedRecord(banRecord, resultError)
                end
            end
            releaseRecord()
        end)
        if markTerminal() then
            dropForDetection(
                banRecord.detectionType,
                'ban',
                ('Wails Anticheat: %s'):format(banRecord.detectionType)
            )
        end
        return
    end
end

-- Disconnect detections run after FXServer has already removed the live player handle. Capture the
-- identity while connected and stage the result through the same durable queue used by live bans;
-- never invent a client-selected target or depend on a now-nil GetPlayerName(source).
function WailsSessionSecurityPrivate.stageDisconnectedBan(snapshot, detectionType, reason)
    if type(snapshot) ~= 'table'
        or type(snapshot.playerLicense) ~= 'string' or #snapshot.playerLicense < 1
        or type(snapshot.playerName) ~= 'string' or #snapshot.playerName < 1
        or type(snapshot.identifiers) ~= 'table'
    then
        return false
    end
    local banIdentifiers = {}
    local identifierValues = {}
    for _, identifier in ipairs(snapshot.identifiers) do
        if type(identifier) == 'table' and type(identifier.value) == 'string'
            and (Wails.RuntimeSettings.BanIpAddress == true or identifier.type ~= 'IP')
        then
            banIdentifiers[#banIdentifiers + 1] = identifier
            identifierValues[#identifierValues + 1] = identifier.value
        end
    end
    if #banIdentifiers == 0 then return false end
    local banDurationDays = math.min(
        36500,
        math.max(0, math.floor(tonumber(Wails.RuntimeSettings.BanDuration) or 0))
    )
    local record = {
        playerLicense = snapshot.playerLicense,
        playerName = snapshot.playerName,
        identifiers = snapshot.identifiers,
        banIdentifiers = banIdentifiers,
        reason = sanitizeReason(reason),
        detectionType = detectionType,
        operationPriority = 1,
        ruleVersion = WAILS_VERSION,
        expiresAtUnix = banDurationDays > 0 and (os.time() + (banDurationDays * 86400)) or nil,
    }
    local staged, durableRecord = queueOfflineBan(record)
    if not staged or not durableRecord then return false end
    for _, identifierValue in ipairs(identifierValues) do
        WailsSessionSecurityPrivate.cacheBannedIdentifier(
            identifierValue,
            { category = detectionType, banId = durableRecord.banId }
        )
    end
    CreateThread(function()
        if ingress():wailsIsConnected() then flushOfflineBanQueue() end
    end)
    return true
end

local function disconnectForTransportProtocolFault(src, state, reason)
    if not state or state.banning then return end
    logPlayerDev(src, 'replacing malformed secure transport session: ' .. tostring(reason))
    WailsSessionSecurityPrivate.disconnectClientSession(
        src,
        '[WailsAC]\nSecure client transport failed.\nPlease reconnect.'
    )
end
