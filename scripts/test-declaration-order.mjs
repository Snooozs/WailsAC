// Declaration-before-use check for the chunk-level symbols added while optimising the client.
//
// This exists because a fengari compile and every runtime vector in the suite pass on a chunk that
// still cannot boot: `local X` is nil until its declaration executes, so a reference placed above it
// compiles cleanly and fails only when the real bootstrap runs. That is not hypothetical - moving a
// native resolution above `local Trusted` took the whole resource down with
// "attempt to index a nil value" and, with line information stripped by the obfuscator, reported
// itself as client.lua:3 with no further detail.
//
// Only chunk-level (top-level) declarations are checked. A name declared inside a function or loop
// body is scoped there and cannot be referenced before it in a way that reaches the bootstrap.
import { readFileSync } from "node:fs";
import assert from "node:assert";

function findProblems(lines, symbols) {
  // A `local a, b,\n    c, d = ...` list spans lines, so the name-carrying line has no `local` on
  // it. Mark every line belonging to a local declaration's name list first, then match against those.
  const inDeclarationList = new Array(lines.length).fill(false);
  let collecting = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*--/.test(line)) continue;
    if (!collecting && /^\s*local\b/.test(line)) collecting = true;
    if (collecting) {
      inDeclarationList[i] = true;
      if (line.includes("=") || !/,\s*$/.test(line)) collecting = false;
    }
  }

  const problems = [];
  for (const symbol of symbols) {
    const word = new RegExp(`\\b${symbol}\\b`);
    let declaredAt = -1;
    let firstUseAt = -1;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (/^\s*--/.test(line)) continue;
      if (declaredAt < 0 && inDeclarationList[i] && word.test(line)) { declaredAt = i + 1; continue; }
      if (firstUseAt < 0 && word.test(line)) firstUseAt = i + 1;
    }
    if (declaredAt < 0) { problems.push(`${symbol}: no local declaration found`); continue; }
    if (firstUseAt > 0 && firstUseAt < declaredAt) {
      problems.push(`${symbol}: used at line ${firstUseAt}, declared at ${declaredAt}`);
    }
  }
  return problems;
}

// Negative control. A checker that cannot fail proves nothing, and this one has to catch exactly the
// shape that took the resource down: a reference sitting above the declaration it needs.
{
  const broken = [
    "local Something = {}",
    "Trusted.helper = resolveLater()",
    "local resolveLater = function() return 1 end",
  ];
  const caught = findProblems(broken, ["resolveLater"]);
  assert.equal(caught.length, 1, "the checker must flag a use above its declaration");
  assert.match(caught[0], /used at line 2, declared at 3/);
  assert.deepEqual(findProblems(["local ok = 1", "print(ok)"], ["ok"]), []);
}

const source = readFileSync("Wails/stuff/client/client.lua", "utf8");
const lines = source.split(/\r?\n/);

const symbols = [
  // Gameplay cycle fence
  "gameplayMajorityFive", "gameplayCycleLabel", "gameplayCycleLabels",
  // Legacy authority batch
  "allowedWeaponsBatch",
  // Integrity sweep slicing
  "integrityEmptySet", "INTEGRITY_PHASES", "integrityInterval", "integrityPhase",
  "sweepRawget", "sweepRawset", "sweepNext",
  // Native-exec record audit slicing
  "auditCount", "auditExpected", "auditPending", "auditPendingCount", "auditRecordKeys", "auditMirrorKeys", "auditEmptySet",
  // Hoisted references in hot loops
  "fingerprintStringByte", "ruleContext",
  "hasPedGotWeaponFn", "getAmmoInClipFn", "componentHudStatsFn", "componentDamageEnabled",
  "isPedAPlayerFn", "isEntityDeadFn", "getEntityCoordsFn",
  "resourceByIndexFn", "resourceStateFn",
  // NUI liveness watchdog
  "nuiLiveness",
];

const problems = findProblems(lines, symbols);
assert.doesNotMatch(source, /\bintegritySlice\s*\(/, "the removed slice helper must not remain as a global call");

assert.deepEqual(problems, [], "chunk-level symbols must be declared before first use:\n  " + problems.join("\n  "));
console.log(`declaration order (client chunk): PASS (${symbols.length} symbols)`);
