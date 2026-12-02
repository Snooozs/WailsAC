#!/usr/bin/env node
// AntiLoadInjection (beta, 2026-12-02): shared.lua sends the call sites its provenance walk accepted on the
// client (file, line, function start, native) and server.lua checks them against the server's own copy of the
// file. A loader hook that changes a file while it loads on the client moves lines or puts code where the
// server copy has none; the client's own check cannot see that when its file reads are hooked as well.
//
// 1. Same bytes, same answer: the server rules (attestVerdict) are run against the client rules
//    (shared.lua's provenance.frameVerdict + provenance.callsite) over random files and random call sites.
//    An honest client, which runs exactly the bytes the server ships, can therefore never mismatch.
// 2. The verdict path in a real Lua VM: strikes, the delayed judgement, a file edited after its resource
//    started, two players disagreeing with the same file, a file changing before the judgement, the switch.
// 3. Every rule mutated once must fail one of the above.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { lua, lauxlib, lualib, to_luastring, to_jsstring } from "fengari";

const normalize = (text) => text.replace(/\r\n?/g, "\n");
const server = normalize(readFileSync(new URL("../Wails/stuff/server/server.lua", import.meta.url), "utf8"));
const sharedLua = normalize(readFileSync(new URL("../Wails/stuff/shared/shared.lua", import.meta.url), "utf8"));
const clientLua = normalize(readFileSync(new URL("../Wails/stuff/client/client.lua", import.meta.url), "utf8"));
const ingressJs = normalize(readFileSync(new URL("../Wails/stuff/server/ingress.js", import.meta.url), "utf8"));

function between(text, start, end, label) {
  const first = text.indexOf(start);
  assert.ok(first >= 0, `missing start marker (${label}): ${start}`);
  const last = text.indexOf(end, first + start.length);
  assert.ok(last > first, `missing end marker (${label}): ${end}`);
  return text.slice(first, last);
}
const serverBlock = between(server, "-- BEGIN callsite attestation", "-- END callsite attestation", "server block");
const handlerBlock = between(server, "secureMessageHandlers.callsite_attest = function(src, body)", "secureMessageHandlers.installed_holder", "handler");
const clientRules = between(sharedLua, "    function provenance.file(resourceName, path)", "    externalCallsiteVerified = function", "client rules");

function luaLong(text) {
  let level = 1;
  while (text.includes(`]${"=".repeat(level)}]`)) level++;
  return `[${"=".repeat(level)}[\n${text}]${"=".repeat(level)}]`;
}
function run(label, source) {
  const L = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(L);
  try {
    const loaded = lauxlib.luaL_loadstring(L, to_luastring(source));
    assert.equal(loaded, lua.LUA_OK, loaded === lua.LUA_OK ? "" : `${label} must compile: ${to_jsstring(lua.lua_tostring(L, -1))}`);
    const ran = lua.lua_pcall(L, 0, 1, 0);
    assert.equal(ran, lua.LUA_OK, ran === lua.LUA_OK ? "" : `${label}: ${to_jsstring(lua.lua_tostring(L, -1))}`);
    return to_jsstring(lua.lua_tostring(L, -1));
  } finally {
    lua.lua_close(L);
  }
}

