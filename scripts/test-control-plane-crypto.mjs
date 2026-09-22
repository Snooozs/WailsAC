#!/usr/bin/env node

// Cross-verifies Wails/stuff/server/ingress.js's control-plane client crypto (X25519 ECDH,
// Ed25519-signed key exchange, AES-256-GCM) against a plain-Node "server" simulation that mirrors
// Panel/apps/ingress-api/src/control-plane-crypto.ts's exact algorithm (same pattern as
// test-secure-transport.mjs's WailsTransportV2 checks and test-heartbeat-crypto.mjs's server-side
// Poly1305 mirror — two independently-written implementations of the same deterministic encoding,
// since ingress.js and the Panel are separate deployable artifacts with no shared module system).
//
// This is a REAL interop test: ingress.js's actual exported functions are loaded and executed,
// not re-implemented here. A byte-level mismatch between this file's server simulation and
// Panel/apps/ingress-api/src/control-plane-crypto.ts is the one class of bug this script cannot
// catch on its own — that side has its own real test suite (control-plane-crypto.test.ts, which
// round-trips against test-support/control-plane-client-sim.ts, a SEPARATE from-scratch client
// mirror written independently of both this file and of ingress.js). Between the two suites, both
// the server's real code and ingress.js's real code have each been exercised against at least one
// independently-written mirror of the other side.
//
// This is NOT a live FXServer test — see AGENTS.md's Regel Nr. 3. It proves the crypto is
// internally consistent and matches the documented algorithm; it does not prove the resource
// actually completes this handshake against a running ingress-api instance over real HTTP/WS.

import assert from "node:assert/strict";
import {
  createCipheriv,
  createDecipheriv,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  sign as edSign,
} from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const require = createRequire(import.meta.url);
const transportFile = process.argv[2]
  ? path.resolve(ROOT, process.argv[2])
  : path.join(ROOT, "Wails/stuff/server/ingress.js");

// Generated fresh on every run and spliced into ingress.js's CONTROL_PLANE_SIGNING_PUBLIC_KEY
// constant below (loadTransportCore) before execution — never the same value as whatever is
// actually committed there. This test must keep passing across a real key rotation with zero
// edits: hardcoding a matching private key here once caused exactly the wrong instinct (this
// file's own prior comment literally said to update it to "a real production key" on rotation,
// which would have meant committing a real private key into git). Signature-verification
// coverage lives entirely in the "wrong key" negative test below, which already generates its
// own throwaway keypair independently of this one.
const testSigningKeyPair = generateKeyPairSync("ed25519", {
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});
const DEV_SIGNING_PRIVATE_KEY_PEM = testSigningKeyPair.privateKey;

