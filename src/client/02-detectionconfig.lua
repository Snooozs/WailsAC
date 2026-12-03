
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
