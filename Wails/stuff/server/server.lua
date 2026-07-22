-- =============================================================================
-- Wails Anticheat — SERVER (fused)
-- Order: main → live-state → webrtc → console. The main block MUST run first
-- run (defines Wails.CallIngress / Wails.Ingress, which all other blocks use).
-- Runs AFTER ingress.js (see fxmanifest.lua), which provides the exports.
-- Ehemals: stuff/server/{main,live-state,webrtc,console}.lua.
-- =============================================================================

Wails = Wails or {}

local resourceName = GetCurrentResourceName()
local WAILS_VERSION = GetResourceMetadata(resourceName, 'version', 0) -- single source of truth: fxmanifest.lua's version field, not a separate config
local HEARTBEAT_INTERVAL_MS = 15000

local sessionTokens = {} -- [playerSrc] = token, required on every detection report event
local clientLiveState = {} -- [playerSrc] = display-only client telemetry; never used for detections
local pendingEvidenceCaptures = {} -- [playerSrc] = { captureId, promise }; cleared on completion/timeout/drop
local activeWebrtcStreams = {} -- [playerSrc][streamId] = server-authorized signaling state
local bootstrapWindowUntil = {} -- [playerSrc] = GetGameTimer deadline for pre-session tamper signals
local detectionConfig = {} -- nothing enabled until the Panel says otherwise via connect() below — no local defaults

-- [playerSrc] = GetGameTimer() of the last wails:reportLiveState this server accepted from them.
-- Client-side, that event fires unconditionally once per second the moment SessionToken exists
-- (client.lua, NOT gated by DetectionConfig) — so on a healthy client this is never more than ~1s
-- stale. See the liveness-check thread below for what "too stale" means and does about it.
local lastClientActivity = {}

-- [playerSrc] = a monotonically increasing id assigned fresh on every playerJoining (below), so a
-- ban pipeline that snapshots this at the start (reportAndBanPlayer) can tell, right before
-- DropPlayer, whether `src` still refers to the SAME connection it started with — server IDs can
-- in principle be recycled for a new, unrelated connection while a slow ban pipeline (evidence
-- capture, up to 25s) is in flight.
local nextConnectionGeneration = 0
local connectionGeneration = {}

-- A resource restart does not re-fire playerConnecting for players already online. Seed both the
-- source-reuse generation and the short pre-session bootstrap window synchronously, before their
-- restarted client chunk can emit its first tamper signal.
for _, existingPlayerId in ipairs(GetPlayers()) do
    local existingSrc = tonumber(existingPlayerId)
    if existingSrc then
        nextConnectionGeneration = nextConnectionGeneration + 1
        connectionGeneration[existingSrc] = nextConnectionGeneration
        bootstrapWindowUntil[existingSrc] = GetGameTimer() + 15000
    end
end

-- Ban enforcement: a local cache of every banned raw identifier ([identifier] = reason), so a
-- banned player is rejected at playerConnecting instead of being able to rejoin freely. Sourced
-- from the Panel (the getBans path), refreshed periodically, and topped up instantly whenever this
-- server issues a ban so a just-banned player can't reconnect before the next refresh window.
local bannedIdentifiers = {}
local unpersistedBannedIdentifiers = {} -- guaranteed tamper bans kept locally if ingress persistence fails
-- Quarantined synchronously at the START of a ban pipeline, before evidence/ingress can wait.
-- playerConnecting rejects these too, closing the disconnect/reconnect window. Reference counts
-- prevent one failed pipeline from clearing another pipeline for the same raw identifier.
local pendingBanIdentifiers = {} -- [rawIdentifier] = { count = number, reason = string }
local BAN_REFRESH_INTERVAL_MS = 10000
local banListLoaded = false -- true after the first successful ban-list load (a health self-check)
local resourceIntegrityReady = false -- gate stays closed until the signed six-file comparison succeeds
local integrityBaseline = nil -- verified raw file contents, used for cheap local runtime re-checks
local banRefreshFailures = 0
-- Fail closed: this resource is also the server's admission gate. It only opens after the
-- Panel connection is authenticated and the current ban list has been fetched.
local protectionGateOpen = false
local protectionLockdownAnnounced = false
local refreshBanList
local lockProtectionGate
local verifyIntegrity
local sendClientInit

-- ---------------------------------------------------------------------------
-- Console output — operator (consumer) view vs. developer view.
--
-- DEV = false is the SHIPPING DEFAULT: a clean, branded operator console — a status banner plus
-- only the events an operator cares about (connect, bans, updates). Flip DEV = true LOCALLY for
-- the full verbose transport/diagnostic trace. This single flag also switches ingress.js's logging
-- (pushed to it via wailsSetLogMode at boot), so the whole resource has exactly one switch.
-- Always ship with DEV = false.
-- ---------------------------------------------------------------------------
local DEV = false

-- Auto-update on boot: hardcoded switch (customers only get the pre-built zip, no server.cfg knob).
-- ON by default. Set to false in code to disable. When on, the resource pulls the latest signed
-- bundle from the Panel at boot, writes its own files, and self-restarts.
local AUTO_UPDATE = true

local WAILS_TAG = '^0[^1Wails^0] '

local function log(msg) print(WAILS_TAG .. msg) end
local function logOk(msg) print(WAILS_TAG .. msg .. '^7') end
local function logWarn(msg) print(WAILS_TAG .. '^1' .. msg .. '^7') end
local function logDev(msg) if DEV then print('^8[Wails:dev]^7 ' .. tostring(msg)) end end

-- math.random remains useful for non-secret jitter/capture labels. Player bearer tokens never use
-- it: generateToken delegates to ingress.js's Node crypto.randomBytes behind a guarded export.
math.randomseed(math.floor((os.clock() * 1000000) % 2147483647) + os.time())

local function generateToken()
    local ok, token = pcall(function()
        return exports[resourceName]:wailsGenerateSessionToken()
    end)
    if not ok or type(token) ~= 'string' or #token ~= 64 or not token:match('^[0-9a-f]+$') then
        return nil
    end
    return token
end

-- Per-boot random capability, created with Node's CSPRNG in ingress.js (see boot thread below) and
-- echoed back on every wails:internal:result / wails:push:* event it triggers into this
-- Lua environment. Neither of those handlers trusted their sender at all before this: any other
-- resource on the same FXServer could call TriggerEvent('wails:internal:result', ...) or
-- TriggerEvent('wails:push:console:execute', ...) directly and have it accepted, since request IDs
-- are predictable (r1, r2, ...) and there was no origin check at all. GetInvokingResource() alone
-- (checked alongside this) already distinguishes "this resource" from "some other resource" on a
-- real FXServer — this capability is defense-in-depth on top of that, not a replacement for it.
local INTERNAL_CAPABILITY = nil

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
local LIVE_STATE_BASE_INTERVAL_MS = 2000
local LIVE_STATE_MAX_INTERVAL_MS = 5000
local LIVE_STATE_MIN_INTERVAL_MS = 1000

local function getLiveStateInterval()
    local playerCount = #GetPlayers()
    if playerCount <= 16 then
        return LIVE_STATE_MIN_INTERVAL_MS
    elseif playerCount <= 32 then
        return LIVE_STATE_BASE_INTERVAL_MS
    elseif playerCount <= 64 then
        return 3000
    else
        return LIVE_STATE_MAX_INTERVAL_MS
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
    xbl = 'XBL',
    live = 'LIVE'
}

-- Prevents duplicate concurrent ban pipelines for one player: [src] = true while a ban round-trip
-- is in flight. This is what stops a flood of tamper/detection events from spawning dozens of
-- parallel bans — it replaces the old shared rate-bucket that gated the tamper handlers (which a
-- cheater could drain to suppress their own ban).
local banInProgress = {}

