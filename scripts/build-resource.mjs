#!/usr/bin/env node
// Build tooling ONLY — no resource runtime/detection logic lives here.
//
// Produces a production-staged copy of Wails/ in dist/Wails/. It is NOT deploy-ready until the two
// protected Luraph Lua chunks have been replaced by their manually generated outputs.
//
//   node scripts/build-resource.mjs          -> prod build (obfuscates all resource JS, default)
//   node scripts/build-resource.mjs --prod   -> same, explicit
//   node scripts/build-resource.mjs --dev    -> dev build, everything copied verbatim, into dist/Wails-dev
//                                               (never dist/Wails; override with --out <dir>)
//
// Obfuscation split (see AGENTS.md "Build & Obfuscation"):
//   - Wails/stuff/server/ingress.js  -> js-confuser (target=node), prod only.
//   - Wails/stuff/shared/shared.js   -> js-confuser (universal CFX/Node subset), prod only.
//   - Wails/web/ui.js                -> js-confuser (target=browser), prod only. Also contains the
//     secure-transport browser runtime (merged into this file 2026-07-22, see its own top-of-file
//     marker comments — was previously a separate web/secure-transport.js). Deliberately a LIGHTER
//     transform set than the server file — ui.js drives the multistream WebGL texture-parameter
//     trick (see AGENTS.md), an exact, timing-sensitive call sequence that has never been verified
//     against a real connected player even unobfuscated. controlFlowFlattening/deadCode restructure
//     execution order and are the transforms most likely to disturb that sequence, so they're left
//     off here.
//   - Wails/stuff/shared/shared.lua
//     Wails/stuff/clientloader/clientloader.lua -> Wails Obfuscator (see shared-obfuscation.mjs),
//     prod only, automatic. clientloader.lua joined shared.lua on this path 2026-11-05 (was on the
//     manual Luraph path below until then, for the same per-resource-load-cost reason shared.lua
//     moved off it 2026-11-02 — both are loaded into every/every-migrated customer resource
//     individually). --legacy-luraph (renamed from --shared-luraph the same day) keeps both of them
//     on the manual Luraph path instead; CI has no Wails Obfuscator binary, so
//     test-resource-artifact.mjs builds this way. clientloader.lua additionally gets --rename
//     (2026-11-06, CLIENTLOADER_OBFUSCATOR_FLAGS) on top of shared.lua's preset — safe for this one
//     file specifically, confirmed through the real-Lua scenario matrix; shared.lua stays without it
//     (see shared-obfuscation.mjs for both findings).
//   - Wails/stuff/client/client.lua
//     Wails/stuff/server/server.lua -> Luraph, MANUAL step. The user has no Luraph API key and runs
//       these two files through Luraph's web UI by hand before a real deploy (plus shared.lua and
//       clientloader.lua too, under --legacy-luraph). This script copies them verbatim into dist/
//       and prints/writes a checklist for that manual step; it does not attempt to call Luraph. The
//       sources are written in Luraph v15 syntax (function attributes) with a marked dev shim for
//       unobfuscated runs; the prod build also writes the upload-ready files to dist/luraph-v15/
//       (the sources with the dev shim stripped). dist/Wails keeps the unobfuscated originals so a
//       forgotten replacement is still caught by the release obfuscation check.
//
// This script does NOT sync anything to the FVM test server — that existing workflow
// (raw Wails/ -> resources/Wails/ for fast iteration) is unaffected and unrelated to dist/.

import { fileURLToPath } from "node:url";
import path from "node:path";
import fs from "node:fs";
import { builtinModules } from "node:module";
import vm from "node:vm";
import { build as esbuild } from "esbuild";
import JsConfuser from "js-confuser";
import { CLIENTLOADER_OBFUSCATOR_FLAGS, DEFAULT_OBFUSCATOR_FLAGS, defaultObfuscatorBin, obfuscateWithWailsObfuscator } from "./shared-obfuscation.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");

