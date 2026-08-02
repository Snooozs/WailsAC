local isServer = IsDuplicityVersion()
local lastObservation = {}

-- Every managed resource loads this file before its own scripts. Keep the public FiveM event API
-- compatible, but put the actual server callback behind Wails's authenticated per-call intent.
-- A raw executor TriggerServerEvent/TriggerLatentServerEvent therefore reaches the registered net
-- event name, but never reaches the resource callback. Local server TriggerEvent calls keep their
-- normal source=0 path and are deliberately not gated.
local currentResourceName = GetCurrentResourceName()
local originalAddEventHandler = AddEventHandler
local originalRegisterNetEvent = RegisterNetEvent
local originalRegisterServerEvent = RegisterServerEvent
local originalTriggerEvent = TriggerEvent
local originalTriggerEventInternal = TriggerEventInternal
local originalTriggerServerEvent = TriggerServerEvent
local originalTriggerServerEventInternal = TriggerServerEventInternal
local originalTriggerLatentServerEvent = TriggerLatentServerEvent
local originalTriggerLatentServerEventInternal = TriggerLatentServerEventInternal
local originalGetInvokingResource = GetInvokingResource
local originalRawget = rawget
local originalPcall = pcall
local originalError = error
local originalType = type
local originalDebugGetInfo = originalType(debug) == 'table' and debug.getinfo or nil
local originalStringSub = string.sub
local originalStringGsub = string.gsub
local originalStringFind = string.find
local originalStringLower = string.lower
local originalMathFloor = math.floor
local originalTablePack = table.pack
local originalTableUnpack = table.unpack
local originalSelect = select

local function validEventName(eventName)
    return type(eventName) == 'string'
        and #eventName >= 1
        and #eventName <= 160
        and eventName:find('[%z\r\n]') == nil
end

-- Framework callback systems multiplex many business actions over one Cfx event. Bind the
-- concrete callback name as a route discriminator; authorizing esx:triggerServerCallback alone
-- must never authorize every ESX callback. Unknown transports remain ordinary events.
local function installedRpcName(eventName, ...)
    if not validEventName(eventName) then return nil end
    local normalized = originalStringLower(eventName)
    local isRpcTransport = normalized == 'esx:triggerservercallback'
        or normalized == 'qbcore:server:triggercallback'
        or normalized == 'ox_lib:validatecallback'
    if not isRpcTransport then return nil end
    local name = originalSelect(1, ...)
    if originalType(name) ~= 'string' or #name < 1 or #name > 160
        or originalStringFind(name, '[%z\r\n]') ~= nil
    then
        return false
    end
    return name
end

