# Self-Healing Update on Auth Failure — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A resource that cannot authenticate because it is older than the control plane pulls the signed update anyway and restarts itself once, instead of sitting behind a locked protection gate until someone logs into the box.

**Architecture:** No new mechanism. `POST /auth` already accepts a legacy body (`{ version, serverName? }`, strict) and answers it with an `update_only` session, and `ws.ts` already serves `getUpdate` on a `LEGACY_UPDATE_PROTOCOL_VERSION` session. The resource simply never asks: on `protocol_upgrade_required`, `policy_schema_upgrade_required` or `auth_protocol_malformed` it locks the gate and stops. This plan adds the fallback request, routes its session into the update-only preflight that already exists, and puts a per-version brake on the restart so a bad bundle cannot loop a fleet.

**Tech Stack:** Lua 5.4 (`Wails/stuff/server/server.lua`), Node (`Wails/stuff/server/ingress.js`), assertion scripts under `scripts/`.

**Spec:** This plan. The backend contract it relies on is in `Panel/apps/ingress-api/src/routes/auth.ts:48-200` and `Panel/apps/ingress-api/src/ws.ts:611-625`; neither changes.

## Global Constraints

- **No top-level `local` may be added to `server.lua`.** It is exactly at Lua's 200-slot main-function ceiling; one more and the resource does not load at all. New state goes into `WailsSessionSecurityPrivate`. Verify with a real compile (fengari), not a linter.
- Updates are trusted by **signature**, not by session. The fallback session grants nothing beyond fetching a bundle the resource verifies itself, which is what makes it safe to accept one after a failed auth.
- The fallback must never widen normal operation: it runs only after a hard auth error, only when `AUTO_UPDATE` is on, and its session mode is `update_only` and nothing else.
- A restart must be attempted **at most once per target version**. Two servers looping on a bad bundle is worse than the outage this plan prevents.
- `npm run test:security` passes at the end of every task.

---

### Task 1: Legacy update auth in the transport

**Files:**
- Modify: `Wails/stuff/server/ingress.js` (near `authRequest`, `validAuthResponse`, and the connect orchestration)
- Test: `scripts/test-wails-security.mjs`

**Interfaces:**
- Produces: private export `wailsConnectLegacyUpdate(requestId)` which performs `POST /auth` with the legacy body, opens the WebSocket with the returned token, and delivers `{ ok, sessionMode: 'update_only', latestVersion }` through the usual `deliver()` path.
- Produces: `validLegacyAuthResponse(value)` — requires `sessionToken` (64 hex) and `latestVersion` (a valid version string); every other field is ignored on purpose, because this response comes from a control plane that is by definition newer than this resource.

- [ ] **Step 1: Write the failing test**

```js
assert.match(nodeTransport, /function validLegacyAuthResponse\(/,
  "the fallback needs its own lenient response validator");
assert.match(nodeTransport, /registerPrivateExport\('wailsConnectLegacyUpdate'/,
  "Lua needs a way to request the update-only session");
// The whole point is that a newer control plane may send fields this build has never heard of.
const legacyValidator = blockBetween(nodeTransport, "function validLegacyAuthResponse(", "async function authRequest(");
assert.doesNotMatch(legacyValidator, /hasOnlyKeys/,
  "the fallback response must tolerate unknown fields");
```

- [ ] **Step 2: Run it to make sure it fails**

Run: `node scripts/test-wails-security.mjs`
Expected: FAIL on the first assertion.

- [ ] **Step 3: Implement**

Add next to `authRequest`:

```js
// The control plane answers a legacy body with an update-only session. Everything except the
// token and the version it is offering is deliberately ignored: this response comes from a
// version of the Panel that is newer than this resource, so unknown fields are expected rather
// than suspicious. Nothing here grants trust - the bundle it leads to is verified by signature.
function validLegacyAuthResponse(value) {
    return isPlainObject(value)
        && typeof value.sessionToken === 'string'
        && /^[0-9a-f]{64}$/.test(value.sessionToken)
        && typeof value.latestVersion === 'string'
        && value.latestVersion.length >= 1
        && value.latestVersion.length <= 64;
}

async function legacyUpdateAuthRequest() {
    const rawServerName = String(GetConvar('sv_hostname', '') || '').trim().slice(0, 100);
    const response = await postAuthJson('/auth', {
        version: RESOURCE_VERSION,
        ...(rawServerName ? { serverName: rawServerName } : {})
    });
    if (!validLegacyAuthResponse(response.body)) {
        throw codedAuthError('auth_protocol_malformed', 'legacy update auth response was malformed');
    }
    return response.body;
}
```

