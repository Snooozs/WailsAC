import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  sign,
  type KeyObject,
} from "node:crypto";
import type Redis from "ioredis";

export const CONTROL_PLANE_ENVELOPE_VERSION = 1;
export const CONTROL_PLANE_CONTENT_TYPE = "application/vnd.wails.control-plane+json";
export const CONTROL_PLANE_KEY_EXCHANGE_TTL_SECONDS = 45;

const EXCHANGE_ID_PATTERN = /^[a-f0-9]{48}$/;
const REQUEST_ID_PATTERN = /^[a-f0-9]{32}$/;
const MAX_HTTP_PLAINTEXT_BYTES = 8 * 1024;
const MAX_HTTP_CIPHERTEXT_BYTES = MAX_HTTP_PLAINTEXT_BYTES + 16;
const MAX_WS_PLAINTEXT_BYTES = 2 * 1024 * 1024;
const MAX_WS_CIPHERTEXT_BYTES = MAX_WS_PLAINTEXT_BYTES + 16;
const AUTH_TAG_BYTES = 16;
const NONCE_BYTES = 12;
const NONCE_PREFIX_BYTES = 4;
const KEY_BYTES = 32;

type ExchangeRedis = Pick<Redis, "get" | "set" | "del">;

export type ControlPlaneKeyExchangeRequest = {
  version: 1;
  protocolVersion: number;
  requestId: string;
  clientPublicKey: string;
};

export type ControlPlaneKeyExchangeResponse = {
  version: 1;
  protocolVersion: number;
  exchangeId: string;
  requestId: string;
  clientPublicKey: string;
  serverPublicKey: string;
  salt: string;
  expiresInSeconds: number;
  signature: string;
};

export type ControlPlaneHttpEnvelope = {
  version: 1;
  exchangeId: string;
  sequence: 0 | 1;
  nonce: string;
  ciphertext: string;
};

export type ControlPlaneHttpContext = {
  exchangeId: string;
  sequence: 0 | 1;
  path: "/auth/challenge" | "/auth";
  masterKey: Buffer;
};

export type ControlPlaneSessionKeys = {
  version: 1;
  c2sKey: string;
  s2cKey: string;
  c2sNoncePrefix: string;
  s2cNoncePrefix: string;
};

export type ControlPlaneWebSocketState = {
  c2sKey: Buffer;
  s2cKey: Buffer;
  c2sNoncePrefix: Buffer;
  s2cNoncePrefix: Buffer;
  receiveSequence: number;
  sendSequence: number;
};

type StoredExchange = {
  callerIp: string;
  masterKey: string;
};

function normalizedSigningPrivateKey(): string | null {
  const raw = process.env.UPDATE_SIGNING_PRIVATE_KEY;
  if (!raw) return null;
  return raw.includes("\\n") ? raw.replace(/\\n/g, "\n") : raw;
}

function signingPrivateKey(): KeyObject | null {
  const pem = normalizedSigningPrivateKey();
  if (!pem) return null;
  try {
    const key = createPrivateKey(pem);
    return key.asymmetricKeyType === "ed25519" ? key : null;
  } catch {
    return null;
  }
}

export function isControlPlaneCryptoConfigured(): boolean {
  return signingPrivateKey() !== null;
}

function storageKey(): Buffer {
  const pem = normalizedSigningPrivateKey();
  if (!pem) throw new Error("control_plane_signing_key_unavailable");
  return createHash("sha256")
    .update("wails-control-plane-exchange-storage-v1\0", "utf8")
    .update(pem, "utf8")
    .digest();
}

function strictBase64(value: unknown, exactBytes: number): Buffer | null {
  if (typeof value !== "string" || value.length < 1 || value.length > Math.ceil(exactBytes / 3) * 4) {
    return null;
  }
  if (value.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(value)) return null;
  const decoded = Buffer.from(value, "base64");
  return decoded.length === exactBytes && decoded.toString("base64") === value ? decoded : null;
}

function boundedBase64(value: unknown, maxBytes: number): Buffer | null {
  if (typeof value !== "string" || value.length < 1 || value.length > Math.ceil(maxBytes / 3) * 4) {
    return null;
  }
  if (value.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(value)) return null;
  const decoded = Buffer.from(value, "base64");
  return decoded.length <= maxBytes && decoded.toString("base64") === value ? decoded : null;
}

