
-- ---------------------------------------------------------------------------
-- Auth handshake + WebSocket session (see stuff/server/ingress.js) — reconnects
-- automatically; the heartbeat loop below is what drives reconnect attempts.
-- ---------------------------------------------------------------------------
local hasConnectedBefore = false
local function connect()
    WailsSessionSecurityPrivate.authConfigurationReady = false
    WailsSessionSecurityPrivate.policySynchronized = false
    local resyncGeneration = WailsSessionSecurityPrivate.controlPlaneResyncGeneration
    local reconnecting = hasConnectedBefore
    local result = callIngress(function(version, requestId)
        ingress():wailsConnect(version, requestId)
    end, 12000, WAILS_VERSION)

    if not result.ok then
        local retryAfterMs = tonumber(result.retryAfterMs)
        if retryAfterMs
            and retryAfterMs >= 250
            and retryAfterMs <= 300000
        then
            WailsSessionSecurityPrivate.requestedReconnectDelayMs =
                math.floor(retryAfterMs)
        end
        local hardAuthErrors = {
            protocol_upgrade_required = 'resource authentication protocol is unsupported',
            policy_schema_upgrade_required = 'resource policy schema is unsupported',
            auth_protocol_malformed = 'authenticated control-plane protocol was malformed',
        }
        local hardReason = hardAuthErrors[tostring(result.errorCode or '')]
        if hardReason and not WailsSessionSecurityPrivate.attemptSelfHealUpdate(hardReason) then
            lockProtectionGate(hardReason, true)
        end
        logDev('connect failed: ' .. tostring(result.error or 'unknown error'))
        return false, result
    end
    local socketOk, socketConnected = pcall(function() return ingress():wailsIsConnected() end)
    if WailsSessionSecurityPrivate.controlPlaneResyncGeneration ~= resyncGeneration
        or not socketOk
        or socketConnected ~= true
    then
        pcall(function() ingress():wailsDisconnect('superseded_auth') end)
        return false, { ok = false, error = 'connection_superseded_during_auth' }
    end

    local authenticatedPolicy =
        WailsSessionSecurityPrivate.validatePolicySnapshot(result)
    if not authenticatedPolicy
        or type(result.connectionAttemptId) ~= 'string'
        or #result.connectionAttemptId ~= 24
        or not result.connectionAttemptId:match('^[0-9a-f]+$')
        or result.protocolVersion ~= 4
        or result.policySchemaVersion ~= 1
        or (result.sessionMode ~= 'full' and result.sessionMode ~= 'update_only')
        or (WailsSessionSecurityPrivate.controlPlanePolicyRevision > 0
            and authenticatedPolicy.policyRevision
                < WailsSessionSecurityPrivate.controlPlanePolicyRevision)
    then
        WailsSessionSecurityPrivate.resyncAfterControlPlaneFault(
            'authenticated configuration was malformed'
        )
        return false, { ok = false, error = 'malformed_authenticated_configuration' }
    end

    -- The Panel revision is authoritative and monotone across every policy field. Local client
    -- revisions remain separate because they also preserve in-flight report compatibility.
    if not WailsSessionSecurityPrivate.commitPolicySnapshot(authenticatedPolicy, reconnecting) then
        return false, { ok = false, error = 'npc_population_requirement_failed' }
    end
    WailsSessionSecurityPrivate.controlPlaneSessionMode = result.sessionMode
    WailsSessionSecurityPrivate.authConfigurationReady = true
    WailsSessionSecurityPrivate.policySynchronized = true
    -- Authentication works again, so a later unrelated failure deserves its own single attempt.
    -- Leaving the marker would spend the one restart this build is ever allowed on an old problem.
    if result.sessionMode == 'full' then
        pcall(DeleteResourceKvp, WailsSessionSecurityPrivate.selfHealVersionKvp)
    end
    local readyOk, markedReady = pcall(function()
        return ingress():wailsMarkAuthReady(result.connectionAttemptId)
    end)
    if not readyOk or markedReady ~= true then
        WailsSessionSecurityPrivate.resyncAfterControlPlaneFault(
            'authenticated socket commit acknowledgement failed'
        )
        return false, { ok = false, error = 'auth_commit_ack_failed' }
    end
    if WailsSessionSecurityPrivate.controlPlaneResyncGeneration ~= resyncGeneration
        or not WailsSessionSecurityPrivate.authConfigurationReady
    then
        return false, { ok = false, error = 'connection_superseded_after_auth_commit' }
    end
    -- Every fully committed socket owns a distinct epoch. Long-running ban snapshot/replay work
    -- captures this value so an ACK from a socket that was replaced mid-refresh can never publish
    -- stale admission state into the new authenticated session.
    WailsSessionSecurityPrivate.controlPlaneConnectionEpoch =
        WailsSessionSecurityPrivate.controlPlaneConnectionEpoch + 1
    WailsSessionSecurityPrivate.requestedReconnectDelayMs = 0

    logDev('connected; policy contents were dumped by the accepted snapshot above')
    if not hasConnectedBefore then
        hasConnectedBefore = true
        printConnectedBanner(result.serverName or '?')
    elseif OFFLINE_STATE.interruptionActive and not OFFLINE_STATE.announced then
        logDev('license-server socket restored during brief-interruption window')
    else
        logOk('Trying to reconnect to the license server...')
    end
    return true
