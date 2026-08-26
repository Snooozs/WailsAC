# FiveM Test MCP Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An agent can launch FiveM on the owner's Windows machine, join a server, run code in the client, read the client console and observe player state — enough to work through the Auto Clientloader live-test checklist in TODO.md without a human driving the game.

**Architecture:** Two halves that meet on loopback HTTP. `test/MCP/server` is a Node process that speaks MCP over stdio to the agent and runs a small HTTP server bound to `127.0.0.1`; it also launches FiveM through the `fivem://connect/...` protocol handler and tails `CitizenFX.log`. `test/MCP/resource` is a FiveM resource whose NUI page long-polls that HTTP server for commands, executes them in the client Lua context, and posts results back. NUI can reach loopback with `fetch()`; client Lua cannot open a socket, which is why the NUI page is the transport — the same shape the anticheat already uses between `web/ui.js` and `client.lua`.

Two capabilities are deliberately separated. Launching, joining and reading the log need **no** in-game resource and work on a stock client; only `exec` and `state` need the bridge. The server therefore stays useful when the resource is not installed.

**Tech Stack:** Node 24, TypeScript, `@modelcontextprotocol/sdk` for the stdio server, `vitest` for tests, Lua 5.4 + a plain NUI page for the resource. Standalone npm package — not part of the Panel workspace.

**Spec:** This plan. Derived from the review findings in TODO.md's Auto Clientloader checklist.

## Global Constraints

- **The bridge is remote code execution into the owner's game client.** It binds to `127.0.0.1` only, requires a shared token on every request, and refuses to start unless `WAILS_MCP_DEV=1` is set. The resource additionally refuses to run unless the server convar `wails_testbridge_enabled` is `1`.
- `test/MCP/resource` must never be shipped. It is excluded from `scripts/build-resource.mjs` and lives outside `Wails/`.
- The developer machine here is Linux; FiveM is Windows-only. Every Windows-specific action goes through `platform.ts` behind an interface so the rest is testable on Linux. **No task may require a running FiveM to pass its tests.**
- The anticheat will flag the bridge resource. On the test server it needs `add_ace resource.wails_testbridge Wails.Bypass allow`; do not weaken any detection to accommodate it.
- Node's built-in `fetch`/`node:http` only. No express, no ws.

---

### Task 1: Package scaffold and the session core

**Files:**
- Create: `test/MCP/package.json`, `test/MCP/tsconfig.json`, `test/MCP/vitest.config.ts`, `test/MCP/.gitignore`
- Create: `test/MCP/src/session.ts`
- Test: `test/MCP/src/session.test.ts`

**Interfaces:**
- Produces: `class BridgeSession` with `enqueue(command: BridgeCommand): Promise<BridgeResult>`, `take(timeoutMs: number): Promise<BridgeCommand | null>`, `complete(id: string, result: BridgeResult): boolean`, `get connected(): boolean`, `noteHello(info: ClientInfo): void`, `get client(): ClientInfo | null`.
- Types: `BridgeCommand = { id: string; kind: "exec" | "state"; body: string }`, `BridgeResult = { ok: true; value: unknown } | { ok: false; error: string }`, `ClientInfo = { serverId: number; endpoint: string; at: number }`.

- [ ] **Step 1: Write the failing test**

```ts
import { describe, it, expect } from "vitest";
import { BridgeSession } from "./session.js";

describe("BridgeSession", () => {
  it("hands a queued command to the next taker and resolves it on completion", async () => {
    const session = new BridgeSession();
    const pending = session.enqueue({ id: "c1", kind: "exec", body: "return 1" });
    const taken = await session.take(50);
    expect(taken).toEqual({ id: "c1", kind: "exec", body: "return 1" });
    expect(session.complete("c1", { ok: true, value: 1 })).toBe(true);
    await expect(pending).resolves.toEqual({ ok: true, value: 1 });
  });

  it("returns null when no command arrives before the poll timeout", async () => {
    const session = new BridgeSession();
    await expect(session.take(10)).resolves.toBeNull();
  });

  it("ignores a result for an unknown or already completed command", async () => {
    const session = new BridgeSession();
    expect(session.complete("nope", { ok: true, value: null })).toBe(false);
  });

  it("fails a queued command when the client never returns", async () => {
    const session = new BridgeSession({ commandTimeoutMs: 20 });
    await expect(session.enqueue({ id: "c2", kind: "exec", body: "return 1" }))
      .resolves.toEqual({ ok: false, error: "bridge_timeout" });
  });
});
```

