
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
        log('Reloading configuration (revision ' .. tostring(policy.policyRevision) .. ')...')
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
    if failure.setupAnnounced == true then return end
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
        local retryAfterMs = tonumber(failure.retryAfterMs) or 15000
        logWarn(('The previous session of this server is still closing on the license server; reconnecting in up to %.0f seconds.'):format(
            retryAfterMs / 1000
        ))
    elseif errorCode == 'auth_request_timeout' or errorCode == 'auth_network_error' then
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

AddEventHandler('onResourceStop', function(stoppedResource)
    if not Wails.genuineSelfStop(stoppedResource) then return end
    trustedPcall(function() ingress():wailsDisconnect('resource_stopping') end)
end)

local function heartbeat()
    if not ingress():wailsIsConnected() then
        enterOfflineModeOrLockGate(WailsSessionSecurityPrivate.connectionLostReason())
        if not connect() then return false end
    end
    if not WailsSessionSecurityPrivate.completeBootPreflight() then return false end
    if not WailsSessionSecurityPrivate.ensureSharedInstallerReady() then return false end
    if not protectionGateOpen or OFFLINE_STATE.active then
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
        return WailsSessionSecurityPrivate.acceptAuthoritativePolicySnapshot(
            result.data,
            minimumPolicyRevision
        )
    end
end

local UPDATE_REQUIRED_FILES = {
    'stuff/client/client.lua',
    'stuff/clientloader/clientloader.lua',
    'web/ui.html',
    'web/ui.js',
    'stuff/shared/shared.lua',
    'stuff/shared/shared.js',
    'stuff/server/ingress.js',
    'stuff/server/server.lua',
    'fxmanifest.lua',
}
local UPDATE_ALLOWED_FILES = {}
for _, path in ipairs(UPDATE_REQUIRED_FILES) do UPDATE_ALLOWED_FILES[path] = true end
-- bundle size: change together with ingress.js and publishRelease in admin.ts
local UPDATE_LIMITS = { maxFileBytes = 12 * 1024 * 1024, maxTotalBytes = 18 * 1024 * 1024 }

local function validateUpdateFiles(files)
    if type(files) ~= 'table' then return nil, 'files_not_table' end
    local byPath = {}
    local seen = {}
    local totalBytes = 0
    local indexedFiles = 0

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

WailsSessionSecurityPrivate.UPDATE_NOTICE_CATEGORY = 'Resource update'
WailsSessionSecurityPrivate.updateWriteState = {
    probeTtlMs = 15000,
    backoffMs = 300000,
    warnIntervalMs = 300000,
    probeAt = nil,
    probeOk = nil,
    probePath = nil,
    probeError = nil,
    failedAt = nil,
    failedVersion = nil,
    warnedAt = {},
}

WailsSessionSecurityPrivate.warnUpdateWrite = function(now, kind, consoleText, panelText)
    local state = WailsSessionSecurityPrivate.updateWriteState
    local last = state.warnedAt[kind]
    if last and WailsSessionSecurityPrivate.timerElapsed(now, last) < state.warnIntervalMs then return false end
    state.warnedAt[kind] = now
    logWarn(consoleText)
    WailsSessionSecurityPrivate.emitSupportNotice(WailsSessionSecurityPrivate.UPDATE_NOTICE_CATEGORY, panelText)
    return true
end

WailsSessionSecurityPrivate.probeUpdateWritable = function(now)
    local state = WailsSessionSecurityPrivate.updateWriteState
    if state.probeAt and WailsSessionSecurityPrivate.timerElapsed(now, state.probeAt) < state.probeTtlMs then
        return state.probeOk, state.probePath, state.probeError
    end
    local content = 'wails write probe ' .. tostring(now) .. '\n'
    local writable, failedPath, failedError = true, nil, nil
    for _, path in ipairs(UPDATE_REQUIRED_FILES) do
        local stagePath = path .. '.wails-update-stage'
        local written, writeError = WailsSessionSecurityPrivate.writeUpdateFileExactly(stagePath, content)
        if not written then
            writable, failedPath, failedError = false, stagePath, writeError
            break
        end
    end
    state.probeAt, state.probeOk, state.probePath, state.probeError = now, writable, failedPath, failedError
    return writable, failedPath, failedError
end

WailsSessionSecurityPrivate.recordUpdateWriteFailure = function(version)
    local state = WailsSessionSecurityPrivate.updateWriteState
    state.failedAt = GetGameTimer()
    state.failedVersion = tostring(version)
    state.probeAt = nil
    WailsSessionSecurityPrivate.emitSupportNotice(
        WailsSessionSecurityPrivate.UPDATE_NOTICE_CATEGORY,
        'A downloaded update could not be written on this server. Free disk space and make sure the user'
            .. ' running FXServer owns the Wails folder; Wails retries in a few minutes.'
    )
end

WailsSessionSecurityPrivate.updateDownloadAllowed = function(now)
    local state = WailsSessionSecurityPrivate.updateWriteState
    if state.failedAt then
        local waited = WailsSessionSecurityPrivate.timerElapsed(now, state.failedAt)
        if waited < state.backoffMs then
            WailsSessionSecurityPrivate.warnUpdateWrite(now, 'backoff', (
                'Update %s could not be written, so it is downloaded again in %d minute(s). Restart FXServer'
                    .. ' after fixing disk space or folder permissions to retry right away.'
            ):format(state.failedVersion, math.ceil((state.backoffMs - waited) / 60000)),
                'A downloaded update could not be written on this server; Wails retries in a few minutes.')
            return false
        end
        state.failedAt, state.failedVersion = nil, nil
    end
    local writable, failedPath, failedError = WailsSessionSecurityPrivate.probeUpdateWritable(now)
    if writable then return true end
    local updateOnly = WailsSessionSecurityPrivate.controlPlaneSessionMode == 'update_only'
    WailsSessionSecurityPrivate.warnUpdateWrite(now, 'probe', (
        'Wails cannot write its own files (%s: %s). %s Free disk space and make sure the user running'
            .. ' FXServer owns the Wails folder.'
    ):format(
        tostring(failedPath),
        tostring(failedError),
        updateOnly and 'The required signed update is not downloaded until this is fixed.'
            or 'Updates and saved bans fail until this is fixed.'
    ), 'Wails cannot write its own files on this server, so updates cannot be installed and bans cannot'
        .. ' be saved. Free disk space and make sure the user running FXServer owns the Wails folder,'
        .. ' then restart.')
    return not updateOnly
end

local function checkForUpdate()
    if not WailsSessionSecurityPrivate.updateDownloadAllowed(GetGameTimer()) then return false, false end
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

    local originalFiles = {}
    local stagedFiles = {}
    for _, f in ipairs(validatedFiles) do
        local originalReadOk, original = pcall(trustedLoadResourceFile, resourceName, f.path)
        if not originalReadOk or type(original) ~= 'string' then
            logWarn('Update snapshot failed for ' .. f.path
                .. ' (file missing or unreadable); active files left untouched.')
            WailsSessionSecurityPrivate.recordUpdateWriteFailure(result.version)
            return false, false
        end
        originalFiles[f.path] = original

        local stagePath = f.path .. '.wails-update-stage'
        local staged, stageError = WailsSessionSecurityPrivate.writeUpdateFileExactly(
            stagePath,
            f.content
        )
        if not staged then
            logWarn(
                'Update staging failed for ' .. f.path .. ' (' .. tostring(stageError)
                    .. '); active files left untouched. Check free disk space and write permissions.'
            )
            WailsSessionSecurityPrivate.recordUpdateWriteFailure(result.version)
            return false, false
        end
        local stageReadOk, stageReadback = pcall(
            trustedLoadResourceFile,
            resourceName,
            stagePath
        )
        if not stageReadOk or stageReadback ~= f.content then
            logWarn('Update staging readback changed for ' .. f.path .. '; active files left untouched.')
            WailsSessionSecurityPrivate.recordUpdateWriteFailure(result.version)
            return false, false
        end
        stagedFiles[f.path] = stageReadback
    end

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
            logWarn(
                'Update activation failed for ' .. f.path .. ' ('
                    .. tostring(activationError) .. '); rollback=' .. tostring(rollbackOk)
            )
            WailsSessionSecurityPrivate.recordUpdateWriteFailure(result.version)
            return false, false
        end
    end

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
            logWarn(
                'Update final verification failed for ' .. f.path
                    .. '; rollback=' .. tostring(rollbackOk)
            )
            WailsSessionSecurityPrivate.recordUpdateWriteFailure(result.version)
            return false, false
        end
    end

    logOk(
        ('Update %s applied (%d files, byte-verified) - restarting...'):format(
            tostring(result.version),
            #validatedFiles
        )
    )
    Citizen.SetTimeout(1500, function()
        trustedExecuteCommand(('ensure %s'):format(resourceName))
    end)
    return true, true
end

local function checkMetatables()
    local guarded = { string = string, table = table, os = os, json = json, debug = debug }
    for name, tbl in pairs(guarded) do
        if getmetatable(tbl) ~= nil then
            return false, 'metatable attached to ' .. name
        end
    end
    return true
end

local function checkNativeShapes()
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
        { name = 'GetConvar', func = GetConvar, fivemNative = true },
        { name = 'GetStateBagValue', func = GetStateBagValue, fivemNative = true },
        { name = 'RegisterConsoleListener', func = RegisterConsoleListener, fivemNative = true },
        { name = 'Citizen.InvokeNative', func = Citizen and Citizen.InvokeNative },
        { name = 'load', func = load },
        { name = 'print', func = print },
        { name = 'table.concat', func = table.concat },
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

local function checkNoCrackToolArtifacts()
    if LoadResourceFile(resourceName, 'data.json') ~= nil then
        return false, 'data.json present (known crack-tool artifact)'
    end
    return true
end

local ALLOWED_SERVER_SCRIPTS = {
    ['stuff/server/ingress.js'] = true,
    ['stuff/server/server.lua'] = true,
}
-- shared.js stays allowed: an update interrupted before fxmanifest.lua is written would otherwise lock the gate
local ALLOWED_CLIENT_SCRIPTS = { ['stuff/client/client.lua'] = true, ['stuff/shared/shared.js'] = true }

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

