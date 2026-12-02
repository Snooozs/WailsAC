const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { loadConfig } = require("../src/config");
const { TRIAL_END_DE, TRIAL_END_EN, TRIAL_ENDS_AT, WAILS_SUPPORT_KNOWLEDGE, buildSupportKnowledge, trialActive } = require("../src/support-knowledge");

const ROOT = path.join(__dirname, "..", "..");
const PLANS_FILE = path.join(ROOT, "Panel", "apps", "server", "src", "lib", "plans.ts");
const DOCS_FILE = path.join(ROOT, "Panel", "apps", "web", "app", "docs", "page.tsx");
const CONFIG_PAGE = path.join(ROOT, "Panel", "apps", "web", "app", "dashboard", "server", "[serverId]", "configuration", "page.tsx");
const PRIVACY_FILE = path.join(ROOT, "Panel", "apps", "web", "lib", "privacy-content.ts");
const TYPES_INDEX = path.join(ROOT, "Panel", "packages", "types", "src", "index.ts");
const POLICY_FILE = path.join(ROOT, "Panel", "packages", "types", "src", "legacy-detection-policy.ts");
const REDEEM_PAGE = path.join(ROOT, "Panel", "apps", "web", "app", "dashboard", "redeem", "page.tsx");
const LOGS_PAGE = path.join(ROOT, "Panel", "apps", "web", "app", "dashboard", "server", "[serverId]", "logs", "page.tsx");
const SERVER_LUA =path.join(ROOT, "Wails", "stuff", "server", "server.lua");
const INGRESS_JS = path.join(ROOT, "Wails", "stuff", "server", "ingress.js");
const BEFORE_TRIAL_END = Date.parse("2026-10-21T12:00:00Z");
const AFTER_TRIAL_END = Date.parse("2027-01-01T00:00:00Z");
const TRIAL_KEYS_FILE = path.join(ROOT, "Panel", "apps", "server", "src", "routes", "trial-keys.ts");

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
  assert.match(during, /Free trial \(until 31 December 2026\)/);
  assert.match(during, /beta phase ends after New Year/);
  assert.match(during, /within 1 hour/);
  assert.match(during, /at least 7 days old/);
  assert.equal(trialActive(BEFORE_TRIAL_END), true);

  const after = buildSupportKnowledge(AFTER_TRIAL_END);
  assert.match(after, /free trial ended on 31 December 2026/);
  assert.match(after, /beta phase ends after New Year/);
  assert.doesNotMatch(after, /Verified role/);
  assert.doesNotMatch(after, /within 1 hour/);
  assert.equal(trialActive(AFTER_TRIAL_END), false);
  assert.ok(TRIAL_ENDS_AT > BEFORE_TRIAL_END && TRIAL_ENDS_AT < AFTER_TRIAL_END);
});

test("the bot ends the trial at the same moment as the panel and names that day", { skip: !fs.existsSync(TRIAL_KEYS_FILE) }, () => {
  const panelDefault = fs.readFileSync(TRIAL_KEYS_FILE, "utf8").match(/DEFAULT_CAMPAIGN_ENDS_AT = "([^"]+)"/);
  assert.ok(panelDefault, "trial-keys.ts no longer has DEFAULT_CAMPAIGN_ENDS_AT");
  assert.equal(Date.parse(panelDefault[1]), TRIAL_ENDS_AT);
  const day = (locale) => new Date(TRIAL_ENDS_AT).toLocaleDateString(locale, { timeZone: "Europe/Berlin", day: "numeric", month: "long", year: "numeric" });
  assert.equal(day("en-GB"), TRIAL_END_EN);
  assert.equal(day("de-DE"), TRIAL_END_DE);
});

