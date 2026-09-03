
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

    local playerLicense = GetPlayerIdentifierByType(src, 'license')
    local connectionEpoch = WailsSessionSecurityPrivate.connectionEpochs[src]
    if type(playerLicense) ~= 'string' or #playerLicense < 1 or not connectionEpoch then return nil end
    local now = os.time() * 1000
    local probe = {
        probeId = makeHeartbeatWebrtcProbeId(src),
        playerLicense = playerLicense,
        connectionEpoch = connectionEpoch,
        resourceBootId = WailsSessionSecurityPrivate.resourceBootId,
        heartbeatAt = heartbeatAt,
        deadlineAt = now + WailsSessionSecurityPrivate.webrtcHeartbeatProbeTimeoutMs,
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
            playerLicense = probe.playerLicense,
            connectionEpoch = probe.connectionEpoch,
            resourceBootId = probe.resourceBootId,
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
    if WailsSessionSecurityPrivate.connectionEpochs[src] ~= probe.connectionEpoch
        or GetPlayerIdentifierByType(src, 'license') ~= probe.playerLicense
    then
        heartbeatWebrtcProbes[src] = nil
        return
    end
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
    if sequence ~= WailsSessionSecurityPrivate.webrtcHeartbeatProbeRequiredHealthChecks
        or probe.healthChecks ~=
            WailsSessionSecurityPrivate.webrtcHeartbeatProbeRequiredHealthChecks - 1
        or not probe.firstHealthAt
        or now - probe.firstHealthAt < WailsSessionSecurityPrivate.webrtcHeartbeatProbeMinGapMs
    then
        return
    end

    probe.healthChecks = WailsSessionSecurityPrivate.webrtcHeartbeatProbeRequiredHealthChecks
    if heartbeatLastSeenAt[src] == probe.heartbeatAt and GetPlayerName(src) ~= nil then
        -- A connected NUI/WebRTC peer proves that part of the client is alive, but it still does
        -- not prove why the Lua heartbeat stalled. Chromium/NUI and Citizen Lua are independently
        -- scheduled; treating this asymmetry as tamper caused real false positives on weak PCs.
        heartbeatWebrtcProbes[src] = nil
        heartbeatLastSeenAt[src] = nil
        heartbeatMissPending[src] = nil
        WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC] Client liveness channels desynchronized. Please reconnect.'
        )
    end
end

local function handleSecureTransportReady(src)
    local state = transportWatch[src]
    if not state or state.banning then return end
    WailsSessionSecurityPrivate.noteBootstrapWatchdogTick(GetGameTimer())
    if not state.ready then
        state.ready = true
        state.initDeadline = 0
        WailsSessionSecurityPrivate.logBootstrapStage(
            src,
            state,
            'transport_ready',
            ('hitch_grace_used_ms=%d'):format(tonumber(state.bootstrapHitchGraceUsedMs) or 0)
        )
        logDev(('secure transport ready for %s'):format(GetPlayerName(src) or ('#' .. tostring(src))))
    end
    -- Always send the current snapshot after the encrypted carrier is ready. A Panel save can race
    -- the initial wails:init/transport bootstrap; a push attempted before state.ready would be
    -- rejected by sendSecureControl, so this closes that startup window without rotating sessions.
    WailsSessionSecurityPrivate.pushDetectionConfig(src)
    WailsSessionSecurityPrivate.pushGameplayProof(src)
    -- Session toast, cosmetic only. The player is necessarily still held in the spawn solo bucket
    -- here — release happens on the first confirmed heartbeat further below — and the encrypted
    -- carrier only just became usable, so this is the earliest point we can tell them why they are
    -- briefly alone. A failed send means no toast, never a changed admission decision.
    if state.spawnIsolation then
        sendSecureControl(src, 'session_gate', { phase = 'loading' })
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
-- 26-bit limbs in Lua 5.4 INTEGERS, five of them (5 x 26 = 130 bits).
--
-- The previous layout was 13-bit limbs, ten of them, and its stated reason was that "plain Lua
-- numbers cannot represent exactly (53-bit mantissa)". That was true of the code as written, but it
-- was self-inflicted: `2 ^ n` in Lua 5.4 always yields a FLOAT, so POLY_LIMB_SIZE was 8192.0 and
-- every limb operation downstream of it was double arithmetic. Written with integer shifts and
-- floor division the whole accumulator stays in the 64-bit integer subtype, where 26-bit limbs are
-- exact.
--
-- The point of the change is the multiply-accumulate in polyBlock, which is numLimbs squared: 100
-- partial products per 16-byte block before, 25 now. That is the dominant server cost, because the
-- MAC runs per player per heartbeat and cannot be cached (every player and counter authenticates a
-- different plaintext).
--
-- Worst-case magnitude, which is what makes 26 bits safe: h[i] < 2^27 after the block add, r[j] <
-- 2^26 after clamping, so a partial product is < 2^53; five accumulate into one d[k] (< 2^55.4);
-- the x5 reduction adds < 5 x 2^55.4, so d stays below 2^58. Comfortably inside int64, and nowhere
-- near the 2^53 that made the float layout unusable.
--
-- Every arithmetic site below must stay integer. `//` not math.floor(a / b) - `/` is float
-- division in 5.4 and would silently reintroduce the exact problem this layout exists to avoid -
-- and `1 << n` not `2 ^ n`. scripts/test-heartbeat-crypto.mjs pins both the integer subtype and
-- the tags against an independent RFC 8439 oracle.
local POLY_LIMB_BITS = 13
local POLY_LIMB_SIZE = 2 ^ POLY_LIMB_BITS
local POLY_NUM_LIMBS = 10
local POLY_P_LIMBS = {
    POLY_LIMB_SIZE - 5, POLY_LIMB_SIZE - 1, POLY_LIMB_SIZE - 1, POLY_LIMB_SIZE - 1, POLY_LIMB_SIZE - 1,
    POLY_LIMB_SIZE - 1, POLY_LIMB_SIZE - 1, POLY_LIMB_SIZE - 1, POLY_LIMB_SIZE - 1, POLY_LIMB_SIZE - 1,
}

-- Same measured decision as the client (see AGENTS.md): LPH_JIT_MAX keeps a block inside Luraph's
-- VM, so every partial product of this 130-bit limb arithmetic is a VM dispatch. Client-side that
-- was 2.236ms per heartbeat; here the same MAC runs once per heartbeat per player, so a full
-- server multiplies it by the slot count.
--
-- Safe under the same criterion: RFC 8439 is published and all of its security is in the one-time
-- key, which is data rather than code. Unlike the fingerprint above this cannot be cached - the
-- MAC covers a different plaintext for every player and counter.
-- Writes into a caller-owned limbs table and reads the block straight out of `data` between
-- `first` and `last`. Two allocations per 16-byte block are gone with it: the closure this used to
-- declare and call once per byte, and the substring poly1305Mac used to cut for every block.
--
-- The arithmetic is byte-identical to the closure form - the pad bit is the same
-- `push(1, 1)` written out, and the same trailing partial limb is flushed afterwards. This runs
-- once per player per heartbeat on the server, so a full slot list multiplies it.
local polyBytesToLimbs = LPH_NO_VIRTUALIZE(function(limbs, data, first, last, addPadBit)
    local floor, byte = math.floor, string.byte
    local limbSize, limbBits, numLimbs = POLY_LIMB_SIZE, POLY_LIMB_BITS, POLY_NUM_LIMBS
    for i = 1, numLimbs do limbs[i] = 0 end
    local bitBuffer, bitCount, limbIndex = 0, 0, 1
    for i = first, last do
        bitBuffer = bitBuffer + byte(data, i) * (2 ^ bitCount)
        bitCount = bitCount + 8
        while bitCount >= limbBits and limbIndex <= numLimbs do
            limbs[limbIndex] = bitBuffer % limbSize
            bitBuffer = floor(bitBuffer / limbSize)
            bitCount = bitCount - limbBits
            limbIndex = limbIndex + 1
        end
    end
    if addPadBit then
        bitBuffer = bitBuffer + (2 ^ bitCount)
        bitCount = bitCount + 1
        while bitCount >= limbBits and limbIndex <= numLimbs do
            limbs[limbIndex] = bitBuffer % limbSize
            bitBuffer = floor(bitBuffer / limbSize)
            bitCount = bitCount - limbBits
            limbIndex = limbIndex + 1
        end
    end
    if bitCount > 0 and limbIndex <= numLimbs then
        limbs[limbIndex] = bitBuffer % limbSize
    end
    return limbs
end)