if isServer then
    local networkEvents = {}
    local validatedDispatchTick = {}

    local function describePayload(...)
        local packed = originalTablePack(...)
        local seen = {}
        local bytes = 0
        local maxDepth = 0
        local valid = packed.n <= 32
        local function visit(value, depth)
            if not valid then return end
            if depth > 6 then valid = false return end
            if depth > maxDepth then maxDepth = depth end
            local valueType = type(value)
            if valueType == 'nil' or valueType == 'boolean' then
                bytes = bytes + 1
            elseif valueType == 'number' then
                if value ~= value or value == math.huge or value == -math.huge then valid = false return end
                bytes = bytes + 8
            elseif valueType == 'string' then
                bytes = bytes + #value
            elseif valueType == 'vector2' or valueType == 'vector3' or valueType == 'vector4' then
                bytes = bytes + 32
            elseif valueType == 'table' then
                if seen[value] then valid = false return end
                seen[value] = true
                local count = 0
                for key, child in pairs(value) do
                    count = count + 1
                    if count > 256 then valid = false break end
                    visit(key, depth + 1)
                    visit(child, depth + 1)
                    if bytes > 65536 then valid = false break end
                end
                seen[value] = nil
            else
                valid = false
            end
            if bytes > 65536 then valid = false end
        end
        for index = 1, packed.n do visit(packed[index], 1) end
        return { count = packed.n, bytes = bytes, depth = maxDepth, valid = valid }
    end

    local function guardedHandler(eventName, callback)
        if type(callback) ~= 'function' then return callback end
        return function(...)
            local sender = tonumber(source)
            if sender and sender > 0 and networkEvents[eventName] == true then
                local now = GetGameTimer()
                local cacheKey = tostring(sender) .. '\0' .. eventName
                if validatedDispatchTick[cacheKey] ~= now then
                    local allowed = false
                    local payload = describePayload(...)
                    payload.rpcName = installedRpcName(eventName, ...)
                    pcall(function()
                        allowed = exports.Wails:ConsumeInstalledServerEvent(
                            eventName,
                            sender,
                            'lua',
                            payload
                        ) == true
                    end)
                    if not allowed then return end
                    -- Multiple handlers for the same event in one resource run in the same Cfx
                    -- scheduler tick. Validate the network dispatch once, then let those sibling
                    -- callbacks observe the same legitimate call without granting another tick.
                    validatedDispatchTick[cacheKey] = now
                end
            end
            return callback(...)
        end
    end

    if type(originalAddEventHandler) == 'function' then
        AddEventHandler = function(eventName, callback)
            if not validEventName(eventName) then
                return originalAddEventHandler(eventName, callback)
            end
            return originalAddEventHandler(eventName, guardedHandler(eventName, callback))
        end
    end

    local function registerProtectedNetEvent(registerFunction, eventName, callback)
        if not validEventName(eventName) then return registerFunction(eventName, callback) end
        networkEvents[eventName] = true
        local registration = registerFunction(eventName)
        if type(callback) == 'function' then
            return originalAddEventHandler(eventName, guardedHandler(eventName, callback))
        end
        return registration
    end

    if type(originalRegisterNetEvent) == 'function' then
        RegisterNetEvent = function(eventName, callback)
            return registerProtectedNetEvent(originalRegisterNetEvent, eventName, callback)
        end
    end
    if type(originalRegisterServerEvent) == 'function' then
        RegisterServerEvent = function(eventName, callback)
            return registerProtectedNetEvent(originalRegisterServerEvent, eventName, callback)
        end
    end
