#!/usr/bin/env node
// Player screenshots for the Panel's Players page: the resource side. The server scheduler and the
// client relay run as real Lua (the shipped closures, extracted from server.lua / client.lua) against
// a stubbed world; ingress.js, ui.js and the Panel are pinned as source relations. Static only, never
// a live FXServer or client result.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { lua, lauxlib, lualib, to_luastring, to_jsstring } from "fengari";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (...parts) => fs.readFileSync(path.join(repoRoot, ...parts), "utf8").replace(/\r\n?/g, "\n");
const serverLua = read("Wails", "stuff", "server", "server.lua");
const clientLua = read("Wails", "stuff", "client", "client.lua");
const ingressJs = read("Wails", "stuff", "server", "ingress.js");
const uiJs = read("Wails", "web", "ui.js");
const panelTypes = read("Panel", "packages", "types", "src", "index.ts");
const workRateLimits = read("Panel", "apps", "ingress-api", "src", "work-rate-limits.ts");

function runLua(source) {
  const state = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(state);
  const loadStatus = lauxlib.luaL_loadstring(state, to_luastring(source));
  const loadError = loadStatus === lua.LUA_OK ? "" : to_jsstring(lua.lua_tostring(state, -1));
  assert.equal(loadStatus, lua.LUA_OK, `Lua vector must compile: ${loadError}`);
  const runStatus = lua.lua_pcall(state, 0, 0, 0);
  const runError = runStatus === lua.LUA_OK ? "" : to_jsstring(lua.lua_tostring(state, -1));
  lua.lua_close(state);
  return { ok: runStatus === lua.LUA_OK, error: runError };
}

function mutate(text, from, to) {
  assert.equal(text.split(from).length - 1, 1, `mutation anchor must occur exactly once: ${from.slice(0, 70)}`);
  return text.replace(from, () => to);
}

function between(text, startMarker, endMarker) {
  const start = text.indexOf(startMarker);
  assert.ok(start >= 0, `block start missing: ${startMarker.slice(0, 60)}`);
  const end = text.indexOf(endMarker, start);
  assert.ok(end > start, `block end missing: ${endMarker.slice(0, 60)}`);
  return text.slice(start, end);
}

const serverBlock = between(
  serverLua,
  ";(function()\n    local P = WailsSessionSecurityPrivate\n    local S = {",
  ";(function()\n    local P = WailsSessionSecurityPrivate\n    local I = {",
);
const clientBlock = between(
  clientLua,
  ";(function()\n    Trusted.screenshot = { pendingNonce = nil }",
  "secureControlHandlers.webrtc_start_stream = function(data)",
);

const BOOT = "b".repeat(64);
const JPEG = "/9j/4AAQSkZJRgABAQEASABIAAD/" + "A".repeat(120);
const OVERSIZED = "A".repeat(54617);

