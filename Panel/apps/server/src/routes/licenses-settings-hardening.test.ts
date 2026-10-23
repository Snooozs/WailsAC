import type { Server } from "node:http";
import express from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  LICENSE_WEBHOOK_SETTING_KEYS,
  WEBHOOK_MASKED_VALUE,
  defaultLegacyDetectionPolicy,
} from "@wails/types";

const {
  getLicenseForPermissionMock,
  getLicenseForOwnerOrPlatformAdminMock,
  updateLicenseWithPolicyRevisionMock,
  publishLicensePolicySnapshotMock,
} = vi.hoisted(() => ({
  getLicenseForPermissionMock: vi.fn(),
  getLicenseForOwnerOrPlatformAdminMock: vi.fn(),
  updateLicenseWithPolicyRevisionMock: vi.fn(),
  publishLicensePolicySnapshotMock: vi.fn(),
}));

vi.mock("@wails/database", () => ({
  db: {},
  Prisma: { PrismaClientKnownRequestError: class PrismaClientKnownRequestError extends Error {} },
}));
vi.mock("../lib/license-access.js", () => ({
  getAccessibleLicenseWhere: vi.fn(),
  getOwnedLicense: vi.fn(),
  getLicenseForPermission: getLicenseForPermissionMock,
  getLicenseForOwnerOrPlatformAdmin: getLicenseForOwnerOrPlatformAdminMock,
}));
vi.mock("../lib/health-status.js", () => ({ computeHealthStatus: vi.fn() }));
vi.mock("../lib/discord-webhooks.js", () => ({
  invalidateLicenseWebhookCache: vi.fn(),
  isDiscordWebhookUrl: (value: string) => value.startsWith("https://discord.com/api/webhooks/"),
  isLicenseWebhookSetting: (key: string) => (LICENSE_WEBHOOK_SETTING_KEYS as readonly string[]).includes(key),
}));
vi.mock("../lib/license-policy.js", () => ({
  updateLicenseWithPolicyRevision: updateLicenseWithPolicyRevisionMock,
  publishLicensePolicySnapshot: publishLicensePolicySnapshotMock,
}));
vi.mock("../realtime/hub.js", () => ({ publishDownstreamEventRequired: vi.fn() }));

import { licensesRouter } from "./licenses.js";
import {
  defaultLicenseSettings,
  withLicenseConfigurationDefaults,
  withLicenseSettingsDefaults,
} from "../lib/license-configuration.js";

const WEBHOOK = "https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz";
const OTHER_WEBHOOK = "https://discord.com/api/webhooks/987654321098765432/zyxwvutsrqponmlkjihgfedcba";

let httpServer: Server | null = null;
let baseUrl = "";

async function start(user: { id: string; isAdmin: boolean }) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = { ...user, username: user.id, email: `${user.id}@example.test` };
    next();
  });
  app.use(licensesRouter);
  await new Promise<void>((resolve, reject) => {
    httpServer = app.listen(0, "127.0.0.1", (error?: Error) => (error ? reject(error) : resolve()));
  });
  const address = httpServer!.address();
  if (!address || typeof address === "string") throw new Error("missing_test_address");
  baseUrl = `http://127.0.0.1:${address.port}/licenses/license-1`;
}

