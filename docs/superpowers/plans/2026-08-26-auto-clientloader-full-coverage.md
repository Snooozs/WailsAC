# Auto Clientloader Full Coverage Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Auto Clientloader covers every eligible resource instead of a hardcoded per-name allow list, driven by a blacklist the owner maintains in the Panel, with a delivery order that preserves the load-order contract dependent resources rely on.

**Architecture:** Three changes that only make sense together. (1) Delivery becomes a single per-player FIFO in request order, and the next resource's payload is only sent once the previous one reported that it *executed* — today payloads under 128 KiB skip the queue entirely and can overtake a large framework core. (2) With ordering correct, the hardcoded `es_extended` exclusion loses its reason to exist and is removed; only resources that cannot be converted for structural reasons stay excluded. (3) A new `ClientLoaderBlacklist` runtime setting lets the owner exclude any resource by name; the installer skips it, and server-side discovery follows automatically because it keys off the `wails_auto_clientloader` manifest marker the installer writes.

**Tech Stack:** Lua 5.4 (FXServer resource), Node/JS (installer worker, ingress), TypeScript (Panel types, Express API, Next.js dashboard), node:test-style assertion scripts under `scripts/`, vitest for Panel.

**Spec:** This plan is the spec. It is derived from the 2026-08-26 review of `Wails/` and the framework analysis recorded in Task 0 below; there is no separate design document, per AGENTS.md rule 1.

## Global Constraints

- Detection logic is out of scope. Nothing in this plan changes a detection, a ban path, or the report pipeline. AGENTS.md rule 2 does not apply to these tasks.
- `client.lua` and `server.lua` are exactly at Lua's 200-local main-function ceiling. **No task may add a top-level `local` to either file.** New state goes into an existing table (`WailsSessionSecurityPrivate`, `WailsSessionSecurityPrivate.autoClientLoaderBroker`) or a block-scoped local inside an existing function. Verify with a real compile, not a linter.
- Auto Clientloader stays a beta feature that is `false` by default (`Panel/packages/types/src/index.ts`). No task changes that default.
- `monitor` must stay byte-identical to the txAdmin artifact copy and is never touched by either installer path.
- The Cfx bootstrap chain (`mapmanager`, `spawnmanager`, `basic-gamemode`, `fivem`, `hardcap`, `sessionmanager`, `chat`, `baseevents`, `rconlog`, `runcode`) stays excluded from Auto Clientloader: they own the session the loader needs in order to run at all. They keep normal shared instrumentation.
- Resources that already declare `clientloader` metadata stay skipped, unchanged (`shared.js`, `existing_clientloader_detected`).
- Only static, local, `.lua` `client_script(s)` convert. JS, C#, NUI and `@other/resource.lua` references stay in FiveM's own loader. This is a structural limit, not a policy one.
- `npm run test:security` must pass at the end of every task.

---

### Task 0: Record the evidence this plan rests on

No code. Read this before touching anything; every later task assumes it.

The load-order contract is the whole problem. Practically every resource in the ESX/QB ecosystem takes its framework handle at file scope, for example `qb-policejob/client/main.lua` line 2:

```lua
QBCore = exports['qb-core']:GetCoreObject({ 'Functions' })
```

That line runs when the chunk runs. Under Auto Clientloader the chunk no longer runs at resource start but when the broker delivers it, and the broker has no ordering concept: `Wails/stuff/server/server.lua` contains no `dependencies`, `provide` or ordering logic anywhere in the clientloader section. Worse, `server.lua:10305` sends any payload below `wails_clientloader_threshold` (131072 bytes) immediately and only queues larger ones, so a small dependent overtakes a large core.

This already happened once. `Wails/stuff/shared/shared.js:19-38` hardcodes `es_extended` into `AUTO_CLIENTLOADER_IGNORED_RESOURCES` with a comment describing exactly this cascade, including the "Awaiting scripts" loop. That fix covers one framework by name and leaves `qb-core`, `qbx_core`, `vrp` and every dependent resource exposed.

Manifest shape is *not* the blocker: `es_extended`, `qb-core`, `qbx_core` and `vrp` all declare static, all-Lua `client_scripts`, which `buildGenericAutoClientLoader` converts cleanly.

- [ ] **Step 1: Confirm the bypass still exists before changing it**