// ---- 1. Server scheduler and upload relay ----------------------------------------------------------
const serverPrelude = `
local now = 1000000
local sent, uploads, logs, encoded, handlers, threads = {}, {}, {}, {}, {}, {}
local secureMessageHandlers = {}
local transportWatch = {}
local ingressConnected, holdUploads, rateBlocked, uploadResult = true, false, false, { ok = true }
local sendBlocked = {}
local nonceCounter = 0
local players = {}

source = 0
json = { encode = function(value) encoded[#encoded + 1] = value return 'encoded:' .. #encoded end }
Wails = { internalEvent = function(name) return 'internal:' .. name end }
function GetGameTimer() return now end
function GetPlayers()
  local list = {}
  for src in pairs(players) do list[#list + 1] = src end
  table.sort(list)
  for index, src in ipairs(list) do list[index] = tostring(src) end
  return list
end
function GetPlayerName(src) return players[src] end
function logDev(message) logs[#logs + 1] = message end
function guardInternalEvent() return true end
function decodeJsonTable(value) return type(value) == 'table' and value or nil end
function allowRequest() return not rateBlocked end
function sendSecureControl(src, kind, payload)
  if sendBlocked[src] then return false end
  sent[#sent + 1] = { src = src, kind = kind, nonce = payload.nonce, at = now }
  return true
end
function AddEventHandler(name, fn) handlers[name] = fn end
function CreateThread(fn)
  local thread = { co = coroutine.create(fn), wakeAt = now }
  threads[#threads + 1] = thread
  local ok, wait = coroutine.resume(thread.co)
  assert(ok, tostring(wait))
  thread.wakeAt = now + (tonumber(wait) or 0)
end
function Wait(ms) coroutine.yield(ms) end
local ingressExports = {}
function ingressExports:wailsIsConnected() return ingressConnected end
function ingressExports:wailsRoutingSecret()
  nonceCounter = nonceCounter + 1
  return string.format('%032x', nonceCounter)
end
function ingressExports:wailsSendPlayerScreenshot(payloadJson)
  uploads[#uploads + 1] = encoded[tonumber(payloadJson:match('%d+'))]
end
local function ingress() return ingressExports end
local function callIngress(exportFn, _, ...)
  local args = { ... }
  exportFn(args[1], 'r1')
  if holdUploads then coroutine.yield(0) end
  return uploadResult
end

local WailsSessionSecurityPrivate = {
  admittedAt = {}, connectionEpochs = {}, resourceBootId = '${BOOT}',
  timerModulus = 4294967296, timerHalfRange = 2147483648,
}
function WailsSessionSecurityPrivate.timerDelta(later, earlier)
  local delta = ((later % 4294967296) - (earlier % 4294967296)) % 4294967296
  if delta >= 2147483648 then delta = delta - 4294967296 end
  return delta
end
function WailsSessionSecurityPrivate.timerElapsed(later, earlier)
  local delta = WailsSessionSecurityPrivate.timerDelta(later, earlier)
  return delta >= 0 and delta or 0
end
function WailsSessionSecurityPrivate.timerReached(a, b) return WailsSessionSecurityPrivate.timerDelta(a, b) >= 0 end

local function admit(src, epoch)
  players[src] = 'player' .. src
  WailsSessionSecurityPrivate.admittedAt[src] = now
  WailsSessionSecurityPrivate.connectionEpochs[src] = epoch or 1
  transportWatch[src] = { ready = true, banning = false }
end
local function advance(ms)
  local target = now + ms
  while now < target do
    now = now + 25
    for _, thread in ipairs(threads) do
      if coroutine.status(thread.co) == 'suspended' and thread.wakeAt ~= nil and now >= thread.wakeAt then
        local ok, wait = coroutine.resume(thread.co)
        assert(ok, tostring(wait))
        thread.wakeAt = (coroutine.status(thread.co) == 'suspended') and (now + (tonumber(wait) or 0)) or nil
      end
    end
  end
end
local function lease(seconds) handlers['internal:wails:push:screenshot:lease']('cap', { seconds = seconds }) end
local function countFor(src)
  local count = 0
  for _, request in ipairs(sent) do if request.src == src then count = count + 1 end end
  return count
end
local function lastRequest(src)
  local found
  for _, request in ipairs(sent) do if request.src == src then found = request end end
  return found
end
local function reply(src, body) secureMessageHandlers.screenshot(src, body) end
${serverBlock}
`;

