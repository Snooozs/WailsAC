import { EVIDENCE_CONTENT_TYPES, type EvidenceFileName } from "@wails/types";
import { EvidenceStoreError, type EvidenceStore, type EvidenceUploadFile, type StoredCapture } from "./types.js";

/**
 * Google Drive backend for ban evidence.
 *
 * Deliberately written against the REST API with plain fetch instead of pulling in `googleapis`
 * (~50 MB for four endpoints) - the same reasoning that already keeps `ws` inlined in the
 * resource bundle.
 *
 * Auth is a refresh token for a real user account, not a service account: service accounts have
 * had a 0 GB Drive quota since June 2023 and cannot own files outside a Workspace shared drive,
 * so every upload would fail with storageQuotaExceeded. The scope is `drive.file`, which limits
 * this process to files it created itself - nothing else in the account is reachable with the
 * token, even if this host is compromised.
 */

const TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const DRIVE_API = "https://www.googleapis.com/drive/v3";
const DRIVE_UPLOAD_API = "https://www.googleapis.com/upload/drive/v3";
const FOLDER_MIME = "application/vnd.google-apps.folder";
const TOKEN_EXPIRY_MARGIN_MS = 60_000;

export type DriveConfig = {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  rootFolderName: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
};

type DriveFile = { id: string; name: string; createdTime?: string; appProperties?: Record<string, string> };

/** Drive's query language is single-quoted; every value we interpolate is regex-validated
 * upstream, so this is belt-and-braces rather than the only guard. */
function quote(value: string): string {
  if (!/^[A-Za-z0-9_.\-]+$/.test(value)) {
    throw new EvidenceStoreError(`unsafe_drive_query_value:${value}`, undefined, false);
  }
  return `'${value}'`;
}

function remoteName(captureId: string, fileName: EvidenceFileName): string {
  return `${captureId}__${fileName}`;
}

/** A 403 is not automatically permanent on Drive: rate and quota failures share the status with
 * real authorization failures and are the ones worth retrying. */
function isRetryableStatus(status: number, body: string): boolean {
  if (status === 429 || status >= 500) return true;
  if (status !== 403) return false;
  return /rateLimitExceeded|userRateLimitExceeded|quotaExceeded|storageQuotaExceeded/i.test(body);
}

export class DriveEvidenceStore implements EvidenceStore {
  readonly kind = "drive";
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private accessToken: string | null = null;
  private accessTokenExpiresAt = 0;
  private tokenRefresh: Promise<string> | null = null;
  private rootFolder: Promise<string> | null = null;
  private readonly licenseFolders = new Map<string, Promise<string>>();

  constructor(private readonly config: DriveConfig) {
    this.fetchImpl = config.fetchImpl ?? fetch;
    this.now = config.now ?? Date.now;
  }

  private async token(): Promise<string> {
    if (this.accessToken && this.now() < this.accessTokenExpiresAt - TOKEN_EXPIRY_MARGIN_MS) {
      return this.accessToken;
    }
    // Single-flight: a ban wave uploads several captures at once and must not spend one refresh
    // round-trip per capture (Google also invalidates older tokens on parallel refreshes).
    this.tokenRefresh ??= this.refreshAccessToken().finally(() => {
      this.tokenRefresh = null;
    });
    return this.tokenRefresh;
  }

