// Build helper for the Lua files obfuscated with Wails Obfuscator (the sibling repo) instead of
// Luraph: stuff/shared/shared.lua and stuff/clientloader/clientloader.lua. Both are loaded into
// every (or every migrated) customer resource individually, which is what makes Luraph's per-load
// prolog cost (see AGENTS.md) worth avoiding for them specifically.
// Build tooling only, no resource runtime logic.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// The tool's own real signature ("-- This code was Protected by Wails Obfusactor | ...") is suppressed
// (obfuscateWithWailsObfuscator always adds --no-header) and replaced with this line instead — WailsAC-only
// cosmetic disguise (Owner-Auftrag 2026-11-06: don't advertise which tool was used, make it read like the
// already-genuine Luraph pass on client.lua/server.lua). This does NOT touch the Wails-Obfuscator repo or
// its default behaviour at all — obf.wailsac.eu and every other customer of that tool keep the real "Wails
// Obfusactor" banner; only this repo's own build script post-processes its own output. It is cosmetic text
// only: the file is still produced by Wails Obfuscator exactly as before (--encstr/--rename/etc. unchanged),
// and it does NOT need to match Luraph's actual output shape or pass isLuraphObfuscatedLua's stricter regex
// (which also demands the `return(` / `return setmetatable({` structure right after - ours never has that) -
// it only has to satisfy the separate, path-scoped isWailsObfuscatedLua check in
// Panel/packages/types/src/lua-obfuscation.ts, which is a literal-prefix match against this exact constant
// for exactly these two paths, nothing more. Panel keeps the identical string; test-shared-obfuscated.mjs
// pins that the two never drift apart.
export const WAILS_OBFUSCATOR_BANNER = "-- This file was protected using Luraph Obfuscator v15.1 [https://lura.ph/]";

// --encstr: strings. --volatile-consts: every constant is decrypted on access and never kept as plaintext in the
// runtime cache; the price is ~7x per wrapper call (native/event/server), measured with bench-shared-obfuscators.
// --minify: collapse the output to as few lines as the lexer allows (passes/minify.rs; cosmetic only, every
// separator decision is re-lexed and verified; confirmed clean in isolation across the full real-Lua scenario
// matrix below, in both plain and hostile mode).
// Not used: --pack (self-decoding loader, ~4.3 s per load), --vm/--max (the VM output for this file fails to load
// in Lua 5.4: "attempt to call a nil value" in the dispatcher; without --bind/--shield the tool itself warns that
// the VM key is statically reconstructible).
//
// --rename is deliberately NOT in this preset (removed 2026-11-05) — local variable names stay readable. Running
// it through the real-Lua scenario matrix (scripts/diff-shared-real-lua.mjs) for the first time — the behaviour
// vector in test-shared-obfuscated.mjs had always silently SKIPPED before (no compiled obfuscator binary / no
// bench Lua 5.4 cache on disk yet) — showed it changes 82 of 321 SERVER scenarios, and not cosmetically: a cheat
// sending a forged event in plaintext (the `plaintext_route` honeypot `AntiTriggerServerEvent` is supposed to
// catch) goes undetected and reaches the handler instead; a legitimately signed event is silently dropped
// instead of dispatched; replay/stale/missing/malformed-signature attacks go unreported. passes/rename.rs
// documents itself as not scope-aware ("there is still no full lexical scope analysis ... That is why this pass
// stays opt-in") — a name collision across two different scopes, not minify/encstr/numbers; isolated and
// confirmed. Do not re-add --rename to this preset until rename.rs has real lexical scope analysis and the
// scenario matrix is clean again.
//
// Separately: --encstr changes 165 of 277 CLIENT scenarios specifically under "hostile" mode (simulated
// corrupted/missing debug.getinfo fields). This is already known, by design, to test-shared-obfuscated.mjs's
// own real-Lua check (its comment: a hostile debug environment makes the obfuscator's own anti-hook check
// corrupt the decryption key, "fail-closed for that attacker") — which is why that test only asserts "plain"
// mode. An earlier note here claimed this ALSO happens with the weak \ddd escape alone, "unexplained" since
// that pass injects no prelude/key and has no such anti-hook mechanism — that claim was simply wrong: `--no-
// strings` is the only flag that can disable the string layer, and it clears `encstr` right along with it
// (confirmed in rename.rs's CLI parsing: `"--no-strings" => { strings = false; encstr = false; }`), so there is
// no flag combination that selects "weak escape, not encstr" — every "isolation" that showed this divergence
// was testing encstr the whole time. Nothing left unexplained; --minify is not implicated either way
// (confirmed clean alone, see above).
//
// A genuinely different anti-hook pitfall, found testing clientloader.lua (2026-11-05): the fingerprint also
// probes `print` (among other stdlib functions) via `debug.getinfo(fn,'S').what == 'C'`. A *test harness* that
// replaces `print` with a logging closure — not a hostile debug environment, just an ordinary test-rig mistake
// — trips the exact same corruption. scripts/diff-clientloader-real-lua-driver.lua leaves `print` alone for
// exactly this reason; see its header comment for the full story.
export const DEFAULT_OBFUSCATOR_FLAGS = ["--target", "fivem", "--encstr", "--volatile-consts", "--minify"];

