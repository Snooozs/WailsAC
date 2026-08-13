const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { ChannelType } = require("discord.js");
const { TICKET_CLOSE_ID, TICKET_HUMAN_HANDOFF_ID, TicketService } = require("../src/ticket-service");
const { AI_SUPPORT, HUMAN_SUPPORT, TicketStore } = require("../src/ticket-store");

const GUILD_ID = "123456789012345678";
const AI_CATEGORY_ID = "223456789012345678";
const HUMAN_CATEGORY_ID = "323456789012345678";
const CHANNEL_ID = "423456789012345678";
const OWNER_ID = "523456789012345678";
const BOT_ID = "623456789012345678";
const SUPPORT_ROLE_ID = "723456789012345678";

function config() {
  return {
    ai: { enabled: true },
    discord: {
      verifiedRoleId: "823456789012345678",
      supportRoleIds: [SUPPORT_ROLE_ID],
      adminRoleIds: ["923456789012345678"],
    },
    links: {},
    tickets: {
      aiCategoryId: AI_CATEGORY_ID,
      humanCategoryId: HUMAN_CATEGORY_ID,
      categoryId: null,
      limit: 2,
    },
  };
}

async function fixture(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "wails-ticket-service-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const store = new TicketStore(path.join(directory, "tickets.json"));
  await store.init();
  const rulesGate = { canVerify: async () => ({ ok: true }) };
  const client = { user: { id: BOT_ID }, guilds: { cache: new Map(), fetch: async () => null } };
  const service = new TicketService({ client, config: config(), rulesGate, store });
  return { client, service, store };
}

function ticketChannel({ moveFails = false } = {}) {
  const state = { moves: 0, notifications: [] };
  const channel = {
    id: CHANNEL_ID,
    name: "ticket-owner-abcde",
    type: ChannelType.GuildText,
    parentId: AI_CATEGORY_ID,
    setParent: async (parentId) => {
      state.moves += 1;
      if (moveFails) throw new Error("missing ManageChannels");
      channel.parentId = parentId;
    },
    send: async (payload) => {
      state.notifications.push(payload);
      return { id: "999999999999999999" };
    },
  };
  return { channel, state };
}

function guild(channel) {
  const categories = new Map([
    [AI_CATEGORY_ID, { id: AI_CATEGORY_ID, type: ChannelType.GuildCategory }],
    [HUMAN_CATEGORY_ID, { id: HUMAN_CATEGORY_ID, type: ChannelType.GuildCategory }],
  ]);
  return {
    id: GUILD_ID,
    roles: { everyone: { id: GUILD_ID } },
    channels: {
      cache: categories,
      fetch: async (id) => categories.get(id) || (id === CHANNEL_ID ? channel : null),
    },
  };
}

async function addAiTicket(store) {
  await store.add({
    channelId: CHANNEL_ID,
    guildId: GUILD_ID,
    ownerId: OWNER_ID,
    createdAt: new Date().toISOString(),
    supportMode: AI_SUPPORT,
  });
}

test("button and AI races produce one transition, move, notification, and role ping", async (t) => {
  const { service, store } = await fixture(t);
  await addAiTicket(store);
  const { channel, state } = ticketChannel();
  const activeGuild = guild(channel);
  const input = { guild: activeGuild, channel, actorId: OWNER_ID, member: {}, reason: "user_requested_human" };

  const results = await Promise.all([
    service.handoffTicketToHuman({ ...input, trigger: "button" }),
    service.handoffTicketToHuman({ ...input, trigger: "ai_user_request" }),
  ]);
  assert.deepEqual(results.map((result) => result.status).sort(), ["already_escalated", "transitioned"]);
  assert.equal(store.get(CHANNEL_ID).supportMode, HUMAN_SUPPORT);
  assert.equal(state.moves, 1);
  assert.equal(state.notifications.length, 1);
  assert.equal(state.notifications[0].content.match(new RegExp(`<@&${SUPPORT_ROLE_ID}>`, "g")).length, 1);
  assert.deepEqual(state.notifications[0].allowedMentions.roles, [SUPPORT_ROLE_ID]);
});

test("a failed category move leaves AI disabled and still notifies support", async (t) => {
  const { service, store } = await fixture(t);
  await addAiTicket(store);
  const { channel, state } = ticketChannel({ moveFails: true });
  const result = await service.handoffTicketToHuman({
    guild: guild(channel),
    channel,
    actorId: OWNER_ID,
    member: {},
    trigger: "button",
    reason: "user_requested_human",
  });
  assert.equal(result.status, "transitioned");
  assert.equal(result.categoryMoved, false);
  assert.equal(store.get(CHANNEL_ID).supportMode, HUMAN_SUPPORT);
  assert.equal(service.isAiEnabled(CHANNEL_ID), false);
  assert.equal(state.notifications.length, 1);
});

