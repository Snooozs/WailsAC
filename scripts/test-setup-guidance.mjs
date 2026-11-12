// Setup guidance: the console help for start problems a server owner can fix, the reminder, and
// `wails status`. Runs the shipped blocks from server.lua in a real Lua VM (fengari) with a stubbed
// console and clock, then proves each check with a mutation the suite has to reject.
// Static/fengari only: nothing here is a live FXServer result.
import assert from "node:assert/strict";
import fs from "node:fs";
import { lua, lauxlib, lualib, to_luastring, to_jsstring } from "fengari";

const server = fs.readFileSync(new URL("../Wails/stuff/server/server.lua", import.meta.url), "utf8").replace(/\r\n?/g, "\n");

function between(source, startMarker, endMarker, label) {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start + startMarker.length);
  assert.ok(start >= 0 && end > start, `${label} not found`);
  return source.slice(start, end);
}

const guidanceBlock = between(server, "-- BEGIN setup guidance", "-- END setup guidance", "setup guidance block");
const supportBlock = between(
  server,
  "WailsSessionSecurityPrivate.supportGateRules = {",
  "WailsSessionSecurityPrivate.supportBootstrapStages = {",
  "support gate text block",
);
const statusBlock = between(
  server,
  "WailsSessionSecurityPrivate.printStatus = function()",
  "RegisterCommand('wails', function(source, args)",
  "printStatus block",
);
const acePreflight = between(
  server,
  "if not trustedIsPrincipalAceAllowed('resource.Wails', 'command') then",
  "for _, aceObject in ipairs({",
  "command ACE preflight",
);

function runLua(program, label) {
  const L = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(L);
  const status = lauxlib.luaL_loadbuffer(L, to_luastring(program), null, to_luastring(`@${label}`));
  if (status !== lua.LUA_OK) return { ok: false, error: to_jsstring(lua.lua_tostring(L, -1)) };
  const callStatus = lua.lua_pcall(L, 0, 1, 0);
  if (callStatus !== lua.LUA_OK) return { ok: false, error: to_jsstring(lua.lua_tostring(L, -1)) };
  return { ok: true, value: lua.lua_tointeger(L, -1) };
}

const HARNESS_HEAD = `
local out = {}
local clock = 1000
local function GetGameTimer() return clock end
local function logWarn(msg) out[#out + 1] = tostring(msg) end
local threads = {}
local function CreateThread(fn) threads[#threads + 1] = fn end
local function Wait() error('the reminder thread must not run inside the test', 0) end
local WailsSessionSecurityPrivate = {
    timerElapsed = function(later, earlier) return later - earlier end,
}
local cases = 0
local function check(label, actual, expected)
    cases = cases + 1
    if actual ~= expected then
        error(label .. ': got ' .. tostring(actual) .. ', expected ' .. tostring(expected), 0)
    end
end
local function has(lines, needle)
    for _, line in ipairs(lines) do
        if line:find(needle, 1, true) then return true end
    end
    return false
end
local function reset()
    out = {}
    clock = 1000
    WailsSessionSecurityPrivate.setupState.blocker = nil
end
`;

