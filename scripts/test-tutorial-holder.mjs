// AntiSoloSession and framework tutorial sessions. Qbox (qbx_core) starts a solo tutorial session while
// its scripts load and in its character selection, and ends it itself on player load. A session an
// integrated resource starts (provenance-checked) is not judged until that resource ends it (plus a short
// grace while the end takes effect) or stops. Runs the shipped shared.lua hook and the client holder and
// lane code in a real Lua VM. Nothing here is a live FXServer result.
import assert from "node:assert/strict";
import fs from "node:fs";
import { lua, lauxlib, lualib, to_jsstring, to_luastring } from "fengari";

const read = (path) => fs.readFileSync(new URL(path, import.meta.url), "utf8").replace(/\r\n?/g, "\n");
const client = read("../Wails/stuff/client/client.lua");
const sharedLua = read("../Wails/stuff/shared/shared.lua");
const sharedJs = read("../Wails/stuff/shared/shared.js");

function between(source, start, end) {
  const from = source.indexOf(start);
  assert.ok(from >= 0, `missing start marker: ${start}`);
  const to = source.indexOf(end, from + start.length);
  assert.ok(to > from, `missing end marker: ${end}`);
  return source.slice(from, to);
}

function runLua(code, label) {
  const vm = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(vm);
  const loaded = lauxlib.luaL_loadstring(vm, to_luastring(code));
  assert.equal(loaded, lua.LUA_OK, `${label} must compile: ${loaded === lua.LUA_OK ? "" : to_jsstring(lua.lua_tostring(vm, -1))}`);
  const status = lua.lua_pcall(vm, 0, 1, 0);
  const error = status === lua.LUA_OK ? "" : to_jsstring(lua.lua_tostring(vm, -1));
  lua.lua_close(vm);
  return { ok: status === lua.LUA_OK, error };
}

// ---- Static contracts ----
for (const name of ["NetworkStartSoloTutorialSession", "NetworkEndTutorialSession"]) {
  assert.match(sharedLua, new RegExp(`local provenanceCheckedNatives = \\{[^}]*\\b${name} = true`), `${name}: provenance-checked in shared.lua`);
  assert.match(client, new RegExp(`Trusted\\.ProvenanceCheckedObservationNatives = \\{[^}]*\\b${name} = true`), `${name}: provenance-checked on the client`);
  assert.match(sharedJs, new RegExp(`const clientObservedNatives = new Set\\(\\[[^\\]]*"${name}"`), `${name}: observed by shared.js on the client`);
}
const exportStart = client.indexOf("'ObserveInstalledAction', function(nativeName, detail, unmanaged)");
assert.ok(exportStart > 0);
const exportHead = client.slice(exportStart, client.indexOf("local invokingResource = protectedDynamicFunctions.GetInvokingResource()", exportStart));
assert.match(
  exportHead,
  /nativeName == 'NetworkStartSoloTutorialSession' or nativeName == 'NetworkEndTutorialSession' then\s*return Trusted\.recordInstalledTutorialState\(nativeName, unmanaged\)/,
  "tutorial observations go to the local holder before the generic path",
);
const holderBlock = between(client, "    Trusted.TUTORIAL_END_GRACE_MS = 10000", "\n    Trusted.pcall(Trusted.registerInstalledActionExport, 'ObserveInstalledAction'");
assert.doesNotMatch(holderBlock, /internalTriggerServerEvent|grantPlayerAction|actionGrants/, "the tutorial hold stays local");
assert.match(holderBlock, /Trusted\.managedObservationResource\(starting and unmanaged or nil\)/,
  "a start needs the shared trust check including provenance");
assert.match(client, /trustedSessionState\.installedTutorialHolders\[stoppedResource\] = nil/, "a stopped resource releases its hold");

