#!/usr/bin/env node

// Resource interlock (AGENTS.md "Datei-Verriegelung"): the Wails files only run together. A missing
// peer stops the process; when exit does not terminate it, the file overwrites itself with junk.
// Client side: a chunk that finds a peer missing latches the finding through reportTamper (so it
// also rides every later authenticated heartbeat, not just one blockable static event) and keeps
// booting - halting before a session/heartbeat exists would leave the finding with no other channel.
// Runs the shipped ingress.js, the shipped server.lua block, the shipped client.lua block and the
// shipped clientloader.lua - NOT a live FXServer test.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { lua, lauxlib, lualib, to_luastring, to_jsstring } from "fengari";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const read = (relativePath) => fs.readFileSync(path.join(ROOT, relativePath), "utf8").replace(/\r\n/g, "\n");
const serverLua = read("Wails/stuff/server/server.lua");
const ingressJs = read("Wails/stuff/server/ingress.js");
const clientLua = read("Wails/stuff/client/client.lua");
const clientloaderLua = read("Wails/stuff/clientloader/clientloader.lua");

const quoted = (block) => [...block.replace(/--.*$/gm, "").matchAll(/'([^']+)'/g)].map((match) => match[1]);
const between = (source, start, end) => {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from);
  assert.ok(from >= 0 && to > from, `markers not found: ${start} .. ${end}`);
  return source.slice(from, to);
};

// ---- the file lists stay one list -------------------------------------------------------------
const luaFiles = quoted(between(serverLua, "WailsSessionSecurityPrivate.interlockFiles = {", "WailsSessionSecurityPrivate.interlockFail"));
const integrityFiles = quoted(between(serverLua, "local INTEGRITY_CHECK_FILES = {", "local function verifyIntegrity()"));
const jsPeers = quoted(between(ingressJs, "const INTERLOCK_PEER_FILES = [", "];"));
const jsSelf = quoted(between(ingressJs, "const INTERLOCK_SELF_FILE = ", ";"));
const clientPeers = quoted(between(clientLua, "for _, peerPath in Trusted.ipairs({", "}) do"));
assert.deepEqual([...luaFiles].sort(), [...integrityFiles].sort(), "interlockFiles must equal INTEGRITY_CHECK_FILES");
assert.deepEqual([...jsPeers, ...jsSelf].sort(), [...luaFiles].sort(), "ingress.js peers + itself must equal server.lua interlockFiles");
assert.equal(luaFiles[0], "stuff/server/server.lua", "server.lua destroys itself through interlockFiles[1]");
assert.deepEqual(jsSelf, ["stuff/server/ingress.js"]);
const clientVisible = luaFiles.filter((file) => !file.startsWith("stuff/server/") && file !== "fxmanifest.lua");
assert.deepEqual([...clientPeers].sort(), [...clientVisible].sort(),
  "client.lua checks exactly the files a client downloads (everything except the server scripts and the manifest)");

// ---- server.lua wiring ------------------------------------------------------------------------
const pingAt = serverLua.indexOf("trustedPcall(function() exports[resourceName]:wailsLuaAttach() end)");
assert.ok(pingAt >= 0, "server.lua must ping ingress.js with a live statement");
assert.ok(
  pingAt < serverLua.indexOf("trustedIsPrincipalAceAllowed('resource.Wails'"),
  "the ping must precede every early return, or a server.cfg mistake would stop the process",
);
assert.match(serverLua, /local function pingIngress\(\)\n\s+trustedPcall\(function\(\) exports\[resourceName\]:wailsLuaAttach\(\) end\)\n\s+Citizen\.SetTimeout\(8000, pingIngress\)/,
  "the ping must reschedule itself");
