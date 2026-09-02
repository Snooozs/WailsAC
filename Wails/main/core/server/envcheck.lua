
-- ---------------------------------------------------------------------------
-- Native/environment shape checks, run once at boot before authenticating (see
-- reportServerTamper below for what happens on a positive). Two techniques ported from the
-- pre-rewrite project's auth.lua, both aimed at a companion script injected into this SAME
-- server-side Lua environment that reassigns or wraps a global/native to intercept what this
-- resource sends or reads (e.g. hooking TriggerServerEvent to swallow ban reports, or
-- LoadResourceFile to fake what the integrity check above reads back).
--
-- Not battle-tested against every real customer environment/FXServer build yet - false-positive
-- risk is real until proven otherwise, which is exactly why blacklistUnlessAdminOwned (Panel
-- side) exists: on an admin-owned license (e.g. this one, while testing) a misfire only warns,
-- never bans. Test locally first; only trust this on real customer licenses once confirmed
-- quiet against a genuinely clean install.
-- ---------------------------------------------------------------------------

-- A genuine, untouched stdlib table never has a metatable - FiveM/Lua never sets one on string/
-- table/os/json/debug. Any metatable's presence there means something is intercepting reads
-- (__index) or writes (__newindex) on it.
--
-- _G deliberately excluded (2026-07-18, real false positive on a clean install): FXServer's own
-- Lua runtime apparently attaches a metatable to _G itself for its own purposes (likely
-- global-tracking/sandboxing, unrelated to tampering), so its mere presence isn't a signal here -
-- would need to inspect the metatable's actual __index/__newindex to tell FXServer's own from a
-- hostile one, which isn't done yet.
local function checkMetatables()
    local guarded = { string = string, table = table, os = os, json = json, debug = debug }
    for name, tbl in pairs(guarded) do
        if getmetatable(tbl) ~= nil then
            return false, 'metatable attached to ' .. name
        end
    end
    return true
end

