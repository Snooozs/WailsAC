-- usage: lua diff-clientloader-real-lua-driver.lua <clientloader.lua path> [plain|hostile]
-- Runs a fixed set of scenarios against the given clientloader.lua in real Lua 5.4, each in a fresh
-- global environment, and prints one block per scenario: every TriggerEvent/export/print call it
-- made, with its arguments. diff-clientloader-real-lua.mjs runs this against two files and diffs the
-- text; identical output means identical observable behaviour. The scenario log goes to STDERR, not
-- stdout — see the `print` note below for why.
--
-- `hostile` bends debug.getinfo (same shapes as diff-shared-real-lua-driver.lua) before
-- clientloader.lua ever loads. The chunk itself never calls debug.getinfo, so this exists only to
-- exercise the Wails Obfuscator's own --encstr anti-hook fingerprint on the obfuscated side (it
-- probes several ambient functions, debug.getinfo among them indirectly through the bent shape, and
-- deliberately corrupts its decryption key against a hostile debug environment) — mirrors the known,
-- accepted shared.lua divergence under hostile mode, not a clientloader-specific behaviour.
--
-- CreateThread/Wait are a small cooperative scheduler (one coroutine per CreateThread call, Wait
-- yields the requested ms): clientloader.lua's own thread loops on Wait() several times (deadline
-- probe, poll retry), so a scheduler that can resume it repeatedly is required, not just a one-shot
-- capture-and-call.
--
-- `print` is never replaced with a Lua closure here, on EITHER side of the comparison, and its
-- output is not captured at all (it is not essential to the comparison — see below — and `print`
-- bypasses `io.output()`'s redirection entirely, writing straight to the process's real C stdout
-- via `lua_writestring`, so redirecting the "default output file" cannot capture it anyway; an
-- earlier version of this driver tried that and it silently did nothing).
--
-- Why leaving `print` alone matters, not just "nice to have": the obfuscator's own `--encstr` layer
-- fingerprints several ambient functions (print included) via `debug.getinfo(fn,'S').what == 'C'`
-- as an anti-hook check, and deliberately corrupts its decryption key when one of them is not the
-- genuine C function — "fail-closed" against a hostile debug environment. Swapping `print` for a
-- logging Lua function trips exactly that check and makes every encrypted string in the obfuscated
-- build decrypt to garbage — not a real divergence, a false alarm from the test rig itself
-- (confirmed directly with a standalone probe: the same string decrypts correctly with real `print`
-- left alone, and incorrectly the moment `print` is replaced). Losing print()'s own text is an
-- acceptable trade: its content never feeds back into any decision clientloader.lua makes, so it
-- cannot hide a behavioural difference between two builds — the TriggerEvent/export sequence this
-- driver does capture is what actually matters.
local CLIENTLOADER = assert(arg[1], "usage: driver.lua <clientloader.lua path>")
local MODE = arg[2] or "plain"

-- Same shapes as diff-shared-real-lua-driver.lua's hostile mode, applied before anything loads.
-- clientloader.lua itself never calls debug.getinfo (grep confirms it), so this only matters for
-- the obfuscated side's own anti-hook check.
if MODE == "hostile" then
  local realGetInfo, calls = debug.getinfo, 0
  debug.getinfo = function(...)
    calls = calls + 1
    local info = realGetInfo(...)
    if type(info) ~= "table" or type(...) ~= "number" then return info end
    local shape = calls % 11
    if shape == 3 then info.currentline = tostring(info.currentline)
    elseif shape == 5 then info.linedefined = nil
    elseif shape == 7 then info.currentline = nil
    elseif shape == 9 then info.istailcall = 1 end
    return info
  end
end

local function fmt(value)
  local kind = type(value)
  if kind == "string" then return string.format("%q", value) end
  if kind == "number" or kind == "boolean" or kind == "nil" then return tostring(value) end
  return "<" .. kind .. ">"
end

