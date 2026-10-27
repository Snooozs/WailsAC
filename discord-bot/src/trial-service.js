const fs = require("node:fs/promises");
const path = require("node:path");
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, PermissionFlagsBits } = require("discord.js");
const { brandEmbed, createEmbed, logoAttachment } = require("./brand");
const { isStaleDiscordResourceError } = require("./discord-errors");
const { isBotOwner } = require("./permissions");
const { TRIAL_END_EN, trialActive } = require("./support-knowledge");

const TRIAL_CREATE_ID = "wails_trial_create";
const CLICK_COOLDOWN_MS = 5_000;
const DAY_MS = 24 * 60 * 60 * 1000;
const PANEL_CHECK_MS = 10 * 60 * 1000;
const PANEL_SCAN_LIMIT = 50;
const SNOWFLAKE = /^\d{16,22}$/;

function trialPanel(now) {
  const active = trialActive(now);
  const description = active
    ? [
        `Wails is **free until ${TRIAL_END_EN}**.`,
        "Click the button to get a personal license key. Redeem it in the dashboard within **one hour**, then set your server IP on the license.",
        `Every trial license ends on ${TRIAL_END_EN}.`,
      ]
    : [
        `The free trial ended on **${TRIAL_END_EN}**.`,
        "Thank you to everyone who tested Wails during the beta. Watch the announcements for what comes next.",
      ];
  const button = new ButtonBuilder()
    .setCustomId(TRIAL_CREATE_ID)
    .setLabel(active ? "Get free trial key" : "Trial ended")
    .setEmoji("🔑")
    .setStyle(active ? ButtonStyle.Danger : ButtonStyle.Secondary)
    .setDisabled(!active);
  return {
    embeds: [brandEmbed(createEmbed().setTitle("Free Wails Trial").setDescription(description.join("\n\n")), "Wails • Free trial")],
    components: [new ActionRowBuilder().addComponents(button)],
  };
}

function trialButton(message) {
  for (const row of message.components ?? []) {
    for (const component of row.components ?? []) {
      if (component.customId === TRIAL_CREATE_ID) return component;
    }
  }
  return null;
}

function panelShows(message, view) {
  const disabled = view.components[0].components[0].data.disabled === true;
  return message.embeds?.[0]?.description === view.embeds[0].data.description && Boolean(trialButton(message)?.disabled) === disabled;
}

function validPanel(panel) {
  return SNOWFLAKE.test(panel?.channelId ?? "") && SNOWFLAKE.test(panel?.messageId ?? "");
}

function timestamp(iso, style) {
  const time = new Date(iso).getTime();
  return Number.isFinite(time) ? `<t:${Math.floor(time / 1000)}:${style}>` : "Unknown";
}

class TrialService {
  constructor({ config, fetchImpl = fetch, now = () => Date.now(), panelsPath = null }) {
    this.config = config;
    this.fetch = fetchImpl;
    this.now = now;
    this.cooldowns = new Map();
    this.panelsPath = panelsPath || path.join(path.dirname(config.tickets.storePath), "trial-panels.json");
    this.panelQueue = Promise.resolve();
    this.renderedActive = null;
    this.panelTimer = null;
  }

  get configured() {
    return Boolean(this.config.trial.baseUrl && this.config.trial.secret);
  }

  async setupPanel(interaction, targetChannel) {
    if (!isBotOwner(interaction.user, interaction.member, this.config)) {
      return interaction.reply({ content: "Only the configured bot owner or a Discord administrator can post the trial panel.", flags: MessageFlags.Ephemeral });
    }
    if (!this.configured) {
      return interaction.reply({ content: "TRIAL_KEY_BOT_SECRET and WAILS_API_BASE_URL must be configured first.", flags: MessageFlags.Ephemeral });
    }
    const channel = targetChannel || interaction.channel;
    if (!channel?.isTextBased()) return interaction.reply({ content: "Choose a text channel for the trial panel.", flags: MessageFlags.Ephemeral });

    const message = await channel.send({ ...trialPanel(this.now()), files: [logoAttachment()] });
    this.withPanels((state) => {
      state.panels.push({ channelId: channel.id, messageId: message.id });
    }).catch((error) => console.error("Trial panel could not be recorded:", error instanceof Error ? error.message : error));
    return interaction.reply({ content: `Trial panel sent to ${channel}.`, flags: MessageFlags.Ephemeral });
  }

