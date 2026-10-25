-- Wails client runtime bench harness (dev tooling, never shipped).
--
-- Boots the real client.lua inside an emulated FiveM client Lua runtime - Cfx's own scheduler.lua,
-- natives_loader.lua and deferred.lua, host primitives as genuine C closures (fxc.c), a fake server
-- that answers requestInit/heartbeat/report ACKs, and a fake NUI page that completes the secure
-- transport handshake in plaintext - and runs it to an admitted steady state with every detection
-- enabled. It then attributes CPU time and VM instructions per thread and per function.
--
-- VM instructions are the useful number: under Luraph every virtualized instruction costs roughly
-- the same, so instructions/s of virtualized code predicts the obfuscated resmon cost far better
-- than wall time of the unobfuscated chunk. Functions with VM(NONE) are reported apart.
--
-- Run it through `npm run bench:client` (scripts/bench-client-runtime.mjs), which fetches Lua 5.4
-- and the three Cfx system files into node_modules/.cache, builds fxc.so and generates the detection
-- config from the Panel types. Environment: BENCH_HOOK=<n> samples every n VM instructions,
-- BENCH_CALLS=1 counts Lua calls per function and class instead of instructions,
-- BENCH_FCLASS=1 lists virtualized functions, BENCH_FT=1 thread x function, BENCH_LINES=<linedefined>
-- line-level for those functions, BENCH_COUNTS=1 message/native counts, BENCH_VERBOSE=1,
-- BENCH_NATIVES_BY_THREAD=1 (with BENCH_COUNTS=1) natives per thread, BENCH_ALLOC=1 (with BENCH_HOOK=<n>) heap growth
-- per thread and function, BENCH_DEVMODE=1 sends DevMode in wails:init (profiler scopes and the diag:* probes run,
-- the report counts the markers; os.clock is real time here, so gap markers in the bench are not stalls).
--
-- What it is not: a FiveM measurement. Stub natives return an idle player standing on foot, no
-- combat events, no other resources calling Wails exports, and no V8 runtime. Use it to compare two
-- revisions of client.lua, not to predict an absolute resmon value.
--
-- BENCH_SEED=<n> seeds math.random so two revisions draw the same jitter; BENCH_TRACE_NATIVES=<file>
-- writes every native call (thread, name, arguments) in order, so two revisions that must behave the
-- same can be compared call for call (scripts/trace-natives-diff.mjs).
--
-- usage: lua harness.lua <client.lua> [seconds] [profile]
local io, dofile, os, require = io, dofile, os, require
if os.getenv('BENCH_SEED') then math.randomseed(tonumber(os.getenv('BENCH_SEED'))) end
local fxc = require("fxc")
local cpuns = fxc.cpuns
local wrapC = fxc.wrap

local CLIENT_PATH = arg[1] or 'client.lua'
local SIM_SECONDS = tonumber(arg[2] or '60')
local PROFILE = arg[3] or 'all'
local VERBOSE = os.getenv('BENCH_VERBOSE') == '1'
local HERE = (arg[0]:match('^(.*)/') or '.') .. '/'
local SYSTEM_DIR = (os.getenv('BENCH_SYSTEM_DIR') or HERE):gsub('/?$', '/')
local DATA_DIR = (os.getenv('BENCH_DATA_DIR') or HERE):gsub('/?$', '/')

local function readFile(path)
    local f = assert(io.open(path, 'rb'))
    local s = f:read('a')
    f:close()
    return s
end

-- --------------------------------------------------------------------------------------------
-- joaat
local function joaat(s)
    s = string.lower(s)
    local h = 0
    for i = 1, #s do
        h = (h + string.byte(s, i)) & 0xFFFFFFFF
        h = (h + (h << 10)) & 0xFFFFFFFF
        h = (h ~ (h >> 6)) & 0xFFFFFFFF
    end
    h = (h + (h << 3)) & 0xFFFFFFFF
    h = (h ~ (h >> 11)) & 0xFFFFFFFF
    h = (h + (h << 15)) & 0xFFFFFFFF
    if h >= 0x80000000 then h = h - 0x100000000 end
    return h
end

-- --------------------------------------------------------------------------------------------
-- virtual time & accounting
local nowMs = 1000000
local frameCount = 0

local frames = {}       -- attribution stack
local stats = {}        -- label -> { self = ns, resumes = n, natives = n }
local nativeCalls = {}  -- name -> count
-- BENCH_NATIVES_BY_THREAD=1: the same count split per thread (printed with BENCH_COUNTS=1), to see
-- which worker reads which native and how often.
local NATIVES_BY_THREAD = os.getenv('BENCH_NATIVES_BY_THREAD') == '1'
-- BENCH_BURST_NATIVE=<name>: group calls of that native into bursts (a pause over 300ms starts a new
-- one) and print how many bursts ran, their mean period and the calls per burst. Answers "how often
-- does this scan really run" without trusting the constant that is supposed to set it.
local BURST_NATIVE = os.getenv('BENCH_BURST_NATIVE')
local burstStarts, burstCalls, burstLastAt = {}, {}, nil
local burstCallers = {}
local nativesByThread = {}
local function statFor(label)
    local s = stats[label]
    if not s then
        s = { self = 0, resumes = 0, natives = 0, host = 0, maxInstr = 0 }
        stats[label] = s
    end
    return s
end

