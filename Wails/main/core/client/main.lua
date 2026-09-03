
-- ----------------------------------------------------------------------------
-- [2/3] Client main — session token + detection config + report/enabled helpers.
-- ----------------------------------------------------------------------------

sessionToken = nil -- private only; never published on Wails
-- One private identity keeps the legitimate live session/transport values which change during
-- wails:init. Reusing this slot instead of adding another top-level local also keeps the fused chunk
-- within Lua 5.4's 200-local compilation limit.
local trustedSessionState = {
    token = nil,
    transportSessionId = nil,
    transportEpoch = nil,
    legacyDetectionPolicy = {},
    actionGrants = {},
    actionGrantRevision = 0,
    installedActionBuckets = {},
    installedNetworkObservationTimes = {},
    installedAllowedWeapons = {},
    installedAllowedTextures = {},
    expectedResources = {},
    resourceHeartbeats = {},
    resourceCatalogReady = false,
    resourceCatalogGraceUntil = 0,
    installedEventBridges = {},
    installedEventBridgeBuckets = {},
    installedEventBridgeSequences = {},
}

-- detectionConfig is the actual source of truth IsEnabled reads from - never exposed directly on
-- any public table, so no amount of tampering with Wails.DetectionConfig (replace the slot, mutate
-- a member, rawset a shadow) can affect what IsEnabled returns. Wails.DetectionConfig itself is
-- only ever a READONLY view built by makeReadonlyConfigView below, purely for a user detection
-- that wants to display/introspect the config - writes to it are dropped and reported as tamper,
-- reads pass through to the real table. wails:init (below) is the only legitimate writer.
local detectionConfig = {} -- nothing enabled until the server relays real config via wails:init
local trustedDetectionConfig = detectionConfig
local trustedDetectionConfigSnapshot = {}
trustedSessionState.detectionConfig = detectionConfig
trustedSessionState.detectionConfigSnapshot = trustedDetectionConfigSnapshot
-- Evidence is opt-in and starts disabled until the server-authenticated init carries the Panel
-- setting. This is also checked by the NUI callback and the encrypted evidence-control handler.
local gameplayProofEnabled = false
local trustedGameplayProofEnabled = false
local clientFullyInitialized = false
local trustedClientFullyInitialized = false

local function updateDetectionConfigBaseline(config)
    local snapshot = {}
    for key, value in Trusted.next, config do snapshot[key] = value end
    trustedDetectionConfig = config
    trustedDetectionConfigSnapshot = snapshot
    trustedSessionState.detectionConfig = config
    trustedSessionState.detectionConfigSnapshot = snapshot
end

local function sanitizeDetectionConfig(config)
    if Trusted.type(config) ~= 'table' then return nil end
    local clean = {}
    local count = 0
    for key, value in Trusted.next, config do
        if Trusted.type(key) ~= 'string' or #key < 1 or #key > 64 then return nil end
        if value ~= true and value ~= false then return nil end
        count = count + 1
        if count > 128 then return nil end
        -- Mandatory trust-boundary controls are not customer policy. Strip rolling/legacy keys
        -- instead of allowing a stored `false` to become an off switch for self-protection.
        if key ~= 'AntiCheatTamper'
            and key ~= 'AntiVanity'
            and key ~= 'AntiUnisolatedInjection'
            and key ~= 'AntiTriggerServerEvent'
            and key ~= 'AntiTriggerClientEvent'
            and key ~= 'AntiSpoofer'
        then
            clean[key] = value
        end
    end
    return clean
end

