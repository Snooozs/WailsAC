// AntiNativeSpoof runtime parity probe: shared.js loaded as a client script of Wails itself. Runs
// the shipped file in a Node vm against stubbed natives. Static only, not a live FXServer result.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const read = (relative) => readFileSync(new URL(`../${relative}`, import.meta.url), "utf8").replace(/\r\n?/g, "\n");
const sharedJs = read("Wails/stuff/shared/shared.js");
const server = read("Wails/stuff/server/server.lua");
const manifest = read("Wails/fxmanifest.lua");

function load(resourceName, world) {
  const sent = [];
  const timers = [];
  const exported = [];
  const context = {
    Uint8Array, Math, Array, Number, Error, Date, Map, Set, JSON, Object, Promise, RegExp, String,
    IsDuplicityVersion: () => false,
    GetCurrentResourceName: () => resourceName,
    emitNet: (...args) => sent.push(args),
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    exports: (...args) => exported.push(args),
    PlayerPedId: () => 42,
    GetEntityHealth: () => world.health,
    GetSelectedPedWeapon: () => world.weapon,
    GetEntityModel: () => world.model,
    GetEntityCoords: () => [1.5, 2.5, 3.5],
    GetGameplayCamRot: () => [-10, 0, 90],
    GetRenderingCam: () => world.renderingCam ?? -1,
    IsCutscenePlaying: () => false,
    IsPlayerSwitchInProgress: () => 0,
    NetworkIsInSpectatorMode: () => false,
    IsPedDeadOrDying: () => world.dying ?? false,
    IsEntityDead: () => 1 === world.dead,
    IsPedInAnyVehicle: () => world.inVehicle ?? false,
    GetVehiclePedIsIn: () => world.vehicle ?? 0,
    NetworkGetEntityIsNetworked: (entity) => (world.networked ?? []).includes(entity),
    IsPedSwimming: () => { if (world.swimThrows) throw new Error("native failed"); return false; },
    IsEntityAttached: () => world.attached ?? false,
    GetEntityAttachedTo: () => world.parent ?? 0,
  };
  context.globalThis = context;
  vm.runInNewContext(sharedJs, context, { filename: "shared.js" });
  return { sent, timers, exported, context };
}

function runNext(state) {
  const timer = state.timers.shift();
  assert.ok(timer, "the probe must keep itself scheduled");
  timer.fn();
}

// Inside Wails: probe only, no instrumentation hooks.
const wails = load("Wails", { health: 200, weapon: -1569615261, model: 1885233650 });
assert.equal(wails.exported.length, 0, "the probe must not install the shared runtime hooks");
assert.equal(wails.timers.length, 1);
runNext(wails);
assert.equal(wails.sent.length, 1);
const [eventName, token, sequence, state] = wails.sent[0];
assert.equal(eventName, "wails:runtimeParity");
assert.match(token, /^[0-9a-f]{32}$/);
assert.equal(sequence, 1);
assert.equal(state.weapon, 2725352035, "weapon must be the unsigned hash");
assert.equal(state.model, 1885233650);
assert.deepEqual({ ...state.position }, { x: 1.5, y: 2.5, z: 3.5 });
assert.deepEqual({ ...state.camRot }, { x: -10, z: 90, scriptCam: false });
assert.equal(state.playerSwitch, false, "a numeric 0 is false");
runNext(wails);
assert.equal(wails.sent[1][1], token, "one token per runtime");
assert.equal(wails.sent[1][2], 2);
// The cadence must fit the server's bucket (an overflow counts as a second writer) and the pair gap.
const delays = wails.timers.map((timer) => timer.ms);
const probeSource = sharedJs.match(/schedule\(tick, (\d+) \+ Math\.floor\(Math\.random\(\) \* (\d+)\)\)/);
assert.ok(probeSource, "probe cadence must be locatable");
const [minDelay, jitter] = [Number(probeSource[1]), Number(probeSource[2])];
assert.ok(delays.every((ms) => ms >= minDelay && ms < minDelay + jitter));
const bucket = server.match(/runtimeparity = \{ burst = (\d+), window = (\d+) \}/);
const limits = (name) => Number(server.match(new RegExp(String.raw`${name} = (\d+),`))[1]);
assert.ok(Math.floor(Number(bucket[2]) / minDelay) + 1 <= Number(bucket[1]) / 1.5,
  "the probe alone must stay well inside its bucket, or a honest client counts as a second writer");
