
-- ---------------------------------------------------------------------------
-- Per-player bootstrap/session marker. Normal reports are authenticated by ingress.js's
-- per-player AES-GCM session rather than echoing this token in a static network event. Keeping the
-- marker server-side gives the Lua dispatcher a cheap "init completed for this source" gate.
-- ---------------------------------------------------------------------------
-- Seed the PRNG once from a mix of clocks so per-player session tokens aren't a fixed sequence
-- across restarts. GetGameTimer() is 0 at server start (documented pitfall), so it's deliberately
-- NOT used here — os.time()/os.clock() vary per boot. This token is only bootstrap state; the
-- cryptographic transport secret itself comes from Node's CSPRNG in ingress.js.
math.randomseed(math.floor((os.clock() * 1000000) % 2147483647) + os.time())

local function generateToken()
    local chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
    local parts = {}
    for i = 1, 32 do
        local idx = math.random(1, #chars)
        parts[i] = chars:sub(idx, idx)
    end
    return table.concat(parts)
end

-- ---------------------------------------------------------------------------
-- Solo routing-bucket isolation: puts a single player into their own routing bucket (strict
-- entity lockdown, population disabled) so nothing in the world is visible to/from them, then
-- restores their original bucket later. Two unrelated callers use this with two different,
-- non-overlapping bucket ranges (see the two _BASE constants below) so isolating one purpose can
-- never collide with the other: the ban pipeline (reportAndBanPlayer, further below) isolates a
-- player about to be banned before evidence capture/the ban round-trip; the pre-spawn guard (the
-- transport watchdog, further below still) isolates a freshly-connecting player who hasn't spawned
-- into the world yet, purely so an unverified client can't be seen by/see other players before its
-- secure transport handshake has even completed.
-- ---------------------------------------------------------------------------
local BAN_SOLO_BUCKET_BASE = 2000000000 -- reserved high int32 range; active source ids keep buckets unique
local heartbeatContainment = {
    bucketBase = 2050000000, -- separate per-src range: stale/policy containment
}
local SPAWN_SOLO_BUCKET_BASE = 2100000000 -- separate range - never collides with a simultaneous ban isolation

WailsSessionSecurityPrivate.isolations = {}
function WailsSessionSecurityPrivate.selectIsolationTarget(state)
    local selected = nil
    for _, entry in pairs(state.reasons) do
        if not selected or entry.priority > selected.priority then selected = entry end
    end
    return selected and selected.bucket or state.originalBucket
end
function WailsSessionSecurityPrivate.applyIsolationTarget(src, state, targetBucket)
    local lockdownOk, populationOk = true, true
    if targetBucket ~= state.originalBucket then
        lockdownOk = pcall(SetRoutingBucketEntityLockdownMode, targetBucket, 'strict')
        populationOk = pcall(SetRoutingBucketPopulationEnabled, targetBucket, false)
    end
    local moveOk, moveError = pcall(SetPlayerRoutingBucket, src, targetBucket)
    local readbackOk, activeBucket = pcall(GetPlayerRoutingBucket, src)
    local active = lockdownOk and populationOk and moveOk and readbackOk and activeBucket == targetBucket
    if not active then
        logDev(('routing-bucket postcondition failed for %s: expected=%d actual=%s move=%s'):format(
            tostring(src),
            targetBucket,
            tostring(readbackOk and activeBucket or 'read-error'),
            tostring(moveOk and 'ok' or moveError)
        ))
    end
    return active
end

-- Reasons are recomputed by priority instead of stacked `previousBucket` values. Releasing
-- bootstrap while a ban is active therefore keeps the player in the ban bucket; async restores can
-- never unwind another subsystem's containment or mutate a newly-reused numeric source.
local function placePlayerInSoloSession(src, bucketBase, reason, priority)
    src = tonumber(src)
    if not src or GetPlayerName(src) == nil then return { active = false } end
    local epoch = WailsSessionSecurityPrivate.ensureConnectionEpoch(src)
    local state = WailsSessionSecurityPrivate.isolations[src]
    if state and state.connectionEpoch ~= epoch then
        WailsSessionSecurityPrivate.isolations[src] = nil
        state = nil
    end
    if not state then
        local readOk, currentBucket = pcall(GetPlayerRoutingBucket, src)
        if not readOk or type(currentBucket) ~= 'number' then
            logDev(('failed to establish original routing bucket for %s'):format(tostring(src)))
            return { active = false, connectionEpoch = epoch }
        end
        if (currentBucket >= BAN_SOLO_BUCKET_BASE and currentBucket <= BAN_SOLO_BUCKET_BASE + 65535)
            or (currentBucket >= heartbeatContainment.bucketBase
                and currentBucket <= heartbeatContainment.bucketBase + 65535)
            or (currentBucket >= SPAWN_SOLO_BUCKET_BASE
                and currentBucket <= SPAWN_SOLO_BUCKET_BASE + 65535)
        then
            -- Routing buckets survive a Lua-resource restart while this in-memory ownership state
            -- does not. Never adopt an orphaned Wails solo bucket as the player's "original"
            -- destination; reconnect so FXServer rebuilds the routing context cleanly.
            logDev(('refusing orphaned Wails isolation bucket for %s: %d'):format(tostring(src), currentBucket))
            return { active = false, connectionEpoch = epoch }
        end
        state = {
            connectionEpoch = epoch,
            originalBucket = currentBucket,
            reasons = {},
        }
        WailsSessionSecurityPrivate.isolations[src] = state
    end

    reason = reason or ('bucket:' .. tostring(bucketBase))
    local requestedPriority = tonumber(priority) or 0
    local requestedBucket = bucketBase + src
    local entry = state.reasons[reason]
    if entry
        and (entry.priority ~= requestedPriority or entry.bucket ~= requestedBucket)
    then
        logDev(('refusing conflicting isolation reason for %s: %s'):format(
            tostring(src),
            tostring(reason)
        ))
        return {
            active = false,
            reason = reason,
            soloBucket = requestedBucket,
            connectionEpoch = epoch,
        }
    end

    WailsSessionSecurityPrivate.nextIsolationClaimId =
        WailsSessionSecurityPrivate.nextIsolationClaimId + 1
    local claimId = WailsSessionSecurityPrivate.nextIsolationClaimId
    if not entry then
        entry = {
            reason = reason,
            priority = requestedPriority,
            bucket = requestedBucket,
            claims = {},
        }
        state.reasons[reason] = entry
    end
    entry.claims[claimId] = true
    local targetBucket = WailsSessionSecurityPrivate.selectIsolationTarget(state)
    if not WailsSessionSecurityPrivate.applyIsolationTarget(src, state, targetBucket) then
        entry.claims[claimId] = nil
        if next(entry.claims) == nil then state.reasons[reason] = nil end
        if next(state.reasons) == nil then WailsSessionSecurityPrivate.isolations[src] = nil end
        return {
            active = false,
            reason = reason,
            soloBucket = requestedBucket,
            connectionEpoch = epoch,
            claimId = claimId,
        }
    end

    return {
        active = true,
        reason = reason,
        soloBucket = entry.bucket,
        connectionEpoch = epoch,
        claimId = claimId,
    }
end

local function restorePlayerFromSoloSession(src, isolation)
    if not isolation or not isolation.active then return true end
    local state = WailsSessionSecurityPrivate.isolations[src]
    if not state
        or state.connectionEpoch ~= isolation.connectionEpoch
        or WailsSessionSecurityPrivate.connectionEpochs[src] ~= isolation.connectionEpoch
        or GetPlayerName(src) == nil
    then
        return false
    end
    local entry = state.reasons[isolation.reason]
    if not entry
        or type(entry.claims) ~= 'table'
        or entry.claims[isolation.claimId] ~= true
    then
        isolation.active = false
        return true
    end
    entry.claims[isolation.claimId] = nil
    if next(entry.claims) ~= nil then
        isolation.active = false
        return true
    end

    state.reasons[isolation.reason] = nil
    local targetBucket = WailsSessionSecurityPrivate.selectIsolationTarget(state)
    if not WailsSessionSecurityPrivate.applyIsolationTarget(src, state, targetBucket) then
        state.reasons[isolation.reason] = entry
        entry.claims[isolation.claimId] = true
        return false
    end
    isolation.active = false
    if next(state.reasons) == nil then WailsSessionSecurityPrivate.isolations[src] = nil end
    return true
end

-- Transport liveness is a server-owned anti-bypass signal, not a gameplay detection. The bootstrap
-- window below covers initial client resource startup (NUI/WebCrypto handshake); ongoing liveness
-- after that point is owned by the client heartbeat (see near sendClientInit further below), not
-- by this state machine - it only has to prove the encrypted carrier ever came up at all.
-- Generous on purpose (raised from 30s 2026-07-22 after a false kick): this window only has to
-- cover the one-shot NUI/WebCrypto handshake, not anti-hook confirmation, and it now starts at a
-- real sign of life (see TRANSPORT_SPAWN_TIMEOUT_MS below) instead of at playerJoining/connect
-- time - a bypass client that skips the handshake entirely never gets a valid session either way
-- and is still caught, just later.
local TRANSPORT_INIT_TIMEOUT_MS = 150000
-- playerJoining (and the resource-restart recovery paths: wails:requestInit, the watchdog's own
-- proactive re-init below) all fire long before a client on a content-heavy server has necessarily
-- finished streaming in - counting the bootstrap window from that moment punishes ordinary
-- asset-streaming/loading time as if it were a stalled or hooked client (confirmed false kick +
-- false ban 2026-07-22). Instead: hold a freshly-connecting, not-yet-spawned player in an isolated
-- solo routing bucket (see placePlayerInSoloSession above), wait for a real sign of life (their ped
-- moving or turning - newTransportWatchState/markSpawnedIfMoved below), and only then start the
-- real bootstrap clock. A player who never produces that sign of life within TRANSPORT_SPAWN_TIMEOUT_MS
-- is treated as spawned anyway - this only moves the starting line, the real timeout still applies
-- in full afterwards, so nothing is unbounded.
local TRANSPORT_SPAWN_TIMEOUT_MS = 30000
local TRANSPORT_SPAWN_MOVE_THRESHOLD_SQ = 0.0025 -- 0.05 units moved, squared (skips a sqrt every tick)
local TRANSPORT_SPAWN_HEADING_THRESHOLD_DEG = 1.0
local TRANSPORT_LOOP_INTERVAL_MS = 100
-- A client that is still completing the authenticated Ready witness must remain contained even
-- if another server-side component moved its routing bucket. Verify that invariant periodically;
-- do not create a second isolation claim every time, because Ready releases exactly the original
-- bootstrap claim.
WailsSessionSecurityPrivate.BOOTSTRAP_ISOLATION_REASSERT_MS = 2000
-- Rotate the bootstrap bucket after three periodic readback checks. The server owns the bucket
-- assignment and verifies the native readback; a client cannot satisfy the guard by merely
-- presenting the old, fixed bucket value.
WailsSessionSecurityPrivate.BOOTSTRAP_ISOLATION_ROTATE_EVERY_CHECKS = 3
-- A freshly-spawned player stays in their solo isolation bucket until their FIRST client heartbeat
-- arrives (released in the heartbeat event handler below), not just until the transport carrier
-- boots - the heartbeat has its own key/crypto and can legitimately still be a few seconds behind
-- transport readiness. This bound exists so that never arriving at all (broken client, or a real
-- bypass attempt that blocks only this one event) doesn't isolate someone forever: kicked, never
-- banned, once it elapses - same fail-closed-not-guilty reasoning as TRANSPORT_INIT_TIMEOUT_MS.
local HEARTBEAT_FIRST_MISS_GRACE_MS = 150000
WailsSessionSecurityPrivate.bootstrapWatchdogLastCheckAt = GetGameTimer()

WailsSessionSecurityPrivate.extendBootstrapDeadline = function(deadline, extensionMs)
    if type(deadline) ~= 'number' or deadline == 0
        or type(extensionMs) ~= 'number' or extensionMs <= 0
    then
        return deadline
    end
    return (deadline + extensionMs) % WailsSessionSecurityPrivate.timerModulus
end

-- A server scheduler stall cannot be evidence that a client missed a bootstrap deadline. Extend
-- only the still-isolated session's clocks by the time FXServer itself could not run this watchdog.
-- The player remains in a strict solo bucket and every authenticated readiness requirement stays
-- intact. A per-session budget keeps the compatibility allowance bounded even on a broken host.
WailsSessionSecurityPrivate.applyBootstrapHitchGrace = function(now, elapsed)
    if elapsed <= WailsSessionSecurityPrivate.bootstrapSchedulerHitchThresholdMs then
        return 0, 0
    end
    local delayedBy = math.max(
        0,
        elapsed - WailsSessionSecurityPrivate.bootstrapWatchdogIntervalMs
    )
    if delayedBy == 0 then return 0, 0 end

    WailsSessionSecurityPrivate.openHeartbeatSchedulerGrace(now)
    local affected = 0
    local extended = 0
    for src, state in pairs(transportWatch) do
        local liveness = crossChannelLiveness[src]
        if type(state) == 'table' and not state.banning
            and (not liveness or not liveness.clientReadyConfirmed)
        then
            local used = tonumber(state.bootstrapHitchGraceUsedMs) or 0
            local remaining = math.max(
                0,
                WailsSessionSecurityPrivate.bootstrapHitchGraceBudgetMs - used
            )
            local extension = math.min(delayedBy, remaining)
            if extension > 0 then
                state.bootstrapHitchGraceUsedMs = used + extension
                if not state.spawned then
                    state.spawnDeadline = WailsSessionSecurityPrivate.extendBootstrapDeadline(
                        state.spawnDeadline,
                        extension
                    )
                end
                if not state.ready then
                    state.initDeadline = WailsSessionSecurityPrivate.extendBootstrapDeadline(
                        state.initDeadline,
                        extension
                    )
                end
                state.heartbeatDeadline = WailsSessionSecurityPrivate.extendBootstrapDeadline(
                    state.heartbeatDeadline,
                    extension
                )
                state.bootstrapIsolationReassertAt =
                    (now + WailsSessionSecurityPrivate.BOOTSTRAP_ISOLATION_REASSERT_MS)
                        % WailsSessionSecurityPrivate.timerModulus
                if liveness and not liveness.clientReadyConfirmed then
                    liveness.installedEventCompatibilityUntil =
                        WailsSessionSecurityPrivate.extendBootstrapDeadline(
                            liveness.installedEventCompatibilityUntil,
                            extension
                        )
                end
                affected = affected + 1
                extended = math.max(extended, extension)
                WailsSessionSecurityPrivate.logBootstrapStage(
                    src,
                    state,
                    'server_hitch_grace',
                    ('extension_ms=%d budget_used_ms=%d'):format(
                        extension,
                        state.bootstrapHitchGraceUsedMs
                    )
                )
            end
        end
    end
    return affected, extended
end

-- This fast watchdog is also sampled by authenticated transport/heartbeat handlers. If a queued
-- client frame runs before the watchdog thread after a hitch, that handler still observes the old
-- timestamp and opens grace before evaluating cross-channel state.
WailsSessionSecurityPrivate.noteBootstrapWatchdogTick = function(now)
    local elapsed = WailsSessionSecurityPrivate.timerElapsed(
        now,
        WailsSessionSecurityPrivate.bootstrapWatchdogLastCheckAt
    )
    WailsSessionSecurityPrivate.bootstrapWatchdogLastCheckAt = now
    if elapsed > WailsSessionSecurityPrivate.bootstrapSchedulerHitchThresholdMs then
        local affected, extended = WailsSessionSecurityPrivate.applyBootstrapHitchGrace(now, elapsed)
        logDev(('bootstrap watchdog scheduler hitch: elapsed_ms=%d affected=%d extension_ms=%d'):format(
            elapsed,
            affected,
            extended
        ))
        return true, elapsed, affected, extended
    end
    return WailsSessionSecurityPrivate.isHeartbeatSchedulerGraceActive(now), elapsed, 0, 0
end

local function sendSecureControl(src, messageType, payload, lane)
    local state = transportWatch[src]
    if not state or not state.ready or state.banning or type(messageType) ~= 'string' or type(payload) ~= 'table' then
        return false
    end

    local payloadOk, payloadJson = pcall(json.encode, payload)
    if not payloadOk then return false end
    local laneIndex = tonumber(lane) or math.random(1, 3)
    if laneIndex < 1 or laneIndex > 3 or laneIndex % 1 ~= 0 then return false end

    local callOk, sent = pcall(function()
        return ingress():wailsTransportSendControl(src, messageType, payloadJson, laneIndex)
    end)
    return callOk and sent == true
end

-- Moderation notifications are server-selected and delivered through each recipient's encrypted
-- control session. Dashboard roles are deliberately irrelevant: only the live FXServer ACE used
-- for the gameplay bypass grants access to player names and enforcement reasons in this overlay.
function WailsSessionSecurityPrivate.notifyGameplayBypassHolders(action, playerName, reason)
    if action ~= 'ban' and action ~= 'kick' then return end
    local function normalize(value, fallback)
        if type(value) ~= 'string' then return fallback end
        value = value:gsub('[%c]', ' '):gsub('%s+', ' '):match('^%s*(.-)%s*$') or ''
        if value == '' then return fallback end
        value = clampReasonBytes(value)
        if type(utf8) ~= 'table' or type(utf8.len) ~= 'function' then return fallback end
        local validUtf8, length = pcall(utf8.len, value)
        if not validUtf8 or length == nil then return fallback end
        return value
    end
    local payload = {
        action = action,
        player = normalize(playerName, 'Unknown Player'),
        reason = normalize(reason, 'Detection'),
        occurredAt = os.time(),
    }
    for _, playerId in ipairs(GetPlayers()) do
        local recipient = tonumber(playerId)
        if recipient and WailsSessionSecurityPrivate.hasGameplayBypass(recipient) then
            sendSecureControl(recipient, 'ban_notify', payload)
        end
    end
end

--- Creates the per-player watchdog state. `src` is used to check whether this player's ped
--- already exists: if it does, this is a resource-restart/reconnect-recovery call for someone who
--- was already playing before our bookkeeping got wiped (playerJoining doesn't fire again for an
--- already-connected player - see sendClientInit/the watchdog loop below). Both existing and fresh
--- players are isolated until the full authenticated Ready witness; a player with no ped yet stays
--- on the generous spawn-timeout fallback bound until
--- markSpawnedIfMoved (below) confirms a real sign of life.
local function newTransportWatchState(src)
    local connectionEpoch = WailsSessionSecurityPrivate.ensureConnectionEpoch(src)
    local now = GetGameTimer()
    local state = {
        connectionEpoch = connectionEpoch,
        transportSessionId = nil,
        transportSessionEpoch = nil,
        ready = false,
        banning = false,
        spawned = false,
        spawnDeadline = now + TRANSPORT_SPAWN_TIMEOUT_MS,
        spawnBaselinePos = nil,
        spawnBaselineHeading = nil,
        spawnIsolation = nil,
        bootstrapStartedAt = now,
        bootstrapHitchGraceUsedMs = 0,
        bootstrapStageLogs = {},
        -- The initial placement above already includes a server-side readback. Start periodic
        -- verification two seconds later, so the third scheduled verification rotates at 6s.
        bootstrapIsolationReassertAt = now + WailsSessionSecurityPrivate.BOOTSTRAP_ISOLATION_REASSERT_MS,
        bootstrapIsolationChecks = 0,
        -- An already-verified player is moved here as soon as an established heartbeat first
        -- crosses its stale threshold. This contains the connection while the second confirmation
        -- pass distinguishes a real sustained loss from one ordinary hitch; it is not a ban signal.
        heartbeatIsolation = nil,
    }

    local existingPed = src and GetPlayerPed(src)
    if existingPed and existingPed ~= 0 then
        state.spawned = true
        state.initDeadline = now + TRANSPORT_INIT_TIMEOUT_MS
        state.heartbeatDeadline = now + HEARTBEAT_FIRST_MISS_GRACE_MS
        -- A resource restart must not create an unprotected window for players whose ped already
        -- exists. Preserve their current bucket and contain them until the full ready witness
        -- (heartbeat + live_state + protection pulses) is confirmed.
        state.spawnIsolation = placePlayerInSoloSession(src, SPAWN_SOLO_BUCKET_BASE, 'bootstrap', 100)
    else
        state.spawnIsolation = placePlayerInSoloSession(src, SPAWN_SOLO_BUCKET_BASE, 'bootstrap', 100)
        -- Not spawned yet: only a fallback bound so nothing is ever unbounded even if
        -- markSpawnedIfMoved never runs for some reason - it re-anchors this to the real, shorter
        -- window the moment it confirms (or times out waiting for) a sign of life.
        state.initDeadline = now + TRANSPORT_SPAWN_TIMEOUT_MS + TRANSPORT_INIT_TIMEOUT_MS
        state.heartbeatDeadline = now + TRANSPORT_SPAWN_TIMEOUT_MS + HEARTBEAT_FIRST_MISS_GRACE_MS
    end
    if not state.spawnIsolation or not state.spawnIsolation.active then
        state.isolationFailed = true
        state.banning = true
        DropPlayer(src, '[WailsAC]\nClient protection isolation failed.\nPlease reconnect.')
    else
        WailsSessionSecurityPrivate.logBootstrapStage(
            src,
            state,
            'isolated',
            ('bucket=%d spawned=%s'):format(
                tonumber(state.spawnIsolation.soloBucket) or -1,
                tostring(state.spawned)
            )
        )
        if state.spawned then
            WailsSessionSecurityPrivate.logBootstrapStage(
                src,
                state,
                'spawn_observed',
                'source=existing-ped'
            )
        end
    end

    return state
end

-- This runs synchronously while the resource chunk is still loading, before the boot/auth thread
-- can reach its first network await. On `restart Wails`, playerJoining does not fire for existing
-- players; pre-seeding their watch state here closes the otherwise ~24s normal-bucket window while
-- connect()/ban-list initialization is in flight.
for _, playerId in ipairs(GetPlayers()) do
    local src = tonumber(playerId)
    if src and GetPlayerName(src) ~= nil and not transportWatch[src] then
        transportWatch[src] = newTransportWatchState(src)
    end
end

heartbeatContainment.isolate = function(src)
    local state = transportWatch[src]
    if not state or state.banning or GetPlayerName(src) == nil then return false end
    if state.heartbeatIsolation then return state.heartbeatIsolation.active == true end
    state.heartbeatIsolation = placePlayerInSoloSession(src, heartbeatContainment.bucketBase, 'heartbeat', 200)
    if not state.heartbeatIsolation.active then
        state.isolationFailed = true
        return false
    end
    return true
end

heartbeatContainment.restore = function(src)
    local state = transportWatch[src]
    if not state or not state.heartbeatIsolation then return true end
    if not restorePlayerFromSoloSession(src, state.heartbeatIsolation) then return false end
    state.heartbeatIsolation = nil
    return true
end

local function headingDelta(a, b)
    local diff = math.abs(a - b) % 360.0
    if diff > 180.0 then diff = 360.0 - diff end
    return diff
end

--- Called every watchdog tick for a not-yet-spawned player. Flips state.spawned to true either
--- when their ped has visibly moved or turned since the first tick we could read it (a real sign
--- the client is alive and interactive, not just mid-loading-screen), or unconditionally once
--- TRANSPORT_SPAWN_TIMEOUT_MS has elapsed (never wait forever - an AFK-at-spawn player must still
--- eventually be watched). Either way, this is the point where the real handshake/heartbeat clocks
--- start and the player leaves the pre-spawn solo bucket.
local function markSpawnedIfMoved(src, state, now)
    if state.spawned then return end
    local spawnReason = nil

    if not WailsSessionSecurityPrivate.timerReached(now, state.spawnDeadline) then
        local ped = GetPlayerPed(src)
        if ped and ped ~= 0 then
            local coordsOk, coords = pcall(GetEntityCoords, ped)
            local headingOk, heading = pcall(GetEntityHeading, ped)
            if coordsOk and coords and headingOk then
                if not state.spawnBaselinePos then
                    state.spawnBaselinePos = coords
                    state.spawnBaselineHeading = heading
                else
                    local dx = coords.x - state.spawnBaselinePos.x
                    local dy = coords.y - state.spawnBaselinePos.y
                    local dz = coords.z - state.spawnBaselinePos.z
                    local movedSq = dx * dx + dy * dy + dz * dz
                    local turned = headingDelta(heading, state.spawnBaselineHeading) >= TRANSPORT_SPAWN_HEADING_THRESHOLD_DEG
                    if movedSq >= TRANSPORT_SPAWN_MOVE_THRESHOLD_SQ or turned then
                        state.spawned = true
                        spawnReason = 'movement'
                    end
                end
            end
        end
    else
        state.spawned = true -- hard fallback: never wait for a sign of life forever
        spawnReason = 'deadline'
    end

    if not state.spawned then return end

    state.initDeadline = now + TRANSPORT_INIT_TIMEOUT_MS
    state.heartbeatDeadline = now + HEARTBEAT_FIRST_MISS_GRACE_MS
    state.spawnBaselinePos = nil
    state.spawnBaselineHeading = nil
    WailsSessionSecurityPrivate.logBootstrapStage(
        src,
        state,
        'spawn_observed',
        'source=' .. tostring(spawnReason or 'existing-ped')
    )

    -- Isolation is deliberately NOT released here. Ped movement only proves the transport/game-loop
    -- side is alive - it says nothing about whether this player's Lua heartbeat thread has actually
    -- managed to reach the server yet (separate key, separate crypto, can legitimately lag a few
    -- seconds behind). Release happens in the heartbeat event handler on the first accepted
    -- heartbeat, or via the heartbeatDeadline kick below if one never arrives - both own
    -- state.spawnIsolation from here on, this function no longer touches it after this point.
end

-- The bootstrap claim is created once in newTransportWatchState/sendClientInit. Reasserting with
-- placePlayerInSoloSession() would allocate another claim on every interval and leave the player
-- stranded after the single Ready release. Instead, verify the chosen bucket and repair only a
-- genuine escape while the server still lacks the MAC-confirmed Ready witness.
WailsSessionSecurityPrivate.reassertBootstrapIsolation = function(src, state, now)
    local liveness = crossChannelLiveness[src]
    if state.banning or (liveness and liveness.clientReadyConfirmed) then return true end
    if type(state.bootstrapIsolationReassertAt) == 'number'
        and not WailsSessionSecurityPrivate.timerReached(now, state.bootstrapIsolationReassertAt)
    then
        return true
    end
    state.bootstrapIsolationReassertAt = now + WailsSessionSecurityPrivate.BOOTSTRAP_ISOLATION_REASSERT_MS

    local isolation = state.spawnIsolation
    if not isolation or not isolation.active then
        state.spawnIsolation = placePlayerInSoloSession(src, SPAWN_SOLO_BUCKET_BASE, 'bootstrap', 100)
        return state.spawnIsolation.active == true
    end

    local isolationState = WailsSessionSecurityPrivate.isolations[src]
    local entry = isolationState
        and type(isolationState.reasons) == 'table'
        and isolationState.reasons[isolation.reason]
    if not isolationState
        or isolationState.connectionEpoch ~= isolation.connectionEpoch
        or not entry
        or type(entry.claims) ~= 'table'
        or entry.claims[isolation.claimId] ~= true
    then
        return false
    end

    -- Every third periodic readback moves the still-unverified player into a fresh exclusive
    -- bootstrap bucket. Keep the existing claim: replacing it would leave earlier claims behind
    -- and prevent the one Ready release from restoring the player.
    state.bootstrapIsolationChecks = (tonumber(state.bootstrapIsolationChecks) or 0) + 1
    if state.bootstrapIsolationChecks % WailsSessionSecurityPrivate.BOOTSTRAP_ISOLATION_ROTATE_EVERY_CHECKS == 0 then
        local previousBucket = entry.bucket
        local rotatedBucket = nil
        local randomOffset = math.random(0, 65535)
        -- Occupancy is collected once per rotation instead of being rescanned for every candidate.
        -- The previous form walked every isolation state, and every reason inside each of them, for
        -- each of up to 65536 candidates - so the work was the bucket space times the number of
        -- isolated players. In the normal case the first candidate is free and that never showed;
        -- the case it does show in is a mass join, which is precisely when many players sit in this
        -- path at once, inside the 100ms watchdog loop, on a server that is already busy.
        --
        -- Deliberately built here from WailsSessionSecurityPrivate.isolations rather than kept as a
        -- maintained side index: a second structure would have to be updated at every claim,
        -- release and drop, and one missed update means two players silently sharing a bucket. This
        -- reads the same source of truth and returns the same answer, just once instead of 65536
        -- times.
        local occupiedBuckets = {}
        for otherSrc, otherState in pairs(WailsSessionSecurityPrivate.isolations) do
            if otherSrc ~= src and type(otherState) == 'table' and type(otherState.reasons) == 'table' then
                for _, otherEntry in pairs(otherState.reasons) do
                    if type(otherEntry) == 'table' and otherEntry.bucket ~= nil then
                        occupiedBuckets[otherEntry.bucket] = true
                    end
                end
            end
        end
        for offset = 0, 65535 do
            local candidate = SPAWN_SOLO_BUCKET_BASE + ((randomOffset + offset) % 65536)
            if candidate ~= previousBucket and not occupiedBuckets[candidate] then
                rotatedBucket = candidate
                break
            end
        end
        -- Unchanged fail-closed path: no free bucket means no rotation, and the caller treats that
        -- as a failed reassertion rather than letting two players share one.
        if not rotatedBucket then return false end

        entry.bucket = rotatedBucket
        isolation.soloBucket = rotatedBucket
        local rotationTarget = WailsSessionSecurityPrivate.selectIsolationTarget(isolationState)
        if WailsSessionSecurityPrivate.applyIsolationTarget(src, isolationState, rotationTarget) then
            return true
        end

        entry.bucket = previousBucket
        isolation.soloBucket = previousBucket
        return false
    end

    local targetBucket = WailsSessionSecurityPrivate.selectIsolationTarget(isolationState)
    local readOk, currentBucket = pcall(GetPlayerRoutingBucket, src)
    if readOk and currentBucket == targetBucket then return true end
    return WailsSessionSecurityPrivate.applyIsolationTarget(src, isolationState, targetBucket)
end

-- Same rewrite as the client's hexToBytes, and it matters more here: the server decodes a 320-key
-- batch PER PLAYER, at join and again on every refill, so a busy server pays this 10240-byte
-- per-byte loop once per slot. gsub with a table replacement turns each key into one C call.
--
-- Validation is equivalent, not merely similar - gsub's matches are non-overlapping and
-- left-to-right, so exactly #hex/2 two-character matches can only tile the string as the aligned
-- pairs the old loop stepped through. LPH_NO_VIRTUALIZE for the same reason as the seven poly1305
-- functions below: no secret and no decision live in this code.
local hexToBytesServer = (function()
    local hexPairToByte = {}
    local hexDigits = '0123456789abcdef0123456789ABCDEF'
    for high = 1, 32 do
        for low = 1, 32 do
            hexPairToByte[hexDigits:sub(high, high) .. hexDigits:sub(low, low)] =
                string.char(((high - 1) % 16) * 16 + ((low - 1) % 16))
        end
    end
    return LPH_NO_VIRTUALIZE(function(hex)
        if type(hex) ~= 'string' or #hex == 0 or #hex % 2 ~= 0 then return nil end
        local decoded, replaced = hex:gsub('%x%x', hexPairToByte)
        if replaced ~= #hex / 2 or #decoded ~= replaced then return nil end
        return decoded
    end)
end)()

-- ingress.js hands back a JSON array of HEX strings (session.heartbeatKeyBatch.map(k =>
-- k.toString('hex'))) - each must be decoded to its raw 32-byte key before use, same reasoning as
-- the single-key version this replaced: storing the hex text itself as "the key" was a real,
-- confirmed bug (2026-07-24) that made every heartbeat fail deterministically. Returns nil (not a
-- partial array) on any malformed entry - a batch that's half-decodable is not safely usable.
local function decodeHeartbeatKeyBatchJson(batchJson)
    if type(batchJson) ~= 'string' then return nil end
    local ok, hexArray = pcall(json.decode, batchJson)
    if not ok or type(hexArray) ~= 'table' or #hexArray == 0 then return nil end
    local keys = {}
    for i = 1, #hexArray do
        local raw = hexToBytesServer(hexArray[i])
        if not raw or #raw ~= 32 then return nil end
        keys[i] = raw
    end
    return keys
end

local function decodeTransportSessionIdentity(configJson)
    if type(configJson) ~= 'string' or #configJson == 0 or #configJson > 16384 then return nil end
    local ok, config = pcall(json.decode, configJson)
    if not ok or type(config) ~= 'table' then return nil end
    if type(config.sessionId) ~= 'string'
        or #config.sessionId ~= 32
        or config.sessionId:match('^[0-9a-f]+$') == nil
        or type(config.epoch) ~= 'number'
        or config.epoch ~= math.floor(config.epoch)
        or config.epoch < 1
        or config.epoch > 4294967295
    then
        return nil
    end
    return config.sessionId, config.epoch
end

local function sendClientInit(src, rotateToken)
    if not src or GetPlayerName(src) == nil then return end
    local token = sessionTokens[src]
    if rotateToken or not token then
        local previousToken = token
        token = generateToken()
        sessionTokens[src] = token
        WailsSessionSecurityPrivate.installedServerEventIntents[src] = nil
        WailsSessionSecurityPrivate.autoClientLoaderBootstraps[src] = nil
        if previousToken then
            WailsSessionSecurityPrivate.previousTokens[src] = {
                token = previousToken,
                expiresAt = GetGameTimer() + 5000,
            }
        end
        local state = transportWatch[src]
        if not state then
            state = newTransportWatchState(src)
            transportWatch[src] = state
        elseif state.banning then
            return
        else
            local now = GetGameTimer()
            state.ready = false
            state.initDeadline = now + TRANSPORT_INIT_TIMEOUT_MS
            state.heartbeatDeadline = now + HEARTBEAT_FIRST_MISS_GRACE_MS
            state.bootstrapStartedAt = now
            state.bootstrapHitchGraceUsedMs = 0
            state.bootstrapStageLogs = {}
            if not state.spawnIsolation then
                state.spawnIsolation = placePlayerInSoloSession(src, SPAWN_SOLO_BUCKET_BASE, 'bootstrap', 100)
                if not state.spawnIsolation.active then
                    state.isolationFailed = true
                    state.banning = true
                    DropPlayer(src, '[WailsAC]\nClient protection isolation failed.\nPlease reconnect.')
                    return
                end
            end
            WailsSessionSecurityPrivate.logBootstrapStage(
                src,
                state,
                'isolated',
                ('bucket=%d spawned=%s rotated=true'):format(
                    tonumber(state.spawnIsolation.soloBucket) or -1,
                    tostring(state.spawned)
                )
            )
            if state.spawned then
                WailsSessionSecurityPrivate.logBootstrapStage(
                    src,
                    state,
                    'spawn_observed',
                    'source=existing-ped'
                )
            end
        end
        if state.banning then return end
        crossChannelLiveness[src] = nil
        heartbeatKeyBatches[src] = nil
        heartbeatCounters[src] = nil
        heartbeatLastCounterAt[src] = nil
        heartbeatLastSeenAt[src] = nil
        heartbeatMissPending[src] = nil
        receivedDetectionReportIds[src] = nil
        heartbeatLiveStateCounters[src] = nil
        secureLiveStateCounters[src] = nil
        heartbeatWebrtcProbes[src] = nil
        ingress():wailsTransportDestroySession(src)
    elseif not transportWatch[src] then
        transportWatch[src] = newTransportWatchState(src)
    end
    local transportConfigJson = ingress():wailsTransportCreateSession(src)
    if type(transportConfigJson) ~= 'string' then
        local state = transportWatch[src]
        if state then state.banning = true end
        DropPlayer(src, '[WailsAC] Secure transport initialization failed. Please reconnect shortly.')
        return
    end
    local transportSessionId, transportSessionEpoch = decodeTransportSessionIdentity(transportConfigJson)
    local transportState = transportWatch[src]
    if not transportSessionId
        or not transportState
        or transportState.connectionEpoch ~= WailsSessionSecurityPrivate.connectionEpochs[src]
    then
        ingress():wailsTransportDestroySession(src)
        if transportState then transportState.banning = true end
        DropPlayer(src, '[WailsAC] Secure transport identity is invalid. Please reconnect shortly.')
        return
    end
    transportState.transportSessionId = transportSessionId
    transportState.transportSessionEpoch = transportSessionEpoch

    local heartbeatKeyBatchJson = ingress():wailsHeartbeatKeyBatch(src)
    local decodedKeys = decodeHeartbeatKeyBatchJson(heartbeatKeyBatchJson)
    if decodedKeys then
        -- Only reset the replay counter/batch when the batch actually changed (compared by its
        -- first key). wails:init legitimately fires more than once per connection for the SAME
        -- batch: playerJoining AND the client's own wails:requestInit both fire on every normal
        -- join, not just a resource restart (see wails:requestInit's own comment further below),
        -- and wailsHeartbeatKeyBatch returns the same batch both times unless the session was
        -- actually destroyed (rotateToken branch above). Resetting on every fire raced against the
        -- already-running heartbeat thread: a heartbeat accepted between the two same-batch
        -- wails:init sends got rejected as "replay" the moment the second reset landed after it,
        -- since the client also restarts its own counter at 0. The server-driven refill below is
        -- append-only and never resets this batch mid-session.
        local existing = heartbeatKeyBatches[src]
        if existing and existing.fingerprint ~= decodedKeys[1] then
            -- A key domain may never change underneath an already-issued session token. Carrying
            -- Ready/pulse/report state across that boundary creates a mixed cryptographic session;
            -- reconnect is the only atomic reset across Lua and the Node transport runtime.
            heartbeatContainment.isolate(src)
            local state = transportWatch[src]
            if state then state.banning = true end
            ingress():wailsTransportDestroySession(src)
            DropPlayer(src, '[WailsAC]\nClient protection session changed.\nPlease reconnect.')
            return
        end
        if not existing then
            heartbeatKeyBatches[src] = {
                keys = decodedKeys,
                startCounter = 0,
                fingerprint = decodedKeys[1],
                issuedAt = GetGameTimer(),
            }
            heartbeatCounters[src] = 0
            heartbeatLastCounterAt[src] = nil
        end
        -- heartbeatLastSeenAt is deliberately NOT seeded here. It must only ever be set by a real
        -- accepted heartbeat (see the event handler below) - seeding it at connect time was exactly
        -- the bug that caused false bans on join: sendClientInit fires long before a client on a
        -- content-heavy server has necessarily finished streaming in, and the periodic miss-check
        -- had no way to tell "hasn't sent one yet" apart from "stopped sending". The player instead
        -- stays isolated (transportWatch[src].spawnIsolation/heartbeatDeadline, see
        -- newTransportWatchState/markSpawnedIfMoved above) until their first real heartbeat lands.
    else
        heartbeatKeyBatches[src] = nil
        heartbeatCounters[src] = nil
        heartbeatLastCounterAt[src] = nil
        logDev('failed to obtain client heartbeat key batch for ' .. tostring(src))
        ingress():wailsTransportDestroySession(src)
        local state = transportWatch[src]
        if state then state.banning = true end
        DropPlayer(src, '[WailsAC] Heartbeat key initialization failed. Please reconnect shortly.')
        return
    end

    TriggerClientEvent(
        'wails:init',
        src,
        token,
        detectionConfig,
        transportConfigJson,
        heartbeatKeyBatchJson,
        gameplayProofEnabled,
        WailsSessionSecurityPrivate.detectionConfigRevision,
        WailsSessionSecurityPrivate.gameplayProofRevision,
        (Wails.NativeWatch and Wails.NativeWatch.revisions and Wails.NativeWatch.revisions[src]) or 0,
        Wails.NativeWatch ~= nil
            and Wails.NativeWatch.active ~= nil
            and Wails.NativeWatch.active[src] == true,
        WailsSessionSecurityPrivate.legacyDetectionPolicy,
        -- One switch for the whole resource, not just the server half. DEV used to stop at the
        -- server boundary, so the client kept its own hardcoded debug constants that could only be
        -- changed by editing and rebuilding - and whose output went to the player's F8 console
        -- rather than anywhere the operator could see it.
        DEV
    )
    SetTimeout(0, function()
        if sessionTokens[src] == token and GetPlayerName(src) ~= nil then
            WailsSessionSecurityPrivate.pushActiveActionGrants(src)
            WailsSessionSecurityPrivate.pushResourceCatalog(src)
        end
    end)
end

function WailsSessionSecurityPrivate.scheduleResourceCatalogBroadcast()
    if WailsSessionSecurityPrivate.resourceCatalogBroadcastPending then return end
    WailsSessionSecurityPrivate.resourceCatalogBroadcastPending = true
    SetTimeout(250, function()
        WailsSessionSecurityPrivate.resourceCatalogBroadcastPending = false
        for _, player in ipairs(GetPlayers()) do
            WailsSessionSecurityPrivate.pushResourceCatalog(tonumber(player))
        end
    end)
end
function WailsSessionSecurityPrivate.noteResourceLifecycleChange()
    WailsSessionSecurityPrivate.startedResourceGeneration =
        (WailsSessionSecurityPrivate.startedResourceGeneration or 0) + 1
end
AddEventHandler('onResourceStart', WailsSessionSecurityPrivate.scheduleResourceCatalogBroadcast)
AddEventHandler('onResourceStop', WailsSessionSecurityPrivate.scheduleResourceCatalogBroadcast)
AddEventHandler('onResourceStart', WailsSessionSecurityPrivate.noteResourceLifecycleChange)
AddEventHandler('onResourceStop', WailsSessionSecurityPrivate.noteResourceLifecycleChange)

-- Builds the Adaptive Card shown via deferrals.presentCard for a rejected reconnect attempt.
-- Deliberately mirrors the same "category only" rule as the plain-text fallback below: no ban.id
-- would even be readable here since bannedIdentifiers never carries the full reason, only the
-- detectionType category, banId and appealDiscordUrl (see refreshBanList/reportAndBanPlayer). No
-- evidence screenshot: Ban.evidenceUrl is a Panel route gated behind an authenticated dashboard
-- session (see routes/evidence.ts), so an anonymous FiveM client can never load it as an image.
local function buildBanCardPayload(category, ban)
    local body = {
        {
            type = 'TextBlock',
            text = 'You are banned from this server',
            weight = 'Bolder',
            size = 'Large',
            wrap = true,
            color = 'Attention',
        },
        {
            type = 'TextBlock',
            text = 'Reason category: ' .. tostring(category),
            wrap = true,
            spacing = 'Medium',
        },
    }

    local actions = {}

    if ban and ban.banId then
        body[#body + 1] = {
            type = 'TextBlock',
            text = 'Ban ID: ' .. tostring(ban.banId),
            wrap = true,
            isSubtle = true,
            spacing = 'Small',
        }
        actions[#actions + 1] = {
            type = 'Action.ShowCard',
            title = 'Copy Ban ID',
            card = {
                type = 'AdaptiveCard',
                body = {
                    {
                        type = 'Input.Text',
                        id = 'banId',
                        value = tostring(ban.banId),
                        isReadOnly = true,
                    },
                },
            },
        }
    end

    if ban and type(ban.appealDiscordUrl) == 'string' and ban.appealDiscordUrl ~= '' then
        actions[#actions + 1] = {
            type = 'Action.OpenUrl',
            title = 'Appeal on Discord',
            url = ban.appealDiscordUrl,
        }
    end

    local card = {
        type = 'AdaptiveCard',
        ['$schema'] = 'http://adaptivecards.io/schemas/adaptive-card.json',
        version = '1.5',
        body = body,
        fallbackText = ('You are banned from this server. Reason category: %s'):format(tostring(category)),
    }

    if #actions > 0 then
        card.actions = actions
    end

    return card
end

function Wails.SyncPlayerIdentifiers(src, includeClientFingerprints)
    if not src or GetPlayerName(src) == nil or not ingress():wailsIsConnected() then return end
    local connectionEpoch = WailsSessionSecurityPrivate.ensureConnectionEpoch(src)
    local playerLicense = GetPlayerIdentifierByType(src, 'license')
    local playerName = GetPlayerName(src)
    if type(playerLicense) ~= 'string' or #playerLicense == 0 or type(playerName) ~= 'string' or #playerName == 0 then
        return
    end

    local identifiers = Wails.GetPlayerSecurityIdentifiers(src, includeClientFingerprints == true)
    local roster = {
        players = {
            {
                playerLicense = playerLicense,
                playerName = playerName,
                identifiers = identifiers,
            },
        },
    }

    CreateThread(function()
        local encoded, payload = pcall(json.encode, roster)
        if not encoded then
            logDev('player identifier sync encode failed for src=' .. tostring(src))
            return
        end
        local result = callIngress(
            function(playersJson, requestId)
                ingress():wailsSyncPlayers(playersJson, requestId)
            end,
            10000,
            payload
        )
        if not result.ok then
            logDev('player identifier sync failed for src=' .. tostring(src) .. ': ' .. tostring(result.error or 'unknown error'))
            return
        end

        local match = type(result.data) == 'table' and result.data.banMatch or nil
        if type(match) ~= 'table' or type(match.detectionType) ~= 'string' then return end

        local cacheEntry = {
            category = match.detectionType,
            banId = match.banId,
            appealDiscordUrl = match.appealDiscordUrl,
        }
        local includeIpInBan = Wails.RuntimeSettings.BanIpAddress == true
        for _, identifier in ipairs(identifiers) do
            if includeIpInBan or identifier.type ~= 'IP' then
                WailsSessionSecurityPrivate.cacheBannedIdentifier(
                    identifier.value,
                    cacheEntry
                )
            end
        end
        log(('^1BLOCKED BAN EVASION^7 %s ^8|^7 %s'):format(playerName, match.detectionType))
        if WailsSessionSecurityPrivate.connectionEpochs[src] == connectionEpoch
            and GetPlayerName(src) ~= nil
        then
            DropPlayer(src, ('Wails Anticheat: %s'):format(match.detectionType))
        end
    end)
end

-- Ban enforcement at the door: reject a connecting player whose any identifier is in the cached
-- ban set, so a banned player can't simply rejoin. Uses the FiveM deferral flow (defer → Wait(0)
-- → presentCard (best-effort rich UI) → done). The cache is primed at boot and refreshed
-- periodically. Admission stays fail-closed until that first authenticated snapshot and any
-- durable offline queue reconciliation have both completed. presentCard never replaces
-- deferrals.done: it's a rich overlay shown alongside the
-- deferral, but the connection is only actually finalized/rejected once done() runs with the
-- fallbackText, which is also what a client that can't render Adaptive Cards falls back to.
WailsSessionSecurityPrivate.validateAdmissionIdentifiers = function(identifiers)
    if type(identifiers) ~= 'table' or #identifiers < 1
        or #identifiers > WailsSessionSecurityPrivate.MAX_PLAYER_IDENTIFIERS
    then
        return false, 'missing-identifiers'
    end
    local primaryLicense = nil
    for index = 1, #identifiers do
        local identifier = identifiers[index]
        if type(identifier) ~= 'table' or type(identifier.type) ~= 'string'
            or type(identifier.value) ~= 'string' or #identifier.value < 1 or #identifier.value > 512
        then
            return false, 'malformed-identifier'
        end
        if identifier.type == 'LICENSE' then
            if primaryLicense and primaryLicense ~= identifier.value then
                return false, 'contradictory-license-identifiers'
            end
            primaryLicense = identifier.value
        end
    end
    if not primaryLicense then return false, 'missing-license-identifier' end
    return true
end

function WailsSessionSecurityPrivate.findConnectedLicenseOwner(license, connectingSource)
    if type(license) ~= 'string' or license == '' then return nil end
    local cached = WailsSessionSecurityPrivate.connectedAdmissionLicenses[license]
    if cached and cached ~= connectingSource and GetPlayerName(cached) ~= nil then return cached end
    for _, player in ipairs(GetPlayers()) do
        local playerSource = tonumber(player)
        if playerSource and playerSource ~= connectingSource
            and GetPlayerIdentifierByType(playerSource, 'license') == license
        then
            return playerSource
        end
    end
    return nil
end

function WailsSessionSecurityPrivate.connectionPolicyReject(deferrals, src, playerName, reason)
    if Wails.RuntimeSettings.LogConnectionsToConsole == true
        and Wails.RuntimeSettings.LogOnConnect == true
    then
        log(('^3%s^7 [%s] connection rejected: %s'):format(
            tostring(playerName), tostring(src), tostring(reason)
        ))
    end
    deferrals.done('[WailsAC] ' .. tostring(reason))
end

function WailsSessionSecurityPrivate.connectionUsesVpn(src, deferrals)
    local endpoint = GetPlayerEndpoint(src)
    if type(endpoint) ~= 'string' or endpoint == '' then return false end
    deferrals.update('[WailsAC] Checking connection security...')
    local result = promise.new()
    local settled = false
    PerformHttpRequest('https://blackbox.ipinfo.app/lookup/' .. endpoint, function(status, body)
        if settled then return end
        settled = true
        local verdict = type(body) == 'string' and body:match('^%s*([YN])%s*$') or nil
        result:resolve(status == 200 and verdict == 'Y')
    end, 'GET')
    SetTimeout(5000, function()
        if settled then return end
        settled = true
        result:resolve(false)
    end)
    return Citizen.Await(result) == true
end

AddEventHandler('playerConnecting', function(name, setKickReason, deferrals)
    local src = source
    deferrals.defer()
    Wait(0)

    if not WailsSessionSecurityPrivate.isProtectionReadyForAdmission(true) then
        deferrals.done('[WailsAC] This server is temporarily unavailable because its protection service cannot be verified. Please try again shortly.')
        return
    end

    local securityIdentifiers = Wails.GetPlayerSecurityIdentifiers(src)
    local identifiersValid, identifierReason =
        WailsSessionSecurityPrivate.validateAdmissionIdentifiers(securityIdentifiers)
    if not identifiersValid then
        logDev(('connection rejected for unverifiable identifiers src=%s reason=%s'):format(
            tostring(src),
            tostring(identifierReason)
        ))
        deferrals.done('[WailsAC] Your FiveM identifiers could not be verified. Please restart FiveM and reconnect.')
        return
    end

    if not WailsSessionSecurityPrivate.hasGameplayBypass(src) then
        local playerLicense = GetPlayerIdentifierByType(src, 'license')
        if Wails.RuntimeSettings.AntiConnectionDupe == true
            and WailsSessionSecurityPrivate.findConnectedLicenseOwner(playerLicense, src)
        then
            WailsSessionSecurityPrivate.connectionPolicyReject(deferrals, src, name, 'Another connection is already using this FiveM account.')
            return
        end
        if Wails.RuntimeSettings.AntiVPN == true
            and WailsSessionSecurityPrivate.connectionUsesVpn(src, deferrals)
        then
            WailsSessionSecurityPrivate.connectionPolicyReject(deferrals, src, name, 'VPN or proxy connections are not allowed on this server.')
            return
        end
        if Wails.RuntimeSettings.RequireDiscord == true
            and not GetPlayerIdentifierByType(src, 'discord')
        then
            WailsSessionSecurityPrivate.connectionPolicyReject(deferrals, src, name, 'Discord must be linked to your FiveM account.')
            return
        end
        local loweredName = type(name) == 'string' and name:lower() or ''
        if Wails.RuntimeSettings.AntiXSSInjections == true and loweredName:find('<', 1, true)
            and (loweredName:find('script', 1, true) or loweredName:find('http', 1, true)
                or loweredName:find('src', 1, true) or loweredName:find('img', 1, true))
        then
            WailsSessionSecurityPrivate.connectionPolicyReject(deferrals, src, name, 'Potential security exploit detected in username.')
            return
        end
        if Wails.RuntimeSettings.RequireAlphanumericName == true
            and (not loweredName:match('^[%w .,?!+%-%*:/~#_<>|%^%[%]%(%)%{%}]+$')
                or loweredName:find('http', 1, true))
        then
            WailsSessionSecurityPrivate.connectionPolicyReject(deferrals, src, name, 'Your username contains prohibited characters.')
            return
        end
    end

    for _, identifier in ipairs(securityIdentifiers) do
        local id = identifier.value
        -- bannedIdentifiers stores { category, banId, appealDiscordUrl }, never the full ban
        -- reason - see refreshBanList/reportAndBanPlayer. The banned player themselves is exactly
        -- who a cheat developer would read this screen as, so it deliberately never shows
        -- detection detail.
        local ban = bannedIdentifiers[id]
        if ban then
            local category = type(ban) == 'table' and ban.category or ban
            local configuredMessage = type(Wails.RuntimeSettings.BanMessage) == 'string'
                and Wails.RuntimeSettings.BanMessage or 'You have been banned from this server.'
            local fallbackText = ('[WailsAC] %s\nReason: %s'):format(configuredMessage, tostring(category))

            -- Enrich legacy bans that were created before Cfx hardware tokens/all identifier types
            -- were persisted. The roster payload is captured before deferrals.done disconnects the
            -- player; ingress attaches the complete current set to this already-active ban.
            Wails.SyncPlayerIdentifiers(src, false)

            local cardOk, card = pcall(buildBanCardPayload, category, type(ban) == 'table' and ban or nil)
            if cardOk then
                local encodeOk, cardJson = pcall(json.encode, card)
                if encodeOk then
                    deferrals.presentCard(cardJson, function() end)
                end
            end

            deferrals.done(fallbackText)
            return
        end
    end

    deferrals.done() -- no matching ban → allow the connection
end)

-- Fail-closed, not fail-silent: playerConnecting can approve a player while the gate is open, and
-- the gate can then close (lockProtectionGate) before playerJoining fires for that SAME player —
-- without this DropPlayer, that player would end up fully connected with sessionTokens[src] never
-- set, permanently unable to send a valid detection/tamper report (every report handler requires a
-- matching token) and with no automatic recovery (wails:requestInit is only client-fired once at
-- boot, never retried). Reviewed 2026-07-17.
-- rotateToken=false (changed 2026-07-24, confirmed live false ban on join): this used to
-- unconditionally rotate. GetPlayers() includes a connecting player before playerJoining fires for
-- them, so the watchdog loop's own proactive re-init below (TRANSPORT_LOOP_INTERVAL_MS=100ms,
-- "not sessionTokens[src] then sendClientInit(src, true)") can win the race and initialize the
-- player first. An unconditional rotate here then destroyed that just-created session and issued a
-- SECOND, different heartbeat key moments later - while the client's heartbeat thread, already
-- running off the FIRST key, had an in-flight heartbeat encrypted with it. That heartbeat then hit
-- the server after heartbeatKeyBatches[src] had already moved to the second batch: decrypting a
-- ciphertext with the wrong key doesn't fail, it just produces garbage that fails the
-- "^(%d+):([01])$" pattern match, which read as "replay or out-of-order counter" and banned a player who had just joined
-- normally. sendClientInit(src, false) already rotates correctly for a genuinely fresh connection
-- (sessionTokens[src] is nil, so "not token" still takes the rotate branch) - passing false only
-- makes this call idempotent when something else (the watchdog) already initialized this src first.
AddEventHandler('playerJoining', function()
    local src = source
    local connectedName = GetPlayerName(src) or ('player:' .. tostring(src))
    local playerLicense = GetPlayerIdentifierByType(src, 'license')
    if type(playerLicense) == 'string' and playerLicense ~= '' then
        WailsSessionSecurityPrivate.connectedAdmissionLicenses[playerLicense] = src
    end
    WailsSessionSecurityPrivate.connectedAdmissionNames[src] = connectedName
    -- playerConnecting exposes a temporary connection handle (commonly 65536), not the final
    -- NetID. playerJoining is the first lifecycle event whose source is the real server ID.
    if Wails.RuntimeSettings.LogConnectionsToConsole == true
        and Wails.RuntimeSettings.LogOnConnect == true
    then
        log(('^3%s^7 [%s] joined the server.'):format(tostring(connectedName), tostring(src)))
    end
    if WailsSessionSecurityPrivate.isProtectionReadyForAdmission(true) then
        sendClientInit(src, false)

        -- Persist every server-provided identifier immediately. The authenticated NUI/KVP
        -- fingerprints arrive shortly afterwards over live_state and trigger one second sync.
        Wails.SyncPlayerIdentifiers(src, false)
    else
        DropPlayer(src, '[WailsAC] Server protection is temporarily unavailable. Please reconnect shortly.')
    end
end)

