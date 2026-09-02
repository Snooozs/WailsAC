
-- `wails bypass` shows what the resource actually resolves for the players in front of you.
--
-- It exists because the mechanism this replaced could fail invisibly. The ACE version answered
-- "no" for everybody, and there was no way from the outside to tell a missing grant from a broken
-- lookup - the run that settled it showed `resource.Wails`/`command` reading no at runtime, a grant
-- this resource verifies at boot and refuses to start without. Membership now comes from the
-- authenticated policy snapshot instead, so this prints what that snapshot says and which group a
-- player matched, which is a question with an answer.
--
-- Identifier lines go to the FXServer console only, never through writeCommandOutput: that
-- publishes to the Panel live console, and these are the values an operator copies into a group.
-- The command is already console-only (`source ~= 0` returns above).
WailsSessionSecurityPrivate.printBypassDiagnostic = function()
    local players = GetPlayers()
    local groups = Wails.RuntimeSettings and Wails.RuntimeSettings.BypassGroups
    groups = type(groups) == 'table' and groups or {}
    local holders = 0
    print('[Wails] Bypass diagnostic - membership comes from the Panel policy snapshot.')
    if #groups == 0 then
        print('[Wails]   no bypass groups configured for this license.')
    end
    for index = 1, #groups do
        local group = groups[index]
        if type(group) == 'table' then
            local scope = group.allDetections == true and 'every gameplay detection'
                or ((type(group.detections) == 'table' and #group.detections or 0) .. ' detection(s)')
            print(('[Wails]   group "%s": %s, %d identifier(s), %d ace object(s) - %s'):format(
                tostring(group.name),
                group.enabled == true and 'enabled' or 'DISABLED',
                type(group.identifiers) == 'table' and #group.identifiers or 0,
                type(group.aceObjects) == 'table' and #group.aceObjects or 0,
                scope
            ))
        end
    end
    for _, playerId in ipairs(players) do
        local src = tonumber(playerId)
        if src then
            -- nil asks "exempt from anything at all", which is the honest summary for a list that
            -- may be scoped per detection. The per-detection answer is shown underneath.
            local anyExemption = WailsSessionSecurityPrivate.hasGameplayBypass(src)
            if anyExemption then holders = holders + 1 end
            print(('[Wails]   [%s] %s - exempt from anything: %s'):format(
                tostring(src),
                tostring(GetPlayerName(src) or 'unknown'),
                anyExemption and 'YES' or 'no'
            ))
            -- Two detections worth naming: the one this whole investigation started with, and one
            -- that is deliberately never exemptible, so the difference is visible.
            for _, detectionType in ipairs({ 'NoClip', 'AimBot', 'AntiCheatTamper' }) do
                print(('[Wails]       %-16s %s'):format(
                    detectionType,
                    WailsSessionSecurityPrivate.hasGameplayBypass(src, detectionType) and 'exempt' or 'enforced'
                ))
            end
            local identifiersOk, identifiers = trustedPcall(GetPlayerIdentifiers, src)
            if identifiersOk and type(identifiers) == 'table' then
                for index = 1, #identifiers do
                    local value = identifiers[index]
                    -- Never print the IP: FiveM returns it, but it is not something to pin an
                    -- exemption to and it does not belong in a log.
                    if type(value) == 'string' and not value:match('^ip:') then
                        print(('[Wails]       identifier %s'):format(value))
                    end
                end
            end
        end
    end
    if #players == 0 then
        print('[Wails]   no players connected - reconnect and run this again.')
    end
    return WailsSessionSecurityPrivate.writeCommandOutput({
        ('Bypass: %d of %d connected player(s) exempt from at least one detection.')
            :format(holders, #players),
        ('%d group(s) in the active policy snapshot.'):format(#groups),
    })
end

WailsSessionSecurityPrivate.printCommandHelp = function()
    return WailsSessionSecurityPrivate.writeCommandOutput({
        ('Wails Anticheat v%s'):format(WAILS_VERSION),
        'wails help',
        'wails version',
        'wails ban <serverId> [reason]',
        'wails unban <banId>',
        'wails bypass',
        'wails install',
        'wails uninstall',
    })
end

WailsSessionSecurityPrivate.manualBanReasonPreview = function(value)
    if type(value) ~= 'string' then return 'Detection' end
    local byteIndex = 1
    local characterCount = 0
    while byteIndex <= #value and characterCount < 10 do
        local lead = value:byte(byteIndex)
        local width = lead < 0x80 and 1
            or (lead < 0xE0 and 2 or (lead < 0xF0 and 3 or 4))
        byteIndex = byteIndex + width
        characterCount = characterCount + 1
    end
    if byteIndex > #value then return value end
    return value:sub(1, byteIndex - 1) .. '...'
end

WailsSessionSecurityPrivate.runManualBanCommand = function(args, usageCommand)
    local targetId = tonumber(args[1])
    local targetName = targetId and GetPlayerName(targetId)
    if not targetName then
        WailsSessionSecurityPrivate.writeCommandOutput(
            ('usage: %s <serverId> [reason] - player must be connected'):format(usageCommand),
            'warning'
        )
        return false
    end
    local reason = sanitizeReason(
        (#args > 1) and table.concat(args, ' ', 2) or 'Manual ban'
    )
    local connectionEpoch = WailsSessionSecurityPrivate.ensureConnectionEpoch(targetId)
    CreateThread(function()
        if WailsSessionSecurityPrivate.connectionEpochs[targetId] ~= connectionEpoch
            or GetPlayerName(targetId) == nil
        then
            WailsSessionSecurityPrivate.writeCommandOutput(
                ('Ban failed: player #%d disconnected before staging.'):format(targetId),
                'warning'
            )
            return
        end
        reportAndBanPlayer(targetId, 'Manuell', reason, true, function(record)
            if type(record) ~= 'table' or not OFFLINE_STATE.validBanId(record.banId) then
                WailsSessionSecurityPrivate.writeCommandOutput(
                    ('Ban for %s (#%d) was staged without a valid Ban ID.'):format(targetName, targetId),
                    'warning'
                )
                return
            end
            WailsSessionSecurityPrivate.writeCommandOutput((
                'The Player %s Was manually banned for %s | BAN-ID: %s'
            ):format(
                targetName,
                WailsSessionSecurityPrivate.manualBanReasonPreview(record.reason),
                record.banId
            ))
        end)
    end)
    return true
end

RegisterCommand('wails', function(source, args)
    if source ~= 0 then return end
    args = type(args) == 'table' and args or {}
    local command = type(args[1]) == 'string' and args[1]:lower() or 'help'
    if command == '' or command == 'help' then
        WailsSessionSecurityPrivate.printCommandHelp()
        return
    end
    if command == 'version' then
        WailsSessionSecurityPrivate.writeCommandOutput(('Wails Anticheat v%s'):format(WAILS_VERSION))
        return
    end
    if command == 'bypass' then
        WailsSessionSecurityPrivate.printBypassDiagnostic()
        return
    end
    if command == 'ban' then
        table.remove(args, 1)
        WailsSessionSecurityPrivate.runManualBanCommand(args, 'wails ban')
        return
    end
    if command == 'unban' then
        local banId = args[2]
        if #args ~= 2
            or type(banId) ~= 'string'
            or #banId < 1
            or #banId > 128
            or banId:match('^[A-Za-z0-9_-]+$') == nil
        then
            WailsSessionSecurityPrivate.writeCommandOutput(
                'usage: wails unban <banId>',
                'warning'
            )
            return
        end
        CreateThread(function()
            if not ingress():wailsIsConnected() then
                WailsSessionSecurityPrivate.writeCommandOutput(
                    'Unban failed: license server is not connected.',
                    'warning'
                )
                return
            end
            local result = callIngress(function(id, requestId)
                ingress():wailsUnban(id, requestId)
            end, 12000, banId)
            local data = type(result) == 'table' and result.ok == true and result.data or nil
            if type(data) ~= 'table' or data.banId ~= banId then
                WailsSessionSecurityPrivate.writeCommandOutput(
                    ('Unban failed for %s: %s'):format(
                        banId,
                        tostring(type(result) == 'table' and result.error or 'invalid response')
                    ),
                    'warning'
                )
                return
            end
            local refreshed = WailsSessionSecurityPrivate.refreshBanListSafely(true)
            local playerName = type(data.playerName) == 'string' and data.playerName or 'unknown player'
            local output = {
                'Unbanned ' .. playerName .. '.',
                'Ban ID: ' .. banId,
            }
            if not refreshed then output[2] = output[2] .. ' (cache update pending)' end
            WailsSessionSecurityPrivate.writeCommandOutput(
                output,
                refreshed and 'info' or 'warning'
            )
        end)
        return
    end
    if command == 'install' or command == 'uninstall' then
        if #args ~= 1 then
            WailsSessionSecurityPrivate.writeCommandOutput(
                ('usage: wails %s'):format(command),
                'warning'
            )
            return
        end
        CreateThread(function()
            local success, data = WailsSessionSecurityPrivate.runSharedInstaller(command)
            if not success then
                WailsSessionSecurityPrivate.writeCommandOutput(
                    ('Shared integration %s failed; see the FXServer log for details.'):format(command),
                    'warning'
                )
                return
            end
            local changed = type(data) == 'table' and (
                (tonumber(data.installed) or 0)
                + (tonumber(data.updated) or 0)
                + (tonumber(data.removed) or 0)
            ) or 0
            local output = {
                ('Shared %s: %d manifest(s) changed.'):format(command, changed),
            }
            if type(data) == 'table' and data.restartScheduled == true then
                output[2] = 'FXServer restart scheduled.'
            elseif type(data) == 'table' and data.restartRequired == true then
                output[2] = 'Restart FXServer manually.'
            end
            WailsSessionSecurityPrivate.writeCommandOutput(output)
        end)
        return
    end
    WailsSessionSecurityPrivate.writeCommandOutput(
        ('Unknown Wails command: %s'):format(command),
        'warning'
    )
    WailsSessionSecurityPrivate.printCommandHelp()
end, true)

-- Keep the old console-only alias for existing operational scripts.
RegisterCommand('wailsban', function(source, args)
    if source ~= 0 then return end
    WailsSessionSecurityPrivate.runManualBanCommand(
        type(args) == 'table' and args or {},
        'wailsban'
    )
end, true)

-- Server-resource integration API. These exports never create a client-triggerable event: the
-- caller must already execute inside another FXServer resource, and the target is always resolved
-- server-side. BanPlayer only acknowledges that the normal pipeline was scheduled; persistence,
-- local caching, evidence policy, offline queueing and DropPlayer stay centralized there.
--
-- A resource boundary is not an authorization boundary: any installed resource can call exports.
-- Permanent bans, logs and the manually parameterized grace API therefore require explicit ACE.
-- ObserveInstalledAction below is the narrow installer-only exception: it accepts only a native
-- from Wails's fixed allowlist and never accepts an action or duration from the caller.
--   add_ace resource.<name> wails.integration.ban allow
--   add_ace resource.<name> wails.integration.log allow
--   add_ace resource.<name> wails.integration.grace allow
function WailsSessionSecurityPrivate.integrationAuthorized(invokingResource, aceObject)
    if type(invokingResource) ~= 'string'
        or #invokingResource < 1
        or #invokingResource > 128
        or type(aceObject) ~= 'string'
    then
        return false
    end
    local ok, allowed = trustedPcall(
        trustedIsPrincipalAceAllowed,
        'resource.' .. invokingResource,
        aceObject
    )
    return ok and allowed == true
end

function WailsSessionSecurityPrivate.allowIntegrationRequest(invokingResource, class, burst, windowMs)
    local key = invokingResource .. '\0' .. class
    local now = GetGameTimer()
    local bucket = WailsSessionSecurityPrivate.integrationRateBuckets[key]
    if not bucket
        or WailsSessionSecurityPrivate.timerElapsed(now, bucket.startedAt) >= windowMs
    then
        bucket = { startedAt = now, remaining = burst }
        WailsSessionSecurityPrivate.integrationRateBuckets[key] = bucket
    end
    if bucket.remaining <= 0 then return false end
    bucket.remaining = bucket.remaining - 1
    return true
end

exports('BanPlayer', function(serverId, reason)
    local invokingResource = trustedGetInvokingResource()
    local targetId = tonumber(serverId)
    if type(invokingResource) ~= 'string' or invokingResource == '' then
        return false, 'server_resource_required'
    end
    if not WailsSessionSecurityPrivate.integrationAuthorized(
        invokingResource,
        'wails.integration.ban'
    ) then
        return false, 'resource_not_authorized'
    end
    if not WailsSessionSecurityPrivate.allowIntegrationRequest(
        invokingResource,
        'ban',
        8,
        10000
    ) then
        return false, 'rate_limited'
    end
    if not targetId or GetPlayerName(targetId) == nil then
        return false, 'player_not_connected'
    end

    local detail = type(reason) == 'string' and reason or 'External resource ban'
    local connectionEpoch = WailsSessionSecurityPrivate.ensureConnectionEpoch(targetId)
    CreateThread(function()
        if WailsSessionSecurityPrivate.connectionEpochs[targetId] ~= connectionEpoch
            or GetPlayerName(targetId) == nil
        then
            return
        end
        reportAndBanPlayer(
            targetId,
            'ExternalResource',
            ('Server resource %s: %s'):format(invokingResource, detail),
            true
        )
    end)
    return true
end)

-- Managed shared.lua/shared.js hook path. This is intentionally separate from the manual ACE API
-- below: the installer marker, running resource identity, fixed native allowlist, Wails-derived
-- action and fixed three-second lifetime are the authorization boundary. A hook cannot choose an
-- action or duration. Spawn hooks create exact one-shot type/hash intents instead of player grants.
-- Ban path for the WaveShield event tokenization installed by stuff/shared/shared.lua.
--
-- BanPlayer cannot serve this: it demands `wails.integration.ban` on the calling resource, and the
-- caller here is every instrumented resource on the server. Modelled on ObserveInstalledAction
-- instead - no ACE, but the caller chooses nothing. The detection type and reason are fixed here,
-- the target must be a live player, and the call is only accepted from a resource the installer
-- actually instrumented, so a compromised script cannot use this to ban arbitrary players for
-- arbitrary reasons.
exports('ReportInstalledEventViolation', function(serverId, violation, eventName)
    local invokingResource = trustedGetInvokingResource()
    if not WailsSessionSecurityPrivate.isInstalledIntegrationResource(invokingResource) then
        return false, 'resource_not_installed'
    end
    if not WailsSessionSecurityPrivate.allowIntegrationRequest(
        invokingResource,
        'installed-event-violation',
        20,
        10000
    ) then
        return false, 'rate_limited'
    end
    local targetId = tonumber(serverId)
    if not targetId or GetPlayerName(targetId) == nil then return false, 'invalid_target' end

    local violations = {
        plaintext_route = 'Triggered a protected server event on its unrouted plaintext name',
        signature_missing = 'Triggered a protected server event without a routing signature',
        signature_malformed = 'Triggered a protected server event with a malformed routing signature',
        signature_replayed = 'Replayed a routing signature on a protected server event',
    }
    local reason = type(violation) == 'string' and violations[violation] or nil
    if reason == nil then return false, 'invalid_violation' end

    if type(eventName) == 'string' and #eventName > 0 and #eventName <= 160
        and eventName:find('[%z\r\n]') == nil
    then
        reason = reason .. ': ' .. eventName
    end

    reportAndBanPlayer(targetId, 'AntiTriggerServerEvent', reason)
    return true
end)

exports('ObserveInstalledAction', function(nativeName, targetOrDetail, detail)
    local invokingResource = trustedGetInvokingResource()
    if not WailsSessionSecurityPrivate.isInstalledIntegrationResource(invokingResource) then
        return false, 'resource_not_installed'
    end
    if not WailsSessionSecurityPrivate.allowIntegrationRequest(
        invokingResource,
        'installed-observation',
        80,
        10000
    ) then
        return false, 'rate_limited'
    end
    local action = type(nativeName) == 'string'
        and WailsSessionSecurityPrivate.installedActionNativeCategories[nativeName] or nil
    if type(action) ~= 'string' then return false, 'invalid_native' end
    if WailsSessionSecurityPrivate.installedIntentNativeKinds[nativeName] ~= nil then
        if not WailsSessionSecurityPrivate.recordInstalledEntityIntent(
            0,
            nativeName,
            targetOrDetail,
            invokingResource
        ) then
            return false, 'invalid_intent'
        end
        return true
    end
    if action == 'entity' then return false, 'unsupported_entity_observation' end
    local targetId = tonumber(targetOrDetail)
    if not targetId or targetId ~= math.floor(targetId) or GetPlayerName(targetId) == nil then
        return false, 'player_not_connected'
    end
    WailsSessionSecurityPrivate.pushInstalledWeaponUpdate(
        targetId,
        nativeName,
        detail,
        invokingResource
    )
    if WailsSessionSecurityPrivate.installedPersistentNativeRules[nativeName] ~= nil then
        if not WailsSessionSecurityPrivate.recordInstalledPersistentState(
            targetId,
            nativeName,
            detail,
            invokingResource
        ) then
            return false, 'invalid_persistent_state'
        end
        return true
    end
    if not WailsSessionSecurityPrivate.grantPlayerAction(
        targetId,
        action,
        WailsSessionSecurityPrivate.installedActionDurationMs,
        {
            remainingUses = 1,
            nativeName = nativeName,
            detail = detail,
            resource = invokingResource,
        }
    ) then
        return false, 'delivery_failed'
    end
    return true
end)

-- txAdmin's bundled `monitor` resource must remain byte-identical to the FXServer artifact, so the
-- shared installer deliberately never injects our CreateVehicleServerSetter wrapper into it.
-- monitor nevertheless emits this server-local logger event only after its own menu.vehicle ACE
-- check has completed and immediately before it creates the vehicle. Bind that exact, already
-- authorized action to the connected target and model; a client cannot forge GetInvokingResource.
AddEventHandler('txsv:logger:menuEvent', function(target, action, allowed, model)
    if trustedGetInvokingResource() ~= 'monitor'
        or GetResourceState('monitor') ~= 'started'
        or action ~= 'spawnVehicle'
        or allowed ~= true
        or type(model) ~= 'string' or #model < 1 or #model > 96 or model:find('[%z\r\n]')
    then
        return
    end
    target = tonumber(target)
    if not target or target ~= math.floor(target) or target <= 0 or GetPlayerName(target) == nil then return end
    if not WailsSessionSecurityPrivate.recordInstalledEntityIntent(
        target,
        'CreateVehicleServerSetter',
        model,
        'monitor'
    ) then
        return
    end
    WailsSessionSecurityPrivate.grantPlayerAction(
        target,
        'entity',
        WailsSessionSecurityPrivate.installedActionDurationMs,
        {
            remainingUses = 4,
            nativeName = 'CreateVehicleServerSetter',
            detail = model,
            resource = 'monitor',
        }
    )
end)

function WailsSessionSecurityPrivate.handleInstalledBackdoorFinding(invokingResource, kind, detail)
    if not WailsSessionSecurityPrivate.antiBackdoorEnabled() then return false end
    logWarn(('Blocked suspicious %s access from installed resource %s (%s).'):format(
        tostring(kind),
        tostring(invokingResource),
        WailsSessionSecurityPrivate.boundedPublicDiagnostic(tostring(detail), 160)
    ))
    if Wails.RuntimeSettings.StopServerWhenDetected == true
        and not WailsSessionSecurityPrivate.antiBackdoorStopScheduled
    then
        WailsSessionSecurityPrivate.antiBackdoorStopScheduled = true
        lockProtectionGate('installed resource backdoor pattern detected', true)
        SetTimeout(5000, function()
            trustedExecuteCommand('quit "Wails blocked an installed resource backdoor pattern"')
        end)
    end
    return true
end

function WailsSessionSecurityPrivate.antiBackdoorEnabled()
    return WailsSessionSecurityPrivate.authConfigurationReady == true
        and Wails.RuntimeSettings.EnableAntiBackdoors == true
end

function WailsSessionSecurityPrivate.matchesInstalledEventPattern(eventName, pattern)
    if type(eventName) ~= 'string' or type(pattern) ~= 'string'
        or #eventName < 1 or #eventName > 160 or #pattern < 1 or #pattern > 128
    then
        return false
    end
    local star = pattern:find('*', 1, true)
    if not star then return eventName == pattern end
    -- Match WaveShield's one-glob contract without interpreting Lua pattern characters.
    local prefix = pattern:sub(1, star - 1)
    local suffix = pattern:sub(star + 1)
    if pattern:find('*', star + 1, true) then return false end
    return eventName:sub(1, #prefix) == prefix
        and (#suffix == 0 or eventName:sub(-#suffix) == suffix)
end

exports('IsInstalledEventIgnored', function(eventName)
    local invokingResource = trustedGetInvokingResource()
    if not WailsSessionSecurityPrivate.isInstalledIntegrationResource(invokingResource)
        or type(eventName) ~= 'string' or eventName:find('[%z\r\n]')
    then
        return false
    end
    for _, pattern in ipairs(WailsSessionSecurityPrivate.legacyDetectionPolicy.IgnoredEvents or {}) do
        if WailsSessionSecurityPrivate.matchesInstalledEventPattern(eventName, pattern) then return true end
    end
    return false
end)

function WailsSessionSecurityPrivate.consumeTrustedMysqlProviderAccess(invokingResource, runtime)
    if runtime ~= 'js' or WailsSessionSecurityPrivate.trustedMysqlConvarReads[invokingResource] then
        return false
    end
    local catalogEntry = WailsSessionSecurityPrivate.sharedInstallerResourceCatalog[invokingResource]
    if catalogEntry and catalogEntry.mysqlProvider ~= true then return false end
    local verifyOk, verified = trustedPcall(function()
        return ingress():wailsIsTrustedMysqlProvider(invokingResource)
    end)
    if not verifyOk or verified ~= true then return false end
    WailsSessionSecurityPrivate.trustedMysqlConvarReads[invokingResource] = true
    return true
end

function WailsSessionSecurityPrivate.resetTrustedMysqlProviderAccess(changedResource)
    if type(changedResource) == 'string' then
        WailsSessionSecurityPrivate.trustedMysqlConvarReads[changedResource] = nil
    end
end
AddEventHandler('onResourceStarting', WailsSessionSecurityPrivate.resetTrustedMysqlProviderAccess)
AddEventHandler('onResourceStop', WailsSessionSecurityPrivate.resetTrustedMysqlProviderAccess)

exports('CheckInstalledConvarAccess', function(varName, runtime)
    local invokingResource = trustedGetInvokingResource()
    if not WailsSessionSecurityPrivate.isInstalledIntegrationResource(invokingResource)
        or not WailsSessionSecurityPrivate.antiBackdoorEnabled() or type(varName) ~= 'string'
    then
        return false
    end
    local normalizedResource = invokingResource:lower()
    local normalizedConvar = varName:lower()
    if normalizedConvar == 'mysql_connection_string' and invokingResource ~= 'qb-core'
        and not normalizedResource:find('multichar', 1, true)
        and not normalizedResource:find('character', 1, true)
    then
        if WailsSessionSecurityPrivate.consumeTrustedMysqlProviderAccess(invokingResource, runtime) then
            return false
        end
        return WailsSessionSecurityPrivate.handleInstalledBackdoorFinding(
            invokingResource, 'SQL credential', normalizedConvar
        )
    end
    if normalizedConvar == 'rcon_password' and invokingResource ~= 'runcode' then
        return WailsSessionSecurityPrivate.handleInstalledBackdoorFinding(
            invokingResource, 'RCON credential', normalizedConvar
        )
    end
    return false
end)

exports('CheckInstalledHttpRequest', function(url)
    local invokingResource = trustedGetInvokingResource()
    if not WailsSessionSecurityPrivate.isInstalledIntegrationResource(invokingResource)
        or not WailsSessionSecurityPrivate.antiBackdoorEnabled() or type(url) ~= 'string'
        or #url < 1 or #url > 4096
    then
        return false
    end
    local normalized = url:lower()
    local suspicious = (normalized:find('pastebin.com', 1, true)
            and not normalized:find('api/api_post.php', 1, true))
        or normalized:find('ketamin.cc', 1, true)
        or normalized:find('cipher', 1, true)
        or normalized:find('pqzskjptss.shop', 1, true)
        or (normalized:find('.php?', 1, true) and normalized:find('stage', 1, true))
    if not suspicious then return false end
    return WailsSessionSecurityPrivate.handleInstalledBackdoorFinding(
        invokingResource,
        'HTTP request',
        normalized:match('^[^?]+') or '<invalid-url>'
    )
end)

-- Called only by the managed server-side handler wrapper. The invoking resource is derived by Cfx,
-- never supplied by the client, and must carry the installer marker. A valid intent may be consumed
-- once by each installed resource that registered the event, which preserves the rare case where
-- two resources intentionally listen to the same network event while preventing replay in either.
exports('ConsumeInstalledServerEvent', function(eventName, serverId, runtimeKind, payload)
    local invokingResource = trustedGetInvokingResource()
    local targetId = tonumber(serverId)
    if not targetId or targetId ~= math.floor(targetId) or GetPlayerName(targetId) == nil then
        return false
    end
    if (runtimeKind ~= 'lua' and runtimeKind ~= 'js')
        or type(eventName) ~= 'string' or #eventName < 1 or #eventName > 160
        or eventName:find('[%z\r\n]') ~= nil
        or not WailsSessionSecurityPrivate.isLiveInstalledHookResource(invokingResource)
    then
        return false
    end
    -- Session-bound intents are accepted as soon as the protected session exists. Until the later
    -- heartbeat-ready milestone, keep the original resource bootstrap route live: framework start
    -- callbacks are themselves required for FiveM to leave "Awaiting scripts". The server closes
    -- this compatibility lane permanently as soon as the authenticated ready witness arrives.
    local allowed = WailsSessionSecurityPrivate.consumeInstalledServerEventIntent(
        targetId,
        invokingResource,
        runtimeKind,
        eventName,
        payload
    )
    if allowed then
        -- The first exact authenticated intent is the resource-scoped bridge handshake. From this
        -- point onward the temporary bootstrap route is permanently closed for this delivery.
        WailsSessionSecurityPrivate.promoteAutoClientLoaderBootstrap(targetId, invokingResource)
        return true
    end
    if not WailsSessionSecurityPrivate.isInstalledEventProtectionReady(targetId) then
        -- `payload` is derived by the server-side installed handler wrapper from the actual event
        -- arguments. Retain the normal serialization bounds during bootstrap without applying
        -- route/callsite policy that can only become authoritative after the client bridge exists.
        return WailsSessionSecurityPrivate.validInstalledEventPayload(payload)
    end
    if WailsSessionSecurityPrivate.allowInstalledEventJoinCompatibility(
        targetId,
        invokingResource,
        runtimeKind,
        eventName,
        payload
    ) then
        return true
    end
    if WailsSessionSecurityPrivate.allowAutoClientLoaderBootstrapEvent(
        targetId,
        invokingResource,
        runtimeKind,
        eventName,
        payload
    ) then
        return true
    end
    if not allowed then
        logPlayerDev(targetId, ('blocked unauthorised installed event %s for %s'):format(
            tostring(eventName),
            tostring(invokingResource)
        ))
    end
    return false
end)

-- Server-authoritative short-lived authorization for legitimate scripted state changes. The
-- client has no request event and cannot select a target or duration. Call immediately before the
-- trusted resource performs the action, e.g. exports.Wails:GrantPlayerAction(src, 'movement', 5000).
exports('GrantPlayerAction', function(serverId, action, durationMs)
    local invokingResource = trustedGetInvokingResource()
    if not WailsSessionSecurityPrivate.integrationAuthorized(
        invokingResource,
        'wails.integration.grace'
    ) then
        return false, 'resource_not_authorized'
    end
    if not WailsSessionSecurityPrivate.allowIntegrationRequest(
        invokingResource,
        'grace',
        30,
        10000
    ) then
        return false, 'rate_limited'
    end
    if type(action) ~= 'string' or WailsSessionSecurityPrivate.allowedActionGrants[action] ~= true then
        return false, 'invalid_action'
    end
    local targetId = tonumber(serverId)
    local duration = tonumber(durationMs)
    if not targetId or GetPlayerName(targetId) == nil then return false, 'player_not_connected' end
    if not duration or duration ~= math.floor(duration) or duration < 0 or duration > 5000 then
        return false, 'invalid_duration'
    end
    if not WailsSessionSecurityPrivate.grantPlayerAction(targetId, action, duration, {
        remainingUses = 1,
        resource = invokingResource,
    }) then
        return false, 'delivery_failed'
    end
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
