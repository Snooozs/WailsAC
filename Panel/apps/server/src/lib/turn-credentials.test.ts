import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

describe("generateTurnCredentials", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv("TURN_SECRET", "unit-test-secret");
    vi.stubEnv("TURN_URL", "turn:turn.example.test:3478");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  it("offers the relay over UDP and over TCP, UDP first", async () => {
    const { generateTurnCredentials } = await import("./turn-credentials.js");
    const servers = generateTurnCredentials()!.iceServers;
    const relay = servers.find((server) => server.username)!;

    expect(relay.urls).toEqual([
      "turn:turn.example.test:3478",
      "turn:turn.example.test:3478?transport=tcp",
    ]);
  });

  it("keeps a transport the operator pinned and does not add a second one", async () => {
    vi.stubEnv("TURN_URL", "turn:turn.example.test:3478?transport=udp");
    const { turnUrls } = await import("./turn-credentials.js");

    expect(turnUrls()).toEqual(["turn:turn.example.test:3478?transport=udp"]);
  });

  it("signs the username the way coturn's auth-secret mode verifies it", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-22T12:00:00Z"));
    const { generateTurnCredentials } = await import("./turn-credentials.js");
    const relay = generateTurnCredentials()!.iceServers.find((server) => server.username)!;

    expect(relay.username).toBe(`${Math.floor(Date.parse("2026-10-22T12:00:00Z") / 1000) + 3600}:wails`);
    expect(relay.credential).toBe(
      createHmac("sha1", "unit-test-secret").update(relay.username!).digest("base64")
    );
  });

  it("hands out the STUN entry without credentials", async () => {
    const { generateTurnCredentials } = await import("./turn-credentials.js");
    const [stun] = generateTurnCredentials()!.iceServers;

    expect(stun).toEqual({ urls: ["stun:turn.example.test:3478"] });
  });
});
