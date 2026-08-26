import type { EvidenceFileName } from "@wails/types";

export type EvidenceUploadFile = { name: EvidenceFileName; body: Buffer };

export type StoredCapture = { licenseId: string; captureId: string; createdAt: Date };

/**
 * The remote half of evidence storage.
 *
 * Local disk is not replaced by this - it stays the durable landing zone every upload is written
 * to first (see ./pending.ts). A store is what a finished capture is handed to afterwards,
 * asynchronously, so neither the ban nor the kick path ever waits on a third party.
 */
export interface EvidenceStore {
  readonly kind: string;
  /**
   * Writes one capture. Implementations MUST upload manifest.json last: there is no atomic
   * multi-file commit on a remote store, and treating a manifest-less capture as absent is what
   * makes an interrupted put invisible rather than half-valid. The local path gets the same
   * property for free from mkdtemp+rename.
   */
  put(licenseId: string, captureId: string, files: EvidenceUploadFile[]): Promise<void>;
  get(licenseId: string, captureId: string, fileName: EvidenceFileName): Promise<Buffer | null>;
  delete(licenseId: string, captureId: string): Promise<void>;
  /** Every capture the store holds - drives the orphan sweep in maintenance.ts. */
  list(): Promise<StoredCapture[]>;
}

export class EvidenceStoreError extends Error {
  constructor(message: string, readonly status?: number, readonly retryable = true) {
    super(message);
    this.name = "EvidenceStoreError";
  }
}
