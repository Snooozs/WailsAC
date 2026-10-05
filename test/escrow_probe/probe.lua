-- Escrow this file. It runs on both sides (shared_script); output goes to the F8 console
-- (client) and the server console (server). Re-run any time with the `escrowprobe` command.
local SIDE = IsDuplicityVersion() and 'server' or 'client'
local RESOURCE = GetCurrentResourceName()
local getinfo = debug.getinfo

local function text(value)
    if value == nil then return 'nil' end
    return tostring(value)
end

local function emit(label, body)
    print(('[escrow-probe:%s] %s | %s'):format(SIDE, label, body))
end

local function describe(info)
    if not info then return 'no frame' end
    return ('source=%q short_src=%q what=%s currentline=%s linedefined=%s lastlinedefined=%s name=%s'):format(
        text(info.source), text(info.short_src), text(info.what), text(info.currentline),
        text(info.linedefined), text(info.lastlinedefined), text(info.name))
end

local function levels(label)
    for level = 1, 8 do
        local info = getinfo(level, 'Slnu')
        if not info then break end
        emit(label .. ' L' .. level, describe(info))
    end
end

local function hexHead(value, count)
    if type(value) ~= 'string' then return 'n/a' end
    local out = {}
    for index = 1, math.min(#value, count) do
        out[#out + 1] = ('%02x'):format(value:byte(index))
    end
    return table.concat(out, ' ')
end

local function topLevelFunction()
    levels('function called from main chunk')
    emit('function object (level-free)', describe(getinfo(topLevelFunction, 'Slnu')))
end

local function runAll(trigger)
    emit('start', 'trigger=' .. trigger .. ' resource=' .. RESOURCE)

    emit('main chunk / current frame', describe(getinfo(1, 'Slnu')))
    levels('current stack')
    topLevelFunction()

    local ok, err = pcall(function() error('boom') end)
    emit('error position', text(err))
    emit('traceback', (debug.traceback('probe', 1):gsub('\n', ' / ')))

    -- Control: a chunk Lua loads itself keeps its own name, so the debug library itself works.
    local controlOk, control = pcall(function()
        return load('return debug.getinfo(1, "S").source', '=control-chunk')()
    end)
    emit('control load() chunk', ('ok=%s source=%s'):format(text(controlOk), text(control)))

    for _, name in ipairs({ 'probe.lua', 'plain.lua', 'fxmanifest.lua' }) do
        local loaded = LoadResourceFile(RESOURCE, name)
        emit('LoadResourceFile ' .. name,
            ('type=%s length=%s head=%s'):format(type(loaded), loaded and #loaded or 'n/a', hexHead(loaded, 12)))
    end
    emit('metadata wails_shared_escrow',
        text(GetResourceMetadata(RESOURCE, 'wails_shared_escrow', 0)))
    emit('metadata wails_shared_integration',
        text(GetResourceMetadata(RESOURCE, 'wails_shared_integration', 0)))

    -- A readable function called from escrowed code: the frames below it are escrowed ones.
    EscrowProbePlain.frames('called from ' .. trigger, SIDE)

    CreateThread(function()
        Wait(0)
        emit('thread function frame', describe(getinfo(1, 'Slnu')))
        levels('thread stack')
        EscrowProbePlain.frames('called from thread', SIDE)
    end)

    local eventName = 'escrowprobe:local:' .. SIDE
    if not EscrowProbeHandlerRegistered then
        EscrowProbeHandlerRegistered = true
        AddEventHandler(eventName, function()
            emit('event handler frame', describe(getinfo(1, 'Slnu')))
            levels('event handler stack')
            EscrowProbePlain.frames('called from event handler', SIDE)
        end)
    end
    TriggerEvent(eventName)

    if SIDE == 'client' then
        TriggerServerEvent('escrowprobe:ping', trigger)
    end
end

RegisterCommand('escrowprobe', function(source)
    runAll('command source=' .. text(source))
end, false)

if SIDE == 'server' then
    RegisterNetEvent('escrowprobe:ping', function(from)
        emit('net event received from client', 'from=' .. text(from) .. ' source=' .. text(source))
        emit('net handler frame', describe(getinfo(1, 'Slnu')))
        EscrowProbePlain.frames('called from net handler', SIDE)
    end)
end

CreateThread(function()
    Wait(SIDE == 'client' and 8000 or 2000)
    runAll('boot')
end)
