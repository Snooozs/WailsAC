/** Exactly what generateApiKeyPair (@wails/crypto) mints: `wac_` + 16 random bytes in hex and `wsk_`
 * + 24 random bytes in hex. Anything else cannot be a real key, so /v1 turns it away before a
 * database lookup or an Argon2 verification is spent on it. */
export const API_ACCESS_KEY_PATTERN = /^wac_[0-9a-f]{32}$/;
export const API_SECRET_KEY_PATTERN = /^wsk_[0-9a-f]{48}$/;

export function hasApiKeyShape(accessKey: string, secretKey: string): boolean {
  return API_ACCESS_KEY_PATTERN.test(accessKey) && API_SECRET_KEY_PATTERN.test(secretKey);
}