function parseX25519PublicKey(encoded: unknown): { encoded: string; key: KeyObject } | null {
  const der = strictBase64(encoded, 44);
  if (!der) return null;
  try {
    const key = createPublicKey({ key: der, format: "der", type: "spki" });
    if (key.asymmetricKeyType !== "x25519") return null;
    const canonical = key.export({ format: "der", type: "spki" });
    if (!Buffer.isBuffer(canonical) || !canonical.equals(der)) return null;
    return { encoded: der.toString("base64"), key };
  } catch {
    return null;
  }
}

function exportX25519PublicKey(key: KeyObject): string {
  const der = key.export({ format: "der", type: "spki" });
  if (!Buffer.isBuffer(der) || der.length !== 44) throw new Error("invalid_x25519_public_key");
  return der.toString("base64");
}

function canonicalKeyExchangeBytes(fields: Omit<ControlPlaneKeyExchangeResponse, "signature">): Buffer {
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

function transcriptSalt(fields: Omit<ControlPlaneKeyExchangeResponse, "signature">): Buffer {
  return createHash("sha256").update(canonicalKeyExchangeBytes(fields)).digest();
}

function deriveMasterKey(sharedSecret: Buffer, fields: Omit<ControlPlaneKeyExchangeResponse, "signature">): Buffer {
  return Buffer.from(hkdfSync(
    "sha256",
    sharedSecret,
    transcriptSalt(fields),
    Buffer.from("wails-control-plane-master-v1", "utf8"),
    KEY_BYTES
  ));
}

function deriveKey(masterKey: Buffer, purpose: string, bytes = KEY_BYTES): Buffer {
  return Buffer.from(hkdfSync(
    "sha256",
    masterKey,
    Buffer.alloc(0),
    Buffer.from(`wails-control-plane-v1:${purpose}`, "utf8"),
    bytes
  ));
}

function exchangeKey(exchangeId: string): string {
  return `ingress:control-plane-exchange:${exchangeId}`;
}

function exchangeSequenceKey(exchangeId: string, sequence: number): string {
  return `ingress:control-plane-exchange-used:${exchangeId}:${sequence}`;
}

function sealStoredExchange(record: StoredExchange): string {
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv("aes-256-gcm", storageKey(), nonce, { authTagLength: AUTH_TAG_BYTES });
  const plaintext = Buffer.from(JSON.stringify(record), "utf8");
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
  return JSON.stringify({ nonce: nonce.toString("base64"), ciphertext: encrypted.toString("base64") });
}

function openStoredExchange(raw: string): StoredExchange | null {
  try {
    const envelope = JSON.parse(raw) as Record<string, unknown>;
    if (Object.keys(envelope).some((key) => key !== "nonce" && key !== "ciphertext")) return null;
    const nonce = strictBase64(envelope.nonce, NONCE_BYTES);
    const combined = boundedBase64(envelope.ciphertext, 1024);
    if (!nonce || !combined || combined.length <= AUTH_TAG_BYTES) return null;
    const ciphertext = combined.subarray(0, combined.length - AUTH_TAG_BYTES);
    const tag = combined.subarray(combined.length - AUTH_TAG_BYTES);
    const decipher = createDecipheriv("aes-256-gcm", storageKey(), nonce, { authTagLength: AUTH_TAG_BYTES });
    decipher.setAuthTag(tag);
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    const record = JSON.parse(plaintext.toString("utf8")) as Record<string, unknown>;
    if (
      Object.keys(record).some((key) => key !== "callerIp" && key !== "masterKey")
      || typeof record.callerIp !== "string"
      || record.callerIp.length < 1
      || record.callerIp.length > 64
      || !strictBase64(record.masterKey, KEY_BYTES)
    ) return null;
    return { callerIp: record.callerIp, masterKey: record.masterKey as string };
  } catch {
    return null;
  }
}

export function parseControlPlaneKeyExchangeRequest(
  value: unknown,
  protocolVersion: number
): ControlPlaneKeyExchangeRequest | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const request = value as Record<string, unknown>;
  if (Object.keys(request).some((key) => !["version", "protocolVersion", "requestId", "clientPublicKey"].includes(key))) {
    return null;
  }
  if (
    request.version !== CONTROL_PLANE_ENVELOPE_VERSION
    || request.protocolVersion !== protocolVersion
    || typeof request.requestId !== "string"
    || !REQUEST_ID_PATTERN.test(request.requestId)
    || !parseX25519PublicKey(request.clientPublicKey)
  ) return null;
  return request as ControlPlaneKeyExchangeRequest;
}

