import type { Server } from "node:http";
import express from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
  getLicenseForOwnerOrPlatformAdminMock,
  publishDownstreamEventRequiredMock,
} = vi.hoisted(() => ({
  getLicenseForOwnerOrPlatformAdminMock: vi.fn(),
  publishDownstreamEventRequiredMock: vi.fn(),
}));

vi.mock("../lib/license-access.js", () => ({
  getLicenseForOwnerOrPlatformAdmin: getLicenseForOwnerOrPlatformAdminMock,
}));
vi.mock("../realtime/hub.js", () => ({
  publishDownstreamEventRequired: publishDownstreamEventRequiredMock,
}));

import { consoleRouter } from "./console.js";

let httpServer: Server | null = null;

afterEach(async () => {
  if (!httpServer) return;
  await new Promise<void>((resolve, reject) => {
    httpServer!.close((error) => (error ? reject(error) : resolve()));
  });
  httpServer = null;
});

async function startServer(): Promise<string> {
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
  app.use(consoleRouter);
  await new Promise<void>((resolve, reject) => {
    httpServer = app.listen(0, "127.0.0.1", (error?: Error) => {
      if (error) reject(error);
      else resolve();
    });
    httpServer.once("error", reject);
  });
  if (!httpServer) throw new Error("missing test server");
  const address = httpServer.address();
  if (!address || typeof address === "string") throw new Error("missing test listener");
  return `http://127.0.0.1:${address.port}`;
}

describe("remote console dispatch", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getLicenseForOwnerOrPlatformAdminMock.mockResolvedValue({ id: "license-1" });
    publishDownstreamEventRequiredMock.mockResolvedValue(1);
  });

  it("reports success only after a downstream subscriber accepts the command", async () => {
    const baseUrl = await startServer();
    const response = await fetch(`${baseUrl}/licenses/license-1/console/execute`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ command: "status" }),
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(publishDownstreamEventRequiredMock).toHaveBeenCalledWith("license-1", {
      type: "console:execute",
      command: "status",
    });
  });

  it("returns 503 instead of a phantom success when no ingress subscriber exists", async () => {
    publishDownstreamEventRequiredMock.mockRejectedValueOnce(
      new Error("no_downstream_subscriber:license-1")
    );
    const baseUrl = await startServer();
    const response = await fetch(`${baseUrl}/licenses/license-1/console/execute`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ command: "status" }),
    });

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({ error: "server_unavailable" });
  });
});
