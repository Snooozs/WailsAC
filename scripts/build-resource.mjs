#!/usr/bin/env node
// Build tooling ONLY — no resource runtime/detection logic lives here.
//
// Produces a deploy-ready copy of the Wails/ FiveM resource in dist/Wails/.
//
//   node scripts/build-resource.mjs          -> prod build (obfuscates all resource JS, default)
//   node scripts/build-resource.mjs --prod   -> same, explicit
//   node scripts/build-resource.mjs --dev    -> dev build, everything copied verbatim
//
// Obfuscation split (see AGENTS.md "Build & Obfuscation"):
//   - Wails/stuff/server/ingress.js  -> js-confuser (target=node), prod only.
//   - Wails/web/ui.js                -> js-confuser (target=browser), prod only. Also contains the
//     secure-transport browser runtime (merged into this file 2026-07-22, see its own top-of-file
//     marker comments — was previously a separate web/secure-transport.js). Deliberately a LIGHTER
//     transform set than the server file — ui.js drives the multistream WebGL texture-parameter
//     trick (see AGENTS.md), an exact, timing-sensitive call sequence that has never been verified
//     against a real connected player even unobfuscated. controlFlowFlattening/deadCode restructure
//     execution order and are the transforms most likely to disturb that sequence, so they're left
//     off here.
//   - Wails/stuff/client/client.lua
//     Wails/stuff/server/server.lua -> Luraph, MANUAL step. The user has no Luraph API key and
//       runs these two files through Luraph's web UI by hand before a real deploy. This script
//       copies them verbatim into dist/ and prints/writes a checklist for that manual step; it
//       does not attempt to call Luraph.
//
// This script does NOT sync anything to the FVM test server — that existing workflow
// (raw Wails/ -> resources/Wails/ for fast iteration) is unaffected and unrelated to dist/.

import { fileURLToPath } from "node:url";
import path from "node:path";
import fs from "node:fs";
import JsConfuser from "js-confuser";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");

const SRC_DIR = path.join(REPO_ROOT, "Wails");
const OUT_DIR = path.join(REPO_ROOT, "dist", "Wails");

const SERVER_JS_RELS = [
  path.join("stuff", "server", "ingress.js"),
];
const BROWSER_JS_RELS = [
  path.join("web", "ui.js"),
];
const LURAPH_FILES_REL = [
  path.join("stuff", "client", "client.lua"),
  path.join("stuff", "server", "server.lua"),
];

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

const OBFUSCATION_TODO_TEXT = `Wails resource — manual Luraph obfuscation checklist
=====================================================

ingress.js and ui.js (which now also contains the secure-transport browser runtime) in this
dist/ folder have ALREADY been obfuscated automatically (js-confuser).

The two Lua files below are still the VERBATIM source copies. Luraph is a paid web-based
service (no local API key configured for this build), so obfuscating them is a manual step:

  [ ] stuff/client/client.lua
  [ ] stuff/server/server.lua

Steps:
  1. Upload each file above to Luraph's web UI (https://luraph.com) individually.
  2. Recommended settings: a standard/strong Lua 5.4 preset suitable for FXServer's Lua VM.
     Verify the obfuscated output still loads under FXServer's fx_version 'cerulean' runtime
     before shipping — sanity-check in a local test server first.
  3. Download the obfuscated output for each file and REPLACE the corresponding verbatim file
     in this dist/Wails/ folder (same relative path, same filename):
       dist/Wails/stuff/client/client.lua
       dist/Wails/stuff/server/server.lua
  4. Only after both replacements are done is dist/Wails/ actually deploy-ready.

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
  fs.cpSync(SRC_DIR, OUT_DIR, { recursive: true });

  const fileCount = countFiles(OUT_DIR);

  if (mode === "dev") {
    console.log("=".repeat(70));
    console.log("WAILS RESOURCE BUILD — DEV MODE");
    console.log("UNOBFUSCATED DEV BUILD — do not deploy this to a production server.");
    console.log("=".repeat(70));
    console.log(`Source:  ${SRC_DIR}`);
    console.log(`Output:  ${OUT_DIR}`);
    console.log(`Files copied: ${fileCount}`);
    console.log(`resource JS obfuscated: no (dev mode copies everything verbatim)`);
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

  fs.writeFileSync(path.join(OUT_DIR, "OBFUSCATION-TODO.txt"), OBFUSCATION_TODO_TEXT, "utf8");

  console.log("=".repeat(70));
  console.log("WAILS RESOURCE BUILD — PROD MODE");
  console.log("=".repeat(70));
  console.log(`Source:  ${SRC_DIR}`);
  console.log(`Output:  ${OUT_DIR}`);
  console.log(`Files copied: ${fileCount}`);
  console.log(`ingress.js obfuscated: yes (js-confuser, target=node)`);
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
  console.log("Do NOT deploy dist/Wails/ until both files above have been replaced.");
  console.log("!".repeat(70));
}

main().catch((err) => {
  console.error("Build failed:", err);
  process.exitCode = 1;
});
