// Assembles the FiveM resource that runs the Luraph comparison inside FXServer:
//
//   node scripts/luraph-bench/package-fivem.mjs [--dir dist/luraph-bench]
//
// Writes dist/luraph-bench/fivem/luraph_bench/ with fxmanifest.lua, core.lua, runner.lua, a variants
// list, bench.plain.lua (the reference) and every out.<label>.lua found in the folder. Copy that folder
// into a test server's resources, `ensure luraph_bench`, then type `luraphbench` in the server console.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const args = process.argv.slice(2);
const dirIndex = args.indexOf("--dir");
const dir = path.resolve(root, dirIndex >= 0 ? args[dirIndex + 1] : "dist/luraph-bench");
const target = path.join(dir, "fivem", "luraph_bench");
fs.rmSync(target, { recursive: true, force: true });
fs.mkdirSync(target, { recursive: true });

const here = path.join(root, "scripts", "luraph-bench");
fs.copyFileSync(path.join(here, "core.lua"), path.join(target, "core.lua"));
fs.copyFileSync(path.join(here, "fivem-runner.lua"), path.join(target, "runner.lua"));
fs.copyFileSync(path.join(dir, "bench.plain.lua"), path.join(target, "bench.plain.lua"));

const order = ["v14", "v14-li", "v14-noenv", "v15", "v15-eh", "tune-a", "tune-b", "tune-virt", "tune-rawall", "trivial-v14", "trivial-v15"];
const labels = fs.readdirSync(dir)
  .map((name) => /^out\.(.+)\.lua$/.exec(name))
  .filter(Boolean)
  .map((m) => m[1])
  .sort((a, b) => (order.indexOf(a) < 0 ? 99 : order.indexOf(a)) - (order.indexOf(b) < 0 ? 99 : order.indexOf(b)) || a.localeCompare(b));
const variants = [{ label: "plain", file: "bench.plain.lua" }];
for (const label of labels) {
  fs.copyFileSync(path.join(dir, `out.${label}.lua`), path.join(target, `out.${label}.lua`));
  variants.push({ label, file: `out.${label}.lua` });
}
fs.writeFileSync(
  path.join(target, "variants.lua"),
  `return {\n${variants.map((v) => `  { label = '${v.label}', path = '${v.file}' },`).join("\n")}\n}\n`,
);
fs.writeFileSync(
  path.join(target, "fxmanifest.lua"),
  `fx_version 'cerulean'\ngame 'gta5'\nlua54 'yes'\n\nauthor 'Wails'\ndescription 'Luraph v14 vs v15 comparison workloads (measurement only)'\nversion '0.0.1'\n\nserver_scripts {\n  'core.lua',\n  'runner.lua',\n}\n`,
);

console.log(`Resource written to ${path.relative(root, target)}`);
for (const v of variants) console.log(`  ${v.label.padEnd(10)} ${v.file}`);
