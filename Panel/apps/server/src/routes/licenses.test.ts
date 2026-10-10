import type { Server } from "node:http";
import express from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultLegacyDetectionPolicy } from "@wails/types";

const {
  getAccessibleLicenseWhereMock,
  getLicenseForPermissionMock,
  getLicenseForOwnerOrPlatformAdminMock,
  updateLicenseWithPolicyRevisionMock,
  publishLicensePolicySnapshotMock,
  publishDownstreamEventRequiredMock,
  dbMock,
} = vi.hoisted(() => ({
  getAccessibleLicenseWhereMock: vi.fn(),
  getLicenseForPermissionMock: vi.fn(),
  getLicenseForOwnerOrPlatformAdminMock: vi.fn(),
  updateLicenseWithPolicyRevisionMock: vi.fn(),
  publishLicensePolicySnapshotMock: vi.fn(),
  publishDownstreamEventRequiredMock: vi.fn(),
  dbMock: {
    license: { findMany: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
    serverInfo: { findUnique: vi.fn() },
    player: { count: vi.fn() },
    ban: { count: vi.fn() },
  },
}));

vi.mock("@wails/database", () => ({
  db: dbMock,
  Prisma: {
    PrismaClientKnownRequestError: class PrismaClientKnownRequestError extends Error {},
  },
}));
vi.mock("../lib/license-access.js", () => ({
  getAccessibleLicenseWhere: getAccessibleLicenseWhereMock,
  getOwnedLicense: vi.fn(),
  getLicenseForPermission: getLicenseForPermissionMock,
  getLicenseForOwnerOrPlatformAdmin: getLicenseForOwnerOrPlatformAdminMock,
}));
vi.mock("../lib/health-status.js", () => ({ computeHealthStatus: vi.fn() }));
vi.mock("../lib/discord-webhooks.js", () => ({
  invalidateLicenseWebhookCache: vi.fn(),
  isDiscordWebhookUrl: vi.fn(() => true),
  isLicenseWebhookSetting: vi.fn(() => false),
}));
vi.mock("../lib/license-policy.js", () => ({
  updateLicenseWithPolicyRevision: updateLicenseWithPolicyRevisionMock,
  publishLicensePolicySnapshot: publishLicensePolicySnapshotMock,
}));
vi.mock("../realtime/hub.js", () => ({
  publishDownstreamEventRequired: publishDownstreamEventRequiredMock,
}));

import { licensesRouter } from "./licenses.js";
import {
  defaultLicenseSettings,
  withLicenseConfigurationDefaults,
  licenseSettingKeys,
  withLicenseSettingsDefaults,
} from "../lib/license-configuration.js";

let httpServer: Server | null = null;

function serializedLicense(overrides: Record<string, unknown> = {}) {
  return {
    id: "license-1",
    licenseKey: "WAILS-TEST-KEY",
    serverName: "Wails Test",
    serverIp: "203.0.113.10",
    bannerUrl: null,
    appealDiscordUrl: null,
    licenseType: "BASIC",
    expiresAt: null,
    isBanned: false,
    banReason: null,
    gameplayProofEnabled: true,
    policyRevision: 1,
    createdAt: new Date("2026-08-01T00:00:00.000Z"),
    ...overrides,
  };
}

afterEach(async () => {
  if (!httpServer) return;
  await new Promise<void>((resolve, reject) => {
    httpServer!.close((error) => (error ? reject(error) : resolve()));
  });
  httpServer = null;
});

describe("license settings authorization", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    dbMock.license.findUnique.mockResolvedValue(null);
    dbMock.license.findMany.mockResolvedValue([]);
    dbMock.license.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) =>
      serializedLicense(data)
    );
    dbMock.serverInfo.findUnique.mockResolvedValue(null);
    getLicenseForPermissionMock.mockResolvedValue({
      id: "license-1",
      ownerId: "owner-1",
      serverIp: "203.0.113.10",
    });
    // The caller is an invited CONFIGURATION member, not the license owner.
    getLicenseForOwnerOrPlatformAdminMock.mockResolvedValue(null);
    getAccessibleLicenseWhereMock.mockResolvedValue({
      OR: [
        { ownerId: "member-1" },
        { members: { some: { userId: "member-1" } } },
      ],
    });
  });

  it("keeps the tenant scope when a license search is supplied", async () => {
    const accessScope = {
      OR: [
        { ownerId: "member-1" },
        { members: { some: { userId: "member-1" } } },
      ],
    };
    getAccessibleLicenseWhereMock.mockResolvedValue(accessScope);

    const app = express();
    app.use((req, _res, next) => {
      req.user = {
        id: "member-1",
        username: "member",
        email: "member@example.test",
        isAdmin: false,
      };
      next();
    });
    app.use(licensesRouter);
    await new Promise<void>((resolve, reject) => {
      httpServer = app.listen(0, "127.0.0.1", (error?: Error) => {
        if (error) reject(error);
        else resolve();
      });
    });
    const address = httpServer!.address();
    if (!address || typeof address === "string") throw new Error("missing_test_address");

    const response = await fetch(
      `http://127.0.0.1:${address.port}/licenses?search=%25`
    );

    expect(response.status).toBe(200);
    expect(dbMock.license.findMany).toHaveBeenCalledWith({
      where: {
        AND: [
          accessScope,
          { serverName: { contains: "%", mode: "insensitive" } },
        ],
      },
      orderBy: { createdAt: "desc" },
    });
    expect(JSON.stringify(dbMock.license.findMany.mock.calls[0]?.[0]))
      .not.toContain("licenseKey");
  });

  it("rejects malformed IPv6 instead of accepting colon-only strings", async () => {
    getLicenseForOwnerOrPlatformAdminMock.mockResolvedValue({
      id: "license-1",
      ownerId: "owner-1",
    });
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.user = {
        id: "owner-1",
        username: "owner",
        email: "owner@example.test",
        isAdmin: false,
      };
      next();
    });
    app.use(licensesRouter);
    await new Promise<void>((resolve, reject) => {
      httpServer = app.listen(0, "127.0.0.1", (error?: Error) => {
        if (error) reject(error);
        else resolve();
      });
    });
    const address = httpServer!.address();
    if (!address || typeof address === "string") throw new Error("missing_test_address");

    const response = await fetch(
      `http://127.0.0.1:${address.port}/licenses/license-1`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ serverIp: "::::" }),
      }
    );

    expect(response.status).toBe(400);
    expect(updateLicenseWithPolicyRevisionMock).not.toHaveBeenCalled();
  });

  it("rejects a semantic duplicate of a legacy expanded IPv6 pin", async () => {
    getLicenseForOwnerOrPlatformAdminMock.mockResolvedValue({
      id: "license-1",
      ownerId: "owner-1",
    });
    dbMock.license.findUnique.mockResolvedValue({ id: "license-2" });
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.user = {
        id: "owner-1",
        username: "owner",
        email: "owner@example.test",
        isAdmin: false,
      };
      next();
    });
    app.use(licensesRouter);
    await new Promise<void>((resolve, reject) => {
      httpServer = app.listen(0, "127.0.0.1", (error?: Error) => {
        if (error) reject(error);
        else resolve();
      });
    });
    const address = httpServer!.address();
    if (!address || typeof address === "string") throw new Error("missing_test_address");

    const response = await fetch(
      `http://127.0.0.1:${address.port}/licenses/license-1`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ serverIp: "2001:db8::1" }),
      }
    );

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({ error: "ip_already_in_use" });
    expect(updateLicenseWithPolicyRevisionMock).not.toHaveBeenCalled();
  });

  it("does not let a CONFIGURATION member repin the server IP", async () => {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.user = {
        id: "member-1",
        username: "member",
        email: "member@example.test",
        isAdmin: false,
      };
      next();
    });
    app.use(licensesRouter);

    await new Promise<void>((resolve, reject) => {
      httpServer = app.listen(0, "127.0.0.1", (error?: Error) => {
        if (error) reject(error);
        else resolve();
      });
    });
    const address = httpServer!.address();
    if (!address || typeof address === "string") throw new Error("missing_test_address");

    const response = await fetch(
      `http://127.0.0.1:${address.port}/licenses/license-1`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ serverIp: "198.51.100.20" }),
      }
    );

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({
      error: "server_ip_owner_required",
    });
    expect(getLicenseForOwnerOrPlatformAdminMock).toHaveBeenCalledWith(
      "license-1",
      expect.objectContaining({ id: "member-1", isAdmin: false })
    );
    expect(updateLicenseWithPolicyRevisionMock).not.toHaveBeenCalled();
    expect(publishLicensePolicySnapshotMock).not.toHaveBeenCalled();
    expect(publishDownstreamEventRequiredMock).not.toHaveBeenCalled();
  });

  it("sets the first server IP without trying to invalidate a nonexistent previous session", async () => {
    getLicenseForPermissionMock.mockResolvedValue({
      id: "license-1",
      ownerId: "owner-1",
      serverIp: null,
    });
    getLicenseForOwnerOrPlatformAdminMock.mockResolvedValue({
      id: "license-1",
      ownerId: "owner-1",
    });
    updateLicenseWithPolicyRevisionMock.mockResolvedValue(
      serializedLicense({ serverIp: "198.51.100.20" })
    );
    publishDownstreamEventRequiredMock.mockRejectedValue(
      new Error("no_downstream_subscriber:license-1")
    );

    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.user = {
        id: "owner-1",
        username: "owner",
        email: "owner@example.test",
        isAdmin: false,
      };
      next();
    });
    app.use(licensesRouter);

    await new Promise<void>((resolve, reject) => {
      httpServer = app.listen(0, "127.0.0.1", (error?: Error) => {
        if (error) reject(error);
        else resolve();
      });
    });
    const address = httpServer!.address();
    if (!address || typeof address === "string") throw new Error("missing_test_address");

    const response = await fetch(
      `http://127.0.0.1:${address.port}/licenses/license-1`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ serverIp: "198.51.100.20" }),
      }
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual(
      expect.objectContaining({ serverIp: "198.51.100.20" })
    );
    expect(updateLicenseWithPolicyRevisionMock).toHaveBeenCalledOnce();
    expect(publishDownstreamEventRequiredMock).not.toHaveBeenCalled();
    expect(publishLicensePolicySnapshotMock).not.toHaveBeenCalled();
  });

  it("does not report a successful IP repin when immediate session invalidation fails", async () => {
    getLicenseForOwnerOrPlatformAdminMock.mockResolvedValue({
      id: "license-1",
      ownerId: "owner-1",
    });
    updateLicenseWithPolicyRevisionMock.mockResolvedValue({
      id: "license-1",
      ownerId: "owner-1",
      serverIp: "198.51.100.20",
      policyRevision: 1,
    });
    publishDownstreamEventRequiredMock.mockRejectedValue(
      new Error("no_downstream_subscriber:license-1")
    );

    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.user = {
        id: "owner-1",
        username: "owner",
        email: "owner@example.test",
        isAdmin: false,
      };
      next();
    });
    app.use(licensesRouter);

    await new Promise<void>((resolve, reject) => {
      httpServer = app.listen(0, "127.0.0.1", (error?: Error) => {
        if (error) reject(error);
        else resolve();
      });
    });
    const address = httpServer!.address();
    if (!address || typeof address === "string") throw new Error("missing_test_address");

    const response = await fetch(
      `http://127.0.0.1:${address.port}/licenses/license-1`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ serverIp: "198.51.100.20" }),
      }
    );

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({
      error: "session_invalidation_failed",
    });
    expect(updateLicenseWithPolicyRevisionMock).toHaveBeenCalledOnce();
    expect(publishDownstreamEventRequiredMock).toHaveBeenCalledWith(
      "license-1",
      { type: "session:invalidate", reason: "server_ip_changed" }
    );
    expect(publishLicensePolicySnapshotMock).not.toHaveBeenCalled();
  });

  it("accepts an offline IP repin and still publishes a simultaneous policy change", async () => {
    getLicenseForOwnerOrPlatformAdminMock.mockResolvedValue({
      id: "license-1",
      ownerId: "owner-1",
    });
    updateLicenseWithPolicyRevisionMock.mockResolvedValue(
      serializedLicense({ serverIp: "198.51.100.20", gameplayProofEnabled: false })
    );
    publishDownstreamEventRequiredMock.mockRejectedValue(
      new Error("no_active_downstream_owner:license-1")
    );

    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.user = {
        id: "owner-1",
        username: "owner",
        email: "owner@example.test",
        isAdmin: false,
      };
      next();
    });
    app.use(licensesRouter);

    await new Promise<void>((resolve, reject) => {
      httpServer = app.listen(0, "127.0.0.1", (error?: Error) => {
        if (error) reject(error);
        else resolve();
      });
    });
    const address = httpServer!.address();
    if (!address || typeof address === "string") throw new Error("missing_test_address");

    const response = await fetch(
      `http://127.0.0.1:${address.port}/licenses/license-1`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ serverIp: "198.51.100.20", gameplayProofEnabled: false }),
      }
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual(
      expect.objectContaining({ serverIp: "198.51.100.20" })
    );
    expect(publishDownstreamEventRequiredMock).toHaveBeenCalledWith(
      "license-1",
      { type: "session:invalidate", reason: "server_ip_changed" }
    );
    expect(publishLicensePolicySnapshotMock).toHaveBeenCalledOnce();
  });

  it("retries required invalidation when the submitted IP already equals the committed pin", async () => {
    getLicenseForOwnerOrPlatformAdminMock.mockResolvedValue({
      id: "license-1",
      ownerId: "owner-1",
    });
    updateLicenseWithPolicyRevisionMock.mockResolvedValue({
      id: "license-1",
      ownerId: "owner-1",
      serverIp: "203.0.113.10",
      policyRevision: 1,
    });
    publishDownstreamEventRequiredMock.mockRejectedValue(
      new Error("downstream_delivery_timeout:license-1")
    );

    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.user = {
        id: "owner-1",
        username: "owner",
        email: "owner@example.test",
        isAdmin: false,
      };
      next();
    });
    app.use(licensesRouter);

    await new Promise<void>((resolve, reject) => {
      httpServer = app.listen(0, "127.0.0.1", (error?: Error) => {
        if (error) reject(error);
        else resolve();
      });
    });
    const address = httpServer!.address();
    if (!address || typeof address === "string") throw new Error("missing_test_address");

    const response = await fetch(
      `http://127.0.0.1:${address.port}/licenses/license-1`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ serverIp: "203.0.113.10" }),
      }
    );

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({
      error: "session_invalidation_failed",
    });
    expect(publishDownstreamEventRequiredMock).toHaveBeenCalledWith(
      "license-1",
      { type: "session:invalidate", reason: "server_ip_changed" }
    );
  });

  it("saves legacy toggles and their lists as one compatible policy revision", async () => {
    const settings = defaultLicenseSettings();
    const legacyPolicy = defaultLegacyDetectionPolicy();
    legacyPolicy.WhiteListedVehicles = ["sultan"];
    settings.LegacyDetectionPolicy = legacyPolicy;
    const configuration = withLicenseConfigurationDefaults({
      VehicleWhitelist: true,
    });
    const normalizedSettings = withLicenseSettingsDefaults(settings);
    updateLicenseWithPolicyRevisionMock.mockResolvedValue({
      id: "license-1",
      policyRevision: 4,
      configuration,
      settings: normalizedSettings,
    });
    publishLicensePolicySnapshotMock.mockResolvedValue(1);

    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.user = {
        id: "owner-1",
        username: "owner",
        email: "owner@example.test",
        isAdmin: false,
      };
      next();
    });
    app.use(licensesRouter);
    await new Promise<void>((resolve, reject) => {
      httpServer = app.listen(0, "127.0.0.1", (error?: Error) => {
        if (error) reject(error);
        else resolve();
      });
    });
    const address = httpServer!.address();
    if (!address || typeof address === "string") throw new Error("missing_test_address");

    const response = await fetch(
      `http://127.0.0.1:${address.port}/licenses/license-1/policy`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ configuration, settings }),
      }
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      configuration: {
        VehicleWhitelist: true,
      },
      settings: {
        LegacyDetectionPolicy: { WhiteListedVehicles: ["sultan"] },
      },
    });
    expect(updateLicenseWithPolicyRevisionMock).toHaveBeenCalledWith(
      "license-1",
      { configuration, settings: normalizedSettings },
      true
    );
    expect(publishLicensePolicySnapshotMock).toHaveBeenCalledOnce();
  });

  it("persists the Teleport threshold through policy saves and rejects invalid thresholds before writing", async () => {
    const configuration = withLicenseConfigurationDefaults({ Teleport: true });
    const settings = { ...defaultLicenseSettings(), TeleportDetectionThreshold: 4, WailsConnectionLogs: false,
      LegacyDetectionPolicy: { ...defaultLegacyDetectionPolicy(), LuaMenuWhitelist: ["commonmenu"], VehicleSpeedToleranceKmh: 75, FreeCamWhitelist: ["shop:DEFAULT_SCRIPTED_CAMERA"] },
    };
    updateLicenseWithPolicyRevisionMock.mockResolvedValue({ configuration, settings, policyRevision: 2 });
    publishLicensePolicySnapshotMock.mockResolvedValue(1);
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.user = { id: "member-1", username: "member", email: "member@example.test", isAdmin: false };
      next();
    });
    app.use(licensesRouter);
    await new Promise<void>((resolve, reject) => {
      httpServer = app.listen(0, "127.0.0.1", (error?: Error) => error ? reject(error) : resolve());
    });
    const address = httpServer!.address();
    if (!address || typeof address === "string") throw new Error("missing_test_address");
    const url = `http://127.0.0.1:${address.port}/licenses/license-1`;
    const saved = await fetch(`${url}/policy`, {
      method: "PATCH", headers: { "content-type": "application/json" },
      body: JSON.stringify({ configuration, settings }),
    });
    expect(saved.status).toBe(200);
    await expect(saved.json()).resolves.toMatchObject({ settings: { TeleportDetectionThreshold: 4, WailsConnectionLogs: false,
      LegacyDetectionPolicy: { FreeCamWhitelist: ["shop:DEFAULT_SCRIPTED_CAMERA"] } } });
    expect(updateLicenseWithPolicyRevisionMock).toHaveBeenCalledWith(
      "license-1", { configuration, settings }, true,
    );
    updateLicenseWithPolicyRevisionMock.mockClear();
    for (const value of ["false", 0, null, []]) {
      const invalid = { ...settings, WailsConnectionLogs: value };
      for (const [path, body] of [["policy", { configuration, settings: invalid }], ["settings", invalid]] as const) {
        const response = await fetch(`${url}/${path}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
        expect(response.status).toBe(400);
      }
    }
    for (const threshold of [0, 6, 2.5, "3", null, true]) {
      const invalidSettings = { ...settings, TeleportDetectionThreshold: threshold };
      for (const endpoint of ["policy", "settings"]) {
        const rejected = await fetch(`${url}/${endpoint}`, {
          method: "PATCH", headers: { "content-type": "application/json" },
          body: JSON.stringify(endpoint === "policy"
            ? { configuration, settings: invalidSettings } : invalidSettings),
        });
        expect(rejected.status).toBe(400);
      }
    }
    for (const fields of [
      { VehicleSpeedToleranceKmh: -2 }, { VehicleSpeedToleranceKmh: 501 },
      { VehicleSpeedToleranceKmh: 1.5 }, { VehicleSpeedToleranceKmh: "75" },
      { LuaMenuWhitelist: ["*"] }, { LuaMenuWhitelist: ["commonmenu", 7] },
      { LuaMenuWhitelist: Array(513).fill("menu") },
      { FreeCamWhitelist: ["camera"] }, { FreeCamWhitelist: ["*:camera"] },
      { FreeCamWhitelist: Array(513).fill("shop:camera") },
    ]) {
      const invalid = { ...settings, LegacyDetectionPolicy: { ...settings.LegacyDetectionPolicy, ...fields } };
      for (const [path, body] of [["policy", { configuration, settings: invalid }], ["settings", invalid]] as const) {
        const response = await fetch(`${url}/${path}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
        expect(response.status).toBe(400);
      }
    }
    expect(updateLicenseWithPolicyRevisionMock).not.toHaveBeenCalled();
  });

  // A dashboard bundle one deploy behind this API keeps posting a detection or setting that has
  // since been retired, because the configuration page merges its own shipped defaults into every
  // save. That skew must not fail the save: the retired key is stripped before Postgres either way.
  it("saves a policy from an outdated bundle that still posts retired keys", async () => {
    const settings = { ...defaultLicenseSettings(), E1Webhook: "https://retired.example/hook" };
    const configuration = { ...withLicenseConfigurationDefaults({}), E1: true, E6: false };
    const storedConfiguration = withLicenseConfigurationDefaults({});
    const storedSettings = withLicenseSettingsDefaults(defaultLicenseSettings());
    updateLicenseWithPolicyRevisionMock.mockResolvedValue({
      id: "license-1",
      policyRevision: 6,
      configuration: storedConfiguration,
      settings: storedSettings,
    });
    publishLicensePolicySnapshotMock.mockResolvedValue(1);
    const consoleWarn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.user = {
        id: "owner-1",
        username: "owner",
        email: "owner@example.test",
        isAdmin: false,
      };
      next();
    });
    app.use(licensesRouter);
    await new Promise<void>((resolve, reject) => {
      httpServer = app.listen(0, "127.0.0.1", (error?: Error) => {
        if (error) reject(error);
        else resolve();
      });
    });
    const address = httpServer!.address();
    if (!address || typeof address === "string") throw new Error("missing_test_address");

    const response = await fetch(
      `http://127.0.0.1:${address.port}/licenses/license-1/policy`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ configuration, settings }),
      }
    );

    expect(response.status).toBe(200);
    const persisted = updateLicenseWithPolicyRevisionMock.mock.calls[0]?.[1] as {
      configuration: Record<string, unknown>;
      settings: Record<string, unknown>;
    };
    expect(persisted.configuration).not.toHaveProperty("E1");
    expect(persisted.configuration).not.toHaveProperty("E6");
    expect(persisted.settings).not.toHaveProperty("E1Webhook");
    expect(consoleWarn).toHaveBeenCalledWith(expect.stringContaining("E1"));
    consoleWarn.mockRestore();
  });

  it("keeps an already-committed policy save successful while immediate delivery is offline", async () => {
    const settings = defaultLicenseSettings();
    settings.EnableDiscordLogs = true;
    const configuration = withLicenseConfigurationDefaults({});
    const normalizedSettings = withLicenseSettingsDefaults(settings);
    updateLicenseWithPolicyRevisionMock.mockResolvedValue({
      id: "license-1",
      policyRevision: 5,
      configuration,
      settings: normalizedSettings,
    });
    publishLicensePolicySnapshotMock.mockRejectedValue(
      new Error("no_downstream_subscriber:license-1")
    );
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.user = {
        id: "owner-1",
        username: "owner",
        email: "owner@example.test",
        isAdmin: false,
      };
      next();
    });
    app.use(licensesRouter);
    await new Promise<void>((resolve, reject) => {
      httpServer = app.listen(0, "127.0.0.1", (error?: Error) => {
        if (error) reject(error);
        else resolve();
      });
    });
    const address = httpServer!.address();
    if (!address || typeof address === "string") throw new Error("missing_test_address");

    const response = await fetch(
      `http://127.0.0.1:${address.port}/licenses/license-1/policy`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ configuration, settings }),
      }
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("x-wails-policy-delivery")).toBe("deferred");
    await expect(response.json()).resolves.toMatchObject({
      settings: { EnableDiscordLogs: true },
    });
    expect(consoleError).toHaveBeenCalledWith(
      expect.stringContaining("was committed; immediate delivery is deferred"),
      expect.any(Error)
    );
    consoleError.mockRestore();
  });

  it.each([
    ["a license owner without the platform role", false, { DevMode: false, AutoUpdate: true }],
    ["a Wails platform admin", true, { DevMode: true, AutoUpdate: false }],
  ])(
    "lets %s change DevMode/AutoUpdate only when entitled",
    async (_label, callerIsPlatformAdmin, expected) => {
      // Whatever the browser posts, the stored row decides for a caller without User.isAdmin.
      // CONFIGURATION permission alone reaches this route, and every customer owner holds the
      // per-license admin tier for their own license, so neither can gate these two.
      getLicenseForPermissionMock.mockResolvedValue({
        id: "license-1",
        ownerId: "owner-1",
        serverIp: "203.0.113.10",
        settings: { DevMode: false, AutoUpdate: true },
      });
      const settings = defaultLicenseSettings();
      settings.DevMode = true;
      settings.AutoUpdate = false;
      const configuration = withLicenseConfigurationDefaults({});
      updateLicenseWithPolicyRevisionMock.mockResolvedValue({
        id: "license-1",
        policyRevision: 9,
        configuration,
        settings: withLicenseSettingsDefaults(settings),
      });
      publishLicensePolicySnapshotMock.mockResolvedValue(1);

      const app = express();
      app.use(express.json());
      app.use((req, _res, next) => {
        req.user = {
          id: "owner-1",
          username: "owner",
          email: "owner@example.test",
          isAdmin: callerIsPlatformAdmin,
        };
        next();
      });
      app.use(licensesRouter);
      await new Promise<void>((resolve, reject) => {
        httpServer = app.listen(0, "127.0.0.1", (error?: Error) => {
          if (error) reject(error);
          else resolve();
        });
      });
      const address = httpServer!.address();
      if (!address || typeof address === "string") throw new Error("missing_test_address");

      const response = await fetch(
        `http://127.0.0.1:${address.port}/licenses/license-1/policy`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ configuration, settings }),
        }
      );

      expect(response.status).toBe(200);
      expect(updateLicenseWithPolicyRevisionMock).toHaveBeenCalledWith(
        "license-1",
        {
          configuration,
          settings: expect.objectContaining(expected),
        },
        true
      );
    }
  );

  it.each([
    ["a delegated CONFIGURATION member", "member-1", "stored-group"],
    ["the license owner", "owner-1", "posted-group"],
  ])(
    "lets %s change BypassGroups only when entitled",
    async (_label, callerId, expectedName) => {
      // A member may toggle detections, but the exemption list decides which players a detection
      // leaves alone. Only the license owner or a platform admin may replace it.
      const group = (name: string) => ({
        kind: "player" as const,
        name,
        enabled: true,
        identifiers: ["license:abc"],
        aceObjects: [],
        detections: [],
        allDetections: true,
      });
      const configuration = withLicenseConfigurationDefaults({});
      getLicenseForPermissionMock.mockResolvedValue({
        id: "license-1",
        ownerId: "owner-1",
        serverIp: "203.0.113.10",
        configuration,
        settings: { BypassGroups: [group("stored-group")] },
      });
      updateLicenseWithPolicyRevisionMock.mockResolvedValue({
        id: "license-1",
        policyRevision: 9,
        configuration,
        settings: withLicenseSettingsDefaults({}),
      });
      publishLicensePolicySnapshotMock.mockResolvedValue(1);

      const app = express();
      app.use(express.json());
      app.use((req, _res, next) => {
        req.user = {
          id: callerId,
          username: callerId,
          email: `${callerId}@example.test`,
          isAdmin: false,
        };
        next();
      });
      app.use(licensesRouter);
      await new Promise<void>((resolve, reject) => {
        httpServer = app.listen(0, "127.0.0.1", (error?: Error) => {
          if (error) reject(error);
          else resolve();
        });
      });
      const address = httpServer!.address();
      if (!address || typeof address === "string") throw new Error("missing_test_address");

      const response = await fetch(
        `http://127.0.0.1:${address.port}/licenses/license-1/settings`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ BypassGroups: [group("posted-group")] }),
        }
      );

      expect(response.status).toBe(200);
      const data = updateLicenseWithPolicyRevisionMock.mock.calls[0]?.[1] as {
        settings: { BypassGroups?: unknown };
      };
      expect(data.settings.BypassGroups).toEqual([group(expectedName)]);
    }
  );

  it("allows a policy rollout regardless of installer coverage metadata", async () => {
    const configuration = withLicenseConfigurationDefaults({});
    const settings = defaultLicenseSettings();

    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.user = {
        id: "owner-1",
        username: "owner",
        email: "owner@example.test",
        isAdmin: false,
      };
      next();
    });
    app.use(licensesRouter);
    await new Promise<void>((resolve, reject) => {
      httpServer = app.listen(0, "127.0.0.1", (error?: Error) => {
        if (error) reject(error);
        else resolve();
      });
    });
    const address = httpServer!.address();
    if (!address || typeof address === "string") throw new Error("missing_test_address");
    const url = `http://127.0.0.1:${address.port}/licenses/license-1/policy`;

    const normalizedSettings = withLicenseSettingsDefaults(settings);
    updateLicenseWithPolicyRevisionMock.mockResolvedValue({
      id: "license-1",
      policyRevision: 5,
      configuration,
      settings: normalizedSettings,
    });
    publishLicensePolicySnapshotMock.mockResolvedValue(1);
    const accepted = await fetch(url, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ configuration, settings }),
    });
    expect(accepted.status).toBe(200);
    expect(updateLicenseWithPolicyRevisionMock).toHaveBeenCalledWith(
      "license-1",
      { configuration, settings: normalizedSettings },
      true
    );
  });

  it("rejects an atomic policy snapshot that arms an empty legacy list", async () => {
    const settings = defaultLicenseSettings();
    const configuration = withLicenseConfigurationDefaults({
      VehicleWhitelist: true,
    });

    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.user = {
        id: "owner-1",
        username: "owner",
        email: "owner@example.test",
        isAdmin: false,
      };
      next();
    });
    app.use(licensesRouter);
    await new Promise<void>((resolve, reject) => {
      httpServer = app.listen(0, "127.0.0.1", (error?: Error) => {
        if (error) reject(error);
        else resolve();
      });
    });
    const address = httpServer!.address();
    if (!address || typeof address === "string") throw new Error("missing_test_address");

    const response = await fetch(
      `http://127.0.0.1:${address.port}/licenses/license-1/policy`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ configuration, settings }),
      }
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: "legacy_policy_incompatible",
      details: ["VehicleWhitelist_requires_WhiteListedVehicles"],
    });
    expect(updateLicenseWithPolicyRevisionMock).not.toHaveBeenCalled();
    expect(publishLicensePolicySnapshotMock).not.toHaveBeenCalled();
  });

  async function patchServerIp(
    user: { id: string; isAdmin: boolean },
    body: Record<string, unknown>
  ) {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.user = { id: user.id, username: "u", email: "u@example.test", isAdmin: user.isAdmin };
      next();
    });
    app.use(licensesRouter);
    await new Promise<void>((resolve, reject) => {
      httpServer = app.listen(0, "127.0.0.1", (error?: Error) => (error ? reject(error) : resolve()));
    });
    const address = httpServer!.address();
    if (!address || typeof address === "string") throw new Error("missing_test_address");
    return fetch(`http://127.0.0.1:${address.port}/licenses/license-1`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  const DAY_MS = 24 * 60 * 60 * 1000;

  it("blocks an owner from re-pinning the server IP twice within a week", async () => {
    getLicenseForPermissionMock.mockResolvedValue({
      id: "license-1",
      ownerId: "owner-1",
      serverIp: "203.0.113.10",
      serverIpChangedAt: new Date(Date.now() - 2 * DAY_MS),
    });
    getLicenseForOwnerOrPlatformAdminMock.mockResolvedValue({ id: "license-1", ownerId: "owner-1" });

    const response = await patchServerIp(
      { id: "owner-1", isAdmin: false },
      { serverIp: "198.51.100.20" }
    );

    expect(response.status).toBe(429);
    await expect(response.json()).resolves.toEqual(
      expect.objectContaining({ error: "server_ip_change_rate_limited" })
    );
    expect(updateLicenseWithPolicyRevisionMock).not.toHaveBeenCalled();
  });

  it("lets an owner re-pin once the weekly cooldown has elapsed and records the new time", async () => {
    getLicenseForPermissionMock.mockResolvedValue({
      id: "license-1",
      ownerId: "owner-1",
      serverIp: "203.0.113.10",
      serverIpChangedAt: new Date(Date.now() - 8 * DAY_MS),
    });
    getLicenseForOwnerOrPlatformAdminMock.mockResolvedValue({ id: "license-1", ownerId: "owner-1" });
    updateLicenseWithPolicyRevisionMock.mockResolvedValue(
      serializedLicense({ serverIp: "198.51.100.20" })
    );
    publishDownstreamEventRequiredMock.mockResolvedValue(1);

    const response = await patchServerIp(
      { id: "owner-1", isAdmin: false },
      { serverIp: "198.51.100.20" }
    );

    expect(response.status).toBe(200);
    expect(updateLicenseWithPolicyRevisionMock).toHaveBeenCalledOnce();
    const data = updateLicenseWithPolicyRevisionMock.mock.calls[0]?.[1] as Record<string, unknown> | undefined;
    expect(data?.serverIpChangedAt).toBeInstanceOf(Date);
  });

  it("allows an owner's first-ever IP change and records the cooldown start", async () => {
    getLicenseForPermissionMock.mockResolvedValue({
      id: "license-1",
      ownerId: "owner-1",
      serverIp: null,
      serverIpChangedAt: null,
    });
    getLicenseForOwnerOrPlatformAdminMock.mockResolvedValue({ id: "license-1", ownerId: "owner-1" });
    updateLicenseWithPolicyRevisionMock.mockResolvedValue(
      serializedLicense({ serverIp: "198.51.100.20" })
    );

    const response = await patchServerIp(
      { id: "owner-1", isAdmin: false },
      { serverIp: "198.51.100.20" }
    );

    expect(response.status).toBe(200);
    const data = updateLicenseWithPolicyRevisionMock.mock.calls[0]?.[1] as Record<string, unknown> | undefined;
    expect(data?.serverIpChangedAt).toBeInstanceOf(Date);
  });

  it("lets a platform admin bypass the cooldown without consuming it", async () => {
    getLicenseForPermissionMock.mockResolvedValue({
      id: "license-1",
      ownerId: "owner-1",
      serverIp: "203.0.113.10",
      serverIpChangedAt: new Date(Date.now() - 1 * DAY_MS),
    });
    getLicenseForOwnerOrPlatformAdminMock.mockResolvedValue({ id: "license-1", ownerId: "owner-1" });
    updateLicenseWithPolicyRevisionMock.mockResolvedValue(
      serializedLicense({ serverIp: "198.51.100.20" })
    );
    publishDownstreamEventRequiredMock.mockResolvedValue(1);

    const response = await patchServerIp(
      { id: "admin-1", isAdmin: true },
      { serverIp: "198.51.100.20" }
    );

    expect(response.status).toBe(200);
    expect(updateLicenseWithPolicyRevisionMock).toHaveBeenCalledOnce();
    const data = updateLicenseWithPolicyRevisionMock.mock.calls[0]?.[1] as Record<string, unknown> | undefined;
    expect(data?.serverIpChangedAt).toBeUndefined();
  });
});


