# IDEA-022 — The Redis Lua scripts of the ingress, executed by a real Redis

**Question it answers:** the ingress decides who may open a socket, who owns a license's socket, who is rate limited and what the Globe page
keeps with four Lua scripts and a handful of Redis commands (`session-token.ts`, `socket-ownership.ts`, `redis-rate-limit.ts`,
`globe-store.ts`, the key-exchange store in `control-plane-crypto.ts`, and the server's publish script in `hub.ts`). The Panel's unit tests replace Redis by a JavaScript fake that recognises a script by a piece of its text
(`script.includes('redis.call("INCR"')`), so **no test has ever run this Lua**. Do the scripts do what the code around them assumes? What
do they leave behind in Redis, for how long, and how is the production Redis started?

Status: **PASSED as a prototype, three findings plus a correction (F-043, F-044, F-045, F-035).** A throwaway `redis-server` 7.0.15 (unix
socket in a private directory under `/dev/shm`, nothing persisted, removed at exit) runs the Panel's own modules, loaded in place and
unmodified. `ioredis` is not installed in this environment, so `src/resp.mjs` is a small RESP2 client with the ioredis calls these modules
use; the point is that the Panel's scripts and commands reach a real Redis, not that ioredis does. Nothing in `Panel/` was changed, no
other Redis was contacted, the only password and addresses are made up.

This is E3 for **script semantics, lifetimes and key contents** (executed against Redis 7.0.15) and E1 for what differs from production:
the image is `redis:7-alpine` (not run here), ioredis (connection handling, retries, auto-pipelining) is not exercised, and the cluster
tests use one node holding all slots.

## How it works

* `src/redis-server.mjs` starts and stops the throwaway server (`startTempRedis({ extraArgs, inheritDefaults, dir })`).
* `startTempCluster()` starts a cluster-enabled node on its own cluster-bus port: a cluster node also listens on client port + 10000 (10000 for `--port 0`), so two of them started in parallel by different test files collided and one died, which showed up as an intermittent `ECONNREFUSED` in the full run (found by the full run, not by running the files one at a time). `startTempRedis` now reports an early exit with the server's stderr instead of retrying a dead socket.
* `src/resp.mjs` speaks RESP2 over the socket: `eval`, `get`, `set … EX/PX/NX`, hashes, sorted sets, `multi().…exec()`, `publish`,
  `subscribe`, and any other command by name.
* `test/support.mjs` loads the real modules with `tools/load-panel-module.mjs` (`INGRESS_SRC` points the same tests at a changed copy for the
  mutation run; `maxmind` is stubbed because the GeoIP database is not here, and the geo readers and the VPN lookup are replaced by test readers, so
  no data file and no network are involved).
* `src/ledger.mjs` reads the non-test source of `ingress-api` and `server` and lists every Redis write with what ends its life
  (`REDIS-LEDGER.md`, regenerate with `node bin/redis-ledger.mjs --write`; a test fails when the document is stale).

## What is held (all executed unless marked)

| Subject | Held |
|---|---|
| Session token (`session-token.ts`) | issue writes the pending record and the per-license index under SHA-256 digests (never the token), both with exactly the requested lifetime; a second issue for the same license and boot removes the first token; other boots/licenses are independent; redeem is single use, the replay marker lives 300 s and holds the license id; 50 parallel redemptions give exactly one `redeemed`; malformed stored JSON is a mismatch, never a grant; an unknown field passes the Lua but is refused (and consumed) by the shape check; lifetimes outside 15–120 s refused before Redis |
| A wrong license cannot burn a token | tried by two other licenses the token stays redeemable by its own license (F-045) |
| Socket ownership (`socket-ownership.ts`) | acquire gives lease, boot key (same lifetime) and a growing generation; the same boot takes over its own lease and the takeover is published; another boot is refused while the lease lives and may take it after it expired, the generation continues; renew and release work for the current owner only (both owner and boot are checked); a stale owner publishes nothing and releases nothing; 20 parallel acquires give 20 distinct generations; two boots racing leave exactly one boot as owner; invalid requests never reach Redis; the default lease is 15 s |
| Rate limit (`redis-rate-limit.ts`) | counts, allows up to the limit, window starts at the first hit and is not extended, the key is gone after the window, 100 parallel hits with limit 10 allow exactly 10, malformed requests refused first |
| Globe store (`globe-store.ts`) | country + blurred point (within the blur radius, deterministic) per player with a 24 h hash lifetime; **no key, field or value anywhere in Redis contains the IP**; the VPN verdict and its 6 h cache; an address that cannot be placed (or is country-only) removes the earlier point and verdict; caps (4096 geo fields, 1024 joins, 8192 seen fields, boundary cases); a rejoin replaces the earlier entry; old entries pruned; names cut to 64 characters |
| Key exchange store (`control-plane-crypto.ts`, `exchange.test.mjs`) | challenge stores one record under the exchange id with a 45 s lifetime, sealed (neither IP nor master key readable in the stored value); a full client round trip through the Panel's own client simulator; GETDEL makes a replay find nothing; a different caller IP, a tampered envelope and an expired exchange are refused; a malformed envelope is refused without deleting anybody's record; 20 challenges give 20 records; no signing key, no record |
| Downstream push, server side (`hub.ts` `PUBLISH_REQUIRED_TO_OWNER_SCRIPT`, `downstream.test.mjs`) | the script text is read out of `apps/server/src/realtime/hub.ts` in place and run by Redis against a lease written by the ingress acquire script: no owner publishes nothing, a valid owner publishes an envelope that a subscriber receives and the Panel's own `parseDownstreamDeliveryEnvelope` accepts with the same generation and token (`socketOwnershipMatchesTarget` true), 19-digit generation goes through; **differential over 6000 owner strings** (near-valid and random, including full-width digits, uppercase, wrong lengths, newlines, extra colons): the Lua format check and `parseIngressSocketOwner` agree on every one — no disagreement found |
| Persistence (`persistence.test.mjs`) | the compose command line of the `redis` service, started as written: snapshot rules on, append-only off; a pending session written by the Panel's code survives `SAVE` and a restart with the caller IP in it (F-043) |
| Cluster (`session-token`, `socket-ownership`) | a cluster-enabled node answers `CROSSSLOT` for both scripts (F-044), with a control script over two `{x}` keys that runs |
| Write ledger (static, E2) | all 17 write calls and 4 writing scripts of `ingress-api` and `server` end by themselves; the scanner is itself tested on synthetic sources |

## What it found

* **F-043** — production Redis snapshots to disk with Redis' built-in defaults: session records with the **caller IP in clear and the control-plane
  session keys**, live player data, screenshots and the Globe records reach `dump.rdb` in a directory the deploy keeps across releases. `/privacy`
  says "held for seconds only". (Image version not run, E1; proposal in the finding.)
* **F-044** — `socket-ownership.ts` and `session-token.ts` cannot run on Redis Cluster (`CROSSSLOT`): the `{licenseId}` hash tag on two keys suggests
  a property the third key and the pending/index keys do not have. Latent, production is one container.
* **F-045** — AGENTS.md says the session token is deleted on every connect attempt; the script leaves it when the caller's license differs, on
  purpose and better than the sentence. A stale sentence.
* **F-035 (extended to E3)** — the Globe record lives as long as anyone keeps joining, not "up to a day"; the VPN cache key is a truncated SHA-256 of the
  address and can be inverted by enumeration (measured speed on one core, whole IPv4 space extrapolated).

Observations that are not findings: the live roster key `license:<id>:live-players` is written with its own `livePlayersKey` in `ingress-api/handlers.ts` and spelled out by hand in three readers in `apps/server` (the Globe and screenshot keys go through shared builders in `@wails/types`); equal today, pinned by a test; a *wrong-IP* or tampered `/auth` envelope uses up the key-exchange record (GETDEL runs before the IP check), so whoever has seen an exchange id can make the real client's handshake fail once; the session token was built to avoid exactly that (F-045), the exchange record was not, and the exchange id is only visible to someone who can read the challenge response; the generation counter `ingress:socket-owner:{id}:generation` is the one key without a lifetime; the pending-session
record is read back with `cjson`, and the issue script deletes a key built inside the script (`ARGV[1] .. previous`) rather than one passed in `KEYS`;
a rate-limit key that somehow lost its lifetime would limit its caller for good (pinned in a `LATENT` test; the script itself cannot produce that state);
the "seen" hash is emptied when it passes 8192 fields, after which every connection that was online all along would appear as a recent join the next
time it is seen (pinned).

## Using it

```
for t in session-token socket-ownership rate-limit globe-store exchange downstream persistence ledger; do node --no-warnings --test cloud-code-ideen/ideas/idea_022_redis-oracle/test/$t.test.mjs; done
node cloud-code-ideen/ideas/idea_022_redis-oracle/bin/redis-ledger.mjs          # the write ledger
```
Needs a local `redis-server` (the tests skip without one). `INGRESS_SRC=/path/to/changed/ingress-api/src` runs the tests against an edited copy of the code.

## Verification

| What | Evidence |
|---|---|
| The scripts, lifetimes and key contents above | executed against Redis 7.0.15 (`session-token`, `socket-ownership`, `rate-limit`, `globe-store`, `persistence` tests) |
| The write ledger | static (E2) with a test that pins it to the source and tests of the scanner itself |
| Mutations of the Redis code | **78 deliberate breaks of the scripts, constants and cap/lifetime logic (`session-token.ts`, `socket-ownership.ts`, `redis-rate-limit.ts`, `globe-store.ts`, the exchange store of `control-plane-crypto.ts`, the server's publish script in `hub.ts`); all caught** (`test/mutations.test.mjs`, about 4–5 minutes; one candidate was dropped as equivalent: the `string.len(generation) < 1` test, because the pattern already refuses an empty generation). The runner first runs every test file against an unchanged copy and refuses to go on if it fails or runs nothing: a first version of the harness reported all 61 mutations as surviving in under five seconds, because the child `node --test` had inherited `NODE_TEST_CONTEXT`, believed it ran inside the parent's run and executed no test (exit 0); the opposite error, a copy that cannot load and so "fails" every test, would have looked like a perfect score. The first full run left 1 of 61 alive (release did not need the boot id to match: a test was added); the exchange store was added with 6 more, and its first control run caught that the copy lacked the client simulator. |
| Not covered | ioredis itself, how `hub.ts` handles the script's answer (timeouts, acknowledgements), `ws.ts`/`handlers.ts`/`maintenance.ts` (they construct their own client at import; the live-players and screenshot writes of `handlers.ts` and the maintenance locks are the next candidates), `hub.ts`'s ownership script, Redis restarts under load, the `redis:7-alpine` image |