Run: `grep -n "latentThreshold" Wails/stuff/server/server.lua`
Expected: a definition near line 9889 and exactly one use near line 10305 guarding a `return` before the direct-send path. If the use is gone, someone already changed this - re-read Tasks 3 and 4 before proceeding.

---

### Task 1: Add ClientLoaderBlacklist to the policy schema

**Files:**
- Modify: `Panel/packages/types/src/index.ts:666-700`
- Modify: `Panel/apps/server/src/lib/license-configuration.ts`
- Modify: `Wails/stuff/server/server.lua:567-600` (inside `validateRuntimeSettings`)
- Test: `scripts/test-wails-security.mjs`

**Interfaces:**
- Produces: `RuntimeLicenseSettings.ClientLoaderBlacklist: string[]`, default `[]`. Validated server-side with the same shape rules as `IgnoredScripts`: dense array, at most 256 entries, each a string of 1..128 bytes.

- [ ] **Step 1: Write the failing test**

Add to `scripts/test-wails-security.mjs`, next to the other `validateRuntimeSettings` assertions:

```js
// The blacklist is the owner's only lever for excluding a resource from Auto Clientloader, so it
// has to survive policy validation with exactly the shape IgnoredScripts uses.
assert.match(
  serverLua,
  /elseif key == 'ClientLoaderBlacklist' then/,
  "validateRuntimeSettings must accept ClientLoaderBlacklist",
);
assert.match(
  serverLua,
  /if seen < 17 or seen > 19 then return nil end/,
  "the runtime settings key count must account for ClientLoaderBlacklist",
);
```

- [ ] **Step 2: Run it to make sure it fails**

Run: `node scripts/test-wails-security.mjs`
Expected: FAIL on the first of the two assertions.

- [ ] **Step 3: Add the field to the shared type**

In `Panel/packages/types/src/index.ts`, in the `RuntimeLicenseSettings` type next to `IgnoredScripts: string[];`:

```ts
  IgnoredScripts: string[];
  /** Resources the owner excluded from Auto Clientloader. Empty means every eligible resource is
   * converted; structural exclusions (monitor, the Cfx bootstrap chain, resources with their own
   * clientloader metadata) apply regardless and are not listed here. */
  ClientLoaderBlacklist: string[];
```

and in the defaults object next to `IgnoredScripts: [],`:

```ts
  IgnoredScripts: [],
  ClientLoaderBlacklist: [],
```

- [ ] **Step 4: Add the same default on the server side**

In `Panel/apps/server/src/lib/license-configuration.ts`, wherever `IgnoredScripts: []` appears in the default runtime settings object, add `ClientLoaderBlacklist: []` directly below it. A new licence must never start without the key, or the resource sees an incomplete snapshot.

- [ ] **Step 5: Accept and validate it in the resource**

In `Wails/stuff/server/server.lua`, inside `validateRuntimeSettings`, copy the whole `elseif key == 'IgnoredScripts' then` branch (lines 567-586) and add it immediately after, changed only in its key name:

```lua
        elseif key == 'ClientLoaderBlacklist' then
            if type(value) ~= 'table' or #value > 256 then return nil end
            local copied = {}
            local entries = 0
            for index, entry in pairs(value) do
                if type(index) ~= 'number'
                    or index ~= math.floor(index)
                    or index < 1
                    or index > #value
                    or type(entry) ~= 'string'
                    or #entry < 1
                    or #entry > 128
                then
                    return nil
                end
                entries = entries + 1
                copied[index] = entry
            end
            if entries ~= #value then return nil end
            clean[key] = copied
```

Then widen the key-count guard and add the same rolling-compat normalisation `AutoClientLoader` already has. Replace:

```lua
    if seen < 16 or seen > 18 then return nil end
    if clean.AutoClientLoader == nil then clean.AutoClientLoader = false end
```

with:

```lua
    if seen < 17 or seen > 19 then return nil end
    if clean.AutoClientLoader == nil then clean.AutoClientLoader = false end
    -- Additive like AutoClientLoader before it: one rolling snapshot from the previous Panel may
    -- still omit the key. An absent blacklist means "exclude nothing", which is the same thing the
    -- Panel sends once it is deployed.
    if clean.ClientLoaderBlacklist == nil then clean.ClientLoaderBlacklist = {} end
```

