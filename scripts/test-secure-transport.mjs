#!/usr/bin/env node

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const require = createRequire(import.meta.url);
const transportFile = process.argv[2]
  ? path.resolve(ROOT, process.argv[2])
  : path.join(ROOT, "Wails/stuff/server/ingress.js");
// secure-transport.js was merged into ui.js 2026-07-22 - the browser runtime under test now lives
// inside ui.js instead of its own file (see ui.js's own top-of-file marker comments for why).
const browserTransportFile = process.argv[3]
  ? path.resolve(ROOT, process.argv[3])
  : transportFile.startsWith(path.join(ROOT, "dist"))
    ? path.join(ROOT, "dist/Wails/web/ui.js")
    : path.join(ROOT, "Wails/web/ui.js");

const SECURE_TRANSPORT_START = "// === WAILS SECURE TRANSPORT (browser) START ===";
const SECURE_TRANSPORT_END = "// === WAILS SECURE TRANSPORT (browser) END ===";

/** Slices out just the secure-transport IIFE from ui.js so it can be sandbox-executed without
 *  ui.js's DOM/WebGL/MediaRecorder/RTCPeerConnection code, which this minimal fake-browser
 *  harness doesn't (and shouldn't need to) provide. Only works against unobfuscated source - the
 *  marker comments this relies on do not survive js-confuser's minify step, so this intentionally
 *  throws a clear error rather than silently testing the wrong (or no) code if pointed at an
 *  obfuscated dist build. */
function extractSecureTransportBlock(source, filePath) {
  const startIndex = source.indexOf(SECURE_TRANSPORT_START);
  const endIndex = source.indexOf(SECURE_TRANSPORT_END);
  if (startIndex === -1 || endIndex === -1) {
    throw new Error(
      `Could not find the secure-transport markers in ${filePath}. If this is an obfuscated ` +
      `dist build, the comments this extraction relies on do not survive js-confuser's minify ` +
      `step - only unobfuscated source can be tested this way.`,
    );
  }
  return source.slice(startIndex, endIndex);
}

function loadTransportCore(bindings = {}) {
  const source = fs.readFileSync(transportFile, "utf8");
  const cjsModule = { exports: {} };
  const execute = new Function("require", "module", "exports", "global", "onNet", "emit", "emitNet", source);
  const processListenersBefore = {
    unhandledRejection: new Set(process.listeners("unhandledRejection")),
    uncaughtException: new Set(process.listeners("uncaughtException")),
  };
  try {
    execute(
      bindings.require || require,
      cjsModule,
      bindings.exports || (() => {}),
      bindings.global || { WebSocket: function TestWebSocket() {} },
      bindings.onNet,
      bindings.emit,
      bindings.emitNet,
    );
  } finally {
    // ingress.js intentionally installs process-level fail-closed handlers in FXServer. They must
    // not swallow assertion failures from this test process (and repeated module loads must not
    // accumulate listeners), so retain only listeners that predated this isolated load.
    for (const eventName of ["unhandledRejection", "uncaughtException"]) {
      for (const listener of process.listeners(eventName)) {
        if (!processListenersBefore[eventName].has(listener)) {
          process.removeListener(eventName, listener);
        }
      }
    }
  }
  return cjsModule.exports;
}

const transport = loadTransportCore();

// Deterministic entropy shows that batching changes only the number of CSPRNG calls. Each key
// must cover its exact, non-overlapping 32-byte range, and all temporary/retired session bytes
// must still be wiped without touching another player's batch.
const entropyCalls = [];
let entropyCallId = 0;
const keyBatchExports = new Map();
const keyBatchTransport = loadTransportCore({
  require: (name) => name === "node:crypto" ? {
    ...crypto,
    randomBytes(size) {
      const bytes = Buffer.alloc(size);
      const callId = ++entropyCallId;
      for (let index = 0; index < size; index += 1) {
        bytes[index] = (callId * 37 + index * 17 + (index >>> 8)) & 255;
      }
      entropyCalls.push({ size, bytes, expected: Buffer.from(bytes) });
      return bytes;
    },
  } : require(name),
  exports: (name, callback) => keyBatchExports.set(name, callback),
  global: {
    GetCurrentResourceName: () => "Wails",
    GetInvokingResource: () => "Wails",
  },
});
entropyCalls.length = 0;
const batchSession = keyBatchTransport.newSession(201);
assert.deepEqual(entropyCalls.map(({ size }) => size), [32, 16, 6, 6, 4, 4, 4, 320 * 32]);
const initialEntropy = entropyCalls.at(-1);
assert.equal(batchSession.heartbeatKeyBatch.length, 320);
for (const [index, key] of batchSession.heartbeatKeyBatch.entries()) {
  assert.equal(key.length, 32);
  assert.equal(key.buffer, initialEntropy.bytes.buffer);
  assert.equal(key.byteOffset, initialEntropy.bytes.byteOffset + index * 32);
  assert.deepEqual(key, initialEntropy.expected.subarray(index * 32, (index + 1) * 32));
}
const initialBatchJson = keyBatchExports.get("wailsHeartbeatKeyBatch")(201);
assert.equal(keyBatchExports.get("wailsHeartbeatKeyBatch")(201), initialBatchJson);
assert.equal(entropyCalls.length, 8, "repeated init must retain the existing keys without new entropy");
const secondBatchSession = keyBatchTransport.newSession(202);
const secondEntropy = entropyCalls.at(-1);
assert.notEqual(secondEntropy.bytes.buffer, initialEntropy.bytes.buffer);
for (let refill = 0; refill < 2; refill += 1) {
  const callsBefore = entropyCalls.length;
  const refillKeys = JSON.parse(keyBatchExports.get("wailsHeartbeatKeyRefill")(201));
  assert.equal(entropyCalls.length, callsBefore + 1);
  const fresh = entropyCalls.at(-1);
  assert.equal(fresh.size, 320 * 32);
  assert.equal(refillKeys.length, 320);
  assert.deepEqual(Buffer.concat(refillKeys.map((key) => Buffer.from(key, "hex"))), fresh.expected);
  assert.notEqual(fresh.bytes.buffer, entropyCalls.at(-2).bytes.buffer);
  assert.ok(fresh.bytes.every((byte) => byte === 0), "serialized refill material must be fully wiped");
  assert.deepEqual(initialEntropy.bytes, initialEntropy.expected);
  assert.equal(keyBatchExports.get("wailsHeartbeatKeyBatch")(201), initialBatchJson);
}
assert.equal(keyBatchTransport.destroySession(201), true);
assert.ok(initialEntropy.bytes.every((byte) => byte === 0), "destroy must wipe the complete initial batch");
assert.ok(batchSession.heartbeatKeyBatch.every((key) => key.every((byte) => byte === 0)));
assert.deepEqual(secondEntropy.bytes, secondEntropy.expected, "another player's keys must survive");
assert.equal(keyBatchTransport.destroySession(202), true);
assert.ok(secondBatchSession.heartbeatKeyBatch.every((key) => key.every((byte) => byte === 0)));

