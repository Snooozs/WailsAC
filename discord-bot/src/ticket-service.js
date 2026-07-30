const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  PermissionFlagsBits,
} = require("discord.js");
const { brandEmbed, createEmbed, logoAttachment } = require("./brand");
const { isStaff } = require("./permissions");

const TICKET_CREATE_ID = "wails:ticket:create";
const TICKET_CLOSE_ID = "wails:ticket:close";
const VERIFY_ID = "wails:verify";

const TICKET_PERMISSIONS = [
  PermissionFlagsBits.ViewChannel,
  PermissionFlagsBits.SendMessages,
  PermissionFlagsBits.ReadMessageHistory,
  PermissionFlagsBits.AttachFiles,
  PermissionFlagsBits.EmbedLinks,
];

function ticketPanelComponents() {
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(TICKET_CREATE_ID).setLabel("Create Ticket").setEmoji("🎫").setStyle(ButtonStyle.Danger),
    ),
  ];
}

function closeTicketComponents() {
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(TICKET_CLOSE_ID).setLabel("Close Ticket").setEmoji("🔒").setStyle(ButtonStyle.Secondary),
    ),
  ];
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
  }

  async getTicketCategory(guild) {
    const configuredId = this.config.tickets.categoryId;
    if (configuredId) {
      const category = await guild.channels.fetch(configuredId).catch(() => null);
      if (!category || category.type !== ChannelType.GuildCategory) {
        throw new Error("TICKET_CATEGORY_ID does not identify a category in this guild.");
      }
      return category;
    }

    const existing = guild.channels.cache.find((channel) => channel.type === ChannelType.GuildCategory && channel.name === "Wails Tickets");
    if (existing) return existing;
    return guild.channels.create({ name: "Wails Tickets", type: ChannelType.GuildCategory, reason: "Wails ticket system setup" });
  }

  isOpenTicketChannel(channel) {
    return channel?.type === ChannelType.GuildText && channel.name.startsWith("ticket-");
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
    if (!guild) return interaction.reply({ content: "Tickets are only available inside a Discord server.", ephemeral: true });

    await interaction.deferReply({ ephemeral: true });
    const openTickets = await this.openTicketsFor(guild, interaction.user.id);
    if (openTickets.length >= this.config.tickets.limit) {
      return interaction.editReply(`You already have ${this.config.tickets.limit} open ticket(s). Please close one first.`);
    }

    const category = await this.getTicketCategory(guild);
    const overwrites = [
      { id: guild.roles.everyone.id, deny: [PermissionFlagsBits.ViewChannel] },
      { id: interaction.user.id, allow: TICKET_PERMISSIONS },
      { id: this.client.user.id, allow: TICKET_PERMISSIONS },
      ...[...new Set([...this.config.discord.supportRoleIds, ...this.config.discord.adminRoleIds])].map((id) => ({
        id,
        allow: TICKET_PERMISSIONS,
      })),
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
    });

    const description = [
      `Hello ${interaction.user}, describe your request in as much detail as possible.`,
      "Attach screenshots, logs, or relevant server information when helpful.",
      "A member of the Wails team will respond here.",
    ];
    if (this.config.links.termsUrl) description.push(`By opening this ticket you accept our [Terms of Service](${this.config.links.termsUrl}).`);

    const embed = brandEmbed(createEmbed().setTitle("Wails Support Ticket").setDescription(description.join("\n\n")));
    const staffMentions = [...this.config.discord.supportRoleIds, ...this.config.discord.adminRoleIds].map((id) => `<@&${id}>`).join(" ");
    await channel.send({
      content: [interaction.user.toString(), staffMentions].filter(Boolean).join(" "),
      embeds: [embed],
      components: closeTicketComponents(),
      files: [logoAttachment()],
    });

    return interaction.editReply(`Your ticket has been created: ${channel}`);
  }

  async closeTicket(interaction) {
    const channel = interaction.channel;
    const record = this.store.get(channel?.id);
    if (!record || !this.isOpenTicketChannel(channel)) {
      return interaction.reply({ content: "This command can only be used inside an active Wails ticket.", ephemeral: true });
    }

    const canClose = record.ownerId === interaction.user.id || isStaff(interaction.member, this.config);
    if (!canClose) return interaction.reply({ content: "You do not have permission to close this ticket.", ephemeral: true });

    await interaction.deferReply({ ephemeral: true });
    await this.store.remove(channel.id);
    await channel.delete(`Wails ticket closed by ${interaction.user.tag}`);
    return interaction.editReply("Ticket closed.");
  }

  async closeAllTickets(interaction) {
    if (!isStaff(interaction.member, this.config)) {
      return interaction.reply({ content: "You do not have permission to close tickets.", ephemeral: true });
    }

    await interaction.deferReply({ ephemeral: true });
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
    if (!tickets.length) return interaction.reply({ content: "You currently have no open tickets.", ephemeral: true });

    const embed = brandEmbed(
      createEmbed()
        .setTitle("Your Wails Tickets")
        .setDescription(tickets.map(({ channel }) => `• ${channel}`).join("\n"))
        .addFields({ name: "Open tickets", value: `${tickets.length}/${this.config.tickets.limit}`, inline: true }),
    );
    return interaction.reply({ embeds: [embed], files: [logoAttachment()], ephemeral: true });
  }

  async showAllTickets(interaction) {
    if (!isStaff(interaction.member, this.config)) {
      return interaction.reply({ content: "You do not have permission to view all tickets.", ephemeral: true });
    }

    await interaction.deferReply({ ephemeral: true });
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
      return interaction.reply({ content: "You do not have permission to set up tickets.", ephemeral: true });
    }

    const channel = targetChannel || interaction.channel;
    if (!channel?.isTextBased()) return interaction.reply({ content: "Choose a text channel for the ticket panel.", ephemeral: true });

    const description = [
      "Need help with Wails? Create a private support ticket.",
      `You can have up to ${this.config.tickets.limit} open ticket(s) at the same time.`,
      "Please describe your request directly and include useful logs or screenshots.",
    ];
    if (this.config.links.termsUrl) description.push(`[Terms of Service](${this.config.links.termsUrl})`);
    const embed = brandEmbed(createEmbed().setTitle("Wails Support").setDescription(description.join("\n\n")), "Wails • Ticket System");
    await channel.send({ embeds: [embed], components: ticketPanelComponents(), files: [logoAttachment()] });
    return interaction.reply({ content: `Ticket panel sent to ${channel}.`, ephemeral: true });
  }

  async setupVerifyPanel(interaction, targetChannel) {
    if (!isStaff(interaction.member, this.config)) {
      return interaction.reply({ content: "You do not have permission to set up verification.", ephemeral: true });
    }
    if (!this.config.discord.verifiedRoleId) {
      return interaction.reply({ content: "VERIFIED_ROLE_ID must be configured before verification can be set up.", ephemeral: true });
    }

    const channel = targetChannel || interaction.channel;
    if (!channel?.isTextBased()) return interaction.reply({ content: "Choose a text channel for the verification panel.", ephemeral: true });

    const embed = brandEmbed(
      createEmbed().setTitle("Verify for Wails").setDescription("Click the button below to verify and access the server."),
      "Wails • Verification",
    );
    await channel.send({ embeds: [embed], components: verifyComponents(), files: [logoAttachment()] });
    return interaction.reply({ content: `Verification panel sent to ${channel}.`, ephemeral: true });
  }

  async verify(interaction) {
    const roleId = this.config.discord.verifiedRoleId;
    if (!roleId) return interaction.reply({ content: "Verification is not configured yet.", ephemeral: true });

    await interaction.deferReply({ ephemeral: true });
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

module.exports = { TicketService };
