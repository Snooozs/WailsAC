#!/usr/bin/env node

// Two additions to the server-tamper path, both real code checked against the shipped file, not a
// live FXServer test:
// (1) the debug/analysis-tool scan (Wireshark/Fiddler/etc.) re-runs on a recurring loop instead
//     of only once at boot, so a tool started after boot is not missed for the rest of the session.
//     tasklist runs asynchronously (execFile) and the result comes back over wails:internal:result,
//     so the scan never blocks the FXServer main thread.
// (2) reportServerTamper itself is DevMode-aware: Anti-Crack's existing DevMode exemption
//     (Panel-side blacklistUnlessDevMode) already suppresses the ban this would cause, but the
//     LOCAL, immediate consequence (every current player kicked, gate locked) did not honour that
//     exemption yet - it does now, and only when two independently-written signals both agree.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { lua, lauxlib, lualib, to_luastring, to_jsstring } from "fengari";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const nodeRequire = createRequire(import.meta.url);
const serverLua = fs.readFileSync(path.join(ROOT, "Wails/stuff/server/server.lua"), "utf8").replace(/\r\n/g, "\n");
const ingressJs = fs.readFileSync(path.join(ROOT, "Wails/stuff/server/ingress.js"), "utf8").replace(/\r\n/g, "\n");

const between = (source, start, end) => {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from);
  assert.ok(from >= 0 && to > from, `markers not found: ${start} .. ${end}`);
  return source.slice(from, to);
};

const devModeConfirmedBlock = between(
  serverLua,
  "WailsSessionSecurityPrivate.devModeConfirmed = function()",
  "\nlocal function reportServerTamper(reason)",
);
assert.match(devModeConfirmedBlock, /return DEV == true and Wails\.RuntimeSettings\.DevMode == true/);