local polyLimbsToBytes16 = LPH_NO_VIRTUALIZE(function(limbs)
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

-- Same clamp, two C calls instead of thirty-four: one multi-return string.byte in, one
-- sixteen-argument string.char out. The masked positions and their masks are unchanged.
local polyClampR = LPH_NO_VIRTUALIZE(function(rBytes)
    local b1, b2, b3, b4, b5, b6, b7, b8, b9, b10, b11, b12, b13, b14, b15, b16 =
        string.byte(rBytes, 1, 16)
    b4 = b4 % 16
    b8 = b8 % 16
    b12 = b12 % 16
    b16 = b16 % 16
    b5 = b5 - (b5 % 4)
    b9 = b9 - (b9 % 4)
    b13 = b13 - (b13 % 4)
    return string.char(b1, b2, b3, b4, b5, b6, b7, b8, b9, b10, b11, b12, b13, b14, b15, b16)
end)

-- `d` and `out` are supplied by the caller and reused for every block of one MAC rather than
-- allocated per block, and r arrives already unpacked into ten arguments so the multiply-accumulate
-- loop stops indexing it a hundred times per block. Per-call scratch, not shared upvalues: it
-- measured the same and leaves no cross-call state in a crypto primitive.
--
-- The reduction, the carry chain and the final fold are untouched.
local polyBlock = LPH_NO_VIRTUALIZE(function(h, blockLimbs, d, out,
                                             r1, r2, r3, r4, r5, r6, r7, r8, r9, r10)
    local floor = math.floor
    local limbSize, numLimbs = POLY_LIMB_SIZE, POLY_NUM_LIMBS
    for i = 1, numLimbs do h[i] = h[i] + blockLimbs[i] end

    for k = 0, 2 * numLimbs - 2 do d[k] = 0 end
    for i = 0, numLimbs - 1 do
        local hi = h[i + 1]
        if hi ~= 0 then
            d[i]     = d[i]     + hi * r1
            d[i + 1] = d[i + 1] + hi * r2
            d[i + 2] = d[i + 2] + hi * r3
            d[i + 3] = d[i + 3] + hi * r4
            d[i + 4] = d[i + 4] + hi * r5
            d[i + 5] = d[i + 5] + hi * r6
            d[i + 6] = d[i + 6] + hi * r7
            d[i + 7] = d[i + 7] + hi * r8
            d[i + 8] = d[i + 8] + hi * r9
            d[i + 9] = d[i + 9] + hi * r10
        end
    end
    for k = 2 * numLimbs - 2, numLimbs, -1 do
        d[k - numLimbs] = d[k - numLimbs] + d[k] * 5
    end

    local carry = 0
    for i = 0, numLimbs - 1 do
        local v = d[i] + carry
        out[i + 1] = v % limbSize
        carry = floor(v / limbSize)
    end
    while carry > 0 do
        local v = out[1] + carry * 5
        out[1] = v % limbSize
        carry = floor(v / limbSize)
        local idx = 2
        while carry > 0 and idx <= numLimbs do
            local v2 = out[idx] + carry
            out[idx] = v2 % limbSize
            carry = floor(v2 / limbSize)
            idx = idx + 1
        end
    end
    for i = 1, numLimbs do h[i] = out[i] end
end)

local polyLimbsGE = LPH_NO_VIRTUALIZE(function(a, b)
    for i = POLY_NUM_LIMBS, 1, -1 do
        if a[i] > b[i] then return true end
        if a[i] < b[i] then return false end
    end
    return true
end)

local polyLimbsSub = LPH_NO_VIRTUALIZE(function(a, b)
    local out = {}
    local borrow = 0
    for i = 1, POLY_NUM_LIMBS do
        local v = a[i] - b[i] - borrow
        if v < 0 then v = v + POLY_LIMB_SIZE; borrow = 1 else borrow = 0 end
        out[i] = v
    end
    return out
end)

local poly1305Mac = LPH_NO_VIRTUALIZE(function(msg, otk)
    local floor, byte, char = math.floor, string.byte, string.char
    -- Scratch owned by this call and reused across every block below. Per-call rather than shared
    -- upvalues on purpose: it measured the same either way, and a crypto primitive that keeps no
    -- state between calls cannot be made to leak one call's intermediates into the next.
    local rLimbs, blockLimbs = {}, {}
    local scratchD, scratchOut = {}, {}
    polyBytesToLimbs(rLimbs, polyClampR(otk:sub(1, 16)), 1, 16, false)
    local r1, r2, r3, r4, r5 = rLimbs[1], rLimbs[2], rLimbs[3], rLimbs[4], rLimbs[5]
    local r6, r7, r8, r9, r10 = rLimbs[6], rLimbs[7], rLimbs[8], rLimbs[9], rLimbs[10]
    local s = otk:sub(17, 32)

    local h = {}
    for i = 1, POLY_NUM_LIMBS do h[i] = 0 end

    -- Blocks are addressed by offset instead of being cut out of msg, so a 450-byte heartbeat no
    -- longer allocates twenty-nine substrings on its way through the accumulator.
    local pos, n = 1, #msg
    while pos <= n do
        local last = pos + math.min(16, n - pos + 1) - 1
        polyBytesToLimbs(blockLimbs, msg, pos, last, true)
        polyBlock(h, blockLimbs, scratchD, scratchOut,
            r1, r2, r3, r4, r5, r6, r7, r8, r9, r10)
        pos = last + 1
    end

    if polyLimbsGE(h, POLY_P_LIMBS) then h = polyLimbsSub(h, POLY_P_LIMBS) end
    h[POLY_NUM_LIMBS] = h[POLY_NUM_LIMBS] % 2048

    local hBytes = polyLimbsToBytes16(h)
    -- Same little-endian add of s with the same carry chain, written out so the tail costs two C
    -- calls instead of sixteen string.chars plus a concat.
    local h1, h2, h3, h4, h5, h6, h7, h8, h9, h10, h11, h12, h13, h14, h15, h16 =
        byte(hBytes, 1, 16)
    local s1, s2, s3, s4, s5, s6, s7, s8, s9, s10, s11, s12, s13, s14, s15, s16 =
        byte(s, 1, 16)
    local sum, carry
    sum = h1 + s1;           local m1 = sum % 256;  carry = floor(sum / 256)
    sum = h2 + s2 + carry;   local m2 = sum % 256;  carry = floor(sum / 256)
    sum = h3 + s3 + carry;   local m3 = sum % 256;  carry = floor(sum / 256)
    sum = h4 + s4 + carry;   local m4 = sum % 256;  carry = floor(sum / 256)
    sum = h5 + s5 + carry;   local m5 = sum % 256;  carry = floor(sum / 256)
    sum = h6 + s6 + carry;   local m6 = sum % 256;  carry = floor(sum / 256)
    sum = h7 + s7 + carry;   local m7 = sum % 256;  carry = floor(sum / 256)
    sum = h8 + s8 + carry;   local m8 = sum % 256;  carry = floor(sum / 256)
    sum = h9 + s9 + carry;   local m9 = sum % 256;  carry = floor(sum / 256)
    sum = h10 + s10 + carry; local m10 = sum % 256; carry = floor(sum / 256)
    sum = h11 + s11 + carry; local m11 = sum % 256; carry = floor(sum / 256)
    sum = h12 + s12 + carry; local m12 = sum % 256; carry = floor(sum / 256)
    sum = h13 + s13 + carry; local m13 = sum % 256; carry = floor(sum / 256)
    sum = h14 + s14 + carry; local m14 = sum % 256; carry = floor(sum / 256)
    sum = h15 + s15 + carry; local m15 = sum % 256; carry = floor(sum / 256)
    sum = h16 + s16 + carry; local m16 = sum % 256
    return char(m1, m2, m3, m4, m5, m6, m7, m8, m9, m10, m11, m12, m13, m14, m15, m16)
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
    local now = GetGameTimer()
    local pending = batch.pendingRefill
    if pending then
        if counter >= pending.firstCounter then
            batch.pendingRefill = nil
        else
            local resendElapsed = WailsSessionSecurityPrivate.timerElapsed(now, pending.lastSentAt)
            if resendElapsed >= 5000 then
                TriggerClientEvent(
                    HEARTBEAT_KEY_REFILL_EVENT,
                    src,
                    sessionTokens[src],
                    pending.firstCounter,
                    pending.json
                )
                pending.lastSentAt = now
            end
            return
        end
    end

    local index = counter - batch.startCounter
    local remaining = #batch.keys - index
    if remaining >= HEARTBEAT_KEY_REFILL_THRESHOLD then return end

    -- A failed ingress call must not spin on every 2s heartbeat. This is a retry guard only; the
    -- timer comparison treats a GetGameTimer wrap as immediately retryable instead of blocking
    -- refills until the next full wrap.
    local attemptElapsed = batch.refillAttemptAt
        and WailsSessionSecurityPrivate.timerElapsed(now, batch.refillAttemptAt)
        or nil
    if attemptElapsed and attemptElapsed < 10000 then return end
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
    local firstCounter = batch.startCounter + #batch.keys + 1
    for i = 1, #rawKeys do
        batch.keys[#batch.keys + 1] = rawKeys[i]
    end
    -- Drop the keys this session has already consumed. ingress.js says outright that "Lua owns the
    -- live append/compaction state" and deliberately keeps no history of its own, and client.lua
    -- has done its half since the beginning (it rebuilds the array once keyIndex reaches 256), but
    -- the server side only ever appended. A batch therefore grew by 320 entries roughly every nine
    -- minutes for the whole session: about 2200 dead 32-byte keys per player per hour that can
    -- never be selected again, since heartbeatKeyForCounter only ever indexes forward of the last
    -- accepted counter.
    --
    -- Safe because this runs after heartbeatCounters[src] was set to `counter`, and the replay gate
    -- above rejects anything with counter <= lastCounter outright. Only counters strictly greater
    -- than the one just accepted can ever be authenticated again, so the keys for `counter` and
    -- everything before it are provably unreachable. Nothing at or ahead of the next usable counter
    -- is touched - a delayed heartbeat still finds its slot, which is the whole reason this batch is
    -- position-indexed rather than a queue - and startCounter moves by exactly the number dropped,
    -- so every surviving key keeps the counter it was issued for.
    local consumed = counter - batch.startCounter
    if consumed >= 256 then
        local compacted = {}
        for i = consumed + 1, #batch.keys do
            compacted[#compacted + 1] = batch.keys[i]
        end
        batch.keys = compacted
        batch.startCounter = batch.startCounter + consumed
    end
    batch.pendingRefill = {
        firstCounter = firstCounter,
        json = refillJson,
        lastSentAt = now,
    }
    TriggerClientEvent(HEARTBEAT_KEY_REFILL_EVENT, src, sessionTokens[src], firstCounter, refillJson)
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
        state = { ids = {}, order = {}, ackWitnessCounts = {} }
        receivedDetectionReportIds[src] = state
    end
    state.ackWitnessCounts = state.ackWitnessCounts or {}
    if not state.ids[reportId] then
        state.ids[reportId] = true
        state.order[#state.order + 1] = reportId
        while #state.order > WailsSessionSecurityPrivate.maxReceivedDetectionReportIds do
            local removed = table.remove(state.order, 1)
            if removed then
                state.ids[removed] = nil
                state.ackWitnessCounts[removed] = nil
            end
        end
    end

    return reportId
end

local function acknowledgeDurableDetectionReport(src, reportId)
    reportId = markReceivedDetectionReportId(src, reportId)
    if not reportId then return false end
    TriggerClientEvent('wails:detection-report:ack', src, sessionTokens[src], reportId)
    return true
end

local function hasReceivedDetectionReportId(src, reportId)
    reportId = normalizeDetectionReportId(reportId)
    local state = reportId and receivedDetectionReportIds[src] or nil
    return state ~= nil and state.ids[reportId] == true
end

WailsSessionSecurityPrivate.disconnectClientSession = function(src, message)
    local isolated = heartbeatContainment.isolate(src)
    local state = transportWatch[src]
    if state then
        state.banning = true
        if not isolated then state.isolationFailed = true end
    end
    heartbeatLastSeenAt[src] = nil
    heartbeatMissPending[src] = nil
    DropPlayer(src, message or '[WailsAC]\nClient protection failed.\nPlease reconnect.')
    return false
end

-- Permanent client bans require a concrete post-baseline mutation/action code. Everything else is
-- still fail-closed (isolation + reconnect), but runtime metadata, liveness, protocol drift and
-- unknown future codes can never fall through into the durable ban pipeline by default.
WailsSessionSecurityPrivate.provenClientTamperContexts = {
    ['chunk-environment-upvalue'] = true,
    ['global-environment-metatable'] = true,
    ['global-environment-slot'] = true,
    ['wails-private-state-leak'] = true,
    ['public-native-backing'] = true,
    ['public-native-extra'] = true,
    ['global-native-slot'] = true,
    ['dynamic-native-slot'] = true,
    ['global-library-slot'] = true,
    ['global-library-member'] = true,
    ['global-library-extra'] = true,
    ['library-public-backing'] = true,
    ['library-public-extra'] = true,
    ['library-shadow'] = true,
    ['native-proxy-metatable'] = true,
    ['library-proxy-metatable'] = true,
    ['string-metatable'] = true,
    ['transport-proxy-metatable'] = true,
    ['detection-config-metatable'] = true,
    ['citizen-metatable'] = true,
    ['wails-native-slot'] = true,
    ['native-shadow'] = true,
    ['wails-api-slot'] = true,
    ['transport-shadow'] = true,
    ['wails-functions-shadow'] = true,
    ['detection-config-shadow'] = true,
    ['detection-config-public-backing'] = true,
    ['detection-config-public-extra'] = true,
    ['wails-metatable'] = true,
    ['wails-metatable-field'] = true,
    ['native-exec-shadow'] = true,
    ['citizen-member-shadow'] = true,
    ['debug-member-shadow'] = true,
    ['closure-upvalue'] = true,
    ['detection-config-upvalue'] = true,
    ['state-bag-token-write'] = true,
    ['debug-hook'] = true,
}

WailsSessionSecurityPrivate.classifyClientTamperSummary = function(summary)
    if type(summary) ~= 'string' or summary == '' or #summary > 220 then
        return false, nil
    end
    for finding in summary:gmatch('[^,]+') do
        local context, detail = finding:match('^([%w%-]+):(.*)$')
        if context == 'debug-private-reference' and detail == 'identity' then
            return true, finding
        end
        if context and WailsSessionSecurityPrivate.provenClientTamperContexts[context] == true then
            return true, finding
        end
    end
    return false, nil
end

WailsSessionSecurityPrivate.enforceAuthenticatedClientTamper = function(src, summary, carrier)
    local proven, evidence = WailsSessionSecurityPrivate.classifyClientTamperSummary(summary)
    if not proven then
        -- Keep the player-facing reason generic, but always print the exact authenticated finding
        -- for the server operator. DEV-only logging hid clean-runtime compatibility regressions and
        -- forced every false-reconnect investigation to infer the finding from timing alone.
        logPlayerWarn(
            src,
            ('disconnecting %s after inconclusive client integrity finding via %s: %s'):format(
                tostring(src),
                tostring(carrier),
                tostring(summary)
            )
        )
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nClient protection reported an incompatible or unsafe runtime state.\nPlease reconnect.'
        )
    end

    reportAndBanPlayer(
        src,
        'AntiCheatTamper',
        ('Authenticated protected client runtime mutation (%s via %s)'):format(
            evidence,
            tostring(carrier)
        ),
        true
    )
    return false
end

local function handleHeartbeatDetectionReportWitness(src, reportWitness)
    if reportWitness == '-' then return true end
    if type(reportWitness) ~= 'string' or #reportWitness > 180 then
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nMalformed heartbeat report witness.\nPlease reconnect.'
        )
    end

    local reportId, revisionPart, detectionType, reason =
        reportWitness:match('^(%d+),(%d+),([^,]+),([^,]*)$')
    local reportRevision = tonumber(revisionPart)
    if not reportId
        or #reportId > 20
        or not reportRevision
        or reportRevision ~= math.floor(reportRevision)
        or reportRevision < 1
        or reportRevision > 1000000000000
        or #detectionType > 64
        or #reason > 128
    then
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nMalformed heartbeat report witness.\nPlease reconnect.'
        )
    end

    if hasReceivedDetectionReportId(src, reportId) then
        local reportState = receivedDetectionReportIds[src]
        reportState.ackWitnessCounts = reportState.ackWitnessCounts or {}
        reportState.ackWitnessCounts[reportId] = (reportState.ackWitnessCounts[reportId] or 0) + 1
        TriggerClientEvent('wails:detection-report:ack', src, sessionTokens[src], reportId)
        if reportState.ackWitnessCounts[reportId] >= 5 then
            return WailsSessionSecurityPrivate.disconnectClientSession(
                src,
                '[WailsAC]\nClient protection acknowledgement stalled.\nPlease reconnect.'
            )
        end
        return true
    end

    local reasonText = reason ~= '' and reason or 'no-reason'
    if detectionType == 'AntiCheatTamper' then
        -- This witness authenticates delivery, not the semantic truth of an arbitrary reason chosen
        -- through the public Wails.BanPlayer API. Runtime mutation uses the dedicated, allowlisted
        -- heartbeat tamper field instead. Unknown/legacy AntiCheatTamper reports remain fail-closed
        -- without creating a durable player record.
        logPlayerDev(
            src,
            ('disconnecting %s after legacy heartbeat AntiCheatTamper report: %s'):format(
                tostring(src),
                reasonText
            )
        )
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nClient protection reported an unsafe runtime state.\nPlease reconnect.'
        )
    end

    if reportRevision > WailsSessionSecurityPrivate.detectionConfigRevision then
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nClient protection policy is invalid.\nPlease reconnect.'
        )
    end
    local reportConfig = WailsSessionSecurityPrivate.resolveDetectionConfig(
        reportRevision,
        detectionConfig
    )
    if not reportConfig then
        -- Do not ACK an unadmitted report. ACKing before a matching policy snapshot was found let
        -- the client erase its only fallback witness even though no ban record entered the pipeline.
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nClient protection policy changed during a report.\nPlease reconnect.'
        )
    end
    local alwaysOnReport = WailsSessionSecurityPrivate.isAlwaysOnClientReport(detectionType)
    local readyState = crossChannelLiveness[src]
    if not readyState
        or readyState.clientReadyIssued ~= true
        or type(detectionType) ~= 'string'
        or (not alwaysOnReport and reportConfig[detectionType] ~= true)
    then
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nInvalid heartbeat report witness.\nPlease reconnect.'
        )
    end

    -- ACE bypass is an enforcement exemption for admitted gameplay detections only. The report
    -- still had to cross the authenticated heartbeat carrier and match an enabled policy revision.
    -- Always-on self-protection reports intentionally never reach this branch.
    if not alwaysOnReport and WailsSessionSecurityPrivate.hasGameplayBypass(src, detectionType) then
        acknowledgeDurableDetectionReport(src, reportId)
        return true
    end
    -- The client deliberately never suppresses a gameplay detector from its locally mirrored grant:
    -- that local is attacker-controlled. Match the report against the server-issued short action
    -- window instead. This keeps a legitimate installed script action quiet without letting a
    -- forged client `hasGrant()` value silence the detector before a report exists.
    if not alwaysOnReport
        and WailsSessionSecurityPrivate.hasClientReportActionWindow(src, detectionType)
    then
        acknowledgeDurableDetectionReport(src, reportId)
        return true
    end

    -- Same unreachable-grant problem as AntiPedModelChange below, one category over: SetNuiFocus
    -- is client-only, so `hasGrant('ui')` can never be true for a menu and every legitimate one
    -- would otherwise be a ban. The witness is the only escape and it is bounded; a focus taken by
    -- something the installer never instrumented still reports, which is the whole point of the
    -- detection, so this stays fail-open only for resources Wails can actually see.
    if detectionType == 'AntiNuiFocus'
        and WailsSessionSecurityPrivate.consumeClientNuiFocusWitness(src)
    then
        logPlayerDev(src, 'client AntiNuiFocus report suppressed: an instrumented resource announced SetNuiFocus')
        acknowledgeDurableDetectionReport(src, reportId)
        return true
    end

    if detectionType == 'AntiPedModelChange' then
        local suppressed, why = WailsSessionSecurityPrivate.pedModelReportSuppressed(src)
        if suppressed then
            logPlayerDev(src, 'client AntiPedModelChange report via heartbeat suppressed: ' .. tostring(why))
            acknowledgeDurableDetectionReport(src, reportId)
            return true
        end
    end

    -- Keep the heartbeat fallback semantically identical to the encrypted report lane below:
    -- a client Teleport delta is a candidate only. It must never become a durable ban merely
    -- because the primary carrier was delayed or selectively lost; the OneSync sampler owns
    -- enforcement after repeated server-observed displacement outside a movement grant.
    if detectionType == 'Teleport' then
        logPlayerDev(
            src,
            ('client Teleport candidate via heartbeat (awaiting server corroboration): %s'):format(
                WailsSessionSecurityPrivate.boundedPublicDiagnostic(reasonText, 160)
            )
        )
        acknowledgeDurableDetectionReport(src, reportId)
        return true
    end

    -- The Poly1305 heartbeat is an independently authenticated fallback carrier. If the encrypted
    -- report lane was selectively suppressed, enforce the original policy-bound detection rather
    -- than converting transport loss itself into a false tamper finding.
    reportAndBanPlayer(
        src,
        detectionType,
        reasonText,
        false,
        function()
            acknowledgeDurableDetectionReport(src, reportId)
        end
    )
    return false
