import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PlayerScreenshot, stampFor } from "@/components/player-screenshot";
import {
  SCREENSHOT_INTERVAL_MS,
  SCREENSHOT_MAX_AGE_MS,
  SCREENSHOT_MIN_VERSION,
  screenshotKey,
  supportsScreenshots,
  type ScreenshotStamp,
} from "@/lib/types";

const BOOT = "b".repeat(64);
const NOW = 1_800_000_000_000;

function stamp(overrides: Partial<ScreenshotStamp> = {}): ScreenshotStamp {
  return { serverId: 7, connectionEpoch: 3, resourceBootId: BOOT, at: NOW - 4_000, bytes: 20_000, ...overrides };
}

describe("stampFor", () => {
  const player = { id: 7, connectionEpoch: 3, resourceBootId: BOOT };

  it("finds the picture of exactly this connection", () => {
    const mine = stamp();
    expect(stampFor([stamp({ serverId: 8 }), mine], player)).toBe(mine);
  });

  it("never hands a reused server id the earlier player's picture", () => {
    expect(stampFor([stamp({ connectionEpoch: 2 })], player)).toBeUndefined();
    expect(stampFor([stamp({ resourceBootId: "c".repeat(64) })], player)).toBeUndefined();
  });

  it("copes with a roster that has no stamps yet", () => {
    expect(stampFor(undefined, player)).toBeUndefined();
    expect(stampFor([], player)).toBeUndefined();
  });

  it("keys a stamp by server id, epoch and boot id", () => {
    expect(screenshotKey(stamp())).toBe(`7:3:${BOOT}`);
  });
});

describe("supportsScreenshots", () => {
  it("is true from the first version that sends them", () => {
    expect(supportsScreenshots(SCREENSHOT_MIN_VERSION)).toBe(true);
    expect(supportsScreenshots("9.0.0")).toBe(true);
  });

  it("is false for older, missing or unknown versions, so no lease is ever sent to them", () => {
    expect(supportsScreenshots("0.0.1")).toBe(false);
    expect(supportsScreenshots(undefined)).toBe(false);
    expect(supportsScreenshots(null)).toBe(false);
    expect(supportsScreenshots("")).toBe(false);
  });
});

describe("PlayerScreenshot", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("says why there is no picture on a server that is too old", () => {
    render(<PlayerScreenshot licenseId="lic-1" stamp={undefined} supported={false} />);
    expect(screen.getByText("Screenshots need a newer Wails version")).toBeTruthy();
  });

  it("waits for the next picture on a server that sends them", () => {
    render(<PlayerScreenshot licenseId="lic-1" stamp={undefined} supported />);
    expect(screen.getByText("Waiting for the next screenshot")).toBeTruthy();
  });

  it("falls back to the placeholder once a picture is too old to trust", () => {
    render(
      <PlayerScreenshot licenseId="lic-1" stamp={stamp({ at: NOW - SCREENSHOT_MAX_AGE_MS - 1_000 })} supported />
    );
    expect(screen.getByText("Waiting for the next screenshot")).toBeTruthy();
  });

  it("shows how old the picture is", () => {
    const { container } = render(<PlayerScreenshot licenseId="lic-1" stamp={stamp()} supported />);
    expect(screen.getByText("4 s ago")).toBeTruthy();
    expect(SCREENSHOT_INTERVAL_MS).toBeGreaterThan(4_000);
    expect(container.querySelector("img")).toBeNull();
  });
});
