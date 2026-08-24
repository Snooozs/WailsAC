import { describe, expect, it, vi } from "vitest";
import { formatDate, formatNumber, formatPlaytime, formatRelative, maskIdentifier } from "./format";

describe("formatDate", () => {
  it("formats a UTC ISO timestamp using the UTC timezone", () => {
    process.env.TZ = "UTC";
    expect(formatDate("2026-08-15T12:30:00.000Z")).toBe("Aug 15, 2026 12:30");
  });
});

describe("formatRelative", () => {
  it("renders a suffix relative to the current time", () => {
    vi.setSystemTime(new Date("2026-08-15T12:00:00.000Z"));
    expect(formatRelative("2026-08-15T11:00:00.000Z")).toMatch(/ago$/);
    vi.useRealTimers();
  });
});

describe("formatPlaytime", () => {
  it("renders minutes only when under an hour", () => {
    expect(formatPlaytime(0)).toBe("0m");
    expect(formatPlaytime(45)).toBe("45m");
  });

  it("renders hours and minutes once over an hour", () => {
    expect(formatPlaytime(60)).toBe("1h 0m");
    expect(formatPlaytime(125)).toBe("2h 5m");
  });
});

describe("formatNumber", () => {
  it("adds thousands separators", () => {
    expect(formatNumber(1234567)).toBe("1,234,567");
    expect(formatNumber(0)).toBe("0");
  });
});

describe("maskIdentifier", () => {
  it("keeps the prefix and redacts the middle of the value", () => {
    expect(maskIdentifier("license:abcdef1234567890")).toBe("license:abcdef…7890");
  });

  it("returns the input unchanged when there is no prefix separator", () => {
    expect(maskIdentifier("no-colon-here")).toBe("no-colon-here");
  });
});
