-- Wails Auto Clientloader (Beta)
--
-- This shared bootstrap executes inside each managed target resource. The server half reads the
-- target resource's `clientloader` metadata and files; the client half requests them until Wails
-- confirms that the player's protected session is ready, validates the complete payload, and only
-- then executes the Lua chunks in their declared order and original resource environment.

local resourceName = GetCurrentResourceName()
local metadataKey = 'clientloader'
local metadataCount = GetNumResourceMetadata(resourceName, metadataKey)

if metadataCount <= 0 then return end

local requestEvent = '__wails_clientloader:request:' .. resourceName
local payloadEvent = '__wails_clientloader:payload:' .. resourceName
local failureEvent = '__wails_clientloader:failure:' .. resourceName
local successEvent = '__wails_clientloader:success:' .. resourceName
local timeoutMs = 60000
local latentBps = GetConvarInt('wails_clientloader_bps', 250000)
local latentThreshold = GetConvarInt('wails_clientloader_threshold', 131072)
local maxFiles = 1024
local maxPayloadBytes = 32 * 1024 * 1024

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
    return true
end

RegisterNetEvent(requestEvent)
RegisterNetEvent(payloadEvent)
RegisterNetEvent(failureEvent)
RegisterNetEvent(successEvent)

if IsDuplicityVersion() then
    local prepared = false
    local payload = {}
    local payloadBytes = 0
    local preparationFailed = nil
    local delivered = {}
    local completed = {}
    local deadlineGeneration = {}

    local function trackPlayer(playerValue)
        local player = tonumber(playerValue)
        if not player or player <= 0 or GetPlayerName(player) == nil
            or completed[player] or deadlineGeneration[player]
        then
            return
        end
        deadlineGeneration[player] = 1
        local generation = 1
        CreateThread(function()
            Wait(timeoutMs)
            if deadlineGeneration[player] ~= generation
                or completed[player]
                or GetPlayerName(player) == nil
            then
                return
            end
            print(('[Wails] Auto Clientloader timed out for player %d in %s.'):format(player, resourceName))
            DropPlayer(player, '[WailsAC]\nAuto Clientloader could not initialize this server.\nPlease reconnect.')
        end)
    end

    CreateThread(function()
        if metadataCount > maxFiles then
            preparationFailed = 'too_many_files'
            prepared = true
            return
        end

        for metadataIndex = 0, metadataCount - 1 do
            if metadataIndex > 0 and metadataIndex % 8 == 0 then Wait(0) end
            local fileName = GetResourceMetadata(resourceName, metadataKey, metadataIndex)
            if not safePath(fileName) then
                preparationFailed = 'invalid_path'
                break
            end

            local extension = fileName:lower():match('(%.[^./\\]+)$')
            local fileType = extension == '.lua' and 'lua'
                or (extension == '.html' or extension == '.css' or extension == '.js') and 'nui'
                or nil
            if not fileType then
                preparationFailed = 'unsupported_file_type'
                break
            end

            local fileCode = LoadResourceFile(resourceName, fileName)
            if type(fileCode) ~= 'string' then
                preparationFailed = 'file_unavailable'
                break
            end
            payloadBytes = payloadBytes + #fileName + #fileCode + 64
            if payloadBytes > maxPayloadBytes then
                preparationFailed = 'payload_too_large'
                break
            end
            payload[#payload + 1] = {
                fileName = fileName,
                fileType = fileType,
                fileCode = fileCode,
                checksum = hashString(fileCode),
            }
        end
        prepared = true
    end)

    AddEventHandler(requestEvent, function()
        local player = tonumber(source)
        if not player or player <= 0 or GetPlayerName(player) == nil or completed[player] then return end
        trackPlayer(player)
        if not prepared then return end
        if preparationFailed then
            print(('[Wails] Auto Clientloader could not prepare %s: %s'):format(
                resourceName,
                preparationFailed
            ))
            DropPlayer(player, '[WailsAC]\nAuto Clientloader could not prepare a Lua resource.\nPlease contact the server owner.')
            return
        end

        local ready = false
        pcall(function()
            ready = exports.Wails:IsAutoClientLoaderReady(player) == true
        end)
        if not ready then return end
        if delivered[player] then return end

        local delivery = {
            token = ('%d:%d:%u'):format(
                player,
                GetGameTimer(),
                hashString(resourceName .. ':' .. tostring(player) .. ':' .. tostring(GetGameTimer()))
            ),
        }
        delivered[player] = delivery
        if payloadBytes >= latentThreshold then
            TriggerLatentClientEvent(payloadEvent, player, latentBps, payload, delivery.token)
        else
            TriggerClientEvent(payloadEvent, player, payload, delivery.token)
        end
    end)

    AddEventHandler(successEvent, function(deliveryToken)
        local player = tonumber(source)
        local delivery = player and delivered[player] or nil
        if not delivery or type(deliveryToken) ~= 'string' or deliveryToken ~= delivery.token then return end
        completed[player] = true
        deadlineGeneration[player] = (deadlineGeneration[player] or 0) + 1
    end)

    AddEventHandler(failureEvent, function(reason, fileName)
        local player = tonumber(source)
        if not player or player <= 0 or GetPlayerName(player) == nil then return end
        local safeReason = type(reason) == 'string' and reason:sub(1, 64) or 'invalid_failure'
        local safeFile = type(fileName) == 'string' and fileName:sub(1, 160) or '?'
        print(('[Wails] Auto Clientloader failed for %s while loading %s: %s'):format(
            resourceName,
            safeFile,
            safeReason
        ))
        DropPlayer(player, '[WailsAC]\nAuto Clientloader could not initialize this server.\nPlease reconnect.')
    end)

    AddEventHandler('playerDropped', function()
        local player = tonumber(source)
        if not player then return end
        delivered[player] = nil
        completed[player] = nil
        deadlineGeneration[player] = nil
    end)

    AddEventHandler('playerJoining', function()
        trackPlayer(source)
    end)

    CreateThread(function()
        Wait(0)
        for _, player in ipairs(GetPlayers()) do trackPlayer(player) end
    end)