function guidanceProgram(block) {
  return `${HARNESS_HEAD}
${block}
local P = WailsSessionSecurityPrivate
check('the block starts no thread of its own', #threads, 0)

-- every blocker code explains itself
local codes = {
    'folder_name', 'permissions', 'restart_required', 'no_license_for_ip', 'license_expired',
    'license_banned', 'resource_outdated', 'license_server_unreachable',
}
for _, code in ipairs(codes) do
    local lines = P.setupLines(code, code == 'permissions' and 'add_ace resource.Wails command allow' or '203.0.113.7')
    check(code .. ' has lines', #lines >= 2, true)
    check(code .. ' fits the reminder plus one command output', #lines <= 6, true)
    for _, line in ipairs(lines) do
        check(code .. ' line length', #line <= 200, true)
        local lower = line:lower()
        for _, internal in ipairs({ 'tamper', 'heartbeat', 'integrity', 'gate', 'policy', 'blacklist', 'devmode' }) do
            check(code .. ' keeps internals out: ' .. internal, lower:find(internal, 1, true), nil)
        end
    end
end
check('an unknown code prints nothing', #P.setupLines('nonsense'), 0)
check('the IP is in the steps', has(P.setupLines('no_license_for_ip', '203.0.113.7'), '203.0.113.7'), true)
check('no restart is promised for a missing IP', has(P.setupLines('no_license_for_ip', 'x'), 'No restart needed'), true)
check('the folder steps name the folder', has(P.setupLines('folder_name', 'wails-main'), '"wails-main"'), true)
check('a folder name cannot inject a line', has(P.setupLines('folder_name', 'a"\\nb'), '\\n'), false)
local permissionLines = P.setupLines('permissions', table.concat({
    'add_ace resource.Wails command allow',
    'add_unsafe_child_process_permission "Wails"',
    'add_unsafe_worker_permission "Wails"',
    'a fourth line nobody asked for',
}, '\\n'))
check('all three cfg lines are listed', has(permissionLines, 'add_unsafe_worker_permission "Wails"'), true)
check('no more than three cfg lines are listed', has(permissionLines, 'fourth'), false)
check('a full restart is demanded', has(permissionLines, 'Restarting only the resource is not enough'), true)

-- note: announce once, stay quiet while nothing changes
reset()
check('a new blocker is recorded', P.setupNote('no_license_for_ip', '203.0.113.7', true), true)
check('and announced', #out, 5)
check('the same blocker is not announced twice', P.setupNote('no_license_for_ip', '203.0.113.7', true), false)
check('nothing more was printed', #out, 5)
check('a changed detail is a new blocker', P.setupNote('no_license_for_ip', '203.0.113.8', true), true)
check('and printed again', #out, 10)
reset()
check('a silent note records', P.setupNote('permissions', 'x', false), true)
check('but prints nothing', #out, 0)
check('a code has to be a string', P.setupNote(nil, 'x', true), false)

-- refusals from the license server
reset()
check('no_license_for_ip is handled', P.setupRefusal({ errorCode = 'no_license_for_ip', callerIp = '203.0.113.7' }), true)
check('with its IP', P.setupState.blocker.detail, '203.0.113.7')
reset()
P.setupRefusal({ errorCode = 'no_license_for_ip', callerIp = '2001:db8::1' })
check('an IPv6 address is kept', P.setupState.blocker.detail, '2001:db8::1')
reset()
P.setupRefusal({ errorCode = 'no_license_for_ip', callerIp = '1.2.3.4 ^1evil' })
check('a strange address is not printed', P.setupState.blocker.detail, 'unknown')
reset()
P.setupRefusal({ errorCode = 'no_license_for_ip' })
check('a missing address is unknown', P.setupState.blocker.detail, 'unknown')
reset()
check('expired', P.setupRefusal({ errorCode = 'license_expired' }), true)
check('expired code', P.setupState.blocker.code, 'license_expired')
check('suspended', P.setupRefusal({ errorCode = 'license_banned' }), true)
check('suspended code', P.setupState.blocker.code, 'license_banned')
for _, code in ipairs({ 'protocol_upgrade_required', 'policy_schema_upgrade_required', 'auth_protocol_malformed' }) do
    reset()
    check(code .. ' handled', P.setupRefusal({ errorCode = code }), true)
    check(code .. ' is an outdated copy', P.setupState.blocker.code, 'resource_outdated')
end
reset()
P.setupRefusal({ errorCode = 'no_license_for_ip', callerIp = '203.0.113.7' })
for _, code in ipairs({ 'rate_limited', 'previous_session_active', 'auth_request_timeout', 'auth_network_error', 'session_rejected', '' }) do
    check(code .. ' is not a setup problem', P.setupRefusal({ errorCode = code }), false)
    check(code .. ' keeps the known blocker', P.setupState.blocker.code, 'no_license_for_ip')
end
check('a non-table is ignored', P.setupRefusal('no_license_for_ip'), false)

-- clear: a working session disproves license problems, never a local one
for _, code in ipairs({ 'no_license_for_ip', 'license_expired', 'license_banned', 'resource_outdated', 'license_server_unreachable' }) do
    reset()
    P.setupNote(code, nil, false)
    check(code .. ' is cleared by a working session', P.setupClear(), true)
    check(code .. ' is gone', P.setupState.blocker, nil)
end
for _, code in ipairs({ 'folder_name', 'permissions', 'restart_required' }) do
    reset()
    P.setupNote(code, nil, false)
    check(code .. ' survives a session clear', P.setupClear(), false)
    check(code .. ' is still there', P.setupState.blocker.code, code)
    check(code .. ' is cleared by name', P.setupClear(code), true)
end
reset()
P.setupNote('permissions', nil, false)
check('clearing another code changes nothing', P.setupClear('folder_name'), false)
check('nothing to clear', (function() reset() return P.setupClear() end)(), false)

-- reminder schedule: 60 s, three times 5 min, then every 30 min
reset()
check('no reminder without a blocker', P.setupRemind(clock + 999999), false)
P.setupNote('no_license_for_ip', '203.0.113.7', true)
out = {}
check('not before a minute', P.setupRemind(clock + 59999), false)
check('after a minute', P.setupRemind(clock + 60000), true)
check('the reminder names the command', has(out, 'wails status'), true)
check('and repeats the steps', has(out, '203.0.113.7'), true)
check('reminder plus steps', #out, 6)
local at = clock + 60000
for round = 1, 3 do
    check('five minutes apart: too early ' .. round, P.setupRemind(at + 299999), false)
    at = at + 300000
    check('five minutes apart: due ' .. round, P.setupRemind(at), true)
end
check('then not after five minutes', P.setupRemind(at + 300000), false)
check('not before half an hour', P.setupRemind(at + 1799999), false)
check('but after half an hour', P.setupRemind(at + 1800000), true)
at = at + 1800000
check('and half an hour again', P.setupRemind(at + 1800000), true)
P.setupClear()
out = {}
check('a solved problem is not reminded', P.setupRemind(at + 99999999), false)
check('and prints nothing', #out, 0)
reset()
P.setupNote('permissions', 'x', false)
check('a silently noted blocker is reminded too', P.setupRemind(clock + 60000), true)
clock = clock + 60000
P.setupNote('folder_name', 'wails', true)
check('a new blocker starts its own schedule', P.setupRemind(clock + 59999), false)
check('and is reminded a minute later', P.setupRemind(clock + 60000), true)

-- join hint
reset()
check('no hint while nothing is wrong', P.setupJoinHint(), '')
P.setupNote('permissions', 'x', false)
check('a hint for the owner while setup is broken', P.setupJoinHint():find('wails status', 1, true) ~= nil, true)

-- status report
local function facts(overrides)
    local base = {
        version = '9.9.9', resourceName = 'Wails', permissionsReady = true, connected = true,
        sessionMode = 'full', blocker = nil, gateOpen = true, gateText = nil, banListLoaded = true,
        installerState = 'strict_ready', updatePending = false, offline = false,
        enabledDetections = 40, players = 7,
    }
    for key, value in pairs(overrides or {}) do
        if value == 'NIL' then base[key] = nil else base[key] = value end
    end
    return base
end
local function marks(lines, mark)
    local count = 0
    for _, line in ipairs(lines) do
        if line:sub(1, 4) == '[' .. mark .. ']' then count = count + 1 end
    end
    return count
end

local lines, healthy = P.setupReport(facts())
check('a healthy server is healthy', healthy, true)
check('healthy: no problem marks', marks(lines, '!!'), 0)
check('healthy: six ok marks', marks(lines, 'OK'), 6)
check('healthy: says active', has(lines, 'Protection is ACTIVE. 7 player(s) online.'), true)
check('healthy: no steps', has(lines, 'What to do:'), false)
check('healthy: version in the head line', lines[1], 'Wails Anticheat v9.9.9 - status')

lines, healthy = P.setupReport(facts({ offline = true }))
check('an interruption keeps the server active', healthy, true)
check('and is mentioned', has(lines, 'interrupted right now'), true)

lines, healthy = P.setupReport(facts({
    resourceName = 'wails-main', permissionsReady = false, connected = false, gateOpen = false,
    blocker = { code = 'folder_name', detail = 'wails-main' },
}))
check('wrong folder: not healthy', healthy, false)
check('wrong folder: named', has(lines, 'Folder is named "wails-main"'), true)
check('wrong folder: rename step', has(lines, 'Rename the folder to Wails'), true)
check('wrong folder: the rest waits', has(lines, 'License server: waits for the points above'), true)
check('wrong folder: says not active', has(lines, 'Protection is NOT active'), true)

lines, healthy = P.setupReport(facts({
    permissionsReady = false, connected = false, gateOpen = false,
    blocker = { code = 'permissions', detail = 'add_unsafe_worker_permission "Wails"' },
}))
check('missing cfg lines: not healthy', healthy, false)
check('missing cfg lines: the line is shown', has(lines, '  add_unsafe_worker_permission "Wails"'), true)
check('missing cfg lines: folder is fine', has(lines, '[OK] Folder name is Wails'), true)

lines, healthy = P.setupReport(facts({
    permissionsReady = false, connected = false, gateOpen = false,
    blocker = { code = 'restart_required' },
}))
check('restart required: said so', has(lines, 'not restarted fully yet'), true)
check('restart required: full restart step', has(lines, 'Restarting only the resource is not enough'), true)

lines, healthy = P.setupReport(facts({
    connected = false, gateOpen = false, blocker = { code = 'no_license_for_ip', detail = '203.0.113.7' },
}))
check('no license: not healthy', healthy, false)
check('no license: mark', has(lines, '[!!] Not linked to a license yet'), true)
check('no license: steps with IP', has(lines, 'without a port: 203.0.113.7'), true)
check('no license: nothing about the ban list', has(lines, 'Ban list'), false)

for code, needle in pairs({
    license_expired = 'has expired', license_banned = 'is suspended',
    resource_outdated = 'too old', license_server_unreachable = 'cannot be reached',
}) do
    lines, healthy = P.setupReport(facts({ connected = false, gateOpen = false, blocker = { code = code } }))
    check(code .. ': not healthy', healthy, false)
    check(code .. ': marked', marks(lines, '!!'), 1)
    check(code .. ': explained', has(lines, needle), true)
    check(code .. ': has steps', has(lines, 'What to do:'), true)
end

lines, healthy = P.setupReport(facts({ connected = false, gateOpen = false }))
check('still connecting: no problem mark', marks(lines, '!!'), 0)
check('still connecting: said so', has(lines, 'License server: connecting'), true)
check('still connecting: generic step', has(lines, 'Wait a minute'), true)

lines, healthy = P.setupReport(facts({ gateOpen = false, installerState = 'restart_pending' }))
check('integration restart: marked', has(lines, 'Script integration changed files'), true)
check('integration restart: one clear step', has(lines, 'Restart the whole server'), true)
check('integration restart: no waiting advice', has(lines, 'Wait a minute'), false)

lines, healthy = P.setupReport(facts({ gateOpen = false, updatePending = true }))
check('update restart: marked', has(lines, 'An update was installed'), true)
check('update restart: restart step', has(lines, 'Restart the whole server'), true)

lines, healthy = P.setupReport(facts({ gateOpen = false, banListLoaded = false, installerState = 'pending' }))
check('booting: ban list is loading', has(lines, '[..] Ban list is loading'), true)
check('booting: integration is being prepared', has(lines, '[..] Script integration is being prepared'), true)

lines, healthy = P.setupReport(facts({ gateOpen = false, gateText = 'Ban list refresh failed; retrying' }))
check('a known reason is shown', has(lines, 'Reason: Ban list refresh failed; retrying'), true)
lines, healthy = P.setupReport(facts({ gateOpen = false }))
check('no reason line without a reason', has(lines, 'Reason:'), false)
check('but always a next step', has(lines, 'open a ticket on the Wails Discord'), true)

lines, healthy = P.setupReport(facts({ enabledDetections = 0 }))
check('nothing switched on is pointed out', has(lines, 'No detection is switched on'), true)
lines, healthy = P.setupReport(facts({ sessionMode = 'update_only', gateOpen = false, enabledDetections = 0 }))
check('an update-only session is called outdated', has(lines, 'outdated and only receives its update'), true)
check('and says nothing about detections', has(lines, 'detection'), false)

-- a connected server never prints an address, even with a stale blocker
lines, healthy = P.setupReport(facts({ blocker = { code = 'no_license_for_ip', detail = '203.0.113.7' } }))
check('connected: no address', has(lines, '203.0.113.7'), false)
check('connected: no steps for a solved problem', has(lines, 'What to do:'), false)
lines, healthy = P.setupReport(facts({ gateOpen = false, blocker = { code = 'no_license_for_ip', detail = '203.0.113.7' } }))
check('connected but closed: still no address', has(lines, '203.0.113.7'), false)
check('connected but closed: the generic step instead', has(lines, 'Wait a minute'), true)

check('no facts do not crash', select('#', P.setupReport(nil)), 2)
for _, sample in ipairs({ facts(), facts({ connected = false, gateOpen = false, blocker = { code = 'no_license_for_ip', detail = 'x' } }) }) do
    for _, line in ipairs((P.setupReport(sample))) do
        check('status line length', #line <= 200, true)
    end
end
return cases
`;
}

