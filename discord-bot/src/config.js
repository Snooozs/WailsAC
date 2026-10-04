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

function discordId(value, name) {
  const normalized = optional(value);
  if (normalized && !/^\d{16,22}$/.test(normalized)) throw new Error(`${name} must be a Discord ID.`);
  return normalized;
}

function loadConfig(env = process.env) {
  const apiBaseUrl = optional(env.WAILS_API_BASE_URL)?.replace(/\/+$/, "") || null;
  const apiKey = optional(env.WAILS_API_KEY);
  const apiSecret = optional(env.WAILS_API_SECRET);
  const rulesChannelId = optional(env.RULES_CHANNEL_ID);
  const trialSecret = optional(env.TRIAL_KEY_BOT_SECRET);
  const trialBaseUrl = optional(env.TRIAL_API_BASE_URL)?.replace(/\/+$/, "") || apiBaseUrl;
  const minAccountAgeDays = Number.parseInt(env.TRIAL_MIN_ACCOUNT_AGE_DAYS ?? "", 10);
  const nvidiaApiKey = optional(env.NVIDIA_API_KEY);
  const nvidiaBaseUrl = optional(env.NVIDIA_BASE_URL)?.replace(/\/+$/, "") || "https://integrate.api.nvidia.com/v1";
  const nvidiaMaxTokens = Math.min(16_384, Math.max(512, positiveInteger(env.NVIDIA_MAX_TOKENS, 8_192)));

  if ((apiBaseUrl || apiKey || apiSecret) && !(apiBaseUrl && apiKey && apiSecret)) {
    throw new Error("WAILS_API_BASE_URL, WAILS_API_KEY and WAILS_API_SECRET must be configured together.");
  }
  if (trialSecret && !trialBaseUrl) {
    throw new Error("TRIAL_KEY_BOT_SECRET needs TRIAL_API_BASE_URL or WAILS_API_BASE_URL.");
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
    ai: {
      enabled: Boolean(nvidiaApiKey),
      baseUrl: nvidiaBaseUrl,
      model: optional(env.NVIDIA_MODEL) || "nvidia/nemotron-3-ultra-550b-a55b",
      apiKey: nvidiaApiKey,
      maxContextMessages: Math.min(100, positiveInteger(env.NVIDIA_CONTEXT_MESSAGES, 30)),
      maxTokens: nvidiaMaxTokens,
      maxContinuations: 2,
      maxRetries: Math.min(4, positiveInteger(env.NVIDIA_MAX_RETRIES, 2)),
      retryBaseMs: Math.min(10_000, Math.max(250, positiveInteger(env.NVIDIA_RETRY_BASE_MS, 1_000))),
      maxConcurrentRequests: Math.min(10, positiveInteger(env.NVIDIA_MAX_CONCURRENT_REQUESTS, 3)),
      requestsPerMinute: Math.min(30, positiveInteger(env.NVIDIA_REQUESTS_PER_MINUTE, 6)),
      timeoutMs: Math.min(300_000, Math.max(60_000, positiveInteger(env.NVIDIA_TIMEOUT_MS, 120_000))),
    },
    trial: {
      baseUrl: trialSecret ? trialBaseUrl : null,
      secret: trialSecret,
      redeemUrl: optional(env.TRIAL_REDEEM_URL) || "https://wailsac.eu/dashboard/redeem",
      minAccountAgeDays: Number.isSafeInteger(minAccountAgeDays) && minAccountAgeDays >= 0 ? Math.min(365, minAccountAgeDays) : 7,
    },
    customerRole: {
      // Default is the Wails customer role; CUSTOMER_ROLE_ID=off disables the sync.
      roleId: env.CUSTOMER_ROLE_ID?.trim().toLowerCase() === "off"
        ? null
        : discordId(env.CUSTOMER_ROLE_ID, "CUSTOMER_ROLE_ID") || "1507720359284051978",
      syncMs: Math.min(60, Math.max(1, positiveInteger(env.CUSTOMER_ROLE_SYNC_MINUTES, 5))) * 60_000,
    },
    rules: {
      channelId: rulesChannelId,
      emoji: optional(env.RULES_EMOJI) || "✅",
    },
    tickets: {
      categoryId: discordId(env.TICKET_CATEGORY_ID, "TICKET_CATEGORY_ID"),
      aiCategoryId: discordId(env.AI_TICKET_CATEGORY_ID, "AI_TICKET_CATEGORY_ID"),
      humanCategoryId: discordId(env.HUMAN_TICKET_CATEGORY_ID, "HUMAN_TICKET_CATEGORY_ID"),
      limit: Math.min(10, positiveInteger(env.TICKET_LIMIT, 2)),
      storePath: path.resolve(__dirname, "..", "data", "tickets.json"),
    },
  };
}

function assertStartupConfig(config) {
  if (!config.discord.token) throw new Error("DISCORD_TOKEN is required.");
  if (!config.discord.clientId) throw new Error("DISCORD_CLIENT_ID is required.");
  if (config.ai.enabled) {
    if (!config.tickets.aiCategoryId) throw new Error("AI_TICKET_CATEGORY_ID is required when NVIDIA_API_KEY is configured.");
    if (!config.tickets.humanCategoryId) throw new Error("HUMAN_TICKET_CATEGORY_ID is required when NVIDIA_API_KEY is configured.");
    if (config.tickets.aiCategoryId === config.tickets.humanCategoryId) {
      throw new Error("AI_TICKET_CATEGORY_ID and HUMAN_TICKET_CATEGORY_ID must identify different categories.");
    }
    if (!config.discord.supportRoleIds.length) {
      throw new Error("SUPPORT_ROLE_IDS must contain at least one role when NVIDIA_API_KEY is configured.");
    }
  }
}

module.exports = { assertStartupConfig, loadConfig };