export async function createControlPlaneKeyExchange(
  redis: ExchangeRedis,
  callerIp: string,
  request: ControlPlaneKeyExchangeRequest
): Promise<ControlPlaneKeyExchangeResponse> {
  const signer = signingPrivateKey();
  if (!signer) throw new Error("control_plane_signing_key_unavailable");
  const client = parseX25519PublicKey(request.clientPublicKey);
  if (!client) throw new Error("invalid_control_plane_client_key");

  const server = generateKeyPairSync("x25519");
  const exchangeId = randomBytes(24).toString("hex");
  const unsigned: Omit<ControlPlaneKeyExchangeResponse, "signature"> = {
    version: CONTROL_PLANE_ENVELOPE_VERSION,
    protocolVersion: request.protocolVersion,
    exchangeId,
    requestId: request.requestId,
    clientPublicKey: client.encoded,
    serverPublicKey: exportX25519PublicKey(server.publicKey),
    salt: randomBytes(32).toString("base64"),
    expiresInSeconds: CONTROL_PLANE_KEY_EXCHANGE_TTL_SECONDS,
  };
  const sharedSecret = diffieHellman({ privateKey: server.privateKey, publicKey: client.key });
  const masterKey = deriveMasterKey(sharedSecret, unsigned);
  sharedSecret.fill(0);

  const stored = sealStoredExchange({ callerIp, masterKey: masterKey.toString("base64") });
  masterKey.fill(0);
  const written = await redis.set(
    exchangeKey(exchangeId),
    stored,
    "EX",
    CONTROL_PLANE_KEY_EXCHANGE_TTL_SECONDS,
    "NX"
  );
  if (written !== "OK") throw new Error("control_plane_exchange_collision");
  return {
    ...unsigned,
    signature: sign(null, canonicalKeyExchangeBytes(unsigned), signer).toString("base64"),
  };
}

function parseHttpEnvelope(value: unknown): ControlPlaneHttpEnvelope | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const envelope = value as Record<string, unknown>;
  if (Object.keys(envelope).some((key) => !["version", "exchangeId", "sequence", "nonce", "ciphertext"].includes(key))) {
    return null;
  }
  if (
    envelope.version !== CONTROL_PLANE_ENVELOPE_VERSION
    || typeof envelope.exchangeId !== "string"
    || !EXCHANGE_ID_PATTERN.test(envelope.exchangeId)
    || (envelope.sequence !== 0 && envelope.sequence !== 1)
    || !strictBase64(envelope.nonce, NONCE_BYTES)
    || !boundedBase64(envelope.ciphertext, MAX_HTTP_CIPHERTEXT_BYTES)
  ) return null;
  return envelope as ControlPlaneHttpEnvelope;
}

function httpAad(
  direction: "request" | "response",
  exchangeId: string,
  sequence: number,
  path: string,
  status?: number
): Buffer {
  return Buffer.from(JSON.stringify({
    purpose: "wails-control-plane-http-v1",
    direction,
    exchangeId,
    sequence,
    path,
    ...(status === undefined ? {} : { status }),
  }), "utf8");
}

