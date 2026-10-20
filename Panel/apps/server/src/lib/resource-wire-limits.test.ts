import { describe, expect, it } from "vitest";
import {
  BYPASS_GROUP_LIMITS,
  defaultLegacyDetectionPolicy,
  fitsUtf8Bytes,
  isLegacyDetectionPolicy,
  legacyDetectionPolicyByteViolations,
  toLegacyDetectionPolicy,
  toLicensePolicySnapshot,
  toRuntimeLicenseSettings,
  truncateUtf8Bytes,
  utf8ByteLength,
  type LegacyDetectionPolicy,
} from "@wails/types";

const bytes = (value: string) => Buffer.byteLength(value, "utf8");

/** Text whose character count and byte count differ: Cyrillic 2, CJK 3, emoji 4 bytes. */
const SAMPLES = {
  ascii: "a",
  cyrillic: "я",
  chinese: "漢",
  emoji: "🙂",
  mixed: "aя漢🙂",
} as const;

function isWellFormed(value: string): boolean {
  return Buffer.from(value, "utf8").toString("utf8") === value;
}

/** The limits of WailsSessionSecurityPrivate.validateRuntimeSettings, which measures with Lua's `#`. */
function runtimeSettingsViolations(settings: ReturnType<typeof toRuntimeLicenseSettings>): string[] {
  const out: string[] = [];
  if (bytes(settings.BanMessage) < 1 || bytes(settings.BanMessage) > 512) out.push("BanMessage");
  if (bytes(settings.CommandPrefix) < 1 || bytes(settings.CommandPrefix) > 16) out.push("CommandPrefix");
  const list = (name: string, entries: string[] | undefined, maxEntries: number, maxBytes: number) => {
    if (!entries) return;
    if (entries.length > maxEntries) out.push(`${name}.count`);
    if (entries.some((entry) => bytes(entry) < 1 || bytes(entry) > maxBytes)) out.push(`${name}.entry`);
  };
  list("IgnoredScripts", settings.IgnoredScripts, 256, 128);
  list("ClientLoaderBlacklist", settings.ClientLoaderBlacklist, 256, 128);
  const groups = settings.BypassGroups ?? [];
  if (groups.length > 32) out.push("BypassGroups.count");
  for (const group of groups) {
    if (bytes(group.name) < 1 || bytes(group.name) > 64) out.push("BypassGroups.name");
    list("identifiers", group.identifiers, 512, 128);
    list("aceObjects", group.aceObjects, 16, 128);
    list("detections", group.detections, 128, 128);
  }
  return out;
}

/** validateLegacyDetectionPolicy: strings up to 256 bytes, list entries 1..128 bytes. */
function legacyPolicyViolations(policy: LegacyDetectionPolicy): string[] {
  const out: string[] = [];
  for (const [key, value] of Object.entries(policy)) {
    if (typeof value === "string" && bytes(value) > 256) out.push(key);
    if (Array.isArray(value)) {
      if (value.length > 512) out.push(`${key}.count`);
      for (const entry of value) {
        if (typeof entry === "string" && (bytes(entry) < 1 || bytes(entry) > 128)) out.push(`${key}.entry`);
      }
    }
  }
  return out;
}