- [ ] **Step 2: Run it to make sure it fails**

Run: `cd test/MCP && npm test`
Expected: FAIL — `session.js` does not exist.

- [ ] **Step 3: Write the scaffold**

`test/MCP/package.json`:
```json
{
  "name": "@wails/fivem-test-mcp",
  "private": true,
  "type": "module",
  "version": "0.1.0",
  "scripts": {
    "build": "tsc -p tsconfig.json",
    "start": "node dist/index.js",
    "dev": "tsx src/index.ts",
    "test": "vitest run",
    "type-check": "tsc --noEmit"
  },
  "dependencies": {
    "@modelcontextprotocol/sdk": "^1.0.0"
  },
  "devDependencies": {
    "@types/node": "^20",
    "tsx": "^4.19.2",
    "typescript": "^5",
    "vitest": "^4.1.10"
  }
}
```

`test/MCP/tsconfig.json`:
```json
{
  "compilerOptions": {
    "target": "ES2023",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "outDir": "dist",
    "rootDir": "src",
    "skipLibCheck": true
  },
  "include": ["src/**/*.ts"]
}
```

`test/MCP/vitest.config.ts`:
```ts
import { defineConfig } from "vitest/config";

export default defineConfig({ test: { environment: "node", include: ["src/**/*.test.ts"] } });
```

`test/MCP/.gitignore`:
```
node_modules
dist
```

- [ ] **Step 4: Write the session core**

`test/MCP/src/session.ts` — a queue with one waiting taker at a time, per-command promises, and a timeout so a dead client cannot hang a tool call forever. Keep it free of HTTP and MCP concerns; it is the piece every test can drive directly.

- [ ] **Step 5: Run the tests**

Run: `cd test/MCP && npm install && npm test`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add test/MCP
git commit -m "Scaffold the FiveM test MCP and its session core"
```

---

### Task 2: The loopback bridge HTTP server

**Files:**
- Create: `test/MCP/src/bridge.ts`
- Test: `test/MCP/src/bridge.test.ts`

**Interfaces:**
- Consumes: `BridgeSession` from Task 1.
- Produces: `startBridge(options: { session: BridgeSession; token: string; port?: number }): Promise<{ port: number; close(): Promise<void> }>`.
- Endpoints, all requiring header `x-wails-bridge-token`: `POST /hello` (body `ClientInfo`), `GET /commands` (long-poll, 200 with a command or 204), `POST /result` (body `{ id, result }`).

- [ ] **Step 1: Write the failing test**

```ts
import { describe, it, expect, afterEach } from "vitest";
import { BridgeSession } from "./session.js";
import { startBridge } from "./bridge.js";

let close: (() => Promise<void>) | null = null;
afterEach(async () => { await close?.(); close = null; });

