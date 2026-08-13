const assert = require("node:assert/strict");
const test = require("node:test");
const { discordErrorCode, isStaleDiscordResourceError } = require("../src/discord-errors");

test("stale Discord message and interaction errors are recognized by numeric API code", () => {
  assert.equal(discordErrorCode({ code: 10008, message: "Unknown Message" }), 10008);
  assert.equal(discordErrorCode({ rawError: { code: 10062 } }), 10062);
  assert.equal(isStaleDiscordResourceError({ code: 10008 }), true);
  assert.equal(isStaleDiscordResourceError({ code: 10062 }), true);
  assert.equal(isStaleDiscordResourceError(new Error("Unknown Message")), false);
});
