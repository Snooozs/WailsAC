#!/usr/bin/env node
// buildStartedResourceCatalog is asked once per joining player (and once per lifecycle broadcast),
// and every call walked all resources with two natives each. It now reuses the last catalog while
// the started-resource generation, the resource count and a maximum age are unchanged. The shipped
// function runs in a real Lua VM (fengari) next to the code it replaced, frozen below as REFERENCE,
// against a randomized resource world; every answer must equal a fresh scan, and the natives the
// scan costs must drop to zero while nothing changed.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { lua, lauxlib, lualib, to_luastring, to_jsstring } from "fengari";
import { installDevShim } from "./lph-dev-shim.mjs";

installDevShim(lauxlib);

const server = readFileSync(new URL("../Wails/stuff/server/server.lua", import.meta.url), "utf8").replace(/\r\n?/g, "\n");

function between(start, end) {
  const first = server.indexOf(start);
  assert.ok(first >= 0, `missing start marker: ${start}`);
  const last = server.indexOf(end, first + start.length);
  assert.ok(last > first, `missing end marker: ${end}`);
  return server.slice(first, last);
}

const REFERENCE = String.raw`function WailsSessionSecurityPrivate.referenceCatalog()
    local resources = {}
    local count = math.min(GetNumResources(), 2048)
    for index = 0, count - 1 do
        local name = GetResourceByFindIndex(index)
        if type(name) == 'string' and #name >= 1 and #name <= 128 and not name:find('%c')
            and GetResourceState(name) == 'started'
        then
            resources[#resources + 1] = name
        end
    end
    table.sort(resources)
    return resources
end
`;

const shipped = between(
  "function WailsSessionSecurityPrivate.buildStartedResourceCatalog()",
  "function WailsSessionSecurityPrivate.pushResourceCatalog",
);
const timerElapsed = between(
  "function WailsSessionSecurityPrivate.timerDelta(",
  "function WailsSessionSecurityPrivate.timerReached(",
);
const defaults = server.match(/startedResourceCatalogMaxAgeMs = (\d+)/);
assert.ok(defaults, "the catalog max age must be a field of WailsSessionSecurityPrivate");

const script = String.raw`
WailsSessionSecurityPrivate = {
    startedResourceGeneration = 0,
    startedResourceCatalogMaxAgeMs = ${defaults[1]},
    timerModulus = 4294967296,
    timerHalfRange = 2147483648,
}
local P = WailsSessionSecurityPrivate
${timerElapsed}
${shipped}
${REFERENCE}
local world, now, calls = {}, 1000, 0
function GetNumResources() calls = calls + 1 return #world end
function GetResourceByFindIndex(index) calls = calls + 1 return world[index + 1] and world[index + 1].name end
function GetResourceState(name)
    calls = calls + 1
    for _, entry in ipairs(world) do if entry.name == name then return entry.state end end
    return 'missing'
end
function GetGameTimer() return now end

local seed = 20261021
local function random(n) seed = (seed * 1103515245 + 12345) % 2147483648 return seed % n + 1 end
local states = { 'started', 'started', 'started', 'stopped', 'starting', 'stopping' }
local function populate(size)
    world = {}
    for i = 1, size do
        local name = ('res_%03d_%d'):format(random(900), i)
        if random(40) == 1 then name = 'bad\1name' .. i end
        if random(60) == 1 then name = ('x'):rep(129) end
        world[i] = { name = name, state = states[random(#states)] }
    end
end
local function equal(a, b)
    if #a ~= #b then return false end
    for i = 1, #a do if a[i] ~= b[i] then return false end end
    return true
end
local function check(label)
    local got = P.buildStartedResourceCatalog()
    assert(equal(got, P.referenceCatalog()), label .. ': catalog differs from a fresh scan')
    return got
end

populate(120)
local first = check('first build')
calls = 0
local again = P.buildStartedResourceCatalog()
assert(again == first, 'an unchanged world must return the same snapshot')
assert(calls == 1, 'a hit costs the resource count and nothing else, got ' .. calls)

-- a lifecycle event bumps the generation: the next call must see the new world
world[#world + 1] = { name = 'late_started', state = 'started' }
P.startedResourceGeneration = P.startedResourceGeneration + 1
local after = check('after a start event')
assert(after ~= first, 'a new generation must rebuild')
local found = false
for _, name in ipairs(after) do if name == 'late_started' then found = true end end
assert(found, 'the resource started after the last build must be listed')

-- a resource stopping is a lifecycle event too
for _, entry in ipairs(world) do if entry.name == 'late_started' then entry.state = 'stopped' end end
P.startedResourceGeneration = P.startedResourceGeneration + 1
local stopped = check('after a stop event')
for _, name in ipairs(stopped) do assert(name ~= 'late_started', 'a stopped resource must not be listed') end

-- the resource count alone invalidates, even without an event
local before = P.buildStartedResourceCatalog()
world[#world + 1] = { name = 'counted_only', state = 'started' }
local counted = check('after the count changed')
assert(counted ~= before, 'a changed resource count must rebuild')

-- the cache is not trusted past its maximum age
local aged = P.buildStartedResourceCatalog()
now = now + P.startedResourceCatalogMaxAgeMs - 1
assert(P.buildStartedResourceCatalog() == aged, 'inside the maximum age the snapshot is reused')
now = now + 2
local expired = P.buildStartedResourceCatalog()
assert(expired ~= aged and equal(expired, P.referenceCatalog()), 'at the maximum age the catalog is rebuilt')

-- the timer wraps at 2^32: an entry stamped before the wrap is still aged correctly
now = 4294967000
P.startedResourceGeneration = P.startedResourceGeneration + 1
local wrapped = P.buildStartedResourceCatalog()
now = 10
assert(P.buildStartedResourceCatalog() == wrapped, 'a few hundred ms across the wrap is still a hit')
now = 100000
assert(P.buildStartedResourceCatalog() ~= wrapped, 'a minute across the wrap is a rebuild')

-- randomized worlds: whatever a lifecycle event leaves behind, the answer equals a fresh scan
for round = 1, 200 do
    populate(random(300))
    P.startedResourceGeneration = P.startedResourceGeneration + 1
    now = now + random(5000)
    local built = check('round ' .. round)
    for flips = 1, random(5) do
        if #world > 0 then
            local entry = world[random(#world)]
            entry.state = states[random(#states)]
            P.startedResourceGeneration = P.startedResourceGeneration + 1
        end
        check('round ' .. round .. ' flip ' .. flips)
    end
    assert(P.buildStartedResourceCatalog() == P.buildStartedResourceCatalog(), 'repeat calls share one snapshot')
end

-- the filter and ordering of the catalog are exactly the old scan's
populate(400)
P.startedResourceGeneration = P.startedResourceGeneration + 1
local full = check('400 resources')
for i = 2, #full do assert(full[i - 1] <= full[i], 'catalog must stay sorted') end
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

// Mutation guards on the source: the cache must key on all three conditions and stay in the table
// the other checks already read, and the scan's filter must remain the first thing after the cache.
assert.match(shipped, /cached\.generation == P\.startedResourceGeneration/);
assert.match(shipped, /cached\.total == total/);
assert.match(shipped, /P\.startedResourceCatalogMaxAgeMs/);
assert.match(shipped.slice(0, 900), /#name >= 1 and #name <= 128 and not name:find\('%c'\)/);
console.log("resource catalog cache tests passed");
