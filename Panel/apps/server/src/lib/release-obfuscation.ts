import {
  isLuraphObfuscatedLua,
  isWailsObfuscatedLua,
  requiresLuaObfuscation,
  type UpdateBundleFile,
} from "@wails/types";

export function findUnobfuscatedLuaFiles(files: readonly UpdateBundleFile[]): string[] {
  return files
    .filter((file) => {
      if (!requiresLuaObfuscation(file.path)) return false;
      const source = Buffer.from(file.contentBase64, "base64").toString("utf8");
      return !isLuraphObfuscatedLua(source) && !isWailsObfuscatedLua(file.path, source);
    })
    .map((file) => file.path)
    .sort((left, right) => left.localeCompare(right));
}
