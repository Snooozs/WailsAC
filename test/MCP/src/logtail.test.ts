import { describe, it, expect, afterEach } from "vitest";
import { mkdtempSync, writeFileSync, appendFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { LogTail } from "./logtail.js";

const dirs: string[] = [];
const tails: LogTail[] = [];
afterEach(() => {
  for (const tail of tails) tail.stop();
  tails.length = 0;
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

function fixture(contents: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), "wails-logtail-"));
  dirs.push(dir);
  const file = path.join(dir, "CitizenFX.log");
  writeFileSync(file, contents);
  return file;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 200));

describe("LogTail", () => {
  it("returns appended lines and keeps only the newest maxLines", async () => {
    const file = fixture("first\n");
    const tail = new LogTail(file, { maxLines: 2, intervalMs: 20 });
    tails.push(tail);
    tail.start();
    await settle();
    appendFileSync(file, "second\nthird\n");
    await settle();
    expect(tail.lines()).toEqual(["second", "third"]);
  });

  it("filters by pattern", async () => {
    const file = fixture("boring\nAuto Clientloader syntax error in client/main.lua\n");
    const tail = new LogTail(file, { intervalMs: 20 });
    tails.push(tail);
    tail.start();
    await settle();
    expect(tail.find(/Auto Clientloader/)).toHaveLength(1);
  });

  it("survives a missing file and picks it up once it appears", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "wails-logtail-"));
    dirs.push(dir);
    const file = path.join(dir, "CitizenFX.log");
    const tail = new LogTail(file, { intervalMs: 20 });
    tails.push(tail);
    tail.start();
    await settle();
    expect(tail.lines()).toEqual([]);
    writeFileSync(file, "late\n");
    await settle();
    expect(tail.lines()).toEqual(["late"]);
  });

  it("restarts from zero when the file is truncated, as FiveM does on launch", async () => {
    const file = fixture("old-session\n");
    const tail = new LogTail(file, { intervalMs: 20 });
    tails.push(tail);
    tail.start();
    await settle();
    writeFileSync(file, "new\n");
    await settle();
    expect(tail.lines()).toEqual(["new"]);
  });

  it("follows a resolver and switches to the next file when the game rotates it", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "wails-logtail-"));
    dirs.push(dir);
    const first = path.join(dir, "CitizenFX_log_2026-08-28T181613.log");
    const second = path.join(dir, "CitizenFX_log_2026-08-28T193740.log");
    writeFileSync(first, "old-session\n");
    let current = first;
    const tail = new LogTail(() => current, { intervalMs: 20 });
    tails.push(tail);
    tail.start();
    await settle();
    expect(tail.lines()).toEqual(["old-session"]);
    expect(tail.path).toBe(first);

    writeFileSync(second, "new-session\n");
    current = second;
    await settle();
    expect(tail.lines()).toEqual(["new-session"]);
    expect(tail.path).toBe(second);
  });

  it("waits without following anything while the resolver has no answer", async () => {
    const tail = new LogTail(() => null, { intervalMs: 20 });
    tails.push(tail);
    tail.start();
    await settle();
    expect(tail.path).toBeNull();
    expect(tail.lines()).toEqual([]);
  });
});
