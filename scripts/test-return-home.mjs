import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { lua, lauxlib, lualib, to_luastring, to_jsstring } from "fengari";

// The NoClip variants V13/V14 put a flagged player back where he last stood on the ground. Since
// 2026-12-03 the first unexplained jump bans (Owner, rule 2), so the on-foot lane must not judge
// Wails' own reset: a jump back to a spot the server saw this ped standing on shortly before, landed
// at standing speed, at most twice per 30 s. Everything here runs the shipped server.lua.
const server = readFileSync(new URL("../Wails/stuff/server/server.lua", import.meta.url), "utf8").replaceAll("\r\n", "\n");
function extract(text, start, end) {
  const first = text.indexOf(start);
  const last = text.indexOf(end, first + start.length);
  assert.ok(first >= 0 && last > first, `missing production ${start}`);
  return text.slice(first, last);
}
const historyBlock = extract(server, "WailsSessionSecurityPrivate.victimRestore = {", "function WailsSessionSecurityPrivate.recordCheatIncident(");
const laneBlock = extract(server,
  "                                local elapsedMs = WailsSessionSecurityPrivate.timerElapsed(now, previous.sampledAt)\n",
  "                                current.sampledAt = now\n");
const clearBlock = extract(server, "    WailsSessionSecurityPrivate.victimHistory[src] = nil\n", "    WailsSessionSecurityPrivate.cheatIncidents[src] = nil\n");
assert.match(clearBlock, /returnHomeUses\[src\] = nil/, "a dropped player's budget must be cleared with his history");
// The excuse skips the sample: no ban, and the strike series is neither fed nor cleared.
assert.match(laneBlock, /if returnedHome then\s*logPlayerDev\([^\n]*\)\s*else\s*if granted then/);
assert.match(laneBlock, /local returnedHome = movementCandidate and not granted and distance > 10/);

