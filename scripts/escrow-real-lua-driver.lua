-- Real Lua 5.4: escrow code is stripped bytecode (source "=?", currentline -1, real linedefined).
local MARKED = arg[2] == 'marked'
local SHARED = arg[1]
local callbacks, deferredThread = {}, nil
local invokingResource = 'executor_resource'
local clock = 1000
source = 0
function IsDuplicityVersion() return false end
function GetCurrentResourceName() return 'escrow_resource' end
function GetInvokingResource() return invokingResource end
function GetResourceState() return 'started' end
function GetGameTimer() return clock end
local metadata = {
  client_script = { 'client/*.lua', '@Wails/stuff/shared/shared.lua' },
}
function GetNumResourceMetadata(_, key) return #(metadata[key] or {}) end
function GetResourceMetadata(_, key, index)
  if key == 'wails_shared_escrow' then return MARKED and '1' or nil end
  return (metadata[key] or {})[index + 1]
end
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
TriggerServerEvent = function() end
function CreateThread(callback) deferredThread = callback end
function Wait() end
function CreateVehicle() return 77 end
Citizen = { InvokeNative = function() return 'native' end }
exports = { Wails = {} }
BRIDGE, REPORTS = {}, {}
function exports.Wails:IsInstalledEventIgnored() return false end
function exports.Wails:RegisterInstalledEventBridge()
  return function(eventName, file, line)
    BRIDGE[#BRIDGE + 1] = eventName .. '|' .. tostring(file) .. '|' .. tostring(line)
    return true
  end
end
function exports.Wails:ObserveInstalledAction() return true end
function exports.Wails:ReportInstalledInjection(nativeName, _, finding)
  REPORTS[#REPORTS + 1] = nativeName .. '/' .. tostring(finding) return true
end
function exports.Wails:ReportInstalledThreadInjection(kind, finding)
  REPORTS[#REPORTS + 1] = kind .. '/' .. tostring(finding) return true
end
function exports.Wails:ReportInstalledExecutorApi() return true end

local f = assert(io.open(SHARED, 'rb')); local src = f:read('a'); f:close()
LPH_NO_VIRTUALIZE = LPH_NO_VIRTUALIZE or function(...) return ... end
assert(load(src, '@@Wails/stuff/shared/shared.lua'))()

invokingResource = 'Wails'
TriggerEvent('__cfx_internal:wails:installed-runtime-ready')
invokingResource = 'executor_resource'
for _, cb in ipairs(callbacks['onClientResourceStart'] or {}) do cb(GetCurrentResourceName()) end
if deferredThread then deferredThread() end

-- Stripped bytecode: what an escrowed file looks like to debug.getinfo.
local function escrowed(code)
  local compiled = assert(load(code, '=escrow'))
  return assert(load(string.dump(compiled, true), '=?', 'b'))
end
local probe = escrowed('return debug.getinfo(1, "Sl")')()
io.write(('stripped frame: source=%s currentline=%s\n'):format(probe.source, probe.currentline))

local driver = load([==[
local escrowed, REPORTS, BRIDGE, advance = ...
local function run(label, chunk)
  local before = #REPORTS
  local ok, err = pcall(chunk)
  if not ok then return label .. '=error:' .. tostring(err) end
  local found = {}
  for index = before + 1, #REPORTS do found[#found + 1] = REPORTS[index] end
  advance()
  return label .. '=' .. (#found == 0 and 'clean' or table.concat(found, ','))
end

local results = {
  run('escrowedNative', escrowed('CreateVehicle(1)')),
  run('escrowedFunction', escrowed('local function f() return CreateVehicle(1), 0 end f()')),
  run('escrowedThread', escrowed('CreateThread(function() end)')),
  run('injected', assert(load('CreateVehicle(1)', '?['))),
  run('serverEvent', escrowed("TriggerServerEvent('esx:ping')")),
}
results[#results + 1] = 'bridge=' .. (BRIDGE[1] or 'none')
print(table.concat(results, ';'))

]==], '@citizen:/scripting/lua/scheduler.lua')
coroutine.wrap(driver)(escrowed, REPORTS, BRIDGE, function() clock = clock + 6000 end)
