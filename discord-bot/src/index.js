require("dotenv").config();

const { ActivityType, Client, Events, GatewayIntentBits, MessageFlags, Partials, REST, Routes } = require("discord.js");
const { assertStartupConfig, loadConfig } = require("./config");
const { discordErrorCode, isStaleDiscordResourceError } = require("./discord-errors");
const { AiSupportService } = require("./ai-support-service");
const { createCommands } = require("./commands");
const { CustomerRoleService } = require("./customer-role-service");
const { NvidiaClient } = require("./nvidia-client");
const { PanelClient } = require("./panel-client");
const { RulesGate } = require("./rules-gate");
const { TicketService } = require("./ticket-service");
const { TicketStore } = require("./ticket-store");
const { TrialService } = require("./trial-service");

async function deployCommands(config, commands) {
  const rest = new REST({ version: "10" }).setToken(config.discord.token);
  const body = [...commands.values()].map((command) => command.data.toJSON());
  const route = config.discord.guildId
    ? Routes.applicationGuildCommands(config.discord.clientId, config.discord.guildId)
    : Routes.applicationCommands(config.discord.clientId);

  await rest.put(route, { body });
  console.log(`Registered ${body.length} ${config.discord.guildId ? "guild" : "global"} slash command(s).`);
}

function applyCooldown(interaction, cooldowns) {
  const key = `${interaction.commandName}:${interaction.user.id}`;
  const now = Date.now();
  const until = cooldowns.get(key) || 0;
  if (until > now) {
    const seconds = Math.ceil((until - now) / 1000);
    interaction.reply({ content: `Please wait ${seconds} second(s) before using this command again.`, flags: MessageFlags.Ephemeral }).catch(() => undefined);
    return true;
  }
  cooldowns.set(key, now + 2_000);
  return false;
}

async function main() {
  const config = loadConfig();
  assertStartupConfig(config);

  const client = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMembers,
      GatewayIntentBits.GuildMessageReactions,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.MessageContent,
    ],
    partials: [Partials.Channel, Partials.Message, Partials.Reaction, Partials.User],
  });
  const store = new TicketStore(config.tickets.storePath);
  const rulesGate = new RulesGate({ client, config, store });
  const ticketService = new TicketService({ client, config, rulesGate, store });
  const nvidiaClient = new NvidiaClient(config.ai);
  const aiSupportService = new AiSupportService({ client, config, nvidiaClient, ticketService });
  const panelClient = new PanelClient(config.panelApi);
  const trialService = new TrialService({ config });
  const customerRoleService = new CustomerRoleService({ client, config });
  const commands = createCommands({ client, config, panelClient, rulesGate, ticketService, trialService });
  const cooldowns = new Map();

  client.once(Events.ClientReady, async (readyClient) => {
    console.log(`Logged in as ${readyClient.user.tag}.`);
    readyClient.user.setPresence({ activities: [{ name: "Wails support", type: ActivityType.Watching }], status: "online" });

    try {
      await store.init();
      await ticketService.initialize();
      const initializedRules = await rulesGate.initialize();
      if (initializedRules) console.log("Initialized the rules gate from the newest message in the configured rules channel.");
      const reconciliation = await rulesGate.reconcile();
      if (!reconciliation.skipped && reconciliation.removed) {
        console.log(`Removed the verified role from ${reconciliation.removed} member(s) without the required rules reaction.`);
      }
      await deployCommands(config, commands);
      if (customerRoleService.start()) console.log("Customer role sync started.");
      if (trialService.configured) trialService.startPanelRefresh(readyClient);
    } catch (error) {
      console.error("Startup failed:", error instanceof Error ? error.message : error);
      process.exitCode = 1;
      await readyClient.destroy();
    }
  });

  client.on(Events.GuildMemberAdd, (member) => {
    ticketService.welcome(member).catch((error) => console.error("Welcome message failed:", error instanceof Error ? error.message : error));
    customerRoleService
      .handleMemberAdd(member)
      .catch((error) => console.error("Customer role on join failed:", error instanceof Error ? error.message : error));
  });

  client.on(Events.MessageReactionRemove, (reaction, user) => {
    rulesGate
      .handleReactionRemoval(reaction, user)
      .catch((error) => console.error("Rules reaction removal handling failed:", error instanceof Error ? error.message : error));
  });

  client.on(Events.MessageReactionRemoveAll, (message) => {
    rulesGate
      .handleReactionsCleared(message)
      .catch((error) => console.error("Rules reaction clear handling failed:", error instanceof Error ? error.message : error));
  });

  client.on(Events.MessageReactionRemoveEmoji, (reaction) => {
    rulesGate
      .handleReactionsCleared(reaction.message)
      .catch((error) => console.error("Rules emoji clear handling failed:", error instanceof Error ? error.message : error));
  });

  client.on(Events.MessageCreate, (message) => {
    aiSupportService
      .handleMessage(message)
      .catch((error) => console.error("AI ticket handling failed:", error instanceof Error ? error.message : error));
  });

  client.on(Events.InteractionCreate, async (interaction) => {
    try {
      if (interaction.isButton()) {
        if (await trialService.handleButton(interaction)) return;
        await ticketService.handleButton(interaction);
        return;
      }
      if (!interaction.isChatInputCommand()) return;
      if (applyCooldown(interaction, cooldowns)) return;

      const command = commands.get(interaction.commandName);
      if (!command) return;
      await command.execute(interaction);
    } catch (error) {
      if (isStaleDiscordResourceError(error)) {
        console.warn(JSON.stringify({
          event: "stale_interaction_response_ignored",
          timestamp: new Date().toISOString(),
          code: discordErrorCode(error),
          command: interaction.isChatInputCommand() ? interaction.commandName : null,
          customId: interaction.isButton() ? interaction.customId : null,
        }));
        return;
      }
      console.error("Interaction failed:", error instanceof Error ? error.message : error);
      const payload = { content: "An unexpected error occurred. Please try again later.", flags: MessageFlags.Ephemeral };
      if (interaction.isRepliable()) {
        if (interaction.deferred || interaction.replied) await interaction.followUp(payload).catch(() => undefined);
        else await interaction.reply(payload).catch(() => undefined);
      }
    }
  });

  process.on("unhandledRejection", (error) => {
    console.error("Unhandled promise rejection:", error instanceof Error ? error.message : error);
  });

  await client.login(config.discord.token);
}

main().catch((error) => {
  console.error("Unable to start Wails Discord bot:", error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