describe("UTF-8 helpers", () => {
  it("count bytes like Lua's # does, one by one per encoding width", () => {
    expect(utf8ByteLength("")).toBe(0);
    expect(utf8ByteLength("abc")).toBe(3);
    expect(utf8ByteLength("я")).toBe(2);
    expect(utf8ByteLength("漢")).toBe(3);
    expect(utf8ByteLength("🙂")).toBe(4);
    expect(utf8ByteLength("aя漢🙂")).toBe(1 + 2 + 3 + 4);
    expect(utf8ByteLength("\ud800")).toBe(bytes("\ud800"));
    expect(utf8ByteLength("x\udc00y")).toBe(bytes("x\udc00y"));
  });

  it("agree with Buffer.byteLength over generated mixed text", () => {
    const alphabet = ["a", "я", "漢", "🙂", "é", "́", "‍", "👨‍👩‍👧"];
    let seed = 12345;
    const next = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff);
    for (let round = 0; round < 300; round += 1) {
      let value = "";
      for (let index = 0; index < next() % 40; index += 1) value += alphabet[next() % alphabet.length];
      expect(utf8ByteLength(value)).toBe(bytes(value));
      const limit = next() % 60;
      expect(fitsUtf8Bytes(value, limit)).toBe(bytes(value) <= limit);
    }
  });

  it("truncate on a code point boundary, never inside a character or a surrogate pair", () => {
    expect(truncateUtf8Bytes("abc", 10)).toBe("abc");
    expect(truncateUtf8Bytes("abc", 2)).toBe("ab");
    expect(truncateUtf8Bytes("я".repeat(5), 5)).toBe("яя");
    expect(truncateUtf8Bytes("漢".repeat(5), 8)).toBe("漢漢");
    expect(truncateUtf8Bytes("🙂".repeat(5), 11)).toBe("🙂🙂");
    expect(truncateUtf8Bytes("🙂", 3)).toBe("");
    expect(truncateUtf8Bytes("a🙂", 4)).toBe("a");
    expect(truncateUtf8Bytes("abc", 0)).toBe("");
    for (let limit = 0; limit <= 40; limit += 1) {
      const result = truncateUtf8Bytes("aя漢🙂".repeat(8), limit);
      expect(bytes(result)).toBeLessThanOrEqual(limit);
      expect(isWellFormed(result)).toBe(true);
      expect(bytes(truncateUtf8Bytes("aя漢🙂".repeat(8), limit + 1))).toBeGreaterThanOrEqual(bytes(result));
    }
  });
});

