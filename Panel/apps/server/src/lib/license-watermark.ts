import { createHmac, timingSafeEqual } from "node:crypto";

const WATERMARK_HMAC_KEY = process.env.WATERMARK_HMAC_KEY;

export function isLicenseWatermarkConfigured(): boolean {
  return Boolean(WATERMARK_HMAC_KEY);
}

/** Forensic-only: proves "this resource folder came from license X" if a leaked/ripped copy ever
 * surfaces, by recomputing this over every known License.id and comparing. Deliberately not the
 * raw license id/key itself - a leaked copy should not hand over even that much. The resource
 * writes the returned value to a local, non-integrity-checked file (never one of
 * INTEGRITY_CHECK_FILES/UPDATE_REQUIRED_FILES - the anti-crack SHA-256 check and the updater must
 * never see it), so it carries no gameplay/auth weight and cannot itself be tampered with to fake
 * a different license's mark. See AGENTS.md "Resource-Interlock" for why it never touches those
 * file sets. */
export function computeLicenseWatermark(licenseId: string): string {
  if (!WATERMARK_HMAC_KEY) throw new Error("watermark_not_configured");
  return createHmac("sha256", WATERMARK_HMAC_KEY).update(licenseId, "utf8").digest("hex");
}

export function licenseWatermarkMatches(licenseId: string, candidate: string): boolean {
  if (!WATERMARK_HMAC_KEY || typeof candidate !== "string") return false;
  const expected = Buffer.from(computeLicenseWatermark(licenseId), "hex");
  let actual: Buffer;
  try {
    actual = Buffer.from(candidate, "hex");
  } catch {
    return false;
  }
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
