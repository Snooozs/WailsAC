import { describe, it, expect, vi } from "vitest";
import { mkdir, mkdtemp, rm, writeFile, readdir, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { EvidencePendingUploader } from "./pending.js";
import { EvidenceStoreError, type EvidenceStore, type EvidenceUploadFile } from "./types.js";

/**
 * The queue's contract in one line: a capture directory on local disk *is* the pending entry, and
 * it may only disappear once the store has taken the bytes.
 */

async function createCapture(baseDir: string, licenseId: string, captureId: string, files = ["clip.webm", "screenshot.webp", "manifest.json"]) {
  const directory = path.join(baseDir, licenseId, captureId);
  await mkdir(directory, { recursive: true });
  for (const name of files) await writeFile(path.join(directory, name), `${captureId}-${name}`);
  return directory;
}

function createStore(overrides: Partial<EvidenceStore> = {}) {
  const puts: { licenseId: string; captureId: string; files: EvidenceUploadFile[] }[] = [];
  const store: EvidenceStore = {
    kind: "fake",
    put: vi.fn(async (licenseId: string, captureId: string, files: EvidenceUploadFile[]) => {
      puts.push({ licenseId, captureId, files });
    }),
    get: vi.fn(async () => null),
    delete: vi.fn(async () => undefined),
    list: vi.fn(async () => []),
    ...overrides,
  };
  return { store, puts };
}

const silent = { warn: vi.fn(), error: vi.fn(), info: vi.fn() };

async function withBaseDir(run: (baseDir: string) => Promise<void>): Promise<void> {
  const baseDir = await mkdtemp(path.join(tmpdir(), "wails-evidence-"));
  try {
    await run(baseDir);
  } finally {
    await rm(baseDir, { recursive: true, force: true });
  }
}

describe("EvidencePendingUploader", () => {
  it("hands a committed capture to the store and frees the local copy", async () => {
    await withBaseDir(async (baseDir) => {
      await createCapture(baseDir, "license1", "1-2-3");
      const { store, puts } = createStore();
      const uploader = new EvidencePendingUploader({ baseDir, store, maxBytes: 1_000_000, logger: silent });

      uploader.enqueue("license1", "1-2-3");
      await uploader.runOnce();

      expect(puts).toHaveLength(1);
      expect(puts[0]!.files.map((file) => file.name).sort()).toEqual(["clip.webm", "manifest.json", "screenshot.webp"]);
      expect(puts[0]!.files.find((file) => file.name === "clip.webm")?.body.toString()).toBe("1-2-3-clip.webm");
      expect(await readdir(path.join(baseDir, "license1"))).toEqual([]);
      expect(uploader.pendingCount()).toBe(0);
    });
  });

  it("keeps the local copy when the store fails and retries only after the backoff", async () => {
    await withBaseDir(async (baseDir) => {
      await createCapture(baseDir, "license1", "1-2-3");
      let clock = 1_000_000;
      const put = vi.fn()
        .mockRejectedValueOnce(new EvidenceStoreError("drive_request_failed:503", 503, true))
        .mockResolvedValueOnce(undefined);
      const { store } = createStore({ put });
      const uploader = new EvidencePendingUploader({
        baseDir, store, maxBytes: 1_000_000, logger: silent, now: () => clock,
      });

      uploader.enqueue("license1", "1-2-3");
      await uploader.runOnce();
      expect(put).toHaveBeenCalledTimes(1);
      expect(await readdir(path.join(baseDir, "license1"))).toEqual(["1-2-3"]);

      await uploader.runOnce();
      expect(put).toHaveBeenCalledTimes(1); // still inside the backoff window

      clock += 60_000;
      await uploader.runOnce();
      expect(put).toHaveBeenCalledTimes(2);
      expect(await readdir(path.join(baseDir, "license1"))).toEqual([]);
    });
  });

  it("never uploads a capture that is missing a file", async () => {
    await withBaseDir(async (baseDir) => {
      await createCapture(baseDir, "license1", "1-2-3", ["clip.webm", "manifest.json"]);
      const { store, puts } = createStore();
      const uploader = new EvidencePendingUploader({ baseDir, store, maxBytes: 1_000_000, logger: silent });

      uploader.enqueue("license1", "1-2-3");
      await uploader.runOnce();

      expect(puts).toHaveLength(0);
      expect(uploader.pendingCount()).toBe(0);
    });
  });

  it("recovers a backlog left behind by a restart", async () => {
    await withBaseDir(async (baseDir) => {
      await createCapture(baseDir, "license1", "1-2-3");
      await createCapture(baseDir, "license2", "4-5-6");
      await mkdir(path.join(baseDir, "license1", "not-a-capture"), { recursive: true });
      const { store, puts } = createStore();
      const uploader = new EvidencePendingUploader({ baseDir, store, maxBytes: 1_000_000, logger: silent });

      await uploader.scan();
      await uploader.runOnce();

      expect(puts.map((entry) => `${entry.licenseId}:${entry.captureId}`).sort())
        .toEqual(["license1:1-2-3", "license2:4-5-6"]);
    });
  });

  it("drops the oldest waiting capture once the backlog exceeds its budget", async () => {
    await withBaseDir(async (baseDir) => {
      const oldest = await createCapture(baseDir, "license1", "1-2-3");
      const newest = await createCapture(baseDir, "license1", "4-5-6");
      const old = new Date(Date.now() - 3_600_000);
      for (const name of ["clip.webm", "screenshot.webp", "manifest.json"]) {
        await utimes(path.join(oldest, name), old, old);
      }
      const { store } = createStore({ put: vi.fn().mockRejectedValue(new EvidenceStoreError("offline", 503, true)) });
      const logger = { warn: vi.fn(), error: vi.fn(), info: vi.fn() };
      const uploader = new EvidencePendingUploader({ baseDir, store, maxBytes: 60, logger });

      await uploader.scan();
      await uploader.runOnce();

      expect(await readdir(path.join(baseDir, "license1"))).toEqual([path.basename(newest)]);
      expect(logger.error.mock.calls.some(([message]) => String(message).includes("dropping unuploaded capture"))).toBe(true);
    });
  });
});
