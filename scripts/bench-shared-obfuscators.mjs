#!/usr/bin/env node
// Measures every Wails Obfuscator method in the real Lua 5.4 that bench:client builds.
//
// Table 1, on shared.lua: obfuscation time, output size, load cost of the file (compile + run of the chunk,
// paid once per instrumented resource at every start), cost per call of the wrapped client paths (native, local
// event, server event; scripts/diff-shared-real-lua-driver.lua in SHARED_BENCH mode) and whether the result still
// behaves like the source in the scenario matrix (scripts/diff-shared-real-lua.mjs, client and server).
// Table 2, on a generic CPU-bound workload (scripts/bench/obfuscator-workload.lua): raw speed of each method.
//
//   node scripts/bench-shared-obfuscators.mjs [--runs 3] [--only "name,name"] [--json out.json]
//
// Not part of test:security (timings). Numbers are relative to the plain source on the same machine and only
// valid for the PUC Lua 5.4 of the bench, not for FXServer's LuaGLM or Luraph.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { prepareLuaRuntime, root } from "./bench/runtime-setup.mjs";
import { defaultObfuscatorBin, inputForWailsObfuscator } from "./shared-obfuscation.mjs";

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 && index + 1 < args.length ? args[index + 1] : fallback;
};
const runs = Number(option("--runs", "3"));
const only = option("--only", "").split(",").filter(Boolean);
const jsonOut = option("--json", "");
const workloadOnly = args.includes("--workload-only");
const sharedOnly = args.includes("--shared-only");

const BIND = "WAILS_BENCH_BIND=Q7xpL2vR9zKm4wT8nHs3Yd6F";
const BASE = ["--target", "fivem", "--no-header"];
const METHODS = [
  { name: "default (strings+hex numbers)", flags: [] },
  { name: "--encstr", flags: ["--encstr"] },
  { name: "--rename", flags: ["--rename"] },
  { name: "--rename --encstr", flags: ["--rename", "--encstr"] },
  { name: "--rename --encstr --volatile-consts (not shipped, --rename changes behaviour, see shared-obfuscation.mjs)", flags: ["--rename", "--encstr", "--volatile-consts"] },
  { name: "--encstr --volatile-consts --minify (shipped)", flags: ["--encstr", "--volatile-consts", "--minify"] },
  { name: "--pack", flags: ["--pack"] },
  { name: "--vm", flags: ["--vm"] },
  { name: "--vm --encstr", flags: ["--vm", "--encstr"] },
  { name: "--vm --no-strings", flags: ["--vm", "--no-strings", "--no-numbers"] },
  { name: "--max", flags: ["--max"] },
  { name: "--max (CFF off)", flags: ["--max"], env: { WAILS_CFF: "0" } },
  { name: "--max (CFF+op-rotate off)", flags: ["--max"], env: { WAILS_CFF: "0", WAILS_OP_ROTATE: "0" } },
  { name: "--max --nest", flags: ["--max", "--nest"] },
  { name: "--max --vm2", flags: ["--max", "--vm2"] },
  { name: "--max --lazy-handlers", flags: ["--max", "--lazy-handlers"] },
  { name: "--max --volatile-consts", flags: ["--max", "--volatile-consts"] },
  { name: "--max --bind", flags: ["--max", "--bind", BIND], bind: BIND },
  { name: "--production --bind", flags: ["--production", "--bind", BIND, "--strict-bind"], bind: BIND },
].filter((method) => only.length === 0 || only.includes(method.name));

const bin = process.env.WAILS_OBFUSCATOR_BIN || defaultObfuscatorBin(root);
if (!fs.existsSync(bin)) {
  console.error(`Wails Obfuscator binary not found at ${bin} (cargo build --release in the Wails-Obfuscator repo, or WAILS_OBFUSCATOR_BIN).`);
  process.exit(2);
}
const { luaBin } = prepareLuaRuntime();
const here = path.dirname(fileURLToPath(import.meta.url));
const driver = path.join(here, "diff-shared-real-lua-driver.lua");
const diffTool = path.join(here, "diff-shared-real-lua.mjs");
const workloadPath = path.join(here, "bench", "obfuscator-workload.lua");
const work = fs.mkdtempSync(path.join(os.tmpdir(), "wails-shared-obf-bench-"));
const sourcePath = path.join(root, "Wails", "stuff", "shared", "shared.lua");
const source = fs.readFileSync(sourcePath, "utf8");