  startPanelRefresh(client) {
    if (this.panelTimer) return;
    const run = () =>
      this.refreshPanels(client)
        .then(({ panels, edited }) => {
          if (edited) console.log(`Updated ${edited} of ${panels} trial panel(s).`);
        })
        .catch((error) => console.error("Trial panel refresh failed:", error instanceof Error ? error.message : error));
    run();
    this.panelTimer = setInterval(() => {
      if (trialActive(this.now()) !== this.renderedActive) run();
    }, PANEL_CHECK_MS);
    this.panelTimer.unref?.();
  }

  stopPanelRefresh() {
    clearInterval(this.panelTimer);
    this.panelTimer = null;
  }

  refreshPanels(client) {
    return this.withPanels(async (state) => {
      if (!state.scanned) {
        state.panels.push(...(await this.findPanels(client)));
        state.scanned = true;
      }
      const now = this.now();
      const view = trialPanel(now);
      const kept = [];
      let edited = 0;
      let failed = 0;
      for (const panel of state.panels) {
        if (kept.some((other) => other.messageId === panel.messageId)) continue;
        let outcome;
        try {
          outcome = await this.renderPanel(client, panel, view);
        } catch (error) {
          failed += 1;
          console.error(`Trial panel ${panel.messageId} could not be updated:`, error instanceof Error ? error.message : error);
        }
        if (outcome !== "gone") kept.push(panel);
        if (outcome === "edited") edited += 1;
      }
      state.panels = kept;
      if (!failed) this.renderedActive = trialActive(now);
      return { panels: kept.length, edited };
    });
  }

  async renderPanel(client, panel, view) {
    let message;
    try {
      const channel = await client.channels.fetch(panel.channelId);
      message = await channel.messages.fetch(panel.messageId);
    } catch (error) {
      if (isStaleDiscordResourceError(error)) return "gone";
      throw error;
    }
    if (panelShows(message, view)) return "unchanged";
    await message.edit({ ...view, files: [logoAttachment()], attachments: [] });
    return "edited";
  }