-- Per-src, per-class token buckets. A class refills to full BURST once a full WINDOW has elapsed
-- (no fractional accrual). Separate classes so live WebRTC signaling can't starve detection
-- reports. Cleared per-src on playerDropped.
local RATE_LIMITS = {
    init = { burst = 3, window = 10000 }, -- resource restart recovery; never rotates an existing token
    invalid = { burst = 20, window = 10000 }, -- repeated forged bearer tokens: disconnect, never ban
    detection = { burst = 12, window = 10000 },
    webrtc = { burst = 60, window = 10000 }, -- trickle ICE legitimately emits dozens during setup
    nativewatch = { burst = 60, window = 10000 }, -- ~6/s sustained, margin over the ~4/s client report cadence
    livestate = { burst = 12, window = 10000 }, -- one display-only snapshot per second
    -- A max-size capture (8MB / 4KB chunks, see Wails/web/ui.js) is ~2048 chunk events plus
    -- begin+finalize — comfortably below burst so a single capture never gets chunk-dropped
    -- mid-upload (a dropped chunk desyncs ingress-api's sequential chunkIndex bookkeeping and
    -- silently corrupts the whole capture). Reviewed 2026-07-18: chunk size shrank from 18KB to
    -- 4KB (see ui.js) to fix every capture overflowing FXServer's reliable-event size and kicking
    -- the player before any upload happened, which raises the chunk count for the same max clip
    -- size — burst raised to match.
    evidence = { burst = 2200, window = 10000 },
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

local function hasValidSession(src, token, eventName)
    local validShape = type(token) == 'string' and #token == 64 and token:match('^[0-9a-f]+$') ~= nil
    if validShape and sessionTokens[src] == token then return true end

    logDev(('rejected %s from %s: invalid session token'):format(tostring(eventName), tostring(src)))
    if not allowRequest(src, 'invalid') and GetPlayerName(src) ~= nil then
        -- Invalid-token floods are an active protocol attack, but still not permanent-ban evidence:
        -- a reconnect/resource-restart race can leave a few old reliable events in flight.
        DropPlayer(src, '[Wails Anticheat] Invalid anticheat protocol traffic.')
    end
    return false
end

local function ingress() return exports[resourceName] end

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

--- Calls `exportFn(...args, requestId)`, then waits up to timeoutMs for ingress.js to deliver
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
Wails.CallIngress = callIngress
Wails.Ingress = ingress

-- Both wails:internal:result and every wails:push:* handler below trust their caller primarily on
-- INTERNAL_CAPABILITY (generated fresh per boot by ingress.js, never exposed
-- anywhere else) — that alone already closes the original hole (any other resource on the server
-- could otherwise call these directly; wails:push:console:execute ran ExecuteCommand() with this
-- resource's own ACE permissions for ANY caller at all). GetInvokingResource() was meant as a
-- second, independent check on top of that, but it's LOGGED-ONLY for now, not enforced: whether it
-- reports this resource's own name for a same-resource JS(ingress.js)->Lua(this file) call, versus
-- nil, versus something else entirely, hasn't been confirmed against a real FXServer yet, and
-- treating a mismatch as a hard reject silently blocked every ingress result in first testing
-- (boot hangs after the logo — every callIngress() call timing out instead of resolving). Revisit
-- once a real boot log shows what GetInvokingResource() actually returns here.
local function isTrustedInternalCall(capability)
    local invoker = GetInvokingResource()
    if invoker ~= nil and invoker ~= resourceName then
        logWarn(('wails:internal call from unexpected GetInvokingResource() = %s (capability check still enforced)')
            :format(tostring(invoker)))
    end
    return INTERNAL_CAPABILITY ~= nil and capability == INTERNAL_CAPABILITY
end

AddEventHandler('wails:internal:result', function(requestId, resultJson, capability)
    if not isTrustedInternalCall(capability) then
        logWarn(('wails:internal:result rejected: untrusted origin (%s)'):format(tostring(GetInvokingResource())))
        return
    end
    local p = pendingRequests[requestId]
    if not p then return end -- already timed out, or a stray/duplicate delivery
    pendingRequests[requestId] = nil
    local ok, decoded = pcall(json.decode, resultJson)
    p:resolve(ok and decoded or { ok = false, error = 'bad result JSON: ' .. tostring(resultJson) })
end)

lockProtectionGate = function(reason)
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

AddEventHandler('wails:push:transport:fatal', function(detail, capability)
    if not isTrustedInternalCall(capability) then return end
    logWarn('ingress transport entered a fatal state: ' .. truncate(detail, 256))
    lockProtectionGate('ingress transport fatal error')
end)

-- The ACE query natives return false on some current FXServer builds even when the matching
-- resource ACE is loaded. Probe the capability itself instead: this restricted no-op command can
-- only reach its handler when ExecuteCommand is authorized for this resource. The per-boot token
-- prevents an unrelated console/resource invocation from satisfying the check accidentally.
local COMMAND_PERMISSION_PROBE = '__wails_internal_command_permission_probe'
local commandPermissionProbeToken = ('%s:%d'):format(resourceName, GetGameTimer())
local commandPermissionProbePassed = false

RegisterCommand(COMMAND_PERMISSION_PROBE, function(source, args)
    if source == 0 and args[1] == commandPermissionProbeToken then
        commandPermissionProbePassed = true
    end
end, true)

local function hasRequiredCommandPermission()
    commandPermissionProbePassed = false
    ExecuteCommand(('%s %s'):format(COMMAND_PERMISSION_PROBE, commandPermissionProbeToken))
    Wait(0) -- allow command dispatch to complete on artifacts that defer handlers by one tick
    return commandPermissionProbePassed
end

local function checkRequiredServerPermissions()
    local missing = {}
    if not hasRequiredCommandPermission() then
        missing[#missing + 1] = 'add_ace resource.Wails command allow'
    end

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
    if not banListLoaded or not resourceIntegrityReady then return end
    if protectionGateOpen then return end
    protectionGateOpen = true
    protectionLockdownAnnounced = false
    logOk('Anticheat started successfully.')

    -- playerJoining is not emitted on a resource restart. Initialize every already-connected
    -- client proactively so a hooked/no-op TriggerServerEvent cannot suppress requestInit and stay
    -- tokenless (therefore invisible to the liveness watchdog) forever.
    if sendClientInit then
        for _, playerId in ipairs(GetPlayers()) do
            local src = tonumber(playerId)
            if src then sendClientInit(src, false) end
        end
    end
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
        lockProtectionGate('license server connection lost')
        if not connect() then return end
        local refreshed = refreshBanList()
        if refreshed and not resourceIntegrityReady and verifyIntegrity then verifyIntegrity() end
    elseif not protectionGateOpen then
        -- A failed heartbeat can leave the WebSocket technically open. Require a fresh ban-list
        -- response before reopening player access.
        local refreshed = refreshBanList()
        if refreshed and not resourceIntegrityReady and verifyIntegrity then verifyIntegrity() end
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
        lockProtectionGate('license server heartbeat failed')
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
    ['fxmanifest.lua'] = true,
    ['stuff/client/client.lua'] = true,
    ['stuff/server/ingress.js'] = true,
    ['stuff/server/server.lua'] = true,
    ['web/ui.html'] = true,
    ['web/ui.js'] = true,
}

local function checkForUpdate()
    local result = callIngress(function(currentVersion, requestId)
        ingress():wailsGetUpdate(currentVersion, requestId)
    end, 30000, WAILS_VERSION)

    if not result.ok then
        logDev('update check failed: ' .. tostring(result.error or 'unknown error'))
        return false
    end
    if result.upToDate then return false end
    if type(result.files) ~= 'table' then
        logDev('update response missing files, skipping')
        return false
    end

    if type(result.version) ~= 'string' or #result.version < 1 or #result.version > 50
        or #result.files ~= 6 then
        logWarn('Rejected malformed signed update metadata')
        return false
    end

    local seenPaths = {}
    for _, f in ipairs(result.files) do
        if type(f) ~= 'table' or type(f.path) ~= 'string' or type(f.content) ~= 'string'
            or not UPDATE_REQUIRED_FILES[f.path] or seenPaths[f.path] then
            logWarn('Rejected signed update with an invalid or duplicate file path')
            return false
        end
        seenPaths[f.path] = true
    end

    logWarn(('Update %s available — downloading...'):format(tostring(result.version)))

    local written = 0
    for _, f in ipairs(result.files) do
        SaveResourceFile(resourceName, f.path, f.content, -1)
        written = written + 1
    end

    logOk(('Update %s applied (%d files) — restarting...'):format(tostring(result.version), written))
    -- Delay so the current tick unwinds cleanly before the resource VM is restarted.
    Citizen.SetTimeout(1500, function()
        ExecuteCommand(('ensure %s'):format(resourceName))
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
local ALLOWED_SERVER_SCRIPTS = { ['stuff/server/ingress.js'] = true, ['stuff/server/server.lua'] = true }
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
-- Previously only the three server-side files — a cracked copy could freely gut client.lua's whole
-- invoker/anti-tamper stack (or ui.js/ui.html's WebRTC glue) and this check would still report
-- clean, since none of that was ever read or hashed. NOTE: shipping this list change requires the
-- Panel's VersionBundle for the target version to include these three paths too (see CLAUDE.md's
-- "Resource-Integritaet / Rollout-Reihenfolge") — reporting a path the bundle doesn't know about is
-- treated as a mismatch, not silently ignored, so this must ship as a new version with an updated
-- bundle, never dropped into an already-published version's existing bundle.
local INTEGRITY_CHECK_FILES = {
    'fxmanifest.lua',
    'stuff/server/server.lua',
    'stuff/server/ingress.js',
    'stuff/client/client.lua',
    'web/ui.js',
    'web/ui.html',
}

verifyIntegrity = function()
    resourceIntegrityReady = false
    local files = {}
    local currentContents = {}
    for _, path in ipairs(INTEGRITY_CHECK_FILES) do
        local content = LoadResourceFile(resourceName, path)
        if content then
            files[#files + 1] = { path = path, content = content }
            currentContents[path] = content
        end
    end
    local encodeOk, payload = pcall(json.encode, { version = WAILS_VERSION, files = files })
    if not encodeOk then
        lockProtectionGate('resource integrity report could not be encoded')
        return
    end

    local result = callIngress(function(requestId)
        ingress():wailsReportIntegrity(payload, requestId)
    end, 15000)

    if not result.ok then
        logWarn('integrity check failed to complete: ' .. tostring(result.error or 'unknown error'))
        lockProtectionGate('resource integrity could not be verified')
    elseif result.data and result.data.verified == false then
        if result.data.exempt == true then
            logDev('integrity mismatch allowed for admin-owned development license')
            integrityBaseline = nil
            resourceIntegrityReady = true
            openProtectionGate()
        else
            logWarn('integrity check: mismatch reported, license flagged by Panel')
            lockProtectionGate('resource integrity mismatch')
        end
    elseif not result.data or result.data.verified ~= true then
        lockProtectionGate('resource integrity returned an invalid acknowledgement')
    else
        integrityBaseline = currentContents
        resourceIntegrityReady = true
        openProtectionGate()
    end
end

-- Pulls the license's ban list from the Panel (the getBans path) and rebuilds the local
-- identifier→reason cache checked at playerConnecting. Requires an open ingress socket; a failed
-- refresh keeps the previous cache rather than wiping it (fail-safe: never accidentally un-ban
-- everyone because one round-trip failed).
refreshBanList = function()
    if not ingress():wailsIsConnected() then
        lockProtectionGate('license server connection lost')
        return false
    end

    local result = callIngress(function(requestId)
        ingress():wailsFetchBans(requestId)
    end, 12000)

    if not result.ok or type(result.data) ~= 'table' then
        logDev('ban list refresh failed: ' .. tostring(result.error or 'no data'))
        banRefreshFailures = banRefreshFailures + 1
        if banRefreshFailures >= 3 then
            lockProtectionGate('ban list could not be refreshed repeatedly')
        end
        return false
    end

    local set = {}
    local count = 0
    for _, ban in ipairs(result.data) do
        local reason = ban.reason or 'Banned'
        if type(ban.identifiers) == 'table' then
            for _, id in ipairs(ban.identifiers) do
                if type(id.value) == 'string' then
                    set[id.value] = reason
                    count = count + 1
                end
            end
        end
        if type(ban.playerLicense) == 'string' then
            set[ban.playerLicense] = reason
        end
    end

    for id, reason in pairs(unpersistedBannedIdentifiers) do
        if set[id] then
            -- A later retry/Panel write now contains it; normal Panel unban semantics can take over.
            unpersistedBannedIdentifiers[id] = nil
        else
            set[id] = reason
        end
    end
    bannedIdentifiers = set
    banListLoaded = true
    banRefreshFailures = 0
    openProtectionGate()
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

    -- Must land before connect() below, since ingress.js starts emitting wails:internal:result /
    -- wails:push:* the moment it has anything to report — see INTERNAL_CAPABILITY's own comment.
    -- Unlike the log-mode toggle above, a silent failure HERE is fatal to the whole boot sequence
    -- (every callIngress() result would fail the capability check) — so this one logs loudly.
    local capabilityOk, capabilityResult = pcall(function()
        return ingress():wailsInitializeInternalCapability()
    end)
    if not capabilityOk or type(capabilityResult) ~= 'string' or #capabilityResult ~= 32 then
        logWarn('failed to initialise the immutable ingress bridge capability: ' .. tostring(capabilityResult))
        lockProtectionGate('internal Lua/JS bridge could not be initialised')
        return
    end
    INTERNAL_CAPABILITY = capabilityResult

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

-- A customer resource that passed the signed backend comparison can still be modified on disk
-- while the FXServer stays up. Compare against the verified in-memory baseline locally so newly
-- connecting clients never receive a post-boot replacement unnoticed. Admin/dev exemptions do
-- not install a baseline, preserving the intended live-development workflow.
CreateThread(function()
    while true do
        Wait(30000)
        if integrityBaseline and resourceIntegrityReady then
            for path, expected in pairs(integrityBaseline) do
                if LoadResourceFile(resourceName, path) ~= expected then
                    integrityBaseline = nil
                    resourceIntegrityReady = false
                    lockProtectionGate('verified resource files changed on disk at runtime: ' .. path)
                    break
                end
            end
        end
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
-- Client liveness watchdog — defense-in-depth against a client that stops sending anything at all
-- (resource stopped, Lua environment crashed/frozen) while staying connected to the server. This
-- is deliberately NOT a ban path: silence alone is too weak for a permanent punishment. It warns
-- after 30s and disconnects (without banning) after 60s, because a client with the protection
-- resource stopped cannot remain on a server that claims to be fail-closed.
-- ---------------------------------------------------------------------------
local CLIENT_LIVENESS_CHECK_INTERVAL_MS = 10000
local CLIENT_LIVENESS_TIMEOUT_MS = 30000 -- generous margin over the ~1000ms reportLiveState cadence
local CLIENT_LIVENESS_DROP_MS = 60000 -- silence is not a ban, but an unprotected client cannot remain connected
local clientLivenessWarned = {} -- [src] = true once warned, so it's not re-logged every check while still stale

CreateThread(function()
    while true do
        Wait(CLIENT_LIVENESS_CHECK_INTERVAL_MS)
        local now = GetGameTimer()
        for src in pairs(sessionTokens) do
            local lastSeen = lastClientActivity[src]
            local staleFor = lastSeen and (now - lastSeen) or (CLIENT_LIVENESS_DROP_MS + 1)
            if staleFor > CLIENT_LIVENESS_TIMEOUT_MS then
                if not clientLivenessWarned[src] then
                    clientLivenessWarned[src] = true
                    local playerName = GetPlayerName(src) or ('#' .. tostring(src))
                    logWarn(('client liveness lost for %s (%s): no reportLiveState for over %dms')
                        :format(playerName, tostring(src), CLIENT_LIVENESS_TIMEOUT_MS))
                    local encodeOk, logsJson = pcall(json.encode, {
                        {
                            severity = 'warning',
                            category = 'Client-Liveness',
                            message = ('No anticheat activity from %s for over %ds — client resource may be stopped or crashed.')
                                :format(playerName, math.floor(CLIENT_LIVENESS_TIMEOUT_MS / 1000)),
                        },
                    })
                    if encodeOk then
                        local result = callIngress(function(p, requestId)
                            ingress():wailsReportLogs(p, requestId)
                        end, 10000, logsJson)
                        if not result.ok then
                            logDev('liveness log report failed: ' .. tostring(result.error or 'unknown error'))
                        end
                    end
                end
                if staleFor > CLIENT_LIVENESS_DROP_MS and GetPlayerName(src) ~= nil then
                    DropPlayer(src, '[Wails Anticheat] Client protection stopped responding. Please reconnect.')
                end
            else
                clientLivenessWarned[src] = nil -- recovered — allow a future stall to warn again
            end
        end
    end
end)

-- ---------------------------------------------------------------------------
-- Session tokens (client must echo this back on every authenticated report/signaling event — cheap
-- protection against a client directly firing forged protocol events; the real
-- security boundary is still server-side validation before punishing anyone)
-- ---------------------------------------------------------------------------

sendClientInit = function(src, rotateToken)
    if not src or GetPlayerName(src) == nil then return end
    local token = sessionTokens[src]
    if rotateToken or not token then
        token = generateToken()
        if not token then
            lockProtectionGate('secure player session-token generation failed')
            if GetPlayerName(src) ~= nil then
                DropPlayer(src, '[Wails Anticheat] Server protection could not create a secure session. Please reconnect shortly.')
            end
            return
        end
        sessionTokens[src] = token
        lastClientActivity[src] = GetGameTimer()
    end
    TriggerClientEvent('wails:init', src, token, detectionConfig)
end

-- Defensive fallback for runtimes that schedule the boot CreateThread unusually early: if the
-- gate managed to open before the forward-declared function above was assigned, initialize only
-- the still-tokenless existing players now.
if protectionGateOpen then
    for _, playerId in ipairs(GetPlayers()) do
        local src = tonumber(playerId)
        if src and not sessionTokens[src] then sendClientInit(src, false) end
    end
end

-- Ban enforcement at the door: reject a connecting player whose any identifier is in the cached
-- ban set, so a banned player can't simply rejoin. Uses the FiveM deferral flow (defer → Wait(0)
-- → done). The cache is primed at boot and refreshed periodically; in the brief window before the
-- first successful refresh it is empty (fail-open) — acceptable, the server-authoritative Panel
-- record is the source of truth and the window is seconds.
AddEventHandler('playerConnecting', function(name, setKickReason, deferrals)
    local src = source
    nextConnectionGeneration = nextConnectionGeneration + 1
    connectionGeneration[src] = nextConnectionGeneration
    bootstrapWindowUntil[src] = GetGameTimer() + 15000
    deferrals.defer()
    Wait(0)

    if not protectionGateOpen or not ingress():wailsIsConnected() then
        deferrals.done('[Wails Anticheat] This server is temporarily unavailable because its protection service cannot be verified. Please try again shortly.')
        return
    end

    for _, id in ipairs(GetPlayerIdentifiers(src)) do
        local pending = pendingBanIdentifiers[id]
        local reason = bannedIdentifiers[id] or (pending and pending.reason)
        if reason then
            deferrals.done(('[Wails Anticheat] You are banned from this server.\nReason: %s'):format(reason))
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
AddEventHandler('playerJoining', function()
    local src = source
    if protectionGateOpen and ingress():wailsIsConnected() then
        sendClientInit(src, true)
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
    if not allowRequest(src, 'init') then return end
    if protectionGateOpen and ingress():wailsIsConnected() then
        -- Re-send, never rotate: requestInit is client-triggered and otherwise becomes a cheap
        -- token-desynchronisation primitive against the caller's own reporting channel.
        sendClientInit(src, false)
    else
        DropPlayer(src, '[Wails Anticheat] Server protection is temporarily unavailable. Please reconnect shortly.')
    end
end)

AddEventHandler('playerDropped', function()
    local src = source
    sessionTokens[src] = nil
    clientLiveState[src] = nil
    activeWebrtcStreams[src] = nil
    bootstrapWindowUntil[src] = nil
    local pendingCapture = pendingEvidenceCaptures[src]
    pendingEvidenceCaptures[src] = nil
    if pendingCapture then pendingCapture.promise:resolve(nil) end
    banInProgress[src] = nil
    connectionGeneration[src] = nil -- next connection to reuse this src starts with a nil "previous" generation
    lastClientActivity[src] = nil
    clientLivenessWarned[src] = nil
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
    if GetPlayerName(src) == nil then return nil end

    local capture = {
        captureId = ('%d-%d-%d'):format(src, GetGameTimer(), math.random(100000, 999999)),
        promise = promise.new(),
        detectionType = detectionType,
        reason = reason,
    }
    pendingEvidenceCaptures[src] = capture
    TriggerClientEvent('wails:evidence:capture', src, capture.captureId)

    -- Must stay comfortably longer than the finalize phase's own 15000ms ingress timeout (see
    -- wails:evidence:upload's 'finalize' branch) plus room for begin+all chunks to land first —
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

-- Comfortably outside any low bucket numbers a framework/other resource might already use for its
-- own instancing, so ban-pipeline isolation can never collide with that.
local BAN_ROUTING_BUCKET_OFFSET = 100000

--- Moves a player into their own routing bucket for the duration of the ban pipeline (evidence
--- capture, ban confirmation), so they can't interact with or be seen by anyone else while that's
--- in flight. GetPlayerRoutingBucket isn't guaranteed on every FXServer build; if the getter
--- itself fails, 0 (the default bucket) is assumed as the restore target rather than skipping
--- isolation entirely.
local function quarantineIdentifiers(rawIdentifiers, reason)
    for _, id in ipairs(rawIdentifiers) do
        local entry = pendingBanIdentifiers[id]
        if entry then
            entry.count = entry.count + 1
        else
            pendingBanIdentifiers[id] = { count = 1, reason = reason }
        end
    end
end

local function releaseQuarantinedIdentifiers(rawIdentifiers)
    for _, id in ipairs(rawIdentifiers) do
        local entry = pendingBanIdentifiers[id]
        if entry then
            entry.count = entry.count - 1
            if entry.count <= 0 then pendingBanIdentifiers[id] = nil end
        end
    end
end

local function isolatePlayerForBan(src)
    local getOk, currentBucket = pcall(GetPlayerRoutingBucket, src)
    local original = (getOk and type(currentBucket) == 'number') and currentBucket or 0
    pcall(SetPlayerRoutingBucket, src, BAN_ROUTING_BUCKET_OFFSET + src)
    return original
end

--- Restores the player's pre-ban routing bucket. Only meaningful on the paths that abort without
--- dropping the player (ingress unreachable, encode failure, ban report failure) — a dropped
--- player doesn't need it, but the entry is always cleared so this table can't accumulate stale
--- src keys across a long server uptime.
local function restorePlayerRoutingBucket(src, original, generation)
    -- The routing state belongs to one connection, not to a recyclable source id. Never let an
    -- old pipeline move a newer connection that happened to receive the same src.
    if connectionGeneration[src] == generation and original ~= nil and GetPlayerName(src) ~= nil then
        pcall(SetPlayerRoutingBucket, src, original)
    end
end

--- Shared by every path that ends in a ban: resolves the player's identifiers, reports the ban
--- to ingress-api, and drops them on success. `src` is always the real triggering player's
--- server ID (FXServer sets this from the actual network connection — a client cannot spoof it
--- to point at someone else), so this is safe to call without any additional verification.
local function reportAndBanPlayer(src, detectionType, reason, dropIfOffline)
    reason = sanitizeReason(reason) -- single choke point: every ban path is length/UTF-8 clamped here

    -- Dedupe: only one ban pipeline per player at a time. A flood of tamper/detection events (or a
    -- malicious client firing the event directly) must not spawn dozens of parallel round-trips.
    if banInProgress[src] then return end
    banInProgress[src] = true

    -- Snapshot identity + connection identity IMMEDIATELY, before anything that can wait (evidence
    -- capture below can take up to 25s). Reading these only after that wait meant a player who
    -- disconnected mid-wait left GetPlayerName/GetPlayerIdentifiers with nothing to return, and in
    -- principle `src` could already belong to a different, newly-connected player by then.
    local myGeneration = connectionGeneration[src]
    local snapshotRawIdentifiers = GetPlayerIdentifiers(src)
    local snapshotIdentifiers = {}
    for _, id in ipairs(snapshotRawIdentifiers) do
        local idType = id:match('^(%a+):')
        local mapped = idType and IDENTIFIER_TYPE_MAP[idType]
        if mapped then
            table.insert(snapshotIdentifiers, { type = mapped, value = id })
        end
    end
    local snapshotLicense = GetPlayerIdentifierByType(src, 'license') or ('unknown:' .. src)
    local snapshotName = GetPlayerName(src) or ('#' .. src)

    quarantineIdentifiers(snapshotRawIdentifiers, reason)
    local quarantineActive = true
    local function releaseQuarantine()
        if not quarantineActive then return end
        quarantineActive = false
        releaseQuarantinedIdentifiers(snapshotRawIdentifiers)
    end

    local function enforceLocalBan(unpersisted)
        for _, id in ipairs(snapshotRawIdentifiers) do
            bannedIdentifiers[id] = reason
            if unpersisted then unpersistedBannedIdentifiers[id] = reason end
        end
        releaseQuarantine()
    end

    -- Isolate into a solo routing bucket for the rest of the pipeline — see isolatePlayerForBan.
    local originalRoutingBucket = isolatePlayerForBan(src)

    --- Drops `src`, but only if the connection that triggered this ban is still the one behind
    --- that server ID — see connectionGeneration above for why that can no longer be assumed once
    --- a wait (evidence capture) has happened in between.
    local function dropIfStillSameConnection()
        if connectionGeneration[src] ~= myGeneration then
            logDev(('skipped DropPlayer for %s: connection generation changed since ban started (was %s, now %s)')
                :format(tostring(src), tostring(myGeneration), tostring(connectionGeneration[src])))
            return
        end
        DropPlayer(src, ('Wails Anticheat: %s'):format(reason))
    end

    local function dropConnectionsMatchingSnapshot()
        local wanted = {}
        for _, id in ipairs(snapshotRawIdentifiers) do wanted[id] = true end
        for _, playerId in ipairs(GetPlayers()) do
            local candidate = tonumber(playerId)
            if candidate then
                for _, id in ipairs(GetPlayerIdentifiers(candidate)) do
                    if wanted[id] then
                        DropPlayer(candidate, ('Wails Anticheat: %s'):format(reason))
                        break
                    end
                end
            end
        end
    end

    if not ingress():wailsIsConnected() then
        -- Guaranteed-ban signals (tamper/bootstrap) still remove the player even when the ban
        -- record can't be stored, so a compromised client is never left connected and unmonitored.
        if dropIfOffline then
            enforceLocalBan(true)
            dropIfStillSameConnection()
        else
            releaseQuarantine()
            restorePlayerRoutingBucket(src, originalRoutingBucket, myGeneration)
        end
        banInProgress[src] = nil
        return
    end

    -- A missing/failed clip is intentionally non-fatal: the original detection and ban pipeline
    -- remains authoritative, evidence simply gives staff extra context for manual review. The two
    -- bootstrap/tamper paths are deliberately exempt: those are guaranteed-ban signals and must
    -- disconnect immediately instead of waiting for an optional client-side upload.
    local evidence = nil
    if detectionType ~= 'AntiCheatTamper' then
        evidence = requestBanEvidence(src, detectionType, reason)
    end

    local encodeOk, payload = pcall(json.encode, {
        playerLicense = snapshotLicense,
        playerName = snapshotName,
        identifiers = snapshotIdentifiers,
        reason = reason,
        detectionType = detectionType,
        ruleVersion = WAILS_VERSION,
        evidenceUrl = evidence and evidence.evidenceUrl or nil,
        evidenceHash = evidence and evidence.evidenceHash or nil,
    })

    if not encodeOk then
        logDev('failed to encode ban payload for ' .. tostring(src) .. ': ' .. tostring(payload))
        if dropIfOffline then
            enforceLocalBan(true)
            dropIfStillSameConnection()
        else
            releaseQuarantine()
            restorePlayerRoutingBucket(src, originalRoutingBucket, myGeneration)
        end
        banInProgress[src] = nil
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
        -- try to reconnect before the next periodic ban-list refresh. Keyed off the snapshot taken
        -- at the top of this function, not a fresh GetPlayerIdentifiers(src) call that could by now
        -- return nothing (player gone) or identifiers belonging to a different, newer connection.
        enforceLocalBan(false)
        log(('^1BANNED^7 %s ^8|^7 %s'):format(snapshotName, reason))
        dropConnectionsMatchingSnapshot()
        -- banInProgress stays set; playerDropped clears it once the drop lands.
    else
        logDev('failed to report ban to ingress-api: ' .. tostring(result.error or 'unknown error'))
        if dropIfOffline then
            enforceLocalBan(true)
            dropIfStillSameConnection()
        else
            releaseQuarantine()
            restorePlayerRoutingBucket(src, originalRoutingBucket, myGeneration)
        end
        banInProgress[src] = nil -- allow a later signal to retry
    end
end

--- A detectionType is "known" iff the Panel-delivered config (the authoritative source, also
--- echoed to the client at wails:init) contains it. This replaces a second hardcoded copy of the
--- toggle list, whose drift would turn a newly-added Panel type into a false-positive tamper ban.
local function isKnownDetectionType(detectionType)
    return type(detectionType) == 'string' and detectionConfig[detectionType] ~= nil
end

-- Extension point for server-authoritative corroboration BEFORE a client-reported detection turns
-- into a ban. Per CLAUDE.md Regel Nr. 2 (Claude builds infrastructure, not detection logic), this
-- intentionally ships without detection implementations. A type does NOT pass until the user
-- registers a real validator here. Without this fail-closed contract, wails:reportDetection only
-- ever validates the
-- PROTOCOL (token, rate limit, known detectionType), never the underlying claim — a client-side
-- detection engine can always be tricked or bypassed, so a same-environment cheat could otherwise
-- ban an innocent player just by forging a plausible-looking report through a compromised client.
-- Server-side corroboration against Wails.GetTrustedPlayerState() (this file's own OneSync-backed
-- reads, already exported for exactly this) is the kind of check that belongs in a real validator.
--
-- Wails.DetectionValidators[detectionType] = function(src, reason) -> boolean
-- Return true to let the ban through unchanged. Missing/false/error all reject the client claim;
-- validator failures must never turn an uncorroborated client assertion into a ban.
Wails.DetectionValidators = Wails.DetectionValidators or {}

local function isDetectionCorroborated(src, detectionType, reason)
    local validator = Wails.DetectionValidators[detectionType]
    if type(validator) ~= 'function' then
        logDev(('detection %s rejected: no server validator registered'):format(tostring(detectionType)))
        return false
    end
    local ok, result = pcall(validator, src, reason)
    if not ok then
        logDev(('detection validator for %s errored, failing closed: %s'):format(tostring(detectionType), tostring(result)))
        return false
    end
    return result == true
end

RegisterServerEvent('wails:reportDetection')
AddEventHandler('wails:reportDetection', function(token, detectionType, reason)
    local src = source

    if not hasValidSession(src, token, 'wails:reportDetection') then return end

    if not allowRequest(src, 'detection') then
        logDev('rate-limited detection report from ' .. src)
        return
    end

    if not isKnownDetectionType(detectionType) then
        -- Can't classify against an empty config (pre-connect, or a server with no detections
        -- configured) — do NOT ban on that, it would be a false positive during the startup window.
        if next(detectionConfig) == nil then
            logDev('ignoring detection report from ' .. src .. ': no detection config loaded yet')
            return
        end

        -- Config IS loaded and this type isn't in it: a valid token was used to report a type the
        -- legit client would never send — forged protocol. Ban via the server-generated
        -- AntiCheatTamper path; the forged detectionType goes into the reason but is clamped by
        -- sanitizeReason inside reportAndBanPlayer, so it can't blow up length or smuggle a blob.
        logDev('banning ' .. src .. ': forged detection report, unknown detectionType ' .. tostring(detectionType))
        reportAndBanPlayer(
            src,
            'AntiCheatTamper',
            ('Forged detection report: unknown detectionType "%s" sent with a valid session token'):format(tostring(detectionType)),
            true
        )
        return
    end

    if not isDetectionCorroborated(src, detectionType, reason) then
        logDev(('detection report from %s rejected by validator: %s'):format(src, tostring(detectionType)))
        return
    end

    reportAndBanPlayer(src, detectionType, reason)
end)

-- Fired by the client invoker block when the core Lua environment (setmetatable/pairs/etc.) is
-- already not behaving like real functions at the very first tick — i.e. something tampered
-- with this client's Lua environment before our own native invoker could even initialize.
-- This necessarily fires before a session token exists. It is therefore accepted only during a
-- short server-created bootstrap window and only for the exact primitive allowlist below; once
-- wails:init has issued a token, the unauthenticated channel closes permanently for that connection.
local BOOTSTRAP_PRIMITIVES = {
    setmetatable = true,
    pairs = true,
    next = true,
    rawget = true,
    rawset = true,
    type = true,
    ipairs = true,
    pcall = true,
    tostring = true,
    TriggerServerEvent = true,
}

RegisterServerEvent('wails:bootstrapCompromised')
AddEventHandler('wails:bootstrapCompromised', function(primitiveName)
    local src = source
    local deadline = bootstrapWindowUntil[src]
    if sessionTokens[src] ~= nil
        or not deadline
        or GetGameTimer() > deadline
        or type(primitiveName) ~= 'string'
        or not BOOTSTRAP_PRIMITIVES[primitiveName] then
        logDev(('rejected out-of-window/invalid bootstrap signal from %s'):format(tostring(src)))
        return
    end
    -- No rate-limit gate: this is a guaranteed-ban signal and must never be droppable. Flood
    -- protection is reportAndBanPlayer's per-src banInProgress dedupe instead.
    -- dropIfOffline=true — so a compromised client is removed even if the ingress socket is momentarily down.
    logDev('bootstrap compromise reported by ' .. src .. ': ' .. tostring(primitiveName))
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
-- attempt is high-signal on its own. Before wails:init it is restricted to the same short bootstrap
-- window; afterwards it must carry the player's bearer token. The client side throttles these (5s
-- per context|key) so this handler won't be flooded by a tight mutation loop.
local NATIVE_TAMPER_CONTEXTS = {
    ['table-member'] = true,
    ['wails-native-slot'] = true,
    native = true,
    ['global-slot'] = true,
    ['wails-api-slot'] = true,
    ['frozen-member-shadow'] = true,
    ['wails-init'] = true,
    ['network-event'] = true,
}

RegisterServerEvent('wails:nativeTampered')
AddEventHandler('wails:nativeTampered', function(context, key, token)
    local src = source
    if type(context) ~= 'string' or not NATIVE_TAMPER_CONTEXTS[context]
        or type(key) ~= 'string' or #key < 1 or #key > 160 then return end
    if sessionTokens[src] ~= nil then
        if not hasValidSession(src, token, 'wails:nativeTampered') then return end
    else
        local deadline = bootstrapWindowUntil[src]
        if not deadline or GetGameTimer() > deadline then return end
    end
    -- No rate-limit gate (guaranteed-ban signal, see bootstrapCompromised). The client already
    -- throttles these 5s per context|key, and banInProgress dedupes the rest; the client-supplied
    -- context/key are clamped by sanitizeReason inside reportAndBanPlayer.
    logDev(('native tamper reported by %s: %s "%s"'):format(tostring(src), tostring(context), tostring(key)))
    reportAndBanPlayer(
        src,
        'AntiCheatTamper',
        ('Attempted in-place overwrite of a frozen native/library member (%s: %s) after snapshot'):format(
            tostring(context),
            tostring(key)
        ),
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

-- ---------------------------------------------------------------------------
-- Exports for detections/other resources that want to log without banning
-- ---------------------------------------------------------------------------
exports('WailsLog', function(severity, category, message, playerName)
    if not ingress():wailsIsConnected() then return end

    local logsJson = json.encode({
        {
            severity = severity,
            category = category,
            message = message,
            playerName = playerName,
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
    end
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

-- Panel-only view model. Some OneSync builds omit speed/ammo/model reads, so the live dashboard may
-- use the authenticated client's bounded display snapshot as a fallback. This function must never
-- be consumed by detections or ban decisions.
local function readPlayerState(playerId)
    local state = readTrustedPlayerState(playerId)
    if not state then return nil end

    -- Fallback means fallback: only fill a field the trusted OneSync read above left nil (couldn't
    -- provide it on this build), never overwrite a value OneSync DID provide with the unauthenticated
    -- client's own claim about itself — previously this applied clientState unconditionally whenever
    -- present, silently replacing a trustworthy reading with a spoofable one on every build where
    -- OneSync actually works, which is the majority case this fallback isn't even needed for.
    local clientState = clientLiveState[tonumber(playerId)]
    if clientState then
        if state.speed == nil and clientState.speed ~= nil then state.speed = clientState.speed end
        if state.weapon == nil and clientState.weapon ~= nil then state.weapon = clientState.weapon end
        if state.ammo == nil and clientState.ammo ~= nil then state.ammo = clientState.ammo end
        if state.vehicle == nil and clientState.vehicle ~= nil then
            state.vehicle = clientState.vehicle ~= false and clientState.vehicle or nil
        end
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

    local result = Wails.CallIngress(
        function(playersJson, requestId)
            Wails.Ingress():wailsSyncLiveState(playersJson, requestId)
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
        if Wails.Ingress and Wails.Ingress():wailsIsConnected() then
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

-- Generous ceiling for a single client->server JSON payload — comfortably above every legitimate
-- shape that flows through this function (evidence chunks are ~4KB raw / ~5.3KB base64 + envelope,
-- see EVIDENCE_UPLOAD_CHUNK_BYTES in Wails/web/ui.js; native-watch's largest report is ~100 small
-- entries; WebRTC SDP/ICE signaling is normally low single-digit KB). Rejecting oversized input
-- BEFORE json.decode bounds the parse cost itself, not just what happens after — a raw string size
-- check is O(1), decode is not. Previously there was no cap here at all; the only thing standing
-- between a client and an arbitrarily large decode was whatever limit FXServer's own event
-- transport happens to enforce, which this file doesn't control and shouldn't rely on alone.
local MAX_CLIENT_PAYLOAD_BYTES = 65536

-- Safe JSON decode for all downstream/client payloads: json.decode succeeds on scalars too
-- (e.g. '5' / 'true' / 'null'), so a subsequent field index like data.streamId would raise
-- "attempt to index a number value". Return nil unless the payload decodes to a table.
local function decodeJsonTable(payloadJson)
    if type(payloadJson) ~= 'string' or #payloadJson > MAX_CLIENT_PAYLOAD_BYTES then return nil end
    local ok, data = pcall(json.decode, payloadJson)
    if not ok or type(data) ~= 'table' then return nil end
    return data
end

-- NUI -> client -> server evidence relay. Every phase must match a capture the server itself
-- initiated for this exact source; a client can never upload arbitrary evidence for another
-- player or attach a clip to a ban of its choosing.
RegisterServerEvent('wails:evidence:upload')
AddEventHandler('wails:evidence:upload', function(token, evidenceJson)
    local src = source

    -- Diagnostic only (temporary, DEV is currently true): every previous early-return in this
    -- handler failed completely silently (no log on either side) - client.lua's NUI callback acks
    -- the browser immediately after firing TriggerServerEvent, regardless of whether THIS handler
    -- ever runs or what it decides, so a client-side "ack ok" proves nothing about server receipt.
    -- Logging every rejection path here is what actually tells us where a capture is really dying.
    if not hasValidSession(src, token, 'wails:evidence:upload') then return end
    if not allowRequest(src, 'evidence') then
        logDev('evidence upload REJECTED src=' .. tostring(src) .. ': rate limited')
        return
    end

    local data = decodeJsonTable(evidenceJson)
    if not data then
        logDev('evidence upload REJECTED src=' .. tostring(src) .. ': JSON decode failed')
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
        data.phase == 'chunk' and (' chunkIndex=' .. tostring(data.chunkIndex) .. ' base64Len=' .. tostring(data.chunkBase64 and #data.chunkBase64)) or ''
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
        -- ui.js's EVIDENCE_UPLOAD_CHUNK_BYTES (4KB raw) base64-encodes to ~5464 chars max; 8000
        -- leaves margin without going anywhere near FXServer's reliable-event ceiling again.
        if type(data.chunkBase64) ~= 'string' or #data.chunkBase64 == 0 or #data.chunkBase64 > 8000 then
            logDev('evidence upload REJECTED src=' .. tostring(src) .. ': chunk phase invalid chunkBase64 length ' .. tostring(data.chunkBase64 and #data.chunkBase64))
            return
        end
        local payload = json.encode({ captureId = capture.captureId, chunkIndex = data.chunkIndex, chunkBase64 = data.chunkBase64 })
        local ok, deliveredOrErr = pcall(function() return ingress():wailsEvidenceChunk(payload) end)
        if not ok then
            logDev('evidence upload chunk ' .. tostring(data.chunkIndex) .. ' THREW src=' .. tostring(src) .. ': ' .. tostring(deliveredOrErr))
        elseif deliveredOrErr == false then
            logDev('evidence upload chunk ' .. tostring(data.chunkIndex) .. ' NOT SENT src=' .. tostring(src) .. ': ingress WebSocket not connected')
        end
    elseif data.phase == 'finalize' then
        -- 8MB max clip / 4KB chunks = 2048 chunks max (see EVIDENCE_MAX_UPLOAD_BYTES/
        -- EVIDENCE_UPLOAD_CHUNK_BYTES in ui.js); 2100 leaves a small margin.
        if type(data.totalChunks) ~= 'number' or data.totalChunks < 0 or data.totalChunks > 2100 then
            logDev('evidence upload REJECTED src=' .. tostring(src) .. ': finalize phase invalid totalChunks ' .. tostring(data.totalChunks))
            return
        end
        -- The screenshot is a single downscaled 160x90 WebP thumbnail at quality 0.65 (ui.js's
        -- canvasScreenshotBase64) - the original full-capture-resolution screenshot (and the
        -- 550000/30000 ceilings that used to gate it) turned out to still be large enough,
        -- bundled with totalChunks/mimeType/captureId in the same finalize event, to silently hit
        -- the identical reliable-network-event overflow the chunk-size fix addressed: this is
        -- what was actually breaking every capture even after chunking worked, since a dropped
        -- finalize event is invisible to the client (client.lua's NUI callback acks success
        -- unconditionally) and leaves no server-side trace either (the event never arrives to be
        -- logged or rejected). 8000 matches the video chunk ceiling - real margin over a 160x90
        -- thumbnail's realistic size, nowhere near the old, still-dangerous 30000/550000.
        if type(data.screenshotBase64) ~= 'string' or #data.screenshotBase64 > 8000 then
            logDev('evidence upload REJECTED src=' .. tostring(src) .. ': finalize phase invalid screenshotBase64 length ' .. tostring(data.screenshotBase64 and #data.screenshotBase64))
            return
        end
        local payload = json.encode({
            captureId = capture.captureId,
            totalChunks = math.floor(data.totalChunks),
            screenshotBase64 = data.screenshotBase64,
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
end)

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
    return state
end

-- Client telemetry is display-only and separately rate-limited. It is never a trusted input for
-- detections or bans; it only fills live-card fields that some OneSync server builds cannot read.
RegisterServerEvent('wails:reportLiveState')
AddEventHandler('wails:reportLiveState', function(token, stateJson)
    local src = source
    if not hasValidSession(src, token, 'wails:reportLiveState') then return end
    if not allowRequest(src, 'livestate') then return end
    local state = sanitizeClientLiveState(decodeJsonTable(stateJson))
    if state then
        clientLiveState[src] = state
        -- Only a schema-valid report is proof of life. Previously any junk string carrying the
        -- public token refreshed liveness before decode/validation and could keep a dead client
        -- marked healthy indefinitely.
        lastClientActivity[src] = GetGameTimer()
    end
end)

local WEBRTC_MAX_STREAMS_PER_PLAYER = 3
local WEBRTC_STREAM_TTL_SECONDS = 6 * 60 * 60
local WEBRTC_MAX_SDP_BYTES = 60000
local WEBRTC_MAX_CANDIDATE_BYTES = 8192
local WEBRTC_CLIENT_EVENT_TYPES = {
    answer = true,
    ice_candidate = true,
    stream_started = true,
    stream_stopped = true,
    stream_error = true,
}

local function isWebrtcStreamId(value)
    return type(value) == 'string'
        and #value == 36
        and value:match('^%x%x%x%x%x%x%x%x%-%x%x%x%x%-%x%x%x%x%-%x%x%x%x%-%x%x%x%x%x%x%x%x%x%x%x%x$') ~= nil
end

local function isIntegerInRange(value, minimum, maximum)
    return type(value) == 'number' and value % 1 == 0 and value >= minimum and value <= maximum
end

local function decodeWebrtcPush(payloadJson)
    local data = decodeJsonTable(payloadJson)
    if not data
        or not isIntegerInRange(data.playerId, 1, 65535)
        or not isWebrtcStreamId(data.streamId)
        or GetPlayerName(data.playerId) == nil then
        return nil
    end
    return data
end

local function encodeAndRelayWebrtc(playerId, clientEventName, data)
    local ok, encoded = pcall(json.encode, data)
    if not ok or type(encoded) ~= 'string' or #encoded > MAX_CLIENT_PAYLOAD_BYTES then
        logDev(('webrtc: refused oversized/invalid payload for %s'):format(clientEventName))
        return false
    end
    TriggerClientEvent(clientEventName, playerId, encoded)
    return true
end

local function getWebrtcStream(playerId, streamId)
    local streams = activeWebrtcStreams[playerId]
    local stream = streams and streams[streamId]
    if not stream then return nil end
    if stream.connectionGeneration ~= connectionGeneration[playerId]
        or (os.time() - stream.createdAt) > WEBRTC_STREAM_TTL_SECONDS then
        streams[streamId] = nil
        if next(streams) == nil then activeWebrtcStreams[playerId] = nil end
        return nil
    end
    return stream
end

local function removeWebrtcStream(playerId, streamId)
    local streams = activeWebrtcStreams[playerId]
    if not streams then return end
    streams[streamId] = nil
    if next(streams) == nil then activeWebrtcStreams[playerId] = nil end
end

local function sanitizeIceCandidate(candidate)
    if type(candidate) ~= 'table'
        or type(candidate.candidate) ~= 'string'
        or #candidate.candidate > WEBRTC_MAX_CANDIDATE_BYTES then return nil end
    if candidate.sdpMid ~= nil and (type(candidate.sdpMid) ~= 'string' or #candidate.sdpMid > 256) then return nil end
    if candidate.sdpMLineIndex ~= nil and not isIntegerInRange(candidate.sdpMLineIndex, 0, 65535) then return nil end
    if candidate.usernameFragment ~= nil
        and (type(candidate.usernameFragment) ~= 'string' or #candidate.usernameFragment > 256) then return nil end
    return {
        candidate = candidate.candidate,
        sdpMid = candidate.sdpMid,
        sdpMLineIndex = candidate.sdpMLineIndex,
        usernameFragment = candidate.usernameFragment,
    }
end

AddEventHandler('wails:push:webrtc:start_stream_request', function(payloadJson, capability)
    if not isTrustedInternalCall(capability) then return end
    local data = decodeWebrtcPush(payloadJson)
    if not data or (data.iceServers ~= nil and type(data.iceServers) ~= 'table') then return end

    local streams = activeWebrtcStreams[data.playerId]
    if not streams then
        streams = {}
        activeWebrtcStreams[data.playerId] = streams
    end
    if not streams[data.streamId] then
        local count = 0
        for _ in pairs(streams) do count = count + 1 end
        if count >= WEBRTC_MAX_STREAMS_PER_PLAYER then
            logDev(('webrtc: refused stream %s for %s: concurrent stream limit reached')
                :format(data.streamId, tostring(data.playerId)))
            return
        end
        streams[data.streamId] = {
            connectionGeneration = connectionGeneration[data.playerId],
            createdAt = os.time(),
            phase = 'requested',
        }
    end

    encodeAndRelayWebrtc(data.playerId, 'wails:webrtc:startStream', {
        streamId = data.streamId,
        iceServers = data.iceServers,
    })
end)

AddEventHandler('wails:push:webrtc:offer', function(payloadJson, capability)
    if not isTrustedInternalCall(capability) then return end
    local data = decodeWebrtcPush(payloadJson)
    if not data or type(data.offer) ~= 'table' or data.offer.type ~= 'offer'
        or type(data.offer.sdp) ~= 'string' or #data.offer.sdp > WEBRTC_MAX_SDP_BYTES then return end
    local stream = getWebrtcStream(data.playerId, data.streamId)
    if not stream then return end
    stream.phase = 'offer_sent'
    encodeAndRelayWebrtc(data.playerId, 'wails:webrtc:offer', {
        streamId = data.streamId,
        offer = { type = 'offer', sdp = data.offer.sdp },
    })
end)

AddEventHandler('wails:push:webrtc:ice_candidate_remote', function(payloadJson, capability)
    if not isTrustedInternalCall(capability) then return end
    local data = decodeWebrtcPush(payloadJson)
    if not data or not getWebrtcStream(data.playerId, data.streamId) then return end
    local candidate = sanitizeIceCandidate(data.candidate)
    if not candidate then return end
    encodeAndRelayWebrtc(data.playerId, 'wails:webrtc:iceCandidate', {
        streamId = data.streamId,
        candidate = candidate,
    })
end)

AddEventHandler('wails:push:webrtc:stop_stream', function(payloadJson, capability)
    if not isTrustedInternalCall(capability) then return end
    local data = decodeWebrtcPush(payloadJson)
    if not data or not getWebrtcStream(data.playerId, data.streamId) then return end
    removeWebrtcStream(data.playerId, data.streamId)
    encodeAndRelayWebrtc(data.playerId, 'wails:webrtc:stopStream', { streamId = data.streamId })
end)

RegisterServerEvent('wails:webrtc:clientEvent')
AddEventHandler('wails:webrtc:clientEvent', function(token, eventType, dataJson)
    local src = source
    if not hasValidSession(src, token, 'wails:webrtc:clientEvent') then return end
    if not allowRequest(src, 'webrtc') then return end
    if type(eventType) ~= 'string' or not WEBRTC_CLIENT_EVENT_TYPES[eventType] then return end

    local data = decodeJsonTable(dataJson)
    if not data or not isWebrtcStreamId(data.streamId) then return end
    local stream = getWebrtcStream(src, data.streamId)
    if not stream then
        logDev(('webrtc: rejected %s from %s for unauthorized stream %s')
            :format(eventType, tostring(src), tostring(data.streamId)))
        return
    end

    local sanitized = { streamId = data.streamId }
    if eventType == 'answer' then
        if type(data.answer) ~= 'table' or data.answer.type ~= 'answer'
            or type(data.answer.sdp) ~= 'string' or #data.answer.sdp > WEBRTC_MAX_SDP_BYTES
            or (stream.phase ~= 'offer_sent' and stream.phase ~= 'answered') then return end
        sanitized.answer = { type = 'answer', sdp = data.answer.sdp }
        stream.phase = 'answered'
    elseif eventType == 'ice_candidate' then
        sanitized.candidate = sanitizeIceCandidate(data.candidate)
        if not sanitized.candidate then return end
    elseif eventType == 'stream_started' then
        stream.phase = stream.phase == 'requested' and 'started' or stream.phase
    elseif eventType == 'stream_stopped' then
        if data.reason ~= nil and (type(data.reason) ~= 'string' or #data.reason > 128) then return end
        sanitized.reason = data.reason
        removeWebrtcStream(src, data.streamId)
    elseif eventType == 'stream_error' then
        if type(data.error) ~= 'string' or #data.error > 256 then return end
        sanitized.error = data.error
        removeWebrtcStream(src, data.streamId)
    end

    local encodeOk, payload = pcall(json.encode, {
        eventType = eventType,
        streamId = data.streamId,
        data = sanitized,
    })
    if not encodeOk or type(payload) ~= 'string' or #payload > MAX_CLIENT_PAYLOAD_BYTES then return end

    local result = Wails.CallIngress(
        function(payloadJson, requestId)
            Wails.Ingress():wailsSyncWebrtcEvent(payloadJson, requestId)
        end,
        10000,
        payload
    )

    if not result.ok then
        logDev(('failed to relay WebRTC client event (%s): %s'):format(tostring(eventType), tostring(result.error or 'unknown error')))
    end
end)

CreateThread(function()
    while true do
        Wait(60000)
        local now = os.time()
        for playerId, streams in pairs(activeWebrtcStreams) do
            for streamId, stream in pairs(streams) do
                if stream.connectionGeneration ~= connectionGeneration[playerId]
                    or (now - stream.createdAt) > WEBRTC_STREAM_TTL_SECONDS then
                    streams[streamId] = nil
                    encodeAndRelayWebrtc(playerId, 'wails:webrtc:stopStream', { streamId = streamId })
                end
            end
            if next(streams) == nil then activeWebrtcStreams[playerId] = nil end
        end
    end
end)

-- Panel-initiated ban of a connected player (dashboard Live-Players tab → downstream push, same
-- generic channel as remote console / WebRTC). The Panel is the trust boundary (owner/admin auth
-- on the route), so this is safe to act on directly. Target is the live player's FXServer server
-- id; it runs through the normal pipeline (Panel ban record + drop + local identifier cache so the
-- player can't rejoin). A stale id (player already left) is a harmless no-op.
AddEventHandler('wails:push:player:ban', function(payloadJson, capability)
    if not isTrustedInternalCall(capability) then return end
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

local NATIVE_WATCH_CHECK_INTERVAL_MS = 500
local NATIVE_WATCH_MISMATCH_THRESHOLD_MS = 1000
-- client.lua's first tick now reports one initial baseline entry per available native (previously
-- silently swallowed locally, never sent — see client.lua's own comment on why that was a gap), so
-- the very first report of a watch session can be as large as the whole NATIVE_WATCH_LIST. Raised
-- from 50 to comfortably clear that (currently ~57 entries) without truncating real cross-check
-- coverage on session start.
local NATIVE_WATCH_MAX_CHANGES_PER_REPORT = 100
local NATIVE_WATCH_MAX_NATIVE_NAME_LEN = 64
local NATIVE_WATCH_MAX_STRING_VALUE_LEN = 128

-- [serverId] = true while a watch session is active for that player.
local nativeWatchActive = {}
-- [serverId] = { [nativeName] = lastReportedValue } — cache of the client's own latest reports,
-- read by the cross-check loop below.
local lastClientReportedValue = {}
-- [serverId] = { [nativeName] = GetGameTimer() timestamp a disagreement was FIRST observed }.
local mismatchSince = {}
-- [serverId] = { [nativeName] = true } once a sustained mismatch has been reported, so it isn't
-- re-reported every check tick — cleared as soon as the values agree again.
local mismatchReported = {}

-- The subset of watched natives this server can ALSO read itself via OneSync (single ped arg,
-- same trust model as readPlayerState). Deliberately small and extensible — only add an entry once
-- you've confirmed the native is genuinely server-readable under OneSync on this build.
local CROSS_CHECK_NATIVES = {
    IsPedInAnyVehicle = function(ped) return IsPedInAnyVehicle(ped, false) end,
    IsPedSwimming = function(ped) return IsPedSwimming(ped) end,
}

local function stopNativeWatch(serverId)
    if nativeWatchActive[serverId] then
        TriggerClientEvent('wails:nativeWatch:setEnabled', serverId, false)
    end
    nativeWatchActive[serverId] = nil
    lastClientReportedValue[serverId] = nil
    mismatchSince[serverId] = nil
    mismatchReported[serverId] = nil
end

local function startNativeWatch(serverId)
    nativeWatchActive[serverId] = true
    lastClientReportedValue[serverId] = {}
    mismatchSince[serverId] = {}
    mismatchReported[serverId] = {}
    TriggerClientEvent('wails:nativeWatch:setEnabled', serverId, true)
end

local function sendNativeWatchReport(serverId, changes)
    if not ingress():wailsIsConnected() then return end
    local payload = json.encode({ serverId = serverId, changes = changes })
    local result = callIngress(function(p, requestId)
        ingress():wailsReportNativeWatch(p, requestId)
    end, 10000, payload)
    if not result.ok then
        logDev('native-watch report failed: ' .. tostring(result.error or 'unknown error'))
    end
end

local function isSimpleScalar(v)
    local t = type(v)
    if t == 'boolean' or t == 'number' or t == 'nil' then return true end
    if t == 'string' then return #v <= NATIVE_WATCH_MAX_STRING_VALUE_LEN end
    return false
end

--- Client-reported change entries are fully client-controlled input on a NEW channel — never
--- trust the shape/size blindly. Caps the array length, restricts `native` to a short plain
--- string, and restricts `from`/`to` to simple JSON scalars (no nested tables/huge strings). Drops
--- individual malformed entries rather than rejecting the whole batch.
local function sanitizeNativeWatchChanges(changes)
    if type(changes) ~= 'table' then return nil end
    local sanitized = {}
    for i, entry in ipairs(changes) do
        if i > NATIVE_WATCH_MAX_CHANGES_PER_REPORT then break end
        if type(entry) == 'table'
            and type(entry.native) == 'string'
            and #entry.native > 0 and #entry.native <= NATIVE_WATCH_MAX_NATIVE_NAME_LEN
            and isSimpleScalar(entry.from)
            and isSimpleScalar(entry.to) and entry.to ~= nil
        then
            table.insert(sanitized, { native = entry.native, from = entry.from, to = entry.to })
        end
    end
    return sanitized
end

-- Panel -> this server: start/stop watching one connected player. `enabled=false` for a player not
-- currently watched, or a stale/disconnected serverId, is a harmless no-op either way.
AddEventHandler('wails:push:player:watchNatives', function(payloadJson, capability)
    if not isTrustedInternalCall(capability) then return end
    local data = decodeJsonTable(payloadJson)
    if not data then return end

    local serverId = tonumber(data.serverId)
    if not serverId then return end

    if data.enabled then
        if GetPlayerName(serverId) == nil then
            logDev('watchNatives: target not connected: ' .. tostring(serverId))
            return
        end
        startNativeWatch(serverId)
        logDev('watchNatives: started for ' .. tostring(serverId))
    else
        stopNativeWatch(serverId)
        logDev('watchNatives: stopped for ' .. tostring(serverId))
    end
end)

-- Client -> this server: periodic batch of native value changes from the watched client's own
-- local loop (see client.lua). Hardened like any other client-triggered event.
RegisterServerEvent('wails:reportNativeWatch')
AddEventHandler('wails:reportNativeWatch', function(token, changesJson)
    local src = source

    if not hasValidSession(src, token, 'wails:reportNativeWatch') then return end
    if not nativeWatchActive[src] then
        -- Not currently being watched (never started, or already stopped/disconnected) — don't
        -- trust a client's own claim about whether it should be reporting.
        logDev('ignoring native-watch report from ' .. src .. ': not currently watched')
        return
    end
    if not allowRequest(src, 'nativewatch') then
        logDev('rate-limited native-watch report from ' .. src)
        return
    end

    local changes = sanitizeNativeWatchChanges(decodeJsonTable(changesJson))
    if not changes or #changes == 0 then
        logDev('native-watch report from ' .. src .. ' had no valid changes after sanitizing')
        return
    end

    local cache = lastClientReportedValue[src]
    if cache then
        for _, entry in ipairs(changes) do
            cache[entry.native] = entry.to
        end
    end

    logDev(('native-watch: relaying %d change(s) from %s'):format(#changes, tostring(src)))
    sendNativeWatchReport(src, changes)
end)

AddEventHandler('playerDropped', function()
    stopNativeWatch(source)
end)

-- Server-authoritative cross-check loop: compares the watched client's latest self-reported value
-- against this server's own OneSync read for the natives in CROSS_CHECK_NATIVES, and reports a
-- sustained (>= NATIVE_WATCH_MISMATCH_THRESHOLD_MS) disagreement exactly once per mismatch episode.
CreateThread(function()
    while true do
        Wait(NATIVE_WATCH_CHECK_INTERVAL_MS)
        for serverId in pairs(nativeWatchActive) do
            local ped = GetPlayerPed(serverId)
            if not ped or ped == 0 or GetPlayerName(serverId) == nil then
                stopNativeWatch(serverId)
            else
                local clientValues = lastClientReportedValue[serverId]
                local now = GetGameTimer()
                for nativeName, serverFn in pairs(CROSS_CHECK_NATIVES) do
                    local clientValue = clientValues and clientValues[nativeName]
                    if clientValue ~= nil then
                        local ok, serverValue = pcall(serverFn, ped)
                        if ok then
                            if clientValue ~= serverValue then
                                mismatchSince[serverId] = mismatchSince[serverId] or {}
                                if not mismatchSince[serverId][nativeName] then
                                    mismatchSince[serverId][nativeName] = now
                                elseif not (mismatchReported[serverId] and mismatchReported[serverId][nativeName]) then
                                    if (now - mismatchSince[serverId][nativeName]) >= NATIVE_WATCH_MISMATCH_THRESHOLD_MS then
                                        mismatchReported[serverId] = mismatchReported[serverId] or {}
                                        mismatchReported[serverId][nativeName] = true
                                        logDev(('native-watch MISMATCH %s for %s: client=%s server=%s'):format(
                                            nativeName, tostring(serverId), tostring(clientValue), tostring(serverValue)
                                        ))
                                        sendNativeWatchReport(serverId, { {
                                            native = nativeName,
                                            from = clientValue,
                                            to = serverValue,
                                            mismatch = true,
                                            mismatchDurationMs = now - mismatchSince[serverId][nativeName],
                                        } })
                                    end
                                end
                            else
                                -- Values agree again — clear tracking so a NEW sustained mismatch
                                -- later is reported as its own episode.
                                if mismatchSince[serverId] then mismatchSince[serverId][nativeName] = nil end
                                if mismatchReported[serverId] then mismatchReported[serverId][nativeName] = nil end
                            end
                        end
                    end
                end
            end
        end
    end
end)

-- ===========================================================================
-- Remote console (ehemals stuff/server/console.lua)
--
-- Executes a command sent from the Panel via FXServer's ExecuteCommand native and reports back
-- a confirmation log entry over the existing log path (Console page). Arrives as a server push
-- (Panel -> FiveM), same generic downstream channel as WebRTC. ExecuteCommand gives no return
-- value / captured stdout, so this reports only that the command ran (or didn't), not its output.
-- ===========================================================================

AddEventHandler('wails:push:console:execute', function(payloadJson, capability)
    -- This handler runs ExecuteCommand() with THIS resource's own ACE permissions
    -- (add_ace resource.Wails command allow, per CLAUDE.md) — without the origin+capability check,
    -- any other resource on the server could TriggerEvent this directly and run arbitrary console
    -- commands as Wails. See isTrustedInternalCall's own comment.
    if not isTrustedInternalCall(capability) then
        logWarn(('wails:push:console:execute rejected: untrusted origin (%s)'):format(tostring(GetInvokingResource())))
        return
    end
    local data = decodeJsonTable(payloadJson)
    if not data or type(data.command) ~= 'string' then
        logDev('console: bad execute payload')
        return
    end

    log(('Remote console: %s'):format(data.command))

    local execOk, execErr = pcall(function()
        ExecuteCommand(data.command)
    end)

    local logsJson = json.encode({
        {
            severity = execOk and 'info' or 'warning',
            category = 'Remote-Konsole',
            message = execOk and ('Command executed: %s'):format(data.command) or
                ('Command failed: %s (%s)'):format(data.command, tostring(execErr)),
        },
    })

    local result = Wails.CallIngress(
        function(payload, requestId)
            Wails.Ingress():wailsReportLogs(payload, requestId)
        end,
        10000,
        logsJson
    )

    if not result.ok then
        logDev('failed to report remote-console log: ' .. tostring(result.error or 'unknown error'))
    end
end)