const baseRuntimeSettings = {
  EnableBans: true,
  BanIpAddress: false,
  LogConnectionsToConsole: true,
  LogOnConnect: true,
  LogOnDisconnect: true,
  AntiVPN: false,
  AntiXSSInjections: true,
  AntiConnectionDupe: true,
  RequireDiscord: false,
  RequireAlphanumericName: false,
  EnableAntiBackdoors: true,
  StopServerWhenDetected: false,
  BanDuration: 0,
  BanMessage: "You have been banned from this server.",
  CommandPrefix: "!",
  IgnoredScripts: [],
};
assert.equal(transport.validRuntimeSettings(baseRuntimeSettings), true);
assert.equal(
  transport.validRuntimeSettings({
    ...baseRuntimeSettings,
    SecurityCoverageAcknowledgedFingerprint: "",
  }),
  false,
);
assert.equal(
  transport.validRuntimeSettings({
    ...baseRuntimeSettings,
    SecurityCoverageAcknowledgedFingerprint: "a".repeat(64),
    DisableBypassesForAdmins: false,
  }),
  false,
);
assert.equal(
  transport.validRuntimeSettings({
    ...baseRuntimeSettings,
    SecurityCoverageAcknowledgedFingerprint: "malformed",
  }),
  false,
);
assert.equal(
  transport.validRuntimeSettings({ ...baseRuntimeSettings, UnexpectedSetting: true }),
  false,
);
const session = transport.newSession(42);
const config = transport.publicSessionConfig(session);

assert.equal(config.protocolVersion, 2);
assert.deepEqual(config.c2sLanes.map((value) => value.length), [32, 48, 64]);
assert.deepEqual(config.s2cLanes.map((value) => value.length), [32, 48, 64]);
assert.ok([...config.c2sLanes, ...config.s2cLanes].every((value) => value.length <= 64));

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const secret = Buffer.from(config.secretBase64, "base64");
const baseKey = await crypto.webcrypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveKey"]);

async function derive(direction, usages) {
  return crypto.webcrypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: Buffer.from(config.sessionId, "hex"),
      info: encoder.encode(`wails-transport-v2:${direction}`),
    },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    usages,
  );
}

const c2sKey = await derive("c2s", ["encrypt"]);
const s2cKey = await derive("s2c", ["decrypt"]);
let nextClientSequence = BigInt(config.c2sStartSequence);

function ivFor(prefixBase64, sequence) {
  const iv = Buffer.alloc(12);
  Buffer.from(prefixBase64, "base64").copy(iv, 0);
  iv.writeBigUInt64BE(sequence, 4);
  return iv;
}

async function clientFrame(kind, body, laneIndex) {
  const sequence = nextClientSequence;
  nextClientSequence += 1n;
  const iv = ivFor(config.c2sIvPrefixBase64, sequence);
  const aad = encoder.encode(`2|${config.sessionId}|${config.epoch}|${sequence}|${laneIndex}`);
  const plaintext = encoder.encode(JSON.stringify({ t: kind, b: body, p: "padding" }));
  const ciphertext = Buffer.from(await crypto.webcrypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: aad, tagLength: 128 },
    c2sKey,
    plaintext,
  ));
  return JSON.stringify({
    v: 2,
    sid: config.sessionId,
    e: config.epoch,
    q: sequence.toString(),
    l: laneIndex,
    i: iv.toString("base64"),
    c: ciphertext.toString("base64"),
  });
}

const validFrame = await clientFrame("detection_report", { detectionType: "Teleport", reason: "test" }, 1);
const valid = transport.decryptClientFrame(42, 1, validFrame);
assert.equal(valid.ok, true);
assert.equal(valid.kind, "detection_report");
assert.equal(valid.body.reason, "test");
assert.equal(valid.meta.lane, 2);

