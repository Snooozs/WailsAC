const assert = require("node:assert/strict");
const test = require("node:test");
const { assertStartupConfig, loadConfig } = require("../src/config");

const BASE_ENV = {
  DISCORD_TOKEN: "token",
  DISCORD_CLIENT_ID: "123456789012345678",
};

test("the existing bot remains valid with AI support disabled", () => {
  const config = loadConfig({ ...BASE_ENV, TICKET_CATEGORY_ID: "223456789012345678" });
  assert.equal(config.ai.enabled, false);
  assert.equal(config.tickets.categoryId, "223456789012345678");
  assert.doesNotThrow(() => assertStartupConfig(config));
});

test("AI support requires two distinct categories and a support role", () => {
  const config = loadConfig({
    ...BASE_ENV,
    NVIDIA_API_KEY: "secret",
    AI_TICKET_CATEGORY_ID: "223456789012345678",
    HUMAN_TICKET_CATEGORY_ID: "323456789012345678",
    SUPPORT_ROLE_IDS: "423456789012345678",
  });
  assert.equal(config.ai.enabled, true);
  assert.equal(config.ai.baseUrl, "https://integrate.api.nvidia.com/v1");
  assert.equal(config.ai.model, "nvidia/nemotron-3-ultra-550b-a55b");
  assert.equal(config.ai.maxContextMessages, 30);
  assert.equal(config.ai.maxTokens, 8_192);
  assert.equal(config.ai.maxRetries, 2);
  assert.equal(config.ai.retryBaseMs, 1_000);
  assert.equal(config.ai.maxConcurrentRequests, 3);
  assert.equal(config.ai.timeoutMs, 120_000);
  assert.doesNotThrow(() => assertStartupConfig(config));

  const missingCategories = loadConfig({ ...BASE_ENV, NVIDIA_API_KEY: "secret", SUPPORT_ROLE_IDS: "423456789012345678" });
  assert.throws(() => assertStartupConfig(missingCategories), /AI_TICKET_CATEGORY_ID/);
});

test("SUPPORT_ROLE_IDS takes several roles, including 19-digit IDs", () => {
  const config = loadConfig({ ...BASE_ENV, SUPPORT_ROLE_IDS: "423456789012345678, 1565079619512836136" });
  assert.deepEqual(config.discord.supportRoleIds, ["423456789012345678", "1565079619512836136"]);
});

test("AI token, context, reasoning, and timeout settings stay within safe bounds", () => {
  const config = loadConfig({
    ...BASE_ENV,
    NVIDIA_API_KEY: "secret",
    NVIDIA_CONTEXT_MESSAGES: "999",
    NVIDIA_MAX_TOKENS: "999999",
    NVIDIA_MAX_RETRIES: "999",
    NVIDIA_RETRY_BASE_MS: "999999",
    NVIDIA_MAX_CONCURRENT_REQUESTS: "999",
    NVIDIA_TIMEOUT_MS: "999999",
  });

  assert.equal(config.ai.maxContextMessages, 100);
  assert.equal(config.ai.maxTokens, 16_384);
  assert.equal(config.ai.maxRetries, 4);
  assert.equal(config.ai.retryBaseMs, 10_000);
  assert.equal(config.ai.maxConcurrentRequests, 10);
  assert.equal(config.ai.timeoutMs, 300_000);
});

test("AI timeout cannot be configured below a useful cloud-inference floor", () => {
  const config = loadConfig({ ...BASE_ENV, NVIDIA_API_KEY: "secret", NVIDIA_TIMEOUT_MS: "1000" });
  assert.equal(config.ai.timeoutMs, 60_000);
});
