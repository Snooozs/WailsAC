// Operator-only lines for the ingress container log (docker logs). Deliberately NOT a ServerLog row:
// a customer reads those, and close reasons / limiter scopes name protocol internals. Nothing here
// carries an IP address; identifiers are the internal license id or a digest prefix.

const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/g;

/** Close frames and keys can carry peer-controlled text; nothing here may forge a log line. */
export function sanitizeLogText(value: unknown, maxLength = 80): string {
  const text = typeof value === "string"
    ? value
    : Buffer.isBuffer(value) ? value.toString("utf8") : "";
  return text.replace(CONTROL_CHARACTERS, " ").trim().slice(0, maxLength);
}

/** One line per closed license socket: the code and reason were previously discarded, so a flapping
 *  server could not be told apart from a server that simply went away. `note` carries what the
 *  closer knew (which message type tripped a budget). */
export function describeSocketClose(
  licenseId: string,
  code: number,
  reason: unknown,
  note?: string | null
): string {
  const parts = [
    "[ingress-ws] closed",
    `license=${sanitizeLogText(licenseId, 40)}`,
    `code=${Number.isInteger(code) ? code : "unknown"}`,
  ];
  const text = sanitizeLogText(reason);
  if (text) parts.push(`reason=${text}`);
  const detail = sanitizeLogText(note, 60);
  if (detail) parts.push(detail);
  return parts.join(" ");
}

/** Which /auth limiter tripped. The key is a digest prefix (it is derived from the caller IP for
 *  the IP scopes); only the license scope names a license, because that value already is its id. */
export function describeAuthRateLimitHit(
  scope: string,
  keyDigest: string,
  licenseId?: string
): string {
  const parts = [
    "[ingress-auth] rate limited",
    `scope=${sanitizeLogText(scope, 32)}`,
    `key=${sanitizeLogText(keyDigest, 64).slice(0, 12)}`,
  ];
  if (licenseId) parts.push(`license=${sanitizeLogText(licenseId, 40)}`);
  return parts.join(" ");
}

/** At most one line per key per window. A blocked client keeps knocking, and an attacker can mint
 *  keys, so the table is bounded and simply restarts when it fills. */
export function createLogThrottle(windowMs: number, maxKeys = 2_000) {
  const lastLoggedAt = new Map<string, number>();
  return (key: string, now: number = Date.now()): boolean => {
    const last = lastLoggedAt.get(key);
    if (last !== undefined && now >= last && now - last < windowMs) return false;
    if (lastLoggedAt.size >= maxKeys) lastLoggedAt.clear();
    lastLoggedAt.set(key, now);
    return true;
  };
}
