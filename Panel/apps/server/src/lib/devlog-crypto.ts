import crypto from "node:crypto";

/**
 * Decrypts a DevLogBatch envelope (see Wails/stuff/server/ingress.js's encryptDevLogBatch for the
 * matching encrypt side). DEVLOG_PRIVATE_KEY must never be committed or shipped anywhere - it's
 * the only thing that can read staff-only devlog content, and it is deliberately NOT present in
 * apps/ingress-api (which only stores the ciphertext) - only here, decrypted on demand when a
 * User.isAdmin staffer actually opens the devlogs view (see routes/admin.ts).
 */
export interface DevLogEntry {
  severity: string;
  message: string;
  atMs: number;
}

// .env files don't handle literal multi-line values well - same convention as
// UPDATE_SIGNING_PRIVATE_KEY (lib/update-signing.ts): store with escaped \n, un-escape here.
const DEVLOG_PRIVATE_KEY = process.env.DEVLOG_PRIVATE_KEY?.includes("\\n")
  ? process.env.DEVLOG_PRIVATE_KEY.replace(/\\n/g, "\n")
  : process.env.DEVLOG_PRIVATE_KEY;

export function isDevLogDecryptionConfigured(): boolean {
  return Boolean(DEVLOG_PRIVATE_KEY);
}

let parsedPrivateKey: { pem: string; key: crypto.KeyObject } | undefined;

function devLogPrivateKeyObject(pem: string): crypto.KeyObject {
  if (parsedPrivateKey?.pem !== pem) parsedPrivateKey = { pem, key: crypto.createPrivateKey(pem) };
  return parsedPrivateKey.key;
}

export function decryptDevLogBatch(envelope: {
  encryptedKey: string;
  iv: string;
  ciphertext: string;
  authTag: string;
}): DevLogEntry[] {
  const privateKey = DEVLOG_PRIVATE_KEY;
  if (!privateKey) throw new Error("DEVLOG_PRIVATE_KEY is not configured");

  const aesKey = crypto.privateDecrypt(
    { key: devLogPrivateKeyObject(privateKey), padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" },
    Buffer.from(envelope.encryptedKey, "base64")
  );
  const decipher = crypto.createDecipheriv("aes-256-gcm", aesKey, Buffer.from(envelope.iv, "base64"));
  decipher.setAuthTag(Buffer.from(envelope.authTag, "base64"));
  const plaintext = Buffer.concat([decipher.update(Buffer.from(envelope.ciphertext, "base64")), decipher.final()]);
  aesKey.fill(0);

  const parsed = JSON.parse(plaintext.toString("utf8"));
  if (!Array.isArray(parsed)) throw new Error("decrypted devlog batch was not an array");
  return parsed;
}