function patch(path: string, body: unknown) {
  return fetch(`${baseUrl}${path}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

const storedSettings = () => {
  const settings = defaultLicenseSettings();
  settings.MainWebhook = WEBHOOK;
  settings.CommunityLogsWebhook = OTHER_WEBHOOK;
  settings.EnableDiscordLogs = true;
  settings.ShowIpAddress = false;
  settings.LogUnbansToDiscord = true;
  settings.LogConnectionsToDiscord = true;
  settings.LegacyDetectionPolicy = {
    ...defaultLegacyDetectionPolicy(),
    IgnoredEvents: ["stored:event"],
    IgnoredExecutionPatterns: ["stored-pattern"],
  };
  return settings;
};

afterEach(async () => {
  if (!httpServer) return;
  await new Promise<void>((resolve, reject) => {
    httpServer!.close((error) => (error ? reject(error) : resolve()));
  });
  httpServer = null;
});

beforeEach(() => {
  vi.clearAllMocks();
  getLicenseForPermissionMock.mockResolvedValue({
    id: "license-1",
    ownerId: "owner-1",
    serverIp: "203.0.113.10",
    configuration: withLicenseConfigurationDefaults({}),
    settings: storedSettings(),
  });
  updateLicenseWithPolicyRevisionMock.mockImplementation(async (_id: string, data: { settings?: unknown }) => ({
    id: "license-1",
    policyRevision: 3,
    configuration: withLicenseConfigurationDefaults({}),
    settings: data.settings ?? storedSettings(),
  }));
  publishLicensePolicySnapshotMock.mockResolvedValue(1);
});

describe("resource byte limits on write", () => {
  const cyrillic = (count: number) => "я".repeat(count);

  it.each([
    ["BanMessage", { BanMessage: cyrillic(257) }, "BanMessage"],
    ["CommandPrefix", { CommandPrefix: cyrillic(9) }, "CommandPrefix"],
    ["IgnoredScripts", { IgnoredScripts: ["fine", cyrillic(65)] }, "IgnoredScripts"],
    ["ClientLoaderBlacklist", { ClientLoaderBlacklist: [cyrillic(65)] }, "ClientLoaderBlacklist"],
  ])("refuses %s that is short in characters but long in bytes", async (_label, fields, key) => {
    await start({ id: "owner-1", isAdmin: false });
    const settings = { ...defaultLicenseSettings(), ...fields };
    for (const [path, body] of [["/settings", settings], ["/policy", { configuration: {}, settings }]] as const) {
      const response = await patch(path, body);
      expect(response.status).toBe(400);
      const payload = await response.json() as {
        error: string;
        issues: Array<{ path: string; message: string }>;
      };
      expect(payload.error).toBe("invalid_body");
      expect(payload.issues).toContainEqual({
        path: path === "/policy" ? `settings.${key}` : key,
        message: "exceeds_utf8_byte_limit",
      });
    }
    expect(updateLicenseWithPolicyRevisionMock).not.toHaveBeenCalled();
  });

  it("accepts exactly the limit in bytes", async () => {
    await start({ id: "owner-1", isAdmin: false });
    const settings = {
      ...defaultLicenseSettings(),
      BanMessage: cyrillic(256),
      CommandPrefix: cyrillic(8),
      IgnoredScripts: [cyrillic(64)],
    };
    const response = await patch("/settings", settings);
    expect(response.status).toBe(200);
  });

  it("refuses bypass group fields over the byte limit with a path to the field", async () => {
    await start({ id: "owner-1", isAdmin: false });
    const group = (overrides: Record<string, unknown>) => ({
      kind: "group",
      name: "Staff",
      enabled: true,
      identifiers: ["license:abc"],
      aceObjects: [],
      detections: [],
      allDetections: true,
      ...overrides,
    });
    for (const bad of [
      group({ name: cyrillic(33) }),
      group({ identifiers: [cyrillic(65)] }),
      group({ aceObjects: [cyrillic(65)] }),
      group({ detections: [cyrillic(65)] }),
    ]) {
      const response = await patch("/settings", { ...defaultLicenseSettings(), BypassGroups: [bad] });
      expect(response.status).toBe(400);
      const payload = await response.json() as { details: { fieldErrors: Record<string, string[]> } };
      expect(payload.details.fieldErrors.BypassGroups).toContain("exceeds_utf8_byte_limit");
    }
    const ok = await patch("/settings", {
      ...defaultLicenseSettings(),
      BypassGroups: [group({ name: cyrillic(32), identifiers: [cyrillic(64)] })],
    });
    expect(ok.status).toBe(200);
  });

  it("refuses legacy policy strings and list entries over the byte limit", async () => {
    await start({ id: "owner-1", isAdmin: false });
    for (const fields of [
      { IgnoredEvents: [cyrillic(65)] },
      { BlackListedVehicles: [cyrillic(65)] },
      { ClientReviveEvent: cyrillic(129) },
    ]) {
      const settings = {
        ...defaultLicenseSettings(),
        LegacyDetectionPolicy: { ...defaultLegacyDetectionPolicy(), ...fields },
      };
      const response = await patch("/settings", settings);
      expect(response.status).toBe(400);
      const payload = await response.json() as { details: { fieldErrors: Record<string, string[]> } };
      expect(payload.details.fieldErrors.LegacyDetectionPolicy).toContain("exceeds_utf8_byte_limit");
    }
    expect(updateLicenseWithPolicyRevisionMock).not.toHaveBeenCalled();
  });

  it("refuses an appeal URL the resource would not acknowledge", async () => {
    await start({ id: "owner-1", isAdmin: false });
    getLicenseForOwnerOrPlatformAdminMock.mockResolvedValue({ id: "license-1", ownerId: "owner-1" });
    const tooLong = `https://discord.gg/${"я".repeat(1100)}`;
    const response = await patch("", { appealDiscordUrl: tooLong });
    expect(response.status).toBe(400);
    const payload = await response.json() as { details: { fieldErrors: Record<string, string[]> } };
    expect(payload.details.fieldErrors.appealDiscordUrl).toContain("exceeds_utf8_byte_limit");
  });
});

