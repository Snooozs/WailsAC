import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";

const dbMock = vi.hoisted(() => ({
  license: { findUnique: vi.fn() },
  ban: { findUnique: vi.fn() },
  player: { findUnique: vi.fn() },
  auditEvent: { create: vi.fn() },
}));

vi.mock("@wails/database", () => ({ db: dbMock }));

import {
  enqueueGlobalDiscordLog,
  discordAuditMiddleware,
  flushDiscordWebhookQueue,
  invalidateLicenseWebhookCache,
  isDiscordWebhookUrl,
  observeLicenseDiscordEvent,
} from "./discord-webhooks.js";

const webhook = (id: string, token: string) =>
  `https://discord.com/api/webhooks/${id}/${token}`;

const globalBanUrl = webhook("111111111111111111", "global-ban-token-abcdefghijklmnopqrstuvwxyz");
const publicBanUrl = webhook("222222222222222222", "public-ban-token-abcdefghijklmnopqrstuvwxyz");
const licenseBanUrl = webhook("333333333333333333", "license-ban-token-abcdefghijklmnopqrstuvwxyz");
const antiCrackUrl = webhook("444444444444444444", "anti-crack-token-abcdefghijklmnopqrstuvwxyz");

function successfulFetch() {
  return vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
}

beforeEach(async () => {
  await flushDiscordWebhookQueue();
  vi.clearAllMocks();
  dbMock.auditEvent.create.mockResolvedValue({});
  for (const key of [
    "DISCORD_WEBHOOK_TICKETS",
    "DISCORD_WEBHOOK_CHAT",
    "DISCORD_WEBHOOK_PLAYERS",
    "DISCORD_WEBHOOK_BANS",
    "DISCORD_WEBHOOK_UNBANS",
    "DISCORD_WEBHOOK_PUBLIC_BANS",
    "DISCORD_WEBHOOK_ANTI_CRACK",
    "DISCORD_WEBHOOK_SERVER",
    "DISCORD_WEBHOOK_ADMIN",
  ]) {
    delete process.env[key];
  }
});

afterEach(async () => {
  await flushDiscordWebhookQueue();
  vi.unstubAllGlobals();
});

describe("Discord webhook URL validation", () => {
  it("only accepts HTTPS Discord webhook endpoints", () => {
    expect(isDiscordWebhookUrl(globalBanUrl)).toBe(true);
    expect(isDiscordWebhookUrl(globalBanUrl.replace("discord.com", "canary.discord.com"))).toBe(true);
    expect(isDiscordWebhookUrl(globalBanUrl.replace("https:", "http:"))).toBe(false);
    expect(isDiscordWebhookUrl(globalBanUrl.replace("discord.com", "discord.com.attacker.test"))).toBe(false);
    expect(isDiscordWebhookUrl("https://example.com/api/webhooks/111111111111111111/token")).toBe(false);
    expect(isDiscordWebhookUrl("not-a-url")).toBe(false);
  });
});

describe("persistent panel audit", () => {
  it("stores ticket mutations even though their dedicated Discord channel suppresses admin duplicates", async () => {
    const response = Object.assign(new EventEmitter(), { statusCode: 201 });
    const next = vi.fn();
    discordAuditMiddleware(
      {
        method: "POST",
        originalUrl: "/api/licenses/lic-1/tickets?source=panel",
        user: { id: "user-1", username: "staff", isAdmin: true },
        body: { message: "hello", password: "never-store-me" },
        query: { source: "panel" },
        ip: "203.0.113.5",
        get: vi.fn().mockReturnValue("Vitest"),
      } as never,
      response as never,
      next,
    );

    response.emit("finish");
    await vi.waitFor(() => expect(dbMock.auditEvent.create).toHaveBeenCalled());

    expect(next).toHaveBeenCalledTimes(1);
    expect(dbMock.auditEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        source: "PANEL",
        action: "POST /api/licenses/lic-1/tickets",
        actorId: "user-1",
        licenseId: "lic-1",
        statusCode: 201,
        metadata: expect.objectContaining({
          body: { message: "hello", password: "[redacted]" },
        }),
      }),
    });
  });
});

