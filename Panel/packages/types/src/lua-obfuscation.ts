const LURAPH_OUTPUT_PREFIX = /^--\s*This file was protected using Luraph Obfuscator v\d+(?:\.\d+)*\s+\[https:\/\/lura\.ph\/\]\s+return\s*\(\s*\{/;

export function requiresLuaObfuscation(path: string): boolean {
  const normalized = path.replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase();
  // clientloader.lua was exempted 2026-07 (a per-target Luraph VM stalled the auto clientloader's
  // first broker request). It now carries its own bounded readiness check (see AGENTS.md, "Resource
  // interlock") and is obfuscated like every other Lua file - Owner correction, 2026-09-26.
  return normalized.endsWith(".lua") && normalized !== "fxmanifest.lua";
}

export function isLuraphObfuscatedLua(source: string): boolean {
  const normalized = source.charCodeAt(0) === 0xfeff ? source.slice(1) : source;
  if (normalized.includes("\0")) return false;
  return LURAPH_OUTPUT_PREFIX.test(normalized.slice(0, 4096));
}