local function beginFrame(label)
    local f = { label = label, start = cpuns(), child = 0, host = 0, i0 = BENCH_INSTR_BY_THREAD and BENCH_INSTR_BY_THREAD[label] or 0 }
    frames[#frames + 1] = f
    return f
end

local function endFrame(f)
    local elapsed = cpuns() - f.start
    frames[#frames] = nil
    local s = statFor(f.label)
    s.self = s.self + (elapsed - f.child - f.host)
    s.host = s.host + f.host
    s.resumes = s.resumes + 1
    if BENCH_INSTR_BY_THREAD then
        local used = (BENCH_INSTR_BY_THREAD[f.label] or 0) - f.i0
        if used > s.maxInstr then s.maxInstr = used end
    end
    local parent = frames[#frames]
    if parent then parent.child = parent.child + elapsed end
end

-- host function time is excluded from the Lua-side self time (in FiveM these are C)
local function hostTimed(fn)
    return function(...)
        local f = frames[#frames]
        if not f then return fn(...) end
        local t0 = cpuns()
        local child0 = f.child
        local r = table.pack(fn(...))
        local el = cpuns() - t0 - (f.child - child0)
        f.host = f.host + el
        f.child = child0 + (f.child - child0)
        return table.unpack(r, 1, r.n)
    end
end

-- --------------------------------------------------------------------------------------------
-- msgpack (token based, deep copy of plain tables)
local mpStore = {}
local mpNext = 0
local function deepCopy(v, seen)
    if type(v) ~= 'table' then return v end
    if getmetatable(v) ~= nil then return v end
    seen = seen or {}
    if seen[v] then return seen[v] end
    local c = {}
    seen[v] = c
    for k, val in next, v do c[deepCopy(k, seen)] = deepCopy(val, seen) end
    return c
end
local function mpPut(value)
    mpNext = mpNext + 1
    local token = '\0MP' .. mpNext
    mpStore[token] = value
    return token
end
local msgpack = {}
msgpack.pack = function(v) return mpPut({ deepCopy(v) }) end
msgpack.pack_args = function(...)
    local t = table.pack(...)
    for i = 1, t.n do t[i] = deepCopy(t[i]) end
    return mpPut(t)
end
msgpack.unpack = function(token)
    local v = mpStore[token]
    if v == nil then return nil end
    mpStore[token] = nil
    if v.n then
        local c = {}
        for i = 1, v.n do c[i] = v[i] end
        return c
    end
    return v[1]
end
for _, n in ipairs({ 'set_string', 'set_integer', 'set_array', 'setoption', 'extend_clear', 'settype', 'set_number' }) do
    msgpack[n] = function() end
end
msgpack.extend = function(t) return t end
msgpack._VERSION = 'bench'

local function mpUnpackArgs(token)
    local v = mpStore[token]
    mpStore[token] = nil
    return v
end

-- --------------------------------------------------------------------------------------------
-- json (small, sufficient)
local json = {}
do
    local escapes = { ['"'] = '\\"', ['\\'] = '\\\\', ['\b'] = '\\b', ['\f'] = '\\f', ['\n'] = '\\n', ['\r'] = '\\r', ['\t'] = '\\t' }
    local function encodeString(s)
        return '"' .. s:gsub('[%c"\\]', function(c)
            return escapes[c] or string.format('\\u%04x', c:byte())
        end) .. '"'
    end
    local encode
    encode = function(v, buf)
        local t = type(v)
        if t == 'nil' then buf[#buf + 1] = 'null'
        elseif t == 'boolean' then buf[#buf + 1] = v and 'true' or 'false'
        elseif t == 'number' then
            if v ~= v or v == math.huge or v == -math.huge then buf[#buf + 1] = 'null'
            elseif math.type(v) == 'integer' then buf[#buf + 1] = string.format('%d', v)
            elseif v == math.floor(v) and math.abs(v) < 2^53 then buf[#buf + 1] = string.format('%d', math.floor(v))
            else buf[#buf + 1] = string.format('%.17g', v) end
        elseif t == 'string' then buf[#buf + 1] = encodeString(v)
        elseif t == 'table' then
            local n = #v
            local isArray = true
            local count = 0
            for k in pairs(v) do
                count = count + 1
                if type(k) ~= 'number' or k < 1 or k > n or math.floor(k) ~= k then isArray = false end
            end
            if count == 0 then buf[#buf + 1] = '[]' return end
            if isArray and count == n then
                buf[#buf + 1] = '['
                for i = 1, n do
                    if i > 1 then buf[#buf + 1] = ',' end
                    encode(v[i], buf)
                end
                buf[#buf + 1] = ']'
            else
                buf[#buf + 1] = '{'
                local first = true
                for k, val in pairs(v) do
                    if not first then buf[#buf + 1] = ',' end
                    first = false
                    buf[#buf + 1] = encodeString(tostring(k))
                    buf[#buf + 1] = ':'
                    encode(val, buf)
                end
                buf[#buf + 1] = '}'
            end
        else
            buf[#buf + 1] = 'null'
        end
    end
    json.encode = function(v)
        local buf = {}
        encode(v, buf)
        return table.concat(buf)
    end
    local decodeValue
    local function skip(s, i)
        local _, e = s:find('^[ \n\r\t]*', i)
        return e + 1
    end
    local function decodeString(s, i)
        local buf = {}
        i = i + 1
        while true do
            local c = s:sub(i, i)
            if c == '' then error('unterminated string') end
            if c == '"' then return table.concat(buf), i + 1 end
            if c == '\\' then
                local e = s:sub(i + 1, i + 1)
                local map = { b = '\b', f = '\f', n = '\n', r = '\r', t = '\t', ['"'] = '"', ['\\'] = '\\', ['/'] = '/' }
                if e == 'u' then
                    local code = tonumber(s:sub(i + 2, i + 5), 16)
                    buf[#buf + 1] = utf8.char(code)
                    i = i + 6
                else
                    buf[#buf + 1] = map[e]
                    i = i + 2
                end
            else
                local j = s:find('["\\]', i)
                if not j then error('unterminated string') end
                buf[#buf + 1] = s:sub(i, j - 1)
                i = j
            end
        end
    end
    decodeValue = function(s, i)
        i = skip(s, i)
        local c = s:sub(i, i)
        if c == '{' then
            local obj = {}
            i = skip(s, i + 1)
            if s:sub(i, i) == '}' then return obj, i + 1 end
            while true do
                local key
                key, i = decodeString(s, skip(s, i))
                i = skip(s, i)
                assert(s:sub(i, i) == ':')
                local val
                val, i = decodeValue(s, i + 1)
                obj[key] = val
                i = skip(s, i)
                local d = s:sub(i, i)
                if d == '}' then return obj, i + 1 end
                assert(d == ',', 'expected , in object')
                i = i + 1
            end
        elseif c == '[' then
            local arr = {}
            i = skip(s, i + 1)
            if s:sub(i, i) == ']' then return arr, i + 1 end
            while true do
                local val
                val, i = decodeValue(s, i)
                arr[#arr + 1] = val
                i = skip(s, i)
                local d = s:sub(i, i)
                if d == ']' then return arr, i + 1 end
                assert(d == ',', 'expected , in array')
                i = i + 1
            end
        elseif c == '"' then
            return decodeString(s, i)
        elseif s:sub(i, i + 3) == 'true' then return true, i + 4
        elseif s:sub(i, i + 4) == 'false' then return false, i + 5
        elseif s:sub(i, i + 3) == 'null' then return nil, i + 4
        else
            local num = s:match('^-?%d+%.?%d*[eE]?[-+]?%d*', i)
            if not num or num == '' then error('bad json at ' .. i) end
            local v = tonumber(num)
            return v, i + #num
        end
    end
    json.decode = function(s)
        if type(s) ~= 'string' then return nil end
        local ok, v = pcall(decodeValue, s, 1)
        if not ok then return nil end
        return v
    end
    json.setoption = function() end
    json._VERSION = 'bench'
end

-- --------------------------------------------------------------------------------------------
-- vector3 (table with metatable)
local vecMt = {}
local function vector3(x, y, z) return setmetatable({ x = x or 0.0, y = y or 0.0, z = z or 0.0 }, vecMt) end
vecMt.__index = function(t, k)
    if k == 1 then return rawget(t, 'x') elseif k == 2 then return rawget(t, 'y') elseif k == 3 then return rawget(t, 'z') end
    if k == 'xy' then return vector3(t.x, t.y, 0.0) end
    if k == 'xyz' then return t end
    return nil
end
vecMt.__sub = function(a, b) return vector3(a.x - b.x, a.y - b.y, a.z - b.z) end
vecMt.__add = function(a, b) return vector3(a.x + b.x, a.y + b.y, a.z + b.z) end
vecMt.__mul = function(a, b)
    if type(a) == 'number' then return vector3(b.x * a, b.y * a, b.z * a) end
    if type(b) == 'number' then return vector3(a.x * b, a.y * b, a.z * b) end
    return vector3(a.x * b.x, a.y * b.y, a.z * b.z)
end
vecMt.__div = function(a, b) return vector3(a.x / b, a.y / b, a.z / b) end
vecMt.__unm = function(a) return vector3(-a.x, -a.y, -a.z) end
vecMt.__len = function(a) return math.sqrt(a.x * a.x + a.y * a.y + a.z * a.z) end
vecMt.__eq = function(a, b) return a.x == b.x and a.y == b.y and a.z == b.z end
vecMt.__tostring = function(a) return string.format('vector3(%f, %f, %f)', a.x, a.y, a.z) end

-- --------------------------------------------------------------------------------------------
-- world state (idle player standing on foot)
local PLAYER_PED = 1001
local WORLD = {
    pedCoords = vector3(215.0, -810.0, 30.7),
    pedHealth = 200,
    pedModel = joaat('mp_m_freemode_01'),
    unarmed = joaat('WEAPON_UNARMED'),
}

-- --------------------------------------------------------------------------------------------
-- threads / scheduler
local threads = {}     -- array
local threadByCo = {}
local timeouts = {}
local currentThreadEntry = nil

local realDebugLib = debug
local function threadLabelFor(fn, name)
    if name then return name end
    local inner = nil
    for i = 1, 12 do
        local n, v = realDebugLib.getupvalue(fn, i)
        if not n then break end
        if n == 'gameplayWorkerName' and type(v) == 'string' then return 'worker:' .. v end
        if n == 'fn' and type(v) == 'function' then inner = v end
    end
    local info = realDebugLib.getinfo(inner or fn, 'S')
    if info and info.short_src then
        return (info.short_src:gsub('^.*/', '')) .. ':' .. tostring(info.linedefined)
    end
    return '?'
end

benchWorstFrames = {}
local HOOK_EVERY = tonumber(os.getenv('BENCH_HOOK') or '0')
local ALLOC_TRACK = os.getenv('BENCH_ALLOC') == '1'
local allocByFunc, allocLastHeap = {}, 0
local instrByThread = {}
BENCH_INSTR_BY_THREAD = instrByThread
local instrByLine = {}
local LINE_TARGETS = {}
for n in (os.getenv('BENCH_LINES') or ''):gmatch('%d+') do LINE_TARGETS[tonumber(n)] = true end
local instrByFunc = {}
local instrByFuncThread = {}
local measuring = false
local realSethook = debug.sethook
local realGetinfoForHook = debug.getinfo
-- Lua 5.4 decrements a coroutine's count-hook counter for the instructions of the hook function
-- itself too (only the re-entry is suppressed), so a hook that does real work fires early and every
-- figure comes out inflated by its own size. Re-arming the counter as the hook's last statement
-- drops that: HOOK_EVERY + 1 covers the one instruction left, the hook's own return.
--
-- The first firing comes after a random 1..HOOK_EVERY instructions, not after HOOK_EVERY: every
-- event handler and NUI callback runs in a coroutine of its own, most of them shorter than
-- HOOK_EVERY, and with a fixed first count those never fired once and were simply missing. With a
-- uniform phase a coroutine of L < HOOK_EVERY instructions is credited HOOK_EVERY with probability
-- L / HOOK_EVERY, i.e. L on average, and longer ones stay exact on average as well. The phase comes
-- from a private LCG so the math.random stream client.lua draws from is untouched.
local hookPhase = 0x2545F491
-- BENCH_CALLS=1: a call hook instead of the count hook, counting Lua calls per function. Under Luraph every
-- call into a virtualised function allocates its register frame, so calls per second of virt/jit functions are
-- the proxy for the garbage the real client makes (about 2 MB/s there, about 30 KB/s here unobfuscated).
local CALL_TRACK = os.getenv('BENCH_CALLS') == '1'
local callsByFunc = {}
local function installHook(co, label)
    if CALL_TRACK then
        realSethook(co, function()
            if not measuring then return end
            local info = realGetinfoForHook(2, 'S')
            if info and info.what == 'Lua' then
                local key = (info.short_src or '?'):gsub('^.*[/\\]', '') .. ':' .. tostring(info.linedefined)
                callsByFunc[key] = (callsByFunc[key] or 0) + 1
            end
        end, 'c')
        return
    end
    if HOOK_EVERY <= 0 then return end
    hookPhase = (hookPhase * 1103515245 + 12345) % 2147483648
    local hook
    hook = function()
        -- BENCH_ALLOC=1 with BENCH_HOOK set: whatever the heap grew by since the previous firing is
        -- credited to the function running now. Read first and re-read last, so the hook's own
        -- allocations (getinfo, key strings) are not counted.
        local heapNow = ALLOC_TRACK and collectgarbage('count') or 0
        if measuring then
            instrByThread[label] = (instrByThread[label] or 0) + HOOK_EVERY
            local info = realGetinfoForHook(2, 'Sl')
            if ALLOC_TRACK and info then
                local grown = heapNow - allocLastHeap
                if grown > 0 then
                    local akey = (info.short_src or '?'):gsub('^.*[/\\]', '') .. ':' .. tostring(info.linedefined)
                    allocByFunc[akey] = (allocByFunc[akey] or 0) + grown
                end
            end
            if info and LINE_TARGETS[info.linedefined] and info.short_src and info.short_src:find('client.lua') then
                local lk = info.linedefined .. '@' .. tostring(info.currentline)
                instrByLine[lk] = (instrByLine[lk] or 0) + HOOK_EVERY
            end
            if info then
                local key = (info.short_src or '?'):gsub('^.*[/\\]', '') .. ':' .. tostring(info.linedefined)
                instrByFunc[key] = (instrByFunc[key] or 0) + HOOK_EVERY
                local tk = label .. ' > ' .. key
                instrByFuncThread[tk] = (instrByFuncThread[tk] or 0) + HOOK_EVERY
            end
        end
        if ALLOC_TRACK then allocLastHeap = collectgarbage('count') end
        realSethook(co, hook, '', HOOK_EVERY + 1)
    end
    realSethook(co, hook, '', hookPhase % HOOK_EVERY + 1)
end

local AwaitSentinel = setmetatable({}, { __name = 'AwaitSentinel' })

local resumeThread
-- BENCH_ALLOC=1: stop the collector and credit every resume with the heap it grew by, so the report
-- can list KB/s of garbage per thread. Allocation rate is what the Lua GC (and its 3-14ms pauses in a
-- real F8 profile) has to pay for; instruction counts do not show it.
local allocByThread = {}
BENCH_ALLOC_BY_THREAD = allocByThread
if ALLOC_TRACK then collectgarbage('stop') end
resumeThread = function(entry, ...)
    local f = beginFrame(entry.label)
    local prev = currentThreadEntry
    currentThreadEntry = entry
    local heapBefore = ALLOC_TRACK and collectgarbage('count') or 0
    -- Reference for the per-function credit: only what this coroutine allocates from here on, not the
    -- scheduler and frame bookkeeping the harness did since the previous resume.
    allocLastHeap = heapBefore
    local ok, a = coroutine.resume(entry.co, ...)
    if ALLOC_TRACK and measuring then
        local grown = collectgarbage('count') - heapBefore
        if grown > 0 then allocByThread[entry.label] = (allocByThread[entry.label] or 0) + grown end
    end
    currentThreadEntry = prev
    endFrame(f)
    if not ok then
        io.stderr:write('[thread error] ' .. entry.label .. ': ' .. tostring(a) .. '\n')
        if VERBOSE then io.stderr:write(debug.traceback(entry.co) .. '\n') end
        entry.dead = true
        return
    end
    if coroutine.status(entry.co) == 'dead' then
        entry.dead = true
        return
    end
    if a == AwaitSentinel then
        -- scheduler.lua: reattach = coroutine_yield(AwaitSentinel); promise:next(reattach, reattach); coroutine_yield()
        entry.parked = true
        local reattach = function()
            entry.parked = false
            entry.wake = nowMs
        end
        return resumeThread(entry, reattach)
    end
    if type(a) == 'number' then
        entry.wake = nowMs + a
    elseif entry.parked then
        entry.wake = math.huge
    else
        entry.wake = nowMs
    end
end

local function hostCreateThread(fn, name)
    local entry = {
        co = coroutine.create(fn),
        wake = nowMs,
        label = threadLabelFor(fn, nil),
    }
    threadByCo[entry.co] = entry
    installHook(entry.co, entry.label)
    threads[#threads + 1] = entry
end

local function hostCreateThreadNow(fn, name)
    local entry = {
        co = coroutine.create(fn),
        wake = nowMs,
        label = 'now:' .. threadLabelFor(fn, nil),
    }
    threadByCo[entry.co] = entry
    if name and type(name) == 'string' then
        local ev = name:match('^event (%S+)')
        if ev then entry.label = 'event:' .. ev end
    end
    installHook(entry.co, entry.label)
    resumeThread(entry)
    if not entry.dead then
        threads[#threads + 1] = entry
        return true
    end
    return false
end

local function hostSetTimeout(ms, fn)
    local entry = {
        co = coroutine.create(fn),
        wake = nowMs + (ms or 0),
        label = 'timeout:' .. threadLabelFor(fn, nil),
    }
    installHook(entry.co, entry.label)
    threads[#threads + 1] = entry
    return #threads
end

-- --------------------------------------------------------------------------------------------
-- Events
local eventRoutine, boundaryRoutine, callRefRoutine, deleteRefRoutine, duplicateRefRoutine, stackTraceRoutine
local registeredEventNames = {}
local currentInvokingResource = nil

local function dispatchEvent(eventName, payloadToken, source)
    if not eventRoutine then return end
    eventRoutine(eventName, payloadToken, source)
end

local serverInbox = {}   -- events the client sent to the server
local nuiInbox = {}      -- NUI messages the client posted
local function hostTriggerServerEventInternal(eventName, payload, len)
    local args = mpUnpackArgs(payload)
    serverInbox[#serverInbox + 1] = { name = eventName, args = args }
end
local BENCH_INTEGRATED = 30 -- res_1..res_30 count as integrated resources with one shared.lua copy
local hostExportAnswers = 0
local function hostTriggerEventInternal(eventName, payload, len)
    local index = eventName:match('^__cfx_export_res_(%d+)_WailsIsAlive$')
    if index and tonumber(index) <= BENCH_INTEGRATED then
        -- The handler of another resource VM: it hands its function to the callback it is given.
        local args = mpUnpackArgs(payload)
        local callback = args and args[1]
        if type(callback) == 'function' then
            hostExportAnswers = hostExportAnswers + 1
            callback(function() return true, 0 end)
        end
    end
    dispatchEvent(eventName, payload, '')
end

local function triggerNet(eventName, ...)
    local token = msgpack.pack_args(...)
    dispatchEvent(eventName, token, 'net:65535')
end
local function triggerLocal(eventName, invoking, ...)
    local token = msgpack.pack_args(...)
    local prev = currentInvokingResource
    currentInvokingResource = invoking
    dispatchEvent(eventName, token, '')
    currentInvokingResource = prev
end

-- --------------------------------------------------------------------------------------------
-- Natives
local nativeImpl = {}
local nativeHashToName = {}
local nativeNameToHash = {}
local unknownNatives = {}

local function vec(x, y, z) return vector3(x, y, z) end
local function T(v) return function() return v end end

local resourceList = { 'Wails', 'es_extended', 'ox_lib', 'ox_inventory', 'spawnmanager', 'chat', 'mapmanager', 'sessionmanager', 'baseevents' }
for i = 1, 90 do resourceList[#resourceList + 1] = 'res_' .. i end

local kvp = {}
local resourceFiles = {}

local defaults = {
    PlayerPedId = T(PLAYER_PED), PlayerId = T(0), GetPlayerPed = T(PLAYER_PED),
    GetPlayerServerId = T(1), GetGameTimer = function() return math.floor(nowMs) end,
    ProfilerEnterScope = function(name)
        BENCH_SCOPES = (BENCH_SCOPES or 0) + 1
        local kind = type(name) == 'string' and name:match('^(diag:[%w%-]+)')
        if kind then BENCH_DIAG = BENCH_DIAG or {} BENCH_DIAG[kind] = (BENCH_DIAG[kind] or 0) + 1 end
    end,
    ProfilerExitScope = function() end,
    GetNetworkTime = function() return math.floor(nowMs) end,
    GetFrameTime = T(0.0166), GetFrameCount = function() return frameCount end,
    GetEntityCoords = function() return WORLD.pedCoords end,
    GetEntityVelocity = function() return vec(0.0, 0.0, 0.0) end,
    GetEntitySpeed = T(0.0), GetEntityHealth = function() return WORLD.pedHealth end,
    GetEntityMaxHealth = T(200), GetPedMaxHealth = T(200), GetPedArmour = T(0),
    GetEntityModel = function() return WORLD.pedModel end,
    GetSelectedPedWeapon = function() return WORLD.unarmed end,
    GetCurrentPedWeapon = function() return false, WORLD.unarmed end,
    GetPedAmmoTypeFromWeapon = T(0),
    GetHashKey = function(s) return joaat(tostring(s)) end,
    DoesEntityExist = function(e) return e == PLAYER_PED end,
    GetEntityHeading = T(90.0), GetGameplayCamRelativeHeading = T(0.0), GetGameplayCamRelativePitch = T(0.0),
    GetGameplayCamCoord = function() return vec(WORLD.pedCoords.x - 2.0, WORLD.pedCoords.y, WORLD.pedCoords.z + 0.6) end,
    GetGameplayCamRot = function() return vec(-10.0, 0.0, -90.0) end,
    HasPedGotWeapon = function(ped, w) return w == WORLD.unarmed end,
    GetFinalRenderedCamCoord = function() return vec(WORLD.pedCoords.x - 2.0, WORLD.pedCoords.y, WORLD.pedCoords.z + 0.6) end,
    GetFinalRenderedCamRot = function() return vec(-10.0, 0.0, -90.0) end,
    GetFinalRenderedCamFov = T(50.0), GetGameplayCamFov = T(50.0),
    GetEntityRotation = function() return vec(0.0, 0.0, 90.0) end,
    GetEntityForwardVector = function() return vec(0.0, 1.0, 0.0) end,
    GetOffsetFromEntityInWorldCoords = function(e, x, y, z) return vec(WORLD.pedCoords.x + (x or 0), WORLD.pedCoords.y + (y or 0), WORLD.pedCoords.z + (z or 0)) end,
    GetPedBoneCoords = function() return vec(WORLD.pedCoords.x, WORLD.pedCoords.y, WORLD.pedCoords.z + 0.7) end,
    GetWorldPositionOfEntityBone = function() return WORLD.pedCoords end,
    GetEntityBoneIndexByName = T(-1), GetPedBoneIndex = T(1),
    GetPedLastWeaponImpactCoord = function() return false, vec(0, 0, 0) end,
    GetCollisionNormalOfLastHitForEntity = function() return vec(0, 0, 0) end,
    GetCamCoord = function() return vec(0, 0, 0) end, GetCamRot = function() return vec(0, 0, 0) end,
    GetRenderingCam = T(-1),
    GetCurrentResourceName = T('Wails'),
    GetInvokingResource = function() return currentInvokingResource end,
    GetResourceState = function(r) for _, n in ipairs(resourceList) do if n == r then return 'started' end end return 'missing' end,
    GetNumResources = function() return #resourceList end,
    GetResourceByFindIndex = function(i) return resourceList[i + 1] end,
    GetNumResourceMetadata = function(res, key)
        local n = res:match('^res_(%d+)$')
        if n and tonumber(n) <= 30 and key == 'client_script' then return 2 end
        return 0
    end,
    GetResourceMetadata = function(res, key, i)
        if res == 'Wails' and key == 'version' then return '0.2.49' end
        local n = res:match('^res_(%d+)$')
        if n and tonumber(n) <= 30 then
            if key == 'wails_shared_integration' and i == 0 then return '6' end
            if key == 'client_script' then return i == 0 and '@Wails/stuff/shared/shared.lua' or 'client/main.lua' end
        end
        return nil
    end,
    LoadResourceFile = function(res, path)
        local key = res .. '/' .. path
        if resourceFiles[key] then return resourceFiles[key] end
        return 'bench-file-content'
    end,
    GetResourceKvpString = function(k) return kvp[k] end,
    GetResourceKvpInt = function(k) return kvp[k] or 0 end,
    SetResourceKvp = function(k, v) kvp[k] = v end,
    SetResourceKvpInt = function(k, v) kvp[k] = v end,
    GetConvar = function(name, def) return def end, GetConvarInt = function(name, def) return def end,
    GetPlayerName = T('Bench'), GetActivePlayers = function() return { 0 } end,
    NetworkIsPlayerActive = T(true), NetworkIsSessionStarted = T(true), NetworkIsSessionActive = T(true),
    NetworkGetNetworkIdFromEntity = T(5), NetworkGetEntityFromNetworkId = T(0),
    NetworkGetEntityIsNetworked = T(true), NetworkGetEntityOwner = T(0),
    GetGamePool = function() return {} end,
    IsPedOnFoot = T(true), IsEntityVisible = T(true), IsPlayerPlaying = T(true),
    IsEntityVisibleToScript = T(true), IsPedHuman = T(true), IsPedAPlayer = T(true),
    CanPedRagdoll = T(true), IsEntityStatic = T(false), HasCollisionLoadedAroundEntity = T(true),
    GetEntityAlpha = T(255), GetPedConfigFlag = T(false),
    GetEntityHeightAboveGround = T(1.0), GetEntityUprightValue = T(1.0),
    GetPedType = T(0), GetPlayerWantedLevel = T(0),
    GetEntityPopulationType = T(7), GetVehiclePedIsIn = T(0), GetVehiclePedIsUsing = T(0),
    GetPedInVehicleSeat = T(0), GetEntityAttachedTo = T(0), GetEntityScript = T(nil),
    GetPlayerInvincible = T(false), GetPlayerInvincible_2 = T(false),
    GetFollowPedCamViewMode = T(1), GetFollowVehicleCamViewMode = T(1),
    GetCamViewModeForContext = T(1), GetCamActiveViewModeContext = T(0),
    GetActiveScreenResolution = function() return 1920, 1080 end,
    GetScreenResolution = function() return 1920, 1080 end,
    GetNuiCursorPosition = function() return 960, 540 end,
    GetControlNormal = T(0.0), GetDisabledControlNormal = T(0.0),
    GetPedSpecificTaskType = T(0), GetPedScriptTaskCommand = T(0x811E343C),
    World3dToScreen2d = function() return false, 0.0, 0.0 end,
    GetPlayerWeaponDamageModifier = T(1.0), GetPlayerMeleeWeaponDamageModifier = T(1.0),
    GetPlayerWeaponDefenseModifier = T(1.0), GetPlayerVehicleDamageModifier = T(1.0),
    GetPlayerSprintStaminaRemaining = T(0.0), GetPlayerUnderwaterTimeRemaining = T(10.0),
    GetPedParachuteState = T(-1), GetEntityCollisionDisabled = T(false),
    GetMaxAmmoInClip = T(0), GetAmmoInPedWeapon = T(0), GetMaxAmmo = function() return false, 0 end,
    GetAmmoInClip = function() return false, 0 end,
    GetWeaponDamage = T(0.0), GetWeapontypeGroup = T(0), GetPedWeapontypeInSlot = T(0),
    GetCurrentPedVehicleWeapon = function() return false, 0 end,
    GetStreetNameAtCoord = function() return 0, 0 end,
    GetInteriorFromEntity = T(0), GetRoomKeyFromEntity = T(0),
    GetLabelText = T('NULL'), GetPlayerFromServerId = T(0),
    NetworkIsInSpectatorMode = T(false), NetworkIsInTutorialSession = T(false),
    GetGroundZFor_3dCoord = function() return true, 29.7 end,
    StartShapeTestLosProbe = T(1), StartExpensiveSynchronousShapeTestLosProbe = T(1),
    GetShapeTestResult = function() return 2, false, vec(0, 0, 0), vec(0, 0, 0), 0 end,
    GetPedRelationshipGroupHash = T(0), GetPedDrawableVariation = T(0),
    GetNumberOfPedDrawableVariations = T(1), GetPedTextureVariation = T(0),
    IsScreenFadedIn = T(true), IsPauseMenuActive = T(false), IsNuiFocused = T(false),
    IsNuiFocusKeepingInput = T(false), IsGameplayCamRendering = T(true),
    GetNumberOfVehicleNumberPlateCharacters = T(8),
    GetVehicleModelEstimatedMaxSpeed = T(40.0),
    GetPlayerTargetEntity = function() return false, 0 end,
    GetEntityPlayerIsFreeAimingAt = function() return false, 0 end,
    GetTimeSinceLastInput = T(1000), GetGameName = T('fivem'),
    GetCloudTimeAsInt = function() return math.floor(nowMs / 1000) end,
    GetPedCauseOfDeath = T(0), GetPedSourceOfDeath = T(0),
    GetEntityType = function(e) if e == PLAYER_PED then return 1 end return 0 end,
    IsDuplicityVersion = T(false),
    RegisterResourceAsEventHandler = function(name) registeredEventNames[name] = true end,
    RegisterNuiCallbackType = function(name) end,
    TriggerServerEventInternal = hostTriggerServerEventInternal,
    TriggerLatentServerEventInternal = function(name, payload, len, bps) hostTriggerServerEventInternal(name, payload, len) end,
    TriggerEventInternal = hostTriggerEventInternal,
    SendNuiMessage = function(s) nuiInbox[#nuiInbox + 1] = s end,
    RegisterNuiCallback = function() end,
    GetNumPlayerIndices = T(1),
}

local function nativeDefault(name)
    if defaults[name] then return defaults[name] end
    if name:match('^GetIs') or name:match('^GetUsing') or name:match('^GetIsTaskActive') then return T(false) end
    if name:match('^Is') or name:match('^Does') or name:match('^Has') or name:match('^Can')
        or name:match('^NetworkIs') or name:match('^NetworkHas') or name:match('^NetworkDoes')
        or name:match('^Was')
    then
        return T(false)
    end
    if name:match('^Get') or name:match('^NetworkGet') then return T(0) end
    return function() return nil end
end

-- natives the client may resolve: quoted CamelCase names + called identifiers
local clientSource = readFile(CLIENT_PATH)
local knownNative = {}
for name in clientSource:gmatch("'([A-Z][A-Za-z0-9_]+)'") do knownNative[name] = true end
for name in clientSource:gmatch('"([A-Z][A-Za-z0-9_]+)"') do knownNative[name] = true end
for name in clientSource:gmatch('([A-Z][A-Za-z0-9_]+)%(') do knownNative[name] = true end
for name in pairs(defaults) do knownNative[name] = true end
for _, deny in ipairs({ 'Wails', 'Citizen', 'Entity', 'Player', 'VERSION', 'LPH_OBFUSCATED', 'GlobalState',
    'LocalPlayer', 'Native', 'Report', 'Transport', 'Functions', 'DetectionConfig', 'IsEnabled', 'Trusted',
    'H', 'S', 'V', 'FC', 'IC', 'CL', 'P' }) do
    knownNative[deny] = nil
end
for name in pairs(knownNative) do
    if name:match('^LPH_') or name:match('^Wails') then knownNative[name] = nil end
end

-- real hashes for the raw cross-check
for name, hash in clientSource:gmatch("name = '([A-Za-z0-9_]+)', hash = (0x%x+)") do
    nativeHashToName[math.tointeger(tonumber(hash)) or tonumber(hash)] = name
    nativeNameToHash[name] = tonumber(hash)
end
for name, hash in clientSource:gmatch("catalogNative%('([A-Za-z0-9_]+)', '[^']*', '[^']*', (0x%x+)") do
    nativeHashToName[tonumber(hash)] = name
    nativeNameToHash[name] = tonumber(hash)
end

local pseudoHash = 0x10000
local function hashFor(name)
    local h = nativeNameToHash[name]
    if h then return h end
    pseudoHash = pseudoHash + 1
    nativeNameToHash[name] = pseudoHash
    nativeHashToName[pseudoHash] = name
    return pseudoHash
end

local TRACE_NATIVES = os.getenv('BENCH_TRACE_NATIVES') and assert(io.open(os.getenv('BENCH_TRACE_NATIVES'), 'wb')) or nil
local function invokeByName(name, ...)
    local impl = nativeImpl[name]
    if not impl then
        impl = nativeDefault(name)
        nativeImpl[name] = impl
    end
    nativeCalls[name] = (nativeCalls[name] or 0) + 1
    if TRACE_NATIVES then
        local top = frames[#frames]
        local parts = { top and top.label or '-', name }
        for i = 1, select('#', ...) do
            local v = select(i, ...)
            local kind = type(v)
            if kind == 'number' then parts[#parts + 1] = string.format('%.6g', v)
            elseif kind == 'string' and #v > 80 then
                -- JSON key order differs per process (string hash seed); length plus byte sum does not
                local sum = 0
                for byteIndex = 1, #v do sum = sum + v:byte(byteIndex) end
                parts[#parts + 1] = 'str(' .. #v .. ',' .. sum .. ')'
            elseif kind == 'string' or kind == 'boolean' or kind == 'nil' then parts[#parts + 1] = tostring(v)
            elseif kind == 'table' and rawget(v, 'x') ~= nil then
                parts[#parts + 1] = string.format('v(%.4g,%.4g,%.4g)', v.x, v.y or 0, v.z or 0)
            else parts[#parts + 1] = kind end
        end
        TRACE_NATIVES:write(table.concat(parts, '|'), '\n')
    end
    if BURST_NATIVE ~= nil and name == BURST_NATIVE and measuring then
        if burstLastAt == nil or nowMs - burstLastAt > 300 then
            burstStarts[#burstStarts + 1] = nowMs
            burstCalls[#burstStarts] = 0
        end
        burstLastAt = nowMs
        burstCalls[#burstStarts] = burstCalls[#burstStarts] + 1
        -- Who asked: the three nearest Lua frames, so a native read from a lane and one from the
        -- native() wrapper do not collapse into one line.
        local parts = {}
        for level = 2, 14 do
            local info = realDebugLib.getinfo(level, 'Sl')
            if info and info.short_src and info.short_src:find('client.lua') then
                parts[#parts + 1] = (info.short_src:gsub('^.*[/\\]', '')) .. ':' .. tostring(info.currentline)
            end
        end
        local who = table.concat(parts, ' < ')
        burstCallers[who] = (burstCallers[who] or 0) + 1
    end
    local f = frames[#frames]
    if f then
        statFor(f.label).natives = statFor(f.label).natives + 1
        -- Only inside the measured window: the figure is printed per second of that window, and the
        -- warmup (30s, with boot and admission) would inflate every rate by the ratio of the two.
        if NATIVES_BY_THREAD and measuring then
            local key = f.label .. ' ' .. name
            nativesByThread[key] = (nativesByThread[key] or 0) + 1
        end
    end
    return impl(...)
end

local function hostLoadNative(name)
    if not knownNative[name] then return nil end
    local h = hashFor(name)
    return string.format('Global.%s = function(...) return _in(%d, ...) end', name, h)
end

-- --------------------------------------------------------------------------------------------
-- Build the runtime globals
local G = _G
G.msgpack = msgpack
G.json = {
    encode = wrapC(hostTimed(json.encode)),
    decode = wrapC(hostTimed(json.decode)),
    setoption = json.setoption,
    _VERSION = json._VERSION,
}
G.vector3 = wrapC(vector3)
G.vec3 = G.vector3
G.vector2 = wrapC(function(x, y) return vector3(x, y, 0.0) end)
G.quat = wrapC(function() return {} end)

local Citizen = {}
G.Citizen = Citizen
-- Cfx's result markers are opaque values; C closures stand in for them and are stripped before
-- a native implementation sees its arguments.
local markerI = wrapC(function() end)
local markerF = wrapC(function() end)
local markerV = wrapC(function() end)
local markerS = wrapC(function() end)
local markerR = wrapC(function() end)
local markerL = wrapC(function() end)
local markerO = wrapC(function() end)
local isMarker = { [markerI] = true, [markerF] = true, [markerV] = true, [markerS] = true, [markerR] = true, [markerL] = true, [markerO] = true }

local hostInvokeNative = (function()
    return function(hash, ...)
        local args = table.pack(...)
        local n = args.n
        while n > 0 and isMarker[args[n]] do n = n - 1 end
        local name = nativeHashToName[hash]
        if not name then
            unknownNatives[hash] = (unknownNatives[hash] or 0) + 1
            return nil
        end
        return invokeByName(name, table.unpack(args, 1, n))
    end
end)()

Citizen.InvokeNative = wrapC(hostTimed(function(...) return hostInvokeNative(...) end))
Citizen.InvokeNative2 = wrapC(function() return nil end)
Citizen.GetNative = wrapC(function() return nil end)
Citizen.LoadNative = wrapC(hostLoadNative)
Citizen.PointerValueInt = wrapC(function() return markerI end)
Citizen.PointerValueFloat = wrapC(function() return markerF end)
Citizen.PointerValueVector = wrapC(function() return markerV end)
Citizen.PointerValueIntInitialized = wrapC(function() return markerI end)
Citizen.PointerValueFloatInitialized = wrapC(function() return markerF end)
Citizen.ReturnResultAnyway = wrapC(function() return markerR end)
Citizen.ResultAsInteger = wrapC(function() return markerI end)
Citizen.ResultAsFloat = wrapC(function() return markerF end)
Citizen.ResultAsLong = wrapC(function() return markerL end)
Citizen.ResultAsString = wrapC(function() return markerS end)
Citizen.ResultAsVector = wrapC(function() return markerV end)
Citizen.ResultAsObject2 = wrapC(function() return markerO end)
Citizen.ResultAsObject = Citizen.ResultAsObject2
Citizen.CreateThread = wrapC(hostCreateThread)
Citizen.CreateThreadNow = wrapC(hostCreateThreadNow)
Citizen.Wait = fxc.yield
Citizen.SetTimeout = wrapC(hostSetTimeout)
Citizen.ClearTimeout = wrapC(function() end)
Citizen.Trace = wrapC(function(s) if VERBOSE then io.stderr:write('[trace] ' .. tostring(s)) end end)
Citizen.SubmitBoundaryStart = wrapC(function() end)
Citizen.SubmitBoundaryEnd = wrapC(function() end)
Citizen.AwaitSentinel = wrapC(function() return AwaitSentinel end)
Citizen.SetBoundaryRoutine = wrapC(function(f) boundaryRoutine = f end)
Citizen.SetEventRoutine = wrapC(function(f) eventRoutine = f end)
Citizen.SetStackTraceRoutine = wrapC(function(f) stackTraceRoutine = f end)
Citizen.SetCallRefRoutine = wrapC(function(f) callRefRoutine = f end)
Citizen.SetDeleteRefRoutine = wrapC(function(f) deleteRefRoutine = f end)
Citizen.SetDuplicateRefRoutine = wrapC(function(f) duplicateRefRoutine = f end)
Citizen.CanonicalizeRef = wrapC(function(i) return 'Wails:' .. tostring(i) end)
Citizen.InvokeFunctionReference = wrapC(function() return msgpack.pack({}) end)
Citizen.DuplicateFunctionReference = wrapC(function(r) return r end)
Citizen.DeleteFunctionReference = wrapC(function() end)
Citizen.Graph = wrapC(function() end)
Citizen.SetTickRoutine = wrapC(function() end)
Citizen.GetFunctionReference = nil

-- Lua stock debug lib on FiveM: getinfo/getmetatable/getupvalue/setmetatable/traceback only;
-- and debug.getmetatable == getmetatable (LuaGLM honours __metatable)
local realDebug = debug
local fxDebug = {
    getinfo = realDebug.getinfo,
    getmetatable = getmetatable,
    getupvalue = realDebug.getupvalue,
    setmetatable = realDebug.setmetatable,
    traceback = realDebug.traceback,
    getlocal = realDebug.getlocal,
}
-- we still need our own timing via real debug; keep a private ref
local realGetinfo = realDebug.getinfo
G.debug = fxDebug

-- io/os: FiveM client exposes os partially; keep os.time/clock/date
G.io = nil
G.package = nil
G.require = nil
G.dofile = nil
G.loadfile = nil

-- --------------------------------------------------------------------------------------------
-- Load runtime system files
local function loadSystem(path, name, env)
    local src = readFile(SYSTEM_DIR .. path)
    src = src:gsub('`([%w_]+)`', function(n) return tostring(joaat(n)) end)
    local chunk = assert(load(src, '@citizen:/scripting/lua/' .. name, 't', env or G))
    return chunk
end

loadSystem('natives_loader.lua', 'natives_loader.lua')()
local deferredChunk = loadSystem('deferred.lua', 'deferred.lua')
deferredChunk()
loadSystem('scheduler.lua', 'scheduler.lua')()

-- --------------------------------------------------------------------------------------------
-- Server/NUI emulation
local S = {
    token = nil,
    transport = nil,
    browserCapability = string.rep('ab', 32),
    initSent = false,
    admitted = false,
    heartbeats = 0,
    liveStates = 0,
    counts = {},
}

local function hex(n)
    local t = {}
    for i = 1, n do t[i] = string.format('%x', math.random(0, 15)) end
    return table.concat(t)
end

local function heartbeatKeyBatchJson(n)
    local keys = {}
    for i = 1, n do keys[i] = hex(64) end
    return json.encode(keys)
end

-- detection config: every key in the panel catalog -> true/false per profile
local function buildConfig()
    local cfg = {}
    local catalog = readFile(DATA_DIR .. 'detection-keys.txt')
    for key in catalog:gmatch('[%w_]+') do
        cfg[key] = (PROFILE == 'all')
    end
    for _, k in ipairs({ 'VehicleWhitelist', 'PedWhitelist', 'PedBlacklist', 'ObjectWhitelist', 'ParticleWhitelist' }) do
        cfg[k] = false
    end
    return cfg
end

local function nuiTrigger(callbackType, body)
    body = body or {}
    body.browserCapability = body.browserCapability or S.browserCapability
    local responded = nil
    local cb = function(r) responded = r end
    local token = msgpack.pack_args(body, cb)
    dispatchEvent('__cfx_nui:' .. callbackType, token, 'nui')
    return responded
end

local controlSeq = 0
local controlStore = {}
local function sendControl(messageType, payload)
    if not S.transport then return end
    controlSeq = controlSeq + 1
    local frameKey = 'frame-' .. controlSeq
    controlStore[frameKey] = { messageType = messageType, payload = payload }
    local laneIndex = (controlSeq % 3) + 1
    triggerNet(S.transport.s2cLanes[laneIndex], frameKey)
end

local function processNui()
    local inbox = nuiInbox
    nuiInbox = {}
    for _, raw in ipairs(inbox) do
        local msg = json.decode(raw)
        if type(msg) == 'table' then
            local t = msg.type
            S.counts['nui:' .. tostring(t)] = (S.counts['nui:' .. tostring(t)] or 0) + 1
            if t == 'secure_transport_capability_challenge' then
                S.browserCapability = msg.browserCapability
                nuiTrigger('secure_transport_browser_confirm', { challenge = msg.data and msg.data.challenge, browserCapability = msg.browserCapability })
            elseif t == 'secure_transport_init' then
                nuiTrigger('secure_transport_ready', { sessionId = S.transport.sessionId, epoch = S.transport.epoch, browserCapability = msg.browserCapability })
            elseif t == 'secure_transport_send' then
                local d = msg.data or msg
                local kind = d.messageType
                S.activeCapability = msg.browserCapability or d.browserCapability or S.activeCapability
                S.counts['c2s:' .. tostring(kind)] = (S.counts['c2s:' .. tostring(kind)] or 0) + 1
                if kind == 'live_state' then S.liveStates = S.liveStates + 1 end
                if kind == 'routing_secret_ack' then S.routingAck = d.payload and d.payload.secret end
                if kind == 'detection_report' then
                    if VERBOSE then io.stderr:write('[report] ' .. json.encode(d.payload or {}) .. '\n') end
                    S.pendingAcks = S.pendingAcks or {}
                    S.pendingAcks[#S.pendingAcks + 1] = d.payload and d.payload.reportId
                end
                nuiTrigger('secure_transport_packet', {
                    sessionId = S.transport.sessionId,
                    eventName = S.transport.c2sLanes[((d.lane or 1) - 1) % 3 + 1],
                    frameJson = string.rep('x', 400),
                    delivery = d.delivery == 'latent' and 'latent' or 'reliable',
                })
            elseif t == 'secure_transport_control' then
                local d = msg.data or msg
                local entry = controlStore[d.frameJson]
                controlStore[d.frameJson] = nil
                if entry then
                    local r = nuiTrigger('secure_transport_control', {
                        sessionId = S.transport.sessionId,
                        lane = d.lane,
                        messageType = entry.messageType,
                        payload = entry.payload,
                    })
                    if VERBOSE and r and r.success == false then io.stderr:write('[control rejected] ' .. entry.messageType .. ' ' .. tostring(r.error) .. '\n') end
                end
            elseif t == 'secure_transport_liveness_challenge' then
                nuiTrigger('secure_transport_liveness_confirm', { nonce = msg.data and msg.data.nonce })
            elseif t == 'webrtc_capability_challenge' then
                nuiTrigger('webrtc_browser_confirm', {
                    challenge = msg.data and msg.data.challenge, browserCapability = msg.browserCapability,
                })
            end
        end
    end
end

local function sendInit()
    S.token = hex(32)
    S.transport = {
        protocolVersion = 2,
        sessionId = hex(32),
        epoch = 1,
        secretBase64 = string.rep('A', 43) .. '=',
        c2sIvPrefixBase64 = 'AAAAAA==',
        s2cIvPrefixBase64 = 'AAAAAA==',
        c2sStartSequence = '1',
        s2cStartSequence = '1',
        c2sLanes = { hex(32), hex(48), hex(64) },
        s2cLanes = { hex(32), hex(48), hex(64) },
    }
    local legacy = dofile(DATA_DIR .. 'legacy-policy.lua')(PROFILE)
    -- The last field of wails:init is the routing field (server.lua routingEnvelope): a secret, and in
    -- private routing the real event seed. client.lua must accept it and acknowledge it after
    -- transport_ready, or every join would be wrong on a real server.
    S.routingEnvelope = { secret = string.format('%032x', 0xA11CE) }
    if os.getenv('BENCH_DECOY') == '1' then S.routingEnvelope.seed = string.rep('5e', 32) end
    triggerNet('wails:init', S.token, buildConfig(), json.encode(S.transport), heartbeatKeyBatchJson(320),
        false, 1, 1, 0, false, legacy, os.getenv('BENCH_DEVMODE') == '1', S.routingEnvelope)
    S.initSent = true
    S.browserReadyPending = true
end

local function processServer()
    local inbox = serverInbox
    serverInbox = {}
    for _, ev in ipairs(inbox) do
        local name = ev.name
        S.counts['tse:' .. (#name > 30 and 'lane' or name)] = (S.counts['tse:' .. (#name > 30 and 'lane' or name)] or 0) + 1
        if name == 'wails:requestInit' then
            if not S.initSent then sendInit() end
        elseif name == 'machmaldieseseinedingoderso' then
            S.heartbeats = S.heartbeats + 1
            -- After the v9 prefix, field 8 is the latched tamper count and field 9 the first reason. A clean
            -- client must never latch one; surface it loudly instead of letting a bench run that
            -- measured a broken fence look like a win.
            local plaintext = ev.args and ev.args[1]
            if type(plaintext) == 'string' then
                local fields = {}
                for field in (plaintext .. '|'):gmatch('([^|]*)|') do fields[#fields + 1] = field end
                if fields[8] and fields[8] ~= '0' then
                    io.stderr:write('[server] heartbeat tamper count=' .. fields[8] .. ' reason=' .. tostring(fields[9]) .. '\n')
                    S.tamperHeartbeats = (S.tamperHeartbeats or 0) + 1
                end
            end
        elseif name == 'wails:bootstrapCompromised' or name == 'wails:nativeTampered' or name == 'wails:transportInitFailed'
            or name == 'wails:clientProtocolFailure' or name == 'wails:scriptError'
        then
            local a = ev.args or {}
            io.stderr:write('[server] ' .. name .. ' ' .. tostring(a[1]) .. ' ' .. tostring(a[2]) .. ' ' .. tostring(a[3]) .. '\n')
        end
    end
    if S.pendingAcks then
        local acks = S.pendingAcks
        S.pendingAcks = nil
        for _, id in ipairs(acks) do triggerNet('wails:detection-report:ack', S.token, id) end
    end
    if S.browserReadyPending then
        S.browserReadyPending = false
        local r = nuiTrigger('secure_transport_browser_ready', {})
        if VERBOSE then io.stderr:write('[nui] browser_ready -> ' .. json.encode(r or {}) .. '\n') end
    end
    -- The harness never receives secure_transport_init, so the page's transport_ready is driven here with
    -- the real capability from the challenge. client.lua answers it with transport_ready and, when the
    -- init carried a routing field, the routing_secret_ack.
    if S.initSent and S.activeCapability and not S.transportReadyTried then
        S.transportReadyTried = true
        S.transportReadyResult = nuiTrigger('secure_transport_ready', {
            sessionId = S.transport.sessionId, epoch = S.transport.epoch, browserCapability = S.activeCapability,
        })
    end
    -- The page's second handshake (WebRTC/NUI capability). Without it webrtcBrowserCapability stays nil and
    -- the internalCheat worker never leaves its blocked state, which would hide its real idle cost.
    if S.transportReadyTried and not S.webrtcReadyTried then
        S.webrtcReadyTried = true
        S.webrtcReadyResult = nuiTrigger('webrtc_browser_ready', { browserCapability = hex(64) })
    end
    if S.initSent and not S.readySent and S.heartbeats >= 3 then
        S.readySent = true
        triggerNet('wails:heartbeat:ready', S.token, 3)
    end
    if S.initSent and not S.admitted and S.heartbeats >= 3 and S.liveStates >= 4 then
        S.admitted = true
        sendControl('session_gate', { phase = 'admitted', admitted = true })
        triggerNet('wails:resource-catalog:update', S.token, resourceList)
        if VERBOSE then io.stderr:write('[server] admitted at t=' .. (nowMs - 1000000) .. '\n') end
    end
end

-- --------------------------------------------------------------------------------------------
-- Load and run client.lua
local lphRanges = { novirt = {}, jit = {} }
-- Luraph v15 function attributes: `function(...) LPH_ATTRIBUTES(VM(NONE)) ... end`. VM(NONE) and
-- PRESET(FAST) evaluate to the class; LPH_ATTRIBUTES runs as the function's first statement and records
-- the caller's line range (once). The few instructions of these calls are harness code, not Wails cost.
local lphSeen = {}
local function lphAttributes(kind)
    if kind ~= 'novirt' and kind ~= 'jit' then return end
    local info = realDebugLib.getinfo(2, 'S')
    if info and info.short_src and info.short_src:find('client.lua') then
        local key = kind .. ':' .. info.linedefined .. ':' .. info.lastlinedefined
        if not lphSeen[key] then
            lphSeen[key] = true
            lphRanges[kind][#lphRanges[kind] + 1] = { info.linedefined, info.lastlinedefined }
        end
    end
end
if os.getenv('BENCH_DEV') ~= '1' then
    G.LPH_OBFUSCATED = true
    G.LPH_ATTRIBUTES = lphAttributes
    G.VM = function() return 'novirt' end
    G.PRESET = function() return 'jit' end
    G.ERROR_HANDLING = function() end
    G.NONE = false
    G.FAST = false
end
local clientChunk, err = load(clientSource, '@Wails/stuff/client/client.lua', 't', G)
if not clientChunk then error(err) end

local bootFrame = beginFrame('boot')
local co = coroutine.create(clientChunk)
local bootEntry = { co = co, wake = nowMs, label = 'boot' }
threadByCo[co] = bootEntry
local okBoot, bootErr = coroutine.resume(co)
endFrame(bootFrame)
if not okBoot then
    io.stderr:write('BOOT ERROR: ' .. tostring(bootErr) .. '\n' .. debug.traceback(co) .. '\n')
end

-- resource start events
triggerLocal('onClientResourceStart', nil, 'Wails')

-- main loop
local FRAME_MS = 16
local endAt = nowMs + SIM_SECONDS * 1000
local warmupEnd = nowMs + 30000
local measuredFrom = nil
local snapshot = nil
while nowMs < endAt do
    nowMs = nowMs + FRAME_MS
    frameCount = frameCount + 1
    if not measuredFrom and nowMs >= warmupEnd then
        measuredFrom = nowMs
        measuring = true
        snapshot = {}
        for k, v in pairs(stats) do snapshot[k] = { self = v.self, resumes = v.resumes, natives = v.natives, host = v.host }; v.maxInstr = 0 end
    end
    local frameBefore, frameFuncBefore = nil, nil
    if measuring and HOOK_EVERY > 0 then
        frameBefore = {}
        for k, v in pairs(instrByThread) do frameBefore[k] = v end
        frameFuncBefore = {}
        for k, v in pairs(instrByFuncThread) do frameFuncBefore[k] = v end
    end
    local i = 1
    local runnable = {}
    for _, t in ipairs(threads) do
        if not t.dead and not t.parked and t.wake <= nowMs then runnable[#runnable + 1] = t end
    end
    for _, t in ipairs(runnable) do
        if not t.dead then resumeThread(t) end
    end
    -- compact
    local alive = {}
    for _, t in ipairs(threads) do if not t.dead then alive[#alive + 1] = t end end
    threads = alive
    processServer()
    processNui()
    processServer()
    if frameBefore then
        local total, parts = 0, {}
        for k, v in pairs(instrByThread) do
            local d = v - (frameBefore[k] or 0)
            if d > 0 then total = total + d; parts[#parts + 1] = { k, d } end
        end
        table.sort(parts, function(a, b) return a[2] > b[2] end)
        if total >= tonumber(os.getenv('BENCH_SPIKE') or '1e12') then
            local fns = {}
            for k, v in pairs(instrByFuncThread) do
                local d = v - (frameFuncBefore[k] or 0)
                if d > 0 then fns[#fns + 1] = { k, d } end
            end
            table.sort(fns, function(a, b) return a[2] > b[2] end)
            local line = {}
            for n = 1, math.min(8, #fns) do line[#line + 1] = fns[n][1] .. '=' .. fns[n][2] end
            print(string.format('  spike %d instr: %s', total, table.concat(line, ' | ')))
        end
        local worst = benchWorstFrames
        if total > 0 and (#worst < 10 or total > worst[#worst].total) then
            local text = {}
            for n = 1, math.min(4, #parts) do text[#text + 1] = parts[n][1] .. '=' .. parts[n][2] end
            worst[#worst + 1] = { total = total, at = nowMs, text = table.concat(text, '  ') }
            table.sort(worst, function(a, b) return a.total > b.total end)
            if #worst > 10 then worst[#worst] = nil end
        end
    end
end

-- --------------------------------------------------------------------------------------------
-- report
local measuredSeconds = (nowMs - (measuredFrom or nowMs)) / 1000
local rows = {}
local totalSelf = 0
for label, v in pairs(stats) do
    local base = snapshot and snapshot[label] or { self = 0, resumes = 0, natives = 0, host = 0 }
    local self = v.self - base.self
    local resumes = v.resumes - base.resumes
    local natives = v.natives - base.natives
    if label ~= 'boot' then totalSelf = totalSelf + self end
    rows[#rows + 1] = { label = label, self = self, resumes = resumes, natives = natives, maxInstr = v.maxInstr }
end
table.sort(rows, function(a, b)
    if a.maxInstr ~= b.maxInstr then return a.maxInstr > b.maxInstr end
    return a.self > b.self
end)
print(string.format('measured %.1fs (after 30s warmup), admitted=%s, heartbeats=%d, liveStates=%d', measuredSeconds, tostring(S.admitted), S.heartbeats, S.liveStates))
print(string.format('routing field accepted and acknowledged: %s', tostring(S.routingAck == S.routingEnvelope.secret)))
if S.routingAck ~= S.routingEnvelope.secret or not S.admitted then
    io.stderr:write(string.format('INVALID RUN: routing ack=%s expected=%s admitted=%s\n', tostring(S.routingAck), tostring(S.routingEnvelope.secret), tostring(S.admitted)) .. '  transport_ready callback: ' .. json.encode(S.transportReadyResult or {}) .. string.char(10))
    for key, value in pairs(S.counts) do if (tostring(key):sub(1, 4) == 'c2s:' or tostring(key):sub(1, 4) == 'nui:') then io.stderr:write('  ' .. key .. ' = ' .. value .. string.char(10)) end end
    io.stdout:flush()
    os.exit(1)
end
print(string.format('%-46s %12s %10s %10s %14s', 'thread', 'self us/s', 'resumes/s', 'natives/s', 'max instr/resume'))
for _, r in ipairs(rows) do
    if (r.self > 0 or r.maxInstr > 0) and r.label ~= 'boot' then
        print(string.format('%-46s %12.1f %10.2f %10.1f %14d', r.label, r.self / 1000 / measuredSeconds, r.resumes / measuredSeconds, r.natives / measuredSeconds, r.maxInstr))
    end
end
local function lphClass(funcKey)
    local file, line = funcKey:match('^(.-):(%-?%d+)$')
    if not file or file ~= 'client.lua' then return 'host' end
    line = tonumber(line)
    for _, r in ipairs(lphRanges.novirt) do if line >= r[1] and line <= r[2] then return 'novirt' end end
    for _, r in ipairs(lphRanges.jit) do if line >= r[1] and line <= r[2] then return 'jit' end end
    return 'virt'
end
if HOOK_EVERY > 0 then
    local byThreadClass = {}
    local classTotals = { virt = 0, jit = 0, novirt = 0, host = 0 }
    for k, v in pairs(instrByFuncThread) do
        local thread, fn = k:match('^(.-) > (.*)$')
        local c = lphClass(fn)
        classTotals[c] = classTotals[c] + v
        local t = byThreadClass[thread] or { virt = 0, jit = 0, novirt = 0, host = 0 }
        byThreadClass[thread] = t
        t[c] = t[c] + v
    end
    print(string.format('CLASS instr/s: virt=%.0f jit=%.0f novirt=%.0f host=%.0f', classTotals.virt / measuredSeconds, classTotals.jit / measuredSeconds, classTotals.novirt / measuredSeconds, classTotals.host / measuredSeconds))
    local rowsC = {}
    for k, t in pairs(byThreadClass) do rowsC[#rowsC + 1] = { k, t } end
    table.sort(rowsC, function(a, b) return (a[2].virt + a[2].jit) > (b[2].virt + b[2].jit) end)
    print(string.format('  %-44s %10s %10s %10s', 'thread', 'virt/s', 'jit/s', 'novirt/s'))
    for _, r in ipairs(rowsC) do
        print(string.format('  %-44s %10.0f %10.0f %10.0f', r[1], r[2].virt / measuredSeconds, r[2].jit / measuredSeconds, r[2].novirt / measuredSeconds))
    end
    if os.getenv('BENCH_FCLASS') == '1' then
        local fr = {}
        for k, v in pairs(instrByFunc) do
            local c = lphClass(k)
            if c == 'virt' or c == 'jit' then fr[#fr + 1] = { k, v, c } end
        end
        table.sort(fr, function(a, b) return a[2] > b[2] end)
        for i = 1, math.min(60, #fr) do print(string.format('  vfn %-28s %-6s %10.0f/s', fr[i][1], fr[i][3], fr[i][2] / measuredSeconds)) end
    end
    local totalInstr = 0
    for _, v in pairs(instrByThread) do totalInstr = totalInstr + v end
    print(string.format('VM instructions: %.0f /s total', totalInstr / measuredSeconds))
    local tr = {}
    for k, v in pairs(instrByThread) do tr[#tr + 1] = { k, v } end
    table.sort(tr, function(a, b) return a[2] > b[2] end)
    for i = 1, #tr do print(string.format('  instr/s %-44s %10.0f  %5.1f%%', tr[i][1], tr[i][2] / measuredSeconds, 100 * tr[i][2] / totalInstr)) end
    local fr = {}
    for k, v in pairs(instrByFunc) do fr[#fr + 1] = { k, v } end
    table.sort(fr, function(a, b) return a[2] > b[2] end)
    print('top functions by VM instructions:')
    for i = 1, math.min(tonumber(os.getenv('BENCH_TOPF') or '60'), #fr) do print(string.format('  fn %-40s %10.0f/s  %5.1f%%', fr[i][1], fr[i][2] / measuredSeconds, 100 * fr[i][2] / totalInstr)) end
    if os.getenv('BENCH_FT') == '1' then
        local ft = {}
        for k, v in pairs(instrByFuncThread) do ft[#ft + 1] = { k, v } end
        table.sort(ft, function(a, b) return a[2] > b[2] end)
        for i = 1, math.min(120, #ft) do print(string.format('  ft %-80s %10.0f/s', ft[i][1], ft[i][2] / measuredSeconds)) end
    end
end
if CALL_TRACK then
    local totals = { virt = 0, jit = 0, novirt = 0, host = 0 }
    local rowsC = {}
    for k, v in pairs(callsByFunc) do
        local c = lphClass(k)
        totals[c] = totals[c] + v
        rowsC[#rowsC + 1] = { k, v, c }
    end
    print(string.format('CALLS /s: virt=%.0f jit=%.0f novirt=%.0f host=%.0f', totals.virt / measuredSeconds,
        totals.jit / measuredSeconds, totals.novirt / measuredSeconds, totals.host / measuredSeconds))
    table.sort(rowsC, function(a, b) return a[2] > b[2] end)
    for i = 1, math.min(tonumber(os.getenv('BENCH_TOPF') or '60'), #rowsC) do
        print(string.format('  calls %-34s %-6s %10.1f/s', rowsC[i][1], rowsC[i][3], rowsC[i][2] / measuredSeconds))
    end
end
do
    local lr = {}
    for k, v in pairs(instrByLine) do lr[#lr + 1] = { k, v } end
    table.sort(lr, function(a, b) return a[2] > b[2] end)
    for i = 1, math.min(tonumber(os.getenv('BENCH_LINETOP') or '60'), #lr) do print(string.format('  line %-20s %10.0f/s', lr[i][1], lr[i][2] / measuredSeconds)) end
end
if ALLOC_TRACK then
    local rows, total = {}, 0
    for k, v in pairs(allocByThread) do rows[#rows + 1] = { k, v }; total = total + v end
    table.sort(rows, function(a, b) return a[2] > b[2] end)
    print(string.format('ALLOCATION: %.1f KB/s total (collector stopped)', total / measuredSeconds))
    for i = 1, math.min(25, #rows) do print(string.format('  alloc %-44s %9.2f KB/s  %5.1f%%', rows[i][1], rows[i][2] / measuredSeconds, 100 * rows[i][2] / total)) end
    local frows, ftotal = {}, 0
    for k, v in pairs(allocByFunc) do frows[#frows + 1] = { k, v }; ftotal = ftotal + v end
    table.sort(frows, function(a, b) return a[2] > b[2] end)
    for i = 1, math.min(tonumber(os.getenv('BENCH_ALLOCTOP') or '45'), #frows) do print(string.format('  allocfn %-34s %9.2f KB/s  %5.1f%%', frows[i][1], frows[i][2] / measuredSeconds, 100 * frows[i][2] / math.max(ftotal, 1))) end
end
for _, w in ipairs(benchWorstFrames) do print(string.format('  worst frame %8d instr  t=%d  %s', w.total, w.at, w.text)) end
print(string.format('TOTAL self: %.1f us/s  (%.4f ms/frame @60fps)', totalSelf / 1000 / measuredSeconds, totalSelf / 1e6 / measuredSeconds / 60))
local bootStat = stats.boot
if bootStat then print(string.format('boot: %.1f ms', bootStat.self / 1e6)) end
if os.getenv('BENCH_DEVMODE') == '1' then
    local parts = {}
    for kind, count in pairs(BENCH_DIAG or {}) do parts[#parts + 1] = kind .. '=' .. count end
    table.sort(parts)
    print(string.format('devmode: %d profiler scopes, diag markers %s', BENCH_SCOPES or 0, table.concat(parts, ' ')))
end
if TRACE_NATIVES then TRACE_NATIVES:close() end
if os.getenv('BENCH_COUNTS') == '1' then
    local keys = {}
    for k in pairs(S.counts) do keys[#keys + 1] = k end
    table.sort(keys)
    for _, k in ipairs(keys) do print('  count', k, S.counts[k]) end
    local nk = {}
    for k, v in pairs(nativeCalls) do nk[#nk + 1] = { k, v } end
    table.sort(nk, function(a, b) return a[2] > b[2] end)
    for i = 1, math.min(40, #nk) do print('  native', nk[i][1], nk[i][2]) end
    if BURST_NATIVE and #burstStarts > 0 then
        local callSum = 0
        for i = 1, #burstStarts do callSum = callSum + burstCalls[i] end
        local period = #burstStarts > 1 and (burstStarts[#burstStarts] - burstStarts[1]) / (#burstStarts - 1) or 0
        local callerRows = {}
        for k, v in pairs(burstCallers) do callerRows[#callerRows + 1] = { k, v } end
        table.sort(callerRows, function(a, b) return a[2] > b[2] end)
        for i = 1, math.min(6, #callerRows) do print(string.format('  burst-caller %6d  %s', callerRows[i][2], callerRows[i][1])) end
        print(string.format('  bursts %s: %d bursts, mean period %.0f ms, %.1f calls per burst', BURST_NATIVE, #burstStarts, period, callSum / #burstStarts))
    end
    if NATIVES_BY_THREAD then
        local tk = {}
        for k, v in pairs(nativesByThread) do tk[#tk + 1] = { k, v } end
        table.sort(tk, function(a, b) return a[2] > b[2] end)
        for i = 1, math.min(tonumber(os.getenv('BENCH_NATIVETOP') or '70'), #tk) do print(string.format('  tnative %-60s %8.1f/s', tk[i][1], tk[i][2] / measuredSeconds)) end
    end
end