const program = (serverSource, clientSource, handlerSource) => String.raw`
local rngState = 777
local function rand(n)
    rngState = (rngState * 16807.0) % 2147483647.0
    return math.floor(rngState / 2147483647.0 * n) + 1
end
local function pick(list) return list[rand(#list)] end

-- the server world
local files, mtimes = {}, {}
local clock, epochs = 100000, { [1] = 11, [2] = 22, [3] = 33 }
local timers, devlog, bans = {}, {}, {}
local detectionConfig = { AntiLoadInjection = true }
local P = {
    authConfigurationReady = true, connectionEpochs = epochs, startedResourceGeneration = 1,
    timerElapsed = function(later, earlier) local d = later - earlier if d < 0 then d = 0 end return d end,
    laneBan = function(src, detection, reason) bans[#bans + 1] = src .. '|' .. detection .. '|' .. reason return true end,
}
local env = setmetatable({
    WailsSessionSecurityPrivate = P,
    detectionConfig = detectionConfig,
    trustedLoadResourceFile = function(resource, path) return files[resource .. '/' .. path] end,
    ingress = function() return { wailsFileModifiedAt = function(_, resource, path) return mtimes[resource .. '/' .. path] or 1000 end } end,
    GetGameTimer = function() return clock end,
    GetResourceState = function(name) return name == 'gone' and 'stopped' or 'started' end,
    AddEventHandler = function() end,
    logPlayerDev = function(src, line) devlog[#devlog + 1] = src .. ':' .. line end,
    allowRequest = function() return true end,
    secureMessageHandlers = {},
    os = { time = function() return 5000 end },
    Citizen = { SetTimeout = function(ms, fn) timers[#timers + 1] = fn end },
}, { __index = _G })
assert(load(${luaLong(serverSource)}, '=server', 't', env))()
assert(load(${luaLong(handlerSource)}, '=handler', 't', env))()
local handler = env.secureMessageHandlers.callsite_attest
local function runTimers() local list = timers timers = {} for _, fn in ipairs(list) do fn() end end

-- the client rules, as shipped in shared.lua, on the same bytes
local originalPcall, originalType, originalStringSub, originalStringFind = pcall, type, string.sub, string.find
local provenance = {
    files = {}, frames = {}, frameCount = 0,
    loadResourceFile = function(resource, path) return files[resource .. '/' .. path] end,
    match = string.match, gmatch = string.gmatch, toNumber = tonumber,
}
${clientSource}

-- 1. same bytes, same answer
local words = { 'local x = 1', 'end', 'function a()', 'local function b(c)', 'SetEntityCoords(ped, 1, 2, 3)',
    'Citizen.InvokeNative(0x1, 2)', 'move = SetEntityCoords', 'move(ped)', 'CreateThread(function()', 'if y then',
    'TriggerEvent("x")', 'return', '-- function in a comment', 'GiveWeaponToPed(ped, w, 1)', 'local s = "function"',
    'Wails.thing = SetEntityHealth', 'thing(ped, 200)', '' }
local natives = { 'SetEntityCoords', 'GiveWeaponToPed', 'SetEntityHealth', 'TriggerEvent', 'CreateThread', 'DeleteEntity' }
local agree, compared = 0, 0
for fileIndex = 1, 120 do
    local lines = {}
    for line = 1, rand(40) do lines[line] = pick(words) end
    local path = 'client/f' .. fileIndex .. '.lua'
    files['res/' .. path] = table.concat(lines, '\n') .. (rand(2) == 1 and '\n' or '')
    P.startedResourceGeneration = P.startedResourceGeneration + 1
    for _ = 1, 30 do
        local line = rand(#lines + 6) - 3
        local defined = rand(#lines + 4) - 2
        local nativeName, tail = pick(natives), rand(4) == 1
        local entry = provenance.file('res', path)
        local clientVerdict = provenance.frameVerdict({ source = '@res/' .. path, currentline = line, linedefined = defined, what = 'Lua' }, 'res', path)
        if clientVerdict == true and not tail and not provenance.callsite('res', path, line, nativeName) then
            clientVerdict = 'forged-callsite'
        end
        provenance.frames = {}
        local serverEntry = P.attestFile('res', path)
        local serverVerdict = P.attestVerdict(serverEntry, line, defined, nativeName, tail) or true
        compared = compared + 1
        if serverVerdict == clientVerdict then agree = agree + 1
        else return ('DISAGREE %s line=%d def=%d native=%s tail=%s client=%s server=%s'):format(path, line, defined, nativeName, tostring(tail), tostring(clientVerdict), tostring(serverVerdict)) end
    end
end

-- 2. the verdict path
local shipped = table.concat({
    'local function a()',
    '    SetEntityCoords(ped, 1, 2, 3)',
    'end',
    'local function b()',
    '    GiveWeaponToPed(ped, w, 1)',
    '    SetEntityHealth(ped, 200)',
    'end',
    'CreateThread(function()',
    '    DeleteEntity(x)',
    'end)',
}, '\n')
local function reset()
    files = { ['res/client/main.lua'] = shipped, ['res/client/other.lua'] = shipped }
    mtimes, devlog, bans, timers = {}, {}, {}, {}
    P.callsiteAttestation.players, P.callsiteAttestation.fileMismatchers, P.callsiteAttestation.unreliable = {}, {}, {}
    P.callsiteAttestation.files, P.callsiteAttestation.fileCount = {}, 0
    P.startedResourceGeneration = P.startedResourceGeneration + 1
    detectionConfig.AntiLoadInjection = true
end
local honest = {
    { 'res', 'client/main.lua', 2, 1, 3, 'SetEntityCoords', false },
    { 'res', 'client/main.lua', 5, 4, 7, 'GiveWeaponToPed', false },
    { 'res', 'client/main.lua', 6, 4, 7, 'SetEntityHealth', false },
    { 'res', 'client/main.lua', 9, 8, 10, 'DeleteEntity', false },
}
-- the same file on the client with two lines put in front: every line is off by two
local shifted = {
    { 'res', 'client/main.lua', 4, 3, 5, 'SetEntityCoords', false },
    { 'res', 'client/main.lua', 7, 6, 9, 'GiveWeaponToPed', false },
    { 'res', 'client/main.lua', 8, 6, 9, 'SetEntityHealth', false },
    { 'res', 'client/main.lua', 11, 10, 12, 'DeleteEntity', false },
}
local scheduled = 0
local function scenario(name, setup)
    reset()
    local note = setup() or ''
    scheduled = scheduled + #timers
    runTimers()
    return ('%s=%d%s'):format(name, #bans, note)
end
local out = {}
out[#out + 1] = scenario('honest', function() handler(1, { entries = honest }) end)
out[#out + 1] = scenario('shifted', function() handler(1, { entries = shifted }) end)
out[#out + 1] = scenario('two-mismatches', function() handler(1, { entries = { shifted[1], shifted[2] } }) end)
out[#out + 1] = scenario('repeat-same', function()
    handler(1, { entries = { shifted[1] } }) handler(1, { entries = { shifted[1] } }) handler(1, { entries = { shifted[1] } })
end)
out[#out + 1] = scenario('edited', function()
    mtimes['res/client/main.lua'] = 6000
    handler(1, { entries = shifted })
end)
out[#out + 1] = scenario('two-players', function()
    handler(1, { entries = shifted })
    handler(2, { entries = { shifted[1] } })
end)
out[#out + 1] = scenario('changed-before-judge', function()
    handler(1, { entries = shifted })
    files['res/client/main.lua'] = shipped .. '\n-- edited'
end)
out[#out + 1] = scenario('switched-off', function()
    detectionConfig.AntiLoadInjection = false
    handler(1, { entries = shifted })
    local state = P.callsiteAttestation.players[1]
    return ':' .. tostring(state and state.mismatchCount or 0)
end)
out[#out + 1] = scenario('reconnected', function()
    handler(1, { entries = shifted })
    epochs[1] = epochs[1] + 1
end)
out[#out + 1] = scenario('tail', function()
    -- a tail call hides the call site but not the function boundaries
    handler(1, { entries = {
        { 'res', 'client/main.lua', 4, 3, 5, 'SetEntityCoords', true },
        { 'res', 'client/main.lua', 7, 6, 9, 'GiveWeaponToPed', true },
        { 'res', 'client/main.lua', 3, 2, 4, 'SetEntityCoords', true },
    } })
end)
out[#out + 1] = scenario('malformed', function()
    -- every one of these would be a mismatch if it were read
    files['res/../server.lua'], files['gone/client/main.lua'], files['res//client/main.lua'] = 'x', 'x', 'x'
    files['res/client/main.js'] = 'x'
    handler(1, { entries = {
        { 'res', '../server.lua', 4, 3, 5, 'SetEntityCoords', false },
        { 'res', 'client/main.lua', 4.5, 3, 5, 'SetEntityCoords', false },
        { 'res', '/client/main.lua', 4, 3, 5, 'SetEntityCoords', false },
        { 'gone', 'client/main.lua', 4, 3, 5, 'SetEntityCoords', false },
        { 'res', 'client/main.js', 4, 3, 5, 'SetEntityCoords', false },
        { 'res', 'client/main.lua', 4, 3, 5, 'Set Entity', false },
    } })
    local state = P.callsiteAttestation.players[1]
    return ':' .. tostring(state and state.mismatchCount or 0)
end)
out[#out + 1] = scenario('appended', function()
    handler(1, { entries = {
        { 'res', 'client/main.lua', 40, 39, 41, 'SetEntityCoords', false },
        { 'res', 'client/other.lua', 3, 3, 3, 'SetEntityCoords', false },
        { 'res', 'client/other.lua', 1, 0, 0, 'GiveWeaponToPed', false },
    } })
end)
out[#out + 1] = scenario('partly-shared', function()
    -- two mismatches stay with this player alone, the third file disagrees for another player as well
    handler(1, { entries = { shifted[1], shifted[2], { 'res', 'client/other.lua', 3, 3, 3, 'SetEntityCoords', false } } })
    handler(2, { entries = { { 'res', 'client/other.lua', 3, 3, 3, 'SetEntityCoords', false } } })
end)
for _ = 1, 3 do clock = clock + 1 end
return ('%d/%d '):format(agree, compared) .. table.concat(out, ' ') .. ' scheduled=' .. scheduled
`;

