// Assembles Wails/main/** back into the two Lua files FXServer actually loads.
//
// WHY THIS EXISTS AT ALL. The shipped resource must contain exactly `stuff/client/client.lua` and
// `stuff/server/server.lua`: those paths are baked into server.lua's own integrity list, its update
// allowlist, ALLOWED_CLIENT_SCRIPTS, the Panel's publishRelease bundle, ingress-api's anti-crack
// check and the signature over the VersionBundle. Splitting the sources into per-detection files is
// therefore only possible as a source-level split with a concatenation step in front of the build -
// the artifact layout itself cannot change.
//
// THE INVARIANT. Concatenating the parts in order.json order must reproduce each output file
// byte-for-byte. Nothing is inserted between parts: no headers, no separators, no trailing newline
// fixups. That equality is the whole safety argument for the split - it proves no detection
// semantics moved - so `--check` is wired into `npm run test:security` and in front of every build.
//
// ORDER IS SECURITY-CRITICAL. The native invoker must be the first thing in the client chunk and the
// coroutine-enrollment seal the last (see AGENTS.md). order.json is the single authority for that
// sequence, and a part on disk that is missing from it - or listed but absent - is a hard error
// rather than a silently reordered chunk.
import fs from "node:fs";
import path from "node:path";
import { lua, lauxlib, to_luastring, to_jsstring } from "fengari";

export const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
export const MAIN = path.join(REPO, "Wails", "main");

export function readOrder() {
  return JSON.parse(fs.readFileSync(path.join(MAIN, "order.json"), "utf8"));
}

export function listPartsOnDisk(root = MAIN) {
  const found = new Set();
  const walk = (dir, prefix) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(path.join(dir, entry.name), rel);
      else if (entry.name.endsWith(".lua")) found.add(rel);
    }
  };
  walk(root, "");
  return found;
}

// A part nobody loads and a manifest entry nobody wrote are the two ways this layout fails
// silently: the first drops a detection out of the chunk, the second is a typo that only surfaces
// as a missing file at build time.
export function findManifestProblems(listed, onDisk) {
  const problems = [];
  for (const part of onDisk) {
    if (!listed.has(part)) problems.push(`Wails/main/${part} exists but is not in order.json - it would never be loaded`);
  }
  for (const part of listed) {
    if (!onDisk.has(part)) problems.push(`order.json lists ${part}, which does not exist`);
  }
  return problems.sort();
}

export function assemble(parts, readPart) {
  return parts.map((p) => readPart(p)).join("");
}

// A chunk that concatenates cleanly can still be unloadable: Lua caps a function at 200 active
// locals, and both files sit exactly on that limit today. Only a real compile catches that.
export function compileProblem(source, label) {
  const vm = lauxlib.luaL_newstate();
  const status = lauxlib.luaL_loadstring(vm, to_luastring(source));
  const message = status === lua.LUA_OK ? "" : to_jsstring(lua.lua_tostring(vm, -1));
  lua.lua_close(vm);
  return status === lua.LUA_OK ? null : `${label} does not compile: ${message}`;
}

export function firstDifference(a, b) {
  let i = 0;
  while (i < Math.min(a.length, b.length) && a[i] === b[i]) i++;
  return { byte: i, line: b.slice(0, i).split("\n").length };
}

function main() {
  const write = process.argv.includes("--write");
  const order = readOrder();
  const readPart = (p) => fs.readFileSync(path.join(MAIN, p), "utf8");

  const problems = findManifestProblems(new Set(Object.values(order).flat()), listPartsOnDisk());
  if (problems.length) {
    for (const p of problems) console.error(`  !! ${p}`);
    process.exit(1);
  }

  let failed = false;
  for (const [relative, parts] of Object.entries(order)) {
    const assembled = assemble(parts, readPart);
    const compile = compileProblem(assembled, relative);
    if (compile) {
      console.error(`  !! ${compile}`);
      failed = true;
      continue;
    }

    const target = path.join(REPO, "Wails", relative);
    const current = fs.existsSync(target) ? fs.readFileSync(target, "utf8") : null;

    if (write) {
      if (current === assembled) console.log(`  ${relative} unchanged (${parts.length} parts)`);
      else {
        fs.writeFileSync(target, assembled);
        console.log(`  ${relative} written from ${parts.length} parts`);
      }
      continue;
    }

    if (current !== assembled) {
      console.error(`  !! ${relative} differs from its parts - run: npm run build:lua`);
      if (current !== null) {
        const { byte, line } = firstDifference(current, assembled);
        console.error(`     first difference at byte ${byte} (line ${line}); on disk ${current.length} B, parts ${assembled.length} B`);
      }
      failed = true;
    } else {
      console.log(`  ${relative} matches its ${parts.length} parts (${assembled.length} B)`);
    }
  }
  process.exit(failed ? 1 : 0);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) main();