Do not declare a new top-level local anywhere in this file - see Global Constraints.

- [ ] **Step 6: Run the tests**

Run: `node scripts/test-wails-security.mjs && npm run type-check --prefix Panel`
Expected: both PASS.

- [ ] **Step 7: Verify the chunk still compiles**

Run:
```bash
node -e "const{lua,lauxlib,to_luastring}=require('fengari');const s=require('fs').readFileSync('Wails/stuff/server/server.lua','utf8');const L=lauxlib.luaL_newstate();console.log(lauxlib.luaL_loadstring(L,to_luastring(s))===lua.LUA_OK?'compiles':lua.lua_tojsstring(L,-1))"
```
Expected: `compiles`. Anything else means a top-level local slipped in.

- [ ] **Step 8: Commit**

```bash
git add Panel/packages/types/src/index.ts Panel/apps/server/src/lib/license-configuration.ts Wails/stuff/server/server.lua scripts/test-wails-security.mjs
git commit -m "Add ClientLoaderBlacklist to the runtime policy schema"
```

---

### Task 2: Honour the blacklist in the installer and drop the es_extended special case

**Files:**
- Modify: `Wails/stuff/shared/shared.js:19-38` (exclusion sets), `:734` (input validation), `:925-935` (conversion decision)
- Modify: `Wails/stuff/server/server.lua:5369-5380` (installer invocation)
- Test: `scripts/test-shared-installer.mjs`

**Interfaces:**
- Consumes: `RuntimeLicenseSettings.ClientLoaderBlacklist` from Task 1.
- Produces: installer input gains `clientLoaderBlacklist: string[]`; `wantsAutoClientLoader` is false for any name in it.

- [ ] **Step 1: Write the failing test**

Add to `scripts/test-shared-installer.mjs`:

```js
// A blacklisted resource keeps normal shared instrumentation but must never have its client script
// ownership taken over.
{
  const result = runInstaller({ autoClientLoader: true, clientLoaderBlacklist: ["my-framework"] });
  assert.deepEqual(result.errors, []);
  const manifest = fs.readFileSync(blacklistedManifestPath, "utf8");
  assert.doesNotMatch(manifest, /wails_auto_clientloader/);
  assert.match(manifest, /@Wails\/stuff\/shared\/shared\.lua/);
}
```

Wire `blacklistedManifestPath` to a fixture resource named `my-framework` with a static `client_scripts { 'client/main.lua' }`, following the fixture pattern already used in that file.

- [ ] **Step 2: Run it to make sure it fails**

Run: `node scripts/test-shared-installer.mjs`
Expected: FAIL - the manifest still contains `wails_auto_clientloader`.

- [ ] **Step 3: Accept the list as installer input**

In `Wails/stuff/shared/shared.js`, in the input validator around line 734 next to the `autoClientLoader` check:

```js
  if (typeof input.autoClientLoader !== "boolean") throw new Error("invalid_auto_clientloader_setting");
  if (!Array.isArray(input.clientLoaderBlacklist)
    || input.clientLoaderBlacklist.length > 256
    || input.clientLoaderBlacklist.some((entry) => typeof entry !== "string" || entry.length < 1 || entry.length > 128)) {
    throw new Error("invalid_client_loader_blacklist");
  }
```

Normalise it once, next to where `ignoredResources` is built:

```js
  const clientLoaderBlacklist = new Set(input.clientLoaderBlacklist.map((entry) => entry.trim().toLowerCase()));
```

- [ ] **Step 4: Apply it to the conversion decision**

Replace the `wantsAutoClientLoader` expression (around line 928):

```js
      const wantsAutoClientLoader = autoClientLoaderEnabled
        && status === "instrumented"
        && !ignoredResource
        && !clientLoaderBlacklist.has(normalizedName)
        && !AUTO_CLIENTLOADER_IGNORED_RESOURCES.has(normalizedName);
```

- [ ] **Step 5: Replace the es_extended special case with the rule behind it**

`es_extended` is not excluded because of its name. It is excluded because other resources pull
`@es_extended/imports.lua` into their own `shared_scripts`, and that file calls
`exports["es_extended"]:getSharedObject()` while it loads. `shared_scripts` run before
`client_scripts` in the same manifest, so that shim executes before the consuming resource's
clientloader bootstrap even starts - ordered delivery cannot help, because one side of the race is
not in the queue at all. The same is true of `@ox_lib/init.lua` for Qbox and of any other resource
whose files are loaded into foreign contexts.

