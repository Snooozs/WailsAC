import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { lua, lauxlib, lualib, to_luastring } from "fengari";

// Run alone: node scripts/bench-heartbeat-mac.mjs <baseline-commit>
// Fengari measures the two source versions, not FXServer frame time or Luraph performance.
const baseline = process.argv[2];
assert.ok(baseline && !baseline.startsWith("-"), "Pass a baseline commit, e.g. 1c72a51");
const root = fileURLToPath(new URL("../", import.meta.url));
function macSource(source) {
  const start = source.indexOf("local POLY_LIMB_BITS = 13");
  const end = source.indexOf("\nend)", source.indexOf("local poly1305Mac =", start)) + 5;
  assert.ok(start >= 0 && end > start);
  return source.slice(start, end);
}

for (const side of ["client", "server"]) {
  const file = `Wails/stuff/${side}/${side}.lua`;
  const before = macSource(execFileSync("git", ["show", `${baseline}:${file}`], { cwd: root, encoding: "utf8" }));
  const after = macSource(fs.readFileSync(new URL(`../${file}`, import.meta.url), "utf8"));
  const script = `
    local LPH_ATTRIBUTES, VM, PRESET, ERROR_HANDLING = function() end, function() end, function() end, function() end
    local Trusted = { math = math, string = string, table = table }
    local before = (function() ${before} return poly1305Mac end)()
    local after = (function() ${after} return poly1305Mac end)()
    local key = string.rep(string.char(255), 32)
    local iterations = 100
    local function elapsed(fn, msg)
      local start = os.clock()
      for _ = 1, iterations do fn(msg, key) end
      return os.clock() - start
    end
    for _, size in ipairs({ 400, 450, 512 }) do
      local msg = string.rep('v9|heartbeat|', math.ceil(size / 13)):sub(1, size)
      assert(#msg == size)
      assert(before(msg, key) == after(msg, key))
      for _ = 1, 25 do before(msg, key); after(msg, key) end
      local old, new = {}, {}
      for round = 1, 9 do
        if round % 2 == 1 then
          old[round] = elapsed(before, msg); new[round] = elapsed(after, msg)
        else
          new[round] = elapsed(after, msg); old[round] = elapsed(before, msg)
        end
      end
      table.sort(old); table.sort(new)
      print(string.format('${side} %d bytes: median before %.3f ms/MAC, after %.3f ms/MAC (%.1f%% less)',
        size, old[5] * 1000 / iterations, new[5] * 1000 / iterations, (1 - new[5] / old[5]) * 100))
    end
  `;
  const state = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(state);
  try {
    assert.equal(lauxlib.luaL_dostring(state, to_luastring(script)), lua.LUA_OK, lua.lua_tojsstring(state, -1));
  } finally {
    lua.lua_close(state);
  }
}