end

WailsSessionSecurityPrivate.acceptAuthoritativePolicySnapshot = function(
    snapshot,
    minimumRevision
)
    local policy = WailsSessionSecurityPrivate.validatePolicySnapshot(snapshot)
    if not policy then
        WailsSessionSecurityPrivate.resyncAfterControlPlaneFault(
            'authoritative policy snapshot was malformed'
        )
        return false
    end
    local currentRevision = WailsSessionSecurityPrivate.controlPlanePolicyRevision
    if policy.policyRevision < currentRevision then
        -- Heartbeat and an explicit getPolicy reconciliation can overlap. If another response
        -- advanced the local revision after this request began, its older-but-still-valid ACK is
        -- merely stale and must not tear down the newer session. A reply older than the revision
        -- present at request start is a true backend rollback/protocol fault.
        if type(minimumRevision) == 'number'
            and policy.policyRevision >= minimumRevision
        then
            return true
        end
        WailsSessionSecurityPrivate.resyncAfterControlPlaneFault(
            'authoritative policy revision moved backwards'
        )
        return false
    end
    if policy.policyRevision > currentRevision then
        if not WailsSessionSecurityPrivate.commitPolicySnapshot(policy, true) then return false end
        logDev(
            'authoritative policy reconciled at revision '
                .. tostring(policy.policyRevision)
        )
    end
    WailsSessionSecurityPrivate.policySynchronized = true
    openProtectionGate()
    return true
end

WailsSessionSecurityPrivate.synchronizePolicy = function()
    if WailsSessionSecurityPrivate.policySyncInFlight
        or not WailsSessionSecurityPrivate.authConfigurationReady
    then
        return false
    end
    WailsSessionSecurityPrivate.policySyncInFlight = true
    local resyncGeneration = WailsSessionSecurityPrivate.controlPlaneResyncGeneration
    local minimumRevision = WailsSessionSecurityPrivate.controlPlanePolicyRevision
    local result = callIngress(function(requestId)
        ingress():wailsGetPolicy(requestId)
    end, 12000)
    WailsSessionSecurityPrivate.policySyncInFlight = false

    if WailsSessionSecurityPrivate.controlPlaneResyncGeneration ~= resyncGeneration
        or not WailsSessionSecurityPrivate.authConfigurationReady
    then
        return false
    end
    if not result.ok then
        WailsSessionSecurityPrivate.policySynchronized = false
        enterOfflineModeOrLockGate('authoritative policy reconciliation failed')
        return false
    end
    return WailsSessionSecurityPrivate.acceptAuthoritativePolicySnapshot(
        result.data,
        minimumRevision
    )
end

