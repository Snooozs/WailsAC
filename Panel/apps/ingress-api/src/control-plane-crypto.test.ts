import { generateKeyPairSync } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import {
  createControlPlaneKeyExchange,
  deriveControlPlaneSessionKeys,
  isControlPlaneCryptoConfigured,
  isControlPlaneSessionKeys,
  looksLikeControlPlaneEnvelope,
  openControlPlaneAuthRequest,
  openControlPlaneWebSocketFrame,
  parseControlPlaneKeyExchangeRequest,
  sealControlPlaneAuthResponse,
  sealControlPlaneWebSocketFrame,
  type ControlPlaneKeyExchangeResponse,
} from "./control-plane-crypto.js";
import {
  decryptAuthResponse,
  deriveClientWebSocketState,
  encryptAuthRequest,
  exportPublicKeyBase64,
  generateClientKeyPair,
  openClientWebSocketFrame,
  randomRequestId,
  sealClientWebSocketFrame,
  verifyAndDeriveMasterKey,
} from "./test-support/control-plane-client-sim.js";

// A real Ed25519 keypair generated fresh per test run — not mocked, exercising the actual
// node:crypto sign/verify path, same pattern as handlers.test.ts's bundle-signature tests.
const { publicKey, privateKey } = generateKeyPairSync("ed25519", {
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});

function inMemoryRedis() {
  const store = new Map<string, string>();
  return {
    store,
    set: async (key: string, value: string, ..._opts: unknown[]) => {
      const nx = _opts.includes("NX");
      if (nx && store.has(key)) return null;
      store.set(key, value);
      return "OK";
    },
    getdel: async (key: string) => {
      const value = store.get(key);
      if (value === undefined) return null;
      store.delete(key);
      return value ?? null;
    },
  };
}

const CALLER_IP = "203.0.113.10";
const OTHER_IP = "198.51.100.20";
const PROTOCOL_VERSION = 5;

async function runExchange(redis: ReturnType<typeof inMemoryRedis>, callerIp = CALLER_IP) {
  const clientKeyPair = generateClientKeyPair();
  const request = parseControlPlaneKeyExchangeRequest({
    version: 1,
    protocolVersion: PROTOCOL_VERSION,
    requestId: randomRequestId(),
    clientPublicKey: exportPublicKeyBase64(clientKeyPair.publicKey),
  }, PROTOCOL_VERSION);
  if (!request) throw new Error("test_setup_failed");
  const response = await createControlPlaneKeyExchange(redis as never, callerIp, request);
  const masterKey = verifyAndDeriveMasterKey(publicKey, response, clientKeyPair.privateKey);
  return { response, masterKey };
}

beforeEach(() => {
  process.env.CONTROL_PLANE_SIGNING_PRIVATE_KEY = privateKey;
});