const firstLine = (text) => `${text}`.trim().split("\n")[0].replace(/^.*?(?:driver\.lua:\d+|lua\.exe): /, "").slice(0, 140);

function measure(file, bind) {
  const best = {};
  for (let run = 0; run < runs; run += 1) {
    const result = spawnSync(luaBin, [driver, file, "plain"], {
      encoding: "utf8",
      timeout: 300000,
      env: { ...process.env, SHARED_BENCH: "1", ...(bind ? { SHARED_BENCH_BIND: bind } : {}) },
    });
    if (result.status !== 0) return { error: firstLine(result.stderr || result.stdout || "driver failed") };
    const pairs = `${result.stdout}`.split(/\s*\|\s*|\n/).map((part) => part.trim().split(" ")).filter((pair) => pair.length === 2);
    for (const [key, raw] of pairs) {
      const value = Number(raw);
      best[key] = key in best ? Math.min(best[key], value) : value;
    }
  }
  return best;
}

function equivalent(file, bind) {
  const outcome = [];
  for (const side of ["client", "server"]) {
    const result = spawnSync(process.execPath, [diffTool, sourcePath, file, "--side", side], {
      encoding: "utf8",
      timeout: 300000,
      maxBuffer: 64 * 1024 * 1024,
      env: { ...process.env, ...(bind ? { SHARED_BENCH_BIND: bind } : {}) },
    });
    const last = `${result.stdout}`.trim().split("\n").pop() || "";
    const differing = last.match(/^(\d+) of \d+ scenarios differ/);
    outcome.push(result.status === 0 ? "=" : differing ? `${differing[1]} differ` : "broken");
  }
  return outcome.join(" / ");
}

function workload(file, bind) {
  let best = Infinity;
  let wall = Infinity;
  const [bindName, bindValue] = bind ? bind.split("=") : [];
  for (let run = 0; run < runs; run += 1) {
    const luaArgs = bind ? ["-e", `${bindName}='${bindValue}'`, file] : [file];
    const started = process.hrtime.bigint();
    const result = spawnSync(luaBin, luaArgs, { encoding: "utf8", timeout: 600000 });
    const elapsed = Number(process.hrtime.bigint() - started) / 1e6;
    const done = Number(`${result.stdout}`.match(/work_ms ([\d.]+)/)?.[1]);
    if (result.status !== 0 || !Number.isFinite(done)) return { error: firstLine(result.stderr || result.stdout) || `exit ${result.status}` };
    best = Math.min(best, done);
    wall = Math.min(wall, elapsed);
  }
  return { work: best, wall };
}

const rows = [];
const workloadRows = [];
const baselineFile = path.join(work, "baseline.lua");
fs.writeFileSync(baselineFile, inputForWailsObfuscator(source));
const workloadBase = sharedOnly ? { work: NaN, wall: NaN } : workload(workloadPath);
if (!sharedOnly) workloadRows.push({ name: "plain", bytes: fs.statSync(workloadPath).size, ...workloadBase });
const baseline = workloadOnly ? {} : measure(baselineFile);
if (!workloadOnly) if (!workloadOnly) rows.push({ name: "source", bytes: Buffer.byteLength(source), obfMs: 0, ...measure(sourcePath), equal: "reference" });
if (!workloadOnly) rows.push({ name: "stripped, no obfuscation (baseline)", bytes: fs.statSync(baselineFile).size, obfMs: 0, ...baseline, equal: equivalent(baselineFile) });

