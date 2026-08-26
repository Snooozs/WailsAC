import { readdir, readFile, rm, stat } from "node:fs/promises";
import path from "node:path";
import { EVIDENCE_CAPTURE_ID_REGEX, EVIDENCE_FILE_NAMES, type EvidenceFileName } from "@wails/types";
import { EvidenceStoreError, type EvidenceStore, type EvidenceUploadFile } from "./types.js";

/**
 * Hands finished captures to the remote store, in the background.
 *
 * There is deliberately no separate queue database: on a remote-backed deployment a capture
 * directory existing on local disk *is* the pending entry, and its absence is the acknowledgement
 * that the upload succeeded. That makes the queue survive a container restart for free (the
 * startup scan re-reads it), keeps a crash between "uploaded" and "queue updated" from losing
 * evidence, and means the durable local ban boundary the resource already relies on is unchanged.
 */

const DEFAULT_INTERVAL_MS = 15_000;
const BASE_BACKOFF_MS = 30_000;
const MAX_BACKOFF_MS = 15 * 60_000;
const LICENSE_ID = /^[A-Za-z0-9_-]+$/;

type QueueEntry = { licenseId: string; captureId: string; attempts: number; nextAttemptAt: number };

export type PendingUploaderOptions = {
  baseDir: string;
  store: EvidenceStore;
  maxBytes: number;
  intervalMs?: number;
  now?: () => number;
  logger?: Pick<typeof console, "warn" | "error" | "info">;
};

function backoffFor(attempts: number): number {
  return Math.min(BASE_BACKOFF_MS * 2 ** Math.max(0, attempts - 1), MAX_BACKOFF_MS);
}

export class EvidencePendingUploader {
  private readonly queue = new Map<string, QueueEntry>();
  private readonly now: () => number;
  private readonly logger: Pick<typeof console, "warn" | "error" | "info">;
  private timer: NodeJS.Timeout | null = null;
  private draining = false;

  constructor(private readonly options: PendingUploaderOptions) {
    this.now = options.now ?? Date.now;
    this.logger = options.logger ?? console;
  }

  private key(licenseId: string, captureId: string): string {
    return `${licenseId}:${captureId}`;
  }

  private captureDir(licenseId: string, captureId: string): string {
    return path.join(this.options.baseDir, licenseId, captureId);
  }

  enqueue(licenseId: string, captureId: string): void {
    const key = this.key(licenseId, captureId);
    if (this.queue.has(key)) return;
    this.queue.set(key, { licenseId, captureId, attempts: 0, nextAttemptAt: 0 });
  }

  pendingCount(): number {
    return this.queue.size;
  }

  /** Re-reads whatever is on disk. Runs at startup (restart recovery) and periodically, so a
   * capture whose enqueue call was lost to a crash is still picked up. */
  async scan(): Promise<void> {
    let licenses: string[];
    try {
      licenses = (await readdir(this.options.baseDir, { withFileTypes: true }))
        .filter((entry) => entry.isDirectory() && LICENSE_ID.test(entry.name))
        .map((entry) => entry.name);
    } catch {
      return;
    }
    for (const licenseId of licenses) {
      let captures: string[];
      try {
        captures = (await readdir(path.join(this.options.baseDir, licenseId), { withFileTypes: true }))
          .filter((entry) => entry.isDirectory() && EVIDENCE_CAPTURE_ID_REGEX.test(entry.name))
          .map((entry) => entry.name);
      } catch {
        continue;
      }
      for (const captureId of captures) this.enqueue(licenseId, captureId);
    }
  }

  private async readCapture(licenseId: string, captureId: string): Promise<EvidenceUploadFile[] | null> {
    const directory = this.captureDir(licenseId, captureId);
    const files: EvidenceUploadFile[] = [];
    for (const name of EVIDENCE_FILE_NAMES) {
      try {
        files.push({ name: name as EvidenceFileName, body: await readFile(path.join(directory, name)) });
      } catch {
        // A capture without all three files was never committed by handleEvidenceUpload's
        // rename - uploading a partial one would publish a manifest that promises a screenshot
        // the store does not have.
        return null;
      }
    }
    return files;
  }

  private async uploadOne(entry: QueueEntry): Promise<void> {
    const files = await this.readCapture(entry.licenseId, entry.captureId);
    if (!files) {
      this.queue.delete(this.key(entry.licenseId, entry.captureId));
      return;
    }
    await this.options.store.put(entry.licenseId, entry.captureId, files);
    // Only now is the local copy redundant. A crash between put and rm re-uploads on the next
    // scan, which the store makes idempotent by replacing the file in place.
    await rm(this.captureDir(entry.licenseId, entry.captureId), { recursive: true, force: true });
    this.queue.delete(this.key(entry.licenseId, entry.captureId));
  }

  async runOnce(): Promise<void> {
    if (this.draining) return;
    this.draining = true;
    try {
      const now = this.now();
      for (const entry of [...this.queue.values()]) {
        if (entry.nextAttemptAt > now) continue;
        try {
          await this.uploadOne(entry);
        } catch (error) {
          entry.attempts += 1;
          entry.nextAttemptAt = this.now() + backoffFor(entry.attempts);
          const permanent = error instanceof EvidenceStoreError && !error.retryable;
          this.logger.error(
            `Evidence offload failed for ${entry.licenseId}:${entry.captureId}`
            + ` (attempt ${entry.attempts}${permanent ? ", not retryable - check credentials/config" : ""})`,
            error,
          );
        }
      }
      await this.enforceCap();
    } finally {
      this.draining = false;
    }
  }

  /**
   * Bounds what a prolonged outage may cost on disk. Dropping the oldest waiting capture loses
   * evidence, so it is an error-level event, not routine housekeeping - but an ingress host that
   * runs out of disk stops accepting bans altogether, which is worse.
   */
  async enforceCap(): Promise<void> {
    const entries: { licenseId: string; captureId: string; bytes: number; mtimeMs: number }[] = [];
    for (const entry of this.queue.values()) {
      const directory = this.captureDir(entry.licenseId, entry.captureId);
      let bytes = 0;
      let mtimeMs = 0;
      try {
        for (const name of EVIDENCE_FILE_NAMES) {
          const stats = await stat(path.join(directory, name));
          bytes += stats.size;
          mtimeMs = Math.max(mtimeMs, stats.mtimeMs);
        }
      } catch {
        continue;
      }
      entries.push({ licenseId: entry.licenseId, captureId: entry.captureId, bytes, mtimeMs });
    }

    let total = entries.reduce((sum, entry) => sum + entry.bytes, 0);
    if (total <= this.options.maxBytes) return;
    entries.sort((a, b) => a.mtimeMs - b.mtimeMs);
    for (const entry of entries) {
      if (total <= this.options.maxBytes) break;
      this.logger.error(
        `Evidence offload backlog above ${this.options.maxBytes} bytes - dropping unuploaded capture`
        + ` ${entry.licenseId}:${entry.captureId} (${entry.bytes} bytes)`,
      );
      await rm(this.captureDir(entry.licenseId, entry.captureId), { recursive: true, force: true }).catch(() => undefined);
      this.queue.delete(this.key(entry.licenseId, entry.captureId));
      total -= entry.bytes;
    }
  }

  start(): void {
    if (this.timer) return;
    void this.scan().then(() => this.runOnce());
    this.timer = setInterval(() => {
      void this.scan().then(() => this.runOnce());
    }, this.options.intervalMs ?? DEFAULT_INTERVAL_MS);
    this.timer.unref();
  }

  stop(): void {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
  }
}