test("an unrelated member cannot hand off somebody else's ticket", async (t) => {
  const { service, store } = await fixture(t);
  await addAiTicket(store);
  const { channel, state } = ticketChannel();
  const result = await service.handoffTicketToHuman({
    guild: guild(channel),
    channel,
    actorId: "113456789012345678",
    member: {
      permissions: { has: () => false },
      roles: { cache: { has: () => false } },
    },
    trigger: "button",
    reason: "user_requested_human",
  });
  assert.equal(result.status, "permission_denied");
  assert.equal(store.get(CHANNEL_ID).supportMode, AI_SUPPORT);
  assert.equal(state.moves, 0);
  assert.equal(state.notifications.length, 0);
});

test("legacy migration enables AI only for the explicitly configured AI category", async (t) => {
  const { client, service, store } = await fixture(t);
  const unknownChannelId = "133456789012345678";
  await store.add({
    channelId: CHANNEL_ID,
    guildId: GUILD_ID,
    ownerId: OWNER_ID,
    createdAt: new Date().toISOString(),
    supportMode: null,
  });
  await store.add({
    channelId: unknownChannelId,
    guildId: GUILD_ID,
    ownerId: OWNER_ID,
    createdAt: new Date().toISOString(),
    supportMode: null,
  });
  const channels = new Map([
    [CHANNEL_ID, { id: CHANNEL_ID, parentId: AI_CATEGORY_ID }],
    [unknownChannelId, { id: unknownChannelId, parentId: "143456789012345678" }],
  ]);
  client.guilds.cache.set(GUILD_ID, { channels: { fetch: async (id) => channels.get(id) || null } });
  await service.initialize();
  assert.equal(store.get(CHANNEL_ID).supportMode, AI_SUPPORT);
  assert.equal(store.get(unknownChannelId).supportMode, HUMAN_SUPPORT);
});

test("ticket creation keeps the close button and adds human support in the AI category", async (t) => {
  const { service, store } = await fixture(t);
  const sent = [];
  const created = [];
  const category = { id: AI_CATEGORY_ID, type: ChannelType.GuildCategory };
  const channel = {
    id: CHANNEL_ID,
    name: "ticket-owner-abcde",
    type: ChannelType.GuildText,
    send: async (payload) => sent.push(payload),
    toString: () => `<#${CHANNEL_ID}>`,
  };
  const activeGuild = {
    id: GUILD_ID,
    roles: { everyone: { id: GUILD_ID } },
    channels: {
      cache: new Map([[AI_CATEGORY_ID, category]]),
      fetch: async (id) => (id === AI_CATEGORY_ID ? category : null),
      create: async (options) => {
        created.push(options);
        return channel;
      },
    },
  };
  const edits = [];
  const interaction = {
    guild: activeGuild,
    user: {
      id: OWNER_ID,
      username: "Owner",
      tag: "Owner#0001",
      toString: () => `<@${OWNER_ID}>`,
    },
    deferReply: async () => undefined,
    editReply: async (payload) => edits.push(payload),
  };
  await service.createTicket(interaction);

  assert.equal(created.length, 1);
  assert.equal(created[0].parent, AI_CATEGORY_ID);
  assert.equal(store.get(CHANNEL_ID).supportMode, AI_SUPPORT);
  assert.equal(sent.length, 1);
  const buttonIds = sent[0].components[0].toJSON().components.map((button) => button.custom_id);
  assert.deepEqual(buttonIds, [TICKET_CLOSE_ID, TICKET_HUMAN_HANDOFF_ID]);
  assert.deepEqual(sent[0].allowedMentions.roles, []);
  assert.equal(sent[0].content.includes(`<@&${SUPPORT_ROLE_ID}>`), false);
  assert.equal(edits.length, 1);
});

test("existing close-ticket and verification behavior remains available", async (t) => {
  const { service, store } = await fixture(t);
  await addAiTicket(store);
  let deleted = 0;
  const closeOrder = [];
  const channel = {
    id: CHANNEL_ID,
    name: "ticket-owner-abcde",
    type: ChannelType.GuildText,
    delete: async () => { closeOrder.push("delete"); deleted += 1; },
  };
  const closeInteraction = {
    channel,
    user: { id: OWNER_ID, tag: "Owner#0001" },
    member: {},
    deferReply: async () => undefined,
    editReply: async () => { closeOrder.push("editReply"); },
    reply: async () => undefined,
  };
  await service.closeTicket(closeInteraction);
  assert.equal(deleted, 1);
  assert.deepEqual(closeOrder, ["editReply", "delete"]);
  assert.equal(store.get(CHANNEL_ID), null);

  let roleAdds = 0;
  const verificationRole = { id: config().discord.verifiedRoleId };
  const verifyInteraction = {
    user: { id: OWNER_ID },
    guild: { roles: { cache: new Map([[verificationRole.id, verificationRole]]), fetch: async () => verificationRole } },
    member: {
      roles: {
        cache: { has: () => false },
        add: async () => { roleAdds += 1; },
      },
    },
    deferReply: async () => undefined,
    editReply: async () => undefined,
    reply: async () => undefined,
  };
  await service.verify(verifyInteraction);
  assert.equal(roleAdds, 1);
});
