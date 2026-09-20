# FiveM Test MCP

Lets an agent start FiveM on your Windows machine, join a server, run Lua inside the client, read
the client console and take screenshots — enough to work through the Auto Clientloader live-test
checklist in [TODO.md](../../TODO.md) without driving the game by hand.

## Read this first

The paired resource **executes Lua that the local agent sends, inside your game client**. That is
the whole point, and it is also exactly what a cheat client does. Consequences:

- It belongs on your own test server. Never a production server, never someone else's.
- It is never part of a release. `scripts/test-resource-artifact.mjs` fails the build if it appears
  in an artifact.
- On a Wails-protected server the anticheat will flag it, correctly. Give it the bypass ACE below
  rather than weakening a detection.
- The bridge listens on `127.0.0.1` only and requires a shared token, so nothing outside your
  machine can reach it — but anything running *on* your machine with the token can.

## Setup, once

**1. The MCP server** (on the Windows machine that runs FiveM):

```powershell
cd test\MCP
npm install
npm run build
```

**2. Register it with your agent.** Command `node`, argument `<repo>\test\MCP\dist\index.js`, with:

| variable | value |
|---|---|
| `WAILS_MCP_DEV` | `1` — required, the server refuses to start without it |
| `WAILS_MCP_TOKEN` | a random string, 8+ characters; must match the server convar below |
| `WAILS_MCP_PORT` | fixed port, e.g. `39100` (otherwise a random one is chosen and the convar cannot match) |
| `WAILS_MCP_ENDPOINT` | default server for `fivem_launch`, e.g. `127.0.0.1:30120` |
| `WAILS_MCP_LOG` | optional, follows this exact file instead of auto-detecting the client log |
| `WAILS_MCP_TRACE` | optional, `1` logs every bridge request and status code to stderr |

**3. The resource.** Copy `test/MCP/resource` into the test server's resources directory as
`wails_testbridge`, then add to `server.cfg` **before** `ensure wails_testbridge`:

```cfg
setr wails_testbridge_enabled 1
setr wails_testbridge_port 39100
setr wails_testbridge_token "the same value as WAILS_MCP_TOKEN"
ensure wails_testbridge
```

`setr`, not `set`: the resource reads these on the client, and a plain `set` convar never leaves
the server, so the bridge would report itself disabled no matter what the config says. The token
is therefore replicated to everyone on that server - one more reason this belongs on a test
server only.

The bypass is no longer an ACE. `Wails.Bypass` was removed on 2026-09-01 (an ACE that held at boot
did not hold at runtime on a real server), so an `add_ace ... Wails.Bypass` line does nothing.
Exempt your own account in the Panel instead: server → **Bypass**, add a group with your
identifier and `allDetections`. It takes effect with the next policy snapshot, no restart. Tamper,
Anti-Vanity, event triggers and manual bans can never be exempted, and the bridge has not been
re-checked against those since the ACE went away — if `fivem_exec` gets you flagged, read the exact
reason in the server console instead of widening anything.

Leaving `wails_testbridge_enabled` at `0` — or simply not setting it — makes the resource a no-op,
which is what every other server should have.

## Tools

| tool | needs the resource | does |
|---|---|---|
| `fivem_launch` | no | starts FiveM and connects it to an endpoint |
| `fivem_join` | no | connects an already running client |
| `fivem_console` | no | recent `CitizenFX.log` lines, optionally filtered by a regex |
| `fivem_screenshot` | no | captures the primary screen to a PNG |
| `fivem_status` | no | whether the bridge is connected, which client, whether the log is followed |
| `fivem_exec` | yes | runs a Lua snippet in the client and returns its value |
| `fivem_state` | yes | player id, coordinates, health, vehicle, resource count |

`fivem_console` alone answers most of the clientloader checklist: resource start failures, Lua
errors and every client `print` land in that file.

Current FiveM builds write one `logs/CitizenFX_log_<timestamp>.log` per launch rather than a
single `CitizenFX.log`. The newest one is resolved on every poll, so relaunching the game moves
the tail to the new file by itself and drops the previous session's lines; `fivem_status` reports
the file actually being followed.

## Checking it works

`fivem_status` before the game is running should report `bridgeConnected: false` and a log path.
After `fivem_launch` and a join, it should report the server id. Then:

```
fivem_exec  lua: "return GetPlayerServerId(PlayerId())"
fivem_state
fivem_console  pattern: "Auto Clientloader"
```

If `fivem_exec` returns `bridge_not_connected`, the resource is not running, the convars do not
match the environment variables, or the port differs.

## Development

`npm test` runs everything against fakes and needs neither Windows nor a game. Anything OS-specific
lives in `src/platform.ts` behind an interface for exactly that reason — keep it that way, or the
suite stops running on the Linux side of this project.