describe("owner-only settings", () => {
  const ownerOnlyEdit = (settings: ReturnType<typeof defaultLicenseSettings>) => ({
    ...settings,
    MainWebhook: OTHER_WEBHOOK,
    ConnectionsWebhook: OTHER_WEBHOOK,
    EnableDiscordLogs: false,
    ShowIpAddress: true,
    LogUnbansToDiscord: false,
    LogConnectionsToDiscord: false,
    IgnoredScripts: ["edited"],
    LegacyDetectionPolicy: {
      ...settings.LegacyDetectionPolicy as ReturnType<typeof defaultLegacyDetectionPolicy>,
      IgnoredEvents: ["attacker:event"],
      IgnoredExecutionPatterns: ["attacker-pattern"],
      BlackListedPeds: ["a_m_y_skater_01"],
    },
  });

  it("shows a CONFIGURATION member only whether a webhook is set, never the URL", async () => {
    await start({ id: "member-1", isAdmin: false });
    const response = await fetch(`${baseUrl}/settings`);
    expect(response.status).toBe(200);
    const body = await response.json() as Record<string, unknown>;
    expect(JSON.stringify(body)).not.toContain("discord.com/api/webhooks");
    expect(body.MainWebhook).toBe(WEBHOOK_MASKED_VALUE);
    expect(body.CommunityLogsWebhook).toBe(WEBHOOK_MASKED_VALUE);
    expect(body.EntitiesWebhook).toBe("");
    expect(body.ConnectionsWebhook).toBe("");
  });

  it.each([
    ["the license owner", { id: "owner-1", isAdmin: false }],
    ["a platform admin", { id: "staff-1", isAdmin: true }],
  ])("gives %s the real webhook URLs", async (_label, user) => {
    await start(user);
    const body = await (await fetch(`${baseUrl}/settings`)).json() as Record<string, unknown>;
    expect(body.MainWebhook).toBe(WEBHOOK);
    expect(body.CommunityLogsWebhook).toBe(OTHER_WEBHOOK);
  });

  it.each([["/settings", false], ["/policy", true]] as const)(
    "keeps every owner-only value on a member's PATCH %s, whatever the dashboard posts",
    async (path, wrapped) => {
      await start({ id: "member-1", isAdmin: false });
      const edit: Record<string, unknown> = ownerOnlyEdit(storedSettings());
      // The dashboard may post back what it was shown.
      edit.CommunityLogsWebhook = WEBHOOK_MASKED_VALUE;
      edit.EntitiesWebhook = WEBHOOK_MASKED_VALUE;
      const response = await patch(path, wrapped ? { configuration: {}, settings: edit } : edit);
      expect(response.status).toBe(200);

      const written = updateLicenseWithPolicyRevisionMock.mock.calls[0]![1].settings as Record<string, unknown>;
      expect(written).toMatchObject({
        MainWebhook: WEBHOOK,
        CommunityLogsWebhook: OTHER_WEBHOOK,
        EntitiesWebhook: "",
        ConnectionsWebhook: "",
        EnableDiscordLogs: true,
        ShowIpAddress: false,
        LogUnbansToDiscord: true,
        LogConnectionsToDiscord: true,
      });
      expect(written.IgnoredScripts).toEqual([]);
      expect(written.LegacyDetectionPolicy).toMatchObject({
        IgnoredEvents: ["stored:event"],
        IgnoredExecutionPatterns: ["stored-pattern"],
        BlackListedPeds: ["a_m_y_skater_01"],
      });

      const payload = await response.json() as { settings?: Record<string, unknown> } & Record<string, unknown>;
      const returned = wrapped ? payload.settings! : payload;
      expect(JSON.stringify(returned)).not.toContain("discord.com/api/webhooks");
      expect(returned.MainWebhook).toBe(WEBHOOK_MASKED_VALUE);
    },
  );

  it("lets the license owner change them", async () => {
    await start({ id: "owner-1", isAdmin: false });
    const response = await patch("/settings", ownerOnlyEdit(storedSettings()));
    expect(response.status).toBe(200);
    const written = updateLicenseWithPolicyRevisionMock.mock.calls[0]![1].settings as Record<string, unknown>;
    expect(written).toMatchObject({
      MainWebhook: OTHER_WEBHOOK,
      ConnectionsWebhook: OTHER_WEBHOOK,
      EnableDiscordLogs: false,
      ShowIpAddress: true,
      LogUnbansToDiscord: false,
      LogConnectionsToDiscord: false,
      IgnoredScripts: ["edited"],
    });
    expect(written.LegacyDetectionPolicy).toMatchObject({
      IgnoredEvents: ["attacker:event"],
      IgnoredExecutionPatterns: ["attacker-pattern"],
    });
    const payload = await response.json() as Record<string, unknown>;
    expect(payload.MainWebhook).toBe(OTHER_WEBHOOK);
  });

  it("still validates a webhook URL the owner submits", async () => {
    await start({ id: "owner-1", isAdmin: false });
    const response = await patch("/settings", { ...storedSettings(), MainWebhook: "https://evil.example/hook" });
    expect(response.status).toBe(400);
  });

  it("lets a platform admin who is only a member change them", async () => {
    await start({ id: "staff-1", isAdmin: true });
    const response = await patch("/settings", ownerOnlyEdit(storedSettings()));
    expect(response.status).toBe(200);
    const written = updateLicenseWithPolicyRevisionMock.mock.calls[0]![1].settings as Record<string, unknown>;
    expect(written).toMatchObject({ MainWebhook: OTHER_WEBHOOK, ShowIpAddress: true });
    expect(written.LegacyDetectionPolicy).toMatchObject({ IgnoredEvents: ["attacker:event"] });
  });

  it("leaves a member's detection edits in place next to the restored owner-only values", async () => {
    await start({ id: "member-1", isAdmin: false });
    await patch("/settings", ownerOnlyEdit(storedSettings()));
    const written = updateLicenseWithPolicyRevisionMock.mock.calls[0]![1].settings as Record<string, unknown>;
    expect((written.LegacyDetectionPolicy as Record<string, unknown>).BlackListedPeds)
      .toEqual(["a_m_y_skater_01"]);
    expect(withLicenseSettingsDefaults(written as never).MainWebhook).toBe(WEBHOOK);
  });
});

