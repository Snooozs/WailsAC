import { isIP } from "node:net";
import type { NextFunction, Request, Response } from "express";

type TrustProxy = (address: string, hop: number) => boolean;

const FORWARDED_HEADERS = [
  "forwarded",
  "x-forwarded-for",
  "x-forwarded-host",
  "x-forwarded-port",
  "x-forwarded-proto",
  "x-real-ip",
  "cf-connecting-ip",
  "true-client-ip",
] as const;

/** Accept only individual proxy peers, optionally written with a host-size CIDR suffix. */
export function parseTrustedProxySubnets(raw: string | undefined): string[] {
  if (!raw?.trim()) return [];
  return raw.split(",").map((entry) => {
    const value = entry.trim();
    const parts = value.split("/");
    if (!value || parts.length > 2) throw new Error("invalid_trusted_proxy_subnet");
    const address = parts[0]!;
    const family = isIP(address);
    if (family === 0) throw new Error("invalid_trusted_proxy_subnet");
    if (parts.length === 2) {
      if (!/^\d+$/.test(parts[1]!)) throw new Error("invalid_trusted_proxy_subnet");
      const prefix = Number(parts[1]);
      const maximum = family === 4 ? 32 : 128;
      if (prefix !== maximum) throw new Error("unsafe_trusted_proxy_subnet");
    }
    return value;
  });
}

/**
 * Express ignores spoofed X-Forwarded-For when the direct peer is not trusted, but downstream
 * libraries can inspect raw headers independently. Remove every forwarding identity header from
 * untrusted direct peers so Express, Better Auth, logs, and future middleware share one boundary.
 */
export function stripUntrustedForwardingHeaders(trustProxy: TrustProxy | undefined) {
  return function trustedProxyHeaderBoundary(req: Request, _res: Response, next: NextFunction) {
    const remoteAddress = req.socket.remoteAddress;
    const directPeerTrusted = Boolean(
      remoteAddress && trustProxy && trustProxy(remoteAddress, 0)
    );
    if (!directPeerTrusted) {
      for (const header of FORWARDED_HEADERS) delete req.headers[header];
    }
    next();
  };
}
