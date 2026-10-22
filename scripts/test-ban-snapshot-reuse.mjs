#!/usr/bin/env node

// The periodic ban-list refresh reuses the set it validated last time when the Panel's snapshot did
// not change (ingress.js compares a SHA-256 of the exact JSON server.lua would decode). Both halves
// run here from the shipped files: ingress.js's conditionalBanSnapshot in a Node vm, and server.lua's
// validateBanSnapshot + refreshBanList in a Lua VM against a reference that always validates in
// full. Static tests, not a live FXServer run.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import nodeCrypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { lua, lauxlib, lualib, to_luastring, to_jsstring } from "fengari";
import { installDevShim } from "./lph-dev-shim.mjs";
installDevShim(lauxlib);

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const serverLua = fs.readFileSync(path.join(ROOT, "Wails/stuff/server/server.lua"), "utf8").replace(/\r\n/g, "\n");
const ingressJs = fs.readFileSync(path.join(ROOT, "Wails/stuff/server/ingress.js"), "utf8").replace(/\r\n/g, "\n");

const between = (source, start, end) => {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, `markers not found: ${start} .. ${end}`);
  return source.slice(from, to);
};

// ---- 1. ingress.js ------------------------------------------------------------------------------
{
  const block = between(ingressJs, "const BAN_SNAPSHOT_DIGEST_PATTERN", "registerPrivateExport('wailsFetchBans'");
  const exportBlock = between(ingressJs, "registerPrivateExport('wailsFetchBans'", "registerPrivateExport('wailsGetPolicy'");
  // The Panel request itself is unchanged: still the payload-less getBans every Panel accepts.
  assert.match(exportBlock, /registerPrivateExport\('wailsFetchBans', \(knownDigest, requestId\) =>/);
  assert.match(serverLua, /ingress\(\):wailsFetchBans\(knownDigest, requestId\)/);
  assert.match(exportBlock, /send\('getBans'\)/);
  assert.doesNotMatch(exportBlock, /send\('getBans',/);
  assert.match(exportBlock, /deliverResult\(requestId, conditionalBanSnapshot\(result, knownDigest\)\)/);

  const ctx = { nodeCrypto };
  vm.createContext(ctx);
  vm.runInContext(`${block}\nthis.conditionalBanSnapshot = conditionalBanSnapshot;`, ctx);
  const conditional = ctx.conditionalBanSnapshot;
  // The vm realm has its own Object prototype, so compare serialized results.
  const same = (actual, expected) => assert.equal(JSON.stringify(actual), JSON.stringify(expected));
  const digestOf = (data) => nodeCrypto.createHash("sha256").update(JSON.stringify(data)).digest("hex");

  const bans = [
    { id: "b1", playerLicense: "license:aa", identifiers: [{ type: "license", value: "license:aa" }], reason: "r", detectionType: "NoClip", appealDiscordUrl: null },
    { id: "b2", playerLicense: "license:bb", identifiers: [], reason: "r", detectionType: "AimBot", appealDiscordUrl: "https://x" },
  ];
  const full = conditional({ ok: true, data: bans }, undefined);
  same(full, { ok: true, data: bans, banDigest: digestOf(bans) });
  // What Lua decodes is JSON.stringify(result); the digest covers exactly its data member.
  assert.equal(JSON.stringify(JSON.parse(JSON.stringify(full)).data), JSON.stringify(bans));

  same(conditional({ ok: true, data: bans }, digestOf(bans)), { ok: true, unchanged: true, banDigest: digestOf(bans) });
  // Any change - content, order, a revoked ban dropping out - is a full snapshot.
  for (const changed of [
    [bans[1], bans[0]],
    [bans[0]],
    [{ ...bans[0], identifiers: [...bans[0].identifiers, { type: "discord", value: "discord:1" }] }, bans[1]],
    [{ ...bans[0], detectionType: "Teleport" }, bans[1]],
    [],
  ]) {
    const result = conditional({ ok: true, data: changed }, digestOf(bans));
    assert.equal(result.unchanged, undefined);
    same(result.data, changed);
    assert.equal(result.banDigest, digestOf(changed));
  }
  // A digest the requester did not send, or junk, never yields unchanged.
  for (const junk of [undefined, null, "", digestOf(bans).toUpperCase(), `${digestOf(bans)}0`, 42, { toString: () => digestOf(bans) }]) {
    assert.equal(conditional({ ok: true, data: bans }, junk).unchanged, undefined);
  }
  // Failures and malformed responses pass through untouched for server.lua to judge.
  const failure = { ok: false, error: "timeout" };
  assert.equal(conditional(failure, digestOf(bans)), failure);
  const malformed = { ok: true, data: { not: "an array" } };
  assert.equal(conditional(malformed, digestOf(bans)), malformed);
  console.log("ingress.js conditionalBanSnapshot: PASS");
}

// ---- 2. server.lua refreshBanList ---------------------------------------------------------------
{
  const helpers = between(serverLua, "WailsSessionSecurityPrivate.validateBanSnapshot = function(data)", "refreshBanList = function(connectionEpoch, cacheMutationRevision)");
  const refresh = between(serverLua, "refreshBanList = function(connectionEpoch, cacheMutationRevision)", "WailsSessionSecurityPrivate.refreshBanListSafely = function(force)");
  const reuseMs = Number(serverLua.match(/WailsSessionSecurityPrivate\.BAN_SNAPSHOT_REUSE_MAX_MS = (\d+)/)[1]);
  assert.equal(reuseMs, 300000, "a reused set is revalidated in full at least every five minutes");
  assert.match(serverLua, /WailsSessionSecurityPrivate\.lastBanSnapshot = nil\n/);
  // Only the full branch may record a snapshot for reuse, and only at the publish point.
  const publishAt = refresh.indexOf("bannedIdentifiers = mergedSet");
  const recordAt = refresh.indexOf("WailsSessionSecurityPrivate.lastBanSnapshot =");
  assert.ok(publishAt > 0 && recordAt > publishAt, "the reuse record is written only after the set was published");
  assert.match(refresh.slice(publishAt), /if result\.unchanged ~= true then\s+WailsSessionSecurityPrivate\.lastBanSnapshot =/);
  assert.equal([...refresh.matchAll(/lastBanSnapshot =/g)].length, 1);

  const steps = Number(process.env.BAN_REUSE_STEPS || 400);
  const program = `
local STEPS = ${steps}
local rngState = 20261005
local function rand(n)
    rngState = (rngState * 16807.0) % 2147483647.0
    return math.floor(rngState / 2147483647.0 * n) + 1
end
local function pick(list) return list[rand(#list)] end
local function chance(p) return rand(1000) <= p * 1000 end

local clock = 1000
local function GetGameTimer() return clock end
local WailsSessionSecurityPrivate = {
    controlPlaneConnectionEpoch = 1,
    banCacheMutationRevision = 0,
    BAN_SNAPSHOT_REUSE_MAX_MS = ${reuseMs},
    timerElapsed = function(now, earlier) return now - earlier end,
}
local events = {}
local function logDev() end
local function logWarn() end
local function lockProtectionGate(reason) events[#events + 1] = 'lock:' .. reason end
local function enterOfflineModeOrLockGate(reason) events[#events + 1] = 'offline:' .. reason end
local function openProtectionGate() events[#events + 1] = 'open' end
WailsSessionSecurityPrivate.resyncAfterControlPlaneFault = function(reason) events[#events + 1] = 'resync:' .. reason end
WailsSessionSecurityPrivate.finishControlPlaneInterruption = function() end
WailsSessionSecurityPrivate.banRefreshAuthorityLost = function() return false end
WailsSessionSecurityPrivate.connectionLostReason = function() return 'lost' end
local overlay = {}
local OFFLINE_STATE = { spoolHealthy = true, active = false }
OFFLINE_STATE.mergeReconciliationOverlay = function(target, authoritative)
    for identifier, entry in pairs(overlay) do
        if authoritative[identifier] == nil then target[identifier] = entry end
    end
    return true
end
local flushOk = true
local function flushOfflineBanQueue() return flushOk, flushOk and 'ok' or 'failed' end

-- Panel + ingress.js: same contract as conditionalBanSnapshot, with a serializer standing in for
-- SHA-256 over the JSON (equal digest <=> equal data, which is what the hash provides).
local panelData, panelFails, sentDigests, lieUnchanged, corrupt = {}, false, {}, false, false
local digestIds, nextDigest = {}, 0
local function serialize(value)
    if type(value) ~= 'table' then return type(value) .. ':' .. tostring(value) end
    local keys = {}
    for key in pairs(value) do keys[#keys + 1] = key end
    table.sort(keys, function(a, b) return tostring(a) < tostring(b) end)
    local out = {}
    for _, key in ipairs(keys) do out[#out + 1] = tostring(key) .. '=' .. serialize(value[key]) end
    return '{' .. table.concat(out, ',') .. '}'
end
local function digestOf(data)
    local key = serialize(data)
    if not digestIds[key] then nextDigest = nextDigest + 1 digestIds[key] = ('%064x'):format(nextDigest) end
    return digestIds[key]
end
local function deepCopy(value)
    if type(value) ~= 'table' then return value end
    local copy = {}
    for k, v in pairs(value) do copy[k] = deepCopy(v) end
    return copy
end
local pendingResult
local fakeIngress = {
    wailsIsConnected = function() return true end,
    wailsFetchBans = function(self, knownDigest, requestId)
        sentDigests[#sentDigests + 1] = knownDigest or false
        if panelFails then pendingResult = { ok = false, error = 'timeout' } return end
        local served = deepCopy(panelData)
        if corrupt and #served > 0 then served[1].detectionType = 42 end
        local digest = digestOf(served)
        if lieUnchanged then pendingResult = { ok = true, unchanged = true, banDigest = digest } return end
        if knownDigest ~= nil and knownDigest == digest then
            pendingResult = { ok = true, unchanged = true, banDigest = digest }
        else
            pendingResult = { ok = true, data = served, banDigest = digest }
        end
    end,
}
local function ingress() return fakeIngress end
local function callIngress(fn) fn('req') return pendingResult end

local bannedIdentifiers, banListLoaded = {}, false
local refreshBanList
${helpers}
${refresh}

-- Reference: what the published cache must be after a successful refresh - a fresh full validation
-- of the Panel's current data with the overlay on top.
local function expected()
    local ok, set = pcall(WailsSessionSecurityPrivate.validateBanSnapshot, deepCopy(panelData))
    if not ok then return nil end
    local merged = {}
    for k, v in pairs(set) do merged[k] = v end
    OFFLINE_STATE.mergeReconciliationOverlay(merged, set)
    return merged
end
local function sameCache(a, b)
    for k, v in pairs(a) do
        local w = b[k]
        if w == nil or w.category ~= v.category or w.banId ~= v.banId or w.appealDiscordUrl ~= v.appealDiscordUrl then return false end
    end
    for k in pairs(b) do if a[k] == nil then return false end end
    return true
end

local ids = {}
for i = 1, 40 do ids[i] = ('license:%040x'):format(i * 977) end
local function randomBan(n)
    local identifiers = {}
    for i = 1, rand(4) - 1 do identifiers[i] = { type = pick({ 'license', 'discord', 'fivem' }), value = pick(ids) } end
    return {
        id = 'ban' .. n,
        playerLicense = pick(ids),
        identifiers = identifiers,
        reason = 'r',
        detectionType = pick({ 'NoClip', 'AimBot', 'Teleport' }),
        appealDiscordUrl = chance(0.3) and 'https://discord.gg/x' or nil,
    }
end
for i = 1, 12 do panelData[i] = randomBan(i) end

local reused, full, faults, published = 0, 0, 0, 0
local nextBan = 100
for step = 1, STEPS do
    local r = rand(100)
    events = {}
    lieUnchanged = false
    corrupt = false
    panelFails = false
    flushOk = true
    if r <= 55 then
        -- nothing changed on the Panel
    elseif r <= 65 and #panelData < 30 then nextBan = nextBan + 1 panelData[#panelData + 1] = randomBan(nextBan)
    elseif r <= 72 and #panelData > 0 then table.remove(panelData, rand(#panelData))
    elseif r <= 78 and #panelData > 0 then
        local ban = panelData[rand(#panelData)]
        ban.identifiers[#ban.identifiers + 1] = { type = 'discord', value = pick(ids) }
    elseif r <= 82 and #panelData > 1 then
        local a, b = rand(#panelData), rand(#panelData)
        panelData[a], panelData[b] = panelData[b], panelData[a]
    elseif r <= 85 then overlay[pick(ids)] = { category = 'Local', banId = 'local' .. step }
    elseif r <= 87 then overlay = {}
    elseif r <= 89 then panelFails = true
    elseif r <= 90 then flushOk = false
    elseif r <= 91 and #panelData > 0 then corrupt = true
    elseif r <= 96 then
        -- A reply claiming unchanged for data that did change must never be published.
        lieUnchanged = true
        nextBan = nextBan + 1
        panelData[#panelData + 1] = randomBan(nextBan)
        if #panelData > 30 then table.remove(panelData, 1) end
    end
    if chance(0.05) then clock = clock + pick({ 299999, 300000, 300001, 600000 }) else clock = clock + 10000 end

    local before = bannedIdentifiers
    local beforeSnapshot = WailsSessionSecurityPrivate.lastBanSnapshot
    local sentBefore = #sentDigests
    local ok = refreshBanList(1, 0)
    local sent = sentDigests[#sentDigests]
    assert(#sentDigests == sentBefore + 1)
    -- The digest offered is the last published one, and only while it is younger than the limit.
    if beforeSnapshot and clock - beforeSnapshot.validatedAt < WailsSessionSecurityPrivate.BAN_SNAPSHOT_REUSE_MAX_MS then
        assert(sent == beforeSnapshot.digest, 'must offer the last published digest')
    else
        assert(sent == false, 'an expired or missing snapshot must ask for the full list')
    end
    local want = not corrupt and expected() or nil
    if ok then
        published = published + 1
        assert(want ~= nil, 'published a cache for a snapshot full validation rejects')
        assert(sameCache(bannedIdentifiers, want), 'published cache differs from a full validation at step ' .. step)
        if sent ~= false and sent == digestOf(panelData) then reused = reused + 1 else full = full + 1 end
        local snapshot = WailsSessionSecurityPrivate.lastBanSnapshot
        assert(snapshot and snapshot.digest == digestOf(panelData), 'the reuse record must describe the published data')
        if snapshot ~= beforeSnapshot then assert(snapshot.validatedAt == clock) end
    else
        faults = faults + 1
        assert(bannedIdentifiers == before, 'a failed refresh must not publish')
        if lieUnchanged and not (sent ~= false and sent == digestOf(panelData)) then
            assert(events[#events] == 'resync:malformed ban list response', 'an unrequested unchanged reply is a protocol fault')
        end
        if not (lieUnchanged and sent ~= false and sent == digestOf(panelData)) then
            assert(WailsSessionSecurityPrivate.lastBanSnapshot == beforeSnapshot, 'a failed refresh must not record a snapshot')
        end
    end
end
assert(reused > STEPS / 4 and full > STEPS / 10 and faults > STEPS / 40, ('coverage reused=%d full=%d faults=%d'):format(reused, full, faults))
return ('%d:%d:%d:%d'):format(published, reused, full, faults)
`;
  const L = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(L);
  const loaded = lauxlib.luaL_loadstring(L, to_luastring(program));
  assert.equal(loaded, lua.LUA_OK, loaded === lua.LUA_OK ? "" : to_jsstring(lua.lua_tostring(L, -1)));
  const ran = lua.lua_pcall(L, 0, 1, 0);
  assert.equal(ran, lua.LUA_OK, ran === lua.LUA_OK ? "" : to_jsstring(lua.lua_tostring(L, -1)));
  const [published, reused, full, faults] = to_jsstring(lua.lua_tostring(L, -1)).split(":");
  lua.lua_close(L);
  console.log(`refreshBanList reuse: ${published} published caches equal a full validation (${reused} reused, ${full} full, ${faults} refused)`);
}

console.log("Ban snapshot reuse: PASS");