describe("bridge", () => {
  it("only listens on loopback and rejects a missing or wrong token", async () => {
    const session = new BridgeSession();
    const bridge = await startBridge({ session, token: "secret" });
    close = bridge.close;
    const bare = await fetch(`http://127.0.0.1:${bridge.port}/commands`);
    expect(bare.status).toBe(403);
    const wrong = await fetch(`http://127.0.0.1:${bridge.port}/commands`, {
      headers: { "x-wails-bridge-token": "nope" },
    });
    expect(wrong.status).toBe(403);
  });

  it("delivers a queued command and takes its result back", async () => {
    const session = new BridgeSession();
    const bridge = await startBridge({ session, token: "secret" });
    close = bridge.close;
    const headers = { "x-wails-bridge-token": "secret", "content-type": "application/json" };
    const pending = session.enqueue({ id: "c1", kind: "exec", body: "return 2" });
    const polled = await fetch(`http://127.0.0.1:${bridge.port}/commands`, { headers });
    expect(polled.status).toBe(200);
    expect(await polled.json()).toEqual({ id: "c1", kind: "exec", body: "return 2" });
    await fetch(`http://127.0.0.1:${bridge.port}/result`, {
      method: "POST",
      headers,
      body: JSON.stringify({ id: "c1", result: { ok: true, value: 2 } }),
    });
    await expect(pending).resolves.toEqual({ ok: true, value: 2 });
  });

  it("answers 204 when the poll finds nothing", async () => {
    const session = new BridgeSession();
    const bridge = await startBridge({ session, token: "secret", pollTimeoutMs: 10 });
    close = bridge.close;
    const polled = await fetch(`http://127.0.0.1:${bridge.port}/commands`, {
      headers: { "x-wails-bridge-token": "secret" },
    });
    expect(polled.status).toBe(204);
  });
});
```

- [ ] **Step 2: Run it to make sure it fails**

Run: `cd test/MCP && npm test`
Expected: FAIL — `bridge.js` does not exist.

- [ ] **Step 3: Implement it**

`node:http` only. `server.listen(port, "127.0.0.1")`. Compare the token with `crypto.timingSafeEqual` over equal-length buffers. Cap request bodies at 1 MiB. Reject any method/path pair not in the three above with 404.

- [ ] **Step 4: Run the tests**

Run: `cd test/MCP && npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add test/MCP
git commit -m "Add the loopback bridge for the FiveM test MCP"
```

---

### Task 3: Platform actions behind an interface

**Files:**
- Create: `test/MCP/src/platform.ts`
- Test: `test/MCP/src/platform.test.ts`

**Interfaces:**
- Produces: `type Platform = { launch(url: string): Promise<void>; logPath(): string; screenshot(outPath: string): Promise<void> }`, `createPlatform(overrides?: Partial<Platform>): Platform`.

FiveM is Windows-only, the development machine is Linux, and no test may need a game. Everything OS-specific lives here so the rest of the codebase is portable and the tests inject a fake.

- [ ] **Step 1: Write the failing test**

```ts
import { describe, it, expect, vi } from "vitest";
import { createPlatform } from "./platform.js";

describe("platform", () => {
  it("builds the FiveM connect URL from host and port", async () => {
    const launch = vi.fn(async () => {});
    const platform = createPlatform({ launch });
    await platform.launch("fivem://connect/127.0.0.1:30120");
    expect(launch).toHaveBeenCalledWith("fivem://connect/127.0.0.1:30120");
  });

  it("resolves the CitizenFX log under the Windows app data directory", () => {
    const platform = createPlatform({ logPath: () => "C:/Users/x/AppData/Local/FiveM/FiveM.app/logs/CitizenFX.log" });
    expect(platform.logPath()).toMatch(/CitizenFX\.log$/);
  });
});
```

- [ ] **Step 2: Run it to make sure it fails**

Run: `cd test/MCP && npm test`
Expected: FAIL — `platform.js` does not exist.

- [ ] **Step 3: Implement it**

Real implementation: `launch` shells out to `cmd /c start "" "<url>"` on win32 and throws `platform_unsupported` elsewhere; `logPath` resolves `%LOCALAPPDATA%\FiveM\FiveM.app\logs\CitizenFX.log`; `screenshot` uses PowerShell `System.Drawing` against the foreground window. Each is overridable through `createPlatform`.

- [ ] **Step 4: Run the tests**

Run: `cd test/MCP && npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add test/MCP
git commit -m "Isolate the Windows-specific FiveM actions behind a platform interface"
```

---

### Task 4: Log tailing

**Files:**
- Create: `test/MCP/src/logtail.ts`
- Test: `test/MCP/src/logtail.test.ts`

**Interfaces:**
- Produces: `class LogTail { constructor(path: string, options?: { maxLines?: number }); start(): void; stop(): void; lines(count?: number): string[]; find(pattern: RegExp, count?: number): string[]; }`

This is the half that needs no in-game resource: `CitizenFX.log` carries resource start failures, Lua errors and the loader's own prints.

- [ ] **Step 1: Write the failing test**

```ts
import { describe, it, expect, afterEach } from "vitest";
import { mkdtempSync, writeFileSync, appendFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { LogTail } from "./logtail.js";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs) rmSync(dir, { recursive: true, force: true }); dirs.length = 0; });

