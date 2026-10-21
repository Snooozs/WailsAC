// Server runtime bench: boots Wails/stuff/server/server.lua in an emulated FXServer Lua runtime
// with a fake ingress.js and N simulated players, and reports CPU time and VM instructions per
// thread and per function (see scripts/bench/server-runtime/harness.lua for what is emulated and
// what is not).
//
//   npm run bench:server                       32 players, every detection on, 60s measured
//   npm run bench:server -- --players 64       more players
//   npm run bench:server -- --profile none     every detection off (the floor every server pays)
//   npm run bench:server -- --compare HEAD~3   same, plus the server.lua of another revision
//   npm run bench:server -- --seconds 90       measured seconds (the warmup until every player is
//                                              admitted is always discarded)
//   npm run bench:server -- --resources 50     plus 50 customer resources, each its own runtime with
//                                              shared.lua's server branch and a synthetic ESX-style
//                                              workload (scripts/bench/server-runtime/workload.lua);
//                                              runs once with and once without shared.lua and prints
//                                              the difference, i.e. what the instrumentation costs
//   npm run bench:server -- --resources 50 --shared on|off   only one of the two
//   npm run bench:server -- --total-resources 300  started resources on the server (default 250, most
//                                              live servers run 200-300); --resources is at most this - 74
//
// Every run also prints the boot phase (resource auth until the protection gate opens) and the
// per-join cost: the work tagged to a joining player from playerConnecting until its admission.
// Traffic rates for --resources come from BENCH_NET_RATE (per player), BENCH_LOCAL_RATE,
// BENCH_BROADCAST_RATE, BENCH_NATIVE_RATE, BENCH_CONVAR_RATE, BENCH_HTTP_RATE (per second).
//
// Needs curl, tar, make and a C compiler; scripts/bench/runtime-setup.mjs fetches Lua 5.4.7 and
// the Cfx runtime files once into node_modules/.cache (shared with bench:client). The policy
// snapshot comes from the Panel's own toLicensePolicySnapshot, so the bench follows the real catalog.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { cacheDir, prepareLuaRuntime, root, run } from "./bench/runtime-setup.mjs";

const harnessDir = path.join(root, "scripts", "bench", "server-runtime");

const args = process.argv.slice(2);
function option(name, fallback) {
  const index = args.indexOf(name);
  return index >= 0 && index + 1 < args.length ? args[index + 1] : fallback;
}
const players = Number(option("--players", "32"));
const measuredSeconds = Number(option("--seconds", "60"));
const compareRev = option("--compare", null);
const profile = option("--profile", "all");
const resources = Number(option("--resources", "0"));
const totalResources = Number(option("--total-resources", "250"));
const sharedMode = option("--shared", resources > 0 ? "both" : "on");
// A different shared.lua for the resource runtimes, e.g. the Luraph build in dist/ (load cost).
const sharedFile = option("--shared-file", null);
if (!["all", "none"].includes(profile)) throw new Error("--profile must be all or none");
// 2048 is FiveM's slot ceiling (OneSync); a server at that size is what the bench has to hold up to.
if (!Number.isInteger(players) || players < 1 || players > 2048) throw new Error("--players must be 1..2048");
if (!Number.isInteger(totalResources) || totalResources < 100 || totalResources > 2048) throw new Error("--total-resources must be 100..2048");
// 79 of the total are base resources and map streaming parts without a runtime of their own.
if (!Number.isInteger(resources) || resources < 0 || resources > totalResources - 74) throw new Error(`--resources must be 0..${totalResources - 74}`);
if (!["on", "off", "both"].includes(sharedMode)) throw new Error("--shared must be on, off or both");

const { luaBin, systemDir, cpath } = prepareLuaRuntime();

// Warmup: players connect BENCH_CONNECT_MS apart once the gate opens (250ms up to 64 players, 25ms
// above, so 2048 players are in after ~51s instead of ~8.5min), and admission takes several seconds.
const connectMs = Number(process.env.BENCH_CONNECT_MS || (players <= 64 ? "250" : "25"));
const warmupMs = Number(process.env.BENCH_WARMUP_MS || String(20000 + players * connectMs + 15000));

