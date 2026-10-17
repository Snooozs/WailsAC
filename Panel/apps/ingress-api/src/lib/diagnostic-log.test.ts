import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  createLogThrottle,
  describeAuthRateLimitHit,
  describeSocketClose,
  sanitizeLogText,
} from "./diagnostic-log.js";

describe("operator diagnostic lines", () => {
  it("cannot be forged by a peer-controlled close reason", () => {
    const line = describeSocketClose(
      "lic_1",
      1008,
      Buffer.from("x\n[ingress-ws] closed license=other code=1000\r\u001b[31m"),
    );
    expect(line.split("\n")).toHaveLength(1);
    expect(line).not.toContain("\u001b");
    expect(line).not.toContain("\r");
  });

  it("keeps close code, reason and the note the closer supplied", () => {
    expect(describeSocketClose("lic_1", 1008, Buffer.from("message_work_rate_exceeded"), "type=getBans"))
      .toBe("[ingress-ws] closed license=lic_1 code=1008 reason=message_work_rate_exceeded type=getBans");
    expect(describeSocketClose("lic_1", 1006, Buffer.alloc(0), null))
      .toBe("[ingress-ws] closed license=lic_1 code=1006");
    expect(describeSocketClose("lic_1", Number.NaN, "", undefined))
      .toBe("[ingress-ws] closed license=lic_1 code=unknown");
  });

  it("bounds every field", () => {
    expect(sanitizeLogText("a".repeat(500))).toHaveLength(80);
    expect(sanitizeLogText(undefined)).toBe("");
    expect(describeSocketClose("l".repeat(200), 1008, "r".repeat(500), "n".repeat(500)).length)
      .toBeLessThan(260);
  });

  it("names the tripped limiter without the address behind the key", () => {
    const digest = "ab".repeat(32);
    const ipLine = describeAuthRateLimitHit("auth-ip", digest);
    expect(ipLine).toBe("[ingress-auth] rate limited scope=auth-ip key=abababababab");
    expect(ipLine).not.toContain(digest);
    expect(describeAuthRateLimitHit("auth-license", digest, "lic_1"))
      .toBe("[ingress-auth] rate limited scope=auth-license key=abababababab license=lic_1");
  });

  it("logs a key once per window and stays bounded", () => {
    const gate = createLogThrottle(60_000, 2);
    expect(gate("a", 1_000)).toBe(true);
    expect(gate("a", 30_000)).toBe(false);
    expect(gate("a", 61_000)).toBe(true);
    // A clock that moved backwards must not mute a key for the rest of the window.
    expect(gate("a", 10_000)).toBe(true);

    const bounded = createLogThrottle(60_000, 2);
    expect(bounded("k1", 1)).toBe(true);
    expect(bounded("k2", 2)).toBe(true);
    // The table is full: it restarts instead of growing, so a key minter cannot exhaust memory.
    expect(bounded("k3", 3)).toBe(true);
    expect(bounded("k1", 4)).toBe(true);
  });
});

describe("ingress call sites", () => {
  const ws = readFileSync(join(__dirname, "..", "ws.ts"), "utf8");
  const auth = readFileSync(join(__dirname, "..", "routes", "auth.ts"), "utf8");

  it("records which message type tripped a budget before the socket is closed", () => {
    for (const reason of ["message_rate_exceeded", "message_work_rate_exceeded", "message_backlog_exceeded"]) {
      expect(ws).toMatch(
        new RegExp(`closeNote = \`type=\\$\\{String\\(message\\.type\\)\\}\`;\\s*\\n\\s*if \\(ws\\.readyState === ws\\.OPEN\\) ws\\.close\\(\\d+, "${reason}"\\)`),
      );
    }
  });

  it("logs the close code and reason instead of discarding them", () => {
    expect(ws).toMatch(/ws\.on\("close", \(code: number, reason: Buffer\) =>/);
    expect(ws).toContain("describeSocketClose(license.id, code, reason, closeNote)");
  });

  it("logs the tripped /auth limiter and never the caller address", () => {
    expect(auth).toMatch(/describeAuthRateLimitHit\(scope, digest, scope === "auth-license" \? value : undefined\)/);
    expect(auth).toMatch(/shouldLogAuthRateLimit\(`\$\{scope\}:\$\{digest\}`\)/);
  });
});
