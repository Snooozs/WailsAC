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
local bootstrapEvent = '__wails_clientloader:bootstrap'
local bootstrapAckEvent = '__wails_clientloader:bootstrap-ack'
local failureEvent = '__wails_clientloader:failure'
local successEvent = '__wails_clientloader:success'
-- The server runs one normal 60-second pass and then one targeted 60-second retry pass for only
-- the resources which are still missing. Keep a small client-side buffer beyond both phases so
-- this bootstrap never reports its own timeout while the authorized server retry is still active.
local timeoutMs = 125000
local maxFiles = 1024
local maxPayloadBytes = 32 * 1024 * 1024

local loaded = false
local loading = false
local failed = false
local expectedBootstrapToken = nil
local acknowledgedBootstrapToken = nil
local completedDeliveryToken = nil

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

RegisterNetEvent(payloadEvent)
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

AddEventHandler(payloadEvent, function(fileList, deliveryToken)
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

    for luaIndex = 1, #compiledLua do
        local entry = compiledLua[luaIndex]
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

    completedDeliveryToken = deliveryToken
    loaded = true
    loading = false
    TriggerServerEvent(successEvent, resourceName, deliveryToken)
end)
