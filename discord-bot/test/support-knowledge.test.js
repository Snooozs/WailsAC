const assert = require("node:assert/strict");
const test = require("node:test");
const { WAILS_SUPPORT_KNOWLEDGE } = require("../src/support-knowledge");

test("support knowledge states that licenses are not for sale and names the website", () => {
  assert.match(WAILS_SUPPORT_KNOWLEDGE, /licenses cannot be bought/);
  assert.match(WAILS_SUPPORT_KNOWLEDGE, /Never quote prices/);
  assert.ok(WAILS_SUPPORT_KNOWLEDGE.includes("https://wailsac.eu"));
});

test("support knowledge quotes no prices", () => {
  assert.doesNotMatch(WAILS_SUPPORT_KNOWLEDGE, /\d+(?:\.\d{2})? ?(?:EUR|€)/);
});

test("support knowledge forbids explaining detections and contains no protection internals", () => {
  assert.match(WAILS_SUPPORT_KNOWLEDGE, /Never explain, hint at or speculate how Wails detects/);
  assert.match(WAILS_SUPPORT_KNOWLEDGE, /never confirm or deny that a specific cheat/);
  const internals = /\b(?:heartbeat|onesync|hmac|hkdf|aes|luraph|confuser|watchdog|statebag|witness|latch|redis|postgres)\b/i;
  assert.equal(internals.exec(WAILS_SUPPORT_KNOWLEDGE)?.[0], undefined);
});
