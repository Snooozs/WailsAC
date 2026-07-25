#!/usr/bin/env node

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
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
  execute(
    require,
    cjsModule,
    bindings.exports || (() => {}),
    bindings.global || { WebSocket: function TestWebSocket() {} },
    bindings.onNet,
    bindings.emit,
    bindings.emitNet,
  );
  return cjsModule.exports;
}

const transport = loadTransportCore();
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

const replayWindow = { max: 100n, bitmap: 1n };
assert.equal(transport.canAcceptSequence(replayWindow, 100n), false);
assert.equal(transport.canAcceptSequence(replayWindow, 99n), true);
transport.commitSequence(replayWindow, 99n);
assert.equal(transport.canAcceptSequence(replayWindow, 99n), false);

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
loadTransportCore({
  exports: (name, fn) => cfxExports.set(name, fn),
  global: cfxGlobal,
  onNet: (name, fn) => netHandlers.set(name, fn),
  emit: (name, ...args) => localEvents.push([name, ...args]),
  emitNet: (name, ...args) => outboundEvents.push([name, ...args]),
});

assert.ok(cfxExports.has("wailsTransportCreateSession"));
assert.ok(cfxExports.has("wailsTransportSendControl"));
assert.ok(cfxExports.has("wailsInternalCapability"));
const internalEventCapability = cfxExports.get("wailsInternalCapability")();
const cfxConfig = JSON.parse(cfxExports.get("wailsTransportCreateSession")(77));
assert.ok(netHandlers.has(cfxConfig.c2sLanes[0]));
invokingResource = "UntrustedResource";
assert.equal(cfxExports.get("wailsTransportCreateSession")(77), null);
invokingResource = "Wails";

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
assert.equal(localEvents[0][0], "wails:transport:v2:message");
assert.equal(localEvents[0][1], internalEventCapability);
assert.equal(localEvents[0][2], 77);
assert.equal(localEvents[0][3], "transport_ready");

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
      if (type === "message") messageListeners.push(listener);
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

postNuiMessage({
  type: "secure_transport_init",
  browserCapability,
  data: { configJson: JSON.stringify(browserConfig) },
});
const readyCall = await waitForNuiCall("secure_transport_ready");
assert.equal(readyCall.body.sessionId, browserConfig.sessionId);

const callsBeforePacket = nuiCalls.length;
postNuiMessage({
  type: "secure_transport_send",
  browserCapability,
  data: {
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

const ownedBuffers = [session.secret, session.c2sKey, session.s2cKey, session.c2sPrefix, session.s2cPrefix];
assert.equal(transport.destroySession(42), true);
assert.ok(ownedBuffers.every((buffer) => buffer.every((value) => value === 0)));
assert.equal(transport.destroySession(91), true);

console.log(
  `Wails secure transport source/runtime vectors: PASS (${path.relative(ROOT, transportFile)}, ${path.relative(ROOT, browserTransportFile)})`,
);