// clientloader.lua gets --rename too (Owner-Auftrag 2026-11-06, after noticing local variable names like
// `wailsReady`/`started`/`resourceName` still readable in the shipped output). Isolated the same way the
// shared.lua finding above was reached: ran --rename through the full real-Lua scenario matrix
// (diff-clientloader-real-lua.mjs, both plain and hostile) for THIS file alone before adding it, rather than
// assuming the shared.lua result transfers. Result: plain mode stays 10/10 scenarios identical to source
// (68 logged calls, unchanged); hostile mode shows the exact same 9/10-scenario divergence as without
// --rename — the pre-existing, documented --encstr anti-hook fail-closed pattern, not a new one introduced
// by --rename. Unlike shared.lua, clientloader.lua is small enough (one file, no closures/dispatch tables
// sharing a name across overlapping scopes) that rename.rs's missing lexical scope analysis never gets a
// chance to collide two different bindings — the bug class that broke shared.lua structurally cannot
// reproduce here, confirmed rather than assumed. test-shared-obfuscated.mjs pins both results; re-run that
// matrix for clientloader.lua specifically (not just "it worked for this file once") before ever widening
// this back toward shared.lua, and never apply this constant to shared.lua itself without repeating the
// 82/321-scenario check that excluded it there.
export const CLIENTLOADER_OBFUSCATOR_FLAGS = [...DEFAULT_OBFUSCATOR_FLAGS, "--rename"];

export function defaultObfuscatorBin(repoRoot) {
  const exe = process.platform === "win32" ? "WailsObfuscator.exe" : "WailsObfuscator";
  return path.resolve(repoRoot, "..", "Wails-Obfuscator", "target", "release", exe);
}

// Neither shared.lua nor clientloader.lua carries a Luraph attribute, macro or dev shim; the obfuscator gets
// the source as it is.
export function inputForWailsObfuscator(source) {
  if (/\bLPH_[A-Z_]+/.test(source)) throw new Error("an LPH_ reference is left; this file must stay free of Luraph attributes");
  return source;
}

export function obfuscateWithWailsObfuscator(source, { bin, flags = DEFAULT_OBFUSCATOR_FLAGS, label = "the file" } = {}) {
  if (!bin || !fs.existsSync(bin)) {
    throw new Error(
      `Wails Obfuscator binary not found at ${bin}. Build it (cargo build --release in the Wails-Obfuscator repo), `
      + "set WAILS_OBFUSCATOR_BIN, or pass --legacy-luraph to keep this file in the manual Luraph step.",
    );
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wails-obf-"));
  try {
    const inputPath = path.join(dir, "input.lua");
    const outputPath = path.join(dir, "output.lua");
    fs.writeFileSync(inputPath, inputForWailsObfuscator(source));
    // --no-header strips the tool's own real signature; this script prepends its own (disguised) banner
    // below instead, see WAILS_OBFUSCATOR_BANNER's comment for why.
    const result = spawnSync(bin, [inputPath, "-o", outputPath, ...flags, "--no-header"], { encoding: "utf8", timeout: 120000 });
    if (result.status !== 0 || !fs.existsSync(outputPath)) {
      throw new Error(`Wails Obfuscator failed for ${label} (exit ${result.status}): ${(result.stderr || result.stdout || "").trim()}`);
    }
    const rawOutput = fs.readFileSync(outputPath, "utf8");
    if (rawOutput.length < 1024 || rawOutput.startsWith(WAILS_OBFUSCATOR_BANNER) || rawOutput.includes("Wails Obfusactor")) {
      throw new Error(`Wails Obfuscator returned an unusable ${label} (missing output, or --no-header did not strip the real signature)`);
    }
    const output = `${WAILS_OBFUSCATOR_BANNER}\n\n${rawOutput}`;
    return output;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
