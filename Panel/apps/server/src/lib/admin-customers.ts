import {
  ADMIN_CUSTOMER_DEFAULT_LIMIT,
  ADMIN_CUSTOMER_FILTERS,
  ADMIN_CUSTOMER_MAX_LIMIT,
  ADMIN_CUSTOMER_QUERY_MAX_LENGTH,
  type AdminCustomerFilter,
  type AdminCustomerMatchField,
} from "@wails/types";

export function normalizeCustomerQuery(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, ADMIN_CUSTOMER_QUERY_MAX_LENGTH);
}

export function parseCustomerFilter(value: unknown): AdminCustomerFilter {
  return ADMIN_CUSTOMER_FILTERS.find((filter) => filter === value) ?? "all";
}

export function parseCustomerLimit(value: unknown): number {
  const limit = Number(value);
  if (!Number.isFinite(limit) || limit < 1) return ADMIN_CUSTOMER_DEFAULT_LIMIT;
  return Math.min(ADMIN_CUSTOMER_MAX_LIMIT, Math.floor(limit));
}

export type CustomerMatchCandidate = {
  discordId: string | null;
  username: string;
  email: string;
  servers: { serverName: string; licenseKey: string; serverIp: string | null }[];
  ips: string[];
};

/** First field, in a fixed order, whose value contains the search text (case-insensitive). */
export function findCustomerMatch(
  query: string,
  candidate: CustomerMatchCandidate,
): { field: AdminCustomerMatchField; value: string } | null {
  const needle = query.trim().toLowerCase();
  if (!needle) return null;

  const fields: [AdminCustomerMatchField, string[]][] = [
    ["Discord ID", candidate.discordId ? [candidate.discordId] : []],
    ["Username", [candidate.username]],
    ["Email", [candidate.email]],
    ["Server name", candidate.servers.map((server) => server.serverName)],
    ["License key", candidate.servers.map((server) => server.licenseKey)],
    ["Server IP", candidate.servers.flatMap((server) => (server.serverIp ? [server.serverIp] : []))],
    ["Customer IP", candidate.ips],
  ];
  for (const [field, values] of fields) {
    const value = values.find((entry) => entry.toLowerCase().includes(needle));
    if (value !== undefined) return { field, value };
  }
  return null;
}

type AuditEventLike = { action: string; metadata: unknown };

function metadataBody(metadata: unknown): Record<string, unknown> {
  if (!metadata || typeof metadata !== "object") return {};
  const body = (metadata as Record<string, unknown>).body;
  return body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
}

const DURATION_TEXT: Record<string, string> = {
  day: "1 day",
  week: "1 week",
  month: "1 month",
  "3months": "3 months",
  lifetime: "lifetime",
};

/** Readable one-line text for a stored panel action (`METHOD /api/path`). Unknown actions fall back to
 * the method and path with record IDs masked, so nothing is ever shown as an opaque string. */
export function describeAuditEvent(event: AuditEventLike): string {
  const [method = "", rawPath = ""] = event.action.split(" ", 2);
  const path = rawPath.replace(/^\/api/, "");

  if (method === "VIEW") return "Profile opened by staff";

  if (/^\/admin\/users\/[^/]+\/toggle-ban$/.test(path)) return "Account suspension toggled";
  if (/^\/admin\/users\/[^/]+\/toggle-admin$/.test(path)) return "Admin role toggled";
  if (method === "DELETE" && /^\/admin\/users\/[^/]+$/.test(path)) return "Account deleted";
  if (/^\/admin\/licenses\/[^/]+\/toggle-ban$/.test(path)) {
    const reason = metadataBody(event.metadata).banReason;
    return typeof reason === "string" && reason ? `Server suspension toggled: ${reason}` : "Server suspension toggled";
  }
  if (/^\/admin\/licenses\/[^/]+\/reset-ip$/.test(path)) return "Server IP reset";
  if (/^\/admin\/licenses\/[^/]+\/modify-duration$/.test(path)) {
    const body = metadataBody(event.metadata);
    const unit = typeof body.unit === "string" ? (DURATION_TEXT[body.unit] ?? body.unit) : "time";
    return body.action === "remove" ? `Removed ${unit}` : `Added ${unit}`;
  }
  if (method === "DELETE" && /^\/admin\/licenses\/[^/]+$/.test(path)) return "Server deleted";

  const masked = path.replace(/\/c[a-z0-9]{20,}/g, "/:id");
  return `${method} ${masked}`.trim();
}