const nativeInvariant = transport.decryptClientFrame(
  42,
  2,
  await clientFrame(
    "native_invariant",
    { rule: "vehicle-state-equality", classification: "telemetry-only" },
    2,
  ),
);
assert.equal(nativeInvariant.ok, true);
assert.equal(nativeInvariant.kind, "native_invariant");
assert.equal(nativeInvariant.body.classification, "telemetry-only");

const replay = transport.decryptClientFrame(42, 1, validFrame);
assert.equal(replay.ok, false);
assert.equal(replay.error, "replay");

const tamperedObject = JSON.parse(await clientFrame("heartbeat_ack", { nonce: "n" }, 2));
const tamperedBytes = Buffer.from(tamperedObject.c, "base64");
tamperedBytes[0] ^= 0x80;
tamperedObject.c = tamperedBytes.toString("base64");
const tampered = transport.decryptClientFrame(42, 2, JSON.stringify(tamperedObject));
assert.equal(tampered.ok, false);
assert.equal(tampered.error, "auth_failed");
assert.equal(tampered.authenticated, false);

let rateLimitedEvidence;
for (let index = 0; index < 5; index += 1) {
  rateLimitedEvidence = transport.decryptClientFrame(
    42,
    0,
    await clientFrame(
      "evidence_upload",
      { captureId: "1-2-3", phase: "chunk", index, data: "YQ==" },
      0,
    ),
  );
  if (index < 4) assert.equal(rateLimitedEvidence.ok, true);
}
assert.equal(rateLimitedEvidence.ok, false);
assert.equal(rateLimitedEvidence.error, "message_kind_rate_exceeded");
assert.equal(
  rateLimitedEvidence.authenticated,
  false,
  "a valid but over-budget peer is reconnect-only evidence",
);

assert.equal(transport.setEvidenceWindow(42, "1-2-3", true), true);
for (let index = 0; index < 5; index += 1) {
  const withinCaptureWindow = transport.decryptClientFrame(
    42,
    0,
    await clientFrame(
      "evidence_upload",
      { captureId: "1-2-3", phase: "chunk", index, data: "YQ==" },
      0,
    ),
  );
  assert.equal(withinCaptureWindow.ok, true);
}
assert.equal(transport.setEvidenceWindow(42, "9-9-9", false), false);
assert.equal(session.evidenceWindow.captureId, "1-2-3");
assert.equal(transport.setEvidenceWindow(42, "1-2-3", false), true);
assert.equal(session.evidenceWindow, null);

// A finding that keeps firing is re-sent after every ACK, so a player the first report does not
// remove (bypass group, test box) crosses the budget with valid frames. That must drop the extra
// frames and keep the session; the same limit on other kinds stays a reconnect.
session.kindWindows.delete("detection_report");
let overBudgetReport;
for (let index = 0; index < 13; index += 1) {
  overBudgetReport = transport.decryptClientFrame(
    42,
    1,
    await clientFrame(
      "detection_report",
      { detectionType: "NoClip", reason: "Player tried to use noclip (V1)" },
      1,
    ),
  );
  if (index < 12) assert.equal(overBudgetReport.ok, true, `report ${index + 1} is inside the budget`);
}
assert.equal(overBudgetReport.ok, false);
assert.equal(overBudgetReport.error, "detection_report_rate_exceeded");
assert.equal(overBudgetReport.authenticated, false);
assert.notEqual(overBudgetReport.error, "message_kind_rate_exceeded",
  "an over-budget detection report is logged by server.lua, it does not replace the session");
session.kindWindows.delete("detection_report");
const afterDroppedReport = transport.decryptClientFrame(
  42,
  1,
  await clientFrame("detection_report", { detectionType: "NoClip", reason: "after" }, 1),
);
assert.equal(afterDroppedReport.ok, true, "the session keeps working after a dropped report");

// The holder mirror is a comfort channel: a burst over its budget loses records, never the session.
session.kindWindows.delete("installed_holder");
let overBudgetHolder;
for (let index = 0; index < 41; index += 1) {
  overBudgetHolder = transport.decryptClientFrame(
    42,
    1,
    await clientFrame("installed_holder", { resource: "esx_ambulancejob", group: "invincible", active: true }, 1),
  );
  if (index < 40) assert.equal(overBudgetHolder.ok, true, `holder record ${index + 1} is inside the budget`);
}
assert.equal(overBudgetHolder.ok, false);
assert.equal(overBudgetHolder.error, "installed_holder_rate_exceeded");
assert.equal(overBudgetHolder.authenticated, false);
session.kindWindows.delete("installed_holder");

const forgedKind = transport.decryptClientFrame(
  42,
  1,
  await clientFrame("forged_kind", {}, 1),
);
assert.equal(forgedKind.ok, false);
assert.equal(forgedKind.error, "unsupported_message_type");
assert.equal(forgedKind.authenticated, true);

const oversizedAuthenticatedPlaintext = transport.decryptClientFrame(
  42,
  1,
  await clientFrame("webrtc_client_event", { blob: "x".repeat(121 * 1024) }, 1),
);
assert.equal(oversizedAuthenticatedPlaintext.ok, false);
assert.equal(oversizedAuthenticatedPlaintext.error, "plaintext_too_large");
assert.equal(oversizedAuthenticatedPlaintext.authenticated, true);

const oversizedCiphertextObject = JSON.parse(
  await clientFrame("detection_report", { detectionType: "test", reason: "test" }, 1),
);
oversizedCiphertextObject.c = Buffer.alloc(128 * 1024 + 1).toString("base64");
const oversizedCiphertext = transport.decryptClientFrame(
  42,
  1,
  JSON.stringify(oversizedCiphertextObject),
);
assert.equal(oversizedCiphertext.ok, false);
assert.equal(oversizedCiphertext.error, "invalid_ciphertext");
assert.equal(oversizedCiphertext.authenticated, false);