const serverScenarios = {
  silence: `
    admit(1) admit(2)
    advance(30000)
    assert(#sent == 0, 'no lease must mean no request, got ' .. #sent)
  `,
  staggered: `
    admit(1) admit(2) admit(3)
    lease(45)
    advance(1000)
    assert(#sent == 3, 'every admitted player is asked once, got ' .. #sent)
    assert(sent[1].src ~= sent[2].src and sent[2].src ~= sent[3].src and sent[1].src ~= sent[3].src, 'distinct players')
    for _, request in ipairs(sent) do
      assert(request.kind == 'screenshot_request', request.kind)
      assert(request.nonce:match('^[0-9a-f]+$') and #request.nonce == 32, 'nonce shape')
    end
    assert(sent[2].at - sent[1].at >= 125 and sent[3].at - sent[2].at >= 125, 'one request per spacing window')
    advance(9000)
    assert(#sent == 3, 'nobody is asked again inside the interval, got ' .. #sent)
    lease(45)
    advance(2000)
    assert(#sent == 6, 'each player is asked again after the interval, got ' .. #sent)
    assert(countFor(1) == 2 and countFor(2) == 2 and countFor(3) == 2, 'evenly')
  `,
  eligibility: `
    admit(1) players[1] = nil
    admit(2) WailsSessionSecurityPrivate.admittedAt[2] = nil
    admit(3) transportWatch[3].ready = false
    admit(4) transportWatch[4].banning = true
    admit(5)
    admit(6) sendBlocked[6] = true
    lease(45)
    advance(1000)
    assert(countFor(5) == 1, 'the eligible player is asked')
    for _, src in ipairs({ 1, 2, 3, 4 }) do assert(countFor(src) == 0, 'player ' .. src .. ' must not be asked') end
    assert(countFor(6) == 0, 'a request the transport refused is not sent')
    assert(WailsSessionSecurityPrivate.screenshots.pending[6] == nil, 'and leaves no pending request')
  `,
  disconnected: `
    admit(1)
    ingressConnected = false
    lease(45)
    advance(2000)
    assert(#sent == 0, 'nothing is asked while the license server is unreachable')
    ingressConnected = true
    advance(500)
    assert(#sent == 1, 'asked again as soon as it is back')
  `,
  reply: `
    admit(1, 3)
    lease(45)
    advance(300)
    local request = lastRequest(1)
    assert(request, 'asked')
    reply(1, { nonce = '${"0".repeat(31)}9', ok = true, jpeg = '${JPEG}' })
    assert(#uploads == 0, 'a wrong nonce uploads nothing')
    assert(WailsSessionSecurityPrivate.screenshots.pending[1] ~= nil, 'and does not cancel the real request')
    reply(1, { nonce = request.nonce, ok = true, jpeg = '${JPEG}' })
    assert(#uploads == 1, 'the right nonce uploads, got ' .. #uploads)
    assert(uploads[1].serverId == 1 and uploads[1].connectionEpoch == 3, 'bound to the connection')
    assert(uploads[1].resourceBootId == '${BOOT}' and uploads[1].jpeg == '${JPEG}', 'boot id and picture')
    reply(1, { nonce = request.nonce, ok = true, jpeg = '${JPEG}' })
    assert(#uploads == 1, 'one answer per request')
  `,
  badPictures: `
    admit(1)
    lease(45)
    for _, jpeg in ipairs({ '${OVERSIZED}', 'not base64 at all!!', 'short', 12345 }) do
      advance(10500)
      lease(45)
      local request = lastRequest(1)
      reply(1, { nonce = request.nonce, ok = true, jpeg = jpeg })
    end
    assert(#uploads == 0, 'no malformed picture reaches the license server, got ' .. #uploads)
  `,
  staleConnection: `
    admit(1, 3)
    lease(45)
    advance(300)
    local request = lastRequest(1)
    WailsSessionSecurityPrivate.connectionEpochs[1] = 4
    reply(1, { nonce = request.nonce, ok = true, jpeg = '${JPEG}' })
    assert(#uploads == 0, 'an answer from a replaced connection is dropped')
  `,
  leaseExpiry: `
    admit(1)
    lease(10)
    advance(300)
    local request = lastRequest(1)
    advance(10500)
    reply(1, { nonce = request.nonce, ok = true, jpeg = '${JPEG}' })
    assert(#uploads == 0, 'an answer after the lease ended uploads nothing')
    local before = #sent
    advance(30000)
    assert(#sent == before, 'no request after the lease ended')
    assert(WailsSessionSecurityPrivate.screenshots.leaseUntil == nil, 'the lease is forgotten')
  `,
  lateAnswer: `
    admit(1)
    lease(10)
    advance(300)
    local request = lastRequest(1)
    now = now + 10500
    reply(1, { nonce = request.nonce, ok = true, jpeg = '${JPEG}' })
    assert(#uploads == 0, 'an answer that lands before the scheduler noticed the expiry uploads nothing')
  `,
  leaseValidation: `
    admit(1)
    for _, bad in ipairs({ 4, 121, 45.5, '45', false, -1 }) do
      handlers['internal:wails:push:screenshot:lease']('cap', { seconds = bad })
      advance(500)
      assert(#sent == 0, 'a malformed lease never starts anything: ' .. tostring(bad))
    end
    handlers['internal:wails:push:screenshot:lease']('cap', nil)
    advance(500)
    assert(#sent == 0, 'a lease without a payload never starts anything')
    lease(5)
    advance(300)
    assert(#sent == 1, 'the shortest accepted lease works')
    lease(120)
    advance(115000)
    assert(WailsSessionSecurityPrivate.screenshots.leaseUntil ~= nil, 'the longest accepted lease holds')
  `,
  failureBackoff: `
    admit(1) admit(2)
    lease(120)
    advance(500)
    local blank, failed = lastRequest(1), lastRequest(2)
    reply(1, { nonce = blank.nonce, ok = false, reason = 'blank' })
    reply(2, { nonce = failed.nonce, ok = false, reason = 'error' })
    advance(10500)
    assert(countFor(1) == 2, 'a blank frame is asked again after the normal interval')
    assert(countFor(2) == 1, 'a failed capture backs off for longer, got ' .. countFor(2))
    advance(20500)
    assert(countFor(2) == 2, 'and is asked again after the backoff')
  `,
  replyTimeout: `
    admit(1)
    lease(120)
    advance(300)
    assert(WailsSessionSecurityPrivate.screenshots.pending[1] ~= nil, 'pending')
    advance(9500)
    assert(WailsSessionSecurityPrivate.screenshots.pending[1] == nil or countFor(1) == 2, 'an unanswered request does not block the player forever')
    advance(1500)
    assert(countFor(1) == 2, 'the player is asked again, got ' .. countFor(1))
  `,
  uploadCap: `
    for src = 1, 8 do admit(src) end
    lease(120)
    advance(2000)
    holdUploads = true
    for src = 1, 8 do
      local request = lastRequest(src)
      reply(src, { nonce = request.nonce, ok = true, jpeg = '${JPEG}' })
    end
    assert(#uploads == 6, 'at most six uploads run at once, got ' .. #uploads)
  `,
  ingameLease: `
    admit(1)
    WailsSessionSecurityPrivate.screenshots.setIngameLease(now)
    advance(300)
    local request = lastRequest(1)
    assert(request ~= nil, 'the in-game panel alone keeps the capture running')
    reply(1, { nonce = request.nonce, ok = true, jpeg = '${JPEG}' })
    assert(#uploads == 0, 'only a Panel lease uploads, got ' .. #uploads)
    assert(WailsSessionSecurityPrivate.screenshots.latest[1] ~= nil, 'the picture is kept for the in-game cards')
    advance(31000)
    assert(next(WailsSessionSecurityPrivate.screenshots.latest) == nil, 'pictures are dropped when the in-game lease ends')
  `,
  droppedPlayer: `
    admit(1)
    lease(45)
    advance(300)
    local request = lastRequest(1)
    source = 1
    handlers['playerDropped']()
    reply(1, { nonce = request.nonce, ok = true, jpeg = '${JPEG}' })
    assert(#uploads == 0, 'a dropped player uploads nothing')
    assert(WailsSessionSecurityPrivate.screenshots.nextDue[1] == nil, 'and leaves no schedule behind')
  `,
  rejections: `
    admit(1)
    lease(120)
    advance(300)
    uploadResult = { ok = false, error = 'stale_player' }
    reply(1, { nonce = lastRequest(1).nonce, ok = true, jpeg = '${JPEG}' })
    for _, line in ipairs(logs) do assert(not line:find('rejected'), 'a stale player is expected and stays quiet') end
    advance(10500)
    uploadResult = { ok = false, error = 'invalid_image' }
    reply(1, { nonce = lastRequest(1).nonce, ok = true, jpeg = '${JPEG}' })
    local sawRejection = false
    for _, line in ipairs(logs) do if line:find('invalid_image') then sawRejection = true end end
    assert(sawRejection, 'any other rejection is logged')
  `,
  rateLimited: `
    admit(1)
    lease(45)
    advance(300)
    local request = lastRequest(1)
    rateBlocked = true
    reply(1, { nonce = request.nonce, ok = true, jpeg = '${JPEG}' })
    assert(#uploads == 0, 'the per-player rate limit applies before anything else')
  `,
};