local pendingTamperReason = nil

WailsSessionSecurityPrivate.devModeConfirmed = function()
    return DEV == true and Wails.RuntimeSettings.DevMode == true
end

local function reportServerTamper(reason)
    reason = tostring(reason)
    logWarn('Server tamper detected: ' .. reason)
    if WailsSessionSecurityPrivate.devModeConfirmed() then
        logDev('server tamper suppressed by DevMode (would have locked the protection gate and blacklisted the license): ' .. reason)
        return
    end
    if WailsSessionSecurityPrivate.ENFORCE_SOFT_ENVIRONMENT_TAMPER == true
        and WailsSessionSecurityPrivate.isEnvironmentalTamper(reason)
    then
        lockProtectionGate('server environment: ' .. reason, true)
        WailsSessionSecurityPrivate.emitSupportNotice(
            'Protection stopped',
            'The protection stopped because of this server environment (see the server console). The license was not reported.'
        )
        return
    end
    lockProtectionGate('server tamper: ' .. reason, true)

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
        pcall(SetResourceKvp, 'wails:tamper:pending', WailsSessionSecurityPrivate.tamperClass(reason))
    end

end

local function latchPendingServerTamper(reason)
    reason = tostring(reason)
    if not pendingTamperReason then pendingTamperReason = reason end
    lockProtectionGate('server tamper pending report: ' .. reason, true)
end

-- Tamper review 2026-10-23. Every ENFORCE_ switch is off: the paths below only log until the owner flips one after
-- a testbox run. They are source constants, not panel keys.
WailsSessionSecurityPrivate.ENFORCE_POST_READY_COOLDOWN = false
WailsSessionSecurityPrivate.ENFORCE_JOIN_TIMEOUT_FAILURES = false
WailsSessionSecurityPrivate.ENFORCE_EARLY_TAMPER = false
WailsSessionSecurityPrivate.ENFORCE_TAMPER_BAN_WITHOUT_BANS = false
WailsSessionSecurityPrivate.ENFORCE_SOFT_ENVIRONMENT_TAMPER = false
WailsSessionSecurityPrivate.observedAt = {}
WailsSessionSecurityPrivate.postReadyKicks = {}
WailsSessionSecurityPrivate.maskedTamper = {}
WailsSessionSecurityPrivate.fastCadence = {}
WailsSessionSecurityPrivate.fxProtectionDrift = {}
WailsSessionSecurityPrivate.ingressObservationTexts = {
    I1 = 'the integrity digests handed over by server.lua differ from the files on disk',
    I2 = 'a file verified at boot changed on disk afterwards',
    I3 = 'the wall clock and the monotonic clock disagree',
}

function WailsSessionSecurityPrivate.observeOnce(key, text)
    local P = WailsSessionSecurityPrivate
    local now = GetGameTimer()
    local last = P.observedAt[key]
    if last and P.timerElapsed(now, last) < 300000 then return false end
    P.observedAt[key] = now
    logDev('[observe] ' .. tostring(text))
    return true
end

function WailsSessionSecurityPrivate.isEnvironmentalTamper(reason)
    return type(reason) == 'string'
        and (reason:find('^resource renamed', 1) ~= nil
            or reason:find('^debug/analysis tool detected', 1) ~= nil
            or reason:find('^data%.json present', 1) ~= nil)
end

function WailsSessionSecurityPrivate.tamperClass(reason)
    reason = tostring(reason)
    if reason:find('^resource renamed', 1) then return 'rename' end
    if reason:find('^debug/analysis tool', 1) then return 'debug-tool' end
    if reason:find('^data%.json', 1) then return 'artifact' end
    if reason:find('^unexpected ', 1) then return 'manifest' end
    if reason:find('metatable', 1, true) then return 'metatable' end
    return 'other'
end

function WailsSessionSecurityPrivate.tamperKeepsBan(detectionType)
    local P = WailsSessionSecurityPrivate
    if detectionType ~= 'AntiCheatTamper' then return false end
    if P.ENFORCE_TAMPER_BAN_WITHOUT_BANS == true then return true end
    P.observeOnce('tamper-without-bans', 'a tamper finding was reduced to a kick because bans are switched off for this license')
    return false
end

function WailsSessionSecurityPrivate.notePostReadyKick(license, message)
    local P = WailsSessionSecurityPrivate
    if type(license) ~= 'string' or license == '' then return end
    local now = GetGameTimer()
    local entry = P.postReadyKicks[license]
    if not entry or P.timerElapsed(now, entry.startedAt) > 1800000 then
        entry = { count = 0, startedAt = now }
        P.postReadyKicks[license] = entry
    end
    entry.count = entry.count + 1
    if entry.count < 4 then return end
    entry.count = 0
    entry.startedAt = now
    if P.ENFORCE_POST_READY_COOLDOWN == true then
        local failures = P.admissionFailureLog[license]
        if not failures then
            failures = { count = 0, windowStartAt = now }
            P.admissionFailureLog[license] = failures
        end
        failures.cooldownUntil = now + P.admissionLoopLimits.cooldownMs
    end
    P.observeOnce('post-ready-kicks:' .. license, ('a license reached four kicks after ready within 30 minutes (latest: %s)'):format(
        (tostring(message):gsub('%s+', ' '))
    ))
end

function WailsSessionSecurityPrivate.noteJoinTimeout(src, stage)
    local P = WailsSessionSecurityPrivate
    if P.ENFORCE_JOIN_TIMEOUT_FAILURES == true then
        local license = GetPlayerIdentifierByType(src, 'license')
        for _ = 1, 4 do P.recordAdmissionFailure(license) end
        return
    end
    P.observeOnce('join-timeout:' .. tostring(src), ('a client timed out in the %s phase; it would count as four admission failures'):format(tostring(stage)))
end

function WailsSessionSecurityPrivate.observeEarlyTamper(src, tamperCount, tamperFinding)
    local P = WailsSessionSecurityPrivate
    if tamperCount < 1 then
        P.maskedTamper[src] = nil
        return false
    end
    if not P.classifyClientTamperSummary(tamperFinding) then return false end
    if P.ENFORCE_EARLY_TAMPER == true then
        P.maskedTamper[src] = nil
        P.enforceAuthenticatedClientTamper(src, tamperFinding, ('heartbeat/%d'):format(tamperCount))
        return true
    end
    P.maskedTamper[src] = { finding = tamperFinding, at = GetGameTimer() }
    return false
end

function WailsSessionSecurityPrivate.noteMaskedTamper(src, message)
    local P = WailsSessionSecurityPrivate
    local entry = P.maskedTamper[src]
    if entry == nil then return end
    P.maskedTamper[src] = nil
    if P.timerElapsed(GetGameTimer(), entry.at) > 15000 then return end
    P.observeOnce('masked-tamper:' .. tostring(src), ('a kick masked a proven tamper finding (%s): %s'):format(
        tostring(entry.finding):sub(1, 60),
        (tostring(message):gsub('%s+', ' '))
    ))
end

function WailsSessionSecurityPrivate.observeAdmissionCadence(src, acceptedTimer, lastCounterAt)
    local P = WailsSessionSecurityPrivate
    local admittedAt = P.admittedAt[src]
    if not admittedAt or not lastCounterAt then
        P.fastCadence[src] = nil
        return
    end
    if P.timerElapsed(acceptedTimer, admittedAt) > 20000
        and P.timerElapsed(acceptedTimer, lastCounterAt) < 2500
    then
        local streak = (P.fastCadence[src] or 0) + 1
        P.fastCadence[src] = streak
        if streak >= 3 then
            P.observeOnce('cadence:' .. tostring(src), 'a client still heartbeats at the pre-admission cadence long after the admitted frame')
        end
    else
        P.fastCadence[src] = nil
    end
end

function WailsSessionSecurityPrivate.observeLiveStateDrop(src, state, acceptedAt, acceptedCounter, claimedCounter)
    local P = WailsSessionSecurityPrivate
    if type(acceptedCounter) ~= 'number' or type(claimedCounter) ~= 'number' then return end
    if claimedCounter - acceptedCounter <= 12 then
        state.dropLagConfirmations = 0
        state.dropLagFirstAt = 0
        return
    end
    if (state.dropLagConfirmations or 0) == 0 then state.dropLagFirstAt = acceptedAt end
    state.dropLagConfirmations = (state.dropLagConfirmations or 0) + 1
    if state.dropLagConfirmations >= 4 and P.timerElapsed(acceptedAt, state.dropLagFirstAt) >= 15000 then
        P.observeOnce('livestate-drop:' .. tostring(src), ('live_state frames are not arriving (claimed %s, accepted %s)'):format(
            tostring(claimedCounter),
            tostring(acceptedCounter)
        ))
    end
end

