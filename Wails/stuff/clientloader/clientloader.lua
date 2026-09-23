-- Wails Auto Clientloader (Beta)

if IsDuplicityVersion() then return end

local resourceName = GetCurrentResourceName()
local wailsReady = false

AddEventHandler('__cfx_internal:wails:installed-runtime-ready', function()
    if GetInvokingResource() == 'Wails' then wailsReady = true end
end)

local function poll()
    local ok, result = pcall(function() return exports.Wails:ClientLoaderPoll() end)
    if ok then return result end
end

CreateThread(function()
    TriggerEvent('__cfx_internal:wails:installed-runtime-probe')
    local files
    while type(files) ~= 'table' do
        Wait(wailsReady and 100 or 250)
        if not wailsReady then
            TriggerEvent('__cfx_internal:wails:installed-runtime-probe')
        else
            files = poll()
            if files == 'failed' then return end
        end
    end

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

    -- The resource started long before its scripts arrived, so the payload's own start handlers
    -- missed the real events. Re-emit both names for the common onResourceStart init pattern.
    for _, startEvent in ipairs({ 'onClientResourceStart', 'onResourceStart' }) do
        local emitted, emitError = pcall(TriggerEvent, startEvent, resourceName)
        if not emitted then
            print(('[Wails] Auto Clientloader could not re-emit %s: %s'):format(startEvent, tostring(emitError)))
        end
    end
    pcall(function() exports.Wails:ClientLoaderDone() end)
end)