const guidanceRun = runLua(guidanceProgram(guidanceBlock), "setup-guidance");
assert.ok(guidanceRun.ok, `setup guidance vector failed: ${guidanceRun.error}`);
assert.ok(guidanceRun.value >= 150, `setup guidance vector ran too few cases: ${guidanceRun.value}`);

// Mutations: each one has to be caught by the vector above.
const guidanceMutations = [
  ["an unchecked address is printed", "if #detail < 2 or #detail > 45 or detail:find('[^%x:%.]') then detail = 'unknown' end", ""],
  ["the same blocker is announced again", "if current and current.code == code and current.detail == detail then return false end", ""],
  ["a working session clears local blockers", "if not P.setupSessionCodes[blocker.code] then return false end", ""],
  ["the reminder ignores its schedule", "if P.timerElapsed(now, blocker.remindedAt or blocker.since) < delay then return false end", ""],
  ["a transient refusal becomes a setup problem", "if not code then return false end", "if not code then code = 'license_banned' end"],
  ["a connected server prints steps for a stale blocker", "if not connected and blockerCode and P.setupSessionCodes[blockerCode] then", "if blockerCode and P.setupSessionCodes[blockerCode] then"],
  ["a closed server is reported as active", "    return lines, false\nend", "    return lines, true\nend"],
  ["the folder name is printed raw", "local label = tostring(name or ''):gsub('[%c\"]', '?')", "local label = tostring(name or '')"],
];
for (const [label, from, to] of guidanceMutations) {
  assert.ok(guidanceBlock.includes(from), `mutation anchor missing: ${label}`);
  const mutated = runLua(guidanceProgram(guidanceBlock.replace(from, to)), `mutation-${label}`);
  assert.ok(!mutated.ok, `mutation survived: ${label}`);
}