-- debug.getinfo() metadata for a handful of natives/stdlib functions this resource's own security
-- properties actually depend on. A companion script that reassigns e.g. TriggerServerEvent to a
-- Lua wrapper changes its debug.getinfo shape (gains upvalues/params, moves to a different
-- source) - this is what catches that, not behavior/output. Genuine FXServer natives are either
-- raw C functions ("=[C]") or thin Lua wrappers shipped by CitizenFX's own runtime (source
-- containing "citizen:") - never a path inside this or any other resource.
--
-- Bare identifiers ONLY (2026-07-18, real false positive on a clean install): the first version
-- of this looked functions up dynamically via a string-name table + `_G[name]`, mirroring the
-- pre-rewrite project's structure for less repetition - but unlike that project (which always
-- used a bare reference, e.g. `debug.getinfo(PerformHttpRequest, ...)`), `_G[name]` doesn't
-- reliably resolve FXServer's real natives here (same underlying reason `_G` itself turned out to
-- have an unexpected metatable above) - it read back `TriggerServerEvent` as nil on a genuinely
-- clean server. A bare identifier always resolves through whatever _ENV this chunk actually runs
-- under, which `_G[name]` string lookup does not reliably mirror.
local function checkNativeShapes()
    -- TriggerServerEvent deliberately NOT here (2026-07-18, real false positive): it's a
    -- CLIENT-side-only native (a client calls it to fire an event AT the server) - it simply
    -- doesn't exist in server-side Lua at all, on any clean install, hooked or not. My mistake
    -- putting it in a server-side check list in the first place, not a lookup-mechanism bug like
    -- the _G[name] one earlier. TriggerClientEvent (server -> client, genuinely used throughout
    -- this file for kicks/bans/evidence requests/etc.) is the real equivalent here.
    --
    -- fivemNative = true (2026-07-18, second real false positive): confirmed live that FXServer
    -- generates most action-natives (DropPlayer here, but presumably many others) as an
    -- individual auto-generated stub file named after the native itself
    -- ("@DropPlayer.lua", what="Lua") - a THIRD legitimate shape alongside raw-C and the
    -- citizen:-runtime files, which I only saw documented for a handful of natives in the
    -- pre-rewrite project's own check table and didn't generalize from. Rather than get burned
    -- once per native across several more rounds, every FiveM-provided function below now accepts
    -- all three shapes; only pure Lua-stdlib/FXServer-JSON functions (pcall/xpcall/type/json/
    -- debug.getinfo) are still held to the stricter raw-C-only requirement.
    local checks = {
        { name = 'TriggerClientEvent', func = TriggerClientEvent, fivemNative = true },
        { name = 'RegisterServerEvent', func = RegisterServerEvent, fivemNative = true },
        { name = 'AddEventHandler', func = AddEventHandler, fivemNative = true },
        { name = 'DropPlayer', func = DropPlayer, fivemNative = true },
        { name = 'GetPlayers', func = GetPlayers, fivemNative = true },
        { name = 'GetPlayerName', func = GetPlayerName, fivemNative = true },
        { name = 'GetPlayerIdentifiers', func = GetPlayerIdentifiers, fivemNative = true },
        { name = 'GetNumPlayerTokens', func = GetNumPlayerTokens, fivemNative = true },
        { name = 'GetPlayerToken', func = GetPlayerToken, fivemNative = true },
        { name = 'LoadResourceFile', func = LoadResourceFile, fivemNative = true },
        { name = 'SaveResourceFile', func = SaveResourceFile, fivemNative = true },
        { name = 'GetCurrentResourceName', func = GetCurrentResourceName, fivemNative = true },
        { name = 'GetResourceMetadata', func = GetResourceMetadata, fivemNative = true },
        -- The rest, added 2026-07-19 from the pre-rewrite project's CheckVars table - the first
        -- pass only carried over whatever the earlier native-shape-fix rounds happened to touch.
        { name = 'GetConvar', func = GetConvar, fivemNative = true },
        { name = 'GetStateBagValue', func = GetStateBagValue, fivemNative = true },
        { name = 'RegisterConsoleListener', func = RegisterConsoleListener, fivemNative = true },
        { name = 'Citizen.InvokeNative', func = Citizen and Citizen.InvokeNative },
        { name = 'load', func = load },
        { name = 'print', func = print },
        { name = 'table.concat', func = table.concat },
        -- Some sandboxed FXServer environments strip os.exit entirely - the pre-rewrite project's
        -- CheckVars explicitly allowed it to be nil without flagging, only checking its shape when
        -- present at all.
        { name = 'os.exit', func = os and os.exit, optional = true },
        { name = 'pcall', func = pcall },
        { name = 'xpcall', func = xpcall },
        { name = 'type', func = type },
        { name = 'json.encode', func = json.encode },
        { name = 'debug.getinfo', func = debug.getinfo },
    }

    for _, entry in ipairs(checks) do
        if type(entry.func) ~= 'function' then
            if not entry.optional then
                return false, entry.name .. ' is not a function'
            end
        else
            local info = debug.getinfo(entry.func, 'S')
            if not info then
                return false, entry.name .. ' has no debug info'
            end
            local isC = info.what == 'C' and info.source == '=[C]'
            local isCitizenRuntime = type(info.source) == 'string' and info.source:find('citizen:', 1, true) ~= nil
            local isOwnStub = entry.fivemNative and info.what == 'Lua' and info.source == '@' .. entry.name .. '.lua'
            if not isC and not isCitizenRuntime and not isOwnStub then
                return false, entry.name .. (' shape mismatch (source=%s what=%s)'):format(tostring(info.source), tostring(info.what))
            end
        end
    end

    return true
end

-- Two more checks ported from the pre-rewrite project's auth.lua (CheckStartedFiles/data.json),
-- both direct-enforce like checkMetatables above rather than experimental: there's no "shape" to
-- get subtly wrong here, the file/entry either exists or it doesn't.
local function checkNoCrackToolArtifacts()
    if LoadResourceFile(resourceName, 'data.json') ~= nil then
        return false, 'data.json present (known crack-tool artifact)'
    end
    return true
end

-- A genuine install only ever ships exactly these server_scripts/client_scripts - an extra entry
-- means a patch file is being loaded alongside this resource's own code. The old project's
-- CheckStartedFiles checked both metadata keys; the first pass here only ported server_script.
local ALLOWED_SERVER_SCRIPTS = {
    ['stuff/server/ingress.js'] = true,
    ['stuff/server/server.lua'] = true,
}
local ALLOWED_CLIENT_SCRIPTS = { ['stuff/client/client.lua'] = true }