Derive the exclusion instead of hardcoding it. In `collectSharedInstallerInventory`, while every
manifest is already being read, record every `@<resource>/...` reference found in any script
declaration of any resource, and expose the resulting set as `crossReferencedResources`. Then:

```js
      const wantsAutoClientLoader = autoClientLoaderEnabled
        && status === "instrumented"
        && !ignoredResource
        && !clientLoaderBlacklist.has(normalizedName)
        // A resource whose files are loaded into other resources' contexts cannot have its own
        // client scripts deferred: the consuming shim runs in that other resource's shared_scripts,
        // which FiveM executes before our bootstrap in the same manifest. This is what made
        // es_extended unusable here, and it applies to ox_lib and every framework shim equally.
        && !crossReferencedResources.has(normalizedName)
        && !AUTO_CLIENTLOADER_IGNORED_RESOURCES.has(normalizedName);
```

Then delete `"es_extended",` from `AUTO_CLIENTLOADER_IGNORED_RESOURCES` and replace the comment
block below the set with:

```js
// Only structural exclusions remain here. monitor must stay byte-identical to the txAdmin artifact,
// and the Cfx bootstrap chain owns the session the loader needs before it can run at all. Framework
// cores are no longer listed by name: they are excluded by the derived cross-reference rule above,
// which also covers ox_lib, oxmysql and any future shim.
```

Report the derived exclusions so an operator can see why a resource was skipped: push
`{ resource: name, reason: "cross_referenced_resource" }` into `summary.clientLoader.warnings`
using the same 64-entry cap the existing warnings use.

**Coverage note for the owner:** this converts strictly more than today - every addon, every job
script, every UI resource - but framework cores and shim providers stay on FiveM's own loader.
Converting those would require FiveM to defer `shared_scripts`, which it does not.

- [ ] **Step 6: Pass the setting through from the resource**

In `Wails/stuff/server/server.lua` around line 5369, where `Wails.RuntimeSettings.IgnoredScripts or {}` is handed to the installer, add the blacklist to the same payload table:

```lua
        Wails.RuntimeSettings.IgnoredScripts or {},
        Wails.RuntimeSettings.ClientLoaderBlacklist or {}
```

Match the surrounding call shape exactly; read the ten lines above and below before editing, since the argument list is validated on the JS side.

- [ ] **Step 7: Run the tests**

Run: `node scripts/test-shared-installer.mjs && node scripts/test-esx-clientloader-compat.mjs`
Expected: both PASS. The ESX compat test now exercises a resource that *is* converted; if it asserts on `es_extended` being skipped, update that assertion to expect conversion and note the reason in the commit body.

- [ ] **Step 8: Commit**

```bash
git add Wails/stuff/shared/shared.js Wails/stuff/server/server.lua scripts/test-shared-installer.mjs scripts/test-esx-clientloader-compat.mjs
git commit -m "Honour the clientloader blacklist and drop the es_extended exclusion"
```

---

### Task 3: Route every payload through the ordered queue

**Files:**
- Modify: `Wails/stuff/server/server.lua:10292-10320` (request handler), `:10140-10232` (transfer worker)
- Test: `scripts/test-resource-artifact.mjs`

**Interfaces:**
- Consumes: `state.transferQueue`, `state.queuedResources`, `delivery.transferStarted` as they exist today.
- Produces: no payload leaves the server outside `startAutoClientLoaderTransferWorker`. `latentThreshold` and the convar `wails_clientloader_threshold` are gone.

- [ ] **Step 1: Write the failing test**

Add to `scripts/test-resource-artifact.mjs`, near the existing clientloader assertions:

```js
// Every payload goes through the single ordered per-player queue. The old size threshold sent small
// payloads immediately, which let a small dependent resource execute before the large framework
// core it imports at file scope.
const brokerSource = read("Wails/stuff/server/server.lua");
assert.doesNotMatch(brokerSource, /latentThreshold/, "the size-based delivery bypass must be gone");
assert.doesNotMatch(brokerSource, /wails_clientloader_threshold/, "the bypass convar must be gone");
```