-- The natives live in the real global table, like in FiveM. A VM build loads its own runtime through
-- `load()` with the default environment, so natives that exist only in a custom _ENV table are
-- invisible to it ("attempt to call a nil value"); the unobfuscated source resolves them either way.
local INSTALLED = {}
local function installGlobals(values)
  for name, value in pairs(values) do
    INSTALLED[#INSTALLED + 1] = name
    rawset(_G, name, value)
  end
end
local function clearGlobals()
  for _, name in ipairs(INSTALLED) do rawset(_G, name, nil) end
  INSTALLED = {}
  rawset(_G, "WAILS_TEST_SIDE_EFFECTS", nil)
end

local LOG
local function record(name, ...)
  local parts = {}
  for index = 1, select("#", ...) do parts[index] = fmt((select(index, ...))) end
  LOG[#LOG + 1] = name .. "(" .. table.concat(parts, ",") .. ")"
end

-- A fresh global environment per scenario: clientloader.lua writes several top-level globals
-- (resourceName, wailsReady, started, run, tryLoad via locals though — only AddEventHandler/
-- CreateThread/etc. need fresh state), and re-loading the chunk per scenario is the simplest way to
-- guarantee no state leaks between scenarios.
local function runScenario(name, setup)
  LOG = {}
  local clock = 0
  local handlers = {}
  local threads = {}
  local invokingResource = "Wails"

  local env = {
    GetGameTimer = function() return clock end,
    GetCurrentResourceName = function() return "test-resource" end,
    GetInvokingResource = function() return invokingResource end,
    IsDuplicityVersion = function() return false end,
    AddEventHandler = function(eventName, fn)
      handlers[eventName] = handlers[eventName] or {}
      table.insert(handlers[eventName], fn)
    end,
    TriggerEvent = function(eventName, ...)
      record("TriggerEvent", eventName, ...)
      for _, fn in ipairs(handlers[eventName] or {}) do fn(...) end
    end,
    CreateThread = function(fn)
      threads[#threads + 1] = coroutine.create(fn)
    end,
    Wait = function(ms)
      coroutine.yield(ms or 0)
    end,
  }

  local pollResult, pollError = nil, nil
  env.exports = { Wails = {
    ClientLoaderPoll = function()
      record("ClientLoaderPoll")
      if pollError then error(pollError, 0) end
      return pollResult
    end,
    ClientLoaderDone = function()
      record("ClientLoaderDone")
    end,
  } }

  local scenario = {
    setInvoking = function(value) invokingResource = value end,
    setPollResult = function(value) pollResult = value end,
    setPollError = function(value) pollError = value end,
    fire = function(eventName, ...) env.TriggerEvent(eventName, ...) end,
    advance = function(ms) clock = clock + ms end,
  }

  -- `setup` runs AFTER load+pcall, not before: it may call `scenario.fire(...)`, which replays
  -- through `handlers` — those are only populated by the `AddEventHandler` calls the chunk itself
  -- makes while loading. The poll/invoking config setters are read later still (only once the
  -- thread created by `CreateThread` actually resumes, during the pump loop below), so running
  -- them after load changes nothing for them.
  installGlobals(env)
  local chunk = assert(loadfile(CLIENTLOADER, "bt"))
  local ok, err = pcall(chunk)
  if not ok then record("load-error", tostring(err)) end
  setup(scenario)

  -- Pump the scheduler: each tick resumes every live thread once. 12 ticks is enough for every
  -- scenario below to either finish or show a few full repeat cycles of whatever loop it's stuck
  -- in (the deadline scenario needs several hundred seconds of simulated time, not ticks —
  -- advance() moves the clock directly, independent of tick count).
  for _ = 1, 12 do
    local any = false
    for _, co in ipairs(threads) do
      if coroutine.status(co) ~= "dead" then
        any = true
        local resumed, waitMs = coroutine.resume(co)
        if not resumed then record("thread-error", tostring(waitMs)) end
      end
    end
    if not any then break end
  end

  clearGlobals()
  io.stderr:write(name, "\n")
  for _, line in ipairs(LOG) do io.stderr:write("  ", line, "\n") end
end

-- `runScenario`'s shared env always has IsDuplicityVersion() == false (needed by every other
-- scenario below); this one needs it true, so it gets its own tiny env instead.
do
  LOG = {}
  installGlobals({
    IsDuplicityVersion = function() return true end,
    GetGameTimer = function() return 0 end,
    GetCurrentResourceName = function() error("must not be reached") end,
    AddEventHandler = function() error("must not be reached") end,
    CreateThread = function() error("must not be reached") end,
  })
  local chunk = assert(loadfile(CLIENTLOADER, "bt"))
  local ok, err = pcall(chunk)
  clearGlobals()
  if not ok then record("load-error", tostring(err)) end
  io.stderr:write("server-side returns immediately\n")
  for _, line in ipairs(LOG) do io.stderr:write("  ", line, "\n") end
end

runScenario("wails ready via probe reply, poll returns files", function(s)
  s.setPollResult({
    { name = "a.lua", code = "WAILS_TEST_SIDE_EFFECTS = (WAILS_TEST_SIDE_EFFECTS or 0) + 1" },
  })
  s.fire("__cfx_internal:wails:installed-runtime-ready")
end)

runScenario("clientloader-ready event with matching target", function(s)
  s.setPollResult({ { name = "a.lua", code = "return 1" } })
  s.fire("__cfx_internal:wails:clientloader-ready", "test-resource")
end)

runScenario("clientloader-ready event with other target is ignored", function(s)
  s.setPollResult({ { name = "a.lua", code = "return 1" } })
  s.fire("__cfx_internal:wails:clientloader-ready", "some-other-resource")
end)

runScenario("clientloader-ready event from a foreign resource is ignored", function(s)
  s.setPollResult({ { name = "a.lua", code = "return 1" } })
  s.setInvoking("not-wails")
  s.fire("__cfx_internal:wails:clientloader-ready", "test-resource")
end)

runScenario("poll reports failed", function(s)
  s.setPollResult("failed")
  s.fire("__cfx_internal:wails:installed-runtime-ready")
end)

runScenario("poll throws", function(s)
  s.setPollError("boom")
  s.fire("__cfx_internal:wails:installed-runtime-ready")
end)

runScenario("file with a syntax error is reported and skipped", function(s)
  s.setPollResult({
    { name = "bad.lua", code = "this is not lua(" },
    { name = "good.lua", code = "return 1" },
  })
  s.fire("__cfx_internal:wails:installed-runtime-ready")
end)

runScenario("file that errors at runtime is reported and skipped", function(s)
  s.setPollResult({
    { name = "bad.lua", code = "error('boom')" },
    { name = "good.lua", code = "return 1" },
  })
  s.fire("__cfx_internal:wails:installed-runtime-ready")
end)

runScenario("deadline hit before wails ever becomes ready", function(s)
  s.advance(300001)
end)
