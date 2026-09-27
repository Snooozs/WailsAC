-- Wails Auto Clientloader (Beta)

if IsDuplicityVersion() then return end

local resourceName = GetCurrentResourceName()
local wailsReady = false
local started = false
-- Resource interlock (AGENTS.md "Datei-Verriegelung"): this stub is installed only into a
-- resource that already depends on Wails, so Wails is guaranteed to start first - a real boot
-- never needs anywhere close to this long. A manifest edited to strip that dependency is exactly
-- the tamper case this bounds: if Wails never answers within it, stop probing for good instead of
-- retrying forever. GetGameTimer() is per client session (resets at reconnect), so a plain
-- subtraction is fine at this five-minute horizon - it only wraps after ~24.8 days.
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

    -- The resource started long before its scripts arrived, so the payload's own start handlers
    -- missed the real events. Re-emit both names for the common onResourceStart init pattern.
    for _, startEvent in ipairs({ 'onClientResourceStart', 'onResourceStart' }) do
        local emitted, emitError = pcall(TriggerEvent, startEvent, resourceName)
        if not emitted then
            print(('[Wails] Auto Clientloader could not re-emit %s: %s'):format(startEvent, tostring(emitError)))
        end
    end
    pcall(function() exports.Wails:ClientLoaderDone() end)
end

-- The export hands the files out exactly once, so a wake and a fallback poll cannot both run them.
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
        -- Never reached ClientLoaderPoll, so nothing here can run the real payload anyway - idle
        -- instead of retrying forever.
        while true do Wait(60000) end
    end
end)
