import assert from "node:assert/strict";
import fs from "node:fs";
import { lua, lauxlib, lualib, to_luastring } from "fengari";
import { installDevShim } from "./lph-dev-shim.mjs";
installDevShim(lauxlib);

const client = fs.readFileSync(new URL("../Wails/stuff/client/client.lua", import.meta.url), "utf8");
const start = client.indexOf("Trusted.PROFILER_SCOPES_BUILD = false");
const end = client.indexOf("local privatePinnedNative = function(name) LPH_ATTRIBUTES(PRESET(FAST))", start);
assert(start >= 0 && end > start, "profiler helpers must be extracted from the shipped client");
const helpers = client.slice(start, end);

const vector = `
local function makeProfiler(options)
    options = options or {}
    local calls = { resolve = 0, enter = 0, exit = 0, warnings = 0 }
    local activeThread = {}
    local function enter(name)
        calls.enter = calls.enter + 1
        calls.lastName = name
        if options.failEnter then error('enter failed') end
    end
    local function exit()
        calls.exit = calls.exit + 1
        if options.failExit then error('exit failed') end
    end
    local _G = {}
    local Trusted = {
        type = type, pcall = pcall, setmetatable = setmetatable,
        coroutine = { running = function() return activeThread end },
        print = function() calls.warnings = calls.warnings + 1 end,
    }
    if not options.unavailable then
        if options.fallback then
            _G.ProfilerEnterScope, _G.ProfilerExitScope = enter, exit
        else
            Trusted.ProfilerEnterScope, Trusted.ProfilerExitScope = enter, exit
        end
    end
    ${helpers}
    local resolve = Trusted.resolveProfilerScopeNatives
    Trusted.resolveProfilerScopeNatives = function()
        calls.resolve = calls.resolve + 1
        return resolve()
    end
    return Trusted, calls, function(thread) activeThread = thread end, activeThread
end

-- No End should resolve natives or exit an unopened scope.
local profiler, calls, setThread, thread = makeProfiler()
profiler.profilerScopeEnd()
assert(calls.resolve == 0 and calls.exit == 0)
assert(profiler.profilerScopeNatives == nil and profiler.PROFILER_SCOPES_ANY == false)

profiler.profilerScopeBegin('first')
assert(calls.resolve == 1 and calls.enter == 1 and calls.lastName == 'first')
assert(type(profiler.profilerScopeNatives) == 'table')
assert(profiler.PROFILER_SCOPES_ANY == true and profiler.profilerScopeDepth[thread] == 1)
profiler.profilerScopeBegin('nested')
assert(calls.resolve == 1 and profiler.profilerScopeDepth[thread] == 2)
profiler.profilerScopeEnd()
profiler.profilerScopeEnd()
profiler.profilerScopeEnd()
assert(calls.resolve == 1 and calls.exit == 2 and profiler.profilerScopeDepth[thread] == 0)

-- Repeated pairs retain exactly one resolution; only the native calls scale with scopes.
for index = 1, 100 do
    profiler.profilerScopeBegin('cached')
    profiler.profilerScopeEnd()
end
assert(calls.resolve == 1 and calls.enter == 102 and calls.exit == 102)

-- A different coroutine cannot drain the first coroutine's open scope.
profiler.profilerScopeBegin('owner')
setThread({})
profiler.profilerScopeEnd()
assert(calls.exit == 102 and profiler.profilerScopeDepth[thread] == 1)
setThread(thread)
profiler.profilerScopeEnd()
assert(calls.exit == 103 and profiler.profilerScopeDepth[thread] == 0)

-- Keep the production two-gate calling convention across a live DevMode toggle.
profiler.PROFILER_SCOPES = true
if profiler.PROFILER_SCOPES then profiler.profilerScopeBegin('toggle') end
profiler.PROFILER_SCOPES = false
if profiler.PROFILER_SCOPES then profiler.profilerScopeBegin('disabled') end
if profiler.PROFILER_SCOPES_ANY then profiler.profilerScopeEnd() end
assert(calls.enter == 104 and calls.exit == 104 and calls.resolve == 1)
assert(profiler.PROFILER_SCOPES_ANY == true and profiler.profilerScopeDepth[thread] == 0)

-- Missing natives cache false, warn once, and never set the End latch.
local missing, absent = makeProfiler({ unavailable = true })
for index = 1, 3 do
    missing.profilerScopeBegin('missing')
    missing.profilerScopeEnd()
end
assert(missing.profilerScopeNatives == false and missing.PROFILER_SCOPES_ANY == false)
assert(absent.resolve == 1 and absent.warnings == 1 and absent.enter == 0 and absent.exit == 0)

local fallback, fallbackCalls = makeProfiler({ fallback = true })
fallback.profilerScopeBegin('fallback')
fallback.profilerScopeEnd()
assert(fallbackCalls.resolve == 1 and fallbackCalls.enter == 1 and fallbackCalls.exit == 1)

-- Failed Begin does not open a scope or latch End; the native can recover without re-resolving.
local options = { failEnter = true }
local failed, failedCalls, _, failedThread = makeProfiler(options)
failed.profilerScopeBegin('failed')
failed.profilerScopeEnd()
assert(failed.PROFILER_SCOPES_ANY == false and failed.profilerScopeDepth[failedThread] == nil)
assert(failedCalls.resolve == 1 and failedCalls.enter == 1 and failedCalls.exit == 0)
options.failEnter = false
failed.profilerScopeBegin('recovered')
options.failExit = true
failed.profilerScopeEnd()
assert(failed.profilerScopeDepth[failedThread] == 1 and failed.PROFILER_SCOPES_ANY == true)
options.failExit = false
failed.profilerScopeEnd()
assert(failed.profilerScopeDepth[failedThread] == 0)
assert(failedCalls.resolve == 1 and failedCalls.enter == 2 and failedCalls.exit == 2)
`;

const vm = lauxlib.luaL_newstate();
lualib.luaL_openlibs(vm);
try {
  const status = lauxlib.luaL_dostring(vm, to_luastring(vector));
  assert.equal(status, lua.LUA_OK, lua.lua_tojsstring(vm, -1) || "profiler cache regression failed");
} finally {
  lua.lua_close(vm);
}
console.log("Profiler scope cache: resolution, failures, nesting, coroutine ownership and live toggle passed.");
