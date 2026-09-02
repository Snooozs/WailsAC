import { readFileSync } from "node:fs";
import { lua, lauxlib, lualib, to_luastring } from "fengari";

// Real compile, not a lint pass: the 200-active-locals-per-function limit and
// any scope mistake only show up here (AGENTS.md, "Arbeiten an client.lua").
const files = process.argv.slice(2);
let failed = false;
for (const file of files) {
  const source = readFileSync(file, "utf8");
  const L = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(L);
  const status = lauxlib.luaL_loadbuffer(
    L,
    to_luastring(source),
    null,
    to_luastring("@" + file)
  );
  if (status !== lua.LUA_OK) {
    console.log(`FAIL ${file}: ${lua.lua_tojsstring(L, -1)}`);
    failed = true;
  } else {
    console.log(`ok   ${file} (${source.split("\n").length} lines)`);
  }
}
process.exit(failed ? 1 : 0);
