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

/**
 * Application-layer authentication + encryption for the /auth handshake and the ingress
 * WebSocket, independent of TLS. TLS alone protects the wire against a network attacker, but the
 * realistic threat here is a machine the attacker already controls (a cracked/rented FXServer box
 * with a rogue root CA installed, or an HTTPS-intercepting proxy) — TLS gives that attacker
 * nothing to fight against, since they can just mint their own trusted certificate for
 * ingress.wailsac.eu locally. This module signs the server's ephemeral X25519 public key with an
 * Ed25519 key baked into the shipped client (see Wails/stuff/server/ingress.js's
 * CONTROL_PLANE_SIGNING_PUBLIC_KEY), the same pattern already used for update-bundle signatures —
 * but a SEPARATE keypair, so the more externally-exposed ingress-api process never needs the
 * release-signing private key.
 */

export const CONTROL_PLANE_ENVELOPE_VERSION = 1;
export const CONTROL_PLANE_KEY_EXCHANGE_TTL_SECONDS = 45;

const EXCHANGE_ID_PATTERN = /^[a-f0-9]{48}$/;
const REQUEST_ID_PATTERN = /^[a-f0-9]{32}$/;
const MAX_HTTP_PLAINTEXT_BYTES = 8 * 1024;
const MAX_HTTP_CIPHERTEXT_BYTES = MAX_HTTP_PLAINTEXT_BYTES + 16;
// Deliberately far above the largest message either side actually sends (the signed update
// bundle ACK, up to ~24 MiB of base64 bundle content plus a small JSON wrapper — see
// ingress.js's MAX_UPDATE_BUNDLE_BASE64_BYTES/MAX_INGRESS_WS_MESSAGE_BYTES and this repo's
// existing four-file bundle-size contract documented in AGENTS.md). This ceiling exists so the
// crypto layer itself is never the thing that rejects a legitimately-sized message — every
// concrete per-message-type limit (evidence upload, bundle transfer, etc.) is enforced above this
// layer, both in ingress.js and in ws.ts, exactly as it was before this module was wired in.
const MAX_WS_PLAINTEXT_BYTES = 33 * 1024 * 1024;
const MAX_WS_CIPHERTEXT_BYTES = MAX_WS_PLAINTEXT_BYTES + 16;
const AUTH_TAG_BYTES = 16;
const NONCE_BYTES = 12;
const NONCE_PREFIX_BYTES = 4;
const KEY_BYTES = 32;
// One leading byte identifies the binary WS frame format (vs. the pre-crypto plaintext JSON text
// frames a legacy-update session still sends) and gives room for a future format bump without
// reusing CONTROL_PLANE_ENVELOPE_VERSION, which also governs the unrelated HTTP envelope and the
// key-exchange response shape.
const WS_FRAME_FORMAT_VERSION = 1;

type ExchangeRedis = Pick<Redis, "set" | "getdel">;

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

/** The one and only encrypted round trip per exchange (the POST /auth body and its response).
 *  Single-use is enforced by atomically GETDEL-ing the exchange record on first use — a replayed
 *  envelope finds nothing to decrypt against, no separate sequence-claim bookkeeping needed. */
export type ControlPlaneHttpEnvelope = {
  version: 1;
  exchangeId: string;
  nonce: string;
  ciphertext: string;
};

export type ControlPlaneHttpContext = {
  exchangeId: string;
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
  const raw = process.env.CONTROL_PLANE_SIGNING_PRIVATE_KEY;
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

/** Deterministic byte encoding both this module and Wails/stuff/server/ingress.js's client-side
 *  verifier must reproduce byte-for-byte (same pattern as @wails/crypto's canonicalBundleBytes) —
 *  fixed key order, the `purpose` tag prevents this signature from ever being confused with the
 *  unrelated update-bundle signature even though both are Ed25519 over a JSON encoding. */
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
  if (Object.keys(envelope).some((key) => !["version", "exchangeId", "nonce", "ciphertext"].includes(key))) {
    return null;
  }
  if (
    envelope.version !== CONTROL_PLANE_ENVELOPE_VERSION
    || typeof envelope.exchangeId !== "string"
    || !EXCHANGE_ID_PATTERN.test(envelope.exchangeId)
    || !strictBase64(envelope.nonce, NONCE_BYTES)
    || !boundedBase64(envelope.ciphertext, MAX_HTTP_CIPHERTEXT_BYTES)
  ) return null;
  return envelope as ControlPlaneHttpEnvelope;
}

/** Recognizes an encrypted /auth body without needing to know yet whether it decrypts — used by
 *  the route to pick the control-plane branch before falling back to the legacy plaintext shapes,
 *  which have a structurally disjoint field set (version/protocolVersion/bootId vs.
 *  exchangeId/nonce/ciphertext). */
export function looksLikeControlPlaneEnvelope(value: unknown): boolean {
  return parseHttpEnvelope(value) !== null;
}

function httpAad(direction: "request" | "response", exchangeId: string): Buffer {
  return Buffer.from(JSON.stringify({
    purpose: "wails-control-plane-http-v1",
    direction,
    exchangeId,
  }), "utf8");
}

/**
 * Opens the single encrypted POST /auth body for an exchange. GETDEL atomically removes the
 * exchange record on the very first (successful-shape) lookup, so a replayed envelope — same
 * request resent, or an attacker who captured it in flight — finds nothing to decrypt against on
 * a second attempt; no separate sequence-claim bookkeeping needed. `callerIp` is re-checked
 * against the IP the /auth/challenge exchange was bound to, so a captured/stolen envelope
 * presented from a different host cannot be completed even inside the 45s TTL.
 */
