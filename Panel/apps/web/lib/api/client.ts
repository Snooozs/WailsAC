import type {
  AdminCustomerDetail,
  AdminCustomerFilter,
  AdminCustomerList,
  ApiKey,
  AuditEvent,
  Ban,
  EmailPreferences,
  EmailPreferencesUpdate,
  Coupon,
  GlobeSnapshot,
  GlobeStats,
  License,
  LicenseConfiguration,
  LicenseSettings,
  LivePlayerState,
  LivePlayerStats,
  MailFolder,
  MailList,
  MailOverview,
  MailRecipientSuggestion,
  MailThread,
  Member,
  NetworkStats,
  Permission,
  Player,
  ReleaseFile,
  ScreenshotStamp,
  RedemptionKey,
  ServerInfo,
  ServerLog,
  ServerMetricPoint,
  User,
  Version,
} from "@/lib/types";

/**
 * Single access point for all panel data. Every page reads through these functions instead of
 * calling fetch directly, so the transport (currently: REST against @wails/server) can change
 * without touching page code.
 */

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001";

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public body?: Record<string, unknown>
  ) {
    super(message);
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body != null && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const res = await fetch(`${API_URL}/api${path}`, {
    ...init,
    credentials: "include",
    headers,
  });
  if (res.status === 204) return undefined as T;
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new ApiError(res.status, body.error ?? res.statusText, body);
  }
  return res.json();
}

// Sibling to `request()` for multipart/form-data bodies (file uploads) — a plain JSON fetch
// helper can't carry a File, and setting Content-Type by hand would drop the multipart
// boundary the browser generates, so this intentionally omits the header entirely.
async function requestMultipart<T>(path: string, formData: FormData): Promise<T> {
  const res = await fetch(`${API_URL}/api${path}`, {
    method: "POST",
    credentials: "include",
    body: formData,
  });
  if (res.status === 204) return undefined as T;
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new ApiError(res.status, body.error ?? res.statusText, body);
  }
  return res.json();
}

// ---------------------------------------------------------------------------
// Licenses / Servers
// ---------------------------------------------------------------------------

export async function getLicenses(search?: string): Promise<License[]> {
  return request(`/licenses${search ? `?search=${encodeURIComponent(search)}` : ""}`);
}

export async function getLicense(id: string): Promise<License | null> {
  try {
    return await request(`/licenses/${id}`);
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) return null;
    throw e;
  }
}

export async function updateLicenseSettings(
  id: string,
  settings: { serverName?: string; serverIp?: string; appealDiscordUrl?: string; gameplayProofEnabled?: boolean }
): Promise<License> {
  return request(`/licenses/${id}`, { method: "PATCH", body: JSON.stringify(settings) });
}

export async function getServerInfo(licenseId: string): Promise<ServerInfo | null> {
  try {
    return await request(`/licenses/${licenseId}/info`);
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) return null;
    throw e;
  }
}

export async function getServerInfos(): Promise<ServerInfo[]> {
  return request("/licenses/server-info");
}

/** null = the viewer lacks the permission of the underlying list (players / bans). */
export type LicenseCounts = { knownPlayers: number | null; activeBans: number | null };

export async function getLicenseCounts(licenseId: string): Promise<LicenseCounts> {
  return request(`/licenses/${licenseId}/counts`);
}

export async function getServerMetrics(licenseId: string): Promise<ServerMetricPoint[]> {
  return request(`/licenses/${licenseId}/metrics`);
}

export async function getServerAuditEvents(licenseId: string): Promise<AuditEvent[]> {
  return request(`/admin/servers/${licenseId}/audit-events`);
}

// Health/self-check status (see Wails/CLAUDE.md's invoker/anti-tamper reporting) — not part of
// @wails/types since it's a Panel-computed view (onLatest/allPassed derived server-side from
// ServerInfo.health + the latest Version), not a stored shape shared with the FiveM client.
export type HealthStatus = "healthy" | "partial" | "unhealthy";

export type ServerHealth = {
  licenseId: string;
  version: string | null;
  onLatest: boolean;
  checks: Record<string, boolean>;
  allPassed: boolean;
  // Combined status (2026-07-24) — checks + recent devlog severity, see
  // apps/server/src/lib/health-status.ts. Replaces the old raw "N/M checks" display.
  status: HealthStatus;
  lastActiveAt: string;
};

