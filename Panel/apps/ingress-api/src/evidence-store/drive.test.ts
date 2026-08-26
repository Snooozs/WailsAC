import { describe, it, expect, vi } from "vitest";
import { DriveEvidenceStore } from "./drive.js";
import { EvidenceStoreError } from "./types.js";

/**
 * The Drive adapter is exercised against an in-memory stand-in for the real API rather than a
 * per-call fetch mock: the properties that matter (manifest written last, a retry replacing
 * instead of duplicating, folders resolved once) are only visible in the resulting state.
 */

type FakeFile = {
  id: string;
  name: string;
  mimeType?: string;
  parents: string[];
  appProperties: Record<string, string>;
  media: Buffer;
  createdTime: string;
};

function createFakeDrive(options: { failFirstUploadWith?: number } = {}) {
  const files = new Map<string, FakeFile>();
  const requests: { method: string; url: string }[] = [];
  const uploadOrder: string[] = [];
  let tokenRequests = 0;
  let nextId = 1;
  let uploadFailuresLeft = options.failFirstUploadWith ? 1 : 0;

  const matchesQuery = (file: FakeFile, query: string): boolean => {
    const nameMatch = /name = '([^']+)'/.exec(query);
    if (nameMatch && file.name !== nameMatch[1]!) return false;
    const parentMatch = /'([^']+)' in parents/.exec(query);
    if (parentMatch && !file.parents.includes(parentMatch[1]!)) return false;
    if (query.includes("mimeType = 'application/vnd.google-apps.folder'")
      && file.mimeType !== "application/vnd.google-apps.folder") return false;
    for (const [, key, value] of query.matchAll(/appProperties has \{ key='([^']+)' and value='([^']+)' \}/g)) {
      if (file.appProperties[key!] !== value) return false;
    }
    return true;
  };

  const parseMultipart = (body: Buffer): { metadata: Record<string, unknown>; media: Buffer } => {
    const text = body.toString("latin1");
    const metadataStart = text.indexOf("\r\n\r\n") + 4;
    const metadataEnd = text.indexOf("\r\n--", metadataStart);
    const metadata = JSON.parse(text.slice(metadataStart, metadataEnd)) as Record<string, unknown>;
    const mediaStart = text.indexOf("\r\n\r\n", metadataEnd) + 4;
    const mediaEnd = text.lastIndexOf("\r\n--");
    return { metadata, media: body.subarray(mediaStart, mediaEnd) };
  };

  const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = typeof input === "string" ? input : input.toString();
    const method = init?.method ?? "GET";
    requests.push({ method, url });

    if (url.startsWith("https://oauth2.googleapis.com/token")) {
      tokenRequests += 1;
      return new Response(JSON.stringify({ access_token: `token-${tokenRequests}`, expires_in: 3600 }), { status: 200 });
    }
    if ((init?.headers as Headers | undefined)?.get("Authorization") !== `Bearer token-${tokenRequests}`) {
      return new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 });
    }

    if (url.includes("/upload/drive/v3/files")) {
      if (uploadFailuresLeft > 0) {
        uploadFailuresLeft -= 1;
        return new Response(JSON.stringify({ error: { message: "rateLimitExceeded" } }), { status: options.failFirstUploadWith });
      }
      const body = Buffer.from(init?.body as Uint8Array);
      const patchMatch = /\/upload\/drive\/v3\/files\/([^?]+)\?uploadType=media/.exec(url);
      if (patchMatch) {
        const existing = files.get(patchMatch[1]!)!;
        existing.media = body;
        uploadOrder.push(existing.appProperties.wailsFile!);
        return new Response(JSON.stringify({ id: existing.id }), { status: 200 });
      }
      const { metadata, media } = parseMultipart(body);
      const id = `file-${nextId++}`;
      const appProperties = metadata.appProperties as Record<string, string>;
      files.set(id, {
        id,
        name: metadata.name as string,
        parents: metadata.parents as string[],
        appProperties,
        media,
        createdTime: new Date(1_700_000_000_000 + nextId).toISOString(),
      });
      uploadOrder.push(appProperties.wailsFile!);
      return new Response(JSON.stringify({ id }), { status: 200 });
    }

    const downloadMatch = /\/drive\/v3\/files\/([^?]+)\?alt=media/.exec(url);
    if (downloadMatch) {
      const file = files.get(downloadMatch[1]!);
      if (!file) return new Response("", { status: 404 });
      return new Response(new Uint8Array(file.media), { status: 200 });
    }

    if (method === "DELETE") {
      const id = /\/drive\/v3\/files\/([^?]+)$/.exec(url)![1]!;
      files.delete(id);
      return new Response(null, { status: 204 });
    }

    if (method === "POST" && url === "https://www.googleapis.com/drive/v3/files") {
      const metadata = JSON.parse(init!.body as string) as Record<string, unknown>;
      const id = `folder-${nextId++}`;
      files.set(id, {
        id,
        name: metadata.name as string,
        mimeType: metadata.mimeType as string,
        parents: metadata.parents as string[],
        appProperties: {},
        media: Buffer.alloc(0),
        createdTime: new Date(1_700_000_000_000 + nextId).toISOString(),
      });
      return new Response(JSON.stringify({ id }), { status: 200 });
    }

    const query = new URL(url).searchParams.get("q") ?? "";
    const matched = [...files.values()].filter((file) => matchesQuery(file, query));
    return new Response(JSON.stringify({
      files: matched.map((file) => ({
        id: file.id,
        name: file.name,
        createdTime: file.createdTime,
        appProperties: file.appProperties,
      })),
    }), { status: 200 });
  });

  return { files, requests, uploadOrder, fetchImpl, tokenCount: () => tokenRequests };
}

