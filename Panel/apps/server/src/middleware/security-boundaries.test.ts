import type { Server } from "node:http";
import express from "express";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { requireTrustedOrigin } from "./require-trusted-origin.js";
import { securityHeaders } from "./security-headers.js";
import { requireCanonicalApiPath } from "./canonical-api-path.js";
import {
  parseTrustedProxySubnets,
  stripUntrustedForwardingHeaders,
} from "./trusted-proxy.js";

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
  app.set("case sensitive routing", true);
  app.set("trust proxy", false);
  app.use(securityHeaders);
  app.use(stripUntrustedForwardingHeaders(app.get("trust proxy fn")));
  app.use(requireCanonicalApiPath);
  app.use(requireTrustedOrigin);
  app.get("/", (_req, res) => res.json({ ok: true }));
  app.get("/api/secret", (_req, res) => res.json({ ok: true }));
  app.get("/v1/secret", (_req, res) => res.json({ ok: true }));
  app.get("/peer", (req, res) => res.json({
    ip: req.ip,
    forwardedFor: req.get("x-forwarded-for") ?? null,
    realIp: req.get("x-real-ip") ?? null,
  }));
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

  it.each([
    "/API/secret",
    "/Api/Secret",
    "/%61pi/secret",
    "/V1/secret",
    "/api/auth/Get-Session",
  ])(
    "rejects the non-canonical protected path %s",
    async (path) => {
      const response = await fetch(`${await startServer()}${path}`);
      expect(response.status).toBe(404);
      await expect(response.json()).resolves.toEqual({ error: "not_found" });
    }
  );

  it("keeps lowercase API paths available", async () => {
    expect((await fetch(`${await startServer()}/api/secret`)).status).toBe(200);
  });

  it("drops client-supplied forwarding identity headers from an untrusted peer", async () => {
    const response = await fetch(`${await startServer()}/peer`, {
      headers: {
        "x-forwarded-for": "127.0.0.1",
        "x-real-ip": "127.0.0.1",
      },
    });
    await expect(response.json()).resolves.toMatchObject({
      ip: "127.0.0.1",
      forwardedFor: null,
      realIp: null,
    });
  });

  it("only accepts explicit, bounded proxy IP ranges", () => {
    expect(parseTrustedProxySubnets("172.28.0.1/32,2001:db8::1/128"))
      .toEqual(["172.28.0.1/32", "2001:db8::1/128"]);
    expect(() => parseTrustedProxySubnets("true")).toThrow("invalid_trusted_proxy_subnet");
    expect(() => parseTrustedProxySubnets("0.0.0.0/0")).toThrow("unsafe_trusted_proxy_subnet");
    expect(() => parseTrustedProxySubnets("::/0")).toThrow("unsafe_trusted_proxy_subnet");
    expect(() => parseTrustedProxySubnets("172.28.0.0/24")).toThrow("unsafe_trusted_proxy_subnet");
  });
});