-- Client resource restarts do not cause playerJoining to fire again. Allow the client
-- to request initialization for its own authoritative source so report channels recover
-- immediately without requiring a reconnect. Same fail-closed reasoning as playerJoining above:
-- an already-connected player must never be left silently tokenless just because the gate happened
-- to be closed at the moment they asked.
RegisterNetEvent('wails:requestInit')
AddEventHandler('wails:requestInit', function(bootGeneration, browserGeneration)
    local src = source
    if not allowRequest(src, 'init') then
        logPlayerDev(src, ('rate-limited repeated wails:requestInit from src=%s'):format(tostring(src)))
        local state = transportWatch[src]
        if state then state.banning = true end
        DropPlayer(src, '[WailsAC]\nClient protection initialization rate exceeded.\nPlease reconnect.')
        return
    end
    if not WailsSessionSecurityPrivate.validClientBootGeneration(bootGeneration)
        or not WailsSessionSecurityPrivate.validBrowserGeneration(browserGeneration)
    then
        local state = transportWatch[src]
        if state then state.banning = true end
        DropPlayer(src, '[WailsAC]\nClient protection generation is invalid.\nPlease reconnect.')
        return
    end
    if WailsSessionSecurityPrivate.isProtectionReadyForAdmission(true) then
        local previousBoot = WailsSessionSecurityPrivate.clientBootGenerations[src]
        local previousBrowser = WailsSessionSecurityPrivate.clientBrowserGenerations[src]
        if (previousBoot ~= nil and previousBoot ~= bootGeneration)
            or (browserGeneration ~= nil
                and previousBrowser ~= nil
                and previousBrowser ~= browserGeneration)
        then
            -- A client-controlled generation change must never authorize an in-place token/key
            -- rotation. Two such requests could previously reset report witnesses, counters and
            -- readiness, then return to the original generation before the fallback ban arrived.
            -- Resource/NUI restarts now cross the trust boundary through a clean reconnect.
            local state = transportWatch[src]
            if state then state.banning = true end
            DropPlayer(src, '[WailsAC]\nClient protection generation changed.\nPlease reconnect.')
            return
        end
        WailsSessionSecurityPrivate.clientBootGenerations[src] = bootGeneration
        if browserGeneration ~= nil then
            WailsSessionSecurityPrivate.clientBrowserGenerations[src] = browserGeneration
        end
        -- The first proven browser capability is a non-rotating bind. Duplicate requests from the
        -- same loaded Lua+NUI generations remain idempotent; later changes require reconnect.
        sendClientInit(src, false)
    else
        local state = transportWatch[src]
        if state then state.banning = true end
        DropPlayer(src, '[WailsAC] Server protection is temporarily unavailable. Please reconnect shortly.')
    end
end)

