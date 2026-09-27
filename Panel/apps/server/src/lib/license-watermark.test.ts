import { afterEach, describe, expect, it, vi } from "vitest";

const ORIGINAL_KEY = process.env.WATERMARK_HMAC_KEY;

async function freshModule() {
  // WATERMARK_HMAC_KEY is read once at module load, so each case needs its own fresh import after
  // setting/clearing the env var.
  vi.resetModules();
  return import("./license-watermark.js");
}

describe("license watermark", () => {
  afterEach(() => {
    if (ORIGINAL_KEY === undefined) delete process.env.WATERMARK_HMAC_KEY;
    else process.env.WATERMARK_HMAC_KEY = ORIGINAL_KEY;
  });

  it("is deterministic and license-specific", async () => {
    process.env.WATERMARK_HMAC_KEY = "test-key";
    const { computeLicenseWatermark } = await freshModule();
    const a = computeLicenseWatermark("license-1");
    const b = computeLicenseWatermark("license-1");
    const c = computeLicenseWatermark("license-2");
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
  });

  it("never reveals the license id in its output", async () => {
    process.env.WATERMARK_HMAC_KEY = "test-key";
    const { computeLicenseWatermark } = await freshModule();
    const value = computeLicenseWatermark("a-very-identifiable-license-id");
    expect(value.includes("a-very-identifiable-license-id")).toBe(false);
  });

  it("changes completely with a different key (the key, not the license id, is the secret)", async () => {
    process.env.WATERMARK_HMAC_KEY = "key-a";
    const { computeLicenseWatermark: withKeyA } = await freshModule();
    const valueA = withKeyA("license-1");
    process.env.WATERMARK_HMAC_KEY = "key-b";
    const { computeLicenseWatermark: withKeyB } = await freshModule();
    const valueB = withKeyB("license-1");
    expect(valueA).not.toBe(valueB);
  });

  it("reports unconfigured and throws rather than silently computing with an empty key", async () => {
    delete process.env.WATERMARK_HMAC_KEY;
    const { isLicenseWatermarkConfigured, computeLicenseWatermark } = await freshModule();
    expect(isLicenseWatermarkConfigured()).toBe(false);
    expect(() => computeLicenseWatermark("license-1")).toThrow("watermark_not_configured");
  });

  it("licenseWatermarkMatches accepts the real value and rejects everything else", async () => {
    process.env.WATERMARK_HMAC_KEY = "test-key";
    const { computeLicenseWatermark, licenseWatermarkMatches } = await freshModule();
    const value = computeLicenseWatermark("license-1");
    expect(licenseWatermarkMatches("license-1", value)).toBe(true);
    expect(licenseWatermarkMatches("license-2", value)).toBe(false);
    expect(licenseWatermarkMatches("license-1", "not-hex-!!")).toBe(false);
    expect(licenseWatermarkMatches("license-1", value.slice(0, 32))).toBe(false);
  });
});
