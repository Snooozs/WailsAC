import type { Server } from "node:http";
import express from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Key = {
  id: string;
  code: string;
  licenseType: string;
  durationDays: number | null;
  redeemedAt: Date | null;
  redeemedByUserId: string | null;
  createdAt: Date;
  redeemBy: Date | null;
  licenseExpiresAt: Date | null;
  discordId: string | null;
};

const { keys, licenses, dbMock } = vi.hoisted(() => {
  const keys: Key[] = [];
  const licenses: Array<Record<string, unknown>> = [];
  const matches = (key: Key, where: Record<string, any>) =>
    Object.entries(where).every(([field, condition]) => {
      const value = (key as Record<string, any>)[field];
      if (condition && typeof condition === "object" && !(condition instanceof Date)) {
        if ("not" in condition) return value !== condition.not;
        if ("gt" in condition) return value instanceof Date && value > condition.gt;
      }
      return value === condition;
    });
  const redemptionKey = {
    count: vi.fn(async ({ where }: any) => keys.filter((key) => matches(key, where)).length),
    findFirst: vi.fn(async ({ where }: any) => keys.filter((key) => matches(key, where)).at(-1) ?? null),
    findUnique: vi.fn(async ({ where }: any) => keys.find((key) => key.code === where.code) ?? null),
    create: vi.fn(async ({ data }: any) => {
      const key: Key = {
        id: `key-${keys.length + 1}`,
        durationDays: null,
        redeemedAt: null,
        redeemedByUserId: null,
        createdAt: new Date(),
        redeemBy: null,
        licenseExpiresAt: null,
        discordId: null,
        ...data,
      };
      keys.push(key);
      return key;
    }),
    updateMany: vi.fn(async ({ where, data }: any) => {
      const hits = keys.filter((key) => matches(key, where));
      for (const key of hits) Object.assign(key, data);
      return { count: hits.length };
    }),
  };
  const tx = { redemptionKey, $queryRaw: vi.fn(async () => [{ "?column?": 1 }]) };
  const dbMock = {
    redemptionKey,
    license: {
      create: vi.fn(async ({ data }: any) => {
        const license = { id: `license-${licenses.length + 1}`, serverName: "My New Server", ...data };
        licenses.push(license);
        return license;
      }),
    },
    $transaction: vi.fn(async (fn: (client: typeof tx) => unknown) => fn(tx)),
  };
  return { keys, licenses, dbMock };
});

vi.mock("@wails/database", () => ({ db: dbMock }));
vi.mock("../serialize.js", () => ({ serializeLicense: (license: unknown) => license }));
vi.mock("../lib/license-configuration.js", () => ({
  defaultLicenseConfiguration: () => ({}),
  defaultLicenseSettings: () => ({}),
}));

import { TRIAL_LICENSES_PER_DISCORD_USER, trialKeysRouter } from "./trial-keys.js";
import { redeemRouter } from "./redeem.js";

const SECRET = "s".repeat(40);
const DISCORD_ID = "623456789012345678";
const CAMPAIGN_END = "2026-10-31T23:59:59+01:00";

let httpServer: Server | null = null;

async function startServer(): Promise<string> {
  const app = express();
  app.use(express.json());
  app.use("/internal", trialKeysRouter);
  app.use("/api", (req, _res, next) => {
    req.user = { id: "user-1", username: "user", email: "user@example.test", isAdmin: false };
    next();
  }, redeemRouter);
  await new Promise<void>((resolve, reject) => {
    httpServer = app.listen(0, "127.0.0.1", (error?: Error) => (error ? reject(error) : resolve()));
  });
  const address = httpServer!.address();
  if (!address || typeof address === "string") throw new Error("missing test listener");
  return `http://127.0.0.1:${address.port}`;
}

function requestKey(baseUrl: string, discordId = DISCORD_ID, secret = SECRET) {
  return fetch(`${baseUrl}/internal/trial-keys`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-trial-key-secret": secret },
    body: JSON.stringify({ discordId }),
  });
}

type TrialKeyBody = { code: string; redeemBy: string; licenseExpiresAt: string; remaining: number };

async function keyBody(response: Response | Promise<Response>): Promise<TrialKeyBody> {
  return (await response).json() as Promise<TrialKeyBody>;
}

function redeem(baseUrl: string, code: string) {
  return fetch(`${baseUrl}/api/redeem`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code }),
  });
}

