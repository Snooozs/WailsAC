# IDEA-007 — Route guard matrix

**Question it answers:** for every HTTP route of the Panel server, which guard really applies to it,
and which routes have none that this analysis can recognise?

Status: **PASSED as a prototype.** Executed against the real Panel sources (read-only); the extraction
is compared with what the real route modules register when they run. No server was started, no
database or network was used.

## Problem

`apps/server` has 22 router files and about 100 routes. Their guards come from four places: global
`app.use` lines, the mount line of each router, `router.use`, and checks inside each handler or in
helpers it calls. The first exploration of this repository produced a hand-made matrix whose line
numbers were wrong. One case is easy to misread in review: `app.use("/api", requireAdmin, adminRouter)`
runs `requireAdmin` for **every** later `/api` request too, so the `devlogs` router is behind it only
because of its position in `index.ts`.

## Is it new?

Yes. The repository has no tool that reads routers; `scripts/test-*.mjs` check the resource, and the
Panel tests check single routes with mocks. Idea 003 (contract lint) is about cross-file *constants*, not
routes.

## What it is

* `src/extract.ts` — one TypeScript file in, plain data out (routers, route registrations with line,
  method, path, middleware and handler, top-level `app.use`/`app.get` mounts, imports, and per function:
  callees, string arguments of tracked calls, `req.user`/`req.body` reads, schema parses, rate-limit and
  signature calls, status codes, `findMany` with or without `take`, early `isAdmin` returns). The
  TypeScript compiler is passed in; nothing is executed.
* `src/analyze.ts` — models Express order: guards before a mount, the mount's own middleware, **fall-through**
  guards of earlier mounts, `router.use`, route middleware. Follows helpers (same file and imported files,
  depth ≤ 4) to find access evidence, and never descends into the access primitives themselves. Produces one
  row per route with a **class** and flags, and findings R1–R9.
* `src/render.ts` — `ROUTE-MATRIX.md` and a line-number-free JSON snapshot (a baseline notices a guard
  change, not a moved line).
* `bin/matrix.mjs` — `node bin/matrix.mjs [panelDir] [--format=md|json|findings] [--write=file] [--check=baseline.json]`.
  Exit 1 on a violation or drift against the baseline, 3 on a blind spot (stale vocabulary).
* `ROUTE-MATRIX.md`, `route-matrix.json` — the result for the Panel as it is checked out (104 registrations,
  23 files).

Classes: `admin`, `license:<PERMISSION>`, `license:owner`, `license:member` (any member, even without
granted permissions), `entitlement`, `scoped-list`, `user-scoped`, `session-only`, `api-key`,
`shared-secret`, `public`. A suffix `+admin-gate` means the handler returns 401/403/404 early unless the
caller is staff; `+admin-aware` means it reads `isAdmin` in some other way. The class is the strongest
access evidence found; all evidence stays listed.

Rules: **R1** id parameter without any recognised check (violation) · **R2** same method and path registered
twice in one router · **R3** admin guard only by position · **R4** body read, no schema or signature check ·
**R5** `findMany` without `take` in the route's own file · **R6** state-changing route outside the audit
middleware · **R7** `/api/admin` path without admin guard (violation) · **R8** vocabulary name absent from the
source (blind: a rename would silently hide a guard) · **R9** router never mounted.

## Result on the real Panel

* 104 registrations, 36 `admin`, 0 violations, 0 blind spots.
* One warning: `POST /admin/versions/bundle` registered twice, the second one unreachable (FINDINGS F-012b).
* `license:member` routes include `POST /api-keys`, which led to F-018 (an API key needs only membership,
  serves permissioned data and outlives the membership; dormant while `API_KEYS_ENABLED = false`).
* 20 routes read a list without `take`; the one that grows with customer data is the ban list (F-019).
* Three state-changing routes are outside the audit middleware: the Heleket webhook, `POST /v1/auth/verify`
  and `POST /internal/trial-keys` (by construction, they are mounted outside `/api`'s audit line).

## Verification

Run: `node --no-warnings --test "test/*.test.mjs"` in this directory (or `node tools/run-all-tests.mjs`).

| What | Evidence |
|---|---|
| Extraction on hand-written sources: routes, lines, middleware, mounts, imports, units, tracked arguments, `take`, admin gates, `Object.prototype` names | executed (unit tests) |
| Mount semantics on a synthetic app: order, prefix by path segment, fall-through, positional flag, router-level `use`, class precedence, depth limit at exactly 4, shared helper not blamed for lists, shadowed route, unmounted router, stale vocabulary (oracle: plain word search) | executed |
| **Registrations of all 22 real route modules equal the extracted ones**, router by router, in order, middleware counts included; modules run with `express` replaced by a recorder and every import stubbed | executed (real Panel TS, read-only) |
| **The real `index.ts` run under tagged stubs registers the same 34 `app.use`/`app.post`/`app.all` entries with the same arguments in the same order** | executed |
| The comparison is not vacuous: four kinds of altered extraction are reported | executed |
| Route count equals a text count; every router mounted exactly once (text check); every row points at its source line | executed |
| Class of 24 routes whose handlers I read (access call and permission string checked in the source) | executed, hand-verified |
| Invariants: all `/v1` routes are `api-key`, all `/internal` `shared-secret`, `admin` ⇔ under `/api/admin`, origin→audit→session order in every `/api` chain, exactly three public routes | executed |
| **38 mutations** of `extract.ts`/`analyze.ts`/`sources.ts`/`render.ts` (each broken in a temp copy, the other tests run against it) | each caught |

Result of the last run: 51 tests, 0 failures, 0 skipped (the Panel sources and TypeScript were present).
Without them the Panel-dependent tests skip and say so; they are never faked.

## Limits — read before trusting it

* **Static.** A guard is found by name: the vocabulary in `src/analyze.ts` (`PANEL_VOCABULARY`) lists what
  counts. A new guard function not on the list makes its routes look unguarded (R1 will say so for id routes);
  a removed one is reported by R8. Two routes with a guard named differently in a helper outside the depth
  limit (4) read as unguarded.
* **Evidence is not proof of correctness.** `license:MANAGE_BANS` says a call is present, not that its result is
  used before data is read. The handler text was read for the sampled routes only.
* `req.user` anywhere in a handler (with a session guard and no access call) gives `user-scoped`; that is a
  heuristic for "the query is bound to the caller". I read it for `DELETE /api-keys/:id` (compares `key.userId`)
  and `POST /redeem` only.
* Middleware that calls `next()` conditionally is treated as always guarding; nothing models `next('route')`.
* Wildcards and regex paths are compared as strings. `app.all("/api/auth/*splat")` is one row.
* List caps are read only from the route's own file, so a helper in `lib/` that reads an unbounded list is
  not attributed (on purpose: it would be blamed on every caller).
* Only `apps/server`. `apps/ingress-api` (HTTP `/auth`, evidence upload, WebSocket) and the web app's route
  handlers are not covered. The Panel server's WebSocket hub is not an Express route.
* TypeScript is a Panel dev dependency; here it came from the sandbox tool directory (`/opt/node-tools`).
  Version 6.0.2 was used for the committed matrix, the Panel declares `^5`; the syntax used is stable across both.

## What a change in the Panel would look like (proposal only, nothing applied)

Add `node ideas/idea_007_route-matrix/bin/matrix.mjs Panel --check=route-matrix.json` as a CI step next to
the tests (it needs only `typescript`, already installed), so a new route without recognised access evidence,
a router mounted above its guard, or a changed guard fails the build until the baseline is regenerated on
purpose. Moving the tool out of the workspace is an owner decision.