describe("BypassGroups storage", () => {
  // The two registries want opposite things and are easy to confuse.
  //
  // RUNTIME_LICENSE_SETTINGS_DEFAULTS is the WIRE contract, and BypassGroups is deliberately
  // absent from it so an empty list never reaches a resource that would reject the key.
  // SETTINGS_DEFAULTS is the STORAGE registry, and it inherits the runtime defaults by spread -
  // so taking the key out of one silently took it out of the other. The write allowlist then
  // stripped every group on save and the read filter stripped them again, and the page looked
  // like saving did nothing at all. That is what these two assertions are for.
  it("keeps BypassGroups writable", () => {
    expect(licenseSettingKeys.has("BypassGroups")).toBe(true);
  });

  it("returns stored groups instead of filtering them away", () => {
    const group = {
      kind: "player" as const,
      name: "license:abc",
      enabled: true,
      identifiers: ["license:abc"],
      aceObjects: [],
      detections: ["NoClip"],
      allDetections: false,
    };
    const stored = withLicenseSettingsDefaults({ BypassGroups: [group] });
    expect(stored.BypassGroups).toEqual([group]);
  });

  it("defaults to no groups rather than to undefined", () => {
    expect(withLicenseSettingsDefaults({}).BypassGroups).toEqual([]);
  });
});