// ---- Client holder and the AntiSoloSession lane, run together ----
const lane = between(client, "                    if enabled('AntiSoloSession') then", "\n                    if Trusted.PROFILER_SCOPES then legacySection('legacy:voice') end");
const laneVector = (laneSource) => `
  local clock = 0
  local trustedSessionState = { installedTutorialHolders = {} }
  local function privatePinnedNative() return function() return clock end end
  local managedResource, unmanagedSeen = 'qbx_core', nil
  local Trusted = { pairs = pairs, type = type, math = math }
  function Trusted.managedObservationResource(unmanaged)
    unmanagedSeen = unmanaged
    if unmanaged == true then return nil end
    return managedResource
  end
  ${holderBlock}
  local inSession, reports = false, 0
  local function enabled(name) return name == 'AntiSoloSession' end
  local function native(name)
    if name == 'GetGameTimer' then return clock end
    if name == 'NetworkIsInTutorialSession' then return inSession end
  end
  local function report(kind, reason)
    assert(kind == 'AntiSoloSession' and reason == 'Player tried to use solo session (V118)')
    reports = reports + 1
    return true
  end
  local ped, detectionConfigRevision = 1, 1
  local soloSessionContext, nextSoloSessionContext = nil, nil
  local function sample(at)
    clock = at
    ${laneSource}
    soloSessionContext = nextSoloSessionContext
  end

  -- qbx_core starts the session while loading; the deferred start reaches Wails before judging begins.
  assert(Trusted.recordInstalledTutorialState('NetworkStartSoloTutorialSession', nil) == true)
  inSession = true
  sample(5000)
  sample(10000)
  assert(reports == 0, 'a session the integrated resource started is not judged')
  -- qbx_core ends it on player load; the end takes a moment, the grace covers it.
  clock = 20000
  assert(Trusted.recordInstalledTutorialState('NetworkEndTutorialSession', nil) == true)
  sample(25000)
  assert(reports == 0, 'the session is still ending inside the grace')
  inSession = false
  sample(31000)
  assert(Trusted.installedTutorialHeld(31000) == false, 'an ended hold stops counting after the grace')
  assert(next(trustedSessionState.installedTutorialHolders) == nil, 'and is dropped when asked')
  -- Later a session nobody vouched for starts: judged as before, once per entry.
  inSession = true
  sample(36000)
  sample(41000)
  assert(reports == 1, 'an unexplained session is reported once')

  -- A start the provenance check rejects vouches for nothing.
  trustedSessionState.installedTutorialHolders = {}
  assert(Trusted.recordInstalledTutorialState('NetworkStartSoloTutorialSession', true) == false)
  assert(unmanagedSeen == true)
  assert(next(trustedSessionState.installedTutorialHolders) == nil)
  -- An end is never vetoed by provenance: it can only narrow the exemption.
  assert(Trusted.recordInstalledTutorialState('NetworkStartSoloTutorialSession', nil) == true)
  Trusted.recordInstalledTutorialState('NetworkEndTutorialSession', true)
  assert(unmanagedSeen == nil)
  assert(trustedSessionState.installedTutorialHolders.qbx_core.endedAt ~= nil)

  -- Another resource ending a session does not end qbx_core's hold.
  trustedSessionState.installedTutorialHolders = {}
  Trusted.recordInstalledTutorialState('NetworkStartSoloTutorialSession', nil)
  managedResource = 'other_resource'
  Trusted.recordInstalledTutorialState('NetworkEndTutorialSession', nil)
  assert(trustedSessionState.installedTutorialHolders.qbx_core.endedAt == nil)
  assert(Trusted.installedTutorialHeld(100000) == true)
  -- Wails itself or a non-integrated resource never vouches.
  trustedSessionState.installedTutorialHolders = {}
  managedResource = nil
  assert(Trusted.recordInstalledTutorialState('NetworkStartSoloTutorialSession', nil) == false)
  assert(Trusted.installedTutorialHeld(100000) == false)
  return true
`;
const shipped = runLua(laneVector(lane), "tutorial holder lane vector");
assert.ok(shipped.ok, `tutorial holder lane vector must run: ${shipped.error}`);
const unguardedLane = lane.replace(/\s*and not Trusted\.installedTutorialHeld\(now\)\s*\n/, "\n");
assert.notEqual(unguardedLane, lane);
assert.equal(runLua(laneVector(unguardedLane), "unguarded lane").ok, false, "a lane that ignores the hold must fail the vector");
const noGrace = holderBlock.replace("if Trusted.recentStamp(holder.endedAt, now, Trusted.TUTORIAL_END_GRACE_MS) then return true end", "");
assert.notEqual(noGrace, holderBlock);
{
  const mutated = laneVector(lane).replace(holderBlock, noGrace);
  assert.equal(runLua(mutated, "no end grace").ok, false, "without the end grace the ending session would be judged");
}

