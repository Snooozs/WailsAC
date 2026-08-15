import { compareWailsVersions } from "@wails/types";

// Releases at and after the current updater generation are intentionally a closed runtime set.
// Packaging-only documents stay in dist/Wails for normal downloads but must never make a signed
// live-update bundle unconsumable by an already installed client.
export const UPDATE_RUNTIME_PATHS = [
  "fxmanifest.lua",
  "stuff/client/client.lua",
  "stuff/clientloader/clientloader.lua",
  "stuff/server/ingress.js",
  "stuff/server/server.lua",
  "stuff/shared/shared.js",
  "stuff/shared/shared.lua",
  "web/ui.html",
  "web/ui.js",
] as const;

const UPDATE_RUNTIME_PATH_SET = new Set<string>(UPDATE_RUNTIME_PATHS);
const FIXED_RUNTIME_BUNDLE_SINCE = "0.2.29";

type ReleaseWithBundle = {
  version: string;
  bundle?: { files?: unknown } | null;
};

export function isInstallableUpdateRelease(release: ReleaseWithBundle): boolean {
  const files = release.bundle?.files;
  if (!Array.isArray(files)) return false;

  // Old protocol generations had smaller path sets. They remain valid historical references;
  // only the current updater generation is held to the fixed nine-file contract.
  if (compareWailsVersions(release.version, FIXED_RUNTIME_BUNDLE_SINCE) < 0) return files.length > 0;
  if (files.length !== UPDATE_RUNTIME_PATHS.length) return false;

  const seen = new Set<string>();
  for (const file of files) {
    if (
      file === null
      || typeof file !== "object"
      || Array.isArray(file)
      || typeof (file as { path?: unknown }).path !== "string"
      || typeof (file as { contentBase64?: unknown }).contentBase64 !== "string"
    ) {
      return false;
    }
    const path = (file as { path: string }).path;
    if (!UPDATE_RUNTIME_PATH_SET.has(path) || seen.has(path)) return false;
    seen.add(path);
  }
  return seen.size === UPDATE_RUNTIME_PATHS.length;
}
