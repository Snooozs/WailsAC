import { describe, expect, it } from "vitest";
import {
  ADMIN_CUSTOMER_DEFAULT_LIMIT,
  ADMIN_CUSTOMER_MAX_LIMIT,
  ADMIN_CUSTOMER_QUERY_MAX_LENGTH,
  discordBadgesFromFlags,
  discordColorHex,
  discordSnowflakeTime,
  isDiscordId,
} from "@wails/types";
import {
  describeAuditEvent,
  findCustomerMatch,
  normalizeCustomerQuery,
  parseCustomerFilter,
  parseCustomerLimit,
  type CustomerMatchCandidate,
} from "./admin-customers.js";

const candidate: CustomerMatchCandidate = {
  discordId: "1263091979307454496",
  username: "Alpha",
  email: "alpha@example.test",
  servers: [{ serverName: "Alpha Roleplay", licenseKey: "KEY-ONE-TWO", serverIp: "203.0.113.7" }],
  ips: ["198.51.100.20"],
};

describe("customer search input", () => {
  it("trims the query and caps its length", () => {
    expect(normalizeCustomerQuery("  alpha  ")).toBe("alpha");
    expect(normalizeCustomerQuery("x".repeat(ADMIN_CUSTOMER_QUERY_MAX_LENGTH + 50))).toHaveLength(ADMIN_CUSTOMER_QUERY_MAX_LENGTH);
  });

  it("ignores anything that is not a string", () => {
    expect(normalizeCustomerQuery(undefined)).toBe("");
    expect(normalizeCustomerQuery(["a", "b"])).toBe("");
    expect(normalizeCustomerQuery({ q: "a" })).toBe("");
  });

  it("only accepts the known filters", () => {
    expect(parseCustomerFilter("suspended")).toBe("suspended");
    expect(parseCustomerFilter("expiring")).toBe("expiring");
    expect(parseCustomerFilter("everything")).toBe("all");
    expect(parseCustomerFilter(undefined)).toBe("all");
  });

  it("keeps the limit inside the allowed range", () => {
    expect(parseCustomerLimit(undefined)).toBe(ADMIN_CUSTOMER_DEFAULT_LIMIT);
    expect(parseCustomerLimit("abc")).toBe(ADMIN_CUSTOMER_DEFAULT_LIMIT);
    expect(parseCustomerLimit("0")).toBe(ADMIN_CUSTOMER_DEFAULT_LIMIT);
    expect(parseCustomerLimit("-5")).toBe(ADMIN_CUSTOMER_DEFAULT_LIMIT);
    expect(parseCustomerLimit("25")).toBe(25);
    expect(parseCustomerLimit("25.9")).toBe(25);
    expect(parseCustomerLimit("100000")).toBe(ADMIN_CUSTOMER_MAX_LIMIT);
  });
});

describe("customer search matching", () => {
  it("reports no match without search text", () => {
    expect(findCustomerMatch("", candidate)).toBeNull();
    expect(findCustomerMatch("   ", candidate)).toBeNull();
  });

  it("names the field that matched and the value", () => {
    expect(findCustomerMatch("12630919", candidate)).toEqual({ field: "Discord ID", value: "1263091979307454496" });
    expect(findCustomerMatch("alpha@", candidate)).toEqual({ field: "Email", value: "alpha@example.test" });
    expect(findCustomerMatch("roleplay", candidate)).toEqual({ field: "Server name", value: "Alpha Roleplay" });
    expect(findCustomerMatch("key-one", candidate)).toEqual({ field: "License key", value: "KEY-ONE-TWO" });
    expect(findCustomerMatch("203.0.113", candidate)).toEqual({ field: "Server IP", value: "203.0.113.7" });
    expect(findCustomerMatch("198.51.100", candidate)).toEqual({ field: "Customer IP", value: "198.51.100.20" });
  });

  it("prefers the earlier field when several match", () => {
    expect(findCustomerMatch("alpha", candidate)).toEqual({ field: "Username", value: "Alpha" });
  });

  it("returns null when nothing contains the text", () => {
    expect(findCustomerMatch("zzz", candidate)).toBeNull();
  });

  it("copes with a customer without Discord, servers or IPs", () => {
    const bare: CustomerMatchCandidate = { discordId: null, username: "bare", email: "bare@example.test", servers: [], ips: [] };
    expect(findCustomerMatch("bare", bare)).toEqual({ field: "Username", value: "bare" });
    expect(findCustomerMatch("1.2.3", bare)).toBeNull();
  });
});

