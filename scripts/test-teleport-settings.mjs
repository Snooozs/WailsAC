import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { lua, lauxlib, lualib, to_luastring, to_jsstring } from "fengari";
import { toLicensePolicySnapshot, toRuntimeLicenseSettings } from "../Panel/packages/types/src/index.ts";

const server = readFileSync(new URL("../Wails/stuff/server/server.lua", import.meta.url), "utf8").replaceAll("\r\n", "\n");
function extract(start, end) {
  const first = server.indexOf(start);
  const last = server.indexOf(end, first + start.length);
  assert.ok(first >= 0 && last > first, `missing production ${start}`);
  return server.slice(first, last);
}
const validator = extract("function WailsSessionSecurityPrivate.validateRuntimeSettings(settings)", "function WailsSessionSecurityPrivate.validateLegacyDetectionPolicy(policy)");
const strikes = extract("    local function strikeState(", "    local function captureDropSnapshot(");
const enforcement = extract("                                        local threshold = Wails.RuntimeSettings.TeleportDetectionThreshold", "\n                                    end\n                                end");
const settings = toRuntimeLicenseSettings({ TeleportDetectionThreshold: 5, BypassGroups: [{
  name: "Other detection", enabled: true, identifiers: ["license:test"], aceObjects: [],
  detections: ["NoClip"], allDetections: false,
}] });
function luaValue(value) {
  if (Array.isArray(value)) return `{${value.map(luaValue).join(",")}}`;
  if (value && typeof value === "object") return `{${Object.entries(value).map(([k, v]) => `[${JSON.stringify(k)}]=${luaValue(v)}`).join(",")}}`;
  return JSON.stringify(value);
}
const fixture = { policyRevision: 1, configuration: { Teleport: true }, settings, gameplayProofEnabled: false };
for (const version of [undefined, "0.2.45", "0.2.46", "0.2.47-beta.1"]) {
  assert.equal(toLicensePolicySnapshot(fixture, version).runtimeSettings.TeleportDetectionThreshold, undefined);
}
for (const version of ["0.2.47", "0.2.48"]) {
  assert.equal(toLicensePolicySnapshot(fixture, version).runtimeSettings.TeleportDetectionThreshold, 5);
}
const source = `
WailsSessionSecurityPrivate = {}
${validator}
local input = ${luaValue(settings)}
local clean = WailsSessionSecurityPrivate.validateRuntimeSettings(input)
assert(clean and clean.TeleportDetectionThreshold == 5, 'full policy including bypass groups must be accepted')
for _, bad in ipairs({0, -1, 6, 1.5, '3', false, 0/0, math.huge}) do
  input.TeleportDetectionThreshold = bad
  assert(WailsSessionSecurityPrivate.validateRuntimeSettings(input) == nil, 'invalid threshold accepted')
end
input.TeleportDetectionThreshold = nil
assert(WailsSessionSecurityPrivate.validateRuntimeSettings(input), 'old policy must remain valid')
local now, bans = 0, 0
function GetGameTimer() return now end
local serverMovementStrikes, src, distance = {}, 1, 100
function ban(player, detection)
  assert(player == src and detection == 'Teleport')
  bans = bans + 1
end
Wails = { RuntimeSettings = {} }
${strikes}
local function sample()
${enforcement}
end
for threshold = 1, 5 do
  Wails.RuntimeSettings.TeleportDetectionThreshold = threshold
  serverMovementStrikes, bans, now = {}, 0, 0
  for hit = 1, threshold do
    now = now + 1000
    sample()
    assert(bans == (hit == threshold and 1 or 0), 'ban must occur on the selected detection')
  end
end
Wails.RuntimeSettings.TeleportDetectionThreshold = nil
serverMovementStrikes, bans, now = {}, 0, 0
sample()
assert(bans == 0, 'default still needs two detections')
now = 8001
sample()
assert(bans == 0, 'expired warning must not count')
now = 9001
sample()
assert(bans == 1, 'second detection in the new window must ban')
`;
const state = lauxlib.luaL_newstate();
lualib.luaL_openlibs(state);
try {
  const compiled = lauxlib.luaL_loadstring(state, to_luastring(source));
  if (compiled !== lua.LUA_OK) throw new Error(to_jsstring(lua.lua_tostring(state, -1)));
  const result = lua.lua_pcall(state, 0, 0, 0);
  if (result !== lua.LUA_OK) throw new Error(to_jsstring(lua.lua_tostring(state, -1)));
} finally { lua.lua_close(state); }
console.log("Teleport setting: policy compatibility, validation, selected ban threshold and expiry PASS");