describe("license overview counts", () => {
  async function getCounts() {
    const app = express();
    app.use((req, _res, next) => {
      req.user = { id: "member-1", username: "member", email: "member@example.test", isAdmin: false };
      next();
    });
    app.use(licensesRouter);
    await new Promise<void>((resolve, reject) => {
      httpServer = app.listen(0, "127.0.0.1", (error?: Error) => {
        if (error) reject(error);
        else resolve();
      });
    });
    const address = httpServer!.address();
    if (!address || typeof address === "string") throw new Error("missing_test_address");
    return fetch(`http://127.0.0.1:${address.port}/licenses/license-1/counts`);
  }

  function grantOnly(...permissions: string[]) {
    getLicenseForPermissionMock.mockImplementation(async (_id: string, _user: unknown, permission: string) =>
      permissions.includes(permission) ? { id: "license-1", ownerId: "owner-1" } : null
    );
  }

  beforeEach(() => {
    vi.clearAllMocks();
    dbMock.player.count.mockResolvedValue(42);
    dbMock.ban.count.mockResolvedValue(3);
  });

  it("counts players and active bans with the same filters as the list routes", async () => {
    grantOnly("PLAYERS_LOOKUP", "MANAGE_BANS");
    const response = await getCounts();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ knownPlayers: 42, activeBans: 3 });
    expect(dbMock.player.count).toHaveBeenCalledWith({ where: { licenseId: "license-1" } });
    expect(dbMock.ban.count).toHaveBeenCalledWith({
      where: {
        licenseId: "license-1",
        revokedAt: null,
        OR: [{ expiresAt: null }, { expiresAt: { gt: expect.any(Date) } }],
      },
    });
  });

  it("never counts a list the member is not allowed to see", async () => {
    grantOnly("PLAYERS_LOOKUP");
    const response = await getCounts();

    expect(await response.json()).toEqual({ knownPlayers: 42, activeBans: null });
    expect(dbMock.ban.count).not.toHaveBeenCalled();
  });

  it("is a 404 without either permission, like the list routes", async () => {
    grantOnly();
    const response = await getCounts();

    expect(response.status).toBe(404);
    expect(dbMock.player.count).not.toHaveBeenCalled();
    expect(dbMock.ban.count).not.toHaveBeenCalled();
  });
});