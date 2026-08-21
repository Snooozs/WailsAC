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

local requestEvent = '__wails_clientloader:request'
local payloadEvent = '__wails_clientloader:payload:' .. resourceName
local payloadChunkEvent = '__wails_clientloader:payload-chunk:' .. resourceName
local bootstrapEvent = '__wails_clientloader:bootstrap'
local bootstrapAckEvent = '__wails_clientloader:bootstrap-ack'
local failureEvent = '__wails_clientloader:failure'
local successEvent = '__wails_clientloader:success'
-- The server runs one normal 60-second pass and then one targeted 90-second retry pass for only
-- the resources which are still missing. Keep a small client-side buffer beyond both phases so
-- this bootstrap never reports its own timeout while the authorized server retry is still active.
local timeoutMs = 155000
local maxFiles = 1024
local maxPayloadBytes = 32 * 1024 * 1024
local retryChunkBytes = 64 * 1024
local maxRetryChunksPerFile = 1024

local loaded = false
local loading = false
local failed = false
local expectedBootstrapToken = nil
local acknowledgedBootstrapToken = nil
local completedDeliveryToken = nil
local activeDeliveryToken = nil
local nextLuaIndex = 1
local retryTransfer = nil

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
    return normalized:lower():sub(-4) == '.lua'
end

local function reportFailure(reason, fileName)
    if failed or loaded then return end
    failed = true
    TriggerServerEvent(
        failureEvent,
        resourceName,
        tostring(reason or 'unknown'),
        tostring(fileName or '?')
    )
end

local function reportRuntimeFailure(fileName)
    if failed or loaded then return end
    loading = false
    retryTransfer = nil
    TriggerServerEvent(failureEvent, resourceName, 'runtime_error', tostring(fileName or '?'))
end

RegisterNetEvent(payloadEvent)
RegisterNetEvent(payloadChunkEvent)
RegisterNetEvent(bootstrapAckEvent)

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
    local startedAt = GetGameTimer()
    while not loaded and not failed do
        TriggerServerEvent(requestEvent, resourceName)
        if GetGameTimer() - startedAt >= timeoutMs then
            reportFailure('initialization_timeout', resourceName)
            break
        end
        Wait(1000)
    end
end)

