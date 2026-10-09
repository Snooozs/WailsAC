// Runs the Luraph comparison workloads in the cached Lua 5.4.7 (the one bench:client builds).
//
//   node scripts/luraph-bench/run.mjs [--dir dist/luraph-bench] [--reps 5] [--scale 1] [--only <lua pattern>]
//                                     [--variant label=path ...]
//
// With no --variant it takes bench.plain.lua as the reference plus every out.<label>.lua in the folder
// (out.v14.lua, out.v15.lua, out.v15-eh.lua, ...), in a fixed order.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const args = process.argv.slice(2);
const option = (name, fallback) => {
  const at = args.indexOf(name);
  return at >= 0 && at + 1 < args.length ? args[at + 1] : fallback;
};
const dir = path.resolve(root, option("--dir", "dist/luraph-bench"));
const reps = option("--reps", "5");
const scale = option("--scale", "1");
const only = option("--only", "-");

const luaBin = path.join(root, "node_modules", ".cache", "wails-bench-client", "lua-5.4.7", "src", process.platform === "win32" ? "lua.exe" : "lua");
if (!fs.existsSync(luaBin)) {
  console.error(`No Lua at ${luaBin}. Run \`npm run bench:client -- --seconds 40\` once; it builds Lua 5.4.7 into node_modules/.cache.`);
  process.exit(1);
}

const variants = [];
const explicit = args.flatMap((arg, i) => (args[i - 1] === "--variant" ? [arg] : []));
if (explicit.length > 0) {
  for (const spec of explicit) {
    const [label, file] = [spec.slice(0, spec.indexOf("=")), spec.slice(spec.indexOf("=") + 1)];
    variants.push(`${label}=${path.resolve(root, file)}`);
  }
} else {
  const plain = path.join(dir, "bench.plain.lua");
  if (!fs.existsSync(plain)) {
    console.error(`${plain} is missing. Run \`node scripts/luraph-bench/build.mjs\` first.`);
    process.exit(1);
  }
  variants.push(`plain=${plain}`);
  const order = ["v14", "v14-li", "v15", "v15-eh"];
  const found = fs.readdirSync(dir)
    .map((name) => /^out\.(.+)\.lua$/.exec(name))
    .filter(Boolean)
    .map((m) => m[1])
    .sort((a, b) => (order.indexOf(a) < 0 ? 99 : order.indexOf(a)) - (order.indexOf(b) < 0 ? 99 : order.indexOf(b)) || a.localeCompare(b));
  if (found.length === 0) console.error("No out.<label>.lua files yet: measuring the unobfuscated reference against itself only.");
  for (const label of found) variants.push(`${label}=${path.join(dir, `out.${label}.lua`)}`);
}

const timeout = option("--timeout", "60");
const result = spawnSync(luaBin, [path.join(root, "scripts", "luraph-bench", "run.lua"), reps, only, scale, timeout, ...variants], {
  stdio: "inherit",
  cwd: root,
});
process.exit(result.status ?? 1);
