import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { lua, lauxlib, lualib, to_luastring, to_jsstring } from "fengari";
import { defaultLegacyDetectionPolicy, isLegacyDetectionPolicy, toLicensePolicySnapshot } from "../Panel/packages/types/src/index.ts";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
function extract(source, start, end) {
  const first = source.indexOf(start), last = source.indexOf(end, first + start.length);
  assert.ok(first >= 0 && last > first, `Missing production block: ${start}`);
  return source.slice(first, last);
}
const server = read("Wails/stuff/server/server.lua"), client = read("Wails/stuff/client/client.lua");
const jsValidator = new Function("isPlainObject", `${extract(read("Wails/stuff/server/ingress.js"),
  "function validLegacyDetectionPolicy(value)", "function validPolicySnapshot(value)")}; return validLegacyDetectionPolicy;`)(
  (value) => !!value && typeof value === "object" && !Array.isArray(value),
);
const policy = { ...defaultLegacyDetectionPolicy(), LuaMenuWhitelist: ["CommonMenu"], VehicleSpeedToleranceKmh: 75 };
const fixture = { policyRevision: 1, configuration: { AntiLuaMenu: true, AntiVehicleModifications: true },
  settings: { LegacyDetectionPolicy: policy }, gameplayProofEnabled: false };
