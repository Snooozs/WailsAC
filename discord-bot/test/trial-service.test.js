const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { loadConfig } = require("../src/config");
const { TRIAL_END_EN, TRIAL_ENDS_AT } = require("../src/support-knowledge");
const { TRIAL_CREATE_ID, TrialService, trialPanel } = require("../src/trial-service");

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
    licenseExpiresAt: "2026-12-31T22:59:59.000Z",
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

const BOT_ID = "923456789012345678";
const GUILD_ID = "823456789012345678";
const OWNER_ID = "723456789012345678";

function fakeMessage(id, { author = BOT_ID, description = "Wails is **free until October 31**.", disabled = false, customId = TRIAL_CREATE_ID } = {}) {
  const message = {
    id,
    author: { id: author },
    embeds: [{ description }],
    components: [{ components: [{ customId, disabled }] }],
    edits: [],
    async edit(payload) {
      message.edits.push(payload);
      message.embeds = payload.embeds.map((embed) => embed.toJSON());
      message.components = payload.components.map((row) => ({
        components: row.toJSON().components.map((component) => ({ customId: component.custom_id, disabled: Boolean(component.disabled) })),
      }));
    },
  };
  return message;
}

function fakeChannel(id, messages, { readable = true } = {}) {
  const byId = new Map(messages.map((message) => [message.id, message]));
  const channel = {
    id,
    scans: 0,
    isTextBased: () => true,
    isThread: () => false,
    permissionsFor: () => ({ has: () => readable }),
    remove: (messageId) => byId.delete(messageId),
    messages: {
      fetch: async (query) => {
        if (typeof query === "string") {
          if (!byId.has(query)) throw Object.assign(new Error("Unknown Message"), { code: 10008 });
          return byId.get(query);
        }
        channel.scans += 1;
        return new Map(byId);
      },
    },
  };
  return channel;
}

function fakeClient(channels) {
  const byId = new Map(channels.map((channel) => [channel.id, channel]));
  const guild = { members: { me: { id: BOT_ID } }, channels: { fetch: async () => new Map(byId) } };
  return {
    user: { id: BOT_ID },
    guilds: {
      fetch: async (id) => {
        assert.equal(id, GUILD_ID);
        return guild;
      },
      cache: new Map([[GUILD_ID, guild]]),
    },
    channels: {
      fetch: async (id) => {
        if (!byId.has(id)) throw Object.assign(new Error("Unknown Channel"), { code: 10003 });
        return byId.get(id);
      },
    },
  };
}

function panelService(now, panelsPath) {
  const config = loadConfig({ ...BASE_ENV, DISCORD_GUILD_ID: GUILD_ID, BOT_OWNER_ID: OWNER_ID });
  return new TrialService({ config, fetchImpl: fakeFetch(201, {}).impl, now: typeof now === "function" ? now : () => now, panelsPath });
}

function tempPanelsPath(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wails-trial-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, "trial-panels.json");
}

const savedPanels = (panelsPath) => JSON.parse(fs.readFileSync(panelsPath, "utf8"));

test("the trial panel names the end date while the trial runs and turns its button off afterwards", () => {
  const during = trialPanel(NOW);
  assert.match(during.embeds[0].data.description, new RegExp(`free until ${TRIAL_END_EN}`));
  assert.equal(during.components[0].components[0].data.disabled, false);

  const after = trialPanel(TRIAL_ENDS_AT + 1);
  assert.ok(after.embeds[0].data.description.includes(`ended on **${TRIAL_END_EN}**`));
  assert.equal(after.components[0].components[0].data.disabled, true);
});

