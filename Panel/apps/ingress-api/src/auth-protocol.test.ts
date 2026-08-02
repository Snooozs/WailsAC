import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  AUTH_PROTOCOL_VERSION,
  POLICY_SCHEMA_VERSION,
  canonicalAuthProofBytes,
  parseInstallationIdentity,
  verifyAuthProof,
  type AuthProofFields,
} from "./auth-protocol.js";

function fixture() {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const publicDer = publicKey.export({ format: "der", type: "spki" });
  const publicKeyBase64 = publicDer.toString("base64");
  const keyId = createHash("sha256").update(publicDer).digest("hex");
  const fields: AuthProofFields = {
    challenge: "a".repeat(64),
    version: "0.2.0",
    protocolVersion: AUTH_PROTOCOL_VERSION,
    policySchemaVersion: POLICY_SCHEMA_VERSION,
    bootId: "b".repeat(64),
    keyId,
    publicKey: publicKeyBase64,
    serverName: "Auth fixture",
  };
  return { privateKey, fields };
}

describe("Ed25519 installation authentication protocol", () => {
  it("accepts a canonical Ed25519 SPKI identity and bound proof", () => {
    const { privateKey, fields } = fixture();
    const identity = parseInstallationIdentity(fields.publicKey, fields.keyId);
    expect(identity).not.toBeNull();
    const signature = sign(null, canonicalAuthProofBytes(fields), privateKey).toString("base64");
    expect(verifyAuthProof(fields, signature, identity!)).toBe(true);
  });

  it.each(["challenge", "version", "bootId", "keyId", "serverName"] as const)(
    "binds the signature to %s",
    (field) => {
      const { privateKey, fields } = fixture();
      const identity = parseInstallationIdentity(fields.publicKey, fields.keyId)!;
      const signature = sign(null, canonicalAuthProofBytes(fields), privateKey).toString("base64");
      const tampered = { ...fields, [field]: `${fields[field]}x` };
      expect(verifyAuthProof(tampered, signature, identity)).toBe(false);
    }
  );

  it("rejects a key ID that is not the public-key fingerprint", () => {
    const { fields } = fixture();
    expect(parseInstallationIdentity(fields.publicKey, "f".repeat(64))).toBeNull();
  });
});