// The block only prints. Enforcement stays where it was.
assert.doesNotMatch(
  guidanceBlock,
  /lockProtectionGate|openProtectionGate|DropPlayer|reportServerTamper|reportAndBanPlayer|wailsBlacklist|StopResource|ExecuteCommand|SaveResourceFile/,
  "setup guidance must not decide, kick, ban or write anything",
);

// `wails status`: the real printStatus with the real support text whitelist.
function statusProgram(block) {
  return `
local written = {}
local function GetPlayers() return { '1', '2', '3' } end
local connected = true
local function ingress() return { wailsIsConnected = function() return connected end } end
local detectionConfig = { NoClip = true, Teleport = true, Off = false }
local WAILS_VERSION = '9.9.9'
local resourceName = 'Wails'
local protectionGateOpen = true
local banListLoaded = true
local OFFLINE_STATE = { active = false }
local out = {}
local function logWarn(msg) out[#out + 1] = tostring(msg) end
local function GetGameTimer() return 1000 end
local function CreateThread() end
local WailsSessionSecurityPrivate = {
    timerElapsed = function(later, earlier) return later - earlier end,
    requiredServerPermissionsReady = true,
    controlPlaneSessionMode = 'full',
    sharedInstallerAdmissionState = 'strict_ready',
    updatePending = false,
}
WailsSessionSecurityPrivate.writeCommandOutput = function(lines, severity)
    if type(lines) ~= 'table' or #lines < 1 or #lines > 12 then error('writeCommandOutput got ' .. tostring(#lines) .. ' lines', 0) end
    for _, line in ipairs(lines) do written[#written + 1] = { line = line, severity = severity } end
    return true
end
${supportBlock}
${guidanceBlock}
${block}
local P = WailsSessionSecurityPrivate
local cases = 0
local function check(label, actual, expected)
    cases = cases + 1
    if actual ~= expected then
        error(label .. ': got ' .. tostring(actual) .. ', expected ' .. tostring(expected), 0)
    end
end
local function has(needle)
    for _, entry in ipairs(written) do
        if entry.line:find(needle, 1, true) then return true end
    end
    return false
end

check('a healthy server reports healthy', P.printStatus(), true)
check('as info', written[1].severity, 'info')
check('with the detection count from the live config', has('2 detection(s) switched on'), true)
check('and the player count', has('3 player(s) online'), true)

-- a tamper lock: the reason never reaches the console or the panel through this command
written = {}
protectionGateOpen = false
P.protectionGateReason = 'server tamper: unexpected server_script: evil.lua'
check('a locked server reports unhealthy', P.printStatus(), false)
check('as a warning', written[1].severity, 'warning')
check('the tamper reason stays out', has('tamper'), false)
check('the file name stays out', has('evil.lua'), false)
check('the DevMode sentence stays out', has('DevMode'), false)
check('the owner still gets a step', has('open a ticket on the Wails Discord'), true)

-- a whitelisted reason is shown
written = {}
P.protectionGateReason = 'ban list refresh failed'
P.printStatus()
check('an operational reason is shown', has('Reason: Ban list refresh failed; retrying'), true)

-- a long report is split into command outputs of at most twelve lines
written = {}
local realReport = P.setupReport
P.setupReport = function()
    local many = {}
    for index = 1, 30 do many[index] = 'line ' .. index end
    return many, false
end
P.printStatus()
check('thirty lines arrive in pieces', #written, 30)
check('in order', written[30].line, 'line 30')
P.setupReport = realReport
written = {}
connected = false
P.requiredServerPermissionsReady = false
resourceName = 'wails-main'
P.setupState.blocker = { code = 'folder_name', detail = 'wails-main', since = 0, reminders = 0 }
P.printStatus()
check('the report arrived completely', has('Keep "ensure Wails" in server.cfg'), true)

written = {}
resourceName = 'Wails'
P.setupState.blocker = { code = 'permissions', detail = 'a\\nb\\nc', since = 0, reminders = 0 }
P.printStatus()
check('missing lines arrive', has('server.cfg is missing lines that Wails needs'), true)

-- a failing connection probe counts as not connected
written = {}
ingress = function() error('no export') end
P.setupState.blocker = nil
P.requiredServerPermissionsReady = true
P.printStatus()
check('a broken probe is not a crash', has('License server: connecting'), true)
return cases
`;
}
const statusRun = runLua(statusProgram(statusBlock), "wails-status");
assert.ok(statusRun.ok, `wails status vector failed: ${statusRun.error}`);
assert.ok(statusRun.value >= 15, "wails status vector ran too few cases");
for (const [label, from, to] of [
  ["the raw gate reason is printed", "local gateText = P.supportGateText(P.protectionGateReason)", "local gateText = P.protectionGateReason"],
  ["the fallback sentence is printed", "if gateText == P.supportGateText('') then gateText = nil end", ""],
  ["the report is written in one piece", "for first = 1, #lines, 12 do", "for first = 1, #lines, 99 do"],
]) {
  assert.ok(statusBlock.includes(from), `status mutation anchor missing: ${label}`);
  const mutated = runLua(statusProgram(statusBlock.replace(from, to).replace("first + 11", to.includes("99") ? "first + 98" : "first + 11")), `status-mutation-${label}`);
  assert.ok(!mutated.ok, `status mutation survived: ${label}`);
}
assert.doesNotMatch(statusBlock, /DropPlayer|reportAndBanPlayer|lockProtectionGate|GetPlayerEndpoint|GetPlayerIdentifiers/, "wails status is read-only");

