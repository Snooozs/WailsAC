const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  MessageFlags,
  OverwriteType,
  PermissionFlagsBits,
} = require("discord.js");
const { brandEmbed, createEmbed, logoAttachment } = require("./brand");
const { isStaff } = require("./permissions");
const { AI_SUPPORT, HUMAN_SUPPORT } = require("./ticket-store");

const TICKET_CREATE_ID = "wails:ticket:create";
const TICKET_CLOSE_ID = "wails:ticket:close";
const TICKET_HUMAN_HANDOFF_ID = "wails:ticket:human-handoff";
const VERIFY_ID = "wails:verify";

const TICKET_PERMISSION_NAMES = ["ViewChannel", "SendMessages", "ReadMessageHistory", "AttachFiles", "EmbedLinks"];
const TICKET_PERMISSIONS = TICKET_PERMISSION_NAMES.map((name) => PermissionFlagsBits[name]);
const TICKET_PERMISSION_GRANT = Object.fromEntries(TICKET_PERMISSION_NAMES.map((name) => [name, true]));

function ticketPanelComponents() {
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(TICKET_CREATE_ID).setLabel("Create Ticket").setEmoji("🎫").setStyle(ButtonStyle.Danger),
    ),
  ];
}

function ticketControlComponents() {
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(TICKET_CLOSE_ID).setLabel("Close Ticket").setEmoji("🔒").setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(TICKET_HUMAN_HANDOFF_ID).setLabel("Talk to a human").setStyle(ButtonStyle.Danger),
    ),
  ];
}

function logTicketEvent(event, details = {}, level = "log") {
  const writer = typeof console[level] === "function" ? console[level].bind(console) : console.log.bind(console);
  writer(JSON.stringify({ event, timestamp: new Date().toISOString(), ...details }));
}

function verifyComponents() {
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(VERIFY_ID).setLabel("Verify").setEmoji("✅").setStyle(ButtonStyle.Danger),
    ),
  ];
}

function sanitizedTicketName(user) {
  const safeName = user.username.toLowerCase().replace(/[^a-z0-9-]/g, "-").replace(/-+/g, "-").slice(0, 45) || "user";
  return `ticket-${safeName}-${Date.now().toString(36).slice(-5)}`;
}

class TicketService {
  constructor({ client, config, rulesGate, store }) {
    this.client = client;
    this.config = config;
    this.rulesGate = rulesGate;
    this.store = store;
    this.handoffLocks = new Map();
  }

  async configuredCategory(guild, configuredId, environmentName) {
    if (configuredId) {
      const category = await guild.channels.fetch(configuredId).catch(() => null);
      if (!category || category.type !== ChannelType.GuildCategory) {
        throw new Error(`${environmentName} does not identify a category in this guild.`);
      }
      return category;
    }
    return null;
  }

  async getTicketCategory(guild, supportMode) {
    if (supportMode === AI_SUPPORT) {
      const configured = await this.configuredCategory(guild, this.config.tickets.aiCategoryId, "AI_TICKET_CATEGORY_ID");
      if (configured) return configured;
      const existing = guild.channels.cache.find(
        (channel) => channel.type === ChannelType.GuildCategory && channel.name === "Wails AI Tickets",
      );
      if (existing) return existing;
      return guild.channels.create({ name: "Wails AI Tickets", type: ChannelType.GuildCategory, reason: "Wails AI ticket system setup" });
    }

    const configured = await this.configuredCategory(
      guild,
      this.config.tickets.humanCategoryId || this.config.tickets.categoryId,
      this.config.tickets.humanCategoryId ? "HUMAN_TICKET_CATEGORY_ID" : "TICKET_CATEGORY_ID",
    );
    if (configured) return configured;

    const existing = guild.channels.cache.find(
      (channel) => channel.type === ChannelType.GuildCategory && ["Wails Human Tickets", "Wails Tickets"].includes(channel.name),
    );
    if (existing) return existing;
    return guild.channels.create({ name: "Wails Human Tickets", type: ChannelType.GuildCategory, reason: "Wails human ticket system setup" });
  }