// Policy snapshot exactly as the Panel would build it for a license with every detection on (or
// off), DevMode off, for a resource version that receives the full catalog.
const dataDir = path.join(cacheDir, "data");
fs.mkdirSync(dataDir, { recursive: true });
const typesModule = path.join(root, "Panel/packages/types/src/index.ts");
// With BENCH_ENTITY_RATE the harness creates script-owned entities without an installer intent, which
// the spawn trio bans on sight. New licenses start with exactly these three off (NEW_LICENSE_DISABLED_
// DETECTIONS), so the entity scenario runs with them off too; the default run is unchanged.
const entityScenario = Number(process.env.BENCH_ENTITY_RATE || "0") > 0;
const policyFile = path.join(dataDir, `server-policy-${profile}${entityScenario ? "-entities" : ""}.lua`);
const snapshot = spawnSync(process.execPath, [
  "--experimental-strip-types",
  "--no-warnings",
  "--input-type=module",
  "-e",
  `
  const t = await import(${JSON.stringify("file://" + typesModule)});
  const enabled = ${JSON.stringify(profile === "all")};
  const configuration = Object.fromEntries(
    Object.keys(t.DEFAULT_LICENSE_CONFIGURATION).map((key) => [key, enabled]),
  );
  if (${JSON.stringify(entityScenario)}) {
    for (const key of ["SpawnVehicle", "SpawnPed", "SpawnObject"]) configuration[key] = false;
  }
  // Two bypass groups like a real server has them: staff (all detections; player 1 is a member)
  // and a scoped group. The harness derives player n's license as 40 hex digits of n.
  const license = (n) => "license:" + n.toString(16).padStart(40, "0");
  const staff = [license(1)];
  for (let i = 0; i < 24; i += 1) staff.push(license(0x100000 + i));
  const scoped = [];
  for (let i = 0; i < 12; i += 1) scoped.push(license(0x200000 + i));
  const settings = {
    DevMode: process.env.BENCH_DEVMODE === "1",
    BypassGroups: [
      { name: "Staff", enabled: true, identifiers: staff, aceObjects: [], detections: [], allDetections: true },
      { name: "Event team", enabled: true, identifiers: scoped, aceObjects: [], detections: ["NoClip", "Teleport", "AntiBlinkTeleport", "SpeedHack"], allDetections: false },
    ],
  };
  const raw = t.toLicensePolicySnapshot(
    { policyRevision: 1, configuration, settings, gameplayProofEnabled: false },
    "9.9.9",
  );
  // A list-backed toggle with an empty list is rejected by the resource; the Panel's own editor
  // never saves one, so neither does the bench.
  raw.configuration = t.disableLegacyDetectionsWithEmptyLists(raw.configuration, raw.legacyDetectionPolicy).configuration;
  const lua = (v) => Array.isArray(v) ? "{" + v.map(lua).join(",") + "}"
    : v === null || v === undefined ? "nil"
    : typeof v === "string" ? JSON.stringify(v)
    : (typeof v === "number" || typeof v === "boolean") ? String(v)
    : "{" + Object.entries(v).map(([k, x]) => "[" + JSON.stringify(k) + "]=" + lua(x)).join(",") + "}";
  process.stdout.write("return " + lua(raw) + "\\n");
  `,
], { encoding: "utf8", env: process.env });
if (snapshot.status !== 0) throw new Error(snapshot.stderr || "policy snapshot generation failed");
fs.writeFileSync(policyFile, snapshot.stdout);

function bench(serverFile, resourceDir, label, shared = "on", sharedPath = sharedFile ? path.resolve(sharedFile) : path.join(resourceDir, "stuff/shared/shared.lua")) {
  const result = spawnSync(luaBin, [
    path.join(harnessDir, "harness.lua"),
    serverFile,
    String(measuredSeconds + warmupMs / 1000),
    profile,
    String(players),
    policyFile,
    resourceDir,
  ], {
    encoding: "utf8",
    env: {
      ...process.env,
      LUA_CPATH: cpath,
      BENCH_SYSTEM_DIR: systemDir,
      BENCH_HOOK: process.env.BENCH_HOOK || "100",
      BENCH_WARMUP_MS: String(warmupMs),
      BENCH_CONNECT_MS: String(connectMs),
      BENCH_RESOURCES: String(resources),
      BENCH_TOTAL_RESOURCES: String(totalResources),
      BENCH_SHARED: shared,
      BENCH_SHARED_PATH: sharedPath,
      BENCH_WORKLOAD_PATH: path.join(harnessDir, "workload.lua"),
    },
    maxBuffer: 256 * 1024 * 1024,
  });
  if (result.stderr.trim()) process.stderr.write(result.stderr);
  console.log(`\n=== ${label} ===`);
  process.stdout.write(result.stdout);
  if (result.status !== 0) {
    console.error(`${label}: harness exited with ${result.status} - not a valid measurement`);
    process.exitCode = 1;
    return null;
  }
  const match = result.stdout.match(/CLASS instr\/s: virt=(\d+) jit=(\d+) novirt=(\d+) host=(\d+)/);
  const total = result.stdout.match(/TOTAL self: ([\d.]+) us\/s/);
  const res = result.stdout.match(/RESOURCES \d+ shared=\w+: shared-virt=(\d+) shared-novirt=(\d+) workload=(\d+) instr\/s; server\.lua run from resource threads \(exports\): virt=(\d+) jit=(\d+) novirt=(\d+)/);
  const cross = result.stdout.match(/CROSS calls\/s=([\d.]+); CreateThreadNow\/s: Wails=([\d.]+) resources=([\d.]+)/);
  if (!match) return null;
  return {
    virt: Number(match[1]), jit: Number(match[2]), novirt: Number(match[3]), host: Number(match[4]),
    us: total ? Number(total[1]) : NaN,
    sharedVirt: res ? Number(res[1]) : 0, sharedNovirt: res ? Number(res[2]) : 0, workload: res ? Number(res[3]) : 0,
    exportVirt: res ? Number(res[4]) + Number(res[5]) : 0, exportNovirt: res ? Number(res[6]) : 0,
    crossCalls: cross ? Number(cross[1]) : 0, nowWails: cross ? Number(cross[2]) : 0, nowResources: cross ? Number(cross[3]) : 0,
  };
}