export async function getServerHealth(licenseId: string): Promise<ServerHealth | null> {
  try {
    return await request(`/licenses/${licenseId}/health`);
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) return null;
    throw e;
  }
}

export async function getGlobalStats(): Promise<NetworkStats> {
  return request("/stats/global");
}

export type AdminBanStats = {
  totalBansToday: number;
  totalBans: number;
};

export async function getAdminBanStats(): Promise<AdminBanStats> {
  return request("/admin/ban-stats");
}

export async function getConfiguration(licenseId: string): Promise<LicenseConfiguration> {
  return request(`/licenses/${licenseId}/configuration`);
}

export async function updateConfiguration(
  licenseId: string,
  configuration: LicenseConfiguration
): Promise<LicenseConfiguration> {
  return request(`/licenses/${licenseId}/configuration`, {
    method: "PATCH",
    body: JSON.stringify(configuration),
  });
}

export async function getLicenseSettings(licenseId: string): Promise<LicenseSettings> {
  return request(`/licenses/${licenseId}/settings`);
}

export async function updateServerConfigurationSettings(
  licenseId: string,
  settings: LicenseSettings
): Promise<LicenseSettings> {
  return request(`/licenses/${licenseId}/settings`, {
    method: "PATCH",
    body: JSON.stringify(settings),
  });
}

export async function updatePolicy(
  licenseId: string,
  policy: { configuration: LicenseConfiguration; settings: LicenseSettings }
): Promise<{ configuration: LicenseConfiguration; settings: LicenseSettings }> {
  return request(`/licenses/${licenseId}/policy`, {
    method: "PATCH",
    body: JSON.stringify(policy),
  });
}

// ---------------------------------------------------------------------------
// Players
// ---------------------------------------------------------------------------

export async function getPlayers(licenseId: string, search?: string, limit?: number): Promise<Player[]> {
  const query = new URLSearchParams();
  if (search) query.set("search", search);
  if (limit) query.set("limit", String(limit));
  const qs = query.size > 0 ? `?${query.toString()}` : "";
  return request(`/licenses/${licenseId}/players${qs}`);
}

export async function getPlayer(id: string): Promise<Player | null> {
  try {
    return await request(`/players/${id}`);
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) return null;
    throw e;
  }
}

export async function getLivePlayers(licenseId: string): Promise<LivePlayerState[]> {
  return request(`/licenses/${licenseId}/live-players`);
}

/** Where the connected and the recently joined players come from, blurred, plus the saved country list. */
export async function getGlobe(licenseId: string): Promise<GlobeSnapshot> {
  return request(`/licenses/${licenseId}/globe`);
}

export async function getGlobeStats(licenseId: string): Promise<GlobeStats> {
  return request(`/licenses/${licenseId}/globe/stats`);
}

/** Owner or platform admin only. An empty list lifts the restriction. */
export async function saveAllowedCountries(licenseId: string, countries: string[]): Promise<{ allowedCountries: string[] }> {
  return request(`/licenses/${licenseId}/globe/allowed-countries`, { method: "PUT", body: JSON.stringify({ countries }) });
}

export async function getScreenshotStamps(licenseId: string): Promise<ScreenshotStamp[]> {
  return request(`/licenses/${licenseId}/screenshots`);
}

/** Keeps the resource capturing for a little longer; see SCREENSHOT_LEASE_SECONDS. */
export async function renewScreenshotLease(licenseId: string): Promise<void> {
  await request(`/licenses/${licenseId}/screenshots/lease`, { method: "POST" });
}

/** The image itself is fetched by the browser, with the session cookie, as a plain <img>. The
 * connection epoch and boot id bind it to one connection, so a reused FiveM source id can never show
 * the previous player's picture. `at` only busts the cache when a newer one has arrived. */
export function screenshotImageUrl(licenseId: string, stamp: ScreenshotStamp): string {
  const query = new URLSearchParams({
    epoch: String(stamp.connectionEpoch),
    boot: stamp.resourceBootId,
    v: String(stamp.at),
  });
  return `${API_URL}/api/licenses/${licenseId}/live-players/${stamp.serverId}/screenshot?${query.toString()}`;
}