// The command ACE preflight: runs before anything else exists, so it prints and reminds on its own.
function aceProgram(folder) {
  return `
local printed = {}
local function print(msg) printed[#printed + 1] = tostring(msg) end
local timers = {}
local Citizen = { SetTimeout = function(ms, fn) timers[#timers + 1] = { ms = ms, fn = fn } end }
local handlers = 0
local function AddEventHandler() handlers = handlers + 1 end
local function GetPlayers() return {} end
local function DropPlayer() end
local resourceName = ${JSON.stringify(folder)}
local function trustedIsPrincipalAceAllowed() return false end
local function chunk()
${acePreflight}
    return 'continued'
end
local result = chunk()
local function count(needle)
    local total = 0
    for _, line in ipairs(printed) do
        if line:find(needle, 1, true) then total = total + 1 end
    end
    return total
end
if result ~= nil then error('the chunk continued without the command permission', 0) end
if handlers ~= 1 then error('joins are not refused', 0) end
if count('add_ace resource.Wails command allow must exist') ~= 1 then error('first line missing', 0) end
if count('  add_ace resource.Wails command allow') ~= 1 then error('ace line missing', 0) end
if count('  add_unsafe_child_process_permission "Wails"') ~= 1 then error('child line missing', 0) end
if count('  add_unsafe_worker_permission "Wails"') ~= 1 then error('worker line missing', 0) end
if count('Restarting only the resource is not enough') ~= 1 then error('restart line missing', 0) end
local renamed = count('Wails only runs from a folder named exactly "Wails"')
if #timers ~= 1 or timers[1].ms ~= 60000 then error('first reminder is not after a minute', 0) end
local delays = {}
for round = 1, 5 do
    local timer = timers[#timers]
    timer.fn()
    delays[#delays + 1] = timers[#timers].ms
end
if count('Reminder: Wails is not protecting this server yet.') ~= 5 then error('reminders missing', 0) end
if count('  add_unsafe_worker_permission "Wails"') ~= 6 then error('a reminder does not repeat the lines', 0) end
if table.concat(delays, ',') ~= '300000,300000,300000,1800000,1800000' then
    error('reminder schedule: ' .. table.concat(delays, ','), 0)
end
return renamed
`;
}
const aceRun = runLua(aceProgram("Wails"), "ace-preflight");
assert.ok(aceRun.ok, `command ACE preflight vector failed: ${aceRun.error}`);
assert.equal(aceRun.value, 0, "a correctly named folder must not be told to rename");
const aceRenamed = runLua(aceProgram("wails-main"), "ace-preflight-renamed");
assert.ok(aceRenamed.ok, `renamed ACE preflight vector failed: ${aceRenamed.error}`);
assert.equal(aceRenamed.value, 1, "a renamed folder must be told to rename first");

