// legacyMain runs its 25 sections in five slices on their own slots (see test-gameplay-slots.mjs). The
// per-section vectors (server-authority, weapon-ownership, ...) still execute the SHIPPED section text
// and the SHIPPED cycle tail in a real Lua VM, but around a small test-local thread header instead of the
// production slice plumbing: a vector exercises a section's logic, the slice plumbing has its own test.
// Anything the header assumes about the production thread is asserted against the source here, so a
// rename in client.lua fails loudly instead of silently testing a stale shape.
const HEADER_DECLARATIONS = [
  "        local weaponOwnershipContext\n",
  "        local vehicleModificationContext\n",
  "        local soloSessionContext\n",
  "            local nextWeaponOwnershipContext\n",
  "            local nextVehicleModificationContext\n",
  "            local nextSoloSessionContext\n",
];

export function legacyMainHarness(client) {
  for (const line of HEADER_DECLARATIONS) {
    if (!client.includes(line)) throw new Error(`legacyMain no longer declares: ${line.trim()}`);
  }
  const tailStart = client.indexOf("            if not cycleOk or nextWeaponOwnershipContext == nil then");
  const tailEnd = client.indexOf("\n\n    local aimPollFast = true", tailStart);
  if (tailStart < 0 || tailEnd < tailStart) throw new Error("legacyMain cycle tail must stay greppable");
  const header = [
    "    threadRuntime.create(function() LPH_ATTRIBUTES(PRESET(FAST))",
    "        local weaponOwnershipContext",
    "        local vehicleModificationContext",
    "        local soloSessionContext",
    "        while true do",
    "            waitForGameplayDetection('legacyMain', 2000)",
    "            local nextWeaponOwnershipContext",
    "            local nextVehicleModificationContext",
    "            local nextSoloSessionContext",
    "            local cycleOk, cycleError = Trusted.pcall(function() LPH_ATTRIBUTES(PRESET(FAST))",
    "",
  ].join("\n");
  const tail = "                end)\n" + client.slice(tailStart, tailEnd);
  return { header, tail, tailStart };
}
