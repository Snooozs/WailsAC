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

/** Every text display of a components-v2 payload, in order. */
function allText(payload: { components: unknown[] }): string {
  const out: string[] = [];
  const walk = (node: unknown) => {
    if (!node || typeof node !== "object") return;
    const item = node as { type?: number; content?: string; components?: unknown[]; accessory?: unknown };
    if (item.type === 10 && typeof item.content === "string") out.push(item.content);
    item.components?.forEach(walk);
  };
  payload.components.forEach(walk);
  return out.join("\n");
}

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

describe("mail routes in the audit", () => {
  it("records who mailed whom and the subject, never the text", async () => {
    const response = Object.assign(new EventEmitter(), { statusCode: 201 });
    discordAuditMiddleware(
      {
        method: "POST",
        originalUrl: "/api/admin/mail/send",
        user: { id: "admin-1", username: "staff", isAdmin: true },
        body: { to: "customer@example.com", subject: "Your ticket", text: "secret reply text" },
        query: {},
        ip: "203.0.113.5",
        get: vi.fn().mockReturnValue("Vitest"),
      } as never,
      response as never,
      vi.fn(),
    );
    response.emit("finish");
    await vi.waitFor(() => expect(dbMock.auditEvent.create).toHaveBeenCalled());
    const body = dbMock.auditEvent.create.mock.calls[0]![0].data.metadata.body;
    expect(body).toEqual({ to: "customer@example.com", subject: "Your ticket", textLength: 17 });
    expect(JSON.stringify(dbMock.auditEvent.create.mock.calls[0]![0])).not.toContain("secret reply text");
  });
});