describe("Discord webhook delivery", () => {
  it("delivers a routine log without pinging the channel, with redirects disabled", async () => {
    const fetchMock = successfulFetch();
    vi.stubGlobal("fetch", fetchMock);
    process.env.DISCORD_WEBHOOK_CHAT = globalBanUrl;

    enqueueGlobalDiscordLog("chat", {
      title: "Chat message",
      description: "Complete message body",
    });
    await flushDiscordWebhookQueue();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [target, init] = fetchMock.mock.calls[0]!;
    expect(String(target)).toBe(`${globalBanUrl}?wait=true`);
    expect(init).toMatchObject({
      method: "POST",
      redirect: "error",
      headers: { "content-type": "application/json" },
    });
    const payload = JSON.parse(String(init.body));
    expect(payload.content).toBe("");
    // An empty parse list also stops an @everyone inside a log message - a crafted player name,
    // say - from reaching the channel through a routine webhook.
    expect(payload.allowed_mentions).toEqual({ parse: [] });
    expect(payload.embeds[0].description).toBe("Complete message body");
  });

  it("pings the channel only for anti-crack", async () => {
    const fetchMock = successfulFetch();
    vi.stubGlobal("fetch", fetchMock);
    process.env.DISCORD_WEBHOOK_ANTI_CRACK = antiCrackUrl;

    enqueueGlobalDiscordLog("antiCrack", { title: "Integrity failure" });
    await flushDiscordWebhookQueue();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]![0])).toBe(`${antiCrackUrl}?wait=true`);
    const payload = JSON.parse(String(fetchMock.mock.calls[0]![1].body));
    expect(payload.content).toBe("@everyone");
    expect(payload.allowed_mentions).toEqual({ parse: ["everyone"] });
  });

  it("sends anti-crack only to the staff env webhook, never to a license-configured sink", async () => {
    const fetchMock = successfulFetch();
    vi.stubGlobal("fetch", fetchMock);
    process.env.DISCORD_WEBHOOK_ANTI_CRACK = antiCrackUrl;
    // A stale AntiCrackWebhook can still sit in an existing license's settings JSON. It must be
    // inert: anti-crack names the customer's own installation as compromised, so routing a copy
    // to a sink they control would hand them the reason string their crack tripped.
    dbMock.license.findUnique.mockResolvedValue({
      id: "license-anti-crack-test",
      serverName: "Wails Test",
      serverIp: "203.0.113.10",
      settings: { EnableDiscordLogs: true, AntiCrackWebhook: licenseBanUrl },
    });

    await observeLicenseDiscordEvent("license-anti-crack-test", {
      type: "security:anti_crack",
      data: {
        action: "BLACKLISTED",
        reason: "integrity mismatch",
        detectedAt: "2026-07-26T20:00:00.000Z",
      },
    });
    await flushDiscordWebhookQueue();

    expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual([`${antiCrackUrl}?wait=true`]);
  });

  it("suppresses one transient ban-list startup sample but reports a repeated failure", async () => {
    const fetchMock = successfulFetch();
    vi.stubGlobal("fetch", fetchMock);
    process.env.DISCORD_WEBHOOK_SERVER = globalBanUrl;
    dbMock.license.findUnique.mockResolvedValue({
      id: "license-ban-list-health-test",
      serverName: "Wails Test",
      serverIp: "203.0.113.10",
      settings: { EnableDiscordLogs: false },
    });

    const failedReport = {
      type: "server:health",
      data: {
        version: "0.2.29",
        checks: { configLoaded: true, banListReady: false },
        reportedAt: "2026-08-31T13:05:00.000Z",
      },
    };

    await observeLicenseDiscordEvent("license-ban-list-health-test", failedReport);
    await flushDiscordWebhookQueue();
    expect(fetchMock).not.toHaveBeenCalled();

    // A healthy sample proves the first failure was only the boot race and resets confirmation.
    await observeLicenseDiscordEvent("license-ban-list-health-test", {
      ...failedReport,
      data: {
        ...failedReport.data,
        checks: { configLoaded: true, banListReady: true },
      },
    });
    await observeLicenseDiscordEvent("license-ban-list-health-test", failedReport);
    await flushDiscordWebhookQueue();
    expect(fetchMock).not.toHaveBeenCalled();

    await observeLicenseDiscordEvent("license-ban-list-health-test", failedReport);
    await flushDiscordWebhookQueue();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const payload = JSON.parse(String(fetchMock.mock.calls[0]![1].body));
    expect(payload.embeds[0].title).toBe("Server health check failed");
    expect(JSON.stringify(payload.embeds[0].fields)).toContain("banListReady");
  });

  it("reports non-ban-list health failures immediately", async () => {
    const fetchMock = successfulFetch();
    vi.stubGlobal("fetch", fetchMock);
    process.env.DISCORD_WEBHOOK_SERVER = globalBanUrl;
    dbMock.license.findUnique.mockResolvedValue({
      id: "license-immediate-health-test",
      serverName: "Wails Test",
      serverIp: "203.0.113.10",
      settings: { EnableDiscordLogs: false },
    });

    await observeLicenseDiscordEvent("license-immediate-health-test", {
      type: "server:health",
      data: {
        version: "0.2.29",
        checks: { configLoaded: false, banListReady: true },
        reportedAt: "2026-08-31T13:05:00.000Z",
      },
    });
    await flushDiscordWebhookQueue();

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("fans a ban out to global, public, and configured per-license webhooks with all identifiers", async () => {
    const fetchMock = successfulFetch();
    vi.stubGlobal("fetch", fetchMock);
    process.env.DISCORD_WEBHOOK_BANS = globalBanUrl;
    process.env.DISCORD_WEBHOOK_PUBLIC_BANS = publicBanUrl;
    dbMock.license.findUnique.mockResolvedValue({
      id: "license-dispatch-test",
      serverName: "Wails Test",
      serverIp: "203.0.113.10",
      settings: {
        EnableDiscordLogs: true,
        MainWebhook: licenseBanUrl,
      },
    });

    await observeLicenseDiscordEvent("license-dispatch-test", {
      type: "ban:created",
      data: {
        ban: {
          id: "ban-1",
          playerId: "player-1",
          playerName: "Cheater",
          reason: "Detection fired",
          detectionType: "AntiCheatTamper",
          bannedBy: "Wails",
          bannedAt: "2026-07-26T20:00:00.000Z",
          expiresAt: null,
          player: {
            playerLicense: "license:primary",
            identifiers: [
              { type: "DISCORD", value: "discord:533330827287724050" },
              { type: "IP", value: "ip:203.0.113.55" },
              { type: "FIVEM", value: "fivem:12345" },
              { type: "HWID_1", value: "token:abcdef" },
            ],
          },
        },
      },
    });
    await flushDiscordWebhookQueue();

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual([
      `${globalBanUrl}?wait=true`,
      `${licenseBanUrl}?wait=true`,
      `${publicBanUrl}?wait=true`,
    ]);
    // A ban is routine traffic on all three lanes, global and per-license alike: none of them
    // pings. Only anti-crack does.
    for (const [, init] of fetchMock.mock.calls) {
      const payload = JSON.parse(String(init.body));
      expect(payload.content).toBe("");
      expect(payload.allowed_mentions).toEqual({ parse: [] });
    }
    expect(dbMock.auditEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        source: "INGRESS",
        action: "ban:created",
        licenseId: "license-dispatch-test",
        targetType: "ban",
        targetId: "ban-1",
      }),
    });
    for (const [, init] of fetchMock.mock.calls) {
      const body = String(init.body);
      expect(body).toContain("discord:533330827287724050");
      expect(body).toContain("ip:203.0.113.55");
      expect(body).toContain("fivem:12345");
      expect(body).toContain("token:abcdef");
    }
  });

  it("removes both server and player IP fields when ShowIpAddress is disabled", async () => {
    const fetchMock = successfulFetch();
    vi.stubGlobal("fetch", fetchMock);
    process.env.DISCORD_WEBHOOK_BANS = globalBanUrl;
    process.env.DISCORD_WEBHOOK_PUBLIC_BANS = publicBanUrl;
    dbMock.license.findUnique.mockResolvedValue({
      id: "license-ip-hidden-test",
      serverName: "Wails Test",
      serverIp: "203.0.113.10",
      settings: {
        EnableDiscordLogs: true,
        ShowIpAddress: false,
        MainWebhook: licenseBanUrl,
      },
    });

    await observeLicenseDiscordEvent("license-ip-hidden-test", {
      type: "ban:created",
      data: {
        ban: {
          id: "ban-ip-hidden",
          playerId: "player-ip-hidden",
          playerName: "Privacy Test",
          reason: "Detection fired",
          detectionType: "AntiCheatTamper",
          bannedBy: "Wails",
          bannedAt: "2026-08-13T20:00:00.000Z",
          expiresAt: null,
          player: {
            playerLicense: "license:primary",
            identifiers: [
              { type: "DISCORD", value: "discord:533330827287724050" },
              { type: "IP", value: "ip:203.0.113.55" },
              { type: "FIVEM", value: "fivem:12345" },
            ],
          },
        },
      },
    });
    await flushDiscordWebhookQueue();

    expect(fetchMock).toHaveBeenCalledTimes(3);
    for (const [, init] of fetchMock.mock.calls) {
      const body = String(init.body);
      expect(body).not.toContain("Server IP");
      expect(body).not.toContain("203.0.113.10");
      expect(body).not.toContain("ip:203.0.113.55");
      expect(body).toContain("discord:533330827287724050");
      expect(body).toContain("fivem:12345");
    }
  });

  it("uses changed per-license webhook settings immediately after cache invalidation", async () => {
    const fetchMock = successfulFetch();
    vi.stubGlobal("fetch", fetchMock);
    dbMock.license.findUnique
      .mockResolvedValueOnce({
        id: "license-cache-test",
        serverName: "Wails Test",
        serverIp: "203.0.113.10",
        settings: { EnableDiscordLogs: true, MainWebhook: licenseBanUrl },
      })
      .mockResolvedValueOnce({
        id: "license-cache-test",
        serverName: "Wails Test",
        serverIp: "203.0.113.10",
        settings: { EnableDiscordLogs: false, MainWebhook: licenseBanUrl },
      });

    // Deliberately a ban rather than anti-crack: anti-crack has no per-license sink any more, and
    // this case is about the license settings cache, not about which event carries it.
    const event = {
      type: "ban:created",
      data: {
        ban: {
          id: "ban-cache-test",
          playerId: "player-1",
          playerName: "Cheater",
          reason: "Detection fired",
          detectionType: "AntiCheatTamper",
          bannedBy: "Wails",
          bannedAt: "2026-07-26T20:00:00.000Z",
          expiresAt: null,
          player: { playerLicense: "license:primary", identifiers: [] },
        },
      },
    };
    await observeLicenseDiscordEvent("license-cache-test", event);
    await flushDiscordWebhookQueue();
    invalidateLicenseWebhookCache("license-cache-test");
    await observeLicenseDiscordEvent("license-cache-test", event);
    await flushDiscordWebhookQueue();

    expect(dbMock.license.findUnique).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]![0])).toBe(`${licenseBanUrl}?wait=true`);
  });

  it("does not send an invalid global webhook URL", async () => {
    const fetchMock = successfulFetch();
    vi.stubGlobal("fetch", fetchMock);
    process.env.DISCORD_WEBHOOK_CHAT = "https://discord.com.attacker.test/api/webhooks/1/token";

    enqueueGlobalDiscordLog("chat", { title: "Must not leave the server" });
    await flushDiscordWebhookQueue();

    expect(fetchMock).not.toHaveBeenCalled();
  });
});