const SRC_DIR = path.join(REPO_ROOT, "Wails");
const RELEASE_OUT_DIR = path.join(REPO_ROOT, "dist", "Wails");
const OUT_DIR = resolveOutDir(process.argv.slice(2));
const V15_DIR = path.join(REPO_ROOT, "dist", "luraph-v15");
const WS_PACKAGE_DIR = path.join(REPO_ROOT, "node_modules", "ws");

const SERVER_JS_RELS = [
  path.join("stuff", "server", "ingress.js"),
];
const BROWSER_JS_RELS = [
  path.join("web", "ui.js"),
];
const SHARED_JS_RELS = [
  path.join("stuff", "shared", "shared.js"),
];
const SHARED_LUA_REL = path.join("stuff", "shared", "shared.lua");
const CLIENTLOADER_LUA_REL = path.join("stuff", "clientloader", "clientloader.lua");
// Both shared.lua and clientloader.lua go through the Wails Obfuscator by default (see
// shared-obfuscation.mjs), not Luraph; --legacy-luraph (renamed from --shared-luraph 2026-11-05,
// now that clientloader.lua joined shared.lua on this path) falls back to the old all-manual-Luraph
// flow for both — CI has no Wails Obfuscator binary, so test-resource-artifact.mjs builds this way.
const LEGACY_LURAPH = process.argv.includes("--legacy-luraph");
const LURAPH_FILES_REL = [
  path.join("stuff", "client", "client.lua"),
  path.join("stuff", "server", "server.lua"),
  ...(LEGACY_LURAPH ? [SHARED_LUA_REL, CLIENTLOADER_LUA_REL] : []),
];
const RUNTIME_STATE_RELS = new Set([
  path.normalize(path.join("stuff", "server", ".offline-ban-spool.json")),
  path.normalize(path.join("stuff", "server", ".offline-ban-spool.a.json")),
  path.normalize(path.join("stuff", "server", ".offline-ban-spool.b.json")),
  path.normalize(path.join("stuff", "server", ".offline-ban-spool.fault")),
]);
const RUNTIME_STATE_DIR_RELS = [
  path.normalize(path.join("stuff", "server", ".evidence-spool")),
];

function shouldCopyResourceEntry(sourcePath) {
  const relativePath = path.normalize(path.relative(SRC_DIR, sourcePath));
  return !RUNTIME_STATE_RELS.has(relativePath)
    && !RUNTIME_STATE_DIR_RELS.some((runtimeDirectory) =>
      relativePath === runtimeDirectory
      || relativePath.startsWith(`${runtimeDirectory}${path.sep}`))
    && !relativePath.endsWith(".wails-update-stage");
}

// Dev builds default to dist/Wails-dev and may never write into dist/Wails, the release candidate.
function resolveOutDir(argv) {
  const isDev = argv.includes("--dev");
  const flagIndex = argv.indexOf("--out");
  const requested = flagIndex === -1 ? (isDev ? "dist/Wails-dev" : "dist/Wails") : argv[flagIndex + 1];
  if (!requested || requested.startsWith("--")) throw new Error("--out needs a directory argument.");
  const resolved = path.resolve(REPO_ROOT, requested);
  if (isDev && resolved === RELEASE_OUT_DIR) {
    throw new Error("Dev builds must not write into dist/Wails (the release candidate). Use --out dist/Wails-dev.");
  }
  return resolved;
}

function parseMode(argv) {
  const hasDev = argv.includes("--dev");
  const hasProd = argv.includes("--prod");
  if (hasDev && hasProd) {
    throw new Error("Pass either --dev or --prod, not both.");
  }
  return hasDev ? "dev" : "prod"; // prod is the default
}

function countFiles(dir) {
  let count = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      count += countFiles(full);
    } else if (entry.isFile()) {
      count += 1;
    }
  }
  return count;
}

