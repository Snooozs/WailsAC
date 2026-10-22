import { describe, expect, it, vi } from "vitest";
import { lookupVpn } from "./vpn-check.js";

const answer = (status: number, body: string) =>
  vi.fn(async () => ({ status, text: async () => body }));

describe("lookupVpn", () => {
  it("reads the service's Y and N, and nothing else", async () => {
    expect(await lookupVpn("203.0.113.1", answer(200, "Y\n"))).toBe(true);
    expect(await lookupVpn("203.0.113.2", answer(200, " N "))).toBe(false);
    expect(await lookupVpn("203.0.113.3", answer(200, "maybe"))).toBeNull();
    expect(await lookupVpn("203.0.113.4", answer(200, ""))).toBeNull();
  });

  it("treats a non-200 answer and a failed request as unknown, never as a verdict", async () => {
    expect(await lookupVpn("203.0.113.5", answer(500, "Y"))).toBeNull();
    expect(await lookupVpn("203.0.113.6", answer(429, "N"))).toBeNull();
    expect(await lookupVpn("203.0.113.7", vi.fn(async () => { throw new Error("timeout"); }))).toBeNull();
  });

  it("asks for the address it was given and shares one request between concurrent callers", async () => {
    let release: (() => void) | undefined;
    const fetchImpl = vi.fn(async (_url: string) => {
      await new Promise<void>((resolve) => { release = resolve; });
      return { status: 200, text: async () => "Y" };
    });
    const first = lookupVpn("203.0.113.8", fetchImpl);
    const second = lookupVpn("203.0.113.8", fetchImpl);
    await new Promise((resolve) => setImmediate(resolve));
    release?.();

    expect(await first).toBe(true);
    expect(await second).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0]?.[0]).toBe("https://blackbox.ipinfo.app/lookup/203.0.113.8");
  });

  it("gives up on a lookup instead of queueing without bound when the service stalls", async () => {
    const releases: Array<() => void> = [];
    const stalled = vi.fn(async () => {
      await new Promise<void>((resolve) => releases.push(resolve));
      return { status: 200, text: async () => "N" };
    });
    // 6 run at once and 64 wait; everything past that is refused at once.
    const lookups = Array.from({ length: 80 }, (_, index) => lookupVpn(`198.51.100.${index}`, stalled));
    await new Promise((resolve) => setImmediate(resolve));
    const refused = await Promise.race([
      Promise.all(lookups.slice(70)),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 200)),
    ]);
    expect(refused).toEqual(Array(10).fill(null));

    for (let round = 0; round < 200; round += 1) {
      while (releases.length > 0) releases.shift()?.();
      await new Promise((resolve) => setImmediate(resolve));
    }
    await Promise.all(lookups);
  });
});
