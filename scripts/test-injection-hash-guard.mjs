#!/usr/bin/env node
// shared.lua's injection guard reports a guarded native whether it is called by name or through
// Citizen.InvokeNative(<hash>). The raw-hash route only covers natives whose hash is in
// injectionGuardNatives. Since 2026-10-21 that is 63 natives; the 28 added that day are the movement,
// appearance, health, stamina, vehicle-power and ammo natives a menu most often reaches by hash.
//
// Hash source: the citizenfx/natives documentation (first hash under the opening ```c fence of each
// native's page), read on 2026-10-21 together with a control (SetEntityVisible, already in the list). A
// wrong hash does not cause false reports, it just covers nothing, so every value is pinned here.
// SetVehicleEnginePowerMultiplier has no page of its own (an alias of ModifyVehicleTopSpeed) and stays
// without a hash. Not run against a real client.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { lua, lauxlib, lualib, to_luastring, to_jsstring } from "fengari";
import { installDevShim } from "./lph-dev-shim.mjs";

installDevShim(lauxlib);

const shared = readFileSync(new URL("../Wails/stuff/shared/shared.lua", import.meta.url), "utf8").replace(/\r\n?/g, "\n");

const added = {
  SetEntityCoords: "06843DA7060A026B", SetEntityCoordsNoOffset: "239A3351AC1DA385",
  SetPedCoordsKeepVehicle: "9AFEFF481A85AB2E", SetPedIntoVehicle: "F75B0D629E1C063D",
  TaskWarpPedIntoVehicle: "9A7D091411C5F684", StartPlayerTeleport: "AD15F075A4DA0FDE",
  SetPlayerModel: "00A1CADD00108836", SetEntityHealth: "6B76DC1F3AE6E6A3", ResurrectPed: "71BC8E838B9C6035",
  ReviveInjuredPed: "8D8ACD8388CD99CE", NetworkResurrectLocalPlayer: "EA23C49EAA83ACFB",
  SetEntityCanBeDamaged: "1760FFA8AB074D66", SetEntityAlpha: "44A0870B7E92D7C0",
  ResetEntityAlpha: "9B1E824FFBB7027A", SetPedCanRagdoll: "B128377056A54E2A",
  RestorePlayerStamina: "A352C1B864CAFD33", ResetPlayerStamina: "A6F312FCCE9C1DFE",
  SetRunSprintMultiplierForPlayer: "6DB47AA77FD94E09", SetSwimMultiplierForPlayer: "A91C6F0FF7D16A13",
  SetVehicleFixed: "115722B1B9C14C1C", SetVehicleEngineHealth: "45F6D8EEF34ABEF1",
  SetVehicleBodyHealth: "B77D05AC8C78AADB", ModifyVehicleTopSpeed: "93A3996368C94158",
  SetVehicleCheatPowerIncrease: "B59E4BD37AE292DB", AddAmmoToPed: "78F0424C34306220",
  SetPedAmmo: "14E56BC5B5DB6A19", RemoveAllPedWeapons: "F25DF915FA38C5F3", RemoveWeaponFromPed: "4899CB088EDF59B8",
};
assert.equal(Object.keys(added).length, 28);

const start = shared.indexOf("    local injectionGuardNatives = {");
const tableEnd = shared.indexOf("\n    }\n", start);
const tableText = shared.slice(start, tableEnd);
const guardEnd = shared.indexOf("        originalCitizenInternals.InvokeNative = guardedInvokeNative\n    end\n", start);
assert.ok(start >= 0 && tableEnd > start && guardEnd > tableEnd, "guard block not found");
const guardBlock = shared.slice(start, guardEnd + "        originalCitizenInternals.InvokeNative = guardedInvokeNative\n    end\n".length);

const hashed = new Map([...tableText.matchAll(/(\w+) = (0x[0-9A-Fa-f]{16})\b/g)].map((m) => [m[1], BigInt(m[2])]));
assert.equal(hashed.size, 63, "35 original hashes plus the 28 added");
assert.equal(new Set(hashed.values()).size, hashed.size, "no two natives share a hash");
for (const [name, hex] of Object.entries(added)) {
  assert.equal(hashed.get(name), BigInt("0x" + hex), `${name} hash`);
}
assert.ok(hashed.get("SetEntityVisible") === 0xEA1C610A04DB6BBBn, "control sample");
assert.match(tableText, /SetVehicleEnginePowerMultiplier = false/);

const cases = [...hashed].map(([name, hash]) => `{ ${JSON.stringify(name)}, 0x${hash.toString(16).toUpperCase().padStart(16, "0")} }`).join(",\n");
const script = String.raw`
local reported = {}
local originalType, originalPcall = type, pcall
local wailsRuntimeExportsReady = true
local installedGuardSwitches = { codeInjection = true }
local clientCallerProvenance = function() return 'injected' end
local nowMs = 0
local originalGetGameTimer = function() return nowMs end
local originalExports = { Wails = { ReportInstalledInjection = function(_, name, event, finding)
    reported[#reported + 1] = name .. '/' .. tostring(finding)
end } }
local rawCalls = 0
local originalCitizenInternals = { InvokeNative = function() rawCalls = rawCalls + 1 return 'raw' end }
local Citizen = { InvokeNative = originalCitizenInternals.InvokeNative }
${guardBlock}
local cases = {
${cases}
}
for _, case in ipairs(cases) do
    local name, hash = case[1], case[2]
    nowMs = nowMs + 6000
    local before = #reported
    assert(Citizen.InvokeNative(hash, 1) == 'raw', 'the call still reaches the native')
    assert(#reported == before + 1 and reported[#reported] == name .. '/injected', name .. ' is reported by hash')
end
assert(rawCalls == #cases)
nowMs = nowMs + 6000
local before = #reported
Citizen.InvokeNative(0x1234, 1)
Citizen.InvokeNative(0xDEADBEEF, 1)
assert(#reported == before, 'an unlisted hash is not reported')
installedGuardSwitches.codeInjection = false
nowMs = nowMs + 6000
Citizen.InvokeNative(cases[1][2])
assert(#reported == before, 'switched off, nothing is reported')
return #cases
`;

const L = lauxlib.luaL_newstate();
lualib.luaL_openlibs(L);
const status = lauxlib.luaL_dostring(L, to_luastring(script));
if (status !== lua.LUA_OK) {
  console.error(to_jsstring(lua.lua_tostring(L, -1)));
  process.exit(1);
}
const covered = Number(lua.lua_tointeger(L, -1));
lua.lua_close(L);
assert.equal(covered, 63);
console.log("injection guard raw-hash coverage: PASS (63 natives, 28 added, every hash pinned)");
