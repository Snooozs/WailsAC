#!/usr/bin/env node

// Block custom IPs (Configuration > Connection management). The Panel stores a list of IPv4 addresses per
// license; the resource refuses a join only when the connecting address is on it. Shipped pieces run here:
// the Panel's address check (type-stripped TypeScript), ingress.js's runtime-settings validator (Node vm),
// server.lua's validateRuntimeSettings and connectionIpBlocked (Lua VM), plus structural pins on the
// playerConnecting block. A static test, not a live FXServer run.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath, pathToFileURL } from "node:url";
import { lua, lauxlib, lualib, to_luastring, to_jsstring } from "fengari";
import { installDevShim } from "./lph-dev-shim.mjs";
installDevShim(lauxlib);

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (file) => fs.readFileSync(path.join(ROOT, file), "utf8").replace(/\r\n/g, "\n");
const serverLua = read("Wails/stuff/server/server.lua");
const ingressJs = read("Wails/stuff/server/ingress.js");
// The Panel's address check is plain type-stripped TypeScript; Node warns that its package has no "type".
process.removeAllListeners("warning");
const panelTypes = await import(pathToFileURL(path.join(ROOT, "Panel/packages/types/src/ip-block.ts")).href);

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

// Every address the Panel accepts must be one the resource accepts, and the other way round: an entry the
// resource rejects costs a server its whole policy snapshot, and one it never matches blocks nobody.
const CORPUS = [
  "0.0.0.0", "1.2.3.4", "10.0.0.1", "127.0.0.1", "203.0.113.9", "255.255.255.255", "249.250.251.252",
  "256.1.1.1", "1.256.1.1", "1.1.1.256", "300.1.1.1", "01.2.3.4", "1.02.3.4", "1.2.3.04", "00.0.0.0",
  "1.2.3", "1.2.3.4.5", "1.2.3.", ".1.2.3", "1..2.3", "1.2.3.4 ", " 1.2.3.4", "1.2.3.4\n", "\n1.2.3.4",
  "::1", "2001:db8::1", "::ffff:1.2.3.4", "a.b.c.d", "1.2.3.x", "1.2.3.4/24", "1.2.3.4:30120", "1,2,3,4",
  "", " ", "localhost", "example.com", "1.2.3.-4", "+1.2.3.4", "1.2.3.4a", "1111.1.1.1", "1.2.3.٤",
];
const PANEL = CORPUS.map((entry) => panelTypes.isIpv4Address(entry));

