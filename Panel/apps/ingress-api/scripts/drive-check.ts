import { getEvidenceStore } from "../src/evidence-store/index.js";

/**
 * Smoke test against the real Drive account: writes a throwaway capture, reads it back, lists it
 * and deletes it again. Run this before flipping EVIDENCE_BACKEND on a live host - it proves the
 * credentials, the scope and the folder layout in about a second, without waiting for a real ban.
 */

async function main(): Promise<void> {
  const store = getEvidenceStore();
  if (!store) {
    console.error("EVIDENCE_BACKEND is not set to a remote store - nothing to check.");
    process.exit(1);
  }

  const licenseId = "drive-check";
  const captureId = "0-0-1";
  const clip = Buffer.from("wails-drive-check");

  await store.put(licenseId, captureId, [
    { name: "clip.webm", body: clip },
    { name: "screenshot.webp", body: Buffer.from("screenshot") },
    { name: "manifest.json", body: Buffer.from(JSON.stringify({ captureId, check: true })) },
  ]);
  console.log("put    ok");

  const readBack = await store.get(licenseId, captureId, "clip.webm");
  if (!readBack?.equals(clip)) throw new Error("read back did not match what was written");
  console.log("get    ok");

  const listed = await store.list();
  if (!listed.some((entry) => entry.licenseId === licenseId && entry.captureId === captureId)) {
    throw new Error("capture missing from list()");
  }
  console.log("list   ok");

  await store.delete(licenseId, captureId);
  if (await store.get(licenseId, captureId, "clip.webm")) throw new Error("capture still present after delete");
  console.log("delete ok\n");
  console.log(`Evidence store "${store.kind}" is ready.`);
}

main().catch((error: unknown) => {
  console.error("\nDrive check failed:", error);
  process.exit(1);
});
