#!/usr/bin/env node
// What the native-execution guard does in the shipped (Luraph) build versus the dev build, run on the
// real protectNative / protectPreResolvedNative source in a Lua VM (fengari):
//   - LPH_OBFUSCATED decides obfuscatedClientArtifact, strictly (`== true`);
//   - the 25-frame stack validation (gatherStack + validateNativeCallStack) runs in the dev build only;
//   - the coroutine check (only registered Wails coroutines may reach a private wrapper) and the
//     state-bag token check run in both builds;
//   - the public slot of a protected native is the deny stub: it returns nil, never reaches the native
//     and reports nothing (a known gap, pinned so that closing it is a conscious change);
//   - protectPreResolvedNative has no stack validation in either build.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { lua, lauxlib, lualib, to_luastring, to_jsstring } from "fengari";
import { installDevShim } from "./lph-dev-shim.mjs";

installDevShim(lauxlib);

const client = readFileSync(new URL("../Wails/stuff/client/client.lua", import.meta.url), "utf8").replace(/\r\n?/g, "\n");

function between(start, end) {
  const first = client.indexOf(start);
  assert.ok(first >= 0, `missing start marker: ${start}`);
  const last = client.indexOf(end, first + start.length);
  assert.ok(last > first, `missing end marker: ${end}`);
  return client.slice(first, last);
}