function WailsSessionSecurityPrivate.observeTamperSurface()
    local P = WailsSessionSecurityPrivate
    local now = GetGameTimer()
    if P.surfaceCheckedAt and P.timerElapsed(now, P.surfaceCheckedAt) < 30000 then return end
    P.surfaceCheckedAt = now

    local sharedOk, sharedCount = pcall(GetNumResourceMetadata, resourceName, 'shared_script')
    if sharedOk and type(sharedCount) == 'number' and sharedCount > 0 then
        P.observeOnce('manifest-shared', 'the manifest declares shared_script entries')
    end
    local pageOk, pageValue = pcall(GetResourceMetadata, resourceName, 'ui_page', 0)
    if pageOk and pageValue ~= 'web/ui.html' then
        P.observeOnce('manifest-ui-page', 'the manifest ui_page differs from the shipped one')
    end
    local expectedFiles = {
        ['web/ui.html'] = true, ['web/ui.js'] = true, ['web/logo.png'] = true,
        ['stuff/clientloader/clientloader.lua'] = true, ['stuff/shared/shared.lua'] = true,
        ['stuff/shared/shared.js'] = true,
    }
    local filesOk, fileCount = pcall(GetNumResourceMetadata, resourceName, 'file')
    if filesOk and type(fileCount) == 'number' then
        for index = 0, fileCount - 1 do
            local entryOk, entry = pcall(GetResourceMetadata, resourceName, 'file', index)
            if entryOk and not expectedFiles[entry] then
                P.observeOnce('manifest-file', 'the manifest declares a file entry the release does not ship')
                break
            end
        end
    end

    for _, exportName in ipairs({
        'wailsHashIntegrityContent', 'wailsIsConnected',
        'wailsHasUnsafeChildProcessPermission', 'wailsHasUnsafeWorkerPermission',
    }) do
        local handlers = 0
        local probeOk = pcall(TriggerEvent, '__cfx_export_' .. resourceName .. '_' .. exportName, function()
            handlers = handlers + 1
        end)
        if probeOk and handlers > 1 then
            P.observeOnce('export-shadow:' .. exportName, 'more than one handler answers an internal export')
        end
    end

    for _, rule in ipairs(P.fxServerDetectionProtections) do
        if rule.managed == true then
            local readOk, current = P.readFxServerDetectionProtection(rule)
            if readOk and current ~= rule.enabledValue then
                local seen = (P.fxProtectionDrift[rule.convar] or 0) + 1
                P.fxProtectionDrift[rule.convar] = seen
                if seen == 2 then
                    P.emitSupportNotice(
                        'Server setting changed',
                        'A server setting that Wails applied was changed afterwards; the matching protection is not active.'
                    )
                end
            elseif readOk then
                P.fxProtectionDrift[rule.convar] = nil
            end
        end
    end

    local observedOk, codes = pcall(function() return ingress():wailsTamperObservations() end)
    if observedOk and type(codes) == 'string' then
        for code in codes:gmatch('[^,]+') do
            local text = P.ingressObservationTexts[code]
            if text then P.observeOnce('ingress:' .. code, text) end
        end
    end

    local pendingOk, pendingClass = pcall(GetResourceKvpString, 'wails:tamper:pending')
    if pendingOk and type(pendingClass) == 'string' and pendingClass:find('^[%w%-]+$') and #pendingClass <= 24 then
        local connectedOk, connected = pcall(function() return ingress():wailsIsConnected() end)
        if connectedOk and connected == true then
            logDev('[observe] pending protection finding class: ' .. pendingClass)
            P.emitSupportNotice(
                'Protection finding',
                'A protection finding was recorded that could not be reported at that time. The license was not changed; details are only available with DevMode enabled.'
            )
            pcall(DeleteResourceKvp, 'wails:tamper:pending')
        end
    end
end

local ENFORCE_EXPERIMENTAL_CHECKS = false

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

local function checkGlobalNewindexHook()
    local mt = getmetatable(_G)
    if mt and mt.__newindex ~= nil then
        return false, '__newindex hook attached to _G'
    end
    return true
end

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
            latchPendingServerTamper('RegisterConsoleListener registration failed')
        else
            logDev('[experimental] would have flagged: RegisterConsoleListener registration failed')
        end
    end
    return ok
end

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

local function checkExecSyncHook()
    local ok, reason = pcall(function() return ingress():wailsCheckExecSyncHook() end)
    if ok and reason then return false, reason end
    return true
end

local function checkExportCallSequence()
    local ok1, seq1 = pcall(function() return ingress():wailsCheckCallSequence() end)
    local ok2, seq2 = pcall(function() return ingress():wailsCheckCallSequence() end)
    if not ok1 or not ok2 then
        return true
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

-- never put .wails-watermark in here, in UPDATE_REQUIRED_FILES or in interlockFiles
local INTEGRITY_CHECK_FILES = {
    'fxmanifest.lua',
    'stuff/server/server.lua',
    'stuff/server/ingress.js',
    'stuff/client/client.lua',
    'stuff/clientloader/clientloader.lua',
    'stuff/shared/shared.lua',
    'stuff/shared/shared.js',
    'web/ui.html',
    'web/ui.js',
}