local function checkResourceScriptAllowList(metadataKey, allowList)
    local count = GetNumResourceMetadata(resourceName, metadataKey)
    for i = 0, count - 1 do
        local path = GetResourceMetadata(resourceName, metadataKey, i)
        if not allowList[path] then
            return false, 'unexpected ' .. metadataKey .. ': ' .. tostring(path)
        end
    end
    return true
end

local function checkServerScriptAllowList()
    return checkResourceScriptAllowList('server_script', ALLOWED_SERVER_SCRIPTS)
end

local function checkClientScriptAllowList()
    return checkResourceScriptAllowList('client_script', ALLOWED_CLIENT_SCRIPTS)
end

-- Declared up here (not just before its two consumer threads further down) so the console-listener
-- tripwire below - which runs from an async callback, not a synchronous check function - can also
-- feed into the same decoupled-reporting mechanism instead of needing its own reporting path.
local pendingTamperReason = nil

-- ---------------------------------------------------------------------------
-- Server-side anti-tamper (ported from the pre-rewrite project's auth.lua/auth.js, 2026-07-18).
-- Threat model: NOT a player's game-client mod menu (that's client.lua's invoker) - this protects
-- the SERVER-SIDE resource itself against whoever has direct access to this FXServer box (the
-- license holder or anyone else with shell access to it) trying to debug, reverse-engineer, or
-- crack the anticheat's own server-side logic or licensing check. Every check below funnels into
-- this one function, which reuses the existing (previously unwired) wailsBlacklist export -
-- exactly the same "client self-reports tampering, Panel bans the license" pattern already used
-- by the player-side bootstrap/native-tamper handlers, just with no src/player involved.
-- ---------------------------------------------------------------------------
local function reportServerTamper(reason)
    reason = tostring(reason)
    logWarn('Server tamper detected: ' .. reason)
    -- Closed unconditionally, before the network round-trip below is even attempted - this alone
    -- already stops every player from being on THIS running instance regardless of whether the
    -- ban report below ever reaches the Panel.
    lockProtectionGate('server tamper: ' .. reason, true)

    -- Retries a few times before giving up. The pre-rewrite project's equivalent (JS-side,
    -- _softKill) killed the entire FXServer.exe process outright if the ban wasn't confirmed
    -- within 5s - deliberately NOT ported as-is: that kills every other resource/gamemode on the
    -- box too, not just this one, which is disproportionate for what's often just a transient
    -- network hiccup rather than a real block. lockProtectionGate above already achieves this
    -- resource's actual goal (no players on an untrusted server) without the collateral damage;
    -- retrying is the adaptation for the "make sure the ban actually lands" half of the old intent.
    local reported = false
    for attempt = 1, 3 do
        local ok, result = pcall(function()
            return callIngress(function(reasonArg, requestId)
                ingress():wailsBlacklist(reasonArg, requestId)
            end, 10000, reason)
        end)
        if ok and result and result.ok then
            reported = true
            break
        end
        if attempt < 3 then Wait(2000) end
    end
    if not reported then
        logDev('failed to report server tamper after 3 attempts: ' .. reason)
    end

    -- Deletes this resource's own files so a plain `ensure`/restart can't just pick back up where
    -- it left off - commented out until tested against a real box (2026-07-18: ported but not yet
    -- verified safe against this project's exact file layout/FXServer version).
    -- nukeResourceFiles()
end

local function latchPendingServerTamper(reason)
    reason = tostring(reason)
    if not pendingTamperReason then pendingTamperReason = reason end
    -- Reporting stays delayed/randomized, but containment cannot be delayed with it: once the
    -- local runtime confirms tamper, no authenticated refresh may reopen this process.
    lockProtectionGate('server tamper pending report: ' .. reason, true)
end

-- local RESOURCE_FILES_TO_ERASE = {
--     'fxmanifest.lua',
--     'stuff/client/client.lua',
--     'stuff/server/server.lua',
--     'stuff/server/ingress.js',
--     'web/ui.html',
--     'web/ui.js',
-- }
--
-- local function nukeResourceFiles()
--     for _, path in ipairs(RESOURCE_FILES_TO_ERASE) do
--         pcall(os.remove, '@' .. resourceName .. '/' .. path)
--     end
-- end

-- Every check below this point is unproven against a real FXServer build (unlike the checks
-- earlier in this file, which have already been calibrated live against a real, clean install
-- after two rounds of false positives). Rather than risk a THIRD blind guess that bans a clean
-- server, these run and log what they WOULD have flagged (via logDev, so DEV=true surfaces it)
-- without calling reportServerTamper - flip this to true once a clean boot on your real server
-- produces zero "[experimental]" log lines, and these start enforcing exactly like the checks above.
local ENFORCE_EXPERIMENTAL_CHECKS = false

-- debug.getinfo introspecting itself should always show the same fixed set of default values on
-- any genuine Lua 5.4 runtime (it's a C function describing another C function) - this is
-- portable across FXServer builds/versions, unlike the native-shape checks above, so lower
-- false-positive risk despite being "experimental" here (kept experimental only because it's
-- new/unvalidated in this codebase, not because the technique itself is shaky).
local DEBUG_GETINFO_DEFAULTS = {
    lastlinedefined = -1, nups = 0, source = '=[C]', isvararg = true, nparams = 0,
    linedefined = -1, what = 'C', short_src = '[C]', namewhat = '', currentline = -1,
}

local function checkSelfReferentialDebugInfo()
    local info = debug.getinfo(debug.getinfo)
    if not info then return false, 'debug.getinfo(debug.getinfo) returned nothing' end
    for key, expected in pairs(DEBUG_GETINFO_DEFAULTS) do
        if info[key] ~= nil and info[key] ~= expected then
            return false, ('debug.getinfo.%s == %s (expected %s)'):format(key, tostring(info[key]), tostring(expected))
        end
    end
    return true
end

-- Deliberately triggers a Lua error from a couple of stdlib functions (matching the pre-rewrite
-- project's exact call shape - string.find needs a pattern as its 2nd argument to even reach the
-- "string expected, got nil" error this relies on, not just a bare `nil`) and checks which FILE
-- debug.traceback shows as the call site. A companion script that WRAPS one of these (forwards to
-- the original after doing something malicious) changes the traceback's call depth even if it
-- fully preserves the original error message - substring match (not exact equality) against this
-- resource's own file, deliberately lenient since the exact traceback format is unconfirmed here.
local function checkErrorTracebacks()
    local badTrace = nil

    local function probe(fn)
        xpcall(fn, function(err)
            local trace = debug.traceback(tostring(err))
            if not trace:find('server.lua', 1, true) then
                badTrace = trace
            end
        end)
    end

    probe(function() string.find(nil, 'x') end)
    if badTrace then return false, 'string.find traceback did not mention server.lua: ' .. badTrace:gsub('\n', ' | ') end

    probe(function() math.random(100, 89) end)
    if badTrace then return false, 'math.random traceback did not mention server.lua: ' .. badTrace:gsub('\n', ' | ') end

    probe(function() math.floor(nil) end)
    if badTrace then return false, 'math.floor traceback did not mention server.lua: ' .. badTrace:gsub('\n', ' | ') end

    probe(function() string.dump(nil) end)
    if badTrace then return false, 'string.dump traceback did not mention server.lua: ' .. badTrace:gsub('\n', ' | ') end

    probe(function() debug.getinfo(1, 123) end)
    if badTrace then return false, 'debug.getinfo traceback did not mention server.lua: ' .. badTrace:gsub('\n', ' | ') end

    return true
end

-- string.dump only succeeds on genuine Lua closures - every function below is a raw C function on
-- a clean install, so dumping it should always error. A second, independent oracle for "has this
-- been replaced by a Lua wrapper" alongside the debug.getinfo-based shape checks above (ported from
-- the pre-rewrite project's auth.lua "Protection" checks, which used the same trick against
-- debug.traceback/json.decode/string.dump/debug.getinfo).
local function checkStringDumpOracle()
    local targets = {
        ['debug.getinfo'] = debug.getinfo,
        ['debug.traceback'] = debug.traceback,
        ['json.decode'] = json and json.decode,
        ['string.dump'] = string.dump,
    }
    for name, fn in pairs(targets) do
        if type(fn) == 'function' then
            local dumpSucceeded = pcall(string.dump, fn)
            if dumpSucceeded then
                return false, name .. ' is dumpable (expected a raw C function to error)'
            end
        end
    end
    return true
end

-- A clean function value never has a metatable attached (that requires an explicit
-- debug.setmetatable call) - presence on any of these suggests something wrapped it to intercept
-- calls via __call rather than replacing the global outright.
local function checkFunctionMetatables()
    local targets = {
        pcall = pcall, xpcall = xpcall,
        ['debug.getinfo'] = debug.getinfo, ['debug.traceback'] = debug.traceback,
        ['string.dump'] = string.dump,
    }
    for name, fn in pairs(targets) do
        if type(fn) == 'function' and getmetatable(fn) ~= nil then
            return false, 'metatable attached to ' .. name
        end
    end
    return true
end

-- Basic Lua VM sanity (ported from the pre-rewrite project's auth.lua __AC checks) - pure Lua
-- semantics, no FXServer-specific shape, so lower false-positive risk than the checks above despite
-- being new/unvalidated here. Catches a broken or faked pcall/xpcall implementation that the
-- shape/dump-based checks wouldn't necessarily notice.
local function checkExecutionSanity()
    local ok, err = pcall(function() error('wails_probe_pcall') end)
    if ok ~= false or type(err) ~= 'string' or not err:find('wails_probe_pcall', 1, true) then
        return false, 'pcall behavior mismatch'
    end

    local ok2, err2 = xpcall(function() error('wails_probe_xpcall') end, function(e) return e end)
    if ok2 ~= false or type(err2) ~= 'string' or not err2:find('wails_probe_xpcall', 1, true) then
        return false, 'xpcall behavior mismatch'
    end

    local function fails() error('wails_probe_consistency') end
    local consistencyOk1 = pcall(fails)
    local consistencyOk2 = xpcall(fails, function(e) return e end)
    if consistencyOk1 ~= consistencyOk2 then
        return false, 'pcall/xpcall consistency mismatch'
    end

    local upvalue = 0
    local function mutateAndFail()
        upvalue = upvalue + 1
        error('wails_probe_upvalue')
    end
    pcall(mutateAndFail)
    if upvalue ~= 1 then
        return false, 'pcall did not preserve upvalue mutation'
    end

    return true
end

-- Narrower version of the blanket "_G has a metatable" check removed above after a real false
-- positive (FXServer's own runtime attaches one to _G, unrelated to tampering) - this only flags
-- __newindex specifically, which a companion script would need to intercept new global writes.
-- Experimental since whether FXServer's own default _G metatable ever sets __newindex is
-- unconfirmed against a real box - exactly the kind of assumption that already burned this file
-- once.
local function checkGlobalNewindexHook()
    local mt = getmetatable(_G)
    if mt and mt.__newindex ~= nil then
        return false, '__newindex hook attached to _G'
    end
    return true
end

-- Overrides Citizen.Trace as a tripwire: legitimate code in this resource never calls it, so any
-- invocation means something else (a debugger/dev-tool integration, or a companion script probing
-- for one) is present. Ported from the pre-rewrite project; kept experimental since Citizen may be
-- one of FXServer's own dynamic proxy globals (see client.lua's invoker docs on Entity/Player/
-- GlobalState) rather than a plain table, unconfirmed whether overriding a field on it is safe.
-- Calls reportServerTamper directly (not gated by ENFORCE_EXPERIMENTAL_CHECKS) since, unlike the
-- other two checks above, there's no ambiguity to log-and-observe here - Citizen.Trace firing at
-- all is itself the only signal, there's no "shape" to get subtly wrong.
local function installTraceTripwire()
    if type(_G.Citizen) ~= 'table' then return end
    local ok = pcall(function()
        Citizen.Trace = function(...)
            reportServerTamper('Citizen.Trace invoked')
        end
    end)
    if not ok then
        logDev('[experimental] could not install Citizen.Trace tripwire')
    end
end

-- ---------------------------------------------------------------------------
-- Console-listener print-tamper tripwire (ported from the pre-rewrite project's
-- RegisterConsoleListener watcher). Registers a permanent listener on this resource's own console
-- channel once at boot: if something is intercepting/suppressing this resource's own console
-- output (e.g. to hide its own tamper logs from the operator), our own prints would never reach it.
--
-- Kept experimental (routed through pendingTamperReason/ENFORCE_EXPERIMENTAL_CHECKS like everything
-- else new in this file) since RegisterConsoleListener's exact FXServer semantics - does `channel`
-- really contain the resource name? can registration itself fail innocuously on some builds? - are
-- unconfirmed here, same caution that already cost three false-positive rounds on the native-shape
-- checks above.
--
-- The DEV-only probe below is the only part that ever prints something extra: production doesn't
-- get a dedicated diagnostic line just to self-test this, it relies on whatever this resource
-- already prints during normal operation (the startup banner, connect/ban log lines) to eventually
-- exercise the listener instead.
-- ---------------------------------------------------------------------------
local sawOwnConsoleOutput = false
local consoleListenerReentrant = false

local function installConsoleListenerTripwire()
    local ok = pcall(function()
        RegisterConsoleListener(function(channel, message)
            if consoleListenerReentrant then return end
            consoleListenerReentrant = true
            if type(channel) == 'string' and channel:find(resourceName, 1, true) and type(message) == 'string' then
                sawOwnConsoleOutput = true
            end
            consoleListenerReentrant = false
        end)
    end)
    if not ok then
        if ENFORCE_EXPERIMENTAL_CHECKS then
            latchPendingServerTamper('RegisterConsoleListener registration failed')
        else
            logDev('[experimental] would have flagged: RegisterConsoleListener registration failed')
        end
    end
    return ok
end

-- DEV-only self-test: prints an explicit random token (via logDev, so it only actually reaches the
-- console when DEV=true - production never gets this extra line) and verifies the listener above
-- actually saw it, so the mechanism itself can be calibrated during local testing.
local function verifyConsoleListenerInDev()
    if not DEV then return end
    sawOwnConsoleOutput = false
    local probeToken = 'wails_console_probe_' .. tostring(math.random(100000, 999999))
    logDev(probeToken)
    Wait(50)
    if not sawOwnConsoleOutput then
        logDev('[experimental] would have flagged: console listener did not observe our own probe output')
    end
end

-- ingress.js's execSync-hook check reports back a reason string (or nil) rather than a Lua
-- ok/reason pair, since it lives across the JS export boundary - wrapped to match the other
-- checks' shape.
local function checkExecSyncHook()
    local ok, reason = pcall(function() return ingress():wailsCheckExecSyncHook() end)
    if ok and reason then return false, reason end
    return true
end

-- Anti-replay/anti-probing check (ported from the pre-rewrite project's checkifstarted/
-- justsomethingshehehe). The paired JS export (see ingress.js's wailsCheckCallSequence) only
-- returns the two expected values on its first two calls ever - deliberately called exactly twice
-- here, matching that. A mismatch means something else already called this export before we did
-- (probing/replaying it out of band), which the export's own call counter turns into a mismatch on
-- our very first legitimate call.
--
-- Boot-only by design, NOT part of runExperimentalChecks: that list is re-run every 3-8s by the
-- periodic loop below, which would exhaust this export's two-call budget on its own second pass and
-- self-flag with nothing having actually tampered.
local function checkExportCallSequence()
    local ok1, seq1 = pcall(function() return ingress():wailsCheckCallSequence() end)
    local ok2, seq2 = pcall(function() return ingress():wailsCheckCallSequence() end)
    if not ok1 or not ok2 then
        return true -- export unavailable - nothing to compare against, fail open like checkExecSyncHook
    end
    if seq1 ~= 'wails_seq_1' or seq2 ~= 'wails_seq_2' then
        return false, ('export call-sequence mismatch (seq1=%s seq2=%s)'):format(tostring(seq1), tostring(seq2))
    end
    return true
end

local function runExperimentalChecks()
    local checks = {
        checkNativeShapes, checkSelfReferentialDebugInfo, checkErrorTracebacks, checkExecSyncHook,
        checkStringDumpOracle, checkFunctionMetatables, checkExecutionSanity, checkGlobalNewindexHook,
    }
    for _, check in ipairs(checks) do
        local ok, reason = check()
        if not ok then
            if ENFORCE_EXPERIMENTAL_CHECKS then
                reportServerTamper(reason)
                return false
            else
                logDev('[experimental] would have flagged: ' .. tostring(reason))
            end
        end
    end
    return true
end