  private async refreshAccessToken(): Promise<string> {
    const response = await this.fetchImpl(TOKEN_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: this.config.clientId,
        client_secret: this.config.clientSecret,
        refresh_token: this.config.refreshToken,
        grant_type: "refresh_token",
      }).toString(),
    });
    const text = await response.text();
    if (!response.ok) {
      // An invalid_grant means the token was revoked or expired - retrying cannot fix it, and it
      // must be loud rather than an endlessly backing-off queue.
      const retryable = !/invalid_grant|invalid_client/i.test(text) && isRetryableStatus(response.status, text);
      throw new EvidenceStoreError(`drive_token_refresh_failed:${response.status}:${text.slice(0, 200)}`, response.status, retryable);
    }
    const parsed = JSON.parse(text) as { access_token?: unknown; expires_in?: unknown };
    if (typeof parsed.access_token !== "string" || parsed.access_token.length < 1) {
      throw new EvidenceStoreError("drive_token_refresh_malformed", undefined, false);
    }
    const expiresIn = typeof parsed.expires_in === "number" ? parsed.expires_in : 3600;
    this.accessToken = parsed.access_token;
    this.accessTokenExpiresAt = this.now() + expiresIn * 1000;
    return parsed.access_token;
  }

  private async request(url: string, init: RequestInit, retryOnUnauthorized = true): Promise<Response> {
    const token = await this.token();
    const headers = new Headers(init.headers);
    headers.set("Authorization", `Bearer ${token}`);
    const response = await this.fetchImpl(url, { ...init, headers });
    if (response.status === 401 && retryOnUnauthorized) {
      this.accessToken = null;
      this.accessTokenExpiresAt = 0;
      return this.request(url, init, false);
    }
    if (!response.ok) {
      const body = await response.text().catch(() => "");
      throw new EvidenceStoreError(
        `drive_request_failed:${response.status}:${body.slice(0, 200)}`,
        response.status,
        isRetryableStatus(response.status, body),
      );
    }
    return response;
  }

  private async listFiles(query: string): Promise<DriveFile[]> {
    const files: DriveFile[] = [];
    let pageToken: string | undefined;
    do {
      const params = new URLSearchParams({
        q: query,
        fields: "nextPageToken,files(id,name,createdTime,appProperties)",
        pageSize: "1000",
        spaces: "drive",
      });
      if (pageToken) params.set("pageToken", pageToken);
      const response = await this.request(`${DRIVE_API}/files?${params.toString()}`, { method: "GET" });
      const page = await response.json() as { files?: DriveFile[]; nextPageToken?: string };
      files.push(...(page.files ?? []));
      pageToken = page.nextPageToken;
    } while (pageToken);
    return files;
  }

  private async resolveFolder(name: string, parentId: string): Promise<string> {
    const existing = await this.listFiles(
      `name = ${quote(name)} and ${quote(parentId)} in parents and mimeType = '${FOLDER_MIME}' and trashed = false`,
    );
    // Concurrent creation can only ever produce duplicates, never a wrong folder: pick the oldest
    // deterministically so every replica converges on the same one.
    const oldest = existing
      .slice()
      .sort((a, b) => (a.createdTime ?? "").localeCompare(b.createdTime ?? "") || a.id.localeCompare(b.id))[0];
    if (oldest) return oldest.id;

    const response = await this.request(`${DRIVE_API}/files`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, mimeType: FOLDER_MIME, parents: [parentId] }),
    });
    const created = await response.json() as DriveFile;
    return created.id;
  }

  private rootFolderId(): Promise<string> {
    this.rootFolder ??= this.resolveFolder(this.config.rootFolderName, "root").catch((error: unknown) => {
      this.rootFolder = null;
      throw error;
    });
    return this.rootFolder;
  }

  private licenseFolderId(licenseId: string): Promise<string> {
    const cached = this.licenseFolders.get(licenseId);
    if (cached) return cached;
    const pending = this.rootFolderId()
      .then((rootId) => this.resolveFolder(licenseId, rootId))
      .catch((error: unknown) => {
        this.licenseFolders.delete(licenseId);
        throw error;
      });
    this.licenseFolders.set(licenseId, pending);
    return pending;
  }

  private captureQuery(licenseId: string, captureId: string, fileName?: EvidenceFileName): string {
    const clauses = [
      `appProperties has { key='wailsLicenseId' and value=${quote(licenseId)} }`,
      `appProperties has { key='wailsCaptureId' and value=${quote(captureId)} }`,
      "trashed = false",
    ];
    if (fileName) clauses.push(`appProperties has { key='wailsFile' and value='${fileName}' }`);
    return clauses.join(" and ");
  }

  private async uploadFile(
    licenseId: string,
    captureId: string,
    file: EvidenceUploadFile,
    folderId: string,
  ): Promise<void> {
    const contentType = EVIDENCE_CONTENT_TYPES[file.name];
    const existing = await this.listFiles(this.captureQuery(licenseId, captureId, file.name));
    if (existing[0]) {
      // A retried put must not leave a second copy behind. Replacing the media of the file that
      // is already there keeps the id (and any Drive-side revision history) stable.
      await this.request(`${DRIVE_UPLOAD_API}/files/${existing[0].id}?uploadType=media`, {
        method: "PATCH",
        headers: { "Content-Type": contentType },
        body: new Uint8Array(file.body),
      });
      for (const duplicate of existing.slice(1)) {
        await this.request(`${DRIVE_API}/files/${duplicate.id}`, { method: "DELETE" }).catch(() => undefined);
      }
      return;
    }

    const metadata = {
      name: remoteName(captureId, file.name),
      parents: [folderId],
      appProperties: { wailsLicenseId: licenseId, wailsCaptureId: captureId, wailsFile: file.name },
    };
    const boundary = `wails-${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}`;
    const body = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n`),
      Buffer.from(JSON.stringify(metadata)),
      Buffer.from(`\r\n--${boundary}\r\nContent-Type: ${contentType}\r\n\r\n`),
      file.body,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    await this.request(`${DRIVE_UPLOAD_API}/files?uploadType=multipart`, {
      method: "POST",
      headers: { "Content-Type": `multipart/related; boundary=${boundary}` },
      body: new Uint8Array(body),
    });
  }

  async put(licenseId: string, captureId: string, files: EvidenceUploadFile[]): Promise<void> {
    const folderId = await this.licenseFolderId(licenseId);
    // manifest.json last - it is the commit marker (see EvidenceStore docs).
    const ordered = files.slice().sort((a, b) => Number(a.name === "manifest.json") - Number(b.name === "manifest.json"));
    for (const file of ordered) {
      await this.uploadFile(licenseId, captureId, file, folderId);
    }
  }

  async get(licenseId: string, captureId: string, fileName: EvidenceFileName): Promise<Buffer | null> {
    const files = await this.listFiles(this.captureQuery(licenseId, captureId, fileName));
    const file = files[0];
    if (!file) return null;
    const response = await this.request(`${DRIVE_API}/files/${file.id}?alt=media`, { method: "GET" });
    return Buffer.from(await response.arrayBuffer());
  }

  async delete(licenseId: string, captureId: string): Promise<void> {
    const files = await this.listFiles(this.captureQuery(licenseId, captureId));
    for (const file of files) {
      await this.request(`${DRIVE_API}/files/${file.id}`, { method: "DELETE" });
    }
  }

  async list(): Promise<StoredCapture[]> {
    // Only manifests are enumerated: a capture without one was never committed, and counting it
    // as present would make the orphan sweep delete an upload that is still in flight.
    const files = await this.listFiles(
      "appProperties has { key='wailsFile' and value='manifest.json' } and trashed = false",
    );
    const captures: StoredCapture[] = [];
    for (const file of files) {
      const licenseId = file.appProperties?.wailsLicenseId;
      const captureId = file.appProperties?.wailsCaptureId;
      if (!licenseId || !captureId) continue;
      captures.push({ licenseId, captureId, createdAt: new Date(file.createdTime ?? 0) });
    }
    return captures;
  }
}