describe("activity text", () => {
  const event = (action: string, metadata: unknown = {}) => ({ action, metadata });

  it("describes the admin actions the Find customer page can trigger", () => {
    expect(describeAuditEvent(event("POST /api/admin/users/cabc123/toggle-ban"))).toBe("Account suspension toggled");
    expect(describeAuditEvent(event("POST /api/admin/licenses/cabc123/reset-ip"))).toBe("Server IP reset");
    expect(describeAuditEvent(event("DELETE /api/admin/licenses/cabc123"))).toBe("Server deleted");
    expect(describeAuditEvent(event("DELETE /api/admin/users/cabc123"))).toBe("Account deleted");
  });

  it("names the suspension reason and the duration change from the stored body", () => {
    expect(describeAuditEvent(event("POST /api/admin/licenses/x/toggle-ban", { body: { banReason: "Chargeback" } })))
      .toBe("Server suspension toggled: Chargeback");
    expect(describeAuditEvent(event("POST /api/admin/licenses/x/modify-duration", { body: { action: "add", unit: "month" } })))
      .toBe("Added 1 month");
    expect(describeAuditEvent(event("POST /api/admin/licenses/x/modify-duration", { body: { action: "remove", unit: "3months" } })))
      .toBe("Removed 3 months");
  });

  it("marks profile views", () => {
    expect(describeAuditEvent(event("VIEW /api/admin/customers/cabc123"))).toBe("Profile opened by staff");
  });

  it("masks record IDs in actions it does not know", () => {
    expect(describeAuditEvent(event("PATCH /api/licenses/cabcdefghijklmnopqrstuvwx/settings")))
      .toBe("PATCH /licenses/:id/settings");
  });

  it("survives malformed metadata", () => {
    expect(describeAuditEvent(event("POST /api/admin/licenses/x/modify-duration", null))).toBe("Added time");
    expect(describeAuditEvent(event("POST /api/admin/licenses/x/toggle-ban", { body: ["nope"] }))).toBe("Server suspension toggled");
  });
});

describe("Discord helpers", () => {
  it("accepts only snowflake-shaped IDs", () => {
    expect(isDiscordId("1263091979307454496")).toBe(true);
    expect(isDiscordId("123")).toBe(false);
    expect(isDiscordId("12630919793074544961234")).toBe(false);
    expect(isDiscordId("12630919793074544a6")).toBe(false);
  });

  it("reads the creation time out of the ID", () => {
    expect(new Date(discordSnowflakeTime("175928847299117063")!).toISOString()).toBe("2016-04-30T11:18:25.796Z");
    expect(discordSnowflakeTime("not-an-id")).toBeNull();
  });

  it("formats role and accent colours and treats 0 as no colour", () => {
    expect(discordColorHex(0x5865f2)).toBe("#5865f2");
    expect(discordColorHex(255)).toBe("#0000ff");
    expect(discordColorHex(0)).toBeNull();
    expect(discordColorHex(null)).toBeNull();
    expect(discordColorHex(0x1000000)).toBeNull();
    expect(discordColorHex(1.5)).toBeNull();
  });

  it("lists the badges behind the public flag bits", () => {
    expect(discordBadgesFromFlags(0)).toEqual([]);
    expect(discordBadgesFromFlags(undefined)).toEqual([]);
    expect(discordBadgesFromFlags((1 << 0) | (1 << 9) | (1 << 22)).map((badge) => badge.key))
      .toEqual(["staff", "early_supporter", "active_developer"]);
    expect(discordBadgesFromFlags(1 << 10)).toEqual([]);
  });
});
