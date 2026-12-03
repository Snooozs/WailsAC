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
// On foot: the teleport candidate either consumes a client movement witness or bans (Owner 2026-12-03,
// rule 2: the first unexplained jump bans on the whole fleet, TeleportDetectionThreshold no longer applies).
const enforcement = extract("                                    elseif teleportCandidate then\n", "\n                                    if not granted and speedCandidate then");
assert.doesNotMatch(enforcement, /strikeState|TeleportDetectionThreshold/);
// The vehicle-transition lane needs a whole lane and is pinned structurally: one ban, no series.
assert.match(server, /logPlayerDev\(src, \('%s -> %s unexplained jump of %\.0fm at %\.0fm\/s'\)[\s\S]{0,160}?\n\s*ban\(src, 'Teleport', 'Player tried to teleport \(V196\)'\)/);
assert.doesNotMatch(server, /'teleport-long'|TeleportDetectionThreshold or 2|\(V197\)|\(V199\)/);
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
LPH_ATTRIBUTES, VM, PRESET, ERROR_HANDLING = function() end, function() end, function() end, function() end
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
local bans, witness = 0, false
local current = { position = { x = 1, y = 2, z = 3 } }
WailsSessionSecurityPrivate.consumeClientMovementWitness = function(target, position)
  assert(target == 1 and position == current.position)
  return witness
end
local src, teleportCandidate = 1, true
function ban(player, detection, reason)
  assert(player == src and detection == 'Teleport' and reason == 'Player tried to teleport (V198)')
  bans = bans + 1
end
Wails = { RuntimeSettings = {} }
local function sample()
    if false then
${enforcement}
end
for _, threshold in ipairs({ 1, 2, 5 }) do
  Wails.RuntimeSettings.TeleportDetectionThreshold = threshold
  bans = 0
  sample()
  assert(bans == 1, 'the first unexplained jump bans whatever the panel threshold says')
end
Wails.RuntimeSettings.TeleportDetectionThreshold = nil
bans = 0
sample()
assert(bans == 1, 'the default also bans on the first jump')
sample()
assert(bans == 2, 'every further unexplained jump bans too')
witness, bans = true, 0
sample()
assert(bans == 0, 'a jump the client movement witness explains is never banned')
teleportCandidate, witness = false, false
sample()
assert(bans == 0, 'no candidate, no ban')
`;
const state = lauxlib.luaL_newstate();
lualib.luaL_openlibs(state);
try {
  const compiled = lauxlib.luaL_loadstring(state, to_luastring(source));
  if (compiled !== lua.LUA_OK) throw new Error(to_jsstring(lua.lua_tostring(state, -1)));
  const result = lua.lua_pcall(state, 0, 0, 0);
  if (result !== lua.LUA_OK) throw new Error(to_jsstring(lua.lua_tostring(state, -1)));
} finally { lua.lua_close(state); }
console.log("Teleport setting: policy compatibility, validation, first unexplained jump bans, witness still excuses PASS");
