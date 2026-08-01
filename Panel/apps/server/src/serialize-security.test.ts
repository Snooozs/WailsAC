import { describe, expect, it } from "vitest";
import { serializeChatMessage, serializeLicense, serializeTicketMessage } from "./serialize.js";

const author = {
  id: "user-1",
  username: "customer",
  image: "https://cdn.discordapp.com/avatars/1263091979307454496/hash.png",
};

describe("public author serialization", () => {
  it("does not expose chat author identifiers or Discord avatar URLs to normal users", () => {
    const result = serializeChatMessage({
      id: "message-1",
      authorId: author.id,
      author,
      isStaff: false,
      content: "hello",
      createdAt: new Date("2026-08-01T00:00:00Z"),
    } as never);
    expect(result.authorId).toBeNull();
    expect(result.authorImage).toBeNull();
    expect(JSON.stringify(result)).not.toContain("1263091979307454496");
  });

  it("keeps the internal id only for the moderation view", () => {
    const result = serializeChatMessage({
      id: "message-1",
      authorId: author.id,
      author,
      isStaff: false,
      content: "hello",
      createdAt: new Date("2026-08-01T00:00:00Z"),
    } as never, { includeModerationFields: true });
    expect(result.authorId).toBe("user-1");
    expect(result.authorImage).toBeNull();
  });

  it("does not expose OAuth avatar identifiers through ticket messages", () => {
    const result = serializeTicketMessage({
      id: "ticket-message-1",
      ticketId: "ticket-1",
      authorId: author.id,
      author,
      isStaff: true,
      content: "reply",
      createdAt: new Date("2026-08-01T00:00:00Z"),
    } as never);
    expect(result.authorImage).toBeNull();
  });
});

describe("license credential serialization", () => {
  const license = {
    id: "license-1",
    licenseKey: "WAILS-SECRET-KEY",
    serverName: "Server",
    serverIp: null,
    bannerUrl: null,
    appealDiscordUrl: null,
    licenseType: "BASIC",
    expiresAt: null,
    isBanned: false,
    banReason: null,
    gameplayProofEnabled: true,
    policyRevision: 1,
    configuration: {},
    settings: {},
    ownerId: "owner-1",
    createdAt: new Date("2026-08-01T00:00:00Z"),
    updatedAt: new Date("2026-08-01T00:00:00Z"),
  } as never;

  it("redacts the legacy key by default", () => {
    expect(serializeLicense(license).licenseKey).toBe("[redacted]");
  });

  it("returns the key only for an explicit admin serializer call", () => {
    expect(serializeLicense(license, { includeLicenseKey: true }).licenseKey).toBe("WAILS-SECRET-KEY");
  });
});