local function logInitialConnectFailure(failure)
    failure = type(failure) == 'table' and failure or {}
    local errorCode = tostring(failure.errorCode or '')

    if errorCode == 'no_license_for_ip' then
        local detectedIp = tostring(failure.callerIp or 'unknown')
        logWarn('No license is assigned to this server IP. Set this IP on the license in the Wails panel.')
        logWarn(("Detected public IP: %s. "):format(detectedIp))
    elseif errorCode == 'license_banned' then
        logWarn('This server license is suspended. Check the license status in the Wails panel.')
    elseif errorCode == 'license_expired' then
        logWarn('This server license has expired. Renew it in the Wails panel.')
    elseif errorCode == 'rate_limited' then
        local retryAfterMs = tonumber(failure.retryAfterMs) or 15000
        logWarn(('License server rate limit reached; retrying in %.1f seconds.'):format(
            retryAfterMs / 1000
        ))
    elseif errorCode == 'previous_session_active' then
        -- Routine after a restart: the panel still holds the previous boot's socket lease. It
        -- expires on its own, and the reconnect loop below is already retrying, so this must not
        -- read like an outage.
        local retryAfterMs = tonumber(failure.retryAfterMs) or 15000
        logWarn(('The previous session of this server is still closing on the license server; reconnecting in up to %.0f seconds.'):format(
            retryAfterMs / 1000
        ))
    elseif errorCode == 'auth_request_timeout' or errorCode == 'auth_network_error' then
        -- Not an outage: the request never got an answer over this server's own connection.
        logWarn('No answer from the license server yet - the request did not get through from this server. Retrying in the background.')
    elseif errorCode == 'session_rejected' then
        logWarn('The license server rejected this session handshake. A fresh attempt follows automatically.')
    elseif errorCode == 'protocol_upgrade_required'
        or errorCode == 'policy_schema_upgrade_required'
        or errorCode == 'auth_protocol_malformed'
    then
        logWarn('This Wails resource and the license server use incompatible auth protocols. Install the latest signed resource build.')
    else
        logWarn('Could not reach the license server yet — retrying in the background. Details: ' ..
            tostring(failure.error or 'unknown error'))
    end
end

-- Close the ingress socket on the way out. Without this the panel never sees a close for a
-- `restart Wails` or an FXServer shutdown: its socket object stays OPEN, its ownership lease keeps
-- being renewed, and the NEXT boot - which carries a fresh resourceBootId - is refused with
-- `concurrent_boot_active` until the corpse finally times out. That surfaced to the operator as a
-- bare 502 and "license server is unavailable" for up to ~60s after every restart.
-- Registered here rather than next to the drop-players handler at the top of this file because
-- `ingress()` is not in lexical scope up there. Fire-and-forget by design: wailsDisconnect writes
-- the close frame synchronously, and there is no tick left to await a reply on.
AddEventHandler('onResourceStop', function(stoppedResource)
    if stoppedResource ~= resourceName then return end
    trustedPcall(function() ingress():wailsDisconnect('resource_stopping') end)
end)

-- ---------------------------------------------------------------------------
-- Heartbeat (also drives reconnect: if the socket dropped, reconnect first)
-- ---------------------------------------------------------------------------
local function heartbeat()
    if not ingress():wailsIsConnected() then
        enterOfflineModeOrLockGate('license server connection lost')
        if not connect() then return false end
    end
    if not WailsSessionSecurityPrivate.completeBootPreflight() then return false end
    if not WailsSessionSecurityPrivate.ensureSharedInstallerReady() then return false end
    if not protectionGateOpen or OFFLINE_STATE.active then
        -- A failed heartbeat can leave the WebSocket technically open. Require a fresh ban-list
        -- response before reopening player access.
        if not WailsSessionSecurityPrivate.refreshBanListSafely() then return false end
    end

    local players = GetPlayers()
    local minimumPolicyRevision = WailsSessionSecurityPrivate.controlPlanePolicyRevision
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
        return false
    else
        -- A Redis push is an optimization, never the source of truth. Ingress attaches one full,
        -- DB-backed snapshot to every heartbeat ACK, bounding a completely lost publish.
        return WailsSessionSecurityPrivate.acceptAuthoritativePolicySnapshot(
            result.data,
            minimumPolicyRevision
        )
    end
end

