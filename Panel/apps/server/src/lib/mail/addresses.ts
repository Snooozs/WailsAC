/** Address handling shared by the queue, the IMAP copy and the admin routes. */

// Deliberately narrower than RFC 5322: no quoted local parts, no comments, no IP literals. Every
// address the panel sends to is a customer's ordinary mailbox, and anything stranger is more
// likely a typo or an injection attempt than a real recipient.
const ADDRESS = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@(?=.{1,253}$)(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}$/;

export function normalizeAddress(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const address = value.trim().toLowerCase();
  if (address.length > 254 || !ADDRESS.test(address)) return null;
  if (address.startsWith(".") || address.includes("..") || address.split("@")[0]!.endsWith(".")) return null;
  return address;
}

/** Accepts an array or a comma/semicolon/newline separated string. Returns null on any bad entry. */
export function parseAddressList(value: unknown, max: number): string[] | null {
  const parts = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? value.split(/[,;\n]/)
      : value === undefined || value === null
        ? []
        : null;
  if (!parts) return null;
  const seen = new Set<string>();
  for (const part of parts) {
    if (typeof part === "string" && part.trim() === "") continue;
    const address = normalizeAddress(part);
    if (!address) return null;
    seen.add(address);
  }
  if (seen.size > max) return null;
  return [...seen];
}

/** Discord accounts without an email get `<id>@discord.invalid` (auth.ts). Those, and addresses
 * Discord never verified, are not mailed automatically. */
export function isDeliverableUserEmail(email: string | null | undefined, verified: boolean): boolean {
  if (!verified || !email) return false;
  const address = normalizeAddress(email);
  if (!address) return false;
  return !address.endsWith(".invalid") && !address.endsWith(".test") && !address.endsWith(".localhost");
}

export function isOwnAddress(address: string, domain: string): boolean {
  return address.toLowerCase().endsWith(`@${domain.toLowerCase()}`);
}
