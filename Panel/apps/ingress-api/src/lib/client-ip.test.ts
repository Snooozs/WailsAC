import type { IncomingMessage } from "node:http";
import { describe, expect, it } from "vitest";
import { resolveCallerIp } from "./client-ip.js";
import { resolveCallerRateLimitKey } from "./rate-limit-key.js";

function request(remoteAddress: string, forwardedFor?: string): IncomingMessage {
  return {
    socket: { remoteAddress },
    headers: forwardedFor ? { "x-forwarded-for": forwardedFor } : {},
  } as IncomingMessage;
}

describe("resolveCallerIp", () => {
  it("resolves the external client behind the trusted Docker proxy", () => {
    expect(resolveCallerIp(request("172.28.0.1", "185.209.196.212"), "172.28.0.0/16")).toBe(
      "185.209.196.212"
    );
  });

  it("normalizes an IPv4-mapped Docker proxy address", () => {
    expect(
      resolveCallerIp(request("::ffff:172.28.0.1", "185.209.196.212"), "172.28.0.0/16")
    ).toBe("185.209.196.212");
  });

  it("ignores a spoofed forwarded header from an untrusted direct caller", () => {
    expect(resolveCallerIp(request("203.0.113.9", "185.209.196.212"), "172.28.0.0/16")).toBe(
      "203.0.113.9"
    );
  });

  it("uses the TCP peer when no trusted proxy subnet is configured", () => {
    expect(resolveCallerIp(request("::ffff:203.0.113.9", "185.209.196.212"), "")).toBe(
      "203.0.113.9"
    );
  });

  it("keys trusted IPv6 callers by /64 for both HTTP and WebSocket limits", () => {
    const first = resolveCallerRateLimitKey(
      request("172.28.0.1", "2001:db8:1:2::10"),
      "172.28.0.0/16"
    );
    const rotated = resolveCallerRateLimitKey(
      request("172.28.0.1", "2001:db8:1:2::ffff"),
      "172.28.0.0/16"
    );
    const otherSubnet = resolveCallerRateLimitKey(
      request("172.28.0.1", "2001:db8:1:3::10"),
      "172.28.0.0/16"
    );

    expect(first).toBe(rotated);
    expect(otherSubnet).not.toBe(first);
  });
});