test("a panel posted before it was recorded is found once, updated and remembered", async (t) => {
  const panelsPath = tempPanelsPath(t);
  const panel = fakeMessage("100000000000000001");
  const fromMember = fakeMessage("100000000000000002", { author: "111111111111111111" });
  const ticketPanel = fakeMessage("100000000000000003", { customId: "wails_ticket_create" });
  const trialChannel = fakeChannel("200000000000000001", [panel, fromMember, ticketPanel]);
  const hiddenChannel = fakeChannel("200000000000000002", [fakeMessage("100000000000000004")], { readable: false });
  const client = fakeClient([trialChannel, hiddenChannel]);

  assert.deepEqual(await panelService(NOW, panelsPath).refreshPanels(client), { panels: 1, edited: 1 });
  assert.match(panel.embeds[0].description, new RegExp(`free until ${TRIAL_END_EN}`));
  assert.equal(panel.edits[0].files.length, 1);
  assert.deepEqual(panel.edits[0].attachments, []);
  assert.equal(fromMember.edits.length + ticketPanel.edits.length, 0);
  assert.equal(hiddenChannel.scans, 0);
  assert.deepEqual(savedPanels(panelsPath), {
    version: 1,
    scanned: true,
    panels: [{ channelId: trialChannel.id, messageId: panel.id }],
  });

  assert.deepEqual(await panelService(NOW, panelsPath).refreshPanels(client), { panels: 1, edited: 0 });
  assert.equal(trialChannel.scans, 1);

  assert.deepEqual(await panelService(TRIAL_ENDS_AT + 60_000, panelsPath).refreshPanels(client), { panels: 1, edited: 1 });
  assert.equal(panel.components[0].components[0].disabled, true);
  assert.equal(trialChannel.scans, 1);

  trialChannel.remove(panel.id);
  assert.deepEqual(await panelService(TRIAL_ENDS_AT + 60_000, panelsPath).refreshPanels(client), { panels: 0, edited: 0 });
  assert.deepEqual(savedPanels(panelsPath).panels, []);
});

test("a panel posted with /trialsetup is recorded and needs no scan", async (t) => {
  const panelsPath = tempPanelsPath(t);
  const sent = [];
  const channel = {
    id: "200000000000000003",
    isTextBased: () => true,
    send: async (payload) => {
      sent.push(payload);
      return { id: "100000000000000005" };
    },
  };
  const replies = [];
  const trial = panelService(NOW, panelsPath);
  await trial.setupPanel(
    { user: { id: OWNER_ID }, member: {}, channel, reply: async (payload) => replies.push(payload) },
    null,
  );
  assert.equal(sent.length, 1);
  assert.match(sent[0].embeds[0].data.description, new RegExp(TRIAL_END_EN));
  assert.match(replies[0].content, /Trial panel sent/);
  await trial.panelQueue;
  assert.deepEqual(savedPanels(panelsPath).panels, [{ channelId: channel.id, messageId: "100000000000000005" }]);
});

test("the running bot turns the panel off within ten minutes of the trial end", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const panelsPath = tempPanelsPath(t);
  const panel = fakeMessage("100000000000000006");
  const client = fakeClient([fakeChannel("200000000000000004", [panel])]);
  let now = TRIAL_ENDS_AT - 5 * 60_000;
  const trial = panelService(() => now, panelsPath);

  trial.startPanelRefresh(client);
  await trial.panelQueue;
  assert.equal(panel.edits.length, 1);
  assert.equal(panel.components[0].components[0].disabled, false);

  t.mock.timers.tick(10 * 60_000);
  await trial.panelQueue;
  assert.equal(panel.edits.length, 1, "no edit while the trial still runs");

  now = TRIAL_ENDS_AT + 1;
  t.mock.timers.tick(10 * 60_000);
  await trial.panelQueue;
  assert.equal(panel.edits.length, 2);
  assert.equal(panel.components[0].components[0].disabled, true);

  t.mock.timers.tick(10 * 60_000);
  await trial.panelQueue;
  assert.equal(panel.edits.length, 2, "nothing more to do once it is off");
  trial.stopPanelRefresh();
});

test("a panel that cannot be edited is kept and tried again at the next check", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  t.mock.method(console, "error", () => {});
  const panelsPath = tempPanelsPath(t);
  const panel = fakeMessage("100000000000000007");
  const edit = panel.edit;
  let failures = 1;
  panel.edit = async (payload) => {
    if (failures-- > 0) throw Object.assign(new Error("Missing Access"), { code: 50001 });
    return edit(payload);
  };
  const client = fakeClient([fakeChannel("200000000000000005", [panel])]);
  const trial = panelService(NOW, panelsPath);

  trial.startPanelRefresh(client);
  await trial.panelQueue;
  assert.equal(panel.edits.length, 0);
  assert.deepEqual(savedPanels(panelsPath), { version: 1, scanned: true, panels: [{ channelId: "200000000000000005", messageId: panel.id }] });

  t.mock.timers.tick(10 * 60_000);
  await trial.panelQueue;
  assert.equal(panel.edits.length, 1);
  trial.stopPanelRefresh();
});