const serverFrameJson = transport.encryptServerFrame(session, "heartbeat_challenge", { nonce: "server-nonce" }, 0);
const serverFrame = JSON.parse(serverFrameJson);
const serverIv = Buffer.from(serverFrame.i, "base64");
const serverAad = encoder.encode(`2|${config.sessionId}|${config.epoch}|${serverFrame.q}|0`);
const serverPlaintext = await crypto.webcrypto.subtle.decrypt(
  { name: "AES-GCM", iv: serverIv, additionalData: serverAad, tagLength: 128 },
  s2cKey,
  Buffer.from(serverFrame.c, "base64"),
);
const serverMessage = JSON.parse(decoder.decode(serverPlaintext));
assert.equal(serverMessage.t, "heartbeat_challenge");
assert.equal(serverMessage.b.nonce, "server-nonce");
// Independently re-encrypt the exact produced plaintext with WebCrypto. This compares every
// ciphertext/tag byte, including padded, unpadded, Unicode and multi-block messages on all lanes.
const s2cEncryptKey = await crypto.webcrypto.subtle.importKey("raw", session.s2cKey, "AES-GCM", false, ["encrypt"]);
for (const body of [{ nonce: "a" }, { text: "Grüße\\n🙂" }, { text: "x".repeat(4096) }]) {
  for (let lane = 0; lane < 3; lane += 1) {
    const frame = JSON.parse(transport.encryptServerFrame(session, "heartbeat_challenge", body, lane));
    const iv = Buffer.from(frame.i, "base64");
    const aad = encoder.encode(`2|${config.sessionId}|${config.epoch}|${frame.q}|${lane}`);
    const options = { name: "AES-GCM", iv, additionalData: aad, tagLength: 128 };
    const actual = Buffer.from(frame.c, "base64");
    const plaintext = await crypto.webcrypto.subtle.decrypt(options, s2cKey, actual);
    assert.deepEqual(JSON.parse(decoder.decode(plaintext)).b, body);
    const expected = await crypto.webcrypto.subtle.encrypt(options, s2cEncryptKey, plaintext);
    assert.deepEqual(actual, Buffer.from(expected));
  }
}
assert.equal(
  transport.encryptServerFrame(
    session,
    "webrtc_offer",
    { blob: "x".repeat(121 * 1024) },
    0,
  ),
  null,
  "S2C plaintext must fail closed before it can exceed the browser ciphertext cap",
);

const replayWindow = { max: 100n, bitmap: 1n };
assert.equal(transport.canAcceptSequence(replayWindow, 100n), false);
assert.equal(transport.canAcceptSequence(replayWindow, 99n), true);
transport.commitSequence(replayWindow, 99n);
assert.equal(transport.canAcceptSequence(replayWindow, 99n), false);

const firstEvidenceSession = transport.newSession(43);
assert.equal(transport.setEvidenceWindow(43, "10-20-30", true), true);
assert.equal(firstEvidenceSession.evidenceWindow.captureId, "10-20-30");
transport.destroySession(43);
const reusedSourceSession = transport.newSession(43);
assert.equal(transport.setEvidenceWindow(43, "40-50-60", true), true);
assert.equal(
  transport.setEvidenceWindow(43, "10-20-30", false),
  false,
  "a timeout from an old source/session must not close the replacement capture",
);
assert.equal(reusedSourceSession.evidenceWindow.captureId, "40-50-60");
assert.equal(transport.setEvidenceWindow(43, "40-50-60", false), true);

// Simulated CFX runtime: proves the synchronous exports are registered, the dynamic carrier
// handler binds the authoritative global.source, and S2C control emits on the configured lane.
const cfxExports = new Map();
const netHandlers = new Map();
const localEvents = [];
const outboundEvents = [];
let invokingResource = "Wails";
const cfxGlobal = {
  source: 77,
  WebSocket: function TestWebSocket() {},
  GetCurrentResourceName: () => "Wails",
  GetInvokingResource: () => invokingResource,
};
const cfxModule = loadTransportCore({
  exports: (name, fn) => cfxExports.set(name, fn),
  global: cfxGlobal,
  onNet: (name, fn) => netHandlers.set(name, fn),
  emit: (name, ...args) => localEvents.push([name, ...args]),
  emitNet: (name, ...args) => outboundEvents.push([name, ...args]),
});

assert.ok(cfxExports.has("wailsTransportCreateSession"));
assert.ok(cfxExports.has("wailsTransportSendControl"));
assert.ok(cfxExports.has("wailsTransportSetEvidenceWindow"));
assert.ok(cfxExports.has("wailsInternalCapability"));
// Session/heartbeat-key issuance is gated on this boot's integrity report having come back
// VERIFIED (see the resource-interlock's key-coupling note in ingress.js) - real production only
// ever reaches wailsTransportCreateSession after that, but this suite tests the transport layer
// standalone, so it drives the same closure variable directly instead of mocking a full socket.
cfxModule.setIntegrityVerifiedForTests();
const internalEventCapability = cfxExports.get("wailsInternalCapability")();
const cfxConfig = JSON.parse(cfxExports.get("wailsTransportCreateSession")(77));
assert.ok(netHandlers.has(cfxConfig.c2sLanes[0]));
invokingResource = "UntrustedResource";
assert.equal(cfxExports.get("wailsTransportCreateSession")(77), null);
invokingResource = "Wails";
assert.equal(
  cfxExports.get("wailsTransportSetEvidenceWindow")(77, "70-80-90", true),
  true,
);
assert.equal(
  cfxExports.get("wailsTransportSetEvidenceWindow")(77, "70-80-91", false),
  false,
);
assert.equal(
  cfxExports.get("wailsTransportSetEvidenceWindow")(77, "70-80-90", false),
  true,
);

