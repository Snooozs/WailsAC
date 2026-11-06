// v14 output opens its table with `return({`; v15 output with `return setmetatable({` (seen on v15.1 for the
// FiveM target, 2026-10-09). Both follow the same banner line, which plain or merely minified Lua never has.
const LURAPH_OUTPUT_PREFIX = /^--\s*This file was protected using Luraph Obfuscator v\d+(?:\.\d+)*\s+\[https:\/\/lura\.ph\/\]\s+return\s*(?:setmetatable\s*)?\(\s*\{/;

// scripts/shared-obfuscation.mjs writes exactly this line (its own WAILS_OBFUSCATOR_BANNER constant, kept
// equal to this one) for the two paths below, which are still built with the Wails Obfuscator, not Luraph.
// The text itself is a WailsAC-only cosmetic disguise since 2026-11-06 (Owner-Auftrag: don't advertise which
// tool was used) — the tool's own real "Protected by Wails Obfusactor" signature is suppressed with
// --no-header and replaced by the build script with this Luraph-sounding line instead; it does not need to
// (and does not) satisfy LURAPH_OUTPUT_PREFIX's stricter structural check above (that regex also demands the
// `return(`/`return setmetatable({` shape right after, which this file never has) - this constant's own
// literal-prefix check in isWailsObfuscatedLua, scoped to exactly these two paths, is what actually accepts
// it. The Luraph stamp must never be forged onto any OTHER path. clientloader.lua joined shared.lua here
// 2026-11-05 (same per-resource-load-cost reason shared.lua moved off Luraph 2026-11-02 — both are loaded
// into every/every-migrated customer resource individually).
const WAILS_OBFUSCATOR_BANNER = "-- This file was protected using Luraph Obfuscator v15.1 [https://lura.ph/]";
export const WAILS_OBFUSCATED_PATHS: ReadonlySet<string> = new Set([
  "stuff/shared/shared.lua",
  "stuff/clientloader/clientloader.lua",
]);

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

export function isWailsObfuscatedLua(path: string, source: string): boolean {
  const normalized = path.replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase();
  if (!WAILS_OBFUSCATED_PATHS.has(normalized)) return false;
  const withoutBom = source.charCodeAt(0) === 0xfeff ? source.slice(1) : source;
  if (withoutBom.includes("\0")) return false;
  return withoutBom.startsWith(`${WAILS_OBFUSCATOR_BANNER}\n`) || withoutBom.startsWith(`${WAILS_OBFUSCATOR_BANNER}\r\n`);
}