function createStore(fake: ReturnType<typeof createFakeDrive>) {
  return new DriveEvidenceStore({
    clientId: "client",
    clientSecret: "secret",
    refreshToken: "refresh",
    rootFolderName: "WailsAC-Evidence",
    fetchImpl: fake.fetchImpl as unknown as typeof fetch,
  });
}

const capture = [
  { name: "clip.webm" as const, body: Buffer.from("video-bytes") },
  { name: "screenshot.webp" as const, body: Buffer.from("image-bytes") },
  { name: "manifest.json" as const, body: Buffer.from('{"captureId":"1-2-3"}') },
];

describe("DriveEvidenceStore", () => {
  it("uploads manifest.json last so an interrupted put stays invisible", async () => {
    const fake = createFakeDrive();
    await createStore(fake).put("license1", "1-2-3", capture);
    expect(fake.uploadOrder.at(-1)).toBe("manifest.json");
    expect(fake.uploadOrder).toHaveLength(3);
  });

  it("stores every file under the license folder with lookup properties", async () => {
    const fake = createFakeDrive();
    await createStore(fake).put("license1", "1-2-3", capture);
    const stored = [...fake.files.values()].filter((file) => file.appProperties.wailsCaptureId === "1-2-3");
    expect(stored.map((file) => file.name).sort()).toEqual([
      "1-2-3__clip.webm",
      "1-2-3__manifest.json",
      "1-2-3__screenshot.webp",
    ]);
    const licenseFolder = [...fake.files.values()].find((file) => file.name === "license1");
    expect(licenseFolder).toBeDefined();
    for (const file of stored) expect(file.parents).toEqual([licenseFolder!.id]);
  });

  it("replaces the media on a retried put instead of duplicating the capture", async () => {
    const fake = createFakeDrive();
    const store = createStore(fake);
    await store.put("license1", "1-2-3", capture);
    await store.put("license1", "1-2-3", [
      { name: "clip.webm" as const, body: Buffer.from("second-attempt") },
      ...capture.slice(1),
    ]);
    const clips = [...fake.files.values()].filter((file) => file.appProperties.wailsFile === "clip.webm");
    expect(clips).toHaveLength(1);
    expect(clips[0]!.media.toString()).toBe("second-attempt");
  });

  it("resolves the root and license folders once across captures", async () => {
    const fake = createFakeDrive();
    const store = createStore(fake);
    await store.put("license1", "1-2-3", capture);
    await store.put("license1", "4-5-6", capture);
    const folderCreates = fake.requests.filter(
      (request) => request.method === "POST" && request.url === "https://www.googleapis.com/drive/v3/files",
    );
    expect(folderCreates).toHaveLength(2); // root + one license folder, not one pair per capture
    expect(fake.tokenCount()).toBe(1);
  });

  it("reads back a stored file and reports a missing one as null", async () => {
    const fake = createFakeDrive();
    const store = createStore(fake);
    await store.put("license1", "1-2-3", capture);
    expect((await store.get("license1", "1-2-3", "clip.webm"))?.toString()).toBe("video-bytes");
    expect(await store.get("license1", "9-9-9", "clip.webm")).toBeNull();
  });

  it("deletes every file belonging to a capture", async () => {
    const fake = createFakeDrive();
    const store = createStore(fake);
    await store.put("license1", "1-2-3", capture);
    await store.put("license1", "4-5-6", capture);
    await store.delete("license1", "1-2-3");
    const remaining = [...fake.files.values()].filter((file) => file.appProperties.wailsCaptureId);
    expect(remaining.map((file) => file.appProperties.wailsCaptureId)).toEqual(["4-5-6", "4-5-6", "4-5-6"]);
  });

  it("lists one entry per committed capture, keyed off the manifest", async () => {
    const fake = createFakeDrive();
    const store = createStore(fake);
    await store.put("license1", "1-2-3", capture);
    await store.put("license2", "4-5-6", capture);
    const listed = await store.list();
    expect(listed.map((entry) => `${entry.licenseId}:${entry.captureId}`).sort()).toEqual([
      "license1:1-2-3",
      "license2:4-5-6",
    ]);
    expect(listed[0]!.createdAt).toBeInstanceOf(Date);
  });

  it("classifies a rate-limited upload as retryable", async () => {
    const fake = createFakeDrive({ failFirstUploadWith: 429 });
    await expect(createStore(fake).put("license1", "1-2-3", capture)).rejects.toMatchObject({
      name: "EvidenceStoreError",
      retryable: true,
    });
  });

  it("classifies a revoked refresh token as permanent", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 }));
    const store = new DriveEvidenceStore({
      clientId: "client",
      clientSecret: "secret",
      refreshToken: "revoked",
      rootFolderName: "WailsAC-Evidence",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    await expect(store.put("license1", "1-2-3", capture)).rejects.toMatchObject({ retryable: false });
  });

  it("refuses identifiers that could break out of a Drive query", async () => {
    const fake = createFakeDrive();
    await expect(createStore(fake).get("license1' or name != '", "1-2-3", "clip.webm"))
      .rejects.toBeInstanceOf(EvidenceStoreError);
  });
});