// ---- shared.lua: the client hook and the deferred send ----
const hook = between(sharedLua, "if not isServer and not guardOnly then\n    -- Frameworks start the session", "\n\ninstallHook('SetPlayerModel'");
const hookVector = (hookSource, isServer, guardOnly) => `
  LPH_ATTRIBUTES, PRESET, FAST = function() end, function() end, false
  local isServer, guardOnly = ${isServer}, ${guardOnly}
  local wailsRuntimeExportsReady = false
  local sent, nativeCalls, finding = {}, {}, nil
  local originalType, originalPcall = type, pcall
  local function clientCallerProvenance(nativeName, allowRuntime)
    assert(nativeName == 'NetworkStartSoloTutorialSession' and allowRuntime == false)
    return finding
  end
  local originalExports = { Wails = { ObserveInstalledAction = function(_, nativeName, detail, unmanaged)
    sent[#sent + 1] = nativeName .. ':' .. tostring(detail) .. ':' .. tostring(unmanaged)
  end } }
  local pendingThread = nil
  local function originalCreateThread(fn) pendingThread = coroutine.create(fn) end
  local function originalWait() coroutine.yield() end
  local start = function() nativeCalls[#nativeCalls + 1] = 'start'; return 7 end
  local stop = function() nativeCalls[#nativeCalls + 1] = 'end'; return 8 end
  NetworkStartSoloTutorialSession, NetworkEndTutorialSession = start, stop
  ${hookSource}
  if isServer or guardOnly then
    assert(NetworkStartSoloTutorialSession == start and NetworkEndTutorialSession == stop)
    return true
  end
  -- Called while the resource loads: the native runs at once, the state waits for Wails.
  assert(NetworkStartSoloTutorialSession() == 7)
  assert(#sent == 0 and pendingThread ~= nil)
  local thread = pendingThread
  pendingThread = nil
  assert(coroutine.resume(thread))
  assert(#sent == 0, 'nothing is sent before Wails is ready')
  -- A second call before readiness keeps one waiting thread and only the latest state.
  assert(NetworkStartSoloTutorialSession() == 7)
  assert(pendingThread == nil, 'one waiting thread at a time')
  wailsRuntimeExportsReady = true
  assert(coroutine.resume(thread))
  assert(coroutine.status(thread) == 'dead')
  assert(#sent == 1 and sent[1] == 'NetworkStartSoloTutorialSession:true:nil', sent[1])
  -- Once ready, start and end are sent directly.
  assert(NetworkEndTutorialSession() == 8)
  assert(#sent == 2 and sent[2] == 'NetworkEndTutorialSession:false:nil', sent[2])
  -- A start the provenance check rejects is not sent; the native still runs.
  finding = 'injected'
  assert(NetworkStartSoloTutorialSession() == 7)
  assert(#sent == 2, 'an injected start vouches for nothing')
  -- An injected end still clears.
  assert(NetworkEndTutorialSession() == 8)
  assert(#sent == 3 and sent[3] == 'NetworkEndTutorialSession:false:nil')
  assert(table.concat(nativeCalls, '|') == 'start|start|end|start|end')
  return true
`;
for (const [isServer, guardOnly] of [[false, false], [true, false], [false, true]]) {
  const result = runLua(hookVector(hook, isServer, guardOnly), `tutorial hook vector server=${isServer} guard=${guardOnly}`);
  assert.ok(result.ok, `tutorial hook vector (server=${isServer}, guard=${guardOnly}) must run: ${result.error}`);
}
const ungatedHook = hook.replace("managed = ok and finding == nil", "managed = true");
assert.notEqual(ungatedHook, hook);
assert.equal(runLua(hookVector(ungatedHook, false, false), "ungated hook").ok, false,
  "a start without the provenance gate must fail the vector");
const undeferredHook = hook.replace("if wailsRuntimeExportsReady then\n                        sendTutorialState()", "if true then\n                        sendTutorialState()");
assert.notEqual(undeferredHook, hook);
assert.equal(runLua(hookVector(undeferredHook, false, false), "undeferred hook").ok, false,
  "sending before Wails is ready must fail the vector");

console.log("Tutorial session holder (real Lua VM): PASS (4 mutations rejected)");