export async function getLivePlayerStats(input: {
  licenseId: string;
  serverId: number;
  playerLicense: string;
  connectionEpoch: number;
  resourceBootId: string;
}): Promise<LivePlayerStats> {
  const query = new URLSearchParams({
    playerLicense: input.playerLicense,
    connectionEpoch: String(input.connectionEpoch),
    resourceBootId: input.resourceBootId,
  });
  return request(
    `/licenses/${input.licenseId}/live-players/${input.serverId}/stats?${query.toString()}`
  );
}

// Bans a currently-connected player straight off the live list (FXServer server-side player id,
// not a Player/Ban record id) — see apps/server/src/routes/live-players.ts.
export async function banLivePlayer(input: {
  licenseId: string;
  serverId: number;
  playerLicense: string;
  connectionEpoch: number;
  resourceBootId: string;
  reason: string;
}): Promise<void> {
  await request(`/licenses/${input.licenseId}/live-players/${input.serverId}/ban`, {
    method: "POST",
    body: JSON.stringify({
      reason: input.reason,
      playerLicense: input.playerLicense,
      connectionEpoch: input.connectionEpoch,
      resourceBootId: input.resourceBootId,
    }),
  });
}

// Kicks only the selected live connection. The full identity prevents an old Multistream card
// from targeting a different player after FiveM reuses the same numeric server id.
export async function kickLivePlayer(input: {
  licenseId: string;
  serverId: number;
  playerLicense: string;
  connectionEpoch: number;
  resourceBootId: string;
}): Promise<void> {
  await request(`/licenses/${input.licenseId}/live-players/${input.serverId}/kick`, {
    method: "POST",
    body: JSON.stringify({
      playerLicense: input.playerLicense,
      connectionEpoch: input.connectionEpoch,
      resourceBootId: input.resourceBootId,
    }),
  });
}

// Saves this server's short staff note about the selected live connection. The text is checked
// again on the server (length, links, profanity); a refusal carries a ready-to-show `message`.
export async function savePlayerNote(input: {
  licenseId: string;
  serverId: number;
  playerLicense: string;
  connectionEpoch: number;
  resourceBootId: string;
  text: string;
}): Promise<void> {
  await request(`/licenses/${input.licenseId}/live-players/${input.serverId}/note`, {
    method: "PUT",
    body: JSON.stringify({
      playerLicense: input.playerLicense,
      connectionEpoch: input.connectionEpoch,
      resourceBootId: input.resourceBootId,
      text: input.text,
    }),
  });
}

export async function deletePlayerNote(input: {
  licenseId: string;
  serverId: number;
  playerLicense: string;
  connectionEpoch: number;
  resourceBootId: string;
}): Promise<void> {
  const query = new URLSearchParams({
    playerLicense: input.playerLicense,
    connectionEpoch: String(input.connectionEpoch),
    resourceBootId: input.resourceBootId,
  });
  await request(`/licenses/${input.licenseId}/live-players/${input.serverId}/note?${query.toString()}`, {
    method: "DELETE",
  });
}

// Wails-staff-only diagnostic toggle (native value watcher, see Wails/CLAUDE.md) — works on ANY
// license, not just ones the caller owns (backed by apps/server's requireAdmin chain, not the
// per-license ownership check other /licenses/:id routes use). Live changes arrive over the
// existing per-license WS channel as `player:nativeWatch` (see use-live-channel.ts).
export async function toggleNativeWatch(input: {
  licenseId: string;
  serverId: number;
  playerLicense: string;
  connectionEpoch: number;
  resourceBootId: string;
  enabled: boolean;
}): Promise<void> {
  await request(`/admin/licenses/${input.licenseId}/native-watch`, {
    method: "POST",
    body: JSON.stringify({
      serverId: input.serverId,
      playerLicense: input.playerLicense,
      connectionEpoch: input.connectionEpoch,
      resourceBootId: input.resourceBootId,
      enabled: input.enabled,
    }),
  });
}

// ---------------------------------------------------------------------------
// Multistream (WebRTC signaling) — see lib/webrtc/use-stream-viewer.ts for the receiving side
// ---------------------------------------------------------------------------

