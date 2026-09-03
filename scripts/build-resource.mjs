#!/usr/bin/env node
// Build tooling ONLY — no resource runtime/detection logic lives here.
//
// Produces a production-staged copy of Wails/ in dist/Wails/. It is NOT deploy-ready until the
// three protected Lua chunks have been replaced by their manually generated Luraph outputs.
//
//   node scripts/build-resource.mjs          -> prod build (obfuscates all resource JS, default)
//   node scripts/build-resource.mjs --prod   -> same, explicit
//   node scripts/build-resource.mjs --dev    -> dev build, everything copied verbatim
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
//   - Wails/stuff/client/client.lua
//     Wails/stuff/server/server.lua
//     Wails/stuff/shared/shared.lua -> Luraph, MANUAL step. The user has no Luraph API key and
//       runs these three files through Luraph's web UI by hand before a real deploy. This script
//       copies them verbatim into dist/ and prints/writes a checklist for that manual step; it
//       does not attempt to call Luraph.
//   - Wails/stuff/clientloader/clientloader.lua -> deliberately stays VERBATIM. It is a tiny
//       bootstrap copied into every managed target resource. Virtualizing it once per target was
//       the root cause of a silent request-loop stall and "Awaiting scripts". Do not Luraph it.
//
// This script does NOT sync anything to the FVM test server — that existing workflow
// (raw Wails/ -> resources/Wails/ for fast iteration) is unaffected and unrelated to dist/.

import { fileURLToPath } from "node:url";
import path from "node:path";
import fs from "node:fs";
import { builtinModules } from "node:module";
import { build as esbuild } from "esbuild";
import JsConfuser from "js-confuser";
import { LUA_CHUNKS, assembledPathFor } from "./lua-chunk-paths.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");

