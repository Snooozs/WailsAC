-- FiveM server runner for the Luraph comparison. Part of the `luraph_bench` resource that
-- package-fivem.mjs assembles: it measures the same workloads as run.lua, but inside the real
-- FXServer Lua 5.4, which is where production runs.
--
-- Server console:   luraphbench [reps] [filter|-] [variants|all] [scale] [timeoutSeconds]
--   luraphbench                      3 repetitions, every variant, 12 s hang limit
--   luraphbench 1 - v15              only the reference and v15
--   luraphbench 3 - all 0.4 12       every workload at 40% of its size (shorter hitches)
--   luraphbench 1 arith/ v15 1 12    one workload group of v15
--   timeoutSeconds 0 switches the hang guard (an instruction hook) OFF - only for finding out whether
--   the hook itself changes what a file does; a file that really spins then freezes the server thread.
--
-- It runs in its own thread and yields between every step, so the server main loop keeps checking in.
-- One workload call can still take a few seconds (virtualized code is slow); that is fine.
local resourceName = GetCurrentResourceName()
local running = false

local function readFile(path)
    return LoadResourceFile(resourceName, path)
end

local function loadVariantList()
    local source = readFile('variants.lua')
    assert(source, 'variants.lua is missing from the resource')
    local chunk, err = load(source, '@variants.lua', 't', {})
    assert(chunk, err)
    return chunk()
end

local function runBenchmark(reps, filter, selection, scale, timeout)
    local core = WAILS_BENCH_CORE
    assert(type(core) == 'function', 'core.lua did not load before runner.lua')
    local lines = {}
    local function emit(line)
        lines[#lines + 1] = line
        print(line)
    end

    local wanted
    if selection and selection ~= 'all' then
        wanted = {}
        for label in selection:gmatch('[^,]+') do wanted[label] = true end
    end
    local variants = {}
    for index, entry in ipairs(loadVariantList()) do
        if index == 1 or not wanted or wanted[entry.label] then
            variants[#variants + 1] = { label = entry.label, path = entry.path }
        end
    end

    emit(string.format('[luraph_bench] %d variant(s), %d repetition(s), hang limit %s%s',
        #variants, reps, timeout > 0 and (timeout .. ' s') or 'OFF', filter and (', filter ' .. filter) or ''))
    local ok, result = pcall(core, {
        reps = reps,
        filter = filter,
        scale = scale,
        timeout = timeout,
        variants = variants,
        yield = function() Wait(0) end,
        load = function(path)
            local source = readFile(path)
            if not source then return nil, 'file not found in the resource: ' .. path end
            return load(source, '@' .. path, 't')
        end,
        size = function(path)
            local source = readFile(path)
            return source and #source or 0
        end,
        emit = emit,
    })
    if not ok then emit('[luraph_bench] ERROR: ' .. tostring(result)) end
    SaveResourceFile(resourceName, 'results.txt', table.concat(lines, '\n') .. '\n', -1)
    emit('[luraph_bench] done, saved results.txt in the resource folder')
end

RegisterCommand('luraphbench', function(source, args)
    if source ~= 0 then return end
    if running then print('[luraph_bench] already running'); return end
    local reps = tonumber(args[1]) or 3
    local filter = (args[2] and args[2] ~= '-') and args[2] or nil
    local selection = args[3] or 'all'
    local scale = tonumber(args[4]) or 1
    local timeout = tonumber(args[5]) or 12
    running = true
    CreateThread(function()
        local ok, err = pcall(runBenchmark, reps, filter, selection, scale, timeout)
        if not ok then print('[luraph_bench] ERROR: ' .. tostring(err)) end
        running = false
    end)
end, true)

print('[luraph_bench] ready: type "luraphbench" in the server console')