function check(serverSource = serverBlock, clientSource = clientRules, handlerSource = handlerBlock) {
  return run("callsite attestation", program(serverSource, clientSource, handlerSource));
}

const expected = [
  "3600/3600",
  "honest=0", "shifted=1", "two-mismatches=0", "repeat-same=0", "edited=0", "two-players=0",
  "changed-before-judge=0", "switched-off=0:0", "reconnected=0", "tail=1", "malformed=0:0", "appended=1",
  "partly-shared=0", "scheduled=8",
].join(" ");
assert.equal(check(), expected, "the server copy check matches the client rules and judges only a lone, stable mismatch");

const mutations = [
  ["the server skips the function-start rule", "server", "        if lineDefined >= 1 and not entry.lines[lineDefined]:find('function', 1, true) then return 'forged-function' end\n", ""],
  ["the server skips the call site rule", "server", "    if tail or line < 1 or line > entry.count then return nil end", "    if true then return nil end"],
  ["the server ignores aliases", "server", "                if last and last ~= nativeName and #names < 34 then names[#names + 1] = last end", "                if false then end"],
  ["the server ignores InvokeNative", "server", "names = { nativeName, 'InvokeNative' }", "names = { nativeName }"],
  ["a file edited after its resource started is judged", "server", "modifiedAt > startedAt then", "false then"],
  ["a second player does not protect the file", "server", "            if other ~= src and P.connectionEpochs[other] ~= nil", "            if false"],
  ["a file that changed before the judgement is judged", "server", "local unchanged = fresh and readOk and current == fresh.text and cached and cached.entry == fresh", "local unchanged = true"],
  ["the switch is ignored", "server", "if not P.authConfigurationReady or detectionConfig.AntiLoadInjection ~= true then return end", "if not P.authConfigurationReady then return end"],
  ["one mismatch is enough", "server", "if state.mismatchCount >= A.strikes and not state.judging then", "if state.mismatchCount >= 1 and not state.judging then"],
  ["the judgement does not count the strikes again", "server", "    if counted < A.strikes then return false end", "    if counted < 1 then return false end"],
  ["a reconnect does not drop the judgement", "server", "if P.connectionEpochs[src] ~= epoch or A.players[src] ~= state then return end", "if false then return end"],
  ["a path with .. is read", "server", " and not path:find('..', 1, true)", ""],
  ["a stopped resource is judged", "server", "                and GetResourceState(resource) == 'started'\n", "\n"],
];
let caught = 0;
for (const [name, where, from, to] of mutations) {
  const serverSource = where === "server" ? serverBlock.replace(from, to) : serverBlock;
  assert.notEqual(serverSource, serverBlock, `mutation anchor missing: ${name}`);
  let result;
  try { result = check(serverSource); } catch (error) { result = `error: ${error.message}`; }
  assert.notEqual(result, expected, `mutation survived: ${name}`);
  caught++;
}

