import {
  createHash,
  randomBytes,
  timingSafeEqual,
  scrypt as scryptCallback,
  sign as edSign,
  verify as edVerify,
} from "node:crypto";
import { isIP } from "node:net";
import { promisify } from "node:util";
import { hash as argon2Hash, verify as argon2Verify } from "@node-rs/argon2";

const scrypt = promisify(scryptCallback);

function expandCanonicalIpv6(address: string): number[] | null {
  const halves = address.split("::");
  if (halves.length > 2) return null;

  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - left.length - right.length;
  if (missing < 0 || (halves.length === 1 && missing !== 0)) return null;

  const groups = [
    ...left,
    ...Array.from({ length: missing }, () => "0"),
    ...right,
  ].map((group) => Number.parseInt(group, 16));
  return groups.length === 8 && groups.every((group) => Number.isInteger(group))
    ? groups
    : null;
}

function mappedIpv4FromCanonicalIpv6(address: string): string | null {
  const groups = expandCanonicalIpv6(address);
  if (
    !groups
    || groups.slice(0, 5).some((group) => group !== 0)
    || groups[5] !== 0xffff
  ) {
    return null;
  }

  return [
    groups[6]! >>> 8,
    groups[6]! & 0xff,
    groups[7]! >>> 8,
    groups[7]! & 0xff,
  ].join(".");
}

/**
 * Validates and canonicalizes a bare IPv4/IPv6 address (never a host, CIDR, zone id, or
 * host:port). Node's `isIP` is the validation authority; URL's IPv6 serializer then supplies one
 * lowercase/compressed representation so semantically identical database pins compare exactly.
 * IPv4-mapped IPv6 and the two loopback spellings collapse to their IPv4 form as well.
 */
export function canonicalizeIpAddress(value: string): string | null {
  const input = value.trim();
  const family = isIP(input);
  if (family === 4) {
    // isIP already rejects ambiguous legacy spellings such as 010.0.0.1.
    return input.split(".").map((part) => String(Number(part))).join(".");
  }
  if (family !== 6) return null;

  let canonical: string;
  try {
    const hostname = new URL(`http://[${input}]/`).hostname;
    canonical = hostname.slice(1, -1).toLowerCase();
  } catch {
    return null;
  }

  const mappedIpv4 = mappedIpv4FromCanonicalIpv6(canonical);
  if (mappedIpv4) return mappedIpv4;
  return canonical === "::1" ? "127.0.0.1" : canonical;
}

