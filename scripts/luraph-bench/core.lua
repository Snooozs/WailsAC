-- Shared measuring core for the Luraph comparison: used by run.lua (plain Lua 5.4) and by the FiveM
-- resource runner (FXServer Lua). It does no I/O of its own; the caller passes loaders and an emitter.
--
--   local core = ...                       -- dofile'd, or the global WAILS_BENCH_CORE inside FiveM
--   core({ reps = 5, filter = nil, scale = 1, timeout = 60,
--          variants = { { label = 'plain', path = '...' }, ... },
--          load = function(path) return chunk_or_nil, err end,
--          size = function(path) return bytes end,
--          emit = function(line) end })
--
-- Every load and every workload call runs under an instruction-count hook that aborts after `timeout`
-- seconds, so a file that spins forever (the Luraph v15.1 FiveM output does outside FiveM) is reported
-- as a HANG instead of freezing the process.
local function run(opts)
    local reps = opts.reps or 5
    local filter = opts.filter
    local scale = opts.scale or 1
    local timeout = opts.timeout or 60
    local emit = opts.emit
    local yield = opts.yield or function() end
    local variants = opts.variants
    assert(#variants >= 1, 'no variants')

    local function median(values)
        table.sort(values)
        local n = #values
        if n == 0 then return 0 end
        if n % 2 == 1 then return values[(n + 1) // 2] end
        return (values[n // 2] + values[n // 2 + 1]) / 2
    end

    local sethook = type(debug) == 'table' and debug.sethook or nil
    local function guarded(fn, ...)
        if not sethook or timeout <= 0 then return pcall(fn, ...) end
        local deadline = os.clock() + timeout
        sethook(function()
            if os.clock() > deadline then error('HANG: no result within ' .. timeout .. ' s', 0) end
        end, '', 1000000)
        local results = table.pack(pcall(fn, ...))
        sethook()
        return table.unpack(results, 1, results.n)
    end

    local function loadVariant(variant)
        variant.size = opts.size(variant.path)
        local compiles, inits = {}, {}
        for _ = 1, 3 do
            collectgarbage()
            WAILS_LURAPH_BENCH = nil
            local t0 = os.clock()
            local chunk, err = opts.load(variant.path)
            local t1 = os.clock()
            if not chunk then variant.error = 'load: ' .. tostring(err); return end
            local ok, result = guarded(chunk)
            local t2 = os.clock()
            if not ok then variant.error = 'run: ' .. tostring(result); return end
            variant.bench = type(result) == 'table' and result or WAILS_LURAPH_BENCH
            if type(variant.bench) ~= 'table' then variant.error = 'the file returned no benchmark list'; return end
            compiles[#compiles + 1] = (t1 - t0) * 1000
            inits[#inits + 1] = (t2 - t1) * 1000
        end
        variant.compileMs = median(compiles)
        variant.initMs = median(inits)
    end

    for _, variant in ipairs(variants) do
        emit('[load] ' .. variant.label .. ' ...')
        yield()
        loadVariant(variant)
        if variant.error then
            emit('[load] ' .. variant.label .. ': FAILED - ' .. variant.error)
        else
            emit(string.format('[load] %s: ok (init %.1f ms)', variant.label, variant.initMs))
        end
        yield()
    end

    local reference = variants[1]
    if reference.error then error('the reference does not run: ' .. reference.error) end

    local function timeOnce(fn, n)
        collectgarbage()
        local t0 = os.clock()
        local value = fn(n)
        return (os.clock() - t0) * 1000, value
    end
    local function checksumText(value)
        if math.type(value) == 'float' then return string.format('%.6f', value) end
        return tostring(value)
    end

    local rows = {}
    for _, entry in ipairs(reference.bench) do
        if not filter or entry.name:find(filter) then
            local n = math.max(1, math.floor(entry.n * scale))
            local row = { name = entry.name, n = n, results = {} }
            for index, variant in ipairs(variants) do
                local result = {}
                row.results[index] = result
                local candidate
                if not variant.error then
                    for _, other in ipairs(variant.bench) do
                        if other.name == entry.name then candidate = other; break end
                    end
                end
                if variant.error then
                    result.error = 'unavailable'
                elseif not candidate then
                    result.missing = true
                else
                    yield()
                    local ok, first, checksum = guarded(timeOnce, candidate.fn, n)
                    if not ok then
                        result.error = tostring(first)
                    else
                        result.checksum = checksumText(checksum)
                        local samples = {}
                        for _ = 1, reps do
                            yield()
                            local okRep, ms = guarded(timeOnce, candidate.fn, n)
                            if okRep then samples[#samples + 1] = ms end
                        end
                        result.ms = median(samples)
                    end
                end
            end
            rows[#rows + 1] = row
        end
    end

    local function pad(text, width) return text .. string.rep(' ', math.max(0, width - #text)) end
    local function lpad(text, width) return string.rep(' ', math.max(0, width - #text)) .. text end

    emit('')
    emit(string.format('%s, %d repetitions (median), scale %g, reference: %s', _VERSION, reps, scale, reference.label))
    emit('')
    emit('Load (median of 3):')
    emit(pad('variant', 12) .. lpad('size KB', 10) .. lpad('compile ms', 12) .. lpad('init ms', 10))
    for _, variant in ipairs(variants) do
        if variant.error then
            emit(pad(variant.label, 12) .. '  ' .. variant.error)
        else
            emit(pad(variant.label, 12) .. lpad(string.format('%.0f', variant.size / 1024), 10)
                .. lpad(string.format('%.1f', variant.compileMs), 12) .. lpad(string.format('%.1f', variant.initMs), 10))
        end
    end
    emit('')
    emit('Run time per workload (ms) and slowdown against the reference:')
    local header = pad('workload', 16)
    for index, variant in ipairs(variants) do header = header .. lpad(variant.label, index == 1 and 10 or 18) end
    emit(header)

    local mismatches = {}
    local ratios = {}
    local flavorOrder, flavorSeen = {}, {}
    for _, row in ipairs(rows) do
        local line = pad(row.name, 16)
        local base = row.results[1].ms
        for index, result in ipairs(row.results) do
            local cell
            if result.missing then cell = 'missing'
            elseif result.error then cell = (tostring(result.error):find('HANG') and 'HANG' or 'ERROR')
            elseif index == 1 then cell = string.format('%.1f', result.ms)
            else
                local ratio = result.ms / math.max(base, 0.001)
                cell = string.format('%.1f (%.1fx)', result.ms, ratio)
                local flavor = row.name:match('/(%w+)$') or '?'
                if not flavorSeen[flavor] then flavorSeen[flavor] = true; flavorOrder[#flavorOrder + 1] = flavor end
                ratios[index] = ratios[index] or {}
                ratios[index][flavor] = ratios[index][flavor] or {}
                table.insert(ratios[index][flavor], math.log(ratio))
                if result.checksum ~= row.results[1].checksum then
                    mismatches[#mismatches + 1] = string.format('%s %s: %s vs reference %s', variants[index].label, row.name, tostring(result.checksum), tostring(row.results[1].checksum))
                    cell = cell .. '!'
                end
            end
            line = line .. lpad(cell, index == 1 and 10 or 18)
        end
        emit(line)
    end

    emit('')
    emit('Geometric mean slowdown per treatment (against the unobfuscated reference):')
    local summaryHeader = pad('variant', 12)
    for _, flavor in ipairs(flavorOrder) do summaryHeader = summaryHeader .. lpad(flavor, 10) end
    emit(summaryHeader)
    for index = 2, #variants do
        local line = pad(variants[index].label, 12)
        for _, flavor in ipairs(flavorOrder) do
            local list = ratios[index] and ratios[index][flavor]
            if list and #list > 0 then
                local sum = 0
                for _, v in ipairs(list) do sum = sum + v end
                line = line .. lpad(string.format('%.1fx', math.exp(sum / #list)), 10)
            else
                line = line .. lpad('-', 10)
            end
        end
        emit(line)
    end

    emit('')
    if #mismatches > 0 then
        emit('CHECKSUM MISMATCH (the file computes something else - do not trust its timings):')
        for _, text in ipairs(mismatches) do emit('  ' .. text) end
        return false
    end
    emit('All checksums that ran match the reference.')
    return true
end

WAILS_BENCH_CORE = run
return run