describe("runtime settings stay inside the resource's byte limits", () => {
  it.each(Object.entries(SAMPLES))("BanMessage of %s text is cut at 512 bytes", (_name, unit) => {
    const settings = toRuntimeLicenseSettings({ BanMessage: unit.repeat(900) });
    expect(bytes(settings.BanMessage)).toBeLessThanOrEqual(512);
    expect(bytes(settings.BanMessage)).toBeGreaterThan(512 - 8);
    expect(isWellFormed(settings.BanMessage)).toBe(true);
    expect(runtimeSettingsViolations(settings)).toEqual([]);
  });

  it("keeps a message that fits in bytes untouched and never ends up empty", () => {
    expect(toRuntimeLicenseSettings({ BanMessage: "я".repeat(256) }).BanMessage).toBe("я".repeat(256));
    expect(toRuntimeLicenseSettings({ BanMessage: "я".repeat(257) }).BanMessage).toBe("я".repeat(256));
    expect(toRuntimeLicenseSettings({ BanMessage: "漢".repeat(171) }).BanMessage).toBe("漢".repeat(170));
    expect(toRuntimeLicenseSettings({ BanMessage: "🙂".repeat(129) }).BanMessage).toBe("🙂".repeat(128));
    expect(toRuntimeLicenseSettings({ BanMessage: "   " }).BanMessage).toBe("You have been banned from this server.");
  });

  it("cuts CommandPrefix at 16 bytes", () => {
    expect(toRuntimeLicenseSettings({ CommandPrefix: "я".repeat(12) }).CommandPrefix).toBe("я".repeat(8));
    expect(toRuntimeLicenseSettings({ CommandPrefix: "🙂".repeat(5) }).CommandPrefix).toBe("🙂".repeat(4));
    expect(toRuntimeLicenseSettings({ CommandPrefix: "漢".repeat(6) }).CommandPrefix).toBe("漢".repeat(5));
    expect(toRuntimeLicenseSettings({ CommandPrefix: "!" }).CommandPrefix).toBe("!");
  });

  it("drops script list entries over 128 bytes instead of shortening them", () => {
    const settings = toRuntimeLicenseSettings({
      IgnoredScripts: [
        "ok", "я".repeat(64), "я".repeat(65), "漢".repeat(42), "漢".repeat(43),
        "🙂".repeat(32), "🙂".repeat(33), "   ", 5,
      ],
      ClientLoaderBlacklist: ["я".repeat(65), "keep"],
    });
    expect(settings.IgnoredScripts).toEqual(["ok", "я".repeat(64), "漢".repeat(42), "🙂".repeat(32)]);
    expect(settings.ClientLoaderBlacklist).toEqual(["keep"]);
    expect(runtimeSettingsViolations(settings)).toEqual([]);
  });

  it("caps script lists at 256 entries", () => {
    const entries = Array.from({ length: 400 }, (_, index) => `resource_${index}`);
    expect(toRuntimeLicenseSettings({ IgnoredScripts: entries }).IgnoredScripts).toHaveLength(256);
  });

  it("shortens bypass group names on a code point boundary and drops long entries", () => {
    const group = {
      name: "я".repeat(40),
      enabled: true,
      allDetections: false,
      identifiers: ["license:ok", `discord:${"я".repeat(60)}`, `discord:${"я".repeat(61)}`],
      aceObjects: ["漢".repeat(43), "漢".repeat(42)],
      detections: ["NoClip"],
    };
    const [first] = toRuntimeLicenseSettings({ BypassGroups: [group] }).BypassGroups ?? [];
    expect(first).toBeDefined();
    expect(first!.name).toBe("я".repeat(32));
    expect(first!.identifiers).toEqual(["license:ok", `discord:${"я".repeat(60)}`]);
    expect(first!.aceObjects).toEqual(["漢".repeat(42)]);
    expect(BYPASS_GROUP_LIMITS.nameLength).toBe(64);
  });

  it("keeps a bypass group name that is only whitespace after the cut from becoming empty", () => {
    const [first] = toRuntimeLicenseSettings({
      BypassGroups: [{ name: `${"x".repeat(63)}🙂`, enabled: true, allDetections: true, identifiers: [], aceObjects: [], detections: [] }],
    }).BypassGroups ?? [];
    expect(first!.name).toBe("x".repeat(63));
    const [unnamed] = toRuntimeLicenseSettings({
      BypassGroups: [{ name: "  ", enabled: true, allDetections: true, identifiers: [], aceObjects: [], detections: [] }],
    }).BypassGroups ?? [];
    expect(unnamed!.name).toBe("Unnamed group");
  });

  it("satisfies every Lua byte limit for hostile input of every script", () => {
    const hostile = (unit: string, count: number) => unit.repeat(count);
    for (const unit of Object.values(SAMPLES)) {
      for (const count of [1, 15, 16, 17, 31, 32, 33, 63, 64, 65, 127, 128, 129, 255, 256, 257, 511, 512, 513, 2000]) {
        const settings = toRuntimeLicenseSettings({
          BanMessage: hostile(unit, count),
          CommandPrefix: hostile(unit, count),
          IgnoredScripts: [hostile(unit, count), "keep"],
          ClientLoaderBlacklist: [hostile(unit, count), "keep"],
          BypassGroups: [{
            name: hostile(unit, count),
            enabled: true,
            allDetections: false,
            identifiers: [hostile(unit, count), "license:x"],
            aceObjects: [hostile(unit, count)],
            detections: [hostile(unit, count), "NoClip"],
          }],
        });
        expect(runtimeSettingsViolations(settings), `${unit} x ${count}`).toEqual([]);
      }
    }
  });
});