  async initialize() {
    for (const record of this.store.listAll()) {
      if (record.supportMode === AI_SUPPORT || record.supportMode === HUMAN_SUPPORT) continue;
      const guild = this.client.guilds.cache.get(record.guildId) || (await this.client.guilds.fetch(record.guildId).catch(() => null));
      const channel = guild ? await guild.channels.fetch(record.channelId).catch(() => null) : null;
      const supportMode = this.config.ai.enabled
        && this.config.tickets.aiCategoryId
        && channel?.parentId === this.config.tickets.aiCategoryId
        ? AI_SUPPORT
        : HUMAN_SUPPORT;
      await this.store.setSupportMode(record.channelId, supportMode);
      logTicketEvent("ticket_support_mode_migrated", {
        guildId: record.guildId,
        channelId: record.channelId,
        ticketId: record.channelId,
        supportMode,
      });
    }
    await this.syncStaffAccess();
  }

  staffRoleIds() {
    return [...new Set([...this.config.discord.supportRoleIds, ...this.config.discord.adminRoleIds])];
  }

  async syncStaffAccess() {
    const roleIds = this.staffRoleIds();
    if (!roleIds.length) return;
    const guildRoles = new Map();
    for (const record of this.store.listAll()) {
      const guild = this.client.guilds.cache.get(record.guildId) || (await this.client.guilds.fetch(record.guildId).catch(() => null));
      const channel = guild ? await guild.channels.fetch(record.channelId).catch(() => null) : null;
      if (!this.isOpenTicketChannel(channel)) continue;

      if (!guildRoles.has(guild.id)) {
        const present = [];
        for (const roleId of roleIds) {
          const role = guild.roles.cache.get(roleId) || (await guild.roles.fetch(roleId).catch(() => null));
          if (role) present.push(roleId);
          else logTicketEvent("ticket_staff_role_missing", { guildId: guild.id, roleId }, "warn");
        }
        guildRoles.set(guild.id, present);
      }

      for (const roleId of guildRoles.get(guild.id)) {
        if (channel.permissionOverwrites.cache.get(roleId)?.allow.has(TICKET_PERMISSIONS)) continue;
        const details = { guildId: guild.id, channelId: channel.id, ticketId: channel.id, roleId };
        try {
          await channel.permissionOverwrites.edit(roleId, TICKET_PERMISSION_GRANT, {
            type: OverwriteType.Role,
            reason: "Wails ticket staff access",
          });
          logTicketEvent("ticket_staff_access_granted", details);
        } catch (error) {
          logTicketEvent("ticket_staff_access_failed", {
            ...details,
            error: error instanceof Error ? error.message : String(error),
          }, "error");
        }
      }
    }
  }

  async withHandoffLock(channelId, operation) {
    const previous = this.handoffLocks.get(channelId) || Promise.resolve();
    const current = previous.catch(() => undefined).then(operation);
    this.handoffLocks.set(channelId, current);
    try {
      return await current;
    } finally {
      if (this.handoffLocks.get(channelId) === current) this.handoffLocks.delete(channelId);
    }
  }

  isOpenTicketChannel(channel) {
    return channel?.type === ChannelType.GuildText && channel.name.startsWith("ticket-");
  }

  getTicket(channelId) {
    return this.store.get(channelId);
  }

  isAiEnabled(channelId) {
    return this.store.get(channelId)?.supportMode === AI_SUPPORT;
  }

  async openTicketsFor(guild, userId) {
    const records = this.store.listByUser(guild.id, userId);
    const open = [];
    for (const record of records) {
      const channel = await guild.channels.fetch(record.channelId).catch(() => null);
      if (this.isOpenTicketChannel(channel)) {
        open.push({ channel, record });
      } else {
        await this.store.remove(record.channelId);
      }
    }
    return open;
  }

