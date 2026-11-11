// Invisible lane (client.lua, legacyMain slicePed): a hidden ped is not judged while a scene holds it
// (frozen ped, or camera control taken away), the same two excuses its AntiInvincible sibling has.
// Runs the shipped block in a real Lua VM. Static/fengari only: nothing here is a live client result.
import assert from "node:assert/strict";
import fs from "node:fs";
import { lua, lauxlib, lualib, to_luastring, to_jsstring } from "fengari";

const client = fs.readFileSync(new URL("../Wails/stuff/client/client.lua", import.meta.url), "utf8").replace(/\r\n?/g, "\n");

function extract(source, start, end, label) {
  const first = source.indexOf(start);
  assert.ok(first >= 0, `missing start marker (${label}): ${start}`);
  const last = source.indexOf(end, first + start.length);
  assert.ok(last > first, `missing end marker (${label}): ${end}`);
  return source.slice(first, last + end.length);
}

const block = extract(
  client,
  "                    if enabled('Invisible') and (state.invisibleNextCheckAt == 0",
  "                    elseif not enabled('Invisible') then\n                        state.invisibleNextCheckAt = 0\n                        resetStrike('invisible')\n                    end",
  "invisible block",
);

// The sibling lane keeps both excuses: the Invisible lane must name the same two natives.
const invincibleBlock = extract(client, "if enabled('AntiInvincible') and (state.protectionNextCheckAt == 0", "'invincible-flag'", "invincible block");
assert.match(invincibleBlock, /native\('IsEntityPositionFrozen', false, ped\)/);
assert.match(invincibleBlock, /native\('IsPlayerCamControlDisabled', false, playerId\)/);
assert.match(block, /native\('IsEntityPositionFrozen', false, ped\)/);
assert.match(block, /native\('IsPlayerCamControlDisabled', false, playerId\)/);
// A held excuse clears the strike, so a hit earned before the scene cannot combine with one after it.
assert.match(block, /if menuFocused or transitionSettling or sceneHeld then\n\s*resetStrike\('invisible'\)/);
// Only a hidden ped can be held by a scene; the natives are not read for a visible one.
assert.match(block, /local sceneHeld = invisible and not menuFocused and not transitionSettling/);

function program(source) {
  return `
local cases = 0
local function check(label, actual, expected)
    cases = cases + 1
    if actual ~= expected then error(label .. ': got ' .. tostring(actual) .. ', expected ' .. tostring(expected), 0) end
end
local state, detectionNow = { invisibleNextCheckAt = 0 }, 0
local transitionSettling, dead, ped, playerId = false, false, 1, 1
local world, confirms, resets, switchOn, reads = {}, {}, {}, true, {}
local Trusted = {
    foreignNuiFocusExcuses = function() return world.nui == true end,
    installedStateHeld = function(group, ped)
        assert(ped == 1 or ped == world.ped or ped ~= nil)
        return world.held ~= nil and world.held[group] == true
    end,
}
local defaults = {
    IsEntityVisibleToScript = true, IsEntityVisible = true, GetEntityAlpha = 255, IsEntityAttached = false,
    IsEntityPositionFrozen = false, IsPlayerCamControlDisabled = false,
}
local function native(name, fallback)
    reads[name] = (reads[name] or 0) + 1
    if world.broken == name then return fallback end
    local value = world[name]
    if value == nil then value = defaults[name] end
    return value
end
local function enabled(name) return name == 'Invisible' and switchOn end
local function hasGrant(category) return category == 'appearance' and world.grant == true end
local function resetStrike(key) resets[#resets + 1] = key end
local function confirm(name, key, count, windowMs, reason, category)
    confirms[#confirms + 1] = { name = name, key = key, count = count, windowMs = windowMs, category = category }
end
local function step(values)
    world = values or {}
    confirms, resets, reads = {}, {}, {}
    detectionNow = detectionNow + 20000
    transitionSettling = world.settling == true
    dead = world.dead == true
${source}
end

step({ IsEntityVisible = false })
check('a hidden ped is judged', #confirms, 1)
check('under Invisible, with the appearance grant', confirms[1].name .. '/' .. confirms[1].category .. '/' .. confirms[1].count .. '/' .. confirms[1].windowMs, 'Invisible/appearance/2/15000')
check('and no strike is cleared', #resets, 0)
step({ GetEntityAlpha = 100 })
check('a transparent ped is judged', #confirms, 1)
step({ IsEntityVisibleToScript = false })
check('a ped hidden from scripts is judged', #confirms, 1)
step({})
check('a visible ped is not judged', #confirms, 0)
check('and a visible ped reads neither scene native', (reads.IsEntityPositionFrozen or 0) + (reads.IsPlayerCamControlDisabled or 0), 0)

step({ IsEntityVisible = false, IsEntityPositionFrozen = true })
check('a hidden frozen ped (spawn selector) is not judged', #confirms, 0)
check('and its strike is cleared', #resets, 1)
step({ IsEntityVisible = false, IsPlayerCamControlDisabled = true })
check('a hidden ped with camera control taken away is not judged', #confirms, 0)
check('and its strike is cleared too', #resets, 1)
step({ IsEntityVisible = false, IsEntityPositionFrozen = true, IsPlayerCamControlDisabled = true })
check('both excuses together are not judged either', #confirms, 0)
step({ GetEntityAlpha = 0, IsEntityPositionFrozen = true })
check('a transparent frozen ped is held by the scene as well', #confirms, 0)

step({ IsEntityVisible = false, IsEntityPositionFrozen = true })
step({ IsEntityVisible = false })
check('leaving the scene judges the hidden ped again', #confirms, 1)

step({ IsEntityVisible = false, IsEntityPositionFrozen = true, broken = 'IsEntityPositionFrozen' })
check('an unreadable frozen flag falls back to judging', #confirms, 1)
step({ IsEntityVisible = false, IsPlayerCamControlDisabled = true, broken = 'IsPlayerCamControlDisabled' })
check('an unreadable camera flag falls back to judging', #confirms, 1)

step({ IsEntityVisible = false, grant = true })
check('an appearance grant still excuses', #confirms, 0)
step({ IsEntityVisible = false, IsEntityAttached = true })
check('an attached ped is still not judged', #confirms, 0)
step({ IsEntityVisible = false, dead = true })
check('a dead ped is still not judged', #confirms, 0)
step({ IsEntityVisible = false, nui = true })
check('foreign NUI focus still clears the strike', #confirms + #resets, 1)
step({ IsEntityVisible = false, settling = true })
check('a settling transition still clears the strike', #confirms + #resets, 1)

step({ IsEntityVisible = false, held = { visibility = true } })
check('a ped an integrated script hid is not judged', #confirms, 0)
check('and its strike is cleared', #resets, 1)
step({ GetEntityAlpha = 100, held = { alpha = true } })
check('a ped an integrated script made transparent is not judged', #confirms, 0)
step({ IsEntityVisible = false, held = { ragdoll = true } })
check('a holder of another group excuses nothing', #confirms, 1)
step({ held = { visibility = true } })
check('a visible ped does not ask for a holder', #confirms + #resets, 0)

switchOn = false
step({ IsEntityVisible = false })
check('with the switch off nothing is judged', #confirms, 0)
check('and the strike is cleared', #resets, 1)
return cases
`;
}