else
    local clientNetworkEvents = {}
    local localEventDispatchActive = {}
    local internalLocalBridgeActive = {}
    local internalServerBridgeActive = {}
    local internalLatentServerBridgeActive = {}

    local function managedCallerInfo()
        if originalType(originalDebugGetInfo) ~= 'function' then return false end
        local expectedPrefix = '@' .. currentResourceName .. '/'
        for level = 3, 12 do
            local info = originalDebugGetInfo(level, 'Sl')
            if not info then break end
            local sourceName = info.source
            if originalType(sourceName) == 'string'
                and originalStringSub(sourceName, 1, #expectedPrefix) == expectedPrefix
            then
                local relativeSource = originalStringGsub(
                    originalStringSub(sourceName, #expectedPrefix + 1),
                    '\\',
                    '/'
                )
                local line = tonumber(info.currentline)
                if #relativeSource >= 1 and #relativeSource <= 512
                    and not originalStringFind(relativeSource, '[%z\r\n]')
                    and not originalStringFind(relativeSource, '../', 1, true)
                    and line and line == originalMathFloor(line) and line >= 1 and line <= 10000000
                then
                    return { file = relativeSource, line = line }
                end
            end
        end
        return false
    end

    local function authoritativeServerCallback()
        if type(originalRawget) ~= 'function' or originalRawget(_G, 'source') ~= 65535
            or type(originalGetInvokingResource) ~= 'function'
        then
            return false
        end
        local ok, invokingResource = pcall(originalGetInvokingResource)
        return ok and (invokingResource == nil or invokingResource == false)
    end

    local function guardedClientHandler(eventName, callback)
        if type(callback) ~= 'function' then return callback end
        return function(...)
            if clientNetworkEvents[eventName] == true
                and not authoritativeServerCallback()
                and localEventDispatchActive[eventName] ~= true
            then
                return
            end
            return callback(...)
        end
    end

    if type(originalAddEventHandler) == 'function' then
        AddEventHandler = function(eventName, callback)
            if not validEventName(eventName) then
                return originalAddEventHandler(eventName, callback)
            end
            return originalAddEventHandler(eventName, guardedClientHandler(eventName, callback))
        end
    end
    if type(originalRegisterNetEvent) == 'function' then
        RegisterNetEvent = function(eventName, callback)
            if not validEventName(eventName) then return originalRegisterNetEvent(eventName, callback) end
            clientNetworkEvents[eventName] = true
            local registration = originalRegisterNetEvent(eventName)
            if type(callback) == 'function' then
                return originalAddEventHandler(eventName, guardedClientHandler(eventName, callback))
            end
            return registration
        end
    end

    if type(originalTriggerEventInternal) == 'function' then
        TriggerEventInternal = function(eventName, ...)
            if internalLocalBridgeActive[eventName] ~= true then return nil end
            return originalTriggerEventInternal(eventName, ...)
        end
    end
    if type(originalTriggerServerEventInternal) == 'function' then
        TriggerServerEventInternal = function(eventName, ...)
            if internalServerBridgeActive[eventName] ~= true then return nil end
            return originalTriggerServerEventInternal(eventName, ...)
        end
    end
    if type(originalTriggerLatentServerEventInternal) == 'function' then
        TriggerLatentServerEventInternal = function(eventName, ...)
            if internalLatentServerBridgeActive[eventName] ~= true then return nil end
            return originalTriggerLatentServerEventInternal(eventName, ...)
        end
    end

    if type(originalTriggerEvent) == 'function' then
        TriggerEvent = function(eventName, ...)
            if not validEventName(eventName) or not managedCallerInfo() then return nil end
            local previousBridge = internalLocalBridgeActive[eventName]
            local previousDispatch = localEventDispatchActive[eventName]
            internalLocalBridgeActive[eventName] = true
            if clientNetworkEvents[eventName] == true then localEventDispatchActive[eventName] = true end
            local results = originalTablePack(originalPcall(originalTriggerEvent, eventName, ...))
            internalLocalBridgeActive[eventName] = previousBridge
            localEventDispatchActive[eventName] = previousDispatch
            if results[1] ~= true then originalError(results[2], 0) end
            return originalTableUnpack(results, 2, results.n)
        end
    end

    local installedEventAuthorizer = nil

    local function acquireInstalledEventAuthorizer()
        if type(installedEventAuthorizer) == 'function' then return installedEventAuthorizer end
        local ok, authorizer = pcall(function()
            return exports.Wails:RegisterInstalledEventBridge('lua')
        end)
        if ok and type(authorizer) == 'function' then installedEventAuthorizer = authorizer end
        return installedEventAuthorizer
    end

    local function authorizeInstalledServerEvent(eventName, ...)
        if not validEventName(eventName) then return false end
        local rpcName = installedRpcName(eventName, ...)
        if rpcName == false then return false end
        local caller = managedCallerInfo()
        if type(caller) ~= 'table' then return false end
        local authorizer = acquireInstalledEventAuthorizer()
        if type(authorizer) ~= 'function' then return false end
        local ok, allowed = pcall(authorizer, eventName, caller.file, caller.line, rpcName or '')
        return ok and allowed == true
    end

    if type(originalTriggerServerEvent) == 'function' then
        TriggerServerEvent = function(eventName, ...)
            if not authorizeInstalledServerEvent(eventName, ...) then return nil end
            local previous = internalServerBridgeActive[eventName]
            internalServerBridgeActive[eventName] = true
            local results = originalTablePack(originalPcall(originalTriggerServerEvent, eventName, ...))
            internalServerBridgeActive[eventName] = previous
            if results[1] ~= true then originalError(results[2], 0) end
            return originalTableUnpack(results, 2, results.n)
        end
    end
    if type(originalTriggerLatentServerEvent) == 'function' then
        TriggerLatentServerEvent = function(eventName, bps, ...)
            if not authorizeInstalledServerEvent(eventName, ...) then return nil end
            local previous = internalLatentServerBridgeActive[eventName]
            internalLatentServerBridgeActive[eventName] = true
            local results = originalTablePack(originalPcall(originalTriggerLatentServerEvent, eventName, bps, ...))
            internalLatentServerBridgeActive[eventName] = previous
            if results[1] ~= true then originalError(results[2], 0) end
            return originalTableUnpack(results, 2, results.n)
        end
    end
end

local function observe(action, nativeName, target, detail)
    local now = GetGameTimer()
    if action ~= 'entity' then
        local previous = lastObservation[action] or 0
        if now >= previous and now - previous < 250 then return end
        lastObservation[action] = now
    end
    if isServer then
        if action == 'entity' then
            pcall(function()
                exports.Wails:ObserveInstalledAction(nativeName, detail)
            end)
            return
        end
        target = tonumber(target)
        if not target or target <= 0 or GetPlayerName(target) == nil then return end
        pcall(function()
            exports.Wails:ObserveInstalledAction(nativeName, target)
        end)
        return
    end
    pcall(function()
        exports.Wails:ObserveInstalledAction(nativeName, detail ~= nil and detail or target)
    end)
end

local function clientPed(entity)
    return not isServer and entity == PlayerPedId() and entity or nil
end

local function clientPlayer(player)
    return not isServer and player == PlayerId() and player or nil
end

local function serverPlayerForPed(ped)
    if not isServer or not ped or ped == 0 or type(IsPedAPlayer) ~= 'function'
        or not IsPedAPlayer(ped) or type(NetworkGetEntityOwner) ~= 'function'
    then
        return nil
    end
    return NetworkGetEntityOwner(ped)
end

local function playerPedTarget(ped)
    if isServer then return serverPlayerForPed(ped) end
    return clientPed(ped)
end

local function playerTarget(player)
    if isServer then
        local target = tonumber(player)
        return target and target > 0 and GetPlayerName(target) ~= nil and target or nil
    end
    return clientPlayer(player)
end

local function vehicleTarget(vehicle)
    if not vehicle or vehicle == 0 then return nil end
    if isServer then
        if type(NetworkGetEntityOwner) == 'function' then
            local owner = tonumber(NetworkGetEntityOwner(vehicle))
            if owner and owner > 0 then return owner end
        end
        if type(GetPedInVehicleSeat) ~= 'function' then return nil end
        return serverPlayerForPed(GetPedInVehicleSeat(vehicle, -1))
    end
    local ped = PlayerPedId()
    return type(GetVehiclePedIsIn) == 'function' and vehicle == GetVehiclePedIsIn(ped, false)
        and vehicle or nil
end

local function installHook(nativeName, action, predicate)
    local original = _G[nativeName]
    if type(original) ~= 'function' then return end
    _G[nativeName] = function(...)
        local target = true
        if predicate then
            local ok, result = pcall(predicate, ...)
            target = ok and result or nil
        end
        if target then observe(action, nativeName, target) end
        return original(...)
    end
end

local function installEntityIntentHook(nativeName, modelResolver)
    local original = _G[nativeName]
    if type(original) ~= 'function' then return end
    _G[nativeName] = function(...)
        local ok, model = pcall(modelResolver, ...)
        if ok and model ~= nil then observe('entity', nativeName, true, model) end
        return original(...)
    end
end

local function entityModel(entity)
    if type(GetEntityModel) ~= 'function' or not entity or entity == 0 then return nil end
    return GetEntityModel(entity)
end

for _, nativeName in ipairs({
    'SetEntityCoords', 'SetEntityCoordsNoOffset', 'SetPedCoordsKeepVehicle',
    'SetPedIntoVehicle', 'TaskWarpPedIntoVehicle',
}) do
    installHook(nativeName, 'movement', playerPedTarget)
end
installHook('StartPlayerTeleport', 'movement', playerTarget)

installHook('SetPlayerModel', 'appearance', playerTarget)
installHook('SetVehicleNumberPlateText', 'appearance', vehicleTarget)
if not isServer then installHook('SetDefaultVehicleNumberPlateTextPattern', 'appearance') end
installHook('SetEntityVisible', 'appearance', playerPedTarget)

for _, nativeName in ipairs({
    'SetEntityHealth', 'ResurrectPed', 'ReviveInjuredPed', 'SetEntityProofs',
    'SetEntityCanBeDamaged', 'SetEntityInvincible',
}) do
    installHook(nativeName, 'protection', playerPedTarget)
end
if not isServer then installHook('NetworkResurrectLocalPlayer', 'protection') end
installHook('SetPlayerInvincible', 'protection', playerTarget)

for _, nativeName in ipairs({ 'RestorePlayerStamina', 'ResetPlayerStamina' }) do
    installHook(nativeName, 'stamina', playerTarget)
end

for _, nativeName in ipairs({
    'SetVehicleFixed', 'SetVehicleDeformationFixed', 'SetVehicleEngineHealth',
    'SetVehicleBodyHealth', 'SetVehiclePetrolTankHealth', 'ModifyVehicleTopSpeed',
    'SetVehicleEnginePowerMultiplier', 'SetVehicleCheatPowerIncrease',
    'SetVehicleEngineTorqueMultiplier', 'SetVehicleGravityAmount', 'SetVehicleHandlingFloat',
}) do
    installHook(nativeName, 'vehicle', vehicleTarget)
end

for _, nativeName in ipairs({
    'AddAmmoToPed', 'AddAmmoToPedByType', 'AddPedAmmo', 'RefillAmmoInstantly',
    'PedSkipNextReloading', 'SetAmmoInClip',
    'SetPedAmmo', 'SetPedAmmoByType', 'GiveWeaponToPed', 'RemoveAllPedWeapons',
    'RemoveWeaponFromPed',
}) do
    installHook(nativeName, 'weapon', playerPedTarget)
end

installEntityIntentHook('CreateObject', function(model) return model end)
installEntityIntentHook('CreateObjectNoOffset', function(model) return model end)
installEntityIntentHook('CreateVehicle', function(model) return model end)
installEntityIntentHook('CreatePed', function(_, model) return model end)
installEntityIntentHook('CreatePedInsideVehicle', function(_, _, model) return model end)
installEntityIntentHook('ClonePed', entityModel)
installEntityIntentHook('ClonePedEx', entityModel)

if not isServer then
    for _, nativeName in ipairs({
        'SetWeaponDamageModifier', 'SetWeaponDamageModifierThisFrame',
        'N_0x4757f00bc6323cfe', 'CreateWeaponObject',
    }) do
        installHook(nativeName, 'weapon')
    end

    installHook('NetworkRegisterEntityAsNetworked', 'entity')
    for _, nativeName in ipairs({
        'StartNetworkedParticleFxLoopedOnEntity', 'StartNetworkedParticleFxLoopedOnEntityBone',
        'StartNetworkedParticleFxNonLoopedAtCoord', 'StartNetworkedParticleFxNonLoopedOnEntity',
        'StartNetworkedParticleFxNonLoopedOnEntityBone', 'StartNetworkedParticleFxNonLoopedOnPedBone',
    }) do
        installEntityIntentHook(nativeName, function(effectName) return effectName end)
    end

    for _, nativeName in ipairs({
        'CreateCam', 'CreateCamera', 'CreateCamWithParams', 'CreateCameraWithParams',
        'DestroyCam', 'DestroyAllCams', 'RenderScriptCams',
    }) do
        installHook(nativeName, 'camera')
    end
    local function enablingSpectator(toggle)
        return toggle == true or toggle == 1
    end
    installHook('NetworkSetInSpectatorMode', 'camera', enablingSpectator)
    installHook('NetworkSetInSpectatorModeExtended', 'camera', enablingSpectator)

    for _, nativeName in ipairs({
        'DisplayOnscreenKeyboard', 'DisplayOnscreenKeyboardWithLongerInitialString',
        'UpdateOnscreenKeyboard', 'SetMouseCursorActiveThisFrame', 'ShowCursorThisFrame',
        'DisableAllControlActions', 'DisableControlAction', 'RequestStreamedTextureDict',
        'DrawSprite', 'CreateRuntimeTxd', 'RequestScaleformMovie', 'RequestScaleformMovie_2',
    }) do
        installHook(nativeName, 'ui')
    end

    for _, nativeName in ipairs({
        'MumbleSetTalkerProximity', 'NetworkSetTalkerProximity', 'MumbleSetAudioOutputDistance',
    }) do
        installHook(nativeName, 'voice')
    end
end
