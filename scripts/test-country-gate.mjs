#!/usr/bin/env node

// Allowed countries (Globe page). The Panel stores an ISO country list per license; the resource
// refuses a join only when the connecting address is positively known to be outside it. Three
// shipped pieces run here: ingress.js's runtime-settings validator and lookup export (Node vm),
// server.lua's validateRuntimeSettings and connectionCountryAllowed (Lua VM), plus structural pins on
// the playerConnecting block. A static test, not a live FXServer run.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { lua, lauxlib, lualib, to_luastring, to_jsstring } from "fengari";
import { installDevShim } from "./lph-dev-shim.mjs";
installDevShim(lauxlib);

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (file) => fs.readFileSync(path.join(ROOT, file), "utf8").replace(/\r\n/g, "\n");
const serverLua = read("Wails/stuff/server/server.lua");
const ingressJs = read("Wails/stuff/server/ingress.js");
const globeTypes = read("Panel/packages/types/src/globe.ts");

const between = (source, start, end) => {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, `markers not found: ${start} .. ${end}`);
  return source.slice(from, to);
};

function runLua(program) {
  const L = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(L);
  const loaded = lauxlib.luaL_loadstring(L, to_luastring(program));
  if (loaded !== lua.LUA_OK) {
    const message = to_jsstring(lua.lua_tostring(L, -1));
    lua.lua_close(L);
    throw Object.assign(new Error(message), { phase: "load" });
  }
  const ran = lua.lua_pcall(L, 0, 1, 0);
  const text = lua.lua_isstring(L, -1) ? to_jsstring(lua.lua_tostring(L, -1)) : "";
  lua.lua_close(L);
  if (ran !== lua.LUA_OK) throw new Error(text);
  return text;
}