function runServerScenario(name, block = serverBlock) {
  const prelude = serverPrelude.replace(serverBlock, () => block);
  return runLua(`${prelude}\n${serverScenarios[name]}`);
}

for (const name of Object.keys(serverScenarios)) {
  const result = runServerScenario(name);
  assert.ok(result.ok, `server scenario "${name}" failed: ${result.error}`);
}

// ---- 2. Client relay -------------------------------------------------------------------------------
const clientPrelude = `
local nuiMessages, callbacks, sends = {}, {}, {}
local sendOk = true
local Trusted = { type = type, string = string }
local secureControlHandlers = {}
local webrtcBrowserCapability = 'capability'
local function sendWebrtcNuiMessage(message) nuiMessages[#nuiMessages + 1] = message return true end
local function internalRegisterNUICallback(name, fn) callbacks[name] = fn end
local function secureSend(kind, payload, priority, lane, receipt, delivery)
  sends[#sends + 1] = { kind = kind, payload = payload, priority = priority, lane = lane, receipt = receipt, delivery = delivery }
  return sendOk
end
local NONCE = '0123456789abcdef0123456789abcdef'
local function result(data)
  local out
  callbacks.screenshot_result(data, function(value) out = value end)
  return out
end
${clientBlock}
`;

const clientScenarios = {
  request: `
    for _, bad in ipairs({ 'short', string.rep('A', 32), 12345, string.rep('0', 33) }) do
      local ok = secureControlHandlers.screenshot_request({ nonce = bad })
      assert(ok == false, 'a malformed nonce is refused')
    end
    assert(#nuiMessages == 0, 'and nothing reaches the page')
    assert(secureControlHandlers.screenshot_request({ nonce = NONCE }) == true, 'a valid request is accepted')
    assert(nuiMessages[1].type == 'capture_screenshot' and nuiMessages[1].data.nonce == NONCE, 'the page is asked')
  `,
  answer: `
    secureControlHandlers.screenshot_request({ nonce = NONCE })
    local out = result({ browserCapability = 'capability', nonce = NONCE, ok = true, jpeg = '${JPEG}' })
    assert(out.success == true, 'accepted')
    assert(#sends == 1 and sends[1].kind == 'screenshot', 'sent as a screenshot message')
    assert(sends[1].payload.nonce == NONCE and sends[1].payload.ok == true and sends[1].payload.jpeg == '${JPEG}', 'payload')
    assert(sends[1].priority == 'bulk' and sends[1].delivery == 'latent', 'bulk and latent, never ahead of a heartbeat')
    assert(sends[1].receipt == nil, 'no receipt')
    local again = result({ browserCapability = 'capability', nonce = NONCE, ok = true, jpeg = '${JPEG}' })
    assert(again.success == false and #sends == 1, 'one answer per request')
  `,
  unrequested: `
    local out = result({ browserCapability = 'capability', nonce = NONCE, ok = true, jpeg = '${JPEG}' })
    assert(out.success == false and #sends == 0, 'no request pending, nothing leaves')
    secureControlHandlers.screenshot_request({ nonce = NONCE })
    out = result({ browserCapability = 'forged', nonce = NONCE, ok = true, jpeg = '${JPEG}' })
    assert(out.success == false and #sends == 0, 'a wrong page capability is refused')
    out = result({ browserCapability = 'capability', nonce = string.rep('1', 32), ok = true, jpeg = '${JPEG}' })
    assert(out.success == false and #sends == 0, 'a nonce that was not asked for is refused')
    out = result('not a table')
    assert(out.success == false and #sends == 0, 'a malformed callback is refused')
  `,
  badPicture: `
    for _, jpeg in ipairs({ '${OVERSIZED}', 'not base64 at all!!', 'short', 12345 }) do
      secureControlHandlers.screenshot_request({ nonce = NONCE })
      local out = result({ browserCapability = 'capability', nonce = NONCE, ok = true, jpeg = jpeg })
      assert(out.success == false, 'a malformed picture is refused')
    end
    assert(#sends == 0, 'and never sent')
  `,
  failureReport: `
    secureControlHandlers.screenshot_request({ nonce = NONCE })
    result({ browserCapability = 'capability', nonce = NONCE, ok = false, reason = 'error' })
    assert(sends[1].payload.ok == false and sends[1].payload.reason == 'error' and sends[1].payload.jpeg == nil, 'error reported without a picture')
    secureControlHandlers.screenshot_request({ nonce = NONCE })
    result({ browserCapability = 'capability', nonce = NONCE, ok = false, reason = 'anything else', jpeg = '${JPEG}' })
    assert(sends[2].payload.reason == 'blank' and sends[2].payload.jpeg == nil, 'any other reason is a blank frame, never a picture')
  `,
  transportDown: `
    sendOk = false
    secureControlHandlers.screenshot_request({ nonce = NONCE })
    local out = result({ browserCapability = 'capability', nonce = NONCE, ok = true, jpeg = '${JPEG}' })
    assert(out.success == false and out.error == 'transport_unavailable', 'a refused send is reported')
  `,
};