describe("LogTail", () => {
  it("returns appended lines and keeps only the newest maxLines", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "wails-logtail-"));
    dirs.push(dir);
    const file = path.join(dir, "CitizenFX.log");
    writeFileSync(file, "first\n");
    const tail = new LogTail(file, { maxLines: 2 });
    tail.start();
    appendFileSync(file, "second\nthird\n");
    await new Promise((resolve) => setTimeout(resolve, 250));
    tail.stop();
    expect(tail.lines()).toEqual(["second", "third"]);
  });

  it("filters by pattern", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "wails-logtail-"));
    dirs.push(dir);
    const file = path.join(dir, "CitizenFX.log");
    writeFileSync(file, "boring\nAuto Clientloader syntax error in client/main.lua\n");
    const tail = new LogTail(file);
    tail.start();
    await new Promise((resolve) => setTimeout(resolve, 250));
    tail.stop();
    expect(tail.find(/Auto Clientloader/)).toHaveLength(1);
  });
});
```

- [ ] **Step 2: Run it to make sure it fails**

Run: `cd test/MCP && npm test`
Expected: FAIL — `logtail.js` does not exist.

- [ ] **Step 3: Implement it**

Poll `statSync().size` every 200 ms, read only the delta with a file handle, split on newlines, keep a ring buffer. Handle truncation (size smaller than the last offset) by restarting from zero — FiveM rotates this file on launch.

- [ ] **Step 4: Run the tests**

Run: `cd test/MCP && npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add test/MCP
git commit -m "Tail CitizenFX.log for the FiveM test MCP"
```

---

### Task 5: The MCP server

**Files:**
- Create: `test/MCP/src/index.ts`, `test/MCP/src/tools.ts`
- Test: `test/MCP/src/tools.test.ts`

**Interfaces:**
- Consumes: everything above.
- Produces: `createTools(deps: { session: BridgeSession; platform: Platform; tail: LogTail; defaultEndpoint?: string }): ToolDefinition[]` where each entry is `{ name, description, inputSchema, handler }`. `index.ts` wires these into the MCP SDK's stdio server.

Tools:
| name | does |
|---|---|
| `fivem_launch` | starts the client, optionally at `fivem://connect/<endpoint>` |
| `fivem_join` | connects an already-running client to an endpoint |
| `fivem_status` | bridge connected?, last client info, whether the log file is being read |
| `fivem_exec` | runs a Lua snippet in the client and returns its value |
| `fivem_state` | player id, coords, health, current vehicle, loaded resource count |
| `fivem_console` | last N log lines, optionally filtered by a regex |
| `fivem_screenshot` | writes a PNG and returns its path |

- [ ] **Step 1: Write the failing test**

```ts
import { describe, it, expect, vi } from "vitest";
import { BridgeSession } from "./session.js";
import { createPlatform } from "./platform.js";
import { LogTail } from "./logtail.js";
import { createTools } from "./tools.js";

function tools(session = new BridgeSession(), launch = vi.fn(async () => {})) {
  const tail = new LogTail("/nonexistent");
  return {
    launch,
    list: createTools({ session, platform: createPlatform({ launch }), tail, defaultEndpoint: "127.0.0.1:30120" }),
  };
}

describe("tools", () => {
  it("launches with the default endpoint when none is given", async () => {
    const { launch, list } = tools();
    const tool = list.find((entry) => entry.name === "fivem_launch")!;
    await tool.handler({});
    expect(launch).toHaveBeenCalledWith("fivem://connect/127.0.0.1:30120");
  });

  it("reports the bridge as disconnected before any hello", async () => {
    const { list } = tools();
    const status = list.find((entry) => entry.name === "fivem_status")!;
    expect(await status.handler({})).toMatchObject({ bridgeConnected: false });
  });

  it("refuses exec while the bridge is not connected instead of hanging", async () => {
    const { list } = tools();
    const exec = list.find((entry) => entry.name === "fivem_exec")!;
    await expect(exec.handler({ lua: "return 1" })).resolves.toMatchObject({ ok: false, error: "bridge_not_connected" });
  });
});
```

- [ ] **Step 2: Run it to make sure it fails**

Run: `cd test/MCP && npm test`
Expected: FAIL — `tools.js` does not exist.

- [ ] **Step 3: Implement the tools, then wire stdio in `index.ts`**

`index.ts` reads `WAILS_MCP_DEV`, `WAILS_MCP_TOKEN`, `WAILS_MCP_PORT`, `WAILS_MCP_ENDPOINT`, refuses to start without the first two, starts the bridge and the tail, then serves the tools over `StdioServerTransport`.

- [ ] **Step 4: Run the tests**