// The four-place contract of the new message kind and the switch handed to shared.lua.
assert.match(clientLua, /secureSend, 'callsite_attest', \{ entries = entries \}, 'bulk'\)/);
assert.match(clientLua, /trustedIsEnabledBody\('AntiExecutorApi'\) == true,\s*trustedIsEnabledBody\('AntiLoadInjection'\) == true/);
assert.match(ingressJs, /callsite_attest: Object\.freeze\(\{ maxBytes: 16 \* 1024, burst: 16 \}\)/);
assert.match(ingressJs, /message\.t === 'callsite_attest'\) \{\s*return \{ ok: false, authenticated: false, error: 'callsite_attest_rate_exceeded' \};/);
assert.match(server, /callsite_attest_rate_exceeded = true,/);
assert.match(server, /callsiteattest = \{ burst = 30, window = 60000 \},/);
assert.match(sharedLua, /callsiteAttestation\.enabled = loadInjection == true/);
assert.match(sharedLua, /if callsiteAttestation\.enabled and \(directClass == 'own' or directClass == 'external'\)/);
assert.match(sharedLua, /local callsiteAttestation = \{ enabled = false,/);
console.log(`AntiLoadInjection callsite attestation (real Lua VM): PASS (3600 client/server verdicts agree, 13 scenarios, ${caught} mutations caught)`);