const resourceDir = path.join(root, "Wails");
const serverFile = path.join(resourceDir, "stuff/server/server.lua");
if (resources > 0 && sharedMode === "both") {
  const on = bench(serverFile, resourceDir, `working tree, ${resources} resources with shared.lua`, "on");
  const off = bench(serverFile, resourceDir, `working tree, ${resources} resources without shared.lua`, "off");
  if (on && off) {
    const row = (name, a, b) => console.log(`  ${name.padEnd(44)} ${String(Math.round(b)).padStart(10)} ${String(Math.round(a)).padStart(10)} ${String(Math.round(a - b)).padStart(10)}`);
    console.log(`\nshared.lua instrumentation cost (${resources} resources, ${players} players), per second:`);
    console.log(`  ${"".padEnd(44)} ${"without".padStart(10)} ${"with".padStart(10)} ${"delta".padStart(10)}`);
    row("server.lua virtualized instr (virt+jit)", on.virt + on.jit, off.virt + off.jit);
    row("server.lua VM(NONE) instr", on.novirt, off.novirt);
    row("shared.lua virtualized instr", on.sharedVirt, off.sharedVirt);
    row("shared.lua VM(NONE) instr", on.sharedNovirt, off.sharedNovirt);
    row("workload instr (must not differ)", on.workload, off.workload);
    row("Cfx scheduler/host Lua instr", on.host, off.host);
    row("cross-runtime calls (msgpack round trips)", on.crossCalls, off.crossCalls);
    row("CreateThreadNow in resources", on.nowResources, off.nowResources);
  }
} else {
  const current = bench(serverFile, resourceDir, "working tree", sharedMode === "both" ? "on" : sharedMode);
  if (compareRev) compare(current);
}

function compare(current) {
  // server.lua and shared.lua of the other revision; BENCH_GIT names git when it is not on PATH.
  const git = process.env.BENCH_GIT || "git";
  const other = path.join(cacheDir, "server-compare.lua");
  const otherShared = path.join(cacheDir, "shared-compare.lua");
  fs.writeFileSync(other, run(git, ["-C", root, "show", `${compareRev}:Wails/stuff/server/server.lua`]));
  fs.writeFileSync(otherShared, run(git, ["-C", root, "show", `${compareRev}:Wails/stuff/shared/shared.lua`]));
  const previous = bench(other, resourceDir, compareRev, sharedMode === "both" ? "on" : sharedMode, otherShared);
  if (current && previous) {
    const virtualized = (r) => r.virt + r.jit;
    const delta = (virtualized(current) - virtualized(previous)) / virtualized(previous);
    console.log(
      `\nvirtualized VM instructions/s: ${compareRev} ${virtualized(previous)} -> working tree ${virtualized(current)}`
      + ` (${(delta * 100).toFixed(1)}%); self time ${previous.us.toFixed(0)} -> ${current.us.toFixed(0)} us/s`,
    );
    if (resources > 0) {
      console.log(
        `shared.lua instr/s: ${compareRev} virt=${previous.sharedVirt} novirt=${previous.sharedNovirt}`
        + ` -> working tree virt=${current.sharedVirt} novirt=${current.sharedNovirt};`
        + ` server.lua from resource threads: ${previous.exportVirt}/${previous.exportNovirt}`
        + ` -> ${current.exportVirt}/${current.exportNovirt}`,
      );
    }
  }
}
