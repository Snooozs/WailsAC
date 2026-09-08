const LURAPH_OUTPUT_PREFIX = /^--\s*This file was protected using Luraph Obfuscator v\d+(?:\.\d+)*\s+\[https:\/\/lura\.ph\/\]\s+return\s*\(\s*\{/;

export function requiresLuaObfuscation(path: string): boolean {
  const normalized = path.replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase();
  return normalized.endsWith(".lua")
    && normalized !== "fxmanifest.lua"
    && normalized !== "stuff/clientloader/clientloader.lua";
}

export function isLuraphObfuscatedLua(source: string): boolean {
  const normalized = source.charCodeAt(0) === 0xfeff ? source.slice(1) : source;
  if (normalized.includes("\0")) return false;
  return LURAPH_OUTPUT_PREFIX.test(normalized.slice(0, 4096));
}
