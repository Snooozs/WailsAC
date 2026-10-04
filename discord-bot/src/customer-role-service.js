// Keeps the customer role on exactly the Discord accounts the panel reports: the account a user
// signed in with, while that user owns a license they can still use. The panel is the authority;
// this only mirrors its answer, so an expired, banned or deleted license loses the role on the
// next sync and a member who joins later gets it on join.
class CustomerRoleService {
  constructor({ client, config, fetchImpl = fetch, logger = console }) {
    this.client = client;
    this.config = config;
    this.fetch = fetchImpl;
    this.logger = logger;
    this.customerIds = null;
    this.running = null;
    this.timer = null;
    this.retryTimer = null;
  }

  get roleId() {
    return this.config.customerRole.roleId;
  }

  get configured() {
    return Boolean(this.roleId && this.config.trial.baseUrl && this.config.trial.secret);
  }

  start() {
    if (!this.configured || this.timer) return false;
    this.syncLogged();
    this.timer = setInterval(() => this.syncLogged(), this.config.customerRole.syncMs);
    this.timer.unref?.();
    return true;
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.timer = null;
    this.retryTimer = null;
  }

  // A failed round is retried after a minute instead of waiting for the next regular tick.
  syncLogged() {
    return this.sync().catch((error) => {
      this.logger.error("Customer role sync failed:", error instanceof Error ? error.message : error);
      if (this.retryTimer || !this.timer) return;
      this.retryTimer = setTimeout(() => {
        this.retryTimer = null;
        this.syncLogged();
      }, 60_000);
      this.retryTimer.unref?.();
    });
  }

  async fetchCustomerIds() {
    let response;
    try {
      response = await this.fetch(`${this.config.trial.baseUrl}/internal/customer-discord-ids`, {
        headers: { "x-trial-key-secret": this.config.trial.secret },
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      return null;
    }
    if (!response.ok) {
      this.logger.error(`Customer list request failed (HTTP ${response.status}).`);
      return null;
    }
    const body = await response.json().catch(() => null);
    if (!Array.isArray(body?.discordIds) || !body.discordIds.every((id) => typeof id === "string" && /^\d{16,22}$/.test(id))) {
      this.logger.error("Customer list response was malformed.");
      return null;
    }
    return new Set(body.discordIds);
  }

  guild() {
    const guildId = this.config.discord.guildId;
    if (guildId) return this.client.guilds.cache.get(guildId) || null;
    return this.client.guilds.cache.size === 1 ? this.client.guilds.cache.first() : null;
  }

  sync() {
    // One sync at a time; a timer tick during a slow member fetch joins the running one.
    if (!this.running) this.running = this.runSync().finally(() => { this.running = null; });
    return this.running;
  }

  async runSync() {
    // No answer from the panel is never "nobody is a customer": keep every role as it is.
    const ids = await this.fetchCustomerIds();
    if (!ids) return { skipped: true, added: 0, removed: 0 };
    this.customerIds = ids;

    const guild = this.guild();
    if (!guild) {
      this.logger.error("Customer role sync: set DISCORD_GUILD_ID, the bot is in more than one guild or none.");
      return { skipped: true, added: 0, removed: 0 };
    }
    // The GuildMembers intent keeps the cache current once it is complete (the rules gate fetches
    // every member at startup). A second full fetch right after that is rate limited by Discord.
    const members = guild.members.cache.size >= guild.memberCount ? guild.members.cache : await guild.members.fetch();
    const holders = [...members.values()].filter((member) => member.roles.cache.has(this.roleId));
    // An empty list while people hold the role is far more likely a panel fault than every
    // license ending at once; stripping everyone on it is not worth the risk.
    const removeAllowed = ids.size > 0 || holders.length === 0;
    if (!removeAllowed) this.logger.warn("Customer role sync: the panel reported no customers; nobody loses the role this round.");

    let added = 0;
    let removed = 0;
    for (const member of members.values()) {
      if (member.user?.bot) continue;
      const has = member.roles.cache.has(this.roleId);
      const should = ids.has(member.id);
      try {
        if (should && !has) {
          await member.roles.add(this.roleId, "Owns a usable Wails license");
          added += 1;
        } else if (!should && has && removeAllowed) {
          await member.roles.remove(this.roleId, "No usable Wails license");
          removed += 1;
        }
      } catch (error) {
        this.logger.error(`Customer role update failed for ${member.id}:`, error instanceof Error ? error.message : error);
      }
    }
    if (added || removed) this.logger.log(`Customer role sync: +${added} -${removed}.`);
    return { skipped: false, added, removed };
  }

  async handleMemberAdd(member) {
    if (!this.configured || !this.customerIds?.has(member.id) || member.user?.bot) return false;
    const guild = this.guild();
    if (!guild || member.guild?.id !== guild.id || member.roles.cache.has(this.roleId)) return false;
    await member.roles.add(this.roleId, "Owns a usable Wails license");
    return true;
  }
}

module.exports = { CustomerRoleService };
