const LURAPH_OUTPUT_PREFIX = /^--\s*This file was protected using Luraph Obfuscator v\d+(?:\.\d+)*\s+\[https:\/\/lura\.ph\/\]\s+return\s*\(\s*\{/;

export function requiresLuaObfuscation(path: string): boolean {
  const normalized = path.replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase();
  if (!normalized.endsWith(".lua")) return false;
  // shared.lua is the broad cross-resource integration shim and intentionally remains readable.
  // clientloader.lua is protected: its runtime is designed around LPH_NO_VIRTUALIZE scheduler
  // boundaries and a non-yielding SetTimeout state machine, so publishing a readable fallback
  // would silently reintroduce an unprotected production loader. Keep nested lookalike paths
  // protected by matching the exact resource-relative name.
  return normalized !== "fxmanifest.lua"
    && normalized !== "stuff/shared/shared.lua";
}

export function isLuraphObfuscatedLua(source: string): boolean {
  const normalized = source.charCodeAt(0) === 0xfeff ? source.slice(1) : source;
  if (normalized.includes("\0")) return false;
  return LURAPH_OUTPUT_PREFIX.test(normalized.slice(0, 4096));
}
