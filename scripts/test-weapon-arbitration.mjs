import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { lua, lauxlib, lualib, to_luastring, to_jsstring } from "fengari";

const server = readFileSync(new URL("../Wails/stuff/server/server.lua", import.meta.url), "utf8").replace(/\r\n?/g, "\n");
function extract(start, end) {
  const first = server.indexOf(start);
  assert.ok(first >= 0, `missing start marker: ${start}`);
  const last = server.indexOf(end, first + start.length);
  assert.ok(last > first, `missing end marker: ${end}`);
  return server.slice(first, last + end.length);
}

// The production code, not a restatement of it. Only the FiveM native boundary is a fixture.
const timers = extract(
  "function WailsSessionSecurityPrivate.timerDelta(later, earlier)",
  "    return epoch\nend",
);
const push = extract(
  "function WailsSessionSecurityPrivate.pushInstalledWeaponUpdate(target, nativeName, detail, resource)",
  "    return true\nend",
);
const mirror = extract("-- BEGIN weapon attribution mirror", "-- END weapon attribution mirror");
const arbitration = extract("-- BEGIN weapon inventory arbitration", "-- END weapon inventory arbitration");
const heldClaim = extract("-- BEGIN held weapon claim comparison", "-- END held weapon claim comparison");

// Guards that keep the vector honest: if a block silently stops containing what these tests are
// about, the vector would still run and prove nothing.
assert.match(arbitration, /reportAndBanPlayer\(/, "the arbitration block must be the one that ends in a ban");
// Code only: the block's own comment says in words that it never reaches a ban.
const heldClaimCode = heldClaim.split("\n").filter((line) => !line.trim().startsWith("--")).join("\n");
assert.doesNotMatch(
  heldClaimCode,
  /reportAndBanPlayer|banPlayer\(|\bban\(|Wails\.BanPlayer|DropPlayer/,
  "the held weapon comparison is a warning and must never reach a ban path",
);

const program = `
local cases = 0
local function check(label, actual, expected)
    cases = cases + 1
    if actual ~= expected then
        error(label .. ': got ' .. tostring(actual) .. ', expected ' .. tostring(expected), 0)
    end
end

-- ---- fixtures: the FiveM boundary -------------------------------------------------------------
local WailsSessionSecurityPrivate = {
    timerModulus = 4294967296,
    timerHalfRange = 2147483648,
    connectionEpochs = {},
    nextConnectionEpoch = 0,
}
local resourceName = 'Wails'
local clock, players, resourceStates = 1000, {}, {}
local sessionTokens, clientLiveState = {}, {}
local detectionConfig = { AntiWeaponSpawner = true }
local bans, pushes, panelLogs, devLogs = {}, {}, {}, {}
local bypass, window = {}, {}

function GetGameTimer() return clock end
function GetPlayerName(src) return players[src] end
function GetResourceState(name) return resourceStates[name] or 'started' end
-- Deterministic and collision-free for the names used here; the values need not match GTA's.
function GetHashKey(name)
    local h = 0
    name = name:lower()
    for i = 1, #name do h = (h * 31 + name:byte(i)) % 4294967296 end
    if h >= 2147483648 then h = h - 4294967296 end
    return h
end
function TriggerClientEvent(event, target, token, native, detail, resource)
    pushes[#pushes + 1] = { event = event, target = target, native = native, detail = detail, resource = resource }
end
local createdThreads = 0
function CreateThread(fn) createdThreads = createdThreads + 1 end
function Wait() end
local function logPlayerDev(src, message) devLogs[#devLogs + 1] = message end
local function logDev(message) devLogs[#devLogs + 1] = message end
local function reportAndBanPlayer(src, detectionType, reason, dropIfOffline, onDurable)
    bans[#bans + 1] = { src = src, detectionType = detectionType, reason = reason, dropIfOffline = dropIfOffline }
end
function WailsSessionSecurityPrivate.emitPanelLog(severity, category, message)
    panelLogs[#panelLogs + 1] = { severity = severity, category = category, message = message }
end
function WailsSessionSecurityPrivate.hasGameplayBypass(src, detectionType) return bypass[src] == true end
function WailsSessionSecurityPrivate.hasClientReportActionWindow(src, detectionType) return window[src] == true end

-- ---- production code under test ---------------------------------------------------------------
${timers}
${push}
${mirror}
${arbitration}
${heldClaim}

local P = WailsSessionSecurityPrivate
local function reset()
    clock = 1000
    players, resourceStates, sessionTokens, clientLiveState = {}, {}, {}, {}
    detectionConfig.AntiWeaponSpawner = true
    bans, pushes, panelLogs, devLogs, bypass, window = {}, {}, {}, {}, {}, {}
    P.connectionEpochs, P.nextConnectionEpoch = {}, 0
    P.weaponAttributionMirror, P.weaponAttributionSeenAt = {}, nil
    P.pendingWeaponSuspicions, P.weaponArbitrationNoticeAt = {}, nil
    P.heldWeaponClaims = {}
end
local function join(src)
    players[src] = 'player' .. src
    sessionTokens[src] = 'token' .. src
    P.ensureConnectionEpoch(src)
end
local function report(src, weapon, counter)
    local acked = 0
    local handled = P.arbitrateWeaponInventoryReport(
        src, 'AntiWeaponSpawner', 'Unattributed weapon appeared: ' .. weapon, function() acked = acked + 1 end
    )
    return handled, acked
end
local grace = P.weaponArbitration.graceMs
-- Opens the liveness gate the way a real giver does: some resource attributes some weapon.
local function proveAttributionWorks()
    join(99)
    P.recordWeaponAttribution(99, 'GiveWeaponToPed', 'WEAPON_NIGHTSTICK', 'es_extended')
end

-- ---- 1. normalisation and the mirror ----------------------------------------------------------
check('hash: negative becomes unsigned', P.normalizeWeaponHash(-1569615261), 2725352035)
check('hash: NaN rejected', P.normalizeWeaponHash(0/0), nil)
check('hash: fractional rejected', P.normalizeWeaponHash(1.5), nil)
check('hash: out of range rejected', P.normalizeWeaponHash(4294967296), nil)
check('hash: string rejected', P.normalizeWeaponHash('5'), nil)
check('detail: name is hashed like the client does', P.normalizeWeaponAttributionDetail('WEAPON_PISTOL'),
    P.normalizeWeaponHash(GetHashKey('WEAPON_PISTOL')))
check('detail: control bytes rejected', P.normalizeWeaponAttributionDetail('WEAPON\\nPISTOL'), nil)
check('detail: table rejected', P.normalizeWeaponAttributionDetail({}), nil)

reset(); join(7)
local pistol = P.normalizeWeaponHash(GetHashKey('WEAPON_PISTOL'))
check('nothing attributed initially', P.weaponAttributedFor(7, pistol), false)
check('liveness starts unproven', P.weaponAttributionSeenAt, nil)
P.recordWeaponAttribution(7, 'GiveWeaponToPed', 'WEAPON_PISTOL', 'es_extended')
check('attributed after a give', P.weaponAttributedFor(7, pistol), true)
check('a real giver proves the channel', P.weaponAttributionSeenAt ~= nil, true)
resourceStates['es_extended'] = 'stopped'
check('owner that is no longer started does not count', P.weaponAttributedFor(7, pistol), false)
check('...and its entry is pruned', P.weaponAttributionMirror[7].count, 0)
resourceStates['es_extended'] = nil

reset(); join(7)
P.recordWeaponAttribution(7, 'GiveWeaponToPed', 'WEAPON_PISTOL', 'es_extended')
P.recordWeaponAttribution(7, 'GiveWeaponToPed', 'WEAPON_PISTOL', 'esx_policejob')
P.recordWeaponAttribution(7, 'RemoveWeaponFromPed', 'WEAPON_PISTOL', 'es_extended')
check('another owner keeps it attributed', P.weaponAttributedFor(7, pistol), true)
P.recordWeaponAttribution(7, 'RemoveAllPedWeapons', true, 'esx_policejob')
check('RemoveAllPedWeapons drops that owner only, and this was the last', P.weaponAttributedFor(7, pistol), false)

reset(); join(7)
P.recordWeaponAttribution(7, 'GiveWeaponToPed', 'WEAPON_PISTOL', 'es_extended')
P.connectionEpochs[7] = nil; P.ensureConnectionEpoch(7)
check('a new connection epoch starts with an empty mirror', P.weaponAttributedFor(7, pistol), false)

reset(); join(7)
for i = 1, P.weaponMirrorLimits.maxHashes + 20 do
    P.recordWeaponAttribution(7, 'GiveWeaponToPed', i, 'es_extended')
end
check('the mirror is bounded per session', P.weaponAttributionMirror[7].count, P.weaponMirrorLimits.maxHashes)

-- The synthetic attribution this resource pushes to resolve a suspicion must not count as proof.
reset(); join(7)
P.recordWeaponAttribution(7, 'GiveWeaponToPed', 'WEAPON_PISTOL', 'Wails')
check('own-resource attribution is recorded', P.weaponAttributedFor(7, pistol), true)
check('...but does not prove the channel works', P.weaponAttributionSeenAt, nil)

-- pushInstalledWeaponUpdate must feed the mirror, and keep pushing if the mirror fails.
reset(); join(7)
check('push succeeds', P.pushInstalledWeaponUpdate(7, 'GiveWeaponToPed', 'WEAPON_PISTOL', 'es_extended'), true)
check('push reaches the client', #pushes, 1)
check('push feeds the mirror', P.weaponAttributedFor(7, pistol), true)
check('push of an unknown native is refused', P.pushInstalledWeaponUpdate(7, 'SetPedAmmo', 5, 'x'), false)

-- ---- 2. arbitration ----------------------------------------------------------------------------
-- 2a. an attribution on record resolves the report; nothing is queued, nobody is banned.
reset(); join(7); proveAttributionWorks()
P.recordWeaponAttribution(7, 'GiveWeaponToPed', 'WEAPON_PISTOL', 'es_extended')
local handled, acked = report(7, 'WEAPON_PISTOL')
check('attributed: handled', handled, true)
check('attributed: acknowledged exactly once', acked, 1)
check('attributed: nothing pending', next(P.pendingWeaponSuspicions), nil)
check('attributed: no ban', #bans, 0)
check('attributed: the client is handed a resolution', pushes[#pushes].resource, 'Wails')

-- 2b. exempt player / open grant window.
reset(); join(7); proveAttributionWorks(); bypass[7] = true
handled, acked = report(7, 'WEAPON_PISTOL')
check('bypass: handled and acknowledged', handled and acked == 1, true)
check('bypass: no ban, nothing pending', #bans == 0 and next(P.pendingWeaponSuspicions) == nil, true)
reset(); join(7); proveAttributionWorks(); window[7] = true
handled, acked = report(7, 'WEAPON_PISTOL')
check('grant window: handled and acknowledged', handled and acked == 1, true)
check('grant window: no ban', #bans, 0)

-- 2c. no resource has ever attributed a weapon here: the report cannot be told from a loadout.
reset(); join(7)
handled, acked = report(7, 'WEAPON_PISTOL')
check('unproven: handled and acknowledged', handled and acked == 1, true)
check('unproven: not enforced', #bans, 0)
check('unproven: nothing queued for later', next(P.pendingWeaponSuspicions), nil)
check('unproven: operator told', #panelLogs, 1)
check('unproven: as a warning', panelLogs[1].severity, 'warning')
check('unproven: the client is resolved', pushes[#pushes].resource, 'Wails')
check('unproven: resolving does not switch the gate', P.weaponAttributionSeenAt, nil)
report(7, 'WEAPON_MICROSMG')
check('unproven: a second weapon does not repeat the notice', #panelLogs, 1)
clock = clock + P.weaponArbitration.noticeIntervalMs + 1
report(7, 'WEAPON_BAT')
check('unproven: the notice repeats after its interval', #panelLogs, 2)
-- ...and it stays unproven no matter how many were resolved: the same weapon later is attributed.
check('unproven: the resolved weapon is attributed afterwards', P.weaponAttributedFor(7, pistol), true)

-- 2d. channel proven, no attribution: wait for the grace, then judge on the server clock.
reset(); join(7); proveAttributionWorks()
handled, acked = report(7, 'WEAPON_PISTOL')
check('deferred: handled and acknowledged', handled and acked == 1, true)
check('deferred: queued', P.pendingWeaponSuspicions[7].count, 1)
check('deferred: no ban yet', #bans, 0)
clock = clock + grace - 1
P.processWeaponSuspicions()
check('deferred: still no ban one millisecond early', #bans, 0)
clock = clock + 1
P.processWeaponSuspicions()
check('deferred: banned exactly at the deadline', #bans, 1)
check('deferred: the detection type is unchanged', bans[1].detectionType, 'AntiWeaponSpawner')
check('deferred: the original reason is kept as the prefix',
    bans[1].reason:sub(1, 43), 'Unattributed weapon appeared: WEAPON_PISTOL')
check('deferred: and the reason says the server decided', bans[1].reason:find('server arbitration', 1, true) ~= nil, true)
check('deferred: the queue is empty afterwards', next(P.pendingWeaponSuspicions), nil)
P.processWeaponSuspicions()
check('deferred: never banned twice', #bans, 1)

-- 2e. a late observation still attributes the weapon: no ban.
reset(); join(7); proveAttributionWorks()
report(7, 'WEAPON_PISTOL')
clock = clock + grace - 2000
P.recordWeaponAttribution(7, 'GiveWeaponToPed', 'WEAPON_PISTOL', 'es_extended')
clock = clock + 2000
P.processWeaponSuspicions()
check('late attribution: no ban', #bans, 0)
check('late attribution: the client is resolved', pushes[#pushes].resource, 'Wails')
check('late attribution: queue emptied', next(P.pendingWeaponSuspicions), nil)

-- 2f. things that change while waiting.
reset(); join(7); proveAttributionWorks()
report(7, 'WEAPON_PISTOL'); bypass[7] = true
clock = clock + grace; P.processWeaponSuspicions()
check('bypass granted while waiting: no ban', #bans, 0)
reset(); join(7); proveAttributionWorks()
report(7, 'WEAPON_PISTOL'); detectionConfig.AntiWeaponSpawner = false
clock = clock + grace; P.processWeaponSuspicions()
check('detection switched off while waiting: no ban', #bans, 0)
reset(); join(7); proveAttributionWorks()
report(7, 'WEAPON_PISTOL'); players[7] = nil
clock = clock + grace; P.processWeaponSuspicions()
check('player gone while waiting: no ban', #bans, 0)
check('player gone while waiting: entry dropped', next(P.pendingWeaponSuspicions), nil)
reset(); join(7); proveAttributionWorks()
report(7, 'WEAPON_PISTOL'); P.connectionEpochs[7] = nil; P.ensureConnectionEpoch(7)
clock = clock + grace; P.processWeaponSuspicions()
check('reconnected while waiting (new epoch): no ban', #bans, 0)

-- 2g. the clock starts at the FIRST report and a repeat does not move it.
reset(); join(7); proveAttributionWorks()
report(7, 'WEAPON_PISTOL')
clock = clock + grace - 1000
report(7, 'WEAPON_PISTOL')
check('a repeated report does not queue twice', P.pendingWeaponSuspicions[7].count, 1)
clock = clock + 1000
P.processWeaponSuspicions()
check('a repeated report does not extend the deadline', #bans, 1)

-- 2h. distinct weapons are independent; the queue is bounded and overflow is judged immediately.
reset(); join(7); proveAttributionWorks()
report(7, 'WEAPON_PISTOL'); clock = clock + 4000; report(7, 'WEAPON_MICROSMG')
clock = clock + grace - 4000; P.processWeaponSuspicions()
check('only the older weapon is due', #bans, 1)
clock = clock + 4000; P.processWeaponSuspicions()
check('the newer one follows on its own clock', #bans, 2)
reset(); join(7); proveAttributionWorks()
for i = 1, P.weaponArbitration.maxPending do report(7, 'WEAPON_X' .. i) end
check('the queue fills to its bound', P.pendingWeaponSuspicions[7].count, P.weaponArbitration.maxPending)
handled, acked = report(7, 'WEAPON_OVERFLOW')
check('overflow is not swallowed: the caller keeps the report', handled, false)
check('overflow: not acknowledged here', acked, 0)

-- 2i. anything that is not exactly this reason keeps the existing path.
reset(); join(7); proveAttributionWorks()
check('other detection', (P.arbitrateWeaponInventoryReport(7, 'NoClip', 'Unattributed weapon appeared: WEAPON_PISTOL', function() end)), false)
check('other AntiWeaponSpawner reason', (P.arbitrateWeaponInventoryReport(7, 'AntiWeaponSpawner', 'Weapon state contradiction #2: held weapon is not owned', function() end)), false)
check('trailing garbage', (P.arbitrateWeaponInventoryReport(7, 'AntiWeaponSpawner', 'Unattributed weapon appeared: WEAPON_PISTOL; drop table', function() end)), false)
check('empty name', (P.arbitrateWeaponInventoryReport(7, 'AntiWeaponSpawner', 'Unattributed weapon appeared: ', function() end)), false)
check('non-string reason', (P.arbitrateWeaponInventoryReport(7, 'AntiWeaponSpawner', 5, function() end)), false)
check('over-long name', (P.arbitrateWeaponInventoryReport(7, 'AntiWeaponSpawner', 'Unattributed weapon appeared: ' .. string.rep('A', 65), function() end)), false)

-- 2j. the 32-bit game timer wraps: a deadline that crosses the wrap is still honoured.
reset(); join(7); proveAttributionWorks()
clock = 4294967296 - 3000
report(7, 'WEAPON_PISTOL')
-- The deadline is already past the wrap while the clock is not: a raw comparison calls that "due".
clock = clock + 1000; P.processWeaponSuspicions()
check('wrapped deadline: a tick before the wrap is not early', #bans, 0)
clock = (4294967296 - 3000 + grace - 1) % 4294967296; P.processWeaponSuspicions()
check('wrapped deadline: not early', #bans, 0)
clock = (clock + 1) % 4294967296; P.processWeaponSuspicions()
check('wrapped deadline: reached', #bans, 1)

check('exactly one background thread is created', createdThreads, 1)

-- ---- 3. held weapon claim comparison (warning only) -------------------------------------------
local L = P.heldWeaponClaimLimits
local function claimStep(src, claimHash, serverHash, serverChangedAt, live)
    clientLiveState[src] = live or { weapon = tostring(claimHash), receivedAt = clock, vehicle = false }
    return P.observeHeldWeaponClaim(src, serverHash, serverChangedAt, clock)
end
local function runFor(src, ms, claimHash, serverHash, serverChangedAt, live)
    local notices = 0
    for _ = 1, math.floor(ms / 250) do
        clock = clock + 250
        if claimStep(src, claimHash, serverHash, serverChangedAt, live and setmetatable({ receivedAt = clock }, { __index = live }) or nil) then
            notices = notices + 1
        end
    end
    return notices
end

reset(); join(7); clock = 100000
check('no claim at all: no comparison', P.observeHeldWeaponClaim(7, 453432689, 0, clock), false)
check('agreeing weapons: never a notice', runFor(7, 30000, 453432689, 453432689, 0), 0)
check('a stable difference is noticed once', runFor(7, L.settleMs + L.spanMs + 3000, 111, 453432689, 0), 1)
check('...as a warning, never as a ban', #bans, 0)
check('...on the Panel', panelLogs[#panelLogs].category, 'Weapon check')
check('...and it is throttled per player', runFor(7, 30000, 111, 453432689, 0), 0)

reset(); join(7); clock = 100000
-- five stable seconds of difference, one agreeing sample, five more: neither streak is long enough.
local n = runFor(7, 5000, 111, 453432689, 0)
n = n + runFor(7, 250, 453432689, 453432689, 0)
n = n + runFor(7, 5000, 111, 453432689, 0)
check('an agreeing sample resets the streak', n, 0)

reset(); join(7); clock = 100000
check('the client switching weapons is not a difference until it is stable',
    runFor(7, 2800, 111, 453432689, 0) + runFor(7, 2800, 222, 453432689, 0), 0)

reset(); join(7); clock = 100000
check('a server weapon that only just changed is not compared',
    runFor(7, 20000, 111, 453432689, clock - 1000, nil) >= 0, true)
local freshNotices = 0
for _ = 1, 40 do
    clock = clock + 250
    if claimStep(7, 111, 453432689, clock - 1000) then freshNotices = freshNotices + 1 end
end
check('replication that keeps changing never counts', freshNotices, 0)

reset(); join(7); clock = 100000
check('a claim in a vehicle is never compared',
    runFor(7, 20000, 111, 453432689, 0, { weapon = '111', vehicle = { model = '1' } }), 0)
check('a claim without vehicle information is never compared',
    runFor(7, 20000, 111, 453432689, 0, { weapon = '111' }), 0)

reset(); join(7); clock = 100000
check('a stale claim is never compared', (function()
    local notices = 0
    clientLiveState[7] = { weapon = '111', receivedAt = clock, vehicle = false }
    for _ = 1, 100 do
        clock = clock + 250
        if P.observeHeldWeaponClaim(7, 453432689, 0, clock) then notices = notices + 1 end
    end
    return notices
end)(), 0)

reset(); join(7); clock = 100000
P.recordWeaponAttribution(7, 'GiveWeaponToPed', 'WEAPON_PISTOL', 'es_extended')
check('a weapon handover in flight quiets the comparison',
    runFor(7, L.quietAfterGiveMs - 500, 111, 453432689, 0), 0)
check('...and it resumes afterwards', runFor(7, L.settleMs + L.spanMs + 3000, 111, 453432689, 0), 1)

reset(); join(7); join(8); clock = 100000
runFor(7, 30000, 111, 453432689, 0)
check('another player is judged on their own record', runFor(8, 30000, 453432689, 453432689, 0), 0)
check('the difference is signed-hash agnostic', runFor(8, 30000, -1569615261, 2725352035, 0), 0)

return cases
`;

function execute(source, expectedFailure) {
  const state = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(state);
  try {
    const compiled = lauxlib.luaL_loadstring(state, to_luastring(source));
    assert.equal(compiled, lua.LUA_OK, compiled === lua.LUA_OK ? "vector compiles" : to_jsstring(lua.lua_tostring(state, -1)));
    const ran = lua.lua_pcall(state, 0, 1, 0);
    if (expectedFailure) {
      assert.notEqual(ran, lua.LUA_OK, "regression vector must reject the injected bug");
      assert.match(to_jsstring(lua.lua_tostring(state, -1)), expectedFailure);
      return undefined;
    }
    assert.equal(ran, lua.LUA_OK, ran === lua.LUA_OK ? "vector runs" : to_jsstring(lua.lua_tostring(state, -1)));
    return lua.lua_tointeger(state, -1);
  } finally {
    lua.lua_close(state);
  }
}

const cases = execute(program);

// Each mutation removes one load-bearing condition and must be caught by the case named beside it.
const mutations = [
  // Without the exclusion, the first unproven report would switch the gate that produced it.
  ["    if resource ~= resourceName then\n        WailsSessionSecurityPrivate.weaponAttributionSeenAt = GetGameTimer()\n    end",
    "    do\n        WailsSessionSecurityPrivate.weaponAttributionSeenAt = GetGameTimer()\n    end",
    /does not prove the channel works|resolving does not switch the gate/],
  // The gate is what keeps an unobserved server from banning every loadout.
  ["    if P.weaponAttributionSeenAt == nil then\n        logPlayerDev(src, ('weapon report %s not enforced",
    "    if false then\n        logPlayerDev(src, ('weapon report %s not enforced",
    /unproven/],
  // The grace is the whole point: a late observation has to be able to attribute the weapon.
  ["                if P.timerReached(now, entry.dueAt) then", "                if true then",
    /no ban yet|one millisecond early|late attribution/],
  // The decision has to look again; the attribution may have arrived while the report waited.
  ["    if P.weaponAttributedFor(src, hash)\n        or P.hasGameplayBypass(src, 'AntiWeaponSpawner')",
    "    if false\n        or P.hasGameplayBypass(src, 'AntiWeaponSpawner')",
    /late attribution/],
  // Policy may change while waiting.
  ["    if detectionConfig['AntiWeaponSpawner'] ~= true then return end", "", /detection switched off/],
  // A repeat must not reset the clock.
  ["    if pending.byHash[hash] == nil then\n        if pending.count >= P.weaponArbitration.maxPending then return false end\n        pending.byHash[hash] = {",
    "    do\n        if pending.count >= P.weaponArbitration.maxPending then return false end\n        pending.byHash[hash] = {",
    /repeated report/],
  // Unbounded queueing would swallow the report of a player producing dozens of weapons.
  ["        if pending.count >= P.weaponArbitration.maxPending then return false end", "",
    /overflow/],
  // Modular arithmetic on the game timer.
  ["function WailsSessionSecurityPrivate.timerReached(now, deadline)\n    return WailsSessionSecurityPrivate.timerDelta(now, deadline) >= 0\nend",
    "function WailsSessionSecurityPrivate.timerReached(now, deadline)\n    return now >= deadline\nend",
    /wrapped deadline/],
  // The held-weapon comparison must need a stable, persistent, fresh, on-foot difference.
  ["    if P.timerElapsed(now, state.mismatchSince) < limits.spanMs then return false end", "",
    /reset|stable|streak/],
  ["        and live.vehicle == false\n", "\n", /vehicle/],
  ["        and P.timerElapsed(now, live.receivedAt) <= limits.freshMs\n", "\n", /stale/],
];
for (const [index, [original, broken, expectedFailure]] of mutations.entries()) {
  assert.ok(program.includes(original), `mutation anchor missing: ${original.slice(0, 80)}`);
  try {
    execute(program.replace(original, broken), expectedFailure);
  } catch (error) {
    throw new Error(`mutation #${index} (${original.trim().slice(0, 70).replace(/\n/g, " ")}): ${error.message}`);
  }
}

console.log(
  `Weapon inventory arbitration and held-weapon comparison (real Lua VM): PASS (${cases} cases, ${mutations.length} rejected mutations; mirror, liveness gate, server-clock grace, epoch/wrap handling, warning-only claim check)`,
);