async function makeFrameForConfig(targetConfig, kind, body, laneIndex) {
  const raw = Buffer.from(targetConfig.secretBase64, "base64");
  const hkdf = await crypto.webcrypto.subtle.importKey("raw", raw, "HKDF", false, ["deriveKey"]);
  const key = await crypto.webcrypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: Buffer.from(targetConfig.sessionId, "hex"),
      info: encoder.encode("wails-transport-v2:c2s"),
    },
    hkdf,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt"],
  );
  const sequence = BigInt(targetConfig.c2sStartSequence);
  const iv = ivFor(targetConfig.c2sIvPrefixBase64, sequence);
  const aad = encoder.encode(`2|${targetConfig.sessionId}|${targetConfig.epoch}|${sequence}|${laneIndex}`);
  const ciphertext = Buffer.from(await crypto.webcrypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: aad, tagLength: 128 },
    key,
    encoder.encode(JSON.stringify({ t: kind, b: body, p: "" })),
  ));
  return JSON.stringify({
    v: 2,
    sid: targetConfig.sessionId,
    e: targetConfig.epoch,
    q: sequence.toString(),
    l: laneIndex,
    i: iv.toString("base64"),
    c: ciphertext.toString("base64"),
  });
}

netHandlers.get(cfxConfig.c2sLanes[0])(
  await makeFrameForConfig(cfxConfig, "transport_ready", { clientTimer: 1 }, 0),
);
assert.equal(localEvents[0][0], `wails:transport:v2:message:${internalEventCapability}`);
assert.equal(localEvents[0][1], internalEventCapability);
assert.equal(localEvents[0][2], 77);
assert.equal(localEvents[0][3], "transport_ready");

// Every message kind the client sends must pass the real ingress.js transport. A kind that is missing
// from KIND_LIMITS is `unsupported_message_type` and replaces the session, so a new client message
// ends every join in "Secure client transport failed". This is the real decrypt path, not a mock.
// The frame helper always encrypts the session start sequence, so the acknowledgement goes through
// a session of its own.
const ackConfig = JSON.parse(cfxExports.get("wailsTransportCreateSession")(78));
cfxGlobal.source = 78;
netHandlers.get(ackConfig.c2sLanes[0])(
  await makeFrameForConfig(ackConfig, "routing_secret_ack", { secret: "0123456789abcdef0123456789abcdef" }, 0),
);
assert.equal(localEvents.length, 2, "the routing secret acknowledgement must reach the Lua side");
assert.equal(localEvents[1][2], 78);
assert.equal(localEvents[1][3], "routing_secret_ack");
assert.deepEqual(JSON.parse(localEvents[1][4]), { secret: "0123456789abcdef0123456789abcdef" });
cfxGlobal.source = 77;

