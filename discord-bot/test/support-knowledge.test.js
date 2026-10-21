const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { loadConfig } = require("../src/config");
const { TRIAL_ENDS_AT, WAILS_SUPPORT_KNOWLEDGE, buildSupportKnowledge, trialActive } = require("../src/support-knowledge");

const ROOT = path.join(__dirname, "..", "..");
const PLANS_FILE = path.join(ROOT, "Panel", "apps", "server", "src", "lib", "plans.ts");
const DOCS_FILE = path.join(ROOT, "Panel", "apps", "web", "app", "docs", "page.tsx");
const CONFIG_PAGE = path.join(ROOT, "Panel", "apps", "web", "app", "dashboard", "server", "[serverId]", "configuration", "page.tsx");
const PRIVACY_FILE = path.join(ROOT, "Panel", "apps", "web", "lib", "privacy-content.ts");
const SERVER_LUA = path.join(ROOT, "Wails", "stuff", "server", "server.lua");
const INGRESS_JS = path.join(ROOT, "Wails", "stuff", "server", "ingress.js");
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
    "Players install nothing",
    "wails uninstall first",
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

test("the player messages quoted in the knowledge are the ones the resource really shows", { skip: !fs.existsSync(SERVER_LUA) }, () => {
  const server = fs.readFileSync(SERVER_LUA, "utf8");
  for (const message of [
    "Server protection is temporarily unavailable",
    "This server is temporarily unavailable because its protection service cannot be verified",
    "Client protection did not become ready",
    "Secure transport initialization failed",
    "Your FiveM identifiers could not be verified. Please restart FiveM and reconnect.",
    "Too many failed connection attempts. Please wait a few minutes and try again.",
    "VPN or proxy connections are not allowed on this server",
    "Your Steam account has an active VAC ban",
    "Your Discord account is too new to join this server",
    "Discord must be linked to your FiveM account",
    "Another connection is already using this FiveM account",
    "You were kicked by a server administrator",
  ]) {
    assert.ok(WAILS_SUPPORT_KNOWLEDGE.includes(message), `knowledge misses: ${message}`);
    assert.ok(server.includes(message), `server.lua no longer shows: ${message}`);
  }
});

test("the knowledge does not name internal addresses and forbids sharing private information", { skip: !fs.existsSync(INGRESS_JS) }, () => {
  const host = /https?:\/\/([a-z0-9.-]+\.wailsac\.eu)/.exec(fs.readFileSync(INGRESS_JS, "utf8"))?.[1];
  assert.ok(host, "ingress.js no longer names its host");
  assert.ok(!WAILS_SUPPORT_KNOWLEDGE.includes(host), "the knowledge names the license server address");
  assert.doesNotMatch(WAILS_SUPPORT_KNOWLEDGE, /\b(?:api|ingress)\.wailsac\.eu\b/);
  assert.match(WAILS_SUPPORT_KNOWLEDGE, /Never share private or internal information/);
  assert.match(WAILS_SUPPORT_KNOWLEDGE, /exact address is not shared in chat/);
});

test("the Configuration page map names tabs, sections and labels that exist on the page", { skip: !fs.existsSync(CONFIG_PAGE) }, () => {
  const page = fs.readFileSync(CONFIG_PAGE, "utf8");
  for (const name of [
    "Executors Detections", "Client Detections", "Health Detections", "Server-side Checks", "Anti-Spoof",
    "Events Detections", "Misc Detections", "Weapons Detections", "Weapons Cheats", "Projectiles",
    "Vehicles Detections", "Peds Detections", "Objects Detections", "Explosions Detections",
    "Particles Detections", "Premium Features", "Experimental Features", "Legacy Special Paths",
    "Discord integration", "Ban system", "Connection management", "System settings",
    "Persist detection bans (off = kick only)", "Ban duration (days, 0 = permanent)", "Ban IP address",
    "Ban message", "Log unbans to Discord", "Block VPN connections", "Block XSS injections",
    "Block connection duplicates", "Block VAC-banned Steam accounts", "Block newly-created Discord accounts",
    "Require Discord identifier", "Require alphanumeric names", "Wails Connection Logs",
    "Enable anti-backdoors", "Stop server on backdoor detection",
  ]) {
    assert.ok(WAILS_SUPPORT_KNOWLEDGE.includes(name), `knowledge misses: ${name}`);
    assert.ok(page.includes(`"${name}"`), `Configuration page no longer has: ${name}`);
  }
  for (const tab of ["Main", "Weapons", "Entities", "Explosions", "Premium", "Beta", "Settings"]) {
    assert.ok(page.includes(`label: "${tab}"`), `Configuration page no longer has the ${tab} tab`);
    assert.ok(WAILS_SUPPORT_KNOWLEDGE.includes(`${tab} tab`), `knowledge misses the ${tab} tab`);
  }
});

test("settings and lists the knowledge points to exist on the Configuration page", { skip: !fs.existsSync(CONFIG_PAGE) }, () => {
  const page = fs.readFileSync(CONFIG_PAGE, "utf8");
  for (const name of [
    "AddonWeapons",
    "BlackListedWeapons",
    "IgnoredEvents",
    "IgnoredScripts",
    "Wails Connection Logs",
    "Enable Discord logs",
    "Show IP address",
  ]) {
    assert.ok(WAILS_SUPPORT_KNOWLEDGE.includes(name), `knowledge misses: ${name}`);
    assert.ok(page.includes(name), `Configuration page no longer has: ${name}`);
  }

  const webhookTypes = [...page.matchAll(/\["(\w+)Webhook",/g)].map((match) => match[1].replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase());
  assert.ok(webhookTypes.length >= 7, "webhook fields not found");
  const knowledge = WAILS_SUPPORT_KNOWLEDGE.toLowerCase();
  for (const type of webhookTypes) assert.ok(knowledge.includes(type), `knowledge misses webhook type: ${type}`);
});

test("data retention numbers match the privacy page", { skip: !fs.existsSync(PRIVACY_FILE) }, () => {
  const privacy = fs.readFileSync(PRIVACY_FILE, "utf8");
  assert.match(privacy, /server metrics are deleted after 90 days/);
  assert.match(privacy, /log batches are deleted after 14 days/);
  assert.match(WAILS_SUPPORT_KNOWLEDGE, /server metrics 90 days/);
  assert.match(WAILS_SUPPORT_KNOWLEDGE, /developer log batches 14 days/);
});

test("features that are not rolled out yet and unverified claims stay out", () => {
  assert.doesNotMatch(WAILS_SUPPORT_KNOWLEDGE, /Anti ESP|ban hologram/i);
  assert.doesNotMatch(WAILS_SUPPORT_KNOWLEDGE, /cannot be transferred to another account/);
  assert.match(WAILS_SUPPORT_KNOWLEDGE, /Do not compare it with other anticheats/);
});

test("support knowledge forbids explaining detections and contains no protection internals", () => {
  assert.match(WAILS_SUPPORT_KNOWLEDGE, /Never explain, hint at or speculate how Wails detects/);
  assert.match(WAILS_SUPPORT_KNOWLEDGE, /never confirm or deny that a specific cheat/);
  const internals = /\b(?:heartbeat|hmac|hkdf|aes|luraph|confuser|watchdog|statebag|witness|latch|redis|postgres)\b/i;
  assert.equal(internals.exec(WAILS_SUPPORT_KNOWLEDGE)?.[0], undefined);
});
