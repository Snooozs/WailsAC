-- Real Lua 5.4 driver for scripts/diff-shared-real-lua.mjs: loads one shared.lua (client branch) into a
-- fake FiveM client and runs a fixed scenario matrix through it. Every call that reaches an export of
-- Wails (reports, observations, bridge intents) is logged with its arguments, so two versions of
-- shared.lua can be compared line by line. Scenario code runs in a coroutine under the Cfx scheduler's
-- chunk name, like an event handler or thread does.
--   lua diff-shared-real-lua-driver.lua <shared.lua> [plain|hostile]
local SHARED, MODE = arg[1], arg[2] or 'plain'
local tostring, sformat, concat, select, type, pcall, ipairs, print, assert, load =
  tostring, string.format, table.concat, select, type, pcall, ipairs, print, assert, load
math.randomseed(12345)
local callbacks, deferredThread = {}, nil
local invokingResource = 'executor_resource'
local clock = 1000
local waitBudget = math.huge
source = 0

local LOG = {}
local function fmt(value)
  local kind = type(value)
  if kind == 'string' then return sformat('%q', value) end
  if kind == 'number' or kind == 'boolean' or kind == 'nil' then return tostring(value) end
  return '<' .. kind .. '>'
end
local BENCH = os.getenv('SHARED_BENCH')
local function record(name, ...)
  if BENCH then return end
  local parts = {}
  for index = 1, select('#', ...) do parts[index] = fmt((select(index, ...))) end
  LOG[#LOG + 1] = name .. '(' .. concat(parts, ',') .. ')'
end

local IGNORED_BY_EXPORT = { ['export:ignored'] = true, ['ignored:evt'] = true }
function IsDuplicityVersion() return false end
function GetCurrentResourceName() return 'managed_resource' end
function GetInvokingResource() return invokingResource end
function GetResourceState() return 'started' end
function GetGameTimer() return clock end
function GetNetworkTime() return clock end
local metadata = {
  client_script = { 'client/*.lua', '@ox_lib/init.lua', '@Wails/stuff/shared/shared.lua' },
  file = { 'data/lazy.lua' },
}
function GetNumResourceMetadata(_, key) return #(metadata[key] or {}) end
function GetResourceMetadata(_, key, index) return (metadata[key] or {})[index + 1] end
FILES = {}
function LoadResourceFile(resource, path) return FILES[resource .. '/' .. path] end
function AddEventHandler(eventName, callback)
  callbacks[eventName] = callbacks[eventName] or {}
  callbacks[eventName][#callbacks[eventName] + 1] = callback
  return #callbacks[eventName]
end
function RegisterNetEvent() return true end
function TriggerEvent(eventName, ...)
  for _, callback in ipairs(callbacks[eventName] or {}) do callback(...) end
end
TriggerServerEvent = function(...) record('rawTriggerServerEvent', ...) end
function CreateThread(callback) deferredThread = callback end
function Wait()
  waitBudget = waitBudget - 1
  if waitBudget < 0 then error('stop-thread', 0) end
end
function SetTimeout(_, callback) record('SetTimeout', callback) end
function CreateVehicle(...) record('CreateVehicle', ...) return 77 end
function PlayerPedId() return 1 end
function PlayerId() return 1 end
function SetEntityHealth() return true end
function SetEntityCoords() return true end
Citizen = {
  InvokeNative = function(hash) record('InvokeNative', hash) return 'native' end,
  CreateThread = CreateThread,
  SetTimeout = SetTimeout,
}
GlobalState = { wailsEventSubstitutionSeed = string.rep('ab12', 8) }

exports = { Wails = setmetatable({}, { __index = function(_, name)
  return function(_, ...)
    record('export:' .. name, ...)
    if name == 'RegisterInstalledEventBridge' then
      return function(...) record('bridge', ...) return true end
    end
    if name == 'InstalledGuardState' then return true, true, true end
    if name == 'IsInstalledEventIgnored' then return IGNORED_BY_EXPORT[(...)] == true end
    if name == 'GetRoutingSecret' then return string.rep('0f', 16) end
    if name == 'GetRoutingSeed' or name == 'RoutingSeeds' then return nil end
    return true
  end
end }) }

-- A debug.getinfo that was replaced before shared.lua loaded: the walk must stay equivalent for the
-- shapes its type checks cover. Deterministic by call count.
if MODE == 'hostile' then
  local realGetInfo, calls = debug.getinfo, 0
  debug.getinfo = function(...)
    calls = calls + 1
    local info = realGetInfo(...)
    if type(info) ~= 'table' or type(...) ~= 'number' then return info end
    local shape = calls % 11
    if shape == 3 then info.currentline = tostring(info.currentline)
    elseif shape == 5 then info.linedefined = nil
    elseif shape == 7 then info.currentline = nil
    elseif shape == 9 then info.istailcall = 1 end
    return info
  end
end

local bindSpec = os.getenv('SHARED_BENCH_BIND')
if bindSpec then
  local name, secret = bindSpec:match('^([^=]+)=(.*)$')
  _G[name] = secret
end
local handle = assert(io.open(SHARED, 'rb')); local text = handle:read('a'); handle:close()
assert(load(text, '@@Wails/stuff/shared/shared.lua'))()

local aliveThread = deferredThread
invokingResource = 'Wails'
TriggerEvent('__cfx_internal:wails:installed-runtime-ready')
invokingResource = 'executor_resource'
for _, cb in ipairs(callbacks['onClientResourceStart'] or {}) do cb(GetCurrentResourceName()) end
if deferredThread and deferredThread ~= aliveThread then deferredThread() end

local MAIN = table.concat({
  'local M = {}',
  'function M.spawn() CreateVehicle(1, 2, 3) return 0 end',
  'function M.spawnDeep(n) if n == 0 then CreateVehicle(1, 2, 3) return 0 end return M.spawnDeep(n - 1) + 0 end',
  'function M.tail() return CreateVehicle(1, 2, 3) end',
  'function M.event(name) TriggerEvent(name) return 0 end',
  'function M.server(name) TriggerServerEvent(name, 1) return 0 end',
  'function M.thread() CreateThread(function() end) return 0 end',
  'function M.heal() SetEntityHealth(1, 200) return 0 end',
  'function M.coords() SetEntityCoords(1, 1.0, 2.0, 3.0) return 0 end',
  'local helper = CreateVehicle',
  'function M.aliased() helper(1, 2, 3) return 0 end',
  'function M.invoke() Citizen.InvokeNative(0xAF35D0D2583051B0, 1, 2, 3) return 0 end',
  'function M.timeout() SetTimeout(0, function() end) return 0 end',
  'return M',
}, '\n')
FILES['managed_resource/client/main.lua'] = MAIN
FILES['ox_lib/init.lua'] = table.concat({
  'local L = {}',
  'function L.spawn() CreateVehicle(1, 2, 3) return 0 end',
  'function L.event(name) TriggerEvent(name) return 0 end',
  'return L',
}, '\n')
local M = assert(load(MAIN, '@@managed_resource/client/main.lua'))()
local L = assert(load(FILES['ox_lib/init.lua'], '@@ox_lib/init.lua'))()

if BENCH then
  -- Timing mode for scripts/bench-shared-obfuscators.mjs: hot paths first (they must see one layer of wrappers),
  -- then repeated loads of the whole file.
  local benchRunner, benchErr = load([==[
local M, L, clock, floor = ...
local function perCall(fn)
  local n, elapsed = 2000, 0
  repeat
    local t = clock()
    for _ = 1, n do fn() end
    elapsed = clock() - t
    if elapsed < 0.25 then n = n * 2 end
  until elapsed >= 0.25
  return elapsed / n * 1e9
end
local out = {}
out[#out + 1] = 'ns_native ' .. floor(perCall(M.spawn))
out[#out + 1] = 'ns_event ' .. floor(perCall(function() M.event('foo:bar') end))
out[#out + 1] = 'ns_server_event ' .. floor(perCall(function() M.server('foo:bar') end))
out[#out + 1] = 'ns_library_native ' .. floor(perCall(L.spawn))
print(table.concat(out, ' | '))
]==], '@citizen:/scripting/lua/scheduler.lua')
  assert(benchRunner, benchErr)
  assert(pcall(coroutine.wrap(benchRunner), M, L, os.clock, math.floor))
  local clock = os.clock
  local compile, run, loads = 0, 0, 0
  repeat
    local t0 = clock()
    local fn = assert(load(text, '@@Wails/stuff/shared/shared.lua'))
    local t1 = clock()
    fn()
    local t2 = clock()
    compile, run, loads = compile + (t1 - t0), run + (t2 - t1), loads + 1
  until compile + run >= 1.0 or loads >= 200
  print(('load_compile_ms %.3f'):format(compile / loads * 1000))
  print(('load_run_ms %.3f'):format(run / loads * 1000))
  os.exit(0)
end

local netHandlerCalls = 0
RegisterNetEvent('net:evt', function() netHandlerCalls = netHandlerCalls + 1 end)
AddEventHandler('local:evt', function() netHandlerCalls = netHandlerCalls + 1 end)
local netCallback = callbacks['net:evt'] and callbacks['net:evt'][1]


-- The runner is the only Lua frame below the managed code: it carries the Cfx scheduler's chunk name, so
-- it is an explained "runtime" frame, and it calls every scenario through pcall (a C function). Scenario
-- bodies are therefore plain functions of the managed resource or loaded chunks, never closures of this
-- file (those would be unexplained frames and turn every scenario into "injected").
local runner = load([==[
local scenarios, LOG, advance, print, tostring, pcall, ipairs, concat, unpack = ...
local out = {}
for _, scenario in ipairs(scenarios) do
  for index = #LOG, 1, -1 do LOG[index] = nil end
  if scenario.before then scenario.before() end
  local ok, err = pcall(scenario.fn, unpack(scenario.args or {}))
  if scenario.after then scenario.after() end
  if type(err) == 'string' then err = err:gsub('^[^:]*:%d+: ', '') end
  local lines = { scenario.label .. ' ' .. (ok and 'ok' or ('error ' .. tostring(err))) }
  for index = 1, #LOG do lines[#lines + 1] = '  ' .. LOG[index] end
  out[#out + 1] = concat(lines, '\n')
  if scenario.advance ~= false then advance() end
end
print(concat(out, '\n'))
]==], '@citizen:/scripting/lua/scheduler.lua')

local scenarios = {}
local function add(label, fn, args, before, after, advanceAfter)
  scenarios[#scenarios + 1] = { label = label, fn = fn, args = args, before = before, after = after,
    advance = advanceAfter }
end
local function chunk(code, name) return assert(load(code, name)) end

local EVENT_NAMES = {
  'foo:bar', 'playerSpawned', 'txsv:something', '__cfx_export_Wails_x', '__cfx_export_other_y', '',
  ('x'):rep(160), ('x'):rep(161), 'a\nb', 'a\rb', 'a\0b', 'esx:triggerServerCallback',
  '__ox_cb_x', '__OX_CB_x', 'ox_lib:validatecallback', 'OX_LIB:VALIDATECALLBACK', '__xLib_cb_x',
  'xlib:validatecallback', '__xlib_cb_y', 'onResourceStop', 'CEvent', 'ignored:evt', 'export:ignored',
  '__wails_clientloader:x', '_WS:webrtc:x', 'pmc__callback_retval:1', 'esx:getSharedObject',
  'QBCore:Server:TriggerCallback', '__cfx_internal:x', 'mapmanager:roundEnded',
}
local fixedText = setmetatable({}, { __tostring = function() return 'fixed-table' end })
-- tostring() of a plain table or function carries an address, which would differ per process
local WEIRD_NAMES = { 5, true, false, fixedText, {}, function() end }
local WEIRD_SERVER_NAMES = { 5, true, false, fixedText }

local injectedEvent = chunk('local name = ... TriggerEvent(name)', '=executor')
local injectedServer = chunk('local name = ... TriggerServerEvent(name, 1)', '=executor')
for _, name in ipairs(EVENT_NAMES) do
  add('own TriggerEvent ' .. fmt(name), M.event, { name })
  add('own TriggerServerEvent ' .. fmt(name), M.server, { name })
  add('library TriggerEvent ' .. fmt(name), L.event, { name })
  add('injected TriggerEvent ' .. fmt(name), injectedEvent, { name })
  add('injected TriggerServerEvent ' .. fmt(name), injectedServer, { name })
end
for index, name in ipairs(WEIRD_NAMES) do
  add('weird TriggerEvent #' .. index, M.event, { name })
  add('weird injected TriggerEvent #' .. index, injectedEvent, { name })
end
for index, name in ipairs(WEIRD_SERVER_NAMES) do
  add('weird TriggerServerEvent #' .. index, M.server, { name })
  add('weird injected TriggerServerEvent #' .. index, injectedServer, { name })
end

add('own native depth1', M.spawn)
add('own native depth8', M.spawnDeep, { 7 })
add('own native depth40', M.spawnDeep, { 39 })
add('own native tail', M.tail)
add('own native aliased', M.aliased)
add('own native invoke hash', M.invoke)
add('own thread', M.thread)
add('own timeout', M.timeout)
add('own heal', M.heal)
add('own coords', M.coords)
add('library native', L.spawn)
add('pcall own native', pcall, { M.spawn })
add('xpcall own native', xpcall, { M.spawn, function() end })
add('coroutine own native', coroutine.wrap(function(...) return M.spawn(...) end))
add('coroutine injected native', coroutine.wrap(chunk('CreateVehicle(1)', '=executor')))
add('injected under own frame', chunk('local f = ... f()', '=executor'), { M.spawn })
add('own under injected frame', chunk('local f = ... local ok = f() return ok', '=executor'), { M.spawn })
add('injected under own under injected', chunk('local f, g = ... f(g)', '=executor'), {
  chunk('local g = ... g()', '=executor2'), M.spawn })

local INJECTION_CHUNKS = { '=executor', '?[', '@@other_res/client/x.lua', '@@managed_resource/server/ghost.lua',
  '=?', '@@managed_resource/client/ghost.lua', '@@Wails/stuff/shared/shared.lua', '=(load)' }
for _, name in ipairs(INJECTION_CHUNKS) do
  add('injected native ' .. name, chunk('CreateVehicle(1)', name))
  add('injected thread ' .. name, chunk('CreateThread(function() end)', name))
  add('injected timeout ' .. name, chunk('SetTimeout(0, function() end)', name))
  add('injected heal ' .. name, chunk('SetEntityHealth(1, 200)', name))
  add('injected coords ' .. name, chunk('SetEntityCoords(1, 1.0, 2.0, 3.0)', name))
  add('injected invoke ' .. name, chunk('Citizen.InvokeNative(0xAF35D0D2583051B0, 1)', name))
end

local MAIN_NAME = '@@managed_resource/client/main.lua'
add('forged line', chunk(('\n'):rep(500) .. 'CreateVehicle(1)', MAIN_NAME))
add('forged function head', chunk('local f = function() CreateVehicle(1) end f()', MAIN_NAME))
add('forged callsite', chunk('\n\n\n\nlocal function f() CreateVehicle(1) end f()', MAIN_NAME))
add('forged callsite thread', chunk('\n\n\n\nlocal function f() CreateThread(function() end) end f()', MAIN_NAME))
add('forged callsite event', chunk('\n\n\n\nlocal function f() TriggerEvent("foo:bar") end f()', MAIN_NAME))
add('forged callsite server event', chunk('\n\n\n\nlocal function f() TriggerServerEvent("foo:bar") end f()', MAIN_NAME))
add('real chunk name wrong text', chunk('function g() CreateVehicle(1) end g()', MAIN_NAME))

add('net handler server-sourced', netCallback, nil,
  function() source, invokingResource = 65535, nil end,
  function() source, invokingResource = 0, 'executor_resource' end)
add('net handler local', netCallback)
add('net handler foreign local', chunk('TriggerEvent("net:evt")', '=executor'))
add('local event injected', chunk('TriggerEvent("local:evt")', '=executor'))
add('local event own', M.event, { 'local:evt' })

-- repeats inside the throttle windows: the same findings must be throttled identically
for round = 1, 4 do
  add('burst injected native ' .. round, chunk('CreateVehicle(1)', '=executor'), nil, nil, nil, false)
  add('burst injected event ' .. round, chunk('TriggerEvent("foo:bar")', '=executor'), nil, nil, nil, false)
  add('burst own native ' .. round, M.spawn, nil, nil, nil, false)
end
add('burst end', function() end)

-- executor API names and slot replacement, driven through the one-second thread
local function tickThread(label, prepare, ticks)
  add(label, pcall, { aliveThread }, function()
    if prepare then prepare() end
    waitBudget = ticks or 5
  end, function() waitBudget = math.huge end)
end
tickThread('thread clean ticks', nil)
tickThread('thread executor global', function() MachoHookNative = function() end end)
tickThread('thread executor again', nil)
tickThread('thread executor ambani plain', function() ambani = {} end)
tickThread('thread executor ambani inject', function() ambani = { InjectResource = function() end } end)
tickThread('thread slot replaced by injected', function()
  rawset(_G, 'print', chunk('return function() end', '=executor')())
end)
tickThread('thread slot replaced by own file', function() rawset(_G, 'tostring', M.heal) end)
tickThread('thread library member replaced', function()
  string.format = chunk('return function() end', '=executor')()
end)
tickThread('thread clean after', nil, 10)

local unpack = table.unpack
if os.getenv('DRIVER_DEBUG') then
  local f = chunk('CreateVehicle(1) return 1', '=executor')
  io.stderr:write('direct injected call -> ', tostring(f()), ' log=', #LOG, '\n')
  io.stderr:write('CreateVehicle is ', tostring(CreateVehicle), '\n')
end
local ok, err = pcall(coroutine.wrap(runner), scenarios, LOG, function() clock = clock + 6000 end,
  print, tostring, pcall, ipairs, concat, unpack)
if not ok then error(err, 0) end