- [ ] **Step 2: Run it to make sure it fails**

Run: `node scripts/test-resource-artifact.mjs`
Expected: FAIL on `the size-based delivery bypass must be gone`.

- [ ] **Step 3: Delete the bypass in the request handler**

In `Wails/stuff/server/server.lua`, replace this block in the requestEvent handler (around line 10305):

```lua
    if prepared.bytes >= WailsSessionSecurityPrivate.autoClientLoaderBroker.latentThreshold then
        if delivery.transferStarted ~= true and state.queuedResources[targetResource] ~= true then
            state.queuedResources[targetResource] = true
            state.transferQueue[#state.transferQueue + 1] = targetResource
            WailsSessionSecurityPrivate.startAutoClientLoaderTransferWorker(targetId, state)
        end
        return
    end
```

with an unconditional enqueue:

```lua
    -- Every payload is queued, regardless of size. Request arrival order is FiveM's own resource
    -- start order, which is dependency order, so preserving it is what keeps a dependent resource
    -- from running before the core whose exports it takes at file scope.
    if delivery.transferStarted ~= true and state.queuedResources[targetResource] ~= true then
        state.queuedResources[targetResource] = true
        state.transferQueue[#state.transferQueue + 1] = targetResource
        WailsSessionSecurityPrivate.startAutoClientLoaderTransferWorker(targetId, state)
    end
    return
```

Then delete everything below it that made up the old direct-send path, up to the end of the handler, including the `startAutoClientLoaderDeliveryDeadline` call it performed - the worker arms that deadline itself when the transfer actually starts.

- [ ] **Step 4: Remove the now-unused threshold**

Delete the `latentThreshold = GetConvarInt('wails_clientloader_threshold', 131072),` line from the `autoClientLoaderBroker` table near line 9889.

- [ ] **Step 5: Run the tests**

Run: `node scripts/test-resource-artifact.mjs && npm run test:security`
Expected: both PASS.

- [ ] **Step 6: Verify the chunk still compiles**

Run the fengari one-liner from Task 1 Step 7 against `Wails/stuff/server/server.lua`.
Expected: `compiles`.

- [ ] **Step 7: Commit**

```bash
git add Wails/stuff/server/server.lua scripts/test-resource-artifact.mjs
git commit -m "Send every clientloader payload through the ordered queue"
```

---

### Task 4: Advance the queue only after the payload executed

**Files:**
- Modify: `Wails/stuff/server/server.lua:10140-10232` (transfer worker), `:10396-10417` (success handler)
- Test: `scripts/test-resource-artifact.mjs`

**Interfaces:**
- Consumes: `state.completed[targetResource]`, set by the successEvent handler when the client reports the payload ran.
- Produces: the worker does not pull the next queue entry until the current resource is in `state.completed` or its delivery deadline fired.

Chunk acknowledgement is not execution. The client acks chunks as it receives them; it executes only after the full payload assembles and the bootstrap token handshake completes. Advancing on chunk acks alone would still let resource N+1 start transferring while N has not run.

- [ ] **Step 1: Write the failing test**

Add to `scripts/test-resource-artifact.mjs`:

```js
// The worker must wait for the executed-ACK, not just for chunk acknowledgement, before it starts
// the next resource: chunks being received says nothing about the chunk having run.
const transferWorker = blockBetween(
  brokerSource,
  "WailsSessionSecurityPrivate.startAutoClientLoaderTransferWorker = function",
  "WailsSessionSecurityPrivate.trackAutoClientLoaderPlayer",
);
assert.match(
  transferWorker,
  /while WailsSessionSecurityPrivate\.autoClientLoaderStateCurrent\(targetId, state\)\s*\n\s*and state\.completed\[targetResource\] ~= true\s*\n\s*and delivery\.deadlineExpired ~= true\s*\ndo\s*\n\s*Wait\(/,
  "transfer worker must block on the executed-ACK before taking the next queue entry",
);
```

- [ ] **Step 2: Run it to make sure it fails**

Run: `node scripts/test-resource-artifact.mjs`
Expected: FAIL on `transfer worker must block on the executed-ACK`.

- [ ] **Step 3: Block on the executed-ACK**

In `startAutoClientLoaderTransferWorker`, directly after the inner chunk loop ends and before the enclosing `if type(delivery) == 'table' ...` block closes, add:

