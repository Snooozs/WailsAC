-- =============================================================================
-- Wails Anticheat — CLIENT (fused)
-- The order in this file is intentional: invoker → main → webrtc → native-watch. The invoker
-- block MUST run first so it snapshots the natives before anything else in this resource's
-- Lua environment can reassign a global variable.
-- Previously: stuff/client/{invoker,main,webrtc}.lua. [4/4] (native-watch) was added later.
-- =============================================================================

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
        'pcall', 'TriggerServerEvent', 'RegisterNetEvent', 'AddEventHandler',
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
end

-- Keep the actual global table itself in a local upvalue. Replacing the public `_G` slot later
-- must not hide a TriggerServerEvent overwrite from the watchdog below.
local globalEnvironment = _G

Wails = Wails or {}

-- Forward declaration so freezeTable's __newindex (created before the snapshot runs) can close
-- over the tamper reporter that is only wired up *after* the snapshot captured a trusted
-- TriggerServerEvent reference.
local reportTamper
local frozenTableBackings = {}
local frozenTableProxies = {}

local function freezeTable(name, source)
    local backing = {}
    for k, v in pairs(source) do backing[k] = v end
    local proxy = setmetatable({}, {
        __index = backing,
        __newindex = function(_, key, value)
            if backing[key] == nil then
                backing[key] = value
            elseif reportTamper then
                reportTamper('table-member', key)
            end
        end,
        __metatable = false,
        __pairs = function() return next, backing, nil end,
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
    'GetGameTimer', 'PlayerPedId', 'PlayerId', 'QuitGame',
    'GetVehiclePedIsIn', 'NetworkGetEntityOwner', 'GetEntityModel', 'GetResourceState',
    'GetInvokingResource', 'LoadResourceFile', 'GetNumResourceMetadata', 'ToggleUsePickupsForPlayer',
    'GetGameplayCamRot', 'GetGameplayCamCoord', 'IsPedArmed', 'IsPedJumping', 'IsPedDoingBeastJump',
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
    'IsGameplayCamRendering',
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
local wailsMetatable = {
    __newindex = function(t, key, value)
        if protectedWailsSlots[key] and trustedRawget(t, key) ~= nil then
            if reportTamper then reportTamper('wails-api-slot', key) end
            return
        end
        trustedRawset(t, key, value)
    end,
}
-- Never trust another lookup through the public `_G.Wails` slot after this point. `rawset(_G,
-- 'Wails', fake)` bypasses the table metatable completely; a local identity is the only stable
-- root from which the watchdog can restore that public slot instead of accidentally guarding the
-- attacker's replacement table.
local trustedWailsTable = Wails
setmetatable(trustedWailsTable, wailsMetatable)
trustedWailsTable.Native = setmetatable({}, {
    __index = nativeSnapshot,
    __newindex = function(_, key, value)
        if nativeSnapshot[key] == nil then
            nativeSnapshot[key] = value
        elseif reportTamper then
            reportTamper('native', key)
        end
    end,
    __metatable = false,
    __pairs = function() return next, nativeSnapshot, nil end,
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

Native.CreateThread(function()
    while true do
        Native.Wait(NATIVE_SLOT_GUARD_INTERVAL_MS)
        if trustedRawget(globalEnvironment, '_G') ~= globalEnvironment then
            trustedRawset(globalEnvironment, '_G', globalEnvironment)
            if reportTamper then reportTamper('global-environment-slot', '_G') end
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
            end
            if proxy then
                for member in trustedNext, proxy do
                    trustedRawset(proxy, member, nil)
                    if reportTamper then reportTamper('library-shadow', tableName .. '.' .. Native.tostring(member)) end
                end
            end
        end
        if trustedRawget(trustedWailsTable, 'Native') ~= Native then
            trustedRawset(trustedWailsTable, 'Native', Native)
            if reportTamper then reportTamper('wails-native-slot', 'Native') end
        end
        for _, name in Native.ipairs(protectedGlobalFunctions) do
            -- rawset bypasses the proxy's __newindex. The legitimate proxy never owns raw keys.
            if trustedRawget(Native, name) ~= nil then
                trustedRawset(Native, name, nil)
                if reportTamper then reportTamper('native-shadow', name) end
            end
        end
        for _, name in Native.ipairs(PROTECTED_DYNAMIC_FUNCTION_NAMES) do
            if trustedRawget(Native, name) ~= nil then
                trustedRawset(Native, name, nil)
                if reportTamper then reportTamper('native-shadow', name) end
            end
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
        if Native.getmetatable(trustedWailsTable) ~= wailsMetatable then
            Native.setmetatable(trustedWailsTable, wailsMetatable)
            if reportTamper then reportTamper('wails-metatable', 'Wails') end
        end
        flushTamperReport()
    end
end)

-- ----------------------------------------------------------------------------
-- [2/3] Client main — session token + detection config + report/enabled helpers.
-- ----------------------------------------------------------------------------

trustedWailsTable.SessionToken = nil
local sessionToken = nil -- private copy; rawset(Wails, 'SessionToken', ...) cannot desynchronise reporting

-- detectionConfig is the actual source of truth IsEnabled reads from - never exposed directly on
-- any public table, so no amount of tampering with Wails.DetectionConfig (replace the slot, mutate
-- a member, rawset a shadow) can affect what IsEnabled returns. Wails.DetectionConfig itself is
-- only ever a READONLY view built by makeReadonlyConfigView below, purely for a user detection
-- that wants to display/introspect the config - writes to it are dropped and reported as tamper,
-- reads pass through to the real table. wails:init (below) is the only legitimate writer.
local detectionConfig = {} -- nothing enabled until the server relays real config via wails:init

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
        __pairs = function() return next, source, nil end,
    })
end

trustedWailsTable.DetectionConfig = makeReadonlyConfigView(detectionConfig)
trustedDetectionConfigView = trustedWailsTable.DetectionConfig
local transportSessionId = nil
local transportEpoch = nil
local transportReady = false
local transportLastFailure = nil
local transportBrowserReady = false
local pendingTransportConfigJson = nil
local c2sLaneSet = {}
local registeredControlLanes = {}

local function postPendingTransportInit()
    if not transportBrowserReady or Native.type(pendingTransportConfigJson) ~= 'string' then return false end
    Native.SendNUIMessage({
        type = 'secure_transport_init',
        data = { configJson = pendingTransportConfigJson },
    })
    return true
end

local function secureSend(messageType, payload, priority, lane)
    if not transportSessionId or Native.type(messageType) ~= 'string' or Native.type(payload) ~= 'table' then
        return false
    end
    Native.SendNUIMessage({
        type = 'secure_transport_send',
        data = {
            messageType = messageType,
            payload = payload,
            priority = priority or 'normal',
            lane = lane,
        },
    })
    return true
end

local transportBacking = { Send = secureSend }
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
            Native.RegisterNetEvent(laneName)
            Native.AddEventHandler(laneName, function(frameJson)
                if Native.type(frameJson) ~= 'string' or #frameJson > (3 * 1024 * 1024) then
                    if reportTamper then reportTamper('transport-control', 'invalid-frame') end
                    return
                end
                Native.SendNUIMessage({
                    type = 'secure_transport_control',
                    data = { lane = laneIndex, frameJson = frameJson },
                })
            end)
            registeredControlLanes[s2cName] = true
        end
    end

    local sameSession = transportSessionId == config.sessionId and transportEpoch == config.epoch
    transportSessionId = config.sessionId
    transportEpoch = config.epoch
    if not sameSession then transportReady = false end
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
Native.RegisterNUICallback('secure_transport_browser_ready', function(_, cb)
    transportBrowserReady = true
    local posted = postPendingTransportInit()
    cb({ success = true, initPosted = posted })
end)

Native.RegisterNUICallback('secure_transport_packet', function(data, cb)
    if Native.type(data) ~= 'table'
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
    Native.TriggerServerEvent(data.eventName, data.frameJson)
    cb({ success = true })
end)

Native.RegisterNUICallback('secure_transport_ready', function(data, cb)
    if Native.type(data) == 'table' and data.sessionId == transportSessionId and data.epoch == transportEpoch then
        transportReady = true
        transportLastFailure = nil
        secureSend('transport_ready', { clientTimer = readClientTimer() }, 'critical')
        cb({ success = true })
        return
    end
    cb({ success = false, error = 'session_mismatch' })
end)

Native.RegisterNUICallback('secure_transport_status', function(data, cb)
    if Native.type(data) == 'table' and Native.type(data.code) == 'string' then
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

local function collectTransportProbeFailures()
    local failures = {}
    for _, name in Native.ipairs(protectedGlobalFunctions) do
        local trusted = nativeSnapshot[name]
        if trusted and trustedRawget(globalEnvironment, name) ~= trusted then
            failures[#failures + 1] = name
        end
        if trustedRawget(Native, name) ~= nil then
            failures[#failures + 1] = 'shadow:' .. name
        end
    end
    for _, name in Native.ipairs(PROTECTED_DYNAMIC_FUNCTION_NAMES) do
        local trusted = protectedDynamicFunctions[name]
        if trusted and trustedRawget(globalEnvironment, name) ~= trusted then
            failures[#failures + 1] = 'dynamic:' .. name
        end
        if trustedRawget(Native, name) ~= nil then
            failures[#failures + 1] = 'shadow:' .. name
        end
    end
    for _, tableName in Native.ipairs(DEEP_FREEZE_TABLE_NAMES) do
        local original = originalTableIdentities[tableName]
        local backing = frozenTableBackings[tableName]
        local proxy = frozenTableProxies[tableName]
        if original and trustedRawget(globalEnvironment, tableName) ~= original then
            failures[#failures + 1] = tableName
        end
        if original and backing then
            for member, trustedValue in trustedNext, backing do
                if trustedRawget(original, member) ~= trustedValue then
                    failures[#failures + 1] = tableName .. '.' .. Native.tostring(member)
                end
            end
        end
        if proxy then
            for member in trustedNext, proxy do
                failures[#failures + 1] = 'shadow:' .. tableName .. '.' .. Native.tostring(member)
            end
        end
    end
    if trustedRawget(globalEnvironment, '_G') ~= globalEnvironment then failures[#failures + 1] = 'global:_G' end
    if trustedRawget(globalEnvironment, 'Wails') ~= trustedWailsTable then failures[#failures + 1] = 'global:Wails' end
    if trustedRawget(trustedWailsTable, 'Native') ~= Native then failures[#failures + 1] = 'Wails.Native' end
    if trustedRawget(trustedWailsTable, 'Report') ~= trustedReport then failures[#failures + 1] = 'Wails.Report' end
    if trustedRawget(trustedWailsTable, 'Transport') ~= Transport then failures[#failures + 1] = 'Wails.Transport' end
    if trustedIsEnabled and trustedRawget(trustedWailsTable, 'IsEnabled') ~= trustedIsEnabled then failures[#failures + 1] = 'Wails.IsEnabled' end
    if trustedDetectionConfigView and trustedRawget(trustedWailsTable, 'DetectionConfig') ~= trustedDetectionConfigView then failures[#failures + 1] = 'Wails.DetectionConfig' end
    if Native.getmetatable(trustedWailsTable) ~= wailsMetatable then failures[#failures + 1] = 'Wails.metatable' end
    if not transportReady then failures[#failures + 1] = 'transport.not-ready' end
    for i = 1, #latchedTamperFindings do
        failures[#failures + 1] = 'latched:' .. latchedTamperFindings[i]
    end
    return failures
end

local secureControlHandlers = {}
local setNativeWatchEnabled

secureControlHandlers.heartbeat_challenge = function(payload, lane)
    if Native.type(payload.nonce) ~= 'string' or #payload.nonce ~= 32
        or Native.type(payload.challengeId) ~= 'string' or #payload.challengeId ~= 32
        or Native.type(lane) ~= 'number'
    then
        return false, 'invalid_challenge'
    end

    local failures = collectTransportProbeFailures()
    secureSend('heartbeat_ack', {
        nonce = payload.nonce,
        challengeId = payload.challengeId,
        probeOk = #failures == 0,
        probeFailures = failures,
        clientTimer = readClientTimer(),
    }, 'critical', lane)
    return true
end

Native.RegisterNUICallback('secure_transport_control', function(data, cb)
    if Native.type(data) ~= 'table' or data.sessionId ~= transportSessionId or Native.type(data.payload) ~= 'table' then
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

-- Routed through Wails.Native (see invoker block above) rather than bare globals — a same-
-- environment tamper attempt that wraps/no-ops the bare TriggerServerEvent would otherwise
-- neuter our own reporting pipeline even with the snapshot in place.
Native.RegisterNetEvent('wails:init')
Native.AddEventHandler('wails:init', function(token, config, transportConfigJson)
    if Native.type(token) ~= 'string' or #token ~= 32 then return end
    sessionToken = token
    trustedWailsTable.SessionToken = token
    -- Real config lands in the private local; the public slot only ever gets a fresh readonly
    -- view over it. wails:init can legitimately fire more than once (reconnect, config push),
    -- which is exactly why DetectionConfig isn't in protectedWailsSlots - see its declaration.
    detectionConfig = Native.type(config) == 'table' and config or {}
    trustedWailsTable.DetectionConfig = makeReadonlyConfigView(detectionConfig)
    trustedDetectionConfigView = trustedWailsTable.DetectionConfig
    if not installTransportConfig(transportConfigJson) and reportTamper then
        reportTamper('transport-init', 'invalid-config')
    end
end)

-- Bootstrap recovery is intentionally static; all normal client->server traffic, including the
-- liveness challenge response, moves to the encrypted dynamic carriers after wails:init.
-- A resource restart does not fire playerJoining again for an already connected player.
-- Request the existing per-player secure session once this client resource has booted so reporting
-- works after `restart Wails` without requiring the player to reconnect.
Native.CreateThread(function()
    Native.Wait(0)
    Native.TriggerServerEvent('wails:requestInit')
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
-- every detection report and never show up as a lasting mismatch. secureSend is a plain local Lua
-- function; there is no way to shadow or replace it from outside this closure at the Lua level.
function trustedWailsTable.Report(detectionType, reason)
    if not sessionToken then return end
    secureSend('detection_report', { detectionType = detectionType, reason = reason }, 'critical')
end
trustedReport = trustedWailsTable.Report

--- Detections should check this before running their loop body, so a Panel-side toggle
--- (delivered at auth handshake) actually disables them without a resource restart.
-- Reads the private detectionConfig, never trustedWailsTable.DetectionConfig - see that variable's
-- declaration for why the public slot can never be trusted for this, even fully replaced.
function trustedWailsTable.IsEnabled(detectionType)
    return detectionConfig[detectionType] == true
end
trustedIsEnabled = trustedWailsTable.IsEnabled

-- ----------------------------------------------------------------------------
-- [3/3] Client WebRTC glue — thin relay between the NUI page (web/ui.js) and the
-- server webrtc section. Never touches the WebRTC/WebGL logic itself, just moves
-- JSON both directions across the NUI boundary. Routed through Wails.Native.
-- ----------------------------------------------------------------------------

Native.RegisterNUICallback('webrtc_event', function(data, cb)
    if Native.type(data) ~= 'table' then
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
Native.RegisterNUICallback('evidence_upload', function(data, cb)
    if not sessionToken then
        cb({ success = false, error = 'no_session_token' })
        return
    end
    if Native.type(data) ~= 'table' then
        cb({ success = false, error = 'invalid_payload' })
        return
    end
    secureSend('evidence_upload', data, 'bulk')
    cb({ success = true })
end)

secureControlHandlers.evidence_capture = function(data)
    if Native.type(data.captureId) ~= 'string' or #data.captureId > 128 then return false, 'invalid_capture_id' end
    Native.SendNUIMessage({ type = 'capture_evidence', data = { captureId = data.captureId } })
    return true
end

secureControlHandlers.webrtc_start_stream = function(data)
    Native.SendNUIMessage({ type = 'start_stream', data = { streamId = data.streamId, iceServers = data.iceServers } })
    return true
end

secureControlHandlers.webrtc_offer = function(data)
    Native.SendNUIMessage({ type = 'webrtc_offer', data = { offer = data.offer, streamId = data.streamId } })
    return true
end

secureControlHandlers.webrtc_ice_candidate = function(data)
    Native.SendNUIMessage({ type = 'webrtc_ice_candidate', data = { candidate = data.candidate, streamId = data.streamId } })
    return true
end

secureControlHandlers.webrtc_stop_stream = function(data)
    Native.SendNUIMessage({ type = 'stop_stream', data = { streamId = data.streamId } })
    return true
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
            table.insert(available, entry)
        else
            table.insert(missing, entry.name)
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
                            table.insert(changes, { native = entry.name, from = prev, to = value })
                            nativeWatchBaseline[entry.name] = value
                        end
                    elseif NATIVE_WATCH_DEBUG then
                        callErrors = callErrors + 1
                    end
                end
                if NATIVE_WATCH_DEBUG and (nativeWatchTickCount == 1 or #changes > 0 or callErrors > 0) then
                    print(('^3[Wails]^7 native-watch tick=%d ped=%s changes=%d callErrors=%d'):format(
                        nativeWatchTickCount, tostring(ctx.ped), #changes, callErrors
                    ))
                end
                if #changes > 0 and sessionToken then
                    if NATIVE_WATCH_DEBUG then
                        print(('^3[Wails]^7 native-watch sending %d change(s)'):format(#changes))
                    end
                    secureSend('native_watch', { changes = changes }, 'normal')
                elseif #changes > 0 and NATIVE_WATCH_DEBUG then
                    print('^3[Wails]^7 native-watch has changes but no session token')
                end
            end)
            if NATIVE_WATCH_DEBUG and not tickOk then
                print(('^1[Wails]^7 native-watch tick failed: %s'):format(tostring(tickError)))
            end
        end
    end)
    return true
end

secureControlHandlers.native_watch_set_enabled = function(data)
    if Native.type(data.enabled) ~= 'boolean' then return false, 'invalid_native_watch_state' end
    return setNativeWatchEnabled(data.enabled)
end