  async createTicket(interaction) {
    const guild = interaction.guild;
    if (!guild) return interaction.reply({ content: "Tickets are only available inside a Discord server.", flags: MessageFlags.Ephemeral });

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const openTickets = await this.openTicketsFor(guild, interaction.user.id);
    if (openTickets.length >= this.config.tickets.limit) {
      return interaction.editReply(`You already have ${this.config.tickets.limit} open ticket(s). Please close one first.`);
    }

    const supportMode = this.config.ai.enabled ? AI_SUPPORT : HUMAN_SUPPORT;
    const category = await this.getTicketCategory(guild, supportMode);
    const overwrites = [
      { id: guild.roles.everyone.id, deny: [PermissionFlagsBits.ViewChannel] },
      { id: interaction.user.id, allow: TICKET_PERMISSIONS },
      { id: this.client.user.id, allow: TICKET_PERMISSIONS },
      ...this.staffRoleIds().map((id) => ({ id, allow: TICKET_PERMISSIONS })),
    ];

    const channel = await guild.channels.create({
      name: sanitizedTicketName(interaction.user),
      type: ChannelType.GuildText,
      parent: category.id,
      topic: `wails-ticket-owner:${interaction.user.id}`,
      permissionOverwrites: overwrites,
      reason: `Wails support ticket for ${interaction.user.tag}`,
    });

    await this.store.add({
      channelId: channel.id,
      guildId: guild.id,
      ownerId: interaction.user.id,
      createdAt: new Date().toISOString(),
      supportMode,
      handoffAt: null,
      handoffBy: null,
      handoffTrigger: null,
    });

    const description = [
      `Hello ${interaction.user}, describe your request in as much detail as possible.`,
      "Attach screenshots, logs, or relevant server information when helpful.",
      supportMode === AI_SUPPORT
        ? "Our AI support assistant will respond here. Use the human-support button whenever you want a team member."
        : "A member of the Wails team will respond here.",
    ];
    if (this.config.links.termsUrl) description.push(`By opening this ticket you accept our [Terms of Service](${this.config.links.termsUrl}).`);

    const embed = brandEmbed(createEmbed().setTitle("Wails Support Ticket").setDescription(description.join("\n\n")));
    const supportRoleIds = supportMode === HUMAN_SUPPORT ? [...new Set(this.config.discord.supportRoleIds)] : [];
    const staffMentions = supportRoleIds.map((id) => `<@&${id}>`).join(" ");
    await channel.send({
      content: [interaction.user.toString(), staffMentions].filter(Boolean).join(" "),
      embeds: [embed],
      components: ticketControlComponents(),
      files: [logoAttachment()],
      allowedMentions: { users: [interaction.user.id], roles: supportRoleIds, parse: [] },
    });

    return interaction.editReply(`Your ticket has been created: ${channel}`);
  }

  async handoffTicketToHuman({ guild, channel, actorId, member, trigger, reason }) {
    const channelId = channel?.id;
    if (!guild || !channelId) return { status: "not_ticket" };

    return this.withHandoffLock(channelId, async () => {
      const record = this.store.get(channelId);
      const details = {
        guildId: guild.id,
        channelId,
        ticketId: channelId,
        userId: actorId,
        trigger,
      };
      if (!record || record.guildId !== guild.id || !this.isOpenTicketChannel(channel)) {
        logTicketEvent("ticket_handoff_invalid_ticket", details, "warn");
        return { status: "not_ticket" };
      }

      const authorized = record.ownerId === actorId || (member && isStaff(member, this.config));
      if (!authorized) {
        logTicketEvent("ticket_handoff_permission_denied", details, "warn");
        return { status: "permission_denied" };
      }

      logTicketEvent("ticket_handoff_started", details);
      const transition = await this.store.transitionToHuman(channelId, { actorId, trigger });
      if (transition.status !== "transitioned") {
        logTicketEvent("ticket_handoff_already_completed", details);
        return { status: transition.status === "already_escalated" ? "already_escalated" : "not_ai" };
      }

      let categoryMoved = false;
      try {
        const category = await this.getTicketCategory(guild, HUMAN_SUPPORT);
        if (channel.parentId !== category.id) {
          await channel.setParent(category.id, {
            lockPermissions: false,
            reason: `Wails human support handoff (${trigger})`,
          });
        }
        categoryMoved = true;
      } catch (error) {
        logTicketEvent("ticket_category_move_failed", {
          ...details,
          error: error instanceof Error ? error.message : String(error),
        }, "error");
      }

      const supportRoleIds = [...new Set(this.config.discord.supportRoleIds)];
      const roleMentions = supportRoleIds.map((id) => `<@&${id}>`).join(" ");
      const confirmation = "I've transferred this ticket to the support team. A team member can continue with you here.";
      let notificationSent = false;
      try {
        await channel.send({
          content: [roleMentions, confirmation].filter(Boolean).join("\n"),
          allowedMentions: { roles: supportRoleIds, users: [], parse: [] },
        });
        notificationSent = true;
      } catch (error) {
        logTicketEvent("ticket_handoff_notification_failed", {
          ...details,
          error: error instanceof Error ? error.message : String(error),
        }, "error");
      }

      logTicketEvent("ticket_handoff_completed", {
        ...details,
        reason: ["user_requested_human", "privileged_action_required", "unable_to_resolve"].includes(reason)
          ? reason
          : "user_requested_human",
        categoryMoved,
        notificationSent,
      });
      return { status: "transitioned", categoryMoved, notificationSent };
    });
  }