function runClientScenario(name, block = clientBlock) {
  const prelude = clientPrelude.replace(clientBlock, () => block);
  return runLua(`${prelude}\n${clientScenarios[name]}`);
}

for (const name of Object.keys(clientScenarios)) {
  const result = runClientScenario(name);
  assert.ok(result.ok, `client scenario "${name}" failed: ${result.error}`);
}

// ---- 3. Mutations: every guard must be load-bearing -----------------------------------------------
const serverMutations = [
  ["nonce comparison", "or body.nonce ~= request.nonce", "", ["reply", "badPictures"]],
  ["epoch comparison", "or request.epoch ~= P.connectionEpochs[src]", "", ["staleConnection"]],
  ["one answer per request", "        S.pending[src] = nil -- one answer per request, whatever it says\n", "", ["reply"]],
  ["lease check on the upload", "if not S.leaseActive(now) or S.uploadsInFlight", "if S.uploadsInFlight", ["lateAnswer"]],
  ["upload cap", "or S.uploadsInFlight >= S.MAX_UPLOADS_IN_FLIGHT", "", ["uploadCap"]],
  ["admission check", "if type(P.admittedAt[src]) ~= 'number' then return false end", "", ["eligibility"]],
  ["transport readiness check", "if not watch or not watch.ready or watch.banning then return false end", "", ["eligibility"]],
  ["base64 alphabet check", "or jpeg:find('[^A-Za-z0-9+/=]') ~= nil", "", ["badPictures"]],
  ["picture size check", "or #jpeg > S.JPEG_BASE64_MAX", "", ["badPictures"]],
  ["lease upper bound", "or seconds > S.MAX_LEASE_SECONDS", "", ["leaseValidation"]],
  ["lease lower bound", "or seconds < S.MIN_LEASE_SECONDS", "", ["leaseValidation"]],
  ["lease integer check", "or seconds ~= math.floor(seconds)", "", ["leaseValidation"]],
  ["interval between requests", "S.nextDue[src] = now + S.INTERVAL_MS\n                else", "S.nextDue[src] = now\n                else", ["staggered"]],
  ["rate limit", "if not allowRequest(src, 'screenshot') or type(body) ~= 'table' then return end", "if type(body) ~= 'table' then return end", ["rateLimited"]],
  ["player drop cleanup", "        S.pending[src] = nil\n        S.nextDue[src] = nil\n        S.latest[src] = nil\n    end)", "    end)", ["droppedPlayer"]],
  ["in-game lease starts the capture", "if S.leaseUntil ~= nil or S.ingameUntil ~= nil then", "if S.leaseUntil ~= nil then", ["ingameLease"]],
  ["in-game picture kept", "if S.ingameUntil ~= nil then S.latest[src] = { jpeg = jpeg, at = now, epoch = request.epoch } end", "", ["ingameLease"]],
  ["in-game pictures dropped", "                    S.ingameUntil = nil\n                    S.latest = {}", "                    S.ingameUntil = nil", ["ingameLease"]],
  ["failure backoff", "(body.reason == 'error' and S.FAILURE_BACKOFF_MS or S.INTERVAL_MS)", "S.INTERVAL_MS", ["failureBackoff"]],
  ["unreachable license server", "if not ingress():wailsIsConnected() then return end", "", ["disconnected"]],
  ["stale player stays quiet", "result.error ~= 'stale_player'", "true", ["rejections"]],
];
for (const [label, from, to, scenarios] of serverMutations) {
  const mutated = mutate(serverBlock, from, to);
  const failed = scenarios.filter((name) => !runServerScenario(name, mutated).ok);
  assert.ok(failed.length > 0, `server mutation "${label}" must be caught by ${scenarios.join(", ")}`);
}