const SRC_DIR = path.join(REPO_ROOT, "Wails");
const OUT_DIR = path.join(REPO_ROOT, "dist", "Wails");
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
const LURAPH_FILES_REL = [
  path.join("stuff", "client", "client.lua"),
  path.join("stuff", "server", "server.lua"),
  path.join("stuff", "shared", "shared.lua"),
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
// Wails/main/ holds the split Lua sources that scripts/build-lua-sources.mjs concatenates into
// stuff/client/client.lua and stuff/server/server.lua. Those parts are the same code the Luraph
// step is meant to protect, so shipping them beside the obfuscated output would hand every
// customer the plaintext anticheat. They are also absent from the integrity file list and the
// signed bundle, so an artifact carrying them would not match its own manifest.
const SOURCE_ONLY_DIR_RELS = [
  path.normalize("main"),
];

function shouldCopyResourceEntry(sourcePath) {
  const relativePath = path.normalize(path.relative(SRC_DIR, sourcePath));
  const withinDirectory = (directory) =>
    relativePath === directory || relativePath.startsWith(`${directory}${path.sep}`);
  return !RUNTIME_STATE_RELS.has(relativePath)
    && !RUNTIME_STATE_DIR_RELS.some(withinDirectory)
    && !SOURCE_ONLY_DIR_RELS.some(withinDirectory)
    && !relativePath.endsWith(".wails-update-stage");
}

// Shipping a resource whose two Lua chunks are missing would produce an artifact that fails its own
// integrity check on the customer's server. Refuse the build instead.
function placeAssembledLuaChunks() {
  for (const chunk of LUA_CHUNKS) {
    const source = assembledPathFor(chunk.key);
    if (!fs.existsSync(source)) {
      throw new Error(
        `${chunk.key} has not been assembled. It is generated from Wails/main/** and is not `
        + "committed. Run: npm run build:lua",
      );
    }
    const target = path.join(OUT_DIR, chunk.artifactRel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(source, target);
  }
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

// Moderate js-confuser config for code that runs inside FXServer's embedded Node runtime.
// Deliberately NOT using the "high" preset (rgf, aggressive lock/tamperProtection, pack, etc.) —
// those transforms are known to be more likely to break under non-standard Node embeddings.
// Revisit/tune this after real-server testing (see AGENTS.md ingress.js notes on the JS<->Lua
// bridge being finicky about async timing — an overly aggressive transform that changes timing
// or throws in edge cases is exactly the kind of thing that could reintroduce that class of bug).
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
// controlFlowFlattening/deadCode are left off (execution-order-sensitive WebGL sequence).
const JS_CONFUSER_BROWSER_OPTIONS = {
  target: "browser",
  stringEncoding: true,
  stringSplitting: false,
  identifierGenerator: "randomized",
  renameVariables: true,
  calculator: true,
  minify: true,
};

const JS_CONFUSER_SHARED_OPTIONS = {
  ...JS_CONFUSER_BROWSER_OPTIONS,
  target: "node",
};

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

The three protected Lua files below are still the VERBATIM source copies. Luraph is a paid web-based
service (no local API key configured for this build), so obfuscating them is a manual step:

  [ ] stuff/client/client.lua
  [ ] stuff/server/server.lua
  [ ] stuff/shared/shared.lua

IMPORTANT: stuff/clientloader/clientloader.lua must remain verbatim and must NOT be uploaded to
Luraph. It is intentionally a tiny bootstrap; virtualizing it once in every target resource can
stall its first server request and leave clients at "Awaiting scripts".

Steps:
  1. Upload each file above to Luraph's web UI (https://luraph.com) individually.
  2. Obfuscation Node: v14. Target Version: FiveM. These sources use the v14 macro syntax
     (LPH_NO_VIRTUALIZE / LPH_JIT_MAX) and will NOT compile on v15, which replaced both with the
     LPH_ATTRIBUTES attribute form. v14 is the measured choice: the same chunks peaked at 0.64ms
     under v14 against 2.8ms under v15.
     Turn Disable Line Information ON - it strips line data the client never needs and shrinks the
     output.
     Leave these OFF, each for a concrete reason:
       - Static Environment: the client rewrites globals and restores its own _ENV on purpose.
       - VM Compression: needs load/loadstring at runtime, which the bootstrap denies.
       - Use Debug Library: the public debug table is replaced by deny wrappers, so a VM that
         reaches for debug at runtime collides with the resource's own protection.
       - Intense VM Structure: pure runtime cost, and throughput was never the constraint.
     Verify the obfuscated output still loads under FXServer's fx_version 'cerulean' runtime
     before shipping — sanity-check in a local test server first.
  3. Download the obfuscated output for each file and REPLACE the corresponding verbatim file
     in this dist/Wails/ folder (same relative path, same filename):
       dist/Wails/stuff/client/client.lua
       dist/Wails/stuff/server/server.lua
       dist/Wails/stuff/shared/shared.lua
  4. Only after all three replacements are done is dist/Wails/ actually deploy-ready.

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
  // client.lua and server.lua are generated from Wails/main/** into dist/lua/ and are deliberately
  // absent from the source tree, so the copy above cannot have brought them. Place them at the
  // exact artifact paths the integrity list, the update allowlist and the signed bundle expect.
  placeAssembledLuaChunks();
  // The WebSocket implementation must execute before Lua can ask the Panel for an integrity
  // verdict. Therefore it cannot remain a separately mutable node_modules tree. Embed the exact
  // lockfile-resolved ws implementation into the single ingress.js artifact in every build mode.
  await bundleServerRuntime();

  const fileCount = countFiles(OUT_DIR);

  if (mode === "dev") {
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
    const source = fs.readFileSync(targetPath, "utf8");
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

  fs.writeFileSync(path.join(OUT_DIR, "OBFUSCATION-TODO.txt"), OBFUSCATION_TODO_TEXT, "utf8");

  console.log("=".repeat(70));
  console.log("WAILS RESOURCE BUILD — PROD MODE");
  console.log("=".repeat(70));
  console.log(`Source:  ${SRC_DIR}`);
  console.log(`Output:  ${OUT_DIR}`);
  console.log(`Files copied: ${fileCount}`);
  console.log("ingress.js bundled + obfuscated: yes (ws embedded, js-confuser target=node)");
  console.log("shared.js obfuscated: yes (js-confuser universal CFX/Node subset)");
  console.log(`ui.js (incl. secure-transport runtime) obfuscated: yes (js-confuser, target=browser)`);
  console.log("");
  console.log("!".repeat(70));
  console.log("MANUAL STEP REQUIRED — LURAPH OBFUSCATION (Lua)");
  console.log("!".repeat(70));
  console.log("The following files are still VERBATIM source and must be run through");
  console.log("Luraph's web UI by hand, then the output must replace these files in dist/:");
  console.log("");
  for (const rel of LURAPH_FILES_REL) {
    console.log(`  [ ] ${path.join("dist", "Wails", rel)}`);
  }
  console.log("");
  console.log(`See ${path.join("dist", "Wails", "OBFUSCATION-TODO.txt")} for the full checklist.`);
  console.log("Do NOT deploy dist/Wails/ until all three files above have been replaced.");
  console.log("!".repeat(70));
}

main().catch((err) => {
  console.error("Build failed:", err);
  process.exitCode = 1;
});
