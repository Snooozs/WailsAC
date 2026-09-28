import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { lua, lauxlib, lualib, to_luastring, to_jsstring } from "fengari";

const server = readFileSync(new URL("../Wails/stuff/server/server.lua", import.meta.url), "utf8").replace(/\r\n?/g, "\n");
const client = readFileSync(new URL("../Wails/stuff/client/client.lua", import.meta.url), "utf8").replace(/\r\n?/g, "\n");

function extract(source, start, end, label) {
  const first = source.indexOf(start);
  assert.ok(first >= 0, `missing start marker (${label}): ${start}`);
  const last = source.indexOf(end, first + start.length);
  assert.ok(last > first, `missing end marker (${label}): ${end}`);
  return source.slice(first, last + end.length);
}

// ---- Idea 1: server-side sustained low-speed NoClip drift accumulator -----------------------------
// Removed 2026-09-22: kept producing false bans on clean players (first "19.6m over 4.4s", patched
// with a post-admission grace below; then "23.0m over 4.8s" on an already-settled player) and was
// pulled entirely rather than tuned again. `noClipDriftDistance`/`noClipDriftMs`/
// `noClipDriftCandidate`/the `noclip-drift` strike key no longer exist in server.lua.
assert.doesNotMatch(server, /noClipDriftDistance|noClipDriftCandidate|noclip-drift/,
  "the sustained low-speed drift accumulator was removed after repeated false bans - it must not come back");

// ---- Admission grace for the on-foot NoClip correlation -----------------------------------------
// The grace itself predates and outlives the drift accumulator above: it still gates the vertical/
// horizontal OneSync on-foot candidates via noClipStableOnFoot, so it stays even though the drift
// candidate that motivated it is gone.
assert.match(
  server,
  /admittedAt = \{\},/,
  "WailsSessionSecurityPrivate must track a per-source admission timestamp",
);
assert.match(
  server,
  /admitted = true,\s*\}\)\s*WailsSessionSecurityPrivate\.admittedAt\[src\] = acceptedAt/,
  "admittedAt must be stamped at the same server-authoritative moment session_gate's admitted=true is sent, after restorePlayerFromSoloSession succeeded - not on connect or on first heartbeat",
);
assert.match(
  server,
  /trustedMovement\[src\] = nil\s*serverMovementStrikes\[src\] = nil\s*pedIdentityStrikes\[src\] = nil\s*WailsSessionSecurityPrivate\.admittedAt\[src\] = nil/,
  "admittedAt must be cleared alongside the other movement-correlation state on disconnect (clearPlayerState), or a reconnecting source id could reuse a stale grace window",
);
assert.match(
  server,
  /local admittedAt = WailsSessionSecurityPrivate\.admittedAt\[src\]\s*local pastAdmissionGrace = type\(admittedAt\) ~= 'number'\s*or WailsSessionSecurityPrivate\.timerElapsed\(now, admittedAt\) >= 10000/,
  "an unset admittedAt (e.g. a pre-fix connection still active across a resource restart) must NOT grant an exemption - only a recorded, recent admission does",
);
assert.match(
  server,
  /\) >= 3000\s*and pastAdmissionGrace/,
  "the admission grace must be folded into noClipStableOnFoot itself, so it gates vertical/horizontal together rather than needing a separate check at each call site",
);

// ---- Idea 2: client-side wall-probe (V16) -------------------------------------------------------
// Removed 2026-09-22: never verified against real GTA geometry and pulled before any customer
// exposure. StartShapeTestCapsule, wallProbeRun and the V16 block no longer exist in client.lua
// (GetShapeTestResult is back, but only for the AntiWallHits line-of-sight probe on a hit).
assert.doesNotMatch(client, /StartShapeTestCapsule|wallProbeRun|V16/,
  "the geometry-aware wall-probe (V16) was removed and must not come back");