describe("blocked IPs", () => {
  const BAD_LISTS: Array<[string, unknown]> = [
    ["IPv6", ["::1"]],
    ["a hostname", ["example.com"]],
    ["a network", ["203.0.113.0/24"]],
    ["an octet over 255", ["256.1.1.1"]],
    ["a leading zero", ["01.2.3.4"]],
    ["too few octets", ["1.2.3"]],
    ["a number", [5]],
    ["not a list", "203.0.113.9"],
    ["more than 256 entries", Array.from({ length: 257 }, (_, index) => `10.0.${Math.floor(index / 250)}.${index % 250}`)],
  ];

  it.each(BAD_LISTS)("refuses %s, on both save routes", async (_label, list) => {
    await start({ id: "owner-1", isAdmin: false });
    const settings = { ...defaultLicenseSettings(), BlockedIPs: list };
    for (const [path, body] of [["/settings", settings], ["/policy", { configuration: {}, settings }]] as const) {
      const response = await patch(path, body);
      expect(response.status).toBe(400);
    }
    expect(updateLicenseWithPolicyRevisionMock).not.toHaveBeenCalled();
  });

  it("stores the owner's list trimmed, once each and in numeric order", async () => {
    await start({ id: "owner-1", isAdmin: false });
    const response = await patch("/settings", {
      ...storedSettings(),
      BlockedIPs: ["203.0.113.9", " 198.51.100.1 ", "203.0.113.9", "10.0.0.2"],
    });
    expect(response.status).toBe(200);
    const written = updateLicenseWithPolicyRevisionMock.mock.calls[0]![1].settings as Record<string, unknown>;
    expect(written.BlockedIPs).toEqual(["10.0.0.2", "198.51.100.1", "203.0.113.9"]);
    expect((await response.json() as Record<string, unknown>).BlockedIPs).toEqual(["10.0.0.2", "198.51.100.1", "203.0.113.9"]);
  });

  it.each([["/settings", false], ["/policy", true]] as const)(
    "keeps the stored list on a member's PATCH %s, whatever the dashboard posts",
    async (path, wrapped) => {
      getLicenseForPermissionMock.mockResolvedValue({
        id: "license-1",
        ownerId: "owner-1",
        serverIp: "203.0.113.10",
        configuration: withLicenseConfigurationDefaults({}),
        settings: { ...storedSettings(), BlockedIPs: ["198.51.100.1"] },
      });
      await start({ id: "member-1", isAdmin: false });
      const edit = { ...storedSettings(), BlockedIPs: ["203.0.113.9"] };
      const response = await patch(path, wrapped ? { configuration: {}, settings: edit } : edit);
      expect(response.status).toBe(200);
      const written = updateLicenseWithPolicyRevisionMock.mock.calls[0]![1].settings as Record<string, unknown>;
      expect(written.BlockedIPs).toEqual(["198.51.100.1"]);
    },
  );

  it("lets a platform admin who is only a member change the list", async () => {
    await start({ id: "staff-1", isAdmin: true });
    const response = await patch("/settings", { ...storedSettings(), BlockedIPs: ["203.0.113.9"] });
    expect(response.status).toBe(200);
    const written = updateLicenseWithPolicyRevisionMock.mock.calls[0]![1].settings as Record<string, unknown>;
    expect(written.BlockedIPs).toEqual(["203.0.113.9"]);
  });
});

