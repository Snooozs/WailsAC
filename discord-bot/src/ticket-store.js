const fs = require("node:fs/promises");
const path = require("node:path");

function emptyStore() {
  return { version: 1, tickets: {}, rules: null };
}

function normalizeRules(value) {
  if (
    !value ||
    typeof value !== "object" ||
    !/^\d{16,22}$/.test(value.guildId) ||
    !/^\d{16,22}$/.test(value.channelId) ||
    !/^\d{16,22}$/.test(value.messageId) ||
    typeof value.emoji !== "string" ||
    !value.emoji.trim()
  ) {
    return null;
  }
  return {
    guildId: value.guildId,
    channelId: value.channelId,
    messageId: value.messageId,
    emoji: value.emoji.trim(),
  };
}

function normalizeStore(value) {
  if (!value || typeof value !== "object" || Array.isArray(value) || typeof value.tickets !== "object" || !value.tickets) {
    return emptyStore();
  }

  const tickets = {};
  for (const [channelId, ticket] of Object.entries(value.tickets)) {
    if (
      /^\d{16,22}$/.test(channelId) &&
      ticket &&
      typeof ticket === "object" &&
      /^\d{16,22}$/.test(ticket.guildId) &&
      /^\d{16,22}$/.test(ticket.ownerId)
    ) {
      tickets[channelId] = {
        channelId,
        guildId: ticket.guildId,
        ownerId: ticket.ownerId,
        createdAt: typeof ticket.createdAt === "string" ? ticket.createdAt : new Date().toISOString(),
      };
    }
  }

  return { version: 1, tickets, rules: normalizeRules(value.rules) };
}

class TicketStore {
  constructor(filePath) {
    this.filePath = filePath;
    this.data = emptyStore();
    this.writeQueue = Promise.resolve();
  }

  async init() {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    try {
      this.data = normalizeStore(JSON.parse(await fs.readFile(this.filePath, "utf8")));
    } catch (error) {
      if (error.code !== "ENOENT" && error.name !== "SyntaxError") throw error;
      this.data = emptyStore();
      await this.persist();
    }
  }

  get(channelId) {
    return this.data.tickets[channelId] || null;
  }

  listByUser(guildId, ownerId) {
    return Object.values(this.data.tickets).filter((ticket) => ticket.guildId === guildId && ticket.ownerId === ownerId);
  }

  listByGuild(guildId) {
    return Object.values(this.data.tickets).filter((ticket) => ticket.guildId === guildId);
  }

  getRules() {
    return this.data.rules;
  }

  async setRules(rules) {
    return this.mutate(() => {
      this.data.rules = normalizeRules(rules);
    });
  }

  async add(ticket) {
    return this.mutate(() => {
      this.data.tickets[ticket.channelId] = ticket;
    });
  }

  async remove(channelId) {
    return this.mutate(() => {
      delete this.data.tickets[channelId];
    });
  }

  async mutate(operation) {
    const write = this.writeQueue.then(async () => {
      await operation();
      await this.persist();
    });
    this.writeQueue = write.catch(() => undefined);
    return write;
  }

  async persist() {
    const temporaryPath = `${this.filePath}.${process.pid}.tmp`;
    await fs.writeFile(temporaryPath, `${JSON.stringify(this.data, null, 2)}\n`, "utf8");
    await fs.rename(temporaryPath, this.filePath);
  }
}

module.exports = { TicketStore };