local function handlePayload(fileList, deliveryToken)
    if loading or failed or tonumber(source) ~= 65535 or GetInvokingResource() ~= nil then return end
    if loaded then
        -- A resource can finish locally while only its one-shot success packet is lost. The
        -- server's targeted second pass reuses the exact delivery token; acknowledge that token
        -- again without compiling or executing the target scripts a second time.
        if type(deliveryToken) == 'string' and deliveryToken == completedDeliveryToken then
            TriggerServerEvent(successEvent, resourceName, deliveryToken)
        end
        return
    end
    loading = true
    if type(deliveryToken) ~= 'string' or #deliveryToken < 16 or #deliveryToken > 160
        or type(fileList) ~= 'table' or #fileList < 1 or #fileList > maxFiles
    then
        reportFailure('invalid_payload', resourceName)
        return
    end
    if activeDeliveryToken ~= nil and activeDeliveryToken ~= deliveryToken then
        nextLuaIndex = 1
    end
    activeDeliveryToken = deliveryToken

    local totalBytes = 0
    local compiledLua = {}
    for payloadIndex = 1, #fileList do
        local data = fileList[payloadIndex]
        if type(data) ~= 'table'
            or not safePath(data.fileName)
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

        local chunk, loadError = load(
            data.fileCode,
            '@@clientloader: ' .. data.fileName,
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
        compiledLua[#compiledLua + 1] = {
            fileName = data.fileName,
            chunk = chunk,
        }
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

    for luaIndex = nextLuaIndex, #compiledLua do
        local entry = compiledLua[luaIndex]
        local ok = pcall(entry.chunk)
        if not ok then
            nextLuaIndex = luaIndex
            reportRuntimeFailure(entry.fileName)
            return
        end
        nextLuaIndex = luaIndex + 1
    end

    completedDeliveryToken = deliveryToken
    loaded = true
    loading = false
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
    if loading or failed or tonumber(source) ~= 65535 or GetInvokingResource() ~= nil then return end
    if loaded then
        if type(deliveryToken) == 'string' and deliveryToken == completedDeliveryToken then
            TriggerServerEvent(successEvent, resourceName, deliveryToken)
        end
        return
    end
    if type(deliveryToken) ~= 'string' or #deliveryToken < 16 or #deliveryToken > 160
        or type(fileCount) ~= 'number' or fileCount ~= math.floor(fileCount)
        or fileCount < 1 or fileCount > maxFiles
        or type(fileIndex) ~= 'number' or fileIndex ~= math.floor(fileIndex)
        or fileIndex < 1 or fileIndex > fileCount
        or not safePath(fileName)
        or type(fileChecksum) ~= 'number'
        or type(chunkIndex) ~= 'number' or chunkIndex ~= math.floor(chunkIndex)
        or type(chunkCount) ~= 'number' or chunkCount ~= math.floor(chunkCount)
        or chunkIndex < 1 or chunkCount < 1 or chunkIndex > chunkCount
        or chunkCount > maxRetryChunksPerFile
        or type(chunkData) ~= 'string' or #chunkData > retryChunkBytes
        or chunkIndex < chunkCount and #chunkData ~= retryChunkBytes
        or type(chunkChecksum) ~= 'number' or hashString(chunkData) ~= chunkChecksum
    then
        reportFailure('invalid_chunk', tostring(fileName or resourceName))
        return
    end

    if not retryTransfer or retryTransfer.token ~= deliveryToken then
        retryTransfer = {
            token = deliveryToken,
            fileCount = fileCount,
            files = {},
            completedFiles = 0,
            totalBytes = 0,
        }
    elseif retryTransfer.fileCount ~= fileCount then
        reportFailure('chunk_conflict', fileName)
        return
    end

    local file = retryTransfer.files[fileIndex]
    if not file then
        file = {
            fileName = fileName,
            checksum = fileChecksum,
            chunkCount = chunkCount,
            chunks = {},
            received = 0,
        }
        retryTransfer.files[fileIndex] = file
    elseif file.fileName ~= fileName or file.checksum ~= fileChecksum
        or file.chunkCount ~= chunkCount
    then
        reportFailure('chunk_conflict', fileName)
        return
    end
    if file.fileCode ~= nil then return end

    local previousChunk = file.chunks[chunkIndex]
    if previousChunk ~= nil then
        if previousChunk ~= chunkData then reportFailure('chunk_conflict', fileName) end
        return
    end
    retryTransfer.totalBytes = retryTransfer.totalBytes + #fileName + #chunkData + 64
    if retryTransfer.totalBytes > maxPayloadBytes then
        reportFailure('payload_too_large', fileName)
        return
    end
    file.chunks[chunkIndex] = chunkData
    file.received = file.received + 1
    if file.received == file.chunkCount and file.fileCode == nil then
        local fileCode = table.concat(file.chunks)
        if hashString(fileCode) ~= file.checksum then
            reportFailure('integrity_failed', fileName)
            return
        end
        file.fileCode = fileCode
        file.chunks = nil
        retryTransfer.completedFiles = retryTransfer.completedFiles + 1
    end

    if retryTransfer.completedFiles ~= retryTransfer.fileCount then return end
    local fileList = {}
    for completedIndex = 1, retryTransfer.fileCount do
        local completedFile = retryTransfer.files[completedIndex]
        if not completedFile or type(completedFile.fileCode) ~= 'string' then
            reportFailure('missing_chunk', resourceName)
            return
        end
        fileList[completedIndex] = {
            fileName = completedFile.fileName,
            fileCode = completedFile.fileCode,
            checksum = completedFile.checksum,
        }
    end
    retryTransfer = nil
    handlePayload(fileList, deliveryToken)
end)
