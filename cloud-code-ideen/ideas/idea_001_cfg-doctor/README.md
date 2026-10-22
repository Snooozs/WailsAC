# IDEA-001 / IDEA-013 — server.cfg Doctor and IP Pin Advisor

Static pre-flight checks for the two things every customer must get right before Wails connects:
the `server.cfg` lines (IDEA-001) and the IP pinned on the license (IDEA-013). Runs as a Node CLI
and as one browser page (nothing is uploaded). No dependencies.

## Problem

Wails needs three permission lines **above** `ensure Wails`, and a **complete FXServer restart**
after changing them (`docs/customer-setup.md`, step 3). When something is wrong, the resource only
tells the customer at boot, i.e. after a full restart, and the message says "missing" even when
the lines exist but sit below the `ensure`. Every wrong guess costs a full restart cycle on a
live server. Today the customer has a static snippet and a troubleshooting table on the docs
page; there is no way to check a config before restarting.

## What is new (checked against the repo)

- `Wails/stuff/server/server.lua` (`checkRequiredServerPermissions`, line ~5169) and the
  `resource.Wails command` probe (line ~54) report missing permissions **at runtime**, one
  restart too late, and cannot tell "missing" from "present but after ensure".
- `Panel/apps/web/app/docs/page.tsx` has the snippet only (panel inventory, item 2i: "partial").
- `HealthCard` is admin-only (panel inventory item 2i), so customers never see a self-check.
- Not found anywhere: a linter for the cfg, order checking, spelling checks ("wails" vs "Wails"),
  ACE inheritance/deny handling.

## IP Pin Advisor (IDEA-013)

The Panel accepts **any syntactically valid IP** for a license (`canonicalizeIpAddress`, read:
no range check) and an owner may change the pin **once every 7 days** (`licenses.ts`,
`SERVER_IP_CHANGE_COOLDOWN_MS`, clearing counts as a change; platform admins are exempt). A LAN
address, `0.0.0.0`, a CGNAT address, a pasted port or a typo therefore silently burns the week.
The advisor cleans what customers paste (`:30120`, `[v6]:port`, `http://…/info.json`, the trailing
dot of the console sentence), shows what the Panel would store, classifies it (public, private,
CGNAT, loopback, link-local, unique-local, documentation, multicast, unspecified, broadcast,
reserved) and says what to do. IPv4-mapped IPv6 is judged as IPv4, exactly as the Panel stores it.

- **Differential test against the real `canonicalizeIpAddress`** (executed read-only through
  `tools/load-panel-module.mjs`, native `argon2` import stubbed): a 46-string corpus plus 4000
  seeded random IPv4/IPv6 strings must give identical results, and the test asserts that at least
  400 valid samples per family were produced so agreement on "both reject" cannot make it vacuous.
- Mutation checks: leading-zero rule, IPv4-mapped collapse, zero-run compression and five range
  boundaries each fail a test. An initial run of the boundary mutation (CGNAT upper bound) was *not*
  caught; the boundary table test was added because of that.

## What the doctor checks

| ID | Severity | Meaning |
|---|---|---|
| W001 / W005 | error | command ACE missing / written for a differently spelled principal |
| W002 | error | command ACE exists but only after `ensure Wails` |
| W003 | error | command ACE explicitly denied |
| W004 | info | command ACE granted by inheritance (`add_principal`), not directly |
| W010 / W010b / W010c | error | child-process permission missing / after ensure / wrong spelling |
| W011 / W011b / W011c | error | same for the worker permission |
| W020 / W021 | error | no `ensure Wails` / spelled `ensure wails` (folder must be `Wails`) |
| W022 / W023 | warning / info | started twice / `start` instead of `ensure` |
| W030 / W031 | error / info | `set onesync off` / no onesync line (txAdmin can set it elsewhere). The manifest declares `/onesync` as a dependency, so FXServer refuses to start Wails without it |
| W032 / W032b | error | only with the "Disable NPC population" switch ticked: `onesync_population` not `false` / set only after ensure (`server.lua` hard-locks and stops the resource) |
| W040 | info | `exec` file not provided, its lines are invisible |
| W041 | warning | unterminated quote |
| W050 | info | convars that Wails also manages server-wide are set in the cfg |

For every permission/order error the result carries a **suggested block** that itself passes the
doctor (asserted in a test).

## Run

```bash
node ideas/idea_001_cfg-doctor/cli.mjs /path/to/server.cfg        # follows exec files next to it
node ideas/idea_001_cfg-doctor/cli.mjs server.cfg --json --no-exec
node tools/strip-ts.mjs ideas/idea_001_cfg-doctor/src ideas/idea_001_cfg-doctor/web/dist
node tools/serve.mjs .   # then open /ideas/idea_001_cfg-doctor/web/index.html
```

Exit code: 0 no error, 1 at least one error, 2 usage/IO problem.

## Test

```bash
cd ideas/idea_001_cfg-doctor && node --test "test/*.test.*"
```

Needs Node >= 22.18 (runs the `.ts` sources directly). The browser test needs a Playwright with
Chromium (global install is found automatically, or set `PLAYWRIGHT_MODULE`); it skips with a
message when none is available.

## Verification actually performed

- 28 tests pass (cfg doctor 20, IP advisor 8): tokenizer, ACE model (sub-objects, remove_ace/remove_principal, inheritance,
  deny), every finding ID, exec expansion/loops, BOM/CRLF/empty input, file-qualified locations,
  suggested block self-check, and a real-Chromium UI test (examples, text-not-markup injection
  check, no horizontal overflow at 375 px, no console errors).
- Mutation check: four deliberate breaks of the logic (order check, ACE scope, deny handling,
  case-insensitive names) each made at least one test fail; originals restored.
- The UI test caught two real layout bugs during development (grid columns growing with
  `white-space: pre` content at 375 px); fixed, screenshots in `reports/idea_001/`.

## Limits and unverified assumptions

- IP classes follow the IANA special-purpose registries from memory of RFC 6890/5737/6598/4193;
  they were not checked against the registry text in this session. Advice for `reserved` is deliberately vague.
- The advisor cannot know the address the server really connects out from; it only helps the
  customer not to pin something that cannot be right.

- **Not run against a real FXServer.** The tokenizer rules (`#`/`//` comments, `;` separator,
  quoting) are assumptions about FXServer's console parser, not verified. Wails' own startup
  message remains the authority; the page says so.
- The ACE evaluator is an approximation (breadth-first inheritance, deny wins at equal distance,
  every principal inherits `builtin.everyone`). It only answers "does `resource.Wails` hold
  `command`".
- Whether permissions written below the ensure are really ignored by the engine is derived from
  the documentation text ("applied when the server process starts") and the runtime probe; not
  measured.
- The IP half of onboarding (`no_license_for_ip`) is not covered here, see IDEA-002.

## Path to production

1. Move `src/` to `Panel/apps/web/lib/cfg-doctor/` (pure TS, erasable syntax, no imports).
2. Add a client component on the docs page and on the "IP missing" banner of the server
   overview. The panel already has vitest; port `test/cfg-doctor.test.ts` unchanged apart from
   the import path.
3. Rule IDs and messages are stable, so the Discord support bot (`support-knowledge.js`) can
   reference them.
