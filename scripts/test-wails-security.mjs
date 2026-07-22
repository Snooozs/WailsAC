#!/usr/bin/env node

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import luaparse from "luaparse";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");

const read = (relativePath) =>
  fs.readFileSync(path.join(ROOT, relativePath), "utf8");

const manifest = read("Wails/fxmanifest.lua");
const client = read("Wails/stuff/client/client.lua");
const server = read("Wails/stuff/server/server.lua");
const nodeTransport = read("Wails/stuff/server/ingress.js");
const browserTransport = read("Wails/web/secure-transport.js");

for (const [name, source] of [
  ["client.lua", client],
  ["server.lua", server],
]) {
  assert.doesNotThrow(
    () => luaparse.parse(source, { luaVersion: "5.3" }),
    `${name} must remain valid Lua syntax`,
  );
}

function blockBetween(source, start, end) {
  const startIndex = source.indexOf(start);
  assert.notEqual(startIndex, -1, `missing block start: ${start}`);
  const endIndex = source.indexOf(end, startIndex + start.length);
  assert.notEqual(endIndex, -1, `missing block end after ${start}: ${end}`);
  return source.slice(startIndex, endIndex);
}

assert.match(manifest, /version\s+['"]0\.2\.0['"]/, "resource version must be 0.2.0");
assert.match(manifest, /stuff\/server\/ingress\.js/);
assert.doesNotMatch(manifest, /stuff\/server\/transport\.js/);
assert.match(manifest, /web\/secure-transport\.js/);

// Regression contract for reverted commit 36fe0d5: an empty validator registry must never sit in
// front of the shared ban choke point again.
assert.doesNotMatch(server, /DetectionValidators|isDetectionCorroborated/);
const reportHandler = blockBetween(
  server,
  "local function handleSecureDetectionReport",
  "local secureMessageHandlers",
);
assert.match(reportHandler, /reportAndBanPlayer\(src, detectionType, reason\)/);
assert.doesNotMatch(server, /RegisterServerEvent\('wails:reportDetection'\)/);

// Tamper signals intentionally work before wails:init and are not optional detections.
for (const [eventName, nextEvent] of [
  ["wails:bootstrapCompromised", "wails:nativeTampered"],
  ["wails:nativeTampered", "wailsban"],
]) {
  const handler = blockBetween(server, `RegisterServerEvent('${eventName}')`, nextEvent);
  assert.doesNotMatch(handler, /sessionTokens|detectionConfig|allowRequest/);
  assert.match(handler, /reportAndBanPlayer\(/);
}

// Post-bootstrap wrappers and raw proxy shadows are restored and reported through the captured
// TriggerServerEvent reference, not through the public slot being inspected.
assert.match(client, /global-native-slot/);
assert.match(client, /trustedRawset\(globalEnvironment, name, trusted\)/);
assert.match(client, /native-shadow/);
assert.match(client, /trustedPcall\(trustedTriggerServerEvent, 'wails:nativeTampered'/);

// FiveM resolves GTA natives such as GetGameTimer through _G's metatable, so pairs(_G) does not
// enumerate them. Protected infrastructure may only call snapshot members that are guaranteed
// framework/stdlib entries; explicitly resolved game natives must sit behind a safe wrapper.
assert.match(client, /DYNAMIC_FUNCTION_SNAPSHOT_NAMES = \{ 'GetGameTimer' \}/);
assert.match(client, /local function readClientTimer\(\)/);
assert.doesNotMatch(client, /\bNative\.GetGameTimer\s*\(/);
const clientWithoutLineComments = client.replace(/--[^\r\n]*/g, "");
const allowedNativeMembers = new Set([
  "AddEventHandler", "CreateThread", "getmetatable", "ipairs", "json", "pcall",
  "RegisterNetEvent", "RegisterNUICallback", "SendNUIMessage", "setmetatable", "string",
  "tostring", "TriggerServerEvent", "type", "Wait",
]);
for (const match of clientWithoutLineComments.matchAll(/\bNative\.([A-Za-z_][A-Za-z0-9_]*)/g)) {
  assert.ok(allowedNativeMembers.has(match[1]), `unsafe or unreviewed Native snapshot member: ${match[1]}`);
}

// A frozen library entry is a proxy, not the original global table. Comparing _G.json directly
// against nativeSnapshot.json caused a deterministic false ban on the first watchdog tick.
assert.match(client, /local originalTableIdentities = \{\}/);
assert.match(client, /originalTableIdentities\[name\] = value/);
assert.match(client, /trustedRawget\(globalEnvironment, tableName\) ~= original/);
assert.match(client, /trustedRawget\(original, member\) ~= trustedValue/);
assert.match(client, /for member in trustedNext, proxy do/);
assert.doesNotMatch(client, /trustedRawget\(globalEnvironment, 'json'\) ~= nativeSnapshot\.json/);

// Transport v2 uses established AEAD/HKDF primitives, per-boot multi-length carrier lanes and a
// replay window. Message kinds remain inside ciphertext, so a TSE-name hook cannot distinguish a
// heartbeat ACK from a real detection report.
assert.match(nodeTransport, /aes-256-gcm/);
assert.match(nodeTransport, /hkdfSync/);
assert.match(nodeTransport, /LANE_LENGTHS = Object\.freeze\(\[32, 48, 64\]\)/);
assert.match(nodeTransport, /REPLAY_WINDOW_BITS = 64n/);
assert.match(browserTransport, /crypto\.subtle\.encrypt/);
assert.match(browserTransport, /critical.*normal.*bulk/s);
assert.match(server, /TRANSPORT_MAX_CONSECUTIVE_MISSES = 3/);
assert.match(server, /TRANSPORT_INIT_TIMEOUT_MS = 30000/);
assert.match(server, /if not state\.banning and not state\.ready then/);
assert.match(server, /Secure transport could not initialize/);
assert.match(server, /secure transport ready for/);
assert.match(server, /heartbeatVerified = false/);
assert.match(server, /secure transport heartbeat verified for/);
assert.match(server, /GetPlayerPing\(src\).*state\.heartbeatVerified/s);
assert.match(server, /Secure transport never completed a heartbeat roundtrip/);
assert.match(server, /sendSecureControl\(src, 'heartbeat_challenge'/);
assert.match(server, /Encrypted anticheat transport failed three consecutive challenges/);
assert.match(client, /Transport\.Send\('heartbeat_ack'/);
assert.match(client, /Transport\.Send\('detection_report'/);
assert.match(client, /secure_transport_browser_ready/);
assert.match(client, /postPendingTransportInit/);
assert.match(browserTransport, /nuiCallback\('secure_transport_browser_ready'/);
assert.match(browserTransport, /result\.success === false/);
assert.match(browserTransport, /await nuiCallback\('secure_transport_control'/);
assert.match(browserTransport, /await nuiCallback\('secure_transport_control'[\s\S]*commit\(active\.s2cReplay, sequence\)/);

// Repeated transport_ready frames are idempotent and cannot reset timeout counters. A first valid
// heartbeat is the point where a later liveness timeout becomes bannable rather than drop-only.
const readyHandler = blockBetween(server, "local function handleSecureTransportReady", "local function handleSecureHeartbeatAck");
assert.match(readyHandler, /if not wasReady then[\s\S]*state\.missesByLane = \{ 0, 0, 0 \}/);
assert.doesNotMatch(readyHandler.slice(0, readyHandler.indexOf("if not wasReady then")), /state\.missesByLane/);

const initFailureHandler = blockBetween(
  server,
  "RegisterNetEvent('wails:transportInitFailed')",
  'local function isKnownDetectionType',
);
assert.match(initFailureHandler, /DropPlayer\(/);
assert.doesNotMatch(initFailureHandler, /reportAndBanPlayer\(/);

// Only bootstrap and emergency tamper retain static events. Every ordinary C2S application path
// must use the encrypted dispatcher, with no legacy downgrade handler left registered.
assert.match(client, /local sessionToken = nil/);
for (const legacyEvent of [
  "wails:reportDetection",
  "wails:reportLiveState",
  "wails:webrtc:clientEvent",
  "wails:evidence:upload",
  "wails:reportNativeWatch",
  "wails:transport:challenge",
]) {
  assert.doesNotMatch(client, new RegExp(`TriggerServerEvent\\('${legacyEvent.replace(/[.*+?^${}()|[\\]\\]/g, "\\$&")}`));
  assert.doesNotMatch(server, new RegExp(`RegisterServerEvent\\('${legacyEvent.replace(/[.*+?^${}()|[\\]\\]/g, "\\$&")}`));
}
assert.match(client, /Native\.TriggerServerEvent\(data\.eventName, data\.frameJson\)/);
assert.match(server, /secureMessageHandlers\.evidence_upload/);
assert.match(server, /secureMessageHandlers\.live_state/);
assert.match(server, /secureMessageHandlers\.webrtc_client_event/);
assert.match(server, /secureMessageHandlers\.native_watch/);

// wails:init remains the only static server->client bootstrap event. Evidence, WebRTC, native
// watch and heartbeats all travel through authenticated encrypted S2C control frames.
const staticServerToClientEvents = [...server.matchAll(/TriggerClientEvent\('([^']+)'/g)].map((match) => match[1]);
assert.deepEqual(staticServerToClientEvents, ["wails:init"]);
const staticClientRegistrations = [...client.matchAll(/Native\.RegisterNetEvent\('([^']+)'/g)].map((match) => match[1]);
assert.deepEqual(staticClientRegistrations, ["wails:init"]);
for (const controlKind of [
  "heartbeat_challenge", "evidence_capture", "webrtc_start_stream", "webrtc_offer",
  "webrtc_ice_candidate", "webrtc_stop_stream", "native_watch_set_enabled",
]) {
  assert.match(server, new RegExp(`['"]${controlKind}['"]`));
  assert.match(client, new RegExp(`secureControlHandlers\\.${controlKind}`));
}

console.log("Wails security regression contracts: PASS");
