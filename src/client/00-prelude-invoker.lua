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