else
    local loaded = false
    local failed = false
    local nuiReady = false
    local nuiLoaded = false
    local pendingNuiFiles = nil

    local function reportFailure(reason, fileName)
        if failed or loaded then return end
        failed = true
        TriggerServerEvent(failureEvent, tostring(reason or 'unknown'), tostring(fileName or '?'))
    end

    local function flushNuiFiles()
        if not nuiReady or not pendingNuiFiles then return end
        SendNUIMessage({
            action = '__clientloader_load_nui',
            files = pendingNuiFiles,
        })
    end

    RegisterNUICallback('__clientloader_ready', function(_, callback)
        nuiReady = true
        flushNuiFiles()
        callback('ok')
    end)

    RegisterNUICallback('__clientloader_loaded', function(_, callback)
        nuiLoaded = true
        callback('ok')
    end)

    CreateThread(function()
        local startedAt = GetGameTimer()
        while not loaded and not failed do
            TriggerServerEvent(requestEvent)
            if GetGameTimer() - startedAt >= timeoutMs then
                reportFailure('initialization_timeout', resourceName)
                break
            end
            Wait(2000)
        end
    end)

    AddEventHandler(payloadEvent, function(fileList, deliveryToken)
        if loaded or failed or tonumber(source) ~= 65535 or GetInvokingResource() ~= nil then return end
        if type(deliveryToken) ~= 'string' or #deliveryToken < 1 or #deliveryToken > 160
            or type(fileList) ~= 'table' or #fileList < 1 or #fileList > maxFiles
        then
            reportFailure('invalid_payload', resourceName)
            return
        end

        local totalBytes = 0
        local compiledLua = {}
        local nuiFiles = {}
        for payloadIndex = 1, #fileList do
            local data = fileList[payloadIndex]
            if type(data) ~= 'table'
                or not safePath(data.fileName)
                or (data.fileType ~= 'lua' and data.fileType ~= 'nui')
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

            if data.fileType == 'lua' then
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
            else
                nuiFiles[#nuiFiles + 1] = {
                    fileName = data.fileName,
                    fileCode = data.fileCode,
                }
            end
        end

        if #nuiFiles > 0 then
            pendingNuiFiles = nuiFiles
            nuiLoaded = false
            flushNuiFiles()
            local nuiDeadline = GetGameTimer() + 15000
            while not nuiLoaded and not failed and GetGameTimer() < nuiDeadline do Wait(10) end
            pendingNuiFiles = nil
            if not nuiLoaded then
                reportFailure('nui_timeout', resourceName)
                return
            end
        end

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
        TriggerServerEvent(successEvent, deliveryToken)
    end)
end
