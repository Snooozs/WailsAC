-- Wails Auto Clientloader (Beta)
--
-- This client-only bootstrap executes inside each managed target resource, asks Wails for that
-- resource's Lua payload, validates every byte and runs the chunks in their declared order.
--
-- Luraph compatibility is intentionally part of the runtime contract. FiveM's Wait is a coroutine
-- yield, while a virtualized callback adds another VM boundary around that coroutine. The old
-- loader kept one such virtualized Wait loop alive per managed resource and also yielded from the
-- payload event itself; production clients could consequently remain in "Awaiting scripts".
-- Every scheduler callback below is explicitly devirtualized and uses short SetTimeout turns
-- instead. The file can therefore remain Luraph-obfuscated without a blocking/yielding Luraph VM.

if not LPH_OBFUSCATED then
    LPH_NO_VIRTUALIZE = function(...) return ... end
end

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
local timeoutMs = 60000
local maxFiles = 1024
local maxPayloadBytes = 32 * 1024 * 1024

local loaded = false
local loading = false
local failed = false
local expectedBootstrapToken = nil
local acknowledgedBootstrapToken = nil
local pendingDeliveryToken = nil
local pendingCompiledLua = nil
local bootstrapStartedAt = nil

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
    expectedBootstrapToken = nil
    acknowledgedBootstrapToken = nil
    pendingDeliveryToken = nil
    pendingCompiledLua = nil
    bootstrapStartedAt = nil
    TriggerServerEvent(
        failureEvent,
        resourceName,
        tostring(reason or 'unknown'),
        tostring(fileName or '?')
    )
end

RegisterNetEvent(payloadEvent)
RegisterNetEvent(bootstrapAckEvent)

local finalizeDelivery

AddEventHandler(bootstrapAckEvent, LPH_NO_VIRTUALIZE(function(targetResource, deliveryToken)
    if tonumber(source) ~= 65535
        or GetInvokingResource() ~= nil
        or targetResource ~= resourceName
        or type(deliveryToken) ~= 'string'
        or deliveryToken ~= expectedBootstrapToken
    then
        return
    end
    acknowledgedBootstrapToken = deliveryToken
    finalizeDelivery(deliveryToken)
end))

finalizeDelivery = LPH_NO_VIRTUALIZE(function(deliveryToken)
    if loaded or failed or not loading
        or deliveryToken ~= pendingDeliveryToken
        or deliveryToken ~= expectedBootstrapToken
        or deliveryToken ~= acknowledgedBootstrapToken
        or type(pendingCompiledLua) ~= 'table'
    then
        return
    end

    local compiledLua = pendingCompiledLua
    pendingCompiledLua = nil
    pendingDeliveryToken = nil
    expectedBootstrapToken = nil
    acknowledgedBootstrapToken = nil
    bootstrapStartedAt = nil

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

    loaded = true
    loading = false
    TriggerServerEvent(successEvent, resourceName, deliveryToken)
end)

local bootstrapAttempt
bootstrapAttempt = LPH_NO_VIRTUALIZE(function()
    if loaded or failed or not loading then return end
    local deliveryToken = pendingDeliveryToken
    if type(deliveryToken) ~= 'string' or deliveryToken ~= expectedBootstrapToken then
        reportFailure('bootstrap_state_invalid', resourceName)
        return
    end
    if acknowledgedBootstrapToken == deliveryToken then
        finalizeDelivery(deliveryToken)
        return
    end
    if type(bootstrapStartedAt) ~= 'number'
        or GetGameTimer() - bootstrapStartedAt >= 5000
    then
        reportFailure('bootstrap_timeout', resourceName)
        return
    end
    TriggerServerEvent(bootstrapEvent, resourceName, deliveryToken)
    if loaded or failed or not loading then return end
    SetTimeout(100, bootstrapAttempt)
end)

AddEventHandler(payloadEvent, LPH_NO_VIRTUALIZE(function(fileList, deliveryToken)
    if loaded or loading or failed or tonumber(source) ~= 65535 or GetInvokingResource() ~= nil then return end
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

    pendingCompiledLua = compiledLua
    pendingDeliveryToken = deliveryToken
    expectedBootstrapToken = deliveryToken
    acknowledgedBootstrapToken = nil
    bootstrapStartedAt = GetGameTimer()
    bootstrapAttempt()
end))

local requestStartedAt = GetGameTimer()
local requestPayload
requestPayload = LPH_NO_VIRTUALIZE(function()
    if loaded or loading or failed then return end
    TriggerServerEvent(requestEvent, resourceName)
    if loaded or loading or failed then return end
    if GetGameTimer() - requestStartedAt >= timeoutMs then
        reportFailure('initialization_timeout', resourceName)
        return
    end
    SetTimeout(1000, requestPayload)
end)

-- Returning from the top-level chunk before the first request is important: FiveM is still inside
-- its join-critical script bootstrap here. Even an unusually expensive Luraph preset therefore
-- cannot keep this chunk itself open while waiting for Wails or the network.
SetTimeout(0, requestPayload)