// js-confuser config for code that runs inside FXServer's embedded Node runtime.
// Still deliberately NOT using rgf/lock/tamperProtection/pack — those transforms are known to be
// more likely to break under non-standard Node embeddings (see AGENTS.md ingress.js notes on the
// JS<->Lua bridge being finicky about async timing). controlFlowFlattening/deadCode are pinned at
// their original moderate ratios on purpose: raising them (tried 0.75/0.4) made the obfuscated
// ingress.js hang indefinitely when run — scripts/test-resource-artifact.mjs catches this by
// actually executing the built artifact in a sandboxed vm context, do not skip that test after
// touching this config. Don't raise these two ratios again without re-running it.
// stringSplitting/stringConcealing/opaquePredicates/duplicateLiteralsRemoval/dispatcher/
// globalConcealing are off too: they added a fixed per-call cost to every export server.lua invokes
// (wailsIsConnected: 3.8us with this config, 139us in 0.3.54, 1106us in a rebuild - it varies per
// build). server.lua polls exports several times a second, so a real server spent ~13ms per poll
// and hitched for seconds with nobody online. Time an export before adding any of them back.
const JS_CONFUSER_OPTIONS = {
  target: "node",
  stringEncoding: true,
  stringSplitting: false,
  controlFlowFlattening: 0.5,
  deadCode: 0.2,
  identifierGenerator: "randomized",
  renameVariables: true,
  calculator: true,
  minify: true,
};

// Lighter than JS_CONFUSER_OPTIONS on purpose: browser code includes the timing-sensitive WebGL path.
// controlFlowFlattening/deadCode/dispatcher/rgf/flatten are left off (anything that restructures the
// call graph or execution order). stringSplitting/stringConcealing/opaquePredicates/
// duplicateLiteralsRemoval/globalConcealing are off too: the same set made the shared.js installer
// 100x slower, and in ui.js it sits on the NUI transport that carries heartbeats and every Auto
// Clientloader chunk (0.3.50-0.3.54: lagging join toast, first clientloader joiner kicked for
// desynchronized protection channels).
const JS_CONFUSER_BROWSER_OPTIONS = {
  target: "browser",
  stringEncoding: true,
  stringSplitting: false,
  identifierGenerator: "randomized",
  renameVariables: true,
  calculator: true,
  minify: true,
};

// shared.js is also the manifest installer worker, which ingress.js kills after 30s. With the
// stringSplitting/stringConcealing/opaquePredicates/duplicateLiteralsRemoval/globalConcealing set
// from JS_CONFUSER_BROWSER_OPTIONS a 120-resource install took 34.8s instead of 0.35s, so every
// real server failed with shared_installer_timeout (0.3.50-0.3.54). Keep this at the light config.
const JS_CONFUSER_SHARED_OPTIONS = {
  target: "node",
  stringEncoding: true,
  stringSplitting: false,
  identifierGenerator: "randomized",
  renameVariables: true,
  calculator: true,
  minify: true,
};

// js-confuser leaves multi-line template literals untouched, so these three script texts stayed readable in
// the built ingress.js. In the prod build they become plain string literals first, which stringEncoding then
// covers. The value is proven identical at build time (evaluated before and after); anything unexpected
// (interpolation, a cooked template with escapes, a missing constant) fails the build.
const FOLDED_SCRIPT_CONSTANTS = [
  "WORKER_PERMISSION_PROBE_SOURCE",
  "WINDOWS_WORKER_PERMISSION_REPAIR_SCRIPT",
  "POSIX_WORKER_PERMISSION_REPAIR_SCRIPT",
];

function foldScriptLiterals(source) {
  let folded = source;
  for (const name of FOLDED_SCRIPT_CONSTANTS) {
    // esbuild's minifySyntax joins neighbouring declarations (`const a = 1, NAME = ...`), so no keyword here.
    const pattern = new RegExp(`(\\b${name}\\s*=\\s*)(String\\.raw)?\`([^\`]*)\``);
    const match = folded.match(pattern);
    if (!match) throw new Error(`${name}: script literal not found in ingress.js; update FOLDED_SCRIPT_CONSTANTS`);
    const [whole, head, tag, body] = match;
    if (body.includes("${")) throw new Error(`${name}: script literal has an interpolation and cannot be folded`);
    if (!tag && body.includes("\\")) throw new Error(`${name}: untagged template with escapes cannot be folded safely`);
    const original = vm.runInNewContext(`${tag ?? ""}\`${body}\``);
    const literal = JSON.stringify(original);
    if (typeof original !== "string" || vm.runInNewContext(literal) !== original) {
      throw new Error(`${name}: folded literal does not evaluate to the original script`);
    }
    folded = folded.replace(whole, () => `${head}${literal}`);
  }
  return folded;
}