const clientMutations = [
  ["nonce shape check", "or #nonce ~= 32", "", ["request"]],
  ["pending nonce comparison", "or data.nonce ~= Trusted.screenshot.pendingNonce", "", ["unrequested"]],
  ["page capability check", "or data.browserCapability ~= webrtcBrowserCapability", "", ["unrequested"]],
  ["one answer per request", "        Trusted.screenshot.pendingNonce = nil\n\n        local payload", "        local payload", ["answer"]],
  ["base64 alphabet check", "or Trusted.string.find(data.jpeg, '[^A-Za-z0-9+/=]') ~= nil", "", ["badPicture"]],
  ["picture size check", "or #data.jpeg > JPEG_BASE64_MAX", "", ["badPicture"]],
  ["bulk priority", "'bulk', nil, nil, 'latent'", "'critical', nil, nil, 'latent'", ["answer"]],
  ["latent delivery", "'bulk', nil, nil, 'latent'", "'bulk', nil, nil", ["answer"]],
  ["failure carries no picture", "payload.reason = data.reason == 'error' and 'error' or 'blank'", "payload.reason = data.reason payload.jpeg = data.jpeg", ["failureReport"]],
];
for (const [label, from, to, scenarios] of clientMutations) {
  const mutated = mutate(clientBlock, from, to);
  const failed = scenarios.filter((name) => !runClientScenario(name, mutated).ok);
  assert.ok(failed.length > 0, `client mutation "${label}" must be caught by ${scenarios.join(", ")}`);
}

