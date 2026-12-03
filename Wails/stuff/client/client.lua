-- BEGIN LPH DEV SHIM (unobfuscated runs only; the build strips these lines from the Luraph upload)
-- globals, not locals (200 local limit). NONE and FAST need a value or the deny gate recurses
if not LPH_OBFUSCATED then
    LPH_ATTRIBUTES = function() end
    VM = function() end
    PRESET = function() end
    ERROR_HANDLING = function() end
    NONE = false
    FAST = false
end
-- END LPH DEV SHIM
LPH_ATTRIBUTES(ERROR_HANDLING(false))
-- grab _ENV before anything else runs
local trustedChunkEnvironment = _ENV



-- 200 local limit: new top level stuff goes in a table or a do block, not a new local
-- native invoker. has to run first, before anything can reassign a global
do
    local bootstrapGlobal = _G
    local bootstrapType = type
    local bootstrapPcall = pcall
    local bootstrapXpcall = xpcall
    local bootstrapRawget = rawget
    local bootstrapRawset = rawset
    local bootstrapSetMetatable = setmetatable
    local bootstrapGetMetatable = getmetatable
    local bootstrapPairs = pairs
    local bootstrapNextPrimitive = next
    local bootstrapIpairs = ipairs
    local bootstrapTostring = tostring
    local bootstrapTonumber = tonumber
    local bootstrapError = error
    local bootstrapLoad = load
    local bootstrapTriggerServerEvent = TriggerServerEvent
    local bootstrapStringDump = string and string.dump
    local bootstrapDebugGetInfo = debug and debug.getinfo
    local bootstrapDebugGetHook = debug and debug.gethook
    local bootstrapDebugSetHook = debug and debug.sethook

    local function signalBootstrapCompromise(name)
        if bootstrapTriggerServerEvent ~= nil then
            bootstrapTriggerServerEvent('wails:bootstrapCompromised', name)
            return
        end
        error('[Wails] bootstrap compromised: reporting bridge missing')
    end

    if bootstrapType == nil
        or bootstrapPcall == nil
        or bootstrapXpcall == nil
        or bootstrapRawget == nil
        or bootstrapRawset == nil
        or bootstrapSetMetatable == nil
        or bootstrapGetMetatable == nil
        or bootstrapPairs == nil
        or bootstrapNextPrimitive == nil
        or bootstrapIpairs == nil
        or bootstrapTostring == nil
        or bootstrapTonumber == nil
        or bootstrapError == nil
        or bootstrapLoad == nil
    then
        signalBootstrapCompromise('primitive-bootstrap')
        return
    end

    local primitiveProbeOk, primitiveProbePassed = bootstrapPcall(function()
        if bootstrapType(nil) ~= 'nil'
            or bootstrapType({}) ~= 'table'
            or bootstrapType(function() end) ~= 'function'
            or bootstrapType('wails') ~= 'string'
        then
            return false
        end

        local probeKey, probeValue = {}, {}
        local probeTable = {}
        bootstrapRawset(probeTable, probeKey, probeValue)
        if bootstrapRawget(probeTable, probeKey) ~= probeValue
            or bootstrapNextPrimitive(probeTable) ~= probeKey
        then
            return false
        end

        local probeMetatable = {}
        if bootstrapSetMetatable(probeTable, probeMetatable) ~= probeTable
            or bootstrapGetMetatable(probeTable) ~= probeMetatable
        then
            return false
        end

        local sawPairs = false
        for key, value in bootstrapPairs(probeTable) do
            if key == probeKey and value == probeValue then sawPairs = true end
        end
        local sawIpairs = false
        for index, value in bootstrapIpairs({ probeValue }) do
            if index == 1 and value == probeValue then sawIpairs = true end
        end
        if not sawPairs or not sawIpairs or bootstrapType(bootstrapTostring(probeValue)) ~= 'string' then
            return false
        end

        local xpcallBodyRan = false
        local xpcallOk, xpcallValue = bootstrapXpcall(function()
            xpcallBodyRan = true
            return probeValue
        end, function() return false end)
        if xpcallOk ~= true or xpcallValue ~= probeValue or not xpcallBodyRan then return false end

        local xpcallErrorOk, xpcallError = bootstrapXpcall(
            function() bootstrapError('wails-probe', 0) end,
            function(err) return err end
        )
        if xpcallErrorOk ~= false
            or bootstrapType(xpcallError) ~= 'string'
            or not string.find(xpcallError, 'wails-probe', 1, true)
        then
            return false
        end

        if bootstrapTonumber('17') ~= 17 then return false end
        local loaded = bootstrapLoad('return 17', 'wails-bootstrap-probe', 't', {})
        if bootstrapType(loaded) ~= 'function' then return false end
        local loadedOk, loadedValue = bootstrapPcall(loaded)
        return loadedOk == true and loadedValue == 17
    end)
    if primitiveProbeOk ~= true or primitiveProbePassed ~= true then
        signalBootstrapCompromise('primitive-semantics')
        return
    end

    local requiredPrimitives = {
        'setmetatable', 'pairs', 'next', 'rawget', 'rawset', 'type', 'tostring', 'ipairs',
        'pcall', 'xpcall', 'tonumber', 'error', 'load', 'getmetatable',
        'TriggerServerEvent', 'RegisterNetEvent', 'AddEventHandler', 'RemoveEventHandler',
        'RegisterNUICallback', 'SendNUIMessage', 'CreateThread', 'Wait',
    }
    for i = 1, #requiredPrimitives do
        local name = requiredPrimitives[i]
        if bootstrapType(bootstrapRawget(bootstrapGlobal, name)) ~= 'function' then
            signalBootstrapCompromise(name)
            return
        end
    end
    local requiredTables = {
        'string', 'table', 'math', 'debug', 'json', 'coroutine', 'Citizen',
    }
    for i = 1, #requiredTables do
        local name = requiredTables[i]
        if bootstrapType(bootstrapRawget(bootstrapGlobal, name)) ~= 'table' then
            signalBootstrapCompromise(name)
            return
        end
    end

    local libraryProbeOk, libraryProbeFailure = bootstrapPcall(function()
        if string.sub('Wails', 1, 1) ~= 'W' then return 'string.sub' end
        if string.byte('A') ~= 65 then return 'string.byte' end
        if string.char(65) ~= 'A' then return 'string.char' end
        if string.format('%s', 'Wails') ~= 'Wails' then return 'string.format' end
        if string.find('Wails', 'ai', 1, true) ~= 2 then return 'string.find' end
        if string.lower('WAILS') ~= 'wails' then return 'string.lower' end
        if string.match('Wails', '^W') ~= 'W' then return 'string.match' end
        if string.gsub('Wails', 'W', 'V') ~= 'Vails' then return 'string.gsub' end
        if table.concat({ 'W', 'ails' }) ~= 'Wails' then return 'table.concat' end
        if math.floor(1.5) ~= 1 then return 'math.floor' end
        if math.min(4, 2) ~= 2 then return 'math.min' end
        if math.abs(-3) ~= 3 then return 'math.abs' end
        if bootstrapType(coroutine.running) ~= 'function' then return 'coroutine.running' end
        if bootstrapType(coroutine.status) ~= 'function' then return 'coroutine.status' end
        local runningThread = coroutine.running()
        if runningThread == nil or coroutine.status(runningThread) ~= 'running' then
            return 'coroutine.semantics'
        end
        if bootstrapType(json.decode('{"wails":true}')) ~= 'table' then return 'json.decode' end
        if bootstrapType(Citizen.InvokeNative) ~= 'function' then return 'Citizen.InvokeNative' end
        if bootstrapType(Citizen.InvokeNative2) ~= 'function' then return 'Citizen.InvokeNative2' end
        if bootstrapType(Citizen.GetNative) ~= 'function' then return 'Citizen.GetNative' end
        if bootstrapType(Citizen.LoadNative) ~= 'function' then return 'Citizen.LoadNative' end
        if bootstrapType(Citizen.CreateThread) ~= 'function' then return 'Citizen.CreateThread' end
        if bootstrapType(Citizen.Wait) ~= 'function' then return 'Citizen.Wait' end
        if bootstrapRawget(bootstrapGlobal, 'CreateThread') ~= Citizen.CreateThread then return 'CreateThread.alias' end
        if bootstrapRawget(bootstrapGlobal, 'Wait') ~= Citizen.Wait then return 'Wait.alias' end
        if bootstrapType(Citizen.SetEventRoutine) ~= 'function' then return 'Citizen.SetEventRoutine' end
        if bootstrapType(Citizen.SetBoundaryRoutine) ~= 'function' then return 'Citizen.SetBoundaryRoutine' end

        local listProbe = { 'W' }
        table.insert(listProbe, 'ails')
        if table.remove(listProbe, 1) ~= 'W' or listProbe[1] ~= 'ails' then return 'table.insert-remove' end
        local packed = table.pack('W', 'ails')
        if packed.n ~= 2 or table.unpack(packed, 1, packed.n) ~= 'W' then return 'table.pack-unpack' end
        local sortable = { 2, 1 }
        table.sort(sortable)
        if sortable[1] ~= 1 or sortable[2] ~= 2 then return 'table.sort' end

        -- VM(NONE): inspects its own closure, virtualizing it gives false tamper bans
        local debugProbeOk, debugProbeFault = (function() LPH_ATTRIBUTES(VM(NONE))
            local captured = {}
            local debugProbe = function() return captured end
            local capturedFound = false
            for probeIndex = 1, 8 do
                local upvalueName, upvalueValue = debug.getupvalue(debugProbe, probeIndex)
                if upvalueName == nil then break end
                if bootstrapType(upvalueName) ~= 'string' then return false, 'debug.getupvalue' end
                if upvalueValue == captured then capturedFound = true end
            end
            if not capturedFound then return false, 'debug.getupvalue' end
            local debugInfo = debug.getinfo(debugProbe, 'S')
            if bootstrapType(debugInfo) ~= 'table' then
                return false, 'debug.getinfo:not-table:' .. bootstrapType(debugInfo)
            end
            if bootstrapType(debugInfo.short_src) ~= 'string' or debugInfo.what ~= 'Lua' then
                return false, 'debug.getinfo:what=' .. bootstrapTostring(debugInfo.what)
            end
            return true
        end)()
        if not debugProbeOk then
            return debugProbeFault
        end

        local dumpOk, dumped = bootstrapPcall(string.dump, function() LPH_ATTRIBUTES(VM(NONE)) return true end, true)
        if dumpOk == true then
            if bootstrapType(dumped) == 'string' and string.byte(dumped, 1) == 27 then return nil end
            return 'string.dump-header'
        end
        local dumpInfoOk, dumpInfo = bootstrapPcall(debug.getinfo, string.dump, 'S')
        if dumpInfoOk == true and bootstrapType(dumpInfo) == 'table' and dumpInfo.what == 'C'
            and (dumpInfo.source == '=[C]' or dumpInfo.source == '[C]') and dumpInfo.short_src == '[C]'
        then
            return nil
        end
        return 'string.dump-identity:' .. bootstrapType(string.dump)
    end)
    if libraryProbeOk ~= true then
        signalBootstrapCompromise('library-semantics:pcall-error:' .. tostring(libraryProbeFailure))
        return
    end
    if libraryProbeFailure ~= nil then
        signalBootstrapCompromise('library-semantics:' .. tostring(libraryProbeFailure))
        return
    end

    local function isTrustedRuntimePrimitive(fn)
        if bootstrapType(fn) ~= 'function' then return false end

        local dumpOk = bootstrapPcall(bootstrapStringDump, fn, true)
        if dumpOk == true then return false end

        local infoOk, info = bootstrapPcall(bootstrapDebugGetInfo, fn, 'S')
        if infoOk ~= true or bootstrapType(info) ~= 'table' then return false end
        return info.what == 'C' and (info.source == '=[C]' or info.source == '[C]') and
            info.short_src == '[C]'
    end

    local provenancePrimitives = {
        { 'type', bootstrapType },
        { 'pcall', bootstrapPcall },
        { 'xpcall', bootstrapXpcall },
        { 'tonumber', bootstrapTonumber },
        { 'error', bootstrapError },
        { 'load', bootstrapLoad },
        { 'rawget', bootstrapRawget },
        { 'rawset', bootstrapRawset },
        { 'setmetatable', bootstrapSetMetatable },
        { 'getmetatable', bootstrapGetMetatable },
        { 'pairs', bootstrapPairs },
        { 'next', bootstrapNextPrimitive },
        { 'ipairs', bootstrapIpairs },
        { 'tostring', bootstrapTostring },
        { 'string.byte', string.byte },
        { 'string.char', string.char },
        { 'string.sub', string.sub },
        { 'string.format', string.format },
        { 'string.find', string.find },
        { 'string.lower', string.lower },
        { 'string.match', string.match },
        { 'string.gsub', string.gsub },
        { 'string.dump', bootstrapStringDump },
        { 'table.concat', table.concat },
        { 'table.insert', table.insert },
        { 'table.remove', table.remove },
        { 'table.pack', table.pack },
        { 'table.unpack', table.unpack },
        { 'table.sort', table.sort },
        { 'math.random', math.random },
        { 'math.floor', math.floor },
        { 'math.min', math.min },
        { 'math.max', math.max },
        { 'math.abs', math.abs },
        { 'math.sin', math.sin },
        { 'math.cos', math.cos },
        { 'math.sqrt', math.sqrt },
        { 'coroutine.running', coroutine.running },
        { 'coroutine.status', coroutine.status },
        { 'json.encode', json.encode },
        { 'json.decode', json.decode },
        { 'Citizen.CreateThread', Citizen.CreateThread },
        { 'Citizen.CreateThreadNow', Citizen.CreateThreadNow },
        { 'Citizen.Wait', Citizen.Wait },
        { 'debug.getinfo', bootstrapDebugGetInfo },
        { 'debug.getupvalue', debug.getupvalue },
    }
    for i = 1, #provenancePrimitives do
        local primitive = provenancePrimitives[i]
        if not isTrustedRuntimePrimitive(primitive[2]) then
            signalBootstrapCompromise('primitive-provenance:' .. primitive[1])
            return
        end
    end

    local bootstrapGetHookType = bootstrapType(bootstrapDebugGetHook)
    local bootstrapSetHookType = bootstrapType(bootstrapDebugSetHook)
    if bootstrapGetHookType == 'nil' and bootstrapSetHookType == 'nil' then
    elseif bootstrapGetHookType ~= 'function' or bootstrapSetHookType ~= 'function' then
        signalBootstrapCompromise('bootstrap-debug-hook-api')
        return
    else
        local hookProbeOk, preexistingHook = bootstrapPcall(bootstrapDebugGetHook)
        if hookProbeOk ~= true then
            signalBootstrapCompromise('bootstrap-debug-hook-probe')
            return
        end
        if preexistingHook ~= nil then
            local hookClearOk = bootstrapPcall(bootstrapDebugSetHook)
            local hookVerifyOk, remainingHook = bootstrapPcall(bootstrapDebugGetHook)
            signalBootstrapCompromise(
                hookClearOk == true and hookVerifyOk == true and remainingHook == nil
                    and 'preexisting-debug-hook'
                    or 'preexisting-debug-hook-clear-failed'
            )
            return
        end
    end

    local nativeLoaderReady = false
    local nativeLoaderDetail = '?'
    local globalMetatableOk, globalMetatable = bootstrapPcall(debug.getmetatable, bootstrapGlobal)
    local lazyNativeIndex = globalMetatableOk
        and bootstrapType(globalMetatable) == 'table'
        and bootstrapRawget(globalMetatable, '__index')
        or nil
    if bootstrapType(lazyNativeIndex) == 'function' then
        local sourceOk, sourceInfo = bootstrapPcall(bootstrapDebugGetInfo, lazyNativeIndex, 'S')
        local source = sourceOk and bootstrapType(sourceInfo) == 'table' and sourceInfo.source or nil
        if bootstrapType(source) == 'string' then
            source = string.gsub(source, '^@', '')
            source = string.gsub(source, '\\', '/')
        end

        local expectedLoaderUpvalues = {
            rg = true,
            rs = true,
            type = true,
            load = true,
            _ln = true,
            nilCache = true,
            nativeEnv = true,
        }
        local loaderUpvalues = {}
        local loaderUpvaluesUnique = true
        local loaderUpvaluesExact = true
        local loaderUpvalueCount = 0
        for i = 1, 32 do
            local name, value = debug.getupvalue(lazyNativeIndex, i)
            if not name then break end
            if loaderUpvalues[name] ~= nil then loaderUpvaluesUnique = false end
            if expectedLoaderUpvalues[name] ~= true then loaderUpvaluesExact = false end
            loaderUpvalueCount = loaderUpvalueCount + 1
            loaderUpvalues[name] = value
        end
        nativeLoaderDetail = (source == 'citizen:/scripting/lua/natives_loader.lua' and 'S' or 's')
            .. (loaderUpvaluesUnique and 'U' or 'u')
            .. (loaderUpvaluesExact and 'E' or 'e')
            .. (loaderUpvalueCount == 7 and 'C' or 'c')
            .. (loaderUpvalues.rg == bootstrapRawget and loaderUpvalues.rs == bootstrapRawset
                and loaderUpvalues.type == bootstrapType and loaderUpvalues.load == bootstrapLoad
                and 'I' or 'i')
            .. (loaderUpvalues._ln == Citizen.LoadNative and 'L' or 'l')
            .. (bootstrapType(loaderUpvalues.nilCache) == 'table'
                and bootstrapType(loaderUpvalues.nativeEnv) == 'table' and 'T' or 't')
        nativeLoaderReady = source == 'citizen:/scripting/lua/natives_loader.lua'
            and loaderUpvaluesUnique
            and loaderUpvaluesExact
            and loaderUpvalueCount == 7
            and loaderUpvalues.rg == bootstrapRawget
            and loaderUpvalues.rs == bootstrapRawset
            and loaderUpvalues.type == bootstrapType
            and loaderUpvalues.load == bootstrapLoad
            and loaderUpvalues._ln == Citizen.LoadNative
            and bootstrapType(loaderUpvalues.nilCache) == 'table'
            and bootstrapType(loaderUpvalues.nativeEnv) == 'table'
    end
    if not nativeLoaderReady then
        signalBootstrapCompromise('lazy-native-loader-provenance:' .. nativeLoaderDetail)
        return
    end
end

local globalEnvironment = _G
local bootstrapNext = next
local trustedVersionGlobal = rawget(globalEnvironment, 'VERSION')

local preexistingWailsValue = rawget(globalEnvironment, 'Wails')
local Wails = {}
rawset(globalEnvironment, 'Wails', nil)

local reportTamper
local frozenTableBackings = {}
local frozenTableBaselines = {}
local frozenTableProxies = {}
local frozenTableMetatables = {}
local frozenTableMetatableFields = {}

local function readonlyPairs(source)
    local copy = {}
    for key, value in bootstrapNext, source do copy[key] = value end
    return bootstrapNext, copy, nil
end

local PRIVATE_NATIVE_KEYS = {
    TriggerServerEvent = true,
    TriggerLatentServerEvent = true,
    TriggerEvent = true,
    RegisterNetEvent = true,
    AddEventHandler = true,
    RegisterNUICallback = true,
    RegisterNuiCallback = true,
    RemoveEventHandler = true,
    SendNUIMessage = true,
    RegisterNuiCallbackType = true,
    SendNuiMessage = true,
    CancelEvent = true,
    TriggerEventInternal = true,
    TriggerServerEventInternal = true,
    TriggerLatentServerEventInternal = true,
    RegisterResourceAsEventHandler = true,

    Citizen = true,
    debug = true,
    io = true,
    os = true,
    package = true,
    coroutine = true,
    rawget = true,
    rawset = true,
    setmetatable = true,
    getmetatable = true,
    collectgarbage = true,
    require = true,
    module = true,
    dofile = true,
    load = true,
    loadfile = true,
    loadstring = true,
    dostring = true,
    getregistry = true,
    newproxy = true,
    DuplicateFunctionReference = true,
    DeleteFunctionReference = true,
    CreateThreadOld = true,

    QuitGame = true,
    ToggleUsePickupsForPlayer = true,
    DisableVehicleWeapon = true,
    SetEntityAsMissionEntity = true,
    DeleteVehicle = true,
    DeleteObject = true,
    DeletePed = true,
    RemoveWeaponFromPed = true,
    DeleteEntity = true,
    DetachEntity = true,
    SetWeaponDamageModifier = true,
    ClearPedLastWeaponDamage = true,
    ClearEntityLastWeaponDamage = true,

    GetResourceKvpString = true,
    GetResourceKvpInt = true,
    GetResourceKvpFloat = true,
    SetResourceKvp = true,
    SetResourceKvpNoSync = true,
    SetResourceKvpInt = true,
    SetResourceKvpIntNoSync = true,
    SetResourceKvpFloat = true,
    SetResourceKvpFloatNoSync = true,
    DeleteResourceKvp = true,
    StartFindKvp = true,
    FindKvp = true,
    EndFindKvp = true,
}

local function readonlyPublicNativePairs(source)
    local copy = {}
    for key, value in bootstrapNext, source do copy[key] = value end
    return bootstrapNext, copy, nil
end

local function freezeTable(name, source)
    local backing = {}
    local baseline = {}
    for k, v in pairs(source) do
        backing[k] = v
        baseline[k] = v
    end
    local proxyMetatable = {
        __index = backing,
        __newindex = function() end,
        __metatable = false,
        __pairs = function() return readonlyPairs(backing) end,
    }
    local proxy = setmetatable({}, proxyMetatable)
    frozenTableBackings[name] = backing
    frozenTableBaselines[name] = baseline
    frozenTableProxies[name] = proxy
    frozenTableMetatables[name] = proxyMetatable
    frozenTableMetatableFields[name] = {
        __index = proxyMetatable.__index,
        __newindex = proxyMetatable.__newindex,
        __metatable = proxyMetatable.__metatable,
        __pairs = proxyMetatable.__pairs,
    }
    return proxy
end

local DEEP_FREEZE_TABLE_NAMES = { 'string', 'table', 'math', 'os', 'io', 'debug', 'json', 'utf8', 'coroutine', 'package' }
local DEEP_FREEZE_TABLES = {
    string = true, table = true, math = true, os = true, io = true, debug = true,
    json = true, utf8 = true, coroutine = true, package = true,
}

local nativeSnapshot = {}
local originalTableIdentities = {}
for name, value in pairs(_G) do
    local kind = type(value)
    if name ~= 'Wails' and name ~= '_G' then
        if kind == 'function' then
            nativeSnapshot[name] = value
        elseif kind == 'table' then
            originalTableIdentities[name] = value
            nativeSnapshot[name] = DEEP_FREEZE_TABLES[name] and freezeTable(name, value) or value
        end
    end
end

local PROTECTED_DYNAMIC_FUNCTION_NAMES = {
    'GetGameTimer', 'GetFrameTime', 'GetCurrentResourceName', 'PlayerPedId', 'PlayerId', 'GetPlayerPed', 'QuitGame',
    'TriggerEventInternal', 'TriggerServerEventInternal', 'TriggerLatentServerEventInternal',
    'RegisterResourceAsEventHandler', 'RegisterNuiCallbackType', 'SendNuiMessage',
    'DuplicateFunctionReference', 'DeleteFunctionReference',
    'GetVehiclePedIsIn', 'NetworkGetEntityIsNetworked', 'NetworkGetEntityOwner', 'GetEntityModel', 'GetResourceState',
    'ClearPedTasksImmediately', 'SetEntityHealth',
    'GetVehicleCauseOfDestruction', 'SetWeaponDamageModifier',
    'SetRandomEventFlag', 'DisableVehicleDistantlights', 'SetPedPopulationBudget',
    'SetVehiclePopulationBudget', 'EnableDispatchService', 'SetRandomBoats',
    'SetGarbageTrucks', 'SetRandomTrains', 'SetCreateRandomCops',
    'SetCreateRandomCopsOnScenarios', 'SetCreateRandomCopsNotOnScenarios',
    'SetDispatchCopsForPlayer', 'DistantCopCarSirens',
    'GetInvokingResource', 'GetResourceMetadata', 'LoadResourceFile', 'GetNumResourceMetadata',
    'ToggleUsePickupsForPlayer',
    'GetGameplayCamRot', 'GetGameplayCamCoord', 'IsControlPressed',
    'IsPedArmed', 'IsPedJumping', 'IsPedDoingBeastJump',
    'NetworkIsInSpectatorMode', 'NetworkIsInTutorialSession', 'HasPedGotWeapon', 'GetVehicleNumberPlateText', 'GetWeaponDamageType',
    'GetIsTaskActive', 'IsEntityPlayingAnim', 'GetPedConfigFlag', 'DoesVehicleHaveWeapons',
    'DisableVehicleWeapon', 'GetEntityVelocity', 'GetEntityCoords', 'CancelEvent',
    'SetEntityAsMissionEntity', 'DeleteVehicle', 'IsPedStill', 'DeleteObject', 'DeletePed',
    'DoesEntityExist', 'NetworkGetFirstEntityOwner', 'GetEntityCanBeDamaged', 'GetPlayerInvincible',
    'GetPlayerInvincible_2', 'GetEntityProofs', 'GetUsingnightvision', 'GetEntityHeightAboveGround',
    'GetSelectedPedWeapon', 'RemoveWeaponFromPed', 'GetWeaponDamage', 'HasEntityClearLosToEntity',
    'StartExpensiveSynchronousShapeTestLosProbe', 'GetShapeTestResult',
    'GetWeaponComponentHudStats', 'GetWeaponComponentDamageModifier',
    'GetWeaponComponentAccuracyModifier', 'GetWeaponComponentRangeDamageModifier',
    'GetWeaponComponentRangeModifier', 'GetWeaponDamageModifier',
    'GetPlayerWeaponDamageModifier', 'GetPlayerWeaponDefenseModifier',
    'GetPlayerWeaponDefenseModifier_2', 'GetPlayerMeleeWeaponDefenseModifier',
    'GetPlayerMeleeWeaponDamageModifier', 'HasEntityBeenDamagedByWeapon', 'HasEntityBeenDamagedByEntity',
    'GetTimeOfLastPedWeaponDamage', 'ClearPedLastWeaponDamage', 'ClearEntityLastWeaponDamage',
    'GetEntitySpeed', 'GetAmmoInPedWeapon', 'IsPedInAnyVehicle', 'GetEntityHealth', 'GetPedArmour',
    'GetEntityMatrix', 'GetFinalRenderedCamCoord', 'GetFollowPedCamViewMode',
    'GetEntityCollisionDisabled',
    'GetEntityHeading', 'StartShapeTestRay', 'HasCollisionLoadedAroundEntity',
    'GetRenderingCam', 'IsCinematicCamRendering', 'IsCinematicIdleCamRendering',
    'IsPlayerSwitchInProgress', 'IsCutscenePlaying', 'IsPlayerCamControlDisabled', 'IsPauseMenuActive',
    'IsEntityVisible', 'IsEntityVisibleToScript', 'GetEntityAlpha', 'GetUsingnightvision',
    'GetUsingseethrough', 'GetEntityMaxHealth', 'GetPlayerSprintStaminaRemaining',
    'GetEntityProofs', 'IsEntityPositionFrozen', 'GetPedInVehicleSeat',
    'GetVehicleModelEstimatedMaxSpeed', 'IsVehicleRocketBoostActive', 'GetEntityPitch',
    'GetVehicleTopSpeedModifier', 'GetVehicleCheatPowerIncrease', 'GetVehicleGravityAmount',
    'IsThisModelACar', 'IsThisModelABike', 'HasEntityCollidedWithAnything',
    'GetCurrentPedWeapon', 'GetBestPedWeapon', 'GetWeaponObjectFromPed',
    'GetWeaponRecoilShakeAmplitude', 'GetAmmoInClip', 'GetMaxAmmo',
    'GetEntityPlayerIsFreeAimingAt', 'NetworkGetPlayerIndexFromPed', 'IsEntityAPed',
    'IsPedAPlayer', 'IsPlayerFreeAiming', 'IsPlayerTargettingEntity', 'GetPedLastWeaponImpactCoord', 'IsBulletInArea',
    'GetVehicleEngineHealth', 'GetVehicleFuelLevel', 'IsVehicleParachuteActive', 'GetVehicleDoorLockStatus',
    'RegisterCommand', 'RegisterKeyMapping',
    'IsScreenFadedOut', 'IsScreenFadingIn', 'IsScreenFadingOut',
    'DoesCamExist', 'GetFollowVehicleCamViewMode', 'IsGameplayHintActive',
    'GetVehicleTyresCanBurst', 'GetVehicleCustomPrimaryColour', 'ClearPedTasks',
    'GetWeapontypeGroup', 'GetDisabledControlNormal', 'GetGameplayCamRelativeHeading',
    'GetGameplayCamFov', 'GetCollisionNormalOfLastHitForEntity', 'IsUsingKeyboard',
    'IsGameplayCamShaking', 'IsPedInCover', 'GetModelDimensions', 'HasModelLoaded',
    'RequestModel', 'HasStreamedTextureDictLoaded', 'SetStreamedTextureDictAsNoLongerNeeded',
    'UpdateOnscreenKeyboard', 'GetNumResources', 'GetResourceByFindIndex',
    'GetPlayerServerId', 'GetHashKey', 'GetGamePool', 'GetEntityAttachedTo', 'GetEntityScript',
    'GetEntityPopulationType', 'GetEntityType', 'DetachEntity', 'DeleteEntity',
    'IsVehiclePreviouslyOwnedByPlayer', 'IsEntityUpsidedown',
    'GetPedType', 'GetGroundZFor_3dCoord', 'NetworkGetTalkerProximity', 'MumbleGetTalkerProximity',
    'GetEntityBoneIndexByName', 'GetWorldPositionOfEntityBone', 'GetPedBoneCoords',
    'GetScreenCoordFromWorldCoord', 'GetCamActiveViewModeContext', 'GetFinalRenderedCamRot',
    'GetPedMovementClipset', 'GetVehicleClass', 'IsFollowPedCamActive', 'IsCamInterpolating',
    'IsCinematicCamInputActive', 'IsPlayerFreeForAmbientTask', 'IsPedJumpingOutOfVehicle',
    'IsEntityOnScreen', 'IsEntityOccluded', 'IsVehicleStopped', 'IsVehicleOnAllWheels',
    'GetVehiclePedIsEntering', 'GetPedParachuteState', 'IsEntityAttached', 'GetClosestVehicle',
    'GetSeatPedIsTryingToEnter',
    'GetPedDrawableVariation', 'GetPedTextureVariation', 'GetPedPaletteVariation', 'GetPedPropIndex',
    'GetPedPropTextureIndex', 'SetPedComponentVariation', 'SetPedPropIndex', 'ClearPedProp',
    'IsPedWearingHelmet', 'IsPedTakingOffHelmet',
    'NetworkGetNetworkIdFromEntity', 'GetNetworkTime', 'SetEntityCoords',
    'GetControlNormal', 'GetTimeSinceLastInput', 'GetNuiCursorPosition', 'GetActiveScreenResolution',
    'SetCursorLocation', 'IsNuiFocused', 'IsNuiFocusKeepingInput', 'IsHudComponentActive', 'IsDisabledControlPressed',
    'SetNuiFocus', 'SetNuiFocusKeepInput',
    'IsWarningMessageActive', 'GetWarningMessageTitleHash', 'IsPlayerControlOn',
    'IsPedFalling', 'IsPedRagdoll', 'CanPedRagdoll', 'IsPedRunning', 'IsPedSprinting', 'IsPedStrafing', 'IsPedWalking',
    'IsPedStopped', 'IsPedSwimming', 'IsPedSwimmingUnderWater', 'IsPedDiving', 'IsPedClimbing',
    'IsPlayerUnderground', 'IsPedRunningMeleeTask',
    'IsPlayerClimbing', 'IsEntityInAir', 'IsPedRunningRagdollTask', 'IsEntityInWater', 'StatGetInt',
    'IsPedVaulting', 'IsPedOnFoot', 'IsPedOnVehicle', 'IsPedInParachuteFreeFall',
    'IsPedInFlyingVehicle', 'IsPedDucking', 'IsPedGettingUp', 'IsPedGettingIntoAVehicle',
    'IsPedShooting', 'IsPedReloading', 'IsPedInMeleeCombat', 'IsPedDoingDriveby',
    'IsPedAimingFromCover', 'IsPedInCover', 'IsPedCurrentWeaponSilenced', 'IsPedGoingIntoCover',
    'IsPlayerFreeAiming', 'IsPlayerTargettingAnything', 'IsPedDeadOrDying', 'IsEntityDead',
    'IsPedFatallyInjured', 'IsPedInjured', 'IsPedHuman', 'IsPedCuffed', 'IsPedBeingArrested',
    'IsPedBeingJacked', 'IsPedJacking', 'IsEntityInvincible', 'IsPedInAnyPoliceVehicle',
    'IsPedInAnyHeli', 'IsPedInAnyPlane', 'IsPedInAnyBoat', 'IsPedInAnySub', 'IsPedInAnyTaxi',
    'IsPedHangingOnToVehicle', 'IsPedOnMount', 'IsAimCamActive', 'IsFirstPersonAimCamActive',
    'IsGameplayCamRendering', 'SetStateBagValue', 'AddStateBagChangeHandler',
    'GetPlayerFromStateBagName',
    'GetResourceKvpString', 'GetResourceKvpInt', 'GetResourceKvpFloat',
    'SetResourceKvp', 'SetResourceKvpNoSync', 'SetResourceKvpInt', 'SetResourceKvpIntNoSync',
    'SetResourceKvpFloat', 'SetResourceKvpFloatNoSync', 'DeleteResourceKvp',
    'StartFindKvp', 'FindKvp', 'EndFindKvp',
    'CreateRuntimeTxd', 'CreateRuntimeTextureFromImage', 'DrawSprite', 'World3dToScreen2d',
    'SetTextScale', 'SetTextFont', 'SetTextProportional', 'SetTextColour', 'SetTextDropshadow',
    'SetTextEdge', 'SetTextEntry', 'SetTextCentre', 'AddTextComponentString', 'DrawText', 'DrawMarker',
    'CreatePed', 'SetEntityInvincible', 'SetBlockingOfNonTemporaryEvents', 'SetEntityCollision',
    'FreezeEntityPosition', 'TaskStartScenarioInPlace', 'SetModelAsNoLongerNeeded', 'SetEntityAlpha',
    'SetVehicleCheatPowerIncrease', 'SetVehicleEngineTorqueMultiplier', 'SetVehicleEnginePowerMultiplier',
    'ModifyVehicleTopSpeed', 'SetVehicleGravityAmount', 'SetVehicleMaxSpeed',
    'GetActivePlayers', 'NetworkGetPlayerCoords',
    'GetPlayerFromServerId', 'NetworkSetInSpectatorMode', 'SetEntityVisible', 'DoScreenFadeOut', 'DoScreenFadeIn',
    'RequestCollisionAtCoord', 'IsControlJustPressed', 'IsDisabledControlJustPressed', 'DisableControlAction',
}
local protectedDynamicFunctions = {}
do
    local mtOk, globalMetatable = pcall(debug.getmetatable, globalEnvironment)
    local lazyNativeIndex = mtOk and type(globalMetatable) == 'table'
        and rawget(globalMetatable, '__index')
        or nil
    for i = 1, #PROTECTED_DYNAMIC_FUNCTION_NAMES do
        local name = PROTECTED_DYNAMIC_FUNCTION_NAMES[i]
        local value = nil
        if name == 'TriggerEventInternal' then
            local previousValue = rawget(globalEnvironment, name)
            rawset(globalEnvironment, name, nil)
            local loadOk, loadedValue = false, nil
            if type(lazyNativeIndex) == 'function' then
                loadOk, loadedValue = pcall(lazyNativeIndex, globalEnvironment, name)
            end
            if loadOk and type(loadedValue) == 'function'
                and rawget(globalEnvironment, name) == loadedValue
            then
                value = loadedValue
            else
                rawset(globalEnvironment, name, previousValue)
                nativeSnapshot[name] = nil
            end
        else
            value = globalEnvironment[name]
            if type(lazyNativeIndex) == 'function' then
                local loadOk, loadedValue = pcall(lazyNativeIndex, globalEnvironment, name)
                if loadOk and type(loadedValue) == 'function' then value = loadedValue end
            end
        end
        if type(value) == 'function' then
            nativeSnapshot[name] = value
            protectedDynamicFunctions[name] = value
            rawset(globalEnvironment, name, value)
        end
    end

end

local publicNativeBacking = {}
local publicNativeBaseline = {}
local function updatePublicNativeEntry(name, value)
    local kind = nativeSnapshot.type(value)
    if PRIVATE_NATIVE_KEYS[name] or (kind ~= 'function' and kind ~= 'table') then
        publicNativeBacking[name] = nil
        publicNativeBaseline[name] = nil
        return
    end
    publicNativeBacking[name] = value
    publicNativeBaseline[name] = value
end
for name, value in bootstrapNext, nativeSnapshot do
    if not PRIVATE_NATIVE_KEYS[name] then
        publicNativeBacking[name] = value
        publicNativeBaseline[name] = value
    end
end

local privateInternalApis = {
    RegisterNetEvent = nativeSnapshot.RegisterNetEvent,
    AddEventHandler = nativeSnapshot.AddEventHandler,
    RemoveEventHandler = nativeSnapshot.RemoveEventHandler,
    SendNuiMessage = protectedDynamicFunctions.SendNuiMessage,
    RegisterNuiCallbackType = protectedDynamicFunctions.RegisterNuiCallbackType,
    RegisterResourceAsEventHandler = protectedDynamicFunctions.RegisterResourceAsEventHandler,
    TriggerLatentServerEventInternal = protectedDynamicFunctions.TriggerLatentServerEventInternal,
    GetResourceKvpString = protectedDynamicFunctions.GetResourceKvpString,
    SetResourceKvp = protectedDynamicFunctions.SetResourceKvp,
}

local trustedTriggerServerEvent = nativeSnapshot.TriggerServerEvent

local Trusted = {
    GetGameTimer = nativeSnapshot.GetGameTimer,
    rawget = nativeSnapshot.rawget,
    rawset = nativeSnapshot.rawset,
    setmetatable = nativeSnapshot.setmetatable,
    getmetatable = nativeSnapshot.getmetatable,
    next = nativeSnapshot.next,
    pairs = nativeSnapshot.pairs,
    ipairs = nativeSnapshot.ipairs,
    type = nativeSnapshot.type,
    pcall = nativeSnapshot.pcall,
    xpcall = nativeSnapshot.xpcall,
    collectgarbage = nativeSnapshot.collectgarbage,
    tostring = nativeSnapshot.tostring,
    tonumber = nativeSnapshot.tonumber,
    print = nativeSnapshot.print,
    error = nativeSnapshot.error,
    json = {
        encode = nativeSnapshot.json.encode,
        decode = nativeSnapshot.json.decode,
    },
    table = {
        concat = nativeSnapshot.table.concat,
        sort = nativeSnapshot.table.sort,
        insert = nativeSnapshot.table.insert,
        pack = nativeSnapshot.table.pack,
        unpack = nativeSnapshot.table.unpack,
        remove = nativeSnapshot.table.remove,
    },
    string = {
        sub = nativeSnapshot.string.sub,
        byte = nativeSnapshot.string.byte,
        char = nativeSnapshot.string.char,
        format = nativeSnapshot.string.format,
        find = nativeSnapshot.string.find,
        lower = nativeSnapshot.string.lower,
        match = nativeSnapshot.string.match,
        gsub = nativeSnapshot.string.gsub,
    },
    math = {
        random = nativeSnapshot.math.random,
        floor = nativeSnapshot.math.floor,
        min = nativeSnapshot.math.min,
        max = nativeSnapshot.math.max,
        abs = nativeSnapshot.math.abs,
        huge = nativeSnapshot.math.huge,
        pi = nativeSnapshot.math.pi,
        sin = nativeSnapshot.math.sin,
        cos = nativeSnapshot.math.cos,
        sqrt = nativeSnapshot.math.sqrt,
    },
    maxSecureTransportFrameBytes = 192 * 1024,
    debug = {
        getinfo = nativeSnapshot.debug and nativeSnapshot.debug.getinfo,
        getupvalue = nativeSnapshot.debug and nativeSnapshot.debug.getupvalue,
        setupvalue = nativeSnapshot.debug and nativeSnapshot.debug.setupvalue,
        gethook = nativeSnapshot.debug and nativeSnapshot.debug.gethook,
        sethook = nativeSnapshot.debug and nativeSnapshot.debug.sethook,
        getmetatable = nativeSnapshot.debug and nativeSnapshot.debug.getmetatable,
        setmetatable = nativeSnapshot.debug and nativeSnapshot.debug.setmetatable,
    },
    coroutine = {
        running = nativeSnapshot.coroutine and nativeSnapshot.coroutine.running,
        status = nativeSnapshot.coroutine and nativeSnapshot.coroutine.status,
    },
    Citizen = {
        CreateThread = nativeSnapshot.Citizen and nativeSnapshot.Citizen.CreateThread,
        Wait = nativeSnapshot.Citizen and nativeSnapshot.Citizen.Wait,
        InvokeNative = nativeSnapshot.Citizen and nativeSnapshot.Citizen.InvokeNative,
        ResultAsInteger = nativeSnapshot.Citizen and nativeSnapshot.Citizen.ResultAsInteger,
        ResultAsFloat = nativeSnapshot.Citizen and nativeSnapshot.Citizen.ResultAsFloat,
        ResultAsVector = nativeSnapshot.Citizen and nativeSnapshot.Citizen.ResultAsVector,
        ReturnResultAnyway = nativeSnapshot.Citizen and nativeSnapshot.Citizen.ReturnResultAnyway,
    },
    PublicSurface = {
        deny = function() LPH_ATTRIBUTES(VM(NONE)) return nil end,
        denyLoader = function() LPH_ATTRIBUTES(VM(NONE)) return nil, 'blocked' end,
        globalOverrides = {},
    },
}

for _, debugName in Trusted.ipairs({ 'ProfilerEnterScope', 'ProfilerExitScope' }) do
    local resolveOk, resolved = Trusted.pcall(function() return globalEnvironment[debugName] end)
    if resolveOk and Trusted.type(resolved) == 'function' then Trusted[debugName] = resolved end
end

if Trusted.type(protectedDynamicFunctions.DuplicateFunctionReference) ~= 'function'
    or Trusted.type(protectedDynamicFunctions.DeleteFunctionReference) ~= 'function'
then
    Trusted.pcall(
        trustedTriggerServerEvent,
        'wails:bootstrapCompromised',
        'function-reference-runtime-missing'
    )
    return
end

do
    local function blockerHasUpvalues(fn)
        if Trusted.type(fn) ~= 'function' or Trusted.type(Trusted.debug.getupvalue) ~= 'function' then
            return true
        end
        for blockerIndex = 1, 8 do
            local inspected, upvalueName, upvalueValue =
                Trusted.pcall(Trusted.debug.getupvalue, fn, blockerIndex)
            if not inspected then return true end
            if upvalueName == nil then return false end
            if upvalueValue ~= globalEnvironment then return true end
        end
        return true
    end
    if blockerHasUpvalues(Trusted.PublicSurface.deny)
        or blockerHasUpvalues(Trusted.PublicSurface.denyLoader)
    then
        Trusted.pcall(trustedTriggerServerEvent, 'wails:bootstrapCompromised', 'public-blocker-upvalue')
        return
    end
end

local threadRuntime = {
    rawCreateThread = Trusted.Citizen.CreateThread,
    registerGameplayWorkerOwner = nil,
}
Trusted.WailsCoroutines = {}
local function reportScriptError(sourceLabel, message)
    local detail = Trusted.string.sub(Trusted.tostring(message), 1, 200)
    if Trusted.ReportAuthenticatedScriptError then
        Trusted.pcall(
            Trusted.ReportAuthenticatedScriptError,
            Trusted.string.sub(Trusted.tostring(sourceLabel), 1, 96),
            detail
        )
    end
end
threadRuntime.wrap = function(
    fn,
    gameplayWorkerName,
    ownerRegistrarA,
    ownerRegistrarB,
    ownerRegistrarC,
    ownerRegistrarD,
    ownerRegistrarE
)
    if Trusted.type(fn) ~= 'function' then return fn end
    return function(...)
        local runningThread = Trusted.coroutine.running and Trusted.coroutine.running() or nil
        if runningThread then Trusted.WailsCoroutines[runningThread] = true end
        if gameplayWorkerName ~= nil then
            local registerOwner, balance = ownerRegistrarA, 1
            if ownerRegistrarB == registerOwner then balance = balance + 1 else balance = balance - 1 end
            if balance == 0 then registerOwner, balance = ownerRegistrarB, 1 end
            if ownerRegistrarC == registerOwner then balance = balance + 1 else balance = balance - 1 end
            if balance == 0 then registerOwner, balance = ownerRegistrarC, 1 end
            if ownerRegistrarD == registerOwner then balance = balance + 1 else balance = balance - 1 end
            if balance == 0 then registerOwner, balance = ownerRegistrarD, 1 end
            if ownerRegistrarE == registerOwner then balance = balance + 1 else balance = balance - 1 end
            local registrarVotes = (ownerRegistrarA == registerOwner and 1 or 0)
                + (ownerRegistrarB == registerOwner and 1 or 0)
                + (ownerRegistrarC == registerOwner and 1 or 0)
                + (ownerRegistrarD == registerOwner and 1 or 0)
                + (ownerRegistrarE == registerOwner and 1 or 0)
            if registrarVotes < 3 or Trusted.type(registerOwner) ~= 'function'
                or registerOwner('bind', gameplayWorkerName, runningThread, fn) ~= true
            then
                if reportTamper then
                    reportTamper(
                        'wails-private-state-leak',
                        'gameplay-worker-owner:' .. Trusted.tostring(gameplayWorkerName)
                    )
                end
                if runningThread then Trusted.WailsCoroutines[runningThread] = nil end
                return
            end
        end
        local sourceFn, sourceGetInfo, sourcePcall = fn, Trusted.debug.getinfo, Trusted.pcall
        local results = Trusted.table.pack(sourcePcall(sourceFn, ...))
        if runningThread then Trusted.WailsCoroutines[runningThread] = nil end
        if results[1] ~= true then
            local sourceLabel = 'unknown'
            if sourceGetInfo then
                local infoOk, info = sourcePcall(sourceGetInfo, sourceFn, 'S')
                if infoOk and Trusted.type(info) == 'table' and info.short_src then
                    sourceLabel = Trusted.tostring(info.short_src) .. ':' .. Trusted.tostring(info.linedefined)
                end
            end
            reportScriptError(sourceLabel, results[2])
            return
        end
        return Trusted.table.unpack(results, 2, results.n)
    end
end
threadRuntime.create = function(fn, gameplayWorkerName)
    local registerOwner = Trusted.rawget(threadRuntime, 'registerGameplayWorkerOwner')
    if gameplayWorkerName ~= nil then
        if Trusted.type(registerOwner) ~= 'function'
            or registerOwner('declare', gameplayWorkerName, nil, fn) ~= true
        then
            if reportTamper then
                reportTamper(
                    'wails-private-state-leak',
                    'gameplay-worker-declare:' .. Trusted.tostring(gameplayWorkerName)
                )
            end
            return nil
        end
    end
    return threadRuntime.rawCreateThread(threadRuntime.wrap(
        fn,
        gameplayWorkerName,
        registerOwner,
        registerOwner,
        registerOwner,
        registerOwner,
        registerOwner
    ))
end
Trusted.Citizen.CreateThread = threadRuntime.create
nativeSnapshot.CreateThread = Trusted.Citizen.CreateThread
updatePublicNativeEntry('CreateThread', Trusted.Citizen.CreateThread)
Trusted.PublicSurface.globalOverrides.CreateThread = Trusted.PublicSurface.deny
Trusted.rawset(globalEnvironment, 'CreateThread', Trusted.PublicSurface.deny)
if Trusted.type(nativeSnapshot.Citizen) == 'table' then
    Trusted.rawset(nativeSnapshot.Citizen, 'CreateThread', Trusted.PublicSurface.deny)
    Trusted.rawset(nativeSnapshot.Citizen, 'Wait', Trusted.Citizen.Wait)
end

local trustedDebugReferenceBaseline = {
    getinfo = Trusted.debug.getinfo,
    getupvalue = Trusted.debug.getupvalue,
    setupvalue = Trusted.debug.setupvalue,
    gethook = Trusted.debug.gethook,
    sethook = Trusted.debug.sethook,
    getmetatable = Trusted.debug.getmetatable,
    setmetatable = Trusted.debug.setmetatable,
    privateAddEventHandler = privateInternalApis.AddEventHandler,
    privateRegisterNetEvent = privateInternalApis.RegisterNetEvent,
    privateRemoveEventHandler = privateInternalApis.RemoveEventHandler,
    privateRegisterNuiCallbackType = privateInternalApis.RegisterNuiCallbackType,
    privateRegisterResourceAsEventHandler = privateInternalApis.RegisterResourceAsEventHandler,
}
local protectedHandlerLedger
local isAuthoritativeServerEvent
local sessionToken

do
    local trustedTriggerServerEventInternal = protectedDynamicFunctions.TriggerServerEventInternal
    local trustedTriggerEventInternal = protectedDynamicFunctions.TriggerEventInternal
    local trustedMsgpackPackArgs = nil
    local packerMatches = 0
    local eventEnvironmentValid = true
    local sourceOk, sourceInfo = Trusted.pcall(Trusted.debug.getinfo, trustedTriggerServerEvent, 'S')
    local eventSource = sourceOk and Trusted.type(sourceInfo) == 'table' and sourceInfo.source or nil
    if Trusted.type(eventSource) == 'string' then
        eventSource = Trusted.string.gsub(eventSource, '^@', '')
        eventSource = Trusted.string.gsub(eventSource, '\\', '/')
    end
    local eventSourceValid = eventSource == 'citizen:/scripting/lua/scheduler.lua'
    Trusted.eventBridgeReady = false
    Trusted.SignalInstalledRuntimeReady = Trusted.PublicSurface.deny
    Trusted.SignalClientLoaderReady = Trusted.PublicSurface.deny
    Trusted.SignalEventCanary = Trusted.PublicSurface.deny
    Trusted.ProbeExportHandlers = Trusted.PublicSurface.deny
    if Trusted.type(Trusted.debug.getupvalue) == 'function'
        and Trusted.type(trustedTriggerServerEvent) == 'function'
    then
        for i = 1, 64 do
            local name, value = Trusted.debug.getupvalue(trustedTriggerServerEvent, i)
            if not name then break end
            if name == 'msgpack_pack_args' and Trusted.type(value) == 'function' then
                trustedMsgpackPackArgs = value
                packerMatches = packerMatches + 1
            elseif name == '_ENV' and value ~= globalEnvironment then
                eventEnvironmentValid = false
            end
        end
    end
    local packOk, packedProbe = Trusted.pcall(trustedMsgpackPackArgs, 'wails-probe', 17)
    local lengthOk = packOk and Trusted.pcall(function() return packedProbe:len() end) or false
    if Trusted.type(trustedTriggerServerEventInternal) == 'function'
        and Trusted.type(trustedTriggerEventInternal) == 'function'
        and Trusted.type(trustedMsgpackPackArgs) == 'function'
        and Trusted.type(privateInternalApis.TriggerLatentServerEventInternal) == 'function'
        and packerMatches == 1
        and eventEnvironmentValid
        and eventSourceValid
        and lengthOk
    then
        trustedTriggerServerEvent = function(eventName, ...)
            Trusted.pcall(Trusted.checkStringApi)
            local payload = trustedMsgpackPackArgs(...)
            return trustedTriggerServerEventInternal(eventName, payload, payload:len())
        end
        privateInternalApis.TriggerLatentServerEvent = function(eventName, bps, ...)
            Trusted.pcall(Trusted.checkStringApi)
            local payload = trustedMsgpackPackArgs(...)
            return privateInternalApis.TriggerLatentServerEventInternal(
                eventName,
                payload,
                payload:len(),
                Trusted.tonumber(bps)
            )
        end
        Trusted.SignalInstalledRuntimeReady = function()
            local payload = trustedMsgpackPackArgs()
            return trustedTriggerEventInternal(
                '__cfx_internal:wails:installed-runtime-ready',
                payload,
                payload:len()
            )
        end
        Trusted.SignalClientLoaderReady = function(resource)
            local payload = trustedMsgpackPackArgs(Trusted.tostring(resource))
            return trustedTriggerEventInternal(
                '__cfx_internal:wails:clientloader-ready',
                payload,
                payload:len()
            )
        end
        Trusted.SignalEventCanary = function(name, nonce)
            local payload = trustedMsgpackPackArgs(Trusted.tostring(name), { Trusted.tostring(nonce) })
            return trustedTriggerEventInternal('gameEventTriggered', payload, payload:len())
        end
        Trusted.ProbeExportHandlers = function(eventName) LPH_ATTRIBUTES(PRESET(FAST))
            if Trusted.type(eventName) ~= 'string' or #eventName > 200
                or Trusted.string.sub(eventName, 1, 13) ~= '__cfx_export_'
            then
                return nil
            end
            local answers = 0
            local payload = trustedMsgpackPackArgs(function() answers = answers + 1 end)
            if not Trusted.pcall(trustedTriggerEventInternal, eventName, payload, payload:len()) then
                return nil
            end
            return answers
        end
        Trusted.eventBridgeReady = true
    else
        trustedTriggerServerEvent = function() return nil end
    end
end

do
    local highLevelNuiSender = nativeSnapshot.SendNUIMessage
    local capturedRawNuiSender = nil
    local rawSenderMatches = 0
    local nuiEnvironmentValid = true
    local sourceOk, sourceInfo = Trusted.pcall(Trusted.debug.getinfo, highLevelNuiSender, 'S')
    local nuiSource = sourceOk and Trusted.type(sourceInfo) == 'table' and sourceInfo.source or nil
    if Trusted.type(nuiSource) == 'string' then
        nuiSource = Trusted.string.gsub(nuiSource, '^@', '')
        nuiSource = Trusted.string.gsub(nuiSource, '\\', '/')
    end
    if Trusted.type(Trusted.debug.getupvalue) == 'function'
        and Trusted.type(highLevelNuiSender) == 'function'
    then
        for i = 1, 64 do
            local name, value = Trusted.debug.getupvalue(highLevelNuiSender, i)
            if not name then break end
            if name == '_sendNuiMessage' and Trusted.type(value) == 'function' then
                capturedRawNuiSender = value
                rawSenderMatches = rawSenderMatches + 1
            elseif name == '_ENV' and value ~= globalEnvironment then
                nuiEnvironmentValid = false
            end
        end
    end
    local encodeOk, probeJson = Trusted.pcall(Trusted.json.encode, { wailsProbe = 17 })
    local decodeOk, probeValue = false, nil
    if encodeOk then
        decodeOk, probeValue = Trusted.pcall(Trusted.json.decode, probeJson)
    end
    Trusted.nuiBridgeReady = nuiSource == 'citizen:/scripting/lua/scheduler.lua'
        and nuiEnvironmentValid
        and rawSenderMatches == 1
        and capturedRawNuiSender == protectedDynamicFunctions.SendNuiMessage
        and decodeOk
        and Trusted.type(probeValue) == 'table'
        and probeValue.wailsProbe == 17
end

do
    local schedulerEventHandlers = nil

    local function schedulerSource(fn)
        local ok, info = Trusted.pcall(Trusted.debug.getinfo, fn, 'S')
        local source = ok and Trusted.type(info) == 'table' and info.source or nil
        if Trusted.type(source) ~= 'string' then return nil end
        source = Trusted.string.gsub(source, '^@', '')
        return Trusted.string.gsub(source, '\\', '/')
    end

    local function inspectSchedulerRegistration(fn, requiredUpvalues, requiredIdentities)
        if schedulerSource(fn) ~= 'citizen:/scripting/lua/scheduler.lua'
            or Trusted.type(Trusted.debug.getupvalue) ~= 'function'
        then
            return false
        end

        local seen = {}
        local environmentValid = true
        local exactShape = true
        local upvalueCount = 0
        local handlers = nil
        for i = 1, 32 do
            local name, value = Trusted.debug.getupvalue(fn, i)
            if not name then break end
            if requiredUpvalues[name] == nil or seen[name] ~= nil then exactShape = false end
            upvalueCount = upvalueCount + 1
            if name == '_ENV' and value ~= globalEnvironment then
                environmentValid = false
            elseif name == 'eventHandlers' and Trusted.type(value) == 'table' then
                handlers = value
            end
            seen[name] = value
        end
        if not environmentValid
            or not exactShape
            or upvalueCount ~= requiredUpvalues.__count
            or handlers == nil
        then
            return false
        end
        for name, expectedType in Trusted.next, requiredUpvalues do
            if name ~= '__count' and Trusted.type(seen[name]) ~= expectedType then return false end
        end
        if requiredIdentities then
            for name, expectedValue in Trusted.next, requiredIdentities do
                if seen[name] ~= expectedValue then return false end
            end
        end
        if schedulerEventHandlers ~= nil and schedulerEventHandlers ~= handlers then return false end
        schedulerEventHandlers = handlers
        return true
    end

    local addReady = inspectSchedulerRegistration(privateInternalApis.AddEventHandler, {
        __count = 3,
        _ENV = 'table',
        eventHandlers = 'table',
        eventKey = 'number',
    })
    local registerReady = inspectSchedulerRegistration(privateInternalApis.RegisterNetEvent, {
        __count = 3,
        _ENV = 'table',
        eventHandlers = 'table',
        ignoreNetEvent = 'table',
    })
    local removeReady = inspectSchedulerRegistration(privateInternalApis.RemoveEventHandler, {
        __count = 2,
        error = 'function',
        eventHandlers = 'table',
    }, {
        error = Trusted.error,
    })
    local registryMetaOk, registryMetatable = Trusted.pcall(
        Trusted.debug.getmetatable,
        schedulerEventHandlers
    )
    Trusted.registrationBridgeReady = addReady and registerReady and removeReady
        and registryMetaOk and registryMetatable == nil
    Trusted.registrationBridgeDetail = (addReady and 'A' or 'a') .. (registerReady and 'R' or 'r')
        .. (removeReady and 'M' or 'm') .. (registryMetaOk and registryMetatable == nil and 'G' or 'g')
    if Trusted.registrationBridgeReady then
        Trusted.schedulerEventHandlers = schedulerEventHandlers
        nativeSnapshot.__wailsSchedulerEventHandlers = schedulerEventHandlers
    end
end

Trusted.metatableSnapshots = {
    stringMetatable = nil,
    stringFields = {},
    citizenMetatable = nil,
    citizenFields = {},
    globalMetatable = nil,
    globalFields = {},
}
if Trusted.type(Trusted.debug.getmetatable) == 'function' then
    local globalMtOk, globalMt = Trusted.pcall(Trusted.debug.getmetatable, globalEnvironment)
    if globalMtOk and Trusted.type(globalMt) == 'table' then
        Trusted.metatableSnapshots.globalMetatable = globalMt
        for key, value in Trusted.next, globalMt do Trusted.metatableSnapshots.globalFields[key] = value end
    end
end
if Trusted.type(Trusted.getmetatable) == 'function' then
    local mtOk, mt = Trusted.pcall(Trusted.getmetatable, '')
    if mtOk and Trusted.type(mt) == 'table' then
        Trusted.metatableSnapshots.stringMetatable = mt
        for key, value in Trusted.next, mt do Trusted.metatableSnapshots.stringFields[key] = value end
    end
end
if Trusted.type(Trusted.debug.getmetatable) == 'function' then
    local citizenMtOk, citizenMt = Trusted.pcall(Trusted.debug.getmetatable, originalTableIdentities.Citizen)
    if citizenMtOk and Trusted.type(citizenMt) == 'table' then
        Trusted.metatableSnapshots.citizenMetatable = citizenMt
        for key, value in Trusted.next, citizenMt do Trusted.metatableSnapshots.citizenFields[key] = value end
    end
end

Trusted.metatableIntrospectionTrusted = false
do
    if Trusted.type(Trusted.debug.getmetatable) == 'function'
        and Trusted.type(Trusted.debug.setmetatable) == 'function'
    then
        local probe = {}
        local probeMetatable = { __metatable = false }
        local setOk = Trusted.pcall(Trusted.debug.setmetatable, probe, probeMetatable)
        local readOk, seen = Trusted.pcall(Trusted.debug.getmetatable, probe)
        Trusted.metatableIntrospectionTrusted = setOk == true and readOk == true
            and seen == probeMetatable
    end
end

local function readClientTimer() LPH_ATTRIBUTES(PRESET(FAST))
    if Trusted.type(Trusted.GetGameTimer) ~= 'function' then return 0 end
    local ok, value = Trusted.pcall(Trusted.GetGameTimer)
    if not ok or Trusted.type(value) ~= 'number' then return 0 end
    return value
end

Trusted.GAMEPLAY_SAMPLE_BATCH_MS = 1000

Trusted.GAMEPLAY_SLOTS = {
    periodMs = 1500, jitterMs = 25, lateToleranceMs = 60,
    legacyMovement = 0, noClipV1V15 = 150, legacyPed = 300, noClipLegacy = 450,
    legacyWeaponScan = 600, noClipLegacyLate = 750, legacyWeaponHits = 900, legacySession = 1050, legacyVehicle = 1200,
}

Trusted.newSlotClock = function(slotMs) LPH_ATTRIBUTES(PRESET(FAST))
    local slots = Trusted.GAMEPLAY_SLOTS
    local WRAP, HALF = 4294967296, 2147483648
    local clock = { due = nil }
    local function jitter() return Trusted.math.random(-slots.jitterMs, slots.jitterMs) end
    local function alignedFrom(now)
        if slots.phaseMs == nil then slots.phaseMs = Trusted.math.random(0, slots.periodMs - 1) end
        return (now + (slotMs + slots.phaseMs - now) % slots.periodMs) % WRAP
    end
    clock.cycle = function()
        local now = readClientTimer()
        if now == 0 then
            clock.due = nil
            return slots.periodMs + jitter()
        end
        local due
        if clock.due == nil then
            due = alignedFrom(now)
        else
            due = (clock.due + slots.periodMs) % WRAP
            local late = (now - due) % WRAP
            if late < HALF and late > slots.lateToleranceMs then due = alignedFrom(now) end
        end
        clock.due = due
        local ahead = (due - now) % WRAP
        if ahead >= HALF then return 0 end
        local delay = ahead + jitter()
        if delay < 0 then return 0 end
        if delay > slots.periodMs * 2 then return slots.periodMs end
        return delay
    end
    clock.within = function(extraMs)
        if clock.due == nil then return 0 end
        local now = readClientTimer()
        if now == 0 then return 0 end
        local ahead = (clock.due + extraMs - now) % WRAP
        if ahead >= HALF then return 0 end
        local delay = ahead + jitter()
        if delay < 0 then return 0 end
        if delay > slots.periodMs then return slots.periodMs end
        return delay
    end
    return clock
end

Trusted.PROFILER_SCOPES_BUILD = false
Trusted.PROFILER_SCOPES = Trusted.PROFILER_SCOPES_BUILD
Trusted.PROFILER_SCOPES_ANY = Trusted.PROFILER_SCOPES_BUILD

Trusted.VEHICLE_MODIFIER_PROBE_ENABLED = false

Trusted.profilerScopeDepth = Trusted.setmetatable({}, { __mode = 'k' })
Trusted.profilerScopeNatives = nil
Trusted.resolveProfilerScopeNatives = function()
    if Trusted.profilerScopeNatives ~= nil then return Trusted.profilerScopeNatives end
    local enter, exit = Trusted.ProfilerEnterScope, Trusted.ProfilerExitScope
    local ok = true
    if Trusted.type(enter) ~= 'function' or Trusted.type(exit) ~= 'function' then
        ok, enter, exit = Trusted.pcall(function()
            return _G.ProfilerEnterScope, _G.ProfilerExitScope
        end)
    end
    if ok and Trusted.type(enter) == 'function' and Trusted.type(exit) == 'function' then
        Trusted.profilerScopeNatives = { enter = enter, exit = exit }
    else
        Trusted.profilerScopeNatives = false
        if Trusted.type(Trusted.print) == 'function' then
            Trusted.pcall(Trusted.print,
                '^1[Wails-PROFILER]^7 ProfilerEnterScope/ExitScope unavailable - scopes disabled')
        end
    end
    return Trusted.profilerScopeNatives
end
Trusted.profilerScopeBegin = function(name) LPH_ATTRIBUTES(PRESET(FAST))
    local natives = Trusted.profilerScopeNatives
    if natives == nil then natives = Trusted.resolveProfilerScopeNatives() end
    if not natives then return end
    local clock = Trusted.osClock
    local startedAt = clock and clock()
    if not Trusted.pcall(natives.enter, name) then return end
    Trusted.PROFILER_SCOPES_ANY = true
    local co = Trusted.coroutine.running and Trusted.coroutine.running() or nil
    if co then
        local depth = (Trusted.profilerScopeDepth[co] or 0) + 1
        Trusted.profilerScopeDepth[co] = depth
        local namesByCo = Trusted.profilerScopeNames
        if namesByCo == nil then
            namesByCo = Trusted.setmetatable({}, { __mode = 'k' })
            Trusted.profilerScopeNames = namesByCo
        end
        local names = namesByCo[co]
        if names == nil then
            names = {}
            namesByCo[co] = names
        end
        names[depth] = name
    end
    local observe = Trusted.diagObserve
    if observe then observe(startedAt, startedAt and clock(), co, name) end
    return true
end
Trusted.profilerScopeEnd = function() LPH_ATTRIBUTES(PRESET(FAST))
    local co = Trusted.coroutine.running and Trusted.coroutine.running() or nil
    local depth = co and Trusted.profilerScopeDepth[co] or 0
    if depth <= 0 then return end
    local natives = Trusted.profilerScopeNatives
    if natives == nil then natives = Trusted.resolveProfilerScopeNatives() end
    if not natives then return end
    local clock = Trusted.osClock
    local startedAt = clock and clock()
    if not Trusted.pcall(natives.exit) then return end
    Trusted.profilerScopeDepth[co] = depth - 1
    local namesByCo = Trusted.profilerScopeNames
    local names = namesByCo and namesByCo[co]
    local observe = Trusted.diagObserve
    if observe then observe(startedAt, startedAt and clock(), co, names and names[depth - 1] or nil) end
end

-- PRESET(FAST) on purpose, never VM(NONE) on the native dispatcher
local privatePinnedNative = function(name) LPH_ATTRIBUTES(PRESET(FAST))
    local fn = protectedDynamicFunctions[name]
    if Trusted.type(fn) ~= 'function' then return nil end
    return fn
end

local MAX_LATCHED_TAMPER_FINDINGS = 16
local MAX_HEARTBEAT_TAMPER_REASON_LENGTH = 160
local MAX_HEARTBEAT_DETECTION_TYPE_LENGTH = 48
local MAX_HEARTBEAT_DETECTION_REASON_LENGTH = 96
local MAX_PENDING_DETECTION_REPORTS = 8
local latchedTamperFindings = {}
local latchedTamperSet = {}
local pendingTamperFindings = {}
local pendingTamperSet = {}
local pendingDetectionReports = {}
local pendingDetectionReportSet = {}
local detectionReportAlreadySent = false
local trustedDetectionReportAlreadySent = false
local liveStateCounter = 0
local detectionConfigRevision = 0
local trustedDetectionConfigRevision = 0
local gameplayProofRevision = 0
local trustedGameplayProofRevision = 0
local securityThreadPulses = {
    heartbeat = 0,
    chunkEnvironment = 0,
    globalWatchdog = 0,
    nativeExecWatchdog = 0,
    nativeCrossCheck = 0,
    gameplayThread = 0,
    gameplayDecision = 0,
    gameplayWorkers = {
        nativeInvariant = { pulse = 0, committed = 0 },
        vanity = { pulse = 0, committed = 0 },
        legacyLocalGuard = { pulse = 0, committed = 0 },
        executorSampler = { pulse = 0, committed = 0 },
        legacyMain = { pulse = 0, committed = 0 },
        aimBot = { pulse = 0, committed = 0 },
        luaMenu = { pulse = 0, committed = 0 },
        noClipV1V15 = { pulse = 0, committed = 0 },
        noClipLegacy = { pulse = 0, committed = 0 },
        antiPlayerCrasher = { pulse = 0, committed = 0 },
        resourceLiveness = { pulse = 0, committed = 0 },
        freeCam = { pulse = 0, committed = 0 },
        internalCheat = { pulse = 0, committed = 0 },
    },
    nativeWatch = 0,
    nativeWatchGeneration = 0,
    latchedHardTamperFinding = nil,
}
local setPreReadyMandatoryReport, takePreReadyMandatoryReport = (function()
    local issued = 0
    local consumed = 0
    local capsule = nil

    local function createCapsule(generation, reason)
        local reader = (function(readerGeneration, readerReason)
            return function() return readerGeneration, readerReason end
        end)(generation, reason)
        return (function(expectedReader, expectedGeneration, expectedReason)
            return function()
                local currentGeneration, currentReason = reader()
                return currentGeneration, currentReason,
                    reader == expectedReader
                    and currentGeneration == expectedGeneration
                    and currentReason == expectedReason
            end
        end)(reader, generation, reason)
    end

    local function setReport(reason)
            local runningThread = Trusted.coroutine.running and Trusted.coroutine.running() or nil
            if not runningThread or Trusted.WailsCoroutines[runningThread] ~= true then
                if reportTamper then reportTamper('execution-context', 'pre-ready-report-set') end
                return false
            end
            if issued ~= consumed then return true end
            if Trusted.type(reason) ~= 'string' then return false end
            issued = issued + 1
            capsule = createCapsule(issued, Trusted.string.sub(reason, 1, 256))
            return true
    end

    local function takeReport()
        if Trusted.type(isAuthoritativeServerEvent) ~= 'function'
            or not isAuthoritativeServerEvent('pre-ready-mandatory-report-take')
        then
            return issued ~= consumed, nil, false
        end

        local pending = issued ~= consumed
        if not pending then
            return false, nil, capsule == nil and issued == consumed
        end
        if issued ~= consumed + 1 or Trusted.type(capsule) ~= 'function' then
            return true, nil, false
        end
        local ok, generation, storedReason, intact = Trusted.pcall(capsule)
        if not ok or intact ~= true or generation ~= issued
            or Trusted.type(storedReason) ~= 'string'
        then
            return true, nil, false
        end
        consumed = issued
        capsule = nil
        return true, storedReason, true
    end
    return setReport, takeReport
end)()
-- PRESET(FAST) on purpose, not VM(NONE)
local waitForGameplayDetection, commitGameplayDetection = (function() LPH_ATTRIBUTES(PRESET(FAST))
    local records = {}
    local sequence = 0
    local aggregate = 0
    local advancedWorkers = 0

    local function isRosterWorker(workerName)
        return workerName == 'nativeInvariant' or workerName == 'vanity'
            or workerName == 'legacyLocalGuard' or workerName == 'executorSampler'
            or workerName == 'legacyMain'
            or workerName == 'aimBot' or workerName == 'luaMenu'
            or workerName == 'noClipV1V15' or workerName == 'noClipLegacy'
            or workerName == 'antiPlayerCrasher'
            or workerName == 'resourceLiveness' or workerName == 'freeCam'
            or workerName == 'internalCheat'
    end

    local function publishWorkerMirror(workerName, record)
        local workerMirrors = Trusted.rawget(securityThreadPulses, 'gameplayWorkers')
        if Trusted.type(workerMirrors) ~= 'table' then
            workerMirrors = {}
            Trusted.rawset(securityThreadPulses, 'gameplayWorkers', workerMirrors)
        end
        local mirror = Trusted.rawget(workerMirrors, workerName)
        if Trusted.type(mirror) ~= 'table' then
            mirror = {}
            Trusted.rawset(workerMirrors, workerName, mirror)
        end
        Trusted.rawset(mirror, 'pulse', record.pulse)
        Trusted.rawset(mirror, 'committed', record.committed)
    end

    local function registerOwner(operation, workerName, runningThread, caller)
        if not isRosterWorker(workerName) or Trusted.type(caller) ~= 'function' then return false end
        local record = records[workerName]
        if operation == 'declare' then
            if record ~= nil then return false end
            record = {
                thread = false,
                caller = caller,
                ticket = 0,
                ticketCaller = nil,
                pulse = 0,
                committed = 0,
            }
            records[workerName] = record
            publishWorkerMirror(workerName, record)
            return true
        end
        if operation ~= 'bind' or record == nil or record.thread ~= false
            or record.caller ~= caller or runningThread == nil
        then
            return false
        end
        record.thread = runningThread
        return true
    end
    Trusted.rawset(threadRuntime, 'registerGameplayWorkerOwner', registerOwner)

    local function runAuthorityFence(context)
        local authorityFence = Trusted.rawget(privateInternalApis, 'LegacyDetectionAuthorityFence')
        if authorityFence == nil then
            if Trusted.rawget(trustedDebugReferenceBaseline, 'legacyDetectionAuthorityFence') ~= nil
                or Trusted.rawget(nativeSnapshot, '__wailsLegacyDetectionAuthorityFence') ~= nil
            then
                if reportTamper then
                    reportTamper('wails-private-state-leak', 'legacy-authority-fence-removed')
                end
                return false
            end
            return true
        end
        if Trusted.type(authorityFence) ~= 'function'
            or Trusted.rawget(trustedDebugReferenceBaseline, 'legacyDetectionAuthorityFence') ~= authorityFence
            or Trusted.rawget(nativeSnapshot, '__wailsLegacyDetectionAuthorityFence') ~= authorityFence
        then
            if reportTamper then
                reportTamper('wails-private-state-leak', 'legacy-authority-fence-mirror')
            end
            return false
        end
        local fenceOk, fenceResult = Trusted.pcall(authorityFence, context)
        if not fenceOk or fenceResult ~= true then
            reportScriptError('legacy-authority-fence:' .. Trusted.tostring(context), fenceResult)
            return false
        end
        return true
    end

    local function readAggregatePulse()
        if securityThreadPulses.gameplayThread ~= aggregate then
            securityThreadPulses.gameplayThread = aggregate
            return aggregate, false
        end
        return aggregate, true
    end
    Trusted.rawset(privateInternalApis, 'GameplayThreadPulseReader', readAggregatePulse)
    Trusted.rawset(trustedDebugReferenceBaseline, 'gameplayThreadPulseReader', readAggregatePulse)
    Trusted.rawset(nativeSnapshot, '__wailsGameplayThreadPulseReader', readAggregatePulse)

    local gameplayCycleClocks = {}

    local gameplayCycleLabels = {}
    local function gameplayCycleLabel(workerName, prefix)
        local byPrefix = gameplayCycleLabels[prefix]
        if byPrefix == nil then
            byPrefix = {}
            gameplayCycleLabels[prefix] = byPrefix
        end
        local label = byPrefix[workerName]
        if label == nil then
            label = prefix .. Trusted.tostring(workerName)
            byPrefix[workerName] = label
        end
        return label
    end

    local function waitFn(workerName, duration, resumeOnly)
        if Trusted.type(duration) ~= 'number' then
            return Trusted.error('waitForGameplayDetection requires a duration', 2)
        end
        if Trusted.PROFILER_SCOPES then Trusted.stallEnd(workerName) end
        Trusted.Citizen.Wait(duration)
        if Trusted.PROFILER_SCOPES then
            if workerName == 'legacyMain' then Trusted.stallSlices['legacyMain/section'] = nil end
            Trusted.stallBegin(workerName)
        end
        if not resumeOnly then
            if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin(gameplayCycleLabel(workerName, 'wails-fence:')) end
        else
            if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin(gameplayCycleLabel(workerName, 'wails-resume:')) end
        end
        local cycleClock = nil
        if Trusted.profilingActive == true then
            cycleClock = gameplayCycleClocks[workerName]
            if not cycleClock then
                cycleClock = { fenceStartedAt = 0, bodyStartedAt = 0 }
                gameplayCycleClocks[workerName] = cycleClock
            end
            cycleClock.fenceStartedAt = readClientTimer()
            cycleClock.bodyStartedAt = 0
        end
        local callerInfo = Trusted.debug.getinfo(2, 'f')
        local caller = Trusted.type(callerInfo) == 'table' and callerInfo.func or nil
        local runningThread = Trusted.coroutine.running and Trusted.coroutine.running() or nil

        if runAuthorityFence(gameplayCycleLabel(workerName, 'worker:')) ~= true then
            if reportTamper then
                reportTamper('wails-private-state-leak', 'gameplay-cycle-fence:'
                    .. Trusted.tostring(workerName))
            end
            return Trusted.error('gameplay detection authority fence failed', 2)
        end
        local record = records[workerName]
        local witnessAccepted = record ~= nil and runningThread ~= nil
            and record.thread == runningThread
        if witnessAccepted then
            if resumeOnly == true then
                witnessAccepted = record.ticket > 0 and record.ticketCaller == caller
            elseif record.ticket ~= 0 then
                witnessAccepted = false
            else
                sequence = sequence + 1
                if sequence > 2147483646 then sequence = 1 end
                record.ticket = sequence
                record.ticketCaller = caller
            end
        end
        if witnessAccepted ~= true then
            if reportTamper then
                reportTamper('wails-private-state-leak', 'gameplay-cycle-witness:'
                    .. Trusted.tostring(workerName))
            end
            return Trusted.error('gameplay cycle witness rejected wait/resume:'
                .. Trusted.tostring(workerName), 2)
        end
        if cycleClock and cycleClock.fenceStartedAt > 0 then
            local handedBackAt = readClientTimer()
            Trusted.clientProfiler.record('gameplay-cycle', cycleClock.fenceStartedAt)
            cycleClock.bodyStartedAt = handedBackAt
        end
        if not resumeOnly then
            if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end
            if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin(gameplayCycleLabel(workerName, 'wails-body:')) end
        else
            if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end
        end
        return true
    end

    local function rosterAdvanced()
        local function advanced(name)
            local record = records[name]
            return record ~= nil and record.pulse > record.committed
        end
        return advanced('nativeInvariant') and advanced('vanity')
            and advanced('legacyLocalGuard') and advanced('executorSampler')
            and advanced('legacyMain') and advanced('aimBot') and advanced('luaMenu')
            and advanced('noClipV1V15') and advanced('noClipLegacy')
            and advanced('antiPlayerCrasher') and advanced('resourceLiveness')
            and advanced('freeCam') and advanced('internalCheat')
    end

    local function commitRoster()
        local function commit(name)
            local record = records[name]
            record.committed = record.pulse
            publishWorkerMirror(name, record)
        end
        commit('nativeInvariant')
        commit('vanity')
        commit('legacyLocalGuard')
        commit('executorSampler')
        commit('legacyMain')
        commit('aimBot')
        commit('luaMenu')
        commit('noClipV1V15')
        commit('noClipLegacy')
        commit('resourceLiveness')
        commit('freeCam')
        commit('internalCheat')
        local crasher = records.antiPlayerCrasher
        advancedWorkers = crasher.pulse > crasher.committed and 1 or 0
    end

    local function commitFn(workerName, cycleOk, cycleError)
        if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end
        if Trusted.PROFILER_SCOPES then Trusted.stallEnd(workerName) end
        local commitScope = Trusted.PROFILER_SCOPES
            and Trusted.profilerScopeBegin(gameplayCycleLabel(workerName, 'wails-commit:')) == true
        local commitClock = gameplayCycleClocks[workerName]
        if commitClock and commitClock.bodyStartedAt > 0 then
            Trusted.clientProfiler.record(
                'gameplay:' .. Trusted.tostring(workerName),
                commitClock.bodyStartedAt
            )
            commitClock.bodyStartedAt = 0
        end
        local callerInfo = Trusted.debug.getinfo(2, 'f')
        local caller = Trusted.type(callerInfo) == 'table' and callerInfo.func or nil
        local runningThread = Trusted.coroutine.running and Trusted.coroutine.running() or nil
        local record = records[workerName]
        if record == nil or runningThread == nil or record.thread ~= runningThread
            or record.ticket <= 0 or record.ticketCaller ~= caller
        then
            if reportTamper then
                reportTamper('wails-private-state-leak', 'gameplay-cycle-commit:'
                    .. Trusted.tostring(workerName))
            end
            return Trusted.error('gameplay cycle commit had no matching owner ticket', 2)
        end
        record.ticket = 0
        record.ticketCaller = nil
        if runAuthorityFence(gameplayCycleLabel(workerName, 'completion:')) ~= true then
            if reportTamper then
                reportTamper('wails-private-state-leak', 'gameplay-completion-fence:'
                    .. Trusted.tostring(workerName))
            end
            return Trusted.error('gameplay completion authority fence failed', 2)
        end
        if commitScope then Trusted.profilerScopeEnd() end
        if cycleOk ~= true then
            reportScriptError('gameplay-worker:' .. Trusted.tostring(workerName), cycleError)
            return false
        end
        if record.pulse >= 2147483646 then
            if reportTamper then reportTamper('wails-private-state-leak', 'gameplay-worker-state') end
            return Trusted.error('gameplay worker progress missing', 2)
        end
        local wasAdvanced = record.pulse > record.committed
        record.pulse = record.pulse + 1
        publishWorkerMirror(workerName, record)
        if not wasAdvanced then
            advancedWorkers = advancedWorkers + 1
            if advancedWorkers >= 13 then
                if rosterAdvanced() then
                    commitRoster()
                    aggregate = aggregate + 1
                    securityThreadPulses.gameplayThread = aggregate
                else
                    if reportTamper then reportTamper('wails-private-state-leak', 'gameplay-roster') end
                    return Trusted.error('gameplay worker roster incomplete', 2)
                end
            end
        end
        return true
    end
    return waitFn, commitFn
end)()
updatePublicNativeEntry('Wait', Trusted.PublicSurface.deny)
local MAX_PENDING_LIVE_STATE_DEVLOGS = 8
local MAX_LIVE_STATE_DEVLOG_MESSAGE_LENGTH = 512
local clientDevMode = false

local pendingLiveStateDevLogs = {}

local function queueLiveStateDevLog(severity, message)
    if Trusted.type(severity) ~= 'string' or Trusted.type(message) ~= 'string' then return end
    if severity ~= 'info' and severity ~= 'ok' and severity ~= 'warn' and severity ~= 'dev' then return end
    if #message == 0 then return end
    if #pendingLiveStateDevLogs >= MAX_PENDING_LIVE_STATE_DEVLOGS then Trusted.table.remove(pendingLiveStateDevLogs, 1) end
    pendingLiveStateDevLogs[#pendingLiveStateDevLogs + 1] = {
        severity = severity,
        message = Trusted.string.sub(message, 1, MAX_LIVE_STATE_DEVLOG_MESSAGE_LENGTH),
    }
end

if Trusted.type(Trusted.collectgarbage) == 'function' then
    Trusted.pcall(Trusted.collectgarbage, 'incremental', 200, 10, 13)
end

Trusted.devLog = function(message)
    if not clientDevMode then return end
    if Trusted.type(message) ~= 'string' then
        local ok, converted = Trusted.pcall(Trusted.tostring, message)
        if not ok then return end
        message = converted
    end
    queueLiveStateDevLog('dev', message)
end

-- DevMode only: runs from the profiler scope helpers and the native wrappers while scopes are on, and writes
-- zero-length diag:* marker scopes into the trace. clock, heap, heap-drop and gc-cycle need no wall clock (the trace
-- timestamps them); gap, profiler-block and slow-native need one (os.nanotime, os.microtime or os.clock).
do
    local osOk, osTable = Trusted.pcall(function() return nativeSnapshot.os end)
    local nano, micro, clock, time
    if osOk and Trusted.type(osTable) == 'table' then
        nano, micro, clock, time = osTable.nanotime, osTable.microtime, osTable.clock, osTable.time
    end
    local function usable(fn)
        if Trusted.type(fn) ~= 'function' then return false end
        local ok, value = Trusted.pcall(fn)
        return ok and Trusted.type(value) == 'number'
    end
    if usable(nano) then
        Trusted.osClock, Trusted.osClockSource = function() return nano() / 1e9 end, 'nanotime'
    elseif usable(micro) then
        Trusted.osClock, Trusted.osClockSource = function() return micro() / 1e6 end, 'microtime'
    elseif usable(clock) then
        Trusted.osClock, Trusted.osClockSource = clock, 'clock'
    else
        Trusted.osClock, Trusted.osClockSource = nil, 'none'
    end
    Trusted.osClockInventory = 'os=' .. Trusted.type(osTable) .. ' nanotime=' .. Trusted.type(nano)
        .. ' microtime=' .. Trusted.type(micro) .. ' clock=' .. Trusted.type(clock) .. ' time=' .. Trusted.type(time)
end
Trusted.diag = {
    GAP_S = 0.004, UNSURE_GAP_S = 0.05, BLOCK_S = 0.002, NATIVE_S = 0.002, HEAP_DROP_KB = 256,
    HEAP_MARK_S = 0.25, REPORT_S = 10, MARKS_PER_SECOND = 40,
    gapS = 0.05, lastAt = nil, lastTimer = nil, lastHeap = 0, dropBelow = -1, clockAnnounced = false,
    nextDueS = 0, heapMarkAtS = 0, reportAtS = 0, markWindowAtS = 0, marks = 0, dropped = 0,
    perFrameTimer = nil, busy = false, gcArmed = false, gcPending = 0, gcCycles = 0,
    counts = { gap = 0, block = 0, drop = 0, native = 0, gc = 0 },
    worst = { gap = 0, block = 0, native = 0, nativeName = '-' },
    heapLow = nil, heapHigh = nil,
    ALLOC_TOP = 8, alloc = {}, allocTotal = 0, allocShrinks = 0,
    segCo = nil, segTimer = nil, segScope = nil, segHeap = nil,
}
Trusted.diagEmit = function(text) LPH_ATTRIBUTES(PRESET(FAST))
    local natives = Trusted.profilerScopeNatives
    if not natives then return end
    if Trusted.pcall(natives.enter, text) then Trusted.pcall(natives.exit) end
end
Trusted.diagMark = function(nowS, text) LPH_ATTRIBUTES(PRESET(FAST))
    local diag = Trusted.diag
    if nowS - diag.markWindowAtS >= 1 then diag.markWindowAtS, diag.marks = nowS, 0 end
    if diag.marks >= diag.MARKS_PER_SECOND then
        diag.dropped = diag.dropped + 1
        return
    end
    diag.marks = diag.marks + 1
    Trusted.diagEmit(Trusted.string.sub(text, 1, 180))
end
Trusted.diagArmGc = function()
    Trusted.setmetatable({}, { __gc = function()
        local diag = Trusted.diag
        diag.gcCycles = diag.gcCycles + 1
        diag.gcPending = diag.gcPending + 1
        if Trusted.PROFILER_SCOPES then Trusted.diagArmGc() else diag.gcArmed = false end
    end })
end
Trusted.diagCalibrate = function(clock)
    local diag = Trusted.diag
    local before = readClientTimer()
    local started = clock()
    local spins = 0
    while clock() - started < 0.003 and spins < 100000 do spins = spins + 1 end
    local spunMs = (clock() - started) * 1000
    local after = readClientTimer()
    if spunMs < 3 then
        diag.perFrameTimer = 'unknown'
    else
        diag.perFrameTimer = after == before
    end
    diag.gapS = diag.perFrameTimer == true and diag.GAP_S or diag.UNSURE_GAP_S
    local text = Trusted.string.format(
        'diag:calibration gameTimerPerFrame=%s spun=%.1fms timerDelta=%s',
        Trusted.tostring(diag.perFrameTimer), spunMs, Trusted.tostring(after - before)
    )
    Trusted.diagEmit(text)
    Trusted.devLog(text)
end
Trusted.diagSlow = function(startedAt, nowS, timer, heap) LPH_ATTRIBUTES(PRESET(FAST))
    local diag = Trusted.diag
    local format = Trusted.string.format
    if not diag.clockAnnounced then
        diag.clockAnnounced = true
        local text = 'diag:clock source=' .. Trusted.tostring(Trusted.osClockSource) .. ' '
            .. Trusted.tostring(Trusted.osClockInventory)
        Trusted.diagEmit(text)
        Trusted.devLog(text)
        if Trusted.osClock ~= nil then
            Trusted.diagCalibrate(Trusted.osClock)
        else
            diag.perFrameTimer = 'no-clock'
        end
    end
    if not diag.gcArmed then
        diag.gcArmed = true
        Trusted.diagArmGc()
    end
    if startedAt ~= nil then
        local blockS = nowS - startedAt
        if blockS >= diag.BLOCK_S then
            diag.counts.block = diag.counts.block + 1
            if blockS * 1000 > diag.worst.block then diag.worst.block = blockS * 1000 end
            Trusted.diagMark(nowS, format('diag:profiler-block %.1fms heap %.0fKB', blockS * 1000, heap))
        end
        local lastAt = diag.lastAt
        if lastAt ~= nil then
            local gapS = startedAt - lastAt
            if gapS >= diag.gapS and (diag.perFrameTimer ~= true or timer == diag.lastTimer) then
                diag.counts.gap = diag.counts.gap + 1
                if gapS * 1000 > diag.worst.gap then diag.worst.gap = gapS * 1000 end
                Trusted.diagMark(nowS, format('diag:gap %.1fms heap %.0f->%.0fKB', gapS * 1000, diag.lastHeap, heap))
            end
        end
    end
    if heap < diag.dropBelow then
        diag.counts.drop = diag.counts.drop + 1
        Trusted.diagMark(nowS, format('diag:heap-drop %.0fKB to %.0fKB', diag.lastHeap - heap, heap))
    end
    if diag.gcPending > 0 then
        diag.counts.gc = diag.counts.gc + diag.gcPending
        diag.gcPending = 0
        Trusted.diagMark(nowS, format('diag:gc-cycle #%d heap %.0fKB', diag.gcCycles, heap))
    end
    if diag.heapLow == nil or heap < diag.heapLow then diag.heapLow = heap end
    if diag.heapHigh == nil or heap > diag.heapHigh then diag.heapHigh = heap end
    if nowS - diag.heapMarkAtS >= diag.HEAP_MARK_S then
        diag.heapMarkAtS = nowS
        Trusted.diagEmit(format('diag:heap %.0fKB t=%s', heap, Trusted.tostring(timer)))
    end
    if nowS - diag.reportAtS >= diag.REPORT_S then
        if diag.reportAtS > 0 then
            local counts, worst = diag.counts, diag.worst
            Trusted.devLog(format(
                'diag: gaps=%d worst %.1fms, profiler-blocks=%d worst %.1fms, slow-natives=%d worst %.1fms %s, '
                    .. 'heap-drops=%d, gc-cycles=%d, heap %.0f-%.0fKB, markers dropped=%d, timer per frame=%s',
                counts.gap, worst.gap, counts.block, worst.block, counts.native, worst.native, worst.nativeName,
                counts.drop, counts.gc, diag.heapLow or 0, diag.heapHigh or 0, diag.dropped,
                Trusted.tostring(diag.perFrameTimer)
            ))
        end
        diag.counts = { gap = 0, block = 0, drop = 0, native = 0, gc = 0 }
        diag.worst = { gap = 0, block = 0, native = 0, nativeName = '-' }
        diag.heapLow, diag.heapHigh, diag.dropped = nil, nil, 0
        if diag.reportAtS > 0 then Trusted.diagAllocReport(nowS - diag.reportAtS) end
        diag.alloc, diag.allocTotal, diag.allocShrinks = {}, 0, 0
        diag.reportAtS = nowS
    end
    local heapDue, reportDue = diag.heapMarkAtS + diag.HEAP_MARK_S, diag.reportAtS + diag.REPORT_S
    diag.nextDueS = heapDue < reportDue and heapDue or reportDue
end
-- Heap growth between two scope calls is credited to the scope that was open in between, as long as the same
-- coroutine ran both calls in the same frame; growth across a yield or a frame goes to '(between)'. A shrink means
-- the collector swept in between and is only counted. The probe's own work is read out of the next segment.
Trusted.diagAllocReport = function(windowS)
    local diag = Trusted.diag
    if windowS <= 0 or diag.allocTotal <= 0 then return end
    local format, alloc = Trusted.string.format, diag.alloc
    local keys = {}
    for key in Trusted.pairs(alloc) do keys[#keys + 1] = key end
    Trusted.table.sort(keys, function(a, b) return alloc[a] > alloc[b] end)
    local parts = {}
    for index = 1, Trusted.math.min(diag.ALLOC_TOP, #keys) do
        local key = keys[index]
        parts[#parts + 1] = format('%s=%.1f', key, alloc[key] / windowS)
        Trusted.diagEmit(format('diag:alloc %s %.1fKB/s', key, alloc[key] / windowS))
    end
    Trusted.diagEmit(format('diag:alloc-total %.1fKB/s shrinks=%d', diag.allocTotal / windowS, diag.allocShrinks))
    Trusted.devLog(format('diag: alloc %.1fKB/s (shrinks=%d) top %s', diag.allocTotal / windowS, diag.allocShrinks,
        Trusted.table.concat(parts, ' ')))
end
Trusted.diagObserve = function(startedAt, endedAt, co, scope) LPH_ATTRIBUTES(PRESET(FAST))
    local diag = Trusted.diag
    if diag.busy then return end
    local timerFn, gc = Trusted.GetGameTimer, Trusted.collectgarbage
    local timer = timerFn and timerFn() or 0
    local heap = gc and gc('count') or 0
    local segHeap = diag.segHeap
    if segHeap ~= nil then
        local grown = heap - segHeap
        if grown > 0 then
            local key = (co ~= nil and co == diag.segCo and timer == diag.segTimer) and diag.segScope or '(between)'
            local alloc = diag.alloc
            alloc[key] = (alloc[key] or 0) + grown
            diag.allocTotal = diag.allocTotal + grown
        elseif grown < 0 then
            diag.allocShrinks = diag.allocShrinks + 1
        end
    end
    local heapAfter = heap
    local nowS = endedAt or timer / 1000
    local lastAt = diag.lastAt
    if nowS >= diag.nextDueS or heap < diag.dropBelow or diag.gcPending > 0
        or (startedAt ~= nil and (nowS - startedAt >= diag.BLOCK_S or (lastAt ~= nil and startedAt - lastAt >= diag.gapS)))
    then
        diag.busy = true
        Trusted.pcall(Trusted.diagSlow, startedAt, nowS, timer, heap)
        diag.busy = false
        if startedAt ~= nil then nowS = Trusted.osClock() end
        if gc then heapAfter = gc('count') end
    end
    diag.lastTimer, diag.lastHeap, diag.dropBelow = timer, heap, heap - diag.HEAP_DROP_KB
    diag.lastAt = startedAt ~= nil and nowS or nil
    diag.segCo, diag.segTimer, diag.segScope, diag.segHeap = co, timer, scope or '(unscoped)', heapAfter
end
Trusted.diagTimedCall = function(fn, name, ...) LPH_ATTRIBUTES(PRESET(FAST))
    local clock = Trusted.osClock
    if clock == nil then return Trusted.pcall(fn, ...) end
    local started = clock()
    local ok, value = Trusted.pcall(fn, ...)
    local ended = clock()
    local diag = Trusted.diag
    if ended - started >= diag.NATIVE_S then
        local tookMs = (ended - started) * 1000
        diag.counts.native = diag.counts.native + 1
        if tookMs > diag.worst.native then
            diag.worst.native, diag.worst.nativeName = tookMs, Trusted.tostring(name)
        end
        Trusted.diagMark(ended, Trusted.string.format('diag:slow-native %s %.1fms', Trusted.tostring(name), tookMs))
    end
    return ok, value
end

-- DevMode only (gated by Trusted.PROFILER_SCOPES at every call site): names a Wails slice that held the game
-- thread for 30 ms or more, with the Lua heap before and after, so a freeze can be told apart from a GC pass.
Trusted.STALL_NOTE_MS = 30
Trusted.stallNow = function() LPH_ATTRIBUTES(PRESET(FAST))
    local clock = Trusted.osClock
    if Trusted.type(clock) == 'function' then
        local ok, seconds = Trusted.pcall(clock)
        if ok and Trusted.type(seconds) == 'number' then return seconds * 1000 end
    end
    return readClientTimer()
end
Trusted.stallSlices = {}
Trusted.stallLastNoteAt = 0
Trusted.stallHeap = function() LPH_ATTRIBUTES(PRESET(FAST))
    local gc = Trusted.collectgarbage
    if Trusted.type(gc) ~= 'function' then return 0 end
    local ok, kb = Trusted.pcall(gc, 'count')
    return ok and Trusted.type(kb) == 'number' and kb or 0
end
Trusted.stallBegin = function(label) LPH_ATTRIBUTES(PRESET(FAST))
    local slice = Trusted.stallSlices[label]
    if slice == nil then
        slice = {}
        Trusted.stallSlices[label] = slice
    end
    slice.at, slice.heap = Trusted.stallNow(), Trusted.stallHeap()
end
Trusted.stallEnd = function(label, detail) LPH_ATTRIBUTES(PRESET(FAST))
    local slice = Trusted.stallSlices[label]
    if slice == nil or slice.at == nil then return end
    local now = Trusted.stallNow()
    local elapsed = (now - slice.at) % 4294967296
    local heapBefore = slice.heap
    slice.at = nil
    if elapsed < Trusted.STALL_NOTE_MS or (now - Trusted.stallLastNoteAt) % 4294967296 < 1000 then return end
    Trusted.stallLastNoteAt = now
    local heap = Trusted.stallHeap()
    Trusted.devLog(Trusted.string.format(
        'stall: %s%s held the game thread for %.0f ms (heap %.0f -> %.0f KB, %+.0f KB)',
        Trusted.tostring(label), detail and ('/' .. Trusted.tostring(detail)) or '', elapsed, heapBefore, heap, heap - heapBefore
    ))
end

Trusted.stallSection = function(name) LPH_ATTRIBUTES(PRESET(FAST))
    local previous = Trusted.stallSlices['legacyMain/section']
    if previous ~= nil and previous.name ~= nil then Trusted.stallEnd('legacyMain/section', previous.name) end
    if name ~= nil then
        Trusted.stallBegin('legacyMain/section')
        Trusted.stallSlices['legacyMain/section'].name = name
    end
end

reportTamper = function(context, key)
    local contextOk, contextText = Trusted.pcall(Trusted.tostring, context)
    local keyOk, keyText = Trusted.pcall(Trusted.tostring, key)
    if not contextOk or not keyOk then return end
    local finding = contextText .. ':' .. keyText
    Trusted.devLog('tamper finding: ' .. finding)
    local provenContext = (contextText == 'debug-private-reference' and keyText == 'identity')
        or contextText == 'chunk-environment-upvalue'
        or contextText == 'global-environment-metatable'
        or contextText == 'global-environment-slot'
        or contextText == 'wails-private-state-leak'
        or contextText == 'public-native-backing'
        or contextText == 'public-native-extra'
        or contextText == 'global-native-slot'
        or contextText == 'dynamic-native-slot'
        or contextText == 'global-library-slot'
        or contextText == 'global-library-member'
        or contextText == 'global-library-extra'
        or contextText == 'library-public-backing'
        or contextText == 'library-public-extra'
        or contextText == 'library-shadow'
        or contextText == 'native-proxy-metatable'
        or contextText == 'library-proxy-metatable'
        or contextText == 'string-metatable'
        or contextText == 'transport-proxy-metatable'
        or contextText == 'detection-config-metatable'
        or contextText == 'citizen-metatable'
        or contextText == 'wails-native-slot'
        or contextText == 'native-shadow'
        or contextText == 'wails-api-slot'
        or contextText == 'transport-shadow'
        or contextText == 'wails-functions-shadow'
        or contextText == 'detection-config-shadow'
        or contextText == 'detection-config-public-backing'
        or contextText == 'detection-config-public-extra'
        or contextText == 'wails-metatable'
        or contextText == 'wails-metatable-field'
        or contextText == 'native-exec-shadow'
        or contextText == 'citizen-member-shadow'
        or contextText == 'debug-member-shadow'
        or contextText == 'closure-upvalue'
        or contextText == 'detection-config-upvalue'
        or contextText == 'state-bag-token-write'
        or contextText == 'debug-hook'
        or contextText == 'resource-interlock'
    if securityThreadPulses.latchedHardTamperFinding == nil and provenContext then
        securityThreadPulses.latchedHardTamperFinding = finding
    end
    if contextText ~= 'native-exec-unisolated'
        and not latchedTamperSet[finding]
        and #latchedTamperFindings < MAX_LATCHED_TAMPER_FINDINGS
    then
        latchedTamperSet[finding] = true
        latchedTamperFindings[#latchedTamperFindings + 1] = finding
    end
    if not pendingTamperSet[finding] then
        pendingTamperSet[finding] = true
        pendingTamperFindings[#pendingTamperFindings + 1] = finding
        queueLiveStateDevLog('warn', 'runtime tamper finding: ' .. finding)
    end
end

-- these only report/repair what the sweeps already treat as tamper, just at the moment of use
Trusted.rawequal = nativeSnapshot.rawequal
Trusted.sameObject = function(a, b) LPH_ATTRIBUTES(VM(NONE))
    local rawEqual = Trusted.rawequal
    if Trusted.type(rawEqual) ~= 'function' then return a == b end
    return rawEqual(a, b)
end

-- stricter behaviour that stays dormant until a testbox has shown it is safe; DevMode says what it would do
Trusted.ENFORCE_NUI_KEEP_INPUT_LIMIT = false
Trusted.ENFORCE_PREEXISTING_WAILS_KICK = false

-- never runs a __tostring of a key somebody else planted in a table we sweep
Trusted.keyText = function(key) LPH_ATTRIBUTES(VM(NONE))
    local kind = Trusted.type(key)
    if kind == 'string' then return key end
    if kind == 'number' or kind == 'boolean' then return Trusted.tostring(key) end
    return '<' .. kind .. '>'
end

Trusted.checkStringApi = function() LPH_ATTRIBUTES(PRESET(FAST))
    local stringLib = originalTableIdentities.string
    local baseline = frozenTableBaselines.string
    if Trusted.type(stringLib) == 'table' and Trusted.type(baseline) == 'table' then
        local expected = Trusted.rawget(baseline, 'len')
        if Trusted.type(expected) == 'function' and Trusted.rawget(stringLib, 'len') ~= expected then
            Trusted.rawset(stringLib, 'len', expected)
            reportTamper('global-library-member', 'string.len')
        end
    end
    local snapshots = Trusted.metatableSnapshots
    local stringMetatable = snapshots and snapshots.stringMetatable
    if Trusted.type(stringMetatable) ~= 'table' then return end
    local expectedIndex = Trusted.type(snapshots.stringFields) == 'table'
        and Trusted.rawget(snapshots.stringFields, '__index') or nil
    if expectedIndex ~= nil
        and not Trusted.sameObject(Trusted.rawget(stringMetatable, '__index'), expectedIndex)
    then
        Trusted.rawset(stringMetatable, '__index', expectedIndex)
        reportTamper('string-metatable', 'field:__index')
    end
    local readOk, currentMetatable = Trusted.pcall(Trusted.getmetatable, '')
    if readOk and not Trusted.sameObject(currentMetatable, stringMetatable) then
        Trusted.pcall(Trusted.debug.setmetatable, '', stringMetatable)
        reportTamper('string-api', 'metatable-identity')
    end
end

-- first sight of an engine-only event arriving with an invoking resource, DevMode only, never enforced
Trusted.engineEventProbe = {
    onClientResourceStart = true, onClientResourceStop = true, populationPedCreating = true,
    gameEventTriggered = true, CEventGunShot = true, CEventGunShotBulletImpact = true,
    CEventShockingExplosion = true, CEventShockingFire = true,
}
Trusted.engineEventProbeSeen = {}
Trusted.engineEventProbeCount = 0
Trusted.eventEntryGuard = function(eventName) LPH_ATTRIBUTES(PRESET(FAST))
    local citizen = nativeSnapshot.Citizen
    local members = Trusted.citizenMemberBaseline
    if Trusted.type(citizen) == 'table' and Trusted.type(members) == 'table' then
        local expected = Trusted.rawget(members, 'CreateThreadNow')
        if Trusted.type(expected) == 'function' and Trusted.rawget(citizen, 'CreateThreadNow') ~= expected then
            Trusted.rawset(citizen, 'CreateThreadNow', expected)
            reportTamper('citizen-member-shadow', 'CreateThreadNow')
        end
    end
    local stringLib = originalTableIdentities.string
    local baseline = frozenTableBaselines.string
    if Trusted.type(stringLib) == 'table' and Trusted.type(baseline) == 'table' then
        local expectedSub = Trusted.rawget(baseline, 'sub')
        if Trusted.type(expectedSub) == 'function' and Trusted.rawget(stringLib, 'sub') ~= expectedSub then
            Trusted.rawset(stringLib, 'sub', expectedSub)
            reportTamper('global-library-member', 'string.sub')
        end
        local expectedFormat = Trusted.rawget(baseline, 'format')
        if Trusted.type(expectedFormat) == 'function' and Trusted.rawget(stringLib, 'format') ~= expectedFormat then
            Trusted.rawset(stringLib, 'format', expectedFormat)
            reportTamper('global-library-member', 'string.format')
        end
    end
    if clientDevMode and Trusted.engineEventProbe[eventName] == true
        and Trusted.engineEventProbeCount < 64
    then
        local getInvokingResource = protectedDynamicFunctions.GetInvokingResource
        if Trusted.type(getInvokingResource) == 'function' then
            local invokedOk, invoker = Trusted.pcall(getInvokingResource)
            if invokedOk and invoker ~= nil and invoker ~= false then
                local key = eventName .. '|' .. Trusted.tostring(invoker)
                if not Trusted.engineEventProbeSeen[key] then
                    Trusted.engineEventProbeSeen[key] = true
                    Trusted.engineEventProbeCount = Trusted.engineEventProbeCount + 1
                    Trusted.devLog('engine event ' .. eventName .. ' carried invoking resource ' .. Trusted.tostring(invoker))
                end
            end
        end
    end
end

Trusted.droppedDetectionReports = 0
Trusted.noteDroppedDetectionReport = function(detectionType)
    local dropped = Trusted.droppedDetectionReports + 1
    Trusted.droppedDetectionReports = dropped
    if dropped == 1 or dropped % 20 == 0 then
        Trusted.devLog('detection report queue full: ' .. Trusted.tostring(dropped)
            .. ' dropped (latest ' .. Trusted.tostring(detectionType) .. ')')
    end
end

-- measure-only: the live runtime's shape, so stricter bootstrap checks can be sized before they exist
Trusted.runtimeMeasurements = {}
Trusted.measureRuntime = function() LPH_ATTRIBUTES(PRESET(FAST))
    local lines = Trusted.runtimeMeasurements
    local candidates = {
        { 'type', Trusted.type }, { 'pcall', Trusted.pcall }, { 'xpcall', Trusted.xpcall },
        { 'tonumber', Trusted.tonumber }, { 'tostring', Trusted.tostring }, { 'error', Trusted.error },
        { 'rawget', Trusted.rawget }, { 'rawset', Trusted.rawset }, { 'rawequal', Trusted.rawequal },
        { 'setmetatable', Trusted.setmetatable }, { 'getmetatable', Trusted.getmetatable },
        { 'pairs', Trusted.pairs }, { 'next', Trusted.next }, { 'ipairs', Trusted.ipairs },
        { 'string.sub', Trusted.string.sub }, { 'string.byte', Trusted.string.byte },
        { 'string.char', Trusted.string.char }, { 'string.format', Trusted.string.format },
        { 'string.find', Trusted.string.find }, { 'string.lower', Trusted.string.lower },
        { 'string.match', Trusted.string.match }, { 'string.gsub', Trusted.string.gsub },
        { 'table.concat', Trusted.table.concat }, { 'table.sort', Trusted.table.sort },
        { 'table.insert', Trusted.table.insert }, { 'table.pack', Trusted.table.pack },
        { 'table.unpack', Trusted.table.unpack }, { 'table.remove', Trusted.table.remove },
        { 'math.random', Trusted.math.random }, { 'math.floor', Trusted.math.floor },
        { 'math.min', Trusted.math.min }, { 'math.max', Trusted.math.max }, { 'math.abs', Trusted.math.abs },
        { 'json.encode', Trusted.json.encode }, { 'json.decode', Trusted.json.decode },
        { 'coroutine.running', Trusted.coroutine.running }, { 'coroutine.status', Trusted.coroutine.status },
        { 'Citizen.Wait', Trusted.Citizen.Wait }, { 'Citizen.InvokeNative', Trusted.Citizen.InvokeNative },
        { 'debug.getinfo', Trusted.debug.getinfo }, { 'debug.getupvalue', Trusted.debug.getupvalue },
    }
    local withUpvalues, checked = {}, 0
    for index = 1, #candidates do
        local entry = candidates[index]
        if Trusted.type(entry[2]) == 'function' then
            checked = checked + 1
            local infoOk, info = Trusted.pcall(Trusted.debug.getinfo, entry[2], 'u')
            if infoOk and Trusted.type(info) == 'table' and Trusted.type(info.nups) == 'number' and info.nups > 0 then
                withUpvalues[#withUpvalues + 1] = entry[1] .. '(' .. Trusted.tostring(info.nups) .. ')'
            end
        end
    end
    lines[#lines + 1] = 'runtime: ' .. Trusted.tostring(checked) .. ' primitives checked, with upvalues: '
        .. (#withUpvalues > 0 and Trusted.table.concat(withUpvalues, ',') or 'none')

    Trusted.pcall(function()
        local typeMetatables = {}
        for typeName, sample in Trusted.pairs({ number = 0, boolean = true, ['function'] = Trusted.type }) do
            local typeMtOk, typeMt = Trusted.pcall(Trusted.debug.getmetatable, sample)
            typeMetatables[#typeMetatables + 1] = typeName .. '='
                .. (typeMtOk and (typeMt == nil and 'none' or 'set') or 'unreadable')
        end
        Trusted.table.sort(typeMetatables)
        local directThread = Trusted.coroutine.running()
        local pcallOk, pcallThread = Trusted.pcall(Trusted.coroutine.running)
        lines[#lines + 1] = 'runtime: type metatables ' .. Trusted.table.concat(typeMetatables, ',')
            .. ' pcall-transparent=' .. (pcallOk and pcallThread == directThread and 'yes' or 'no')
    end)

    local snapshots = Trusted.metatableSnapshots
    local lazyIndex = snapshots and Trusted.type(snapshots.globalFields) == 'table'
        and Trusted.rawget(snapshots.globalFields, '__index') or nil
    if Trusted.type(lazyIndex) ~= 'function' then
        lines[#lines + 1] = 'runtime: lazy native loader is not a function'
    else
        local nativeEnv = nil
        for index = 1, 32 do
            local readOk, name, value = Trusted.pcall(Trusted.debug.getupvalue, lazyIndex, index)
            if not readOk or name == nil then break end
            if name == 'nativeEnv' and Trusted.type(value) == 'table' then nativeEnv = value end
        end
        if nativeEnv == nil then
            lines[#lines + 1] = 'runtime: lazy native loader has no nativeEnv upvalue'
        else
            local citizen = nativeSnapshot.Citizen
            local expectedNative2 = Trusted.type(citizen) == 'table' and Trusted.rawget(citizen, 'InvokeNative2') or nil
            local metatableOk, envMetatable = Trusted.pcall(Trusted.getmetatable, nativeEnv)
            lines[#lines + 1] = 'runtime: native loader env _in='
                .. (Trusted.rawget(nativeEnv, '_in') == Trusted.Citizen.InvokeNative and 'ok' or 'differs')
                .. ' _in2=' .. (Trusted.rawget(nativeEnv, '_in2') == expectedNative2 and 'ok' or 'differs')
                .. ' metatable=' .. (metatableOk and (envMetatable == nil and 'none' or 'set') or 'unreadable')
        end
    end

    local getHookType, setHookType = Trusted.type(Trusted.debug.gethook), Trusted.type(Trusted.debug.sethook)
    local mainHook, threadReadable = 'n/a', 'n/a'
    if getHookType == 'function' then
        local hookOk, hook = Trusted.pcall(Trusted.debug.gethook)
        mainHook = hookOk and (hook == nil and 'none' or 'set') or 'error'
        local runningOk, thread = Trusted.pcall(Trusted.coroutine.running)
        threadReadable = (runningOk and Trusted.pcall(Trusted.debug.gethook, thread)) and 'yes' or 'no'
    end
    lines[#lines + 1] = 'runtime: debug hooks gethook=' .. getHookType .. ' sethook=' .. setHookType
        .. ' main=' .. mainHook .. ' thread-readable=' .. threadReadable
end
Trusted.runtimeMeasurementsSent = false
Trusted.flushRuntimeMeasurements = function()
    if Trusted.runtimeMeasurementsSent or not clientDevMode then return end
    Trusted.runtimeMeasurementsSent = true
    for index = 1, #Trusted.runtimeMeasurements do Trusted.devLog(Trusted.runtimeMeasurements[index]) end
end
Trusted.pcall(Trusted.measureRuntime)

local WEAK_EXECUTION_ANOMALY_THRESHOLD = 3
local weakExecutionAnomalies = {}

local function noteWeakExecutionAnomaly(context, key)
    local id = context .. ':' .. key
    local count = (weakExecutionAnomalies[id] or 0) + 1
    weakExecutionAnomalies[id] = count
    if count >= WEAK_EXECUTION_ANOMALY_THRESHOLD then
        weakExecutionAnomalies[id] = nil
        if reportTamper then reportTamper('execution-anomaly-threshold', id) end
    end
end

local function clearWeakExecutionAnomaly(context, key)
    weakExecutionAnomalies[context .. ':' .. key] = nil
end

local function verifySecurityCoroutineContext(context) LPH_ATTRIBUTES(PRESET(FAST))
    if Trusted.type(Trusted.coroutine.running) ~= 'function' or
       Trusted.type(Trusted.coroutine.status) ~= 'function' then
        noteWeakExecutionAnomaly(context, 'coroutine-prerequisite')
        return false
    end

    local runningOk, runningThread, isMain = Trusted.pcall(Trusted.coroutine.running)
    if not runningOk or runningThread == nil or isMain == true then
        noteWeakExecutionAnomaly(context, 'coroutine-running')
        return false
    end

    local statusOk, status = Trusted.pcall(Trusted.coroutine.status, runningThread)
    if not statusOk or status ~= 'running' then
        noteWeakExecutionAnomaly(context, 'coroutine-status')
        return false
    end

    weakExecutionAnomalies[context .. ':' .. 'coroutine-prerequisite'] = nil
    weakExecutionAnomalies[context .. ':' .. 'coroutine-running'] = nil
    weakExecutionAnomalies[context .. ':' .. 'coroutine-status'] = nil
    return true
end

local function verifyTrustedDebugReferences()
    local repaired = false
    if Trusted.debug.getinfo ~= trustedDebugReferenceBaseline.getinfo then
        Trusted.debug.getinfo = trustedDebugReferenceBaseline.getinfo
        repaired = true
    end
    if Trusted.debug.getupvalue ~= trustedDebugReferenceBaseline.getupvalue then
        Trusted.debug.getupvalue = trustedDebugReferenceBaseline.getupvalue
        repaired = true
    end
    if Trusted.debug.setupvalue ~= trustedDebugReferenceBaseline.setupvalue then
        Trusted.debug.setupvalue = trustedDebugReferenceBaseline.setupvalue
        repaired = true
    end
    if Trusted.debug.gethook ~= trustedDebugReferenceBaseline.gethook then
        Trusted.debug.gethook = trustedDebugReferenceBaseline.gethook
        repaired = true
    end
    if Trusted.debug.sethook ~= trustedDebugReferenceBaseline.sethook then
        Trusted.debug.sethook = trustedDebugReferenceBaseline.sethook
        repaired = true
    end
    if Trusted.debug.getmetatable ~= trustedDebugReferenceBaseline.getmetatable then
        Trusted.debug.getmetatable = trustedDebugReferenceBaseline.getmetatable
        repaired = true
    end
    if Trusted.debug.setmetatable ~= trustedDebugReferenceBaseline.setmetatable then
        Trusted.debug.setmetatable = trustedDebugReferenceBaseline.setmetatable
        repaired = true
    end
    if repaired and reportTamper then reportTamper('debug-private-reference', 'identity') end
end

local function sanitizeHeartbeatField(value, maxLength, allowComma) LPH_ATTRIBUTES(PRESET(FAST))
    local ok, text = Trusted.pcall(Trusted.tostring, value)
    if not ok then text = 'unknown' end
    local disallowedPattern = allowComma and '[^%w%._:,%-%?]' or '[^%w%._:%-%?]'
    text = Trusted.string.gsub(text, disallowedPattern, '?')
    if #text > maxLength then
        text = Trusted.string.sub(text, 1, maxLength)
    end
    return text ~= '' and text or 'unknown'
end

local clientBootGeneration = Trusted.string.gsub(
    Trusted.tostring({}) .. Trusted.tostring(Trusted.coroutine.running()) .. Trusted.tostring(readClientTimer()),
    '[^%w]',
    ''
)
if #clientBootGeneration < 16 then
    clientBootGeneration = clientBootGeneration .. 'wailsclientboot'
end
if #clientBootGeneration > 64 then
    clientBootGeneration = Trusted.string.sub(clientBootGeneration, 1, 64)
end

local heartbeatTamperReason = (function()
    local canonical = {}
    local canonicalSeal = {}
    local canonicalCount = 0
    local canonicalCountMirror = 0
    local canonicalSequence = 0
    local canonicalSequenceMirror = 0
    Trusted.rawset(canonical, canonicalSeal, canonicalSeal)

    local function createCapsule(id, detectionType, reason, createdHeartbeatTick, configRevision, witness)
        local reader = (function(
            readerId,
            readerDetectionType,
            readerReason,
            readerCreatedHeartbeatTick,
            readerConfigRevision,
            readerWitness
        )
            return function()
                return readerId, readerDetectionType, readerReason, readerCreatedHeartbeatTick,
                    readerConfigRevision, readerWitness
            end
        end)(id, detectionType, reason, createdHeartbeatTick, configRevision, witness)
        return (function(
            expectedReader,
            expectedId,
            expectedDetectionType,
            expectedReason,
            expectedCreatedHeartbeatTick,
            expectedConfigRevision,
            expectedWitness
        )
            return function() LPH_ATTRIBUTES(PRESET(FAST))
                local currentId, currentDetectionType, currentReason, currentCreatedHeartbeatTick,
                    currentConfigRevision, currentWitness = reader()
                return currentId, currentDetectionType, currentReason, currentCreatedHeartbeatTick,
                    currentConfigRevision, currentWitness,
                    reader == expectedReader
                    and currentId == expectedId
                    and currentDetectionType == expectedDetectionType
                    and currentReason == expectedReason
                    and currentCreatedHeartbeatTick == expectedCreatedHeartbeatTick
                    and currentConfigRevision == expectedConfigRevision
                    and currentWitness == expectedWitness
            end
        end)(reader, id, detectionType, reason, createdHeartbeatTick, configRevision, witness)
    end

    local function readCapsule(capsule) LPH_ATTRIBUTES(PRESET(FAST))
        if Trusted.type(capsule) ~= 'function' then return nil, false end
        local ok, id, detectionType, reason, createdHeartbeatTick, configRevision, witness, intact =
            Trusted.pcall(capsule)
        local numericId = ok and Trusted.tonumber(id) or nil
        local expectedWitness = ok and Trusted.type(configRevision) == 'number'
            and Trusted.type(detectionType) == 'string' and Trusted.type(reason) == 'string'
            and Trusted.tostring(id) .. ',' .. Trusted.tostring(configRevision) .. ','
                .. detectionType .. ',' .. reason
            or nil
        local valid = ok and intact == true
            and Trusted.type(id) == 'string'
            and Trusted.string.match(id, '^%d+$') ~= nil
            and Trusted.type(numericId) == 'number'
            and numericId == Trusted.math.floor(numericId)
            and numericId >= 1 and numericId <= 1000000000000
            and Trusted.type(detectionType) == 'string'
            and detectionType == sanitizeHeartbeatField(
                detectionType, MAX_HEARTBEAT_DETECTION_TYPE_LENGTH, false
            )
            and Trusted.type(reason) == 'string'
            and reason == sanitizeHeartbeatField(
                reason, MAX_HEARTBEAT_DETECTION_REASON_LENGTH, false
            )
            and Trusted.type(createdHeartbeatTick) == 'number'
            and createdHeartbeatTick == Trusted.math.floor(createdHeartbeatTick)
            and createdHeartbeatTick >= 0
            and createdHeartbeatTick <= securityThreadPulses.heartbeat
            and Trusted.type(configRevision) == 'number'
            and configRevision == Trusted.math.floor(configRevision)
            and configRevision >= 0 and configRevision <= 1000000000000
            and witness == expectedWitness
        if not valid then return nil, false end
        return {
            id = id,
            detectionType = detectionType,
            reason = reason,
            createdHeartbeatTick = createdHeartbeatTick,
            configRevision = configRevision,
            witness = witness,
        }, true, numericId
    end

    local function viewMatches(view, expected) LPH_ATTRIBUTES(PRESET(FAST))
        if Trusted.type(view) ~= 'table' or Trusted.type(expected) ~= 'table' then return false end
        local metaOk, currentMetatable = Trusted.pcall(Trusted.debug.getmetatable, view)
        if not metaOk or currentMetatable ~= nil then return false end
        local keyCount = 0
        local allowedKeys = {
            id = true,
            detectionType = true,
            reason = true,
            createdHeartbeatTick = true,
            configRevision = true,
            witness = true,
        }
        for key in Trusted.next, view do
            if allowedKeys[key] ~= true then return false end
            keyCount = keyCount + 1
        end
        return keyCount == 6
            and Trusted.rawget(view, 'id') == expected.id
            and Trusted.rawget(view, 'detectionType') == expected.detectionType
            and Trusted.rawget(view, 'reason') == expected.reason
            and Trusted.rawget(view, 'createdHeartbeatTick') == expected.createdHeartbeatTick
            and Trusted.rawget(view, 'configRevision') == expected.configRevision
            and Trusted.rawget(view, 'witness') == expected.witness
    end

    local function cloneView(entry)
        return {
            id = entry.id,
            detectionType = entry.detectionType,
            reason = entry.reason,
            createdHeartbeatTick = entry.createdHeartbeatTick,
            configRevision = entry.configRevision,
            witness = entry.witness,
        }
    end

    return function(operation, value) LPH_ATTRIBUTES(PRESET(FAST))
        if operation ~= true
            and operation ~= 'append'
            and operation ~= 'remove'
            and operation ~= 'find'
            and operation ~= 'witness'
        then
            local finding = securityThreadPulses.latchedHardTamperFinding or latchedTamperFindings[1]
            if finding == nil then return '-' end
            return sanitizeHeartbeatField(finding, MAX_HEARTBEAT_TAMPER_REASON_LENGTH, true)
        end

        if operation == 'append' then
            local runningThread = Trusted.coroutine.running and Trusted.coroutine.running() or nil
            if not runningThread or Trusted.WailsCoroutines[runningThread] ~= true then
                if reportTamper then reportTamper('execution-context', 'detection-report-append') end
                return nil
            end
            if Trusted.type(value) ~= 'table'
                or canonicalCount ~= canonicalCountMirror
                or canonicalSequence ~= canonicalSequenceMirror
                or canonicalCount >= MAX_PENDING_DETECTION_REPORTS
                or canonicalSequence >= 1000000000000
            then
                if reportTamper and (
                    canonicalCount ~= canonicalCountMirror
                    or canonicalSequence ~= canonicalSequenceMirror
                    or canonicalSequence >= 1000000000000
                )
                then
                    local detail = canonicalSequence >= 1000000000000
                        and 'detection-report-sequence-exhausted'
                        or 'detection-report-ledger-scalar'
                    reportTamper('wails-private-state-leak', detail)
                end
                return nil
            end
            canonicalSequence = canonicalSequence + 1
            canonicalSequenceMirror = canonicalSequence
            local reportId = Trusted.tostring(canonicalSequence)
            local typeText = Trusted.rawget(value, 'detectionType')
            local reasonText = Trusted.rawget(value, 'reason')
            local createdHeartbeatTick = Trusted.rawget(value, 'createdHeartbeatTick')
            local configRevision = Trusted.rawget(value, 'configRevision')
            local witness = reportId .. ',' .. Trusted.tostring(configRevision)
                .. ',' .. Trusted.tostring(typeText) .. ',' .. Trusted.tostring(reasonText)
            local capsule = createCapsule(
                reportId, typeText, reasonText, createdHeartbeatTick, configRevision, witness
            )
            local snapshot, intact = readCapsule(capsule)
            if intact ~= true or snapshot == nil then return nil end
            Trusted.rawset(canonical, reportId, capsule)
            Trusted.rawset(canonical, capsule, reportId)
            canonicalCount = canonicalCount + 1
            canonicalCountMirror = canonicalCount
            local publicView = cloneView(snapshot)
            Trusted.rawset(pendingDetectionReports, #pendingDetectionReports + 1, publicView)
            Trusted.rawset(pendingDetectionReportSet, reportId, publicView)
            return reportId
        end

        if operation == 'remove' then
            if Trusted.type(value) ~= 'table'
                or Trusted.rawget(value, 'token') ~= sessionToken
                or Trusted.type(isAuthoritativeServerEvent) ~= 'function'
                or not isAuthoritativeServerEvent('detection-report-remove')
            then
                return false
            end
            local reportId = Trusted.rawget(value, 'reportId')
            if Trusted.type(reportId) ~= 'string' then return false end
            local capsule = Trusted.rawget(canonical, reportId)
            local snapshot, intact = readCapsule(capsule)
            if intact ~= true or snapshot == nil or snapshot.id ~= reportId
                or Trusted.rawget(canonical, capsule) ~= reportId
            then
                return false
            end
            Trusted.rawset(canonical, reportId, nil)
            Trusted.rawset(canonical, capsule, nil)
            canonicalCount = Trusted.math.max(0, canonicalCount - 1)
            canonicalCountMirror = canonicalCount
            Trusted.rawset(pendingDetectionReportSet, reportId, nil)
            for index = #pendingDetectionReports, 1, -1 do
                local publicView = Trusted.rawget(pendingDetectionReports, index)
                if Trusted.type(publicView) == 'table'
                    and Trusted.rawget(publicView, 'id') == reportId
                then
                    Trusted.table.remove(pendingDetectionReports, index)
                    break
                end
            end
            return true
        end

        if operation == 'find' then
            if Trusted.type(value) ~= 'table' then return nil end
            local expectedType = Trusted.rawget(value, 'detectionType')
            local expectedReason = Trusted.rawget(value, 'reason')
            for key, capsule in Trusted.next, canonical do
                if Trusted.type(key) == 'string' then
                    local snapshot, intact = readCapsule(capsule)
                    if intact == true and snapshot
                        and snapshot.detectionType == expectedType
                        and snapshot.reason == expectedReason
                    then
                        return snapshot.id
                    end
                end
            end
            return nil
        end

        if operation == 'witness' then
            local heartbeatTick = Trusted.type(value) == 'number' and value or 0
            local oldestId = nil
            local oldestWitness = '-'
            for key, capsule in Trusted.next, canonical do
                if Trusted.type(key) == 'string' then
                    local snapshot, intact, numericId = readCapsule(capsule)
                    if intact == true and snapshot
                        and heartbeatTick - snapshot.createdHeartbeatTick >= 2
                        and (oldestId == nil or numericId < oldestId)
                    then
                        oldestId = numericId
                        oldestWitness = snapshot.witness
                    end
                end
            end
            return oldestWitness
        end

        local repaired = false
        local containers = { pendingDetectionReports, pendingDetectionReportSet, canonical }
        for index = 1, #containers do
            local metaOk, currentMetatable = Trusted.pcall(Trusted.debug.getmetatable, containers[index])
            if not metaOk or currentMetatable ~= nil then
                Trusted.pcall(Trusted.debug.setmetatable, containers[index], nil)
                repaired = true
            end
        end
        if Trusted.rawget(canonical, canonicalSeal) ~= canonicalSeal then
            Trusted.rawset(canonical, canonicalSeal, canonicalSeal)
            repaired = true
        end

        local candidates = {}
        local duplicateIds = {}
        for key, reverseId in Trusted.next, canonical do
            if Trusted.type(key) == 'function' then
                local snapshot, intact = readCapsule(key)
                if intact == true and snapshot and reverseId == snapshot.id then
                    if candidates[snapshot.id] and candidates[snapshot.id] ~= key then
                        duplicateIds[snapshot.id] = true
                    else
                        candidates[snapshot.id] = key
                    end
                else
                    repaired = true
                end
            end
        end
        for key, capsule in Trusted.next, canonical do
            if key ~= canonicalSeal and Trusted.type(key) == 'string' then
                local snapshot, intact = readCapsule(capsule)
                if intact == true and snapshot and snapshot.id == key then
                    if candidates[key] and candidates[key] ~= capsule then
                        duplicateIds[key] = true
                    else
                        candidates[key] = capsule
                    end
                else
                    repaired = true
                end
            elseif key ~= canonicalSeal and Trusted.type(key) ~= 'function' then
                repaired = true
            end
        end

        local validEntries = {}
        local validIds = {}
        local highestId = 0
        for id, capsule in Trusted.next, candidates do
            local snapshot, intact, numericId = readCapsule(capsule)
            if duplicateIds[id] ~= true and intact == true and snapshot
                and #validEntries < MAX_PENDING_DETECTION_REPORTS
            then
                local insertionIndex = #validEntries + 1
                while insertionIndex > 1
                    and validEntries[insertionIndex - 1].numericId > numericId
                do
                    validEntries[insertionIndex] = validEntries[insertionIndex - 1]
                    insertionIndex = insertionIndex - 1
                end
                validEntries[insertionIndex] = { capsule = capsule, view = snapshot, numericId = numericId }
                validIds[id] = snapshot
                highestId = Trusted.math.max(highestId, numericId)
            else
                repaired = true
            end
        end

        local sequenceValid = Trusted.type(canonicalSequence) == 'number'
            and canonicalSequence == Trusted.math.floor(canonicalSequence)
            and canonicalSequence >= highestId and canonicalSequence <= 1000000000000
        local sequenceMirrorValid = Trusted.type(canonicalSequenceMirror) == 'number'
            and canonicalSequenceMirror == Trusted.math.floor(canonicalSequenceMirror)
            and canonicalSequenceMirror >= highestId and canonicalSequenceMirror <= 1000000000000
        if not sequenceValid or not sequenceMirrorValid
            or canonicalSequence ~= canonicalSequenceMirror
        then
            canonicalSequence = Trusted.math.max(
                highestId,
                sequenceValid and canonicalSequence or 0,
                sequenceMirrorValid and canonicalSequenceMirror or 0
            )
            canonicalSequenceMirror = canonicalSequence
            repaired = true
        end
        if canonicalCount ~= #validEntries or canonicalCountMirror ~= #validEntries then
            canonicalCount = #validEntries
            canonicalCountMirror = canonicalCount
            repaired = true
        end

        local queueKeyCount = 0
        for key, currentView in Trusted.next, pendingDetectionReports do
            queueKeyCount = queueKeyCount + 1
            local expected = Trusted.type(key) == 'number' and validEntries[key] or nil
            if not expected or not viewMatches(currentView, expected.view) then repaired = true end
        end
        if queueKeyCount ~= #validEntries then repaired = true end
        local setKeyCount = 0
        for id, currentView in Trusted.next, pendingDetectionReportSet do
            setKeyCount = setKeyCount + 1
            local expected = validIds[id]
            if not expected or not viewMatches(currentView, expected) then repaired = true end
        end
        if setKeyCount ~= #validEntries then repaired = true end

        for key in Trusted.next, pendingDetectionReports do
            Trusted.rawset(pendingDetectionReports, key, nil)
        end
        for key in Trusted.next, pendingDetectionReportSet do
            Trusted.rawset(pendingDetectionReportSet, key, nil)
        end
        for key in Trusted.next, canonical do
            if key ~= canonicalSeal then Trusted.rawset(canonical, key, nil) end
        end
        for index = 1, #validEntries do
            local item = validEntries[index]
            local currentView = cloneView(item.view)
            Trusted.rawset(pendingDetectionReports, index, currentView)
            Trusted.rawset(pendingDetectionReportSet, item.view.id, currentView)
            Trusted.rawset(canonical, item.view.id, item.capsule)
            Trusted.rawset(canonical, item.capsule, item.view.id)
        end

        if repaired and reportTamper then
            reportTamper('wails-private-state-leak', 'detection-report-queue')
        end
        return #validEntries
    end
end)()

local function notePendingDetectionReport(detectionType, reason)
    heartbeatTamperReason(true)
    local typeText = sanitizeHeartbeatField(detectionType or 'unknown', MAX_HEARTBEAT_DETECTION_TYPE_LENGTH, false)
    local reasonText = sanitizeHeartbeatField(reason or '', MAX_HEARTBEAT_DETECTION_REASON_LENGTH, false)

    local existingReportId = heartbeatTamperReason('find', {
        detectionType = typeText,
        reason = reasonText,
    })
    if existingReportId then return existingReportId, false end

    if #pendingDetectionReports >= MAX_PENDING_DETECTION_REPORTS then
        Trusted.noteDroppedDetectionReport(detectionType)
        return nil, false
    end

    local reportId = heartbeatTamperReason('append', {
        detectionType = typeText,
        reason = reasonText,
        createdHeartbeatTick = securityThreadPulses.heartbeat,
        configRevision = detectionConfigRevision,
    })
    if not reportId then return nil, false end
    heartbeatTamperReason(true)
    return reportId, true
end

local function clearPendingDetectionReport(token, reportId)
    heartbeatTamperReason(true)
    if Trusted.type(reportId) ~= 'string' or not pendingDetectionReportSet[reportId] then return false end
    if heartbeatTamperReason('remove', { token = token, reportId = reportId }) ~= true then return false end
    heartbeatTamperReason(true)
    return true
end

local function heartbeatDetectionReportWitness()
    heartbeatTamperReason(true)
    local reportPending = #pendingDetectionReports > 0
    if detectionReportAlreadySent ~= reportPending
        or trustedDetectionReportAlreadySent ~= reportPending
    then
        detectionReportAlreadySent = reportPending
        trustedDetectionReportAlreadySent = reportPending
        if reportTamper then reportTamper('detection-report-state', 'heartbeat-latch-invariant') end
    end
    return heartbeatTamperReason('witness', securityThreadPulses.heartbeat)
end
if preexistingWailsValue ~= nil then
    queueLiveStateDevLog('warn', 'bootstrap cleared pre-existing Wails global')
    if Trusted.ENFORCE_PREEXISTING_WAILS_KICK then
        Trusted.pcall(trustedTriggerServerEvent, 'wails:bootstrapCompromised', 'preexisting-wails-global')
        return
    end
end

local function clearCurrentDebugHook(context)
    local getHookType = Trusted.type(Trusted.debug.gethook)
    local setHookType = Trusted.type(Trusted.debug.sethook)
    if getHookType == 'nil' and setHookType == 'nil' then
        return true
    end
    if getHookType ~= 'function' or setHookType ~= 'function' then
        if reportTamper then reportTamper('debug-hook-api', context .. ':missing') end
        return false
    end
    local hookOk, hook = Trusted.pcall(Trusted.debug.gethook)
    if not hookOk then
        if reportTamper then reportTamper('debug-hook-api', context .. ':get-failed') end
        return false
    end
    if hook ~= nil then
        local clearOk = Trusted.pcall(Trusted.debug.sethook)
        local verifyOk, remainingHook = Trusted.pcall(Trusted.debug.gethook)
        if reportTamper then
            reportTamper(
                clearOk and verifyOk and remainingHook == nil and 'debug-hook' or 'debug-hook-api',
                clearOk and verifyOk and remainingHook == nil and context or (context .. ':clear-failed')
            )
        end
        return clearOk and verifyOk and remainingHook == nil
    end
    return true
end

local CHUNK_ENVIRONMENT_HOOK_CHECK_INTERVAL_MS = 1000
-- VM(NONE): inspects its own closure
local chunkEnvironmentGuard = function() LPH_ATTRIBUTES(VM(NONE))
    local hookCheckTicks = 0
    local hookCheckEveryTicks = Trusted.math.floor(CHUNK_ENVIRONMENT_HOOK_CHECK_INTERVAL_MS / 250)
    while true do
        if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end
        Trusted.Citizen.Wait(250)
        if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin('chunkEnvironmentGuard') end
        hookCheckTicks = hookCheckTicks + 1
        local guardPass = true
        if hookCheckTicks >= hookCheckEveryTicks then
            hookCheckTicks = 0
            guardPass = clearCurrentDebugHook('chunk-environment')
                and verifySecurityCoroutineContext('chunk-environment')
        end
        if _ENV ~= trustedChunkEnvironment then
            _ENV = trustedChunkEnvironment
            Trusted.pcall(reportTamper, 'chunk-environment-upvalue', '_ENV')
            Trusted.pcall(
                trustedTriggerServerEvent,
                'wails:nativeTampered',
                'aggregate',
                'chunk-environment-upvalue:_ENV'
            )
        end
        if guardPass then
            securityThreadPulses.chunkEnvironment = securityThreadPulses.chunkEnvironment + 1
        end
    end
end
Trusted.pcall(threadRuntime.create, chunkEnvironmentGuard)

local function flushTamperReport()
    if #pendingTamperFindings == 0 or Trusted.type(trustedTriggerServerEvent) ~= 'function' then return end
    for index = 2, #pendingTamperFindings do
        local value = pendingTamperFindings[index]
        local cursor = index - 1
        while cursor >= 1 and pendingTamperFindings[cursor] > value do
            pendingTamperFindings[cursor + 1] = pendingTamperFindings[cursor]
            cursor = cursor - 1
        end
        pendingTamperFindings[cursor + 1] = value
    end
    local summary = Trusted.table.concat(pendingTamperFindings, ',')
    if #summary > 220 then summary = Trusted.string.sub(summary, 1, 220) end
    pendingTamperFindings = {}
    pendingTamperSet = {}
    Trusted.pcall(trustedTriggerServerEvent, 'wails:nativeTampered', 'aggregate', summary)
end

local WAILS_METATABLE_LOCK = 'Wails:locked'
local trustedWailsNewIndex = nativeSnapshot.rawset
local wailsMetatable = {
    __newindex = trustedWailsNewIndex,
    __metatable = WAILS_METATABLE_LOCK,
}
local trustedWailsMetatableFields = {
    __newindex = trustedWailsNewIndex,
    __metatable = WAILS_METATABLE_LOCK,
}
local trustedWailsTable = Wails
setmetatable(trustedWailsTable, wailsMetatable)
local nativeProxyMetatable = {
    __index = function(_, key) return publicNativeBacking[key] end,
    __newindex = function() end,
    __metatable = false,
    __pairs = function() return readonlyPublicNativePairs(publicNativeBacking) end,
}
local trustedNativeProxyMetatableFields = {
    __index = nativeProxyMetatable.__index,
    __newindex = nativeProxyMetatable.__newindex,
    __metatable = nativeProxyMetatable.__metatable,
    __pairs = nativeProxyMetatable.__pairs,
}
trustedWailsTable.Native = setmetatable({}, nativeProxyMetatable)

local Native = trustedWailsTable.Native
local NATIVE_SLOT_GUARD_INTERVAL_MS = 10000
Trusted.WATCHDOG_SWEEP_PERIOD_MS = 10000
Trusted.WATCHDOG_BOOT_STEP_MS = 250
Trusted.WATCHDOG_BOOT_WINDOWS = 5
local trustedBanPlayer = nil
local trustedTransport = nil
local trustedIsEnabled = nil
local trustedFunctions = nil
local trustedDetectionConfigView = nil
local trustedTransportMetatable = nil
local trustedTransportMetatableFields = nil
local trustedDetectionConfigMetatable = nil
local trustedDetectionConfigMetatableFields = nil
local trustedDetectionConfigPublicBacking = nil
local trustedDetectionConfigPublicBaseline = nil
local verifyTrustedPublicClosures = nil
local protectedGlobalFunctions = {
    'TriggerServerEvent', 'RegisterNetEvent', 'AddEventHandler', 'RegisterNUICallback',
    'SendNUIMessage', 'CreateThread', 'Wait', 'pcall', 'rawget', 'rawset', 'setmetatable',
    'getmetatable', 'type', 'tostring', 'pairs', 'next', 'ipairs',
    'assert', 'collectgarbage', 'dofile', 'error', 'load', 'loadfile', 'print', 'rawequal',
    'rawlen', 'select', 'tonumber', 'require', 'xpcall', 'unpack', 'loadstring', 'module',
    'joaat', 'dostring', 'getallocator', 'getregistry', 'newproxy', 'version', 'warn',
    'DuplicateFunctionReference', 'DeleteFunctionReference', 'CreateThreadOld',
    'clock', 'date', 'difftime', 'execute', 'exit', 'getenv', 'remove', 'rename', 'setlocale',
    'time', 'tmpname', 'open', 'close', 'flush', 'input', 'lines', 'output', 'popen', 'read',
    'tmpfile', 'write', 'byte', 'char', 'dump', 'find', 'format', 'gmatch', 'gsub', 'len',
    'lower', 'match', 'rep', 'reverse', 'sub', 'upper', 'pack', 'packsize', 'concat', 'insert',
    'move', 'sort', 'abs', 'acos', 'asin', 'atan', 'ceil', 'cos', 'deg', 'exp', 'floor',
    'fmod', 'frexp', 'ldexp', 'log', 'log10', 'max', 'min', 'modf', 'rad', 'random',
    'randomseed', 'sin', 'sqrt', 'tan', 'create', 'resume', 'running', 'status', 'wrap',
    'yield', 'isequal', 'deepcopy', 'encode', 'decode', 'null', 'array', 'object', 'rawencode',
    'rawdecode',
}

local protectedGlobalFunctionSet = {}
for i = 1, #protectedGlobalFunctions do
    protectedGlobalFunctionSet[protectedGlobalFunctions[i]] = true
end
for name, value in Trusted.next, nativeSnapshot do
    if Trusted.type(name) == 'string'
        and Trusted.type(value) == 'function'
        and Trusted.rawget(globalEnvironment, name) == value
        and not protectedGlobalFunctionSet[name]
    then
        protectedGlobalFunctionSet[name] = true
        protectedGlobalFunctions[#protectedGlobalFunctions + 1] = name
    end
end

local function repairProtectedMetatable(object, expectedMetatable, expectedFields, context) LPH_ATTRIBUTES(PRESET(FAST))
    if Trusted.type(expectedMetatable) ~= 'table'
        or Trusted.type(expectedFields) ~= 'table'
        or Trusted.type(Trusted.debug.getmetatable) ~= 'function'
        or Trusted.type(Trusted.debug.setmetatable) ~= 'function'
    then
        return
    end

    local mtOk, currentMetatable
    if Trusted.metatableIntrospectionTrusted then
        mtOk, currentMetatable = Trusted.pcall(Trusted.debug.getmetatable, object)
    end
    if mtOk and Trusted.metatableIntrospectionTrusted and currentMetatable ~= expectedMetatable then
        local repaired = Trusted.pcall(Trusted.debug.setmetatable, object, expectedMetatable)
        if reportTamper then
            reportTamper(context, repaired and 'identity' or 'repair-failed')
        end
        return
    end

    for key in Trusted.next, expectedMetatable do
        if expectedFields[key] == nil then
            Trusted.rawset(expectedMetatable, key, nil)
            if reportTamper then reportTamper(context, 'extra:' .. Trusted.keyText(key)) end
        end
    end
    for key, expected in Trusted.next, expectedFields do
        if Trusted.rawget(expectedMetatable, key) ~= expected then
            Trusted.rawset(expectedMetatable, key, expected)
            if reportTamper then reportTamper(context, 'field:' .. Trusted.tostring(key)) end
        end
    end
end

threadRuntime.create(function() LPH_ATTRIBUTES(PRESET(FAST))
    local INTEGRITY_WINDOW_STEPS = 8
    local INTEGRITY_PHASES = INTEGRITY_WINDOW_STEPS
        * Trusted.math.floor(Trusted.WATCHDOG_SWEEP_PERIOD_MS / NATIVE_SLOT_GUARD_INTERVAL_MS)
    local integrityInterval = Trusted.math.floor(Trusted.WATCHDOG_SWEEP_PERIOD_MS / INTEGRITY_PHASES)
    local integrityWait = Trusted.WATCHDOG_BOOT_STEP_MS
    local integrityBootTicks = INTEGRITY_WINDOW_STEPS * Trusted.WATCHDOG_BOOT_WINDOWS
    local integrityPhase = 0
    local integrityWindowOk = true
    local integrityEmptySet = {}
    local publicBaselineKeys, publicBaselineKeyCount = {}, 0
    local publicBackingKeys, publicBackingKeyCount = {}, 0
    while true do
        if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end
        Trusted.Citizen.Wait(integrityWait)
        if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin('globalIntegrityWatchdog') end
        if integrityBootTicks > 0 then
            integrityBootTicks = integrityBootTicks - 1
            if integrityBootTicks == 0 then integrityWait = integrityInterval end
        end
        local phase = integrityPhase
        integrityPhase = (integrityPhase + 1) % INTEGRITY_PHASES
        local step = phase % INTEGRITY_WINDOW_STEPS
        local watchdogContextOk = false
        local integrityOk, integrityError = Trusted.pcall(function()
        local sweepRawget, sweepRawset, sweepNext = Trusted.rawget, Trusted.rawset, Trusted.next
        local sweepTostring = Trusted.tostring
        local sweepSame, sweepKeyText = Trusted.sameObject, Trusted.keyText
        local sweepGlobalOverrides = Trusted.PublicSurface.globalOverrides
        local sweepMetatableSnapshots = Trusted.metatableSnapshots
        local sweepGlobalMetatable = sweepMetatableSnapshots.globalMetatable
        if step == 0 then
            if sweepGlobalMetatable then
                local sweepGlobalFields = sweepMetatableSnapshots.globalFields
                local globalMtOk, currentGlobalMetatable
                if Trusted.metatableIntrospectionTrusted then
                    globalMtOk, currentGlobalMetatable = Trusted.pcall(Trusted.debug.getmetatable, globalEnvironment)
                end
                if globalMtOk and Trusted.metatableIntrospectionTrusted
                    and currentGlobalMetatable ~= sweepGlobalMetatable
                then
                    Trusted.pcall(Trusted.debug.setmetatable, globalEnvironment, sweepGlobalMetatable)
                    if reportTamper then reportTamper('global-environment-metatable', 'identity') end
                else
                    for key in sweepNext, sweepGlobalMetatable do
                        if sweepGlobalFields[key] == nil then
                            sweepRawset(sweepGlobalMetatable, key, nil)
                            if reportTamper then reportTamper('global-environment-metatable', sweepKeyText(key)) end
                        end
                    end
                    for key, expected in sweepNext, sweepGlobalFields do
                        if sweepRawget(sweepGlobalMetatable, key) ~= expected then
                            sweepRawset(sweepGlobalMetatable, key, expected)
                            if reportTamper then reportTamper('global-environment-metatable', sweepTostring(key)) end
                        end
                    end
                end
            end
            if not sweepSame(sweepRawget(globalEnvironment, '_G'), globalEnvironment) then
                sweepRawset(globalEnvironment, '_G', globalEnvironment)
                if reportTamper then reportTamper('global-environment-slot', '_G') end
            end
            if sweepRawget(globalEnvironment, 'VERSION') ~= trustedVersionGlobal then
                sweepRawset(globalEnvironment, 'VERSION', trustedVersionGlobal)
                if reportTamper then reportTamper('global-environment-slot', 'VERSION') end
            end
            if sweepRawget(globalEnvironment, 'Wails') ~= nil then
                sweepRawset(globalEnvironment, 'Wails', nil)
                if reportTamper then reportTamper('global-environment-slot', 'Wails') end
            end
            if sweepRawget(trustedWailsTable, 'SessionToken') ~= nil then
                sweepRawset(trustedWailsTable, 'SessionToken', nil)
                if reportTamper then reportTamper('wails-private-state-leak', 'SessionToken') end
            end
            repairProtectedMetatable(
                Native,
                nativeProxyMetatable,
                trustedNativeProxyMetatableFields,
                'native-proxy-metatable'
            )
        end
        if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin('integrity:publicNative') end
        if phase == 0 then
            publicBaselineKeyCount = 0
            for name in sweepNext, publicNativeBaseline do
                publicBaselineKeyCount = publicBaselineKeyCount + 1
                publicBaselineKeys[publicBaselineKeyCount] = name
            end
            publicBackingKeyCount = 0
            for name in sweepNext, publicNativeBacking do
                publicBackingKeyCount = publicBackingKeyCount + 1
                publicBackingKeys[publicBackingKeyCount] = name
            end
        end
        local baselineCount = publicBaselineKeyCount
        local baselineFirst = baselineCount <= 0 and 1 or Trusted.math.floor(baselineCount * phase / INTEGRITY_PHASES) + 1
        local baselineLast = baselineCount <= 0 and 0 or Trusted.math.floor(baselineCount * (phase + 1) / INTEGRITY_PHASES)
        for keyIndex = baselineFirst, baselineLast do
            local name = publicBaselineKeys[keyIndex]
            local expected = name ~= nil and sweepRawget(publicNativeBaseline, name) or nil
            if expected ~= nil and sweepRawget(publicNativeBacking, name) ~= expected then
                sweepRawset(publicNativeBacking, name, expected)
                if reportTamper then reportTamper('public-native-backing', sweepTostring(name)) end
            end
        end
        local backingCount = publicBackingKeyCount
        local backingFirst = backingCount <= 0 and 1 or Trusted.math.floor(backingCount * phase / INTEGRITY_PHASES) + 1
        local backingLast = backingCount <= 0 and 0 or Trusted.math.floor(backingCount * (phase + 1) / INTEGRITY_PHASES)
        for keyIndex = backingFirst, backingLast do
            local name = publicBackingKeys[keyIndex]
            if name ~= nil and sweepRawget(publicNativeBacking, name) ~= nil
                and sweepRawget(publicNativeBaseline, name) == nil
            then
                sweepRawset(publicNativeBacking, name, nil)
                if reportTamper then reportTamper('public-native-extra', sweepTostring(name)) end
            end
        end
        if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end
        if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin('integrity:globalFunctions') end
        local globalCount = #protectedGlobalFunctions
        local globalFirst = globalCount <= 0 and 1 or Trusted.math.floor(globalCount * phase / INTEGRITY_PHASES) + 1
        local globalLast = globalCount <= 0 and 0 or Trusted.math.floor(globalCount * (phase + 1) / INTEGRITY_PHASES)
        for globalIndex = globalFirst, globalLast do
            local name = protectedGlobalFunctions[globalIndex]
            local trusted = sweepGlobalOverrides[name] or nativeSnapshot[name]
            if trusted and sweepRawget(globalEnvironment, name) ~= trusted then
                sweepRawset(globalEnvironment, name, trusted)
                if reportTamper then reportTamper('global-native-slot', name) end
            end
        end
        if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end
        if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin('integrity:dynamicNames') end
        local dynamicCount = #PROTECTED_DYNAMIC_FUNCTION_NAMES
        local dynamicFirst = dynamicCount <= 0 and 1 or Trusted.math.floor(dynamicCount * phase / INTEGRITY_PHASES) + 1
        local dynamicLast = dynamicCount <= 0 and 0 or Trusted.math.floor(dynamicCount * (phase + 1) / INTEGRITY_PHASES)
        for dynamicIndex = dynamicFirst, dynamicLast do
            local name = PROTECTED_DYNAMIC_FUNCTION_NAMES[dynamicIndex]
            local privateExpected = nativeSnapshot[name]
            if privateExpected and protectedDynamicFunctions[name] ~= privateExpected then
                protectedDynamicFunctions[name] = privateExpected
                if reportTamper then reportTamper('dynamic-native-slot', 'private:' .. name) end
            end
            local trusted = sweepGlobalOverrides[name] or privateExpected
            if trusted and sweepRawget(globalEnvironment, name) ~= trusted then
                sweepRawset(globalEnvironment, name, trusted)
                if reportTamper then reportTamper('dynamic-native-slot', name) end
            end
        end
        if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end
        if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin('integrity:tableIdentities') end
        local tableIdentitySweep = phase == 0 and originalTableIdentities or integrityEmptySet
        for tableName, original in sweepNext, tableIdentitySweep do
            if not sweepSame(sweepRawget(globalEnvironment, tableName), original) then
                sweepRawset(globalEnvironment, tableName, original)
                if reportTamper then reportTamper('global-library-slot', tableName) end
            end
        end
        if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end
        if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin('integrity:deepFreeze') end
        local freezeCount = #DEEP_FREEZE_TABLE_NAMES
        local freezeFirst = freezeCount <= 0 and 1 or Trusted.math.floor(freezeCount * phase / INTEGRITY_PHASES) + 1
        local freezeLast = freezeCount <= 0 and 0 or Trusted.math.floor(freezeCount * (phase + 1) / INTEGRITY_PHASES)
        for freezeIndex = freezeFirst, freezeLast do
            local tableName = DEEP_FREEZE_TABLE_NAMES[freezeIndex]
            local original = originalTableIdentities[tableName]
            local backing = frozenTableBackings[tableName]
            local baseline = frozenTableBaselines[tableName]
            local proxy = frozenTableProxies[tableName]
            if original and not sweepSame(sweepRawget(globalEnvironment, tableName), original) then
                sweepRawset(globalEnvironment, tableName, original)
                if reportTamper then reportTamper('global-library-slot', tableName) end
            end
            if original and backing and baseline then
                for member, trustedValue in sweepNext, baseline do
                    if sweepRawget(original, member) ~= trustedValue then
                        sweepRawset(original, member, trustedValue)
                        if reportTamper then reportTamper('global-library-member', tableName .. '.' .. sweepTostring(member)) end
                    end
                    if sweepRawget(backing, member) ~= trustedValue then
                        sweepRawset(backing, member, trustedValue)
                        if reportTamper then reportTamper('library-public-backing', tableName .. '.' .. sweepTostring(member)) end
                    end
                end
                for member in sweepNext, original do
                    if sweepRawget(baseline, member) == nil then
                        sweepRawset(original, member, nil)
                        if reportTamper then reportTamper('global-library-extra', tableName .. '.' .. sweepKeyText(member)) end
                    end
                end
                for member in sweepNext, backing do
                    if sweepRawget(baseline, member) == nil then
                        sweepRawset(backing, member, nil)
                        if reportTamper then reportTamper('library-public-extra', tableName .. '.' .. sweepKeyText(member)) end
                    end
                end
            end
            if proxy then
                repairProtectedMetatable(
                    proxy,
                    frozenTableMetatables[tableName],
                    frozenTableMetatableFields[tableName],
                    'library-proxy-metatable:' .. tableName
                )
                for member in sweepNext, proxy do
                    sweepRawset(proxy, member, nil)
                    if reportTamper then reportTamper('library-shadow', tableName .. '.' .. sweepKeyText(member)) end
                end
            end
        end
        if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end
        if step == 1 then
            if Trusted.metatableSnapshots.stringMetatable then
                repairProtectedMetatable(
                    '',
                    Trusted.metatableSnapshots.stringMetatable,
                    Trusted.metatableSnapshots.stringFields,
                    'string-metatable'
                )
            end
            if sweepRawget(trustedWailsTable, 'Native') ~= Native then
                sweepRawset(trustedWailsTable, 'Native', Native)
                if reportTamper then reportTamper('wails-native-slot', 'Native') end
            end
            for name in sweepNext, Native do
                sweepRawset(Native, name, nil)
                if reportTamper then reportTamper('native-shadow', sweepTostring(name)) end
            end
            local expectedBanPlayer = trustedBanPlayer
            if trustedDebugReferenceBaseline.banPlayerAuthorityA ~= nil then
                local authorityA = trustedDebugReferenceBaseline.banPlayerAuthorityA
                local authorityB = trustedDebugReferenceBaseline.banPlayerAuthorityB
                local authorityC = trustedDebugReferenceBaseline.banPlayerAuthorityC
                local authorityD = trustedDebugReferenceBaseline.banPlayerAuthorityD
                local authorityE = trustedDebugReferenceBaseline.banPlayerAuthorityE
                local bestCandidate, bestVotes
                if authorityA == authorityB and authorityA == authorityC
                    and authorityA == authorityD and authorityA == authorityE
                then
                    bestCandidate, bestVotes = authorityA, 5
                else
                    local votesA = (authorityA == authorityA and 1 or 0) + (authorityB == authorityA and 1 or 0)
                        + (authorityC == authorityA and 1 or 0) + (authorityD == authorityA and 1 or 0)
                        + (authorityE == authorityA and 1 or 0)
                    local votesB = (authorityA == authorityB and 1 or 0) + (authorityB == authorityB and 1 or 0)
                        + (authorityC == authorityB and 1 or 0) + (authorityD == authorityB and 1 or 0)
                        + (authorityE == authorityB and 1 or 0)
                    local votesC = (authorityA == authorityC and 1 or 0) + (authorityB == authorityC and 1 or 0)
                        + (authorityC == authorityC and 1 or 0) + (authorityD == authorityC and 1 or 0)
                        + (authorityE == authorityC and 1 or 0)
                    local votesD = (authorityA == authorityD and 1 or 0) + (authorityB == authorityD and 1 or 0)
                        + (authorityC == authorityD and 1 or 0) + (authorityD == authorityD and 1 or 0)
                        + (authorityE == authorityD and 1 or 0)
                    local votesE = (authorityA == authorityE and 1 or 0) + (authorityB == authorityE and 1 or 0)
                        + (authorityC == authorityE and 1 or 0) + (authorityD == authorityE and 1 or 0)
                        + (authorityE == authorityE and 1 or 0)
                    bestCandidate, bestVotes = authorityA, votesA
                    if votesB > bestVotes then bestCandidate, bestVotes = authorityB, votesB end
                    if votesC > bestVotes then bestCandidate, bestVotes = authorityC, votesC end
                    if votesD > bestVotes then bestCandidate, bestVotes = authorityD, votesD end
                    if votesE > bestVotes then bestCandidate, bestVotes = authorityE, votesE end
                end
                expectedBanPlayer = bestCandidate
                if bestVotes < 3 and reportTamper then
                    reportTamper('wails-private-state-leak', 'ban-player-authority-majority')
                end
                if trustedDebugReferenceBaseline.banPlayerAuthorityA ~= expectedBanPlayer
                    or trustedDebugReferenceBaseline.banPlayerAuthorityB ~= expectedBanPlayer
                    or trustedDebugReferenceBaseline.banPlayerAuthorityC ~= expectedBanPlayer
                    or trustedDebugReferenceBaseline.banPlayerAuthorityD ~= expectedBanPlayer
                    or trustedDebugReferenceBaseline.banPlayerAuthorityE ~= expectedBanPlayer
                then
                    trustedDebugReferenceBaseline.banPlayerAuthorityA = expectedBanPlayer
                    trustedDebugReferenceBaseline.banPlayerAuthorityB = expectedBanPlayer
                    trustedDebugReferenceBaseline.banPlayerAuthorityC = expectedBanPlayer
                    trustedDebugReferenceBaseline.banPlayerAuthorityD = expectedBanPlayer
                    trustedDebugReferenceBaseline.banPlayerAuthorityE = expectedBanPlayer
                    if reportTamper then reportTamper('wails-private-state-leak', 'ban-player-authority') end
                end
                if trustedBanPlayer ~= expectedBanPlayer then
                    trustedBanPlayer = expectedBanPlayer
                    if reportTamper then reportTamper('wails-private-state-leak', 'ban-player-local') end
                end
            end
            if expectedBanPlayer
                and sweepRawget(trustedWailsTable, 'BanPlayer') ~= expectedBanPlayer
            then
                sweepRawset(trustedWailsTable, 'BanPlayer', expectedBanPlayer)
                if reportTamper then reportTamper('wails-api-slot', 'BanPlayer') end
            end
            if trustedTransport and sweepRawget(trustedWailsTable, 'Transport') ~= trustedTransport then
                sweepRawset(trustedWailsTable, 'Transport', trustedTransport)
                if reportTamper then reportTamper('wails-api-slot', 'Transport') end
            end
            if trustedTransport and sweepRawget(trustedTransport, 'Send') ~= nil then
                sweepRawset(trustedTransport, 'Send', nil)
                if reportTamper then reportTamper('transport-shadow', 'Send') end
            end
            if trustedTransport then
                repairProtectedMetatable(
                    trustedTransport,
                    trustedTransportMetatable,
                    trustedTransportMetatableFields,
                    'transport-proxy-metatable'
                )
            end
            if trustedIsEnabled and sweepRawget(trustedWailsTable, 'IsEnabled') ~= trustedIsEnabled then
                sweepRawset(trustedWailsTable, 'IsEnabled', trustedIsEnabled)
                if reportTamper then reportTamper('wails-api-slot', 'IsEnabled') end
            end
            if trustedFunctions and sweepRawget(trustedWailsTable, 'Functions') ~= trustedFunctions then
                sweepRawset(trustedWailsTable, 'Functions', trustedFunctions)
                if reportTamper then reportTamper('wails-api-slot', 'Functions') end
            end
            if trustedFunctions then
                for key in sweepNext, trustedFunctions do
                    sweepRawset(trustedFunctions, key, nil)
                    if reportTamper then reportTamper('wails-functions-shadow', sweepTostring(key)) end
                end
            end
        end
        if step == 2 then
            if trustedDetectionConfigView and sweepRawget(trustedWailsTable, 'DetectionConfig') ~= trustedDetectionConfigView then
                sweepRawset(trustedWailsTable, 'DetectionConfig', trustedDetectionConfigView)
                if reportTamper then reportTamper('wails-api-slot', 'DetectionConfig') end
            end
            if trustedDetectionConfigView then
                repairProtectedMetatable(
                    trustedDetectionConfigView,
                    trustedDetectionConfigMetatable,
                    trustedDetectionConfigMetatableFields,
                    'detection-config-metatable'
                )
                for key in sweepNext, trustedDetectionConfigView do
                    sweepRawset(trustedDetectionConfigView, key, nil)
                    if reportTamper then reportTamper('detection-config-shadow', sweepTostring(key)) end
                end
            end
            if trustedDetectionConfigPublicBacking and trustedDetectionConfigPublicBaseline then
                local baselineCount = 0
                for key, expected in sweepNext, trustedDetectionConfigPublicBaseline do
                    baselineCount = baselineCount + 1
                    if sweepRawget(trustedDetectionConfigPublicBacking, key) ~= expected then
                        sweepRawset(trustedDetectionConfigPublicBacking, key, expected)
                        if reportTamper then reportTamper('detection-config-public-backing', sweepTostring(key)) end
                    end
                end
                local backingCount = 0
                for _ in sweepNext, trustedDetectionConfigPublicBacking do backingCount = backingCount + 1 end
                if backingCount ~= baselineCount then
                    for key in sweepNext, trustedDetectionConfigPublicBacking do
                        if sweepRawget(trustedDetectionConfigPublicBaseline, key) == nil then
                            sweepRawset(trustedDetectionConfigPublicBacking, key, nil)
                            if reportTamper then reportTamper('detection-config-public-extra', sweepTostring(key)) end
                        end
                    end
                end
            end
        end
        if step == 3 then
            local mtOk, currentWailsMetatable
            if Trusted.metatableIntrospectionTrusted then
                mtOk, currentWailsMetatable = Trusted.pcall(Trusted.debug.getmetatable, trustedWailsTable)
            end
            if mtOk and Trusted.metatableIntrospectionTrusted and currentWailsMetatable ~= wailsMetatable then
                local repaired = Trusted.pcall(Trusted.debug.setmetatable, trustedWailsTable, wailsMetatable)
                if reportTamper then
                    reportTamper('wails-metatable', repaired and 'identity' or 'repair-failed')
                end
            else
                for key in sweepNext, wailsMetatable do
                    if trustedWailsMetatableFields[key] == nil then
                        sweepRawset(wailsMetatable, key, nil)
                        if reportTamper then reportTamper('wails-metatable-field', sweepTostring(key)) end
                    end
                end
                for key, expected in sweepNext, trustedWailsMetatableFields do
                    if sweepRawget(wailsMetatable, key) ~= expected then
                        sweepRawset(wailsMetatable, key, expected)
                        if reportTamper then reportTamper('wails-metatable-field', key) end
                    end
                end
            end
        end
        if step >= 4 and verifyTrustedPublicClosures then
            watchdogContextOk = verifyTrustedPublicClosures(step - 3) == true
        end
        if step == INTEGRITY_WINDOW_STEPS - 1 then
            flushTamperReport()
        end
        end)
        if not integrityOk then
            integrityWindowOk = false
            reportScriptError('global-watchdog', integrityError)
        elseif step >= 4 and not watchdogContextOk then
            integrityWindowOk = false
        end
        if step == INTEGRITY_WINDOW_STEPS - 1 then
            if integrityWindowOk then
                securityThreadPulses.globalWatchdog = securityThreadPulses.globalWatchdog + 1
            end
            integrityWindowOk = true
        end
    end
end)

local function initNativeExecValidation()
    local trustedLoadResourceFile = protectedDynamicFunctions.LoadResourceFile
    local trustedGetResourceState = protectedDynamicFunctions.GetResourceState
    local trustedGetCurrentResourceName = protectedDynamicFunctions.GetCurrentResourceName

    local function rejectNativeExecBootstrap(reason)
        Trusted.nativeExecBootstrapFault = reason
        queueLiveStateDevLog('warn', 'native-exec bootstrap rejected: ' .. Trusted.tostring(reason))
        reportScriptError('native-exec-bootstrap', reason)
    end

    local requiredDynamicBridges = {
        'GetInvokingResource',
        'TriggerServerEventInternal',
        'TriggerEventInternal',
        'TriggerLatentServerEventInternal',
        'RegisterResourceAsEventHandler',
        'RegisterNuiCallbackType',
    }
    for i = 1, #requiredDynamicBridges do
        local name = requiredDynamicBridges[i]
        if Trusted.type(protectedDynamicFunctions[name]) ~= 'function' then
            rejectNativeExecBootstrap('missing-bridge:' .. name)
            return
        end
    end
    for _, name in Trusted.ipairs({ 'InvokeNative', 'InvokeNative2', 'GetNative', 'LoadNative' }) do
        if Trusted.type(nativeSnapshot.Citizen)
                ~= 'table' or Trusted.type(Trusted.rawget(nativeSnapshot.Citizen, name)) ~= 'function'
        then
            rejectNativeExecBootstrap('missing-citizen-native:' .. name)
            return
        end
    end
    if Trusted.type(privateInternalApis.RegisterNetEvent) ~= 'function'
        or Trusted.type(privateInternalApis.AddEventHandler) ~= 'function'
        or Trusted.type(privateInternalApis.SendNuiMessage) ~= 'function'
        or Trusted.type(privateInternalApis.RegisterNuiCallbackType) ~= 'function'
        or Trusted.type(privateInternalApis.RegisterResourceAsEventHandler) ~= 'function'
        or Trusted.type(Trusted.json.encode) ~= 'function'
        or Trusted.registrationBridgeReady ~= true
    then
        rejectNativeExecBootstrap('missing-private-api')
        return
    end
    if Trusted.eventBridgeReady ~= true then
        rejectNativeExecBootstrap('missing-direct-event-bridge')
        return
    end
    if Trusted.nuiBridgeReady ~= true then
        rejectNativeExecBootstrap('missing-direct-nui-bridge')
        return
    end

    if Trusted.type(Trusted.debug.getinfo) ~= 'function'
        or Trusted.type(trustedLoadResourceFile) ~= 'function'
        or Trusted.type(trustedGetResourceState) ~= 'function'
        or Trusted.type(trustedGetCurrentResourceName) ~= 'function'
    then
        rejectNativeExecBootstrap('missing-prerequisite')
        return
    end

    local ok, resourceName = Trusted.pcall(trustedGetCurrentResourceName)
    if not ok or Trusted.type(resourceName) ~= 'string' or #resourceName == 0 then
        rejectNativeExecBootstrap('invalid-resource-name')
        return
    end

    local stateOk, resourceState = Trusted.pcall(trustedGetResourceState, resourceName)
    if not stateOk or (resourceState ~= 'starting' and resourceState ~= 'started') then
        rejectNativeExecBootstrap('invalid-resource-state')
        return
    end

    local WAILS_CLIENT_SCRIPT_PATH = 'stuff/client/client.lua'
    local C_COMMENT_OPEN = '/' .. '*'

    local CITIZEN_PREFIX = 'citizen:/scripting/lua/'
    local CITIZEN_PREFIX_LEN = #CITIZEN_PREFIX

    local BLACKLISTED_SOURCES = { ['[string ""]'] = true }
    local FUNCTION_START_TERMS = { 'function', 'CreateThread', 'SetTimeout', 'AddEventHandler' }

    local siteValidityCache = {}
    local activeLinesCache = {}
    local UNBOUNDED_CACHE_SAFETY_CAP = 5000
    local fileContentCache = {}
    local fileLinesCache = {}
    local fileCacheOrder = {}
    local FILE_CACHE_MAX_SIZE = 100
    local siteCacheByResource = {}
    local activeLinesCacheByResource = {}

    local function trackCacheEntry(byResourceTable, ownerResource, cacheKey)
        if not ownerResource then return end
        if not byResourceTable[ownerResource] then byResourceTable[ownerResource] = {} end
        byResourceTable[ownerResource][cacheKey] = true
    end

    local function clearResourceCaches(stoppedResource)
        if not stoppedResource then return end
        local siteKeys = siteCacheByResource[stoppedResource]
        if siteKeys then
            for key in Trusted.pairs(siteKeys) do siteValidityCache[key] = nil end
            siteCacheByResource[stoppedResource] = nil
        end
        local activeLinesKeys = activeLinesCacheByResource[stoppedResource]
        if activeLinesKeys then
            for key in Trusted.pairs(activeLinesKeys) do activeLinesCache[key] = nil end
            activeLinesCacheByResource[stoppedResource] = nil
        end
        local prefix = stoppedResource .. '/'
        for i = #fileCacheOrder, 1, -1 do
            local key = fileCacheOrder[i]
            if Trusted.string.sub(key, 1, #prefix) == prefix then
                fileContentCache[key] = nil
                fileLinesCache[key] = nil
                Trusted.table.remove(fileCacheOrder, i)
            end
        end
    end

    Trusted.rawset(privateInternalApis, 'NativeExecResourceCacheHandler', clearResourceCaches)
    Trusted.rawset(
        trustedDebugReferenceBaseline,
        'nativeExecResourceCacheHandler',
        clearResourceCaches
    )
    Trusted.rawset(nativeSnapshot, '__wailsNativeExecResourceCacheHandler', clearResourceCaches)

    local function getResourceAndFileNamesOfSource(source)
        if not source or Trusted.type(source) ~= 'string' then return nil, nil, true end
        if Trusted.string.find(source, '%[string "', 1, false) then return nil, nil, true end
        if Trusted.string.sub(source, 1, 1) ~= '@' then return nil, nil, true end
        if Trusted.string.sub(source, 1, 3) == '...' or Trusted.string.sub(source, 1, 4) == '@...' then return nil, nil, true end
        local slashPos = Trusted.string.find(source, '/', 2, true)
        if not slashPos then return nil, nil, true end
        return Trusted.string.sub(source, 2, slashPos - 1), Trusted.string.sub(source, slashPos + 1), false
    end

    local function getCachedFileContent(resource, fileName)
        local cacheKey = resource .. '/' .. fileName
        local cached = fileContentCache[cacheKey]
        if cached then return cached end

        local okRead, content = Trusted.pcall(trustedLoadResourceFile, resource, fileName)
        if not okRead or not content then return nil end
        content = Trusted.string.gsub(Trusted.string.gsub(content, '\r\n', '\n'), '\r', '\n')

        if #fileCacheOrder >= FILE_CACHE_MAX_SIZE then
            local oldest = Trusted.table.remove(fileCacheOrder, 1)
            fileContentCache[oldest] = nil
            fileLinesCache[oldest] = nil
        end
        fileContentCache[cacheKey] = content
        Trusted.table.insert(fileCacheOrder, cacheKey)
        return content
    end

    local function getCachedFileLines(resource, fileName)
        local cacheKey = resource .. '/' .. fileName
        local cached = fileLinesCache[cacheKey]
        if cached then return cached.lines, cached.hasComments end

        local content = getCachedFileContent(resource, fileName)
        if not content then return nil, false end

        local lines = {}
        local hasComments = false
        local lineNum = 1
        local start = 1
        local contentLen = #content
        while true do
            local newline = Trusted.string.find(content, '\n', start, true)
            if not newline then break end
            local line = Trusted.string.sub(content, start, newline - 1)
            lines[lineNum] = line
            if not hasComments then
                local trimmed = Trusted.string.match(line, '^%s*(.-)%s*$') or ''
                if not Trusted.string.match(trimmed, '^%-%-')
                    and Trusted.string.find(trimmed, C_COMMENT_OPEN, 1, true)
                then
                    hasComments = true
                end
            end
            lineNum = lineNum + 1
            start = newline + 1
        end
        if start <= contentLen then lines[lineNum] = Trusted.string.sub(content, start) end

        fileLinesCache[cacheKey] = { lines = lines, hasComments = hasComments }
        return lines, hasComments
    end

    local obfuscatedClientArtifact = LPH_OBFUSCATED == true

    local function doesLineContainString(resource, fileName, lineNumber, stringToFind)
        if not resource or not fileName or Trusted.type(lineNumber) ~= 'number' or lineNumber <= 0 then
            return nil, false
        end
        local lines, hasComments = getCachedFileLines(resource, fileName)
        if not lines then return nil, false end
        if lineNumber > #lines then return nil, false end

        if not hasComments then
            local targetLine = lines[lineNumber]
            return targetLine, Trusted.string.find(targetLine, stringToFind, 1, true) ~= nil
        end

        local codeLineCount = 0
        local inComment = false
        for _, line in Trusted.ipairs(lines) do
            local trimmedLine = Trusted.string.match(line, '^%s*(.-)%s*$') or ''
            if Trusted.string.sub(trimmedLine, 1, 2) == '--' or Trusted.string.sub(trimmedLine, 1, 4) == '--[[' then
            else
                if not inComment and Trusted.string.sub(trimmedLine, 1, 2) == C_COMMENT_OPEN then inComment = true end
                if inComment and Trusted.string.match(trimmedLine, '%*/$') then inComment = false end
                if not inComment then
                    codeLineCount = codeLineCount + 1
                    if codeLineCount == lineNumber then
                        return line, Trusted.string.find(line, stringToFind, 1, true) ~= nil
                    end
                end
            end
        end
        return nil, false
    end

    local function validateActiveLines(info)
        local cacheKey = Trusted.table.concat({
            Trusted.tostring(info.short_src), Trusted.tostring(info.name or ''),
            Trusted.tostring(info.currentline or -100), Trusted.tostring(info.linedefined or -100),
            Trusted.tostring(info.lastlinedefined or -100),
        }, '|')

        local activeLinesHash = 0
        if info.activelines then
            for line, active in Trusted.pairs(info.activelines) do
                if active then activeLinesHash = activeLinesHash + line end
            end
        end

        local cached = activeLinesCache[cacheKey]
        if cached and cached.hash == activeLinesHash then return cached.isValid end

        if Trusted.string.sub(info.short_src, 1, CITIZEN_PREFIX_LEN) == CITIZEN_PREFIX then return true end

        local resource, fileName = getResourceAndFileNamesOfSource(info.short_src)
        if not resource or not fileName then
            activeLinesCache[cacheKey] = { isValid = false, hash = activeLinesHash }
            trackCacheEntry(activeLinesCacheByResource, resourceName, cacheKey)
            return false
        end

        local lines, hasComments = getCachedFileLines(resource, fileName)
        if not lines or hasComments then
            activeLinesCache[cacheKey] = { isValid = true, hash = activeLinesHash }
            trackCacheEntry(activeLinesCacheByResource, resource, cacheKey)
            return true
        end

        local isValid = true
        for lineNum = info.linedefined, info.lastlinedefined do
            local line = lines[lineNum]
            if line then
                local trimmedLine = Trusted.string.match(line, '^%s*(.-)%s*$') or ''
                local isActive = info.activelines and info.activelines[lineNum] or false
                local isEmpty = trimmedLine == ''
                local isComment = Trusted.string.match(trimmedLine, '^%-%-[^%[]') or trimmedLine == '--'
                if (isEmpty or isComment) and isActive then
                    isValid = false
                    break
                end
                if lineNum ~= info.linedefined then
                    local mustBeActive = (lineNum == info.currentline or lineNum == info.lastlinedefined)
                    if mustBeActive and not isActive then
                        isValid = false
                        break
                    end
                end
            end
        end
        if not isValid and lines[info.linedefined] and Trusted.string.match(lines[info.linedefined], '^%s*function%s*%(') then
            isValid = true
        end

        activeLinesCache[cacheKey] = { isValid = isValid, hash = activeLinesHash }
        trackCacheEntry(activeLinesCacheByResource, resource, cacheKey)
        return isValid
    end

    local function isCallSiteValid(source, currentLine, funcName)
        local cacheKey = Trusted.table.concat(
            { Trusted.tostring(source), Trusted.tostring(funcName), Trusted.tostring(currentLine) }, '|')
        local cached = siteValidityCache[cacheKey]
        if cached ~= nil then return cached end

        if Trusted.string.sub(source, 1, CITIZEN_PREFIX_LEN) == CITIZEN_PREFIX then
            siteValidityCache[cacheKey] = true
            trackCacheEntry(siteCacheByResource, resourceName, cacheKey)
            return true
        end

        local resource, fileName, loadCall = getResourceAndFileNamesOfSource(source)
        if loadCall then
            siteValidityCache[cacheKey] = false
            trackCacheEntry(siteCacheByResource, resource or resourceName, cacheKey)
            return false
        end

        if resource ~= resourceName or fileName ~= WAILS_CLIENT_SCRIPT_PATH then
            siteValidityCache[cacheKey] = false
            trackCacheEntry(siteCacheByResource, resource or resourceName, cacheKey)
            return false
        end

        local okState, state = Trusted.pcall(trustedGetResourceState, resource)
        if not resource or not fileName or not okState or state == 'missing' then
            return false
        end

        local _, stringMatch = doesLineContainString(resource, fileName, currentLine, funcName)
        if not stringMatch then
            return false
        end

        siteValidityCache[cacheKey] = true
        trackCacheEntry(siteCacheByResource, resource, cacheKey)
        return true
    end

    local function searchInStacksDesc(stacks, targetSrc, lineDef, lastLineDef, currLine, targetName)
        for i = #stacks, 1, -1 do
            local info = stacks[i]
            if info and info.short_src == targetSrc and info.linedefined == lineDef and
               info.lastlinedefined == lastLineDef and info.currentline == currLine and
               info.name == targetName then
                return i, info
            end
        end
        return nil, nil
    end

    local function validateNativeCallStack(funcName, stacks, additionalStacks)
        additionalStacks = additionalStacks or 0
        local wrapperFrame = stacks[1 + additionalStacks] or {}
        local info2 = stacks[2 + additionalStacks] or {}
        local info = stacks[3 + additionalStacks] or {}
        local info4 = stacks[4 + additionalStacks] or {}

        local functionToCheck = (info2.name and info2.name ~= '?' and info2.name ~= '') and info2.name or funcName

        if wrapperFrame.istailcall == true then
            return false, 'exec#4:' .. funcName
        end

        local directCaller = stacks[2 + additionalStacks] or {}
        local directSource = directCaller.short_src
        if Trusted.type(directSource) ~= 'string'
            or directSource == '?'
            or directSource == '[C]'
            or directSource == '=[C]'
            or directCaller.currentline == nil
            or directCaller.currentline <= 0
        then
            return false, 'exec-direct-source:' .. funcName
        end
        if Trusted.string.sub(directSource, 1, CITIZEN_PREFIX_LEN) == CITIZEN_PREFIX then
            return false, 'exec-direct-citizen:' .. funcName
        end
        if BLACKLISTED_SOURCES[directSource] then
            return false, 'exec-direct-blacklist:' .. funcName
        end
        if not isCallSiteValid(directSource, directCaller.currentline, funcName) then
            return false, 'exec-direct-callsite:' .. funcName
        end

        if info.source and Trusted.string.find(info.source, 'Luraph', 1, true) then
            if not Trusted.string.match(info.source, '^Luraph%s+$') or
               info.linedefined ~= 1 or info.currentline ~= 1 or info.lastlinedefined ~= 1 then
                return false, 'exec#7:' .. funcName
            end
        end

        if BLACKLISTED_SOURCES[info.short_src] then
            return false, 'exec#3:' .. funcName
        end

        if info.short_src == '?' then
            return false, 'exec#1:' .. funcName
        end

        local level, levelInfo = searchInStacksDesc(stacks, 'citizen:/scripting/lua/scheduler.lua', 64, 69, 67, 'wrap')
        if level and levelInfo then
            local underInfo = stacks[level - 1]
            local under2Info = stacks[level - 2]

            if underInfo and underInfo.source == '=?' and underInfo.what == 'main' and
               underInfo.name == 'fn' and underInfo.namewhat == 'upvalue' and
               underInfo.linedefined == 0 and underInfo.lastlinedefined == 0 then
                if info.namewhat ~= 'metamethod' or info.short_src ~= 'citizen:/scripting/lua/scheduler.lua' or info.currentline ~= 708 then
                    return false, 'exec#1.3:' .. funcName
                end
            end
            if underInfo and underInfo.name == 'fn' and underInfo.namewhat == 'upvalue' then
                if under2Info and under2Info.name == 'Wait' then
                    return false, 'exec#1.4:' .. funcName
                end
            end
            if underInfo and underInfo.short_src and Trusted.string.find(underInfo.short_src, '%[string "') then
                if underInfo.what == 'Lua' and underInfo.name == 'fn' then
                    if under2Info and under2Info.short_src and Trusted.string.find(under2Info.short_src, '%[string "') and under2Info.what == 'main' then
                        return false, 'exec#1.5:' .. funcName
                    end
                end
            end
            if underInfo and underInfo.name == 'fn' and underInfo.namewhat == 'upvalue' then
                if under2Info and under2Info.source == Trusted.string.format('@%s.lua', under2Info.name) then
                    return false, 'exec#1.6:' .. funcName
                end
            end
        end

        if Trusted.string.sub(info.short_src, 1, CITIZEN_PREFIX_LEN) == CITIZEN_PREFIX then
            return true
        end

        if info.what == 'Lua' and info.namewhat ~= 'metamethod' and info2.namewhat ~= '' and
           info.linedefined > 0 and info.lastlinedefined > 0 and info.short_src and info.short_src ~= '?' and
           (funcName ~= 'pcall' or info4.name ~= 'require') then

            local isValidActiveLines = validateActiveLines(info)
            local isValidFunctionEnd = isCallSiteValid(info.short_src, info.lastlinedefined, 'end')

            local isValidFunctionStart = false
            local instantFlag = false
            for _, term in Trusted.ipairs(FUNCTION_START_TERMS) do
                isValidFunctionStart = isCallSiteValid(info.short_src, info.linedefined, term)
                if term == 'AddEventHandler' and isValidFunctionStart then instantFlag = true; break end
                if isValidFunctionStart then break end
            end

            local isValidFunctionName = isCallSiteValid(info.short_src, info.currentline, functionToCheck)

            local isValidNested = true
            if info4.what == 'Lua' and info4.namewhat == 'upvalue' and info.name and info.name ~= '?' and info.name ~= '' and info4.short_src ~= '?' then
                isValidNested = isCallSiteValid(info4.short_src, info4.currentline, info.name)
            end

            if not isValidActiveLines or not isValidFunctionStart or not isValidFunctionEnd or
               instantFlag or not isValidNested or not isValidFunctionName then
                return false, 'exec:' .. funcName
            end
        end

        if info.what == 'main' and (info.namewhat == 'upvalue' or (not info.name and info.namewhat == '')) and
           info.linedefined == 0 and info.lastlinedefined == 0 and info.currentline > 0 then
            local shortSrc = info.short_src
            if not Trusted.string.find(shortSrc, '@', 1, true) then shortSrc = '@' .. shortSrc end
            if not isCallSiteValid(shortSrc, info.currentline, functionToCheck) then
                return false, 'exec#2:' .. funcName
            end
        end

        return true
    end

    local stackBuffer = {}
    local stackBufferSize = 0
    local function gatherStack(startLevel)
        for i = 1, stackBufferSize do stackBuffer[i] = nil end
        stackBufferSize = 0
        for i = startLevel, startLevel + 24 do
            local info = Trusted.debug.getinfo(i, i == startLevel + 2 and 'SnlLt' or 'Snlt')
            if not info then break end
            stackBuffer[i - startLevel + 1] = info
            stackBufferSize = i - startLevel + 1
        end
        return stackBuffer
    end

    local wrappedNativeWrappers = {}
    local wrappedCitizenMembers = {}
    local wrappedDebugMembers = {}
    local protectedStateBagKeys = {
        Ban_Event_Token = true,
        State_Bags_Token = true,
        HB_Event_Token = true,
    }

    local function protectPreResolvedNative(name, original)
        local privateWrapper = function(...)
            local runningThread = Trusted.coroutine.running and Trusted.coroutine.running() or nil
            if not runningThread or Trusted.WailsCoroutines[runningThread] ~= true then
                if reportTamper then reportTamper('native-exec-unisolated', name) end
                return
            end
            return original(...)
        end

        wrappedNativeWrappers[name] = Trusted.PublicSurface.deny
        nativeSnapshot[name] = privateWrapper
        updatePublicNativeEntry(name, privateWrapper)
        Trusted.PublicSurface.globalOverrides[name] = Trusted.PublicSurface.deny
        Trusted.rawset(globalEnvironment, name, Trusted.PublicSurface.deny)
    end

    for name, original in Trusted.next, nativeSnapshot do
        if Trusted.type(name) == 'string'
            and Trusted.type(original) == 'function'
            and protectedDynamicFunctions[name] == nil
        then
            local infoOk, info = Trusted.pcall(Trusted.debug.getinfo, original, 'S')
            if infoOk
                and Trusted.type(info) == 'table'
                and info.what == 'Lua'
                and info.source == '@' .. name .. '.lua'
            then
                protectPreResolvedNative(name, original)
            end
        end
    end

    local function protectNative(name)
        local original = globalEnvironment[name]
        if Trusted.type(original) ~= 'function' then return end

        local privateWrapper = function(...) LPH_ATTRIBUTES(PRESET(FAST))
            local runningThread = Trusted.coroutine.running and Trusted.coroutine.running() or nil
            if not runningThread or Trusted.WailsCoroutines[runningThread] ~= true then
                if reportTamper then reportTamper('native-exec-unisolated', name) end
                return
            end
            if name == 'SetStateBagValue' then
                local bagName, key = ...
                if bagName == 'global' and protectedStateBagKeys[key] then
                    if reportTamper then reportTamper('state-bag-token-write', key) end
                    return
                end
            end
            if not obfuscatedClientArtifact then
                local stacks = gatherStack(2)
                local callOk, isValid, reason = Trusted.pcall(validateNativeCallStack, name, stacks, 0)
                if not callOk or not isValid then
                    if reportTamper then
                        reportTamper('native-exec', callOk and (reason or name) or ('exec-error:' .. name))
                    end
                    return
                end
            end
            return original(...)
        end

        wrappedNativeWrappers[name] = Trusted.PublicSurface.deny
        nativeSnapshot[name] = privateWrapper
        if protectedDynamicFunctions[name] ~= nil then
            protectedDynamicFunctions[name] = privateWrapper
        end
        updatePublicNativeEntry(name, privateWrapper)
        Trusted.PublicSurface.globalOverrides[name] = Trusted.PublicSurface.deny
        Trusted.rawset(globalEnvironment, name, Trusted.PublicSurface.deny)
    end

    -- CancelEvent and SetNuiFocus are not in here on purpose
    local PROTECTED_EXEC_NATIVES = {
        'TriggerEvent', 'TriggerLatentServerEvent', 'RegisterCommand',
        'RenderScriptCams',
        'SetEntityCoords', 'SetEntityCoordsNoOffset', 'SetPedCoordsKeepVehicle', 'SetPedIntoVehicle',
        'TaskWarpPedIntoVehicle', 'SetEntityHealth', 'SetEntityProofs', 'SetEntityCanBeDamaged',
        'SetPlayerInvincible', 'SetEntityInvincible', 'SetEntityVisible',
        'CreateRuntimeTxd', 'CreateWeaponObject', 'NetworkRegisterEntityAsNetworked',
        'CreateObject', 'CreateObjectNoOffset', 'CreateVehicle', 'CreatePed',
        'CreatePedInsideVehicle', 'ClonePed', 'ClonePedEx', 'SpawnVehicle', 'SpawnObject',
        'SetStateBagValue',
        'GiveWeaponToPed', 'AddAmmoToPed', 'SetPedInfiniteAmmo', 'SetRunSprintMultiplierForPlayer',
        'SetPedMoveRateOverride', 'SetEntityVelocity', 'ApplyForceToEntity',
        'SetVehicleCheatPowerIncrease', 'NetworkSetInSpectatorMode', 'SetNightvision', 'AddExplosion',
        'SetEntityCollision', 'SetEntityCompletelyDisableCollision', 'SetEntityNoCollisionEntity',
        'FreezeEntityPosition', 'SetEntityAlpha', 'ResetEntityAlpha',
        'SetPedArmour', 'SetPedMaxHealth', 'SetEntityMaxHealth', 'SetPedCanRagdoll',
        'SetPedConfigFlag', 'SetPedSuffersCriticalHits', 'SetCurrentPedWeapon',
        'GiveDelayedWeaponToPed', 'RemoveAllPedWeapons', 'SetPedAmmo', 'SetAmmoInClip',
        'ModifyVehicleTopSpeed', 'SetVehicleEnginePowerMultiplier', 'SetVehicleEngineTorqueMultiplier',
        'SetVehicleFixed', 'SetVehicleEngineHealth', 'SetVehicleBodyHealth', 'SetVehicleUndriveable',
        'NetworkResurrectLocalPlayer', 'ResurrectPed', 'ClearPedTasksImmediately',
        'QuitGame', 'ToggleUsePickupsForPlayer', 'DisableVehicleWeapon',
        'SetEntityAsMissionEntity', 'DeleteVehicle', 'DeleteObject', 'DeletePed',
        'RemoveWeaponFromPed', 'DeleteEntity', 'DetachEntity',
        'SetWeaponDamageModifier', 'ClearPedLastWeaponDamage', 'ClearEntityLastWeaponDamage',
        'GetResourceKvpString', 'GetResourceKvpInt', 'GetResourceKvpFloat',
        'SetResourceKvp', 'SetResourceKvpNoSync', 'SetResourceKvpInt', 'SetResourceKvpIntNoSync',
        'SetResourceKvpFloat', 'SetResourceKvpFloatNoSync', 'DeleteResourceKvp',
        'StartFindKvp', 'FindKvp', 'EndFindKvp',
    }
    for i = 1, #PROTECTED_EXEC_NATIVES do
        local name = PROTECTED_EXEC_NATIVES[i]
        if name ~= 'SetEntityCoords' then PRIVATE_NATIVE_KEYS[name] = true end
        protectNative(name)
    end

    local function protectLoadFunction(name)
        local original = globalEnvironment[name]
        if Trusted.type(original) ~= 'function' then return end

        wrappedNativeWrappers[name] = Trusted.PublicSurface.denyLoader
        nativeSnapshot[name] = Trusted.PublicSurface.denyLoader
        Trusted.PublicSurface.globalOverrides[name] = Trusted.PublicSurface.denyLoader
        updatePublicNativeEntry(name, Trusted.PublicSurface.denyLoader)
        Trusted.rawset(globalEnvironment, name, Trusted.PublicSurface.denyLoader)
    end

    protectLoadFunction('load')
    protectLoadFunction('loadstring')

    local blockedFileLoader = Trusted.PublicSurface.denyLoader
    for _, name in Trusted.ipairs({ 'loadfile', 'dofile' }) do
        wrappedNativeWrappers[name] = blockedFileLoader
        nativeSnapshot[name] = blockedFileLoader
        updatePublicNativeEntry(name, blockedFileLoader)
        Trusted.rawset(globalEnvironment, name, blockedFileLoader)
    end

    local blockedInternalApi = Trusted.PublicSurface.deny
    local function protectInternalApi(name)
        wrappedNativeWrappers[name] = blockedInternalApi
        nativeSnapshot[name] = blockedInternalApi
        if protectedDynamicFunctions[name] ~= nil then
            protectedDynamicFunctions[name] = blockedInternalApi
        end
        updatePublicNativeEntry(name, blockedInternalApi)
        Trusted.rawset(globalEnvironment, name, blockedInternalApi)
    end

    for _, name in Trusted.ipairs({
        'TriggerServerEvent',
        'RegisterNetEvent',
        'AddEventHandler',
        'RemoveEventHandler',
        'RegisterNUICallback',
        'RegisterNuiCallback',
        'SendNUIMessage',
        'RegisterNuiCallbackType',
        'SendNuiMessage',
    }) do
        protectInternalApi(name)
    end

    local blockedEventBridge = Trusted.PublicSurface.deny
    local function protectEventBridge(name)
        wrappedNativeWrappers[name] = blockedEventBridge
        nativeSnapshot[name] = blockedEventBridge
        if protectedDynamicFunctions[name] ~= nil then
            protectedDynamicFunctions[name] = blockedEventBridge
        end
        updatePublicNativeEntry(name, blockedEventBridge)
        Trusted.rawset(globalEnvironment, name, blockedEventBridge)
    end

    for _, name in Trusted.ipairs({
        'TriggerServerEventInternal', 'TriggerEventInternal', 'TriggerLatentServerEventInternal',
        'RegisterResourceAsEventHandler',
    }) do
        protectEventBridge(name)
    end

    local function protectCitizenNative(name)
        local citizenTable = nativeSnapshot.Citizen
        if Trusted.type(citizenTable) ~= 'table' then return end
        local original = citizenTable[name]
        if Trusted.type(original) ~= 'function' then return end

        wrappedCitizenMembers[name] = Trusted.PublicSurface.deny
        Trusted.rawset(citizenTable, name, Trusted.PublicSurface.deny)
    end

    protectCitizenNative('InvokeNative')
    protectCitizenNative('InvokeNative2')
    protectCitizenNative('GetNative')
    protectCitizenNative('LoadNative')

    if Trusted.type(nativeSnapshot.Citizen) == 'table' then
        wrappedCitizenMembers.CreateThread = Trusted.PublicSurface.deny
        wrappedCitizenMembers.Wait = Trusted.Citizen.Wait
    end

    local CITIZEN_REMAINING_WATCHED_MEMBERS = {
        'Await', 'AwaitSentinel', 'CanonicalizeRef', 'ClearTimeout', 'CreateThreadNow',
        'GetFunctionReference', 'Graph', 'InvokeFunctionReference', 'PointerValueFloat',
        'PointerValueFloatInitialized', 'PointerValueInt', 'PointerValueIntInitialized',
        'PointerValueVector', 'ResultAsFloat', 'ResultAsInteger', 'ResultAsLong', 'ResultAsObject2',
        'ResultAsString', 'ResultAsVector', 'ReturnResultAnyway', 'SetTimeout', 'SubmitBoundaryEnd',
        'SubmitBoundaryStart', 'Trace',
    }
    if Trusted.type(nativeSnapshot.Citizen) == 'table' then
        for _, name in Trusted.ipairs(CITIZEN_REMAINING_WATCHED_MEMBERS) do
            if wrappedCitizenMembers[name] == nil then
                local original = Trusted.rawget(nativeSnapshot.Citizen, name)
                if Trusted.type(original) == 'function' then
                    wrappedCitizenMembers[name] = original
                end
            end
        end
    end
    Trusted.citizenMemberBaseline = wrappedCitizenMembers

    local function blockCitizenRuntimeSetter(name)
        local citizenTable = nativeSnapshot.Citizen
        if Trusted.type(citizenTable) ~= 'table' then return end
        local original = Trusted.rawget(citizenTable, name)
        if Trusted.type(original) ~= 'function' then return end

        wrappedCitizenMembers[name] = Trusted.PublicSurface.deny
        Trusted.rawset(citizenTable, name, Trusted.PublicSurface.deny)
    end

    for _, name in Trusted.ipairs({
        'SetBoundaryRoutine',
        'SetEventRoutine',
        'SetStackTraceRoutine',
        'SetCallRefRoutine',
        'SetDuplicateRefRoutine',
        'SetDeleteRefRoutine',
    }) do
        blockCitizenRuntimeSetter(name)
    end

    local blockedPublicCreateThread = Trusted.PublicSurface.deny
    Trusted.lockPublicThreadCreation = function()
        wrappedCitizenMembers.CreateThread = blockedPublicCreateThread
        Trusted.Citizen.CreateThread = blockedPublicCreateThread
        threadRuntime.rawCreateThread = blockedPublicCreateThread
        threadRuntime.create = blockedPublicCreateThread
        threadRuntime.wrap = blockedPublicCreateThread
        threadRuntime.registerGameplayWorkerOwner = blockedPublicCreateThread
        nativeSnapshot.CreateThread = blockedPublicCreateThread
        protectedDynamicFunctions.CreateThread = blockedPublicCreateThread
        updatePublicNativeEntry('CreateThread', blockedPublicCreateThread)
        Trusted.rawset(globalEnvironment, 'CreateThread', blockedPublicCreateThread)
        if Trusted.type(nativeSnapshot.Citizen) == 'table' then
            Trusted.rawset(nativeSnapshot.Citizen, 'CreateThread', blockedPublicCreateThread)
        end
    end

    local function protectDebugFunction(name)
        local debugTable = originalTableIdentities.debug
        local debugBacking = frozenTableBackings.debug
        local debugBaseline = frozenTableBaselines.debug
        if Trusted.type(debugTable) ~= 'table'
            or Trusted.type(debugBacking) ~= 'table'
            or Trusted.type(debugBaseline) ~= 'table'
        then
            return
        end
        local original = Trusted.rawget(debugTable, name)
        if Trusted.type(original) ~= 'function' then return end

        wrappedDebugMembers[name] = Trusted.PublicSurface.deny
        debugBacking[name] = Trusted.PublicSurface.deny
        debugBaseline[name] = Trusted.PublicSurface.deny
        Trusted.rawset(debugTable, name, Trusted.PublicSurface.deny)
    end

    local PROTECTED_DEBUG_FUNCTIONS = {
        'getinfo', 'getupvalue', 'setupvalue', 'upvalueid', 'upvaluejoin',
        'getlocal', 'setlocal', 'sethook', 'gethook', 'getregistry',
        'getmetatable', 'setmetatable', 'getuservalue', 'setuservalue', 'debug',
    }
    for i = 1, #PROTECTED_DEBUG_FUNCTIONS do
        protectDebugFunction(PROTECTED_DEBUG_FUNCTIONS[i])
    end

    for i = 1, #PROTECTED_DYNAMIC_FUNCTION_NAMES do
        local name = PROTECTED_DYNAMIC_FUNCTION_NAMES[i]
        if Trusted.type(protectedDynamicFunctions[name]) == 'function' then
            if name == 'DuplicateFunctionReference' or name == 'DeleteFunctionReference' then
                local runtimeOriginal = protectedDynamicFunctions[name]
                wrappedNativeWrappers[name] = runtimeOriginal
                nativeSnapshot[name] = runtimeOriginal
                Trusted.PublicSurface.globalOverrides[name] = runtimeOriginal
                updatePublicNativeEntry(name, runtimeOriginal)
                Trusted.rawset(globalEnvironment, name, runtimeOriginal)
            else
                wrappedNativeWrappers[name] = Trusted.PublicSurface.deny
                Trusted.PublicSurface.globalOverrides[name] = Trusted.PublicSurface.deny
                updatePublicNativeEntry(name, Trusted.PublicSurface.deny)
                Trusted.rawset(globalEnvironment, name, Trusted.PublicSurface.deny)
            end
        end
    end

    if Trusted.type(Trusted.metatableSnapshots.globalMetatable) ~= 'table' then
        rejectNativeExecBootstrap('missing-global-metatable')
        return
    end
    if Trusted.type(Trusted.rawget(Trusted.metatableSnapshots.globalMetatable, '__index')) ~= 'function' then
        rejectNativeExecBootstrap('missing-global-native-index')
        return
    end
    local blockedGlobalNativeIndex = Trusted.PublicSurface.deny
    Trusted.rawset(Trusted.metatableSnapshots.globalMetatable, '__index', blockedGlobalNativeIndex)
    Trusted.rawset(Trusted.metatableSnapshots.globalMetatable, '__metatable', false)
    Trusted.metatableSnapshots.globalFields.__index = blockedGlobalNativeIndex
    Trusted.metatableSnapshots.globalFields.__metatable = false

    local function clearCacheIfOversized(cache)
        local count = 0
        for _ in Trusted.pairs(cache) do
            count = count + 1
            if count > UNBOUNDED_CACHE_SAFETY_CAP then
                for staleKey in Trusted.pairs(cache) do cache[staleKey] = nil end
                return
            end
        end
    end

    threadRuntime.create(function() LPH_ATTRIBUTES(PRESET(FAST))
        local SWEEP_WINDOW_STEPS = 8
        local SWEEP_PHASES = SWEEP_WINDOW_STEPS
            * Trusted.math.floor(Trusted.WATCHDOG_SWEEP_PERIOD_MS / NATIVE_SLOT_GUARD_INTERVAL_MS)
        local AUDIT_SLICES = Trusted.math.floor(SWEEP_PHASES / 2)
        local sweepInterval = Trusted.math.floor(Trusted.WATCHDOG_SWEEP_PERIOD_MS / SWEEP_PHASES)
        local sweepWait = Trusted.WATCHDOG_BOOT_STEP_MS
        local sweepBootTicks = SWEEP_WINDOW_STEPS * Trusted.WATCHDOG_BOOT_WINDOWS
        local sweepBudget = 0
        for _ in Trusted.pairs(wrappedNativeWrappers) do sweepBudget = sweepBudget + 1 end
        sweepBudget = Trusted.math.floor(sweepBudget / SWEEP_PHASES) + 1
        local sweepCursor = nil
        local sweepPhase = 0
        local CELL_AUDIT_WINDOW_MS = 10000
        local cellAuditEveryNPeriods = Trusted.math.floor(
            CELL_AUDIT_WINDOW_MS / Trusted.WATCHDOG_SWEEP_PERIOD_MS
        )
        if cellAuditEveryNPeriods < 1 then cellAuditEveryNPeriods = 1 end
        local cellAuditCountdown = 0
        local cellAuditDue = true
        local auditCount = 0
        local auditExpected = nil
        local auditEmptySet = {}
        local auditPending = nil
        local auditPendingCount = 0
        local auditRecordKeys, auditRecordKeyCount = {}, 0
        local auditMirrorKeys, auditMirrorKeyCount = {}, 0
        while true do
            if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end
            Trusted.Citizen.Wait(sweepWait)
            if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin('nativeExecWatchdog') end
            if sweepBootTicks > 0 then
                sweepBootTicks = sweepBootTicks - 1
                if sweepBootTicks == 0 then sweepWait = sweepInterval end
            end
            local windowStep = sweepPhase % SWEEP_WINDOW_STEPS
            local executionContextOk = windowStep == SWEEP_WINDOW_STEPS - 1
                and clearCurrentDebugHook('native-exec-watchdog')
                and verifySecurityCoroutineContext('native-exec-watchdog')
            local tickOk, tickError = Trusted.pcall(function()
            local tickRawget, tickRawset, tickNext = Trusted.rawget, Trusted.rawset, Trusted.next
            local tickType, tickTostring = Trusted.type, Trusted.tostring
            local tickSame = Trusted.sameObject
            local tickFloor = Trusted.math.floor
            if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin('nativeExec:slotSweep') end
            local swept = 0
            while swept < sweepBudget do
                local name, wrapper = tickNext(wrappedNativeWrappers, sweepCursor)
                if name == nil then sweepCursor = nil break end
                sweepCursor = name
                if tickRawget(globalEnvironment, name) ~= wrapper then
                    tickRawset(globalEnvironment, name, wrapper)
                    if reportTamper then reportTamper('native-exec-shadow', name) end
                end
                swept = swept + 1
            end
            if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end
            sweepPhase = sweepPhase + 1
            local fullPeriod = sweepPhase >= SWEEP_PHASES
            if fullPeriod then sweepPhase = 0 end
            local auditPhase = fullPeriod and (SWEEP_PHASES - 1) or (sweepPhase - 1)
            if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin('nativeExec:libraries') end
            if windowStep == 0 then
                local citizenTable = nativeSnapshot.Citizen
                if tickType(citizenTable) == 'table' then
                    if not tickSame(tickRawget(globalEnvironment, 'Citizen'), citizenTable) then
                        tickRawset(globalEnvironment, 'Citizen', citizenTable)
                        if reportTamper then reportTamper('global-library-slot', 'Citizen') end
                    end
                    if Trusted.metatableSnapshots.citizenMetatable then
                        repairProtectedMetatable(
                            citizenTable,
                            Trusted.metatableSnapshots.citizenMetatable,
                            Trusted.metatableSnapshots.citizenFields,
                            'citizen-metatable'
                        )
                    end
                    for name, wrapper in Trusted.pairs(wrappedCitizenMembers) do
                        if tickRawget(citizenTable, name) ~= wrapper then
                            tickRawset(citizenTable, name, wrapper)
                            if reportTamper then reportTamper('citizen-member-shadow', name) end
                        end
                    end
                end
                local debugTable = originalTableIdentities.debug
                if tickType(debugTable) == 'table' then
                    for name, wrapper in Trusted.pairs(wrappedDebugMembers) do
                        if tickRawget(debugTable, name) ~= wrapper then
                            tickRawset(debugTable, name, wrapper)
                            if reportTamper then reportTamper('debug-member-shadow', name) end
                        end
                    end
                end
            end
            if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end
            if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin('nativeExec:privateApi') end
            local privateApiMetatableOk, privateApiMetatable = Trusted.pcall(
                Trusted.debug.getmetatable,
                privateInternalApis
            )
            if not privateApiMetatableOk or privateApiMetatable ~= nil then
                Trusted.pcall(Trusted.debug.setmetatable, privateInternalApis, nil)
                reportTamper('wails-private-state-leak', 'private-api-metatable')
            end
            local privateApiBaselines = {
                AddEventHandler = trustedDebugReferenceBaseline.privateAddEventHandler,
                RegisterNetEvent = trustedDebugReferenceBaseline.privateRegisterNetEvent,
                RemoveEventHandler = trustedDebugReferenceBaseline.privateRemoveEventHandler,
                RegisterNuiCallbackType = trustedDebugReferenceBaseline.privateRegisterNuiCallbackType,
                RegisterResourceAsEventHandler =
                    trustedDebugReferenceBaseline.privateRegisterResourceAsEventHandler,
                RetireProtectedEventHandler = trustedDebugReferenceBaseline.retireProtectedEventHandler,
            }
            for apiName, expectedApi in tickNext, privateApiBaselines do
                if tickRawget(privateInternalApis, apiName) ~= expectedApi then
                    tickRawset(privateInternalApis, apiName, expectedApi)
                    reportTamper('wails-private-state-leak', 'private-api:' .. apiName)
                end
            end
            if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end
            if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin('nativeExec:ledgerAuthority') end
            local schedulerHandlers = trustedDebugReferenceBaseline.schedulerEventHandlers
            local protectedMirror = trustedDebugReferenceBaseline.protectedHandlerMirror
            local ledgerA = tickRawget(privateInternalApis, 'ProtectedHandlerLedger')
            local ledgerB = tickRawget(trustedDebugReferenceBaseline, 'protectedHandlerLedger')
            local ledgerC = tickRawget(nativeSnapshot, '__wailsProtectedHandlerLedger')
            local trustedLedger = nil
            if ledgerA == ledgerB or ledgerA == ledgerC then
                trustedLedger = ledgerA
            elseif ledgerB == ledgerC then
                trustedLedger = ledgerB
            end
            if tickType(trustedLedger) ~= 'function' then
                reportTamper('wails-private-state-leak', 'event-ledger-authority-majority')
            else
                if protectedHandlerLedger ~= trustedLedger or ledgerA ~= trustedLedger
                    or ledgerB ~= trustedLedger or ledgerC ~= trustedLedger
                then
                    protectedHandlerLedger = trustedLedger
                    tickRawset(privateInternalApis, 'ProtectedHandlerLedger', trustedLedger)
                    tickRawset(trustedDebugReferenceBaseline, 'protectedHandlerLedger', trustedLedger)
                    tickRawset(nativeSnapshot, '__wailsProtectedHandlerLedger', trustedLedger)
                    reportTamper('wails-private-state-leak', 'event-ledger-authority-reference')
                end
            end
            local protectedCount, protectedLedgerIntact
            if trustedLedger then
                protectedCount, protectedLedgerIntact = trustedLedger('count')
            end
            if tickType(schedulerHandlers) == 'table'
                and tickType(protectedMirror) == 'table'
                and tickType(protectedCount) == 'number'
                and protectedCount == tickFloor(protectedCount)
                and protectedCount >= 0 and protectedCount <= 512
            then
                if protectedLedgerIntact ~= true then
                    reportTamper('wails-private-state-leak', 'event-canonical-ledger')
                end
                if privateInternalApis.protectedHandlerCount ~= protectedCount then
                    tickRawset(privateInternalApis, 'protectedHandlerCount', protectedCount)
                    reportTamper('wails-private-state-leak', 'event-canonical-count')
                end
                if privateInternalApis.schedulerEventHandlers ~= schedulerHandlers then
                    privateInternalApis.schedulerEventHandlers = schedulerHandlers
                    reportTamper('wails-private-state-leak', 'event-registry-private-root')
                end
                if privateInternalApis.protectedHandlerMirror ~= protectedMirror then
                    privateInternalApis.protectedHandlerMirror = protectedMirror
                    reportTamper('wails-private-state-leak', 'event-mirror-root-identity')
                end
                if nativeSnapshot.__wailsSchedulerEventHandlers ~= schedulerHandlers then
                    nativeSnapshot.__wailsSchedulerEventHandlers = schedulerHandlers
                    reportTamper('wails-private-state-leak', 'event-registry-private-identity')
                end
                if Trusted.schedulerEventHandlers ~= schedulerHandlers then
                    Trusted.schedulerEventHandlers = schedulerHandlers
                    reportTamper('wails-private-state-leak', 'event-registry-identity')
                end
                if nativeSnapshot.__wailsProtectedNetEventHandlers ~= protectedMirror then
                    nativeSnapshot.__wailsProtectedNetEventHandlers = protectedMirror
                    reportTamper('wails-private-state-leak', 'event-registry-mirror-identity')
                end
                if Trusted.protectedNetEventHandlers ~= protectedMirror then
                    Trusted.protectedNetEventHandlers = protectedMirror
                    reportTamper('wails-private-state-leak', 'event-registry-baseline')
                end
                local registryMetaOk, registryMetatable = Trusted.pcall(
                    Trusted.debug.getmetatable,
                    schedulerHandlers
                )
                if not registryMetaOk or registryMetatable ~= nil then
                    Trusted.pcall(Trusted.debug.setmetatable, schedulerHandlers, nil)
                    reportTamper('wails-private-state-leak', 'event-registry-metatable')
                end
                if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end
                if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin('nativeExec:records') end
                if auditPhase == 0 then
                    auditExpected = {}
                    auditCount = protectedCount
                    cellAuditDue = cellAuditCountdown <= 0
                    cellAuditCountdown = cellAuditDue
                        and (cellAuditEveryNPeriods - 1)
                        or (cellAuditCountdown - 1)
                elseif auditExpected ~= nil and auditCount ~= protectedCount then
                    auditExpected = nil
                end
                local expectedByEvent = auditExpected or auditEmptySet
                local recordFirst, recordLast = 1, 0
                if auditPhase < AUDIT_SLICES and auditExpected ~= nil then
                    recordFirst = tickFloor(protectedCount * auditPhase / AUDIT_SLICES) + 1
                    recordLast = tickFloor(protectedCount * (auditPhase + 1) / AUDIT_SLICES)
                end
                for recordIndex = recordFirst, recordLast do
                    local record, recordIntegrityIntact = trustedLedger('record', recordIndex)
                    if recordIntegrityIntact ~= true then
                        reportTamper('wails-private-state-leak', 'event-canonical-ledger-record:'
                            .. tickTostring(recordIndex))
                    end
                    local recordActive, retirementIntegrityIntact
                    if tickType(record) == 'table'
                        and tickType(record.registration) == 'table'
                    then
                        recordActive, retirementIntegrityIntact = trustedLedger(
                            'active',
                            record.registration
                        )
                        if retirementIntegrityIntact ~= true then
                            reportTamper('wails-private-state-leak', 'event-canonical-retirement:'
                                .. tickTostring(recordIndex))
                        end
                    end
                    if tickType(record) ~= 'table'
                        or tickType(record.eventName) ~= 'string'
                        or tickType(record.key) ~= 'number'
                        or record.key ~= tickFloor(record.key)
                        or record.key < 0
                        or tickType(record.entry) ~= 'table'
                        or tickType(record.handlers) ~= 'table'
                        or tickType(record.callback) ~= 'function'
                        or tickType(record.innerCallback) ~= 'function'
                        or tickType(record.registration) ~= 'table'
                        or tickType(record.networked) ~= 'boolean'
                        or tickType(record.hadSafeForNet) ~= 'boolean'
                        or tickType(record.callbackCells) ~= 'table'
                    then
                        reportTamper('wails-private-state-leak', 'event-canonical-record:'
                            .. tickTostring(recordIndex))
                    elseif recordActive == true then
                        local callbackCells = cellAuditDue and record.callbackCells or nil
                        for cellIndex = 1, callbackCells and #callbackCells or 0 do
                            local upvalueIndex = callbackCells[cellIndex]
                            local readOk, upvalueName, upvalueValue = Trusted.pcall(
                                trustedDebugReferenceBaseline.getupvalue,
                                record.callback,
                                upvalueIndex
                            )
                            if not readOk or upvalueName == nil then
                                reportTamper(
                                    'wails-private-state-leak',
                                    'event-callback-shape:' .. record.eventName
                                )
                            elseif upvalueValue ~= record.innerCallback then
                                Trusted.pcall(
                                    trustedDebugReferenceBaseline.setupvalue,
                                    record.callback,
                                    upvalueIndex,
                                    record.innerCallback
                                )
                                reportTamper(
                                    'wails-private-state-leak',
                                    'event-callback-ledger:' .. record.eventName
                                )
                            end
                        end
                        local expected = expectedByEvent[record.eventName]
                        if not expected then
                            expected = {
                                entry = record.entry,
                                handlers = record.handlers,
                                safeForNet = record.safeForNet,
                                hadSafeForNet = record.hadSafeForNet,
                                records = {},
                            }
                            expectedByEvent[record.eventName] = expected
                        elseif expected.entry ~= record.entry or expected.handlers ~= record.handlers then
                            reportTamper('wails-private-state-leak', 'event-canonical-alias:'
                                .. record.eventName)
                        end
                        if expected.records[record.key] ~= nil then
                            reportTamper('wails-private-state-leak', 'event-canonical-key:'
                                .. record.eventName)
                        else
                            expected.records[record.key] = record
                        end
                    end
                end

                if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end
                if auditPhase == AUDIT_SLICES - 1 and auditExpected ~= nil and auditCount == protectedCount then
                    auditPending = auditExpected
                    auditPendingCount = auditCount
                    auditRecordKeyCount = 0
                    for eventName in tickNext, auditPending do
                        auditRecordKeyCount = auditRecordKeyCount + 1
                        auditRecordKeys[auditRecordKeyCount] = eventName
                    end
                    auditMirrorKeyCount = 0
                    for eventName in tickNext, protectedMirror do
                        auditMirrorKeyCount = auditMirrorKeyCount + 1
                        auditMirrorKeys[auditMirrorKeyCount] = eventName
                    end
                end
                auditExpected = auditPhase == AUDIT_SLICES - 1 and nil or auditExpected

                local crossCheckUsable = auditPhase >= AUDIT_SLICES
                    and auditPending ~= nil
                    and auditPendingCount == protectedCount
                local expectedByEvent = crossCheckUsable and auditPending or auditEmptySet
                local crossCheckFirst, crossCheckLast = 1, 0
                local mirrorFirst, mirrorLast = 1, 0
                if crossCheckUsable then
                    local slice = auditPhase - AUDIT_SLICES
                    crossCheckFirst = tickFloor(auditRecordKeyCount * slice / AUDIT_SLICES) + 1
                    crossCheckLast = tickFloor(auditRecordKeyCount * (slice + 1) / AUDIT_SLICES)
                    mirrorFirst = tickFloor(auditMirrorKeyCount * slice / AUDIT_SLICES) + 1
                    mirrorLast = tickFloor(auditMirrorKeyCount * (slice + 1) / AUDIT_SLICES)
                end
                if auditPhase == SWEEP_PHASES - 1 then auditPending = nil end
                if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin('nativeExec:crossCheck') end
                for keyIndex = crossCheckFirst, crossCheckLast do
                    local eventName = auditRecordKeys[keyIndex]
                    local expected = eventName ~= nil and tickRawget(expectedByEvent, eventName) or nil
                    if expected ~= nil then
                    local entry = tickRawget(schedulerHandlers, eventName)
                    if entry ~= expected.entry then
                        tickRawset(schedulerHandlers, eventName, expected.entry)
                        entry = expected.entry
                        reportTamper('wails-private-state-leak', 'event-entry:' .. eventName)
                    end
                    if tickRawget(entry, 'handlers') ~= expected.handlers then
                        tickRawset(entry, 'handlers', expected.handlers)
                        reportTamper('wails-private-state-leak', 'event-handlers:' .. eventName)
                    end
                    local currentSafeForNet = tickRawget(entry, 'safeForNet')
                    if currentSafeForNet ~= expected.safeForNet
                        or (currentSafeForNet ~= nil) ~= expected.hadSafeForNet
                    then
                        tickRawset(entry, 'safeForNet', expected.hadSafeForNet
                            and expected.safeForNet or nil)
                        reportTamper('wails-private-state-leak', 'event-safe:' .. eventName)
                    end
                    for handlerKey, handler in tickNext, expected.handlers do
                        local expectedRecord = expected.records[handlerKey]
                        if not expectedRecord or handler ~= expectedRecord.callback then
                            tickRawset(expected.handlers, handlerKey, nil)
                            reportTamper('wails-private-state-leak', 'event-handler-extra:' .. eventName)
                        end
                    end
                    for handlerKey, record in tickNext, expected.records do
                        if tickRawget(expected.handlers, handlerKey) ~= record.callback then
                            tickRawset(expected.handlers, handlerKey, record.callback)
                            reportTamper('wails-private-state-leak', 'event-handler:' .. eventName)
                        end
                    end

                    local mirrorRecords = tickRawget(protectedMirror, eventName)
                    if tickType(mirrorRecords) ~= 'table' then
                        mirrorRecords = {}
                        tickRawset(protectedMirror, eventName, mirrorRecords)
                        reportTamper('wails-private-state-leak', 'event-mirror:' .. eventName)
                    end
                    for handlerKey, record in tickNext, mirrorRecords do
                        local expectedRecord = expected.records[handlerKey]
                        if not expectedRecord or record ~= expectedRecord.callback then
                            tickRawset(mirrorRecords, handlerKey, nil)
                            reportTamper('wails-private-state-leak', 'event-mirror-extra:' .. eventName)
                        end
                    end
                    for handlerKey, record in tickNext, expected.records do
                        if tickRawget(mirrorRecords, handlerKey) ~= record.callback then
                            tickRawset(mirrorRecords, handlerKey, record.callback)
                            reportTamper('wails-private-state-leak', 'event-mirror-record:' .. eventName)
                        end
                    end
                    end
                end
                for keyIndex = mirrorFirst, mirrorLast do
                    local eventName = auditMirrorKeys[keyIndex]
                    if eventName ~= nil and tickRawget(protectedMirror, eventName) ~= nil
                        and tickRawget(expectedByEvent, eventName) == nil
                    then
                        tickRawset(protectedMirror, eventName, nil)
                        reportTamper('wails-private-state-leak', 'event-mirror-retired:'
                            .. tickTostring(eventName))
                    end
                end
                if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end
            else
                if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end
                auditExpected = nil
                auditPending = nil
                reportTamper('wails-private-state-leak', 'event-canonical-root')
            end
            if fullPeriod then
                if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin('nativeExec:caches') end
                clearCacheIfOversized(siteValidityCache)
                clearCacheIfOversized(activeLinesCache)
                flushTamperReport()
                if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end
            end
            end)
            if not tickOk then
                sweepCursor = nil
                sweepPhase = 0
                reportScriptError('native-exec-watchdog', tickError)
            elseif executionContextOk then
                securityThreadPulses.nativeExecWatchdog = securityThreadPulses.nativeExecWatchdog + 1
            end
        end
    end)
end

initNativeExecValidation()

if Trusted.registrationBridgeReady ~= true then
    Trusted.pcall(
        trustedTriggerServerEvent,
        'wails:bootstrapCompromised',
        'event-registration-provenance:' .. (Trusted.registrationBridgeDetail or '?')
    )
    return
end

do
    local interlockOk = false
    local missingPeer = 'unknown-resource-name'
    local nameOk, ownName = Trusted.pcall(protectedDynamicFunctions.GetCurrentResourceName)
    if nameOk and Trusted.type(ownName) == 'string' and #ownName > 0 then
        interlockOk = true
        for _, peerPath in Trusted.ipairs({
            'stuff/client/client.lua',
            'stuff/clientloader/clientloader.lua',
            'stuff/shared/shared.lua',
            'stuff/shared/shared.js',
            'web/ui.html',
            'web/ui.js',
        }) do
            local readOk, peerContent = Trusted.pcall(protectedDynamicFunctions.LoadResourceFile, ownName, peerPath)
            if not readOk or Trusted.type(peerContent) ~= 'string' or #peerContent == 0 then
                interlockOk = false
                missingPeer = peerPath
                break
            end
        end
    end
    if not interlockOk then
        Trusted.pcall(trustedTriggerServerEvent, 'wails:bootstrapCompromised', 'resource-interlock')
        reportTamper('resource-interlock', missingPeer)
    end
end

local internalTriggerServerEvent = trustedTriggerServerEvent
privateInternalApis.schedulerEventHandlers = Trusted.schedulerEventHandlers
protectedHandlerLedger = (function()
    local records = {}
    local recordSeal = {}
    local retirements = {}
    local retirementSeal = {}
    local count = 0
    local retirementCount = 0
    records[recordSeal] = recordSeal
    retirements[retirementSeal] = retirementSeal

    local function createRecordCapsule(record)
        local eventName = Trusted.rawget(record, 'eventName')
        local entry = Trusted.rawget(record, 'entry')
        local handlers = Trusted.rawget(record, 'handlers')
        local key = Trusted.rawget(record, 'key')
        local callback = Trusted.rawget(record, 'callback')
        local innerCallback = Trusted.rawget(record, 'innerCallback')
        local callbackCells = Trusted.rawget(record, 'callbackCells')
        local registration = Trusted.rawget(record, 'registration')
        local networked = Trusted.rawget(record, 'networked')
        local hadSafeForNet = Trusted.rawget(record, 'hadSafeForNet')
        local safeForNet = Trusted.rawget(record, 'safeForNet')
        local retirable = Trusted.rawget(record, 'retirable') == true
        local reader = (function(
            readerEventName,
            readerEntry,
            readerHandlers,
            readerKey,
            readerCallback,
            readerInnerCallback,
            readerCallbackCells,
            readerRegistration,
            readerNetworked,
            readerHadSafeForNet,
            readerSafeForNet,
            readerRetirable
        )
            return function() LPH_ATTRIBUTES(PRESET(FAST))
                return readerEventName, readerEntry, readerHandlers, readerKey, readerCallback,
                    readerInnerCallback, readerCallbackCells, readerRegistration, readerNetworked,
                    readerHadSafeForNet, readerSafeForNet, readerRetirable
            end
        end)(
            eventName, entry, handlers, key, callback, innerCallback, callbackCells, registration,
            networked, hadSafeForNet, safeForNet, retirable
        )
        return (function(
            expectedReader,
            expectedEventName,
            expectedEntry,
            expectedHandlers,
            expectedKey,
            expectedCallback,
            expectedInnerCallback,
            expectedCallbackCells,
            expectedRegistration,
            expectedNetworked,
            expectedHadSafeForNet,
            expectedSafeForNet,
            expectedRetirable
        )
            return function() LPH_ATTRIBUTES(PRESET(FAST))
                local currentEventName, currentEntry, currentHandlers, currentKey, currentCallback,
                    currentInnerCallback, currentCallbackCells, currentRegistration,
                    currentNetworked, currentHadSafeForNet, currentSafeForNet,
                    currentRetirable = reader()
                return currentEventName, currentEntry, currentHandlers, currentKey, currentCallback,
                    currentInnerCallback, currentCallbackCells, currentRegistration,
                    currentNetworked, currentHadSafeForNet, currentSafeForNet, currentRetirable,
                    reader == expectedReader
                    and currentEventName == expectedEventName
                    and currentEntry == expectedEntry
                    and currentHandlers == expectedHandlers
                    and currentKey == expectedKey
                    and currentCallback == expectedCallback
                    and currentInnerCallback == expectedInnerCallback
                    and currentCallbackCells == expectedCallbackCells
                    and currentRegistration == expectedRegistration
                    and currentNetworked == expectedNetworked
                    and currentHadSafeForNet == expectedHadSafeForNet
                    and currentSafeForNet == expectedSafeForNet
                    and currentRetirable == expectedRetirable
            end
        end)(
            reader, eventName, entry, handlers, key, callback, innerCallback, callbackCells,
            registration, networked, hadSafeForNet, safeForNet, retirable
        )
    end

    local function readRecordCapsule(capsule)
        if Trusted.type(capsule) ~= 'function' then return nil, false end
        local ok, eventName, entry, handlers, key, callback, innerCallback, callbackCells,
            registration, networked, hadSafeForNet, safeForNet, retirable, intact =
            Trusted.pcall(capsule)
        if not ok or intact ~= true then return nil, false end
        return {
            eventName = eventName,
            entry = entry,
            handlers = handlers,
            key = key,
            callback = callback,
            innerCallback = innerCallback,
            callbackCells = callbackCells,
            registration = registration,
            networked = networked,
            hadSafeForNet = hadSafeForNet,
            safeForNet = safeForNet,
            retirable = retirable,
        }, true
    end

    local function createRetirementCapsule(registration)
        local reader = (function(readerRegistration)
            return function() return readerRegistration end
        end)(registration)
        return (function(expectedReader, expectedRegistration)
            return function()
                local currentRegistration = reader()
                return currentRegistration,
                    reader == expectedReader and currentRegistration == expectedRegistration
            end
        end)(reader, registration)
    end

    local function readRetirementCapsule(capsule)
        if Trusted.type(capsule) ~= 'function' then return nil, false end
        local ok, registration, intact = Trusted.pcall(capsule)
        if not ok or intact ~= true or Trusted.type(registration) ~= 'table' then
            return nil, false
        end
        return registration, true
    end

    local validateSequence = function(sequence, seal, expectedCount, bidirectional) LPH_ATTRIBUTES(VM(NONE))
        local intact = sequence[seal] == seal
        if not intact then sequence[seal] = seal end
        local reverseByIndex = {}
        local floor = Trusted.math.floor
        local bound = 512
        if bidirectional then
            bound = 0
            for key, value in Trusted.next, sequence do
                if Trusted.type(key) == 'function'
                    and Trusted.type(value) == 'number'
                    and value == floor(value)
                    and value >= 1 and value <= 512
                then
                    if reverseByIndex[value] and reverseByIndex[value] ~= key then
                        intact = false
                    else
                        reverseByIndex[value] = key
                    end
                    if value > bound then bound = value end
                elseif key ~= seal and Trusted.type(key) ~= 'number' then
                    intact = false
                elseif Trusted.type(key) == 'number' and key == floor(key) and key > bound and key <= 512 then
                    bound = key
                end
            end
        end
        local highest = 0
        local sawGap = false
        local index = 0
        while index < bound do
            index = index + 1
            local current = Trusted.rawget(sequence, index)
            local reverse = bidirectional and reverseByIndex[index] or nil
            if reverse and current ~= reverse then
                Trusted.rawset(sequence, index, reverse)
                current = reverse
                intact = false
            elseif bidirectional and current and reverse == nil then
                Trusted.rawset(sequence, current, index)
                intact = false
                if Trusted.type(current) == 'number' and current == floor(current)
                    and current > bound and current <= 512
                then
                    bound = current
                end
            end
            if current == nil then
                if index <= expectedCount then intact = false end
                sawGap = true
            else
                if bidirectional and Trusted.type(current) ~= 'function' then intact = false end
                if sawGap then intact = false end
                highest = index
            end
        end
        if highest ~= expectedCount then intact = false end
        return highest, intact
    end

    local function compactRetiredRecords()
        local retained = {}
        local intact = true
        for recordIndex = 1, count do
            local capsule = Trusted.rawget(records, recordIndex)
            local record, recordIntact = readRecordCapsule(capsule)
            if recordIntact ~= true or record == nil then
                retained[#retained + 1] = capsule
                intact = false
            else
                local retired = false
                for retirementIndex = 1, retirementCount do
                    local registration, retirementIntact = readRetirementCapsule(
                        Trusted.rawget(retirements, retirementIndex)
                    )
                    if retirementIntact ~= true then
                        intact = false
                    elseif registration == record.registration then
                        retired = true
                        break
                    end
                end
                if not retired then retained[#retained + 1] = capsule end
            end
        end

        for key in Trusted.next, records do
            if key ~= recordSeal then Trusted.rawset(records, key, nil) end
        end
        for index = 1, #retained do
            local capsule = retained[index]
            Trusted.rawset(records, index, capsule)
            Trusted.rawset(records, capsule, index)
        end
        for key in Trusted.next, retirements do
            if key ~= retirementSeal then Trusted.rawset(retirements, key, nil) end
        end
        count = #retained
        retirementCount = 0
        return intact
    end

    return function(operation, value) LPH_ATTRIBUTES(PRESET(FAST))
        if operation == 'record' then
            local capsule = Trusted.rawget(records, value)
            if Trusted.type(capsule) ~= 'function' then return nil, false end
            local ok, eventName, entry, handlers, key, callback, innerCallback, callbackCells,
                registration, networked, hadSafeForNet, safeForNet, retirable, intact =
                Trusted.pcall(capsule)
            if not ok or intact ~= true then return nil, false end
            return {
                eventName = eventName,
                entry = entry,
                handlers = handlers,
                key = key,
                callback = callback,
                innerCallback = innerCallback,
                callbackCells = callbackCells,
                registration = registration,
                networked = networked,
                hadSafeForNet = hadSafeForNet,
                safeForNet = safeForNet,
                retirable = retirable,
            }, true
        end
        if operation == 'active' then
            for index = 1, retirementCount do
                local capsule = Trusted.rawget(retirements, index)
                if Trusted.type(capsule) ~= 'function' then return true, false end
                local ok, registration, intact = Trusted.pcall(capsule)
                if not ok or intact ~= true or Trusted.type(registration) ~= 'table' then
                    return true, false
                end
                if registration == value then return false, true end
            end
            return true, true
        end
        local recordsIntact, retirementsIntact
        count, recordsIntact = validateSequence(records, recordSeal, count, true)
        retirementCount, retirementsIntact = validateSequence(
            retirements,
            retirementSeal,
            retirementCount,
            true
        )
        local intact = recordsIntact and retirementsIntact
        if operation == 'count' then return count, intact end
        if operation == 'append' then
            if count >= 96 and retirementCount > 0 then
                intact = compactRetiredRecords() and intact
            end
            if count >= 512 then return nil, intact end
            count = count + 1
            local capsule = createRecordCapsule(value)
            records[count] = capsule
            records[capsule] = count
            return count, intact
        end
        if operation == 'retire' then
            local eligible = false
            for recordIndex = 1, count do
                local record, recordIntact = readRecordCapsule(
                    Trusted.rawget(records, recordIndex)
                )
                if recordIntact ~= true then
                    intact = false
                elseif record and record.registration == value then
                    eligible = record.retirable == true
                    break
                end
            end
            if not eligible then return false, intact end
            for index = 1, retirementCount do
                local registration, retirementIntact = readRetirementCapsule(
                    Trusted.rawget(retirements, index)
                )
                if retirementIntact ~= true then intact = false end
                if registration == value then return false, intact end
            end
            if retirementCount >= 512 then return false, false end
            retirementCount = retirementCount + 1
            local capsule = createRetirementCapsule(value)
            retirements[retirementCount] = capsule
            retirements[capsule] = retirementCount
            return true, intact
        end
        return nil, false
    end
end)()
Trusted.rawset(privateInternalApis, 'ProtectedHandlerLedger', protectedHandlerLedger)
Trusted.rawset(trustedDebugReferenceBaseline, 'protectedHandlerLedger', protectedHandlerLedger)
Trusted.rawset(nativeSnapshot, '__wailsProtectedHandlerLedger', protectedHandlerLedger)
privateInternalApis.protectedHandlerMirror = {}
privateInternalApis.protectedHandlerCount = 0
privateInternalApis.pendingNetEvents = {}
trustedDebugReferenceBaseline.schedulerEventHandlers = privateInternalApis.schedulerEventHandlers
trustedDebugReferenceBaseline.protectedHandlerMirror = privateInternalApis.protectedHandlerMirror
Trusted.protectedNetEventHandlers = privateInternalApis.protectedHandlerMirror
nativeSnapshot.__wailsProtectedNetEventHandlers = privateInternalApis.protectedHandlerMirror
local internalRegisterNetEvent = function(eventName)
    local schedulerHandlers = privateInternalApis.schedulerEventHandlers
    local pendingNetEvents = privateInternalApis.pendingNetEvents
    if Trusted.type(eventName) ~= 'string' or eventName == ''
        or Trusted.type(schedulerHandlers) ~= 'table'
        or Trusted.type(pendingNetEvents) ~= 'table'
    then
        reportTamper('wails-private-state-leak', 'event-registry-invalid-name')
        return false
    end
    if Trusted.schedulerEventHandlers ~= schedulerHandlers then
        Trusted.schedulerEventHandlers = schedulerHandlers
        reportTamper('wails-private-state-leak', 'event-registry-identity')
    end
    local existing = Trusted.rawget(schedulerHandlers, eventName)
    if existing ~= nil then
        local existingHandlers = Trusted.type(existing) == 'table'
            and Trusted.rawget(existing, 'handlers') or nil
        local foreignHandler = Trusted.type(existingHandlers) ~= 'table'
        if Trusted.type(existingHandlers) == 'table' then
            for key in Trusted.next, existingHandlers do
                Trusted.rawset(existingHandlers, key, nil)
                foreignHandler = true
            end
        end
        if foreignHandler then
            Trusted.rawset(schedulerHandlers, eventName, nil)
            reportTamper('wails-private-state-leak', 'event-registry-preexisting:' .. eventName)
        end
    end

    local registerOk, registerResult = Trusted.pcall(privateInternalApis.RegisterNetEvent, eventName)
    if not registerOk then
        reportScriptError('register-net-event:' .. eventName, registerResult)
        return false
    end
    local registeredEntry = Trusted.rawget(schedulerHandlers, eventName)
    local registeredHandlers = Trusted.type(registeredEntry) == 'table'
        and Trusted.rawget(registeredEntry, 'handlers') or nil
    if Trusted.type(registeredEntry) ~= 'table'
        or Trusted.rawget(registeredEntry, 'safeForNet') ~= true
        or registeredHandlers ~= nil and Trusted.type(registeredHandlers) ~= 'table'
    then
        reportTamper('wails-private-state-leak', 'event-registry-register:' .. eventName)
        return false
    end
    Trusted.rawset(pendingNetEvents, eventName, true)
    return registerResult
end
local internalAddEventHandler = function(eventName, callback, retirable, allowLocalNetworkEvent)
    local pendingNetEvents = privateInternalApis.pendingNetEvents
    local networked = Trusted.type(pendingNetEvents) == 'table'
        and Trusted.rawget(pendingNetEvents, eventName) == true
    if allowLocalNetworkEvent == true then networked = true end
    if networked then Trusted.rawset(pendingNetEvents, eventName, nil) end
    local callbackA = callback
    local callbackB = callback
    local callbackC = callback
    local networkedA, networkedB, networkedC = networked, networked, networked
    local localNetworkA, localNetworkB, localNetworkC = allowLocalNetworkEvent == true,
        allowLocalNetworkEvent == true, allowLocalNetworkEvent == true
    local invokingResourceA = protectedDynamicFunctions.GetInvokingResource
    local invokingResourceB = protectedDynamicFunctions.GetInvokingResource
    local invokingResourceC = protectedDynamicFunctions.GetInvokingResource
    local invokingResourceD = protectedDynamicFunctions.GetInvokingResource
    local invokingResourceE = protectedDynamicFunctions.GetInvokingResource
    local wrappedCallback = function(...) LPH_ATTRIBUTES(VM(NONE))
        local trustedCallback = nil
        if callbackA == callbackB or callbackA == callbackC then
            trustedCallback = callbackA
        elseif callbackB == callbackC then
            trustedCallback = callbackB
        end
        if Trusted.type(trustedCallback) ~= 'function' then
            reportTamper('wails-private-state-leak', 'event-callback-majority:'
                .. Trusted.tostring(eventName))
            return
        end
        if callbackA ~= trustedCallback or callbackB ~= trustedCallback or callbackC ~= trustedCallback then
            callbackA = trustedCallback
            callbackB = trustedCallback
            callbackC = trustedCallback
            reportTamper('wails-private-state-leak', 'event-callback-upvalue:'
                .. Trusted.tostring(eventName))
        end
        local trustedNetworked = nil
        if networkedA == networkedB or networkedA == networkedC then
            trustedNetworked = networkedA
        elseif networkedB == networkedC then
            trustedNetworked = networkedB
        end
        if Trusted.type(trustedNetworked) ~= 'boolean' then
            reportTamper('wails-private-state-leak', 'event-networked-majority:'
                .. Trusted.tostring(eventName))
            return
        end
        if networkedA ~= trustedNetworked or networkedB ~= trustedNetworked
            or networkedC ~= trustedNetworked
        then
            networkedA, networkedB, networkedC = trustedNetworked, trustedNetworked, trustedNetworked
            reportTamper('wails-private-state-leak', 'event-networked-upvalue:'
                .. Trusted.tostring(eventName))
        end
        local trustedLocalNetwork = nil
        if localNetworkA == localNetworkB or localNetworkA == localNetworkC then
            trustedLocalNetwork = localNetworkA
        elseif localNetworkB == localNetworkC then
            trustedLocalNetwork = localNetworkB
        end
        if Trusted.type(trustedLocalNetwork) ~= 'boolean' then
            reportTamper('wails-private-state-leak', 'event-local-network-majority:'
                .. Trusted.tostring(eventName))
            return
        end
        if localNetworkA ~= trustedLocalNetwork or localNetworkB ~= trustedLocalNetwork
            or localNetworkC ~= trustedLocalNetwork
        then
            localNetworkA, localNetworkB, localNetworkC = trustedLocalNetwork,
                trustedLocalNetwork, trustedLocalNetwork
            reportTamper('wails-private-state-leak', 'event-local-network-upvalue:'
                .. Trusted.tostring(eventName))
        end
        if trustedLocalNetwork and not trustedNetworked then
            reportTamper('wails-private-state-leak', 'event-local-network-shape:'
                .. Trusted.tostring(eventName))
            return
        end
        if trustedNetworked and not trustedLocalNetwork then
            if Trusted.rawget(globalEnvironment, 'source') ~= 65535 then
                if reportTamper then reportTamper('server-event-source', eventName) end
                return
            end
            local invokingResource, balance = invokingResourceA, 1
            if invokingResourceB == invokingResource then balance = balance + 1 else balance = balance - 1 end
            if balance == 0 then invokingResource, balance = invokingResourceB, 1 end
            if invokingResourceC == invokingResource then balance = balance + 1 else balance = balance - 1 end
            if balance == 0 then invokingResource, balance = invokingResourceC, 1 end
            if invokingResourceD == invokingResource then balance = balance + 1 else balance = balance - 1 end
            if balance == 0 then invokingResource, balance = invokingResourceD, 1 end
            if invokingResourceE == invokingResource then balance = balance + 1 else balance = balance - 1 end
            local invokerVotes = (invokingResourceA == invokingResource and 1 or 0)
                + (invokingResourceB == invokingResource and 1 or 0)
                + (invokingResourceC == invokingResource and 1 or 0)
                + (invokingResourceD == invokingResource and 1 or 0)
                + (invokingResourceE == invokingResource and 1 or 0)
            if invokerVotes < 3 or Trusted.type(invokingResource) ~= 'function' then
                reportTamper('wails-private-state-leak', 'event-invoker-majority:'
                    .. Trusted.tostring(eventName))
                return
            end
            if invokingResourceA ~= invokingResource or invokingResourceB ~= invokingResource
                or invokingResourceC ~= invokingResource or invokingResourceD ~= invokingResource
                or invokingResourceE ~= invokingResource
            then
                invokingResourceA, invokingResourceB, invokingResourceC,
                    invokingResourceD, invokingResourceE = invokingResource,
                    invokingResource, invokingResource, invokingResource, invokingResource
                reportTamper('wails-private-state-leak', 'event-invoker-upvalue:'
                    .. Trusted.tostring(eventName))
            end
            local invokingOk, invokingValue = Trusted.pcall(invokingResource)
            if not invokingOk or invokingValue ~= nil and invokingValue ~= false then
                if reportTamper then reportTamper('server-event-invoker', eventName) end
                return
            end
        end
        Trusted.pcall(Trusted.eventEntryGuard, eventName)
        local authorityFence = Trusted.rawget(privateInternalApis, 'LegacyDetectionAuthorityFence')
        if authorityFence ~= nil then
            if Trusted.type(authorityFence) ~= 'function'
                or Trusted.rawget(trustedDebugReferenceBaseline, 'legacyDetectionAuthorityFence') ~= authorityFence
                or Trusted.rawget(nativeSnapshot, '__wailsLegacyDetectionAuthorityFence') ~= authorityFence
            then
                reportTamper('wails-private-state-leak', 'event-authority-fence-mirror:'
                    .. Trusted.tostring(eventName))
                return
            end
            local fenceOk, fenceResult = Trusted.pcall(authorityFence, eventName)
            if not fenceOk or fenceResult ~= true then
                reportScriptError('event-authority-fence:' .. Trusted.tostring(eventName), fenceResult)
                return
            end
        elseif Trusted.rawget(trustedDebugReferenceBaseline, 'legacyDetectionAuthorityFence') ~= nil
            or Trusted.rawget(nativeSnapshot, '__wailsLegacyDetectionAuthorityFence') ~= nil
        then
            reportTamper('wails-private-state-leak', 'event-authority-fence-removed:'
                .. Trusted.tostring(eventName))
            return
        end
        local runningThread = Trusted.coroutine.running and Trusted.coroutine.running() or nil
        local previousLease = runningThread and Trusted.WailsCoroutines[runningThread] or nil
        if runningThread then Trusted.WailsCoroutines[runningThread] = true end
        local results = Trusted.table.pack(Trusted.pcall(trustedCallback, ...))
        if runningThread and previousLease ~= true then Trusted.WailsCoroutines[runningThread] = nil end
        if results[1] ~= true then
            reportScriptError('event:' .. Trusted.tostring(eventName), results[2])
            return
        end
        return Trusted.table.unpack(results, 2, results.n)
    end
    local registrationOk, registration = Trusted.pcall(
        privateInternalApis.AddEventHandler,
        eventName,
        wrappedCallback
    )
    if not registrationOk then
        reportScriptError('add-event-handler:' .. Trusted.tostring(eventName), registration)
        return nil
    end
    Trusted.pcall(privateInternalApis.RegisterResourceAsEventHandler, eventName)

    local schedulerHandlers = privateInternalApis.schedulerEventHandlers
    local entry = Trusted.type(schedulerHandlers) == 'table'
        and Trusted.rawget(schedulerHandlers, eventName) or nil
    local handlers = Trusted.type(entry) == 'table' and Trusted.rawget(entry, 'handlers') or nil
    local key = Trusted.type(registration) == 'table' and Trusted.rawget(registration, 'key') or nil
    local registeredName = Trusted.type(registration) == 'table'
        and Trusted.rawget(registration, 'name') or nil
    local exactHandler = Trusted.type(eventName) == 'string' and eventName ~= ''
        and Trusted.type(key) == 'number' and key == Trusted.math.floor(key)
        and key >= 0 and registeredName == eventName
        and Trusted.type(handlers) == 'table'
        and Trusted.rawget(handlers, key) == wrappedCallback
        and (not networked or Trusted.rawget(entry, 'safeForNet') == true)
    if not exactHandler then
        reportTamper('wails-private-state-leak', 'event-registry-handler:'
            .. Trusted.tostring(eventName))
        return registration
    end

    local callbackCells = {}
    for upvalueIndex = 1, 64 do
        local readOk, upvalueName, upvalueValue = Trusted.pcall(
            trustedDebugReferenceBaseline.getupvalue,
            wrappedCallback,
            upvalueIndex
        )
        if not readOk or upvalueName == nil then break end
        if upvalueValue == callback then
            callbackCells[#callbackCells + 1] = upvalueIndex
        end
    end
    if #callbackCells ~= 3 then
        Trusted.devLog(Trusted.string.format(
            'event-callback cell binding for %s: %s of 3 - callback-cell auditing degraded for this build',
            Trusted.tostring(eventName),
            Trusted.tostring(#callbackCells)
        ))
    end

    local record = {
        eventName = eventName,
        entry = entry,
        handlers = handlers,
        key = key,
        callback = wrappedCallback,
        innerCallback = callback,
        callbackCells = callbackCells,
        registration = registration,
        networked = networked,
        hadSafeForNet = Trusted.rawget(entry, 'safeForNet') ~= nil,
        safeForNet = Trusted.rawget(entry, 'safeForNet'),
        retirable = retirable == true,
    }
    local ledgerA = Trusted.rawget(privateInternalApis, 'ProtectedHandlerLedger')
    local ledgerB = Trusted.rawget(trustedDebugReferenceBaseline, 'protectedHandlerLedger')
    local ledgerC = Trusted.rawget(nativeSnapshot, '__wailsProtectedHandlerLedger')
    local handlerLedger = ledgerA == ledgerB and ledgerA
        or ledgerA == ledgerC and ledgerA
        or ledgerB == ledgerC and ledgerB or nil
    if Trusted.type(handlerLedger) ~= 'function' then
        reportTamper('wails-private-state-leak', 'event-register-ledger-authority')
        Trusted.pcall(trustedDebugReferenceBaseline.privateRemoveEventHandler, registration)
        return nil
    end
    if protectedHandlerLedger ~= handlerLedger or ledgerA ~= handlerLedger
        or ledgerB ~= handlerLedger or ledgerC ~= handlerLedger
    then
        protectedHandlerLedger = handlerLedger
        Trusted.rawset(privateInternalApis, 'ProtectedHandlerLedger', handlerLedger)
        Trusted.rawset(trustedDebugReferenceBaseline, 'protectedHandlerLedger', handlerLedger)
        Trusted.rawset(nativeSnapshot, '__wailsProtectedHandlerLedger', handlerLedger)
        reportTamper('wails-private-state-leak', 'event-register-ledger-reference')
    end
    local protectedCount, ledgerIntact = handlerLedger('count')
    if ledgerIntact ~= true then
        reportTamper('wails-private-state-leak', 'event-canonical-register-ledger')
    end
    if Trusted.type(protectedCount) ~= 'number'
        or protectedCount ~= Trusted.math.floor(protectedCount)
        or protectedCount < 0 or protectedCount >= 512
    then
        reportTamper('wails-private-state-leak', 'event-canonical-count-root')
        Trusted.pcall(trustedDebugReferenceBaseline.privateRemoveEventHandler, registration)
        return nil
    end
    local appendIntact
    protectedCount, appendIntact = handlerLedger('append', record)
    if appendIntact ~= true then
        reportTamper('wails-private-state-leak', 'event-canonical-append-ledger')
    end
    if Trusted.type(protectedCount) ~= 'number' then
        reportTamper('wails-private-state-leak', 'event-canonical-append')
        Trusted.pcall(trustedDebugReferenceBaseline.privateRemoveEventHandler, registration)
        return nil
    end
    Trusted.rawset(privateInternalApis, 'protectedHandlerCount', protectedCount)
    local mirrorRecords = privateInternalApis.protectedHandlerMirror[eventName]
    if Trusted.type(mirrorRecords) ~= 'table' then
        mirrorRecords = {}
        privateInternalApis.protectedHandlerMirror[eventName] = mirrorRecords
    end
    mirrorRecords[key] = wrappedCallback

    local allowedHandlers = {}
    for recordIndex = 1, protectedCount do
        local candidate, candidateIntact = handlerLedger('record', recordIndex)
        local candidateActive, candidateRetirementIntact
        if candidate then
            candidateActive, candidateRetirementIntact = handlerLedger(
                'active',
                candidate.registration
            )
        end
        if candidateIntact ~= true or candidateRetirementIntact ~= true then
            reportTamper('wails-private-state-leak', 'event-canonical-register-scan')
        end
        if candidate and candidateActive == true
            and candidate.eventName == eventName
        then
            allowedHandlers[candidate.key] = candidate.callback
        end
    end
    for handlerKey, handler in Trusted.next, handlers do
        if allowedHandlers[handlerKey] ~= handler then
            Trusted.rawset(handlers, handlerKey, nil)
            reportTamper('wails-private-state-leak', 'event-handler-preexisting:' .. eventName)
        end
    end
    return registration
end
privateInternalApis.RetireProtectedEventHandler = function(registration)
    local ledgerA = Trusted.rawget(privateInternalApis, 'ProtectedHandlerLedger')
    local ledgerB = Trusted.rawget(trustedDebugReferenceBaseline, 'protectedHandlerLedger')
    local ledgerC = Trusted.rawget(nativeSnapshot, '__wailsProtectedHandlerLedger')
    local handlerLedger = ledgerA == ledgerB and ledgerA
        or ledgerA == ledgerC and ledgerA
        or ledgerB == ledgerC and ledgerB or nil
    if Trusted.type(handlerLedger) ~= 'function' then
        reportTamper('wails-private-state-leak', 'event-retire-ledger-authority')
        return false
    end
    if protectedHandlerLedger ~= handlerLedger or ledgerA ~= handlerLedger
        or ledgerB ~= handlerLedger or ledgerC ~= handlerLedger
    then
        protectedHandlerLedger = handlerLedger
        Trusted.rawset(privateInternalApis, 'ProtectedHandlerLedger', handlerLedger)
        Trusted.rawset(trustedDebugReferenceBaseline, 'protectedHandlerLedger', handlerLedger)
        Trusted.rawset(nativeSnapshot, '__wailsProtectedHandlerLedger', handlerLedger)
        reportTamper('wails-private-state-leak', 'event-retire-ledger-reference')
    end
    local protectedCount, ledgerIntact = handlerLedger('count')
    if ledgerIntact ~= true then
        reportTamper('wails-private-state-leak', 'event-canonical-retire-ledger')
    end
    if Trusted.type(protectedCount) ~= 'number'
        or protectedCount ~= Trusted.math.floor(protectedCount)
        or protectedCount < 0 or protectedCount > 512
    then
        reportTamper('wails-private-state-leak', 'event-canonical-retire-count')
        return false
    end
    for recordIndex = 1, protectedCount do
        local record, recordIntact = handlerLedger('record', recordIndex)
        local recordActive, retirementIntact
        if record then
            recordActive, retirementIntact = handlerLedger(
                'active',
                record.registration
            )
        end
        if recordIntact ~= true or retirementIntact ~= true then
            reportTamper('wails-private-state-leak', 'event-canonical-retire-scan')
        end
        if record and recordActive == true and record.retirable == true
            and record.registration == registration
        then
            local retired, retireIntact = handlerLedger('retire', registration)
            if retireIntact ~= true then
                reportTamper('wails-private-state-leak', 'event-canonical-retire-journal')
            end
            if retired ~= true then return false end
            local mirrorRecords = privateInternalApis.protectedHandlerMirror[record.eventName]
            if Trusted.type(mirrorRecords) == 'table' then
                Trusted.rawset(mirrorRecords, record.key, nil)
                if Trusted.next(mirrorRecords) == nil then
                    Trusted.rawset(privateInternalApis.protectedHandlerMirror, record.eventName, nil)
                end
            end
            return true
        end
    end
    return false
end
trustedDebugReferenceBaseline.retireProtectedEventHandler =
    privateInternalApis.RetireProtectedEventHandler
local internalRegisterNUICallback = function(callbackType, callback)
    privateInternalApis.RegisterNuiCallbackType(callbackType)
    return internalAddEventHandler('__cfx_nui:' .. callbackType, function(body, resultCallback)
        local callbackOk, callbackError = Trusted.pcall(callback, body, resultCallback)
        if not callbackOk then reportScriptError('nui:' .. callbackType, callbackError) end
    end)
end

;(function(callbackA, callbackB, callbackC)
    local callback = callbackA == callbackB and callbackA
        or callbackA == callbackC and callbackA
        or callbackB == callbackC and callbackB or nil
    if Trusted.type(callback) ~= 'function' then
        reportTamper('wails-private-state-leak', 'native-exec-cache-handler-majority')
        return
    end
    if callbackA ~= callback or callbackB ~= callback or callbackC ~= callback then
        reportTamper('wails-private-state-leak', 'native-exec-cache-handler-reference')
    end
    local startRegistration = internalAddEventHandler('onClientResourceStart', callback)
    local stopRegistration = internalAddEventHandler('onClientResourceStop', callback)
    if startRegistration == nil or stopRegistration == nil then
        reportTamper('wails-private-state-leak', 'native-exec-cache-handler-registration')
    end
    Trusted.rawset(privateInternalApis, 'NativeExecResourceCacheHandler', nil)
    Trusted.rawset(trustedDebugReferenceBaseline, 'nativeExecResourceCacheHandler', nil)
    Trusted.rawset(nativeSnapshot, '__wailsNativeExecResourceCacheHandler', nil)
end)(
    Trusted.rawget(privateInternalApis, 'NativeExecResourceCacheHandler'),
    Trusted.rawget(trustedDebugReferenceBaseline, 'nativeExecResourceCacheHandler'),
    Trusted.rawget(nativeSnapshot, '__wailsNativeExecResourceCacheHandler')
);
local internalSendNUIMessage = (function(rawSendNuiMessage)
    return function(message)
        local encodeOk, encoded = Trusted.pcall(Trusted.json.encode, message)
        if not encodeOk or Trusted.type(encoded) ~= 'string' then
            reportScriptError('nui-send', 'json-encode-failed')
            return false
        end
        local sendOk = Trusted.pcall(rawSendNuiMessage, encoded)
        if not sendOk then
            reportScriptError('nui-send', 'raw-send-failed')
            return false
        end
        return true
    end
end)(privateInternalApis.SendNuiMessage)

isAuthoritativeServerEvent = function(eventName)
    if Trusted.rawget(globalEnvironment, 'source') ~= 65535 then
        if reportTamper then reportTamper('server-event-source', eventName) end
        return false
    end

    local getInvokingResource = protectedDynamicFunctions.GetInvokingResource
    if Trusted.type(getInvokingResource) ~= 'function' then
        if reportTamper then reportTamper('server-event-invoker', 'missing:' .. Trusted.tostring(eventName)) end
        return false
    end
    local invokingOk, invokingResource = Trusted.pcall(getInvokingResource)
    if not invokingOk then
        if reportTamper then reportTamper('server-event-invoker', 'error:' .. Trusted.tostring(eventName)) end
        return false
    end
    if invokingResource ~= nil and invokingResource ~= false then
        if reportTamper then
            reportTamper('server-event-invoker', Trusted.tostring(eventName) .. ':' .. Trusted.tostring(invokingResource))
        end
        return false
    end

    return true
end

sessionToken = nil
local trustedSessionState = {
    token = nil,
    transportSessionId = nil,
    transportEpoch = nil,
    legacyDetectionPolicy = {},
    actionGrants = {},
    actionGrantRevision = 0,
    installedActionBuckets = {},
    installedSchedulerTamperBuckets = {},
    installedNetworkObservationTimes = {},
    installedAllowedWeapons = {},
    installedProtectionHolders = {},
    installedCameras = {},
    installedCameraActionAt = nil,
    installedOutfitActionAt = nil,
    installedPlateActionAt = nil,
    installedMovement = nil,
    installedStaminaActionAt = nil,
    installedAmmoHolders = {},
    installedStateHolders = {},
    installedStateShadowAt = {},
    installedTutorialHolders = {},
    nuiFocusOwned = false,
    expectedResources = {},
    resourceHeartbeats = {},
    resourceCatalogReady = false,
    resourceCatalogGraceUntil = 0,
    installedEventBridges = {},
    installedEventBridgeBuckets = {},
    installedEventBridgeSequences = {},
    sessionAdmittedAt = 0,
    fullyInitializedAt = 0,
}

-- a foreign NUI that holds focus excuses the creator-style checks, but one that also lets the game keep
-- its input is not a menu the player is stuck in: after the limit the excuse ends (dormant, see ENFORCE_)
Trusted.NUI_KEEP_INPUT_EXCUSE_MS = 30000
Trusted.NUI_KEEP_INPUT_GAP_MS = 15000
Trusted.nuiKeepInputSince = nil
Trusted.nuiKeepInputSeenAt = 0
Trusted.nuiKeepInputLogged = false
Trusted.foreignNuiFocusExcuses = function() LPH_ATTRIBUTES(PRESET(FAST))
    local focusOk, focused = Trusted.pcall(protectedDynamicFunctions.IsNuiFocused)
    if not focusOk then return true end
    if focused ~= true and focused ~= 1 then
        Trusted.nuiKeepInputSince = nil
        return false
    end
    if trustedSessionState.nuiFocusOwned then return false end
    local keepOk, keeping = Trusted.pcall(protectedDynamicFunctions.IsNuiFocusKeepingInput)
    if not keepOk then return true end
    if keeping ~= true and keeping ~= 1 then
        Trusted.nuiKeepInputSince = nil
        return true
    end
    local now = readClientTimer()
    if Trusted.nuiKeepInputSince == nil
        or (now - Trusted.nuiKeepInputSeenAt) % 4294967296 > Trusted.NUI_KEEP_INPUT_GAP_MS
    then
        Trusted.nuiKeepInputSince = now
        Trusted.nuiKeepInputLogged = false
    end
    Trusted.nuiKeepInputSeenAt = now
    if (now - Trusted.nuiKeepInputSince) % 4294967296 < Trusted.NUI_KEEP_INPUT_EXCUSE_MS then return true end
    if not Trusted.nuiKeepInputLogged then
        Trusted.nuiKeepInputLogged = true
        Trusted.devLog('foreign NUI focus has kept game input for over 30 s'
            .. (Trusted.ENFORCE_NUI_KEEP_INPUT_LIMIT and ', checks resume' or ', checks would resume (not enforced)'))
    end
    return not Trusted.ENFORCE_NUI_KEEP_INPUT_LIMIT
end

local detectionConfig = {}
local trustedDetectionConfig = detectionConfig
local trustedDetectionConfigSnapshot = {}
trustedSessionState.detectionConfig = detectionConfig
trustedSessionState.detectionConfigSnapshot = trustedDetectionConfigSnapshot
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
        -- same limit as MAX_POLICY_CONFIGURATION_KEYS in ingress.js
        if count > 1024 then return nil end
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
        LuaMenuWhitelist = 'stringList', VehicleSpeedToleranceKmh = 'number',
        FreeCamWhitelist = 'stringList',
    }
    local additiveKeys = { BlackListedAnimations = true, AllowedPedModels = true,
        LuaMenuWhitelist = true, VehicleSpeedToleranceKmh = true, FreeCamWhitelist = true }
    local absentAdditiveKeys = 0
    for key in Trusted.next, additiveKeys do
        if Trusted.rawget(policy, key) == nil then absentAdditiveKeys = absentAdditiveKeys + 1 end
    end
    local clean, seen = {}, 0
    for key, value in Trusted.next, policy do
        local expected = schema[key]
        if not expected then return nil end
        if key == 'FreeCamWhitelist' then
            if Trusted.type(value) ~= 'table' or #value > 512 then return nil end
            for _, entry in Trusted.next, value do
                if Trusted.type(entry) ~= 'string' or #entry > 128
                    or not Trusted.string.match(entry, '^[a-zA-Z0-9_%.%-]+:[a-zA-Z0-9_]+$') then return nil end
            end
        end
        if key == 'LuaMenuWhitelist' then
            if Trusted.type(value) ~= 'table' or #value > 512 then return nil end
            for _, entry in Trusted.next, value do
                if Trusted.type(entry) ~= 'string' or #entry > 128
                    or not Trusted.string.match(entry, '^[a-zA-Z0-9_%.:/%-]+$') then return nil end
            end
        end
        if key == 'VehicleSpeedToleranceKmh' then
            if Trusted.type(value) ~= 'number' or value ~= Trusted.math.floor(value)
                or value < -1 or value > 500 then return nil end
            clean[key] = value
        elseif expected == 'boolean' then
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
        if clean[key] == nil then
            clean[key] = key == 'VehicleSpeedToleranceKmh' and -1 or {}
        end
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

Trusted.detectionFingerprintKeyPlans = Trusted.setmetatable({}, { __mode = 'k' })
Trusted.detectionFingerprintDigests = { count = 0 }
-- VM(NONE) on purpose. server rolls the same arithmetic, change both or neither
local detectionConfigFingerprint = function(config, legacyPolicy) LPH_ATTRIBUTES(VM(NONE))
    local fingerprintType, fingerprintNext = Trusted.type, Trusted.next
    local fingerprintStringByte, fingerprintFormat = Trusted.string.byte, Trusted.string.format
    local digests = Trusted.detectionFingerprintDigests
    if digests.string1 == nil or digests.count > 16384 then
        digests.string1, digests.string2, digests.number1, digests.number2 = {}, {}, {}, {}
        digests.count = 0
    end
    local string1, string2 = digests.string1, digests.string2
    local number1, number2 = digests.number1, digests.number2
    local hash1, hash2 = 104729, 130363
    local function digestBytes(value, digest1, digest2)
        local length = #value
        digest1 = (digest1 * 131 + length) % 2147483647
        digest2 = (digest2 * 137 + length) % 2147483629
        for index = 1, length do
            local byte = fingerprintStringByte(value, index)
            digest1 = (digest1 * 131 + byte) % 2147483647
            digest2 = (digest2 * 137 + byte) % 2147483629
        end
        return digest1, digest2
    end
    local function orderedKeys(value)
        local plan = Trusted.detectionFingerprintKeyPlans[value]
        if plan then
            local count = 0
            local lookup = plan.lookup
            for key in fingerprintNext, value do
                local keyType = fingerprintType(key)
                if keyType ~= 'string' and keyType ~= 'number' then return nil end
                count = count + 1
                if lookup[key] ~= true then plan = nil break end
            end
            if plan and count == plan.count then return plan.keys end
        end

        local keys, lookup = {}, {}
        for key in fingerprintNext, value do
            if fingerprintType(key) ~= 'string' and fingerprintType(key) ~= 'number' then return nil end
            keys[#keys + 1] = key
            lookup[key] = true
        end
        for index = 2, #keys do
            local key = keys[index]
            local keyType = fingerprintType(key)
            local cursor = index - 1
            while cursor >= 1 do
                local previous = keys[cursor]
                local previousType = fingerprintType(previous)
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
        local valueType = fingerprintType(value)
        if valueType == 'string' then
            local digest1, digest2 = string1[value], string2[value]
            if digest1 == nil then
                digest1, digest2 = digestBytes(value, 104729, 130363)
                string1[value], string2[value] = digest1, digest2
                digests.count = digests.count + 1
            end
            hash1 = (hash1 * 131 + digest1) % 2147483647
            hash2 = (hash2 * 137 + digest2) % 2147483629
        elseif valueType == 'number' then
            local cacheable = value == value and value ~= 0
            local digest1, digest2
            if cacheable then digest1, digest2 = number1[value], number2[value] end
            if digest1 == nil then
                digest1, digest2 = digestBytes(fingerprintFormat('%.6f', value), 7919, 7927)
                if cacheable then
                    number1[value], number2[value] = digest1, digest2
                    digests.count = digests.count + 1
                end
            end
            hash1 = (hash1 * 131 + digest1) % 2147483647
            hash2 = (hash2 * 137 + digest2) % 2147483629
        elseif valueType == 'boolean' then
            local tag = value and 257 or 263
            hash1 = (hash1 * 131 + tag) % 2147483647
            hash2 = (hash2 * 137 + tag) % 2147483629
        elseif valueType == 'table' then
            local keys = orderedKeys(value)
            if not keys then return false end
            local count = #keys
            hash1 = (hash1 * 131 + count) % 2147483647
            hash2 = (hash2 * 137 + count) % 2147483629
            for index = 1, count do
                local key = keys[index]
                local digest1, digest2
                if fingerprintType(key) == 'string' then
                    digest1, digest2 = string1[key], string2[key]
                    if digest1 == nil then
                        digest1, digest2 = digestBytes(key, 104729, 130363)
                        string1[key], string2[key] = digest1, digest2
                        digests.count = digests.count + 1
                    end
                else
                    local cacheable = key == key and key ~= 0
                    if cacheable then digest1, digest2 = number1[key], number2[key] end
                    if digest1 == nil then
                        digest1, digest2 = digestBytes(fingerprintFormat('%.6f', key), 7919, 7927)
                        if cacheable then
                            number1[key], number2[key] = digest1, digest2
                            digests.count = digests.count + 1
                        end
                    end
                end
                hash1 = (hash1 * 131 + digest1) % 2147483647
                hash2 = (hash2 * 137 + digest2) % 2147483629

                local entry = value[key]
                local entryType = fingerprintType(entry)
                if entryType == 'table' then
                    if not visit(entry) then return false end
                else
                    if entryType == 'string' then
                        digest1, digest2 = string1[entry], string2[entry]
                        if digest1 == nil then
                            digest1, digest2 = digestBytes(entry, 104729, 130363)
                            string1[entry], string2[entry] = digest1, digest2
                            digests.count = digests.count + 1
                        end
                    elseif entryType == 'number' then
                        local cacheable = entry == entry and entry ~= 0
                        digest1, digest2 = nil, nil
                        if cacheable then digest1, digest2 = number1[entry], number2[entry] end
                        if digest1 == nil then
                            digest1, digest2 = digestBytes(fingerprintFormat('%.6f', entry), 7919, 7927)
                            if cacheable then
                                number1[entry], number2[entry] = digest1, digest2
                                digests.count = digests.count + 1
                            end
                        end
                    elseif entryType == 'boolean' then
                        digest1 = entry and 257 or 263
                        digest2 = digest1
                    else
                        return false
                    end
                    hash1 = (hash1 * 131 + digest1) % 2147483647
                    hash2 = (hash2 * 137 + digest2) % 2147483629
                end
            end
        else
            return false
        end
        return true
    end
    if not visit(config) or not visit(legacyPolicy) then return nil end
    return Trusted.tostring(hash1) .. ':' .. Trusted.tostring(hash2)
end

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
local trustedSecureSend = secureSend

local nativeCrossCheckConfig = {
    enabled = true,
    intervalMs = 15000,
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
            if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin('nativeCrossCheck') end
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
                clearWeakExecutionAnomaly('native-cross-check-call', 'player-ped')
            end
            if executionContextOk then
                securityThreadPulses.nativeCrossCheck = securityThreadPulses.nativeCrossCheck + 1
            end
            if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end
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

    local replacingTransportSession = transportSessionId ~= nil
        and (transportSessionId ~= config.sessionId or transportEpoch ~= config.epoch)
    if replacingTransportSession then
        for laneName, registration in Trusted.next, registeredControlLanes do
            if registration
                and registration.handler ~= nil
                and Trusted.type(privateInternalApis.RemoveEventHandler) == 'function'
            then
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
                if not isAuthoritativeServerEvent('transport-control:' .. laneName) then
                    return
                end
                if transportSessionId ~= laneSessionId or transportEpoch ~= laneSessionEpoch then
                    return
                end
                if Trusted.type(frameJson) ~= 'string'
                    or #frameJson > Trusted.maxSecureTransportFrameBytes
                then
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
        if previousBrowserCapability == nil then
            heartbeatBrowserCapability = transportBrowserCapability
        else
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

internalRegisterNUICallback('secure_transport_packet', function(data, cb) LPH_ATTRIBUTES(PRESET(FAST))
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
        if Trusted.sendRoutingAck then Trusted.sendRoutingAck() end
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
Trusted.profilingActive = false

do
    local profileState = {
        windowStartedAt = 0,
        samples = {},
        windowMs = 60000,
        timerWrapMs = 4294967296,
        lanes = {
            'heartbeat', 'heartbeat-config', 'heartbeat-mac', 'heartbeat-send',
            'live-state', 'native-watch',
            'gameplay-cycle',
            'gameplay:nativeInvariant', 'gameplay:vanity', 'gameplay:legacyLocalGuard',
            'gameplay:executorSampler', 'gameplay:legacyMain',
            'gameplay:aimBot', 'gameplay:luaMenu', 'gameplay:noClipV1V15',
            'gameplay:noClipLegacy', 'gameplay:antiPlayerCrasher', 'gameplay:resourceLiveness',
            'gameplay:freeCam', 'gameplay:internalCheat',
        },
    }

    local function reset(startedAt)
        profileState.windowStartedAt = startedAt
        profileState.samples = {}
        for _, lane in Trusted.ipairs(profileState.lanes) do
            profileState.samples[lane] = { count = 0, totalMs = 0, maxMs = 0 }
        end
    end

    Trusted.clientProfiler = {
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
            local elapsedMs
            if endedAt >= startedAt then
                elapsedMs = endedAt - startedAt
            else
                elapsedMs = profileState.timerWrapMs - startedAt + endedAt
            end
            if elapsedMs < 0 or elapsedMs > profileState.windowMs then return end

            sample.count = sample.count + 1
            sample.totalMs = sample.totalMs + elapsedMs
            if elapsedMs > sample.maxMs then sample.maxMs = elapsedMs end

            local windowStartedAt = profileState.windowStartedAt
            local windowElapsedMs
            if endedAt >= windowStartedAt then
                windowElapsedMs = endedAt - windowStartedAt
            else
                windowElapsedMs = profileState.timerWrapMs - windowStartedAt + endedAt
            end
            if windowElapsedMs < profileState.windowMs then return end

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

local HEARTBEAT_SEND_INTERVAL_MS = 5000
local HEARTBEAT_KEY_REFILL_EVENT = 'wails:heartbeat:key-refill'
local HEARTBEAT_READY_EVENT = 'wails:heartbeat:ready'
local AUTHORITATIVE_CLIENT_EVENTS = {
    heartbeatNow = 'wails:heartbeat:now',
    detectionReportAck = 'wails:detection-report:ack',
    detectionConfigUpdate = 'wails:detection-config:update',
    gameplayProofUpdate = 'wails:gameplay-proof:update',
    nativeWatchUpdate = 'wails:native-watch:update',
    actionGrantUpdate = 'wails:action-grant:update',
    movementRebase = 'wails:movement-rebase',
    spoofedBulletCheck = 'wails:spoofed-bullet:check',
    installedWeaponUpdate = 'wails:installed-weapon:update',
    resourceCatalogUpdate = 'wails:resource-catalog:update',
}
local REQUIRED_HEARTBEAT_SUCCESSES = 3
local heartbeatKeyBatch = {}
local heartbeatBatchStartCounter = 0
local heartbeatSessionFingerprint = nil
local heartbeatCounter = 0
local heartbeatThreadStarted = false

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
    return function(hex) LPH_ATTRIBUTES(VM(NONE))
        if Trusted.type(hex) ~= 'string' or #hex == 0 or #hex % 2 ~= 0 then return nil end
        local decoded, replaced = Trusted.string.gsub(hex, '%x%x', hexPairToByte)
        if replaced ~= #hex / 2 or #decoded ~= replaced then return nil end
        return decoded
    end
end)()

local bytesToHex = (function()
    local byteToHexPair = {}
    for byteValue = 0, 255 do
        byteToHexPair[Trusted.string.char(byteValue)] =
            Trusted.string.format('%02x', byteValue)
    end
    return function(value) LPH_ATTRIBUTES(PRESET(FAST))
        if Trusted.type(value) ~= 'string' then return nil end
        local encoded, replaced = Trusted.string.gsub(value, '.', byteToHexPair)
        if replaced ~= #value or #encoded ~= replaced * 2 then return nil end
        return encoded
    end
end)()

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

-- 13 bit float limbs on purpose, 26 bit int limbs cant be checked in fengari
-- the poly functions are VM(NONE): no secrets in them, hot path. dont virtualize
local POLY_LIMB_BITS = 13
local POLY_LIMB_SIZE = 2 ^ POLY_LIMB_BITS
local POLY_NUM_LIMBS = 10
local POLY_P_LIMBS = {
    POLY_LIMB_SIZE - 5, POLY_LIMB_SIZE - 1, POLY_LIMB_SIZE - 1, POLY_LIMB_SIZE - 1, POLY_LIMB_SIZE - 1,
    POLY_LIMB_SIZE - 1, POLY_LIMB_SIZE - 1, POLY_LIMB_SIZE - 1, POLY_LIMB_SIZE - 1, POLY_LIMB_SIZE - 1,
}

local polyBytesToLimbs = function(limbs, data, first, last, addPadBit) LPH_ATTRIBUTES(VM(NONE))
    local floor, byte = Trusted.math.floor, Trusted.string.byte
    local limbSize, limbBits, numLimbs = POLY_LIMB_SIZE, POLY_LIMB_BITS, POLY_NUM_LIMBS
    if last - first == 15 then
        local b1, b2, b3, b4, b5, b6, b7, b8, b9, b10, b11, b12, b13, b14, b15, b16 =
            byte(data, first, last)
        local w0 = b1 + b2 * 256.0 + b3 * 65536.0 + b4 * 16777216.0
        local w1 = b5 + b6 * 256.0 + b7 * 65536.0 + b8 * 16777216.0
        local w2 = b9 + b10 * 256.0 + b11 * 65536.0 + b12 * 16777216.0
        local w3 = b13 + b14 * 256.0 + b15 * 65536.0 + b16 * 16777216.0
        limbs[1] = w0 % 8192.0
        limbs[2] = floor(w0 / 8192.0) % 8192.0
        limbs[3] = floor(w0 / 67108864.0) + (w1 % 128.0) * 64.0
        limbs[4] = floor(w1 / 128.0) % 8192.0
        limbs[5] = floor(w1 / 1048576.0) + (w2 % 2.0) * 4096.0
        limbs[6] = floor(w2 / 2.0) % 8192.0
        limbs[7] = floor(w2 / 16384.0) % 8192.0
        limbs[8] = floor(w2 / 134217728.0) + (w3 % 256.0) * 32.0
        limbs[9] = floor(w3 / 256.0) % 8192.0
        limbs[10] = floor(w3 / 2097152.0) + (addPadBit and 2048.0 or 0.0)
        return limbs
    end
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
end

local polyLimbsToBytes16 = function(limbs) LPH_ATTRIBUTES(VM(NONE))
    local bytes = {}
    local bitBuffer, bitCount, byteIndex = 0, 0, 1
    for i = 1, POLY_NUM_LIMBS do
        bitBuffer = bitBuffer + limbs[i] * (2 ^ bitCount)
        bitCount = bitCount + POLY_LIMB_BITS
        while bitCount >= 8 and byteIndex <= 16 do
            bytes[byteIndex] = bitBuffer % 256
            bitBuffer = Trusted.math.floor(bitBuffer / 256)
            bitCount = bitCount - 8
            byteIndex = byteIndex + 1
        end
    end
    while byteIndex <= 16 do
        bytes[byteIndex] = 0
        byteIndex = byteIndex + 1
    end
    return Trusted.string.char(
        bytes[1], bytes[2], bytes[3], bytes[4], bytes[5], bytes[6], bytes[7], bytes[8],
        bytes[9], bytes[10], bytes[11], bytes[12], bytes[13], bytes[14], bytes[15], bytes[16]
    )
end

local polyClampR = function(rBytes) LPH_ATTRIBUTES(VM(NONE))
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
end

local polyBlock = function(h, blockLimbs, d, out,
                                             r1, r2, r3, r4, r5, r6, r7, r8, r9, r10) LPH_ATTRIBUTES(VM(NONE))
    local floor = Trusted.math.floor
    local limbSize, numLimbs = POLY_LIMB_SIZE, POLY_NUM_LIMBS
    local h1, h2, h3, h4, h5 = h[1] + blockLimbs[1], h[2] + blockLimbs[2], h[3] + blockLimbs[3],
        h[4] + blockLimbs[4], h[5] + blockLimbs[5]
    local h6, h7, h8, h9, h10 = h[6] + blockLimbs[6], h[7] + blockLimbs[7], h[8] + blockLimbs[8],
        h[9] + blockLimbs[9], h[10] + blockLimbs[10]
    local s2, s3, s4, s5 = r2 * 5, r3 * 5, r4 * 5, r5 * 5
    local s6, s7, s8, s9, s10 = r6 * 5, r7 * 5, r8 * 5, r9 * 5, r10 * 5
    local d0 = h1*r1  + h2*s10 + h3*s9  + h4*s8  + h5*s7  + h6*s6  + h7*s5  + h8*s4  + h9*s3  + h10*s2
    local d1 = h1*r2  + h2*r1  + h3*s10 + h4*s9  + h5*s8  + h6*s7  + h7*s6  + h8*s5  + h9*s4  + h10*s3
    local d2 = h1*r3  + h2*r2  + h3*r1  + h4*s10 + h5*s9  + h6*s8  + h7*s7  + h8*s6  + h9*s5  + h10*s4
    local d3 = h1*r4  + h2*r3  + h3*r2  + h4*r1  + h5*s10 + h6*s9  + h7*s8  + h8*s7  + h9*s6  + h10*s5
    local d4 = h1*r5  + h2*r4  + h3*r3  + h4*r2  + h5*r1  + h6*s10 + h7*s9  + h8*s8  + h9*s7  + h10*s6
    local d5 = h1*r6  + h2*r5  + h3*r4  + h4*r3  + h5*r2  + h6*r1  + h7*s10 + h8*s9  + h9*s8  + h10*s7
    local d6 = h1*r7  + h2*r6  + h3*r5  + h4*r4  + h5*r3  + h6*r2  + h7*r1  + h8*s10 + h9*s9  + h10*s8
    local d7 = h1*r8  + h2*r7  + h3*r6  + h4*r5  + h5*r4  + h6*r3  + h7*r2  + h8*r1  + h9*s10 + h10*s9
    local d8 = h1*r9  + h2*r8  + h3*r7  + h4*r6  + h5*r5  + h6*r4  + h7*r3  + h8*r2  + h9*r1  + h10*s10
    local d9 = h1*r10 + h2*r9  + h3*r8  + h4*r7  + h5*r6  + h6*r5  + h7*r4  + h8*r3  + h9*r2  + h10*r1

    local carry = 0
    local v = d0 + carry
    out[1] = v % limbSize; carry = floor(v / limbSize)
    v = d1 + carry; out[2] = v % limbSize; carry = floor(v / limbSize)
    v = d2 + carry; out[3] = v % limbSize; carry = floor(v / limbSize)
    v = d3 + carry; out[4] = v % limbSize; carry = floor(v / limbSize)
    v = d4 + carry; out[5] = v % limbSize; carry = floor(v / limbSize)
    v = d5 + carry; out[6] = v % limbSize; carry = floor(v / limbSize)
    v = d6 + carry; out[7] = v % limbSize; carry = floor(v / limbSize)
    v = d7 + carry; out[8] = v % limbSize; carry = floor(v / limbSize)
    v = d8 + carry; out[9] = v % limbSize; carry = floor(v / limbSize)
    v = d9 + carry; out[10] = v % limbSize; carry = floor(v / limbSize)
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
    return out
end

local polyLimbsGE = function(a, b) LPH_ATTRIBUTES(VM(NONE))
    for i = POLY_NUM_LIMBS, 1, -1 do
        if a[i] > b[i] then return true end
        if a[i] < b[i] then return false end
    end
    return true
end

local polyLimbsSub = function(a, b) LPH_ATTRIBUTES(VM(NONE))
    local out = {}
    local borrow = 0
    for i = 1, POLY_NUM_LIMBS do
        local v = a[i] - b[i] - borrow
        if v < 0 then v = v + POLY_LIMB_SIZE; borrow = 1 else borrow = 0 end
        out[i] = v
    end
    return out
end

local poly1305Mac = function(msg, otk) LPH_ATTRIBUTES(VM(NONE))
    local floor, byte, char = Trusted.math.floor, Trusted.string.byte, Trusted.string.char
    local rLimbs, blockLimbs = {}, {}
    local scratchD, scratchOut = {}, {}
    polyBytesToLimbs(rLimbs, polyClampR(Trusted.string.sub(otk, 1, 16)), 1, 16, false)
    local r1, r2, r3, r4, r5 = rLimbs[1], rLimbs[2], rLimbs[3], rLimbs[4], rLimbs[5]
    local r6, r7, r8, r9, r10 = rLimbs[6], rLimbs[7], rLimbs[8], rLimbs[9], rLimbs[10]
    local s = Trusted.string.sub(otk, 17, 32)

    local h = {}
    for i = 1, POLY_NUM_LIMBS do h[i] = 0 end

    local pos, n = 1, #msg
    while pos <= n do
        local last = pos + Trusted.math.min(16, n - pos + 1) - 1
        polyBytesToLimbs(blockLimbs, msg, pos, last, true)
        h, scratchOut = polyBlock(h, blockLimbs, scratchD, scratchOut,
            r1, r2, r3, r4, r5, r6, r7, r8, r9, r10), h
        pos = last + 1
    end

    if polyLimbsGE(h, POLY_P_LIMBS) then h = polyLimbsSub(h, POLY_P_LIMBS) end
    h[POLY_NUM_LIMBS] = h[POLY_NUM_LIMBS] % 2048

    local hBytes = polyLimbsToBytes16(h)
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
end

local zumserver = trustedTriggerServerEvent

local function ensureHeartbeatThreadStarted()
    if heartbeatThreadStarted then return end
    heartbeatThreadStarted = true
    threadRuntime.create(function() LPH_ATTRIBUTES(PRESET(FAST))
        local witnessFingerprint, witnessConfig, witnessPolicy, witnessRevision, witnessReuse
        while true do
            if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin('heartbeat') end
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
                local tamperCount = #latchedTamperFindings
                local configProfileStartedAt = nativeWatchExpectedEnabled and readClientTimer() or 0
                if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin('heartbeat:config') end
                local configFingerprint
                local witnessPolicyNow = trustedSessionState.legacyDetectionPolicy
                if witnessFingerprint ~= nil
                    and witnessConfig == detectionConfig
                    and witnessPolicy == witnessPolicyNow
                    and witnessRevision == detectionConfigRevision
                    and trustedSessionState.sessionAdmittedAt ~= 0
                    and witnessReuse < 4
                    and Trusted.math.random(1, 4) ~= 1
                then
                    witnessReuse = witnessReuse + 1
                    configFingerprint = witnessFingerprint
                else
                    configFingerprint = detectionConfigFingerprint(detectionConfig, witnessPolicyNow)
                    witnessFingerprint, witnessConfig, witnessPolicy = configFingerprint, detectionConfig, witnessPolicyNow
                    witnessRevision, witnessReuse = detectionConfigRevision, 0
                end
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
                if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end
                if nativeWatchExpectedEnabled then Trusted.clientProfiler.record('heartbeat-config', configProfileStartedAt) end
                -- a finding latched above must not travel next to the earlier count: the server drops that packet
                if Trusted.ENFORCE_FRESH_TAMPER_COUNT == true then tamperCount = #latchedTamperFindings end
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
                    clientDevMode and '1' or '0',
                }, '|')
                local macProfileStartedAt = nativeWatchExpectedEnabled and readClientTimer() or 0
                if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin('heartbeat:mac') end
                local tag = bytesToHex(poly1305Mac(plaintext, key))
                if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end
                if nativeWatchExpectedEnabled then Trusted.clientProfiler.record('heartbeat-mac', macProfileStartedAt) end
                local sendProfileStartedAt = nativeWatchExpectedEnabled and readClientTimer() or 0
                if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin('heartbeat:send') end
                Trusted.pcall(zumserver, 'machmaldieseseinedingoderso', plaintext, tag)
                if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end
                if nativeWatchExpectedEnabled then Trusted.clientProfiler.record('heartbeat-send', sendProfileStartedAt) end

                if keyIndex >= 256 then
                    local remainingKeys = {}
                    for i = keyIndex + 1, #heartbeatKeyBatch do
                        remainingKeys[#remainingKeys + 1] = heartbeatKeyBatch[i]
                    end
                    heartbeatKeyBatch = remainingKeys
                    heartbeatBatchStartCounter = heartbeatCounter
                end
            end
            if nativeWatchExpectedEnabled then Trusted.clientProfiler.record('heartbeat', profileStartedAt) end
            Trusted.lastHeartbeatCompletedAt = readClientTimer()
            if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end
            Trusted.heartbeatWakeRequested = false
            if trustedSessionState.sessionAdmittedAt ~= 0 then
                Trusted.Citizen.Wait(HEARTBEAT_SEND_INTERVAL_MS)
            else
                local waited = 0
                while waited < 1000
                    and not (Trusted.heartbeatWakeRequested and waited >= 250)
                do
                    Trusted.Citizen.Wait(50)
                    waited = waited + 50
                end
            end
        end
    end)
end

ensureHeartbeatThreadStarted()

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
    if firstCounter < expectedFirstCounter then return end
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
    if trustedSessionState.fullyInitializedAt == 0 then
        trustedSessionState.fullyInitializedAt = readClientTimer()
    end
    local preReadyPending, preReadyReason, preReadyIntact = takePreReadyMandatoryReport()
    if preReadyIntact ~= true then
        reportTamper('wails-private-state-leak', 'pre-ready-mandatory-report')
    elseif preReadyPending and Trusted.type(trustedBanPlayer) == 'function' then
        trustedBanPlayer('AntiTriggerClientEvent', preReadyReason)
    end
    Trusted.heartbeatWakeRequested = true
end)

internalRegisterNetEvent(AUTHORITATIVE_CLIENT_EVENTS.heartbeatNow)
internalAddEventHandler(AUTHORITATIVE_CLIENT_EVENTS.heartbeatNow, function(token)
    if not isAuthoritativeServerEvent('heartbeat-now') then return end
    if token ~= sessionToken then return end
    Trusted.heartbeatWakeRequested = true
end)

local nuiLiveness = {
    capability = nil,
    pending = nil,
    nonceCounter = 0,
    missStreak = 0,
    everConfirmed = false,
    missStrikes = 5,
}

internalRegisterNUICallback('secure_transport_liveness_confirm', function(data, cb)
    local pending = nuiLiveness.pending
    if Trusted.type(data) ~= 'table'
        or transportBrowserReady ~= true
        or Trusted.type(transportBrowserCapability) ~= 'string'
        or data.browserCapability ~= transportBrowserCapability
        or Trusted.type(pending) ~= 'table'
        or data.nonce ~= pending.nonce
    then
        cb({ success = false, error = 'invalid_liveness_confirm' })
        return
    end
    nuiLiveness.pending = nil
    nuiLiveness.missStreak = 0
    nuiLiveness.everConfirmed = true
    cb({ success = true })
end)

threadRuntime.create(function()
    while true do
        Trusted.Citizen.Wait(HEARTBEAT_SEND_INTERVAL_MS)
        if nuiLiveness.capability ~= transportBrowserCapability then
            nuiLiveness.capability = transportBrowserCapability
            nuiLiveness.pending = nil
            nuiLiveness.missStreak = 0
        end
        if transportBrowserReady == true and Trusted.type(transportBrowserCapability) == 'string' then
            if Trusted.type(nuiLiveness.pending) == 'table' then
                nuiLiveness.missStreak = nuiLiveness.missStreak + 1
                if nuiLiveness.everConfirmed and nuiLiveness.missStreak == nuiLiveness.missStrikes then
                    reportTamper('nui-liveness', 'confirm-timeout')
                end
            end
            nuiLiveness.nonceCounter = nuiLiveness.nonceCounter + 1
            local nonce = Trusted.tostring(transportEpoch) .. ':' .. Trusted.tostring(nuiLiveness.nonceCounter)
            nuiLiveness.pending = { nonce = nonce }
            internalSendNUIMessage({
                type = 'secure_transport_liveness_challenge',
                browserCapability = transportBrowserCapability,
                data = { nonce = nonce },
            })
        end
    end
end)

internalRegisterNetEvent(AUTHORITATIVE_CLIENT_EVENTS.detectionReportAck)
internalAddEventHandler(AUTHORITATIVE_CLIENT_EVENTS.detectionReportAck, function(token, reportId)
    if not isAuthoritativeServerEvent('detection-report-ack') or token ~= sessionToken then return end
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
    if revision < detectionConfigRevision then return end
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
    detectionConfig = cleanConfig
    trustedSessionState.legacyDetectionPolicy = cleanLegacyPolicy
    Trusted.applyNpcPopulationPolicy(cleanLegacyPolicy.DisableNPCPopulation == true)
    updateDetectionConfigBaseline(detectionConfig)
    detectionConfigRevision = revision
    trustedDetectionConfigRevision = revision
    if Trusted.type(devMode) == 'boolean' then clientDevMode = devMode end
    Trusted.PROFILER_SCOPES = Trusted.PROFILER_SCOPES_BUILD or clientDevMode == true
    if Trusted.PROFILER_SCOPES then Trusted.PROFILER_SCOPES_ANY = true end
    trustedWailsTable.DetectionConfig = makeReadonlyConfigView(detectionConfig)
    trustedDetectionConfigView = trustedWailsTable.DetectionConfig
end)

Trusted.allowedActionGrants = {
    movement = true,
    tutorial = true,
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
    NetworkStartSoloTutorialSession = 'tutorial', NetworkEndTutorialSession = 'tutorial',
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
    FreezeEntityPosition = 'appearance', SetEntityCollision = 'appearance',
    SetPlayerWeaponDamageModifier = 'weapon', SetPlayerMeleeWeaponDamageModifier = 'weapon',
    SetPlayerWeaponDefenseModifier = 'weapon', SetPlayerWeaponDefenseModifier_2 = 'weapon',
    SetPlayerMeleeWeaponDefenseModifier = 'weapon', SetPlayerMaxArmour = 'protection',
    SetPedArmour = 'protection', AddArmourToPed = 'protection',
    SetPedMaxHealth = 'protection', SetEntityMaxHealth = 'protection',
    SetSuperJumpThisFrame = 'stamina', SetEntityVelocity = 'stamina', ApplyForceToEntity = 'stamina',
    SetVehicleTyresCanBurst = 'vehicle', SetVehicleFuelLevel = 'vehicle',
    SetVehicleCustomPrimaryColour = 'vehicle', AttachEntityToEntity = 'entity', DetachEntity = 'entity',
    AddAmmoToPed = 'weapon', AddAmmoToPedByType = 'weapon', RefillAmmoInstantly = 'weapon',
    SetAmmoInClip = 'weapon', SetPedAmmo = 'weapon', SetPedAmmoByType = 'weapon',
    GiveWeaponToPed = 'weapon', GiveDelayedWeaponToPed = 'weapon',
    RemoveAllPedWeapons = 'weapon', RemoveWeaponFromPed = 'weapon',
    AddPedAmmo = 'weapon', PedSkipNextReloading = 'weapon', CreateWeaponObject = 'weapon',
    SetWeaponDamageModifier = 'weapon', SetWeaponDamageModifierThisFrame = 'weapon',
    SetWeaponRecoilShakeAmplitude = 'weapon',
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
    SetRunSprintMultiplierForPlayer = 'stamina', SetSwimMultiplierForPlayer = 'stamina',
    SetPedMoveRateOverride = 'stamina',
    DisplayOnscreenKeyboard = 'ui', DisplayOnscreenKeyboardWithLongerInitialString = 'ui',
    UpdateOnscreenKeyboard = 'ui', SetMouseCursorActiveThisFrame = 'ui',
    ShowCursorThisFrame = 'ui', DisableAllControlActions = 'ui', DisableControlAction = 'ui',
    RequestStreamedTextureDict = 'ui', DrawSprite = 'ui', CreateRuntimeTxd = 'ui',
    RequestScaleformMovie = 'ui', RequestScaleformMovie_2 = 'ui',
    MumbleSetTalkerProximity = 'voice', NetworkSetTalkerProximity = 'voice',
    MumbleSetAudioOutputDistance = 'voice',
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
    return false
end

Trusted.ConsumeInstalledEntityObservation = function(model)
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

Trusted.TrackInstalledCamera = function(resource, nativeName, detail)
    local cameras = trustedSessionState.installedCameras
    if nativeName == 'DestroyAllCams' then
        for handle, camera in Trusted.pairs(cameras) do
            if camera.resource == resource then cameras[handle] = nil end
        end
        return
    end
    if nativeName == 'DestroyCam' then
        if cameras[detail] and cameras[detail].resource == resource then cameras[detail] = nil end
        return
    end
    if nativeName ~= 'CreateCam' and nativeName ~= 'CreateCamera'
        and nativeName ~= 'CreateCamWithParams' and nativeName ~= 'CreateCameraWithParams'
    then return end
    if Trusted.type(detail) ~= 'table' then return end
    local handle = detail.handle
    if Trusted.type(handle) ~= 'number' or handle ~= Trusted.math.floor(handle)
        or handle < 1 or handle > 2147483647 then return end
    local cameraType = Trusted.NormalizeInstalledIntentValue(detail.cameraType)
    if not cameraType then return end
    local existsOk, exists = Trusted.pcall(privatePinnedNative('DoesCamExist'), handle)
    if not existsOk or exists ~= true and exists ~= 1 then return end
    local count = 0
    for tracked, _ in Trusted.pairs(cameras) do
        local ok, alive = Trusted.pcall(privatePinnedNative('DoesCamExist'), tracked)
        if not ok or alive ~= true and alive ~= 1 then cameras[tracked] = nil
        else count = count + 1 end
    end
    if count >= 512 and not cameras[handle] then return end
    cameras[handle] = { resource = resource, cameraType = cameraType }
end

Trusted.GetInstalledRenderingCamera = function(handle)
    local camera = trustedSessionState.installedCameras[handle]
    if not camera then return nil end
    local renderingOk, rendering = Trusted.pcall(privatePinnedNative('GetRenderingCam'))
    if not renderingOk or rendering ~= handle then return nil end
    local stateOk, resourceState = Trusted.pcall(protectedDynamicFunctions.GetResourceState, camera.resource)
    local existsOk, exists = Trusted.pcall(privatePinnedNative('DoesCamExist'), handle)
    if not stateOk or resourceState ~= 'started' or not existsOk or exists ~= true and exists ~= 1 then
        trustedSessionState.installedCameras[handle] = nil
        return nil
    end
    return camera
end

Trusted.IsInstalledRenderingCamera = function(handle)
    return Trusted.GetInstalledRenderingCamera(handle) ~= nil
end

Trusted.IsWhitelistedFreeCamera = function(handle)
    local camera = Trusted.GetInstalledRenderingCamera(handle)
    if not camera then return false end
    local policy = trustedSessionState.legacyDetectionPolicy
    if trustedSessionState.cameraWhitelistPolicy ~= policy then
        local allowed = {}
        for _, entry in Trusted.ipairs(policy.FreeCamWhitelist or {}) do
            local resource, name = Trusted.string.match(entry, '^([a-zA-Z0-9_%.%-]+):([a-zA-Z0-9_]+)$')
            local hash = name and Trusted.NormalizeInstalledIntentValue(name)
            if resource and hash then
                local key = Trusted.string.lower(resource)
                allowed[key] = allowed[key] or {}
                allowed[key][hash] = true
            end
        end
        trustedSessionState.cameraWhitelist = allowed
        trustedSessionState.cameraWhitelistPolicy = policy
    end
    local allowed = trustedSessionState.cameraWhitelist[Trusted.string.lower(camera.resource)]
    return allowed ~= nil and allowed[camera.cameraType] == true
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
            or Trusted.string.find(name, '%c')
        then
            Trusted.ReportClientProtocolFailure('invalid-resource-catalog')
            return
        end
        expected[name] = true
    end
    trustedSessionState.expectedResources = expected
    trustedSessionState.resourceHeartbeats = {}
    Trusted.ExportOwnership.seen = {}
    trustedSessionState.resourceCatalogReady = true
    trustedSessionState.resourceCatalogGraceUntil = (privatePinnedNative('GetGameTimer')() + 30000) % 4294967296
end)

Trusted.TxAdminWildAttackModels = { [2825402133] = true, [2506301981] = true, [1682622302] = true }
Trusted.poolNewEntities = function(pool, known) LPH_ATTRIBUTES(VM(NONE))
    local current, fresh = {}, {}
    for index = 1, #pool do
        local entity = pool[index]
        current[entity] = true
        if known ~= nil and known[entity] ~= true then fresh[#fresh + 1] = entity end
    end
    return current, fresh
end
Trusted.weaponCatalogPartition = function(catalog, observed, missStreak, scanInterrupted, suspectAmmo, reportedAt, suspectIdle, reportedIdle) LPH_ATTRIBUTES(VM(NONE))
    local unowned, unownedCount, droppedSuspects, droppedCount = {}, 0, {}, 0
    for index = 1, #catalog do
        local normalized = catalog[index].normalized
        if normalized ~= nil and observed[normalized] == true then
            missStreak[normalized] = nil
        elseif normalized ~= nil and not scanInterrupted then
            unownedCount = unownedCount + 1
            unowned[unownedCount] = normalized
            if not suspectIdle and suspectAmmo[normalized] ~= nil then
                suspectAmmo[normalized] = nil
                droppedCount = droppedCount + 1
                droppedSuspects[droppedCount] = normalized
            end
            if not reportedIdle and reportedAt[normalized] ~= nil then
                reportedAt[normalized] = nil
            end
        end
    end
    return unowned, droppedSuspects
end
Trusted.weaponMissEvictions = function(unowned, missStreak, limit) LPH_ATTRIBUTES(VM(NONE))
    local evictable, evictableCount = {}, 0
    for index = 1, #unowned do
        local normalized = unowned[index]
        local misses = (missStreak[normalized] or 0) + 1
        missStreak[normalized] = misses
        if misses >= limit then
            evictableCount = evictableCount + 1
            evictable[evictableCount] = normalized
        end
    end
    return evictable
end
Trusted.pickupSliceCount = function(total, elapsedMs, periodMs)
    if elapsedMs >= 2147483648 then return 0 end
    if elapsedMs >= periodMs then return total end
    return Trusted.math.floor(total * elapsedMs / periodMs)
end
Trusted.PICKUP_WARMUP_CYCLES = 3
Trusted.WEAPON_COMPONENT_SLICES = 5
Trusted.weaponComponentSliceEnd = function(cursor, total) LPH_ATTRIBUTES(VM(NONE))
    local last = cursor + Trusted.math.floor((total + Trusted.WEAPON_COMPONENT_SLICES - 1) / Trusted.WEAPON_COMPONENT_SLICES) - 1
    return last < total and last or total
end
Trusted.ExportRegistrations = {}
Trusted.registerInstalledActionExport = function(name, fn)
    local registered = internalAddEventHandler('__cfx_export_Wails_' .. name, function(setCallback)
        Trusted.pcall(setCallback, fn)
    end) ~= nil
    if registered then
        Trusted.ExportRegistrations[name] = (Trusted.ExportRegistrations[name] or 0) + 1
    end
    return registered
end
Trusted.ExportOwnership = {
    resourceRotation = 6,
    ownWindowMs = 45000,
    resourceWindowMs = 150000,
    phase = 0,
    seen = {},
}
function Trusted.ExportOwnership.judgeOwnOne(name, expected, probe, observed)
    local found = probe('__cfx_export_Wails_' .. name)
    if observed ~= nil then observed[name] = found end
    if Trusted.type(found) == 'number' and (found > expected or found == 0) then
        return name, found, expected
    end
    return nil
end
function Trusted.ExportOwnership.judgeOwn(registrations, probe, observed)
    for name, expected in Trusted.pairs(registrations) do
        local hit, found, wanted = Trusted.ExportOwnership.judgeOwnOne(name, expected, probe, observed)
        if hit ~= nil then return hit, found, wanted end
    end
    return nil
end
function Trusted.ExportOwnership.declaredCopies(resourceName, metadataCount, metadataValue)
    local copies = 0
    for _, key in Trusted.ipairs({ 'client_script', 'shared_script' }) do
        local countOk, total = Trusted.pcall(metadataCount, resourceName, key)
        if not countOk or Trusted.type(total) ~= 'number' then return nil end
        for index = 0, total - 1 do
            local valueOk, value = Trusted.pcall(metadataValue, resourceName, key, index)
            if valueOk and Trusted.type(value) == 'string'
                and (Trusted.string.find(value, 'stuff/shared/shared.lua', 1, true)
                    or Trusted.string.find(value, 'stuff/shared/shared.js', 1, true))
            then
                copies = copies + 1
            end
        end
    end
    return copies
end
function Trusted.ExportOwnership.judgeResource(resourceName, probe, metadataCount, metadataValue)
    local found = probe('__cfx_export_' .. resourceName .. '_WailsIsAlive')
    if Trusted.type(found) ~= 'number' then return nil end
    if found == 0 then
        if Trusted.ExportOwnership.seen[resourceName] == true then return 'vanished', found end
        return nil
    end
    Trusted.ExportOwnership.seen[resourceName] = true
    if found > 1 then
        local declared = Trusted.ExportOwnership.declaredCopies(resourceName, metadataCount, metadataValue)
        if declared ~= nil and found > declared then return 'hijack', found, declared end
    end
    return nil
end
if Trusted.registerInstalledActionExport then
    Trusted.InstalledPersistentObservationNatives = {
        NetworkStartSoloTutorialSession = true, NetworkEndTutorialSession = true,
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
        GiveWeaponToPed = true, GiveDelayedWeaponToPed = true,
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

    Trusted.ProvenanceCheckedObservationNatives = {
        GiveWeaponToPed = true, GiveDelayedWeaponToPed = true,
        SetEntityCoords = true, SetEntityCoordsNoOffset = true, SetPedCoordsKeepVehicle = true,
        SetPedIntoVehicle = true, TaskWarpPedIntoVehicle = true, StartPlayerTeleport = true,
        SetPlayerModel = true, SetEntityHealth = true, ResurrectPed = true, ReviveInjuredPed = true,
        NetworkResurrectLocalPlayer = true,
        SetRunSprintMultiplierForPlayer = true, SetSwimMultiplierForPlayer = true, SetPedMoveRateOverride = true,
        SetEntityInvincible = true, SetPlayerInvincible = true, SetEntityCanBeDamaged = true,
        SetWeaponRecoilShakeAmplitude = true, SetEntityProofs = true,
        CreateCam = true, CreateCamera = true, CreateCamWithParams = true, CreateCameraWithParams = true,
        DestroyCam = true, DestroyAllCams = true, RenderScriptCams = true,
        SetPedComponentVariation = true, SetPedPropIndex = true, ClearPedProp = true, ClearAllPedProps = true,
        SetPedRandomComponentVariation = true, SetPedRandomProps = true, SetPedDefaultComponentVariation = true,
        SetVehicleNumberPlateText = true,
        SetPedInfiniteAmmo = true, SetPedInfiniteAmmoClip = true,
        RestorePlayerStamina = true, ResetPlayerStamina = true,
        NetworkStartSoloTutorialSession = true, NetworkEndTutorialSession = true,
        SetEntityVisible = true, SetEntityAlpha = true, ResetEntityAlpha = true, SetPedCanRagdoll = true,
        NetworkSetInSpectatorMode = true, NetworkSetInSpectatorModeExtended = true,
        SetNightvision = true, SetSeethrough = true,
        ModifyVehicleTopSpeed = true, SetVehicleEnginePowerMultiplier = true, SetVehicleCheatPowerIncrease = true,
        SetVehicleEngineTorqueMultiplier = true, SetVehicleHandlingFloat = true,
        SetWeaponDamageModifier = true, N_0x4757f00bc6323cfe = true,
        MumbleSetTalkerProximity = true, NetworkSetTalkerProximity = true,
        RequestStreamedTextureDict = true,
        FreezeEntityPosition = true, SetEntityCollision = true, SetVehicleTyresCanBurst = true,
        SetPlayerWeaponDamageModifier = true, SetPlayerMeleeWeaponDamageModifier = true,
        SetPlayerWeaponDefenseModifier = true, SetPlayerWeaponDefenseModifier_2 = true,
        SetPlayerMeleeWeaponDefenseModifier = true, SetPlayerMaxArmour = true,
        SetPedArmour = true, AddArmourToPed = true, SetPedMaxHealth = true, SetEntityMaxHealth = true,
        SetSuperJumpThisFrame = true, SetVehicleFuelLevel = true, SetVehicleCustomPrimaryColour = true,
        AttachEntityToEntity = true, DetachEntity = true, SetEntityVelocity = true, ApplyForceToEntity = true,
    }
    Trusted.InstalledProtectionStates = {
        SetEntityInvincible = 'invincible', SetPlayerInvincible = 'invincible',
        SetEntityCanBeDamaged = 'undamageable',
    }
    Trusted.ServerConsumedObservationNatives = {
        SetEntityCoords = true, SetEntityCoordsNoOffset = true, SetPedCoordsKeepVehicle = true,
        SetPedIntoVehicle = true, TaskWarpPedIntoVehicle = true, StartPlayerTeleport = true,
        SetRunSprintMultiplierForPlayer = true, SetSwimMultiplierForPlayer = true, SetPedMoveRateOverride = true,
        SetPlayerModel = true, GiveWeaponToPed = true, GiveDelayedWeaponToPed = true,
        SetEntityHealth = true, ResurrectPed = true, ReviveInjuredPed = true, NetworkResurrectLocalPlayer = true,
    }
    Trusted.OutfitObservationNatives = {
        SetPedComponentVariation = true, SetPedPropIndex = true, ClearPedProp = true, ClearAllPedProps = true,
        SetPedRandomComponentVariation = true, SetPedRandomProps = true, SetPedDefaultComponentVariation = true,
    }
    function Trusted.recordInstalledCombatProofs(invokingResource, detail)
        local combat = false
        if Trusted.type(detail) == 'table' then
            local bulletProof, meleeProof = detail.bulletProof, detail.meleeProof
            combat = bulletProof == true or bulletProof == 1 or meleeProof == true or meleeProof == 1
        end
        local holders = trustedSessionState.installedProtectionHolders
        local key = invokingResource .. '\0' .. 'combat-proofs'
        if combat then
            holders[key] = { group = 'combat-proofs', resource = invokingResource,
                ped = protectedDynamicFunctions.PlayerPedId() }
        else
            holders[key] = nil
        end
        return true
    end
    function Trusted.installedCombatProofsHeld(ped)
        for _, holder in Trusted.pairs(trustedSessionState.installedProtectionHolders) do
            if holder.group == 'combat-proofs' and (holder.ped == nil or holder.ped == ped) then
                return true
            end
        end
        return false
    end
    function Trusted.recordInstalledRecoilState(invokingResource, detail)
        local weapon, value = nil, nil
        if Trusted.type(detail) == 'table' then
            weapon, value = detail.weaponHash, detail.value
        end
        if Trusted.type(weapon) ~= 'number' then return true end
        local holders = trustedSessionState.installedProtectionHolders
        local key = invokingResource .. '\0' .. 'recoil\0' .. Trusted.tostring(weapon)
        if Trusted.type(value) == 'number' and value <= 0.0 then
            holders[key] = { group = 'recoil', resource = invokingResource, weapon = weapon,
                ped = protectedDynamicFunctions.PlayerPedId() }
        else
            holders[key] = nil
        end
        return true
    end
    function Trusted.installedRecoilHeld(ped, weapon)
        for _, holder in Trusted.pairs(trustedSessionState.installedProtectionHolders) do
            if holder.group == 'recoil' and holder.weapon == weapon and (holder.ped == nil or holder.ped == ped) then
                return true
            end
        end
        return false
    end
    function Trusted.recordInstalledOutfitAction(unmanaged)
        local invokingResource = protectedDynamicFunctions.GetInvokingResource()
        if Trusted.type(invokingResource) ~= 'string' or invokingResource == '' or invokingResource == 'Wails'
            or unmanaged == true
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
        trustedSessionState.installedOutfitActionAt = privatePinnedNative('GetGameTimer')()
        return true
    end
    function Trusted.recordInstalledPlateAction(unmanaged)
        local invokingResource = protectedDynamicFunctions.GetInvokingResource()
        if Trusted.type(invokingResource) ~= 'string' or invokingResource == '' or invokingResource == 'Wails'
            or unmanaged == true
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
        trustedSessionState.installedPlateActionAt = privatePinnedNative('GetGameTimer')()
        return true
    end
    function Trusted.noteInstalledMovement(detail, now, ped, server)
        local stamps = trustedSessionState.installedMovement or {}
        if #stamps >= 4 then Trusted.table.remove(stamps, 1) end
        stamps[#stamps + 1] = { at = now, x = detail.x, y = detail.y, ped = ped, server = server }
        trustedSessionState.installedMovement = stamps
    end
    function Trusted.noteOwnMovementReset(coords, now, ped)
        Trusted.noteInstalledMovement(coords, now, ped, false)
        local stamps = trustedSessionState.installedMovement
        local stamp = stamps[#stamps]
        stamp.legacy = true
        stamp.variants = true
    end
    function Trusted.installedMovementRebase(coords, now, ped, lane, previous)
        local stamps = trustedSessionState.installedMovement
        if stamps == nil or coords == nil then return false end
        local radiusSquared = Trusted.INSTALLED_MOVEMENT_RADIUS * Trusted.INSTALLED_MOVEMENT_RADIUS
        for index = #stamps, 1, -1 do
            local stamp = stamps[index]
            if (now - stamp.at) % 4294967296 > Trusted.INSTALLED_MOVEMENT_REBASE_MS then
                Trusted.table.remove(stamps, index)
            elseif not stamp[lane] and stamp.ped == ped then
                local dx, dy = coords.x - stamp.x, coords.y - stamp.y
                local jx = previous and coords.x - previous.x or 0
                local jy = previous and coords.y - previous.y or 0
                local jz = previous and coords.z - previous.z or 0
                if dx * dx + dy * dy <= radiusSquared
                    and (not stamp.server or (previous and jx * jx + jy * jy + jz * jz > 25.0))
                then
                    stamp[lane] = true
                    return true
                end
            end
        end
        return false
    end
    function Trusted.managedObservationResource(unmanaged)
        local invokingResource = protectedDynamicFunctions.GetInvokingResource()
        if Trusted.type(invokingResource) ~= 'string' or invokingResource == '' or invokingResource == 'Wails'
            or unmanaged == true
        then
            return nil
        end
        local markerOk, marker = Trusted.pcall(
            protectedDynamicFunctions.GetResourceMetadata,
            invokingResource,
            'wails_shared_integration',
            0
        )
        if not markerOk or marker ~= '6' then return nil end
        local stateOk, resourceState = Trusted.pcall(protectedDynamicFunctions.GetResourceState, invokingResource)
        if not stateOk or resourceState ~= 'started' and resourceState ~= 'starting' then return nil end
        return invokingResource
    end
    function Trusted.recordInstalledStaminaAction(unmanaged)
        if Trusted.managedObservationResource(unmanaged) == nil then return false end
        trustedSessionState.installedStaminaActionAt = privatePinnedNative('GetGameTimer')()
        return true
    end
    function Trusted.recordInstalledAmmoState(nativeName, detail, unmanaged)
        local resource = Trusted.managedObservationResource(unmanaged)
        if resource == nil or Trusted.type(detail) ~= 'table' then return false end
        local scope = 'clip'
        if nativeName == 'SetPedInfiniteAmmo' then
            local weapon = Trusted.tonumber(detail.weapon)
            if not weapon then return false end
            scope = 'ammo:' .. Trusted.string.format('%.0f', weapon % 4294967296)
        end
        local holders = trustedSessionState.installedAmmoHolders
        local key = resource .. '\0' .. scope
        if detail.on == true then
            holders[key] = { scope = scope, resource = resource, ped = protectedDynamicFunctions.PlayerPedId() }
        else
            holders[key] = nil
        end
        return true
    end
    function Trusted.installedAmmoHeld(ped, weapon, clipOnly)
        local wanted = (not clipOnly) and Trusted.type(weapon) == 'number'
            and ('ammo:' .. Trusted.string.format('%.0f', weapon % 4294967296)) or nil
        for _, holder in Trusted.pairs(trustedSessionState.installedAmmoHolders) do
            if holder.ped == ped and (holder.scope == 'clip' or holder.scope == wanted) then return true end
        end
        return false
    end
    -- BEGIN installed state holders
    Trusted.ENFORCE_INSTALLED_STATE_HOLDERS = true
    Trusted.INSTALLED_STATE_HOLDER_LIMIT = 256
    Trusted.InstalledStateRules = {
        SetEntityVisible = { group = 'visibility', mode = 'false-toggle', bind = 'ped' },
        SetEntityAlpha = { group = 'alpha', mode = 'low-alpha', bind = 'ped' },
        ResetEntityAlpha = { group = 'alpha', mode = 'never', bind = 'ped' },
        SetPedCanRagdoll = { group = 'ragdoll', mode = 'false-toggle', bind = 'ped' },
        NetworkSetInSpectatorMode = { group = 'spectator', mode = 'true-toggle' },
        NetworkSetInSpectatorModeExtended = { group = 'spectator', mode = 'true-toggle' },
        SetNightvision = { group = 'nightvision', mode = 'true-toggle' },
        SetSeethrough = { group = 'seethrough', mode = 'true-toggle' },
        ModifyVehicleTopSpeed = { group = 'top-speed', mode = 'speed-modifier', bind = 'vehicle' },
        SetVehicleEnginePowerMultiplier = { group = 'engine-power', mode = 'speed-modifier', bind = 'vehicle' },
        SetVehicleCheatPowerIncrease = { group = 'cheat-power', mode = 'speed-modifier', bind = 'vehicle', staleMs = 5000 },
        SetVehicleEngineTorqueMultiplier = { group = 'engine-torque', mode = 'speed-modifier', bind = 'vehicle', staleMs = 5000 },
        SetVehicleHandlingFloat = { group = 'handling-float', mode = 'always', bind = 'vehicle' },
        SetWeaponDamageModifier = { group = 'weapon-damage', mode = 'weapon-modifier' },
        N_0x4757f00bc6323cfe = { group = 'weapon-damage', mode = 'weapon-modifier' },
        MumbleSetTalkerProximity = { group = 'voice-range', mode = 'voice-range' },
        NetworkSetTalkerProximity = { group = 'voice-range', mode = 'voice-range' },
        RequestStreamedTextureDict = { group = 'menu-texture', mode = 'menu-texture' },
        FreezeEntityPosition = { group = 'frozen', mode = 'true-toggle', bind = 'ped', shared = true },
        SetEntityCollision = { group = 'collision-off', mode = 'false-toggle', bind = 'ped', shared = true },
        SetPlayerWeaponDamageModifier = { group = 'player-weapon-damage', mode = 'above', above = 1.0 },
        SetPlayerMeleeWeaponDamageModifier = { group = 'player-melee-damage', mode = 'above', above = 1.0 },
        SetPlayerWeaponDefenseModifier = { group = 'player-weapon-defense', mode = 'above', above = 1.0 },
        SetPlayerWeaponDefenseModifier_2 = { group = 'player-weapon-defense-2', mode = 'above', above = 1.0 },
        SetPlayerMeleeWeaponDefenseModifier = { group = 'player-melee-defense', mode = 'above', above = 1.0 },
        SetPlayerMaxArmour = { group = 'max-armour', mode = 'above', above = 100 },
        SetPedArmour = { group = 'armour', mode = 'always', bind = 'ped', staleMs = 5000 },
        AddArmourToPed = { group = 'armour', mode = 'always', bind = 'ped', staleMs = 5000 },
        SetPedMaxHealth = { group = 'max-health', mode = 'above', above = 200, bind = 'ped' },
        SetEntityMaxHealth = { group = 'max-health', mode = 'above', above = 200, bind = 'ped' },
        SetSuperJumpThisFrame = { group = 'superjump', mode = 'always', staleMs = 5000 },
        SetVehicleTyresCanBurst = { group = 'tyres', mode = 'false-toggle', bind = 'vehicle' },
        SetVehicleFuelLevel = { group = 'fuel', mode = 'above', above = 150, bind = 'vehicle' },
        SetVehicleCustomPrimaryColour = { group = 'vehicle-colour', mode = 'always', bind = 'vehicle', staleMs = 10000 },
        AttachEntityToEntity = { group = 'vehicle-attached', mode = 'always', bind = 'vehicle' },
        DetachEntity = { group = 'vehicle-attached', mode = 'never', bind = 'vehicle' },
        SetEntityVelocity = { group = 'velocity', mode = 'always', bind = 'ped', staleMs = 3000 },
        ApplyForceToEntity = { group = 'velocity', mode = 'always', bind = 'ped', staleMs = 3000 },
    }
    -- The same native on the vehicle the player drives: the hook sends a table, the ped form a plain value.
    Trusted.InstalledVehicleVariantRules = {
        FreezeEntityPosition = { group = 'vehicle-frozen', mode = 'true-toggle', bind = 'vehicle', shared = true },
        SetEntityCollision = { group = 'vehicle-collision-off', mode = 'false-toggle', bind = 'vehicle', shared = true },
        SetEntityInvincible = { group = 'vehicle-invincible', mode = 'true-toggle', bind = 'vehicle' },
        SetEntityCanBeDamaged = { group = 'vehicle-undamageable', mode = 'false-toggle', bind = 'vehicle' },
    }
    for nativeName, vehicleRule in Trusted.pairs(Trusted.InstalledVehicleVariantRules) do
        if Trusted.InstalledStateRules[nativeName] then
            Trusted.InstalledStateRules[nativeName].onVehicle = vehicleRule
        end
    end
    Trusted.InstalledVehiclePowerGroups = {
        ['top-speed'] = true, ['engine-power'] = true, ['cheat-power'] = true, ['engine-torque'] = true,
        ['handling-float'] = true,
    }
    Trusted.HoldableMenuTextures = {
        commonmenu = true, commonmenutu = true, mpleaderboard = true, mpinventory = true, mplobby = true,
    }
    -- Same answers as evaluateInstalledPersistentState in server.lua for the shared modes.
    function Trusted.evaluateInstalledState(rule, detail)
        local mode = rule.mode
        if rule.bind == 'vehicle' then
            if Trusted.type(detail) ~= 'table' then return nil end
            detail = detail.value
        end
        if mode == 'never' then return false end
        if mode == 'always' then return true end
        if mode == 'true-toggle' then
            local toggle = Trusted.type(detail) == 'table' and detail.toggle or detail
            return toggle == true or toggle == 1
        end
        if mode == 'false-toggle' then return detail == false or detail == 0 end
        if mode == 'low-alpha' then
            return Trusted.type(detail) == 'number' and detail >= 0 and detail < 180
        end
        if mode == 'speed-modifier' then
            return Trusted.type(detail) == 'number' and Trusted.math.abs(detail) > 1.25
        end
        if mode == 'above' then
            return Trusted.type(detail) == 'number' and detail > rule.above
        end
        if mode == 'weapon-modifier' then
            if Trusted.type(detail) ~= 'table' then return nil end
            local weapon = Trusted.tonumber(detail.weaponHash)
            if not weapon or weapon ~= weapon then return nil end
            return Trusted.type(detail.value) == 'number' and detail.value > 1.1,
                Trusted.string.format('%.0f', weapon % 4294967296)
        end
        if mode == 'voice-range' then
            return Trusted.type(detail) == 'number' and detail >= 20 and detail < 3e38
        end
        if mode == 'menu-texture' then
            if Trusted.type(detail) ~= 'string' or #detail > 64 then return nil end
            local name = Trusted.string.lower(detail)
            if Trusted.HoldableMenuTextures[name] ~= true then return nil end
            return true, name
        end
        return nil
    end
    function Trusted.recordInstalledState(invokingResource, rule, detail, now)
        if rule.onVehicle ~= nil and Trusted.type(detail) == 'table' then rule = rule.onVehicle end
        local active, scope = Trusted.evaluateInstalledState(rule, detail)
        if active == nil then return true end
        local holders = trustedSessionState.installedStateHolders
        local ped, vehicle = nil, nil
        if rule.bind == 'ped' then
            ped = protectedDynamicFunctions.PlayerPedId()
        elseif rule.bind == 'vehicle' then
            local vehicleOk, current = Trusted.pcall(
                protectedDynamicFunctions.GetVehiclePedIsIn, protectedDynamicFunctions.PlayerPedId(), false
            )
            if not vehicleOk or Trusted.type(current) ~= 'number' or current == 0 then return true end
            vehicle = current
            scope = Trusted.string.format('%.0f', current)
        end
        local key = invokingResource .. '\0' .. rule.group .. (scope and ('\0' .. scope) or '')
        local holder = holders[key]
        if not active then
            if holder then
                holders[key] = nil
                Trusted.devLog('script state released: ' .. rule.group .. ' by ' .. invokingResource)
            end
            if rule.shared == true then
                -- One engine flag: whichever integrated script clears it, nobody holds it any more.
                for otherKey, other in Trusted.pairs(holders) do
                    if other.group == rule.group and other.ped == ped and other.vehicle == vehicle then
                        holders[otherKey] = nil
                    end
                end
            end
            return true
        end
        if holder == nil then
            local count = 0
            for _ in Trusted.pairs(holders) do count = count + 1 end
            if count >= Trusted.INSTALLED_STATE_HOLDER_LIMIT then
                for staleKey, entry in Trusted.pairs(holders) do
                    if entry.vehicle ~= nil then
                        local existsOk, exists = Trusted.pcall(protectedDynamicFunctions.DoesEntityExist, entry.vehicle)
                        if existsOk and exists ~= true and exists ~= 1 then
                            holders[staleKey] = nil
                            count = count - 1
                        end
                    end
                end
                if count >= Trusted.INSTALLED_STATE_HOLDER_LIMIT then return true end
            end
            holder = { group = rule.group, resource = invokingResource, scope = scope, setAt = now }
            holders[key] = holder
            Trusted.devLog('script state held: ' .. rule.group .. ' by ' .. invokingResource)
        end
        holder.ped, holder.vehicle, holder.seenAt, holder.staleMs = ped, vehicle, now, rule.staleMs
        return true
    end
    function Trusted.installedStateHeld(group, ped, vehicle, scope, now) LPH_ATTRIBUTES(PRESET(FAST))
        local holders = trustedSessionState.installedStateHolders
        for key, holder in Trusted.pairs(holders) do
            if holder.group == group and (holder.ped == nil or holder.ped == ped)
                and (holder.vehicle == nil or holder.vehicle == vehicle)
                and (scope == nil or holder.scope == scope)
            then
                if holder.staleMs ~= nil and now ~= nil and (now - holder.seenAt) % 4294967296 >= holder.staleMs then
                    holders[key] = nil
                elseif Trusted.ENFORCE_INSTALLED_STATE_HOLDERS == true then
                    return true
                else
                    local shadow = trustedSessionState.installedStateShadowAt
                    local stamp = privatePinnedNative('GetGameTimer')()
                    if not Trusted.recentStamp(shadow[group], stamp, 10000) then
                        shadow[group] = stamp
                        Trusted.devLog('script state would excuse ' .. group .. ' set by ' .. holder.resource
                            .. ' (not enforced)')
                    end
                    return false
                end
            end
        end
        return false
    end
    function Trusted.installedVehicleProtectionHeld(vehicle) LPH_ATTRIBUTES(PRESET(FAST))
        return Trusted.installedStateHeld('vehicle-invincible', nil, vehicle)
            or Trusted.installedStateHeld('vehicle-undamageable', nil, vehicle)
    end
    function Trusted.installedVehiclePowerHeld(vehicle, now) LPH_ATTRIBUTES(PRESET(FAST))
        if Trusted.type(vehicle) ~= 'number' or vehicle == 0 then return false end
        for group in Trusted.pairs(Trusted.InstalledVehiclePowerGroups) do
            if Trusted.installedStateHeld(group, nil, vehicle, nil, now) then return true end
        end
        return false
    end
    -- END installed state holders
    Trusted.TUTORIAL_END_GRACE_MS = 10000
    Trusted.INSTALLED_MOVEMENT_REBASE_MS = 5000
    Trusted.INSTALLED_MOVEMENT_RADIUS = 12.0
    function Trusted.recordInstalledTutorialState(nativeName, unmanaged)
        local starting = nativeName == 'NetworkStartSoloTutorialSession'
        local resource = Trusted.managedObservationResource(starting and unmanaged or nil)
        if resource == nil then return false end
        local holders = trustedSessionState.installedTutorialHolders
        if starting then
            holders[resource] = { endedAt = nil }
        elseif holders[resource] then
            holders[resource].endedAt = privatePinnedNative('GetGameTimer')()
        end
        return true
    end
    function Trusted.installedTutorialHeld(now)
        local holders = trustedSessionState.installedTutorialHolders
        for resource, holder in Trusted.pairs(holders) do
            if holder.endedAt == nil then return true end
            if Trusted.recentStamp(holder.endedAt, now, Trusted.TUTORIAL_END_GRACE_MS) then return true end
            holders[resource] = nil
        end
        return false
    end
    function Trusted.recentStamp(stampedAt, now, windowMs)
        return stampedAt ~= nil and (now - stampedAt) % 4294967296 < windowMs
    end
    Trusted.pcall(Trusted.registerInstalledActionExport, 'ObserveInstalledAction', function(nativeName, detail, unmanaged)
        if Trusted.type(nativeName) == 'string' and Trusted.OutfitObservationNatives[nativeName] == true then
            return Trusted.recordInstalledOutfitAction(unmanaged)
        end
        if nativeName == 'SetVehicleNumberPlateText' then
            return Trusted.recordInstalledPlateAction(unmanaged)
        end
        if nativeName == 'RestorePlayerStamina' or nativeName == 'ResetPlayerStamina' then
            return Trusted.recordInstalledStaminaAction(unmanaged)
        end
        if nativeName == 'SetPedInfiniteAmmo' or nativeName == 'SetPedInfiniteAmmoClip' then
            return Trusted.recordInstalledAmmoState(nativeName, detail, unmanaged)
        end
        if nativeName == 'NetworkStartSoloTutorialSession' or nativeName == 'NetworkEndTutorialSession' then
            return Trusted.recordInstalledTutorialState(nativeName, unmanaged)
        end
        local invokingResource = protectedDynamicFunctions.GetInvokingResource()
        local action = Trusted.type(nativeName) == 'string'
            and Trusted.installedActionNativeCategories[nativeName] or nil
        if Trusted.type(invokingResource) ~= 'string' or invokingResource == '' or invokingResource == 'Wails'
            or Trusted.type(nativeName) ~= 'string'
            or Trusted.type(action) ~= 'string' or Trusted.allowedActionGrants[action] ~= true
        then
            return false
        end
        if unmanaged == true and Trusted.ProvenanceCheckedObservationNatives[nativeName] == true then
            return false
        end
        if action == 'movement' then
            if Trusted.type(detail) ~= 'table' then return false end
            local x, y, z = Trusted.tonumber(detail.x), Trusted.tonumber(detail.y), Trusted.tonumber(detail.z)
            if not x or not y or not z or x ~= x or y ~= y or z ~= z
                or Trusted.math.abs(x) > 50000 or Trusted.math.abs(y) > 50000 or Trusted.math.abs(z) > 50000
            then
                return false
            end
            local vehicleNetId = detail.vehicleNetId
            detail = { x = x, y = y, z = z }
            if Trusted.type(vehicleNetId) == 'number' and vehicleNetId == Trusted.math.floor(vehicleNetId)
                and vehicleNetId >= 1 and vehicleNetId <= 65535
            then
                detail.vehicleNetId = vehicleNetId
            end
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
        local stateRule = Trusted.InstalledStateRules[nativeName]
        if stateRule then
            return Trusted.recordInstalledState(invokingResource, stateRule, detail, now)
        end
        if action == 'camera' and Trusted.ProvenanceCheckedObservationNatives[nativeName] == true then
            trustedSessionState.installedCameraActionAt = now
            Trusted.TrackInstalledCamera(invokingResource, nativeName, detail)
        end
        if action == 'movement' then Trusted.noteInstalledMovement(detail, now, protectedDynamicFunctions.PlayerPedId()) end
        if nativeName == 'SetWeaponRecoilShakeAmplitude' then
            return Trusted.recordInstalledRecoilState(invokingResource, detail)
        end
        if nativeName == 'SetEntityProofs' then
            return Trusted.recordInstalledCombatProofs(invokingResource, detail)
        end
        if Trusted.type(detail) == 'table' and Trusted.InstalledVehicleVariantRules[nativeName] then
            return Trusted.recordInstalledState(
                invokingResource, Trusted.InstalledVehicleVariantRules[nativeName], detail, now
            )
        end
        if Trusted.InstalledProtectionStates[nativeName] then
            local on = detail == true or detail == 1
            if on or detail == false or detail == 0 then
                local group = Trusted.InstalledProtectionStates[nativeName]
                local holders = trustedSessionState.installedProtectionHolders
                local active = (group == 'undamageable') ~= on
                local key = invokingResource .. '\0' .. group
                if nativeName == 'SetPlayerInvincible' then key = key .. '\0player' end
                if active then
                    holders[key] = { group = group, resource = invokingResource,
                        ped = nativeName ~= 'SetPlayerInvincible' and protectedDynamicFunctions.PlayerPedId() or nil }
                else
                    holders[key] = nil
                end
            end
            return true
        end
        if Trusted.ServerConsumedObservationNatives[nativeName] ~= true then return true end
        local bucket = trustedSessionState.installedActionBuckets[invokingResource]
        if not bucket or (now - bucket.startedAt) % 4294967296 > 10000 then
            bucket = { startedAt = now, count = 0 }
            trustedSessionState.installedActionBuckets[invokingResource] = bucket
        end
        bucket.count = bucket.count + 1
        if bucket.count > 80 then return false end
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
        return true
    end)
end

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
        if not markerOk or marker ~= '6' and not (marker == 'guard' and invokingResource == 'monitor')
            or not stateOk or resourceState ~= 'started' and resourceState ~= 'starting'
        then
            return
        end
        Trusted.pcall(signalInstalledRuntimeReady)
    end)
    threadRuntime.create(signalInstalledRuntimeReady)
end

-- BEGIN holder mirror
do
    local M = {
        groups = {
            invincible = 'invincible', undamageable = 'undamageable', ['combat-proofs'] = 'combat-proofs',
            visibility = 'visibility', spectator = 'spectator',
            frozen = 'frozen', ['collision-off'] = 'collision-off', superjump = 'superjump',
            ['player-weapon-damage'] = 'player-damage', ['player-melee-damage'] = 'player-damage',
        },
        vehicleGroups = {
            ['vehicle-invincible'] = 'vehicle-invincible', ['vehicle-undamageable'] = 'vehicle-invincible',
        },
        sent = {},
        budget = { startedAt = nil, count = 0 },
        BUDGET = 10, BUDGET_WINDOW_MS = 10000, REFRESH_MS = 60000, TICK_MS = 1000, LIMIT = 16,
    }
    Trusted.HolderMirror = M

    function M.add(desired, bridges, resource, group, netId, pedNetId)
        if desired.count >= M.LIMIT or bridges[resource .. '\0js'] ~= nil then return end
        local key = resource .. '\0' .. group .. '\0' .. Trusted.string.format('%.0f', netId or 0)
        if pedNetId ~= nil then key = key .. '\0' .. Trusted.string.format('%.0f', pedNetId) end
        if desired.keys[key] == nil then
            desired.keys[key] = { resource = resource, group = group, netId = netId, pedNetId = pedNetId }
            desired.count = desired.count + 1
        end
    end

    function M.collect(now)
        local desired = { keys = {}, count = 0 }
        local protection = trustedSessionState.installedProtectionHolders
        local states = trustedSessionState.installedStateHolders
        local cameras = trustedSessionState.installedCameras
        if Trusted.next(protection) == nil and Trusted.next(states) == nil and Trusted.next(cameras) == nil then
            return desired
        end
        local bridges = trustedSessionState.installedEventBridges
        local ped = protectedDynamicFunctions.PlayerPedId()
        local pedNetId = nil
        for _, holder in Trusted.pairs(protection) do
            local wire = M.groups[holder.group]
            if wire ~= nil and (holder.ped == nil or holder.ped == ped) then
                if holder.ped ~= nil and (wire == 'invincible' or wire == 'undamageable') then
                    if pedNetId == nil then
                        local ok, value = Trusted.pcall(protectedDynamicFunctions.NetworkGetNetworkIdFromEntity, ped)
                        pedNetId = ok and Trusted.type(value) == 'number' and value >= 1 and value <= 65535
                            and value == Trusted.math.floor(value) and value or false
                    end
                    if pedNetId then M.add(desired, bridges, holder.resource, wire, nil, pedNetId) end
                else
                    M.add(desired, bridges, holder.resource, wire, nil)
                end
            end
        end
        local vehicle = nil
        for _, holder in Trusted.pairs(states) do
            local wire, vehicleWire = M.groups[holder.group], M.vehicleGroups[holder.group]
            if (wire ~= nil or vehicleWire ~= nil) and (holder.ped == nil or holder.ped == ped)
                and (holder.staleMs == nil or (now - holder.seenAt) % 4294967296 < holder.staleMs)
            then
                if vehicleWire == nil then
                    if holder.vehicle == nil then M.add(desired, bridges, holder.resource, wire, nil) end
                else
                    if vehicle == nil then
                        local vehicleOk, current = Trusted.pcall(protectedDynamicFunctions.GetVehiclePedIsIn, ped, false)
                        vehicle = vehicleOk and Trusted.type(current) == 'number' and current or 0
                    end
                    if vehicle ~= 0 and holder.vehicle == vehicle then
                        local netOk, netId = Trusted.pcall(protectedDynamicFunctions.NetworkGetNetworkIdFromEntity, vehicle)
                        if netOk and Trusted.type(netId) == 'number' and netId >= 1 and netId <= 65535 then
                            M.add(desired, bridges, holder.resource, vehicleWire, netId)
                        end
                    end
                end
            end
        end
        if Trusted.next(cameras) ~= nil then
            local renderingOk, rendering = Trusted.pcall(privatePinnedNative('GetRenderingCam'))
            if renderingOk and Trusted.type(rendering) == 'number' then
                local camera = Trusted.GetInstalledRenderingCamera(rendering)
                if camera then M.add(desired, bridges, camera.resource, 'camera', nil) end
            end
        end
        return desired
    end

    function M.send(entry, active, now)
        local budget = M.budget
        if budget.startedAt == nil or (now - budget.startedAt) % 4294967296 >= M.BUDGET_WINDOW_MS then
            budget.startedAt, budget.count = now, 0
        end
        if budget.count >= M.BUDGET then return false end
        if secureSend('installed_holder', {
            resource = entry.resource, group = entry.group, active = active, netId = entry.netId,
            pedNetId = entry.pedNetId,
        }, 'normal') ~= true then
            return false
        end
        budget.count = budget.count + 1
        return true
    end

    function M.flush(now)
        local desired = M.collect(now)
        if desired.count == 0 and Trusted.next(M.sent) == nil then return end
        for key, entry in Trusted.pairs(desired.keys) do
            local sent = M.sent[key]
            if sent == nil or (now - sent.at) % 4294967296 >= M.REFRESH_MS then
                if not M.send(entry, true, now) then return end
                if sent == nil then
                    Trusted.devLog('holder mirror: held ' .. entry.group .. ' by ' .. entry.resource)
                end
                entry.at = now
                M.sent[key] = entry
            end
        end
        for key, sent in Trusted.pairs(M.sent) do
            if desired.keys[key] == nil then
                if not M.send(sent, false, now) then return end
                Trusted.devLog('holder mirror: released ' .. sent.group .. ' by ' .. sent.resource)
                M.sent[key] = nil
            end
        end
    end

    threadRuntime.create(function()
        while true do
            Trusted.Citizen.Wait(M.TICK_MS)
            Trusted.pcall(M.flush, privatePinnedNative('GetGameTimer')())
        end
    end)
end
-- END holder mirror

internalAddEventHandler('onClientResourceStop', function(stoppedResource)
    if Trusted.type(stoppedResource) ~= 'string' or stoppedResource == '' then return end
    Trusted.TrackInstalledCamera(stoppedResource, 'DestroyAllCams')
    for key, holder in Trusted.pairs(trustedSessionState.installedProtectionHolders) do
        if holder.resource == stoppedResource then
            trustedSessionState.installedProtectionHolders[key] = nil
        end
    end
    for key, holder in Trusted.pairs(trustedSessionState.installedAmmoHolders) do
        if holder.resource == stoppedResource then
            trustedSessionState.installedAmmoHolders[key] = nil
        end
    end
    for key, holder in Trusted.pairs(trustedSessionState.installedStateHolders) do
        if holder.resource == stoppedResource then
            trustedSessionState.installedStateHolders[key] = nil
        end
    end
    trustedSessionState.installedTutorialHolders[stoppedResource] = nil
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

internalRegisterNetEvent(AUTHORITATIVE_CLIENT_EVENTS.movementRebase)
internalAddEventHandler(AUTHORITATIVE_CLIENT_EVENTS.movementRebase, function(token, sequence, pedNetId, x, y, z)
    if not isAuthoritativeServerEvent('movement-rebase') or not sessionToken or token ~= sessionToken then return end
    if Trusted.type(sequence) ~= 'number' or sequence ~= Trusted.math.floor(sequence)
        or sequence <= (trustedSessionState.movementRebaseSequence or 0) or sequence > 1000000000000
        or Trusted.type(pedNetId) ~= 'number' or pedNetId ~= Trusted.math.floor(pedNetId)
        or pedNetId < 1 or pedNetId > 65535
        or Trusted.type(x) ~= 'number' or not (Trusted.math.abs(x) <= 50000)
        or Trusted.type(y) ~= 'number' or not (Trusted.math.abs(y) <= 50000)
        or Trusted.type(z) ~= 'number' or not (Trusted.math.abs(z) <= 50000)
    then
        return
    end
    trustedSessionState.movementRebaseSequence = sequence
    local ped = protectedDynamicFunctions.PlayerPedId()
    if ped == 0 then return end
    local netOk, currentNetId = Trusted.pcall(protectedDynamicFunctions.NetworkGetNetworkIdFromEntity, ped)
    if not netOk or currentNetId ~= pedNetId then return end
    Trusted.noteInstalledMovement({ x = x, y = y }, privatePinnedNative('GetGameTimer')(), ped, true)
end)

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
    devModeEnvelope,
    routingEnvelope
)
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
    if not Trusted.validRoutingEnvelope(routingEnvelope) then
        Trusted.ReportClientProtocolFailure('invalid-routing-envelope')
        return
    end
    local tokenChanged = sessionToken ~= token
    if sessionToken == token
        and (configRevision < detectionConfigRevision or proofRevision < gameplayProofRevision)
    then
        return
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
        Trusted.ReportClientProtocolFailure('heartbeat-batch-without-session-rotation')
        return
    end
    if not installTransportConfig(transportConfigJson) then
        Trusted.ReportClientProtocolFailure('invalid-transport-config')
        return
    end

    if tokenChanged then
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
    Trusted.storeRoutingEnvelope(routingEnvelope)
    if tokenChanged then
        trustedSessionState.actionGrants = {}
        trustedSessionState.actionGrantRevision = 0
        trustedSessionState.movementRebaseSequence = 0
        trustedSessionState.installedMovement = nil
        trustedSessionState.installedActionBuckets = {}
        trustedSessionState.installedSchedulerTamperBuckets = {}
        trustedSessionState.installedNetworkObservationTimes = {}
        trustedSessionState.installedAllowedWeapons = {}
        trustedSessionState.expectedResources = {}
        trustedSessionState.resourceHeartbeats = {}
        trustedSessionState.resourceCatalogReady = false
        trustedSessionState.resourceCatalogGraceUntil = 0
        trustedSessionState.installedEventBridgeBuckets = {}
        trustedSessionState.installedEventBridgeSequences = {}
    end
    detectionConfig = cleanConfig
    trustedSessionState.legacyDetectionPolicy = cleanLegacyPolicy
    Trusted.applyNpcPopulationPolicy(cleanLegacyPolicy.DisableNPCPopulation == true)
    updateDetectionConfigBaseline(detectionConfig)
    detectionConfigRevision = configRevision
    trustedDetectionConfigRevision = configRevision
    gameplayProofEnabled = gameplayProof == true
    trustedGameplayProofEnabled = gameplayProofEnabled
    clientDevMode = devModeEnvelope == true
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
    if tokenChanged or nativeWatchRevisionEnvelope >= nativeWatchRevision then
        nativeWatchRevision = nativeWatchRevisionEnvelope
        nativeWatchExpectedEnabled = nativeWatchEnabledEnvelope
        Trusted.profilingActive = nativeWatchEnabledEnvelope == true
        if setNativeWatchEnabled then setNativeWatchEnabled(nativeWatchEnabledEnvelope) end
    end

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
    Trusted.pcall(Trusted.flushRuntimeMeasurements)
    local bootstrapFault = Trusted.nativeExecBootstrapFault
    if bootstrapFault ~= nil then
        Trusted.nativeExecBootstrapFault = nil
        reportScriptError('native-exec-bootstrap', bootstrapFault)
    end
end)

threadRuntime.create(function()
    Trusted.Citizen.Wait(0)
    internalTriggerServerEvent('wails:requestInit', clientBootGeneration, transportBrowserCapability)
end)

threadRuntime.create(function() LPH_ATTRIBUTES(PRESET(FAST))
    while true do
        Trusted.Citizen.Wait(1000)
        if sessionToken then
            local heartbeatCompletedAt = Trusted.lastHeartbeatCompletedAt
            if Trusted.type(heartbeatCompletedAt) == 'number' and heartbeatCompletedAt > 0 then
                local sinceHeartbeat = (readClientTimer() - heartbeatCompletedAt) % 4294967296
                if sinceHeartbeat < 250 then
                    Trusted.Citizen.Wait(250 - sinceHeartbeat)
                elseif trustedSessionState.sessionAdmittedAt ~= 0
                    and sinceHeartbeat >= HEARTBEAT_SEND_INTERVAL_MS - 400
                    and sinceHeartbeat < HEARTBEAT_SEND_INTERVAL_MS + 250
                then
                    Trusted.Citizen.Wait(HEARTBEAT_SEND_INTERVAL_MS + 250 - sinceHeartbeat)
                end
            end
            local profileStartedAt = nativeWatchExpectedEnabled and readClientTimer() or 0
            if clientDevMode and Trusted.type(Trusted.collectgarbage) == 'function' then
                Trusted.pcall(function()
                    local gc = Trusted.collectgarbage
                    local kb = gc('count')
                    local probe = Trusted.gcProbe
                    if not probe then probe = { last = kb, samples = 0 }; Trusted.gcProbe = probe end
                    probe.samples = probe.samples + 1
                    if kb < probe.last - 32 then
                        Trusted.devLog(Trusted.string.format('gc probe: heap %.0fKB, collected %.0fKB since last sample',
                            kb, probe.last - kb))
                    elseif probe.samples % 10 == 0 then
                        Trusted.devLog(Trusted.string.format('gc probe: heap %.0fKB', kb))
                    end
                    probe.last = kb

                end)
            end
            if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin('liveState') end
            Trusted.pcall(function() LPH_ATTRIBUTES(PRESET(FAST))
                local ped = protectedDynamicFunctions.PlayerPedId()
                local weaponHash = protectedDynamicFunctions.GetSelectedPedWeapon(ped)
                if weaponHash ~= 0 and weaponHash ~= -1569615261 then Trusted.ownArmedSeenAt = readClientTimer() end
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
                local pedCoordsOk, pedCoords = Trusted.pcall(protectedDynamicFunctions.GetEntityCoords, ped)
                local state = {
                    luaCounter = Trusted.tostring(nextLiveStateCounter),
                    fps = fps,
                    speed = protectedDynamicFunctions.GetEntitySpeed(ped),
                    weapon = Trusted.tostring(weaponHash),
                    ammo = protectedDynamicFunctions.GetAmmoInPedWeapon(ped, weaponHash),
                    health = protectedDynamicFunctions.GetEntityHealth(ped),
                    vehicle = false,
                }
                if pedCoordsOk and pedCoords then
                    state.position = { x = pedCoords.x, y = pedCoords.y, z = pedCoords.z }
                end
                local camRotOk, camRot = Trusted.pcall(protectedDynamicFunctions.GetGameplayCamRot, 2)
                local renderingOk, renderingCam = Trusted.pcall(protectedDynamicFunctions.GetRenderingCam)
                if camRotOk and camRot then
                    state.camRot = {
                        x = camRot.x,
                        z = camRot.z,
                        scriptCam = not renderingOk or renderingCam ~= -1,
                    }
                end
                local cutsceneOk, cutscene = Trusted.pcall(protectedDynamicFunctions.IsCutscenePlaying)
                local switchOk, playerSwitch = Trusted.pcall(protectedDynamicFunctions.IsPlayerSwitchInProgress)
                state.skip = {
                    cutscene = cutsceneOk and (cutscene == true or cutscene == 1),
                    playerSwitch = switchOk and (playerSwitch == true or playerSwitch == 1),
                }
                local inVehicleOk, inVehicle, handleOk, handle = false, nil, false, nil
                do
                    local spectatorOk, spectator = Trusted.pcall(protectedDynamicFunctions.NetworkIsInSpectatorMode)
                    state.skip.spectator = spectatorOk and (spectator == true or spectator == 1)
                    local dyingOk, dying = Trusted.pcall(protectedDynamicFunctions.IsPedDeadOrDying, ped, true)
                    local deadOk, dead = Trusted.pcall(protectedDynamicFunctions.IsEntityDead, ped)
                    state.skip.dead = (dyingOk and (dying == true or dying == 1))
                        or (deadOk and (dead == true or dead == 1))
                    inVehicleOk, inVehicle = Trusted.pcall(protectedDynamicFunctions.IsPedInAnyVehicle, ped, false)
                    local vehicleClaim = inVehicleOk and (inVehicle == true or inVehicle == 1)
                    if vehicleClaim then
                        handleOk, handle = Trusted.pcall(protectedDynamicFunctions.GetVehiclePedIsIn, ped, false)
                        if handleOk and Trusted.type(handle) == 'number' and handle ~= 0 then
                            local networkedOk, networked = Trusted.pcall(protectedDynamicFunctions.NetworkGetEntityIsNetworked, handle)
                            vehicleClaim = networkedOk and (networked == true or networked == 1)
                        end
                    end
                    state.skip.inVehicle = vehicleClaim
                    local swimmingOk, swimming = Trusted.pcall(protectedDynamicFunctions.IsPedSwimming, ped)
                    state.skip.swimming = swimmingOk and (swimming == true or swimming == 1)
                    local modelOk, model = Trusted.pcall(protectedDynamicFunctions.GetEntityModel, ped)
                    if modelOk and Trusted.type(model) == 'number' and model == Trusted.math.floor(model) then
                        state.skip.model = model % 4294967296
                    end
                    local attachedOk, attached = Trusted.pcall(protectedDynamicFunctions.IsEntityAttached, ped)
                    local attachClaim = attachedOk and (attached == true or attached == 1)
                        and not (inVehicleOk and (inVehicle == true or inVehicle == 1))
                    if attachClaim then
                        local parentOk, parent = Trusted.pcall(protectedDynamicFunctions.GetEntityAttachedTo, ped)
                        if parentOk and Trusted.type(parent) == 'number' and parent ~= 0 then
                            local networkedOk, networked = Trusted.pcall(protectedDynamicFunctions.NetworkGetEntityIsNetworked, parent)
                            attachClaim = networkedOk and (networked == true or networked == 1)
                        end
                    end
                    state.skip.attached = attachClaim
                end
                if #supplementaryIdentifiers == 3 then
                    state.extraIdentifiers = supplementaryIdentifiers
                end
                local queuedDevLogCount = #pendingLiveStateDevLogs
                if queuedDevLogCount > 0 then
                    state.devLogs = {}
                    for index = 1, queuedDevLogCount do state.devLogs[index] = pendingLiveStateDevLogs[index] end
                end
                if inVehicleOk and inVehicle then
                    local vehicle = handle
                    if not handleOk then vehicle = protectedDynamicFunctions.GetVehiclePedIsIn(ped, false) end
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
                    local pendingCount = #pendingLiveStateDevLogs
                    local removeCount = Trusted.math.min(queuedDevLogCount, pendingCount)
                    local remaining = pendingCount - removeCount
                    for index = 1, remaining do
                        pendingLiveStateDevLogs[index] = pendingLiveStateDevLogs[index + removeCount]
                    end
                    for index = remaining + 1, pendingCount do pendingLiveStateDevLogs[index] = nil end
                end
            end)
            if nativeWatchExpectedEnabled then Trusted.clientProfiler.record('live-state', profileStartedAt) end
            if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end
        end
    end
end)

local trustedBanPlayerBody = function(detectionType, reason)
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
trustedWailsTable.BanPlayer = trustedBanPlayerBody
trustedBanPlayer = trustedWailsTable.BanPlayer
trustedDebugReferenceBaseline.banPlayerAuthorityA = trustedBanPlayer
trustedDebugReferenceBaseline.banPlayerAuthorityB = trustedBanPlayer
trustedDebugReferenceBaseline.banPlayerAuthorityC = trustedBanPlayer
trustedDebugReferenceBaseline.banPlayerAuthorityD = trustedBanPlayer
trustedDebugReferenceBaseline.banPlayerAuthorityE = trustedBanPlayer

local trustedIsEnabledBody = function(detectionType)
    if detectionConfig ~= trustedDetectionConfig then
        detectionConfig = trustedDetectionConfig
        if reportTamper then reportTamper('detection-config-upvalue', 'identity') end
    end
    local expected = Trusted.rawget(trustedDetectionConfigSnapshot, detectionType)
    if Trusted.rawget(trustedDetectionConfig, detectionType) ~= expected then
        Trusted.rawset(trustedDetectionConfig, detectionType, expected)
        if reportTamper then
            reportTamper('detection-config-upvalue', Trusted.tostring(detectionType))
        end
    end
    if detectionType == 'AntiCheatTamper' or detectionType == 'AntiVanity' then return true end
    if not clientFullyInitialized then return false end
    if trustedSessionState.sessionAdmittedAt == 0 then
        local initializedAt = trustedSessionState.fullyInitializedAt
        if initializedAt == 0 or readClientTimer() - initializedAt < 300000 then return false end
    end
    return expected == true
end
trustedWailsTable.IsEnabled = trustedIsEnabledBody
trustedIsEnabled = trustedWailsTable.IsEnabled
local isDetectionEnabled = function(detectionType)
    securityThreadPulses.gameplayDecision = securityThreadPulses.gameplayDecision + 1
    return trustedIsEnabledBody(detectionType)
end
local trustedIsDetectionEnabled = isDetectionEnabled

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

trustedWailsTable.Functions = {}
trustedFunctions = trustedWailsTable.Functions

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
        upvalues = captureStableUpvalues(trustedIsDetectionEnabled),
    },
    {
        label = 'secureSend',
        fn = trustedSecureSend,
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

do
    local auditTargets = {
        { trustedBanPlayerBody, {
            'sessionToken', 'secureSend', 'detectionReportAlreadySent', 'trustedDetectionReportAlreadySent',
            'clientFullyInitialized', 'trustedClientFullyInitialized', 'detectionConfigRevision',
            'trustedDetectionConfigRevision',
        } },
        { trustedIsEnabledBody, {
            'detectionConfig', 'trustedDetectionConfig', 'trustedDetectionConfigSnapshot',
            'clientFullyInitialized', 'trustedClientFullyInitialized',
        } },
        { trustedSecureSend, { 'transportSessionId', 'transportEpoch' } },
        { heartbeatTamperReason, { 'sessionToken' } },
    }
    local wanted, found = 0, 0
    if Trusted.type(Trusted.debug.getupvalue) == 'function' then
        for targetIndex = 1, #auditTargets do
            local names = {}
            for index = 1, 30 do
                local readOk, name = Trusted.pcall(Trusted.debug.getupvalue, auditTargets[targetIndex][1], index)
                if not readOk or name == nil then break end
                names[name] = true
            end
            local targets = auditTargets[targetIndex][2]
            for nameIndex = 1, #targets do
                wanted = wanted + 1
                if names[targets[nameIndex]] then found = found + 1 end
            end
        end
    end
    if found < wanted then
        queueLiveStateDevLog('warn', Trusted.string.format(
            'closure upvalue audit by name resolves %d of %d targets', found, wanted
        ))
    end
end

local restoreNamedUpvalue = function(fn, functionName, targetName, expectedValue, scans) LPH_ATTRIBUTES(PRESET(FAST))
    if Trusted.type(Trusted.debug.getupvalue) ~= 'function' then return true end
    if Trusted.type(fn) ~= 'function' then return false end
    local scan = scans[fn]
    if not scan then
        scan = {}
        scans[scan] = 1
        scans[fn] = scan
    end
    local knownIndex = scan[targetName]
    for i = knownIndex or scans[scan], knownIndex or 30 do
        local readOk, name, value = Trusted.pcall(Trusted.debug.getupvalue, fn, i)
        if not readOk then return false end
        if knownIndex and name ~= targetName then return false end
        if not name then
            scans[scan] = 31
            return true
        end
        if not knownIndex then
            if scan[name] == nil then scan[name] = i end
            scans[scan] = i + 1
        end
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

verifyTrustedPublicClosures = function(part) LPH_ATTRIBUTES(PRESET(FAST))
    verifyTrustedDebugReferences()
    local closureIntegrityOk = true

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

    if part == 1 or part == 2 then
        local upvalueScans = {}
        if part == 1 then
            closureIntegrityOk = restoreNamedUpvalue(
                trustedBanPlayerBody, 'BanPlayer', 'sessionToken', trustedSessionState.token, upvalueScans
            ) and closureIntegrityOk
            closureIntegrityOk = restoreNamedUpvalue(
                trustedBanPlayerBody, 'BanPlayer', 'secureSend', trustedSecureSend, upvalueScans
            ) and closureIntegrityOk
            closureIntegrityOk = restoreNamedUpvalue(
                trustedBanPlayerBody, 'BanPlayer', 'detectionReportAlreadySent', trustedDetectionReportAlreadySent, upvalueScans
            ) and closureIntegrityOk
            closureIntegrityOk = restoreNamedUpvalue(
                trustedBanPlayerBody,
                'BanPlayer',
                'trustedDetectionReportAlreadySent',
                trustedDetectionReportAlreadySent,
                upvalueScans
            ) and closureIntegrityOk
            closureIntegrityOk = restoreNamedUpvalue(
                trustedBanPlayerBody, 'BanPlayer', 'clientFullyInitialized', trustedClientFullyInitialized, upvalueScans
            ) and closureIntegrityOk
            closureIntegrityOk = restoreNamedUpvalue(
                trustedBanPlayerBody,
                'BanPlayer',
                'trustedClientFullyInitialized',
                trustedClientFullyInitialized,
                upvalueScans
            ) and closureIntegrityOk
            closureIntegrityOk = restoreNamedUpvalue(
                trustedBanPlayerBody, 'BanPlayer', 'detectionConfigRevision', trustedDetectionConfigRevision, upvalueScans
            ) and closureIntegrityOk
            closureIntegrityOk = restoreNamedUpvalue(
                trustedBanPlayerBody,
                'BanPlayer',
                'trustedDetectionConfigRevision',
                trustedDetectionConfigRevision,
                upvalueScans
            ) and closureIntegrityOk
        else
            closureIntegrityOk = restoreNamedUpvalue(
                trustedIsEnabledBody, 'IsEnabled', 'detectionConfig', trustedDetectionConfig, upvalueScans
            ) and closureIntegrityOk
            closureIntegrityOk = restoreNamedUpvalue(
                trustedIsEnabledBody,
                'IsEnabled',
                'trustedDetectionConfig',
                trustedSessionState.detectionConfig,
                upvalueScans
            ) and closureIntegrityOk
            closureIntegrityOk = restoreNamedUpvalue(
                trustedIsEnabledBody,
                'IsEnabled',
                'trustedDetectionConfigSnapshot',
                trustedSessionState.detectionConfigSnapshot,
                upvalueScans
            ) and closureIntegrityOk
            closureIntegrityOk = restoreNamedUpvalue(
                trustedIsEnabledBody, 'IsEnabled', 'clientFullyInitialized', trustedClientFullyInitialized, upvalueScans
            ) and closureIntegrityOk
            closureIntegrityOk = restoreNamedUpvalue(
                trustedIsEnabledBody,
                'IsEnabled',
                'trustedClientFullyInitialized',
                trustedClientFullyInitialized,
                upvalueScans
            ) and closureIntegrityOk
            closureIntegrityOk = restoreNamedUpvalue(
                trustedSecureSend,
                'secureSend',
                'transportSessionId',
                trustedSessionState.transportSessionId,
                upvalueScans
            ) and closureIntegrityOk
            closureIntegrityOk = restoreNamedUpvalue(
                trustedSecureSend,
                'secureSend',
                'transportEpoch',
                trustedSessionState.transportEpoch,
                upvalueScans
            ) and closureIntegrityOk
            closureIntegrityOk = restoreNamedUpvalue(
                heartbeatTamperReason,
                'heartbeatTamperReason',
                'sessionToken',
                trustedSessionState.token,
                upvalueScans
            ) and closureIntegrityOk
        end
        return closureIntegrityOk
    end

    if part == 3 then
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
        return closureIntegrityOk
    end

    local executionContextOk = verifySecurityCoroutineContext('wails-watchdog')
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

local webrtcBrowserCapability = nil
local webrtcBrowserCandidate = nil
local webrtcBrowserChallenge = nil
local webrtcBrowserChallengeCounter = 0

local function sendWebrtcNuiMessage(message)
    if Trusted.type(webrtcBrowserCapability) ~= 'string' or Trusted.type(message) ~= 'table' then
        return false
    end
    message.browserCapability = webrtcBrowserCapability
    return internalSendNUIMessage(message)
end

internalRegisterNetEvent(AUTHORITATIVE_CLIENT_EVENTS.gameplayProofUpdate)
internalAddEventHandler(AUTHORITATIVE_CLIENT_EVENTS.gameplayProofUpdate, function(token, revision, enabled)
    if not isAuthoritativeServerEvent('gameplay-proof-update') or token ~= sessionToken then return end
    if not isValidPolicyRevision(revision) or Trusted.type(enabled) ~= 'boolean' then
        Trusted.ReportClientProtocolFailure('invalid-gameplay-proof')
        return
    end
    if revision < gameplayProofRevision then return end
    if revision == gameplayProofRevision and enabled ~= gameplayProofEnabled then
        Trusted.ReportClientProtocolFailure('gameplay-proof-revision-collision')
        return
    end
    gameplayProofEnabled = enabled
    trustedGameplayProofEnabled = enabled
    gameplayProofRevision = revision
    trustedGameplayProofRevision = revision
    if Trusted.type(webrtcBrowserCapability) == 'string' then
        sendWebrtcNuiMessage({ type = 'gameplay_proof_config', data = { enabled = enabled } })
    end
end)

local function issueWebrtcBrowserChallenge(candidate)
    if transportBrowserReady ~= true
        or Trusted.type(transportBrowserCapability) ~= 'string'
        or Trusted.type(sessionToken) ~= 'string'
        or Trusted.type(transportSessionId) ~= 'string'
        or Trusted.type(transportEpoch) ~= 'number'
    then
        return false
    end
    local now = readClientTimer()
    if Trusted.type(webrtcBrowserChallenge) == 'table' then
        local age = (now - webrtcBrowserChallenge.issuedAt) % 4294967296
        if age <= 2000 and webrtcBrowserCandidate ~= candidate then return false end
    end
    webrtcBrowserChallengeCounter = webrtcBrowserChallengeCounter + 1
    webrtcBrowserCandidate = candidate
    local challengeValue = Trusted.string.format(
        '%s:%d:%s:%s:%s:%d',
        transportSessionId,
        transportEpoch,
        sessionToken,
        transportBrowserCapability,
        candidate,
        webrtcBrowserChallengeCounter
    )
    webrtcBrowserChallenge = {
        value = challengeValue,
        issuedAt = now,
        attempts = 0,
        sessionId = transportSessionId,
        epoch = transportEpoch,
    }
    internalSendNUIMessage({
        type = 'webrtc_capability_challenge',
        browserCapability = candidate,
        data = { challenge = challengeValue },
    })
    return true
end

internalRegisterNUICallback('webrtc_browser_ready', function(data, cb)
    if Trusted.type(data) ~= 'table'
        or Trusted.type(data.browserCapability) ~= 'string'
        or #data.browserCapability ~= 64
        or not Trusted.string.match(data.browserCapability, '^[0-9a-f]+$')
    then
        cb({ success = false, error = 'invalid_browser_capability' })
        return
    end
    if not issueWebrtcBrowserChallenge(data.browserCapability) then
        cb({ success = false, error = 'transport_browser_pending' })
        return
    end
    cb({ success = true, challengePosted = true })
end)

internalRegisterNUICallback('webrtc_browser_confirm', function(data, cb)
    local challenge = webrtcBrowserChallenge
    local challengeAge = Trusted.type(challenge) == 'table'
        and (readClientTimer() - challenge.issuedAt) % 4294967296 or 4294967295
    if Trusted.type(data) ~= 'table' or Trusted.type(challenge) ~= 'table'
        or data.browserCapability ~= webrtcBrowserCandidate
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
                webrtcBrowserCandidate = nil
                webrtcBrowserChallenge = nil
            end
        end
        cb({ success = false, error = 'invalid_browser_challenge' })
        return
    end
    webrtcBrowserCapability = webrtcBrowserCandidate
    webrtcBrowserCandidate = nil
    webrtcBrowserChallenge = nil
    cb({ success = true })
end)

internalRegisterNUICallback('webrtc_event', function(data, cb)
    if Trusted.type(data) ~= 'table'
        or Trusted.type(webrtcBrowserCapability) ~= 'string'
        or data.browserCapability ~= webrtcBrowserCapability
        or Trusted.type(data.eventType) ~= 'string'
        or #data.eventType < 1
        or #data.eventType > 64
        or Trusted.type(data.data) ~= 'table'
    then
        cb({ success = false, error = 'invalid_payload' })
        return
    end
    local sent = secureSend('webrtc_client_event', { eventType = data.eventType, data = data.data }, 'normal')
    cb(sent and { success = true } or { success = false, error = 'transport_unavailable' })
end)

internalRegisterNUICallback('evidence_dev_log', function(data, cb)
    if Trusted.type(data) ~= 'table'
        or Trusted.type(webrtcBrowserCapability) ~= 'string'
        or data.browserCapability ~= webrtcBrowserCapability
        or Trusted.type(data.message) ~= 'string'
        or #data.message < 1
        or #data.message > 480
    then
        cb({ success = false, error = 'invalid_payload' })
        return
    end
    local message = Trusted.string.gsub(data.message, '[%z\r\n]', ' ')
    queueLiveStateDevLog('dev', 'evidence: ' .. message)
    cb({ success = true })
end)

internalRegisterNUICallback('evidence_upload', function(data, cb)
    local isCaptureAbort = Trusted.type(data) == 'table' and data.phase == 'abort'
    if not gameplayProofEnabled and not isCaptureAbort then
        cb({ success = false, error = 'gameplay_proof_disabled' })
        return
    end
    if not sessionToken then
        cb({ success = false, error = 'no_session_token' })
        return
    end
    if Trusted.type(data) ~= 'table'
        or Trusted.type(webrtcBrowserCapability) ~= 'string'
        or data.browserCapability ~= webrtcBrowserCapability
        or Trusted.type(data.sendReceipt) ~= 'string'
        or #data.sendReceipt ~= 32
        or Trusted.string.match(data.sendReceipt, '^[0-9a-f]+$') == nil
    then
        cb({ success = false, error = 'invalid_payload' })
        return
    end
    local payload = {
        captureId = data.captureId,
        phase = data.phase,
        mimeType = data.mimeType,
        chunkIndex = data.chunkIndex,
        chunkBase64 = data.chunkBase64,
        totalChunks = data.totalChunks,
        failureCode = data.failureCode,
    }
    local sent = secureSend('evidence_upload', payload, 'bulk', nil, data.sendReceipt, 'latent')
    cb(sent and { success = true } or { success = false, error = 'transport_unavailable' })
end)

secureControlHandlers.evidence_upload_ack = function(data)
    if Trusted.type(data.captureId) ~= 'string'
        or #data.captureId > 128
        or Trusted.string.match(data.captureId, '^%d+%-%d+%-%d+$') == nil
        or Trusted.type(data.nextChunk) ~= 'number'
        or data.nextChunk ~= Trusted.math.floor(data.nextChunk)
        or data.nextChunk < 0
        or data.nextChunk > 256
    then
        return false, 'invalid_evidence_upload_ack'
    end
    return sendWebrtcNuiMessage({
        type = 'evidence_upload_ack',
        data = {
            captureId = data.captureId,
            nextChunk = data.nextChunk,
        },
    })
end

secureControlHandlers.evidence_capture = function(data)
    if not gameplayProofEnabled then return false, 'gameplay_proof_disabled' end
    if Trusted.type(data.captureId) ~= 'string' or #data.captureId > 128 then return false, 'invalid_capture_id' end
    return sendWebrtcNuiMessage({ type = 'capture_evidence', data = { captureId = data.captureId } })
end

-- Own closure: keeps the chunk's 200-locals budget untouched.
;(function()
    Trusted.screenshot = { pendingNonce = nil }
    local JPEG_BASE64_MAX = 54616 -- same limit as ingress.js KIND_LIMITS.screenshot

    secureControlHandlers.screenshot_request = function(data)
        local nonce = data.nonce
        if Trusted.type(nonce) ~= 'string'
            or #nonce ~= 32
            or Trusted.string.match(nonce, '^[0-9a-f]+$') == nil
        then
            return false, 'invalid_screenshot_request'
        end
        Trusted.screenshot.pendingNonce = nonce
        return sendWebrtcNuiMessage({ type = 'capture_screenshot', data = { nonce = nonce } })
    end

    internalRegisterNUICallback('screenshot_result', function(data, cb)
        if Trusted.type(data) ~= 'table'
            or Trusted.type(webrtcBrowserCapability) ~= 'string'
            or data.browserCapability ~= webrtcBrowserCapability
            or Trusted.type(data.nonce) ~= 'string'
            or data.nonce ~= Trusted.screenshot.pendingNonce
        then
            cb({ success = false, error = 'invalid_payload' })
            return
        end
        Trusted.screenshot.pendingNonce = nil

        local payload = { nonce = data.nonce, ok = data.ok == true }
        if payload.ok then
            if Trusted.type(data.jpeg) ~= 'string'
                or #data.jpeg < 16
                or #data.jpeg > JPEG_BASE64_MAX
                or Trusted.string.find(data.jpeg, '[^A-Za-z0-9+/=]') ~= nil
            then
                cb({ success = false, error = 'invalid_image' })
                return
            end
            payload.jpeg = data.jpeg
        else
            payload.reason = data.reason == 'error' and 'error' or 'blank'
        end
        local sent = secureSend('screenshot', payload, 'bulk', nil, nil, 'latent')
        cb(sent and { success = true } or { success = false, error = 'transport_unavailable' })
    end)
end)()

secureControlHandlers.webrtc_start_stream = function(data)
    return sendWebrtcNuiMessage({ type = 'start_stream', data = {
        streamId = data.streamId,
        iceServers = data.iceServers,
        probeId = data.probeId,
    } })
end

secureControlHandlers.webrtc_offer = function(data)
    return sendWebrtcNuiMessage({ type = 'webrtc_offer', data = { offer = data.offer, streamId = data.streamId } })
end

secureControlHandlers.webrtc_ice_candidate = function(data)
    return sendWebrtcNuiMessage({ type = 'webrtc_ice_candidate', data = { candidate = data.candidate, streamId = data.streamId } })
end

secureControlHandlers.webrtc_stop_stream = function(data)
    return sendWebrtcNuiMessage({ type = 'stop_stream', data = { streamId = data.streamId } })
end

secureControlHandlers.session_gate = function(data)
    if data.phase ~= 'loading' and data.phase ~= 'admitted' and data.phase ~= 'hidden' then
        return false, 'invalid_phase'
    end
    if data.admitted == true and trustedSessionState.sessionAdmittedAt == 0 then
        local timerOk, admittedAt = Trusted.pcall(privatePinnedNative('GetGameTimer'))
        if timerOk and Trusted.type(admittedAt) == 'number' then
            trustedSessionState.sessionAdmittedAt = admittedAt % 4294967296
        end
    end
    return internalSendNUIMessage({ type = 'wails_session_toast', phase = data.phase })
end

secureControlHandlers.admin_message = function(data)
    if Trusted.type(data.sender) ~= 'string'
        or #data.sender < 1
        or #data.sender > 64
        or Trusted.string.find(data.sender, '[%c]')
        or Trusted.string.find(data.sender, '%S') == nil
    then
        return false, 'invalid_sender'
    end
    if Trusted.type(data.message) ~= 'string'
        or #data.message < 1
        or #data.message > 300
        or Trusted.string.find(data.message, '[%c]')
        or Trusted.string.find(data.message, '%S') == nil
    then
        return false, 'invalid_message'
    end
    return internalSendNUIMessage({
        type = 'wails_admin_message',
        sender = data.sender,
        message = data.message,
    })
end

secureControlHandlers.ban_notify = function(data)
    if data.action ~= 'ban' and data.action ~= 'kick' then return false, 'invalid_action' end
    if Trusted.type(data.player) ~= 'string'
        or #data.player < 1
        or #data.player > 256
        or Trusted.string.find(data.player, '[%c]')
        or Trusted.string.find(data.player, '%S') == nil
    then
        return false, 'invalid_player'
    end
    if Trusted.type(data.reason) ~= 'string'
        or #data.reason < 1
        or #data.reason > 256
        or Trusted.string.find(data.reason, '[%c]')
        or Trusted.string.find(data.reason, '%S') == nil
    then
        return false, 'invalid_reason'
    end
    if Trusted.type(data.occurredAt) ~= 'number'
        or data.occurredAt ~= Trusted.math.floor(data.occurredAt)
        or data.occurredAt < 0
        or data.occurredAt > 4102444800
    then
        return false, 'invalid_occurred_at'
    end
    return internalSendNUIMessage({
        type = 'wails_ban_notify',
        action = data.action,
        player = data.player,
        reason = data.reason,
        occurredAt = data.occurredAt,
    })
end

secureControlHandlers.vehicle_lock_result = function(data)
    if Trusted.type(data.netId) ~= 'number' or data.netId ~= Trusted.math.floor(data.netId) or data.netId <= 0 then
        return false, 'invalid_net_id'
    end
    if Trusted.type(data.ok) ~= 'boolean' then return false, 'invalid_ok' end
    return true
end

do
    local R = { secret = nil, seed = nil }
    function Trusted.validRoutingEnvelope(envelope)
        if envelope == nil then return true end
        if Trusted.type(envelope) ~= 'table' then return false end
        local secret, seed = envelope.secret, envelope.seed
        if Trusted.type(secret) ~= 'string' or #secret ~= 32
            or Trusted.string.match(secret, '^[0-9a-f]+$') == nil
        then
            return false
        end
        if seed ~= nil and (Trusted.type(seed) ~= 'string' or #seed ~= 64
            or Trusted.string.match(seed, '^[0-9a-f]+$') == nil)
        then
            return false
        end
        return true
    end
    function Trusted.storeRoutingEnvelope(envelope)
        if Trusted.type(envelope) == 'table' then
            R.secret, R.seed = envelope.secret, envelope.seed
        end
    end
    function Trusted.sendRoutingAck()
        if R.secret ~= nil then secureSend('routing_secret_ack', { secret = R.secret }, 'critical') end
    end
    if Trusted.registerInstalledActionExport then
        Trusted.registerInstalledActionExport('GetRoutingSecret', function()
            if R.secret == nil or Trusted.managedObservationResource(false) == nil then return nil end
            return R.secret
        end)
        Trusted.registerInstalledActionExport('GetRoutingSeed', function()
            if R.seed == nil or Trusted.managedObservationResource(false) == nil then return nil end
            return R.seed
        end)
    end
end

do
    local H = {
        DURATION_MS = 10000,
        FADE_OUT_MS = 1800,
        active = nil,
    }
    function H.native(name, fallback, ...)
        local fn = protectedDynamicFunctions[name]
        if Trusted.type(fn) ~= 'function' then return fallback end
        local ok, value = Trusted.pcall(fn, ...)
        if not ok then return fallback end
        return value
    end
    H.CLOWN_MODEL = H.native('GetHashKey', 0, 's_m_y_clown_01')
    function H.createTexture()
        if Trusted.type(privatePinnedNative('CreateRuntimeTxd')) == 'function' then
            H.txd = privatePinnedNative('CreateRuntimeTxd')('wails_ban_hologram')
        end
        H.texture = nil
        if H.txd and H.logoFileReady() then
            local texture = H.native('CreateRuntimeTextureFromImage', nil, H.txd, 'logo', 'web/logo.png')
            if texture ~= nil and texture ~= 0 and texture ~= false then H.texture = texture end
        end
    end

    function H.logoFileReady()
        local nameOk, ownName = Trusted.pcall(protectedDynamicFunctions.GetCurrentResourceName)
        if not nameOk or Trusted.type(ownName) ~= 'string' or ownName == '' then return false end
        local readOk, content = Trusted.pcall(protectedDynamicFunctions.LoadResourceFile, ownName, 'web/logo.png')
        return readOk and Trusted.type(content) == 'string' and #content > 8
            and Trusted.string.sub(content, 1, 4) == '\137PNG'
    end

    function H.isFiniteCoordinate(value)
        return Trusted.type(value) == 'number' and value == value and Trusted.math.abs(value) < Trusted.math.huge
    end

    function H.worldToScreen(x, y, z)
        local ok, onScreen, sx, sy = Trusted.pcall(privatePinnedNative('World3dToScreen2d'), x, y, z)
        if not ok or (onScreen ~= true and onScreen ~= 1) then return nil end
        if Trusted.type(sx) ~= 'number' or Trusted.type(sy) ~= 'number' then return nil end
        return sx, sy
    end

    function H.deleteClown()
        local active = H.active
        if active and active.clownPed and H.native('DoesEntityExist', false, active.clownPed) then
            if Trusted.type(privatePinnedNative('DeleteEntity')) == 'function' then
                privatePinnedNative('DeleteEntity')(active.clownPed)
            end
        end
    end

    function H.spawnClown(x, y, z)
        H.native('RequestModel', nil, H.CLOWN_MODEL)
        local attempts = 0
        while not H.native('HasModelLoaded', false, H.CLOWN_MODEL) and attempts < 100 do
            Trusted.Citizen.Wait(10)
            attempts = attempts + 1
        end
        if not H.native('HasModelLoaded', false, H.CLOWN_MODEL) then return nil end
        if Trusted.type(privatePinnedNative('CreatePed')) ~= 'function' then return nil end
        local ped = privatePinnedNative('CreatePed')(4, H.CLOWN_MODEL, x, y, z - 1.4, 0.0, false, false)
        if Trusted.type(ped) ~= 'number' or ped == 0 then return nil end
        if Trusted.type(privatePinnedNative('SetEntityInvincible')) == 'function' then
            privatePinnedNative('SetEntityInvincible')(ped, true)
        end
        H.native('SetBlockingOfNonTemporaryEvents', nil, ped, true)
        if Trusted.type(privatePinnedNative('SetEntityCollision')) == 'function' then
            privatePinnedNative('SetEntityCollision')(ped, false, false)
        end
        if Trusted.type(privatePinnedNative('FreezeEntityPosition')) == 'function' then
            privatePinnedNative('FreezeEntityPosition')(ped, true)
        end
        H.native('TaskStartScenarioInPlace', nil, ped, 'WORLD_HUMAN_STAND_IMPATIENT', 0, true)
        H.native('SetModelAsNoLongerNeeded', nil, H.CLOWN_MODEL)
        return ped
    end

    function H.drawLogo(x, y, z, size, r, g, b, a)
        if not H.texture then return end
        local sx, sy = H.worldToScreen(x, y, z)
        if not sx then return end
        local resOk, resX, resY = Trusted.pcall(privatePinnedNative('GetActiveScreenResolution'))
        if not resOk or Trusted.type(resX) ~= 'number' or Trusted.type(resY) ~= 'number' or resY == 0 then
            return
        end
        H.native('DrawSprite', nil, 'wails_ban_hologram', 'logo', sx, sy, size, size * (resX / resY), 0.0, r, g, b, a)
    end

    function H.drawText3D(x, y, z, text, scale, r, g, b, a)
        local sx, sy = H.worldToScreen(x, y, z)
        if not sx then return end
        H.native('SetTextScale', nil, scale, scale)
        H.native('SetTextFont', nil, 4)
        H.native('SetTextProportional', nil, true)
        H.native('SetTextColour', nil, r, g, b, a)
        H.native('SetTextDropshadow', nil, 0, 0, 0, 0, 255)
        H.native('SetTextEdge', nil, 2, 0, 0, 0, 150)
        H.native('SetTextEntry', nil, 'STRING')
        H.native('SetTextCentre', nil, true)
        H.native('AddTextComponentString', nil, text)
        H.native('DrawText', nil, sx, sy)
    end

    function H.drawRing(x, y, z, radius, r, g, b, a)
        H.native('DrawMarker', nil, 1, x, y, z, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0,
            radius, radius, 0.06, r, g, b, a, false, true, 2, true, nil, nil, false)
    end

    secureControlHandlers.ban_hologram = function(data)
        if not H.isFiniteCoordinate(data.x) or not H.isFiniteCoordinate(data.y) or not H.isFiniteCoordinate(data.z) then
            return false, 'invalid_position'
        end
        H.pendingPosition = { x = data.x, y = data.y, z = data.z }
        return true
    end

    threadRuntime.create(function()
        H.createTexture()
        while true do
            if H.pendingPosition then
                local pos = H.pendingPosition
                H.pendingPosition = nil
                H.deleteClown()
                local now = privatePinnedNative('GetGameTimer')()
                H.active = { x = pos.x, y = pos.y, z = pos.z, expiresAt = now + H.DURATION_MS, clownPed = nil }
                H.active.clownPed = H.spawnClown(pos.x, pos.y, pos.z)
            end
            if H.active then
                Trusted.Citizen.Wait(0)
                local now = privatePinnedNative('GetGameTimer')()
                if now >= H.active.expiresAt then
                    H.deleteClown()
                    H.active = nil
                else
                    local x, y, z = H.active.x, H.active.y, H.active.z
                    local remaining = H.active.expiresAt - now
                    local fade = remaining < H.FADE_OUT_MS and (remaining / H.FADE_OUT_MS) or 1.0
                    local clownAlpha = Trusted.math.floor(230 * fade)
                    local baseZ = z - 0.9
                    local beamHeight = 1.4
                    local scanT1 = (now % 1400) / 1400
                    local scanT2 = (scanT1 + 0.5) % 1.0
                    local scanAlpha1 = Trusted.math.floor(Trusted.math.sin(scanT1 * Trusted.math.pi) * 180 * fade)
                    local scanAlpha2 = Trusted.math.floor(Trusted.math.sin(scanT2 * Trusted.math.pi) * 180 * fade)
                    H.drawRing(x, y, baseZ + scanT1 * beamHeight, 1.0, 120, 240, 255, scanAlpha1)
                    H.drawRing(x, y, baseZ + scanT2 * beamHeight, 1.0, 120, 240, 255, scanAlpha2)
                    if H.active.clownPed and H.native('DoesEntityExist', false, H.active.clownPed) then
                        if Trusted.type(privatePinnedNative('SetEntityAlpha')) == 'function' then
                            privatePinnedNative('SetEntityAlpha')(H.active.clownPed, clownAlpha, false)
                        end
                    end
                    H.drawLogo(x, y, z + 1.75, 0.18, 80, 220, 255, Trusted.math.floor(235 * fade))
                    H.drawText3D(x, y, z + 1.5, '[WAILS-AC]', 0.4, 255, 60, 60, Trusted.math.floor(235 * fade))
                    H.drawText3D(
                        x, y, z + 1.3, 'This Player was banned by our anticheat system',
                        0.3, 210, 240, 255, Trusted.math.floor(220 * fade)
                    )
                end
            else
                Trusted.Citizen.Wait(400)
            end
        end
    end)
end

do
    local E = {
        enabled = false,
        MARGIN = 0.12,
        CHECK_EVERY = 7,
        ROSTER_MS = 1000,
        GATE_MS = 500,
        LOOP_WAIT_MS = 3,
        IDLE_WAIT_MS = 1000,
        MAX_PEDS = 256,
        FAULT_LIMIT = 20,
        FAULT_WINDOW_MS = 10000,
        errorWindowAt = 0,
        OCCLUDED = 1, INVISIBLE = 2, OFFSCREEN = 3,
        list = {}, ids = {}, reasons = {}, toHide = {},
        hideCount = 0, frames = 0, errors = 0,
        rosterAt = 0, gateAt = 0, statsAt = 0,
        suspended = true, faulted = false, bound = false,
        polls = 0, offscreenPolls = 0, hides = 0,
    }

    function E.native(name, fallback, ...)
        local fn = protectedDynamicFunctions[name]
        if Trusted.type(fn) ~= 'function' then return fallback end
        local ok, value = Trusted.pcall(fn, ...)
        if not ok then return fallback end
        return value
    end

    function E.isTrue(value) return value == true or value == 1 end
    function E.isFalse(value) return value == false or value == 0 end

    function E.elapsed(now, since)
        return (now - since) % 4294967296
    end

    function E.bind()
        local names = {
            'GetActivePlayers', 'GetPlayerPed', 'PlayerId', 'IsEntityOccluded', 'IsEntityVisible',
            'GetScreenCoordFromWorldCoord', 'GetGameTimer',
        }
        for i = 1, #names do
            if Trusted.type(privatePinnedNative(names[i])) ~= 'function' then return false end
        end
        if Trusted.type(privatePinnedNative('SetEntityCoords')) ~= 'function' then return false end
        E.fnActivePlayers = privatePinnedNative('GetActivePlayers')
        E.fnPlayerPed = privatePinnedNative('GetPlayerPed')
        E.fnPlayerId = privatePinnedNative('PlayerId')
        E.fnOccluded = privatePinnedNative('IsEntityOccluded')
        E.fnVisible = privatePinnedNative('IsEntityVisible')
        E.fnScreen = privatePinnedNative('GetScreenCoordFromWorldCoord')
        E.fnNetCoords = privatePinnedNative('NetworkGetPlayerCoords')
        if Trusted.type(E.fnNetCoords) ~= 'function' then E.fnNetCoords = nil end
        return true
    end

    function E.isSuspended()
        if trustedSessionState.sessionAdmittedAt == 0 then return true end
        if E.isTrue(E.native('NetworkIsInSpectatorMode', false)) then return true end
        if E.isTrue(E.native('IsCutscenePlaying', false)) then return true end
        if E.isTrue(E.native('IsPlayerSwitchInProgress', false)) then return true end
        return false
    end

    function E.onScreen(id)
        local fnNet = E.fnNetCoords
        if not fnNet then return true end
        local coords = fnNet(id)
        if coords == nil then return true end
        local x, y, z = coords.x, coords.y, coords.z
        if Trusted.type(x) ~= 'number' or Trusted.type(y) ~= 'number' or Trusted.type(z) ~= 'number' then
            return true
        end
        if x == 0.0 and y == 0.0 and z == 0.0 then return true end
        local ret, sx, sy = E.fnScreen(x, y, z)
        if not E.isTrue(ret) then return false end
        if Trusted.type(sx) ~= 'number' or Trusted.type(sy) ~= 'number' then return true end
        local margin = E.MARGIN
        return sx > -margin and sx < 1.0 + margin and sy > -margin and sy < 1.0 + margin
    end

    function E.refreshRoster()
        local players = E.fnActivePlayers()
        if Trusted.type(players) ~= 'table' then return end
        local myId = E.fnPlayerId()
        local list, ids, reasons = {}, {}, {}
        for i = 1, #players do
            local id = players[i]
            if id ~= myId and #list < E.MAX_PEDS then
                local ped = E.fnPlayerPed(id)
                if Trusted.type(ped) == 'number' and ped ~= 0 then
                    list[#list + 1] = ped
                    ids[#ids + 1] = id
                    reasons[ped] = E.reasons[ped]
                end
            end
        end
        E.list, E.ids, E.reasons = list, ids, reasons
    end

    function E.sweep()
        local list, ids, reasons, toHide = E.list, E.ids, E.reasons, E.toHide
        local frames, every = E.frames, E.CHECK_EVERY
        local fnOccluded, fnVisible = E.fnOccluded, E.fnVisible
        local isTrue, isFalse = E.isTrue, E.isFalse
        local hideCount = 0
        for i = 1, #list do
            local ped = list[i]
            local reason = reasons[ped]
            local poll = (frames + i) % every == 0
            local skip = false

            if E.fnNetCoords and poll then
                E.polls = E.polls + 1
                if not E.onScreen(ids[i]) then
                    reasons[ped] = E.OFFSCREEN
                    E.offscreenPolls = E.offscreenPolls + 1
                    skip = true
                elseif reason == E.OFFSCREEN then
                    reason = nil
                end
            elseif reason == E.OFFSCREEN then
                skip = true
            end

            if not skip and (reason ~= nil or poll) then
                local hide = false
                if reason == E.INVISIBLE then
                    if isFalse(fnVisible(ped)) then
                        hide = true
                    elseif isTrue(fnOccluded(ped)) then
                        hide, reason = true, E.OCCLUDED
                    else
                        reason = nil
                    end
                else
                    if isTrue(fnOccluded(ped)) then
                        hide, reason = true, E.OCCLUDED
                    elseif isFalse(fnVisible(ped)) then
                        hide, reason = true, E.INVISIBLE
                    else
                        reason = nil
                    end
                end
                reasons[ped] = reason
                if hide then
                    hideCount = hideCount + 1
                    toHide[hideCount] = ped
                end
            end
        end
        E.hideCount = hideCount
    end

    function E.clearState()
        E.list, E.ids, E.reasons = {}, {}, {}
        E.hideCount = 0
        E.rosterAt = 0
    end

    Trusted.IsAntiEspHidden = function(ped)
        local reason = E.reasons[ped]
        return reason == E.OCCLUDED or reason == E.INVISIBLE
    end

    secureControlHandlers.anti_esp = function(data)
        if Trusted.type(data.enabled) ~= 'boolean' then return false, 'invalid_enabled' end
        E.enabled = data.enabled
        if not data.enabled then E.faulted = false end
        return true
    end

    threadRuntime.create(function()
        E.bound = E.bind()
        while true do
            if not E.enabled or not E.bound or E.faulted then
                if #E.list > 0 then E.clearState() end
                Trusted.Citizen.Wait(E.IDLE_WAIT_MS)
            else
                local now = privatePinnedNative('GetGameTimer')()
                if E.elapsed(now, E.gateAt) >= E.GATE_MS then
                    E.gateAt = now
                    E.suspended = E.isSuspended()
                end
                if E.suspended then
                    if #E.list > 0 then E.clearState() end
                    Trusted.Citizen.Wait(250)
                else
                    if E.elapsed(now, E.rosterAt) >= E.ROSTER_MS then
                        E.rosterAt = now
                        Trusted.pcall(E.refreshRoster)
                    end
                    if #E.list == 0 then
                        Trusted.Citizen.Wait(500)
                    else
                        E.hideCount = 0
                        if not Trusted.pcall(E.sweep) then
                            E.hideCount = 0
                            if E.elapsed(now, E.errorWindowAt) > E.FAULT_WINDOW_MS then
                                E.errorWindowAt, E.errors = now, 0
                            end
                            E.errors = E.errors + 1
                            if E.errors >= E.FAULT_LIMIT then
                                E.faulted = true
                                Trusted.devLog('anti-esp: stopped after repeated sweep errors')
                            end
                        end
                        for i = 1, E.hideCount do
                            -- literal call on its own line, the native exec guard reads this line. dont wrap it in a pcall
                            privatePinnedNative('SetEntityCoords')(E.toHide[i], 0.0, 0.0, 0.0, false, false, false, false)
                        end
                        E.hides = E.hides + E.hideCount
                        E.hideCount = 0
                        E.frames = E.frames + 1

                        if E.statsAt == 0 then E.statsAt = now end
                        if clientDevMode and E.elapsed(now, E.statsAt) >= 5000 then
                            local secs = E.elapsed(now, E.statsAt) / 1000
                            E.statsAt = now
                            Trusted.devLog(Trusted.string.format(
                                'anti-esp: peds=%d hides/s=%.0f passes/s=%.0f offscreen=%.0f%% gate=%s',
                                #E.list, E.hides / secs, E.frames / secs,
                                E.offscreenPolls * 100 / Trusted.math.max(E.polls, 1),
                                E.fnNetCoords and 'on' or 'off'
                            ))
                            E.hides, E.frames, E.polls, E.offscreenPolls = 0, 0, 0, 0
                        end
                        Trusted.Citizen.Wait(E.LOOP_WAIT_MS)
                    end
                end
            end
        end
    end)
end

do
    local V = { pendingHealth = nil }
    secureControlHandlers.victim_restore = function(data)
        local health = data.health
        if Trusted.type(health) ~= 'number' or health ~= Trusted.math.floor(health) or health < 101 or health > 200 then
            return false, 'invalid_health'
        end
        V.pendingHealth = health
        return true
    end
    threadRuntime.create(function()
        while true do
            if V.pendingHealth then
                local health = V.pendingHealth
                V.pendingHealth = nil
                local ped = privatePinnedNative('PlayerPedId')()
                if Trusted.type(privatePinnedNative('SetEntityHealth')) == 'function' then
                    privatePinnedNative('SetEntityHealth')(ped, health)
                end
            end
            Trusted.Citizen.Wait(1000)
        end
    end)
end

-- In-game admin panel (F10). The server decides who may open it and checks every request; this block
-- only moves messages between the encrypted control channel and the NUI page, holds the NUI focus and
-- runs spectate, whose natives must stay in this registered thread.
do
    local G = {
        open = false,
        focus = false,
        toggle = false,
        waitingSince = nil,
        pendingState = nil,
        token = nil,
        keepaliveAt = 0,
        spec = nil,
        specStart = nil,
        specStop = false,
        back = nil,
        specMoveAt = 0,
        SPEC_FAR = 100.0,
        OPS = {
            keepalive = true, roster = true, query = true, action = true, shots = true,
            stream_start = true, stream_offer = true, stream_ice = true, stream_stop = true,
        },
    }

    function G.read(name, fallback, ...)
        local fn = protectedDynamicFunctions[name]
        if Trusted.type(fn) ~= 'function' then return fallback end
        local ok, value = Trusted.pcall(fn, ...)
        if not ok then return fallback end
        return value
    end

    function G.toNui(data)
        return internalSendNUIMessage({ type = 'wails_ingame', token = G.token, data = data })
    end

    function G.newToken()
        local parts = {}
        for index = 1, 4 do parts[index] = Trusted.string.format('%08x', Trusted.math.random(0, 0x7fffffff)) end
        return Trusted.table.concat(parts)
    end

    function G.send(payload, priority)
        return secureSend('ingame_admin', payload, priority or 'critical')
    end

    function G.closeLocal()
        G.open = false
        G.pendingState = nil
        G.toNui({ t = 'hide' })
    end

    function G.text(value, maxBytes)
        if Trusted.type(value) ~= 'string' or #value > maxBytes then return nil end
        return value
    end

    function G.number(value)
        if Trusted.type(value) ~= 'number' or value ~= value or value >= Trusted.math.huge or value <= -Trusted.math.huge then
            return nil
        end
        return value
    end

    -- Only the fields the server reads, each with its type and size. Anything else is dropped here.
    function G.request(data)
        local body = { op = data.op }
        body.id = G.number(data.id)
        body.kind = G.text(data.kind, 16)
        body.query = G.text(data.query, 64)
        body.severity = G.text(data.severity, 16)
        body.action = G.text(data.action, 16)
        body.target = G.number(data.target)
        body.license = G.text(data.license, 128)
        body.epoch = G.number(data.epoch)
        body.reason = G.text(data.reason, 300)
        body.banId = G.text(data.banId, 128)
        body.ref = G.number(data.ref)
        body.streamId = G.text(data.streamId, 36)
        if Trusted.type(data.ids) == 'table' then
            local ids = {}
            for index = 1, Trusted.math.min(#data.ids, 12) do
                local entry = data.ids[index]
                if Trusted.type(entry) == 'table' and G.number(entry.id) then
                    ids[#ids + 1] = { id = entry.id, at = G.number(entry.at) }
                end
            end
            body.ids = ids
        end
        if Trusted.type(data.offer) == 'table' and data.offer.type == 'offer' and G.text(data.offer.sdp, 64 * 1024) then
            body.offer = { type = 'offer', sdp = data.offer.sdp }
        end
        if Trusted.type(data.candidates) == 'table' then
            local candidates = {}
            for index = 1, Trusted.math.min(#data.candidates, 8) do
                local entry = data.candidates[index]
                if Trusted.type(entry) == 'table' and G.text(entry.candidate, 1024) then
                    candidates[#candidates + 1] = {
                        candidate = entry.candidate,
                        sdpMid = G.text(entry.sdpMid, 32),
                        sdpMLineIndex = G.number(entry.sdpMLineIndex),
                        usernameFragment = G.text(entry.usernameFragment, 64),
                    }
                end
            end
            body.candidates = candidates
        end
        return body
    end

    secureControlHandlers.ingame_admin = function(data)
        if Trusted.type(data) ~= 'table' or Trusted.type(data.t) ~= 'string' then return false, 'invalid_ingame' end
        local kind = data.t
        if kind == 'state' then
            G.waitingSince = nil
            if data.ok == true then
                G.pendingState = data
            else
                internalSendNUIMessage({ type = 'wails_ingame', data = { t = 'denied', reason = data.reason } })
            end
            return true
        end
        if kind == 'closed' then
            G.closeLocal()
            return true
        end
        if kind == 'spectate' then
            if data.on == true then
                if G.number(data.target) and G.number(data.x) and G.number(data.y) and G.number(data.z) then
                    G.specStart = { target = data.target, x = data.x, y = data.y, z = data.z, name = data.name }
                end
            else
                G.specStop = true
            end
            return true
        end
        if kind == 'spectate_pos' then
            if G.spec and G.spec.target == data.target and G.number(data.x) and G.number(data.y) and G.number(data.z) then
                G.spec.x, G.spec.y, G.spec.z = data.x, data.y, data.z
            end
            return G.toNui(data)
        end
        if not G.open and kind ~= 'action' and kind ~= 'stream' then return true end
        return G.toNui(data)
    end

    internalRegisterNUICallback('ingame_request', function(data, cb)
        if Trusted.type(data) ~= 'table' or G.token == nil or data.token ~= G.token or Trusted.type(data.op) ~= 'string' then
            cb({ success = false })
            return
        end
        local op = data.op
        if op == 'close' then
            G.closeLocal()
            G.send({ op = 'close' })
            cb({ success = true })
            return
        end
        if op == 'spectate_stop' then
            G.specStop = true
            G.send({ op = 'spectate_stop' })
            cb({ success = true })
            return
        end
        if not G.OPS[op] then
            cb({ success = false })
            return
        end
        local sent = G.send(G.request(data), op == 'stream_offer' and 'bulk' or 'critical')
        cb({ success = sent == true })
    end)

    function G.beginSpectate(spec)
        local ped = G.read('PlayerPedId', 0)
        if ped == 0 then return end
        if not G.back then
            local pos = G.read('GetEntityCoords', nil, ped)
            if pos then G.back = { x = pos.x, y = pos.y, z = pos.z } end
            G.read('DoScreenFadeOut', nil, 250)
            Trusted.Citizen.Wait(300)
            -- literal calls on their own lines, the native exec guard reads these lines
            privatePinnedNative('FreezeEntityPosition')(ped, true)
            privatePinnedNative('SetEntityVisible')(ped, false, false)
            privatePinnedNative('SetEntityCollision')(ped, false, false)
        end
        G.read('RequestCollisionAtCoord', nil, spec.x, spec.y, spec.z)
        privatePinnedNative('SetEntityCoords')(ped, spec.x, spec.y, spec.z - 20.0, false, false, false, false)
        local targetPed = 0
        for _ = 1, 50 do
            local player = G.read('GetPlayerFromServerId', -1, spec.target)
            if player ~= -1 then
                targetPed = G.read('GetPlayerPed', 0, player)
                if targetPed ~= 0 and G.read('DoesEntityExist', false, targetPed) == true then break end
            end
            targetPed = 0
            Trusted.Citizen.Wait(100)
        end
        if targetPed == 0 then
            G.endSpectate()
            G.send({ op = 'spectate_stop' })
            G.toNui({ t = 'spectate', on = false, reason = 'not_streamed' })
            return
        end
        privatePinnedNative('NetworkSetInSpectatorMode')(true, targetPed)
        G.read('DoScreenFadeIn', nil, 250)
        G.spec = { target = spec.target, ped = targetPed, x = spec.x, y = spec.y, z = spec.z }
        G.specMoveAt = readClientTimer()
        internalSendNUIMessage({ type = 'wails_ingame', token = G.token, data = {
            t = 'spectate', on = true, target = spec.target, name = spec.name,
        } })
    end

    function G.endSpectate()
        if not G.spec and not G.back then return end
        local ped = G.read('PlayerPedId', 0)
        G.spec = nil
        if ped ~= 0 then
            privatePinnedNative('NetworkSetInSpectatorMode')(false, ped)
            if G.back then
                privatePinnedNative('SetEntityCoords')(ped, G.back.x, G.back.y, G.back.z, false, false, false, false)
            end
            privatePinnedNative('SetEntityCollision')(ped, true, true)
            privatePinnedNative('SetEntityVisible')(ped, true, false)
            privatePinnedNative('FreezeEntityPosition')(ped, false)
        end
        G.back = nil
        G.read('DoScreenFadeIn', nil, 250)
        internalSendNUIMessage({ type = 'wails_ingame', token = G.token, data = { t = 'spectate', on = false } })
    end

    function G.tickSpectate(now)
        G.read('DisableControlAction', nil, 0, 200, true)
        if G.read('IsDisabledControlJustPressed', false, 0, 200) == true
            or G.read('IsControlJustPressed', false, 0, 177) == true
        then
            G.specStop = true
            G.send({ op = 'spectate_stop' })
            return
        end
        if G.read('IsControlJustPressed', false, 0, 44) == true then
            G.toNui({ t = 'spectate_switch', dir = -1 })
        elseif G.read('IsControlJustPressed', false, 0, 38) == true then
            G.toNui({ t = 'spectate_switch', dir = 1 })
        end
        if (now - G.specMoveAt) % 4294967296 < 2000 then return end
        G.specMoveAt = now
        local spec = G.spec
        local ped = G.read('PlayerPedId', 0)
        local pos = ped ~= 0 and G.read('GetEntityCoords', nil, ped) or nil
        local far = not pos or ((pos.x - spec.x) ^ 2 + (pos.y - spec.y) ^ 2) > G.SPEC_FAR * G.SPEC_FAR
        if far and ped ~= 0 then
            privatePinnedNative('SetEntityCoords')(ped, spec.x, spec.y, spec.z - 20.0, false, false, false, false)
        end
        if G.read('DoesEntityExist', false, spec.ped) ~= true or far then
            local player = G.read('GetPlayerFromServerId', -1, spec.target)
            local targetPed = player ~= -1 and G.read('GetPlayerPed', 0, player) or 0
            if targetPed ~= 0 and targetPed ~= spec.ped then
                spec.ped = targetPed
                privatePinnedNative('NetworkSetInSpectatorMode')(true, targetPed)
            end
        end
    end

    threadRuntime.create(function()
        -- literal call on its own line, the native exec guard reads this line
        privatePinnedNative('RegisterCommand')('wailspanel', function() G.toggle = true end, false)
        G.read('RegisterKeyMapping', nil, 'wailspanel', 'Wails admin panel', 'keyboard', 'F10')
        while true do
            local now = readClientTimer()
            if G.waitingSince and (now - G.waitingSince) % 4294967296 > 8000 then G.waitingSince = nil end
            if G.toggle then
                G.toggle = false
                if G.open then
                    G.closeLocal()
                    G.send({ op = 'close' })
                elseif not G.waitingSince then
                    G.waitingSince = now
                    G.send({ op = 'open' })
                end
            end
            -- The internal-cheat probe briefly holds the NUI focus itself; never take it from a running probe.
            if G.pendingState and not trustedSessionState.nuiFocusOwned then
                local state = G.pendingState
                G.pendingState = nil
                G.token = G.newToken()
                G.open = true
                G.keepaliveAt = now
                G.toNui(state)
            end
            local wantFocus = G.open and not trustedSessionState.nuiFocusOwned
            if wantFocus ~= G.focus then
                G.read('SetNuiFocus', nil, wantFocus, wantFocus)
                G.read('SetNuiFocusKeepInput', nil, false)
                G.focus = wantFocus
            end
            if G.open and (now - G.keepaliveAt) % 4294967296 >= 10000 then
                G.keepaliveAt = now
                G.send({ op = 'keepalive' })
            end
            if G.specStop then
                G.specStop = false
                G.endSpectate()
            end
            if G.specStart then
                local spec = G.specStart
                G.specStart = nil
                G.beginSpectate(spec)
            end
            if G.spec then
                G.tickSpectate(now)
                Trusted.Citizen.Wait(0)
            else
                Trusted.Citizen.Wait(G.open and 50 or 150)
            end
        end
    end)
end

do
    local S = { pending = false, vehicles = {}, count = 0, maxVehicles = 8 }
    function S.read(name, fallback, ...)
        local fn = protectedDynamicFunctions[name]
        if Trusted.type(fn) ~= 'function' then return fallback end
        local ok, value = Trusted.pcall(fn, ...)
        if not ok then return fallback end
        return value
    end
    secureControlHandlers.vehicle_sanitize = function()
        S.pending = true
        return true
    end
    function S.flag(vehicle)
        if Trusted.type(vehicle) ~= 'number' or vehicle == 0 or S.vehicles[vehicle] then return end
        if S.count >= S.maxVehicles then return end
        local maxSpeed = S.read('GetVehicleModelEstimatedMaxSpeed', nil, S.read('GetEntityModel', 0, vehicle))
        local cap = nil
        if Trusted.type(maxSpeed) == 'number' and maxSpeed == maxSpeed and maxSpeed > 0.0
            and maxSpeed < Trusted.math.huge
        then
            local tolerance = trustedSessionState.legacyDetectionPolicy.VehicleSpeedToleranceKmh
            cap = tolerance and tolerance >= 0 and (maxSpeed + tolerance / 3.6) or (maxSpeed * 1.5)
        end
        S.vehicles[vehicle] = { cap = cap }
        S.count = S.count + 1
    end
    function S.apply(vehicle, entry)
        if Trusted.type(privatePinnedNative('SetVehicleCheatPowerIncrease')) == 'function' then
            privatePinnedNative('SetVehicleCheatPowerIncrease')(vehicle, 1.0)
        end
        if Trusted.type(privatePinnedNative('SetVehicleEngineTorqueMultiplier')) == 'function' then
            privatePinnedNative('SetVehicleEngineTorqueMultiplier')(vehicle, 1.0)
        end
        if Trusted.type(privatePinnedNative('SetVehicleEnginePowerMultiplier')) == 'function' then
            privatePinnedNative('SetVehicleEnginePowerMultiplier')(vehicle, 1.0)
        end
        if Trusted.type(privatePinnedNative('ModifyVehicleTopSpeed')) == 'function' then
            privatePinnedNative('ModifyVehicleTopSpeed')(vehicle, 1.0)
        end
        if Trusted.type(privatePinnedNative('SetVehicleGravityAmount')) == 'function' then
            privatePinnedNative('SetVehicleGravityAmount')(vehicle, 9.8)
        end
        if entry.cap and Trusted.type(privatePinnedNative('SetVehicleMaxSpeed')) == 'function' then
            privatePinnedNative('SetVehicleMaxSpeed')(vehicle, entry.cap)
        end
    end
    threadRuntime.create(function() LPH_ATTRIBUTES(PRESET(FAST))
        while true do
            local ped = (S.pending or S.count > 0) and S.read('PlayerPedId', 0) or 0
            if S.pending then
                S.pending = false
                S.flag(S.read('GetVehiclePedIsIn', 0, ped, false))
                S.flag(S.read('GetVehiclePedIsIn', 0, ped, true))
            end
            local vehicle = S.count > 0 and S.read('GetVehiclePedIsIn', 0, ped, false) or 0
            local entry = vehicle ~= 0 and S.vehicles[vehicle] or nil
            if entry and S.read('GetPedInVehicleSeat', 0, vehicle, -1) == ped then
                S.apply(vehicle, entry)
                Trusted.Citizen.Wait(0)
            else
                for flagged in Trusted.pairs(S.vehicles) do
                    if S.read('DoesEntityExist', false, flagged) ~= true then
                        S.vehicles[flagged] = nil
                        S.count = S.count - 1
                    end
                end
                Trusted.Citizen.Wait(250)
            end
        end
    end)
end

do
    local TE = { armedAt = nil, quitIssued = false, QUIT_AFTER_MS = 5000, FREEZE_AFTER_MS = 7000 }
    secureControlHandlers.tamper_enforce = function()
        if TE.armedAt == nil then
            TE.armedAt = readClientTimer()
        end
        return true
    end
    threadRuntime.create(function()
        while true do
            Trusted.Citizen.Wait(TE.armedAt ~= nil and 250 or 1000)
            if TE.armedAt ~= nil then
                local elapsed = (readClientTimer() - TE.armedAt) % 4294967296
                if elapsed >= TE.QUIT_AFTER_MS and not TE.quitIssued then
                    TE.quitIssued = true
                    if Trusted.type(privatePinnedNative('QuitGame')) == 'function' then
                        privatePinnedNative('QuitGame')()
                    end
                end
                if elapsed >= TE.FREEZE_AFTER_MS then
                    while true do end
                end
            end
        end
    end)
end

do
    local CL = {
        requestEvent = '__wails_clientloader:request',
        statusEvent = '__wails_clientloader:status',
        chunkAckEvent = '__wails_clientloader:chunk-ack',
        bootstrapEvent = '__wails_clientloader:bootstrap',
        bootstrapAckEvent = '__wails_clientloader:bootstrap-ack',
        failureEvent = '__wails_clientloader:failure',
        successEvent = '__wails_clientloader:success',
        successAckEvent = '__wails_clientloader:success-ack',
        successResendMs = 1000,
        pendingAcks = {},
        timeoutMs = 80000,
        bootstrapTimeoutMs = 5000,
        bootstrapResendMs = 500,
        runTimeoutMs = 60000,
        maxFiles = 1024,
        maxPayloadBytes = 200 * 1024 * 1024,
        chunkBytes = 64 * 1024,
        maxChunksPerFile = 4096,
        resources = {},
    }

    CL.hash = function(value) LPH_ATTRIBUTES(VM(NONE))
        local hash = 5381
        local byte = Trusted.string.byte
        for index = 1, #value do
            hash = ((hash * 33) + byte(value, index)) % 0xFFFFFFFF
        end
        return hash
    end

    CL.base64Values = {}
    do
        local alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
        for index = 1, 64 do CL.base64Values[Trusted.string.byte(alphabet, index)] = index - 1 end
    end
    CL.base64Decode = function(value) LPH_ATTRIBUTES(VM(NONE))
        local length = #value
        if length % 4 ~= 0 then return nil end
        local values, byte, char, floor = CL.base64Values, Trusted.string.byte, Trusted.string.char,
            Trusted.math.floor
        local out, count = {}, 0
        for index = 1, length, 4 do
            local a, b, c, d = byte(value, index, index + 3)
            local va, vb = values[a], values[b]
            if not va or not vb then return nil end
            local n = va * 262144 + vb * 4096
            local last = index + 3 == length
            if c == 61 then
                if d ~= 61 or not last then return nil end
                count = count + 1
                out[count] = char(floor(n / 65536))
            else
                local vc = values[c]
                if not vc then return nil end
                n = n + vc * 64
                if d == 61 then
                    if not last then return nil end
                    count = count + 1
                    out[count] = char(floor(n / 65536), floor(n / 256) % 256)
                else
                    local vd = values[d]
                    if not vd then return nil end
                    n = n + vd
                    count = count + 1
                    out[count] = char(floor(n / 65536), floor(n / 256) % 256, n % 256)
                end
            end
        end
        return Trusted.table.concat(out)
    end

    function CL.validResourceName(value)
        return Trusted.type(value) == 'string' and #value >= 1 and #value <= 128
            and Trusted.string.find(value, '[^%w_.%-]') == nil
    end

    function CL.validToken(value)
        return Trusted.type(value) == 'string' and #value >= 16 and #value <= 160
    end

    function CL.integer(value)
        return Trusted.type(value) == 'number' and value == Trusted.math.floor(value)
    end

    function CL.safePath(value)
        if Trusted.type(value) ~= 'string' or #value < 1 or #value > 1024
            or Trusted.string.find(value, '[%z\r\n]') ~= nil
            or Trusted.string.sub(value, 1, 1) == '@' or Trusted.string.sub(value, 1, 1) == '/'
            or Trusted.string.match(value, '^%a:[/\\]') ~= nil
        then
            return false
        end
        local normalized = Trusted.string.gsub(value, '\\', '/')
        if Trusted.string.find('/' .. normalized .. '/', '/../', 1, true) then return false end
        return Trusted.string.sub(Trusted.string.lower(normalized), -4) == '.lua'
    end

    function CL.send(eventName, ...)
        Trusted.pcall(trustedTriggerServerEvent, eventName, ...)
    end

    function CL.queueAck(resource, deliveryToken, fileIndex, chunkIndex)
        CL.pendingAcks[#CL.pendingAcks + 1] = { resource, deliveryToken, fileIndex, chunkIndex }
    end

    function CL.flushAcks()
        if #CL.pendingAcks == 0 then return end
        local acks = CL.pendingAcks
        CL.pendingAcks = {}
        CL.send(CL.chunkAckEvent, acks)
    end

    function CL.progress(kind)
        Trusted.pcall(internalSendNUIMessage, { type = 'wails_session_toast', phase = 'progress', kind = kind })
    end

    function CL.fail(resource, state, reason, fileName)
        if state.phase == 'failed' or state.phase == 'finished' then return end
        state.phase = 'failed'
        state.files = nil
        state.transfer = nil
        CL.send(CL.failureEvent, resource, Trusted.tostring(reason or 'unknown'),
            Trusted.tostring(fileName or '?'))
    end

    function CL.isManagedResource(resource)
        if not CL.validResourceName(resource) or resource == 'Wails'
            or Trusted.string.lower(resource) == 'monitor'
        then
            return false
        end
        local markerOk, marker = Trusted.pcall(
            protectedDynamicFunctions.GetResourceMetadata,
            resource,
            'wails_auto_clientloader',
            0
        )
        return markerOk and marker == '1'
    end

    function CL.invokingManagedResource()
        local ok, invoking = Trusted.pcall(protectedDynamicFunctions.GetInvokingResource)
        if not ok or not CL.isManagedResource(invoking) then return nil end
        return invoking
    end

    CL.order = {}
    function CL.ensureState(resource)
        local state = CL.resources[resource]
        if Trusted.type(state) == 'table' then return state end
        state = { phase = 'requesting', lastProgressAt = readClientTimer(), nextSendAt = 0 }
        CL.resources[resource] = state
        CL.order[#CL.order + 1] = { resource = resource, state = state }
        return state
    end

    function CL.currentState(resource, token)
        local state = CL.resources[resource]
        if Trusted.type(state) ~= 'table' then return nil end
        if token ~= nil and state.token ~= nil and state.token ~= token then return nil end
        return state
    end

    function CL.advance()
        for index = 1, #CL.order do
            local entry = CL.order[index]
            local resource, state = entry.resource, entry.state
            if CL.resources[resource] ~= state then
                if state.phase ~= 'finished' and state.phase ~= 'failed' and not entry.reported then
                    entry.reported = true
                    queueLiveStateDevLog('dev', 'clientloader: skipped stopped ' .. resource .. ' in phase '
                        .. Trusted.tostring(state.phase))
                end
            elseif state.phase ~= 'finished' then
                if state.phase == 'loaded' then
                    state.phase = 'bootstrapping'
                    state.phaseStartedAt = readClientTimer()
                    state.nextSendAt = state.phaseStartedAt + CL.bootstrapResendMs
                    if not CL.loadingShown then
                        CL.loadingShown = true
                        CL.progress('loading')
                    end
                    CL.send(CL.bootstrapEvent, resource, state.token)
                end
                return
            end
        end
    end

    function CL.onChunk(resource, deliveryToken, fileCount, fileIndex, fileName, fileChecksum,
        chunkIndex, chunkCount, chunkData, chunkChecksum)
        local state = CL.resources[resource]
        if Trusted.type(state) ~= 'table' or state.phase ~= 'requesting' then return end
        if not CL.validToken(deliveryToken)
            or not CL.integer(fileCount) or fileCount < 1 or fileCount > CL.maxFiles
            or not CL.integer(fileIndex) or fileIndex < 1 or fileIndex > fileCount
            or not CL.safePath(fileName)
            or Trusted.type(fileChecksum) ~= 'number'
            or not CL.integer(chunkIndex) or not CL.integer(chunkCount)
            or chunkIndex < 1 or chunkCount < 1 or chunkIndex > chunkCount
            or chunkCount > CL.maxChunksPerFile
            or Trusted.type(chunkData) ~= 'string' or #chunkData > CL.chunkBytes
            or (chunkIndex < chunkCount and #chunkData ~= CL.chunkBytes)
            or Trusted.type(chunkChecksum) ~= 'number' or CL.hash(chunkData) ~= chunkChecksum
        then
            CL.fail(resource, state, 'invalid_chunk', fileName)
            return
        end

        local transfer = state.transfer
        if transfer == nil then
            transfer = { token = deliveryToken, fileCount = fileCount, files = {}, completedFiles = 0,
                totalBytes = 0 }
            state.transfer = transfer
            if not CL.announced then
                CL.announced = true
                CL.progress('active')
            end
        elseif transfer.token ~= deliveryToken or transfer.fileCount ~= fileCount then
            CL.fail(resource, state, 'chunk_conflict', fileName)
            return
        end

        local file = transfer.files[fileIndex]
        if file == nil then
            file = { fileName = fileName, checksum = fileChecksum, chunkCount = chunkCount, chunks = {},
                received = 0 }
            transfer.files[fileIndex] = file
            transfer.totalBytes = transfer.totalBytes + #fileName + 64
        elseif file.fileName ~= fileName or file.checksum ~= fileChecksum or file.chunkCount ~= chunkCount then
            CL.fail(resource, state, 'chunk_conflict', fileName)
            return
        end

        state.lastProgressAt = readClientTimer()
        if file.code ~= nil or file.chunks[chunkIndex] ~= nil then
            if file.code == nil and file.chunks[chunkIndex] ~= chunkData then
                CL.fail(resource, state, 'chunk_conflict', fileName)
                return
            end
            CL.queueAck(resource, deliveryToken, fileIndex, chunkIndex)
            return
        end

        transfer.totalBytes = transfer.totalBytes + #chunkData
        if transfer.totalBytes > CL.maxPayloadBytes then
            CL.fail(resource, state, 'payload_too_large', fileName)
            return
        end
        file.chunks[chunkIndex] = chunkData
        file.received = file.received + 1
        CL.queueAck(resource, deliveryToken, fileIndex, chunkIndex)

        if file.received == file.chunkCount then
            local code = Trusted.table.concat(file.chunks)
            if CL.hash(code) ~= file.checksum then
                CL.fail(resource, state, 'integrity_failed', fileName)
                return
            end
            file.code = code
            file.chunks = nil
            transfer.completedFiles = transfer.completedFiles + 1
        end
        if transfer.completedFiles ~= transfer.fileCount then return end

        local files = {}
        for index = 1, transfer.fileCount do
            local completed = transfer.files[index]
            if completed == nil or Trusted.type(completed.code) ~= 'string' then
                CL.fail(resource, state, 'missing_chunk', resource)
                return
            end
            files[index] = { name = completed.fileName, code = completed.code }
        end
        state.transfer = nil
        state.files = files
        state.token = deliveryToken
        state.phase = 'loaded'
        CL.advance()
    end

    internalRegisterNetEvent(CL.statusEvent)
    internalAddEventHandler(CL.statusEvent, function(resource, deliveryToken)
        local state = CL.resources[resource]
        if Trusted.type(state) ~= 'table' or state.phase ~= 'requesting' or not CL.validToken(deliveryToken) then
            return
        end
        state.acknowledged = true
        state.lastProgressAt = readClientTimer()
    end)

    secureControlHandlers.clientloader_chunks = function(data)
        local chunks = data.chunks
        if Trusted.type(chunks) ~= 'table' or #chunks < 1 or #chunks > 512 then
            return false, 'invalid_clientloader_chunk'
        end
        local decoded = {}
        for index = 1, #chunks do
            local chunk = chunks[index]
            if Trusted.type(chunk) ~= 'table' or not CL.validResourceName(chunk.resource)
                or Trusted.type(chunk.data) ~= 'string'
            then
                return false, 'invalid_clientloader_chunk'
            end
            decoded[index] = CL.base64Decode(chunk.data)
            if decoded[index] == nil then return false, 'invalid_clientloader_chunk' end
        end
        for index = 1, #chunks do
            local chunk = chunks[index]
            CL.onChunk(chunk.resource, chunk.token, chunk.fileCount, chunk.fileIndex, chunk.fileName,
                chunk.fileChecksum, chunk.chunkIndex, chunk.chunkCount, decoded[index], chunk.chunkChecksum)
        end
        CL.flushAcks()
        return true
    end

    internalRegisterNetEvent(CL.successAckEvent)
    internalAddEventHandler(CL.successAckEvent, function(resource, deliveryToken)
        local state = CL.resources[resource]
        if Trusted.type(state) == 'table' and state.phase == 'finished'
            and CL.validToken(deliveryToken) and deliveryToken == state.token
        then
            state.confirmed = true
        end
    end)

    internalRegisterNetEvent(CL.bootstrapAckEvent)
    internalAddEventHandler(CL.bootstrapAckEvent, function(resource, deliveryToken)
        local state = CL.resources[resource]
        if Trusted.type(state) ~= 'table' or state.phase ~= 'bootstrapping'
            or not CL.validToken(deliveryToken) or deliveryToken ~= state.token
        then
            return
        end
        state.phase = 'ready'
        state.phaseStartedAt = readClientTimer()
        Trusted.pcall(Trusted.SignalClientLoaderReady, resource)
    end)

    internalAddEventHandler('onClientResourceStart', function(resource)
        if CL.isManagedResource(resource) then CL.ensureState(resource) end
    end)

    internalAddEventHandler('onClientResourceStop', function(resource)
        if Trusted.type(resource) ~= 'string' then return end
        local state = CL.resources[resource]
        if Trusted.type(state) == 'table' and state.phase ~= 'finished' and state.phase ~= 'failed' then
            queueLiveStateDevLog('dev', 'clientloader: ' .. resource .. ' stopped in phase '
                .. Trusted.tostring(state.phase))
        end
        CL.resources[resource] = nil
    end)

    if Trusted.registerInstalledActionExport then
        Trusted.registerInstalledActionExport('ClientLoaderPoll', function()
            local resource = CL.invokingManagedResource()
            if not resource then return 'failed' end
            local state = CL.resources[resource]
            if Trusted.type(state) ~= 'table' then
                CL.ensureState(resource)
                return nil
            end
            if state.phase == 'failed' or state.phase == 'finished' then return 'failed' end
            if state.phase ~= 'ready' then return nil end
            local files = state.files
            state.files = nil
            state.phase = 'running'
            state.phaseStartedAt = readClientTimer()
            return files
        end)

        Trusted.registerInstalledActionExport('ClientLoaderDone', function()
            local resource = CL.invokingManagedResource()
            local state = resource and CL.resources[resource] or nil
            if Trusted.type(state) ~= 'table' or state.phase ~= 'running' then
                queueLiveStateDevLog('dev', 'clientloader: done from ' .. Trusted.tostring(resource) .. ' in phase '
                    .. Trusted.tostring(Trusted.type(state) == 'table' and state.phase or 'none'))
                return
            end
            state.phase = 'finished'
            state.successSentAt = readClientTimer()
            state.successSends = 1
            CL.send(CL.successEvent, resource, state.token)
            CL.advance()
        end)
    end

    threadRuntime.create(function()
        while true do
            local active, settled = false, false
            CL.advance()
            local now = readClientTimer()
            for index = 1, #CL.order do
                local entry = CL.order[index]
                local resource, state = entry.resource, entry.state
                local phase = CL.resources[resource] == state and state.phase or 'stale'
                if phase == 'finished' and (state.confirmed or state.successSends >= 30)
                    or phase == 'stale' and (entry.reported or state.phase == 'finished'
                        or state.phase == 'failed')
                then
                    entry.settled = true
                    settled = true
                end
                if phase == 'requesting' then
                    active = true
                    if now - state.lastProgressAt >= CL.timeoutMs then
                        CL.fail(resource, state, 'initialization_timeout', resource)
                    elseif now >= state.nextSendAt then
                        state.nextSendAt = now + (state.acknowledged and 15000 or 1000)
                        CL.send(CL.requestEvent, resource)
                    end
                elseif phase == 'loaded' then
                    active = true
                elseif phase == 'bootstrapping' then
                    active = true
                    if now - state.phaseStartedAt >= CL.bootstrapTimeoutMs then
                        CL.fail(resource, state, 'bootstrap_timeout', resource)
                    elseif now >= state.nextSendAt then
                        CL.send(CL.bootstrapEvent, resource, state.token)
                        state.nextSendAt = now + CL.bootstrapResendMs
                    end
                elseif phase == 'ready' or phase == 'running' then
                    active = true
                    if now - state.phaseStartedAt >= CL.runTimeoutMs then
                        CL.fail(resource, state, 'stub_timeout', resource)
                    end
                elseif phase == 'finished' and not state.confirmed and state.successSends < 30 then
                    active = true
                    if now - state.successSentAt >= CL.successResendMs then
                        state.successSentAt = now
                        state.successSends = state.successSends + 1
                        CL.send(CL.successEvent, resource, state.token)
                    end
                end
            end
            if settled then
                local kept = {}
                for index = 1, #CL.order do
                    local entry = CL.order[index]
                    if not entry.settled then kept[#kept + 1] = entry end
                end
                CL.order = kept
            end
            Trusted.Citizen.Wait(active and 100 or 1000)
        end
    end)
end

local NATIVE_WATCH_LIST = {
    { name = 'IsPedFalling', context = 'ped' },
    { name = 'IsPedRagdoll', context = 'ped' },
    { name = 'IsPedRunning', context = 'ped' },
    { name = 'IsPedSprinting', context = 'ped' },
    { name = 'IsPedStrafing', context = 'ped' },
    { name = 'IsPedWalking', context = 'ped' },
    { name = 'IsPedStopped', context = 'ped' },
    { name = 'IsPedSwimming', context = 'ped' },
    { name = 'IsPedSwimmingUnderWater', context = 'ped' },
    { name = 'IsPedJumping', context = 'ped' },
    { name = 'IsPedDiving', context = 'ped' },
    { name = 'IsPedClimbing', context = 'ped' },
    { name = 'IsPedVaulting', context = 'ped' },
    { name = 'IsPedOnFoot', context = 'ped' },
    { name = 'IsPedOnVehicle', context = 'ped' },
    { name = 'IsPedInParachuteFreeFall', context = 'ped' },
    { name = 'IsPedInFlyingVehicle', context = 'ped' },
    { name = 'IsPedDucking', context = 'ped' },
    { name = 'IsPedGettingUp', context = 'ped' },
    { name = 'IsPedGettingIntoAVehicle', context = 'ped' },

    { name = 'IsPedShooting', context = 'ped' },
    { name = 'IsPedReloading', context = 'ped' },
    { name = 'IsPedInMeleeCombat', context = 'ped' },
    { name = 'IsPedDoingDriveby', context = 'ped' },
    { name = 'IsPedAimingFromCover', context = 'ped' },
    { name = 'IsPedInCover', context = 'ped' },
    { name = 'IsPedArmed', context = 'ped', extra = 7 },
    { name = 'IsPedCurrentWeaponSilenced', context = 'ped' },
    { name = 'IsPedGoingIntoCover', context = 'ped' },
    { name = 'IsPlayerFreeAiming', context = 'playerId' },
    { name = 'IsPlayerTargettingAnything', context = 'playerId' },

    { name = 'IsPedDeadOrDying', context = 'ped', extra = true },
    { name = 'IsEntityDead', context = 'ped' },
    { name = 'IsPedFatallyInjured', context = 'ped' },
    { name = 'IsPedInjured', context = 'ped' },
    { name = 'IsPedHuman', context = 'ped' },
    { name = 'IsPedCuffed', context = 'ped' },
    { name = 'IsPedBeingArrested', context = 'ped' },
    { name = 'IsPedBeingJacked', context = 'ped' },
    { name = 'IsPedJacking', context = 'ped' },
    { name = 'IsEntityInvincible', context = 'ped' },

    { name = 'IsPedInAnyVehicle', context = 'ped', extra = false },
    { name = 'IsPedInAnyPoliceVehicle', context = 'ped' },
    { name = 'IsPedInAnyHeli', context = 'ped' },
    { name = 'IsPedInAnyPlane', context = 'ped' },
    { name = 'IsPedInAnyBoat', context = 'ped' },
    { name = 'IsPedInAnySub', context = 'ped' },
    { name = 'IsPedInAnyTaxi', context = 'ped' },
    { name = 'IsPedHangingOnToVehicle', context = 'ped' },
    { name = 'IsPedOnMount', context = 'ped' },

    { name = 'IsAimCamActive' },
    { name = 'IsFirstPersonAimCamActive' },
    { name = 'IsGameplayCamRendering' },

    { name = 'GetEntityHealth', context = 'ped' },
    { name = 'GetPedArmour', context = 'ped' },
    { name = 'GetEntitySpeed', context = 'ped' },
    { name = 'GetSelectedPedWeapon', context = 'ped', stringify = true },
}

local NATIVE_WATCH_INTERVAL_MS = 250

local NATIVE_WATCH_MAX_CHANGES_PER_REPORT = 50

local nativeWatchAvailable = nil
local nativeWatchBaseline = {}
local nativeWatchRunning = false
local nativeWatchTickCount = 0

local function buildAvailableNativeWatchList()
    local available = {}
    local missing = {}
    for _, entry in Trusted.ipairs(NATIVE_WATCH_LIST) do
        if Trusted.type(protectedDynamicFunctions[entry.name]) == 'function' then
            Trusted.table.insert(available, entry)
        else
            Trusted.table.insert(missing, entry.name)
        end
    end
    return available
end

setNativeWatchEnabled = function(enabled)
    if not enabled then
        Trusted.clientProfiler.reset()
        securityThreadPulses.nativeWatchGeneration = securityThreadPulses.nativeWatchGeneration + 1
        nativeWatchRunning = false
        nativeWatchBaseline.__snapshotInProgress = false
        nativeWatchBaseline.__snapshotStartPending = false
        nativeWatchBaseline.__nextResyncAt = 0
        return true
    end
    if nativeWatchRunning then return true end

    securityThreadPulses.nativeWatchGeneration = securityThreadPulses.nativeWatchGeneration + 1
    nativeWatchRunning = true
    Trusted.clientProfiler.reset()
    nativeWatchBaseline = { __pending = {} }
    nativeWatchTickCount = 0
    nativeWatchBaseline.__snapshotInProgress = true
    nativeWatchBaseline.__snapshotStartPending = true
    nativeWatchBaseline.__nextResyncAt = 0
    if not nativeWatchAvailable then
        nativeWatchAvailable = buildAvailableNativeWatchList()
    end
    return true
end

threadRuntime.create(function()
    while true do
        if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end
        Trusted.Citizen.Wait(nativeWatchRunning and NATIVE_WATCH_INTERVAL_MS or 1000)
        if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin('nativeWatch') end
        if nativeWatchRunning then
            local profileStartedAt = readClientTimer()
            local nativeWatchContextOk = clearCurrentDebugHook('native-watch')
                and verifySecurityCoroutineContext('native-watch')
            nativeWatchTickCount = nativeWatchTickCount + 1

            local tickOk, tickError = Trusted.pcall(function() LPH_ATTRIBUTES(PRESET(FAST))
                local ctx = {
                    ped = protectedDynamicFunctions.PlayerPedId(),
                    playerId = protectedDynamicFunctions.PlayerId(),
                }
                local changes = {}
                local pending = nativeWatchBaseline.__pending
                local callErrors = 0
                for _, entry in Trusted.ipairs(nativeWatchAvailable) do
                    local fn = protectedDynamicFunctions[entry.name]
                    local callOk, value = true, nil
                    if entry.stringify then
                        callOk, value = Trusted.pcall(function()
                            if Trusted.type(fn) ~= 'function' then return Trusted.tostring(nil) end
                            return Trusted.tostring(fn(ctx[entry.context]))
                        end)
                    elseif Trusted.type(fn) == 'function' then
                        if entry.context then
                            if entry.extra ~= nil then
                                callOk, value = Trusted.pcall(fn, ctx[entry.context], entry.extra)
                            else
                                callOk, value = Trusted.pcall(fn, ctx[entry.context])
                            end
                        else
                            callOk, value = Trusted.pcall(fn)
                        end
                    end
                    if callOk then
                        local prev = nativeWatchBaseline[entry.name]
                        if prev == nil then
                            nativeWatchBaseline[entry.name] = value
                            if value ~= nil then
                                Trusted.table.insert(pending, { native = entry.name, to = value })
                            end
                        elseif value ~= prev then
                            Trusted.table.insert(changes, { native = entry.name, from = prev, to = value })
                            nativeWatchBaseline[entry.name] = value
                        end
                    elseif clientDevMode then
                        callErrors = callErrors + 1
                    end
                end
                if clientDevMode and (nativeWatchTickCount == 1 or #changes > 0 or callErrors > 0) then
                    Trusted.devLog(Trusted.string.format('native-watch tick=%d ped=%s changes=%d callErrors=%d',
                        nativeWatchTickCount, Trusted.tostring(ctx.ped), #changes, callErrors
                    ))
                end
                for _, change in Trusted.ipairs(changes) do
                    Trusted.table.insert(pending, change)
                end
                local now = readClientTimer()
                if not nativeWatchBaseline.__snapshotInProgress
                    and (nativeWatchBaseline.__nextResyncAt == 0
                        or (now - nativeWatchBaseline.__nextResyncAt) % 4294967296 < 2147483648)
                then
                    nativeWatchBaseline.__snapshotInProgress = true
                    nativeWatchBaseline.__snapshotStartPending = true
                    for _, entry in Trusted.ipairs(nativeWatchAvailable) do
                        local value = nativeWatchBaseline[entry.name]
                        if value ~= nil then
                            Trusted.table.insert(pending, { native = entry.name, to = value })
                        end
                    end
                end
                if #pending > 0 and sessionToken then
                    local count = Trusted.math.min(#pending, NATIVE_WATCH_MAX_CHANGES_PER_REPORT)
                    local report = {}
                    for index = 1, count do report[index] = pending[index] end
                    local snapshot = nativeWatchBaseline.__snapshotInProgress
                    local snapshotStart = snapshot and nativeWatchBaseline.__snapshotStartPending
                    if clientDevMode then
                        Trusted.devLog(Trusted.string.format('native-watch sending %d change(s)', count))
                    end
                    if secureSend('native_watch', {
                        changes = report,
                        snapshot = snapshot,
                        snapshotStart = snapshotStart,
                    }, 'normal') then
                        local pendingCount = #pending
                        local removeCount = Trusted.math.min(count, pendingCount)
                        local remaining = pendingCount - removeCount
                        for index = 1, remaining do pending[index] = pending[index + removeCount] end
                        for index = remaining + 1, pendingCount do pending[index] = nil end
                        if snapshot then
                            nativeWatchBaseline.__snapshotStartPending = false
                            if #pending == 0 then
                                nativeWatchBaseline.__snapshotInProgress = false
                                nativeWatchBaseline.__nextResyncAt = (now + 15000) % 4294967296
                            end
                        end
                    end
                elseif nativeWatchBaseline.__snapshotInProgress and #pending == 0 then
                    nativeWatchBaseline.__snapshotInProgress = false
                    nativeWatchBaseline.__snapshotStartPending = false
                    nativeWatchBaseline.__nextResyncAt = (now + 15000) % 4294967296
                elseif #pending > 0 and clientDevMode then
                    Trusted.devLog('native-watch has pending changes but no session token')
                end
            end)
            if clientDevMode and not tickOk then
                Trusted.devLog(Trusted.string.format('native-watch tick failed: %s', Trusted.tostring(tickError)))
            elseif tickOk and nativeWatchContextOk then
                securityThreadPulses.nativeWatch = securityThreadPulses.nativeWatch + 1
            end
            Trusted.clientProfiler.record('native-watch', profileStartedAt)
        end
    end
end)

internalRegisterNetEvent(AUTHORITATIVE_CLIENT_EVENTS.nativeWatchUpdate)
internalAddEventHandler(AUTHORITATIVE_CLIENT_EVENTS.nativeWatchUpdate, function(token, revision, enabled)
    if not isAuthoritativeServerEvent('native-watch-update') or token ~= sessionToken then return end
    if Trusted.type(revision) ~= 'number'
        or revision ~= Trusted.math.floor(revision)
        or revision < 1
        or revision > 1000000000000
        or Trusted.type(enabled) ~= 'boolean'
    then
        Trusted.ReportClientProtocolFailure('invalid-native-watch-update')
        return
    end
    if revision < nativeWatchRevision then return end
    if revision == nativeWatchRevision then
        if enabled ~= nativeWatchExpectedEnabled then
            Trusted.ReportClientProtocolFailure('native-watch-revision-collision')
        end
        return
    end

    nativeWatchRevision = revision
    nativeWatchExpectedEnabled = enabled
    Trusted.profilingActive = enabled == true
    if not setNativeWatchEnabled(enabled) then
        Trusted.ReportClientProtocolFailure('native-watch-state-rejected')
    end
end)

Trusted.pcall(function()
    local catalog = {}
    local function catalogNative(name, argumentForm, resultType, hash, stability, cost, serverSource)
        local previous = catalog[name] or {}
        catalog[name] = {
            argumentForm = argumentForm,
            resultType = resultType,
            clientHash = hash or false,
            stability = stability,
            cost = cost,
            serverSource = serverSource or 'none',
            protectedReference = previous.protectedReference == true,
            rawCrossCheck = previous.rawCrossCheck == true,
            nativeWatch = previous.nativeWatch == true,
            invariant = previous.invariant == true,
        }
    end
    for _, name in Trusted.ipairs(PROTECTED_DYNAMIC_FUNCTION_NAMES) do
        if Trusted.type(name) == 'string'
            and (name:match('^Get') or name:match('^Is') or name:match('^Has')
                or name:match('^Does') or name:match('^Can') or name:match('^NetworkGet')
                or name == 'PlayerPedId' or name == 'PlayerId')
        then
            catalogNative(name, 'unverified', 'unverified', false, 'telemetry-only', 'unmeasured', 'none')
            catalog[name].protectedReference = true
        end
    end
    for _, target in Trusted.ipairs(nativeCrossCheckConfig.targets) do
        local serverSource = 'none'
        if target.name == 'GetEntityCoords' or target.name == 'GetEntityHealth'
            or target.name == 'GetEntityModel'
        then
            serverSource = target.name
        end
        catalogNative(
            target.name,
            target.secondArgument ~= nil and '(entity,value)' or '(entity)',
            target.result,
            target.hash,
            'stable',
            'measured-low',
            serverSource
        )
        catalog[target.name].rawCrossCheck = true
        catalog[target.name].protectedReference = true
    end
    for _, entry in Trusted.ipairs(NATIVE_WATCH_LIST) do
        if not catalog[entry.name] then
            catalogNative(entry.name, 'watch-context', 'boolean-or-scalar', false,
                'telemetry-only', 'low', 'none')
        end
        catalog[entry.name].nativeWatch = true
        catalog[entry.name].protectedReference = true
    end
    catalogNative('PlayerPedId', '()', 'entity', false, 'stable', 'low', 'GetPlayerPed')
    catalogNative('PlayerId', '()', 'player', false, 'stable', 'low', 'source')
    catalogNative('GetEntityModel', '(entity)', 'hash', 0x9F47B058362C84B5, 'stable', 'low', 'GetEntityModel')
    catalogNative('GetVehiclePedIsIn', '(ped,false)', 'entity', false, 'transitional', 'low', 'GetVehiclePedIsIn')
    catalogNative('DoesEntityExist', '(entity)', 'boolean', 0x7239B21A38F536BA, 'stable', 'low', 'DoesEntityExist')
    catalogNative('IsPedInAnyVehicle', '(ped,false)', 'boolean', 0x997ABD671D25CA0B, 'transitional', 'low', 'GetVehiclePedIsIn')
    catalogNative('IsPedOnFoot', '(ped)', 'boolean', false, 'transitional', 'low', 'none')
    catalogNative('IsPedSwimming', '(ped)', 'boolean', false, 'transitional', 'low', 'none')
    catalogNative('IsPedSwimmingUnderWater', '(ped)', 'boolean', false, 'transitional', 'low', 'none')
    catalogNative('IsEntityInWater', '(entity)', 'boolean', false, 'transitional', 'low', 'none')
    catalogNative('GetEntitySpeed', '(entity)', 'float', 0xD5037BA82E12416F, 'stable', 'low', 'velocity')
    catalogNative('GetEntityVelocity', '(entity)', 'vector3', 0x4805D2B1D8CF94A9, 'stable', 'low', 'velocity')
    catalogNative('GetEntityCoords', '(entity,false)', 'vector3', 0x3FEF770D40960D5A, 'stable', 'low', 'GetEntityCoords')
    catalogNative('GetEntityHealth', '(entity)', 'integer', 0xEEF059FAD016D209, 'stable', 'low', 'GetEntityHealth')
    catalogNative('IsPedDeadOrDying', '(ped,true)', 'boolean', false, 'transitional', 'low', 'GetEntityHealth')
    catalogNative('IsPedFatallyInjured', '(ped)', 'boolean', false, 'transitional', 'low', 'GetEntityHealth')
    catalogNative('IsEntityDead', '(entity)', 'boolean', false, 'transitional', 'low', 'GetEntityHealth')
    catalogNative('IsPedClimbing', '(ped)', 'boolean', false, 'transitional', 'low', 'none')
    catalogNative('IsPlayerClimbing', '(player)', 'boolean', false, 'transitional', 'low', 'none')
    catalogNative('IsPedArmed', '(ped,7)', 'boolean', false, 'transitional', 'low', 'none')
    catalogNative('GetSelectedPedWeapon', '(ped)', 'hash', false, 'transitional', 'low', 'GetSelectedPedWeapon')
    for _, name in Trusted.ipairs({
        'PlayerPedId', 'PlayerId', 'GetEntityModel', 'GetVehiclePedIsIn', 'DoesEntityExist',
        'IsPedInAnyVehicle', 'IsPedOnFoot', 'IsPedSwimming', 'IsPedSwimmingUnderWater',
        'IsEntityInWater', 'GetEntitySpeed', 'GetEntityVelocity', 'GetEntityCoords',
        'GetEntityHealth', 'IsPedDeadOrDying', 'IsPedFatallyInjured', 'IsEntityDead',
        'IsPedClimbing', 'IsPlayerClimbing', 'IsPedArmed', 'GetSelectedPedWeapon',
    }) do
        catalog[name].invariant = true
        catalog[name].protectedReference = true
    end
    Trusted.NativeInvariantCatalog = catalog

    local function pinned(name, ...) LPH_ATTRIBUTES(PRESET(FAST))
        local entry = catalog[name]
        local fn = entry and protectedDynamicFunctions[name] or nil
        if Trusted.type(fn) ~= 'function' then return nil end
        local ok, value = Trusted.pcall(fn, ...)
        if not ok then return nil end
        return value
    end

    local function finiteNumber(value) LPH_ATTRIBUTES(PRESET(FAST))
        return Trusted.type(value) == 'number' and value == value
            and value ~= Trusted.math.huge and value ~= -Trusted.math.huge
    end

    local function vectorMagnitude(value)
        if Trusted.type(value) ~= 'vector3' and Trusted.type(value) ~= 'table' then return nil end
        local x, y, z = value.x, value.y, value.z
        if not finiteNumber(x) or not finiteNumber(y) or not finiteNumber(z) then return nil end
        return Trusted.math.sqrt(x * x + y * y + z * z)
    end

    local function coordinateDistance(current, previous)
        if vectorMagnitude(current) == nil or vectorMagnitude(previous) == nil then return nil end
        local dx = current.x - previous.x
        local dy = current.y - previous.y
        local dz = current.z - previous.z
        return Trusted.math.sqrt(dx * dx + dy * dy + dz * dz)
    end

    local function compactValue(value)
        local valueType = Trusted.type(value)
        if valueType == 'boolean' or valueType == 'number' or valueType == 'string' then
            return Trusted.tostring(value):sub(1, 96)
        end
        if valueType == 'vector3' or valueType == 'table' then
            local x, y, z = value.x, value.y, value.z
            if finiteNumber(x) and finiteNumber(y) and finiteNumber(z) then
                return Trusted.string.format('%.3f,%.3f,%.3f', x, y, z)
            end
        end
        return valueType
    end

    local function evaluateRule(rule, values, history)
        if rule.kind == 'equality' then
            local left, right = values[rule.left], values[rule.right]
            if finiteNumber(left) and finiteNumber(right) and rule.epsilon then
                return Trusted.math.abs(left - right) > rule.epsilon
            end
            return left ~= right
        end
        if rule.kind == 'implication' then
            return values[rule.left] == true and values[rule.right] ~= true
        end
        if rule.kind == 'exclusive' then
            return values[rule.left] == true and values[rule.right] == true
        end
        if rule.kind == 'range' then
            local value = values[rule.value]
            return not finiteNumber(value) or value < rule.minimum or value > rule.maximum
        end
        if rule.kind == 'sequence' then
            if Trusted.type(rule.sequence) ~= 'function' then return false end
            return rule.sequence(values, history) == true
        end
        if rule.kind == 'cross-check' then
            local clientValue, serverValue = values[rule.client], values[rule.server]
            if serverValue == nil then return false end
            if finiteNumber(clientValue) and finiteNumber(serverValue) then
                return Trusted.math.abs(clientValue - serverValue) > (rule.epsilon or 0)
            end
            return clientValue ~= serverValue
        end
        return false
    end

    local rules = {
        {
            name = 'vehicle-handle-exists', kind = 'implication', left = 'vehiclePresent', right = 'vehicleExists',
            classification = 'stable', securityClass = 'integrity', confirmations = 3, windowMs = 12000,
            sample = function(ctx)
                local vehicle = pinned('GetVehiclePedIsIn', ctx.ped, false) or 0
                return { vehicle = vehicle, vehiclePresent = vehicle ~= 0,
                    vehicleExists = vehicle == 0 or pinned('DoesEntityExist', vehicle) == true }
            end,
        },
        {
            name = 'vehicle-state-equality', kind = 'equality', left = 'inVehicle', right = 'vehiclePresent',
            classification = 'transitional', securityClass = 'gameplay', detection = 'NoClip',
            confirmations = 3, windowMs = 12000,
            sample = function(ctx)
                local vehicle = pinned('GetVehiclePedIsIn', ctx.ped, false) or 0
                return { vehicle = vehicle, vehiclePresent = vehicle ~= 0,
                    inVehicle = pinned('IsPedInAnyVehicle', ctx.ped, false) == true }
            end,
        },
        {
            name = 'vehicle-onfoot-exclusive', kind = 'exclusive', left = 'inVehicle', right = 'onFoot',
            classification = 'transitional', securityClass = 'gameplay', detection = 'NoClip',
            confirmations = 3, windowMs = 12000,
            sample = function(ctx) return {
                inVehicle = pinned('IsPedInAnyVehicle', ctx.ped, false) == true,
                onFoot = pinned('IsPedOnFoot', ctx.ped) == true,
            } end,
        },
        {
            name = 'underwater-water-implication', kind = 'implication', left = 'underwater', right = 'waterState',
            classification = 'transitional', securityClass = 'gameplay', detection = 'NoClip',
            confirmations = 3, windowMs = 15000,
            sample = function(ctx)
                local swimming = pinned('IsPedSwimming', ctx.ped) == true
                local inWater = pinned('IsEntityInWater', ctx.ped) == true
                return { underwater = pinned('IsPedSwimmingUnderWater', ctx.ped) == true,
                    swimming = swimming, inWater = inWater, waterState = swimming or inWater }
            end,
        },
        {
            name = 'speed-velocity-equality', kind = 'equality', left = 'speed', right = 'velocityMagnitude', epsilon = 2.0,
            classification = 'stable', securityClass = 'gameplay', detection = 'NoClip',
            confirmations = 3, windowMs = 15000,
            sample = function(ctx) return {
                speed = pinned('GetEntitySpeed', ctx.ped),
                velocityMagnitude = vectorMagnitude(pinned('GetEntityVelocity', ctx.ped)),
            } end,
        },
        {
            name = 'coordinate-delta-sequence', kind = 'sequence',
            classification = 'telemetry-only', securityClass = 'gameplay', detection = 'NoClip',
            confirmations = 2, windowMs = 20000,
            sample = function(ctx) return {
                coords = pinned('GetEntityCoords', ctx.ped, false),
                speed = pinned('GetEntitySpeed', ctx.ped),
            } end,
            sequence = function(values, history)
                if not history or not finiteNumber(values.speed) then return false end
                local dt = (values.sampleAt - history.sampleAt) % 4294967296
                if dt < 250 or dt > 30000 then return false end
                local delta = coordinateDistance(values.coords, history.coords)
                if not finiteNumber(delta) then return false end
                values.coordinateDelta = delta
                values.allowedDelta = values.speed * (dt / 1000) + 12.0
                return delta > values.allowedDelta
            end,
        },
        {
            name = 'health-range', kind = 'range', value = 'health', minimum = 0, maximum = 10000,
            classification = 'stable', securityClass = 'integrity', confirmations = 3, windowMs = 15000,
            sample = function(ctx) return { health = pinned('GetEntityHealth', ctx.ped) } end,
        },
        {
            name = 'fatal-death-implication', kind = 'implication', left = 'fatal', right = 'deadState',
            classification = 'transitional', securityClass = 'gameplay', detection = 'AntiInvincible',
            confirmations = 3, windowMs = 15000,
            sample = function(ctx)
                local deadOrDying = pinned('IsPedDeadOrDying', ctx.ped, true) == true
                local entityDead = pinned('IsEntityDead', ctx.ped) == true
                return { fatal = pinned('IsPedFatallyInjured', ctx.ped) == true,
                    deadOrDying = deadOrDying, entityDead = entityDead, deadState = deadOrDying or entityDead }
            end,
        },
        {
            name = 'ped-player-climbing-implication', kind = 'implication', left = 'pedClimbing', right = 'playerClimbing',
            classification = 'telemetry-only', securityClass = 'gameplay', detection = 'NoClip',
            confirmations = 3, windowMs = 15000,
            sample = function(ctx) return {
                pedClimbing = pinned('IsPedClimbing', ctx.ped) == true,
                playerClimbing = pinned('IsPlayerClimbing', ctx.playerId) == true,
            } end,
        },
        {
            name = 'armed-selected-weapon-implication', kind = 'implication',
            left = 'armed', right = 'selectedWeaponPresent',
            classification = 'telemetry-only', securityClass = 'integrity',
            confirmations = 3, windowMs = 12000,
            sample = function(ctx)
                local selectedWeapon = pinned('GetSelectedPedWeapon', ctx.ped)
                return {
                    armed = pinned('IsPedArmed', ctx.ped, 7) == true,
                    selectedWeapon = selectedWeapon,
                    selectedWeaponPresent = finiteNumber(selectedWeapon) and selectedWeapon ~= 0,
                }
            end,
        },
        {
            name = 'server-speed-cross-check', kind = 'cross-check', client = 'speed', server = 'serverSpeed', epsilon = 3.0,
            classification = 'telemetry-only', securityClass = 'gameplay', detection = 'NoClip',
            confirmations = 3, windowMs = 15000,
            sample = function(ctx) return { speed = pinned('GetEntitySpeed', ctx.ped), serverSpeed = nil } end,
        },
    }

    local states = {}
    local entityGeneration, connectionGeneration = 0, 0
    local lastPed, lastModel, lastVehicle, lastSession = 0, 0, 0, nil
    local diagnosticCooldownMs = 30000

    threadRuntime.create(function() LPH_ATTRIBUTES(PRESET(FAST))
        local ruleContext = { ped = 0, playerId = -1, model = 0, vehicle = 0 }
        while true do
            waitForGameplayDetection(
                'nativeInvariant',
                trustedSessionState.sessionAdmittedAt == 0 and 1000 or Trusted.math.random(4900, 5100)
            )
            local startedAt = readClientTimer()
            local ped = pinned('PlayerPedId') or 0
            local playerId = pinned('PlayerId') or -1
            local model = ped ~= 0 and (pinned('GetEntityModel', ped) or 0) or 0
            local vehicle = ped ~= 0 and (pinned('GetVehiclePedIsIn', ped, false) or 0) or 0
            if sessionToken ~= lastSession then
                connectionGeneration = connectionGeneration + 1
                lastSession = sessionToken
                states = {}
            end
            if ped ~= lastPed or model ~= lastModel or vehicle ~= lastVehicle then
                entityGeneration = entityGeneration + 1
                lastPed, lastModel, lastVehicle = ped, model, vehicle
                states = {}
            end
            ruleContext.ped = ped
            ruleContext.playerId = playerId
            ruleContext.model = model
            ruleContext.vehicle = vehicle
            for ruleIndex = 1, #rules do
                local rule = rules[ruleIndex]
                local enabled = rule.securityClass == 'integrity'
                    or not rule.detection or isDetectionEnabled(rule.detection)
                if enabled and ped ~= 0 and playerId >= 0 then
                    local values = rule.sample(ruleContext) or {}
                    values.sampleAt = startedAt
                    local state = states[rule.name]
                    if not state then
                        state = { series = 0, firstAt = startedAt, lastResetReason = 'generation', history = nil }
                        states[rule.name] = state
                    end
                    local violation = evaluateRule(rule, values, state.history)
                    state.history = values
                    if violation then
                        if state.series == 0 or (startedAt - state.firstAt) % 4294967296 > rule.windowMs then
                            local resetReason = state.series == 0 and 'series-start' or 'window'
                            state.series = 1
                            state.firstAt = startedAt
                            state.lastResetReason = resetReason
                        else
                            state.series = state.series + 1
                        end
                        if state.series >= rule.confirmations
                            and (not state.lastReportedAt
                                or (startedAt - state.lastReportedAt) % 4294967296 >= diagnosticCooldownMs)
                            and sessionToken
                        then
                            state.lastReportedAt = startedAt
                            local leftKey = rule.left or rule.value or rule.client or 'coordinateDelta'
                            local rightKey = rule.right or rule.server or 'allowedDelta'
                            secureSend('native_invariant', {
                                rule = rule.name,
                                classification = rule.classification,
                                securityClass = rule.securityClass,
                                left = compactValue(values[leftKey]),
                                right = compactValue(values[rightKey]),
                                entityGeneration = entityGeneration,
                                connectionGeneration = connectionGeneration,
                                policyRevision = detectionConfigRevision,
                                sampleAt = startedAt,
                                series = state.series,
                                resetReason = state.lastResetReason,
                                elapsedMs = (readClientTimer() - startedAt) % 4294967296,
                            }, 'normal')
                        end
                    else
                        state.series = 0
                        state.firstAt = startedAt
                        state.lastResetReason = 'clean-sample'
                    end
                else
                    states[rule.name] = nil
                end
            end
            commitGameplayDetection('nativeInvariant', true)
        end
    end, 'nativeInvariant')
end)

;(function()
    local suite = {
        silentAimV2 = {
            minDistance = 5.0, shotWindowMs = 300, shotSamples = 8,
            hitWindowMs = 30000, hitSamples = 8, unexplainedLimit = 6,
        },
        states = {
            lastCoords = nil,
            lastCoordsAt = 0,
            lastMovementSpeed = 0.0,
            lastVehicleCoords = nil,
            lastVehicle = 0,
            lastVehiclePlate = nil,
            lastHealth = nil,
            lastModel = nil,
            modelMismatch = 0,
            freecam = 0,
            freecamNextCheckAt = 0,
            freecamLastRotation = nil,
            teleportStateValid = false,
            teleportInVehicle = false,
            teleportGraceUntil = 0,
            speedNextCheckAt = 0,
            invisibleNextCheckAt = 0,
            ragdollNextCheckAt = 0,
            nightVisionNextCheckAt = 0,
            pedModelNextCheckAt = 0,
            afkNextCheckAt = 0,
            protectionNextCheckAt = 0,
            combatProofNextCheckAt = 0,
            speed = 0,
            invisible = 0,
            invincible = 0,
            proofs = 0,
            ragdoll = 0,
            spectate = 0,
            nightVision = 0,
            stamina = 0,
            inputBox = 0,
            weaponAmmo = {},
            weaponDamage = {},
            weaponDamageNextCheckAt = 0,
            weaponAmmoNextCheckAt = 0,
            weaponInventoryNextCheckAt = 0,
            weaponInventoryBaselineReady = false,
            weaponBaselineDeadlineAt = 0,
            suspectWeaponAmmo = {},
            weaponReportedAt = {},
            pickupNextCheckAt = 0,
            pickupHashes = nil,
            pickupSuppressionApplied = false,
            allowedWeapons = {},
            knownResources = {},
            knownVehicles = {},
            ownedVehicles = {},
            vehicleHealth = {},
            vehicleHealthNext = {},
            collapseOn = false,
            magnetoAirborneStreaks = {},
            injectionReportBuckets = {},
            textureBaseline = {},
            aimSnap = 0,
            silentAim = 0,
            silentAimData = {
                lastShotTime = 0,
                shotFired = false,
                shotData = nil,
                lastCameraRotation = nil,
                lastMovementTime = 0,
                mouseVelocity = 0,
                recentHits = {},
                totalSuspiciousShots = 0,
            },
            silentAimTarget = { shots = {}, hits = {} },
            silentAimDiag = {},
            aimReferenceCamRot = nil,
            aimReferenceHeading = 0,
            aimLastFov = 0,
            aimLastInput = 0,
            aimSteadyFrames = 0,
            aimInternalStrikes = 0,
            aimLastWeaponBlocked = 0,
            aimLastCollision = 0,
            aimLastWeaponChanged = 0,
            aimLastWeapon = -1569615261,
            lastCamRot = nil,
            lastVehicleHijackEvent = 0,
            lastVehicleEngineHealth = nil,
            lastVehicleColour = nil,
            vehicleColourChanges = 0,
            vehicleColourWindowAt = 0,
            vehicleHeightFreezeValue = nil,
            vehicleHeightFreezeZ = nil,
            lastArmourValue = nil,
            lastAmmoTotal = nil,
            lastOnFootCoords = nil,
            transitionSettleUntil = 0,
            settleFromPedChange = false,
            disarmedWeaponAmmo = {},
            weaponMissStreak = {},
            lastOnFootAt = 0,
            wasInVehicleSample = false,
            vehicleHijackStrikes = 0,
            vehicleHijackStrikeStarted = 0,
            vehicleHijackEntered = 0,
            vehicleHijackEnteredAt = 0,
            currentPed = 0,
            wasDead = false,
            pendingModelTransition = nil,
            strikes = {},
            strikeTimes = {},
            vehiclePoolBaselineReady = false,
            lastShotAt = 0,
            lastShotPed = 0,
            lastShotWeapon = 0,
            lastShotAmmo = -1,
            lastShotClip = -1,
            spoofedBulletConfirmations = 0,
            spoofedBulletConfirmationAt = 0,
            spoofedBulletLastChallengeId = 0,
            policyRevision = 0,
        },
        menuTextures = {
            'commonmenu', 'commonmenutu', 'mpleaderboard', 'mpinventory', 'mplobby',
            '__reaper18__', 'john', 'darkside', 'dopatest', 'fm', 'fs12', 'fs1', 'fs22', 'fs32',
            'fs62', 'hugeware2', 'hugeware', 'fs6', 'fs7', 'fs72', 'aafov', 'wave', 'vallmenu',
            'meow2', 'deadline', 'ismmenu', 'medusabannergif', 'absolute', 'absolute2', 'absolute3',
            'absolute4', 'hydromenu', 'wave1', 'adb831a7fdd83d_guest_d1e2a309ce7591dff86',
            'hugev_gif_dsguhsdgisdg', '32909fjj2kfk2e', 'rampage_tr_main', 'rampage_tr_animated',
            'shopui_title_graphics_franklin', 'menyooextras', 'kekhack_fivem_premium', 'burrito_bus',
            'burrito_menu',
        },
        vmenuTextures = { 'commonmenu', 'commonmenutu', 'mpleaderboard', 'mpinventory', 'shared' },
        afkTasks = { 100, 101, 151, 221, 222 },
        standardWeaponNames = {
            'WEAPON_UNARMED', 'WEAPON_KNIFE', 'WEAPON_NIGHTSTICK', 'WEAPON_HAMMER', 'WEAPON_BAT',
            'WEAPON_GOLFCLUB', 'WEAPON_CROWBAR', 'WEAPON_PISTOL', 'WEAPON_COMBATPISTOL',
            'WEAPON_APPISTOL', 'WEAPON_PISTOL50', 'WEAPON_MICROSMG', 'WEAPON_SMG', 'WEAPON_ASSAULTSMG',
            'WEAPON_ASSAULTRIFLE', 'WEAPON_CARBINERIFLE', 'WEAPON_ADVANCEDRIFLE', 'WEAPON_MG',
            'WEAPON_COMBATMG', 'WEAPON_PUMPSHOTGUN', 'WEAPON_SAWNOFFSHOTGUN', 'WEAPON_ASSAULTSHOTGUN',
            'WEAPON_BULLPUPSHOTGUN', 'WEAPON_STUNGUN', 'WEAPON_SNIPERRIFLE', 'WEAPON_HEAVYSNIPER',
            'WEAPON_REMOTESNIPER', 'WEAPON_GRENADELAUNCHER', 'WEAPON_GRENADELAUNCHER_SMOKE',
            'WEAPON_RPG', 'WEAPON_MINIGUN', 'WEAPON_GRENADE', 'WEAPON_STICKYBOMB', 'WEAPON_SMOKEGRENADE',
            'WEAPON_BZGAS', 'WEAPON_MOLOTOV', 'WEAPON_FIREEXTINGUISHER', 'WEAPON_PETROLCAN',
            'WEAPON_BALL', 'WEAPON_FLARE', 'WEAPON_BOTTLE', 'WEAPON_SNSPISTOL', 'WEAPON_HEAVYPISTOL',
            'WEAPON_BULLPUPRIFLE', 'WEAPON_SPECIALCARBINE', 'WEAPON_SNSPISTOL_MK2',
            'WEAPON_SPECIALCARBINE_MK2', 'WEAPON_PUMPSHOTGUN_MK2', 'WEAPON_BULLPUPRIFLE_MK2',
            'WEAPON_MARKSMANRIFLE_MK2', 'WEAPON_CANDYCANE', 'WEAPON_PISTOLXM3', 'WEAPON_RAILGUNXM3',
            'WEAPON_ACIDPACKAGE', 'WEAPON_HOMINGLAUNCHER', 'WEAPON_PROXMINE', 'WEAPON_SNOWBALL',
            'WEAPON_DOUBLEACTION', 'WEAPON_REVOLVER_MK2', 'WEAPON_RAYPISTOL', 'WEAPON_RAYCARBINE',
            'WEAPON_RAYMINIGUN', 'WEAPON_GUSENBERG', 'WEAPON_DAGGER', 'WEAPON_VINTAGEPISTOL',
            'WEAPON_FIREWORK', 'WEAPON_MUSKET', 'WEAPON_HATCHET', 'WEAPON_RAILGUN',
            'WEAPON_MARKSMANRIFLE', 'WEAPON_HEAVYSHOTGUN', 'WEAPON_CERAMICPISTOL',
            'WEAPON_MILITARYRIFLE', 'WEAPON_GADGETPISTOL', 'WEAPON_HAZARDCAN', 'WEAPON_COMBATSHOTGUN',
            'WEAPON_NAVYREVOLVER', 'WEAPON_FLAREGUN', 'WEAPON_KNUCKLE', 'WEAPON_COMBATPDW',
            'WEAPON_MARKSMANPISTOL', 'WEAPON_DBSHOTGUN', 'WEAPON_COMPACTRIFLE', 'WEAPON_MACHINEPISTOL',
            'WEAPON_MACHETE', 'WEAPON_FLASHLIGHT', 'WEAPON_SWITCHBLADE', 'WEAPON_REVOLVER',
            'WEAPON_WRENCH', 'WEAPON_POOLCUE', 'WEAPON_MINISMG', 'WEAPON_BATTLEAXE',
            'WEAPON_AUTOSHOTGUN', 'WEAPON_COMPACTLAUNCHER', 'WEAPON_PIPEBOMB', 'WEAPON_SMG_MK2',
            'WEAPON_COMBATMG_MK2', 'WEAPON_CARBINERIFLE_MK2', 'WEAPON_ASSAULTRIFLE_MK2',
            'WEAPON_HEAVYSNIPER_MK2', 'WEAPON_PISTOL_MK2', 'WEAPON_STONE_HATCHET',
            'WEAPON_TACTICALRIFLE', 'WEAPON_PRECISIONRIFLE', 'WEAPON_HEAVYRIFLE',
            'WEAPON_FERTILIZERCAN', 'WEAPON_EMPLAUNCHER', 'WEAPON_STUNGUN_MP', 'WEAPON_TECPISTOL',
            'WEAPON_SNOWLAUNCHER', 'WEAPON_HACKINGDEVICE', 'WEAPON_BATTLERIFLE', 'WEAPON_STUNROD',
            'WEAPON_STRICKLER', 'WEAPON_BRIEFCASE_03',
        },
        standardWeaponDamages = {
            WEAPON_PISTOL = 26.0, WEAPON_COMBATPISTOL = 27.0, WEAPON_APPISTOL = 25.0,
            WEAPON_PISTOL50 = 51.0, WEAPON_MICROSMG = 21.0, WEAPON_SMG = 22.0,
            WEAPON_ASSAULTSMG = 23.0, WEAPON_ASSAULTRIFLE = 30.0, WEAPON_CARBINERIFLE = 32.0,
            WEAPON_ADVANCEDRIFLE = 34.0, WEAPON_MG = 40.0, WEAPON_COMBATMG = 45.0,
            WEAPON_PUMPSHOTGUN = 29.0, WEAPON_SAWNOFFSHOTGUN = 40.0,
            WEAPON_ASSAULTSHOTGUN = 32.0, WEAPON_BULLPUPSHOTGUN = 14.0, WEAPON_STUNGUN = 1.0,
            WEAPON_SNIPERRIFLE = 101.0, WEAPON_HEAVYSNIPER = 216.0, WEAPON_REMOTESNIPER = 101.0,
            WEAPON_MINIGUN = 30.0, WEAPON_SNSPISTOL = 28.0, WEAPON_HEAVYPISTOL = 40.0,
            WEAPON_BULLPUPRIFLE = 32.0, WEAPON_SPECIALCARBINE = 32.0,
            WEAPON_SNSPISTOL_MK2 = 30.0, WEAPON_SPECIALCARBINE_MK2 = 32.5,
            WEAPON_PUMPSHOTGUN_MK2 = 32.0, WEAPON_BULLPUPRIFLE_MK2 = 33.0,
            WEAPON_MARKSMANRIFLE_MK2 = 75.0, WEAPON_PISTOLXM3 = 35.0, WEAPON_RAILGUNXM3 = 25.0,
            WEAPON_DOUBLEACTION = 81.0, WEAPON_REVOLVER_MK2 = 200.0, WEAPON_RAYPISTOL = 10.0,
            WEAPON_RAYCARBINE = 45.0, WEAPON_RAYMINIGUN = 30.0, WEAPON_GUSENBERG = 34.0,
            WEAPON_VINTAGEPISTOL = 34.0, WEAPON_MUSKET = 165.0, WEAPON_RAILGUN = 30.0,
            WEAPON_MARKSMANRIFLE = 65.0, WEAPON_HEAVYSHOTGUN = 117.0,
            WEAPON_CERAMICPISTOL = 32.0, WEAPON_MILITARYRIFLE = 37.5,
            WEAPON_GADGETPISTOL = 195.0, WEAPON_COMBATSHOTGUN = 31.0,
            WEAPON_NAVYREVOLVER = 160.0, WEAPON_FLAREGUN = 10.0, WEAPON_COMBATPDW = 28.0,
            WEAPON_MARKSMANPISTOL = 220.0, WEAPON_DBSHOTGUN = 30.0,
            WEAPON_COMPACTRIFLE = 34.0, WEAPON_MACHINEPISTOL = 27.0, WEAPON_REVOLVER = 160.0,
            WEAPON_MINISMG = 22.0, WEAPON_AUTOSHOTGUN = 27.0, WEAPON_SMG_MK2 = 25.0,
            WEAPON_COMBATMG_MK2 = 47.0, WEAPON_CARBINERIFLE_MK2 = 33.0,
            WEAPON_ASSAULTRIFLE_MK2 = 40.0, WEAPON_HEAVYSNIPER_MK2 = 230.0,
            WEAPON_PISTOL_MK2 = 32.0, WEAPON_TACTICALRIFLE = 34.75,
            WEAPON_PRECISIONRIFLE = 101.0, WEAPON_HEAVYRIFLE = 34.0,
            WEAPON_STUNGUN_MP = 20.0, WEAPON_TECPISTOL = 25.0, WEAPON_BATTLERIFLE = 38.0,
        },
        weaponComponentNames = {
            'COMPONENT_COMBATPISTOL_CLIP_01', 'COMPONENT_COMBATPISTOL_CLIP_02',
            'COMPONENT_APPISTOL_CLIP_01', 'COMPONENT_APPISTOL_CLIP_02',
            'COMPONENT_MICROSMG_CLIP_01', 'COMPONENT_MICROSMG_CLIP_02',
            'COMPONENT_REVOLVER_CLIP_01', 'COMPONENT_SNSPISTOL_CLIP_01',
            'COMPONENT_HEAVYPISTOL_CLIP_01', 'COMPONENT_HEAVYPISTOL_CLIP_02',
            'COMPONENT_VINTAGEPISTOL_CLIP_01', 'COMPONENT_VINTAGEPISTOL_CLIP_02',
            'COMPONENT_CERAMICPISTOL_CLIP_01', 'COMPONENT_CERAMICPISTOL_CLIP_02',
            'COMPONENT_MACHINEPISTOL_CLIP_01', 'COMPONENT_MACHINEPISTOL_CLIP_03',
            'COMPONENT_SMG_CLIP_01', 'COMPONENT_SMG_CLIP_02', 'COMPONENT_SMG_CLIP_03',
            'COMPONENT_MINISMG_CLIP_01', 'COMPONENT_MINISMG_CLIP_02',
            'COMPONENT_ASSAULTRIFLE_CLIP_01', 'COMPONENT_ASSAULTRIFLE_CLIP_02',
            'COMPONENT_CARBINERIFLE_CLIP_01', 'COMPONENT_CARBINERIFLE_CLIP_02',
            'COMPONENT_ADVANCEDRIFLE_CLIP_01', 'COMPONENT_ADVANCEDRIFLE_CLIP_02',
            'COMPONENT_MG_CLIP_01', 'COMPONENT_MG_CLIP_02',
            'COMPONENT_COMBATMG_CLIP_01', 'COMPONENT_COMBATMG_CLIP_02',
            'COMPONENT_PUMPSHOTGUN_CLIP_01', 'COMPONENT_SAWNOFFSHOTGUN_CLIP_01',
            'COMPONENT_ASSAULTSHOTGUN_CLIP_01', 'COMPONENT_ASSAULTSHOTGUN_CLIP_02',
            'COMPONENT_SNIPERRIFLE_CLIP_01', 'COMPONENT_HEAVYSNIPER_CLIP_01',
            'COMPONENT_MINIGUN_CLIP_01', 'COMPONENT_RPG_CLIP_01',
            'COMPONENT_GRENADELAUNCHER_CLIP_01', 'COMPONENT_BULLPUPSHOTGUN_CLIP_01',
            'COMPONENT_ADVANCEDRIFLE_VARMOD_LUXE', 'COMPONENT_PISTOL_CLIP_01',
            'COMPONENT_PISTOL_CLIP_02', 'COMPONENT_PISTOL50_CLIP_01',
            'COMPONENT_PISTOL50_CLIP_02', 'COMPONENT_ASSAULTSMG_CLIP_01',
            'COMPONENT_ASSAULTSMG_CLIP_02', 'COMPONENT_AT_RAILCOVER_01',
            'COMPONENT_AT_PI_FLSH', 'COMPONENT_AT_PI_SUPP', 'COMPONENT_AT_PI_SUPP_02',
            'COMPONENT_AT_AR_FLSH', 'COMPONENT_AT_AR_AFGRIP', 'COMPONENT_AT_AR_SUPP',
            'COMPONENT_AT_AR_SUPP_02', 'COMPONENT_AT_SR_SUPP', 'COMPONENT_AT_SCOPE_MACRO',
            'COMPONENT_AT_SCOPE_MACRO_02', 'COMPONENT_AT_SCOPE_SMALL',
            'COMPONENT_AT_SCOPE_SMALL_02', 'COMPONENT_AT_SCOPE_MEDIUM',
            'COMPONENT_AT_SCOPE_LARGE', 'COMPONENT_AT_SCOPE_MAX',
        },
        extraPickupNames = {
            'PICKUP_AMMO_BULLET_MP', 'PICKUP_AMMO_EMPLAUNCHER', 'PICKUP_AMMO_FIREWORK',
            'PICKUP_AMMO_FIREWORK_MP', 'PICKUP_AMMO_FLAREGUN', 'PICKUP_AMMO_GRENADELAUNCHER',
            'PICKUP_AMMO_GRENADELAUNCHER_MP', 'PICKUP_AMMO_HOMINGLAUNCHER', 'PICKUP_AMMO_MG',
            'PICKUP_AMMO_MINIGUN', 'PICKUP_AMMO_MISSILE_MP', 'PICKUP_AMMO_PISTOL',
            'PICKUP_AMMO_RIFLE', 'PICKUP_AMMO_RPG', 'PICKUP_AMMO_SHOTGUN', 'PICKUP_AMMO_SMG',
            'PICKUP_AMMO_SNIPER', 'PICKUP_ARMOUR_STANDARD', 'PICKUP_CAMERA', 'PICKUP_CUSTOM_SCRIPT',
            'PICKUP_GANG_ATTACK_MONEY', 'PICKUP_HEALTH_SNACK', 'PICKUP_HEALTH_STANDARD',
            'PICKUP_MONEY_CASE', 'PICKUP_MONEY_DEP_BAG', 'PICKUP_MONEY_MED_BAG',
            'PICKUP_MONEY_PAPER_BAG', 'PICKUP_MONEY_PURSE', 'PICKUP_MONEY_SECURITY_CASE',
            'PICKUP_MONEY_VARIABLE', 'PICKUP_MONEY_WALLET', 'PICKUP_PARACHUTE',
            'PICKUP_PORTABLE_CRATE_FIXED_INCAR', 'PICKUP_PORTABLE_CRATE_FIXED_INCAR_SMALL',
            'PICKUP_PORTABLE_CRATE_FIXED_INCAR_WITH_PASSENGERS', 'PICKUP_PORTABLE_CRATE_UNFIXED',
            'PICKUP_PORTABLE_CRATE_UNFIXED_INAIRVEHICLE_WITH_PASSENGERS',
            'PICKUP_PORTABLE_CRATE_UNFIXED_INAIRVEHICLE_WITH_PASSENGERS_UPRIGHT',
            'PICKUP_PORTABLE_CRATE_UNFIXED_INCAR', 'PICKUP_PORTABLE_CRATE_UNFIXED_INCAR_SMALL',
            'PICKUP_PORTABLE_CRATE_UNFIXED_INCAR_WITH_PASSENGERS',
            'PICKUP_PORTABLE_CRATE_UNFIXED_LOW_GLOW', 'PICKUP_PORTABLE_DLC_VEHICLE_PACKAGE',
            'PICKUP_PORTABLE_FM_CONTENT_MISSION_ENTITY_SMALL', 'PICKUP_PORTABLE_PACKAGE',
            'PICKUP_PORTABLE_PACKAGE_LARGE_RADIUS', 'PICKUP_SUBMARINE',
            'PICKUP_VEHICLE_ARMOUR_STANDARD', 'PICKUP_VEHICLE_CUSTOM_SCRIPT',
            'PICKUP_VEHICLE_CUSTOM_SCRIPT_LOW_GLOW', 'PICKUP_VEHICLE_CUSTOM_SCRIPT_NO_ROTATE',
            'PICKUP_VEHICLE_HEALTH_STANDARD', 'PICKUP_VEHICLE_HEALTH_STANDARD_LOW_GLOW',
            'PICKUP_VEHICLE_MONEY_VARIABLE', 'PICKUP_VEHICLE_WEAPON_APPISTOL',
            'PICKUP_VEHICLE_WEAPON_ASSAULTSMG', 'PICKUP_VEHICLE_WEAPON_COMBATPISTOL',
            'PICKUP_VEHICLE_WEAPON_GRENADE', 'PICKUP_VEHICLE_WEAPON_MICROSMG',
            'PICKUP_VEHICLE_WEAPON_MOLOTOV', 'PICKUP_VEHICLE_WEAPON_PISTOL',
            'PICKUP_VEHICLE_WEAPON_PISTOL50', 'PICKUP_VEHICLE_WEAPON_SAWNOFF',
            'PICKUP_VEHICLE_WEAPON_SMG', 'PICKUP_VEHICLE_WEAPON_SMOKEGRENADE',
            'PICKUP_VEHICLE_WEAPON_STICKYBOMB', 'PICKUP_WEAPON_METALDETECTOR',
            'PICKUP_WEAPON_PETROLCAN_SMALL_RADIUS',
        },
    }

    local enabled = (function(authorityA, authorityB, authorityC, authorityD, authorityE)
        return function(name) LPH_ATTRIBUTES(PRESET(FAST))
            if authorityA == authorityB and authorityA == authorityC
                and authorityA == authorityD and authorityA == authorityE
                and isDetectionEnabled == authorityA
                and Trusted.type(authorityA) == 'function'
            then
                return authorityA(name)
            end
            local candidate, balance = authorityA, 1
            if authorityB == candidate then balance = balance + 1 else balance = balance - 1 end
            if balance == 0 then candidate, balance = authorityB, 1 end
            if authorityC == candidate then balance = balance + 1 else balance = balance - 1 end
            if balance == 0 then candidate, balance = authorityC, 1 end
            if authorityD == candidate then balance = balance + 1 else balance = balance - 1 end
            if balance == 0 then candidate, balance = authorityD, 1 end
            if authorityE == candidate then balance = balance + 1 else balance = balance - 1 end
            local votes = (authorityA == candidate and 1 or 0)
                + (authorityB == candidate and 1 or 0)
                + (authorityC == candidate and 1 or 0)
                + (authorityD == candidate and 1 or 0)
                + (authorityE == candidate and 1 or 0)
            if votes < 3 or Trusted.type(candidate) ~= 'function' then
                if reportTamper then reportTamper('wails-private-state-leak', 'enabled-inline-majority') end
                return false
            end
            if authorityA ~= candidate or authorityB ~= candidate or authorityC ~= candidate
                or authorityD ~= candidate or authorityE ~= candidate
            then
                authorityA, authorityB, authorityC, authorityD, authorityE =
                    candidate, candidate, candidate, candidate, candidate
                if reportTamper then reportTamper('wails-private-state-leak', 'enabled-inline-authority') end
            end
            if isDetectionEnabled ~= candidate then
                isDetectionEnabled = candidate
                if reportTamper then reportTamper('wails-private-state-leak', 'enabled-inline-local') end
            end
            return candidate(name)
        end
    end)(
        isDetectionEnabled,
        isDetectionEnabled,
        isDetectionEnabled,
        isDetectionEnabled,
        isDetectionEnabled
    )

    local native = function(name, fallback, ...) LPH_ATTRIBUTES(PRESET(FAST))
        local fn = protectedDynamicFunctions[name]
        if Trusted.type(fn) ~= 'function' then return fallback end
        if Trusted.PROFILER_SCOPES and Trusted.osClock then
            local timedOk, timedValue = Trusted.diagTimedCall(fn, name, ...)
            if not timedOk then return fallback end
            return timedValue
        end
        local ok, value = Trusted.pcall(fn, ...)
        if not ok then return fallback end
        return value
    end

    local function togglePickupForPlayer(playerId, pickupHash, enabledForPlayer) LPH_ATTRIBUTES(PRESET(FAST))
        if Trusted.type(privatePinnedNative('ToggleUsePickupsForPlayer')) ~= 'function' then return end
        privatePinnedNative('ToggleUsePickupsForPlayer')(playerId, pickupHash, enabledForPlayer == true)
    end

    local function deleteVehicle(vehicle)
        if Trusted.type(privatePinnedNative('SetEntityAsMissionEntity')) == 'function' then
            privatePinnedNative('SetEntityAsMissionEntity')(vehicle, true, true)
        end
        if Trusted.type(privatePinnedNative('DeleteVehicle')) == 'function' then
            privatePinnedNative('DeleteVehicle')(vehicle)
        end
    end

    local function markEntityAsMission(entity)
        if Trusted.type(privatePinnedNative('SetEntityAsMissionEntity')) ~= 'function' then return end
        privatePinnedNative('SetEntityAsMissionEntity')(entity, true, true)
    end

    local function removeWeaponFromPed(ped, weaponHash)
        if Trusted.type(privatePinnedNative('RemoveWeaponFromPed')) ~= 'function' then return end
        privatePinnedNative('RemoveWeaponFromPed')(ped, weaponHash)
    end

    local function setWeaponAmmo(ped, weaponHash, ammo)
        if Trusted.type(privatePinnedNative('SetPedAmmo')) ~= 'function' then return false end
        privatePinnedNative('SetPedAmmo')(ped, weaponHash, ammo)
        return true
    end

    local function clearLastWeaponDamage(entity)
        if Trusted.type(privatePinnedNative('ClearPedLastWeaponDamage')) == 'function' then
            privatePinnedNative('ClearPedLastWeaponDamage')(entity)
        end
        if Trusted.type(privatePinnedNative('ClearEntityLastWeaponDamage')) == 'function' then
            privatePinnedNative('ClearEntityLastWeaponDamage')(entity)
        end
    end

    local function setWeaponDamageModifier(weaponHash, modifier)
        if Trusted.type(privatePinnedNative('SetWeaponDamageModifier')) ~= 'function' then return end
        privatePinnedNative('SetWeaponDamageModifier')(weaponHash, modifier)
    end

    local function detachAndDeleteEntity(entity)
        if Trusted.type(privatePinnedNative('DetachEntity')) == 'function' then
            privatePinnedNative('DetachEntity')(entity, true, true)
        end
        markEntityAsMission(entity)
        if Trusted.type(privatePinnedNative('DeleteEntity')) == 'function' then
            privatePinnedNative('DeleteEntity')(entity)
        end
    end

    local report = (function(authorityA, authorityB, authorityC, authorityD, authorityE)
        return function(name, reason)
            local candidate = authorityA
            if Trusted.type(candidate) == 'function'
                and candidate == authorityB and candidate == authorityC
                and candidate == authorityD and candidate == authorityE
                and trustedBanPlayer == candidate
            then
                if not enabled(name) then return false end
                return candidate(name, reason) == true
            end
            local balance = 1
            if authorityB == candidate then balance = balance + 1 else balance = balance - 1 end
            if balance == 0 then candidate, balance = authorityB, 1 end
            if authorityC == candidate then balance = balance + 1 else balance = balance - 1 end
            if balance == 0 then candidate, balance = authorityC, 1 end
            if authorityD == candidate then balance = balance + 1 else balance = balance - 1 end
            if balance == 0 then candidate, balance = authorityD, 1 end
            if authorityE == candidate then balance = balance + 1 else balance = balance - 1 end
            local votes = (authorityA == candidate and 1 or 0)
                + (authorityB == candidate and 1 or 0)
                + (authorityC == candidate and 1 or 0)
                + (authorityD == candidate and 1 or 0)
                + (authorityE == candidate and 1 or 0)
            if votes < 3 or Trusted.type(candidate) ~= 'function' then
                if reportTamper then reportTamper('wails-private-state-leak', 'report-inline-majority') end
                return false
            end
            if authorityA ~= candidate or authorityB ~= candidate or authorityC ~= candidate
                or authorityD ~= candidate or authorityE ~= candidate
            then
                authorityA, authorityB, authorityC, authorityD, authorityE =
                    candidate, candidate, candidate, candidate, candidate
                if reportTamper then reportTamper('wails-private-state-leak', 'report-inline-authority') end
            end
            if trustedBanPlayer ~= candidate then
                trustedBanPlayer = candidate
                if reportTamper then reportTamper('wails-private-state-leak', 'report-inline-local') end
            end
            if not enabled(name) then return false end
            return candidate(name, reason) == true
        end
    end)(
        trustedBanPlayer,
        trustedBanPlayer,
        trustedBanPlayer,
        trustedBanPlayer,
        trustedBanPlayer
    )

    privateInternalApis.LegacyDetectionAuthorityFence = (function(
        enabledAuthorityA,
        enabledAuthorityB,
        enabledAuthorityC,
        enabledAuthorityD,
        enabledAuthorityE,
        reportAuthorityA,
        reportAuthorityB,
        reportAuthorityC,
        reportAuthorityD,
        reportAuthorityE
    )
        return function(context)
            if enabledAuthorityA == enabledAuthorityB and enabledAuthorityA == enabledAuthorityC
                and enabledAuthorityA == enabledAuthorityD and enabledAuthorityA == enabledAuthorityE
                and enabled == enabledAuthorityA
                and Trusted.type(enabledAuthorityA) == 'function'
                and reportAuthorityA == reportAuthorityB and reportAuthorityA == reportAuthorityC
                and reportAuthorityA == reportAuthorityD and reportAuthorityA == reportAuthorityE
                and report == reportAuthorityA
                and Trusted.type(reportAuthorityA) == 'function'
            then
                reportAuthorityA('__wails_internal_authority_fence__', '')
                return true
            end
            local enabledAuthorities = {
                enabledAuthorityA,
                enabledAuthorityB,
                enabledAuthorityC,
                enabledAuthorityD,
                enabledAuthorityE,
            }
            local expectedEnabled, enabledVotes = enabledAuthorities[1], 0
            for candidateIndex = 1, 5 do
                local votes = 0
                for comparisonIndex = 1, 5 do
                    if enabledAuthorities[comparisonIndex] == enabledAuthorities[candidateIndex] then
                        votes = votes + 1
                    end
                end
                if votes > enabledVotes then
                    expectedEnabled, enabledVotes = enabledAuthorities[candidateIndex], votes
                end
            end
            if enabledVotes < 3 or Trusted.type(expectedEnabled) ~= 'function' then
                if reportTamper then
                    reportTamper('wails-private-state-leak', 'enabled-caller-majority:'
                        .. Trusted.tostring(context))
                end
                return false
            end
            if enabledAuthorityA ~= expectedEnabled or enabledAuthorityB ~= expectedEnabled
                or enabledAuthorityC ~= expectedEnabled or enabledAuthorityD ~= expectedEnabled
                or enabledAuthorityE ~= expectedEnabled
            then
                enabledAuthorityA, enabledAuthorityB, enabledAuthorityC,
                    enabledAuthorityD, enabledAuthorityE = expectedEnabled, expectedEnabled,
                    expectedEnabled, expectedEnabled, expectedEnabled
                if reportTamper then
                    reportTamper('wails-private-state-leak', 'enabled-caller-authority')
                end
            end
            if enabled ~= expectedEnabled then
                enabled = expectedEnabled
                if reportTamper then reportTamper('wails-private-state-leak', 'enabled-caller-local') end
            end

            local reportAuthorities = {
                reportAuthorityA,
                reportAuthorityB,
                reportAuthorityC,
                reportAuthorityD,
                reportAuthorityE,
            }
            local expectedReport, reportVotes = reportAuthorities[1], 0
            for candidateIndex = 1, 5 do
                local votes = 0
                for comparisonIndex = 1, 5 do
                    if reportAuthorities[comparisonIndex] == reportAuthorities[candidateIndex] then
                        votes = votes + 1
                    end
                end
                if votes > reportVotes then
                    expectedReport, reportVotes = reportAuthorities[candidateIndex], votes
                end
            end
            if reportVotes < 3 or Trusted.type(expectedReport) ~= 'function' then
                if reportTamper then
                    reportTamper('wails-private-state-leak', 'report-caller-majority:'
                        .. Trusted.tostring(context))
                end
                return false
            end
            if reportAuthorityA ~= expectedReport or reportAuthorityB ~= expectedReport
                or reportAuthorityC ~= expectedReport or reportAuthorityD ~= expectedReport
                or reportAuthorityE ~= expectedReport
            then
                reportAuthorityA, reportAuthorityB, reportAuthorityC,
                    reportAuthorityD, reportAuthorityE = expectedReport, expectedReport,
                    expectedReport, expectedReport, expectedReport
                if reportTamper then
                    reportTamper('wails-private-state-leak', 'report-caller-authority')
                end
            end
            if report ~= expectedReport then
                report = expectedReport
                if reportTamper then reportTamper('wails-private-state-leak', 'report-caller-local') end
            end

            expectedReport('__wails_internal_authority_fence__', '')
            return true
        end
    end)(
        enabled,
        enabled,
        enabled,
        enabled,
        enabled,
        report,
        report,
        report,
        report,
        report
    )
    trustedDebugReferenceBaseline.legacyDetectionAuthorityFence =
        privateInternalApis.LegacyDetectionAuthorityFence
    nativeSnapshot.__wailsLegacyDetectionAuthorityFence =
        privateInternalApis.LegacyDetectionAuthorityFence

    local clientTriggerHoneypots = {
        (native('GetCurrentResourceName', 'Wails') or 'Wails') .. '.verify',
        'HCheat:TempDisableDetection',
        'adminmenu:allowall',
        'antilynx8:crashuser',
        'shilling=yet5',
        'antilynxr4:crashuser',
        'shilling=yet7',
        'antilynxr4:crashuser1',
    }
    for i = 1, #clientTriggerHoneypots do
        local eventName = clientTriggerHoneypots[i]
        local function handleClientTriggerHoneypot()
            -- a server relay that forwards a cheat menu's event must not ban the player it lands on
            if Trusted.rawget(globalEnvironment, 'source') == 65535 then
                Trusted.devLog('client honeypot event ' .. eventName .. ' arrived from the server, ignored')
                return
            end
            trustedBanPlayer('AntiTriggerClientEvent', 'Player tried to trigger client event (V34)')
        end
        internalRegisterNetEvent(eventName)
        for replica = 1, 3 do
            internalAddEventHandler(eventName, handleClientTriggerHoneypot, false, true)
        end
    end

    local spoofedBulletChallengeState, spoofedBulletChallengeMutation = (function()
        local challengeA, challengeB, challengeC = 0, 0, 0
        local confirmationsA, confirmationsB, confirmationsC = 0, 0, 0
        local confirmationAtA, confirmationAtB, confirmationAtC = 0, 0, 0
        local mutationCapability = function() end
        local function access(operation, state, value, providedCapability)
            if providedCapability ~= mutationCapability then return nil, false end
            local runningThread = Trusted.coroutine.running and Trusted.coroutine.running() or nil
            if not runningThread or Trusted.WailsCoroutines[runningThread] ~= true then
                return nil, false
            end
            local challenge, challengePrivateIntact
            if challengeA == challengeB or challengeA == challengeC then
                challenge = challengeA
                challengePrivateIntact = challengeA == challengeB and challengeA == challengeC
            elseif challengeB == challengeC then
                challenge = challengeB
                challengePrivateIntact = false
            else
                challenge = Trusted.type(challengeA) == 'number' and challengeA == challengeA
                    and challengeA >= 0 and challengeA <= 9007199254740991
                    and challengeA == Trusted.math.floor(challengeA) and challengeA or 0
                if Trusted.type(challengeB) == 'number' and challengeB == challengeB
                    and challengeB >= 0 and challengeB <= 9007199254740991
                    and challengeB == Trusted.math.floor(challengeB) and challengeB > challenge
                then
                    challenge = challengeB
                end
                if Trusted.type(challengeC) == 'number' and challengeC == challengeC
                    and challengeC >= 0 and challengeC <= 9007199254740991
                    and challengeC == Trusted.math.floor(challengeC) and challengeC > challenge
                then
                    challenge = challengeC
                end
                challengePrivateIntact = false
            end

            local confirmations, confirmationsPrivateIntact
            if confirmationsA == confirmationsB or confirmationsA == confirmationsC then
                confirmations = confirmationsA
                confirmationsPrivateIntact = confirmationsA == confirmationsB
                    and confirmationsA == confirmationsC
            elseif confirmationsB == confirmationsC then
                confirmations = confirmationsB
                confirmationsPrivateIntact = false
            else
                confirmations = 0
                confirmationsPrivateIntact = false
            end

            local confirmationAt, confirmationAtPrivateIntact
            if confirmationAtA == confirmationAtB or confirmationAtA == confirmationAtC then
                confirmationAt = confirmationAtA
                confirmationAtPrivateIntact = confirmationAtA == confirmationAtB
                    and confirmationAtA == confirmationAtC
            elseif confirmationAtB == confirmationAtC then
                confirmationAt = confirmationAtB
                confirmationAtPrivateIntact = false
            else
                confirmationAt = 0
                confirmationAtPrivateIntact = false
            end

            local mirrorIntact = state.spoofedBulletLastChallengeId == challenge
                and state.spoofedBulletConfirmations == confirmations
                and state.spoofedBulletConfirmationAt == confirmationAt
            local intact = challengePrivateIntact and confirmationsPrivateIntact
                and confirmationAtPrivateIntact and mirrorIntact

            challengeA, challengeB, challengeC = challenge, challenge, challenge
            confirmationsA, confirmationsB, confirmationsC = confirmations, confirmations, confirmations
            confirmationAtA, confirmationAtB, confirmationAtC = confirmationAt, confirmationAt, confirmationAt
            state.spoofedBulletLastChallengeId = challenge
            state.spoofedBulletConfirmations = confirmations
            state.spoofedBulletConfirmationAt = confirmationAt

            if operation == 'accept' then
                if Trusted.type(value) ~= 'number' or value ~= value
                    or value ~= Trusted.math.floor(value) or value <= challenge
                    or value > 9007199254740991
                then
                    return false, intact
                end
                challengeA, challengeB, challengeC = value, value, value
                state.spoofedBulletLastChallengeId = value
                return true, intact
            end

            if operation == 'confirm' then
                if Trusted.type(value) ~= 'number' or value ~= value then return 0, false end
                local age = (value - confirmationAt) % 4294967296
                confirmations = age <= 2500 and confirmations + 1 or 1
                confirmationsA, confirmationsB, confirmationsC = confirmations, confirmations, confirmations
                confirmationAtA, confirmationAtB, confirmationAtC = value, value, value
                state.spoofedBulletConfirmations = confirmations
                state.spoofedBulletConfirmationAt = value
                return confirmations, intact
            end

            if operation == 'clear' then
                confirmationsA, confirmationsB, confirmationsC = 0, 0, 0
                confirmationAtA, confirmationAtB, confirmationAtC = 0, 0, 0
                state.spoofedBulletConfirmations = 0
                state.spoofedBulletConfirmationAt = 0
                return true, intact
            end
            return nil, intact
        end
        return access, mutationCapability
    end)()

    internalRegisterNetEvent(AUTHORITATIVE_CLIENT_EVENTS.spoofedBulletCheck)
    internalAddEventHandler(AUTHORITATIVE_CLIENT_EVENTS.spoofedBulletCheck, function(
        token,
        selectedServerWeapon,
        spoofedWeapon,
        challengeId
    )
        if not isAuthoritativeServerEvent('spoofed-bullet-check') or token ~= sessionToken then return end
        local authorityFence = privateInternalApis.LegacyDetectionAuthorityFence
        local fenceOk, fenceIntact = Trusted.pcall(authorityFence, 'spoofed-bullet-handler')
        if not fenceOk or fenceIntact ~= true then
            if reportTamper then reportTamper('legacy-local', 'spoofed-bullet-handler') end
            return
        end
        if not enabled('AntiSpoofedBullets')
            or Trusted.type(selectedServerWeapon) ~= 'number'
            or Trusted.type(spoofedWeapon) ~= 'number'
            or Trusted.type(challengeId) ~= 'number'
            or challengeId ~= Trusted.math.floor(challengeId)
            or challengeId > 9007199254740991
        then
            return
        end
        local challengeAccepted, challengeStateIntact = spoofedBulletChallengeState(
            'accept', suite.states, challengeId, spoofedBulletChallengeMutation
        )
        if challengeStateIntact ~= true and reportTamper then
            reportTamper('wails-private-state-leak', 'spoofed-bullet-challenge')
        end
        if challengeAccepted ~= true then return end
        local ped = native('PlayerPedId', 0)
        if ped == 0 or native('IsPedDeadOrDying', true, ped, true)
            or native('IsPedRunningMeleeTask', false, ped)
            or native('IsPedDoingDriveby', false, ped)
            or native('IsPedInFlyingVehicle', false, ped)
        then
            return
        end
        local currentOk, _, currentWeapon = Trusted.pcall(privatePinnedNative('GetCurrentPedWeapon'), ped, true)
        if not currentOk or Trusted.type(currentWeapon) ~= 'number' then return end
        if currentWeapon < 0 then currentWeapon = currentWeapon + 4294967296 end
        if spoofedWeapon < 0 then spoofedWeapon = spoofedWeapon + 4294967296 end
        if selectedServerWeapon < 0 then selectedServerWeapon = selectedServerWeapon + 4294967296 end
        local damageKind = native('GetWeaponDamageType', 0, spoofedWeapon)
        if currentWeapon == selectedServerWeapon and spoofedWeapon ~= selectedServerWeapon
            and (damageKind == 3 or damageKind == 10)
        then
            local confirmationAt = native('GetGameTimer', 0)
            local confirmations, confirmationStateIntact = spoofedBulletChallengeState(
                'confirm', suite.states, confirmationAt, spoofedBulletChallengeMutation
            )
            if confirmationStateIntact ~= true and reportTamper then
                reportTamper('wails-private-state-leak', 'spoofed-bullet-confirmation')
            end
            if confirmations >= 2 and report(
                'AntiSpoofedBullets',
                'Player tried to use spoofed bullets (V35)'
            ) then
                local _, clearStateIntact = spoofedBulletChallengeState(
                    'clear', suite.states, nil, spoofedBulletChallengeMutation
                )
                if clearStateIntact ~= true and reportTamper then
                    reportTamper('wails-private-state-leak', 'spoofed-bullet-clear')
                end
            end
        else
            local _, clearStateIntact = spoofedBulletChallengeState(
                'clear', suite.states, nil, spoofedBulletChallengeMutation
            )
            if clearStateIntact ~= true and reportTamper then
                reportTamper('wails-private-state-leak', 'spoofed-bullet-clear')
            end
        end
    end)

    -- always false. a client grant must never suppress a detection, the server decides
    local function hasGrant(action)
        return false
    end

    local strikeLedger, strikeLedgerMutation = (function()
        local ledgerA, ledgerB = {}, {}
        local strikeMirror = suite.states.strikes
        local timeMirror = suite.states.strikeTimes
        local mutationCapability = function() end
        local STRIKE_PACK = 4294967296
        local STRIKE_PACKED_MAX = 1000000 * STRIKE_PACK + 4294967295
        local function decode(packed) LPH_ATTRIBUTES(PRESET(FAST))
            if Trusted.type(packed) ~= 'number' or packed ~= Trusted.math.floor(packed)
                or packed < 0 or packed > STRIKE_PACKED_MAX
            then
                return nil, nil
            end
            local count = Trusted.math.floor(packed / STRIKE_PACK)
            return count, packed - count * STRIKE_PACK
        end
        local function access(operation, state, key, now, windowMs, providedCapability) LPH_ATTRIBUTES(PRESET(FAST))
            if providedCapability ~= mutationCapability then return nil, false end
            local runningThread = Trusted.coroutine.running and Trusted.coroutine.running() or nil
            if not runningThread or Trusted.WailsCoroutines[runningThread] ~= true then
                return nil, false
            end
            local containersIntact = Trusted.type(ledgerA) == 'table' and Trusted.type(ledgerB) == 'table'
            if Trusted.type(ledgerA) ~= 'table' then ledgerA = {} end
            if Trusted.type(ledgerB) ~= 'table' then ledgerB = {} end

            local mirrorIdentityIntact = state.strikes == strikeMirror and state.strikeTimes == timeMirror
            if state.strikes ~= strikeMirror then state.strikes = strikeMirror end
            if state.strikeTimes ~= timeMirror then state.strikeTimes = timeMirror end

            if operation == 'clear-all' then
                ledgerA, ledgerB = {}, {}
                for mirrorKey in Trusted.next, strikeMirror do Trusted.rawset(strikeMirror, mirrorKey, nil) end
                for mirrorKey in Trusted.next, timeMirror do Trusted.rawset(timeMirror, mirrorKey, nil) end
                return true, containersIntact and mirrorIdentityIntact
            end
            if Trusted.type(key) ~= 'string' or key == '' or #key > 192 then
                return nil, false
            end

            local packedA = Trusted.rawget(ledgerA, key)
            local packedB = Trusted.rawget(ledgerB, key)
            if operation == 'reset' and packedA == nil and packedB == nil
                and Trusted.rawget(strikeMirror, key) == nil and Trusted.rawget(timeMirror, key) == nil
            then
                return true, containersIntact and mirrorIdentityIntact
            end
            local count, startedAt = decode(packedA)
            local privateIntact = packedA == packedB and (packedA == nil or count ~= nil)
            if not privateIntact then
                local countB, startedB = decode(packedB)
                if countB ~= nil and (count == nil or countB > count) then
                    count, startedAt = countB, startedB
                end
            end
            local mirrorIntact = Trusted.rawget(strikeMirror, key) == count
                and Trusted.rawget(timeMirror, key) == startedAt
            local intact = containersIntact and mirrorIdentityIntact and privateIntact and mirrorIntact

            if operation == 'reset' then
                Trusted.rawset(ledgerA, key, nil)
                Trusted.rawset(ledgerB, key, nil)
                Trusted.rawset(strikeMirror, key, nil)
                Trusted.rawset(timeMirror, key, nil)
                return true, intact
            end
            if operation ~= 'increment' or Trusted.type(now) ~= 'number'
                or now ~= Trusted.math.floor(now) or now < 0 or now > 4294967295
                or Trusted.type(windowMs) ~= 'number' or windowMs < 1 or windowMs > 600000
            then
                return nil, false
            end
            if startedAt == nil or (now - startedAt) % 4294967296 > windowMs then
                count, startedAt = 0, now
            end
            count = count + 1
            if count > 1000000 then count = 1000000 end
            local packed = count * STRIKE_PACK + startedAt
            Trusted.rawset(ledgerA, key, packed)
            Trusted.rawset(ledgerB, key, packed)
            Trusted.rawset(strikeMirror, key, count)
            Trusted.rawset(timeMirror, key, startedAt)
            return count, intact
        end
        return access, mutationCapability
    end)()

    local allowedWeaponsAuthority, allowedWeaponsMutation,
        textureBaselineAuthority, textureBaselineMutation, allowedWeaponsBatch = (function()
        local function createAuthority(mirrorField, mirror, keyKind, permitBootstrap)
            local mapA, mapB = {}, {}
            local mutationCapability = function() end
            local bootstrapOpen = permitBootstrap == true
            local function verifyContainers(state) LPH_ATTRIBUTES(PRESET(FAST))
                local containersIntact = Trusted.type(mapA) == 'table' and Trusted.type(mapB) == 'table'
                if Trusted.type(mapA) ~= 'table' then mapA = {} end
                if Trusted.type(mapB) ~= 'table' then mapB = {} end
                local mirrorIdentityIntact = Trusted.rawget(state, mirrorField) == mirror
                if not mirrorIdentityIntact then Trusted.rawset(state, mirrorField, mirror) end
                return containersIntact, mirrorIdentityIntact
            end

            local function gateOperation(operation, providedCapability) LPH_ATTRIBUTES(PRESET(FAST))
                if operation == 'contains' then return true end
                if providedCapability ~= mutationCapability then return false end
                local runningThread = Trusted.coroutine.running and Trusted.coroutine.running() or nil
                local ownedContext = runningThread and Trusted.WailsCoroutines[runningThread] == true
                if not ownedContext and not (keyKind == 'texture' and bootstrapOpen == true) then
                    return false
                end
                return true
            end

            local function applyKey(operation, key, containersIntact, mirrorIdentityIntact) LPH_ATTRIBUTES(PRESET(FAST))
                local validKey = keyKind == 'weapon' and Trusted.type(key) == 'number'
                    and key == key and key == Trusted.math.floor(key) and key >= 0 and key <= 4294967295
                    or keyKind == 'texture' and Trusted.type(key) == 'string'
                        and key ~= '' and #key <= 128 and not Trusted.string.find(key, '[%z\r\n]')
                if not validKey then return false, false end

                local rawA = Trusted.rawget(mapA, key)
                local rawB = Trusted.rawget(mapB, key)
                local mirrorRaw = Trusted.rawget(mirror, key)
                if rawA == nil and rawB == nil and mirrorRaw == nil
                    and (operation == 'remove' or operation == 'contains')
                then
                    return operation == 'remove', containersIntact and mirrorIdentityIntact
                end
                local present = rawA == true and rawB == true
                local expectedRaw = present and true or nil
                local intact = containersIntact and mirrorIdentityIntact
                    and rawA == expectedRaw and rawB == expectedRaw and mirrorRaw == expectedRaw

                if operation == 'allow' then
                    Trusted.rawset(mapA, key, true)
                    Trusted.rawset(mapB, key, true)
                    Trusted.rawset(mirror, key, true)
                    return true, intact
                end
                if operation == 'remove' then
                    Trusted.rawset(mapA, key, nil)
                    Trusted.rawset(mapB, key, nil)
                    Trusted.rawset(mirror, key, nil)
                    return true, intact
                end
                if operation == 'contains' then
                    if not intact then
                        Trusted.rawset(mapA, key, expectedRaw)
                        Trusted.rawset(mapB, key, expectedRaw)
                        Trusted.rawset(mirror, key, expectedRaw)
                    end
                    return present, intact
                end
                return false, false
            end

            local function access(operation, state, key, providedCapability) LPH_ATTRIBUTES(PRESET(FAST))
                if operation == 'seal-bootstrap' then
                    if providedCapability ~= mutationCapability then return false, false end
                    if keyKind ~= 'texture' or bootstrapOpen ~= true then return false, false end
                    bootstrapOpen = false
                    return true, true
                end
                if not gateOperation(operation, providedCapability) then return false, false end
                local containersIntact, mirrorIdentityIntact = verifyContainers(state)
                return applyKey(operation, key, containersIntact, mirrorIdentityIntact)
            end

            local function accessBatch(operation, state, keys, providedCapability) LPH_ATTRIBUTES(PRESET(FAST))
                if Trusted.type(keys) ~= 'table' then return false, false end
                if not gateOperation(operation, providedCapability) then return false, false end
                local containersIntact, mirrorIdentityIntact = verifyContainers(state)
                local batchIntact = true
                local keyRawget, keyFloor, keyType = Trusted.rawget, Trusted.math.floor, Trusted.type
                for index = 1, #keys do
                    local key = keys[index]
                    if operation == 'remove' and keyKind == 'weapon' and keyType(key) == 'number'
                        and key == key and key == keyFloor(key) and key >= 0 and key <= 4294967295
                        and keyRawget(mapA, key) == nil and keyRawget(mapB, key) == nil
                        and keyRawget(mirror, key) == nil
                    then
                        if not (containersIntact and mirrorIdentityIntact) then batchIntact = false end
                    else
                        local _, keyIntact = applyKey(
                            operation, key, containersIntact, mirrorIdentityIntact
                        )
                        if keyIntact ~= true then batchIntact = false end
                    end
                end
                return true, batchIntact
            end

            return access, mutationCapability, accessBatch
        end
        local allowedAuthority, allowedMutation, allowedBatch = createAuthority(
            'allowedWeapons', suite.states.allowedWeapons, 'weapon', false
        )
        local textureAuthority, textureMutation = createAuthority(
            'textureBaseline', suite.states.textureBaseline, 'texture', true
        )
        return allowedAuthority, allowedMutation, textureAuthority, textureMutation, allowedBatch
    end)()

    local function resetStrike(key) LPH_ATTRIBUTES(PRESET(FAST))
        local reset, intact = strikeLedger(
            'reset', suite.states, key, nil, nil, strikeLedgerMutation
        )
        if intact ~= true and reportTamper then
            reportTamper('wails-private-state-leak', 'legacy-strike-reset:' .. Trusted.tostring(key))
        end
        return reset == true
    end

    local function confirm(name, key, threshold, windowMs, reason, grant)
        if not enabled(name) or (grant and hasGrant(grant)) then
            resetStrike(key)
            return false
        end
        local now = native('GetGameTimer', 0)
        local count, intact = strikeLedger(
            'increment', suite.states, key, now, windowMs, strikeLedgerMutation
        )
        if intact ~= true and reportTamper then
            reportTamper('wails-private-state-leak', 'legacy-strike-increment:' .. Trusted.tostring(key))
        end
        if Trusted.type(count) ~= 'number' or count < threshold then return false end
        if report(name, reason) then
            resetStrike(key)
            return true
        end
        return false
    end

    local policyHashNameCache = { policy = nil, sets = {} }
    local function policyHashName(listName, hash)
        local policy = trustedSessionState.legacyDetectionPolicy
        local values = policy[listName]
        if Trusted.type(values) ~= 'table' then return nil end
        if policyHashNameCache.policy ~= policy then
            policyHashNameCache = { policy = policy, sets = {} }
        end
        local set = policyHashNameCache.sets[listName]
        if not set then
            local getHashKey = privatePinnedNative('GetHashKey')
            if not getHashKey then return nil end
            set = {}
            for index = 1, #values do
                local entry = values[index]
                local ok, entryHash = Trusted.pcall(getHashKey, entry)
                if ok and entryHash ~= nil and set[entryHash] == nil then
                    set[entryHash] = entry
                end
            end
            policyHashNameCache.sets[listName] = set
        end
        return set[hash]
    end

    local function normalizedWeaponHash(value)
        if Trusted.type(value) ~= 'number' then return nil end
        if value < 0 then value = value + 4294967296 end
        return value
    end

    local weaponBaselineLimits = {
        -- one legacyMain cycle of 1.5s. dont pick a value just above a multiple of the cycle
        scanIntervalMs = 1000,
        admitGraceMs = 10000,
        deadlineMs = 90000,
        confirmSamples = 1,
        confirmWindowMs = 15000,
        evictionMisses = 6,
        -- has to stay above weaponArbitration.graceMs on the server
        reportRepeatMs = 20000,
    }

    local weaponNameHashes, weaponNameHashCount, weaponNameHashCap = {}, 0, 1024

    local function buildWeaponCatalog()
        local catalog, seen = {}, {}
        local function append(name, defaultDamage)
            if Trusted.type(name) ~= 'string' or name == '' then return end
            local hash = weaponNameHashes[name]
            if hash == nil then
                hash = native('GetHashKey', nil, name)
                if Trusted.type(hash) == 'number' and weaponNameHashCount < weaponNameHashCap then
                    weaponNameHashes[name] = hash
                    weaponNameHashCount = weaponNameHashCount + 1
                end
            end
            local normalized = normalizedWeaponHash(hash)
            if normalized == nil or seen[normalized] then return end
            seen[normalized] = true
            catalog[#catalog + 1] = {
                name = name,
                hash = hash,
                normalized = normalized,
                defaultDamage = defaultDamage,
            }
        end
        for index = 1, #suite.standardWeaponNames do
            local name = suite.standardWeaponNames[index]
            append(name, suite.standardWeaponDamages[name])
        end
        local addons = trustedSessionState.legacyDetectionPolicy.AddonWeapons
        if Trusted.type(addons) == 'table' then
            for index = 1, #addons do append(addons[index]) end
        end
        local blacklisted = trustedSessionState.legacyDetectionPolicy.BlackListedWeapons
        if Trusted.type(blacklisted) == 'table' then
            for index = 1, #blacklisted do append(blacklisted[index]) end
        end
        return catalog
    end

    local function stateBagPayloadExceedsBounds(root)
        if Trusted.type(root) ~= 'table' then return false end
        local stack = { { value = root, depth = 1 } }
        local stackCount = 1
        local seen = {}
        local totalNodes = 0
        local totalStringBytes = 0
        while stackCount > 0 do
            local frame = stack[stackCount]
            stack[stackCount] = nil
            stackCount = stackCount - 1
            local current = frame.value
            if not seen[current] then
                seen[current] = true
                local key = nil
                local entryCount = 0
                while true do
                    local nextKey, nextValue = Trusted.next(current, key)
                    key = nextKey
                    if key == nil then break end
                    entryCount = entryCount + 1
                    totalNodes = totalNodes + 1
                    if frame.depth == 1 and entryCount > 10 or totalNodes > 64 then return true end
                    if Trusted.type(key) == 'string' then
                        totalStringBytes = totalStringBytes + #key
                    end
                    local valueType = Trusted.type(nextValue)
                    if valueType == 'string' then
                        totalStringBytes = totalStringBytes + #nextValue
                    elseif valueType == 'table' then
                        if frame.depth >= 4 then return true end
                        stackCount = stackCount + 1
                        stack[stackCount] = { value = nextValue, depth = frame.depth + 1 }
                    end
                    if totalStringBytes > 8192 then return true end
                end
            end
        end
        return false
    end

    local function hasAuthorizedLegacyDevtoolsBrowser(data)
        return Trusted.type(data) == 'table'
            and Trusted.type(webrtcBrowserCapability) == 'string'
            and data.browserCapability == webrtcBrowserCapability
    end

    internalRegisterNUICallback('legacy_devtools', function(data, cb)
        if not hasAuthorizedLegacyDevtoolsBrowser(data) then
            if Trusted.type(cb) == 'function' then
                Trusted.pcall(cb, { success = false, error = 'invalid_browser_capability' })
            end
            return
        end
        if Trusted.type(cb) == 'function' then
            Trusted.pcall(cb, { success = true })
        end
        if enabled('AntiDevTools') then
            report('AntiDevTools', 'Player tried to use dev tools (V36)')
        end
    end)

    internalRegisterNUICallback('legacy_devtools_config', function(data, cb)
        if not hasAuthorizedLegacyDevtoolsBrowser(data) then
            if Trusted.type(cb) == 'function' then
                Trusted.pcall(cb, { success = false, error = 'invalid_browser_capability' })
            end
            return
        end
        if Trusted.type(cb) == 'function' then
            Trusted.pcall(cb, {
                success = true,
                enabled = enabled('AntiDevTools'),
            })
        end
    end)

    threadRuntime.create(function()
        while true do
            waitForGameplayDetection('vanity', trustedSessionState.sessionAdmittedAt == 0 and 1000 or 5000)
            local citizenTable = originalTableIdentities.Citizen
            if Trusted.type(citizenTable) == 'table'
                and Trusted.rawget(citizenTable, 'Bongs') ~= nil
            then
                trustedBanPlayer('AntiVanity', 'Player tried to use vanity (V37)')
            end
            commitGameplayDetection('vanity', true)
        end
    end, 'vanity')

    local pedGenerationState = (function()
        local pedA, pedB = 0, 0
        local deadA, deadB = false, false
        return function(operation, state, ped, dead)
            if operation == 'reset' then
                local runningThread = Trusted.coroutine.running and Trusted.coroutine.running() or nil
                if not runningThread or Trusted.WailsCoroutines[runningThread] ~= true then
                    if reportTamper then reportTamper('execution-context', 'ped-generation-reset') end
                    return false
                end
                pedA, pedB = 0, 0
                deadA, deadB = false, false
                state.currentPed = 0
                state.wasDead = false
                return true
            end
            if operation == 'write' then
                local runningThread = Trusted.coroutine.running and Trusted.coroutine.running() or nil
                if not runningThread or Trusted.WailsCoroutines[runningThread] ~= true then
                    if reportTamper then reportTamper('execution-context', 'ped-generation-write') end
                    return false
                end
                if Trusted.type(ped) ~= 'number' or Trusted.type(dead) ~= 'boolean' then return false end
                pedA, pedB = ped, ped
                deadA, deadB = dead, dead
                state.currentPed = ped
                state.wasDead = dead
                return true
            end
            local currentPed, pedIntact
            if pedA == pedB then
                currentPed, pedIntact = pedA, state.currentPed == pedA
            elseif pedA == state.currentPed then
                currentPed, pedIntact = pedA, false
            elseif pedB == state.currentPed then
                currentPed, pedIntact = pedB, false
            else
                currentPed, pedIntact = 0, false
            end
            local currentDead, deadIntact
            if deadA == deadB then
                currentDead, deadIntact = deadA, state.wasDead == deadA
            elseif deadA == state.wasDead then
                currentDead, deadIntact = deadA, false
            elseif deadB == state.wasDead then
                currentDead, deadIntact = deadB, false
            else
                currentDead, deadIntact = false, false
            end
            pedA, pedB = currentPed, currentPed
            deadA, deadB = currentDead, currentDead
            state.currentPed = currentPed
            state.wasDead = currentDead
            return currentPed, currentDead, pedIntact and deadIntact
        end
    end)()

    local teleportContinuityState = (function()
        local validA, validB = false, false
        local xA, xB, yA, yB, zA, zB = nil, nil, nil, nil, nil, nil
        local atA, atB = 0, 0
        local speedA, speedB = 0.0, 0.0
        local graceA, graceB = 0, 0
        local function mirrorState(state, valid, x, y, z, at, speed, grace)
            state.lastCoords = x ~= nil and { x = x, y = y, z = z } or nil
            state.lastCoordsAt = at
            state.lastMovementSpeed = speed
            state.teleportStateValid = valid
            state.teleportGraceUntil = grace
        end
        return function(operation, state, value) LPH_ATTRIBUTES(PRESET(FAST))
            if operation == 'reset' then
                local runningThread = Trusted.coroutine.running and Trusted.coroutine.running() or nil
                if not runningThread or Trusted.WailsCoroutines[runningThread] ~= true then
                    if reportTamper then reportTamper('execution-context', 'teleport-continuity-reset') end
                    return false
                end
                validA, validB = false, false
                xA, xB, yA, yB, zA, zB = nil, nil, nil, nil, nil, nil
                atA, atB = 0, 0
                speedA, speedB = 0.0, 0.0
                graceA, graceB = 0, 0
                mirrorState(state, false, nil, nil, nil, 0, 0.0, 0)
                return true
            end
            if operation == 'write' then
                local runningThread = Trusted.coroutine.running and Trusted.coroutine.running() or nil
                if not runningThread or Trusted.WailsCoroutines[runningThread] ~= true then
                    if reportTamper then reportTamper('execution-context', 'teleport-continuity-write') end
                    return false
                end
                if Trusted.type(value) ~= 'table'
                    or Trusted.type(value.valid) ~= 'boolean'
                    or Trusted.type(value.at) ~= 'number'
                    or Trusted.type(value.speed) ~= 'number'
                    or Trusted.type(value.grace) ~= 'number'
                    or Trusted.type(value.x) ~= 'number'
                    or Trusted.type(value.y) ~= 'number'
                    or Trusted.type(value.z) ~= 'number'
                then
                    return false
                end
                validA, validB = value.valid, value.valid
                xA, xB, yA, yB, zA, zB = value.x, value.x, value.y, value.y, value.z, value.z
                atA, atB = value.at, value.at
                speedA, speedB = value.speed, value.speed
                graceA, graceB = value.grace, value.grace
                mirrorState(state, value.valid, value.x, value.y, value.z, value.at, value.speed, value.grace)
                return true
            end
            if operation == 'grace' then
                local runningThread = Trusted.coroutine.running and Trusted.coroutine.running() or nil
                if not runningThread or Trusted.WailsCoroutines[runningThread] ~= true then
                    if reportTamper then reportTamper('execution-context', 'teleport-continuity-grace') end
                    return false
                end
                if Trusted.type(value) ~= 'number' then return false end
                graceA, graceB = value, value
            end

            local mirrorCoords = Trusted.type(state.lastCoords) == 'table' and state.lastCoords or nil
            local mirrorX = mirrorCoords and Trusted.rawget(mirrorCoords, 'x') or nil
            local mirrorY = mirrorCoords and Trusted.rawget(mirrorCoords, 'y') or nil
            local mirrorZ = mirrorCoords and Trusted.rawget(mirrorCoords, 'z') or nil
            local currentValid, validIntact
            if validA == validB then
                currentValid, validIntact = validA, state.teleportStateValid == validA
            elseif validA == state.teleportStateValid then
                currentValid, validIntact = validA, false
            elseif validB == state.teleportStateValid then
                currentValid, validIntact = validB, false
            else
                currentValid, validIntact = false, false
            end
            local currentX, xIntact
            if xA == xB then
                currentX, xIntact = xA, mirrorX == xA
            elseif xA == mirrorX then
                currentX, xIntact = xA, false
            elseif xB == mirrorX then
                currentX, xIntact = xB, false
            else
                currentX, xIntact = nil, false
            end
            local currentY, yIntact
            if yA == yB then
                currentY, yIntact = yA, mirrorY == yA
            elseif yA == mirrorY then
                currentY, yIntact = yA, false
            elseif yB == mirrorY then
                currentY, yIntact = yB, false
            else
                currentY, yIntact = nil, false
            end
            local currentZ, zIntact
            if zA == zB then
                currentZ, zIntact = zA, mirrorZ == zA
            elseif zA == mirrorZ then
                currentZ, zIntact = zA, false
            elseif zB == mirrorZ then
                currentZ, zIntact = zB, false
            else
                currentZ, zIntact = nil, false
            end
            local currentAt, atIntact
            if atA == atB then
                currentAt, atIntact = atA, state.lastCoordsAt == atA
            elseif atA == state.lastCoordsAt then
                currentAt, atIntact = atA, false
            elseif atB == state.lastCoordsAt then
                currentAt, atIntact = atB, false
            else
                currentAt, atIntact = 0, false
            end
            local currentSpeed, speedIntact
            if speedA == speedB then
                currentSpeed, speedIntact = speedA, state.lastMovementSpeed == speedA
            elseif speedA == state.lastMovementSpeed then
                currentSpeed, speedIntact = speedA, false
            elseif speedB == state.lastMovementSpeed then
                currentSpeed, speedIntact = speedB, false
            else
                currentSpeed, speedIntact = 0.0, false
            end
            local currentGrace, graceIntact
            if graceA == graceB then
                currentGrace, graceIntact = graceA, state.teleportGraceUntil == graceA
            elseif graceA == state.teleportGraceUntil then
                currentGrace, graceIntact = graceA, false
            elseif graceB == state.teleportGraceUntil then
                currentGrace, graceIntact = graceB, false
            else
                currentGrace, graceIntact = 0, false
            end
            validA, validB = currentValid, currentValid
            xA, xB, yA, yB, zA, zB = currentX, currentX, currentY, currentY, currentZ, currentZ
            atA, atB = currentAt, currentAt
            speedA, speedB = currentSpeed, currentSpeed
            graceA, graceB = currentGrace, currentGrace
            mirrorState(
                state, currentValid, currentX, currentY, currentZ,
                currentAt, currentSpeed, currentGrace
            )
            return {
                valid = currentValid,
                x = currentX,
                y = currentY,
                z = currentZ,
                at = currentAt,
                speed = currentSpeed,
                grace = currentGrace,
            }, validIntact and xIntact and yIntact and zIntact and atIntact
                and speedIntact and graceIntact
        end
    end)()

    local weaponInventoryBaselineLatch = (function()
        local readyA, readyB, readyC = false, false, false
        return function(operation, state)
            local ready, privateIntact
            if readyA == readyB or readyA == readyC then
                ready = readyA
                privateIntact = readyA == readyB and readyA == readyC
            elseif readyB == readyC then
                ready = readyB
                privateIntact = false
            else
                ready = readyA == true or readyB == true or readyC == true
                privateIntact = false
            end
            if Trusted.type(ready) ~= 'boolean' then
                ready = readyA == true or readyB == true or readyC == true
                privateIntact = false
            end
            local intact = privateIntact and state.weaponInventoryBaselineReady == ready
            readyA, readyB, readyC = ready, ready, ready
            state.weaponInventoryBaselineReady = ready

            if operation == 'mark' then
                local runningThread = Trusted.coroutine.running and Trusted.coroutine.running() or nil
                if not runningThread or Trusted.WailsCoroutines[runningThread] ~= true then
                    if reportTamper then
                        reportTamper('execution-context', 'weapon-inventory-baseline-mark')
                    end
                    return false, intact
                end
                readyA, readyB, readyC = true, true, true
                state.weaponInventoryBaselineReady = true
                return true, intact
            end
            return ready, intact
        end
    end)()

    local appliedPolicyRevisionA = 0
    local appliedPolicyRevisionB = 0

    -- dont reset weaponBaselineDeadlineAt in here, it caps the baseline gate for the whole session
    local function resetRuntimeState(preserveEvidence)
        local state = suite.states
        if preserveEvidence == true then
            state.lastVehicleCoords = nil
            state.lastVehicle = 0
            state.lastVehiclePlate = nil
            state.lastHealth = nil
            state.lastModel = nil
            state.modelMismatch = 0
            state.pendingModelTransition = nil
            state.silentAimData.lastShotTime = 0
            state.silentAimData.shotFired = false
            state.silentAimData.shotData = nil
            pedGenerationState('reset', state)
            state.policyRevision = detectionConfigRevision
            return
        end
        teleportContinuityState('reset', state)
        state.lastVehicleCoords = nil
        state.lastVehicle = 0
        state.lastVehiclePlate = nil
        state.lastHealth = nil
        state.lastModel = nil
        state.modelMismatch = 0
        state.pendingModelTransition = nil
        state.freecam = 0
        state.freecamNextCheckAt = 0
        state.freecamLastRotation = nil
        state.teleportInVehicle = false
        state.lastVehicleEngineHealth = nil
        state.lastVehicleColour = nil
        state.vehicleColourChanges = 0
        state.vehicleColourWindowAt = 0
        state.vehicleHeightFreezeValue = nil
        state.vehicleHeightFreezeZ = nil
        state.lastArmourValue = nil
        state.lastAmmoTotal = nil
        state.lastOnFootCoords = nil
        state.transitionSettleUntil = 0
        state.settleFromPedChange = false
        state.disarmedWeaponAmmo = {}
        state.suspectWeaponAmmo = {}
        state.weaponReportedAt = {}
        state.weaponMissStreak = {}
        state.lastOnFootAt = 0
        state.wasInVehicleSample = false
        state.speedNextCheckAt = 0
        state.invisibleNextCheckAt = 0
        state.ragdollNextCheckAt = 0
        state.nightVisionNextCheckAt = 0
        state.pedModelNextCheckAt = 0
        state.afkNextCheckAt = 0
        state.protectionNextCheckAt = 0
        state.combatProofNextCheckAt = 0
        state.speed = 0
        state.invisible = 0
        state.invincible = 0
        state.proofs = 0
        state.ragdoll = 0
        state.spectate = 0
        state.nightVision = 0
        state.stamina = 0
        state.inputBox = 0
        state.aimSnap = 0
        state.silentAim = 0
        state.lastCamRot = nil
        state.lastVehicleHijackEvent = 0
        state.vehicleHijackStrikes = 0
        state.vehicleHijackStrikeStarted = 0
        state.vehicleHijackEntered = 0
        state.vehicleHijackEnteredAt = 0
        state.weaponAmmo = {}
        state.weaponDamage = {}
        state.weaponDamageNextCheckAt = 0
        state.weaponComponentCursor = nil
        state.weaponAmmoNextCheckAt = 0
        state.weaponInventoryNextCheckAt = 0
        state.pickupNextCheckAt = 0
        state.weaponCatalog = nil
        state.knownVehicles = {}
        state.ownedVehicles = {}
        state.vehicleHealth = {}
        state.vehicleHealthNext = {}
        state.magnetoAirborneStreaks = {}
        state.vehiclePoolBaselineReady = false
        state.lastShotAt = 0
        state.lastShotPed = 0
        state.lastShotWeapon = 0
        state.lastShotAmmo = -1
        state.lastShotClip = -1
        state.silentAimData = {
            lastShotTime = 0,
            shotFired = false,
            shotData = nil,
            lastCameraRotation = nil,
            lastMovementTime = 0,
            mouseVelocity = 0,
            recentHits = {},
            totalSuspiciousShots = 0,
        }
        state.silentAimTarget = { shots = {}, hits = {} }
        state.aimReferenceCamRot = nil
        state.aimReferenceHeading = 0
        state.aimLastFov = 0
        state.aimLastInput = 0
        state.aimSteadyFrames = 0
        state.aimInternalStrikes = 0
        state.aimLastWeaponBlocked = 0
        state.aimLastCollision = 0
        state.aimLastWeaponChanged = 0
        state.aimLastWeapon = -1569615261
        local strikesCleared, strikeLedgerIntact = strikeLedger(
            'clear-all', state, nil, nil, nil, strikeLedgerMutation
        )
        if (strikesCleared ~= true or strikeLedgerIntact ~= true) and reportTamper then
            reportTamper('wails-private-state-leak', 'legacy-strike-clear-all')
        end
        pedGenerationState('reset', state)
        state.policyRevision = detectionConfigRevision
    end

    local function syncLegacyPolicyRevision()
        local state = suite.states
        local appliedRevision = nil
        local intact = true
        if appliedPolicyRevisionA == appliedPolicyRevisionB then
            appliedRevision = appliedPolicyRevisionA
        elseif state.policyRevision == appliedPolicyRevisionA then
            appliedRevision = appliedPolicyRevisionA
            intact = false
        elseif state.policyRevision == appliedPolicyRevisionB then
            appliedRevision = appliedPolicyRevisionB
            intact = false
        else
            appliedRevision = appliedPolicyRevisionA
            intact = false
        end
        appliedPolicyRevisionA = appliedRevision
        appliedPolicyRevisionB = appliedRevision
        if state.policyRevision ~= appliedRevision then
            state.policyRevision = appliedRevision
            intact = false
        end
        if not intact then
            reportTamper('wails-private-state-leak', 'legacy-policy-revision')
        end
        if appliedRevision ~= detectionConfigRevision then
            resetRuntimeState()
            appliedPolicyRevisionA = detectionConfigRevision
            appliedPolicyRevisionB = detectionConfigRevision
            state.policyRevision = detectionConfigRevision
            return true
        end
        return false
    end

    local trustedLegacyLocalGuard = {
        suite = suite,
        states = suite.states,
        menuTextures = suite.menuTextures,
        vmenuTextures = suite.vmenuTextures,
        afkTasks = suite.afkTasks,
        standardWeaponNames = suite.standardWeaponNames,
        standardWeaponDamages = suite.standardWeaponDamages,
        weaponComponentNames = suite.weaponComponentNames,
        extraPickupNames = suite.extraPickupNames,
        enabled = enabled,
        enabledAuthorityA = enabled,
        enabledAuthorityB = enabled,
        enabledAuthorityC = enabled,
        enabledAuthorityD = enabled,
        enabledAuthorityE = enabled,
        waitForGameplayDetection = waitForGameplayDetection,
        commitGameplayDetection = commitGameplayDetection,
        native = native,
        report = report,
        reportAuthorityA = report,
        reportAuthorityB = report,
        reportAuthorityC = report,
        reportAuthorityD = report,
        reportAuthorityE = report,
        hasGrant = hasGrant,
        confirm = confirm,
        resetRuntimeState = resetRuntimeState,
        syncLegacyPolicyRevision = syncLegacyPolicyRevision,
        pedGenerationState = pedGenerationState,
        teleportContinuityState = teleportContinuityState,
        spoofedBulletChallengeState = spoofedBulletChallengeState,
        spoofedBulletChallengeMutation = spoofedBulletChallengeMutation,
        weaponInventoryBaselineLatch = weaponInventoryBaselineLatch,
        strikeLedger = strikeLedger,
        strikeLedgerMutation = strikeLedgerMutation,
        allowedWeaponsAuthority = allowedWeaponsAuthority,
        allowedWeaponsMutation = allowedWeaponsMutation,
        allowedWeaponsBatch = allowedWeaponsBatch,
        textureBaselineAuthority = textureBaselineAuthority,
        textureBaselineMutation = textureBaselineMutation,
        normalizedWeaponHash = normalizedWeaponHash,
        buildWeaponCatalog = buildWeaponCatalog,
        stateBagPayloadExceedsBounds = stateBagPayloadExceedsBounds,
        hasAuthorizedLegacyDevtoolsBrowser = hasAuthorizedLegacyDevtoolsBrowser,
        togglePickupForPlayer = togglePickupForPlayer,
        deleteVehicle = deleteVehicle,
        markEntityAsMission = markEntityAsMission,
        removeWeaponFromPed = removeWeaponFromPed,
        clearLastWeaponDamage = clearLastWeaponDamage,
        setWeaponDamageModifier = setWeaponDamageModifier,
        detachAndDeleteEntity = detachAndDeleteEntity,
    }

    privateInternalApis.LegacyDetectionAuthorityFence = (function(guard)
        local expectedSuite = guard.suite
        local expectedSuiteStates = guard.states
        local expectedSuiteMenuTextures = guard.menuTextures
        local expectedSuiteVmenuTextures = guard.vmenuTextures
        local expectedSuiteAfkTasks = guard.afkTasks
        local expectedSuiteStandardWeaponNames = guard.standardWeaponNames
        local expectedSuiteStandardWeaponDamages = guard.standardWeaponDamages
        local expectedSuiteWeaponComponentNames = guard.weaponComponentNames
        local expectedSuiteExtraPickupNames = guard.extraPickupNames
        local expectedEnabled = guard.enabled
        local expectedWaitForGameplayDetection = guard.waitForGameplayDetection
        local expectedCommitGameplayDetection = guard.commitGameplayDetection
        local expectedNative = guard.native
        local expectedReport = guard.report
        local expectedHasGrant = guard.hasGrant
        local expectedConfirm = guard.confirm
        local expectedResetRuntimeState = guard.resetRuntimeState
        local expectedSyncLegacyPolicyRevision = guard.syncLegacyPolicyRevision
        local expectedPedGenerationState = guard.pedGenerationState
        local expectedTeleportContinuityState = guard.teleportContinuityState
        local expectedSpoofedBulletChallengeState = guard.spoofedBulletChallengeState
        local expectedSpoofedBulletChallengeMutation = guard.spoofedBulletChallengeMutation
        local expectedWeaponInventoryBaselineLatch = guard.weaponInventoryBaselineLatch
        local expectedStrikeLedger = guard.strikeLedger
        local expectedStrikeLedgerMutation = guard.strikeLedgerMutation
        local expectedAllowedWeaponsAuthority = guard.allowedWeaponsAuthority
        local expectedAllowedWeaponsMutation = guard.allowedWeaponsMutation
        local expectedAllowedWeaponsBatch = guard.allowedWeaponsBatch
        local expectedTextureBaselineAuthority = guard.textureBaselineAuthority
        local expectedTextureBaselineMutation = guard.textureBaselineMutation
        local expectedNormalizedWeaponHash = guard.normalizedWeaponHash
        local expectedBuildWeaponCatalog = guard.buildWeaponCatalog
        local expectedStateBagPayloadExceedsBounds = guard.stateBagPayloadExceedsBounds
        local expectedHasAuthorizedLegacyDevtoolsBrowser = guard.hasAuthorizedLegacyDevtoolsBrowser
        local expectedTogglePickupForPlayer = guard.togglePickupForPlayer
        local expectedDeleteVehicle = guard.deleteVehicle
        local expectedMarkEntityAsMission = guard.markEntityAsMission
        local expectedRemoveWeaponFromPed = guard.removeWeaponFromPed
        local expectedClearLastWeaponDamage = guard.clearLastWeaponDamage
        local expectedSetWeaponDamageModifier = guard.setWeaponDamageModifier
        local expectedDetachAndDeleteEntity = guard.detachAndDeleteEntity
        local expectedIsDetectionEnabled = isDetectionEnabled
        local expectedTrustedBanPlayer = trustedBanPlayer
        local constructionIntact = Trusted.type(expectedSuite) == 'table'
            and Trusted.type(expectedSuiteStates) == 'table'
            and Trusted.type(expectedSuiteMenuTextures) == 'table'
            and Trusted.type(expectedSuiteVmenuTextures) == 'table'
            and Trusted.type(expectedSuiteAfkTasks) == 'table'
            and Trusted.type(expectedSuiteStandardWeaponNames) == 'table'
            and Trusted.type(expectedSuiteStandardWeaponDamages) == 'table'
            and Trusted.type(expectedSuiteWeaponComponentNames) == 'table'
            and Trusted.type(expectedSuiteExtraPickupNames) == 'table'
            and Trusted.type(expectedEnabled) == 'function'
            and Trusted.type(expectedWaitForGameplayDetection) == 'function'
            and Trusted.type(expectedCommitGameplayDetection) == 'function'
            and Trusted.type(expectedNative) == 'function'
            and Trusted.type(expectedReport) == 'function'
            and Trusted.type(expectedHasGrant) == 'function'
            and Trusted.type(expectedConfirm) == 'function'
            and Trusted.type(expectedResetRuntimeState) == 'function'
            and Trusted.type(expectedSyncLegacyPolicyRevision) == 'function'
            and Trusted.type(expectedPedGenerationState) == 'function'
            and Trusted.type(expectedTeleportContinuityState) == 'function'
            and Trusted.type(expectedSpoofedBulletChallengeState) == 'function'
            and Trusted.type(expectedSpoofedBulletChallengeMutation) == 'function'
            and Trusted.type(expectedWeaponInventoryBaselineLatch) == 'function'
            and Trusted.type(expectedStrikeLedger) == 'function'
            and Trusted.type(expectedStrikeLedgerMutation) == 'function'
            and Trusted.type(expectedAllowedWeaponsAuthority) == 'function'
            and Trusted.type(expectedAllowedWeaponsMutation) == 'function'
            and Trusted.type(expectedAllowedWeaponsBatch) == 'function'
            and Trusted.type(expectedTextureBaselineAuthority) == 'function'
            and Trusted.type(expectedTextureBaselineMutation) == 'function'
            and Trusted.type(expectedNormalizedWeaponHash) == 'function'
            and Trusted.type(expectedBuildWeaponCatalog) == 'function'
            and Trusted.type(expectedStateBagPayloadExceedsBounds) == 'function'
            and Trusted.type(expectedHasAuthorizedLegacyDevtoolsBrowser) == 'function'
            and Trusted.type(expectedTogglePickupForPlayer) == 'function'
            and Trusted.type(expectedDeleteVehicle) == 'function'
            and Trusted.type(expectedMarkEntityAsMission) == 'function'
            and Trusted.type(expectedRemoveWeaponFromPed) == 'function'
            and Trusted.type(expectedClearLastWeaponDamage) == 'function'
            and Trusted.type(expectedSetWeaponDamageModifier) == 'function'
            and Trusted.type(expectedDetachAndDeleteEntity) == 'function'
            and Trusted.type(expectedIsDetectionEnabled) == 'function'
            and Trusted.type(expectedTrustedBanPlayer) == 'function'

        return function(context) LPH_ATTRIBUTES(PRESET(FAST))
            if constructionIntact
                and suite == expectedSuite
                and Trusted.rawget(expectedSuite, 'states') == expectedSuiteStates
                and Trusted.rawget(expectedSuite, 'menuTextures') == expectedSuiteMenuTextures
                and Trusted.rawget(expectedSuite, 'vmenuTextures') == expectedSuiteVmenuTextures
                and Trusted.rawget(expectedSuite, 'afkTasks') == expectedSuiteAfkTasks
                and Trusted.rawget(expectedSuite, 'standardWeaponNames') == expectedSuiteStandardWeaponNames
                and Trusted.rawget(expectedSuite, 'standardWeaponDamages') == expectedSuiteStandardWeaponDamages
                and Trusted.rawget(expectedSuite, 'weaponComponentNames') == expectedSuiteWeaponComponentNames
                and Trusted.rawget(expectedSuite, 'extraPickupNames') == expectedSuiteExtraPickupNames
                and enabled == expectedEnabled
                and waitForGameplayDetection == expectedWaitForGameplayDetection
                and commitGameplayDetection == expectedCommitGameplayDetection
                and native == expectedNative
                and report == expectedReport
                and hasGrant == expectedHasGrant
                and confirm == expectedConfirm
                and resetRuntimeState == expectedResetRuntimeState
                and syncLegacyPolicyRevision == expectedSyncLegacyPolicyRevision
                and pedGenerationState == expectedPedGenerationState
                and teleportContinuityState == expectedTeleportContinuityState
                and spoofedBulletChallengeState == expectedSpoofedBulletChallengeState
                and spoofedBulletChallengeMutation == expectedSpoofedBulletChallengeMutation
                and weaponInventoryBaselineLatch == expectedWeaponInventoryBaselineLatch
                and strikeLedger == expectedStrikeLedger
                and strikeLedgerMutation == expectedStrikeLedgerMutation
                and allowedWeaponsAuthority == expectedAllowedWeaponsAuthority
                and allowedWeaponsMutation == expectedAllowedWeaponsMutation
                and allowedWeaponsBatch == expectedAllowedWeaponsBatch
                and textureBaselineAuthority == expectedTextureBaselineAuthority
                and textureBaselineMutation == expectedTextureBaselineMutation
                and normalizedWeaponHash == expectedNormalizedWeaponHash
                and buildWeaponCatalog == expectedBuildWeaponCatalog
                and stateBagPayloadExceedsBounds == expectedStateBagPayloadExceedsBounds
                and hasAuthorizedLegacyDevtoolsBrowser == expectedHasAuthorizedLegacyDevtoolsBrowser
                and togglePickupForPlayer == expectedTogglePickupForPlayer
                and deleteVehicle == expectedDeleteVehicle
                and markEntityAsMission == expectedMarkEntityAsMission
                and removeWeaponFromPed == expectedRemoveWeaponFromPed
                and clearLastWeaponDamage == expectedClearLastWeaponDamage
                and setWeaponDamageModifier == expectedSetWeaponDamageModifier
                and detachAndDeleteEntity == expectedDetachAndDeleteEntity
                and isDetectionEnabled == expectedIsDetectionEnabled
                and trustedBanPlayer == expectedTrustedBanPlayer
            then
                return true
            end
            if reportTamper then
                if not constructionIntact then
                    reportTamper('wails-private-state-leak', 'legacy-caller-reader:' .. Trusted.tostring(context))
                end
                if suite ~= expectedSuite then
                    reportTamper('wails-private-state-leak', 'legacy-caller-local:suite')
                end
                if Trusted.rawget(expectedSuite, 'states') ~= expectedSuiteStates then
                    reportTamper('wails-private-state-leak', 'legacy-caller-suite.states')
                end
                if Trusted.rawget(expectedSuite, 'menuTextures') ~= expectedSuiteMenuTextures then
                    reportTamper('wails-private-state-leak', 'legacy-caller-suite.menuTextures')
                end
                if Trusted.rawget(expectedSuite, 'vmenuTextures') ~= expectedSuiteVmenuTextures then
                    reportTamper('wails-private-state-leak', 'legacy-caller-suite.vmenuTextures')
                end
                if Trusted.rawget(expectedSuite, 'afkTasks') ~= expectedSuiteAfkTasks then
                    reportTamper('wails-private-state-leak', 'legacy-caller-suite.afkTasks')
                end
                if Trusted.rawget(expectedSuite, 'standardWeaponNames') ~= expectedSuiteStandardWeaponNames then
                    reportTamper('wails-private-state-leak', 'legacy-caller-suite.standardWeaponNames')
                end
                if Trusted.rawget(expectedSuite, 'standardWeaponDamages') ~= expectedSuiteStandardWeaponDamages then
                    reportTamper('wails-private-state-leak', 'legacy-caller-suite.standardWeaponDamages')
                end
                if Trusted.rawget(expectedSuite, 'weaponComponentNames') ~= expectedSuiteWeaponComponentNames then
                    reportTamper('wails-private-state-leak', 'legacy-caller-suite.weaponComponentNames')
                end
                if Trusted.rawget(expectedSuite, 'extraPickupNames') ~= expectedSuiteExtraPickupNames then
                    reportTamper('wails-private-state-leak', 'legacy-caller-suite.extraPickupNames')
                end
                if enabled ~= expectedEnabled then
                    reportTamper('wails-private-state-leak', 'legacy-caller-local:enabled')
                end
                if waitForGameplayDetection ~= expectedWaitForGameplayDetection then
                    reportTamper('wails-private-state-leak', 'legacy-caller-local:waitForGameplayDetection')
                end
                if commitGameplayDetection ~= expectedCommitGameplayDetection then
                    reportTamper('wails-private-state-leak', 'legacy-caller-local:commitGameplayDetection')
                end
                if native ~= expectedNative then
                    reportTamper('wails-private-state-leak', 'legacy-caller-local:native')
                end
                if report ~= expectedReport then
                    reportTamper('wails-private-state-leak', 'legacy-caller-local:report')
                end
                if hasGrant ~= expectedHasGrant then
                    reportTamper('wails-private-state-leak', 'legacy-caller-local:hasGrant')
                end
                if confirm ~= expectedConfirm then
                    reportTamper('wails-private-state-leak', 'legacy-caller-local:confirm')
                end
                if resetRuntimeState ~= expectedResetRuntimeState then
                    reportTamper('wails-private-state-leak', 'legacy-caller-local:resetRuntimeState')
                end
                if syncLegacyPolicyRevision ~= expectedSyncLegacyPolicyRevision then
                    reportTamper('wails-private-state-leak', 'legacy-caller-local:syncLegacyPolicyRevision')
                end
                if pedGenerationState ~= expectedPedGenerationState then
                    reportTamper('wails-private-state-leak', 'legacy-caller-local:pedGenerationState')
                end
                if teleportContinuityState ~= expectedTeleportContinuityState then
                    reportTamper('wails-private-state-leak', 'legacy-caller-local:teleportContinuityState')
                end
                if spoofedBulletChallengeState ~= expectedSpoofedBulletChallengeState then
                    reportTamper('wails-private-state-leak', 'legacy-caller-local:spoofedBulletChallengeState')
                end
                if spoofedBulletChallengeMutation ~= expectedSpoofedBulletChallengeMutation then
                    reportTamper('wails-private-state-leak', 'legacy-caller-local:spoofedBulletChallengeMutation')
                end
                if weaponInventoryBaselineLatch ~= expectedWeaponInventoryBaselineLatch then
                    reportTamper('wails-private-state-leak', 'legacy-caller-local:weaponInventoryBaselineLatch')
                end
                if strikeLedger ~= expectedStrikeLedger then
                    reportTamper('wails-private-state-leak', 'legacy-caller-local:strikeLedger')
                end
                if strikeLedgerMutation ~= expectedStrikeLedgerMutation then
                    reportTamper('wails-private-state-leak', 'legacy-caller-local:strikeLedgerMutation')
                end
                if allowedWeaponsAuthority ~= expectedAllowedWeaponsAuthority then
                    reportTamper('wails-private-state-leak', 'legacy-caller-local:allowedWeaponsAuthority')
                end
                if allowedWeaponsMutation ~= expectedAllowedWeaponsMutation then
                    reportTamper('wails-private-state-leak', 'legacy-caller-local:allowedWeaponsMutation')
                end
                if allowedWeaponsBatch ~= expectedAllowedWeaponsBatch then
                    reportTamper('wails-private-state-leak', 'legacy-caller-local:allowedWeaponsBatch')
                end
                if textureBaselineAuthority ~= expectedTextureBaselineAuthority then
                    reportTamper('wails-private-state-leak', 'legacy-caller-local:textureBaselineAuthority')
                end
                if textureBaselineMutation ~= expectedTextureBaselineMutation then
                    reportTamper('wails-private-state-leak', 'legacy-caller-local:textureBaselineMutation')
                end
                if normalizedWeaponHash ~= expectedNormalizedWeaponHash then
                    reportTamper('wails-private-state-leak', 'legacy-caller-local:normalizedWeaponHash')
                end
                if buildWeaponCatalog ~= expectedBuildWeaponCatalog then
                    reportTamper('wails-private-state-leak', 'legacy-caller-local:buildWeaponCatalog')
                end
                if stateBagPayloadExceedsBounds ~= expectedStateBagPayloadExceedsBounds then
                    reportTamper('wails-private-state-leak', 'legacy-caller-local:stateBagPayloadExceedsBounds')
                end
                if hasAuthorizedLegacyDevtoolsBrowser ~= expectedHasAuthorizedLegacyDevtoolsBrowser then
                    reportTamper('wails-private-state-leak', 'legacy-caller-local:hasAuthorizedLegacyDevtoolsBrowser')
                end
                if togglePickupForPlayer ~= expectedTogglePickupForPlayer then
                    reportTamper('wails-private-state-leak', 'legacy-caller-local:togglePickupForPlayer')
                end
                if deleteVehicle ~= expectedDeleteVehicle then
                    reportTamper('wails-private-state-leak', 'legacy-caller-local:deleteVehicle')
                end
                if markEntityAsMission ~= expectedMarkEntityAsMission then
                    reportTamper('wails-private-state-leak', 'legacy-caller-local:markEntityAsMission')
                end
                if removeWeaponFromPed ~= expectedRemoveWeaponFromPed then
                    reportTamper('wails-private-state-leak', 'legacy-caller-local:removeWeaponFromPed')
                end
                if clearLastWeaponDamage ~= expectedClearLastWeaponDamage then
                    reportTamper('wails-private-state-leak', 'legacy-caller-local:clearLastWeaponDamage')
                end
                if setWeaponDamageModifier ~= expectedSetWeaponDamageModifier then
                    reportTamper('wails-private-state-leak', 'legacy-caller-local:setWeaponDamageModifier')
                end
                if detachAndDeleteEntity ~= expectedDetachAndDeleteEntity then
                    reportTamper('wails-private-state-leak', 'legacy-caller-local:detachAndDeleteEntity')
                end
                if isDetectionEnabled ~= expectedIsDetectionEnabled then
                    reportTamper('wails-private-state-leak', 'enabled-inline-local')
                end
                if trustedBanPlayer ~= expectedTrustedBanPlayer then
                    reportTamper('wails-private-state-leak', 'report-inline-local')
                end
            end
            return false
        end
    end)(trustedLegacyLocalGuard)
    trustedDebugReferenceBaseline.legacyDetectionAuthorityFence =
        privateInternalApis.LegacyDetectionAuthorityFence
    nativeSnapshot.__wailsLegacyDetectionAuthorityFence =
        privateInternalApis.LegacyDetectionAuthorityFence

    threadRuntime.create(function()
        while true do
            waitForGameplayDetection(
                'legacyLocalGuard', trustedSessionState.sessionAdmittedAt == 0 and 1250 or 5000
            )
            if not verifySecurityCoroutineContext('legacy-local-guard')
                or not clearCurrentDebugHook('legacy-local-guard')
            then
                if reportTamper then reportTamper('legacy-local', 'execution-context') end
            end
            commitGameplayDetection('legacyLocalGuard', true)
        end
    end, 'legacyLocalGuard')

    local resourceCount = native('GetNumResources', 0)
    for index = 0, resourceCount - 1 do
        local resourceName = native('GetResourceByFindIndex', nil, index)
        if resourceName then
            suite.states.knownResources[resourceName] = true
            if Trusted.string.find(Trusted.string.lower(resourceName), 'vmenu', 1, true) then
                for textureIndex = 1, #suite.vmenuTextures do
                    local _, textureStateIntact = textureBaselineAuthority(
                        'allow', suite.states, suite.vmenuTextures[textureIndex], textureBaselineMutation
                    )
                    if textureStateIntact ~= true and reportTamper then
                        reportTamper('wails-private-state-leak', 'texture-baseline-vmenu-bootstrap')
                    end
                end
            end
        end
    end

    for i = 1, #suite.menuTextures do
        local texture = suite.menuTextures[i]
        native('SetStreamedTextureDictAsNoLongerNeeded', nil, texture)
        local textureAllowed, textureStateIntact = textureBaselineAuthority(
            'contains', suite.states, texture
        )
        if textureStateIntact ~= true and reportTamper then
            reportTamper('wails-private-state-leak', 'texture-baseline-bootstrap-read')
        end
        if textureAllowed or native('HasStreamedTextureDictLoaded', false, texture) then
            local _, allowStateIntact = textureBaselineAuthority(
                'allow', suite.states, texture, textureBaselineMutation
            )
            if allowStateIntact ~= true and reportTamper then
                reportTamper('wails-private-state-leak', 'texture-baseline-bootstrap-write')
            end
        end
    end
    local textureBootstrapSealed = textureBaselineAuthority(
        'seal-bootstrap', suite.states, nil, textureBaselineMutation
    )
    if textureBootstrapSealed ~= true and reportTamper then
        reportTamper('wails-private-state-leak', 'texture-baseline-bootstrap-seal')
    end

    internalAddEventHandler('onClientResourceStart', function(resourceName)
        if Trusted.type(resourceName) ~= 'string' then return end
        resetStrike('resource-heartbeat:' .. resourceName)
        trustedSessionState.resourceHeartbeats[resourceName] = nil
        Trusted.ExportOwnership.seen[resourceName] = nil
        local now = native('GetGameTimer', 0)
        local graceRemaining = (trustedSessionState.resourceCatalogGraceUntil - now) % 4294967296
        local catalogGrace = graceRemaining > 0 and graceRemaining < 2147483648
        if enabled('AntiResourceInjection') and trustedSessionState.resourceCatalogReady
            and not catalogGrace and trustedSessionState.expectedResources[resourceName] ~= true
            and not hasGrant('resource')
        then
            confirm(
                'AntiResourceInjection', 'resource-start', 2, 10000,
                'Player tried to use resource injection (V38): ' .. resourceName, 'resource'
            )
        end
        suite.states.knownResources[resourceName] = true
        if Trusted.string.find(Trusted.string.lower(resourceName), 'vmenu', 1, true) then
            for textureIndex = 1, #suite.vmenuTextures do
                local _, textureStateIntact = textureBaselineAuthority(
                    'allow', suite.states, suite.vmenuTextures[textureIndex], textureBaselineMutation
                )
                if textureStateIntact ~= true and reportTamper then
                    reportTamper('wails-private-state-leak', 'texture-baseline-vmenu-start')
                end
            end
        end
    end)

    internalAddEventHandler('onClientResourceStop', function(resourceName)
        if Trusted.type(resourceName) ~= 'string' then return end
        trustedSessionState.resourceHeartbeats[resourceName] = nil
        Trusted.ExportOwnership.seen[resourceName] = nil
        if resourceName == native('GetCurrentResourceName', 'Wails') then
            local state = suite.states
            if state.pickupSuppressionApplied and Trusted.type(state.pickupHashes) == 'table' then
                local playerId = native('PlayerId', -1)
                if playerId >= 0 then
                    for index = 1, #state.pickupHashes do
                        togglePickupForPlayer(playerId, state.pickupHashes[index], true)
                    end
                end
                state.pickupSuppressionApplied = false
            end
            return
        end
        local now = native('GetGameTimer', 0)
        local graceRemaining = (trustedSessionState.resourceCatalogGraceUntil - now) % 4294967296
        local catalogGrace = graceRemaining > 0 and graceRemaining < 2147483648
        if enabled('AntiResourceStop') and trustedSessionState.resourceCatalogReady
            and not catalogGrace and trustedSessionState.expectedResources[resourceName] == true
            and not hasGrant('resource')
        then
            confirm(
                'AntiResourceStop', 'resource-stop:' .. resourceName, 2, 15000,
                'Player tried to stop resource (V39): ' .. resourceName, 'resource'
            )
        end
    end)

    threadRuntime.create(function() LPH_ATTRIBUTES(PRESET(FAST))
        local nextScanAt = 0
        local HEARTBEAT_ROTATION = 3
        local heartbeatPhase = 0
        local INJECTION_BATCH, OWN_EXPORT_BATCH = 25, 5
        local lvSectionOpen = false
        local function lvSection(name) LPH_ATTRIBUTES(PRESET(FAST))
            if lvSectionOpen then
                if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end
                lvSectionOpen = false
            end
            if name ~= nil and Trusted.PROFILER_SCOPES then lvSectionOpen = Trusted.profilerScopeBegin(name) == true end
        end
        while true do
            local scanWaitMs = 1000
            if trustedSessionState.sessionAdmittedAt ~= 0 and trustedSessionState.resourceCatalogReady
                and nextScanAt ~= 0
            then
                local untilScan = (nextScanAt - native('GetGameTimer', 0)) % 4294967296
                scanWaitMs = untilScan < 2147483648
                    and Trusted.math.max(100, Trusted.math.min(5000, untilScan)) or 100
            end
            waitForGameplayDetection('resourceLiveness', scanWaitMs)
            local now = native('GetGameTimer', 0)
            local graceRemaining = 0
            local untilNextScan = (nextScanAt - now) % 4294967296
            if nextScanAt ~= 0 and untilNextScan > 0 and untilNextScan < 2147483648
                or not trustedSessionState.resourceCatalogReady
            then
                goto continueResourceScan
            end
            nextScanAt = (now + Trusted.math.random(8500, 11500)) % 4294967296
            graceRemaining = (trustedSessionState.resourceCatalogGraceUntil - now) % 4294967296
            if graceRemaining > 0 and graceRemaining < 2147483648 then goto continueResourceScan end

            if enabled('AntiResourceInjection') then
                if Trusted.PROFILER_SCOPES then lvSection('liveness:injection') end
                local count = native('GetNumResources', 0)
                local resourceByIndexFn = privatePinnedNative('GetResourceByFindIndex')
                local resourceStateFn = privatePinnedNative('GetResourceState')
                for index = 0, count - 1 do
                    if index > 0 and index % INJECTION_BATCH == 0 then
                        if Trusted.PROFILER_SCOPES_ANY and lvSectionOpen then lvSection(nil) end
                        waitForGameplayDetection('resourceLiveness', 10, true)
                        if Trusted.PROFILER_SCOPES then lvSection('liveness:injection') end
                    end
                    local candidateOk, candidateValue = Trusted.pcall(resourceByIndexFn, index)
                    local candidate = candidateOk and candidateValue or nil
                    local stateOk, stateValue = false, nil
                    if candidate and candidate ~= '_cfx_internal' then
                        stateOk, stateValue = Trusted.pcall(resourceStateFn, candidate)
                    end
                    if candidate and candidate ~= '_cfx_internal'
                        and (stateOk and stateValue or 'missing') == 'started'
                        and trustedSessionState.expectedResources[candidate] ~= true
                    then
                        report('AntiResourceInjection', 'Player tried to use resource injection (V40): ' .. candidate)
                        break
                    end
                end
            end

            if enabled('AntiResourceStop') then
                if Trusted.PROFILER_SCOPES then lvSection('liveness:stop') end
                local checked = 0
                local instrumented = 0
                heartbeatPhase = (heartbeatPhase + 1) % HEARTBEAT_ROTATION
                local resourceStateFn = privatePinnedNative('GetResourceState')
                local resourceMetadataFn = privatePinnedNative('GetResourceMetadata')
                for resourceName in Trusted.pairs(trustedSessionState.expectedResources) do
                    if resourceName ~= '_cfx_internal' then
                        local stateOk, stateValue = Trusted.pcall(resourceStateFn, resourceName)
                        local state = stateOk and stateValue or 'missing'
                        if state ~= 'started' then
                            confirm(
                                'AntiResourceStop', 'resource-stop:' .. resourceName, 2, 15000,
                                'Player tried to stop resource (V41): ' .. resourceName, 'resource'
                            )
                            break
                        end
                        local metadataOk, metadataValue = Trusted.pcall(
                            resourceMetadataFn, resourceName, 'wails_shared_integration', 0
                        )
                        local isInstrumented = (metadataOk and metadataValue or nil) == '6'
                        if isInstrumented then instrumented = instrumented + 1 end
                        if isInstrumented and instrumented % HEARTBEAT_ROTATION == heartbeatPhase then
                            local callOk, alive, heartbeat = Trusted.pcall(function()
                                return nativeSnapshot.exports[resourceName]:WailsIsAlive()
                            end)
                            if callOk and Trusted.type(alive) == 'table' then
                                heartbeat = alive.heartbeat or alive[2]
                                alive = alive.alive ~= nil and alive.alive or alive[1]
                            end
                            local heartbeatFresh = callOk and alive == true
                                and Trusted.type(heartbeat) == 'number'
                                and heartbeat == heartbeat
                                and heartbeat >= 0 and heartbeat <= 4294967295
                                and heartbeat == Trusted.math.floor(heartbeat)
                                and (now - heartbeat) % 4294967296 <= 5000
                            local heartbeatState = trustedSessionState.resourceHeartbeats[resourceName]
                            if Trusted.type(heartbeatState) ~= 'table' then
                                heartbeatState = { armed = false, last = nil }
                                trustedSessionState.resourceHeartbeats[resourceName] = heartbeatState
                            end
                            if heartbeatFresh then
                                if heartbeatState.last ~= nil and heartbeatState.last ~= heartbeat then
                                    heartbeatState.armed = true
                                end
                                heartbeatState.last = heartbeat
                                resetStrike('resource-heartbeat:' .. resourceName)
                            elseif heartbeatState.armed then
                                confirm(
                                    'AntiResourceStop', 'resource-heartbeat:' .. resourceName, 2, 45000,
                                    'Player tried to stop resource (V42): ' .. resourceName, 'resource'
                                )
                                break
                            else
                                resetStrike('resource-heartbeat:' .. resourceName)
                            end
                        end
                        checked = checked + 1
                        if checked % 5 == 0 then
                            if Trusted.PROFILER_SCOPES_ANY and lvSectionOpen then lvSection(nil) end
                            waitForGameplayDetection('resourceLiveness', 10, true)
                            if Trusted.PROFILER_SCOPES then lvSection('liveness:stop') end
                        end
                    end
                end
            end

            do
            local hijackOn, stopOn = enabled('AntiResourceHijack'), enabled('AntiResourceStop')
            if hijackOn or stopOn then
                local ownership = Trusted.ExportOwnership
                local probe = Trusted.ProbeExportHandlers
                if hijackOn then
                    if Trusted.PROFILER_SCOPES then lvSection('liveness:hijackOwn') end
                    local observed = clientDevMode and {} or nil
                    local exportName, found, expected = nil, nil, nil
                    local registrations = Trusted.ExportRegistrations
                    local ownNames = {}
                    for name in Trusted.pairs(registrations) do ownNames[#ownNames + 1] = name end
                    for ownIndex = 1, #ownNames do
                        local name = ownNames[ownIndex]
                        local registered = registrations[name]
                        if registered ~= nil then
                            exportName, found, expected = ownership.judgeOwnOne(name, registered, probe, observed)
                            if exportName ~= nil then break end
                        end
                        if ownIndex % OWN_EXPORT_BATCH == 0 and ownIndex < #ownNames then
                            if Trusted.PROFILER_SCOPES_ANY and lvSectionOpen then lvSection(nil) end
                            waitForGameplayDetection('resourceLiveness', 10, true)
                            if Trusted.PROFILER_SCOPES then lvSection('liveness:hijackOwn') end
                        end
                    end
                    if observed ~= nil then
                        local parts = {}
                        for exportKey, answers in Trusted.pairs(observed) do
                            parts[#parts + 1] = exportKey .. '=' .. Trusted.tostring(answers)
                        end
                        Trusted.devLog('export-owner: ' .. Trusted.table.concat(parts, ' '))
                    end
                    if exportName ~= nil then
                        confirm(
                            'AntiResourceHijack', 'export-owner:' .. exportName, 2, ownership.ownWindowMs,
                            'Player tried to hijack resource (V43)'
                        )
                    end
                end
                if Trusted.PROFILER_SCOPES then lvSection('liveness:exportResources') end
                ownership.phase = (ownership.phase + 1) % ownership.resourceRotation
                local metadataCountFn = privatePinnedNative('GetNumResourceMetadata')
                local metadataValueFn = privatePinnedNative('GetResourceMetadata')
                local stateFn = privatePinnedNative('GetResourceState')
                local ownName = native('GetCurrentResourceName', 'Wails')
                local position, probed = 0, 0
                for resourceName in Trusted.pairs(trustedSessionState.expectedResources) do
                    position = position + 1
                    if position % ownership.resourceRotation == ownership.phase
                        and resourceName ~= '_cfx_internal' and resourceName ~= ownName
                    then
                        local markerOk, marker = Trusted.pcall(
                            metadataValueFn, resourceName, 'wails_shared_integration', 0
                        )
                        if markerOk and (marker == '6' or marker == 'guard') then
                            local verdict, found, declared = ownership.judgeResource(
                                resourceName, probe, metadataCountFn, metadataValueFn
                            )
                            if verdict == 'hijack' and hijackOn then
                                confirm(
                                    'AntiResourceHijack', 'export-owner:' .. resourceName, 2,
                                    ownership.resourceWindowMs,
                                    'Player tried to hijack resource (V170): ' .. resourceName
                                )
                            elseif verdict == 'vanished' and stopOn then
                                local stateOk, stateValue = Trusted.pcall(stateFn, resourceName)
                                if stateOk and stateValue == 'started' then
                                    confirm(
                                        'AntiResourceStop', 'resource-export:' .. resourceName, 2,
                                        ownership.resourceWindowMs,
                                        'Player tried to stop resource (V44): ' .. resourceName,
                                        'resource'
                                    )
                                end
                            end
                            probed = probed + 1
                            if probed % 8 == 0 then
                                if Trusted.PROFILER_SCOPES_ANY and lvSectionOpen then lvSection(nil) end
                                waitForGameplayDetection('resourceLiveness', 10, true)
                                if Trusted.PROFILER_SCOPES then lvSection('liveness:exportResources') end
                            end
                        end
                    end
                end
            end
            end
            ::continueResourceScan::
            if Trusted.PROFILER_SCOPES_ANY and lvSectionOpen then lvSection(nil) end
            commitGameplayDetection('resourceLiveness', true)
        end
    end, 'resourceLiveness')

    local function deleteOwnedDestroyedVehicle(vehicle)
        if trustedSessionState.legacyDetectionPolicy.DeleteVehicleOnDestroy ~= true then return end
        local playerId = native('PlayerId', -1)
        if native('DoesEntityExist', false, vehicle)
            and native('NetworkGetEntityOwner', -2, vehicle) == playerId
            and native('GetVehicleCauseOfDestruction', 0, vehicle) == 539292904
        then
            deleteVehicle(vehicle)
        end
    end

    function suite.silentAimSkip(reason)
        if not clientDevMode then return end
        local diag = suite.states.silentAimDiag
        local now = native('GetGameTimer', 0)
        if diag[reason] ~= nil and (now - diag[reason]) % 4294967296 < 2000 then return end
        diag[reason] = now
        Trusted.devLog('SilentAim skipped a hit: ' .. reason)
    end

    local function handleLegacyGameEvent(eventName, eventData, directShooter)
        if native('GetInvokingResource', nil) ~= nil then return end
        if Trusted.type(eventName) ~= 'string' then return end
        if directShooter ~= nil and directShooter ~= native('PlayerPedId', 0) then return end

        if (eventName == 'CEventNetworkPlayerCollectedAmbientPickup'
                or eventName == 'CEventNetworkPlayerCollectedPortablePickup')
            and Trusted.type(eventData) == 'table'
        then
            local weaponHash = normalizedWeaponHash(eventData[1])
            if weaponHash ~= nil then
                local _, allowedStateIntact = allowedWeaponsAuthority(
                    'allow', suite.states, weaponHash, allowedWeaponsMutation
                )
                if allowedStateIntact ~= true and reportTamper then
                    reportTamper('wails-private-state-leak', 'allowed-weapon-pickup')
                end
            end
            return
        end

        if eventName == 'CEventNetworkVehicleUndrivable' and Trusted.type(eventData) == 'table' then
            deleteOwnedDestroyedVehicle(eventData[1])
            return
        end

        if eventName == 'CEventNetworkPlayerEnteredVehicle' then
            if enabled('AntiTeleportInVehicle') and Trusted.type(eventData) == 'table' then
                Trusted.pcall(function()
                    local state = suite.states
                    local ped = native('PlayerPedId', 0)
                    local playerId = native('PlayerId', -1)
                    local enteringPed = eventData[1]
                    local vehicle = eventData[2]
                    if ped == 0 or (enteringPed ~= ped and enteringPed ~= playerId)
                        or not native('DoesEntityExist', false, vehicle)
                        or native('GetSeatPedIsTryingToEnter', -1, ped) ~= -3
                        or native('GetPedInVehicleSeat', 0, vehicle, -1) ~= 0
                    then
                        return
                    end

                    local now = native('GetGameTimer', 0)
                    local reseat = state.lastVehicle == vehicle
                        or (state.vehicleHijackEntered == vehicle
                            and (now - state.vehicleHijackEnteredAt) % 4294967296 >= 250
                            and (now - state.vehicleHijackEnteredAt) % 4294967296 <= 10000)
                    if state.vehicleHijackEntered ~= vehicle
                        or (now - state.vehicleHijackEnteredAt) % 4294967296 > 10000
                    then
                        state.vehicleHijackEntered = vehicle
                        state.vehicleHijackEnteredAt = now
                    end
                    if reseat then
                        state.lastVehicleHijackEvent = 0
                        return
                    end
                    if (now - state.lastVehicleHijackEvent) % 4294967296 < 100 then
                        if state.vehicleHijackStrikeStarted == 0
                            or (now - state.vehicleHijackStrikeStarted) % 4294967296 > 10000
                        then
                            state.vehicleHijackStrikeStarted = now
                            state.vehicleHijackStrikes = 0
                        end
                        state.vehicleHijackStrikes = state.vehicleHijackStrikes + 1
                        state.lastVehicleHijackEvent = 0
                        if state.vehicleHijackStrikes >= 3 then
                            state.vehicleHijackStrikes = 0
                            state.vehicleHijackStrikeStarted = now
                            report('AntiTeleportInVehicle', 'Player tried to teleport in vehicle (V45)')
                        end
                    else
                        state.lastVehicleHijackEvent = now
                    end
                end)
            end
            return
        end

        if eventName == 'CEventNetworkEntityDamage' then
            if Trusted.type(eventData) ~= 'table' then return end
            local ped = native('PlayerPedId', 0)
            local victim, attacker, weaponHash = eventData[1], eventData[2], eventData[7]
            if ped == 0 or attacker ~= ped or victim == ped
                or Trusted.type(victim) ~= 'number' or Trusted.type(weaponHash) ~= 'number'
            then
                return
            end
            local antiKill = enabled('AntiKill')
            local aimlessHits = enabled('AntiAimlessHits')
            local wallHits = enabled('AntiWallHits')
            local silentAimV2 = enabled('SilentAimV2')
            if not (antiKill or aimlessHits or wallHits or silentAimV2) then return end
            if native('DoesEntityExist', false, victim) ~= true
                or native('IsPedAPlayer', false, victim) ~= true
            then
                return
            end
            if native('GetWeaponDamageType', 0, weaponHash) ~= 3
                or native('IsPedInAnyVehicle', false, ped, false) == true
            then
                return
            end
            if silentAimV2 and not hasGrant('weapon') then
                local target = suite.states.silentAimTarget
                local limits = suite.silentAimV2
                local hitAt = native('GetGameTimer', 0)
                local group = native('GetWeapontypeGroup', 0, weaponHash)
                local shooterCoords = native('GetEntityCoords', nil, ped)
                local victimCoords = native('GetEntityCoords', nil, victim)
                local judged = group ~= native('GetHashKey', 0, 'GROUP_SHOTGUN')
                    and group ~= native('GetHashKey', 0, 'GROUP_THROWN')
                    and group ~= native('GetHashKey', 0, 'GROUP_HEAVY')
                    and group ~= native('GetHashKey', 0, 'GROUP_MELEE')
                    and native('IsPedRagdoll', false, ped) ~= true
                    and native('IsPedDoingDriveby', false, ped) ~= true
                    and shooterCoords ~= nil and victimCoords ~= nil
                    and #(shooterCoords - victimCoords) >= limits.minDistance
                local victimVehicle = judged and native('GetVehiclePedIsIn', 0, victim, false) or 0
                local recentShot, explained = false, false
                if judged then
                    for index = 1, #target.shots do
                        local shot = target.shots[index]
                        if (hitAt - shot.at) % 4294967296 <= limits.shotWindowMs then
                            recentShot = true
                            if shot.entity ~= 0 and (shot.entity == victim or shot.entity == victimVehicle) then
                                explained = true
                            end
                        end
                    end
                end
                if recentShot and not explained then
                    local playerId = native('PlayerId', -1)
                    local aimOk, aiming, aimEntity = Trusted.pcall(
                        privatePinnedNative('GetEntityPlayerIsFreeAimingAt'), playerId
                    )
                    if aimOk and (aiming == true or aiming == 1)
                        and (aimEntity == victim or (victimVehicle ~= 0 and aimEntity == victimVehicle))
                    then
                        explained = true
                    elseif native('IsPlayerTargettingEntity', false, playerId, victim) == true then
                        explained = true
                    end
                end
                if recentShot then
                    local hits = target.hits
                    for index = #hits, 1, -1 do
                        if (hitAt - hits[index].at) % 4294967296 > limits.hitWindowMs then
                            Trusted.table.remove(hits, index)
                        end
                    end
                    hits[#hits + 1] = { at = hitAt, unexplained = not explained }
                    while #hits > limits.hitSamples do Trusted.table.remove(hits, 1) end
                    local unexplained = 0
                    for index = 1, #hits do
                        if hits[index].unexplained then unexplained = unexplained + 1 end
                    end
                    if not explained then
                        Trusted.devLog(Trusted.string.format(
                            'SilentAimV2 hit on a player the crosshair was not on (%d/%d of the last %d hits)',
                            unexplained, limits.unexplainedLimit, #hits
                        ))
                    end
                    if #hits >= limits.hitSamples and unexplained >= limits.unexplainedLimit then
                        target.hits = {}
                        report('SilentAimV2', 'Player tried to use silent aim (V297)')
                    end
                end
            end
            if not (antiKill or aimlessHits or wallHits) then return end
            if aimlessHits then
                local playerId = native('PlayerId', -1)
                if native('IsPlayerFreeAiming', true, playerId) ~= true
                    and native('IsPlayerTargettingAnything', true, playerId) ~= true
                    and native('IsAimCamActive', true) ~= true
                    and native('IsPedShooting', true, ped) ~= true
                then
                    confirm(
                        'AntiAimlessHits', 'client-not-aiming', 3, 10000,
                        'Player tried to land aimless hits (V46)',
                        'weapon'
                    )
                end
            end
            if wallHits and not (Trusted.type(Trusted.IsAntiEspHidden) == 'function'
                and Trusted.IsAntiEspHidden(victim))
            then
                local probe = privatePinnedNative('StartExpensiveSynchronousShapeTestLosProbe')
                local result = privatePinnedNative('GetShapeTestResult')
                local origins, targets = {}, {}
                origins[#origins + 1] = native('GetPedBoneCoords', nil, ped, 31086, 0.0, 0.0, 0.0)
                local weaponObject = native('GetWeaponObjectFromPed', 0, ped, false)
                if weaponObject ~= 0 and native('DoesEntityExist', false, weaponObject) == true then
                    origins[#origins + 1] = native('GetEntityCoords', nil, weaponObject)
                end
                for _, bone in Trusted.ipairs({ 31086, 24818, 11816 }) do
                    targets[#targets + 1] = native('GetPedBoneCoords', nil, victim, bone, 0.0, 0.0, 0.0)
                end
                local blocked = Trusted.type(probe) == 'function' and Trusted.type(result) == 'function'
                    and #origins > 0 and #targets == 3
                for o = 1, #origins do
                    for t = 1, #targets do
                        if not blocked then break end
                        local from, to = origins[o], targets[t]
                        local probeOk, handle = Trusted.pcall(probe, from.x, from.y, from.z, to.x, to.y, to.z, 1, ped, 7)
                        local resultOk, _, hit = false, nil, nil
                        if probeOk and handle then resultOk, _, hit = Trusted.pcall(result, handle) end
                        if not resultOk or not (hit == true or hit == 1) then blocked = false end
                    end
                end
                if blocked then
                    confirm(
                        'AntiWallHits', 'wall-hit', 3, 20000,
                        'Player tried to land wall hits (V47)',
                        'weapon'
                    )
                end
            end
            if not antiKill then return end
            local damageNow = native('GetGameTimer', 0)
            local lastShot = suite.states.lastShotAt or 0
            if lastShot ~= 0 and (damageNow - lastShot) % 4294967296 <= 3000 then return end
            confirm(
                'AntiKill', 'damage-without-shot', 3, 20000,
                'Player tried to kill players (V48)',
                'weapon'
            )
            return
        end

        if eventName == 'CEventGunShotBulletImpact' then
            if not enabled('SilentAim') then return end
            local ped = native('PlayerPedId', 0)
            local state = suite.states.silentAimData
            local now = native('GetGameTimer', 0)
            if ped == 0 or not state.shotFired
                or (now - state.lastShotTime) % 4294967296 >= 50
                or native('GetPedParachuteState', 0, ped) > 0
                or native('GetRenderingCam', -1) ~= -1
                or native('IsPedDeadOrDying', false, ped, true)
                or native('IsPedRagdoll', false, ped)
            then
                state.shotFired = false
                return
            end

            local holdOk, holding, weapon = Trusted.pcall(privatePinnedNative('GetCurrentPedWeapon'), ped, true)
            if not holdOk or holding ~= true and holding ~= 1 or Trusted.type(weapon) ~= 'number' then
                state.shotFired = false
                return
            end
            local impactOk, hasImpact, impact = Trusted.pcall(privatePinnedNative('GetPedLastWeaponImpactCoord'), ped)
            if not impactOk or hasImpact ~= true and hasImpact ~= 1 or not impact then
                state.shotFired = false
                report('SilentAim', 'Player tried to use silent aim (V49)')
                return
            end
            if impact.x == 0.0 and impact.y == 0.0 and impact.z == 0.0 then
                state.shotFired = false
                report('SilentAim', 'Player tried to use silent aim (V50)')
                return
            end

            local peds = native('GetGamePool', {}, 'CPed')
            local victim, victimDistance = nil, 3.0
            if Trusted.type(peds) == 'table' then
                local isPedAPlayerFn = privatePinnedNative('IsPedAPlayer')
                local isEntityDeadFn = privatePinnedNative('IsEntityDead')
                local getEntityCoordsFn = privatePinnedNative('GetEntityCoords')
                for index = 1, #peds do
                    local candidate = peds[index]
                    local isPlayerOk, candidateIsPlayer = false, false
                    if candidate ~= ped then
                        isPlayerOk, candidateIsPlayer = Trusted.pcall(isPedAPlayerFn, candidate)
                    end
                    local isDeadOk, candidateIsDead = false, false
                    if isPlayerOk and candidateIsPlayer then
                        isDeadOk, candidateIsDead = Trusted.pcall(isEntityDeadFn, candidate)
                    end
                    if isPlayerOk and candidateIsPlayer
                        and not (isDeadOk and candidateIsDead)
                    then
                        local coordsOk, coordsValue = Trusted.pcall(getEntityCoordsFn, candidate)
                        local candidateCoords = coordsOk and coordsValue or nil
                        if candidateCoords then
                            local distance = #(impact - candidateCoords)
                            if distance < victimDistance then
                                victim = candidate
                                victimDistance = distance
                            end
                        end
                    end
                end
            end
            if not victim or native('IsPedInAnyVehicle', false, victim, false)
                or not native('HasEntityBeenDamagedByWeapon', false, victim, weapon, 0)
            then
                state.shotFired = false
                suite.silentAimSkip(not victim and 'no player within 3 m of the impact'
                    or 'victim in a vehicle or not damaged by this weapon')
                return
            end
            local damageAt = native('GetTimeOfLastPedWeaponDamage', 0, victim, weapon)
            if Trusted.type(damageAt) ~= 'number'
                or (now - damageAt) % 4294967296 > 50
            then
                state.shotFired = false
                suite.silentAimSkip('victim damage not registered within 50 ms')
                return
            end
            clearLastWeaponDamage(victim)

            local shot = state.shotData
            local shooterCoords = native('GetEntityCoords', nil, ped)
            local victimCoords = native('GetEntityCoords', nil, victim)
            if not shot or not shot.cameraCoords or not shot.cameraDirection or not shooterCoords or not victimCoords then
                state.shotFired = false
                return
            end
            local distanceToVictim = #(shooterCoords - victimCoords)
            if distanceToVictim < 4.0 or distanceToVictim > 250.0 or (shot.mouseVelocity or 0) > 100 then
                state.shotFired = false
                suite.silentAimSkip('distance outside 4-250 m or fast mouse')
                return
            end
            local weaponGroup = native('GetWeapontypeGroup', 0, weapon)
            if weaponGroup == native('GetHashKey', 0, 'GROUP_SHOTGUN')
                or weaponGroup == native('GetHashKey', 0, 'GROUP_SNIPER')
                or weaponGroup == native('GetHashKey', 0, 'GROUP_THROWN')
                or weaponGroup == native('GetHashKey', 0, 'GROUP_HEAVY')
                or weaponGroup == native('GetHashKey', 0, 'GROUP_MELEE')
                or native('GetWeaponDamageType', 0, weapon) ~= 3
            then
                state.shotFired = false
                return
            end

            local impactDistance = #(shot.cameraCoords - impact)
            local expectedX = shot.cameraCoords.x + shot.cameraDirection.x * impactDistance
            local expectedY = shot.cameraCoords.y + shot.cameraDirection.y * impactDistance
            local expectedZ = shot.cameraCoords.z + shot.cameraDirection.z * impactDistance
            local trajectoryX, trajectoryY, trajectoryZ = expectedX - impact.x, expectedY - impact.y, expectedZ - impact.z
            local trajectoryDeviation = Trusted.math.sqrt(
                trajectoryX * trajectoryX + trajectoryY * trajectoryY + trajectoryZ * trajectoryZ
            )
            local screenDeviation = 0
            local screenOk, onScreen, screenX, screenY = Trusted.pcall(
                privatePinnedNative('GetScreenCoordFromWorldCoord'),
                impact.x,
                impact.y,
                impact.z
            )
            if screenOk and (onScreen == true or onScreen == 1) then
                local resolutionOk, width, height = Trusted.pcall(privatePinnedNative('GetActiveScreenResolution'))
                if resolutionOk and Trusted.type(width) == 'number' and Trusted.type(height) == 'number' then
                    local deltaX = screenX * width - width / 2
                    local deltaY = screenY * height - height / 2
                    screenDeviation = Trusted.math.sqrt(deltaX * deltaX + deltaY * deltaY)
                end
            end
            local suspicious = trajectoryDeviation > 2.0 or screenDeviation > 70
            for index = #state.recentHits, 1, -1 do
                if (now - state.recentHits[index].time) % 4294967296 > 30000 then
                    Trusted.table.remove(state.recentHits, index)
                end
            end
            state.recentHits[#state.recentHits + 1] = { time = now, suspicious = suspicious }
            if suspicious then state.totalSuspiciousShots = state.totalSuspiciousShots + 1 end
            local recentSuspicious = 0
            for index = 1, #state.recentHits do
                if state.recentHits[index].suspicious then recentSuspicious = recentSuspicious + 1 end
            end
            local instantTrajectory = trajectoryDeviation > 3.0
            local instantScreen = screenDeviation > 210
            local distanceViolation = distanceToVictim > 30.0
                and trajectoryDeviation > 1.4 and screenDeviation > 49
            if instantTrajectory or instantScreen or recentSuspicious >= 3 or distanceViolation then
                report('SilentAim', 'Player tried to use silent aim (V51)')
            elseif trajectoryDeviation > 0.01 then
                local cameraDeltaX = impact.x - shot.cameraCoords.x
                local cameraDeltaY = impact.y - shot.cameraCoords.y
                local cameraDeltaZ = impact.z - shot.cameraCoords.z
                local cameraMagnitude = Trusted.math.sqrt(
                    cameraDeltaX * cameraDeltaX + cameraDeltaY * cameraDeltaY + cameraDeltaZ * cameraDeltaZ
                )
                if cameraMagnitude > 0.01 then
                    local dot = (cameraDeltaX * shot.cameraDirection.x
                        + cameraDeltaY * shot.cameraDirection.y
                        + cameraDeltaZ * shot.cameraDirection.z) / cameraMagnitude
                    if dot < 0.82 then
                        if shot.bulletNearby == false then
                            report('SilentAim', 'Player tried to use silent aim (V52)')
                        else
                            confirm(
                                'SilentAim', 'silent-aim-dot', 3, 30000,
                                'Player tried to use silent aim (V53)'
                            )
                        end
                    end
                end
            end
            state.shotFired = false
            return
        end

        if eventName ~= 'CEventGunShot' then return end

        local ped = native('PlayerPedId', 0)
        if ped == 0 or native('IsPedDeadOrDying', false, ped, true) then
            suite.states.weaponAmmo = {}
            suite.states.silentAimData.shotFired = false
            return
        end
        local policyChanged = syncLegacyPolicyRevision()
        local currentPed, _, pedStateIntact = pedGenerationState('read', suite.states)
        if pedStateIntact ~= true then
            reportTamper('wails-private-state-leak', 'legacy-ped-generation')
        end
        if policyChanged then
            pedGenerationState('write', suite.states, ped, false)
        elseif currentPed ~= ped then
            suite.states.silentAimData.shotFired = false
            suite.states.silentAimData.shotData = nil
        end
        local gunshotAt = native('GetGameTimer', 0)
        Trusted.ownShotAt = gunshotAt
        local weapon = native('GetSelectedPedWeapon', 0, ped)
        local armedSeenAt = Trusted.ownArmedSeenAt
        local heldOk, _, heldWeapon = Trusted.pcall(privatePinnedNative('GetCurrentPedWeapon'), ped, true)
        if weapon == -1569615261 and directShooter == ped and enabled('AntiIllegalHits')
            and native('IsPedInAnyVehicle', true, ped, false) ~= true
            and native('IsPedDoingDriveby', true, ped) ~= true
            and native('IsPedArmed', true, ped, 7) ~= true
            and heldOk and (heldWeapon == -1569615261 or heldWeapon == 0)
            and not (Trusted.type(armedSeenAt) == 'number' and (gunshotAt - armedSeenAt) % 4294967296 <= 5000)
        then
            confirm(
                'AntiIllegalHits', 'unarmed-gunshot', 3, 10000,
                'Player tried to land illegal hits (V54)',
                'weapon'
            )
        end
        suite.states.lastShotAt = gunshotAt
        if weapon == 0 or weapon == -1569615261 then return end
        Trusted.ownArmedSeenAt = gunshotAt
        if enabled('SilentAimV2') then
            local target = suite.states.silentAimTarget
            local aimOk, aiming, aimEntity = Trusted.pcall(
                privatePinnedNative('GetEntityPlayerIsFreeAimingAt'), native('PlayerId', -1)
            )
            local shots = target.shots
            shots[#shots + 1] = {
                at = gunshotAt,
                entity = aimOk and (aiming == true or aiming == 1) and Trusted.type(aimEntity) == 'number'
                    and aimEntity or 0,
            }
            while #shots > suite.silentAimV2.shotSamples do Trusted.table.remove(shots, 1) end
        end

        local ammo = native('GetAmmoInPedWeapon', -1, ped, weapon)
        local clipCallOk, hasClip, clip = Trusted.pcall(privatePinnedNative('GetAmmoInClip'), ped, weapon)
        clip = clipCallOk and (hasClip == true or hasClip == 1) and Trusted.tonumber(clip) or -1
        local shotAt = native('GetGameTimer', 0)
        if ped == suite.states.lastShotPed and weapon == suite.states.lastShotWeapon
            and ammo == suite.states.lastShotAmmo and clip == suite.states.lastShotClip
            and (shotAt - suite.states.lastShotAt) % 4294967296 <= 25
        then
            return
        end

        local currentOk, holding, currentWeapon = Trusted.pcall(privatePinnedNative('GetCurrentPedWeapon'), ped, true)
        local validAmmoSample = currentOk and (holding == true or holding == 1) and currentWeapon == weapon
            and native('GetWeaponDamageType', 0, weapon) == 3
            and (native('IsPlayerFreeAiming', false, native('PlayerId', -1)) or native('IsAimCamActive', false))
            and not native('IsPedInAnyVehicle', false, ped, false)
            and not native('IsEntityAttached', false, ped)
        local previous = suite.states.weaponAmmo[weapon]
        local infiniteCount, infiniteFirstAt = 1, shotAt
        if validAmmoSample and previous then
            local sampleElapsed = (shotAt - (previous.lastAt or shotAt)) % 4294967296
            local seriesElapsed = (shotAt - (previous.infiniteFirstAt or shotAt)) % 4294967296
            if enabled('InfiniteAmmo') and ammo > 0 and ammo >= previous.ammo
                and not Trusted.installedAmmoHeld(ped, weapon, false)
                and sampleElapsed > 25 and sampleElapsed <= 15000
                and seriesElapsed <= 15000
            then
                infiniteCount = (previous.infiniteCount or 1) + 1
                infiniteFirstAt = previous.infiniteFirstAt or previous.lastAt or shotAt
                if infiniteCount >= 3 then
                    report('InfiniteAmmo', 'Player tried to use infinite ammo (V55): '
                        .. Trusted.tostring(weapon))
                end
            end
            if sampleElapsed < 500
                and enabled('AntiNoReload') and clip >= 0
                and clip == previous.clip and ammo ~= previous.ammo
                and not Trusted.installedAmmoHeld(ped, weapon, true)
            then
                report('AntiNoReload', 'Player tried to use no reload (V56): '
                    .. Trusted.tostring(weapon))
            end
        end
        if validAmmoSample then
            suite.states.weaponAmmo[weapon] = {
                ammo = ammo,
                clip = clip,
                lastAt = shotAt,
                infiniteCount = infiniteCount,
                infiniteFirstAt = infiniteFirstAt,
            }
        end
        suite.states.lastShotAt = shotAt
        suite.states.lastShotPed = ped
        suite.states.lastShotWeapon = weapon
        suite.states.lastShotAmmo = ammo
        suite.states.lastShotClip = clip

        if enabled('SilentAim') and native('GetPedParachuteState', 0, ped) <= 0
            and native('GetRenderingCam', -1) == -1 and currentOk and (holding == true or holding == 1)
            and native('GetWeaponDamageType', 0, currentWeapon) == 3
        then
            local state = suite.states.silentAimData
            local camera = native('GetGameplayCamCoord', nil)
            local rotation = native('GetGameplayCamRot', nil, 2)
            if camera and rotation then
                state.mouseVelocity = 0
                if state.lastCameraRotation then
                    local elapsed = (shotAt - state.lastMovementTime) % 4294967296
                    if elapsed > 0 and elapsed < 500 then
                        local rotationX = rotation.x - state.lastCameraRotation.x
                        local rotationY = rotation.y - state.lastCameraRotation.y
                        local rotationZ = rotation.z - state.lastCameraRotation.z
                        state.mouseVelocity = Trusted.math.sqrt(
                            rotationX * rotationX + rotationY * rotationY + rotationZ * rotationZ
                        ) / (elapsed / 1000)
                    end
                end
                state.lastCameraRotation = rotation
                state.lastMovementTime = shotAt
                local pitch = rotation.x * 0.017453292519943
                local yaw = rotation.z * 0.017453292519943
                local cosine = Trusted.math.abs(Trusted.math.cos(pitch))
                local bulletNearby = nil
                do
                    local shooterCoords = native('GetEntityCoords', nil, ped)
                    if shooterCoords then
                        local bulletOk, bulletFound = Trusted.pcall(
                            privatePinnedNative('IsBulletInArea'),
                            shooterCoords.x, shooterCoords.y, shooterCoords.z, 5.0, true
                        )
                        if bulletOk then
                            if bulletFound == true or bulletFound == 1 then
                                bulletNearby = true
                            elseif bulletFound == false or bulletFound == 0 then
                                bulletNearby = false
                            end
                        end
                    end
                end
                state.shotData = {
                    cameraCoords = camera,
                    cameraDirection = {
                        x = -Trusted.math.sin(yaw) * cosine,
                        y = Trusted.math.cos(yaw) * cosine,
                        z = Trusted.math.sin(pitch),
                    },
                    mouseVelocity = state.mouseVelocity,
                    bulletNearby = bulletNearby,
                }
                state.lastShotTime = shotAt
                state.shotFired = true
            end
        end
    end
    internalAddEventHandler('gameEventTriggered', function(eventName, eventData)
        local canary = suite.states.eventCanary
        if Trusted.type(canary) == 'table' and canary.nonce ~= nil and eventName == canary.name
            and Trusted.type(eventData) == 'table' and eventData[1] == canary.nonce
        then
            canary.received = canary.nonce
            return
        end
        handleLegacyGameEvent(eventName, eventData, nil)
    end)
    internalAddEventHandler('CEventGunShot', function(witnesses, shooter)
        handleLegacyGameEvent('CEventGunShot', witnesses, shooter)
    end)
    internalAddEventHandler('CEventGunShotBulletImpact', function(witnesses, shooter)
        handleLegacyGameEvent('CEventGunShotBulletImpact', witnesses, shooter)
    end)
    internalAddEventHandler('CEventShockingExplosion', function(_, vehicle)
        if native('GetInvokingResource', nil) ~= nil then return end
        deleteOwnedDestroyedVehicle(vehicle)
    end)
    internalAddEventHandler('CEventShockingFire', function(_, vehicle)
        if native('GetInvokingResource', nil) ~= nil then return end
        deleteOwnedDestroyedVehicle(vehicle)
    end)

    Trusted.InstalledInjectionNativeNames = {
        CreateVehicle = true, CreatePed = true, CreatePedInsideVehicle = true, CreateObject = true,
        CreateObjectNoOffset = true, ClonePed = true, AddExplosion = true, AddOwnedExplosion = true,
        ShootSingleBulletBetweenCoords = true, ShootSingleBulletBetweenCoordsIgnoreEntity = true,
        ShootSingleBulletBetweenCoordsIgnoreEntityNew = true, StartScriptFire = true,
        StartEntityFire = true, ApplyDamageToPed = true, GiveWeaponToPed = true,
        GiveDelayedWeaponToPed = true, NetworkExplodeVehicle = true, ExplodeVehicle = true,
        ExplodePedHead = true, TriggerServerEvent = true, TriggerLatentServerEvent = true, TriggerEvent = true,
        NetworkRequestControlOfEntity = true, AttachEntityToEntity = true, AttachEntityToEntityPhysically = true,
        ClearPedTasksImmediately = true, SetEntityVelocity = true, ApplyForceToEntity = true,
        SetVehicleForwardSpeed = true, TaskEnterVehicle = true, DeleteEntity = true,
        NetworkSetInSpectatorMode = true, SetPedToRagdoll = true, SetEntityInvincible = true,
        SetPlayerInvincible = true, SetEntityProofs = true, SetEntityVisible = true,
        GiveWeaponComponentToPed = true,
        SetEntityCoords = true, SetEntityCoordsNoOffset = true, SetPedCoordsKeepVehicle = true,
        SetPedIntoVehicle = true, TaskWarpPedIntoVehicle = true, StartPlayerTeleport = true,
        SetPlayerModel = true, SetEntityHealth = true, ResurrectPed = true, ReviveInjuredPed = true,
        NetworkResurrectLocalPlayer = true,
        SetRunSprintMultiplierForPlayer = true, SetSwimMultiplierForPlayer = true, SetPedMoveRateOverride = true,
        NetworkStartSoloTutorialSession = true, NetworkEndTutorialSession = true,
        SetVehicleNumberPlateText = true, SetDefaultVehicleNumberPlateTextPattern = true, SetEntityAlpha = true,
        ResetEntityAlpha = true, SetPedCanRagdoll = true, SetPedCanRagdollFromPlayerImpact = true,
        SetEntityCanBeDamaged = true, RestorePlayerStamina = true, ResetPlayerStamina = true,
        SetVehicleFixed = true, SetVehicleDeformationFixed = true, SetVehicleEngineHealth = true,
        SetVehicleBodyHealth = true, SetVehiclePetrolTankHealth = true, ModifyVehicleTopSpeed = true,
        SetVehicleEnginePowerMultiplier = true, SetVehicleCheatPowerIncrease = true, SetVehicleGravityAmount = true,
        SetVehicleHandlingFloat = true, AddAmmoToPed = true, AddAmmoToPedByType = true, AddPedAmmo = true,
        RefillAmmoInstantly = true, PedSkipNextReloading = true, SetAmmoInClip = true, SetPedAmmo = true,
        SetPedAmmoByType = true, RemoveWeaponFromPed = true, RemoveAllPedWeapons = true, ClonePedEx = true,
        SetWeaponDamageModifier = true, N_0x4757f00bc6323cfe = true, CreateWeaponObject = true,
        NetworkRegisterEntityAsNetworked = true, StartNetworkedParticleFxLoopedOnEntity = true,
        StartNetworkedParticleFxLoopedOnEntityBone = true, StartNetworkedParticleFxNonLoopedAtCoord = true,
        StartNetworkedParticleFxNonLoopedOnEntity = true, StartNetworkedParticleFxNonLoopedOnEntityBone = true,
        StartNetworkedParticleFxNonLoopedOnPedBone = true, CreateCam = true, CreateCamera = true,
        CreateCamWithParams = true, CreateCameraWithParams = true, DestroyCam = true, DestroyAllCams = true,
        RenderScriptCams = true, NetworkSetInSpectatorModeExtended = true, SetNightvision = true,
        SetSeethrough = true, DisplayOnscreenKeyboard = true, DisplayOnscreenKeyboardWithLongerInitialString = true,
        CreateRuntimeTxd = true, MumbleSetTalkerProximity = true, NetworkSetTalkerProximity = true,
        MumbleSetAudioOutputDistance = true,
        SetVehicleModKit = true, SetVehicleMod = true, ToggleVehicleMod = true, SetVehicleColours = true,
        SetVehicleExtraColours = true, SetVehicleCustomPrimaryColour = true, SetVehicleCustomSecondaryColour = true,
        SetVehicleWindowTint = true, SetVehicleWheelType = true, SetVehicleLivery = true,
        SetVehicleNeonLightEnabled = true, SetVehicleNeonLightsColour = true, SetVehicleXenonLightsColour = true,
        SetVehicleTyreSmokeColor = true,
    }
    Trusted.InstalledInjectionFindings = {
        injected = 'Player tried to use code injection (V154): %s',
        ['forged-file'] = 'Player tried to use code injection (V155): %s',
        ['forged-line'] = 'Player tried to use code injection (V156): %s',
        ['forged-function'] = 'Player tried to use code injection (V157): %s',
        ['forged-callsite'] = 'Player tried to use code injection (V158): %s',
    }
    function Trusted.admitInstalledInjectionReport(invokingResource, allowGuard)
        local markerOk, marker = Trusted.pcall(
            protectedDynamicFunctions.GetResourceMetadata,
            invokingResource,
            'wails_shared_integration',
            0
        )
        local guardMarker = allowGuard == true and marker == 'guard' and invokingResource == 'monitor'
        if not markerOk or marker ~= '6' and not guardMarker then return false end
        local stateOk, resourceState = Trusted.pcall(protectedDynamicFunctions.GetResourceState, invokingResource)
        if not stateOk or resourceState ~= 'started' and resourceState ~= 'starting' then return false end
        local now = privatePinnedNative('GetGameTimer')()
        local buckets = suite.states.injectionReportBuckets
        local bucket = buckets[invokingResource]
        if not bucket or (now - bucket.startedAt) % 4294967296 > 10000 then
            bucket = { startedAt = now, count = 0 }
            buckets[invokingResource] = bucket
        end
        bucket.count = bucket.count + 1
        return bucket.count <= 8
    end
    Trusted.pcall(Trusted.registerInstalledActionExport, 'ReportInstalledInjection', function(nativeName, eventName, finding)
        local invokingResource = protectedDynamicFunctions.GetInvokingResource()
        if Trusted.type(invokingResource) ~= 'string' or invokingResource == '' or invokingResource == 'Wails'
            or Trusted.type(nativeName) ~= 'string'
            or Trusted.InstalledInjectionNativeNames[nativeName] ~= true
            or finding ~= nil and Trusted.InstalledInjectionFindings[finding] == nil
        then
            return false
        end
        local serverEvent = nativeName == 'TriggerServerEvent' or nativeName == 'TriggerLatentServerEvent'
        local localEvent = nativeName == 'TriggerEvent'
        if (serverEvent or localEvent) and (Trusted.type(eventName) ~= 'string' or #eventName < 1 or #eventName > 96
            or Trusted.string.find(eventName, '[%z\r\n]') ~= nil)
        then
            return false
        end
        if not Trusted.admitInstalledInjectionReport(invokingResource, not serverEvent) then return false end

        local runningThread = Trusted.coroutine.running and Trusted.coroutine.running() or nil
        local previousLease = runningThread and Trusted.WailsCoroutines[runningThread] or nil
        if runningThread then Trusted.WailsCoroutines[runningThread] = true end
        local results = Trusted.table.pack(Trusted.pcall(function()
            if serverEvent then
                return report('AntiCodeInjection', Trusted.string.format('Player tried to use code injection (V57): %s / %s', eventName, invokingResource))
            end
            if localEvent then
                return report('AntiCodeInjection', Trusted.string.format('Player tried to use code injection (V58): %s / %s', eventName, invokingResource))
            end
            return report('AntiCodeInjection', Trusted.string.format(
                Trusted.InstalledInjectionFindings[finding or 'injected'],
                invokingResource
            ))
        end))
        if runningThread and previousLease ~= true then Trusted.WailsCoroutines[runningThread] = nil end
        if results[1] ~= true then
            reportScriptError('export:ReportInstalledInjection', results[2])
            return false
        end
        return results[2] == true
    end)

    Trusted.InstalledDropKinds = {
        ['wails-not-ready'] = true, ['local-dispatch-blocked'] = true,
        ['local-trigger-no-caller'] = true, ['server-event-dropped'] = true,
    }
    Trusted.installedDropBudget = { startedAt = nil, count = 0 }
    Trusted.pcall(Trusted.registerInstalledActionExport, 'ReportInstalledDrop', function(kind, eventName, detail)
        local invokingResource = protectedDynamicFunctions.GetInvokingResource()
        if Trusted.type(invokingResource) ~= 'string' or invokingResource == '' or invokingResource == 'Wails'
            or #invokingResource > 64 or Trusted.InstalledDropKinds[kind] ~= true
            or Trusted.type(eventName) ~= 'string' or #eventName < 1 or #eventName > 96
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
        if Trusted.type(detail) ~= 'string' then detail = '' end
        detail = Trusted.string.sub(Trusted.string.gsub(detail, '[%z\r\n]', ' '), 1, 80)
        local now = privatePinnedNative('GetGameTimer')()
        local budget = Trusted.installedDropBudget
        if budget.startedAt == nil or (now - budget.startedAt) % 4294967296 >= 60000 then
            budget.startedAt, budget.count = now, 0
        end
        if budget.count >= 30 then return false end
        budget.count = budget.count + 1

        local runningThread = Trusted.coroutine.running and Trusted.coroutine.running() or nil
        local previousLease = runningThread and Trusted.WailsCoroutines[runningThread] or nil
        if runningThread then Trusted.WailsCoroutines[runningThread] = true end
        local sent = Trusted.pcall(secureSend, 'installed_drop', {
            resource = invokingResource,
            kind = kind,
            event = eventName,
            detail = detail,
        }, 'normal')
        if runningThread and previousLease ~= true then Trusted.WailsCoroutines[runningThread] = nil end
        return sent == true
    end)

    -- BEGIN announced intents
    -- A script acting on another player's ped, or creating a networked entity, is announced to the server
    -- with the resource that did it. The value is the target's server id or the model hash.
    Trusted.AnnouncedIntentNatives = {
        ClearPedTasksImmediately = 'tasks', ClearPedTasks = 'tasks',
        RemoveWeaponFromPed = 'remove-weapon', RemoveAllPedWeapons = 'remove-weapon',
        GiveWeaponToPed = 'give-weapon',
        CreateVehicle = 'vehicle', CreatePed = 'ped', CreatePedInsideVehicle = 'ped',
        CreateObject = 'object', CreateObjectNoOffset = 'object',
    }
    Trusted.AnnouncedCreationKinds = { vehicle = true, ped = true, object = true }
    Trusted.announcedIntentBudget = { startedAt = nil, count = 0 }
    function Trusted.announcedIntentPayload(resource, nativeName, value, now)
        local kind = Trusted.AnnouncedIntentNatives[nativeName]
        if kind == nil or Trusted.type(resource) ~= 'string' or #resource > 64
            or Trusted.type(value) ~= 'number' or value ~= value or value ~= Trusted.math.floor(value)
        then
            return nil
        end
        local payload
        if Trusted.AnnouncedCreationKinds[kind] == true then
            if Trusted.math.abs(value) > 4294967295 then return nil end
            payload = { resource = resource, kind = 'create', entity = kind, model = value % 4294967296 }
        else
            if value < 1 or value > 65535 then return nil end
            payload = { resource = resource, kind = kind, target = value }
        end
        local budget = Trusted.announcedIntentBudget
        if budget.startedAt == nil or (now - budget.startedAt) % 4294967296 >= 10000 then
            budget.startedAt, budget.count = now, 0
        end
        if budget.count >= 12 then return nil end
        budget.count = budget.count + 1
        return payload
    end
    Trusted.pcall(Trusted.registerInstalledActionExport, 'AnnounceInstalledIntent', function(nativeName, value)
        local resource = Trusted.managedObservationResource(nil)
        if resource == nil then return false end
        local payload = Trusted.announcedIntentPayload(resource, nativeName, value, privatePinnedNative('GetGameTimer')())
        if payload == nil then return false end
        local runningThread = Trusted.coroutine.running and Trusted.coroutine.running() or nil
        local previousLease = runningThread and Trusted.WailsCoroutines[runningThread] or nil
        if runningThread then Trusted.WailsCoroutines[runningThread] = true end
        local sent = Trusted.pcall(secureSend, 'installed_intent', payload, 'normal')
        if runningThread and previousLease ~= true then Trusted.WailsCoroutines[runningThread] = nil end
        return sent == true
    end)
    -- END announced intents

    -- BEGIN callsite attestation
    Trusted.CallsiteAttest = { budgetAt = nil, budget = 0, BUDGET = 8, WINDOW_MS = 10000, MAX_ENTRIES = 64 }
    Trusted.pcall(Trusted.registerInstalledActionExport, 'AttestInstalledCallsites', function(batch)
        local A = Trusted.CallsiteAttest
        local resource = Trusted.managedObservationResource(nil)
        if resource == nil or Trusted.type(batch) ~= 'table' or trustedIsEnabledBody('AntiLoadInjection') ~= true then
            return false
        end
        local count = #batch
        if count < 1 or count > A.MAX_ENTRIES then return false end
        local now = privatePinnedNative('GetGameTimer')()
        if A.budgetAt == nil or (now - A.budgetAt) % 4294967296 >= A.WINDOW_MS then A.budgetAt, A.budget = now, 0 end
        if A.budget >= A.BUDGET then return false end
        local entries = {}
        for index = 1, count do
            local item = batch[index]
            if Trusted.type(item) == 'table' then
                local name, path, line, lineDefined, lastDefined, nativeName = item[1], item[2], item[3], item[4], item[5], item[6]
                if Trusted.type(name) == 'string' and #name >= 1 and #name <= 64
                    and Trusted.type(path) == 'string' and #path >= 5 and #path <= 256
                    and Trusted.type(line) == 'number' and Trusted.type(lineDefined) == 'number'
                    and Trusted.type(lastDefined) == 'number'
                    and Trusted.type(nativeName) == 'string' and #nativeName >= 1 and #nativeName <= 64
                then
                    entries[#entries + 1] = { name, path, line, lineDefined, lastDefined, nativeName, item[7] == true }
                end
            end
        end
        if #entries == 0 then return false end
        A.budget = A.budget + 1
        local runningThread = Trusted.coroutine.running and Trusted.coroutine.running() or nil
        local previousLease = runningThread and Trusted.WailsCoroutines[runningThread] or nil
        if runningThread then Trusted.WailsCoroutines[runningThread] = true end
        local sent = Trusted.pcall(secureSend, 'callsite_attest', { entries = entries }, 'bulk')
        if runningThread and previousLease ~= true then Trusted.WailsCoroutines[runningThread] = nil end
        return sent == true
    end)
    -- END callsite attestation

    Trusted.ExecutorApiNames = {
        MachoHookNative = true, MachoUnhookNative = true, MachoInjectResource = true,
        MachoInjectResource2 = true, MachoInjectResource4 = true, MachoInjectResourceRaw = true,
        MachoInjectThread = true, MachoIsolatedInject = true, MachoInjectJavaScript = true,
        MachoResourceStop = true, MachoResourceStart = true, MachoResourceInjectable = true,
        MachoBlockEvent = true, MachoCreateDui = true, MachoSendDuiMessage = true, MachoWebRequest = true,
        MachoLockLogger = true, MachoMenuNotification = true, MachoPremiumWriteMemoryAdress = true,
        Macho9HookNative = true, ambani = true,
    }
    function Trusted.reportFromInstalledExport(exportName, detection, reason)
        local runningThread = Trusted.coroutine.running and Trusted.coroutine.running() or nil
        local previousLease = runningThread and Trusted.WailsCoroutines[runningThread] or nil
        if runningThread then Trusted.WailsCoroutines[runningThread] = true end
        local results = Trusted.table.pack(Trusted.pcall(report, detection, reason))
        if runningThread and previousLease ~= true then Trusted.WailsCoroutines[runningThread] = nil end
        if results[1] ~= true then
            reportScriptError('export:' .. exportName, results[2])
            return false
        end
        return results[2] == true
    end
    Trusted.pcall(Trusted.registerInstalledActionExport, 'ReportInstalledExecutorApi', function(apiName, where)
        local invokingResource = protectedDynamicFunctions.GetInvokingResource()
        if Trusted.type(invokingResource) ~= 'string' or invokingResource == '' or invokingResource == 'Wails'
            or Trusted.type(apiName) ~= 'string' or Trusted.ExecutorApiNames[apiName] ~= true
            or (where ~= 'global' and where ~= 'env')
        then
            return false
        end
        if not Trusted.admitInstalledInjectionReport(invokingResource, true) then return false end
        return Trusted.reportFromInstalledExport('ReportInstalledExecutorApi', 'AntiExecutorApi', Trusted.string.format('Player tried to use executor api (V59): %s', invokingResource))
    end)
    Trusted.pcall(Trusted.registerInstalledActionExport, 'ReportInstalledThreadInjection', function(kind, finding)
        local invokingResource = protectedDynamicFunctions.GetInvokingResource()
        if Trusted.type(invokingResource) ~= 'string' or invokingResource == '' or invokingResource == 'Wails'
            or (kind ~= 'CreateThread' and kind ~= 'SetTimeout')
            or finding ~= nil and Trusted.InstalledInjectionFindings[finding] == nil
        then
            return false
        end
        if not Trusted.admitInstalledInjectionReport(invokingResource, true) then return false end
        local reason = (finding == nil or finding == 'injected')
            and 'Player tried to use thread injection (V159): %s'
            or Trusted.InstalledInjectionFindings[finding]
        return Trusted.reportFromInstalledExport('ReportInstalledThreadInjection', 'AntiThreadInjection', Trusted.string.format(
            reason,
            invokingResource
        ))
    end)

    Trusted.pcall(Trusted.registerInstalledActionExport, 'InstalledGuardState', function()
        return trustedIsEnabledBody('AntiCodeInjection') == true,
            trustedIsEnabledBody('AntiThreadInjection') == true,
            trustedIsEnabledBody('AntiExecutorApi') == true,
            trustedIsEnabledBody('AntiLoadInjection') == true
    end)

    Trusted.InstalledHookFindings = {
        injected = 'Player tried to use code injection (V160): %s',
        ['forged-file'] = 'Player tried to use code injection (V161): %s',
        ['forged-line'] = 'Player tried to use code injection (V162): %s',
        ['forged-function'] = 'Player tried to use code injection (V163): %s',
    }
    Trusted.pcall(Trusted.registerInstalledActionExport, 'ReportInstalledGlobalHook', function(slotName, finding)
        local invokingResource = protectedDynamicFunctions.GetInvokingResource()
        if Trusted.type(invokingResource) ~= 'string' or invokingResource == '' or invokingResource == 'Wails'
            or Trusted.type(slotName) ~= 'string' or #slotName < 1 or #slotName > 64
            or Trusted.string.find(slotName, '^[%a_][%w_]*%.?[%w_]*$') == nil
            or Trusted.type(finding) ~= 'string' or Trusted.InstalledHookFindings[finding] == nil
        then
            return false
        end
        if not Trusted.admitInstalledInjectionReport(invokingResource, true) then return false end
        return Trusted.reportFromInstalledExport('ReportInstalledGlobalHook', 'AntiCodeInjection', Trusted.string.format(
            Trusted.InstalledHookFindings[finding],
            invokingResource
        ))
    end)

    Trusted.pcall(Trusted.registerInstalledActionExport, 'ReportInstalledForeignTrigger', function(eventName, senderResource)
        local invokingResource = protectedDynamicFunctions.GetInvokingResource()
        if Trusted.type(invokingResource) ~= 'string' or invokingResource == '' or invokingResource == 'Wails'
            or Trusted.type(eventName) ~= 'string' or #eventName < 1 or #eventName > 96
            or Trusted.string.find(eventName, '[%z\r\n]') ~= nil
            or Trusted.type(senderResource) ~= 'string' or #senderResource < 1 or #senderResource > 64
            or Trusted.string.find(senderResource, '[%z\r\n]') ~= nil
        then
            return false
        end
        local fromMonitor = senderResource == 'monitor'
        if fromMonitor then
            if Trusted.string.sub(eventName, 1, 5) == 'chat:' or Trusted.string.sub(eventName, 1, 8) == 'freecam:' then
                return false
            end
        else
            local senderOk, senderState = Trusted.pcall(protectedDynamicFunctions.GetResourceState, senderResource)
            if not senderOk or senderState == 'started' or senderState == 'starting' or senderState == 'stopping' then
                return false
            end
        end
        if not Trusted.admitInstalledInjectionReport(invokingResource) then return false end

        local runningThread = Trusted.coroutine.running and Trusted.coroutine.running() or nil
        local previousLease = runningThread and Trusted.WailsCoroutines[runningThread] or nil
        if runningThread then Trusted.WailsCoroutines[runningThread] = true end
        local results = Trusted.table.pack(Trusted.pcall(function()
            if fromMonitor then
                return report('AntiMonitorInjection', Trusted.string.format('Player tried to use monitor injection (V60): %s / %s', eventName, invokingResource))
            end
            return report('AntiCodeInjection', Trusted.string.format('Player tried to use code injection (V61): %s / %s', eventName, senderResource))
        end))
        if runningThread and previousLease ~= true then Trusted.WailsCoroutines[runningThread] = nil end
        if results[1] ~= true then
            reportScriptError('export:ReportInstalledForeignTrigger', results[2])
            return false
        end
        return results[2] == true
    end)

    -- Observation only until these are flipped (owner rule 2026-10-23: new checks start off, never ran on a
    -- FXServer). Flip one after the livetest in TODO.md shows no report for honest play. Not a panel key.
    Trusted.ENFORCE_DYNAMIC_GUARDS = false
    Trusted.ENFORCE_JS_GUARDS = false
    Trusted.ENFORCE_FRESH_TAMPER_COUNT = false
    Trusted.DynamicGuardNames = {
        load = true, loadstring = true, LoadResourceFile = true, WailsExports = true,
        FreezeEntityPosition = true, SetEntityCollision = true, SetPlayerControl = true,
        SetVehicleDoorsLocked = true, SetVehicleDoorsLockedForAllPlayers = true,
        SetNetworkIdCanMigrate = true, NetworkSetEntityInvisibleToNetwork = true,
        SetPlayerWeaponDamageModifier = true, SetPlayerMeleeWeaponDamageModifier = true,
    }
    Trusted.JsGuardKinds = { ['executor-api'] = 'AntiExecutorApi', setTick = 'AntiThreadInjection', setInterval = 'AntiThreadInjection' }
    Trusted.pcall(Trusted.registerInstalledActionExport, 'ReportInstalledDynamicGuard', function(name, finding)
        local invokingResource = protectedDynamicFunctions.GetInvokingResource()
        if Trusted.type(invokingResource) ~= 'string' or invokingResource == '' or invokingResource == 'Wails'
            or Trusted.type(name) ~= 'string' or Trusted.DynamicGuardNames[name] ~= true
            or finding ~= nil and Trusted.InstalledInjectionFindings[finding] == nil
        then
            return false
        end
        local reason = Trusted.string.format(
            Trusted.InstalledInjectionFindings[finding or 'injected'],
            invokingResource
        )
        if Trusted.ENFORCE_DYNAMIC_GUARDS ~= true then
            Trusted.devLog('dynamic guard (observed only): ' .. reason)
            return false
        end
        if not Trusted.admitInstalledInjectionReport(invokingResource) then return false end
        return Trusted.reportFromInstalledExport('ReportInstalledDynamicGuard', 'AntiCodeInjection', reason)
    end)
    Trusted.pcall(Trusted.registerInstalledActionExport, 'ReportInstalledJsGuard', function(kind, name)
        local invokingResource = protectedDynamicFunctions.GetInvokingResource()
        local detection = Trusted.type(kind) == 'string' and Trusted.JsGuardKinds[kind] or nil
        if Trusted.type(invokingResource) ~= 'string' or invokingResource == '' or invokingResource == 'Wails'
            or detection == nil
            or kind == 'executor-api' and (Trusted.type(name) ~= 'string' or Trusted.ExecutorApiNames[name] ~= true)
        then
            return false
        end
        local reason
        if kind == 'executor-api' then
            reason = Trusted.string.format('Player tried to use executor api (V164): %s', invokingResource)
        else
            reason = Trusted.string.format('Player tried to use thread injection (V165): %s', invokingResource)
        end
        if Trusted.ENFORCE_JS_GUARDS ~= true then
            Trusted.devLog('js guard (observed only): ' .. reason)
            return false
        end
        if not Trusted.admitInstalledInjectionReport(invokingResource) then return false end
        return Trusted.reportFromInstalledExport('ReportInstalledJsGuard', detection, reason)
    end)

    Trusted.TxAdminClientEvents = {
        'txcl:setPlayerMode', 'txcl:heal', 'txcl:tpToCoords', 'txcl:tpToWaypoint',
        'txcl:vehicle:fix', 'txcl:vehicle:boost', 'txcl:spectate:start', 'txcl:seatInVehicle',
        'txcl:clearArea', 'txcl:setAdmin', 'txcl:showPlayerIDs', 'txcl:vehicle:spawn:redm',
    }
    for index = 1, #Trusted.TxAdminClientEvents do
        local eventName = Trusted.TxAdminClientEvents[index]
        internalRegisterNetEvent(eventName)
        internalAddEventHandler(eventName, function(detail)
            local invoker = native('GetInvokingResource', nil)
            if Trusted.rawget(globalEnvironment, 'source') == 65535 and (invoker == nil or invoker == false) then
                return
            end
            local detailText = Trusted.type(detail) == 'string' and #detail <= 24
                and Trusted.string.find(detail, '^[%w_%-]+$') ~= nil and detail or Trusted.type(detail)
            local invokerText = Trusted.type(invoker) == 'string' and #invoker <= 64
                and Trusted.string.find(invoker, '[%z\r\n]') == nil and invoker or 'unknown'
            report('AntiTxAdminSpoof', Trusted.string.format('Player tried to use tx admin spoof (V62): %s', eventName))
        end, false, true)
    end

    local addStateBagChangeHandler = privatePinnedNative('AddStateBagChangeHandler')
    if Trusted.type(addStateBagChangeHandler) == 'function' then
        Trusted.pcall(addStateBagChangeHandler, 'lib:progressProps', '', function(bagName, _key, value, _reserved, replicated)
            local runningThread = Trusted.coroutine.running and Trusted.coroutine.running() or nil
            local previousLease = runningThread and Trusted.WailsCoroutines[runningThread] or nil
            if runningThread then Trusted.WailsCoroutines[runningThread] = true end
            local results = Trusted.table.pack(Trusted.pcall(function()
                if not enabled('StateBagCrashPayload') or replicated ~= true
                    or Trusted.type(value) ~= 'table' then return end
                local sourcePlayer = native('GetPlayerFromStateBagName', -1, bagName)
                if sourcePlayer ~= native('PlayerId', -2) then return end
                if not stateBagPayloadExceedsBounds(value) then return end
                report(
                    'StateBagCrashPayload',
                    'Player tried to send state bag crash payload (V63)'
                )
            end))
            if runningThread and previousLease ~= true then Trusted.WailsCoroutines[runningThread] = nil end
            if results[1] ~= true then
                reportScriptError('statebag:lib:progressProps', results[2])
                return
            end
            return Trusted.table.unpack(results, 2, results.n)
        end)
    end

    threadRuntime.create(function()
        if Trusted.type(addStateBagChangeHandler) ~= 'function' then return end
        local serverId = 0
        for _ = 1, 1200 do
            local candidate = native('GetPlayerServerId', 0, native('PlayerId', -2))
            if Trusted.type(candidate) == 'number' and candidate > 0 then
                serverId = candidate
                break
            end
            Trusted.Citizen.Wait(1000)
        end
        if serverId <= 0 then return end
        Trusted.pcall(addStateBagChangeHandler, nil, 'player:' .. Trusted.tostring(serverId), function(bagName, _key, value, _reserved, replicated)
            if replicated ~= true or Trusted.type(value) ~= 'table' then return end
            local runningThread = Trusted.coroutine.running and Trusted.coroutine.running() or nil
            local previousLease = runningThread and Trusted.WailsCoroutines[runningThread] or nil
            if runningThread then Trusted.WailsCoroutines[runningThread] = true end
            local results = Trusted.table.pack(Trusted.pcall(function()
                if not enabled('StateBagCrashPayload') then return end
                local carriesReference = Trusted.rawget(value, '__cfx_functionReference') ~= nil
                if not carriesReference then
                    local key, child = nil, nil
                    for _ = 1, 8 do
                        key, child = Trusted.next(value, key)
                        if key == nil then break end
                        if Trusted.type(child) == 'table' and Trusted.rawget(child, '__cfx_functionReference') ~= nil then
                            carriesReference = true
                            break
                        end
                    end
                end
                if not carriesReference then return end
                if native('GetPlayerFromStateBagName', -1, bagName) ~= native('PlayerId', -2) then return end
                report('StateBagCrashPayload', 'Player tried to send state bag crash payload (V64)')
            end))
            if runningThread and previousLease ~= true then Trusted.WailsCoroutines[runningThread] = nil end
            if results[1] ~= true then
                reportScriptError('statebag:own-function-reference', results[2])
                return
            end
            return Trusted.table.unpack(results, 2, results.n)
        end)
    end)

    local function isRappelVehicle(vehicle)
        if Trusted.type(vehicle) ~= 'number' or vehicle == 0
            or not native('DoesEntityExist', false, vehicle)
        then
            return false
        end
        if native('GetVehicleClass', -1, vehicle) == 15 then return true end
        local model = native('GetEntityModel', 0, vehicle)
        return model == native('GetHashKey', 0, 'blimp')
            or model == native('GetHashKey', 0, 'blimp2')
            or model == native('GetHashKey', 0, 'blimp3')
    end

    local function isNearbyRappelVehicle(ped, vehicle)
        if not isRappelVehicle(vehicle) then return false end
        local pedCoords = native('GetEntityCoords', nil, ped)
        local vehicleCoords = native('GetEntityCoords', nil, vehicle)
        return pedCoords ~= nil and vehicleCoords ~= nil
            and #(pedCoords - vehicleCoords) <= 200.0
    end

    local function clearInvalidRappelTask(ped)
        local clearTasks = privatePinnedNative('ClearPedTasksImmediately')
        if Trusted.type(clearTasks) ~= 'function' then return false end
        clearTasks(ped)
        return true
    end

    threadRuntime.create(function()
        local observedPed = 0
        local invalidSamples = 0
        local invalidSince = 0
        local reportLatched = false
        local function crasherCycle(antiPlayerCrasherActive)
            if not antiPlayerCrasherActive then
                observedPed = 0
                invalidSamples = 0
                invalidSince = 0
                reportLatched = false
                return
            end

            local ped = native('PlayerPedId', 0)
            if ped == 0 or not native('DoesEntityExist', false, ped)
                or native('IsPedDeadOrDying', false, ped, true)
            then
                observedPed = ped
                invalidSamples = 0
                invalidSince = 0
                reportLatched = false
                return
            end
            if observedPed ~= ped then
                observedPed = ped
                invalidSamples = 0
                invalidSince = 0
                reportLatched = false
            end

            local taskActive = native('GetIsTaskActive', false, ped, 67)
            if not taskActive then
                invalidSamples = 0
                invalidSince = 0
                reportLatched = false
                return
            end

            local currentVehicle = native('IsPedInAnyVehicle', false, ped, false)
                and native('GetVehiclePedIsIn', 0, ped, false) or 0
            local validContext = isRappelVehicle(currentVehicle)
            if not validContext and currentVehicle == 0 then
                validContext = isNearbyRappelVehicle(
                    ped,
                    native('GetVehiclePedIsIn', 0, ped, true)
                )
            end
            if validContext then
                invalidSamples = 0
                invalidSince = 0
                reportLatched = false
                return
            end

            local now = native('GetGameTimer', 0)
            if invalidSamples == 0
                or (now - invalidSince) % 4294967296 > 6000
            then
                invalidSamples = 1
                invalidSince = now
            else
                invalidSamples = invalidSamples + 1
            end
            if reportLatched or invalidSamples < 3
                or (now - invalidSince) % 4294967296 < 100
            then
                return
            end

            clearInvalidRappelTask(ped)
            reportLatched = report(
                'AntiPlayerCrasher',
                'Player tried to use player crasher (V65)'
            ) == true
        end
        while true do
            waitForGameplayDetection('antiPlayerCrasher', Trusted.math.random(950, 1050))
            local antiPlayerCrasherActive = enabled('AntiPlayerCrasher')
            local cycleOk, cycleError = Trusted.pcall(crasherCycle, antiPlayerCrasherActive)
            commitGameplayDetection('antiPlayerCrasher', cycleOk, cycleError)
            if not antiPlayerCrasherActive then Trusted.Citizen.Wait(920) end
        end
    end, 'antiPlayerCrasher')

    threadRuntime.create(function()
        local modifiersApplied = false
        local rammed = 0
        local runOver = 0
        while true do
            waitForGameplayDetection(
                'executorSampler',
                trustedSessionState.sessionAdmittedAt == 0 and 1000 or Trusted.math.random(4900, 5100)
            )
            local active = trustedSessionState.legacyDetectionPolicy.NoCarKill == true
            if rammed == 0 then rammed = native('GetHashKey', 0, 'WEAPON_RAMMED_BY_CAR') end
            if runOver == 0 then runOver = native('GetHashKey', 0, 'WEAPON_RUN_OVER_BY_CAR') end
            if active then
                if rammed ~= 0 then setWeaponDamageModifier(rammed, 0.0) end
                if runOver ~= 0 then setWeaponDamageModifier(runOver, 0.0) end
                modifiersApplied = true
            elseif modifiersApplied then
                if rammed ~= 0 then setWeaponDamageModifier(rammed, 1.0) end
                if runOver ~= 0 then setWeaponDamageModifier(runOver, 1.0) end
                modifiersApplied = false
            end
            commitGameplayDetection('executorSampler', true)
            if not active then Trusted.Citizen.Wait(9000) end
        end
    end, 'executorSampler')

    privateInternalApis.LegacyDetectionAuthorityFence = (function(
        baseFence, expectedGameEvent, expectedDestroyedVehicle
    )
        local constructionIntact = Trusted.type(baseFence) == 'function'
            and Trusted.type(expectedGameEvent) == 'function'
            and Trusted.type(expectedDestroyedVehicle) == 'function'
        return function(context) LPH_ATTRIBUTES(PRESET(FAST))
            if constructionIntact
                and handleLegacyGameEvent == expectedGameEvent
                and deleteOwnedDestroyedVehicle == expectedDestroyedVehicle
            then
                return baseFence(context)
            end
            if reportTamper then
                if not constructionIntact then
                    reportTamper('wails-private-state-leak', 'late-legacy-majority:base')
                end
                if handleLegacyGameEvent ~= expectedGameEvent then
                    reportTamper('wails-private-state-leak', 'late-legacy-local:handleLegacyGameEvent')
                end
                if deleteOwnedDestroyedVehicle ~= expectedDestroyedVehicle then
                    reportTamper('wails-private-state-leak', 'late-legacy-local:deleteOwnedDestroyedVehicle')
                end
            end
            return false
        end
    end)(
        Trusted.rawget(privateInternalApis, 'LegacyDetectionAuthorityFence'),
        handleLegacyGameEvent,
        deleteOwnedDestroyedVehicle
    )
    trustedDebugReferenceBaseline.legacyDetectionAuthorityFence =
        privateInternalApis.LegacyDetectionAuthorityFence
    nativeSnapshot.__wailsLegacyDetectionAuthorityFence =
        privateInternalApis.LegacyDetectionAuthorityFence


    threadRuntime.create(function() LPH_ATTRIBUTES(PRESET(FAST))
        local weaponOwnershipContext
        local vehicleModificationContext
        local soloSessionContext
        local WEAPON_PREFETCH_SLICE = 40
        local function weaponPrefetchSlice(job, count, hasFn, clipFn) LPH_ATTRIBUTES(PRESET(FAST))
            local catalog, owned, ped, safePcall = job.catalog, job.owned, job.ped, Trusted.pcall
            local last = Trusted.math.min(job.next + count - 1, #catalog)
            for index = job.next, last do
                local hash = catalog[index].hash
                if hash ~= -1569615261 then
                    local ok, owns = safePcall(hasFn, ped, hash, false)
                    owns = ok and (owns == true or owns == 1)
                    if not owns then
                        local clipOk, hasClip = safePcall(clipFn, ped, hash)
                        owns = clipOk and (hasClip == true or hasClip == 1)
                    end
                    owned[hash] = owns
                end
            end
            job.next = last + 1
            return job.next > #catalog
        end
        local legacySectionOpen = false
        local function legacySection(name) LPH_ATTRIBUTES(PRESET(FAST))
            if Trusted.PROFILER_SCOPES then Trusted.stallSection(name) end
            if legacySectionOpen then
                if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end
                legacySectionOpen = false
            end
            if name ~= nil then
                if Trusted.PROFILER_SCOPES then legacySectionOpen = Trusted.profilerScopeBegin(name) == true end
            end
        end
        local SLOTS = Trusted.GAMEPLAY_SLOTS
        local slotClock = Trusted.newSlotClock(SLOTS.legacyMovement)
        local sliceSnapshot = {}
        local guarded = Trusted.pcall
        local SR = {}
        for _, name in Trusted.ipairs({
            'PlayerPedId', 'IsPedDeadOrDying', 'IsPlayerSwitchInProgress', 'IsCutscenePlaying', 'IsScreenFadedOut',
            'IsScreenFadingIn', 'IsPedInAnyVehicle', 'GetVehiclePedIsIn', 'GetGameTimer',
        }) do
            SR[name] = privatePinnedNative(name)
        end
        local nextWeaponOwnershipContext, nextVehicleModificationContext, nextSoloSessionContext
        local weaponPrefetch
        local function sliceReady(needsNow) LPH_ATTRIBUTES(PRESET(FAST))
            local pedOk, currentPed = guarded(SR.PlayerPedId)
            if not pedOk then currentPed = 0 end
            if currentPed == 0 or currentPed ~= sliceSnapshot.ped then return false end
            local deadOk, deadNow = guarded(SR.IsPedDeadOrDying, currentPed, true)
            if not deadOk then deadNow = false end
            if (deadNow == true) ~= sliceSnapshot.dead then return false end
            if sliceSnapshot.nativeTrigger ~= true then
                local switchOk, switching = guarded(SR.IsPlayerSwitchInProgress)
                if switchOk and switching == true then return false end
                local cutsceneOk, cutscene = guarded(SR.IsCutscenePlaying)
                if cutsceneOk and cutscene == true then return false end
                local fadedOk, faded = guarded(SR.IsScreenFadedOut)
                if fadedOk and faded == true then return false end
                local fadingOk, fading = guarded(SR.IsScreenFadingIn)
                if fadingOk and fading == true then return false end
            end
            local carOk, inCar = guarded(SR.IsPedInAnyVehicle, currentPed, false)
            local inVehicle = carOk and not not inCar
            sliceSnapshot.inVehicle = inVehicle
            local vehicle = 0
            if inVehicle then
                local vehicleOk, found = guarded(SR.GetVehiclePedIsIn, currentPed, false)
                vehicle = vehicleOk and found or 0
            end
            sliceSnapshot.vehicle = vehicle
            if needsNow then
                local timerOk, now = guarded(SR.GetGameTimer)
                sliceSnapshot.now = timerOk and now or 0
            end
            return true
        end
        local function sliceMovement() LPH_ATTRIBUTES(PRESET(FAST))
                    if Trusted.PROFILER_SCOPES then legacySection('legacy:setup') end
                    local state = suite.states
                    syncLegacyPolicyRevision()
                    local ped = native('PlayerPedId', 0)
                    local playerId = native('PlayerId', -1)
                    if ped == 0 or playerId < 0 or not native('DoesEntityExist', false, ped) then
                        return
                    end

                    local dead = native('IsPedDeadOrDying', false, ped, true) == true
                    local previousPed, previousDead, pedStateIntact = pedGenerationState('read', state)
                    if pedStateIntact ~= true then
                        reportTamper('wails-private-state-leak', 'legacy-ped-generation')
                    end
                    if previousPed ~= ped or previousDead ~= dead then
                        local previousModel = state.lastModel
                        local nextModel = native('GetEntityModel', 0, ped)
                        local aliveReplacement = previousPed ~= 0 and previousPed ~= ped
                            and previousDead ~= true and dead ~= true
                        local resurrected = previousPed ~= 0 and previousDead == true and dead ~= true
                        local preserveSecurityEvidence = previousPed ~= 0
                        local modelTransition = enabled('AntiPedModelChange')
                            and aliveReplacement
                            and Trusted.type(previousModel) == 'number' and previousModel ~= 0
                            and Trusted.type(nextModel) == 'number' and nextModel ~= 0
                            and previousModel ~= nextModel
                        resetRuntimeState(preserveSecurityEvidence)
                        pedGenerationState('write', state, ped, dead)
                        state.lastHealth = native('GetEntityHealth', 0, ped)
                        state.lastModel = nextModel
                        if previousPed == 0 then
                            teleportContinuityState(
                                'grace',
                                state,
                                (native('GetGameTimer', 0) + 5000) % 4294967296
                            )
                        end
                        if modelTransition then
                            state.pendingModelTransition = {
                                from = previousModel,
                                to = nextModel,
                                ped = ped,
                                observedAt = native('GetGameTimer', 0),
                            }
                        end
                        if not aliveReplacement and not resurrected then return end
                    end
                    local coords = native('GetEntityCoords', nil, ped)
                    local speed = native('GetEntitySpeed', 0, ped)

                    do
                    local pedOrDeathChanged = previousPed ~= ped or previousDead ~= dead
                    local nativeTrigger = native('IsPlayerSwitchInProgress', false) == true
                        or native('IsCutscenePlaying', false) == true
                        or native('IsScreenFadedOut', false) == true
                        or native('IsScreenFadingIn', false) == true
                    sliceSnapshot.nativeTrigger = nativeTrigger
                    local settleClock = native('GetGameTimer', 0)
                    if not nativeTrigger then
                        state.settleNativeSince = nil
                    elseif state.settleNativeSince == nil then
                        state.settleNativeSince = settleClock
                    end
                    local nativeWithinCap = nativeTrigger
                        and (settleClock - state.settleNativeSince) % 4294967296 <= 60000
                    if pedOrDeathChanged or nativeWithinCap then
                        if previousPed ~= ped then
                            state.settleFromPedChange = true
                        elseif state.transitionSettleUntil == 0 then
                            state.settleFromPedChange = false
                        end
                        state.transitionSettleUntil = (native('GetGameTimer', 0) + 8000) % 4294967296
                    end
                    end
                    local transitionSettling = false
                    if state.transitionSettleUntil ~= 0 then
                        local remaining = (state.transitionSettleUntil - native('GetGameTimer', 0)) % 4294967296
                        if remaining > 0 and remaining < 2147483648 then
                            transitionSettling = true
                        else
                            state.transitionSettleUntil = 0
                            state.settleFromPedChange = false
                        end
                    end

                    local inVehicle = not not native('IsPedInAnyVehicle', false, ped, false)

                    local vehicle = inVehicle and native('GetVehiclePedIsIn', 0, ped, false) or 0
                    local vehicleSpeed = vehicle ~= 0 and native('GetEntitySpeed', 0.0, vehicle) or 0.0

                    do
                        local entryNow = native('GetGameTimer', 0)
                        if enabled('AntiTeleportInVehicle') and not hasGrant('movement')
                            and inVehicle and not state.wasInVehicleSample and vehicle ~= 0
                            and state.lastOnFootCoords
                            and Trusted.type(state.lastOnFootAt) == 'number'
                        then
                            local elapsed = (entryNow - state.lastOnFootAt) % 4294967296
                            local airborne = native('GetPedParachuteState', 0, ped) > 0
                                or native('IsPedFalling', false, ped) == true
                            if elapsed > 0 and elapsed <= 5000 and not airborne then
                                local walked = #(native('GetEntityCoords', nil, vehicle) - state.lastOnFootCoords)
                                local reachable = Trusted.math.max(30.0, elapsed / 1000.0 * 12.0)
                                if walked > reachable then
                                    confirm(
                                        'AntiTeleportInVehicle', 'vehicle-entry-distance', 2, 15000,
                                        'Player tried to teleport in vehicle (V66)',
                                        'movement'
                                    )
                                end
                            end
                        end
                        if not inVehicle then
                            state.lastOnFootCoords = coords
                            state.lastOnFootAt = entryNow
                        end
                        state.wasInVehicleSample = inVehicle
                    end

                    local attachedTo = native('GetEntityAttachedTo', 0, ped)
                    local attachedToPlayer = attachedTo ~= 0 and native('IsPedAPlayer', false, attachedTo)
                    local movementNow = readClientTimer()
                    local teleportState, teleportStateIntact = teleportContinuityState('read', state)
                    if teleportStateIntact ~= true then
                        reportTamper('wails-private-state-leak', 'teleport-continuity')
                    end
                    local teleportGraceRemaining = (teleportState.grace - movementNow) % 4294967296
                    local teleportGraceActive = teleportState.grace ~= 0
                        and teleportGraceRemaining > 0 and teleportGraceRemaining < 2147483648
                    local coordsType = Trusted.type(coords)
                    local coordinatesFinite = (coordsType == 'vector3' or coordsType == 'table')
                        and Trusted.type(coords.x) == 'number' and coords.x == coords.x
                        and Trusted.type(coords.y) == 'number' and coords.y == coords.y
                        and Trusted.type(coords.z) == 'number' and coords.z == coords.z
                        and Trusted.math.abs(coords.x) < Trusted.math.huge
                        and Trusted.math.abs(coords.y) < Trusted.math.huge
                        and Trusted.math.abs(coords.z) < Trusted.math.huge
                    local movementAuthorized = teleportGraceActive
                    local pedSpeedFinite = Trusted.type(speed) == 'number' and speed == speed
                        and Trusted.math.abs(speed) < Trusted.math.huge
                    local vehicleSpeedFinite = Trusted.type(vehicleSpeed) == 'number' and vehicleSpeed == vehicleSpeed
                        and Trusted.math.abs(vehicleSpeed) < Trusted.math.huge
                    local movementSpeed = pedSpeedFinite and Trusted.math.abs(speed) or 0.0
                    if inVehicle and vehicleSpeedFinite then
                        movementSpeed = Trusted.math.max(movementSpeed, Trusted.math.abs(vehicleSpeed))
                    end
                    if Trusted.PROFILER_SCOPES then legacySection('legacy:movement') end
                    if coordinatesFinite and not dead then
                        local currentCoords = { x = coords.x, y = coords.y, z = coords.z }
                        if movementAuthorized then
                            teleportContinuityState('write', state, {
                                valid = false,
                                x = currentCoords.x,
                                y = currentCoords.y,
                                z = currentCoords.z,
                                at = movementNow,
                                speed = movementSpeed,
                                grace = teleportState.grace,
                            })
                        else
                            local previousFinite = Trusted.type(teleportState.x) == 'number'
                                and teleportState.x == teleportState.x
                                and Trusted.type(teleportState.y) == 'number'
                                and teleportState.y == teleportState.y
                                and Trusted.type(teleportState.z) == 'number'
                                and teleportState.z == teleportState.z
                            local announced = Trusted.installedMovementRebase(coords, movementNow, ped, 'teleport',
                                previousFinite and teleportState or nil)
                            if teleportState.valid and previousFinite and not announced then
                                local elapsedMs = (movementNow - teleportState.at) % 4294967296
                                local dx = currentCoords.x - teleportState.x
                                local dy = currentCoords.y - teleportState.y
                                local dz = currentCoords.z - teleportState.z
                                local distance = Trusted.math.sqrt(dx * dx + dy * dy + dz * dz)
                                local previousSpeed = Trusted.type(teleportState.speed) == 'number'
                                    and Trusted.math.abs(teleportState.speed) or 0.0
                                local observedSpeed = Trusted.math.max(movementSpeed, previousSpeed)
                                local maximumTrustedSpeed = inVehicle and 120.0 or 30.0
                                observedSpeed = Trusted.math.min(observedSpeed, maximumTrustedSpeed)
                                local envelopeElapsedMs = Trusted.math.min(elapsedMs, 4500)
                                local allowedDistance = Trusted.math.max(
                                    50.0,
                                    observedSpeed * (envelopeElapsedMs / 1000.0) + 20.0
                                )
                                if distance > allowedDistance then
                                    report('Teleport', 'Player tried to teleport (V67)')
                                end
                            end
                            teleportContinuityState('write', state, {
                                valid = true,
                                x = currentCoords.x,
                                y = currentCoords.y,
                                z = currentCoords.z,
                                at = movementNow,
                                speed = movementSpeed,
                                grace = teleportState.grace,
                            })
                        end
                    end
                    state.teleportInVehicle = inVehicle == true

                    local speedNow = native('GetGameTimer', 0)
                    if Trusted.PROFILER_SCOPES then legacySection('legacy:speedHack') end
                    if enabled('SpeedHack') and (state.speedNextCheckAt == 0
                        or (speedNow - state.speedNextCheckAt) % 4294967296 < 2147483648)
                    then
                        state.speedNextCheckAt = (speedNow + 1000) % 4294967296
                        local climbing = native('IsPedClimbing', false, ped)
                        local validSpeedState = (
                            not inVehicle and not native('IsPedOnVehicle', false, ped)
                            and not native('IsPedRunningRagdollTask', false, ped)
                            and not attachedToPlayer and native('IsPlayerFreeForAmbientTask', false, playerId)
                            and not native('IsPlayerUnderground', false)
                            and not native('IsPedJumpingOutOfVehicle', false, ped)
                            and not native('IsPedRunningMeleeTask', false, ped)
                            and not native('IsPedDiving', false, ped)
                            and not native('GetPedConfigFlag', false, ped, 148, true)
                            and not native('GetPedConfigFlag', false, ped, 147, true)
                            and native('GetPedType', 0, ped) ~= 28
                            and not native('NetworkIsInSpectatorMode', false)
                        ) or climbing
                        if validSpeedState and not hasGrant('movement')
                            and not Trusted.installedStateHeld('velocity', ped, nil, nil, speedNow)
                        then
                            local maxSpeed, action = 9.5, 'Default'
                            if native('IsEntityInAir', false, ped) then
                                if native('IsPedFalling', false, ped)
                                    or native('IsPedInParachuteFreeFall', false, ped)
                                    or native('GetPedParachuteState', 0, ped) > 0
                                then
                                    maxSpeed, action = 60.0, 'Falling'
                                end
                            elseif native('IsPedSwimmingUnderWater', false, ped) or native('IsPedSwimming', false, ped) then
                                maxSpeed, action = 18.0, 'Swimming'
                            elseif native('IsPedSprinting', false, ped) then
                                action = 'Sprinting'
                            elseif climbing then
                                action = 'Climbing'
                            end
                            if speed > maxSpeed then
                                confirm(
                                    'SpeedHack', 'speed-hack:' .. action, 3, 12000,
                                    'Player tried to use speed hack (V68)',
                                    'movement'
                                )
                            end
                        end
                    elseif not enabled('SpeedHack') then
                        state.speedNextCheckAt = 0
                        resetStrike('speed-hack:Default')
                        resetStrike('speed-hack:Sprinting')
                        resetStrike('speed-hack:Swimming')
                        resetStrike('speed-hack:Falling')
                        resetStrike('speed-hack:Climbing')
                    end

                    local freecamNow = native('GetGameTimer', 0)
                    if Trusted.PROFILER_SCOPES then legacySection('legacy:freeCam') end
                    if enabled('AntiFreeCam') and (state.freecamNextCheckAt == 0
                        or (freecamNow - state.freecamNextCheckAt) % 4294967296 < 2147483648)
                    then
                        state.freecamNextCheckAt = (freecamNow + 2250) % 4294967296
                        local renderingCam = native('GetRenderingCam', -1)
                        local camera = native('GetFinalRenderedCamCoord', nil)
                        local distanceFromCam = camera and #(camera - coords) or 0.0
                        local head = native('GetPedBoneCoords', nil, ped, 31086, 0.0, 0.0, 0.0)
                        local screenCallOk, _, screenX, screenY = false, false, 0.0, 0.0
                        if head then
                            screenCallOk, _, screenX, screenY = Trusted.pcall(
                                privatePinnedNative('GetScreenCoordFromWorldCoord'), head.x, head.y, head.z
                            )
                        end
                        local hasScreenCoord = screenCallOk and Trusted.type(screenX) == 'number'
                            and Trusted.type(screenY) == 'number'
                        local onScreen = native('IsEntityOnScreen', false, ped)
                        local occluded = native('IsEntityOccluded', false, ped)
                        local viewModeContext = native('GetCamActiveViewModeContext', -1)
                        local isCamFoot = viewModeContext == 0
                        local isCamVehicle = viewModeContext == 1 or viewModeContext == 2
                        local isFirstPersonCam = native('GetFollowPedCamViewMode', -1) == 4
                        local distanceIsLegit = distanceFromCam <= ((isCamVehicle or inVehicle) and 50.0 or 25.0)
                        local attachedTo = native('GetEntityAttachedTo', 0, ped)
                        local attachedToPlayer = attachedTo ~= 0 and native('IsPedAPlayer', false, attachedTo)
                        local camRotation = native('GetFinalRenderedCamRot', nil, 2)
                        local previousRotation = state.freecamLastRotation
                        local sameRotation = camRotation and previousRotation
                            and camRotation.x == previousRotation.x and camRotation.y == previousRotation.y
                            and camRotation.z == previousRotation.z
                        local whitelistedCamera = renderingCam ~= -1 and Trusted.IsWhitelistedFreeCamera(renderingCam)
                        if whitelistedCamera then
                            resetStrike('freecam-rendering-camera')
                            resetStrike('freecam-occluded-foot')
                            resetStrike('freecam-occluded')
                            resetStrike('freecam-distance-fov')
                        end
                        local installerCamera = not whitelistedCamera and renderingCam ~= -1
                            and Trusted.IsInstalledRenderingCamera(renderingCam)
                        if installerCamera then resetStrike('freecam-rendering-camera') end
                        local common = not whitelistedCamera and not hasGrant('camera') and not dead
                            and not transitionSettling
                            and not native('NetworkIsInSpectatorMode', true)
                            and not native('IsPlayerSwitchInProgress', true)
                            and not Trusted.foreignNuiFocusExcuses()
                            and not native('IsCutscenePlaying', true)

                        if common and hasScreenCoord and screenX == 0 and screenY == 0
                            and onScreen and occluded
                        then
                            report('AntiFreeCam', 'Player tried to use free cam (V69)')
                        elseif common and renderingCam ~= -1
                            and not installerCamera
                            and not distanceIsLegit
                            and not native('IsCinematicCamRendering', true)
                            and not native('IsCinematicIdleCamRendering', true)
                            and trustedSessionState.sessionAdmittedAt ~= 0
                            and (freecamNow - trustedSessionState.sessionAdmittedAt) % 4294967296 >= 30000
                        then
                            confirm(
                                'AntiFreeCam', 'freecam-rendering-camera', 2, 9000,
                                'Player tried to use free cam (V70)', 'camera'
                            )
                        elseif common and renderingCam == -1 and not onScreen
                            and not native('IsCinematicIdleCamRendering', true)
                            and native('IsCinematicCamRendering', false)
                            and (isCamFoot or not distanceIsLegit)
                            and not native('IsCinematicCamInputActive', true)
                            and (isCamFoot or (isCamVehicle and not isFirstPersonCam))
                        then
                            report('AntiFreeCam', 'Player tried to use free cam (V71)')
                        elseif common and renderingCam == -1 and distanceIsLegit
                            and native('IsGameplayCamRendering', false)
                            and not native('IsCinematicCamRendering', true)
                            and not native('IsCinematicCamInputActive', true)
                            and not native('IsCinematicIdleCamRendering', true)
                            and not native('IsPlayerCamControlDisabled', true)
                            and not native('IsFirstPersonAimCamActive', true)
                            and isCamFoot and native('GetFollowPedCamViewMode', -1) == 1
                            and native('IsFollowPedCamActive', false)
                            and hasScreenCoord and screenX == -1.0 and screenY == -1.0
                            and onScreen and occluded and not native('IsCamInterpolating', true, renderingCam)
                            and native('GetPedMovementClipset', 0, ped) ~= native('GetHashKey', 0, 'move_ped_crouched')
                            and not native('IsEntityPositionFrozen', true, ped)
                            and sameRotation and native('IsPlayerFreeForAmbientTask', false, playerId)
                        then
                            confirm(
                                'AntiFreeCam', 'freecam-occluded-foot', 2, 9000,
                                'Player tried to use free cam (V72)', 'camera'
                            )
                        elseif common and renderingCam == -1
                            and ((hasScreenCoord and screenX == -1.0 and screenY == -1.0) or occluded)
                            and not onScreen and not native('IsCinematicIdleCamRendering', true)
                            and not native('IsCinematicCamRendering', true) and distanceIsLegit
                            and not isFirstPersonCam
                            and (not inVehicle or native('GetVehicleClass', 99, native('GetVehiclePedIsIn', 0, ped, false)) < 10)
                            and not native('IsCamInterpolating', true, renderingCam)
                            and native('IsPlayerFreeForAmbientTask', false, playerId)
                            and native('GetPedMovementClipset', 0, ped) ~= native('GetHashKey', 0, 'move_ped_crouched')
                            and not attachedToPlayer and not native('IsEntityAttached', true, ped)
                            and native('GetEntityAlpha', 255, ped) == 255
                        then
                            confirm(
                                'AntiFreeCam', 'freecam-occluded', 2, 9000,
                                'Player tried to use free cam (V73)', 'camera'
                            )
                        elseif common
                            and renderingCam == -1 and viewModeContext <= 2
                            and not native('IsCinematicCamRendering', true)
                            and not native('IsCinematicIdleCamRendering', true)
                            and not native('IsPedFalling', true, ped)
                            and native('GetGameplayCamFov', 0.0) >= 50.0
                            and native('GetGameplayCamFov', 0.0) <= 52.0
                            and not distanceIsLegit and not native('IsPedOnVehicle', true, ped)
                            and not native('IsPedInParachuteFreeFall', true, ped)
                            and native('GetVehiclePedIsEntering', 0, ped) == 0
                            and not native('IsPedJumpingOutOfVehicle', true, ped)
                            and not native('IsEntityAttached', true, ped) and not attachedToPlayer
                        then
                            confirm(
                                'AntiFreeCam', 'freecam-distance-fov', 2, 9000,
                                'Player tried to use free cam (V74)', 'camera'
                            )
                        end
                        state.freecamLastRotation = not whitelistedCamera and camRotation or nil
                    elseif not enabled('AntiFreeCam') then
                        state.freecamNextCheckAt = 0
                        state.freecamLastRotation = nil
                        resetStrike('freecam-rendering-camera')
                        resetStrike('freecam-occluded-foot')
                        resetStrike('freecam-occluded')
                        resetStrike('freecam-distance-fov')
                    end
                    sliceSnapshot.state, sliceSnapshot.ped, sliceSnapshot.playerId = state, ped, playerId
                    sliceSnapshot.dead, sliceSnapshot.previousPed = dead, previousPed
                    sliceSnapshot.transitionSettling = transitionSettling
            return true
        end
        local function slicePed() LPH_ATTRIBUTES(PRESET(FAST))
                    local state, ped, playerId, dead = sliceSnapshot.state, sliceSnapshot.ped, sliceSnapshot.playerId, sliceSnapshot.dead
                    local transitionSettling, inVehicle = sliceSnapshot.transitionSettling, sliceSnapshot.inVehicle
                    local detectionNow = sliceSnapshot.now
                    if Trusted.PROFILER_SCOPES then legacySection('legacy:invisible') end
                    if enabled('Invisible') and (state.invisibleNextCheckAt == 0
                        or (detectionNow - state.invisibleNextCheckAt) % 4294967296 < 2147483648)
                    then
                        state.invisibleNextCheckAt = (detectionNow + (state.invisibleNextCheckAt == 0 and 13000 or 10000)) % 4294967296
                        local invisible = not native('IsEntityVisibleToScript', true, ped)
                            or not native('IsEntityVisible', true, ped)
                            or native('GetEntityAlpha', 255, ped) < 180
                        local menuFocused = Trusted.foreignNuiFocusExcuses()
                        local sceneHeld = invisible and not menuFocused and not transitionSettling
                            and (native('IsEntityPositionFrozen', false, ped)
                                or native('IsPlayerCamControlDisabled', false, playerId)
                                or Trusted.installedStateHeld('visibility', ped)
                                or Trusted.installedStateHeld('alpha', ped))
                        if menuFocused or transitionSettling or sceneHeld then
                            resetStrike('invisible')
                        elseif invisible and not hasGrant('appearance') and not dead
                            and not native('IsEntityAttached', false, ped)
                        then
                            confirm(
                                'Invisible', 'invisible', 2, 15000,
                                'Player tried to use invisible (V75)', 'appearance'
                            )
                        end
                    elseif not enabled('Invisible') then
                        state.invisibleNextCheckAt = 0
                        resetStrike('invisible')
                    end

                    if Trusted.PROFILER_SCOPES then legacySection('legacy:invincible') end
                    if enabled('AntiInvincible') and (state.protectionNextCheckAt == 0
                        or (detectionNow - state.protectionNextCheckAt) % 4294967296 < 2147483648)
                    then
                        state.protectionNextCheckAt = (detectionNow + 2250) % 4294967296
                        local invincibleMenuFocused = Trusted.foreignNuiFocusExcuses()
                        local invincibleStateValid = not hasGrant('protection') and not dead
                            and not native('IsEntityPositionFrozen', false, ped)
                            and not native('IsPlayerCamControlDisabled', false, playerId)
                            and not native('IsPedRunningRagdollTask', false, ped)
                        local heldInvincible, heldUndamageable = false, false
                        for _, holder in Trusted.pairs(trustedSessionState.installedProtectionHolders) do
                            if holder.ped == nil or holder.ped == ped then
                                if holder.group == 'invincible' then heldInvincible = true end
                                heldUndamageable = true
                            end
                        end
                        if invincibleMenuFocused or transitionSettling then
                            resetStrike('invincible-flag')
                            resetStrike('invincible-damageable')
                        elseif invincibleStateValid then
                            if heldInvincible then
                                resetStrike('invincible-flag')
                            elseif native('GetPlayerInvincible', false, playerId)
                                or native('GetPlayerInvincible_2', false, playerId)
                            then
                                confirm('AntiInvincible', 'invincible-flag', 2, 10000,
                                    'Player tried to use invincible (V76)', 'protection')
                            end
                            if heldUndamageable then
                                resetStrike('invincible-damageable')
                            elseif not native('GetEntityCanBeDamaged', true, ped) then
                                confirm('AntiInvincible', 'invincible-damageable', 2, 10000,
                                    'Player tried to use invincible (V77)', 'protection')
                            end
                            if native('GetPedConfigFlag', false, ped, 6, true) then
                                report('AntiInvincible', 'Player tried to use invincible (V78)')
                            end
                        end
                    elseif not enabled('AntiInvincible') then
                        state.protectionNextCheckAt = 0
                        resetStrike('invincible-flag')
                        resetStrike('invincible-damageable')
                    end

                    if Trusted.PROFILER_SCOPES then legacySection('legacy:health') end
                    if enabled('AntiOverrideHealthStats') and not hasGrant('protection') and not dead then
                        local health = native('GetEntityHealth', 0, ped)
                        local maxHealth = native('GetEntityMaxHealth', 0, ped)
                        local armour = native('GetPedArmour', 0, ped)
                        if (health > 200 or maxHealth > 200) and not Trusted.installedStateHeld('max-health', ped)
                            or armour > 100 and not Trusted.installedStateHeld('max-armour')
                        then
                            report('AntiOverrideHealthStats', 'Player tried to override health stats (V79)')
                        end
                    end

                    if enabled('AntiInfiniteRefill') and not hasGrant('protection') and not dead then
                        local health = native('GetEntityHealth', 0, ped)
                        if state.lastHealth and health - state.lastHealth >= 40 then
                            confirm(
                                'AntiInfiniteRefill', 'health-refill', 2, 8000,
                                Trusted.string.format('Player tried to use infinite refill (V80): %d', health - state.lastHealth),
                                'protection'
                            )
                        end
                        state.lastHealth = health
                    else
                        state.lastHealth = native('GetEntityHealth', 0, ped)
                    end

                    if enabled('AntiInfiniteRefill') and not hasGrant('protection') and not dead then
                        local armourValue = native('GetPedArmour', 0, ped)
                        if Trusted.type(armourValue) == 'number'
                            and Trusted.type(state.lastArmourValue) == 'number'
                            and armourValue - state.lastArmourValue >= 40
                            and not Trusted.installedStateHeld('armour', ped, nil, nil, detectionNow)
                        then
                            confirm(
                                'AntiInfiniteRefill', 'armour-refill', 2, 8000,
                                'Player tried to use infinite refill (V81)',
                                'protection'
                            )
                        end
                        state.lastArmourValue =
                            Trusted.type(armourValue) == 'number' and armourValue or nil
                    else
                        state.lastArmourValue = native('GetPedArmour', 0, ped)
                    end

                    if enabled('AntiAmmoGive') and not hasGrant('weapon') and not dead then
                        local currentWeapon = native('GetSelectedPedWeapon', 0, ped)
                        local ammoTotal = native('GetAmmoInPedWeapon', -1, ped, currentWeapon)
                        local previousAmmo = state.lastAmmoTotal
                        if Trusted.type(ammoTotal) == 'number' and ammoTotal >= 0
                            and Trusted.type(previousAmmo) == 'table'
                            and previousAmmo.weapon == currentWeapon
                            and Trusted.type(previousAmmo.total) == 'number'
                            and ammoTotal - previousAmmo.total >= 60
                        then
                            confirm(
                                'AntiAmmoGive', 'ammo-given', 2, 10000,
                                'Player tried to give ammo (V82)',
                                'weapon'
                            )
                        end
                        state.lastAmmoTotal = Trusted.type(ammoTotal) == 'number'
                            and { weapon = currentWeapon, total = ammoTotal } or nil
                    else
                        state.lastAmmoTotal = nil
                    end

                    if Trusted.PROFILER_SCOPES then legacySection('legacy:animation') end
                    if enabled('ForcedAnimationBlock') and not dead then
                        local blacklist = trustedSessionState.legacyDetectionPolicy.BlackListedAnimations
                        if Trusted.type(blacklist) == 'table' then
                            local isPlayingAnim = privatePinnedNative('IsEntityPlayingAnim')
                            if isPlayingAnim then
                                for index = 1, #blacklist do
                                    local entry = blacklist[index]
                                    if Trusted.type(entry) == 'string' then
                                        local separator = Trusted.string.find(entry, '|', 1, true)
                                        local dictionary = separator and Trusted.string.sub(entry, 1, separator - 1)
                                        local clip = separator and Trusted.string.sub(entry, separator + 1)
                                        if dictionary and clip and #dictionary > 0 and #clip > 0 then
                                            local ok, playing = Trusted.pcall(isPlayingAnim, ped, dictionary, clip, 3)
                                            if ok and playing == true then
                                                native('ClearPedTasks', nil, ped)
                                                Trusted.devLog(Trusted.string.format(
                                                    'ForcedAnimationBlock cleared blacklisted animation %s', entry
                                                ))
                                                break
                                            end
                                        end
                                    end
                                end
                            end
                        end
                    end


                    if Trusted.PROFILER_SCOPES then legacySection('legacy:combatProofs') end
                    if enabled('AntiNoCombatDamages') and (state.combatProofNextCheckAt == 0
                        or (detectionNow - state.combatProofNextCheckAt) % 4294967296 < 2147483648)
                    then
                        state.combatProofNextCheckAt = (detectionNow + 2250) % 4294967296
                    if not hasGrant('protection') and not dead and not Trusted.installedCombatProofsHeld(ped) then
                        local callOk, nativeOk, bulletProof, _, _, _, meleeProof =
                            Trusted.pcall(privatePinnedNative('GetEntityProofs'), ped)
                        local proofReadOk = callOk and (nativeOk == true or nativeOk == 1)
                        local proofed = proofReadOk and (bulletProof == true or bulletProof == 1
                            or meleeProof == true or meleeProof == 1)
                        if proofed then
                            confirm('AntiNoCombatDamages', 'combat-proofs', 3, 9000,
                                'Player tried to use no combat damages (V83)')
                        else
                            resetStrike('combat-proofs')
                        end
                    else
                        resetStrike('combat-proofs')
                    end
                    elseif not enabled('AntiNoCombatDamages') then
                        state.combatProofNextCheckAt = 0
                    end

                    if enabled('AntiNoRagdoll') and (state.ragdollNextCheckAt == 0
                        or (detectionNow - state.ragdollNextCheckAt) % 4294967296 < 2147483648)
                    then
                        state.ragdollNextCheckAt = (detectionNow + 5000) % 4294967296
                    if not hasGrant('appearance') and not dead and not inVehicle
                        and not transitionSettling
                        and native('IsPlayerFreeForAmbientTask', false, playerId)
                        and not native('IsPedJumpingOutOfVehicle', false, ped)
                        and not native('IsPedJacking', false, ped)
                        and not native('IsPedRunningRagdollTask', false, ped)
                        and not native('IsEntityPositionFrozen', false, ped)
                        and native('IsPlayerControlOn', true, playerId)
                        and not native('IsEntityAttached', false, ped)
                        and not Trusted.installedStateHeld('ragdoll', ped)
                    then
                        if not native('CanPedRagdoll', true, ped) then
                            confirm('AntiNoRagdoll', 'no-ragdoll', 2, 15000,
                                'Player tried to use no ragdoll (V84)')
                        end
                    end
                    elseif not enabled('AntiNoRagdoll') then
                        state.ragdollNextCheckAt = 0
                        resetStrike('no-ragdoll')
                    end

                    if Trusted.PROFILER_SCOPES then legacySection('legacy:spectateJumpStamina') end
                    if enabled('AntiSpectate') and not hasGrant('camera')
                        and not Trusted.installedStateHeld('spectator')
                    then
                        state.spectate = native('NetworkIsInSpectatorMode', false)
                            and (state.spectate + 1) or 0
                    else
                        state.spectate = 0
                    end
                    if state.spectate >= 3 then report('AntiSpectate', 'Player tried to spectate (V85)') end

                    if enabled('AntiSuperJump') and not hasGrant('movement')
                        and native('IsPedDoingBeastJump', false, ped)
                        and not Trusted.installedStateHeld('superjump', nil, nil, nil, detectionNow)
                    then
                        report('AntiSuperJump', 'Player tried to use super jump (V86)')
                    end

                    if enabled('AntiInfiniteStamina') and not hasGrant('stamina')
                        and not Trusted.recentStamp(trustedSessionState.installedStaminaActionAt, detectionNow, 5000)
                        and native('IsPedSprinting', false, ped)
                    then
                        local stamina = native('GetPlayerSprintStaminaRemaining', 0, playerId)
                        state.stamina = stamina >= 99.5 and (state.stamina + 1) or 0
                    else
                        state.stamina = 0
                    end
                    if state.stamina >= 6 then report('AntiInfiniteStamina', 'Player tried to use infinite stamina (V87)') end

                    if Trusted.PROFILER_SCOPES then legacySection('legacy:pedChecks') end
                    if enabled('AntiNightVisions') and (state.nightVisionNextCheckAt == 0
                        or (detectionNow - state.nightVisionNextCheckAt) % 4294967296 < 2147483648)
                    then
                        state.nightVisionNextCheckAt = (detectionNow + (state.nightVisionNextCheckAt == 0 and 11500 or 10000)) % 4294967296
                    if not hasGrant('camera')
                        and not native('IsPedInAnyHeli', false, ped)
                        and native('IsGameplayCamRendering', true)
                    then
                        local active = (native('GetUsingnightvision', false) and not Trusted.installedStateHeld('nightvision'))
                            or (native('GetUsingseethrough', false) and not Trusted.installedStateHeld('seethrough'))
                        if active then
                            report('AntiNightVisions', 'Player tried to use night visions (V88)')
                        end
                    end
                    elseif not enabled('AntiNightVisions') then
                        state.nightVisionNextCheckAt = 0
                    end

                    if enabled('AntiPedModelChange') and (state.pedModelNextCheckAt == 0
                        or (detectionNow - state.pedModelNextCheckAt) % 4294967296 < 2147483648)
                    then
                        state.pedModelNextCheckAt = (detectionNow + 2250) % 4294967296
                        local model = native('GetEntityModel', 0, ped)
                        local pendingTransition = state.pendingModelTransition
                        if pendingTransition then
                            local transitionAge = (detectionNow - pendingTransition.observedAt) % 4294967296
                            local transitionStillValid = transitionAge <= 5000
                                and pendingTransition.ped == ped and pendingTransition.to == model
                                and not dead and native('HasModelLoaded', false, model)
                            if transitionAge < 500 then
                            elseif transitionStillValid then
                                if report('AntiPedModelChange', 'Player tried to change ped model (V89)') then
                                    state.pendingModelTransition = nil
                                end
                            else
                                state.pendingModelTransition = nil
                            end
                        end
                        if state.lastModel and state.lastModel ~= 0 and model ~= 0
                            and model ~= state.lastModel and not hasGrant('appearance')
                            and native('HasModelLoaded', false, model)
                        then
                            report('AntiPedModelChange', 'Player tried to change ped model (V90)')
                        end
                        state.lastModel = model
                        state.modelMismatch = 0
                    elseif not enabled('AntiPedModelChange') then
                        state.pedModelNextCheckAt = 0
                        state.lastModel = native('GetEntityModel', 0, ped)
                        state.modelMismatch = 0
                        state.pendingModelTransition = nil
                    end

                    if enabled('AntiAFKBypass') and (state.afkNextCheckAt == 0
                        or (detectionNow - state.afkNextCheckAt) % 4294967296 < 2147483648)
                    then
                        state.afkNextCheckAt = (detectionNow + (state.afkNextCheckAt == 0 and 16000 or 10000)) % 4294967296
                        for i = 1, #suite.afkTasks do
                            if native('GetIsTaskActive', false, ped, suite.afkTasks[i]) then
                                report('AntiAFKBypass',
                                    'Player tried to use afk bypass (V91)')
                                break
                            end
                        end
                    elseif not enabled('AntiAFKBypass') then
                        state.afkNextCheckAt = 0
                    end

                    if enabled('AntiInputBox') and not hasGrant('ui')
                        and native('UpdateOnscreenKeyboard', 1) == 0
                    then
                        report('AntiInputBox', 'Player tried to use input box (V92)')
                    end
            return true
        end
        local function sliceWeaponScan() LPH_ATTRIBUTES(PRESET(FAST))
                    local state, ped, playerId, dead = sliceSnapshot.state, sliceSnapshot.ped, sliceSnapshot.playerId, sliceSnapshot.dead
                    local transitionSettling = sliceSnapshot.transitionSettling
                    local detectionNow = sliceSnapshot.now
                    if Trusted.PROFILER_SCOPES then legacySection('legacy:pickups') end
                    if enabled('AntiPickupSpawn') then
                        if Trusted.type(state.pickupHashes) ~= 'table' then
                            state.pickupHashes = {}
                            for index = 1, #suite.standardWeaponNames do
                                state.pickupHashes[#state.pickupHashes + 1] = native(
                                    'GetHashKey',
                                    0,
                                    'PICKUP_' .. suite.standardWeaponNames[index]
                                )
                            end
                            for index = 1, #suite.extraPickupNames do
                                state.pickupHashes[#state.pickupHashes + 1] = native(
                                    'GetHashKey',
                                    0,
                                    suite.extraPickupNames[index]
                                )
                            end
                        end
                        local pickupTotal = #state.pickupHashes
                        local pickupCount = pickupTotal
                        if pickupTotal > 0 and state.pickupNextCheckAt ~= 0 then
                            pickupCount = Trusted.pickupSliceCount(
                                pickupTotal, (detectionNow - state.pickupNextCheckAt) % 4294967296, 10000
                            )
                            local pickupCap = Trusted.math.floor(
                                (pickupTotal + Trusted.PICKUP_WARMUP_CYCLES - 1) / Trusted.PICKUP_WARMUP_CYCLES
                            )
                            if pickupCount > pickupCap then pickupCount = pickupCap end
                        end
                        if state.pickupNextCheckAt == 0 then
                            state.pickupCursor = 0
                            state.pickupNextCheckAt = detectionNow
                            state.pickupWarmupLeft = Trusted.PICKUP_WARMUP_CYCLES
                            state.pickupWarmupDone = 0
                        elseif pickupCount > 0 then
                            state.pickupNextCheckAt = (state.pickupNextCheckAt
                                + Trusted.math.floor(pickupCount * 10000 / pickupTotal)) % 4294967296
                        end
                        if (state.pickupWarmupLeft or 0) > 0 and pickupTotal > 0 then
                            pickupCount = Trusted.math.floor(
                                (pickupTotal - state.pickupWarmupDone + state.pickupWarmupLeft - 1) / state.pickupWarmupLeft
                            )
                            state.pickupWarmupDone = state.pickupWarmupDone + pickupCount
                            state.pickupWarmupLeft = state.pickupWarmupLeft - 1
                            state.pickupNextCheckAt = detectionNow
                        end
                        local pickupCursor = state.pickupCursor or 0
                        for step = 0, pickupCount - 1 do
                            local index = (pickupCursor + step) % pickupTotal + 1
                            togglePickupForPlayer(playerId, state.pickupHashes[index], false)
                        end
                        if pickupTotal > 0 then state.pickupCursor = (pickupCursor + pickupCount) % pickupTotal end
                        state.pickupSuppressionApplied = true
                    elseif not enabled('AntiPickupSpawn') then
                        state.pickupNextCheckAt = 0
                        if state.pickupSuppressionApplied and Trusted.type(state.pickupHashes) == 'table' then
                            for index = 1, #state.pickupHashes do
                                togglePickupForPlayer(playerId, state.pickupHashes[index], true)
                            end
                            state.pickupSuppressionApplied = false
                        end
                    end

                    if Trusted.PROFILER_SCOPES then legacySection('legacy:weaponScan') end
                    if (enabled('AntiWeaponSpawner') or enabled('WeaponBlacklist'))
                        and (state.weaponInventoryNextCheckAt == 0
                            or (detectionNow - state.weaponInventoryNextCheckAt) % 4294967296 < 2147483648)
                    then
                        state.weaponInventoryNextCheckAt = (detectionNow + weaponBaselineLimits.scanIntervalMs) % 4294967296
                        if Trusted.type(state.weaponCatalog) ~= 'table' then
                            state.weaponCatalog = buildWeaponCatalog()
                        end
                        local inventoryBaselineReady, inventoryBaselineIntact =
                            weaponInventoryBaselineLatch('read', state)
                        if inventoryBaselineIntact ~= true and reportTamper then
                            reportTamper('wails-private-state-leak', 'weapon-inventory-baseline')
                        end
                        local disarmedAmmo = state.disarmedWeaponAmmo
                        if Trusted.type(disarmedAmmo) ~= 'table' then
                            disarmedAmmo = {}
                            state.disarmedWeaponAmmo = disarmedAmmo
                        end
                        local suspectAmmo = state.suspectWeaponAmmo
                        if Trusted.type(suspectAmmo) ~= 'table' then
                            suspectAmmo = {}
                            state.suspectWeaponAmmo = suspectAmmo
                        end
                        local reportedAt = state.weaponReportedAt
                        if Trusted.type(reportedAt) ~= 'table' then
                            reportedAt = {}
                            state.weaponReportedAt = reportedAt
                        end
                        if state.weaponBaselineDeadlineAt == 0 then
                            state.weaponBaselineDeadlineAt =
                                (detectionNow + weaponBaselineLimits.deadlineMs) % 4294967296
                        end
                        local admittedAt = trustedSessionState.sessionAdmittedAt
                        local baselineGateOpen = (detectionNow - state.weaponBaselineDeadlineAt)
                            % 4294967296 < 2147483648
                        if not baselineGateOpen and Trusted.type(admittedAt) == 'number'
                            and admittedAt ~= 0
                        then
                            local admittedFor = (detectionNow - admittedAt) % 4294967296
                            baselineGateOpen = admittedFor < 2147483648
                                and admittedFor >= weaponBaselineLimits.admitGraceMs
                        end
                        if dead then baselineGateOpen = false end
                        local observedWeapons = {}
                        local hasPedGotWeaponFn = privatePinnedNative('HasPedGotWeapon')
                        local getAmmoInClipFn = privatePinnedNative('GetAmmoInClip')
                        local scanInterrupted = false
                        local walkCatalog, walkPcall = state.weaponCatalog, Trusted.pcall
                        local prefetchedOwned = weaponPrefetch ~= nil and weaponPrefetch.ped == ped
                            and weaponPrefetch.catalog == walkCatalog and weaponPrefetch.owned or nil
                        for index = 1, #walkCatalog do
                            local candidate = walkCatalog[index]
                            local candidateHash = candidate.hash
                            if candidateHash ~= -1569615261 then
                                local ownsWeapon = prefetchedOwned and prefetchedOwned[candidateHash]
                                if ownsWeapon == nil then
                                    local ownsOk
                                    ownsOk, ownsWeapon = walkPcall(
                                        hasPedGotWeaponFn, ped, candidateHash, false
                                    )
                                    ownsWeapon = ownsOk and (ownsWeapon == true or ownsWeapon == 1)
                                    if not ownsWeapon then
                                        local clipOk, hasClip = walkPcall(
                                            getAmmoInClipFn, ped, candidateHash
                                        )
                                        ownsWeapon = clipOk and (hasClip == true or hasClip == 1)
                                    end
                                end
                                if ownsWeapon then
                                    observedWeapons[candidate.normalized] = true
                                    if transitionSettling and enabled('AntiWeaponSpawner')
                                        and disarmedAmmo[candidate.normalized] == nil
                                    then
                                        local sparedLocally = allowedWeaponsAuthority(
                                            'contains', state, candidate.normalized
                                        )
                                        if not sparedLocally
                                            and not Trusted.IsInstalledWeaponAllowed(candidate.normalized)
                                        then
                                            local ammo = native(
                                                'GetAmmoInPedWeapon', -1, ped, candidate.hash
                                            )
                                            if Trusted.type(ammo) == 'number' and ammo > 0
                                                and setWeaponAmmo(ped, candidate.hash, 0)
                                            then
                                                disarmedAmmo[candidate.normalized] =
                                                    { hash = candidate.hash, ammo = ammo }
                                            end
                                        end
                                    end
                                    local blacklistedWeapon = policyHashName(
                                        'BlackListedWeapons',
                                        candidate.hash
                                    )
                                    if enabled('WeaponBlacklist') and blacklistedWeapon then
                                        removeWeaponFromPed(ped, candidate.hash)
                                        report('WeaponBlacklist', 'Player tried to use blacklisted weapon (V93): ' .. blacklistedWeapon)
                                        scanInterrupted = true
                                        break
                                    elseif not inventoryBaselineReady
                                        or (transitionSettling and state.settleFromPedChange == true)
                                    then
                                        local _, allowedStateIntact = allowedWeaponsAuthority(
                                            'allow', state, candidate.normalized, allowedWeaponsMutation
                                        )
                                        if allowedStateIntact ~= true and reportTamper then
                                            reportTamper('wails-private-state-leak', 'allowed-weapon-baseline')
                                        end
                                    elseif enabled('AntiWeaponSpawner') and not transitionSettling then
                                        local locallyAllowed, allowedStateIntact = allowedWeaponsAuthority(
                                            'contains', state, candidate.normalized
                                        )
                                        if allowedStateIntact ~= true and reportTamper then
                                            reportTamper('wails-private-state-leak', 'allowed-weapon-read')
                                        end
                                        local attributed = locallyAllowed
                                        if not attributed
                                            and Trusted.IsInstalledWeaponAllowed(candidate.normalized)
                                        then
                                            local _, pinIntact = allowedWeaponsAuthority(
                                                'allow', state, candidate.normalized, allowedWeaponsMutation
                                            )
                                            if pinIntact ~= true and reportTamper then
                                                reportTamper(
                                                    'wails-private-state-leak', 'allowed-weapon-attribution-pin'
                                                )
                                            end
                                            attributed = true
                                        end
                                        local suspect = suspectAmmo[candidate.normalized]
                                        local strikeKey = 'weapon-unattributed:'
                                            .. Trusted.tostring(candidate.normalized)
                                        if attributed then
                                            if suspect ~= nil then
                                                setWeaponAmmo(ped, suspect.hash, suspect.ammo)
                                                suspectAmmo[candidate.normalized] = nil
                                                reportedAt[candidate.normalized] = nil
                                                resetStrike(strikeKey)
                                            end
                                        else
                                            if suspect == nil then
                                                local ammo = native(
                                                    'GetAmmoInPedWeapon', -1, ped, candidate.hash
                                                )
                                                suspectAmmo[candidate.normalized] = {
                                                    hash = candidate.hash,
                                                    ammo = Trusted.type(ammo) == 'number'
                                                        and ammo > 0 and ammo or 0,
                                                }
                                                setWeaponAmmo(ped, candidate.hash, 0)
                                            end
                                            local lastReportedAt = reportedAt[candidate.normalized]
                                            local awaitingVerdict = lastReportedAt ~= nil
                                                and (detectionNow - lastReportedAt) % 4294967296
                                                    < weaponBaselineLimits.reportRepeatMs
                                            if not awaitingVerdict and confirm(
                                                'AntiWeaponSpawner',
                                                strikeKey,
                                                weaponBaselineLimits.confirmSamples,
                                                weaponBaselineLimits.confirmWindowMs,
                                                'Player tried to use weapon spawner (V94): ' .. candidate.name
                                            ) then
                                                reportedAt[candidate.normalized] = detectionNow
                                            end
                                        end
                                    end
                                end
                            end
                        end
                        local missStreak = state.weaponMissStreak
                        if Trusted.type(missStreak) ~= 'table' then
                            missStreak = {}
                            state.weaponMissStreak = missStreak
                        end
                        local suspectIdle = Trusted.next(suspectAmmo) == nil
                        local reportedIdle = Trusted.next(reportedAt) == nil
                        local unownedWeapons, droppedSuspects = Trusted.weaponCatalogPartition(
                            state.weaponCatalog, observedWeapons, missStreak, scanInterrupted,
                            suspectAmmo, reportedAt, suspectIdle, reportedIdle
                        )
                        for index = 1, #droppedSuspects do
                            resetStrike('weapon-unattributed:' .. Trusted.tostring(droppedSuspects[index]))
                        end
                        local evictableWeapons = {}
                        if not transitionSettling and not dead then
                            evictableWeapons = Trusted.weaponMissEvictions(
                                unownedWeapons, missStreak, weaponBaselineLimits.evictionMisses
                            )
                        end
                        if #evictableWeapons > 0 then
                            local _, allowedStateIntact = allowedWeaponsBatch(
                                'remove', state, evictableWeapons, allowedWeaponsMutation
                            )
                            if allowedStateIntact ~= true and reportTamper then
                                reportTamper('wails-private-state-leak', 'allowed-weapon-remove')
                            end
                        end
                        if not transitionSettling then
                            for _, entry in Trusted.pairs(disarmedAmmo) do
                                if Trusted.type(entry) == 'table' then
                                    setWeaponAmmo(ped, entry.hash, entry.ammo)
                                end
                            end
                            disarmedAmmo = {}
                            state.disarmedWeaponAmmo = disarmedAmmo
                            if baselineGateOpen and not scanInterrupted then
                                local baselineMarked, baselineMarkIntact =
                                    weaponInventoryBaselineLatch('mark', state)
                                if (baselineMarked ~= true or baselineMarkIntact ~= true) and reportTamper then
                                    reportTamper('wails-private-state-leak', 'weapon-inventory-baseline-mark')
                                end
                            end
                        end
                    elseif not (enabled('AntiWeaponSpawner') or enabled('WeaponBlacklist')) then
                        state.weaponInventoryNextCheckAt = 0
                        state.weaponCatalog = nil
                    end
            return true
        end
        local function sliceWeaponHits() LPH_ATTRIBUTES(PRESET(FAST))
                    local state, ped, playerId, dead = sliceSnapshot.state, sliceSnapshot.ped, sliceSnapshot.playerId, sliceSnapshot.dead
                    local previousPed, inVehicle = sliceSnapshot.previousPed, sliceSnapshot.inVehicle
                    local detectionNow = sliceSnapshot.now
                    local selectedWeapon = native('GetSelectedPedWeapon', 0, ped)
                    if Trusted.PROFILER_SCOPES then legacySection('legacy:weaponHeld') end
                    local holding, weapon = false, selectedWeapon
                    local weaponCallOk, weaponHolding, currentWeapon =
                        Trusted.pcall(privatePinnedNative('GetCurrentPedWeapon'), ped, true)
                    if weaponCallOk then
                        holding = weaponHolding == true or weaponHolding == 1
                        weapon = currentWeapon or weapon
                    end
                    if enabled('AntiWeaponSpawner') and weaponCallOk then
                        local armed = native('IsPedArmed', false, ped, 7)
                        local bestWeapon = native('GetBestPedWeapon', 0, ped, false)
                        local ownershipReason
                        local currentWeaponValid = Trusted.type(currentWeapon) == 'number'
                            and currentWeapon >= -2147483648 and currentWeapon <= 4294967295
                            and currentWeapon == Trusted.math.floor(currentWeapon)
                            and currentWeapon ~= 0 and currentWeapon ~= -1569615261
                            and currentWeapon ~= 2725352035
                        local ownsCurrentWeapon
                        if holding and currentWeaponValid then
                            ownsCurrentWeapon = native('HasPedGotWeapon', nil, ped, currentWeapon, false)
                        end
                        local currentWeaponUnowned = ownsCurrentWeapon == false or ownsCurrentWeapon == 0
                        local validHoldingType = Trusted.type(weaponHolding) == 'boolean'
                            or Trusted.type(weaponHolding) == 'number'
                                and (weaponHolding == 0 or weaponHolding == 1)
                        if not validHoldingType then
                            report('AntiWeaponSpawner', 'Player tried to use weapon spawner (V95)')
                        elseif holding and weapon == -1569615261 then
                            report('AntiWeaponSpawner', 'Player tried to use weapon spawner (V96)')
                        elseif holding and currentWeaponUnowned
                            and not dead and not inVehicle
                            and native('IsPlayerFreeForAmbientTask', false, playerId) and armed
                        then
                            ownershipReason = 'Player tried to use weapon spawner (V168)'
                        elseif not holding and weapon == -1569615261 and armed then
                            report('AntiWeaponSpawner', 'Player tried to use weapon spawner (V97)')
                        elseif holding and selectedWeapon == -1569615261 and weapon ~= 0
                            and weapon ~= selectedWeapon
                            and currentWeaponUnowned
                        then
                            ownershipReason = 'Player tried to use weapon spawner (V169)'
                        elseif not holding and weapon == 0 and selectedWeapon ~= weapon
                            and bestWeapon ~= weapon and selectedWeapon == -1569615261
                        then
                            report('AntiWeaponSpawner', 'Player tried to use weapon spawner (V98)')
                        elseif not holding and weapon == -1569615261
                            and native('GetWeaponObjectFromPed', 0, ped, false) > 0
                        then
                            confirm(
                                'AntiWeaponSpawner', 'weapon-spoof-object', 2, 10000,
                                'Player tried to use weapon spawner (V99)'
                            )
                        end
                        if ownershipReason and previousPed == ped
                            and native('PlayerPedId', 0) == ped
                            and native('DoesEntityExist', false, ped) == true
                            and Trusted.type(selectedWeapon) == 'number'
                            and selectedWeapon >= -2147483648 and selectedWeapon <= 4294967295
                            and selectedWeapon == Trusted.math.floor(selectedWeapon) and selectedWeapon ~= 0
                        then
                            nextWeaponOwnershipContext = Trusted.tostring(ped) .. ':'
                                .. Trusted.tostring(normalizedWeaponHash(currentWeapon)) .. ':'
                                .. Trusted.tostring(normalizedWeaponHash(selectedWeapon)) .. ':'
                                .. Trusted.tostring(detectionConfigRevision) .. ':' .. ownershipReason
                            if weaponOwnershipContext ~= nextWeaponOwnershipContext then
                                resetStrike('weapon-state-ownership')
                            end
                            confirm('AntiWeaponSpawner', 'weapon-state-ownership', 2, 10000, ownershipReason)
                        end
                    end
                    if holding and weapon ~= 0 and weapon ~= -1569615261 then
                        local blacklistedWeapon = policyHashName('BlackListedWeapons', weapon)
                        if enabled('WeaponBlacklist') and blacklistedWeapon then
                            report('WeaponBlacklist', 'Player tried to use blacklisted weapon (V100): ' .. blacklistedWeapon)
                        end

                        local damageType = native('GetWeaponDamageType', 0, weapon)
                        if state.weaponAmmoNextCheckAt == 0
                            or (detectionNow - state.weaponAmmoNextCheckAt) % 4294967296 < 2147483648
                        then
                            state.weaponAmmoNextCheckAt = (detectionNow + 5000) % 4294967296
                            local weaponGroup = native('GetWeapontypeGroup', 0, weapon)
                            local unexpectedExplosive = (damageType == 5 or damageType == 6 or damageType == 13)
                                and not native('IsPedArmed', false, ped, 2)
                                and weaponGroup ~= native('GetHashKey', 0, 'GROUP_HEAVY')
                            local unexpectedStun = damageType == 4 and weaponGroup ~= 690389602
                            if enabled('ExplosiveBullets') and not hasGrant('weapon')
                                and (unexpectedExplosive or unexpectedStun)
                            then
                                report('ExplosiveBullets',
                                    (unexpectedStun and 'Player tried to use explosive bullets (V166): '
                                        or 'Player tried to use explosive bullets (V167): ') .. Trusted.tostring(weapon))
                            end

                            if enabled('AntiNoRecoil') and not hasGrant('weapon') and damageType == 3
                                and native('GetWeaponRecoilShakeAmplitude', 1.0, weapon) <= 0.0
                                and not Trusted.installedRecoilHeld(ped, weapon)
                            then
                                report('AntiNoRecoil', 'Player tried to use no recoil (V101): ' .. Trusted.tostring(weapon))
                            end

                            if enabled('AntiAmmoCheating') and not hasGrant('weapon') and damageType == 3 then
                                local ammo = native('GetAmmoInPedWeapon', 0, ped, weapon)
                                local clipCallOk, hasClip, clip =
                                    Trusted.pcall(privatePinnedNative('GetAmmoInClip'), ped, weapon)
                                local maxCallOk, hasMaximum, maxAmmo =
                                    Trusted.pcall(privatePinnedNative('GetMaxAmmo'), ped, weapon)
                                if maxCallOk and (hasMaximum == true or hasMaximum == 1)
                                    and Trusted.type(maxAmmo) == 'number' and maxAmmo >= 0
                                    and (ammo > maxAmmo
                                        or (clipCallOk and (hasClip == true or hasClip == 1)
                                            and Trusted.type(clip) == 'number' and clip > maxAmmo))
                                then
                                    report('AntiAmmoCheating', 'Player tried to use ammo cheating (V102)')
                                end
                            end
                        elseif not (enabled('ExplosiveBullets') or enabled('AntiNoRecoil')
                            or enabled('AntiAmmoCheating'))
                        then
                            state.weaponAmmoNextCheckAt = 0
                        end

                    end

                    if Trusted.PROFILER_SCOPES then legacySection('legacy:weaponDamage') end
                    local weaponDamageDue = (enabled('AntiWeaponDamagesModifier') or enabled('AntiWeaponComponentModifier'))
                        and (state.weaponDamageNextCheckAt == 0
                            or (detectionNow - state.weaponDamageNextCheckAt) % 4294967296 < 2147483648)
                    if weaponDamageDue then
                        state.weaponDamageNextCheckAt = (detectionNow + (state.weaponDamageNextCheckAt == 0 and 14500 or 10000)) % 4294967296
                        if state.weaponComponentCursor == nil and enabled('AntiWeaponComponentModifier') then
                            state.weaponComponentCursor = 1
                        end
                    end
                    if state.weaponComponentCursor ~= nil then
                        if enabled('AntiWeaponComponentModifier') then
                            if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin('legacy:weaponComponents') end
                            if Trusted.type(state.weaponComponentHashes) ~= 'table' then
                                state.weaponComponentHashes = {}
                                for componentIndex = 1, #suite.weaponComponentNames do
                                    state.weaponComponentHashes[componentIndex] = native(
                                        'GetHashKey', 0, suite.weaponComponentNames[componentIndex]
                                    )
                                end
                            end
                            local componentHudStatsFn = privatePinnedNative('GetWeaponComponentHudStats')
                            local componentDamageEnabled = enabled('AntiWeaponDamagesModifier')
                            local componentTotal = #suite.weaponComponentNames
                            local componentFirst = state.weaponComponentCursor
                            local componentLast = Trusted.weaponComponentSliceEnd(componentFirst, componentTotal)
                            state.weaponComponentCursor = componentLast < componentTotal and componentLast + 1 or nil
                            for componentIndex = componentFirst, componentLast do
                                local componentName = suite.weaponComponentNames[componentIndex]
                                local componentHash = state.weaponComponentHashes[componentIndex]
                                local statsOk, componentExists = Trusted.pcall(
                                    componentHudStatsFn,
                                    componentHash
                                )
                                if statsOk and (componentExists == true or componentExists == 1) then
                                    local damageModifier = native('GetWeaponComponentDamageModifier', 1.0, componentHash)
                                    local accuracyModifier = native('GetWeaponComponentAccuracyModifier', 1.0, componentHash)
                                    local rangeDamageModifier = native(
                                        'GetWeaponComponentRangeDamageModifier',
                                        1.0,
                                        componentHash
                                    )
                                    local rangeModifier = native('GetWeaponComponentRangeModifier', 1.0, componentHash)
                                    if componentDamageEnabled and damageModifier > 1.1 then
                                        report('AntiWeaponDamagesModifier', 'Player tried to use weapon damages modifier (V103)')
                                        state.weaponComponentCursor = nil
                                        break
                                    elseif accuracyModifier > 1.2 or rangeDamageModifier > 1.0
                                        or rangeModifier > 1.0
                                    then
                                        report('AntiWeaponComponentModifier', 'Player tried to use weapon component modifier (V104)')
                                        state.weaponComponentCursor = nil
                                        break
                                    end
                                end
                            end
                            if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end
                        else
                            state.weaponComponentCursor = nil
                        end
                    end
                    if weaponDamageDue then
                        if enabled('AntiWeaponDamagesModifier') and holding
                            and weapon ~= 0 and weapon ~= -1569615261
                        then
                            if Trusted.type(state.weaponCatalog) ~= 'table' then
                                state.weaponCatalog = buildWeaponCatalog()
                            end
                            local expectedDamage = nil
                            for index = 1, #state.weaponCatalog do
                                local candidate = state.weaponCatalog[index]
                                if candidate.hash == weapon or candidate.normalized == normalizedWeaponHash(weapon) then
                                    expectedDamage = candidate.defaultDamage
                                    break
                                end
                            end
                            local damage = native('GetWeaponDamage', nil, weapon, false)
                            if Trusted.type(damage) == 'number' and Trusted.type(expectedDamage) == 'number'
                                and expectedDamage > 0 and Trusted.math.floor(damage) > expectedDamage + 1
                            then
                                report('AntiWeaponDamagesModifier', Trusted.string.format('Player tried to use weapon damages modifier (V105): %s', Trusted.tostring(weapon)))
                            elseif native('GetWeaponDamageModifier', 1.0, weapon) > 1.1
                                and not Trusted.installedStateHeld('weapon-damage', nil, nil,
                                    Trusted.string.format('%.0f', weapon % 4294967296))
                            then
                                report('AntiWeaponDamagesModifier', 'Player tried to use weapon damages modifier (V106)')
                            elseif native('GetPlayerWeaponDamageModifier', 1.0, playerId) > 1.0
                                and not Trusted.installedStateHeld('player-weapon-damage')
                            then
                                report('AntiWeaponDamagesModifier', 'Player tried to use weapon damages modifier (V107)')
                            elseif native('GetPlayerWeaponDefenseModifier', 1.0, playerId) > 1.0
                                and not Trusted.installedStateHeld('player-weapon-defense')
                            then
                                report('AntiWeaponDamagesModifier', 'Player tried to use weapon damages modifier (V108)')
                            elseif native('GetPlayerWeaponDefenseModifier_2', 1.0, playerId) > 1.0
                                and not Trusted.installedStateHeld('player-weapon-defense-2')
                            then
                                report('AntiWeaponDamagesModifier', 'Player tried to use weapon damages modifier (V109)')
                            elseif native('GetPlayerMeleeWeaponDefenseModifier', 1.0, playerId) > 1.0
                                and not Trusted.installedStateHeld('player-melee-defense')
                            then
                                report('AntiWeaponDamagesModifier', 'Player tried to use weapon damages modifier (V110)')
                            elseif native('GetPlayerMeleeWeaponDamageModifier', 1.0, playerId) > 1.0
                                and not Trusted.installedStateHeld('player-melee-damage')
                            then
                                report('AntiWeaponDamagesModifier', 'Player tried to use weapon damages modifier (V111)')
                            elseif Trusted.type(damage) == 'number' and damage > 0 and expectedDamage == nil then
                                local baseline = state.weaponDamage[weapon]
                                if baseline and damage > baseline * 1.5 + 1.0 then
                                    confirm(
                                        'AntiWeaponDamagesModifier', 'weapon-damage:' .. Trusted.tostring(weapon),
                                        3, 30000, 'Player tried to use weapon damages modifier (V112)'
                                    )
                                elseif not baseline then
                                    state.weaponDamage[weapon] = damage
                                end
                            end
                        end
                    elseif not (enabled('AntiWeaponDamagesModifier') or enabled('AntiWeaponComponentModifier')) then
                        state.weaponDamageNextCheckAt = 0
                    end

                    if Trusted.PROFILER_SCOPES then legacySection('legacy:hitbox') end
                    if enabled('AntiHitboxModifier') and native('HasModelLoaded', false, 1885233650) then
                        local dimensionsOk, minimum, maximum =
                            Trusted.pcall(privatePinnedNative('GetModelDimensions'), 1885233650)
                        if dimensionsOk and minimum and maximum then
                            local minimumX, minimumY, minimumZ = minimum.x, minimum.y, minimum.z
                            local maximumX, maximumY, maximumZ = maximum.x, maximum.y, maximum.z
                            local dimensionsAreFinite = Trusted.type(minimumX) == 'number'
                                and Trusted.type(minimumY) == 'number'
                                and Trusted.type(minimumZ) == 'number'
                                and Trusted.type(maximumX) == 'number'
                                and Trusted.type(maximumY) == 'number'
                                and Trusted.type(maximumZ) == 'number'
                                and minimumX == minimumX and minimumY == minimumY and minimumZ == minimumZ
                                and maximumX == maximumX and maximumY == maximumY and maximumZ == maximumZ
                                and Trusted.math.abs(minimumX) < Trusted.math.huge
                                and Trusted.math.abs(minimumY) < Trusted.math.huge
                                and Trusted.math.abs(minimumZ) < Trusted.math.huge
                                and Trusted.math.abs(maximumX) < Trusted.math.huge
                                and Trusted.math.abs(maximumY) < Trusted.math.huge
                                and Trusted.math.abs(maximumZ) < Trusted.math.huge
                            if dimensionsAreFinite then
                                local minimumDx = minimumX - -0.6095175
                                local minimumDy = minimumY - -0.25
                                local minimumDz = minimumZ - -1.3
                                local maximumDx = maximumX - 0.6099811
                                local maximumDy = maximumY - 0.25
                                local maximumDz = maximumZ - 0.945
                                local minOffset = Trusted.math.sqrt(
                                    minimumDx * minimumDx + minimumDy * minimumDy + minimumDz * minimumDz
                                )
                                local maxOffset = Trusted.math.sqrt(
                                    maximumDx * maximumDx + maximumDy * maximumDy + maximumDz * maximumDz
                                )
                                if minOffset > 0.01 or maxOffset > 0.01 then
                                confirm(
                                    'AntiHitboxModifier', 'hitbox', 3, 9000,
                                    'Player tried to use hitbox modifier (V113)'
                                )
                                end
                            end
                        end
                    elseif enabled('AntiHitboxModifier') then
                        native('RequestModel', nil, 1885233650)
                    end
            return true
        end
        local function sliceSession() LPH_ATTRIBUTES(PRESET(FAST))
                    local state, ped, dead = sliceSnapshot.state, sliceSnapshot.ped, sliceSnapshot.dead
                    if Trusted.PROFILER_SCOPES then legacySection('legacy:executorApi') end
                    if enabled('AntiExecutorApi') then
                        local now = native('GetGameTimer', nil)
                        if Trusted.type(now) == 'number' and now == now and Trusted.math.abs(now) < Trusted.math.huge
                            and (Trusted.type(state.executorApiScanAt) ~= 'number'
                                or (now - state.executorApiScanAt) % 4294967296 >= 5000)
                        then
                            state.executorApiScanAt = now
                            state.executorApiReported = state.executorApiReported or {}
                            for apiName in Trusted.pairs(Trusted.ExecutorApiNames) do
                                local readOk, value = Trusted.pcall(Trusted.rawget, globalEnvironment, apiName)
                                if readOk and value ~= nil and not state.executorApiReported[apiName] then
                                    state.executorApiReported[apiName] = report('AntiExecutorApi', 'Player tried to use executor api (V114)') == true
                                end
                            end
                        end
                    end

                    if Trusted.PROFILER_SCOPES then legacySection('legacy:nativeHookSpoof') end
                    if enabled('AntiNativeHookSpoof') and not dead then
                        local speed = native('GetEntitySpeed', nil, ped)
                        local velocity = native('GetEntityVelocity', nil, ped)
                        local velocityOk, velocitySpeed = Trusted.pcall(function()
                            return Trusted.math.sqrt(velocity.x * velocity.x + velocity.y * velocity.y + velocity.z * velocity.z)
                        end)
                        if speed == 0 and velocityOk and Trusted.type(velocitySpeed) == 'number'
                            and velocitySpeed > 5.0 and velocitySpeed < Trusted.math.huge
                        then
                            confirm(
                                'AntiNativeHookSpoof', 'speed-hook', 3, 10000,
                                'Player tried to use native hook spoof (V115)'
                            )
                        else
                            resetStrike('speed-hook')
                        end
                        local hasUnarmed = native('HasPedGotWeapon', nil, ped, -1569615261, false)
                        if hasUnarmed == false or hasUnarmed == 0 then
                            confirm(
                                'AntiNativeHookSpoof', 'unarmed-hook', 3, 10000,
                                'Player tried to use native hook spoof (V116)'
                            )
                        else
                            resetStrike('unarmed-hook')
                        end
                    else
                        resetStrike('speed-hook')
                        resetStrike('unarmed-hook')
                    end

                    if Trusted.PROFILER_SCOPES then legacySection('legacy:eventBlock') end
                    if enabled('AntiEventBlock') then
                        local now = native('GetGameTimer', nil)
                        if Trusted.type(now) == 'number' and now == now and Trusted.math.abs(now) < Trusted.math.huge then
                            local canary = state.eventCanary
                            if Trusted.type(canary) ~= 'table' or canary.revision ~= detectionConfigRevision then
                                canary = { revision = detectionConfigRevision, nextAt = (now + 5000) % 4294967296 }
                                state.eventCanary = canary
                            end
                            if canary.nonce ~= nil and (now - canary.sentAt) % 4294967296 >= 900 then
                                if canary.received == canary.nonce then
                                    resetStrike('event-canary')
                                else
                                    confirm(
                                        'AntiEventBlock', 'event-canary', 3, 90000,
                                        'Player tried to use event block (V117)'
                                    )
                                end
                                canary.nonce, canary.received = nil, nil
                            end
                            if canary.nonce == nil and (now - canary.nextAt) % 4294967296 < 2147483648 then
                                local letters = {}
                                for index = 1, 12 do letters[index] = Trusted.string.char(Trusted.math.random(97, 122)) end
                                canary.name = 'CEvent' .. Trusted.table.concat(letters, '', 1, 6)
                                canary.nonce = Trusted.table.concat(letters, '', 7, 12) .. Trusted.tostring(Trusted.math.random(100000, 999999))
                                canary.sentAt = now
                                canary.nextAt = (now + Trusted.math.random(10000, 20000)) % 4294967296
                                Trusted.pcall(Trusted.SignalEventCanary, canary.name, canary.nonce)
                            end
                        end
                    elseif state.eventCanary ~= nil then
                        state.eventCanary = nil
                        resetStrike('event-canary')
                    end

                    if Trusted.PROFILER_SCOPES then legacySection('legacy:soloSession') end
                    if enabled('AntiSoloSession') then
                        local sample = soloSessionContext
                        local now = native('GetGameTimer', nil)
                        if Trusted.type(now) == 'number' and now == now and Trusted.math.abs(now) < Trusted.math.huge then
                            if not sample or sample.ped ~= ped or sample.revision ~= detectionConfigRevision then
                                sample = { ped = ped, revision = detectionConfigRevision,
                                    lastCheck = (now - 5000) % 4294967296, wasDetected = false }
                            end
                            if (now - sample.lastCheck) % 4294967296 >= 5000 then
                                sample.lastCheck = now
                                local detected = native('NetworkIsInTutorialSession', nil)
                                if detected == false or detected == 0 then
                                    sample.wasDetected = false
                                elseif (detected == true or detected == 1) and not sample.wasDetected
                                    and not Trusted.installedTutorialHeld(now)
                                then
                                    sample.wasDetected = report('AntiSoloSession', 'Player tried to use solo session (V118)')
                                end
                            end
                            nextSoloSessionContext = sample
                        end
                    end

                    if Trusted.PROFILER_SCOPES then legacySection('legacy:voice') end
                    if enabled('AntiVoiceExploits') and not Trusted.installedStateHeld('voice-range') then
                        local networkRange = native('NetworkGetTalkerProximity', 0)
                        local mumbleRange = native('MumbleGetTalkerProximity', 0)
                        if (Trusted.type(networkRange) == 'number' and networkRange >= 20 and networkRange < 3e38)
                            or (Trusted.type(mumbleRange) == 'number' and mumbleRange >= 20 and mumbleRange < 3e38)
                        then
                            confirm(
                                'AntiVoiceExploits', 'voice-range', 3, 9000,
                                'Player tried to use voice exploits (V119)',
                                'voice'
                            )
                        end
                    end
            return true
        end
        local function sliceVehicle() LPH_ATTRIBUTES(PRESET(FAST))
                    local state, ped, playerId = sliceSnapshot.state, sliceSnapshot.ped, sliceSnapshot.playerId
                    local inVehicle, vehicle = sliceSnapshot.inVehicle, sliceSnapshot.vehicle
                    local detectionNow = sliceSnapshot.now
                    if Trusted.PROFILER_SCOPES then legacySection('legacy:vehicleMods') end
                    do
                        local vehicleDetectionEnabled = enabled('AntiVehicleModifications')
                        local native, report = native, report
                        local vehicleTrace
                        if nativeWatchExpectedEnabled then
                            local previous = vehicleModificationContext
                            vehicleTrace = { Trusted.string.format(
                                'enabled=%s inVehicle=%s vehicle=%s ped=%s revision=%s previous=%s/%s/%s boost=%s',
                                Trusted.tostring(vehicleDetectionEnabled), Trusted.tostring(inVehicle),
                                Trusted.tostring(vehicle), Trusted.tostring(ped), Trusted.tostring(detectionConfigRevision),
                                Trusted.tostring(previous and previous.lastVehicle),
                                Trusted.tostring(previous and previous.lastSpeed),
                                Trusted.tostring(previous and previous.lastTime),
                                Trusted.tostring(previous and previous.boostVehicle)
                            ) }
                            local function traceValue(name, status, value)
                                local kind = Trusted.type(value)
                                local detail = status
                                if status == 'ok' then
                                    detail = kind
                                    if kind == 'boolean' or kind == 'number' then
                                        detail = detail .. ':' .. Trusted.tostring(value)
                                    end
                                end
                                vehicleTrace[#vehicleTrace + 1] = name .. '=' .. detail
                            end
                            native = function(name, fallback, ...)
                                local fn = protectedDynamicFunctions[name]
                                if Trusted.type(fn) ~= 'function' then
                                    Trusted.pcall(traceValue, name, 'missing')
                                    return fallback
                                end
                                local ok, value = Trusted.pcall(fn, ...)
                                Trusted.pcall(traceValue, name, ok and 'ok' or 'error', value)
                                if not ok then return fallback end
                                return value
                            end
                            local reportTarget = report
                            report = function(name, reason)
                                local accepted = reportTarget(name, reason)
                                Trusted.pcall(traceValue, 'report', 'ok', accepted)
                                return accepted
                            end
                        end

                        if vehicleDetectionEnabled and vehicle ~= 0 then
                            local sample = vehicleModificationContext
                            if not sample or sample.ped ~= ped or sample.revision ~= detectionConfigRevision then
                                sample = { ped = ped, revision = detectionConfigRevision,
                                    lastVehicle = 0, lastSpeed = 0.0, lastTime = 0, boostVehicle = 0 }
                            end
                            if vehicle ~= sample.boostVehicle then sample.boostVehicle = 0 end
                            local boostActive = native('IsVehicleRocketBoostActive', nil, vehicle)
                            local model = native('GetEntityModel', 0, vehicle)

                            if Trusted.VEHICLE_MODIFIER_PROBE_ENABLED
                                and native('GetPedInVehicleSeat', 0, vehicle, -1) == ped
                            then
                                local topSpeedMod = native('GetVehicleTopSpeedModifier', 1.0, vehicle)
                                local cheatPower = native('GetVehicleCheatPowerIncrease', 1.0, vehicle)
                                local gravityAmount = native('GetVehicleGravityAmount', 25.0, vehicle)
                                if Trusted.type(topSpeedMod) == 'number' and topSpeedMod == topSpeedMod
                                    and Trusted.math.abs(topSpeedMod) < Trusted.math.huge
                                then
                                    local topSpeedLimit = 2.1
                                    if model == native('GetHashKey', 0, 'sanchez')
                                        or model == native('GetHashKey', 0, 'sanchez2')
                                    then
                                        topSpeedLimit = 18.0
                                    elseif model == native('GetHashKey', 0, 'banshee2') then
                                        topSpeedLimit = 20.0
                                    end
                                    if topSpeedMod > topSpeedLimit then
                                        confirm(
                                            'AntiVehicleModifications', 'vehicle-modifier-topspeed', 3, 9000,
                                            'Player tried to use vehicle modifications (V120)', 'vehicle'
                                        )
                                    end
                                end
                                if Trusted.type(cheatPower) == 'number' and cheatPower == cheatPower
                                    and Trusted.math.abs(cheatPower) < Trusted.math.huge
                                    and Trusted.math.floor(cheatPower) > 1
                                then
                                    confirm(
                                        'AntiVehicleModifications', 'vehicle-modifier-power', 3, 9000,
                                        'Player tried to use vehicle modifications (V121)', 'vehicle'
                                    )
                                end
                                if Trusted.type(gravityAmount) == 'number' and gravityAmount == gravityAmount
                                    and Trusted.math.abs(gravityAmount) < Trusted.math.huge
                                    and Trusted.math.floor(gravityAmount) > 25
                                then
                                    confirm(
                                        'AntiVehicleModifications', 'vehicle-modifier-gravity', 3, 9000,
                                        'Player tried to use vehicle modifications (V122)', 'vehicle'
                                    )
                                end
                            end

                            local pitch = native('GetEntityPitch', nil, vehicle)
                            if boostActive or Trusted.installedVehiclePowerHeld(vehicle, detectionNow) then
                                sample.boostVehicle = vehicle
                                sample.lastVehicle = 0
                            elseif boostActive == false
                                and native('GetPedInVehicleSeat', 0, vehicle, -1) == ped
                                and native('IsEntityDead', true, ped) == false
                                and (native('IsThisModelACar', false, model)
                                    or native('IsThisModelABike', false, model))
                                and native('IsVehicleOnAllWheels', false, vehicle)
                                and native('HasEntityCollidedWithAnything', true, vehicle) == false
                                and Trusted.type(pitch) == 'number' and Trusted.math.abs(pitch) < 5.0
                            then
                                local currentSpeed = native('GetEntitySpeed', nil, vehicle)
                                local maxSpeed = native('GetVehicleModelEstimatedMaxSpeed', nil, model)
                                local now = native('GetGameTimer', nil)
                                if Trusted.type(currentSpeed) == 'number' and currentSpeed == currentSpeed
                                    and currentSpeed >= 0.0 and currentSpeed < Trusted.math.huge
                                    and Trusted.type(maxSpeed) == 'number' and maxSpeed == maxSpeed
                                    and Trusted.math.abs(maxSpeed) < Trusted.math.huge
                                    and Trusted.type(now) == 'number' and now == now
                                    and Trusted.math.abs(now) < Trusted.math.huge
                                then
                                    local elapsed = ((now - sample.lastTime) % 4294967296) / 1000.0
                                    local tolerance = trustedSessionState.legacyDetectionPolicy.VehicleSpeedToleranceKmh
                                    local speedLimit = tolerance and tolerance >= 0
                                        and (maxSpeed + tolerance / 3.6) or (maxSpeed * 1.5)
                                    if maxSpeed > 0.0 and currentSpeed <= speedLimit then
                                        sample.boostVehicle = 0
                                    end
                                    if vehicle == sample.lastVehicle and elapsed > 0.0 and elapsed < 3.0 then
                                        local acceleration = (currentSpeed - sample.lastSpeed) / elapsed
                                        local tooFast = sample.boostVehicle ~= vehicle
                                            and maxSpeed > 0.0 and currentSpeed > speedLimit
                                        local tooQuick = acceleration > 15.0
                                        if tooFast then
                                            report('AntiVehicleModifications', 'Player tried to use vehicle modifications (V123)')
                                        elseif tooQuick then
                                            confirm(
                                                'AntiVehicleModifications', 'vehicle-modifier-acceleration', 3, 9000,
                                                'Player tried to use vehicle modifications (V124)', 'vehicle'
                                            )
                                        end
                                    end
                                    sample.lastVehicle, sample.lastSpeed, sample.lastTime = vehicle, currentSpeed, now
                                else
                                    sample.lastVehicle = 0
                                end
                            else
                                sample.lastVehicle = 0
                            end
                            nextVehicleModificationContext = sample
                        end
                        if vehicleTrace then
                            Trusted.pcall(function()
                                local message = Trusted.table.concat(vehicleTrace, ' ')
                                for offset = 1, Trusted.math.min(#message, 960), 480 do
                                    queueLiveStateDevLog('dev', 'vehicle-probe ' .. Trusted.string.sub(message, offset, offset + 479))
                                end
                            end)
                        end
                    end

                    if Trusted.PROFILER_SCOPES then legacySection('legacy:inVehicle') end
                    if inVehicle then
                        local vehicle = native('GetVehiclePedIsIn', 0, ped, false)
                        local vehicleCoords = vehicle ~= 0 and native('GetEntityCoords', nil, vehicle) or nil
                        local previousVehicle = state.lastVehicle
                        if enabled('AntiTeleportInVehicle') and vehicle == previousVehicle
                            and vehicleCoords and state.lastVehicleCoords
                            and #(vehicleCoords - state.lastVehicleCoords) > 600.0
                        then
                            confirm(
                                'AntiTeleportInVehicle', 'vehicle-teleport', 2, 8000,
                                'Player tried to teleport in vehicle (V125)', 'movement'
                            )
                        end
                        if vehicle == previousVehicle then
                            do
                                local driver = native('GetPedInVehicleSeat', 0, vehicle, -1) == ped
                                local engineHealth = native('GetVehicleEngineHealth', -1.0, vehicle)

                                if enabled('AntiVehicleRepair') and driver and not hasGrant('vehicle')
                                    and Trusted.type(engineHealth) == 'number'
                                    and Trusted.type(state.lastVehicleEngineHealth) == 'number'
                                    and engineHealth - state.lastVehicleEngineHealth >= 150.0
                                then
                                    confirm(
                                        'AntiVehicleRepair', 'vehicle-repair', 2, 8000,
                                        'Player tried to repair vehicle (V126)', 'vehicle'
                                    )
                                end

                                if enabled('AntiVehicleGodmode') and driver
                                    and not hasGrant('vehicle') and not hasGrant('protection')
                                    and native('GetEntityCanBeDamaged', true, vehicle) == false
                                    and not Trusted.installedVehicleProtectionHeld(vehicle)
                                then
                                    confirm(
                                        'AntiVehicleGodmode', 'vehicle-godmode', 3, 10000,
                                        'Player tried to use vehicle godmode (V127)', 'vehicle'
                                    )
                                end

                                if enabled('NoClip') and driver and not hasGrant('vehicle')
                                    and native('GetEntityCollisionDisabled', false, vehicle) == true
                                    and not Trusted.installedStateHeld('vehicle-collision-off', nil, vehicle)
                                    and vehicleCoords and state.lastVehicleCoords
                                    and #(vehicleCoords - state.lastVehicleCoords) > 3.0
                                then
                                    confirm(
                                        'NoClip', 'vehicle-noclip', 3, 10000,
                                        'Player tried to use noclip (V128)', 'vehicle'
                                    )
                                end

                                if enabled('NoClip') and driver and not hasGrant('vehicle') and vehicleCoords
                                    and native('IsEntityInAir', false, vehicle) == true
                                    and native('IsVehicleOnAllWheels', true, vehicle) == false
                                then
                                    local vehicleHeight = native('GetEntityHeightAboveGround', 0.0, vehicle)
                                    if state.vehicleHeightFreezeValue == nil
                                        or Trusted.math.abs(vehicleHeight - state.vehicleHeightFreezeValue) >= 0.05
                                    then
                                        state.vehicleHeightFreezeValue = vehicleHeight
                                        state.vehicleHeightFreezeZ = vehicleCoords.z
                                    elseif state.vehicleHeightFreezeZ
                                        and Trusted.math.abs(vehicleCoords.z - state.vehicleHeightFreezeZ) > 1.0
                                    then
                                        confirm(
                                            'NoClip', 'vehicle-height-freeze', 3, 10000,
                                            'Player tried to use noclip (V129)', 'vehicle'
                                        )
                                    end
                                else
                                    state.vehicleHeightFreezeValue = nil
                                    state.vehicleHeightFreezeZ = nil
                                end

                                if enabled('AntiVehicleFuel') and driver and not hasGrant('vehicle') then
                                    local fuel = native('GetVehicleFuelLevel', -1.0, vehicle)
                                    if Trusted.type(fuel) == 'number' and fuel > 150.0
                                        and not Trusted.installedStateHeld('fuel', nil, vehicle)
                                    then
                                        confirm(
                                            'AntiVehicleFuel', 'vehicle-fuel', 2, 8000,
                                            'Player tried to use vehicle fuel (V130)',
                                            'vehicle'
                                        )
                                    end
                                end

                                if enabled('AntiVehicleParachute') and driver and not hasGrant('vehicle')
                                    and native('IsVehicleParachuteActive', false, vehicle) == true
                                    and native('GetEntityModel', 0, vehicle) ~= native('GetHashKey', 0, 'ruiner2')
                                then
                                    confirm(
                                        'AntiVehicleParachute', 'vehicle-parachute', 2, 10000,
                                        'Player tried to use vehicle parachute (V131)', 'vehicle'
                                    )
                                end

                                if enabled('AntiBulletproofTires') and driver and not hasGrant('vehicle') then
                                    local class = native('GetVehicleClass', -1, vehicle)
                                    if class ~= 10 and class ~= 11 and class ~= 13 and class ~= 14
                                        and class ~= 15 and class ~= 16 and class ~= 19 and class ~= 21
                                        and native('GetVehicleTyresCanBurst', true, vehicle) == false
                                        and not Trusted.installedStateHeld('tyres', nil, vehicle)
                                    then
                                        confirm(
                                            'AntiBulletproofTires', 'vehicle-tyres', 3, 30000,
                                            'Player tried to use bulletproof tires (V132)', 'vehicle'
                                        )
                                    end
                                end

                                local rainbowJudged = enabled('AntiRainbowVehicle') and driver
                                    and native('NetworkGetEntityOwner', -2, vehicle) == native('PlayerId', -1)
                                if not rainbowJudged then
                                    state.lastVehicleColour = nil
                                    state.vehicleColourChanges = 0
                                    state.vehicleColourWindowAt = detectionNow
                                elseif not hasGrant('vehicle') and not hasGrant('appearance')
                                    and not Trusted.installedStateHeld('vehicle-colour', nil, vehicle, nil, detectionNow)
                                then
                                    local colourOk, red, green, blue = Trusted.pcall(
                                        privatePinnedNative('GetVehicleCustomPrimaryColour'), vehicle
                                    )
                                    if colourOk and Trusted.type(red) == 'number'
                                        and Trusted.type(green) == 'number' and Trusted.type(blue) == 'number'
                                    then
                                        local packed = red * 65536 + green * 256 + blue
                                        if (detectionNow - state.vehicleColourWindowAt) % 4294967296 > 10000 then
                                            state.vehicleColourWindowAt = detectionNow
                                            state.vehicleColourChanges = 0
                                        end
                                        if state.lastVehicleColour and packed ~= state.lastVehicleColour then
                                            state.vehicleColourChanges = state.vehicleColourChanges + 1
                                            if state.vehicleColourChanges >= 5 then
                                                state.vehicleColourChanges = 0
                                                report('AntiRainbowVehicle',
                                                    'Player tried to use rainbow vehicle (V133)')
                                            end
                                        end
                                        state.lastVehicleColour = packed
                                    end
                                end

                                state.lastVehicleEngineHealth =
                                    Trusted.type(engineHealth) == 'number' and engineHealth or nil
                            end
                        else
                            state.lastVehicleEngineHealth = nil
                            state.lastVehicleColour = nil
                            state.vehicleColourChanges = 0
                            state.vehicleColourWindowAt = detectionNow
                            state.vehicleHeightFreezeValue = nil
                            state.vehicleHeightFreezeZ = nil
                        end

                        if enabled('AntiVehiclePlateChanger') then
                            local plate = native('GetVehicleNumberPlateText', nil, vehicle)
                            local plateNow = privatePinnedNative('GetGameTimer')()
                            if vehicle ~= previousVehicle or not state.lastVehiclePlate then
                                state.plateSettleAt = plateNow
                            end
                            if vehicle == previousVehicle and state.lastVehiclePlate
                                and plate and plate ~= state.lastVehiclePlate
                            then
                                local plateWitnessAt = trustedSessionState.installedPlateActionAt
                                local plateExplained = Trusted.recentStamp(plateWitnessAt, plateNow, 5000)
                                    or Trusted.recentStamp(state.plateSettleAt, plateNow, 8000)
                                    or Trusted.UninstrumentedClientCode(plateNow) == true
                                if not plateExplained then
                                    report('AntiVehiclePlateChanger', 'Player tried to change vehicle plate (V134)')
                                end
                            end
                            state.lastVehiclePlate = plate
                        end
                        state.lastVehicle = vehicle
                        state.lastVehicleCoords = vehicleCoords

                        if enabled('AntiAttachVehicles') and native('GetEntityAttachedTo', 0, vehicle) ~= 0
                            and not Trusted.installedStateHeld('vehicle-attached', nil, vehicle)
                        then
                            confirm(
                                'AntiAttachVehicles', 'attached-vehicle', 3, 9000,
                                'Player tried to attach vehicles (V135)', 'entity'
                            )
                        end
                    else
                        state.lastVehicle = 0
                        state.vehicleHijackEntered = 0
                        state.lastVehicleCoords = nil
                        state.lastVehiclePlate = nil
                        state.vehicleHeightFreezeValue = nil
                        state.vehicleHeightFreezeZ = nil
                    end

                    if Trusted.PROFILER_SCOPES then legacySection('legacy:vehiclePool') end
                    state.collapseOn = enabled('AntiVehicleExplode')
                    local magnetoOn, attachOn = enabled('Magneto'), enabled('AntiAttachVehicles')
                    local isolatedOn, monitorOn = enabled('AntiSpawnIsolatedVehicles'), enabled('AntiMonitorInjection')
                    if magnetoOn or attachOn or isolatedOn or monitorOn or state.collapseOn then
                        local vehicles = native('GetGamePool', {}, 'CVehicle')
                        if Trusted.type(vehicles) == 'table' then
                            local currentVehicles = {}
                            local airborneStreaks = {}
                            local magnetoHeld = false
                            local ownVehicle = native('GetVehiclePedIsIn', 0, ped, false)
                            local sampledVehicle = state.lastVehicle
                            for _, vehicle in Trusted.ipairs(vehicles) do
                                currentVehicles[vehicle] = true
                                if state.collapseOn then
                                    local health = native('GetEntityHealth', 1000, vehicle)
                                    state.vehicleHealthNext[vehicle] = health
                                    local previousHealth = state.vehicleHealth[vehicle]
                                    if previousHealth and previousHealth >= 800 and health <= 0
                                        and native('GetVehiclePedIsIn', 0, ped, false) ~= vehicle
                                        and native('HasEntityBeenDamagedByEntity', false, vehicle, ped, true)
                                        and native('GetWeaponDamageType', 0, native('GetSelectedPedWeapon', 0, ped)) == 3
                                    then
                                        local netOk, netId = Trusted.pcall(
                                            privatePinnedNative('NetworkGetNetworkIdFromEntity'), vehicle
                                        )
                                        if netOk and Trusted.type(netId) == 'number' and netId ~= 0 then
                                            report('AntiVehicleExplode', Trusted.string.format('Player tried to explode vehicle (V136): %d', netId))
                                        end
                                    end
                                end
                                if magnetoOn and vehicle ~= ownVehicle and vehicle ~= sampledVehicle
                                    and native('GetEntityAttachedTo', 0, vehicle) == ped
                                then
                                    confirm(
                                        'Magneto', 'magneto', 3, 9000,
                                        'Player tried to use magneto (V137)', 'entity'
                                    )
                                end
                                local owner = (magnetoOn or attachOn or isolatedOn)
                                    and native('NetworkGetEntityOwner', -1, vehicle) or -1
                                local populationType = 0
                                if attachOn or isolatedOn then
                                    populationType = native('GetEntityPopulationType', 0, vehicle)
                                end
                                local isPlayerOrScriptVehicle = populationType == 6 or populationType == 7
                                local previouslyOwned = (magnetoOn or attachOn)
                                    and native('IsVehiclePreviouslyOwnedByPlayer', true, vehicle)

                                if magnetoOn and owner == playerId and not previouslyOwned then
                                    local inAir = native('IsEntityInAir', false, vehicle)
                                    local onAllWheels = native('IsVehicleOnAllWheels', true, vehicle)
                                    local heightAboveGround = native('GetEntityHeightAboveGround', 0.0, vehicle)
                                    if inAir == true and onAllWheels == false and heightAboveGround >= 1.1 then
                                        local streak = (state.magnetoAirborneStreaks[vehicle] or 0) + 1
                                        airborneStreaks[vehicle] = streak
                                        if streak >= 3 then magnetoHeld = true end
                                    end
                                end

                                if isPlayerOrScriptVehicle and owner == playerId and not previouslyOwned then
                                    if attachOn then
                                        state.ownedVehicles[vehicle] = detectionNow
                                    end
                                end
                                local firstObservedVehicle = state.vehiclePoolBaselineReady
                                    and state.knownVehicles[vehicle] ~= true
                                if isolatedOn and firstObservedVehicle
                                    and owner == playerId
                                then
                                    local script = native('GetEntityScript', nil, vehicle)
                                    if (populationType == 6 or populationType == 7)
                                        and Trusted.type(script) == 'string' and script ~= '' and script ~= 'startup'
                                    then
                                        local resourceKnown = trustedSessionState.resourceCatalogReady
                                            and trustedSessionState.expectedResources[script] == true
                                            or not trustedSessionState.resourceCatalogReady
                                                and state.knownResources[script] == true
                                        if script == '_cfx_internal' or not resourceKnown
                                            or native('GetResourceState', 'missing', script) == 'missing'
                                        then
                                            local model = native('GetEntityModel', 0, vehicle)
                                            local preserveAuthorizedVehicle = Trusted.HasActionGrant(
                                                'entity',
                                                'CreateVehicleServerSetter',
                                                model
                                            )
                                            if not preserveAuthorizedVehicle then deleteVehicle(vehicle) end
                                            report('AntiSpawnIsolatedVehicles', Trusted.string.format('Player tried to spawn isolated vehicles (V138): %s / %s', Trusted.tostring(model), script))
                                        end
                                    elseif populationType == 6 or populationType == 7 then
                                        local model = native('GetEntityModel', 0, vehicle)
                                        if not (Trusted.type(script) == 'string' and script ~= '') then
                                            local pedCoords = native('GetEntityCoords', nil, ped)
                                            local vehicleCoords = native('GetEntityCoords', nil, vehicle)
                                            local spawnedAtPlayer = pedCoords ~= nil and vehicleCoords ~= nil
                                                and #(pedCoords - vehicleCoords) <= 15.0
                                            local netOk, netId = Trusted.pcall(
                                                privatePinnedNative('NetworkGetNetworkIdFromEntity'), vehicle
                                            )
                                            deleteVehicle(vehicle)
                                            if spawnedAtPlayer then
                                                report('AntiSpawnIsolatedVehicles', Trusted.string.format('Player tried to spawn isolated vehicles (V139): %s / %s', Trusted.tostring(model), Trusted.tostring(netOk and Trusted.type(netId) == 'number' and netId or 0)))
                                            else
                                                queueLiveStateDevLog('warn', Trusted.string.format(
                                                    'isolated vehicle without an owning script model=%s (deleted, far away, not banned)',
                                                    Trusted.tostring(model)
                                                ))
                                            end
                                        else
                                            local netOk, netId = Trusted.pcall(
                                                privatePinnedNative('NetworkGetNetworkIdFromEntity'), vehicle
                                            )
                                            if netOk and Trusted.type(netId) == 'number' and netId == 0 then
                                                queueLiveStateDevLog('warn', Trusted.string.format(
                                                    'isolated vehicle not networked model=%s script=%s (observed only)',
                                                    Trusted.tostring(model),
                                                    script
                                                ))
                                            end
                                        end
                                    end
                                end
                                if firstObservedVehicle and monitorOn
                                    and native('GetEntityScript', nil, vehicle) == 'monitor'
                                then
                                    local model = native('GetEntityModel', 0, vehicle)
                                    local netOk, netId = Trusted.pcall(
                                        privatePinnedNative('NetworkGetNetworkIdFromEntity'), vehicle
                                    )
                                    report('AntiMonitorInjection', Trusted.string.format('Player tried to use monitor injection (V140): %s / %s', Trusted.tostring(model), Trusted.tostring(netOk and Trusted.type(netId) == 'number' and netId or 0)))
                                end
                            end
                            state.magnetoAirborneStreaks = airborneStreaks
                            state.vehicleHealth = state.vehicleHealthNext
                            state.vehicleHealthNext = {}
                            if magnetoHeld then
                                confirm(
                                    'Magneto', 'magneto-airborne', 3, 9000,
                                    'Player tried to use magneto (V141)', 'entity'
                                )
                            end
                            if attachOn then
                                for vehicle, firstOwnedAt in Trusted.pairs(state.ownedVehicles) do
                                    local stillExists = native('DoesEntityExist', false, vehicle)
                                    if not stillExists
                                        or (detectionNow - firstOwnedAt) % 4294967296 > 60000
                                    then
                                        state.ownedVehicles[vehicle] = nil
                                    else
                                        local owner = native('NetworkGetEntityOwner', -1, vehicle)
                                        if owner ~= -1 and owner ~= playerId then
                                            state.ownedVehicles[vehicle] = nil
                                            local attached = native('GetEntityAttachedTo', 0, vehicle)
                                            if attached ~= 0 and native('DoesEntityExist', false, attached)
                                                and native('IsEntityAPed', false, attached)
                                                and native('IsPedAPlayer', false, attached) and attached ~= ped
                                            then
                                                detachAndDeleteEntity(vehicle)
                                                report('AntiAttachVehicles',
                                                    'Player tried to attach vehicles (V142)')
                                            end
                                        end
                                    end
                                end
                            else
                                state.ownedVehicles = {}
                            end
                            state.knownVehicles = currentVehicles
                            state.vehiclePoolBaselineReady = true
                        end
                        if monitorOn then
                            for poolIndex = 1, 2 do
                                local entityType = poolIndex == 1 and 1 or 3
                                local pool = native('GetGamePool', {}, poolIndex == 1 and 'CPed' or 'CObject')
                                local known = poolIndex == 1 and state.monitorKnownPeds or state.monitorKnownObjects
                                if Trusted.type(pool) == 'table' and #pool <= 4096 then
                                    local current, fresh = Trusted.poolNewEntities(pool, known)
                                    for index = 1, #fresh do
                                        local entity = fresh[index]
                                        if native('GetEntityScript', nil, entity) == 'monitor' then
                                            local model = native('GetEntityModel', 0, entity)
                                            if Trusted.type(model) == 'number'
                                                and not (entityType == 1 and Trusted.TxAdminWildAttackModels[model % 4294967296])
                                            then
                                                local netOk, netId = Trusted.pcall(
                                                    privatePinnedNative('NetworkGetNetworkIdFromEntity'), entity
                                                )
                                                report('AntiMonitorInjection', Trusted.string.format('Player tried to use monitor injection (V143): %d / %s / %s', entityType, Trusted.tostring(model), Trusted.tostring(netOk and Trusted.type(netId) == 'number' and netId or 0)))
                                            end
                                        end
                                    end
                                    if poolIndex == 1 then state.monitorKnownPeds = current
                                    else state.monitorKnownObjects = current end
                                end
                            end
                        else
                            state.monitorKnownPeds = nil
                            state.monitorKnownObjects = nil
                        end
                    else
                        state.knownVehicles = {}
                        state.ownedVehicles = {}
                        state.vehicleHealth = {}
                        state.vehicleHealthNext = {}
                        state.magnetoAirborneStreaks = {}
                        state.vehiclePoolBaselineReady = false
                        resetStrike('isolated-vehicle')
                    end

                    if Trusted.PROFILER_SCOPES then legacySection('legacy:isolatedVehicle') end
                    if enabled('AntiSpawnIsolatedVehicles') and inVehicle then
                        local currentVehicle = native('GetVehiclePedIsIn', 0, ped, false)
                        local populationType = currentVehicle ~= 0
                            and native('GetEntityPopulationType', 0, currentVehicle) or 0
                        local firstObservedVehicle = currentVehicle ~= 0
                            and state.vehiclePoolBaselineReady
                            and state.knownVehicles[currentVehicle] ~= true
                        if firstObservedVehicle
                            and (populationType == 6 or populationType == 7)
                            and native('GetPedInVehicleSeat', 0, currentVehicle, -1) == ped
                        then
                            local script = native('GetEntityScript', nil, currentVehicle)
                            if Trusted.type(script) == 'string' and script ~= '' then
                                local resourceKnown = trustedSessionState.resourceCatalogReady
                                    and trustedSessionState.expectedResources[script] == true
                                    or not trustedSessionState.resourceCatalogReady
                                        and state.knownResources[script] == true
                                if script == '_cfx_internal' or not resourceKnown
                                    or native('GetResourceState', 'missing', script) == 'missing'
                                then
                                    local model = native('GetEntityModel', 0, currentVehicle)
                                    local preserveAuthorizedVehicle = Trusted.HasActionGrant(
                                        'entity',
                                        'CreateVehicleServerSetter',
                                        model
                                    )
                                    if not preserveAuthorizedVehicle then deleteVehicle(currentVehicle) end
                                    report('AntiSpawnIsolatedVehicles', Trusted.string.format('Player tried to spawn isolated vehicles (V144): %s / %s', Trusted.tostring(model), script))
                                end
                            end
                        end
                    end
            return true
        end
        while true do
            waitForGameplayDetection('legacyMain', slotClock.cycle())
            nextWeaponOwnershipContext, nextVehicleModificationContext, nextSoloSessionContext = nil, nil, nil
            local cycleOk, cycleError = true, nil
            local proceed
            do
                local sliceOk, sliceResult = Trusted.pcall(sliceMovement)
                cycleOk, proceed = sliceOk, sliceOk and sliceResult == true
                if not sliceOk then cycleError = sliceResult end
                if Trusted.PROFILER_SCOPES_ANY and legacySectionOpen then legacySection(nil) end
            end
            if proceed then
                waitForGameplayDetection('legacyMain', slotClock.within(SLOTS.legacyPed - SLOTS.legacyMovement), true)
                if sliceReady(true) then
                    local sliceOk, sliceResult = Trusted.pcall(slicePed)
                    cycleOk, proceed = sliceOk, sliceOk and sliceResult == true
                    if not sliceOk then cycleError = sliceResult end
                    if Trusted.PROFILER_SCOPES_ANY and legacySectionOpen then legacySection(nil) end
                else
                    proceed = false
                end
            end
            if proceed then
                waitForGameplayDetection('legacyMain', slotClock.within(SLOTS.legacyWeaponScan - SLOTS.legacyMovement), true)
                weaponPrefetch = nil
                do
                    local prefetchState = suite.states
                    local prefetchCatalog = Trusted.type(prefetchState) == 'table' and prefetchState.weaponCatalog or nil
                    if Trusted.type(prefetchCatalog) == 'table' and #prefetchCatalog > 0
                        and (enabled('AntiWeaponSpawner') or enabled('WeaponBlacklist'))
                    then
                        local dueAt = prefetchState.weaponInventoryNextCheckAt
                        if dueAt == 0 or (native('GetGameTimer', 0) + 50 - dueAt) % 4294967296 < 2147483648 then
                            local prefetchPed = native('PlayerPedId', 0)
                            local hasFn = privatePinnedNative('HasPedGotWeapon')
                            local clipFn = privatePinnedNative('GetAmmoInClip')
                            if prefetchPed ~= 0 and Trusted.type(hasFn) == 'function'
                                and Trusted.type(clipFn) == 'function'
                            then
                                local job = { ped = prefetchPed, catalog = prefetchCatalog, owned = {}, next = 1 }
                                while true do
                                    if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin('legacy:prefetchSlice') end
                                    local sliceOk, finished = Trusted.pcall(
                                        weaponPrefetchSlice, job, WEAPON_PREFETCH_SLICE, hasFn, clipFn
                                    )
                                    if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end
                                    if not sliceOk then break end
                                    if finished then
                                        weaponPrefetch = job
                                        break
                                    end
                                    waitForGameplayDetection('legacyMain', 0, true)
                                    if native('PlayerPedId', 0) ~= prefetchPed
                                        or prefetchState.weaponCatalog ~= prefetchCatalog
                                    then
                                        break
                                    end
                                end
                            end
                        end
                    end
                end
                if sliceReady(true) then
                    local sliceOk, sliceResult = Trusted.pcall(sliceWeaponScan)
                    cycleOk, proceed = sliceOk, sliceOk and sliceResult == true
                    if not sliceOk then cycleError = sliceResult end
                    if Trusted.PROFILER_SCOPES_ANY and legacySectionOpen then legacySection(nil) end
                else
                    proceed = false
                end
            end
            if proceed then
                waitForGameplayDetection('legacyMain', slotClock.within(SLOTS.legacyWeaponHits - SLOTS.legacyMovement), true)
                if sliceReady(true) then
                    local sliceOk, sliceResult = Trusted.pcall(sliceWeaponHits)
                    cycleOk, proceed = sliceOk, sliceOk and sliceResult == true
                    if not sliceOk then cycleError = sliceResult end
                    if Trusted.PROFILER_SCOPES_ANY and legacySectionOpen then legacySection(nil) end
                else
                    proceed = false
                end
            end
            if proceed then
                waitForGameplayDetection('legacyMain', slotClock.within(SLOTS.legacySession - SLOTS.legacyMovement), true)
                if sliceReady() then
                    local sliceOk, sliceResult = Trusted.pcall(sliceSession)
                    cycleOk, proceed = sliceOk, sliceOk and sliceResult == true
                    if not sliceOk then cycleError = sliceResult end
                    if Trusted.PROFILER_SCOPES_ANY and legacySectionOpen then legacySection(nil) end
                else
                    proceed = false
                end
            end
            if proceed then
                waitForGameplayDetection('legacyMain', slotClock.within(SLOTS.legacyVehicle - SLOTS.legacyMovement), true)
                if sliceReady(true) then
                    local sliceOk, sliceResult = Trusted.pcall(sliceVehicle)
                    cycleOk, proceed = sliceOk, sliceOk and sliceResult == true
                    if not sliceOk then cycleError = sliceResult end
                    if Trusted.PROFILER_SCOPES_ANY and legacySectionOpen then legacySection(nil) end
                else
                    proceed = false
                end
            end
            if not cycleOk or nextWeaponOwnershipContext == nil then
                if weaponOwnershipContext ~= nil or nextWeaponOwnershipContext ~= nil then
                    local resetOk, resetError = Trusted.pcall(resetStrike, 'weapon-state-ownership')
                    if not resetOk then cycleOk, cycleError = false, resetError end
                end
                weaponOwnershipContext = nil
            else
                weaponOwnershipContext = nextWeaponOwnershipContext
            end
            if Trusted.PROFILER_SCOPES_ANY and legacySectionOpen then legacySection(nil) end
            if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin('legacy:tail') end
            vehicleModificationContext = cycleOk and nextVehicleModificationContext or nil
            soloSessionContext = cycleOk and nextSoloSessionContext or nil
            if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end
            if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin('legacy:commit') end
            commitGameplayDetection('legacyMain', cycleOk, cycleError)
            if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end
        end
    end, 'legacyMain')

    local aimPollFast = true
    local aimFastSince = 0
    threadRuntime.create(function() LPH_ATTRIBUTES(PRESET(FAST))
        local function aimSample(aimIntervalFast)
            local ped = native('PlayerPedId', 0)
            local playerId = native('PlayerId', -1)
            if ped == 0 or playerId < 0 then return end
            local state = suite.states
            local now = native('GetGameTimer', 0)
            local weapon = native('GetSelectedPedWeapon', -1569615261, ped)
            local rotation = native('GetGameplayCamRot', nil, 2)
            local freeAiming = native('IsPlayerFreeAiming', false, playerId)
            local aimingNow = freeAiming == true or native('IsAimCamActive', false) == true
            if not aimingNow then
                aimPollFast = false
                aimFastSince = 0
            else
                if not aimPollFast or aimFastSince == 0 then aimFastSince = now end
                aimPollFast = true
            end
            local aimMayJudge = aimIntervalFast and aimFastSince ~= 0
                and (now - aimFastSince) % 4294967296 >= 1000
            if freeAiming and rotation and state.lastCamRot and aimMayJudge then
                local yawDelta = Trusted.math.abs((rotation.z - state.lastCamRot.z + 180.0) % 360.0 - 180.0)
                local pitchDelta = Trusted.math.abs((rotation.x - state.lastCamRot.x + 180.0) % 360.0 - 180.0)
                local delta = yawDelta + pitchDelta
                local inputX = Trusted.math.max(
                    Trusted.math.abs(native('GetControlNormal', 0, 0, 1)),
                    Trusted.math.abs(native('GetDisabledControlNormal', 0, 0, 1))
                )
                local inputY = Trusted.math.max(
                    Trusted.math.abs(native('GetControlNormal', 0, 0, 2)),
                    Trusted.math.abs(native('GetDisabledControlNormal', 0, 0, 2))
                )
                local input = inputX + inputY
                state.aimSnap = delta > 12.0 and input < 0.001 and (state.aimSnap + 1) or 0
                if state.aimSnap >= 3 then
                    report('AimBot', 'Player tried to use aimbot (V145)')
                end
            elseif not freeAiming then
                state.aimSnap = 0
                state.lastCamRot = nil
            elseif not aimMayJudge then
                state.aimSnap = 0
            end
            if rotation then state.lastCamRot = rotation end

            if native('GetIsTaskActive', false, ped, 299) then state.aimLastWeaponBlocked = now end
            local collisionNormal = native('GetCollisionNormalOfLastHitForEntity', nil, ped)
            if collisionNormal and #collisionNormal > 0 then state.aimLastCollision = now end
            if state.aimLastWeapon ~= weapon then state.aimLastWeaponChanged = now end
            state.aimLastWeapon = weapon

            if not aimMayJudge then
                state.aimSteadyFrames = 0
                state.aimLastFov = 0
                return
            end

            if not native('IsAimCamActive', false)
                or not native('GetPedConfigFlag', false, ped, 78, true)
                or native('IsPedInCover', false, ped, 0)
                or (now - state.aimLastWeaponBlocked) % 4294967296 <= 1000
                or (now - state.aimLastWeaponChanged) % 4294967296 <= 1000
                or (now - state.aimLastCollision) % 4294967296 <= 1000
                or native('IsGameplayCamShaking', false)
                    and (native('IsPedInAnyVehicle', false, ped, false)
                        or native('GetFollowPedCamViewMode', 0) ~= 4
                        or not freeAiming)
                or not native('IsUsingKeyboard', false, 0)
                or native('IsEntityInAir', false, ped)
            then
                return
            end
            local weaponGroup = native('GetWeapontypeGroup', 0, weapon)
            if weaponGroup == -1212426201 or weaponGroup == -1569042529 or not rotation then return end
            local heading = native('GetGameplayCamRelativeHeading', 0.0)
            local currentFov = native('GetGameplayCamFov', 0.0)
            local input = Trusted.math.abs(native('GetDisabledControlNormal', 0.0, 0, 1))
                + Trusted.math.abs(native('GetDisabledControlNormal', 0.0, 0, 2))
            if state.aimLastFov ~= 0 and Trusted.math.abs(currentFov - state.aimLastFov) < 0.05 then
                state.aimSteadyFrames = state.aimSteadyFrames + 1
            else
                state.aimSteadyFrames = 0
            end
            if state.aimReferenceCamRot and state.aimSteadyFrames > 3 then
                local yawDelta = Trusted.math.abs(rotation.z - state.aimReferenceCamRot.z)
                local headingDelta = Trusted.math.abs(heading - state.aimReferenceHeading)
                if yawDelta > 0.005 and headingDelta == 0.0 and input == 0.0
                    and state.aimLastInput == 0.0
                then
                    state.aimInternalStrikes = state.aimInternalStrikes + 1
                else
                    state.aimInternalStrikes = 0
                end
            else
                state.aimInternalStrikes = 0
            end
            if state.aimInternalStrikes >= 10 then
                confirm(
                    'AimBot', 'aimbot-steady-fov', 5, 8000,
                    'Player tried to use aimbot (V146)'
                )
                state.aimInternalStrikes = 0
            end
            state.aimLastInput = input
            state.aimLastFov = currentFov
            state.aimReferenceCamRot = rotation
            state.aimReferenceHeading = heading
        end
        while true do
            local aimIntervalFast = aimPollFast
            waitForGameplayDetection(
                'aimBot',
                aimIntervalFast and Trusted.math.random(75, 135) or Trusted.math.random(900, 1100)
            )
            local cycleOk, cycleError = true, nil
            local aimBotActive
            local batchStartedAt = native('GetGameTimer', 0)
            while true do
                aimBotActive = isDetectionEnabled('AimBot')
                if aimBotActive then
                    local sampleScope = false
                    if Trusted.PROFILER_SCOPES then sampleScope = Trusted.profilerScopeBegin('sample:aimBot') == true end
                    cycleOk, cycleError = Trusted.pcall(aimSample, aimIntervalFast)
                    if sampleScope and Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end
                else
                    suite.states.aimSnap = 0
                    suite.states.lastCamRot = nil
                    suite.states.aimReferenceCamRot = nil
                    suite.states.aimSteadyFrames = 0
                    suite.states.aimInternalStrikes = 0
                end
                if not cycleOk or not aimBotActive then break end
                aimIntervalFast = aimPollFast
                local nextWaitMs = aimIntervalFast and Trusted.math.random(75, 135)
                    or Trusted.math.random(900, 1100)
                if (native('GetGameTimer', 0) - batchStartedAt) % 4294967296 + nextWaitMs
                    > Trusted.GAMEPLAY_SAMPLE_BATCH_MS
                then
                    break
                end
                waitForGameplayDetection('aimBot', nextWaitMs, true)
            end
            commitGameplayDetection('aimBot', cycleOk, cycleError)
            if not aimBotActive then Trusted.Citizen.Wait(9000) end
        end
    end, 'aimBot')

    do
        local FC = {
            pollMinMs = 800, pollMaxMs = 1200, maxGapMs = 1800, samples = 3, windowMs = 6000,
            disabledWaitMs = 2000, resourceGraceMs = 2000, scriptCamSettleMs = 2000,
            inputMin = 0.5, camStepMin = 3.0, pedStepMax = 1.2, alignMin = 0.8, lookInputMax = 0.05,
            footMinDist = 2.0, vehicleMinDist = 15.0, footScriptCamDist = 25.0, vehicleScriptCamDist = 50.0,
            instrumentationCacheMs = 10000,
            prev = nil, lastScriptCamAt = nil, instrumentationCheckedAt = nil, uninstrumented = true,
        }

        local NR, guarded = {}, Trusted.pcall
        function FC.resolveNatives()
            local names = {
                'GetGameTimer', 'PlayerPedId', 'GetFinalRenderedCamCoord', 'GetFinalRenderedCamRot', 'GetEntityCoords',
                'GetRenderingCam', 'IsPedInAnyVehicle', 'GetDisabledControlNormal', 'GetFollowPedCamViewMode',
                'IsFirstPersonAimCamActive', 'GetPedBoneCoords', 'IsEntityOnScreen',
            }
            for index = 1, #names do
                NR[names[index]] = privatePinnedNative(names[index])
            end
        end

        function FC.elapsed(now, since)
            return since ~= nil and (now - since) % 4294967296 or 4294967296
        end

        function FC.clear()
            resetStrike('freecam-input')
            resetStrike('freecam-look-away')
        end

        function FC.uninstrumentedClientCode(now)
            if FC.elapsed(now, FC.instrumentationCheckedAt) < FC.instrumentationCacheMs then
                return FC.uninstrumented
            end
            FC.instrumentationCheckedAt = now
            local found = false
            local count = native('GetNumResources', 0)
            for index = 0, count - 1 do
                local name = native('GetResourceByFindIndex', nil, index)
                if Trusted.type(name) == 'string' and name ~= 'Wails' and name ~= 'monitor'
                    and native('GetResourceState', 'missing', name) == 'started'
                    and native('GetResourceMetadata', nil, name, 'wails_shared_integration', 0) ~= '6'
                    and (native('GetNumResourceMetadata', 1, name, 'client_script') > 0
                        or native('GetNumResourceMetadata', 1, name, 'shared_script') > 0)
                then
                    found = true
                    break
                end
            end
            FC.uninstrumented = found
            return found
        end
        Trusted.UninstrumentedClientCode = FC.uninstrumentedClientCode

        function FC.skipped(now, ped, scriptCam, renderingCam, settling)
            return settling
                or FC.elapsed(now, trustedSessionState.installedCameraActionAt) < FC.resourceGraceMs
                or native('IsPedDeadOrDying', true, ped, true) or native('IsEntityDead', true, ped)
                or native('NetworkIsInSpectatorMode', true) or native('IsPlayerSwitchInProgress', true)
                or native('IsCutscenePlaying', true)
                or Trusted.foreignNuiFocusExcuses()
                or native('IsScreenFadedOut', true) or native('IsScreenFadingOut', true)
                or native('IsScreenFadingIn', true)
                or native('IsCinematicCamRendering', true) or native('IsCinematicIdleCamRendering', true)
                or native('IsGameplayHintActive', true)
                or scriptCam and (trustedSessionState.installedCameras[renderingCam] ~= nil
                    or Trusted.IsWhitelistedFreeCamera(renderingCam)
                    or native('IsCamInterpolating', true, renderingCam))
        end

        function FC.sample() LPH_ATTRIBUTES(PRESET(FAST))
            local ok, now = guarded(NR.GetGameTimer)
            if not ok then now = 0 end
            local ped
            ok, ped = guarded(NR.PlayerPedId)
            if not ok then ped = 0 end
            local cam
            ok, cam = guarded(NR.GetFinalRenderedCamCoord)
            if not ok then cam = nil end
            local rot
            ok, rot = guarded(NR.GetFinalRenderedCamRot, 2)
            if not ok then rot = nil end
            local pos = nil
            if ped ~= 0 then
                ok, pos = guarded(NR.GetEntityCoords, ped)
                if not ok or not pos then pos = nil end
            end
            local renderingCam
            ok, renderingCam = guarded(NR.GetRenderingCam)
            if not ok then renderingCam = -1 end
            local scriptCam = renderingCam ~= -1
            local prev = FC.prev
            FC.prev = nil
            if not cam or not rot or not pos then return FC.clear() end
            FC.prev = { at = now, ped = ped, cam = cam, pos = pos }
            local contiguous = prev ~= nil and prev.ped == ped and (now - prev.at) % 4294967296 <= FC.maxGapMs
            if not contiguous then FC.clear() end
            local lastScriptCamAt = FC.lastScriptCamAt
            local settling = not scriptCam
                and (lastScriptCamAt ~= nil and (now - lastScriptCamAt) % 4294967296 or 4294967296) < FC.scriptCamSettleMs
            if scriptCam then FC.lastScriptCamAt = now end
            if scriptCam and FC.skipped(now, ped, scriptCam, renderingCam, settling) then
                return FC.clear()
            end

            local inVehicleRead
            ok, inVehicleRead = guarded(NR.IsPedInAnyVehicle, ped, false)
            if not ok then inVehicleRead = true end
            local inVehicle = inVehicleRead == true
            local attributionComplete = scriptCam and not FC.uninstrumentedClientCode(now)
            local yaw = rot.z * Trusted.math.pi / 180.0
            local pitch = rot.x * Trusted.math.pi / 180.0

            local inputHit, inputDetail = false, nil
            if contiguous then
                local ud, lr
                ok, ud = guarded(NR.GetDisabledControlNormal, 0, 31)
                if not ok then ud = 0.0 end
                ok, lr = guarded(NR.GetDisabledControlNormal, 0, 30)
                if not ok then lr = 0.0 end
                local ex, ey, expected, dx, dy, camStep, pedStep
                if Trusted.math.max(Trusted.math.abs(ud), Trusted.math.abs(lr)) >= FC.inputMin then
                    ex = -Trusted.math.sin(yaw) * -ud + Trusted.math.cos(yaw) * lr
                    ey = Trusted.math.cos(yaw) * -ud + Trusted.math.sin(yaw) * lr
                    expected = Trusted.math.sqrt(ex * ex + ey * ey)
                    dx, dy = cam.x - prev.cam.x, cam.y - prev.cam.y
                    camStep = Trusted.math.sqrt(dx * dx + dy * dy)
                    local px, py, pz = pos.x - prev.pos.x, pos.y - prev.pos.y, pos.z - prev.pos.z
                    pedStep = Trusted.math.sqrt(px * px + py * py + pz * pz)
                end
                if expected ~= nil
                    and expected > 0.01 and camStep >= FC.camStepMin and pedStep < FC.pedStepMax
                    and (dx * ex + dy * ey) / (camStep * expected) >= FC.alignMin
                then
                    if scriptCam then
                        local cx, cy, cz = cam.x - pos.x, cam.y - pos.y, cam.z - pos.z
                        inputHit = attributionComplete or Trusted.math.sqrt(cx * cx + cy * cy + cz * cz)
                            > (inVehicle and FC.vehicleScriptCamDist or FC.footScriptCamDist)
                    else
                        inputHit = Trusted.math.abs(native('GetDisabledControlNormal', 1.0, 0, 1)) < FC.lookInputMax
                            and Trusted.math.abs(native('GetDisabledControlNormal', 1.0, 0, 2)) < FC.lookInputMax
                    end
                    inputDetail = Trusted.string.format('camera %.2fm, ped %.2fm, %s', camStep, pedStep,
                        scriptCam and 'script camera' or 'gameplay camera')
                end
            end

            local lookHit, lookDetail = false, nil
            if not scriptCam or attributionComplete then
                local target, entity, minDist = nil, ped, FC.footMinDist
                if inVehicle then
                    local vehicle = native('GetVehiclePedIsIn', 0, ped, false)
                    if vehicle ~= 0 and native('GetPedInVehicleSeat', 0, vehicle, -1) == ped
                        and (scriptCam or native('GetFollowVehicleCamViewMode', 4) ~= 4)
                    then
                        target, entity, minDist = native('GetEntityCoords', nil, vehicle), vehicle, FC.vehicleMinDist
                    end
                else
                    local watch = scriptCam
                    if not watch then
                        local viewMode
                        ok, viewMode = guarded(NR.GetFollowPedCamViewMode)
                        if not ok then viewMode = 4 end
                        if viewMode ~= 4 then
                            local aiming
                            ok, aiming = guarded(NR.IsFirstPersonAimCamActive)
                            if not ok then aiming = true end
                            watch = not aiming
                        end
                    end
                    if watch then
                        ok, target = guarded(NR.GetPedBoneCoords, ped, 31086, 0.0, 0.0, 0.0)
                        if not ok then target = nil end
                    end
                end
                if target then
                    local tx, ty, tz = target.x - cam.x, target.y - cam.y, target.z - cam.z
                    local distance = Trusted.math.sqrt(tx * tx + ty * ty + tz * tz)
                    if distance >= minDist then
                        local fx = -Trusted.math.sin(yaw) * Trusted.math.cos(pitch)
                        local fy = Trusted.math.cos(yaw) * Trusted.math.cos(pitch)
                        local fz = Trusted.math.sin(pitch)
                        local facing = (fx * tx + fy * ty + fz * tz) / distance
                        lookHit = false
                        if facing < 0.0 then
                            local onScreen
                            ok, onScreen = guarded(NR.IsEntityOnScreen, entity)
                            if not ok then onScreen = true end
                            lookHit = onScreen ~= true
                        end
                        lookDetail = Trusted.string.format('%.1fm, facing %.2f, %s', distance, facing,
                            scriptCam and 'script camera' or 'gameplay camera')
                    end
                end
            end

            if not scriptCam and (inputHit or lookHit) and FC.skipped(now, ped, scriptCam, renderingCam, settling) then
                return FC.clear()
            end
            if inputHit then
                confirm('AntiFreeCam', 'freecam-input', FC.samples, FC.windowMs,
                    'Player tried to use free cam (V147)',
                    'camera')
            else
                resetStrike('freecam-input')
            end
            if lookHit then
                confirm('AntiFreeCam', 'freecam-look-away', FC.samples, FC.windowMs,
                    'Player tried to use free cam (V148)', 'camera')
            else
                resetStrike('freecam-look-away')
            end
        end

        threadRuntime.create(function() LPH_ATTRIBUTES(PRESET(FAST))
            FC.resolveNatives()
            while true do
                local active = isDetectionEnabled('AntiFreeCam')
                waitForGameplayDetection(
                    'freeCam',
                    active and Trusted.math.random(FC.pollMinMs, FC.pollMaxMs) or FC.disabledWaitMs
                )
                local cycleOk, cycleError = true, nil
                if active then
                    local timerOk, batchStartedAt = guarded(NR.GetGameTimer)
                    if not timerOk then batchStartedAt = 0 end
                    while true do
                        local sampleScope = false
                        if Trusted.PROFILER_SCOPES then sampleScope = Trusted.profilerScopeBegin('sample:freeCam') == true end
                        cycleOk, cycleError = Trusted.pcall(FC.sample)
                        if sampleScope and Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end
                        if not cycleOk then break end
                        if not isDetectionEnabled('AntiFreeCam') then
                            break
                        end
                        local nextWaitMs = Trusted.math.random(FC.pollMinMs, FC.pollMaxMs)
                        local nowMs
                        timerOk, nowMs = guarded(NR.GetGameTimer)
                        if not timerOk then nowMs = 0 end
                        if (nowMs - batchStartedAt) % 4294967296 + nextWaitMs
                            > Trusted.GAMEPLAY_SAMPLE_BATCH_MS
                        then
                            break
                        end
                        waitForGameplayDetection('freeCam', nextWaitMs, true)
                    end
                else
                    FC.prev = nil
                end
                commitGameplayDetection('freeCam', cycleOk, cycleError)
            end
        end, 'freeCam')
    end

    do
        local IC = {
            pollMs = 500, openPollMs = 40, disabledWaitMs = 2000, maxGapMs = 800, probeCloseMarginMs = 100,
            focusMs = 1500, restMinMs = 6000, restMaxMs = 10000,
            clickSettleMs = 120, fireGraceMs = 3000, v1Hits = 2, v1WindowMs = 60000,
            lookMin = 0.02, rotMin = 0.05, lookPollMs = 200, moveSilenceMs = 1000, v3Hits = 8, v3WindowMs = 30000,
            probeMinMs = 20000, probeMaxMs = 40000, probeSetAfterMs = 80, probeJudgeAfterMs = 350,
            probeCalibrations = 2, v4Hits = 3, v4WindowMs = 300000, admitGraceMs = 30000,
            handSettleMs = 120, handHitchMs = 200, quietWaitMaxMs = 30000,
            retryMinMs = 3000, retryMaxMs = 6000, quickRetries = 3, quickRetryCount = 0,
            tabbedOut = false, hot = false, owned = false, mode = nil, openedAt = nil,
            nextOpenAt = nil, nextProbeAt = nil, prev = nil, hand = nil, quietSince = nil,
            moveSeq = 0, lastMoveAt = nil, pendingClickAt = nil, lastFireAt = nil,
            v3Calibrated = false, v4Answers = 0, probe = nil,
        }

        local NR, guarded = {}, Trusted.pcall
        function IC.resolveNatives()
            local names = {
                'GetGameTimer', 'PlayerPedId', 'GetNuiCursorPosition', 'GetGameplayCamCoord', 'GetFinalRenderedCamRot',
                'IsControlPressed', 'IsDisabledControlPressed', 'IsPedDeadOrDying', 'IsEntityDead',
                'NetworkIsInSpectatorMode', 'IsPlayerSwitchInProgress', 'IsCutscenePlaying', 'IsPauseMenuActive',
                'IsScreenFadedOut', 'IsScreenFadingOut', 'IsScreenFadingIn', 'GetRenderingCam',
            }
            for index = 1, #names do
                NR[names[index]] = privatePinnedNative(names[index])
            end
        end

        function IC.elapsed(now, since) LPH_ATTRIBUTES(PRESET(FAST))
            return since ~= nil and (now - since) % 4294967296 or 4294967296
        end

        function IC.reached(now, at)
            return at == nil or (now - at) % 4294967296 < 2147483648
        end

        function IC.angle(a, b)
            local delta = Trusted.math.abs(a - b) % 360.0
            return delta > 180.0 and 360.0 - delta or delta
        end

        function IC.now()
            local fn = privatePinnedNative('GetGameTimer')
            if Trusted.type(fn) ~= 'function' then return nil end
            local ok, value = Trusted.pcall(fn)
            return ok and Trusted.type(value) == 'number' and value or nil
        end

        function IC.notify(armed)
            if Trusted.type(webrtcBrowserCapability) == 'string' then
                sendWebrtcNuiMessage({ type = 'internal_cheat_probe', data = { armed = armed == true } })
            end
        end

        function IC.clear()
            IC.pendingClickAt = nil
            if not IC.hot then return end
            IC.hot = false
            resetStrike('internal-cheat-v1')
            resetStrike('internal-cheat-v3')
        end

        function IC.open(now, mode)
            native('SetNuiFocus', nil, true, mode == 'probe')
            native('SetNuiFocusKeepInput', nil, true)
            IC.owned, IC.mode, IC.openedAt = true, mode, now
            IC.pendingClickAt, IC.probe, IC.look = nil, nil, nil
            IC.hand, IC.quietSince = mode == 'probe' and { dirty = false } or nil, nil
            trustedSessionState.nuiFocusOwned = true
            IC.notify(true)
        end

        function IC.close(now)
            if not IC.owned then return end
            local mode = IC.mode
            IC.owned, IC.mode, IC.probe, IC.pendingClickAt, IC.hand = false, nil, nil, nil, nil
            trustedSessionState.nuiFocusOwned = false
            IC.notify(false)
            native('SetNuiFocus', nil, false, false)
            native('SetNuiFocusKeepInput', nil, false)
            if mode == 'probe' then
                IC.nextProbeAt = now + Trusted.math.random(IC.probeMinMs, IC.probeMaxMs)
            else
                IC.nextOpenAt = now + Trusted.math.random(IC.restMinMs, IC.restMaxMs)
            end
        end

        function IC.blocked(now, ped) LPH_ATTRIBUTES(PRESET(FAST))
            local admittedAt = trustedSessionState.sessionAdmittedAt
            if IC.tabbedOut
                or Trusted.type(webrtcBrowserCapability) ~= 'string'
                or admittedAt == 0 or IC.elapsed(now, admittedAt) < IC.admitGraceMs
            then
                return true
            end
            local ok, value = guarded(NR.IsPedDeadOrDying, ped, true)
            if not ok or value then return true end
            ok, value = guarded(NR.IsEntityDead, ped)
            if not ok or value then return true end
            ok, value = guarded(NR.NetworkIsInSpectatorMode)
            if not ok or value then return true end
            ok, value = guarded(NR.IsPlayerSwitchInProgress)
            if not ok or value then return true end
            ok, value = guarded(NR.IsCutscenePlaying)
            if not ok or value then return true end
            ok, value = guarded(NR.IsPauseMenuActive)
            if not ok or value then return true end
            ok, value = guarded(NR.IsScreenFadedOut)
            if not ok or value then return true end
            ok, value = guarded(NR.IsScreenFadingOut)
            if not ok or value then return true end
            ok, value = guarded(NR.IsScreenFadingIn)
            if not ok or value then return true end
            ok, value = guarded(NR.GetRenderingCam)
            return ok and value ~= -1
        end

        function IC.trackTabOut(prev, contiguous, cx, cy, cam) LPH_ATTRIBUTES(PRESET(FAST))
            if not contiguous or prev.cx == 0 or cx == 0 then return end
            local camMoved = cam.x ~= prev.cam.x or cam.y ~= prev.cam.y or cam.z ~= prev.cam.z
            if IC.tabbedOut then
                if camMoved then IC.tabbedOut = false end
            elseif (cx ~= prev.cx or cy ~= prev.cy) and not camMoved then
                IC.tabbedOut = true
            end
        end

        function IC.judgeClick(now, v1)
            local at = IC.pendingClickAt
            if at == nil then return end
            local clickAge = IC.elapsed(now, at)
            if clickAge < IC.clickSettleMs then return end
            IC.pendingClickAt = nil
            if v1 and IC.elapsed(now, IC.lastFireAt) > clickAge + IC.fireGraceMs then
                IC.hot = true
                confirm('AntiInternalCheatV1', 'internal-cheat-v1', IC.v1Hits, IC.v1WindowMs,
                    'Player tried to use internal cheat v1 (V149)')
            end
        end

        function IC.judgeLook(now, cx, cy, rot, v3) LPH_ATTRIBUTES(PRESET(FAST))
            if not v3 then IC.look = nil return end
            local base = IC.look
            if base ~= nil and IC.elapsed(now, base.at) < IC.lookPollMs then return end
            IC.look = { at = now, cx = cx, cy = cy, rot = rot, moveSeq = IC.moveSeq }
            if base == nil or IC.elapsed(now, base.at) > IC.maxGapMs + IC.lookPollMs then return end
            local lookX = native('GetDisabledControlNormal', 0.0, 0, 1)
            local lookY = native('GetDisabledControlNormal', 0.0, 0, 2)
            local realLook = Trusted.math.max(Trusted.math.abs(lookX), Trusted.math.abs(lookY)) >= IC.lookMin
            local rotated = IC.angle(rot.x, base.rot.x) + IC.angle(rot.z, base.rot.z) >= IC.rotMin
            local cursorMoved = cx ~= base.cx or cy ~= base.cy
            if not (realLook and rotated and cursorMoved) or native('IsUsingKeyboard', false, 0) ~= true then
                return
            end
            if IC.moveSeq ~= base.moveSeq then
                IC.v3Calibrated = true
                resetStrike('internal-cheat-v3')
            elseif IC.v3Calibrated and IC.elapsed(now, IC.lastMoveAt) >= IC.moveSilenceMs then
                IC.hot = true
                confirm('AntiInternalCheatV3', 'internal-cheat-v3', IC.v3Hits, IC.v3WindowMs,
                    'Player tried to use internal cheat v3 (V150)')
            end
        end

        function IC.lookActive() LPH_ATTRIBUTES(PRESET(FAST))
            local lookX = native('GetDisabledControlNormal', 0.0, 0, 1)
            local lookY = native('GetDisabledControlNormal', 0.0, 0, 2)
            return Trusted.math.max(Trusted.math.abs(lookX), Trusted.math.abs(lookY)) >= IC.lookMin
        end

        function IC.mouseQuiet(now) LPH_ATTRIBUTES(PRESET(FAST))
            if not IC.lookActive() then
                IC.quietSince = nil
                return true
            end
            local since = IC.quietSince
            if since == nil then
                IC.quietSince = now
                return false
            end
            return IC.elapsed(now, since) >= IC.quietWaitMaxMs
        end

        function IC.probeAllowed(now, ped)
            return IC.elapsed(now, IC.lastFireAt) > 1500
                and not native('IsPlayerFreeAiming', false, native('PlayerId', 0))
                and not native('IsPedShooting', false, ped)
                and not native('IsControlPressed', false, 0, 25)
                and IC.mouseQuiet(now)
        end

        function IC.watchHand(now, cx, cy) LPH_ATTRIBUTES(PRESET(FAST))
            local hand = IC.hand
            if hand == nil or hand.dirty then return end
            local last = hand.at
            hand.at = now
            if last ~= nil and IC.elapsed(now, last) > IC.handHitchMs then
                hand.dirty = true
                return
            end
            local probe = IC.probe
            if probe == nil then
                if hand.cx ~= nil and (cx ~= hand.cx or cy ~= hand.cy or IC.lookActive()) then
                    hand.dirty = true
                end
                hand.cx, hand.cy = cx, cy
                return
            end
            if IC.elapsed(now, probe.at) < IC.handSettleMs then return end
            if hand.settledX == nil then
                hand.settledX, hand.settledY = cx, cy
                return
            end
            if cx ~= hand.settledX or cy ~= hand.settledY or IC.lookActive() then hand.dirty = true end
        end

        function IC.retryProbeSoon(now)
            if IC.quickRetryCount >= IC.quickRetries then
                IC.quickRetryCount = 0
                return
            end
            IC.quickRetryCount = IC.quickRetryCount + 1
            IC.nextProbeAt = now + Trusted.math.random(IC.retryMinMs, IC.retryMaxMs)
        end

        function IC.runProbe(now, age, cx, cy, v4)
            local probe = IC.probe
            if probe == nil then
                if age < IC.probeSetAfterMs then return end
                local tx = 0.4 + Trusted.math.random() * 0.2
                local ty = 0.4 + Trusted.math.random() * 0.2
                probe = {
                    seq = IC.moveSeq, cx = cx, cy = cy, at = now,
                    axisX = native('GetControlNormal', 0.0, 0, 239),
                    axisY = native('GetControlNormal', 0.0, 0, 240),
                }
                IC.probe = probe
                native('SetCursorLocation', nil, tx, ty)
                return
            end
            if IC.elapsed(now, probe.at) < IC.probeJudgeAfterMs then return end
            local taken = (cx ~= probe.cx or cy ~= probe.cy)
                and (native('GetControlNormal', 0.0, 0, 239) ~= probe.axisX
                    or native('GetControlNormal', 0.0, 0, 240) ~= probe.axisY)
            local handTouched = IC.hand ~= nil and IC.hand.dirty
            local inconclusive = false
            if taken then
                if IC.moveSeq ~= probe.seq then
                    IC.v4Answers = IC.v4Answers + 1
                    resetStrike('internal-cheat-v4')
                    IC.quickRetryCount = 0
                elseif handTouched then
                    inconclusive = true
                elseif IC.v4Answers >= IC.probeCalibrations and v4 then
                    IC.quickRetryCount = 0
                    confirm('AntiInternalCheatV4', 'internal-cheat-v4', IC.v4Hits, IC.v4WindowMs,
                        'Player tried to use internal cheat v4 (V151)')
                end
            end
            IC.close(now)
            if inconclusive then IC.retryProbeSoon(now) end
        end

        function IC.sample() LPH_ATTRIBUTES(PRESET(FAST))
            local ok, now = guarded(NR.GetGameTimer)
            if not ok then now = 0 end
            local ped
            ok, ped = guarded(NR.PlayerPedId)
            if not ok then ped = 0 end
            local cx, cy
            local cursorOk, cursorX, cursorY = guarded(NR.GetNuiCursorPosition)
            if cursorOk and Trusted.type(cursorX) == 'number' and Trusted.type(cursorY) == 'number' then
                cx, cy = cursorX, cursorY
            end
            local cam
            ok, cam = guarded(NR.GetGameplayCamCoord)
            if not ok then cam = nil end
            local prev = IC.prev
            IC.prev = nil
            if cx == nil or not cam or ped == 0 then
                IC.close(now)
                return IC.clear()
            end
            IC.prev = { at = now, ped = ped, cx = cx, cy = cy, cam = cam }
            local contiguous = prev ~= nil and prev.ped == ped and (now - prev.at) % 4294967296 <= IC.maxGapMs
            if not contiguous then IC.clear() end
            IC.trackTabOut(prev, contiguous, cx, cy, cam)
            local pressed
            ok, pressed = guarded(NR.IsControlPressed, 0, 24)
            if not (ok and pressed) then ok, pressed = guarded(NR.IsDisabledControlPressed, 0, 24) end
            if ok and pressed then IC.lastFireAt = now end

            if IC.nextOpenAt == nil then
                IC.nextOpenAt = now + Trusted.math.random(IC.restMinMs, IC.restMaxMs)
                IC.nextProbeAt = now + Trusted.math.random(IC.probeMinMs, IC.probeMaxMs)
            end
            local nextProbeAt, nextOpenAt = IC.nextProbeAt, IC.nextOpenAt
            local probeDue = nextProbeAt == nil or (now - nextProbeAt) % 4294967296 < 2147483648
            local openDue = nextOpenAt == nil or (now - nextOpenAt) % 4294967296 < 2147483648
            if not IC.owned and not IC.hot and not probeDue and not openDue then return end
            local v1 = enabled('AntiInternalCheatV1')
            local v3 = enabled('AntiInternalCheatV3')
            local v4 = enabled('AntiInternalCheatV4')
            if not IC.owned and not IC.hot
                and not (v4 and probeDue)
                and not ((v1 or v3) and openDue)
            then
                return
            end
            local rot
            ok, rot = guarded(NR.GetFinalRenderedCamRot, 2)
            if not ok or not rot then
                IC.prev = nil
                IC.close(now)
                return IC.clear()
            end
            local blocked = IC.blocked(now, ped)
            if IC.owned then
                local age = IC.elapsed(now, IC.openedAt)
                local probing = IC.mode == 'probe'
                if blocked or not contiguous then
                    IC.close(now)
                    IC.clear()
                elseif age >= (probing and IC.probeSetAfterMs + IC.probeJudgeAfterMs + IC.probeCloseMarginMs or IC.focusMs)
                    or probing and not v4 or not probing and not (v1 or v3)
                then
                    IC.close(now)
                elseif probing then
                    IC.watchHand(now, cx, cy)
                    IC.runProbe(now, age, cx, cy, v4)
                else
                    IC.judgeClick(now, v1)
                    IC.judgeLook(now, cx, cy, rot, v3)
                end
                return
            end
            if blocked or not contiguous or native('IsNuiFocused', true) then
                IC.clear()
                return
            end
            if v4 and IC.reached(now, IC.nextProbeAt) and IC.probeAllowed(now, ped) then
                IC.open(now, 'probe')
            elseif (v1 or v3) and IC.reached(now, IC.nextOpenAt) then
                IC.open(now, 'input')
            end
        end

        function IC.authorized(data)
            return Trusted.type(data) == 'table' and Trusted.type(webrtcBrowserCapability) == 'string'
                and data.browserCapability == webrtcBrowserCapability
        end

        internalRegisterNUICallback('internal_cheat_mousedown', function(data, cb)
            local accepted = IC.authorized(data)
            if Trusted.type(cb) == 'function' then Trusted.pcall(cb, { success = accepted }) end
            if accepted and IC.owned and IC.mode == 'input' and IC.pendingClickAt == nil then
                IC.pendingClickAt = IC.now()
            end
        end)

        internalRegisterNUICallback('internal_cheat_mousemove', function(data, cb)
            local accepted = IC.authorized(data)
            if Trusted.type(cb) == 'function' then Trusted.pcall(cb, { success = accepted }) end
            if accepted and IC.owned then
                IC.moveSeq = IC.moveSeq + 1
                IC.lastMoveAt = IC.now()
            end
        end)

        internalAddEventHandler('onClientResourceStop', function(stoppedResource)
            if stoppedResource ~= native('GetCurrentResourceName', nil) or not IC.owned then return end
            IC.close(IC.now() or 0)
        end)

        threadRuntime.create(function() LPH_ATTRIBUTES(PRESET(FAST))
            IC.resolveNatives()
            while true do
                local active = isDetectionEnabled('AntiInternalCheatV1')
                    or isDetectionEnabled('AntiInternalCheatV3')
                    or isDetectionEnabled('AntiInternalCheatV4')
                waitForGameplayDetection(
                    'internalCheat',
                    not active and IC.disabledWaitMs or IC.owned and IC.openPollMs or IC.pollMs
                )
                local cycleOk, cycleError = true, nil
                if active then
                    local timerOk, batchStartedAt = guarded(NR.GetGameTimer)
                    if not timerOk then batchStartedAt = 0 end
                    while true do
                        local sampleScope = false
                        if Trusted.PROFILER_SCOPES then sampleScope = Trusted.profilerScopeBegin('sample:internalCheat') == true end
                        cycleOk, cycleError = Trusted.pcall(IC.sample)
                        if sampleScope and Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end
                        if not cycleOk then break end
                        if not (isDetectionEnabled('AntiInternalCheatV1')
                            or isDetectionEnabled('AntiInternalCheatV3')
                            or isDetectionEnabled('AntiInternalCheatV4'))
                        then
                            break
                        end
                        local nextWaitMs = IC.owned and IC.openPollMs or IC.pollMs
                        local nowMs
                        timerOk, nowMs = guarded(NR.GetGameTimer)
                        if not timerOk then nowMs = 0 end
                        if (nowMs - batchStartedAt) % 4294967296 + nextWaitMs
                            > Trusted.GAMEPLAY_SAMPLE_BATCH_MS
                        then
                            break
                        end
                        waitForGameplayDetection('internalCheat', nextWaitMs, true)
                    end
                else
                    IC.close(native('GetGameTimer', 0))
                    IC.prev = nil
                end
                if not cycleOk then IC.close(native('GetGameTimer', 0)) end
                commitGameplayDetection('internalCheat', cycleOk, cycleError)
            end
        end, 'internalCheat')
    end

    threadRuntime.create(function()
        local luaMenuWhitelistCache = { policy = nil, set = {} }
        while true do
            waitForGameplayDetection(
                'luaMenu',
                trustedSessionState.sessionAdmittedAt == 0 and 1000 or Trusted.math.random(8500, 11500)
            )
            local cycleOk, cycleError = true, nil
            if trustedSessionState.sessionAdmittedAt ~= 0 and enabled('AntiLuaMenu') then
                cycleOk, cycleError = Trusted.pcall(function() LPH_ATTRIBUTES(PRESET(FAST))
                    local policy = trustedSessionState.legacyDetectionPolicy
                    if luaMenuWhitelistCache.policy ~= policy then
                        local set = {}
                        for _, allowed in Trusted.ipairs(policy.LuaMenuWhitelist or {}) do
                            set[Trusted.string.lower(allowed)] = true
                        end
                        luaMenuWhitelistCache = { policy = policy, set = set }
                    end
                    local whitelistSet = luaMenuWhitelistCache.set
                    for i = 1, #suite.menuTextures do
                        local texture = suite.menuTextures[i]
                        local textureAllowed, textureStateIntact = textureBaselineAuthority(
                            'contains', suite.states, texture
                        )
                        if textureStateIntact ~= true and reportTamper then
                            reportTamper('wails-private-state-leak', 'texture-baseline-read')
                        end
                        if whitelistSet[texture] then
                            textureAllowed = true
                        end
                        if not textureAllowed
                            and native('HasStreamedTextureDictLoaded', false, texture)
                            and not Trusted.installedStateHeld('menu-texture', nil, nil, texture)
                        then
                            confirm(
                                'AntiLuaMenu', 'menu-texture:' .. texture, 2, 25000,
                                'Player tried to use lua menu (V152): ' .. texture
                            )
                            break
                        end
                    end
                end)
            end
            commitGameplayDetection('luaMenu', cycleOk, cycleError)
        end
    end, 'luaMenu')
end)()




;(function()
    local honeypotEvents = {
        'HCheat:TempDisableDetection',
        'adminmenu:allowall',
        'antilynx8:crashuser',
        'antilynxr4:crashuser',
        'antilynxr4:crashuser1',
        'shilling=yet5',
        'shilling=yet7',
    }

    for index = 1, #honeypotEvents do
        local eventName = honeypotEvents[index]
        Trusted.pcall(function()
            privatePinnedNative('RegisterNetEvent')(eventName)
            internalAddEventHandler(eventName, function()
                trustedBanPlayer(
                    'AntiTriggerClientEvent',
                    'Player tried to trigger client event (V153)'
                )
            end)
        end)
    end
end)()












threadRuntime.create(function()
    local state = {
        ped = 0,
        safeCoords = nil,
        universalWarns = 0,
        universalWindowAt = 0,
        lastCoords = nil,
        lastCoordsAt = nil,
        settleUntil = 0,
        armed = false,
        ragdollSince = nil,
        externalRagdoll = false,
    }

    local PN = {}
    do
        local names = {
            'CanPedRagdoll',
            'DoesEntityExist',
            'GetEntityCollisionDisabled',
            'GetEntityCoords',
            'GetEntityHeading',
            'GetEntityHeightAboveGround',
            'GetEntityMatrix',
            'GetEntitySpeed',
            'GetEntityVelocity',
            'GetFinalRenderedCamCoord',
            'GetFinalRenderedCamRot',
            'GetFollowPedCamViewMode',
            'GetGamePool',
            'GetGameTimer',
            'GetPedParachuteState',
            'HasCollisionLoadedAroundEntity',
            'IsAimCamActive',
            'IsCutscenePlaying',
            'IsEntityAttached',
            'IsEntityInAir',
            'IsEntityInWater',
            'IsEntityPositionFrozen',
            'IsFirstPersonAimCamActive',
            'IsPedClimbing',
            'IsPedDeadOrDying',
            'IsPedFalling',
            'IsPedGettingUp',
            'IsPedInAnyVehicle',
            'IsPedInParachuteFreeFall',
            'IsPedJumping',
            'IsPedOnFoot',
            'IsPedRagdoll',
            'IsPedReloading',
            'IsPedRunning',
            'IsPedRunningRagdollTask',
            'IsPedShooting',
            'IsPedSprinting',
            'IsPedSwimming',
            'IsPedVaulting',
            'IsPedWalking',
            'IsPlayerClimbing',
            'IsPlayerFreeAiming',
            'IsPlayerSwitchInProgress',
            'IsPlayerTargettingAnything',
            'IsScreenFadedOut',
            'PlayerId',
            'PlayerPedId',
        }
        for index = 1, #names do
            PN[names[index]] = privatePinnedNative(names[index])
        end
    end

    local SETTLE_MS = 8000
    local EXTERNAL_PED_RADIUS = 2.5
    local EXTERNAL_VEHICLE_RADIUS = 8.0
    local EXTERNAL_MOVING_VEHICLE_RADIUS = 25.0
    local EXTERNAL_MOVING_VEHICLE_SPEED = 5.0
    local EXTERNAL_RAGDOLL_MAX_MS = 20000

    local function externalBodyNear(ped, coords, previous)
        local function distance(at)
            local nearest = #(at - coords)
            if previous then nearest = Trusted.math.min(nearest, #(at - previous)) end
            return nearest
        end
        for _, other in Trusted.ipairs(PN.GetGamePool('CPed') or {}) do
            if other ~= ped and distance(PN.GetEntityCoords(other)) <= EXTERNAL_PED_RADIUS then
                return true
            end
        end
        for _, vehicle in Trusted.ipairs(PN.GetGamePool('CVehicle') or {}) do
            local gap = distance(PN.GetEntityCoords(vehicle))
            if gap <= EXTERNAL_VEHICLE_RADIUS or (gap <= EXTERNAL_MOVING_VEHICLE_RADIUS
                and PN.GetEntitySpeed(vehicle) >= EXTERNAL_MOVING_VEHICLE_SPEED)
            then
                return true
            end
        end
        return false
    end

    local function beginSettleWindow()
        state.settleUntil = PN.GetGameTimer() + SETTLE_MS
    end

    local function settling(now)
        if state.settleUntil == 0 then return false end
        local remaining = (state.settleUntil - now) % 4294967296
        if remaining > 0 and remaining < 2147483648 then return true end
        state.settleUntil = 0
        return false
    end

    local function resetCurrentNoClip(ped, preserveEvidence)
        state.ped = ped or 0
        state.ragdollSince = nil
        state.externalRagdoll = false
        state.teleportSettle = nil
        if preserveEvidence == true then return end
        state.safeCoords = nil
        state.universalWarns = 0
        state.universalWindowAt = PN.GetGameTimer()
        state.lastCoords = nil
        state.lastCoordsAt = nil
    end

    local HEADING = {
        toleranceDeg = 0.6, wideToleranceDeg = 8.0, wideMaxSpeed = 0.5, wideBand = false,
        movedDeg = 0.05, confirm = 3, hitWindowMs = 4000, combatGraceMs = 5000,
        ped = 0, rot = nil, cam = nil, hits = 0, lastHitAt = 0,
    }
    local GROUND = {
        confirm = 2, rayUp = 5.0, rayDown = 20.0,
        flags = 19,
        offsets = {
            { 0.0, 0.0 }, { 3.0, 0.0 }, { -3.0, 0.0 }, { 0.0, 3.0 }, { 0.0, -3.0 },
            { 2.1, 2.1 }, { -2.1, 2.1 }, { 2.1, -2.1 }, { -2.1, -2.1 },
        },
        ped = 0, hits = 0,
    }

    local function headingDelta(a, b)
        local diff = Trusted.math.abs(a - b) % 360.0
        if diff > 180.0 then diff = 360.0 - diff end
        return diff
    end

    local function sampleHeading(ped, now)
        local rot = PN.GetEntityHeading(ped) % 360.0
        local cam = PN.GetFinalRenderedCamRot(2).z % 360.0
        local lastRot, lastCam, lastPed = HEADING.rot, HEADING.cam, HEADING.ped
        HEADING.ped, HEADING.rot, HEADING.cam = ped, rot, cam
        if lastRot == nil or lastPed ~= ped then
            HEADING.hits = 0
            return
        end
        if headingDelta(rot, lastRot) <= HEADING.movedDeg or headingDelta(cam, lastCam) <= HEADING.movedDeg then
            return
        end
        if PN.IsPedWalking(ped) or PN.IsPedRunning(ped)
            or PN.IsPedSprinting(ped)
            or PN.GetFollowPedCamViewMode() == 4
            or PN.IsPlayerFreeAiming(PN.PlayerId())
            or PN.IsPlayerTargettingAnything(PN.PlayerId())
            or PN.IsAimCamActive()
            or PN.IsFirstPersonAimCamActive()
            or PN.IsPedShooting(ped)
            or PN.IsPedReloading(ped)
            or (Trusted.type(Trusted.ownShotAt) == 'number'
                and (now - Trusted.ownShotAt) % 4294967296 <= HEADING.combatGraceMs)
            or (PN.IsPedSwimming(ped) and PN.IsEntityInWater(ped))
        then
            HEADING.hits = 0
            return
        end
        local gap = headingDelta(rot, cam)
        if gap >= HEADING.toleranceDeg
            and (not HEADING.wideBand
                or gap >= HEADING.wideToleranceDeg
                or PN.GetEntitySpeed(ped) >= HEADING.wideMaxSpeed)
        then
            HEADING.hits = 0
            return
        end
        if HEADING.hits > 0 and (now - HEADING.lastHitAt) % 4294967296 > HEADING.hitWindowMs then
            HEADING.hits = 0
        end
        HEADING.hits = HEADING.hits + 1
        HEADING.lastHitAt = now
        if HEADING.hits >= HEADING.confirm then
            HEADING.hits = 0
            trustedBanPlayer('NoClip', 'Player tried to use noclip (V17)')
        end
    end

    local function groundBelow(ped) LPH_ATTRIBUTES(PRESET(FAST))
        local coords = PN.GetEntityCoords(ped)
        local startRay = privatePinnedNative('StartShapeTestRay')
        local readRay = privatePinnedNative('GetShapeTestResult')
        local pending = false
        for i = 1, #GROUND.offsets do
            local x = coords.x + GROUND.offsets[i][1]
            local y = coords.y + GROUND.offsets[i][2]
            local ray = startRay(
                x, y, coords.z + GROUND.rayUp, x, y, coords.z - GROUND.rayDown, GROUND.flags, ped, 0
            )
            local ready, hit = readRay(ray)
            if ready ~= 2 then
                pending = true
            elseif hit == true or hit == 1 then
                return true
            end
        end
        if pending then return nil end
        return false
    end

    local function sampleGround(ped) LPH_ATTRIBUTES(PRESET(FAST))
        if GROUND.ped ~= ped then
            GROUND.ped, GROUND.hits = ped, 0
        end
        if PN.IsPedRagdoll(ped) or PN.IsPedFalling(ped) or PN.IsPedSwimming(ped)
            or PN.IsPedClimbing(ped) or PN.IsEntityAttached(ped)
            or PN.IsEntityPositionFrozen(ped) or PN.IsScreenFadedOut()
            or PN.IsPedInParachuteFreeFall(ped)
            or PN.GetPedParachuteState(ped) > 0
            or not PN.HasCollisionLoadedAroundEntity(ped)
        then
            GROUND.hits = 0
            return
        end
        local ground = groundBelow(ped)
        if ground == nil then return end
        if ground then
            GROUND.hits = 0
            return
        end
        GROUND.hits = GROUND.hits + 1
        if GROUND.hits >= GROUND.confirm then
            GROUND.hits = 0
            trustedBanPlayer('NoClip', 'Player tried to use noclip (V18)')
        end
    end

    local function resetNoClipExtras()
        HEADING.ped, HEADING.rot, HEADING.cam, HEADING.hits = 0, nil, nil, 0
        GROUND.ped, GROUND.hits = 0, 0
    end

    local function sampleNoClipExtras()
        local ped = PN.PlayerPedId()
        if ped == 0 or not PN.DoesEntityExist(ped)
            or PN.IsPedDeadOrDying(ped, true)
            or PN.IsPedInAnyVehicle(ped, false)
            or PN.IsCutscenePlaying()
            or PN.IsPlayerSwitchInProgress()
        then
            resetNoClipExtras()
            return
        end
        sampleHeading(ped, PN.GetGameTimer())
        sampleGround(ped)
    end

    local function universalTeleportSettling(ped, coords, now, height)
        if Trusted.installedMovementRebase(coords, now, ped, 'variants', state.lastCoords) then
            state.teleportSettle = { at = now, coords = coords }
            state.safeCoords = nil
            state.universalWarns = 0
        end
        local settle = state.teleportSettle
        if not settle then return false end
        local dx, dy = coords.x - settle.coords.x, coords.y - settle.coords.y
        local radius = Trusted.INSTALLED_MOVEMENT_RADIUS
        if (now - settle.at) % 4294967296 >= 3000 or dx * dx + dy * dy > radius * radius
            or height < 1.5 and PN.HasCollisionLoadedAroundEntity(ped)
        then
            state.teleportSettle = nil
            return false
        end
        return true
    end

    local function variantsCheck() LPH_ATTRIBUTES(PRESET(FAST))
        local ped = PN.PlayerPedId()
        local playerId = PN.PlayerId()
        if ped == 0 or not PN.DoesEntityExist(ped)
            or PN.IsPedDeadOrDying(ped, true)
            or PN.IsPedInAnyVehicle(ped, false)
            or PN.IsCutscenePlaying()
            or PN.IsPlayerSwitchInProgress()
            or PN.IsEntityPositionFrozen(ped)
        then
            beginSettleWindow()
            resetCurrentNoClip(ped)
            return
        end
        if state.ped ~= ped then
            beginSettleWindow()
            resetCurrentNoClip(ped, true)
        end

        local height = PN.GetEntityHeightAboveGround(ped)
        local vel = PN.GetEntityVelocity(ped)
        local coords = PN.GetEntityCoords(ped)
        local now = PN.GetGameTimer()
        if (now - state.universalWindowAt) % 4294967296 >= 30000 then
            state.universalWindowAt = now
            state.universalWarns = 0
        end
        local ragdoll = PN.IsPedRagdoll(ped)
        if ragdoll then
            if state.ragdollSince == nil then
                state.ragdollSince = now
                state.externalRagdoll = externalBodyNear(ped, coords, state.lastCoords)
            end
            if state.externalRagdoll
                and (now - state.ragdollSince) % 4294967296 < EXTERNAL_RAGDOLL_MAX_MS
            then
                beginSettleWindow()
            end
        else
            state.ragdollSince = nil
            state.externalRagdoll = false
        end

        if settling(now) then
            state.safeCoords = coords
            state.lastCoords = coords
            state.lastCoordsAt = now
            state.universalWarns = 0
            return
        end

        local falling = PN.IsPedFalling(ped)
        local climbing = PN.IsPedClimbing(ped)
        if climbing
            and not PN.IsPlayerClimbing(playerId)
            and PN.GetEntityCollisionDisabled(ped)
            and not Trusted.installedStateHeld('collision-off', ped)
        then
            trustedBanPlayer('NoClip', 'Player tried to use noclip (V1)')
        end

        local _, _, _, matrixPosition = PN.GetEntityMatrix(ped)
        local camera = PN.GetFinalRenderedCamCoord()
        if matrixPosition and camera and state.safeCoords
            and #(state.safeCoords - matrixPosition) > 0.05
            and #(state.safeCoords - camera) < 0.05
            and PN.GetFollowPedCamViewMode() ~= 0
        then
            trustedBanPlayer('NoClip', 'Player tried to use noclip (V2)')
        end

        if ragdoll and falling and PN.GetEntityCollisionDisabled(ped)
            and not PN.IsPedRunningRagdollTask(ped)
            and not Trusted.installedStateHeld('collision-off', ped)
        then
            trustedBanPlayer('NoClip', 'Player tried to use noclip (V4)')
        end
        if not PN.IsEntityInWater(ped) and PN.IsPedSwimming(ped) then
            trustedBanPlayer('NoClip', 'Player tried to use noclip (V5)')
        end
        if falling and ragdoll
            and PN.IsPedRunningRagdollTask(ped)
            and not PN.CanPedRagdoll(ped)
        then
            trustedBanPlayer('NoClip', 'Player tried to use noclip (V7)')
        end
        if ragdoll and falling
            and not PN.IsPedRunningRagdollTask(ped)
            and not PN.IsPedGettingUp(ped)
        then
            trustedBanPlayer('NoClip', 'Player tried to use noclip (V8)')
        end
        if falling and not ragdoll and PN.IsPedOnFoot(ped)
            and not PN.IsPedRunningRagdollTask(ped)
            and Trusted.math.abs(vel.z) < 0.02 and Trusted.math.abs(vel.y) < 0.02
            and Trusted.math.abs(vel.x) < 0.02
        then
            trustedBanPlayer('NoClip', 'Player tried to use noclip (V9)')
        end
        if falling and not ragdoll and not PN.IsEntityInAir(ped)
            and PN.IsPedRunningRagdollTask(ped)
            and not PN.IsPedGettingUp(ped)
        then
            trustedBanPlayer('NoClip', 'Player tried to use noclip (V11)')
        end

        local universalAnomaly = height > 5 and not falling and not ragdoll
            and PN.IsPedOnFoot(ped)
            and not PN.IsEntityInWater(ped)
            and not PN.IsPedJumping(ped)
            and not PN.IsPedRunningRagdollTask(ped)
            and (PN.IsPedWalking(ped) or PN.IsPedRunning(ped))
        if universalTeleportSettling(ped, coords, now, height) then
            state.universalWarns = 0
        elseif universalAnomaly then
            state.universalWarns = state.universalWarns + 1
            if state.universalWarns >= 3 then
                state.universalWarns = 0
                if state.safeCoords and #(coords - state.safeCoords) > 10.0 then
                    trustedBanPlayer('NoClip', 'Player tried to use noclip (V13)')
                else
                    trustedBanPlayer('NoClip', 'Player tried to use noclip (V14)')
                end
            elseif state.safeCoords then
                privatePinnedNative('SetEntityCoords')(ped, state.safeCoords.x, state.safeCoords.y, state.safeCoords.z, false, false, false, false)
                Trusted.noteOwnMovementReset(state.safeCoords, now, ped)
            end
        else
            state.safeCoords = coords
        end

        local legitimate = climbing or falling or ragdoll
            or PN.IsPlayerClimbing(playerId)
            or PN.IsPedVaulting(ped) or PN.IsPedJumping(ped)
            or PN.IsPedRunningRagdollTask(ped)
            or PN.IsPedSwimming(ped) or PN.IsPedGettingUp(ped)
        local movement = state.lastCoords and #(coords - state.lastCoords) or 0
        local movedForMs = state.lastCoordsAt
            and (now - state.lastCoordsAt) % 4294967296 or 0
        state.lastCoords = coords
        state.lastCoordsAt = now
        if movedForMs > 0 and movedForMs < 10000
            and PN.IsPedOnFoot(ped)
            and PN.GetEntityCollisionDisabled(ped)
            and not legitimate
            and movement / (movedForMs / 1000.0) >= 1.0
            and not Trusted.installedStateHeld('collision-off', ped)
        then
            trustedBanPlayer('NoClip', 'Player tried to use noclip (V15 / Susano)')
        end
    end
    local slotClock = Trusted.newSlotClock(Trusted.GAMEPLAY_SLOTS.noClipV1V15)
    while true do
        waitForGameplayDetection('noClipV1V15', slotClock.cycle())
        local cycleOk, cycleError = true, nil
        local noClipActive = isDetectionEnabled('NoClip')
        if not noClipActive then
            state.armed = false
            resetCurrentNoClip(0)
            resetNoClipExtras()
        else
            if not state.armed then
                state.armed = true
                beginSettleWindow()
            end
            local variantsScope = Trusted.PROFILER_SCOPES and Trusted.profilerScopeBegin('v1v15:variants') == true
            cycleOk, cycleError = Trusted.pcall(variantsCheck, true)
            if variantsScope then Trusted.profilerScopeEnd() end
            local extrasScope = Trusted.PROFILER_SCOPES and Trusted.profilerScopeBegin('v1v15:extras') == true
            local extrasOk = Trusted.pcall(sampleNoClipExtras)
            if extrasScope then Trusted.profilerScopeEnd() end
            if not extrasOk then resetNoClipExtras() end
        end
        commitGameplayDetection('noClipV1V15', cycleOk, cycleError)
        if not noClipActive and clientFullyInitialized then Trusted.Citizen.Wait(9000) end
    end
end, 'noClipV1V15')

;(function()
    local legacyNc = {
        counters = {},
        counterTimes = {},
        lastCoords = nil,
        lastSpeed = 0,
        lastStateValid = false,
        lastSample = nil,
        suspectA = 0,
        lastSafeCoords = nil,
        lastSafeTime = 0,
        warns = 0,
        lastWarnTime = 0,
        ped = 0,
        wasInVehicle = false,
        lastSampleAt = 0,
        heightFreezeValue = nil,
        heightFreezeZ = nil,
        flightPed = 0,
        flightLast = nil,
        flightStreak = 0,
        statePed = 0,
        stateRuns = {},
    }

    local function legacyNcEnabled()
        return isDetectionEnabled('NoClip')
    end

    local legacyNcNative = function(name, fallback, ...) LPH_ATTRIBUTES(PRESET(FAST))
        local fn = protectedDynamicFunctions[name]
        if Trusted.type(fn) ~= 'function' then return fallback end
        if Trusted.PROFILER_SCOPES and Trusted.osClock then
            local timedOk, timedValue = Trusted.diagTimedCall(fn, name, ...)
            return timedOk and timedValue or fallback
        end
        local ok, value = Trusted.pcall(fn, ...)
        return ok and value or fallback
    end

    -- has to stay above 2x the slowest noClipLegacy poll or the check never fires
    local LEGACY_NC_CONFIRM_WINDOW_MS = 6000
    local FROZEN_FLIGHT_MIN_STEP = 3.0
    local FROZEN_FLIGHT_SAMPLES = 3

    local STATE_CAPS = {
        jump = { ms = 4000, samples = 4 },
        fall = { ms = 20000, samples = 10 },
        ragdoll = { ms = 15000, samples = 8 },
        climb = { ms = 20000, samples = 10 },
        vault = { ms = 8000, samples = 4 },
        getup = { ms = 8000, samples = 4 },
    }
    local STATE_RUN_MAX_GAP_MS = 4000
    local STATE_JUMP_MAX_VERTICAL = 2.0
    local STATE_RAGDOLL_MIN_SPEED = 3.0

    local function stateFlag(value) LPH_ATTRIBUTES(PRESET(FAST))
        return value == true or value == 1
    end

    local OUTFIT = {
        components = { 0, 1, 2, 3, 4, 6, 7, 8, 9, 10, 11 },
        props = { 0, 1, 2, 6, 7 },
        knockableProps = { [0] = true, [1] = true },
        everyCycles = 1, cycles = 0,
        witnessWindowMs = 4000,
        settleAfterVehicleMs = 5000,
        maxGapMs = 4000,
        maxRestores = 3,
        restoreWindowMs = 60000,
        suspendMs = 300000,
        ped = 0, model = 0, base = nil, lastAt = 0, lastInVehicleAt = nil,
        restores = {}, suspendedAt = nil,
    }

    function OUTFIT.resolve()
        OUTFIT.drawableFn = privatePinnedNative('GetPedDrawableVariation')
        OUTFIT.textureFn = privatePinnedNative('GetPedTextureVariation')
        OUTFIT.paletteFn = privatePinnedNative('GetPedPaletteVariation')
        OUTFIT.propIndexFn = privatePinnedNative('GetPedPropIndex')
        OUTFIT.propTextureFn = privatePinnedNative('GetPedPropTextureIndex')
        OUTFIT.resolved = true
    end

    function OUTFIT.read(ped) LPH_ATTRIBUTES(PRESET(FAST))
        if not OUTFIT.resolved then OUTFIT.resolve() end
        local guarded = Trusted.pcall
        local drawableFn, textureFn, paletteFn = OUTFIT.drawableFn, OUTFIT.textureFn, OUTFIT.paletteFn
        local components, props = {}, {}
        for _, slot in Trusted.ipairs(OUTFIT.components) do
            local drawableOk, drawable = guarded(drawableFn, ped, slot)
            local textureOk, texture = guarded(textureFn, ped, slot)
            local paletteOk, palette = guarded(paletteFn, ped, slot)
            if not (drawableOk and textureOk and paletteOk)
                or Trusted.type(drawable) ~= 'number' or Trusted.type(texture) ~= 'number'
                or Trusted.type(palette) ~= 'number'
            then
                return nil
            end
            components[slot] = { drawable, texture, palette }
        end
        local propIndexFn, propTextureFn = OUTFIT.propIndexFn, OUTFIT.propTextureFn
        for _, slot in Trusted.ipairs(OUTFIT.props) do
            local indexOk, index = guarded(propIndexFn, ped, slot)
            local textureOk, texture = guarded(propTextureFn, ped, slot)
            if not (indexOk and textureOk) or Trusted.type(index) ~= 'number' or Trusted.type(texture) ~= 'number' then
                return nil
            end
            props[slot] = { index, texture }
        end
        return { components = components, props = props }
    end

    function OUTFIT.diff(base, sig, helmetExempt) LPH_ATTRIBUTES(PRESET(FAST))
        local components, props = {}, {}
        for _, slot in Trusted.ipairs(OUTFIT.components) do
            local was, now = base.components[slot], sig.components[slot]
            if was[1] ~= now[1] or was[2] ~= now[2] then components[#components + 1] = slot end
        end
        for _, slot in Trusted.ipairs(OUTFIT.props) do
            local was, now = base.props[slot], sig.props[slot]
            local knockedOff = OUTFIT.knockableProps[slot] == true and now[1] < 0
            if (was[1] ~= now[1] or was[2] ~= now[2]) and not (slot == 0 and helmetExempt) and not knockedOff then
                props[#props + 1] = slot
            end
        end
        return components, props
    end

    function OUTFIT.step(now, ped, model, ctx)
        local sig = ctx.sig
        if sig == nil or ctx.skip or OUTFIT.ped ~= ped or OUTFIT.model ~= model or OUTFIT.base == nil
            or (now - OUTFIT.lastAt) % 4294967296 > OUTFIT.maxGapMs
        then
            OUTFIT.ped, OUTFIT.model, OUTFIT.base, OUTFIT.lastAt = ped, model, sig, now
            return 'baseline'
        end
        OUTFIT.lastAt = now
        local components, props = OUTFIT.diff(OUTFIT.base, sig, ctx.helmetExempt)
        if #components == 0 and #props == 0 then
            OUTFIT.base = sig
            return 'same'
        end
        if ctx.explained or (ctx.uninstrumentedFn ~= nil and ctx.uninstrumentedFn(now) == true) then
            OUTFIT.base = sig
            return 'explained'
        end
        if OUTFIT.suspendedAt ~= nil then
            if (now - OUTFIT.suspendedAt) % 4294967296 < OUTFIT.suspendMs then
                OUTFIT.base = sig
                return 'parked'
            end
            OUTFIT.suspendedAt = nil
        end
        local kept = {}
        for _, at in Trusted.ipairs(OUTFIT.restores) do
            if (now - at) % 4294967296 < OUTFIT.restoreWindowMs then kept[#kept + 1] = at end
        end
        OUTFIT.restores = kept
        if #kept >= OUTFIT.maxRestores then
            OUTFIT.suspendedAt = now
            OUTFIT.restores = {}
            OUTFIT.base = sig
            return 'parking'
        end
        kept[#kept + 1] = now
        return 'restore', components, props
    end

    function OUTFIT.restore(ped, components, props)
        for _, slot in Trusted.ipairs(components) do
            local was = OUTFIT.base.components[slot]
            legacyNcNative('SetPedComponentVariation', nil, ped, slot, was[1], was[2], was[3])
        end
        for _, slot in Trusted.ipairs(props) do
            local was = OUTFIT.base.props[slot]
            if was[1] < 0 then
                legacyNcNative('ClearPedProp', nil, ped, slot)
            else
                legacyNcNative('SetPedPropIndex', nil, ped, slot, was[1], was[2], true)
            end
        end
    end
    -- END AntiChangeOutfit

    local function legacyNcStrike(name, threshold, windowMs, reason)
        local now = legacyNcNative('GetGameTimer', 0)
        local startedAt = legacyNc.counterTimes[name]
        if not startedAt or (now - startedAt) % 4294967296 > windowMs then
            legacyNc.counterTimes[name] = now
            legacyNc.counters[name] = 0
        end
        legacyNc.counters[name] = (legacyNc.counters[name] or 0) + 1
        if legacyNc.counters[name] >= threshold then
            legacyNc.counters[name] = 0
            legacyNc.counterTimes[name] = now
            trustedBanPlayer('NoClip', reason)
        end
    end

    local function resetLegacyNc()
        legacyNc.counters = {}
        legacyNc.counterTimes = {}
        legacyNc.lastCoords = nil
        legacyNc.lastSpeed = 0
        legacyNc.lastStateValid = false
        legacyNc.lastSample = nil
        legacyNc.suspectA = 0
        legacyNc.lastSafeCoords = nil
        legacyNc.lastSafeTime = 0
        legacyNc.warns = 0
        legacyNc.lastWarnTime = 0
        legacyNc.ped = 0
        legacyNc.wasInVehicle = false
        legacyNc.lastSampleAt = 0
        legacyNc.heightFreezeValue = nil
        legacyNc.heightFreezeZ = nil
    end

    local function legitimateLegacyMovement(ped, jumping, falling, ragdoll, runningRagdoll, climbing, swimming)
        return jumping or falling or ragdoll or runningRagdoll or climbing
            or legacyNcNative('IsPedVaulting', false, ped)
            or swimming
            or legacyNcNative('IsPedSwimmingUnderWater', false, ped)
            or legacyNcNative('IsPedGettingUp', false, ped)
            or legacyNcNative('IsPedInParachuteFreeFall', false, ped)
    end

    privateInternalApis.LegacyDetectionAuthorityFence = (function(
        baseFence, expectedEnabled, expectedNative, expectedStrike, expectedReset, expectedMovement
    )
        local constructionIntact = Trusted.type(baseFence) == 'function'
            and Trusted.type(expectedEnabled) == 'function'
            and Trusted.type(expectedNative) == 'function'
            and Trusted.type(expectedStrike) == 'function'
            and Trusted.type(expectedReset) == 'function'
            and Trusted.type(expectedMovement) == 'function'
        return function(context) LPH_ATTRIBUTES(PRESET(FAST))
            if constructionIntact
                and legacyNcEnabled == expectedEnabled
                and legacyNcNative == expectedNative
                and legacyNcStrike == expectedStrike
                and resetLegacyNc == expectedReset
                and legitimateLegacyMovement == expectedMovement
            then
                return baseFence(context)
            end
            if reportTamper then
                if not constructionIntact then
                    reportTamper('wails-private-state-leak', 'legacy-noclip-majority:base')
                end
                if legacyNcEnabled ~= expectedEnabled then
                    reportTamper('wails-private-state-leak', 'legacy-noclip-local:legacyNcEnabled')
                end
                if legacyNcNative ~= expectedNative then
                    reportTamper('wails-private-state-leak', 'legacy-noclip-local:legacyNcNative')
                end
                if legacyNcStrike ~= expectedStrike then
                    reportTamper('wails-private-state-leak', 'legacy-noclip-local:legacyNcStrike')
                end
                if resetLegacyNc ~= expectedReset then
                    reportTamper('wails-private-state-leak', 'legacy-noclip-local:resetLegacyNc')
                end
                if legitimateLegacyMovement ~= expectedMovement then
                    reportTamper('wails-private-state-leak', 'legacy-noclip-local:legitimateLegacyMovement')
                end
            end
            return false
        end
    end)(
        Trusted.rawget(privateInternalApis, 'LegacyDetectionAuthorityFence'),
        legacyNcEnabled,
        legacyNcNative,
        legacyNcStrike,
        resetLegacyNc,
        legitimateLegacyMovement
    )
    trustedDebugReferenceBaseline.legacyDetectionAuthorityFence =
        privateInternalApis.LegacyDetectionAuthorityFence
    nativeSnapshot.__wailsLegacyDetectionAuthorityFence =
        privateInternalApis.LegacyDetectionAuthorityFence

    threadRuntime.create(function() LPH_ATTRIBUTES(PRESET(FAST))
        local slotClock = Trusted.newSlotClock(Trusted.GAMEPLAY_SLOTS.noClipLegacy)
        local ncSectionOpen = false
        local function ncSection(name) LPH_ATTRIBUTES(PRESET(FAST))
            if ncSectionOpen then
                if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end
                ncSectionOpen = false
            end
            if name ~= nil and Trusted.PROFILER_SCOPES then ncSectionOpen = Trusted.profilerScopeBegin(name) == true end
        end
        local function frozenFlightCheck()
                    local ped = legacyNcNative('PlayerPedId', 0)
                    local coords = ped ~= 0 and legacyNcNative('GetEntityCoords', nil, ped) or nil
                    local frozen = coords and legacyNcNative('IsEntityPositionFrozen', false, ped)
                    local eligible = (frozen == true or frozen == 1)
                        and not Trusted.installedStateHeld('frozen', ped)
                        and not legacyNcNative('IsPedInAnyVehicle', false, ped, false)
                        and not legacyNcNative('IsEntityAttached', false, ped)
                        and not legacyNcNative('IsPedDeadOrDying', false, ped, true)
                        and not legacyNcNative('IsCutscenePlaying', false)
                        and not legacyNcNative('IsPlayerSwitchInProgress', false)
                        and legacyNcNative('GetEntitySpeed', 0, ped) < 1.5
                    if not eligible or legacyNc.flightPed ~= ped then
                        legacyNc.flightPed = ped
                        legacyNc.flightStreak = 0
                        legacyNc.flightLast = eligible and coords or nil
                        return
                    end
                    local last = legacyNc.flightLast
                    legacyNc.flightLast = coords
                    local step = last and #(coords - last) or 0
                    if step < FROZEN_FLIGHT_MIN_STEP then
                        legacyNc.flightStreak = 0
                        return
                    end
                    legacyNc.flightStreak = legacyNc.flightStreak + 1
                    if legacyNc.flightStreak >= FROZEN_FLIGHT_SAMPLES then
                        legacyNc.flightStreak = 0
                        trustedBanPlayer('NoClip', 'Player tried to use noclip (V19)')
                    end
        end
        local function movementStateCheck() LPH_ATTRIBUTES(PRESET(FAST))
                    local ped = legacyNcNative('PlayerPedId', 0)
                    local now = legacyNcNative('GetGameTimer', 0)
                    local eligible = ped ~= 0
                        and legacyNcNative('DoesEntityExist', false, ped)
                        and not legacyNcNative('IsPedInAnyVehicle', false, ped, false)
                        and not legacyNcNative('IsEntityAttached', false, ped)
                        and not legacyNcNative('IsPedDeadOrDying', false, ped, true)
                        and not legacyNcNative('IsCutscenePlaying', false)
                        and not legacyNcNative('IsPlayerSwitchInProgress', false)
                    if not eligible or legacyNc.statePed ~= ped then
                        legacyNc.stateRuns = {}
                        legacyNc.statePed = eligible and ped or 0
                        return
                    end
                    local velocity = legacyNcNative('GetEntityVelocity', nil, ped)
                    local speed = legacyNcNative('GetEntitySpeed', 0, ped)
                    local parachuting = stateFlag(legacyNcNative('IsPedInParachuteFreeFall', false, ped))
                        or legacyNcNative('GetPedParachuteState', 0, ped) > 0
                    local active = {
                        jump = stateFlag(legacyNcNative('IsPedJumping', false, ped))
                            and stateFlag(legacyNcNative('IsEntityInAir', false, ped))
                            and velocity ~= nil
                            and Trusted.math.abs(velocity.z) < STATE_JUMP_MAX_VERTICAL,
                        fall = stateFlag(legacyNcNative('IsPedFalling', false, ped)) and not parachuting,
                        ragdoll = stateFlag(legacyNcNative('IsPedRagdoll', false, ped))
                            and speed >= STATE_RAGDOLL_MIN_SPEED,
                        climb = stateFlag(legacyNcNative('IsPedClimbing', false, ped)),
                        vault = stateFlag(legacyNcNative('IsPedVaulting', false, ped)),
                        getup = stateFlag(legacyNcNative('IsPedGettingUp', false, ped)),
                    }
                    local runs = legacyNc.stateRuns
                    for name, cap in Trusted.pairs(STATE_CAPS) do
                        local run = runs[name]
                        if active[name] ~= true then
                            runs[name] = nil
                        elseif run == nil or (now - run.lastAt) % 4294967296 > STATE_RUN_MAX_GAP_MS then
                            runs[name] = { since = now, lastAt = now, samples = 1 }
                        else
                            run.lastAt = now
                            run.samples = run.samples + 1
                            local heldMs = (now - run.since) % 4294967296
                            if run.samples >= cap.samples and heldMs >= cap.ms then
                                runs[name] = nil
                                trustedBanPlayer('NoClip', 'Player tried to use noclip (V20)')
                            end
                        end
                    end
        end
        local function outfitCheck() LPH_ATTRIBUTES(PRESET(FAST))
                    OUTFIT.cycles = OUTFIT.cycles + 1
                    if (OUTFIT.cycles - 1) % OUTFIT.everyCycles ~= 0 then return end
                    local ped = legacyNcNative('PlayerPedId', 0)
                    local now = legacyNcNative('GetGameTimer', 0)
                    local present = ped ~= 0 and legacyNcNative('DoesEntityExist', false, ped)
                    local inVehicle = present and stateFlag(legacyNcNative('IsPedInAnyVehicle', false, ped, false))
                    local helmetTransition = present and (
                        inVehicle == true
                        or stateFlag(legacyNcNative('IsPedInAnyVehicle', false, ped, true))
                        or stateFlag(legacyNcNative('IsPedGettingIntoAVehicle', false, ped))
                        or stateFlag(legacyNcNative('IsPedWearingHelmet', false, ped))
                        or stateFlag(legacyNcNative('IsPedTakingOffHelmet', false, ped))
                    )
                    if helmetTransition then OUTFIT.lastInVehicleAt = now end
                    local skip = not present
                        or stateFlag(legacyNcNative('IsPedDeadOrDying', false, ped, true))
                        or stateFlag(legacyNcNative('IsCutscenePlaying', false))
                        or stateFlag(legacyNcNative('IsPlayerSwitchInProgress', false))
                    local witnessAt = trustedSessionState.installedOutfitActionAt
                    local verdict, components, props = OUTFIT.step(now, ped, legacyNcNative('GetEntityModel', 0, ped), {
                        skip = skip,
                        sig = not skip and OUTFIT.read(ped) or nil,
                        helmetExempt = helmetTransition == true or (OUTFIT.lastInVehicleAt ~= nil
                            and (now - OUTFIT.lastInVehicleAt) % 4294967296 < OUTFIT.settleAfterVehicleMs),
                        explained = witnessAt ~= nil and (now - witnessAt) % 4294967296 < OUTFIT.witnessWindowMs,
                        uninstrumentedFn = Trusted.UninstrumentedClientCode,
                    })
                    if verdict == 'restore' then
                        OUTFIT.restore(ped, components, props)
                        local slots = ''
                        for _, slot in Trusted.ipairs(components) do slots = slots .. ' c' .. slot end
                        for _, slot in Trusted.ipairs(props) do slots = slots .. ' p' .. slot end
                        Trusted.devLog(Trusted.string.format(
                            'AntiChangeOutfit restored (%d components, %d props:%s)', #components, #props, slots
                        ))
                        trustedBanPlayer('AntiChangeOutfit', 'Player tried to change outfit (V171)')
                    elseif verdict == 'parking' then
                        Trusted.devLog('AntiChangeOutfit parked for five minutes: the outfit keeps being changed')
                    end
        end
        local function legacyNoClipCheck() LPH_ATTRIBUTES(PRESET(FAST))
                    local ped = legacyNcNative('PlayerPedId', 0)
                    if ped == 0 or not legacyNcNative('DoesEntityExist', false, ped) then return end
                    local coords = legacyNcNative('GetEntityCoords', nil, ped)
                    if not coords then return end
                    local playerId = legacyNcNative('PlayerId', -1)
                    local speed = legacyNcNative('GetEntitySpeed', 0, ped)
                    local height = legacyNcNative('GetEntityHeightAboveGround', 0, ped)
                    local dead = legacyNcNative('IsPedDeadOrDying', false, ped, true)
                    local inVehicle = legacyNcNative('IsPedInAnyVehicle', false, ped, false)
                    local vehicle = inVehicle and legacyNcNative('GetVehiclePedIsIn', 0, ped, false) or 0
                    local onFoot = legacyNcNative('IsPedOnFoot', false, ped)
                    local falling = legacyNcNative('IsPedFalling', false, ped)
                    local ragdoll = legacyNcNative('IsPedRagdoll', false, ped)
                    local runningRagdoll = legacyNcNative('IsPedRunningRagdollTask', false, ped)
                    local climbing = legacyNcNative('IsPedClimbing', false, ped)
                    local jumping = legacyNcNative('IsPedJumping', false, ped)
                    local onVehicle = legacyNcNative('IsPedOnVehicle', false, ped)
                    local attached = legacyNcNative('IsEntityAttached', false, ped)
                    local enteringVehicle = legacyNcNative('GetVehiclePedIsEntering', 0, ped)
                    local pedType = legacyNcNative('GetPedType', 0, ped)
                    if dead or legacyNcNative('IsCutscenePlaying', false)
                        or legacyNcNative('IsPlayerSwitchInProgress', false)
                    then
                        resetLegacyNc()
                        legacyNc.ped = ped
                        legacyNc.wasInVehicle = inVehicle
                        return
                    end
                    if legacyNc.ped ~= ped then
                        legacyNc.ped = ped
                        legacyNc.wasInVehicle = inVehicle
                        if legacyNc.lastSample == nil then
                            legacyNc.lastSample = coords
                            legacyNc.lastSampleAt = legacyNcNative('GetGameTimer', 0)
                            return
                        end
                    elseif legacyNc.wasInVehicle ~= inVehicle then
                        resetLegacyNc()
                        legacyNc.ped = ped
                        legacyNc.wasInVehicle = inVehicle
                        legacyNc.lastSample = coords
                        legacyNc.lastSampleAt = legacyNcNative('GetGameTimer', 0)
                        return
                    elseif Trusted.installedMovementRebase(
                        coords, legacyNcNative('GetGameTimer', 0), ped, 'legacy', legacyNc.lastSample
                    ) then
                        resetLegacyNc()
                        legacyNc.ped = ped
                        legacyNc.wasInVehicle = inVehicle
                        legacyNc.lastSample = coords
                        legacyNc.lastSampleAt = legacyNcNative('GetGameTimer', 0)
                        if height < 1.5 then
                            legacyNc.lastSafeCoords = coords
                            legacyNc.lastSafeTime = legacyNc.lastSampleAt
                        end
                        return
                    end

                    local groundOk, foundGround, groundZ =
                        Trusted.pcall(privatePinnedNative('GetGroundZFor_3dCoord'), coords.x, coords.y, coords.z, false)
                    if groundOk and foundGround and Trusted.type(groundZ) == 'number' then
                        local calculatedHeight = coords.z - groundZ
                        local heightDifference = Trusted.math.abs(height - calculatedHeight)
                        if heightDifference > 0.75 and not inVehicle and not dead and not onVehicle
                            and not jumping and not climbing and not falling and not ragdoll
                        then
                            legacyNcStrike(
                                'height-bypass',
                                3,
                                LEGACY_NC_CONFIRM_WINDOW_MS,
                                'Player tried to use noclip (V21)'
                            )
                        end
                    end

                    local swimming = legacyNcNative('IsPedSwimming', false, ped)
                    local waterExempt = swimming
                        or legacyNcNative('IsPedSwimmingUnderWater', false, ped)
                        or legacyNcNative('IsEntityInWater', false, ped)
                    if not inVehicle and not dead and not onVehicle and not jumping and not climbing
                        and not falling and not ragdoll and not waterExempt
                        and legacyNcNative('IsEntityInAir', false, ped) == true
                    then
                        if legacyNc.heightFreezeValue == nil
                            or Trusted.math.abs(height - legacyNc.heightFreezeValue) >= 0.05
                        then
                            legacyNc.heightFreezeValue = height
                            legacyNc.heightFreezeZ = coords.z
                        elseif legacyNc.heightFreezeZ
                            and Trusted.math.abs(coords.z - legacyNc.heightFreezeZ) > 1.0
                        then
                            legacyNcStrike(
                                'height-freeze',
                                3,
                                LEGACY_NC_CONFIRM_WINDOW_MS,
                                'Player tried to use noclip (V22)'
                            )
                        end
                    else
                        legacyNc.heightFreezeValue = nil
                        legacyNc.heightFreezeZ = nil
                    end

                    if inVehicle and vehicle == 0 and not legacyNcNative('GetPedConfigFlag', false, ped, 62, true) then
                        legacyNcStrike('vehicle-bypass', 2, LEGACY_NC_CONFIRM_WINDOW_MS, 'Player tried to use noclip (V23)')
                    end
                    if inVehicle and legacyNcNative('GetVehiclePedIsIn', 0, ped, false) == 0 then
                        legacyNcStrike('vehicle-state-bypass', 3, LEGACY_NC_CONFIRM_WINDOW_MS, 'Player tried to use noclip (V24)')
                    end
                    if falling and not legacyNcNative('GetIsTaskActive', false, ped, 423)
                        and (not runningRagdoll or not ragdoll)
                    then
                        legacyNcStrike('fall-bypass', 3, LEGACY_NC_CONFIRM_WINDOW_MS, 'Player tried to use noclip (V25)')
                    end
                    if falling and ragdoll and runningRagdoll and not legacyNcNative('CanPedRagdoll', true, ped) then
                        legacyNcStrike('ragdoll-bypass', 3, LEGACY_NC_CONFIRM_WINDOW_MS, 'Player tried to use noclip (V26)')
                    end
                    if falling and not legacyNcNative('GetPedConfigFlag', true, ped, 76)
                        and (runningRagdoll or ragdoll)
                        and not legacyNcNative('CanPedRagdoll', true, ped)
                    then
                        legacyNcStrike('fall-config-bypass', 3, LEGACY_NC_CONFIRM_WINDOW_MS, 'Player tried to use noclip (V27)')
                    end

                    local previous = legacyNc.lastSample
                    local sampleNow = legacyNcNative('GetGameTimer', 0)
                    local sampleSeconds = legacyNc.lastSampleAt > 0
                        and Trusted.math.max(
                            0.001,
                            ((sampleNow - legacyNc.lastSampleAt) % 4294967296) / 1000.0
                        ) or 0
                    local displacement = previous and sampleSeconds > 0
                        and #(coords - previous) / sampleSeconds or 0
                    local exemptAB = inVehicle or dead or falling or jumping or ragdoll or climbing
                        or swimming or not onFoot or onVehicle
                    if exemptAB then
                        if legacyNc.suspectA > 0 then legacyNc.suspectA = legacyNc.suspectA - 1 end
                        if onVehicle and displacement > 5.0 and speed < 1.5
                            and legacyNcNative('GetClosestVehicle', 0, coords.x, coords.y, coords.z, 8.0, 0, 70) == 0
                        then
                            legacyNcStrike('on-vehicle-bypass', 3, LEGACY_NC_CONFIRM_WINDOW_MS, 'Player tried to use noclip (V28)')
                        end
                    else
                        if previous and displacement > 5.0 and speed < 1.5 then
                            legacyNc.suspectA = legacyNc.suspectA + 1
                        elseif legacyNc.suspectA > 0 then
                            legacyNc.suspectA = legacyNc.suspectA - 1
                        end
                        if legacyNc.suspectA >= 2 then
                            legacyNc.suspectA = 0
                            legacyNcStrike(
                                'displacement-mismatch', 2, 10000,
                                'Player tried to use noclip (V29)'
                            )
                        end

                    end
                    legacyNc.lastSample = coords
                    legacyNc.lastSampleAt = sampleNow

                    local now = sampleNow
                    local universalExempt = not onFoot or legacyNcNative('IsEntityInWater', false, ped)
                        or legitimateLegacyMovement(ped, jumping, falling, ragdoll, runningRagdoll, climbing, swimming)
                        or dead
                    local walking = legacyNcNative('IsPedWalking', false, ped)
                        or legacyNcNative('IsPedRunning', false, ped)
                    if universalExempt or not walking then
                        if height < 1.5 then
                            legacyNc.lastSafeCoords = coords
                            legacyNc.lastSafeTime = now
                        end
                        if universalExempt then legacyNc.warns = 0 end
                    else
                        if height > 3.5
                            and (now - legacyNc.lastWarnTime) % 4294967296 >= 1500
                        then
                            legacyNc.warns = legacyNc.warns + 1
                            legacyNc.lastWarnTime = now
                            if legacyNc.warns >= 3 then
                                legacyNc.warns = 0
                                legacyNcStrike(
                                    'universal-height', 2, 15000,
                                    'Player tried to use noclip (V30)'
                                )
                            end
                        elseif height < 1.5 then
                            legacyNc.lastSafeCoords = coords
                            legacyNc.lastSafeTime = now
                            legacyNc.warns = 0
                        end

                        if legacyNc.lastSafeCoords then
                            local moved = #(coords - legacyNc.lastSafeCoords)
                            local timeDelta = ((now - legacyNc.lastSafeTime) % 4294967296) / 1000.0
                            local maximumExpected = (speed + 0.5) * timeDelta * 1.3
                            if timeDelta > 0.1 and moved > maximumExpected and moved > 5.0 then
                                legacyNcStrike(
                                    'universal-envelope', 2, 10000,
                                    'Player tried to use noclip (V31)'
                                )
                                legacyNc.lastSafeCoords = coords
                                legacyNc.lastSafeTime = now
                                legacyNc.warns = 0
                            end
                        end
                    end

                    local entityAttached = legacyNcNative('GetEntityAttachedTo', 0, ped)
                    if entityAttached > 0
                        and legacyNcNative('IsEntityPositionFrozen', false, ped)
                        and #(coords - legacyNcNative('GetEntityCoords', coords, entityAttached)) < 0.02
                        and legacyNcNative('NetworkGetNetworkIdFromEntity', -1, entityAttached)
                            == legacyNcNative('NetworkGetNetworkIdFromEntity', -2, ped)
                    then
                        legacyNcStrike(
                            'attached-entity', 3, LEGACY_NC_CONFIRM_WINDOW_MS,
                            'Player tried to use noclip (V32)'
                        )
                    end

                    local vehicleStateValid = not inVehicle
                    if inVehicle and vehicle ~= 0 then
                        vehicleStateValid = legacyNcNative('GetPedInVehicleSeat', 0, vehicle, -1) == ped
                            and not dead
                            and legacyNcNative('GetEntitySpeed', 0, vehicle) < 3
                            and legacyNcNative('IsVehicleStopped', false, vehicle)
                            and (
                                not legacyNcNative('IsVehicleOnAllWheels', true, vehicle)
                                or legacyNcNative('IsEntityPositionFrozen', false, vehicle)
                                    and not Trusted.installedStateHeld('vehicle-frozen', nil, vehicle)
                                or legacyNcNative('GetEntityCollisionDisabled', false, vehicle)
                                    and not Trusted.installedStateHeld('vehicle-collision-off', nil, vehicle)
                            )
                    end
                    local currentStateValid = vehicleStateValid
                        and not onVehicle
                        and (not falling or speed == 0.0)
                        and not attached
                        and pedType ~= 28
                        and (
                            legacyNcNative('IsEntityPositionFrozen', false, ped)
                                and not Trusted.installedStateHeld('frozen', ped)
                            or legacyNcNative('GetEntityCollisionDisabled', false, ped)
                                and not Trusted.installedStateHeld('collision-off', ped)
                            or (height > 4.0 and speed < 1)
                        )
                        and enteringVehicle == 0
                        and not legacyNcNative('IsPedInParachuteFreeFall', false, ped)
                    if legacyNc.lastStateValid and currentStateValid and legacyNc.lastCoords
                        and (Trusted.math.abs(legacyNc.lastSpeed - speed) < 0.05
                            or (speed < 1.2 and legacyNc.lastSpeed < 1.2))
                        and #(legacyNc.lastCoords - coords) > 22.5
                    then
                        legacyNcStrike(
                            'frozen-collision', 2, LEGACY_NC_CONFIRM_WINDOW_MS,
                            'Player tried to use noclip (V33)'
                        )
                    end
                    legacyNc.lastCoords = coords
                    legacyNc.lastSpeed = speed
                    legacyNc.lastStateValid = currentStateValid
        end
        local LATE_OFFSET_MS = Trusted.GAMEPLAY_SLOTS.noClipLegacyLate - Trusted.GAMEPLAY_SLOTS.noClipLegacy
        while true do
            waitForGameplayDetection('noClipLegacy', slotClock.cycle())
            local cycleOk, cycleError = true, nil
            if isDetectionEnabled('NoClip') then
                if Trusted.PROFILER_SCOPES then ncSection('noclip:frozenFlight') end
                local flightOk, flightError = Trusted.pcall(frozenFlightCheck)
                if not flightOk then reportScriptError('gameplay:frozenNoClip', flightError) end
            else
                legacyNc.flightStreak = 0
                legacyNc.flightLast = nil
            end
            if isDetectionEnabled('NoClip') then
                if Trusted.PROFILER_SCOPES then ncSection('noclip:movementState') end
                local stateOk, stateError = Trusted.pcall(movementStateCheck)
                if not stateOk then reportScriptError('gameplay:movementStateAbuse', stateError) end
            else
                legacyNc.stateRuns = {}
                legacyNc.statePed = 0
            end
            if isDetectionEnabled('AntiChangeOutfit') then
                if Trusted.PROFILER_SCOPES then ncSection('noclip:outfit') end
                local outfitOk, outfitError = Trusted.pcall(outfitCheck)
                if not outfitOk then reportScriptError('gameplay:changeOutfit', outfitError) end
            else
                OUTFIT.base, OUTFIT.restores, OUTFIT.suspendedAt = nil, {}, nil
                OUTFIT.cycles = 0
            end
            if Trusted.PROFILER_SCOPES_ANY and ncSectionOpen then ncSection(nil) end
            waitForGameplayDetection('noClipLegacy', slotClock.within(LATE_OFFSET_MS), true)
            local noClipActive = legacyNcEnabled()
            if not noClipActive then
                resetLegacyNc()
            else
                if Trusted.PROFILER_SCOPES then ncSection('noclip:legacy') end
                cycleOk, cycleError = Trusted.pcall(legacyNoClipCheck)
            end
            if Trusted.PROFILER_SCOPES_ANY and ncSectionOpen then ncSection(nil) end
            commitGameplayDetection('noClipLegacy', cycleOk, cycleError)
            if not noClipActive and clientFullyInitialized then Trusted.Citizen.Wait(8000) end
        end
    end, 'noClipLegacy')
end)()

if Trusted.type(Trusted.lockPublicThreadCreation) == 'function' then
    Trusted.lockPublicThreadCreation()
end
