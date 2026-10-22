# IDEA-003 — Contract Lint

A dependency-free linter for the cross-file invariants that `AGENTS.md` lists under
"Querschnitts-Verträge" and that today are held together by comments and a 72-script `&&` chain.
It runs in under a second, needs no `node_modules`, no Luraph and no Lua, and refuses to pass
silently: if it cannot extract a constant it reports **BLIND**, not "ok".

## Problem

A drift in one of these places has already taken the whole fleet down (129th detection key,
2026-09-27; `routing_secret_ack` missing from `KIND_LIMITS`, 2026-10-08; protocol-key allowlists,
2026-08-30/31). The existing guards are text pins inside `test-wails-security.mjs` (18.7k lines) and
a few dedicated scripts. Reported by an exploration agent and spot-checked: nothing compared the
Panel's downstream type lists with each other, nothing compared `KIND_LIMITS` with the Lua handlers,
and `fs.existsSync` guards in `test-secure-transport.mjs` turn a moved path into a silent no-op.

## What it checks

| Rule | Contract |
|---|---|
| C01 | auth protocol version: `auth-protocol.ts` = `ingress.js` = `server.lua` |
| C02 | downstream push types: Panel hub (`REQUIRED`/`BEST_EFFORT`) = ingress-api decoder (`ALLOWED`, `ACKNOWLEDGEABLE`, `RAW`) = `ingress.js` push set (minus session-local `session:invalidate`) |
| C03 | secure message kinds: `client.lua` senders (incl. the `pcall(secureSend, '…')` form) ⊆ `KIND_LIMITS` ⊆ `secureMessageHandlers` |
| C04 | the nine release files: `UPDATE_REQUIRED_FILES` = `INTEGRITY_CHECK_FILES` = `REQUIRED_RELEASE_FILES`; never `.wails-watermark` |
| C05 | bundle size chain (ws frame cap > base64 budget = exact expansion of decoded total, Lua = Panel numbers) |
| C06 | `MAX_PLAYER_IDENTIFIERS` Lua = Panel |
| C07 | policy key limit (1024) in `ingress.js`, `server.lua`, `client.lua` |
| C08 | runtime setting keys: `ingress.js` allowlist = `validateRuntimeSettings` in `server.lua` |
| C09 | information: `*_MIN_VERSION` gates that are ahead of the manifest version |

Intentional differences are listed in `KNOWN_EXCEPTIONS` with their reason and are printed as
`known`, never hidden (`session:invalidate`, dormant `vehicle_lock_request`, retired
`DisableBypassesForAdmins`).

## Result on the real repository (2026-10-22)

`node --no-warnings bin/lint.mjs /home/user/WailsAC` → **2 violations, 0 blind**, both the same bug:

- **`license_watermark`** is in the Panel hub's `REQUIRED_DOWNSTREAM_TYPES` and in `ingress.js`'s
  push set, but **not** in `ALLOWED_DOWNSTREAM_TYPES` of `Panel/apps/ingress-api/src/downstream-delivery.ts`.
  `POST /licenses/:id/watermark/push` therefore cannot succeed. See `FINDINGS.md` F-001.
  The fix is `cloud-code-ideen/patches/0001-allow-license-watermark-downstream.patch`
  (`git apply --check` passes; not applied). The remaining contracts agree today.

## Run / test

```bash
node --no-warnings ideas/idea_003_contract-lint/bin/lint.mjs [repoRoot] [--json] [--rules=C02,C03]
# exit 0 clean · 1 violation · 3 a rule is blind (extractor out of date)
cd ideas/idea_003_contract-lint && node --no-warnings --test test/extract.test.ts test/rules.test.ts test/watermark-repro.test.ts
```

## Verification actually performed

- 22 tests pass (extract 6, rules 13, watermark repro 3). Extractor unit tests (comments, quotes, nesting, quoted keys, products only).
- **Mutation tests on the real sources, in memory:** every rule C01–C09 is shown to fail when its
  contract is broken on one side (including the `installed_drop` pcall-form sender, a missing
  `routing_secret_ack` kind with the documented `unsupported_message_type` consequence, an
  undocumented new handler, a non-x.y.z gate). A renamed constant yields BLIND, never a pass.
  The mutation helper applies each patch eagerly; a stale pattern fails the test.
- With patch 0001 applied **in memory**, the real repo has 0 violations and 0 blind.
- `test/watermark-repro.test.ts` executes the **real production** `decodeDownstreamMessage`
  (read-only, through `tools/load-panel-module.mjs`) and shows it returns `null` for
  `license_watermark` while accepting `console:execute`; a patched in-memory copy accepts it and
  keeps every other restriction (wrapper stripped, unknown types refused, no raw form).
- Two bugs in the tool itself were found by its own tests (quoted keys skipped; a stale mutation
  pattern surfacing as BLIND instead of failing) and fixed.

## Limits

- Text extraction, not parsing. The extractors target today's source shapes; a refactor of those
  shapes makes the rule BLIND (loud), which is the intended failure mode.
- The repro covers one function, not the Redis/WebSocket pipeline: the claim "the route returns 503
  after the ACK timeout" rests on reading `hub.ts` (`publishDownstreamEventRequired`) and
  `ws.ts` (`if (!decoded) return;`), not on a run.
- It does not replace the behavioural tests (real Lua VM, crypto vectors); it only closes the
  cheap, mechanical gaps between them.
- Not covered yet: `wire-limits.ts` vs the Lua literals, `BYPASS_GROUP_LIMITS`, the
  `RATE_LIMITS` class per kind, UTF-8 byte vs UTF-16 unit limits.

## Path to production

Add `node --test cloud-code-ideen/...` equivalent as the first, fastest step of the
`wails-security` CI job (before the 72-script chain), moving the files to `scripts/contract-lint/`.
The tool only reads files, so it needs no CI dependencies.
