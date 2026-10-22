# IDEA-008 — Panel scanner

**Question it answers:** where does the Panel's web app show a wrong or unusable state that no tool in the
repository reports?

Status: **PASSED as a prototype.** Run against the real `apps/web` sources (read-only); the accessibility
rules are checked against what real Chromium does with the same structure.

## Problem

`eslint-config-next` does not report these, and CI never runs lint at all (FINDINGS F-014). Four of the five
patterns were first noticed by hand: a failed request that looks like "no data" (F-013), success toasts that
fire before the request answers, icon-only buttons, unlabeled `<Label>`s.

## Is it new?

Partly. `eslint-plugin-jsx-a11y` has rules in the same area (`control-has-associated-label`,
`label-has-associated-control`, `click-events-have-key-events`) but is not installed and does not understand
Base UI `render={<Button />}` triggers; the query-error and toast rules have no off-the-shelf equivalent
because they depend on this app's hooks and on the missing global error handler.

## What it is

* `src/scan.ts` — five rules over TSX with the TypeScript compiler API (passed in; nothing is rendered):
  * **Q1** a query hook's result is read in a component that never reads `isError`/`error`/`status`
    (rename-aware; passing the result to a child or function counts as handing it on). Which hooks are
    queries is derived from `lib/` (a hook reaching `useQuery`, directly or through another hook), not listed by hand.
  * **T1** `x.mutate(...)`/`mutateAsync(...)` followed in the same block by `toast.success(...)`.
  * **A1** icon-only button without `aria-label`/`aria-labelledby`/`title`; follows `render={<Button />}`.
  * **A2** `<Label>` with no `htmlFor` that wraps no control, or `htmlFor` naming an id the file does not have.
  * **A3** click handler on a non-interactive element without `tabIndex` **and** a key handler.
  Elements with `{...props}` are never judged (the name, label target or handler may come through the spread).
* `src/report.ts` — runs the rules over `app/` and `components/`, classifies hooks from `lib/`, renders
  `PANEL-SCAN.md`, and a `rule file → count` map for a baseline.
* `bin/scan.mjs` — `node bin/scan.mjs [panelDir] [--format=md|json|text] [--write=file] [--check=baseline.json]`;
  `--check` fails only when a rule/file count is **higher** than the baseline (ratchet), so existing hits do
  not block anything but new ones do.
* `PANEL-SCAN.md`, `scan-baseline.json` — the scan of the Panel as checked out.

## Result on the real Panel (128 TSX files)

| rule | hits | files |
|---|---|---|
| Q1 query without error state | 57 | 27 |
| T1 success toast before the answer | 6 | 4 |
| A1 icon-only button without name | 10 | 8 |
| A2 label that labels nothing | 18 | 7 |
| A3 click-only row | 2 | 2 |

Details and what I read: FINDINGS F-013 and F-020. The app has no global query error handler
(`components/app-providers.tsx`), so a Q1 hit means a failed request renders as an empty or zero state.

## Verification

Run: `node --no-warnings --test "test/*.test.mjs"` (or `node tools/run-all-tests.mjs`).

| What | Evidence |
|---|---|
| Rule behaviour on dozens of hand-written snippets: every positive and negative shape, aliases, renames, spreads, nested components, awaited calls, render props | executed |
| **Browser oracle:** the same snippets turned into static HTML and put in Chromium. A1: flagged ⇔ empty accessible name (CDP accessibility tree). A2: flagged ⇔ `label.control === null`. A3: flagged ⇔ Tab + Enter does not activate the element. The oracle is shown to tell the cases apart | executed (real Chromium) |
| Hook classification: direct, through another hook, mutation hooks, helpers that are no queries | executed |
| Real app: every hit's line contains the quoted code; Q1 completeness against a text oracle (a file that reads a query and never mentions an error is always reported); precision on a file with both kinds; the six T1 sites, ten A1 buttons, two A3 rows and 18 labels pinned; the hooks of `lib/queries.ts` are all classified | executed (real Panel TSX, read-only) |
| By reading: server layout, dashboard home, bans page (Q1); all six T1 blocks; coupons, models, versions, servers (A1); the confirm-dialog overlay (excluded by design) | read by me |
| **29 mutations** of `scan.ts`/`report.ts` (each rule broken in a temp copy; the other tests run against it) | each caught |

Mutation testing also found one rule that did nothing: a special case for `sr-only` text was redundant because
such text already names the button; it was removed rather than kept.

## Limits — read before trusting it

* It reads known shapes. A query read through a custom wrapper hook outside `lib/`, or an error state handled
  by a parent via context, is invisible or is reported (Q1 treats "passed on as a whole" as handled, not "read
  by the parent").
* Q1 does not know whether a page matters: a hit on a staff page used by two people and one on the customer
  dashboard count the same.
* T1 cannot see a toast inside a helper called after `mutate`, or `mutate(…, { onSuccess })` written with a
  separate toast elsewhere.
* A1 treats any non-icon component child as possibly carrying a name (`<Spinner />`), so some real
  unnamed buttons are missed; a dynamic `{label}` is assumed to be text.
* A2 trusts `htmlFor="x"` when some element in the same file has `id="x"`; an `id` computed at run time makes it
  assume the best. A label whose target is rendered by another file is reported.
* The browser oracle checks the *rule semantics* on a static approximation of the JSX (components mapped to
  `button`, `label`, `input`, `svg`); it does not render the real React components.
* Keyboard activation (A3) assumes the author wired the key handler to the action; it only checks that one exists.
* Not covered: colour contrast, heading structure, focus order, `aria-live`, anything inside `lib/` or the
  3D map's canvas.

## What a change in the Panel would look like (proposal only, nothing applied)

`node ideas/idea_008_panel-scanner/bin/scan.mjs Panel --check=scan-baseline.json` as a CI step is a ratchet: it
fails when a rule/file count grows. The real fixes are separate small changes: give the query hooks a shared
error component, move the six toasts into `onSuccess`, and add `aria-label` to the ten buttons.
