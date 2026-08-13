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
  assert.doesNotThrow(() => assertStartupConfig(config));

  const missingCategories = loadConfig({ ...BASE_ENV, NVIDIA_API_KEY: "secret", SUPPORT_ROLE_IDS: "423456789012345678" });
  assert.throws(() => assertStartupConfig(missingCategories), /AI_TICKET_CATEGORY_ID/);
});