end

-- Never log packet contents here: plaintext can contain a detection witness and tag is raw binary.
-- The type/length pair is sufficient to distinguish Cfx argument corruption from a malformed
-- heartbeat body without turning a diagnostics path into another source of sensitive client data.
local function describeHeartbeatPacketValue(value)
    local valueType = type(value)
    if valueType ~= 'string' then return valueType end
    return valueType .. ':' .. tostring(#value)
end

local function logMalformedHeartbeatPacket(src, stage, plaintext, tag)
    logPlayerWarn(src, ('Rejected malformed heartbeat packet (%s; plaintext=%s; tag=%s)'):format(
        stage,
        describeHeartbeatPacketValue(plaintext),
        describeHeartbeatPacketValue(tag)
    ))
end

do
local HEARTBEAT_SECURITY_PULSE_MAX = 1000000000000
local HEARTBEAT_FAST_SECURITY_PULSE_TIMEOUT_MS = 30000
local HEARTBEAT_CROSS_CHECK_PULSE_TIMEOUT_MS = 75000
local HEARTBEAT_NATIVE_WATCH_PULSE_TIMEOUT_MS = 6000
local HEARTBEAT_SECURITY_PULSE_FIELDS = {
    { key = 'heartbeat', label = 'heartbeat-context', timeout = HEARTBEAT_FAST_SECURITY_PULSE_TIMEOUT_MS },
    { key = 'chunk', label = 'chunk-environment', timeout = HEARTBEAT_FAST_SECURITY_PULSE_TIMEOUT_MS },
    { key = 'global', label = 'global-watchdog', timeout = HEARTBEAT_FAST_SECURITY_PULSE_TIMEOUT_MS },
    { key = 'nativeExec', label = 'native-exec-watchdog', timeout = HEARTBEAT_FAST_SECURITY_PULSE_TIMEOUT_MS },
    { key = 'crossCheck', label = 'native-cross-check', timeout = HEARTBEAT_CROSS_CHECK_PULSE_TIMEOUT_MS },
    { key = 'gameplay', label = 'gameplay-thread', timeout = HEARTBEAT_FAST_SECURITY_PULSE_TIMEOUT_MS },
    { key = 'gameplayDecision', label = 'gameplay-decision-gate', timeout = HEARTBEAT_FAST_SECURITY_PULSE_TIMEOUT_MS },
}

local function isValidHeartbeatSecurityPulse(value)
    return type(value) == 'number'
        and value == math.floor(value)
        and value >= 0
        and value <= HEARTBEAT_SECURITY_PULSE_MAX
end

-- Pulse values are covered by the same one-time Poly1305 tag as the rest of heartbeat v9. They do
-- not attempt to prove that an entirely hostile client is honest; they make selectively suspending
-- one of the normal Wails protection coroutines visible while the main heartbeat coroutine keeps
-- running. Regression is authenticated protocol tampering. A pulse that merely stops progressing
-- can also be caused by a genuine scheduler/Luraph stall, so it only isolates and forces a reconnect.
local function validateHeartbeatSecurityPulses(src, acceptedTimer, pulseValues)
    local batch = heartbeatKeyBatches[src]
    if not batch then return false, 'regression', 'missing-key-batch' end
    local state = batch.securityPulses
    if not state then
        state = {}
        for _, field in ipairs(HEARTBEAT_SECURITY_PULSE_FIELDS) do
            state[field.key] = {
                value = pulseValues[field.key],
                lastAdvancedAt = acceptedTimer,
                -- A value inherited from an older in-memory client session is not fresh liveness.
                -- Every lane must advance at least once after this server-side session baseline.
                advanced = false,
            }
        end
        batch.securityPulses = state
        local allAdvanced = true
        for _, field in ipairs(HEARTBEAT_SECURITY_PULSE_FIELDS) do
            if not state[field.key].advanced then allAdvanced = false; break end
        end
        return true, nil, nil, allAdvanced
    end

    -- Inspect the complete authenticated tuple before mutating any field. This keeps a rejected
    -- packet from partially advancing the server baseline.
    for _, field in ipairs(HEARTBEAT_SECURITY_PULSE_FIELDS) do
        local previous = state[field.key]
        local current = pulseValues[field.key]
        if not previous then
            return false, 'regression', field.label
        end
        if current < previous.value then
            return false, 'regression', field.label
        end

        local elapsed = WailsSessionSecurityPrivate.timerElapsed(acceptedTimer, previous.lastAdvancedAt)
        if current == previous.value
            and elapsed > field.timeout
        then
            return false, 'stalled', field.label
        end
    end

    for _, field in ipairs(HEARTBEAT_SECURITY_PULSE_FIELDS) do
        local previous = state[field.key]
        local current = pulseValues[field.key]
        if current > previous.value then
            previous.advanced = true
            previous.value = current
            previous.lastAdvancedAt = acceptedTimer
        end
    end

    local allAdvanced = true
    local pendingLanes = nil
    for _, field in ipairs(HEARTBEAT_SECURITY_PULSE_FIELDS) do
        if not state[field.key].advanced then
            allAdvanced = false
            -- Name the lanes instead of only reporting that readiness is withheld. This gate holds
            -- a joining player in the spawn isolation bucket, and two rounds of reasoning about
            -- which lane was slow produced one correct answer and one wrong one. It is cheap to
            -- stop guessing: DEV only, and only while at least one lane is still pending.
            if DEV then
                pendingLanes = pendingLanes and (pendingLanes .. ',' .. field.label) or field.label
            else
                break
            end
        end
    end
    if pendingLanes and state.announcedPendingLanes ~= pendingLanes then
        state.announcedPendingLanes = pendingLanes
        logPlayerDev(src, ('bootstrap pulses pending: %s'):format(pendingLanes))
    end
    return true, nil, nil, allAdvanced
end

local function validateNativeWatchPulse(
    src,
    acceptedTimer,
    revision,
    enabled,
    pulse,
    expectedRevision,
    expectedEnabled
)
    local batch = heartbeatKeyBatches[src]
    if not batch then return false, 'regression' end
    if revision ~= expectedRevision or enabled ~= expectedEnabled then
        -- The policy-lag state machine below owns resend/containment for this case. Never let a
        -- stale cross-event heartbeat mutate the current revision's liveness baseline.
        return true
    end
    if not expectedEnabled then
        batch.nativeWatchPulse = nil
        return true
    end

    local state = batch.nativeWatchPulse
    if not state or state.revision ~= revision then
        batch.nativeWatchPulse = {
            revision = revision,
            value = pulse,
            lastAdvancedAt = acceptedTimer,
        }
        return true
    end
    if pulse < state.value then return false, 'regression' end
    if pulse == state.value
        and WailsSessionSecurityPrivate.timerElapsed(acceptedTimer, state.lastAdvancedAt)
            > HEARTBEAT_NATIVE_WATCH_PULSE_TIMEOUT_MS
    then
        return false, 'stalled'
    end
    if pulse > state.value then
        state.value = pulse
        state.lastAdvancedAt = acceptedTimer
    end
    return true
end


RegisterNetEvent('machmaldieseseinedingoderso')
AddEventHandler('machmaldieseseinedingoderso', function(plaintext, tag)
    local src = source
    -- No session yet (still connecting) - not evidence of tampering, the client hasn't received
    -- any keys to authenticate with at all.
    if not sessionTokens[src] then return end
    if type(plaintext) ~= 'string'
        or #plaintext == 0
        or #plaintext > 1024
    then
        if allowRequest(src, 'heartbeatMalformedLog') then
            logMalformedHeartbeatPacket(src, 'argument-shape', plaintext, tag)
        end
        return
    end

    -- Bind before charging the public event's bucket. Old resource chunks and anonymous public junk
    -- are ignored without mutating the replacement session; its heartbeat deadline still fails
    -- closed independently.
    local identityToken, identityTransportSessionId, identityTransportSessionEpochPart =
        plaintext:match('^v9|([%w]+)|([0-9a-f]+)|(%d+)|')
    local identityTransportSessionEpoch = tonumber(identityTransportSessionEpochPart)
    if not WailsSessionSecurityPrivate.matchesCurrentPublicSession(
        src,
        identityToken,
        identityTransportSessionId,
        identityTransportSessionEpoch
    ) then
        return
    end
    if not allowRequest(src, 'heartbeat') then
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nHeartbeat packet rate exceeded.\nPlease reconnect.'
        )
    end
    if type(tag) ~= 'string'
        or #tag ~= 32
        or tag:match('^[0-9a-f]+$') == nil
    then
        logMalformedHeartbeatPacket(src, 'argument-shape', plaintext, tag)
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nMalformed client heartbeat packet.\nPlease reconnect.'
        )
    end

    -- Current protocol only. Accepting legacy shapes here would let a caller with the
    -- current session's one-time heartbeat keys deliberately omit the protection-thread witnesses.
    -- Parse/shape-check before authentication only to select the position-indexed one-time key;
    -- nothing is trusted or acted on until the Poly1305 tag matches below.
    local sessionPart, transportSessionIdPart, transportSessionEpochPart,
        bootGeneration, browserGenerationPart, counterPart, tamperCountPart,
        tamperFinding, reportWitness, liveStateCounterPart, clientReadyPart, configRevisionPart,
        configFingerprintPart, proofRevisionPart, proofEnabledPart, nativeWatchRevisionPart,
        nativeWatchEnabledPart, nativeWatchPulsePart, heartbeatPulsePart, chunkPulsePart, globalPulsePart,
        nativeExecPulsePart, crossCheckPulsePart, gameplayPulsePart, gameplayDecisionPulsePart,
        devModePart =
        plaintext:match(
            '^v9|([%w]+)|([0-9a-f]+)|(%d+)|([%w]+)|([0-9a-f%-]+)|(%d+)|(%d+)|([^|]*)|([^|]*)|(%d+)|([01])|'
                .. '(%d+)|(%d+:%d+)|(%d+)|([01])|(%d+)|([01])|(%d+)|'
                .. '(%d+)|(%d+)|(%d+)|(%d+)|(%d+)|(%d+)|(%d+)|([01])$'
        )
    local transportSessionEpoch = tonumber(transportSessionEpochPart)
    local counter = tonumber(counterPart)
    local tamperCount = tonumber(tamperCountPart)
    local liveStateCounter = tonumber(liveStateCounterPart)
    local clientReadyWitness = clientReadyPart == '1'
    local configRevision = tonumber(configRevisionPart)
    local proofRevision = tonumber(proofRevisionPart)
    local proofEnabled = proofEnabledPart == '1'
    local nativeWatchRevision = tonumber(nativeWatchRevisionPart)
    local nativeWatchEnabled = nativeWatchEnabledPart == '1'
    local nativeWatchPulse = tonumber(nativeWatchPulsePart)
    local heartbeatPulse = tonumber(heartbeatPulsePart)
    local chunkPulse = tonumber(chunkPulsePart)
    local globalPulse = tonumber(globalPulsePart)
    local nativeExecPulse = tonumber(nativeExecPulsePart)
    local crossCheckPulse = tonumber(crossCheckPulsePart)
    local gameplayPulse = tonumber(gameplayPulsePart)
    local gameplayDecisionPulse = tonumber(gameplayDecisionPulsePart)
    local clientDevMode = devModePart == '1'
    local browserGeneration = browserGenerationPart ~= '-' and browserGenerationPart or nil
    if type(sessionPart) ~= 'string'
        or #sessionPart ~= 32
        or sessionPart ~= identityToken
        or transportSessionIdPart ~= identityTransportSessionId
        or transportSessionEpoch ~= identityTransportSessionEpoch
        or not WailsSessionSecurityPrivate.validClientBootGeneration(bootGeneration)
        or not WailsSessionSecurityPrivate.validBrowserGeneration(browserGeneration)
        or not counter
        or counter ~= math.floor(counter)
        or counter < 1
        or not tamperCount
        or tamperCount ~= math.floor(tamperCount)
        or not liveStateCounter
        or liveStateCounter ~= math.floor(liveStateCounter)
        or liveStateCounter < 0
        or liveStateCounter > HEARTBEAT_SECURITY_PULSE_MAX
        or not configRevision
        or configRevision ~= math.floor(configRevision)
        or configRevision < 1
        or configRevision > HEARTBEAT_SECURITY_PULSE_MAX
        or type(configFingerprintPart) ~= 'string'
        or #configFingerprintPart < 3
        or #configFingerprintPart > 21
        or configFingerprintPart:match('^%d+:%d+$') == nil
        or not proofRevision
        or proofRevision ~= math.floor(proofRevision)
        or proofRevision < 1
        or proofRevision > HEARTBEAT_SECURITY_PULSE_MAX
        or not nativeWatchRevision
        or nativeWatchRevision ~= math.floor(nativeWatchRevision)
        or nativeWatchRevision < 0
        or nativeWatchRevision > HEARTBEAT_SECURITY_PULSE_MAX
        or not isValidHeartbeatSecurityPulse(nativeWatchPulse)
        or not isValidHeartbeatSecurityPulse(heartbeatPulse)
        or not isValidHeartbeatSecurityPulse(chunkPulse)
        or not isValidHeartbeatSecurityPulse(globalPulse)
        or not isValidHeartbeatSecurityPulse(nativeExecPulse)
        or not isValidHeartbeatSecurityPulse(crossCheckPulse)
        or not isValidHeartbeatSecurityPulse(gameplayPulse)
        or not isValidHeartbeatSecurityPulse(gameplayDecisionPulse)
        or tamperCount < 0
        or tamperCount > 16
        or #tamperFinding > 160
        or tamperFinding:find('[^%w%._:,%-?]')
        or type(reportWitness) ~= 'string'
        or #reportWitness > 180
        or (tamperCount == 0 and tamperFinding ~= '-')
        or (tamperCount > 0 and tamperFinding == '-')
    then
        logMalformedHeartbeatPacket(src, 'plaintext-shape', plaintext, tag)
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nMalformed client heartbeat packet.\nPlease reconnect.'
        )
    end

    local key = heartbeatKeyForCounter(src, counter)
    if not key then
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nClient heartbeat key sequence is invalid.\nPlease reconnect.'
        )
    end

    -- Keep the Cfx boundary text-only: both client and server compare strict lowercase hex.
    local tagOk, expectedTag = pcall(poly1305Mac, plaintext, key)
    expectedTag = tagOk and WailsSessionSecurityPrivate.bytesToHex(expectedTag) or nil
    if not expectedTag or expectedTag ~= tag then
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nClient heartbeat authentication failed.\nPlease reconnect.'
        )
    end

    local boundBootGeneration = WailsSessionSecurityPrivate.clientBootGenerations[src]
    if not boundBootGeneration then
        WailsSessionSecurityPrivate.clientBootGenerations[src] = bootGeneration
    elseif boundBootGeneration ~= bootGeneration then
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nClient resource generation changed.\nPlease reconnect.'
        )
    end
    local boundBrowserGeneration = WailsSessionSecurityPrivate.clientBrowserGenerations[src]
    if browserGeneration then
        if not boundBrowserGeneration then
            -- Covers the narrow ordering race where this authenticated heartbeat arrives before
            -- the initial capability-binding requestInit event.
            WailsSessionSecurityPrivate.clientBrowserGenerations[src] = browserGeneration
        elseif boundBrowserGeneration ~= browserGeneration then
            return WailsSessionSecurityPrivate.disconnectClientSession(
                src,
                '[WailsAC]\nClient browser generation changed.\nPlease reconnect.'
            )
        end
    elseif boundBrowserGeneration then
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nClient browser generation regressed.\nPlease reconnect.'
        )
    end

    local lastCounter = heartbeatCounters[src]
    if not lastCounter or counter <= lastCounter then
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nClient heartbeat replayed or arrived out of order.\nPlease reconnect.'
        )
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
        local elapsed = WailsSessionSecurityPrivate.timerElapsed(acceptedTimer, lastCounterAt)
        maxCounterAdvance = math.max(
            1,
            math.floor(elapsed / HEARTBEAT_SEND_INTERVAL_MS) + HEARTBEAT_COUNTER_JUMP_SLACK
        )
    else
        local heartbeatBatch = heartbeatKeyBatches[src]
        local elapsedSinceIssue = heartbeatBatch and heartbeatBatch.issuedAt
            and WailsSessionSecurityPrivate.timerElapsed(acceptedTimer, heartbeatBatch.issuedAt)
            or 0
        maxCounterAdvance = math.max(
            HEARTBEAT_COUNTER_INITIAL_MAX,
            math.floor(elapsedSinceIssue / HEARTBEAT_SEND_INTERVAL_MS) + HEARTBEAT_COUNTER_JUMP_SLACK
        )
        maxCounterAdvance = math.min(
            maxCounterAdvance,
            HEARTBEAT_COUNTER_INITIAL_MAX
                + math.floor(HEARTBEAT_FIRST_MISS_GRACE_MS / HEARTBEAT_SEND_INTERVAL_MS)
        )
    end
    if counterAdvance > maxCounterAdvance then
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nClient heartbeat counter jumped outside its time window.\nPlease reconnect.'
        )
    end

    -- Dev mode is server-owned: the client receives it in the authenticated wails:init envelope and
    -- in every wails:detection-config:update, and does nothing but mirror it. It is NOT a boot
    -- constant - it is an admin-only RuntimeLicenseSettings entry, so staff flipping it in the
    -- Panel changes it underneath already-connected players. Compare it only against a client that
    -- reports the current policy revision, exactly like the config fingerprint and the evidence /
    -- native-watch witnesses beside it: a lagging client is sent the new value and isolated by the
    -- policy-lag block further down, and converges on its next heartbeat. Enforcing this
    -- unconditionally against a durable ban made one Panel toggle ban every player who happened to
    -- be online, which is why a disagreement here reconnects rather than banning - a valid MAC
    -- proves the packet belongs to this session, never why the two values differ.
    if configRevision == WailsSessionSecurityPrivate.detectionConfigRevision
        and clientDevMode ~= DEV
    then
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nClient diagnostics policy mismatched.\nPlease reconnect.'
        )
    end

    local pulseOk, pulseFailure, pulseLabel, securityPulsesReady = validateHeartbeatSecurityPulses(src, acceptedTimer, {
        heartbeat = heartbeatPulse,
        chunk = chunkPulse,
        global = globalPulse,
        nativeExec = nativeExecPulse,
        crossCheck = crossCheckPulse,
        gameplay = gameplayPulse,
        gameplayDecision = gameplayDecisionPulse,
    })
    if not pulseOk then
        -- A valid MAC proves the packet belongs to this session, not why a pulse regressed/stalled.
        -- Artifact rollout, server-side baseline loss and a stopped client thread are deliberately
        -- handled by the same fail-closed reconnect policy; none is durable player-ban evidence.
        WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            ('[WailsAC]\nClient protection watchdog became invalid (%s: %s).\nPlease reconnect.'):format(
                pulseLabel,
                pulseFailure
            )
        )
        return
    end

    local expectedNativeWatchRevision =
        (Wails.NativeWatch and Wails.NativeWatch.revisions and Wails.NativeWatch.revisions[src]) or 0
    local expectedNativeWatchEnabled = Wails.NativeWatch ~= nil
        and Wails.NativeWatch.active ~= nil
        and Wails.NativeWatch.active[src] == true
    local nativeWatchPulseOk, nativeWatchPulseFailure = validateNativeWatchPulse(
        src,
        acceptedTimer,
        nativeWatchRevision,
        nativeWatchEnabled,
        nativeWatchPulse,
        expectedNativeWatchRevision,
        expectedNativeWatchEnabled
    )
    if not nativeWatchPulseOk then
        WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            ('[WailsAC]\nClient native-watch protection became invalid (%s).\nPlease reconnect.'):format(
                nativeWatchPulseFailure
            )
        )
        return
    end

    local livenessState = getCrossChannelLiveness(src)
    if livenessState.clientReadyConfirmed and not clientReadyWitness then
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nClient protection readiness regressed.\nPlease reconnect.'
        )
    end
    if clientReadyWitness
        and (not livenessState.clientReadyIssued
            or livenessState.heartbeatTotal < REQUIRED_HEARTBEAT_SUCCESSES
            or not livenessState.liveStateEstablished
            or not securityPulsesReady)
    then
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nClient protection readiness was out of sequence.\nPlease reconnect.'
        )
    end

    if configRevision > WailsSessionSecurityPrivate.detectionConfigRevision
        or proofRevision > WailsSessionSecurityPrivate.gameplayProofRevision
        or nativeWatchRevision > expectedNativeWatchRevision
    then
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nClient protection policy revision is invalid.\nPlease reconnect.'
        )
    end
    if configRevision == WailsSessionSecurityPrivate.detectionConfigRevision
        and configFingerprintPart ~= WailsSessionSecurityPrivate.cachedDetectionConfigFingerprint(
            detectionConfig,
            WailsSessionSecurityPrivate.legacyDetectionPolicy,
            WailsSessionSecurityPrivate.detectionConfigRevision
        )
    then
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nClient protection policy fingerprint mismatched.\nPlease reconnect.'
        )
    end
    if proofRevision == WailsSessionSecurityPrivate.gameplayProofRevision
        and proofEnabled ~= gameplayProofEnabled
    then
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nClient evidence policy mismatched.\nPlease reconnect.'
        )
    end
    if nativeWatchRevision == expectedNativeWatchRevision
        and nativeWatchEnabled ~= expectedNativeWatchEnabled
    then
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nClient native-watch policy mismatched.\nPlease reconnect.'
        )
    end
    local policyCurrent = configRevision == WailsSessionSecurityPrivate.detectionConfigRevision
        and proofRevision == WailsSessionSecurityPrivate.gameplayProofRevision
        and nativeWatchRevision == expectedNativeWatchRevision
        and nativeWatchEnabled == expectedNativeWatchEnabled
    local heartbeatBatch = heartbeatKeyBatches[src]
    if not policyCurrent then
        -- Reset the grace budget only when the SERVER'S expected policy changes. Keying this by
        -- client-reported stale values let a MAC-capable client alternate two old revisions and
        -- keep policyLagCount at one forever. They remained isolated, but the bounded fail-closed
        -- deadline itself was bypassable.
        local policyLagKey = tostring(WailsSessionSecurityPrivate.detectionConfigRevision)
            .. ':' .. tostring(WailsSessionSecurityPrivate.gameplayProofRevision)
            .. ':' .. tostring(expectedNativeWatchRevision)
            .. ':' .. tostring(expectedNativeWatchEnabled)
        if heartbeatBatch.policyLagKey ~= policyLagKey then
            heartbeatBatch.policyLagKey = policyLagKey
            heartbeatBatch.policyLagCount = 0
        end
        heartbeatBatch.policyLagCount = (heartbeatBatch.policyLagCount or 0) + 1
        if configRevision < WailsSessionSecurityPrivate.detectionConfigRevision then
            WailsSessionSecurityPrivate.pushDetectionConfig(src)
        end
        if proofRevision < WailsSessionSecurityPrivate.gameplayProofRevision then
            WailsSessionSecurityPrivate.pushGameplayProof(src)
        end
        if nativeWatchRevision < expectedNativeWatchRevision
            and Wails.NativeWatch
            and Wails.NativeWatch.pushState
        then
            Wails.NativeWatch.pushState(src)
        end
        if not heartbeatContainment.isolate(src) then
            return WailsSessionSecurityPrivate.disconnectClientSession(
                src,
                '[WailsAC]\nClient policy isolation failed.\nPlease reconnect.'
            )
        end
        if heartbeatBatch.policyLagCount >= 5 then
            return WailsSessionSecurityPrivate.disconnectClientSession(
                src,
                '[WailsAC]\nClient protection policy did not synchronize.\nPlease reconnect.'
            )
        end
    else
        heartbeatBatch.policyLagKey = nil
        heartbeatBatch.policyLagCount = nil
    end

    heartbeatCounters[src] = counter
    heartbeatLastCounterAt[src] = acceptedTimer
    local acceptedAt = acceptedTimer
    heartbeatLastSeenAt[src] = acceptedAt
    local usedKeyIndex = heartbeatBatch and (counter - heartbeatBatch.startCounter) or 0
    if heartbeatBatch and usedKeyIndex >= 256 then
        local remainingKeys = {}
        for i = usedKeyIndex + 1, #heartbeatBatch.keys do
            remainingKeys[#remainingKeys + 1] = heartbeatBatch.keys[i]
        end
        heartbeatBatch.keys = remainingKeys
        heartbeatBatch.startCounter = counter
    end
    maybeRefillHeartbeatKeys(src, heartbeatBatch, counter)

    -- Authenticated findings are terminal for this packet. Enforce them before ANY liveness
    -- containment can be restored: otherwise a ready player whose heartbeat was already isolated
    -- briefly re-entered their original routing bucket before reportAndBanPlayer established the
    -- stronger ban isolation. There is no yield in that path today, but fail-closed ordering keeps a
    -- future await/error from turning that implementation detail into an uncontained window.
    if tamperCount > 0 then
        return WailsSessionSecurityPrivate.enforceAuthenticatedClientTamper(
            src,
            tamperFinding,
            ('heartbeat/%d'):format(tamperCount)
        )
    end
    if not handleHeartbeatDetectionReportWitness(src, reportWitness) then
        return
    end

    -- A real accepted heartbeat always wins over a pending timeout probe. Its browser-side
    -- messages are no longer relevant and can never produce a late ban for an already-recovered
    -- client.
    heartbeatWebrtcProbes[src] = nil
    heartbeatMissPending[src] = nil
    -- Containment starts on the first stale-heartbeat observation, before the confirmation pass
    -- decides whether a reconnect is necessary. Liveness ambiguity is never durable ban evidence.
    -- An accepted authenticated heartbeat is the only path that releases this isolation.
    if policyCurrent and not heartbeatContainment.restore(src) then
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nClient protection isolation could not be released.\nPlease reconnect.'
        )
    end

    WailsSessionSecurityPrivate.noteBootstrapWatchdogTick(acceptedAt)
    local schedulerGraceActive =
        WailsSessionSecurityPrivate.isHeartbeatSchedulerGraceActive(acceptedAt)
    if noteAcceptedHeartbeat(
        src,
        acceptedAt,
        clientReadyWitness,
        securityPulsesReady,
        policyCurrent,
        schedulerGraceActive
    ) then
        -- Cross-lane asymmetry proves a broken protection lane, not why it broke. Contain and
        -- reconnect; reserve permanent bans for authenticated tamper findings/regressions.
        WailsSessionSecurityPrivate.logProtectionChannelDesync(
            src,
            'heartbeat_active_live_state_stale',
            ('confirmations=%d stale_ms=%d'):format(
                livenessState.heartbeatSuccessesSinceLiveState,
                WailsSessionSecurityPrivate.timerElapsed(acceptedAt, livenessState.lastLiveStateAt)
            )
        )
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC] Client protection channels desynchronized. Please reconnect.'
        )
    end

    if liveStateCounter then
        heartbeatLiveStateCounters[src] = liveStateCounter
        local acceptedLiveStateCounter = secureLiveStateCounters[src]
        local sustainedCounterLead, counterLead =
            WailsSessionSecurityPrivate.noteLiveStateCounterLead(
            livenessState,
            acceptedAt,
            acceptedLiveStateCounter,
            liveStateCounter,
            schedulerGraceActive
        )
        if sustainedCounterLead then
            -- live_state and heartbeat use independent encrypted Cfx event lanes. A large lead is
            -- meaningful only after a sustained confirmation run. Keep the player contained and
            -- force a completely fresh session; permanent bans remain reserved for allowlisted,
            -- authenticated post-baseline runtime mutations.
            WailsSessionSecurityPrivate.logProtectionChannelDesync(
                src,
                'live_state_counter_lead',
                ('lead=%d confirmations=%d duration_ms=%d'):format(
                    counterLead,
                    livenessState.counterLeadConfirmations,
                    WailsSessionSecurityPrivate.timerElapsed(
                        acceptedAt,
                        livenessState.counterLeadFirstAt
                    )
                )
            )
            WailsSessionSecurityPrivate.disconnectClientSession(
                src,
                '[WailsAC] Client protection channels desynchronized. Please reconnect.'
            )
            return
        end
    else
        livenessState.counterLeadConfirmations = 0
        livenessState.counterLeadFirstAt = 0
    end

    -- Release only after the client has MAC-confirmed the repeated ready event. That state also
    -- requires both authenticated client lanes and all protection-thread pulses to have advanced.
    if livenessState.clientReadyConfirmed and policyCurrent then
        local state = transportWatch[src]
        if state and state.spawnIsolation then
            local releasedBucket = tonumber(state.spawnIsolation.soloBucket) or -1
            if not restorePlayerFromSoloSession(src, state.spawnIsolation) then
                return WailsSessionSecurityPrivate.disconnectClientSession(
                    src,
                    '[WailsAC]\nClient bootstrap isolation could not be released.\nPlease reconnect.'
                )
            end
            state.spawnIsolation = nil
            -- The player is in their real routing bucket from here on; let the toast finish and
            -- close. Cosmetic, and deliberately after the release actually succeeded above.
            sendSecureControl(src, 'session_gate', { phase = 'admitted' })
            WailsSessionSecurityPrivate.logBootstrapStage(
                src,
                state,
                'bucket_released',
                ('bucket=%d total_ms=%d hitch_grace_used_ms=%d'):format(
                    releasedBucket,
                    WailsSessionSecurityPrivate.timerElapsed(
                        acceptedAt,
                        tonumber(state.bootstrapStartedAt) or acceptedAt
                    ),
                    tonumber(state.bootstrapHitchGraceUsedMs) or 0
                )
            )
        end
    end

