const assert = require("node:assert/strict");
const test = require("node:test");
const { loadConfig } = require("../src/config");
const { TRIAL_CREATE_ID, TrialService } = require("../src/trial-service");

const NOW = Date.parse("2026-10-05T12:00:00Z");
const DAY_MS = 24 * 60 * 60 * 1000;
const BASE_ENV = {
  DISCORD_TOKEN: "token",
  DISCORD_CLIENT_ID: "123456789012345678",
  VERIFIED_ROLE_ID: "523456789012345678",
  WAILS_API_BASE_URL: "https://api.example.test/",
  WAILS_API_KEY: "key",
  WAILS_API_SECRET: "secret",
  TRIAL_KEY_BOT_SECRET: "x".repeat(40),
};

function fakeInteraction({ userId = "623456789012345678", accountAgeDays = 400, verified = true } = {}) {
  const calls = { replies: [], deferred: 0, edits: [] };
  return {
    calls,
    customId: TRIAL_CREATE_ID,
    user: { id: userId, createdTimestamp: NOW - accountAgeDays * DAY_MS },
    member: { roles: { cache: { has: (roleId) => verified && roleId === BASE_ENV.VERIFIED_ROLE_ID } } },
    reply: async (payload) => calls.replies.push(payload),
    deferReply: async () => {
      calls.deferred += 1;
    },
    editReply: async (payload) => calls.edits.push(payload),
  };
}

function fakeFetch(status, body) {
  const requests = [];
  const impl = async (url, init) => {
    requests.push({ url, init });
    return { ok: status >= 200 && status < 300, status, json: async () => body };
  };
  return { impl, requests };
}

function service(fetchImpl, env = {}) {
  return new TrialService({ config: loadConfig({ ...BASE_ENV, ...env }), fetchImpl, now: () => NOW });
}

test("a click mints a key through the panel with the shared secret and the clicker's Discord ID", async () => {
  const fetchMock = fakeFetch(201, {
    code: "REDEEM-AAAA-BBBB-CCCC",
    redeemBy: "2026-10-05T13:00:00.000Z",
    licenseExpiresAt: "2026-10-31T22:59:59.000Z",
    remaining: 3,
  });
  const interaction = fakeInteraction();
  assert.equal(await service(fetchMock.impl).handleButton(interaction), true);

  assert.equal(fetchMock.requests.length, 1);
  const [{ url, init }] = fetchMock.requests;
  assert.equal(url, "https://api.example.test/internal/trial-keys");
  assert.equal(init.headers["x-trial-key-secret"], BASE_ENV.TRIAL_KEY_BOT_SECRET);
  assert.deepEqual(JSON.parse(init.body), { discordId: "623456789012345678" });
  assert.equal(interaction.calls.deferred, 1);
  const embed = interaction.calls.edits[0].embeds[0].toJSON();
  assert.match(embed.description, /REDEEM-AAAA-BBBB-CCCC/);
});

test("unverified members and fresh Discord accounts never reach the panel", async () => {
  const fetchMock = fakeFetch(201, {});
  const trial = service(fetchMock.impl);

  const unverified = fakeInteraction({ verified: false });
  await trial.handleButton(unverified);
  assert.match(unverified.calls.replies[0].content, /verify/i);

  const fresh = fakeInteraction({ accountAgeDays: 2 });
  await trial.handleButton(fresh);
  assert.match(fresh.calls.replies[0].content, /7 days/);

  assert.equal(fetchMock.requests.length, 0);
});

test("a second click within the cooldown does not call the panel again", async () => {
  const fetchMock = fakeFetch(200, { code: "REDEEM-AAAA-BBBB-CCCC", redeemBy: null, licenseExpiresAt: null, remaining: 2 });
  const trial = service(fetchMock.impl);
  await trial.handleButton(fakeInteraction());
  const second = fakeInteraction();
  await trial.handleButton(second);
  assert.equal(fetchMock.requests.length, 1);
  assert.match(second.calls.replies[0].content, /wait/i);
});

test("panel refusals are shown as readable messages", async () => {
  const limited = fakeInteraction();
  await service(fakeFetch(429, { error: "trial_limit_reached", limit: 3 }).impl).handleButton(limited);
  assert.match(limited.calls.edits[0], /maximum of 3 trial licenses/);

  const ended = fakeInteraction();
  await service(fakeFetch(410, { error: "campaign_ended" }).impl).handleButton(ended);
  assert.match(ended.calls.edits[0], /ended/);
});

test("other buttons are left to the ticket service", async () => {
  const fetchMock = fakeFetch(201, {});
  const interaction = { ...fakeInteraction(), customId: "wails_ticket_create" };
  assert.equal(await service(fetchMock.impl).handleButton(interaction), false);
  assert.equal(fetchMock.requests.length, 0);
});

test("without a secret the trial stays off and the button says so", async () => {
  const fetchMock = fakeFetch(201, {});
  const trial = service(fetchMock.impl, { TRIAL_KEY_BOT_SECRET: "" });
  assert.equal(trial.configured, false);
  const interaction = fakeInteraction();
  await trial.handleButton(interaction);
  assert.match(interaction.calls.replies[0].content, /not available/);
  assert.equal(fetchMock.requests.length, 0);
});
