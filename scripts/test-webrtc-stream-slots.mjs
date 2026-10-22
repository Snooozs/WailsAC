#!/usr/bin/env node
// Each player may hold a few Multistream streams. A stream whose stop never arrived used to keep
// its slot for good (only the signalling and closing phases expire), so a handful of abandoned
// attempts made every further start fail with "active stream limit reached" and nothing but the
// dev log said so. A start at the limit now makes room by stopping the oldest stream that is old
// enough to be an orphan rather than a negotiation in progress. The shipped functions run in a
// real Lua VM (fengari).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { lua, lauxlib, lualib, to_luastring, to_jsstring } from "fengari";
import { installDevShim } from "./lph-dev-shim.mjs";

installDevShim(lauxlib);

const server = readFileSync(new URL("../Wails/stuff/server/server.lua", import.meta.url), "utf8").replace(/\r\n?/g, "\n");

function between(start, end) {
  const first = server.indexOf(start);
  assert.ok(first >= 0, `missing start marker: ${start}`);
  const last = server.indexOf(end, first + start.length);
  assert.ok(last > first, `missing end marker: ${end}`);
  return server.slice(first, last);
}

function field(name) {
  const match = server.match(new RegExp(`\\b${name} = (\\d+)`));
  assert.ok(match, `${name} must be a field of WailsSessionSecurityPrivate`);
  return match[1];
}

const timers = between(
  "function WailsSessionSecurityPrivate.timerDelta(",
  "function WailsSessionSecurityPrivate.timerReached(",
);
const streams = between(
  "function WailsSessionSecurityPrivate.validWebrtcStreamId(",
  "function WailsSessionSecurityPrivate.requireWebrtcStream(",
);
const purge = between(
  "function WailsSessionSecurityPrivate.purgeWebrtcQueueForStream(",
  "function WailsSessionSecurityPrivate.abortWebrtcStream(",
);

