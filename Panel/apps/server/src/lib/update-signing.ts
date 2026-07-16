import { signBundle, type UpdateBundleFile } from "@wails/crypto";

/**
 * Ed25519 private key for signing auto-updater bundles (Batch 3 #7) — see
 * routes/admin.ts's bundle-upload endpoint. Node's `--env-file` (used by the `dev`/`start`
 * scripts) already turns a double-quoted `"...\n...\n"` .env value into a real multi-line
 * string, but the `.replace` below is a defensive no-op fallback for any deploy mechanism that
 * hands the key over with the escape sequence still literal (e.g. a plain shell-exported env var
 * copied verbatim from `.env`).
 */
const UPDATE_SIGNING_PRIVATE_KEY = process.env.UPDATE_SIGNING_PRIVATE_KEY?.includes("\\n")
  ? process.env.UPDATE_SIGNING_PRIVATE_KEY.replace(/\\n/g, "\n")
  : process.env.UPDATE_SIGNING_PRIVATE_KEY;

export function isUpdateSigningConfigured(): boolean {
  return Boolean(UPDATE_SIGNING_PRIVATE_KEY);
}

/** Throws if UPDATE_SIGNING_PRIVATE_KEY isn't set — callers must check isUpdateSigningConfigured()
 *  (or handle the throw) before relying on a signed bundle ever reaching a client. */
export function signUpdateBundle(version: string, files: UpdateBundleFile[]): string {
  if (!UPDATE_SIGNING_PRIVATE_KEY) {
    throw new Error("UPDATE_SIGNING_PRIVATE_KEY is not configured");
  }
  return signBundle(UPDATE_SIGNING_PRIVATE_KEY, version, files);
}