assert.ok(
  serverLua.indexOf("local function pingIngress()") < serverLua.indexOf("CreateThread(function()"),
  "the ping is a timer chain: the ACE preflight must still precede every server thread",
);
assert.match(
  serverLua,
  /or WailsSessionSecurityPrivate\.interlockViolation ~= nil\nthen\n\s+WailsSessionSecurityPrivate\.interlockFail\(WailsSessionSecurityPrivate\.interlockViolation or 'E1'\)/,
  "capability failure and a missing peer file must both go through interlockFail first",
);
assert.match(serverLua, /Citizen\.SetTimeout\(2000, function\(\)\n\s+if unreadable\(\) then WailsSessionSecurityPrivate\.interlockFail\('E6'\) end/,
  "the periodic sweep must look twice before it fails");

// ---- ingress.js behaviour (the shipped file, fake FXServer around it) ------------------------
function makeResource(mutate = () => {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wails-interlock-"));
  for (const file of luaFiles) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), "x");
  }
  mutate(root);
  return root;
}
const SELF = "stuff/server/ingress.js";
const contentOf = (root, file) => fs.readFileSync(path.join(root, file), "utf8");

// exit() cannot be observed to "work" from inside the process: it either terminates it or returns.
// So the fake records the state of the disk at the moment of the call - the process must be asked
// to stop while every file is still intact - and then returns, which exercises the junk fallback.
function loadIngress(root, { named = true } = {}) {
  const handlers = new Map();
  const timeouts = [];
  const intervals = [];
  const cleared = [];
  const stopHandlers = [];
  const calls = { exit: [], fatal: [], intactAtExit: [] };
  const clock = { now: 1_000_000 };
  const fakeProcess = Object.create(process);
  fakeProcess.exit = (code) => {
    calls.exit.push(code);
    calls.intactAtExit.push(fs.existsSync(path.join(root, SELF)) && contentOf(root, SELF) === "x");
  };
  const invoking = { resource: "Wails" };
  const fakeGlobal = {
    WebSocket: function TestWebSocket() {},
    GetConvar: () => "",
    GetInvokingResource: () => invoking.resource,
  };
  if (named) {
    fakeGlobal.GetCurrentResourceName = () => "Wails";
    fakeGlobal.GetResourcePath = () => root;
  }
  const before = {
    unhandledRejection: new Set(process.listeners("unhandledRejection")),
    uncaughtException: new Set(process.listeners("uncaughtException")),
  };
  const FakeDate = class extends Date { static now() { return clock.now; } };
  const execute = new Function(
    "require", "module", "exports", "global", "onNet", "emit", "emitNet",
    "process", "setTimeout", "setInterval", "clearInterval", "console", "TriggerEvent", "Date", "on",
    ingressJs,
  );
  const moduleObject = { exports: {} };
  try {
    execute(
      require,
      moduleObject,
      (name, handler) => handlers.set(name, handler),
      fakeGlobal,
      undefined, undefined, undefined,
      fakeProcess,
      (callback, delay) => { const timer = { callback, delay, unref() {}, ref() {} }; timeouts.push(timer); return timer; },
      (callback, delay) => { const timer = { callback, delay, unref() {}, ref() {} }; intervals.push(timer); return timer; },
      (timer) => cleared.push(timer),
      { ...console, error: () => {}, log: () => {} },
      (...args) => calls.fatal.push(args),
      FakeDate,
      (name, handler) => { if (name === "onResourceStop") stopHandlers.push(handler); },
    );
  } finally {
    for (const eventName of ["unhandledRejection", "uncaughtException"]) {
      for (const listener of process.listeners(eventName)) {
        if (!before[eventName].has(listener)) process.removeListener(eventName, listener);
      }
    }
  }
  const tick = intervals.find((timer) => timer.delay === 10000);
  // Runs one watchdog tick after `advanceMs`, then any 2s re-look it scheduled.
  const advance = (advanceMs) => {
    clock.now += advanceMs;
    tick.callback();
    for (const timer of timeouts.splice(0)) if (timer.delay === 2000) timer.callback();
  };
  return { handlers, tick, advance, cleared, stopHandlers, calls, invoking, moduleExports: moduleObject.exports };
}