function harness(history, lane, clear) {
  return `
LPH_ATTRIBUTES, VM, PRESET, ERROR_HANDLING = function() end, function() end, function() end, function() end
WailsSessionSecurityPrivate = { connectionEpochs = { [1] = 1 }, victimHistory = {}, admittedAt = {} }
local P = WailsSessionSecurityPrivate
function P.timerDelta(later, earlier) return later - earlier end
function P.timerElapsed(now, earlier) return math.max(0, now - earlier) end
function P.timerReached(now, at) return now >= at end
local clock = 100000
function GetGameTimer() return clock end
local world = { peds = {} }
function GetEntityHealth(ped) return world.peds[ped].health end
function GetEntityCoords(ped) return world.peds[ped].pos end
function GetVehiclePedIsIn(ped) return world.peds[ped].vehicle or 0 end
function IsPedRagdoll(ped) return false end
function GetEntityAttachedTo(ped) return world.peds[ped].attached or 0 end
${history}
local grant, witness = false, false
function P.hasActionGrant(src, action) return grant and action == 'movement' end
function P.consumeClientMovementWitness() return witness end
function P.clientSprintWitnessRecent() return false end
function P.clientMovementWitnessRecent() return false end
function P.clientHolderExcuses() return false end
local serverLaneState = {
  fastRunMinRate = 11.5, fastRunLowRate = 9.5, fastRunWitnessMs = 900000, fastRunStrikes = 4, fastRunWindowMs = 8000,
  slowNoClipMinRate = 2.0, slowNoClipStrikes = 2, slowNoClipWindowMs = 3000, slowNoClipWitnessMs = 5000,
  fastRunUnexplained = function() return true end, slowNoClipSignal = function() return nil end,
}
local function activeFor() return false end
local bans, logs = {}, {}
local function ban(src, detection, reason) bans[#bans + 1] = reason end
local function logPlayerDev(src, line) logs[#logs + 1] = line end
local serverMovementStrikes = {}
local function strikeState(storage, src, key, threshold, windowMs)
  local now = GetGameTimer()
  local playerState = storage[src]
  if not playerState then playerState = {} storage[src] = playerState end
  local state = playerState[key]
  if not state or now - state.startedAt > windowMs then state = { startedAt = now, count = 0 } playerState[key] = state end
  state.count = state.count + 1
  if state.count < threshold then return false, state.count end
  playerState[key] = nil
  return true, state.count
end
local trustedMovement = {}

local function judge(previous, current, flags)
  flags = flags or {}
  local src, now = 1, clock
  local teleportActive, speedHackActive = flags.teleport ~= false, flags.speed ~= false
  local noClipActive, slowNoClipActive = flags.noclip ~= false, false
  local noClipStableOnFoot = flags.stable == true
${lane}
end

local function at(x, y, z) return { x = x, y = y or 0, z = z or 0 } end
world.peds[101] = { health = 200, pos = at(0) }
local function stand(ped, pos, ms)
  world.peds[ped].pos = pos
  local steps = math.max(1, (ms or 500) // 500)
  for _ = 1, steps do
    clock = clock + 500
    P.recordVictimHistory(1, ped, clock)
  end
end
local function sample(fromPos, toPos, speed, flags, ped)
  ped = ped or 101
  local previous = { position = fromPos, sampledAt = clock, speed = 0.0, ped = ped }
  stand(ped, toPos, 1000)
  local current = { position = toPos, speed = speed or 0.0, ped = ped }
  judge(previous, current, flags)
end
local function fresh()
  bans, logs, serverMovementStrikes = {}, {}, {}
  P.victimHistory, P.returnHomeUses = {}, {}
  P.connectionEpochs[1] = 1
  world.peds[101] = { health = 200, pos = at(0) }
  grant, witness = false, false
end
local function flyOut(home, far)
  stand(101, home, 3000)
  stand(101, at((home.x + far.x) / 2, 0, 8), 1000)
  stand(101, far, 1000)
end
local results = {}
local function record(name, value) results[#results + 1] = name .. '=' .. tostring(value) end

-- A: Wails resets a flying player back home: not judged, logged, strikes untouched.
fresh()
flyOut(at(0), at(80, 0, 10))
serverMovementStrikes[1] = { noclip = { startedAt = clock, count = 1 } }
sample(at(80, 0, 10), at(1, 1, 0))
record('reset-bans', #bans)
record('reset-logged', #logs == 1 and logs[1]:find('back to where', 1, true) ~= nil)
record('reset-strikes-kept', serverMovementStrikes[1].noclip ~= nil and serverMovementStrikes[1].noclip.count == 1)

-- B: the second reset inside 30 s is fine too, a third is judged.
flyOut(at(0), at(90, 0, 10))
sample(at(90, 0, 10), at(0))
record('second-bans', #bans)
flyOut(at(0), at(90, 0, 10))
sample(at(90, 0, 10), at(0))
record('third-bans', #bans)

-- C: the budget refills after the window.
fresh()
for _ = 1, 3 do
  flyOut(at(0), at(80, 0, 10))
  sample(at(80, 0, 10), at(0))
  clock = clock + 31000
end
record('refilled-bans', #bans)

-- D: a jump to a place the player never stood on bans.
fresh()
flyOut(at(0), at(80, 0, 10))
sample(at(80, 0, 10), at(400, 0, 0))
record('elsewhere-bans', #bans)

-- E: landing back home while moving fast is not a reset.
fresh()
flyOut(at(0), at(80, 0, 10))
sample(at(80, 0, 10), at(0), 12.0)
record('fast-landing-bans', #bans)

-- F: a visit older than the lookback excuses nothing.
fresh()
stand(101, at(0), 3000)
stand(101, at(40, 0, 10), 16000)
stand(101, at(80, 0, 10), 1000)
sample(at(80, 0, 10), at(0))
record('old-visit-bans', #bans)

-- G: a teleport between two movement samples is recorded at the landing before the sample judges it;
-- only positions held before the previous sample count.
fresh()
stand(101, at(500), 3000)
local previous = { position = at(500), sampledAt = clock, speed = 0.0, ped = 101 }
stand(101, at(0), 1000)
judge(previous, { position = at(0), speed = 0.0, ped = 101 })
record('mid-gap-teleport-bans', #bans)

-- H: another ped's history (respawn), a vehicle ride or another connection never counts.
fresh()
world.peds[202] = { health = 200, pos = at(0) }
stand(202, at(0), 3000)
world.peds[101].pos = at(80, 0, 10)
stand(101, at(80, 0, 10), 2000)
sample(at(80, 0, 10), at(0))
record('other-ped-bans', #bans)
fresh()
world.peds[101].vehicle = 900
stand(101, at(0), 3000)
world.peds[101].vehicle = nil
stand(101, at(80, 0, 10), 2000)
sample(at(80, 0, 10), at(0))
record('vehicle-visit-bans', #bans)
fresh()
stand(101, at(0), 3000)
stand(101, at(80, 0, 10), 1000)
P.connectionEpochs[1] = 2
clock = clock + 1000
judge({ position = at(80, 0, 10), sampledAt = clock - 1000, speed = 0.0, ped = 101 }, { position = at(0), speed = 0.0, ped = 101 })
record('reconnect-new-history-bans', #bans)
P.connectionEpochs[1] = 1

-- I: a server movement grant keeps its old effect and never spends the budget.
fresh()
flyOut(at(0), at(80, 0, 10))
grant = true
serverMovementStrikes[1] = { noclip = { startedAt = clock, count = 1 } }
sample(at(80, 0, 10), at(0))
record('grant-bans', #bans)
record('grant-clears-strikes', serverMovementStrikes[1] == nil)
record('grant-spends-budget', P.returnHomeUses[1] ~= nil)

-- K: a short reset under the teleport floor is no horizontal NoClip strike.
fresh()
stand(101, at(0), 3000)
stand(101, at(20, 0, 1), 1000)
sample(at(20, 0, 1), at(0), 0.0, { stable = true })
record('short-reset-noclip-strikes', serverMovementStrikes[1] and serverMovementStrikes[1]['noclip-horizontal'] and 1 or 0)
fresh()
stand(101, at(0), 3000)
stand(101, at(-20, 0, 0), 1000)
sample(at(-20, 0, 0), at(20, 0, 0), 0.0, { stable = true })
record('short-new-spot-noclip-strikes', serverMovementStrikes[1] and serverMovementStrikes[1]['noclip-horizontal'] and 1 or 0)

-- L: a disconnect clears the budget with the history.
fresh()
P.returnHomeUses[1] = { epoch = 1, since = clock, count = 2 }
local src = 1
do
${clear}
end
record('drop-clears-budget', P.returnHomeUses[1] == nil)

return table.concat(results, ';')
`;
}

