# Security verification status

This document separates implemented protection contracts from tests that require a real FXServer,
real gameplay resources or an executor test environment. Passing a source/runtime-model test is
never presented as proof that a live FiveM client cannot be bypassed.

## Implemented and automatically verified

| Boundary | Implemented contract | Automated evidence |
| --- | --- | --- |
| Installed events | Per-resource inventory, exact event/callsite, connection epoch, session, sequence, one-shot consumption, payload/rate/state checks | `test-shared-installer.mjs`, `test-server-authority.mjs` |
| Coverage rollout | Stable SHA-256 coverage fingerprint, explicit dynamic/ignored/escrow/failed status, Panel warning and exact-fingerprint acknowledgement | Ingress and Panel route tests |
| Action grants | Resource/native/target scoped, one-shot automatic grants, five-second hard maximum | `test-shared-installer.mjs`, `test-wails-security.mjs` |
| Server authority | OneSync state, current/first network owner, routing bucket, admission identifiers, aggregate low-rate guards | `test-server-authority.mjs`, `test-detection-evasion.mjs` |
| Detections | Additive current and legacy NoClip, bounded sampler jitter, horizontal movement/velocity contradiction, whitelist/rate boundary tests | `test-legacy-detection-coverage.mjs`, `test-detection-evasion.mjs` |
| Native invariants | Central catalog, six declarative rule forms, generation-safe sampling, telemetry-only rollout | `test-native-invariant-engine.mjs` |
| Reports and evidence | Exact report ACK/witness and durable ban record before optional evidence/remote I/O | `test-wails-security.mjs` |
| Transport and heartbeat | Authenticated transport, replay/shape guards, real Poly1305 vectors, packet-loss indexing and policy binding | `test-secure-transport.mjs`, `test-heartbeat-crypto.mjs` |
| Artifact | Manifest/runtime/update integrity and bundled runtime checks | `test-resource-artifact.mjs` |

The exhaustive legacy configuration map is executable code in
`scripts/legacy-detection-matrix.mjs`. Every old key is classified as a detection, policy, retained
setting, stronger replacement or intentionally retired dead path. Detection entries additionally
state whether they cancel, report or ban and whether their evidence is server-authoritative or
client-correlated.

## Deliberate security boundary

Wails currently remains pure Lua/JavaScript. It can protect its resource VM, bind messages to an
authenticated session and compare replicated OneSync state, but it cannot attest that the GTA
process, native dispatcher, injected DLLs, operating system or kernel are clean. A completely
consistent fake client can only be contradicted by independent server-owned state.

The installer also cannot infer the business rules of arbitrary third-party resources. A filename
or callsite can prove where a call originated; it cannot prove that a player owns a vehicle, may
withdraw money, has an inventory item or has a required job grade. Those decisions must remain in
the receiving server resource and use server-owned data. Risky or incomplete installer coverage is
therefore visible and requires acknowledgement; that acknowledgement is operational approval, not
a substitute for business authorization.

## Required live acceptance

Before describing the event hooks or detections as live-verified, perform the checklist in
`ACCEPTANCE.md` after a complete FXServer restart. Record at least:

- FXServer artifact and Wails version;
- SHA-256 hashes of the exact `dist/Wails` files under test;
- enabled detection policy and coverage fingerprint;
- every positive resource flow and negative attack vector;
- observed kick/ban/log/evidence result and false-positive result;
- whether the test used Lua, JavaScript, a raw Internal bridge, a high-level wrapper or a native
  dispatcher path.