// The panel-visible contract is one number and one pattern in four places.
{
  assert.equal(panelTypes.BLOCKED_IPS_MAX, 256);
  assert.match(ingressJs, /value\.BlockedIPs\.length <= 256/);
  assert.match(serverLua, /key == 'BlockedIPs' then\n\s+if type\(value\) ~= 'table' or #value > 256 then return nil end/);
  assert.match(serverLua, /if seen < 16 or seen > 29 then return nil end/,
    "the widest snapshot is now 29 distinct keys, one more than before BlockedIPs");
  assert.ok(PANEL.includes(true) && PANEL.includes(false));
  assert.deepEqual(panelTypes.toBlockedIps(["203.0.113.9", " 10.0.0.2 ", "203.0.113.9", "256.1.1.1", "::1", 5, ""]),
    ["10.0.0.2", "203.0.113.9"], "trimmed, once each, numeric order, nothing else");
  assert.equal(panelTypes.toBlockedIps(Array.from({ length: 300 }, (_, index) => `10.0.${Math.floor(index / 250)}.${index % 250}`)).length, 256);
  assert.deepEqual(panelTypes.toBlockedIps("203.0.113.9"), []);
  console.log("blocked IPs contract (limit 256, plain IPv4, 29 runtime keys): PASS");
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
  assert.equal(ctx.allowedKeys.has("BlockedIPs"), true,
    "an unknown runtime key takes the whole auth response down: the key must be on the allowlist");
  assert.equal(valid({ ...base(), BlockedIPs: ["203.0.113.9", "10.0.0.1"] }), true);
  assert.equal(valid({ ...base(), BlockedIPs: [] }), true);
  for (const bad of [[1], [null], "203.0.113.9", { 0: "203.0.113.9" }, ["203.0.113.9", "::1"], Array.from({ length: 257 }, () => "10.0.0.1")]) {
    assert.equal(valid({ ...base(), BlockedIPs: bad }), false, `rejects ${JSON.stringify(bad).slice(0, 40)}`);
  }
  assert.equal(valid({ ...base(), BlockedIPs: Array.from({ length: 256 }, () => "10.0.0.1") }), true);
  const resource = CORPUS.map((entry) => valid({ ...base(), BlockedIPs: [entry] }));
  assert.deepEqual(resource, PANEL, "ingress.js accepts exactly the addresses the Panel accepts");
  console.log("ingress.js runtime-settings validator (BlockedIPs): PASS");
}

// ---- 2. server.lua validateRuntimeSettings ------------------------------------------------------
{
  const validator = between(serverLua, "function WailsSessionSecurityPrivate.validateRuntimeSettings(settings)",
    "function WailsSessionSecurityPrivate.validateLegacyDetectionPolicy(policy)");
  const luaString = (value) => `'${value.replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\n/g, "\\n")}'`;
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
check('no key leaves it absent', validate(base()).BlockedIPs == nil)

local withList = base()
withList.BlockedIPs = { '203.0.113.9', '10.0.0.1' }
local clean = validate(withList)
check('list accepted', clean ~= nil and #clean.BlockedIPs == 2)
check('list copied, not shared', clean ~= nil and clean.BlockedIPs ~= withList.BlockedIPs
    and clean.BlockedIPs[1] == '203.0.113.9' and clean.BlockedIPs[2] == '10.0.0.1')

local empty = base()
empty.BlockedIPs = {}
check('empty list accepted', validate(empty) ~= nil)

local function rejects(name, value)
    local settings = base()
    settings.BlockedIPs = value
    check('rejects ' .. name, validate(settings) == nil)
end
rejects('number entry', { 1 })
rejects('not a table', '203.0.113.9')
rejects('hole in the list', { [1] = '10.0.0.1', [3] = '10.0.0.2' })
rejects('mapping', { a = '10.0.0.1' })
local many = {}
for i = 1, 257 do many[i] = '10.0.0.1' end
rejects('257 entries', many)
local atLimit = {}
for i = 1, 256 do atLimit[i] = '10.0.0.1' end
local limit = base()
limit.BlockedIPs = atLimit
check('256 entries accepted', validate(limit) ~= nil)

-- Everything the Panel can send at once: 20 booleans, the 8 other runtime keys and the two lists.
local widest = base()
widest.TeleportDetectionThreshold = 2
widest.AntiSteamBan = true
widest.AntiNewDiscordAccount = true
widest.BanHologram = false
widest.AntiESP = true
widest.BypassGroups = { { name = 'Staff', enabled = true, allDetections = false,
    identifiers = { 'license:a' }, aceObjects = {}, detections = { 'NoClip' } } }
widest.AllowedCountries = { 'DE' }
widest.BlockedIPs = { '203.0.113.9' }
check('the widest snapshot the Panel can send is accepted', validate(widest) ~= nil)

-- The same corpus the Panel and ingress.js are held to: 1 = accepted.
local corpus = {
${CORPUS.map((entry) => `    ${luaString(entry)},`).join("\n")}
}
local verdict = {}
for index, entry in ipairs(corpus) do
    local settings = base()
    settings.BlockedIPs = { entry }
    verdict[#verdict + 1] = validate(settings) ~= nil and '1' or '0'
end

return #failures == 0 and table.concat(verdict) or table.concat(failures, '; ')
`;
  assert.equal(runLua(program), PANEL.map((accepted) => (accepted ? "1" : "0")).join(""),
    "server.lua accepts exactly the addresses the Panel accepts");
  console.log("server.lua validateRuntimeSettings (BlockedIPs): PASS");
}

// ---- 3. server.lua connectionIpBlocked ----------------------------------------------------------
const gateBlock = between(serverLua, "WailsSessionSecurityPrivate.blockedIpSets = setmetatable({}, { __mode = 'k' })",
  "function WailsSessionSecurityPrivate.hasActiveSteamBan(src)");

function gateProgram(block) {
  return `
local WailsSessionSecurityPrivate = {}
local endpoints = {}
function GetPlayerEndpoint(src) return endpoints[src] end

${block}

local blocked = function(src, list) return WailsSessionSecurityPrivate.connectionIpBlocked(src, list) end
local failures = {}
local function check(name, condition) if not condition then failures[#failures + 1] = name end end
local function connect(src, endpoint) endpoints[src] = endpoint end

local list = { '203.0.113.9', '198.51.100.1' }
connect(1, '203.0.113.9')
connect(2, '198.51.100.1')
connect(3, '192.0.2.5')
check('a listed address is blocked', blocked(1, list) == true)
check('every listed address is blocked', blocked(2, list) == true)
check('an unlisted address joins', blocked(3, list) == false)

-- Exact match only.
connect(4, '203.0.113.99') connect(5, '3.0.113.9') connect(6, '203.0.113.90')
check('a longer last octet joins', blocked(4, list) == false)
check('a shorter first octet joins', blocked(5, list) == false)
check('a different last octet joins', blocked(6, list) == false)

-- Forms of the same address the engine could report.
connect(7, '203.0.113.9:30120')
check('an address with a port is blocked', blocked(7, list) == true)
connect(8, '::ffff:203.0.113.9')
check('an IPv4-mapped address is blocked', blocked(8, list) == true)
connect(9, '::FFFF:203.0.113.9')
check('the mapped prefix is case insensitive', blocked(9, list) == true)

-- Every doubt lets the player in.
check('no endpoint joins', blocked(10, list) == false)
connect(11, '')
check('empty endpoint joins', blocked(11, list) == false)
connect(12, '2001:db8::1')
check('an IPv6 address joins', blocked(12, list) == false)
connect(13, 'not an address')
check('garbage joins', blocked(13, list) == false)
connect(14, '203.0.113.9.5')
check('five groups join', blocked(14, list) == false)
connect(15, 123)
check('a non-string endpoint joins', blocked(15, list) == false)
connect(16, '203.0.113.9 ')
check('trailing space joins', blocked(16, list) == false)
check('an empty list blocks nobody', blocked(1, {}) == false)

-- A new list (every policy snapshot brings a new table) replaces the old answer.
local swapped = { '192.0.2.5' }
check('the old list no longer applies', blocked(1, swapped) == false)
check('the new list applies', blocked(3, swapped) == true)
check('the first list is unchanged', blocked(1, list) == true)

return #failures == 0 and 'ok' or table.concat(failures, '; ')
`;
}

{
  assert.equal(runLua(gateProgram(gateBlock)), "ok");
  console.log("server.lua connectionIpBlocked: PASS");

  const mutations = [
    ["an unlisted address is blocked", (block) => block.replace("return set[address] == true", () => "return true")],
    ["a listed address joins", (block) => block.replace("return set[address] == true", () => "return false")],
    ["no endpoint blocks the player", (block) => block.replace("if type(endpoint) ~= 'string' or endpoint == '' then return false end", () => "if type(endpoint) ~= 'string' or endpoint == '' then return true end")],
    ["an unreadable endpoint blocks the player", (block) => block.replace("if not address then return false end", () => "if not address then return true end")],
    ["a port suffix is not understood", (block) => block.replace("\n        or endpoint:match('^(%d+%.%d+%.%d+%.%d+):%d+$')", () => "")],
    ["a mapped address is not understood", (block) => block.replace("endpoint:match('^::[Ff][Ff][Ff][Ff]:(%d+%.%d+%.%d+%.%d+)$')\n        or ", () => "")],
    ["the first listed address only", (block) => block.replace("for index = 1, #blocked do set[blocked[index]] = true end", () => "set[blocked[1]] = true")],
    ["the first list is kept forever", (block) => block.replace("local set = sets[blocked]", () => "local set = sets[1]").replace("sets[blocked] = set", () => "sets[1] = set")],
    ["a prefix of an address is enough", (block) => block.replace("return set[address] == true", () => "for entry in pairs(set) do if address:sub(1, #entry) == entry then return true end end return false")],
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
  console.log(`connectionIpBlocked mutations rejected: ${mutations.length}`);
}

// ---- 4. the playerConnecting block --------------------------------------------------------------
{
  const handler = between(serverLua, "AddEventHandler('playerConnecting', function(name, setKickReason, deferrals)", "AddEventHandler('playerJoining', function()");
  const bypassAt = handler.indexOf("if not WailsSessionSecurityPrivate.hasGameplayBypass(src) then");
  const dupeAt = handler.indexOf("Wails.RuntimeSettings.AntiConnectionDupe == true");
  const gateAt = handler.indexOf("local blockedIps = Wails.RuntimeSettings.BlockedIPs");
  const vpnAt = handler.indexOf("Wails.RuntimeSettings.AntiVPN == true");
  const banLoopAt = handler.indexOf("for _, identifier in ipairs(securityIdentifiers) do");
  assert.ok(bypassAt > 0 && dupeAt > bypassAt && gateAt > dupeAt && vpnAt > gateAt && banLoopAt > vpnAt,
    "the address check sits inside the bypass-exempt connection policy, before the VPN lookup and the ban loop");
  const check = handler.slice(gateAt, handler.indexOf("end\n", handler.indexOf("connectionPolicyReject", gateAt)) + 4);
  assert.match(check, /type\(blockedIps\) == 'table' and #blockedIps > 0\n\s+and WailsSessionSecurityPrivate\.connectionIpBlocked\(src, blockedIps\)/,
    "an absent or empty list never reaches the address check");
  assert.match(check, /connectionPolicyReject\(deferrals, src, name, 'Your IP address is blocked on this server\.'\)\n\s+return/);
  assert.ok(handler.indexOf("validateAdmissionIdentifiers") < bypassAt);
  // No lookup, no network call and no player data in the refusal.
  assert.doesNotMatch(gateBlock, /callIngress|PerformHttpRequest|logDev|log\(/);
  console.log("playerConnecting placement: PASS");
}

console.log("Blocked IPs: PASS");