describe("control-plane key exchange", () => {
  it("reports configured once a signing key is present", () => {
    expect(isControlPlaneCryptoConfigured()).toBe(true);
    delete process.env.CONTROL_PLANE_SIGNING_PRIVATE_KEY;
    expect(isControlPlaneCryptoConfigured()).toBe(false);
  });

  it("produces a response the client can verify and derive the same master key from", async () => {
    const redis = inMemoryRedis();
    const { masterKey } = await runExchange(redis);
    expect(masterKey).toHaveLength(32);
  });

  it("rejects a response signature verified against a different signing key", async () => {
    const redis = inMemoryRedis();
    const otherKeyPair = generateKeyPairSync("ed25519", {
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
    const clientKeyPair = generateClientKeyPair();
    const request = parseControlPlaneKeyExchangeRequest({
      version: 1,
      protocolVersion: PROTOCOL_VERSION,
      requestId: randomRequestId(),
      clientPublicKey: exportPublicKeyBase64(clientKeyPair.publicKey),
    }, PROTOCOL_VERSION);
    const response = await createControlPlaneKeyExchange(redis as never, CALLER_IP, request!);
    expect(() => verifyAndDeriveMasterKey(otherKeyPair.publicKey, response, clientKeyPair.privateKey))
      .toThrow("control_plane_signature_invalid");
  });

  it("rejects a tampered field even though the signature bytes are otherwise unchanged", async () => {
    const redis = inMemoryRedis();
    const clientKeyPair = generateClientKeyPair();
    const request = parseControlPlaneKeyExchangeRequest({
      version: 1,
      protocolVersion: PROTOCOL_VERSION,
      requestId: randomRequestId(),
      clientPublicKey: exportPublicKeyBase64(clientKeyPair.publicKey),
    }, PROTOCOL_VERSION);
    const response = await createControlPlaneKeyExchange(redis as never, CALLER_IP, request!);
    const tampered: ControlPlaneKeyExchangeResponse = { ...response, expiresInSeconds: 9999 };
    expect(() => verifyAndDeriveMasterKey(publicKey, tampered, clientKeyPair.privateKey))
      .toThrow("control_plane_signature_invalid");
  });

  it("refuses a malformed or wrong-length client public key", () => {
    expect(parseControlPlaneKeyExchangeRequest({
      version: 1,
      protocolVersion: PROTOCOL_VERSION,
      requestId: randomRequestId(),
      clientPublicKey: Buffer.from("too-short").toString("base64"),
    }, PROTOCOL_VERSION)).toBeNull();
  });

  it("refuses a request claiming a different protocol version than the caller declared", () => {
    const clientKeyPair = generateClientKeyPair();
    expect(parseControlPlaneKeyExchangeRequest({
      version: 1,
      protocolVersion: 4,
      requestId: randomRequestId(),
      clientPublicKey: exportPublicKeyBase64(clientKeyPair.publicKey),
    }, PROTOCOL_VERSION)).toBeNull();
  });
});

describe("control-plane /auth request/response envelope", () => {
  it("round-trips a request and response through the real server functions", async () => {
    const redis = inMemoryRedis();
    const { response, masterKey } = await runExchange(redis);
    const requestEnvelope = encryptAuthRequest(masterKey, response.exchangeId, { hello: "wails" });

    expect(looksLikeControlPlaneEnvelope(requestEnvelope)).toBe(true);
    const opened = await openControlPlaneAuthRequest(redis as never, CALLER_IP, requestEnvelope);
    expect(opened).not.toBeNull();
    expect(opened!.body).toEqual({ hello: "wails" });

    const responseEnvelope = sealControlPlaneAuthResponse(opened!.context, 200, { ok: true, value: 42 });
    const decrypted = decryptAuthResponse(masterKey, response.exchangeId, responseEnvelope);
    expect(decrypted).toEqual({ status: 200, body: { ok: true, value: 42 } });
  });

  it("cannot be completed twice — the exchange is consumed by GETDEL on first use", async () => {
    const redis = inMemoryRedis();
    const { response, masterKey } = await runExchange(redis);
    const envelope = encryptAuthRequest(masterKey, response.exchangeId, { attempt: 1 });

    const first = await openControlPlaneAuthRequest(redis as never, CALLER_IP, envelope);
    expect(first).not.toBeNull();
    const replay = await openControlPlaneAuthRequest(redis as never, CALLER_IP, envelope);
    expect(replay).toBeNull();
  });

  it("refuses an envelope presented from a different IP than the exchange was bound to", async () => {
    const redis = inMemoryRedis();
    const { response, masterKey } = await runExchange(redis, CALLER_IP);
    const envelope = encryptAuthRequest(masterKey, response.exchangeId, { hello: "wails" });
    const opened = await openControlPlaneAuthRequest(redis as never, OTHER_IP, envelope);
    expect(opened).toBeNull();
  });

  it("refuses an envelope for an exchange id that was never issued", async () => {
    const redis = inMemoryRedis();
    const { masterKey } = await runExchange(redis);
    const envelope = encryptAuthRequest(masterKey, "a".repeat(48), { hello: "wails" });
    const opened = await openControlPlaneAuthRequest(redis as never, CALLER_IP, envelope);
    expect(opened).toBeNull();
  });

  it("refuses a ciphertext tampered with after encryption (GCM auth tag fails)", async () => {
    const redis = inMemoryRedis();
    const { response, masterKey } = await runExchange(redis);
    const envelope = encryptAuthRequest(masterKey, response.exchangeId, { hello: "wails" });
    const flipped = Buffer.from(envelope.ciphertext, "base64");
    flipped[0] = flipped[0]! ^ 0xff;
    const opened = await openControlPlaneAuthRequest(redis as never, CALLER_IP, {
      ...envelope,
      ciphertext: flipped.toString("base64"),
    });
    expect(opened).toBeNull();
  });
});

describe("control-plane WebSocket frames", () => {
  it("round-trips both directions with independently-derived keys", async () => {
    const redis = inMemoryRedis();
    const { response, masterKey } = await runExchange(redis);
    const envelope = encryptAuthRequest(masterKey, response.exchangeId, {});
    const opened = await openControlPlaneAuthRequest(redis as never, CALLER_IP, envelope);
    const serverKeys = deriveControlPlaneSessionKeys(opened!.context);
    expect(isControlPlaneSessionKeys(serverKeys)).toBe(true);

    const clientState = deriveClientWebSocketState(masterKey);
    // Server -> client
    const serverState = {
      c2sKey: Buffer.from(serverKeys.c2sKey, "base64"),
      s2cKey: Buffer.from(serverKeys.s2cKey, "base64"),
      c2sNoncePrefix: Buffer.from(serverKeys.c2sNoncePrefix, "base64"),
      s2cNoncePrefix: Buffer.from(serverKeys.s2cNoncePrefix, "base64"),
      receiveSequence: 0,
      sendSequence: 0,
    };
    const sealedFromServer = sealControlPlaneWebSocketFrame(serverState, JSON.stringify({ type: "connected" }));
    expect(Buffer.isBuffer(sealedFromServer)).toBe(true);
    const openedByClient = openClientWebSocketFrame(clientState, sealedFromServer);
    expect(JSON.parse(openedByClient)).toEqual({ type: "connected" });

    // Client -> server
    const sealedFromClient = sealClientWebSocketFrame(clientState, JSON.stringify({ type: "heartbeat" }));
    const openedByServer = openControlPlaneWebSocketFrame(serverState, sealedFromClient);
    expect(openedByServer).not.toBeNull();
    expect(JSON.parse(openedByServer!)).toEqual({ type: "heartbeat" });
  });

  it("rejects a frame replayed out of the expected sequence order", async () => {
    const redis = inMemoryRedis();
    const { response, masterKey } = await runExchange(redis);
    const envelope = encryptAuthRequest(masterKey, response.exchangeId, {});
    const opened = await openControlPlaneAuthRequest(redis as never, CALLER_IP, envelope);
    const serverKeys = deriveControlPlaneSessionKeys(opened!.context);
    const serverState = {
      c2sKey: Buffer.from(serverKeys.c2sKey, "base64"),
      s2cKey: Buffer.from(serverKeys.s2cKey, "base64"),
      c2sNoncePrefix: Buffer.from(serverKeys.c2sNoncePrefix, "base64"),
      s2cNoncePrefix: Buffer.from(serverKeys.s2cNoncePrefix, "base64"),
      receiveSequence: 0,
      sendSequence: 0,
    };
    const clientState = deriveClientWebSocketState(masterKey);

    const first = sealClientWebSocketFrame(clientState, JSON.stringify({ n: 1 }));
    const second = sealClientWebSocketFrame(clientState, JSON.stringify({ n: 2 }));
    // Deliver the second frame first — the server expects sequence 0, this one is sequence 1.
    expect(openControlPlaneWebSocketFrame(serverState, second)).toBeNull();
    // The legitimate first frame still decrypts fine afterwards (server's counter never advanced).
    expect(openControlPlaneWebSocketFrame(serverState, first)).not.toBeNull();
    void second;
  });

  it("rejects a frame with the wrong format-version byte", async () => {
    const redis = inMemoryRedis();
    const { response, masterKey } = await runExchange(redis);
    const envelope = encryptAuthRequest(masterKey, response.exchangeId, {});
    const opened = await openControlPlaneAuthRequest(redis as never, CALLER_IP, envelope);
    const serverKeys = deriveControlPlaneSessionKeys(opened!.context);
    const serverState = {
      c2sKey: Buffer.from(serverKeys.c2sKey, "base64"),
      s2cKey: Buffer.from(serverKeys.s2cKey, "base64"),
      c2sNoncePrefix: Buffer.from(serverKeys.c2sNoncePrefix, "base64"),
      s2cNoncePrefix: Buffer.from(serverKeys.s2cNoncePrefix, "base64"),
      receiveSequence: 0,
      sendSequence: 0,
    };
    const clientState = deriveClientWebSocketState(masterKey);
    const frame = sealClientWebSocketFrame(clientState, JSON.stringify({ n: 1 }));
    frame[0] = 99;
    expect(openControlPlaneWebSocketFrame(serverState, frame)).toBeNull();
  });
});
