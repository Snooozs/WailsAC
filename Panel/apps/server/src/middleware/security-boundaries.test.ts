import type { Server } from "node:http";
import express from "express";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { requireTrustedOrigin } from "./require-trusted-origin.js";
import { securityHeaders } from "./security-headers.js";

let server: Server | null = null;
const originalWebOrigin = process.env.WEB_ORIGIN;

afterEach(async () => {
  process.env.WEB_ORIGIN = originalWebOrigin;
  if (!server) return;
  await new Promise<void>((resolve, reject) => server!.close((error) => error ? reject(error) : resolve()));
  server = null;
});

async function startServer(): Promise<string> {
  const app = express();
  app.disable("x-powered-by");
  app.use(securityHeaders);
  app.use(requireTrustedOrigin);
  app.get("/", (_req, res) => res.json({ ok: true }));
  app.post("/mutate", (_req, res) => res.json({ ok: true }));
  await new Promise<void>((resolve, reject) => {
    server = app.listen(0, "127.0.0.1", (error?: Error) => error ? reject(error) : resolve());
    server.once("error", reject);
  });
  const address = server!.address();
  if (!address || typeof address === "string") throw new Error("missing listener");
  return `http://127.0.0.1:${address.port}`;
}

describe("HTTP security boundaries", () => {
  beforeEach(() => {
    process.env.WEB_ORIGIN = "https://wailsac.eu";
  });

  it("sets clickjacking and browser hardening headers", async () => {
    const response = await fetch(`${await startServer()}/`);
    expect(response.headers.get("x-frame-options")).toBe("DENY");
    expect(response.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(response.headers.get("strict-transport-security")).toContain("max-age=31536000");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(response.headers.get("permissions-policy")).toContain("camera=()");
    expect(response.headers.get("x-powered-by")).toBeNull();
  });

  it("blocks unsafe methods without an exact trusted Origin", async () => {
    const baseUrl = await startServer();
    const missing = await fetch(`${baseUrl}/mutate`, { method: "POST" });
    expect(missing.status).toBe(403);
    const hostile = await fetch(`${baseUrl}/mutate`, {
      method: "POST",
      headers: { Origin: "https://wailsac.eu.attacker.test" },
    });
    expect(hostile.status).toBe(403);
  });

  it("allows unsafe methods from the configured Panel origin", async () => {
    const response = await fetch(`${await startServer()}/mutate`, {
      method: "POST",
      headers: { Origin: "https://wailsac.eu" },
    });
    expect(response.status).toBe(200);
  });
});