export type IceServer = { urls: string[]; username?: string; credential?: string };
export type StreamRequest = { streamId: string; iceServers: IceServer[] };
export type StreamPlayerTarget = {
  playerId: number;
  playerLicense: string;
  connectionEpoch: number;
  resourceBootId: string;
};

// A signaling call that never answers used to freeze the card on "Connecting" for good, and a
// stop that never settles blocked the next start of the same player (see pendingStops in
// use-stream-viewer.ts). Every call is bounded, so a hung request becomes an ordinary failure.
const WEBRTC_API_TIMEOUT_MS = 10_000;

function webrtcTimeout(): { signal?: AbortSignal } {
  return typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
    ? { signal: AbortSignal.timeout(WEBRTC_API_TIMEOUT_MS) }
    : {};
}

export async function requestStream(
  licenseId: string,
  target: StreamPlayerTarget
): Promise<StreamRequest> {
  return request(`/licenses/${licenseId}/webrtc/request-stream`, {
    method: "POST",
    body: JSON.stringify(target),
    ...webrtcTimeout(),
  });
}

/** Claims a single, server-issued heartbeat liveness probe. A normal manual multistream request
 * must continue using requestStream() above; this endpoint only exists for the short automatic
 * recovery path and is race-safe across multiple open dashboard tabs. */
export async function claimHeartbeatLivenessProbe(
  licenseId: string,
  target: StreamPlayerTarget,
  probeId: string
): Promise<StreamRequest> {
  return request(`/licenses/${licenseId}/webrtc/claim-heartbeat-liveness-probe`, {
    method: "POST",
    body: JSON.stringify({ ...target, probeId }),
    ...webrtcTimeout(),
  });
}

export async function sendStreamOffer(
  licenseId: string,
  streamId: string,
  offer: RTCSessionDescriptionInit
): Promise<void> {
  await request(`/licenses/${licenseId}/webrtc/offer`, {
    method: "POST",
    body: JSON.stringify({ streamId, offer }),
    ...webrtcTimeout(),
  });
}

export async function sendStreamIceCandidate(
  licenseId: string,
  streamId: string,
  candidate: RTCIceCandidateInit
): Promise<void> {
  await request(`/licenses/${licenseId}/webrtc/ice-candidate`, {
    method: "POST",
    body: JSON.stringify({ streamId, candidate }),
    ...webrtcTimeout(),
  });
}

export async function stopStream(licenseId: string, streamId: string): Promise<void> {
  await request(`/licenses/${licenseId}/webrtc/stop-stream`, {
    method: "POST",
    body: JSON.stringify({ streamId }),
    ...webrtcTimeout(),
  });
}

// ---------------------------------------------------------------------------
// Remote console
// ---------------------------------------------------------------------------

export async function executeConsoleCommand(licenseId: string, command: string): Promise<void> {
  await request(`/licenses/${licenseId}/console/execute`, {
    method: "POST",
    body: JSON.stringify({ command }),
  });
}

// ---------------------------------------------------------------------------
// Bans
// ---------------------------------------------------------------------------

export async function getBans(licenseId: string): Promise<Ban[]> {
  return request(`/licenses/${licenseId}/bans`);
}

export async function createBan(input: {
  licenseId: string;
  playerId: string;
  reason: string;
}): Promise<Ban> {
  return request(`/licenses/${input.licenseId}/bans`, {
    method: "POST",
    body: JSON.stringify({ playerId: input.playerId, reason: input.reason }),
  });
}

export async function deleteBan(banId: string): Promise<void> {
  return request(`/bans/${banId}`, { method: "DELETE" });
}

// ---------------------------------------------------------------------------
// Logs
// ---------------------------------------------------------------------------

export async function getLogs(licenseId: string, severity?: ServerLog["severity"]): Promise<ServerLog[]> {
  const qs = severity ? `?severity=${severity}` : "";
  return request(`/licenses/${licenseId}/logs${qs}`);
}

export type AggregatedServerDevLogEntry = {
  id: string;
  severity: string;
  message: string;
  count: number;
  firstAtMs: number;
  lastAtMs: number;
  occurrenceAtMs: number[];
  player: { id: string; playerName: string; playerLicense: string } | null;
};