assert.ok(minDelay + jitter <= limits("pairGapMs") / 2, "two probe samples must fit the pair gap");
assert.ok(minDelay + jitter < limits("rebindSilenceMs"), "a live probe must never look silent");
assert.ok(limits("rebindSilenceMs") / minDelay + 1 < limits("forgedFrames"),
  "a restart's in-flight frames must stay below the second-writer threshold");

// Every field the server compares is sent, and nothing else.
const serverList = (name) => {
  const block = server.match(new RegExp(`WailsSessionSecurityPrivate\\.${name} = \\{([\\s\\S]*?)\\n\\}`));
  assert.ok(block, `server list ${name} missing`);
  return [...block[1].matchAll(/'([A-Za-z]+)'/g)].map((match) => match[1]).sort();
};
assert.deepEqual(Object.keys(state).sort(), serverList("runtimeParityFields"));
const flags = serverList("runtimeParityFlags");
for (const flag of flags) assert.equal(typeof state[flag], "boolean", `${flag} must be a boolean`);

// Local (non-networked) vehicles and parents mirror client.lua's live_state exclusions.
const local = load("Wails", { health: 200, weapon: 0, model: 1, inVehicle: true, vehicle: 900, attached: true, parent: 0 });
runNext(local);
assert.equal(local.sent[0][3].inVehicle, false, "a local vehicle is never claimed");
assert.equal(local.sent[0][3].attached, false, "an attachment inside a vehicle is never claimed");
const networked = load("Wails", { health: 200, weapon: 0, model: 1, inVehicle: 1, vehicle: 900, networked: [900] });
runNext(networked);
assert.equal(networked.sent[0][3].inVehicle, true);
const parentless = load("Wails", { health: 200, weapon: 0, model: 1, attached: true, parent: 0 });
runNext(parentless);
assert.equal(parentless.sent[0][3].attached, true, "a parentless attachment is claimed like client.lua does");
const localParent = load("Wails", { health: 200, weapon: 0, model: 1, attached: true, parent: 77 });
runNext(localParent);
assert.equal(localParent.sent[0][3].attached, false, "a local parent is never claimed");
const scripted = load("Wails", { health: 200, weapon: 0, model: 1, renderingCam: 5 });
runNext(scripted);
assert.equal(scripted.sent[0][3].camRot.scriptCam, true);

// A failing native degrades that field, never the chain.
const failing = load("Wails", { health: 200, weapon: 0, model: 1, swimThrows: true });
runNext(failing);
assert.equal(failing.sent[0][3].swimming, false);
assert.equal(failing.timers.length, 1, "the probe reschedules after a native error");

// Any other resource keeps the normal instrumentation and never runs the probe.
const other = load("es_extended", { health: 200, weapon: 0, model: 1 });
assert.equal(other.sent.length, 0, "the probe must only run inside Wails");
assert.ok(other.exported.some(([name]) => name === "WailsIsAlive"), "other resources keep the runtime hooks");

// The manifest loads it, and the server's own script allowlist accepts it.
assert.match(manifest, /client_scripts \{[\s\S]*'stuff\/client\/client\.lua',[\s\S]*'stuff\/shared\/shared\.js',[\s\S]*?\}/);
assert.match(server, /local ALLOWED_CLIENT_SCRIPTS = \{[^\n]*\['stuff\/shared\/shared\.js'\] = true/);
// No new executable file: deployed servers reject a signed bundle whose file set differs from their
// own UPDATE_REQUIRED_FILES, so a script outside it could never reach them by self-update.
const updateFiles = server.match(/local UPDATE_REQUIRED_FILES = \{([\s\S]*?)\n\}/)[1];
for (const [, script] of manifest.matchAll(/'(stuff\/[^']+)'/g)) {
  assert.ok(updateFiles.includes(`'${script}'`), `${script} is not in the signed update file set`);
}

console.log("AntiNativeSpoof runtime parity probe (shared.js in a vm): PASS");