const script = String.raw`
WailsSessionSecurityPrivate = {
    timerModulus = 4294967296,
    timerHalfRange = 2147483648,
    webrtcClientSessions = {},
    webrtcMaxActiveStreams = ${field("webrtcMaxActiveStreams")},
    webrtcSignalingTtlMs = ${field("webrtcSignalingTtlMs")},
    webrtcClosingTtlMs = ${field("webrtcClosingTtlMs")},
    webrtcEvictMinAgeMs = ${field("webrtcEvictMinAgeMs")},
}
local P = WailsSessionSecurityPrivate
${timers}
${streams}
${purge}

local now = 1000
function GetGameTimer() return now end
local sent, disconnects, sendOk = {}, 0, true
function sendSecureControl(src, kind, data)
    sent[#sent + 1] = { src = src, kind = kind, streamId = data.streamId }
    return sendOk
end
function P.disconnectClientSession() disconnects = disconnects + 1 end
function logDev() end

local function id(n) return ('%08x-0000-4000-8000-%012x'):format(n, n) end
local LIMIT = P.webrtcMaxActiveStreams
local MIN_AGE = P.webrtcEvictMinAgeMs
local SRC = 7

local function reset()
    P.webrtcClientSessions = {}
    sent, disconnects, sendOk = {}, 0, true
end
local function register(n) return P.registerWebrtcStream(SRC, id(n)) end
local function has(n) return P.webrtcClientSessions[SRC].streams[id(n)] ~= nil end
local function count() return P.webrtcClientSessions[SRC].streamCount end

-- at the limit, young streams are negotiations in progress: reject, stop nothing
reset()
now = 1000
for n = 1, LIMIT do assert(register(n), 'stream ' .. n .. ' must register below the limit') end
now = now + MIN_AGE - 1
local rejected, reason = register(100)
assert(rejected == nil and reason == 'active stream limit reached', 'a young full set must reject the start')
assert(#sent == 0, 'rejecting must not stop anyone')
assert(count() == LIMIT and has(1), 'the full set is untouched')

-- one millisecond later the oldest is an orphan: it is stopped and the new stream takes its slot
now = now + 1
assert(register(100), 'a full set of aged streams must make room')
assert(#sent == 1 and sent[1].kind == 'webrtc_stop_stream' and sent[1].streamId == id(1),
    'exactly the oldest stream is told to stop')
assert(not has(1) and has(100), 'the oldest is gone, the new one registered')
assert(count() == LIMIT, 'the limit still holds after an eviction')
assert(disconnects == 0, 'making room must never kick the player')

-- the oldest by age wins, not the first in table order
reset()
now = 5000
register(2)
now = 5100
register(1)
now = 5200
register(3)
now = 5300
register(4)
now = 5000 + MIN_AGE + 150
assert(register(50), 'eviction at the limit')
assert(sent[1].streamId == id(2) and not has(2), 'the stream created first is the one evicted')
assert(has(1) and has(3) and has(4), 'younger streams survive')

-- only streams old enough are candidates: a mix of old and young evicts an old one
reset()
now = 10000
register(1)
register(2)
now = 10000 + MIN_AGE
register(3)
register(4)
register(60)
assert(sent[1].streamId == id(1) or sent[1].streamId == id(2), 'an aged stream is evicted')
assert(has(3) and has(4), 'streams younger than the threshold are never evicted')

-- a stop that cannot be sent keeps the old stream and rejects the start
reset()
now = 20000
for n = 1, LIMIT do register(n) end
now = now + MIN_AGE
sendOk = false
local failed, failedReason = register(70)
assert(failed == nil and failedReason == 'active stream limit reached', 'no stop delivered, no room made')
assert(has(1) and count() == LIMIT, 'the stream stays registered when its stop was not delivered')
assert(not P.webrtcClientSessions[SRC].cleanupFailed, 'a failed eviction is not a cleanup fault')

-- queued signalling of the evicted stream is dropped with it, other streams keep theirs
reset()
now = 30000
for n = 1, LIMIT do register(n) end
local state = P.webrtcClientSessions[SRC]
state.queue = { { streamId = id(1), payload = 'aaaa' }, { streamId = id(2), payload = 'bb' } }
state.queuedBytes = 6
now = now + MIN_AGE
register(80)
assert(#state.queue == 1 and state.queue[1].streamId == id(2), 'the evicted stream leaves nothing in the queue')
assert(state.queuedBytes == 2, 'queued bytes follow the queue')

-- an already registered stream is returned, never evicted for itself
reset()
now = 40000
for n = 1, LIMIT do register(n) end
now = now + MIN_AGE * 3
assert(register(2) and #sent == 0 and count() == LIMIT, 're-registering a known stream needs no room')

-- the timer wraps at 2^32; ages across the wrap are still real
reset()
now = 4294967000
for n = 1, LIMIT do register(n) end
now = (now + MIN_AGE + 400) % 4294967296
assert(register(90) and #sent == 1 and sent[1].streamId == id(1), 'aged streams are evicted across the timer wrap')

-- streams created before this field existed fall back to their last-seen time
reset()
now = 50000
for n = 1, LIMIT do register(n) end
for _, stream in pairs(P.webrtcClientSessions[SRC].streams) do stream.createdAt = nil end
now = now + MIN_AGE
assert(register(95), 'legacy entries without a creation time are still aged by last-seen')
return 'ok'
`;

const L = lauxlib.luaL_newstate();
lualib.luaL_openlibs(L);
const status = lauxlib.luaL_dostring(L, to_luastring(script));
if (status !== lua.LUA_OK) {
  console.error(to_jsstring(lua.lua_tostring(L, -1)));
  process.exit(1);
}
assert.equal(to_jsstring(lua.lua_tostring(L, -1)), "ok");
lua.lua_close(L);

// Mutation guards on the source.
assert.match(
  streams,
  /state\.streamCount >= WailsSessionSecurityPrivate\.webrtcMaxActiveStreams\s+and not WailsSessionSecurityPrivate\.evictStaleWebrtcStream\(src, state, now\)/,
  "the limit must try to make room before rejecting",
);
assert.match(streams, /stream = \{ lastSeenAt = now, createdAt = now, phase = 'signaling' \}/);
assert.match(streams, /age >= WailsSessionSecurityPrivate\.webrtcEvictMinAgeMs/);
assert.ok(Number(field("webrtcEvictMinAgeMs")) >= 15000, "a negotiation takes seconds; only orphans may be evicted");
console.log("webrtc stream slot tests passed");