```lua
                -- Chunks acknowledged only proves delivery. Hold the queue until the client reports
                -- the payload actually executed, so the next resource cannot run before this one.
                while WailsSessionSecurityPrivate.autoClientLoaderStateCurrent(targetId, state)
                    and state.completed[targetResource] ~= true
                    and delivery.deadlineExpired ~= true
                do
                    Wait(100)
                end
```

- [ ] **Step 4: Let the deadline release the queue**

Find `WailsSessionSecurityPrivate.startAutoClientLoaderDeliveryDeadline` and, on the path where it decides the deadline elapsed, set `delivery.deadlineExpired = true` before it fails the player. Without that flag a resource whose client never answers would park the worker forever, which is the same class of bug the clientloader bootstrap had. Read the whole function before editing; if it already calls `failAutoClientLoaderPlayer`, setting the flag immediately before that call is enough, because `autoClientLoaderStateCurrent` then returns false and both loops exit.

- [ ] **Step 5: Run the tests**

Run: `node scripts/test-resource-artifact.mjs && npm run test:security`
Expected: both PASS.

- [ ] **Step 6: Verify the chunk still compiles**

Run the fengari one-liner from Task 1 Step 7.
Expected: `compiles`.

- [ ] **Step 7: Commit**

```bash
git add Wails/stuff/server/server.lua scripts/test-resource-artifact.mjs
git commit -m "Hold the clientloader queue until the previous payload executed"
```

---

### Task 5: Expose the blacklist in the Panel

**Files:**
- Modify: `Panel/apps/web/app/dashboard/server/[serverId]/configuration/page.tsx:119`, `:326`, `:701`
- Test: `Panel/apps/web/app/dashboard/server/[serverId]/configuration/page.test.tsx` (create if absent)

**Interfaces:**
- Consumes: `RuntimeLicenseSettings.ClientLoaderBlacklist` from Task 1.

- [ ] **Step 1: Write the failing test**

```tsx
import { describe, it, expect } from "vitest";
import { RUNTIME_SETTING_FIELDS } from "./page";

describe("configuration fields", () => {
  it("offers the clientloader blacklist as an editable list", () => {
    const field = RUNTIME_SETTING_FIELDS.find(([key]) => key === "ClientLoaderBlacklist");
    expect(field).toBeDefined();
    expect(field?.[2]).toBe("list");
  });
});
```

If the field table is not exported, export it as `RUNTIME_SETTING_FIELDS` as part of Step 3 rather than reaching into the component.

- [ ] **Step 2: Run it to make sure it fails**

Run: `npm run test --workspace=@wails/web`
Expected: FAIL - `ClientLoaderBlacklist` is undefined.

- [ ] **Step 3: Add the field**

In `configuration/page.tsx`, next to the `IgnoredScripts` entry at line 119:

```tsx
      ["IgnoredScripts", "Ignored scripts (comma separated)", "list"],
      ["ClientLoaderBlacklist", "Auto Clientloader blacklist (comma separated)", "list"],
```

and add `ClientLoaderBlacklist: [],` next to each `IgnoredScripts: [],` default at lines 326 and 701.

- [ ] **Step 4: Run the tests**

Run: `npm run test --workspace=@wails/web && npm run type-check --prefix Panel`
Expected: both PASS.

- [ ] **Step 5: Commit**

```bash
git add "Panel/apps/web/app/dashboard/server/[serverId]/configuration/page.tsx" "Panel/apps/web/app/dashboard/server/[serverId]/configuration/page.test.tsx"
git commit -m "Add the Auto Clientloader blacklist to the configuration page"
```

---

### Task 6: Update the documentation of record

**Files:**
- Modify: `AGENTS.md` (the Auto Clientloader paragraph in the legacy-detection/installer section)
- Modify: `Panel/apps/web/app/docs/page.tsx:257`

- [ ] **Step 1: Replace the coverage description in AGENTS.md**

Find the sentence stating that Cfx bootstrap resources and `es_extended` are never migrated, and replace the `es_extended` part with the new rule: every eligible resource is converted; exclusions are `monitor`, the Cfx bootstrap chain, resources declaring their own `clientloader` metadata, and whatever the owner lists in `ClientLoaderBlacklist`. State that delivery is a single ordered per-player queue gated on the executed-ACK, and that this ordering is what replaced the `es_extended` special case.

