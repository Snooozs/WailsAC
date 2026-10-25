import assert from "node:assert/strict";
import fs from "node:fs";
import { lua, lauxlib, lualib, to_luastring } from "fengari";
import { installDevShim } from "./lph-dev-shim.mjs";
installDevShim(lauxlib);

const client = fs.readFileSync(new URL("../Wails/stuff/client/client.lua", import.meta.url), "utf8").replace(/\r\n/g, "\n");

// 1. The resumeOnly crossing of the gameplay fence opens its own scope and closes it before it returns.
const waitStart = client.indexOf("    local function waitFn(workerName, duration, resumeOnly)");
const waitEnd = client.indexOf("\n    local function rosterAdvanced()", waitStart);
assert.ok(waitStart > 0 && waitEnd > waitStart, "waitFn must be found");
const waitFn = client.slice(waitStart, waitEnd);
assert.equal(
  (waitFn.match(/profilerScopeBegin\(gameplayCycleLabel\(workerName, 'wails-resume:'\)\)/g) || []).length,
  1,
  "one resume scope begin",
);
assert.match(
  waitFn,
  /if not resumeOnly then\n\s+if Trusted\.PROFILER_SCOPES then Trusted\.profilerScopeBegin\(gameplayCycleLabel\(workerName, 'wails-fence:'\)\) end\n\s+else\n\s+if Trusted\.PROFILER_SCOPES then Trusted\.profilerScopeBegin\(gameplayCycleLabel\(workerName, 'wails-resume:'\)\) end\n\s+end/,
  "the resume scope opens in the else branch of the fence scope",
);
assert.match(
  waitFn,
  /Trusted\.profilerScopeBegin\(gameplayCycleLabel\(workerName, 'wails-body:'\)\) end\n\s+else\n\s+if Trusted\.PROFILER_SCOPES_ANY then Trusted\.profilerScopeEnd\(\) end\n\s+end\n\s+return true\n/,
  "the resume scope closes right before waitFn returns",
);

// 2. Every sample of the three batch workers sits in its own scope, closed behind the pcall.
function lines(text) { return text.split("\n"); }
const beginLine = (worker) => `if Trusted.PROFILER_SCOPES then sampleScope = Trusted.profilerScopeBegin('sample:${worker}') == true end`;
const endLine = "if sampleScope and Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end";

const simple = {
  freeCam: "Trusted.pcall(FC.sample)",
  internalCheat: "Trusted.pcall(IC.sample)",
};
const snippets = {};
for (const [worker, call] of Object.entries(simple)) {
  const at = client.indexOf(beginLine(worker));
  assert.ok(at > 0 && client.indexOf(beginLine(worker), at + 1) < 0, `${worker}: one sample scope`);
  const start = client.lastIndexOf("local sampleScope = false", at);
  const stop = client.indexOf("if not cycleOk then break end", at) + "if not cycleOk then break end".length;
  const snippet = client.slice(start, stop);
  assert.deepEqual(
    lines(snippet).map((line) => line.trim()),
    [
      "local sampleScope = false",
      beginLine(worker),
      `cycleOk, cycleError = ${call}`,
      endLine,
      "if not cycleOk then break end",
    ],
    `${worker}: begin, the unchanged pcall, end, then the result check`,
  );
  snippets[worker] = snippet;
}

const aimAt = client.indexOf(beginLine("aimBot"));
assert.ok(aimAt > 0 && client.indexOf(beginLine("aimBot"), aimAt + 1) < 0, "aimBot: one sample scope");
// The sample is a function built once before the loop (aimSample); the loop only calls it.
const aimCallLine = "cycleOk, cycleError = Trusted.pcall(aimSample, aimIntervalFast)";
assert.ok(client.lastIndexOf("        local function aimSample(aimIntervalFast)\n", aimAt) > 0, "aimBot: the sample is built once ahead of the loop");
const aimHead = client.slice(client.lastIndexOf("local sampleScope = false", aimAt), client.indexOf(aimCallLine, aimAt));
assert.deepEqual(lines(aimHead).map((line) => line.trim()).filter(Boolean), ["local sampleScope = false", beginLine("aimBot")]);
const aimCall = client.indexOf(aimCallLine, aimAt);
assert.ok(aimCall > aimAt, "aimBot pcall found");
const aimAfter = client.slice(client.indexOf("\n", aimCall) + 1);
assert.equal(aimAfter.split("\n")[0].trim(), endLine, "aimBot: the end sits right behind the pcall");
assert.match(aimAfter.split("\n")[1], /^\s{16}else$/, "aimBot: the end is inside the active branch");

