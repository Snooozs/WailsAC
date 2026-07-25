-- =============================================================================
-- Wails Anticheat — CLIENT (fused)
-- The order in this file is intentional: invoker → main → webrtc → native-watch. The invoker
-- block MUST run first so it snapshots the natives before anything else in this resource's
-- Lua environment can reassign a global variable.
-- Previously: stuff/client/{invoker,main,webrtc}.lua. [4/4] (native-watch) was added later.
-- =============================================================================

-- `_ENV` is a lexical upvalue, not an ordinary `_G` table member. Capture this fused chunk's
-- actual environment before any other Wails code runs. The dedicated guard below uses only
-- localized FiveM/Lua references, so it can restore this upvalue and report the tamper even after
-- hostile code changed THIS chunk's `_ENV` to nil or to a fake table.
--
-- A separately compiled executor chunk has its own `_ENV` upvalue. Its own `_ENV = nil` does not
-- modify Wails and is intentionally not treated as a Wails compromise; targeting a Wails closure's
-- `_ENV` upvalue is the state this guard protects.
local trustedChunkEnvironment = _ENV

if not LPH_OBFUSCATED then

    LPH_JIT = function(...) return ... end


    LPH_JIT_MAX = function(...) return ... end
    LPH_JIT_ULTRA = function(...) return ... end

    LPH_NO_VIRTUALIZE = function(...) return ... end
    LPH_NO_UPVALUES = function(f) return(function(...) return f(...) end) end
    LPH_ENCFUNC = function(...) return ... end
    LPH_FUNCENC = function(...) return ... end
    LPH_ENCSTR = function(...) return ... end
    LPH_STRENC = function(...) return ... end
    LPH_ENCNUM = function(...) return ... end
    LPH_NUMENC = function(...) return ... end
    LPH_HOOK_FIX = function(...) return ... end
    LPH_CRASH = function() return print(debug.traceback()) end

end

-- ----------------------------------------------------------------------------
-- [1/3] Native invoker — MUST run first.
--
-- Snapshots every enumerable global FUNCTION *and* every global TABLE (Lua's own string/table/
-- math/os/debug libraries, FiveM/CitizenFX framework tables like Citizen/json, etc.) available at
-- this exact moment into Wails.Native. Required metatable-resolved game natives are captured by
-- explicit name immediately afterwards. The resulting snapshot is frozen: a captured function can't be
-- overwritten, an already-captured table's own members can't be overwritten either (one level
-- deep — matches how these libraries are actually shaped, e.g. string.format), and the
-- Wails.Native slot itself can't be replaced wholesale. Framework/stdlib consumers call through
-- Wails.Native; the curated game-native surface is additionally pinned into raw global slots so
-- existing bare calls resolve to the same captured references and can be restored by the watchdog.
--
-- Capturing tables by *reference* alone (without also freezing their contents) would not be
-- enough: `_G.string = nil` doesn't touch the table object our cache still points to, so a
-- bare reference survives that — but `string.format = function() return "" end` mutates the
-- SAME table object we hold a reference to, so a bare reference alone does NOT survive that.
-- Freezing each captured table's members closes that gap too — but ONLY for a hand-picked
-- allowlist of known-static standard-library tables (string/table/math/os/io/debug/json/utf8/
-- coroutine/package). FiveM has special *dynamic* proxy globals (Entity, Player, GlobalState,
-- LocalPlayer) implemented via metatables for live, on-access state lookups, not static data —
-- deep-freezing one of those would silently replace live behavior with a dead snapshot of
-- whatever pairs() happened to enumerate at this exact tick. Anything not on the allowlist gets
-- a bare reference only (still enough to survive `SomeTable = nil`, just not in-place member
-- mutation of that specific table).
--
-- KNOWN LIMIT — method-call syntax bypasses the string freeze: Lua's `(...):format(...)` and
-- `("x"):upper()` colon-call sugar resolves through the *live* string metatable
-- (`getmetatable("").__index`), NOT through our frozen Wails.Native.string proxy. The frozen
-- `string` entry therefore only protects EXPLICIT `Wails.Native.string.format(...)` calls; any
-- `:format`/`:gsub`/etc. colon-call in the codebase still routes through the real `string` table.
-- The watchdog now restores and latches such member mutations, but an explicit
-- Wails.Native.string.<fn>(s, ...) call remains the immediate, no-race path for security logic.
--
-- WHAT THIS PROTECTS AGAINST: something else running in THIS resource's own Lua environment
-- reassigning a bare global, nil-ing out a whole library table, or mutating a library table's
-- members in place — as long as it happens *after* this block's first tick, and as long as our
-- own code actually calls through Wails.Native instead of the bare global. Every blocked
-- overwrite is ALSO reported to the server as a tamper signal (reportTamper below).
--
-- WHAT THIS DOES NOT PROTECT AGAINST:
-- 1. An external, DLL-injected mod menu hooking the actual native dispatch below the Lua VM.
--    The real mitigation is server-authoritative cross-checking — see the server file's
--    live-state section (readPlayerState via OneSync).
-- 2. Tampering that happens *before* this block's first tick. The guard immediately below
--    reports that to the server as an immediate ban (server `wails:bootstrapCompromised`).
-- ----------------------------------------------------------------------------

do
    local requiredPrimitives = {
        'setmetatable', 'pairs', 'next', 'rawget', 'rawset', 'type', 'tostring', 'ipairs',
        'pcall', 'getmetatable', 'TriggerServerEvent', 'RegisterNetEvent', 'AddEventHandler',
        'RegisterNUICallback', 'SendNUIMessage', 'CreateThread', 'Wait',
    }
    for i = 1, #requiredPrimitives do
        local name = requiredPrimitives[i]
        if type(_G[name]) ~= 'function' then
            -- If TriggerServerEvent itself is the broken primitive we can't report it; fail loud.
            if type(TriggerServerEvent) == 'function' then
                TriggerServerEvent('wails:bootstrapCompromised', name)
            else
                error('[Wails] bootstrap compromised: core primitive missing (' .. tostring(name) .. ')')
                QuitGame()
            end
            return
        end
    end
    local requiredTables = {
        'string', 'table', 'math', 'debug', 'json', 'Citizen',
    }
    for i = 1, #requiredTables do
        local name = requiredTables[i]
        if type(_G[name]) ~= 'table' then
            TriggerServerEvent('wails:bootstrapCompromised', name)
            return
        end
    end
end

-- Keep the actual global table itself in a local upvalue. Replacing the public `_G` slot later
-- must not hide a TriggerServerEvent overwrite from the watchdog below.
local globalEnvironment = _G
local bootstrapNext = next
-- VERSION is normally absent, but reviewed injectors use it as a durable alias back to the real
-- global table before destroying the remaining slots. Preserve its boot value (including nil) so
-- creating or replacing that alias is observable even though it was not enumerable in the snapshot.
local trustedVersionGlobal = rawget(globalEnvironment, 'VERSION')

Wails = Wails or {}

-- Forward declaration so freezeTable's __newindex (created before the snapshot runs) can close
-- over the tamper reporter that is only wired up *after* the snapshot captured a trusted
-- TriggerServerEvent reference.
local reportTamper
local frozenTableBackings = {}
local frozenTableProxies = {}

-- Lua's pairs() protocol returns iterator, state, initial-key. Returning a private backing table as
-- the state hands that table straight to the caller (`local _, backing = pairs(proxy)`). Always
-- enumerate a disposable copy instead: callers may mutate the returned state, but never the
-- security-critical source.
local function readonlyPairs(source)
    local copy = {}
    for key, value in bootstrapNext, source do copy[key] = value end
    return bootstrapNext, copy, nil
end

local function freezeTable(name, source)
    local backing = {}
    for k, v in pairs(source) do backing[k] = v end
    local proxy = setmetatable({}, {
        __index = backing,
        __newindex = function(_, key)
            if reportTamper then reportTamper('table-member', key) end
        end,
        __metatable = false,
        __pairs = function() return readonlyPairs(backing) end,
    })
    frozenTableBackings[name] = backing
    frozenTableProxies[name] = proxy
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
            -- The frozen entry is a NEW proxy table. Keep the real global identity separately:
            -- comparing _G.json against nativeSnapshot.json would compare the legitimate original
            -- table with our own proxy and therefore false-positive on every client after 1 second.
            originalTableIdentities[name] = value
            nativeSnapshot[name] = DEEP_FREEZE_TABLES[name] and freezeTable(name, value) or value
        end
    end
end

-- FiveM resolves GTA natives lazily through the environment's __index, so pairs(_G) never sees
-- most of them. Resolve and pin only the security/telemetry surface Wails actually needs plus the
-- concrete shadow targets from the reviewed executor payloads. A name is protected only when this
-- real client build resolved it to a function at boot; unavailable/renamed natives are skipped.
local PROTECTED_DYNAMIC_FUNCTION_NAMES = {
    'GetGameTimer', 'GetCurrentResourceName', 'PlayerPedId', 'PlayerId', 'GetPlayerPed', 'QuitGame',
    'GetVehiclePedIsIn', 'NetworkGetEntityOwner', 'GetEntityModel', 'GetResourceState',
    'GetInvokingResource', 'LoadResourceFile', 'GetNumResourceMetadata', 'ToggleUsePickupsForPlayer',
    'GetGameplayCamRot', 'GetGameplayCamCoord', 'IsControlPressed',
    'IsPedArmed', 'IsPedJumping', 'IsPedDoingBeastJump',
    'NetworkIsInSpectatorMode', 'HasPedGotWeapon', 'GetVehicleNumberPlateText', 'GetWeaponDamageType',
    'GetIsTaskActive', 'IsEntityPlayingAnim', 'GetPedConfigFlag', 'DoesVehicleHaveWeapons',
    'DisableVehicleWeapon', 'GetEntityVelocity', 'GetEntityCoords', 'CancelEvent',
    'SetEntityAsMissionEntity', 'DeleteVehicle', 'IsPedStill', 'DeleteObject', 'DeletePed',
    'DoesEntityExist', 'NetworkGetFirstEntityOwner', 'GetEntityCanBeDamaged', 'GetPlayerInvincible',
    'GetPlayerInvincible_2', 'GetEntityProofs', 'GetUsingnightvision', 'GetEntityHeightAboveGround',
    'GetSelectedPedWeapon', 'RemoveWeaponFromPed', 'GetWeaponDamage', 'HasEntityClearLosToEntity',
    'GetEntitySpeed', 'GetAmmoInPedWeapon', 'IsPedInAnyVehicle', 'GetEntityHealth', 'GetPedArmour',
    'IsPedFalling', 'IsPedRagdoll', 'IsPedRunning', 'IsPedSprinting', 'IsPedStrafing', 'IsPedWalking',
    'IsPedStopped', 'IsPedSwimming', 'IsPedSwimmingUnderWater', 'IsPedDiving', 'IsPedClimbing',
    'IsPedVaulting', 'IsPedOnFoot', 'IsPedOnVehicle', 'IsPedInParachuteFreeFall',
    'IsPedInFlyingVehicle', 'IsPedDucking', 'IsPedGettingUp', 'IsPedGettingIntoAVehicle',
    'IsPedShooting', 'IsPedReloading', 'IsPedInMeleeCombat', 'IsPedDoingDriveby',
    'IsPedAimingFromCover', 'IsPedInCover', 'IsPedCurrentWeaponSilenced', 'IsPedGoingIntoCover',
    'IsPlayerFreeAiming', 'IsPlayerTargettingAnything', 'IsPedDeadOrDying', 'IsEntityDead',
    'IsPedFatallyInjured', 'IsPedInjured', 'IsPedHuman', 'IsPedCuffed', 'IsPedBeingArrested',
    'IsPedBeingJacked', 'IsPedJacking', 'IsEntityInvincible', 'IsPedInAnyPoliceVehicle',
    'IsPedInAnyHeli', 'IsPedInAnyPlane', 'IsPedInAnyBoat', 'IsPedInAnySub', 'IsPedInAnyTaxi',
    'IsPedHangingOnToVehicle', 'IsPedOnMount', 'IsAimCamActive', 'IsFirstPersonAimCamActive',
    'IsGameplayCamRendering', 'SetStateBagValue',
}
local protectedDynamicFunctions = {}
for i = 1, #PROTECTED_DYNAMIC_FUNCTION_NAMES do
    local name = PROTECTED_DYNAMIC_FUNCTION_NAMES[i]
    local value = globalEnvironment[name]
    if type(value) == 'function' then
        nativeSnapshot[name] = value
        protectedDynamicFunctions[name] = value
        rawset(globalEnvironment, name, value)
    end
end

-- Trusted references captured from the snapshot, immune to later global reassignment.
local trustedTriggerServerEvent = nativeSnapshot.TriggerServerEvent
local trustedGetGameTimer = nativeSnapshot.GetGameTimer
local trustedRawget = nativeSnapshot.rawget
local trustedRawset = nativeSnapshot.rawset
local trustedNext = nativeSnapshot.next
local trustedType = nativeSnapshot.type
local trustedPcall = nativeSnapshot.pcall
local trustedTostring = nativeSnapshot.tostring
local trustedTableConcat = nativeSnapshot.table.concat
local trustedTableSort = nativeSnapshot.table.sort
local trustedStringSub = nativeSnapshot.string.sub
local trustedStringByte = nativeSnapshot.string.byte
local trustedStringChar = nativeSnapshot.string.char
local trustedStringFormat = nativeSnapshot.string.format
local trustedMathFloor = nativeSnapshot.math.floor
local trustedMathMin = nativeSnapshot.math.min
local trustedCreateThread = nativeSnapshot.CreateThread
local trustedWait = nativeSnapshot.Wait
-- Runtime APIs that cross a trust boundary are exposed publicly only through wrappers requiring
-- this per-chunk table identity. Wails code passes it explicitly; a normal injected chunk cannot
-- reproduce it merely by calling Wails.Native.*.
local internalApiCapability = {}
-- Keep the dangerous debug primitives private before their public table members are wrapped below.
-- These references power integrity repair; they are never exposed through Wails.Native.
local trustedDebugGetInfo = nativeSnapshot.debug and nativeSnapshot.debug.getinfo
local trustedDebugGetUpvalue = nativeSnapshot.debug and nativeSnapshot.debug.getupvalue
local trustedDebugSetupvalue = nativeSnapshot.debug and nativeSnapshot.debug.setupvalue
local trustedDebugGetHook = nativeSnapshot.debug and nativeSnapshot.debug.gethook
local trustedDebugSetHook = nativeSnapshot.debug and nativeSnapshot.debug.sethook
local trustedDebugGetMetatable = nativeSnapshot.debug and nativeSnapshot.debug.getmetatable
local trustedDebugSetMetatable = nativeSnapshot.debug and nativeSnapshot.debug.setmetatable
local trustedGetMetatable = nativeSnapshot.getmetatable
local trustedStringMetatable = nil
local trustedStringMetatableIndex = nil
local trustedGlobalMetatable = nil
local trustedGlobalMetatableFields = {}
if trustedType(trustedDebugGetMetatable) == 'function' then
    local globalMtOk, globalMt = trustedPcall(trustedDebugGetMetatable, globalEnvironment)
    if globalMtOk and trustedType(globalMt) == 'table' then
        trustedGlobalMetatable = globalMt
        for key, value in trustedNext, globalMt do trustedGlobalMetatableFields[key] = value end
    end
end
if trustedType(trustedGetMetatable) == 'function' then
    local mtOk, mt = trustedPcall(trustedGetMetatable, '')
    if mtOk and trustedType(mt) == 'table' then
        trustedStringMetatable = mt
        trustedStringMetatableIndex = trustedRawget(mt, '__index')
    end
end

local function readClientTimer()
    if trustedType(trustedGetGameTimer) ~= 'function' then return 0 end
    local ok, value = trustedPcall(trustedGetGameTimer)
    if not ok or trustedType(value) ~= 'number' then return 0 end
    return value
