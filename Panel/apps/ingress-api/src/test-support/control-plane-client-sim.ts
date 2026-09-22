import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  verify as edVerify,
  type KeyObject,
} from "node:crypto";

/**
 * A from-scratch re-implementation of the CLIENT half of control-plane-crypto.ts's handshake —
 * deliberately not importing from that module, the same way Wails/stuff/server/ingress.js cannot
 * (it is a separate, plain-JS deployable artifact with no shared module system; see @wails/crypto's
 * canonicalBundleBytes comment for the same "must reproduce byte-for-byte, mirrored not shared"
 * relationship already established for update-bundle signing). This file exists purely to drive
 * tests and the local `simulate.ts` dev script against the real server implementation — it is NOT
 * shipped, and staying independent of the module it tests is the point: a bug that broke both the
 * server's encoding and this mirror identically would go undetected if they shared the same code.
 */

const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const NONCE_PREFIX_BYTES = 4;
const AUTH_TAG_BYTES = 16;

function deriveKey(masterKey: Buffer, purpose: string, bytes = KEY_BYTES): Buffer {
  return Buffer.from(hkdfSync(
    "sha256",
    masterKey,
    Buffer.alloc(0),
    Buffer.from(`wails-control-plane-v1:${purpose}`, "utf8"),
    bytes
  ));
}

export function generateClientKeyPair() {
  return generateKeyPairSync("x25519");
}

export function exportPublicKeyBase64(key: KeyObject): string {
  return (key.export({ format: "der", type: "spki" }) as Buffer).toString("base64");
}

export function randomRequestId(): string {
  return randomBytes(16).toString("hex");
}

export type KeyExchangeResponseFields = {
  version: number;
  protocolVersion: number;
  exchangeId: string;
  requestId: string;
  clientPublicKey: string;
  serverPublicKey: string;
  salt: string;
  expiresInSeconds: number;
};

function canonicalKeyExchangeBytes(fields: KeyExchangeResponseFields): Buffer {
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

/**
 * Verifies the server's signature over the key-exchange response and derives the shared master
 * key. Throws on a bad signature — a test/simulator caller that expects rejection should catch
 * this, not treat a thrown error as an unrelated failure.
 */
export function verifyAndDeriveMasterKey(
  signingPublicKeyPem: string,
  response: KeyExchangeResponseFields & { signature: string },
  clientPrivateKey: KeyObject
): Buffer {
  const { signature, ...fields } = response;
  const canonical = canonicalKeyExchangeBytes(fields);
  const verifyKey = createPublicKey(signingPublicKeyPem);
  if (!edVerify(null, canonical, verifyKey, Buffer.from(signature, "base64"))) {
    throw new Error("control_plane_signature_invalid");
  }
  const serverPublicKey = createPublicKey({
    key: Buffer.from(fields.serverPublicKey, "base64"),
    format: "der",
    type: "spki",
  });
  const sharedSecret = diffieHellman({ privateKey: clientPrivateKey, publicKey: serverPublicKey });
  const salt = createHash("sha256").update(canonical).digest();
  return Buffer.from(hkdfSync(
    "sha256",
    sharedSecret,
    salt,
    Buffer.from("wails-control-plane-master-v1", "utf8"),
    KEY_BYTES
  ));
}

export type HttpEnvelope = { version: 1; exchangeId: string; nonce: string; ciphertext: string };

function httpAad(direction: "request" | "response", exchangeId: string): Buffer {
  return Buffer.from(JSON.stringify({
    purpose: "wails-control-plane-http-v1",
    direction,
    exchangeId,
  }), "utf8");
}

export function encryptAuthRequest(masterKey: Buffer, exchangeId: string, body: unknown): HttpEnvelope {
  const key = deriveKey(masterKey, "http:request");
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, nonce, { authTagLength: AUTH_TAG_BYTES });
  cipher.setAAD(httpAad("request", exchangeId));
  const plaintext = Buffer.from(JSON.stringify(body), "utf8");
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
  return {
    version: 1,
    exchangeId,
    nonce: nonce.toString("base64"),
    ciphertext: ciphertext.toString("base64"),
  };
}

