import type { IncomingMessage } from "node:http";
import { ipKeyGenerator } from "express-rate-limit";
import { resolveCallerIp } from "./client-ip.js";

export const INGRESS_IPV6_RATE_LIMIT_SUBNET = 64;

/**
 * The same trusted-proxy-aware caller identity is used for HTTP auth and raw WebSocket upgrades.
 * IPv6 callers share a /64 budget so rotating privacy/interface addresses cannot bypass limits.
 */
export function resolveCallerRateLimitKey(
  req: IncomingMessage,
  trustedProxySubnet = process.env.TRUSTED_PROXY_SUBNET
): string {
  const callerIp = resolveCallerIp(req, trustedProxySubnet);
  return callerIp
    ? ipKeyGenerator(callerIp, INGRESS_IPV6_RATE_LIMIT_SUBNET)
    : "invalid-caller-ip";
}
