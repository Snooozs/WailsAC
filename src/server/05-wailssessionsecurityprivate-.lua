nd)

WailsSessionSecurityPrivate.installedDropKinds = {
    ['wails-not-ready'] = 'Wails was not ready',
    ['local-dispatch-blocked'] = 'a local trigger into a network handler was blocked',
    ['local-trigger-no-caller'] = 'a local trigger came from no file of the resource',
    ['server-event-dropped'] = 'a server event was not sent',
    ['signature-stale'] = 'a routed server event carried a stale signature',
    ['routes-reregistered'] = 'protected server routes were registered for a new routing seed',
}
function WailsSessionSecurityPrivate.installedDropLine(side, resource, kind, eventName, detail)
    local label = WailsSessionSecurityPrivate.installedDropKinds[kind]
    if type(label) ~= 'string' or type(eventName) ~= 'string' or #eventName < 1 or #eventName > 96
        or eventName:find('[%z\r\n]') ~= nil
    then
        return nil
    end
    if type(detail) ~= 'string' then detail = '' end
    detail = detail:gsub('[%z\r\n]', ' '):sub(1, 80)
    return ('installed event dropped (%s): %s | event=%s | resource=%s%s'):format(
        side, label, eventName, tostring(resource), detail ~= '' and (' | ' .. detail) or ''
    )
end
WailsSessionSecurityPrivate.installedServerDropBudget = {}
exports('ReportInstalledDrop', function(kind, eventName, detail, target)
    local invokingResource = trustedGetInvokingResource()
    if not WailsSessionSecurityPrivate.isLiveInstalledHookResource(invokingResource) then return false end
    local now = GetGameTimer()
    local budget = WailsSessionSecurityPrivate.installedServerDropBudget[invokingResource]
    if not budget or WailsSessionSecurityPrivate.timerElapsed(now, budget.startedAt) >= 60000 then
        budget = { startedAt = now, count = 0 }
        WailsSessionSecurityPrivate.installedServerDropBudget[invokingResource] = budget
    end
    if budget.count >= 30 then return false end
    local line = WailsSessionSecurityPrivate.installedDropLine('server', invokingResource, kind, eventName, detail)
    if not line then return false end
    budget.count = budget.count + 1
    local targetId = tonumber(target)
    if targetId and targetId == math.floor(targetId) and targetId > 0 and GetPlayerName(targetId) ~= nil then
        logPlayerDev(targetId, line)
    else
        logDev(line)
    end
    return true
end)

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

exports('AttributeWeapon', function(serverId, weaponHash)
    local invokingResource = trustedGetInvokingResource()
    if not WailsSessionSecurityPrivate.integrationAuthorized(
        invokingResource,
        'wails.integration.weapon'
    ) then
        return false, 'resource_not_authorized'
    end
    if not WailsSessionSecurityPrivate.allowIntegrationRequest(
        invokingResource,
        'weapon-attribution',
        120,
        10000
    ) then
        return false, 'rate_limited'
    end
    local target = tonumber(serverId)
    if not target or target ~= math.floor(target) or target <= 0
        or GetPlayerName(target) == nil
    then
        return false, 'invalid_target'
    end
    if type(weaponHash) == 'string' then
        if #weaponHash < 1 or #weaponHash > 96 or weaponHash:find('[%c]') then
            return false, 'invalid_weapon'
        end
    elseif type(weaponHash) == 'number' then
        if weaponHash ~= weaponHash or weaponHash ~= math.floor(weaponHash)
            or weaponHash < -2147483648 or weaponHash > 4294967295
        then
            return false, 'invalid_weapon'
        end
    else
        return false, 'invalid_weapon'
    end
    if WailsSessionSecurityPrivate.connectionEpochs[target] == nil then
        return false, 'invalid_target'
    end
    logPlayerDev(target, ('weapon attributed by server export from %s: %s'):format(
        tostring(invokingResource),
        tostring(weaponHash)
    ))
    return WailsSessionSecurityPrivate.pushInstalledWeaponUpdate(
        target,
        'GiveWeaponToPed',
        weaponHash,
        invokingResource
    ) == true
end)