- [ ] **Step 2: Mention the blacklist in the customer docs**

In `Panel/apps/web/app/docs/page.tsx` line 257, add `ClientLoaderBlacklist` alongside the existing `IgnoredScripts` mention so operators can find it.

- [ ] **Step 3: Run the full suite one more time**

Run: `npm run test:security && npm run test --prefix Panel && npm run type-check --prefix Panel`
Expected: all PASS.

- [ ] **Step 4: Commit**

```bash
git add AGENTS.md Panel/apps/web/app/docs/page.tsx
git commit -m "Document Auto Clientloader full coverage and its blacklist"
```

---

---

### Task 7: Partially convert shim providers instead of skipping them

**Files:**
- Modify: `Wails/stuff/shared/shared.js` (`buildGenericAutoClientLoader`, the conversion decision from Task 2 Step 5)
- Test: `scripts/test-shared-installer.mjs`

**Interfaces:**
- Consumes: `crossReferencedResources` from Task 2 Step 5.
- Produces: `buildGenericAutoClientLoader(nodeFs, nodePath, source, resourcePath, { keepNativePrefix })` - when `keepNativePrefix` is true the resource keeps the leading client scripts up to and including the last one that registers an export, and only the tail is converted.

A cross-referenced resource cannot defer the file that registers its exports, because foreign
`shared_scripts` shims call those exports before our bootstrap runs. Everything *after* that file
can still be deferred. Splitting at the last registering file - rather than cherry-picking
individual files - is what preserves the resource's own load order: the native prefix runs at
resource start in its original order, the deferred tail runs later in its original order, and no
file ever moves past another.

For `es_extended` that keeps `client/main.lua` native and converts the remaining nine client files.

- [ ] **Step 1: Write the failing test**

Add to `scripts/test-shared-installer.mjs`, with a fixture resource `shim-provider` whose manifest
declares `client_scripts { 'client/main.lua', 'client/functions.lua', 'client/extra.lua' }`, where
`client/main.lua` contains `exports('getSharedObject', function() return Core end)`, the other two
contain no export registration, and a second fixture resource `shim-consumer` whose manifest
contains `shared_scripts { '@shim-provider/imports.lua' }`:

```js
// A shim provider keeps the prefix that registers its exports and defers only the tail, so foreign
// shared_scripts still find the export while the rest of the resource stays behind the loader.
{
  const result = runInstaller({ autoClientLoader: true });
  assert.deepEqual(result.errors, []);
  const manifest = fs.readFileSync(shimProviderManifestPath, "utf8");
  assert.match(manifest, /client_scripts \{[\s\S]*'client\/main\.lua'/);
  assert.doesNotMatch(manifest, /client_scripts \{[\s\S]*'client\/functions\.lua'/);
  assert.match(manifest, /clientloader \{[\s\S]*'client\/functions\.lua',[\s\S]*'client\/extra\.lua'/);
}
```

- [ ] **Step 2: Run it to make sure it fails**

Run: `node scripts/test-shared-installer.mjs`
Expected: FAIL - the provider is skipped entirely, so it has no `clientloader` block at all.

- [ ] **Step 3: Find the split point**

Add to `Wails/stuff/shared/shared.js`, next to `expandLuaClientReferences`:

```js
// FiveM registers an export with a call: exports('name', fn). The assignment form exports.foo is a
// *use*, not a registration, so only the call form marks a file as one the loader must not defer.
const EXPORT_REGISTRATION = /(?:^|[^\w.])exports\s*\(/;

function lastExportRegisteringIndex(nodeFs, nodePath, resourcePath, files) {
  let lastIndex = -1;
  for (let index = 0; index < files.length; index += 1) {
    let source;
    try {
      source = nodeFs.readFileSync(nodePath.join(resourcePath, files[index]), "utf8");
    } catch (_) {
      // Unreadable means we cannot prove it is safe to defer, so treat it as part of the prefix.
      lastIndex = index;
      continue;
    }
    if (EXPORT_REGISTRATION.test(source)) lastIndex = index;
  }
  return lastIndex;
}
```

- [ ] **Step 4: Split the conversion**

