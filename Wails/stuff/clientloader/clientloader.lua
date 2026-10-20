-- stub only, no logic in here. it all lives in client.lua and server.lua
if IsDuplicityVersion() then return end

local resourceName = GetCurrentResourceName()
local wailsReady = false
local started = false
local PROBE_DEADLINE_MS = 300000
local probeStartedAt = GetGameTimer()

AddEventHandler('__cfx_internal:wails:installed-runtime-ready', function()
    if GetInvokingResource() == 'Wails' then wailsReady = true end
end)

local function run(files)
    for index = 1, #files do
        local file = files[index]
        local chunk, loadError = load(file.code, '@@clientloader: ' .. file.name, 'bt')
        if not chunk then
            print(('[Wails] Auto Clientloader syntax error in %s: %s'):format(file.name, tostring(loadError)))
        else
            local ran, runtimeError = pcall(chunk)
            if not ran then
                print(('[Wails] Auto Clientloader runtime error in %s: %s'):format(file.name, tostring(runtimeError)))
            end
        end
    end

    for _, startEvent in ipairs({ 'onClientResourceStart', 'onResourceStart' }) do
        local emitted, emitError = pcall(TriggerEvent, startEvent, resourceName)
        if not emitted then
            print(('[Wails] Auto Clientloader could not re-emit %s: %s'):format(startEvent, tostring(emitError)))
        end
    end
    pcall(function() exports.Wails:ClientLoaderDone() end)
end

local function tryLoad()
    if started then return end
    local ok, files = pcall(function() return exports.Wails:ClientLoaderPoll() end)
    if not ok then return end
    if files == 'failed' then
        started = true
    elseif type(files) == 'table' then
        started = true
        run(files)
    end
end

AddEventHandler('__cfx_internal:wails:clientloader-ready', function(target)
    if GetInvokingResource() == 'Wails' and target == resourceName then CreateThread(tryLoad) end
end)

CreateThread(function()
    TriggerEvent('__cfx_internal:wails:installed-runtime-probe')
    local deadlineHit = false
    while not started do
        if not wailsReady and GetGameTimer() - probeStartedAt > PROBE_DEADLINE_MS then
            deadlineHit = true
            break
        end
        Wait(wailsReady and 1000 or 250)
        if not wailsReady then
            TriggerEvent('__cfx_internal:wails:installed-runtime-probe')
        else
            tryLoad()
        end
    end
    if deadlineHit then
        while true do Wait(60000) end
    end
end)