const NODE_BUILTINS = new Set(
  builtinModules.flatMap((name) => [name, name.replace(/^node:/, ""), `node:${name.replace(/^node:/, "")}`]),
);

async function bundleServerRuntime() {
  const wsManifestPath = path.join(WS_PACKAGE_DIR, "package.json");
  const wsLicensePath = path.join(WS_PACKAGE_DIR, "LICENSE");
  if (!fs.existsSync(wsManifestPath) || !fs.existsSync(wsLicensePath)) {
    throw new Error("Locked ws build dependency is incomplete. Run npm ci before building.");
  }
  const wsManifest = JSON.parse(fs.readFileSync(wsManifestPath, "utf8"));
  if (wsManifest.name !== "ws" || wsManifest.version !== "8.21.0") {
    throw new Error(`Unexpected ws build dependency: ${wsManifest.name}@${wsManifest.version}`);
  }

  const targetPath = path.join(OUT_DIR, SERVER_JS_RELS[0]);
  const bundleOutputPath = `${targetPath}.wails-build-output.js`;
  const bundleInput = fs.readFileSync(targetPath, "utf8");
  const wsVirtualNamespace = "wails-locked-ws";
  const lockedWsPlugin = {
    name: "wails-locked-ws",
    setup(build) {
      build.onResolve({ filter: /^ws$/ }, () => ({
        path: path.join(WS_PACKAGE_DIR, "index.js"),
        namespace: wsVirtualNamespace,
      }));
      build.onResolve({ filter: /^\./, namespace: wsVirtualNamespace }, (args) => {
        let resolved = path.resolve(path.dirname(args.importer), args.path);
        if (!path.extname(resolved)) resolved += ".js";
        return { path: resolved, namespace: wsVirtualNamespace };
      });
      build.onResolve({ filter: /.*/, namespace: wsVirtualNamespace }, (args) => {
        if (NODE_BUILTINS.has(args.path)) return { path: args.path, external: true };
        if (args.path === "bufferutil" || args.path === "utf-8-validate") {
          return { path: args.path, external: true };
        }
        return { errors: [{ text: `Unexpected locked ws dependency: ${args.path}` }] };
      });
      build.onLoad({ filter: /.*/, namespace: wsVirtualNamespace }, (args) => ({
        contents: fs.readFileSync(args.path, "utf8"),
        loader: "js",
        resolveDir: path.dirname(args.path),
      }));
    },
  };

  let result;
  let bundleCompleted = false;
  try {
    result = await esbuild({
      // Feeding the already-staged file through stdin avoids esbuild probing above the workspace
      // for an entry path on Windows. resolveDir still gives package imports one exact, trusted
      // root and the alias below pins `ws` to the locked dependency.
      stdin: {
        contents: bundleInput,
        resolveDir: REPO_ROOT,
        sourcefile: SERVER_JS_RELS[0].replaceAll("\\", "/"),
        loader: "js",
      },
      outfile: bundleOutputPath,
      absWorkingDir: REPO_ROOT,
      bundle: true,
      platform: "node",
      format: "cjs",
      target: "node22",
      legalComments: "none",
      minifySyntax: true,
      treeShaking: true,
      metafile: true,
      logLevel: "silent",
      plugins: [lockedWsPlugin],
      // ws conditionally loads native accelerators when present. Those optional packages would
      // reintroduce an unsigned, separately executable dependency before Lua's integrity preflight.
      // Pin the pure-JS paths so the final resource has exactly one executable server-JS artifact.
      define: {
        "process.env.WS_NO_BUFFER_UTIL": "true",
        "process.env.WS_NO_UTF_8_VALIDATE": "true",
      },
    });
    bundleCompleted = true;
  } finally {
    if (!bundleCompleted && fs.existsSync(bundleOutputPath)) fs.rmSync(bundleOutputPath);
  }

  const bundledInputs = Object.keys(result.metafile.inputs).map((input) => input.replaceAll("\\", "/"));
  if (!bundledInputs.some((input) => /(?:^|\/)node_modules\/ws\/index\.js$/.test(input))) {
    throw new Error("Server runtime bundle did not embed the locked ws entrypoint.");
  }

  const outputMetadata = Object.values(result.metafile.outputs)[0];
  const unexpectedExternal = outputMetadata.imports.find(
    (entry) => entry.external && !NODE_BUILTINS.has(entry.path),
  );
  if (unexpectedExternal) {
    throw new Error(`Unsigned external server runtime dependency remained: ${unexpectedExternal.path}`);
  }

  const bundledSource = fs.readFileSync(bundleOutputPath, "utf8");
  if (/\brequire\s*\(\s*["'](?:ws|bufferutil|utf-8-validate)["']\s*\)/.test(bundledSource)) {
    fs.rmSync(bundleOutputPath);
    throw new Error("Server runtime bundle still contains a loose WebSocket dependency.");
  }
  fs.renameSync(bundleOutputPath, targetPath);

  const thirdPartyNotice = [
    "Wails resource - third-party notices",
    "=====================================",
    "",
    `ws ${wsManifest.version}`,
    "",
    fs.readFileSync(wsLicensePath, "utf8").trim(),
    "",
  ].join("\n");
  fs.writeFileSync(path.join(OUT_DIR, "THIRD-PARTY-NOTICES.txt"), thirdPartyNotice, "utf8");
}

const OBFUSCATION_TODO_TEXT = `Wails resource — manual Luraph obfuscation checklist
=====================================================

ingress.js (including its bundled, pure-JS ws runtime), shared.js and ui.js (which now also contains
the secure-transport browser runtime) in this dist/ folder have ALREADY been obfuscated
automatically (js-confuser).

shared.lua and clientloader.lua are obfuscated automatically by Wails Obfuscator (the Wails-Obfuscator repo,
banner kept), unless this build ran with --legacy-luraph.

The protected Lua files below are still the VERBATIM source copies. Luraph is a paid web-based
service (no local API key configured for this build), so obfuscating them is a manual step:

__FILE_CHECKLIST__

Luraph v15 inputs were generated automatically by this build:

__V15_LIST__

Steps:
  1. Upload each file from dist/luraph-v15/ (NOT the dist/Wails copies: those still carry the dev shim,
     which v15 rejects) to Luraph's web UI (https://luraph.com) individually.
  2. Obfuscation Node: v15.1. Target Version: FiveM. The attributes (VM(NONE), PRESET(FAST),
     ERROR_HANDLING(false) at the top of each file) are already in the files, so Disable Line
     Information is not needed.
     Leave these OFF unless you have a concrete reason:
       - VM Compression: needs load/loadstring at runtime, which the bootstrap denies.
       - Use Debug Library: the public debug table is replaced by deny wrappers, so a VM that
         reaches for debug at runtime collides with the resource's own protection.
       - Intense VM Structure: pure runtime cost.
     v15 forces Static Environment; if a smoke test shows _G/_ENV rewrites misbehaving, that is
     the first suspect (AGENTS.md, "Arbeiten an client.lua", Falle 3).
     Verify the obfuscated output still loads under FXServer's fx_version 'cerulean' runtime
     before shipping - sanity-check in a local test server first.
  3. Download the obfuscated output for each file and REPLACE the corresponding verbatim file
     in this dist/Wails/ folder (same relative path, same filename):
__REPLACE_LIST__
  4. Only after all replacements are done is dist/Wails/ actually deploy-ready.

Do not deploy dist/Wails/ with the verbatim .lua files still in place — that ships unobfuscated
client/server logic.
`;

async function main() {
  const mode = parseMode(process.argv.slice(2));

  if (!fs.existsSync(SRC_DIR)) {
    throw new Error(`Source directory not found: ${SRC_DIR}`);
  }

  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(OUT_DIR), { recursive: true });
  // Runtime ban/evidence spool state belongs to one concrete FXServer installation. Never bake a
  // pending-ban queue, fault marker or raw player video into a distributable resource bundle.
  fs.cpSync(SRC_DIR, OUT_DIR, { recursive: true, filter: shouldCopyResourceEntry });
  // The WebSocket implementation must execute before Lua can ask the Panel for an integrity
  // verdict. Therefore it cannot remain a separately mutable node_modules tree. Embed the exact
  // lockfile-resolved ws implementation into the single ingress.js artifact in every build mode.
  await bundleServerRuntime();

  const fileCount = countFiles(OUT_DIR);

  if (mode === "dev") {
    fs.writeFileSync(
      path.join(OUT_DIR, "DEV-BUILD-UNOBFUSCATED-DO-NOT-DEPLOY.txt"),
      "Unobfuscated development build for the test box only.\nNever ship this to customers. The release stays obfuscated (dist/Wails).\n",
      "utf8",
    );
    console.log("=".repeat(70));
    console.log("WAILS RESOURCE BUILD — DEV MODE");
    console.log("UNOBFUSCATED DEV BUILD — do not deploy this to a production server.");
    console.log("=".repeat(70));
    console.log(`Source:  ${SRC_DIR}`);
    console.log(`Output:  ${OUT_DIR}`);
    console.log(`Files copied: ${fileCount}`);
    console.log("ingress.js runtime bundled: yes (ws embedded; no runtime node_modules)");
    console.log("resource JS obfuscated: no (dev mode)");
    console.log("=".repeat(70));
    return;
  }

  // --- prod mode ---
  for (const relativePath of SERVER_JS_RELS) {
    const targetPath = path.join(OUT_DIR, relativePath);
    const source = foldScriptLiterals(fs.readFileSync(targetPath, "utf8"));
    const result = await JsConfuser.obfuscate(source, JS_CONFUSER_OPTIONS);
    fs.writeFileSync(targetPath, result.code, "utf8");
  }

  for (const relativePath of BROWSER_JS_RELS) {
    const targetPath = path.join(OUT_DIR, relativePath);
    const source = fs.readFileSync(targetPath, "utf8");
    const result = await JsConfuser.obfuscate(source, JS_CONFUSER_BROWSER_OPTIONS);
    fs.writeFileSync(targetPath, result.code, "utf8");
  }

  for (const relativePath of SHARED_JS_RELS) {
    const targetPath = path.join(OUT_DIR, relativePath);
    const source = fs.readFileSync(targetPath, "utf8");
    const result = await JsConfuser.obfuscate(source, JS_CONFUSER_SHARED_OPTIONS);
    fs.writeFileSync(targetPath, result.code, "utf8");
  }

  // Upload-ready Luraph v15 files: the sources with the marked dev shim (it defines the attribute calls
  // for unobfuscated runs, and v15 reserves those names) stripped out. The v15 syntax itself is already
  // in the sources. A missing shim marker or a leftover v14 macro aborts the build (under --legacy-luraph,
  // clientloader.lua and shared.lua carry no attributes and are copied as they are).
  fs.rmSync(V15_DIR, { recursive: true, force: true });
  fs.mkdirSync(V15_DIR, { recursive: true });
  const DEV_SHIM = /-- BEGIN LPH DEV SHIM[^\n]*\n[\s\S]*?-- END LPH DEV SHIM\r?\n/;
  for (const relativePath of LURAPH_FILES_REL) {
    const name = path.basename(relativePath);
    const verbatim = fs.readFileSync(path.join(OUT_DIR, relativePath), "utf8");
    if (name === "clientloader.lua" || name === "shared.lua") {
      fs.writeFileSync(path.join(V15_DIR, name), verbatim);
      continue;
    }
    if (!DEV_SHIM.test(verbatim)) throw new Error(`${name}: the LPH dev shim markers are missing`);
    const upload = verbatim.replace(DEV_SHIM, "");
    if (/\bLPH_(?:NO_VIRTUALIZE|JIT_MAX|JIT|JIT_ULTRA|NO_UPVALUES)\s*\(/.test(upload)) {
      throw new Error(`${name}: a v14 macro call is left`);
    }
    if (!/^LPH_ATTRIBUTES\(ERROR_HANDLING\(false\)\)$/m.test(upload)) {
      throw new Error(`${name}: the file-level attribute line is missing`);
    }
    fs.writeFileSync(path.join(V15_DIR, name), upload);
  }

  if (!LEGACY_LURAPH) {
    const bin = process.env.WAILS_OBFUSCATOR_BIN || defaultObfuscatorBin(REPO_ROOT);
    // clientloader.lua gets --rename on top of the shared.lua preset (see shared-obfuscation.mjs for why
    // that is safe for this one file and not for shared.lua).
    for (const [rel, label, flags] of [
      [SHARED_LUA_REL, "shared.lua", DEFAULT_OBFUSCATOR_FLAGS],
      [CLIENTLOADER_LUA_REL, "clientloader.lua", CLIENTLOADER_OBFUSCATOR_FLAGS],
    ]) {
      const targetPath = path.join(OUT_DIR, rel);
      const source = fs.readFileSync(targetPath, "utf8");
      fs.writeFileSync(targetPath, obfuscateWithWailsObfuscator(source, { bin, flags, label }));
    }
  }

  const todoNames = LURAPH_FILES_REL.map((rel) => rel.split(path.sep).join("/"));
  const todoText = OBFUSCATION_TODO_TEXT
    .replace("__FILE_CHECKLIST__", todoNames.map((rel) => `  [ ] ${rel}`).join("\n"))
    .replace("__V15_LIST__", LURAPH_FILES_REL.map((rel) => `  dist/luraph-v15/${path.basename(rel)}`).join("\n"))
    .replace("__REPLACE_LIST__", todoNames.map((rel) => `       dist/Wails/${rel}`).join("\n"));
  fs.writeFileSync(path.join(OUT_DIR, "OBFUSCATION-TODO.txt"), todoText, "utf8");

  console.log("=".repeat(70));
  console.log("WAILS RESOURCE BUILD — PROD MODE");
  console.log("=".repeat(70));
  console.log(`Source:  ${SRC_DIR}`);
  console.log(`Output:  ${OUT_DIR}`);
  console.log(`Files copied: ${fileCount}`);
  console.log("ingress.js bundled + obfuscated: yes (ws embedded, js-confuser target=node)");
  console.log("shared.js obfuscated: yes (js-confuser universal CFX/Node subset)");
  console.log(LEGACY_LURAPH
    ? "shared.lua / clientloader.lua: left for the manual Luraph step (--legacy-luraph)"
    : `shared.lua obfuscated: yes (Wails Obfuscator, ${DEFAULT_OBFUSCATOR_FLAGS.join(" ")})\n`
      + `clientloader.lua obfuscated: yes (Wails Obfuscator, ${CLIENTLOADER_OBFUSCATOR_FLAGS.join(" ")})`);
  console.log(`ui.js (incl. secure-transport runtime) obfuscated: yes (js-confuser, target=browser)`);
  console.log("");
  console.log("!".repeat(70));
  console.log("MANUAL STEP REQUIRED — LURAPH OBFUSCATION (Lua)");
  console.log("!".repeat(70));
  console.log("The following files in dist/Wails are still VERBATIM source (with the dev shim).");
  console.log("Upload the matching Luraph v15 inputs from dist/luraph-v15/ (generated just now) to");
  console.log("Luraph's web UI (Node v15.1, FiveM), then replace these files in dist/Wails:");
  console.log("");
  for (const rel of LURAPH_FILES_REL) {
    console.log(`  [ ] ${path.join("dist", "Wails", rel)}  <-  ${path.join("dist", "luraph-v15", path.basename(rel))}`);
  }
  console.log("");
  console.log(`See ${path.join("dist", "Wails", "OBFUSCATION-TODO.txt")} for the full checklist.`);
  console.log(`Do NOT deploy dist/Wails/ until all ${LURAPH_FILES_REL.length} files above have been replaced.`);
  console.log("!".repeat(70));
}

main().catch((err) => {
  console.error("Build failed:", err);
  process.exitCode = 1;
});