// ---- 4. Numbers and names that have to agree across files -----------------------------------------
const panelNumber = (name) => {
  const match = panelTypes.match(new RegExp(`export const ${name} = ([0-9_]+)( \\* ([0-9]+))?;`));
  assert.ok(match, `${name} missing in packages/types`);
  const base = Number(match[1].replaceAll("_", ""));
  return match[3] ? base * Number(match[3]) : base;
};
const maxJpegBytes = panelNumber("SCREENSHOT_MAX_JPEG_BYTES");
const maxBase64 = Math.ceil(maxJpegBytes / 3) * 4;
assert.equal(maxBase64, 54616, "the base64 limit every layer repeats");
assert.match(panelTypes, /SCREENSHOT_MAX_BASE64_CHARS = Math\.ceil\(SCREENSHOT_MAX_JPEG_BYTES \/ 3\) \* 4/);

assert.ok(serverBlock.includes(`JPEG_BASE64_MAX = ${maxBase64}`), "server.lua repeats the Panel's base64 limit");
assert.ok(clientBlock.includes(`JPEG_BASE64_MAX = ${maxBase64}`), "client.lua repeats the Panel's base64 limit");
assert.ok(uiJs.includes(`const SCREENSHOT_MAX_JPEG_BYTES = ${maxJpegBytes / 1024} * 1024;`), "ui.js repeats the Panel's JPEG limit");

