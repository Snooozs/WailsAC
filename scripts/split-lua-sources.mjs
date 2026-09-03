// One-time source split: cuts Wails/stuff/{client,server}/*.lua into Wails/main/** parts.
//
// Every cut is placed on a statement boundary resolved from the real Lua AST, never on a guessed
// line number: a cut inside a statement would produce parts that only re-assemble by luck. The
// parts are exact byte slices, so concatenating them in order.json order reproduces the original
// file byte-for-byte - that equality is what makes this refactor provably free of behaviour change
// and is enforced on every run by scripts/build-lua-sources.mjs.
//
// This script is not part of the build. It exists so the split is reproducible and reviewable: it
// reads the assembled chunks back out of dist/lua/ (they are no longer committed under Wails/) and
// re-derives the same parts, which is exactly the round trip build-lua-sources.mjs then verifies.
import fs from "node:fs";
import path from "node:path";
import luaparse from "luaparse";
import { REPO, assembledPathFor, readChunk } from "./lua-chunk-paths.mjs";

const MAIN = path.join(REPO, "Wails", "main");

// `hint` is where the section reads as starting (usually its header comment). The real cut is
// snapped backwards to the end of the previous statement, so header comments travel with the
// section they describe.
const SPEC = {
  "stuff/client/client.lua": {
    scopes: { iife: 10988 },
    parts: [
      ["core/client/invoker.lua",        1,     "top"],
      ["core/client/execguard.lua",      4086,  "top"],
      ["core/client/main.lua",           6658,  "top"],
      ["core/client/webrtc.lua",         9930,  "top"],
      ["core/client/nativewatch.lua",    10258, "top"],
      ["client/nativeinvariant.lua",     10580, "top"],
      ["client/_open.lua",               10982, "top"],
      ["client/vanity.lua",              12207, "iife"],
      ["client/_state.lua",              12228, "iife"],
      ["client/legacylocalguard.lua",    12982, "iife"],
      ["client/resourceliveness.lua",    13229, "iife"],
      ["client/legacyevents.lua",        13488, "iife"],
      ["client/antiplayercrasher.lua",   13995, "iife"],
      ["client/executorsampler.lua",     14128, "iife"],
      ["client/legacymain.lua",          14160, "iife"],
      ["client/aimbot.lua",              15866, "iife"],
      ["client/luamenu.lua",             16029, "iife"],
      ["client/_close.lua",              16059, "iifeEnd"],
      ["client/noclip_v1v15.lua",        16126, "top"],
      ["client/noclip_legacy.lua",       16350, "top"],
      ["core/client/seal.lua",           16833, "top"],
    ],
  },
  "stuff/server/server.lua": {
    scopes: { iife: 15183 },
    parts: [
      ["core/server/session.lua",        1,     "top"],
      ["core/server/input.lua",          3231,  "top"],
      ["core/server/ingressbridge.lua",  3513,  "top"],
      ["core/server/offlinespool.lua",   3707,  "top"],
      ["core/server/auth.lua",           5068,  "top"],
      ["core/server/envcheck.lua",       5616,  "top"],
      ["core/server/integrity.lua",      6132,  "top"],
      ["core/server/reverify.lua",       7269,  "top"],
      ["core/server/playersession.lua",  7369,  "top"],
      ["core/server/ban.lua",            8829,  "top"],
      ["core/server/heartbeat.lua",      9437,  "top"],
      ["core/server/clientloader.lua",   11310, "top"],
      ["core/server/reports.lua",        12172, "top"],
      ["core/server/commands.lua",       12520, "top"],
      ["core/server/exports.lua",        13273, "top"],
      ["core/server/livestate.lua",      13324, "top"],
      ["core/server/evidence.lua",       13670, "top"],
      ["core/server/webrtc.lua",         14770, "top"],
      ["server/_open.lua",               15183, "top"],
      ["server/modellists.lua",          15367, "iife"],
      ["server/ratelimits.lua",          15980, "iife"],
      ["server/policyworker.lua",        16159, "iife"],
      ["server/weapons.lua",             16467, "iife"],
      ["server/projectiles.lua",         16509, "iife"],
      ["server/explosions.lua",          16545, "iife"],
      ["server/particles.lua",           16641, "iife"],
      ["server/weapondamage.lua",        16695, "iife"],
      ["server/entities.lua",            16942, "iife"],
      ["server/scenes.lua",              17473, "iife"],
      ["server/wsevents.lua",            17537, "iife"],
      ["server/_close.lua",              17661, "iifeEnd"],
    ],
  },
};

function bodies(source, iifeStartLine) {
  const ast = luaparse.parse(source, { locations: true, luaVersion: "5.3", comments: false });
  const iife = ast.body.find((s) => s.loc.start.line === iifeStartLine);
  if (!iife) throw new Error(`no top-level statement starts at line ${iifeStartLine}`);
  const fn = iife.expression?.base;
  if (!fn || !Array.isArray(fn.body)) throw new Error(`statement at ${iifeStartLine} is not an IIFE`);
  return { top: ast.body, iife: fn.body, iifeNode: iife };
}

// Snap a hint back to the first line after the previous statement in the same body, so no cut ever
// lands inside a statement.
function resolveCut(body, hint, label) {
  const idx = body.findIndex((s) => s.loc.start.line >= hint);
  if (idx < 0) throw new Error(`${label}: no statement at or after line ${hint}`);
  if (idx === 0) return 1; // the file header comment belongs to the first part
  return body[idx - 1].loc.end.line + 1;
}

let failures = 0;
const order = {};

for (const [relative, spec] of Object.entries(SPEC)) {
  const source = readChunk(assembledPathFor(relative));
  // Keep the line terminators attached so slicing and joining is byte-exact.
  const lines = source.split(/(?<=\n)/);
  const { top, iife, iifeNode } = bodies(source, spec.scopes.iife);

  const cuts = spec.parts.map(([file, hint, scope]) => {
    let line;
    if (scope === "top") line = resolveCut(top, hint, file);
    else if (scope === "iife") line = resolveCut(iife, hint, file);
    else line = iifeNode.loc.end.line; // the IIFE's own closing `end)()`
    return { file, line };
  });

  for (let i = 1; i < cuts.length; i++) {
    if (cuts[i].line <= cuts[i - 1].line) {
      console.error(`  !! ${relative}: ${cuts[i].file} cut ${cuts[i].line} is not after ${cuts[i - 1].file} (${cuts[i - 1].line})`);
      failures++;
    }
  }

  const emitted = [];
  for (let i = 0; i < cuts.length; i++) {
    const from = cuts[i].line;
    const to = i + 1 < cuts.length ? cuts[i + 1].line : lines.length + 1;
    const text = lines.slice(from - 1, to - 1).join("");
    const target = path.join(MAIN, cuts[i].file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, text);
    emitted.push(cuts[i].file);
    console.log(`  ${cuts[i].file.padEnd(34)} ${String(from).padStart(6)}-${String(to - 1).padStart(6)}  ${String(text.length).padStart(8)} B`);
  }
  order[relative] = emitted;
}

fs.writeFileSync(path.join(MAIN, "order.json"), JSON.stringify(order, null, 2) + "\n");
console.log(`\norder.json written with ${Object.values(order).reduce((n, a) => n + a.length, 0)} parts`);
process.exit(failures ? 1 : 0);
