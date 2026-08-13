const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { AI_SUPPORT, HUMAN_SUPPORT, TicketStore } = require("../src/ticket-store");

const GUILD_ID = "123456789012345678";
const CHANNEL_ID = "223456789012345678";
const OWNER_ID = "323456789012345678";

async function temporaryStore(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "wails-bot-test-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const filePath = path.join(directory, "tickets.json");
  const store = new TicketStore(filePath);
  await store.init();
  return { filePath, store };
}

test("legacy tickets load with unknown mode so the service can migrate them fail-closed", async (t) => {
  const { filePath } = await temporaryStore(t);
  await fs.writeFile(filePath, JSON.stringify({
    version: 1,
    tickets: {
      [CHANNEL_ID]: { guildId: GUILD_ID, ownerId: OWNER_ID, createdAt: "2026-01-01T00:00:00.000Z" },
    },
    rules: null,
  }));
  const store = new TicketStore(filePath);
  await store.init();
  assert.equal(store.get(CHANNEL_ID).supportMode, null);
});

test("AI to human is a serialized one-way transition", async (t) => {
  const { filePath, store } = await temporaryStore(t);
  await store.add({
    channelId: CHANNEL_ID,
    guildId: GUILD_ID,
    ownerId: OWNER_ID,
    createdAt: new Date().toISOString(),
    supportMode: AI_SUPPORT,
  });

  const results = await Promise.all([
    store.transitionToHuman(CHANNEL_ID, { actorId: OWNER_ID, trigger: "button" }),
    store.transitionToHuman(CHANNEL_ID, { actorId: OWNER_ID, trigger: "ai_user_request" }),
  ]);
  assert.deepEqual(results.map((result) => result.status).sort(), ["already_escalated", "transitioned"]);
  assert.equal(store.get(CHANNEL_ID).supportMode, HUMAN_SUPPORT);
  assert.equal(JSON.parse(await fs.readFile(filePath, "utf8")).tickets[CHANNEL_ID].supportMode, HUMAN_SUPPORT);
});