  async findPanels(client) {
    const guildId = this.config.discord.guildId;
    const guilds = guildId ? [await client.guilds.fetch(guildId)] : [...client.guilds.cache.values()];
    const found = [];
    for (const guild of guilds) {
      const me = guild.members.me ?? (await guild.members.fetchMe());
      for (const channel of (await guild.channels.fetch()).values()) {
        if (!channel?.isTextBased?.() || channel.isThread?.()) continue;
        if (!channel.permissionsFor(me)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory])) continue;
        let messages;
        try {
          messages = await channel.messages.fetch({ limit: PANEL_SCAN_LIMIT });
        } catch {
          continue;
        }
        for (const message of messages.values()) {
          if (message.author?.id === client.user.id && trialButton(message)) found.push({ channelId: channel.id, messageId: message.id });
        }
      }
    }
    return found;
  }

  withPanels(operation) {
    const run = this.panelQueue.then(async () => {
      const state = await this.loadPanels();
      const result = await operation(state);
      await this.savePanels(state);
      return result;
    });
    this.panelQueue = run.catch(() => undefined);
    return run;
  }

  async loadPanels() {
    try {
      const data = JSON.parse(await fs.readFile(this.panelsPath, "utf8"));
      return { scanned: data?.scanned === true, panels: Array.isArray(data?.panels) ? data.panels.filter(validPanel) : [] };
    } catch (error) {
      if (error.code !== "ENOENT" && error.name !== "SyntaxError") throw error;
      return { scanned: false, panels: [] };
    }
  }

  async savePanels(state) {
    await fs.mkdir(path.dirname(this.panelsPath), { recursive: true });
    const temporaryPath = `${this.panelsPath}.${process.pid}.tmp`;
    const panels = state.panels.map(({ channelId, messageId }) => ({ channelId, messageId }));
    await fs.writeFile(temporaryPath, `${JSON.stringify({ version: 1, scanned: state.scanned, panels }, null, 2)}\n`, "utf8");
    await fs.rename(temporaryPath, this.panelsPath);
  }

  async handleButton(interaction) {
    if (interaction.customId !== TRIAL_CREATE_ID) return false;
    await this.createKey(interaction);
    return true;
  }

  eligibilityError(interaction) {
    const roleId = this.config.discord.verifiedRoleId;
    if (roleId && !interaction.member?.roles?.cache?.has(roleId)) {
      return "Please verify first, then try again.";
    }
    const minAgeDays = this.config.trial.minAccountAgeDays;
    if (minAgeDays > 0 && this.now() - interaction.user.createdTimestamp < minAgeDays * DAY_MS) {
      return `Your Discord account must be at least ${minAgeDays} days old to get a trial key.`;
    }
    return null;
  }

  async createKey(interaction) {
    if (!this.configured) {
      return interaction.reply({ content: "The free trial is not available right now.", flags: MessageFlags.Ephemeral });
    }
    const ineligible = this.eligibilityError(interaction);
    if (ineligible) return interaction.reply({ content: ineligible, flags: MessageFlags.Ephemeral });

    const now = this.now();
    if ((this.cooldowns.get(interaction.user.id) || 0) > now) {
      return interaction.reply({ content: "Please wait a few seconds before trying again.", flags: MessageFlags.Ephemeral });
    }
    this.cooldowns.set(interaction.user.id, now + CLICK_COOLDOWN_MS);
    for (const [userId, until] of this.cooldowns) if (until <= now) this.cooldowns.delete(userId);

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const result = await this.requestKey(interaction.user.id);
    if (!result.ok) return interaction.editReply(result.message);

    const key = result.key;
    const embed = brandEmbed(
      createEmbed()
        .setTitle("Your Wails trial key")
        .setDescription(`\`\`\`\n${key.code}\n\`\`\`\nRedeem it at ${this.config.trial.redeemUrl}`)
        .addFields(
          { name: "Redeem before", value: `${timestamp(key.redeemBy, "t")} (${timestamp(key.redeemBy, "R")})`, inline: true },
          { name: "License ends", value: timestamp(key.licenseExpiresAt, "f"), inline: true },
          { name: "Trials left", value: String(key.remaining), inline: true },
        ),
      "Wails • Free trial",
    );
    return interaction.editReply({ embeds: [embed], files: [logoAttachment()] });
  }

  async requestKey(discordId) {
    let response;
    try {
      response = await this.fetch(`${this.config.trial.baseUrl}/internal/trial-keys`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-trial-key-secret": this.config.trial.secret },
        body: JSON.stringify({ discordId }),
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      return { ok: false, message: "The Wails panel could not be reached. Please try again later." };
    }

    let body = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }

    if (response.ok && typeof body?.code === "string") return { ok: true, key: body };
    if (body?.error === "trial_limit_reached") {
      const count = Number.isSafeInteger(body.limit) ? `${body.limit} ` : "";
      return { ok: false, message: `You have already redeemed the maximum of ${count}trial licenses.` };
    }
    if (body?.error === "campaign_ended") return { ok: false, message: "The free trial has ended." };
    console.error(`Trial key request failed (HTTP ${response.status}, ${body?.error ?? "no error code"}).`);
    return { ok: false, message: "Your trial key could not be created. Please try again later or open a ticket." };
  }
}

module.exports = { TRIAL_CREATE_ID, TrialService, trialPanel };
