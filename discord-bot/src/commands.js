const {
  ChannelType,
  EmbedBuilder,
  MessageFlags,
  SlashCommandBuilder,
} = require("discord.js");
const { brandEmbed, createEmbed, logoAttachment } = require("./brand");
const { isBotOwner, isStaff } = require("./permissions");
const { TRIAL_END_DE, TRIAL_END_EN, trialActive } = require("./support-knowledge");

function configuredLinks(config) {
  const links = [];
  if (config.links.dashboardUrl) links.push(`[Dashboard](${config.links.dashboardUrl})`);
  if (config.links.downloadUrl) links.push(`[Download](${config.links.downloadUrl})`);
  if (config.links.inviteUrl) links.push(`[Discord](${config.links.inviteUrl})`);
  return links.length ? links.join(" • ") : "Ask the Wails team for the appropriate link.";
}

function parseEmbedColor(input) {
  if (!input) return null;
  const normalized = input.trim().replace(/^#/, "");
  if (!/^[0-9a-fA-F]{6}$/.test(normalized)) return null;
  return Number.parseInt(normalized, 16);
}

function formatDate(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Unknown" : `<t:${Math.floor(date.getTime() / 1000)}:f>`;
}

async function requireStaff(interaction, config) {
  if (isStaff(interaction.member, config)) return true;
  await interaction.reply({ content: "You do not have permission to use this command.", flags: MessageFlags.Ephemeral });
  return false;
}

function panelNotConfiguredMessage() {
  return "The Wails API is not configured for this bot. Set WAILS_API_BASE_URL, WAILS_API_KEY and WAILS_API_SECRET.";
}

function listBansEmbed(bans, title) {
  const embed = createEmbed().setTitle(title);
  if (!bans.length) return brandEmbed(embed.setDescription("No active bans found."));

  const lines = bans.slice(0, 10).map((ban) => {
    const player = ban.playerName || "Unknown player";
    const type = ban.detectionType || "Unknown";
    return `• **${player}** — ${type} — ${formatDate(ban.bannedAt)}`;
  });
  if (bans.length > lines.length) lines.push(`…and ${bans.length - lines.length} more.`);
  return brandEmbed(embed.setDescription(lines.join("\n")));
}

function createCommands({ client, config, panelClient, rulesGate, ticketService, trialService }) {
  const commands = [
    {
      data: new SlashCommandBuilder()
        .setName("trialsetup")
        .setDescription("Post the free-trial key button")
        .addChannelOption((option) => option.setName("channel").setDescription("Target text channel").addChannelTypes(ChannelType.GuildText)),
      execute: (interaction) => trialService.setupPanel(interaction, interaction.options.getChannel("channel")),
    },
    {
      data: new SlashCommandBuilder()
        .setName("verifysetup")
        .setDescription("Post the Wails verification button")
        .addChannelOption((option) => option.setName("channel").setDescription("Target text channel").addChannelTypes(ChannelType.GuildText)),
      execute: (interaction) => ticketService.setupVerifyPanel(interaction, interaction.options.getChannel("channel")),
    },
    {
      data: new SlashCommandBuilder()
        .setName("ticketsetup")
        .setDescription("Post the Wails support-ticket panel")
        .addChannelOption((option) => option.setName("channel").setDescription("Target text channel").addChannelTypes(ChannelType.GuildText)),
      execute: (interaction) => ticketService.setupTicketPanel(interaction, interaction.options.getChannel("channel")),
    },
    {
      data: new SlashCommandBuilder()
        .setName("rulesetup")
        .setDescription("Require a reaction to the newest rules message before verification")
        .addChannelOption((option) => option.setName("channel").setDescription("Rules text channel").setRequired(true).addChannelTypes(ChannelType.GuildText))
        .addStringOption((option) => option.setName("emoji").setDescription("Required reaction (defaults to ✅)").setMaxLength(64)),
      execute: async (interaction) => {
        if (!isBotOwner(interaction.user, interaction.member, config)) {
          return interaction.reply({ content: "Only the configured bot owner or a Discord administrator can set the rules gate.", flags: MessageFlags.Ephemeral });
        }
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const rule = await rulesGate.configure(
          interaction.guild,
          interaction.options.getChannel("channel", true),
          interaction.options.getString("emoji") || "✅",
        );
        const reconciliation = await rulesGate.reconcile();
        const removalNotice = reconciliation.removed ? ` Removed the verified role from ${reconciliation.removed} member(s) without that reaction.` : "";
        return interaction.editReply(`Rules gate enabled: react with ${rule.emoji} to the configured rules message before verifying.${removalNotice}`);
      },
    },
    {
      data: new SlashCommandBuilder().setName("close").setDescription("Close the current Wails ticket"),
      execute: (interaction) => ticketService.closeTicket(interaction),
    },
    {
      data: new SlashCommandBuilder().setName("closetickets").setDescription("Close all open Wails tickets"),
      execute: (interaction) => ticketService.closeAllTickets(interaction),
    },
    {
      data: new SlashCommandBuilder().setName("mytickets").setDescription("Show your open Wails tickets"),
      execute: (interaction) => ticketService.showMyTickets(interaction),
    },
    {
      data: new SlashCommandBuilder().setName("alltickets").setDescription("List all open Wails tickets"),
      execute: (interaction) => ticketService.showAllTickets(interaction),
    },
    {
      data: new SlashCommandBuilder()
        .setName("message")
        .setDescription("Send a branded message as Wails")
        .addChannelOption((option) => option.setName("channel").setDescription("Target text channel").setRequired(true).addChannelTypes(ChannelType.GuildText))
        .addStringOption((option) => option.setName("message").setDescription("Message content").setRequired(true).setMaxLength(4000))
        .addStringOption((option) => option.setName("title").setDescription("Optional embed title").setMaxLength(256))
        .addStringOption((option) => option.setName("color").setDescription("Optional six-digit hex color, e.g. E10600").setMaxLength(7)),
      execute: async (interaction) => {
        if (!isBotOwner(interaction.user, interaction.member, config)) {
          return interaction.reply({ content: "Only the configured bot owner or a Discord administrator can use this command.", flags: MessageFlags.Ephemeral });
        }
        const colorValue = interaction.options.getString("color");
        const color = parseEmbedColor(colorValue);
        if (colorValue && color === null) {
          return interaction.reply({ content: "Use a six-digit hex color such as #E10600.", flags: MessageFlags.Ephemeral });
        }
        const target = interaction.options.getChannel("channel", true);
        const embed = new EmbedBuilder().setColor(color ?? 0xe10600).setDescription(interaction.options.getString("message", true));
        if (interaction.options.getString("title")) embed.setTitle(interaction.options.getString("title"));
        brandEmbed(embed, `Wails • Sent by ${interaction.user.displayName}`);
        await target.send({ embeds: [embed], files: [logoAttachment()] });
        return interaction.reply({ content: `Message sent to ${target}.`, flags: MessageFlags.Ephemeral });
      },
    },
    {
      data: new SlashCommandBuilder().setName("serverinfo").setDescription("Display information about this Discord server"),
      execute: async (interaction) => {
        const guild = interaction.guild;
        const embed = brandEmbed(
          createEmbed()
            .setTitle(`${guild.name} Information`)
            .addFields(
              { name: "Members", value: String(guild.memberCount), inline: true },
              { name: "Roles", value: String(guild.roles.cache.size), inline: true },
              { name: "Channels", value: String(guild.channels.cache.size), inline: true },
              { name: "Created", value: `<t:${Math.floor(guild.createdTimestamp / 1000)}:D>`, inline: true },
            ),
        );
        return interaction.reply({ embeds: [embed], files: [logoAttachment()] });
      },
    },
    {
      data: new SlashCommandBuilder().setName("ping").setDescription("Check Wails bot latency"),
      execute: (interaction) => {
        const embed = brandEmbed(
          createEmbed().setTitle("Pong").setDescription(`Gateway latency: **${Math.round(client.ws.ping)} ms**`),
        );
        return interaction.reply({ embeds: [embed], files: [logoAttachment()] });
      },
    },
    {
      data: new SlashCommandBuilder().setName("licensede").setDescription("Wails-Lizenzinformationen auf Deutsch"),
      execute: (interaction) => {
        const description = [
          "Wails schützt deinen FiveM-Server mit einer serverautoritativen Anticheat-Infrastruktur.",
          "Für eine Lizenz oder Support erstelle bitte ein Ticket.",
          ...(trialActive() ? [`Kostenlose Testphase bis zum ${TRIAL_END_DE}: Hol dir deinen Key über den Trial-Button im Discord.`] : []),
          configuredLinks(config),
        ].join("\n\n");
        const embed = brandEmbed(createEmbed().setTitle("Wails Lizenz & Support").setDescription(description));
        return interaction.reply({ embeds: [embed], files: [logoAttachment()] });
      },
    },
    {
      data: new SlashCommandBuilder().setName("licenseen").setDescription("Wails license information in English"),
      execute: (interaction) => {
        const description = [
          "Wails protects your FiveM server with a server-authoritative anticheat infrastructure.",
          "For licensing or support, please create a ticket.",
          ...(trialActive() ? [`Free trial until ${TRIAL_END_EN}: get your key with the trial button on the Discord.`] : []),
          configuredLinks(config),
        ].join("\n\n");
        const embed = brandEmbed(createEmbed().setTitle("Wails Licensing & Support").setDescription(description));
        return interaction.reply({ embeds: [embed], files: [logoAttachment()] });
      },
    },
    {
      data: new SlashCommandBuilder()
        .setName("wails")
        .setDescription("Read Wails status through the configured API")
        .addSubcommand((subcommand) => subcommand.setName("stats").setDescription("Show Wails platform statistics"))
        .addSubcommand((subcommand) =>
          subcommand
            .setName("bans")
            .setDescription("List or search active bans for the API key's license")
            .addIntegerOption((option) => option.setName("limit").setDescription("Result limit (1-50)").setMinValue(1).setMaxValue(50))
            .addStringOption((option) => option.setName("query").setDescription("Optional player name or ban search").setMaxLength(100)),
        )
        .addSubcommand((subcommand) =>
          subcommand
            .setName("player")
            .setDescription("Search players on the API key's license")
            .addStringOption((option) => option.setName("query").setDescription("Player name").setRequired(true).setMinLength(1).setMaxLength(100)),
        )
        .addSubcommand((subcommand) => subcommand.setName("api-usage").setDescription("Show API-key quota usage")),
      execute: async (interaction) => {
        if (!(await requireStaff(interaction, config))) return;
        if (!panelClient.configured) return interaction.reply({ content: panelNotConfiguredMessage(), flags: MessageFlags.Ephemeral });

        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const subcommand = interaction.options.getSubcommand();
        if (subcommand === "stats") {
          const stats = await panelClient.stats();
          const embed = brandEmbed(
            createEmbed()
              .setTitle("Wails Platform Status")
              .addFields(
                { name: "Online Servers", value: String(stats.onlineServers ?? 0), inline: true },
                { name: "Online Players", value: String(stats.onlinePlayers ?? 0), inline: true },
                { name: "Protected Servers", value: String(stats.totalServers ?? 0), inline: true },
                { name: "Bans Today", value: String(stats.totalBansToday ?? 0), inline: true },
              ),
          );
          return interaction.editReply({ embeds: [embed], files: [logoAttachment()] });
        }

        if (subcommand === "bans") {
          const query = interaction.options.getString("query");
          const bans = query
            ? await panelClient.searchBans(query)
            : await panelClient.recentBans(interaction.options.getInteger("limit") || 10);
          return interaction.editReply({ embeds: [listBansEmbed(bans, query ? "Wails Ban Search" : "Recent Wails Bans")], files: [logoAttachment()] });
        }

        if (subcommand === "player") {
          const players = await panelClient.searchPlayer(interaction.options.getString("query", true));
          const embed = createEmbed().setTitle("Wails Player Search");
          if (!players.length) {
            embed.setDescription("No matching players found.");
          } else {
            const lines = players.slice(0, 10).map((player) => {
              const status = player.isBanned ? "BANNED" : "Not banned";
              return `• **${player.playerName}** — ${status}`;
            });
            embed.setDescription(lines.join("\n"));
          }
          return interaction.editReply({ embeds: [brandEmbed(embed)], files: [logoAttachment()] });
        }

        const usage = await panelClient.apiUsage();
        const embed = brandEmbed(
          createEmbed()
            .setTitle("Wails API Usage")
            .addFields(
              { name: "Remaining", value: String(usage.usage?.remaining ?? 0), inline: true },
              { name: "Limit", value: String(usage.usage?.limit ?? 0), inline: true },
              { name: "Resets", value: formatDate(usage.period?.resetAt), inline: false },
            ),
        );
        return interaction.editReply({ embeds: [embed], files: [logoAttachment()] });
      },
    },
  ];

  for (const command of commands) command.data.setDMPermission(false);
  return new Map(commands.map((command) => [command.data.name, command]));
}

module.exports = { createCommands };