// And statically, for every kind: what client.lua sends must be a kind ingress.js accepts.
{
  const clientSource = fs.readFileSync(new URL("../Wails/stuff/client/client.lua", import.meta.url), "utf8");
  const ingressSource = fs.readFileSync(new URL("../Wails/stuff/server/ingress.js", import.meta.url), "utf8");
  const limitsBlock = ingressSource.slice(
    ingressSource.indexOf("const KIND_LIMITS = Object.freeze({"),
    ingressSource.indexOf("const MAX_UINT64"),
  );
  const accepted = new Set([...limitsBlock.matchAll(/^ {8}([a-z_]+): Object\.freeze/gm)].map((match) => match[1]));
  const sent = new Set([...clientSource.matchAll(/secureSend\('([a-z_]+)'/g)].map((match) => match[1]));
  const missing = [...sent].filter((kind) => !accepted.has(kind)).sort();
  assert.deepEqual(missing, [], `client.lua sends kinds that ingress.js rejects: ${missing.join(", ")}`);
  // The vehicle lock trigger sent such a kind (vehicle_lock_request) and was removed on 2026-10-09; the
  // server handler is dormant, so the client must not grow the trigger back without the kind below.
  assert.ok(!sent.has("vehicle_lock_request") || accepted.has("vehicle_lock_request"));
  assert.doesNotMatch(clientSource, /RegisterCommand\('wailsvehiclelock'/, "no command that disconnects its user");
}

assert.equal(
  cfxExports.get("wailsTransportSendControl")(77, "heartbeat_challenge", JSON.stringify({ nonce: "x" }), 2),
  true,
);
assert.equal(outboundEvents[0][0], cfxConfig.s2cLanes[1]);
assert.equal(outboundEvents[0][1], 77);

// Execute the real browser runtime (source or obfuscated dist, matching the server file under
// test) inside a minimal NUI harness. This catches queue/init/serialization regressions that a
// hand-built WebCrypto vector alone cannot see.
const browserSession = transport.newSession(91);
const browserConfig = transport.publicSessionConfig(browserSession);
const messageListeners = [];
const browserEventListeners = new Map();
const nuiCalls = [];
const nuiResponses = new Map();
const browserContext = vm.createContext({
  console,
  crypto: crypto.webcrypto,
  TextEncoder,
  TextDecoder,
  Uint8Array,
  DataView,
  BigInt,
  JSON,
  Math,
  Date,
  Promise,
  CustomEvent: class CustomEvent {
    constructor(type, options = {}) {
      this.type = type;
      this.detail = options.detail;
    }
  },
  setTimeout,
  clearTimeout,
  btoa: (value) => Buffer.from(value, "binary").toString("base64"),
  atob: (value) => Buffer.from(value, "base64").toString("binary"),
  GetParentResourceName: () => "Wails",
  fetch: async (url, options) => {
    const name = String(url).split("/").pop();
    const body = JSON.parse(options.body);
    nuiCalls.push({ name, body });
    const queuedResponses = nuiResponses.get(name);
    const result = queuedResponses && queuedResponses.length
      ? queuedResponses.shift()
      : { success: true };
    return { ok: true, status: 200, json: async () => result };
  },
  window: {
    addEventListener: (type, listener) => {
      if (type === "message") {
        messageListeners.push(listener);
        return;
      }
      const listeners = browserEventListeners.get(type) || [];
      listeners.push(listener);
      browserEventListeners.set(type, listeners);
    },
    dispatchEvent: (event) => {
      for (const listener of browserEventListeners.get(event.type) || []) listener(event);
      return true;
    },
  },
});
const browserTransportSource = extractSecureTransportBlock(
  fs.readFileSync(browserTransportFile, "utf8"),
  browserTransportFile,
);
vm.runInContext(browserTransportSource, browserContext, {
  filename: browserTransportFile,
});
assert.equal(messageListeners.length, 1);
assert.ok(nuiCalls.some((call) => call.name === "secure_transport_browser_ready"));
const browserCapability = nuiCalls.find(
  (call) => call.name === "secure_transport_browser_ready",
).body.browserCapability;
assert.match(browserCapability, /^[a-f0-9]{64}$/);
const postNuiMessage = (data) => messageListeners[0]({ data });
async function waitForNuiCall(name, startIndex = 0) {
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    const found = nuiCalls.slice(startIndex).find((call) => call.name === name);
    if (found) return found;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`NUI callback timed out: ${name}`);
}

// On content-heavy servers CEF can receive Lua's first secure send before its init message. The
// bounded priority queue must retain that item without reporting not_initialized, then encrypt it
// as soon as the matching WebCrypto session has completed initialization.
const callsBeforePreInitSend = nuiCalls.length;
postNuiMessage({
  type: "secure_transport_send",
  browserCapability,
  data: {
    sessionId: browserConfig.sessionId,
    epoch: browserConfig.epoch,
    messageType: "live_state",
    payload: { phase: "pre-init" },
    priority: "normal",
    lane: 1,
  },
});
await new Promise((resolve) => setTimeout(resolve, 25));
assert.equal(
  nuiCalls.slice(callsBeforePreInitSend).some((call) => call.name === "secure_transport_packet"),
  false,
);
assert.equal(
  nuiCalls.slice(callsBeforePreInitSend).some((call) => call.name === "secure_transport_status"),
  false,
  "a pre-init send must wait for WebCrypto instead of reporting send_failed(not_initialized)",
);

postNuiMessage({
  type: "secure_transport_init",
  browserCapability,
  data: { configJson: JSON.stringify(browserConfig) },
});
const readyCall = await waitForNuiCall("secure_transport_ready");
assert.equal(readyCall.body.sessionId, browserConfig.sessionId);
const preInitPacket = await waitForNuiCall("secure_transport_packet", callsBeforePreInitSend);
const preInitDecrypted = transport.decryptClientFrame(91, 0, preInitPacket.body.frameJson);
assert.equal(preInitDecrypted.ok, true);
assert.equal(preInitDecrypted.kind, "live_state");
assert.equal(preInitDecrypted.body.phase, "pre-init");

const callsBeforePacket = nuiCalls.length;
postNuiMessage({
  type: "secure_transport_send",
  browserCapability,
  data: {
    sessionId: browserConfig.sessionId,
    epoch: browserConfig.epoch,
    messageType: "detection_report",
    payload: { detectionType: "Teleport", reason: "browser-runtime" },
    priority: "critical",
    lane: 2,
  },
});
const packetCall = await waitForNuiCall("secure_transport_packet", callsBeforePacket);
const browserDecrypted = transport.decryptClientFrame(91, 1, packetCall.body.frameJson);
assert.equal(browserDecrypted.ok, true);
assert.equal(browserDecrypted.kind, "detection_report");
assert.equal(browserDecrypted.body.reason, "browser-runtime");

// Evidence uses a per-item receipt so its NUI callback cannot acknowledge only the enqueue while
// the bounded browser queue later drops the actual encrypted network frame.
const receiptEvents = [];
browserContext.window.addEventListener(
  "wails:secure-transport-send-complete",
  (event) => receiptEvents.push(event.detail),
);
const callsBeforeReceiptPacket = nuiCalls.length;
postNuiMessage({
  type: "secure_transport_send",
  browserCapability,
  data: {
    sessionId: browserConfig.sessionId,
    epoch: browserConfig.epoch,
    messageType: "evidence_upload",
    payload: { captureId: "capture", phase: "begin", mimeType: "video/webm" },
    priority: "bulk",
    receiptId: "0123456789abcdef0123456789abcdef",
  },
});
await waitForNuiCall("secure_transport_packet", callsBeforeReceiptPacket);
const receiptDeadline = Date.now() + 3000;
while (receiptEvents.length === 0 && Date.now() < receiptDeadline) {
  await new Promise((resolve) => setTimeout(resolve, 5));
}
assert.equal(receiptEvents[0].receiptId, "0123456789abcdef0123456789abcdef");
assert.equal(receiptEvents[0].success, true);
assert.equal(receiptEvents[0].error, "");

const controlFrame = transport.encryptServerFrame(
  browserSession,
  "heartbeat_challenge",
  { nonce: "browser-control", challengeId: "challenge" },
  2,
);
const callsBeforeControl = nuiCalls.length;
nuiResponses.set("secure_transport_control", [{ success: false, error: "forced_control_reject" }]);
postNuiMessage({
  type: "secure_transport_control",
  browserCapability,
  data: { lane: 3, frameJson: controlFrame },
});
const controlCall = await waitForNuiCall("secure_transport_control", callsBeforeControl);
assert.equal(controlCall.body.messageType, "heartbeat_challenge");
assert.equal(controlCall.body.payload.nonce, "browser-control");
await waitForNuiCall("secure_transport_status", callsBeforeControl);

// A Lua callback rejection must not commit the S2C replay sequence. Retrying that exact encrypted
// frame is accepted once the callback succeeds instead of being discarded as a replay.
const callsBeforeControlRetry = nuiCalls.length;
postNuiMessage({
  type: "secure_transport_control",
  browserCapability,
  data: { lane: 3, frameJson: controlFrame },
});
const retriedControlCall = await waitForNuiCall("secure_transport_control", callsBeforeControlRetry);
assert.equal(retriedControlCall.body.payload.nonce, "browser-control");

// A send already queued by Lua under the previous session must never be encrypted after a
// reconnect/rotation with the new key. The browser rejects the stale tuple before encryption and
// reports the per-item failure without emitting another secure packet.
const rotatedBrowserSession = transport.newSession(92);
const rotatedBrowserConfig = transport.publicSessionConfig(rotatedBrowserSession);
const callsBeforeRotation = nuiCalls.length;
postNuiMessage({
  type: "secure_transport_init",
  browserCapability,
  data: { configJson: JSON.stringify(rotatedBrowserConfig) },
});
await waitForNuiCall("secure_transport_ready", callsBeforeRotation);
const packetsBeforeStaleSend = nuiCalls.filter(
  (call) => call.name === "secure_transport_packet",
).length;
const statusesBeforeStaleSend = nuiCalls.filter(
  (call) => call.name === "secure_transport_status",
).length;
const receiptsBeforeStaleSend = receiptEvents.length;
postNuiMessage({
  type: "secure_transport_send",
  browserCapability,
  data: {
    sessionId: browserConfig.sessionId,
    epoch: browserConfig.epoch,
    messageType: "evidence_upload",
    payload: { captureId: "stale", phase: "begin", mimeType: "video/webm" },
    priority: "bulk",
    receiptId: "abcdef0123456789abcdef0123456789",
  },
});
const staleReceiptDeadline = Date.now() + 3000;
while (receiptEvents.length === receiptsBeforeStaleSend && Date.now() < staleReceiptDeadline) {
  await new Promise((resolve) => setTimeout(resolve, 5));
}
assert.equal(receiptEvents[receiptsBeforeStaleSend].success, false);
assert.equal(receiptEvents[receiptsBeforeStaleSend].error, "stale_send_session");
assert.equal(
  nuiCalls.filter((call) => call.name === "secure_transport_packet").length,
  packetsBeforeStaleSend,
);
assert.equal(
  nuiCalls.filter((call) => call.name === "secure_transport_status").length,
  statusesBeforeStaleSend,
);

const ownedBuffers = [session.secret, session.c2sKey, session.s2cKey, session.c2sPrefix, session.s2cPrefix];
assert.equal(transport.destroySession(42), true);
assert.ok(ownedBuffers.every((buffer) => buffer.every((value) => value === 0)));
assert.equal(transport.destroySession(91), true);
assert.equal(transport.destroySession(92), true);


// ---------------------------------------------------------------------------
// Every runtime setting the Panel can send must be in ingress.js's rolling allowlist.
//
// This is a cross-repository invariant with no type system behind it, and breaking it is not a
// degraded feature - it is a total auth failure for every server that receives the key.
// validRuntimeSettings rejects unknown keys, validPolicySnapshot rejects on that, the connected
// frame is refused as auth_protocol_malformed, and the protection gate closes. It has now happened
// twice: DevMode/AutoUpdate on 2026-08-30, and BypassGroups today, where the Lua validator was
// taught the key but this list was not - and this list is checked first, so Lua never saw it.
//
// The Panel's own omit-when-empty behaviour is a delay, not a defence: the key stays off the wire
// until somebody creates a group, and then appears for that license alone. That is exactly the
// shape of failure that reaches production rather than being caught in testing.
// ---------------------------------------------------------------------------
{
  const ingress = fs.readFileSync(transportFile, "utf8");
  const typesPath = path.join(ROOT, "Panel/packages/types/src/index.ts");
  if (fs.existsSync(typesPath)) {
    const types = fs.readFileSync(typesPath, "utf8");

    const rollingBlock = ingress.slice(
      ingress.indexOf("const ROLLING_RUNTIME_SETTING_KEYS = new Set(["),
      ingress.indexOf("]);", ingress.indexOf("const ROLLING_RUNTIME_SETTING_KEYS = new Set([")),
    );
    const booleanBlock = ingress.slice(
      ingress.indexOf("const RUNTIME_BOOLEAN_SETTING_KEYS = new Set(["),
      ingress.indexOf("]);", ingress.indexOf("const RUNTIME_BOOLEAN_SETTING_KEYS = new Set([")),
    );
    const baseBlock = ingress.slice(
      ingress.indexOf("const RUNTIME_SETTING_KEYS = new Set(["),
      ingress.indexOf("]);", ingress.indexOf("const RUNTIME_SETTING_KEYS = new Set([")),
    );
    const accepted = new Set(
      [rollingBlock, booleanBlock, baseBlock]
        .flatMap((block) => [...block.matchAll(/'([A-Za-z][A-Za-z0-9]*)'/g)].map((m) => m[1])),
    );
    assert.ok(accepted.size > 10, "could not read ingress.js's runtime setting allowlists");

    // What the Panel actually puts on the wire: the runtime defaults, plus any key its sanitiser
    // sets explicitly outside that object.
    const defaultsBlock = types.slice(
      types.indexOf("export const RUNTIME_LICENSE_SETTINGS_DEFAULTS"),
      types.indexOf("});", types.indexOf("export const RUNTIME_LICENSE_SETTINGS_DEFAULTS")),
    );
    const panelKeys = new Set(
      [...defaultsBlock.matchAll(/^\s{2}([A-Za-z][A-Za-z0-9]*):/gm)].map((m) => m[1]),
    );
    for (const [, key] of types.matchAll(/result\.([A-Za-z][A-Za-z0-9]*) = /g)) panelKeys.add(key);
    assert.ok(panelKeys.size > 10, "could not read the Panel's runtime settings contract");

    const missing = [...panelKeys].filter((key) => !accepted.has(key)).sort();
    assert.deepEqual(
      missing,
      [],
      "ingress.js would reject the whole auth response for these Panel settings keys, closing the "
        + `protection gate on every server that receives them: ${missing.join(", ")}`,
    );
  }
}

// ---------------------------------------------------------------------------
// The detection key count is the same kind of contract. Resources up to 0.3.71 capped the policy
// configuration at 128 keys in ingress.js, server.lua and client.lua and failed auth outright past
// it; on 2026-09-27 the 129th catalog key took every connected server offline. The Panel may only
// exceed 128 for resources from WIDE_CONFIGURATION_MIN_VERSION on, and all three resource limits
// must be one number.
// ---------------------------------------------------------------------------
{
  const ingress = fs.readFileSync(transportFile, "utf8").replace(/\r\n?/g, "\n");
  const typesPath = path.join(ROOT, "Panel/packages/types/src/index.ts");
  if (fs.existsSync(typesPath)) {
    const types = fs.readFileSync(typesPath, "utf8").replace(/\r\n?/g, "\n");
    const serverLua = fs.readFileSync(path.join(ROOT, "Wails/stuff/server/server.lua"), "utf8");
    const clientLua = fs.readFileSync(path.join(ROOT, "Wails/stuff/client/client.lua"), "utf8");
    const limit = Number(ingress.match(/const MAX_POLICY_CONFIGURATION_KEYS = (\d+);/)?.[1]);
    assert.ok(limit > 128, "could not read ingress.js's configuration key limit");
    assert.match(ingress, /Object\.keys\(value\.configuration\)\.length > MAX_POLICY_CONFIGURATION_KEYS/);
    for (const [name, source] of [["server.lua", serverLua], ["client.lua", clientLua]]) {
      assert.equal((source.match(/if count > (\d+) then return nil end/g) || []).length >= 1, true, `${name} key limit missing`);
      assert.doesNotMatch(source, /count = count \+ 1\s*(?:--[^\n]*\n\s*)?if count > 128 then return nil end/,
        `${name} still caps the policy at 128 keys`);
      assert.match(source, new RegExp(`count = count \\+ 1\\s*(?:--[^\\n]*\\n\\s*)?if count > ${limit} then return nil end`),
        `${name} must use ingress.js's limit`);
    }
    const defaults = types.slice(
      types.indexOf("export const DEFAULT_LICENSE_CONFIGURATION"),
      types.indexOf("/** Non-detection server settings"),
    );
    const keys = [...defaults.matchAll(/^\s{2}(?:"([^"]+)"|([A-Za-z][A-Za-z0-9]*)):\s*(?:true|false),/gm)]
      .map((m) => m[1] ?? m[2]);
    const gated = [...(types.match(/CONFIGURATION_KEYS_SINCE_WIDE_POLICY: readonly string\[\] = \[([^\]]*)\]/)?.[1] ?? "")
      .matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    const legacyLimit = Number(types.match(/LEGACY_CONFIGURATION_KEY_LIMIT = (\d+);/)?.[1]);
    assert.ok(keys.length > 100 && legacyLimit === 128, "could not read the Panel's detection catalog");
    assert.ok(keys.length <= limit, `the Panel has ${keys.length} detection keys, over the resource limit ${limit}`);
    assert.ok(
      keys.length - gated.filter((key) => keys.includes(key)).length <= legacyLimit,
      `a pre-0.3.72 resource would receive more than ${legacyLimit} detection keys and fail auth; `
        + "add the newest keys to CONFIGURATION_KEYS_SINCE_WIDE_POLICY",
    );
  }
}

console.log(
  `Wails secure transport source/runtime vectors: PASS (${path.relative(ROOT, transportFile)}, ${path.relative(ROOT, browserTransportFile)})`,
);
