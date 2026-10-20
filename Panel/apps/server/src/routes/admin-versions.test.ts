import type { Server } from "node:http";
import express from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { dbMock, signMock } = vi.hoisted(() => ({
  dbMock: {
    version: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    versionBundle: { create: vi.fn(), findUnique: vi.fn() },
  },
  signMock: vi.fn(() => "test-signature"),
}));

vi.mock("@wails/database", () => ({ db: dbMock, Prisma: {} }));
vi.mock("../lib/update-signing.js", () => ({
  isUpdateSigningConfigured: () => true,
  signUpdateBundle: signMock,
}));
vi.mock("../lib/release-obfuscation.js", () => ({ findUnobfuscatedLuaFiles: () => [] }));
vi.mock("../realtime/hub.js", () => ({
  publishDownstreamEvent: vi.fn(),
  publishDownstreamEventRequired: vi.fn(),
}));
vi.mock("../lib/license-access.js", () => ({
  getAccessibleLicenseWhere: vi.fn(),
  getOwnedLicense: vi.fn(),
}));
vi.mock("../lib/system-metrics.js", () => ({ getSystemMetrics: vi.fn() }));
vi.mock("../lib/devlog-crypto.js", () => ({
  decryptDevLogBatch: vi.fn(),
  isDevLogDecryptionConfigured: vi.fn(),
}));
vi.mock("../lib/health-status.js", () => ({ computeHealthStatus: vi.fn(), computeHealthStatuses: vi.fn() }));
vi.mock("../lib/live-player-target.js", () => ({
  matchesLivePlayerTarget: vi.fn(),
  resolveLivePlayerTarget: vi.fn(),
}));

import { adminRouter } from "./admin.js";

const REQUIRED_FILES = [
  "fxmanifest.lua",
  "stuff/server/ingress.js",
  "stuff/server/server.lua",
  "stuff/client/client.lua",
  "stuff/clientloader/clientloader.lua",
  "stuff/shared/shared.lua",
  "stuff/shared/shared.js",
  "web/ui.html",
  "web/ui.js",
];

function bundleFiles(version: string, omit: string[] = []) {
  return REQUIRED_FILES.filter((path) => !omit.includes(path)).map((path) => ({
    path,
    contentBase64: Buffer.from(
      path === "fxmanifest.lua" ? `fx_version 'cerulean'\nversion '${version}'\n` : `${path} @ ${version}`
    ).toString("base64"),
  }));
}

function published(id: string, version: string, omit: string[] = []) {
  return { id, version, bundle: { files: bundleFiles(version, omit) } };
}

function decoded(file: { contentBase64: string }) {
  return Buffer.from(file.contentBase64, "base64").toString("utf8");
}

let server: Server | null = null;

async function startServer(): Promise<string> {
  const app = express();
  app.use(express.json());
  app.use(adminRouter);
  await new Promise<void>((resolve, reject) => {
    server = app.listen(0, "127.0.0.1", (error?: Error) => (error ? reject(error) : resolve()));
  });
  const address = server!.address();
  if (!address || typeof address === "string") throw new Error("missing_test_address");
  return `http://127.0.0.1:${address.port}`;
}

afterEach(async () => {
  if (!server) return;
  await new Promise<void>((resolve, reject) => server!.close((error) => (error ? reject(error) : resolve())));
  server = null;
});

/**
 * @param rows every Version row by number; `active` are the ones the updater treats as releasable.
 */
function seedVersions(rows: Array<ReturnType<typeof published> | { id: string; version: string; bundle: null }>, active: string[]) {
  dbMock.version.findUnique.mockImplementation(async ({ where }: { where: { version: string } }) =>
    rows.find((row) => row.version === where.version) ?? null
  );
  dbMock.version.findMany.mockImplementation(async (args: { where?: { isActive?: boolean } }) => {
    const withBundle = rows.filter((row) => row.bundle);
    // latestPublishedRelease filters on isActive; publishNextPatch takes every published row.
    return args.where?.isActive ? withBundle.filter((row) => active.includes(row.version)) : withBundle;
  });
  dbMock.versionBundle.findUnique.mockImplementation(async ({ where }: { where: { versionId: string } }) =>
    rows.find((row) => row.id === where.versionId)?.bundle ?? null
  );
}

