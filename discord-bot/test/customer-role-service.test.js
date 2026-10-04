const assert = require("node:assert/strict");
const test = require("node:test");
const { loadConfig } = require("../src/config");
const { CustomerRoleService } = require("../src/customer-role-service");

const ROLE = "1507720359284051978";
const GUILD = "223456789012345678";
const BASE_ENV = {
  DISCORD_TOKEN: "token",
  DISCORD_CLIENT_ID: "123456789012345678",
  DISCORD_GUILD_ID: GUILD,
  WAILS_API_BASE_URL: "https://api.example.test/",
  WAILS_API_KEY: "key",
  WAILS_API_SECRET: "secret",
  TRIAL_KEY_BOT_SECRET: "x".repeat(40),
};
const silent = { log() {}, warn() {}, error() {} };

function fakeMember(id, roles = [], bot = false) {
  const set = new Set(roles);
  const member = {
    id,
    user: { bot },
    guild: { id: GUILD },
    calls: [],
    roles: {
      cache: { has: (roleId) => set.has(roleId) },
      add: async (roleId) => { set.add(roleId); member.calls.push(["add", roleId]); },
      remove: async (roleId) => { set.delete(roleId); member.calls.push(["remove", roleId]); },
    },
  };
  return member;
}

function fakeClient(members, { cached = false } = {}) {
  const all = new Map(members.map((member) => [member.id, member]));
  const guild = {
    id: GUILD,
    memberCount: members.length,
    fetches: 0,
    members: {
      cache: cached ? all : new Map(),
      fetch: async () => { guild.fetches += 1; return all; },
    },
  };
  return { guild, guilds: { cache: new Map([[GUILD, guild]]) } };
}

function panel(response) {
  const requests = [];
  const fetchImpl = async (url, init) => {
    requests.push({ url, init });
    if (response instanceof Error) throw response;
    return { ok: response.status === 200, status: response.status, json: async () => response.body };
  };
  return { requests, fetchImpl };
}

test("defaults to the Wails customer role and can be switched off", () => {
  assert.equal(loadConfig(BASE_ENV).customerRole.roleId, ROLE);
  assert.equal(loadConfig({ ...BASE_ENV, CUSTOMER_ROLE_ID: "off" }).customerRole.roleId, null);
  assert.equal(loadConfig(BASE_ENV).customerRole.syncMs, 5 * 60_000);
});

test("adds the role to customers and removes it from everyone else", async () => {
  const customer = fakeMember("100000000000000001");
  const kept = fakeMember("100000000000000002", [ROLE]);
  const expired = fakeMember("100000000000000003", [ROLE]);
  const bot = fakeMember("100000000000000004", [ROLE], true);
  const { requests, fetchImpl } = panel({ status: 200, body: { discordIds: ["100000000000000001", "100000000000000002"] } });
  const service = new CustomerRoleService({ client: fakeClient([customer, kept, expired, bot]), config: loadConfig(BASE_ENV), fetchImpl, logger: silent });

  assert.deepEqual(await service.sync(), { skipped: false, added: 1, removed: 1 });
  assert.equal(requests[0].url, "https://api.example.test/internal/customer-discord-ids");
  assert.equal(requests[0].init.headers["x-trial-key-secret"], "x".repeat(40));
  assert.deepEqual(customer.calls, [["add", ROLE]]);
  assert.deepEqual(kept.calls, []);
  assert.deepEqual(expired.calls, [["remove", ROLE]]);
  assert.deepEqual(bot.calls, []);
});

test("uses a complete member cache instead of a rate-limited second fetch", async () => {
  const customer = fakeMember("100000000000000001");
  const client = fakeClient([customer], { cached: true });
  const { fetchImpl } = panel({ status: 200, body: { discordIds: ["100000000000000001"] } });
  const service = new CustomerRoleService({ client, config: loadConfig(BASE_ENV), fetchImpl, logger: silent });
  assert.deepEqual(await service.sync(), { skipped: false, added: 1, removed: 0 });
  assert.equal(client.guild.fetches, 0);
});

test("never removes roles when the panel cannot answer", async () => {
  for (const response of [new Error("down"), { status: 503, body: { error: "x" } }, { status: 200, body: { discordIds: "nope" } }]) {
    const holder = fakeMember("100000000000000003", [ROLE]);
    const { fetchImpl } = panel(response);
    const service = new CustomerRoleService({ client: fakeClient([holder]), config: loadConfig(BASE_ENV), fetchImpl, logger: silent });
    assert.equal((await service.sync()).skipped, true);
    assert.deepEqual(holder.calls, []);
  }
});

test("an empty customer list does not strip existing holders", async () => {
  const holder = fakeMember("100000000000000003", [ROLE]);
  const { fetchImpl } = panel({ status: 200, body: { discordIds: [] } });
  const service = new CustomerRoleService({ client: fakeClient([holder]), config: loadConfig(BASE_ENV), fetchImpl, logger: silent });
  assert.deepEqual(await service.sync(), { skipped: false, added: 0, removed: 0 });
  assert.deepEqual(holder.calls, []);
});

test("a customer who joins later gets the role on join", async () => {
  const { fetchImpl } = panel({ status: 200, body: { discordIds: ["100000000000000001"] } });
  const service = new CustomerRoleService({ client: fakeClient([]), config: loadConfig(BASE_ENV), fetchImpl, logger: silent });
  await service.sync();
  const joined = fakeMember("100000000000000001");
  const stranger = fakeMember("100000000000000009");
  assert.equal(await service.handleMemberAdd(joined), true);
  assert.equal(await service.handleMemberAdd(stranger), false);
  assert.deepEqual(joined.calls, [["add", ROLE]]);
  assert.deepEqual(stranger.calls, []);
});

test("stays off without the bot secret", () => {
  const env = { ...BASE_ENV };
  delete env.TRIAL_KEY_BOT_SECRET;
  const service = new CustomerRoleService({ client: fakeClient([]), config: loadConfig(env), fetchImpl: async () => { throw new Error("no"); }, logger: silent });
  assert.equal(service.configured, false);
  assert.equal(service.start(), false);
});
