import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { state, dbMock } = vi.hoisted(() => {
  const state = {
    account: null as Record<string, any> | null,
    licensed: false,
    updates: [] as unknown[],
  };
  const dbMock = {
    account: {
      findFirst: vi.fn(async () => state.account),
      findMany: vi.fn(async () => (state.account ? [{ userId: state.account.userId }] : [])),
      update: vi.fn(async ({ data }: any) => {
        state.updates.push(data);
        return data;
      }),
    },
    license: { findFirst: vi.fn(async () => (state.licensed ? { id: "l1" } : null)) },
  };
  return { state, dbMock };
});

vi.mock("@wails/database", () => ({ db: dbMock }));

import { joinDiscordGuild } from "./discord-guild-join.js";

const NOW = new Date("2026-10-04T12:00:00Z");
const GUILD = "223456789012345678";
const env = { ...process.env };

function account(overrides: Record<string, unknown> = {}) {
  return {
    id: "acc-1",
    userId: "user-1",
    accountId: "100000000000000001",
    accessToken: "access",
    refreshToken: "refresh",
    accessTokenExpiresAt: new Date("2026-10-08T00:00:00Z"),
    scope: "identify,email,guilds.join",
    ...overrides,
  };
}

function discord(...statuses: Array<{ status: number; body?: unknown }>) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const next = statuses.shift() ?? { status: 500 };
    return { ok: next.status < 300, status: next.status, json: async () => next.body } as Response;
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}

beforeEach(() => {
  process.env.DISCORD_BOT_TOKEN = "bot-token";
  process.env.DISCORD_GUILD_ID = GUILD;
  process.env.DISCORD_CLIENT_ID = "123456789012345678";
  process.env.DISCORD_CLIENT_SECRET = "client-secret";
  delete process.env.DISCORD_CUSTOMER_ROLE_ID;
  state.account = account();
  state.licensed = false;
  state.updates = [];
});

afterEach(() => {
  process.env = { ...env };
});

describe("joinDiscordGuild", () => {
  it("adds the user with the bot token and the user's access token", async () => {
    const { calls, fetchImpl } = discord({ status: 201 });
    expect(await joinDiscordGuild("user-1", { now: NOW, fetchImpl })).toBe("joined");
    expect(calls[0]!.url).toBe(`https://discord.com/api/v10/guilds/${GUILD}/members/100000000000000001`);
    expect(calls[0]!.init.method).toBe("PUT");
    expect((calls[0]!.init.headers as Record<string, string>).authorization).toBe("Bot bot-token");
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ access_token: "access" });
  });

  it("gives a customer the customer role on join", async () => {
    state.licensed = true;
    const { calls, fetchImpl } = discord({ status: 201 });
    await joinDiscordGuild("user-1", { now: NOW, fetchImpl });
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ access_token: "access", roles: ["1507720359284051978"] });
  });

  it("treats an existing member as done", async () => {
    const { fetchImpl } = discord({ status: 204 });
    expect(await joinDiscordGuild("user-1", { now: NOW, fetchImpl })).toBe("already_member");
  });

  it("does nothing without the guilds.join grant", async () => {
    state.account = account({ scope: "identify,email" });
    const { calls, fetchImpl } = discord();
    expect(await joinDiscordGuild("user-1", { now: NOW, fetchImpl })).toBe("scope_missing");
    expect(calls).toHaveLength(0);
  });

  it("refreshes an expired token, stores it and then joins", async () => {
    state.account = account({ accessTokenExpiresAt: new Date("2026-10-01T00:00:00Z") });
    const { calls, fetchImpl } = discord(
      { status: 200, body: { access_token: "fresh", refresh_token: "refresh-2", expires_in: 604800, scope: "identify email guilds.join" } },
      { status: 201 },
    );
    expect(await joinDiscordGuild("user-1", { now: NOW, fetchImpl })).toBe("joined");
    expect(calls[0]!.url).toBe("https://discord.com/api/v10/oauth2/token");
    expect(state.updates[0]).toMatchObject({ accessToken: "fresh", refreshToken: "refresh-2", scope: "identify,email,guilds.join" });
    expect(JSON.parse(String(calls[1]!.init.body))).toEqual({ access_token: "fresh" });
  });

  it("gives up when the refresh is refused", async () => {
    state.account = account({ accessTokenExpiresAt: new Date("2026-10-01T00:00:00Z") });
    const { calls, fetchImpl } = discord({ status: 400 });
    expect(await joinDiscordGuild("user-1", { now: NOW, fetchImpl })).toBe("token_unavailable");
    expect(calls).toHaveLength(1);
  });

  it("stays off without the bot configuration", async () => {
    delete process.env.DISCORD_GUILD_ID;
    const { calls, fetchImpl } = discord();
    expect(await joinDiscordGuild("user-1", { now: NOW, fetchImpl })).toBe("not_configured");
    expect(calls).toHaveLength(0);
  });
});