describe("single license response", () => {
  it("tells the dashboard whether the viewer owns the license", async () => {
    const { getOwnedLicense } = await import("../lib/license-access.js");
    vi.mocked(getOwnedLicense).mockResolvedValue({
      id: "license-1",
      ownerId: "owner-1",
      licenseKey: "k",
      serverName: "s",
      serverIp: null,
      bannerUrl: null,
      appealDiscordUrl: null,
      licenseType: "BASIC",
      expiresAt: null,
      isBanned: false,
      banReason: "Anti-Crack: integrity check failed: stuff/server/ingress.js",
      gameplayProofEnabled: true,
      policyRevision: 1,
      createdAt: new Date("2026-08-01T00:00:00.000Z"),
    } as never);

    await start({ id: "member-1", isAdmin: false });
    const asMember = await (await fetch(baseUrl)).json() as Record<string, unknown>;
    expect(asMember.viewerIsOwner).toBe(false);
    expect(asMember.banReason).toBe("License suspended. Contact support.");
    await new Promise<void>((resolve) => httpServer!.close(() => resolve()));
    httpServer = null;

    await start({ id: "owner-1", isAdmin: false });
    const asOwner = await (await fetch(baseUrl)).json() as Record<string, unknown>;
    expect(asOwner.viewerIsOwner).toBe(true);
    expect(asOwner.banReason).toBe("License suspended. Contact support.");
    await new Promise<void>((resolve) => httpServer!.close(() => resolve()));
    httpServer = null;

    await start({ id: "staff-1", isAdmin: true });
    const asStaff = await (await fetch(baseUrl)).json() as Record<string, unknown>;
    expect(asStaff.viewerIsPlatformAdmin).toBe(true);
    expect(asStaff.banReason).toBe("Anti-Crack: integrity check failed: stuff/server/ingress.js");
  });
});
