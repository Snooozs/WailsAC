-- =============================================================================
-- Wails Anticheat — SERVER (fused)
-- Order: main → live-state → webrtc → console. The main block MUST run first
-- run (defines Wails.CallIngress / Wails.Ingress, which all other blocks use).
-- Runs AFTER ingress.js (see fxmanifest.lua), which provides auth + secure-transport exports.
-- Ehemals: stuff/server/{main,live-state,webrtc,console}.lua.
-- =============================================================================

if not LPH_OBFUSCATED then

    LPH_JIT = function(...) return ... end


    LPH_JIT_MAX = function(...) return ... end
    LPH_JIT_ULTRA = function(...) return ... end

    LPH_NO_VIRTUALIZE = function(...) return ... end
    LPH_NO_UPVALUES = function(f) return(function(...) return f(...) end) end
    LPH_ENCFUNC = function(...) return ... end
    LPH_FUNCENC = function(...) return ... end
    LPH_ENCSTR = function(...) return ... end
    LPH_STRENC = function(...) return ... end
    LPH_ENCNUM = function(...) return ... end
    LPH_NUMENC = function(...) return ... end
    LPH_HOOK_FIX = function(...) return ... end
    LPH_CRASH = function() return print(debug.traceback()) end

end

Wails = Wails or {}

local resourceName = GetCurrentResourceName()
local trustedGetInvokingResource = GetInvokingResource
local trustedPcall = pcall
local trustedRawget = rawget
local trustedRawset = rawset
local trustedExecuteCommand = ExecuteCommand
local trustedSaveResourceFile = SaveResourceFile
local trustedIsPrincipalAceAllowed = IsPrincipalAceAllowed

-- This has to run before *any* event handler or background thread is registered. A preflight
-- hidden in the main CreateThread leaves the rest of the resource already initialized while that
-- thread is blocked. The old Wails resource checks this exact generic ACE object as well.
if not trustedIsPrincipalAceAllowed('resource.Wails', 'command') then
    print('[Wails] Wails is stopping: add_ace resource.Wails command allow must exist before "ensure Wails" in server.cfg.')
    while true do
    end
end

local WAILS_VERSION = GetResourceMetadata(resourceName, 'version', 0) -- single source of truth: fxmanifest.lua's version field, not a separate config
local HEARTBEAT_INTERVAL_MS = 15000

local sessionTokens = {} -- [playerSrc] = private session-ready marker/token issued with wails:init
local transportWatch = {} -- [playerSrc] = server-owned encrypted carrier liveness state
-- Client liveness heartbeat (user-authored; redesigned 2026-07-24 to authenticate-only via Poly1305
-- instead of ChaCha20-encrypting the counter - see the block near sendClientInit and
-- reportAndBanPlayer's callers further below). Kept fully separate from transportWatch/the AES-GCM
-- carrier above; this is its own mechanism with its own keys.
local heartbeatKeyBatches = {} -- [playerSrc] = { keys = {[i]=raw 32-byte one-time key}, startCounter = N }
local heartbeatCounters = {} -- [playerSrc] = last accepted strictly-increasing heartbeat counter
local heartbeatLastCounterAt = {} -- [playerSrc] = GetGameTimer() at the last accepted heartbeat
local heartbeatLastSeenAt = {} -- [playerSrc] = os.time()*1000 of the last accepted heartbeat
local heartbeatMissPending = {} -- [playerSrc] = the heartbeatLastSeenAt value seen the first time it crossed the miss threshold - confirms on the next check pass before kicking, see the miss-check loop
local receivedDetectionReportIds = {} -- [playerSrc] = { ids = {[reportId]=true}, order = {reportId...} } for heartbeat report-block witnesses
local MAX_RECEIVED_DETECTION_REPORT_IDS = 64
local heartbeatLiveStateCounters = {} -- [playerSrc] = latest live_state luaCounter claimed by an authenticated heartbeat
local secureLiveStateCounters = {} -- [playerSrc] = latest live_state luaCounter accepted from the encrypted carrier
local LIVE_STATE_HEARTBEAT_COUNTER_SLACK = 8 -- tolerate cross-lane/event ordering before treating live_state as synthetic
-- The authenticated WebRTC probe state remains reserved for the Panel-side diagnostic stream
-- protocol. It is deliberately NOT opened from the heartbeat timeout path anymore: waiting for a
-- brand-new browser negotiation would violate the 7-9 second containment deadline. A missing
-- Panel viewer or ordinary negotiation failure can therefore never affect this liveness policy.
local heartbeatWebrtcProbes = {} -- [playerSrc] = { probeId, heartbeatAt, deadlineAt, streamId, healthChecks, firstHealthAt }
local WEBRTC_HEARTBEAT_PROBE_TIMEOUT_MS = 15000
local WEBRTC_HEARTBEAT_PROBE_REQUIRED_HEALTH_CHECKS = 2
local WEBRTC_HEARTBEAT_PROBE_MIN_GAP_MS = 1500
-- Two independently authenticated, periodic client-to-server channels are available after session
-- setup: the Poly1305 heartbeat (every 2s) and AES-GCM live_state (every 1s). Their payloads are
-- never compared or trusted here; only a VALID arrival is liveness evidence for that channel.
--
-- IMPORTANT: an asymmetric gap is operational liveness evidence, NOT tamper proof. A real low-end
-- client can keep one Citizen thread moving while the other is delayed by native/NUI/Luraph work.
-- Cross-channel gaps may therefore force a reconnect after a sustained outage, but must never ban.
-- A total loss of both lanes is still a reconnect-only condition: the server cannot tell a
-- stopped client from a broken connection. A sustained asymmetric gap is different. Once both
-- authenticated lanes were established, two fresh frames on one lane while the other is beyond a
-- full miss window is evidence that one independent Wails path was selectively stopped.
--
-- These are declared here (rather than next to the heartbeat handler) because both directions
-- must use the exact same stale-window definition.
local CLIENT_HEARTBEAT_MISS_THRESHOLD_MS = 4800
local CLIENT_HEARTBEAT_CHECK_INTERVAL_MS = 2000
local HEARTBEAT_SEND_INTERVAL_MS = 2000
local HEARTBEAT_COUNTER_JUMP_SLACK = 4
local HEARTBEAT_COUNTER_INITIAL_MAX = 8
local HEARTBEAT_KEY_REFILL_THRESHOLD = 60
local HEARTBEAT_KEY_REFILL_EVENT = 'wails:heartbeat:key-refill'
local HEARTBEAT_READY_EVENT = 'wails:heartbeat:ready'
local REQUIRED_HEARTBEAT_SUCCESSES = 3
local crossChannelLiveness = {} -- [playerSrc] = per-session authenticated liveness history
local CROSS_CHANNEL_REQUIRED_SUCCESSES = 2
local CROSS_CHANNEL_LIVE_STATE_FRESHNESS_MS = 2500 -- live_state is sent every 1s; tolerate one delayed frame
local clientLiveState = {} -- [playerSrc] = display-only client telemetry; never used for detections
local pendingEvidenceCaptures = {} -- [playerSrc] = { captureId, promise }; cleared on completion/timeout/drop
local detectionConfig = {} -- nothing enabled until the Panel says otherwise via connect() below — no local defaults
-- Fail closed until the authenticated Panel configuration arrives. Evidence is optional; bans are
-- not, so a missing/stale setting can never make the ban pipeline wait for an upload.
Wails.RuntimeSettings = {}
local gameplayProofEnabled = false

local function getCrossChannelLiveness(src)
    local state = crossChannelLiveness[src]
    if state then return state end
    state = {
        liveStateTotal = 0,
        liveStateEstablished = false,
        heartbeatTotal = 0,
        heartbeatEstablished = false,
        lastHeartbeatAt = 0,
        lastLiveStateAt = 0,
        liveStateSuccessesSinceHeartbeat = 0,
        heartbeatSuccessesSinceLiveState = 0,
    }
    crossChannelLiveness[src] = state
    return state
end

-- Returns true only after both authenticated lanes were established, live_state has been stale
-- for a full heartbeat miss window, and two further valid heartbeats arrived. A normal pair of
-- heartbeats after a fresh live_state frame therefore cannot count as selective suppression.
local function noteAcceptedHeartbeat(src, acceptedAt)
    local state = getCrossChannelLiveness(src)
    state.heartbeatTotal = state.heartbeatTotal + 1
    if state.heartbeatTotal == REQUIRED_HEARTBEAT_SUCCESSES then
        TriggerClientEvent(HEARTBEAT_READY_EVENT, src, state.heartbeatTotal)
    end
    if state.heartbeatTotal >= CROSS_CHANNEL_REQUIRED_SUCCESSES then
        state.heartbeatEstablished = true
    end
    state.lastHeartbeatAt = acceptedAt
    state.liveStateSuccessesSinceHeartbeat = 0
    if not state.liveStateEstablished or state.lastLiveStateAt == 0 or
       acceptedAt - state.lastLiveStateAt <= CLIENT_HEARTBEAT_MISS_THRESHOLD_MS then
        state.heartbeatSuccessesSinceLiveState = 0
        return false
    end

    state.heartbeatSuccessesSinceLiveState = state.heartbeatSuccessesSinceLiveState + 1
    return state.heartbeatSuccessesSinceLiveState >= CROSS_CHANNEL_REQUIRED_SUCCESSES
end

-- Returns true only once two valid live_state frames have first established the channel. Its
-- payload remains display-only; this only records that the independently authenticated transport
-- itself reached the server.
local function noteAcceptedLiveState(src, acceptedAt)
    local state = getCrossChannelLiveness(src)
    state.liveStateTotal = state.liveStateTotal + 1
    state.lastLiveStateAt = acceptedAt
    if state.liveStateTotal >= CROSS_CHANNEL_REQUIRED_SUCCESSES then
        state.liveStateEstablished = true
    end
    state.liveStateSuccessesSinceHeartbeat = state.liveStateSuccessesSinceHeartbeat + 1
    state.heartbeatSuccessesSinceLiveState = 0
end

-- At the second heartbeat-miss pass, require proof that live_state is still active rather than
-- merely having arrived early in the interval: two valid frames after the last heartbeat and one
-- within the last 2.5 seconds. This is the inverse of noteAcceptedHeartbeat above.
local function didLiveStateOutliveHeartbeat(src, lastHeartbeatAt, now)
    local state = crossChannelLiveness[src]
    return state ~= nil
        and state.heartbeatEstablished
        and state.liveStateEstablished
        and state.lastHeartbeatAt == lastHeartbeatAt
        and state.lastLiveStateAt > lastHeartbeatAt
        and state.liveStateSuccessesSinceHeartbeat >= CROSS_CHANNEL_REQUIRED_SUCCESSES
        and now - state.lastLiveStateAt <= CROSS_CHANNEL_LIVE_STATE_FRESHNESS_MS
end

-- Ban enforcement: a local cache of every banned raw identifier ([identifier] = { category, banId,
-- appealDiscordUrl }), so a banned player is rejected at playerConnecting instead of being able to
-- rejoin freely. Sourced from the Panel (the getBans path), refreshed periodically, and topped up
-- instantly whenever this server issues a ban so a just-banned player can't reconnect before the
-- next refresh window. banId/appealDiscordUrl feed the playerConnecting ban card and may be absent
-- for a few seconds on a just-issued ban (backfilled by the next refreshBanList).
local bannedIdentifiers = {}
local BAN_REFRESH_INTERVAL_MS = 10000
local banListLoaded = false -- true after the first successful ban-list load (a health self-check)
-- Fail closed: this resource is also the server's admission gate. It only opens after the
-- Panel connection is authenticated and the current ban list has been fetched.
local protectionGateOpen = false
local protectionLockdownAnnounced = false
local refreshBanList

-- ---------------------------------------------------------------------------
-- Console output — operator (consumer) view vs. developer view.
--
-- DEV = false is the SHIPPING DEFAULT: a clean, branded operator console — a status banner plus
-- only the events an operator cares about (connect, bans, updates). Flip DEV = true LOCALLY for
-- the full verbose transport/diagnostic trace. This single flag also switches ingress.js's logging
-- (pushed to it via wailsSetLogMode at boot), so the whole resource has exactly one switch.
-- Always ship with DEV = false.
-- ---------------------------------------------------------------------------
local DEV = false -- TEMPORARY for native-watch diagnosis, 2026-07-16 — flip back to false before shipping

-- Auto-update on boot: hardcoded switch (customers only get the pre-built zip, no server.cfg knob).
-- ON by default. Set to false in code to disable. When on, the resource pulls the latest signed
-- bundle from the Panel at boot, writes its own files, and self-restarts.
-- OFF while we're actively testing (standing instruction from the user, 2026-07-24, reconfirmed
-- 2026-07-25 after this drifted back to true) - an in-progress test build self-overwriting/
-- restarting mid-session is exactly what this must not do right now. Flip back to true only right
-- before a real customer-facing build, never as a routine edit.
local AUTO_UPDATE = false

local WAILS_TAG = '^0[^1Wails^0] '

