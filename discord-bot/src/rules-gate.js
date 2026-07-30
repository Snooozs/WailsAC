function parseEmoji(input) {
  const value = input.trim();
  const custom = value.match(/^<a?:[^:]+:(\d{16,22})>$/);
  return custom ? { id: custom[1], value } : { name: value, value };
}

function matchingReaction(message, emoji) {
  const expected = parseEmoji(emoji);
  return message.reactions.cache.find((reaction) =>
    expected.id ? reaction.emoji.id === expected.id : reaction.emoji.name === expected.name,
  );
}

class RulesGate {
  constructor({ client, config, store }) {
    this.client = client;
    this.config = config;
    this.store = store;
  }

  async rules() {
    const saved = this.store.getRules();
    if (saved) return saved;
    const configured = this.config.rules;
    if (!configured.channelId) return null;
    return {
      guildId: null,
      channelId: configured.channelId,
      messageId: null,
      emoji: configured.emoji,
    };
  }

  async latestMessage(channel) {
    const messages = await channel.messages.fetch({ limit: 1 });
    return messages.first() || null;
  }

  async initialize() {
    if (this.store.getRules() || !this.config.rules.channelId) return false;
    const channel = await this.client.channels.fetch(this.config.rules.channelId).catch(() => null);
    if (!channel?.isTextBased()) throw new Error("RULES_CHANNEL_ID does not identify a text channel.");
    const message = await this.latestMessage(channel);
    if (!message) throw new Error("The configured rules channel has no messages.");
    await this.store.setRules({
      guildId: message.guildId,
      channelId: channel.id,
      messageId: message.id,
      emoji: this.config.rules.emoji,
    });
    return true;
  }

  async configure(guild, channel, emoji) {
    if (!channel?.isTextBased()) throw new Error("The rules channel must be a text channel.");

    const message = await this.latestMessage(channel);
    if (!message) throw new Error("The rules channel has no messages yet.");

    const rule = {
      guildId: guild.id,
      channelId: channel.id,
      messageId: message.id,
      emoji: parseEmoji(emoji || "✅").value,
    };
    await this.store.setRules(rule);
    return rule;
  }

  async fetchRulesMessage(rule) {
    const activeRule = rule || (await this.rules());
    if (!activeRule) return { rule: null, message: null };
    const channel = await this.client.channels.fetch(activeRule.channelId).catch(() => null);
    if (!channel?.isTextBased()) return { rule: activeRule, message: null };
    const message = activeRule.messageId
      ? await channel.messages.fetch(activeRule.messageId).catch(() => null)
      : await this.latestMessage(channel).catch(() => null);
    if (!message || (activeRule.guildId && message.guildId !== activeRule.guildId)) return { rule: activeRule, message: null };
    return { rule: activeRule, message };
  }

  async reactionUserIds(reaction, requiredUserId = null) {
    const users = new Set();
    let after;
    for (let pageNumber = 0; pageNumber < 100; pageNumber += 1) {
      const page = await reaction.users.fetch({ limit: 100, ...(after ? { after } : {}) });
      for (const user of page.values()) {
        users.add(user.id);
        if (user.id === requiredUserId) return users;
      }
      if (page.size < 100) break;
      after = [...page.keys()].at(-1);
      if (!after) break;
    }
    return users;
  }

  async canVerify(userId) {
    const { rule, message } = await this.fetchRulesMessage();
    if (!rule) return { ok: false, message: "Rules verification has not been configured by an administrator yet." };
    if (!message) return { ok: false, message: "The configured rules message is unavailable. Please contact an administrator." };

    const reaction = matchingReaction(message, rule.emoji);
    if (!reaction) return { ok: false, message: `React to the rules message with ${rule.emoji} before verifying.` };

    const userIds = await this.reactionUserIds(reaction, userId);
    if (!userIds.has(userId)) return { ok: false, message: `React to the rules message with ${rule.emoji} before verifying.` };
    return { ok: true };
  }

  async removeVerifiedRole(guild, userId, reason) {
    const roleId = this.config.discord.verifiedRoleId;
    if (!roleId || !guild) return false;
    const member = await guild.members.fetch(userId).catch(() => null);
    if (!member?.roles.cache.has(roleId)) return false;
    await member.roles.remove(roleId, reason);
    return true;
  }

  async handleReactionRemoval(reaction, user) {
    if (user.id === this.client.user?.id) return;
    const rule = await this.rules();
    if (!rule || reaction.message.id !== rule.messageId) return;
    const expected = parseEmoji(rule.emoji);
    if (expected.id ? reaction.emoji.id !== expected.id : reaction.emoji.name !== expected.name) return;
    const { message } = await this.fetchRulesMessage(rule);
    await this.removeVerifiedRole(message?.guild, user.id, "Removed required Wails rules reaction");
  }

  async handleReactionsCleared(message) {
    const rule = await this.rules();
    if (!rule || message.id !== rule.messageId) return;
    await this.reconcile();
  }

  async reconcile() {
    const { rule, message } = await this.fetchRulesMessage();
    if (!rule || !message?.guild) return { removed: 0, skipped: true };
    const reaction = matchingReaction(message, rule.emoji);
    const acceptedUserIds = reaction ? await this.reactionUserIds(reaction) : new Set();
    const roleId = this.config.discord.verifiedRoleId;
    if (!roleId) return { removed: 0, skipped: true };

    const members = await message.guild.members.fetch();
    let removed = 0;
    for (const member of members.values()) {
      if (!member.user.bot && member.roles.cache.has(roleId) && !acceptedUserIds.has(member.id)) {
        await member.roles.remove(roleId, "Missing required Wails rules reaction");
        removed += 1;
      }
    }
    return { removed, skipped: false };
  }
}

module.exports = { RulesGate };
