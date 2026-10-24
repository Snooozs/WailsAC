-- Real Lua 5.4 driver for scripts/diff-shared-real-lua.mjs --side server: the server branch of shared.lua
-- (protected net events: plaintext honeypot, tokenized arrival, replay/stale/malformed signatures,
-- ignored events, GetConvar/PerformHttpRequest gates). Every export call and every handler run is logged.
--   lua diff-shared-real-lua-server-driver.lua <shared.lua>
math.randomseed(12345)
local tostring, sformat, concat, select, type, pcall, ipairs, print, assert, load =
  tostring, string.format, table.concat, select, type, pcall, ipairs, print, assert, load
local callbacks = {}
local now = 1000000
source = 0
local invokingResource = nil

local LOG = {}
local function fmt(value)
  local kind = type(value)
  if kind == 'string' then return sformat('%q', value) end
  if kind == 'number' or kind == 'boolean' or kind == 'nil' then return tostring(value) end
  return '<' .. kind .. '>'
end
local function record(name, ...)
  local parts = {}
  for index = 1, select('#', ...) do parts[index] = fmt((select(index, ...))) end
  LOG[#LOG + 1] = name .. '(' .. concat(parts, ',') .. ')'
end

local IGNORED_BY_EXPORT = { ['ignored:evt'] = true }
function IsDuplicityVersion() return true end
function GetCurrentResourceName() return 'managed_resource' end
function GetInvokingResource() return invokingResource end
function GetResourceState() return 'started' end
function GetGameTimer() return now end
function GetNetworkTime() return now end
function GetNumResourceMetadata() return 0 end
function GetResourceMetadata() return nil end
function AddEventHandler(eventName, callback)
  callbacks[eventName] = callbacks[eventName] or {}
  callbacks[eventName][#callbacks[eventName] + 1] = callback
  return { name = eventName, key = #callbacks[eventName] }
end
function RegisterNetEvent() return true end
RegisterServerEvent = RegisterNetEvent
function RemoveEventHandler(handle)
  if type(handle) == 'table' and callbacks[handle.name] then callbacks[handle.name][handle.key] = nil end
end
function TriggerEvent(eventName, ...)
  for _, callback in ipairs(callbacks[eventName] or {}) do callback(...) end
end
function GetConvar(name, fallback) record('GetConvar', name) return fallback end
function PerformHttpRequest(url) record('PerformHttpRequest', url) end
function CreateThread() end
function Wait() end
Citizen = { CreateThreadNow = function(fn) fn() end, InvokeNative = function() return 1 end }
GlobalState = {}

local BLOCKED_CONVARS = { rcon_password = true }
exports = { Wails = setmetatable({}, { __index = function(_, name)
  return function(_, ...)
    record('export:' .. name, ...)
    if name == 'IsInstalledEventIgnored' then return IGNORED_BY_EXPORT[(...)] == true end
    if name == 'CheckInstalledConvarAccess' then return BLOCKED_CONVARS[(...)] == true end
    if name == 'CheckInstalledHttpRequest' then return (...) == 'http://bad.example' end
    if name == 'RoutingSecretFor' then return false end
    if name == 'PlaintextRouteState' then return 'allow' end
    if name == 'RoutingSeeds' or name == 'GetRoutingSeed' then return nil end
    return true
  end
end }) }

local handle = assert(io.open(arg[1], 'rb')); local text = handle:read('a'); handle:close()
assert(load(text, '@@Wails/stuff/shared/shared.lua'))()
local aliveThread = nil
invokingResource = 'Wails'
TriggerEvent('__cfx_internal:wails:installed-runtime-ready')
invokingResource = nil
for _, callback in ipairs(callbacks['onServerResourceStart'] or {}) do callback('managed_resource') end

local SEED = string.rep('ab', 32)
local alphabet = ''
for index = 32, 126 do
  local char = string.char(index)
  if char ~= '^' and char ~= ' ' and char ~= string.char(92) then alphabet = alphabet .. char end
end
local shuffled, hash = {}, 0
for index = 1, #alphabet do shuffled[index] = alphabet:sub(index, index) end
for index = 1, #SEED do hash = (hash * 31 + SEED:byte(index)) % 2 ^ 32 end
for index = 1, #shuffled do
  local swapWith = (hash % (#shuffled - index + 1)) + index
  shuffled[index], shuffled[swapWith] = shuffled[swapWith], shuffled[index]
  hash = hash + index
end
local substitution = {}
for index = 1, #alphabet do substitution[alphabet:sub(index, index)] = shuffled[index] end
local function encrypt(value)
  local parts = {}
  for index = 1, #value do
    local char = value:sub(index, index)
    parts[index] = substitution[char] or char
  end
  return concat(parts)
end

local NAMES = {
  'inventory:take', 'playerConnecting', 'playerDropped', 'onResourceStop', 'txsv:thing', 'ignored:evt',
  '__cfx_export_x_y', 'esx:triggerServerCallback', '__ox_cb_x', 'ox_lib:validatecallback',
  '__xlib_cb_y', 'xlib:validatecallback', 'a:b', 'weaponDamageEvent', 'baseevents:onPlayerDied',
  '__wails_clientloader:x', ('n'):rep(160), ('n'):rep(161), '', 'bad\nname',
}

local scenarios = {}
local function add(label, fn, args, before, after, advanceAfter)
  scenarios[#scenarios + 1] = { label = label, fn = fn, args = args, before = before, after = after,
    advance = advanceAfter }
end
local function handlerFor(name)
  return function(...) record('handler:' .. name, ...) end
end
local tokenCallbackOf = {}
local function tokenCallback(name)
  return callbacks[encrypt('_WS:' .. name)]
end
local function fire(list, ...)
  if not list then record('no-callbacks') return end
  local ordered = {}
  for key in pairs(list) do ordered[#ordered + 1] = key end
  table.sort(ordered)
  for _, key in ipairs(ordered) do list[key](...) end
end
local sequence = 100000
local function signature(stampOffset, secret)
  sequence = sequence + 1
  local plain = sformat('%d:%d', now + (stampOffset or 0), sequence)
  if secret then plain = plain .. ':' .. secret end
  return encrypt(plain)
end

-- phase 1: no seed, only plaintext routes exist
for _, name in ipairs(NAMES) do
  add('register-pre-seed ' .. fmt(name), RegisterNetEvent, { name, handlerFor(name) })
  add('arrive-pre-seed ' .. fmt(name), function() fire(callbacks[name], 7) end, nil,
    function() source = 44 end, function() source = 0 end)
end
-- phase 2: the seed lands, a further registration derives the substitution and tokenized routes
add('seed lands', function() GlobalState.wailsEventSubstitutionSeed = SEED end)
for _, name in ipairs(NAMES) do
  add('register-post-seed ' .. fmt(name), RegisterNetEvent, { name, handlerFor(name .. '#2') })
  add('arrive-plain ' .. fmt(name), function() fire(callbacks[name], 7) end, nil,
    function() source = 44 end, function() source = 0 end)
  add('arrive-plain-server ' .. fmt(name), function() fire(callbacks[name], 7) end, nil,
    function() source = 0 end, function() source = 0 end)
end
local function atSender() source = 44 end
local function atServer() source = 0 end
local lastSignature
for _, name in ipairs(NAMES) do
  -- signatures are made when the scenario runs: the clock moves between scenarios
  add('arrive-token ' .. fmt(name), function() fire(tokenCallback(name), lastSignature, 7, 'x') end, nil,
    function() source = 44; lastSignature = signature(0) end, atServer, false)
  add('arrive-token-replay ' .. fmt(name), function() fire(tokenCallback(name), lastSignature, 7, 'x') end, nil,
    atSender, atServer, false)
  add('arrive-token-stale ' .. fmt(name), function() fire(tokenCallback(name), signature(-20000), 7) end, nil,
    atSender, atServer, false)
  add('arrive-token-future ' .. fmt(name), function() fire(tokenCallback(name), signature(20000), 7) end, nil,
    atSender, atServer, false)
  add('arrive-token-edge ' .. fmt(name), function() fire(tokenCallback(name), signature(-9999), 7) end, nil,
    atSender, atServer, false)
  add('arrive-token-missing ' .. fmt(name), function() fire(tokenCallback(name)) end, nil,
    atSender, atServer, false)
  add('arrive-token-malformed ' .. fmt(name), function() fire(tokenCallback(name), 'garbage', 7) end, nil,
    atSender, atServer, false)
  add('arrive-token-secret ' .. fmt(name), function() fire(tokenCallback(name), signature(0, 'abc'), 7) end, nil,
    atSender, atServer, false)
  add('arrive-token-nosender ' .. fmt(name), function() fire(tokenCallback(name), signature(0), 7) end, nil,
    atServer, atServer, false)
  add('time passes ' .. fmt(name), function() end, nil, function() now = now + 11000 end, nil, false)
end
add('arrive after a long pause', function() fire(tokenCallback('inventory:take'), signature(0), 1) end, nil,
  function() source = 44; now = now + 60000 end, function() source = 0 end)

add('GetConvar plain', GetConvar, { 'sv_hostname', 'x' })
add('GetConvar blocked', GetConvar, { 'rcon_password', 'x' })
add('PerformHttpRequest plain', PerformHttpRequest, { 'http://ok.example' })
add('PerformHttpRequest blocked', PerformHttpRequest, { 'http://bad.example' })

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
local ok, err = pcall(coroutine.wrap(runner), scenarios, LOG, function() now = now + 6000 end,
  print, tostring, pcall, ipairs, concat, table.unpack)
if not ok then error(err, 0) end