// Call sites. Each is wrapped in pcall, because the test harnesses run these functions with a small P.
const connectBlock = between(server, "local function connect()", "\nlocal function ", "connect()");
assert.match(connectBlock, /pcall\(WailsSessionSecurityPrivate\.setupRefusal, result\)/);
assert.ok(
  connectBlock.indexOf("pcall(WailsSessionSecurityPrivate.setupRefusal, result)")
    < connectBlock.indexOf("attemptSelfHealUpdate"),
  "the owner has to read the explanation before a self-heal update can restart the server",
);
assert.match(connectBlock, /requestedReconnectDelayMs = 0\s*\n\s*pcall\(WailsSessionSecurityPrivate\.setupClear\)/);
assert.equal(
  connectBlock.split("pcall(WailsSessionSecurityPrivate.setupClear)").length - 1,
  1,
  "only a completed license session may clear a setup blocker",
);
assert.match(
  server,
  /if resourceName ~= 'Wails' then\s*\n\s*pcall\(WailsSessionSecurityPrivate\.setupNote, 'folder_name', resourceName, true\)\s*\n\s*reportServerTamper\('resource renamed to "' \.\. tostring\(resourceName\) \.\. '"'\)\s*\n\s*return\s*\n\s*end/,
  "a renamed folder gets its explanation and the unchanged reaction",
);
const permissionsBlock = between(server, "local function checkRequiredServerPermissions()", "local function openProtectionGate()", "permission preflight");
assert.match(permissionsBlock, /pcall\(WailsSessionSecurityPrivate\.setupNote, 'permissions', table\.concat\(missing, '\\n'\), false\)/);
assert.match(permissionsBlock, /pcall\(WailsSessionSecurityPrivate\.setupNote, 'restart_required', nil, false\)/);
assert.match(server, /pcall\(WailsSessionSecurityPrivate\.setupNote, 'license_server_unreachable', nil, false\)/);
assert.match(server, /if failure\.setupAnnounced == true then return end/);
assert.equal(
  server.split("CreateThread(function()\n    while true do\n        Wait(15000)\n        pcall(WailsSessionSecurityPrivate.setupRemind, GetGameTimer())\n    end\nend)").length - 1,
  1,
  "exactly one reminder thread, and it only calls setupRemind",
);
assert.match(server, /local hintOk, hint = pcall\(WailsSessionSecurityPrivate\.setupJoinHint\)/);
for (const call of server.matchAll(/WailsSessionSecurityPrivate\.setup(Note|Clear|Refusal|Remind|JoinHint)\b(?!\s*=)(?!\()/g)) {
  const before = server.slice(Math.max(0, call.index - 6), call.index);
  assert.equal(before, "pcall(", `setup${call[1]} is called outside the guidance block without pcall`);
}
// every code a call site notes has text
for (const match of server.matchAll(/setupNote, '([a-z_]+)'/g)) {
  const probe = runLua(`${HARNESS_HEAD}\n${guidanceBlock}\nreturn #WailsSessionSecurityPrivate.setupLines('${match[1]}', 'x')`, "code-probe");
  assert.ok(probe.ok && probe.value >= 2, `no console text for setup code ${match[1]}`);
}

const helpBlock = between(server, "WailsSessionSecurityPrivate.printCommandHelp = function()", "WailsSessionSecurityPrivate.manualBanReasonPreview", "command help");
assert.match(helpBlock, /'wails status'/);
assert.match(server, /if command == 'status' then\s*\n\s*WailsSessionSecurityPrivate\.printStatus\(\)\s*\n\s*return\s*\n\s*end/);

console.log(`setup guidance: ${guidanceRun.value + statusRun.value} cases, ${guidanceMutations.length + 3} mutations rejected`);
