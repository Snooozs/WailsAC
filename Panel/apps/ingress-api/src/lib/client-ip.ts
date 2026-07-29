import type { IncomingMessage } from "node:http";
import proxyaddr from "proxy-addr";
import { normalizeIp } from "./license-check.js";

/**
 * Resolves the external caller identically for regular Express requests and raw WebSocket
 * upgrades. WebSocket upgrades bypass Express, so req.ip is unavailable there; reading
 * req.socket.remoteAddress directly would only see Caddy's Docker gateway address.
 *
 * Forwarded headers are honoured only when every hop up to the first untrusted address matches
 * TRUSTED_PROXY_SUBNET. A direct caller therefore cannot spoof X-Forwarded-For.
 */
export function resolveCallerIp(
  req: IncomingMessage,
  trustedProxySubnet = process.env.TRUSTED_PROXY_SUBNET
): string {
  const remoteAddress = req.socket.remoteAddress ?? "";
  if (!trustedProxySubnet) return normalizeIp(remoteAddress) ?? "";

  const trust = proxyaddr.compile(trustedProxySubnet);
  return normalizeIp(proxyaddr(req, trust)) ?? "";
}