local function verifyIntegrity()
    WailsSessionSecurityPrivate.integrityAccepted = false
    local files = {}
    for _, path in ipairs(INTEGRITY_CHECK_FILES) do
        local content = trustedLoadResourceFile(resourceName, path)
        if type(content) ~= 'string' then
            lockProtectionGate('resource integrity input could not be read: ' .. tostring(path), true)
            return false
        end
        local hashOk, sha256 = trustedPcall(function()
            return ingress():wailsHashIntegrityContent(content)
        end)
        if not hashOk
            or type(sha256) ~= 'string'
            or #sha256 ~= 64
            or not sha256:match('^[0-9a-f]+$')
        then
            lockProtectionGate('resource integrity digest could not be computed: ' .. tostring(path), true)
            return false
        end
        files[#files + 1] = { path = path, sha256 = sha256 }
    end

    local encodeOk, payload = pcall(json.encode, {
        protocol = 'sha256-v1',
        version = WAILS_VERSION,
        files = files,
    })
    if not encodeOk or type(payload) ~= 'string' then
        lockProtectionGate('resource integrity payload could not be encoded', true)
        return false
    end

    local result = callIngress(function(requestId)
        ingress():wailsReportIntegrity(payload, requestId)
    end, 15000)

    if not result.ok then
        logDev('integrity check failed to complete: ' .. tostring(result.error or 'unknown error'))
        enterOfflineModeOrLockGate('resource integrity verdict unavailable')
        return false
    end

    local data = result.data
    local verdict = type(data) == 'table' and data.integrityVerdict or nil
    if verdict == 'BLACKLISTED'
        and data.verified == false
        and data.antiCrackEnforced == true
    then
        logDev('integrity check: mismatch reported, license flagged by Panel')
        lockProtectionGate('resource integrity mismatch confirmed by Panel', true)
        return false
    end
    if verdict == 'UPDATE_REQUIRED'
        and data.verified == false
        and data.antiCrackEnforced == false
        and type(data.requiredVersion) == 'string'
        and data.requiredVersion ~= ''
    then
        lockProtectionGate(
            'resource update required before protection can start: ' .. data.requiredVersion,
            true
        )
        return false
    end
    if verdict == 'REFERENCE_MISSING'
        and data.verified == false
        and data.antiCrackEnforced == false
    then
        lockProtectionGate('resource integrity reference is unavailable', true)
        return false
    end
    if (verdict == 'VERIFIED' and data.verified == true and data.antiCrackEnforced == false)
        or (verdict == 'ADMIN_EXEMPTED'
            and data.verified == false
            and data.antiCrackEnforced == false)
    then
        WailsSessionSecurityPrivate.integrityAccepted = true
        return true
    end
    WailsSessionSecurityPrivate.resyncAfterControlPlaneFault(
        'resource integrity verdict was malformed'
    )
    return false
end

WailsSessionSecurityPrivate.selfHealVersionKvp = 'wails:selfheal:version'

WailsSessionSecurityPrivate.requestSelfHealRestart = function(targetVersion)
    local target = type(targetVersion) == 'string'
        and #targetVersion >= 1
        and #targetVersion <= 64
        and targetVersion
        or 'unknown'
    local previousOk, previous = pcall(
        GetResourceKvpString,
        WailsSessionSecurityPrivate.selfHealVersionKvp
    )
    if previousOk and previous == target then
        logWarn(('Already restarted once for version %s and authentication still fails. Staying '
            .. 'down. Check the signed bundle for this version in the panel.'):format(target))
        lockProtectionGate('self-heal update did not resolve the authentication failure', true)
        return false
    end
    if not pcall(SetResourceKvp, WailsSessionSecurityPrivate.selfHealVersionKvp, target) then
        logWarn('Self-heal marker could not be saved; not restarting, because without the marker '
            .. 'a failing bundle would loop.')
        lockProtectionGate('self-heal marker could not be persisted', true)
        return false
    end
    logWarn(('Signed update to %s staged. Restarting the FXServer to complete it.'):format(target))
    return WailsSessionSecurityPrivate.scheduleSharedInstallerRestart(
        ('applying signed self-heal update to %s'):format(target)
    )
end

WailsSessionSecurityPrivate.attemptSelfHealUpdate = function(reason)
    if not AUTO_UPDATE then return false end
    if WailsSessionSecurityPrivate.selfHealAttempted then return false end
    WailsSessionSecurityPrivate.selfHealAttempted = true
    logWarn(('Attempting a signed self-heal update after %s.'):format(tostring(reason)))
    local result = callIngress(function(requestId)
        ingress():wailsConnectLegacyUpdate(WAILS_VERSION, requestId)
    end, 20000)
    if not result.ok or type(result.data) ~= 'table' then
        logWarn('Self-heal update unavailable: ' .. tostring(result.error or 'unknown error'))
        return false
    end
    WailsSessionSecurityPrivate.controlPlaneSessionMode = 'update_only'
    local scheduled, complete = checkForUpdate()
    if not complete then
        logWarn('Self-heal update check did not complete.')
        return false
    end
    if not scheduled then
        logWarn('The license server offered no newer signed build. This resource stays locked; '
            .. 'register the current version as a signed bundle in the panel.')
        return false
    end
    WailsSessionSecurityPrivate.updatePending = true
    return WailsSessionSecurityPrivate.requestSelfHealRestart(result.data.latestVersion)
end

WailsSessionSecurityPrivate.setSharedInstallerState = function(state)
    if state ~= 'enabled' and state ~= 'disabled' and state ~= 'skip-once' then return false end
    local writeOk = pcall(
        SetResourceKvp,
        WailsSessionSecurityPrivate.sharedInstallerStateKvp,
        state
    )
    if not writeOk then
        logWarn('Shared installer state could not be saved.')
        return false
    end
    return true
end

WailsSessionSecurityPrivate.consumeSharedInstallerAutoRun = function()
    local readOk, state = pcall(
        GetResourceKvpString,
        WailsSessionSecurityPrivate.sharedInstallerStateKvp
    )
    if readOk and (state == 'skip-once' or state == 'disabled') then
        WailsSessionSecurityPrivate.sharedInstallerSkipAutomaticForBoot = true
        return false
    end
    WailsSessionSecurityPrivate.sharedInstallerSkipAutomaticForBoot = false
    return true
end

function WailsSessionSecurityPrivate.sharedInstallerMetadataCount(resource, key, expectedValue)
    local countOk, count = trustedPcall(GetNumResourceMetadata, resource, key)
    count = countOk and tonumber(count) or nil
    if not count or count ~= math.floor(count) or count < 0 or count > 4096 then return nil end
    local matches = 0
    local expected = type(expectedValue) == 'string'
        and expectedValue:gsub('\\', '/'):lower() or nil
    for index = 0, count - 1 do
        local valueOk, value = trustedPcall(GetResourceMetadata, resource, key, index)
        if not valueOk then return nil end
        if type(value) == 'string'
            and value:gsub('\\', '/'):lower() == expected
        then
            matches = matches + 1
        end
    end
    return matches, count
end

function WailsSessionSecurityPrivate.sharedInstallerManagedPathCount(resource, key)
    local countOk, count = trustedPcall(GetNumResourceMetadata, resource, key)
    count = countOk and tonumber(count) or nil
    if not count or count ~= math.floor(count) or count < 0 or count > 4096 then return nil end
    local managed = 0
    for index = 0, count - 1 do
        local valueOk, value = trustedPcall(GetResourceMetadata, resource, key, index)
        if not valueOk then return nil end
        if type(value) == 'string'
            and value:gsub('\\', '/'):lower():sub(1, 13) == '@wails/stuff/'
        then
            managed = managed + 1
        end
    end
    return managed
end

function WailsSessionSecurityPrivate.sharedInstallerLiveMetadataMatches(expectEmpty)
    local countOk, resourceCount = trustedPcall(GetNumResources)
    resourceCount = countOk and tonumber(resourceCount) or nil
    if not resourceCount or resourceCount ~= math.floor(resourceCount)
        or resourceCount < 0 or resourceCount > 2048
    then
        return false
    end
    local catalog = expectEmpty == true and {} or WailsSessionSecurityPrivate.sharedInstallerResourceCatalog
    local seen = {}
    local luaPath = '@wails/stuff/shared/shared.lua'
    local jsPath = '@wails/stuff/shared/shared.js'
    local clientLoaderPath = '@wails/stuff/clientloader/clientloader.lua'
    for resourceIndex = 0, resourceCount - 1 do
        local nameOk, name = trustedPcall(GetResourceByFindIndex, resourceIndex)
        if not nameOk or type(name) ~= 'string' or #name < 1 or #name > 128 then return false end
        local markerMatches, markerCount =
            WailsSessionSecurityPrivate.sharedInstallerMetadataCount(name, 'wails_shared_integration', '6')
        local dependencyMatches =
            WailsSessionSecurityPrivate.sharedInstallerMetadataCount(name, 'dependency', 'Wails')
        local clientLua = WailsSessionSecurityPrivate.sharedInstallerMetadataCount(name, 'client_script', luaPath)
        local clientJs = WailsSessionSecurityPrivate.sharedInstallerMetadataCount(name, 'client_script', jsPath)
        local serverLua = WailsSessionSecurityPrivate.sharedInstallerMetadataCount(name, 'server_script', luaPath)
        local serverJs = WailsSessionSecurityPrivate.sharedInstallerMetadataCount(name, 'server_script', jsPath)
        local sharedLua = WailsSessionSecurityPrivate.sharedInstallerMetadataCount(name, 'shared_script', luaPath)
        local sharedJs = WailsSessionSecurityPrivate.sharedInstallerMetadataCount(name, 'shared_script', jsPath)
        local clientLoader = WailsSessionSecurityPrivate.sharedInstallerMetadataCount(
            name,
            'client_script',
            clientLoaderPath
        )
        local clientManaged = WailsSessionSecurityPrivate.sharedInstallerManagedPathCount(name, 'client_script')
        local serverManaged = WailsSessionSecurityPrivate.sharedInstallerManagedPathCount(name, 'server_script')
        local sharedManaged = WailsSessionSecurityPrivate.sharedInstallerManagedPathCount(name, 'shared_script')
        if markerMatches == nil or dependencyMatches == nil
            or clientLua == nil or clientJs == nil or serverLua == nil
            or serverJs == nil or sharedLua == nil or sharedJs == nil or clientLoader == nil
            or clientManaged == nil or serverManaged == nil or sharedManaged == nil
            or clientManaged ~= clientLua + clientJs + clientLoader
            or serverManaged ~= serverLua + serverJs
            or sharedManaged ~= sharedLua + sharedJs
        then
            return false
        end
        local entry = catalog[name]
        if name:lower() == 'monitor' then
            local guardMatches =
                WailsSessionSecurityPrivate.sharedInstallerMetadataCount(name, 'wails_shared_integration', 'guard')
            local unguarded = markerCount == 0 and clientLua == 0
            local guarded = markerCount == 1 and guardMatches == 1 and clientLua == 1
            if not (unguarded or guarded) or markerMatches ~= 0
                or clientJs ~= 0 or serverLua ~= 0 or serverJs ~= 0
                or sharedLua ~= 0 or sharedJs ~= 0 or clientLoader ~= 0
            then
                return false
            end
        elseif entry and entry.status == 'instrumented' then
            seen[name] = true
            if markerMatches ~= 1 or markerCount ~= 1
                or clientLua ~= (entry.clientLua and 1 or 0)
                or clientJs ~= (entry.clientJs and 1 or 0)
                or serverLua ~= (entry.serverLua and 1 or 0)
                or serverJs ~= (entry.serverJs and 1 or 0)
                or sharedLua ~= 0 or sharedJs ~= 0
            then
                return false
            end
        elseif markerMatches ~= 0 or markerCount ~= 0
            or clientLua ~= 0 or clientJs ~= 0 or serverLua ~= 0 or serverJs ~= 0
            or sharedLua ~= 0 or sharedJs ~= 0
        then
            return false
        end
    end
    for name, entry in pairs(catalog) do
        if entry.status == 'instrumented' and seen[name] ~= true then return false end
    end
    return true
end

function WailsSessionSecurityPrivate.scheduleSharedInstallerRestart(reason)
    if WailsSessionSecurityPrivate.sharedInstallerRestartRequested then
        return WailsSessionSecurityPrivate.sharedInstallerRestartScheduled == true
    end
    WailsSessionSecurityPrivate.sharedInstallerRestartRequested = true
    lockProtectionGate(reason or 'shared installer changes require a full FXServer restart')
    if GetResourceState('monitor') ~= 'started' then
        logWarn('No txAdmin monitor. Restart the complete FXServer process manually.')
        return false
    end
    local scheduleOk, scheduled = pcall(function()
        return ingress():wailsRestartAfterSharedInstall()
    end)
    if scheduleOk and scheduled == true then
        WailsSessionSecurityPrivate.sharedInstallerRestartScheduled = true
        logWarn('FXServer restarts in 5 seconds.')
        return true
    end
    logWarn('Auto-restart failed. Restart the complete FXServer process manually.')
    return false
end

WailsSessionSecurityPrivate.runSharedInstaller = function(mode, forceRestart)
    mode = mode or 'install'
    forceRestart = forceRestart == true
        or WailsSessionSecurityPrivate.sharedInstallerForceRestartPending == true
    if mode ~= 'install' and mode ~= 'uninstall' then
        logWarn('Shared installer: invalid mode.')
        return false
    end
    if WailsSessionSecurityPrivate.sharedInstallerInFlight then
        if mode == 'install' then WailsSessionSecurityPrivate.sharedInstallerReconcilePending = true end
        return false
    end
    if not WailsSessionSecurityPrivate.authConfigurationReady
        or not WailsSessionSecurityPrivate.integrityAccepted
    then
        return false
    end
    if mode == 'install' then
        if not WailsSessionSecurityPrivate.setSharedInstallerState('enabled') then
            WailsSessionSecurityPrivate.sharedInstallerAdmissionState = 'pending'
            lockProtectionGate('shared installer enable state could not be saved')
            return false
        end
        WailsSessionSecurityPrivate.sharedInstallerSkipAutomaticForBoot = false
    end
    local capturedSettings =
        WailsSessionSecurityPrivate.sharedInstallerSettingsFingerprint(Wails.RuntimeSettings)
    WailsSessionSecurityPrivate.sharedInstallerInFlight = true
    local encodeOk, ignoredResourcesJson = pcall(
        json.encode,
        Wails.RuntimeSettings.IgnoredScripts or {}
    )
    local blacklistOk, clientLoaderBlacklistJson = pcall(
        json.encode,
        Wails.RuntimeSettings.ClientLoaderBlacklist or {}
    )
    if not blacklistOk or type(clientLoaderBlacklistJson) ~= 'string' then
        clientLoaderBlacklistJson = '[]'
    end
    if not encodeOk or type(ignoredResourcesJson) ~= 'string' then
        WailsSessionSecurityPrivate.sharedInstallerInFlight = false
        WailsSessionSecurityPrivate.sharedInstallerAdmissionState = 'pending'
        WailsSessionSecurityPrivate.sharedInstallerRetryAfter =
            (GetGameTimer() + 5000) % WailsSessionSecurityPrivate.timerModulus
        logWarn('Shared installer: invalid IgnoredScripts.')
        return false
    end

    local callOk, result = pcall(function()
        return callIngress(function(installerMode, ignoredJson, autoClientLoaderEnabled, blacklistJson, requestId)
            ingress():wailsRunSharedInstaller(
                installerMode,
                ignoredJson,
                autoClientLoaderEnabled,
                blacklistJson,
                requestId
            )
        end, 35000, mode, ignoredResourcesJson, mode == 'install'
            and Wails.RuntimeSettings.AutoClientLoader == true, clientLoaderBlacklistJson)
    end)
    WailsSessionSecurityPrivate.sharedInstallerInFlight = false
    if not callOk or type(result) ~= 'table' or result.ok ~= true or type(result.data) ~= 'table' then
        local detail = callOk and result and result.error or 'installer call failed'
        WailsSessionSecurityPrivate.sharedInstallerAdmissionState =
            WailsSessionSecurityPrivate.sharedInstallerMutationPending
                and 'restart_pending' or 'pending'
        WailsSessionSecurityPrivate.sharedInstallerRetryAfter =
            (GetGameTimer() + 5000) % WailsSessionSecurityPrivate.timerModulus
        lockProtectionGate('shared installer inventory is unavailable')
        if WailsSessionSecurityPrivate.sharedInstallerMutationPending then
            WailsSessionSecurityPrivate.scheduleSharedInstallerRestart(
                'shared installer failed after changing one or more manifests'
            )
        end
        logWarn('Shared installer failed: ' .. tostring(detail))
        return false
    end

    local data = result.data
    data.restartRequired = false
    data.restartScheduled = false
    local changed = (tonumber(data.installed) or 0)
        + (tonumber(data.updated) or 0)
        + (tonumber(data.removed) or 0)
    if changed > 0 or forceRestart then
        WailsSessionSecurityPrivate.sharedInstallerMutationPending = true
    end

    local currentSettings =
        WailsSessionSecurityPrivate.sharedInstallerSettingsFingerprint(Wails.RuntimeSettings)
    if mode == 'install' and capturedSettings ~= currentSettings
    then
        WailsSessionSecurityPrivate.sharedInstallerAdmissionState = 'pending'
        WailsSessionSecurityPrivate.sharedInstallerReconcilePending = true
        if not WailsSessionSecurityPrivate.sharedInstallerRerunScheduled then
            WailsSessionSecurityPrivate.sharedInstallerRerunScheduled = true
            CreateThread(function()
                Wait(0)
                WailsSessionSecurityPrivate.sharedInstallerRerunScheduled = false
                WailsSessionSecurityPrivate.runSharedInstaller('install')
            end)
        end
        return false, data
    end

    if not WailsSessionSecurityPrivate.applySharedInstallerCoverage(data.coverage) then
        WailsSessionSecurityPrivate.sharedInstallerAdmissionState =
            WailsSessionSecurityPrivate.sharedInstallerMutationPending
                and 'restart_pending' or 'pending'
        if WailsSessionSecurityPrivate.sharedInstallerMutationPending then
            data.restartRequired = true
            data.restartScheduled = WailsSessionSecurityPrivate.scheduleSharedInstallerRestart(
                'shared installer changed manifests but returned an invalid security inventory'
            )
        else
            WailsSessionSecurityPrivate.sharedInstallerRetryAfter =
                (GetGameTimer() + 5000) % WailsSessionSecurityPrivate.timerModulus
            lockProtectionGate('shared installer security inventory is invalid')
        end
        logWarn('Shared installer returned an invalid security inventory.')
        return false
    end
    local errors = type(data.errors) == 'table' and data.errors or {}
    local clientLoader = type(data.clientLoader) == 'table' and data.clientLoader or {}
    local clientLoaderWarnings = type(clientLoader.warnings) == 'table' and clientLoader.warnings or {}
    for index = 1, #clientLoaderWarnings do
        local warning = clientLoaderWarnings[index]
        if type(warning) == 'table' and warning.reason == 'existing_clientloader_detected' then
            logWarn(('Auto Clientloader detected an existing loader in %s; the resource kept its own loader.')
                :format(tostring(warning.resource)))
        elseif type(warning) == 'table' and warning.reason == 'monitor_guard_unwritable' then
            logWarn('Could not write the txAdmin monitor manifest; injection guard for monitor is inactive.')
        elseif type(warning) == 'table' and warning.reason == 'custom_loader_detected' then
            logWarn(('%s loads its own client code with load() under a "@%s/..." chunk name. Wails cannot tie that code to a declared file, so it looks injected (AntiCodeInjection/AntiThreadInjection) and its server events are dropped. Use the chunk name "@@clientloader: <path>" and declare every loaded path in the clientloader {} manifest block, or add the resource to IgnoredScripts.')
                :format(tostring(warning.resource), tostring(warning.resource)))
        elseif type(warning) == 'table' and warning.reason == 'stale_clientloader_state' then
            logWarn(('Discarded an outdated Auto Clientloader state in %s; its manifest no longer contains the Wails loader.')
                :format(tostring(warning.resource)))
        end
    end
    if #errors > 0 then
        logWarn(('Shared installer: %d manifest error(s).'):format(#errors))
        for index = 1, math.min(#errors, 5) do
            local entry = errors[index]
            logWarn(('  %s: %s'):format(tostring(entry.resource), tostring(entry.error)))
        end
    end
    if #errors == 0 then
        local desiredState = mode == 'install' and 'enabled' or 'disabled'
        if not WailsSessionSecurityPrivate.setSharedInstallerState(desiredState) then
            WailsSessionSecurityPrivate.sharedInstallerAdmissionState =
                WailsSessionSecurityPrivate.sharedInstallerMutationPending
                    and 'restart_pending' or 'pending'
            if WailsSessionSecurityPrivate.sharedInstallerMutationPending then
                data.restartRequired = true
                data.restartScheduled = WailsSessionSecurityPrivate.scheduleSharedInstallerRestart(
                    'shared installer state could not be saved after manifest changes'
                )
            end
            return false, data
        end
        WailsSessionSecurityPrivate.sharedInstallerSkipAutomaticForBoot = mode == 'uninstall'
    end
    local operation = mode == 'install' and 'installed or updated' or 'removed'
    local statusLine = ('Shared integration: %d manifest(s) %s.'):format(changed, operation)
    if WailsSessionSecurityPrivate.sharedInstallerMutationPending then
        data.restartRequired = true
        if changed > 0 then logWarn(statusLine) end
        if forceRestart then logWarn('Auto Clientloader setting changed; full FXServer restart required.') end
        WailsSessionSecurityPrivate.sharedInstallerAdmissionState = 'restart_pending'
        data.restartScheduled = WailsSessionSecurityPrivate.scheduleSharedInstallerRestart(
            #errors == 0
                and 'shared installer changes require a full FXServer restart'
                or 'shared installer partially changed manifests before an error'
        )
    elseif #errors > 0 then
        WailsSessionSecurityPrivate.sharedInstallerAdmissionState = 'pending'
        WailsSessionSecurityPrivate.sharedInstallerRetryAfter =
            (GetGameTimer() + 5000) % WailsSessionSecurityPrivate.timerModulus
        lockProtectionGate('shared installer manifest reconciliation failed')
    else
        logDev(mode == 'install'
            and 'shared integration manifests already installed'
            or 'shared integration manifests already removed')
        local liveMatches = WailsSessionSecurityPrivate.sharedInstallerLiveMetadataMatches(
            mode == 'uninstall'
        )
        if not liveMatches then
            data.restartRequired = true
            WailsSessionSecurityPrivate.sharedInstallerAdmissionState = 'restart_pending'
            data.restartScheduled = WailsSessionSecurityPrivate.scheduleSharedInstallerRestart(
                'running resource metadata does not match the shared installer manifests'
            )
        else
            WailsSessionSecurityPrivate.sharedInstallerAdmissionState =
                WailsSessionSecurityPrivate.sharedInstallerStrictEligible
                    and 'strict_ready' or 'compatibility_ready'
            WailsSessionSecurityPrivate.sharedInstallerPolicyRevision =
                WailsSessionSecurityPrivate.controlPlanePolicyRevision
            WailsSessionSecurityPrivate.sharedInstallerReconcilePending = false
            WailsSessionSecurityPrivate.sharedInstallerForceRestartPending = false
            WailsSessionSecurityPrivate.sharedInstallerMutationPending = false
            WailsSessionSecurityPrivate.sharedInstallerRetryAfter = nil
            if WailsSessionSecurityPrivate.sharedInstallerAdmissionState == 'compatibility_ready' then
                local blockers = WailsSessionSecurityPrivate.sharedInstallerStrictBlockers
                logDev(('shared integration running in bounded startup compatibility; strict route coverage blocked by: %s')
                    :format(type(blockers) == 'table' and #blockers > 0
                        and table.concat(blockers, ', ')
                        or 'unknown'))
            end
        end
    end
    return #errors == 0, data
end

WailsSessionSecurityPrivate.ensureSharedInstallerReady = function()
    local state = WailsSessionSecurityPrivate.sharedInstallerAdmissionState
    if (state == 'strict_ready' or state == 'compatibility_ready')
        and not WailsSessionSecurityPrivate.sharedInstallerReconcilePending
        and WailsSessionSecurityPrivate.sharedInstallerPolicyRevision
            == WailsSessionSecurityPrivate.controlPlanePolicyRevision
    then
        return true
    end
    if state == 'restart_pending' then return false end
    if WailsSessionSecurityPrivate.sharedInstallerRetryAfter
        and not WailsSessionSecurityPrivate.timerReached(
            GetGameTimer(),
            WailsSessionSecurityPrivate.sharedInstallerRetryAfter
        )
    then
        return false
    end

    if not WailsSessionSecurityPrivate.sharedInstallerAutoRunDecisionMade then
        WailsSessionSecurityPrivate.sharedInstallerAutoRunDecisionMade = true
        WailsSessionSecurityPrivate.consumeSharedInstallerAutoRun()
    end
    if WailsSessionSecurityPrivate.sharedInstallerSkipAutomaticForBoot then
        if not WailsSessionSecurityPrivate.sharedInstallerLiveMetadataMatches(true) then
            WailsSessionSecurityPrivate.runSharedInstaller('uninstall')
            return false
        end
        if not WailsSessionSecurityPrivate.setSharedInstallerState('disabled') then
            WailsSessionSecurityPrivate.sharedInstallerAdmissionState = 'pending'
            WailsSessionSecurityPrivate.sharedInstallerRetryAfter =
                (GetGameTimer() + 5000) % WailsSessionSecurityPrivate.timerModulus
            lockProtectionGate('shared uninstall state could not be persisted safely')
            logWarn('Shared uninstall state could not be persisted.')
            return false
        end
        WailsSessionSecurityPrivate.sharedInstallerAdmissionState = 'compatibility_ready'
        WailsSessionSecurityPrivate.sharedInstallerPolicyRevision =
            WailsSessionSecurityPrivate.controlPlanePolicyRevision
        WailsSessionSecurityPrivate.sharedInstallerReconcilePending = false
        logWarn('Shared integration is disabled; target manifests are clean.')
        return true
    end

    local ready, data = WailsSessionSecurityPrivate.runSharedInstaller(
        'install',
        WailsSessionSecurityPrivate.sharedInstallerForceRestartPending
    )
    return ready == true
        and type(data) == 'table'
        and data.restartRequired ~= true
        and (WailsSessionSecurityPrivate.sharedInstallerAdmissionState == 'strict_ready'
            or WailsSessionSecurityPrivate.sharedInstallerAdmissionState == 'compatibility_ready')
end

WailsSessionSecurityPrivate.completeBootPreflight = function()
    if WailsSessionSecurityPrivate.protectionHardLockReason
        or WailsSessionSecurityPrivate.updatePending
        or not WailsSessionSecurityPrivate.requiredServerPermissionsReady
        or not WailsSessionSecurityPrivate.authConfigurationReady
    then
        return false
    end
    local preflightGeneration = WailsSessionSecurityPrivate.controlPlaneResyncGeneration
    if WailsSessionSecurityPrivate.bootPreflightComplete
        and WailsSessionSecurityPrivate.bootPreflightGeneration == preflightGeneration
    then
        return WailsSessionSecurityPrivate.integrityAccepted == true
    end
    WailsSessionSecurityPrivate.bootPreflightComplete = false
    WailsSessionSecurityPrivate.bootPreflightGeneration = nil
    if WailsSessionSecurityPrivate.bootPreflightInFlight then return false end

    WailsSessionSecurityPrivate.bootPreflightInFlight = true
    local preflightOk, completed = pcall(function()
        if WailsSessionSecurityPrivate.controlPlaneSessionMode == 'update_only'
            and not AUTO_UPDATE
        then
            lockProtectionGate('signed resource update is required but auto-update is disabled', true)
            return false
        end
        if AUTO_UPDATE then
            local updateScheduled, updateCheckComplete = checkForUpdate()
            if not updateCheckComplete then
                enterOfflineModeOrLockGate('signed update preflight unavailable')
                return false
            end
            if updateScheduled then
                WailsSessionSecurityPrivate.updatePending = true
                lockProtectionGate('verified resource update is pending restart')
                return false
            end
            if WailsSessionSecurityPrivate.controlPlaneSessionMode == 'update_only' then
                lockProtectionGate('update-only session returned no signed update', true)
                return false
            end
        end

        if not verifyIntegrity() then return false end
        local socketOk, socketConnected =
            pcall(function() return ingress():wailsIsConnected() end)
        if WailsSessionSecurityPrivate.controlPlaneResyncGeneration ~= preflightGeneration
            or WailsSessionSecurityPrivate.protectionHardLockReason
            or WailsSessionSecurityPrivate.updatePending
            or not WailsSessionSecurityPrivate.requiredServerPermissionsReady
            or not WailsSessionSecurityPrivate.authConfigurationReady
            or not socketOk
            or socketConnected ~= true
        then
            WailsSessionSecurityPrivate.integrityAccepted = false
            return false
        end
        WailsSessionSecurityPrivate.bootPreflightComplete = true
        WailsSessionSecurityPrivate.bootPreflightGeneration = preflightGeneration
        return true
    end)
    WailsSessionSecurityPrivate.bootPreflightInFlight = false
    if not preflightOk then
        WailsSessionSecurityPrivate.integrityAccepted = false
        WailsSessionSecurityPrivate.bootPreflightComplete = false
        WailsSessionSecurityPrivate.bootPreflightGeneration = nil
        lockProtectionGate('boot security preflight crashed')
        return false
    end
    return completed == true
end

function WailsSessionSecurityPrivate.banRefreshAuthorityLost(
    connectionEpoch,
    cacheMutationRevision,
    requireSocket
)
    if connectionEpoch ~= WailsSessionSecurityPrivate.controlPlaneConnectionEpoch
        or not WailsSessionSecurityPrivate.authConfigurationReady
        or (requireSocket and not ingress():wailsIsConnected())
    then
        return 'fault'
    end
    if cacheMutationRevision ~= WailsSessionSecurityPrivate.banCacheMutationRevision then
        return 'stale'
    end
    return nil
end

WailsSessionSecurityPrivate.validateBanSnapshot = function(data)
    local validatedSet = {}
    local identifierCount = 0
    local banCount = 0
    local expectedBanCount = #data
    if expectedBanCount > 100000 then error('oversized ban snapshot') end
    for index, ban in pairs(data) do
        if type(index) ~= 'number'
            or index ~= math.floor(index)
            or index < 1
            or index > expectedBanCount
            or type(ban) ~= 'table'
            or type(ban.id) ~= 'string'
            or #ban.id < 1
            or #ban.id > 128
            or type(ban.detectionType) ~= 'string'
            or #ban.detectionType < 1
            or #ban.detectionType > 64
            or type(ban.playerLicense) ~= 'string'
            or #ban.playerLicense < 1
            or #ban.playerLicense > 512
            or type(ban.identifiers) ~= 'table'
            or (ban.appealDiscordUrl ~= nil and type(ban.appealDiscordUrl) ~= 'string')
        then
            error('malformed ban snapshot record')
        end
        banCount = banCount + 1
        local expectedIdentifierCount = #ban.identifiers
        if expectedIdentifierCount > 128 then error('oversized ban identifier snapshot') end

        local cacheEntry = {
            category = ban.detectionType,
            banId = ban.id,
            appealDiscordUrl = ban.appealDiscordUrl,
        }
        local seenIdentifiers = 0
        for identifierIndex, identifier in pairs(ban.identifiers) do
            if type(identifierIndex) ~= 'number'
                or identifierIndex ~= math.floor(identifierIndex)
                or identifierIndex < 1
                or identifierIndex > expectedIdentifierCount
                or type(identifier) ~= 'table'
                or type(identifier.type) ~= 'string'
                or #identifier.type < 1
                or #identifier.type > 32
                or type(identifier.value) ~= 'string'
                or #identifier.value < 1
                or #identifier.value > 512
            then
                error('malformed ban identifier snapshot')
            end
            seenIdentifiers = seenIdentifiers + 1
            validatedSet[identifier.value] = cacheEntry
            identifierCount = identifierCount + 1
        end
        if seenIdentifiers ~= expectedIdentifierCount then
            error('sparse ban identifier snapshot')
        end
        validatedSet[ban.playerLicense] = cacheEntry
    end
    if banCount ~= expectedBanCount then error('sparse ban snapshot') end
    return validatedSet, identifierCount
end

refreshBanList = function(connectionEpoch, cacheMutationRevision) LPH_ATTRIBUTES(PRESET(FAST))
    if not OFFLINE_STATE.spoolHealthy then
        lockProtectionGate('offline ban spool requires operator intervention', true)
        return false
    end
    local authorityLoss = WailsSessionSecurityPrivate.banRefreshAuthorityLost(connectionEpoch, cacheMutationRevision, false)
    if authorityLoss == 'fault' then
        enterOfflineModeOrLockGate('ban list refresh lost its control-plane authority')
        return false
    elseif authorityLoss then
        logDev('ban list refresh superseded by a newer cache publication')
        return false
    end
    if not ingress():wailsIsConnected() then
        enterOfflineModeOrLockGate(WailsSessionSecurityPrivate.connectionLostReason())
        return false
    end

    local knownDigest = nil
    local reusable = WailsSessionSecurityPrivate.lastBanSnapshot
    if type(reusable) == 'table'
        and WailsSessionSecurityPrivate.timerElapsed(GetGameTimer(), reusable.validatedAt)
            < WailsSessionSecurityPrivate.BAN_SNAPSHOT_REUSE_MAX_MS
    then
        knownDigest = reusable.digest
    end
    local result = callIngress(function(requestId)
        ingress():wailsFetchBans(knownDigest, requestId)
    end, 12000)

    local authorityLoss = WailsSessionSecurityPrivate.banRefreshAuthorityLost(connectionEpoch, cacheMutationRevision, true)
    if authorityLoss == 'fault' then
        enterOfflineModeOrLockGate('ban list refresh lost its control-plane authority')
        return false
    elseif authorityLoss then
        logDev('ban list refresh superseded by a newer cache publication')
        return false
    end
    if not result.ok then
        logDev('ban list refresh failed: ' .. tostring(result.error or 'no data'))
        enterOfflineModeOrLockGate('ban list refresh failed')
        return false
    end
    local snapshotOk, set, count
    if result.unchanged == true then
        if knownDigest == nil or result.banDigest ~= knownDigest
        then
            logDev('ban list refresh rejected an unexpected unchanged response')
            WailsSessionSecurityPrivate.resyncAfterControlPlaneFault(
                'malformed ban list response'
            )
            return false
        end
        snapshotOk, set, count = true, reusable.set, reusable.count
    else
        if type(result.data) ~= 'table' then
            logDev('ban list refresh rejected a malformed response')
            WailsSessionSecurityPrivate.resyncAfterControlPlaneFault(
                'malformed ban list response'
            )
            return false
        end
        snapshotOk, set, count = pcall(WailsSessionSecurityPrivate.validateBanSnapshot, result.data)
    end
    if not snapshotOk then
        logDev('ban list refresh rejected a malformed snapshot')
        WailsSessionSecurityPrivate.resyncAfterControlPlaneFault(
            'malformed ban list snapshot'
        )
        return false
    end
    local authorityLoss = WailsSessionSecurityPrivate.banRefreshAuthorityLost(connectionEpoch, cacheMutationRevision, true)
    if authorityLoss == 'fault' then
        enterOfflineModeOrLockGate('ban list refresh lost its control-plane authority')
        return false
    elseif authorityLoss then
        logDev('ban list refresh superseded by a newer cache publication')
        return false
    end

    local authoritativeSet = set
    local mergedSet = {}
    for identifier, cacheEntry in pairs(authoritativeSet) do
        mergedSet[identifier] = cacheEntry
    end

    local queueFlushed, queueStatus = flushOfflineBanQueue()
    if not queueFlushed then
        local socketOk, socketConnected = pcall(function()
            return ingress():wailsIsConnected()
        end)
        if not socketOk or socketConnected ~= true then
            enterOfflineModeOrLockGate(
                'license server connection lost during queued ban reconciliation'
            )
        elseif queueStatus ~= 'busy'
            and not OFFLINE_STATE.announcedReconciliationFailure
        then
            OFFLINE_STATE.announcedReconciliationFailure = true
            logWarn('Queued ban reconciliation is pending; retrying on the active license session.')
        elseif queueStatus == 'busy' then
            logDev('ban-list publication deferred while a live ban worker owns a durable record')
        else
            logDev('queued ban reconciliation retry remains pending on the active license session')
        end
        return false
    end
    OFFLINE_STATE.mergeReconciliationOverlay(mergedSet, authoritativeSet)

    local authorityLoss = WailsSessionSecurityPrivate.banRefreshAuthorityLost(connectionEpoch, cacheMutationRevision, true)
    if authorityLoss == 'fault' then
        enterOfflineModeOrLockGate('ban list refresh lost its control-plane authority')
        return false
    elseif authorityLoss then
        logDev('ban list refresh superseded by a newer cache publication')
        return false
    end
    bannedIdentifiers = mergedSet
    banListLoaded = true
    if result.unchanged ~= true then
        WailsSessionSecurityPrivate.lastBanSnapshot =
            type(result.banDigest) == 'string' and result.banDigest:match('^[a-f0-9]+$') ~= nil
                and #result.banDigest == 64
                and { digest = result.banDigest, set = authoritativeSet, count = count, validatedAt = GetGameTimer() }
                or nil
    end
    WailsSessionSecurityPrivate.banCacheMutationRevision =
        WailsSessionSecurityPrivate.banCacheMutationRevision + 1
    if OFFLINE_STATE.active then
        OFFLINE_STATE.active = false
        OFFLINE_STATE.localBanOnly = false
        OFFLINE_STATE.deadlineEnforced = false
    end
    WailsSessionSecurityPrivate.finishControlPlaneInterruption()
    openProtectionGate()
    logDev(('ban list refreshed: %d banned identifiers'):format(count))
    return true, true
end

WailsSessionSecurityPrivate.refreshBanListSafely = function(force)
    if WailsSessionSecurityPrivate.banRefreshInFlight then return false end
    local startedAt = GetGameTimer()
    if force ~= true
        and WailsSessionSecurityPrivate.lastBanRefreshStartedAt ~= nil
        and WailsSessionSecurityPrivate.timerElapsed(
            startedAt,
            WailsSessionSecurityPrivate.lastBanRefreshStartedAt
        ) < WailsSessionSecurityPrivate.banRefreshMinimumIntervalMs
    then
        return false
    end
    WailsSessionSecurityPrivate.lastBanRefreshStartedAt = startedAt
    WailsSessionSecurityPrivate.banRefreshInFlight = true
    local connectionEpoch = WailsSessionSecurityPrivate.controlPlaneConnectionEpoch
    local cacheMutationRevision = WailsSessionSecurityPrivate.banCacheMutationRevision
    local refreshOk, refreshed = pcall(
        refreshBanList,
        connectionEpoch,
        cacheMutationRevision
    )
    WailsSessionSecurityPrivate.banRefreshInFlight = false
    WailsSessionSecurityPrivate.initialBanListRefreshSettled = true
    if not refreshOk then
        logDev('ban list refresh raised an internal error')
        lockProtectionGate('ban list refresh crashed')
        return false
    end
    return refreshed == true
end

function Wails:drawLogo()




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
    while true do
        Wait(15000)
        pcall(WailsSessionSecurityPrivate.setupRemind, GetGameTimer())
    end
end)

CreateThread(function()
    if resourceName ~= 'Wails' then
        pcall(WailsSessionSecurityPrivate.setupNote, 'folder_name', resourceName, true)
        reportServerTamper('resource renamed to "' .. tostring(resourceName) .. '"')
        return
    end
    if not checkRequiredServerPermissions() then return end
    if not OFFLINE_STATE.loadSpool() then
        logWarn('The offline ban spool in stuff/server could not be read or is invalid; protection stays locked.')
        lockProtectionGate('offline ban spool is invalid or overflowed', true)
        return
    end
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

    pcall(function() ingress():wailsSetLogMode(DEV) end)

    local DEBUG_TOOL_SCAN_TIMEOUT_MS = 20000
    local function scanDebugTools()
        local scanResult = callIngress(function(requestId)
            ingress():wailsCheckDebugTools(requestId)
        end, DEBUG_TOOL_SCAN_TIMEOUT_MS)
        if scanResult.ok == true and type(scanResult.tool) == 'string' then return scanResult.tool end
        return nil
    end
    local debugToolOk, foundTool = pcall(scanDebugTools)
    if debugToolOk and foundTool then
        reportServerTamper('debug/analysis tool detected: ' .. tostring(foundTool))
        return
    end
    local DEBUG_TOOL_RESCAN_INTERVAL_MS = 90000
    CreateThread(function()
        while true do
            Wait(DEBUG_TOOL_RESCAN_INTERVAL_MS)
            local rescanOk, rescanTool = pcall(scanDebugTools)
            if rescanOk and rescanTool then
                reportServerTamper('debug/analysis tool detected (periodic scan): ' .. tostring(rescanTool))
                return
            end
        end
    end)

    if not runExperimentalChecks() then return end
    installTraceTripwire()
    installConsoleListenerTripwire()
    verifyConsoleListenerInDev()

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
    local BOOT_TRANSPORT_GRACE_MS = 30000
    local bootTransportGraceUntil = nil
    local transportOutageAnnounced = false
    local connected, connectFailure = connect()
    if not connected then
        local failureCode = type(connectFailure) == 'table'
            and tostring(connectFailure.errorCode or '')
            or ''
        if failureCode == 'previous_session_active' then
            lockProtectionGate('previous session of this server is still closing; reconnecting')
        elseif failureCode == 'auth_request_timeout' or failureCode == 'auth_network_error' then
            bootTransportGraceUntil = GetGameTimer() + BOOT_TRANSPORT_GRACE_MS
            lockProtectionGate('waiting for the first license server response; retrying')
        elseif failureCode ~= '' then
            lockProtectionGate('license server refused the connection (' .. failureCode .. ')')
        else
            lockProtectionGate('license server is unavailable')
        end
        logInitialConnectFailure(connectFailure)
    end

    if connected and WailsSessionSecurityPrivate.completeBootPreflight()
        and WailsSessionSecurityPrivate.ensureSharedInstallerReady()
    then
        WailsSessionSecurityPrivate.refreshBanListSafely(true)
    end

    local recoveryBackoffMs = WailsSessionSecurityPrivate.reconnectInitialBackoffMs
    local nextRecoveryAt = GetGameTimer()
        + WailsSessionSecurityPrivate.reconnectInitialBackoffMs
    local nextHeartbeatAt =
        GetGameTimer() + WailsSessionSecurityPrivate.heartbeatIntervalMs
    while true do
        Wait(WailsSessionSecurityPrivate.reconnectPollMs)
        local now = GetGameTimer()
        local socketCheckOk, socketConnected = pcall(function()
            return ingress():wailsIsConnected()
        end)
        local hardLocked =
            WailsSessionSecurityPrivate.protectionHardLockReason ~= nil
        local recoveryPending = not hardLocked
            and (
                not socketCheckOk
                or socketConnected ~= true
                or not protectionGateOpen
                or OFFLINE_STATE.active
            )

        if recoveryPending
            and WailsSessionSecurityPrivate.timerReached(now, nextRecoveryAt)
        then
            local recovered = heartbeat()
            now = GetGameTimer()
            if recovered then
                bootTransportGraceUntil = nil
                transportOutageAnnounced = false
                recoveryBackoffMs =
                    WailsSessionSecurityPrivate.reconnectInitialBackoffMs
                nextRecoveryAt = now
                nextHeartbeatAt =
                    now + WailsSessionSecurityPrivate.heartbeatIntervalMs
            else
                if bootTransportGraceUntil
                    and not transportOutageAnnounced
                    and WailsSessionSecurityPrivate.timerReached(now, bootTransportGraceUntil)
                then
                    transportOutageAnnounced = true
                    logWarn(('Still no answer from the license server after %d seconds - check the outbound network connection of this server.'):format(
                        math.floor(BOOT_TRANSPORT_GRACE_MS / 1000)
                    ))
                    pcall(WailsSessionSecurityPrivate.setupNote, 'license_server_unreachable', nil, false)
                end
                local jitterMax = math.floor(recoveryBackoffMs / 4)
                local requestedDelayMs =
                    WailsSessionSecurityPrivate.requestedReconnectDelayMs
                WailsSessionSecurityPrivate.requestedReconnectDelayMs = 0
                local retryDelayMs = math.max(
                    recoveryBackoffMs + math.random(0, jitterMax),
                    requestedDelayMs
                )
                nextRecoveryAt = now
                    + retryDelayMs
                recoveryBackoffMs = math.min(
                    recoveryBackoffMs * 2,
                    WailsSessionSecurityPrivate.reconnectMaximumBackoffMs
                )
            end
        elseif WailsSessionSecurityPrivate.timerReached(now, nextHeartbeatAt) then
            local healthy = heartbeat()
            now = GetGameTimer()
            nextHeartbeatAt =
                now + WailsSessionSecurityPrivate.heartbeatIntervalMs
            if not healthy and not hardLocked then
                recoveryBackoffMs =
                    WailsSessionSecurityPrivate.reconnectInitialBackoffMs
                nextRecoveryAt =
                    now + WailsSessionSecurityPrivate.reconnectInitialBackoffMs
            end
        end
    end
end)

CreateThread(function()
    while true do
        Wait(BAN_REFRESH_INTERVAL_MS)
        if WailsSessionSecurityPrivate.completeBootPreflight() then
            WailsSessionSecurityPrivate.refreshBanListSafely()
        end
    end
end)

CreateThread(function()
    while true do
        Wait(math.random(3000, 8000))

        local metaOk, metaReason = checkMetatables()
        local artifactOk, artifactReason = checkNoCrackToolArtifacts()
        local scriptsOk, scriptsReason = checkServerScriptAllowList()
        local clientScriptsOk, clientScriptsReason = checkClientScriptAllowList()

        if not metaOk then
            latchPendingServerTamper(metaReason)
        elseif not artifactOk then
            latchPendingServerTamper(artifactReason)
        elseif not scriptsOk then
            latchPendingServerTamper(scriptsReason)
        elseif not clientScriptsOk then
            latchPendingServerTamper(clientScriptsReason)
        end

        runExperimentalChecks()
        pcall(WailsSessionSecurityPrivate.observeTamperSurface)
    end
end)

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

local HEALTH_REPORT_INTERVAL_MS = 60000

local function buildHealthChecks()
    return {
        configLoaded = next(detectionConfig) ~= nil,
        banListReady = banListLoaded,
    }
end

local function sendHealthReport()
    if not ingress():wailsIsConnected() then return false end
    local payload = json.encode({
        version = WAILS_VERSION,
        checks = buildHealthChecks(),
    })
    local result = callIngress(function(p, requestId)
        ingress():wailsReportHealth(p, requestId)
    end, 12000, payload)
    if not result.ok then
        logDev('health report failed: ' .. tostring(result.error or 'unknown error'))
        return false
    end
    return true
end

CreateThread(function()
    while not WailsSessionSecurityPrivate.initialBanListRefreshSettled do
        Wait(250)
    end
    while not sendHealthReport() do
        Wait(5000)
    end
    while true do
        Wait(HEALTH_REPORT_INTERVAL_MS)
        sendHealthReport()
    end
end)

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

local BAN_SOLO_BUCKET_BASE = 2000000000
local heartbeatContainment = {
    bucketBase = 2050000000,
}
local SPAWN_SOLO_BUCKET_BASE = 2100000000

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

-- move together with HEARTBEAT_FIRST_MISS_GRACE_MS
local TRANSPORT_INIT_TIMEOUT_MS = 500000
local TRANSPORT_SPAWN_TIMEOUT_MS = 30000
local TRANSPORT_SPAWN_MOVE_THRESHOLD_SQ = 0.0025
local TRANSPORT_SPAWN_HEADING_THRESHOLD_DEG = 1.0
local TRANSPORT_LOOP_INTERVAL_MS = 100
WailsSessionSecurityPrivate.BOOTSTRAP_ISOLATION_REASSERT_MS = 2000
WailsSessionSecurityPrivate.BOOTSTRAP_ISOLATION_ROTATE_EVERY_CHECKS = 3
local HEARTBEAT_FIRST_MISS_GRACE_MS = 500000
WailsSessionSecurityPrivate.bootstrapWatchdogLastCheckAt = GetGameTimer()

WailsSessionSecurityPrivate.extendBootstrapDeadline = function(deadline, extensionMs)
    if type(deadline) ~= 'number' or deadline == 0
        or type(extensionMs) ~= 'number' or extensionMs <= 0
    then
        return deadline
    end
    return (deadline + extensionMs) % WailsSessionSecurityPrivate.timerModulus
end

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

WailsSessionSecurityPrivate.noteBootstrapWatchdogTick = function(now) LPH_ATTRIBUTES(PRESET(FAST))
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

function WailsSessionSecurityPrivate.sanitizeDetectedVehicle(src)
    return sendSecureControl(src, 'vehicle_sanitize', {})
end

function WailsSessionSecurityPrivate.broadcastBanHologram(excludeSrc, position)
    if type(position) ~= 'table'
        or type(position.x) ~= 'number' or type(position.y) ~= 'number' or type(position.z) ~= 'number'
    then
        return
    end
    local radiusSq = 60.0 * 60.0
    for _, playerId in ipairs(GetPlayers()) do
        local recipient = tonumber(playerId)
        if recipient and recipient ~= excludeSrc then
            local recipientState = Wails.GetTrustedPlayerState(recipient)
            if recipientState and recipientState.position then
                local dx = recipientState.position.x - position.x
                local dy = recipientState.position.y - position.y
                local dz = recipientState.position.z - position.z
                if (dx * dx + dy * dy + dz * dz) <= radiusSq then
                    sendSecureControl(recipient, 'ban_hologram', { x = position.x, y = position.y, z = position.z })
                end
            end
        end
    end
end

WailsSessionSecurityPrivate.antiEspSent = {}
function WailsSessionSecurityPrivate.pushAntiEsp(target)
    if not target then return false end
    local enabled = type(Wails.RuntimeSettings) == 'table' and Wails.RuntimeSettings.AntiESP == true
        and not WailsSessionSecurityPrivate.hasGameplayBypass(target, 'AntiESP')
    local sent = WailsSessionSecurityPrivate.antiEspSent[target] == true
    if not enabled and not sent then return false end
    local delivered = sendSecureControl(target, 'anti_esp', { enabled = enabled })
    if delivered then
        WailsSessionSecurityPrivate.antiEspSent[target] = enabled or nil
    end
    return delivered
end

WailsSessionSecurityPrivate.routingSecrets = {}
WailsSessionSecurityPrivate.ROUTING_ACK_DEADLINE_MS = 30000
WailsSessionSecurityPrivate.ROUTING_PLAINTEXT_GRACE_MS = 10000
function WailsSessionSecurityPrivate.routingEnvelope(target)
    if not target then return nil end
    local epoch = WailsSessionSecurityPrivate.connectionEpochs[target]
        or WailsSessionSecurityPrivate.ensureConnectionEpoch(target)
    if epoch == nil then return nil end
    local record = WailsSessionSecurityPrivate.routingSecrets[target]
    if record == nil or record.epoch ~= epoch then
        local ok, secret = pcall(function() return ingress():wailsRoutingSecret() end)
        if not ok or type(secret) ~= 'string' or #secret ~= 32 or secret:match('^[0-9a-f]+$') == nil then
            WailsSessionSecurityPrivate.routingSecrets[target] = nil
            return nil
        end
        record = { secret = secret, epoch = epoch, pushedAt = GetGameTimer() }
        WailsSessionSecurityPrivate.routingSecrets[target] = record
    end
    local envelope = { secret = record.secret }
    local seeds = WailsSessionSecurityPrivate.routingSeeds
    if seeds ~= nil then envelope.seed = seeds.real end
    return envelope
end

function WailsSessionSecurityPrivate.confirmRoutingSecret(src, body)
    local record = WailsSessionSecurityPrivate.routingSecrets[src]
    if type(body) ~= 'table' or record == nil
        or record.epoch ~= WailsSessionSecurityPrivate.connectionEpochs[src]
        or body.secret ~= record.secret
    then
        return false
    end
    record.confirmed = true
    record.confirmedAt = GetGameTimer()
    return true
end

function WailsSessionSecurityPrivate.liveRoutingRecord(serverId)
    local target = tonumber(serverId)
    local record = target and WailsSessionSecurityPrivate.routingSecrets[target] or nil
    if record == nil
        or record.epoch ~= WailsSessionSecurityPrivate.connectionEpochs[target]
        or GetPlayerName(target) == nil
    then
        return nil
    end
    return record
end

function WailsSessionSecurityPrivate.enforcedRoutingSecret(serverId)
    local record = WailsSessionSecurityPrivate.liveRoutingRecord(serverId)
    if record == nil then return false end
    if record.confirmed == true then return record.secret end
    if record.pushedAt ~= nil and WailsSessionSecurityPrivate.timerElapsed(
        GetGameTimer(), record.pushedAt
    ) >= WailsSessionSecurityPrivate.ROUTING_ACK_DEADLINE_MS then
        return record.secret
    end
    return false
end

function WailsSessionSecurityPrivate.plaintextRouteState(serverId)
    local record = WailsSessionSecurityPrivate.liveRoutingRecord(serverId)
    if record == nil then return 'allow' end
    local now = GetGameTimer()
    if record.confirmed == true then
        if record.confirmedAt ~= nil and WailsSessionSecurityPrivate.timerElapsed(
            now, record.confirmedAt
        ) >= WailsSessionSecurityPrivate.ROUTING_PLAINTEXT_GRACE_MS then
            return 'ban'
        end
        return 'allow'
    end
    if record.pushedAt ~= nil and WailsSessionSecurityPrivate.timerElapsed(
        now, record.pushedAt
    ) >= WailsSessionSecurityPrivate.ROUTING_ACK_DEADLINE_MS then
        return 'drop'
    end
    return 'allow'
end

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
        bootstrapIsolationReassertAt = now + WailsSessionSecurityPrivate.BOOTSTRAP_ISOLATION_REASSERT_MS,
        bootstrapIsolationChecks = 0,
        heartbeatIsolation = nil,
    }

    local existingPed = src and GetPlayerPed(src)
    if existingPed and existingPed ~= 0 then
        state.spawned = true
        state.initDeadline = now + TRANSPORT_INIT_TIMEOUT_MS
        state.heartbeatDeadline = now + HEARTBEAT_FIRST_MISS_GRACE_MS
        state.spawnIsolation = placePlayerInSoloSession(src, SPAWN_SOLO_BUCKET_BASE, 'bootstrap', 100)
    else
        state.spawnIsolation = placePlayerInSoloSession(src, SPAWN_SOLO_BUCKET_BASE, 'bootstrap', 100)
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

heartbeatContainment.restore = function(src) LPH_ATTRIBUTES(PRESET(FAST))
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
        state.spawned = true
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

