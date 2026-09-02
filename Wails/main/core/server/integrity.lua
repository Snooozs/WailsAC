
-- ---------------------------------------------------------------------------
-- Resource integrity check (anti-crack). Reads the fixed security-critical resource set, hashes
-- every exact file through ingress.js's captured Node crypto module, and sends only the bounded
-- SHA-256 manifest. Complete post-Luraph/js-confuser artifacts exceeded the former 2 MiB frame and
-- made Lua JSON encoding hitch the server thread. The Panel independently derives expected hashes
-- from its immutable signed VersionBundle and remains the authority for the verdict.
-- ---------------------------------------------------------------------------
local INTEGRITY_CHECK_FILES = {
    'fxmanifest.lua',
    'stuff/server/server.lua',
    'stuff/server/ingress.js',
    'stuff/client/client.lua',
    'stuff/clientloader/clientloader.lua',
    'stuff/shared/shared.lua',
    'stuff/shared/shared.js',
    'web/ui.html',
    -- Was 'web/secure-transport.js' — that file's code now lives inside ui.js (merged 2026-07-22),
    -- so this entry moved with it rather than being dropped. Otherwise the browser-side transport
    -- crypto code would go from checked to silently unchecked as a side effect of the merge.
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

-- One automatic restart per target version. A bundle that installs but still cannot authenticate
-- would otherwise put every customer server into an update-restart loop, which is worse than the
-- outage this whole path exists to prevent. The marker is written before the restart is requested,
-- so a crash between the two still counts as the attempt.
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

-- A resource that cannot authenticate because it is older than the control plane still has one way
-- out: the legacy update-only session. It grants nothing beyond fetching a bundle this resource
-- verifies by signature itself, so accepting one after a failed auth adds no trust. Without it an
-- outdated fleet stays down until someone opens an SSH session on every box.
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
        -- `skip-once` is the legacy one-boot state and is migrated to the persistent disabled
        -- state after clean live metadata is proven. Do not clear either value here: a Wails-only
        -- restart still sees target VMs with their old hooks and must remain fail-closed.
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
        if entry and entry.status == 'instrumented' then
            seen[name] = true
            if markerMatches ~= 1 or markerCount ~= 1 or dependencyMatches < 1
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
        -- An explicit install is the only transition out of persistent disabled mode. Persist it
        -- before any worker mutation so a partial install is repaired on the next boot instead of
        -- leaving installed hooks behind while automatic reconciliation remains disabled.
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
        -- The worker used an older policy snapshot. Its atomic per-file writes may already have
        -- changed disk state, so keep admission closed and serialize one latest-policy rerun before
        -- deciding whether the process must restart.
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
            -- Disabled state can survive an interrupted old uninstall or a Wails-only restart.
            -- Reconcile disk towards the disabled target first; runSharedInstaller then requests
            -- exactly the full restart needed to activate those clean manifests.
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

-- Pulls the license's ban list from the Panel (the getBans path) and rebuilds the local
-- identifier→reason cache checked at playerConnecting. Requires an open ingress socket; a failed
-- refresh keeps the previous cache rather than wiping it (fail-safe: never accidentally un-ban
-- everyone because one round-trip failed).
-- A refresh can lose its authority for two very different reasons. Losing the socket, the auth
-- configuration or the connection epoch is a control-plane fault and must enter offline mode. A
-- concurrent cache publish only means this snapshot is stale: the correct answer is to drop it and
-- let the next scheduled refresh win, not to announce a connection loss and start a reconnect.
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

refreshBanList = function(connectionEpoch, cacheMutationRevision)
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
        enterOfflineModeOrLockGate('license server connection lost')
        return false
    end

    local result = callIngress(function(requestId)
        ingress():wailsFetchBans(requestId)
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
        -- A live WebSocket is not enough to prove the ban snapshot is current. Advance the same
        -- bounded offline deadline on API/handler failures so a half-working ingress connection
        -- cannot leave admission open against a stale cache indefinitely.
        enterOfflineModeOrLockGate('ban list refresh failed')
        return false
    end
    if type(result.data) ~= 'table' then
        logDev('ban list refresh rejected a malformed response')
        WailsSessionSecurityPrivate.resyncAfterControlPlaneFault(
            'malformed ban list response'
        )
        return false
    end

    local snapshotOk, set, count = pcall(function()
        local validatedSet = {}
        local identifierCount = 0
        local banCount = 0
        local expectedBanCount = #result.data
        if expectedBanCount > 100000 then error('oversized ban snapshot') end
        for index, ban in pairs(result.data) do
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

            -- The reconnect-rejection card only shows this short category, never ban.reason.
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
    end)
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

    -- Keep the authoritative response staged until every queued upload and every epoch/mutation
    -- fence has completed. Publishing before the flush yields allowed a reconnect or a concurrent
    -- local ban to leave a stale/partial replacement cache visible even though the refresh later
    -- returned false.
    local authoritativeSet = set
    local mergedSet = {}
    for identifier, cacheEntry in pairs(authoritativeSet) do
        mergedSet[identifier] = cacheEntry
    end

    -- Admission remains closed while this yields through serial uploads. A failed/partial flush
    -- leaves OFFLINE_STATE.active set and the queue/identifier overlay intact.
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
            -- A rejected evidence/ban request is not a lost license session. Keep admission closed
            -- and retry the durable record over this same authenticated socket; reconnecting would
            -- only repeat auth while misreporting an application-level reconciliation failure as
            -- a control-plane outage.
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
    WailsSessionSecurityPrivate.banCacheMutationRevision =
        WailsSessionSecurityPrivate.banCacheMutationRevision + 1
    -- Confirmed back only after both a fresh snapshot and complete queued-ban persistence.
    if OFFLINE_STATE.active then
        OFFLINE_STATE.active = false
        OFFLINE_STATE.deadlineEnforced = false
    end
    WailsSessionSecurityPrivate.finishControlPlaneInterruption()
    openProtectionGate()
    logDev(('ban list refreshed: %d banned identifiers'):format(count))
    return true, true
end

-- `force` is for the boot load and operator-driven unbans, which must reach the Panel immediately.
-- Every recurring caller (periodic refresh, recovery heartbeat) goes through the interval floor so
-- a locally queued ban cannot turn into a request storm against the Panel's getBans work budget.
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
    if not OFFLINE_STATE.loadSpool() then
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
    local BOOT_TRANSPORT_GRACE_MS = 30000
    local bootTransportGraceUntil = nil
    local transportOutageAnnounced = false
    local connected, connectFailure = connect()
    if not connected then
        -- Distinguish a real outage from a refusal the license server explained. Saying
        -- "unavailable" for a self-healing restart collision sent operators hunting a server
        -- fault that did not exist.
        local failureCode = type(connectFailure) == 'table'
            and tostring(connectFailure.errorCode or '')
            or ''
        if failureCode == 'previous_session_active' then
            lockProtectionGate('previous session of this server is still closing; reconnecting')
        elseif failureCode == 'auth_request_timeout' or failureCode == 'auth_network_error' then
            -- The gate still closes - fail-closed is not negotiable. Only the wording is held
            -- back: a single request lost on the way out recovers on the retry seconds later, and
            -- announcing a dead license server for that sends the operator after a fault that is
            -- not there. If it is still failing when the grace expires, the loop below says so.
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
        -- The installer/catalog and live FiveM metadata must agree before refreshBanList is allowed
        -- to open admission. Recovery heartbeats run the same ensure path after transient auth loss.
        WailsSessionSecurityPrivate.refreshBanListSafely(true)
    end

    -- Boot-time self-update — gated by the hardcoded AUTO_UPDATE switch above. It overwrites this
    -- resource's own files (SaveResourceFile) and then self-restarts. The restart runs on a delay,
    -- after boot has settled, to avoid a re-entrant `ensure` during initialisation.
    -- checkForUpdate() has already replaced the on-disk files when it returns true, while this
    -- Lua VM still reports the old WAILS_VERSION until the delayed ensure runs. Comparing in that
    -- short window would falsely report the new files against the old version's bundle.
    -- Poll only the local JS socket state at low cost so a close is noticed within 250ms rather
    -- than after the next 15s heartbeat. Actual auth/WS retries use bounded exponential backoff
    -- with jitter: fast for a one-off deploy/restart, capped at 5s during a real outage so a fleet
    -- cannot hammer ingress. A hard security/config lock keeps the ordinary heartbeat cadence.
    local recoveryBackoffMs = WailsSessionSecurityPrivate.reconnectInitialBackoffMs
    -- The boot thread already made one auth attempt immediately above. Do not duplicate it in the
    -- first scheduler tick; start the bounded backoff after the initial delay.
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

-- Periodic ban-list refresh so the enforcement cache tracks Panel-side bans/unbans over time.
CreateThread(function()
    while true do
        Wait(BAN_REFRESH_INTERVAL_MS)
        if WailsSessionSecurityPrivate.completeBootPreflight() then
            WailsSessionSecurityPrivate.refreshBanListSafely()
        end
    end
end)
