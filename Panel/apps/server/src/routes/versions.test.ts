import type { Server } from "node:http";
import express from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { dbMock, hasActiveAccessibleLicenseMock } = vi.hoisted(() => ({
  hasActiveAccessibleLicenseMock: vi.fn(),
  dbMock: {
    license: { findFirst: vi.fn() },
    version: { findMany: vi.fn() },
    versionBundle: { findUnique: vi.fn() },
  },
}));

vi.mock("@wails/database", () => ({ db: dbMock }));
vi.mock("../lib/license-access.js", () => ({
  hasActiveAccessibleLicense: hasActiveAccessibleLicenseMock,
}));

import AdmZip from "adm-zip";

import { DOWNLOAD_GUIDE_FILE, DOWNLOAD_RESOURCE_FOLDER, downloadGuideText, versionsRouter } from "./versions.js";

let server: Server | null = null;
afterEach(async () => {
  if (!server) return;
  await new Promise<void>((resolve, reject) => server!.close((error) => error ? reject(error) : resolve()));
  server = null;
});

async function startServer(isAdmin = false, userId = "user-1"): Promise<string> {
  const app = express();
  app.use((req, _res, next) => {
    req.user = { id: userId, username: "user", email: "user@example.test", isAdmin };
    next();
  });
  app.use(versionsRouter);
  await new Promise<void>((resolve, reject) => {
    server = app.listen(0, "127.0.0.1", (error?: Error) => error ? reject(error) : resolve());
    server.once("error", reject);
  });
  const address = server!.address();
  if (!address || typeof address === "string") throw new Error("missing listener");
  return `http://127.0.0.1:${address.port}`;
}