describe("admin version rollback and delete", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    dbMock.version.create.mockImplementation(async ({ data }: { data: { version: string } }) => ({
      id: `id-${data.version}`,
      version: data.version,
    }));
    dbMock.version.update.mockResolvedValue({});
    dbMock.version.delete.mockResolvedValue({});
    dbMock.versionBundle.create.mockResolvedValue({});
  });

  it("rolls forward by republishing the target's files under the next patch", async () => {
    seedVersions([published("v49", "0.2.49"), published("v50", "0.2.50")], ["0.2.49", "0.2.50"]);

    const response = await fetch(`${await startServer()}/admin/versions/0.2.49/rollback`, { method: "POST" });

    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toEqual({ version: "0.2.51", rolledForwardFrom: "0.2.49" });

    const stored = dbMock.versionBundle.create.mock.calls[0]![0].data as {
      versionId: string;
      files: Array<{ path: string; contentBase64: string }>;
    };
    expect(stored.versionId).toBe("id-0.2.51");
    // Only the manifest version differs; every other file is the old release byte for byte.
    const manifest = stored.files.find((file) => file.path === "fxmanifest.lua")!;
    expect(decoded(manifest)).toContain("version '0.2.51'");
    for (const file of stored.files.filter((entry) => entry.path !== "fxmanifest.lua")) {
      expect(decoded(file)).toBe(`${file.path} @ 0.2.49`);
    }
    expect(signMock).toHaveBeenCalledWith("0.2.51", stored.files);
    // The old approach flipped isActive on old rows; nothing may be re-activated or deactivated now.
    for (const [args] of dbMock.version.update.mock.calls) {
      expect(args.data).not.toHaveProperty("isActive");
    }
  });

  it("numbers the roll-forward above a version an older rollback had deactivated", async () => {
    // 0.2.50 is inactive but servers may still run it; they only update to something strictly newer.
    seedVersions([published("v49", "0.2.49"), published("v50", "0.2.50"), published("v48", "0.2.48")], ["0.2.48", "0.2.49"]);

    const response = await fetch(`${await startServer()}/admin/versions/0.2.48/rollback`, { method: "POST" });

    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toMatchObject({ version: "0.2.51" });
  });

  it("refuses to roll forward to the release that is already current", async () => {
    seedVersions([published("v49", "0.2.49")], ["0.2.49"]);

    const response = await fetch(`${await startServer()}/admin/versions/0.2.49/rollback`, { method: "POST" });

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({ error: "already_current" });
    expect(dbMock.version.create).not.toHaveBeenCalled();
  });

  it("refuses to roll forward to a draft", async () => {
    seedVersions([published("v49", "0.2.49"), { id: "d50", version: "0.2.50", bundle: null }], ["0.2.49"]);

    const response = await fetch(`${await startServer()}/admin/versions/0.2.50/rollback`, { method: "POST" });

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error: "version_not_published" });
    expect(dbMock.version.create).not.toHaveBeenCalled();
  });

  it("does not leave a draft behind when the republish is rejected", async () => {
    seedVersions([published("v48", "0.2.48", ["web/ui.js"]), published("v49", "0.2.49")], ["0.2.49"]);

    const response = await fetch(`${await startServer()}/admin/versions/0.2.48/rollback`, { method: "POST" });

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({ error: "incomplete_release" });
    expect(dbMock.version.delete).toHaveBeenCalledWith({ where: { id: "id-0.2.50" } });
    expect(dbMock.versionBundle.create).not.toHaveBeenCalled();
  });

  it("refuses to delete a published version, active or not", async () => {
    seedVersions([published("v49", "0.2.49"), published("v50", "0.2.50")], ["0.2.49"]);

    const response = await fetch(`${await startServer()}/admin/versions/0.2.50`, { method: "DELETE" });

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({ error: "published_version" });
    expect(dbMock.version.delete).not.toHaveBeenCalled();
  });

  it("still deletes a draft", async () => {
    seedVersions([published("v49", "0.2.49"), { id: "d50", version: "0.2.50", bundle: null }], ["0.2.49"]);

    const response = await fetch(`${await startServer()}/admin/versions/0.2.50`, { method: "DELETE" });

    expect(response.status).toBe(204);
    expect(dbMock.version.delete).toHaveBeenCalledWith({ where: { id: "d50" } });
  });
});

describe("admin hotfix publish", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    dbMock.version.create.mockImplementation(async ({ data }: { data: { version: string } }) => ({
      id: `id-${data.version}`,
      version: data.version,
    }));
    dbMock.version.update.mockResolvedValue({});
    dbMock.version.delete.mockResolvedValue({});
    dbMock.versionBundle.create.mockResolvedValue({});
  });

  function hotfixBody() {
    const body = new FormData();
    body.append("paths", JSON.stringify(["web/ui.js"]));
    body.append("files", new Blob(["patched ui"]), "ui.js");
    return body;
  }

  it("publishes the uploaded file on top of the latest release as the next patch", async () => {
    seedVersions([published("v49", "0.2.49"), published("v50", "0.2.50")], ["0.2.49"]);

    const response = await fetch(`${await startServer()}/admin/versions/hotfix/files`, {
      method: "POST",
      body: hotfixBody(),
    });

    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toMatchObject({ version: "0.2.51" });
    const stored = dbMock.versionBundle.create.mock.calls[0]![0].data as {
      files: Array<{ path: string; contentBase64: string }>;
    };
    expect(decoded(stored.files.find((file) => file.path === "web/ui.js")!)).toBe("patched ui");
    expect(decoded(stored.files.find((file) => file.path === "stuff/server/server.lua")!)).toBe(
      "stuff/server/server.lua @ 0.2.49"
    );
  });

  it("drops files the resource updater would reject, including ones inherited from the latest release", async () => {
    const latest = published("v49", "0.3.49");
    latest.bundle.files.push({ path: "web/logo.png", contentBase64: Buffer.from("png").toString("base64") });
    seedVersions([latest], ["0.3.49"]);
    const body = new FormData();
    body.append("paths", JSON.stringify(["web/ui.js", "THIRD-PARTY-NOTICES.txt"]));
    body.append("files", new Blob(["patched ui"]), "ui.js");
    body.append("files", new Blob(["notices"]), "THIRD-PARTY-NOTICES.txt");

    const response = await fetch(`${await startServer()}/admin/versions/hotfix/files`, { method: "POST", body });

    expect(response.status).toBe(201);
    const stored = dbMock.versionBundle.create.mock.calls[0]![0].data as {
      files: Array<{ path: string; contentBase64: string }>;
    };
    expect(stored.files.map((file) => file.path).sort()).toEqual([...REQUIRED_FILES].sort());
    expect(signMock).toHaveBeenCalledWith("0.3.50", stored.files);
  });

  it("does not block the retry after a rejected hotfix", async () => {
    seedVersions([published("v49", "0.2.49", ["web/ui.html"])], ["0.2.49"]);

    const response = await fetch(`${await startServer()}/admin/versions/hotfix/files`, {
      method: "POST",
      body: hotfixBody(),
    });

    expect(response.status).toBe(400);
    expect(dbMock.version.delete).toHaveBeenCalledWith({ where: { id: "id-0.2.50" } });
  });
});