// ---- Idea 3: vehicle NoClip ----------------------------------------------------------------------
assert.match(
  client,
  /if enabled\('NoClip'\) and driver and not hasGrant\('vehicle'\)\s*and native\('GetEntityCollisionDisabled', false, vehicle\) == true[\s\S]*?confirm\(\s*'NoClip', 'vehicle-noclip', 3, 10000,/,
  "the client vehicle-noclip check must ride the NoClip switch, require the driver's seat and respect the 'vehicle' grant, same as its AntiVehicleGodmode/AntiVehicleRepair siblings",
);
assert.match(
  server,
  /vehiclePosition = \{ x = vx, y = vy, z = vz \}/,
  "readTrustedPlayerState must expose vehicle.position for the server-side vehicle-noclip correlation",
);
assert.match(
  server,
  /current\.status == 'IN_VEHICLE' and current\.vehicle\s*and current\.vehicle\.position[\s\S]*?vehicleNoClipStableSince/,
  "the vehicle correlation must gate on IN_VEHICLE + a known vehicle position, mirroring the ped on-foot stability latch",
);
assert.match(
  server,
  /elseif vehicleNoClipCandidate then\s*local confirmed = strikeState\(serverMovementStrikes, src, 'vehicle-noclip', 3, 10000\)[\s\S]*?ban\(src, 'NoClip',/,
  "a vehicle-noclip candidate must go through the same strikeState confirmation and ban() (bypass/enabled-aware) path as every other server movement candidate",
);

// ---- Idea 4: client telemetry vs. OneSync divergence ---------------------------------------------
assert.match(client, /health = protectedDynamicFunctions\.GetEntityHealth\(ped\),/,
  "the live_state sender must send the ped's own health for the telemetry-divergence comparison");
assert.match(client, /state\.position = \{ x = pedCoords\.x, y = pedCoords\.y, z = pedCoords\.z \}/,
  "the live_state sender must send the ped's own position for the telemetry-divergence comparison");
assert.match(
  server,
  /if type\(data\.health\) == 'number' and data\.health == data\.health[\s\S]*?state\.health = data\.health/,
  "sanitizeClientLiveState must validate health with the same NaN guard as its other numeric fields",
);
assert.match(
  server,
  /if type\(data\.position\) == 'table' then[\s\S]*?px == px and py == py and pz == pz[\s\S]*?state\.position = \{ x = px, y = py, z = pz \}/,
  "sanitizeClientLiveState must validate position with a NaN/Inf guard before accepting it",
);

const telemetryDivergenceBlock = extract(
  server,
  "-- BEGIN client telemetry vs. OneSync divergence",
  "-- END client telemetry vs. OneSync divergence",
  "telemetry divergence helper",
);
assert.match(telemetryDivergenceBlock, /freshMs = 4000,\s*spanMs = 8000,\s*rejudgeMs = 60000,/);
assert.match(telemetryDivergenceBlock, /function WailsSessionSecurityPrivate\.observeTelemetryDivergence\(src, kind, isDifferent, now, spanMs\)/);

// Only one direction may ever ban per kind - the reverse looks like replication lag/ping and must
// never be part of the comparison at all.
assert.match(server, /current\.speed > 8\.0 and live\.speed < 2\.0/,
  "speed divergence must only judge OneSync-high/claim-low, never the reverse");
assert.doesNotMatch(server, /live\.speed > [\d.]+ and current\.speed < /,
  "speed divergence must never also judge claim-high/OneSync-low (that is what replication lag looks like)");
assert.match(server, /current\.vehicle\.speed > 8\.0 and live\.vehicle\.speed < 2\.0/);
assert.match(server, /current\.health < 30 and liveHealthNormalized > 70/,
  "health divergence must only judge OneSync-low/claim-high, never the reverse");
assert.doesNotMatch(server, /liveHealthNormalized < [\d.]+ and current\.health > /);
assert.match(
  server,
  /current\.status == 'ON_FOOT' and type\(current\.speed\) == 'number'\s*and current\.speed < 2\.0 and type\(current\.position\) == 'table'/,
  "position divergence must only be judged while the server itself sees the player roughly stationary, or a fast-moving player's stale claim would look identical to a lie",
);

for (const [kind, grantCategory, detectionType] of [
  ["speed", "'movement'", "'SpeedHack'"],
  ["vehicleSpeed", "'movement'", "'SpeedHack'"],
  ["position", "'movement'", "'Teleport'"],
  ["health", "'protection'", "'AntiInfiniteRefill'"],
]) {
  assert.match(
    server,
    new RegExp(`hasActionGrant\\(src, ${grantCategory}\\)[\\s\\S]*?observeTelemetryDivergence\\(src, '${kind}',`),
    `${kind} must respect an open ${grantCategory} action grant before ever reaching observeTelemetryDivergence`,
  );
  assert.match(
    server,
    new RegExp(`observeTelemetryDivergence\\(src, '${kind}',[\\s\\S]*?ban\\(src, ${detectionType},`),
    `${kind} must ban through ban() (bypass/enabled-aware) under ${detectionType}, not a raw reportAndBanPlayer`,
  );
}

// ---- Idea 5: client-side frozen-height signature + server-side OneSync corroboration -------------
// A hooked/stubbed GetEntityHeightAboveGround can defeat the existing height-bypass check (which
// only compares the native to a raycast) by simply always returning the same value. This catches
// the hook directly: the native stops moving while the ped's actual world Z keeps moving away from
// where the native last changed. Corroborated server-side against OneSync before it can ever ban,
// same shape as the existing AntiVehicleGodmode branch.
assert.match(
  client,
  /if legacyNc\.heightFreezeValue == nil\s*or Trusted\.math\.abs\(height - legacyNc\.heightFreezeValue\) >= 0\.05\s*then\s*legacyNc\.heightFreezeValue = height\s*legacyNc\.heightFreezeZ = coords\.z/,
  "the frozen-height baseline must only move while the native's own reading actually changes - otherwise every cycle would rebaseline and dz could never accumulate",
);
assert.match(
  client,
  /elseif legacyNc\.heightFreezeZ\s*and Trusted\.math\.abs\(coords\.z - legacyNc\.heightFreezeZ\) > 1\.0\s*then\s*legacyNcStrike\(\s*'height-freeze',\s*3,\s*LEGACY_NC_CONFIRM_WINDOW_MS,/,
  "the frozen-height strike must require the real Z to have moved more than 1m away from the frozen native reading, and use the same 3-in-window confirmation as height-bypass",
);
assert.match(
  client,
  /not inVehicle and not dead and not onVehicle and not jumping and not climbing\s*and not falling and not ragdoll and not waterExempt\s*and legacyNcNative\('IsEntityInAir', false, ped\) == true\s*then/,
  "the frozen-height check must use the same exemption set as height-bypass, plus water/swimming, and only judge an airborne ped: on the ground the reading is constant by definition, so any ramp was a false ban",
);
assert.match(
  client,
  /else\s*legacyNc\.heightFreezeValue = nil\s*legacyNc\.heightFreezeZ = nil\s*end\s*\n\s*if inVehicle and vehicle == 0/,
  "leaving the exempt-free state must drop the frozen-height baseline instead of letting it carry across an exemption (e.g. a vehicle entry)",
);
assert.match(
  client,
  /legacyNc\.heightFreezeValue = nil\s*legacyNc\.heightFreezeZ = nil\s*end\s*\n\s*local function legitimateLegacyMovement/,
  "resetLegacyNc must also clear the frozen-height baseline, like every other legacyNc field",
);

assert.match(
  server,
  /if detectionType == 'NoClip' and type\(reason\) == 'string'\s*and reason:find\('Legacy NoClip frozen height-above-ground', 1, true\)\s*then/,
  "the server must single out the ped frozen-height reason specifically (by its exact 'Legacy NoClip' prefix), not corroborate every 'NoClip' report or the vehicle sibling below - the other legacy NoClip signatures are unaffected by this gate",
);
const heightFreezeCorroboration = extract(
  server,
  "if detectionType == 'NoClip' and type(reason) == 'string'",
  "\n    end\n\n    -- Vehicle mirror of the frozen-height corroboration above",
  "frozen-height corroboration branch",
);
assert.match(
  heightFreezeCorroboration,
  /cached\.connectionEpoch == WailsSessionSecurityPrivate\.ensureConnectionEpoch\(src\)/,
  "a cached sample from a previous connection (reconnect under the same numeric source id) must never corroborate a report from the new one",
);
assert.match(
  heightFreezeCorroboration,
  /WailsSessionSecurityPrivate\.timerElapsed\(GetGameTimer\(\), cached\.sampledAt\) <= 6000/,
  "a stale cached sample must not corroborate - it would compare against a position from long before this specific NoClip episode",
);
assert.match(
  heightFreezeCorroboration,
  /observedDz = fresh\.position\.z - cached\.position\.z\s*corroborated = math\.abs\(observedDz\) > 1\.0/,
  "corroboration must require the server's own OneSync Z (cached-then-fresh) to have actually moved, mirroring the client's own 1m threshold",
);
assert.match(
  heightFreezeCorroboration,
  /if not corroborated then\s*logPlayerDev\(/,
  "an uncorroborated report must be visible in dev logs, same as the AntiVehicleGodmode/Teleport candidates",
);
assert.match(
  heightFreezeCorroboration,
  /acknowledgeDurableDetectionReport\(src, reportId\)\s*return\s*end/,
  "an uncorroborated report must ACK the client's durable witness and return before the generic reportAndBanPlayer fallthrough - it must never ban on the client's word alone",
);
assert.doesNotMatch(
  heightFreezeCorroboration.split("if not corroborated then")[0],
  /reportAndBanPlayer|ban\(/,
  "the branch must not be able to ban before the corroboration check itself has run",
);

assert.match(
  server,
  /local trustedMovement = \{\}[\s\S]{0,300}WailsSessionSecurityPrivate\.trustedMovement = trustedMovement/,
  "trustedMovement must be exposed by reference so handleSecureDetectionReport (defined earlier in the file, unable to see this later local) can read the sampleMovement loop's cached snapshot",
);
assert.match(
  server,
  /local trustedGetTrustedPlayerState = readTrustedPlayerState[\s\S]{0,300}WailsSessionSecurityPrivate\.trustedGetTrustedPlayerState = trustedGetTrustedPlayerState/,
  "trustedGetTrustedPlayerState must be exposed by reference too, using the trusted alias (not the public, later-frozen Wails.GetTrustedPlayerState slot) for the fresh 'after' read",
);

// ---- Idea 6: vehicle mirror of the frozen-height signature ---------------------------------------
// Same hook-defeats-a-single-comparison problem as Idea 5, but for the occupied vehicle: the
// existing vehicle-noclip check only catches a native that disagrees with one-tick displacement,
// so a native frozen at its last (or a fixed 0.00) reading defeats it without lying about anything
// else.
assert.match(
  client,
  /if state\.vehicleHeightFreezeValue == nil\s*or Trusted\.math\.abs\(vehicleHeight - state\.vehicleHeightFreezeValue\) >= 0\.05\s*then\s*state\.vehicleHeightFreezeValue = vehicleHeight\s*state\.vehicleHeightFreezeZ = vehicleCoords\.z/,
  "the vehicle frozen-height baseline must only move while the native's own reading actually changes, same rule as the ped version",
);
assert.match(
  client,
  /elseif state\.vehicleHeightFreezeZ\s*and Trusted\.math\.abs\(vehicleCoords\.z - state\.vehicleHeightFreezeZ\) > 1\.0\s*then\s*confirm\(\s*'NoClip', 'vehicle-height-freeze', 3, 10000,/,
  "the vehicle strike must require the vehicle's real Z to have moved more than 1m away from the frozen native reading, gated through confirm() (bypass/grant-aware) like every other vehicle check in this sampler",
);
assert.match(
  client,
  /if enabled\('NoClip'\) and driver and not hasGrant\('vehicle'\) and vehicleCoords\s*and native\('IsEntityInAir', false, vehicle\) == true\s*and native\('IsVehicleOnAllWheels', true, vehicle\) == false\s*then[\s\S]{0,80}local vehicleHeight = native\('GetEntityHeightAboveGround', 0\.0, vehicle\)/,
  "the vehicle check must require the driver's seat, an open 'vehicle' grant check, a valid coordinate read and an airborne vehicle before ever sampling the native: a vehicle on its wheels holds a constant reading by definition, so driving any slope was a false ban",
);
assert.match(
  client,
  /else\s*state\.vehicleHeightFreezeValue = nil\s*state\.vehicleHeightFreezeZ = nil\s*end\s*\n\s*if enabled\('AntiVehicleFuel'\)/,
  "leaving the guarded state (no driver seat, an active grant, or a failed coordinate read) must drop the baseline instead of letting it carry across",
);
// The baseline must also be dropped on every path that already resets the sibling vehicle-tracking
// fields (lastVehicleEngineHealth/lastVehicleColour): a vehicle swap, leaving the vehicle entirely,
// and the ped-generation reset. Three distinct reset sites, one assertion each - this is exactly the
// kind of state-carry-across-a-reset mistake AGENTS.md's "Fünf bestätigte Fallen" warns about.
assert.match(
  client,
  /state\.vehicleColourWindowAt = detectionNow\s*state\.vehicleHeightFreezeValue = nil\s*state\.vehicleHeightFreezeZ = nil\s*end/,
  "a vehicle swap (vehicle ~= previousVehicle) must drop the vehicle frozen-height baseline, like the engine-health/colour tracking it sits next to",
);
assert.match(
  client,
  /state\.lastVehiclePlate = nil\s*state\.vehicleHeightFreezeValue = nil\s*state\.vehicleHeightFreezeZ = nil\s*end/,
  "leaving the vehicle entirely must drop the vehicle frozen-height baseline",
);
assert.match(
  client,
  /state\.vehicleColourWindowAt = 0\s*state\.vehicleHeightFreezeValue = nil\s*state\.vehicleHeightFreezeZ = nil\s*state\.lastArmourValue = nil/,
  "the ped-generation reset path must also drop the vehicle frozen-height baseline, or it survives a character switch into a different vehicle context",
);

assert.match(
  server,
  /if detectionType == 'NoClip' and type\(reason\) == 'string'\s*and reason:find\('Occupied vehicle frozen height-above-ground', 1, true\)\s*then/,
  "the server must single out the vehicle frozen-height reason specifically, by its exact 'Occupied vehicle' prefix",
);
const vehicleHeightFreezeCorroboration = extract(
  server,
  "-- Vehicle mirror of the frozen-height corroboration above",
  "\n    end\n\n    -- AntiCheatTamper returned",
  "vehicle frozen-height corroboration branch",
);
assert.match(
  vehicleHeightFreezeCorroboration,
  /cached\.status == 'IN_VEHICLE'[\s\S]{0,200}cached\.vehicle\.position\.z/,
  "the cached snapshot must actually be an IN_VEHICLE sample with a known vehicle position before it can corroborate anything",
);
assert.match(
  vehicleHeightFreezeCorroboration,
  /fresh\.status == 'IN_VEHICLE'[\s\S]{0,200}fresh\.vehicle\.position\.z/,
  "the fresh read must also be IN_VEHICLE with a known vehicle position - a player who has since exited the vehicle cannot corroborate a vehicle-height claim",
);
assert.match(
  vehicleHeightFreezeCorroboration,
  /observedDz = fresh\.vehicle\.position\.z - cached\.vehicle\.position\.z\s*corroborated = math\.abs\(observedDz\) > 1\.0/,
  "corroboration must compare the vehicle's own OneSync Z (cached-then-fresh), not the ped's - the ped can sit still inside a vehicle whose own Z is moving, and vice versa while jumping out",
);
assert.match(
  vehicleHeightFreezeCorroboration,
  /cached\.connectionEpoch == WailsSessionSecurityPrivate\.ensureConnectionEpoch\(src\)/,
  "a cached sample from a previous connection must never corroborate a report from a new one, same as the ped branch",
);
assert.match(
  vehicleHeightFreezeCorroboration,
  /WailsSessionSecurityPrivate\.timerElapsed\(GetGameTimer\(\), cached\.sampledAt\) <= 6000/,
  "a stale cached sample must not corroborate, same freshness bound as the ped branch",
);
assert.match(
  vehicleHeightFreezeCorroboration,
  /if not corroborated then\s*logPlayerDev\(/,
  "an uncorroborated vehicle candidate must be dev-logged, same as every other corroborated branch here",
);
assert.match(
  vehicleHeightFreezeCorroboration,
  /acknowledgeDurableDetectionReport\(src, reportId\)\s*return\s*end/,
  "an uncorroborated vehicle candidate must ACK and return before the generic reportAndBanPlayer fallthrough, never ban on the client's word alone",
);
assert.doesNotMatch(
  vehicleHeightFreezeCorroboration.split("if not corroborated then")[0],
  /reportAndBanPlayer|ban\(/,
  "the vehicle branch must not be able to ban before its own corroboration check has run",
);

// ---- Behavioural test: observeTelemetryDivergence in a real Lua VM ------------------------------
const timerHelpers = extract(
  server,
  "function WailsSessionSecurityPrivate.timerDelta(later, earlier)",
  "    return epoch\nend",
  "timer/epoch helpers",
);

const program = `
local cases = 0
local function check(label, actual, expected)
    cases = cases + 1
    if actual ~= expected then
        error(label .. ': got ' .. tostring(actual) .. ', expected ' .. tostring(expected), 0)
    end
end

local WailsSessionSecurityPrivate = {
    timerModulus = 4294967296,
    timerHalfRange = 2147483648,
    connectionEpochs = {},
    nextConnectionEpoch = 0,
}

${timerHelpers}
${telemetryDivergenceBlock}

local P = WailsSessionSecurityPrivate
P.ensureConnectionEpoch(1)
P.ensureConnectionEpoch(2)

-- Never different: never judges.
for now = 1000, 1000 + P.telemetryClaimLimits.spanMs + 5000, 1000 do
    check('never-different', P.observeTelemetryDivergence(1, 'speed', false, now), false)
end

-- Different, but for less than spanMs: must not judge yet.
local base = 50000
check('short-run-1', P.observeTelemetryDivergence(1, 'speed', true, base), false)
check('short-run-2', P.observeTelemetryDivergence(1, 'speed', true, base + P.telemetryClaimLimits.spanMs - 1), false)

-- Continuing past spanMs judges exactly once, then enters the rejudge cooldown. Firing resets
-- mismatchSince, so the very next sample starts a fresh accumulation window (mirrors
-- observeHeldWeaponClaim's noticeAt/mismatchSince shape exactly).
local confirmedAt = base + P.telemetryClaimLimits.spanMs
check('confirmed', P.observeTelemetryDivergence(1, 'speed', true, confirmedAt), true)
check('post-ban-fresh-window-starts', P.observeTelemetryDivergence(1, 'speed', true, confirmedAt + 1), false)

-- The new window's own span (from confirmedAt+1) is long satisfied by the time the rejudge
-- cooldown (from confirmedAt) is one tick from expiring, so only the cooldown is still blocking.
local justBeforeCooldownExpires = confirmedAt + P.telemetryClaimLimits.rejudgeMs - 1
check('cooldown-still-blocks', P.observeTelemetryDivergence(1, 'speed', true, justBeforeCooldownExpires), false)

-- Once the rejudge cooldown clears, a divergence that has persisted continuously the whole time
-- fires again immediately - mismatchSince was never cleared while the cooldown blocked it, so it
-- does not need to restart its span from the moment the cooldown cleared.
local cooldownExpires = confirmedAt + P.telemetryClaimLimits.rejudgeMs
check('fires-again-once-cooldown-clears', P.observeTelemetryDivergence(1, 'speed', true, cooldownExpires), true)

-- A single clean sample mid-run resets the accumulation entirely. The clean sample itself only
-- clears mismatchSince; the next true call establishes a brand new baseline (and itself still
-- returns false) rather than resuming the 6000ms that had already elapsed before the clean sample.
local resetBase = 200000
check('reset-run-1', P.observeTelemetryDivergence(2, 'speed', true, resetBase), false)
check('reset-run-2', P.observeTelemetryDivergence(2, 'speed', true, resetBase + 4000), false)
check('reset-clean-sample', P.observeTelemetryDivergence(2, 'speed', false, resetBase + 6000), false)
local newBaseline = resetBase + 6000 + 1000
check('reset-run-establishes-new-baseline', P.observeTelemetryDivergence(2, 'speed', true, newBaseline), false)
check('reset-run-must-not-confirm-early', P.observeTelemetryDivergence(2, 'speed', true, newBaseline + P.telemetryClaimLimits.spanMs - 1), false)
check('reset-run-confirms-after-full-span', P.observeTelemetryDivergence(2, 'speed', true, newBaseline + P.telemetryClaimLimits.spanMs), true)

-- An explicit spanMs (replicated-state lanes) replaces the default in both directions, and a kind
-- with its own span never shares state with another kind of the same player.
local longSpan = P.telemetryClaimLimits.spanMs * 2
local spanBase = 400000
check('custom-span-start', P.observeTelemetryDivergence(1, 'freecam', true, spanBase, longSpan), false)
check('custom-span-default-not-enough', P.observeTelemetryDivergence(1, 'freecam', true, spanBase + P.telemetryClaimLimits.spanMs, longSpan), false)
check('custom-span-confirms', P.observeTelemetryDivergence(1, 'freecam', true, spanBase + longSpan, longSpan), true)
check('short-span-start', P.observeTelemetryDivergence(1, 'flag', true, spanBase, 1000), false)
check('short-span-confirms-early', P.observeTelemetryDivergence(1, 'flag', true, spanBase + 1000, 1000), true)

-- Different kinds for the same src are independent state machines: 'speed' having already
-- accumulated a full spanMs must not let a brand new 'position' run fire on its very first sample.
local kindBase = 400000
check('kind-speed-1', P.observeTelemetryDivergence(1, 'speed', true, kindBase), false)
check('kind-position-does-not-inherit-speed-time', P.observeTelemetryDivergence(1, 'position', true, kindBase + P.telemetryClaimLimits.spanMs), false)
check('kind-speed-confirms-on-its-own-schedule', P.observeTelemetryDivergence(1, 'speed', true, kindBase + P.telemetryClaimLimits.spanMs), true)

-- A connection-epoch change (reconnect under the same numeric source id) must not inherit a
-- half-accumulated run from the previous connection.
local epochBase = 600000
check('epoch-run-1', P.observeTelemetryDivergence(1, 'health', true, epochBase), false)
P.connectionEpochs[1] = P.connectionEpochs[1] + 1
check('epoch-reset-must-not-inherit', P.observeTelemetryDivergence(1, 'health', true, epochBase + P.telemetryClaimLimits.spanMs), false)

return cases
`;

const L = lauxlib.luaL_newstate();
lualib.luaL_openlibs(L);
const status = lauxlib.luaL_dostring(L, to_luastring(program));
if (status !== lua.LUA_OK) {
  throw new Error(`observeTelemetryDivergence vector failed: ${to_jsstring(lua.lua_tostring(L, -1))}`);
}
const caseCount = lua.lua_tonumber(L, -1);
assert.ok(caseCount >= 15, `expected at least 15 cases, ran ${caseCount}`);

console.log(`NoClip drift/wall-probe/vehicle structural checks and observeTelemetryDivergence: PASS (${caseCount} VM cases)`);

// ---- NoClip V10 and a ragdoll another body started (live false ban 2026-09-28) -----------------
// The shipped noClipV1V15 worker, run in a real Lua VM against a stubbed ped. A player whose ped
// another player clipped into was launched, tumbled for more than three samples and was banned by
// V10. A ragdoll whose onset has a foreign ped or a vehicle at hand is a transition (settle
// window); a ragdoll with nothing around still bans after three consecutive samples.
const noClipWorker = extract(client, "threadRuntime.create(function()\n    local state = {\n        ped = 0,", "end, 'noClipV1V15')", "noClipV1V15 worker");
const v10Program = `
local cases = 0
local function check(label, actual, expected)
    cases = cases + 1
    if actual ~= expected then error(label .. ': got ' .. tostring(actual) .. ', expected ' .. tostring(expected), 0) end
end
local V = {}
local function vec(x, y, z) return setmetatable({ x = x, y = y, z = z }, V) end
V.__sub = function(a, b) return vec(a.x - b.x, a.y - b.y, a.z - b.z) end
V.__len = function(a) return math.sqrt(a.x * a.x + a.y * a.y + a.z * a.z) end

local clock, world, bans = 100000, nil, {}
local function reset()
    clock, bans = clock + 100000, {}
    world = { coords = vec(0, 0, 0), ragdoll = false, peds = {}, vehicles = {} }
end
local function signature(on) world.ragdoll, world.falling, world.ragdollTask, world.running = on, on, on, on end
local natives = {
    PlayerPedId = function() return 1 end, PlayerId = function() return 1 end,
    DoesEntityExist = function() return true end, IsPedDeadOrDying = function() return false end,
    IsPedInAnyVehicle = function() return false end, IsCutscenePlaying = function() return false end,
    IsPlayerSwitchInProgress = function() return false end, IsEntityPositionFrozen = function() return false end,
    GetEntityHeightAboveGround = function() return 0.5 end, GetEntityVelocity = function() return vec(0, 0, 0) end,
    GetEntityCoords = function(e)
        if e == 1 then return world.coords end
        return (world.peds[e] or world.vehicles[e]).pos
    end,
    GetGameTimer = function() return clock end,
    IsPedClimbing = function() return false end, IsPlayerClimbing = function() return false end,
    GetEntityCollisionDisabled = function() return false end, GetEntityMatrix = function() return nil end,
    GetFinalRenderedCamCoord = function() return nil end, GetFollowPedCamViewMode = function() return 0 end,
    IsPedRagdoll = function() return world.ragdoll end, IsPedFalling = function() return world.falling == true end,
    IsPedRunningRagdollTask = function() return world.ragdollTask == true end, CanPedRagdoll = function() return true end,
    IsPedRunning = function() return world.running == true end, IsPedWalking = function() return false end,
    IsEntityInWater = function() return false end, IsPedSwimming = function() return false end,
    IsPedGettingUp = function() return false end, IsPedOnFoot = function() return true end,
    IsEntityInAir = function() return true end, IsPedJumping = function() return false end,
    IsPedVaulting = function() return false end,
    GetGamePool = function(kind)
        local list = {}
        for handle in pairs(kind == 'CPed' and world.peds or world.vehicles) do list[#list + 1] = handle end
        if kind == 'CPed' then list[#list + 1] = 1 end
        table.sort(list)
        return list
    end,
    GetEntitySpeed = function(e) return world.vehicles[e].speed or 0.0 end,
}
function privatePinnedNative(name) return natives[name] or error('unpinned native ' .. name, 0) end
Trusted = { pcall = pcall, ipairs = ipairs, math = math, Citizen = { Wait = function() end } }
function trustedBanPlayer(kind, reason) bans[#bans + 1] = reason end
function isDetectionEnabled() return true end
function waitForGameplayDetection() coroutine.yield() end
function commitGameplayDetection(_, ok, err) if not ok then error('noclip cycle failed: ' .. tostring(err), 0) end end
clientFullyInitialized = true
local worker
threadRuntime = { create = function(fn) worker = fn end }
local function install()
${noClipWorker}
    local co = coroutine.create(worker)
    assert(coroutine.resume(co))
    return function(times)
        for _ = 1, times or 1 do
            clock = clock + 1000
            local ok, err = coroutine.resume(co)
            if not ok then error(err, 0) end
        end
    end
end
local function v10Bans()
    local count = 0
    for _, reason in ipairs(bans) do if reason:find('V10', 1, true) then count = count + 1 end end
    return count
end

-- Noclip ragdoll with nothing around: still bans on the third consecutive sample.
reset()
local sample = install()
sample(10)
signature(true)
world.coords = vec(3, 0, 0)
sample(2)
check('two samples are not a confirmation', v10Bans(), 0)
sample(1)
check('an unexplained ragdoll run still bans (V10)', v10Bans(), 1)

-- The live case: another ped stands where this one was a sample ago, this one is launched away.
reset()
sample = install()
sample(10)
world.peds[2] = { pos = vec(0.3, 0, 0) }
signature(true)
world.coords = vec(15, 0, 4)
for step = 1, 8 do
    world.coords = vec(15 + step * 3, 0, 4)
    sample(1)
end
check('a ragdoll a clipped-in ped started never bans', #bans, 0)
signature(false)
sample(12)
check('nor on the samples after it', #bans, 0)
-- The worker is not disabled afterwards: a later unexplained ragdoll bans again.
world.peds = {}
signature(true)
sample(3)
check('V10 judges again once the external ragdoll is over', v10Bans(), 1)

-- A car that threw the player: moving, still close to where the player was.
reset()
sample = install()
sample(10)
world.vehicles[500] = { pos = vec(20, 0, 0), speed = 15.0 }
signature(true)
world.coords = vec(12, 0, 1)
sample(6)
check('a ragdoll a moving car started never bans', #bans, 0)

-- A parked car only reached later in the ragdoll is no excuse: only the onset counts.
reset()
sample = install()
sample(10)
signature(true)
world.coords = vec(3, 0, 0)
sample(1)
world.vehicles[501] = { pos = vec(4, 0, 0), speed = 0.0 }
sample(2)
check('contact after the onset excuses nothing', v10Bans(), 1)

-- The excuse runs out: a ragdoll that never ends is judged again after the cap plus the window.
reset()
sample = install()
sample(10)
world.peds[2] = { pos = vec(0.3, 0, 0) }
signature(true)
world.coords = vec(15, 0, 0)
sample(20)
check('within the cap nothing is judged', #bans, 0)
sample(12)
check('a ragdoll held past the cap is judged again', v10Bans() >= 1, true)
return cases
`;
{
  const V = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(V);
  const v10Status = lauxlib.luaL_dostring(V, to_luastring(v10Program));
  if (v10Status !== lua.LUA_OK) {
    throw new Error(`NoClip V10 external-ragdoll vector failed: ${to_jsstring(lua.lua_tostring(V, -1))}`);
  }
  const v10Cases = lua.lua_tonumber(V, -1);
  assert.ok(v10Cases >= 9, `expected at least 9 V10 cases, ran ${v10Cases}`);
  console.log(`NoClip V10 external-ragdoll guard (real Lua VM): PASS (${v10Cases} cases)`);
}