export async function getServerDevLogs(licenseId: string, scope: "SERVER" | "PLAYER"): Promise<{
  serverName: string | null;
  scope: "SERVER" | "PLAYER";
  entries: AggregatedServerDevLogEntry[];
}> {
  return request(`/admin/servers/${licenseId}/devlogs?scope=${scope}`);
}

// ---------------------------------------------------------------------------
// Members (server admins)
// ---------------------------------------------------------------------------

export async function getMembers(licenseId: string): Promise<Member[]> {
  return request(`/licenses/${licenseId}/members`);
}

export async function removeMember(memberId: string): Promise<void> {
  return request(`/members/${memberId}`, { method: "DELETE" });
}

export type DiscordUserPreview = { id: string; username: string; displayName: string; avatar: string | null };

export async function lookupDiscordUser(licenseId: string, query: string): Promise<DiscordUserPreview> {
  return request(`/licenses/${licenseId}/discord/lookup?query=${encodeURIComponent(query)}`);
}

export async function addMember(
  licenseId: string,
  input: { discordId: string; displayName: string; permissions: Permission[] }
): Promise<Member> {
  return request(`/licenses/${licenseId}/members`, { method: "POST", body: JSON.stringify(input) });
}

export async function updateMemberPermissions(memberId: string, permissions: Permission[]): Promise<Member> {
  return request(`/members/${memberId}`, { method: "PATCH", body: JSON.stringify({ permissions }) });
}

// ---------------------------------------------------------------------------
// API Keys
// ---------------------------------------------------------------------------

export async function getApiKeys(): Promise<ApiKey[]> {
  return request("/api-keys");
}

export async function createApiKey(name: string, licenseId: string): Promise<ApiKey> {
  return request("/api-keys", { method: "POST", body: JSON.stringify({ name, licenseId }) });
}

export async function revokeApiKey(id: string): Promise<void> {
  return request(`/api-keys/${id}`, { method: "DELETE" });
}

// ---------------------------------------------------------------------------
// Payments (provider details stay server-side)
// ---------------------------------------------------------------------------

export type LicensePlan = { id: string; label: string; priceEur: number; durationDays: number | null };
export type ApiPlan = { id: string; label: string; priceEur: number; hourlyLimit: number };
export type CryptoCurrency = { id: string; label: string; networkLabel: string; toCurrency: string; network: string };

export async function getPlans(): Promise<{ licensePlans: LicensePlan[]; apiPlans: ApiPlan[]; currencies: CryptoCurrency[] }> {
  return request("/payments/plans");
}

export type CheckoutResult = {
  orderId: string;
  address: string;
  addressQrCode: string | null;
  payerAmount: string;
  payerCurrency: string;
  expiredAt: string;
  priceEur: number;
};

export async function createCheckout(planId: string, currencyId: string, apiKeyId?: string, couponCode?: string): Promise<CheckoutResult> {
  return request(`/payments/plans/${planId}/checkout`, {
    method: "POST",
    body: JSON.stringify({ currencyId, apiKeyId, couponCode }),
  });
}

export type PaymentStatus = { status: "pending" | "paid" | "failed"; deliveredLicenseKey?: string | null };

export async function getPaymentStatus(orderId: string): Promise<PaymentStatus> {
  return request(`/payments/${orderId}/status`);
}

// ---------------------------------------------------------------------------
// Versions
// ---------------------------------------------------------------------------

export async function getVersions(): Promise<Version[]> {
  return request("/versions");
}

export async function getAdminVersions(): Promise<Version[]> {
  return request("/admin/versions");
}

export async function rollbackVersion(version: string): Promise<{ version: string; rolledForwardFrom: string }> {
  return request(`/admin/versions/${encodeURIComponent(version)}/rollback`, { method: "POST" });
}

export async function deleteVersion(version: string): Promise<void> {
  await request(`/admin/versions/${encodeURIComponent(version)}`, { method: "DELETE" });
}

export async function createVersion(input: { version: string; changelog: string }): Promise<Version> {
  return request("/admin/versions", { method: "POST", body: JSON.stringify(input) });
}

export async function getReleaseFiles(version: string): Promise<ReleaseFile[]> {
  return request(`/admin/versions/${encodeURIComponent(version)}/files`);
}