export async function openControlPlaneAuthRequest(
  redis: ExchangeRedis,
  callerIp: string,
  value: unknown
): Promise<{ body: unknown; context: ControlPlaneHttpContext } | null> {
  const envelope = parseHttpEnvelope(value);
  if (!envelope) return null;
  const rawExchange = await redis.getdel(exchangeKey(envelope.exchangeId));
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
    const key = deriveKey(masterKey, "http:request");
    const decipher = createDecipheriv("aes-256-gcm", key, nonce, { authTagLength: AUTH_TAG_BYTES });
    decipher.setAAD(httpAad("request", envelope.exchangeId));
    decipher.setAuthTag(tag);
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    key.fill(0);
    if (plaintext.length < 2 || plaintext.length > MAX_HTTP_PLAINTEXT_BYTES) return null;
    const body: unknown = JSON.parse(plaintext.toString("utf8"));
    return { body, context: { exchangeId: envelope.exchangeId, masterKey } };
  } catch {
    masterKey.fill(0);
    return null;
  }
}

/**
 * Encrypts the POST /auth response. `status` travels INSIDE the encrypted plaintext (as
 * `{status, body}`), not in the AAD — unlike every other AAD-bound field in this module (which
 * both sides always already agree on before decrypting), the client has no way to learn the
 * status ahead of time here: every response to an encrypted request comes back as one HTTP 200
 * with a sealed body (see auth.ts's handleEncryptedAuth), specifically so an on-path observer
 * cannot distinguish success from rate-limited from rejected by watching the transport status
 * code. Binding status into the AAD would have made decrypting it a chicken-and-egg problem.
 *
 * Callers must zero `context.masterKey` once they are done deriving from it (this call and
 * deriveControlPlaneSessionKeys are typically the last uses).
 */
export function sealControlPlaneAuthResponse(
  context: ControlPlaneHttpContext,
  status: number,
  body: unknown
): ControlPlaneHttpEnvelope {
  const plaintext = Buffer.from(JSON.stringify({ status, body }), "utf8");
  if (plaintext.length > MAX_HTTP_PLAINTEXT_BYTES) throw new Error("control_plane_response_too_large");
  const nonce = randomBytes(NONCE_BYTES);
  const key = deriveKey(context.masterKey, "http:response");
  const cipher = createCipheriv("aes-256-gcm", key, nonce, { authTagLength: AUTH_TAG_BYTES });
  cipher.setAAD(httpAad("response", context.exchangeId));
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
  key.fill(0);
  return {
    version: CONTROL_PLANE_ENVELOPE_VERSION,
    exchangeId: context.exchangeId,
    nonce: nonce.toString("base64"),
    ciphertext: encrypted.toString("base64"),
  };
}

/** Derives the four directional WebSocket keys from the same master key the HTTP exchange used.
 *  Pure function, no Redis I/O — the exchange record is already gone (GETDEL above), this only
 *  ever runs once per exchange, from the same request that just decrypted the auth body. */
export function deriveControlPlaneSessionKeys(context: ControlPlaneHttpContext): ControlPlaneSessionKeys {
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

/**
 * Server encrypts outbound (s2c) frames as raw binary WebSocket frames — not base64-in-JSON like
 * the HTTP envelope — because the largest message on this channel is the ~24 MiB update bundle
 * and base64's 4/3 expansion alone would push that past ingress.js's own receive ceiling
 * (MAX_INGRESS_WS_MESSAGE_BYTES). Wire format: one format-version byte, then ciphertext||tag. The
 * sequence number is never transmitted: both sides derive it from their own running counter (see
 * sequenceNonce), so there is nothing on the wire for a tamperer to lie about — a wrong counter on
 * either side simply fails to decrypt, it can never desync onto a still-valid frame.
 */
export function sealControlPlaneWebSocketFrame(
  state: ControlPlaneWebSocketState,
  plaintext: string
): Buffer {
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
  const encrypted = cipher.update(bytes);
  const final = cipher.final();
  const tag = cipher.getAuthTag();
  state.sendSequence += 1;
  return Buffer.concat([Buffer.from([WS_FRAME_FORMAT_VERSION]), encrypted, final, tag]);
}

/** Server decrypts inbound (c2s) frames — see sealControlPlaneWebSocketFrame for the wire format
 *  and why the sequence is implicit rather than read off the wire. Strict, not a sliding window:
 *  every WS message on this socket already goes through the per-socket serialized message queue
 *  in ws.ts, so there is never a legitimate out-of-order frame to tolerate. */
export function openControlPlaneWebSocketFrame(
  state: ControlPlaneWebSocketState,
  raw: Buffer
): string | null {
  if (
    !Buffer.isBuffer(raw)
    || raw.length < 1 + AUTH_TAG_BYTES
    || raw.length > 1 + MAX_WS_CIPHERTEXT_BYTES
    || raw[0] !== WS_FRAME_FORMAT_VERSION
  ) return null;
  const combined = raw.subarray(1);
  const ciphertext = combined.subarray(0, combined.length - AUTH_TAG_BYTES);
  const tag = combined.subarray(combined.length - AUTH_TAG_BYTES);
  const sequence = state.receiveSequence;
  try {
    const decipher = createDecipheriv(
      "aes-256-gcm",
      state.c2sKey,
      sequenceNonce(state.c2sNoncePrefix, sequence),
      { authTagLength: AUTH_TAG_BYTES }
    );
    decipher.setAAD(wsAad("c2s", sequence));
    decipher.setAuthTag(tag);
    const decrypted = decipher.update(ciphertext);
    const final = decipher.final();
    const plaintext = final.length === 0 ? decrypted : Buffer.concat([decrypted, final]);
    if (plaintext.length > MAX_WS_PLAINTEXT_BYTES) return null;
    state.receiveSequence += 1;
    return plaintext.toString("utf8");
  } catch {
    return null;
  }
}