  async handoffMessageToHuman(message, { trigger, reason }) {
    return this.handoffTicketToHuman({
      guild: message.guild,
      channel: message.channel,
      actorId: message.author.id,
      member: message.member,
      trigger,
      reason,
    });
  }

  async handoffButton(interaction) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const result = await this.handoffTicketToHuman({
      guild: interaction.guild,
      channel: interaction.channel,
      actorId: interaction.user.id,
      member: interaction.member,
      trigger: interaction.member && isStaff(interaction.member, this.config) ? "staff" : "button",
      reason: "user_requested_human",
    });
    if (result.status === "transitioned") {
      const suffix = result.categoryMoved ? "" : " The support team was notified, but the channel could not be moved automatically.";
      return interaction.editReply(`This ticket is now assigned to human support.${suffix}`);
    }
    if (result.status === "already_escalated" || result.status === "not_ai") {
      return interaction.editReply("This ticket is already assigned to human support.");
    }
    if (result.status === "permission_denied") return interaction.editReply("You do not have permission to escalate this ticket.");
    return interaction.editReply("This button can only be used inside an active Wails ticket.");
  }

  async closeTicket(interaction) {
    const channel = interaction.channel;
    const record = this.store.get(channel?.id);
    if (!record || !this.isOpenTicketChannel(channel)) {
      return interaction.reply({ content: "This command can only be used inside an active Wails ticket.", flags: MessageFlags.Ephemeral });
    }

    const canClose = record.ownerId === interaction.user.id || isStaff(interaction.member, this.config);
    if (!canClose) return interaction.reply({ content: "You do not have permission to close this ticket.", flags: MessageFlags.Ephemeral });

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    await this.store.remove(channel.id);
    await interaction.editReply("Ticket closed.");
    await channel.delete(`Wails ticket closed by ${interaction.user.tag}`);
    return undefined;
  }

  async closeAllTickets(interaction) {
    if (!isStaff(interaction.member, this.config)) {
      return interaction.reply({ content: "You do not have permission to close tickets.", flags: MessageFlags.Ephemeral });
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    let closed = 0;
    for (const record of this.store.listByGuild(interaction.guild.id)) {
      const channel = await interaction.guild.channels.fetch(record.channelId).catch(() => null);
      await this.store.remove(record.channelId);
      if (this.isOpenTicketChannel(channel)) {
        await channel.delete(`All Wails tickets closed by ${interaction.user.tag}`);
        closed += 1;
      }
    }
    return interaction.editReply(`Closed ${closed} ticket(s).`);
  }

  async showMyTickets(interaction) {
    const tickets = await this.openTicketsFor(interaction.guild, interaction.user.id);
    if (!tickets.length) return interaction.reply({ content: "You currently have no open tickets.", flags: MessageFlags.Ephemeral });

    const embed = brandEmbed(
      createEmbed()
        .setTitle("Your Wails Tickets")
        .setDescription(tickets.map(({ channel }) => `• ${channel}`).join("\n"))
        .addFields({ name: "Open tickets", value: `${tickets.length}/${this.config.tickets.limit}`, inline: true }),
    );
    return interaction.reply({ embeds: [embed], files: [logoAttachment()], flags: MessageFlags.Ephemeral });
  }

  async showAllTickets(interaction) {
    if (!isStaff(interaction.member, this.config)) {
      return interaction.reply({ content: "You do not have permission to view all tickets.", flags: MessageFlags.Ephemeral });
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const records = this.store.listByGuild(interaction.guild.id);
    const tickets = [];
    for (const record of records) {
      const channel = await interaction.guild.channels.fetch(record.channelId).catch(() => null);
      if (this.isOpenTicketChannel(channel)) tickets.push({ channel, record });
      else await this.store.remove(record.channelId);
    }

    const visible = tickets.slice(0, 25);
    const description = visible.length
      ? visible.map(({ channel, record }) => `• ${channel} — <@${record.ownerId}>`).join("\n")
      : "No open tickets.";
    const finalDescription = tickets.length > visible.length ? `${description}\n\n…and ${tickets.length - visible.length} more.` : description;

    const embed = brandEmbed(createEmbed().setTitle("Open Wails Tickets").setDescription(finalDescription));
    return interaction.editReply({ embeds: [embed], files: [logoAttachment()] });
  }

  async setupTicketPanel(interaction, targetChannel) {
    if (!isStaff(interaction.member, this.config)) {
      return interaction.reply({ content: "You do not have permission to set up tickets.", flags: MessageFlags.Ephemeral });
    }

    const channel = targetChannel || interaction.channel;
    if (!channel?.isTextBased()) return interaction.reply({ content: "Choose a text channel for the ticket panel.", flags: MessageFlags.Ephemeral });

    const description = [
      "Need help with Wails? Create a private support ticket.",
      `You can have up to ${this.config.tickets.limit} open ticket(s) at the same time.`,
      "Please describe your request directly and include useful logs or screenshots.",
    ];
    if (this.config.links.termsUrl) description.push(`[Terms of Service](${this.config.links.termsUrl})`);
    const embed = brandEmbed(createEmbed().setTitle("Wails Support").setDescription(description.join("\n\n")), "Wails • Ticket System");
    await channel.send({ embeds: [embed], components: ticketPanelComponents(), files: [logoAttachment()] });
    return interaction.reply({ content: `Ticket panel sent to ${channel}.`, flags: MessageFlags.Ephemeral });
  }

  async setupVerifyPanel(interaction, targetChannel) {
    if (!isStaff(interaction.member, this.config)) {
      return interaction.reply({ content: "You do not have permission to set up verification.", flags: MessageFlags.Ephemeral });
    }
    if (!this.config.discord.verifiedRoleId) {
      return interaction.reply({ content: "VERIFIED_ROLE_ID must be configured before verification can be set up.", flags: MessageFlags.Ephemeral });
    }

    const channel = targetChannel || interaction.channel;
    if (!channel?.isTextBased()) return interaction.reply({ content: "Choose a text channel for the verification panel.", flags: MessageFlags.Ephemeral });

    const embed = brandEmbed(
      createEmbed().setTitle("Verify for Wails").setDescription("Click the button below to verify and access the server."),
      "Wails • Verification",
    );
    await channel.send({ embeds: [embed], components: verifyComponents(), files: [logoAttachment()] });
    return interaction.reply({ content: `Verification panel sent to ${channel}.`, flags: MessageFlags.Ephemeral });
  }

  async verify(interaction) {
    const roleId = this.config.discord.verifiedRoleId;
    if (!roleId) return interaction.reply({ content: "Verification is not configured yet.", flags: MessageFlags.Ephemeral });

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const rulesCheck = await this.rulesGate.canVerify(interaction.user.id);
    if (!rulesCheck.ok) return interaction.editReply(rulesCheck.message);

    const role = interaction.guild.roles.cache.get(roleId) || (await interaction.guild.roles.fetch(roleId).catch(() => null));
    if (!role) return interaction.editReply("The configured verification role could not be found.");
    if (interaction.member.roles.cache.has(roleId)) return interaction.editReply("You are already verified.");

    await interaction.member.roles.add(role, "Wails Discord verification");
    return interaction.editReply("You are now verified. Welcome to Wails!");
  }

  async handleButton(interaction) {
    if (interaction.customId === TICKET_CREATE_ID) return this.createTicket(interaction);
    if (interaction.customId === TICKET_CLOSE_ID) return this.closeTicket(interaction);
    if (interaction.customId === TICKET_HUMAN_HANDOFF_ID) return this.handoffButton(interaction);
    if (interaction.customId === VERIFY_ID) return this.verify(interaction);
    return undefined;
  }

  async welcome(member) {
    const channelId = this.config.discord.welcomeChannelId;
    if (!channelId) return;
    const channel = await member.guild.channels.fetch(channelId).catch(() => null);
    if (!channel?.isTextBased()) return;

    const embed = brandEmbed(
      createEmbed().setTitle("Welcome to Wails").setDescription(`Welcome ${member}! Please read the server rules and verify to get started.`),
    );
    await channel.send({ embeds: [embed], files: [logoAttachment()] });
  }
}

module.exports = {
  TICKET_CLOSE_ID,
  TICKET_CREATE_ID,
  TICKET_HUMAN_HANDOFF_ID,
  VERIFY_ID,
  TicketService,
  ticketControlComponents,
};