export async function uploadReleaseFiles(input: {
  version: string;
  files: Array<{ file: File; path: string }>;
  replaceAll: boolean;
}): Promise<ReleaseFile[]> {
  const formData = new FormData();
  formData.append("paths", JSON.stringify(input.files.map((entry) => entry.path)));
  formData.append("replaceAll", String(input.replaceAll));
  input.files.forEach((entry) => formData.append("files", entry.file, entry.file.name));
  return requestMultipart(`/admin/versions/${encodeURIComponent(input.version)}/files`, formData);
}

export async function deleteReleaseFiles(version: string, paths: string[]): Promise<ReleaseFile[]> {
  return request(`/admin/versions/${encodeURIComponent(version)}/files`, {
    method: "DELETE",
    body: JSON.stringify({ paths }),
  });
}

/** Publishes just the changed file(s) as a brand-new patch version — the Panel assigns the
 * version number itself, seeded from the current latest published release. The safe alternative
 * to editing an already-published version's files in place (which the backend now rejects). */
export async function pushHotfix(input: {
  files: Array<{ file: File; path: string }>;
}): Promise<{ version: string; files: ReleaseFile[] }> {
  const formData = new FormData();
  formData.append("paths", JSON.stringify(input.files.map((entry) => entry.path)));
  input.files.forEach((entry) => formData.append("files", entry.file, entry.file.name));
  return requestMultipart("/admin/versions/hotfix/files", formData);
}

export async function downloadLatestResource(): Promise<{ blob: Blob; filename: string }> {
  const res = await fetch(`${API_URL}/api/versions/download`, { credentials: "include" });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new ApiError(res.status, body.error ?? res.statusText);
  }
  const disposition = res.headers.get("content-disposition") ?? "";
  const filename = /filename="([^"]+)"/.exec(disposition)?.[1] ?? "Wails.zip";
  return { blob: await res.blob(), filename };
}

// ---------------------------------------------------------------------------
// Coupons (admin)
// ---------------------------------------------------------------------------

export async function getCoupons(): Promise<Coupon[]> {
  return request("/admin/coupons");
}

export async function toggleCoupon(id: string): Promise<void> {
  return request(`/admin/coupons/${id}/toggle`, { method: "PATCH" });
}

export async function createCoupon(input: {
  code: string;
  discountType: "PERCENTAGE" | "FIXED";
  discountAmount: number;
  maxUses: number | null;
  expiresAt: string | null;
  validLatestVersions: string[];
}): Promise<Coupon> {
  return request("/admin/coupons", { method: "POST", body: JSON.stringify(input) });
}

export async function deleteCoupon(id: string): Promise<void> {
  return request(`/admin/coupons/${id}`, { method: "DELETE" });
}

// ---------------------------------------------------------------------------
// Users (admin)
// ---------------------------------------------------------------------------

export async function getUsers(): Promise<User[]> {
  return request("/admin/users");
}

export async function toggleUserBan(id: string): Promise<void> {
  return request(`/admin/users/${id}/toggle-ban`, { method: "PATCH" });
}

export async function toggleUserAdmin(id: string): Promise<void> {
  return request(`/admin/users/${id}/toggle-admin`, { method: "PATCH" });
}

export async function deleteUser(id: string): Promise<void> {
  return request(`/admin/users/${id}`, { method: "DELETE" });
}

// ---------------------------------------------------------------------------
// Find customer (admin)
// ---------------------------------------------------------------------------

export async function getAdminCustomers(params: { q: string; filter: AdminCustomerFilter }): Promise<AdminCustomerList> {
  const query = new URLSearchParams({ filter: params.filter });
  if (params.q) query.set("q", params.q);
  return request(`/admin/customers?${query.toString()}`);
}

/** `refresh` marks a reload of a profile that is already open, which the server does not log as another look. */
export async function getAdminCustomer(id: string, options: { refresh?: boolean } = {}): Promise<AdminCustomerDetail> {
  return request(`/admin/customers/${encodeURIComponent(id)}${options.refresh ? "?refresh=1" : ""}`);
}

// ---------------------------------------------------------------------------
// Mail (admin)
// ---------------------------------------------------------------------------