/** Decrypts the /auth response envelope. The real HTTP-equivalent status lives inside the
 *  encrypted plaintext (`{status, body}`), not the AAD — the client has no way to know it ahead
 *  of decrypting (every response arrives as one outer HTTP 200), see control-plane-crypto.ts's
 *  sealControlPlaneAuthResponse for the full reasoning. */
export function decryptAuthResponse(
  masterKey: Buffer,
  exchangeId: string,
  envelope: { nonce: string; ciphertext: string }
): { status: number; body: unknown } {
  const key = deriveKey(masterKey, "http:response");
  const combined = Buffer.from(envelope.ciphertext, "base64");
  const ciphertext = combined.subarray(0, combined.length - AUTH_TAG_BYTES);
  const tag = combined.subarray(combined.length - AUTH_TAG_BYTES);
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(envelope.nonce, "base64"), { authTagLength: AUTH_TAG_BYTES });
  decipher.setAAD(httpAad("response", exchangeId));
  decipher.setAuthTag(tag);
  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return JSON.parse(plaintext.toString("utf8")) as { status: number; body: unknown };
}

export type ClientWebSocketState = {
  c2sKey: Buffer;
  s2cKey: Buffer;
  c2sNoncePrefix: Buffer;
  s2cNoncePrefix: Buffer;
  sendSequence: number;
  receiveSequence: number;
};

/** Mirrors control-plane-crypto.ts's deriveControlPlaneSessionKeys, from the client's own master
 *  key — both sides derive the same four keys independently, nothing crosses the wire again. */
export function deriveClientWebSocketState(masterKey: Buffer): ClientWebSocketState {
  return {
    c2sKey: deriveKey(masterKey, "ws:c2s"),
    s2cKey: deriveKey(masterKey, "ws:s2c"),
    c2sNoncePrefix: deriveKey(masterKey, "ws:c2s:nonce", NONCE_PREFIX_BYTES),
    s2cNoncePrefix: deriveKey(masterKey, "ws:s2c:nonce", NONCE_PREFIX_BYTES),
    sendSequence: 0,
    receiveSequence: 0,
  };
}

function sequenceNonce(prefix: Buffer, sequence: number): Buffer {
  const nonce = Buffer.alloc(NONCE_BYTES);
  prefix.copy(nonce, 0);
  nonce.writeBigUInt64BE(BigInt(sequence), NONCE_PREFIX_BYTES);
  return nonce;
}

function wsAad(direction: "c2s" | "s2c", sequence: number): Buffer {
  return Buffer.from(JSON.stringify({ purpose: "wails-control-plane-websocket-v1", direction, sequence }), "utf8");
}

/** Client encrypts outbound (c2s) frames — the mirror image of the server's s2c side. */
export function sealClientWebSocketFrame(state: ClientWebSocketState, plaintext: string): Buffer {
  const sequence = state.sendSequence;
  const cipher = createCipheriv("aes-256-gcm", state.c2sKey, sequenceNonce(state.c2sNoncePrefix, sequence), { authTagLength: AUTH_TAG_BYTES });
  cipher.setAAD(wsAad("c2s", sequence));
  const ciphertext = Buffer.concat([cipher.update(Buffer.from(plaintext, "utf8")), cipher.final(), cipher.getAuthTag()]);
  state.sendSequence += 1;
  return Buffer.concat([Buffer.from([1]), ciphertext]);
}

/** Client decrypts inbound (s2c) frames. */
export function openClientWebSocketFrame(state: ClientWebSocketState, raw: Buffer): string {
  if (raw.length < 1 + AUTH_TAG_BYTES || raw[0] !== 1) throw new Error("control_plane_frame_invalid");
  const combined = raw.subarray(1);
  const ciphertext = combined.subarray(0, combined.length - AUTH_TAG_BYTES);
  const tag = combined.subarray(combined.length - AUTH_TAG_BYTES);
  const sequence = state.receiveSequence;
  const decipher = createDecipheriv("aes-256-gcm", state.s2cKey, sequenceNonce(state.s2cNoncePrefix, sequence), { authTagLength: AUTH_TAG_BYTES });
  decipher.setAAD(wsAad("s2c", sequence));
  decipher.setAuthTag(tag);
  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  state.receiveSequence += 1;
  return plaintext.toString("utf8");
}