-- Staff-only devlog stream (2026-07-24, user-requested): every log/logOk/logWarn/logDev call also
-- gets buffered here and periodically flushed to ingress.js for envelope encryption (see
-- wailsReportDevLogs in ingress.js) and storage in the Panel, visible only to real Wails staff
-- (User.isAdmin - the global role gating /admin - never the per-license Owner/MANAGE_ADMINS tier
-- that already gates ban reasons; explicitly NOT visible to the license owner). This is
-- deliberately independent of the DEV flag below: logDev's own local print stays gated on DEV (no
-- change to existing on-console behavior), but the whole point of this stream is to see what's
-- happening on a live customer server where DEV is false and logDev would otherwise print nothing
-- at all. Capped, not cleared on a failed flush, so a temporary ingress outage - often exactly
-- when something worth seeing is happening - doesn't silently lose recent context; oldest entries
-- drop first once full.
local DEVLOG_STATE = {
    serverMaxBuffer = 200,
    serverBuffer = {},
    playerMaxBuffer = 100,
    playerMaxBuffers = 128,
    playerBuffers = {}, -- [playerLicense] = { playerLicense, playerName, entries }
    playerLicenseBySource = {}, -- [serverId] = playerLicense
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

-- Client-originated diagnostics are held separately from the server-wide devlog. They are not
-- emitted through an additional client event: the existing authenticated live_state lane schedules
-- their upload after it has accepted a real frame from that same player (see handleSecureLiveState).
local function pushPlayerDevLog(src, severity, message)
    src = tonumber(src)
    if not src then return end
    local playerLicense = GetPlayerIdentifierByType(src, 'license')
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
local function logPlayerDev(src, msg) logDev(msg); pushPlayerDevLog(src, 'dev', msg) end
local function logPlayerWarn(src, msg) logWarn(msg); pushPlayerDevLog(src, 'warn', msg) end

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

-- =============================================================================
-- Dynamic interval for live-state broadcasts (based on player count)
-- =============================================================================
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

-- ---------------------------------------------------------------------------
-- Input hardening for client-triggered events
--
-- The session token is NOT a trust boundary (the client is handed its own token via wails:init),
-- so every client-triggered event is treated as potentially forged:
-- - reasons are length- and UTF-8-clamped at the single ban choke point (reportAndBanPlayer),
--   so a forged/huge/markup blob can never reach the stored ban record no matter which path
--   built it;
-- - a reported detectionType is validated against the Panel-authoritative config the server
--   itself delivered (detectionConfig), NOT a second hardcoded copy of the toggle list that
--   would drift and turn a newly-added type into a false-positive ban;
-- - per-src token buckets cap flooding — one bucket PER EVENT CLASS, so a WebRTC signaling
--   burst can't drain the budget a detection report needs (and vice versa). The guaranteed-ban
--   tamper handlers deliberately do NOT draw from a bucket at all (see below).
-- ---------------------------------------------------------------------------
local MAX_REASON_LENGTH = 256

-- Byte-truncating a reason can split a multi-byte UTF-8 codepoint and yield invalid UTF-8 that
-- json.encode may reject (aborting the ban). Trim to at most MAX_REASON_LENGTH bytes without
-- leaving a dangling partial sequence at the end.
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

--- Guarantees a plain, length-capped, valid-UTF-8 string (never nil/number/table) so a client
--- can't smuggle a non-string or a huge blob into the stored ban reason.
local function sanitizeReason(reason)
    if type(reason) ~= 'string' then return 'Detection' end
    return clampReasonBytes(reason)
end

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

--- Returns every stable, server-provided identifier available for a connection.  `GetPlayerIdentifiers`
--- alone does not include FiveM's hardware-related tokens, so using it as the sole ban cache key
--- would let a player return after changing only the ordinary account identifiers.  Tokens are
--- namespaced to avoid ever colliding with a regular FiveM identifier and are stored as HWID in
--- the Panel. Supplementary browser/KVP fingerprints are included only after the authenticated
--- NUI -> Lua -> encrypted live-state path has supplied and the server has strictly validated them.
--- They never participate in the pre-connect decision and the ingress requires two of them to
--- match the same active ban; a single client-controlled fingerprint is not sufficient.
function Wails.GetPlayerSecurityIdentifiers(src, includeClientFingerprints)
    local identifiers = {}
    local seen = {}

    local function append(identifierType, value)
        if type(value) ~= 'string' or #value == 0 or seen[value] then return end
        seen[value] = true
        identifiers[#identifiers + 1] = { type = identifierType, value = value }
    end

    for _, value in ipairs(GetPlayerIdentifiers(src)) do
        local identifierType = value:match('^([^:]+):')
        identifierType = identifierType and identifierType:lower() or nil
        append((identifierType and IDENTIFIER_TYPE_MAP[identifierType]) or 'OTHER', value)
    end

    local tokenCount = GetNumPlayerTokens(src)
    for index = 0, tokenCount - 1 do
        local token = GetPlayerToken(src, index)
        if type(token) == 'string' and #token > 0 then
            append('HWID', 'hwid:' .. token)
        end
    end

    if includeClientFingerprints and clientLiveState[src] and type(clientLiveState[src].extraIdentifiers) == 'table' then
        for _, identifier in ipairs(clientLiveState[src].extraIdentifiers) do
            append(identifier.type, identifier.value)
        end
    end

    return identifiers
end

-- Prevents duplicate concurrent ban pipelines for one player: [src] = true while a ban round-trip
-- is in flight. This is what stops a flood of tamper/detection events from spawning dozens of
-- parallel bans — it replaces the old shared rate-bucket that gated the tamper handlers (which a
-- cheater could drain to suppress their own ban).
local banInProgress = {}

-- Per-src, per-class token buckets. A class refills to full BURST once a full WINDOW has elapsed
-- (no fractional accrual). Separate classes so live WebRTC signaling can't starve detection
-- reports. Cleared per-src on playerDropped.
local RATE_LIMITS = {
    detection = { burst = 12, window = 10000 },
    webrtc = { burst = 60, window = 10000 }, -- trickle ICE legitimately emits dozens during setup
    nativewatch = { burst = 60, window = 10000 }, -- ~6/s sustained, margin over the ~4/s client report cadence
    livestate = { burst = 12, window = 10000 }, -- one display-only snapshot per second
    -- Client sends one heartbeat every 2s (~5/10s, lowered from 5s/~2 the same day the crypto got
    -- cheap enough to afford it) - a burst of 15 keeps the same 3x margin for jitter and a rapid
    -- reconnect without opening the door to sustained flooding. Also covers the occasional
    -- heartbeat processing also covers the occasional server-driven refill, which happens far less
    -- often than a normal heartbeat tick and needs no headroom of its own. Renamed from "transport"
    -- 2026-07-24: this bucket used to also cover the now-removed encrypted challenge/ack cycle
    -- (48/10s, sized for that cadence); the heartbeat is its only consumer left, and it never
    -- needed anywhere near that much headroom.
    heartbeat = { burst = 15, window = 10000 },
    -- A max-size capture (8MB / 4KB chunks, see Wails/web/ui.js) is ~2048 chunk events plus
    -- begin+finalize — comfortably below burst so a single capture never gets chunk-dropped
    -- mid-upload (a dropped chunk desyncs ingress-api's sequential chunkIndex bookkeeping and
    -- silently corrupts the whole capture). Reviewed 2026-07-18: chunk size shrank from 18KB to
    -- 4KB (see ui.js) to fix every capture overflowing FXServer's reliable-event size and kicking
    -- the player before any upload happened, which raises the chunk count for the same max clip
    -- size — burst raised to match.
    evidence = { burst = 2200, window = 10000 },
    init = { burst = 2, window = 10000 }, -- resource-restart recovery only; never a bulk endpoint
    -- Log-only diagnostic (see client.lua's NATIVE_CROSS_CHECK_TARGETS comment, 2026-07-25): 3
    -- natives checked every 5s, only sent on an actual mismatch, so healthy traffic is near-zero -
    -- burst just needs to survive the unverified-calling-convention case misfiring on every single
    -- tick without flooding logs, not a legitimate sustained rate.
    nativecrosscheck = { burst = 10, window = 10000 },
}
local rateBuckets = {} -- [class] = { [src] = { tokens, lastRefillAt } }

local function allowRequest(src, class)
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
    if (now - bucket.lastRefillAt) >= cfg.window then
        bucket.tokens = cfg.burst
        bucket.lastRefillAt = now
    end
    if bucket.tokens <= 0 then return false end
    bucket.tokens = bucket.tokens - 1
    return true
end

local function ingress() return exports[resourceName] end
local internalEventCapability = ingress():wailsInternalCapability()
if type(internalEventCapability) ~= 'string' or #internalEventCapability ~= 64 then
    print('[Wails] Wails is stopping: ingress internal capability initialization failed.')
    while true do
    end
end

local function isTrustedInternalEvent(capability)
    if capability ~= internalEventCapability then return false end
    local ok, invokingResource = trustedPcall(trustedGetInvokingResource)
    return ok and invokingResource == resourceName
end

local function guardInternalEvent(capability, eventName)
    if isTrustedInternalEvent(capability) then return true end
    logDev('blocked untrusted internal event: ' .. tostring(eventName))
    return false
end

-- ---------------------------------------------------------------------------
-- Result delivery from ingress.js (see stuff/server/ingress.js header for why):
-- exported functions do NOT hand back a promise for Citizen.Await() — that bridge
-- was confirmed unreliable even for genuinely resolved promises that settle across
-- tick boundaries (network I/O). Instead every call gets a requestId, and ingress.js
-- delivers the result via TriggerEvent('wails:internal:result', requestId, json)
-- once it's ready. This pairs it with a promise.new() so call sites can keep
-- awaiting synchronously via Citizen.Await(), just on our own promise instead of
-- the export's.
-- ---------------------------------------------------------------------------
local pendingRequests = {} -- [requestId] = promise
local nextRequestId = 0

local function newRequestId()
    nextRequestId = nextRequestId + 1
    return ('r%d'):format(nextRequestId)
end

--- Calls `exportFn(...args, requestId)` and waits for the resource-local promise.
--- a result for that requestId. Always returns a plain { ok, ... } table, never nil — on
--- timeout, returns { ok = false, error = 'timeout' } itself instead of leaving the caller to
--- guess what a nil result meant.
local function callIngress(exportFn, timeoutMs, ...)
    local requestId = newRequestId()

    -- `...` isn't the last item in the exportFn(...) call below (requestId follows it), and Lua
    -- truncates a mid-expression `...` to one value — so it has to be captured into a
    -- table + explicit count first, or multi-arg calls (e.g. heartbeat's 4 args) would silently
    -- lose everything after the first vararg.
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

-- Exposed on the Wails global so later blocks (live-state, webrtc, console) can reuse this exact
-- requestId/TriggerEvent pattern instead of duplicating it — required per CLAUDE.md.
-- Later sections are part of this same fused chunk and use the private lexical functions directly.

AddEventHandler('wails:internal:result', function(capability, requestId, resultJson)
    if not isTrustedInternalEvent(capability) then
        logDev('blocked untrusted wails:internal:result event')
        return
    end
    local p = pendingRequests[requestId]
    if not p then return end -- already timed out, or a stray/duplicate delivery
    pendingRequests[requestId] = nil
    local ok, decoded = pcall(json.decode, resultJson)
    p:resolve(ok and decoded or { ok = false, error = 'bad result JSON: ' .. tostring(resultJson) })
end)

-- Best-effort, not security-critical (unlike bans): a lost batch on a failed flush just means
-- staff see a gap in diagnostic history, not a missed detection. Buffer is only cleared on a
-- successful flush - see pushDevLog's own comment on why a failed attempt keeps the entries.
local function flushPlayerDevLogBuffer(playerLicense)
    local buffer = DEVLOG_STATE.playerBuffers[playerLicense]
    if not buffer or #buffer.entries == 0 or DEVLOG_STATE.playerFlushInFlight[playerLicense] or not ingress():wailsIsConnected() then return end
    DEVLOG_STATE.playerFlushInFlight[playerLicense] = true

    CreateThread(function()
        -- Copy the current prefix. New entries can arrive while the ingress request awaits and
        -- must remain queued for the next authenticated live_state frame.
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
                for _ = 1, batchCount do table.remove(buffer.entries, 1) end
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
                    -- Only drop entries this exact flush actually sent - pushDevLog may have
                    -- appended more to the server buffer while callIngress was awaiting the response.
                    for _ = 1, #batch do table.remove(DEVLOG_STATE.serverBuffer, 1) end
                end
            else
                -- Can't buffer this failure into the server buffer itself (json.encode failing on the
                -- buffer's own contents would risk looping) - local console only.
                logDev('failed to encode devlog batch for flush')
            end
        end
    end
end)

local function lockProtectionGate(reason)
    local wasOpen = protectionGateOpen
    protectionGateOpen = false
    -- Log once per lockdown episode (not on every call while already locked) so a flapping
    -- connection doesn't spam the console, but the operator ALWAYS sees why players got dropped —
    -- previously `reason` was accepted and silently discarded, making a real outage invisible.
    if wasOpen or not protectionLockdownAnnounced then
        protectionLockdownAnnounced = true
        logWarn('Protection gate closed: ' .. tostring(reason or 'unknown reason'))
    end

    -- Do not leave already-connected players on an unprotected server. This also handles a
    -- resource that was started after players had already joined.
    for _, playerId in ipairs(GetPlayers()) do
        local src = tonumber(playerId)
        if src then
            DropPlayer(src, '[Wails Anticheat] Server protection is temporarily unavailable. Please try again shortly.')
        end
    end
end

-- ---------------------------------------------------------------------------
-- Offline mode (2026-07-23, user-designed): a transient connectivity loss (heartbeat failure,
-- dropped socket) no longer immediately kicks everyone via lockProtectionGate above - the
-- connection gets up to OFFLINE_MODE_GRACE_MS to come back on its own (a brief network blip, a
-- Panel deploy/restart) before the hard lockdown actually runs. protectionGateOpen deliberately
-- stays true during this window: already-connected players keep playing untouched, and
-- playerConnecting/playerJoining's OWN independent `ingress():wailsIsConnected()` check (unchanged)
-- still correctly rejects brand-new joins for as long as the connection is genuinely down - offline
-- mode only changes whether EXISTING players get kicked, not whether new ones can get in.
--
-- A ban that happens during this window (e.g. a tamper/bootstrap signal, or in future a user-written
-- detection) is enforced locally right away - kicked and cached in bannedIdentifiers, exactly like a
-- normal ban - and queued here instead of being lost: previously a non-guaranteed ban silently did
-- nothing at all while ingress was down, and even a guaranteed one just kicked without ever being
-- recorded anywhere. The queue is replayed through the existing single-ban ingress path the moment
-- the connection is confirmed back (see refreshBanList's openProtectionGate call below).
--
-- Deliberately NOT wired into every lockProtectionGate trigger - see each call site. Missing
-- server.cfg permissions and server-tamper detection are security/config issues, not connectivity
-- blips, and skip straight to the hard lockdown; giving those a 2-minute grace window would be a
-- real regression, not a resilience improvement.
-- ---------------------------------------------------------------------------
local OFFLINE_STATE = {
    graceMs = 120000, -- 2 minutes
    banQueueMax = 200, -- drop oldest rather than grow unbounded during a long outage
    active = false,
    deadline = 0,
    announced = false,
    pendingBans = {},
}

local function queueOfflineBan(record)
    if #OFFLINE_STATE.pendingBans >= OFFLINE_STATE.banQueueMax then
        table.remove(OFFLINE_STATE.pendingBans, 1)
    end
    OFFLINE_STATE.pendingBans[#OFFLINE_STATE.pendingBans + 1] = record
end

-- Replays every queued offline ban through the same single-ban ingress path a live ban already
-- uses - no new ingress-api endpoint needed. A record that fails to upload (connection drops again
-- mid-flush) goes back on the queue instead of being dropped.
local function flushOfflineBanQueue()
    if #OFFLINE_STATE.pendingBans == 0 then return end
    local queue = OFFLINE_STATE.pendingBans
    OFFLINE_STATE.pendingBans = {}
    logWarn(('Uploading %d ban(s) queued during offline mode...'):format(#queue))
    for _, record in ipairs(queue) do
        local encodeOk, payload = pcall(json.encode, record)
        if encodeOk then
            local result = callIngress(function(banJson, requestId)
                ingress():wailsReportBan(banJson, requestId)
            end, 12000, payload)
            if result.ok then
                logOk(('queued offline ban uploaded: %s | %s'):format(tostring(record.playerName), tostring(record.reason)))
            else
                logDev('failed to upload queued offline ban, re-queueing: ' .. tostring(result.error or 'unknown error'))
                OFFLINE_STATE.pendingBans[#OFFLINE_STATE.pendingBans + 1] = record
            end
        else
            logDev('failed to encode queued offline ban, dropping it: ' .. tostring(payload))
        end
    end
end

-- Soft counterpart to lockProtectionGate for a transient connectivity loss during an already-open
-- session. If the gate is already closed (or was never opened - e.g. still starting up), there is
-- no session continuity worth preserving, so this just defers straight to the hard lockdown.
local function enterOfflineModeOrLockGate(reason)
    if not protectionGateOpen then
        lockProtectionGate(reason)
        return
    end

    local now = GetGameTimer()
    if not OFFLINE_STATE.active then
        OFFLINE_STATE.active = true
        OFFLINE_STATE.deadline = now + OFFLINE_STATE.graceMs
        OFFLINE_STATE.announced = false
    end

    if not OFFLINE_STATE.announced then
        OFFLINE_STATE.announced = true
        logWarn(('Protection gate connection lost (%s) - entering offline mode for up to %ds before dropping players.'):format(
            tostring(reason), math.floor(OFFLINE_STATE.graceMs / 1000)
        ))
    end

    if now >= OFFLINE_STATE.deadline then
        OFFLINE_STATE.active = false
        lockProtectionGate(reason)
    end
end

local function checkRequiredServerPermissions()
    local missing = {}

    local childCheckOk, childProcessAllowed = pcall(function()
        return ingress():wailsHasUnsafeChildProcessPermission()
    end)
    if not childCheckOk or childProcessAllowed ~= true then
        missing[#missing + 1] = 'add_unsafe_child_process_permission "Wails"'
    end

    if #missing == 0 then return true end

    lockProtectionGate('required server.cfg permissions are missing')
    logWarn('Wails cannot start until these lines exist before "ensure Wails" in server.cfg:')
    for _, line in ipairs(missing) do
        logWarn('  ' .. line)
    end
    logWarn('Restart FXServer after updating server.cfg. A resource restart alone is not sufficient.')
    return false
end

local function openProtectionGate()
    if protectionGateOpen then return end
    protectionGateOpen = true
    protectionLockdownAnnounced = false
    logOk('Anticheat started successfully.')
end

-- ---------------------------------------------------------------------------
-- Auth handshake + WebSocket session (see stuff/server/ingress.js) — reconnects
-- automatically; the heartbeat loop below is what drives reconnect attempts.
-- ---------------------------------------------------------------------------
local hasConnectedBefore = false
local function connect()
    local result = callIngress(function(version, requestId)
        ingress():wailsConnect(version, requestId)
    end, 12000, WAILS_VERSION)

    if not result.ok then
        logDev('connect failed: ' .. tostring(result.error or 'unknown error'))
        return false, result
    end

    detectionConfig = result.configuration or {}
    Wails.RuntimeSettings = type(result.runtimeSettings) == 'table' and result.runtimeSettings or {}
    -- Evidence is opt-in: an older/malformed auth response without the explicit boolean must not
    -- silently enable uploads during a rolling deploy.
    gameplayProofEnabled = result.gameplayProofEnabled == true
    logDev('connected, configuration: ' .. json.encode(detectionConfig))
    if not hasConnectedBefore then
        hasConnectedBefore = true
        printConnectedBanner(result.serverName or '?')
    else
        logOk('Reconnected to the license server.')
    end
    return true
end

local function logInitialConnectFailure(failure)
    failure = type(failure) == 'table' and failure or {}
    local errorCode = tostring(failure.errorCode or '')

    if errorCode == 'no_license_for_ip' then
        local detectedIp = tostring(failure.callerIp or 'unknown')
        logWarn(('No license is assigned to this server IP. Detected public IP: %s. Set this IP on the license in the Wails panel.'):format(detectedIp))
    elseif errorCode == 'license_banned' then
        logWarn('This server license is suspended. Check the license status in the Wails panel.')
    elseif errorCode == 'license_expired' then
        logWarn('This server license has expired. Renew it in the Wails panel.')
    else
        logWarn('Could not reach the license server yet — retrying in the background. Details: ' ..
            tostring(failure.error or 'unknown error'))
    end
end

-- ---------------------------------------------------------------------------
-- Heartbeat (also drives reconnect: if the socket dropped, reconnect first)
-- ---------------------------------------------------------------------------
local function heartbeat()
    if not ingress():wailsIsConnected() then
        enterOfflineModeOrLockGate('license server connection lost')
        if not connect() then return end
        refreshBanList()
    elseif not protectionGateOpen then
        -- A failed heartbeat can leave the WebSocket technically open. Require a fresh ban-list
        -- response before reopening player access.
        refreshBanList()
    end

    local players = GetPlayers()
    local result = callIngress(
        function(isOnline, playerCount, maxSlots, version, requestId)
            ingress():wailsHeartbeat(isOnline, playerCount, maxSlots, version, requestId)
        end,
        12000,
        true,
        #players,
        GetConvarInt('sv_maxclients', 32),
        WAILS_VERSION
    )

    if not result.ok then
        logDev('heartbeat failed: ' .. tostring(result.error or 'unknown error'))
        enterOfflineModeOrLockGate('license server heartbeat failed')
    end
end

-- ---------------------------------------------------------------------------
-- Boot-time self-update (see stuff/server/ingress.js's wailsGetUpdate). If this
-- resource is behind the Panel's latest version, it pulls a signed bundle;
-- ingress.js has ALREADY verified the Ed25519 signature (Node crypto, embedded
-- public key) before handing us the files, so the content delivered here is
-- trusted — we only write and restart. A resource may write its OWN files, so
-- SaveResourceFile + a self "ensure" hot-swaps in place, no external tooling.
--
-- Runs ONCE at boot only (not per heartbeat), per the decided "update on boot" model.
--
-- Operational requirement: the uploaded Version.version MUST equal the `version`
-- field in the bundle's fxmanifest.lua. Otherwise the freshly-updated resource
-- still reports the old version on its next boot and would re-pull every start
-- (update loop).
-- ---------------------------------------------------------------------------
local UPDATE_REQUIRED_FILES = {
    'fxmanifest.lua',
    'stuff/server/server.lua',
    'stuff/server/ingress.js',
    'stuff/client/client.lua',
    'web/ui.html',
    'web/ui.html',
    'web/ui.js',
}
local UPDATE_ALLOWED_FILES = {}
for _, path in ipairs(UPDATE_REQUIRED_FILES) do UPDATE_ALLOWED_FILES[path] = true end
local UPDATE_LIMITS = { maxFileBytes = 5 * 1024 * 1024, maxTotalBytes = 12 * 1024 * 1024 }

local function validateUpdateFiles(files)
    if type(files) ~= 'table' then return nil, 'files_not_table' end
    local normalized = {}
    local seen = {}
    local totalBytes = 0

    for _, file in ipairs(files) do
        if type(file) ~= 'table'
            or type(file.path) ~= 'string'
            or type(file.content) ~= 'string'
            or not UPDATE_ALLOWED_FILES[file.path]
            or seen[file.path]
            or #file.content > UPDATE_LIMITS.maxFileBytes
        then
            return nil, 'invalid_update_file'
        end
        seen[file.path] = true
        totalBytes = totalBytes + #file.content
        if totalBytes > UPDATE_LIMITS.maxTotalBytes then return nil, 'update_too_large' end
        normalized[#normalized + 1] = file
    end

    for _, requiredPath in ipairs(UPDATE_REQUIRED_FILES) do
        if not seen[requiredPath] then
            return nil, 'missing_update_file:' .. requiredPath
        end
    end
    return normalized
end

local function checkForUpdate()
    local result = callIngress(function(currentVersion, requestId)
        ingress():wailsGetUpdate(currentVersion, requestId)
    end, 30000, WAILS_VERSION)

    if not result.ok then
        logDev('update check failed: ' .. tostring(result.error or 'unknown error'))
        return false
    end
    if result.upToDate then return false end
    local validatedFiles, validationError = validateUpdateFiles(result.files)
    if not validatedFiles then
        logDev('update response rejected: ' .. tostring(validationError))
        return false
    end

    logWarn(('Update %s available — downloading...'):format(tostring(result.version)))

    local written = 0
    for _, f in ipairs(validatedFiles) do
        local saved = trustedSaveResourceFile(resourceName, f.path, f.content, -1)
        if saved == false then
            logDev('update write failed for ' .. f.path .. '; refusing restart')
            return false
        end
        written = written + 1
    end

    logOk(('Update %s applied (%d files) — restarting...'):format(tostring(result.version), written))
    -- Delay so the current tick unwinds cleanly before the resource VM is restarted.
    Citizen.SetTimeout(1500, function()
        trustedExecuteCommand(('ensure %s'):format(resourceName))
    end)
    return true
end

-- ---------------------------------------------------------------------------
-- Native/environment shape checks, run once at boot before authenticating (see
-- reportServerTamper below for what happens on a positive). Two techniques ported from the
-- pre-rewrite project's auth.lua, both aimed at a companion script injected into this SAME
-- server-side Lua environment that reassigns or wraps a global/native to intercept what this
-- resource sends or reads (e.g. hooking TriggerServerEvent to swallow ban reports, or
-- LoadResourceFile to fake what the integrity check above reads back).
--
-- Not battle-tested against every real customer environment/FXServer build yet - false-positive
-- risk is real until proven otherwise, which is exactly why blacklistUnlessAdminOwned (Panel
-- side) exists: on an admin-owned license (e.g. this one, while testing) a misfire only warns,
-- never bans. Test locally first; only trust this on real customer licenses once confirmed
-- quiet against a genuinely clean install.
-- ---------------------------------------------------------------------------

-- A genuine, untouched stdlib table never has a metatable - FiveM/Lua never sets one on string/
-- table/os/json/debug. Any metatable's presence there means something is intercepting reads
-- (__index) or writes (__newindex) on it.
--
-- _G deliberately excluded (2026-07-18, real false positive on a clean install): FXServer's own
-- Lua runtime apparently attaches a metatable to _G itself for its own purposes (likely
-- global-tracking/sandboxing, unrelated to tampering), so its mere presence isn't a signal here -
-- would need to inspect the metatable's actual __index/__newindex to tell FXServer's own from a
-- hostile one, which isn't done yet.
local function checkMetatables()
    local guarded = { string = string, table = table, os = os, json = json, debug = debug }
    for name, tbl in pairs(guarded) do
        if getmetatable(tbl) ~= nil then
            return false, 'metatable attached to ' .. name
        end
    end
    return true
end

-- debug.getinfo() metadata for a handful of natives/stdlib functions this resource's own security
-- properties actually depend on. A companion script that reassigns e.g. TriggerServerEvent to a
-- Lua wrapper changes its debug.getinfo shape (gains upvalues/params, moves to a different
-- source) - this is what catches that, not behavior/output. Genuine FXServer natives are either
-- raw C functions ("=[C]") or thin Lua wrappers shipped by CitizenFX's own runtime (source
-- containing "citizen:") - never a path inside this or any other resource.
--
-- Bare identifiers ONLY (2026-07-18, real false positive on a clean install): the first version
-- of this looked functions up dynamically via a string-name table + `_G[name]`, mirroring the
-- pre-rewrite project's structure for less repetition - but unlike that project (which always
-- used a bare reference, e.g. `debug.getinfo(PerformHttpRequest, ...)`), `_G[name]` doesn't
-- reliably resolve FXServer's real natives here (same underlying reason `_G` itself turned out to
-- have an unexpected metatable above) - it read back `TriggerServerEvent` as nil on a genuinely
-- clean server. A bare identifier always resolves through whatever _ENV this chunk actually runs
-- under, which `_G[name]` string lookup does not reliably mirror.
local function checkNativeShapes()
    -- TriggerServerEvent deliberately NOT here (2026-07-18, real false positive): it's a
    -- CLIENT-side-only native (a client calls it to fire an event AT the server) - it simply
    -- doesn't exist in server-side Lua at all, on any clean install, hooked or not. My mistake
    -- putting it in a server-side check list in the first place, not a lookup-mechanism bug like
    -- the _G[name] one earlier. TriggerClientEvent (server -> client, genuinely used throughout
    -- this file for kicks/bans/evidence requests/etc.) is the real equivalent here.
    --
    -- fivemNative = true (2026-07-18, second real false positive): confirmed live that FXServer
    -- generates most action-natives (DropPlayer here, but presumably many others) as an
    -- individual auto-generated stub file named after the native itself
    -- ("@DropPlayer.lua", what="Lua") - a THIRD legitimate shape alongside raw-C and the
    -- citizen:-runtime files, which I only saw documented for a handful of natives in the
    -- pre-rewrite project's own check table and didn't generalize from. Rather than get burned
    -- once per native across several more rounds, every FiveM-provided function below now accepts
    -- all three shapes; only pure Lua-stdlib/FXServer-JSON functions (pcall/xpcall/type/json/
    -- debug.getinfo) are still held to the stricter raw-C-only requirement.
    local checks = {
        { name = 'TriggerClientEvent', func = TriggerClientEvent, fivemNative = true },
        { name = 'RegisterServerEvent', func = RegisterServerEvent, fivemNative = true },
        { name = 'AddEventHandler', func = AddEventHandler, fivemNative = true },
        { name = 'DropPlayer', func = DropPlayer, fivemNative = true },
        { name = 'GetPlayers', func = GetPlayers, fivemNative = true },
        { name = 'GetPlayerName', func = GetPlayerName, fivemNative = true },
        { name = 'GetPlayerIdentifiers', func = GetPlayerIdentifiers, fivemNative = true },
        { name = 'GetNumPlayerTokens', func = GetNumPlayerTokens, fivemNative = true },
        { name = 'GetPlayerToken', func = GetPlayerToken, fivemNative = true },
        { name = 'LoadResourceFile', func = LoadResourceFile, fivemNative = true },
        { name = 'SaveResourceFile', func = SaveResourceFile, fivemNative = true },
        { name = 'GetCurrentResourceName', func = GetCurrentResourceName, fivemNative = true },
        { name = 'GetResourceMetadata', func = GetResourceMetadata, fivemNative = true },
        -- The rest, added 2026-07-19 from the pre-rewrite project's CheckVars table - the first
        -- pass only carried over whatever the earlier native-shape-fix rounds happened to touch.
        { name = 'GetConvar', func = GetConvar, fivemNative = true },
        { name = 'GetStateBagValue', func = GetStateBagValue, fivemNative = true },
        { name = 'RegisterConsoleListener', func = RegisterConsoleListener, fivemNative = true },
        { name = 'Citizen.InvokeNative', func = Citizen and Citizen.InvokeNative },
        { name = 'load', func = load },
        { name = 'print', func = print },
        { name = 'table.concat', func = table.concat },
        -- Some sandboxed FXServer environments strip os.exit entirely - the pre-rewrite project's
        -- CheckVars explicitly allowed it to be nil without flagging, only checking its shape when
        -- present at all.
        { name = 'os.exit', func = os and os.exit, optional = true },
        { name = 'pcall', func = pcall },
        { name = 'xpcall', func = xpcall },
        { name = 'type', func = type },
        { name = 'json.encode', func = json.encode },
        { name = 'debug.getinfo', func = debug.getinfo },
    }

    for _, entry in ipairs(checks) do
        if type(entry.func) ~= 'function' then
            if not entry.optional then
                return false, entry.name .. ' is not a function'
            end
        else
            local info = debug.getinfo(entry.func, 'S')
            if not info then
                return false, entry.name .. ' has no debug info'
            end
            local isC = info.what == 'C' and info.source == '=[C]'
            local isCitizenRuntime = type(info.source) == 'string' and info.source:find('citizen:', 1, true) ~= nil
            local isOwnStub = entry.fivemNative and info.what == 'Lua' and info.source == '@' .. entry.name .. '.lua'
            if not isC and not isCitizenRuntime and not isOwnStub then
                return false, entry.name .. (' shape mismatch (source=%s what=%s)'):format(tostring(info.source), tostring(info.what))
            end
        end
    end

    return true
end

-- Two more checks ported from the pre-rewrite project's auth.lua (CheckStartedFiles/data.json),
-- both direct-enforce like checkMetatables above rather than experimental: there's no "shape" to
-- get subtly wrong here, the file/entry either exists or it doesn't.
local function checkNoCrackToolArtifacts()
    if LoadResourceFile(resourceName, 'data.json') ~= nil then
        return false, 'data.json present (known crack-tool artifact)'
    end
    return true
end

-- A genuine install only ever ships exactly these server_scripts/client_scripts - an extra entry
-- means a patch file is being loaded alongside this resource's own code. The old project's
-- CheckStartedFiles checked both metadata keys; the first pass here only ported server_script.
local ALLOWED_SERVER_SCRIPTS = {
    ['stuff/server/ingress.js'] = true,
    ['stuff/server/server.lua'] = true,
}
local ALLOWED_CLIENT_SCRIPTS = { ['stuff/client/client.lua'] = true }

local function checkResourceScriptAllowList(metadataKey, allowList)
    local count = GetNumResourceMetadata(resourceName, metadataKey)
    for i = 0, count - 1 do
        local path = GetResourceMetadata(resourceName, metadataKey, i)
        if not allowList[path] then
            return false, 'unexpected ' .. metadataKey .. ': ' .. tostring(path)
        end
    end
    return true
end

local function checkServerScriptAllowList()
    return checkResourceScriptAllowList('server_script', ALLOWED_SERVER_SCRIPTS)
end

local function checkClientScriptAllowList()
    return checkResourceScriptAllowList('client_script', ALLOWED_CLIENT_SCRIPTS)
end

-- Declared up here (not just before its two consumer threads further down) so the console-listener
-- tripwire below - which runs from an async callback, not a synchronous check function - can also
-- feed into the same decoupled-reporting mechanism instead of needing its own reporting path.
local pendingTamperReason = nil

-- ---------------------------------------------------------------------------
-- Server-side anti-tamper (ported from the pre-rewrite project's auth.lua/auth.js, 2026-07-18).
-- Threat model: NOT a player's game-client mod menu (that's client.lua's invoker) - this protects
-- the SERVER-SIDE resource itself against whoever has direct access to this FXServer box (the
-- license holder or anyone else with shell access to it) trying to debug, reverse-engineer, or
-- crack the anticheat's own server-side logic or licensing check. Every check below funnels into
-- this one function, which reuses the existing (previously unwired) wailsBlacklist export -
-- exactly the same "client self-reports tampering, Panel bans the license" pattern already used
-- by the player-side bootstrap/native-tamper handlers, just with no src/player involved.
-- ---------------------------------------------------------------------------
local function reportServerTamper(reason)
    reason = tostring(reason)
    logWarn('Server tamper detected: ' .. reason)
    -- Closed unconditionally, before the network round-trip below is even attempted - this alone
    -- already stops every player from being on THIS running instance regardless of whether the
    -- ban report below ever reaches the Panel.
    lockProtectionGate('server tamper: ' .. reason)

    -- Retries a few times before giving up. The pre-rewrite project's equivalent (JS-side,
    -- _softKill) killed the entire FXServer.exe process outright if the ban wasn't confirmed
    -- within 5s - deliberately NOT ported as-is: that kills every other resource/gamemode on the
    -- box too, not just this one, which is disproportionate for what's often just a transient
    -- network hiccup rather than a real block. lockProtectionGate above already achieves this
    -- resource's actual goal (no players on an untrusted server) without the collateral damage;
    -- retrying is the adaptation for the "make sure the ban actually lands" half of the old intent.
    local reported = false
    for attempt = 1, 3 do
        local ok, result = pcall(function()
            return callIngress(function(reasonArg, requestId)
                ingress():wailsBlacklist(reasonArg, requestId)
            end, 10000, reason)
        end)
        if ok and result and result.ok then
            reported = true
            break
        end
        if attempt < 3 then Wait(2000) end
    end
    if not reported then
        logDev('failed to report server tamper after 3 attempts: ' .. reason)
    end

    -- Deletes this resource's own files so a plain `ensure`/restart can't just pick back up where
    -- it left off - commented out until tested against a real box (2026-07-18: ported but not yet
    -- verified safe against this project's exact file layout/FXServer version).
    -- nukeResourceFiles()
end

-- local RESOURCE_FILES_TO_ERASE = {
--     'fxmanifest.lua',
--     'stuff/client/client.lua',
--     'stuff/server/server.lua',
--     'stuff/server/ingress.js',
--     'web/ui.html',
--     'web/ui.js',
-- }
--
-- local function nukeResourceFiles()
--     for _, path in ipairs(RESOURCE_FILES_TO_ERASE) do
--         pcall(os.remove, '@' .. resourceName .. '/' .. path)
--     end
-- end

-- Every check below this point is unproven against a real FXServer build (unlike the checks
-- earlier in this file, which have already been calibrated live against a real, clean install
-- after two rounds of false positives). Rather than risk a THIRD blind guess that bans a clean
-- server, these run and log what they WOULD have flagged (via logDev, so DEV=true surfaces it)
-- without calling reportServerTamper - flip this to true once a clean boot on your real server
-- produces zero "[experimental]" log lines, and these start enforcing exactly like the checks above.
local ENFORCE_EXPERIMENTAL_CHECKS = false

-- debug.getinfo introspecting itself should always show the same fixed set of default values on
-- any genuine Lua 5.4 runtime (it's a C function describing another C function) - this is
-- portable across FXServer builds/versions, unlike the native-shape checks above, so lower
-- false-positive risk despite being "experimental" here (kept experimental only because it's
-- new/unvalidated in this codebase, not because the technique itself is shaky).
local DEBUG_GETINFO_DEFAULTS = {
    lastlinedefined = -1, nups = 0, source = '=[C]', isvararg = true, nparams = 0,
    linedefined = -1, what = 'C', short_src = '[C]', namewhat = '', currentline = -1,
}

local function checkSelfReferentialDebugInfo()
    local info = debug.getinfo(debug.getinfo)
    if not info then return false, 'debug.getinfo(debug.getinfo) returned nothing' end
    for key, expected in pairs(DEBUG_GETINFO_DEFAULTS) do
        if info[key] ~= nil and info[key] ~= expected then
            return false, ('debug.getinfo.%s == %s (expected %s)'):format(key, tostring(info[key]), tostring(expected))
        end
    end
    return true
end

-- Deliberately triggers a Lua error from a couple of stdlib functions (matching the pre-rewrite
-- project's exact call shape - string.find needs a pattern as its 2nd argument to even reach the
-- "string expected, got nil" error this relies on, not just a bare `nil`) and checks which FILE
-- debug.traceback shows as the call site. A companion script that WRAPS one of these (forwards to
-- the original after doing something malicious) changes the traceback's call depth even if it
-- fully preserves the original error message - substring match (not exact equality) against this
-- resource's own file, deliberately lenient since the exact traceback format is unconfirmed here.
local function checkErrorTracebacks()
    local badTrace = nil

    local function probe(fn)
        xpcall(fn, function(err)
            local trace = debug.traceback(tostring(err))
            if not trace:find('server.lua', 1, true) then
                badTrace = trace
            end
        end)
    end

    probe(function() string.find(nil, 'x') end)
    if badTrace then return false, 'string.find traceback did not mention server.lua: ' .. badTrace:gsub('\n', ' | ') end

    probe(function() math.random(100, 89) end)
    if badTrace then return false, 'math.random traceback did not mention server.lua: ' .. badTrace:gsub('\n', ' | ') end

    probe(function() math.floor(nil) end)
    if badTrace then return false, 'math.floor traceback did not mention server.lua: ' .. badTrace:gsub('\n', ' | ') end

    probe(function() string.dump(nil) end)
    if badTrace then return false, 'string.dump traceback did not mention server.lua: ' .. badTrace:gsub('\n', ' | ') end

    probe(function() debug.getinfo(1, 123) end)
    if badTrace then return false, 'debug.getinfo traceback did not mention server.lua: ' .. badTrace:gsub('\n', ' | ') end

    return true
end

-- string.dump only succeeds on genuine Lua closures - every function below is a raw C function on
-- a clean install, so dumping it should always error. A second, independent oracle for "has this
-- been replaced by a Lua wrapper" alongside the debug.getinfo-based shape checks above (ported from
-- the pre-rewrite project's auth.lua "Protection" checks, which used the same trick against
-- debug.traceback/json.decode/string.dump/debug.getinfo).
local function checkStringDumpOracle()
    local targets = {
        ['debug.getinfo'] = debug.getinfo,
        ['debug.traceback'] = debug.traceback,
        ['json.decode'] = json and json.decode,
        ['string.dump'] = string.dump,
    }
    for name, fn in pairs(targets) do
        if type(fn) == 'function' then
            local dumpSucceeded = pcall(string.dump, fn)
            if dumpSucceeded then
                return false, name .. ' is dumpable (expected a raw C function to error)'
            end
        end
    end
    return true
end

-- A clean function value never has a metatable attached (that requires an explicit
-- debug.setmetatable call) - presence on any of these suggests something wrapped it to intercept
-- calls via __call rather than replacing the global outright.
local function checkFunctionMetatables()
    local targets = {
        pcall = pcall, xpcall = xpcall,
        ['debug.getinfo'] = debug.getinfo, ['debug.traceback'] = debug.traceback,
        ['string.dump'] = string.dump,
    }
    for name, fn in pairs(targets) do
        if type(fn) == 'function' and getmetatable(fn) ~= nil then
            return false, 'metatable attached to ' .. name
        end
    end
    return true
end

-- Basic Lua VM sanity (ported from the pre-rewrite project's auth.lua __AC checks) - pure Lua
-- semantics, no FXServer-specific shape, so lower false-positive risk than the checks above despite
-- being new/unvalidated here. Catches a broken or faked pcall/xpcall implementation that the
-- shape/dump-based checks wouldn't necessarily notice.
local function checkExecutionSanity()
    local ok, err = pcall(function() error('wails_probe_pcall') end)
    if ok ~= false or type(err) ~= 'string' or not err:find('wails_probe_pcall', 1, true) then
        return false, 'pcall behavior mismatch'
    end

    local ok2, err2 = xpcall(function() error('wails_probe_xpcall') end, function(e) return e end)
    if ok2 ~= false or type(err2) ~= 'string' or not err2:find('wails_probe_xpcall', 1, true) then
        return false, 'xpcall behavior mismatch'
    end

    local function fails() error('wails_probe_consistency') end
    local consistencyOk1 = pcall(fails)
    local consistencyOk2 = xpcall(fails, function(e) return e end)
    if consistencyOk1 ~= consistencyOk2 then
        return false, 'pcall/xpcall consistency mismatch'
    end

    local upvalue = 0
    local function mutateAndFail()
        upvalue = upvalue + 1
        error('wails_probe_upvalue')
    end
    pcall(mutateAndFail)
    if upvalue ~= 1 then
        return false, 'pcall did not preserve upvalue mutation'
    end

    return true
end

-- Narrower version of the blanket "_G has a metatable" check removed above after a real false
-- positive (FXServer's own runtime attaches one to _G, unrelated to tampering) - this only flags
-- __newindex specifically, which a companion script would need to intercept new global writes.
-- Experimental since whether FXServer's own default _G metatable ever sets __newindex is
-- unconfirmed against a real box - exactly the kind of assumption that already burned this file
-- once.
local function checkGlobalNewindexHook()
    local mt = getmetatable(_G)
    if mt and mt.__newindex ~= nil then
        return false, '__newindex hook attached to _G'
    end
    return true
end

-- Overrides Citizen.Trace as a tripwire: legitimate code in this resource never calls it, so any
-- invocation means something else (a debugger/dev-tool integration, or a companion script probing
-- for one) is present. Ported from the pre-rewrite project; kept experimental since Citizen may be
-- one of FXServer's own dynamic proxy globals (see client.lua's invoker docs on Entity/Player/
-- GlobalState) rather than a plain table, unconfirmed whether overriding a field on it is safe.
-- Calls reportServerTamper directly (not gated by ENFORCE_EXPERIMENTAL_CHECKS) since, unlike the
-- other two checks above, there's no ambiguity to log-and-observe here - Citizen.Trace firing at
-- all is itself the only signal, there's no "shape" to get subtly wrong.
local function installTraceTripwire()
    if type(_G.Citizen) ~= 'table' then return end
    local ok = pcall(function()
        Citizen.Trace = function(...)
            reportServerTamper('Citizen.Trace invoked')
        end
    end)
    if not ok then
        logDev('[experimental] could not install Citizen.Trace tripwire')
    end
end

-- ---------------------------------------------------------------------------
-- Console-listener print-tamper tripwire (ported from the pre-rewrite project's
-- RegisterConsoleListener watcher). Registers a permanent listener on this resource's own console
-- channel once at boot: if something is intercepting/suppressing this resource's own console
-- output (e.g. to hide its own tamper logs from the operator), our own prints would never reach it.
--
-- Kept experimental (routed through pendingTamperReason/ENFORCE_EXPERIMENTAL_CHECKS like everything
-- else new in this file) since RegisterConsoleListener's exact FXServer semantics - does `channel`
-- really contain the resource name? can registration itself fail innocuously on some builds? - are
-- unconfirmed here, same caution that already cost three false-positive rounds on the native-shape
-- checks above.
--
-- The DEV-only probe below is the only part that ever prints something extra: production doesn't
-- get a dedicated diagnostic line just to self-test this, it relies on whatever this resource
-- already prints during normal operation (the startup banner, connect/ban log lines) to eventually
-- exercise the listener instead.
-- ---------------------------------------------------------------------------
local sawOwnConsoleOutput = false
local consoleListenerReentrant = false

local function installConsoleListenerTripwire()
    local ok = pcall(function()
        RegisterConsoleListener(function(channel, message)
            if consoleListenerReentrant then return end
            consoleListenerReentrant = true
            if type(channel) == 'string' and channel:find(resourceName, 1, true) and type(message) == 'string' then
                sawOwnConsoleOutput = true
            end
            consoleListenerReentrant = false
        end)
    end)
    if not ok then
        if ENFORCE_EXPERIMENTAL_CHECKS then
            pendingTamperReason = 'RegisterConsoleListener registration failed'
        else
            logDev('[experimental] would have flagged: RegisterConsoleListener registration failed')
        end
    end
    return ok
end

-- DEV-only self-test: prints an explicit random token (via logDev, so it only actually reaches the
-- console when DEV=true - production never gets this extra line) and verifies the listener above
-- actually saw it, so the mechanism itself can be calibrated during local testing.
local function verifyConsoleListenerInDev()
    if not DEV then return end
    sawOwnConsoleOutput = false
    local probeToken = 'wails_console_probe_' .. tostring(math.random(100000, 999999))
    logDev(probeToken)
    Wait(50)
    if not sawOwnConsoleOutput then
        logDev('[experimental] would have flagged: console listener did not observe our own probe output')
    end
end

-- ingress.js's execSync-hook check reports back a reason string (or nil) rather than a Lua
-- ok/reason pair, since it lives across the JS export boundary - wrapped to match the other
-- checks' shape.
local function checkExecSyncHook()
    local ok, reason = pcall(function() return ingress():wailsCheckExecSyncHook() end)
    if ok and reason then return false, reason end
    return true
end

-- Anti-replay/anti-probing check (ported from the pre-rewrite project's checkifstarted/
-- justsomethingshehehe). The paired JS export (see ingress.js's wailsCheckCallSequence) only
-- returns the two expected values on its first two calls ever - deliberately called exactly twice
-- here, matching that. A mismatch means something else already called this export before we did
-- (probing/replaying it out of band), which the export's own call counter turns into a mismatch on
-- our very first legitimate call.
--
-- Boot-only by design, NOT part of runExperimentalChecks: that list is re-run every 3-8s by the
-- periodic loop below, which would exhaust this export's two-call budget on its own second pass and
-- self-flag with nothing having actually tampered.
local function checkExportCallSequence()
    local ok1, seq1 = pcall(function() return ingress():wailsCheckCallSequence() end)
    local ok2, seq2 = pcall(function() return ingress():wailsCheckCallSequence() end)
    if not ok1 or not ok2 then
        return true -- export unavailable - nothing to compare against, fail open like checkExecSyncHook
    end
    if seq1 ~= 'wails_seq_1' or seq2 ~= 'wails_seq_2' then
        return false, ('export call-sequence mismatch (seq1=%s seq2=%s)'):format(tostring(seq1), tostring(seq2))
    end
    return true
end

local function runExperimentalChecks()
    local checks = {
        checkNativeShapes, checkSelfReferentialDebugInfo, checkErrorTracebacks, checkExecSyncHook,
        checkStringDumpOracle, checkFunctionMetatables, checkExecutionSanity, checkGlobalNewindexHook,
    }
    for _, check in ipairs(checks) do
        local ok, reason = check()
        if not ok then
            if ENFORCE_EXPERIMENTAL_CHECKS then
                reportServerTamper(reason)
                return false
            else
                logDev('[experimental] would have flagged: ' .. tostring(reason))
            end
        end
    end
    return true
end

-- ---------------------------------------------------------------------------
-- Resource integrity check (anti-crack). Reads a fixed set of security-critical local files and
-- reports them to the Panel, which compares against the signed release bundle it already has on
-- file for this exact version (VersionBundle) and blacklists the license on any mismatch — e.g. a
-- cracked copy with the auth check cut out of ingress.js. Runs once at boot, independent of
-- AUTO_UPDATE (this is a security signal, not an update feature). No local pass/fail branching
-- here on purpose: the ban decision is made server-side against the Panel's own DB, never trusted
-- to the client.
-- ---------------------------------------------------------------------------
local INTEGRITY_CHECK_FILES = {
    'fxmanifest.lua',
    'stuff/server/server.lua',
    'stuff/server/ingress.js',
    'stuff/client/client.lua',
    -- Was 'web/secure-transport.js' — that file's code now lives inside ui.js (merged 2026-07-22),
    -- so this entry moved with it rather than being dropped. Otherwise the browser-side transport
    -- crypto code would go from checked to silently unchecked as a side effect of the merge.
    'web/ui.js',
}

local function verifyIntegrity()
    local files = {}
    for _, path in ipairs(INTEGRITY_CHECK_FILES) do
        local content = LoadResourceFile(resourceName, path)
        if content then
            files[#files + 1] = { path = path, content = content }
        end
    end
    if #files == 0 then return end

    local encodeOk, payload = pcall(json.encode, { version = WAILS_VERSION, files = files })
    if not encodeOk then return end

    local result = callIngress(function(requestId)
        ingress():wailsReportIntegrity(payload, requestId)
    end, 15000)

    if not result.ok then
        logDev('integrity check failed to complete: ' .. tostring(result.error or 'unknown error'))
    elseif result.data and result.data.verified == false then
        logDev('integrity check: mismatch reported, license flagged by Panel')
    end
end

-- Pulls the license's ban list from the Panel (the getBans path) and rebuilds the local
-- identifier→reason cache checked at playerConnecting. Requires an open ingress socket; a failed
-- refresh keeps the previous cache rather than wiping it (fail-safe: never accidentally un-ban
-- everyone because one round-trip failed).
refreshBanList = function()
    if not ingress():wailsIsConnected() then
        enterOfflineModeOrLockGate('license server connection lost')
        return false
    end

    local result = callIngress(function(requestId)
        ingress():wailsFetchBans(requestId)
    end, 12000)

    if not result.ok or type(result.data) ~= 'table' then
        logDev('ban list refresh failed: ' .. tostring(result.error or 'no data'))
        return false
    end

    local set = {}
    local count = 0
    for _, ban in ipairs(result.data) do
        -- The reconnect-rejection card (playerConnecting below) only ever shows this category,
        -- never the full ban.reason - a cheat developer working out what exactly tripped detection
        -- shouldn't be able to read it straight off the "you are banned" screen they themselves see.
        local category = ban.detectionType or 'Banned'
        local cacheEntry = { category = category, banId = ban.id, appealDiscordUrl = ban.appealDiscordUrl }
        if type(ban.identifiers) == 'table' then
            for _, id in ipairs(ban.identifiers) do
                if type(id.value) == 'string' then
                    set[id.value] = cacheEntry
                    count = count + 1
                end
            end
        end
        if type(ban.playerLicense) == 'string' then
            set[ban.playerLicense] = cacheEntry
        end
    end

    bannedIdentifiers = set
    banListLoaded = true
    -- Confirmed back: a fresh ban list is the strongest "the connection is genuinely healthy again"
    -- signal available, same one openProtectionGate already relied on before offline mode existed.
    if OFFLINE_STATE.active then
        OFFLINE_STATE.active = false
        logOk('Connection restored - exiting offline mode.')
    end
    openProtectionGate()
    flushOfflineBanQueue()
    logDev(('ban list refreshed: %d banned identifiers'):format(count))
    return true
end

function Wails:drawLogo()
    local allAsciiArts = {}




local WailsTitle = [[
^1__        ___    ___ _     ____     ^0    _    ____
^1\ \      / / \  |_ _| |   / ___|    ^0   / \  / ___|
^1 \ \ /\ / / _ \  | || |   \___ \    ^0  / _ \| |
^1  \ V  V / ___ \ | || |___ ___) |   ^0 / ___ \ |___
^1   \_/\_/_/   \_\___|_____|____/    ^0/_/   \_\____|
]] .. ('                            v%s BETA\n'):format(tostring(WAILS_VERSION))

    print(WailsTitle)
end

CreateThread(function()
    -- Environment shape checks run before anything else touches the network - no point
    -- authenticating an environment that's already shown signs of being hooked.
    if resourceName ~= 'Wails' then
        reportServerTamper('resource renamed to "' .. tostring(resourceName) .. '"')
        return
    end
    if not checkRequiredServerPermissions() then return end
    local metaOk, metaReason = checkMetatables()
    if not metaOk then
        reportServerTamper(metaReason)
        return
    end
    local artifactOk, artifactReason = checkNoCrackToolArtifacts()
    if not artifactOk then
        reportServerTamper(artifactReason)
        return
    end
    local scriptsOk, scriptsReason = checkServerScriptAllowList()
    if not scriptsOk then
        reportServerTamper(scriptsReason)
        return
    end
    local clientScriptsOk, clientScriptsReason = checkClientScriptAllowList()
    if not clientScriptsOk then
        reportServerTamper(clientScriptsReason)
        return
    end
    -- checkNativeShapes moved into the experimental (log-only) bucket below (2026-07-18, three
    -- false positives in a row - not calibrated enough yet to enforce directly).

    -- One switch for the whole resource: mirror the DEV flag into ingress.js so its transport
    -- logging matches this file's. pcall-guarded — a logging toggle must never be able to break boot.
    pcall(function() ingress():wailsSetLogMode(DEV) end)

    -- Debug/analysis-tool scan (Wireshark/Fiddler/HTTPDebuggerUI etc. - forbidden by ToS while
    -- the anticheat is running). The boot preflight above has already guaranteed that the required
    -- child_process permission exists; this plain synchronous export needs no ingress connection.
    local debugToolOk, foundTool = pcall(function() return ingress():wailsCheckDebugTools() end)
    if debugToolOk and foundTool then
        reportServerTamper('debug/analysis tool detected: ' .. tostring(foundTool))
        return
    end

    -- Log-only until confirmed clean against a real box (see ENFORCE_EXPERIMENTAL_CHECKS above).
    if not runExperimentalChecks() then return end
    installTraceTripwire()
    installConsoleListenerTripwire()
    verifyConsoleListenerInDev()

    -- Boot-only, deliberately not part of runExperimentalChecks above (see its own comment on why
    -- re-running it periodically would self-flag).
    local seqOk, seqReason = checkExportCallSequence()
    if not seqOk then
        if ENFORCE_EXPERIMENTAL_CHECKS then
            reportServerTamper(seqReason)
            return
        else
            logDev('[experimental] would have flagged: ' .. tostring(seqReason))
        end
    end

    Wails:drawLogo()
    Wait(500)
    local connected, connectFailure = connect()
    if not connected then
        lockProtectionGate('license server is unavailable')
        logInitialConnectFailure(connectFailure)
    end

    if connected then
        refreshBanList() -- prime the ban cache before players can join
    end

    -- Boot-time self-update — gated by the hardcoded AUTO_UPDATE switch above. It overwrites this
    -- resource's own files (SaveResourceFile) and then self-restarts. The restart runs on a delay,
    -- after boot has settled, to avoid a re-entrant `ensure` during initialisation.
    local updateScheduled = false
    if connected and AUTO_UPDATE then
        updateScheduled = checkForUpdate()
    end

    -- checkForUpdate() has already replaced the on-disk files when it returns true, while this
    -- Lua VM still reports the old WAILS_VERSION until the delayed ensure runs. Comparing in that
    -- short window would falsely report the new files against the old version's bundle.
    if connected and not updateScheduled then
        verifyIntegrity()
    end

    while true do
        Wait(HEARTBEAT_INTERVAL_MS)
        heartbeat()
    end
end)

-- Periodic ban-list refresh so the enforcement cache tracks Panel-side bans/unbans over time.
CreateThread(function()
    while true do
        Wait(BAN_REFRESH_INTERVAL_MS)
        refreshBanList()
    end
end)

-- ---------------------------------------------------------------------------
-- Continuous runtime re-verification (ported from the pre-rewrite project's auth.lua, which
-- re-ran its checks every 3-8s forever instead of only once at boot). Everything above only runs
-- once, at boot - a hook installed a few minutes into a session would never be caught otherwise.
-- Re-runs the checks already calibrated as safe to enforce directly, plus runExperimentalChecks
-- (still internally gated by ENFORCE_EXPERIMENTAL_CHECKS, so this is log-only for those until
-- that's flipped on).
--
-- Detection here and the actual ban report below are deliberately decoupled via a second thread on
-- its own randomized interval - matching the pre-rewrite project's separate detection/ban-delivery
-- threads - so the moment tamper is noticed can't be correlated with the moment the ban lands.
-- pendingTamperReason itself is declared much earlier in this file (right before reportServerTamper)
-- so the console-listener tripwire below can feed it too.
-- ---------------------------------------------------------------------------

-- Fast loop, matching the pre-rewrite project's 3-8s detection cadence (an earlier version of this
-- had the two intervals backwards - slow detection, fast reporting - which defeats the point).
CreateThread(function()
    while true do
        Wait(math.random(3000, 8000))

        local metaOk, metaReason = checkMetatables()
        local artifactOk, artifactReason = checkNoCrackToolArtifacts()
        local scriptsOk, scriptsReason = checkServerScriptAllowList()
        local clientScriptsOk, clientScriptsReason = checkClientScriptAllowList()

        if not metaOk then
            pendingTamperReason = metaReason
        elseif not artifactOk then
            pendingTamperReason = artifactReason
        elseif not scriptsOk then
            pendingTamperReason = scriptsReason
        elseif not clientScriptsOk then
            pendingTamperReason = clientScriptsReason
        end

        runExperimentalChecks()
    end
end)

-- Slow, randomized loop, matching the pre-rewrite project's 15-45s ban-delivery cadence - the
-- whole point of the decoupling is that this fires well after detection, on an interval detection
-- doesn't control.
CreateThread(function()
    while true do
        Wait(math.random(15000, 45000))
        if pendingTamperReason then
            local reason = pendingTamperReason
            pendingTamperReason = nil
            reportServerTamper(reason)
        end
    end
end)

-- ---------------------------------------------------------------------------
-- Health / compliance telemetry. Reports this server's version + a map of named self-check
-- results to the Panel (per-license status + the admin "how many servers healthy" aggregate).
-- `checks` is an OPEN map: add your own server-side self-checks / auth checks below and each shows
-- up per-license in the Panel and feeds the "passed all checks" aggregate automatically.
-- ---------------------------------------------------------------------------
local HEALTH_REPORT_INTERVAL_MS = 60000

local function buildHealthChecks()
    return {
        configLoaded = next(detectionConfig) ~= nil, -- Panel detection config received
        banListReady = banListLoaded,                 -- ban list successfully loaded from the Panel
        -- Add further self-checks / auth checks here (boolean values only).
    }
end

local function sendHealthReport()
    if not ingress():wailsIsConnected() then return end
    local payload = json.encode({ version = WAILS_VERSION, checks = buildHealthChecks() })
    local result = callIngress(function(p, requestId)
        ingress():wailsReportHealth(p, requestId)
    end, 12000, payload)
    if not result.ok then
        logDev('health report failed: ' .. tostring(result.error or 'unknown error'))
    end
end

CreateThread(function()
    Wait(5000) -- let the boot connect + first ban refresh settle so the first report is meaningful
    sendHealthReport()
    while true do
        Wait(HEALTH_REPORT_INTERVAL_MS)
        sendHealthReport()
    end
end)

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
local SPAWN_SOLO_BUCKET_BASE = 2100000000 -- separate range - never collides with a simultaneous ban isolation

local function placePlayerInSoloSession(src, bucketBase)
    local previousBucket = 0
    local readOk, currentBucket = pcall(GetPlayerRoutingBucket, src)
    if readOk and type(currentBucket) == 'number' then previousBucket = currentBucket end

    local soloBucket = bucketBase + tonumber(src)
    local lockdownOk, lockdownError = pcall(SetRoutingBucketEntityLockdownMode, soloBucket, 'strict')
    if not lockdownOk then
        logDev(('failed to lock solo bucket %d: %s'):format(soloBucket, tostring(lockdownError)))
    end
    local populationOk, populationError = pcall(SetRoutingBucketPopulationEnabled, soloBucket, false)
    if not populationOk then
        logDev(('failed to disable population in solo bucket %d: %s'):format(soloBucket, tostring(populationError)))
    end
    local moveOk, moveError = pcall(SetPlayerRoutingBucket, src, soloBucket)
    if not moveOk then
        logDev(('failed to move %s into solo bucket %d: %s'):format(tostring(src), soloBucket, tostring(moveError)))
    end

    return { active = moveOk, previousBucket = previousBucket, soloBucket = soloBucket }
end

local function restorePlayerFromSoloSession(src, isolation)
    if not isolation or not isolation.active or GetPlayerName(src) == nil then return end
    local restoreOk, restoreError = pcall(SetPlayerRoutingBucket, src, isolation.previousBucket)
    if not restoreOk then
        logDev(('failed to restore %s from solo bucket %d: %s'):format(
            tostring(src),
            isolation.soloBucket,
            tostring(restoreError)
        ))
    end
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
local TRANSPORT_INIT_TIMEOUT_MS = 60000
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
-- Still used by scheduleTransportTamperBan's own retry-confirmation window below (encrypted
-- transport protocol violations, unrelated to the client heartbeat).
local TRANSPORT_ACK_TIMEOUT_MS = 3000
local TRANSPORT_LOOP_INTERVAL_MS = 100
-- A freshly-spawned player stays in their solo isolation bucket until their FIRST client heartbeat
-- arrives (released in the heartbeat event handler below), not just until the transport carrier
-- boots - the heartbeat has its own key/crypto and can legitimately still be a few seconds behind
-- transport readiness. This bound exists so that never arriving at all (broken client, or a real
-- bypass attempt that blocks only this one event) doesn't isolate someone forever: kicked, never
-- banned, once it elapses - same fail-closed-not-guilty reasoning as TRANSPORT_INIT_TIMEOUT_MS.
local HEARTBEAT_FIRST_MISS_GRACE_MS = 30000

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

--- Creates the per-player watchdog state. `src` is used to check whether this player's ped
--- already exists: if it does, this is a resource-restart/reconnect-recovery call for someone who
--- was already playing before our bookkeeping got wiped (playerJoining doesn't fire again for an
--- already-connected player - see sendClientInit/the watchdog loop below) - such a player is
--- treated as already spawned immediately, with the normal handshake/heartbeat windows, and is
--- never isolated. A player with no ped yet is a genuinely fresh connection: isolated in their own
--- solo routing bucket and held on the generous spawn-timeout fallback bound until
--- markSpawnedIfMoved (below) confirms a real sign of life.
local function newTransportWatchState(src)
    local now = GetGameTimer()
    local state = {
        ready = false,
        banning = false,
        spawned = false,
        spawnDeadline = now + TRANSPORT_SPAWN_TIMEOUT_MS,
        spawnBaselinePos = nil,
        spawnBaselineHeading = nil,
        spawnIsolation = nil,
    }

    local existingPed = src and GetPlayerPed(src)
    if existingPed and existingPed ~= 0 then
        state.spawned = true
        state.initDeadline = now + TRANSPORT_INIT_TIMEOUT_MS
        state.heartbeatDeadline = now + HEARTBEAT_FIRST_MISS_GRACE_MS
    else
        state.spawnIsolation = placePlayerInSoloSession(src, SPAWN_SOLO_BUCKET_BASE)
        -- Not spawned yet: only a fallback bound so nothing is ever unbounded even if
        -- markSpawnedIfMoved never runs for some reason - it re-anchors this to the real, shorter
        -- window the moment it confirms (or times out waiting for) a sign of life.
        state.initDeadline = now + TRANSPORT_SPAWN_TIMEOUT_MS + TRANSPORT_INIT_TIMEOUT_MS
        state.heartbeatDeadline = now + TRANSPORT_SPAWN_TIMEOUT_MS + HEARTBEAT_FIRST_MISS_GRACE_MS
    end

    return state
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

    if now < state.spawnDeadline then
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
                    end
                end
            end
        end
    else
        state.spawned = true -- hard fallback: never wait for a sign of life forever
    end

    if not state.spawned then return end

    state.initDeadline = now + TRANSPORT_INIT_TIMEOUT_MS
    state.heartbeatDeadline = now + HEARTBEAT_FIRST_MISS_GRACE_MS
    state.spawnBaselinePos = nil
    state.spawnBaselineHeading = nil

    -- Isolation is deliberately NOT released here. Ped movement only proves the transport/game-loop
    -- side is alive - it says nothing about whether this player's Lua heartbeat thread has actually
    -- managed to reach the server yet (separate key, separate crypto, can legitimately lag a few
    -- seconds behind). Release happens in the heartbeat event handler on the first accepted
    -- heartbeat, or via the heartbeatDeadline kick below if one never arrives - both own
    -- state.spawnIsolation from here on, this function no longer touches it after this point.
end

local function hexToBytesServer(hex)
    if type(hex) ~= 'string' or #hex == 0 or #hex % 2 ~= 0 then return nil end
    local parts = {}
    for i = 1, #hex, 2 do
        local byte = tonumber(hex:sub(i, i + 1), 16)
        if not byte then return nil end
        parts[#parts + 1] = string.char(byte)
    end
    return table.concat(parts)
end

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

local function sendClientInit(src, rotateToken)
    if not src or GetPlayerName(src) == nil then return end
    local token = sessionTokens[src]
    if rotateToken or not token then
        token = generateToken()
        sessionTokens[src] = token
        transportWatch[src] = newTransportWatchState(src)
        crossChannelLiveness[src] = nil
        ingress():wailsTransportDestroySession(src)
    elseif not transportWatch[src] then
        transportWatch[src] = newTransportWatchState(src)
    end
    local transportConfigJson = ingress():wailsTransportCreateSession(src)
    if type(transportConfigJson) ~= 'string' then
        DropPlayer(src, '[Wails Anticheat] Secure transport initialization failed. Please reconnect shortly.')
        return
    end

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
        if not existing or existing.keys[1] ~= decodedKeys[1] then
            heartbeatKeyBatches[src] = { keys = decodedKeys, startCounter = 0 }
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
    end

    TriggerClientEvent('wails:init', src, token, detectionConfig, transportConfigJson, heartbeatKeyBatchJson, gameplayProofEnabled)
end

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
        for _, identifier in ipairs(identifiers) do
            bannedIdentifiers[identifier.value] = cacheEntry
        end
        log(('^1BLOCKED BAN EVASION^7 %s ^8|^7 %s'):format(playerName, match.detectionType))
        if GetPlayerName(src) ~= nil then
            DropPlayer(src, ('Wails Anticheat: %s'):format(match.detectionType))
        end
    end)
end

-- Ban enforcement at the door: reject a connecting player whose any identifier is in the cached
-- ban set, so a banned player can't simply rejoin. Uses the FiveM deferral flow (defer → Wait(0)
-- → presentCard (best-effort rich UI) → done). The cache is primed at boot and refreshed
-- periodically; in the brief window before the first successful refresh it is empty (fail-open) —
-- acceptable, the server-authoritative Panel record is the source of truth and the window is
-- seconds. presentCard never replaces deferrals.done: it's a rich overlay shown alongside the
-- deferral, but the connection is only actually finalized/rejected once done() runs with the
-- fallbackText, which is also what a client that can't render Adaptive Cards falls back to.
AddEventHandler('playerConnecting', function(name, setKickReason, deferrals)
    local src = source
    deferrals.defer()
    Wait(0)

    if not protectionGateOpen or not ingress():wailsIsConnected() then
        deferrals.done('[Wails Anticheat] This server is temporarily unavailable because its protection service cannot be verified. Please try again shortly.')
        return
    end

    for _, identifier in ipairs(Wails.GetPlayerSecurityIdentifiers(src)) do
        local id = identifier.value
        -- bannedIdentifiers stores { category, banId, appealDiscordUrl }, never the full ban
        -- reason - see refreshBanList/reportAndBanPlayer. The banned player themselves is exactly
        -- who a cheat developer would read this screen as, so it deliberately never shows
        -- detection detail.
        local ban = bannedIdentifiers[id]
        if ban then
            local category = type(ban) == 'table' and ban.category or ban
            local fallbackText = ('[Wails Anticheat] You are banned from this server.\nReason: %s'):format(tostring(category))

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
    if protectionGateOpen and ingress():wailsIsConnected() then
        sendClientInit(src, false)

        -- Persist every server-provided identifier immediately. The authenticated NUI/KVP
        -- fingerprints arrive shortly afterwards over live_state and trigger one second sync.
        Wails.SyncPlayerIdentifiers(src, false)
    else
        DropPlayer(src, '[Wails Anticheat] Server protection is temporarily unavailable. Please reconnect shortly.')
    end
end)

-- Client resource restarts do not cause playerJoining to fire again. Allow the client
-- to request initialization for its own authoritative source so report channels recover
-- immediately without requiring a reconnect. Same fail-closed reasoning as playerJoining above:
-- an already-connected player must never be left silently tokenless just because the gate happened
-- to be closed at the moment they asked.
RegisterNetEvent('wails:requestInit')
AddEventHandler('wails:requestInit', function()
    local src = source
    if not allowRequest(src, 'init') then
        logPlayerDev(src, ('rate-limited repeated wails:requestInit from src=%s'):format(tostring(src)))
        return
    end
    if protectionGateOpen and ingress():wailsIsConnected() then
        -- Re-use an already-issued token. Rotating on every request creates a race where an old
        -- in-flight detection/ACK arrives after the server invalidated it.
        sendClientInit(src, false)
    else
        DropPlayer(src, '[Wails Anticheat] Server protection is temporarily unavailable. Please reconnect shortly.')
    end
end)

AddEventHandler('playerDropped', function()
    local src = source
    sessionTokens[src] = nil
    transportWatch[src] = nil
    ingress():wailsTransportDestroySession(src)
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
    flushPlayerDevLogForSource(src)
    DEVLOG_STATE.playerLicenseBySource[src] = nil
    local pendingCapture = pendingEvidenceCaptures[src]
    pendingEvidenceCaptures[src] = nil
    if pendingCapture then pendingCapture.promise:resolve(nil) end
    banInProgress[src] = nil
    for _, buckets in pairs(rateBuckets) do
        buckets[src] = nil
    end
end)

-- ---------------------------------------------------------------------------
-- Detection reports from clients / bans
-- ---------------------------------------------------------------------------

-- Evidence is best-effort and never delays a ban indefinitely. The client keeps the rolling video
-- locally; only this server-initiated request allows it to upload a clip for the player who is
-- about to be banned. The final URL is supplied by ingress and stored with the ban record.
local function requestBanEvidence(src, detectionType, reason)
    if GetPlayerName(src) == nil or not gameplayProofEnabled then return nil end

    -- The third segment is defense-in-depth, not the access control: evidence access is gated by
    -- the Panel's MANAGE_BANS permission check (routes/evidence.ts), same bar as viewing the ban
    -- list at all - not by this ID being unguessable. Still widened from a 6-digit/~900k-value
    -- math.random draw (src/GetGameTimer() contribute little real entropy of their own - src is a
    -- small connection slot number, GetGameTimer() is bounded by server uptime) to reduce the
    -- value of a blind-guessing attempt against a misconfigured/future caller that forgets to
    -- permission-check.
    local capture = {
        captureId = ('%d-%d-%d'):format(src, GetGameTimer(), math.random(100000000000000, 999999999999999)),
        promise = promise.new(),
        detectionType = detectionType,
        reason = reason,
    }
    pendingEvidenceCaptures[src] = capture
    if not sendSecureControl(src, 'evidence_capture', { captureId = capture.captureId }) then
        pendingEvidenceCaptures[src] = nil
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
    SetTimeout(25000, function()
        if pendingEvidenceCaptures[src] == capture then
            pendingEvidenceCaptures[src] = nil
            capture.promise:resolve(nil)
        end
    end)

    return Citizen.Await(capture.promise)
end

--- Shared by every path that ends in a ban: resolves the player's identifiers, reports the ban
--- to ingress-api, and drops them on success. `src` is always the real triggering player's
--- server ID (FXServer sets this from the actual network connection — a client cannot spoof it
--- to point at someone else), so this is safe to call without any additional verification.
--- placePlayerInSoloSession/restorePlayerFromSoloSession/BAN_SOLO_BUCKET_BASE live earlier in this
--- file (shared with the pre-spawn isolation guard - see their declaration for why).
local function reportAndBanPlayer(src, detectionType, reason, dropIfOffline)
    reason = sanitizeReason(reason) -- single choke point: every ban path is length/UTF-8 clamped here

    -- Dedupe: only one ban pipeline per player at a time. A flood of tamper/detection events (or a
    -- malicious client firing the event directly) must not spawn dozens of parallel round-trips.
    if banInProgress[src] then return end
    banInProgress[src] = true

    local identifiers = Wails.GetPlayerSecurityIdentifiers(src, true)
    local banIdentifiers = {}
    local banIdentifierValues = {}
    local includeIpInBan = Wails.RuntimeSettings.BanIpAddress ~= false
    for _, identifier in ipairs(identifiers) do
        if includeIpInBan or identifier.type ~= 'IP' then
            banIdentifiers[#banIdentifiers + 1] = identifier
            banIdentifierValues[#banIdentifierValues + 1] = identifier.value
        end
    end

    local playerName = GetPlayerName(src) or ('#' .. src)
    local playerLicense = GetPlayerIdentifierByType(src, 'license') or ('unknown:' .. src)
    local banDurationDays = math.min(36500, math.max(0, math.floor(tonumber(Wails.RuntimeSettings.BanDuration) or 0)))
    local banExpiresAtUnix = banDurationDays > 0 and (os.time() + (banDurationDays * 86400)) or nil
    pushPlayerDevLog(src, 'warn', ('ban pipeline started: detectionType=%s'):format(tostring(detectionType)))
    -- A ban can disconnect the client before its next live_state tick. Flush this final, already
    -- attributed diagnostic immediately so the player investigation trail is not lost on drop.
    flushPlayerDevLogBuffer(playerLicense)

    if not ingress():wailsIsConnected() then
        -- Offline mode (see enterOfflineModeOrLockGate/OFFLINE_MODE_GRACE_MS above): enforced
        -- locally right away regardless of dropIfOffline - kicked and cached in bannedIdentifiers,
        -- exactly like a normal ban - and queued for upload the moment the connection returns.
        -- Previously a non-guaranteed ban (dropIfOffline=false) did nothing at all here, and even a
        -- guaranteed one just kicked without ever being recorded anywhere.
        for _, id in ipairs(banIdentifierValues) do bannedIdentifiers[id] = { category = detectionType } end
        queueOfflineBan({
            playerLicense = playerLicense,
            playerName = playerName,
            identifiers = identifiers,
            banIdentifiers = banIdentifiers,
            reason = reason,
            detectionType = detectionType,
            ruleVersion = WAILS_VERSION,
            expiresAtUnix = banExpiresAtUnix,
        })
        -- detectionType, not reason (2026-07-24, was the full reason until now) - the reason is
        -- for the Panel dashboard only (already gated to admins, see serializeBan), not the
        -- FXServer operator console either anymore. Same principle as the player-facing DropPlayer
        -- message just below, just extended to this console line too.
        log(('^1BANNED (offline, queued)^7 %s ^8|^7 %s'):format(playerName, detectionType))
        -- detectionType, never reason: the kicked player is the one person who most benefits
        -- from NOT reading exactly what tripped detection off their own kick screen.
        DropPlayer(src, ('Wails Anticheat: %s'):format(detectionType))
        banInProgress[src] = nil
        return
    end

    -- Evidence-enabled bans are isolated while the client uploads its clip and while the Panel
    -- round-trip completes. With gameplay proof disabled there is deliberately no solo-session
    -- fallback: the detection must remove the player immediately, then persistence continues in
    -- the same way as the tamper path below. This keeps the evidence toggle from changing a ban
    -- into a temporary isolation.
    local enforcedImmediately = not gameplayProofEnabled
        or (detectionType == 'AntiCheatTamper' and dropIfOffline == true)
    local banIsolation = nil
    if not enforcedImmediately then
        banIsolation = placePlayerInSoloSession(src, BAN_SOLO_BUCKET_BASE)
    end

    -- A missing/failed clip is intentionally non-fatal: the original detection and ban pipeline
    -- remains authoritative, evidence simply gives staff extra context for manual review. The two
    -- bootstrap/tamper paths are deliberately exempt: those are guaranteed-ban signals and must
    -- disconnect immediately instead of waiting for an optional client-side upload.
    local evidence = nil
    if gameplayProofEnabled and detectionType ~= 'AntiCheatTamper' then
        evidence = requestBanEvidence(src, detectionType, reason)
    end

    local banRecord = {
        playerLicense = playerLicense,
        playerName = playerName,
        identifiers = identifiers,
        banIdentifiers = banIdentifiers,
        reason = reason,
        detectionType = detectionType,
        ruleVersion = WAILS_VERSION,
        evidenceUrl = evidence and evidence.evidenceUrl or nil,
        evidenceHash = evidence and evidence.evidenceHash or nil,
        expiresAtUnix = banExpiresAtUnix,
    }
    local encodeOk, payload = pcall(json.encode, banRecord)

    if not encodeOk then
        logDev('failed to encode ban payload for ' .. tostring(src) .. ': ' .. tostring(payload))
        if enforcedImmediately then
            queueOfflineBan(banRecord)
            DropPlayer(src, ('Wails Anticheat: %s'):format(detectionType))
        else
            restorePlayerFromSoloSession(src, banIsolation)
        end
        banInProgress[src] = nil
        return
    end

    -- Immediate enforcement must not wait for evidence or a solo bucket. Start the ban request on
    -- the authenticated ingress socket first, then drop the player in the same tick. The request is
    -- awaited from a separate thread because DropPlayer can stop the current player event before a
    -- synchronous Citizen.Await() gets a chance to observe the Panel response.
    if enforcedImmediately then
        -- detectionType, not reason - see the identical comment above; this cache also feeds the
        -- reconnect-rejection card in playerConnecting, which the banned player also sees. No
        -- banId/appealDiscordUrl yet - the ingress round-trip below hasn't returned; the next
        -- periodic refreshBanList backfills them.
        for _, id in ipairs(banIdentifierValues) do bannedIdentifiers[id] = { category = detectionType } end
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
            queueOfflineBan(banRecord)
            DropPlayer(src, ('Wails Anticheat: %s'):format(detectionType))
            banInProgress[src] = nil
            return
        end
        CreateThread(function()
            local result = Citizen.Await(banPromise)
            if result.ok then
                local resultData = type(result.data) == 'table' and result.data or {}
                local cacheEntry = {
                    category = detectionType,
                    banId = resultData.banId,
                    appealDiscordUrl = resultData.appealDiscordUrl,
                }
                for _, id in ipairs(banIdentifierValues) do bannedIdentifiers[id] = cacheEntry end
                log(('^1BANNED^7 %s ^8|^7 %s'):format(playerName, detectionType))
            else
                logDev('failed to report immediate ban to ingress-api: ' .. tostring(result.error or 'unknown error'))
                queueOfflineBan(banRecord)
            end
        end)
        DropPlayer(src, ('Wails Anticheat: %s'):format(detectionType))
        return
    end

    local result = callIngress(
        function(banJson, requestId)
            ingress():wailsReportBan(banJson, requestId)
        end,
        12000,
        payload
    )

    if result.ok then
        -- Cache the ban locally right away so this player is rejected at playerConnecting if they
        -- try to reconnect before the next periodic ban-list refresh. detectionType only, same
        -- reasoning as above - the full reason is for the Panel dashboard only (already gated to
        -- admins, see serializeBan), never the player, and (2026-07-24) not the FXServer operator
        -- console either anymore.
        -- banId/appealDiscordUrl come straight from this same round-trip (handleBan's response).
        local resultData = type(result.data) == 'table' and result.data or {}
        local cacheEntry = { category = detectionType, banId = resultData.banId, appealDiscordUrl = resultData.appealDiscordUrl }
        for _, id in ipairs(banIdentifierValues) do bannedIdentifiers[id] = cacheEntry end
        log(('^1BANNED^7 %s ^8|^7 %s'):format(playerName, detectionType))
        if not enforcedImmediately then
            DropPlayer(src, ('Wails Anticheat: %s'):format(detectionType))
        end
        -- banInProgress stays set; playerDropped clears it once the drop lands.
    else
        logDev('failed to report ban to ingress-api: ' .. tostring(result.error or 'unknown error'))
        if not enforcedImmediately then
            restorePlayerFromSoloSession(src, banIsolation)
        end
        banInProgress[src] = nil -- allow a later signal to retry
    end
end

local function scheduleTransportTamperBan(src, state, reason)
    if state.banning then return end
    state.banning = true
    CreateThread(function()
        reportAndBanPlayer(src, 'AntiCheatTamper', reason, true)
        Wait(TRANSPORT_ACK_TIMEOUT_MS)
        if transportWatch[src] == state and GetPlayerName(src) ~= nil then
            state.banning = false
        end
    end)
end

-- ---------------------------------------------------------------------------
-- WebRTC heartbeat-liveness probe
--
-- The Panel browser is the real WebRTC peer; the FXServer cannot honestly pretend to be one.
-- When the heartbeat has missed twice, this asks connected, authorized dashboard sessions to race
-- for one short-lived probe stream. The successful browser sends the normal offer through the
-- existing downstream channel. The FiveM NUI only reports health after its own RTCPeerConnection
-- reaches `connected`, which means the DTLS/WebRTC path to that browser really exists.
--
-- This request uses its own ingress message type instead of webrtcClientEvent: clients may send
-- signaling events, but they must never be able to manufacture a Panel liveness-probe request.
-- ---------------------------------------------------------------------------
local function makeHeartbeatWebrtcProbeId(src)
    return ('hb-%d-%d-%d'):format(src, os.time() * 1000, math.random(100000, 999999))
end

local function startHeartbeatWebrtcProbe(src, heartbeatAt)
    local existing = heartbeatWebrtcProbes[src]
    if existing and existing.heartbeatAt == heartbeatAt then return existing end
    if GetPlayerName(src) == nil then return nil end

    local now = os.time() * 1000
    local probe = {
        probeId = makeHeartbeatWebrtcProbeId(src),
        heartbeatAt = heartbeatAt,
        deadlineAt = now + WEBRTC_HEARTBEAT_PROBE_TIMEOUT_MS,
        streamId = nil,
        healthChecks = 0,
        firstHealthAt = nil,
    }
    heartbeatWebrtcProbes[src] = probe

    -- Never await this in the heartbeat watchdog itself. A temporarily unavailable Panel or
    -- ingress must merely make the probe expire to a kick, never stall the watchdog.
    CreateThread(function()
        local payload = json.encode({
            playerId = src,
            probeId = probe.probeId,
        })
        local result = callIngress(
            function(payloadJson, requestId)
                ingress():wailsRequestHeartbeatWebrtcProbe(payloadJson, requestId)
            end,
            10000,
            payload
        )
        if heartbeatWebrtcProbes[src] == probe and not result.ok then
            logDev(('heartbeat WebRTC probe request failed for %s: %s'):format(
                tostring(src), tostring(result.error or 'unknown error')
            ))
        end
    end)

    return probe
end

-- Called only by the encrypted WebRTC-client-event carrier after its probeId/streamId have been
-- matched to a server-created probe. A forged status can only self-incriminate, but matching it
-- anyway prevents an unrelated normal multistream connection from affecting heartbeat policy.
local function handleHeartbeatWebrtcProbeHealth(src, data)
    local probe = heartbeatWebrtcProbes[src]
    if not probe or type(data) ~= 'table' then return end
    if type(data.probeId) ~= 'string' or data.probeId ~= probe.probeId then return end
    if type(data.streamId) ~= 'string' or data.streamId ~= probe.streamId then return end

    local sequence = tonumber(data.sequence)
    if not sequence or sequence % 1 ~= 0 then return end
    local now = os.time() * 1000
    if now > probe.deadlineAt then return end

    -- Require the two browser-side connected observations in order and with time between them;
    -- one duplicated NUI callback is not two independent liveness checks.
    if sequence == 1 and probe.healthChecks == 0 then
        probe.healthChecks = 1
        probe.firstHealthAt = now
        return
    end
    if sequence ~= WEBRTC_HEARTBEAT_PROBE_REQUIRED_HEALTH_CHECKS
        or probe.healthChecks ~= WEBRTC_HEARTBEAT_PROBE_REQUIRED_HEALTH_CHECKS - 1
        or not probe.firstHealthAt
        or now - probe.firstHealthAt < WEBRTC_HEARTBEAT_PROBE_MIN_GAP_MS
    then
        return
    end

    probe.healthChecks = WEBRTC_HEARTBEAT_PROBE_REQUIRED_HEALTH_CHECKS
    if heartbeatLastSeenAt[src] == probe.heartbeatAt and GetPlayerName(src) ~= nil then
        -- A connected NUI/WebRTC peer proves that part of the client is alive, but it still does
        -- not prove why the Lua heartbeat stalled. Chromium/NUI and Citizen Lua are independently
        -- scheduled; treating this asymmetry as tamper caused real false positives on weak PCs.
        heartbeatWebrtcProbes[src] = nil
        heartbeatLastSeenAt[src] = nil
        heartbeatMissPending[src] = nil
        DropPlayer(src, '[Wails Anticheat] Client liveness channels desynchronized. Please reconnect.')
    end
end

local function handleSecureTransportReady(src)
    local state = transportWatch[src]
    if not state or state.banning then return end
    if not state.ready then
        state.ready = true
        state.initDeadline = 0
        logDev(('secure transport ready for %s'):format(GetPlayerName(src) or ('#' .. tostring(src))))
    end
end

-- ----------------------------------------------------------------------------
-- Client liveness heartbeat (user-authored originally, redesigned 2026-07-24) - server side.
-- Counterpart to the client block near wails:init in client.lua; see its header comment for the
-- full history (real per-session key(s) instead of a hardcoded one, a real strictly-increasing
-- counter instead of tostring(a function reference), and the 2026-07-24 redesign from
-- ChaCha20-encrypting the counter to authenticating it directly with Poly1305). The counter has no
-- confidentiality requirement - only authenticity/freshness - so there is nothing for a cipher to
-- protect here; encrypting it was solving a problem this heartbeat never had. Poly1305 needs a
-- genuinely fresh, uniformly random 32-byte one-time key per message (reusing one is a known
-- break); rather than derive that from a long-term secret via a cipher/hash (which reintroduces
-- everything just removed), the server pre-generates real CSPRNG one-time keys in ingress.js and
-- both sides simply consume them by position - see the batch handling below and
-- decodeHeartbeatKeyBatchJson above.
-- ----------------------------------------------------------------------------

-- ----------------------------------------------------------------------------
-- Poly1305 authentication tag (RFC 8439) - server-side counterpart to client.lua's block of the
-- same name. See that file's header comment for why 13-bit limbs instead of the usual 26-bit
-- reference layout, and for the external validation this was checked against. No longer wrapped in
-- the RFC 8439 ChaCha20-Poly1305 AEAD's pad16/length framing (see heartbeatTag/heartbeatVerify
-- below) - that framing exists to bind Poly1305 to a specific AAD+ciphertext pairing, which this
-- heartbeat has no use for since it authenticates a single plaintext message directly, exactly
-- Bernstein's original one-time-authenticator usage.
-- ----------------------------------------------------------------------------
local POLY_LIMB_BITS = 13
local POLY_LIMB_SIZE = 2 ^ POLY_LIMB_BITS
local POLY_NUM_LIMBS = 10
local POLY_P_LIMBS = {
    POLY_LIMB_SIZE - 5, POLY_LIMB_SIZE - 1, POLY_LIMB_SIZE - 1, POLY_LIMB_SIZE - 1, POLY_LIMB_SIZE - 1,
    POLY_LIMB_SIZE - 1, POLY_LIMB_SIZE - 1, POLY_LIMB_SIZE - 1, POLY_LIMB_SIZE - 1, POLY_LIMB_SIZE - 1,
}

local polyBytesToLimbs = LPH_JIT_MAX(function(data, addPadBit)
    local limbs = {}
    for i = 1, POLY_NUM_LIMBS do limbs[i] = 0 end
    local bitBuffer, bitCount, limbIndex = 0, 0, 1
    local function push(value, nbits)
        bitBuffer = bitBuffer + value * (2 ^ bitCount)
        bitCount = bitCount + nbits
        while bitCount >= POLY_LIMB_BITS and limbIndex <= POLY_NUM_LIMBS do
            limbs[limbIndex] = bitBuffer % POLY_LIMB_SIZE
            bitBuffer = math.floor(bitBuffer / POLY_LIMB_SIZE)
            bitCount = bitCount - POLY_LIMB_BITS
            limbIndex = limbIndex + 1
        end
    end
    for i = 1, #data do push(string.byte(data, i), 8) end
    if addPadBit then push(1, 1) end
    if bitCount > 0 and limbIndex <= POLY_NUM_LIMBS then
        limbs[limbIndex] = bitBuffer % POLY_LIMB_SIZE
    end
    return limbs
end)

local polyLimbsToBytes16 = LPH_JIT_MAX(function(limbs)
    local bytes = {}
    local bitBuffer, bitCount, byteIndex = 0, 0, 1
    for i = 1, POLY_NUM_LIMBS do
        bitBuffer = bitBuffer + limbs[i] * (2 ^ bitCount)
        bitCount = bitCount + POLY_LIMB_BITS
        while bitCount >= 8 and byteIndex <= 16 do
            bytes[byteIndex] = string.char(bitBuffer % 256)
            bitBuffer = math.floor(bitBuffer / 256)
            bitCount = bitCount - 8
            byteIndex = byteIndex + 1
        end
    end
    while byteIndex <= 16 do
        bytes[byteIndex] = string.char(0)
        byteIndex = byteIndex + 1
    end
    return table.concat(bytes)
end)

local polyClampR = LPH_JIT_MAX(function(rBytes)
    local b = {}
    for i = 1, 16 do b[i] = string.byte(rBytes, i) end
    b[4] = b[4] % 16
    b[8] = b[8] % 16
    b[12] = b[12] % 16
    b[16] = b[16] % 16
    b[5] = b[5] - (b[5] % 4)
    b[9] = b[9] - (b[9] % 4)
    b[13] = b[13] - (b[13] % 4)
    local parts = {}
    for i = 1, 16 do parts[i] = string.char(b[i]) end
    return table.concat(parts)
end)

local polyBlock = LPH_JIT_MAX(function(h, blockLimbs, r)
    for i = 1, POLY_NUM_LIMBS do h[i] = h[i] + blockLimbs[i] end

    local d = {}
    for k = 0, 2 * POLY_NUM_LIMBS - 2 do d[k] = 0 end
    for i = 0, POLY_NUM_LIMBS - 1 do
        local hi = h[i + 1]
        if hi ~= 0 then
            for j = 0, POLY_NUM_LIMBS - 1 do
                d[i + j] = d[i + j] + hi * r[j + 1]
            end
        end
    end
    for k = 2 * POLY_NUM_LIMBS - 2, POLY_NUM_LIMBS, -1 do
        d[k - POLY_NUM_LIMBS] = d[k - POLY_NUM_LIMBS] + d[k] * 5
    end

    local carry = 0
    local out = {}
    for i = 0, POLY_NUM_LIMBS - 1 do
        local v = d[i] + carry
        out[i + 1] = v % POLY_LIMB_SIZE
        carry = math.floor(v / POLY_LIMB_SIZE)
    end
    while carry > 0 do
        local v = out[1] + carry * 5
        out[1] = v % POLY_LIMB_SIZE
        carry = math.floor(v / POLY_LIMB_SIZE)
        local idx = 2
        while carry > 0 and idx <= POLY_NUM_LIMBS do
            local v2 = out[idx] + carry
            out[idx] = v2 % POLY_LIMB_SIZE
            carry = math.floor(v2 / POLY_LIMB_SIZE)
            idx = idx + 1
        end
    end
    for i = 1, POLY_NUM_LIMBS do h[i] = out[i] end
end)

local polyLimbsGE = LPH_JIT_MAX(function(a, b)
    for i = POLY_NUM_LIMBS, 1, -1 do
        if a[i] > b[i] then return true end
        if a[i] < b[i] then return false end
    end
    return true
end)

local polyLimbsSub = LPH_JIT_MAX(function(a, b)
    local out = {}
    local borrow = 0
    for i = 1, POLY_NUM_LIMBS do
        local v = a[i] - b[i] - borrow
        if v < 0 then v = v + POLY_LIMB_SIZE; borrow = 1 else borrow = 0 end
        out[i] = v
    end
    return out
end)

local poly1305Mac = LPH_JIT_MAX(function(msg, otk)
    local r = polyBytesToLimbs(polyClampR(otk:sub(1, 16)), false)
    local s = otk:sub(17, 32)

    local h = {}
    for i = 1, POLY_NUM_LIMBS do h[i] = 0 end

    local pos, n = 1, #msg
    while pos <= n do
        local take = math.min(16, n - pos + 1)
        local block = msg:sub(pos, pos + take - 1)
        polyBlock(h, polyBytesToLimbs(block, true), r)
        pos = pos + take
    end

    if polyLimbsGE(h, POLY_P_LIMBS) then h = polyLimbsSub(h, POLY_P_LIMBS) end
    h[POLY_NUM_LIMBS] = h[POLY_NUM_LIMBS] % 2048

    local hBytes = polyLimbsToBytes16(h)
    local mac = {}
    local carry = 0
    for i = 1, 16 do
        local sum = string.byte(hBytes, i) + string.byte(s, i) + carry
        mac[i] = string.char(sum % 256)
        carry = math.floor(sum / 256)
    end
    return table.concat(mac)
end)

-- Position-indexed, not FIFO-consumed: any given counter value always maps to the same batch
-- slot regardless of what happened to messages before or after it, so one ordinary lost heartbeat
-- packet can never desync client and server the way consuming a shared queue in strict send order
-- would - see ingress.js's matching comment on wailsHeartbeatKeyBatch/wailsHeartbeatKeyRefill.
local function heartbeatKeyForCounter(src, counter)
    local batch = heartbeatKeyBatches[src]
    if not batch then return nil end
    local index = counter - batch.startCounter
    if index < 1 or index > #batch.keys then return nil end
    return batch.keys[index]
end

-- Client sends every 2s (see client.lua's HEARTBEAT_SEND_INTERVAL_MS - lowered from 5s on
-- 2026-07-24 now that a tick is a single cheap Poly1305 call, not two ChaCha20 blocks). The miss
-- threshold is a little over 2x that on purpose: a single boundary-hugging send (e.g. one
-- delivered 2050ms after the previous check, pure jitter) must not read as "missing" - the
-- original pasted version used a bare >(send interval) check against an equal check interval,
-- which is a real race against its own send cadence, not a deliberate feature. Both values are
-- scaled down proportionally with the faster send interval, so a stopped/hooked client is now
-- caught in ~4.8s instead of ~12s. The constants are declared with the cross-channel state above
-- so both liveness directions use this identical threshold.

-- Refill is server-driven, never requested through the encrypted NUI control route. The server
-- appends fresh CSPRNG keys only after an already-authenticated heartbeat reaches the low-water
-- mark, then sends the exact same JSON directly to the client via a reserved server->client event.
-- This keeps one-time heartbeat material out of ui.js, where decrypted control payloads are
-- intentionally visible to the browser by design.
local function maybeRefillHeartbeatKeys(src, batch, counter)
    if not batch then return end
    local index = counter - batch.startCounter
    local remaining = #batch.keys - index
    if remaining >= HEARTBEAT_KEY_REFILL_THRESHOLD then return end

    -- A failed ingress call must not spin on every 2s heartbeat. This is a retry guard only; the
    -- client has no refill request path anymore and therefore fails closed if the direct event never
    -- arrives (its old finite batch eventually stops producing authenticated heartbeats).
    local now = GetGameTimer()
    if batch.refillAttemptAt and now - batch.refillAttemptAt < 10000 then return end
    batch.refillAttemptAt = now

    local callOk, refillJson = pcall(function()
        return ingress():wailsHeartbeatKeyRefill(src)
    end)
    if not callOk or type(refillJson) ~= 'string' then
        logDev('failed to refill heartbeat key batch for ' .. tostring(src))
        return
    end

    local rawKeys = decodeHeartbeatKeyBatchJson(refillJson)
    if not rawKeys then
        logDev('malformed heartbeat key refill entry for ' .. tostring(src))
        return
    end
    for i = 1, #rawKeys do
        batch.keys[#batch.keys + 1] = rawKeys[i]
    end

    TriggerClientEvent(HEARTBEAT_KEY_REFILL_EVENT, src, refillJson)
end

local function normalizeDetectionReportId(reportId)
    if type(reportId) ~= 'string' or #reportId == 0 or #reportId > 20 or reportId:find('%D') then
        return nil
    end
    return reportId
end

local function markReceivedDetectionReportId(src, reportId)
    reportId = normalizeDetectionReportId(reportId)
    if not reportId then return nil end

    local state = receivedDetectionReportIds[src]
    if not state then
        state = { ids = {}, order = {} }
        receivedDetectionReportIds[src] = state
    end
    if not state.ids[reportId] then
        state.ids[reportId] = true
        state.order[#state.order + 1] = reportId
        while #state.order > MAX_RECEIVED_DETECTION_REPORT_IDS do
            local removed = table.remove(state.order, 1)
            if removed then state.ids[removed] = nil end
        end
    end

    return reportId
end

local function hasReceivedDetectionReportId(src, reportId)
    reportId = normalizeDetectionReportId(reportId)
    local state = reportId and receivedDetectionReportIds[src] or nil
    return state ~= nil and state.ids[reportId] == true
end

local function handleHeartbeatDetectionReportWitness(src, reportWitness)
    if reportWitness == '-' then return true end
    if type(reportWitness) ~= 'string' or #reportWitness > 180 then
        reportAndBanPlayer(src, 'AntiCheatTamper', 'Malformed heartbeat detection-report witness', true)
        return false
    end

    local reportId, detectionType, reason = reportWitness:match('^(%d+),([^,]+),([^,]*)$')
    if not reportId
        or #reportId > 20
        or #detectionType > 64
        or #reason > 128
    then
        reportAndBanPlayer(src, 'AntiCheatTamper', 'Malformed heartbeat detection-report witness', true)
        return false
    end

    if not hasReceivedDetectionReportId(src, reportId) then
        local reasonText = reason ~= '' and reason or 'no-reason'
        reportAndBanPlayer(
            src,
            'AntiCheatTamper',
            ('Client detection report was raised locally but did not reach the server: %s (%s)'):format(detectionType, reasonText),
            true
        )
        return false
    end

    return true
end

RegisterNetEvent('machmaldieseseinedingoderso')
AddEventHandler('machmaldieseseinedingoderso', function(plaintext, tag)
    local src = source
    -- No session yet (still connecting) - not evidence of tampering, the client hasn't received
    -- any keys to authenticate with at all.
    if not sessionTokens[src] then return end
    if not allowRequest(src, 'heartbeat') then return end

    if type(plaintext) ~= 'string' or #plaintext == 0 or #plaintext > 512 or type(tag) ~= 'string' or #tag ~= 16 then
        reportAndBanPlayer(src, 'AntiCheatTamper', 'Malformed client heartbeat packet', true)
        return
    end

    -- v3: "v3|<counter>|<tamperCount>|<firstFinding>|<oldestPendingReportWitness>|<luaLiveStateCounter>".
    -- v2: "v2|<counter>|<tamperCount>|<firstFinding>|<oldestPendingReportWitness>".
    -- v1 fallback: "<counter>:<tamperCount>:<firstFinding>" for already-running clients during a
    -- resource hot-reload. Parse/shape-check before authentication only to select the one-time key;
    -- nothing is trusted or acted on until the Poly1305 tag matches below.
    local counterPart, tamperCountPart, tamperFinding, reportWitness, liveStateCounterPart
    counterPart, tamperCountPart, tamperFinding, reportWitness, liveStateCounterPart =
        plaintext:match('^v3|(%d+)|(%d+)|([^|]*)|([^|]*)|(%d+)$')
    if not counterPart then
        counterPart, tamperCountPart, tamperFinding, reportWitness =
            plaintext:match('^v2|(%d+)|(%d+)|([^|]*)|([^|]*)$')
    end
    if not counterPart then
        counterPart, tamperCountPart, tamperFinding = plaintext:match('^(%d+):(%d+):(.+)$')
        reportWitness = '-'
    end
    local counter = tonumber(counterPart)
    local tamperCount = tonumber(tamperCountPart)
    local liveStateCounter = liveStateCounterPart and tonumber(liveStateCounterPart) or nil
    if not counter
        or not tamperCount
        or (liveStateCounterPart ~= nil and (not liveStateCounter or liveStateCounter < 0 or liveStateCounter > 1000000000000))
        or tamperCount < 0
        or tamperCount > 16
        or #tamperFinding > 160
        or tamperFinding:find('[^%w%._:,%-?]')
        or type(reportWitness) ~= 'string'
        or #reportWitness > 180
        or (tamperCount == 0 and tamperFinding ~= '-')
        or (tamperCount > 0 and tamperFinding == '-')
    then
        reportAndBanPlayer(src, 'AntiCheatTamper', 'Malformed client heartbeat packet', true)
        return
    end

    local key = heartbeatKeyForCounter(src, counter)
    if not key then return end -- key not (yet) available server-side (see handleHeartbeatKeyRequest above) - not the player's fault

    -- A forged or bit-flipped plaintext is rejected outright here, before it's ever treated as a
    -- real counter/tamper-flag pair.
    local tagOk, expectedTag = pcall(poly1305Mac, plaintext, key)
    if not tagOk or expectedTag ~= tag then
        reportAndBanPlayer(src, 'AntiCheatTamper', 'Client heartbeat failed to authenticate', true)
        return
    end

    local lastCounter = heartbeatCounters[src]
    if not lastCounter or counter <= lastCounter then
        -- Also catches a captured-and-replayed packet: a replayed (plaintext, tag) pair is only
        -- ever valid for the counter value it already carries, which can never be greater than one
        -- already accepted.
        reportAndBanPlayer(src, 'AntiCheatTamper', 'Client heartbeat replay or out-of-order counter', true)
        return
    end

    -- A valid one-time key authenticates a counter, but it does not by itself make an arbitrarily
    -- large jump plausible. Bound the advance by elapsed server time plus a small jitter allowance;
    -- this closes the old "harvest one fresh key, then jump straight to a far-future counter"
    -- shortcut without punishing a few ordinary lost/delayed heartbeat packets. The first packet is
    -- capped separately because there is no prior timestamp to derive a time budget from.
    local counterAdvance = counter - lastCounter
    local acceptedTimer = GetGameTimer()
    local lastCounterAt = heartbeatLastCounterAt[src]
    local maxCounterAdvance = HEARTBEAT_COUNTER_INITIAL_MAX
    if lastCounterAt then
        local elapsed = acceptedTimer - lastCounterAt
        if elapsed < 0 then elapsed = 0 end -- GetGameTimer wrap/clock anomaly: fail conservative
        maxCounterAdvance = math.floor(elapsed / HEARTBEAT_SEND_INTERVAL_MS) + HEARTBEAT_COUNTER_JUMP_SLACK
    end
    if counterAdvance > maxCounterAdvance then
        reportAndBanPlayer(
            src,
            'AntiCheatTamper',
            ('Client heartbeat counter jumped by %d (max %d)'):format(counterAdvance, maxCounterAdvance),
            true
        )
        return
    end

    heartbeatCounters[src] = counter
    heartbeatLastCounterAt[src] = acceptedTimer
    local isFirstHeartbeat = not heartbeatLastSeenAt[src]
    local acceptedAt = os.time() * 1000
    heartbeatLastSeenAt[src] = acceptedAt
    maybeRefillHeartbeatKeys(src, heartbeatKeyBatches[src], counter)
    -- A real accepted heartbeat always wins over a pending timeout probe. Its browser-side
    -- messages are no longer relevant and can never produce a late ban for an already-recovered
    -- client.
    heartbeatWebrtcProbes[src] = nil

    if noteAcceptedHeartbeat(src, acceptedAt) then
        reportAndBanPlayer(
            src,
            'AntiCheatTamper',
            'Two valid client heartbeats arrived after the authenticated live-state channel went stale',
            true
        )
        return
    end

    if liveStateCounter then
        heartbeatLiveStateCounters[src] = liveStateCounter
        local acceptedLiveStateCounter = secureLiveStateCounters[src]
        if acceptedLiveStateCounter and acceptedLiveStateCounter > liveStateCounter + LIVE_STATE_HEARTBEAT_COUNTER_SLACK then
            reportAndBanPlayer(
                src,
                'AntiCheatTamper',
                ('Encrypted live_state advanced without matching authenticated Lua heartbeat witness (live_state=%d heartbeat=%d)'):format(
                    acceptedLiveStateCounter,
                    liveStateCounter
                ),
                true
            )
            return
        end
    end

    if not handleHeartbeatDetectionReportWitness(src, reportWitness) then
        return
    end

    -- First accepted heartbeat releases the join-time isolation (see newTransportWatchState/
    -- markSpawnedIfMoved/the heartbeatDeadline kick above) - this is the "real sign of life" the
    -- heartbeat itself was isolating against not having yet.
    if isFirstHeartbeat then
        local state = transportWatch[src]
        if state and state.spawnIsolation then
            restorePlayerFromSoloSession(src, state.spawnIsolation)
            state.spawnIsolation = nil
        end
    end

    if tamperCount > 0 then
        reportAndBanPlayer(
            src,
            'AntiCheatTamper',
            ('Client heartbeat tamper finding: %s (%d finding(s) latched)'):format(tamperFinding, tamperCount),
            true
        )
    end
end)

-- A total heartbeat loss stays reconnect-only unless the encrypted live_state carrier independently
-- proves the client remains active. In that asymmetric case didLiveStateOutliveHeartbeat() has
-- already required two fresh AES-GCM frames after the last Poly1305 heartbeat, making selective
-- heartbeat suppression ban evidence. If neither channel is demonstrably active, contain the
-- player immediately after this second confirmation pass: waiting for a NEW WebRTC stream gave a
-- stopped client roughly another 15 seconds of unrestricted play without increasing confidence.
--
-- Confirm-before-act (2026-07-24, added when HEARTBEAT_SEND_INTERVAL_MS/this threshold were
-- lowered): a single borderline pass no longer kicks immediately - it must still be true on
-- the NEXT check pass, CLIENT_HEARTBEAT_CHECK_INTERVAL_MS later, before anything happens. Mirrors
-- the retry-confirmation pattern scheduleTransportTamperBan already uses for the AES-GCM transport
-- (TRANSPORT_ACK_TIMEOUT_MS). Cutting the absolute slack in half (7000ms -> 2800ms) to get faster
-- typical-case detection meant a single real hitch (asset streaming, a brief server lag spike -
-- this project has hit exactly this false-positive class before, see TRANSPORT_INIT_TIMEOUT_MS's
-- own history) could now plausibly exceed it; this buys back one full check interval of safety
-- margin against that specific case without slowing down genuine, sustained stalls by more than
-- that same one interval.
CreateThread(function()
    while true do
        Wait(CLIENT_HEARTBEAT_CHECK_INTERVAL_MS)
        local now = os.time() * 1000
        for src, lastSeenAt in pairs(heartbeatLastSeenAt) do
            if now - lastSeenAt > CLIENT_HEARTBEAT_MISS_THRESHOLD_MS then
                if heartbeatMissPending[src] == lastSeenAt then
                    -- Still no fresher heartbeat since the previous pass first noticed this - confirmed.
                    heartbeatMissPending[src] = nil
                    if didLiveStateOutliveHeartbeat(src, lastSeenAt, now) then
                        heartbeatWebrtcProbes[src] = nil
                        heartbeatLastSeenAt[src] = nil
                        reportAndBanPlayer(
                            src,
                            'AntiCheatTamper',
                            'Two fresh authenticated live-state frames arrived after the client heartbeat stopped',
                            true
                        )
                    else
                        heartbeatWebrtcProbes[src] = nil
                        heartbeatLastSeenAt[src] = nil
                        DropPlayer(src, '[Wails Anticheat] Heartbeat timed out. Please reconnect.')
                    end
                else
                    -- First time observed past threshold for this lastSeenAt value - give it one
                    -- more check interval before acting. A genuine subsequent heartbeat updates
                    -- heartbeatLastSeenAt[src] (and therefore lastSeenAt next pass), which makes
                    -- this comparison fail naturally and restarts the confirmation window.
                    heartbeatMissPending[src] = lastSeenAt
                end
            else
                heartbeatMissPending[src] = nil
            end
        end
    end
end)

AddEventHandler('wails:transport:v2:violation', function(capability, src, reason, detail)
    if not guardInternalEvent(capability, 'wails:transport:v2:violation') then return end
    src = tonumber(src)
    if not src or GetPlayerName(src) == nil then return end
    local state = transportWatch[src]
    if not state then return end
    logPlayerDev(src, ('secure transport violation src=%s reason=%s detail=%s'):format(src, tostring(reason), tostring(detail)))
    scheduleTransportTamperBan(src, state, 'Encrypted anticheat transport integrity violation: ' .. tostring(reason))
end)

-- Every challenge and every real report uses the same opaque AES-GCM carrier lanes. A hook at the
-- TriggerServerEvent layer cannot allow heartbeat traffic while identifying reportDetection by
-- name, because the message kind exists only inside the authenticated ciphertext.
CreateThread(function()
    while true do
        Wait(TRANSPORT_LOOP_INTERVAL_MS)
        local now = GetGameTimer()

        if not protectionGateOpen then
            -- An ingress outage is not evidence of a compromised client. Grant a fresh bootstrap
            -- window so reconnecting the protection service cannot create false bans from the
            -- initDeadline check below. A not-yet-spawned player is left alone here: they're still
            -- on the generous spawn-wait fallback bound (see newTransportWatchState).
            for _, state in pairs(transportWatch) do
                if state.spawned and not state.ready then
                    state.initDeadline = now + TRANSPORT_INIT_TIMEOUT_MS
                end
                state.banning = false
            end
        else
            -- Covers resource restarts: playerJoining does not fire again for players who were
            -- already connected when Wails restarted, so the server proactively initializes them.
            for _, playerId in ipairs(GetPlayers()) do
                local src = tonumber(playerId)
                if src and not sessionTokens[src] then
                    sendClientInit(src, true)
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

                    if not state.banning and not state.ready and not state.spawned then
                        markSpawnedIfMoved(src, state, now)
                    end

                    -- A client that never completed WebCrypto/NUI bootstrap is unprotected, but it
                    -- is not evidence of cheating: CEF compatibility or a startup race can cause the
                    -- same symptom. Fail closed by disconnecting, never by recording a ban. Once
                    -- transport_ready was received, the client heartbeat above owns ongoing
                    -- liveness - this branch's only remaining job is the one-shot bootstrap gate.
                    if not state.banning and not state.ready and now >= state.initDeadline then
                        state.banning = true
                        DropPlayer(src, '[Wails Anticheat] Secure transport could not initialize. Please reconnect.')
                    end

                    -- Deliberately NOT nested under "not state.ready" above: state.ready (the
                    -- encrypted transport) can flip true well before state.spawned does on a
                    -- content-heavy server, and a stalled heartbeat must still be caught either way.
                    -- Kick, not ban - a client that never gets its first heartbeat through within the
                    -- grace window is not distinguishable from an ordinary bootstrap failure.
                    if not state.banning and state.spawnIsolation and not heartbeatLastSeenAt[src]
                        and now >= state.heartbeatDeadline
                    then
                        restorePlayerFromSoloSession(src, state.spawnIsolation)
                        state.spawnIsolation = nil
                        state.banning = true
                        DropPlayer(src, '[Wails Anticheat] Client heartbeat could not be established. Please reconnect.')
                    end
                end
            end
        end
    end
end)

-- Browser-side WebCrypto initialization failures are compatibility/startup failures, not proof of
-- tampering. This diagnostic path only allows a client to disconnect itself; suppressing it does
-- not bypass protection because the server-owned initDeadline above independently fails closed.
RegisterNetEvent('wails:transportInitFailed')
AddEventHandler('wails:transportInitFailed', function(code, detail)
    local src = source
    local state = transportWatch[src]
    if not state or state.ready or state.banning then return end
    state.banning = true
    logPlayerWarn(src, ('Secure client transport failed to initialize for %s: %s (%s)'):format(
        tostring(src), tostring(code), tostring(detail)
    ))
    DropPlayer(src, '[Wails Anticheat] Secure transport initialization failed. Please reconnect.')
end)

--- A detectionType is "known" iff the Panel-delivered config (the authoritative source, also
--- echoed to the client at wails:init) contains it. This replaces a second hardcoded copy of the
--- toggle list, whose drift would turn a newly-added Panel type into a false-positive tamper ban.
local function isKnownDetectionType(detectionType)
    return type(detectionType) == 'string' and detectionConfig[detectionType] ~= nil
end

local function isClientDetectionReady(src)
    local state = crossChannelLiveness[src]
    return state ~= nil and state.heartbeatTotal >= REQUIRED_HEARTBEAT_SUCCESSES
end

local function handleSecureDetectionReport(src, body)
    if type(body) ~= 'table' then
        reportAndBanPlayer(src, 'AntiCheatTamper', 'Malformed encrypted detection report', true)
        return
    end

    local reportId = markReceivedDetectionReportId(src, body.reportId)
    if reportId then
        sendSecureControl(src, 'detection_report_ack', { reportId = reportId })
    end

    local detectionType = body.detectionType
    local reason = body.reason
    if detectionType ~= 'AntiCheatTamper' and not isClientDetectionReady(src) then
        logPlayerDev(src, 'ignoring detection report from ' .. src .. ': client heartbeat initialization incomplete')
        return
    end
    if not allowRequest(src, 'detection') then
        logPlayerDev(src, 'rate-limited detection report from ' .. src)
        return
    end

    if not isKnownDetectionType(detectionType) then
        -- Can't classify against an empty config (pre-connect, or a server with no detections
        -- configured) — do NOT ban on that, it would be a false positive during the startup window.
        if next(detectionConfig) == nil then
            logPlayerDev(src, 'ignoring detection report from ' .. src .. ': no detection config loaded yet')
            return
        end

        -- Config IS loaded and this type isn't in it: a valid encrypted session reported a type the
        -- legit client would never send — forged protocol. Ban via the server-generated
        -- AntiCheatTamper path; the forged detectionType goes into the reason but is clamped by
        -- sanitizeReason inside reportAndBanPlayer, so it can't blow up length or smuggle a blob.
        logPlayerDev(src, 'banning ' .. src .. ': forged detection report, unknown detectionType ' .. tostring(detectionType))
        reportAndBanPlayer(
            src,
            'AntiCheatTamper',
            ('Forged detection report: unknown detectionType "%s" sent over a valid secure session'):format(tostring(detectionType)),
            true
        )
        return
    end

    reportAndBanPlayer(src, detectionType, reason)
end

--- Log-only diagnostic (2026-07-25, see client.lua's NATIVE_CROSS_CHECK_TARGETS comment for the
--- full reasoning): client.lua periodically compares a named native (GetEntityHealth/GetPedArmour/
--- GetSelectedPedWeapon) against a raw Citizen.InvokeNative(hash, ...) call for the same ped and
--- reports here ONLY on a mismatch between the two. Deliberately NEVER bans - the exact Lua calling
--- convention for a getter native's result marker has only been cross-referenced against real
--- FXServer source, never exercised end-to-end, so a systematic convention mistake on Wails' own
--- side would look identical to a real hook from this data alone. This exists purely so real
--- mismatch data can be watched in the Panel devlog against actual play before ever considering
--- promoting it to an armed tamper signal - do not add a reportAndBanPlayer call here without first
--- confirming zero false positives against legitimate traffic.
local function handleNativeCrossCheck(src, body)
    if not allowRequest(src, 'nativecrosscheck') then return end
    if type(body) ~= 'table' or type(body.native) ~= 'string' then return end
    logPlayerWarn(src, ('native cross-check mismatch (LOG ONLY, not banned) src=%s native=%s named=%s raw=%s'):format(
        tostring(src), body.native, tostring(body.named), tostring(body.raw)
    ))
end

-- handleNativeProvenanceObservation / native_provenance_observation REMOVED 2026-07-25 along with
-- client.lua's checkNativeProvenance - debug.getinfo(fn,'S').what == 'C' can never be true for any
-- named FiveM native on real FXServer (every one, including framework calls like GetGameTimer, is a
-- generated Lua wrapper around Citizen.InvokeNative - confirmed against the real local
-- citizen/scripting/lua/natives_server.lua), so the check had no possible true-positive case. See
-- client.lua's removal note for the full incident.

local secureMessageHandlers = {
    transport_ready = function(src)
        handleSecureTransportReady(src)
    end,
    detection_report = function(src, body)
        handleSecureDetectionReport(src, body)
    end,
    native_cross_check = function(src, body)
        handleNativeCrossCheck(src, body)
    end,
}

AddEventHandler('wails:transport:v2:message', function(capability, src, messageType, bodyJson, metaJson)
    if not guardInternalEvent(capability, 'wails:transport:v2:message') then return end
    src = tonumber(src)
    if not src or GetPlayerName(src) == nil or not sessionTokens[src] then return end
    if type(messageType) ~= 'string' or type(bodyJson) ~= 'string' or type(metaJson) ~= 'string' then return end

    local bodyOk, body = pcall(json.decode, bodyJson)
    local metaOk, meta = pcall(json.decode, metaJson)
    if not bodyOk or type(body) ~= 'table' or not metaOk or type(meta) ~= 'table' then
        local state = transportWatch[src]
        if state then scheduleTransportTamperBan(src, state, 'Secure transport delivered an invalid internal message') end
        return
    end

    local handler = secureMessageHandlers[messageType]
    if not handler then
        local state = transportWatch[src]
        if state then scheduleTransportTamperBan(src, state, 'Secure transport delivered an unknown message type') end
        return
    end
    handler(src, body, meta)
end)

-- Fired by the client invoker block when the core Lua environment (setmetatable/pairs/etc.) is
-- already not behaving like real functions at the very first tick — i.e. something tampered
-- with this client's Lua environment before our own native invoker could even initialize.
-- Deliberately no session-token check: this fires before playerJoining's token has even been
-- issued to this client, by design. Safe without one regardless — `source` is always the real
-- triggering connection, so this can only ever ban the player who actually sent it, never
-- someone else. The signal itself (this happening at all, this early) is severe and specific
-- enough to act on directly, unlike a gameplay detection type — no "is this enabled" gate,
-- always bans.
RegisterServerEvent('wails:bootstrapCompromised')
AddEventHandler('wails:bootstrapCompromised', function(primitiveName)
    local src = source
    -- No rate-limit gate: this is a guaranteed-ban signal and must never be droppable. Flood
    -- protection is reportAndBanPlayer's per-src banInProgress dedupe instead.
    -- dropIfOffline=true — so a compromised client is removed even if the ingress socket is momentarily down.
    logPlayerDev(src, 'bootstrap compromise reported by ' .. src .. ': ' .. tostring(primitiveName))
    reportAndBanPlayer(
        src,
        'AntiCheatTamper',
        ('Core Lua primitive "%s" was already compromised before the client could initialize'):format(tostring(primitiveName)),
        true
    )
end)

-- Fired by the client invoker block's tamper reporter when a blocked overwrite attempt is
-- detected AFTER the native snapshot froze: something in this resource's Lua environment tried
-- to reassign an already-frozen native, a frozen standard-library table member (e.g.
-- string.format), or the Wails.Native slot itself. A legitimate resource never does this, so an
-- attempt is high-signal on its own. Like wails:bootstrapCompromised: no session-token check
-- (this can fire before playerJoining issues a token, and `source` is always the real triggering
-- connection so it can only ban the actual sender), always bans, no config gate. The client side
-- throttles these (5s per context|key) so this handler won't be flooded by a tight mutation loop.
RegisterServerEvent('wails:nativeTampered')
AddEventHandler('wails:nativeTampered', function(context, key)
    local src = source
    -- No rate-limit gate (guaranteed-ban signal, see bootstrapCompromised). The client already
    -- throttles these 5s per context|key, and banInProgress dedupes the rest; the client-supplied
    -- context/key are clamped by sanitizeReason inside reportAndBanPlayer.
    local summary
    if context == 'aggregate' and type(key) == 'string' then
        summary = key:gsub('[^%w%._:%-,]', '?'):sub(1, 220)
        if summary == '' then summary = 'empty-aggregate' end
    else
        summary = ('invalid-report:%s:%s'):format(tostring(context), tostring(key)):sub(1, 220)
    end
    logPlayerDev(src, ('native tamper reported by %s: %s'):format(tostring(src), summary))
    reportAndBanPlayer(
        src,
        'AntiCheatTamper',
        ('Attempted overwrite of protected client runtime slots after snapshot (%s)'):format(summary),
        true
    )
end)

-- Fired by client.lua's wrapped CreateThread body (every thread in this resource is wrapped, not
-- just the security infrastructure) when an otherwise-uncaught Lua error occurs - Citizen's
-- scheduler would otherwise just print it to F8 and silently kill that one thread. User decision
-- (2026-07-25), explicit and deliberate: ban on the very first occurrence, no grace period for a
-- repeat, no scope limit to just Wails' own hardened code - this also covers a bug in a future
-- user-authored detection pasted directly into client.lua, not only a tamper-induced crash. Same
-- guaranteed-ban shape as bootstrapCompromised/nativeTampered: no session-token check (source is
-- always the real triggering connection, so this can only ever ban the actual sender), no
-- rate-limit gate (a flood of the same error must not be able to drain a bucket and suppress its
-- own ban), no config/IsEnabled gate (a crash is unconditionally worth acting on). Separate
-- detectionType from AntiCheatTamper (not a confirmed tamper signature, could be a genuine bug in
-- our own or the user's own code) so Panel admins can tell the two apart at a glance.
RegisterServerEvent('wails:scriptError')
AddEventHandler('wails:scriptError', function(sourceLabel, message)
    local src = source
    local detail = ('%s: %s'):format(tostring(sourceLabel), tostring(message)):sub(1, 220)
    logPlayerDev(src, ('script error reported by %s: %s'):format(tostring(src), detail))
    reportAndBanPlayer(
        src,
        'AntiCheatError',
        ('Uncaught script error in: %s'):format(detail),
        true
    )
end)

-- Manual ban from the SERVER CONSOLE: `wailsban <serverId> [reason]`. Runs a connected player
-- through the exact same pipeline as everything else (records the ban in the Panel with the
-- player's identifiers, drops them, and caches the identifiers so they can't rejoin). Console-only
-- (source 0); the `true` restricted flag also blocks clients via ACE. Useful for moderation and
-- for testing the ban/enforcement loop end to end.
RegisterCommand('wailsban', function(source, args)
    if source ~= 0 then return end -- server console only

    local targetId = tonumber(args[1])
    local targetName = targetId and GetPlayerName(targetId)
    if not targetName then
        logWarn('usage: wailsban <serverId> [reason]  — player must be currently connected')
        return
    end

    local reason = (#args > 1) and table.concat(args, ' ', 2) or 'Manual ban'
    reportAndBanPlayer(targetId, 'Manuell', reason, true)
end, true)

-- Server-resource integration API. These exports never create a client-triggerable event: the
-- caller must already execute inside another FXServer resource, and the target is always resolved
-- server-side. BanPlayer only acknowledges that the normal pipeline was scheduled; persistence,
-- local caching, evidence policy, offline queueing and DropPlayer stay centralized there.
exports('BanPlayer', function(serverId, reason)
    local invokingResource = GetInvokingResource()
    local targetId = tonumber(serverId)
    if type(invokingResource) ~= 'string' or invokingResource == '' then
        return false, 'server_resource_required'
    end
    if not targetId or GetPlayerName(targetId) == nil then
        return false, 'player_not_connected'
    end

    local detail = type(reason) == 'string' and reason or 'External resource ban'
    CreateThread(function()
        reportAndBanPlayer(
            targetId,
            'ExternalResource',
            ('Server resource %s: %s'):format(invokingResource, detail),
            true
        )
    end)
    return true
end)

exports('IsPlayerBanned', function(serverId)
    local targetId = tonumber(serverId)
    if not targetId or GetPlayerName(targetId) == nil then
        return false, nil
    end
    for _, identifier in ipairs(Wails.GetPlayerSecurityIdentifiers(targetId, true)) do
        local ban = bannedIdentifiers[identifier.value]
        if ban then
            return true, {
                category = ban.category,
                banId = ban.banId,
                appealDiscordUrl = ban.appealDiscordUrl,
            }
        end
    end
    return false, nil
end)

-- ---------------------------------------------------------------------------
-- Exports for detections/other resources that want to log without banning
-- ---------------------------------------------------------------------------
exports('WailsLog', function(severity, category, message, playerName)
    if not ingress():wailsIsConnected() then return false, 'ingress_offline' end
    if severity ~= 'info' and severity ~= 'warning' and severity ~= 'detection' and severity ~= 'critical' then
        return false, 'invalid_severity'
    end
    if type(category) ~= 'string' or category == '' or type(message) ~= 'string' or message == '' then
        return false, 'invalid_log'
    end

    local logsJson = json.encode({
        {
            severity = severity,
            category = category:sub(1, 100),
            message = message:sub(1, 1000),
            playerName = type(playerName) == 'string' and playerName:sub(1, 100) or nil,
        },
    })

    local result = callIngress(
        function(payload, requestId)
            ingress():wailsReportLogs(payload, requestId)
        end,
        12000,
        logsJson
    )

    if not result.ok then
        logDev('failed to report log to ingress-api: ' .. tostring(result.error or 'unknown error'))
        return false, tostring(result.error or 'unknown_error')
    end
    return true
end)

-- ===========================================================================
-- Live-state broadcast (ehemals stuff/server/live-state.lua)
--
-- Broadcasts a live "who's online right now" snapshot (position, health, ping, status,
-- weapon/ammo/vehicle/speed) to the Panel every LIVE_STATE_INTERVAL_MS, powering the Players
-- "Live" tab and the map. Separate from the heartbeat above (aggregate counts only, 15s) and
-- from the historical roster sync — this is ephemeral, latest-snapshot-only data (Redis + short
-- TTL on the ingress-api side, never persisted to Postgres).
--
-- Runs entirely server-side: OneSync syncs entity state server-side, so GetEntityCoords/etc.
-- work for any connected player's ped without a client round-trip. Wails.GetTrustedPlayerState
-- is the server-authoritative counterpart to the client invoker: a hooked client-side native
-- lies to any client-side check; this reads the identical state server-side (different process,
-- unreachable from a client-side mod menu). This section only exposes trustworthy reads, it does
-- not judge or report anything (no ban calls here — deliberately out of scope).
-- ===========================================================================

--- Reads one player's live, server-authoritative state via OneSync. Returns nil (instead of a
--- half-filled table) if their ped isn't valid yet. Every native beyond the core set is guarded
--- with a function-existence check — some documented server natives turned out to be
--- unregistered server-side (confirmed empirically), so nothing is assumed available without a
--- guard; an unavailable native just omits that one field instead of failing the whole read.
local function readTrustedPlayerState(playerId)
    local ped = GetPlayerPed(playerId)
    if not ped or ped == 0 then return nil end

    local coords = GetEntityCoords(ped)

    -- GetEntityHealth is ~0-200 with 100 being "dead" for peds, not 0 — normalize to 0-100.
    local health = math.max(0, GetEntityHealth(ped) - 100)

    local status = 'ON_FOOT'
    local inVehicle = type(IsPedInAnyVehicle) == 'function' and IsPedInAnyVehicle(ped, false)
    if health <= 0 then
        status = 'DEAD'
    elseif type(IsPedSwimming) == 'function' and IsPedSwimming(ped) then
        status = 'SWIMMING'
    elseif inVehicle then
        status = 'IN_VEHICLE'
    end

    local speed = nil
    if type(GetEntitySpeed) == 'function' then
        local ok, result = pcall(GetEntitySpeed, ped)
        if ok then speed = result end
    end

    local weapon = nil
    local ammo = nil
    if type(GetSelectedPedWeapon) == 'function' then
        local ok, weaponHash = pcall(GetSelectedPedWeapon, ped)
        if ok and weaponHash then
            weapon = tostring(weaponHash)
            if type(GetAmmoInPedWeapon) == 'function' then
                local ammoOk, ammoValue = pcall(GetAmmoInPedWeapon, ped, weaponHash)
                if ammoOk then ammo = ammoValue end
            end
        end
    end

    local vehicle = nil
    if inVehicle and type(GetVehiclePedIsIn) == 'function' then
        local ok, vehicleEntity = pcall(GetVehiclePedIsIn, ped, false)
        if ok and vehicleEntity and vehicleEntity ~= 0 then
            local modelOk, model = pcall(GetEntityModel, vehicleEntity)
            local vSpeedOk, vSpeed = pcall(GetEntitySpeed, vehicleEntity)
            local vHealthOk, vHealth = pcall(GetEntityHealth, vehicleEntity)
            vehicle = {
                model = modelOk and tostring(model) or nil,
                speed = vSpeedOk and vSpeed or nil,
                health = vHealthOk and vHealth or nil,
            }
        end
    end

    return {
        id = tonumber(playerId),
        license = GetPlayerIdentifierByType(playerId, 'license') or ('unknown:' .. playerId),
        name = GetPlayerName(playerId),
        ping = GetPlayerPing(playerId),
        health = health,
        armor = GetPedArmour(ped),
        heading = GetEntityHeading(ped),
        position = { x = coords.x, y = coords.y, z = coords.z },
        status = status,
        speed = speed,
        weapon = weapon,
        ammo = ammo,
        vehicle = vehicle,
    }
end

-- This export is intentionally pure OneSync state. Never add client-reported fallback values here:
-- future server-side checks rely on every returned field being read in the FXServer process.
Wails.GetTrustedPlayerState = readTrustedPlayerState

exports('GetTrustedPlayerState', function(serverId)
    local targetId = tonumber(serverId)
    if not targetId or GetPlayerName(targetId) == nil then return nil end
    return readTrustedPlayerState(targetId)
end)

-- Reserve the diagnostic state slot before the public Wails table is metatable-locked below.
-- The state table itself remains mutable; only the top-level API table is protected.
Wails.NativeWatch = Wails.NativeWatch or {}

-- This is the only intentionally public server-side Wails API slot. Freeze and periodically restore
-- it so same-environment code cannot silently replace the trusted OneSync reader while keeping the
-- public table identity unchanged.
local trustedGetTrustedPlayerState = readTrustedPlayerState
local trustedServerWailsTable = Wails
local SERVER_WAILS_METATABLE_LOCK = 'Wails:server-locked'
local serverWailsMetatable = {
    __newindex = function(_, key)
        logDev('blocked server Wails API mutation: ' .. tostring(key))
    end,
    __metatable = SERVER_WAILS_METATABLE_LOCK,
}
setmetatable(trustedServerWailsTable, serverWailsMetatable)

CreateThread(function()
    local trustedDebugGetMetatable = debug and debug.getmetatable
    local trustedDebugSetMetatable = debug and debug.setmetatable
    while true do
        Wait(1000)
        if trustedRawget(trustedServerWailsTable, 'GetTrustedPlayerState') ~= trustedGetTrustedPlayerState then
            trustedRawset(trustedServerWailsTable, 'GetTrustedPlayerState', trustedGetTrustedPlayerState)
            logDev('restored server Wails.GetTrustedPlayerState')
        end
        if trustedDebugGetMetatable and trustedDebugSetMetatable then
            local ok, current = trustedPcall(trustedDebugGetMetatable, trustedServerWailsTable)
            if not ok or current ~= serverWailsMetatable then
                trustedPcall(trustedDebugSetMetatable, trustedServerWailsTable, serverWailsMetatable)
                logDev('restored server Wails metatable')
            end
        end
    end
end)

-- Panel-only view model. Some OneSync builds omit speed/ammo/model reads, so the live dashboard may
-- use the authenticated client's bounded display snapshot as a fallback. This function must never
-- be consumed by detections or ban decisions.
local function readPlayerState(playerId)
    local state = readTrustedPlayerState(playerId)
    if not state then return nil end

    local clientState = clientLiveState[tonumber(playerId)]
    if clientState then
        if clientState.speed ~= nil then state.speed = clientState.speed end
        if clientState.weapon ~= nil then state.weapon = clientState.weapon end
        if clientState.ammo ~= nil then state.ammo = clientState.ammo end
        if clientState.vehicle ~= nil then state.vehicle = clientState.vehicle ~= false and clientState.vehicle or nil end
    end

    return state
end

local function broadcastLiveState()
    local connectedPlayers = GetPlayers()
    local players = {}

    for _, playerId in ipairs(connectedPlayers) do
        local ok, state = pcall(readPlayerState, playerId)
        if ok and state then
            table.insert(players, state)
        elseif not ok then
            -- readPlayerState threw (some native call failed) — logged so a dropped player is
            -- visible instead of just silently missing from the batch.
            logDev(('live-state: failed to read player %s: %s'):format(tostring(playerId), tostring(state)))
        end
        -- ok and not state means GetPlayerPed was 0 (still spawning) — expected, not logged.
    end

    local result = callIngress(
        function(playersJson, requestId)
            ingress():wailsSyncLiveState(playersJson, requestId)
        end,
        10000,
        json.encode(players)
    )

    if not result.ok then
        logDev('live-state broadcast failed: ' .. tostring(result.error or 'unknown error'))
    end
end

-- Live-state loop with dynamic interval
CreateThread(function()
    while true do
        Wait(getLiveStateInterval())
        if ingress():wailsIsConnected() then
            broadcastLiveState()
        end
    end
end)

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
    local ok, data = pcall(json.decode, payloadJson)
    if not ok or type(data) ~= 'table' then return nil end
    return data
end

-- Panel configuration changes are pushed over the already-authenticated ingress socket so an
-- open server session does not keep a stale gameplay-proof setting until its next reconnect.
AddEventHandler('wails:push:configuration:update', function(capability, payloadJson)
    if not guardInternalEvent(capability, 'wails:push:configuration:update') then return end
    local data = decodeJsonTable(payloadJson)
    if not data then return end
    if type(data.runtimeSettings) == 'table' then
        Wails.RuntimeSettings = data.runtimeSettings
        logDev('runtime settings updated')
    end
    if type(data.gameplayProofEnabled) ~= 'boolean' then return end
    gameplayProofEnabled = data.gameplayProofEnabled
    if not gameplayProofEnabled then
        -- Resolve and clear any capture that was waiting for a now-disabled upload. This lets the
        -- ban continue immediately and prevents a queued finalize from attaching stale evidence.
        for captureSrc, capture in pairs(pendingEvidenceCaptures) do
            pendingEvidenceCaptures[captureSrc] = nil
            capture.promise:resolve(nil)
        end
    end
    for _, playerId in ipairs(GetPlayers()) do
        local target = tonumber(playerId)
        if target then
            sendSecureControl(target, 'gameplay_proof_update', { enabled = gameplayProofEnabled }, 1)
        end
    end
    logDev('gameplay proof updated: ' .. tostring(gameplayProofEnabled))
end)

-- NUI -> client -> server evidence relay. Every phase must match a capture the server itself
-- initiated for this exact source; a client can never upload arbitrary evidence for another
-- player or attach a clip to a ban of its choosing.
local function handleSecureEvidenceUpload(src, data)
    if not gameplayProofEnabled then
        logDev('evidence upload REJECTED src=' .. tostring(src) .. ': gameplay proof disabled')
        return
    end
    -- Diagnostic only (temporary, DEV is currently true): every previous early-return in this
    -- handler failed completely silently (no log on either side) - client.lua's NUI callback acks
    -- the browser immediately after firing TriggerServerEvent, regardless of whether THIS handler
    -- ever runs or what it decides, so a client-side "ack ok" proves nothing about server receipt.
    -- Logging every rejection path here is what actually tells us where a capture is really dying.
    if not allowRequest(src, 'evidence') then
        logDev('evidence upload REJECTED src=' .. tostring(src) .. ': rate limited')
        return
    end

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

    logDev(('evidence upload src=%d phase=%s%s'):format(
        src, data.phase,
        data.phase == 'chunk' and (' kind=' .. tostring(data.kind) .. ' chunkIndex=' .. tostring(data.chunkIndex) .. ' base64Len=' .. tostring(data.chunkBase64 and #data.chunkBase64)) or ''
    ))

    if data.phase == 'begin' then
        if type(data.mimeType) ~= 'string' or #data.mimeType > 64 then
            logDev('evidence upload REJECTED src=' .. tostring(src) .. ': begin phase invalid mimeType')
            return
        end
        local payload = json.encode({
            captureId = capture.captureId,
            playerId = src,
            playerName = GetPlayerName(src) or ('#' .. src),
            playerLicense = GetPlayerIdentifierByType(src, 'license') or ('unknown:' .. src),
            detectionType = capture.detectionType,
            reason = capture.reason,
            mimeType = data.mimeType,
        })
        local ok, deliveredOrErr = pcall(function() return ingress():wailsEvidenceStart(payload) end)
        if not ok then
            logDev('evidence upload begin phase THREW src=' .. tostring(src) .. ': ' .. tostring(deliveredOrErr))
        elseif deliveredOrErr == false then
            logDev('evidence upload begin phase NOT SENT src=' .. tostring(src) .. ': ingress WebSocket not connected')
        end
    elseif data.phase == 'chunk' then
        if type(data.chunkIndex) ~= 'number' or data.chunkIndex < 0 or data.chunkIndex ~= math.floor(data.chunkIndex) then
            logDev('evidence upload REJECTED src=' .. tostring(src) .. ': chunk phase invalid chunkIndex ' .. tostring(data.chunkIndex))
            return
        end
        -- ui.js's EVIDENCE_UPLOAD_CHUNK_BYTES (2KB raw, shrunk 2026-07-22 - see ui.js for why)
        -- base64-encodes to ~2732 chars max; 4000 leaves margin on the decrypted plaintext without
        -- allowing a chunk large enough to blow the Secure Transport v2 wire-frame budget again.
        if type(data.chunkBase64) ~= 'string' or #data.chunkBase64 == 0 or #data.chunkBase64 > 4000 then
            logDev('evidence upload REJECTED src=' .. tostring(src) .. ': chunk phase invalid chunkBase64 length ' .. tostring(data.chunkBase64 and #data.chunkBase64))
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
        elseif deliveredOrErr == false then
            logDev('evidence upload chunk ' .. tostring(data.chunkIndex) .. ' NOT SENT src=' .. tostring(src) .. ': ingress WebSocket not connected')
        end
    elseif data.phase == 'finalize' then
        -- 8MB max clip / 2KB chunks (see EVIDENCE_MAX_UPLOAD_BYTES/EVIDENCE_UPLOAD_CHUNK_BYTES in
        -- ui.js, shrunk 2026-07-22 to fit under the Secure Transport v2 encryption envelope) =
        -- 4096 chunks max; 4200 leaves a small margin.
        if type(data.totalChunks) ~= 'number' or data.totalChunks < 0 or data.totalChunks > 4200 then
            logDev('evidence upload REJECTED src=' .. tostring(src) .. ': finalize phase invalid totalChunks ' .. tostring(data.totalChunks))
            return
        end
        -- No separate screenshot phase anymore (removed 2026-07-22): ingress-api derives the
        -- ban-detail thumbnail from the clip's own first frame server-side, so the ban itself
        -- (blocked on this whole round-trip, see requestBanEvidence below) no longer waits on a
        -- second client upload pass.
        local payload = json.encode({
            captureId = capture.captureId,
            totalChunks = math.floor(data.totalChunks),
        })
        local result = callIngress(function(payloadJson, requestId)
            ingress():wailsEvidenceFinalize(payloadJson, requestId)
        end, 15000, payload)

        pendingEvidenceCaptures[src] = nil
        if result.ok and result.data and type(result.data.evidenceUrl) == 'string' then
            logDev('evidence upload finalize OK src=' .. tostring(src) .. ': ' .. tostring(result.data.evidenceUrl))
            capture.promise:resolve({
                evidenceUrl = result.data.evidenceUrl,
                evidenceHash = type(result.data.evidenceHash) == 'string' and result.data.evidenceHash or nil,
            })
        else
            logDev('evidence capture failed for ' .. tostring(src) .. ': ' .. tostring(result.error or 'finalize_failed'))
            capture.promise:resolve(nil)
        end
    end
end
secureMessageHandlers.evidence_upload = handleSecureEvidenceUpload

local function sanitizeClientLiveState(data)
    if type(data) ~= 'table' then return nil end
    local state = {}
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
        noteAcceptedLiveState(src, os.time() * 1000)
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

local function relayToTargetPlayer(payloadJson, messageType)
    local data = decodeJsonTable(payloadJson)
    if not data then
        logDev(('webrtc: bad push payload for %s'):format(messageType))
        return
    end

    local playerId = tonumber(data.playerId)
    if not playerId then
        logDev(('webrtc: push for %s missing a valid playerId'):format(messageType))
        return
    end

    -- Re-encode inside the encrypted per-player control session; no static client event remains.
    if not sendSecureControl(playerId, messageType, data) then
        logDev(('webrtc: encrypted push failed for %s to %s'):format(messageType, tostring(playerId)))
    end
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
        local playerId = tonumber(data.playerId)
        local probe = playerId and heartbeatWebrtcProbes[playerId] or nil
        if type(data.probeId) ~= 'string' or type(data.streamId) ~= 'string'
            or not probe or probe.probeId ~= data.probeId
            or os.time() * 1000 > probe.deadlineAt
        then
            logDev('webrtc: rejected mismatched or expired heartbeat probe stream request')
            return
        end
        probe.streamId = data.streamId
    end
    relayToTargetPlayer(payloadJson, 'webrtc_start_stream')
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
    relayToTargetPlayer(payloadJson, 'webrtc_stop_stream')
end)

local function handleSecureWebrtcClientEvent(src, body)
    if not allowRequest(src, 'webrtc') then return end
    if type(body) ~= 'table' or type(body.eventType) ~= 'string' or #body.eventType > 64 or type(body.data) ~= 'table' then
        logDev('webrtc: invalid decrypted client payload')
        return
    end
    local eventType = body.eventType
    local data = body.data
    if type(data.streamId) ~= 'string' or #data.streamId > 128 then
        logDev(('webrtc: bad client event payload (%s)'):format(tostring(eventType)))
        return
    end

    if eventType == 'heartbeat_probe_health' then
        handleHeartbeatWebrtcProbeHealth(src, data)
        return
    end

    local payload = json.encode({
        eventType = eventType,
        streamId = data.streamId,
        data = data,
    })

    local result = callIngress(
        function(payloadJson, requestId)
            ingress():wailsSyncWebrtcEvent(payloadJson, requestId)
        end,
        10000,
        payload
    )

    if not result.ok then
        logDev(('failed to relay WebRTC client event (%s): %s'):format(tostring(eventType), tostring(result.error or 'unknown error')))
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

    local serverId = tonumber(data.serverId)
    if not serverId or GetPlayerName(serverId) == nil then
        logDev('player:ban push for a non-connected server id: ' .. tostring(data and data.serverId))
        return
    end

    local reason = (type(data.reason) == 'string' and #data.reason > 0) and data.reason or 'Manual ban'
    reportAndBanPlayer(serverId, 'Manuell', reason, true)
end)

-- ===========================================================================
-- Native value watcher — Panel-triggered, admin/dev-only diagnostic tool.
--
-- Toggled ONLY from the Panel (Live-Players tab), gated there to Wails staff/admin — this server
-- never starts a watch on its own and a client can never request to be watched. On enable, this
-- server targets ONE connected player's client (see client.lua's own native-watch section) via
-- TriggerClientEvent, which runs a large best-effort Is*/Get*(ped) native list locally (client
-- context has more of these reliably; see client.lua header for why) and reports value CHANGES
-- back over wails:reportNativeWatch — validated/capped here like any other client-triggered event
-- (this is a NEW client->server channel, so it gets the same B1/B3-style discipline as detection
-- reports: session token check, rate limit, and a strict shape/size cap on the reported data).
--
-- On top of relaying the client's own reports, this section ALSO runs its own periodic, purely
-- server-authoritative cross-check for the small subset of natives OneSync makes readable server-
-- side (see readPlayerState above) — e.g. IsPedInAnyVehicle. If the client's reported value and
-- this server's own OneSync-read value disagree for >= NATIVE_WATCH_MISMATCH_THRESHOLD_MS, that's
-- logged as a distinct "mismatch" entry: a client native lying about entity state (the classic
-- symptom of a client-side native hook) shows up here even though this file can never see the hook
-- itself. No judgment/ban is made here — same as Wails.GetTrustedPlayerState, this only exposes a
-- trustworthy signal for a human (or a future Wails.Report-based detection) to act on.
-- ===========================================================================

-- Keep the state on Wails rather than introducing another local in the fused
-- top-level chunk. Lua counts the chunk's locals against its 200-register limit;
-- the callback wiring remains grouped in this lexical scope.
do
Wails.NativeWatch = Wails.NativeWatch or {
    CHECK_INTERVAL_MS = 500,
    MISMATCH_THRESHOLD_MS = 1000,
    MAX_CHANGES_PER_REPORT = 50,
    MAX_NATIVE_NAME_LEN = 64,
    MAX_STRING_VALUE_LEN = 128,
}

-- [serverId] = true while a watch session is active for that player.
Wails.NativeWatch.active = {}
-- [serverId] = { [nativeName] = lastReportedValue } — cache of the client's own latest reports,
-- read by the cross-check loop below.
Wails.NativeWatch.lastClientValue = {}
-- [serverId] = { [nativeName] = GetGameTimer() timestamp a disagreement was FIRST observed }.
Wails.NativeWatch.mismatchSince = {}
-- [serverId] = { [nativeName] = true } once a sustained mismatch has been reported, so it isn't
-- re-reported every check tick — cleared as soon as the values agree again.
Wails.NativeWatch.mismatchReported = {}

-- The subset of watched natives this server can ALSO read itself via OneSync (single ped arg,
-- same trust model as readPlayerState). Deliberately small and extensible — only add an entry once
-- you've confirmed the native is genuinely server-readable under OneSync on this build.
Wails.NativeWatch.crossCheckNatives = {
    IsPedInAnyVehicle = function(ped) return IsPedInAnyVehicle(ped, false) end,
    IsPedSwimming = function(ped) return IsPedSwimming(ped) end,
}

function Wails.NativeWatch.stop(serverId)
    if Wails.NativeWatch.active[serverId] then
        sendSecureControl(serverId, 'native_watch_set_enabled', { enabled = false })
    end
    Wails.NativeWatch.active[serverId] = nil
    Wails.NativeWatch.lastClientValue[serverId] = nil
    Wails.NativeWatch.mismatchSince[serverId] = nil
    Wails.NativeWatch.mismatchReported[serverId] = nil
end

function Wails.NativeWatch.start(serverId)
    if not sendSecureControl(serverId, 'native_watch_set_enabled', { enabled = true }) then
        return false
    end
    Wails.NativeWatch.active[serverId] = true
    Wails.NativeWatch.lastClientValue[serverId] = {}
    Wails.NativeWatch.mismatchSince[serverId] = {}
    Wails.NativeWatch.mismatchReported[serverId] = {}
    return true
end

function Wails.NativeWatch.sendReport(serverId, changes)
    if not ingress():wailsIsConnected() then return end
    local payload = json.encode({ serverId = serverId, changes = changes })
    local result = callIngress(function(p, requestId)
        ingress():wailsReportNativeWatch(p, requestId)
    end, 10000, payload)
    if not result.ok then
        logDev('native-watch report failed: ' .. tostring(result.error or 'unknown error'))
    end
end

function Wails.NativeWatch.isSimpleScalar(v)
    local t = type(v)
    if t == 'boolean' or t == 'number' or t == 'nil' then return true end
    if t == 'string' then return #v <= Wails.NativeWatch.MAX_STRING_VALUE_LEN end
    return false
end

--- Client-reported change entries are fully client-controlled input on a NEW channel — never
--- trust the shape/size blindly. Caps the array length, restricts `native` to a short plain
--- string, and restricts `from`/`to` to simple JSON scalars (no nested tables/huge strings). Drops
--- individual malformed entries rather than rejecting the whole batch.
function Wails.NativeWatch.sanitizeChanges(changes)
    if type(changes) ~= 'table' then return nil end
    local sanitized = {}
    for i, entry in ipairs(changes) do
        if i > Wails.NativeWatch.MAX_CHANGES_PER_REPORT then break end
        if type(entry) == 'table'
            and type(entry.native) == 'string'
            and #entry.native > 0 and #entry.native <= Wails.NativeWatch.MAX_NATIVE_NAME_LEN
            and Wails.NativeWatch.isSimpleScalar(entry.from)
            and Wails.NativeWatch.isSimpleScalar(entry.to) and entry.to ~= nil
        then
            table.insert(sanitized, { native = entry.native, from = entry.from, to = entry.to })
        end
    end
    return sanitized
end

-- Panel -> this server: start/stop watching one connected player. `enabled=false` for a player not
-- currently watched, or a stale/disconnected serverId, is a harmless no-op either way.
AddEventHandler('wails:push:player:watchNatives', function(capability, payloadJson)
    if not guardInternalEvent(capability, 'wails:push:player:watchNatives') then return end
    local data = decodeJsonTable(payloadJson)
    if not data then return end

    local serverId = tonumber(data.serverId)
    if not serverId then return end

    if data.enabled then
        if GetPlayerName(serverId) == nil then
            logDev('watchNatives: target not connected: ' .. tostring(serverId))
            return
        end
        if Wails.NativeWatch.start(serverId) then
            logDev('watchNatives: started for ' .. tostring(serverId))
        else
            logDev('watchNatives: secure transport unavailable for ' .. tostring(serverId))
        end
    else
        Wails.NativeWatch.stop(serverId)
        logDev('watchNatives: stopped for ' .. tostring(serverId))
    end
end)

-- Client -> this server: periodic batch of native value changes from the watched client's own
-- local loop (see client.lua). Hardened like any other client-triggered event.
function Wails.NativeWatch.handleSecure(src, body)
    if not Wails.NativeWatch.active[src] then
        -- Not currently being watched (never started, or already stopped/disconnected) — don't
        -- trust a client's own claim about whether it should be reporting.
        logDev('ignoring native-watch report from ' .. src .. ': not currently watched')
        return
    end
    if not allowRequest(src, 'nativewatch') then
        logDev('rate-limited native-watch report from ' .. src)
        return
    end

    local changes = Wails.NativeWatch.sanitizeChanges(type(body) == 'table' and body.changes or nil)
    if not changes or #changes == 0 then
        logDev('native-watch report from ' .. src .. ' had no valid changes after sanitizing')
        return
    end

    local cache = Wails.NativeWatch.lastClientValue[src]
    if cache then
        for _, entry in ipairs(changes) do
            cache[entry.native] = entry.to
        end
    end

    logDev(('native-watch: relaying %d change(s) from %s'):format(#changes, tostring(src)))
    Wails.NativeWatch.sendReport(src, changes)
end
secureMessageHandlers.native_watch = Wails.NativeWatch.handleSecure

AddEventHandler('playerDropped', function()
    Wails.NativeWatch.stop(source)
end)

-- Server-authoritative cross-check loop: compares the watched client's latest self-reported value
-- against this server's own OneSync read for the natives in CROSS_CHECK_NATIVES, and reports a
-- sustained (>= NATIVE_WATCH_MISMATCH_THRESHOLD_MS) disagreement exactly once per mismatch episode.
CreateThread(function()
    while true do
        Wait(Wails.NativeWatch.CHECK_INTERVAL_MS)
        for serverId in pairs(Wails.NativeWatch.active) do
            local ped = GetPlayerPed(serverId)
            if not ped or ped == 0 or GetPlayerName(serverId) == nil then
                Wails.NativeWatch.stop(serverId)
            else
                local clientValues = Wails.NativeWatch.lastClientValue[serverId]
                local now = GetGameTimer()
                for nativeName, serverFn in pairs(Wails.NativeWatch.crossCheckNatives) do
                    local clientValue = clientValues and clientValues[nativeName]
                    if clientValue ~= nil then
                        local ok, serverValue = pcall(serverFn, ped)
                        if ok then
                            if clientValue ~= serverValue then
                                Wails.NativeWatch.mismatchSince[serverId] = Wails.NativeWatch.mismatchSince[serverId] or {}
                                if not Wails.NativeWatch.mismatchSince[serverId][nativeName] then
                                    Wails.NativeWatch.mismatchSince[serverId][nativeName] = now
                                elseif not (Wails.NativeWatch.mismatchReported[serverId] and Wails.NativeWatch.mismatchReported[serverId][nativeName]) then
                                    if (now - Wails.NativeWatch.mismatchSince[serverId][nativeName]) >= Wails.NativeWatch.MISMATCH_THRESHOLD_MS then
                                        Wails.NativeWatch.mismatchReported[serverId] = Wails.NativeWatch.mismatchReported[serverId] or {}
                                        Wails.NativeWatch.mismatchReported[serverId][nativeName] = true
                                        -- native-watch test print, silenced 2026-07-23 (was already DEV-gated via logDev)
                                        -- logDev(('native-watch MISMATCH %s for %s: client=%s server=%s'):format(
                                        --     nativeName, tostring(serverId), tostring(clientValue), tostring(serverValue)
                                        -- ))
                                        Wails.NativeWatch.sendReport(serverId, { {
                                            native = nativeName,
                                            from = clientValue,
                                            to = serverValue,
                                            mismatch = true,
                                            mismatchDurationMs = now - Wails.NativeWatch.mismatchSince[serverId][nativeName],
                                        } })
                                    end
                                end
                            else
                                -- Values agree again — clear tracking so a NEW sustained mismatch
                                -- later is reported as its own episode.
                                if Wails.NativeWatch.mismatchSince[serverId] then Wails.NativeWatch.mismatchSince[serverId][nativeName] = nil end
                                if Wails.NativeWatch.mismatchReported[serverId] then Wails.NativeWatch.mismatchReported[serverId][nativeName] = nil end
                            end
                        end
                    end
                end
            end
        end
    end
end)

end -- native-watch scope

-- ===========================================================================
-- Remote console (ehemals stuff/server/console.lua)
--
-- Executes a command sent from the Panel via FXServer's ExecuteCommand native and reports back
-- a confirmation log entry over the existing log path (Console page). Arrives as a server push
-- (Panel -> FiveM), same generic downstream channel as WebRTC. ExecuteCommand gives no return
-- value / captured stdout, so this reports only that the command ran (or didn't), not its output.
-- ===========================================================================

AddEventHandler('wails:push:console:execute', function(capability, payloadJson)
    if not guardInternalEvent(capability, 'wails:push:console:execute') then return end
    local data = decodeJsonTable(payloadJson)
    if not data or type(data.command) ~= 'string' then
        logDev('console: bad execute payload')
        return
    end

    log(('Remote console: %s'):format(data.command))

    local execOk, execErr = pcall(function()
        trustedExecuteCommand(data.command)
    end)

    local logsJson = json.encode({
        {
            severity = execOk and 'info' or 'warning',
            category = 'Remote-Konsole',
            message = execOk and ('Command executed: %s'):format(data.command) or
                ('Command failed: %s (%s)'):format(data.command, tostring(execErr)),
        },
    })

    local result = callIngress(
        function(payload, requestId)
            ingress():wailsReportLogs(payload, requestId)
        end,
        10000,
        logsJson
    )

    if not result.ok then
        logDev('failed to report remote-console log: ' .. tostring(result.error or 'unknown error'))
    end
end)