end

local MAX_LATCHED_TAMPER_FINDINGS = 16
local latchedTamperFindings = {}
local latchedTamperSet = {}
local pendingTamperFindings = {}
local pendingTamperSet = {}

reportTamper = function(context, key)
    local contextOk, contextText = trustedPcall(trustedTostring, context)
    local keyOk, keyText = trustedPcall(trustedTostring, key)
    if not contextOk or not keyOk then return end
    local finding = contextText .. ':' .. keyText
    if not latchedTamperSet[finding] and #latchedTamperFindings < MAX_LATCHED_TAMPER_FINDINGS then
        latchedTamperSet[finding] = true
        latchedTamperFindings[#latchedTamperFindings + 1] = finding
    end
    if not pendingTamperSet[finding] then
        pendingTamperSet[finding] = true
        pendingTamperFindings[#pendingTamperFindings + 1] = finding
    end
end

-- Keep this tiny guard outside Luraph virtualization: if the fused chunk's `_ENV` upvalue itself
-- is destroyed, the recovery path must not depend on a virtual machine that may consult that same
-- environment. Every callable used after the comparison is a trusted local captured above.
local chunkEnvironmentGuard = LPH_NO_VIRTUALIZE(function()
    while true do
        trustedWait(250)
        if _ENV ~= trustedChunkEnvironment then
            -- SETUPVAL does not index the current environment, so this assignment still works when
            -- `_ENV` is nil. Restore first, then send the guaranteed-ban tamper event directly.
            _ENV = trustedChunkEnvironment
            trustedPcall(reportTamper, 'chunk-environment-upvalue', '_ENV')
            trustedPcall(
                trustedTriggerServerEvent,
                'wails:nativeTampered',
                'aggregate',
                'chunk-environment-upvalue:_ENV'
            )
            return
        end
    end
end)
trustedPcall(trustedCreateThread, chunkEnvironmentGuard)

local function flushTamperReport()
    if #pendingTamperFindings == 0 or trustedType(trustedTriggerServerEvent) ~= 'function' then return end
    trustedPcall(trustedTableSort, pendingTamperFindings)
    local summary = trustedTableConcat(pendingTamperFindings, ',')
    if #summary > 220 then summary = trustedStringSub(summary, 1, 220) end
    pendingTamperFindings = {}
    pendingTamperSet = {}
    trustedPcall(trustedTriggerServerEvent, 'wails:nativeTampered', 'aggregate', summary)
end

-- DetectionConfig is deliberately NOT in this set: wails:init legitimately replaces it every time
-- it fires (reconnect, config push), and __newindex only blocks the SECOND write onward once a
-- slot has a value - the same freeze-on-first-set trap already caught and fixed for Native once
-- before. Its own protection is a private local + watchdog-restored readonly view instead (see
-- detectionConfig/trustedDetectionConfigView below), not this immediate-write guard.
local protectedWailsSlots = { Native = true, Report = true, Transport = true, IsEnabled = true }
local WAILS_METATABLE_LOCK = 'Wails:locked'
local trustedWailsNewIndex = function(t, key, value)
    if protectedWailsSlots[key] and trustedRawget(t, key) ~= nil then
        if reportTamper then reportTamper('wails-api-slot', key) end
        return
    end
    trustedRawset(t, key, value)
end
local wailsMetatable = {
    __newindex = trustedWailsNewIndex,
    __metatable = WAILS_METATABLE_LOCK,
}
local trustedWailsMetatableFields = {
    __newindex = trustedWailsNewIndex,
    __metatable = WAILS_METATABLE_LOCK,
}
-- Never trust another lookup through the public `_G.Wails` slot after this point. `rawset(_G,
-- 'Wails', fake)` bypasses the table metatable completely; a local identity is the only stable
-- root from which the watchdog can restore that public slot instead of accidentally guarding the
-- attacker's replacement table.
local trustedWailsTable = Wails
setmetatable(trustedWailsTable, wailsMetatable)
trustedWailsTable.Native = setmetatable({}, {
    __index = nativeSnapshot,
    __newindex = function(_, key)
        if reportTamper then reportTamper('native', key) end
    end,
    __metatable = false,
    __pairs = function() return readonlyPairs(nativeSnapshot) end,
})

-- Keep the trusted native proxy in a local upvalue. A hostile `rawset(Wails, "Native", fake)`
-- bypasses Wails' __newindex guard, but it cannot rewrite this local reference. The watchdog below
-- restores the public slot for later user detections and reports the tamper through the already
-- captured TriggerServerEvent reference.
local Native = trustedWailsTable.Native
local NATIVE_SLOT_GUARD_INTERVAL_MS = 1000
local trustedReport = nil
local trustedTransport = nil
local trustedIsEnabled = nil
local trustedDetectionConfigView = nil
local verifyTrustedPublicClosures = nil
local protectedGlobalFunctions = {
    'TriggerServerEvent', 'RegisterNetEvent', 'AddEventHandler', 'RegisterNUICallback',
    'SendNUIMessage', 'CreateThread', 'Wait', 'pcall', 'rawget', 'rawset', 'setmetatable',
    'getmetatable', 'type', 'tostring', 'pairs', 'next', 'ipairs',
    'assert', 'collectgarbage', 'dofile', 'error', 'load', 'loadfile', 'print', 'rawequal',
    'rawlen', 'select', 'tonumber', 'require', 'xpcall', 'unpack', 'loadstring', 'module',
    'joaat', 'dostring', 'getallocator', 'getregistry', 'newproxy', 'version', 'warn',
    'DuplicateFunctionReference', 'CreateThreadOld',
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

-- The static list above preserves explicit review intent, but FiveM artifacts add/remove globals
-- over time. Protect every function that was actually enumerable at this boot as well, so a new
-- Cfx runtime helper cannot silently sit outside the watchdog merely because its name was unknown
-- when this file was written.
local protectedGlobalFunctionSet = {}
for i = 1, #protectedGlobalFunctions do
    protectedGlobalFunctionSet[protectedGlobalFunctions[i]] = true
end
for name, value in trustedNext, nativeSnapshot do
    if trustedType(value) == 'function' and not protectedGlobalFunctionSet[name] then
        protectedGlobalFunctionSet[name] = true
        protectedGlobalFunctions[#protectedGlobalFunctions + 1] = name
    end
end

Native.CreateThread(function()
    while true do
        Native.Wait(NATIVE_SLOT_GUARD_INTERVAL_MS)
        local integrityOk, integrityError = trustedPcall(function()
        if trustedGlobalMetatable then
            local globalMtOk, currentGlobalMetatable = trustedPcall(trustedDebugGetMetatable, globalEnvironment)
            if not globalMtOk or currentGlobalMetatable ~= trustedGlobalMetatable then
                trustedPcall(trustedDebugSetMetatable, globalEnvironment, trustedGlobalMetatable)
                if reportTamper then reportTamper('global-environment-metatable', 'identity') end
            else
                for key in trustedNext, trustedGlobalMetatable do
                    if trustedGlobalMetatableFields[key] == nil then
                        trustedRawset(trustedGlobalMetatable, key, nil)
                        if reportTamper then reportTamper('global-environment-metatable', Native.tostring(key)) end
                    end
                end
                for key, expected in trustedNext, trustedGlobalMetatableFields do
                    if trustedRawget(trustedGlobalMetatable, key) ~= expected then
                        trustedRawset(trustedGlobalMetatable, key, expected)
                        if reportTamper then reportTamper('global-environment-metatable', Native.tostring(key)) end
                    end
                end
            end
        end
        if trustedRawget(globalEnvironment, '_G') ~= globalEnvironment then
            trustedRawset(globalEnvironment, '_G', globalEnvironment)
            if reportTamper then reportTamper('global-environment-slot', '_G') end
        end
        if trustedRawget(globalEnvironment, 'VERSION') ~= trustedVersionGlobal then
            trustedRawset(globalEnvironment, 'VERSION', trustedVersionGlobal)
            if reportTamper then reportTamper('global-environment-slot', 'VERSION') end
        end
        if trustedRawget(globalEnvironment, 'Wails') ~= trustedWailsTable then
            trustedRawset(globalEnvironment, 'Wails', trustedWailsTable)
            if reportTamper then reportTamper('global-environment-slot', 'Wails') end
        end
        -- Restore every framework/stdlib function the encrypted transport depends on. A simple
        -- Lua wrapper cannot selectively spare heartbeat traffic without touching one of these.
        for _, name in Native.ipairs(protectedGlobalFunctions) do
            local trusted = nativeSnapshot[name]
            if trusted and trustedRawget(globalEnvironment, name) ~= trusted then
                trustedRawset(globalEnvironment, name, trusted)
                if reportTamper then reportTamper('global-native-slot', name) end
            end
        end
        for _, name in Native.ipairs(PROTECTED_DYNAMIC_FUNCTION_NAMES) do
            local trusted = protectedDynamicFunctions[name]
            if trusted and trustedRawget(globalEnvironment, name) ~= trusted then
                trustedRawset(globalEnvironment, name, trusted)
                if reportTamper then reportTamper('dynamic-native-slot', name) end
            end
        end
        -- Non-static framework tables are not deep-frozen, but their public global identity is
        -- still part of the baseline. This covers Citizen/Entity/Player/new artifact tables
        -- without copying their live proxy contents.
        for tableName, original in trustedNext, originalTableIdentities do
            if trustedRawget(globalEnvironment, tableName) ~= original then
                trustedRawset(globalEnvironment, tableName, original)
                if reportTamper then reportTamper('global-library-slot', tableName) end
            end
        end
        for _, tableName in Native.ipairs(DEEP_FREEZE_TABLE_NAMES) do
            local original = originalTableIdentities[tableName]
            local backing = frozenTableBackings[tableName]
            local proxy = frozenTableProxies[tableName]
            if original and trustedRawget(globalEnvironment, tableName) ~= original then
                trustedRawset(globalEnvironment, tableName, original)
                if reportTamper then reportTamper('global-library-slot', tableName) end
            end
            if original and backing then
                for member, trustedValue in trustedNext, backing do
                    if trustedRawget(original, member) ~= trustedValue then
                        trustedRawset(original, member, trustedValue)
                        if reportTamper then reportTamper('global-library-member', tableName .. '.' .. Native.tostring(member)) end
                    end
                end
                for member in trustedNext, original do
                    if trustedRawget(backing, member) == nil then
                        trustedRawset(original, member, nil)
                        if reportTamper then reportTamper('global-library-extra', tableName .. '.' .. Native.tostring(member)) end
                    end
                end
            end
            if proxy then
                for member in trustedNext, proxy do
                    trustedRawset(proxy, member, nil)
                    if reportTamper then reportTamper('library-shadow', tableName .. '.' .. Native.tostring(member)) end
                end
            end
        end
        -- String method syntax (`value:sub(...)`) resolves through the shared string metatable
        -- before it ever looks at the public `_G.string` slot. Guard the metatable identity and its
        -- __index target explicitly; the member loop above then repairs mutations inside that table.
        if trustedStringMetatable and trustedType(trustedGetMetatable) == 'function' then
            local mtOk, currentMt = trustedPcall(trustedGetMetatable, '')
            if mtOk and currentMt ~= trustedStringMetatable and trustedType(trustedDebugSetMetatable) == 'function' then
                trustedPcall(trustedDebugSetMetatable, '', trustedStringMetatable)
                if reportTamper then reportTamper('string-metatable', 'identity') end
            end
            if trustedRawget(trustedStringMetatable, '__index') ~= trustedStringMetatableIndex then
                trustedRawset(trustedStringMetatable, '__index', trustedStringMetatableIndex)
                if reportTamper then reportTamper('string-metatable', '__index') end
            end
        end
        if trustedRawget(trustedWailsTable, 'Native') ~= Native then
            trustedRawset(trustedWailsTable, 'Native', Native)
            if reportTamper then reportTamper('wails-native-slot', 'Native') end
        end
        -- The legitimate proxy owns no raw keys at all. A curated purge list is structurally
        -- incomplete (json/debug/Citizen/new artifact names used to survive); remove every shadow.
        for name in trustedNext, Native do
            trustedRawset(Native, name, nil)
            if reportTamper then reportTamper('native-shadow', Native.tostring(name)) end
        end
        if trustedReport and trustedRawget(trustedWailsTable, 'Report') ~= trustedReport then
            trustedRawset(trustedWailsTable, 'Report', trustedReport)
            if reportTamper then reportTamper('wails-api-slot', 'Report') end
        end
        if trustedTransport and trustedRawget(trustedWailsTable, 'Transport') ~= trustedTransport then
            trustedRawset(trustedWailsTable, 'Transport', trustedTransport)
            if reportTamper then reportTamper('wails-api-slot', 'Transport') end
        end
        if trustedTransport and trustedRawget(trustedTransport, 'Send') ~= nil then
            trustedRawset(trustedTransport, 'Send', nil)
            if reportTamper then reportTamper('transport-shadow', 'Send') end
        end
        if trustedIsEnabled and trustedRawget(trustedWailsTable, 'IsEnabled') ~= trustedIsEnabled then
            trustedRawset(trustedWailsTable, 'IsEnabled', trustedIsEnabled)
            if reportTamper then reportTamper('wails-api-slot', 'IsEnabled') end
        end
        -- DetectionConfig isn't in protectedWailsSlots (see its declaration above), so this is the
        -- ONLY defense against both a hostile Wails.DetectionConfig = fake AND a rawset bypass -
        -- restoring the last legitimately-issued readonly view, same as Transport just above.
        if trustedDetectionConfigView and trustedRawget(trustedWailsTable, 'DetectionConfig') ~= trustedDetectionConfigView then
            trustedRawset(trustedWailsTable, 'DetectionConfig', trustedDetectionConfigView)
            if reportTamper then reportTamper('wails-api-slot', 'DetectionConfig') end
        end
        if trustedDetectionConfigView then
            for key in trustedNext, trustedDetectionConfigView do
                trustedRawset(trustedDetectionConfigView, key, nil)
                if reportTamper then reportTamper('detection-config-shadow', Native.tostring(key)) end
            end
        end
        -- Public getmetatable(Wails) intentionally returns only WAILS_METATABLE_LOCK. Use the
        -- privately captured debug primitive for identity/field repair so poisoning __metatable
        -- cannot make setmetatable throw and kill this watchdog.
        local mtOk, currentWailsMetatable = trustedPcall(trustedDebugGetMetatable, trustedWailsTable)
        if not mtOk or currentWailsMetatable ~= wailsMetatable then
            local repaired = trustedPcall(trustedDebugSetMetatable, trustedWailsTable, wailsMetatable)
            if reportTamper then
                reportTamper('wails-metatable', repaired and 'identity' or 'repair-failed')
            end
        else
            for key in trustedNext, wailsMetatable do
                if trustedWailsMetatableFields[key] == nil then
                    trustedRawset(wailsMetatable, key, nil)
                    if reportTamper then reportTamper('wails-metatable-field', Native.tostring(key)) end
                end
            end
            for key, expected in trustedNext, trustedWailsMetatableFields do
                if trustedRawget(wailsMetatable, key) ~= expected then
                    trustedRawset(wailsMetatable, key, expected)
                    if reportTamper then reportTamper('wails-metatable-field', key) end
                end
            end
        end
        if verifyTrustedPublicClosures then verifyTrustedPublicClosures() end
        flushTamperReport()
        end)
        if not integrityOk then
            if reportTamper then reportTamper('watchdog-error', trustedTostring(integrityError)) end
            trustedPcall(flushTamperReport)
        end
    end
end)

-- ----------------------------------------------------------------------------
-- [1b/4] Native-call stack validation ("IsValidExecution", ported 2026-07-23 from the pre-rewrite
-- project's stuff/include.lua + stuff/client/main.lua — user-directed first-pass 1:1 port, meant to
-- be reworked afterward, not a final design). Different failure mode than the invoker/watchdog
-- above: that protects WHETHER a captured reference is still the expected one; this validates WHO
-- is actually calling a curated set of natives Wails' own code has no legitimate reason to ever
-- call (SetEntityHealth, CreateVehicle, CreatePed, SetPlayerInvincible, ...) by walking the Lua call
-- stack (debug.getinfo) and cross-checking it against the ACTUAL source file content on disk for
-- this resource — a call whose reported stack/line doesn't match real, unmodified source is treated
-- as injected code executing inside Wails' own environment. Same threat model as the boot invoker
-- above (code running inside Wails' own Lua VM that isn't Wails' own legitimate script), NOT a
-- player's own native-level mod menu below the Lua VM — that remains only reachable by
-- server-authoritative cross-checking (see the server file's live-state section).
--
-- ADAPTATIONS FROM THE ORIGINAL (disclosed, not silent):
-- - No LPH_* Luraph macros in this native-watch block. The selective performance hints below are
--   reserved for the heartbeat's isolated, arithmetic-heavy Poly1305 path; this event-driven
--   validation code does not justify exposing a wider surface for a marginal gain.
-- - No Configuration.Beta.AntiUnisolatedInjection/IgnoredExecutionPatterns gate — there is no
--   GlobalState-based config channel in this project (config arrives via wails:init); this runs
--   unconditionally, matching how the existing bootstrap/native-tamper signals are never optional.
-- - Collapsed the original two-layer design (a shared include.lua stack-gathers, then calls across
--   an exports() boundary into main.lua's validator) into one direct function call — this project
--   is a single fused chunk, so the cross-resource export boundary the original needed doesn't
--   apply. Stack-depth offsets were re-derived for this shallower call shape, not copied verbatim
--   (the original's exact numbers are structurally tied to its extra indirection layer).
-- - Reports through the existing reportTamper()/flushTamperReport() aggregate pipeline
--   (wails:nativeTampered) instead of the original's separate Wails.DetectPlayer/AntiCrack.BlackList
--   path — this project doesn't have that pipeline, and this is the same signal category as every
--   other invoker finding above.
-- - Detection #8 (tamper-checks the original's own include.lua at a hardcoded line) dropped
--   outright — the file structure it defended doesn't exist in this fused-chunk layout.
-- - Native list trimmed to the concrete, unambiguous ones from the original (entity/ped/vehicle/
--   object manipulation natives, plus TriggerEvent/TriggerServerEvent/RegisterCommand/InvokeNative/
--   RenderScriptCams). Deliberately NOT wrapping pcall/xpcall/CreateThread/load: those are both
--   extremely hot-path (called constantly, including by this project's own Native.pcall/
--   Native.CreateThread-based code and by whatever gameplay detections get added to this file later
--   per CLAUDE.md) and structurally risky to self-wrap (this validator's own internals must never
--   go through a wrapped primitive they themselves gate, or every call recurses into itself).
--   Revisit if the rework pass wants them back with real profiling data.
-- - Its own dedicated periodic re-assert loop for the newly wrapped native slots, separate from the
--   invoker watchdog above — keeps this addition self-contained for the rework pass instead of
--   threading new state through the existing, already-dense watchdog body.
--
-- KNOWN FRAGILITY, CARRIED OVER ON PURPOSE (see the code-review discussion this was ported from):
-- SCHEDULER_CALL_PATTERNS below hard-codes exact line numbers inside FXServer's OWN internal
-- scheduler.lua/deferred.lua. A Cfx.re artifact update that shifts those lines will silently start
-- rejecting legitimate calls that route through them. This is the single biggest reason this is
-- explicitly a first pass, not the final design.
-- ----------------------------------------------------------------------------

-- Wrapped in a real function (not a plain do...end block): a bare `return` inside a do...end block
-- doesn't exit just that block, it exits the enclosing function/chunk - since this sits directly at
-- the top level of the file, an early `return` in a plain do...end would have silently aborted
-- everything after it (sections [2/3]/[3/3]/native-watch included). Caught in review before deploy.
local function initNativeExecValidation()
    local trustedDebugGetInfo = nativeSnapshot.debug and nativeSnapshot.debug.getinfo
    local trustedIpairs = nativeSnapshot.ipairs
    local trustedPairs = nativeSnapshot.pairs
    local trustedStringFind = nativeSnapshot.string.find
    local trustedStringMatch = nativeSnapshot.string.match
    local trustedStringGsub = nativeSnapshot.string.gsub
    local trustedTableInsert = nativeSnapshot.table.insert
    local trustedTableRemove = nativeSnapshot.table.remove
    local trustedLoadResourceFile = protectedDynamicFunctions.LoadResourceFile
    local trustedGetResourceState = protectedDynamicFunctions.GetResourceState
    local trustedGetCurrentResourceName = protectedDynamicFunctions.GetCurrentResourceName

    if not (trustedDebugGetInfo and trustedLoadResourceFile and trustedGetResourceState and trustedGetCurrentResourceName) then
        -- Missing on this build (e.g. an unexpected FXServer artifact) - fail closed on THIS
        -- feature only (skip wrapping) rather than risk half-built validation state elsewhere.
        return
    end

    local ok, resourceName = trustedPcall(trustedGetCurrentResourceName)
    if not ok or trustedType(resourceName) ~= 'string' then return end

    local CITIZEN_PREFIX = 'citizen:/scripting/lua/'
    local CITIZEN_PREFIX_LEN = #CITIZEN_PREFIX

    -- Ported verbatim from the original's schedulerExecution table - see the fragility note above.
    local SCHEDULER_CALL_PATTERNS = {
        ['citizen:/scripting/lua/scheduler.lua'] = {
            ['getupvalue:213'] = true, ['getupvalue:225'] = true, ['xpcall:483'] = true,
            ['pcall:718'] = true, ['TriggerEvent:708'] = true, ['ref:484'] = true,
            ['nil:484'] = true, ['handler:172'] = true, ['nil:172'] = true, ['nil:67'] = true,
            ['fn:67'] = true, ['wrap:71'] = true, ['nil:574'] = true, ['nil:576'] = true,
            ['cbHandler:784'] = true, ['cbHandler:797'] = true, ['error:713'] = true,
        },
        ['citizen:/scripting/lua/deferred.lua'] = {
            ['pcall:40'] = true, ['pcall:75'] = true, ['pcall:77'] = true, ['pcall:93'] = true,
            ['pcall:130'] = true, ['promise:65'] = true, ['promise:96'] = true,
            ['nonpromisecb:56'] = true, ['fire:111'] = true, ['nil:21'] = true, ['nil:75'] = true,
            ['nil:23'] = true, ['nil:142'] = true, ['nil:144'] = true, ['finish:101'] = true,
        },
        ['citizen:/scripting/lua/graph.lua'] = {},
        ['citizen:/scripting/lua/natives_loader.lua'] = {},
        ['citizen:/scripting/lua/json.lua'] = {},
        ['citizen:/scripting/lua/MessagePack.lua'] = {},
    }

    local BLACKLISTED_SOURCES = { ['[string ""]'] = true }
    local FUNCTION_START_TERMS = { 'function', 'CreateThread', 'SetTimeout', 'AddEventHandler' }

    -- ----- caches (same shape as the original: hash-free string keys here for auditability, a
    -- perf-only difference from the original's numeric hash - see the file's own header note) -----
    -- siteValidityCache/activeLinesCache aren't LRU-tracked like the file caches below: their keys
    -- are bounded by Wails' own static call sites (fixed source/line/funcName tuples), not by
    -- anything an attacker can inflate, so unbounded growth isn't realistically reachable - the
    -- size cap below is a cheap safety valve, not a load-bearing defense.
    local siteValidityCache = {}
    local activeLinesCache = {}
    local UNBOUNDED_CACHE_SAFETY_CAP = 5000
    local fileContentCache = {}
    local fileLinesCache = {}
    local fileCacheOrder = {}
    local FILE_CACHE_MAX_SIZE = 100
    -- Detection #6 self-calibration (rework 2026-07-23) - see its own comment further down for why.
    local schedulerPatternConfirmations = 0
    local SCHEDULER_PATTERN_CONFIRM_THRESHOLD = 3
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
            for key in trustedPairs(siteKeys) do siteValidityCache[key] = nil end
            siteCacheByResource[stoppedResource] = nil
        end
        local activeLinesKeys = activeLinesCacheByResource[stoppedResource]
        if activeLinesKeys then
            for key in trustedPairs(activeLinesKeys) do activeLinesCache[key] = nil end
            activeLinesCacheByResource[stoppedResource] = nil
        end
        local prefix = stoppedResource .. '/'
        for i = #fileCacheOrder, 1, -1 do
            local key = fileCacheOrder[i]
            if trustedStringSub(key, 1, #prefix) == prefix then
                fileContentCache[key] = nil
                fileLinesCache[key] = nil
                trustedTableRemove(fileCacheOrder, i)
            end
        end
    end

    Native.AddEventHandler('onClientResourceStart', clearResourceCaches)
    Native.AddEventHandler('onClientResourceStop', clearResourceCaches)

    local function getResourceAndFileNamesOfSource(source)
        if not source or trustedType(source) ~= 'string' then return nil, nil, true end
        if trustedStringFind(source, '%[string "', 1, false) then return nil, nil, true end
        if trustedStringSub(source, 1, 1) ~= '@' then return nil, nil, true end
        if trustedStringSub(source, 1, 3) == '...' or trustedStringSub(source, 1, 4) == '@...' then return nil, nil, true end
        local slashPos = trustedStringFind(source, '/', 2, true)
        if not slashPos then return nil, nil, true end
        return trustedStringSub(source, 2, slashPos - 1), trustedStringSub(source, slashPos + 1), false
    end

    local function getCachedFileContent(resource, fileName)
        local cacheKey = resource .. '/' .. fileName
        local cached = fileContentCache[cacheKey]
        if cached then return cached end

        local okRead, content = trustedPcall(trustedLoadResourceFile, resource, fileName)
        if not okRead or not content then return nil end
        content = trustedStringGsub(trustedStringGsub(content, '\r\n', '\n'), '\r', '\n')

        if #fileCacheOrder >= FILE_CACHE_MAX_SIZE then
            local oldest = trustedTableRemove(fileCacheOrder, 1)
            fileContentCache[oldest] = nil
            fileLinesCache[oldest] = nil
        end
        fileContentCache[cacheKey] = content
        trustedTableInsert(fileCacheOrder, cacheKey)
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
        for i = 1, contentLen do
            if trustedStringSub(content, i, i) == '\n' then
                local line = trustedStringSub(content, start, i - 1)
                lines[lineNum] = line
                if not hasComments then
                    local trimmed = trustedStringMatch(line, '^%s*(.-)%s*$') or ''
                    if not trustedStringMatch(trimmed, '^%-%-') and trustedStringFind(trimmed, '/*', 1, true) then
                        hasComments = true
                    end
                end
                lineNum = lineNum + 1
                start = i + 1
            end
        end
        if start <= contentLen then lines[lineNum] = trustedStringSub(content, start) end

        fileLinesCache[cacheKey] = { lines = lines, hasComments = hasComments }
        return lines, hasComments
    end

    -- debug.getinfo doesn't count lines inside C-style /* */ comments the way the raw file does,
    -- so the "slow path" below remaps a reported line number onto the real file line when a file
    -- is known to contain any - same reasoning as the original.
    local function doesLineContainString(resource, fileName, lineNumber, stringToFind)
        if not resource or not fileName or trustedType(lineNumber) ~= 'number' or lineNumber <= 0 then
            return nil, false
        end
        local lines, hasComments = getCachedFileLines(resource, fileName)
        if not lines then return nil, false end
        if lineNumber > #lines then return nil, false end

        if not hasComments then
            local targetLine = lines[lineNumber]
            return targetLine, trustedStringFind(targetLine, stringToFind, 1, true) ~= nil
        end

        local codeLineCount = 0
        local inComment = false
        for _, line in trustedIpairs(lines) do
            local trimmedLine = trustedStringMatch(line, '^%s*(.-)%s*$') or ''
            if trustedStringSub(trimmedLine, 1, 2) == '--' or trustedStringSub(trimmedLine, 1, 4) == '--[[' then
                -- comment line, does not count
            else
                if not inComment and trustedStringSub(trimmedLine, 1, 2) == '/*' then inComment = true end
                if inComment and trustedStringMatch(trimmedLine, '%*/$') then inComment = false end
                if not inComment then
                    codeLineCount = codeLineCount + 1
                    if codeLineCount == lineNumber then
                        return line, trustedStringFind(line, stringToFind, 1, true) ~= nil
                    end
                end
            end
        end
        return nil, false
    end

    local function validateActiveLines(info)
        local cacheKey = trustedTableConcat({
            trustedTostring(info.short_src), trustedTostring(info.name or ''),
            trustedTostring(info.currentline or -100), trustedTostring(info.linedefined or -100),
            trustedTostring(info.lastlinedefined or -100),
        }, '|')

        local activeLinesHash = 0
        if info.activelines then
            for line, active in trustedPairs(info.activelines) do
                if active then activeLinesHash = activeLinesHash + line end
            end
        end

        local cached = activeLinesCache[cacheKey]
        if cached and cached.hash == activeLinesHash then return cached.isValid end

        -- FXServer's own internal scripting files (scheduler.lua etc.) are genuinely trustworthy
        -- and never '@'-prefixed, so they'd otherwise hit the "can't resolve a resource file" path
        -- right below - carve them out explicitly first, same as isCallSiteValid does.
        if trustedStringSub(info.short_src, 1, CITIZEN_PREFIX_LEN) == CITIZEN_PREFIX then return true end

        local resource, fileName = getResourceAndFileNamesOfSource(info.short_src)
        if not resource or not fileName then
            -- Closes a bypass found during adversarial self-review 2026-07-23 (fixed 2026-07-24):
            -- this used to `return true` here - "can't cross-check a dynamically-loaded chunk's
            -- content against a real file, so assume it's fine" - which meant ANY caller whose own
            -- containing function came from an anonymous load()/loadstring() chunk skipped this
            -- entire structural check with zero scrutiny (ported faithfully from the original,
            -- which has the exact same shortcut). None of the natives this file wraps have any
            -- legitimate reason to ever be called from a dynamically-loaded chunk within Wails' own
            -- resource, so "can't verify" now fails closed instead of auto-passing.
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
                local trimmedLine = trustedStringMatch(line, '^%s*(.-)%s*$') or ''
                local isActive = info.activelines and info.activelines[lineNum] or false
                local isEmpty = trimmedLine == ''
                local isComment = trustedStringMatch(trimmedLine, '^%-%-[^%[]') or trimmedLine == '--'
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
        if not isValid and lines[info.linedefined] and trustedStringMatch(lines[info.linedefined], '^%s*function%s*%(') then
            isValid = true
        end

        activeLinesCache[cacheKey] = { isValid = isValid, hash = activeLinesHash }
        trackCacheEntry(activeLinesCacheByResource, resource, cacheKey)
        return isValid
    end

    -- info4/fullSource params dropped: the original CheckIsValidExecution(resourceName, info4,
    -- fullSource, source, currentLine, funcName, nativeName) never actually read either of them in
    -- its body either (confirmed against the source this was ported from) - not a behavior change.
    local function isCallSiteValid(source, currentLine, funcName)
        local cacheKey = trustedTableConcat(
            { trustedTostring(source), trustedTostring(funcName), trustedTostring(currentLine) }, '|')
        local cached = siteValidityCache[cacheKey]
        if cached ~= nil then return cached end

        if trustedStringSub(source, 1, CITIZEN_PREFIX_LEN) == CITIZEN_PREFIX then
            siteValidityCache[cacheKey] = true
            trackCacheEntry(siteCacheByResource, resourceName, cacheKey)
            return true
        end

        -- Closes the same bypass as validateActiveLines above (adversarial self-review 2026-07-23,
        -- fixed 2026-07-24): loadCall used to auto-pass here too - "can't check a dynamically-loaded
        -- chunk's content against a real file" defaulted to trusting it rather than rejecting it.
        -- None of the natives this validates have any legitimate reason to be called from a
        -- dynamically-loaded chunk within Wails' own resource, so fail closed instead.
        local resource, fileName, loadCall = getResourceAndFileNamesOfSource(source)
        if loadCall then
            siteValidityCache[cacheKey] = false
            trackCacheEntry(siteCacheByResource, resource or resourceName, cacheKey)
            return false
        end

        local okState, state = trustedPcall(trustedGetResourceState, resource)
        if not resource or not fileName or not okState or state == 'missing' then
            return false
        end

        local currentLineString, stringMatch = doesLineContainString(resource, fileName, currentLine, funcName)
        if not stringMatch then
            -- Obfuscator false-positive guard: a Luraph-obfuscated line is one gigantic minified
            -- string, so a literal source-content match against a short term never lines up.
            if trustedType(currentLineString) == 'string' and #currentLineString > 1000 then
                if trustedStringFind(currentLineString, 'getfenv', 1, true) or trustedStringFind(currentLineString, '_ENV', 1, true) then
                    siteValidityCache[cacheKey] = true
                    trackCacheEntry(siteCacheByResource, resource, cacheKey)
                    return true
                end
            end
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

    --- Returns isValid, shortReason (shortReason is nil when isValid). Ported detection numbering
    --- kept as-is (with #8 dropped, see the block header) purely so this stays cross-referenceable
    --- against the original during the rework pass.
    local function validateNativeCallStack(funcName, stacks, additionalStacks)
        additionalStacks = additionalStacks or 0
        local info2 = stacks[2 + additionalStacks] or {}
        local info = stacks[3 + additionalStacks] or {}
        local info4 = stacks[4 + additionalStacks] or {}

        local functionToCheck = (info2.name and info2.name ~= '?' and info2.name ~= '') and info2.name or funcName

        -- gatherStack(2) runs inside a helper called by the native wrapper. Entry 1 is therefore
        -- the wrapper and entry 2 is the real immediate caller. The legacy checks below mostly
        -- inspect entry 3 (the caller's parent), which made a Citizen scheduler parent an
        -- accidental allow-all. Validate the immediate callsite first and fail closed before any
        -- parent-frame shortcut can run.
        local directCaller = stacks[2 + additionalStacks] or {}
        local directSource = directCaller.short_src
        if trustedType(directSource) ~= 'string'
            or directSource == '?'
            or directSource == '[C]'
            or directSource == '=[C]'
            or directCaller.currentline == nil
            or directCaller.currentline <= 0
        then
            return false, 'exec-direct-source:' .. funcName
        end
        if trustedStringSub(directSource, 1, CITIZEN_PREFIX_LEN) == CITIZEN_PREFIX then
            return false, 'exec-direct-citizen:' .. funcName
        end
        if BLACKLISTED_SOURCES[directSource] then
            return false, 'exec-direct-blacklist:' .. funcName
        end
        if not isCallSiteValid(directSource, directCaller.currentline, funcName) then
            return false, 'exec-direct-callsite:' .. funcName
        end

        -- DETECTION #6: scheduler execution pattern validation, self-calibrating (rework
        -- 2026-07-23). SCHEDULER_CALL_PATTERNS hardcodes exact line numbers inside FXServer's OWN
        -- scheduler.lua/deferred.lua. Unlike every other source this validator checks, that one
        -- isn't a resource file - LoadResourceFile can't read it, so there's no way to re-verify it
        -- against real content the way isCallSiteValid does everywhere else. A Cfx.re artifact
        -- update can silently shift those line numbers, and because almost all event/promise-driven
        -- code passes through the scheduler at some point, a stale whitelist would otherwise turn
        -- this into a standing false-positive machine that rejects legitimate calls forever.
        --
        -- Fix: don't trust the whitelist unconditionally. A mismatch only actually rejects a call
        -- once THIS running build has empirically reconfirmed at least
        -- SCHEDULER_PATTERN_CONFIRM_THRESHOLD of its own whitelist entries by observing them
        -- matched for real. Before that (a fresh boot, or a build where the whitelist has gone
        -- stale against a newer FXServer artifact), a mismatch is silently ignored instead of
        -- blocking a legitimate call - a stale local copy of this one detection degrades to "off",
        -- it never degrades to "reject everything". The other detections below are unaffected and
        -- keep enforcing regardless.
        local sawConfirmedSchedulerPattern = false
        local sawSchedulerMismatch = false
        for i, stackInfo in trustedIpairs(stacks) do
            if stackInfo then
                local underLevel = stacks[i - 1] or {}
                local schedulerPatterns = SCHEDULER_CALL_PATTERNS[stackInfo.short_src]
                if schedulerPatterns and underLevel then
                    local patternKey = (underLevel.name or 'nil') .. ':' .. stackInfo.currentline
                    if schedulerPatterns[patternKey] then
                        sawConfirmedSchedulerPattern = true
                    else
                        sawSchedulerMismatch = true
                    end
                end
            end
        end
        if sawConfirmedSchedulerPattern and schedulerPatternConfirmations < SCHEDULER_PATTERN_CONFIRM_THRESHOLD then
            schedulerPatternConfirmations = schedulerPatternConfirmations + 1
        end
        if sawSchedulerMismatch and schedulerPatternConfirmations >= SCHEDULER_PATTERN_CONFIRM_THRESHOLD then
            return false, 'exec#6:' .. funcName
        end

        -- DETECTION #7: Luraph obfuscation bypass attempt.
        if info.source and trustedStringFind(info.source, 'Luraph', 1, true) then
            if not trustedStringMatch(info.source, '^Luraph%s+$') or
               info.linedefined ~= 1 or info.currentline ~= 1 or info.lastlinedefined ~= 1 then
                return false, 'exec#7:' .. funcName
            end
        end

        -- DETECTION #3: blacklisted source (e.g. an anonymous load()'d string).
        if BLACKLISTED_SOURCES[info.short_src] then
            return false, 'exec#3:' .. funcName
        end

        -- DETECTION #1: unknown/undeterminable source ("Macho"-style injection). short_src == '?'
        -- means Lua could not resolve ANY source info for this call - by construction that should
        -- never legitimately happen for one of the natives this file wraps (Wails' own code never
        -- calls any of them - confirmed by scanning the whole file for bare call sites). Found
        -- during a second adversarial review pass (2026-07-24): this used to only reject when
        -- source == '=?' AND info2.name was present too (ported verbatim from the original); a
        -- short_src=='?' call that didn't also match those two extra conditions fell through to the
        -- later early-exit below and was auto-trusted. Closed by making short_src=='?' alone
        -- sufficient here, and removing it from that later early-exit (which now only carves out
        -- genuinely trustworthy citizen:/ sources, not "unknown for any reason").
        if info.short_src == '?' then
            return false, 'exec#1:' .. funcName
        end

        -- DETECTION #1.3-#1.6: injected-coroutine variants, all anchored at the scheduler's wrap().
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
            if underInfo and underInfo.short_src and trustedStringFind(underInfo.short_src, '%[string "') then
                if underInfo.what == 'Lua' and underInfo.name == 'fn' then
                    if under2Info and under2Info.short_src and trustedStringFind(under2Info.short_src, '%[string "') and under2Info.what == 'main' then
                        return false, 'exec#1.5:' .. funcName
                    end
                end
            end
            if underInfo and underInfo.name == 'fn' and underInfo.namewhat == 'upvalue' then
                if under2Info and under2Info.source == trustedStringFormat('@%s.lua', under2Info.name) then
                    return false, 'exec#1.6:' .. funcName
                end
            end
        end

        -- short_src == '?' is deliberately NOT carved out here anymore - detection #1 above is now
        -- the sole authority on that case and already returned false for it if reached this far.
        if trustedStringSub(info.short_src, 1, CITIZEN_PREFIX_LEN) == CITIZEN_PREFIX then
            return true
        end

        -- Function-boundary validation: the caller's own containing function must really look like
        -- a function in this resource's real source (start/end/name/active-lines all cross-checked).
        if info.what == 'Lua' and info.namewhat ~= 'metamethod' and info2.namewhat ~= '' and
           info.linedefined > 0 and info.lastlinedefined > 0 and info.short_src and info.short_src ~= '?' and
           (funcName ~= 'pcall' or info4.name ~= 'require') then

            local isValidActiveLines = validateActiveLines(info)
            local isValidFunctionEnd = isCallSiteValid(info.short_src, info.lastlinedefined, 'end')

            local isValidFunctionStart = false
            local instantFlag = false
            for _, term in trustedIpairs(FUNCTION_START_TERMS) do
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

        -- DETECTION #4: tailcall-optimization exploitation.
        if not info2.name and info2.namewhat == '' then
            local isValidFunctionCall = isCallSiteValid(info.short_src, info.currentline, '(')
            if (not isValidFunctionCall and info4.name ~= 'ref' and info4.name ~= 'wrap') or resourceName == 'Wails' then
                return false, 'exec#4:' .. funcName
            end
            return true
        end

        -- DETECTION #2: main-chunk injection.
        if info.what == 'main' and (info.namewhat == 'upvalue' or (not info.name and info.namewhat == '')) and
           info.linedefined == 0 and info.lastlinedefined == 0 and info.currentline > 0 then
            local shortSrc = info.short_src
            if not trustedStringFind(shortSrc, '@', 1, true) then shortSrc = '@' .. shortSrc end
            if not isCallSiteValid(shortSrc, info.currentline, functionToCheck) then
                return false, 'exec#2:' .. funcName
            end
        end

        return true
    end

    -- Reusable stack buffer, cleared and refilled per call to avoid a table allocation on every
    -- single wrapped native invocation.
    local stackBuffer = {}
    local stackBufferSize = 0
    local function gatherStack(startLevel)
        for i = 1, stackBufferSize do stackBuffer[i] = nil end
        stackBufferSize = 0
        for i = startLevel, startLevel + 24 do
            local info = trustedDebugGetInfo(i, 'Snl')
            if not info then break end
            stackBuffer[i - startLevel + 1] = info
            stackBufferSize = i - startLevel + 1
        end
        return stackBuffer
    end

    -- ----- native wrapping -----
    local wrappedNativeWrappers = {}
    local wrappedCitizenMembers = {}
    local wrappedDebugMembers = {}
    local protectedStateBagKeys = {
        Ban_Event_Token = true,
        State_Bags_Token = true,
        HB_Event_Token = true,
    }

    --- Wraps globalEnvironment[name] so every call is validated against the current Lua call stack
    --- before the real native runs. A rejected call is reported (aggregated, see reportTamper
    --- above) and NEVER reaches the real native - unlike the read-only watchdog above, this can
    --- actively block, since a legitimate caller inside Wails' own resource is never expected to
    --- hit these detections in the first place.
    local function protectNative(name)
        local original = globalEnvironment[name]
        if trustedType(original) ~= 'function' then return end -- not present on this build, skip

        local wrapper = function(...)
            if name == 'SetStateBagValue' then
                local bagName, key = ...
                if bagName == 'global' and protectedStateBagKeys[key] then
                    if reportTamper then reportTamper('state-bag-token-write', key) end
                    return
                end
            end
            -- Level 1 = this wrapper itself, so real callers start at level 2.
            local stacks = gatherStack(2)
            -- A short/anomalous call stack - one of the exact shapes this exists to catch - can
            -- make validateNativeCallStack index a nil debug field: info/info2/info4 default to {}
            -- when a stack level is missing, and several checks below call string methods (:sub,
            -- :find) on fields like short_src without a nil guard first. Uncaught, that surfaces as
            -- a raw Lua error instead of a clean rejection - never a bypass on its own (the error
            -- still prevents `return original(...)` from ever running), but noisy pre-obfuscation
            -- and, worse, could abort whatever unrelated call chain happened to trigger it (found
            -- during adversarial self-review, 2026-07-23). pcall this boundary and fail closed: if
            -- the validator can't even run to completion, treat that exactly like an invalid call.
            local callOk, isValid, reason = trustedPcall(validateNativeCallStack, name, stacks, 0)
            if not callOk or not isValid then
                if reportTamper then
                    reportTamper('native-exec', callOk and (reason or name) or ('exec-error:' .. name))
                end
                return
            end
            return original(...)
        end

        wrappedNativeWrappers[name] = wrapper
        -- Keep every watchdog baseline aligned with the wrapper. Without this, a name present in
        -- protectedGlobalFunctions/PROTECTED_DYNAMIC_FUNCTION_NAMES would be restored to the raw
        -- original by the general watchdog while this dedicated loop restores the wrapper back,
        -- producing a permanent false-tamper loop.
        nativeSnapshot[name] = wrapper
        if protectedDynamicFunctions[name] ~= nil then
            protectedDynamicFunctions[name] = wrapper
        end
        trustedRawset(globalEnvironment, name, wrapper)
    end

    -- Entity/ped/vehicle/object manipulation natives Wails' own code has no legitimate reason to
    -- ever call, plus a handful of moderate-frequency control-flow natives from the original list.
    -- See the block header for which natives were deliberately left out and why.
    --
    -- TriggerServerEvent is deliberately NOT in this list (removed 2026-07-24, caused a real false
    -- ban on join - root-caused below). It's also listed in protectedGlobalFunctions above, whose
    -- watchdog restores _G[name] back to nativeSnapshot[name] (the ORIGINAL unwrapped native) every
    -- tick. protectNative below only ever sets the raw global, never nativeSnapshot - so that
    -- watchdog kept undoing this one's wrapper, and THIS block's own watchdog kept reinstalling it
    -- right back, every single tick, forever: two watchdogs fighting over the same slot, each firing
    -- reportTamper on every flip (global-native-slot vs native-exec-shadow). That's a continuous
    -- stream of aggregated findings that inevitably flushes into wails:nativeTampered and bans -
    -- confirmed in the wild as "native-exec-shadow:TriggerServerEvent" on every join. The
    -- load()/loadstring() wrappers below hit the exact same nativeSnapshot conflict but were fixed
    -- correctly (nativeSnapshot[name] = wrapper, so the existing watchdog defends OUR wrapper
    -- instead of fighting it) - that fix should have been applied here too, but TriggerServerEvent
    -- carries a stronger reason to just leave it unwrapped entirely: Native.TriggerServerEvent is
    -- the delivery path for EVERY encrypted secure-transport frame (heartbeat acks, detection
    -- reports, evidence chunks, webrtc signaling - see the secure_transport_packet handler further
    -- down). Routing that hot, mission-critical path through a validator still this freshly-written
    -- is a worse trade than losing native-exec stack validation for this one native; the existing
    -- protectedGlobalFunctions watchdog already covers "is the reference still correct" for it.
    -- 'InvokeNative' (bare global) deliberately NOT here (removed 2026-07-24, fourth adversarial
    -- review pass) - it was a no-op. The real low-level native-dispatch mechanism underneath every
    -- named native is Citizen.InvokeNative (a table member, not a bare global) - confirmed via
    -- existing precedent in server.lua, which already treats Citizen.InvokeNative as the trusted
    -- reference for its own debug-tool detection. protectNative's own safety guard
    -- (`if type(original) ~= 'function' then return end`) meant wrapping the nonexistent bare
    -- global silently did nothing, giving a false sense of coverage. See protectCitizenNative below
    -- for the real fix - closes what would otherwise be a near-total bypass of every native this
    -- file wraps (Citizen.InvokeNative(rawHash, ...) skips every one of these named wrappers).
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
    }
    for i = 1, #PROTECTED_EXEC_NATIVES do
        protectNative(PROTECTED_EXEC_NATIVES[i])
    end

    -- Closes a load()/loadstring() chunkname-spoofing bypass found during adversarial self-review
    -- 2026-07-23, generalized during a third pass 2026-07-24. Lua's load(chunk, chunkname) lets the
    -- CALLER pick an arbitrary chunkname string. A chunk loaded as
    -- load(payload, "@Wails/stuff/client.lua") reports through debug.getinfo exactly as if it were
    -- genuinely part of this resource's real file - getResourceAndFileNamesOfSource only checks the
    -- STRING SHAPE of a source (starts with '@', has a '/'), it has no way to tell "genuinely loaded
    -- by the resource system" from "load()'d with a spoofed name". A careful attacker could even
    -- align their payload's own line layout with real matching content in the genuine file to slip
    -- past the source-content cross-check (isCallSiteValid/validateActiveLines) too - that check is
    -- real-content-aware, but it trusts the reported source/line as ground truth, which is exactly
    -- what a spoofed chunkname fakes.
    --
    -- Originally this only rejected a chunkname claiming to be Wails' OWN resource path - too narrow:
    -- nothing stopped load(payload, "@some_other_running_resource/file.lua") from spoofing a
    -- DIFFERENT, actually-running resource's real file instead, which still sails through the exact
    -- same content-cross-check gap for that other resource's files. Confirmed via the same bare-call
    -- scan used for the wrapped-native list (see PROTECTED_EXEC_NATIVES above): Wails' own code never
    -- calls load()/loadstring() anywhere, for anything - so there is no legitimate reason ANY code
    -- running in this resource would ever need a chunkname resolving to ANY real resource file, not
    -- just Wails' own. Reject the whole shape instead of just the one narrower case.
    --
    -- nativeSnapshot[name] is updated (not just the raw global) so the EXISTING invoker watchdog
    -- above - which restores protectedGlobalFunctions entries back to nativeSnapshot[name] every
    -- tick - defends this wrapper too, instead of fighting it back to the original unwrapped
    -- load/loadstring on its next 1s tick. Reuses that mechanism rather than adding a second one.
    local function isSpoofedResourceChunkname(chunkname)
        if trustedType(chunkname) ~= 'string' then return false end
        local resource, _, loadCall = getResourceAndFileNamesOfSource(chunkname)
        return not loadCall and resource ~= nil
    end

    local function protectLoadFunction(name)
        local original = globalEnvironment[name]
        if trustedType(original) ~= 'function' then return end -- not present on this build (e.g. loadstring on Lua 5.4), skip

        local wrapper = function(chunk, chunkname, ...)
            if isSpoofedResourceChunkname(chunkname) then
                if reportTamper then reportTamper('native-exec', 'load-chunkname-spoof:' .. name) end
                return nil, 'blocked'
            end
            return original(chunk, chunkname, ...)
        end

        nativeSnapshot[name] = wrapper
        trustedRawset(globalEnvironment, name, wrapper)
    end

    protectLoadFunction('load')
    protectLoadFunction('loadstring')

    -- Event/NUI registration and the two runtime bridges can steal wails:init secrets or ask the
    -- genuine NUI WebCrypto closure to send attacker-chosen plaintext. Protect them with a private
    -- identity instead of another stack heuristic: Wails passes the identity explicitly, while a
    -- normal injected chunk only sees the guarded public wrapper.
    local function protectInternalApi(name)
        local original = nativeSnapshot[name]
        if trustedType(original) ~= 'function' then return end

        local wrapper = function(capability, ...)
            if capability ~= internalApiCapability then
                if reportTamper then reportTamper('internal-api-capability', name) end
                return nil
            end
            return original(...)
        end

        wrappedNativeWrappers[name] = wrapper
        nativeSnapshot[name] = wrapper
        trustedRawset(globalEnvironment, name, wrapper)
    end

    for _, name in trustedIpairs({
        'TriggerServerEvent',
        'RegisterNetEvent',
        'AddEventHandler',
        'RegisterNUICallback',
        'SendNUIMessage',
    }) do
        protectInternalApi(name)
    end

    -- Citizen.InvokeNative closes the gap left by the removed bare-global 'InvokeNative' entry
    -- above (fourth adversarial review pass, 2026-07-24): every named native wrapped by
    -- protectNative (SetEntityHealth, CreateVehicle, ...) is, underneath, a thin wrapper around
    -- this exact table member - calling it directly with a raw native hash skips every one of
    -- those 28 named wrappers entirely, since none of them is the actual call path. funcName is
    -- the literal string 'InvokeNative' for validation purposes (matching how it would appear in
    -- real source), not the specific native hash being invoked - there is no practical hash->name
    -- table to validate against a specific target native, and this resource has no legitimate
    -- reason to call this at all (confirmed: no bare Citizen.InvokeNative call site anywhere in
    -- this file), so validating the CALLER's shape is the same protection the other 28 wrappers
    -- already provide for their own natives.
    --
    -- Deliberately narrower than it sounds: only this ONE member is wrapped, not the whole Citizen
    -- table (Citizen.Await/SetTimeout/CreateThread/etc. stay completely untouched - those ARE used
    -- constantly, both by this file and by CitizenFX's own internals, and routing them through this
    -- validator would be the same hot-path risk already rejected for pcall/CreateThread/load
    -- above). Citizen itself is intentionally not deep-frozen (not in DEEP_FREEZE_TABLE_NAMES - a
    -- dynamic FXServer framework table, same reasoning as Entity/Player/GlobalState), so this can
    -- only ever be a targeted member wrap, never a full-table guarantee.
    local function protectCitizenNative(name)
        local citizenTable = nativeSnapshot.Citizen
        if trustedType(citizenTable) ~= 'table' then return end
        local original = citizenTable[name]
        if trustedType(original) ~= 'function' then return end

        local wrapper = function(...)
            local stacks = gatherStack(2)
            local callOk, isValid, reason = trustedPcall(validateNativeCallStack, name, stacks, 0)
            if not callOk or not isValid then
                if reportTamper then
                    reportTamper('native-exec', callOk and (reason or name) or ('exec-error:' .. name))
                end
                return
            end
            return original(...)
        end

        wrappedCitizenMembers[name] = wrapper
        trustedRawset(citizenTable, name, wrapper)
    end

    protectCitizenNative('InvokeNative')

    -- Upvalue mutation bypasses every public-slot identity check: the function object stays exactly
    -- the same while debug.setupvalue swaps its private dependencies. Protect the introspection and
    -- mutation entry points themselves. Wails never legitimately calls these PUBLIC debug members
    -- (its integrity code holds private references captured above), so this boundary is intentionally
    -- stricter than the general native validator: only a direct Citizen-internal caller is allowed.
    -- Injected/resource code is blocked, latched and reported before the debug primitive can run.
    --
    -- Updating frozenTableBackings is essential: Wails.Native.debug is a readonly proxy over that
    -- backing. Leaving the original C function there would hand an attacker the exact bypass again
    -- even after the public global debug table was wrapped.
    local function protectDebugFunction(name)
        local debugTable = originalTableIdentities.debug
        local debugBacking = frozenTableBackings.debug
        if trustedType(debugTable) ~= 'table' or trustedType(debugBacking) ~= 'table' then return end
        local original = trustedRawget(debugTable, name)
        if trustedType(original) ~= 'function' then return end

        local wrapper = function(...)
            local caller = trustedDebugGetInfo(2, 'S')
            local callerSource = caller and caller.short_src
            if trustedType(callerSource) == 'string'
                and trustedStringSub(callerSource, 1, CITIZEN_PREFIX_LEN) == CITIZEN_PREFIX
            then
                return original(...)
            end
            if reportTamper then reportTamper('debug-api', name) end
            return nil
        end

        wrappedDebugMembers[name] = wrapper
        debugBacking[name] = wrapper
        trustedRawset(debugTable, name, wrapper)
    end

    local PROTECTED_DEBUG_FUNCTIONS = {
        'getinfo', 'getupvalue', 'setupvalue', 'upvalueid', 'upvaluejoin',
        'getlocal', 'setlocal', 'sethook', 'gethook', 'getregistry',
        'getmetatable', 'setmetatable', 'getuservalue', 'setuservalue', 'debug',
    }
    for i = 1, #PROTECTED_DEBUG_FUNCTIONS do
        protectDebugFunction(PROTECTED_DEBUG_FUNCTIONS[i])
    end

    -- Cheap safety valve for siteValidityCache/activeLinesCache (see their declaration above for
    -- why unbounded growth isn't realistically reachable here - this is defense-in-depth, not a
    -- load-bearing guard). Bounded iteration: bails the moment it confirms the cache is oversized,
    -- never walks further than UNBOUNDED_CACHE_SAFETY_CAP + 1 entries.
    local function clearCacheIfOversized(cache)
        local count = 0
        for _ in trustedPairs(cache) do
            count = count + 1
            if count > UNBOUNDED_CACHE_SAFETY_CAP then
                for staleKey in trustedPairs(cache) do cache[staleKey] = nil end
                return
            end
        end
    end

    -- Dedicated re-assert loop for these slots (see "own dedicated periodic re-assert loop" in the
    -- block header for why this isn't folded into the invoker watchdog above in this first pass).
    Native.CreateThread(function()
        while true do
            Native.Wait(NATIVE_SLOT_GUARD_INTERVAL_MS)
            for name, wrapper in trustedPairs(wrappedNativeWrappers) do
                if trustedRawget(globalEnvironment, name) ~= wrapper then
                    trustedRawset(globalEnvironment, name, wrapper)
                    if reportTamper then reportTamper('native-exec-shadow', name) end
                end
            end
            local citizenTable = nativeSnapshot.Citizen
            if trustedType(citizenTable) == 'table' then
                if trustedRawget(globalEnvironment, 'Citizen') ~= citizenTable then
                    trustedRawset(globalEnvironment, 'Citizen', citizenTable)
                    if reportTamper then reportTamper('global-library-slot', 'Citizen') end
                end
                for name, wrapper in trustedPairs(wrappedCitizenMembers) do
                    if trustedRawget(citizenTable, name) ~= wrapper then
                        trustedRawset(citizenTable, name, wrapper)
                        if reportTamper then reportTamper('citizen-member-shadow', name) end
                    end
                end
            end
            local debugTable = originalTableIdentities.debug
            if trustedType(debugTable) == 'table' then
                for name, wrapper in trustedPairs(wrappedDebugMembers) do
                    if trustedRawget(debugTable, name) ~= wrapper then
                        trustedRawset(debugTable, name, wrapper)
                        if reportTamper then reportTamper('debug-member-shadow', name) end
                    end
                end
            end
            clearCacheIfOversized(siteValidityCache)
            clearCacheIfOversized(activeLinesCache)
            flushTamperReport()
        end
    end)
end

initNativeExecValidation()

-- ----------------------------------------------------------------------------
-- [2/3] Client main — session token + detection config + report/enabled helpers.
-- ----------------------------------------------------------------------------

trustedWailsTable.SessionToken = nil
local sessionToken = nil -- private copy; rawset(Wails, 'SessionToken', ...) cannot desynchronise reporting
local trustedSessionToken = nil -- separate cell used to repair debug.setupvalue(sessionToken = nil)

-- detectionConfig is the actual source of truth IsEnabled reads from - never exposed directly on
-- any public table, so no amount of tampering with Wails.DetectionConfig (replace the slot, mutate
-- a member, rawset a shadow) can affect what IsEnabled returns. Wails.DetectionConfig itself is
-- only ever a READONLY view built by makeReadonlyConfigView below, purely for a user detection
-- that wants to display/introspect the config - writes to it are dropped and reported as tamper,
-- reads pass through to the real table. wails:init (below) is the only legitimate writer.
local detectionConfig = {} -- nothing enabled until the server relays real config via wails:init
local trustedDetectionConfig = detectionConfig
local trustedDetectionConfigSnapshot = {}

local function updateDetectionConfigBaseline(config)
    local snapshot = {}
    for key, value in trustedNext, config do snapshot[key] = value end
    trustedDetectionConfig = config
    trustedDetectionConfigSnapshot = snapshot
end

local function makeReadonlyConfigView(source)
    return Native.setmetatable({}, {
        __index = source,
        __newindex = function(_, key)
            if reportTamper then reportTamper('detection-config-write', Native.tostring(key)) end
        end,
        -- Same reasoning as Wails.Native's proxy: without this, getmetatable(Wails.DetectionConfig)
        -- would hand back this metatable, and .__index would hand back `source` itself - a direct,
        -- writable reference to the private table the whole point of this view is to hide.
        __metatable = false,
        __pairs = function() return readonlyPairs(source) end,
    })
end

trustedWailsTable.DetectionConfig = makeReadonlyConfigView(detectionConfig)
trustedDetectionConfigView = trustedWailsTable.DetectionConfig
local transportSessionId = nil
local transportEpoch = nil
local transportLastFailure = nil
local transportBrowserReady = false
local transportBrowserCapability = nil
local pendingTransportConfigJson = nil
local c2sLaneSet = {}
local registeredControlLanes = {}

local function postPendingTransportInit()
    if not transportBrowserReady
        or Native.type(transportBrowserCapability) ~= 'string'
        or Native.type(pendingTransportConfigJson) ~= 'string'
    then
        return false
    end
    Native.SendNUIMessage(internalApiCapability, {
        type = 'secure_transport_init',
        browserCapability = transportBrowserCapability,
        data = { configJson = pendingTransportConfigJson },
    })
    return true
end

local function secureSend(messageType, payload, priority, lane)
    if not transportSessionId or Native.type(messageType) ~= 'string' or Native.type(payload) ~= 'table' then
        return false
    end
    Native.SendNUIMessage(internalApiCapability, {
        type = 'secure_transport_send',
        browserCapability = transportBrowserCapability,
        data = {
            messageType = messageType,
            payload = payload,
            priority = priority or 'normal',
            lane = lane,
        },
    })
    return true
end
local trustedSecureSend = secureSend -- separate upvalue cell for closure-integrity repair

-- Do not publish secureSend. Exposing Transport.Send handed injected Lua a first-class encryption
-- oracle even after SendNUIMessage itself was capability-guarded. All legitimate callers in this
-- fused chunk use the private lexical function directly.
local transportBacking = {}
local Transport = Native.setmetatable({}, {
    __index = transportBacking,
    __newindex = function(_, key)
        if reportTamper then reportTamper('transport-api', Native.tostring(key)) end
    end,
    __metatable = false,
})
trustedWailsTable.Transport = Transport
trustedTransport = Transport

local function installTransportConfig(configJson)
    if Native.type(configJson) ~= 'string' or #configJson > 8192 then return false end
    local ok, config = Native.pcall(Native.json.decode, configJson)
    if not ok or Native.type(config) ~= 'table' or config.protocolVersion ~= 2 then return false end
    if Native.type(config.sessionId) ~= 'string' or #config.sessionId ~= 32 then return false end
    if Native.type(config.epoch) ~= 'number' then return false end
    if Native.type(config.c2sLanes) ~= 'table' or Native.type(config.s2cLanes) ~= 'table' then return false end

    local expectedLengths = { 32, 48, 64 }
    local nextC2sLaneSet = {}
    for i = 1, 3 do
        local c2sName = config.c2sLanes[i]
        local s2cName = config.s2cLanes[i]
        if Native.type(c2sName) ~= 'string' or #c2sName ~= expectedLengths[i] then return false end
        if Native.type(s2cName) ~= 'string' or #s2cName ~= expectedLengths[i] then return false end
        nextC2sLaneSet[c2sName] = i

        if not registeredControlLanes[s2cName] then
            local laneIndex = i
            local laneName = s2cName
            Native.RegisterNetEvent(internalApiCapability, laneName)
            Native.AddEventHandler(internalApiCapability, laneName, function(frameJson)
                if Native.type(frameJson) ~= 'string' or #frameJson > (3 * 1024 * 1024) then
                    if reportTamper then reportTamper('transport-control', 'invalid-frame') end
                    return
                end
                Native.SendNUIMessage(internalApiCapability, {
                    type = 'secure_transport_control',
                    browserCapability = transportBrowserCapability,
                    data = { lane = laneIndex, frameJson = frameJson },
                })
            end)
            registeredControlLanes[s2cName] = true
        end
    end

    transportSessionId = config.sessionId
    transportEpoch = config.epoch
    transportLastFailure = nil
    c2sLaneSet = nextC2sLaneSet
    pendingTransportConfigJson = configJson
    postPendingTransportInit()
    return true
end

-- SendNUIMessage is not a queued delivery mechanism during page startup. The browser therefore
-- calls this only after ui.js's secure-transport block (top of the file, see its own marker
-- comments) installed its message listener; only then do we post the cached bootstrap. A NUI
-- reload repeats the callback and receives the same live session.
Native.RegisterNUICallback(internalApiCapability, 'secure_transport_browser_ready', function(data, cb)
    if Native.type(data) ~= 'table'
        or Native.type(data.browserCapability) ~= 'string'
        or #data.browserCapability ~= 64
    then
        cb({ success = false, error = 'invalid_browser_capability' })
        return
    end
    transportBrowserCapability = data.browserCapability
    transportBrowserReady = true
    local posted = postPendingTransportInit()
    cb({ success = true, initPosted = posted })
end)

Native.RegisterNUICallback(internalApiCapability, 'secure_transport_packet', function(data, cb)
    if Native.type(data) ~= 'table'
        or data.browserCapability ~= transportBrowserCapability
        or data.sessionId ~= transportSessionId
        or Native.type(data.eventName) ~= 'string'
        or not c2sLaneSet[data.eventName]
        or Native.type(data.frameJson) ~= 'string'
        or #data.frameJson > (3 * 1024 * 1024)
    then
        cb({ success = false, error = 'invalid_secure_packet' })
        return
    end
    transportLastFailure = nil
    Native.TriggerServerEvent(internalApiCapability, data.eventName, data.frameJson)
    cb({ success = true })
end)

Native.RegisterNUICallback(internalApiCapability, 'secure_transport_ready', function(data, cb)
    if Native.type(data) == 'table'
        and data.browserCapability == transportBrowserCapability
        and data.sessionId == transportSessionId
        and data.epoch == transportEpoch
    then
        transportLastFailure = nil
        secureSend('transport_ready', { clientTimer = readClientTimer() }, 'critical')
        cb({ success = true })
        return
    end
    cb({ success = false, error = 'session_mismatch' })
end)

Native.RegisterNUICallback(internalApiCapability, 'secure_transport_status', function(data, cb)
    if Native.type(data) == 'table'
        and data.browserCapability == transportBrowserCapability
        and Native.type(data.code) == 'string'
    then
        transportLastFailure = Native.string.sub(data.code, 1, 64)
        if data.code == 'init_failed' then
            trustedPcall(
                trustedTriggerServerEvent,
                'wails:transportInitFailed',
                transportLastFailure,
                Native.type(data.detail) == 'string' and Native.string.sub(data.detail, 1, 160) or ''
            )
        end
    end
    cb({ success = true })
end)

local secureControlHandlers = {}
local setNativeWatchEnabled

Native.RegisterNUICallback(internalApiCapability, 'secure_transport_control', function(data, cb)
    if Native.type(data) ~= 'table'
        or data.browserCapability ~= transportBrowserCapability
        or data.sessionId ~= transportSessionId
        or Native.type(data.payload) ~= 'table'
    then
        cb({ success = false, error = 'session_mismatch' })
        return
    end

    local handler = secureControlHandlers[data.messageType]
    if Native.type(handler) ~= 'function' then
        cb({ success = false, error = 'unknown_control_message' })
        return
    end

    local callOk, accepted, controlError = Native.pcall(handler, data.payload, data.lane)
    if not callOk or accepted ~= true then
        cb({ success = false, error = controlError or 'control_handler_failed' })
        return
    end
    cb({ success = true })
end)

-- ----------------------------------------------------------------------------
-- Client liveness heartbeat (user-authored originally, redesigned 2026-07-24 — kept as its own
-- distinct mechanism, separate from the encrypted AES-GCM detection/evidence/webrtc carriers
-- above). History:
--   1. Key was a hardcoded string baked into the client - replaced with a real per-session key
--      generated server-side by Node's CSPRNG.
--   2. Plaintext was tostring(a function reference) - meaningless, the server never actually
--      checked it. Replaced with a strictly-increasing counter the server tracks per player, so a
--      captured packet can't be replayed later.
--   3. The original's own internal self-checks (comparing key/nonce/counter against hardcoded
--      values, plus a `richtig1..richtig8`/SetTimeout self-heal loop comparing this function and
--      its inner helpers against backup references) were never ported: in that project's presumed
--      multi-file layout a bare global could plausibly be reassigned by something else running in
--      the same environment. Here every one of these is a genuine Lua `local` inside this single
--      fused chunk - not reachable or reassignable from any other code at all, hook or not - and
--      the always-running watchdog thread just above already restores/reports tampering with the
--      bare globals (string/table/math/TriggerServerEvent/etc.) this function's helpers read from,
--      within NATIVE_SLOT_GUARD_INTERVAL_MS (1s). A second, narrower self-check here would just be
--      dead code checking a condition that can't occur in this architecture.
--   4. Redesigned 2026-07-24 (perf + correctness follow-up to the ChaCha20-Poly1305 version this
--      replaced): the counter has no confidentiality requirement, only authenticity, so encrypting
--      it with a hand-rolled ARX cipher was solving a problem this heartbeat never had - and was
--      the sole source of every bug this mechanism ever had (see git history / project memory).
--      Now authenticate-only: Poly1305 tags the plaintext counter directly, keyed by a genuinely
--      random one-time key the server pre-generates and hands out ahead of use (real CSPRNG
--      output, never derived from anything, so there is no key-schedule/cipher to get subtly
--      wrong). Both sides index into their local copy of the key batch by
--      (counter - batch start), not by consumption order, so one ordinary lost heartbeat packet
--      can never desync the two sides - see server.lua's mirrored comment. No nonce is needed
--      anymore either: uniqueness comes from each key being used exactly once, not from a per-
--      message nonce.
-- ----------------------------------------------------------------------------

-- Lowered from 5000ms (2026-07-24, same day as the Poly1305 redesign above): a tick is now a
-- single cheap Poly1305 call instead of two ChaCha20 block computations, so there is no longer a
-- performance reason to keep this slow - a stopped/hooked client is now detected roughly 2.5x
-- faster. See server.lua's CLIENT_HEARTBEAT_MISS_THRESHOLD_MS/CLIENT_HEARTBEAT_CHECK_INTERVAL_MS
-- and ingress.js's HEARTBEAT_KEY_*_BATCH_SIZE, which are all scaled together with this value.
local HEARTBEAT_SEND_INTERVAL_MS = 2000
-- Request more keys once fewer than this many unused ones remain ahead of the current counter -
-- comfortably before HEARTBEAT_KEY_REFILL_BATCH_SIZE (ingress.js) would actually run out, since a
-- round trip over the already-open secure transport is effectively instant. Scaled with
-- HEARTBEAT_SEND_INTERVAL_MS to keep the same ~120s real-time buffer as before (24 * 5000ms).
local HEARTBEAT_KEY_REFILL_THRESHOLD = 60
-- If a refill request's response never arrives (lost secure-transport frame, momentary
-- state.ready=false server-side, etc.), heartbeatRefillInFlight must not stay true forever - that
-- would permanently stop this client from ever asking again, silently exhausting the batch and
-- eventually reading as a stopped heartbeat (kick, or a ban if ping stays healthy) purely because
-- one message got lost, not because of any actual tampering. A round trip over the already-open
-- secure transport is normally near-instant, so this is a generous grace period, not a tight retry.
local HEARTBEAT_KEY_REFILL_RETRY_MS = 10000
local heartbeatKeyBatch = {} -- [i] = raw 32-byte one-time key; index (counter - heartbeatBatchStartCounter)
local heartbeatBatchStartCounter = 0
local heartbeatSessionFingerprint = nil -- first key ever seen this session; nil until wails:init's first real batch
local heartbeatRefillInFlight = false
local heartbeatRefillRequestedAt = 0
local heartbeatCounter = 0
local heartbeatThreadStarted = false

local function hexToBytes(hex)
    if type(hex) ~= 'string' or #hex == 0 or #hex % 2 ~= 0 then return nil end
    local parts = {}
    for i = 1, #hex, 2 do
        local byte = Native.tonumber(trustedStringSub(hex, i, i + 1), 16)
        if not byte then return nil end
        parts[#parts + 1] = trustedStringChar(byte)
    end
    return trustedTableConcat(parts)
end

-- Decodes and validates a JSON array of hex-encoded 32-byte keys (from wails:init or a
-- heartbeat_key_batch refill push) - nil (not a partial array) on any malformed entry, matching
-- server.lua's decodeHeartbeatKeyBatchJson: a batch that's half-decodable is not safely usable.
local function decodeHeartbeatKeyBatch(keys)
    if Native.type(keys) ~= 'table' or #keys == 0 then return nil end
    local decoded = {}
    for i = 1, #keys do
        local raw = hexToBytes(keys[i])
        if not raw or #raw ~= 32 then return nil end
        decoded[i] = raw
    end
    return decoded
end

-- ----------------------------------------------------------------------------
-- Poly1305 authentication tag (RFC 8439 §2.5), the ONLY crypto primitive this heartbeat uses since
-- the 2026-07-24 redesign (see header comment above - a ChaCha20 keystream previously sat on top
-- of this to encrypt the counter, removed entirely since the counter has no confidentiality
-- requirement). Uses 13-bit limbs (10 limbs = 130 bits) rather than the usual 26-bit/5-limb
-- reference layout: the standard layout's intermediate multiply-accumulate sums need ~56 bits of
-- precision, which plain Lua numbers cannot represent exactly (53-bit mantissa) - 13-bit limbs keep
-- every intermediate comfortably under 40 bits. Verified byte-for-byte against Node's native
-- chacha20-poly1305 (real OpenSSL, not a self-consistency check) and against the RFC 8439 §2.5.2
-- published test vector - see scripts/test-heartbeat-crypto.mjs.
-- ----------------------------------------------------------------------------
local POLY_LIMB_BITS = 13
local POLY_LIMB_SIZE = 2 ^ POLY_LIMB_BITS
local POLY_NUM_LIMBS = 10
-- 2^130 - 5 in 13-bit limbs (all-ones limbs except the lowest, which is 5 less).
local POLY_P_LIMBS = {
    POLY_LIMB_SIZE - 5, POLY_LIMB_SIZE - 1, POLY_LIMB_SIZE - 1, POLY_LIMB_SIZE - 1, POLY_LIMB_SIZE - 1,
    POLY_LIMB_SIZE - 1, POLY_LIMB_SIZE - 1, POLY_LIMB_SIZE - 1, POLY_LIMB_SIZE - 1, POLY_LIMB_SIZE - 1,
}

-- Packs up to 17 bytes (LE), optionally with one extra "1" bit appended right after the data (the
-- per-block padding RFC 8439 §2.5.1 requires), into POLY_NUM_LIMBS limbs, LSB-first. Never holds
-- more than ~20 bits in the rolling buffer at once.
local polyBytesToLimbs = LPH_JIT_MAX(function(data, addPadBit)
    local limbs = {}
    for i = 1, POLY_NUM_LIMBS do limbs[i] = 0 end
    local bitBuffer, bitCount, limbIndex = 0, 0, 1
    local function push(value, nbits)
        bitBuffer = bitBuffer + value * (2 ^ bitCount)
        bitCount = bitCount + nbits
        while bitCount >= POLY_LIMB_BITS and limbIndex <= POLY_NUM_LIMBS do
            limbs[limbIndex] = bitBuffer % POLY_LIMB_SIZE
            bitBuffer = trustedMathFloor(bitBuffer / POLY_LIMB_SIZE)
            bitCount = bitCount - POLY_LIMB_BITS
            limbIndex = limbIndex + 1
        end
    end
    for i = 1, #data do push(trustedStringByte(data, i), 8) end
    if addPadBit then push(1, 1) end
    if bitCount > 0 and limbIndex <= POLY_NUM_LIMBS then
        limbs[limbIndex] = bitBuffer % POLY_LIMB_SIZE
    end
    return limbs
end)

-- Inverse of polyBytesToLimbs, fixed at 16 output bytes - only used after the accumulator has
-- already been reduced to fit in 128 bits.
local polyLimbsToBytes16 = LPH_JIT_MAX(function(limbs)
    local bytes = {}
    local bitBuffer, bitCount, byteIndex = 0, 0, 1
    for i = 1, POLY_NUM_LIMBS do
        bitBuffer = bitBuffer + limbs[i] * (2 ^ bitCount)
        bitCount = bitCount + POLY_LIMB_BITS
        while bitCount >= 8 and byteIndex <= 16 do
        bytes[byteIndex] = trustedStringChar(bitBuffer % 256)
        bitBuffer = trustedMathFloor(bitBuffer / 256)
            bitCount = bitCount - 8
            byteIndex = byteIndex + 1
        end
    end
    while byteIndex <= 16 do
        bytes[byteIndex] = trustedStringChar(0)
        byteIndex = byteIndex + 1
    end
    return trustedTableConcat(bytes)
end)

-- RFC 8439 §2.5.1 clamp, applied directly to the raw r bytes before limb-splitting.
local polyClampR = LPH_JIT_MAX(function(rBytes)
    local b = {}
    for i = 1, 16 do b[i] = trustedStringByte(rBytes, i) end
    b[4] = b[4] % 16
    b[8] = b[8] % 16
    b[12] = b[12] % 16
    b[16] = b[16] % 16
    b[5] = b[5] - (b[5] % 4)
    b[9] = b[9] - (b[9] % 4)
    b[13] = b[13] - (b[13] % 4)
    local parts = {}
    for i = 1, 16 do parts[i] = trustedStringChar(b[i]) end
    return trustedTableConcat(parts)
end)

-- h = (h + block) * r mod (2^130 - 5), all in 13-bit limbs. Every intermediate product/sum here
-- stays comfortably under 2^40 - see the header comment above for why that matters in plain Lua.
local polyBlock = LPH_JIT_MAX(function(h, blockLimbs, r)
    for i = 1, POLY_NUM_LIMBS do h[i] = h[i] + blockLimbs[i] end

    local d = {}
    for k = 0, 2 * POLY_NUM_LIMBS - 2 do d[k] = 0 end
    for i = 0, POLY_NUM_LIMBS - 1 do
        local hi = h[i + 1]
        if hi ~= 0 then
            for j = 0, POLY_NUM_LIMBS - 1 do
                d[i + j] = d[i + j] + hi * r[j + 1]
            end
        end
    end
    -- 2^130 ≡ 5 (mod p): fold every limb at or beyond position POLY_NUM_LIMBS back down, scaled by 5.
    for k = 2 * POLY_NUM_LIMBS - 2, POLY_NUM_LIMBS, -1 do
        d[k - POLY_NUM_LIMBS] = d[k - POLY_NUM_LIMBS] + d[k] * 5
    end

    local carry = 0
    local out = {}
    for i = 0, POLY_NUM_LIMBS - 1 do
        local v = d[i] + carry
        out[i + 1] = v % POLY_LIMB_SIZE
        carry = trustedMathFloor(v / POLY_LIMB_SIZE)
    end
    while carry > 0 do
        local v = out[1] + carry * 5
        out[1] = v % POLY_LIMB_SIZE
        carry = trustedMathFloor(v / POLY_LIMB_SIZE)
        local idx = 2
        while carry > 0 and idx <= POLY_NUM_LIMBS do
            local v2 = out[idx] + carry
            out[idx] = v2 % POLY_LIMB_SIZE
    carry = trustedMathFloor(v2 / POLY_LIMB_SIZE)
            idx = idx + 1
        end
    end
    for i = 1, POLY_NUM_LIMBS do h[i] = out[i] end
end)

local polyLimbsGE = LPH_JIT_MAX(function(a, b)
    for i = POLY_NUM_LIMBS, 1, -1 do
        if a[i] > b[i] then return true end
        if a[i] < b[i] then return false end
    end
    return true
end)

local polyLimbsSub = LPH_JIT_MAX(function(a, b)
    local out = {}
    local borrow = 0
    for i = 1, POLY_NUM_LIMBS do
        local v = a[i] - b[i] - borrow
        if v < 0 then v = v + POLY_LIMB_SIZE; borrow = 1 else borrow = 0 end
        out[i] = v
    end
    return out
end)

local poly1305Mac = LPH_JIT_MAX(function(msg, otk)
    local r = polyBytesToLimbs(polyClampR(trustedStringSub(otk, 1, 16)), false)
    local s = trustedStringSub(otk, 17, 32)

    local h = {}
    for i = 1, POLY_NUM_LIMBS do h[i] = 0 end

    local pos, n = 1, #msg
    while pos <= n do
        local take = trustedMathMin(16, n - pos + 1)
        local block = trustedStringSub(msg, pos, pos + take - 1)
        polyBlock(h, polyBytesToLimbs(block, true), r)
        pos = pos + take
    end

    if polyLimbsGE(h, POLY_P_LIMBS) then h = polyLimbsSub(h, POLY_P_LIMBS) end
    h[POLY_NUM_LIMBS] = h[POLY_NUM_LIMBS] % 2048 -- keep only the low 11 bits of the top limb -> h mod 2^128

    local hBytes = polyLimbsToBytes16(h)
    local mac = {}
    local carry = 0
    for i = 1, 16 do
        local sum = trustedStringByte(hBytes, i) + trustedStringByte(s, i) + carry
        mac[i] = trustedStringChar(sum % 256)
        carry = trustedMathFloor(sum / 256)
    end
    return trustedTableConcat(mac)
end)

-- zumserver: the trusted captured TriggerServerEvent reference, not the bare global - same
-- reasoning as flushTamperReport above, a same-environment wrapper/no-op on the bare global must
-- not be able to silently eat heartbeat traffic.
local zumserver = trustedTriggerServerEvent

local function ensureHeartbeatThreadStarted()
    if heartbeatThreadStarted then return end
    heartbeatThreadStarted = true
    Native.CreateThread(function()
        while true do
            local nextCounter = heartbeatCounter + 1
            local keyIndex = nextCounter - heartbeatBatchStartCounter
            local key = heartbeatKeyBatch[keyIndex]
            if key then
                heartbeatCounter = nextCounter
                -- Second, independent channel for the same latched tamper signal flushTamperReport
                -- already sends every NATIVE_SLOT_GUARD_INTERVAL_MS over the static
                -- wails:nativeTampered event: if that specific static event were ever the one thing
                -- a same-environment hook managed to intercept, this Poly1305-authenticated
                -- heartbeat - different key(s), different event, different carrier entirely -
                -- still gets the same tamper signal through. Sends the actual finding COUNT
                -- (2026-07-24, was a bare 0/1 flag) - still just one number, but the server/Panel
                -- can now tell "one isolated finding" from "several/escalating" on this backup
                -- channel too, not just on the primary wails:nativeTampered one. Bounded by
                -- MAX_LATCHED_TAMPER_FINDINGS (at most 2 digits) - never shrinks once latched.
                local tamperCount = #latchedTamperFindings
                local plaintext = tostring(heartbeatCounter) .. ':' .. tostring(tamperCount)
                local tag = poly1305Mac(plaintext, key)
                trustedPcall(zumserver, 'machmaldieseseinedingoderso', plaintext, tag)

                -- Ask for more well before actually running out - see the constant's own comment.
                -- Also re-asks if a previous request has been in flight too long without its
                -- response ever landing (see HEARTBEAT_KEY_REFILL_RETRY_MS's own comment) - a lost
                -- refill response must not permanently stop this client from ever asking again.
                local remaining = #heartbeatKeyBatch - keyIndex
                local refillStale = heartbeatRefillInFlight
                    and (readClientTimer() - heartbeatRefillRequestedAt) > HEARTBEAT_KEY_REFILL_RETRY_MS
                if remaining < HEARTBEAT_KEY_REFILL_THRESHOLD and (not heartbeatRefillInFlight or refillStale) then
                    heartbeatRefillInFlight = true
                    heartbeatRefillRequestedAt = readClientTimer()
                    secureSend('heartbeat_key_request', {}, 'critical')
                end
            end
            -- If key is nil (batch exhausted and a refill hasn't landed yet), this tick is simply
            -- skipped - heartbeatCounter is NOT advanced, so the next successful send just needs to
            -- be greater than the last one the server accepted, same as it always has. A gap here
            -- reads as a slightly longer heartbeat interval, not a replay/desync - see
            -- HEARTBEAT_FIRST_MISS_GRACE_MS/the miss-check thread in server.lua for what happens if
            -- this genuinely never recovers.
            Native.Wait(HEARTBEAT_SEND_INTERVAL_MS)
        end
    end)
end

secureControlHandlers.heartbeat_key_batch = function(data)
    local decodedKeys = decodeHeartbeatKeyBatch(data.keys)
    if not decodedKeys then return end
    for i = 1, #decodedKeys do
        heartbeatKeyBatch[#heartbeatKeyBatch + 1] = decodedKeys[i]
    end
    heartbeatRefillInFlight = false
end

-- Routed through Wails.Native (see invoker block above) rather than bare globals — a same-
-- environment tamper attempt that wraps/no-ops the bare TriggerServerEvent would otherwise
-- neuter our own reporting pipeline even with the snapshot in place.
Native.RegisterNetEvent(internalApiCapability, 'wails:init')
Native.AddEventHandler(internalApiCapability, 'wails:init', function(token, config, transportConfigJson, heartbeatKeyBatchJson)
    if Native.type(token) ~= 'string' or #token ~= 32 then return end
    sessionToken = token
    trustedSessionToken = token
    trustedWailsTable.SessionToken = token
    -- Real config lands in the private local; the public slot only ever gets a fresh readonly
    -- view over it. wails:init can legitimately fire more than once (reconnect, config push),
    -- which is exactly why DetectionConfig isn't in protectedWailsSlots - see its declaration.
    detectionConfig = Native.type(config) == 'table' and config or {}
    updateDetectionConfigBaseline(detectionConfig)
    trustedWailsTable.DetectionConfig = makeReadonlyConfigView(detectionConfig)
    trustedDetectionConfigView = trustedWailsTable.DetectionConfig
    if not installTransportConfig(transportConfigJson) and reportTamper then
        reportTamper('transport-init', 'invalid-config')
    end

    local decodeOk, hexKeys = Native.pcall(Native.json.decode, heartbeatKeyBatchJson)
    local decodedKeys = (decodeOk and Native.type(hexKeys) == 'table') and decodeHeartbeatKeyBatch(hexKeys) or nil
    if decodedKeys then
        -- Only reset the counter/batch when the batch actually changed (compared by its first
        -- key) - wails:init fires more than once per connection for the SAME batch (playerJoining
        -- + this client's own wails:requestInit thread below both fire on every normal join), and
        -- resetting on every fire raced against the already-running heartbeat thread: a heartbeat
        -- accepted between two same-batch wails:init fires got rejected as a replay the moment the
        -- second reset landed after it. See server.lua's mirrored fix for the full timeline, and
        -- secureControlHandlers.heartbeat_key_batch above for the SEPARATE append-only refill path
        -- (which must never re-trigger this reset).
        if heartbeatSessionFingerprint ~= decodedKeys[1] then
            heartbeatKeyBatch = decodedKeys
            heartbeatBatchStartCounter = 0
            heartbeatCounter = 0
            heartbeatSessionFingerprint = decodedKeys[1]
            heartbeatRefillInFlight = false
        end
        ensureHeartbeatThreadStarted()
    elseif reportTamper then
        reportTamper('heartbeat-init', 'invalid-key')
    end
end)

-- Bootstrap recovery is intentionally static; all normal client->server traffic, including the
-- liveness challenge response, moves to the encrypted dynamic carriers after wails:init.
-- A resource restart does not fire playerJoining again for an already connected player.
-- Request the existing per-player secure session once this client resource has booted so reporting
-- works after `restart Wails` without requiring the player to reconnect.
Native.CreateThread(function()
    Native.Wait(0)
    Native.TriggerServerEvent(internalApiCapability, 'wails:requestInit')
end)

-- Display-only live telemetry. Some OneSync builds expose speed/ammo/model natives unreliably
-- on the server, so the server may use this authenticated, rate-limited snapshot as a fallback
-- for the Panel's live player card. This is never used as an anti-cheat signal.
Native.CreateThread(function()
    while true do
        Native.Wait(1000)
        if sessionToken then
            Native.pcall(function()
                local ped = PlayerPedId()
                local weaponHash = GetSelectedPedWeapon(ped)
                local state = {
                    speed = GetEntitySpeed(ped),
                    weapon = tostring(weaponHash),
                    ammo = GetAmmoInPedWeapon(ped, weaponHash),
                    vehicle = false,
                }
                if IsPedInAnyVehicle(ped, false) then
                    local vehicle = GetVehiclePedIsIn(ped, false)
                    if vehicle and vehicle ~= 0 then
                        state.vehicle = {
                            model = tostring(GetEntityModel(vehicle)),
                            speed = GetEntitySpeed(vehicle),
                            health = GetEntityHealth(vehicle),
                        }
                    end
                end
                secureSend('live_state', state, 'normal')
            end)
        end
    end
end)

--- Reports a confirmed detection to the server for validation + banning.
--- @param detectionType string one of the categories from CLAUDE.md (e.g. "Teleport", "NoClip")
--- @param reason string human-readable reason shown in the Panel's ban list
-- Calls the private secureSend directly, NOT Transport.Send/Wails.Transport.Send. The watchdog
-- above only clears a rawset(Transport, "Send", noop) shadow once every
-- NATIVE_SLOT_GUARD_INTERVAL_MS (1000ms) - an attacker who sets the shadow, waits for exactly this
-- call to route through it, then clears the shadow again before the next tick would silently eat
-- every detection report and never show up as a lasting mismatch. Ordinary table/global shadowing
-- cannot touch secureSend; the debug-upvalue path is separately blocked and repaired below.
local trustedReportBody = function(detectionType, reason)
    if not sessionToken then return end
    secureSend('detection_report', { detectionType = detectionType, reason = reason }, 'critical')
end
trustedWailsTable.Report = LPH_NO_UPVALUES(trustedReportBody)
trustedReport = trustedWailsTable.Report

--- Detections should check this before running their loop body, so a Panel-side toggle
--- (delivered at auth handshake) actually disables them without a resource restart.
-- Reads the private detectionConfig, never trustedWailsTable.DetectionConfig - see that variable's
-- declaration for why the public slot can never be trusted for this, even fully replaced.
local trustedIsEnabledBody = function(detectionType)
    return detectionConfig[detectionType] == true
end
trustedWailsTable.IsEnabled = LPH_NO_UPVALUES(trustedIsEnabledBody)
trustedIsEnabled = trustedWailsTable.IsEnabled

-- Public function identity alone is insufficient: debug.setupvalue can rewrite a closure while
-- leaving `before == Wails.Report` true. LPH_NO_UPVALUES removes the sensitive upvalues from the
-- public Luraph functions; this runtime verifier additionally repairs the development fallback,
-- the private bodies and their mutable state if a pre-captured debug primitive bypasses the public
-- debug wrappers above.
local function captureStableUpvalues(fn)
    local baseline = {}
    if trustedType(trustedDebugGetUpvalue) ~= 'function' then return baseline end
    for i = 1, 30 do
        local name, value = trustedDebugGetUpvalue(fn, i)
        if not name then break end
        baseline[i] = { name = name, value = value }
    end
    return baseline
end

local publicClosureBaselines = {
    { label = 'Report', fn = trustedReport, upvalues = captureStableUpvalues(trustedReport) },
    { label = 'IsEnabled', fn = trustedIsEnabled, upvalues = captureStableUpvalues(trustedIsEnabled) },
}

local function restoreNamedUpvalue(fn, functionName, targetName, expectedValue)
    if trustedType(trustedDebugGetUpvalue) ~= 'function'
        or trustedType(trustedDebugSetupvalue) ~= 'function'
    then
        return
    end
    for i = 1, 30 do
        local name, value = trustedDebugGetUpvalue(fn, i)
        if not name then return end
        if name == targetName then
            if value ~= expectedValue then
                trustedDebugSetupvalue(fn, i, expectedValue)
                if reportTamper then reportTamper('closure-upvalue', functionName .. '.' .. targetName) end
            end
            return
        end
    end
end

verifyTrustedPublicClosures = function()
    -- Repair shared lexical cells first. setupvalue on either private body updates the same cell
    -- every other Wails closure sees, which is why comparing only the public function is useless.
    if sessionToken ~= trustedSessionToken then
        sessionToken = trustedSessionToken
        if reportTamper then reportTamper('closure-upvalue', 'Report.sessionToken') end
    end
    if secureSend ~= trustedSecureSend then
        secureSend = trustedSecureSend
        if reportTamper then reportTamper('closure-upvalue', 'Report.secureSend') end
    end
    if detectionConfig ~= trustedDetectionConfig then
        detectionConfig = trustedDetectionConfig
        if reportTamper then reportTamper('closure-upvalue', 'IsEnabled.detectionConfig') end
    end

    restoreNamedUpvalue(trustedReportBody, 'Report', 'sessionToken', trustedSessionToken)
    restoreNamedUpvalue(trustedReportBody, 'Report', 'secureSend', trustedSecureSend)
    restoreNamedUpvalue(trustedIsEnabledBody, 'IsEnabled', 'detectionConfig', trustedDetectionConfig)

    -- Restore in-place edits such as `for k in pairs(config) do config[k] = false end`.
    for key, expected in trustedNext, trustedDetectionConfigSnapshot do
        if trustedRawget(trustedDetectionConfig, key) ~= expected then
            trustedRawset(trustedDetectionConfig, key, expected)
            if reportTamper then reportTamper('detection-config-upvalue', Native.tostring(key)) end
        end
    end
    for key in trustedNext, trustedDetectionConfig do
        if trustedRawget(trustedDetectionConfigSnapshot, key) == nil then
            trustedRawset(trustedDetectionConfig, key, nil)
            if reportTamper then reportTamper('detection-config-upvalue', Native.tostring(key)) end
        end
    end

    -- The un-obfuscated LPH_NO_UPVALUES fallback is a one-upvalue forwarding closure. Keep that
    -- forwarding target immutable too; real Luraph output normally exposes no corresponding cell.
    if trustedType(trustedDebugGetUpvalue) == 'function'
        and trustedType(trustedDebugSetupvalue) == 'function'
    then
        for i = 1, #publicClosureBaselines do
            local closure = publicClosureBaselines[i]
            for index, expected in trustedNext, closure.upvalues do
                local currentName, currentValue = trustedDebugGetUpvalue(closure.fn, index)
                if currentName ~= expected.name or currentValue ~= expected.value then
                    trustedDebugSetupvalue(closure.fn, index, expected.value)
                    if reportTamper then
                        reportTamper('public-closure-upvalue', closure.label .. '.' .. Native.tostring(expected.name))
                    end
                end
            end
        end
    end

    -- A hook on this Wails watchdog coroutine is never legitimate. Executor-local hooks are
    -- blocked at debug.sethook before installation; a hook forced directly onto this coroutine is
    -- removed here as a second layer.
    if trustedType(trustedDebugGetHook) == 'function' and trustedType(trustedDebugSetHook) == 'function' then
        local hookOk, hook = trustedPcall(trustedDebugGetHook)
        if hookOk and hook ~= nil then
            trustedPcall(trustedDebugSetHook)
            if reportTamper then reportTamper('debug-hook', 'wails-watchdog') end
        end
    end
end

-- ----------------------------------------------------------------------------
-- [3/3] Client WebRTC glue — thin relay between the NUI page (web/ui.js) and the
-- server webrtc section. Never touches the WebRTC/WebGL logic itself, just moves
-- JSON both directions across the NUI boundary. Routed through Wails.Native.
-- ----------------------------------------------------------------------------

local webrtcBrowserCapability = nil

local function sendWebrtcNuiMessage(message)
    if Native.type(webrtcBrowserCapability) ~= 'string' or Native.type(message) ~= 'table' then
        return false
    end
    message.browserCapability = webrtcBrowserCapability
    Native.SendNUIMessage(internalApiCapability, message)
    return true
end

Native.RegisterNUICallback(internalApiCapability, 'webrtc_browser_ready', function(data, cb)
    if Native.type(data) ~= 'table'
        or Native.type(data.browserCapability) ~= 'string'
        or #data.browserCapability ~= 64
    then
        cb({ success = false, error = 'invalid_browser_capability' })
        return
    end
    webrtcBrowserCapability = data.browserCapability
    cb({ success = true })
end)

Native.RegisterNUICallback(internalApiCapability, 'webrtc_event', function(data, cb)
    if Native.type(data) ~= 'table' or data.browserCapability ~= webrtcBrowserCapability then
        cb({ success = false, error = 'invalid_payload' })
        return
    end
    secureSend('webrtc_client_event', { eventType = data.eventType, data = data.data }, 'normal')
    cb({ success = true })
end)

-- Evidence clips are created by the NUI's local ring buffer only after the server asks for a
-- capture as part of a pending ban. The NUI never receives a target player id: FXServer's event
-- `source` remains the authoritative identity on the server-side upload path.
-- Note: this can only ever confirm that TriggerServerEvent was actually called, not that FXServer
-- accepted the resulting network event - a payload big enough to overflow the reliable-event size
-- ceiling still fires this callback with success = true, since that failure happens beneath Lua's
-- visibility (see AGENTS.md's evidence-upload debugging history). What this DOES fix: the
-- callback used to report success = true unconditionally even when the `if` below was false and
-- TriggerServerEvent was never called at all (no SessionToken yet, or a malformed NUI payload) -
-- ui.js had no way to tell "sent, might have been dropped" apart from "never sent", which cost
-- real debugging time chasing the wrong half of the pipeline.
Native.RegisterNUICallback(internalApiCapability, 'evidence_upload', function(data, cb)
    if not sessionToken then
        cb({ success = false, error = 'no_session_token' })
        return
    end
    if Native.type(data) ~= 'table' or data.browserCapability ~= webrtcBrowserCapability then
        cb({ success = false, error = 'invalid_payload' })
        return
    end
    secureSend('evidence_upload', data, 'bulk')
    cb({ success = true })
end)

secureControlHandlers.evidence_capture = function(data)
    if Native.type(data.captureId) ~= 'string' or #data.captureId > 128 then return false, 'invalid_capture_id' end
    return sendWebrtcNuiMessage({ type = 'capture_evidence', data = { captureId = data.captureId } })
end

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

-- ----------------------------------------------------------------------------
-- [4/4] Native value watcher — Panel-triggered, admin/dev-only diagnostic tool.
--
-- Watches a large, best-effort list of read-only client-side Is*/Get*(ped/player) natives and
-- reports every value CHANGE (not every value) to the server — e.g. IsPedFalling flipping
-- false -> true. This client NEVER starts watching itself: it only ever runs after the server
-- targets it through the encrypted `native_watch_set_enabled` control message, which the server
-- only ever sends in response to a Panel action gated there to Wails staff/admin.
--
-- GAME NATIVE READS USE PINNED GLOBALS. FiveM normally resolves them lazily through `_G.__index`,
-- so they are absent from pairs(_G). The bootstrap explicitly resolves every name below, stores the
-- reference in Wails.Native and pins the same reference into the raw global slot. The watchdog then
-- detects/restores `_G[name] = nop` shadows exactly like ordinary globals. This still cannot detect
-- an engine-level native dispatcher hook below Lua; server-authoritative OneSync remains necessary.
--
-- Single-context (ped, playerId) natives only — no arbitrary/unknown arguments, so nothing here can
-- reference an invalid handle and crash the client. A couple of natives that need one extra FIXED
-- constant (e.g. IsPedArmed's weapon-type bitmask) are wrapped the same way. Best-effort: some of
-- these may not exist on a given build; buildAvailableNativeWatchList() below silently drops any
-- entry whose native isn't a function at watch-start, and every call is still pcall-guarded on top
-- of that (a wrong signature just means that one entry never contributes a value, never a crash).
local NATIVE_WATCH_LIST = {
    -- Movement / locomotion
    { name = 'IsPedFalling', call = function(ctx) return IsPedFalling(ctx.ped) end },
    { name = 'IsPedRagdoll', call = function(ctx) return IsPedRagdoll(ctx.ped) end },
    { name = 'IsPedRunning', call = function(ctx) return IsPedRunning(ctx.ped) end },
    { name = 'IsPedSprinting', call = function(ctx) return IsPedSprinting(ctx.ped) end },
    { name = 'IsPedStrafing', call = function(ctx) return IsPedStrafing(ctx.ped) end },
    { name = 'IsPedWalking', call = function(ctx) return IsPedWalking(ctx.ped) end },
    { name = 'IsPedStopped', call = function(ctx) return IsPedStopped(ctx.ped) end },
    { name = 'IsPedSwimming', call = function(ctx) return IsPedSwimming(ctx.ped) end },
    { name = 'IsPedSwimmingUnderWater', call = function(ctx) return IsPedSwimmingUnderWater(ctx.ped) end },
    { name = 'IsPedJumping', call = function(ctx) return IsPedJumping(ctx.ped) end },
    { name = 'IsPedDiving', call = function(ctx) return IsPedDiving(ctx.ped) end },
    { name = 'IsPedClimbing', call = function(ctx) return IsPedClimbing(ctx.ped) end },
    { name = 'IsPedVaulting', call = function(ctx) return IsPedVaulting(ctx.ped) end },
    { name = 'IsPedOnFoot', call = function(ctx) return IsPedOnFoot(ctx.ped) end },
    { name = 'IsPedOnVehicle', call = function(ctx) return IsPedOnVehicle(ctx.ped) end },
    { name = 'IsPedInParachuteFreeFall', call = function(ctx) return IsPedInParachuteFreeFall(ctx.ped) end },
    { name = 'IsPedInFlyingVehicle', call = function(ctx) return IsPedInFlyingVehicle(ctx.ped) end },
    { name = 'IsPedDucking', call = function(ctx) return IsPedDucking(ctx.ped) end },
    { name = 'IsPedGettingUp', call = function(ctx) return IsPedGettingUp(ctx.ped) end },
    { name = 'IsPedGettingIntoAVehicle', call = function(ctx) return IsPedGettingIntoAVehicle(ctx.ped) end },

    -- Combat / weapon state
    { name = 'IsPedShooting', call = function(ctx) return IsPedShooting(ctx.ped) end },
    { name = 'IsPedReloading', call = function(ctx) return IsPedReloading(ctx.ped) end },
    { name = 'IsPedInMeleeCombat', call = function(ctx) return IsPedInMeleeCombat(ctx.ped) end },
    { name = 'IsPedDoingDriveby', call = function(ctx) return IsPedDoingDriveby(ctx.ped) end },
    { name = 'IsPedAimingFromCover', call = function(ctx) return IsPedAimingFromCover(ctx.ped) end },
    { name = 'IsPedInCover', call = function(ctx) return IsPedInCover(ctx.ped) end },
    { name = 'IsPedArmed', call = function(ctx) return IsPedArmed(ctx.ped, 7) end }, -- 7 = all weapon types bitmask
    { name = 'IsPedCurrentWeaponSilenced', call = function(ctx) return IsPedCurrentWeaponSilenced(ctx.ped) end },
    { name = 'IsPedGoingIntoCover', call = function(ctx) return IsPedGoingIntoCover(ctx.ped) end },
    { name = 'IsPlayerFreeAiming', call = function(ctx) return IsPlayerFreeAiming(ctx.playerId) end },
    { name = 'IsPlayerTargettingAnything', call = function(ctx) return IsPlayerTargettingAnything(ctx.playerId) end },

    -- Health / status
    { name = 'IsPedDeadOrDying', call = function(ctx) return IsPedDeadOrDying(ctx.ped, true) end },
    { name = 'IsEntityDead', call = function(ctx) return IsEntityDead(ctx.ped) end },
    { name = 'IsPedFatallyInjured', call = function(ctx) return IsPedFatallyInjured(ctx.ped) end },
    { name = 'IsPedInjured', call = function(ctx) return IsPedInjured(ctx.ped) end },
    { name = 'IsPedHuman', call = function(ctx) return IsPedHuman(ctx.ped) end },
    { name = 'IsPedCuffed', call = function(ctx) return IsPedCuffed(ctx.ped) end },
    { name = 'IsPedBeingArrested', call = function(ctx) return IsPedBeingArrested(ctx.ped) end },
    { name = 'IsPedBeingJacked', call = function(ctx) return IsPedBeingJacked(ctx.ped) end },
    { name = 'IsPedJacking', call = function(ctx) return IsPedJacking(ctx.ped) end },
    { name = 'IsEntityInvincible', call = function(ctx) return IsEntityInvincible(ctx.ped) end },

    -- Vehicle-related
    { name = 'IsPedInAnyVehicle', call = function(ctx) return IsPedInAnyVehicle(ctx.ped, false) end },
    { name = 'IsPedInAnyPoliceVehicle', call = function(ctx) return IsPedInAnyPoliceVehicle(ctx.ped) end },
    { name = 'IsPedInAnyHeli', call = function(ctx) return IsPedInAnyHeli(ctx.ped) end },
    { name = 'IsPedInAnyPlane', call = function(ctx) return IsPedInAnyPlane(ctx.ped) end },
    { name = 'IsPedInAnyBoat', call = function(ctx) return IsPedInAnyBoat(ctx.ped) end },
    { name = 'IsPedInAnySub', call = function(ctx) return IsPedInAnySub(ctx.ped) end },
    { name = 'IsPedInAnyTaxi', call = function(ctx) return IsPedInAnyTaxi(ctx.ped) end },
    { name = 'IsPedHangingOnToVehicle', call = function(ctx) return IsPedHangingOnToVehicle(ctx.ped) end },
    { name = 'IsPedOnMount', call = function(ctx) return IsPedOnMount(ctx.ped) end },

    -- Camera (client-only — no server equivalent, still useful telemetry)
    { name = 'IsAimCamActive', call = function() return IsAimCamActive() end },
    { name = 'IsFirstPersonAimCamActive', call = function() return IsFirstPersonAimCamActive() end },
    { name = 'IsGameplayCamRendering', call = function() return IsGameplayCamRendering() end },

    -- Numeric getters (still worth diffing on change)
    { name = 'GetEntityHealth', call = function(ctx) return GetEntityHealth(ctx.ped) end },
    { name = 'GetPedArmour', call = function(ctx) return GetPedArmour(ctx.ped) end },
    { name = 'GetEntitySpeed', call = function(ctx) return GetEntitySpeed(ctx.ped) end },
    { name = 'GetSelectedPedWeapon', call = function(ctx) return tostring(GetSelectedPedWeapon(ctx.ped)) end },
}

local NATIVE_WATCH_INTERVAL_MS = 250
local NATIVE_WATCH_DEBUG = false

local nativeWatchAvailable = nil -- built lazily on first start; entries confirmed to exist on this build
local nativeWatchBaseline = {}
local nativeWatchRunning = false
local nativeWatchTickCount = 0

local function buildAvailableNativeWatchList()
    local available = {}
    local missing = {}
    for _, entry in ipairs(NATIVE_WATCH_LIST) do
        -- The bootstrap pinned available protected game natives into `_G`, so this lookup verifies
        -- that this build supplied the native and that the watch entry can safely run.
        if type(_G[entry.name]) == 'function' then
            Native.table.insert(available, entry)
        else
            Native.table.insert(missing, entry.name)
        end
    end
    -- Native-watch test prints, silenced 2026-07-23 (was previously deliberately not gated behind
    -- DEV - kept as comments rather than deleted in case the count is needed again to debug
    -- native-watch reporting nothing).
    -- print(('^3[Wails]^7 native-watch: %d/%d natives available'):format(#available, #NATIVE_WATCH_LIST))
    -- if #missing > 0 then
    --     print('^3[Wails]^7 native-watch: unavailable -> ' .. table.concat(missing, ', '))
    -- end
    return available
end

setNativeWatchEnabled = function(enabled)
    if not enabled then
        nativeWatchRunning = false
        return true
    end
    if nativeWatchRunning then return true end -- already running

    nativeWatchRunning = true
    nativeWatchBaseline = {}
    nativeWatchTickCount = 0
    if not nativeWatchAvailable then
        nativeWatchAvailable = buildAvailableNativeWatchList()
    end

    Native.CreateThread(function()
        while nativeWatchRunning do
            Native.Wait(NATIVE_WATCH_INTERVAL_MS)
            nativeWatchTickCount = nativeWatchTickCount + 1

            -- pcall around the whole tick: a single misbehaving native/metatable must not be able
            -- to kill this loop (or, worse, propagate into an uncaught client-side error).
            local tickOk, tickError = Native.pcall(function()
                -- PlayerPedId/PlayerId are game natives too (bare, same reasoning as the watch list).
                local ctx = { ped = PlayerPedId(), playerId = PlayerId() }
                local changes = {}
                local callErrors = 0
                for _, entry in ipairs(nativeWatchAvailable) do
                    local callOk, value = Native.pcall(entry.call, ctx)
                    if callOk then
                        local prev = nativeWatchBaseline[entry.name]
                        if prev == nil then
                            nativeWatchBaseline[entry.name] = value -- first read: capture baseline only, no noisy nil->value report
                        elseif value ~= prev then
                        Native.table.insert(changes, { native = entry.name, from = prev, to = value })
                            nativeWatchBaseline[entry.name] = value
                        end
                    elseif NATIVE_WATCH_DEBUG then
                        callErrors = callErrors + 1
                    end
                end
                if NATIVE_WATCH_DEBUG and (nativeWatchTickCount == 1 or #changes > 0 or callErrors > 0) then
                    Native.print(trustedStringFormat('^3[Wails]^7 native-watch tick=%d ped=%s changes=%d callErrors=%d',
                        nativeWatchTickCount, tostring(ctx.ped), #changes, callErrors
                    ))
                end
                if #changes > 0 and sessionToken then
                    if NATIVE_WATCH_DEBUG then
                        Native.print(trustedStringFormat('^3[Wails]^7 native-watch sending %d change(s)', #changes))
                    end
                    secureSend('native_watch', { changes = changes }, 'normal')
                elseif #changes > 0 and NATIVE_WATCH_DEBUG then
                    print('^3[Wails]^7 native-watch has changes but no session token')
                end
            end)
            if NATIVE_WATCH_DEBUG and not tickOk then
                Native.print(trustedStringFormat('^1[Wails]^7 native-watch tick failed: %s', Native.tostring(tickError)))
            end
        end
    end)
    return true
end

secureControlHandlers.native_watch_set_enabled = function(data)
    if Native.type(data.enabled) ~= 'boolean' then return false, 'invalid_native_watch_state' end
    return setNativeWatchEnabled(data.enabled)
end