const kindLimit = ingressJs.match(/screenshot: Object\.freeze\(\{ maxBytes: (\d+) \* 1024, burst: (\d+) \}\)/);
assert.ok(kindLimit, "ingress.js KIND_LIMITS must carry the screenshot kind");
assert.ok(
  Number(kindLimit[1]) * 1024 >= maxBase64 + 1024,
  "a maximum picture plus its envelope must fit the kind limit, or every full-size picture ends the session",
);
assert.ok(Number(kindLimit[1]) * 1024 <= 120 * 1024, "and the kind limit stays below the plaintext ceiling");
assert.ok(Number(kindLimit[2]) >= 2, "a late answer next to the next one must still fit the burst");
assert.ok(
  ingressJs.includes("message.t === 'screenshot'") && ingressJs.includes("error: 'screenshot_rate_exceeded'"),
  "exceeding the screenshot burst is dropped, never a session replacement",
);
assert.ok(
  serverLua.includes("logOnlyTransportFaults = {\n    detection_report_rate_exceeded = true,\n    screenshot_rate_exceeded = true,\n"),
  "server.lua must treat that drop as log-only",
);
assert.ok(
  /screenshot = \{ burst = (\d+), window = 10000 \}/.test(serverLua),
  "server.lua carries a per-player rate class for the kind",
);
assert.equal(
  Number(serverLua.match(/screenshot = \{ burst = (\d+), window = 10000 \}/)[1]),
  Number(kindLimit[2]),
  "server.lua and ingress.js allow the same burst",
);

assert.ok(
  ingressJs.includes("    'screenshot:lease',\n    'console:execute',"),
  "ingress.js must accept the lease push (a push type it does not list is ignored and screenshots never start)",
);
assert.match(ingressJs, /registerPrivateExport\('wailsSendPlayerScreenshot'/);
assert.match(ingressJs, /send\('playerScreenshot', JSON\.parse\(payloadJson\)\)/);
assert.match(serverBlock, /ingress\(\):wailsSendPlayerScreenshot\(/);
assert.match(serverBlock, /Wails\.internalEvent\('wails:push:screenshot:lease'\)/);
assert.match(serverBlock, /secureMessageHandlers\.screenshot = function/);
assert.match(clientBlock, /secureSend\('screenshot', payload, 'bulk', nil, nil, 'latent'\)/);
assert.match(clientBlock, /type = 'capture_screenshot'/);
assert.match(uiJs, /case 'capture_screenshot':\n\s+handleScreenshotRequest\(data\.nonce\);/);
assert.match(uiJs, /\/screenshot_result`/);

const intervalMs = panelNumber("SCREENSHOT_INTERVAL_MS");
const leaseSeconds = panelNumber("SCREENSHOT_LEASE_SECONDS");
const cooldownSeconds = panelNumber("SCREENSHOT_LEASE_PUSH_COOLDOWN_SECONDS");
const serverNumber = (name) => Number(serverBlock.match(new RegExp(`${name} = (\\d+)`))[1]);
assert.equal(serverNumber("INTERVAL_MS"), intervalMs, "the resource asks as often as the Panel says it does");
assert.ok(
  leaseSeconds >= serverNumber("MIN_LEASE_SECONDS") && leaseSeconds <= serverNumber("MAX_LEASE_SECONDS"),
  "the lease the Panel sends is one the resource accepts",
);
assert.ok(cooldownSeconds * 2 <= leaseSeconds, "a lost push is covered by the next renewal before the lease runs out");

const spacingMs = serverNumber("SPACING_MS");
const perMinute = 60_000 / spacingMs;
const budget = workRateLimits.match(/playerScreenshot: \{ capacity: (\d+), windowMs: 60_000 \}/);
assert.ok(budget, "the Panel must budget the playerScreenshot message");
assert.ok(
  Number(budget[1]) >= perMinute * 1.25,
  `the Panel budget (${budget[1]}/min) must clear the resource's ceiling (${perMinute}/min) with margin, or a busy server is closed for exceeding it`,
);
assert.ok(serverNumber("REPLY_TIMEOUT_MS") < intervalMs, "a request times out before the next one is due");

// The Panel only renews a lease for a version that has all of the above.
assert.match(panelTypes, /export const SCREENSHOT_MIN_VERSION = "\d+\.\d+\.\d+";/);

console.log("Player screenshot vectors (server scheduler, client relay, source relations): PASS");
