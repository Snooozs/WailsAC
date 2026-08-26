import { closeSync, openSync, readSync, statSync } from "node:fs";

/**
 * Follows CitizenFX.log.
 *
 * This is the half of the MCP that needs no in-game resource: FiveM writes resource start
 * failures, Lua errors and every `print` from client scripts here, which covers most of what the
 * Auto Clientloader checklist wants to observe.
 */

const DEFAULT_INTERVAL_MS = 250;
const DEFAULT_MAX_LINES = 2000;
const READ_CHUNK = 256 * 1024;

export type LogTailOptions = {
  maxLines?: number;
  intervalMs?: number;
};

export class LogTail {
  private readonly maxLines: number;
  private readonly intervalMs: number;
  private readonly buffer: string[] = [];
  private offset = 0;
  private partial = "";
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly path: string, options: LogTailOptions = {}) {
    this.maxLines = options.maxLines ?? DEFAULT_MAX_LINES;
    this.intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS;
  }

  start(): void {
    if (this.timer) return;
    this.poll();
    this.timer = setInterval(() => this.poll(), this.intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
  }

  get following(): boolean {
    return this.timer !== null;
  }

  lines(count?: number): string[] {
    if (count === undefined) return [...this.buffer];
    return this.buffer.slice(Math.max(0, this.buffer.length - count));
  }

  find(pattern: RegExp, count?: number): string[] {
    const matches = this.buffer.filter((line) => pattern.test(line));
    if (count === undefined) return matches;
    return matches.slice(Math.max(0, matches.length - count));
  }

  private poll(): void {
    let size: number;
    try {
      size = statSync(this.path).size;
    } catch {
      // The log only exists once FiveM has been started at least once. Absence is normal.
      return;
    }
    // FiveM rewrites this file on launch, so a shrink means a new session, not a lost read.
    if (size < this.offset) {
      this.offset = 0;
      this.partial = "";
      this.buffer.length = 0;
    }
    if (size === this.offset) return;

    let handle: number | null = null;
    try {
      handle = openSync(this.path, "r");
      while (this.offset < size) {
        const length = Math.min(READ_CHUNK, size - this.offset);
        const chunk = Buffer.allocUnsafe(length);
        const read = readSync(handle, chunk, 0, length, this.offset);
        if (read <= 0) break;
        this.offset += read;
        this.ingest(chunk.subarray(0, read).toString("utf8"));
      }
    } catch {
      // A read that races the writer is retried on the next tick rather than logged.
    } finally {
      if (handle !== null) {
        try { closeSync(handle); } catch { /* already gone */ }
      }
    }
  }

  private ingest(text: string): void {
    const combined = this.partial + text;
    const parts = combined.split(/\r?\n/);
    this.partial = parts.pop() ?? "";
    for (const line of parts) {
      this.buffer.push(line);
    }
    if (this.buffer.length > this.maxLines) {
      this.buffer.splice(0, this.buffer.length - this.maxLines);
    }
  }
}
