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
// Code only: the blocks' own comments say in words what they do and do not reach.
const codeOnly = (text) => text.split("\n").filter((line) => !line.trim().startsWith("--")).join("\n");
const observerStart = heldClaim.indexOf("function WailsSessionSecurityPrivate.observeHeldWeaponClaim");
const judgeStart = heldClaim.indexOf("function WailsSessionSecurityPrivate.judgeHeldWeaponMismatch");
assert.ok(observerStart >= 0 && judgeStart > observerStart, "held-weapon observer and judge must stay separate functions");
assert.doesNotMatch(
  codeOnly(heldClaim.slice(observerStart, judgeStart)),
  /reportAndBanPlayer|banPlayer\(|\bban\(|Wails\.BanPlayer|DropPlayer/,
  "the held weapon observer only reports a contradiction; the verdict, and the only ban, belong to the judge",
);
assert.equal(
  (codeOnly(heldClaim.slice(judgeStart)).match(/reportAndBanPlayer\(/g) ?? []).length,
  1,
  "the held weapon judge must have exactly one ban, after every skip condition",
);

// Source relations, so a weapon handover can never again be throttled per native without regard to
// the weapon: an ESX loadout hands over N weapons in one pass and reached the server as ONE
// observation, the other N-1 being banned as unattributed.
{
  const client = readFileSync(new URL("../Wails/stuff/client/client.lua", import.meta.url), "utf8").replace(/\r\n?/g, "\n");
  const shared = readFileSync(new URL("../Wails/stuff/shared/shared.lua", import.meta.url), "utf8").replace(/\r\n?/g, "\n");
  const nameSet = (text, startMarker) => {
    const from = text.indexOf(startMarker);
    assert.ok(from >= 0, `missing set: ${startMarker}`);
    const to = text.indexOf("\n}", from);
    const inner = text.slice(from, to).split("\n").filter((line) => !line.trim().startsWith("--")).join("\n");
    return new Set([...inner.matchAll(/([A-Za-z_][A-Za-z0-9_]*)\s*=\s*true/g)].map((match) => match[1]));
  };
  const clientSet = nameSet(client, "Trusted.InstalledPersistentObservationNatives = {");
  const sharedSet = nameSet(shared, "local persistentObservationNatives = {");
  for (const native of ["GiveWeaponToPed", "GiveDelayedWeaponToPed"]) {
    assert.ok(clientSet.has(native), `${native} must not be throttled per (action, native) on the client`);
    assert.ok(sharedSet.has(native), `${native} must stay in shared.lua's persistent set`);
  }
  // Everything shared.lua treats as state must reach the server as state, bar exactly these: the
  // server ignores client-side Remove* observations, and the per-frame modifier must stay throttled.
  const documentedExclusions = new Set(["RemoveWeaponFromPed", "RemoveAllPedWeapons", "SetWeaponDamageModifierThisFrame"]);
  const missing = [...sharedSet].filter((native) => !clientSet.has(native) && !documentedExclusions.has(native));
  assert.deepEqual(missing, [], `natives shared.lua persists but the client throttles: ${missing.join(", ")}`);
  for (const excluded of documentedExclusions) {
    assert.ok(!clientSet.has(excluded), `${excluded} is a documented exclusion; remove it here if it is now handled`);
  }
  // Weapon handovers have their own server bucket, chosen before any bucket is spent.
  assert.match(server, /installedweapon = \{ burst = \d+, window = 10000 \}/);
  assert.match(
    server,
    /local weaponHandover = nativeName == 'GiveWeaponToPed' or nativeName == 'GiveDelayedWeaponToPed'\n\s+if not allowRequest\(src, weaponHandover and 'installedweapon' or 'installed'\) then/,
  );

  // installedActionNativeCategories is the client's OWN gate on the server-authoritative
  // ObserveInstalledAction/AttributeWeapon export path (client.lua's persistent set above only
  // controls the client's outbound *rate*, not whether the export accepts the native at all): a
  // native missing here makes every caller of that export dead code for it, exactly like the
  // missing persistent-set entry made the outbound observation dead code for it.
  const categorySet = (text, startMarker) => {
    const from = text.indexOf(startMarker);
    assert.ok(from >= 0, `missing category table: ${startMarker}`);
    const to = text.indexOf("\n}", from);
    const inner = text.slice(from, to).split("\n").filter((line) => !line.trim().startsWith("--")).join("\n");
    return new Map([...inner.matchAll(/([A-Za-z_][A-Za-z0-9_]*)\s*=\s*'(\w+)'/g)].map((m) => [m[1], m[2]]));
  };
  const clientCategories = categorySet(client, "Trusted.installedActionNativeCategories = {");
  const serverCategories = categorySet(server, "installedActionNativeCategories = {");
  for (const native of ["GiveWeaponToPed", "GiveDelayedWeaponToPed"]) {
    assert.equal(clientCategories.get(native), "weapon", `client installedActionNativeCategories must map ${native} to 'weapon'`);
    assert.equal(serverCategories.get(native), "weapon", `server installedActionNativeCategories must map ${native} to 'weapon'`);
  }

  // pushInstalledWeaponUpdate is the one place a raw native name from a server-VM
  // ObserveInstalledAction call can still reach; it must normalise GiveDelayedWeaponToPed to
  // GiveWeaponToPed itself, because Trusted.UpdateInstalledWeaponAuthorization on the client
  // (client.lua) only recognises GiveWeaponToPed/RemoveWeaponFromPed/RemoveAllPedWeapons and
  // silently drops anything else.
  assert.match(
    push,
    /if nativeName == 'GiveDelayedWeaponToPed' then nativeName = 'GiveWeaponToPed' end/,
  );
  assert.ok(
    push.indexOf("if nativeName == 'GiveDelayedWeaponToPed' then nativeName = 'GiveWeaponToPed' end")
      < push.indexOf("if nativeName ~= 'GiveWeaponToPed' and nativeName ~= 'RemoveWeaponFromPed'"),
    "the normalisation must run before the native-name allowlist check, not after",
  );
}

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

-- GiveDelayedWeaponToPed shares GiveWeaponToPed's first two parameters and meaning, and normal
-- ESX-style job loadouts use it just as often. It must attribute exactly like GiveWeaponToPed:
-- both in the server's own mirror, and in what the client is told (the client only recognises
-- GiveWeaponToPed for this event).
reset(); join(7)
check('delayed push succeeds', P.pushInstalledWeaponUpdate(7, 'GiveDelayedWeaponToPed', 'WEAPON_PISTOL', 'es_extended'), true)
check('delayed push feeds the mirror', P.weaponAttributedFor(7, pistol), true)
check('delayed push is normalised for the client', pushes[#pushes].native, 'GiveWeaponToPed')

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

-- 2c. no resource other than Wails has attributed a weapon since boot: when the grace runs out the
-- report cannot be told from a loadout. The gate is applied at the DECISION, not at the report.
reset(); join(7)
handled, acked = report(7, 'WEAPON_PISTOL')
check('unproven: handled and acknowledged', handled and acked == 1, true)
check('unproven: waits like every other report', P.pendingWeaponSuspicions[7].count, 1)
check('unproven: nothing decided before the grace', #panelLogs + #bans, 0)
clock = clock + grace; P.processWeaponSuspicions()
check('unproven: not enforced', #bans, 0)
check('unproven: nothing left queued', next(P.pendingWeaponSuspicions), nil)
check('unproven: operator told', #panelLogs, 1)
check('unproven: as a warning', panelLogs[1].severity, 'warning')
check('unproven: the client is resolved', pushes[#pushes].resource, 'Wails')
check('unproven: resolving does not switch the gate', P.weaponAttributionSeenAt, nil)
report(7, 'WEAPON_MICROSMG'); clock = clock + grace; P.processWeaponSuspicions()
check('unproven: a second weapon does not repeat the notice', #panelLogs, 1)
clock = clock + P.weaponArbitration.noticeIntervalMs + 1
report(7, 'WEAPON_BAT'); clock = clock + grace; P.processWeaponSuspicions()
check('unproven: the notice repeats after its interval', #panelLogs, 2)
-- ...and it stays unproven no matter how many were resolved: the same weapon later is attributed.
check('unproven: the resolved weapon is attributed afterwards', P.weaponAttributedFor(7, pistol), true)
-- ...but only WHILE it stays unproven. A synthetic (Wails-owned) resolution is a fail-open
-- placeholder for an unproven channel, not proof; once the gate opens, the mechanism it stood in
-- for is shown to work, and it must not outlive that - "the first real attribution opens it for
-- good" has to apply to weapons resolved before it too, or a player who is first to hold an
-- unattributed weapon right after a restart keeps it exempt forever, on a server that a moment
-- later proves attribution works for everyone else.
join(99); P.recordWeaponAttribution(99, 'GiveWeaponToPed', 'WEAPON_NIGHTSTICK', 'es_extended')
check('gate opened afterwards: the same weapon is re-armed', P.weaponAttributedFor(7, pistol), false)

-- 2c'. a report that arrives before the first attribution since boot is not waved through: if the
-- channel is proven while it waits (the first player's loadout arrives), the weapon is judged.
reset(); join(7)
report(7, 'WEAPON_PISTOL')
clock = clock + 1000
join(99); P.recordWeaponAttribution(99, 'GiveWeaponToPed', 'WEAPON_NIGHTSTICK', 'es_extended')
check('gate opened while waiting: the channel is proven', P.weaponAttributionSeenAt ~= nil, true)
clock = clock + grace - 1000; P.processWeaponSuspicions()
check('gate opened while waiting: the still-unattributed weapon is judged', #bans, 1)
-- ...and the weapon its own loadout attributed in the meantime is spared.
reset(); join(7)
report(7, 'WEAPON_PISTOL')
clock = clock + 1000
P.recordWeaponAttribution(7, 'GiveWeaponToPed', 'WEAPON_PISTOL', 'es_extended')
clock = clock + grace - 1000; P.processWeaponSuspicions()
check('own loadout attributed while waiting: no ban', #bans, 0)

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
-- The client zeroed this weapon's ammo the moment it reported; only a resolution push gives it
-- back. Silently returning here (no push) left an honest player permanently disarmed for a
-- weapon they never lose - a debuff with no ban and no code path that ever undoes it.
check('detection switched off while waiting: the client is still resolved', (pushes[#pushes] or {}).resource, 'Wails')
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

-- 2h'. overflow on an UNPROVEN channel does not fall through to the old unconditional ban path -
-- it gets exactly the same liveness-gate protection every other report in the window gets, and
-- immediately rather than after a grace, since maxPending's whole point is not to wait on a
-- player already producing more distinct weapons than one legitimate loadout does.
reset(); join(7)
for i = 1, P.weaponArbitration.maxPending do report(7, 'WEAPON_Y' .. i) end
handled, acked = report(7, 'WEAPON_OVERFLOW')
check('unproven overflow: handled and acknowledged here, not left to the caller', handled and acked == 1, true)
check('unproven overflow: not enforced', #bans, 0)
check('unproven overflow: the client is resolved', pushes[#pushes].resource, 'Wails')
check('unproven overflow: queue still at its bound, no entry created for it', P.pendingWeaponSuspicions[7].count, P.weaponArbitration.maxPending)

-- 2i. anything that is not exactly this reason keeps the existing path.
reset(); join(7); proveAttributionWorks()
check('other detection', (P.arbitrateWeaponInventoryReport(7, 'NoClip', 'Unattributed weapon appeared: WEAPON_PISTOL', function() end)), false)
check('other AntiWeaponSpawner reason', (P.arbitrateWeaponInventoryReport(7, 'AntiWeaponSpawner', 'Weapon state contradiction #2: held weapon is not owned', function() end)), false)
-- A name with punctuation is a candidate now, not a reject: AddonWeapons is owner-curated free
-- text (a space in a human-typed label is realistic), and rejecting it only meant reverting to
-- the unconditional ban path this whole feature exists to avoid. It is not a bypass either -
-- reports are always self-targeted (src is the reporter's own connection), the "name" is just
-- hashed as one opaque string and judged like any other unattributed weapon.
check('a name with punctuation is handled, not rejected',
    (P.arbitrateWeaponInventoryReport(7, 'AntiWeaponSpawner', 'Unattributed weapon appeared: WEAPON_PISTOL; drop table', function() end)), true)
check('empty name', (P.arbitrateWeaponInventoryReport(7, 'AntiWeaponSpawner', 'Unattributed weapon appeared: ', function() end)), false)
check('non-string reason', (P.arbitrateWeaponInventoryReport(7, 'AntiWeaponSpawner', 5, function() end)), false)
check('over-long name', (P.arbitrateWeaponInventoryReport(7, 'AntiWeaponSpawner', 'Unattributed weapon appeared: ' .. string.rep('A', 65), function() end)), false)
-- Control bytes are still excluded, the one thing the loosened charset must not admit: this name
-- reaches log lines (noteUnprovenWeaponReport/logPlayerDev) verbatim.
check('embedded newline rejected',
    (P.arbitrateWeaponInventoryReport(7, 'AntiWeaponSpawner', 'Unattributed weapon appeared: WEAPON_PISTOL\\nFAKE LOG LINE', function() end)), false)
check('embedded NUL rejected',
    (P.arbitrateWeaponInventoryReport(7, 'AntiWeaponSpawner', 'Unattributed weapon appeared: WEAPON_PISTOL\\000hidden', function() end)), false)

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

-- ---- 3. held weapon claim comparison: the observer only reports, the judge decides ------------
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
check('a stable difference is reported once', runFor(7, L.settleMs + L.spanMs + 3000, 111, 453432689, 0), 1)
check('...the observer itself never bans', #bans, 0)
check('...and it is not judged again within rejudgeMs', runFor(7, 30000, 111, 453432689, 0), 0)
check('...but is once that has passed', runFor(7, L.rejudgeMs + 5000, 111, 453432689, 0), 1)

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

-- ---- 4. the verdict: only the server's own reads can ban, in one direction ---------------------
local W = P.normalizeWeaponHash(GetHashKey('WEAPON_PISTOL'))
local function contradiction(replicated) return { claimed = 111, replicated = replicated or W, persistedMs = 9000 } end

reset(); join(7)
check('judge: gate closed, nothing enforced', P.judgeHeldWeaponMismatch(7, contradiction(), true, true), false)
check('judge: gate closed, no ban', #bans, 0)
check('judge: the skip is explained', devLogs[#devLogs]:find('no weapon attribution has been seen', 1, true) ~= nil, true)

reset(); join(7); proveAttributionWorks()
check('judge: an unattributed weapon the server sees held is banned', P.judgeHeldWeaponMismatch(7, contradiction(), true, true), true)
check('judge: one ban', #bans, 1)
check('judge: under the weapon detection', bans[1].detectionType, 'AntiWeaponSpawner')
check('judge: the reason names the contradiction', bans[1].reason:find('Held weapon contradicts the client report', 1, true) ~= nil, true)
check('judge: not a drop-if-offline ban', bans[1].dropIfOffline, false)

reset(); join(7); proveAttributionWorks()
check('judge: not on foot per the SERVER', P.judgeHeldWeaponMismatch(7, contradiction(), false, true), false)
check('judge: dead per the SERVER', P.judgeHeldWeaponMismatch(7, contradiction(), true, false), false)
check('judge: unknown vehicle state', P.judgeHeldWeaponMismatch(7, contradiction(), nil, true), false)
check('judge: the server sees nothing held', P.judgeHeldWeaponMismatch(7, contradiction(P.unarmedWeaponHash), true, true), false)
P.recordWeaponAttribution(7, 'GiveWeaponToPed', 'WEAPON_PISTOL', 'es_extended')
check('judge: the weapon the server sees is attributed', P.judgeHeldWeaponMismatch(7, contradiction(), true, true), false)
bypass[7] = true
check('judge: bypass group', P.judgeHeldWeaponMismatch(7, contradiction(P.normalizeWeaponHash(GetHashKey('WEAPON_MICROSMG'))), true, true), false)
bypass[7] = nil; window[7] = true
check('judge: open grant window', P.judgeHeldWeaponMismatch(7, contradiction(P.normalizeWeaponHash(GetHashKey('WEAPON_MICROSMG'))), true, true), false)
check('judge: none of those banned', #bans, 0)

-- end to end: a persistent contradiction, seen through the observer, judged, banned once.
reset(); join(7); proveAttributionWorks(); clock = 100000
local mismatch
for _ = 1, math.floor((L.settleMs + L.spanMs + 3000) / 250) do
    clock = clock + 250
    clientLiveState[7] = { weapon = '111', receivedAt = clock, vehicle = false }
    mismatch = P.observeHeldWeaponClaim(7, W, 0, clock) or mismatch
end
check('end to end: the observer reported it', type(mismatch), 'table')
check('end to end: with the replicated weapon', mismatch.replicated, W)
check('end to end: the verdict bans', P.judgeHeldWeaponMismatch(7, mismatch, true, true), true)
check('end to end: exactly one ban', #bans, 1)

-- ---- 5. processWeaponSuspicions must not corrupt its own traversal ----------------------------
-- decideWeaponSuspicion can reach reportAndBanPlayer's evidence capture, which yields for seconds;
-- a concurrent report arriving during that yield inserts a new key straight into the live pending
-- table processWeaponSuspicions is mid-pairs()-traversal of. Real Lua 5.4 (LuaGLM/FXServer) throws
-- "invalid key to 'next'" for exactly that outside the pcall around decideWeaponSuspicion, killing
-- the single driving thread for good; fengari itself tolerates a mid-pairs() insert (verified: it
-- silently visits it), so this pins the VM-independent, observable correctness property instead -
-- a pass must never visit an entry inserted during that same pass, whatever the underlying table
-- implementation does or doesn't crash on.
reset(); join(7); proveAttributionWorks()
report(7, 'WEAPON_PISTOL'); clock = clock + 1
report(7, 'WEAPON_MICROSMG')
clock = clock + grace
local originalReportAndBanPlayer = reportAndBanPlayer
local injectedOnce = false
reportAndBanPlayer = function(...)
    originalReportAndBanPlayer(...)
    if not injectedOnce then
        injectedOnce = true
        -- Same shape arbitrateWeaponInventoryReport itself writes; simulates the concurrent insert.
        local pending = P.pendingWeaponSuspicions[7]
        pending.byHash[123456789] = {
            name = 'INJECTED', reason = 'Unattributed weapon appeared: INJECTED', dueAt = clock,
        }
        pending.count = pending.count + 1
    end
end
P.processWeaponSuspicions()
reportAndBanPlayer = originalReportAndBanPlayer
check('a pass never bans an entry inserted during that same pass', #bans, 2)
check('...it survives, uncorrupted, to the next pass', P.pendingWeaponSuspicions[7].count, 1)
P.processWeaponSuspicions()
check('...and is processed normally on the next pass', #bans, 3)
check('...then the player entry is cleared', next(P.pendingWeaponSuspicions), nil)

-- Same hazard at the OUTER loop: a concurrent report for a PLAYER NOT YET SEEN this pass inserts a
-- whole new key into pendingWeaponSuspicions itself while src=7's ban is being decided.
reset(); join(7); proveAttributionWorks()
report(7, 'WEAPON_PISTOL')
clock = clock + grace
injectedOnce = false
reportAndBanPlayer = function(...)
    originalReportAndBanPlayer(...)
    if not injectedOnce then
        injectedOnce = true
        join(10)
        P.pendingWeaponSuspicions[10] = {
            connectionEpoch = P.connectionEpochs[10],
            byHash = { [987654321] = {
                name = 'INJECTED', reason = 'Unattributed weapon appeared: INJECTED', dueAt = clock,
            } },
            count = 1,
        }
    end
end
P.processWeaponSuspicions()
reportAndBanPlayer = originalReportAndBanPlayer
check('outer loop: a new player inserted mid-pass is not banned in that same pass', #bans, 1)
check('outer loop: ...but survives, uncorrupted, to the next pass', P.pendingWeaponSuspicions[10] ~= nil, true)
P.processWeaponSuspicions()
check('outer loop: ...and is processed normally on the next pass', #bans, 2)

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
    // weaponAttributedFor's own gate-reliance for the Wails-owned entry (see the "re-armed" mutation
    // below) now makes 'own-resource attribution is recorded' fail first under this same mutation,
    // before execution ever reaches the two checks below it - a second, earlier witness of the same
    // reintroduced bug, not a different one.
    /own-resource attribution is recorded|does not prove the channel works|resolving does not switch the gate/],
  // The gate is what keeps an unobserved server from banning every loadout.
  ["    if P.weaponAttributionSeenAt == nil then\n        logPlayerDev(src, ('weapon report %s not enforced",
    "    if false then\n        logPlayerDev(src, ('weapon report %s not enforced",
    /unproven/],
  // The grace is the whole point: a late observation has to be able to attribute the weapon.
  ["if entry ~= nil and P.timerReached(now, entry.dueAt) then", "if entry ~= nil and true then",
    /no ban yet|one millisecond early|late attribution/],
  // The decision has to look again; the attribution may have arrived while the report waited.
  ["    if P.weaponAttributedFor(src, hash)\n        or P.hasGameplayBypass(src, 'AntiWeaponSpawner')",
    "    if false\n        or P.hasGameplayBypass(src, 'AntiWeaponSpawner')",
    /late attribution|own loadout attributed while waiting/],
  // A synthetic resolution while the gate is closed must not become permanent once it opens.
  ["resourceState = WailsSessionSecurityPrivate.weaponAttributionSeenAt == nil and 'started' or nil",
    "resourceState = 'started'", /re-armed/],
  // Policy may change while waiting.
  ["    if detectionConfig['AntiWeaponSpawner'] ~= true then\n        P.resolveWeaponSuspicionOnClient(src, hash)\n        return\n    end",
    "", /detection switched off/],
  // Every exit from decideWeaponSuspicion must resolve the client, same as its sibling branches -
  // removing just the resolve call (keeping the early return) leaves an honest player's weapon
  // disarmed forever with no ban to explain it and nothing that ever undoes it.
  ["    if detectionConfig['AntiWeaponSpawner'] ~= true then\n        P.resolveWeaponSuspicionOnClient(src, hash)\n        return\n    end",
    "    if detectionConfig['AntiWeaponSpawner'] ~= true then\n        return\n    end",
    /still resolved/],
  // A repeat must not reset the clock.
  ["if pending.byHash[hash] == nil then\n        if pending.count >= P.weaponArbitration.maxPending then",
    "do\n        if pending.count >= P.weaponArbitration.maxPending then",
    /repeated report/],
  // Unbounded queueing would swallow the report of a player producing dozens of weapons, and
  // overflow must still get the liveness gate rather than falling to the pre-fix ban path.
  [`        if pending.count >= P.weaponArbitration.maxPending then
            -- Overflow is judged now instead of queued (see maxPending's own comment), but "now"
            -- must still mean arbitration's judgment, not a silent drop to the pre-fix unconditional
            -- ban path with none of this function's protection. The liveness gate is the one check
            -- that still applies immediately; only it, not the 10s grace, since the whole point of
            -- the cap is to not wait on a player already producing more distinct weapons than one
            -- legitimate loadout does.
            if P.weaponAttributionSeenAt == nil then
                logPlayerDev(src, ('weapon report %s not enforced: pending queue full and no weapon attribution has been seen on this server since it started'):format(weaponName))
                P.noteUnprovenWeaponReport(src, weaponName)
                acknowledge()
                P.resolveWeaponSuspicionOnClient(src, hash)
                return true
            end
            return false
        end
`, "", /overflow|queue fills to its bound/],
  // On overflow, the liveness gate must still be applied - removing just that check reverts to the
  // pre-fix behaviour of banning immediately regardless of whether the channel is even proven.
  ["            if P.weaponAttributionSeenAt == nil then\n                logPlayerDev(src, ('weapon report %s not enforced: pending queue full",
    "            if false then\n                logPlayerDev(src, ('weapon report %s not enforced: pending queue full",
    /unproven overflow/],
  // Modular arithmetic on the game timer.
  ["function WailsSessionSecurityPrivate.timerReached(now, deadline)\n    return WailsSessionSecurityPrivate.timerDelta(now, deadline) >= 0\nend",
    "function WailsSessionSecurityPrivate.timerReached(now, deadline)\n    return now >= deadline\nend",
    /wrapped deadline/],
  // The verdict: each skip is what keeps one class of honest player out of the ban.
  ["    elseif mismatch.replicated == P.unarmedWeaponHash then\n        skipped = 'the server sees nothing held'",
    "    elseif false then\n        skipped = 'the server sees nothing held'", /server sees nothing held/],
  ["    elseif P.weaponAttributedFor(src, mismatch.replicated) then\n        skipped = 'the weapon the server sees is attributed'",
    "    elseif false then\n        skipped = 'the weapon the server sees is attributed'", /is attributed/],
  ["    elseif P.weaponAttributionSeenAt == nil then\n        -- Same liveness gate",
    "    elseif false then\n        -- Same liveness gate", /gate closed/],
  ["    if serverOnFoot ~= true or serverAlive ~= true then", "    if false then", /SERVER|unknown vehicle/],
  // The snapshot at each level of processWeaponSuspicions is what keeps a concurrent insert from
  // corrupting an in-progress pairs() traversal (real Lua 5.4 throws for this; fengari tolerates
  // it and would instead visit/ban the injected entry within the same pass, which is exactly what
  // the two new checks below catch).
  [`            local hashes = {}
                for hash in pairs(pending.byHash) do hashes[#hashes + 1] = hash end
                for _, hash in ipairs(hashes) do
                    local entry = pending.byHash[hash]
                    if entry ~= nil and P.timerReached(now, entry.dueAt) then`,
    `            for hash, entry in pairs(pending.byHash) do
                    if entry ~= nil and P.timerReached(now, entry.dueAt) then`,
    // fengari DOES reproduce "invalid key to 'next'" for this exact shape (numeric hash-part keys,
    // matching production's weapon hashes) - direct confirmation of the crash, not just the
    // VM-independent property.
    /never bans an entry inserted during that same pass|invalid key to 'next'/],
  [`    local srcs = {}
    for src in pairs(P.pendingWeaponSuspicions) do srcs[#srcs + 1] = src end
    for _, src in ipairs(srcs) do
        local pending = P.pendingWeaponSuspicions[src]
        if type(pending) == 'table' then`,
    `    for src, pending in pairs(P.pendingWeaponSuspicions) do
        if type(pending) == 'table' then`,
    /outer loop: a new player inserted mid-pass is not banned in that same pass/],
  // A judged mismatch must not be judged again on the next sample.
  ["    if state.judgedAt ~= nil and P.timerElapsed(now, state.judgedAt) < limits.rejudgeMs then\n        return false\n    end", "", /not judged again/],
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
  `Weapon inventory arbitration and held-weapon comparison (real Lua VM): PASS (${cases} cases, ${mutations.length} rejected mutations; mirror, decision-time liveness gate, server-clock grace, epoch/wrap handling, held-weapon verdict, source relations)`,
);