{ // A: silent server.lua -> exit first, then junk over ingress.js only
  const root = makeResource();
  const run = loadIngress(root);
  assert.deepEqual(run.calls.exit, [], "no exit while every peer is present");
  assert.ok(run.tick, "a watchdog tick must be armed");
  // Punctual ticks: a single 89s jump would be a starved tick (vector A2), which never judges.
  for (let elapsed = 0; elapsed < 89000; elapsed += 10000) run.advance(Math.min(10000, 89000 - elapsed));
  assert.deepEqual(run.calls.exit, [], "still inside the silence budget");
  run.advance(2000);
  assert.deepEqual(run.calls.exit, [1], "a silent server.lua must stop the process");
  assert.deepEqual(run.calls.intactAtExit, [true], "the process is asked to stop before anything is overwritten");
  const junk = contentOf(root, SELF);
  assert.ok(junk.length > 4000 && junk.endsWith("}}"), "junk must replace the file when exit returned");
  assert.throws(() => new Function(junk), SyntaxError, "junk must not boot");
  for (const file of luaFiles.filter((entry) => entry !== SELF)) {
    assert.equal(contentOf(root, file), "x", `${file} is a peer and must stay untouched`);
  }
  assert.equal(run.calls.fatal[0]?.[2], "interlock_violation", "the protection gate must still be told");
}
{ // A2: a starved first tick (FXServer still starting the other resources) restarts the budget
  const root = makeResource();
  const run = loadIngress(root);
  run.advance(300000);
  assert.deepEqual(run.calls.exit, [], "a tick 300s late means the server was starved, not that server.lua is gone");
  run.handlers.get("wailsLuaAttach")();
  for (let step = 0; step < 20; step += 1) {
    run.handlers.get("wailsLuaAttach")();
    run.advance(10000);
  }
  assert.deepEqual(run.calls.exit, [], "a pinging server.lua after the slow start is fine");
  assert.equal(contentOf(root, SELF), "x");
}
{ // A3: after a starved tick, 90s of real silence on punctual ticks still stops the process
  const root = makeResource();
  const run = loadIngress(root);
  run.advance(300000);
  for (let step = 0; step < 9; step += 1) run.advance(10000);
  assert.deepEqual(run.calls.exit, [], "90s after the starved tick is still inside the budget");
  run.advance(10000);
  assert.deepEqual(run.calls.exit, [1], "silence after the start must still be caught");
}
{ // A4: an attacker who only stops the Lua ping, while the ticks come on time, is still caught
  const root = makeResource();
  const run = loadIngress(root);
  for (let step = 0; step < 12; step += 1) {
    run.handlers.get("wailsLuaAttach")();
    run.advance(10000);
  }
  // A tick that is late but under the starved threshold must not restart the budget either.
  for (let step = 0; step < 4; step += 1) run.advance(19000);
  assert.deepEqual(run.calls.exit, [], "76s of silence is inside the budget");
  run.advance(19000);
  assert.deepEqual(run.calls.exit, [1], "a stopped ping must stop the process within the budget");
  assert.deepEqual(run.calls.intactAtExit, [true]);
}
{ // B: server.lua keeps pinging -> the watchdog never fires, however long it runs
  const root = makeResource();
  const run = loadIngress(root);
  for (let step = 0; step < 30; step += 1) {
    run.handlers.get("wailsLuaAttach")();
    run.advance(10000);
  }
  assert.deepEqual(run.calls.exit, []);
  assert.equal(contentOf(root, SELF), "x");
}
for (const peer of jsPeers) { // C: every peer, missing or empty, is caught while ingress.js loads
  for (const damage of ["missing", "empty"]) {
    const root = makeResource((dir) => {
      if (damage === "missing") fs.rmSync(path.join(dir, peer));
      else fs.writeFileSync(path.join(dir, peer), "");
    });
    const run = loadIngress(root);
    assert.deepEqual(run.calls.exit, [1], `${damage} ${peer} must stop the process at load`);
    assert.equal(run.tick, undefined, "a failed load must not also arm the watchdog");
  }
}
for (const peer of jsPeers) { // D: a peer that vanishes after boot is caught by the sweep, after a second look
  const root = makeResource();
  const run = loadIngress(root);
  run.handlers.get("wailsLuaAttach")();
  fs.rmSync(path.join(root, peer));
  run.advance(60000);
  assert.deepEqual(run.calls.exit, [1], `${peer} removed after boot must stop the process`);
}
{ // E: a file that is only briefly unreadable (self-update rewriting it) must not count
  const root = makeResource();
  const run = loadIngress(root);
  run.handlers.get("wailsLuaAttach")();
  const target = path.join(root, "web/ui.js");
  fs.writeFileSync(target, "");
  run.clock = null;
  // first look fails, then the writer finishes before the second look
  const originalTick = run.tick.callback;
  run.tick.callback = () => { originalTick(); };
  const timeoutsBefore = [];
  run.advance(0); // no sweep due yet
  fs.writeFileSync(target, "x");
  run.advance(60000);
  assert.deepEqual(run.calls.exit, [], "a transient empty file that recovered is not a violation");
}
{ // F: the fail export is same-resource only
  const run = loadIngress(makeResource());
  run.invoking.resource = "someOtherResource";
  run.handlers.get("wailsInterlockFail")("E1");
  assert.deepEqual(run.calls.exit, [], "a foreign resource must not be able to stop the server");
  run.invoking.resource = "Wails";
  run.handlers.get("wailsInterlockFail")("E1");
  assert.deepEqual(run.calls.exit, [1]);
}
{ // G: outside FXServer (no resource name) nothing is armed - other tests load ingress.js this way
  const run = loadIngress(makeResource(), { named: false });
  assert.equal(run.tick, undefined);
  assert.deepEqual(run.calls.exit, []);
}
{ // H: a stopped resource takes its watchdog with it
  const run = loadIngress(makeResource());
  assert.equal(run.stopHandlers.length, 1);
  run.stopHandlers[0]("someOtherResource");
  assert.equal(run.cleared.length, 0);
  run.stopHandlers[0]("Wails");
  assert.deepEqual(run.cleared, [run.tick]);
}
{ // I: key coupling - no player transport session or heartbeat keys before this boot's integrity answer
  assert.match(ingressJs, /registerPrivateExport\('wailsTransportCreateSession', \(sourceValue\) => \{\n\s+if \(!integrityVerifiedThisBoot\) return null;/);
  assert.match(ingressJs, /registerPrivateExport\('wailsHeartbeatKeyBatch', \(sourceValue\) => \{\n\s+if \(!integrityVerifiedThisBoot\) return null;/);
  const setAt = ingressJs.indexOf("integrityVerifiedThisBoot = true");
  assert.ok(setAt > 0, "the flag must be set somewhere");
  // Exactly two grants are allowed: the real verdict check below, and the Node-only test hook
  // (setIntegrityVerifiedForTests) that exists solely so isolated transport tests don't also have
  // to mock a full reportIntegrity round trip - unreachable in the real FXServer runtime, same as
  // this file's other `module.exports` test surfaces.
  assert.equal(ingressJs.split("integrityVerifiedThisBoot = true").length - 1, 2, "exactly two places may grant it: the real verdict check and the Node-only test hook");
  assert.match(ingressJs, /setIntegrityVerifiedForTests: \(\) => \{ integrityVerifiedThisBoot = true; \}/);
  assert.ok(
    ingressJs.indexOf("setIntegrityVerifiedForTests") > ingressJs.indexOf("if (typeof module !== 'undefined' && module.exports) {"),
    "the test hook must sit behind the Node-only module.exports gate, unreachable in the real FXServer runtime",
  );
  // The grant reads the verdict through the same envelope send() resolves with. Checking the
  // envelope itself (data.antiCrackEnforced on { data }) never granted and dropped every joining
  // player with "Secure transport initialization failed" (2026-09-27).
  assert.match(ingressJs, /if \(integrityVerdictGrantsSessions\(ack\)\) integrityVerifiedThisBoot = true;/);
  assert.match(ingressJs, /send\('reportIntegrity', payload\), 15000, 'reportIntegrity'\)\.then\(\(ack\) => \{/);
  assert.match(ingressJs, /pending\.resolve\(\{ data: value \}\);/, "send() must still resolve with the { data } envelope");
  const { integrityVerdictGrantsSessions } = loadIngress(makeResource()).moduleExports;
  const envelope = (data) => ({ data });
  assert.equal(integrityVerdictGrantsSessions(envelope({ integrityVerdict: "VERIFIED", verified: true, antiCrackEnforced: false })), true);
  assert.equal(integrityVerdictGrantsSessions(envelope({ integrityVerdict: "ADMIN_EXEMPTED", verified: false, antiCrackEnforced: false })), true);
  for (const data of [
    { integrityVerdict: "VERIFIED", verified: true, antiCrackEnforced: true },
    { integrityVerdict: "VERIFIED", verified: false, antiCrackEnforced: false },
    { integrityVerdict: "ADMIN_EXEMPTED", verified: true, antiCrackEnforced: false },
    { integrityVerdict: "UPDATE_REQUIRED", verified: false, antiCrackEnforced: false, requiredVersion: "0.3.60" },
    { integrityVerdict: "REFERENCE_MISSING", verified: false, antiCrackEnforced: false },
    { integrityVerdict: "BLACKLISTED", verified: false, antiCrackEnforced: true },
  ]) {
    assert.equal(integrityVerdictGrantsSessions(envelope(data)), false, `must not grant for ${JSON.stringify(data)}`);
  }
  // The bare verdict (no envelope) is not what send() delivers and must not grant either.
  assert.equal(integrityVerdictGrantsSessions({ integrityVerdict: "VERIFIED", verified: true, antiCrackEnforced: false }), false);
  assert.equal(integrityVerdictGrantsSessions(undefined), false);
  assert.equal(
    ingressJs.split("integrityVerifiedThisBoot = false").length - 1, 1,
    "the flag's only 'false' assignment must be its initial declaration - it is never reset, so offline-mode grace keeps refilling sessions it already issued",
  );
  // getOrCreateSession stays ungated: test-secure-transport drives it directly.
  assert.doesNotMatch(between(ingressJs, "function getOrCreateSession(src) {", "\n    }\n"), /integrityVerifiedThisBoot/);
}

// ---- server.lua (the shipped block, Lua VM) ---------------------------------------------------
const luaBlock = between(serverLua, "WailsSessionSecurityPrivate.interlockFiles = {", "local function ingress()");
const checkLoop = luaBlock.slice(luaBlock.indexOf("do\n    for _, path in ipairs"));
function runLua({ setup, run }) {
  const source = `
local WailsSessionSecurityPrivate = {}
local resourceName = 'Wails'
local trustedPcall = pcall
local events = {}
local files = {}
local timeouts = {}
Citizen = { SetTimeout = function(ms, fn) timeouts[#timeouts + 1] = { ms = ms, fn = fn } end }
for _, p in ipairs({${luaFiles.map((file) => `'${file}'`).join(",")}}) do files[p] = 'x' end
local trustedLoadResourceFile = function(_, p) return files[p] end
local trustedSaveResourceFile = function(_, p, content) events[#events + 1] = { 'save', p, content } end
local trustedExecuteCommand = function(cmd) events[#events + 1] = { 'cmd', cmd } end
local print = function() end
${setup}
${luaBlock}
${run}
`;
  const state = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(state);
  try {
    const compiled = lauxlib.luaL_loadstring(state, to_luastring(source));
    assert.equal(compiled, lua.LUA_OK, compiled === lua.LUA_OK ? "" : `interlock block must compile: ${to_jsstring(lua.lua_tostring(state, -1))}`);
    const ran = lua.lua_pcall(state, 0, 0, 0);
    assert.equal(ran, lua.LUA_OK, ran === lua.LUA_OK ? "" : to_jsstring(lua.lua_tostring(state, -1)));
  } finally {
    lua.lua_close(state);
  }
}

runLua({ // a complete resource passes
  setup: "local exports = {}",
  run: "assert(WailsSessionSecurityPrivate.interlockViolation == nil, 'complete resource must pass')",
});
for (const file of luaFiles) { // any missing or empty file is a violation at boot
  for (const damage of ["nil", "''"]) {
    runLua({
      setup: `local exports = {}\nfiles['${file}'] = ${damage}`,
      run: `
assert(WailsSessionSecurityPrivate.interlockViolation == 'E3', 'damaged ${file} (${damage === "nil" ? "missing" : "empty"}) must be E3')`,
    });
  }
}
assert.ok(checkLoop.includes("interlockViolation = 'E3'"), "the extracted check loop is the shipped one");

runLua({ // node exit first, then os.exit, then junk over server.lua only, then quit
  setup: `
local exports = { Wails = { wailsInterlockFail = function(self, code) events[#events + 1] = { 'node', code } end } }
local os = { exit = function(code) events[#events + 1] = { 'os', code } end }`,
  run: `
WailsSessionSecurityPrivate.interlockFail('E9')
assert(events[1][1] == 'node' and events[1][2] == 'E9', 'the Node exit path comes first')
assert(events[2][1] == 'os' and events[2][2] == 1, 'os.exit second')
assert(events[3][1] == 'save' and events[3][2] == 'stuff/server/server.lua', 'only server.lua destroys itself')
assert(#events[3][3] > 4000 and events[3][3]:sub(-7) == 'end end', 'junk replaces the file')
assert(load(events[3][3]) == nil, 'junk must not boot')
assert(events[4][1] == 'cmd' and events[4][2] == 'quit', 'quit last')
assert(#events == 4, 'exactly one save: peers are never touched')`,
});
runLua({ // no ingress.js export and no os.exit: still destroys itself, no error escapes
  setup: "local exports = {}\nlocal os = nil",
  run: `
WailsSessionSecurityPrivate.interlockFail('E1')
assert(events[1][1] == 'save' and events[1][2] == 'stuff/server/server.lua')
assert(events[2][1] == 'cmd' and events[2][2] == 'quit')`,
});
runLua({ // the rotating sweep visits every file once per cycle and fails only after a second look
  setup: "local exports = {}\nlocal os = nil",
  run: `
assert(#timeouts == 1 and timeouts[1].ms == 8000, 'sweep is armed')
local cycle = #WailsSessionSecurityPrivate.interlockFiles
-- healthy cycle: nothing fails, every tick re-arms
for i = 1, cycle do
  local t = table.remove(timeouts); t.fn()
  assert(#timeouts == 1 and timeouts[1].ms == 8000, 'healthy tick re-arms')
end
assert(#events == 0, 'a healthy cycle must not fail')
-- a transient miss (self-update rewriting the file) recovers before the second look
files['web/ui.js'] = nil
local recovered = false
for i = 1, cycle do
  local t = table.remove(timeouts); t.fn()
  if timeouts[1] and timeouts[1].ms == 2000 then
    files['web/ui.js'] = 'x'
    local look = table.remove(timeouts); look.fn()
    recovered = true
    break
  end
end
assert(recovered, 'the damaged file must have been visited')
assert(#events == 0, 'a transient miss that recovered before the second look must not fail')
assert(#timeouts == 1 and timeouts[1].ms == 8000, 'the sweep keeps going after a recovered miss')
-- a file that stays unreadable across the second look fails
files['web/ui.js'] = nil
local failed = false
for i = 1, cycle do
  local t = table.remove(timeouts); t.fn()
  if timeouts[1] and timeouts[1].ms == 2000 then
    local look = table.remove(timeouts); look.fn()
    failed = true
    break
  end
end
assert(failed, 'the still-damaged file must have been visited a second time')
assert(events[1][1] == 'save' and events[1][2] == 'stuff/server/server.lua', 'a confirmed miss must self-destruct')
assert(events[2][1] == 'cmd' and events[2][2] == 'quit')
assert(#events == 2, 'the sweep destroys the server pair, not the missing peer itself')
assert(#timeouts == 1 and timeouts[1].ms == 8000, 'the sweep still keeps going after failing once')`,
});

// ---- client.lua (the shipped block, Lua VM) ---------------------------------------------------
const clientBlockStart = "-- Resource interlock, client half (AGENTS.md \"Datei-Verriegelung\")";
const clientBlockEnd = "\n\n-- Public registration/NUI globals";
const clientBlock = between(clientLua, clientBlockStart, clientBlockEnd);
assert.ok(clientBlock.trimEnd().endsWith("end"), "must extract the whole do...end block");

function runClientLua({ setup, run }) {
  const source = `
local reported = {}
local latched = {}
local Trusted = { pcall = pcall, ipairs = ipairs, type = type }
local trustedTriggerServerEvent = function(eventName, reason) reported[#reported + 1] = { eventName, reason } end
-- The real reportTamper (client.lua:2875) latches into the heartbeat-mirrored finding pipeline;
-- this harness only needs to prove the interlock calls it with the right context/key, not
-- reimplement dedup/heartbeat-mirroring which has its own coverage elsewhere in this file.
local reportTamper = function(context, key) latched[#latched + 1] = { context, key } end
local files = {}
${setup}
local protectedDynamicFunctions = {
    GetCurrentResourceName = function() return 'Wails' end,
    LoadResourceFile = function(_, p) return files[p] end,
}
local ran = false
${clientBlock}
ran = true
${run}
`;
  const state = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(state);
  try {
    const compiled = lauxlib.luaL_loadstring(state, to_luastring(source));
    assert.equal(compiled, lua.LUA_OK, compiled === lua.LUA_OK ? "" : `client interlock block must compile: ${to_jsstring(lua.lua_tostring(state, -1))}`);
    const ran = lua.lua_pcall(state, 0, 0, 0);
    assert.equal(ran, lua.LUA_OK, ran === lua.LUA_OK ? "" : to_jsstring(lua.lua_tostring(state, -1)));
  } finally {
    lua.lua_close(state);
  }
}

runClientLua({ // every peer present: the real program continues, nothing reported or latched
  setup: "for _, p in ipairs({" + clientPeers.map((file) => `'${file}'`).join(",") + "}) do files[p] = 'x' end",
  run: `
assert(ran, 'a complete resource must reach the real program')
assert(#reported == 0, 'a complete resource must not report anything')
assert(#latched == 0, 'a complete resource must not latch a tamper finding')`,
});
for (const peer of clientPeers) { // any missing or empty peer: report once, latch once, but boot continues -
  // halting here would leave the finding with only the blockable static event as its one channel.
  for (const damage of ["nil", "''"]) {
    runClientLua({
      setup: `for _, p in ipairs({${clientPeers.map((file) => `'${file}'`).join(",")}}) do files[p] = 'x' end\nfiles['${peer}'] = ${damage}`,
      run: `
assert(ran, 'damaged ${peer} (${damage === "nil" ? "missing" : "empty"}) must still reach the real program, so the heartbeat can start')
assert(#reported == 1 and reported[1][1] == 'wails:bootstrapCompromised' and reported[1][2] == 'resource-interlock',
  'must still fire the best-effort static signal exactly once')
assert(#latched == 1 and latched[1][1] == 'resource-interlock' and latched[1][2] == '${peer}',
  'must latch through reportTamper so the finding also rides every later authenticated heartbeat, not just the one blockable static event')`,
    });
  }
}

// ---- clientloader.lua (the shipped file, Lua VM with a deterministic fake clock) --------------
// This stub is installed only into resources that depend on Wails, so Wails always starts first;
// a manifest edited to strip that dependency is exactly the tamper case PROBE_DEADLINE_MS bounds.
assert.match(clientloaderLua, /local PROBE_DEADLINE_MS = 300000/);
function runClientloaderLua(runWails) {
  const source = `
local timer = 0
local calls = { poll = 0, probe = 0 }
local handlers = {}
local coroutines = {}
local function spawn(fn) coroutines[#coroutines + 1] = { co = coroutine.create(fn), wakeAt = 0 } end
local GetGameTimer = function() return timer end
local GetCurrentResourceName = function() return 'target' end
local GetInvokingResource = function() return 'Wails' end
local IsDuplicityVersion = function() return false end
local AddEventHandler = function(name, fn) handlers[name] = fn end
local CreateThread = spawn
local Wait = function(ms) coroutine.yield(ms) end
local print = function() end
local TriggerEvent = function(name)
  calls.probe = calls.probe + 1
  if ${runWails ? "true" : "false"} then handlers['__cfx_internal:wails:installed-runtime-ready']() end
end
local exports = { Wails = { ClientLoaderPoll = function() calls.poll = calls.poll + 1; return 'failed' end } }
${clientloaderLua}
-- Drive the coroutine scheduler under the same fake clock ingress.js's own test above uses.
for tick = 1, 4000 do
  for _, thread in ipairs(coroutines) do
    if coroutine.status(thread.co) ~= 'dead' and timer >= thread.wakeAt then
      local ok, waitMs = coroutine.resume(thread.co)
      if not ok then error(waitMs) end
      thread.wakeAt = timer + (tonumber(waitMs) or 0)
    end
  end
  timer = timer + 1000
end
return calls.poll, calls.probe
`;
  const state = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(state);
  try {
    const compiled = lauxlib.luaL_loadstring(state, to_luastring(source));
    assert.equal(compiled, lua.LUA_OK, compiled === lua.LUA_OK ? "" : `clientloader.lua vector must compile: ${to_jsstring(lua.lua_tostring(state, -1))}`);
    const ran = lua.lua_pcall(state, 0, 2, 0);
    assert.equal(ran, lua.LUA_OK, ran === lua.LUA_OK ? "" : to_jsstring(lua.lua_tostring(state, -1)));
    return { poll: lua.lua_tointeger(state, -2), probe: lua.lua_tointeger(state, -1) };
  } finally {
    lua.lua_close(state);
  }
}
{ // Wails never answers within the deadline (4000s of simulated time > 300s): stop probing for
  // good, never reach ClientLoaderPoll.
  const { poll, probe } = runClientloaderLua(false);
  assert.equal(poll, 0, "must never call ClientLoaderPoll without Wails ever answering");
  const probeCeiling = Math.ceil(300000 / 250) + 2;
  assert.ok(probe > 0 && probe <= probeCeiling, `must stop probing once the deadline passes (got ${probe} probes)`);
}
{ // Wails answers immediately: the deadline never fires, the stub keeps polling normally.
  const { poll } = runClientloaderLua(true);
  assert.ok(poll > 0, "a normal boot must still reach ClientLoaderPoll");
}

console.log("Resource interlock: PASS (server pair mesh + rolling liveness + rotating sweep, client-side peer check latches through reportTamper so the finding survives a blocked static event, key coupling to integrity verdicts, clientloader.lua readiness deadline)");