export async function getMailOverview(): Promise<MailOverview> {
  return request("/admin/mail/overview");
}

export async function getMailList(params: { folder: MailFolder; q: string; cursor?: string | null }): Promise<MailList> {
  const query = new URLSearchParams({ folder: params.folder });
  if (params.q) query.set("q", params.q);
  if (params.cursor) query.set("cursor", params.cursor);
  return request(`/admin/mail?${query.toString()}`);
}

/** `refresh` marks a reload of a message that is already open, which the server does not log as another look. */
export async function getMailThread(id: string, options: { refresh?: boolean } = {}): Promise<MailThread> {
  return request(`/admin/mail/${encodeURIComponent(id)}${options.refresh ? "?refresh=1" : ""}`);
}

export async function sendMail(input: {
  to: string;
  cc: string;
  subject: string;
  text: string;
  replyToId?: string | null;
  files: File[];
}): Promise<{ id: string; suppressed: string[] }> {
  const formData = new FormData();
  formData.append("to", input.to);
  if (input.cc.trim()) formData.append("cc", input.cc);
  formData.append("subject", input.subject);
  formData.append("text", input.text);
  if (input.replyToId) formData.append("replyToId", input.replyToId);
  input.files.forEach((file) => formData.append("files", file, file.name));
  return requestMultipart("/admin/mail/send", formData);
}

