import { assert, contract, pass, read } from "./_source.mjs";

const client = read("Wails/stuff/client/client.lua");
const server = read("Wails/stuff/server/server.lua");

// Reproduction of the original clean-client false positive. The protected native validator needs
// a real client.lua source frame. Calling the native through pcall/native() leaves an opaque C frame
// at the decision point, while the direct lexical helper keeps the attributable Lua frame.
function nativeExecFinding(frames) {
  return frames.some((frame) => frame.source === "@Wails/stuff/client/client.lua")
    ? "allow"
    : "inconclusive:exec-direct-source";
}

assert.equal(
  nativeExecFinding([{ what: "C", source: "=[C]" }]),
  "inconclusive:exec-direct-source",
  "the old pcall/native helper shape reproduces the join-time integrity finding",
);
assert.equal(
  nativeExecFinding([{ what: "Lua", source: "@Wails/stuff/client/client.lua" }]),
  "allow",
  "a direct named client.lua callsite remains attributable",
);

contract(
  client,
  /local function togglePickupForPlayer[\s\S]*privatePinnedNative\('ToggleUsePickupsForPlayer'\)\(playerId, pickupHash, enabledForPlayer == true\)/,
  "ToggleUsePickupsForPlayer must use the direct protected callsite",
);
contract(
  client,
  /local function removeWeaponFromPed[\s\S]*privatePinnedNative\('RemoveWeaponFromPed'\)\(ped, weaponHash\)/,
  "RemoveWeaponFromPed must use the direct protected callsite",
);
assert.doesNotMatch(
  client,
  /Trusted\.pcall\(privatePinnedNative\('ToggleUsePickupsForPlayer'\)/,
  "the original source-less pcall route must stay removed",
);

// playerConnecting exposes a temporary connection handle (commonly 65536). playerJoining is the
// point at which FiveM exposes the final server ID.
function oldConnectionLog(event, source) {
  return event === "playerConnecting" ? source : null;
}
function hardenedConnectionLog(event, source) {
  return event === "playerJoining" ? source : null;
}

assert.equal(oldConnectionLog("playerConnecting", 65536), 65536);
assert.equal(hardenedConnectionLog("playerConnecting", 65536), null);
assert.equal(hardenedConnectionLog("playerJoining", 17), 17);
contract(
  server,
  /AddEventHandler\('playerJoining',[\s\S]*\[%s\] joined the server\./,
  "connection logging must happen at playerJoining with the final NetID",
);

pass("protected native callsites and final join ID");
