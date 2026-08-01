local isServer = IsDuplicityVersion()
local lastObservation = {}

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
        exports.Wails:ObserveInstalledAction(nativeName, detail)
    end)
end

local function clientPed(entity)
    return not isServer and entity == PlayerPedId()
end

local function clientPlayer(player)
    return not isServer and player == PlayerId()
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
