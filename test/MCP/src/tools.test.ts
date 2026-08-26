import { describe, it, expect, vi } from "vitest";
import { BridgeSession } from "./session.js";
import { createPlatform } from "./platform.js";
import { LogTail } from "./logtail.js";
import { createTools } from "./tools.js";

function setup(overrides: { session?: BridgeSession; launch?: () => Promise<void> } = {}) {
  const session = overrides.session ?? new BridgeSession({ commandTimeoutMs: 50 });
  const launch = vi.fn(overrides.launch ?? (async () => {}));
  const screenshot = vi.fn(async () => {});
  const tail = new LogTail("/nonexistent-citizenfx.log");
  const list = createTools({
    session,
    platform: createPlatform({ launch, screenshot, logPath: () => "/nonexistent-citizenfx.log" }),
    tail,
    defaultEndpoint: "127.0.0.1:30120",
  });
  const tool = (name: string) => list.find((entry) => entry.name === name)!;
  return { session, launch, screenshot, tool, list };
}

describe("tools", () => {
  it("exposes exactly the documented surface", () => {
    const { list } = setup();
    expect(list.map((entry) => entry.name).sort()).toEqual([
      "fivem_console",
      "fivem_exec",
      "fivem_join",
      "fivem_launch",
      "fivem_screenshot",
      "fivem_state",
      "fivem_status",
    ]);
  });

  it("launches with the default endpoint when none is given", async () => {
    const { launch, tool } = setup();
    await tool("fivem_launch").handler({});
    expect(launch).toHaveBeenCalledWith("fivem://connect/127.0.0.1:30120");
  });

  it("rejects a malformed endpoint instead of shelling it out", async () => {
    const { tool, launch } = setup();
    await expect(tool("fivem_join").handler({ endpoint: "1.2.3.4:30120; calc" }))
      .resolves.toMatchObject({ ok: false });
    expect(launch).not.toHaveBeenCalled();
  });

  it("reports the bridge as disconnected before any hello", async () => {
    const { tool } = setup();
    expect(await tool("fivem_status").handler({})).toMatchObject({ bridgeConnected: false });
  });

  it("refuses exec while the bridge is not connected instead of hanging", async () => {
    const { tool } = setup();
    await expect(tool("fivem_exec").handler({ lua: "return 1" }))
      .resolves.toEqual({ ok: false, error: "bridge_not_connected" });
  });

  it("round-trips exec through the session once the client is there", async () => {
    const session = new BridgeSession({ commandTimeoutMs: 500 });
    session.noteHello({ serverId: 1, endpoint: "127.0.0.1:30120", at: Date.now() });
    const { tool } = setup({ session });
    const pending = tool("fivem_exec").handler({ lua: "return 40 + 2" });
    const command = await session.take(200);
    expect(command).toMatchObject({ kind: "exec", body: "return 40 + 2" });
    session.complete(command!.id, { ok: true, value: 42 });
    await expect(pending).resolves.toEqual({ ok: true, value: 42 });
  });

  it("rejects an oversized lua payload", async () => {
    const session = new BridgeSession();
    session.noteHello({ serverId: 1, endpoint: "127.0.0.1:30120", at: Date.now() });
    const { tool } = setup({ session });
    await expect(tool("fivem_exec").handler({ lua: "x".repeat(64 * 1024 + 1) }))
      .resolves.toMatchObject({ ok: false, error: "lua_too_large" });
  });

  it("returns log lines and supports a filter", async () => {
    const { tool } = setup();
    expect(await tool("fivem_console").handler({ lines: 5 })).toMatchObject({ lines: [] });
    expect(await tool("fivem_console").handler({ pattern: "(" })).toMatchObject({ ok: false });
  });
});
