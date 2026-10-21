const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { loadConfig } = require("../src/config");
const { TRIAL_ENDS_AT, WAILS_SUPPORT_KNOWLEDGE, buildSupportKnowledge, trialActive } = require("../src/support-knowledge");

const PLANS_FILE = path.join(__dirname, "..", "..", "Panel", "apps", "server", "src", "lib", "plans.ts");
const DOCS_FILE = path.join(__dirname, "..", "..", "Panel", "apps", "web", "app", "docs", "page.tsx");
const BEFORE_TRIAL_END = Date.parse("2026-10-21T12:00:00Z");
const AFTER_TRIAL_END = Date.parse("2026-11-01T00:00:00Z");

test("support knowledge says the shop is closed, names the website and does not promise purchases", () => {
  assert.match(WAILS_SUPPORT_KNOWLEDGE, /web shop is closed/);
  assert.match(WAILS_SUPPORT_KNOWLEDGE, /Never quote any other price/);
  assert.match(WAILS_SUPPORT_KNOWLEDGE, /never promise that a license can be bought/);
  assert.ok(WAILS_SUPPORT_KNOWLEDGE.includes("https://wailsac.eu"));
});

test("support knowledge quotes exactly the prices in plans.ts and no other amount", { skip: !fs.existsSync(PLANS_FILE) }, () => {
  const planPrices = [...fs.readFileSync(PLANS_FILE, "utf8").matchAll(/priceEur:\s*(\d+)/g)].map((match) => match[1]);
  assert.ok(planPrices.length >= 6, "plans.ts no longer lists the expected plans");
  const quoted = [...WAILS_SUPPORT_KNOWLEDGE.matchAll(/(\d+(?:[.,]\d{1,2})?) ?(?:EUR|€)/g)].map((match) => match[1]);
  assert.deepEqual([...new Set(quoted)].sort(), [...new Set(planPrices)].sort());
});

test("the free trial paragraph switches off after the campaign end", () => {
  const during = buildSupportKnowledge(BEFORE_TRIAL_END);
  assert.match(during, /Free trial \(until 31 October 2026\)/);
  assert.match(during, /within 1 hour/);
  assert.match(during, /at least 7 days old/);
  assert.equal(trialActive(BEFORE_TRIAL_END), true);

  const after = buildSupportKnowledge(AFTER_TRIAL_END);
  assert.match(after, /free trial ended on 31 October 2026/);
  assert.doesNotMatch(after, /Verified role/);
  assert.doesNotMatch(after, /within 1 hour/);
  assert.equal(trialActive(AFTER_TRIAL_END), false);
  assert.ok(TRIAL_ENDS_AT > BEFORE_TRIAL_END && TRIAL_ENDS_AT < AFTER_TRIAL_END);
});

test("the trial account age in the knowledge matches the bot default", () => {
  const config = loadConfig({ DISCORD_TOKEN: "token", DISCORD_CLIENT_ID: "123456789012345678" });
  assert.match(buildSupportKnowledge(BEFORE_TRIAL_END), new RegExp(`at least ${config.trial.minAccountAgeDays} days old`));
});

test("support knowledge carries the basic requirements and setup steps", () => {
  for (const fact of [
    "artifact 14317",
    "set onesync on",
    'add_ace resource.Wails command allow',
    'add_unsafe_child_process_permission "Wails"',
    'add_unsafe_worker_permission "Wails"',
    "complete FXServer restart",
    "/dashboard/redeem",
    "/dashboard/download",
    "Server Details",
    "IgnoredScripts",
    "wails_ignore",
  ]) {
    assert.ok(WAILS_SUPPORT_KNOWLEDGE.includes(fact), `missing: ${fact}`);
  }
});

test("console commands and ACE names match the public docs page", { skip: !fs.existsSync(DOCS_FILE) }, () => {
  const docs = fs.readFileSync(DOCS_FILE, "utf8");
  const commandsBlock = /const COMMANDS = \[([\s\S]*?)\] as const;/.exec(docs)?.[1] ?? "";
  const commands = [...commandsBlock.matchAll(/\["(wails [^"]+)",/g)].map((match) => match[1]);
  assert.ok(commands.length >= 7, "docs COMMANDS list not found");
  for (const command of commands) assert.ok(WAILS_SUPPORT_KNOWLEDGE.includes(command), `missing command: ${command}`);

  const aceNames = [...new Set(docs.match(/wails\.(?:integration|strict)\.[a-z-]+/g) ?? [])];
  assert.ok(aceNames.length >= 5, "docs ACE names not found");
  for (const ace of aceNames) assert.ok(WAILS_SUPPORT_KNOWLEDGE.includes(ace), `missing ACE: ${ace}`);
});

test("support knowledge forbids explaining detections and contains no protection internals", () => {
  assert.match(WAILS_SUPPORT_KNOWLEDGE, /Never explain, hint at or speculate how Wails detects/);
  assert.match(WAILS_SUPPORT_KNOWLEDGE, /never confirm or deny that a specific cheat/);
  const internals = /\b(?:heartbeat|hmac|hkdf|aes|luraph|confuser|watchdog|statebag|witness|latch|redis|postgres)\b/i;
  assert.equal(internals.exec(WAILS_SUPPORT_KNOWLEDGE)?.[0], undefined);
});