describe("resource download entitlement", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    dbMock.license.findFirst.mockResolvedValue(null);
    hasActiveAccessibleLicenseMock.mockResolvedValue(true);
    dbMock.version.findMany.mockResolvedValue([{ id: "version-1", version: "0.2.21" }]);
    dbMock.versionBundle.findUnique.mockResolvedValue({
      files: [{ path: "fxmanifest.lua", contentBase64: Buffer.from("version '0.2.21'").toString("base64") }],
    });
  });

  it("does not disclose release history to an account without an active accessible license", async () => {
    hasActiveAccessibleLicenseMock.mockResolvedValue(false);
    const response = await fetch(`${await startServer()}/versions`);
    expect(response.status).toBe(403);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    await expect(response.json()).resolves.toEqual({ error: "active_license_required" });
    expect(dbMock.version.findMany).not.toHaveBeenCalled();
  });

  describe("release list", () => {
    const release = (version: string) => ({
      id: `version-${version}`,
      version,
      changelog: `Changes in ${version}`,
      updatedAt: new Date("2026-10-01T10:00:00.000Z"),
      isActive: true,
      bundle: { id: `bundle-${version}` },
    });
    const listed = async () => {
      const response = await fetch(`${await startServer()}/versions`);
      expect(response.status).toBe(200);
      return ((await response.json()) as Array<{ version: string }>).map((entry) => entry.version);
    };

    it("lists every release while there are no more than ten", async () => {
      dbMock.version.findMany.mockResolvedValue(["0.4.2", "0.4.10", "0.4.9"].map(release));
      expect(await listed()).toEqual(["0.4.10", "0.4.9", "0.4.2"]);
    });

    it("lists the newest ten, ordered by version rather than by text or insertion", async () => {
      const all = Array.from({ length: 12 }, (_, index) => `0.4.${index + 1}`);
      dbMock.version.findMany.mockResolvedValue([...all].reverse().map(release));
      const versions = await listed();
      expect(versions).toHaveLength(10);
      expect(versions[0]).toBe("0.4.12");
      expect(versions[9]).toBe("0.4.3");
      expect(versions).not.toContain("0.4.1");
      expect(versions).not.toContain("0.4.2");
    });

    it("drops the oldest entry when a new release arrives", async () => {
      const ten = Array.from({ length: 10 }, (_, index) => `0.4.${index + 1}`);
      dbMock.version.findMany.mockResolvedValue(ten.map(release));
      expect(await listed()).toContain("0.4.1");

      dbMock.version.findMany.mockResolvedValue([...ten, "0.4.11"].map(release));
      const after = await listed();
      expect(after).toHaveLength(10);
      expect(after[0]).toBe("0.4.11");
      expect(after).not.toContain("0.4.1");
    });

    it("never deletes anything: it only reads", async () => {
      dbMock.version.findMany.mockResolvedValue(Array.from({ length: 15 }, (_, index) => release(`0.4.${index + 1}`)));
      await listed();
      expect(Object.keys(dbMock.version)).toEqual(["findMany"]);
    });
  });

  it("denies an authenticated account without an active owned license", async () => {
    const response = await fetch(`${await startServer()}/versions/download`);
    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({ error: "active_license_required" });
    expect(dbMock.version.findMany).not.toHaveBeenCalled();
  });

  it("serves the archive when an active owned license exists", async () => {
    dbMock.license.findFirst.mockResolvedValue({ id: "license-1" });
    const response = await fetch(`${await startServer()}/versions/download`);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/zip");
    expect(dbMock.license.findFirst).toHaveBeenCalledWith({
      where: {
        ownerId: "user-1",
        isBanned: false,
        OR: [{ expiresAt: null }, { expiresAt: { gt: expect.any(Date) } }],
      },
      select: { id: true },
    });
  });

  it("packs every file into a Wails folder and adds the install guide next to it", async () => {
    dbMock.license.findFirst.mockResolvedValue({ id: "license-1" });
    dbMock.versionBundle.findUnique.mockResolvedValue({
      files: [
        { path: "fxmanifest.lua", contentBase64: Buffer.from("version '0.2.21'").toString("base64") },
        { path: "stuff/server/server.lua", contentBase64: Buffer.from("server").toString("base64") },
      ],
    });
    const response = await fetch(`${await startServer()}/versions/download`);
    expect(response.status).toBe(200);
    const zip = new AdmZip(Buffer.from(await response.arrayBuffer()));
    const names = zip.getEntries().map((entry) => entry.entryName).sort();
    expect(names).toEqual([DOWNLOAD_GUIDE_FILE, "Wails/fxmanifest.lua", "Wails/stuff/server/server.lua"].sort());
    // Whatever the ZIP tool does (extract here, or into a folder named after the ZIP), a folder named
    // Wails comes out. Nothing may sit loose next to it except the guide.
    expect(names.filter((name) => !name.startsWith(`${DOWNLOAD_RESOURCE_FOLDER}/`))).toEqual([DOWNLOAD_GUIDE_FILE]);
    expect(zip.readAsText("Wails/fxmanifest.lua")).toBe("version '0.2.21'");
    expect(zip.readFile("Wails/stuff/server/server.lua")?.toString("utf8")).toBe("server");
  });

  it("writes a guide that carries the exact server.cfg lines in both languages", () => {
    const guide = downloadGuideText("0.5.1");
    expect(guide.startsWith("﻿Wails Anticheat v0.5.1 - installation")).toBe(true);
    const cfg = [
      "add_ace resource.Wails command allow",
      'add_unsafe_child_process_permission "Wails"',
      'add_unsafe_worker_permission "Wails"',
      "ensure Wails",
    ].map((line) => `   ${line}`).join("\r\n");
    expect(guide.split(cfg)).toHaveLength(3);
    expect(guide).toContain("resources/Wails/fxmanifest.lua");
    expect(guide).toContain("wails status");
    expect(guide).toContain("Deutsch");
    expect(guide.replace(/\r\n/g, "")).not.toMatch(/[\r\n]/);
    for (const line of guide.split("\r\n")) expect(line.length).toBeLessThanOrEqual(110);
  });

  it("refuses a stored release containing an archive traversal path", async () => {
    dbMock.license.findFirst.mockResolvedValue({ id: "license-1" });
    dbMock.versionBundle.findUnique.mockResolvedValue({
      files: [{ path: "../outside.lua", contentBase64: Buffer.from("payload").toString("base64") }],
    });
    const response = await fetch(`${await startServer()}/versions/download`);
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({ error: "invalid_release_bundle" });
  });

  it("rate-limits repeated archive generation per entitled user", async () => {
    dbMock.license.findFirst.mockResolvedValue({ id: "license-1" });
    const baseUrl = await startServer(false, "download-flood-user");
    for (let attempt = 0; attempt < 5; attempt += 1) {
      expect((await fetch(`${baseUrl}/versions/download`)).status).toBe(200);
    }
    const limited = await fetch(`${baseUrl}/versions/download`);
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBeTruthy();
    await expect(limited.json()).resolves.toEqual({ error: "download_rate_limited" });
  });
});