export async function updateMail(id: string, changes: { read?: boolean; archived?: boolean; spam?: boolean }): Promise<void> {
  return request(`/admin/mail/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(changes) });
}

export async function deleteMail(id: string): Promise<void> {
  return request(`/admin/mail/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export async function retryMail(id: string): Promise<void> {
  return request(`/admin/mail/${encodeURIComponent(id)}/retry`, { method: "POST" });
}

export async function syncMail(): Promise<{ ok: boolean; finished: boolean }> {
  return request("/admin/mail/sync", { method: "POST" });
}

export async function getMailRecipients(q: string): Promise<MailRecipientSuggestion[]> {
  return request(`/admin/mail/recipients?q=${encodeURIComponent(q)}`);
}

/** Fetched with the session cookie and saved through a blob URL; the API always serves it as a download. */
export async function downloadMailAttachment(messageId: string, attachmentId: string, filename: string): Promise<void> {
  const res = await fetch(`${API_URL}/api/admin/mail/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}`, {
    credentials: "include",
  });
  if (!res.ok) throw new ApiError(res.status, res.statusText);
  const url = URL.createObjectURL(await res.blob());
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

// ---------------------------------------------------------------------------
// Email preferences (own account)
// ---------------------------------------------------------------------------

export async function getEmailPreferences(): Promise<EmailPreferences> {
  return request("/account/email-preferences");
}

export async function updateEmailPreferences(changes: EmailPreferencesUpdate): Promise<EmailPreferences> {
  return request("/account/email-preferences", { method: "PUT", body: JSON.stringify(changes) });
}

// ---------------------------------------------------------------------------
// Redemption keys (admin)
// ---------------------------------------------------------------------------

export async function getRedemptionKeys(search: string): Promise<{ keys: RedemptionKey[]; pagination: { totalCount: number; totalPages: number } }> {
  const query = search ? `?search=${encodeURIComponent(search)}` : "";
  return request(`/admin/redemption-keys${query}`);
}

// ---------------------------------------------------------------------------
// Devlogs (staff-only, 2026-07-24) — see apps/server/src/lib/devlog-crypto.ts. NEVER shown to the
// license owner: message content is RSA-OAEP+AES-256-GCM envelope-encrypted at rest and only
// decrypted server-side, on demand, behind requireAdmin. Not part of @wails/types since it's
// exclusively an admin-router shape, same reasoning as ServerHealth above.
export type DevLogEntry = { severity: string; message: string; atMs: number };
export type DevLogBatch = {
  id: string;
  licenseId: string;
  serverName: string | null;
  severityCounts: Record<string, number>;
  entryCount: number;
  createdAt: string;
  entries: DevLogEntry[];
  decryptError: string | null;
};

export async function getDevLogs(params: {
  page: number;
  licenseId?: string;
}): Promise<{ batches: DevLogBatch[]; pagination: { totalCount: number; totalPages: number } }> {
  const query = new URLSearchParams({ page: String(params.page) });
  if (params.licenseId) query.set("licenseId", params.licenseId);
  return request(`/admin/devlogs?${query.toString()}`);
}

export type RedemptionKeyDuration = "day" | "week" | "month" | "3months" | "lifetime";

export async function createRedemptionKeys(input: { duration: RedemptionKeyDuration; count: number }): Promise<RedemptionKey[]> {
  return request("/admin/redemption-keys", { method: "POST", body: JSON.stringify(input) });
}

export async function deleteRedemptionKey(id: string): Promise<void> {
  return request(`/admin/redemption-keys/${id}`, { method: "DELETE" });
}

// ---------------------------------------------------------------------------
// Licenses (admin actions)
// ---------------------------------------------------------------------------

export type AdminLicense = License & { serverInfo: ServerInfo | null };

export async function getAdminLicenses(): Promise<AdminLicense[]> {
  return request("/admin/licenses");
}

export type TemporaryServerAccessStatus = {
  licenseId: string;
  serverName: string;
  hasPermanentAccess: boolean;
  hasDashboardAccess: boolean;
  temporaryAccessExpiresAt: string | null;
};

export type TemporaryServerAccessMinutes = 15 | 30 | 60;

export async function getTemporaryServerAccess(id: string): Promise<TemporaryServerAccessStatus> {
  return request(`/admin/licenses/${id}/temporary-access`);
}

export async function grantTemporaryServerAccess(
  id: string,
  minutes: TemporaryServerAccessMinutes,
): Promise<TemporaryServerAccessStatus> {
  return request(`/admin/licenses/${id}/temporary-access`, {
    method: "POST",
    body: JSON.stringify({ minutes }),
  });
}

export async function revokeTemporaryServerAccess(id: string): Promise<void> {
  return request(`/admin/licenses/${id}/temporary-access`, { method: "DELETE" });
}

export async function toggleLicenseBan(id: string, banReason?: string): Promise<void> {
  return request(`/admin/licenses/${id}/toggle-ban`, { method: "PATCH", body: JSON.stringify({ banReason }) });
}

export async function deleteLicense(id: string): Promise<void> {
  return request(`/admin/licenses/${id}`, { method: "DELETE" });
}

export async function resetLicenseIp(id: string): Promise<void> {
  return request(`/admin/licenses/${id}/reset-ip`, { method: "POST" });
}

export type DurationUnit = "day" | "week" | "month" | "3months" | "lifetime";

export async function modifyLicenseDuration(id: string, action: "add" | "remove", unit: DurationUnit): Promise<void> {
  return request(`/admin/licenses/${id}/modify-duration`, { method: "POST", body: JSON.stringify({ action, unit }) });
}

export type SystemMetrics = {
  cpu: { percent: number; model: string; cores: number };
  ram: { percent: number; usedGB: number; totalGB: number };
  disk: { percent: number; usedGB: number; totalGB: number };
  network: { inKBs: number; outKBs: number; available: boolean };
  uptime: number;
  platform: string;
};

export async function getSystemMetrics(): Promise<SystemMetrics> {
  return request("/admin/system-metrics");
}

// Server-health aggregate (admin-only) — see ServerHealth above for the per-license shape this
// is built from; `servers` here additionally carries display fields (serverName/playerCount/
// lastActiveAt) the admin table needs that a single-license health check doesn't.
export type ServerHealthEntry = {
  licenseId: string;
  serverName: string | null;
  version: string | null;
  onLatest: boolean;
  checks: Record<string, boolean>;
  allPassed: boolean;
  status: HealthStatus;
  playerCount: number;
  lastActiveAt: string;
};

export type ServerHealthOverview = {
  latestVersion: string | null;
  total: number;
  onLatest: number;
  outdated: number;
  allPassed: number;
  failing: number;
  servers: ServerHealthEntry[];
};

export async function getServerHealthOverview(): Promise<ServerHealthOverview> {
  return request("/admin/server-health");
}

// ---------------------------------------------------------------------------
// Redeem
// ---------------------------------------------------------------------------

export async function redeemCode(code: string): Promise<License> {
  return request("/redeem", { method: "POST", body: JSON.stringify({ code }) });
}
