import { EVIDENCE_STORAGE_DIR, EvidencePendingUploader, getEvidenceStore } from "../src/evidence-store/index.js";

/**
 * Moves evidence that predates the remote backend off the ingress host.
 *
 * Reuses the normal offload queue rather than a parallel code path, so a migrated capture goes
 * through exactly the same put/verify/delete sequence a fresh one does. Safe to re-run: a capture
 * already in the store is replaced in place, and only an acknowledged upload deletes local bytes.
 */

const MAX_PASSES = 5;

async function main(): Promise<void> {
  const store = getEvidenceStore();
  if (!store) {
    console.error("EVIDENCE_BACKEND is not set to a remote store - nothing to migrate to.");
    process.exit(1);
  }

  const uploader = new EvidencePendingUploader({
    baseDir: EVIDENCE_STORAGE_DIR,
    store,
    // The point of this run is to empty the directory, so nothing may be dropped for being too big.
    maxBytes: Number.MAX_SAFE_INTEGER,
    now: () => 0,
  });

  await uploader.scan();
  const total = uploader.pendingCount();
  console.log(`Found ${total} capture(s) under ${EVIDENCE_STORAGE_DIR}`);

  for (let pass = 1; pass <= MAX_PASSES && uploader.pendingCount() > 0; pass += 1) {
    await uploader.runOnce();
    console.log(`pass ${pass}: ${uploader.pendingCount()} capture(s) left`);
  }

  if (uploader.pendingCount() > 0) {
    console.error(`\n${uploader.pendingCount()} capture(s) could not be uploaded - they are untouched on disk.`);
    process.exit(1);
  }
  console.log(`\nMigrated ${total} capture(s).`);
}

main().catch((error: unknown) => {
  console.error("Migration failed:", error);
  process.exit(1);
});
