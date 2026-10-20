import { describe, expect, it } from "vitest";
import { BAN_SNAPSHOT_WIRE_LIMITS, utf8ByteLength } from "@wails/types";
import { toBanSnapshotEntry, wireAppealUrl } from "./ban-snapshot.js";

const identifier = (value: string, type = "OTHER") => ({ type, value });

function ban(overrides: Partial<Parameters<typeof toBanSnapshotEntry>[0]> = {}) {
  return {
    id: "ban-1",
    reason: "reason",
    detectionType: "SpeedHack",
    appealDiscordUrl: null,
    player: { playerLicense: "license:abc" },
    identifiers: [identifier("steam:1", "STEAM")],
    identifierAliases: [],
    ...overrides,
  };
}

describe("toBanSnapshotEntry", () => {
  it("passes a normal ban through unchanged", () => {
    expect(toBanSnapshotEntry(ban({ appealDiscordUrl: "https://discord.gg/x" }))).toEqual({
      id: "ban-1",
      playerLicense: "license:abc",
      identifiers: [identifier("steam:1", "STEAM")],
      reason: "reason",
      detectionType: "SpeedHack",
      appealDiscordUrl: "https://discord.gg/x",
    });
  });

  it("caps identifiers at the count the resource accepts, ban identifiers first", () => {
    const own = Array.from({ length: 64 }, (_, index) => identifier(`own:${index}`));
    const aliases = Array.from({ length: 300 }, (_, index) => identifier(`alias:${index}`));
    const entry = toBanSnapshotEntry(ban({ identifiers: own, identifierAliases: aliases }));
    expect(entry.identifiers).toHaveLength(BAN_SNAPSHOT_WIRE_LIMITS.identifiersPerBan);
    expect(entry.identifiers.slice(0, 64)).toEqual(own);
    expect(entry.identifiers[64]).toEqual(identifier("alias:0"));
  });

  it("counts an identifier shared by the ban and an alias once", () => {
    const entry = toBanSnapshotEntry(ban({
      identifiers: [identifier("a")],
      identifierAliases: [identifier("a"), identifier("b")],
    }));
    expect(entry.identifiers).toEqual([identifier("a"), identifier("b")]);
  });

  it("drops identifiers longer than the resource accepts in bytes, not characters", () => {
    const fitsAsCharacters = "я".repeat(300);
    expect(fitsAsCharacters.length).toBeLessThanOrEqual(512);
    expect(utf8ByteLength(fitsAsCharacters)).toBeGreaterThan(512);
    const entry = toBanSnapshotEntry(ban({
      identifiers: [identifier("ok"), identifier(fitsAsCharacters), identifier("x", "T".repeat(40))],
    }));
    expect(entry.identifiers).toEqual([identifier("ok")]);
  });

  it("shortens detectionType and playerLicense on a code point boundary", () => {
    const entry = toBanSnapshotEntry(ban({
      detectionType: "🙂".repeat(30),
      player: { playerLicense: "Ж".repeat(400) },
    }));
    expect(utf8ByteLength(entry.detectionType)).toBeLessThanOrEqual(BAN_SNAPSHOT_WIRE_LIMITS.detectionTypeBytes);
    expect(entry.detectionType).toBe("🙂".repeat(16));
    expect(utf8ByteLength(entry.playerLicense)).toBeLessThanOrEqual(BAN_SNAPSHOT_WIRE_LIMITS.playerLicenseBytes);
    expect(entry.playerLicense).toBe("Ж".repeat(256));
  });
});

describe("wireAppealUrl", () => {
  it("keeps a short URL and drops one the resource would not acknowledge", () => {
    expect(wireAppealUrl("https://discord.gg/abc")).toBe("https://discord.gg/abc");
    expect(wireAppealUrl(null)).toBeNull();
    expect(wireAppealUrl(`https://discord.gg/${"a".repeat(2100)}`)).toBeNull();
    expect(wireAppealUrl(`https://discord.gg/${"я".repeat(1100)}`)).toBeNull();
  });
});