const flagLine = between("    local obfuscatedClientArtifact = ", "\n").trim();
assert.equal(flagLine, "local obfuscatedClientArtifact = LPH_OBFUSCATED == true");
const preResolved = between("    local function protectPreResolvedNative(name, original)", "    for name, original in Trusted.next, nativeSnapshot do");
const protectNative = between("    local function protectNative(name)", "    -- CancelEvent and SetNuiFocus are not in here on purpose");
assert.equal((client.match(/if not obfuscatedClientArtifact then/g) || []).length, 1, "exactly one dev-only branch");
assert.ok(protectNative.includes("if not obfuscatedClientArtifact then"), "the dev-only branch lives in protectNative");
assert.ok(!preResolved.includes("obfuscatedClientArtifact"), "protectPreResolvedNative never had a stack validation");
const denyDefinition = between("        deny = function()", "\n").trim();
assert.equal(denyDefinition, "deny = function() LPH_ATTRIBUTES(VM(NONE)) return nil end,");
assert.match(client, /for i = 1, #PROTECTED_EXEC_NATIVES do\s*local name = PROTECTED_EXEC_NATIVES\[i\]\s*if name ~= 'SetEntityCoords' then PRIVATE_NATIVE_KEYS\[name\] = true end\s*protectNative\(name\)\s*end/);

const script = String.raw`
local function build(lphObfuscated)
    LPH_OBFUSCATED = lphObfuscated
    ${flagLine}
    local seen = { original = 0, gather = 0, validate = 0, tamper = {}, last = nil }
    local verdict, verdictReason = true, nil
    local deny = function() return nil end
    local Trusted = {
        type = type, pcall = pcall, rawset = rawset,
        coroutine = { running = coroutine.running },
        WailsCoroutines = {},
        PublicSurface = { deny = deny, globalOverrides = {} },
    }
    local globalEnvironment, nativeSnapshot, protectedDynamicFunctions, wrappedNativeWrappers = {}, {}, {}, {}
    local protectedStateBagKeys = { Ban_Event_Token = true, State_Bags_Token = true, HB_Event_Token = true }
    local function updatePublicNativeEntry() end
    local function reportTamper(kind, detail) seen.tamper[#seen.tamper + 1] = kind .. ':' .. tostring(detail) end
    local function gatherStack() seen.gather = seen.gather + 1 return {} end
    local function validateNativeCallStack(name) seen.validate = seen.validate + 1 return verdict, verdictReason end
    ${preResolved}
    ${protectNative}
    local function native(name)
        local original = function(...) seen.original = seen.original + 1 seen.last = { ... } return 'native' end
        globalEnvironment[name] = original
        return original
    end
    return {
        flag = obfuscatedClientArtifact, seen = seen, Trusted = Trusted, deny = deny,
        globalEnvironment = globalEnvironment, nativeSnapshot = nativeSnapshot, native = native,
        protectNative = protectNative, protectPreResolvedNative = protectPreResolvedNative,
        setVerdict = function(ok, reason) verdict, verdictReason = ok, reason end,
        enrolled = function(world, fn)
            local co = coroutine.create(function() return fn() end)
            world.Trusted.WailsCoroutines[co] = true
            local ok, value = coroutine.resume(co)
            assert(ok, value)
            return value
        end,
    }
end

-- 1. The flag is strict: only the value true is a shipped build.
assert(build(true).flag == true, 'LPH_OBFUSCATED = true is the shipped build')
assert(build(nil).flag == false, 'an unset LPH_OBFUSCATED is the dev build')
assert(build(false).flag == false)
assert(build(1).flag == false, 'a truthy non-true value must not switch the stack validation off')

-- 2. Shipped build.
do
    local w = build(true)
    local original = w.native('SetEntityHealth')
    w.protectNative('SetEntityHealth')
    assert(w.globalEnvironment.SetEntityHealth == w.deny, 'the public slot is the deny stub')
    assert(w.globalEnvironment.SetEntityHealth(1, 200) == nil and w.seen.original == 0, 'the stub never reaches the native')
    assert(#w.seen.tamper == 0, 'a call into the deny stub reports nothing (known gap)')
    local private = w.nativeSnapshot.SetEntityHealth
    assert(private ~= nil and private ~= original and private ~= w.deny)

    assert(private(1, 200) == nil and w.seen.original == 0, 'an unregistered coroutine does not reach the native')
    assert(w.seen.tamper[#w.seen.tamper] == 'native-exec-unisolated:SetEntityHealth', 'it is reported as unisolated')
    assert(w.seen.gather == 0 and w.seen.validate == 0, 'no stack work before the coroutine check')

    w.seen.tamper = {}
    w.setVerdict(false, 'exec:SetEntityHealth')
    local result = w.enrolled(w, function() return private(7, 200) end)
    assert(result == 'native' and w.seen.original == 1 and w.seen.last[1] == 7, 'a registered coroutine reaches the native')
    assert(w.seen.gather == 0 and w.seen.validate == 0, 'the shipped build never gathers or validates a stack')
    assert(#w.seen.tamper == 0, 'a stack the dev validator would reject is not judged here')

    w.native('SetStateBagValue')
    w.protectNative('SetStateBagValue')
    local bag = w.nativeSnapshot.SetStateBagValue
    local before = w.seen.original
    w.enrolled(w, function() return bag('global', 'Ban_Event_Token', 'x') end)
    assert(w.seen.original == before, 'a write to a protected state-bag token never reaches the native')
    assert(w.seen.tamper[#w.seen.tamper] == 'state-bag-token-write:Ban_Event_Token')
    w.enrolled(w, function() return bag('global', 'other', 'x') end)
    assert(w.seen.original == before + 1, 'other keys pass')
end

-- 3. Dev build: the stack validation runs after the coroutine check and can veto.
do
    local w = build(nil)
    w.native('SetEntityHealth')
    w.protectNative('SetEntityHealth')
    local private = w.nativeSnapshot.SetEntityHealth
    assert(w.globalEnvironment.SetEntityHealth == w.deny and w.globalEnvironment.SetEntityHealth() == nil)

    private(1, 200)
    assert(w.seen.tamper[#w.seen.tamper] == 'native-exec-unisolated:SetEntityHealth' and w.seen.gather == 0,
        'the coroutine check comes first in the dev build too')

    w.setVerdict(true)
    w.enrolled(w, function() return private(2, 200) end)
    assert(w.seen.gather == 1 and w.seen.validate == 1 and w.seen.original == 1, 'dev: stack gathered and validated, native reached')

    w.setVerdict(false, 'exec:SetEntityHealth')
    w.seen.tamper = {}
    w.enrolled(w, function() return private(3, 200) end)
    assert(w.seen.original == 1, 'dev: a rejected stack blocks the native')
    assert(w.seen.tamper[1] == 'native-exec:exec:SetEntityHealth', 'dev: and is reported as native-exec')
end

-- 4. Pre-resolved natives: coroutine check only, in both builds.
for _, mode in ipairs({ true, false }) do
    local w = build(mode)
    local original = function(...) w.seen.original = w.seen.original + 1 return 'pre' end
    w.globalEnvironment.CreatePed = original
    w.protectPreResolvedNative('CreatePed', original)
    assert(w.globalEnvironment.CreatePed == w.deny)
    local private = w.nativeSnapshot.CreatePed
    assert(private() == nil and w.seen.tamper[#w.seen.tamper] == 'native-exec-unisolated:CreatePed')
    assert(w.enrolled(w, function() return private() end) == 'pre')
    assert(w.seen.gather == 0 and w.seen.validate == 0, 'no stack validation on this path')
end
return 'ok'
`;

const L = lauxlib.luaL_newstate();
lualib.luaL_openlibs(L);
const status = lauxlib.luaL_dostring(L, to_luastring(script));
if (status !== lua.LUA_OK) {
  console.error(to_jsstring(lua.lua_tostring(L, -1)));
  process.exit(1);
}
assert.equal(to_jsstring(lua.lua_tostring(L, -1)), "ok");
lua.lua_close(L);
console.log("native execution guard, shipped vs dev path (real Lua VM): PASS");