function run(source) {
  const L = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(L);
  const status = lauxlib.luaL_dostring(L, to_luastring(program(source)));
  const message = status === 0 ? null : to_jsstring(lua.lua_tostring(L, -1));
  const cases = status === 0 ? lua.lua_tonumber(L, -1) : 0;
  lua.lua_close(L);
  return { ok: status === 0, message, cases };
}

const baseline = run(block);
assert.ok(baseline.ok, `shipped block must pass: ${baseline.message}`);

function mutate(label, from, to) {
  const index = block.indexOf(from);
  assert.ok(index >= 0, `mutation anchor missing: ${label}`);
  const mutated = block.slice(0, index) + to + block.slice(index + from.length);
  const result = run(mutated);
  assert.equal(result.ok, false, `mutation not caught: ${label}`);
}
mutate(
  "the frozen excuse is gone",
  "(native('IsEntityPositionFrozen', false, ped)\n                                or native('IsPlayerCamControlDisabled', false, playerId)",
  "(native('IsPlayerCamControlDisabled', false, playerId)",
);
mutate(
  "the camera excuse is gone",
  "(native('IsEntityPositionFrozen', false, ped)\n                                or native('IsPlayerCamControlDisabled', false, playerId)",
  "(native('IsEntityPositionFrozen', false, ped)",
);
mutate(
  "a script that hid the ped is judged anyway",
  "\n                                or Trusted.installedStateHeld('visibility', ped)",
  "",
);
mutate(
  "a script that made the ped transparent is judged anyway",
  "\n                                or Trusted.installedStateHeld('alpha', ped)",
  "",
);
mutate("a held scene no longer clears the strike", "if menuFocused or transitionSettling or sceneHeld then", "if menuFocused or transitionSettling then");
mutate("the scene excuses a visible ped too", "local sceneHeld = invisible and not menuFocused", "local sceneHeld = not menuFocused");
mutate("the excuse swallows the appearance grant check", "elseif invisible and not hasGrant('appearance') and not dead", "elseif invisible and not dead");
mutate("an unreadable flag counts as held", "native('IsEntityPositionFrozen', false, ped)\n                                or", "native('IsEntityPositionFrozen', true, ped)\n                                or");

console.log(`Invisible scene excuses (real Lua VM): PASS (${baseline.cases} cases, 8 rejected mutations)`);