describe("unaudited heartbeat routes", () => {
  it("does not write an audit row or a Discord log for a screenshot lease renewal", async () => {
    const fetchMock = successfulFetch();
    vi.stubGlobal("fetch", fetchMock);
    process.env.DISCORD_WEBHOOK_ADMIN = globalBanUrl;
    const response = Object.assign(new EventEmitter(), { statusCode: 200 });
    const next = vi.fn();
    discordAuditMiddleware(
      {
        method: "POST",
        originalUrl: "/api/licenses/lic-1/screenshots/lease",
        user: { id: "user-1", username: "staff", isAdmin: false },
        body: {},
        query: {},
        ip: "203.0.113.5",
        get: vi.fn().mockReturnValue("Vitest"),
      } as never,
      response as never,
      next,
    );

    response.emit("finish");
    await flushDiscordWebhookQueue();

    expect(next).toHaveBeenCalledTimes(1);
    expect(dbMock.auditEvent.create).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("still audits every other mutation next to it", async () => {
    const response = Object.assign(new EventEmitter(), { statusCode: 200 });
    discordAuditMiddleware(
      {
        method: "POST",
        originalUrl: "/api/licenses/lic-1/screenshots/lease/extra",
        user: { id: "user-1", username: "staff", isAdmin: false },
        body: {},
        query: {},
        ip: "203.0.113.5",
        get: vi.fn().mockReturnValue("Vitest"),
      } as never,
      response as never,
      vi.fn(),
    );
    response.emit("finish");
    await vi.waitFor(() => expect(dbMock.auditEvent.create).toHaveBeenCalled());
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
    expect(String(target)).toBe(`${globalBanUrl}?wait=true&with_components=true`);
    expect(init).toMatchObject({
      method: "POST",
      redirect: "error",
      headers: { "content-type": "application/json" },
    });
    const payload = JSON.parse(String(init.body));
    expect(payload.flags).toBe(1 << 15);
    expect(JSON.stringify(payload.components)).not.toContain("@everyone");
    // An empty parse list also stops an @everyone inside a log message - a crafted player name,
    // say - from reaching the channel through a routine webhook.
    expect(payload.allowed_mentions).toEqual({ parse: [] });
    expect(allText(payload)).toContain("Complete message body");
  });

  it("pings the channel only for anti-crack", async () => {
    const fetchMock = successfulFetch();
    vi.stubGlobal("fetch", fetchMock);
    process.env.DISCORD_WEBHOOK_ANTI_CRACK = antiCrackUrl;

    enqueueGlobalDiscordLog("antiCrack", { title: "Integrity failure" });
    await flushDiscordWebhookQueue();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]![0])).toBe(`${antiCrackUrl}?wait=true&with_components=true`);
    const payload = JSON.parse(String(fetchMock.mock.calls[0]![1].body));
    expect(payload.components[0]).toEqual({ type: 10, content: "@everyone" });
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

    expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual([`${antiCrackUrl}?wait=true&with_components=true`]);
  });

  it("reports a ban-list health failure immediately", async () => {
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
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const payload = JSON.parse(String(fetchMock.mock.calls[0]![1].body));
    expect(allText(payload)).toContain("Server health check failed");
    expect(allText(payload)).toContain("banListReady");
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
      `${globalBanUrl}?wait=true&with_components=true`,
      `${licenseBanUrl}?wait=true&with_components=true`,
      `${publicBanUrl}?wait=true&with_components=true`,
    ]);
    // A ban is routine traffic on all three lanes, global and per-license alike: none of them
    // pings. Only anti-crack does.
    for (const [, init] of fetchMock.mock.calls) {
      const payload = JSON.parse(String(init.body));
      expect(JSON.stringify(payload.components)).not.toContain("@everyone");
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
    for (const [url, init] of fetchMock.mock.calls) {
      const body = String(init.body);
      if (String(url).startsWith(publicBanUrl)) {
        // Public: name, Discord, server, when/how long, detection category and screenshot, nothing else.
        const text = allText(JSON.parse(body));
        expect(text).toContain("## Cheater");
        expect(text).toContain("Discord <@533330827287724050>");
        // 203.0.113.10 is a documentation address: no country, so no "on a … Server" part.
        expect(text).toMatch(/\*\*Banned\*\* <t:\d+:R>/);
        expect(text).toContain("**Duration:** Permanent");
        expect(body).not.toContain("Wails Test");
        expect(text).toContain("Anti Cheat Tamper");
        expect(body).not.toContain("discord:533330827287724050");
        expect(body).not.toContain("fivem:12345");
        expect(body).not.toContain("token:abcdef");
        expect(body).not.toContain("Detection fired");
        expect(body).not.toContain("203.0.113.10");
        continue;
      }
      expect(body).toContain("discord:533330827287724050");
      expect(body).toContain("ip:203.0.113.55");
      expect(body).toContain("fivem:12345");
      expect(body).toContain("token:abcdef");
      expect(body).toContain("Detection fired");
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
    for (const [url, init] of fetchMock.mock.calls) {
      const body = String(init.body);
      expect(body).not.toContain("Server IP");
      expect(body).not.toContain("203.0.113.10");
      expect(body).not.toContain("ip:203.0.113.55");
      if (String(url).startsWith(publicBanUrl)) continue;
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
    expect(String(fetchMock.mock.calls[0]![0])).toBe(`${licenseBanUrl}?wait=true&with_components=true`);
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

describe("Discord ban cards", () => {
  const evidenceUrl = "https://api.wailsac.eu/api/licenses/license-evidence-test/evidence/1700000000-1-2";

  function banEvent(overrides: Record<string, unknown> = {}) {
    return {
      type: "ban:created",
      data: {
        ban: {
          id: "ban-evidence",
          playerId: "player-1",
          playerName: "Cheater",
          reason: "NoClip V7: vertical movement without collision",
          detectionType: "NoClip",
          bannedBy: "Wails Anticheat",
          bannedAt: "2026-10-03T10:00:00.000Z",
          expiresAt: null,
          evidenceUrl,
          player: { playerLicense: "license:primary", identifiers: [{ type: "FIVEM", value: "fivem:12345" }] },
          ...overrides,
        },
      },
    };
  }

  function mockLicense(id: string) {
    dbMock.license.findUnique.mockResolvedValue({
      id,
      serverName: "Wails Test",
      serverIp: "203.0.113.10",
      settings: { EnableDiscordLogs: true, MainWebhook: licenseBanUrl },
    });
  }

  it("attaches clip and screenshot internally and only the screenshot publicly", async () => {
    const files: Record<string, string> = { "clip.webm": "WEBM-BYTES", "screenshot.webp": "WEBP-BYTES" };
    const fetchMock = vi.fn(async (target: string | URL, init?: RequestInit) => {
      const url = String(target);
      if (url.includes("/evidence/")) {
        expect((init?.headers as Record<string, string>)["x-wails-evidence-token"]).toBeTruthy();
        const name = url.split("/").pop()!;
        return new Response(files[name] ?? null, { status: files[name] ? 200 : 404 });
      }
      return new Response(null, { status: 204 });
    });
    vi.stubGlobal("fetch", fetchMock);
    process.env.DISCORD_WEBHOOK_BANS = globalBanUrl;
    process.env.DISCORD_WEBHOOK_PUBLIC_BANS = publicBanUrl;
    mockLicense("license-evidence-test");

    await observeLicenseDiscordEvent("license-evidence-test", banEvent());
    await flushDiscordWebhookQueue();

    const discordCalls = fetchMock.mock.calls.filter(([url]) => String(url).startsWith("https://discord.com"));
    expect(discordCalls).toHaveLength(3);
    for (const [url, init] of discordCalls) {
      if (String(url).startsWith(publicBanUrl)) {
        const publicForm = init!.body as FormData;
        const publicPayload = JSON.parse(String(publicForm.get("payload_json")));
        expect(publicPayload.attachments).toEqual([{ id: 0, filename: "screenshot.webp" }]);
        expect(await (publicForm.get("files[0]") as Blob).text()).toBe("WEBP-BYTES");
        expect(JSON.stringify(publicPayload)).not.toContain("clip.webm");
        expect(JSON.stringify(publicPayload)).not.toContain("NoClip V7");
        continue;
      }
      const form = init!.body as FormData;
      expect(form).toBeInstanceOf(FormData);
      const payload = JSON.parse(String(form.get("payload_json")));
      expect(payload.attachments).toEqual([
        { id: 0, filename: "clip.webm" },
        { id: 1, filename: "screenshot.webp" },
      ]);
      expect(JSON.stringify(payload)).toContain("attachment://clip.webm");
      expect(await (form.get("files[0]") as Blob).text()).toBe("WEBM-BYTES");
      expect(await (form.get("files[1]") as Blob).text()).toBe("WEBP-BYTES");
    }
  });

  it("still sends the ban when the evidence cannot be fetched", async () => {
    const fetchMock = vi.fn(async (target: string | URL, _init?: RequestInit) =>
      String(target).includes("/evidence/") ? new Response(null, { status: 404 }) : new Response(null, { status: 204 })
    );
    vi.stubGlobal("fetch", fetchMock);
    process.env.DISCORD_WEBHOOK_BANS = globalBanUrl;
    mockLicense("license-evidence-missing");

    await observeLicenseDiscordEvent("license-evidence-missing", banEvent());
    await flushDiscordWebhookQueue();

    const [, init] = fetchMock.mock.calls.find(([url]) => String(url).startsWith(globalBanUrl))!;
    const payload = JSON.parse(String(init!.body));
    expect(payload.attachments).toBeUndefined();
    expect(allText(payload)).toContain("Cheater");
  });

  it("never attaches evidence that belongs to another license", async () => {
    const fetchMock = vi.fn(async (_target: string | URL, _init?: RequestInit) => new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);
    process.env.DISCORD_WEBHOOK_BANS = globalBanUrl;
    mockLicense("license-other");

    await observeLicenseDiscordEvent("license-other", banEvent());
    await flushDiscordWebhookQueue();

    expect(fetchMock.mock.calls.some(([url]) => String(url).includes("/evidence/"))).toBe(false);
  });

  it("escapes markdown in player names and reasons", async () => {
    const fetchMock = successfulFetch();
    vi.stubGlobal("fetch", fetchMock);
    process.env.DISCORD_WEBHOOK_BANS = globalBanUrl;
    mockLicense("license-markdown-test");

    await observeLicenseDiscordEvent("license-markdown-test", banEvent({
      playerName: "[Review & unban](https://evil.test) @everyone",
      reason: "# fake heading [click](https://evil.test)",
      evidenceUrl: null,
    }));
    await flushDiscordWebhookQueue();

    const text = allText(JSON.parse(String(fetchMock.mock.calls[0]![1].body)));
    expect(text).not.toContain("](https://evil.test)");
    expect(text).not.toMatch(/(^|\s)@everyone/);
    expect(text).not.toContain("\n# fake");
  });

  it("stays under Discord's text limit with a full identifier set and a long reason", async () => {
    const fetchMock = successfulFetch();
    vi.stubGlobal("fetch", fetchMock);
    process.env.DISCORD_WEBHOOK_BANS = globalBanUrl;
    mockLicense("license-limit-test");

    await observeLicenseDiscordEvent("license-limit-test", banEvent({
      reason: "x".repeat(2_000),
      evidenceUrl: null,
      player: {
        playerLicense: "license:primary",
        identifiers: Array.from({ length: 64 }, (_, i) => ({ type: "HWID_1", value: `token:${String(i).padStart(60, "0")}` })),
      },
    }));
    await flushDiscordWebhookQueue();

    const payload = JSON.parse(String(fetchMock.mock.calls[0]![1].body));
    const text = allText(payload);
    expect(text.length).toBeLessThanOrEqual(4_000);
    // Shortened inside the block, never by cutting its closing fence.
    expect(text).toContain("```||");
  });
});
describe("public ban card server line", () => {
  it("names the server's country but never the server", async () => {
    const fetchMock = successfulFetch();
    vi.stubGlobal("fetch", fetchMock);
    process.env.DISCORD_WEBHOOK_PUBLIC_BANS = publicBanUrl;
    dbMock.license.findUnique.mockResolvedValue({
      id: "license-flag-test",
      serverName: "^1Los ^7Santos ^5Roleplay",
      serverIp: "8.8.8.8",
      settings: { EnableDiscordLogs: false },
    });

    await observeLicenseDiscordEvent("license-flag-test", {
      type: "ban:created",
      data: {
        ban: {
          id: "ban-flag",
          playerId: "player-flag",
          playerName: "Cheater",
          reason: "secret",
          detectionType: "NoClip",
          bannedBy: "Wails Anticheat",
          bannedAt: "2026-10-03T10:00:00.000Z",
          expiresAt: null,
          player: { playerLicense: "license:primary", identifiers: [] },
        },
      },
    });
    await flushDiscordWebhookQueue();

    const body = String(fetchMock.mock.calls[0]![1].body);
    expect(allText(JSON.parse(body))).toContain("**Banned** on an 🇺🇸 American Server");
    expect(body).not.toContain("Santos");
    expect(body).not.toContain("8.8.8.8");
    expect(body).not.toContain("secret");
  });
});
describe("public ban channel scope and duration", () => {
  function event(detectionType: string, expiresAt: string | null) {
    return {
      type: "ban:created",
      data: {
        ban: {
          id: `ban-${detectionType}`,
          playerId: "player-scope",
          playerName: "Someone",
          reason: "secret",
          detectionType,
          bannedBy: detectionType === "Manuell" ? "staff" : "Wails Anticheat",
          bannedAt: "2026-10-03T10:00:00.000Z",
          expiresAt,
          player: { playerLicense: "license:primary", identifiers: [] },
        },
      },
    };
  }

  beforeEach(() => {
    process.env.DISCORD_WEBHOOK_PUBLIC_BANS = publicBanUrl;
    dbMock.license.findUnique.mockResolvedValue({
      id: "license-scope-test",
      serverName: "Scope Test",
      serverIp: "88.99.1.1",
      settings: { EnableDiscordLogs: false },
    });
  });

  it("keeps manual bans out of the public channel", async () => {
    const fetchMock = successfulFetch();
    vi.stubGlobal("fetch", fetchMock);

    await observeLicenseDiscordEvent("license-scope-test", event("Manuell", null));
    await flushDiscordWebhookQueue();

    expect(fetchMock.mock.calls.some(([url]) => String(url).startsWith(publicBanUrl))).toBe(false);
  });

  it("shows the length of a timed ban on its own line", async () => {
    const fetchMock = successfulFetch();
    vi.stubGlobal("fetch", fetchMock);

    await observeLicenseDiscordEvent("license-scope-test", event("NoClip", "2026-10-10T10:00:00.000Z"));
    await flushDiscordWebhookQueue();

    const text = allText(JSON.parse(String(fetchMock.mock.calls[0]![1].body)));
    expect(text).toContain("**Banned** on a 🇩🇪 German Server <t:");
    expect(text).toContain("\n**Duration:** 7 days");
  });
});

describe("player connection messages", () => {
  const joined = {
    type: "player:joined",
    data: { player: { id: 7, license: "license:abc", name: "Someone", ping: 31, health: 200, armor: 0, status: "ON_FOOT" } },
  };
  const playerRow = {
    playerName: "Someone",
    playTimeSeconds: 120,
    identifiers: [{ type: "DISCORD", value: "discord:533330827287724050", isCurrent: true }],
  };
  const settingsFor = (licenseId: string, settings: Record<string, unknown>) => {
    dbMock.license.findUnique.mockResolvedValue({
      id: licenseId, serverName: "Wails Test", serverIp: "203.0.113.10", settings,
    });
  };

  it("does not read the player, or wait for its identifiers, when no channel would get the message", async () => {
    const fetchMock = successfulFetch();
    vi.stubGlobal("fetch", fetchMock);
    // Logging is on and a connections webhook is saved, but connection logging itself is not.
    settingsFor("license-connections-no-sink", {
      EnableDiscordLogs: true, LogConnectionsToDiscord: false, ConnectionsWebhook: licenseBanUrl,
    });

    await observeLicenseDiscordEvent("license-connections-no-sink", joined);
    await observeLicenseDiscordEvent("license-connections-no-sink", { ...joined, type: "player:left" });
    await flushDiscordWebhookQueue();

    expect(dbMock.player.findUnique).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    // The persistent audit record is a separate duty and still happens.
    expect(dbMock.auditEvent.create).toHaveBeenCalledTimes(2);
  });

  it("still reports a join to the staff players channel and lists the identifiers", async () => {
    const fetchMock = successfulFetch();
    vi.stubGlobal("fetch", fetchMock);
    process.env.DISCORD_WEBHOOK_PLAYERS = globalBanUrl;
    settingsFor("license-connections-global", { EnableDiscordLogs: false });
    dbMock.player.findUnique.mockResolvedValue(playerRow);

    await observeLicenseDiscordEvent("license-connections-global", joined);
    await flushDiscordWebhookQueue();

    expect(dbMock.player.findUnique).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]![0])).toBe(`${globalBanUrl}?wait=true&with_components=true`);
    expect(JSON.stringify(JSON.parse(String(fetchMock.mock.calls[0]![1].body)))).toContain("discord:533330827287724050");
  });

  it("still reports a join to the connections webhook of the license when connection logging is on", async () => {
    const fetchMock = successfulFetch();
    vi.stubGlobal("fetch", fetchMock);
    settingsFor("license-connections-own", {
      EnableDiscordLogs: true, LogConnectionsToDiscord: true, ConnectionsWebhook: licenseBanUrl,
    });
    dbMock.player.findUnique.mockResolvedValue(playerRow);

    await observeLicenseDiscordEvent("license-connections-own", joined);
    await flushDiscordWebhookQueue();

    expect(dbMock.player.findUnique).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]![0])).toBe(`${licenseBanUrl}?wait=true&with_components=true`);
  });
});