import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { lua, lauxlib, lualib, to_luastring, to_jsstring } from "fengari";
import { defaultLegacyDetectionPolicy, isLegacyDetectionPolicy, toLicensePolicySnapshot, toRuntimeLicenseSettings } from "../Panel/packages/types/src/index.ts";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
function extract(source, start, end) {
  const first = source.indexOf(start), last = source.indexOf(end, first + start.length);
  assert.ok(first >= 0 && last > first, `Missing production block: ${start}`);
  return source.slice(first, last);
}
function luaValue(value) {
  if (Array.isArray(value)) return `{${value.map(luaValue).join(",")}}`;
  if (value && typeof value === "object") return `{${Object.entries(value).map(([k, v]) => `[${JSON.stringify(k)}]=${luaValue(v)}`).join(",")}}`;
  return JSON.stringify(value);
}
const client = read("Wails/stuff/client/client.lua"), server = read("Wails/stuff/server/server.lua");
const ingress = read("Wails/stuff/server/ingress.js"), ui = read("Wails/web/ui.js");
const sharedLua = read("Wails/stuff/shared/shared.lua"), sharedJs = read("Wails/stuff/shared/shared.js");
const cameraConstructors = ["CreateCam", "CreateCamera", "CreateCamWithParams", "CreateCameraWithParams"];
const constructorCalls = [];
let constructorHandle = 0;
const wrapperContext = { observe: (...args) => constructorCalls.push(args) };
for (const name of cameraConstructors) wrapperContext[name] = (type, ...args) => {
  assert.equal(type, "DEFAULT_SCRIPTED_CAMERA"); assert.deepEqual(args, [true, 1, 2]);
  return ++constructorHandle;
};
runInNewContext(extract(sharedJs, '    for (const name of [\n      "CreateCam",', '    wrap("DestroyCam"'), wrapperContext);
for (const name of cameraConstructors) {
  const handle = wrapperContext[name]("DEFAULT_SCRIPTED_CAMERA", true, 1, 2);
  const [action, observedName, target, detail] = constructorCalls.at(-1);
  assert.equal(action, "camera"); assert.equal(observedName, name); assert.equal(target, true);
  assert.equal(detail.handle, handle); assert.equal(detail.cameraType, "DEFAULT_SCRIPTED_CAMERA");
}
const isPlainObject = (value) => !!value && typeof value === "object" && !Array.isArray(value);
const validators = new Function("isPlainObject", "hasOnlyKeys", `${extract(ingress,
  "const RUNTIME_BOOLEAN_SETTING_KEYS", "function validPolicySnapshot(value)")}; return {validRuntimeSettings, validLegacyDetectionPolicy};`)(
  isPlainObject, (value, keys) => isPlainObject(value) && Object.keys(value).every((key) => keys.has(key)),
);
const policy = { ...defaultLegacyDetectionPolicy(), FreeCamWhitelist: ["shop:DEFAULT_SCRIPTED_CAMERA"] };
const settings = { ...toRuntimeLicenseSettings({ WailsConnectionLogs: false }), LegacyDetectionPolicy: policy };
const fixture = { policyRevision: 1, configuration: { AntiFreeCam: true }, settings, gameplayProofEnabled: false };
assert.deepEqual(defaultLegacyDetectionPolicy().FreeCamWhitelist, []);
assert.equal(toRuntimeLicenseSettings({}).WailsConnectionLogs, true);
for (const version of [undefined, "0.2.47", "0.2.48", "0.2.49-beta.1"]) {
  const snapshot = toLicensePolicySnapshot(fixture, version);
  assert.ok(!("WailsConnectionLogs" in snapshot.runtimeSettings));
  assert.ok(!("FreeCamWhitelist" in snapshot.legacyDetectionPolicy));
}
const snapshot = toLicensePolicySnapshot(fixture, "0.2.49");
assert.equal(snapshot.runtimeSettings.WailsConnectionLogs, false);
assert.deepEqual(snapshot.legacyDetectionPolicy.FreeCamWhitelist, policy.FreeCamWhitelist);
for (const value of [undefined, true, false]) {
  const input = { ...snapshot.runtimeSettings };
  if (value === undefined) delete input.WailsConnectionLogs; else input.WailsConnectionLogs = value;
  assert.equal(validators.validRuntimeSettings(input), true);
}
for (const bad of [null, 0, 1, "false", [], {}]) {
  assert.equal(validators.validRuntimeSettings({ ...snapshot.runtimeSettings, WailsConnectionLogs: bad }), false);
}
for (const validate of [isLegacyDetectionPolicy, validators.validLegacyDetectionPolicy]) {
  assert.equal(validate(policy), true);
  for (const bad of [[""], ["*"], ["*:DEFAULT_SCRIPTED_CAMERA"], ["shop:cam:extra"], ["camera"], ["ä:cam"], [1], ["r:" + "a".repeat(127)], Array(513).fill("r:cam"), "r:cam"]) {
    assert.equal(validate({ ...policy, FreeCamWhitelist: bad }), false);
  }
}