describe("trial keys", () => {
  beforeEach(() => {
    keys.length = 0;
    licenses.length = 0;
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-10-05T12:00:00Z") });
    process.env.TRIAL_KEY_BOT_SECRET = SECRET;
    process.env.TRIAL_CAMPAIGN_ENDS_AT = CAMPAIGN_END;
  });

  afterEach(async () => {
    vi.useRealTimers();
    delete process.env.TRIAL_KEY_BOT_SECRET;
    delete process.env.TRIAL_CAMPAIGN_ENDS_AT;
    if (!httpServer) return;
    await new Promise<void>((resolve, reject) => httpServer!.close((error) => (error ? reject(error) : resolve())));
    httpServer = null;
  });

  it("rejects a wrong secret and stays off without a configured one", async () => {
    const baseUrl = await startServer();
    expect((await requestKey(baseUrl, DISCORD_ID, "wrong")).status).toBe(401);
    delete process.env.TRIAL_KEY_BOT_SECRET;
    expect((await requestKey(baseUrl)).status).toBe(503);
    expect(keys).toHaveLength(0);
  });

  it("mints a one-hour TRIAL code bound to the Discord user and the campaign end", async () => {
    const baseUrl = await startServer();
    const response = await requestKey(baseUrl);
    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body).toEqual({
      code: expect.stringMatching(/^REDEEM-/),
      redeemBy: "2026-10-05T13:00:00.000Z",
      licenseExpiresAt: new Date(CAMPAIGN_END).toISOString(),
      remaining: TRIAL_LICENSES_PER_DISCORD_USER,
    });
    expect(keys[0]).toMatchObject({ licenseType: "TRIAL", discordId: DISCORD_ID });
  });

  it("returns the still-open code on a second click instead of minting another", async () => {
    const baseUrl = await startServer();
    const first = await keyBody(requestKey(baseUrl));
    const second = await requestKey(baseUrl);
    expect(second.status).toBe(200);
    expect((await keyBody(second)).code).toBe(first.code);
    expect(keys).toHaveLength(1);
  });

  it("stops after the per-user limit of redeemed trials", async () => {
    const baseUrl = await startServer();
    for (let i = 0; i < TRIAL_LICENSES_PER_DISCORD_USER; i += 1) {
      const { code } = await keyBody(requestKey(baseUrl));
      expect((await redeem(baseUrl, code)).status).toBe(201);
    }
    const blocked = await requestKey(baseUrl);
    expect(blocked.status).toBe(429);
    expect(await blocked.json()).toEqual({ error: "trial_limit_reached", limit: TRIAL_LICENSES_PER_DISCORD_USER });
    expect((await requestKey(baseUrl, "723456789012345678")).status).toBe(201);
  });

  it("redeems into a license that ends at the campaign end, not after durationDays", async () => {
    const baseUrl = await startServer();
    const { code } = await keyBody(requestKey(baseUrl));
    expect((await redeem(baseUrl, code)).status).toBe(201);
    expect(licenses[0]).toMatchObject({ licenseType: "TRIAL", expiresAt: new Date(CAMPAIGN_END), ownerId: "user-1" });
  });

  it("refuses a code after its redeem window and frees the slot for a new one", async () => {
    const baseUrl = await startServer();
    const { code } = await keyBody(requestKey(baseUrl));
    vi.setSystemTime(new Date("2026-10-05T13:00:01Z"));
    const late = await redeem(baseUrl, code);
    expect(late.status).toBe(400);
    expect(await late.json()).toEqual({ error: "code_expired" });
    expect(licenses).toHaveLength(0);

    const fresh = await keyBody(requestKey(baseUrl));
    expect(fresh.code).not.toBe(code);
  });

  it("never lets a redeem window run past the campaign end, and closes after it", async () => {
    const baseUrl = await startServer();
    vi.setSystemTime(new Date("2026-10-31T22:30:00Z"));
    const body = await keyBody(requestKey(baseUrl));
    expect(body.redeemBy).toBe(new Date(CAMPAIGN_END).toISOString());

    vi.setSystemTime(new Date("2026-10-31T23:00:00Z"));
    const ended = await requestKey(baseUrl, "723456789012345678");
    expect(ended.status).toBe(410);
  });

  it("leaves admin-created keys without a redeem window unchanged", async () => {
    const baseUrl = await startServer();
    keys.push({
      id: "admin-key",
      code: "REDEEM-ADMN-0000-0001",
      licenseType: "PRO",
      durationDays: 30,
      redeemedAt: null,
      redeemedByUserId: null,
      createdAt: new Date(),
      redeemBy: null,
      licenseExpiresAt: null,
      discordId: null,
    });
    expect((await redeem(baseUrl, "REDEEM-ADMN-0000-0001")).status).toBe(201);
    expect(licenses[0]).toMatchObject({
      licenseType: "PRO",
      expiresAt: new Date(Date.parse("2026-10-05T12:00:00Z") + 30 * 86_400_000),
    });
  });
});