Trusted.sanitizeLegacyDetectionPolicy = function(policy)
    if Trusted.type(policy) ~= 'table' then return nil end
    local schema = {
        ClientReviveEvent = 'string', IgnoredEvents = 'stringList',
        IgnoredExecutionPatterns = 'stringList', AddonWeapons = 'stringList',
        BlackListedWeapons = 'stringList', WhiteListedProjectiles = 'stringList',
        ProjectilesLimitIn5Seconds = 'number', ProjectileWindowMs = 'number',
        LogProjectileSpawnsToConsole = 'boolean', BlackListedVehicles = 'stringList',
        WhiteListedVehicles = 'stringList', VehiclesLimitIn5Seconds = 'number',
        VehicleWindowMs = 'number', DeleteVehicleOnDestroy = 'boolean', NoCarKill = 'boolean',
        LogVehicleSpawnsToConsole = 'boolean', BlackListedPeds = 'stringList',
        WhiteListedPeds = 'stringList', PedsLimitIn5Seconds = 'number', PedWindowMs = 'number',
        DisableNPCPopulation = 'boolean', LogPedSpawnsToConsole = 'boolean',
        BlackListedObjects = 'stringList', WhiteListedObjects = 'stringList',
        ObjectsLimitIn5Seconds = 'number', ObjectWindowMs = 'number',
        LogObjectSpawnsToConsole = 'boolean', BlackListedExplosions = 'numberList',
        ExplosionsLimitIn5Seconds = 'number', ExplosionWindowMs = 'number',
        CancelAllExplosions = 'boolean', CancelAllFires = 'boolean',
        LogExplosionSpawnsToConsole = 'boolean', WhiteListedParticles = 'stringList',
        MaxParticleScale = 'number', LogParticleSpawnsToConsole = 'boolean',
        SuspiciousDropReasons = 'stringList', ChatPayloadFragments = 'stringList',
        BlackListedAnimations = 'stringList', AllowedPedModels = 'stringList',
    }
    -- Keep this side compatible with the immediately previous Panel contract. Only an additive
    -- list may be absent, and absence means the mitigation is disabled. Every unknown key and
    -- every other missing field still rejects the init envelope, which is why this set has to be
    -- kept in lockstep with server.lua's copy: a key the Panel can send but this validator does
    -- not know is not a tolerated extra, it rejects the whole policy snapshot.
    local additiveKeys = { BlackListedAnimations = true, AllowedPedModels = true }
    local absentAdditiveKeys = 0
    for key in Trusted.next, additiveKeys do
        if Trusted.rawget(policy, key) == nil then absentAdditiveKeys = absentAdditiveKeys + 1 end
    end
    local clean, seen = {}, 0
    for key, value in Trusted.next, policy do
        local expected = schema[key]
        if not expected then return nil end
        if expected == 'boolean' then
            if Trusted.type(value) ~= 'boolean' then return nil end
            clean[key] = value
        elseif expected == 'number' then
            if Trusted.type(value) ~= 'number' or value < 0 or value > 600000 then return nil end
            if (Trusted.string.match(key, 'LimitIn5Seconds$')
                or Trusted.string.match(key, 'WindowMs$')) and value < 1
            then
                return nil
            end
            clean[key] = value
        elseif expected == 'string' then
            if Trusted.type(value) ~= 'string' or #value > 256 then return nil end
            clean[key] = value
        else
            if Trusted.type(value) ~= 'table' or #value > 512 then return nil end
            local copied, entries = {}, 0
            for index, entry in Trusted.next, value do
                if Trusted.type(index) ~= 'number' or index ~= Trusted.math.floor(index)
                    or index < 1 or index > #value
                    or (expected == 'stringList' and (Trusted.type(entry) ~= 'string'
                        or #entry < 1 or #entry > 128))
                    or (expected == 'numberList' and (Trusted.type(entry) ~= 'number'
                        or entry ~= Trusted.math.floor(entry) or entry < -2147483648
                        or entry > 4294967295))
                then
                    return nil
                end
                entries = entries + 1
                copied[index] = entry
            end
            if entries ~= #value then return nil end
            clean[key] = copied
        end
        seen = seen + 1
    end
    local expectedCount = 0
    for key in Trusted.next, schema do
        expectedCount = expectedCount + 1
        if clean[key] == nil and not additiveKeys[key] then return nil end
    end
    for key in Trusted.next, additiveKeys do
        if clean[key] == nil then clean[key] = {} end
    end
    return seen == expectedCount - absentAdditiveKeys and clean or nil
end

Trusted.legacyDetectionPolicyCompatible = function(config, policy)
    if Trusted.type(config) ~= 'table' or Trusted.type(policy) ~= 'table' then return false end
    local requirements = {
        WeaponBlacklist = 'BlackListedWeapons',
        ProjectileWhitelist = 'WhiteListedProjectiles',
        VehicleBlacklist = 'BlackListedVehicles',
        VehicleWhitelist = 'WhiteListedVehicles',
        PedBlacklist = 'BlackListedPeds',
        PedWhitelist = 'WhiteListedPeds',
        ObjectBlacklist = 'BlackListedObjects',
        ObjectWhitelist = 'WhiteListedObjects',
        ExplosionBlacklist = 'BlackListedExplosions',
        ParticleWhitelist = 'WhiteListedParticles',
    }
    for toggle, listKey in Trusted.next, requirements do
        if config[toggle] == true then
            local values = policy[listKey]
            if Trusted.type(values) ~= 'table' or #values == 0 then return false end
        end
    end
    return true
end

-- Keep the client population state in lockstep with the authenticated Panel policy. This is the
-- same population suppression sequence WaveShield uses: without it, ambient traffic can still be
-- attributed to a player by OneSync and make SpawnVehicleAI's server-side Type-5 check noisy.
-- Every native is resolved from the private bootstrap snapshot; a missing build-specific native
-- is skipped rather than preventing the remaining population controls from being applied.
local npcPopulationSuppressedByWails = false
Trusted.applyNpcPopulationPolicy = function(disabled)
    local function callPopulationNative(name, ...)
        local fn = protectedDynamicFunctions[name]
        if Trusted.type(fn) == 'function' then Trusted.pcall(fn, ...) end
    end

    if disabled == true then
        npcPopulationSuppressedByWails = true
        callPopulationNative('SetRandomEventFlag', false)
        callPopulationNative('DisableVehicleDistantlights', true)
        callPopulationNative('SetPedPopulationBudget', 0)
        callPopulationNative('SetVehiclePopulationBudget', 0)
        for service = 1, 15 do callPopulationNative('EnableDispatchService', service, false) end
        callPopulationNative('SetRandomBoats', false)
        callPopulationNative('SetGarbageTrucks', false)
        callPopulationNative('SetRandomTrains', false)
        callPopulationNative('SetCreateRandomCops', false)
        callPopulationNative('SetCreateRandomCopsOnScenarios', false)
        callPopulationNative('SetCreateRandomCopsNotOnScenarios', false)
        local playerId = protectedDynamicFunctions.PlayerId
        if Trusted.type(playerId) == 'function' then
            local playerOk, player = Trusted.pcall(playerId)
            if playerOk then callPopulationNative('SetDispatchCopsForPlayer', player, false) end
        end
        callPopulationNative('DistantCopCarSirens', false)
    else
        -- An initially disabled Panel switch must be a true no-op: Wails must not rewrite another
        -- population resource's state. Only undo settings after this exact client previously ran
        -- Wails' suppression branch.
        if not npcPopulationSuppressedByWails then return end
        npcPopulationSuppressedByWails = false
        callPopulationNative('SetRandomEventFlag', true)
        callPopulationNative('DisableVehicleDistantlights', false)
        callPopulationNative('SetPedPopulationBudget', 3)
        callPopulationNative('SetVehiclePopulationBudget', 3)
        for service = 1, 15 do callPopulationNative('EnableDispatchService', service, true) end
        callPopulationNative('SetRandomBoats', true)
        callPopulationNative('SetGarbageTrucks', true)
        callPopulationNative('SetRandomTrains', true)
        callPopulationNative('SetCreateRandomCops', true)
        callPopulationNative('SetCreateRandomCopsOnScenarios', true)
        callPopulationNative('SetCreateRandomCopsNotOnScenarios', true)
        local playerId = protectedDynamicFunctions.PlayerId
        if Trusted.type(playerId) == 'function' then
            local playerOk, player = Trusted.pcall(playerId)
            if playerOk then callPopulationNative('SetDispatchCopsForPlayer', player, true) end
        end
        callPopulationNative('DistantCopCarSirens', true)
    end
end

-- FiveM emits this before a local ambient ped exists. Cancelling only while the authenticated
-- DisableNPCPopulation policy is active prevents ambient peds from reaching OneSync ownership.
internalAddEventHandler('populationPedCreating', function()
    if trustedSessionState.legacyDetectionPolicy.DisableNPCPopulation == true then
        local cancelEvent = protectedDynamicFunctions.CancelEvent
        if Trusted.type(cancelEvent) == 'function' then Trusted.pcall(cancelEvent) end
    end
end)

local function detectionConfigsEqual(a, b)
    for key, value in Trusted.next, a do
        if Trusted.rawget(b, key) ~= value then return false end
    end
    for key, value in Trusted.next, b do
        if Trusted.rawget(a, key) ~= value then return false end
    end
    return true
end

-- Revision equality alone does not prove the private table still contains the policy that revision
-- names. A pre-captured debug primitive could mutate detectionConfig and its repair snapshot
-- together, then keep echoing the unchanged revision. Recompute two deterministic 31-bit rolling
-- witnesses from the ACTUAL decision table on every heartbeat. Poly1305 authenticates the resulting
-- field; this is an integrity witness, not a replacement cryptographic primitive.
-- Sorting every nested blacklist/whitelist on every two-second heartbeat was the dominant
-- obfuscated-client spike. Cache only the canonical key order per table identity; every call still
-- enumerates the live table, validates its complete key set and hashes every current value. A key
-- addition/removal invalidates and rebuilds the plan, so this changes allocation cost, not the
-- authenticated integrity semantics.
Trusted.detectionFingerprintKeyPlans = Trusted.setmetatable({}, { __mode = 'k' })
-- LPH_NO_VIRTUALIZE, not LPH_JIT_MAX. A profiler trace of a real obfuscated build put this single
-- call at 7.783ms average inside every two-second heartbeat - 78% of the whole heartbeat and the
-- largest single frame contributor in the client. That is roughly 2.8us per elementary operation
-- for `h = (h * 131 + b) % M`, which is not an algorithmic problem: JIT_MAX keeps a block inside
-- Luraph's VM and only drops bytecode security passes, so every one of the ~2780 folds this
-- performs was a VM dispatch. Taking it out of the VM is the only lever that moves it.
--
-- Safe to un-virtualize, unlike a detection body: this is an unkeyed hash over policy the server
-- already holds its own copy of. Reading the algorithm grants nothing - an attacker with client
-- control can always fingerprint a retained honest table while running a tampered one, and the
-- keyed part of the heartbeat is the Poly1305 tag over the plaintext, which stays virtualized.
-- Nothing introspects this closure, so trap 3 in AGENTS.md does not apply in either direction.
local detectionConfigFingerprint = LPH_NO_VIRTUALIZE(function(config, legacyPolicy)
    local hash1, hash2 = 104729, 130363
    local function mix(value)
        hash1 = (hash1 * 131 + value) % 2147483647
        hash2 = (hash2 * 137 + value) % 2147483629
    end
    -- Byte-for-byte the same arithmetic as `mix`, in the same order, deliberately. The cost of this
    -- fingerprint was never the four operations - it was calling a closure and indexing
    -- `Trusted.string` once per byte, roughly 2780 times per heartbeat for a config whose ~163 key
    -- names never change. Inlining removes the call and the table index while leaving the computed
    -- value identical, which matters because the server recomputes this fingerprint from its own
    -- copy and compares.
    --
    -- A closed-form fold (each string collapsed to one multiply-add via the linear recurrence) was
    -- tried and rejected: it is exact in Lua 5.4's 64-bit integers but needs products near 4.6e18,
    -- which the fengari-based test oracle cannot represent. That would have left the client/server
    -- agreement unverifiable by this repo's own tests. Do not reintroduce it without an oracle that
    -- is exact at that magnitude.
    local fingerprintStringByte = Trusted.string.byte
    local function mixString(value)
        local length = #value
        hash1 = (hash1 * 131 + length) % 2147483647
        hash2 = (hash2 * 137 + length) % 2147483629
        for index = 1, length do
            local byte = fingerprintStringByte(value, index)
            hash1 = (hash1 * 131 + byte) % 2147483647
            hash2 = (hash2 * 137 + byte) % 2147483629
        end
    end
    local function orderedKeys(value)
        local plan = Trusted.detectionFingerprintKeyPlans[value]
        if plan then
            local count = 0
            for key in Trusted.next, value do
                if Trusted.type(key) ~= 'string' and Trusted.type(key) ~= 'number' then return nil end
                count = count + 1
                if plan.lookup[key] ~= true then plan = nil end
            end
            if plan and count == plan.count then return plan.keys end
        end

        local keys, lookup = {}, {}
        for key in Trusted.next, value do
            if Trusted.type(key) ~= 'string' and Trusted.type(key) ~= 'number' then return nil end
            keys[#keys + 1] = key
            lookup[key] = true
        end
        -- Keep private fingerprint state away from the non-proven higher-order sorting slot.
        -- Config tables are capped, so deterministic insertion sorting is safely bounded here.
        for index = 2, #keys do
            local key = keys[index]
            local keyType = Trusted.type(key)
            local cursor = index - 1
            while cursor >= 1 do
                local previous = keys[cursor]
                local previousType = Trusted.type(previous)
                local comesAfter = previousType == keyType and previous > key
                    or previousType > keyType
                if not comesAfter then break end
                keys[cursor + 1] = previous
                cursor = cursor - 1
            end
            keys[cursor + 1] = key
        end
        Trusted.detectionFingerprintKeyPlans[value] = {
            keys = keys,
            lookup = lookup,
            count = #keys,
        }
        return keys
    end
    local function visit(value)
        local valueType = Trusted.type(value)
        if valueType == 'boolean' then
            mix(value and 257 or 263)
        elseif valueType == 'number' then
            -- Same inlining as mixString, minus the leading length fold: numbers deliberately mix
            -- only the bytes of their formatted form, and that asymmetry is part of the value the
            -- server reproduces.
            local encoded = Trusted.string.format('%.6f', value)
            for index = 1, #encoded do
                local byte = fingerprintStringByte(encoded, index)
                hash1 = (hash1 * 131 + byte) % 2147483647
                hash2 = (hash2 * 137 + byte) % 2147483629
            end
        elseif valueType == 'string' then
            mixString(value)
        elseif valueType == 'table' then
            local keys = orderedKeys(value)
            if not keys then return false end
            mix(#keys)
            for index = 1, #keys do
                if not visit(keys[index]) or not visit(value[keys[index]]) then return false end
            end
        else
            return false
        end
        return true
    end
    if not visit(config) or not visit(legacyPolicy) then return nil end
    return Trusted.tostring(hash1) .. ':' .. Trusted.tostring(hash2)
end)

local function isValidPolicyRevision(revision)
    return Trusted.type(revision) == 'number'
        and revision == Trusted.math.floor(revision)
        and revision >= 1
        and revision <= 1000000000000
end

local function makeReadonlyConfigView(source)
    local publicBacking = {}
    local publicBaseline = {}
    for key, value in Trusted.next, source do
        publicBacking[key] = value
        publicBaseline[key] = value
    end
    local configMetatable = {
        -- The metatable exposes only a disposable copy. Even pre-captured raw debug introspection
        -- cannot recover the private detectionConfig table through this public view.
        __index = publicBacking,
        __newindex = function() end,
        __metatable = false,
        __pairs = function() return readonlyPairs(publicBacking) end,
    }
    local view = Trusted.setmetatable({}, configMetatable)
    trustedDetectionConfigMetatable = configMetatable
    trustedDetectionConfigMetatableFields = {
        __index = configMetatable.__index,
        __newindex = configMetatable.__newindex,
        __metatable = configMetatable.__metatable,
        __pairs = configMetatable.__pairs,
    }
    trustedDetectionConfigPublicBacking = publicBacking
    trustedDetectionConfigPublicBaseline = publicBaseline
    return view
end

trustedWailsTable.DetectionConfig = makeReadonlyConfigView(detectionConfig)
trustedDetectionConfigView = trustedWailsTable.DetectionConfig
local transportSessionId = nil
local transportEpoch = nil
local transportLastFailure = nil
local transportBrowserReady = false
local transportBrowserCapability = nil
local heartbeatBrowserCapability = nil
local pendingBrowserRotationCapability = nil
local transportBrowserCandidate = nil
local transportBrowserChallenge = nil
local transportBrowserChallengeCounter = 0
local pendingTransportConfigJson = nil
local c2sLaneSet = {}
local registeredControlLanes = {}
local supplementaryIdentifiers = {}

-- Public diagnostic events are useful only when bound to the exact currently installed
-- server-issued session. Without all three identities a stale event from a previous source
-- generation could disconnect a newly-connected player who reused the same numeric source.
Trusted.ReportSessionBoundFailure = function(eventName, code, detail)
    if Trusted.type(sessionToken) ~= 'string'
        or Trusted.type(transportSessionId) ~= 'string'
        or Trusted.type(transportEpoch) ~= 'number'
        or Trusted.type(code) ~= 'string'
    then
        return false
    end
    local normalizedDetail = Trusted.type(detail) == 'string'
        and Trusted.string.sub(detail, 1, 200)
        or ''
    local sent = Trusted.pcall(
        internalTriggerServerEvent,
        eventName,
        Trusted.string.sub(code, 1, 96),
        normalizedDetail,
        sessionToken,
        transportSessionId,
        transportEpoch
    )
    return sent == true
end

Trusted.ReportClientProtocolFailure = function(code, detail, initFailure)
    return Trusted.ReportSessionBoundFailure(
        initFailure and 'wails:transportInitFailed' or 'wails:clientProtocolFailure',
        code,
        detail
    )
end

Trusted.ReportAuthenticatedScriptError = function(sourceLabel, message)
    return Trusted.ReportSessionBoundFailure('wails:scriptError', sourceLabel, message)
end

local function postPendingTransportInit()
    if not transportBrowserReady
        or Trusted.type(transportBrowserCapability) ~= 'string'
        or Trusted.type(pendingTransportConfigJson) ~= 'string'
    then
        return false
    end
    return internalSendNUIMessage({
        type = 'secure_transport_init',
        browserCapability = transportBrowserCapability,
        data = {
            configJson = pendingTransportConfigJson,
            gameplayProofEnabled = gameplayProofEnabled,
            devMode = clientDevMode,
        },
    })
end

local function secureSend(messageType, payload, priority, lane, receiptId, delivery)
    if not transportSessionId
        or not transportBrowserReady
        or Trusted.type(transportBrowserCapability) ~= 'string'
        or Trusted.type(messageType) ~= 'string'
        or Trusted.type(payload) ~= 'table'
    then
        return false
    end
    return internalSendNUIMessage({
        type = 'secure_transport_send',
        browserCapability = transportBrowserCapability,
        data = {
            sessionId = transportSessionId,
            epoch = transportEpoch,
            messageType = messageType,
            payload = payload,
            priority = priority or 'normal',
            lane = lane,
            receiptId = receiptId,
            delivery = delivery == 'latent' and 'latent' or 'reliable',
        },
    })
end
local trustedSecureSend = secureSend -- separate upvalue cell for closure-integrity repair

-- ----------------------------------------------------------------------------
-- Raw-hash cross-check for a small set of simple, well-understood Ped-typed getter natives
-- natives (2026-07-25, user request following a real incident where CreateThread/Wait were hooked
-- pre-boot with zero signal - see the client.lua invoker/watchdog changes earlier the same day).
-- Compares the NAMED native (what a normal detection would call, kept in sync with the live global
-- by the watchdog above) against a raw Citizen.InvokeNative(hash, ...) call using that same native's
-- real hash - two structurally independent paths to the same piece of engine truth. A hooked NAMED
-- global cannot fake the raw path too without ALSO hooking Citizen.InvokeNative itself (separately
-- identity-watched, see wrappedCitizenMembers above), so a persistent mismatch is strong,
-- hook-agnostic evidence - unlike every identity-based check elsewhere in this file, it does not
-- matter whether the hook was installed before or after this file's own boot, since it never
-- compares against a stored baseline at all, only against the engine's own answer right now.
--
-- IMPORTANT: the raw call runs in the CLIENT Lua VM, so these must be the original GTA V
-- 64-bit native hashes, not the short CFX/server-binding hashes from natives_server.js. The latter
-- resolve for named wrappers but return zero/false when sent through this client raw path (the live
-- diagnostic exposed exactly that mistake). CFX-only natives such as NetworkGetEntityOwner and
-- NetworkGetFirstEntityOwner are intentionally excluded: they have no corresponding GTA 64-bit
-- hash that can be used as an independent client raw call.
--
-- A single mismatch is never a ban signal. Sequential getters can race a changing value and native
-- result conventions can drift between artifacts. The worker keeps the same target selected and
-- only latches `native-cross-check-confirmed` after three consecutive mismatches; any clean match
-- resets that target. The server currently treats this reworked signal as quarantine/reconnect-only
-- until its exact target/calling conventions pass a fresh live artifact test; the server-side
-- hard-context allowlist remains the only authority that can later arm it.
-- Measured cost on a real server, 2026-07-25: ~0.12ms per tick at the original 5s interval/
-- all-3-natives-per-tick design - more than double the ENTIRE rest of the anticheat's periodic cost
-- (the heartbeat alone was ~0.05ms). Native calls are comparatively expensive in FiveM. User
-- feedback after seeing that number: the absolute cost isn't the real problem, the 5s cadence is -
-- one rotating native per 15s tick instead of three per 5s tick is the agreed middle ground (~9x
-- fewer native calls per unit time than the original, not 18x, but visibly less "every 5 seconds").
--
-- Expanded 2026-07-25 from 3 to 14 targets (user request: "wir brauchen die gleiche prot für alle"),
-- Expanded 2026-07-25 from 3 to the currently verified GTA-client targets. Natives with an extra
-- optional argument carry `secondArgument` below so the raw call has the same argument shape as the
-- named wrapper (GetEntityCoords and IsPedInAnyVehicle both have a second BOOL parameter). The
-- remaining client-only or setter natives are deliberately not included: a raw getter comparison
-- is only useful when both sides are known to address the same engine function.
--
-- Type-aware: `result` describes how the two returned values get compared (exact for integers,
-- logical equivalence for booleans, small-epsilon for float/vector). The raw call uses the same
-- marker order as Cfx's generated Lua native wrappers: `hash, ped, _r, _ri/_rf/_rv`, where `_r`
-- is ReturnResultAnyway() and the typed marker follows it. Omitting `_r` made InvokeNative return
-- false on the live FXServer; passing only the typed marker made it return zero values.
local nativeCrossCheckConfig = {
    -- Re-armed 2026-07-25 (was disabled after the 0.12ms/5s performance complaint, redesigned to
    -- 1 native/15s in the meantime - see this table's own history further down). User explicitly
    -- asked why not bannend, given a false positive on the CONTROLLED TEST SERVER just means
    -- checking the devlog, not banning a real paying customer - re-verify live there.
    enabled = true,
    intervalMs = 15000,
    -- Bootstrap warmup. The server's pulse baseline snapshots each lane's counter at the FIRST
    -- heartbeat and then requires every lane to advance past it before it releases the joining
    -- player from the spawn isolation bucket. This loop already runs one pass at boot, so that
    -- pass is inside the baseline - and the next one is 15s away, which is what kept players in
    -- the solo session for ~32s while every other lane had long since reported.
    --
    -- Running the first few rotations quickly guarantees an advance within ~1s of whenever the
    -- baseline lands. Nothing is skipped or relaxed: the same checks run, just sooner, and four
    -- of the twelve targets now get covered in the first seconds instead of the first minute.
    warmupPasses = 4,
    warmupIntervalMs = 1000,
    targets = {
        { name = 'GetEntityHealth', hash = 0xEEF059FAD016D209, result = 'int' },
        { name = 'GetPedArmour', hash = 0x9483AF821605B1D8, result = 'int' },
        { name = 'GetSelectedPedWeapon', hash = 0x0A6DB4965674D243, result = 'hash' },
        { name = 'GetEntityModel', hash = 0x9F47B058362C84B5, result = 'hash' },
        { name = 'GetEntitySpeed', hash = 0xD5037BA82E12416F, result = 'float' },
        { name = 'GetEntityVelocity', hash = 0x4805D2B1D8CF94A9, result = 'vector' },
        { name = 'GetEntityCoords', hash = 0x3FEF770D40960D5A, result = 'vector', secondArgument = false },
        { name = 'DoesEntityExist', hash = 0x7239B21A38F536BA, result = 'bool' },
        { name = 'IsPedInAnyVehicle', hash = 0x997ABD671D25CA0B, result = 'bool', secondArgument = false },
        { name = 'IsPedRagdoll', hash = 0x47E4E977581C5B55, result = 'bool' },
        { name = 'IsPedStrafing', hash = 0xE45B7F222DE47E09, result = 'bool' },
        { name = 'IsPedOnMount', hash = 0x460BC76A0E10655E, result = 'bool' },
    },
}
-- nativeCrossCheckValuesMatch and its epsilon are declared INSIDE this if-block on purpose, not as
-- top-level locals - both are only ever needed here, and this file is already tight against Lua's
-- 200-active-local-per-function ceiling (see nativeCrossCheckConfig's own comment on that incident
-- earlier today). A block-scoped local's slot is freed once its `end` is reached, so keeping these
-- inside the `if` costs nothing after this block finishes, unlike a top-level local which stays
-- "active" for the rest of the file. No local shadow of Trusted.math.abs here either (2026-07-25
-- cleanup) - the global Trusted table is already an upvalue here, a per-block shadow of the exact
-- same value added nothing.
if nativeCrossCheckConfig.enabled
    and Trusted.type(Trusted.Citizen.InvokeNative) == 'function'
    and Trusted.type(Trusted.Citizen.ReturnResultAnyway) == 'function'
    and Trusted.type(Trusted.Citizen.ResultAsInteger) == 'function'
    and Trusted.type(Trusted.Citizen.ResultAsFloat) == 'function'
    and Trusted.type(Trusted.Citizen.ResultAsVector) == 'function'
then
    local NATIVE_CROSS_CHECK_FLOAT_EPSILON = 0.01
    local function nativeCrossCheckValuesMatch(resultType, namedValue, rawValue)
        if resultType == 'int' then
            return Trusted.type(namedValue) == 'number'
                and Trusted.type(rawValue) == 'number'
                and namedValue == rawValue
        end
        if resultType == 'hash' then
            if Trusted.type(namedValue) ~= 'number' or Trusted.type(rawValue) ~= 'number' then return false end
            -- Hash-returning wrappers may expose the same uint32 as signed or unsigned Lua numbers.
            local modulo = 4294967296
            return namedValue % modulo == rawValue % modulo
        end
        if resultType == 'bool' then
            local function normalizeNativeBoolean(value)
                if value == true or value == 1 then return true end
                if value == false or value == 0 then return false end
                return nil
            end
            local namedBoolean = normalizeNativeBoolean(namedValue)
            local rawBoolean = normalizeNativeBoolean(rawValue)
            return namedBoolean ~= nil and rawBoolean ~= nil and namedBoolean == rawBoolean
        end
        if resultType == 'float' then
            return Trusted.type(namedValue) == 'number' and Trusted.type(rawValue) == 'number'
                and Trusted.math.abs(namedValue - rawValue) < NATIVE_CROSS_CHECK_FLOAT_EPSILON
        end
        if resultType == 'vector' then
            if Trusted.type(namedValue) ~= 'table' and Trusted.type(namedValue) ~= 'vector3' then return false end
            if Trusted.type(rawValue) ~= 'table' and Trusted.type(rawValue) ~= 'vector3' then return false end
            local nx, ny, nz = namedValue.x, namedValue.y, namedValue.z
            local rx, ry, rz = rawValue.x, rawValue.y, rawValue.z
            if Trusted.type(nx) ~= 'number' or Trusted.type(ny) ~= 'number' or Trusted.type(nz) ~= 'number' then return false end
            if Trusted.type(rx) ~= 'number' or Trusted.type(ry) ~= 'number' or Trusted.type(rz) ~= 'number' then return false end
            return Trusted.math.abs(nx - rx) < NATIVE_CROSS_CHECK_FLOAT_EPSILON
                and Trusted.math.abs(ny - ry) < NATIVE_CROSS_CHECK_FLOAT_EPSILON
                and Trusted.math.abs(nz - rz) < NATIVE_CROSS_CHECK_FLOAT_EPSILON
        end
        return false
    end
    -- These markers are process-level values in the Cfx Lua loader. Capture them once and reuse
    -- them for every raw invocation, exactly like citizen/scripting/lua/natives_loader.lua does.
    local crossCheckResultMarkers = {
        base = Trusted.Citizen.ReturnResultAnyway(),
        int = Trusted.Citizen.ResultAsInteger(),
        float = Trusted.Citizen.ResultAsFloat(),
        vector = Trusted.Citizen.ResultAsVector(),
    }
    local function invokeRawCrossCheckNative(target, ped)
        local base = crossCheckResultMarkers.base
        local secondArgument = target.secondArgument
        if target.result == 'int' or target.result == 'hash' then
            if secondArgument ~= nil then
                return Trusted.Citizen.InvokeNative(target.hash, ped, secondArgument, base, crossCheckResultMarkers.int)
            end
            return Trusted.Citizen.InvokeNative(target.hash, ped, base, crossCheckResultMarkers.int)
        end
        if target.result == 'float' then
            if secondArgument ~= nil then
                return Trusted.Citizen.InvokeNative(target.hash, ped, secondArgument, base, crossCheckResultMarkers.float)
            end
            return Trusted.Citizen.InvokeNative(target.hash, ped, base, crossCheckResultMarkers.float)
        end
        if target.result == 'vector' then
            if secondArgument ~= nil then
                return Trusted.Citizen.InvokeNative(target.hash, ped, secondArgument, base, crossCheckResultMarkers.vector)
            end
            return Trusted.Citizen.InvokeNative(target.hash, ped, base, crossCheckResultMarkers.vector)
        end
        if secondArgument ~= nil then
            return Trusted.Citizen.InvokeNative(target.hash, ped, secondArgument, base)
        end
        return Trusted.Citizen.InvokeNative(target.hash, ped, base)
    end
    threadRuntime.create(function()
        local nextTargetIndex = 1
        local completedPasses = 0
        local mismatchStreaks = {}
        local REQUIRED_CONSECUTIVE_MISMATCHES = 3
        while true do
            -- Trusted.threadPrint('nativeCrossCheck') -- DEBUG-THREADPRINT
            if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin('nativeCrossCheck') end -- DEBUG-PROFILERSCOPE
            local executionContextOk = clearCurrentDebugHook('native-cross-check')
                and verifySecurityCoroutineContext('native-cross-check')
            local pedOk, ped = Trusted.pcall(nativeSnapshot.PlayerPedId)
            if pedOk and Trusted.type(ped) == 'number' and ped ~= 0 then
                clearWeakExecutionAnomaly('native-cross-check-call', 'player-ped')
                local targets = nativeCrossCheckConfig.targets
                local target = targets[nextTargetIndex]
                local namedFn = nativeSnapshot[target.name]
                if Trusted.type(namedFn) == 'function' then
                    local namedOk, namedValue = Trusted.pcall(namedFn, ped)
                    local rawOk, rawValue = Trusted.pcall(invokeRawCrossCheckNative, target, ped)
                    if namedOk and rawOk then
                        clearWeakExecutionAnomaly('native-cross-check-call', target.name)
                        if nativeCrossCheckValuesMatch(target.result, namedValue, rawValue) then
                            clearWeakExecutionAnomaly('native-cross-check', target.name)
                            mismatchStreaks[target.name] = nil
                            nextTargetIndex = nextTargetIndex % #targets + 1
                        else
                            local streak = (mismatchStreaks[target.name] or 0) + 1
                            mismatchStreaks[target.name] = streak
                            if streak >= REQUIRED_CONSECUTIVE_MISMATCHES then
                                -- One raw/named disagreement is not durable-ban proof: sequential
                                -- getters can race state changes and native result conventions can
                                -- drift with an artifact. Keep the same target selected and require
                                -- three consecutive mismatches. A clean comparison resets the
                                -- streak; call failures are availability diagnostics, never cheat
                                -- evidence.
                                if reportTamper then
                                    reportTamper('native-cross-check-confirmed', target.name)
                                end
                                mismatchStreaks[target.name] = nil
                                nextTargetIndex = nextTargetIndex % #targets + 1
                            end
                        end
                    else
                        mismatchStreaks[target.name] = nil
                        nextTargetIndex = nextTargetIndex % #targets + 1
                    end
                else
                    mismatchStreaks[target.name] = nil
                    nextTargetIndex = nextTargetIndex % #targets + 1
                end
            else
                -- PlayerPedId can legitimately be unavailable during spawn/model transitions.
                -- Do not accumulate misses across the whole session into a fake tamper finding.
                clearWeakExecutionAnomaly('native-cross-check-call', 'player-ped')
            end
            -- This is a scheduler lease, not a promise that every artifact exposes every raw/native
            -- result on every tick. Call failures already feed the weak-anomaly/tamper path above;
            -- coupling liveness to `checkCompleted` raced the 30s ready deadline after one benign
            -- native failure because this loop runs only every 15s.
            if executionContextOk then
                securityThreadPulses.nativeCrossCheck = securityThreadPulses.nativeCrossCheck + 1
            end
            if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end -- DEBUG-PROFILERSCOPE
            if completedPasses < nativeCrossCheckConfig.warmupPasses then
                completedPasses = completedPasses + 1
                Trusted.Citizen.Wait(nativeCrossCheckConfig.warmupIntervalMs)
            else
                Trusted.Citizen.Wait(nativeCrossCheckConfig.intervalMs)
            end
        end
    end)
else
    reportScriptError('native-cross-check-bootstrap', 'missing-prerequisite')
end

-- Devlog drain thread for the native-provenance-by-debug.getinfo check REMOVED 2026-07-25 along
-- with the check itself (see the removal note far above, near where nativeProvenanceMismatches used
-- to be declared) - there is nothing left to drain.

-- Do not publish secureSend. Exposing Transport.Send handed injected Lua a first-class encryption
-- oracle even after SendNUIMessage itself was capability-guarded. All legitimate callers in this
-- fused chunk use the private lexical function directly.
local transportBacking = {}
local transportMetatable = {
    __index = transportBacking,
    __newindex = function() end,
    __metatable = false,
}
trustedTransportMetatable = transportMetatable
trustedTransportMetatableFields = {
    __index = transportMetatable.__index,
    __newindex = transportMetatable.__newindex,
    __metatable = transportMetatable.__metatable,
}
local Transport = Trusted.setmetatable({}, transportMetatable)
trustedWailsTable.Transport = Transport
trustedTransport = Transport

local function installTransportConfig(configJson)
    if Trusted.type(configJson) ~= 'string' or #configJson > 8192 then return false end
    local ok, config = Trusted.pcall(Trusted.json.decode, configJson)
    if not ok or Trusted.type(config) ~= 'table' or config.protocolVersion ~= 2 then return false end
    if Trusted.type(config.sessionId) ~= 'string'
        or #config.sessionId ~= 32
        or Trusted.string.match(config.sessionId, '^[0-9a-fA-F]+$') == nil
    then
        return false
    end
    if Trusted.type(config.epoch) ~= 'number'
        or config.epoch < 1
        or config.epoch ~= Trusted.math.floor(config.epoch)
        or config.epoch > 9007199254740991
    then
        return false
    end
    if Trusted.type(config.secretBase64) ~= 'string'
        or #config.secretBase64 ~= 44
        or Trusted.string.find(config.secretBase64, '[^%w%+/%=]') ~= nil
        or Trusted.string.sub(config.secretBase64, -1) ~= '='
    then
        return false
    end
    for fieldName in Trusted.next, { c2sIvPrefixBase64 = true, s2cIvPrefixBase64 = true } do
        local encoded = config[fieldName]
        if Trusted.type(encoded) ~= 'string'
            or #encoded ~= 8
            or Trusted.string.find(encoded, '[^%w%+/%=]') ~= nil
            or Trusted.string.sub(encoded, -2) ~= '=='
        then
            return false
        end
    end
    for fieldName in Trusted.next, { c2sStartSequence = true, s2cStartSequence = true } do
        local sequence = config[fieldName]
        if Trusted.type(sequence) ~= 'string'
            or #sequence < 1
            or #sequence > 20
            or Trusted.string.match(sequence, '^%d+$') == nil
        then
            return false
        end
    end
    if Trusted.type(config.c2sLanes) ~= 'table' or Trusted.type(config.s2cLanes) ~= 'table' then return false end

    local expectedLengths = { 32, 48, 64 }
    local nextC2sLaneSet = {}
    local allLaneNames = {}
    for i = 1, 3 do
        local c2sName = config.c2sLanes[i]
        local s2cName = config.s2cLanes[i]
        if Trusted.type(c2sName) ~= 'string'
            or #c2sName ~= expectedLengths[i]
            or Trusted.string.match(c2sName, '^[0-9a-fA-F]+$') == nil
        then
            return false
        end
        if Trusted.type(s2cName) ~= 'string'
            or #s2cName ~= expectedLengths[i]
            or Trusted.string.match(s2cName, '^[0-9a-fA-F]+$') == nil
        then
            return false
        end
        if allLaneNames[c2sName] or allLaneNames[s2cName] or c2sName == s2cName then return false end
        allLaneNames[c2sName] = true
        allLaneNames[s2cName] = true
        nextC2sLaneSet[c2sName] = i
    end

    -- Register only after the entire config has passed validation. A transport rotation owns a
    -- completely new set of random S2C event names. Retaining the old handlers forever let delayed
    -- old-session frames enter the current browser queue and grew three closures per rotation. Remove
    -- the known handler registrations where the runtime supports it; every closure is additionally
    -- bound to the exact session identity so a failed/unsupported removal still becomes a silent
    -- stale-frame drop rather than a reconnect loop.
    local replacingTransportSession = transportSessionId ~= nil
        and (transportSessionId ~= config.sessionId or transportEpoch ~= config.epoch)
    if replacingTransportSession then
        for laneName, registration in Trusted.next, registeredControlLanes do
            if registration
                and registration.handler ~= nil
                and Trusted.type(privateInternalApis.RemoveEventHandler) == 'function'
            then
                -- Stop guarding this exact dynamic lane before asking Cfx to remove it; otherwise
                -- the watchdog would correctly interpret the legitimate rotation as tampering and
                -- resurrect the stale session callback. Retirement changes only the matching
                -- canonical record, never every handler sharing an event name.
                if Trusted.type(privateInternalApis.RetireProtectedEventHandler) ~= 'function'
                    or privateInternalApis.RetireProtectedEventHandler(registration.handler) ~= true
                then
                    reportTamper('wails-private-state-leak', 'event-retire:' .. laneName)
                end
                Trusted.pcall(privateInternalApis.RemoveEventHandler, registration.handler)
            end
            registeredControlLanes[laneName] = nil
        end
    end

    for i = 1, 3 do
        local s2cName = config.s2cLanes[i]
        if not registeredControlLanes[s2cName] then
            local laneIndex = i
            local laneName = s2cName
            local laneSessionId = config.sessionId
            local laneSessionEpoch = config.epoch
            internalRegisterNetEvent(laneName)
            local handlerRegistration = internalAddEventHandler(laneName, function(frameJson)
                -- RegisterNetEvent is callable from the same client context too. Only the reserved
                -- server net id is authoritative; reject and latch local TriggerEvent/Internal
                -- attempts before their attacker-controlled frame reaches the NUI decrypt queue.
                if not isAuthoritativeServerEvent('transport-control:' .. laneName) then
                    return
                end
                if transportSessionId ~= laneSessionId or transportEpoch ~= laneSessionEpoch then
                    return
                end
                if Trusted.type(frameJson) ~= 'string'
                    or #frameJson > Trusted.maxSecureTransportFrameBytes
                then
                    -- This frame originated on the authoritative server lane. Corruption,
                    -- truncation or a server-side oversize regression is not authenticated client
                    -- misconduct; force a fresh session instead of latching a permanent tamper ban.
                    Trusted.ReportClientProtocolFailure('control-frame-invalid')
                    return
                end
                internalSendNUIMessage({
                    type = 'secure_transport_control',
                    browserCapability = transportBrowserCapability,
                    data = { lane = laneIndex, frameJson = frameJson },
                })
            end)
            registeredControlLanes[s2cName] = {
                handler = handlerRegistration,
                sessionId = laneSessionId,
                epoch = laneSessionEpoch,
            }
        end
    end

    transportSessionId = config.sessionId
    transportEpoch = config.epoch
    trustedSessionState.transportSessionId = config.sessionId
    trustedSessionState.transportEpoch = config.epoch
    transportLastFailure = nil
    c2sLaneSet = nextC2sLaneSet
    pendingTransportConfigJson = configJson
    postPendingTransportInit()
    return true
end

-- SendNUIMessage is not a queued delivery mechanism during page startup. The browser therefore
-- calls this only after ui.js's secure-transport block (top of the file, see its own marker
-- comments) installed its message listener; only then do we post the cached bootstrap. A NUI
-- reload repeats the callback and receives the same live session.
local function issueTransportBrowserChallenge(candidate)
    if Trusted.type(sessionToken) ~= 'string'
        or Trusted.type(transportSessionId) ~= 'string'
        or Trusted.type(transportEpoch) ~= 'number'
    then
        return false
    end
    local now = readClientTimer()
    if Trusted.type(transportBrowserChallenge) == 'table' then
        local age = (now - transportBrowserChallenge.issuedAt) % 4294967296
        if age <= 2000 and transportBrowserCandidate ~= candidate then return false end
    end
    transportBrowserChallengeCounter = transportBrowserChallengeCounter + 1
    transportBrowserCandidate = candidate
    local challengeValue = Trusted.string.format(
        '%s:%d:%s:%s:%d',
        transportSessionId,
        transportEpoch,
        sessionToken,
        candidate,
        transportBrowserChallengeCounter
    )
    transportBrowserChallenge = {
        value = challengeValue,
        issuedAt = now,
        attempts = 0,
        sessionId = transportSessionId,
        epoch = transportEpoch,
    }
    internalSendNUIMessage({
        type = 'secure_transport_capability_challenge',
        browserCapability = candidate,
        data = { challenge = challengeValue },
    })
    return true
end

internalRegisterNUICallback('secure_transport_browser_ready', function(data, cb)
    if Trusted.type(data) ~= 'table'
        or Trusted.type(data.browserCapability) ~= 'string'
        or #data.browserCapability ~= 64
        or not Trusted.string.match(data.browserCapability, '^[0-9a-f]+$')
    then
        cb({ success = false, error = 'invalid_browser_capability' })
        return
    end
    if Trusted.type(sessionToken) ~= 'string' or Trusted.type(transportSessionId) ~= 'string' then
        cb({ success = false, error = 'transport_session_pending' })
        return
    end
    -- Do not trust a callback merely because it supplied a well-shaped capability: __cfx_nui
    -- callbacks are local events underneath and an injected chunk can invoke that route too. Prove
    -- the caller owns this resource's actual NUI document by sending a challenge that only
    -- SendNUIMessage delivers to that document; the page must echo it through the confirm callback.
    if not issueTransportBrowserChallenge(data.browserCapability) then
        cb({ success = false, error = 'browser_challenge_pending' })
        return
    end
    cb({ success = true, challengePosted = true })
end)

internalRegisterNUICallback('secure_transport_browser_confirm', function(data, cb)
    local challenge = transportBrowserChallenge
    local challengeAge = Trusted.type(challenge) == 'table'
        and (readClientTimer() - challenge.issuedAt) % 4294967296 or 4294967295
    if Trusted.type(data) ~= 'table' or Trusted.type(challenge) ~= 'table'
        or data.browserCapability ~= transportBrowserCandidate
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
                transportBrowserCandidate = nil
                transportBrowserChallenge = nil
            end
        end
        cb({ success = false, error = 'invalid_browser_challenge' })
        return
    end
    local previousBrowserCapability = transportBrowserCapability
    transportBrowserCapability = transportBrowserCandidate
    transportBrowserReady = true
    transportBrowserCandidate = nil
    transportBrowserChallenge = nil
    if previousBrowserCapability ~= transportBrowserCapability
        and sessionToken ~= nil
    then
        -- Bind the first proven NUI capability to the server, too. Without that initial nil->value
        -- request the server cannot distinguish the next real CEF reload from first boot and may
        -- hand the fresh document an old AES key/sequence domain. A later capability change asks
        -- the server for one atomic AES+heartbeat rotation.
        if previousBrowserCapability == nil then
            heartbeatBrowserCapability = transportBrowserCapability
        else
            -- Keep old-token heartbeats bound to the old browser generation until the rotated
            -- wails:init commits. This closes the event-order race where the heartbeat could reach
            -- the server before requestInit and look like a generation change under the old key.
            pendingBrowserRotationCapability = transportBrowserCapability
        end
        internalTriggerServerEvent(
            'wails:requestInit',
            clientBootGeneration,
            transportBrowserCapability
        )
        cb({ success = true, initPosted = false, rotationRequested = true })
        return
    end
    local posted = postPendingTransportInit()
    cb({ success = true, initPosted = posted })
end)

internalRegisterNUICallback('secure_transport_packet', function(data, cb)
    if Trusted.type(data) ~= 'table'
        or transportBrowserReady ~= true
        or Trusted.type(transportBrowserCapability) ~= 'string'
        or data.browserCapability ~= transportBrowserCapability
        or data.sessionId ~= transportSessionId
        or Trusted.type(data.eventName) ~= 'string'
        or not c2sLaneSet[data.eventName]
        or Trusted.type(data.frameJson) ~= 'string'
        or #data.frameJson > Trusted.maxSecureTransportFrameBytes
        or (data.delivery ~= 'reliable' and data.delivery ~= 'latent')
    then
        cb({ success = false, error = 'invalid_secure_packet' })
        return
    end
    transportLastFailure = nil
    local sentOk
    if data.delivery == 'latent' then
        -- Cfx's latent carrier is explicitly designed for multi-KiB payloads and internally meters
        -- bytes instead of filling the normal reliable-event queue. The encrypted frame and dynamic
        -- session event name are unchanged; only the Cfx delivery primitive differs.
        sentOk = Trusted.pcall(
            privateInternalApis.TriggerLatentServerEvent,
            data.eventName,
            512 * 1024,
            data.frameJson
        )
    else
        sentOk = Trusted.pcall(internalTriggerServerEvent, data.eventName, data.frameJson)
    end
    if not sentOk then
        cb({ success = false, error = 'network_send_failed' })
        return
    end
    cb({ success = true })
end)

internalRegisterNUICallback('secure_transport_ready', function(data, cb)
    if Trusted.type(data) == 'table'
        and transportBrowserReady == true
        and Trusted.type(transportBrowserCapability) == 'string'
        and data.browserCapability == transportBrowserCapability
        and data.sessionId == transportSessionId
        and data.epoch == transportEpoch
    then
        transportLastFailure = nil
        secureSend('transport_ready', { clientTimer = readClientTimer() }, 'critical')
        cb({ success = true })
        return
    end
    cb({ success = false, error = 'session_mismatch' })
end)

internalRegisterNUICallback('identifier_fingerprint', function(data, cb)
    if Trusted.type(data) ~= 'table'
        or transportBrowserReady ~= true
        or Trusted.type(transportBrowserCapability) ~= 'string'
        or data.browserCapability ~= transportBrowserCapability
        or Trusted.type(data.fingerprint) ~= 'string'
        or not Trusted.string.match(data.fingerprint, '^fid:[0-9a-f][0-9a-f]+$')
        or #data.fingerprint ~= 68
        or Trusted.type(data.storageId) ~= 'string'
        or not Trusted.string.match(data.storageId, '^sid:[0-9a-f][0-9a-f]+$')
        or #data.storageId ~= 68
        or Trusted.type(data.kvpSeed) ~= 'string'
        or not Trusted.string.match(data.kvpSeed, '^sid2:[0-9a-f][0-9a-f]+$')
        or #data.kvpSeed ~= 69
    then
        cb({ success = false, error = 'invalid_identifiers' })
        return
    end

    local kvpKey = '__WAILS_RESOURCE_DEVICE_ID'
    local kvpIdentifier = privateInternalApis.GetResourceKvpString(kvpKey)
    if Trusted.type(kvpIdentifier) ~= 'string'
        or not Trusted.string.match(kvpIdentifier, '^sid2:[0-9a-f][0-9a-f]+$')
        or #kvpIdentifier ~= 69
    then
        kvpIdentifier = data.kvpSeed
        privateInternalApis.SetResourceKvp(kvpKey, kvpIdentifier)
    end

    supplementaryIdentifiers = {
        { type = 'HWID', value = data.fingerprint },
        { type = 'OTHER', value = data.storageId },
        { type = 'OTHER', value = kvpIdentifier },
    }
    cb({ success = true })
end)

internalRegisterNUICallback('secure_transport_status', function(data, cb)
    if Trusted.type(data) == 'table'
        and transportBrowserReady == true
        and Trusted.type(transportBrowserCapability) == 'string'
        and data.browserCapability == transportBrowserCapability
        and data.sessionId == transportSessionId
        and data.epoch == transportEpoch
        and Trusted.type(data.code) == 'string'
    then
        transportLastFailure = Trusted.string.sub(data.code, 1, 64)
        if data.code == 'init_failed'
            or data.code == 'control_failed'
            or data.code == 'control_queue_overflow'
            or data.code == 'send_failed'
            or data.code == 'send_queue_overflow'
        then
            Trusted.ReportClientProtocolFailure(
                transportLastFailure,
                Trusted.type(data.detail) == 'string' and Trusted.string.sub(data.detail, 1, 160) or '',
                data.code == 'init_failed'
            )
        end
    end
    cb({ success = true })
end)

local secureControlHandlers = {}
local setNativeWatchEnabled
local nativeWatchRevision = 0
local nativeWatchExpectedEnabled = false
-- Public mirror of the gate above, read by the gameplay cycle fence, which sits far above this
-- declaration and therefore cannot see the local. Keep the two assigned together; the fence uses
-- it only to decide whether to keep timing clocks at all, never for any enforcement decision.
Trusted.profilingActive = false

-- The staff-controlled native watch is the existing diagnostic mode. Keep profiling dormant for
-- ordinary players and send at most one bounded summary per window through the authenticated
-- live-state dev-log lane; it never affects detection, transport, or enforcement state.
do
    local profileState = {
        windowStartedAt = 0,
        samples = {},
        windowMs = 60000,
        timerWrapMs = 4294967296,
        lanes = {
            'heartbeat', 'heartbeat-config', 'heartbeat-mac', 'heartbeat-send',
            'live-state', 'native-watch',
            -- Gameplay workers were entirely unmeasured: a periodic client stall could be
            -- attributed to any of twelve loops and to the shared cycle machinery, with nothing to
            -- separate them. `gameplay-cycle` is the wait/commit fence overhead every worker pays
            -- whether its detection is switched on or off; the per-worker lanes are the bodies.
            'gameplay-cycle',
            'gameplay:nativeInvariant', 'gameplay:vanity', 'gameplay:legacyLocalGuard',
            'gameplay:executorSampler', 'gameplay:legacyMain',
            'gameplay:aimBot', 'gameplay:luaMenu', 'gameplay:noClipV1V15',
            'gameplay:noClipLegacy', 'gameplay:antiPlayerCrasher', 'gameplay:resourceLiveness',
        },
    }

    local function reset(startedAt)
        profileState.windowStartedAt = startedAt
        profileState.samples = {}
        for _, lane in Trusted.ipairs(profileState.lanes) do
            profileState.samples[lane] = { count = 0, totalMs = 0, maxMs = 0 }
        end
    end

    local function elapsed(startedAt, endedAt)
        if endedAt >= startedAt then return endedAt - startedAt end
        return profileState.timerWrapMs - startedAt + endedAt
    end

    Trusted.clientProfiler = {
        -- The gameplay cycle sits above nativeWatchExpectedEnabled's declaration and cannot read
        -- it directly. Expose the same gate so those clocks cost nothing while profiling is off.
        active = function() return nativeWatchExpectedEnabled end,
        reset = function()
            reset(0)
        end,
        record = function(lane, startedAt)
            if not nativeWatchExpectedEnabled or startedAt <= 0 then return end
            local endedAt = readClientTimer()
            if endedAt <= 0 then return end
            if profileState.windowStartedAt == 0 then reset(endedAt) end

            local sample = profileState.samples[lane]
            if not sample then return end
            local elapsedMs = elapsed(startedAt, endedAt)
            if elapsedMs < 0 or elapsedMs > profileState.windowMs then return end

            sample.count = sample.count + 1
            sample.totalMs = sample.totalMs + elapsedMs
            if elapsedMs > sample.maxMs then sample.maxMs = elapsedMs end

            if elapsed(profileState.windowStartedAt, endedAt) < profileState.windowMs then return end

            local parts = {}
            for _, profileLane in Trusted.ipairs(profileState.lanes) do
                local laneSample = profileState.samples[profileLane]
                local averageMs = laneSample.count > 0
                    and Trusted.math.floor((laneSample.totalMs * 100 / laneSample.count) + 0.5) / 100
                    or 0
                parts[#parts + 1] = profileLane
                    .. '=' .. Trusted.tostring(laneSample.count)
                    .. '/' .. Trusted.tostring(averageMs)
                    .. '/' .. Trusted.tostring(laneSample.maxMs)
            end
            queueLiveStateDevLog('dev', 'client-profile samples/avgMs/maxMs ' .. Trusted.table.concat(parts, ' '))
            reset(endedAt)
        end,
    }
end

internalRegisterNUICallback('secure_transport_control', function(data, cb)
    if Trusted.type(data) ~= 'table'
        or transportBrowserReady ~= true
        or Trusted.type(transportBrowserCapability) ~= 'string'
        or data.browserCapability ~= transportBrowserCapability
        or data.sessionId ~= transportSessionId
        or Trusted.type(data.payload) ~= 'table'
    then
        cb({ success = false, error = 'session_mismatch' })
        return
    end

    local handler = secureControlHandlers[data.messageType]
    if Trusted.type(handler) ~= 'function' then
        cb({ success = false, error = 'unknown_control_message' })
        return
    end

    local callOk, accepted, controlError = Trusted.pcall(handler, data.payload, data.lane)
    if not callOk or accepted ~= true then
        cb({ success = false, error = controlError or 'control_handler_failed' })
        return
    end
    cb({ success = true })
end)

-- ----------------------------------------------------------------------------
-- Client liveness heartbeat (user-authored originally, redesigned 2026-07-24 — kept as its own
-- distinct mechanism, separate from the encrypted AES-GCM detection/evidence/webrtc carriers
-- above). History:
--   1. Key was a hardcoded string baked into the client - replaced with a real per-session key
--      generated server-side by Node's CSPRNG.
--   2. Plaintext was tostring(a function reference) - meaningless, the server never actually
--      checked it. Replaced with a strictly-increasing counter the server tracks per player, so a
--      captured packet can't be replayed later.
--   3. The original's own internal self-checks (comparing key/nonce/counter against hardcoded
--      values, plus a `richtig1..richtig8`/SetTimeout self-heal loop comparing this function and
--      its inner helpers against backup references) were never ported: in that project's presumed
--      multi-file layout a bare global could plausibly be reassigned by something else running in
--      the same environment. Here every one of these is a genuine Lua `local` inside this single
--      fused chunk - not reachable or reassignable from any other code at all, hook or not - and
--      the always-running watchdog thread just above already restores/reports tampering with the
--      bare globals (string/table/math/TriggerServerEvent/etc.) this function's helpers read from,
--      within NATIVE_SLOT_GUARD_INTERVAL_MS (2s). A second, narrower self-check here would just be
--      dead code checking a condition that can't occur in this architecture.
--   4. Redesigned 2026-07-24 (perf + correctness follow-up to the ChaCha20-Poly1305 version this
--      replaced): the counter has no confidentiality requirement, only authenticity, so encrypting
--      it with a hand-rolled ARX cipher was solving a problem this heartbeat never had - and was
--      the sole source of every bug this mechanism ever had (see git history / project memory).
--      Now authenticate-only: Poly1305 tags the plaintext counter directly, keyed by a genuinely
--      random one-time key the server pre-generates and hands out ahead of use (real CSPRNG
--      output, never derived from anything, so there is no key-schedule/cipher to get subtly
--      wrong). Both sides index into their local copy of the key batch by
--      (counter - batch start), not by consumption order, so one ordinary lost heartbeat packet
--      can never desync the two sides - see server.lua's mirrored comment. No nonce is needed
--      anymore either: uniqueness comes from each key being used exactly once, not from a per-
--      message nonce.
-- ----------------------------------------------------------------------------

-- Lowered from 5000ms (2026-07-24, same day as the Poly1305 redesign above): a tick is now a
-- single cheap Poly1305 call instead of two ChaCha20 block computations, so there is no longer a
-- performance reason to keep this slow - a stopped/hooked client is now detected roughly 2.5x
-- faster. See server.lua's CLIENT_HEARTBEAT_MISS_THRESHOLD_MS/CLIENT_HEARTBEAT_CHECK_INTERVAL_MS
-- and ingress.js's HEARTBEAT_KEY_*_BATCH_SIZE, which are all scaled together with this value.
local HEARTBEAT_SEND_INTERVAL_MS = 2000
-- The server pushes a refill directly over an authoritative server->client net event once the
-- authenticated heartbeat reaches the low-water mark. Heartbeat keys never travel through the NUI
-- AES/WebCrypto channel: that page is intentionally treated as a presentation/transport layer,
-- not as a place where one-time heartbeat secrets may be exposed.
local HEARTBEAT_KEY_REFILL_EVENT = 'wails:heartbeat:key-refill'
local HEARTBEAT_READY_EVENT = 'wails:heartbeat:ready'
local AUTHORITATIVE_CLIENT_EVENTS = {
    detectionReportAck = 'wails:detection-report:ack',
    detectionConfigUpdate = 'wails:detection-config:update',
    gameplayProofUpdate = 'wails:gameplay-proof:update',
    nativeWatchUpdate = 'wails:native-watch:update',
    actionGrantUpdate = 'wails:action-grant:update',
    spoofedBulletCheck = 'wails:spoofed-bullet:check',
    installedWeaponUpdate = 'wails:installed-weapon:update',
    resourceCatalogUpdate = 'wails:resource-catalog:update',
}
local REQUIRED_HEARTBEAT_SUCCESSES = 3
local heartbeatKeyBatch = {} -- [i] = raw 32-byte one-time key; index (counter - heartbeatBatchStartCounter)
local heartbeatBatchStartCounter = 0
local heartbeatSessionFingerprint = nil -- first key ever seen this session; nil until wails:init's first real batch
local heartbeatCounter = 0
local heartbeatThreadStarted = false

-- One wails:init and one key refill each decode a batch of 320 hex-encoded 32-byte keys, which is
-- 10240 bytes, and the per-byte shape below cost two library calls plus a table append for each of
-- them - roughly 150k virtualized operations inside a single frame, twice per session and then
-- every ~10 minutes. That is a hitch, not a cost.
--
-- string.gsub accepts a table as the replacement, so a 1024-entry pair map (all four case
-- combinations of every byte, built once) turns the whole 64-character key into ONE C call with no
-- Lua loop at all. Measured 4.7x in fengari (scripts/test-heartbeat-crypto.mjs); under Luraph the
-- gap is larger, because what disappears is precisely the virtualized loop while gsub stays native.
--
-- The validation is equivalent, not merely similar. gsub's matches are non-overlapping and
-- left-to-right, so getting exactly #hex/2 matches of two characters each from a string of length
-- #hex requires them to tile it without gaps - which is exactly the aligned pairs the old loop
-- stepped through. Any non-hex character anywhere makes the count fall short and returns nil, and a
-- half-decodable batch is still rejected whole.
--
-- LPH_NO_VIRTUALIZE on the same criterion as poly1305 below: no secret and no detection semantics
-- live in this code. It is hex decoding; the secret is the key material it carries, which a process
-- with full control can read either way.
local hexToBytes = (function()
    local hexPairToByte = {}
    local hexDigits = '0123456789abcdef0123456789ABCDEF'
    for high = 1, 32 do
        for low = 1, 32 do
            hexPairToByte[
                Trusted.string.sub(hexDigits, high, high) .. Trusted.string.sub(hexDigits, low, low)
            ] = Trusted.string.char(((high - 1) % 16) * 16 + ((low - 1) % 16))
        end
    end
    return LPH_NO_VIRTUALIZE(function(hex)
        if Trusted.type(hex) ~= 'string' or #hex == 0 or #hex % 2 ~= 0 then return nil end
        local decoded, replaced = Trusted.string.gsub(hex, '%x%x', hexPairToByte)
        if replaced ~= #hex / 2 or #decoded ~= replaced then return nil end
        return decoded
    end)
end)()

-- The encoding direction of the hexToBytes rewrite above, and the same reasoning: a Lua loop over
-- a string is the shape that virtualizes worst, so it becomes one gsub through a 256-entry table
-- and no Lua loop at all. `.` matches every byte including NUL, which a raw Poly1305 tag routinely
-- contains, and the replacement count is checked so a partial pass can never return a short string.
local bytesToHex = (function()
    local byteToHexPair = {}
    for byteValue = 0, 255 do
        byteToHexPair[Trusted.string.char(byteValue)] =
            Trusted.string.format('%02x', byteValue)
    end
    return LPH_JIT_MAX(function(value)
        if Trusted.type(value) ~= 'string' then return nil end
        local encoded, replaced = Trusted.string.gsub(value, '.', byteToHexPair)
        if replaced ~= #value or #encoded ~= replaced * 2 then return nil end
        return encoded
    end)
end)()

-- Decodes and validates a JSON array of hex-encoded 32-byte keys (from wails:init or the
-- authoritative server heartbeat-refill event) - nil (not a partial array) on any malformed entry, matching
-- server.lua's decodeHeartbeatKeyBatchJson: a batch that's half-decodable is not safely usable.
local function decodeHeartbeatKeyBatch(keys)
    if Trusted.type(keys) ~= 'table' or #keys == 0 then return nil end
    local decoded = {}
    for i = 1, #keys do
        local raw = hexToBytes(keys[i])
        if not raw or #raw ~= 32 then return nil end
        decoded[i] = raw
    end
    return decoded
end

-- ----------------------------------------------------------------------------
-- Poly1305 authentication tag (RFC 8439 §2.5), the ONLY crypto primitive this heartbeat uses since
-- the 2026-07-24 redesign (see header comment above - a ChaCha20 keystream previously sat on top
-- of this to encrypt the counter, removed entirely since the counter has no confidentiality
-- requirement). Uses 13-bit limbs (10 limbs = 130 bits) rather than the usual 26-bit/5-limb
-- reference layout: the standard layout's intermediate multiply-accumulate sums need ~56 bits of
-- precision, which plain Lua numbers cannot represent exactly (53-bit mantissa) - 13-bit limbs keep
-- every intermediate comfortably under 40 bits. Verified byte-for-byte against Node's native
-- chacha20-poly1305 (real OpenSSL, not a self-consistency check) and against the RFC 8439 §2.5.2
-- published test vector - see scripts/test-heartbeat-crypto.mjs.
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
-- 2^130 - 5 in 13-bit limbs (all-ones limbs except the lowest, which is 5 less).
local POLY_P_LIMBS = {
    POLY_LIMB_SIZE - 5, POLY_LIMB_SIZE - 1, POLY_LIMB_SIZE - 1, POLY_LIMB_SIZE - 1, POLY_LIMB_SIZE - 1,
    POLY_LIMB_SIZE - 1, POLY_LIMB_SIZE - 1, POLY_LIMB_SIZE - 1, POLY_LIMB_SIZE - 1, POLY_LIMB_SIZE - 1,
}

-- Packs up to 17 bytes (LE), optionally with one extra "1" bit appended right after the data (the
-- per-block padding RFC 8439 §2.5.1 requires), into POLY_NUM_LIMBS limbs, LSB-first. Never holds
-- more than ~20 bits in the rolling buffer at once.
-- The Poly1305 block below is LPH_NO_VIRTUALIZE for the same measured reason as
-- detectionConfigFingerprint. Once the fingerprint came out of the VM, the MAC became the
-- heartbeat's remaining cost: 2.236ms of a 3.056ms heartbeat, emulating 130-bit arithmetic in Lua
-- limbs where every partial product was a VM dispatch.
--
-- Same criterion, and it holds here too: this is RFC 8439, a published standard. All of its
-- security is in the one-time key, which arrives from the server per counter and lives in a table,
-- not in this code. Un-virtualizing reveals an algorithm anyone can read in the RFC and no key.
-- What stays virtualized is everything that decides something: the heartbeat's tamper witnesses,
-- the enforcement paths and the detection bodies.
-- Writes into a caller-owned limbs table and reads the block straight out of `data` between
-- `first` and `last`. Two allocations per 16-byte block are gone with it: the closure this used to
-- declare and call once per byte, and the substring poly1305Mac used to cut for every block.
-- Mirrors the server's polyBytesToLimbs exactly; the two must keep producing identical tags.
--
-- The arithmetic is byte-identical to the closure form - the pad bit is the same `push(1, 1)`
-- written out, and the same trailing partial limb is flushed afterwards.
local polyBytesToLimbs = LPH_NO_VIRTUALIZE(function(limbs, data, first, last, addPadBit)
    local floor, byte = Trusted.math.floor, Trusted.string.byte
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

-- Inverse of polyBytesToLimbs, fixed at 16 output bytes - only used after the accumulator has
-- already been reduced to fit in 128 bits.
local polyLimbsToBytes16 = LPH_NO_VIRTUALIZE(function(limbs)
    local bytes = {}
    local bitBuffer, bitCount, byteIndex = 0, 0, 1
    for i = 1, POLY_NUM_LIMBS do
        bitBuffer = bitBuffer + limbs[i] * (2 ^ bitCount)
        bitCount = bitCount + POLY_LIMB_BITS
        while bitCount >= 8 and byteIndex <= 16 do
        bytes[byteIndex] = Trusted.string.char(bitBuffer % 256)
        bitBuffer = Trusted.math.floor(bitBuffer / 256)
            bitCount = bitCount - 8
            byteIndex = byteIndex + 1
        end
    end
    while byteIndex <= 16 do
        bytes[byteIndex] = Trusted.string.char(0)
        byteIndex = byteIndex + 1
    end
    return Trusted.table.concat(bytes)
end)

-- RFC 8439 §2.5.1 clamp, applied directly to the raw r bytes before limb-splitting.
-- Same clamp, two C calls instead of thirty-four: one multi-return string.byte in, one
-- sixteen-argument string.char out. The masked positions and their masks are unchanged.
local polyClampR = LPH_NO_VIRTUALIZE(function(rBytes)
    local b1, b2, b3, b4, b5, b6, b7, b8, b9, b10, b11, b12, b13, b14, b15, b16 =
        Trusted.string.byte(rBytes, 1, 16)
    b4 = b4 % 16
    b8 = b8 % 16
    b12 = b12 % 16
    b16 = b16 % 16
    b5 = b5 - (b5 % 4)
    b9 = b9 - (b9 % 4)
    b13 = b13 - (b13 % 4)
    return Trusted.string.char(
        b1, b2, b3, b4, b5, b6, b7, b8, b9, b10, b11, b12, b13, b14, b15, b16
    )
end)

-- h = (h + block) * r mod (2^130 - 5), all in 13-bit limbs. Every intermediate product/sum here
-- stays comfortably under 2^40 - see the header comment above for why that matters in plain Lua.
-- `d` and `out` are supplied by the caller and reused for every block of one MAC rather than
-- allocated per block, and r arrives already unpacked into ten arguments so the multiply-accumulate
-- loop stops indexing it a hundred times per block. Per-call scratch, not shared upvalues: it
-- measured the same and leaves no cross-call state in a crypto primitive.
--
-- The reduction, the carry chain and the final fold are untouched.
local polyBlock = LPH_NO_VIRTUALIZE(function(h, blockLimbs, d, out,
                                             r1, r2, r3, r4, r5, r6, r7, r8, r9, r10)
    local floor = Trusted.math.floor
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
    -- 2^130 ≡ 5 (mod p): fold every limb at or beyond position POLY_NUM_LIMBS back down, scaled by 5.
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
    local floor, byte, char = Trusted.math.floor, Trusted.string.byte, Trusted.string.char
    -- Scratch owned by this call and reused across every block below. Per-call rather than shared
    -- upvalues on purpose: it measured the same either way, and a crypto primitive that keeps no
    -- state between calls cannot be made to leak one call's intermediates into the next.
    local rLimbs, blockLimbs = {}, {}
    local scratchD, scratchOut = {}, {}
    polyBytesToLimbs(rLimbs, polyClampR(Trusted.string.sub(otk, 1, 16)), 1, 16, false)
    local r1, r2, r3, r4, r5 = rLimbs[1], rLimbs[2], rLimbs[3], rLimbs[4], rLimbs[5]
    local r6, r7, r8, r9, r10 = rLimbs[6], rLimbs[7], rLimbs[8], rLimbs[9], rLimbs[10]
    local s = Trusted.string.sub(otk, 17, 32)

    local h = {}
    for i = 1, POLY_NUM_LIMBS do h[i] = 0 end

    -- Blocks are addressed by offset instead of being cut out of msg, so a 450-byte heartbeat no
    -- longer allocates twenty-nine substrings on its way through the accumulator.
    local pos, n = 1, #msg
    while pos <= n do
        local last = pos + Trusted.math.min(16, n - pos + 1) - 1
        polyBytesToLimbs(blockLimbs, msg, pos, last, true)
        polyBlock(h, blockLimbs, scratchD, scratchOut,
            r1, r2, r3, r4, r5, r6, r7, r8, r9, r10)
        pos = last + 1
    end

    if polyLimbsGE(h, POLY_P_LIMBS) then h = polyLimbsSub(h, POLY_P_LIMBS) end
    h[POLY_NUM_LIMBS] = h[POLY_NUM_LIMBS] % 2048 -- keep only the low 11 bits of the top limb -> h mod 2^128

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

-- zumserver: the trusted captured TriggerServerEvent reference, not the bare global - same
-- reasoning as flushTamperReport above, a same-environment wrapper/no-op on the bare global must
-- not be able to silently eat heartbeat traffic.
local zumserver = trustedTriggerServerEvent

local function ensureHeartbeatThreadStarted()
    if heartbeatThreadStarted then return end
    heartbeatThreadStarted = true
    threadRuntime.create(function()
        while true do
            -- Trusted.threadPrint('heartbeat') -- DEBUG-THREADPRINT
            if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin('heartbeat') end -- DEBUG-PROFILERSCOPE
            local profileStartedAt = nativeWatchExpectedEnabled and readClientTimer() or 0
            local heartbeatContextOk = clearCurrentDebugHook('heartbeat')
                and verifySecurityCoroutineContext('heartbeat')
            local nextCounter = heartbeatCounter + 1
            local keyIndex = nextCounter - heartbeatBatchStartCounter
            local key = heartbeatKeyBatch[keyIndex]
            if key then
                heartbeatCounter = nextCounter
                if heartbeatContextOk then
                    securityThreadPulses.heartbeat = securityThreadPulses.heartbeat + 1
                end
                -- Second, independent channel for the same latched tamper signal flushTamperReport
                -- already sends every NATIVE_SLOT_GUARD_INTERVAL_MS over the static
                -- wails:nativeTampered event: if that specific static event were ever the one thing
                -- a same-environment hook managed to intercept, this Poly1305-authenticated
                -- heartbeat - different key(s), different event, different carrier entirely -
                -- still gets the same tamper signal through. It sends both the count and the first
                -- exact finding: count preserves escalation context; the reason makes a heartbeat-
                -- first ban diagnosable even when the static aggregate event loses the race.
                local tamperCount = #latchedTamperFindings
                local configProfileStartedAt = nativeWatchExpectedEnabled and readClientTimer() or 0
                if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin('heartbeat:config') end -- DEBUG-PROFILERSCOPE
                local configFingerprint = detectionConfigFingerprint(
                    detectionConfig,
                    trustedSessionState.legacyDetectionPolicy
                )
                local pulseReaderA = Trusted.rawget(privateInternalApis, 'GameplayThreadPulseReader')
                local pulseReaderB = Trusted.rawget(
                    trustedDebugReferenceBaseline,
                    'gameplayThreadPulseReader'
                )
                local pulseReaderC = Trusted.rawget(nativeSnapshot, '__wailsGameplayThreadPulseReader')
                local pulseReader = nil
                if pulseReaderA == pulseReaderB or pulseReaderA == pulseReaderC then
                    pulseReader = pulseReaderA
                elseif pulseReaderB == pulseReaderC then
                    pulseReader = pulseReaderB
                end
                local gameplayThreadPulse = 0
                if Trusted.type(pulseReader) ~= 'function' then
                    reportTamper('wails-private-state-leak', 'gameplay-pulse-reader-majority')
                else
                    if pulseReaderA ~= pulseReader or pulseReaderB ~= pulseReader
                        or pulseReaderC ~= pulseReader
                    then
                        Trusted.rawset(privateInternalApis, 'GameplayThreadPulseReader', pulseReader)
                        Trusted.rawset(
                            trustedDebugReferenceBaseline,
                            'gameplayThreadPulseReader',
                            pulseReader
                        )
                        Trusted.rawset(nativeSnapshot, '__wailsGameplayThreadPulseReader', pulseReader)
                        reportTamper('wails-private-state-leak', 'gameplay-pulse-reader-mirror')
                    end
                    local pulseOk, pulseValue, pulseIntact = Trusted.pcall(pulseReader)
                    if not pulseOk or Trusted.type(pulseValue) ~= 'number'
                        or pulseValue ~= Trusted.math.floor(pulseValue) or pulseValue < 0
                    then
                        reportTamper('wails-private-state-leak', 'gameplay-pulse-reader-value')
                    else
                        gameplayThreadPulse = pulseValue
                        if pulseIntact ~= true then
                            reportTamper('wails-private-state-leak', 'gameplay-pulse-mirror')
                        end
                    end
                end
                if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end -- DEBUG-PROFILERSCOPE (heartbeat:config)
                Trusted.clientProfiler.record('heartbeat-config', configProfileStartedAt)
                local plaintext = 'v9|' .. Trusted.table.concat({
                    sessionToken,
                    transportSessionId,
                    Trusted.tostring(transportEpoch),
                    clientBootGeneration,
                    heartbeatBrowserCapability or '-',
                    Trusted.tostring(heartbeatCounter),
                    Trusted.tostring(tamperCount),
                    heartbeatTamperReason(),
                    heartbeatDetectionReportWitness(),
                    Trusted.tostring(liveStateCounter),
                    clientFullyInitialized and '1' or '0',
                    Trusted.tostring(detectionConfigRevision),
                    configFingerprint,
                    Trusted.tostring(gameplayProofRevision),
                    gameplayProofEnabled and '1' or '0',
                    Trusted.tostring(nativeWatchRevision),
                    nativeWatchExpectedEnabled and '1' or '0',
                    Trusted.tostring(securityThreadPulses.nativeWatch),
                    Trusted.tostring(securityThreadPulses.heartbeat),
                    Trusted.tostring(securityThreadPulses.chunkEnvironment),
                    Trusted.tostring(securityThreadPulses.globalWatchdog),
                    Trusted.tostring(securityThreadPulses.nativeExecWatchdog),
                    Trusted.tostring(securityThreadPulses.nativeCrossCheck),
                    Trusted.tostring(gameplayThreadPulse),
                    Trusted.tostring(securityThreadPulses.gameplayDecision),
                    -- Dev mode is server-owned state the client only mirrors. Carrying it inside
                    -- the MAC'd payload makes the local copy provable: the server knows what it
                    -- sent, so a client claiming anything else has had the local overwritten.
                    clientDevMode and '1' or '0',
                }, '|')
                -- Keep the Cfx/msgpack boundary text-only. A raw Poly1305 tag routinely contains
                -- NUL bytes; strict lowercase hex removes the malformed-buffer class without
                -- changing the authenticated value.
                local macProfileStartedAt = nativeWatchExpectedEnabled and readClientTimer() or 0
                if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin('heartbeat:mac') end -- DEBUG-PROFILERSCOPE
                local tag = bytesToHex(poly1305Mac(plaintext, key))
                if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end -- DEBUG-PROFILERSCOPE (heartbeat:mac)
                Trusted.clientProfiler.record('heartbeat-mac', macProfileStartedAt)
                local sendProfileStartedAt = nativeWatchExpectedEnabled and readClientTimer() or 0
                if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin('heartbeat:send') end -- DEBUG-PROFILERSCOPE
                Trusted.pcall(zumserver, 'machmaldieseseinedingoderso', plaintext, tag)
                if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end -- DEBUG-PROFILERSCOPE (heartbeat:send)
                Trusted.clientProfiler.record('heartbeat-send', sendProfileStartedAt)

                -- Used one-time keys can never authenticate a future counter or a replay. Compact
                -- in bounded chunks so multi-day sessions do not retain tens of thousands of dead
                -- 32-byte strings; startCounter preserves the global counter-to-key mapping.
                if keyIndex >= 256 then
                    local remainingKeys = {}
                    for i = keyIndex + 1, #heartbeatKeyBatch do
                        remainingKeys[#remainingKeys + 1] = heartbeatKeyBatch[i]
                    end
                    heartbeatKeyBatch = remainingKeys
                    heartbeatBatchStartCounter = heartbeatCounter
                end
            end
            -- If key is nil (batch exhausted and a refill hasn't landed yet), this tick is simply
            -- skipped - heartbeatCounter is NOT advanced, so the next successful send just needs to
            -- be greater than the last one the server accepted, same as it always has. A gap here
            -- reads as a slightly longer heartbeat interval, not a replay/desync - see
            -- HEARTBEAT_FIRST_MISS_GRACE_MS/the miss-check thread in server.lua for what happens if
            -- this genuinely never recovers.
            Trusted.clientProfiler.record('heartbeat', profileStartedAt)
            Trusted.lastHeartbeatCompletedAt = readClientTimer()
            if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end -- DEBUG-PROFILERSCOPE
            Trusted.Citizen.Wait(HEARTBEAT_SEND_INTERVAL_MS)
        end
    end)
end

-- Register the fixed heartbeat coroutine before the end-of-chunk CreateThread seal. It remains
-- dormant while no authenticated key batch exists, and ensureHeartbeatThreadStarted() therefore
-- becomes an idempotent readiness signal instead of a post-boot thread-creation capability.
ensureHeartbeatThreadStarted()

-- Key refills deliberately bypass the NUI/AES control route. That page receives plaintext control
-- payloads after WebCrypto decryption, so placing one-time heartbeat keys there would let a local
-- NUI/executor path harvest fresh keys and forge an arbitrary higher counter. The reserved source
-- check below accepts only the actual server net-event sender (65535).
internalRegisterNetEvent(HEARTBEAT_KEY_REFILL_EVENT)
internalAddEventHandler(HEARTBEAT_KEY_REFILL_EVENT, function(token, firstCounter, refillJson)
    if not isAuthoritativeServerEvent('heartbeat-key-refill') then return end
    if token ~= sessionToken then return end
    if Trusted.type(firstCounter) ~= 'number'
        or firstCounter ~= Trusted.math.floor(firstCounter)
        or firstCounter < 1
    then
        Trusted.ReportClientProtocolFailure('invalid-heartbeat-refill-offset')
        return
    end
    local expectedFirstCounter = heartbeatBatchStartCounter + #heartbeatKeyBatch + 1
    if firstCounter < expectedFirstCounter then return end -- idempotent delayed duplicate
    if firstCounter ~= expectedFirstCounter then
        Trusted.ReportClientProtocolFailure('gapped-heartbeat-refill')
        return
    end
    local decodeOk, hexKeys = Trusted.pcall(Trusted.json.decode, refillJson)
    local decodedKeys = (decodeOk and Trusted.type(hexKeys) == 'table') and decodeHeartbeatKeyBatch(hexKeys) or nil
    if not decodedKeys then
        Trusted.ReportClientProtocolFailure('invalid-heartbeat-refill')
        return
    end
    for i = 1, #decodedKeys do
        heartbeatKeyBatch[#heartbeatKeyBatch + 1] = decodedKeys[i]
    end
end)

-- Gameplay detections remain disabled until the server has accepted three authenticated
-- heartbeats for this session. The reserved source check prevents a same-context TriggerEvent
-- from faking the ready state; Anti-Tamper infrastructure itself never uses IsEnabled.
internalRegisterNetEvent(HEARTBEAT_READY_EVENT)
internalAddEventHandler(HEARTBEAT_READY_EVENT, function(token, successCount)
    if not isAuthoritativeServerEvent('heartbeat-ready') then return end
    if token ~= sessionToken then return end
    if Trusted.type(successCount) ~= 'number'
        or successCount < REQUIRED_HEARTBEAT_SUCCESSES
        or successCount ~= Trusted.math.floor(successCount)
    then
        Trusted.ReportClientProtocolFailure('invalid-heartbeat-ready')
        return
    end
    clientFullyInitialized = true
    trustedClientFullyInitialized = true
    local preReadyPending, preReadyReason, preReadyIntact = takePreReadyMandatoryReport()
    if preReadyIntact ~= true then
        reportTamper('wails-private-state-leak', 'pre-ready-mandatory-report')
    elseif preReadyPending and Trusted.type(trustedBanPlayer) == 'function' then
        trustedBanPlayer('AntiTriggerClientEvent', preReadyReason)
    end
end)

internalRegisterNetEvent(AUTHORITATIVE_CLIENT_EVENTS.detectionReportAck)
internalAddEventHandler(AUTHORITATIVE_CLIENT_EVENTS.detectionReportAck, function(token, reportId)
    if not isAuthoritativeServerEvent('detection-report-ack') or token ~= sessionToken then return end
    -- Delayed duplicate ACKs are harmless. Only the exact still-pending report may release the
    -- one-shot; an arbitrary report id must never unlock it.
    if clearPendingDetectionReport(token, reportId) then
        local reportPending = #pendingDetectionReports > 0
        detectionReportAlreadySent = reportPending
        trustedDetectionReportAlreadySent = reportPending
    end
end)

internalRegisterNetEvent(AUTHORITATIVE_CLIENT_EVENTS.detectionConfigUpdate)
internalAddEventHandler(AUTHORITATIVE_CLIENT_EVENTS.detectionConfigUpdate, function(
    token,
    revision,
    configuration,
    legacyPolicy,
    devMode
)
    if not isAuthoritativeServerEvent('detection-config-update') or token ~= sessionToken then return end
    if not isValidPolicyRevision(revision) then
        Trusted.ReportClientProtocolFailure('invalid-detection-config-revision')
        return
    end
    if revision < detectionConfigRevision then return end -- delayed duplicate from an older snapshot
    local cleanConfig = sanitizeDetectionConfig(configuration)
    local cleanLegacyPolicy = Trusted.sanitizeLegacyDetectionPolicy(legacyPolicy)
    if not cleanConfig or not cleanLegacyPolicy
        or not Trusted.legacyDetectionPolicyCompatible(cleanConfig, cleanLegacyPolicy)
    then
        Trusted.ReportClientProtocolFailure('invalid-detection-config')
        return
    end
    if revision == detectionConfigRevision and (
        not detectionConfigsEqual(cleanConfig, detectionConfig)
        or detectionConfigFingerprint(cleanConfig, cleanLegacyPolicy)
            ~= detectionConfigFingerprint(detectionConfig, trustedSessionState.legacyDetectionPolicy)
    ) then
        Trusted.ReportClientProtocolFailure('detection-config-revision-collision')
        return
    end
    -- Keep initialization/heartbeat readiness unchanged: this is a live toggle update for the
    -- current authenticated session, not a new session. Replace the private source of truth and
    -- every integrity baseline/view together inside this non-yielding handler.
    detectionConfig = cleanConfig
    trustedSessionState.legacyDetectionPolicy = cleanLegacyPolicy
    Trusted.applyNpcPopulationPolicy(cleanLegacyPolicy.DisableNPCPopulation == true)
    updateDetectionConfigBaseline(detectionConfig)
    detectionConfigRevision = revision
    trustedDetectionConfigRevision = revision
    -- Mirrors the server-owned diagnostics switch in the same revision that changed it, so a live
    -- Panel toggle cannot leave this local disagreeing with the value the heartbeat witness is
    -- checked against. Strictly a boolean, like the wails:init envelope: anything else leaves the
    -- previous value in place rather than silently turning diagnostics off.
    if Trusted.type(devMode) == 'boolean' then clientDevMode = devMode end
    -- DevMode turns the profiler scopes on without a rebuild. PROFILER_SCOPES_BUILD still wins,
    -- so a measuring build stays on even for a license that has DevMode off.
    Trusted.PROFILER_SCOPES = Trusted.PROFILER_SCOPES_BUILD or clientDevMode == true
    if Trusted.PROFILER_SCOPES then Trusted.PROFILER_SCOPES_ANY = true end
    trustedWailsTable.DetectionConfig = makeReadonlyConfigView(detectionConfig)
    trustedDetectionConfigView = trustedWailsTable.DetectionConfig
end)

Trusted.allowedActionGrants = {
    movement = true,
    appearance = true,
    protection = true,
    vehicle = true,
    entity = true,
    resource = true,
    weapon = true,
    camera = true,
    stamina = true,
    ui = true,
    voice = true,
}
Trusted.installedActionNativeCategories = {
    SetEntityCoords = 'movement', SetEntityCoordsNoOffset = 'movement',
    SetPedCoordsKeepVehicle = 'movement', SetPedIntoVehicle = 'movement',
    TaskWarpPedIntoVehicle = 'movement', StartPlayerTeleport = 'movement',
    SetPlayerModel = 'appearance', SetVehicleNumberPlateText = 'appearance',
    SetDefaultVehicleNumberPlateTextPattern = 'appearance',
    SetEntityVisible = 'appearance', SetEntityAlpha = 'appearance', ResetEntityAlpha = 'appearance',
    SetPedCanRagdoll = 'appearance', SetPedCanRagdollFromPlayerImpact = 'appearance',
    SetEntityHealth = 'protection',
    ResurrectPed = 'protection', ReviveInjuredPed = 'protection',
    NetworkResurrectLocalPlayer = 'protection', SetEntityProofs = 'protection',
    SetEntityCanBeDamaged = 'protection', SetEntityInvincible = 'protection',
    SetPlayerInvincible = 'protection', SetVehicleFixed = 'vehicle',
    SetVehicleDeformationFixed = 'vehicle', SetVehicleEngineHealth = 'vehicle',
    SetVehicleBodyHealth = 'vehicle', SetVehiclePetrolTankHealth = 'vehicle',
    ModifyVehicleTopSpeed = 'vehicle', SetVehicleEnginePowerMultiplier = 'vehicle',
    SetVehicleCheatPowerIncrease = 'vehicle', SetVehicleEngineTorqueMultiplier = 'vehicle',
    SetVehicleGravityAmount = 'vehicle', SetVehicleHandlingFloat = 'vehicle',
    AddAmmoToPed = 'weapon', AddAmmoToPedByType = 'weapon', RefillAmmoInstantly = 'weapon',
    SetAmmoInClip = 'weapon', SetPedAmmo = 'weapon', SetPedAmmoByType = 'weapon',
    GiveWeaponToPed = 'weapon', RemoveAllPedWeapons = 'weapon', RemoveWeaponFromPed = 'weapon',
    AddPedAmmo = 'weapon', PedSkipNextReloading = 'weapon', CreateWeaponObject = 'weapon',
    SetWeaponDamageModifier = 'weapon', SetWeaponDamageModifierThisFrame = 'weapon',
    N_0x4757f00bc6323cfe = 'weapon',
    CreateObject = 'entity', CreateObjectNoOffset = 'entity', CreateVehicle = 'entity',
    CreateVehicleServerSetter = 'entity',
    CreatePed = 'entity', CreatePedInsideVehicle = 'entity', ClonePed = 'entity',
    ClonePedEx = 'entity', NetworkRegisterEntityAsNetworked = 'entity',
    AddExplosion = 'entity', AddOwnedExplosion = 'entity',
    StartNetworkedParticleFxLoopedOnEntity = 'entity',
    StartNetworkedParticleFxLoopedOnEntityBone = 'entity',
    StartNetworkedParticleFxNonLoopedAtCoord = 'entity',
    StartNetworkedParticleFxNonLoopedOnEntity = 'entity',
    StartNetworkedParticleFxNonLoopedOnEntityBone = 'entity',
    StartNetworkedParticleFxNonLoopedOnPedBone = 'entity',
    CreateCam = 'camera', CreateCamera = 'camera', CreateCamWithParams = 'camera',
    CreateCameraWithParams = 'camera', DestroyCam = 'camera', DestroyAllCams = 'camera',
    RenderScriptCams = 'camera', NetworkSetInSpectatorMode = 'camera',
    NetworkSetInSpectatorModeExtended = 'camera', SetNightvision = 'camera', SetSeethrough = 'camera',
    RestorePlayerStamina = 'stamina', ResetPlayerStamina = 'stamina',
    DisplayOnscreenKeyboard = 'ui', DisplayOnscreenKeyboardWithLongerInitialString = 'ui',
    UpdateOnscreenKeyboard = 'ui', SetMouseCursorActiveThisFrame = 'ui',
    ShowCursorThisFrame = 'ui', DisableAllControlActions = 'ui', DisableControlAction = 'ui',
    RequestStreamedTextureDict = 'ui', DrawSprite = 'ui', CreateRuntimeTxd = 'ui',
    RequestScaleformMovie = 'ui', RequestScaleformMovie_2 = 'ui', SetNuiFocus = 'ui',
    MumbleSetTalkerProximity = 'voice', NetworkSetTalkerProximity = 'voice',
    MumbleSetAudioOutputDistance = 'voice',
}
Trusted.installedIntentNativeKinds = {
    CreateObject = 3, CreateObjectNoOffset = 3, CreateVehicle = 2, CreateVehicleServerSetter = 2,
    CreatePed = 1, CreatePedInsideVehicle = 1, ClonePed = 1, ClonePedEx = 1,
    StartNetworkedParticleFxLoopedOnEntity = 'particle',
    StartNetworkedParticleFxLoopedOnEntityBone = 'particle',
    StartNetworkedParticleFxNonLoopedAtCoord = 'particle',
    StartNetworkedParticleFxNonLoopedOnEntity = 'particle',
    StartNetworkedParticleFxNonLoopedOnEntityBone = 'particle',
    StartNetworkedParticleFxNonLoopedOnPedBone = 'particle',
    AddExplosion = 'explosion', AddOwnedExplosion = 'explosion',
}
Trusted.HasActionGrant = function(action, expectedNativeName, expectedDetail)
    if Trusted.type(action) ~= 'string' or Trusted.allowedActionGrants[action] ~= true then return false end
    local grant = trustedSessionState.actionGrants[action]
    if Trusted.type(grant) ~= 'table' or Trusted.type(grant.expiresAt) ~= 'number'
        or Trusted.type(grant.remainingUses) ~= 'number' or grant.remainingUses < 1
    then
        return false
    end
    local now = privatePinnedNative('GetGameTimer')()
    local remaining = (grant.expiresAt - now) % 4294967296
    if remaining == 0 or remaining >= 2147483648 then
        trustedSessionState.actionGrants[action] = nil
        return false
    end
    if Trusted.type(grant.resource) == 'string' and grant.resource ~= '' then
        local stateOk, resourceState = Trusted.pcall(protectedDynamicFunctions.GetResourceState, grant.resource)
        if not stateOk or resourceState ~= 'started' and resourceState ~= 'starting' then
            trustedSessionState.actionGrants[action] = nil
            return false
        end
    end
    if expectedNativeName ~= nil and grant.nativeName ~= expectedNativeName then return false end
    if expectedDetail ~= nil then
        local normalize = Trusted.NormalizeInstalledIntentValue
        if Trusted.type(normalize) ~= 'function' then return false end
        local expected = normalize(expectedDetail)
        local granted = normalize(grant.detail)
        if expected == nil or granted == nil or expected ~= granted then return false end
    end
    grant.remainingUses = grant.remainingUses - 1
    if grant.remainingUses <= 0 then trustedSessionState.actionGrants[action] = nil end
    return true
end

Trusted.HasInstalledActionObservation = function(action)
    -- A client resource can call ObserveInstalledAction directly, so its declaration is telemetry,
    -- never enforcement authority. Only the server-issued action-grant event may suppress a check.
    return false
end

Trusted.ConsumeInstalledEntityObservation = function(model)
    -- Exact model claims from the client have the same trust problem as blanket action claims.
    -- Server resources can create authoritative entity intents through the server-side export.
    return false
end

Trusted.HasAnyActionGrace = function(action)
    return Trusted.HasActionGrant(action)
end

Trusted.NormalizeInstalledIntentValue = function(value)
    if Trusted.type(value) == 'string' then
        if #value < 1 or #value > 96 or value:find('[%z\r\n]') then return nil end
        local hashOk, hash = Trusted.pcall(privatePinnedNative('GetHashKey'), value)
        if not hashOk then return nil end
        value = hash
    end
    if Trusted.type(value) ~= 'number' or value ~= value
        or value ~= Trusted.math.floor(value) or value < -2147483648 or value > 4294967295
    then
        return nil
    end
    return value % 4294967296
end

Trusted.UpdateInstalledWeaponAuthorization = function(nativeName, detail, resource)
    if Trusted.type(resource) ~= 'string' or resource == '' then return false end
    if nativeName == 'RemoveAllPedWeapons' then
        for weaponHash, owners in Trusted.pairs(trustedSessionState.installedAllowedWeapons) do
            if Trusted.type(owners) == 'table' then owners[resource] = nil end
            if Trusted.type(owners) ~= 'table' or Trusted.next(owners) == nil then
                trustedSessionState.installedAllowedWeapons[weaponHash] = nil
            end
        end
        return true
    end
    if nativeName ~= 'GiveWeaponToPed' and nativeName ~= 'RemoveWeaponFromPed' then return false end
    local weaponHash = Trusted.NormalizeInstalledIntentValue(detail)
    if weaponHash == nil then return false end
    local owners = trustedSessionState.installedAllowedWeapons[weaponHash]
    if nativeName == 'GiveWeaponToPed' then
        if Trusted.type(owners) ~= 'table' then
            owners = {}
            trustedSessionState.installedAllowedWeapons[weaponHash] = owners
        end
        owners[resource] = true
    elseif Trusted.type(owners) == 'table' then
        owners[resource] = nil
        if Trusted.next(owners) == nil then trustedSessionState.installedAllowedWeapons[weaponHash] = nil end
    end
    return true
end

Trusted.IsInstalledWeaponAllowed = function(weaponHash)
    weaponHash = Trusted.NormalizeInstalledIntentValue(weaponHash)
    if weaponHash == nil then return false end
    local owners = trustedSessionState.installedAllowedWeapons[weaponHash]
    if Trusted.type(owners) ~= 'table' then return false end
    for resource in Trusted.pairs(owners) do
        local stateOk, resourceState = Trusted.pcall(protectedDynamicFunctions.GetResourceState, resource)
        if not stateOk or resourceState ~= 'started' and resourceState ~= 'starting' then
            owners[resource] = nil
        else
            return true
        end
    end
    trustedSessionState.installedAllowedWeapons[weaponHash] = nil
    return false
end

Trusted.UpdateInstalledTextureAuthorization = function(nativeName, detail, resource)
    if Trusted.type(resource) ~= 'string' or resource == ''
        or nativeName ~= 'RequestStreamedTextureDict' and nativeName ~= 'DrawSprite'
            and nativeName ~= 'CreateRuntimeTxd'
    then
        return false
    end
    if Trusted.type(detail) ~= 'string' or #detail < 1 or #detail > 96
        or Trusted.string.find(detail, '[%z\r\n]') ~= nil
    then
        return false
    end
    local texture = Trusted.string.lower(detail)
    local owners = trustedSessionState.installedAllowedTextures[texture]
    if Trusted.type(owners) ~= 'table' then
        owners = {}
        trustedSessionState.installedAllowedTextures[texture] = owners
    end
    owners[resource] = true
    return true
end

Trusted.IsInstalledTextureAllowed = function(texture)
    if Trusted.type(texture) ~= 'string' or texture == '' then return false end
    local normalized = Trusted.string.lower(texture)
    local owners = trustedSessionState.installedAllowedTextures[normalized]
    if Trusted.type(owners) ~= 'table' then return false end
    for resource in Trusted.pairs(owners) do
        local stateOk, resourceState = Trusted.pcall(protectedDynamicFunctions.GetResourceState, resource)
        local markerOk, marker = Trusted.pcall(
            protectedDynamicFunctions.GetResourceMetadata,
            resource,
            'wails_shared_integration',
            0
        )
        if not stateOk or resourceState ~= 'started' and resourceState ~= 'starting'
            or not markerOk or marker ~= '6'
        then
            owners[resource] = nil
        else
            return true
        end
    end
    trustedSessionState.installedAllowedTextures[normalized] = nil
    return false
end

internalRegisterNetEvent(AUTHORITATIVE_CLIENT_EVENTS.installedWeaponUpdate)
internalAddEventHandler(AUTHORITATIVE_CLIENT_EVENTS.installedWeaponUpdate, function(
    token,
    nativeName,
    detail,
    originResource
)
    if not isAuthoritativeServerEvent('installed-weapon-update') or token ~= sessionToken then return end
    Trusted.UpdateInstalledWeaponAuthorization(nativeName, detail, originResource)
end)

internalRegisterNetEvent(AUTHORITATIVE_CLIENT_EVENTS.resourceCatalogUpdate)
internalAddEventHandler(AUTHORITATIVE_CLIENT_EVENTS.resourceCatalogUpdate, function(token, resources)
    if not isAuthoritativeServerEvent('resource-catalog-update') or token ~= sessionToken
        or Trusted.type(resources) ~= 'table' or #resources > 2048
    then
        return
    end
    local expected = {}
    for index = 1, #resources do
        local name = resources[index]
        if Trusted.type(name) ~= 'string' or #name < 1 or #name > 128
            or name:find('[^%w_.%-]')
        then
            Trusted.ReportClientProtocolFailure('invalid-resource-catalog')
            return
        end
        expected[name] = true
    end
    trustedSessionState.expectedResources = expected
    trustedSessionState.resourceHeartbeats = {}
    trustedSessionState.resourceCatalogReady = true
    trustedSessionState.resourceCatalogGraceUntil = (privatePinnedNative('GetGameTimer')() + 30000) % 4294967296
end)

Trusted.registerInstalledActionExport = nativeSnapshot.exports
if Trusted.registerInstalledActionExport then
    Trusted.InstalledPersistentObservationNatives = {
        SetEntityVisible = true, SetEntityAlpha = true, ResetEntityAlpha = true,
        SetEntityInvincible = true, SetPlayerInvincible = true,
        SetEntityCanBeDamaged = true, SetEntityProofs = true,
        SetPedCanRagdoll = true, SetPedCanRagdollFromPlayerImpact = true,
        NetworkSetInSpectatorMode = true, NetworkSetInSpectatorModeExtended = true,
        RenderScriptCams = true, SetNightvision = true, SetSeethrough = true,
        ModifyVehicleTopSpeed = true, SetVehicleEnginePowerMultiplier = true,
        SetVehicleCheatPowerIncrease = true, SetVehicleEngineTorqueMultiplier = true,
        SetVehicleGravityAmount = true, SetVehicleHandlingFloat = true,
        SetWeaponDamageModifier = true, N_0x4757f00bc6323cfe = true,
        MumbleSetTalkerProximity = true, NetworkSetTalkerProximity = true,
        MumbleSetAudioOutputDistance = true,
    }

    Trusted.MatchesConfiguredEventPattern = function(eventName, pattern)
        if Trusted.type(eventName) ~= 'string' or Trusted.type(pattern) ~= 'string'
            or #eventName < 1 or #eventName > 160 or #pattern < 1 or #pattern > 128
        then
            return false
        end
        local star = Trusted.string.find(pattern, '*', 1, true)
        if not star then return eventName == pattern end
        if Trusted.string.find(pattern, '*', star + 1, true) then return false end
        local prefix = Trusted.string.sub(pattern, 1, star - 1)
        local suffix = Trusted.string.sub(pattern, star + 1)
        return Trusted.string.sub(eventName, 1, #prefix) == prefix
            and (#suffix == 0 or Trusted.string.sub(eventName, -#suffix) == suffix)
    end

    Trusted.pcall(Trusted.registerInstalledActionExport, 'IsInstalledEventIgnored', function(eventName)
        local invokingResource = protectedDynamicFunctions.GetInvokingResource()
        if Trusted.type(invokingResource) ~= 'string' or invokingResource == '' or invokingResource == 'Wails'
            or Trusted.type(eventName) ~= 'string' or #eventName < 1 or #eventName > 160
            or Trusted.string.find(eventName, '[%z\r\n]') ~= nil
        then
            return false
        end
        local markerOk, marker = Trusted.pcall(
            protectedDynamicFunctions.GetResourceMetadata,
            invokingResource,
            'wails_shared_integration',
            0
        )
        if not markerOk or marker ~= '6' then return false end
        local stateOk, resourceState = Trusted.pcall(protectedDynamicFunctions.GetResourceState, invokingResource)
        if not stateOk or resourceState ~= 'started' and resourceState ~= 'starting' then return false end
        for _, pattern in Trusted.ipairs(trustedSessionState.legacyDetectionPolicy.IgnoredEvents or {}) do
            if Trusted.MatchesConfiguredEventPattern(eventName, pattern) then return true end
        end
        return false
    end)

    Trusted.pcall(Trusted.registerInstalledActionExport, 'RegisterInstalledEventBridge', function(runtimeKind)
        local invokingResource = protectedDynamicFunctions.GetInvokingResource()
        if Trusted.type(invokingResource) ~= 'string' or invokingResource == '' or invokingResource == 'Wails'
            or runtimeKind ~= 'lua' and runtimeKind ~= 'js'
        then
            return false
        end
        local markerOk, marker = Trusted.pcall(
            protectedDynamicFunctions.GetResourceMetadata,
            invokingResource,
            'wails_shared_integration',
            0
        )
        if not markerOk or marker ~= '6' then return false end
        local stateOk, resourceState = Trusted.pcall(protectedDynamicFunctions.GetResourceState, invokingResource)
        if not stateOk or resourceState ~= 'started' and resourceState ~= 'starting' then return false end

        local bridgeKey = invokingResource .. '\0' .. runtimeKind
        if trustedSessionState.installedEventBridges[bridgeKey] ~= nil then
            -- The managed shared script is prepended to the manifest and gets the opaque callable
            -- exactly once. A later executor/export call cannot retrieve the existing capability.
            return false
        end

        local bridge = function(eventName, sourceFile, sourceLine, rpcName)
            if Trusted.type(eventName) ~= 'string' or #eventName < 1 or #eventName > 160
                or Trusted.string.find(eventName, '[%z\r\n]') ~= nil
                or Trusted.type(sourceFile) ~= 'string' or #sourceFile < 1 or #sourceFile > 512
                or Trusted.string.find(sourceFile, '[%z\r\n]') ~= nil
                or Trusted.string.find(sourceFile, '../', 1, true) ~= nil
                or Trusted.type(sourceLine) ~= 'number' or sourceLine ~= Trusted.math.floor(sourceLine)
                or sourceLine < 1 or sourceLine > 10000000
                or Trusted.type(rpcName) ~= 'string' or #rpcName > 160
                or Trusted.string.find(rpcName, '[%z\r\n]') ~= nil
            then
                return false
            end
            local liveOk, liveState = Trusted.pcall(protectedDynamicFunctions.GetResourceState, invokingResource)
            if not liveOk or liveState ~= 'started' and liveState ~= 'starting' then return false end
            if Trusted.type(sessionToken) ~= 'string'
                or Trusted.type(transportSessionId) ~= 'string'
                or Trusted.type(transportEpoch) ~= 'number'
            then
                -- The resource-side installer uses this explicit result to queue its own startup
                -- callbacks. Its event authorization is independent from HEARTBEAT_READY: this
                -- bridge is already bound to the authenticated token and transport identity,
                -- while clientFullyInitialized remains the separate gameplay-detection gate.
                return 'pending'
            end

            local now = privatePinnedNative('GetGameTimer')()
            local bucket = trustedSessionState.installedEventBridgeBuckets[bridgeKey]
            if not bucket or (now - bucket.startedAt) % 4294967296 > 10000 then
                bucket = { startedAt = now, count = 0 }
                trustedSessionState.installedEventBridgeBuckets[bridgeKey] = bucket
            end
            bucket.count = bucket.count + 1
            if bucket.count > 512 then return false end

            local sequence = (trustedSessionState.installedEventBridgeSequences[bridgeKey] or 0) + 1
            if sequence > 9007199254740991 then return false end
            trustedSessionState.installedEventBridgeSequences[bridgeKey] = sequence

            internalTriggerServerEvent(
                'wails:installedServerEventIntent',
                invokingResource,
                runtimeKind,
                eventName,
                sourceFile,
                sourceLine,
                rpcName,
                sequence,
                sessionToken,
                transportSessionId,
                transportEpoch
            )
            return true
        end
        trustedSessionState.installedEventBridges[bridgeKey] = bridge
        return bridge
    end)

    Trusted.pcall(Trusted.registerInstalledActionExport, 'ObserveInstalledAction', function(nativeName, detail)
        local invokingResource = protectedDynamicFunctions.GetInvokingResource()
        local action = Trusted.type(nativeName) == 'string'
            and Trusted.installedActionNativeCategories[nativeName] or nil
        if Trusted.type(invokingResource) ~= 'string' or invokingResource == '' or invokingResource == 'Wails'
            or Trusted.type(nativeName) ~= 'string'
            or Trusted.type(action) ~= 'string' or Trusted.allowedActionGrants[action] ~= true
        then
            return false
        end
        local markerOk, marker = Trusted.pcall(
            protectedDynamicFunctions.GetResourceMetadata,
            invokingResource,
            'wails_shared_integration',
            0
        )
        if not markerOk or marker ~= '6' then return false end
        local stateOk, resourceState = Trusted.pcall(protectedDynamicFunctions.GetResourceState, invokingResource)
        if not stateOk or resourceState ~= 'started' and resourceState ~= 'starting' then return false end

        local now = privatePinnedNative('GetGameTimer')()
        local bucket = trustedSessionState.installedActionBuckets[invokingResource]
        if not bucket or (now - bucket.startedAt) % 4294967296 > 10000 then
            bucket = { startedAt = now, count = 0 }
            trustedSessionState.installedActionBuckets[invokingResource] = bucket
        end
        bucket.count = bucket.count + 1
        if bucket.count > 80 then return false end
        -- Forward the observation for bounded diagnostics only. Do not mutate any local ignore,
        -- weapon, texture or entity-authorization state from a client-callable export.
        local intentKind = Trusted.installedIntentNativeKinds[nativeName]
        if intentKind ~= nil then
            local normalizedDetail = Trusted.NormalizeInstalledIntentValue(detail)
            if normalizedDetail == nil then return false end
            if sessionToken and transportSessionId and transportEpoch then
                internalTriggerServerEvent(
                    'wails:installedActionObservation',
                    invokingResource,
                    nativeName,
                    normalizedDetail,
                    sessionToken,
                    transportSessionId,
                    transportEpoch
                )
            end
        elseif action ~= 'entity' then
            local observationKey = action .. '\0' .. nativeName
            local lastSentAt = trustedSessionState.installedNetworkObservationTimes[observationKey]
            local mustSynchronizeState = Trusted.InstalledPersistentObservationNatives[nativeName] == true
            if mustSynchronizeState or not lastSentAt
                or (now - lastSentAt) % 4294967296 >= 500
            then
                trustedSessionState.installedNetworkObservationTimes[observationKey] = now
                if sessionToken and transportSessionId and transportEpoch then
                        internalTriggerServerEvent(
                        'wails:installedActionObservation',
                        invokingResource,
                        nativeName,
                        detail,
                        sessionToken,
                        transportSessionId,
                        transportEpoch
                    )
                end
            end
        end
        return true
    end)
end

-- `GetResourceState('Wails') == 'started'` can become visible to dependent client resources while
-- this fused chunk is still inside FiveM's queued initialization batch. Publish readiness only
-- after all installer-facing exports above are callable. A target loaded later probes this local
-- event; a target already waiting receives the broadcast below. Neither event is networked.
-- Never route this through the protected high-level TriggerEvent wrapper: passing that wrapper
-- straight to pcall produces a source-less direct caller, while its later global Internal lookup
-- points at Wails' intentionally sealed public slot. The private capability is fixed to the one
-- readiness event and was built from the provenance-checked raw bridge above.
do
    local signalInstalledRuntimeReady = Trusted.SignalInstalledRuntimeReady
    internalAddEventHandler('__cfx_internal:wails:installed-runtime-probe', function()
        local invokingResource = protectedDynamicFunctions.GetInvokingResource()
        if Trusted.type(invokingResource) ~= 'string' or invokingResource == ''
            or invokingResource == 'Wails'
        then
            return
        end
        local markerOk, marker = Trusted.pcall(
            protectedDynamicFunctions.GetResourceMetadata,
            invokingResource,
            'wails_shared_integration',
            0
        )
        local stateOk, resourceState = Trusted.pcall(
            protectedDynamicFunctions.GetResourceState,
            invokingResource
        )
        if not markerOk or marker ~= '6' or not stateOk
            or resourceState ~= 'started' and resourceState ~= 'starting'
        then
            return
        end
        Trusted.pcall(signalInstalledRuntimeReady)
    end)
    -- Schedule before the final thread-creation seal. This gives the fixed emitter Wails' private
    -- error/ownership boundary and reaches targets which probed before this handler existed.
    threadRuntime.create(signalInstalledRuntimeReady)
end

internalAddEventHandler('onClientResourceStop', function(stoppedResource)
    if Trusted.type(stoppedResource) ~= 'string' or stoppedResource == '' then return end
    for _, runtimeKind in Trusted.ipairs({ 'lua', 'js' }) do
        local bridgeKey = stoppedResource .. '\0' .. runtimeKind
        trustedSessionState.installedEventBridges[bridgeKey] = nil
        trustedSessionState.installedEventBridgeBuckets[bridgeKey] = nil
        trustedSessionState.installedEventBridgeSequences[bridgeKey] = nil
    end
    for weaponHash, owners in Trusted.pairs(trustedSessionState.installedAllowedWeapons) do
        if Trusted.type(owners) == 'table' then owners[stoppedResource] = nil end
        if Trusted.type(owners) ~= 'table' or Trusted.next(owners) == nil then
            trustedSessionState.installedAllowedWeapons[weaponHash] = nil
        end
    end
    for texture, owners in Trusted.pairs(trustedSessionState.installedAllowedTextures) do
        if Trusted.type(owners) == 'table' then owners[stoppedResource] = nil end
        if Trusted.type(owners) ~= 'table' or Trusted.next(owners) == nil then
            trustedSessionState.installedAllowedTextures[texture] = nil
        end
    end
end)

internalRegisterNetEvent(AUTHORITATIVE_CLIENT_EVENTS.actionGrantUpdate)
internalAddEventHandler(AUTHORITATIVE_CLIENT_EVENTS.actionGrantUpdate, function(
    token,
    revision,
    action,
    durationMs,
    remainingUses,
    nativeName,
    detail,
    originResource
)
    if not isAuthoritativeServerEvent('action-grant-update') or token ~= sessionToken then return end
    if Trusted.type(revision) ~= 'number' or revision ~= Trusted.math.floor(revision)
        or revision <= trustedSessionState.actionGrantRevision or revision > 1000000000000
        or Trusted.type(action) ~= 'string' or Trusted.allowedActionGrants[action] ~= true
        or Trusted.type(durationMs) ~= 'number' or durationMs ~= Trusted.math.floor(durationMs)
        or durationMs < 0 or durationMs > 5000
        or Trusted.type(remainingUses) ~= 'number' or remainingUses ~= Trusted.math.floor(remainingUses)
        or remainingUses < 0 or remainingUses > 8
        or nativeName ~= nil and (Trusted.type(nativeName) ~= 'string' or #nativeName > 96)
        or originResource ~= nil and (Trusted.type(originResource) ~= 'string' or #originResource > 128)
    then
        Trusted.ReportClientProtocolFailure('invalid-action-grant')
        return
    end
    trustedSessionState.actionGrantRevision = revision
    if durationMs == 0 then
        trustedSessionState.actionGrants[action] = nil
    else
        trustedSessionState.actionGrants[action] = {
            expiresAt = (privatePinnedNative('GetGameTimer')() + durationMs) % 4294967296,
            remainingUses = remainingUses,
            nativeName = nativeName,
            detail = detail,
            resource = originResource,
        }
    end
end)

-- Routed through Wails.Native (see invoker block above) rather than bare globals — a same-
-- environment tamper attempt that wraps/no-ops the bare TriggerServerEvent would otherwise
-- neuter our own reporting pipeline even with the snapshot in place.
internalRegisterNetEvent('wails:init')
internalAddEventHandler('wails:init', function(
    token,
    config,
    transportConfigJson,
    heartbeatKeyBatchJson,
    gameplayProof,
    configRevision,
    proofRevision,
    nativeWatchRevisionEnvelope,
    nativeWatchEnabledEnvelope,
    legacyPolicyEnvelope,
    devModeEnvelope
)
    -- Cfx net events are also locally triggerable. For a server -> client event the runtime sets
    -- source to the reserved net id 65535; anything else is a same-context injection attempt.
    if not isAuthoritativeServerEvent('wails:init') then
        return
    end
    local cleanConfig = sanitizeDetectionConfig(config)
    local cleanLegacyPolicy = Trusted.sanitizeLegacyDetectionPolicy(legacyPolicyEnvelope)
    if Trusted.type(token) ~= 'string'
        or #token ~= 32
        or Trusted.string.match(token, '^[A-Za-z0-9]+$') == nil
        or not cleanConfig
        or not cleanLegacyPolicy
        or not Trusted.legacyDetectionPolicyCompatible(cleanConfig, cleanLegacyPolicy)
        or Trusted.type(gameplayProof) ~= 'boolean'
        or not isValidPolicyRevision(configRevision)
        or not isValidPolicyRevision(proofRevision)
        or Trusted.type(nativeWatchRevisionEnvelope) ~= 'number'
        or nativeWatchRevisionEnvelope ~= Trusted.math.floor(nativeWatchRevisionEnvelope)
        or nativeWatchRevisionEnvelope < 0
        or nativeWatchRevisionEnvelope > 1000000000000
        or Trusted.type(nativeWatchEnabledEnvelope) ~= 'boolean'
    then
        Trusted.ReportClientProtocolFailure('invalid-init-envelope')
        return
    end
    local tokenChanged = sessionToken ~= token
    if sessionToken == token
        and (configRevision < detectionConfigRevision or proofRevision < gameplayProofRevision)
    then
        return -- delayed duplicate init from an older policy snapshot
    end
    if sessionToken == token
        and configRevision == detectionConfigRevision
        and (
            not detectionConfigsEqual(cleanConfig, detectionConfig)
            or detectionConfigFingerprint(cleanConfig, cleanLegacyPolicy)
                ~= detectionConfigFingerprint(detectionConfig, trustedSessionState.legacyDetectionPolicy)
        )
    then
        Trusted.ReportClientProtocolFailure('init-config-revision-collision')
        return
    end
    if sessionToken == token
        and proofRevision == gameplayProofRevision
        and gameplayProof ~= gameplayProofEnabled
    then
        Trusted.ReportClientProtocolFailure('init-gameplay-proof-revision-collision')
        return
    end
    -- Validate the independent native-watch revision before installTransportConfig registers
    -- lanes or mutates transport state. Previously an equal-revision collision was discovered
    -- only after token/config/transport had already committed, leaving a malformed init half-live.
    if not tokenChanged
        and nativeWatchRevisionEnvelope == nativeWatchRevision
        and nativeWatchEnabledEnvelope ~= nativeWatchExpectedEnabled
    then
        Trusted.ReportClientProtocolFailure('native-watch-init-revision-collision')
        return
    end

    local decodeOk, hexKeys = Trusted.pcall(Trusted.json.decode, heartbeatKeyBatchJson)
    local decodedKeys = (decodeOk and Trusted.type(hexKeys) == 'table') and decodeHeartbeatKeyBatch(hexKeys) or nil
    if not decodedKeys then
        Trusted.ReportClientProtocolFailure('invalid-heartbeat-key-batch')
        return
    end
    if sessionToken == token
        and heartbeatSessionFingerprint ~= nil
        and heartbeatSessionFingerprint ~= decodedKeys[1]
    then
        -- A cryptographic batch is session state. Replacing it under the same token would carry a
        -- stale Ready/pulse baseline into a new key domain; reconnect into an atomic fresh session.
        Trusted.ReportClientProtocolFailure('heartbeat-batch-without-session-rotation')
        return
    end
    if not installTransportConfig(transportConfigJson) then
        Trusted.ReportClientProtocolFailure('invalid-transport-config')
        return
    end

    -- Commit the new session only after every component validated. A malformed init must never
    -- become the new trusted token/config baseline and then fail later in transport/key parsing.
    if tokenChanged then
        -- A server token change is not proof that an already-latched local report was delivered.
        -- Keep its heartbeat witness until the new server session explicitly ACKs it. Clearing this
        -- queue here let a forced requestInit rotation erase a detection between secure-send loss
        -- and the two-heartbeat fallback.
        if #pendingDetectionReports == 0 then
            detectionReportAlreadySent = false
            trustedDetectionReportAlreadySent = false
        end
        clientFullyInitialized = false
        trustedClientFullyInitialized = false
    end
    if pendingBrowserRotationCapability ~= nil
        and pendingBrowserRotationCapability == transportBrowserCapability
    then
        heartbeatBrowserCapability = pendingBrowserRotationCapability
        pendingBrowserRotationCapability = nil
    elseif heartbeatBrowserCapability == nil and transportBrowserCapability ~= nil then
        heartbeatBrowserCapability = transportBrowserCapability
    end
    sessionToken = token
    trustedSessionState.token = token
    if tokenChanged then
        trustedSessionState.actionGrants = {}
        trustedSessionState.actionGrantRevision = 0
        trustedSessionState.installedActionBuckets = {}
        trustedSessionState.installedNetworkObservationTimes = {}
        trustedSessionState.installedAllowedWeapons = {}
        trustedSessionState.installedAllowedTextures = {}
        trustedSessionState.expectedResources = {}
        trustedSessionState.resourceHeartbeats = {}
        trustedSessionState.resourceCatalogReady = false
        trustedSessionState.resourceCatalogGraceUntil = 0
        trustedSessionState.installedEventBridgeBuckets = {}
        trustedSessionState.installedEventBridgeSequences = {}
    end
    -- Real config lands in the private local; the public slot only ever gets a fresh readonly
    -- view over it. wails:init can legitimately fire more than once (reconnect, config push),
    -- which is exactly why DetectionConfig isn't in protectedWailsSlots - see its declaration.
    detectionConfig = cleanConfig
    trustedSessionState.legacyDetectionPolicy = cleanLegacyPolicy
    Trusted.applyNpcPopulationPolicy(cleanLegacyPolicy.DisableNPCPopulation == true)
    updateDetectionConfigBaseline(detectionConfig)
    detectionConfigRevision = configRevision
    trustedDetectionConfigRevision = configRevision
    gameplayProofEnabled = gameplayProof == true
    trustedGameplayProofEnabled = gameplayProofEnabled
    -- Strictly a boolean from the authenticated envelope: anything else leaves diagnostics off, so
    -- a malformed or spoofed init can only ever be quieter than intended, never louder.
    clientDevMode = devModeEnvelope == true
    -- DevMode turns the profiler scopes on without a rebuild. PROFILER_SCOPES_BUILD still wins,
    -- so a measuring build stays on even for a license that has DevMode off.
    Trusted.PROFILER_SCOPES = Trusted.PROFILER_SCOPES_BUILD or clientDevMode == true
    if Trusted.PROFILER_SCOPES then Trusted.PROFILER_SCOPES_ANY = true end
    Trusted.devLog(Trusted.string.format(
        'init applied: configRevision=%s proofRevision=%s gameplayProof=%s nativeWatch=%s policyKeys=%s',
        Trusted.tostring(configRevision),
        Trusted.tostring(proofRevision),
        gameplayProofEnabled and 'on' or 'off',
        nativeWatchEnabledEnvelope and 'on' or 'off',
        Trusted.tostring(nativeWatchRevisionEnvelope)
    ))
    gameplayProofRevision = proofRevision
    trustedGameplayProofRevision = proofRevision
    trustedWailsTable.DetectionConfig = makeReadonlyConfigView(detectionConfig)
    trustedDetectionConfigView = trustedWailsTable.DetectionConfig
    -- This state rides inside the atomic init envelope so a client-resource restart cannot
    -- silently lose an already-active staff diagnostic. Live changes use the separately
    -- source-checked authoritative event registered beside the watcher implementation below.
    if tokenChanged or nativeWatchRevisionEnvelope >= nativeWatchRevision then
        nativeWatchRevision = nativeWatchRevisionEnvelope
        nativeWatchExpectedEnabled = nativeWatchEnabledEnvelope
        Trusted.profilingActive = nativeWatchEnabledEnvelope == true
        if setNativeWatchEnabled then setNativeWatchEnabled(nativeWatchEnabledEnvelope) end
    end

    -- Only reset the counter/batch when the batch actually changed (compared by its first
    -- key) - wails:init fires more than once per connection for the SAME batch (playerJoining
    -- + this client's own wails:requestInit thread below both fire on every normal join), and
    -- resetting on every fire raced against the already-running heartbeat thread: a heartbeat
    -- accepted between two same-batch wails:init fires got rejected as a replay the moment the
    -- second reset landed after it. See server.lua's mirrored fix for the full timeline, and
    -- the separate append-only server heartbeat-refill event above (which must never re-trigger
    -- this reset).
    if heartbeatSessionFingerprint ~= decodedKeys[1] then
        heartbeatKeyBatch = decodedKeys
        heartbeatBatchStartCounter = 0
        heartbeatCounter = 0
        heartbeatSessionFingerprint = decodedKeys[1]
    end
    ensureHeartbeatThreadStarted()
    local preReadyPending, preReadyReason, preReadyIntact = takePreReadyMandatoryReport()
    if preReadyIntact ~= true then
        reportTamper('wails-private-state-leak', 'pre-ready-mandatory-report')
    elseif preReadyPending and Trusted.type(trustedBanPlayer) == 'function' then
        trustedBanPlayer('AntiTriggerClientEvent', preReadyReason)
    end
end)

-- Bootstrap recovery is intentionally static; all normal client->server traffic, including the
-- liveness challenge response, moves to the encrypted dynamic carriers after wails:init.
-- A resource restart does not fire playerJoining again for an already connected player.
-- Request the existing per-player secure session once this client resource has booted so reporting
-- works after `restart Wails` without requiring the player to reconnect.
threadRuntime.create(function()
    Trusted.Citizen.Wait(0)
    internalTriggerServerEvent('wails:requestInit', clientBootGeneration, transportBrowserCapability)
end)

-- Display-only live telemetry. Some OneSync builds expose speed/ammo/model natives unreliably
-- on the server, so the server may use this authenticated, rate-limited snapshot as a fallback
-- for the Panel's live player card. This is never used as an anti-cheat signal.
--
-- Sampled every two seconds because that is the rate the Panel actually consumes: live-state.lua
-- broadcasts each player's position/health/ping to the license channel on a 2s cadence, so a 1s
-- client sample had every second snapshot discarded before it reached a browser.
threadRuntime.create(function()
    while true do
        Trusted.Citizen.Wait(2000)
        -- Trusted.threadPrint('liveState') -- DEBUG-THREADPRINT
        if sessionToken then
            -- This snapshot is display-only. Keep it away from the heartbeat's current and next
            -- work window so two periodic jobs do not land in one resmon frame.
            local heartbeatCompletedAt = Trusted.lastHeartbeatCompletedAt
            if Trusted.type(heartbeatCompletedAt) == 'number' and heartbeatCompletedAt > 0 then
                local sinceHeartbeat = (readClientTimer() - heartbeatCompletedAt) % 4294967296
                if sinceHeartbeat < 250 then
                    Trusted.Citizen.Wait(250 - sinceHeartbeat)
                elseif sinceHeartbeat >= 1600 and sinceHeartbeat < 2250 then
                    Trusted.Citizen.Wait(2250 - sinceHeartbeat)
                end
            end
            local profileStartedAt = nativeWatchExpectedEnabled and readClientTimer() or 0
            -- DEBUG-PROFILERSCOPE: opened after the phase-separation waits above, so the scope
            -- measures the snapshot itself and not the deliberate idle that keeps it out of the
            -- heartbeat's frame.
            if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin('liveState') end
            Trusted.pcall(function()
                local ped = protectedDynamicFunctions.PlayerPedId()
                local weaponHash = protectedDynamicFunctions.GetSelectedPedWeapon(ped)
                local nextLiveStateCounter = liveStateCounter + 1
                local fps = nil
                local getFrameTime = protectedDynamicFunctions.GetFrameTime
                if Trusted.type(getFrameTime) == 'function' then
                    local frameTimeOk, frameTime = Trusted.pcall(getFrameTime)
                    if frameTimeOk and Trusted.type(frameTime) == 'number'
                        and frameTime == frameTime and frameTime > 0 and frameTime <= 1
                    then
                        local sampledFps = Trusted.math.floor((1.0 / frameTime) + 0.5)
                        if sampledFps >= 1 and sampledFps <= 1000 then fps = sampledFps end
                    end
                end
                local state = {
                    luaCounter = Trusted.tostring(nextLiveStateCounter),
                    fps = fps,
                    speed = protectedDynamicFunctions.GetEntitySpeed(ped),
                    weapon = Trusted.tostring(weaponHash),
                    ammo = protectedDynamicFunctions.GetAmmoInPedWeapon(ped, weaponHash),
                    vehicle = false,
                }
                if #supplementaryIdentifiers == 3 then
                    state.extraIdentifiers = supplementaryIdentifiers
                end
                local queuedDevLogCount = #pendingLiveStateDevLogs
                if queuedDevLogCount > 0 then
                    state.devLogs = {}
                    for index = 1, queuedDevLogCount do state.devLogs[index] = pendingLiveStateDevLogs[index] end
                end
                if protectedDynamicFunctions.IsPedInAnyVehicle(ped, false) then
                    local vehicle = protectedDynamicFunctions.GetVehiclePedIsIn(ped, false)
                    if vehicle and vehicle ~= 0 then
                        state.vehicle = {
                            model = Trusted.tostring(protectedDynamicFunctions.GetEntityModel(vehicle)),
                            speed = protectedDynamicFunctions.GetEntitySpeed(vehicle),
                            health = protectedDynamicFunctions.GetEntityHealth(vehicle),
                        }
                    end
                end
                if secureSend('live_state', state, 'normal') then
                    liveStateCounter = nextLiveStateCounter
                    for _ = 1, queuedDevLogCount do Trusted.table.remove(pendingLiveStateDevLogs, 1) end
                end
            end)
            Trusted.clientProfiler.record('live-state', profileStartedAt)
            if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end -- DEBUG-PROFILERSCOPE
        end
    end
end)

--- Requests a confirmed player ban from the server for validation + enforcement.
--- @param detectionType string one of the categories from CLAUDE.md (e.g. "Teleport", "NoClip")
--- @param reason string human-readable reason shown in the Panel's ban list
-- User-authored detections call the single public entry point `Wails.BanPlayer(type, reason)`.
-- The function still sends a validated detection report over the authenticated transport; the
-- server remains the only side that actually decides/enforces the ban.
-- Calls the private secureSend directly, NOT Transport.Send/Wails.Transport.Send. The watchdog
-- above only clears a rawset(Transport, "Send", noop) shadow once every
-- NATIVE_SLOT_GUARD_INTERVAL_MS (2000ms) - an attacker who sets the shadow, waits for exactly this
-- call to route through it, then clears the shadow again before the next tick would silently eat
-- every detection report and never show up as a lasting mismatch. Ordinary table/global shadowing
-- cannot touch secureSend; the debug-upvalue path is separately blocked and repaired below.
local trustedBanPlayerBody = function(detectionType, reason)
    -- The one-shot flags are derived state, not an authority of their own. Setting both mirror
    -- cells to true used to suppress every future detection without creating a witness because the
    -- watchdog only checked that the two values agreed. A legitimate latch always has an actual
    -- pending report entry, and an ACK removes that entry and both flags atomically.
    heartbeatTamperReason(true)
    local reportPending = #pendingDetectionReports > 0
    if detectionReportAlreadySent ~= reportPending
        or trustedDetectionReportAlreadySent ~= reportPending
    then
        detectionReportAlreadySent = reportPending
        trustedDetectionReportAlreadySent = reportPending
        if reportTamper then reportTamper('detection-report-state', 'latch-invariant') end
    end
    if not sessionToken then
        if detectionType == 'AntiTriggerClientEvent'
            and Trusted.type(reason) == 'string'
        then
            return setPreReadyMandatoryReport(reason)
        end
        return false
    end
    if detectionType ~= 'AntiCheatTamper'
        and detectionType ~= 'AntiTriggerClientEvent'
        and not clientFullyInitialized
    then
        return false
    end
    local reportId, isNewReport = notePendingDetectionReport(detectionType, reason)
    if not reportId then return false end
    if not isNewReport then return true end
    -- Own the aggregate pending latch as soon as this local finding exists. A transient/forced
    -- secureSend failure must not delete its independent heartbeat witness. Only an authenticated
    -- ACK for each exact id removes it; other findings can use the remaining bounded queue slots.
    detectionReportAlreadySent = true
    trustedDetectionReportAlreadySent = true
    secureSend('detection_report', {
        reportId = reportId,
        detectionType = detectionType,
        reason = reason,
        configRevision = detectionConfigRevision,
    }, 'critical')
    return true
end
-- Do not use LPH_NO_UPVALUES here: Luraph only permits that macro for Lua runtimes with
-- getfenv/setfenv, while FiveM runs Lua 5.4. These bodies are instead protected by the stable
-- upvalue baseline/recovery below, which works on the actual target runtime.
trustedWailsTable.BanPlayer = trustedBanPlayerBody
trustedBanPlayer = trustedWailsTable.BanPlayer
trustedDebugReferenceBaseline.banPlayerAuthorityA = trustedBanPlayer
trustedDebugReferenceBaseline.banPlayerAuthorityB = trustedBanPlayer
trustedDebugReferenceBaseline.banPlayerAuthorityC = trustedBanPlayer
trustedDebugReferenceBaseline.banPlayerAuthorityD = trustedBanPlayer
trustedDebugReferenceBaseline.banPlayerAuthorityE = trustedBanPlayer

--- Detections should check this before running their loop body, so a Panel-side toggle
--- (delivered at auth handshake) actually disables them without a resource restart.
-- Reads the private detectionConfig, never trustedWailsTable.DetectionConfig - see that variable's
-- declaration for why the public slot can never be trusted for this, even fully replaced.
local trustedIsEnabledBody = function(detectionType)
    if detectionConfig ~= trustedDetectionConfig then
        detectionConfig = trustedDetectionConfig
        if reportTamper then reportTamper('detection-config-upvalue', 'identity') end
    end
    -- Return the authenticated snapshot value, never a live table value which can be changed and
    -- restored between watchdog ticks. Only the requested key is repaired here; the periodic full
    -- scan still removes unrelated extras without adding an O(config-size) cost to 100 ms workers.
    local expected = Trusted.rawget(trustedDetectionConfigSnapshot, detectionType)
    if Trusted.rawget(trustedDetectionConfig, detectionType) ~= expected then
        Trusted.rawset(trustedDetectionConfig, detectionType, expected)
        if reportTamper then
            reportTamper('detection-config-upvalue', Trusted.tostring(detectionType))
        end
    end
    if detectionType == 'AntiCheatTamper' or detectionType == 'AntiVanity' then return true end
    if not clientFullyInitialized then return false end
    return expected == true
end
trustedWailsTable.IsEnabled = trustedIsEnabledBody
trustedIsEnabled = trustedWailsTable.IsEnabled
local isDetectionEnabled = function(detectionType)
    securityThreadPulses.gameplayDecision = securityThreadPulses.gameplayDecision + 1
    return trustedIsEnabledBody(detectionType)
end
-- `isDetectionEnabled` is the actual predicate every gameplay detector closes over. The public
-- Wails.IsEnabled slot and its private body were already guarded, but this small lexical forwarder
-- was not independently retained. An executor that changes just this upvalue could therefore make
-- every legacy detector return false while leaving the Panel-policy heartbeat fingerprint intact.
-- Keep an independent identity witness so that narrow local replacement is repaired and reported.
local trustedIsDetectionEnabled = isDetectionEnabled

-- Ped identity sample for the server-side cross-check. This is deliberately NOT part of the
-- display-only live_state snapshot: that one is documented as never usable for a detection, and a
-- witness the server adjudicates has to be its own authenticated message kind.
--
-- What it is for: AntiPedModelChange runs entirely in the client VM, so a hooked GetEntityModel
-- can simply keep reporting the old model and the detector never observes the swap at all. The
-- server reads the same ped over OneSync, where a mod menu in another process cannot reach. The
-- sequence number exists so the server adjudicates each sample at most once - its own sampler runs
-- faster than this cadence, and re-judging one stale sample twice would turn a single replication
-- skew into the two independent confirmations the lane requires.
--
-- Placed after trustedIsEnabledBody because it is the private, snapshot-backed enable check; the
-- raw detectionConfig table is repairable-but-writable between watchdog ticks.
threadRuntime.create(function()
    local sequence = 0
    while true do
        Trusted.Citizen.Wait(4000)
        if sessionToken and trustedIsEnabledBody('AntiPedModelChange') then
            Trusted.pcall(function()
                local ped = protectedDynamicFunctions.PlayerPedId()
                if Trusted.type(ped) ~= 'number' or ped == 0 then return end
                local model = protectedDynamicFunctions.GetEntityModel(ped)
                local netId = protectedDynamicFunctions.NetworkGetNetworkIdFromEntity(ped)
                if Trusted.type(model) ~= 'number' or model ~= Trusted.math.floor(model)
                    or Trusted.type(netId) ~= 'number' or netId ~= Trusted.math.floor(netId)
                then
                    return
                end
                sequence = sequence + 1
                secureSend('ped_identity', {
                    seq = Trusted.tostring(sequence),
                    model = Trusted.tostring(model),
                    netId = Trusted.tostring(netId),
                }, 'normal')
            end)
        end
    end
end)

-- Keep the compatibility table identity, but expose no introspection helper. The previous
-- GetFunctionSource closure captured the complete Trusted table as a single upvalue, making raw
-- debug primitives and Citizen.InvokeNative recoverable through a public function.
trustedWailsTable.Functions = {}
trustedFunctions = trustedWailsTable.Functions

-- Public function identity alone is insufficient: debug.setupvalue can rewrite a closure while
-- leaving `before == Wails.BanPlayer` true. This runtime verifier repairs both public bodies and
-- their mutable state if a pre-captured debug primitive bypasses the public debug wrappers above.
local function captureStableUpvalues(fn, excludedNames)
    local baseline = {}
    if Trusted.type(Trusted.debug.getupvalue) ~= 'function' then return baseline end
    for i = 1, 30 do
        local name, value = Trusted.debug.getupvalue(fn, i)
        if not name then break end
        if not excludedNames or not excludedNames[name] then
            baseline[i] = { name = name, value = value }
        end
    end
    return baseline
end

local publicClosureBaselines = {
    {
        label = 'BanPlayer',
        fn = trustedBanPlayer,
        -- These are legitimate live cells. Their current authoritative values are restored
        -- explicitly below; freezing the boot-time nil values here used to undo wails:init.
        upvalues = captureStableUpvalues(trustedBanPlayer, {
            sessionToken = true,
            secureSend = true,
            detectionReportAlreadySent = true,
            trustedDetectionReportAlreadySent = true,
            clientFullyInitialized = true,
            trustedClientFullyInitialized = true,
            detectionConfigRevision = true,
            trustedDetectionConfigRevision = true,
        }),
    },
    {
        label = 'heartbeatTamperReason',
        fn = heartbeatTamperReason,
        -- BanPlayer deliberately reaches the queue repairer. Baseline that nested closure too so
        -- replacing its private canonical-root upvalue cannot turn queue validation into an
        -- attacker-selected empty ledger while the public BanPlayer identity remains unchanged.
        -- Count and sequence pairs legitimately change on enqueue/ACK. Each has an independent
        -- mirror checked by the capsule ledger, so do not freeze them to their boot-time zero.
        upvalues = captureStableUpvalues(heartbeatTamperReason, {
            canonicalCount = true,
            canonicalCountMirror = true,
            canonicalSequence = true,
            canonicalSequenceMirror = true,
            sessionToken = true,
        }),
    },
    {
        label = 'IsEnabled',
        fn = trustedIsEnabled,
        -- detectionConfig is replaced whenever a valid server init/config update arrives.
        upvalues = captureStableUpvalues(trustedIsEnabled, {
            detectionConfig = true,
            trustedDetectionConfig = true,
            trustedDetectionConfigSnapshot = true,
            clientFullyInitialized = true,
            trustedClientFullyInitialized = true,
        }),
    },
    {
        label = 'isDetectionEnabled',
        fn = trustedIsDetectionEnabled,
        -- The decision pulse and the private IsEnabled body are both immutable dependencies. A
        -- changed result with the same function identity is just as dangerous as replacing the
        -- forwarder outright, so include both in the ordinary upvalue baseline.
        upvalues = captureStableUpvalues(trustedIsDetectionEnabled),
    },
    {
        label = 'secureSend',
        fn = trustedSecureSend,
        -- The session/browser fields legitimately change during wails:init and NUI recovery.
        -- All remaining dependencies (the private capability, SendNUI bridge and trusted type
        -- primitive) must never change; an upvalue swap here would otherwise silence every secure
        -- report while Wails.BanPlayer itself still has the correct function identity.
        upvalues = captureStableUpvalues(trustedSecureSend, {
            transportSessionId = true,
            transportEpoch = true,
            transportBrowserReady = true,
            transportBrowserCapability = true,
        }),
    },
    {
        label = 'chunkEnvironmentGuard',
        fn = chunkEnvironmentGuard,
        upvalues = captureStableUpvalues(chunkEnvironmentGuard),
    },
    {
        label = 'internalTriggerServerEvent',
        fn = internalTriggerServerEvent,
        upvalues = captureStableUpvalues(internalTriggerServerEvent),
    },
}

local function restoreNamedUpvalue(fn, functionName, targetName, expectedValue)
    if Trusted.type(Trusted.debug.getupvalue) ~= 'function' then return true end
    for i = 1, 30 do
        local readOk, name, value = Trusted.pcall(Trusted.debug.getupvalue, fn, i)
        if not readOk then return false end
        if not name then return true end
        if name == targetName then
            if value ~= expectedValue then
                if reportTamper then reportTamper('closure-upvalue', functionName .. '.' .. targetName) end
                if Trusted.type(Trusted.debug.setupvalue) ~= 'function' then return false end
                local repairOk = Trusted.pcall(Trusted.debug.setupvalue, fn, i, expectedValue)
                local verifyOk, verifyName, verifyValue =
                    Trusted.pcall(Trusted.debug.getupvalue, fn, i)
                return repairOk and verifyOk and verifyName == targetName and verifyValue == expectedValue
            end
            return true
        end
    end
    return true
end

verifyTrustedPublicClosures = function()
    verifyTrustedDebugReferences()
    local executionContextOk = verifySecurityCoroutineContext('wails-watchdog')
    local closureIntegrityOk = true

    -- Repair shared lexical cells first. setupvalue on either private body updates the same cell
    -- every other Wails closure sees, which is why comparing only the public function is useless.
    if sessionToken ~= trustedSessionState.token then
        sessionToken = trustedSessionState.token
        if reportTamper then reportTamper('closure-upvalue', 'BanPlayer.sessionToken') end
    end
    if transportSessionId ~= trustedSessionState.transportSessionId then
        transportSessionId = trustedSessionState.transportSessionId
        if reportTamper then reportTamper('closure-upvalue', 'secureSend.transportSessionId') end
    end
    if transportEpoch ~= trustedSessionState.transportEpoch then
        transportEpoch = trustedSessionState.transportEpoch
        if reportTamper then reportTamper('closure-upvalue', 'secureSend.transportEpoch') end
    end
    if secureSend ~= trustedSecureSend then
        secureSend = trustedSecureSend
        if reportTamper then reportTamper('closure-upvalue', 'BanPlayer.secureSend') end
    end
    if detectionReportAlreadySent ~= trustedDetectionReportAlreadySent then
        detectionReportAlreadySent = trustedDetectionReportAlreadySent
        if reportTamper then reportTamper('closure-upvalue', 'BanPlayer.detectionReportAlreadySent') end
    end
    if clientFullyInitialized ~= trustedClientFullyInitialized then
        clientFullyInitialized = trustedClientFullyInitialized
        if reportTamper then reportTamper('closure-upvalue', 'IsEnabled.clientFullyInitialized') end
    end
    if isDetectionEnabled ~= trustedIsDetectionEnabled then
        isDetectionEnabled = trustedIsDetectionEnabled
        if reportTamper then reportTamper('closure-upvalue', 'legacy-gate.isDetectionEnabled') end
    end
    if trustedDetectionConfig ~= trustedSessionState.detectionConfig then
        trustedDetectionConfig = trustedSessionState.detectionConfig
        if reportTamper then reportTamper('closure-upvalue', 'IsEnabled.trustedDetectionConfig') end
    end
    if trustedDetectionConfigSnapshot ~= trustedSessionState.detectionConfigSnapshot then
        trustedDetectionConfigSnapshot = trustedSessionState.detectionConfigSnapshot
        if reportTamper then
            reportTamper('closure-upvalue', 'IsEnabled.trustedDetectionConfigSnapshot')
        end
    end
    if detectionConfig ~= trustedDetectionConfig then
        detectionConfig = trustedDetectionConfig
        if reportTamper then reportTamper('closure-upvalue', 'IsEnabled.detectionConfig') end
    end
    if detectionConfigRevision ~= trustedDetectionConfigRevision then
        detectionConfigRevision = trustedDetectionConfigRevision
        if reportTamper then reportTamper('closure-upvalue', 'BanPlayer.detectionConfigRevision') end
    end
    if gameplayProofRevision ~= trustedGameplayProofRevision then
        gameplayProofRevision = trustedGameplayProofRevision
        if reportTamper then reportTamper('closure-upvalue', 'heartbeat.gameplayProofRevision') end
    end
    if gameplayProofEnabled ~= trustedGameplayProofEnabled then
        gameplayProofEnabled = trustedGameplayProofEnabled
        if reportTamper then reportTamper('closure-upvalue', 'evidence.gameplayProofEnabled') end
    end

    closureIntegrityOk = restoreNamedUpvalue(
        trustedBanPlayerBody, 'BanPlayer', 'sessionToken', trustedSessionState.token
    ) and closureIntegrityOk
    closureIntegrityOk = restoreNamedUpvalue(
        trustedBanPlayerBody, 'BanPlayer', 'secureSend', trustedSecureSend
    ) and closureIntegrityOk
    closureIntegrityOk = restoreNamedUpvalue(
        trustedBanPlayerBody, 'BanPlayer', 'detectionReportAlreadySent', trustedDetectionReportAlreadySent
    ) and closureIntegrityOk
    closureIntegrityOk = restoreNamedUpvalue(
        trustedBanPlayerBody,
        'BanPlayer',
        'trustedDetectionReportAlreadySent',
        trustedDetectionReportAlreadySent
    ) and closureIntegrityOk
    closureIntegrityOk = restoreNamedUpvalue(
        trustedBanPlayerBody, 'BanPlayer', 'clientFullyInitialized', trustedClientFullyInitialized
    ) and closureIntegrityOk
    closureIntegrityOk = restoreNamedUpvalue(
        trustedBanPlayerBody,
        'BanPlayer',
        'trustedClientFullyInitialized',
        trustedClientFullyInitialized
    ) and closureIntegrityOk
    closureIntegrityOk = restoreNamedUpvalue(
        trustedBanPlayerBody, 'BanPlayer', 'detectionConfigRevision', trustedDetectionConfigRevision
    ) and closureIntegrityOk
    closureIntegrityOk = restoreNamedUpvalue(
        trustedBanPlayerBody,
        'BanPlayer',
        'trustedDetectionConfigRevision',
        trustedDetectionConfigRevision
    ) and closureIntegrityOk
    closureIntegrityOk = restoreNamedUpvalue(
        trustedIsEnabledBody, 'IsEnabled', 'detectionConfig', trustedDetectionConfig
    ) and closureIntegrityOk
    closureIntegrityOk = restoreNamedUpvalue(
        trustedIsEnabledBody,
        'IsEnabled',
        'trustedDetectionConfig',
        trustedSessionState.detectionConfig
    ) and closureIntegrityOk
    closureIntegrityOk = restoreNamedUpvalue(
        trustedIsEnabledBody,
        'IsEnabled',
        'trustedDetectionConfigSnapshot',
        trustedSessionState.detectionConfigSnapshot
    ) and closureIntegrityOk
    closureIntegrityOk = restoreNamedUpvalue(
        trustedIsEnabledBody, 'IsEnabled', 'clientFullyInitialized', trustedClientFullyInitialized
    ) and closureIntegrityOk
    closureIntegrityOk = restoreNamedUpvalue(
        trustedIsEnabledBody,
        'IsEnabled',
        'trustedClientFullyInitialized',
        trustedClientFullyInitialized
    ) and closureIntegrityOk
    closureIntegrityOk = restoreNamedUpvalue(
        trustedSecureSend,
        'secureSend',
        'transportSessionId',
        trustedSessionState.transportSessionId
    ) and closureIntegrityOk
    closureIntegrityOk = restoreNamedUpvalue(
        trustedSecureSend,
        'secureSend',
        'transportEpoch',
        trustedSessionState.transportEpoch
    ) and closureIntegrityOk
    closureIntegrityOk = restoreNamedUpvalue(
        heartbeatTamperReason,
        'heartbeatTamperReason',
        'sessionToken',
        trustedSessionState.token
    ) and closureIntegrityOk

    -- Restore in-place edits such as `for k in pairs(config) do config[k] = false end`.
    for key, expected in Trusted.next, trustedDetectionConfigSnapshot do
        if Trusted.rawget(trustedDetectionConfig, key) ~= expected then
            Trusted.rawset(trustedDetectionConfig, key, expected)
            if reportTamper then reportTamper('detection-config-upvalue', Trusted.tostring(key)) end
        end
    end
    for key in Trusted.next, trustedDetectionConfig do
        if Trusted.rawget(trustedDetectionConfigSnapshot, key) == nil then
            Trusted.rawset(trustedDetectionConfig, key, nil)
            if reportTamper then reportTamper('detection-config-upvalue', Trusted.tostring(key)) end
        end
    end

    -- Verify every upvalue exposed by the public functions themselves. Normal callers cannot
    -- introspect these (debug APIs are guarded above); this closes the pre-captured-debug case.
    if Trusted.type(Trusted.debug.getupvalue) == 'function' then
        for i = 1, #publicClosureBaselines do
            local closure = publicClosureBaselines[i]
            for index, expected in Trusted.next, closure.upvalues do
                local readOk, currentName, currentValue =
                    Trusted.pcall(Trusted.debug.getupvalue, closure.fn, index)
                if not readOk or currentName ~= expected.name or currentValue ~= expected.value then
                    if reportTamper then
                        local context = expected.name == '_ENV'
                            and 'critical-closure-environment'
                            or 'public-closure-upvalue'
                        reportTamper(context, closure.label .. '.' .. Trusted.tostring(expected.name))
                    end
                    local repairOk = false
                    if readOk
                        and currentName == expected.name
                        and Trusted.type(Trusted.debug.setupvalue) == 'function'
                    then
                        repairOk = Trusted.pcall(Trusted.debug.setupvalue, closure.fn, index, expected.value)
                        local verifyOk, verifyName, verifyValue =
                            Trusted.pcall(Trusted.debug.getupvalue, closure.fn, index)
                        repairOk = repairOk
                            and verifyOk
                            and verifyName == expected.name
                            and verifyValue == expected.value
                    end
                    if not repairOk then closureIntegrityOk = false end
                end
            end
        end
    end

    local hookOk = clearCurrentDebugHook('wails-watchdog')
    return executionContextOk and hookOk and closureIntegrityOk
end
