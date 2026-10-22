import { describe, expect, it } from "vitest";
import { buildContentSecurityPolicy, createCspNonce } from "./content-security-policy";

function scriptSrc(policy: string): string[] {
  const directive = policy.split("; ").find((part) => part.startsWith("script-src "));
  return directive ? directive.slice("script-src ".length).split(" ") : [];
}

describe("content security policy", () => {
  it("never allows inline scripts without the request nonce", () => {
    const policy = buildContentSecurityPolicy("abc123", false);
    expect(scriptSrc(policy)).toEqual(["'self'", "'nonce-abc123'"]);
    expect(policy).not.toMatch(/script-src[^;]*'unsafe-inline'/);
  });

  it("keeps eval out of production and allows it only in development", () => {
    expect(scriptSrc(buildContentSecurityPolicy("n", false))).not.toContain("'unsafe-eval'");
    expect(scriptSrc(buildContentSecurityPolicy("n", true))).toContain("'unsafe-eval'");
  });

  it("keeps the framing and form restrictions", () => {
    const policy = buildContentSecurityPolicy("n", false);
    expect(policy).toContain("frame-ancestors 'none'");
    expect(policy).toContain("object-src 'none'");
    expect(policy).toContain("form-action 'self'");
  });

  it("lets images load from FiveM's docs for the model previews and from no other third party", () => {
    const policy = buildContentSecurityPolicy("n", false);
    const imgSrc = policy.split("; ").find((part) => part.startsWith("img-src "))?.split(" ") ?? [];
    const apiOrigin = new URL(process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001").origin;
    expect(imgSrc.filter((source) => source.startsWith("https://") && source !== apiOrigin)).toEqual([
      "https://cdn.discordapp.com",
      "https://docs.fivem.net",
    ]);
  });

  it("lets the Globe fetch its map from exactly the style, tile and imagery hosts and nothing else third-party", () => {
    const policy = buildContentSecurityPolicy("n", false);
    const connectSrc = policy.split("; ").find((part) => part.startsWith("connect-src "))?.split(" ") ?? [];
    const apiOrigin = new URL(process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001").origin;
    expect(connectSrc.filter((source) => source.startsWith("https://") && source !== apiOrigin)).toEqual([
      "https://basemaps.cartocdn.com",
      "https://tiles.basemaps.cartocdn.com",
      "https://gibs.earthdata.nasa.gov",
    ]);
    expect(policy).toContain("worker-src 'self' blob:");
  });

  it("creates a different base64 nonce for every response", () => {
    const first = createCspNonce();
    const second = createCspNonce();
    expect(first).toMatch(/^[A-Za-z0-9+/]+=*$/);
    expect(first).not.toBe(second);
    expect(Buffer.from(first, "base64")).toHaveLength(16);
  });
});
