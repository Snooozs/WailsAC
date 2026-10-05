-- Wails server runtime bench harness (dev tooling, never shipped).
--
-- Boots the real server.lua inside an emulated FXServer Lua runtime - Cfx's own scheduler.lua,
-- natives_loader.lua and deferred.lua, host primitives as genuine C closures (fxc.c) - with a fake
-- ingress.js that serves every export server.lua calls (auth + policy snapshot, integrity VERIFIED,
-- heartbeat key batches, transport sessions, ban list, logs) and delivers results through
-- wails:internal:result like the real one. N simulated players connect through playerConnecting/
-- playerJoining, pass the admission and then send live_state, runtime-parity probes and
-- Poly1305-authenticated v9 heartbeats at the real cadence. It then attributes CPU time and VM
-- instructions per thread and per function, split into virtualized / LPH_JIT_MAX /
-- LPH_NO_VIRTUALIZE like bench:client.
--
-- The simulated client is a cooperative ghost, not client.lua: it reads the server's own expected
-- values (config fingerprint, heartbeat key, Poly1305 tag) through debug upvalues from the main
-- thread, which is not hooked, so none of that work is counted against the server. Everything the
-- server does with those messages runs in its own hooked coroutines and is counted.
--
-- The world: players spread over a few clusters, some standing, some walking or running, some
-- driving; parked vehicles, ambient peds and props so the pool scans (GetAllVehicles/GetAllPeds/
-- GetAllObjects) walk realistic sizes. Every replicated read is consistent with what the ghost
-- reports, so no lane should ever judge.
--
-- What it is not: an FXServer measurement. No combat, no entityCreating/weaponDamage/explosion
-- events, no Panel pushes after boot, no other resource calling Wails exports, no shared.lua/
-- shared.js instrumentation running in other resources, no Node/V8 runtime (ingress.js is a fake,
-- its real cost is not measured), no network latency beyond one frame, no evidence capture, no
-- WebRTC. Native calls are attributed to the host, not to Lua. Use it to compare two revisions of
-- server.lua, not to predict an absolute resmon value.
--
-- Any ban, kick, tamper finding or closed protection gate is printed to stderr and makes the run
-- invalid: a run that measured a broken admission is not a measurement.
--
-- Run it through `npm run bench:server` (scripts/bench-server-runtime.mjs). Environment:
-- BENCH_HOOK=<n> samples every n VM instructions, BENCH_FCLASS=1 lists virtualized functions,
-- BENCH_FT=1 thread x function, BENCH_LINES=<linedefined> line-level for those functions,
-- BENCH_COUNTS=1 message/native counts, BENCH_VERBOSE=1 server prints and protocol traces.
--
-- usage: lua harness.lua <server.lua> <seconds> <profile> <players> <policy.lua> <resource dir>
local io, dofile, os, require = io, dofile, os, require
local realPrint = print
local fxc = require("fxc")
local cpuns = fxc.cpuns
local wrapC = fxc.wrap

local SERVER_PATH = arg[1] or 'server.lua'
local SIM_SECONDS = tonumber(arg[2] or '60')
local PROFILE = arg[3] or 'all'
local PLAYER_COUNT = tonumber(arg[4] or '32')
local POLICY_PATH = arg[5]
local RESOURCE_DIR = (arg[6] or '.'):gsub('/?$', '/')
local VERBOSE = os.getenv('BENCH_VERBOSE') == '1'
local HERE = (arg[0]:match('^(.*)/') or '.') .. '/'
local SYSTEM_DIR = (os.getenv('BENCH_SYSTEM_DIR') or HERE):gsub('/?$', '/')
local WARMUP_MS = tonumber(os.getenv('BENCH_WARMUP_MS') or '45000')

local function readFile(path)
    local f = io.open(path, 'rb')
    if not f then return nil end
    local s = f:read('a')
    f:close()
    return s
end

-- server.lua draws its jittered intervals from math.random; a fixed seed makes two runs of the
-- same revision schedule the same work.
math.randomseed(20261004)

local function warn(msg) io.stderr:write(msg .. '\n') end
local function trace(msg) if VERBOSE then io.stderr:write(msg .. '\n') end end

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

local frames = {}
local stats = {}
local nativeCalls = {}
local function statFor(label)
    local s = stats[label]
    if not s then
        s = { self = 0, resumes = 0, natives = 0, host = 0 }
        stats[label] = s
    end
    return s
end