AddEventHandler('playerDropped', function()
    local src = source
    local disconnectedName = WailsSessionSecurityPrivate.connectedAdmissionNames[src]
    local disconnectedLicense = GetPlayerIdentifierByType(src, 'license')
    if type(disconnectedLicense) == 'string'
        and WailsSessionSecurityPrivate.connectedAdmissionLicenses[disconnectedLicense] == src
    then
        WailsSessionSecurityPrivate.connectedAdmissionLicenses[disconnectedLicense] = nil
    end
    WailsSessionSecurityPrivate.connectedAdmissionNames[src] = nil
    if Wails.RuntimeSettings.LogConnectionsToConsole == true
        and Wails.RuntimeSettings.LogOnDisconnect == true
    then
        log(('^3%s^7 [%s] disconnected.'):format(
            tostring(disconnectedName or ('player:' .. tostring(src))), tostring(src)
        ))
    end
    local playerLicense = DEVLOG_STATE.playerLicenseBySource[src]
    local pendingCapture = pendingEvidenceCaptures[src]
    local disconnectedEvidence = nil

    -- The basis ban and reconnect cache were committed before the capture began. If the player
    -- leaves during the solo-session capture window, atomically close every complete WebM
    -- chunk that already reached the FXServer spool before the transport session tears it down.
    -- Missing future client frames are impossible to recover, but the authenticated prefix remains
    -- useful evidence and follows the same durable background upload path as a complete clip.
    if pendingCapture
        and type(pendingCapture.captureId) == 'string'
        and pendingCapture.phase ~= 'awaiting_begin'
        and type(pendingCapture.nextChunk) == 'number'
        and pendingCapture.nextChunk >= 1
    then
        local finalizeOk, resultJson = pcall(function()
            return ingress():wailsEvidenceFinalizePartial(pendingCapture.captureId)
        end)
        if finalizeOk and type(resultJson) == 'string' and #resultJson <= 2048 then
            local decodeOk, result = pcall(json.decode, resultJson)
            if decodeOk
                and type(result) == 'table'
                and result.captureId == pendingCapture.captureId
                and result.cached == true
                and type(result.videoBytes) == 'number'
                and result.videoBytes == math.floor(result.videoBytes)
                and result.videoBytes >= 1
                and result.videoBytes <= (4 * 1024 * 1024)
                and type(result.evidenceHash) == 'string'
                and #result.evidenceHash == 64
                and result.evidenceHash:match('^[a-f0-9]+$') ~= nil
            then
                disconnectedEvidence = {
                    captureId = pendingCapture.captureId,
                    cached = true,
                    partial = true,
                    videoBytes = result.videoBytes,
                    evidenceHash = result.evidenceHash,
                }
                logDev(('preserved partial evidence on disconnect src=%s: %s'):format(
                    tostring(src), pendingCapture.captureId
                ))
            end
        end
    end

    -- Clear every Lua-side source binding first. Cleanup must remain complete and idempotent even
    -- when the JS runtime/export is already faulted during disconnect.
    sessionTokens[src] = nil
    WailsSessionSecurityPrivate.previousTokens[src] = nil
    WailsSessionSecurityPrivate.clientBootGenerations[src] = nil
    WailsSessionSecurityPrivate.clientBrowserGenerations[src] = nil
    WailsSessionSecurityPrivate.connectionEpochs[src] = nil
    WailsSessionSecurityPrivate.actionGrants[src] = nil
    WailsSessionSecurityPrivate.clientReportActionWindows[src] = nil
    WailsSessionSecurityPrivate.clientMovementWitnesses[src] = nil
    WailsSessionSecurityPrivate.clientAppearanceWitnesses[src] = nil
    WailsSessionSecurityPrivate.clientNuiFocusWitnesses[src] = nil
    WailsSessionSecurityPrivate.pedIdentitySamples[src] = nil
    WailsSessionSecurityPrivate.installedPersistentStates[src] = nil
    WailsSessionSecurityPrivate.deadPlayersByAttacker[src] = nil
    for attacker, victims in pairs(WailsSessionSecurityPrivate.deadPlayersByAttacker) do
        if type(victims) == 'table' then
            for index = #victims, 1, -1 do
                if victims[index].target == src then table.remove(victims, index) end
            end
            if #victims == 0 then WailsSessionSecurityPrivate.deadPlayersByAttacker[attacker] = nil end
        end
    end
    WailsSessionSecurityPrivate.installedEntityIntents[src] = nil
    WailsSessionSecurityPrivate.installedServerEventIntents[src] = nil
    WailsSessionSecurityPrivate.autoClientLoaderBootstraps[src] = nil
    WailsSessionSecurityPrivate.isolations[src] = nil
    transportWatch[src] = nil
    clientLiveState[src] = nil
    heartbeatKeyBatches[src] = nil
    heartbeatCounters[src] = nil
    heartbeatLastCounterAt[src] = nil
    heartbeatLastSeenAt[src] = nil
    heartbeatMissPending[src] = nil
    receivedDetectionReportIds[src] = nil
    heartbeatLiveStateCounters[src] = nil
    secureLiveStateCounters[src] = nil
    heartbeatWebrtcProbes[src] = nil
    crossChannelLiveness[src] = nil
    WailsSessionSecurityPrivate.webrtcClientSessions[src] = nil
    DEVLOG_STATE.playerLicenseBySource[src] = nil
    pendingEvidenceCaptures[src] = nil
    banInProgress[src] = nil
    for _, buckets in pairs(rateBuckets) do
        buckets[src] = nil
    end

    if type(Wails.NativeWatch) == 'table' then
        for _, mapName in ipairs({
            'active',
            'lastClientValue',
            'mismatchSince',
            'mismatchReported',
            'revisions',
        }) do
            local map = Wails.NativeWatch[mapName]
            if type(map) == 'table' then map[src] = nil end
        end
    end

    if pendingCapture and pendingCapture.promise then
        local resolved, resolveError = pcall(function()
            pendingCapture.promise:resolve(disconnectedEvidence)
        end)
        if not resolved then
            logDev('failed to resolve disconnected evidence capture: ' .. tostring(resolveError))
        end
    end
    if type(playerLicense) == 'string' then
        local flushOk, flushError = pcall(flushPlayerDevLogBuffer, playerLicense)
        if not flushOk then
            logDev('failed to schedule disconnected player devlog flush: ' .. tostring(flushError))
        end
    end

    -- Best-effort JS teardown is deliberately last and must never veto Lua cleanup.
    local destroyOk, destroyError = pcall(function()
        ingress():wailsTransportDestroySession(src)
    end)
    if not destroyOk then
        logDev('failed to destroy disconnected secure transport session: ' .. tostring(destroyError))
    end
end)