/**
 * Password hashing for better-auth's custom `password.hash`/`password.verify` config
 * (see apps/server/src/auth.ts). Node's built-in scrypt — no extra dependency, and we
 * control both ends instead of guessing better-auth's internal hash format.
 */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const derivedKey = (await scrypt(password, salt, 64)) as Buffer;
  return `${salt.toString("hex")}:${derivedKey.toString("hex")}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  // Imported accounts keep their existing Argon2id account-key hash. Supporting that format
  // here lets users retain the same key without decrypting or re-hashing it during migration;
  // all newly-created email/password accounts continue to use the scrypt format below.
  if (stored.startsWith("$argon2")) return argon2Verify(stored, password);

  const [saltHex, hashHex] = stored.split(":");
  if (!saltHex || !hashHex) return false;
  const salt = Buffer.from(saltHex, "hex");
  const expected = Buffer.from(hashHex, "hex");
  const derivedKey = (await scrypt(password, salt, 64)) as Buffer;
  if (derivedKey.length !== expected.length) return false;
  return timingSafeEqual(derivedKey, expected);
}

/**
 * One-way hashing for secrets we only ever need to *compare* against a value the caller
 * presents again later (customer-facing API keys: the caller sends the raw secret, we hash
 * it and compare).
 */
export function hashSecret(secret: string): Promise<string> {
  return argon2Hash(secret);
}

export function verifySecretHash(secret: string, hash: string): Promise<boolean> {
  return argon2Verify(hash, secret);
}

const ACCOUNT_KEY_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/**
 * Anonymous account credential with 80 bits of entropy. The alphabet has exactly 32 symbols,
 * so selecting with the low five random bits is unbiased. The raw key is only returned once;
 * callers persist the deterministic lookup hash plus the password hash instead.
 */
export function generateAccountKey(): string {
  const bytes = randomBytes(16);
  const encoded = [...bytes].map((byte) => ACCOUNT_KEY_ALPHABET[byte & 31]).join("");
  return `WAILS-${encoded.slice(0, 4)}-${encoded.slice(4, 8)}-${encoded.slice(8, 12)}-${encoded.slice(12)}`;
}

export function deriveAccountKeyIdentity(key: string): {
  normalizedKey: string;
  lookupHash: string;
  email: string;
  username: string;
} {
  const normalizedKey = key.trim().toUpperCase();
  const lookupHash = createHash("sha256").update(normalizedKey).digest("hex");
  return {
    normalizedKey,
    lookupHash,
    email: `${lookupHash}@account.wails.invalid`,
    username: `anon-${lookupHash.slice(0, 12)}`,
  };
}

/**
 * Auto-updater bundle signing (Batch 3 #7) — the FiveM client pulls its own update over the
 * already-authenticated ingress WebSocket and must be able to verify it wasn't tampered with
 * in transit/at rest before writing it to disk (SaveResourceFile) and self-restarting. Ed25519
 * over a deterministic byte encoding, not HMAC: unlike the old per-request ingress HMAC (shared
 * secret both sides must hold), the client only ever needs the *public* key embedded in
 * ingress.js — the private key never leaves apps/server's env (UPDATE_SIGNING_PRIVATE_KEY).
 *
 * `files` must be `{ path, contentBase64 }` objects, `path` resource-relative (e.g.
 * "fxmanifest.lua", "stuff/server/server.lua"). The exact key order and sort below is the
 * contract both apps/server (signer) and ingress.js (verifier, Part 3) must reproduce byte for
 * byte — any drift (different key order, different whitespace) breaks verification.
 */
export type UpdateBundleFile = { path: string; contentBase64: string };

/**
 * Deterministic byte encoding signed/verified for an update bundle: sort files by `path`
 * ascending (so upload order never matters), then JSON.stringify an object with `version` first
 * and `files` second, each file serialized as exactly `{ path, contentBase64 }` in that key
 * order — matches ingress.js's plain-Node JSON.stringify byte-for-byte, since JS object key
 * insertion order is preserved by both V8 (Node here) and whatever engine ingress.js's Part-3
 * verifier runs under, as long as both sides build the object with the same key order.
 */
export function canonicalBundleBytes(version: string, files: UpdateBundleFile[]): Buffer {
  const sortedFiles = [...files]
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    .map((f) => ({ path: f.path, contentBase64: f.contentBase64 }));
  return Buffer.from(JSON.stringify({ version, files: sortedFiles }));
}

/** Signs an update bundle with the server-held Ed25519 private key (PEM, PKCS8). Returns a
 *  base64 signature to store alongside the bundle (see VersionBundle.signature). */
export function signBundle(privateKeyPem: string, version: string, files: UpdateBundleFile[]): string {
  const bytes = canonicalBundleBytes(version, files);
  return edSign(null, bytes, privateKeyPem).toString("base64");
}

/** Verifies an update bundle's signature against the public key (PEM, SPKI). Used by this
 *  package's tests now; ingress.js (Part 3) mirrors this exact logic in plain Node. */
export function verifyBundleSignature(
  publicKeyPem: string,
  version: string,
  files: UpdateBundleFile[],
  signatureB64: string
): boolean {
  const bytes = canonicalBundleBytes(version, files);
  try {
    return edVerify(null, bytes, publicKeyPem, Buffer.from(signatureB64, "base64"));
  } catch {
    return false;
  }
}

/** WAILS-XXXX-XXXX-XXXX style license key, shown to the customer as their per-server credential. */
export function generateLicenseKey(): string {
  const group = () => randomBytes(2).toString("hex").toUpperCase();
  return `WAILS-${group()}-${group()}-${group()}`;
}

/** One-time redemption code, e.g. pasted into /dashboard/redeem. Visually distinct from a
 *  license key so support staff can tell them apart at a glance. */
export function generateRedemptionCode(): string {
  const group = () => randomBytes(2).toString("hex").toUpperCase();
  return `REDEEM-${group()}-${group()}-${group()}`;
}

/**
 * Ingress session tokens: issued by POST /license/:key/auth (gated by IP-pinning, not a
 * pre-shared secret — see Root-CLAUDE.md), then redeemed by opening the ingress-api's
 * WebSocket within 5 minutes. Once the socket is open, the token is consumed and the
 * connection itself is the trust boundary for the rest of that session — no per-message
 * signing needed. Plain random token, held only in Redis for the short pending window; never
 * needs to be recovered/decrypted, so no encryption-at-rest concern here.
 */
export function generateSessionToken(): string {
  return randomBytes(32).toString("hex");
}

/**
 * Customer-facing API keys (dashboard "API-Keys" page) — access key is public-ish (shown in
 * the UI), secret key is shown once and stored hashed.
 */
export function generateApiKeyPair(): { accessKey: string; secretKey: string } {
  return {
    accessKey: `wac_${randomBytes(16).toString("hex")}`,
    secretKey: `wsk_${randomBytes(24).toString("hex")}`,
  };
}

/**
 * Constant-time string comparison for shared-secret checks (e.g. the evidence-proxy's internal
 * token below). Unlike verifyPassword above — which always compares two hashes of the same known
 * length — a raw secret comparison can have mismatched lengths, and `timingSafeEqual` throws
 * rather than returning false in that case; a naive `try/catch` around it would leak the
 * length-mismatch case via a different code path. Compare `a` against itself first (always equal
 * length, so no throw) to keep the timing independent of the caller-supplied value's length, then
 * still report false — the "real" comparison only ever runs when lengths already match.
 */
export function constantTimeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) {
    timingSafeEqual(bufA, bufA);
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

/**
 * Shared secret between apps/ingress-api (raw evidence file storage) and apps/server (the
 * customer-facing auth proxy in front of it) — apps/server never serves evidence files directly,
 * it fetches them from ingress-api with this header so ingress-api's storage layer stays
 * unreachable to a browser directly. NOT a per-request/expiring credential (unlike the ingress
 * session-token or Ed25519 update-bundle patterns elsewhere in this codebase) — it's a fixed,
 * long-lived internal secret, acceptable specifically because it's service-to-service on a
 * private deployment boundary, not customer/client-facing. Falls back to a hardcoded dev value
 * outside production so local development needs no extra setup; returns null in production if
 * unset, which callers must treat as "evidence serving disabled" rather than silently allowing
 * unauthenticated access.
 */
export function getInternalEvidenceToken(): string | null {
  if (process.env.EVIDENCE_INTERNAL_TOKEN) return process.env.EVIDENCE_INTERNAL_TOKEN;
  return process.env.NODE_ENV === "production" ? null : "wails-local-dev-evidence-token";
}