function loadTransportCore() {
  const source = fs.readFileSync(transportFile, "utf8");
  const publicKeyBlockPattern = /const CONTROL_PLANE_SIGNING_PUBLIC_KEY = `[\s\S]*?`;/;
  assert.match(
    source,
    publicKeyBlockPattern,
    "ingress.js's CONTROL_PLANE_SIGNING_PUBLIC_KEY constant shape changed — update the splice pattern above"
  );
  const patchedSource = source.replace(
    publicKeyBlockPattern,
    `const CONTROL_PLANE_SIGNING_PUBLIC_KEY = \`${testSigningKeyPair.publicKey.trim()}\`;`
  );
  const cjsModule = { exports: {} };
  const execute = new Function("require", "module", "exports", "global", "onNet", "emit", "emitNet", patchedSource);
  const processListenersBefore = {
    unhandledRejection: new Set(process.listeners("unhandledRejection")),
    uncaughtException: new Set(process.listeners("uncaughtException")),
  };
  try {
    execute(
      require,
      cjsModule,
      () => {},
      { WebSocket: function TestWebSocket() {}, GetConvar: () => "" },
      undefined,
      undefined,
      undefined,
    );
  } finally {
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

const { controlPlane: client } = loadTransportCore();
assert.ok(client, "ingress.js did not export a controlPlane test surface");

// Confirms the splice in loadTransportCore actually landed — the signing key ingress.js verifies
// against must be exactly the fresh keypair this test signs with, or every test below would be
// exercising the wrong thing without saying so.
assert.equal(
  client.CONTROL_PLANE_SIGNING_PUBLIC_KEY.trim(),
  testSigningKeyPair.publicKey.trim(),
  "the public-key splice in loadTransportCore did not take effect"
);

// ===== Plain-Node "server" simulation, mirroring control-plane-crypto.ts's algorithm =====

const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const NONCE_PREFIX_BYTES = 4;
const AUTH_TAG_BYTES = 16;

function serverDeriveKey(masterKey, purpose, byteLength = KEY_BYTES) {
  return Buffer.from(hkdfSync(
    "sha256",
    masterKey,
    Buffer.alloc(0),
    Buffer.from(`wails-control-plane-v1:${purpose}`, "utf8"),
    byteLength
  ));
}

function serverCanonicalKeyExchangeBytes(fields) {
  return Buffer.from(JSON.stringify({
    purpose: "wails-control-plane-key-exchange-v1",
    version: fields.version,
    protocolVersion: fields.protocolVersion,
    exchangeId: fields.exchangeId,
    requestId: fields.requestId,
    clientPublicKey: fields.clientPublicKey,
    serverPublicKey: fields.serverPublicKey,
    salt: fields.salt,
    expiresInSeconds: fields.expiresInSeconds,
  }), "utf8");
}

/** Simulates POST /auth/challenge: takes the client's real request (built by ingress.js's own
 *  keypair generation, via the exported helper below) and returns a signed response exactly as
 *  createControlPlaneKeyExchange does, plus the resulting master key for the test to use on the
 *  "server side" of the request/response and WS steps that follow. */
function serverCreateKeyExchange(callerRequest) {
  const serverKeyPair = generateKeyPairSync("x25519");
  const exchangeId = randomBytes(24).toString("hex");
  const unsigned = {
    version: 1,
    protocolVersion: callerRequest.protocolVersion,
    exchangeId,
    requestId: callerRequest.requestId,
    clientPublicKey: callerRequest.clientPublicKey,
    serverPublicKey: (createPublicKey({
      key: serverKeyPair.publicKey.export({ format: "der", type: "spki" }),
      format: "der",
      type: "spki",
    }).export({ format: "der", type: "spki" })).toString("base64"),
    salt: randomBytes(32).toString("base64"),
    expiresInSeconds: 45,
  };
  const canonical = serverCanonicalKeyExchangeBytes(unsigned);
  const signature = edSign(null, canonical, createPrivateKey(DEV_SIGNING_PRIVATE_KEY_PEM)).toString("base64");

  const clientPublicKey = createPublicKey({
    key: Buffer.from(callerRequest.clientPublicKey, "base64"),
    format: "der",
    type: "spki",
  });
  const sharedSecret = diffieHellman({ privateKey: serverKeyPair.privateKey, publicKey: clientPublicKey });
  const salt = require("node:crypto").createHash("sha256").update(canonical).digest();
  const masterKey = Buffer.from(hkdfSync(
    "sha256", sharedSecret, salt, Buffer.from("wails-control-plane-master-v1", "utf8"), KEY_BYTES
  ));

  return { response: { ...unsigned, signature }, masterKey, exchangeId };
}

function serverHttpAad(direction, exchangeId) {
  return Buffer.from(JSON.stringify({ purpose: "wails-control-plane-http-v1", direction, exchangeId }), "utf8");
}

function serverDecryptAuthRequest(masterKey, exchangeId, envelope) {
  const key = serverDeriveKey(masterKey, "http:request");
  const combined = Buffer.from(envelope.ciphertext, "base64");
  const ciphertext = combined.subarray(0, combined.length - AUTH_TAG_BYTES);
  const tag = combined.subarray(combined.length - AUTH_TAG_BYTES);
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(envelope.nonce, "base64"), { authTagLength: AUTH_TAG_BYTES });
  decipher.setAAD(serverHttpAad("request", exchangeId));
  decipher.setAuthTag(tag);
  return JSON.parse(Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8"));
}

function serverEncryptAuthResponse(masterKey, exchangeId, status, body) {
  const key = serverDeriveKey(masterKey, "http:response");
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, nonce, { authTagLength: AUTH_TAG_BYTES });
  cipher.setAAD(serverHttpAad("response", exchangeId));
  const plaintext = Buffer.from(JSON.stringify({ status, body }), "utf8");
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
  return { version: 1, exchangeId, nonce: nonce.toString("base64"), ciphertext: ciphertext.toString("base64") };
}

function serverDeriveWsState(masterKey) {
  return {
    c2sKey: serverDeriveKey(masterKey, "ws:c2s"),
    s2cKey: serverDeriveKey(masterKey, "ws:s2c"),
    c2sNoncePrefix: serverDeriveKey(masterKey, "ws:c2s:nonce", NONCE_PREFIX_BYTES),
    s2cNoncePrefix: serverDeriveKey(masterKey, "ws:s2c:nonce", NONCE_PREFIX_BYTES),
    sendSequence: 0,
    receiveSequence: 0,
  };
}

function serverWsAad(direction, sequence) {
  return Buffer.from(JSON.stringify({ purpose: "wails-control-plane-websocket-v1", direction, sequence }), "utf8");
}

function serverSequenceNonce(prefix, sequence) {
  const nonce = Buffer.alloc(NONCE_BYTES);
  prefix.copy(nonce, 0);
  nonce.writeBigUInt64BE(BigInt(sequence), NONCE_PREFIX_BYTES);
  return nonce;
}

// Server encrypts s2c (mirrors ws.ts), decrypts c2s — the reverse of the client.
function serverSealFrame(state, plaintext) {
  const sequence = state.sendSequence;
  const cipher = createCipheriv("aes-256-gcm", state.s2cKey, serverSequenceNonce(state.s2cNoncePrefix, sequence), { authTagLength: AUTH_TAG_BYTES });
  cipher.setAAD(serverWsAad("s2c", sequence));
  const ciphertext = Buffer.concat([cipher.update(Buffer.from(plaintext, "utf8")), cipher.final(), cipher.getAuthTag()]);
  state.sendSequence += 1;
  return Buffer.concat([Buffer.from([1]), ciphertext]);
}

function serverOpenFrame(state, raw) {
  if (raw.length < 1 + AUTH_TAG_BYTES || raw[0] !== 1) return null;
  const combined = raw.subarray(1);
  const ciphertext = combined.subarray(0, combined.length - AUTH_TAG_BYTES);
  const tag = combined.subarray(combined.length - AUTH_TAG_BYTES);
  const sequence = state.receiveSequence;
  try {
    const decipher = createDecipheriv("aes-256-gcm", state.c2sKey, serverSequenceNonce(state.c2sNoncePrefix, sequence), { authTagLength: AUTH_TAG_BYTES });
    decipher.setAAD(serverWsAad("c2s", sequence));
    decipher.setAuthTag(tag);
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    state.receiveSequence += 1;
    return plaintext.toString("utf8");
  } catch {
    return null;
  }
}

// ===== Tests =====

function freshClientRequest(protocolVersion = 5) {
  const clientKeyPair = generateKeyPairSync("x25519");
  const requestId = randomBytes(16).toString("hex");
  const clientPublicKey = client.controlPlaneExportPublicKey(clientKeyPair.publicKey);
  return { clientKeyPair, protocolVersion, requestId, clientPublicKey };
}

// 1. Full happy-path round trip: key exchange -> encrypted /auth request+response -> WS both ways.
{
  const request = freshClientRequest();
  const { response, masterKey: serverMasterKey, exchangeId } = serverCreateKeyExchange(request);

  const { masterKey: clientMasterKey, exchangeId: clientExchangeId } = client.verifyControlPlaneKeyExchangeResponse(
    request.clientKeyPair, request.protocolVersion, request.requestId, request.clientPublicKey, response
  );
  assert.equal(clientExchangeId, exchangeId);
  assert.deepEqual(clientMasterKey, serverMasterKey, "client and server derived different master keys from the same ECDH exchange");

  const authPayload = { version: "0.3.0", protocolVersion: 5, policySchemaVersion: 1, bootId: "b".repeat(64) };
  const requestEnvelope = client.controlPlaneEncryptAuthRequest(clientMasterKey, exchangeId, authPayload);
  const decryptedRequest = serverDecryptAuthRequest(serverMasterKey, exchangeId, requestEnvelope);
  assert.deepEqual(decryptedRequest, authPayload, "server failed to decrypt what the client actually encrypted");

  const responseEnvelope = serverEncryptAuthResponse(serverMasterKey, exchangeId, 200, { sessionToken: "a".repeat(64) });
  const decryptedResponse = client.controlPlaneDecryptAuthResponse(clientMasterKey, exchangeId, responseEnvelope);
  assert.deepEqual(decryptedResponse, { status: 200, body: { sessionToken: "a".repeat(64) } });

  const clientWsState = client.controlPlaneDeriveWebSocketState(clientMasterKey);
  const serverWsState = serverDeriveWsState(serverMasterKey);

  const connectedFrame = serverSealFrame(serverWsState, JSON.stringify({ type: "connected" }));
  const openedByClient = client.controlPlaneOpenFrame(clientWsState, connectedFrame);
  assert.deepEqual(JSON.parse(openedByClient), { type: "connected" });

  const heartbeatFrame = client.controlPlaneSealFrame(clientWsState, JSON.stringify({ type: "heartbeat" }));
  const openedByServer = serverOpenFrame(serverWsState, heartbeatFrame);
  assert.deepEqual(JSON.parse(openedByServer), { type: "heartbeat" });

  console.log("[ok] full round trip: key exchange, /auth request+response, WS both directions");
}

// 2. A response signed with the WRONG private key is rejected.
{
  const request = freshClientRequest();
  const { response } = serverCreateKeyExchange(request);
  const otherKey = generateKeyPairSync("ed25519", { privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
  const canonical = serverCanonicalKeyExchangeBytes(response);
  const forgedSignature = edSign(null, canonical, createPrivateKey(otherKey.privateKey)).toString("base64");
  assert.throws(
    () => client.verifyControlPlaneKeyExchangeResponse(
      request.clientKeyPair, request.protocolVersion, request.requestId, request.clientPublicKey,
      { ...response, signature: forgedSignature }
    ),
    (err) => err.errorCode === "control_plane_exchange_invalid"
  );
  console.log("[ok] rejects a response signed with the wrong key");
}

// 3. A tampered field (still within every structural bound, so this specifically exercises the
// signature check rather than the shape validator) invalidates the signature.
{
  const request = freshClientRequest();
  const { response } = serverCreateKeyExchange(request);
  assert.notEqual(response.expiresInSeconds, 44, "test fixture assumption broken — pick a different tampered value");
  assert.throws(
    () => client.verifyControlPlaneKeyExchangeResponse(
      request.clientKeyPair, request.protocolVersion, request.requestId, request.clientPublicKey,
      { ...response, expiresInSeconds: 44 }
    ),
    (err) => err.errorCode === "control_plane_exchange_invalid"
  );
  console.log("[ok] rejects a tampered field that is still shape-valid on its own");
}

// 4. Replayed/reordered WS frames fail to decrypt (server decrypting client frames out of order).
{
  const request = freshClientRequest();
  const { response, masterKey: serverMasterKey, exchangeId } = serverCreateKeyExchange(request);
  const { masterKey: clientMasterKey } = client.verifyControlPlaneKeyExchangeResponse(
    request.clientKeyPair, request.protocolVersion, request.requestId, request.clientPublicKey, response
  );
  const clientWsState = client.controlPlaneDeriveWebSocketState(clientMasterKey);
  const serverWsState = serverDeriveWsState(serverMasterKey);
  void exchangeId;

  const first = client.controlPlaneSealFrame(clientWsState, JSON.stringify({ n: 1 }));
  const second = client.controlPlaneSealFrame(clientWsState, JSON.stringify({ n: 2 }));
  assert.equal(serverOpenFrame(serverWsState, second), null, "server accepted a frame out of sequence order");
  assert.notEqual(serverOpenFrame(serverWsState, first), null, "the legitimate next frame must still decrypt afterwards");
  console.log("[ok] rejects an out-of-order WS frame, accepts the legitimate one afterwards");
}

// 5. A bit-flipped ciphertext fails the GCM auth tag on both the HTTP and WS layers.
{
  const request = freshClientRequest();
  const { response, masterKey: serverMasterKey, exchangeId } = serverCreateKeyExchange(request);
  const { masterKey: clientMasterKey } = client.verifyControlPlaneKeyExchangeResponse(
    request.clientKeyPair, request.protocolVersion, request.requestId, request.clientPublicKey, response
  );
  const responseEnvelope = serverEncryptAuthResponse(serverMasterKey, exchangeId, 200, { ok: true });
  const flipped = Buffer.from(responseEnvelope.ciphertext, "base64");
  flipped[0] ^= 0xff;
  assert.throws(
    () => client.controlPlaneDecryptAuthResponse(clientMasterKey, exchangeId, { ...responseEnvelope, ciphertext: flipped.toString("base64") }),
    (err) => err.errorCode === "control_plane_exchange_invalid"
  );

  const clientWsState = client.controlPlaneDeriveWebSocketState(clientMasterKey);
  const frame = client.controlPlaneSealFrame(clientWsState, JSON.stringify({ n: 1 }));
  frame[5] ^= 0xff;
  const serverWsState = serverDeriveWsState(serverMasterKey);
  assert.equal(serverOpenFrame(serverWsState, frame), null, "server accepted a bit-flipped WS frame");
  console.log("[ok] rejects a bit-flipped ciphertext on both the HTTP and WS layers");
}

console.log("\nAll control-plane crypto interop checks passed.");