// The panel-visible contract is one number and one pattern in four places.
{
  const max = Number(globeTypes.match(/export const ALLOWED_COUNTRIES_MAX = (\d+);/)[1]);
  assert.equal(max, 256);
  assert.match(globeTypes, /const COUNTRY_CODE_PATTERN = \/\^\[A-Z\]\{2\}\$\/;/);
  assert.match(ingressJs, /value\.AllowedCountries\.length <= 256/);
  assert.match(ingressJs, /\/\^\[A-Z\]\{2\}\$\/\.test\(entry\)/);
  assert.match(serverLua, /key == 'AllowedCountries' then\n\s+if type\(value\) ~= 'table' or #value > 256 then return nil end/);
  assert.match(serverLua, /not entry:match\('\^\[A-Z\]\[A-Z\]\$'\)/);
  console.log("allowed countries contract (limit 256, two upper-case letters): PASS");
}

// ---- 1. ingress.js ------------------------------------------------------------------------------
{
  const helpers = between(ingressJs, "function isPlainObject(value)", "function validRequestId(value)");
  const validator = between(ingressJs, "const RUNTIME_BOOLEAN_SETTING_KEYS", "// Rollout compatibility: a resource may be updated before ingress-api.");
  const ctx = {};
  vm.createContext(ctx);
  vm.runInContext(`${helpers}\n${validator}\nthis.validRuntimeSettings = validRuntimeSettings;\nthis.allowedKeys = ROLLING_RUNTIME_SETTING_KEYS;`, ctx);

  const base = () => ({
    EnableBans: true, WailsConnectionLogs: true, BanDuration: 0, BanIpAddress: false,
    BanMessage: "You have been banned from this server.", LogConnectionsToConsole: true, LogOnConnect: true,
    LogOnDisconnect: true, AntiVPN: true, AntiXSSInjections: true, AntiConnectionDupe: true,
    RequireDiscord: false, RequireAlphanumericName: false, EnableAntiBackdoors: true,
    StopServerWhenDetected: false, AutoClientLoader: false, DevMode: false, AutoUpdate: true,
    CommandPrefix: "!", IgnoredScripts: [], ClientLoaderBlacklist: [],
  });
  // The validator checks the prototype, and the vm realm has its own Object.prototype: build the value there.
  const valid = (settings) => ctx.validRuntimeSettings(vm.runInContext(`(${JSON.stringify(settings)})`, ctx));

  assert.equal(valid(base()), true, "a snapshot without the key is the normal case");
  assert.equal(ctx.allowedKeys.has("AllowedCountries"), true,
    "an unknown runtime key takes the whole auth response down: the key must be on the allowlist");
  assert.equal(valid({ ...base(), AllowedCountries: ["DE", "US"] }), true);
  assert.equal(valid({ ...base(), AllowedCountries: [] }), true);
  for (const bad of [["de"], ["DEU"], ["D"], [1], [null], "DE", { 0: "DE" }, ["DE", "d1"], Array.from({ length: 257 }, () => "DE")]) {
    assert.equal(valid({ ...base(), AllowedCountries: bad }), false, `rejects ${JSON.stringify(bad).slice(0, 40)}`);
  }
  assert.equal(valid({ ...base(), AllowedCountries: Array.from({ length: 256 }, () => "DE") }), true);

  // The lookup export asks the Panel for exactly the address and gives up on its own after 3 s.
  const exportBlock = between(ingressJs, "registerPrivateExport('wailsLookupCountry'", "// Ban-screen evidence screenshot");
  assert.match(exportBlock, /registerPrivateExport\('wailsLookupCountry', \(ip, requestId\) =>/);
  assert.match(exportBlock, /send\('lookupCountry', \{ ip \}\), 3000, 'lookupCountry'/);
  assert.match(serverLua, /ingress\(\):wailsLookupCountry\(endpoint, requestId\)/);
  console.log("ingress.js runtime-settings validator and lookup export: PASS");
}

// ---- 2. server.lua validateRuntimeSettings ------------------------------------------------------
{
  const validator = between(serverLua, "function WailsSessionSecurityPrivate.validateRuntimeSettings(settings)",
    "function WailsSessionSecurityPrivate.validateLegacyDetectionPolicy(policy)");
  const program = `
local WailsSessionSecurityPrivate = {}
${validator}
local function base()
    return {
        EnableBans = true, WailsConnectionLogs = true, BanDuration = 0, BanIpAddress = false,
        BanMessage = 'You have been banned from this server.', LogConnectionsToConsole = true,
        LogOnConnect = true, LogOnDisconnect = true, AntiVPN = true, AntiXSSInjections = true,
        AntiConnectionDupe = true, RequireDiscord = false, RequireAlphanumericName = false,
        EnableAntiBackdoors = true, StopServerWhenDetected = false, AutoClientLoader = false,
        DevMode = false, AutoUpdate = true, CommandPrefix = '!', IgnoredScripts = {},
        ClientLoaderBlacklist = {},
    }
end
local validate = WailsSessionSecurityPrivate.validateRuntimeSettings
local failures = {}
local function check(name, condition) if not condition then failures[#failures + 1] = name end end

check('no key is the normal case', validate(base()) ~= nil)
check('no key leaves it absent', validate(base()).AllowedCountries == nil)

local withList = base()
withList.AllowedCountries = { 'DE', 'US' }
local clean = validate(withList)
check('list accepted', clean ~= nil and #clean.AllowedCountries == 2)
check('list copied, not shared', clean ~= nil and clean.AllowedCountries ~= withList.AllowedCountries
    and clean.AllowedCountries[1] == 'DE' and clean.AllowedCountries[2] == 'US')

local empty = base()
empty.AllowedCountries = {}
check('empty list accepted', validate(empty) ~= nil)

local function rejects(name, value)
    local settings = base()
    settings.AllowedCountries = value
    check('rejects ' .. name, validate(settings) == nil)
end
rejects('lower case', { 'de' })
rejects('three letters', { 'DEU' })
rejects('one letter', { 'D' })
rejects('number entry', { 1 })
rejects('not a table', 'DE')
rejects('hole in the list', { [1] = 'DE', [3] = 'US' })
rejects('mapping', { a = 'DE' })
local many = {}
for i = 1, 257 do many[i] = 'DE' end
rejects('257 entries', many)
local atLimit = {}
for i = 1, 256 do atLimit[i] = 'DE' end
local limit = base()
limit.AllowedCountries = atLimit
check('256 entries accepted', validate(limit) ~= nil)

-- Everything the Panel can send at once: 20 booleans, the 7 other runtime keys and the new list.
local widest = base()
widest.TeleportDetectionThreshold = 2
widest.AntiSteamBan = true
widest.AntiNewDiscordAccount = true
widest.BanHologram = false
widest.AntiESP = true
widest.BypassGroups = { { name = 'Staff', enabled = true, allDetections = false,
    identifiers = { 'license:a' }, aceObjects = {}, detections = { 'NoClip' } } }
widest.AllowedCountries = { 'DE' }
check('the widest snapshot the Panel can send is accepted', validate(widest) ~= nil)

return #failures == 0 and 'ok' or table.concat(failures, '; ')
`;
  assert.equal(runLua(program), "ok");
  console.log("server.lua validateRuntimeSettings (AllowedCountries): PASS");
}

// ---- 3. server.lua connectionCountryAllowed -----------------------------------------------------
const gateBlock = between(serverLua, "WailsSessionSecurityPrivate.countryLookup = {", "function WailsSessionSecurityPrivate.discordAccountTooNew(src, thresholdMs)");

function gateProgram(block) {
  return `
local WailsSessionSecurityPrivate = {
    timerElapsed = function(now, earlier) return now - earlier end,
}
local clock = 1000
local function GetGameTimer() return clock end
local function logDev() end
local endpoints = {}
function GetPlayerEndpoint(src) return endpoints[src] end

-- What the Panel answers per address; a function entry throws, nil entries answer "unknown".
local answers = {}
local asked = {}
local fakeIngress = {}
function fakeIngress:wailsLookupCountry(ip, requestId)
    asked[#asked + 1] = ip
    local answer = answers[ip]
    if type(answer) == 'function' then answer() end
    self.pending = answer
end
local function ingress() return fakeIngress end
local function callIngress(fn)
    fakeIngress.pending = nil
    fn('request')
    return fakeIngress.pending
end

${block}

local allowed = function(src, list) return WailsSessionSecurityPrivate.connectionCountryAllowed(src, list) end
local failures = {}
local function check(name, condition) if not condition then failures[#failures + 1] = name end end
local function answer(ip, country) answers[ip] = { ok = true, data = { country = country } } end
local function connect(src, ip) endpoints[src] = ip end

connect(1, '1.1.1.1') answer('1.1.1.1', 'DE')
connect(2, '2.2.2.2') answer('2.2.2.2', 'US')
check('listed country joins', allowed(1, { 'DE', 'AT' }) == true)
check('unlisted country is refused', allowed(2, { 'DE', 'AT' }) == false)
check('every listed country joins', allowed(2, { 'US' }) == true)

-- Every doubt lets the player in.
connect(3, '3.3.3.3') answer('3.3.3.3', nil)
check('country unknown joins', allowed(3, { 'DE' }) == true)
connect(4, '4.4.4.4') answers['4.4.4.4'] = { ok = false, error = 'timeout' }
check('lookup error joins', allowed(4, { 'DE' }) == true)
connect(5, '5.5.5.5') answers['5.5.5.5'] = nil
check('no answer at all joins', allowed(5, { 'DE' }) == true)
connect(6, '6.6.6.6') answer('6.6.6.6', 'de')
check('malformed country joins', allowed(6, { 'DE' }) == true)
connect(7, '7.7.7.7') answer('7.7.7.7', 'DEU')
check('three-letter country joins', allowed(7, { 'DE' }) == true)
connect(8, '8.8.8.8') answers['8.8.8.8'] = { ok = true, data = 'DE' }
check('malformed data joins', allowed(8, { 'DE' }) == true)
connect(9, '9.9.9.9') answers['9.9.9.9'] = function() error('bridge failure') end
check('a throwing lookup joins', allowed(9, { 'DE' }) == true)
check('no endpoint joins', allowed(10, { 'DE' }) == true)
endpoints[11] = ''
check('empty endpoint joins', allowed(11, { 'DE' }) == true)

-- The same address is asked once per cache window, then again.
asked = {}
connect(20, '20.0.0.1') answer('20.0.0.1', 'US')
check('first ask', allowed(20, { 'DE' }) == false and #asked == 1)
clock = clock + 1000
check('second ask comes from the cache', allowed(20, { 'DE' }) == false and #asked == 1)
answer('20.0.0.1', 'DE')
clock = clock + WailsSessionSecurityPrivate.countryLookup.cacheMs - 1500
check('still cached just inside the window', allowed(20, { 'DE' }) == false and #asked == 1)
clock = clock + 1000
check('asked again after the window', allowed(20, { 'DE' }) == true and #asked == 2)

-- A failed lookup is not cached as an answer.
asked = {}
connect(21, '21.0.0.1') answers['21.0.0.1'] = { ok = false }
allowed(21, { 'DE' })
answer('21.0.0.1', 'US')
check('a failure is retried, not cached', allowed(21, { 'DE' }) == false and #asked == 2)

-- Past the local budget the connection is let in without asking, until the window rolls over.
local state = WailsSessionSecurityPrivate.countryLookup
clock = clock + state.budgetWindowMs
asked = {}
for i = 1, state.budget do
    local ip = ('30.0.%d.%d'):format(i // 250, i % 250)
    connect(100 + i, ip) answer(ip, 'US')
    check('inside the budget a stranger is refused (' .. i .. ')', allowed(100 + i, { 'DE' }) == false)
end
check('exactly the budget was asked', #asked == state.budget)
connect(999, '31.0.0.1') answer('31.0.0.1', 'US')
check('past the budget the player joins unasked', allowed(999, { 'DE' }) == true and #asked == state.budget)
clock = clock + state.budgetWindowMs
check('a new window asks again', allowed(999, { 'DE' }) == false and #asked == state.budget + 1)

-- The cache never grows without bound.
for i = 1, state.cacheMax + 5 do
    clock = clock + 1
    state.windowStartedAt = nil
    local ip = ('40.%d.%d.%d'):format(i // 65000, (i // 250) % 250, i % 250)
    connect(5000, ip) answer(ip, 'US')
    allowed(5000, { 'DE' })
end
check('cache stays bounded', state.cacheSize <= state.cacheMax)

return #failures == 0 and 'ok' or table.concat(failures, '; ')
`;
}

{
  assert.equal(runLua(gateProgram(gateBlock)), "ok");
  console.log("server.lua connectionCountryAllowed: PASS");

  const mutations = [
    ["a failed lookup refuses the player", (block) => block.replace("if not ok or type(result) ~= 'table' or result.ok ~= true or type(result.data) ~= 'table' then\n            return true", () => "if not ok or type(result) ~= 'table' or result.ok ~= true or type(result.data) ~= 'table' then\n            return false")],
    ["an unknown country refuses the player", (block) => block.replace("if type(country) ~= 'string' or not country:match('^[A-Z][A-Z]$') then\n            return true", () => "if type(country) ~= 'string' or not country:match('^[A-Z][A-Z]$') then\n            return false")],
    ["no endpoint refuses the player", (block) => block.replace("if type(endpoint) ~= 'string' or endpoint == '' then return true end", () => "if type(endpoint) ~= 'string' or endpoint == '' then return false end")],
    ["a throwing lookup is not contained", (block) => block.replace("pcall(callIngress, function(requestId)", () => "true, (function(fn, timeout) return callIngress(fn, timeout) end)(function(requestId)")],
    ["the cache is ignored", (block) => block.replace("if cached and WailsSessionSecurityPrivate.timerElapsed(now, cached.at) < state.cacheMs then", () => "if false then")],
    ["the cache never expires", (block) => block.replace("< state.cacheMs then", () => "< math.huge then")],
    ["the budget is ignored", (block) => block.replace("if state.used >= state.budget then", () => "if false then")],
    ["the budget never resets", (block) => block.replace(">= state.budgetWindowMs\n        then", () => ">= math.huge\n        then")],
    ["the cache is unbounded", (block) => block.replace("if state.cacheSize >= state.cacheMax then", () => "if false then")],
    ["a listed country is refused", (block) => block.replace("if allowed[index] == country then return true end", () => "if allowed[index] == country then return false end")],
    ["an unlisted country joins", (block) => block.replace("    return false\nend\n", () => "    return true\nend\n")],
  ];
  for (const [name, mutate] of mutations) {
    const mutated = mutate(gateBlock);
    assert.notEqual(mutated, gateBlock, `mutation "${name}" must change the block`);
    let outcome;
    try {
      outcome = runLua(gateProgram(mutated));
    } catch (error) {
      // A mutation that no longer compiles proves nothing about the test.
      assert.notEqual(error.phase, "load", `mutation "${name}" must still compile: ${error.message}`);
      outcome = `error: ${error.message}`;
    }
    assert.notEqual(outcome, "ok", `mutation "${name}" must make the gate test fail`);
  }
  console.log(`connectionCountryAllowed mutations rejected: ${mutations.length}`);
}

// ---- 4. the playerConnecting block --------------------------------------------------------------
{
  const handler = between(serverLua, "AddEventHandler('playerConnecting', function(name, setKickReason, deferrals)", "AddEventHandler('playerJoining', function()");
  const bypassAt = handler.indexOf("if not WailsSessionSecurityPrivate.hasGameplayBypass(src) then");
  const steamAt = handler.indexOf("Wails.RuntimeSettings.AntiSteamBan == true");
  const gateAt = handler.indexOf("local allowedCountries = Wails.RuntimeSettings.AllowedCountries");
  const banLoopAt = handler.indexOf("for _, identifier in ipairs(securityIdentifiers) do");
  assert.ok(bypassAt > 0 && steamAt > bypassAt && gateAt > steamAt && banLoopAt > gateAt,
    "the country check sits inside the bypass-exempt connection policy, before the ban loop");
  const check = handler.slice(gateAt, handler.indexOf("end\n", handler.indexOf("connectionPolicyReject", gateAt)) + 4);
  assert.match(check, /type\(allowedCountries\) == 'table' and #allowedCountries > 0\n\s+and not WailsSessionSecurityPrivate\.connectionCountryAllowed\(src, allowedCountries\)/,
    "an absent or empty list never reaches the lookup");
  assert.match(check, /connectionPolicyReject\(deferrals, src, name, 'Players from your country are not allowed to join this server\.'\)\n\s+return/);
  // The ordinary admission checks came first, so a refusal here is never the reason the heavier
  // checks (ban list, identifiers) were skipped.
  assert.ok(handler.indexOf("validateAdmissionIdentifiers") < bypassAt);
  console.log("playerConnecting placement: PASS");
}

console.log("Country gate: PASS");