for (const [index, method] of METHODS.entries()) {
  const row = { name: method.name };
  const out = path.join(work, `${index}.lua`);
  if (!workloadOnly) {
  const started = process.hrtime.bigint();
  const result = spawnSync(bin, [baselineFile, "-o", out, ...BASE, ...method.flags], {
    encoding: "utf8",
    timeout: 300000,
    env: { ...process.env, ...(method.env || {}) },
  });
  row.obfMs = Number(process.hrtime.bigint() - started) / 1e6;
  if (result.status !== 0 || !fs.existsSync(out)) {
    row.error = `${result.stderr || result.stdout}`.trim().split("\n").find((line) => /--|error|fehler|abgelehnt|refus|reject/i.test(line))?.trim().slice(0, 140) || `exit ${result.status}`;
  } else {
    const wrapped = path.join(work, `${index}-w.lua`);
    fs.copyFileSync(out, wrapped);
    row.bytes = fs.statSync(wrapped).size;
    const metrics = measure(wrapped, method.bind);
    if (metrics.error) row.error = `runtime: ${metrics.error}`;
    else Object.assign(row, metrics);
    row.equal = row.error ? "-" : equivalent(wrapped, method.bind);
  }
  rows.push(row);
  }
  if (sharedOnly) continue;

  const workloadOut = path.join(work, `${index}-workload.lua`);
  const workloadResult = spawnSync(bin, [workloadPath, "-o", workloadOut, ...BASE, ...method.flags], {
    encoding: "utf8",
    timeout: 300000,
    env: { ...process.env, ...(method.env || {}) },
  });
  workloadRows.push(
    workloadResult.status === 0 && fs.existsSync(workloadOut)
      ? { name: method.name, bytes: fs.statSync(workloadOut).size, ...workload(workloadOut, method.bind) }
      : { name: method.name, error: "obfuscation failed" },
  );
}

fs.rmSync(work, { recursive: true, force: true });

const ratio = (value, reference) => (Number.isFinite(value) && reference ? `${(value / reference).toFixed(2)}x` : "-");
const baseLoad = (baseline.load_compile_ms ?? 0) + (baseline.load_run_ms ?? 0);
const lines = [
  "| method | obfuscate | size | load (compile+run) | native call | local event | server event | vs baseline (native/event/server/load) | same as source (client / server) |",
  "|---|---|---|---|---|---|---|---|---|",
];
for (const row of rows) {
  if (row.error) {
    lines.push(`| ${row.name} | ${row.obfMs.toFixed(0)} ms | - | - | - | - | - | - | ${row.error} |`);
    continue;
  }
  const star = row.equal === "= / =" || row.equal === "reference" ? "" : "*";
  const load = (row.load_compile_ms ?? 0) + (row.load_run_ms ?? 0);
  lines.push(
    `| ${row.name} | ${row.obfMs.toFixed(0)} ms | ${(row.bytes / 1024).toFixed(0)} KiB | ${load.toFixed(2)} ms | ${row.ns_native}${star} ns | ${row.ns_event}${star} ns | ${row.ns_server_event}${star} ns | `
    + `${ratio(row.ns_native, baseline.ns_native)} / ${ratio(row.ns_event, baseline.ns_event)} / ${ratio(row.ns_server_event, baseline.ns_server_event)} / ${ratio(load, baseLoad)} | ${row.equal} |`,
  );
}
console.log("shared.lua (call numbers marked * are not comparable: the wrappers are not active there, see the last column)\n");
console.log(lines.join("\n"));

const workloadLines = [
  "",
  "Generic CPU-bound workload (scripts/bench/obfuscator-workload.lua): calls, closures, tables, strings, metatables",
  "",
  "| method | size | work | vs plain | process wall (incl. load) | wall vs plain |",
  "|---|---|---|---|---|---|",
];
for (const row of workloadRows) {
  workloadLines.push(
    row.error
      ? `| ${row.name} | - | - | - | - | ${row.error} |`
      : `| ${row.name} | ${(row.bytes / 1024).toFixed(1)} KiB | ${row.work.toFixed(0)} ms | ${ratio(row.work, workloadBase.work)} | ${row.wall.toFixed(0)} ms | ${ratio(row.wall, workloadBase.wall)} |`,
  );
}
console.log(workloadLines.join("\n"));
if (jsonOut) fs.writeFileSync(jsonOut, JSON.stringify({ shared: rows, workload: workloadRows }, null, 2));