exports('WailsLog', function(severity, category, message, playerName)
    local invokingResource = trustedGetInvokingResource()
    if not WailsSessionSecurityPrivate.integrationAuthorized(
        invokingResource,
        'wails.integration.log'
    ) then
        return false, 'resource_not_authorized'
    end
    if not WailsSessionSecurityPrivate.allowIntegrationRequest(
        invokingResource,
        'log',
        60,
        10000
    ) then
        return false, 'rate_limited'
    end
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

local readTrustedPlayerState = (function()
    local optional = nil
    local function optionalNatives()
        if optional ~= nil then return optional end
        local resolved = {}
        for _, name in ipairs({
            'GetVehiclePedIsIn', 'IsPedInAnyVehicle', 'IsPedSwimming', 'GetEntitySpeed',
            'GetEntityVelocity', 'GetSelectedPedWeapon', 'GetAmmoInPedWeapon', 'GetEntityModel',
            'GetPedArmour', 'GetEntityHeading',
        }) do
            local fn = _G[name]
            resolved[name] = type(fn) == 'function' and fn or false
        end
        optional = resolved
        return optional
    end
    local function readVectorXYZ(vector) LPH_ATTRIBUTES(PRESET(FAST)) return vector.x, vector.y, vector.z end
    local function readVectorZ(vector) return vector.z end

    return function(playerId) LPH_ATTRIBUTES(PRESET(FAST))
    local targetId = tonumber(playerId)
    if not targetId or targetId < 1 then return nil end
    local natives = optional
    if natives == nil then natives = optionalNatives() end

    local pedOk, ped = trustedPcall(GetPlayerPed, targetId)
    if not pedOk or type(ped) ~= 'number' or ped ~= ped
        or math.abs(ped) >= math.huge or ped == 0
    then
        return nil
    end

    local coordsOk, coords = trustedPcall(GetEntityCoords, ped)
    if not coordsOk or not coords then return nil end
    local vectorOk, x, y, z = trustedPcall(readVectorXYZ, coords)
    if not vectorOk
        or type(x) ~= 'number' or type(y) ~= 'number' or type(z) ~= 'number'
        or x ~= x or y ~= y or z ~= z
        or math.abs(x) >= math.huge or math.abs(y) >= math.huge or math.abs(z) >= math.huge
    then
        return nil
    end

    local healthOk, rawHealth = trustedPcall(GetEntityHealth, ped)
    local health = healthOk and type(rawHealth) == 'number' and rawHealth == rawHealth
        and math.abs(rawHealth) < math.huge
        and math.max(0, rawHealth - 100)
        or 0

    local vehicleEntity = 0
    local vehicleProbeKnown = false
    if natives.GetVehiclePedIsIn then
        local vehicleOk, value = trustedPcall(natives.GetVehiclePedIsIn, ped, false)
        if vehicleOk and type(value) == 'number' and value == value
            and math.abs(value) < math.huge and value == math.floor(value) and value >= 0
        then
            vehicleEntity = value
            vehicleProbeKnown = true
        end
    end
    local anyVehicle = false
    if natives.IsPedInAnyVehicle then
        local inVehicleOk, value = trustedPcall(natives.IsPedInAnyVehicle, ped, false)
        anyVehicle = inVehicleOk and value == true
    end
    local inVehicle = vehicleEntity ~= 0 or anyVehicle
    local vehicleStateKnown = vehicleProbeKnown or inVehicle

    local status = 'ON_FOOT'
    if health <= 0 then
        status = 'DEAD'
    elseif natives.IsPedSwimming and natives.IsPedSwimming(ped) then
        status = 'SWIMMING'
    elseif inVehicle then
        status = 'IN_VEHICLE'
    end

    local speed = nil
    if natives.GetEntitySpeed then
        local ok, result = pcall(natives.GetEntitySpeed, ped)
        if ok and type(result) == 'number' and result == result
            and math.abs(result) < math.huge
        then
            speed = result
        end
    end

    local verticalVelocity = nil
    if natives.GetEntityVelocity then
        local velocityOk, velocity = trustedPcall(natives.GetEntityVelocity, ped)
        if velocityOk and velocity ~= nil then
            local componentOk, velocityZ = trustedPcall(readVectorZ, velocity)
            if componentOk and type(velocityZ) == 'number' and velocityZ == velocityZ
                and math.abs(velocityZ) < math.huge
            then
                verticalVelocity = velocityZ
            end
        end
    end

    local weapon = nil
    local ammo = nil
    if natives.GetSelectedPedWeapon then
        local ok, weaponHash = pcall(natives.GetSelectedPedWeapon, ped)
        if ok and weaponHash then
            weapon = tostring(weaponHash)
            if natives.GetAmmoInPedWeapon then
                local ammoOk, ammoValue = pcall(natives.GetAmmoInPedWeapon, ped, weaponHash)
                if ammoOk then ammo = ammoValue end
            end
        end
    end

    local vehicle = nil
    if vehicleEntity ~= 0 then
        local modelOk, model = pcall(GetEntityModel, vehicleEntity)
        local vSpeedOk, vSpeed = pcall(GetEntitySpeed, vehicleEntity)
        local vHealthOk, vHealth = pcall(GetEntityHealth, vehicleEntity)
        local vPositionOk, vx, vy, vz = pcall(function()
            local coords = GetEntityCoords(vehicleEntity)
            return coords.x, coords.y, coords.z
        end)
        local vehiclePosition = nil
        if vPositionOk and type(vx) == 'number' and type(vy) == 'number' and type(vz) == 'number'
            and vx == vx and vy == vy and vz == vz
            and math.abs(vx) < math.huge and math.abs(vy) < math.huge and math.abs(vz) < math.huge
        then
            vehiclePosition = { x = vx, y = vy, z = vz }
        end
        vehicle = {
            model = modelOk and tostring(model) or nil,
            speed = vSpeedOk and vSpeed or nil,
            health = vHealthOk and vHealth or nil,
            position = vehiclePosition,
        }
    end

    local nameOk, playerName = trustedPcall(GetPlayerName, targetId)
    if not nameOk or type(playerName) ~= 'string' or #playerName == 0 then return nil end

    local licenseOk, playerLicense = trustedPcall(GetPlayerIdentifierByType, targetId, 'license')
    if not licenseOk or type(playerLicense) ~= 'string' or #playerLicense == 0 then
        playerLicense = 'unknown:' .. tostring(targetId)
    end

    local pingOk, ping = trustedPcall(GetPlayerPing, targetId)
    if not pingOk or type(ping) ~= 'number' then ping = 0 end

    local armor = 0
    if natives.GetPedArmour then
        local armorOk, value = trustedPcall(natives.GetPedArmour, ped)
        if armorOk and type(value) == 'number' then armor = value end
    end

    local heading = 0
    if natives.GetEntityHeading then
        local headingOk, value = trustedPcall(natives.GetEntityHeading, ped)
        if headingOk and type(value) == 'number' then heading = value end
    end

    return {
        id = targetId,
        ped = ped,
        license = playerLicense,
        connectionEpoch = WailsSessionSecurityPrivate.ensureConnectionEpoch(targetId),
        resourceBootId = WailsSessionSecurityPrivate.resourceBootId,
        name = playerName,
        ping = ping,
        health = health,
        armor = armor,
        heading = heading,
        position = { x = x, y = y, z = z },
        status = status,
        vehicleStateKnown = vehicleStateKnown,
        speed = speed,
        verticalVelocity = verticalVelocity,
        weapon = weapon,
        ammo = ammo,
        vehicle = vehicle,
    }
    end
end)()

Wails.GetTrustedPlayerState = readTrustedPlayerState

exports('GetTrustedPlayerState', function(serverId)
    local targetId = tonumber(serverId)
    if not targetId or GetPlayerName(targetId) == nil then return nil end
    return readTrustedPlayerState(targetId)
end)

Wails.NativeWatch = Wails.NativeWatch or {}

local trustedGetTrustedPlayerState = readTrustedPlayerState
WailsSessionSecurityPrivate.trustedGetTrustedPlayerState = trustedGetTrustedPlayerState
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
    if trustedDebugGetMetatable then
        local probeMetatable = { __metatable = false }
        local probe = setmetatable({}, probeMetatable)
        local ok, seen = trustedPcall(trustedDebugGetMetatable, probe)
        if not ok or seen ~= probeMetatable then
            trustedDebugGetMetatable = nil
        end
    end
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

local function readPlayerState(playerId) LPH_ATTRIBUTES(PRESET(FAST))
    local state = readTrustedPlayerState(playerId)
    if not state then return nil end

    state.ped = nil
    state.vehicleStateKnown = nil
    state.verticalVelocity = nil

    local clientState = clientLiveState[tonumber(playerId)]
    if clientState then
        if clientState.fps ~= nil then state.fps = clientState.fps end
        if clientState.speed ~= nil then state.speed = clientState.speed end
        if clientState.weapon ~= nil then state.weapon = clientState.weapon end
        if clientState.ammo ~= nil then state.ammo = clientState.ammo end
        if clientState.vehicle ~= nil then state.vehicle = clientState.vehicle ~= false and clientState.vehicle or nil end
    end

    return state
end

local broadcastLiveState = (function()
    local function dispatchLiveState(playersJson, requestId)
        ingress():wailsSyncLiveState(playersJson, requestId)
    end
    return function() LPH_ATTRIBUTES(PRESET(FAST))
    local connectedPlayers = GetPlayers()
    local players = {}

    for _, playerId in ipairs(connectedPlayers) do
        local ok, state = pcall(readPlayerState, playerId)
        if ok and state then
            players[#players + 1] = state
        elseif not ok then
            logDev(('live-state: failed to read player %s: %s'):format(tostring(playerId), tostring(state)))
        end
    end

    local result = callIngress(
        dispatchLiveState,
        10000,
        json.encode(players)
    )

    if not result.ok then
        logDev('live-state broadcast failed: ' .. tostring(result.error or 'unknown error'))
    end
    end
end)()

CreateThread(function()
    while true do
        Wait(getLiveStateInterval())
        if ingress():wailsIsConnected() then
            broadcastLiveState()
        end
    end
end)

local function decodeJsonTable(payloadJson)
    if type(payloadJson) ~= 'string' or #payloadJson == 0 or #payloadJson > 196608 then return nil end
    local ok, data = pcall(json.decode, payloadJson)
    if not ok or type(data) ~= 'table' then return nil end
    return data
end

AddEventHandler(Wails.internalEvent('wails:push:configuration:update'), function(capability, payloadJson)
    if not guardInternalEvent(capability, 'wails:push:configuration:update') then return end
    if not WailsSessionSecurityPrivate.authConfigurationReady then
        WailsSessionSecurityPrivate.resyncAfterControlPlaneFault(
            'configuration push raced the authenticated snapshot'
        )
        return
    end
    local data = decodeJsonTable(payloadJson)
    local function rejectUpdate(reason)
        logDev('rejected authenticated configuration update: ' .. tostring(reason))
        WailsSessionSecurityPrivate.resyncAfterControlPlaneFault(
            'authenticated configuration update was malformed'
        )
    end
    if not data or data.type ~= 'configuration:update' then
        rejectUpdate('invalid envelope')
        return
    end

    local allowedFields = {
        type = true,
        policyRevision = true,
        configuration = true,
        runtimeSettings = true,
        gameplayProofEnabled = true,
        legacyDetectionPolicy = true,
    }
    for key in pairs(data) do
        if not allowedFields[key] then
            rejectUpdate('unknown field')
            return
        end
    end

    local policy = WailsSessionSecurityPrivate.validatePolicySnapshot(data)
    if not policy then
        rejectUpdate('invalid field value')
        return
    end

    local currentRevision = WailsSessionSecurityPrivate.controlPlanePolicyRevision
    if policy.policyRevision <= currentRevision then
        logDev(
            ('ignored stale/duplicate policy push: received=%d current=%d'):format(
                policy.policyRevision,
                currentRevision
            )
        )
        return
    end
    if policy.policyRevision ~= currentRevision + 1 then
        WailsSessionSecurityPrivate.policySynchronized = false
        lockProtectionGate('authenticated policy revision gap')
        CreateThread(function()
            WailsSessionSecurityPrivate.synchronizePolicy()
        end)
        return
    end

    local previousIgnoredScripts = json.encode(Wails.RuntimeSettings.IgnoredScripts or {})
    local previousAutoClientLoader = Wails.RuntimeSettings.AutoClientLoader == true
    log('Reloading configuration (revision ' .. tostring(policy.policyRevision) .. ')...')
    if not WailsSessionSecurityPrivate.commitPolicySnapshot(policy, true) then return end
    WailsSessionSecurityPrivate.policySynchronized = true
    logDev('policy updated at revision ' .. tostring(policy.policyRevision))
    if (
        previousIgnoredScripts ~= json.encode(Wails.RuntimeSettings.IgnoredScripts or {})
        or previousAutoClientLoader ~= (Wails.RuntimeSettings.AutoClientLoader == true)
    ) and not WailsSessionSecurityPrivate.sharedInstallerSkipAutomaticForBoot
    then
        local autoClientLoaderChanged = previousAutoClientLoader
            ~= (Wails.RuntimeSettings.AutoClientLoader == true)
        CreateThread(function()
            WailsSessionSecurityPrivate.runSharedInstaller('install', autoClientLoaderChanged)
        end)
    end
end)

function WailsSessionSecurityPrivate.failEvidenceCapture(src, capture, reason, retryable)
    if pendingEvidenceCaptures[src] ~= capture then return false end
    pendingEvidenceCaptures[src] = nil
    pcall(function()
        ingress():wailsTransportSetEvidenceWindow(src, capture.captureId, false)
    end)
    logDev(('evidence capture aborted src=%s: %s'):format(tostring(src), tostring(reason)))
    capture.promise:resolve({
        cached = false,
        retryable = retryable == true,
        failureCode = WailsSessionSecurityPrivate.boundedPublicDiagnostic(reason, 160),
    })
    return true
end

local clientEvidenceFailureCodes = {
    clip_empty = true,
    clip_too_large = true,
    gameplay_proof_disabled = true,
    recorder_unavailable = true,
    transport_failed = true,
    capture_failed = true,
}

local function handleSecureEvidenceUpload(src, data)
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

    if data.phase == 'abort' then
        local failureCode = type(data.failureCode) == 'string'
            and clientEvidenceFailureCodes[data.failureCode] == true
            and data.failureCode
            or 'invalid_failure_code'
        WailsSessionSecurityPrivate.failEvidenceCapture(
            src,
            capture,
            'authenticated client capture failure: ' .. failureCode,
            failureCode == 'transport_failed'
        )
        return
    end

    if not gameplayProofEnabled then
        logDev('evidence upload REJECTED src=' .. tostring(src) .. ': gameplay proof disabled')
        WailsSessionSecurityPrivate.failEvidenceCapture(src, capture, 'gameplay proof disabled during capture')
        return
    end
    if not allowRequest(src, 'evidence') then
        logDev('evidence upload REJECTED src=' .. tostring(src) .. ': rate limited')
        WailsSessionSecurityPrivate.failEvidenceCapture(src, capture, 'evidence upload rate limited')
        return
    end

    logDev(('evidence upload src=%d phase=%s%s'):format(
        src, data.phase,
        data.phase == 'chunk' and (' kind=' .. tostring(data.kind) .. ' chunkIndex=' .. tostring(data.chunkIndex) .. ' base64Len=' .. tostring(data.chunkBase64 and #data.chunkBase64)) or ''
    ))

    if data.phase == 'begin' then
        if capture.phase ~= 'awaiting_begin'
            or type(data.mimeType) ~= 'string'
            or #data.mimeType < 1
            or #data.mimeType > 64
        then
            logDev('evidence upload REJECTED src=' .. tostring(src) .. ': begin phase invalid mimeType')
            WailsSessionSecurityPrivate.failEvidenceCapture(src, capture, 'invalid or duplicate begin phase')
            return
        end
        local payload = json.encode({
            captureId = capture.captureId,
            playerId = src,
            playerName = capture.playerName,
            playerLicense = capture.playerLicense,
            detectionType = capture.detectionType,
            reason = capture.reason,
            mimeType = data.mimeType,
        })
        local ok, deliveredOrErr = pcall(function() return ingress():wailsEvidenceStart(payload) end)
        if not ok then
            logDev('evidence upload begin phase THREW src=' .. tostring(src) .. ': ' .. tostring(deliveredOrErr))
            WailsSessionSecurityPrivate.failEvidenceCapture(src, capture, 'begin relay threw')
        elseif deliveredOrErr == false then
            logDev('evidence upload begin phase NOT CACHED src=' .. tostring(src))
            WailsSessionSecurityPrivate.failEvidenceCapture(src, capture, 'local spool begin failed')
        else
            capture.phase = 'streaming'
            capture.beganAt = GetGameTimer()
            local acknowledged = sendSecureControl(src, 'evidence_upload_ack', {
                captureId = capture.captureId,
                nextChunk = capture.nextChunk,
            })
            if not acknowledged then
                WailsSessionSecurityPrivate.failEvidenceCapture(
                    src,
                    capture,
                    'failed to acknowledge locally cached evidence begin'
                )
                return
            end
        end
    elseif data.phase == 'chunk' then
        if capture.phase ~= 'streaming'
            or type(data.chunkIndex) ~= 'number'
            or data.chunkIndex < 0
            or data.chunkIndex ~= math.floor(data.chunkIndex)
            or data.chunkIndex ~= capture.nextChunk
            or data.chunkIndex >= WailsSessionSecurityPrivate.maxEvidenceCaptureChunks
        then
            logDev('evidence upload REJECTED src=' .. tostring(src) .. ': chunk phase invalid chunkIndex ' .. tostring(data.chunkIndex))
            WailsSessionSecurityPrivate.failEvidenceCapture(src, capture, 'out-of-order or invalid chunk')
            return
        end
        if type(data.chunkBase64) ~= 'string'
            or #data.chunkBase64 == 0
            or #data.chunkBase64 > 46000
            or data.chunkBase64:match('^[A-Za-z0-9+/]+=?=?$') == nil
            or capture.base64Bytes + #data.chunkBase64
                > WailsSessionSecurityPrivate.maxEvidenceCaptureBase64Bytes
        then
            logDev('evidence upload REJECTED src=' .. tostring(src) .. ': chunk phase invalid chunkBase64 length ' .. tostring(data.chunkBase64 and #data.chunkBase64))
            WailsSessionSecurityPrivate.failEvidenceCapture(
                src,
                capture,
                'chunk encoding or capture byte budget invalid'
            )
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
            WailsSessionSecurityPrivate.failEvidenceCapture(src, capture, 'chunk relay threw')
        elseif deliveredOrErr == false then
            logDev('evidence upload chunk ' .. tostring(data.chunkIndex) .. ' NOT CACHED src=' .. tostring(src))
            WailsSessionSecurityPrivate.failEvidenceCapture(src, capture, 'local spool chunk failed')
        else
            capture.base64Bytes = capture.base64Bytes + #data.chunkBase64
            capture.nextChunk = capture.nextChunk + 1
            capture.lastChunkAt = GetGameTimer()
            if capture.firstChunkAt == nil then capture.firstChunkAt = capture.lastChunkAt end
            if capture.nextChunk % WailsSessionSecurityPrivate.evidenceAckWindowChunks == 0 then
                local acknowledged = sendSecureControl(src, 'evidence_upload_ack', {
                    captureId = capture.captureId,
                    nextChunk = capture.nextChunk,
                })
                if not acknowledged then
                    WailsSessionSecurityPrivate.failEvidenceCapture(
                        src,
                        capture,
                        'failed to acknowledge locally cached evidence window'
                    )
                    return
                end
            end
        end
    elseif data.phase == 'finalize' then
        if capture.phase ~= 'streaming'
            or type(data.totalChunks) ~= 'number'
            or data.totalChunks < 0
            or data.totalChunks > WailsSessionSecurityPrivate.maxEvidenceCaptureChunks
            or data.totalChunks ~= math.floor(data.totalChunks)
            or data.totalChunks ~= capture.nextChunk
        then
            logDev('evidence upload REJECTED src=' .. tostring(src) .. ': finalize phase invalid totalChunks ' .. tostring(data.totalChunks))
            WailsSessionSecurityPrivate.failEvidenceCapture(src, capture, 'invalid finalize phase')
            return
        end
        capture.phase = 'finalizing'
        capture.finalizeAt = GetGameTimer()
        local payload = json.encode({
            captureId = capture.captureId,
            totalChunks = math.floor(data.totalChunks),
        })
        local result = callIngress(function(payloadJson, requestId)
            ingress():wailsEvidenceFinalize(payloadJson, requestId)
        end, 15000, payload)

        local stillCurrentCapture = pendingEvidenceCaptures[src] == capture
        local windowCloseOk, windowClosed = pcall(function()
            return ingress():wailsTransportSetEvidenceWindow(src, capture.captureId, false)
        end)
        if stillCurrentCapture and (not windowCloseOk or windowClosed ~= true) then
            logDev('failed to close evidence transport window for ' .. tostring(src))
        end
        if not stillCurrentCapture then return end
        pendingEvidenceCaptures[src] = nil
        local resultData = type(result) == 'table' and result.ok == true
            and type(result.data) == 'table'
            and result.data
            or nil
        local cachedCaptureId = resultData and resultData.captureId or nil
        local cached = resultData and resultData.cached or nil
        local videoBytes = resultData and resultData.videoBytes or nil
        local evidenceHash = resultData and resultData.evidenceHash or nil
        local evidenceValid = cached == true
            and cachedCaptureId == capture.captureId
            and type(videoBytes) == 'number'
            and videoBytes == math.floor(videoBytes)
            and videoBytes >= 1
            and videoBytes <= (4 * 1024 * 1024)
            and type(evidenceHash) == 'string'
            and #evidenceHash == 64
            and evidenceHash:match('^[a-f0-9]+$') ~= nil
        if evidenceValid then
            logDev('evidence cached locally src=' .. tostring(src) .. ': ' .. capture.captureId)
            capture.promise:resolve({
                captureId = capture.captureId,
                cached = true,
                videoBytes = videoBytes,
                evidenceHash = evidenceHash,
            })
        else
            local resultError = type(result) == 'table' and result.error or 'finalize_failed'
            logDev('evidence capture failed for ' .. tostring(src) .. ': ' .. tostring(resultError))
            capture.promise:resolve(nil)
        end
    else
        WailsSessionSecurityPrivate.failEvidenceCapture(src, capture, 'unknown evidence phase')
    end
end
secureMessageHandlers.evidence_upload = handleSecureEvidenceUpload

local function sanitizeClientLiveState(data, src) LPH_ATTRIBUTES(PRESET(FAST))
    if type(data) ~= 'table' then return nil end
    local state = {}
    if type(data.fps) == 'number' and data.fps == data.fps
        and data.fps >= 1 and data.fps <= 1000
    then
        state.fps = math.floor(data.fps)
    end
    if type(data.speed) == 'number' and data.speed == data.speed and data.speed >= 0 and data.speed <= 1000 then
        state.speed = data.speed
    end
    if type(data.weapon) == 'string' and #data.weapon > 0 and #data.weapon <= 64 then
        state.weapon = data.weapon
    end
    if type(data.ammo) == 'number' and data.ammo == data.ammo and data.ammo >= 0 and data.ammo <= 100000 then
        state.ammo = math.floor(data.ammo)
    end
    if type(data.health) == 'number' and data.health == data.health
        and data.health >= 0 and data.health <= 1000
    then
        state.health = data.health
    end
    if type(data.position) == 'table' then
        local px, py, pz = data.position.x, data.position.y, data.position.z
        if type(px) == 'number' and type(py) == 'number' and type(pz) == 'number'
            and px == px and py == py and pz == pz
            and math.abs(px) <= 20000 and math.abs(py) <= 20000 and math.abs(pz) <= 20000
        then
            state.position = { x = px, y = py, z = pz }
        end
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
    if type(data.camRot) == 'table' then
        local cx, cz = data.camRot.x, data.camRot.z
        if type(cx) == 'number' and type(cz) == 'number' and cx == cx and cz == cz
            and math.abs(cx) <= 360 and math.abs(cz) <= 360
        then
            state.camRot = { x = cx, z = cz, scriptCam = data.camRot.scriptCam == true }
        end
    end
    if type(data.skip) == 'table' then
        state.skip = {
            cutscene = data.skip.cutscene == true,
            playerSwitch = data.skip.playerSwitch == true,
            spectator = data.skip.spectator == true,
            dead = data.skip.dead == true,
            inVehicle = data.skip.inVehicle == true,
            swimming = data.skip.swimming == true,
            attached = data.skip.attached == true,
        }
        local model = data.skip.model
        if type(model) == 'number' and model >= 0 and model < 4294967296 and model == math.floor(model) then
            state.skip.model = model
        end
    end
    local memo = src and WailsSessionSecurityPrivate.liveStateIdentifierMemo[src]
    local given = data.extraIdentifiers
    if memo and type(given) == 'table' and #given == 3 then
        local c1, c2, c3 = given[1], given[2], given[3]
        if type(c1) == 'table' and type(c2) == 'table' and type(c3) == 'table'
            and c1.type == memo.inType[1] and c1.value == memo.inValue[1]
            and c2.type == memo.inType[2] and c2.value == memo.inValue[2]
            and c3.type == memo.inType[3] and c3.value == memo.inValue[3]
        then
            local sortedType, sortedValue = memo.sortedType, memo.sortedValue
            state.extraIdentifiers = {
                { type = sortedType[1], value = sortedValue[1] },
                { type = sortedType[2], value = sortedValue[2] },
                { type = sortedType[3], value = sortedValue[3] },
            }
            state.identifierSignature = memo.signature
            return state
        end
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
            local inType = { identifiers[1].type, identifiers[2].type, identifiers[3].type }
            local inValue = { identifiers[1].value, identifiers[2].value, identifiers[3].value }
            table.sort(identifiers, function(a, b) return a.value < b.value end)
            state.extraIdentifiers = identifiers
            state.identifierSignature = identifiers[1].value .. '|' .. identifiers[2].value
                .. '|' .. identifiers[3].value
            if src then
                WailsSessionSecurityPrivate.liveStateIdentifierMemo[src] = {
                    inType = inType,
                    inValue = inValue,
                    sortedType = { identifiers[1].type, identifiers[2].type, identifiers[3].type },
                    sortedValue = { identifiers[1].value, identifiers[2].value, identifiers[3].value },
                    signature = state.identifierSignature,
                }
            end
        end
    end
    return state
end

local PLAYER_LIVE_STATE_DEVLOG = {
    maxEntries = 8,
    maxMessageLength = 512,
    severities = { info = true, ok = true, warn = true, dev = true },
}

local function collectLiveStateDevLogs(src, entries) LPH_ATTRIBUTES(PRESET(FAST))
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
            pushPlayerDevLog(src, entry.severity, 'client: ' .. entry.message:sub(1, PLAYER_LIVE_STATE_DEVLOG.maxMessageLength))
            if entry.message:sub(1, 13) == 'clientloader:' then
                logDev(('client %s %s'):format(tostring(src), entry.message:sub(1, PLAYER_LIVE_STATE_DEVLOG.maxMessageLength)))
            end
        end
    end
end

local function handleSecureLiveState(src, data) LPH_ATTRIBUTES(PRESET(FAST))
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

    local state = sanitizeClientLiveState(data, src)
    if state then
        local previous = clientLiveState[src]
        local previousIdentifierSignature = previous and previous.identifierSignature or nil
        secureLiveStateCounters[src] = luaCounter
        clientLiveState[src] = state
        local acceptedAt = GetGameTimer()
        state.receivedAt = acceptedAt
        if previous then
            state.previousSkip = previous.skip
            state.previousReceivedAt = previous.receivedAt
            state.previousHitAt = previous.hitAt
        end
        WailsSessionSecurityPrivate.noteBootstrapWatchdogTick(acceptedAt)
        noteAcceptedLiveState(src, acceptedAt)
        collectLiveStateDevLogs(src, data.devLogs)
        flushPlayerDevLogForSource(src)
        if state.identifierSignature and state.identifierSignature ~= previousIdentifierSignature then
            Wails.SyncPlayerIdentifiers(src, true)
        end
    end
end
secureMessageHandlers.live_state = handleSecureLiveState

WailsSessionSecurityPrivate.eventDropNoticeAt = {}
WailsSessionSecurityPrivate.eventDropNoticeCount = 0
function WailsSessionSecurityPrivate.emitEventDropNotice(resource, eventName)
    if GetConvar('wails_event_drop_notice', '0') ~= '1' then return end
    if type(eventName) ~= 'string' or #eventName < 1 or #eventName > 96 or eventName:find('[%z\r\n]') ~= nil then
        return
    end
    local key = resource .. '\0' .. eventName
    local now = GetGameTimer()
    local last = WailsSessionSecurityPrivate.eventDropNoticeAt[key]
    if last and WailsSessionSecurityPrivate.timerElapsed(now, last) < 300000 then return end
    if last == nil then
        WailsSessionSecurityPrivate.eventDropNoticeCount = WailsSessionSecurityPrivate.eventDropNoticeCount + 1
        if WailsSessionSecurityPrivate.eventDropNoticeCount > 256 then
            WailsSessionSecurityPrivate.eventDropNoticeAt = {}
            WailsSessionSecurityPrivate.eventDropNoticeCount = 1
        end
    end
    WailsSessionSecurityPrivate.eventDropNoticeAt[key] = now
    WailsSessionSecurityPrivate.emitPanelLog(
        'warning',
        'Event drops',
        ('[Wails] Dropped server event "%s" from resource "%s": sender not verified.'):format(eventName, resource)
    )
end

secureMessageHandlers.installed_drop = function(src, body)
    if not allowRequest(src, 'installeddrop') or type(body) ~= 'table' then return end
    local resource = body.resource
    if type(resource) ~= 'string' or #resource < 1 or #resource > 64 or resource:find('[^%w_.%-]') then
        return
    end
    if body.kind == 'signature-stale' or body.kind == 'routes-reregistered' then return end
    local line = WailsSessionSecurityPrivate.installedDropLine('client', resource, body.kind, body.event, body.detail)
    if line then logPlayerDev(src, line) end
    if body.kind == 'server-event-dropped' and body.detail == 'no-managed-caller' then
        WailsSessionSecurityPrivate.emitEventDropNotice(resource, body.event)
    end
end
-- BEGIN callsite attestation
WailsSessionSecurityPrivate.callsiteAttestation = {
    files = {}, fileCount = 0, maxFiles = 512, maxFileBytes = 8388608,
    players = {}, fileMismatchers = {}, unreliable = {},
    resourceStartedAt = {}, bootAt = os.time(),
    maxEntries = 64, maxSeenPerPlayer = 8192, strikes = 3, judgeDelayMs = 30000, peerWindowMs = 600000,
}
AddEventHandler('onResourceStart', function(name)
    if type(name) == 'string' then
        WailsSessionSecurityPrivate.callsiteAttestation.resourceStartedAt[name] = os.time()
    end
end)
function WailsSessionSecurityPrivate.attestFile(resource, path)
    local A = WailsSessionSecurityPrivate.callsiteAttestation
    local key = resource .. '\0' .. path
    local generation = WailsSessionSecurityPrivate.startedResourceGeneration
    local cached = A.files[key]
    if cached ~= nil and cached.generation == generation then return cached.entry end
    local entry = false
    local readOk, text = pcall(trustedLoadResourceFile, resource, path)
    if readOk and type(text) == 'string' and #text > 0 and #text <= A.maxFileBytes
        and text:sub(1, 4) ~= 'FXAP' and not text:find('\0', 1, true)
    then
        local lines, count, position = {}, 0, 1
        while true do
            local lineEnd = text:find('\n', position, true)
            count = count + 1
            lines[count] = text:sub(position, (lineEnd or (#text + 1)) - 1)
            if not lineEnd then break end
            position = lineEnd + 1
        end
        entry = { text = text, lines = lines, count = count, names = {} }
    end
    if A.fileCount >= A.maxFiles then A.files, A.fileCount = {}, 0 end
    if cached == nil then A.fileCount = A.fileCount + 1 end
    A.files[key] = { generation = generation, entry = entry }
    return entry
end
-- The same rules shared.lua applies on the client (provenance.frameVerdict and provenance.callsite), applied to
-- the server's copy of the file. A client that runs the bytes the server ships gets the same answer on both sides.
function WailsSessionSecurityPrivate.attestVerdict(entry, line, lineDefined, nativeName, tail)
    if line >= 1 then
        if line > entry.count or lineDefined > entry.count then return 'forged-line' end
        if lineDefined >= 1 and not entry.lines[lineDefined]:find('function', 1, true) then return 'forged-function' end
    end
    if tail or line < 1 or line > entry.count then return nil end
    local names = entry.names[nativeName]
    if names == nil then
        names = false
        if entry.text:find(nativeName, 1, true) or entry.text:find('InvokeNative', 1, true) then
            names = { nativeName, 'InvokeNative' }
            for alias in entry.text:gmatch('([%w_%.:]+)%s*=%s*[%w_%.]-' .. nativeName .. '%f[^%w_]') do
                local last = alias:match('([%w_]+)$')
                if last and last ~= nativeName and #names < 34 then names[#names + 1] = last end
            end
        end
        entry.names[nativeName] = names
    end
    if names == false then return nil end
    local text = entry.lines[line]
    for index = 1, #names do
        if text:find(names[index], 1, true) then return nil end
    end
    return 'forged-callsite'
end
-- A file edited on the server after its resource started is not what clients run: never judged.
function WailsSessionSecurityPrivate.attestFileReliable(resource, path)
    local A = WailsSessionSecurityPrivate.callsiteAttestation
    local key = resource .. '\0' .. path
    if A.unreliable[key] == WailsSessionSecurityPrivate.startedResourceGeneration then return false end
    local startedAt = A.resourceStartedAt[resource] or A.bootAt
    local statOk, modifiedAt = pcall(function() return ingress():wailsFileModifiedAt(resource, path) end)
    if not statOk or type(modifiedAt) ~= 'number' or modifiedAt < 0 or modifiedAt > startedAt then
        A.unreliable[key] = WailsSessionSecurityPrivate.startedResourceGeneration
        return false
    end
    return true
end
function WailsSessionSecurityPrivate.attestPlayer(src)
    local A = WailsSessionSecurityPrivate.callsiteAttestation
    local epoch = WailsSessionSecurityPrivate.connectionEpochs[src]
    if epoch == nil then return nil end
    local state = A.players[src]
    if type(state) ~= 'table' or state.connectionEpoch ~= epoch then
        state = { connectionEpoch = epoch, seen = {}, seenCount = 0, mismatches = {}, mismatchCount = 0 }
        A.players[src] = state
    end
    return state
end
function WailsSessionSecurityPrivate.noteCallsiteAttestation(src, body)
    local P = WailsSessionSecurityPrivate
    local A = P.callsiteAttestation
    if not P.authConfigurationReady or detectionConfig.AntiLoadInjection ~= true then return end
    local entries = body.entries
    if type(entries) ~= 'table' or #entries < 1 or #entries > A.maxEntries then return end
    local state = P.attestPlayer(src)
    if state == nil then return end
    local now = GetGameTimer()
    for index = 1, #entries do
        local item = entries[index]
        if type(item) == 'table' then
            local resource, path, nativeName = item[1], item[2], item[6]
            local line, lineDefined, lastDefined = tonumber(item[3]), tonumber(item[4]), tonumber(item[5])
            local tail = item[7] == true
            if type(resource) == 'string' and #resource >= 1 and #resource <= 64 and not resource:find('[^%w_.%-]')
                and type(path) == 'string' and #path >= 5 and #path <= 256 and not path:find('..', 1, true)
                and not path:find('[%z\1-\31\\]') and path:sub(1, 1) ~= '/' and path:lower():sub(-4) == '.lua'
                and type(nativeName) == 'string' and #nativeName >= 1 and #nativeName <= 64
                and not nativeName:find('[^%w_.]')
                and line and lineDefined and lastDefined
                and line == math.floor(line) and lineDefined == math.floor(lineDefined)
                and lastDefined == math.floor(lastDefined)
                and line >= -1 and line <= 10000000 and lineDefined >= -1 and lineDefined <= 10000000
                and lastDefined >= -1 and lastDefined <= 10000000
                and GetResourceState(resource) == 'started'
            then
                local key = table.concat({ resource, path, line, lineDefined, nativeName, tail and 't' or 'f' }, '\0')
                if state.seen[key] == nil and state.seenCount < A.maxSeenPerPlayer then
                    state.seen[key] = true
                    state.seenCount = state.seenCount + 1
                    local file = P.attestFile(resource, path)
                    local verdict = file and P.attestVerdict(file, line, lineDefined, nativeName, tail) or nil
                    if verdict ~= nil then
                        local fileKey = resource .. '\0' .. path
                        local mismatchers = A.fileMismatchers[fileKey]
                        if mismatchers == nil then
                            mismatchers = {}
                            A.fileMismatchers[fileKey] = mismatchers
                        end
                        mismatchers[src] = now
                        logPlayerDev(src, ('callsite attestation: %s at %s/%s:%d (function at %d) does not match the server copy (%s)')
                            :format(nativeName, resource, path, line, lineDefined, verdict))
                        if state.mismatches[key] == nil then
                            state.mismatches[key] = { fileKey = fileKey, resource = resource, path = path }
                            state.mismatchCount = state.mismatchCount + 1
                        end
                    end
                end
            end
        end
    end
    if state.mismatchCount >= A.strikes and not state.judging then
        state.judging = true
        local epoch = state.connectionEpoch
        Citizen.SetTimeout(A.judgeDelayMs, function()
            state.judging = false
            if P.connectionEpochs[src] ~= epoch or A.players[src] ~= state then return end
            P.judgeCallsiteAttestation(src, state)
        end)
    end
end
function WailsSessionSecurityPrivate.judgeCallsiteAttestation(src, state)
    local P = WailsSessionSecurityPrivate
    local A = P.callsiteAttestation
    if detectionConfig.AntiLoadInjection ~= true then return false end
    local now = GetGameTimer()
    local counted, kept = 0, {}
    for key, mismatch in pairs(state.mismatches) do
        local peers = 0
        for other, at in pairs(A.fileMismatchers[mismatch.fileKey] or {}) do
            if other ~= src and P.connectionEpochs[other] ~= nil and P.timerElapsed(now, at) <= A.peerWindowMs then
                peers = peers + 1
            end
        end
        local fresh = P.attestFile(mismatch.resource, mismatch.path)
        local cached = A.files[mismatch.fileKey]
        local readOk, current = pcall(trustedLoadResourceFile, mismatch.resource, mismatch.path)
        local unchanged = fresh and readOk and current == fresh.text and cached and cached.entry == fresh
        if peers > 0 or not unchanged or not P.attestFileReliable(mismatch.resource, mismatch.path) then
            -- more than one player disagrees with this file, or it changed: the server copy is what is off
            A.unreliable[mismatch.fileKey] = P.startedResourceGeneration
            logPlayerDev(src, ('callsite attestation: %s/%s is not judged (another player or the file itself disagrees)')
                :format(mismatch.resource, mismatch.path))
        else
            counted = counted + 1
            kept[#kept + 1] = mismatch.resource
        end
    end
    if counted < A.strikes then return false end
    if P.laneBan == nil then return false end
    return P.laneBan(src, 'AntiLoadInjection', 'Player tried to use load injection (V296): ' .. kept[1]) == true
end
-- END callsite attestation
secureMessageHandlers.callsite_attest = function(src, body)
    if not allowRequest(src, 'callsiteattest') or type(body) ~= 'table' then return end
    WailsSessionSecurityPrivate.noteCallsiteAttestation(src, body)
end
secureMessageHandlers.installed_holder = function(src, body)
    if not allowRequest(src, 'installedholder') or type(body) ~= 'table' then return end
    WailsSessionSecurityPrivate.noteClientHolder(src, body)
end

secureMessageHandlers.installed_intent = function(src, body)
    if not allowRequest(src, 'installedintent') or type(body) ~= 'table' then return end
    WailsSessionSecurityPrivate.noteAnnouncedIntent(src, body)
end

secureMessageHandlers.ped_identity = function(src, body)
    if not allowRequest(src, 'pedidentity') or type(body) ~= 'table' then return end
    local sequence = tonumber(body.seq)
    local model = tonumber(body.model)
    local netId = tonumber(body.netId)
    if not sequence or sequence ~= math.floor(sequence) or sequence < 1 or sequence > 2147483647
        or not model or model ~= math.floor(model)
        or model < -2147483648 or model > 4294967295
        or not netId or netId ~= math.floor(netId) or netId < 0 or netId > 4294967295
    then
        return
    end
    local epoch = WailsSessionSecurityPrivate.connectionEpochs[src]
    if epoch == nil then return end
    local previous = WailsSessionSecurityPrivate.pedIdentitySamples[src]
    if type(previous) == 'table' and previous.connectionEpoch == epoch
        and type(previous.sequence) == 'number' and sequence <= previous.sequence
    then
        return
    end
    if model < 0 then model = model + 4294967296 end
    WailsSessionSecurityPrivate.pedIdentitySamples[src] = {
        connectionEpoch = epoch,
        sequence = sequence,
        model = model,
        netId = netId,
        receivedAt = GetGameTimer(),
    }
end

function WailsSessionSecurityPrivate.validWebrtcStreamId(streamId)
    return type(streamId) == 'string'
        and #streamId == 36
        and streamId:sub(9, 9) == '-'
        and streamId:sub(14, 14) == '-'
        and streamId:sub(19, 19) == '-'
        and streamId:sub(24, 24) == '-'
        and streamId:match('^[0-9a-f%-]+$') ~= nil
        and #streamId:gsub('-', '') == 32
end

function WailsSessionSecurityPrivate.pruneWebrtcStreams(src, now)
    local state = WailsSessionSecurityPrivate.webrtcClientSessions[src]
    if not state then return nil end
    for streamId, stream in pairs(state.streams) do
        local elapsed = WailsSessionSecurityPrivate.timerElapsed(now, stream.lastSeenAt)
        local expired = (
            (stream.phase == nil or stream.phase == 'signaling')
            and elapsed > WailsSessionSecurityPrivate.webrtcSignalingTtlMs
        ) or (
            stream.phase == 'closing'
            and elapsed > WailsSessionSecurityPrivate.webrtcClosingTtlMs
        )
        if expired then
            local stopped = sendSecureControl(src, 'webrtc_stop_stream', { streamId = streamId })
            state.streams[streamId] = nil
            state.streamCount = math.max(0, state.streamCount - 1)
            if not stopped then
                state.cleanupFailed = true
                WailsSessionSecurityPrivate.disconnectClientSession(
                    src,
                    '[WailsAC]\nWebRTC stream cleanup failed.\nPlease reconnect.'
                )
                return state
            end
        end
    end
    return state
end

function WailsSessionSecurityPrivate.evictStaleWebrtcStream(src, state, now)
    local oldestId, oldestAge = nil, nil
    for streamId, stream in pairs(state.streams) do
        local age = WailsSessionSecurityPrivate.timerElapsed(now, stream.createdAt or stream.lastSeenAt)
        if age >= WailsSessionSecurityPrivate.webrtcEvictMinAgeMs
            and (oldestAge == nil or age > oldestAge)
        then
            oldestId, oldestAge = streamId, age
        end
    end
    if oldestId == nil then return false end
    if not sendSecureControl(src, 'webrtc_stop_stream', { streamId = oldestId }) then return false end
    WailsSessionSecurityPrivate.purgeWebrtcQueueForStream(state, oldestId)
    state.streams[oldestId] = nil
    state.streamCount = math.max(0, state.streamCount - 1)
    logDev(('webrtc: evicted stale stream %s for %s to make room'):format(
        tostring(oldestId),
        tostring(src)
    ))
    return true
end

function WailsSessionSecurityPrivate.registerWebrtcStream(src, streamId)
    if not WailsSessionSecurityPrivate.validWebrtcStreamId(streamId) then
        return nil, 'invalid stream id'
    end
    local now = GetGameTimer()
    local state = WailsSessionSecurityPrivate.pruneWebrtcStreams(src, now)
    if not state then
        state = {
            streams = {},
            streamCount = 0,
            inFlight = 0,
            queue = {},
            queuedBytes = 0,
            drainRunning = false,
            cleanupFailed = false,
        }
        WailsSessionSecurityPrivate.webrtcClientSessions[src] = state
    end
    if state.cleanupFailed then return nil, 'stream cleanup failed' end
    local stream = state.streams[streamId]
    if stream then
        if stream.phase == 'signaling' then stream.lastSeenAt = now end
        return stream
    end
    if state.streamCount >= WailsSessionSecurityPrivate.webrtcMaxActiveStreams
        and not WailsSessionSecurityPrivate.evictStaleWebrtcStream(src, state, now)
    then
        return nil, 'active stream limit reached'
    end
    stream = { lastSeenAt = now, createdAt = now, phase = 'signaling' }
    state.streams[streamId] = stream
    state.streamCount = state.streamCount + 1
    return stream
end

function WailsSessionSecurityPrivate.requireWebrtcStream(src, streamId)
    if not WailsSessionSecurityPrivate.validWebrtcStreamId(streamId) then return nil end
    local state = WailsSessionSecurityPrivate.pruneWebrtcStreams(src, GetGameTimer())
    if state and state.cleanupFailed then return nil, state end
    local stream = state and state.streams[streamId] or nil
    return stream, state
end

function WailsSessionSecurityPrivate.removeWebrtcStream(src, streamId)
    local state = WailsSessionSecurityPrivate.webrtcClientSessions[src]
    if not state or not state.streams[streamId] then return end
    state.streams[streamId] = nil
    state.streamCount = math.max(0, state.streamCount - 1)
end

function WailsSessionSecurityPrivate.purgeWebrtcQueueForStream(state, streamId)
    if type(state) ~= 'table' or type(state.queue) ~= 'table' then return end
    local retained = {}
    local retainedBytes = 0
    for _, item in ipairs(state.queue) do
        if item.streamId ~= streamId then
            retained[#retained + 1] = item
            retainedBytes = retainedBytes + #item.payload
        end
    end
    state.queue = retained
    state.queuedBytes = retainedBytes
end

function WailsSessionSecurityPrivate.abortWebrtcStream(src, state, streamId, reason)
    if WailsSessionSecurityPrivate.webrtcClientSessions[src] ~= state then return end
    WailsSessionSecurityPrivate.purgeWebrtcQueueForStream(state, streamId)
    if not state.streams[streamId] then return end
    local stopped = sendSecureControl(src, 'webrtc_stop_stream', { streamId = streamId })
    WailsSessionSecurityPrivate.removeWebrtcStream(src, streamId)
    if not stopped and GetPlayerName(src) ~= nil then
        WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nWebRTC signaling failed.\nPlease reconnect.'
        )
    end
    logDev(('webrtc: aborted stream %s for %s: %s'):format(
        tostring(streamId),
        tostring(src),
        tostring(reason)
    ))
end

function WailsSessionSecurityPrivate.drainWebrtcQueue(src, state)
    while WailsSessionSecurityPrivate.webrtcClientSessions[src] == state
        and #state.queue > 0
    do
        local item = table.remove(state.queue, 1)
        state.queuedBytes = math.max(0, state.queuedBytes - #item.payload)
        state.inFlight = 1
        local result = callIngress(
            function(payloadJson, requestId)
                ingress():wailsSyncWebrtcEvent(payloadJson, requestId)
            end,
            10000,
            item.payload
        )
        state.inFlight = 0
        if WailsSessionSecurityPrivate.webrtcClientSessions[src] ~= state then return end
        if type(result) ~= 'table' or result.ok ~= true then
            local resultError = type(result) == 'table' and result.error or 'invalid result'
            logDev(('failed to relay WebRTC client event (%s): %s'):format(
                tostring(item.eventType),
                tostring(resultError or 'unknown error')
            ))
            WailsSessionSecurityPrivate.abortWebrtcStream(
                src,
                state,
                item.streamId,
                'ingress relay failed'
            )
        end
    end
    if WailsSessionSecurityPrivate.webrtcClientSessions[src] == state then
        state.drainRunning = false
    end
end

function WailsSessionSecurityPrivate.enqueueWebrtcEvent(src, state, item)
    if WailsSessionSecurityPrivate.webrtcClientSessions[src] ~= state
        or type(item) ~= 'table'
        or type(item.payload) ~= 'string'
    then
        return false
    end
    if #state.queue >= WailsSessionSecurityPrivate.webrtcMaxQueuedEvents
        or state.queuedBytes + #item.payload
            > WailsSessionSecurityPrivate.webrtcMaxQueuedBytes
    then
        return false
    end
    state.queue[#state.queue + 1] = item
    state.queuedBytes = state.queuedBytes + #item.payload
    if not state.drainRunning then
        state.drainRunning = true
        CreateThread(function()
            WailsSessionSecurityPrivate.drainWebrtcQueue(src, state)
        end)
    end
    return true
end

function WailsSessionSecurityPrivate.hasOnlyTableKeys(value, allowed)
    if type(value) ~= 'table' then return false end
    for key in pairs(value) do
        if allowed[key] ~= true then return false end
    end
    return true
end

function WailsSessionSecurityPrivate.isJsonNull(value)
    if value == nil then return true end
    if type(json) ~= 'table' then return false end
    local sentinel = trustedRawget(json, 'null')
    return sentinel ~= nil and value == sentinel
end

function WailsSessionSecurityPrivate.validWebrtcClientEvent(eventType, data)
    if type(data) ~= 'table'
        or not WailsSessionSecurityPrivate.validWebrtcStreamId(data.streamId)
    then
        return false
    end
    if eventType == 'answer' then
        return WailsSessionSecurityPrivate.hasOnlyTableKeys(data, { streamId = true, answer = true })
            and type(data.answer) == 'table'
            and WailsSessionSecurityPrivate.hasOnlyTableKeys(data.answer, { type = true, sdp = true })
            and data.answer.type == 'answer'
            and type(data.answer.sdp) == 'string'
            and #data.answer.sdp >= 1
            and #data.answer.sdp <= 96 * 1024
    end
    if eventType == 'ice_candidate' then
        if not WailsSessionSecurityPrivate.hasOnlyTableKeys(
            data,
            { streamId = true, candidate = true }
        ) or type(data.candidate) ~= 'table'
            or not WailsSessionSecurityPrivate.hasOnlyTableKeys(data.candidate, {
                candidate = true,
                sdpMid = true,
                sdpMLineIndex = true,
                usernameFragment = true,
            })
            or type(data.candidate.candidate) ~= 'string'
            or #data.candidate.candidate < 1
            or #data.candidate.candidate > 16384
        then
            return false
        end
        if not WailsSessionSecurityPrivate.isJsonNull(data.candidate.sdpMid)
            and (type(data.candidate.sdpMid) ~= 'string' or #data.candidate.sdpMid > 256)
        then
            return false
        end
        if not WailsSessionSecurityPrivate.isJsonNull(data.candidate.sdpMLineIndex)
            and (type(data.candidate.sdpMLineIndex) ~= 'number'
                or data.candidate.sdpMLineIndex ~= math.floor(data.candidate.sdpMLineIndex)
                or data.candidate.sdpMLineIndex < 0
                or data.candidate.sdpMLineIndex > 65535)
        then
            return false
        end
        return WailsSessionSecurityPrivate.isJsonNull(data.candidate.usernameFragment)
            or (type(data.candidate.usernameFragment) == 'string'
                and #data.candidate.usernameFragment <= 256)
    end
    if eventType == 'stream_started' then
        return WailsSessionSecurityPrivate.hasOnlyTableKeys(data, { streamId = true })
    end
    if eventType == 'stream_stopped' then
        return WailsSessionSecurityPrivate.hasOnlyTableKeys(
            data,
            { streamId = true, reason = true }
        ) and (data.reason == nil
            or (type(data.reason) == 'string' and #data.reason >= 1 and #data.reason <= 256))
    end
    if eventType == 'stream_error' then
        return WailsSessionSecurityPrivate.hasOnlyTableKeys(
            data,
            { streamId = true, error = true }
        ) and type(data.error) == 'string'
            and #data.error >= 1
            and #data.error <= 512
    end
    return false
end

local function relayToTargetPlayer(payloadJson, messageType, streamAction)
    local data = decodeJsonTable(payloadJson)
    if not data then
        logDev(('webrtc: bad push payload for %s'):format(messageType))
        return
    end

    local playerId, targetError = WailsSessionSecurityPrivate.resolveBoundPlayerTarget(data, 'playerId')
    if not playerId then
        logDev(('webrtc: rejected %s push: %s'):format(messageType, tostring(targetError)))
        return
    end
    if not WailsSessionSecurityPrivate.validWebrtcStreamId(data.streamId) then
        logDev(('webrtc: rejected %s push with invalid stream id'):format(messageType))
        return false
    end
    local registeredNew = false
    if streamAction == 'start' then
        local existing = WailsSessionSecurityPrivate.requireWebrtcStream(playerId, data.streamId)
        local stream, streamError =
            WailsSessionSecurityPrivate.registerWebrtcStream(playerId, data.streamId)
        if not stream then
            logDev(('webrtc: rejected %s push: %s'):format(messageType, tostring(streamError)))
            return false
        end
        registeredNew = existing == nil
    elseif streamAction == 'stop' then
        local playerState = WailsSessionSecurityPrivate.webrtcClientSessions[playerId]
        if not playerState or not playerState.streams[data.streamId] then
            logDev(('webrtc: rejected %s push for unissued stream'):format(messageType))
            return false
        end
    else
        local stream = WailsSessionSecurityPrivate.requireWebrtcStream(playerId, data.streamId)
        if not stream or stream.phase == 'closing' then
            logDev(('webrtc: rejected %s push for unissued or closing stream'):format(messageType))
            return false
        end
        if stream.phase == 'signaling' then stream.lastSeenAt = GetGameTimer() end
    end

    if not sendSecureControl(playerId, messageType, data) then
        if registeredNew then
            WailsSessionSecurityPrivate.removeWebrtcStream(playerId, data.streamId)
        end
        logDev(('webrtc: encrypted push failed for %s to %s'):format(messageType, tostring(playerId)))
        return false
    end
    if streamAction == 'stop' then
        local playerState = WailsSessionSecurityPrivate.webrtcClientSessions[playerId]
        local stream = playerState and playerState.streams[data.streamId] or nil
        if stream then
            stream.phase = 'closing'
            stream.lastSeenAt = GetGameTimer()
        end
    end
    return true
end

AddEventHandler(Wails.internalEvent('wails:push:webrtc:start_stream_request'), function(capability, payloadJson)
    if not guardInternalEvent(capability, 'wails:push:webrtc:start_stream_request') then return end
    local data = decodeJsonTable(payloadJson)
    if not data then
        logDev('webrtc: bad start-stream probe payload')
        return
    end

    if data.probeId ~= nil then
        local playerId = WailsSessionSecurityPrivate.resolveBoundPlayerTarget(data, 'playerId')
        local probe = playerId and heartbeatWebrtcProbes[playerId] or nil
        if type(data.probeId) ~= 'string' or type(data.streamId) ~= 'string'
            or not probe or probe.probeId ~= data.probeId
            or probe.playerLicense ~= data.playerLicense
            or probe.connectionEpoch ~= data.connectionEpoch
            or probe.resourceBootId ~= data.resourceBootId
            or os.time() * 1000 > probe.deadlineAt
        then
            logDev('webrtc: rejected mismatched or expired heartbeat probe stream request')
            return
        end
        if relayToTargetPlayer(payloadJson, 'webrtc_start_stream', 'start') then
            probe.streamId = data.streamId
        end
        return
    end
    relayToTargetPlayer(payloadJson, 'webrtc_start_stream', 'start')
end)

AddEventHandler(Wails.internalEvent('wails:push:webrtc:offer'), function(capability, payloadJson)
    if not guardInternalEvent(capability, 'wails:push:webrtc:offer') then return end
    relayToTargetPlayer(payloadJson, 'webrtc_offer')
end)

AddEventHandler(Wails.internalEvent('wails:push:webrtc:ice_candidate_remote'), function(capability, payloadJson)
    if not guardInternalEvent(capability, 'wails:push:webrtc:ice_candidate_remote') then return end
    relayToTargetPlayer(payloadJson, 'webrtc_ice_candidate')
end)

AddEventHandler(Wails.internalEvent('wails:push:webrtc:stop_stream'), function(capability, payloadJson)
    if not guardInternalEvent(capability, 'wails:push:webrtc:stop_stream') then return end
    relayToTargetPlayer(payloadJson, 'webrtc_stop_stream', 'stop')
end)

local function handleSecureWebrtcClientEvent(src, body)
    if not allowRequest(src, 'webrtc') then
        WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nWebRTC signaling rate exceeded.\nPlease reconnect.'
        )
        return
    end
    if not WailsSessionSecurityPrivate.hasOnlyTableKeys(
        body,
        { eventType = true, data = true }
    ) or type(body.eventType) ~= 'string'
        or #body.eventType > 64
        or type(body.data) ~= 'table'
    then
        logDev('webrtc: invalid decrypted client payload')
        return
    end
    local eventType = body.eventType
    local data = body.data
    local stream, playerState =
        WailsSessionSecurityPrivate.requireWebrtcStream(src, data.streamId)
    if not stream then
        logDev(('webrtc: bad client event payload (%s)'):format(tostring(eventType)))
        return
    end

    if eventType == 'heartbeat_probe_health' then
        if stream.phase == 'closing' then return end
        handleHeartbeatWebrtcProbeHealth(src, data)
        return
    end
    if not WailsSessionSecurityPrivate.validWebrtcClientEvent(eventType, data) then
        logDev(('webrtc: rejected invalid or unsupported client event (%s)'):format(
            tostring(eventType)
        ))
        return
    end
    if stream.phase == 'closing'
        and eventType ~= 'stream_stopped'
        and eventType ~= 'stream_error'
    then
        logDev(('webrtc: rejected non-terminal event for closing stream %s'):format(
            tostring(data.streamId)
        ))
        return
    end
    if stream.phase == 'signaling' then stream.lastSeenAt = GetGameTimer() end

    if stream.ingameViewer ~= nil then
        local forward = WailsSessionSecurityPrivate.ingameForwardStreamEvent
        if type(forward) == 'function' then pcall(forward, src, data.streamId, stream, eventType, data) end
        if eventType == 'stream_started' then
            stream.phase = 'active'
            stream.lastSeenAt = GetGameTimer()
        end
        if eventType == 'stream_stopped' or eventType == 'stream_error' then
            WailsSessionSecurityPrivate.removeWebrtcStream(src, data.streamId)
        end
        return
    end

    local payloadOk, payload = pcall(json.encode, {
        eventType = eventType,
        streamId = data.streamId,
        data = data,
    })
    if not payloadOk or type(payload) ~= 'string' or #payload > 128 * 1024 then
        logDev(('webrtc: failed to encode bounded client event (%s)'):format(tostring(eventType)))
        return
    end

    local queued = WailsSessionSecurityPrivate.enqueueWebrtcEvent(src, playerState, {
        eventType = eventType,
        streamId = data.streamId,
        payload = payload,
    })
    if not queued then
        WailsSessionSecurityPrivate.abortWebrtcStream(
            src,
            playerState,
            data.streamId,
            'bounded signaling queue overflow'
        )
        return
    end
    if eventType == 'stream_started' then
        stream.phase = 'active'
        stream.lastSeenAt = GetGameTimer()
    end
    if eventType == 'stream_stopped' or eventType == 'stream_error' then
        WailsSessionSecurityPrivate.removeWebrtcStream(src, data.streamId)
    end
end
secureMessageHandlers.webrtc_client_event = handleSecureWebrtcClientEvent

AddEventHandler(Wails.internalEvent('wails:push:player:ban'), function(capability, payloadJson)
    if not guardInternalEvent(capability, 'wails:push:player:ban') then return end
    local data = decodeJsonTable(payloadJson)
    if not data then return end

    local serverId, targetError = WailsSessionSecurityPrivate.resolveBoundPlayerTarget(data, 'serverId')
    if not serverId then
        logDev('player:ban rejected stale target: ' .. tostring(targetError))
        return
    end

    if type(data.reason) ~= 'string'
        or #data.reason < 1
        or #data.reason > 300
        or data.reason:find('[%z\r\n]')
        or data.reason:find('%S') == nil
    then
        logDev('player:ban rejected malformed reason')
        return
    end
    local reason = data.reason
    reportAndBanPlayer(serverId, 'Manuell', reason, true)
end)

AddEventHandler(Wails.internalEvent('wails:push:player:kick'), function(capability, payloadJson)
    if not guardInternalEvent(capability, 'wails:push:player:kick') then return end
    local data = decodeJsonTable(payloadJson)
    if not data then return end

    local serverId, targetError = WailsSessionSecurityPrivate.resolveBoundPlayerTarget(data, 'serverId')
    if not serverId then
        logDev('player:kick rejected stale target: ' .. tostring(targetError))
        return
    end

    WailsSessionSecurityPrivate.notifyGameplayBypassHolders(
        'kick',
        GetPlayerName(serverId) or ('#' .. serverId),
        'Admin Kick'
    )
    DropPlayer(serverId, '[WailsAC]\nYou were kicked by a server administrator.')
end)

AddEventHandler(Wails.internalEvent('wails:push:player:message'), function(capability, payloadJson)
    if not guardInternalEvent(capability, 'wails:push:player:message') then return end
    local data = decodeJsonTable(payloadJson)
    if not data then return end

    local serverId, targetError = WailsSessionSecurityPrivate.resolveBoundPlayerTarget(data, 'serverId')
    if not serverId then
        logDev('player:message rejected stale target: ' .. tostring(targetError))
        return
    end

    if type(data.message) ~= 'string'
        or #data.message < 1
        or #data.message > 300
        or data.message:find('[%c]')
        or data.message:find('%S') == nil
    then
        logDev('player:message rejected malformed message')
        return
    end

    if type(data.sender) ~= 'string'
        or #data.sender < 1
        or #data.sender > 64
        or data.sender:find('[%c]')
        or data.sender:find('%S') == nil
    then
        logDev('player:message rejected malformed sender')
        return
    end

    if not sendSecureControl(serverId, 'admin_message', {
        sender = data.sender,
        message = data.message,
    }) then
        logDev('player:message encrypted NUI delivery failed')
    end
end)

do
Wails.NativeWatch = Wails.NativeWatch or {}
Wails.NativeWatch.CHECK_INTERVAL_MS = 500
Wails.NativeWatch.MISMATCH_THRESHOLD_MS = 1000
Wails.NativeWatch.MAX_CHANGES_PER_REPORT = 50
Wails.NativeWatch.MAX_NATIVE_NAME_LEN = 64
Wails.NativeWatch.MAX_STRING_VALUE_LEN = 128

Wails.NativeWatch.active = {}
Wails.NativeWatch.revisions = {}
Wails.NativeWatch.lastClientValue = {}
Wails.NativeWatch.mismatchSince = {}
Wails.NativeWatch.mismatchReported = {}

Wails.NativeWatch.crossCheckNatives = {
    IsPedInAnyVehicle = function(ped) return IsPedInAnyVehicle(ped, false) end,
    IsPedSwimming = function(ped) return IsPedSwimming(ped) end,
}

function Wails.NativeWatch.nextRevision(serverId)
    local revision = (Wails.NativeWatch.revisions[serverId] or 0) + 1
    if revision > 1000000000000 then return nil end
    Wails.NativeWatch.revisions[serverId] = revision
    return revision
end

function Wails.NativeWatch.pushState(serverId)
    local token = sessionTokens[serverId]
    local revision = Wails.NativeWatch.revisions[serverId]
    if not token or not revision then return false end
    TriggerClientEvent(
        'wails:native-watch:update',
        serverId,
        token,
        revision,
        Wails.NativeWatch.active[serverId] == true
    )
    return true
end

function Wails.NativeWatch.stop(serverId)
    if Wails.NativeWatch.active[serverId] then
        Wails.NativeWatch.active[serverId] = nil
        if not Wails.NativeWatch.nextRevision(serverId) or not Wails.NativeWatch.pushState(serverId) then
            local state = transportWatch[serverId]
            if state then state.banning = true end
            if GetPlayerName(serverId) ~= nil then
                DropPlayer(serverId, '[WailsAC]\nNative-watch control synchronization failed.\nPlease reconnect.')
            end
        end
    end
    Wails.NativeWatch.lastClientValue[serverId] = nil
    Wails.NativeWatch.mismatchSince[serverId] = nil
    Wails.NativeWatch.mismatchReported[serverId] = nil
end

function Wails.NativeWatch.start(serverId)
    local state = transportWatch[serverId]
    if not sessionTokens[serverId] or not state or not state.ready or state.banning then
        return false
    end
    if Wails.NativeWatch.active[serverId] then return Wails.NativeWatch.pushState(serverId) end
    Wails.NativeWatch.active[serverId] = true
    Wails.NativeWatch.lastClientValue[serverId] = {}
    Wails.NativeWatch.mismatchSince[serverId] = {}
    Wails.NativeWatch.mismatchReported[serverId] = {}
    if not Wails.NativeWatch.nextRevision(serverId) or not Wails.NativeWatch.pushState(serverId) then
        Wails.NativeWatch.active[serverId] = nil
        Wails.NativeWatch.lastClientValue[serverId] = nil
        Wails.NativeWatch.mismatchSince[serverId] = nil
        Wails.NativeWatch.mismatchReported[serverId] = nil
        return false
    end
    return true
end

function Wails.NativeWatch.sendReport(serverId, changes, snapshot, snapshotStart)
    if not ingress():wailsIsConnected() then return end
    local payload = json.encode({
        serverId = serverId,
        changes = changes,
        snapshot = snapshot == true,
        snapshotStart = snapshot == true and snapshotStart == true,
    })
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

AddEventHandler(Wails.internalEvent('wails:push:player:watchNatives'), function(capability, payloadJson)
    if not guardInternalEvent(capability, 'wails:push:player:watchNatives') then return end
    local data = decodeJsonTable(payloadJson)
    if not data then return end

    local serverId, targetError = WailsSessionSecurityPrivate.resolveBoundPlayerTarget(data, 'serverId')
    if not serverId then
        logDev('watchNatives: rejected stale target: ' .. tostring(targetError))
        return
    end
    if type(data.enabled) ~= 'boolean' then
        logDev('watchNatives: rejected malformed enabled flag')
        return
    end

    if data.enabled then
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

function Wails.NativeWatch.handleSecure(src, body)
    if not Wails.NativeWatch.active[src] then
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

    local snapshot = type(body) == 'table' and body.snapshot == true
    local snapshotStart = snapshot and type(body) == 'table' and body.snapshotStart == true
    local cache = Wails.NativeWatch.lastClientValue[src]
    if snapshotStart then
        cache = {}
        Wails.NativeWatch.lastClientValue[src] = cache
    end
    if cache then
        for _, entry in ipairs(changes) do
            cache[entry.native] = entry.to
        end
    end

    logDev(('native-watch: relaying %d change(s) from %s'):format(#changes, tostring(src)))
    Wails.NativeWatch.sendReport(src, changes, snapshot, snapshotStart)
end
secureMessageHandlers.native_watch = Wails.NativeWatch.handleSecure

secureMessageHandlers.native_invariant = function(src, body)
    if not allowRequest(src, 'nativeinvariant') or type(body) ~= 'table' then return end
    local allowedRules = {
        ['vehicle-handle-exists'] = true,
        ['vehicle-state-equality'] = true,
        ['vehicle-onfoot-exclusive'] = true,
        ['underwater-water-implication'] = true,
        ['speed-velocity-equality'] = true,
        ['coordinate-delta-sequence'] = true,
        ['health-range'] = true,
        ['fatal-death-implication'] = true,
        ['ped-player-climbing-implication'] = true,
        ['armed-selected-weapon-implication'] = true,
        ['server-speed-cross-check'] = true,
    }
    local allowedClassifications = { stable = true, transitional = true, ['telemetry-only'] = true }
    local allowedSecurityClasses = { integrity = true, gameplay = true }
    if type(body.rule) ~= 'string' or allowedRules[body.rule] ~= true
        or type(body.classification) ~= 'string' or allowedClassifications[body.classification] ~= true
        or type(body.securityClass) ~= 'string' or allowedSecurityClasses[body.securityClass] ~= true
        or type(body.left) ~= 'string' or #body.left > 96
        or type(body.right) ~= 'string' or #body.right > 96
        or type(body.resetReason) ~= 'string' or #body.resetReason > 32
    then
        return
    end
    for _, key in ipairs({
        'entityGeneration', 'connectionGeneration', 'policyRevision', 'sampleAt', 'series', 'elapsedMs',
    }) do
        local value = body[key]
        if type(value) ~= 'number' or value ~= math.floor(value) or value < 0 or value > 1000000000000 then
            return
        end
    end
    if body.series < 1 or body.series > 100 or body.elapsedMs > 1000 then return end

    local ped = GetPlayerPed(src)
    local pedExists = ped and ped ~= 0 and DoesEntityExist(ped)
    local ownerMatches = pedExists and NetworkGetEntityOwner(ped) == src or false
    local routingBucket = GetPlayerRoutingBucket(src)
    logPlayerDev(src, ('native-invariant telemetry rule=%s class=%s/%s values=%s|%s '
        .. 'entityGen=%d connectionGen=%d policy=%d sample=%d series=%d reset=%s elapsed=%dms '
        .. 'serverPed=%s owner=%s bucket=%s'):format(
        body.rule,
        body.securityClass,
        body.classification,
        body.left,
        body.right,
        body.entityGeneration,
        body.connectionGeneration,
        body.policyRevision,
        body.sampleAt,
        body.series,
        body.resetReason,
        body.elapsedMs,
        tostring(pedExists == true),
        tostring(ownerMatches == true),
        tostring(routingBucket)
    ))
end

AddEventHandler('playerDropped', function()
    local src = source
    Wails.NativeWatch.stop(src)
    Wails.NativeWatch.revisions[src] = nil
end)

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
                                    if WailsSessionSecurityPrivate.timerElapsed(
                                        now,
                                        Wails.NativeWatch.mismatchSince[serverId][nativeName]
                                    ) >= Wails.NativeWatch.MISMATCH_THRESHOLD_MS then
                                        Wails.NativeWatch.mismatchReported[serverId] = Wails.NativeWatch.mismatchReported[serverId] or {}
                                        Wails.NativeWatch.mismatchReported[serverId][nativeName] = true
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

end

AddEventHandler(Wails.internalEvent('wails:push:console:execute'), function(capability, payloadJson)
    if not guardInternalEvent(capability, 'wails:push:console:execute') then return end
    local data = decodeJsonTable(payloadJson)
    if not data
        or type(data.command) ~= 'string'
        or #data.command < 1
        or #data.command > 1024
        or data.command:find('[%z\r\n]')
        or data.command:find('%S') == nil
    then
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

WailsSessionSecurityPrivate.watermarkFilePath = 'stuff/server/.wails-watermark'
AddEventHandler(Wails.internalEvent('wails:push:license_watermark'), function(capability, payloadJson)
    if not guardInternalEvent(capability, 'wails:push:license_watermark') then return end
    local data = decodeJsonTable(payloadJson)
    if not data
        or type(data.value) ~= 'string'
        or #data.value ~= 64
        or data.value:match('^[0-9a-f]+$') == nil
    then
        logDev('watermark: bad payload')
        return
    end
    local path = WailsSessionSecurityPrivate.watermarkFilePath
    local writeOk, saved = pcall(trustedSaveResourceFile, resourceName, path, data.value, -1)
    if not writeOk or saved == false then
        logDev('watermark: write failed')
        return
    end
    local readOk, readback = pcall(trustedLoadResourceFile, resourceName, path)
    if not readOk or readback ~= data.value then
        logDev('watermark: readback mismatch')
        return
    end
    logDev('watermark: written')
end)

-- Own closure: keeps the chunk's 200-locals budget untouched. SPACING_MS caps requests at 480/min,
-- the budget of `playerScreenshot` in work-rate-limits.ts; change them together.
;(function()
    local P = WailsSessionSecurityPrivate
    local S = {
        INTERVAL_MS = 10000,
        SPACING_MS = 125,
        REPLY_TIMEOUT_MS = 8000,
        FAILURE_BACKOFF_MS = 30000,
        RETRY_NOT_READY_MS = 2000,
        ROSTER_REFRESH_MS = 1000,
        MIN_LEASE_SECONDS = 5,
        MAX_LEASE_SECONDS = 120,
        JPEG_BASE64_MIN = 16,
        JPEG_BASE64_MAX = 54616, -- ceil(SCREENSHOT_MAX_JPEG_BYTES / 3) * 4, the same limit as ingress.js and the Panel
        MAX_UPLOADS_IN_FLIGHT = 6,
        leaseUntil = nil,
        ingameUntil = nil,
        INGAME_LEASE_MS = 30000,
        latest = {},
        pending = {},
        nextDue = {},
        roster = {},
        rosterAt = nil,
        cursor = 0,
        uploadsInFlight = 0,
    }
    P.screenshots = S

    function S.leaseActive(now)
        return S.leaseUntil ~= nil and not P.timerReached(now, S.leaseUntil)
    end

    -- The in-game panel keeps the capture running for its own cards; only a Panel lease uploads.
    function S.setIngameLease(now)
        S.ingameUntil = now + S.INGAME_LEASE_MS
    end

    function S.captureActive(now)
        return S.leaseActive(now) or (S.ingameUntil ~= nil and not P.timerReached(now, S.ingameUntil))
    end

    function S.eligible(src, now)
        local due = S.nextDue[src]
        if due ~= nil and not P.timerReached(now, due) then return false end
        if S.pending[src] ~= nil then return false end
        if type(P.admittedAt[src]) ~= 'number' then return false end
        local watch = transportWatch[src]
        if not watch or not watch.ready or watch.banning then return false end
        return GetPlayerName(src) ~= nil
    end

    function S.refreshRoster(now)
        if S.rosterAt ~= nil and P.timerElapsed(now, S.rosterAt) < S.ROSTER_REFRESH_MS then return end
        S.rosterAt = now
        local roster = {}
        for _, playerId in ipairs(GetPlayers()) do
            local src = tonumber(playerId)
            if src then roster[#roster + 1] = src end
        end
        S.roster = roster
        for src, request in pairs(S.pending) do
            if P.timerElapsed(now, request.at) >= S.REPLY_TIMEOUT_MS then S.pending[src] = nil end
        end
    end

    function S.requestNext(now)
        local roster = S.roster
        local count = #roster
        for step = 1, count do
            local index = (S.cursor + step - 1) % count + 1
            local src = roster[index]
            if S.eligible(src, now) then
                S.cursor = index
                if not ingress():wailsIsConnected() then return end
                local nonceOk, nonce = pcall(function() return ingress():wailsRoutingSecret() end)
                if not nonceOk or type(nonce) ~= 'string' then return end
                local epoch = P.connectionEpochs[src]
                if epoch ~= nil and sendSecureControl(src, 'screenshot_request', { nonce = nonce }) then
                    S.pending[src] = { nonce = nonce, epoch = epoch, at = now }
                    S.nextDue[src] = now + S.INTERVAL_MS
                else
                    S.nextDue[src] = now + S.RETRY_NOT_READY_MS
                end
                return
            end
        end
    end

    CreateThread(function()
        while true do
            Wait(S.SPACING_MS)
            if S.leaseUntil ~= nil or S.ingameUntil ~= nil then
                local now = GetGameTimer()
                if S.leaseUntil ~= nil and P.timerReached(now, S.leaseUntil) then S.leaseUntil = nil end
                if S.ingameUntil ~= nil and P.timerReached(now, S.ingameUntil) then
                    S.ingameUntil = nil
                    S.latest = {}
                end
                if S.leaseUntil == nil and S.ingameUntil == nil then
                    S.pending = {}
                    S.nextDue = {}
                    S.roster = {}
                    S.rosterAt = nil
                else
                    S.refreshRoster(now)
                    S.requestNext(now)
                end
            end
        end
    end)

    AddEventHandler(Wails.internalEvent('wails:push:screenshot:lease'), function(capability, payloadJson)
        if not guardInternalEvent(capability, 'wails:push:screenshot:lease') then return end
        local data = decodeJsonTable(payloadJson)
        local seconds = data and data.seconds
        if type(seconds) ~= 'number'
            or seconds ~= math.floor(seconds)
            or seconds < S.MIN_LEASE_SECONDS
            or seconds > S.MAX_LEASE_SECONDS
        then
            logDev('screenshot lease rejected: bad payload')
            return
        end
        local now = GetGameTimer()
        if not S.leaseActive(now) then logDev(('screenshot lease started for %d s'):format(seconds)) end
        S.leaseUntil = now + seconds * 1000
    end)

    AddEventHandler('playerDropped', function()
        local src = source
        S.pending[src] = nil
        S.nextDue[src] = nil
        S.latest[src] = nil
    end)

    secureMessageHandlers.screenshot = function(src, body)
        if not allowRequest(src, 'screenshot') or type(body) ~= 'table' then return end
        local request = S.pending[src]
        if not request or body.nonce ~= request.nonce or request.epoch ~= P.connectionEpochs[src] then return end
        S.pending[src] = nil -- one answer per request, whatever it says

        local now = GetGameTimer()
        if body.ok ~= true then
            S.nextDue[src] = now + (body.reason == 'error' and S.FAILURE_BACKOFF_MS or S.INTERVAL_MS)
            return
        end
        local jpeg = body.jpeg
        if type(jpeg) ~= 'string'
            or #jpeg < S.JPEG_BASE64_MIN
            or #jpeg > S.JPEG_BASE64_MAX
            or jpeg:find('[^A-Za-z0-9+/=]') ~= nil
        then
            return
        end
        if S.ingameUntil ~= nil then S.latest[src] = { jpeg = jpeg, at = now, epoch = request.epoch } end
        if not S.leaseActive(now) or S.uploadsInFlight >= S.MAX_UPLOADS_IN_FLIGHT then return end

        local encodeOk, payload = pcall(json.encode, {
            serverId = src,
            connectionEpoch = request.epoch,
            resourceBootId = P.resourceBootId,
            jpeg = jpeg,
        })
        if not encodeOk or type(payload) ~= 'string' then return end

        S.uploadsInFlight = S.uploadsInFlight + 1
        CreateThread(function()
            local callOk, result = pcall(callIngress, function(payloadJson, requestId)
                ingress():wailsSendPlayerScreenshot(payloadJson, requestId)
            end, 10000, payload)
            S.uploadsInFlight = S.uploadsInFlight - 1
            if not callOk then
                logDev('screenshot upload failed: ' .. tostring(result))
            elseif type(result) == 'table' and result.ok ~= true and result.error ~= 'stale_player' then
                logDev('screenshot upload rejected: ' .. tostring(result.error or 'unknown error'))
            end
        end)
    end
end)()

-- Own closure: keeps the chunk's 200-locals budget untouched. In-game admin panel. Who may open it
-- comes from the Panel (owner plus members with INGAME_PANEL, matched by the discord: identifier);
-- every action is checked here again, the client and its NUI page decide nothing. Moving, freezing,
-- healing and spectating run on short Wails action grants (P.grantPlayerAction), the same path an
-- integrated resource uses, and never exempt anyone from self-protection.
;(function()
    local P = WailsSessionSecurityPrivate
    local I = {
        admins = {},
        adminsAt = nil,
        refreshing = false,
        REFRESH_MS = 120000,
        open = {},
        OPEN_TTL_MS = 30000,
        LOOP_MS = 2000,
        ROSTER_LIMIT = 400,
        ROSTER_CHUNK = 100,
        rosterSeq = 0,
        spectating = {},
        GRANT_MS = 5000,
        SPECTATE_FAR = 100.0,
        frozen = {},
        viewerStreams = {},
        MAX_VIEWER_STREAMS = 9,
        MAX_SHOTS = 12,
        queryCache = {},
        CACHE_MS = { logs = 5000, bans = 5000, globe = 10000, stats = 30000, history = 10000 },
        budget = { tokens = 60, at = 0 },
        BUDGET = 60,
        BUDGET_WINDOW_MS = 60000,
        turn = nil,
        turnAt = nil,
        turnLoading = false,
        TURN_MS = 600000,
        REDACTED = 'Details only for panel admins',
        QUERY_KINDS = { lookup = true, logs = true, bans = true, globe = true, stats = true, history = true },
        LOG_SEVERITIES = { all = true, info = true, warning = true, detection = true, critical = true },
        REDACTED_SEVERITIES = { detection = true, critical = true },
    }
    P.ingame = I

    function I.text(value, maxBytes)
        if type(value) ~= 'string' then return nil end
        value = (value:gsub('[%c]', ' '):gsub('%s+', ' '):match('^%s*(.-)%s*$')) or ''
        if value == '' then return nil end
        if #value > maxBytes then
            local cut = maxBytes
            while cut > 0 do
                local nextByte = value:byte(cut + 1)
                if not nextByte or nextByte < 0x80 or nextByte >= 0xC0 then break end
                cut = cut - 1
            end
            value = value:sub(1, cut)
        end
        return value ~= '' and value or nil
    end

    function I.discordOf(src)
        local ok, id = pcall(GetPlayerIdentifierByType, src, 'discord')
        if not ok or type(id) ~= 'string' then return nil end
        return id:match('^discord:(%d+)$')
    end

    -- Same rule as ingameAvatar in @wails/types: the NUI CSP allows images from Discord's CDN only.
    function I.avatar(value)
        if type(value) ~= 'string' or #value > 200 then return nil end
        local prefix = 'https://cdn.discordapp.com/'
        if value:sub(1, #prefix) ~= prefix then return nil end
        local path = value:sub(#prefix + 1)
        local ok = path:match('^avatars/%d+/[%w_]+%.%a+$') or path:match('^embed/avatars/%d+%.%a+$')
        local ext = path:match('%.(%a+)$')
        if not ok or not (ext == 'png' or ext == 'jpg' or ext == 'jpeg' or ext == 'webp' or ext == 'gif') then return nil end
        return value
    end

    function I.adminFor(src)
        local id = I.discordOf(src)
        return id and I.admins[id] or nil
    end

    function I.supported()
        local ok, value = pcall(function() return ingress():wailsIngameSupported() end)
        return ok and value == true
    end

    function I.send(src, payload)
        return sendSecureControl(src, 'ingame_admin', payload)
    end

    function I.spend(now)
        local budget = I.budget
        if P.timerElapsed(now, budget.at) >= I.BUDGET_WINDOW_MS then
            budget.tokens = I.BUDGET
            budget.at = now
        end
        if budget.tokens <= 0 then return false end
        budget.tokens = budget.tokens - 1
        return true
    end

    -- Yields. The global budget keeps every admin together under ingress-api's ingameQuery work
    -- budget (120/min), which closes the socket when it is exceeded.
    function I.query(payload)
        if not I.supported() then return { ok = false, error = 'ingame_unsupported' } end
        if not I.spend(GetGameTimer()) then return { ok = false, error = 'busy' } end
        local encodeOk, body = pcall(json.encode, payload)
        if not encodeOk or type(body) ~= 'string' then return { ok = false, error = 'invalid_query' } end
        local callOk, result = pcall(callIngress, function(queryJson, requestId)
            ingress():wailsIngameQuery(queryJson, requestId)
        end, 10000, body)
        if not callOk or type(result) ~= 'table' then return { ok = false, error = 'unavailable' } end
        return result
    end

    function I.position(src)
        local ped = GetPlayerPed(src)
        if not ped or ped == 0 then return nil end
        local ok, pos = pcall(GetEntityCoords, ped)
        if not ok or not pos then return nil end
        return { x = pos.x, y = pos.y, z = pos.z }
    end

    function I.serverName()
        local name = GetConvar('sv_projectName', '')
        if name == '' then name = GetConvar('sv_hostname', '') end
        return I.text((name:gsub('%^%d', '')), 96) or 'FiveM Server'
    end

    function I.refreshAdmins()
        if I.refreshing then return end
        I.refreshing = true
        CreateThread(function()
            local result = I.query({ kind = 'admins' })
            I.refreshing = false
            local list = type(result) == 'table' and result.ok == true and type(result.data) == 'table'
                and result.data.admins or nil
            if type(list) ~= 'table' then
                logDev('ingame: admin list refresh failed: '
                    .. tostring(type(result) == 'table' and result.error or 'invalid result'))
                return
            end
            local admins = {}
            for index = 1, math.min(#list, 64) do
                local entry = list[index]
                if type(entry) == 'table'
                    and type(entry.discordId) == 'string'
                    and #entry.discordId >= 15 and #entry.discordId <= 21
                    and entry.discordId:match('^%d+$') ~= nil
                then
                    admins[entry.discordId] = {
                        name = I.text(entry.name, 64) or 'Admin',
                        avatar = I.avatar(entry.avatar),
                        bans = entry.bans == true,
                        reasons = entry.reasons == true,
                    }
                end
            end
            I.admins = admins
            I.adminsAt = GetGameTimer()
            for src in pairs(I.open) do
                if not I.adminFor(src) then I.closeFor(src, 'revoked') end
            end
            for src in pairs(I.spectating) do
                if not I.adminFor(src) then I.stopSpectate(src, 'revoked') end
            end
        end)
    end

    function I.iceServers()
        local now = GetGameTimer()
        if (I.turnAt == nil or P.timerElapsed(now, I.turnAt) >= I.TURN_MS) and not I.turnLoading then
            I.turnLoading = true
            CreateThread(function()
                local result = I.query({ kind = 'turn' })
                I.turnLoading = false
                local servers = type(result) == 'table' and result.ok == true and type(result.data) == 'table'
                    and result.data.iceServers or nil
                if type(servers) == 'table' then
                    I.turn = servers
                    I.turnAt = GetGameTimer()
                end
            end)
        end
        return I.turn or {}
    end

    function I.roster()
        local list = {}
        local now = GetGameTimer()
        for _, playerId in ipairs(GetPlayers()) do
            local ok, state = pcall(readPlayerState, playerId)
            if ok and type(state) == 'table' and type(state.position) == 'table' then
                local admittedAt = P.admittedAt[state.id]
                list[#list + 1] = {
                    id = state.id,
                    n = I.text(state.name, 64) or ('#' .. tostring(state.id)),
                    l = state.license,
                    e = state.connectionEpoch,
                    s = state.status,
                    h = state.health,
                    a = state.armor,
                    p = state.ping,
                    f = state.fps,
                    sp = state.speed,
                    w = state.weapon,
                    am = state.ammo,
                    v = state.vehicle and {
                        m = state.vehicle.model,
                        sp = state.vehicle.speed,
                        h = state.vehicle.health,
                    } or nil,
                    x = state.position.x,
                    y = state.position.y,
                    z = state.position.z,
                    hd = state.heading,
                    fr = I.frozen[state.id] ~= nil or nil,
                    t = type(admittedAt) == 'number' and P.timerElapsed(now, admittedAt) or nil,
                }
                if #list >= I.ROSTER_LIMIT then break end
            end
        end
        return list
    end

    function I.pushRoster(src, roster)
        roster = roster or I.roster()
        I.rosterSeq = I.rosterSeq + 1
        local parts = math.max(1, math.ceil(#roster / I.ROSTER_CHUNK))
        for part = 1, parts do
            local chunk = {}
            for index = (part - 1) * I.ROSTER_CHUNK + 1, math.min(#roster, part * I.ROSTER_CHUNK) do
                chunk[#chunk + 1] = roster[index]
            end
            I.send(src, {
                t = 'roster',
                seq = I.rosterSeq,
                part = part,
                parts = parts,
                count = #roster,
                players = chunk,
            })
        end
    end

    function I.openFor(src)
        local admin = I.adminFor(src)
        if not admin then
            I.send(src, { t = 'state', ok = false, reason = I.supported() and 'no_access' or 'unavailable' })
            if I.supported() and I.adminsAt == nil then I.refreshAdmins() end
            return
        end
        local now = GetGameTimer()
        I.open[src] = { at = now, epoch = P.connectionEpochs[src] }
        I.send(src, {
            t = 'state',
            ok = true,
            admin = { name = admin.name, avatar = admin.avatar, bans = admin.bans, reasons = admin.reasons },
            server = {
                name = I.serverName(),
                version = tostring(WAILS_VERSION or ''),
                maxPlayers = GetConvarInt('sv_maxclients', 0),
                self = src,
                panel = I.supported(),
            },
        })
        I.pushRoster(src)
        I.iceServers()
        if P.screenshots and P.screenshots.setIngameLease then P.screenshots.setIngameLease(now) end
    end

    function I.closeFor(src, reason)
        I.open[src] = nil
        I.stopViewerStreams(src)
        if reason then I.send(src, { t = 'closed', reason = reason }) end
    end

    function I.grantSpectator(src)
        local scope = { remainingUses = 8, resource = 'Wails' }
        P.grantPlayerAction(src, 'movement', I.GRANT_MS, scope)
        P.grantPlayerAction(src, 'appearance', I.GRANT_MS, scope)
        P.grantPlayerAction(src, 'camera', I.GRANT_MS, scope)
        P.grantPlayerAction(src, 'protection', I.GRANT_MS, scope)
    end

    function I.stopSpectate(src, reason)
        if not I.spectating[src] then return end
        I.spectating[src] = nil
        if GetPlayerName(src) == nil then return end
        I.grantSpectator(src)
        I.send(src, { t = 'spectate', on = false, reason = reason })
    end

    function I.reply(src, body, ok, err)
        I.send(src, {
            t = 'action',
            id = type(body.id) == 'number' and body.id or nil,
            action = type(body.action) == 'string' and body.action:sub(1, 32) or nil,
            ok = ok == true,
            error = err,
        })
    end

    function I.target(body)
        return P.resolveBoundPlayerTarget({
            serverId = body.target,
            playerLicense = body.license,
            connectionEpoch = body.epoch,
            resourceBootId = P.resourceBootId,
        }, 'serverId')
    end

    function I.act(src, admin, body)
        local action = body.action
        if action == 'unban' then
            if not admin.bans then return I.reply(src, body, false, 'no_permission') end
            local banId = body.banId
            if type(banId) ~= 'string' or #banId < 1 or #banId > 128 or banId:match('^[A-Za-z0-9_-]+$') == nil then
                return I.reply(src, body, false, 'invalid_ban')
            end
            CreateThread(function()
                local result = callIngress(function(id, requestId)
                    ingress():wailsUnban(id, requestId)
                end, 12000, banId)
                local data = type(result) == 'table' and result.ok == true and result.data or nil
                local ok = type(data) == 'table' and data.banId == banId
                if ok then
                    P.refreshBanListSafely(true)
                    I.queryCache = {}
                    logDev(('ingame: %s unbanned %s'):format(admin.name, banId))
                end
                I.reply(src, body, ok, not ok and 'unban_failed' or nil)
            end)
            return
        end

        local target = I.target(body)
        if not target then return I.reply(src, body, false, 'stale_target') end
        if target == src and action ~= 'heal' and action ~= 'freeze' and action ~= 'unfreeze' then
            return I.reply(src, body, false, 'self')
        end
        local scope = { remainingUses = 8, resource = 'Wails' }

        if action == 'spectate' then
            local pos = I.position(target)
            if not pos then return I.reply(src, body, false, 'stale_target') end
            I.spectating[src] = { target = target, epoch = P.connectionEpochs[target] }
            I.grantSpectator(src)
            I.send(src, {
                t = 'spectate',
                on = true,
                target = target,
                name = I.text(GetPlayerName(target), 64),
                x = pos.x,
                y = pos.y,
                z = pos.z,
            })
            return I.reply(src, body, true)
        elseif action == 'goto' then
            local pos = I.position(target)
            if not pos then return I.reply(src, body, false, 'stale_target') end
            P.grantPlayerAction(src, 'movement', I.GRANT_MS, scope)
            local ped = GetPlayerPed(src)
            pcall(SetEntityCoords, ped, pos.x + 1.0, pos.y + 1.0, pos.z, false, false, false, false)
        elseif action == 'bring' then
            local pos = I.position(src)
            if not pos then return I.reply(src, body, false, 'unavailable') end
            P.grantPlayerAction(target, 'movement', I.GRANT_MS, scope)
            local ped = GetPlayerPed(target)
            local vehicleOk, vehicle = pcall(GetVehiclePedIsIn, ped, false)
            if vehicleOk and vehicle ~= 0 then pcall(ClearPedTasksImmediately, ped) end
            pcall(SetEntityCoords, ped, pos.x + 1.0, pos.y, pos.z, false, false, false, false)
        elseif action == 'freeze' or action == 'unfreeze' then
            local freeze = action == 'freeze'
            P.grantPlayerAction(target, 'movement', I.GRANT_MS, scope)
            pcall(FreezeEntityPosition, GetPlayerPed(target), freeze)
            I.frozen[target] = freeze and P.connectionEpochs[target] or nil
        elseif action == 'heal' then
            local ped = GetPlayerPed(target)
            local healthOk, health = pcall(GetEntityHealth, ped)
            P.grantPlayerAction(target, 'movement', I.GRANT_MS, scope)
            P.grantPlayerAction(target, 'protection', I.GRANT_MS, scope)
            if healthOk and type(health) == 'number' and health <= 100 then
                if not P.fireFrameworkRevive(target) then return I.reply(src, body, false, 'revive_unavailable') end
                P.reviveWitnesses[target] = { at = GetGameTimer(), connectionEpoch = P.connectionEpochs[target] }
            elseif not sendSecureControl(target, 'victim_restore', { health = 200 }) then
                return I.reply(src, body, false, 'unavailable')
            end
        elseif action == 'kick' then
            local reason = I.text(body.reason, 200)
            P.notifyGameplayBypassHolders('kick', GetPlayerName(target) or ('#' .. target), 'Admin Kick')
            logDev(('ingame: %s kicked %s'):format(admin.name, tostring(target)))
            DropPlayer(target, '[WailsAC]\nYou were kicked by a server administrator.'
                .. (reason and ('\nReason: ' .. reason) or ''))
        elseif action == 'ban' then
            if not admin.bans then return I.reply(src, body, false, 'no_permission') end
            local reason = I.text(body.reason, 220)
            if not reason then return I.reply(src, body, false, 'reason_required') end
            local text = ('In-game ban by %s: %s'):format(admin.name, reason)
            CreateThread(function()
                reportAndBanPlayer(target, 'Manuell', text, true)
                I.queryCache = {}
            end)
        else
            return I.reply(src, body, false, 'unknown_action')
        end
        I.reply(src, body, true)
    end

    function I.deliverQuery(src, body, result)
        local admin = I.adminFor(src)
        if not admin then return end
        local data = type(result) == 'table' and result.ok == true and result.data or nil
        local out = { t = 'result', id = type(body.id) == 'number' and body.id or nil, kind = body.kind }
        if type(data) ~= 'table' then
            out.ok = false
            out.error = type(result) == 'table' and type(result.error) == 'string' and result.error:sub(1, 64) or 'unavailable'
            I.send(src, out)
            return
        end
        if body.kind == 'bans' and not admin.reasons and type(data.bans) == 'table' then
            local bans = {}
            for index, ban in ipairs(data.bans) do
                local copy = {}
                for key, value in pairs(ban) do copy[key] = value end
                copy.reason = nil
                bans[index] = copy
            end
            data = { bans = bans, active = data.active }
        elseif body.kind == 'logs' and not admin.reasons and type(data.logs) == 'table' then
            local logs = {}
            for index, log in ipairs(data.logs) do
                local copy = {}
                for key, value in pairs(log) do copy[key] = value end
                if I.REDACTED_SEVERITIES[copy.severity] then copy.message = I.REDACTED end
                logs[index] = copy
            end
            data = { logs = logs }
        elseif body.kind == 'globe' and type(data.players) == 'table' and #data.players > 300 then
            local players = {}
            for index = 1, 300 do players[index] = data.players[index] end
            data = { players = players, joins24h = data.joins24h }
        end
        out.ok = true
        out.data = data
        I.send(src, out)
    end

    function I.handleQuery(src, body)
        local kind = body.kind
        if not I.QUERY_KINDS[kind] then return end
        local payload = { kind = kind }
        local cacheKey = kind
        if kind == 'lookup' then
            local query = I.text(body.query, 64)
            if not query or #query < 2 then
                return I.deliverQuery(src, body, { ok = false, error = 'query_too_short' })
            end
            payload.query = query
            cacheKey = nil
        elseif kind == 'history' or kind == 'bans' then
            local query = I.text(body.query, 64)
            if query then payload.query = query end
            cacheKey = kind .. ':' .. (query or '')
        elseif kind == 'logs' then
            local severity = I.LOG_SEVERITIES[body.severity] and body.severity or 'all'
            payload.severity = severity
            cacheKey = 'logs:' .. severity
        end
        CreateThread(function()
            local cached = cacheKey and I.queryCache[cacheKey]
            local result
            if cached and P.timerElapsed(GetGameTimer(), cached.at) < (I.CACHE_MS[kind] or 0) then
                result = { ok = true, data = cached.data }
            else
                result = I.query(payload)
                if cacheKey and type(result) == 'table' and result.ok == true then
                    I.queryCache[cacheKey] = { at = GetGameTimer(), data = result.data }
                end
            end
            I.deliverQuery(src, body, result)
        end)
    end

    function I.sendShots(src, body)
        local shots = P.screenshots and P.screenshots.latest
        if type(shots) ~= 'table' or type(body.ids) ~= 'table' then return end
        local sent = 0
        for _, entry in ipairs(body.ids) do
            if sent >= I.MAX_SHOTS then break end
            local id = type(entry) == 'table' and tonumber(entry.id) or nil
            local shot = id and shots[id] or nil
            local seen = type(entry) == 'table' and tonumber(entry.at) or nil
            if shot and shot.epoch == P.connectionEpochs[id] and (seen == nil or shot.at ~= seen) then
                I.send(src, { t = 'shot', id = id, e = shot.epoch, at = shot.at, jpeg = shot.jpeg })
                sent = sent + 1
            end
        end
    end

    function I.streamStart(src, body)
        local target = I.target(body)
        local ref = type(body.ref) == 'number' and body.ref or nil
        local function fail(reason)
            I.send(src, { t = 'stream', ev = 'failed', ref = ref, target = body.target, error = reason })
        end
        if not target then return fail('stale_target') end
        local mine = I.viewerStreams[src] or {}
        local count = 0
        for _ in pairs(mine) do count = count + 1 end
        if count >= I.MAX_VIEWER_STREAMS then return fail('stream_limit') end
        local idOk, streamId = pcall(function() return ingress():wailsCreateBanId() end)
        if not idOk or not P.validWebrtcStreamId(streamId) then return fail('unavailable') end
        local stream = P.registerWebrtcStream(target, streamId)
        if not stream then return fail('stream_unavailable') end
        stream.ingameViewer = src
        stream.ingameViewerEpoch = P.connectionEpochs[src]
        local iceServers = I.iceServers()
        if not sendSecureControl(target, 'webrtc_start_stream', { streamId = streamId, iceServers = iceServers }) then
            P.removeWebrtcStream(target, streamId)
            return fail('unavailable')
        end
        mine[streamId] = target
        I.viewerStreams[src] = mine
        I.send(src, { t = 'stream', ev = 'issued', ref = ref, streamId = streamId, target = target, iceServers = iceServers })
    end

    function I.streamOffer(src, body)
        local streamId = body.streamId
        local mine = I.viewerStreams[src]
        local target = P.validWebrtcStreamId(streamId) and mine and mine[streamId] or nil
        if not target then return end
        local stream = P.requireWebrtcStream(target, streamId)
        if not stream or stream.ingameViewer ~= src or stream.phase == 'closing' then return end
        local offer = body.offer
        if type(offer) ~= 'table' or offer.type ~= 'offer' or type(offer.sdp) ~= 'string'
            or #offer.sdp < 1 or #offer.sdp > 64 * 1024
        then
            return
        end
        if stream.phase == 'signaling' then stream.lastSeenAt = GetGameTimer() end
        sendSecureControl(target, 'webrtc_offer', { streamId = streamId, offer = { type = 'offer', sdp = offer.sdp } })
    end

    -- The viewer's own ICE candidates, trickled after the offer like the Panel viewer does.
    function I.streamIce(src, body)
        local streamId = body.streamId
        local mine = I.viewerStreams[src]
        local target = P.validWebrtcStreamId(streamId) and mine and mine[streamId] or nil
        if not target or type(body.candidates) ~= 'table' then return end
        local stream = P.requireWebrtcStream(target, streamId)
        if not stream or stream.ingameViewer ~= src or stream.phase == 'closing' then return end
        for index = 1, math.min(#body.candidates, 8) do
            local entry = body.candidates[index]
            if type(entry) == 'table' and type(entry.candidate) == 'string'
                and #entry.candidate >= 1 and #entry.candidate <= 1024
                and not entry.candidate:find('[%c]')
            then
                local candidate = { candidate = entry.candidate }
                if type(entry.sdpMid) == 'string' and #entry.sdpMid <= 32 then candidate.sdpMid = entry.sdpMid end
                if type(entry.sdpMLineIndex) == 'number' and entry.sdpMLineIndex >= 0 and entry.sdpMLineIndex <= 16
                    and entry.sdpMLineIndex == math.floor(entry.sdpMLineIndex)
                then
                    candidate.sdpMLineIndex = entry.sdpMLineIndex
                end
                if type(entry.usernameFragment) == 'string' and #entry.usernameFragment <= 64 then
                    candidate.usernameFragment = entry.usernameFragment
                end
                sendSecureControl(target, 'webrtc_ice_candidate', { streamId = streamId, candidate = candidate })
            end
        end
        if stream.phase == 'signaling' then stream.lastSeenAt = GetGameTimer() end
    end

    function I.streamStop(src, streamId)
        local mine = I.viewerStreams[src]
        local target = mine and mine[streamId]
        if not target then return end
        mine[streamId] = nil
        local state = P.webrtcClientSessions[target]
        local stream = state and state.streams[streamId] or nil
        if stream and stream.ingameViewer == src and stream.phase ~= 'closing' then
            sendSecureControl(target, 'webrtc_stop_stream', { streamId = streamId })
            stream.phase = 'closing'
            stream.lastSeenAt = GetGameTimer()
        end
    end

    function I.stopViewerStreams(src)
        local mine = I.viewerStreams[src]
        if not mine then return end
        for streamId in pairs(mine) do I.streamStop(src, streamId) end
        I.viewerStreams[src] = nil
    end

    -- Called by the WebRTC client-event handler for a stream this panel issued: the answer and the
    -- player's candidates go to the admin's game client instead of the Panel.
    P.ingameForwardStreamEvent = function(target, streamId, stream, eventType, data)
        local viewer = stream.ingameViewer
        if GetPlayerName(viewer) == nil or stream.ingameViewerEpoch ~= P.connectionEpochs[viewer] then
            if stream.phase ~= 'closing' and eventType ~= 'stream_stopped' and eventType ~= 'stream_error' then
                sendSecureControl(target, 'webrtc_stop_stream', { streamId = streamId })
                stream.phase = 'closing'
                stream.lastSeenAt = GetGameTimer()
            end
            return
        end
        local out = { t = 'stream', ev = eventType, streamId = streamId, target = target }
        if eventType == 'answer' then
            out.answer = data.answer
        elseif eventType == 'ice_candidate' then
            out.candidate = data.candidate
        elseif eventType == 'stream_stopped' or eventType == 'stream_error' then
            out.reason = type(data.reason) == 'string' and data.reason or data.error
            local mine = I.viewerStreams[viewer]
            if mine then mine[streamId] = nil end
        elseif eventType ~= 'stream_started' then
            return
        end
        I.send(viewer, out)
    end

    secureMessageHandlers.ingame_admin = function(src, body)
        if not allowRequest(src, 'ingameadmin') or type(body) ~= 'table' or type(body.op) ~= 'string' then return end
        if type(P.admittedAt[src]) ~= 'number' then return end
        local op = body.op
        if op == 'open' then return I.openFor(src) end
        if op == 'spectate_stop' then return I.stopSpectate(src) end
        local admin = I.adminFor(src)
        local entry = I.open[src]
        if not admin then
            if entry then I.closeFor(src, 'revoked') end
            return
        end
        if op == 'close' then return I.closeFor(src) end
        if not entry or entry.epoch ~= P.connectionEpochs[src] then
            I.send(src, { t = 'closed', reason = 'expired' })
            return
        end
        entry.at = GetGameTimer()
        if op == 'keepalive' then return end
        if op == 'roster' then return I.pushRoster(src) end
        if op == 'query' then return I.handleQuery(src, body) end
        if op == 'action' then return I.act(src, admin, body) end
        if op == 'shots' then return I.sendShots(src, body) end
        if op == 'stream_start' then return I.streamStart(src, body) end
        if op == 'stream_offer' then return I.streamOffer(src, body) end
        if op == 'stream_ice' then return I.streamIce(src, body) end
        if op == 'stream_stop' then
            if P.validWebrtcStreamId(body.streamId) then I.streamStop(src, body.streamId) end
            return
        end
    end

    AddEventHandler(Wails.internalEvent('wails:push:ingame:refresh'), function(capability)
        if not guardInternalEvent(capability, 'wails:push:ingame:refresh') then return end
        I.refreshAdmins()
    end)

    AddEventHandler('playerDropped', function()
        local src = source
        I.open[src] = nil
        I.stopViewerStreams(src)
        I.spectating[src] = nil
        I.frozen[src] = nil
        for admin, spectate in pairs(I.spectating) do
            if spectate.target == src then I.stopSpectate(admin, 'target_left') end
        end
    end)

    CreateThread(function()
        while true do
            Wait(I.LOOP_MS)
            local now = GetGameTimer()
            local roster = nil
            local anyOpen = false
            for src, entry in pairs(I.open) do
                if GetPlayerName(src) == nil
                    or entry.epoch ~= P.connectionEpochs[src]
                    or P.timerElapsed(now, entry.at) > I.OPEN_TTL_MS
                then
                    I.open[src] = nil
                    I.stopViewerStreams(src)
                else
                    anyOpen = true
                    roster = roster or I.roster()
                    I.pushRoster(src, roster)
                end
            end
            if anyOpen and P.screenshots and P.screenshots.setIngameLease then
                P.screenshots.setIngameLease(now)
            end
            for src, spectate in pairs(I.spectating) do
                if GetPlayerName(src) == nil then
                    I.spectating[src] = nil
                elseif GetPlayerName(spectate.target) == nil
                    or spectate.epoch ~= P.connectionEpochs[spectate.target]
                then
                    I.stopSpectate(src, 'target_left')
                else
                    I.grantSpectator(src)
                    local ok, state = pcall(readPlayerState, spectate.target)
                    if ok and type(state) == 'table' and type(state.position) == 'table' then
                        I.send(src, {
                            t = 'spectate_pos',
                            target = spectate.target,
                            x = state.position.x,
                            y = state.position.y,
                            z = state.position.z,
                            n = I.text(state.name, 64),
                            h = state.health,
                            a = state.armor,
                            p = state.ping,
                            s = state.status,
                        })
                    end
                end
            end
            for src, epoch in pairs(I.frozen) do
                if epoch ~= P.connectionEpochs[src] then I.frozen[src] = nil end
            end
            if I.supported() and not I.refreshing
                and (I.adminsAt == nil or P.timerElapsed(now, I.adminsAt) >= I.REFRESH_MS)
            then
                I.refreshAdmins()
            end
        end
    end)
end