-- ---------------------------------------------------------------------------
-- Boot-time self-update (see stuff/server/ingress.js's wailsGetUpdate). If this
-- resource is behind the Panel's latest version, it pulls a signed bundle;
-- ingress.js has ALREADY verified the Ed25519 signature (Node crypto, embedded
-- public key) before handing us the files, so the content delivered here is
-- trusted. Lua still revalidates the complete path set, stages/read-verifies every
-- byte, and rolls activation back on failure before a self "ensure" hot-swaps.
--
-- Runs ONCE at boot only (not per heartbeat), per the decided "update on boot" model.
--
-- Operational requirement: the uploaded Version.version MUST equal the `version`
-- field in the bundle's fxmanifest.lua. Otherwise the freshly-updated resource
-- still reports the old version on its next boot and would re-pull every start
-- (update loop).
-- ---------------------------------------------------------------------------
local UPDATE_REQUIRED_FILES = {
    'stuff/client/client.lua',
    'stuff/clientloader/clientloader.lua',
    'web/ui.html',
    'web/ui.js',
    'stuff/shared/shared.lua',
    'stuff/shared/shared.js',
    'stuff/server/ingress.js',
    'stuff/server/server.lua',
    -- Commit the advertised version only after every executable/content file is byte-verified.
    -- If the host dies during an earlier activation write, the old version remains visible and
    -- boot preflight requests the signed bundle again instead of accepting a half-update as current.
    'fxmanifest.lua',
}
local UPDATE_ALLOWED_FILES = {}
for _, path in ipairs(UPDATE_REQUIRED_FILES) do UPDATE_ALLOWED_FILES[path] = true end
-- Decoded (raw) byte budget, the second of the two gates a bundle has to pass; ingress.js's
-- MAX_UPDATE_BUNDLE_BASE64_BYTES is the encoded expansion of maxTotalBytes and must move with it.
-- Both were sized before Luraph-obfuscated client.lua/server.lua grew past them, at which point no
-- signed release could reach a running server at all - keep real headroom over the built artifact
-- rather than trimming these back to whatever the current release happens to measure.
local UPDATE_LIMITS = { maxFileBytes = 12 * 1024 * 1024, maxTotalBytes = 18 * 1024 * 1024 }

local function validateUpdateFiles(files)
    if type(files) ~= 'table' then return nil, 'files_not_table' end
    local byPath = {}
    local seen = {}
    local totalBytes = 0
    local indexedFiles = 0

    -- ipairs would silently truncate a sparse or mixed table. Require exactly one dense array
    -- entry for each signed resource path before any byte reaches SaveResourceFile.
    for key, _ in pairs(files) do
        if type(key) ~= 'number'
            or key % 1 ~= 0
            or key < 1
            or key > #UPDATE_REQUIRED_FILES
        then
            return nil, 'invalid_update_file_index'
        end
        indexedFiles = indexedFiles + 1
    end
    if indexedFiles ~= #UPDATE_REQUIRED_FILES or #files ~= indexedFiles then
        return nil, 'invalid_update_file_count'
    end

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
        byPath[file.path] = file.content
    end

    local normalized = {}
    for _, requiredPath in ipairs(UPDATE_REQUIRED_FILES) do
        if not seen[requiredPath] then
            return nil, 'missing_update_file:' .. requiredPath
        end
        normalized[#normalized + 1] = {
            path = requiredPath,
            content = byPath[requiredPath],
        }
    end
    return normalized
end

WailsSessionSecurityPrivate.writeUpdateFileExactly = function(path, content)
    local writeOk, saved = pcall(
        trustedSaveResourceFile,
        resourceName,
        path,
        content,
        -1
    )
    if not writeOk or saved == false then return false, 'write_failed' end
    local readOk, readback = pcall(trustedLoadResourceFile, resourceName, path)
    if not readOk or readback ~= content then return false, 'readback_mismatch' end
    return true
end

WailsSessionSecurityPrivate.rollbackActivatedUpdate = function(originalFiles, attemptedPaths)
    local rollbackOk = true
    local rollbackFailure = nil
    for index = #attemptedPaths, 1, -1 do
        local path = attemptedPaths[index]
        local restored, restoreError = WailsSessionSecurityPrivate.writeUpdateFileExactly(
            path,
            originalFiles[path]
        )
        if not restored then
            rollbackOk = false
            rollbackFailure = rollbackFailure or (path .. ':' .. tostring(restoreError))
        end
    end
    return rollbackOk, rollbackFailure
end

local function checkForUpdate()
    -- Outlasts ingress.js's own getUpdate deadlines on purpose: a multi-megabyte signed bundle is
    -- a transfer, not a round trip, and the layer closest to the socket should be the one that
    -- decides it has stalled. Timing out here first would report a still-downloading update as
    -- unavailable and close the protection gate for it.
    local result = callIngress(function(currentVersion, requestId)
        ingress():wailsGetUpdate(currentVersion, requestId)
    end, 130000, WAILS_VERSION)

    if not result.ok then
        logDev('update check failed: ' .. tostring(result.error or 'unknown error'))
        return false, false
    end
    if result.upToDate == true then return false, true end
    if result.upToDate ~= false then
        logDev('update response rejected: missing exact upToDate state')
        return false, false
    end
    local validatedFiles, validationError = validateUpdateFiles(result.files)
    if not validatedFiles then
        logDev('update response rejected: ' .. tostring(validationError))
        return false, false
    end
    if type(result.version) ~= 'string'
        or #result.version < 1
        or #result.version > 64
        or result.version:find('[%c%s]')
    then
        logDev('update response rejected: invalid target version')
        return false, false
    end
    local targetManifest = nil
    for _, f in ipairs(validatedFiles) do
        if f.path == 'fxmanifest.lua' then targetManifest = f.content break end
    end
    local _, manifestVersion = ('\n' .. tostring(targetManifest or '')):match(
        '\n%s*version%s+([\'"])(.-)%1'
    )
    if manifestVersion ~= result.version then
        logDev('update response rejected: target manifest version mismatch')
        return false, false
    end

    logWarn(('Update %s available — downloading...'):format(tostring(result.version)))

    -- Phase 1: preserve the exact active bytes and prove every signed replacement can be stored at
    -- a non-executable sibling path. No active file changes during staging.
    local originalFiles = {}
    local stagedFiles = {}
    for _, f in ipairs(validatedFiles) do
        local originalReadOk, original = pcall(trustedLoadResourceFile, resourceName, f.path)
        if not originalReadOk or type(original) ~= 'string' then
            logDev('update snapshot failed for ' .. f.path .. '; active files left untouched')
            return false, false
        end
        originalFiles[f.path] = original

        local stagePath = f.path .. '.wails-update-stage'
        local staged, stageError = WailsSessionSecurityPrivate.writeUpdateFileExactly(
            stagePath,
            f.content
        )
        if not staged then
            logDev(
                'update staging failed for ' .. f.path .. ' (' .. tostring(stageError)
                    .. '); active files left untouched'
            )
            return false, false
        end
        local stageReadOk, stageReadback = pcall(
            trustedLoadResourceFile,
            resourceName,
            stagePath
        )
        if not stageReadOk or stageReadback ~= f.content then
            logDev('update staging readback changed for ' .. f.path .. '; active files left untouched')
            return false, false
        end
        stagedFiles[f.path] = stageReadback
    end

    -- Phase 2: activate only the exact staged readback. FiveM exposes no cross-file atomic rename,
    -- so every write is verified and any failure rolls every attempted path (including a possibly
    -- partial failing write) back to its exact pre-update bytes before the function returns.
    local attemptedPaths = {}
    for _, f in ipairs(validatedFiles) do
        attemptedPaths[#attemptedPaths + 1] = f.path
        local activated, activationError = WailsSessionSecurityPrivate.writeUpdateFileExactly(
            f.path,
            stagedFiles[f.path]
        )
        if not activated then
            local rollbackOk, rollbackError =
                WailsSessionSecurityPrivate.rollbackActivatedUpdate(
                    originalFiles,
                    attemptedPaths
                )
            if not rollbackOk then
                lockProtectionGate(
                    'signed update activation and rollback failed: ' .. tostring(rollbackError),
                    true
                )
            end
            logDev(
                'update activation failed for ' .. f.path .. ' ('
                    .. tostring(activationError) .. '); rollback=' .. tostring(rollbackOk)
            )
            return false, false
        end
    end

    -- Re-read the complete set once more immediately before scheduling the restart.
    for _, f in ipairs(validatedFiles) do
        local finalReadOk, finalReadback = pcall(
            trustedLoadResourceFile,
            resourceName,
            f.path
        )
        if not finalReadOk or finalReadback ~= stagedFiles[f.path] then
            local rollbackOk, rollbackError =
                WailsSessionSecurityPrivate.rollbackActivatedUpdate(
                    originalFiles,
                    attemptedPaths
                )
            if not rollbackOk then
                lockProtectionGate(
                    'signed update final verification and rollback failed: '
                        .. tostring(rollbackError),
                    true
                )
            end
            logDev(
                'update final-set verification failed for ' .. f.path
                    .. '; rollback=' .. tostring(rollbackOk)
            )
            return false, false
        end
    end

    logOk(
        ('Update %s applied (%d files, byte-verified) - restarting...'):format(
            tostring(result.version),
            #validatedFiles
        )
    )
    -- Delay so the current tick unwinds cleanly before the resource VM is restarted.
    Citizen.SetTimeout(1500, function()
        trustedExecuteCommand(('ensure %s'):format(resourceName))
    end)
    return true, true
end
