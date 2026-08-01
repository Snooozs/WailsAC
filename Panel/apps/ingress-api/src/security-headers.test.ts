import type { Server } from "node:http";
import express from "express";
import { afterEach, describe, expect, it } from "vitest";
import { ingressSecurityHeaders } from "./security-headers.js";

let server: Server | null = null;
afterEach(async () => {
  if (!server) return;
  await new Promise<void>((resolve, reject) => server!.close((error) => error ? reject(error) : resolve()));
  server = null;
});

describe("ingress HTTP headers", () => {
  it("denies framing and MIME sniffing on public HTTP routes", async () => {
    const app = express();
    app.disable("x-powered-by");
    app.use(ingressSecurityHeaders);
    app.get("/healthz", (_req, res) => res.json({ ok: true }));
    await new Promise<void>((resolve, reject) => {
      server = app.listen(0, "127.0.0.1", (error?: Error) => error ? reject(error) : resolve());
      server.once("error", reject);
    });
    const address = server!.address();
    if (!address || typeof address === "string") throw new Error("missing listener");
    const response = await fetch(`http://127.0.0.1:${address.port}/healthz`);
    expect(response.headers.get("x-frame-options")).toBe("DENY");
    expect(response.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("x-powered-by")).toBeNull();
  });
});
