import { randomBytes, timingSafeEqual, scrypt as scryptCallback } from "node:crypto";
import { promisify } from "node:util";
import { hash as argon2Hash, verify as argon2Verify } from "@node-rs/argon2";

const scrypt = promisify(scryptCallback);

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