export async function openControlPlaneHttpRequest(
  redis: ExchangeRedis,
  callerIp: string,
  path: "/auth/challenge" | "/auth",
  value: unknown
): Promise<{ body: unknown; context: ControlPlaneHttpContext } | null> {
  const envelope = parseHttpEnvelope(value);
  if (!envelope) return null;
  if ((path === "/auth/challenge" && envelope.sequence !== 0) || (path === "/auth" && envelope.sequence !== 1)) {
    return null;
  }
  const rawExchange = await redis.get(exchangeKey(envelope.exchangeId));
  if (!rawExchange) return null;
  const exchange = openStoredExchange(rawExchange);
  if (!exchange || exchange.callerIp !== callerIp) return null;
  const masterKey = strictBase64(exchange.masterKey, KEY_BYTES);
  const nonce = strictBase64(envelope.nonce, NONCE_BYTES);
  const combined = boundedBase64(envelope.ciphertext, MAX_HTTP_CIPHERTEXT_BYTES);
  if (!masterKey || !nonce || !combined || combined.length <= AUTH_TAG_BYTES) return null;
  try {
    const ciphertext = combined.subarray(0, combined.length - AUTH_TAG_BYTES);
    const tag = combined.subarray(combined.length - AUTH_TAG_BYTES);
    const key = deriveKey(masterKey, `http:request:${path}:${envelope.sequence}`);
    const decipher = createDecipheriv("aes-256-gcm", key, nonce, { authTagLength: AUTH_TAG_BYTES });
    decipher.setAAD(httpAad("request", envelope.exchangeId, envelope.sequence, path));
    decipher.setAuthTag(tag);
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    key.fill(0);
    if (plaintext.length < 2 || plaintext.length > MAX_HTTP_PLAINTEXT_BYTES) return null;
    const body: unknown = JSON.parse(plaintext.toString("utf8"));
    const claimed = await redis.set(
      exchangeSequenceKey(envelope.exchangeId, envelope.sequence),
      "1",
      "EX",
      CONTROL_PLANE_KEY_EXCHANGE_TTL_SECONDS,
      "NX"
    );
    if (claimed !== "OK") return null;
    return {
      body,
      context: {
        exchangeId: envelope.exchangeId,
        sequence: envelope.sequence,
        path,
        masterKey,
      },
    };
  } catch {
    masterKey.fill(0);
    return null;
  }
}

export function sealControlPlaneHttpResponse(
  context: ControlPlaneHttpContext,
  status: number,
  body: unknown
): ControlPlaneHttpEnvelope {
  const plaintext = Buffer.from(JSON.stringify(body), "utf8");
  if (plaintext.length > MAX_HTTP_PLAINTEXT_BYTES) throw new Error("control_plane_response_too_large");
  const nonce = randomBytes(NONCE_BYTES);
  const key = deriveKey(context.masterKey, `http:response:${context.path}:${context.sequence}`);
  const cipher = createCipheriv("aes-256-gcm", key, nonce, { authTagLength: AUTH_TAG_BYTES });
  cipher.setAAD(httpAad(
    "response",
    context.exchangeId,
    context.sequence,
    context.path,
    status
  ));
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
  key.fill(0);
  return {
    version: CONTROL_PLANE_ENVELOPE_VERSION,
    exchangeId: context.exchangeId,
    sequence: context.sequence,
    nonce: nonce.toString("base64"),
    ciphertext: encrypted.toString("base64"),
  };
}

export async function finishControlPlaneExchange(
  redis: ExchangeRedis,
  context: ControlPlaneHttpContext
): Promise<ControlPlaneSessionKeys> {
  await redis.del(exchangeKey(context.exchangeId));
  return {
    version: CONTROL_PLANE_ENVELOPE_VERSION,
    c2sKey: deriveKey(context.masterKey, "ws:c2s").toString("base64"),
    s2cKey: deriveKey(context.masterKey, "ws:s2c").toString("base64"),
    c2sNoncePrefix: deriveKey(context.masterKey, "ws:c2s:nonce", NONCE_PREFIX_BYTES).toString("base64"),
    s2cNoncePrefix: deriveKey(context.masterKey, "ws:s2c:nonce", NONCE_PREFIX_BYTES).toString("base64"),
  };
}

export function isControlPlaneSessionKeys(value: unknown): value is ControlPlaneSessionKeys {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const keys = value as Record<string, unknown>;
  return Object.keys(keys).every((key) => [
    "version",
    "c2sKey",
    "s2cKey",
    "c2sNoncePrefix",
    "s2cNoncePrefix",
  ].includes(key))
    && keys.version === CONTROL_PLANE_ENVELOPE_VERSION
    && Boolean(strictBase64(keys.c2sKey, KEY_BYTES))
    && Boolean(strictBase64(keys.s2cKey, KEY_BYTES))
    && Boolean(strictBase64(keys.c2sNoncePrefix, NONCE_PREFIX_BYTES))
    && Boolean(strictBase64(keys.s2cNoncePrefix, NONCE_PREFIX_BYTES));
}

