const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { WAILS_SUPPORT_KNOWLEDGE } = require("../src/support-knowledge");

const PLANS_FILE = path.resolve(__dirname, "..", "..", "Panel", "apps", "server", "src", "lib", "plans.ts");

test("support knowledge states the license prices and the website", () => {
  for (const price of ["15.00 EUR", "30.00 EUR", "80.00 EUR"]) {
    assert.ok(WAILS_SUPPORT_KNOWLEDGE.includes(price), `missing ${price}`);
  }
  assert.ok(WAILS_SUPPORT_KNOWLEDGE.includes("https://wailsac.eu"));
});

test("support knowledge prices match the panel plans", { skip: !fs.existsSync(PLANS_FILE) }, () => {
  const prices = [...fs.readFileSync(PLANS_FILE, "utf8").matchAll(/priceEur:\s*(\d+)/g)].map((match) => Number(match[1]));
  assert.ok(prices.length >= 6);
  for (const price of prices) {
    assert.match(WAILS_SUPPORT_KNOWLEDGE, new RegExp(`\\b${price}(?:\\.00)? EUR`), `plans.ts price ${price} EUR is not in the knowledge`);
  }
});

test("support knowledge forbids explaining detections and contains no protection internals", () => {
  assert.match(WAILS_SUPPORT_KNOWLEDGE, /Never explain, hint at or speculate how Wails detects/);
  assert.match(WAILS_SUPPORT_KNOWLEDGE, /never confirm or deny that a specific cheat/);
  const internals = /\b(?:heartbeat|onesync|hmac|hkdf|aes|luraph|confuser|watchdog|statebag|witness|latch|redis|postgres)\b/i;
  assert.equal(internals.exec(WAILS_SUPPORT_KNOWLEDGE)?.[0], undefined);
});