describe("legacy detection policy stays inside the resource's byte limits", () => {
  it("rejects an overlong string or list entry when saving, and names the field", () => {
    const policy = defaultLegacyDetectionPolicy();
    policy.IgnoredEvents = ["я".repeat(65)];
    policy.ClientReviveEvent = "я".repeat(129);
    expect(isLegacyDetectionPolicy(policy)).toBe(false);
    expect(isLegacyDetectionPolicy(policy, { wireBytes: false })).toBe(true);
    expect(legacyDetectionPolicyByteViolations(policy).sort()).toEqual(["ClientReviveEvent", "IgnoredEvents"]);
    policy.IgnoredEvents = ["я".repeat(64)];
    policy.ClientReviveEvent = "я".repeat(128);
    expect(isLegacyDetectionPolicy(policy)).toBe(true);
    expect(legacyDetectionPolicyByteViolations(policy)).toEqual([]);
  });

  it("drops overlong stored entries and restores the default for an overlong string", () => {
    const stored = defaultLegacyDetectionPolicy();
    stored.IgnoredEvents = ["keep:event", "я".repeat(65), "漢".repeat(43)];
    stored.IgnoredExecutionPatterns = ["🙂".repeat(33)];
    stored.BlackListedVehicles = ["adder", "я".repeat(70)];
    stored.ClientReviveEvent = "漢".repeat(86);
    const policy = toLegacyDetectionPolicy({ LegacyDetectionPolicy: stored });
    expect(policy.IgnoredEvents).toEqual(["keep:event"]);
    expect(policy.IgnoredExecutionPatterns).toEqual([]);
    expect(policy.BlackListedVehicles).toEqual(["adder"]);
    expect(policy.ClientReviveEvent).toBe(defaultLegacyDetectionPolicy().ClientReviveEvent);
    expect(legacyPolicyViolations(policy)).toEqual([]);
  });

  it("does not fall back to the default policy because of one overlong entry", () => {
    const stored = defaultLegacyDetectionPolicy();
    stored.WhiteListedPeds = ["a_m_y_skater_01", "я".repeat(70)];
    expect(toLegacyDetectionPolicy({ LegacyDetectionPolicy: stored }).WhiteListedPeds).toEqual(["a_m_y_skater_01"]);
  });
});

describe("policy snapshot", () => {
  const license = (settings: unknown, configuration: Record<string, boolean> = {}) => ({
    policyRevision: 5,
    configuration,
    settings,
    gameplayProofEnabled: true,
  });

  it("is fully valid for the resource when every free-text field is hostile", () => {
    const stored = defaultLegacyDetectionPolicy();
    stored.IgnoredEvents = ["я".repeat(70), "ok:event"];
    stored.AddonWeapons = ["漢".repeat(50)];
    stored.ClientReviveEvent = "🙂".repeat(80);
    const snapshot = toLicensePolicySnapshot(license({
      BanMessage: "漢".repeat(400),
      CommandPrefix: "🙂".repeat(30),
      IgnoredScripts: ["я".repeat(80)],
      BypassGroups: [{
        name: "🙂".repeat(40),
        enabled: true,
        allDetections: true,
        identifiers: ["я".repeat(70), "license:1"],
        aceObjects: [],
        detections: [],
      }],
      LegacyDetectionPolicy: stored,
    }), "0.4.30");
    expect(runtimeSettingsViolations(snapshot.runtimeSettings)).toEqual([]);
    expect(legacyPolicyViolations(snapshot.legacyDetectionPolicy)).toEqual([]);
    expect(snapshot.legacyDetectionPolicy.IgnoredEvents).toEqual(["ok:event"]);
    expect(JSON.parse(JSON.stringify(snapshot))).toEqual(snapshot);
  });

  it("turns a list-dependent detection off when dropping entries emptied its list", () => {
    const stored = defaultLegacyDetectionPolicy();
    stored.WhiteListedVehicles = ["я".repeat(70)];
    const snapshot = toLicensePolicySnapshot(
      license({ LegacyDetectionPolicy: stored }, { VehicleWhitelist: true, VehicleBlacklist: true }),
      "0.4.30",
    );
    expect(snapshot.legacyDetectionPolicy.WhiteListedVehicles).toEqual([]);
    expect(snapshot.configuration.VehicleWhitelist).toBe(false);
    expect(snapshot.configuration.VehicleBlacklist).toBe(true);
  });
});