function vector(snippetFor) {
  return `
local function makeEnv()
    local stack, events = {}, {}
    local failing = false
    local activeThread = {}
    local function enter(name)
        if failing then error('enter failed') end
        stack[#stack + 1] = name
        events[#events + 1] = '+' .. name
    end
    local function exit()
        if failing then error('exit failed') end
        local top = stack[#stack]
        stack[#stack] = nil
        events[#events + 1] = '-' .. tostring(top)
    end
    local Trusted = {
        type = type, pcall = pcall, setmetatable = setmetatable,
        coroutine = { running = function() return activeThread end },
        print = function() end, ProfilerEnterScope = enter, ProfilerExitScope = exit,
    }
    ${profilerHelpers}
    return Trusted, stack, events, function(value) failing = value end
end

local cases = 0
local function check(label, options)
    local Trusted, stack, events, setFailing = makeEnv()
    -- the cycle's body scope, opened by the fence while the switch was on
    Trusted.PROFILER_SCOPES = true
    Trusted.profilerScopeBegin('wails-body:worker')
    Trusted.PROFILER_SCOPES = options.scopes ~= false
    if options.failing then setFailing(true) end
    local FC = { sample = function() if options.error then error('boom') end end }
    local IC = FC
    local reached = false
    for _ = 1, 3 do
        local cycleOk, cycleError
        for _ = 1, 1 do
            ${snippetFor}
            reached = true
        end
    end
    if options.error then assert(not reached, label .. ': an error still stops the batch') else assert(reached, label) end
    assert(#stack == 1 and stack[1] == 'wails-body:worker', label .. ': only the body scope may remain, got ' .. table.concat(stack, ','))
    if options.scopes == false or options.failing then
        for _, event in ipairs(events) do assert(event == '+wails-body:worker', label .. ': nothing but the body scope may be touched') end
    end
    cases = cases + 1
end
check('normal sample', {})
check('failing sample', { error = true })
check('scopes switched off after the body scope opened', { scopes = false })
check('natives failing', { failing = true })
return cases
`;
}

const profilerStart = client.indexOf("Trusted.PROFILER_SCOPES_BUILD = false");
const profilerEnd = client.indexOf("local privatePinnedNative = function(name) LPH_ATTRIBUTES(PRESET(FAST))", profilerStart);
const profilerHelpers = client.slice(profilerStart, profilerEnd);

function run(text) {
  const vm = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(vm);
  try {
    const compiled = lauxlib.luaL_loadstring(vm, to_luastring(text));
    if (compiled !== lua.LUA_OK) return { ok: false, message: lua.lua_tojsstring(vm, -1) };
    const status = lua.lua_pcall(vm, 0, 1, 0);
    if (status !== lua.LUA_OK) return { ok: false, message: lua.lua_tojsstring(vm, -1) };
    return { ok: true, cases: lua.lua_tointeger(vm, -1) };
  } finally {
    lua.lua_close(vm);
  }
}

let total = 0;
for (const [worker, snippet] of Object.entries(snippets)) {
  const result = run(vector(snippet));
  assert.ok(result.ok, `${worker}: ${result.message}`);
  total += result.cases;
  // The test must be able to fail: without the flag the end pops the body scope when the begin was skipped.
  const unflagged = run(vector(snippet.replace(endLine, "if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end")));
  assert.ok(!unflagged.ok && /only the body scope may remain/.test(unflagged.message), `${worker}: an unflagged end must be caught`);
  const noEnd = run(vector(snippet.replace(endLine, "")));
  assert.ok(!noEnd.ok, `${worker}: a missing end must be caught`);
}

console.log(`Sample scopes: PASS (resume crossing and aimBot sites structural; freeCam/internalCheat ${total} Lua cases balanced, 2 mutations per worker caught)`);
