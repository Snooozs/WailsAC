import { readFile, rm } from "node:fs/promises";
import path from "node:path";
import { EVIDENCE_CAPTURE_ID_REGEX, EVIDENCE_FILE_NAMES, type EvidenceFileName } from "@wails/types";
import { DriveEvidenceStore } from "./drive.js";
import { EvidencePendingUploader } from "./pending.js";
import type { EvidenceStore } from "./types.js";

export { EvidenceStoreError } from "./types.js";
export type { EvidenceStore, EvidenceUploadFile, StoredCapture } from "./types.js";
export { DriveEvidenceStore } from "./drive.js";
export { EvidencePendingUploader } from "./pending.js";

/**
 * Evidence storage wiring.
 *
 * `EVIDENCE_BACKEND=local` (the default, and what CI and `npm run dev` use) keeps the historical
 * behaviour byte for byte: captures live on the ingress host and are read straight back off it.
 * `EVIDENCE_BACKEND=drive` keeps the exact same local write path - it only adds a background
 * hand-off to Drive afterwards, and lets reads fall through to Drive once the local copy is gone.
 *
 * Nothing about the outside contract changes either way: `evidenceUrl` on a Ban stays a Panel URL
 * that serves the bytes through the authenticated proxy, so a storage location is never something
 * a browser, a Discord embed or a log line can see.
 */

const DEFAULT_PENDING_MAX_BYTES = 2 * 1024 * 1024 * 1024;
const LICENSE_ID = /^[A-Za-z0-9_-]+$/;
const EVIDENCE_FILES = new Set<string>(EVIDENCE_FILE_NAMES);

export const EVIDENCE_STORAGE_DIR = path.resolve(
  process.env.EVIDENCE_STORAGE_DIR ?? path.join(process.cwd(), "data", "evidence"),
);

export function evidenceCaptureDirectory(licenseId: string, captureId: string): string | null {
  if (!LICENSE_ID.test(licenseId) || !EVIDENCE_CAPTURE_ID_REGEX.test(captureId)) return null;
  return path.join(EVIDENCE_STORAGE_DIR, licenseId, captureId);
}

export function evidenceFilePath(licenseId: string, captureId: string, fileName: string): string | null {
  const directory = evidenceCaptureDirectory(licenseId, captureId);
  if (!directory || !EVIDENCE_FILES.has(fileName)) return null;
  return path.join(directory, fileName);
}

let store: EvidenceStore | null | undefined;
let uploader: EvidencePendingUploader | null | undefined;

function buildStore(): EvidenceStore | null {
  const backend = (process.env.EVIDENCE_BACKEND ?? "local").toLowerCase();
  if (backend === "local") return null;
  if (backend !== "drive") throw new Error(`unknown_evidence_backend:${backend}`);

  const clientId = process.env.GOOGLE_DRIVE_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_DRIVE_CLIENT_SECRET;
  const refreshToken = process.env.GOOGLE_DRIVE_REFRESH_TOKEN;
  // Fail loudly at startup rather than silently degrading to local-only storage: the whole point
  // of the drive backend is that the host disk is not expected to hold the backlog.
  if (!clientId || !clientSecret || !refreshToken) {
    throw new Error("evidence_drive_credentials_missing");
  }
  return new DriveEvidenceStore({
    clientId,
    clientSecret,
    refreshToken,
    rootFolderName: process.env.GOOGLE_DRIVE_ROOT_FOLDER ?? "WailsAC-Evidence",
  });
}

export function getEvidenceStore(): EvidenceStore | null {
  if (store === undefined) store = buildStore();
  return store;
}

export function getPendingUploader(): EvidencePendingUploader | null {
  if (uploader === undefined) {
    const active = getEvidenceStore();
    uploader = active
      ? new EvidencePendingUploader({
        baseDir: EVIDENCE_STORAGE_DIR,
        store: active,
        maxBytes: Number(process.env.EVIDENCE_PENDING_MAX_BYTES ?? DEFAULT_PENDING_MAX_BYTES),
      })
      : null;
  }
  return uploader;
}

/** Test seam - resets the memoised singletons so a suite can swap env or inject a fake store. */
export function resetEvidenceStoreForTests(next?: { store?: EvidenceStore | null; uploader?: EvidencePendingUploader | null }): void {
  store = next?.store;
  uploader = next?.uploader;
}

export function startEvidenceOffload(): void {
  const active = getPendingUploader();
  if (!active) return;
  console.log(`Evidence offload enabled (backend=${getEvidenceStore()?.kind})`);
  active.start();
}

/** Queues a committed capture for hand-off. A no-op on the local backend. */
export function offloadEvidenceCapture(licenseId: string, captureId: string): void {
  getPendingUploader()?.enqueue(licenseId, captureId);
}

export async function readEvidenceFile(
  licenseId: string,
  captureId: string,
  fileName: string,
): Promise<Buffer | null> {
  const filePath = evidenceFilePath(licenseId, captureId, fileName);
  if (!filePath) return null;
  try {
    return await readFile(filePath);
  } catch {
    // Falls through to the remote store: on a drive-backed host the local copy is deleted as soon
    // as the upload is acknowledged, so "not on disk" is the normal steady state, not an error.
    const active = getEvidenceStore();
    if (!active) return null;
    return active.get(licenseId, captureId, fileName as EvidenceFileName);
  }
}

export async function deleteEvidenceCapture(licenseId: string, captureId: string): Promise<boolean> {
  const directory = evidenceCaptureDirectory(licenseId, captureId);
  if (!directory) return false;
  await rm(directory, { recursive: true, force: true });
  const active = getEvidenceStore();
  if (active) await active.delete(licenseId, captureId);
  return true;
}