Then a `connectLegacyUpdate()` that mirrors the existing connect flow but calls `legacyUpdateAuthRequest()` and marks the resulting session `update_only`. Reuse the socket setup rather than duplicating it: factor the WebSocket opening out of `connect()` into a helper both call, so only the auth step differs. Register it as `wailsConnectLegacyUpdate` and deliver the result through `deliver(requestId, ...)` like every other export — never a returned promise (see AGENTS.md on the Lua↔JS bridge).

- [ ] **Step 4: Run the tests**

Run: `node scripts/test-wails-security.mjs && node --check Wails/stuff/server/ingress.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add Wails/stuff/server/ingress.js scripts/test-wails-security.mjs
git commit -m "Add the legacy update-only auth request to the transport"
```

---

### Task 2: Use the fallback when auth fails hard

**Files:**
- Modify: `Wails/stuff/server/server.lua` (`logInitialConnectFailure`'s caller, around the `hardAuthErrors` table at :4104)
- Test: `scripts/test-wails-security.mjs`

**Interfaces:**
- Consumes: `wailsConnectLegacyUpdate` from Task 1.
- Produces: `WailsSessionSecurityPrivate.attemptSelfHealUpdate(reason)` returning `true` when an update was staged.

- [ ] **Step 1: Write the failing test**

```js
assert.match(server, /WailsSessionSecurityPrivate\.attemptSelfHealUpdate = function/);
// A hard auth error must try to heal before it gives up, or an outdated fleet can never recover.
const hardErrorBlock = blockBetween(server, "local hardAuthErrors = {", "logDev('connect failed: ");
assert.match(hardErrorBlock, /attemptSelfHealUpdate/,
  "a hard auth error must attempt the signed update before locking the gate");
```

- [ ] **Step 2: Run it to make sure it fails**

Run: `node scripts/test-wails-security.mjs`
Expected: FAIL.

- [ ] **Step 3: Implement**

```lua
-- A resource that cannot authenticate because it is older than the control plane still has one
-- way out: the legacy update-only session. It grants nothing except the right to fetch a bundle
-- this resource verifies by signature itself, so accepting one after a failed auth adds no trust.
-- Without it an outdated fleet stays down until someone opens an SSH session on every box.
WailsSessionSecurityPrivate.attemptSelfHealUpdate = function(reason)
    if not AUTO_UPDATE then return false end
    if WailsSessionSecurityPrivate.selfHealAttempted then return false end
    WailsSessionSecurityPrivate.selfHealAttempted = true
    logWarn(('Attempting a signed self-heal update after %s.'):format(tostring(reason)))
    local result = callIngress(function(requestId)
        ingress():wailsConnectLegacyUpdate(requestId)
    end, 20000)
    if not result.ok then
        logWarn('Self-heal update unavailable: ' .. tostring(result.error or 'unknown error'))
        return false
    end
    WailsSessionSecurityPrivate.controlPlaneSessionMode = 'update_only'
    local scheduled, complete = checkForUpdate()
    if not complete then
        logWarn('Self-heal update check did not complete.')
        return false
    end
    if not scheduled then
        logWarn('The license server offered no newer signed build; this resource stays locked.')
        return false
    end
    WailsSessionSecurityPrivate.updatePending = true
    return WailsSessionSecurityPrivate.requestSelfHealRestart(result.data and result.data.latestVersion)
end
```

and in the hard-error branch, replace the bare lock:

```lua
        local hardReason = hardAuthErrors[tostring(result.errorCode or '')]
        if hardReason then
            if not WailsSessionSecurityPrivate.attemptSelfHealUpdate(hardReason) then
                lockProtectionGate(hardReason, true)
            end
        end
```

`selfHealAttempted` is a field on the existing table, not a new top-level local.

- [ ] **Step 4: Run the tests and compile the chunk**

Run: `node scripts/test-wails-security.mjs` and the fengari compile check.
Expected: PASS and `compiles`.

- [ ] **Step 5: Commit**

```bash
git add Wails/stuff/server/server.lua scripts/test-wails-security.mjs
git commit -m "Attempt a signed self-heal update before locking the gate"
```

---

### Task 3: One restart per target version

**Files:**
- Modify: `Wails/stuff/server/server.lua`
- Test: `scripts/test-wails-security.mjs`

**Interfaces:**
- Produces: `WailsSessionSecurityPrivate.requestSelfHealRestart(targetVersion)`.

An update that still fails to authenticate would otherwise restart, update, restart forever, on every customer server at once. The brake is a resource KVP holding the version already restarted for.

- [ ] **Step 1: Write the failing test**

```js
assert.match(server, /WailsSessionSecurityPrivate\.requestSelfHealRestart = function/);
assert.match(server, /SetResourceKvp\('wails:selfheal:version'/,
  "the restart brake must survive the restart it triggers");
const brake = blockBetween(server, "WailsSessionSecurityPrivate.requestSelfHealRestart = function", "local function heartbeat(");
assert.match(brake, /GetResourceKvpString\('wails:selfheal:version'\)/);
```

- [ ] **Step 2: Run it to make sure it fails**

Run: `node scripts/test-wails-security.mjs`
Expected: FAIL.

- [ ] **Step 3: Implement**

```lua
-- One automatic restart per target version. A bundle that installs but still cannot authenticate
-- would otherwise put every customer server into a restart loop, which is worse than the outage
-- this whole path exists to avoid. The marker is written before the restart is requested, so a
-- crash between the two still counts as an attempt.
WailsSessionSecurityPrivate.requestSelfHealRestart = function(targetVersion)
    local target = type(targetVersion) == 'string' and #targetVersion >= 1 and #targetVersion <= 64
        and targetVersion or 'unknown'
    local previousOk, previous = pcall(GetResourceKvpString, 'wails:selfheal:version')
    if previousOk and previous == target then
        logWarn(('Already restarted once for version %s and it still cannot authenticate. '
            .. 'Staying down; check the signed bundle in the panel.'):format(target))
        lockProtectionGate('self-heal update did not resolve the auth failure', true)
        return false
    end
    local stored = pcall(SetResourceKvp, 'wails:selfheal:version', target)
    if not stored then
        logWarn('Could not persist the self-heal marker; not restarting to avoid a loop.')
        lockProtectionGate('self-heal marker could not be persisted', true)
        return false
    end
    pcall(Citizen.InvokeNative, 0x21C7A35B, 0) -- FlushResourceKvp
    logWarn(('Signed update to %s staged. Restarting the FXServer to complete it.'):format(target))
    return WailsSessionSecurityPrivate.scheduleSharedInstallerRestart(
        ('applying signed self-heal update to %s'):format(target)
    )
end
```

Clear the marker on the next fully successful authentication, so a later, unrelated failure is allowed its own single attempt: in the branch that commits a full policy snapshot, `pcall(DeleteResourceKvp, 'wails:selfheal:version')`.

- [ ] **Step 4: Run the tests and compile the chunk**

Run: `node scripts/test-wails-security.mjs` and the fengari compile check.
Expected: PASS and `compiles`.

- [ ] **Step 5: Commit**

```bash
git add Wails/stuff/server/server.lua scripts/test-wails-security.mjs
git commit -m "Restart at most once per self-heal target version"
```

---

### Task 4: Record it and state the remaining hole

**Files:**
- Modify: `AGENTS.md`
- Modify: `TODO.md`

- [ ] **Step 1: Describe the path in AGENTS.md**

Next to the auth/update section: a hard auth error now attempts the legacy update-only session first, applies the signed bundle, and restarts once per target version; the marker lives in resource KVP and is cleared on the next successful full auth.

- [ ] **Step 2: Raise the VersionBundle TODO to a blocker**

The existing item about registering `0.2.0` as a `VersionBundle` stops being optional. Self-healing can only work when the panel actually has a newer signed bundle to offer — with no registered bundle the control plane has nothing to hand out and the server stays down exactly as before. Note that every release must be registered before it is rolled out, and that this is now load-bearing rather than housekeeping.

- [ ] **Step 3: Run everything**

Run: `npm run test:security`
Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add AGENTS.md TODO.md
git commit -m "Document the self-heal update path"
```

---

## What this plan deliberately does not do

- It does not make the resource trust anything new. The fallback session can fetch a bundle and nothing else; the bundle is verified by signature exactly as before, and the protection gate stays locked throughout.
- It does not cover a control plane with no registered bundle. There is nothing to download in that case, so the server stays down — which is why Task 4 turns the registration TODO into a release requirement rather than leaving it as a nice-to-have.
- It does not retry forever. One fallback attempt per boot, one restart per target version. A resource that cannot heal is supposed to stay down loudly rather than thrash.
