import { describe, expect, it } from "vitest";
import { serializeChatMessage, serializeLicense, serializeTicketMessage } from "./serialize.js";

const author = {
  id: "user-1",
  username: "customer",
  image: "https://cdn.discordapp.com/avatars/1263091979307454496/hash.png",
};

describe("public author serialization", () => {
  it("shows Discord avatars without exposing internal author IDs to normal users", () => {
    const result = serializeChatMessage({
      id: "message-1",
      authorId: author.id,
      author,
      isStaff: false,
      content: "hello",
      createdAt: new Date("2026-08-01T00:00:00Z"),
    } as never, { viewerUserId: "another-user" });
    expect(result.authorId).toBeNull();
    expect(result.authorImage).toBe(author.image);
    expect(result.canDelete).toBe(false);
  });

  it("marks only the viewer's own message as deletable", () => {
    const result = serializeChatMessage({
      id: "message-1",
      authorId: author.id,
      author,
      isStaff: false,
      content: "hello",
      createdAt: new Date("2026-08-01T00:00:00Z"),
    } as never, { viewerUserId: author.id });
    expect(result.authorId).toBeNull();
    expect(result.canDelete).toBe(true);
  });

  it("aliases staff identities and neutralizes legacy stored markup for normal chat users", () => {
    const result = serializeChatMessage({
      id: "message-2",
      authorId: "staff-1",
      author: { ...author, id: "staff-1", username: "private-staff-handle" },
      isStaff: true,
      content: '<img src=x onerror="alert(1)">',
      createdAt: new Date("2026-08-01T00:00:00.000Z"),
    } as never);
    expect(result.authorName).toBe("Wails Staff");
    expect(result.content).not.toContain("<");
    expect(result.content).not.toContain(">");
    expect(result.content).toContain("＜img");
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
    expect(result.authorImage).toBe(author.image);
    expect(result.canDelete).toBe(true);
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
    installationKeyId: "a".repeat(64),
    installationPublicKey: "public-key",
    installationEnrolledAt: new Date("2026-08-01T01:00:00Z"),
    installationEnrollmentExpiresAt: null,
    installationRotationPending: false,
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

  it("hides installation identity metadata from normal license responses", () => {
    const result = serializeLicense(license);
    expect(result).not.toHaveProperty("installationKeyId");
    expect(result).not.toHaveProperty("installationEnrolledAt");
    expect(result).not.toHaveProperty("installationEnrollmentExpiresAt");
    expect(result).not.toHaveProperty("installationRotationPending");
    expect(JSON.stringify(result)).not.toContain("public-key");
  });

  it("returns the key only for an explicit admin serializer call", () => {
    expect(serializeLicense(license, { includeLicenseKey: true }).licenseKey).toBe("WAILS-SECRET-KEY");
  });

  it("never returns installation identity metadata", () => {
    const result = serializeLicense(license, { includeLicenseKey: true });
    expect(result).not.toHaveProperty("installationKeyId");
    expect(result).not.toHaveProperty("installationEnrolledAt");
    expect(result).not.toHaveProperty("installationPublicKey");
  });
});