export function createControlPlaneWebSocketState(
  keys: ControlPlaneSessionKeys
): ControlPlaneWebSocketState {
  if (!isControlPlaneSessionKeys(keys)) throw new TypeError("invalid_control_plane_session_keys");
  return {
    c2sKey: strictBase64(keys.c2sKey, KEY_BYTES)!,
    s2cKey: strictBase64(keys.s2cKey, KEY_BYTES)!,
    c2sNoncePrefix: strictBase64(keys.c2sNoncePrefix, NONCE_PREFIX_BYTES)!,
    s2cNoncePrefix: strictBase64(keys.s2cNoncePrefix, NONCE_PREFIX_BYTES)!,
    receiveSequence: 0,
    sendSequence: 0,
  };
}

function sequenceNonce(prefix: Buffer, sequence: number): Buffer {
  if (!Number.isSafeInteger(sequence) || sequence < 0) throw new TypeError("invalid_control_plane_sequence");
  const nonce = Buffer.alloc(NONCE_BYTES);
  prefix.copy(nonce, 0);
  nonce.writeBigUInt64BE(BigInt(sequence), NONCE_PREFIX_BYTES);
  return nonce;
}

function wsAad(direction: "c2s" | "s2c", sequence: number): Buffer {
  return Buffer.from(JSON.stringify({
    purpose: "wails-control-plane-websocket-v1",
    direction,
    sequence,
  }), "utf8");
}

export function sealControlPlaneWebSocketFrame(
  state: ControlPlaneWebSocketState,
  plaintext: string
): string {
  const bytes = Buffer.from(plaintext, "utf8");
  if (bytes.length > MAX_WS_PLAINTEXT_BYTES) throw new Error("control_plane_ws_plaintext_too_large");
  const sequence = state.sendSequence;
  const cipher = createCipheriv(
    "aes-256-gcm",
    state.s2cKey,
    sequenceNonce(state.s2cNoncePrefix, sequence),
    { authTagLength: AUTH_TAG_BYTES }
  );
  cipher.setAAD(wsAad("s2c", sequence));
  const ciphertext = Buffer.concat([cipher.update(bytes), cipher.final(), cipher.getAuthTag()]);
  state.sendSequence += 1;
  return JSON.stringify({
    version: CONTROL_PLANE_ENVELOPE_VERSION,
    sequence,
    ciphertext: ciphertext.toString("base64"),
  });
}

export function openControlPlaneWebSocketFrame(
  state: ControlPlaneWebSocketState,
  raw: string
): string | null {
  try {
    const envelope = JSON.parse(raw) as Record<string, unknown>;
    if (Object.keys(envelope).some((key) => !["version", "sequence", "ciphertext"].includes(key))) return null;
    if (
      envelope.version !== CONTROL_PLANE_ENVELOPE_VERSION
      || envelope.sequence !== state.receiveSequence
      || typeof envelope.sequence !== "number"
      || !Number.isSafeInteger(envelope.sequence)
    ) return null;
    const combined = boundedBase64(envelope.ciphertext, MAX_WS_CIPHERTEXT_BYTES);
    if (!combined || combined.length <= AUTH_TAG_BYTES) return null;
    const ciphertext = combined.subarray(0, combined.length - AUTH_TAG_BYTES);
    const tag = combined.subarray(combined.length - AUTH_TAG_BYTES);
    const decipher = createDecipheriv(
      "aes-256-gcm",
      state.c2sKey,
      sequenceNonce(state.c2sNoncePrefix, envelope.sequence),
      { authTagLength: AUTH_TAG_BYTES }
    );
    decipher.setAAD(wsAad("c2s", envelope.sequence));
    decipher.setAuthTag(tag);
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    if (plaintext.length > MAX_WS_PLAINTEXT_BYTES) return null;
    state.receiveSequence += 1;
    return plaintext.toString("utf8");
  } catch {
    return null;
  }
}
