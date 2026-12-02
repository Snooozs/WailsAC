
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