Give `buildGenericAutoClientLoader` an options parameter and, after `expanded` is computed:

```js
function buildGenericAutoClientLoader(nodeFs, nodePath, source, resourcePath, options = {}) {
  const newline = source.includes("\r\n") ? "\r\n" : "\n";
  const clientScan = scanStaticManifestDeclarations(source, new Set(["client_script", "client_scripts"]));
  if (clientScan.dynamic) throw new Error("auto_clientloader_dynamic_client_scripts");
  if (clientScan.declarations.length === 0) return { content: source, entries: [], changed: false };
  const references = clientScan.declarations.flatMap((entry) => entry.values);
  const expanded = expandLuaClientReferences(nodeFs, nodePath, resourcePath, references);
  let converted = expanded.converted;
  let remaining = expanded.remaining;
  if (options.keepNativePrefix === true) {
    const splitAt = lastExportRegisteringIndex(nodeFs, nodePath, resourcePath, converted) + 1;
    // Keep the prefix in its original order and defer only the tail: no file may move past another.
    remaining = [...converted.slice(0, splitAt), ...remaining];
    converted = converted.slice(splitAt);
  }
  if (converted.length === 0) return { content: source, entries: [], changed: false };
  const replacement = manifestListDeclaration("client_scripts", remaining, newline);
  const withoutClientDeclarations = replaceStaticManifestDeclarations(source, clientScan, replacement);
  if (withoutClientDeclarations === null) throw new Error("auto_clientloader_manifest_rewrite_failed");
  const block = buildAutoClientLoaderBlock(converted, newline);
  return { content: `${block}${removeAutoClientLoaderBlock(withoutClientDeclarations)}`, entries: converted, changed: true };
}
```

Note the ordering caveat: `remaining` also holds the non-Lua and `@` references that were never
convertible. Placing the native prefix in front of them changes their relative order only if the
original manifest interleaved them, which is why the prefix is prepended rather than appended - a
`@lib/init.lua` reference must keep running before the resource's own first file.

- [ ] **Step 5: Convert cross-referenced resources instead of skipping them**

Replace the `crossReferencedResources` exclusion added in Task 2 Step 5 with a partial conversion:

```js
      const wantsAutoClientLoader = autoClientLoaderEnabled
        && status === "instrumented"
        && !ignoredResource
        && !clientLoaderBlacklist.has(normalizedName)
        && !AUTO_CLIENTLOADER_IGNORED_RESOURCES.has(normalizedName);
```

and pass the flag where the transformation is built:

```js
          transformation = buildGenericAutoClientLoader(nodeFs, nodePath, baseManifest, resourcePath, {
            keepNativePrefix: crossReferencedResources.has(normalizedName),
          });
```

Keep the warning, with the reason changed to `"partially_converted_shim_provider"`, so an operator
can see which resources were only partly taken over.

- [ ] **Step 6: Run the tests**

Run: `node scripts/test-shared-installer.mjs && npm run test:security`
Expected: both PASS.

- [ ] **Step 7: Commit**

```bash
git add Wails/stuff/shared/shared.js scripts/test-shared-installer.mjs
git commit -m "Partially convert shim providers instead of skipping them"
```

## What this plan deliberately does not do

- It does not make Auto Clientloader safe to enable without a live test. Every task here is verified statically; ordering behaviour under a real FXServer with a real framework is unproven until someone runs it. Keep the feature off by default.
- It does not build a dependency graph from `dependencies`/`provide`. Request arrival order already is FiveM's start order, which already is dependency order; deriving a second graph would add a way for the two to disagree.
- It does not fully convert framework cores or shim providers (`es_extended`, `ox_lib`, and anything else another manifest `@`-references). Their export-registering prefix stays in FiveM's loader (Task 7), because the consuming shim runs in the other resource's `shared_scripts`, which FiveM executes before any `client_script` of that same resource. Evidence: `es_extended/imports.lua` calls `exports["es_extended"]:getSharedObject()` at load time and immediately builds a metatable on `ESX.PlayerData`. The tail of those resources is converted normally.
- It does not address join time. Strict serialisation means one round trip per converted resource. On a server with many resources this is measurably slower than the current bypass, and that is the price of correctness. If it turns out too slow, the next step is parallel delivery with ordered *execution* (deliver ahead, hold the run), not reinstating the bypass.
