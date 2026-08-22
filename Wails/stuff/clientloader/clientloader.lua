-- Wails Auto Clientloader (Beta)
--
-- This file is deliberately a tiny, client-only bootstrap. It executes inside the managed target
-- resource, asks the single Wails server broker for that resource's Lua payload, validates every
-- byte, and runs the chunks in their declared order. Keep this bootstrap readable and outside a
-- Luraph VM: duplicating a virtualized loader in every resource delayed or silently prevented the
-- request loop that the original scripts depended on.

if IsDuplicityVersion() then return end

local resourceName = GetCurrentResourceName()
if type(resourceName) ~= 'string'
    or #resourceName < 1
    or #resourceName > 128
    or resourceName:find('[^%w_.%-]')
then
    return
end

local resourceStartOrder = nil
local resourceProviderAliases = nil

local function cacheResourceStartOrder()
    if resourceStartOrder ~= nil then return true end
    if type(GetNumResources) ~= 'function' or type(GetResourceByFindIndex) ~= 'function' then
        return false
    end
    resourceStartOrder = {}
    resourceProviderAliases = {}
    local count = tonumber(GetNumResources())
    if not count or count < 0 or count > 2048 then return false end
    local orderedResources = {}
    for index = 0, count - 1 do
        local name = GetResourceByFindIndex(index)
        if type(name) == 'string' and #name > 0 then
            resourceStartOrder[name:lower()] = index
            orderedResources[#orderedResources + 1] = { name = name, index = index }
        end
    end
    if type(GetNumResourceMetadata) ~= 'function'
        or type(GetResourceMetadata) ~= 'function'
    then
        return true
    end
    for index = 1, #orderedResources do
        local resource = orderedResources[index]
        local provideCount = tonumber(GetNumResourceMetadata(resource.name, 'provide')) or 0
        if provideCount >= 0 and provideCount <= 128 then
            for provideIndex = 0, provideCount - 1 do
                local alias = GetResourceMetadata(resource.name, 'provide', provideIndex)
                if type(alias) == 'string' and #alias >= 1 and #alias <= 128
                    and not alias:find('[^%w_.%-]')
                then
                    local aliasKey = alias:lower()
                    local existing = resourceProviderAliases[aliasKey]
                    if existing == nil then
                        resourceProviderAliases[aliasKey] = resource.name
                    elseif type(existing) == 'string'
                        and existing:lower() ~= resource.name:lower()
                    then
                        resourceProviderAliases[aliasKey] = false
                    end
                end
            end
        end
    end
    return true
end

local function resolveProviderResource(provider)
    local eventProvider = provider == 'txAdmin' and 'monitor' or provider
    local aliasProvider = resourceProviderAliases
        and resourceProviderAliases[eventProvider:lower()]
    return type(aliasProvider) == 'string' and aliasProvider or eventProvider
end

-- Literal exports used by a resource may sit inside functions that run much later. A provider
-- appearing after this resource in Cfx's startup order therefore cannot be a bootstrap dependency;
-- waiting for it would deadlock providers such as qb-core against downstream qb-inventory calls.
-- If this runtime cannot expose the resource order, retain the stricter legacy readiness behavior.
local function providerCanBlockStartup(provider)
    if not cacheResourceStartOrder() then return true end
    local resolvedProvider = resolveProviderResource(provider)
    if resolvedProvider:lower() == resourceName:lower() then return false end
    local currentIndex = resourceStartOrder[resourceName:lower()]
    local providerIndex = resourceStartOrder[resolvedProvider:lower()]
    if type(currentIndex) ~= 'number' or type(providerIndex) ~= 'number' then return true end
    return providerIndex < currentIndex
end

local requestEvent = '__wails_clientloader:request'
local payloadEvent = '__wails_clientloader:payload:' .. resourceName
local payloadChunkEvent = '__wails_clientloader:payload-chunk:' .. resourceName
local transferStatusEvent = '__wails_clientloader:status:' .. resourceName
local chunkAckEvent = '__wails_clientloader:chunk-ack'
local bootstrapEvent = '__wails_clientloader:bootstrap'
local bootstrapAckEvent = '__wails_clientloader:bootstrap-ack'
local failureEvent = '__wails_clientloader:failure'
local successEvent = '__wails_clientloader:success'
local timeoutMs = 80000
local maxFiles = 1024
local maxPayloadBytes = 200 * 1024 * 1024
local chunkBytes = 64 * 1024
local maxChunksPerFile = 4096
local maxExportDependencies = 512
local exportReadinessTimeoutMs = 60000
local exportReadinessPollMs = 250

local loaded = false
local loading = false
local failed = false
local expectedBootstrapToken = nil
local acknowledgedBootstrapToken = nil
local lastProgressAt = nil
local chunkTransfer = nil

local frameworkDefinitions = {
    esx = {
        provider = 'es_extended',
        readinessExport = 'getSharedObject',
    },
    qbcore = {
        provider = 'qb-core',
        readinessExport = 'GetCoreObject',
    },
    ox_lib = {
        provider = 'ox_lib',
        readinessExport = 'hasLoaded',
    },
    qbox = {
        provider = 'qbx_core',
        readinessExport = 'GetPlayerData',
        registrationIsReady = true,
    },
    nd_core = {
        provider = 'ND_Core',
        readinessExport = 'getPlayer',
        registrationIsReady = true,
    },
    ox_core = {
        provider = 'ox_core',
        readinessExport = 'GetPlayer',
        registrationIsReady = true,
    },
    -- vRP exposes Proxy/Tunnel modules instead of a Cfx readiness export. Its external manifest
    -- sources still execute in their original order; only require the real provider resource to
    -- be fully started before those sources and their local consumers are run.
    vrp = {
        provider = 'vrp',
        resourceStateIsReady = true,
    },
}

local frameworkProviderHints = {
    ['es_extended'] = 'esx',
    ['qb-core'] = 'qbcore',
    ['ox_lib'] = 'ox_lib',
    ['qbx_core'] = 'qbox',
    ['ND_Core'] = 'nd_core',
    ['ox_core'] = 'ox_core',
    ['vrp'] = 'vrp',
}

local frameworkMemberHints = {
    ESX = {
        framework = 'esx',
        members = {
            Game = true,
            GetPlayerData = true,
            IsPlayerLoaded = true,
            PlayerData = true,
            RegisterClientCallback = true,
            RegisterInput = true,
            SecureNetEvent = true,
            ShowNotification = true,
            TriggerServerCallback = true,
            UI = true,
        },
    },
    QBCore = {
        framework = 'qbcore',
        members = {
            ClientCallbacks = true,
            Config = true,
            Functions = true,
            PlayerData = true,
            ServerCallbacks = true,
            Shared = true,
        },
    },
    QBX = {
        framework = 'qbox',
        members = {
            PlayerData = true,
        },
    },
    NDCore = {
        framework = 'nd_core',
        anyMember = true,
    },
    Ox = {
        framework = 'ox_core',
        anyMember = true,
    },
    Proxy = {
        framework = 'vrp',
        members = {
            addInterface = true,
            getInterface = true,
        },
    },
    Tunnel = {
        framework = 'vrp',
        members = {
            bindInterface = true,
            getInterface = true,
            setDestDelay = true,
        },
    },
    vRP = {
        framework = 'vrp',
        anyMember = true,
    },
    lib = {
        framework = 'ox_lib',
        anyMember = true,
        callable = true,
    },
    cache = {
        framework = 'ox_lib',
        members = {
            coords = true,
            game = true,
            ped = true,
            playerId = true,
            resource = true,
            seat = true,
            serverId = true,
            vehicle = true,
            weapon = true,
        },
    },
}

local function frameworkBelongsToCurrentResource(frameworkName)
    local definition = frameworkDefinitions[frameworkName]
    if definition and definition.provider:lower() == resourceName:lower() then return true end
    if frameworkName == 'qbcore' then
        return resourceName:lower() == 'qbx_core'
    end
    return false
end

local function addFrameworkRequirement(requirements, frameworkName)
    if frameworkDefinitions[frameworkName]
        and not frameworkBelongsToCurrentResource(frameworkName)
    then
        requirements[frameworkName] = true
    end
end

local function isIdentifierStart(byte)
    return type(byte) == 'number'
        and ((byte >= 65 and byte <= 90) or (byte >= 97 and byte <= 122) or byte == 95)
end

local function isIdentifierPart(byte)
    return isIdentifierStart(byte) or (type(byte) == 'number' and byte >= 48 and byte <= 57)
end

local function skipLongBracket(value, index)
    if string.byte(value, index) ~= 91 then return nil end
    local cursor = index + 1
    while string.byte(value, cursor) == 61 do cursor = cursor + 1 end
    if string.byte(value, cursor) ~= 91 then return nil end
    local closing = ']' .. string.rep('=', cursor - index - 1) .. ']'
    local closeAt = string.find(value, closing, cursor + 1, true)
    return closeAt and (closeAt + #closing) or (#value + 1)
end

local function skipShortString(value, index)
    local quote = string.byte(value, index)
    local cursor = index + 1
    while cursor <= #value do
        local byte = string.byte(value, cursor)
        if byte == 92 then
            cursor = cursor + 2
        elseif byte == quote then
            return cursor + 1
        else
            cursor = cursor + 1
        end
    end
    return #value + 1
end


local function skipLineComment(value, index)
    local lineEnd = string.find(value, '\n', index, true)
    return lineEnd and (lineEnd + 1) or (#value + 1)
end

local function skipTrivia(value, index)
    local cursor = index
    while cursor <= #value do
        local byte = string.byte(value, cursor)
        if byte == 9 or byte == 10 or byte == 11 or byte == 12 or byte == 13 or byte == 32 then
            cursor = cursor + 1
        elseif byte == 45 and string.byte(value, cursor + 1) == 45 then
            local longEnd = skipLongBracket(value, cursor + 2)
            cursor = longEnd or skipLineComment(value, cursor + 2)
        else
            break
        end
    end
    return cursor
end

local function readIdentifier(value, index)
    if not isIdentifierStart(string.byte(value, index)) then return nil, index end
    local cursor = index + 1
    while isIdentifierPart(string.byte(value, cursor)) do cursor = cursor + 1 end
    return string.sub(value, index, cursor - 1), cursor
end

local function readDependencyString(value, index)
    local quote = string.byte(value, index)
    if quote ~= 34 and quote ~= 39 then return nil, index end
    local cursor = index + 1
    local startAt = cursor
    while cursor <= #value do
        local byte = string.byte(value, cursor)
        if byte == 92 then
            return nil, skipShortString(value, index)
        elseif byte == quote then
            return string.sub(value, startAt, cursor - 1), cursor + 1
        end
        cursor = cursor + 1
    end
    return nil, #value + 1
end


local function readBracketedDependencyString(value, index)
    if string.byte(value, index) ~= 91 then return nil, index end
    local cursor = skipTrivia(value, index + 1)
    local result
    result, cursor = readDependencyString(value, cursor)
    if not result then return nil, cursor end
    cursor = skipTrivia(value, cursor)
    if string.byte(value, cursor) ~= 93 then return nil, cursor end
    return result, cursor + 1
end

local function parseExportDependency(value, index)
    local cursor = skipTrivia(value, index)
    local provider
    if string.byte(value, cursor) == 91 then
        provider, cursor = readBracketedDependencyString(value, cursor)
    elseif string.byte(value, cursor) == 46 then
        cursor = skipTrivia(value, cursor + 1)
        provider, cursor = readIdentifier(value, cursor)
    end
    if type(provider) ~= 'string' or #provider < 1 or #provider > 128
        or provider:find('[^%w_.%-]')
    then
        return nil
    end

    cursor = skipTrivia(value, cursor)
    local accessByte = string.byte(value, cursor)
    local exportName
    if accessByte == 58 or accessByte == 46 then
        cursor = skipTrivia(value, cursor + 1)
        exportName, cursor = readIdentifier(value, cursor)
    elseif accessByte == 91 then
        exportName, cursor = readBracketedDependencyString(value, cursor)
    end
    if type(exportName) ~= 'string' or #exportName < 1 or #exportName > 128
        or exportName:find('[^%w_.%-]')
    then
        return nil
    end
    cursor = skipTrivia(value, cursor)
    if string.byte(value, cursor) ~= 40 then return nil end
    return { provider = provider, exportName = exportName }
end

local function collectFrameworkMemberHint(value, identifier, index, requirements)
    local hint = frameworkMemberHints[identifier]
    if not hint then return end
    local cursor = skipTrivia(value, index)
    local accessByte = string.byte(value, cursor)
    if hint.callable and accessByte == 40 then
        addFrameworkRequirement(requirements, hint.framework)
        return
    end
    if accessByte ~= 46 and accessByte ~= 58 then return end
    local member = readIdentifier(value, skipTrivia(value, cursor + 1))
    if member and (hint.anyMember or hint.members[member] == true) then
        addFrameworkRequirement(requirements, hint.framework)
    end
end

local function collectPayloadDependencies(value, dependencies, frameworks)
    local cursor = 1
    while cursor <= #value do
        local byte = string.byte(value, cursor)
        if byte == 34 or byte == 39 then
            cursor = skipShortString(value, cursor)
        elseif byte == 45 and string.byte(value, cursor + 1) == 45 then
            local longEnd = skipLongBracket(value, cursor + 2)
            cursor = longEnd or skipLineComment(value, cursor + 2)
        elseif byte == 91 then
            cursor = skipLongBracket(value, cursor) or (cursor + 1)
        elseif isIdentifierStart(byte) then
            local identifier, nextCursor = readIdentifier(value, cursor)
            if identifier == 'exports' then
                local dependency = parseExportDependency(value, nextCursor)
                if dependency and dependency.provider ~= resourceName
                    and providerCanBlockStartup(dependency.provider)
                then
                    addFrameworkRequirement(
                        frameworks,
                        frameworkProviderHints[dependency.provider]
                    )
                    local key = dependency.provider .. '\0' .. dependency.exportName
                    if dependencies[key] == nil then
                        dependencies[key] = dependency
                        dependencies.count = dependencies.count + 1
                        if dependencies.count > maxExportDependencies then return false end
                    end
                end
            else
                collectFrameworkMemberHint(value, identifier, nextCursor, frameworks)
            end
            cursor = nextCursor
        else
            cursor = cursor + 1
        end
    end
    return true
end

-- Cfx serializes Lua function references as tables carrying a callable metatable. Accept only the
-- two shapes that the runtime can actually invoke; an arbitrary table returned by a forged or
-- incomplete export registration must not satisfy readiness.
local function isCallableExport(value)
    if type(value) == 'function' then return true end
    if type(value) ~= 'table' then return false end
    local ok, valueMetatable = pcall(getmetatable, value)
    return ok and type(rawget(value, '__cfx_functionReference')) == 'string'
        and type(valueMetatable) == 'table'
        and type(valueMetatable.__call) == 'function'
end

local function resolveDynamicExport(dependency)
    local eventProvider = dependency.provider == 'txAdmin' and 'monitor' or dependency.provider
    local stateProvider = resolveProviderResource(eventProvider)
    local state = GetResourceState(stateProvider)
    if state ~= 'started' and state ~= 'starting' then return nil end
    local resolvedExport = false
    local eventOk = pcall(
        TriggerEvent,
        ('__cfx_export_%s_%s'):format(eventProvider, dependency.exportName),
        function(exportValue)
            if isCallableExport(exportValue) then resolvedExport = exportValue end
        end
    )
    return eventOk and resolvedExport or false
end

local function probeDynamicExport(dependency)
    local resolvedExport = resolveDynamicExport(dependency)
    if resolvedExport == nil then return nil end
    return isCallableExport(resolvedExport)
end

local function waitForDynamicExports(dependencies, deadline)
    local pending = {}
    for key, dependency in pairs(dependencies) do
        if key ~= 'count' and probeDynamicExport(dependency) == false then
            pending[#pending + 1] = dependency
        end
    end
    if #pending == 0 then return true end
    table.sort(pending, function(left, right)
        if left.provider == right.provider then return left.exportName < right.exportName end
        return left.provider < right.provider
    end)

    while not failed and #pending > 0 and GetGameTimer() < deadline do
        local unresolved = {}
        for index = 1, #pending do
            if probeDynamicExport(pending[index]) ~= true then
                unresolved[#unresolved + 1] = pending[index]
            end
        end
        pending = unresolved
        if #pending == 0 then return true end
        lastProgressAt = GetGameTimer()
        Wait(exportReadinessPollMs)
    end
    local first = pending[1]
    return false, first and (first.provider .. ':' .. first.exportName) or resourceName
end

local function probeFrameworkReadiness(frameworkName)
    local definition = frameworkDefinitions[frameworkName]
    if not definition then return false end
    if definition.resourceStateIsReady then
        return GetResourceState(definition.provider) == 'started'
    end
    local resolvedExport = resolveDynamicExport({
        provider = definition.provider,
        exportName = definition.readinessExport,
    })
    if resolvedExport == nil then return nil end
    if not isCallableExport(resolvedExport) then return false end

    local ok, framework = pcall(resolvedExport)
    if not ok then return false end
    if definition.registrationIsReady then return true end
    if frameworkName == 'ox_lib' then return framework == true end
    if type(framework) ~= 'table' then return false end
    if frameworkName == 'esx' then
        return type(framework.PlayerData) == 'table'
            and isCallableExport(framework.GetPlayerData)
            and isCallableExport(framework.TriggerServerCallback)
    end
    if frameworkName == 'qbcore' then
        return type(framework.PlayerData) == 'table'
            and type(framework.Functions) == 'table'
            and isCallableExport(framework.Functions.GetPlayerData)
            and isCallableExport(framework.Functions.TriggerCallback)
    end
    return false
end

local function waitForFrameworks(frameworks, deadline)
    local pending = {}
    for frameworkName in pairs(frameworks) do
        if probeFrameworkReadiness(frameworkName) == false then
            pending[#pending + 1] = frameworkName
        end
    end
    if #pending == 0 then return true end
    table.sort(pending)

    while not failed and #pending > 0 and GetGameTimer() < deadline do
        local unresolved = {}
        for index = 1, #pending do
            if probeFrameworkReadiness(pending[index]) ~= true then
                unresolved[#unresolved + 1] = pending[index]
            end
        end
        pending = unresolved
        if #pending == 0 then return true end
        lastProgressAt = GetGameTimer()
        Wait(exportReadinessPollMs)
    end
    return false, pending[1] or resourceName
end

local function hashString(value)
    local hash = 5381
    for index = 1, #value do
        hash = ((hash * 33) + string.byte(value, index)) % 0xFFFFFFFF
    end
    return hash
end

local function safePath(value)
    if type(value) ~= 'string'
        or #value < 1
        or #value > 1024
        or value:find('[%z\r\n]')
        or value:sub(1, 1) == '@'
        or value:sub(1, 1) == '/'
        or value:match('^%a:[/\\]')
    then
        return false
    end
    local normalized = value:gsub('\\', '/')
    for segment in normalized:gmatch('[^/]+') do
        if segment == '..' then return false end
    end
    if normalized:lower():sub(-4) ~= '.lua' then return false end
    return normalized
end

local function payloadChunkName(value)
    local localPath = safePath(value)
    if localPath then return '@@clientloader: ' .. localPath end
    if type(value) ~= 'string' or #value < 3 or #value > 1024
        or value:find('[%z\r\n]')
    then
        return nil
    end
    local normalized = value:gsub('\\', '/')
    local provider, providerPath = normalized:match('^@([%w_.%-]+)/(.+)$')
    if not provider or #provider > 128 or provider:lower() == resourceName:lower()
        or provider:lower() == 'wails'
    then
        return nil
    end
    providerPath = safePath(providerPath)
    if not providerPath or providerPath:find('*', 1, true) then return nil end
    return '@@' .. provider .. '/' .. providerPath
end

local function reportFailure(reason, fileName)
    if failed or loaded then return end
    failed = true
    loading = false
    chunkTransfer = nil
    TriggerServerEvent(
        failureEvent,
        resourceName,
        tostring(reason or 'unknown'),
        tostring(fileName or '?')
    )
end

RegisterNetEvent(payloadEvent)
RegisterNetEvent(payloadChunkEvent)
RegisterNetEvent(transferStatusEvent)
RegisterNetEvent(bootstrapAckEvent)

AddEventHandler(transferStatusEvent, function(targetResource, deliveryToken)
    if loaded or failed or tonumber(source) ~= 65535 or GetInvokingResource() ~= nil
        or targetResource ~= resourceName
        or type(deliveryToken) ~= 'string' or #deliveryToken < 16 or #deliveryToken > 160
    then
        return
    end
    lastProgressAt = GetGameTimer()
end)

AddEventHandler(bootstrapAckEvent, function(targetResource, deliveryToken)
    if tonumber(source) ~= 65535
        or GetInvokingResource() ~= nil
        or targetResource ~= resourceName
        or type(deliveryToken) ~= 'string'
        or deliveryToken ~= expectedBootstrapToken
    then
        return
    end
    acknowledgedBootstrapToken = deliveryToken
end)

CreateThread(function()
    while not loaded and not failed do
        TriggerServerEvent(requestEvent, resourceName)
        if type(lastProgressAt) == 'number' and GetGameTimer() - lastProgressAt >= timeoutMs then
            reportFailure('initialization_timeout', resourceName)
            break
        end
        Wait(1000)
    end
end)

local function handlePayload(fileList, deliveryToken)
    if loaded or loading or failed or tonumber(source) ~= 65535 or GetInvokingResource() ~= nil then return end
    loading = true
    lastProgressAt = GetGameTimer()
    if type(deliveryToken) ~= 'string' or #deliveryToken < 16 or #deliveryToken > 160
        or type(fileList) ~= 'table' or #fileList < 1 or #fileList > maxFiles
    then
        reportFailure('invalid_payload', resourceName)
        return
    end

    local totalBytes = 0
    local providerLua = {}
    local localLua = {}
    local exportDependencies = { count = 0 }
    local frameworkRequirements = {}
    for payloadIndex = 1, #fileList do
        local data = fileList[payloadIndex]
        local chunkName = type(data) == 'table' and payloadChunkName(data.fileName) or nil
        if type(data) ~= 'table'
            or not chunkName
            or type(data.fileCode) ~= 'string'
            or type(data.checksum) ~= 'number'
        then
            reportFailure('invalid_file_entry', resourceName)
            return
        end
        totalBytes = totalBytes + #data.fileName + #data.fileCode + 64
        if totalBytes > maxPayloadBytes or hashString(data.fileCode) ~= data.checksum then
            reportFailure('integrity_failed', data.fileName)
            return
        end
        if not collectPayloadDependencies(
            data.fileCode,
            exportDependencies,
            frameworkRequirements
        ) then
            reportFailure('too_many_export_dependencies', data.fileName)
            return
        end

        local chunk, loadError = load(
            data.fileCode,
            chunkName,
            'bt'
        )
        if not chunk then
            print(('[Wails] Auto Clientloader syntax error in %s: %s'):format(
                data.fileName,
                tostring(loadError)
            ))
            reportFailure('syntax_error', data.fileName)
            return
        end
        local compiledGroup = data.fileName:sub(1, 1) == '@' and providerLua or localLua
        compiledGroup[#compiledGroup + 1] = {
            fileName = data.fileName,
            chunk = chunk,
        }
    end

    local readinessDeadline = GetGameTimer() + exportReadinessTimeoutMs
    local exportsReady, unresolvedExport = waitForDynamicExports(
        exportDependencies,
        readinessDeadline
    )
    if not exportsReady then
        reportFailure('export_readiness_timeout', unresolvedExport)
        return
    end
    local frameworksReady, unresolvedFramework = waitForFrameworks(
        frameworkRequirements,
        readinessDeadline
    )
    if not frameworksReady then
        reportFailure('framework_readiness_timeout', unresolvedFramework)
        return
    end

    expectedBootstrapToken = deliveryToken
    acknowledgedBootstrapToken = nil
    local bootstrapDeadline = GetGameTimer() + 5000
    while not failed and acknowledgedBootstrapToken ~= deliveryToken
        and GetGameTimer() < bootstrapDeadline
    do
        TriggerServerEvent(bootstrapEvent, resourceName, deliveryToken)
        Wait(100)
    end
    expectedBootstrapToken = nil
    if acknowledgedBootstrapToken ~= deliveryToken then
        reportFailure('bootstrap_timeout', resourceName)
        return
    end
    acknowledgedBootstrapToken = nil

    -- External manifest libraries are providers. Finish them first, preserving their declaration
    -- order, so local consumers never observe half-built globals such as PolyZone's BoxZone.
    for luaIndex = 1, #providerLua do
        local entry = providerLua[luaIndex]
        local ok, runtimeError = pcall(entry.chunk)
        if not ok then
            print(('[Wails] Auto Clientloader runtime error in %s: %s'):format(
                entry.fileName,
                tostring(runtimeError)
            ))
            reportFailure('runtime_error', entry.fileName)
            return
        end
    end

    -- Native Cfx starts each local manifest chunk in its own initialization routine. A local file
    -- may yield forever at top level while later files still initialize; running them serially in
    -- this loader instead caused legitimate Wait-based resources to deadlock. Queue them in their
    -- original local order and isolate their runtime failures just like native resource startup.
    loaded = true
    loading = false
    for luaIndex = 1, #localLua do
        local entry = localLua[luaIndex]
        CreateThread(function()
            local ok, runtimeError = pcall(entry.chunk)
            if not ok then
                print(('[Wails] Auto Clientloader runtime error in %s: %s'):format(
                    entry.fileName,
                    tostring(runtimeError)
                ))
            end
        end)
    end
    TriggerServerEvent(successEvent, resourceName, deliveryToken)
end

AddEventHandler(payloadEvent, handlePayload)

AddEventHandler(payloadChunkEvent, function(
    deliveryToken,
    fileCount,
    fileIndex,
    fileName,
    fileChecksum,
    chunkIndex,
    chunkCount,
    chunkData,
    chunkChecksum
)
    if loaded or loading or failed or tonumber(source) ~= 65535 or GetInvokingResource() ~= nil then return end
    if type(deliveryToken) ~= 'string' or #deliveryToken < 16 or #deliveryToken > 160
        or type(fileCount) ~= 'number' or fileCount ~= math.floor(fileCount)
        or fileCount < 1 or fileCount > maxFiles
        or type(fileIndex) ~= 'number' or fileIndex ~= math.floor(fileIndex)
        or fileIndex < 1 or fileIndex > fileCount
        or not payloadChunkName(fileName)
        or type(fileChecksum) ~= 'number'
        or type(chunkIndex) ~= 'number' or chunkIndex ~= math.floor(chunkIndex)
        or type(chunkCount) ~= 'number' or chunkCount ~= math.floor(chunkCount)
        or chunkIndex < 1 or chunkCount < 1 or chunkIndex > chunkCount
        or chunkCount > maxChunksPerFile
        or type(chunkData) ~= 'string' or #chunkData > chunkBytes
        or (chunkIndex < chunkCount and #chunkData ~= chunkBytes)
        or type(chunkChecksum) ~= 'number' or hashString(chunkData) ~= chunkChecksum
    then
        reportFailure('invalid_chunk', tostring(fileName or resourceName))
        return
    end

    if chunkTransfer == nil then
        chunkTransfer = {
            token = deliveryToken,
            fileCount = fileCount,
            files = {},
            completedFiles = 0,
            totalBytes = 0,
        }
    elseif chunkTransfer.token ~= deliveryToken or chunkTransfer.fileCount ~= fileCount then
        reportFailure('chunk_conflict', fileName)
        return
    end

    local file = chunkTransfer.files[fileIndex]
    if file == nil then
        file = {
            fileName = fileName,
            checksum = fileChecksum,
            chunkCount = chunkCount,
            chunks = {},
            received = 0,
        }
        chunkTransfer.files[fileIndex] = file
        chunkTransfer.totalBytes = chunkTransfer.totalBytes + #fileName + 64
    elseif file.fileName ~= fileName or file.checksum ~= fileChecksum
        or file.chunkCount ~= chunkCount
    then
        reportFailure('chunk_conflict', fileName)
        return
    end

    if file.fileCode ~= nil then
        lastProgressAt = GetGameTimer()
        TriggerServerEvent(chunkAckEvent, resourceName, deliveryToken, fileIndex, chunkIndex)
        return
    end

    local previousChunk = file.chunks[chunkIndex]
    if previousChunk ~= nil then
        if previousChunk ~= chunkData then
            reportFailure('chunk_conflict', fileName)
            return
        end
        lastProgressAt = GetGameTimer()
        TriggerServerEvent(chunkAckEvent, resourceName, deliveryToken, fileIndex, chunkIndex)
        return
    end

    chunkTransfer.totalBytes = chunkTransfer.totalBytes + #chunkData
    if chunkTransfer.totalBytes > maxPayloadBytes then
        reportFailure('payload_too_large', fileName)
        return
    end
    file.chunks[chunkIndex] = chunkData
    file.received = file.received + 1
    lastProgressAt = GetGameTimer()
    TriggerServerEvent(chunkAckEvent, resourceName, deliveryToken, fileIndex, chunkIndex)

    if file.received == file.chunkCount then
        local fileCode = table.concat(file.chunks)
        if hashString(fileCode) ~= file.checksum then
            reportFailure('integrity_failed', fileName)
            return
        end
        file.fileCode = fileCode
        file.chunks = nil
        chunkTransfer.completedFiles = chunkTransfer.completedFiles + 1
    end

    if chunkTransfer.completedFiles ~= chunkTransfer.fileCount then return end
    local fileList = {}
    for completedIndex = 1, chunkTransfer.fileCount do
        local completedFile = chunkTransfer.files[completedIndex]
        if completedFile == nil or type(completedFile.fileCode) ~= 'string' then
            reportFailure('missing_chunk', resourceName)
            return
        end
        fileList[completedIndex] = {
            fileName = completedFile.fileName,
            fileCode = completedFile.fileCode,
            checksum = completedFile.checksum,
        }
    end
    chunkTransfer = nil
    handlePayload(fileList, deliveryToken)
end)