local function beginFrame(label)
    local f = { label = label, start = cpuns(), child = 0, host = 0 }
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
    local parent = frames[#frames]
    if parent then parent.child = parent.child + elapsed end
end

local function hostTimed(fn)
    return function(...)
        local f = frames[#frames]
        if not f then return fn(...) end
        local t0 = cpuns()
        local child0 = f.child
        local r = table.pack(fn(...))
        local el = cpuns() - t0 - (f.child - child0)
        f.host = f.host + el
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
-- json (small, sufficient; server.lua's json.encode/decode are the FXServer C functions, so they
-- are host-timed below)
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
            local mt = getmetatable(v)
            if mt and mt.__vector then
                buf[#buf + 1] = string.format('{"x":%.17g,"y":%.17g,"z":%.17g}', v.x, v.y, v.z)
                return
            end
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
-- vectors
local vecMt = { __vector = true }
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
-- threads / scheduler
local threads = {}
local currentThreadEntry = nil
local realDebugLib = debug

local function threadLabelFor(fn)
    local info = realDebugLib.getinfo(fn, 'S')
    if info and info.short_src then
        return (info.short_src:gsub('^.*/', '')) .. ':' .. tostring(info.linedefined)
    end
    return '?'
end

local HOOK_EVERY = tonumber(os.getenv('BENCH_HOOK') or '0')
local instrByThread = {}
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
-- from a private LCG so the math.random stream server.lua draws from is untouched.
local hookPhase = 0x2545F491
local function installHook(co, label)
    if HOOK_EVERY <= 0 then return end
    hookPhase = (hookPhase * 1103515245 + 12345) % 2147483648
    local hook
    hook = function()
        if measuring then
            instrByThread[label] = (instrByThread[label] or 0) + HOOK_EVERY
            local info = realGetinfoForHook(2, 'Sl')
            if info and LINE_TARGETS[info.linedefined] and info.short_src and info.short_src:find('server.lua') then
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
        realSethook(co, hook, '', HOOK_EVERY + 1)
    end
    realSethook(co, hook, '', hookPhase % HOOK_EVERY + 1)
end

local AwaitSentinel = setmetatable({}, { __name = 'AwaitSentinel' })

local resumeThread
resumeThread = function(entry, ...)
    local f = beginFrame(entry.label)
    local prev = currentThreadEntry
    currentThreadEntry = entry
    local ok, a = coroutine.resume(entry.co, ...)
    currentThreadEntry = prev
    endFrame(f)
    if not ok then
        warn('[thread error] ' .. entry.label .. ': ' .. tostring(a))
        if VERBOSE then warn(debug.traceback(entry.co)) end
        entry.dead = true
        return
    end
    if coroutine.status(entry.co) == 'dead' then
        entry.dead = true
        return
    end
    if a == AwaitSentinel then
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

local function hostCreateThread(fn)
    local entry = { co = coroutine.create(fn), wake = nowMs, label = threadLabelFor(fn) }
    installHook(entry.co, entry.label)
    threads[#threads + 1] = entry
end

local function hostCreateThreadNow(fn, name)
    local entry = { co = coroutine.create(fn), wake = nowMs, label = 'now:' .. threadLabelFor(fn) }
    if name and type(name) == 'string' then
        local ev = name:match('^event (%S+)')
        if ev then
            if #ev > 40 and ev:match('^%x+$') then ev = '<lane>' end
            entry.label = 'event:' .. ev
        end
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
    local entry = { co = coroutine.create(fn), wake = nowMs + (ms or 0), label = 'timeout:' .. threadLabelFor(fn) }
    installHook(entry.co, entry.label)
    threads[#threads + 1] = entry
    return #threads
end

-- --------------------------------------------------------------------------------------------
-- Events
local eventRoutine
local invokingResource = nil
local function dispatchEvent(eventName, payloadToken, source, invoking)
    if not eventRoutine then return end
    local previous = invokingResource
    invokingResource = invoking
    eventRoutine(eventName, payloadToken, source)
    invokingResource = previous
end
local function triggerFromNet(eventName, src, ...)
    dispatchEvent(eventName, msgpack.pack_args(...), 'net:' .. tostring(src), nil)
end
-- playerConnecting/playerJoining/playerDropped come from the server itself, not the network.
local function triggerFromServer(eventName, src, ...)
    dispatchEvent(eventName, msgpack.pack_args(...), 'internal-net:' .. tostring(src), nil)
end
-- ingress.js runs inside the Wails resource: its TriggerEvent calls arrive with Wails as the
-- invoking resource, exactly what isTrustedInternalEvent checks.
local function triggerInternal(eventName, ...)
    dispatchEvent(eventName, msgpack.pack_args(...), '', 'Wails')
end

-- loud failures: anything here invalidates the run
local incidents = {}
local function incident(kind, detail)
    incidents[#incidents + 1] = kind .. ': ' .. tostring(detail)
    warn('[' .. kind .. '] ' .. tostring(detail))
end

-- --------------------------------------------------------------------------------------------
-- World
local rng = { state = 0x2545F491 }
local function random()
    rng.state = (rng.state * 1103515245 + 12345) % 2147483648
    return rng.state / 2147483648
end
local function hex(n)
    local t = {}
    for i = 1, n do t[i] = string.format('%x', math.floor(random() * 16)) end
    return table.concat(t)
end
local function alnum(n)
    local chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
    local t = {}
    for i = 1, n do
        local k = math.floor(random() * #chars) + 1
        t[i] = chars:sub(k, k)
    end
    return table.concat(t)
end

local UNARMED = joaat('WEAPON_UNARMED')
local FREEMODE_M = joaat('mp_m_freemode_01')
local GROUND_Z = 30.0

local W = {
    players = {},          -- [id] = player
    connected = {},        -- ordered ids of joined players
    entities = {},         -- [handle] = entity
    byNetId = {},
    vehicles = {}, peds = {}, objects = {},
    routingBuckets = {},   -- [bucket] = { lockdown, population }
}
local CLUSTERS = {
    { x = 215.0, y = -810.0 }, { x = -1037.0, y = -2737.0 }, { x = 1855.0, y = 3683.0 },
    { x = -269.0, y = -955.0 }, { x = 440.0, y = -982.0 },
}
local nextNetId = 100
local function addEntity(kind, model, x, y, z, extra)
    nextNetId = nextNetId + 1
    local handle = nextNetId * 8 + (kind == 'vehicle' and 2 or kind == 'object' and 3 or 1)
    local e = {
        handle = handle, kind = kind, model = model, netId = nextNetId,
        x = x, y = y, z = z, vx = 0.0, vy = 0.0, vz = 0.0, heading = 0.0,
        health = kind == 'ped' and 200 or 1000, owner = 0, firstOwner = 0, popType = 5,
        bucket = 0, script = nil,
    }
    if extra then for k, v in pairs(extra) do e[k] = v end end
    W.entities[handle] = e
    W.byNetId[e.netId] = e
    if kind == 'vehicle' then W.vehicles[#W.vehicles + 1] = e
    elseif kind == 'ped' then W.peds[#W.peds + 1] = e
    else W.objects[#W.objects + 1] = e end
    return e
end

do
    local vehicleModels = { 'adder', 'sultan', 'blista', 'police', 'baller', 'faggio', 'bus', 'taxi', 'burrito', 'phantom' }
    local pedModels = { 'a_m_y_hipster_01', 'a_f_y_tourist_01', 'a_m_m_business_01', 's_m_y_cop_01', 'a_m_y_skater_01' }
    local objectModels = { 'prop_bench_01a', 'prop_bin_01a', 'prop_streetlight_01', 'prop_tree_pine_01', 'prop_barrier_work05' }
    for i = 1, 260 do
        local c = CLUSTERS[(i % #CLUSTERS) + 1]
        addEntity('vehicle', joaat(vehicleModels[(i % #vehicleModels) + 1]),
            c.x + (random() - 0.5) * 600, c.y + (random() - 0.5) * 600, GROUND_Z, { popType = 2, health = 1000 })
    end
    for i = 1, 180 do
        local c = CLUSTERS[(i % #CLUSTERS) + 1]
        addEntity('ped', joaat(pedModels[(i % #pedModels) + 1]),
            c.x + (random() - 0.5) * 600, c.y + (random() - 0.5) * 600, GROUND_Z, { popType = 4 })
    end
    for i = 1, 420 do
        local c = CLUSTERS[(i % #CLUSTERS) + 1]
        addEntity('object', joaat(objectModels[(i % #objectModels) + 1]),
            c.x + (random() - 0.5) * 600, c.y + (random() - 0.5) * 600, GROUND_Z, { popType = 6 })
    end
end

local MODES = { 'idle', 'walk', 'run', 'drive' }
local function createPlayer(id)
    local c = CLUSTERS[(id % #CLUSTERS) + 1]
    local mode
    local r = (id * 7) % 20
    if r < 9 then mode = 'idle' elseif r < 13 then mode = 'walk' elseif r < 16 then mode = 'run' else mode = 'drive' end
    local p = {
        id = id,
        name = 'Bench' .. id,
        mode = mode,
        cx = c.x + (random() - 0.5) * 200, cy = c.y + (random() - 0.5) * 200,
        radius = 20 + random() * 60,
        angle = random() * math.pi * 2,
        speed = mode == 'walk' and 1.4 or mode == 'run' and 5.0 or mode == 'drive' and 15.0 or 0.0,
        license = string.format('%040x', id),
        connectedAt = nil,
        joined = false,
        dropped = false,
        bucket = 0,
        camPitch = -8.0,
    }
    p.ped = addEntity('ped', FREEMODE_M, p.cx, p.cy, GROUND_Z, { popType = 7, player = id, owner = id, firstOwner = id })
    if mode == 'drive' then
        p.vehicle = addEntity('vehicle', joaat('sultan'), p.cx, p.cy, GROUND_Z,
            { popType = 7, owner = id, firstOwner = id, driver = p.ped, health = 1000 })
    end
    W.players[id] = p
    return p
end

local function updateWorld(dt)
    for _, id in ipairs(W.connected) do
        local p = W.players[id]
        if p and not p.dropped and p.speed > 0 then
            local angular = p.speed / p.radius
            p.angle = p.angle + angular * dt
            local x = p.cx + math.cos(p.angle) * p.radius
            local y = p.cy + math.sin(p.angle) * p.radius
            local vx = -math.sin(p.angle) * p.speed
            local vy = math.cos(p.angle) * p.speed
            local heading = (math.deg(math.atan(vy, vx)) - 90) % 360
            for _, e in ipairs({ p.ped, p.vehicle }) do
                if e then
                    e.x, e.y, e.z, e.vx, e.vy, e.vz, e.heading = x, y, GROUND_Z, vx, vy, 0.0, heading
                end
            end
        end
    end
end

local function camYaw(p)
    local e = p.vehicle or p.ped
    local yaw = e.heading
    if yaw > 180 then yaw = yaw - 360 end
    return yaw
end

-- --------------------------------------------------------------------------------------------
-- Resources (a large server: ~200 resources including a big streaming map)
local resourceList = { 'Wails', 'monitor', 'mapmanager', 'spawnmanager', 'sessionmanager', 'chat', 'baseevents',
    'hardcap', 'rconlog', 'es_extended', 'oxmysql', 'ox_lib', 'ox_inventory', 'esx_menu_default', 'pma-voice' }
for i = 1, 64 do resourceList[#resourceList + 1] = 'astralis_part' .. i end
for i = 1, 120 do resourceList[#resourceList + 1] = 'res_' .. i end
local resourceIndex = {}
for i, name in ipairs(resourceList) do resourceIndex[name] = i end

-- Wails' own manifest metadata, read from the real fxmanifest.lua
local wailsMetadata = {}
do
    local src = readFile(RESOURCE_DIR .. 'fxmanifest.lua') or ''
    local env = {}
    local function directive(name)
        return function(value)
            local list = wailsMetadata[name] or {}
            wailsMetadata[name] = list
            if type(value) == 'table' then
                for _, v in ipairs(value) do list[#list + 1] = v end
            else
                list[#list + 1] = value
            end
            return function() end
        end
    end
    setmetatable(env, { __index = function(_, k)
        local singular = k:gsub('s$', '')
        if k == 'files' or k == 'client_scripts' or k == 'server_scripts' or k == 'shared_scripts' or k == 'dependencies' then
            return directive(singular == 'dependencie' and 'dependency' or singular)
        end
        return directive(k)
    end })
    local chunk = load(src, '=fxmanifest', 't', env)
    if chunk then pcall(chunk) end
end

local resourceFileCache = {}
local function loadResourceFile(res, path)
    if res == 'Wails' then
        local key = path
        local cached = resourceFileCache[key]
        if cached == nil then
            cached = readFile(RESOURCE_DIR .. path) or false
            resourceFileCache[key] = cached
        end
        return cached or nil
    end
    if path == 'fxmanifest.lua' then return "fx_version 'cerulean'\ngame 'gta5'\n" end
    return nil
end

-- --------------------------------------------------------------------------------------------
-- Natives
local nativeImpl = {}
local nativeHashToName = {}
local nativeNameToHash = {}
local unknownNatives = {}
local T = function(v) return function() return v end end

local function ent(h) return W.entities[h] end
local function playerOf(src)
    src = tonumber(src)
    local p = src and W.players[src]
    if p and p.joined and not p.dropped then return p end
    return nil
end
local function playerAny(src)
    src = tonumber(src)
    return src and W.players[src]
end

local kvp = {}
local convars = { onesync_population = 'false', onesync = 'on', sv_filterRequestControl = '0',
    sv_enableNetworkedSounds = 'true', sv_enableNetworkedPhoneExplosions = 'true',
    sv_enableNetworkedScriptEntityStates = 'true', sv_hostname = 'Bench Server', sv_maxclients = '64' }

local function identifiersOf(p)
    return {
        'license:' .. p.license,
        'license2:' .. p.license:sub(1, 20) .. p.license:sub(1, 20),
        'steam:11000010' .. p.license:sub(1, 7),
        'discord:' .. tostring(100000000000000000 + p.id),
        'fivem:' .. tostring(1000 + p.id),
        'ip:10.0.0.' .. tostring(p.id),
    }
end
local function tokensOf(p)
    local t = {}
    for i = 1, 5 do t[i] = tostring(i) .. ':' .. p.license .. p.license:sub(1, 24) end
    return t
end

local dropPlayer -- defined with the ghosts below

local defaults = {
    GetGameTimer = function() return math.floor(nowMs) end,
    GetCurrentResourceName = T('Wails'),
    GetInvokingResource = function() return invokingResource end,
    IsDuplicityVersion = T(true),
    GetHashKey = function(s) return joaat(tostring(s)) end,
    GetConvar = function(name, def) local v = convars[name] if v == nil then return def end return v end,
    GetConvarInt = function(name, def) return tonumber(convars[name]) or def end,
    SetConvar = function(name, value) convars[name] = tostring(value) end,
    SetConvarReplicated = function(name, value) convars[name] = tostring(value) end,
    SetConvarServerInfo = function(name, value) convars[name] = tostring(value) end,
    ExecuteCommand = function(cmd)
        local name, value = tostring(cmd):match('^set%s+(%S+)%s+"?([^"]*)"?$')
        if name then convars[name] = value end
    end,
    IsPrincipalAceAllowed = function(principal) return principal == 'resource.Wails' end,
    IsAceAllowed = T(true), IsPlayerAceAllowed = T(false),
    GetResourceState = function(r) if resourceIndex[r] then return 'started' end return 'missing' end,
    GetNumResources = function() return #resourceList end,
    GetResourceByFindIndex = function(i) return resourceList[i + 1] end,
    GetResourcePath = function(r) return '/bench/resources/' .. tostring(r) end,
    GetNumResourceMetadata = function(res, key)
        if res == 'Wails' then
            if key == 'server_export' then return 0 end
            return #(wailsMetadata[key] or {})
        end
        return 0
    end,
    GetResourceMetadata = function(res, key, i)
        if res == 'Wails' then
            local list = wailsMetadata[key]
            return list and list[(i or 0) + 1] or nil
        end
        return nil
    end,
    LoadResourceFile = loadResourceFile,
    SaveResourceFile = function() return true end,
    GetResourceKvpString = function(k) return kvp[k] end,
    GetResourceKvpInt = function(k) return tonumber(kvp[k]) or 0 end,
    GetResourceKvpFloat = function(k) return tonumber(kvp[k]) or 0.0 end,
    SetResourceKvp = function(k, v) kvp[k] = v end,
    SetResourceKvpNoSync = function(k, v) kvp[k] = v end,
    SetResourceKvpInt = function(k, v) kvp[k] = v end,
    SetResourceKvpIntNoSync = function(k, v) kvp[k] = v end,
    DeleteResourceKvp = function(k) kvp[k] = nil end,
    DeleteResourceKvpNoSync = function(k) kvp[k] = nil end,
    FlushResourceKvp = function() end,
    StartFindKvp = T(-1), FindKvp = T(nil), EndFindKvp = T(nil),
    GetNumPlayerIndices = function() return #W.connected end,
    GetPlayerFromIndex = function(i) return tostring(W.connected[i + 1]) end,
    GetPlayerName = function(src) local p = playerAny(src) if p and not p.dropped then return p.name end return nil end,
    GetPlayerPing = function(src) return playerAny(src) and 40 or 0 end,
    GetPlayerLastMsg = T(15),
    GetPlayerEndpoint = function(src) local p = playerAny(src) return p and ('10.0.0.' .. p.id) or nil end,
    GetPlayerGuid = function(src) local p = playerAny(src) return p and p.license:sub(1, 16) or nil end,
    GetNumPlayerIdentifiers = function(src) local p = playerAny(src) return p and #identifiersOf(p) or 0 end,
    GetPlayerIdentifier = function(src, i) local p = playerAny(src) return p and identifiersOf(p)[i + 1] or nil end,
    GetPlayerIdentifierByType = function(src, kind)
        local p = playerAny(src)
        if not p then return nil end
        for _, id in ipairs(identifiersOf(p)) do
            if id:sub(1, #kind + 1) == kind .. ':' then return id end
        end
        return nil
    end,
    GetNumPlayerTokens = function(src) local p = playerAny(src) return p and #tokensOf(p) or 0 end,
    GetPlayerToken = function(src, i) local p = playerAny(src) return p and tokensOf(p)[i + 1] or nil end,
    GetPlayerPed = function(src) local p = playerAny(src) return p and not p.dropped and p.ped.handle or 0 end,
    GetPlayerRoutingBucket = function(src) local p = playerAny(src) return p and p.bucket or 0 end,
    SetPlayerRoutingBucket = function(src, bucket)
        local p = playerAny(src)
        if p then
            p.bucket = bucket
            p.ped.bucket = bucket
            if p.vehicle then p.vehicle.bucket = bucket end
        end
    end,
    GetEntityRoutingBucket = function(h) local e = ent(h) return e and e.bucket or 0 end,
    SetEntityRoutingBucket = function(h, b) local e = ent(h) if e then e.bucket = b end end,
    SetRoutingBucketEntityLockdownMode = function(b, m) W.routingBuckets[b] = W.routingBuckets[b] or {} W.routingBuckets[b].lockdown = m end,
    SetRoutingBucketPopulationEnabled = function(b, on) W.routingBuckets[b] = W.routingBuckets[b] or {} W.routingBuckets[b].population = on end,
    GetPlayerInvincible = T(false), IsPlayerUsingSuperJump = T(false),
    GetPlayerWeaponDamageModifier = T(1.0), GetPlayerMeleeWeaponDamageModifier = T(1.0),
    GetPlayerWeaponDefenseModifier = T(1.0), GetPlayerWeaponDefenseModifier_2 = T(1.0),
    GetPlayerMeleeWeaponDefenseModifier = T(1.0), GetPlayerVehicleDamageModifier = T(1.0),
    GetPlayerVehicleDefenseModifier = T(1.0),
    IsPlayerInFreeCamMode = T(false), IsPlayerEvadingWantedLevel = T(false),
    GetPlayerFocusPos = function(src) local p = playerOf(src) if not p then return vector3(0, 0, 0) end local e = p.ped return vector3(e.x, e.y, e.z) end,
    GetPlayerCameraRotation = function(src)
        local p = playerOf(src)
        if not p then return vector3(0, 0, 0) end
        return vector3(math.rad(p.camPitch + 90.0), 0.0, math.rad(camYaw(p)))
    end,
    IsPlayerFreeAiming = T(false), IsPlayerTargettingAnything = T(false), GetPlayerWantedLevel = T(0),
    GetPlayerTeam = T(-1), GetPlayerMaxHealth = T(200), GetPlayerMaxArmour = T(100),
    GetPlayerFakeWantedLevel = T(0), GetPlayerTimeInPursuit = T(-1), GetPlayerTimeInPursuit_2 = T(-1),
    GetPlayerFromStateBagName = function(name) return tonumber(tostring(name):match('^player:(%d+)$')) or 0 end,
    DoesPlayerExist = function(src) return playerOf(src) ~= nil end,
    DoesEntityExist = function(h) return ent(h) ~= nil end,
    GetEntityCoords = function(h) local e = ent(h) if not e then return vector3(0, 0, 0) end return vector3(e.x, e.y, e.z) end,
    GetEntityVelocity = function(h) local e = ent(h) if not e then return vector3(0, 0, 0) end return vector3(e.vx, e.vy, e.vz) end,
    GetEntitySpeed = function(h) local e = ent(h) if not e then return 0.0 end return math.sqrt(e.vx * e.vx + e.vy * e.vy + e.vz * e.vz) end,
    GetEntityHeading = function(h) local e = ent(h) return e and e.heading or 0.0 end,
    GetEntityRotation = function(h) local e = ent(h) return vector3(0.0, 0.0, e and e.heading or 0.0) end,
    GetEntityRotationVelocity = function() return vector3(0, 0, 0) end,
    GetEntityHealth = function(h) local e = ent(h) return e and e.health or 0 end,
    GetEntityMaxHealth = function(h) local e = ent(h) return e and (e.kind == 'ped' and 200 or 1000) or 0 end,
    GetPedArmour = T(0), GetPedMaxHealth = T(200),
    GetEntityModel = function(h) local e = ent(h) return e and e.model or 0 end,
    GetEntityType = function(h) local e = ent(h) if not e then return 0 end return e.kind == 'ped' and 1 or e.kind == 'vehicle' and 2 or 3 end,
    GetEntityPopulationType = function(h) local e = ent(h) return e and e.popType or 0 end,
    GetEntityScript = function(h) local e = ent(h) return e and e.script or nil end,
    GetEntityAttachedTo = T(0), IsEntityAttached = T(false), IsEntityAttachedToAnyPed = T(false),
    IsEntityVisible = function(h) return ent(h) ~= nil end,
    IsEntityPositionFrozen = T(false), GetEntityCollisionDisabled = T(false),
    GetEntityOrphanMode = T(0), GetEntityRemoteSyncedScenesAllowed = T(false),
    HasEntityBeenMarkedAsNoLongerNeeded = function(h) local e = ent(h) return e ~= nil and e.popType == 5 end,
    NetworkGetEntityOwner = function(h) local e = ent(h) return e and e.owner or -1 end,
    NetworkGetFirstEntityOwner = function(h) local e = ent(h) return e and e.firstOwner or -1 end,
    NetworkGetNetworkIdFromEntity = function(h) local e = ent(h) return e and e.netId or 0 end,
    NetworkGetEntityFromNetworkId = function(n) local e = W.byNetId[n] return e and e.handle or 0 end,
    NetworkGetEntityIsNetworked = function(h) return ent(h) ~= nil end,
    GetAllVehicles = function() local t = {} for i, e in ipairs(W.vehicles) do t[i] = e.handle end return t end,
    GetAllPeds = function() local t = {} for i, e in ipairs(W.peds) do t[i] = e.handle end return t end,
    GetAllObjects = function() local t = {} for i, e in ipairs(W.objects) do t[i] = e.handle end return t end,
    GetGamePool = function(pool)
        local list = pool == 'CVehicle' and W.vehicles or pool == 'CPed' and W.peds or W.objects
        local t = {} for i, e in ipairs(list) do t[i] = e.handle end return t
    end,
    GetVehiclePedIsIn = function(h)
        local e = ent(h)
        if not e or not e.player then return 0 end
        local p = W.players[e.player]
        return p and p.vehicle and p.vehicle.handle or 0
    end,
    GetVehiclePedIsUsing = function(h)
        local e = ent(h)
        if not e or not e.player then return 0 end
        local p = W.players[e.player]
        return p and p.vehicle and p.vehicle.handle or 0
    end,
    IsPedInAnyVehicle = function(h) local e = ent(h) local p = e and e.player and W.players[e.player] return p ~= nil and p.vehicle ~= nil end,
    GetPedInVehicleSeat = function(v, seat)
        local e = ent(v)
        if e and e.driver and seat == -1 then return e.driver end
        return 0
    end,
    GetLastPedInVehicleSeat = function(v, seat) local e = ent(v) if e and e.driver and seat == -1 then return e.driver end return 0 end,
    GetVehicleNumberOfPassengers = T(0), GetVehicleMaxNumberOfPassengers = T(3),
    GetIsVehicleEngineRunning = function(v) local e = ent(v) return e ~= nil and e.driver ~= nil end,
    GetVehicleBodyHealth = T(1000.0), GetVehicleEngineHealth = T(1000.0), GetVehiclePetrolTankHealth = T(1000.0),
    GetVehicleDoorLockStatus = T(1), GetVehicleType = T('automobile'), GetVehicleNumberPlateText = T('BENCH001'),
    GetVehicleColours = function() return 0, 0 end, GetVehicleHandbrake = T(false),
    HasVehicleBeenOwnedByPlayer = function(v) local e = ent(v) return e ~= nil and e.driver ~= nil end,
    GetSelectedPedWeapon = T(UNARMED), GetCurrentPedWeapon = function() return true, UNARMED end,
    GetPedScriptTaskCommand = T(0x811E343C), GetPedScriptTaskStage = T(3), GetPedSpecificTaskType = T(0),
    IsPedRagdoll = T(false), IsPedFatallyInjured = T(false), IsPedDeadOrDying = T(false), IsEntityDead = T(false),
    IsPedSwimming = T(false), IsPedHandcuffed = T(false), GetPedSourceOfDeath = T(0), GetPedCauseOfDeath = T(0),
    GetPedRelationshipGroupHash = T(0), GetPedDesiredHeading = function(h) local e = ent(h) return e and e.heading or 0.0 end,
    GetPedStealthMovement = T(false), IsPedAPlayer = function(h) local e = ent(h) return e ~= nil and e.player ~= nil end,
    NetworkGetEntityOwnerLocal = T(0),
    GetPlayerFromServerId = function(src) return tonumber(src) end,
    DropPlayer = function(src, reason) if dropPlayer then dropPlayer(src, reason) end end,
    TempBanPlayer = function(src, reason) if dropPlayer then dropPlayer(src, reason) end end,
    CancelEvent = function() end, WasEventCanceled = T(false),
    RegisterResourceAsEventHandler = function() end,
    RegisterConsoleListener = function() end,
    RegisterCommand = function() end,
    GetRegisteredCommands = function() return {} end,
    GetStateBagValue = T(nil), GetStateBagKeys = function() return {} end, SetStateBagValue = function() end,
    AddStateBagChangeHandler = T(1), RemoveStateBagChangeHandler = function() end,
    GetHostId = T(''), GetGameName = T('fxserver'), GetGameBuildNumber = T(3258),
    IsRolloutEnabled = T(false), GetInstanceId = T(1), GetNumResourceFiles = T(0),
    PrintStructuredTrace = function() end,
    ScheduleResourceTick = function() end,
    StartResource = T(true), StopResource = T(true),
    GetPasswordHash = T('x'), VerifyPasswordHash = T(true),
    CreateVehicleServerSetter = T(0), DeleteEntity = function() end, SetEntityCoords = function() end,
    SetEntityVelocity = function() end, SetEntityRotation = function() end, SetEntityHeading = function() end,
    SetEntityDistanceCullingRadius = function() end, ClearPedTasksImmediately = function() end,
    SetPedIntoVehicle = function() end, FreezeEntityPosition = function() end,
    GetEntityFromStateBagName = function(name) local n = tonumber(tostring(name):match('^entity:(%d+)$')) local e = n and W.byNetId[n] return e and e.handle or 0 end,
}

local function nativeDefault(name)
    if defaults[name] then return defaults[name] end
    if name:match('^Is') or name:match('^Does') or name:match('^Has') or name:match('^Can')
        or name:match('^NetworkIs') or name:match('^NetworkHas') or name:match('^Was')
    then
        return T(false)
    end
    if name:match('^Get') or name:match('^NetworkGet') then return T(0) end
    return function() return nil end
end

local serverSource = assert(readFile(SERVER_PATH), 'cannot read ' .. SERVER_PATH)
local knownNative = {}
for name in serverSource:gmatch("'([A-Z][A-Za-z0-9_]+)'") do knownNative[name] = true end
for name in serverSource:gmatch('"([A-Z][A-Za-z0-9_]+)"') do knownNative[name] = true end
for name in serverSource:gmatch('([A-Z][A-Za-z0-9_]+)%(') do knownNative[name] = true end
for name in pairs(defaults) do knownNative[name] = true end
for _, deny in ipairs({ 'Wails', 'Citizen', 'Entity', 'Player', 'VERSION', 'LPH_OBFUSCATED', 'GlobalState',
    'Native', 'Report', 'Transport', 'Functions', 'DetectionConfig', 'IsEnabled', 'Trusted', 'OFFLINE_STATE',
    'WAILS_VERSION', 'DEV', 'H', 'S', 'V', 'P', 'CL' }) do
    knownNative[deny] = nil
end
for name in pairs(knownNative) do
    if name:match('^LPH_') or name:match('^Wails') or name:match('^[A-Z_0-9]+$') then knownNative[name] = nil end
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

local function invokeByName(name, ...)
    local impl = nativeImpl[name]
    if not impl then
        impl = nativeDefault(name)
        nativeImpl[name] = impl
        if not defaults[name] then unknownNatives[name] = true end
    end
    nativeCalls[name] = (nativeCalls[name] or 0) + 1
    local f = frames[#frames]
    if f then statFor(f.label).natives = statFor(f.label).natives + 1 end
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
G.vector4 = wrapC(function(x, y, z) return vector3(x, y, z) end)
G.quat = wrapC(function() return {} end)

local Citizen = {}
G.Citizen = Citizen
local markerI = wrapC(function() end)
local markerF = wrapC(function() end)
local markerV = wrapC(function() end)
local markerS = wrapC(function() end)
local markerR = wrapC(function() end)
local markerL = wrapC(function() end)
local markerO = wrapC(function() end)
local isMarker = { [markerI] = true, [markerF] = true, [markerV] = true, [markerS] = true, [markerR] = true, [markerL] = true, [markerO] = true }

local hostTriggerEventInternal, hostTriggerClientEventInternal -- below
local function hostInvokeNative(hash, ...)
    local args = table.pack(...)
    local n = args.n
    while n > 0 and isMarker[args[n]] do n = n - 1 end
    local name = nativeHashToName[hash]
    if not name then return nil end
    return invokeByName(name, table.unpack(args, 1, n))
end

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
Citizen.Trace = wrapC(function(s) trace('[trace] ' .. tostring(s)) end)
Citizen.SubmitBoundaryStart = wrapC(function() end)
Citizen.SubmitBoundaryEnd = wrapC(function() end)
Citizen.AwaitSentinel = wrapC(function() return AwaitSentinel end)
Citizen.SetBoundaryRoutine = wrapC(function() end)
Citizen.SetEventRoutine = wrapC(function(f) eventRoutine = f end)
Citizen.SetStackTraceRoutine = wrapC(function() end)
Citizen.SetCallRefRoutine = wrapC(function() end)
Citizen.SetDeleteRefRoutine = wrapC(function() end)
Citizen.SetDuplicateRefRoutine = wrapC(function() end)
Citizen.CanonicalizeRef = wrapC(function(i) return 'Wails:' .. tostring(i) end)
Citizen.InvokeFunctionReference = wrapC(function() return msgpack.pack({}) end)
Citizen.DuplicateFunctionReference = wrapC(function(r) return r end)
Citizen.DeleteFunctionReference = wrapC(function() end)
Citizen.Graph = wrapC(function() end)
Citizen.SetTickRoutine = wrapC(function() end)
Citizen.GetFunctionReference = nil

-- FXServer server Lua has the full debug library; sethook stays private to the harness.
local fxDebug = {}
for k, v in pairs(debug) do fxDebug[k] = v end
fxDebug.sethook = nil
fxDebug.gethook = function() return nil end
G.debug = fxDebug

local exitCalls = 0
do
    local fxOs = {}
    for k, v in pairs(os) do fxOs[k] = v end
    -- Virtual clocks: server.lua reseeds math.random from os.clock/os.time, and a run of the same
    -- revision has to schedule the same work to be comparable.
    fxOs.clock = wrapC(function() return nowMs / 1000 end)
    fxOs.time = wrapC(function(t) if t ~= nil then return os.time(t) end return 1790000000 + math.floor(nowMs / 1000) end)
    fxOs.exit = wrapC(function(...) exitCalls = exitCalls + 1 incident('OS.EXIT', table.concat({ ... }, ' ')) end)
    G.os = fxOs
end
G.io = nil
G.package = nil
G.require = nil
G.dofile = nil
G.loadfile = nil

local serverLog = {}
G.print = wrapC(function(...)
    local parts = table.pack(...)
    for i = 1, parts.n do parts[i] = tostring(parts[i]) end
    local line = table.concat(parts, ' ')
    serverLog[#serverLog + 1] = line
    if not line:find('^%^8%[Wails:dev%]%^7   ') and not line:find('policy applied', 1, true) then trace('[print] ' .. line) end
    if line:find('Wails^0] ^1', 1, true) then warn('[server warning] ' .. line) end
end)

-- --------------------------------------------------------------------------------------------
-- Load runtime system files (natives first: they need the native table, scheduler needs natives)
local function loadSystem(path, name)
    local src = assert(readFile(SYSTEM_DIR .. path), 'missing ' .. path)
    src = src:gsub('`([%w_]+)`', function(n) return tostring(joaat(n)) end)
    return assert(load(src, '@citizen:/scripting/lua/' .. name, 't', G))
end

-- Natives the Cfx runtime itself resolves before server.lua runs
for _, n in ipairs({ 'TriggerEventInternal', 'TriggerClientEventInternal', 'TriggerLatentClientEventInternal',
    'GetNumPlayerIndices', 'GetPlayerFromIndex', 'GetNumPlayerIdentifiers', 'GetPlayerIdentifier',
    'GetNumPlayerTokens', 'GetPlayerToken', 'GetCurrentResourceName', 'GetNumResourceMetadata',
    'GetResourceMetadata', 'IsDuplicityVersion', 'RegisterResourceAsEventHandler', 'PerformHttpRequestInternalEx',
    'PerformHttpRequestInternal', 'GetInvokingResource', 'CancelEvent', 'WasEventCanceled', 'GetInstanceId',
    'GetGameTimer', 'GetPlayerPed', 'GetHashKey', 'DropPlayer' }) do
    knownNative[n] = true
end
defaults.TriggerEventInternal = function(eventName, payload, len) return hostTriggerEventInternal(eventName, payload, len) end
defaults.TriggerClientEventInternal = function(eventName, target, payload, len) return hostTriggerClientEventInternal(eventName, target, payload, len) end
defaults.TriggerLatentClientEventInternal = function(eventName, target, payload, len) return hostTriggerClientEventInternal(eventName, target, payload, len) end
defaults.PerformHttpRequestInternalEx = T(-1)
defaults.PerformHttpRequestInternal = T(-1)

loadSystem('natives_loader.lua', 'natives_loader.lua')()
loadSystem('deferred.lua', 'deferred.lua')()
loadSystem('scheduler.lua', 'scheduler.lua')()

-- --------------------------------------------------------------------------------------------
-- Fake ingress.js
local INTERNAL_CAPABILITY = string.rep('c', 32) .. string.rep('d', 32)
local resultQueue = {}
local function deliverResult(requestId, result)
    resultQueue[#resultQueue + 1] = { requestId = requestId, json = json.encode(result) }
end
local function flushResults()
    local queue = resultQueue
    resultQueue = {}
    for _, r in ipairs(queue) do
        triggerInternal('wails:internal:result', INTERNAL_CAPABILITY, r.requestId, r.json)
    end
end

local policySnapshot = POLICY_PATH and dofile(POLICY_PATH) or nil
assert(type(policySnapshot) == 'table', 'policy snapshot missing')
local connectionAttemptId = string.rep('a', 24)

local sessions = {}            -- [src] = { sessionId, epoch, keysJson }
local ingressCounts = {}
local banReports = {}
local socketConnected = false
local callSequence = 0
local ghosts = {}

local function sessionFor(src)
    local s = sessions[src]
    if not s then
        local keys = {}
        for i = 1, 320 do keys[i] = hex(64) end
        s = {
            sessionId = hex(32),
            epoch = 1,
            keys = keys,
            keysJson = json.encode(keys),
        }
        s.config = json.encode({
            protocolVersion = 2,
            sessionId = s.sessionId,
            epoch = s.epoch,
            secretBase64 = string.rep('A', 43) .. '=',
            c2sStartSequence = '1',
            s2cStartSequence = '1',
            c2sIvPrefixBase64 = 'AAAAAA==',
            s2cIvPrefixBase64 = 'AAAAAA==',
            c2sLanes = { hex(32), hex(48), hex(64) },
            s2cLanes = { hex(32), hex(48), hex(64) },
        })
        sessions[src] = s
    end
    return s
end

local onControl -- ghost hook, defined below

local fakeIngress = {}
local function okDeliver(result)
    return function(...)
        local args = table.pack(...)
        deliverResult(args[args.n], result)
    end
end
fakeIngress.wailsLuaAttach = function() end
fakeIngress.wailsInterlockFail = function(code) incident('INTERLOCK', code) end
fakeIngress.wailsInternalCapability = function() return INTERNAL_CAPABILITY end
fakeIngress.wailsHasUnsafeChildProcessPermission = function() return true end
fakeIngress.wailsHasUnsafeWorkerPermission = function() return true end
fakeIngress.wailsEnsureUnsafeWorkerPermissionConfig = okDeliver({ ok = true, changed = false })
fakeIngress.wailsSetLogMode = function() end
fakeIngress.wailsCheckDebugTools = okDeliver({ ok = true, tool = nil })
fakeIngress.wailsCheckExecSyncHook = function() return nil end
fakeIngress.wailsCheckCallSequence = function()
    callSequence = callSequence + 1
    return callSequence
end
fakeIngress.wailsResourceBootId = function() return string.rep('b', 64) end
fakeIngress.wailsHashIntegrityContent = function(content)
    local h = 0
    for i = 1, #content, 97 do h = (h * 31 + content:byte(i)) % 4294967296 end
    return string.format('%08x', h):rep(8)
end
fakeIngress.wailsConnect = function(version, requestId)
    socketConnected = true
    local result = {}
    for k, v in pairs(policySnapshot) do result[k] = v end
    result.ok = true
    result.connectionAttemptId = connectionAttemptId
    result.protocolVersion = 5
    result.policySchemaVersion = 1
    result.sessionMode = 'full'
    result.serverName = 'Bench Server'
    result.latestVersion = version
    deliverResult(requestId, result)
end
fakeIngress.wailsConnectLegacyUpdate = okDeliver({ ok = false, error = 'not_needed' })
fakeIngress.wailsMarkAuthReady = function() return true end
fakeIngress.wailsIsConnected = function() return socketConnected end
fakeIngress.wailsLastCloseWasPanelUpdate = function() return false end
fakeIngress.wailsDisconnect = function() socketConnected = false end
fakeIngress.wailsEventSubstitutionSeed = function() return string.rep('e', 32) end
fakeIngress.wailsHeartbeat = function(...)
    local args = table.pack(...)
    local data = {}
    for k, v in pairs(policySnapshot) do data[k] = v end
    deliverResult(args[args.n], { ok = true, data = data })
end
fakeIngress.wailsGetPolicy = function(requestId)
    local data = {}
    for k, v in pairs(policySnapshot) do data[k] = v end
    deliverResult(requestId, { ok = true, data = data })
end
-- A server that has been running for a while: a few hundred bans with a handful of identifiers.
local banSnapshot = {}
for i = 1, 400 do
    local license = 'license:' .. hex(40)
    banSnapshot[i] = {
        id = hex(8) .. '-' .. hex(4) .. '-' .. hex(4) .. '-' .. hex(4) .. '-' .. hex(12),
        detectionType = 'NoClip',
        playerLicense = license,
        identifiers = {
            { type = 'license', value = license },
            { type = 'steam', value = 'steam:' .. hex(15) },
            { type = 'discord', value = 'discord:' .. tostring(200000000000000000 + i) },
            { type = 'fivem', value = 'fivem:' .. tostring(50000 + i) },
            { type = 'hwid', value = '2:' .. hex(64) },
            { type = 'hwid', value = '3:' .. hex(64) },
        },
    }
end
-- Same contract as ingress.js's conditionalBanSnapshot. The bench's ban list never changes, so one
-- fixed digest stands in for the SHA-256 of its JSON.
local BAN_SNAPSHOT_DIGEST = ('b'):rep(64)
fakeIngress.wailsFetchBans = function(...)
    local args = table.pack(...)
    local knownDigest = args[args.n - 1]
    if knownDigest == BAN_SNAPSHOT_DIGEST then
        deliverResult(args[args.n], { ok = true, unchanged = true, banDigest = BAN_SNAPSHOT_DIGEST })
    else
        deliverResult(args[args.n], { ok = true, data = banSnapshot, banDigest = BAN_SNAPSHOT_DIGEST })
    end
end
fakeIngress.wailsReportIntegrity = function(...)
    local args = table.pack(...)
    deliverResult(args[args.n], {
        ok = true,
        data = { integrityVerdict = 'VERIFIED', verified = true, antiCrackEnforced = false },
    })
end
fakeIngress.wailsGetUpdate = okDeliver({ ok = true, upToDate = true })
-- No resource is instrumented (shared.lua/shared.js are not part of this bench): every other
-- resource reports as unsupported, which keeps the admission in compatibility mode.
fakeIngress.wailsRunSharedInstaller = function(...)
    local args = table.pack(...)
    local resources = {}
    for _, name in ipairs(resourceList) do
        if name ~= 'Wails' then
            resources[#resources + 1] = {
                name = name, status = 'unsupported', sourceHash = 'unavailable',
                lua = false, js = false, clientLua = false, clientJs = false, serverLua = false, serverJs = false,
                trustedBootstrapIgnored = false, truncated = false, dynamicOutgoing = 0, dynamicHandlers = 0,
                outgoing = {}, handlers = {}, rpcOutgoing = {}, rpcHandlers = {}, mysqlProvider = false,
            }
        end
    end
    deliverResult(args[args.n], {
        ok = true,
        data = {
            installed = 0, updated = 0, removed = 0, errors = {}, clientLoader = { warnings = {} },
            coverage = {
                version = 1,
                fingerprint = string.rep('f', 64),
                truncated = false,
                totals = { total = #resources, instrumented = 0, ignored = 0, escrow = 0,
                    unsupported = #resources, failed = 0, dynamic = 0 },
                resources = resources,
            },
        },
    })
end
fakeIngress.wailsRestartAfterSharedInstall = function() return false end
fakeIngress.wailsReportHealth = okDeliver({ ok = true })
fakeIngress.wailsReportLogs = okDeliver({ ok = true })
fakeIngress.wailsReportDevLogs = function(...)
    local args = table.pack(...)
    if VERBOSE and type(args[1]) == 'string' then trace('[devlog] ' .. args[1]:sub(1, 400)) end
    deliverResult(args[args.n], { ok = true })
end
fakeIngress.wailsReportNativeWatch = okDeliver({ ok = true })
fakeIngress.wailsSyncPlayers = okDeliver({ ok = true })
fakeIngress.wailsSyncLiveState = okDeliver({ ok = true })
fakeIngress.wailsSyncWebrtcEvent = okDeliver({ ok = true })
fakeIngress.wailsRequestHeartbeatWebrtcProbe = okDeliver({ ok = true })
fakeIngress.wailsReportBan = function(...)
    local args = table.pack(...)
    banReports[#banReports + 1] = args[1]
    incident('BAN', tostring(args[1]):sub(1, 400))
    deliverResult(args[args.n], { ok = true, data = { id = 'bench-ban' } })
end
fakeIngress.wailsUnban = okDeliver({ ok = true })
fakeIngress.wailsBlacklist = function(...)
    local args = table.pack(...)
    incident('BLACKLIST/TAMPER', tostring(args[1]))
    deliverResult(args[args.n], { ok = true })
end
fakeIngress.wailsCheckSteamBan = okDeliver({ ok = true, banned = false })
fakeIngress.wailsGetBanEvidence = okDeliver({ ok = false })
fakeIngress.wailsCreateBanId = function() return hex(8) .. '-' .. hex(4) .. '-4' .. hex(3) .. '-8' .. hex(3) .. '-' .. hex(12) end
fakeIngress.wailsCreateEvidenceCaptureId = function() return '1-1-1' end
fakeIngress.wailsEvidenceStart = okDeliver({ ok = false })
fakeIngress.wailsEvidenceChunk = okDeliver({ ok = false })
fakeIngress.wailsEvidenceFinalize = okDeliver({ ok = false })
fakeIngress.wailsEvidenceFinalizePartial = okDeliver({ ok = false })
fakeIngress.wailsEvidenceAbort = function() return true end
fakeIngress.wailsEvidenceDeleteCached = function() return true end
fakeIngress.wailsEvidenceUploadCached = okDeliver({ ok = false })
fakeIngress.wailsIsTrustedMysqlProvider = function() return false end
fakeIngress.wailsTransportCreateSession = function(src) return sessionFor(tonumber(src)).config end
fakeIngress.wailsHeartbeatKeyBatch = function(src) return sessionFor(tonumber(src)).keysJson end
fakeIngress.wailsHeartbeatKeyRefill = function()
    local keys = {}
    for i = 1, 64 do keys[i] = hex(64) end
    return json.encode(keys)
end
fakeIngress.wailsTransportDestroySession = function(src) sessions[tonumber(src)] = nil return true end
fakeIngress.wailsTransportHasSession = function(src) return sessions[tonumber(src)] ~= nil end
fakeIngress.wailsTransportSetEvidenceWindow = function() return true end
fakeIngress.wailsTransportSendControl = function(src, kind, bodyJson, lane)
    src = tonumber(src)
    if not sessions[src] then return false end
    if onControl then onControl(src, kind, bodyJson, lane) end
    return true
end
for name, fn in pairs(fakeIngress) do
    fakeIngress[name] = function(...)
        ingressCounts[name] = (ingressCounts[name] or 0) + 1
        return fn(...)
    end
end
local unknownExports = {}

hostTriggerEventInternal = function(eventName, payload, len)
    local exportName = eventName:match('^__cfx_export_Wails_(.+)$')
    if exportName and fakeIngress[exportName] then
        local args = mpUnpackArgs(payload)
        local setCB = args and args[1]
        if type(setCB) == 'function' then setCB(fakeIngress[exportName]) end
        return
    end
    if exportName and exportName:match('^wails') then
        if not unknownExports[exportName] then
            unknownExports[exportName] = true
            warn('[harness] unknown ingress export: ' .. exportName)
        end
    end
    dispatchEvent(eventName, payload, '', 'Wails')
end

-- --------------------------------------------------------------------------------------------
-- Ghost clients
local ghostCounts = {}
local function count(key) ghostCounts[key] = (ghostCounts[key] or 0) + 1 end

dropPlayer = function(src, reason)
    src = tonumber(src)
    local p = src and W.players[src]
    if not p or p.dropped then return end
    p.dropped = true
    incident('KICK', ('player %d: %s'):format(src, tostring(reason):gsub('\n', ' ')))
    for i, id in ipairs(W.connected) do
        if id == src then table.remove(W.connected, i) break end
    end
    ghosts[src] = nil
    triggerFromServer('playerDropped', src, 'dropped')
end

local serverInternals = nil   -- resolved after boot via debug upvalues

hostTriggerClientEventInternal = function(eventName, target, payload, len)
    local args = mpUnpackArgs(payload) or {}
    target = tonumber(target)
    local function deliver(g)
        if not g then return end
        g.inbox[#g.inbox + 1] = { name = eventName, args = args }
    end
    if target == -1 then
        for _, g in pairs(ghosts) do deliver(g) end
    else
        deliver(ghosts[target])
    end
    count('s2c:' .. eventName)
end

onControl = function(src, kind, bodyJson)
    local g = ghosts[src]
    if not g then return end
    count('control:' .. tostring(kind))
    if kind == 'session_gate' then
        local body = json.decode(bodyJson) or {}
        trace(('[ghost %d] session_gate %s'):format(src, bodyJson))
        if body.admitted == true and not g.admitted then
            g.admitted = true
            g.admittedAt = nowMs
            trace(('[ghost %d] admitted after %.1fs'):format(src, (nowMs - g.joinedAt) / 1000))
        end
    end
end

local function newGhost(p)
    return {
        id = p.id,
        player = p,
        inbox = {},
        joinedAt = nowMs,
        bootGeneration = alnum(32),
        browserGeneration = hex(64),
        parityToken = hex(32),
        paritySeq = 0,
        nextRequestInitAt = nowMs + 1500,
        heartbeatCounter = 0,
        liveStateCounter = 0,
        pulses = 0,
        nextHeartbeatAt = math.huge,
        nextLiveStateAt = math.huge,
        nextParityAt = math.huge,
        lane = 0,
        c2sSequence = 0,
        ready = false,
        admitted = false,
        extraIdentifiers = {
            { type = 'HWID', value = 'fid:' .. hex(64) },
            { type = 'OTHER', value = 'sid:' .. hex(64) },
            { type = 'OTHER', value = 'sid2:' .. hex(64) },
        },
    }
end

local function resolveServerInternals()
    -- Every handler server.lua registers is reachable through the scheduler's eventHandlers table;
    -- the v9 heartbeat handler closes over everything the ghost needs.
    local addEventHandler = G.AddEventHandler
    local eventHandlers
    for i = 1, 60 do
        local name, value = debug.getupvalue(addEventHandler, i)
        if not name then break end
        if name == 'eventHandlers' then eventHandlers = value end
    end
    assert(eventHandlers, 'scheduler eventHandlers not found')
    local entry = eventHandlers['machmaldieseseinedingoderso']
    assert(entry and entry.handlers, 'heartbeat handler not registered')
    local handler
    for _, h in pairs(entry.handlers) do handler = h end
    local up = {}
    for i = 1, 255 do
        local name, value = debug.getupvalue(handler, i)
        if not name then break end
        up[name] = value
    end
    for _, need in ipairs({ 'poly1305Mac', 'heartbeatKeyForCounter', 'WailsSessionSecurityPrivate', 'sessionTokens' }) do
        assert(up[need] ~= nil, 'heartbeat handler upvalue missing: ' .. need)
    end
    local P = up.WailsSessionSecurityPrivate
    local gateClosure = P.openProtectionGate
    local function gateOpen()
        for i = 1, 60 do
            local name, value = debug.getupvalue(gateClosure, i)
            if not name then break end
            if name == 'protectionGateOpen' then return value end
        end
        return nil
    end
    return {
        poly1305Mac = up.poly1305Mac,
        heartbeatKeyForCounter = up.heartbeatKeyForCounter,
        P = P,
        sessionTokens = up.sessionTokens,
        gateOpen = gateOpen,
    }
end

local function ghostSendMessage(g, kind, body)
    local s = sessions[g.id]
    if not s then return end
    g.c2sSequence = g.c2sSequence + 1
    g.lane = (g.lane % 3) + 1
    count('c2s:' .. kind)
    triggerInternal('wails:transport:v2:message', INTERNAL_CAPABILITY, g.id, kind, json.encode(body),
        json.encode({ lane = g.lane, sequence = tostring(g.c2sSequence), sessionId = s.sessionId, epoch = s.epoch }))
end

local function ghostLiveState(g)
    local p = g.player
    local e = p.ped
    local inVehicle = p.vehicle ~= nil
    local speed = math.sqrt(e.vx * e.vx + e.vy * e.vy)
    g.liveStateCounter = g.liveStateCounter + 1
    local body = {
        luaCounter = tostring(g.liveStateCounter),
        fps = 60,
        speed = speed,
        weapon = tostring(UNARMED),
        ammo = 0,
        health = e.health,
        vehicle = false,
        position = { x = e.x, y = e.y, z = e.z },
        camRot = { x = p.camPitch, z = camYaw(p), scriptCam = false },
        skip = {
            cutscene = false, playerSwitch = false, spectator = false, dead = false,
            inVehicle = inVehicle, swimming = false, attached = false,
            model = e.model % 4294967296,
        },
        extraIdentifiers = g.extraIdentifiers,
    }
    if inVehicle then
        local v = p.vehicle
        body.vehicle = { model = tostring(v.model), speed = speed, health = v.health }
    end
    ghostSendMessage(g, 'live_state', body)
end

local function ghostParity(g)
    local p = g.player
    local e = p.ped
    g.paritySeq = g.paritySeq + 1
    count('c2s:runtimeParity')
    triggerFromNet('wails:runtimeParity', g.id, g.parityToken, g.paritySeq, {
        health = e.health,
        weapon = UNARMED % 4294967296,
        model = e.model % 4294967296,
        position = { x = e.x, y = e.y, z = e.z },
        camRot = { x = p.camPitch, z = camYaw(p), scriptCam = false },
        cutscene = false, playerSwitch = false, spectator = false, dead = false,
        inVehicle = p.vehicle ~= nil, swimming = false, attached = false,
    })
end

local function ghostHeartbeat(g)
    if not serverInternals or not g.token or not g.init then return end
    local s = sessions[g.id]
    if not s then return end
    local I = serverInternals
    local P = I.P
    g.heartbeatCounter = g.heartbeatCounter + 1
    g.pulses = g.pulses + 1
    local init = g.init
    local fingerprint = P.detectionConfigFingerprint(init.config, init.legacy)
    if not fingerprint then
        warn(('[ghost %d] cannot compute the config fingerprint (config=%s legacy=%s)'):format(g.id, type(init.config), type(init.legacy)))
        return
    end
    local pulse = tostring(g.pulses)
    local plaintext = 'v9|' .. table.concat({
        g.token,
        s.sessionId,
        tostring(s.epoch),
        g.bootGeneration,
        g.browserGeneration,
        tostring(g.heartbeatCounter),
        '0',
        '-',
        '-',
        tostring(g.liveStateCounter),
        g.ready and '1' or '0',
        tostring(init.configRevision),
        fingerprint,
        tostring(init.proofRevision),
        init.proofEnabled and '1' or '0',
        tostring(init.nativeWatchRevision),
        init.nativeWatchEnabled and '1' or '0',
        '0',
        pulse, pulse, pulse, pulse, pulse, pulse, pulse,
        init.dev and '1' or '0',
    }, '|')
    local key = I.heartbeatKeyForCounter(g.id, g.heartbeatCounter)
    if not key then
        warn(('[ghost %d] no heartbeat key for counter %d'):format(g.id, g.heartbeatCounter))
        return
    end
    local tag = P.bytesToHex(I.poly1305Mac(plaintext, key))
    g.lastHeartbeatAt = nowMs
    count('c2s:heartbeat')
    triggerFromNet('machmaldieseseinedingoderso', g.id, plaintext, tag)
end

local function ghostProcessInbox(g)
    local inbox = g.inbox
    g.inbox = {}
    for _, ev in ipairs(inbox) do
        local a = ev.args
        if ev.name == 'wails:init' then
            if VERBOSE then
                local types = {}
                for i = 1, 12 do types[i] = type(a[i]) end
                trace(('[ghost %d] wails:init args: %s'):format(g.id, table.concat(types, ',')))
            end
            g.token = a[1]
            g.init = {
                config = a[2], configRevision = a[6], proofEnabled = a[5] == true, proofRevision = a[7],
                nativeWatchRevision = a[8] or 0, nativeWatchEnabled = a[9] == true, legacy = a[10], dev = a[11] == true,
            }
            if not g.transportReady then
                g.transportReady = true
                ghostSendMessage(g, 'transport_ready', {})
                g.nextHeartbeatAt = nowMs + 300
                g.nextLiveStateAt = nowMs + 200
                g.nextParityAt = nowMs + 500
            end
        elseif ev.name == 'wails:heartbeat:ready' then
            if a[1] == g.token and not g.ready then
                g.ready = true
                g.nextHeartbeatAt = math.max(nowMs, (g.lastHeartbeatAt or 0) + 250)
            end
        elseif ev.name == 'wails:heartbeat:now' then
            if a[1] == g.token then
                g.nextHeartbeatAt = math.min(g.nextHeartbeatAt, math.max(nowMs, (g.lastHeartbeatAt or 0) + 250))
            end
        elseif ev.name == 'wails:detection-config:update' then
            if g.init and a[1] == g.token then
                g.init.configRevision = a[2]
                g.init.config = a[3]
                g.init.legacy = a[4]
                g.init.dev = a[5] == true
            end
        elseif ev.name == 'wails:gameplay-proof:update' then
            if g.init and a[1] == g.token then
                g.init.proofRevision = a[2]
                g.init.proofEnabled = a[3] == true
            end
        end
    end
end

local function runGhosts()
    for _, id in ipairs(W.connected) do
        local g = ghosts[id]
        if g then
            ghostProcessInbox(g)
            if not g.requestedInit and nowMs >= g.nextRequestInitAt then
                g.requestedInit = true
                triggerFromNet('wails:requestInit', id, g.bootGeneration, g.browserGeneration)
            end
            if nowMs >= g.nextLiveStateAt then
                g.nextLiveStateAt = nowMs + 1000
                ghostLiveState(g)
            end
            if nowMs >= g.nextParityAt then
                g.nextParityAt = nowMs + 800 + math.floor(random() * 400)
                ghostParity(g)
            end
            if nowMs >= g.nextHeartbeatAt then
                g.nextHeartbeatAt = nowMs + (g.admitted and 5000 or 1000)
                ghostHeartbeat(g)
            end
        end
    end
end

-- --------------------------------------------------------------------------------------------
-- Player connection flow
local pendingJoins = {}
local function connectPlayer(id)
    local p = createPlayer(id)
    local deferrals = {}
    local done = false
    deferrals.defer = function() end
    deferrals.update = function() end
    deferrals.presentCard = function() end
    deferrals.handover = function() end
    deferrals.done = function(reason)
        if done then return end
        done = true
        if reason then
            incident('REJECTED', ('player %d: %s'):format(id, tostring(reason)))
            p.dropped = true
            return
        end
        pendingJoins[#pendingJoins + 1] = id
    end
    triggerFromServer('playerConnecting', id, p.name, function() end, deferrals)
end

local function joinPlayer(id)
    local p = W.players[id]
    if not p or p.dropped then return end
    p.joined = true
    p.connectedAt = nowMs
    W.connected[#W.connected + 1] = id
    ghosts[id] = newGhost(p)
    triggerFromServer('playerJoining', id, tostring(id))
end

-- --------------------------------------------------------------------------------------------
-- Load and run server.lua
local lphRanges = { novirt = {}, jit = {} }
local function lphRecord(kind)
    return function(f, ...)
        if type(f) == 'function' then
            local info = realDebugLib.getinfo(f, 'S')
            if info and info.short_src and info.short_src:find('server.lua') then
                lphRanges[kind][#lphRanges[kind] + 1] = { info.linedefined, info.lastlinedefined }
            end
        end
        return f, ...
    end
end
G.LPH_OBFUSCATED = true
G.LPH_JIT = lphRecord('jit')
G.LPH_JIT_MAX = lphRecord('jit')
G.LPH_JIT_ULTRA = lphRecord('jit')
G.LPH_NO_VIRTUALIZE = lphRecord('novirt')
G.LPH_NO_UPVALUES = function(f) return (function(...) return f(...) end) end
G.LPH_CRASH = function() end

local serverChunk, err = load(serverSource, '@Wails/stuff/server/server.lua', 't', G)
if not serverChunk then error(err) end

local bootFrame = beginFrame('boot')
local bootCo = coroutine.create(serverChunk)
local okBoot, bootErr = coroutine.resume(bootCo)
endFrame(bootFrame)
if not okBoot then
    warn('BOOT ERROR: ' .. tostring(bootErr) .. '\n' .. debug.traceback(bootCo))
    os.exit(2)
end
serverInternals = resolveServerInternals()

triggerInternal('onResourceStart', 'Wails')
triggerInternal('onServerResourceStart', 'Wails')

-- main loop
local FRAME_MS = 16
local endAt = nowMs + SIM_SECONDS * 1000
local warmupEnd = nowMs + WARMUP_MS
local measuredFrom = nil
local snapshot = nil
local nextPlayerId = 1
local nextConnectAt = nil
local gateWasOpen = false
local gateOpenedAt = nil
while nowMs < endAt do
    nowMs = nowMs + FRAME_MS
    frameCount = frameCount + 1
    if not measuredFrom and nowMs >= warmupEnd then
        measuredFrom = nowMs
        measuring = true
        snapshot = {}
        for k, v in pairs(stats) do snapshot[k] = { self = v.self, resumes = v.resumes, natives = v.natives, host = v.host } end
    end
    updateWorld(FRAME_MS / 1000)
    local runnable = {}
    for _, t in ipairs(threads) do
        if not t.dead and not t.parked and t.wake <= nowMs then runnable[#runnable + 1] = t end
    end
    for _, t in ipairs(runnable) do
        if not t.dead then resumeThread(t) end
    end
    local alive = {}
    for _, t in ipairs(threads) do if not t.dead then alive[#alive + 1] = t end end
    threads = alive

    flushResults()

    local open = serverInternals.gateOpen()
    if open and not gateWasOpen then
        gateWasOpen = true
        gateOpenedAt = nowMs
        nextConnectAt = nowMs + 500
        trace(('[harness] protection gate open at t=%.1fs'):format((nowMs - 1000000) / 1000))
    elseif gateWasOpen and open == false then
        gateWasOpen = false
        incident('GATE CLOSED', ('at t=%.1fs'):format((nowMs - 1000000) / 1000))
    end
    if nextConnectAt and nowMs >= nextConnectAt and nextPlayerId <= PLAYER_COUNT then
        connectPlayer(nextPlayerId)
        nextPlayerId = nextPlayerId + 1
        nextConnectAt = nowMs + 250
    end
    if #pendingJoins > 0 then
        local joins = pendingJoins
        pendingJoins = {}
        for _, id in ipairs(joins) do joinPlayer(id) end
    end
    runGhosts()
    flushResults()
end

-- --------------------------------------------------------------------------------------------
-- report
G.print = realPrint
local admitted = 0
for _, g in pairs(ghosts) do if g.admitted then admitted = admitted + 1 end end
local measuredSeconds = (nowMs - (measuredFrom or nowMs)) / 1000
local rows = {}
local totalSelf = 0
for label, v in pairs(stats) do
    local base = snapshot and snapshot[label] or { self = 0, resumes = 0, natives = 0, host = 0 }
    local self = v.self - base.self
    local resumes = v.resumes - base.resumes
    local natives = v.natives - base.natives
    if label ~= 'boot' then totalSelf = totalSelf + self end
    rows[#rows + 1] = { label = label, self = self, resumes = resumes, natives = natives }
end
table.sort(rows, function(a, b) return a.self > b.self end)
print(string.format('measured %.1fs (after %.0fs warmup), players=%d admitted=%d, gate=%s, incidents=%d',
    measuredSeconds, WARMUP_MS / 1000, PLAYER_COUNT, admitted, tostring(serverInternals.gateOpen()), #incidents))
print(string.format('%-46s %12s %10s %10s', 'thread', 'self us/s', 'resumes/s', 'natives/s'))
for i, r in ipairs(rows) do
    if r.self > 0 and r.label ~= 'boot' and i <= 50 then
        print(string.format('%-46s %12.1f %10.2f %10.1f', r.label, r.self / 1000 / measuredSeconds, r.resumes / measuredSeconds, r.natives / measuredSeconds))
    end
end
local function lphClass(funcKey)
    local file, line = funcKey:match('^(.-):(%-?%d+)$')
    if not file or file ~= 'server.lua' then return 'host' end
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
    for i, r in ipairs(rowsC) do
        if i > 40 then break end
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
    local fr = {}
    for k, v in pairs(instrByFunc) do fr[#fr + 1] = { k, v } end
    table.sort(fr, function(a, b) return a[2] > b[2] end)
    print('top functions by VM instructions:')
    for i = 1, math.min(tonumber(os.getenv('BENCH_TOPF') or '40'), #fr) do print(string.format('  fn %-40s %-6s %10.0f/s  %5.1f%%', fr[i][1], lphClass(fr[i][1]), fr[i][2] / measuredSeconds, 100 * fr[i][2] / totalInstr)) end
    if os.getenv('BENCH_FT') == '1' then
        local ft = {}
        for k, v in pairs(instrByFuncThread) do ft[#ft + 1] = { k, v } end
        table.sort(ft, function(a, b) return a[2] > b[2] end)
        for i = 1, math.min(120, #ft) do print(string.format('  ft %-80s %10.0f/s', ft[i][1], ft[i][2] / measuredSeconds)) end
    end
end
do
    local lr = {}
    for k, v in pairs(instrByLine) do lr[#lr + 1] = { k, v } end
    table.sort(lr, function(a, b) return a[2] > b[2] end)
    for i = 1, math.min(60, #lr) do print(string.format('  line %-20s %10.0f/s', lr[i][1], lr[i][2] / measuredSeconds)) end
end
print(string.format('TOTAL self: %.1f us/s', totalSelf / 1000 / measuredSeconds))
local bootStat = stats.boot
if bootStat then print(string.format('boot: %.1f ms', bootStat.self / 1e6)) end
if os.getenv('BENCH_COUNTS') == '1' then
    local keys = {}
    for k in pairs(ghostCounts) do keys[#keys + 1] = k end
    table.sort(keys)
    for _, k in ipairs(keys) do print('  count', k, ghostCounts[k]) end
    local ik = {}
    for k in pairs(ingressCounts) do ik[#ik + 1] = k end
    table.sort(ik)
    for _, k in ipairs(ik) do print('  ingress', k, ingressCounts[k]) end
    local nk = {}
    for k, v in pairs(nativeCalls) do nk[#nk + 1] = { k, v } end
    table.sort(nk, function(a, b) return a[2] > b[2] end)
    for i = 1, math.min(50, #nk) do print('  native', nk[i][1], nk[i][2]) end
    local un = {}
    for k in pairs(unknownNatives) do un[#un + 1] = k end
    table.sort(un)
    print('  unmodelled natives (default return): ' .. table.concat(un, ' '))
end
if #incidents > 0 then
    print(string.format('INVALID RUN: %d incident(s) - first: %s', #incidents, incidents[1]))
    os.exit(3)
end
if admitted < PLAYER_COUNT then
    print(string.format('INVALID RUN: only %d of %d players were admitted', admitted, PLAYER_COUNT))
    os.exit(3)
end
