
-- ---------------------------------------------------------------------------
-- Offline mode (2026-07-23, user-designed): a transient connectivity loss (heartbeat failure,
-- dropped socket) no longer immediately kicks everyone via lockProtectionGate above - the
-- connection gets up to OFFLINE_MODE_GRACE_MS to come back on its own (a brief network blip, a
-- Panel deploy/restart) before the hard lockdown actually runs. protectionGateOpen deliberately
-- stays true during this window so already-connected players keep playing untouched. New admission
-- independently requires a connected ingress socket, a loaded ban snapshot and OFFLINE_STATE=false;
-- a socket reconnect alone therefore cannot admit anyone while fetch/queue reconciliation is still
-- pending. Offline mode only changes when EXISTING players are kicked.
--
-- A ban that happens during this window (for example a proven authenticated runtime mutation or a
-- user-written detection) is enforced locally right away - kicked and cached in bannedIdentifiers,
-- exactly like a normal ban - and queued here instead of being lost. Pre-session bootstrap
-- rejections never enter this durable queue. The queue is mirrored into a bounded resource
-- file before admission can reopen, so a resource/FXServer restart during the outage cannot erase
-- an accepted ban. Replay remains at-least-once: a crash after the Panel committed but before the
-- local spool rewrite can create a duplicate Panel row, but never a missing enforcement record.
--
-- Deliberately NOT wired into every lockProtectionGate trigger - see each call site. Missing
-- server.cfg permissions and server-tamper detection are security/config issues, not connectivity
-- blips, and skip straight to the hard lockdown; giving those a 2-minute grace window would be a
-- real regression, not a resilience improvement.
-- ---------------------------------------------------------------------------
local OFFLINE_STATE = {
    graceMs = 120000, -- 2 minutes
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
    -- spoolPath is the legacy v1 location. New writes alternate between two verified v2
    -- snapshots; the legacy file remains read-only so an interrupted migration cannot erase it.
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

-- The checksum covers the exact inner JSON string stored in the v2 envelope, not a decoded and
-- re-encoded table whose key order could differ. Adler-32 plus the byte length is sufficient here:
-- this is torn/corrupt-write detection, while access to the resource directory is already an
-- operator-level trust boundary.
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
        -- A separate marker may contain the only exact copy of a record whose snapshot write
        -- failed. Do not erase that recovery copy merely because the selected slot predates it.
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
    lockProtectionGate('offline ban persistence requires operator reconciliation', true)
    local markerOk, marker = pcall(json.encode, {
        version = 1,
        reason = OFFLINE_STATE.faultReason or reason,
        record = OFFLINE_STATE.faultRecord,
    })
    if not markerOk or type(marker) ~= 'string' then
        OFFLINE_STATE.spoolHealthy = false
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
        return false
    end
    -- The marker is the last-resort admission lock when even the A/B ban spool cannot be safely
    -- advanced. SaveResourceFile's return value is not a durability contract, so accept this write
    -- only after the exact byte sequence is visible through LoadResourceFile. The A/B spool already
    -- carries the same fault fields whenever it remains writable; duplicating the marker itself into
    -- another unversioned pair would add ambiguity without improving that existing last-good chain.
    local readOk, markerReadback = pcall(
        trustedLoadResourceFile,
        resourceName,
        OFFLINE_STATE.faultPath
    )
    if not readOk or markerReadback ~= marker then
        OFFLINE_STATE.spoolHealthy = false
        return false
    end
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
        OFFLINE_STATE.latchRecordLossFault(
            'offline ban spool could not be persisted',
            atRiskRecord
        )
        return false
    end

    -- SaveResourceFile has no documented atomic/durable-success contract. Never retire the other
    -- known-good slot until the exact bytes can be read back and the full envelope validates.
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
        -- LoadResourceFile returns nil for a missing marker and an empty string for a real
        -- zero-byte file. The latter is a torn/corrupt fault marker, not "no fault": selecting an
        -- older A/B snapshot after restart would reopen admission across the exact record-loss
        -- condition this marker exists to preserve.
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
            -- Keep accepting the previous text-only marker format. It cannot recover an at-risk
            -- record, but its mere presence still permanently closes admission for reconciliation.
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
            -- Two divergent states cannot both be the unique latest commit. Refuse to guess.
            OFFLINE_STATE.spoolHealthy = false
            return false
        end
    end

    if selected then
        OFFLINE_STATE.spoolActiveSlot = selected.slot
        OFFLINE_STATE.spoolGeneration = selected.generation
        OFFLINE_STATE.applyStoredSpoolState(selected.stored)
    elseif anySlotPresent then
        -- Falling back to a legacy file here could resurrect a stale state and lose bans which had
        -- only reached a now-corrupt v2 slot. Existing-but-invalid v2 data is therefore fail-closed.
        OFFLINE_STATE.spoolHealthy = false
        return false
    else
        -- One-time v1 migration. The legacy file is never overwritten or deleted; a crash during
        -- the first v2 write can safely retry the migration on the next boot.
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

    -- Pre-Ban-ID v2/v1 snapshots remain readable during a rolling upgrade. Allocate every
    -- missing immutable receipt before any reconnect worker can replay the queue, then commit the
    -- whole migrated state in one verified A/B snapshot. Re-cache after assignment because the
    -- reconciliation overlay stores Ban IDs by value, not by reference.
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

-- A queued ban blocks its identifiers locally through reconcileIdentifiers until an authoritative
-- snapshot confirms it, and a `pending` overlay has no expiry at all - that is deliberate, because
-- "we have not been able to ask the panel yet" must not let a cheater back in.
--
-- It is only correct while the upload can still succeed. These two bounds cover the cases where it
-- cannot, both of which used to leave a player locally banned forever with no way out: the panel
-- has no record to unban, and the spool survives restarts.
--
--   * A definitive rejection is not a connectivity problem. If the panel answered and the answer
--     was that this payload is invalid, retrying an identical payload forever cannot change it.
--     The panel is the authority on bans, so a record it refuses must not keep enforcing itself
--     locally where the operator can neither see nor revoke it. Unknown errors stay retryable, so
--     the fail-safe direction is to keep enforcing.
--   * The backstop covers everything else, including a permanent transport fault. Six hours is far
--     longer than any real outage - the offline grace window is two minutes - so reaching it means
--     something is broken rather than merely down, and continuing to block silently is worse than
--     surfacing it. Both paths log loudly, to the FXServer console and to the panel.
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
        -- Only the raw snapshot fetched from the Panel may confirm a local ban. `target` already
        -- contains injected overlay rows after the first merge, so consulting it again would make
        -- the overlay confirm and delete itself before the queued upload appeared in a later
        -- authoritative snapshot.
        if authoritativeSnapshot[identifier] ~= nil then
            OFFLINE_STATE.reconcileIdentifiers[identifier] = nil
        elseif overlay.pending ~= true
            and type(overlay.expiresAt) == 'number'
            and WailsSessionSecurityPrivate.timerReached(GetGameTimer(), overlay.expiresAt)
        then
            -- A ban acknowledged by ingress may be deleted by an administrator before any later
            -- snapshot ever observes it. Keep the local block for a bounded reconciliation window,
            -- then honor the authoritative absence instead of banning that identity forever.
            OFFLINE_STATE.reconcileIdentifiers[identifier] = nil
        elseif overlay.pending == true
            and type(overlay.startedAt) == 'number'
            and WailsSessionSecurityPrivate.timerElapsed(GetGameTimer(), overlay.startedAt)
                >= OFFLINE_STATE.PENDING_OVERLAY_MAX_MS
        then
            -- The backstop. A pending overlay normally has no expiry on purpose, but six hours
            -- without the panel ever accepting this ban is a broken upload, not an outage, and
            -- silently keeping the identity blocked hides it from the operator completely - the
            -- panel has no ban to show, and no unban there can lift this.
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
    -- A queued record means the authoritative ban store is not reconciled even if the WebSocket
    -- itself still reports connected. Existing players may use the bounded grace period, but no
    -- new admission is allowed until a fresh fetch and a complete queue flush both succeed.
    if not OFFLINE_STATE.active then
        OFFLINE_STATE.active = true
        OFFLINE_STATE.deadline = GetGameTimer() + OFFLINE_STATE.graceMs
        OFFLINE_STATE.deadlineEnforced = false
        OFFLINE_STATE.announced = false
    end
    if OFFLINE_STATE.faultLatched then
        lockProtectionGate('offline ban persistence requires operator reconciliation', true)
        return false, nil
    end
    -- One disconnecting client must not be able to fill the bounded queue with repeated static
    -- tamper events and evict unrelated players' bans. Dedupe by stable player identity; a later
    -- higher-priority operation upgrades the queued category instead of adding another row.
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

        -- The first extra record has its own durable overflow slot. A second distinct record means
        -- the bounded automatic queue can no longer promise lossless replay. Preserve that record
        -- for the operator, write a separate restart-stable fault marker and permanently refuse
        -- admission; never overwrite either already-durable record.
        OFFLINE_STATE.latchRecordLossFault(
            'second distinct record exceeded the durable offline ban queue',
            record
        )
        OFFLINE_STATE.persistSpool()
        return false, nil
    end
    if #OFFLINE_STATE.pendingBans >= OFFLINE_STATE.banQueueMax then
        -- Never evict an unpersisted ban to make room for another one. Losing either record would
        -- turn a bounded-memory safeguard into a reconnect bypass. Capacity exhaustion is a hard
        -- protection fault and keeps admission closed for operator intervention.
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

-- `evidenceCaptureId` and `operationPriority` are local recovery/coordination metadata and are
-- deliberately never sent to the strict ingress ban schema. Keeping this projection in one place
-- prevents future queue fields from accidentally becoming part of the authenticated payload.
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

-- Uploads one already-finalized local clip as a single acknowledged WebSocket request. The local
-- clip is removed only after URL/hash are part of the byte-verified A/B ban spool. A crash before
-- that point simply retries the same capture id; ingress-api makes that upload idempotent.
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
            -- The remote object and durable ban reference are already safe. A local orphan is
            -- bounded by ingress.js's quota/TTL and must not poison the ban queue.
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

-- A valid ingress ACK is not enough to retire a ban. The shortened queue must itself become the
-- next verified A/B snapshot first. A crash anywhere before that point replays the old slot and may
-- create a duplicate Panel row, but cannot lose the ban.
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
        -- A stronger same-identity record may have replaced this one while its network request was
        -- in flight. Never let the older ACK remove the replacement.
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

-- Replays every queued offline ban through the same single-ban ingress path a live ban already
-- uses - no new ingress-api endpoint needed. The durable queue keeps a record in place until its
-- individual ingress acknowledgement has arrived and the shortened spool was written successfully.
-- The panel answered, and the answer was that this record is not acceptable. Retrying an identical
-- payload cannot change that, so the record stops being a queued upload and stops enforcing itself
-- locally: the panel is the authority on bans, and a ban it refuses is one the operator can
-- neither see in the dashboard nor revoke there. Keeping it would be an invisible permanent block,
-- which is exactly the failure this path was added for.
--
-- Loud on both channels on purpose. This means a ban was lost, and losing one silently is worse
-- than the block it replaces.
OFFLINE_STATE.abandonRejectedRecord = function(record, resultError)
    local label = ('%s | %s'):format(
        tostring(record.playerName),
        tostring(record.detectionType or 'Banned')
    )
    logWarn(('The panel rejected a queued ban (%s) as invalid: %s. It has been dropped and is no '
        .. 'longer enforced locally. This is a bug, not a connection problem - please report it.')
        :format(label, tostring(resultError)))
    -- Reuse the acknowledged-ban window rather than clearing immediately, so an admin who is
    -- looking at this right now still sees consistent behaviour for a few minutes.
    OFFLINE_STATE.markRecordUploaded(record)
    OFFLINE_STATE.removeDurableRecord(record)
end

local function flushOneOfflineBan(record)
    local owner = {}
    if not OFFLINE_STATE.claimRecord(record, owner) then
        -- A live ban worker still owns this record while its client capture/finalize or confirmed
        -- upload is in flight. Reconnect flushes must never abort or duplicate that work.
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
    -- Every ban is staged in this durable queue before its live worker starts evidence/remote
    -- work. Seeing a queued record therefore does NOT mean the control plane is offline. Only
    -- replay records which no live worker owns; treating the expected ownership window as a
    -- reconciliation failure used to manufacture a fake connection loss on every online ban.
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

-- Soft counterpart to lockProtectionGate for a transient connectivity loss during an already-open
-- session. If the gate is already closed (or was never opened - e.g. still starting up), there is
-- no session continuity worth preserving, so this just defers straight to the hard lockdown.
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
    if wasAnnounced then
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
    -- An authenticated-but-malformed response is not a connectivity blip. Immediately remove
    -- every player from the now-untrusted session. The fatal latch deliberately requires an
    -- operator-controlled resource restart before a fresh auth + snapshot may reopen the gate.
    lockProtectionGate(reason or 'authenticated control-plane update was malformed', true)
end

-- Fetch and queued-ban uploads can each await ingress, and a 200-record replay may therefore keep
-- the ordinary heartbeat/reconnect thread occupied far beyond the two-minute grace. Enforce the
-- deadline from an independent scheduler lease so a technically-open WebSocket or slow serial
-- flush can never extend offline play indefinitely. OFFLINE_STATE remains active until a complete
-- fetch+flush succeeds; this watchdog only performs the one-time hard lockdown.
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
    else
        logWarn('Wails cannot start until these lines exist before "ensure Wails" in server.cfg:')
        for _, line in ipairs(missing) do
            logWarn('  ' .. line)
        end
        logWarn('Restart FXServer after updating server.cfg. A resource restart alone is not sufficient.')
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
        or OFFLINE_STATE.active
        or not OFFLINE_STATE.spoolHealthy
        or #OFFLINE_STATE.pendingBans ~= 0
        or OFFLINE_STATE.queueOverflowed
        or OFFLINE_STATE.faultLatched
    then
        return false
    end
    local connectedOk, connected = pcall(function() return ingress():wailsIsConnected() end)
    return connectedOk and connected == true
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