function run(history, lane, clear) {
  const state = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(state);
  try {
    const code = harness(history, lane, clear);
    const compiled = lauxlib.luaL_loadstring(state, to_luastring(code));
    if (compiled !== lua.LUA_OK) throw new Error(to_jsstring(lua.lua_tostring(state, -1)));
    if (lua.lua_pcall(state, 0, 1, 0) !== lua.LUA_OK) throw new Error(to_jsstring(lua.lua_tostring(state, -1)));
    return Object.fromEntries(to_jsstring(lua.lua_tostring(state, -1)).split(";").map((pair) => pair.split("=")));
  } finally { lua.lua_close(state); }
}

const expected = {
  "reset-bans": "0", "reset-logged": "true", "reset-strikes-kept": "true",
  "second-bans": "0", "third-bans": "1", "refilled-bans": "0",
  "elsewhere-bans": "1", "fast-landing-bans": "1", "old-visit-bans": "1", "mid-gap-teleport-bans": "1",
  "other-ped-bans": "1", "vehicle-visit-bans": "1", "reconnect-new-history-bans": "1",
  "grant-bans": "0", "grant-clears-strikes": "true", "grant-spends-budget": "false",
  "short-reset-noclip-strikes": "0", "short-new-spot-noclip-strikes": "1",
  "drop-clears-budget": "true",
};
function verify(results) {
  for (const [name, value] of Object.entries(expected)) assert.equal(results[name], value, name);
}
const clearLua = clearBlock.replace("WailsSessionSecurityPrivate.victimHistory[src] = nil\n", "");
verify(run(historyBlock, laneBlock, clearLua));

const mutations = [
  ["no minimum age", historyBlock, "age >= cfg.minAgeMs and ", ""],
  ["no budget", historyBlock, "if uses.count >= cfg.budget then return false end", ""],
  ["no lookback", historyBlock, "if age > cfg.lookbackMs then break end", ""],
  ["any ped", historyBlock, "sample.ped == ped and ", ""],
  ["vehicle rides count", historyBlock, "sample.onFoot == true and ", ""],
  ["any epoch", historyBlock, "or history.epoch ~= WailsSessionSecurityPrivate.connectionEpochs[src]", ""],
  ["no landing speed", laneBlock, "and math.abs(current.speed) < WailsSessionSecurityPrivate.returnHome.landedSpeed", ""],
  ["excuse clears strikes", laneBlock, "if returnedHome then\n", "if returnedHome then\n serverMovementStrikes[src] = nil\n"],
  ["excuse with a grant", laneBlock, "movementCandidate and not granted and distance > 10", "movementCandidate and distance > 10"],
  ["no excuse at all", laneBlock, "local returnedHome = movementCandidate", "local returnedHome = false and movementCandidate"],
  ["drop keeps budget", clearLua, "WailsSessionSecurityPrivate.returnHomeUses[src] = nil", ""],
];
for (const [name, block, from, to] of mutations) {
  assert.ok(block.includes(from), `mutation anchor missing: ${name}`);
  const mutated = block.replace(from, to);
  const history = block === historyBlock ? mutated : historyBlock;
  const lane = block === laneBlock ? mutated : laneBlock;
  const clear = block === clearLua ? mutated : clearLua;
  assert.throws(() => verify(run(history, lane, clear)), `mutation survived: ${name}`);
}
console.log(`Return home: Wails' own NoClip reset is not judged by the teleport lane, ${Object.keys(expected).length} cases, ${mutations.length} mutations PASS`);
