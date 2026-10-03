const { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags } = require("discord.js");
const { brandEmbed, createEmbed, logoAttachment } = require("./brand");
const { isBotOwner } = require("./permissions");

const TRIAL_CREATE_ID = "wails_trial_create";
const CLICK_COOLDOWN_MS = 5_000;
const DAY_MS = 24 * 60 * 60 * 1000;

function trialComponents() {
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(TRIAL_CREATE_ID).setLabel("Get free trial key").setEmoji("🔑").setStyle(ButtonStyle.Danger),
    ),
  ];
}

function timestamp(iso, style) {
  const time = new Date(iso).getTime();
  return Number.isFinite(time) ? `<t:${Math.floor(time / 1000)}:${style}>` : "Unknown";
}

class TrialService {
  constructor({ config, fetchImpl = fetch, now = () => Date.now() }) {
    this.config = config;
    this.fetch = fetchImpl;
    this.now = now;
    this.cooldowns = new Map();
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

    const description = [
      "Wails is **free until October 31**.",
      "Click the button to get a personal license key. Redeem it in the dashboard within **one hour**, then set your server IP on the license.",
      "Every trial license ends on October 31.",
    ].join("\n\n");
    const embed = brandEmbed(createEmbed().setTitle("Free Wails Trial").setDescription(description), "Wails • Free trial");
    await channel.send({ embeds: [embed], components: trialComponents(), files: [logoAttachment()] });
    return interaction.reply({ content: `Trial panel sent to ${channel}.`, flags: MessageFlags.Ephemeral });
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

module.exports = { TRIAL_CREATE_ID, TrialService };
