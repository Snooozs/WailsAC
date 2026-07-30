const path = require("node:path");

function optional(value) {
  const normalized = value?.trim();
  return normalized || null;
}

function ids(value) {
  return (value || "")
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => /^\d{16,22}$/.test(entry));
}

function positiveInteger(value, fallback) {
  const parsed = Number.parseInt(value || "", 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function loadConfig(env = process.env) {
  const apiBaseUrl = optional(env.WAILS_API_BASE_URL)?.replace(/\/+$/, "") || null;
  const apiKey = optional(env.WAILS_API_KEY);
  const apiSecret = optional(env.WAILS_API_SECRET);
  const rulesChannelId = optional(env.RULES_CHANNEL_ID);

  if ((apiBaseUrl || apiKey || apiSecret) && !(apiBaseUrl && apiKey && apiSecret)) {
    throw new Error("WAILS_API_BASE_URL, WAILS_API_KEY and WAILS_API_SECRET must be configured together.");
  }

  return {
    discord: {
      token: optional(env.DISCORD_TOKEN),
      clientId: optional(env.DISCORD_CLIENT_ID),
      guildId: optional(env.DISCORD_GUILD_ID),
      ownerId: optional(env.BOT_OWNER_ID),
      welcomeChannelId: optional(env.WELCOME_CHANNEL_ID),
      verifiedRoleId: optional(env.VERIFIED_ROLE_ID),
      supportRoleIds: ids(env.SUPPORT_ROLE_IDS),
      adminRoleIds: ids(env.ADMIN_ROLE_IDS),
    },
    links: {
      inviteUrl: optional(env.DISCORD_INVITE_URL),
      dashboardUrl: optional(env.WAILS_DASHBOARD_URL),
      downloadUrl: optional(env.WAILS_DOWNLOAD_URL),
      termsUrl: optional(env.WAILS_TERMS_URL),
    },
    panelApi: apiBaseUrl
      ? {
          baseUrl: apiBaseUrl,
          key: apiKey,
          secret: apiSecret,
        }
      : null,
    rules: {
      channelId: rulesChannelId,
      emoji: optional(env.RULES_EMOJI) || "✅",
    },
    tickets: {
      categoryId: optional(env.TICKET_CATEGORY_ID),
      limit: Math.min(10, positiveInteger(env.TICKET_LIMIT, 2)),
      storePath: path.resolve(__dirname, "..", "data", "tickets.json"),
    },
  };
}

function assertStartupConfig(config) {
  if (!config.discord.token) throw new Error("DISCORD_TOKEN is required.");
  if (!config.discord.clientId) throw new Error("DISCORD_CLIENT_ID is required.");
}

module.exports = { assertStartupConfig, loadConfig };