test("the beta note promises no discount, date or amount", () => {
  for (const now of [BEFORE_TRIAL_END, AFTER_TRIAL_END]) {
    const note = buildSupportKnowledge(now).split("\n").find((line) => line.includes("beta phase ends"));
    assert.ok(note);
    assert.doesNotMatch(note, /\d|%|EUR|€/);
    assert.match(note, /never promise a discount/);
  }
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
    "Movement", "Camera & Visibility", "Health Detections", "Appearance & Session", "Weapons Detections",
    "Aim & Hits", "Weapons Cheats", "Projectiles", "Vehicles Detections", "Vehicle Cheats", "Vehicle Attacks",
    "Peds Detections", "Objects Detections", "Explosions Detections", "Particles Detections",
    "Attacks on Players", "Crashers & Exploits", "Executors Detections", "Code Injection", "Anti-Spoof",
    "Events Detections", "Beta Features",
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
  for (const tab of ["Player", "Weapons", "Vehicles", "Peds", "Objects", "Explosions", "Attacks", "Executors", "Settings"]) {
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

test("the switch guide names every detection the Configuration page explains", { skip: !fs.existsSync(CONFIG_PAGE) }, () => {
  const page = fs.readFileSync(CONFIG_PAGE, "utf8");
  const body = page.slice(page.indexOf("function optionDescription"), page.indexOf("function matchesQuery"));
  const keys = [...new Set([...body.matchAll(/key === "(\w+)"/g)].map((match) => match[1]))];
  assert.ok(keys.length >= 50, "optionDescription hints not found");
  const labelBlock = /const DETECTION_LABELS[^{]*\(\{([\s\S]*?)\}\);/.exec(page)?.[1] ?? "";
  const labels = Object.fromEntries([...labelBlock.matchAll(/(\w+): "([^"]+)"/g)].map((match) => [match[1], match[2]]));
  assert.ok(Object.keys(labels).length >= 20, "DETECTION_LABELS not found");
  const humanize = (value) => value
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const normalized = (text) => text.toLowerCase().replace(/[^a-z0-9]/g, "");
  const knowledge = normalized(WAILS_SUPPORT_KNOWLEDGE);
  const notYetPublic = new Set(["DevMode", "AutoUpdate", "AutoClientLoader", "AntiESP", "WailsConnectionLogs", "BanHologram", "BlockedIPs", "AntiLoadInjection", "SilentAimV2"]);
  for (const key of keys) {
    if (notYetPublic.has(key) || key.startsWith("WhiteListed")) continue;
    const label = labels[key] ?? humanize(key);
    assert.ok(knowledge.includes(normalized(label)), `switch guide misses: ${label} (${key})`);
  }
});

test("team permissions, revive event and Redeem messages match the dashboard source", { skip: !fs.existsSync(TYPES_INDEX) || !fs.existsSync(REDEEM_PAGE) || !fs.existsSync(POLICY_FILE) }, () => {
  const types = fs.readFileSync(TYPES_INDEX, "utf8");
  const permissions = /export type Permission = ([^;]+);/.exec(types)?.[1].match(/"(\w+)"/g)?.map((value) => value.replace(/"/g, "")) ?? [];
  assert.ok(permissions.length >= 7, "Permission union not found");
  for (const permission of permissions) assert.ok(WAILS_SUPPORT_KNOWLEDGE.includes(permission), `knowledge misses permission: ${permission}`);

  const policy = fs.readFileSync(POLICY_FILE, "utf8");
  const reviveDefault = /ClientReviveEvent: "([^"]+)"/.exec(policy)?.[1];
  assert.ok(reviveDefault && WAILS_SUPPORT_KNOWLEDGE.includes(reviveDefault), "knowledge misses the ClientReviveEvent default");

  const redeem = fs.readFileSync(REDEEM_PAGE, "utf8");
  for (const message of ["Invalid code", "This code has already been redeemed", "This code has expired. Request a new one in our Discord", "REDEEM-XXXX-XXXX-XXXX"]) {
    assert.ok(redeem.includes(message), `Redeem page no longer says: ${message}`);
    assert.ok(WAILS_SUPPORT_KNOWLEDGE.includes(message), `knowledge misses: ${message}`);
  }
});

test("logs tabs and docs sections named in the knowledge exist", { skip: !fs.existsSync(LOGS_PAGE) || !fs.existsSync(DOCS_FILE) }, () => {
  const logs = fs.readFileSync(LOGS_PAGE, "utf8");
  for (const label of [...logs.matchAll(/label: "(\w+)"/g)].map((match) => match[1])) {
    assert.ok(WAILS_SUPPORT_KNOWLEDGE.includes(label), `knowledge misses Logs tab: ${label}`);
  }
  const docs = fs.readFileSync(DOCS_FILE, "utf8");
  const sections = [...(/const DOCS_NAV = \[([\s\S]*?)\] as const;/.exec(docs)?.[1] ?? "").matchAll(/label: "([^"]+)"/g)].map((match) => match[1].toLowerCase());
  assert.ok(sections.length >= 8, "DOCS_NAV not found");
  for (const section of sections) assert.ok(WAILS_SUPPORT_KNOWLEDGE.toLowerCase().includes(section), `knowledge misses docs section: ${section}`);
});

test("expiry consequences, rollout advice and Discord server facts are in the knowledge", () => {
  assert.match(WAILS_SUPPORT_KNOWLEDGE, /protection closes: players are removed and new joins are refused/);
  assert.match(buildSupportKnowledge(BEFORE_TRIAL_END), /free trial is over and protection closes/);
  assert.match(WAILS_SUPPORT_KNOWLEDGE, /Recommended rollout for a new server/);
  assert.match(WAILS_SUPPORT_KNOWLEDGE, /Customer role/);
  assert.match(WAILS_SUPPORT_KNOWLEDGE, /copies the server name from sv_hostname/);
  assert.match(WAILS_SUPPORT_KNOWLEDGE, /hospital:client:Revive/);
});

test("the knowledge names no cheat menus, executors or their features", () => {
  assert.doesNotMatch(WAILS_SUPPORT_KNOWLEDGE, /\b(?:macho|phantom|hexmenu|eulen|skript\.?gg|redengine|hulk|physics gun|black hole|lag players)\b/i);
});

test("data retention numbers match the privacy page",{ skip: !fs.existsSync(PRIVACY_FILE) }, () => {
  const privacy = fs.readFileSync(PRIVACY_FILE, "utf8");
  assert.match(privacy, /server metrics are deleted after 90 days/);
  assert.match(privacy, /log batches are deleted after 14 days/);
  assert.match(WAILS_SUPPORT_KNOWLEDGE, /server metrics 90 days/);
  assert.match(WAILS_SUPPORT_KNOWLEDGE, /developer log batches 14 days/);
});

test("features that are not rolled out yet and unverified claims stay out", () => {
  assert.doesNotMatch(WAILS_SUPPORT_KNOWLEDGE, /Anti ESP|ban hologram|block custom ips/i);
  assert.doesNotMatch(WAILS_SUPPORT_KNOWLEDGE, /cannot be transferred to another account/);
  assert.match(WAILS_SUPPORT_KNOWLEDGE, /Do not compare it with other anticheats/);
});

test("support knowledge forbids explaining detections and contains no protection internals", () => {
  assert.match(WAILS_SUPPORT_KNOWLEDGE, /Never explain, hint at or speculate how Wails detects/);
  assert.match(WAILS_SUPPORT_KNOWLEDGE, /never confirm or deny that a specific cheat/);
  const internals = /\b(?:heartbeat|hmac|hkdf|aes|luraph|confuser|watchdog|statebag|witness|latch|redis|postgres)\b/i;
  assert.equal(internals.exec(WAILS_SUPPORT_KNOWLEDGE)?.[0], undefined);
});
