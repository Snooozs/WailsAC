const LURAPH_OUTPUT_PREFIX = /^--\s*This file was protected using Luraph Obfuscator v\d+(?:\.\d+)*\s+\[https:\/\/lura\.ph\/\]\s+return\s*\(\s*\{/;

export function requiresLuaObfuscation(path: string): boolean {
  const normalized = path.replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase();
  if (!normalized.endsWith(".lua")) return false;
  // These two small cross-resource bootstraps execute once inside every managed resource. Luraph
  // virtualization multiplies the VM startup cost across the entire join-critical resource graph
  // and has caused silent request stalls / "Awaiting scripts" in production. They intentionally
  // remain readable; only the actual Wails client/server security chunks are shipped through
  // Luraph. Keep nested lookalike paths protected by matching the exact resource-relative names.
  return normalized !== "fxmanifest.lua"
    && normalized !== "stuff/shared/shared.lua"
    && normalized !== "stuff/clientloader/clientloader.lua";
}

export function isLuraphObfuscatedLua(source: string): boolean {
  const normalized = source.charCodeAt(0) === 0xfeff ? source.slice(1) : source;
  if (normalized.includes("\0")) return false;
  return LURAPH_OUTPUT_PREFIX.test(normalized.slice(0, 4096));
}