for (const version of [undefined, "0.2.46", "0.2.47", "0.2.48-beta.1"]) {
  const snapshot = toLicensePolicySnapshot(fixture, version);
  assert.equal(snapshot.legacyDetectionPolicy.LuaMenuWhitelist, undefined);
  assert.equal(snapshot.legacyDetectionPolicy.VehicleSpeedToleranceKmh, undefined);
  assert.deepEqual(snapshot.legacyDetectionPolicy.BlackListedVehicles, policy.BlackListedVehicles);
}
const previousPolicy = { ...policy }; delete previousPolicy.FreeCamWhitelist;
assert.deepEqual(toLicensePolicySnapshot(fixture, "0.2.48").legacyDetectionPolicy, previousPolicy);
for (const version of ["0.2.49", "0.2.50"]) {
  assert.deepEqual(toLicensePolicySnapshot(fixture, version).legacyDetectionPolicy, policy);
}
for (const validate of [isLegacyDetectionPolicy, jsValidator]) {
  assert.equal(validate(policy), true);
  for (const speed of [-2, 501, 1.5, NaN, Infinity, "75", null, false]) {
    assert.equal(validate({ ...policy, VehicleSpeedToleranceKmh: speed }), false);
  }
  for (const list of [[""], ["*"], ["menu name"], ["ä"], ["a".repeat(129)], Array(513).fill("name"), [1], "name"]) {
    assert.equal(validate({ ...policy, LuaMenuWhitelist: list }), false);
  }
}
function luaValue(value) {
  if (Array.isArray(value)) return `{${value.map(luaValue).join(",")}}`;
  if (value && typeof value === "object") return `{${Object.entries(value).map(([k, v]) => `[${JSON.stringify(k)}]=${luaValue(v)}`).join(",")}}`;
  return JSON.stringify(value);
}
const source = `
LPH_ATTRIBUTES, VM, PRESET, ERROR_HANDLING = function() end, function() end, function() end, function() end
WailsSessionSecurityPrivate = {}
local Trusted = { type = type, next = next, rawget = rawget, math = math, string = string, ipairs = ipairs, pcall = pcall }
Trusted.installedStateHeld = function() return false end
${extract(server, "function WailsSessionSecurityPrivate.validateLegacyDetectionPolicy(policy)", "function WailsSessionSecurityPrivate.legacyDetectionPolicyCompatible")}
${extract(client, "Trusted.sanitizeLegacyDetectionPolicy = function(policy)", "Trusted.legacyDetectionPolicyCompatible")}
for _, validate in ipairs({WailsSessionSecurityPrivate.validateLegacyDetectionPolicy, Trusted.sanitizeLegacyDetectionPolicy}) do
  local input = ${luaValue(policy)}
  assert(validate(input))
  for _, speed in ipairs({-1, 0, 75, 500}) do
    input.VehicleSpeedToleranceKmh = speed
    assert(validate(input).VehicleSpeedToleranceKmh == speed)
  end
  for _, bad in ipairs({-2, 501, 1.5, 0/0, math.huge, '75', false}) do
    input.VehicleSpeedToleranceKmh = bad
    assert(validate(input) == nil, 'invalid km/h value accepted')
  end
  input.VehicleSpeedToleranceKmh = -1
  for _, bad in ipairs({{''}, {'*'}, {'menu name'}, {'ä'}, {string.rep('a', 129)}, {1}, 'name', {[2] = 'sparse'}, {key = 'map'}}) do
    input.LuaMenuWhitelist = bad
    assert(validate(input) == nil, 'invalid whitelist accepted')
  end
  input.LuaMenuWhitelist = {}; for i = 1, 513 do input.LuaMenuWhitelist[i] = 'name' end
  assert(validate(input) == nil, 'oversized whitelist accepted')
  input.LuaMenuWhitelist, input.VehicleSpeedToleranceKmh = nil, nil
  local old = validate(input)
  assert(old and #old.LuaMenuWhitelist == 0 and old.VehicleSpeedToleranceKmh == -1)
  assert(old.BlackListedVehicles[1] == input.BlackListedVehicles[1], 'old policy must be retained')
end
local trustedSessionState = { legacyDetectionPolicy = {}, sessionAdmittedAt = 1 }
local suite = { menuTextures = {'commonmenu', 'other_menu'}, states = {} }
local reports, textureLoaded, baselineAllowed = 0, 'commonmenu', false
local function enabled(name) return name == 'AntiLuaMenu' end
local function native(name, fallback, texture) return texture == textureLoaded end
local function confirm(name, key, threshold, window)
  assert(name == 'AntiLuaMenu' and threshold == 2 and window == 25000)
  reports = reports + 1
end
local function textureBaselineAuthority() return baselineAllowed, true end
local function sample(list)
  trustedSessionState.legacyDetectionPolicy.LuaMenuWhitelist = list
  local before = reports
  local cycleOk, cycleError = true, nil
  -- client.lua declares this once outside its while-loop (persists across ticks, keyed on policy
  -- table identity); the extraction below starts after that declaration, so this test recreates
  -- it fresh per sample() call instead - exercises the same whitelist-matching semantics without
  -- needing the fixture to replace trustedSessionState.legacyDetectionPolicy's identity on every
  -- sample() the way a real policy push would.
  local luaMenuWhitelistCache = { policy = nil, set = {} }
  ${extract(client, "            if trustedSessionState.sessionAdmittedAt ~= 0 and enabled('AntiLuaMenu') then", "            commitGameplayDetection('luaMenu'")}
  assert(cycleOk, cycleError)
  return reports - before
end
assert(sample({}) == 1)
assert(sample({'COMMONMENU'}) == 0, 'exact case-insensitive whitelist match')
assert(sample({'common'}) == 1, 'partial names must not match')
textureLoaded = 'other_menu'; assert(sample({'commonmenu'}) == 1, 'other detections remain active')
textureLoaded = 'commonmenu'; assert(sample({'commonmenu'}) == 0)
assert(sample({}) == 1, 'removing whitelist entry takes effect immediately')
baselineAllowed = true; assert(sample({}) == 0)
-- Only the owner whitelist and the private load-time baseline exempt a texture; there is no
-- client-claimable texture authorization (the never-fed IsInstalledTextureAllowed is gone).
baselineAllowed = false; assert(sample({}) == 1)
trustedSessionState.sessionAdmittedAt = 0; assert(sample({}) == 0, 'no texture verdict before admission')
`;
const state = lauxlib.luaL_newstate();
lualib.luaL_openlibs(state);
try {
  assert.equal(lauxlib.luaL_loadstring(state, to_luastring(source)), lua.LUA_OK, to_jsstring(lua.lua_tostring(state, -1) ?? to_luastring("")));
  const status = lua.lua_pcall(state, 0, 0, 0);
  assert.equal(status, lua.LUA_OK, status === lua.LUA_OK ? "" : to_jsstring(lua.lua_tostring(state, -1)));
} finally { lua.lua_close(state); }
console.log("Detection settings: TS/JS/Lua validation, old-version policies and exact menu whitelist PASS");