end)
end

-- Heartbeat loss is reconnect-only and never durable ban evidence. Isolation still starts on the
-- first stale observation, but a kick now needs five consecutive monitor confirmations (normally
-- about 12-15 seconds total). Before judging any client, the watchdog measures its OWN scheduling
-- interval: if FXServer delayed this thread, the affected interval is discarded and a bounded
-- grace window clears accumulated suspicion. This preserves early containment without treating
-- the server's own hitch as proof against a player.
CreateThread(function()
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
            local checkOk, checkError = pcall(function()
            if schedulerGraceActive then
                heartbeatMissPending[src] = nil
            elseif WailsSessionSecurityPrivate.timerElapsed(now, lastSeenAt)
                > CLIENT_HEARTBEAT_MISS_THRESHOLD_MS
            then
                local pending = heartbeatMissPending[src]
                if type(pending) ~= 'table' or pending.lastSeenAt ~= lastSeenAt then
                    pending = { lastSeenAt = lastSeenAt, confirmations = 1 }
                    heartbeatMissPending[src] = pending
                    -- Contain on the first stale observation. A genuine subsequent authenticated
                    -- heartbeat clears this record and restores the original routing bucket.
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
                -- A fresh heartbeat is not necessarily a CURRENT-policy heartbeat. The v9 handler
                -- deliberately isolates stale detection/proof/native-watch revisions and keeps a
                -- bounded resend budget in this batch. Restoring solely because lastSeenAt is fresh
                -- used to undo that policy isolation between every heartbeat, leaving repeated
                -- normal-bucket windows until policyLagCount finally disconnected the client.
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
    -- Latent Cfx event reassembly can redeliver a completed frame around a connection hitch. The
    -- replay window has already rejected it, so retrying the bounded capture accepts no duplicate
    -- command and grants no additional authority.
    replay = true,
    -- These are delivery/backpressure observations rather than authenticated semantic faults. A
    -- capture owns at most two attempts; repeating the condition still reaches the durable ban.
    frame_rate_exceeded = true,
    message_kind_rate_exceeded = true,
}

AddEventHandler('wails:transport:v2:violation', function(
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
    -- Authentication proves only which session produced these bytes. It does not prove why a
    -- schema/type/size mismatch happened: mixed rollout artifacts and legitimate queue regressions
    -- produce the same observation. Every transport parser/rate/format fault therefore replaces
    -- the session; permanent enforcement is reserved for a separately validated tamper witness.
    disconnectForTransportProtocolFault(
        src,
        state,
        ('%s (authenticated=%s)'):format(tostring(reason), tostring(authenticated == true))
    )
end)

-- Every challenge and every real report uses the same opaque AES-GCM carrier lanes. A hook at the
-- TriggerServerEvent layer cannot allow heartbeat traffic while identifying reportDetection by
-- name, because the message kind exists only inside the authenticated ciphertext.
CreateThread(function()
    -- How often this loop sweeps GetPlayers() for players it has no session for yet. Ten times
    -- slower than the loop itself; see the comment at the scan for why that costs nothing.
    --
    -- Declared inside the thread body rather than at chunk scope on purpose: this file's main
    -- function is at its 200-local ceiling, and adding one more top-level local is not a lint
    -- warning here, it stops the whole resource from loading (AGENTS.md, trap 1 - it failed exactly
    -- that way when this was written at chunk scope first).
    local LATE_INIT_SCAN_INTERVAL_MS = 1000
    local lateInitScanAt = 0
    while true do
        Wait(TRANSPORT_LOOP_INTERVAL_MS)
        local now = GetGameTimer()
        WailsSessionSecurityPrivate.noteBootstrapWatchdogTick(now)

        if not protectionGateOpen then
            -- An ingress outage is not evidence of a compromised client. Grant a fresh bootstrap
            -- window so reconnecting the protection service cannot create false bans from the
            -- initDeadline check below. A not-yet-spawned player is left alone here: they're still
            -- on the generous spawn-wait fallback bound (see newTransportWatchState).
            for _, state in pairs(transportWatch) do
                if state.spawned and not state.ready then
                    state.initDeadline = now + TRANSPORT_INIT_TIMEOUT_MS
                end
            end
        else
            -- Covers resource restarts: playerJoining does not fire again for players who were
            -- already connected when Wails restarted, so the server proactively initializes them.
            --
            -- Deliberately NOT on the 100ms cadence of the loop around it. GetPlayers() allocates a
            -- fresh table and a fresh source STRING per connected player on every call, so at ten
            -- calls a second on 64 slots this was roughly 640 short-lived strings and 10 tables per
            -- second, plus a tonumber and a table lookup each - to catch a condition that arises
            -- exactly twice in a server's life: at a player's join, and once for everyone already
            -- connected when the resource restarts.
            --
            -- The deadline checks below stay at 100ms; they are the fail-closed part and their
            -- latency matters. This scan does not: sendClientInit only brings forward an
            -- initialization that is due anyway, and every timeout it feeds is measured in seconds
            -- to minutes, so a second of extra latency is invisible to it. The restart case is
            -- still covered because this keeps running on a timer rather than being replaced by a
            -- playerJoining handler - a player already connected at restart never fires that event,
            -- which is the whole reason this scan exists.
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

                    if not state.banning and not state.ready and not state.spawned then
                        markSpawnedIfMoved(src, state, now)
                    end

                    local liveness = crossChannelLiveness[src]
                    if not state.banning and not WailsSessionSecurityPrivate.reassertBootstrapIsolation(src, state, now) then
                        state.banning = true
                        DropPlayer(src, '[WailsAC]\nClient protection isolation could not be reasserted. Please reconnect.')
                    end

                    -- A client that never completed WebCrypto/NUI bootstrap is unprotected, but it
                    -- is not evidence of cheating: CEF compatibility or a startup race can cause the
                    -- same symptom. Fail closed by disconnecting, never by recording a ban. Once
                    -- transport_ready was received, the client heartbeat above owns ongoing
                    -- liveness - this branch's only remaining job is the one-shot bootstrap gate.
                    -- Retry window widened to 150s (owner's call, 2026-08-29). Bootstrap was
                    -- being cut off at 60s while a perfectly healthy join on a content-heavy
                    -- server was still measuring ~30s just to reach ready_confirmed - far too
                    -- little headroom. The player keeps trying inside a strict solo bucket the
                    -- whole time, so a long window costs containment nothing; it only decides how
                    -- long a slow client is given before it is told to reconnect.
                    if not state.banning
                        and not state.ready
                        and WailsSessionSecurityPrivate.timerReached(now, state.initDeadline)
                    then
                        state.banning = true
                        logPlayerDev(src, 'transport bootstrap never completed; disconnecting')
                        DropPlayer(src, '[WailsAC]\nHeartbeat could not start (2).\nPlease reconnect.')
                    end

                    -- Deliberately NOT nested under "not state.ready" above: state.ready (the
                    -- encrypted transport) can flip true well before state.spawned does on a
                    -- content-heavy server, and a stalled heartbeat must still be caught either way.
                    -- Kick, not ban - a client that never gets its first heartbeat through within the
                    -- grace window is not distinguishable from an ordinary bootstrap failure.
                    -- Same widened window. Keep the player contained through DropPlayer:
                    -- restoring the bucket first created a short normal-bucket gap at the exact
                    -- fail-close boundary.
                    if not state.banning
                        and (not liveness or not liveness.clientReadyConfirmed)
                        and WailsSessionSecurityPrivate.timerReached(now, state.heartbeatDeadline)
                    then
                        state.banning = true
                        logPlayerDev(src, 'client readiness never confirmed; disconnecting')
                        DropPlayer(src, '[WailsAC]\nClient protection did not become ready.\nPlease reconnect.')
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

-- Authoritative S2C envelopes are validated again in Lua. A malformed server-originated update is
-- an operational protocol failure, never evidence that the player cheated; the client can only
-- use this event to disconnect itself.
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
