/** First resource release that understands `BlockedIPs` and refuses joins from those addresses. Must be
 * at least the version this change is actually published as (Regel Nr. 4: resource first, Panel
 * second); set too low, a resource that predates the key gets it on the wire and fails auth. The
 * dashboard also reads it to tell an owner that the block is not active yet on an older server. */
export const BLOCKED_IPS_SETTING_MIN_VERSION = "0.4.53";

/** At most this many addresses can be blocked. The resource enforces the same limit, and one entry that
 * it rejects costs a server its whole policy snapshot. */
export const BLOCKED_IPS_MAX = 256;

const OCTET = "(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)";
const IPV4_PATTERN = new RegExp(`^${OCTET}\\.${OCTET}\\.${OCTET}\\.${OCTET}$`);

/** Canonical dotted decimal, no leading zeros: the form FXServer reports for a connecting player and
 * the only form the resource compares against. IPv6 is not supported. */
export function isIpv4Address(value: unknown): value is string {
  return typeof value === "string" && IPV4_PATTERN.test(value);
}

function ipv4Rank(address: string): number {
  return address.split(".").reduce((total, octet) => total * 256 + Number(octet), 0);
}

/** Bounded normalisation of a stored or submitted address list: trimmed IPv4 addresses, each at most
 * once, in numeric order. Anything else is dropped instead of rejected, because this also runs on the
 * auth and hot-update path. */
export function toBlockedIps(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const addresses = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== "string") continue;
    const address = entry.trim();
    if (isIpv4Address(address)) addresses.add(address);
    if (addresses.size >= BLOCKED_IPS_MAX) break;
  }
  return [...addresses].sort((a, b) => ipv4Rank(a) - ipv4Rank(b));
}