const tamperBlock = between(
  serverLua,
  "local function reportServerTamper(reason)",
  "\n    -- Retries a few times before giving up.",
);
assert.match(tamperBlock, /if WailsSessionSecurityPrivate\.devModeConfirmed\(\) then/);
assert.match(tamperBlock, /logDev\('server tamper suppressed by DevMode/);
// The suppression must return before the gate lock and before the network round-trip - not after,
// and not merely skip one of the two.
const suppressAt = tamperBlock.indexOf("if WailsSessionSecurityPrivate.devModeConfirmed()");
assert.ok(suppressAt < tamperBlock.indexOf("lockProtectionGate("), "suppression must precede lockProtectionGate");
assert.ok(tamperBlock.indexOf("return", suppressAt) < tamperBlock.indexOf("lockProtectionGate("), "the suppressed branch must return before the gate lock");

const scanBlock = between(
  serverLua,
  "local DEBUG_TOOL_SCAN_TIMEOUT_MS = ",
  "\n    -- Log-only until confirmed clean against a real box",
);
// The scan goes through the requestId/event pattern (AGENTS.md "JS-Export-Ergebnisse laufen über
// Events"), never a synchronous export return.
assert.match(scanBlock, /local scanResult = callIngress\(function\(requestId\)\n\s+ingress\(\):wailsCheckDebugTools\(requestId\)\n\s+end, DEBUG_TOOL_SCAN_TIMEOUT_MS\)/);
assert.doesNotMatch(serverLua, /wailsCheckDebugTools\(\)/, "no caller may use the old synchronous form");
assert.match(scanBlock, /local debugToolOk, foundTool = pcall\(scanDebugTools\)\n\s+if debugToolOk and foundTool then\n\s+reportServerTamper\('debug\/analysis tool detected: ' \.\. tostring\(foundTool\)\)/);
// Periodic rescan: a loop on its own thread, not a timer chain, and a clean scan keeps looping.
assert.match(scanBlock, /CreateThread\(function\(\)\n\s+while true do\n\s+Wait\(DEBUG_TOOL_RESCAN_INTERVAL_MS\)\n\s+local rescanOk, rescanTool = pcall\(scanDebugTools\)/);
assert.match(scanBlock, /reportServerTamper\('debug\/analysis tool detected \(periodic scan\): ' \.\. tostring\(rescanTool\)\)\n\s+return\n\s+end\n\s+end\n\s+end\)/);
assert.match(scanBlock, /local DEBUG_TOOL_RESCAN_INTERVAL_MS = 90000/);
assert.doesNotMatch(scanBlock, /Citizen\.SetTimeout/);
// Deadlines grow outward: the Lua wait must outlast ingress.js's own execFile timeout.
const luaScanTimeout = Number(scanBlock.match(/local DEBUG_TOOL_SCAN_TIMEOUT_MS = (\d+)/)[1]);
const jsScanTimeout = Number(ingressJs.match(/const DEBUG_TOOL_SCAN_TIMEOUT_MS = (\d+);/)[1]);
assert.ok(luaScanTimeout > jsScanTimeout, "the Lua wait must outlast the tasklist timeout");
// No synchronous tasklist on the server main thread any more.
assert.doesNotMatch(ingressJs, /_execSync\(\s*'tasklist'/);
assert.match(ingressJs, /_execFile = _childProcess\.execFile;/, "execFile is captured at load with the other child_process references");

// ---- the shipped Lua scan helper against a faked callIngress ------------------------------------
{
  const helper = between(scanBlock, "local DEBUG_TOOL_SCAN_TIMEOUT_MS = ", "\n    local debugToolOk, foundTool");
  const runHelper = (resultLua) => {
    const source = `
local calls = {}
local function ingress() return { wailsCheckDebugTools = function(_, requestId) calls[#calls + 1] = requestId end } end
local function callIngress(fn, timeoutMs)
  assert(timeoutMs == ${luaScanTimeout})
  fn('r1')
  return ${resultLua}
end
${helper}
local ok, tool = pcall(scanDebugTools)
assert(ok and #calls == 1 and calls[1] == 'r1')
return tool
`;
    const state = lauxlib.luaL_newstate();
    lualib.luaL_openlibs(state);
    try {
      assert.equal(lauxlib.luaL_loadstring(state, to_luastring(source)), lua.LUA_OK);
      const ran = lua.lua_pcall(state, 0, 1, 0);
      assert.equal(ran, lua.LUA_OK, ran === lua.LUA_OK ? "" : to_jsstring(lua.lua_tostring(state, -1)));
      return lua.lua_isnil(state, -1) ? null : to_jsstring(lua.lua_tostring(state, -1));
    } finally {
      lua.lua_close(state);
    }
  };
  assert.equal(runHelper("{ ok = true, tool = 'fiddler.exe' }"), "fiddler.exe");
  assert.equal(runHelper("{ ok = true }"), null, "a clean scan is no finding");
  assert.equal(runHelper("{ ok = false, error = 'tasklist_failed' }"), null, "a failed scan is no finding");
  assert.equal(runHelper("{ ok = false, error = 'timeout waiting for ingress.js result' }"), null, "a timeout is no finding");
  assert.equal(runHelper("{ ok = 'true', tool = 'fiddler.exe' }"), null, "only a real ok counts");
  assert.equal(runHelper("{ ok = true, tool = 5 }"), null, "only a string tool counts");
}

// ---- the shipped ingress.js export against a faked execFile -------------------------------------
function loadScanExport({ platform = "win32", execFile, hasExecFile = true }) {
  const handlers = new Map();
  const delivered = [];
  const execCalls = [];
  const fakeChildProcess = {
    execSync: () => Buffer.from("wails"),
    execFileSync: () => Buffer.from(""),
  };
  if (hasExecFile) {
    fakeChildProcess.execFile = (...args) => { execCalls.push(args); return execFile(...args); };
  }
  const fakeRequire = (name) => (name === "node:child_process" || name === "child_process" ? fakeChildProcess : nodeRequire(name));
  const fakeProcess = Object.create(process);
  Object.defineProperty(fakeProcess, "platform", { value: platform });
  fakeProcess.exit = () => {};
  const before = {
    unhandledRejection: new Set(process.listeners("unhandledRejection")),
    uncaughtException: new Set(process.listeners("uncaughtException")),
  };
  const execute = new Function(
    "require", "module", "exports", "global", "onNet", "emit", "emitNet",
    "process", "setTimeout", "setInterval", "clearInterval", "console", "TriggerEvent", "on",
    ingressJs,
  );
  try {
    execute(
      fakeRequire,
      { exports: {} },
      (name, handler) => handlers.set(name, handler),
      {
        WebSocket: function TestWebSocket() {},
        GetConvar: () => "",
        GetCurrentResourceName: () => "Wails",
        GetInvokingResource: () => "Wails",
      },
      undefined, undefined, undefined,
      fakeProcess,
      () => ({ unref() {}, ref() {} }),
      () => ({ unref() {}, ref() {} }),
      () => {},
      { ...console, error: () => {}, log: () => {}, warn: () => {} },
      (name, _capability, requestId, json) => {
        if (name === "wails:internal:result") delivered.push([requestId, JSON.parse(json)]);
      },
      () => {},
    );
  } finally {
    for (const eventName of ["unhandledRejection", "uncaughtException"]) {
      for (const listener of process.listeners(eventName)) {
        if (!before[eventName].has(listener)) process.removeListener(eventName, listener);
      }
    }
  }
  const scan = handlers.get("wailsCheckDebugTools");
  assert.equal(typeof scan, "function", "the export must be registered");
  return { scan, delivered, execCalls };
}

{ // a hit, regardless of case, and the execFile shape
  const run = loadScanExport({ execFile: (_file, _args, _options, callback) => callback(null, "Image Name\r\nSystem\r\nFiddler.EXE   1234 Console\r\n") });
  run.scan("r1");
  assert.deepEqual(run.delivered, [["r1", { ok: true, tool: "fiddler.exe" }]]);
  const [file, args, options] = run.execCalls[0];
  assert.equal(file, "tasklist");
  assert.deepEqual(args, []);
  assert.equal(options.windowsHide, true);
  assert.equal(options.timeout, jsScanTimeout);
  assert.equal(options.maxBuffer, 8 * 1024 * 1024);
}
{ // WIRESHARK.exe in upper case
  const run = loadScanExport({ execFile: (_f, _a, _o, callback) => callback(null, Buffer.from("WIRESHARK.EXE 1 Console")) });
  run.scan("r2");
  assert.deepEqual(run.delivered, [["r2", { ok: true, tool: "wireshark.exe" }]]);
}
{ // no hit
  const run = loadScanExport({ execFile: (_f, _a, _o, callback) => callback(null, "System Idle Process\r\nexplorer.exe\r\n") });
  run.scan("r3");
  assert.deepEqual(run.delivered, [["r3", { ok: true, tool: null }]]);
}
{ // the callback is asynchronous in reality: nothing is delivered before it runs
  let pending = null;
  const run = loadScanExport({ execFile: (_f, _a, _o, callback) => { pending = callback; } });
  run.scan("r4");
  assert.deepEqual(run.delivered, [], "no result before tasklist finished");
  pending(null, "charles.exe");
  assert.deepEqual(run.delivered, [["r4", { ok: true, tool: "charles.exe" }]]);
}
{ // an error (timeout, maxBuffer, non-zero exit) is a failed scan, never a finding
  const run = loadScanExport({ execFile: (_f, _a, _o, callback) => callback(Object.assign(new Error("killed"), { killed: true }), "fiddler.exe") });
  run.scan("r5");
  assert.deepEqual(run.delivered, [["r5", { ok: false, error: "tasklist_failed" }]]);
}
{ // a synchronous throw delivers exactly once
  const run = loadScanExport({ execFile: () => { throw new Error("spawn EPERM"); } });
  run.scan("r6");
  assert.deepEqual(run.delivered, [["r6", { ok: false, error: "tasklist_failed" }]]);
}
{ // a throw after the callback already ran must not deliver twice
  const run = loadScanExport({ execFile: (_f, _a, _o, callback) => { callback(null, "nothing"); throw new Error("late"); } });
  run.scan("r7");
  assert.deepEqual(run.delivered, [["r7", { ok: true, tool: null }]]);
}
{ // a callback invoked twice must not deliver twice
  const run = loadScanExport({ execFile: (_f, _a, _o, callback) => { callback(null, "mitmproxy.exe"); callback(new Error("x")); } });
  run.scan("r8");
  assert.deepEqual(run.delivered, [["r8", { ok: true, tool: "mitmproxy.exe" }]]);
}
{ // execFile missing on Windows
  const run = loadScanExport({ hasExecFile: false });
  run.scan("r9");
  assert.deepEqual(run.delivered, [["r9", { ok: false, error: "tasklist_failed" }]]);
}
{ // not Windows: no process is spawned, still exactly one answer
  const run = loadScanExport({ platform: "linux", execFile: () => { throw new Error("must not run"); } });
  run.scan("r10");
  assert.deepEqual(run.delivered, [["r10", { ok: true, tool: null }]]);
  assert.equal(run.execCalls.length, 0);
}

function runLua(body) {
  // Extraction stops right at the DevMode branch (before the retry/blacklist round-trip further
  // down reportServerTamper, which is unrelated to what this test verifies) - closed with a plain
  // 'end' below. That is real, un-truncated code for every line this test asserts on; only the
  // retry loop past it is left out.
  const source = `
local events = {}
local Wails = { RuntimeSettings = { DevMode = false } }
local DEV = false
local WailsSessionSecurityPrivate = {}
local function logWarn(msg) events[#events + 1] = { 'warn', msg } end
local function logDev(msg) events[#events + 1] = { 'dev', msg } end
local function lockProtectionGate(reason, hard) events[#events + 1] = { 'lock', reason, hard } end
${devModeConfirmedBlock}
${tamperBlock}
end
${body}
`;
  const state = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(state);
  try {
    const compiled = lauxlib.luaL_loadstring(state, to_luastring(source));
    assert.equal(compiled, lua.LUA_OK, compiled === lua.LUA_OK ? "" : `debug-tool-scan vector must compile: ${to_jsstring(lua.lua_tostring(state, -1))}`);
    const ran = lua.lua_pcall(state, 0, 0, 0);
    assert.equal(ran, lua.LUA_OK, ran === lua.LUA_OK ? "" : to_jsstring(lua.lua_tostring(state, -1)));
  } finally {
    lua.lua_close(state);
  }
}

runLua(`
-- DevMode off (either signal false, or both): full enforcement, exactly as before this change.
reportServerTamper('debug/analysis tool detected: fiddler.exe')
assert(#events == 2, 'expected warn+lock, got ' .. #events)
assert(events[1][1] == 'warn' and events[2][1] == 'lock' and events[2][3] == true)
`);

runLua(`
-- Only DEV true, Wails.RuntimeSettings.DevMode false: must NOT suppress (single-signal tamper of
-- just the local variable must not be enough to escape enforcement).
DEV = true
reportServerTamper('x')
assert(#events == 2 and events[2][1] == 'lock', 'a single true signal must not suppress enforcement')
`);

runLua(`
-- Only Wails.RuntimeSettings.DevMode true, DEV false: same, must not suppress either.
Wails.RuntimeSettings.DevMode = true
reportServerTamper('x')
assert(#events == 2 and events[2][1] == 'lock', 'a single true signal must not suppress enforcement')
`);

runLua(`
-- Both true: suppressed. No gate lock, no network round-trip - only a dev log.
DEV = true
Wails.RuntimeSettings.DevMode = true
reportServerTamper('debug/analysis tool detected: fiddler.exe')
assert(#events == 2, 'expected warn+dev only, got ' .. #events)
assert(events[1][1] == 'warn' and events[2][1] == 'dev')
assert(tostring(events[2][2]):find('debug/analysis tool detected: fiddler.exe', 1, true), 'the suppressed dev log must still name the real reason')
`);

console.log("Debug-tool scan + DevMode-aware server tamper: PASS (async tasklist via execFile delivers exactly once on every path, periodic rescan loops, suppression requires two independent DevMode signals, never a partial suppression)");
