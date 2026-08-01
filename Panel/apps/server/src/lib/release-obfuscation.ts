import {
  isLuraphObfuscatedLua,
  requiresLuaObfuscation,
  type UpdateBundleFile,
} from "@wails/types";

export function findUnobfuscatedLuaFiles(files: readonly UpdateBundleFile[]): string[] {
  return files
    .filter((file) =>
      requiresLuaObfuscation(file.path)
      && !isLuraphObfuscatedLua(Buffer.from(file.contentBase64, "base64").toString("utf8")))
    .map((file) => file.path)
    .sort((left, right) => left.localeCompare(right));
}
