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

local loaded = false
local loading = false
local failed = false
local expectedBootstrapToken = nil
local acknowledgedBootstrapToken = nil
local lastProgressAt = nil
local chunkTransfer = nil
local acknowledgedRequest = false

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
    acknowledgedRequest = true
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
    -- The deadline starts at the first request, not at the first server answer. The broker stays
    -- silent while the Wails session is not ready yet (server.lua's requestEvent handler returns
    -- before sending a status, and only arms its own discovery deadline afterwards), so leaving
    -- lastProgressAt unset until a reply arrives meant a session that never became ready produced
    -- an endless one-per-second request loop, no timeout, and target scripts that never ran.
    lastProgressAt = GetGameTimer()
    while not loaded and not failed do
        TriggerServerEvent(requestEvent, resourceName)
        if type(lastProgressAt) == 'number' and GetGameTimer() - lastProgressAt >= timeoutMs then
            reportFailure('initialization_timeout', resourceName)
            break
        end
        -- Poll once a second only until the broker confirms it knows about this resource. After
        -- that the request is just a safety net against a lost status event, and repeating it every
        -- second per managed resource is what would flood the server on a large base: a few hundred
        -- converted resources each waiting their turn in the delivery queue add up quickly.
        Wait(acknowledgedRequest and 15000 or 1000)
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
        -- FiveM's own loader logs a script that fails to compile and keeps loading the rest of the
        -- resource. Matching that keeps one broken file from turning into a server-wide join
        -- failure; the integrity check above still aborts, because a checksum mismatch is a
        -- transport problem rather than a defect in the resource.
        if not chunk then
            print(('[Wails] Auto Clientloader syntax error in %s: %s'):format(
                data.fileName,
                tostring(loadError)
            ))
        else
            compiledLua[#compiledLua + 1] = {
                fileName = data.fileName,
                chunk = chunk,
            }
        end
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

    for luaIndex = 1, #compiledLua do
        local entry = compiledLua[luaIndex]
        local ok, runtimeError = pcall(entry.chunk)
        if not ok then
            print(('[Wails] Auto Clientloader runtime error in %s: %s'):format(
                entry.fileName,
                tostring(runtimeError)
            ))
        end
    end

    loaded = true
    loading = false
    -- The resource itself started long before its scripts arrived, so its own start events have
    -- already fired and any handler the payload just registered would never see them. Re-emitting
    -- them locally is what keeps the widespread
    -- AddEventHandler('onResourceStart', function(name) if name == GetCurrentResourceName() ...
    -- initialisation pattern working; both names are emitted because resources use either.
    for _, startEvent in ipairs({ 'onClientResourceStart', 'onResourceStart' }) do
        local emitted, emitError = pcall(TriggerEvent, startEvent, resourceName)
        if not emitted then
            print(('[Wails] Auto Clientloader could not re-emit %s: %s'):format(
                startEvent,
                tostring(emitError)
            ))
        end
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
        or not safePath(fileName)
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
