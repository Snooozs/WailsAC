// The shipped Lua files open with an LPH dev shim (defined only when LPH_OBFUSCATED is unset) so the
// Luraph attribute calls in a function body are harmless no-ops outside the obfuscated build. A test
// that loads one extracted function into a fresh Lua state never ran that header, so it installs the
// same globals in front of every chunk it compiles.
import { to_luastring } from "fengari";

export const LPH_DEV_SHIM = [
  "LPH_ATTRIBUTES = LPH_ATTRIBUTES or function() end",
  "VM = VM or function() end",
  "PRESET = PRESET or function() end",
  "ERROR_HANDLING = ERROR_HANDLING or function() end",
  "if NONE == nil then NONE = false end",
  "if FAST == nil then FAST = false end",
  "",
].join(" ");

// Bytes, not text: some vectors carry binary strings that must not be decoded and re-encoded.
const shimBytes = to_luastring(LPH_DEV_SHIM);
function withShim(source) {
  const bytes = source instanceof Uint8Array ? source : to_luastring(String(source));
  const out = new Uint8Array(shimBytes.length + bytes.length);
  out.set(shimBytes, 0);
  out.set(bytes, shimBytes.length);
  return out;
}

export function installDevShim(lauxlib) {
  const loadstring = lauxlib.luaL_loadstring;
  const dostring = lauxlib.luaL_dostring;
  lauxlib.luaL_loadstring = (L, source) => loadstring(L, withShim(source));
  lauxlib.luaL_dostring = (L, source) => dostring(L, withShim(source));
}