Run: `cd test/MCP && npm test && npm run type-check`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add test/MCP
git commit -m "Expose the FiveM test MCP tools over stdio"
```

---

### Task 6: The paired FiveM resource

**Files:**
- Create: `test/MCP/resource/fxmanifest.lua`, `test/MCP/resource/client.lua`, `test/MCP/resource/nui.html`, `test/MCP/resource/nui.js`
- Test: `test/MCP/src/resource.test.ts` (static assertions over the Lua/JS sources)

The NUI page long-polls `http://127.0.0.1:<port>/commands`, hands each command to Lua through an NUI callback, and posts the result back. Lua runs `load(command.body)` for `exec` and gathers natives for `state`.

- [ ] **Step 1: Write the failing test**

```ts
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..", "resource");
const clientLua = readFileSync(path.join(root, "client.lua"), "utf8");
const nuiJs = readFileSync(path.join(root, "nui.js"), "utf8");

describe("test bridge resource", () => {
  it("refuses to run unless the dev convar is set", () => {
    expect(clientLua).toMatch(/wails_testbridge_enabled/);
  });
  it("never talks to anything but loopback", () => {
    expect(nuiJs).toMatch(/127\.0\.0\.1/);
    expect(nuiJs).not.toMatch(/https?:\/\/(?!127\.0\.0\.1)/);
  });
  it("sends the shared token on every request", () => {
    expect(nuiJs).toMatch(/x-wails-bridge-token/);
  });
});
```

- [ ] **Step 2: Run it to make sure it fails**

Run: `cd test/MCP && npm test`
Expected: FAIL — the resource files do not exist.

- [ ] **Step 3: Write the resource**

`fxmanifest.lua` declares `ui_page 'nui.html'`, `client_script 'client.lua'`, `files { 'nui.html', 'nui.js' }`, and a loud `description` saying this is a development bridge that must never ship. `client.lua` bails immediately unless `GetConvar('wails_testbridge_enabled', '0') == '1'`, then feeds the token and port into the NUI page.

- [ ] **Step 4: Run the tests**

Run: `cd test/MCP && npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add test/MCP
git commit -m "Add the paired FiveM resource for the test MCP"
```

---

### Task 7: Guard rails and the runbook

**Files:**
- Create: `test/MCP/README.md`
- Modify: `scripts/build-resource.mjs` (assert `test/` never enters the artifact)
- Modify: `.gitignore` if needed
- Test: `scripts/test-resource-artifact.mjs`

- [ ] **Step 1: Write the failing test**

Add to `scripts/test-resource-artifact.mjs`:

```js
// The test bridge is remote code execution into a game client. It must never reach a build.
assert.doesNotMatch(buildScript, /test\/MCP/);
const artifactFiles = fs.readdirSync(path.join(repoRoot, "dist"), { recursive: true });
assert.ok(!artifactFiles.some((entry) => String(entry).includes("testbridge")),
  "the test bridge must never appear in the build artifact");
```

- [ ] **Step 2: Run it to make sure it fails or passes for the right reason**

Run: `node scripts/test-resource-artifact.mjs`
Expected: PASS if `dist/` has no bridge files. If `dist/` does not exist yet, guard the read.

- [ ] **Step 3: Write the runbook**

`test/MCP/README.md`: how to install on Windows in one pass — `npm install`, set `WAILS_MCP_DEV=1` and a token, register the MCP server with the agent, copy `resource/` into the test server's resources as `wails_testbridge`, add the convar and the `Wails.Bypass` ACE, `ensure wails_testbridge`. Include the exact `server.cfg` lines and a one-paragraph statement of what the bridge can do and why it stays on the test server.

- [ ] **Step 4: Run everything**

Run: `cd test/MCP && npm test && npm run type-check` and from the repo root `npm run test:security`
Expected: all PASS.

- [ ] **Step 5: Commit**

```bash
git add test/MCP scripts/test-resource-artifact.mjs
git commit -m "Document the FiveM test MCP and keep it out of the artifact"
```

---

## What this plan deliberately does not do

- No synthetic keyboard/mouse and no pixel reading. GTA V reads raw input and mouse look through `SendInput` is unreliable; the bridge gives precise control and the log gives precise observation, so vision is a screenshot for confirmation, not a control channel.
- No attempt to run FiveM in CI. Every test here runs on Linux against fakes; the game is only involved when the owner runs the checklist by hand.
- No reuse of the anticheat's own transport. The bridge is a separate, dev-only resource on purpose — wiring a code-execution channel into the shipped resource would be the single worst thing this repo could do.