const source = `
LPH_ATTRIBUTES, VM, PRESET, ERROR_HANDLING = function() end, function() end, function() end, function() end
LPH_ATTRIBUTES, VM, PRESET, ERROR_HANDLING = function() end, function() end, function() end, function() end
do
  local handle, observations = 0, {}
  local function observe(action, name, target, detail)
    assert(action=='camera' and target==true and detail.handle==handle)
    observations[#observations+1]={name=name,detail=detail}
  end
  local names = ${luaValue(cameraConstructors)}
  for _, name in ipairs(names) do
    _G[name] = function(cameraType, ...)
      local args = table.pack(...)
      assert(cameraType=='DEFAULT_SCRIPTED_CAMERA' and args.n==3 and args[1]==true and args[2]==1 and args[3]==2)
      handle=handle+1; return handle
    end
  end
${extract(sharedLua, "    for _, nativeName in ipairs({\n        'CreateCam',", "    installHook('DestroyCam'")}
  for _, name in ipairs(names) do
    local result = _G[name]('DEFAULT_SCRIPTED_CAMERA', true, 1, 2)
    assert(result==handle and observations[#observations].name==name)
    assert(observations[#observations].detail.cameraType=='DEFAULT_SCRIPTED_CAMERA')
  end
end
WailsSessionSecurityPrivate = {}
local Trusted = { type=type, next=next, rawget=rawget, math=math, string=string, ipairs=ipairs, pairs=pairs, pcall=pcall }
Trusted.foreignNuiFocusExcuses = function() return false end
${extract(server, "function WailsSessionSecurityPrivate.validateRuntimeSettings(settings)", "function WailsSessionSecurityPrivate.validateLegacyDetectionPolicy(policy)")}
${extract(server, "function WailsSessionSecurityPrivate.validateLegacyDetectionPolicy(policy)", "function WailsSessionSecurityPrivate.legacyDetectionPolicyCompatible")}
${extract(client, "Trusted.sanitizeLegacyDetectionPolicy = function(policy)", "Trusted.legacyDetectionPolicyCompatible")}
local runtime = ${luaValue(snapshot.runtimeSettings)}
assert(WailsSessionSecurityPrivate.validateRuntimeSettings(runtime).WailsConnectionLogs == false)
runtime.WailsConnectionLogs = nil
assert(WailsSessionSecurityPrivate.validateRuntimeSettings(runtime).WailsConnectionLogs == true)
runtime.WailsConnectionLogs = 'false'
assert(WailsSessionSecurityPrivate.validateRuntimeSettings(runtime) == nil)
for _, validate in ipairs({WailsSessionSecurityPrivate.validateLegacyDetectionPolicy, Trusted.sanitizeLegacyDetectionPolicy}) do
  local policy = ${luaValue(policy)}
  assert(validate(policy).FreeCamWhitelist[1] == 'shop:DEFAULT_SCRIPTED_CAMERA')
  for _, bad in ipairs({{''}, {'*'}, {'shop:cam:extra'}, {'camera'}, {'ä:cam'}, {1}, {string.rep('a',129)}, {[2]='r:cam'}, {key='r:cam'}, 'r:cam'}) do
    policy.FreeCamWhitelist = bad
    assert(validate(policy) == nil, 'invalid camera list accepted')
  end
  policy.FreeCamWhitelist = {}; for i=1,513 do policy.FreeCamWhitelist[i]='r:cam' end
  assert(validate(policy) == nil)
  policy.FreeCamWhitelist = nil
  assert(#validate(policy).FreeCamWhitelist == 0)
end
local trustedSessionState = { installedCameras={}, legacyDetectionPolicy={}, installedActionBuckets={}, installedNetworkObservationTimes={} }
local resourceStates = {shop='started', other='started'}
local alive = {[10]=true, [11]=1, [12]=true}
local invokingResource, marker, now, activeCamera = 'shop', '6', 0, 10
local protectedDynamicFunctions = {
  GetInvokingResource=function() return invokingResource end,
  GetResourceMetadata=function() return marker end,
  GetResourceState=function(resource) return resourceStates[resource] end,
}
local function privatePinnedNative(name)
  if name == 'DoesCamExist' then return function(handle) return alive[handle] or false end end
  if name == 'GetRenderingCam' then return function() return activeCamera end end
  if name == 'GetGameTimer' then return function() return now end end
  if name == 'GetHashKey' then return function(name) return name:lower() == 'default_scripted_camera' and 101 or 202 end end
  error('unexpected native '..name)
end
${extract(client, "Trusted.NormalizeInstalledIntentValue = function(value)", "Trusted.UpdateInstalledWeaponAuthorization = function")}
local observe
Trusted.registerInstalledActionExport = function(name, callback) assert(name=='ObserveInstalledAction'); observe=callback end
Trusted.installedActionNativeCategories = {CreateCam='camera', CreateCamera='camera', CreateCamWithParams='camera', CreateCameraWithParams='camera', DestroyCam='camera', DestroyAllCams='camera', RenderScriptCams='camera'}
Trusted.allowedActionGrants = {camera=true}
Trusted.installedIntentNativeKinds, Trusted.InstalledPersistentObservationNatives = {}, {}
Trusted.OutfitObservationNatives = {}
Trusted.InstalledVehicleVariantRules = {}
Trusted.ProvenanceCheckedObservationNatives = {CreateCam=true, CreateCamera=true, CreateCamWithParams=true, CreateCameraWithParams=true, DestroyCam=true, DestroyAllCams=true, RenderScriptCams=true}
Trusted.InstalledProtectionStates = {}
Trusted.InstalledStateRules = {}
Trusted.ServerConsumedObservationNatives = {}
${extract(client, "    Trusted.pcall(Trusted.registerInstalledActionExport, 'ObserveInstalledAction'", "\nend\n\ndo\n    local signalInstalledRuntimeReady = Trusted.SignalInstalledRuntimeReady")}
local function configure(list) trustedSessionState.legacyDetectionPolicy = {FreeCamWhitelist=list} end
local function created(handle, cameraType) return observe('CreateCam', {handle=handle, cameraType=cameraType, resource='shop'}) end
configure({})
assert(created(10, 'DEFAULT_SCRIPTED_CAMERA'))
assert(not Trusted.IsWhitelistedFreeCamera(10), 'empty list cannot exempt a camera')
configure({'shop:DEFAULT_SCRIPTED_CAMERA'})
assert(Trusted.IsWhitelistedFreeCamera(10))
invokingResource='other'; activeCamera=11; assert(created(11, 'DEFAULT_SCRIPTED_CAMERA'))
assert(not Trusted.IsWhitelistedFreeCamera(11), 'a claimed resource must not override GetInvokingResource')
invokingResource='shop'; activeCamera=12; assert(created(12, 'OTHER_CAMERA'))
assert(not Trusted.IsWhitelistedFreeCamera(12), 'other camera types remain protected')
activeCamera=10; observe('DestroyCam',10); assert(not Trusted.IsWhitelistedFreeCamera(10))
marker='invalid'; assert(not created(10,'DEFAULT_SCRIPTED_CAMERA')); marker='6'
assert(not Trusted.IsWhitelistedFreeCamera(10), 'uninstalled callers cannot register cameras')
assert(observe('CreateCameraWithParams', {handle=10, cameraType=101}))
assert(Trusted.IsWhitelistedFreeCamera(10), 'hashed camera constructors also work')
activeCamera=-1; observe('RenderScriptCams',{toggle=false}); assert(not Trusted.IsWhitelistedFreeCamera(10))
activeCamera=10; assert(Trusted.IsWhitelistedFreeCamera(10), 're-activating a retained camera preserves its exact attribution')
created(10,'DEFAULT_SCRIPTED_CAMERA'); resourceStates.shop='stopped'
assert(not Trusted.IsWhitelistedFreeCamera(10)); resourceStates.shop='started'
assert(not Trusted.IsWhitelistedFreeCamera(10), 'stopping a resource revokes its attribution')
created(10,'DEFAULT_SCRIPTED_CAMERA'); alive[10]=false
assert(not Trusted.IsWhitelistedFreeCamera(10)); alive[10]=true
assert(not Trusted.IsWhitelistedFreeCamera(10), 'destroyed/reused handles are not implicitly trusted')
created(10,'DEFAULT_SCRIPTED_CAMERA')
configure({}); assert(not Trusted.IsWhitelistedFreeCamera(10), 'removal applies without restarting')
configure({'SHOP:default_scripted_camera'}); assert(Trusted.IsWhitelistedFreeCamera(10))
local reports, resets, renderingCam = 0, 0, 10
local state, camRotation = {}, {x=1,y=2,z=3}
local hasScreenCoord, screenX, screenY, onScreen, occluded = true, 0, 0, true, true
local function native() return false end
local function hasGrant() return false end
local function resetStrike() resets=resets+1 end
local function report(kind) assert(kind=='AntiFreeCam'); reports=reports+1 end
local dead, transitionSettling, distanceIsLegit, freecamNow = false, false, true, 100000
local confirms = {}
local function confirm(kind, key) assert(kind=='AntiFreeCam'); confirms[#confirms+1]=key end
trustedSessionState.sessionAdmittedAt = 1
local function sample()
${extract(client, "                        local whitelistedCamera =", "\n                    elseif not enabled('AntiFreeCam')")}
end
sample(); assert(reports==0 and resets==4 and state.freecamLastRotation==nil)
configure({}); sample(); assert(reports==1, 'removing the whitelist restores the real Freecam branch')
configure({'shop:default_scripted_camera'}); renderingCam=11; activeCamera=11; sample()
assert(reports==2, 'an active camera from another resource must still be checked')
-- Rendering-camera flag: a camera the installer attributed to a running integrated resource is that
-- resource's own camera and needs no FreeCamWhitelist entry (owner decision 2026-10-09). Anything
-- the installer did not attribute stays judged. Phaze branch is kept out of the way (screen 1,1).
screenX, screenY = 1, 1; distanceIsLegit = false; configure({})
renderingCam = 10; activeCamera = 10; Trusted.TrackInstalledCamera('shop','DestroyAllCams')
assert(created(10, 'DEFAULT_SCRIPTED_CAMERA'))
assert(Trusted.IsInstalledRenderingCamera(10) and not Trusted.IsWhitelistedFreeCamera(10))
confirms = {}; sample()
assert(#confirms == 0, 'an installer-attributed far camera must not trip the rendering-camera flag')
resourceStates.shop = 'stopped'; confirms = {}; sample()
assert(#confirms == 1 and confirms[1] == 'freecam-rendering-camera', 'a stopped resource revokes the exemption')
resourceStates.shop = 'started'
renderingCam = 55; activeCamera = 55; confirms = {}; sample()
assert(#confirms == 1 and confirms[1] == 'freecam-rendering-camera', 'an unattributed camera is still judged')
invokingResource = 'shop'; renderingCam = 10; activeCamera = 10
trustedSessionState.sessionAdmittedAt = 0; created(10, 'DEFAULT_SCRIPTED_CAMERA'); confirms = {}; sample()
assert(#confirms == 0, 'join window unchanged')
trustedSessionState.sessionAdmittedAt = 1
Trusted.TrackInstalledCamera('shop','DestroyAllCams')
assert(not Trusted.IsWhitelistedFreeCamera(10))
local secureControlHandlers, nui = {}, {}
local function internalSendNUIMessage(message) nui[#nui+1]=message; return true end
${extract(client, "secureControlHandlers.session_gate = function(data)", "\nsecureControlHandlers.admin_message = function(data)")}
for _, phase in ipairs({'loading','admitted','hidden'}) do
  assert(secureControlHandlers.session_gate({phase=phase}))
  assert(nui[#nui].phase==phase and nui[#nui].type=='wails_session_toast')
end
assert(not secureControlHandlers.session_gate({phase='unexpected'}))
`;
const state = lauxlib.luaL_newstate(); lualib.luaL_openlibs(state);
try {
  let status = lauxlib.luaL_loadstring(state, to_luastring(source));
  assert.equal(status, lua.LUA_OK, to_jsstring(lua.lua_tostring(state,-1) ?? to_luastring("")));
  status = lua.lua_pcall(state,0,0,0);
  assert.equal(status, lua.LUA_OK, status === lua.LUA_OK ? "" : to_jsstring(lua.lua_tostring(state,-1)));
} finally { lua.lua_close(state); }
const toastState = new Function(`${extract(ui, "  function apply(phase, item)", "  function boot()")}
let toast={}, stage={hidden:false}, pendingPhase=null, loading=0, admitted=0, resets=0, lines=[];
function showLoading(){ loading++; } function finishAndClose(){ admitted++; } function reset(){ resets++; }
function progress(item){ lines.push(item); }
return {apply,stage,lines,counts:()=>({loading,admitted,resets})};`)();
// Auto Clientloader events are queued without touching visibility or the phase counters.
toastState.apply('progress', { kind: 'loading', resource: 'es_extended' });
assert.deepEqual(toastState.lines, [{ kind: 'loading', resource: 'es_extended' }]);
assert.equal(toastState.stage.hidden, false);
assert.deepEqual(toastState.counts(), {loading:0,admitted:0,resets:0});
toastState.apply('hidden'); assert.equal(toastState.stage.hidden,true);
assert.deepEqual(toastState.counts(),{loading:0,admitted:0,resets:1});
toastState.apply('loading'); assert.equal(toastState.stage.hidden,false);
toastState.apply('hidden'); toastState.apply('admitted'); assert.equal(toastState.stage.hidden,false);
for (const phase of ['loading','admitted']) {
  assert.ok(server.includes(`phase = Wails.RuntimeSettings.WailsConnectionLogs == false and 'hidden' or '${phase}'`));
}
console.log('Camera settings: TS/JS/Lua bounds, version gates, exact active-camera exception and NUI visibility PASS');
