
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
    reason = clampReasonBytes(reason)
    if reason == '' or not reason:find('%S') then return 'Detection' end
    if type(utf8) ~= 'table' or type(utf8.len) ~= 'function' then return 'Detection' end
    local validUtf8, length = pcall(utf8.len, reason)
    if not validUtf8 or length == nil then return 'Detection' end
    return reason
end

-- One player's identifier list may never exceed this. The same number is enforced in two other
-- places and the three are a single contract: validateAdmissionIdentifiers rejects a longer list
-- at the door, and MAX_PLAYER_IDENTIFIERS in the panel's handlers.ts rejects a longer payload on
-- the wire. Raising it here alone silently breaks every panel upload for the affected player.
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

    -- Account identifiers and the three client fingerprints first, hardware tokens last, and the
    -- whole list capped at MAX_PLAYER_IDENTIFIERS. Order is what makes the cap safe: if anything
    -- has to be dropped it must be the most numerous and least identifying entries, never the
    -- license the ban is keyed on.
    --
    -- The cap exists because this list is a contract with two other places that both enforce 64 -
    -- validateAdmissionIdentifiers below, and MAX_PLAYER_IDENTIFIERS in the panel's handlers.ts.
    -- Producing more than that used to be silently possible (8 account identifiers + one hwid per
    -- reported token + 3 fingerprints), and the panel then rejected every payload about that
    -- player with invalid_body - including their ban, which left them locally blocked by an
    -- overlay no snapshot could ever clear.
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

    -- Collected separately and sorted so the same player yields the same set every session: the
    -- ban receipt comparison in the panel is by set membership, and an unstable truncation would
    -- turn an offline replay of the same ban into a ban_id_conflict.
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

-- Prevents duplicate concurrent ban pipelines for one player. Values are connection-epoch-bound
-- operations; stronger infrastructure tamper may supersede a slow gameplay evidence operation.
-- is in flight. This is what stops a flood of tamper/detection events from spawning dozens of
-- parallel bans — it replaces the old shared rate-bucket that gated the tamper handlers (which a
-- cheater could drain to suppress their own ban).
local banInProgress = {}

-- Per-src, per-class token buckets. A class refills to full BURST once a full WINDOW has elapsed
-- (no fractional accrual). Separate classes so live WebRTC signaling can't starve detection
-- reports. Cleared per-src on playerDropped.
local RATE_LIMITS = {
    detection = { burst = 12, window = 10000 },
    installed = { burst = 80, window = 10000 },
    installedEvent = { burst = 512, window = 10000 },
    webrtc = { burst = 32, window = 10000 }, -- bounded trickle ICE; active/in-flight caps apply too
    nativewatch = { burst = 60, window = 10000 }, -- ~6/s sustained, margin over the ~4/s client report cadence
    nativeinvariant = { burst = 12, window = 60000 }, -- thresholded telemetry, never per-sample
    livestate = { burst = 12, window = 10000 }, -- one display-only snapshot per second
    -- Ped identity cross-check sample: a fixed 4s client cadence (2.5/10s). The margin covers
    -- scheduler jitter and a reconnect, nothing more - the lane judges one sample per sequence
    -- number, so extra frames cannot buy an attacker a faster verdict.
    pedidentity = { burst = 8, window = 10000 },
    -- Client sends one heartbeat every 2s (~5/10s, lowered from 5s/~2 the same day the crypto got
    -- cheap enough to afford it) - a burst of 15 keeps the same 3x margin for jitter and a rapid
    -- reconnect without opening the door to sustained flooding. Also covers the occasional
    -- heartbeat processing also covers the occasional server-driven refill, which happens far less
    -- often than a normal heartbeat tick and needs no headroom of its own. Renamed from "transport"
    -- 2026-07-24: this bucket used to also cover the now-removed encrypted challenge/ack cycle
    -- (48/10s, sized for that cadence); the heartbeat is its only consumer left, and it never
    -- needed anywhere near that much headroom.
    heartbeat = { burst = 15, window = 10000 },
    -- Grossly malformed public heartbeat calls cannot be identity-bound, so they are ignored and
    -- the normal timeout remains the fail-closed authority. Limit only their diagnostic writes in
    -- a separate bucket; stale junk must never consume a valid session's heartbeat allowance.
    heartbeatMalformedLog = { burst = 2, window = 10000 },
    -- A max-size capture is 256 16KiB latent chunks (see Wails/web/ui.js) plus begin+finalize. Keep this
    -- dedicated ceiling in lockstep with ingress-api so the accepted 4MiB contract cannot be cut
    -- in half by a lower pre-handler rate bucket. The browser waits for a durable server ACK after
    -- every chunk, so this larger ceiling does not create an unbounded client flood.
    evidence = { burst = 264, window = 10000 },
    init = { burst = 2, window = 10000 }, -- resource-restart recovery only; never a bulk endpoint
    -- Auto Clientloader broker. A converted resource polls once a second until the broker confirms
    -- it, then every 15s as a safety net, so a large base produces a real burst while a player's
    -- resources start. `request` is the expensive kind (resource-state and metadata reads plus a
    -- reply), which is exactly why it may not be unbounded.
    clientloader = { burst = 240, window = 10000 },
    -- Chunk acknowledgements are paced by the server's own send rate, but a client must not be
    -- able to spin them faster than that on its own.
    clientloaderack = { burst = 512, window = 10000 },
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
    local refillElapsed = WailsSessionSecurityPrivate.timerElapsed(now, bucket.lastRefillAt)
    if refillElapsed >= cfg.window then
        bucket.tokens = cfg.burst
        bucket.lastRefillAt = now
    end
    if bucket.tokens <= 0 then return false end
    bucket.tokens = bucket.tokens - 1
    return true
end

local function ingress() return exports[resourceName] end
local internalCapabilityOk, internalEventCapability = trustedPcall(function()
    WailsSessionSecurityPrivate.resourceBootId = ingress():wailsResourceBootId()
    return ingress():wailsInternalCapability()
end)
-- Seed for the shared-layer event tokenization ported from WaveShield (see stuff/shared/shared.lua).
-- Published as GlobalState so every installed resource - and every client - derives the identical
-- substitution without a round trip, and reshuffled per resource boot so a routing name learned in
-- one session is worthless in the next. It is a routing seed, not a secret: a client necessarily
-- has to derive the same names, so nothing about it is a trust boundary - the per-trigger signature
-- is what rejects a forged event, and the server stays authoritative either way.
--
-- Set before any managed resource can register a handler: shared.lua falls back to the untokenized
-- route while this is missing, so a late seed would silently leave the first registrations on the
-- old path for the rest of the boot. Block-scoped rather than a top-level local because this file
-- is one main function and every top-level local counts against the 200 limit for the whole file.
do
    local seedOk, seed = trustedPcall(function()
        return ingress():wailsResourceBootId()
    end)
    if seedOk and type(seed) == 'string' and #seed == 64 then
        trustedPcall(function() GlobalState.wailsEventSubstitutionSeed = seed end)
    end
end
if not internalCapabilityOk
    or type(internalEventCapability) ~= 'string'
    or #internalEventCapability ~= 64
    or type(WailsSessionSecurityPrivate.resourceBootId) ~= 'string'
    or #WailsSessionSecurityPrivate.resourceBootId ~= 64
    or WailsSessionSecurityPrivate.resourceBootId:match('^[0-9a-f]+$') == nil
then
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
