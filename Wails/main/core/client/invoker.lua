-- =============================================================================
-- Wails Anticheat — CLIENT (fused)
-- The order in this file is intentional: invoker → main → webrtc → native-watch. The invoker
-- block MUST run first so it snapshots the natives before anything else in this resource's
-- Lua environment can reassign a global variable.
-- Previously: stuff/client/{invoker,main,webrtc}.lua. [4/4] (native-watch) was added later.
-- =============================================================================

-- `_ENV` is a lexical upvalue, not an ordinary `_G` table member. Capture this fused chunk's
-- actual environment before any other Wails code runs. The dedicated guard below uses only
-- localized FiveM/Lua references, so it can restore this upvalue and report the tamper even after
-- hostile code changed THIS chunk's `_ENV` to nil or to a fake table.
--
-- A separately compiled executor chunk has its own `_ENV` upvalue. Its own `_ENV = nil` does not
-- modify Wails and is intentionally not treated as a Wails compromise; targeting a Wails closure's
-- `_ENV` upvalue is the state this guard protects.
local trustedChunkEnvironment = _ENV

if not LPH_OBFUSCATED then

    -- Luraph v14 exposes each per-function directive as a macro, and it reserves the LPH_ prefix:
    -- shimming a name that is not a real v14 macro is a hard compiler error, so v15's attribute
    -- names (LPH_ATTRIBUTES/VM/PRESET) must never be shimmed here.
    LPH_JIT = function(...) return ... end
    LPH_JIT_MAX = function(...) return ... end
    LPH_JIT_ULTRA = function(...) return ... end
    LPH_NO_VIRTUALIZE = function(...) return ... end
    LPH_NO_UPVALUES = function(f) return(function(...) return f(...) end) end

    LPH_CRASH = function() return print(debug.traceback()) end

end

-- ----------------------------------------------------------------------------
-- [1/3] Native invoker — MUST run first.
--
-- Snapshots every enumerable global FUNCTION *and* every global TABLE (Lua's own string/table/
-- math/os/debug libraries, FiveM/CitizenFX framework tables like Citizen/json, etc.) available at
-- this exact moment into Wails.Native. Required metatable-resolved game natives are captured by
-- explicit name immediately afterwards. The resulting snapshot is frozen: a captured function can't be
-- overwritten, an already-captured table's own members can't be overwritten either (one level
-- deep — matches how these libraries are actually shaped, e.g. string.format), and the
-- Wails.Native slot itself can't be replaced wholesale. Framework/stdlib consumers call through
-- Wails.Native; the curated game-native surface is additionally pinned into raw global slots so
-- existing bare calls resolve to the same captured references and can be restored by the watchdog.
--
-- Capturing tables by *reference* alone (without also freezing their contents) would not be
-- enough: `_G.string = nil` doesn't touch the table object our cache still points to, so a
-- bare reference survives that — but `string.format = function() return "" end` mutates the
-- SAME table object we hold a reference to, so a bare reference alone does NOT survive that.
-- Freezing each captured table's members closes that gap too — but ONLY for a hand-picked
-- allowlist of known-static standard-library tables (string/table/math/os/io/debug/json/utf8/
-- coroutine/package). FiveM has special *dynamic* proxy globals (Entity, Player, GlobalState,
-- LocalPlayer) implemented via metatables for live, on-access state lookups, not static data —
-- deep-freezing one of those would silently replace live behavior with a dead snapshot of
-- whatever pairs() happened to enumerate at this exact tick. Anything not on the allowlist gets
-- a bare reference only (still enough to survive `SomeTable = nil`, just not in-place member
-- mutation of that specific table).
--
-- KNOWN LIMIT — method-call syntax bypasses the string freeze: Lua's `(...):format(...)` and
-- `("x"):upper()` colon-call sugar resolves through the *live* string metatable
-- (`getmetatable("").__index`), NOT through our frozen Wails.Native.string proxy. The frozen
-- `string` entry therefore only protects EXPLICIT `Wails.Native.string.format(...)` calls; any
-- `:format`/`:gsub`/etc. colon-call in the codebase still routes through the real `string` table.
-- The watchdog now restores and latches such member mutations, but an explicit
-- Wails.Native.string.<fn>(s, ...) call remains the immediate, no-race path for security logic.
--
-- WHAT THIS PROTECTS AGAINST: something else running in THIS resource's own Lua environment
-- reassigning a bare global, nil-ing out a whole library table, or mutating a library table's
-- members in place — as long as it happens *after* this block's first tick, and as long as our
-- own code actually calls through Wails.Native instead of the bare global. Every blocked
-- overwrite is ALSO reported to the server as a tamper signal (reportTamper below).
--
-- WHAT THIS DOES NOT PROTECT AGAINST:
-- 1. An external, DLL-injected mod menu hooking the actual native dispatch below the Lua VM.
--    The real mitigation is server-authoritative cross-checking — see the server file's
--    live-state section (readPlayerState via OneSync).
-- 2. Tampering that happens *before* this block's first tick. The guard immediately below
--    reports that to the server so the untrusted session stays isolated and is disconnected.
--    Bootstrap metadata/capability checks are deliberately not permanent-ban evidence: the client
--    cannot distinguish an injector from a Cfx/Luraph runtime contract change at this point.
-- ----------------------------------------------------------------------------

do
    -- Do not use an unchecked live `type` lookup to validate `type` itself. The reviewed executor
    -- payloads replace type/pcall/rawget with nil or no-op functions; the old loop called the
    -- compromised value first and could die with a plain Lua error before emitting the dedicated
    -- bootstrap-tamper event.
    local bootstrapGlobal = _G
    local bootstrapType = type
    local bootstrapPcall = pcall
    local bootstrapXpcall = xpcall
    local bootstrapRawget = rawget
    local bootstrapRawset = rawset
    local bootstrapSetMetatable = setmetatable
    local bootstrapGetMetatable = getmetatable
    local bootstrapPairs = pairs
    local bootstrapNextPrimitive = next
    local bootstrapIpairs = ipairs
    local bootstrapTostring = tostring
    local bootstrapTonumber = tonumber
    local bootstrapError = error
    local bootstrapLoad = load
    local bootstrapTriggerServerEvent = TriggerServerEvent
    local bootstrapStringDump = string and string.dump
    local bootstrapDebugGetInfo = debug and debug.getinfo
    local bootstrapDebugGetHook = debug and debug.gethook
    local bootstrapDebugSetHook = debug and debug.sethook

    local function signalBootstrapCompromise(name)
        -- Calling a non-nil but non-callable replacement will intentionally stop this chunk. When
        -- the genuine bridge still exists, the event is emitted synchronously before the chunk
        -- returns and the server rejects the untrusted session without creating a durable ban.
        if bootstrapTriggerServerEvent ~= nil then
            bootstrapTriggerServerEvent('wails:bootstrapCompromised', name)
            return
        end
        error('[Wails] bootstrap compromised: reporting bridge missing')
    end

    if bootstrapType == nil
        or bootstrapPcall == nil
        or bootstrapXpcall == nil
        or bootstrapRawget == nil
        or bootstrapRawset == nil
        or bootstrapSetMetatable == nil
        or bootstrapGetMetatable == nil
        or bootstrapPairs == nil
        or bootstrapNextPrimitive == nil
        or bootstrapIpairs == nil
        or bootstrapTostring == nil
        or bootstrapTonumber == nil
        or bootstrapError == nil
        or bootstrapLoad == nil
    then
        signalBootstrapCompromise('primitive-bootstrap')
        return
    end

    -- Category checks alone accept the common `local e=function() end; type=e; pcall=e` payload.
    -- Probe the small subset of standard semantics this bootstrap actually relies on before taking
    -- any snapshot. This remains deliberately side-effect free outside a disposable local table.
    local primitiveProbeOk, primitiveProbePassed = bootstrapPcall(function()
        if bootstrapType(nil) ~= 'nil'
            or bootstrapType({}) ~= 'table'
            or bootstrapType(function() end) ~= 'function'
            or bootstrapType('wails') ~= 'string'
        then
            return false
        end

        local probeKey, probeValue = {}, {}
        local probeTable = {}
        bootstrapRawset(probeTable, probeKey, probeValue)
        if bootstrapRawget(probeTable, probeKey) ~= probeValue
            or bootstrapNextPrimitive(probeTable) ~= probeKey
        then
            return false
        end

        local probeMetatable = {}
        if bootstrapSetMetatable(probeTable, probeMetatable) ~= probeTable
            or bootstrapGetMetatable(probeTable) ~= probeMetatable
        then
            return false
        end

        local sawPairs = false
        for key, value in bootstrapPairs(probeTable) do
            if key == probeKey and value == probeValue then sawPairs = true end
        end
        local sawIpairs = false
        for index, value in bootstrapIpairs({ probeValue }) do
            if index == 1 and value == probeValue then sawIpairs = true end
        end
        if not sawPairs or not sawIpairs or bootstrapType(bootstrapTostring(probeValue)) ~= 'string' then
            return false
        end

        local xpcallBodyRan = false
        local xpcallOk, xpcallValue = bootstrapXpcall(function()
            xpcallBodyRan = true
            return probeValue
        end, function() return false end)
        if xpcallOk ~= true or xpcallValue ~= probeValue or not xpcallBodyRan then return false end

        local xpcallErrorOk, xpcallError = bootstrapXpcall(
            function() bootstrapError('wails-probe', 0) end,
            function(err) return err end
        )
        if xpcallErrorOk ~= false
            or bootstrapType(xpcallError) ~= 'string'
            or not string.find(xpcallError, 'wails-probe', 1, true)
        then
            return false
        end

        if bootstrapTonumber('17') ~= 17 then return false end
        local loaded = bootstrapLoad('return 17', 'wails-bootstrap-probe', 't', {})
        if bootstrapType(loaded) ~= 'function' then return false end
        local loadedOk, loadedValue = bootstrapPcall(loaded)
        return loadedOk == true and loadedValue == 17
    end)
    if primitiveProbeOk ~= true or primitiveProbePassed ~= true then
        signalBootstrapCompromise('primitive-semantics')
        return
    end

    local requiredPrimitives = {
        'setmetatable', 'pairs', 'next', 'rawget', 'rawset', 'type', 'tostring', 'ipairs',
        'pcall', 'xpcall', 'tonumber', 'error', 'load', 'getmetatable',
        'TriggerServerEvent', 'RegisterNetEvent', 'AddEventHandler', 'RemoveEventHandler',
        'RegisterNUICallback', 'SendNUIMessage', 'CreateThread', 'Wait',
    }
    for i = 1, #requiredPrimitives do
        local name = requiredPrimitives[i]
        if bootstrapType(bootstrapRawget(bootstrapGlobal, name)) ~= 'function' then
            -- If TriggerServerEvent itself is the broken primitive we can't report it; fail loud.
            signalBootstrapCompromise(name)
            return
        end
    end
    local requiredTables = {
        'string', 'table', 'math', 'debug', 'json', 'coroutine', 'Citizen',
    }
    for i = 1, #requiredTables do
        local name = requiredTables[i]
        if bootstrapType(bootstrapRawget(bootstrapGlobal, name)) ~= 'table' then
            signalBootstrapCompromise(name)
            return
        end
    end

    -- A table can survive while the one member Wails needs has already been replaced with a no-op
    -- (`debug.getinfo = function() end`, `json.decode = function() end`, ...). Validate the small,
    -- security-critical table surface now, before it is captured as the trusted baseline.
    -- Returns nil on success, or a short tag naming the exact failed condition on failure - the
    -- original all-or-nothing boolean collapsed every one of these into the single reason
    -- "library-semantics", which made a real Luraph-build false-positive (2026-07-25, string.dump
    -- turned out to still be one guess among several possible causes, see below) undiagnosable from
    -- the incident record alone. The tag flows through signalBootstrapCompromise to the existing
    -- wails:bootstrapCompromised rejection path, where it is bounded for diagnostics but can never
    -- create a durable ban. This adds no new exposure; it only makes the already-sent rejection
    -- reason actionable.
    local libraryProbeOk, libraryProbeFailure = bootstrapPcall(function()
        if string.sub('Wails', 1, 1) ~= 'W' then return 'string.sub' end
        if string.byte('A') ~= 65 then return 'string.byte' end
        if string.char(65) ~= 'A' then return 'string.char' end
        if string.format('%s', 'Wails') ~= 'Wails' then return 'string.format' end
        if string.find('Wails', 'ai', 1, true) ~= 2 then return 'string.find' end
        if string.lower('WAILS') ~= 'wails' then return 'string.lower' end
        if string.match('Wails', '^W') ~= 'W' then return 'string.match' end
        if string.gsub('Wails', 'W', 'V') ~= 'Vails' then return 'string.gsub' end
        if table.concat({ 'W', 'ails' }) ~= 'Wails' then return 'table.concat' end
        if math.floor(1.5) ~= 1 then return 'math.floor' end
        if math.min(4, 2) ~= 2 then return 'math.min' end
        if math.abs(-3) ~= 3 then return 'math.abs' end
        if bootstrapType(coroutine.running) ~= 'function' then return 'coroutine.running' end
        if bootstrapType(coroutine.status) ~= 'function' then return 'coroutine.status' end
        local runningThread = coroutine.running()
        if runningThread == nil or coroutine.status(runningThread) ~= 'running' then
            return 'coroutine.semantics'
        end
        if bootstrapType(json.decode('{"wails":true}')) ~= 'table' then return 'json.decode' end
        if bootstrapType(Citizen.InvokeNative) ~= 'function' then return 'Citizen.InvokeNative' end
        if bootstrapType(Citizen.InvokeNative2) ~= 'function' then return 'Citizen.InvokeNative2' end
        if bootstrapType(Citizen.GetNative) ~= 'function' then return 'Citizen.GetNative' end
        if bootstrapType(Citizen.LoadNative) ~= 'function' then return 'Citizen.LoadNative' end
        if bootstrapType(Citizen.CreateThread) ~= 'function' then return 'Citizen.CreateThread' end
        if bootstrapType(Citizen.Wait) ~= 'function' then return 'Citizen.Wait' end
        if bootstrapRawget(bootstrapGlobal, 'CreateThread') ~= Citizen.CreateThread then return 'CreateThread.alias' end
        if bootstrapRawget(bootstrapGlobal, 'Wait') ~= Citizen.Wait then return 'Wait.alias' end
        if bootstrapType(Citizen.SetEventRoutine) ~= 'function' then return 'Citizen.SetEventRoutine' end
        if bootstrapType(Citizen.SetBoundaryRoutine) ~= 'function' then return 'Citizen.SetBoundaryRoutine' end

        local listProbe = { 'W' }
        table.insert(listProbe, 'ails')
        if table.remove(listProbe, 1) ~= 'W' or listProbe[1] ~= 'ails' then return 'table.insert-remove' end
        local packed = table.pack('W', 'ails')
        if packed.n ~= 2 or table.unpack(packed, 1, packed.n) ~= 'W' then return 'table.pack-unpack' end
        local sortable = { 2, 1 }
        table.sort(sortable)
        if sortable[1] ~= 1 or sortable[2] ~= 2 then return 'table.sort' end

        -- Root cause of the real-build false-ban, confirmed 2026-07-25 via the per-condition tag
        -- above (reason came back exactly "library-semantics:debug.getupvalue"): Luraph virtualizes
        -- every closure in this block by default. A virtualized debugProbe is, at the real Lua VM
        -- level, Luraph's own generic interpreter-dispatch closure - its real upvalues are Luraph's
        -- bytecode/constant tables, not this file's local `captured`. debug.getupvalue was therefore
        -- correctly reporting the truth about a virtualized closure; the check just wasn't testing
        -- what it thought it was testing. The VM(NONE) attribute keeps this one closure's real compiled
        -- form literal even under Luraph (same technique already used for chunkEnvironmentGuard
        -- further below, for the identical reason: debug-introspection semantics need a genuine,
        -- unvirtualized closure to mean anything). This is not a weaker check - debugProbe is
        -- disposable/local-only and never does anything security-relevant itself, so exempting it
        -- from virtualization costs nothing while making the introspection primitives it tests
        -- (debug.getupvalue/debug.getinfo) mean what they're supposed to mean again.
        -- The probe and the value it captures MUST live in the same non-virtualized scope. When
        -- `captured` was a local of this (virtualized) enclosing function, the non-virtualized
        -- probe captured it across the VM boundary, Luraph marshalled it, and the identity no
        -- longer matched - rejecting every joiner with exactly the "debug.getupvalue" fault this
        -- check is supposed to raise only for a genuine runtime defect. Attributes are inherited,
        -- so the inner closure needs no marker of its own.
        -- Cells are located by VALUE, never by index: Luraph strips upvalue names, and on an
        -- unobfuscated build the LPH_NO_VIRTUALIZE call is a real global read that adds an _ENV cell.
        local debugProbeOk, debugProbeFault = (LPH_NO_VIRTUALIZE(function()
            local captured = {}
            local debugProbe = function() return captured end
            local capturedFound = false
            for probeIndex = 1, 8 do
                local upvalueName, upvalueValue = debug.getupvalue(debugProbe, probeIndex)
                if upvalueName == nil then break end
                if bootstrapType(upvalueName) ~= 'string' then return false, 'debug.getupvalue' end
                if upvalueValue == captured then capturedFound = true end
            end
            if not capturedFound then return false, 'debug.getupvalue' end
            local debugInfo = debug.getinfo(debugProbe, 'S')
            if bootstrapType(debugInfo) ~= 'table' then
                return false, 'debug.getinfo:not-table:' .. bootstrapType(debugInfo)
            end
            if bootstrapType(debugInfo.short_src) ~= 'string' or debugInfo.what ~= 'Lua' then
                return false, 'debug.getinfo:what=' .. bootstrapTostring(debugInfo.what)
            end
            return true
        end))()
        if not debugProbeOk then
            return debugProbeFault
        end

        -- `string.dump` is an independent provenance primitive: it produces a binary chunk for a
        -- normal Lua closure, but refuses every real C/runtime closure. Check that behavior on a
        -- known local closure now so the provenance pass below does not blindly trust a hostile
        -- replacement of string.dump either.
        --
        -- Luraph disables string.dump's FUNCTIONAL behavior in a real obfuscated build - preventing
        -- bytecode extraction of its own protected chunk is the whole point of the tool - so requiring
        -- a successful dump unconditionally false-positived every join on a real Luraph build
        -- (bootstrap-compromise ban, reason "library-semantics", first confirmed 2026-07-25). A first
        -- fix (accept dump failing as long as debug.getinfo still reports string.dump's own identity
        -- as a genuine C function) did NOT resolve it on a second real-build test - meaning the actual
        -- failure is either this dump-identity check ALSO failing under this Luraph build (e.g. if it
        -- nils string.dump out entirely instead of leaving a C function that merely errors on call,
        -- debug.getinfo(nil, 'S') fails too), or a different condition in this same probe entirely.
        -- Rather than guess a third time, this whole function now reports exactly which condition
        -- failed instead of collapsing everything into one opaque "library-semantics" tag - see the
        -- comment on libraryProbeOk above.
        --
        -- That is NOT a reason to skip this check under LPH_OBFUSCATED: that global is unconditionally
        -- true in every real deployment, so trusting it blindly would remove this entire layer for
        -- 100% of production traffic - exactly where it matters most, and exactly the "just disable
        -- the check" shortcut that reopens the hole this file exists to close.
        -- Same VM(NONE) reasoning as debugProbe above, applied preemptively: string.dump
        -- extracts a closure's actual compiled bytecode, so if THIS closure were left virtualized,
        -- a successful dump would capture Luraph's interpreter dispatch bytecode instead of a
        -- normal compiled closure - an unrelated, second way for this self-test to misfire under a
        -- real Luraph build that hasn't been observed yet (the getupvalue failure above returned
        -- before ever reaching this code), but there is no reason to wait for a third failed report
        -- to apply a fix that is already known-correct.
        local dumpOk, dumped = bootstrapPcall(string.dump, LPH_NO_VIRTUALIZE(function() return true end), true)
        if dumpOk == true then
            if bootstrapType(dumped) == 'string' and string.byte(dumped, 1) == 27 then return nil end
            return 'string.dump-header'
        end
        local dumpInfoOk, dumpInfo = bootstrapPcall(debug.getinfo, string.dump, 'S')
        if dumpInfoOk == true and bootstrapType(dumpInfo) == 'table' and dumpInfo.what == 'C'
            and (dumpInfo.source == '=[C]' or dumpInfo.source == '[C]') and dumpInfo.short_src == '[C]'
        then
            return nil
        end
        return 'string.dump-identity:' .. bootstrapType(string.dump)
    end)
    if libraryProbeOk ~= true then
        signalBootstrapCompromise('library-semantics:pcall-error:' .. tostring(libraryProbeFailure))
        return
    end
    if libraryProbeFailure ~= nil then
        signalBootstrapCompromise('library-semantics:' .. tostring(libraryProbeFailure))
        return
    end

    -- A pre-bootstrap executor can replace a core primitive with a Lua closure that faithfully
    -- forwards ordinary calls and only filters Wails later (for example a debug wrapper).
    -- Category and behavior probes alone cannot distinguish that closure from the original. For
    -- the Lua standard-library primitives below, however, the origin is
    -- deterministic: they must be non-dumpable C/runtime closures and debug.getinfo must describe
    -- them as C code. This is deliberately limited to Lua's own stable primitives, not FiveM game
    -- natives: Cfx can implement public bridges differently across artifacts, so asserting a C
    -- source for those would create a false-ban risk without adding a real trust boundary.
    --
    -- This is an admission check, not the only defense. A hostile native/engine hook could forge
    -- both introspection primitives before this chunk starts; pure Lua cannot prove authenticity
    -- against that threat. The later protected-native stack/file validation and server-authoritative
    -- state checks remain the independent layers for it.
    local function isTrustedRuntimePrimitive(fn)
        if bootstrapType(fn) ~= 'function' then return false end

        local dumpOk = bootstrapPcall(bootstrapStringDump, fn, true)
        if dumpOk == true then return false end

        local infoOk, info = bootstrapPcall(bootstrapDebugGetInfo, fn, 'S')
        if infoOk ~= true or bootstrapType(info) ~= 'table' then return false end
        return info.what == 'C' and (info.source == '=[C]' or info.source == '[C]') and
            info.short_src == '[C]'
    end

    local provenancePrimitives = {
        { 'type', bootstrapType },
        { 'pcall', bootstrapPcall },
        { 'xpcall', bootstrapXpcall },
        { 'tonumber', bootstrapTonumber },
        { 'error', bootstrapError },
        { 'load', bootstrapLoad },
        { 'rawget', bootstrapRawget },
        { 'rawset', bootstrapRawset },
        { 'setmetatable', bootstrapSetMetatable },
        { 'getmetatable', bootstrapGetMetatable },
        { 'pairs', bootstrapPairs },
        { 'next', bootstrapNextPrimitive },
        { 'ipairs', bootstrapIpairs },
        { 'tostring', bootstrapTostring },
        { 'string.byte', string.byte },
        { 'string.char', string.char },
        { 'string.sub', string.sub },
        { 'string.format', string.format },
        { 'string.find', string.find },
        { 'string.lower', string.lower },
        { 'string.match', string.match },
        { 'string.gsub', string.gsub },
        { 'string.dump', bootstrapStringDump },
        { 'table.concat', table.concat },
        { 'table.insert', table.insert },
        { 'table.remove', table.remove },
        { 'table.pack', table.pack },
        { 'table.unpack', table.unpack },
        { 'table.sort', table.sort },
        { 'math.random', math.random },
        { 'math.floor', math.floor },
        { 'math.min', math.min },
        { 'math.max', math.max },
        { 'math.abs', math.abs },
        { 'math.sin', math.sin },
        { 'math.cos', math.cos },
        { 'math.sqrt', math.sqrt },
        { 'coroutine.running', coroutine.running },
        { 'coroutine.status', coroutine.status },
        { 'json.encode', json.encode },
        { 'json.decode', json.decode },
        { 'Citizen.CreateThread', Citizen.CreateThread },
        { 'Citizen.Wait', Citizen.Wait },
        { 'debug.getinfo', bootstrapDebugGetInfo },
        { 'debug.getupvalue', debug.getupvalue },
    }
    for i = 1, #provenancePrimitives do
        local primitive = provenancePrimitives[i]
        if not isTrustedRuntimePrimitive(primitive[2]) then
            signalBootstrapCompromise('primitive-provenance:' .. primitive[1])
            return
        end
    end

    -- Keep artifact-specific native dispatch helpers out of this admission set. The previous
    -- aggregate rollout mixed those helpers with ordinary Lua/Cfx runtime primitives and therefore
    -- could not identify the one incompatible slot after a clean live join failed. The entries now
    -- admitted above are deliberately narrower and individually named: Lua's opened base/table/
    -- math/coroutine libraries, Cfx's rapidjson library, and CreateThread/Wait, which current Cfx
    -- registers directly in g_citizenLib as Lua C functions. These higher-order/identity primitives
    -- receive private Wails closures or gate every protected native, so accepting a behaviorally
    -- correct preboot Lua forwarder would expose the entire session. InvokeNative/GetNative/
    -- LoadNative remain outside this generic C-closure contract and retain their specialized fences.

    -- Cfx intentionally opens a restricted debug library (`lua_fx_opendebug`), not Lua's full
    -- stock debug library. Current stock clients expose getinfo/getmetatable/getupvalue/
    -- setmetatable/traceback, but not setupvalue/gethook/sethook. Absence of those three members is
    -- therefore the expected clean-client capability shape, not evidence of preboot tampering.
    --
    -- A runtime that exposes BOTH hook primitives gets the stronger hook fence below. A partial or
    -- malformed pair is still rejected fail-closed because it cannot be checked safely, but the
    -- server treats every bootstrap rejection as reconnect-only rather than a permanent ban.
    --
    -- A hook installed on this resource's main bootstrap coroutine runs before any of the
    -- long-lived watchdog threads exist. It can observe each subsequently-created private closure,
    -- recover its upvalues and selectively rewrite event/report state before the per-thread
    -- clearCurrentDebugHook() calls ever get a turn. Checking only inside those child threads was
    -- therefore too late. Clear the genuine current-thread hook first, verify the clear, report the
    -- preboot compromise synchronously, and abort this chunk so no private session/key material is
    -- initialized under an already-observed execution context.
    local bootstrapGetHookType = bootstrapType(bootstrapDebugGetHook)
    local bootstrapSetHookType = bootstrapType(bootstrapDebugSetHook)
    if bootstrapGetHookType == 'nil' and bootstrapSetHookType == 'nil' then
        -- Expected stock-Cfx capability shape.
    elseif bootstrapGetHookType ~= 'function' or bootstrapSetHookType ~= 'function' then
        signalBootstrapCompromise('bootstrap-debug-hook-api')
        return
    else
        local hookProbeOk, preexistingHook = bootstrapPcall(bootstrapDebugGetHook)
        if hookProbeOk ~= true then
            signalBootstrapCompromise('bootstrap-debug-hook-probe')
            return
        end
        if preexistingHook ~= nil then
            local hookClearOk = bootstrapPcall(bootstrapDebugSetHook)
            local hookVerifyOk, remainingHook = bootstrapPcall(bootstrapDebugGetHook)
            signalBootstrapCompromise(
                hookClearOk == true and hookVerifyOk == true and remainingHook == nil
                    and 'preexisting-debug-hook'
                    or 'preexisting-debug-hook-clear-failed'
            )
            return
        end
    end

    -- Most GTA named natives are resolved through `_G`'s lazy __index loader. Trusting whatever
    -- preboot code placed there made every protectedDynamicFunctions baseline attacker-selected,
    -- including the raw event/NUI bridges used later. This closure is genuine Lua (so it cannot use
    -- the non-dumpable-C primitive rule), but Cfx's loader has a stable runtime-owned source and
    -- closes directly over the already-proven rawget/rawset/type/load/Citizen.LoadNative roots.
    -- Validate those identities before resolving a single named native, then carry this exact
    -- admitted closure forward instead of re-reading the mutable metatable slot.
    local nativeLoaderReady = false
    local globalMetatableOk, globalMetatable = bootstrapPcall(debug.getmetatable, bootstrapGlobal)
    local lazyNativeIndex = globalMetatableOk
        and bootstrapType(globalMetatable) == 'table'
        and bootstrapRawget(globalMetatable, '__index')
        or nil
    if bootstrapType(lazyNativeIndex) == 'function' then
        local sourceOk, sourceInfo = bootstrapPcall(bootstrapDebugGetInfo, lazyNativeIndex, 'S')
        local source = sourceOk and bootstrapType(sourceInfo) == 'table' and sourceInfo.source or nil
        if bootstrapType(source) == 'string' then
            source = string.gsub(source, '^@', '')
            source = string.gsub(source, '\\', '/')
        end

        local expectedLoaderUpvalues = {
            rg = true,
            rs = true,
            type = true,
            load = true,
            _ln = true,
            nilCache = true,
            nativeEnv = true,
        }
        local loaderUpvalues = {}
        local loaderUpvaluesUnique = true
        local loaderUpvaluesExact = true
        local loaderUpvalueCount = 0
        for i = 1, 32 do
            local name, value = debug.getupvalue(lazyNativeIndex, i)
            if not name then break end
            if loaderUpvalues[name] ~= nil then loaderUpvaluesUnique = false end
            if expectedLoaderUpvalues[name] ~= true then loaderUpvaluesExact = false end
            loaderUpvalueCount = loaderUpvalueCount + 1
            loaderUpvalues[name] = value
        end
        nativeLoaderReady = source == 'citizen:/scripting/lua/natives_loader.lua'
            and loaderUpvaluesUnique
            and loaderUpvaluesExact
            and loaderUpvalueCount == 7
            and loaderUpvalues.rg == bootstrapRawget
            and loaderUpvalues.rs == bootstrapRawset
            and loaderUpvalues.type == bootstrapType
            and loaderUpvalues.load == bootstrapLoad
            and loaderUpvalues._ln == Citizen.LoadNative
            and bootstrapType(loaderUpvalues.nilCache) == 'table'
            and bootstrapType(loaderUpvalues.nativeEnv) == 'table'
    end
    if not nativeLoaderReady then
        signalBootstrapCompromise('lazy-native-loader-provenance')
        return
    end
end

-- Keep the actual global table itself in a local upvalue. Replacing the public `_G` slot later
-- must not hide a TriggerServerEvent overwrite from the watchdog below.
local globalEnvironment = _G
local bootstrapNext = next
-- VERSION is normally absent, but reviewed injectors use it as a durable alias back to the real
-- global table before destroying the remaining slots. Preserve its boot value (including nil) so
-- creating or replacing that alias is observable even though it was not enumerable in the snapshot.
local trustedVersionGlobal = rawget(globalEnvironment, 'VERSION')

-- Never inherit an attacker-precreated Wails table. A protected hostile metatable on an existing
-- table makes ordinary setmetatable() fail before any watchdog can start; a hostile __newindex can
-- also swallow every API slot installed below. This resource owns the name, but no other client
-- chunk needs the implementation object: all user detections intentionally live in this fused
-- chunk and therefore resolve the lexical local below. Keep `_G.Wails` empty so injected sibling
-- code cannot rawset a private API/native proxy for one scheduler slice and win a TOCTOU race.
local preexistingWailsValue = rawget(globalEnvironment, 'Wails')
local Wails = {}
rawset(globalEnvironment, 'Wails', nil)

-- Forward declaration so freezeTable's __newindex (created before the snapshot runs) can close
-- over the tamper reporter that is only wired up *after* the snapshot captured a trusted
-- TriggerServerEvent reference.
local reportTamper
local frozenTableBackings = {}
local frozenTableBaselines = {}
local frozenTableProxies = {}
local frozenTableMetatables = {}
local frozenTableMetatableFields = {}

-- Lua's pairs() protocol returns iterator, state, initial-key. Returning a private backing table as
-- the state hands that table straight to the caller (`local _, backing = pairs(proxy)`). Always
-- enumerate a disposable copy instead: callers may mutate the returned state, but never the
-- security-critical source.
local function readonlyPairs(source)
    local copy = {}
    for key, value in bootstrapNext, source do copy[key] = value end
    return bootstrapNext, copy, nil
end

-- These host-level primitives are kept for Wails' private implementation but are deliberately not
-- published through the convenience Wails.Native view. Exposing them there would give injected Lua
-- a second route around the guarded public event/NUI APIs after those globals had been wrapped.
local PRIVATE_NATIVE_KEYS = {
    -- Trust-boundary APIs: Wails uses private capability-wrapped locals instead.
    TriggerServerEvent = true,
    TriggerLatentServerEvent = true,
    TriggerEvent = true,
    RegisterNetEvent = true,
    AddEventHandler = true,
    RegisterNUICallback = true,
    RemoveEventHandler = true,
    SendNUIMessage = true,
    RegisterNuiCallbackType = true,
    SendNuiMessage = true,
    CancelEvent = true,
    TriggerEventInternal = true,
    TriggerServerEventInternal = true,
    TriggerLatentServerEventInternal = true,
    RegisterResourceAsEventHandler = true,

    -- Raw runtime/introspection/loader surfaces are useful internally, but publishing them through
    -- Wails.Native gives injected Lua a cleaner post-boot foothold than the guarded globals do.
    Citizen = true,
    debug = true,
    io = true,
    os = true,
    package = true,
    coroutine = true,
    rawget = true,
    rawset = true,
    setmetatable = true,
    getmetatable = true,
    collectgarbage = true,
    require = true,
    module = true,
    dofile = true,
    load = true,
    loadfile = true,
    loadstring = true,
    dostring = true,
    getregistry = true,
    newproxy = true,
    DuplicateFunctionReference = true,
    DeleteFunctionReference = true,
    CreateThreadOld = true,

    -- Destructive/control natives are needed only by Wails' private call-gate (if at all),
    -- never by user-authored detections through the public Wails.Native proxy. Keeping these
    -- out of the proxy closes a same-environment executor's direct write/delete foothold.
    QuitGame = true,
    ToggleUsePickupsForPlayer = true,
    DisableVehicleWeapon = true,
    SetEntityAsMissionEntity = true,
    DeleteVehicle = true,
    DeleteObject = true,
    DeletePed = true,
    RemoveWeaponFromPed = true,
    DeleteEntity = true,
    DetachEntity = true,
    SetWeaponDamageModifier = true,
    ClearPedLastWeaponDamage = true,
    ClearEntityLastWeaponDamage = true,

    -- Resource KVP is used only by Wails' private device-identifier bootstrap. Publishing either
    -- the reader or any writer/delete/enumerator lets same-context code rotate or harvest that
    -- identifier without touching a watched slot.
    GetResourceKvpString = true,
    GetResourceKvpInt = true,
    GetResourceKvpFloat = true,
    SetResourceKvp = true,
    SetResourceKvpNoSync = true,
    SetResourceKvpInt = true,
    SetResourceKvpIntNoSync = true,
    SetResourceKvpFloat = true,
    SetResourceKvpFloatNoSync = true,
    DeleteResourceKvp = true,
    StartFindKvp = true,
    FindKvp = true,
    EndFindKvp = true,
}

-- Cfx's MsgPack function-reference extension performs these two lookups through this resource's
-- live `_G` whenever it decodes a callback and later releases it during garbage collection. They
-- are named native stubs, so pairs(_G) does not see them until the first lookup. Sealing the lazy
-- loader before resolving them made DuplicateFunctionReference nil during ordinary event decoding;
-- denying them after resolution would likewise corrupt Cfx's reference counts.
--
-- Keep the exact admitted Cfx identities live and watchdog-protected, but exclude both helpers from
-- the public Wails.Native proxy above. A forwarding wrapper would be weaker because its original
-- function becomes an extractable upvalue; these narrow ref-count operations expose no Wails token
-- or transport capability themselves. The sealing loop uses an explicit two-name comparison
-- instead of another top-level table because this fused Lua chunk is already at Lua's 200-local
-- compilation ceiling.

local function readonlyPublicNativePairs(source)
    local copy = {}
    for key, value in bootstrapNext, source do copy[key] = value end
    return bootstrapNext, copy, nil
end

local function freezeTable(name, source)
    local backing = {}
    local baseline = {}
    for k, v in pairs(source) do
        backing[k] = v
        baseline[k] = v
    end
    local proxyMetatable = {
        __index = backing,
        __newindex = function() end,
        __metatable = false,
        __pairs = function() return readonlyPairs(backing) end,
    }
    local proxy = setmetatable({}, proxyMetatable)
    frozenTableBackings[name] = backing
    frozenTableBaselines[name] = baseline
    frozenTableProxies[name] = proxy
    frozenTableMetatables[name] = proxyMetatable
    frozenTableMetatableFields[name] = {
        __index = proxyMetatable.__index,
        __newindex = proxyMetatable.__newindex,
        __metatable = proxyMetatable.__metatable,
        __pairs = proxyMetatable.__pairs,
    }
    return proxy
end

local DEEP_FREEZE_TABLE_NAMES = { 'string', 'table', 'math', 'os', 'io', 'debug', 'json', 'utf8', 'coroutine', 'package' }
local DEEP_FREEZE_TABLES = {
    string = true, table = true, math = true, os = true, io = true, debug = true,
    json = true, utf8 = true, coroutine = true, package = true,
}

local nativeSnapshot = {}
local originalTableIdentities = {}
for name, value in pairs(_G) do
    local kind = type(value)
    if name ~= 'Wails' and name ~= '_G' then
        if kind == 'function' then
            nativeSnapshot[name] = value
        elseif kind == 'table' then
            -- The frozen entry is a NEW proxy table. Keep the real global identity separately:
            -- comparing _G.json against nativeSnapshot.json would compare the legitimate original
            -- table with our own proxy and therefore false-positive on every client after 1 second.
            originalTableIdentities[name] = value
            nativeSnapshot[name] = DEEP_FREEZE_TABLES[name] and freezeTable(name, value) or value
        end
    end
end

-- FiveM resolves GTA natives lazily through the environment's __index, so pairs(_G) never sees
-- most of them. Resolve and pin only the security/telemetry surface Wails actually needs plus the
-- concrete shadow targets from the reviewed executor payloads. A name is protected only when this
-- real client build resolved it to a function at boot; unavailable/renamed natives are skipped.
local PROTECTED_DYNAMIC_FUNCTION_NAMES = {
    'GetGameTimer', 'GetFrameTime', 'GetCurrentResourceName', 'PlayerPedId', 'PlayerId', 'GetPlayerPed', 'QuitGame',
    'TriggerEventInternal', 'TriggerServerEventInternal', 'TriggerLatentServerEventInternal',
    'RegisterResourceAsEventHandler', 'RegisterNuiCallbackType', 'SendNuiMessage',
    'DuplicateFunctionReference', 'DeleteFunctionReference',
    'GetVehiclePedIsIn', 'NetworkGetEntityOwner', 'GetEntityModel', 'GetResourceState',
    'ClearPedTasksImmediately',
    'GetVehicleCauseOfDestruction', 'SetWeaponDamageModifier',
    'SetRandomEventFlag', 'DisableVehicleDistantlights', 'SetPedPopulationBudget',
    'SetVehiclePopulationBudget', 'EnableDispatchService', 'SetRandomBoats',
    'SetGarbageTrucks', 'SetRandomTrains', 'SetCreateRandomCops',
    'SetCreateRandomCopsOnScenarios', 'SetCreateRandomCopsNotOnScenarios',
    'SetDispatchCopsForPlayer', 'DistantCopCarSirens',
    'GetInvokingResource', 'GetResourceMetadata', 'LoadResourceFile', 'GetNumResourceMetadata',
    'ToggleUsePickupsForPlayer',
    'GetGameplayCamRot', 'GetGameplayCamCoord', 'IsControlPressed',
    'IsPedArmed', 'IsPedJumping', 'IsPedDoingBeastJump',
    'NetworkIsInSpectatorMode', 'HasPedGotWeapon', 'GetVehicleNumberPlateText', 'GetWeaponDamageType',
    'GetIsTaskActive', 'IsEntityPlayingAnim', 'GetPedConfigFlag', 'DoesVehicleHaveWeapons',
    'DisableVehicleWeapon', 'GetEntityVelocity', 'GetEntityCoords', 'CancelEvent',
    'SetEntityAsMissionEntity', 'DeleteVehicle', 'IsPedStill', 'DeleteObject', 'DeletePed',
    'DoesEntityExist', 'NetworkGetFirstEntityOwner', 'GetEntityCanBeDamaged', 'GetPlayerInvincible',
    'GetPlayerInvincible_2', 'GetEntityProofs', 'GetUsingnightvision', 'GetEntityHeightAboveGround',
    'GetSelectedPedWeapon', 'RemoveWeaponFromPed', 'GetWeaponDamage', 'HasEntityClearLosToEntity',
    'GetWeaponComponentHudStats', 'GetWeaponComponentDamageModifier',
    'GetWeaponComponentAccuracyModifier', 'GetWeaponComponentRangeDamageModifier',
    'GetWeaponComponentRangeModifier', 'GetWeaponDamageModifier',
    'GetPlayerWeaponDamageModifier', 'GetPlayerWeaponDefenseModifier',
    'GetPlayerWeaponDefenseModifier_2', 'GetPlayerMeleeWeaponDefenseModifier',
    'GetPlayerMeleeWeaponDamageModifier', 'HasEntityBeenDamagedByWeapon',
    'GetTimeOfLastPedWeaponDamage', 'ClearPedLastWeaponDamage', 'ClearEntityLastWeaponDamage',
    'GetEntitySpeed', 'GetAmmoInPedWeapon', 'IsPedInAnyVehicle', 'GetEntityHealth', 'GetPedArmour',
    'GetEntityMatrix', 'GetFinalRenderedCamCoord', 'GetFollowPedCamViewMode',
    'GetEntityCollisionDisabled',
    'GetRenderingCam', 'IsCinematicCamRendering', 'IsCinematicIdleCamRendering',
    'IsPlayerSwitchInProgress', 'IsCutscenePlaying', 'IsPlayerCamControlDisabled', 'IsPauseMenuActive',
    'IsEntityVisible', 'IsEntityVisibleToScript', 'GetEntityAlpha', 'GetUsingnightvision',
    'GetUsingseethrough', 'GetEntityMaxHealth', 'GetPlayerSprintStaminaRemaining',
    'GetEntityProofs', 'IsEntityPositionFrozen', 'GetPedInVehicleSeat',
    'GetVehicleTopSpeedModifier', 'GetVehicleCheatPowerIncrease', 'GetVehicleGravityAmount',
    'GetCurrentPedWeapon', 'GetBestPedWeapon', 'GetWeaponObjectFromPed',
    'GetWeaponRecoilShakeAmplitude', 'GetAmmoInClip', 'GetMaxAmmo',
    'GetEntityPlayerIsFreeAimingAt', 'NetworkGetPlayerIndexFromPed', 'IsEntityAPed',
    'IsPedAPlayer', 'IsPlayerFreeAiming', 'GetPedLastWeaponImpactCoord', 'IsBulletInArea',
    'GetVehicleEngineHealth', 'GetVehicleFuelLevel', 'IsVehicleParachuteActive',
    'IsScreenFadedOut', 'IsScreenFadingIn',
    'GetVehicleTyresCanBurst', 'GetVehicleCustomPrimaryColour', 'ClearPedTasks',
    'GetWeapontypeGroup', 'GetDisabledControlNormal', 'GetGameplayCamRelativeHeading',
    'GetGameplayCamFov', 'GetCollisionNormalOfLastHitForEntity', 'IsUsingKeyboard',
    'IsGameplayCamShaking', 'IsPedInCover', 'GetModelDimensions', 'HasModelLoaded',
    'RequestModel', 'HasStreamedTextureDictLoaded', 'SetStreamedTextureDictAsNoLongerNeeded',
    'UpdateOnscreenKeyboard', 'GetNumResources', 'GetResourceByFindIndex',
    'GetPlayerServerId', 'GetHashKey', 'GetGamePool', 'GetEntityAttachedTo', 'GetEntityScript',
    'GetEntityPopulationType', 'GetEntityType', 'DetachEntity', 'DeleteEntity',
    'IsVehiclePreviouslyOwnedByPlayer', 'IsEntityUpsidedown',
    'GetPedType', 'GetGroundZFor_3dCoord', 'NetworkGetTalkerProximity', 'MumbleGetTalkerProximity',
    'GetEntityBoneIndexByName', 'GetWorldPositionOfEntityBone', 'GetPedBoneCoords',
    'GetScreenCoordFromWorldCoord', 'GetCamActiveViewModeContext', 'GetFinalRenderedCamRot',
    'GetPedMovementClipset', 'GetVehicleClass', 'IsFollowPedCamActive', 'IsCamInterpolating',
    'IsCinematicCamInputActive', 'IsPlayerFreeForAmbientTask', 'IsPedJumpingOutOfVehicle',
    'IsEntityOnScreen', 'IsEntityOccluded', 'IsVehicleStopped', 'IsVehicleOnAllWheels',
    'GetVehiclePedIsEntering', 'GetPedParachuteState', 'IsEntityAttached', 'GetClosestVehicle',
    'GetSeatPedIsTryingToEnter',
    'NetworkGetNetworkIdFromEntity', 'GetNetworkTime', 'SetEntityCoords',
    'GetControlNormal', 'GetTimeSinceLastInput', 'GetNuiCursorPosition', 'GetActiveScreenResolution',
    'SetCursorLocation', 'IsNuiFocused', 'IsHudComponentActive', 'IsDisabledControlPressed',
    'IsWarningMessageActive', 'GetWarningMessageTitleHash', 'IsPlayerControlOn',
    'IsPedFalling', 'IsPedRagdoll', 'CanPedRagdoll', 'IsPedRunning', 'IsPedSprinting', 'IsPedStrafing', 'IsPedWalking',
    'IsPedStopped', 'IsPedSwimming', 'IsPedSwimmingUnderWater', 'IsPedDiving', 'IsPedClimbing',
    'IsPlayerUnderground', 'IsPedRunningMeleeTask',
    'IsPlayerClimbing', 'IsEntityInAir', 'IsPedRunningRagdollTask', 'IsEntityInWater', 'StatGetInt',
    'IsPedVaulting', 'IsPedOnFoot', 'IsPedOnVehicle', 'IsPedInParachuteFreeFall',
    'IsPedInFlyingVehicle', 'IsPedDucking', 'IsPedGettingUp', 'IsPedGettingIntoAVehicle',
    'IsPedShooting', 'IsPedReloading', 'IsPedInMeleeCombat', 'IsPedDoingDriveby',
    'IsPedAimingFromCover', 'IsPedInCover', 'IsPedCurrentWeaponSilenced', 'IsPedGoingIntoCover',
    'IsPlayerFreeAiming', 'IsPlayerTargettingAnything', 'IsPedDeadOrDying', 'IsEntityDead',
    'IsPedFatallyInjured', 'IsPedInjured', 'IsPedHuman', 'IsPedCuffed', 'IsPedBeingArrested',
    'IsPedBeingJacked', 'IsPedJacking', 'IsEntityInvincible', 'IsPedInAnyPoliceVehicle',
    'IsPedInAnyHeli', 'IsPedInAnyPlane', 'IsPedInAnyBoat', 'IsPedInAnySub', 'IsPedInAnyTaxi',
    'IsPedHangingOnToVehicle', 'IsPedOnMount', 'IsAimCamActive', 'IsFirstPersonAimCamActive',
    'IsGameplayCamRendering', 'SetStateBagValue', 'AddStateBagChangeHandler',
    'GetPlayerFromStateBagName',
    'GetResourceKvpString', 'GetResourceKvpInt', 'GetResourceKvpFloat',
    'SetResourceKvp', 'SetResourceKvpNoSync', 'SetResourceKvpInt', 'SetResourceKvpIntNoSync',
    'SetResourceKvpFloat', 'SetResourceKvpFloatNoSync', 'DeleteResourceKvp',
    'StartFindKvp', 'FindKvp', 'EndFindKvp',
}
local protectedDynamicFunctions = {}
do
    -- A preboot injector can place a fake function in a raw `_G.Name` slot while leaving Cfx's
    -- genuine lazy-native loader untouched. Ordinary entries retain the compatibility fallback
    -- needed by framework APIs the native loader does not own. TriggerEventInternal is different:
    -- the private installed-runtime emitter depends on it as a trust boundary, and Cfx exposes a
    -- generated native wrapper for it, so that exact slot is forcibly re-resolved below.
    -- The bootstrap admission pass above validated this exact metatable slot. The fused top-level
    -- chunk has not yielded since then, so no other Lua coroutine can replace it between admission
    -- and this one re-read; the later global-metatable watchdog owns post-boot mutations.
    local mtOk, globalMetatable = pcall(debug.getmetatable, globalEnvironment)
    local lazyNativeIndex = mtOk and type(globalMetatable) == 'table'
        and rawget(globalMetatable, '__index')
        or nil
    for i = 1, #PROTECTED_DYNAMIC_FUNCTION_NAMES do
        local name = PROTECTED_DYNAMIC_FUNCTION_NAMES[i]
        local value = nil
        if name == 'TriggerEventInternal' then
            -- The runtime-ready emitter below must never inherit a preboot selective forwarder.
            -- Cfx's admitted lazy loader first returns an existing raw slot, so temporarily clear
            -- this exact bridge and force it to rebuild the genuine @TriggerEventInternal.lua
            -- wrapper from Citizen.LoadNative. The top-level chunk has not yielded; restore the
            -- previous slot on any incompatibility, but do not admit it into the private baseline.
            local previousValue = rawget(globalEnvironment, name)
            rawset(globalEnvironment, name, nil)
            local loadOk, loadedValue = false, nil
            if type(lazyNativeIndex) == 'function' then
                loadOk, loadedValue = pcall(lazyNativeIndex, globalEnvironment, name)
            end
            if loadOk and type(loadedValue) == 'function'
                and rawget(globalEnvironment, name) == loadedValue
            then
                value = loadedValue
            else
                rawset(globalEnvironment, name, previousValue)
                nativeSnapshot[name] = nil
            end
        else
            value = globalEnvironment[name]
            if type(lazyNativeIndex) == 'function' then
                local loadOk, loadedValue = pcall(lazyNativeIndex, globalEnvironment, name)
                if loadOk and type(loadedValue) == 'function' then value = loadedValue end
            end
        end
        if type(value) == 'function' then
            nativeSnapshot[name] = value
            protectedDynamicFunctions[name] = value
            rawset(globalEnvironment, name, value)
        end
    end

end

-- The public Wails.Native view must never point at the same table the watchdog treats as its
-- authority. A pre-captured debug.getupvalue can inspect public proxy closures even after the
-- public debug table has been blocked. It may therefore reach and mutate this disposable public
-- backing, but never nativeSnapshot/publicNativeBaseline; the watchdog repairs any divergence.
--
-- Public global/Citizen capability slots are a different trust boundary from this chunk-private
-- Wails.Native proxy. Never publish a Lua guard which closes over Trusted, a raw native, a report
-- function or a validator: a genuine debug.getupvalue saved before this chunk started could extract
-- those values without changing any watched identity. Every denied public slot shares this literal
-- zero-upvalue function instead. Private Wails.Native entries keep the real guarded wrappers.
local publicNativeBacking = {}
local publicNativeBaseline = {}
local function updatePublicNativeEntry(name, value)
    local kind = nativeSnapshot.type(value)
    if PRIVATE_NATIVE_KEYS[name] or (kind ~= 'function' and kind ~= 'table') then
        publicNativeBacking[name] = nil
        publicNativeBaseline[name] = nil
        return
    end
    publicNativeBacking[name] = value
    publicNativeBaseline[name] = value
end
for name, value in bootstrapNext, nativeSnapshot do
    if not PRIVATE_NATIVE_KEYS[name] then
        publicNativeBacking[name] = value
        publicNativeBaseline[name] = value
    end
end

-- Capture registration/NUI primitives and the two resource-owned KVP calls before their public
-- globals become deny-only/call-gated blockers. Host-created NUI callback coroutines are
-- deliberately NOT enrolled as Wails scheduler threads, so the identifier callback must use these
-- narrow originals instead of temporarily authorizing an entire externally-entered callback.
local privateInternalApis = {
    RegisterNetEvent = nativeSnapshot.RegisterNetEvent,
    AddEventHandler = nativeSnapshot.AddEventHandler,
    RemoveEventHandler = nativeSnapshot.RemoveEventHandler,
    SendNuiMessage = protectedDynamicFunctions.SendNuiMessage,
    RegisterNuiCallbackType = protectedDynamicFunctions.RegisterNuiCallbackType,
    RegisterResourceAsEventHandler = protectedDynamicFunctions.RegisterResourceAsEventHandler,
    TriggerLatentServerEventInternal = protectedDynamicFunctions.TriggerLatentServerEventInternal,
    GetResourceKvpString = protectedDynamicFunctions.GetResourceKvpString,
    SetResourceKvp = protectedDynamicFunctions.SetResourceKvp,
}

-- Trusted references captured from the snapshot, immune to later global reassignment.
--
-- trustedTriggerServerEvent is deliberately its OWN name, not a Trusted.* field below: it has its
-- own identity-coupled optimization/reassignment logic further down (the do...end block that
-- extracts the scheduler's private msgpack_pack_args via debug.getupvalue) - this is the single
-- most security-critical delivery path in the file (every encrypted frame goes through it), kept
-- deliberately separate from the generic primitive table rather than folded in with everything
-- else (2026-07-25 cleanup decision, see the plan this was scoped against).
local trustedTriggerServerEvent = nativeSnapshot.TriggerServerEvent

-- ----------------------------------------------------------------------------
-- One place for every simple Lua-stdlib/Citizen primitive shortcut this file uses internally
-- (2026-07-25 cleanup, consolidating what used to be ~40 separate top-level `local trustedX = ...`
-- locals - the user's own words: "sonst ist der ganze code voller müll", after today's ad-hoc
-- additions produced literal duplicate captures of the same value in two different places). Named/
-- structured to mirror the real stdlib as closely as possible (Trusted.string.sub,
-- Trusted.debug.getinfo, Trusted.Citizen.CreateThread) - conceptually the same idea as the public
-- Wails.Native/Wails.Functions surface further down, but this table is NEVER exposed publicly and
-- stays a plain local: the entire point of a "trusted" reference is that nothing outside this exact
-- lexical scope can ever reach or replace it, which a public table by definition cannot guarantee.
--
-- Deliberately NOT included here, with reasons: trustedTriggerServerEvent (see its own comment
-- just above); every bootstrap-phase `bootstrapX`/`debugProbe` local far above (a different phase,
-- verified and used BEFORE this table or even nativeSnapshot fully exist, as an intentionally
-- independent second root of trust); and every "state cell" elsewhere in this file
-- (trustedBanPlayer/trustedTransport/trustedWailsTable/trustedIsEnabled/trustedFunctions/
-- trustedSessionState/trustedDetectionConfig/trustedSecureSend/trustedDebugReferenceBaseline/the
-- metatable-baseline variables) - those are not interchangeable utility shortcuts, each is one
-- specific, meaningfully-named state holder the watchdog compares against, and folding them in here
-- would reduce clarity, not improve it.
--
-- Anything meant to be SAFELY reachable by future user-authored detections still belongs in the
-- separate Wails.Functions section further down (see its own header comment), never here directly -
-- this table holds the raw, occasionally-dangerous primitives (debug.setupvalue, Citizen.InvokeNative)
-- that Wails.Functions deliberately does NOT expose.
-- ----------------------------------------------------------------------------
local Trusted = {
    GetGameTimer = nativeSnapshot.GetGameTimer,
    rawget = nativeSnapshot.rawget,
    rawset = nativeSnapshot.rawset,
    setmetatable = nativeSnapshot.setmetatable,
    getmetatable = nativeSnapshot.getmetatable,
    next = nativeSnapshot.next,
    pairs = nativeSnapshot.pairs,
    ipairs = nativeSnapshot.ipairs,
    type = nativeSnapshot.type,
    pcall = nativeSnapshot.pcall,
    xpcall = nativeSnapshot.xpcall,
    tostring = nativeSnapshot.tostring,
    tonumber = nativeSnapshot.tonumber,
    print = nativeSnapshot.print,
    error = nativeSnapshot.error,
    json = {
        encode = nativeSnapshot.json.encode,
        decode = nativeSnapshot.json.decode,
    },
    table = {
        concat = nativeSnapshot.table.concat,
        sort = nativeSnapshot.table.sort,
        insert = nativeSnapshot.table.insert,
        pack = nativeSnapshot.table.pack,
        unpack = nativeSnapshot.table.unpack,
        remove = nativeSnapshot.table.remove,
    },
    string = {
        sub = nativeSnapshot.string.sub,
        byte = nativeSnapshot.string.byte,
        char = nativeSnapshot.string.char,
        format = nativeSnapshot.string.format,
        find = nativeSnapshot.string.find,
        lower = nativeSnapshot.string.lower,
        match = nativeSnapshot.string.match,
        gsub = nativeSnapshot.string.gsub,
    },
    math = {
        random = nativeSnapshot.math.random,
        floor = nativeSnapshot.math.floor,
        min = nativeSnapshot.math.min,
        max = nativeSnapshot.math.max,
        abs = nativeSnapshot.math.abs,
        huge = nativeSnapshot.math.huge,
        sin = nativeSnapshot.math.sin,
        cos = nativeSnapshot.math.cos,
        sqrt = nativeSnapshot.math.sqrt,
    },
    maxSecureTransportFrameBytes = 192 * 1024,
    -- Kept private before their public table members are wrapped further down. These power
    -- integrity repair; only the curated, safety-wrapped subset in Wails.Functions is ever exposed
    -- publicly - never these raw primitives themselves (e.g. debug.setupvalue/sethook must never be
    -- reachable that way - see that section's own reasoning). Trusted.debug.getinfo specifically is
    -- also used by wrapThreadFunctionForErrorBan below (needs a working getinfo before
    -- protectDebugFunction, much further down, replaces the public debug.getinfo with a wrapper
    -- that reports tamper on every call).
    debug = {
        getinfo = nativeSnapshot.debug and nativeSnapshot.debug.getinfo,
        getupvalue = nativeSnapshot.debug and nativeSnapshot.debug.getupvalue,
        setupvalue = nativeSnapshot.debug and nativeSnapshot.debug.setupvalue,
        gethook = nativeSnapshot.debug and nativeSnapshot.debug.gethook,
        sethook = nativeSnapshot.debug and nativeSnapshot.debug.sethook,
        getmetatable = nativeSnapshot.debug and nativeSnapshot.debug.getmetatable,
        setmetatable = nativeSnapshot.debug and nativeSnapshot.debug.setmetatable,
    },
    coroutine = {
        running = nativeSnapshot.coroutine and nativeSnapshot.coroutine.running,
        status = nativeSnapshot.coroutine and nativeSnapshot.coroutine.status,
    },
    -- Citizen.CreateThread/InvokeNative captured HERE, before initNativeExecValidation (much
    -- further down) ever runs - Citizen is not one of DEEP_FREEZE_TABLE_NAMES (a live, mutable
    -- framework table, see its own reasoning elsewhere in this file), so nativeSnapshot.Citizen is
    -- the SAME live table protectCitizenNative later replaces with public deny entries. Real
    -- incident, 2026-07-25:
    -- InvokeNative used to be captured much later (right before the native-cross-check thread,
    -- after initNativeExecValidation had already run) - by then it was already the then-current
    -- protectCitizenNative validating wrapper, not the raw native, so every
    -- cross-check tick called INTO that validator instead of around it, and pcall-wrapping the call
    -- made pcall itself the wrapper's visible direct caller (a synthetic [C] frame) - tripped the
    -- validator's very first check, reported as native-exec:exec-direct-source:InvokeNative, with
    -- no rate limit or weak-observation gate on that category - banned on the very first
    -- cross-check tick after join. Capturing here, before any wrapping exists, sidesteps the
    -- public surface entirely rather than needing to satisfy it. Citizen.CreateThread is reassigned
    -- below (Trusted.Citizen.CreateThread = wrapper) once wrapThreadFunctionForErrorBan exists -
    -- a normal table-field reassignment, no different from the old bare-local reassignment.
    Citizen = {
        CreateThread = nativeSnapshot.Citizen and nativeSnapshot.Citizen.CreateThread,
        Wait = nativeSnapshot.Citizen and nativeSnapshot.Citizen.Wait,
        InvokeNative = nativeSnapshot.Citizen and nativeSnapshot.Citizen.InvokeNative,
        ResultAsInteger = nativeSnapshot.Citizen and nativeSnapshot.Citizen.ResultAsInteger,
        ResultAsFloat = nativeSnapshot.Citizen and nativeSnapshot.Citizen.ResultAsFloat,
        ResultAsVector = nativeSnapshot.Citizen and nativeSnapshot.Citizen.ResultAsVector,
        ReturnResultAnyway = nativeSnapshot.Citizen and nativeSnapshot.Citizen.ReturnResultAnyway,
    },
    PublicSurface = {
        deny = LPH_NO_VIRTUALIZE(function() return nil end),
        denyLoader = LPH_NO_VIRTUALIZE(function() return nil, 'blocked' end),
        globalOverrides = {},
    },
}

-- DEBUG-PROFILERSCOPE (temporary, strip with the rest of that instrumentation). Same requirement as
-- the block below: resolve while the lazy native loader is still reachable. A later `_G.X` from
-- inside the sealed chunk returns nil for anything not pinned, which is why an earlier attempt
-- recorded a 190MB trace containing no named scope at all. Deliberately kept out of
-- PROTECTED_DYNAMIC_FUNCTION_NAMES and out of nativeSnapshot: debug-only instrumentation has no
-- business in the watched security baseline. This must sit AFTER the Trusted table exists - placing
-- it up in the native-pinning loop indexed a nil Trusted and took the whole resource down.
for _, debugName in Trusted.ipairs({ 'ProfilerEnterScope', 'ProfilerExitScope' }) do
    local resolveOk, resolved = Trusted.pcall(function() return globalEnvironment[debugName] end)
    if resolveOk and Trusted.type(resolved) == 'function' then Trusted[debugName] = resolved end
end

-- These helpers must be raw-resolved before the lazy native loader is sealed. A runtime/artifact
-- without either capability cannot safely decode or release Cfx function references, so reject the
-- session now with a bounded bootstrap diagnostic instead of crashing scheduler.lua on first use.
if Trusted.type(protectedDynamicFunctions.DuplicateFunctionReference) ~= 'function'
    or Trusted.type(protectedDynamicFunctions.DeleteFunctionReference) ~= 'function'
then
    Trusted.pcall(
        trustedTriggerServerEvent,
        'wails:bootstrapCompromised',
        'function-reference-runtime-missing'
    )
    return
end

-- Validate the ACTUAL post-obfuscation blocker identities before even the temporary public
-- CreateThread slot below can expose one. VM(NONE) is expected to leave these blockers with no
-- capturable state; if a future Luraph build changes that contract, stop the whole fused chunk and
-- emit the unconditional bootstrap-compromise signal instead of publishing an interpreter-state
-- closure.
do
    -- What must never be reachable here is Wails state. An unobfuscated build additionally carries
    -- an _ENV upvalue, because the LPH_NO_VIRTUALIZE call wrapping these blockers is an ordinary
    -- global read until Luraph consumes it - that one cell holds the chunk environment the caller
    -- already has, so it is the single tolerated exception. Everything else still fails closed.
    local function blockerHasUpvalues(fn)
        if Trusted.type(fn) ~= 'function' or Trusted.type(Trusted.debug.getupvalue) ~= 'function' then
            return true
        end
        for blockerIndex = 1, 8 do
            local inspected, upvalueName, upvalueValue =
                Trusted.pcall(Trusted.debug.getupvalue, fn, blockerIndex)
            if not inspected then return true end
            if upvalueName == nil then return false end
            if upvalueValue ~= globalEnvironment then return true end
        end
        return true
    end
    if blockerHasUpvalues(Trusted.PublicSurface.deny)
        or blockerHasUpvalues(Trusted.PublicSurface.denyLoader)
    then
        Trusted.pcall(trustedTriggerServerEvent, 'wails:bootstrapCompromised', 'public-blocker-upvalue')
        return
    end
end

-- Citizen's scheduler catches an uncaught thread error but only prints it and terminates that one
-- coroutine. Wrap every Wails-owned thread so a post-init failure is reported through the current
-- authenticated session and the server can force a clean reconnect. A Lua bug, native signature
-- drift or Luraph incompatibility is an operational fault, not proof of cheating, so this path must
-- never feed the permanent tamper/ban latch.
--
-- Placed here (right after capturing the raw CreateThread) and not later alongside
-- protectNative/protectCitizenNative in initNativeExecValidation: Wails' own earliest threads
-- (chunkEnvironmentGuard, the invoker watchdog) start well before that later init function runs, so
-- wrapping CreateThread any later would leave those specific threads uncovered.
local threadRuntime = {
    rawCreateThread = Trusted.Citizen.CreateThread,
    registerGameplayWorkerOwner = nil,
}
-- Threads created through Wails' private scheduler wrapper are the only coroutines allowed to
-- reach the Anti-Unisolated-Execution native gates. A pre-saved raw CreateThread can still spawn
-- code, but that coroutine never enters this private registry and therefore cannot source-spoof
-- its way through validateNativeCallStack.
Trusted.WailsCoroutines = {}
local function reportScriptError(sourceLabel, message)
    local detail = Trusted.string.sub(Trusted.tostring(message), 1, 200)
    if Trusted.ReportAuthenticatedScriptError then
        Trusted.pcall(
            Trusted.ReportAuthenticatedScriptError,
            Trusted.string.sub(Trusted.tostring(sourceLabel), 1, 96),
            detail
        )
    end
end
-- Uses the shared Trusted.debug.getinfo captured above (NOT a fresh nativeSnapshot.debug.getinfo
-- lookup inside the closure below). debug is one of the DEEP_FREEZE_TABLE_NAMES:
-- nativeSnapshot.debug is a proxy whose __index reads from frozenTableBackings.debug, and
    -- protectDebugFunction('getinfo') (much later in this same chunk, inside initNativeExecValidation)
    -- deliberately overwrites THAT backing entry with the zero-upvalue deny function - by design,
    -- since Wails' own code is never
-- supposed to call the public debug table after bootstrap (see that function's own comment). Real
-- incident, 2026-07-25: this used to do a fresh `nativeSnapshot.debug.getinfo` lookup INSIDE the
-- returned closure below on every single thread invocation - since every thread in this resource
    -- now runs through the public deny entry, and initNativeExecValidation finishes before the first
-- CreateThread-spawned thread gets its first tick (the whole top-level chunk runs synchronously to
    -- completion first), that fresh lookup always got the blocked entry, not the real getinfo, and
    -- every wrapped thread lost its source inspection. Using the pre-captured reference instead -
    -- captured before
-- protectDebugFunction has run - is immune to whatever the backing table becomes afterward.
threadRuntime.wrap = function(
    fn,
    gameplayWorkerName,
    ownerRegistrarA,
    ownerRegistrarB,
    ownerRegistrarC,
    ownerRegistrarD,
    ownerRegistrarE
)
    if Trusted.type(fn) ~= 'function' then return fn end
    return function(...)
        local runningThread = Trusted.coroutine.running and Trusted.coroutine.running() or nil
        if runningThread then Trusted.WailsCoroutines[runningThread] = true end
        if gameplayWorkerName ~= nil then
            local registerOwner, balance = ownerRegistrarA, 1
            if ownerRegistrarB == registerOwner then balance = balance + 1 else balance = balance - 1 end
            if balance == 0 then registerOwner, balance = ownerRegistrarB, 1 end
            if ownerRegistrarC == registerOwner then balance = balance + 1 else balance = balance - 1 end
            if balance == 0 then registerOwner, balance = ownerRegistrarC, 1 end
            if ownerRegistrarD == registerOwner then balance = balance + 1 else balance = balance - 1 end
            if balance == 0 then registerOwner, balance = ownerRegistrarD, 1 end
            if ownerRegistrarE == registerOwner then balance = balance + 1 else balance = balance - 1 end
            local registrarVotes = (ownerRegistrarA == registerOwner and 1 or 0)
                + (ownerRegistrarB == registerOwner and 1 or 0)
                + (ownerRegistrarC == registerOwner and 1 or 0)
                + (ownerRegistrarD == registerOwner and 1 or 0)
                + (ownerRegistrarE == registerOwner and 1 or 0)
            if registrarVotes < 3 or Trusted.type(registerOwner) ~= 'function'
                or registerOwner('bind', gameplayWorkerName, runningThread, fn) ~= true
            then
                if reportTamper then
                    reportTamper(
                        'wails-private-state-leak',
                        'gameplay-worker-owner:' .. Trusted.tostring(gameplayWorkerName)
                    )
                end
                if runningThread then Trusted.WailsCoroutines[runningThread] = nil end
                return
            end
        end
        local sourceLabel = 'unknown'
        if Trusted.debug.getinfo then
            local infoOk, info = Trusted.pcall(Trusted.debug.getinfo, fn, 'S')
            if infoOk and Trusted.type(info) == 'table' and info.short_src then
                sourceLabel = Trusted.tostring(info.short_src) .. ':' .. Trusted.tostring(info.linedefined)
            end
        end
        -- pcall is provenance-admitted before any private closure exists. Passing `fn` through a
        -- merely behavior-probed xpcall wrapper let a preboot forwarder retain every Wails worker
        -- closure and recursively inspect its session/native state.
        local results = Trusted.table.pack(Trusted.pcall(fn, ...))
        if runningThread then Trusted.WailsCoroutines[runningThread] = nil end
        if results[1] ~= true then
            reportScriptError(sourceLabel, results[2])
            return
        end
        return Trusted.table.unpack(results, 2, results.n)
    end
end
-- The private runtime owns every Wails thread callsite and applies the error/lease wrapper
-- automatically. Do not publish that wrapper through _G/Citizen: it retains the
-- broad Trusted table and raw scheduler function by design. User-authored code in this fused chunk
-- uses the lexical Wails.Native.CreateThread entry; the public aliases are deny-only from the first
-- synchronous bootstrap pass, not merely after the final end-of-chunk seal.
threadRuntime.create = function(fn, gameplayWorkerName)
    local registerOwner = Trusted.rawget(threadRuntime, 'registerGameplayWorkerOwner')
    if gameplayWorkerName ~= nil then
        if Trusted.type(registerOwner) ~= 'function'
            or registerOwner('declare', gameplayWorkerName, nil, fn) ~= true
        then
            if reportTamper then
                reportTamper(
                    'wails-private-state-leak',
                    'gameplay-worker-declare:' .. Trusted.tostring(gameplayWorkerName)
                )
            end
            return nil
        end
    end
    return threadRuntime.rawCreateThread(threadRuntime.wrap(
        fn,
        gameplayWorkerName,
        registerOwner,
        registerOwner,
        registerOwner,
        registerOwner,
        registerOwner
    ))
end
Trusted.Citizen.CreateThread = threadRuntime.create
nativeSnapshot.CreateThread = Trusted.Citizen.CreateThread
updatePublicNativeEntry('CreateThread', Trusted.Citizen.CreateThread)
Trusted.PublicSurface.globalOverrides.CreateThread = Trusted.PublicSurface.deny
Trusted.rawset(globalEnvironment, 'CreateThread', Trusted.PublicSurface.deny)
if Trusted.type(nativeSnapshot.Citizen) == 'table' then
    Trusted.rawset(nativeSnapshot.Citizen, 'CreateThread', Trusted.PublicSurface.deny)
    -- Wait takes no function argument (it's a plain yield/sleep primitive), so it needs no
    -- error-catching wrap - just pin the genuine original onto the Citizen member too. The bare
    -- global `Wait` slot was already in protectedGlobalFunctions and re-asserted every tick; this
    -- specific member slot was not (confirmed real gap, 2026-07-25: a live incident hooked
    -- Citizen.CreateThread/Citizen.Wait directly with zero tamper signal from Wails, because Citizen
    -- is deliberately not deep-frozen like string/table/etc - see DEEP_FREEZE_TABLE_NAMES above -
    -- and neither name was ever in the curated wrappedCitizenMembers set down in
    -- initNativeExecValidation, which only covered InvokeNative/GetNative/LoadNative/the runtime
    -- setters). This one-time pin is only the first half of the fix - see wrappedCitizenMembers.
    -- CreateThread/.Wait registration further down for the periodic re-assertion that actually
    -- closes the gap against a POST-boot overwrite of just this one table member.
    Trusted.rawset(nativeSnapshot.Citizen, 'Wait', Trusted.Citizen.Wait)
end

-- The public debug table is deliberately replaced with blocking wrappers later in this chunk.
-- Keep a private, immutable-at-bootstrap reference set as a second root of trust: a pre-captured
-- debug.setupvalue can otherwise swap a local `trustedDebug*` cell while leaving every public
-- debug slot and its wrapper identity looking correct.
local trustedDebugReferenceBaseline = {
    getinfo = Trusted.debug.getinfo,
    getupvalue = Trusted.debug.getupvalue,
    setupvalue = Trusted.debug.setupvalue,
    gethook = Trusted.debug.gethook,
    sethook = Trusted.debug.sethook,
    getmetatable = Trusted.debug.getmetatable,
    setmetatable = Trusted.debug.setmetatable,
    privateAddEventHandler = privateInternalApis.AddEventHandler,
    privateRegisterNetEvent = privateInternalApis.RegisterNetEvent,
    privateRemoveEventHandler = privateInternalApis.RemoveEventHandler,
    privateRegisterNuiCallbackType = privateInternalApis.RegisterNuiCallbackType,
    privateRegisterResourceAsEventHandler = privateInternalApis.RegisterResourceAsEventHandler,
}
-- Assigned immediately before the first Wails event registration. The scheduler watchdog and
-- registration bridge share this lexical capability, while no public/mirror table contains the
-- canonical records, their count, or their retirement state.
local protectedHandlerLedger
local isAuthoritativeServerEvent
local sessionToken

-- The scheduler-level TriggerServerEvent wrapper performs a fresh global lookup of
-- TriggerServerEventInternal on every send. Merely capturing that high-level wrapper therefore
-- does not protect delivery if the low-level global is shadowed between watchdog ticks. Extract
-- the scheduler's private MessagePack argument encoder once and call the already-pinned internal
-- native directly. This is a required invariant: retaining the high-level wrapper as a fallback
-- would let an artifact-layout change (or a preboot selective forwarder) silently suppress reports
-- after the public low-level bridge is blocked below.
do
    local trustedTriggerServerEventInternal = protectedDynamicFunctions.TriggerServerEventInternal
    local trustedTriggerEventInternal = protectedDynamicFunctions.TriggerEventInternal
    local trustedMsgpackPackArgs = nil
    local packerMatches = 0
    local eventEnvironmentValid = true
    local sourceOk, sourceInfo = Trusted.pcall(Trusted.debug.getinfo, trustedTriggerServerEvent, 'S')
    local eventSource = sourceOk and Trusted.type(sourceInfo) == 'table' and sourceInfo.source or nil
    if Trusted.type(eventSource) == 'string' then
        eventSource = Trusted.string.gsub(eventSource, '^@', '')
        eventSource = Trusted.string.gsub(eventSource, '\\', '/')
    end
    local eventSourceValid = eventSource == 'citizen:/scripting/lua/scheduler.lua'
    Trusted.eventBridgeReady = false
    Trusted.SignalInstalledRuntimeReady = Trusted.PublicSurface.deny
    if Trusted.type(Trusted.debug.getupvalue) == 'function'
        and Trusted.type(trustedTriggerServerEvent) == 'function'
    then
        for i = 1, 64 do
            local name, value = Trusted.debug.getupvalue(trustedTriggerServerEvent, i)
            if not name then break end
            if name == 'msgpack_pack_args' and Trusted.type(value) == 'function' then
                trustedMsgpackPackArgs = value
                packerMatches = packerMatches + 1
            elseif name == '_ENV' and value ~= globalEnvironment then
                eventEnvironmentValid = false
            end
        end
    end
    local packOk, packedProbe = Trusted.pcall(trustedMsgpackPackArgs, 'wails-probe', 17)
    local lengthOk = packOk and Trusted.pcall(function() return packedProbe:len() end) or false
    if Trusted.type(trustedTriggerServerEventInternal) == 'function'
        and Trusted.type(trustedTriggerEventInternal) == 'function'
        and Trusted.type(trustedMsgpackPackArgs) == 'function'
        and Trusted.type(privateInternalApis.TriggerLatentServerEventInternal) == 'function'
        and packerMatches == 1
        and eventEnvironmentValid
        and eventSourceValid
        and lengthOk
    then
        trustedTriggerServerEvent = function(eventName, ...)
            local payload = trustedMsgpackPackArgs(...)
            -- Keep Cfx's exact buffer-length path. msgpack_pack_args can return a binary buffer
            -- (the Poly1305 heartbeat tag routinely contains NUL bytes), so Lua's generic length
            -- operator is not the transport contract here. scheduler.lua uses payload:len() too.
            return trustedTriggerServerEventInternal(eventName, payload, payload:len())
        end
        privateInternalApis.TriggerLatentServerEvent = function(eventName, bps, ...)
            local payload = trustedMsgpackPackArgs(...)
            return privateInternalApis.TriggerLatentServerEventInternal(
                eventName,
                payload,
                payload:len(),
                Trusted.tonumber(bps)
            )
        end
        -- Cfx's high-level TriggerEvent resolves the public TriggerEventInternal global at call
        -- time. Wails intentionally seals that public bridge below, so using the high-level
        -- wrapper afterwards is a silent no-op. Retain only this fixed-name/no-argument local
        -- signal capability: it cannot dispatch an attacker-chosen event or payload, while still
        -- using the same provenance-validated MessagePack encoder and raw Cfx bridge as the
        -- authenticated network fast path above.
        Trusted.SignalInstalledRuntimeReady = function()
            local payload = trustedMsgpackPackArgs()
            return trustedTriggerEventInternal(
                '__cfx_internal:wails:installed-runtime-ready',
                payload,
                payload:len()
            )
        end
        Trusted.eventBridgeReady = true
    else
        -- No high-level fallback. Once the public TriggerServerEventInternal slot is denied, such a
        -- wrapper would either become a total black hole or remain an attacker-controlled selective
        -- forwarder. Keeping a no-upvalue blocker makes the server's bootstrap/heartbeat timeout the
        -- deterministic fail-closed path on an incompatible artifact.
        trustedTriggerServerEvent = function() return nil end
    end
end

-- Pin the NUI raw sender with the same artifact/provenance discipline. The stock high-level
-- SendNUIMessage wrapper captures `_sendNuiMessage` but resolves json.encode through its live
-- environment. Calling the raw sender with Wails' frozen encoder removes that mutable lookup.
do
    local highLevelNuiSender = nativeSnapshot.SendNUIMessage
    local capturedRawNuiSender = nil
    local rawSenderMatches = 0
    local nuiEnvironmentValid = true
    local sourceOk, sourceInfo = Trusted.pcall(Trusted.debug.getinfo, highLevelNuiSender, 'S')
    local nuiSource = sourceOk and Trusted.type(sourceInfo) == 'table' and sourceInfo.source or nil
    if Trusted.type(nuiSource) == 'string' then
        nuiSource = Trusted.string.gsub(nuiSource, '^@', '')
        nuiSource = Trusted.string.gsub(nuiSource, '\\', '/')
    end
    if Trusted.type(Trusted.debug.getupvalue) == 'function'
        and Trusted.type(highLevelNuiSender) == 'function'
    then
        for i = 1, 64 do
            local name, value = Trusted.debug.getupvalue(highLevelNuiSender, i)
            if not name then break end
            if name == '_sendNuiMessage' and Trusted.type(value) == 'function' then
                capturedRawNuiSender = value
                rawSenderMatches = rawSenderMatches + 1
            elseif name == '_ENV' and value ~= globalEnvironment then
                nuiEnvironmentValid = false
            end
        end
    end
    local encodeOk, probeJson = Trusted.pcall(Trusted.json.encode, { wailsProbe = 17 })
    local decodeOk, probeValue = false, nil
    if encodeOk then
        decodeOk, probeValue = Trusted.pcall(Trusted.json.decode, probeJson)
    end
    Trusted.nuiBridgeReady = nuiSource == 'citizen:/scripting/lua/scheduler.lua'
        and nuiEnvironmentValid
        and rawSenderMatches == 1
        and capturedRawNuiSender == protectedDynamicFunctions.SendNuiMessage
        and decodeOk
        and Trusted.type(probeValue) == 'table'
        and probeValue.wailsProbe == 17
end

-- RegisterNetEvent/AddEventHandler/RemoveEventHandler are Lua scheduler closures, so the generic
-- non-dumpable-C provenance test above cannot cover them. Merely checking `type == function`
-- admitted a preboot selective forwarder: it could register every harmless callback while
-- retaining, wrapping or suppressing wails:init/refill/ACK handlers and harvesting their session
-- material. Validate that all three closures come from Cfx's scheduler and share its exact private
-- eventHandlers table before any Wails handler is registered.
do
    local schedulerEventHandlers = nil

    local function schedulerSource(fn)
        local ok, info = Trusted.pcall(Trusted.debug.getinfo, fn, 'S')
        local source = ok and Trusted.type(info) == 'table' and info.source or nil
        if Trusted.type(source) ~= 'string' then return nil end
        source = Trusted.string.gsub(source, '^@', '')
        return Trusted.string.gsub(source, '\\', '/')
    end

    local function inspectSchedulerRegistration(fn, requiredUpvalues, requiredIdentities)
        if schedulerSource(fn) ~= 'citizen:/scripting/lua/scheduler.lua'
            or Trusted.type(Trusted.debug.getupvalue) ~= 'function'
        then
            return false
        end

        local seen = {}
        local environmentValid = true
        local exactShape = true
        local upvalueCount = 0
        local handlers = nil
        for i = 1, 32 do
            local name, value = Trusted.debug.getupvalue(fn, i)
            if not name then break end
            if requiredUpvalues[name] == nil or seen[name] ~= nil then exactShape = false end
            upvalueCount = upvalueCount + 1
            if name == '_ENV' and value ~= globalEnvironment then
                environmentValid = false
            elseif name == 'eventHandlers' and Trusted.type(value) == 'table' then
                handlers = value
            end
            seen[name] = value
        end
        if not environmentValid
            or not exactShape
            or upvalueCount ~= requiredUpvalues.__count
            or handlers == nil
        then
            return false
        end
        for name, expectedType in Trusted.next, requiredUpvalues do
            if name ~= '__count' and Trusted.type(seen[name]) ~= expectedType then return false end
        end
        if requiredIdentities then
            for name, expectedValue in Trusted.next, requiredIdentities do
                if seen[name] ~= expectedValue then return false end
            end
        end
        if schedulerEventHandlers ~= nil and schedulerEventHandlers ~= handlers then return false end
        schedulerEventHandlers = handlers
        return true
    end

    local addReady = inspectSchedulerRegistration(privateInternalApis.AddEventHandler, {
        __count = 3,
        _ENV = 'table',
        eventHandlers = 'table',
        eventKey = 'number',
    })
    local registerReady = inspectSchedulerRegistration(privateInternalApis.RegisterNetEvent, {
        __count = 3,
        _ENV = 'table',
        eventHandlers = 'table',
        ignoreNetEvent = 'table',
    })
    local removeReady = inspectSchedulerRegistration(privateInternalApis.RemoveEventHandler, {
        __count = 2,
        error = 'function',
        eventHandlers = 'table',
    }, {
        -- Cfx localizes Lua's original `error` at scheduler.lua load time and RemoveEventHandler
        -- closes over that local. It does not access any global and therefore has no `_ENV`
        -- upvalue. Requiring `_ENV` here rejected every clean current Cfx client.
        error = Trusted.error,
    })
    local registryMetaOk, registryMetatable = Trusted.pcall(
        Trusted.debug.getmetatable,
        schedulerEventHandlers
    )
    Trusted.registrationBridgeReady = addReady and registerReady and removeReady
        and registryMetaOk and registryMetatable == nil
    if Trusted.registrationBridgeReady then
        -- Retain the exact scheduler registry after admission. Sensitive handlers are sealed below
        -- and continuously checked against this independent boot identity; validating the three
        -- closure shapes once and then discarding their shared table left later raw mutations blind.
        Trusted.schedulerEventHandlers = schedulerEventHandlers
        nativeSnapshot.__wailsSchedulerEventHandlers = schedulerEventHandlers
    end
end

Trusted.metatableSnapshots = {
    stringMetatable = nil,
    stringFields = {},
    citizenMetatable = nil,
    citizenFields = {},
    globalMetatable = nil,
    globalFields = {},
}
if Trusted.type(Trusted.debug.getmetatable) == 'function' then
    local globalMtOk, globalMt = Trusted.pcall(Trusted.debug.getmetatable, globalEnvironment)
    if globalMtOk and Trusted.type(globalMt) == 'table' then
        Trusted.metatableSnapshots.globalMetatable = globalMt
        for key, value in Trusted.next, globalMt do Trusted.metatableSnapshots.globalFields[key] = value end
    end
end
if Trusted.type(Trusted.getmetatable) == 'function' then
    local mtOk, mt = Trusted.pcall(Trusted.getmetatable, '')
    if mtOk and Trusted.type(mt) == 'table' then
        Trusted.metatableSnapshots.stringMetatable = mt
        for key, value in Trusted.next, mt do Trusted.metatableSnapshots.stringFields[key] = value end
    end
end
if Trusted.type(Trusted.debug.getmetatable) == 'function' then
    local citizenMtOk, citizenMt = Trusted.pcall(Trusted.debug.getmetatable, originalTableIdentities.Citizen)
    if citizenMtOk and Trusted.type(citizenMt) == 'table' then
        Trusted.metatableSnapshots.citizenMetatable = citizenMt
        for key, value in Trusted.next, citizenMt do Trusted.metatableSnapshots.citizenFields[key] = value end
    end
end

local function readClientTimer()
    if Trusted.type(Trusted.GetGameTimer) ~= 'function' then return 0 end
    local ok, value = Trusted.pcall(Trusted.GetGameTimer)
    if not ok or Trusted.type(value) ~= 'number' then return 0 end
    return value
end

-- DEBUG-THREADPRINT (temporary, strip before release): one line per loop iteration of every Wails
-- thread, tagged with that thread's own name. Timing it from inside Lua turned out not to be
-- possible - GetGameTimer is a per-frame cached value, so a body that never yields always measures
-- exactly zero, and os.clock is not reachable in FiveM's client Lua - so this reports WHEN each
-- thread runs and lets the resmon spike be matched against the names scrolling past instead.
-- DISABLED 2026-08-30 (kept, not deleted): the per-iteration console spam has served its purpose.
-- Re-enable by uncommenting this definition and the call sites, each marked DEBUG-THREADPRINT.
-- Trusted.threadPrint = function(name)
--     if Trusted.type(Trusted.print) ~= 'function' then return end
--     Trusted.pcall(Trusted.print, '^5[Wails-THREAD]^7 ' .. Trusted.tostring(name))
-- end

-- Build switch for the profiler instrumentation below, and the DevMode coupling.
--
-- Ship at false. Flip PROFILER_SCOPES_BUILD to true for a measuring build; separately, a license
-- with DevMode set in the Panel turns the scopes on by itself, so a staff install is profilable
-- without rebuilding. DevMode is read from the authenticated init envelope and from the policy
-- snapshot, never guessed locally.
--
-- It is a switch at all because the instrumentation is not free when nobody is recording. Every
-- scope call was a function call into resolveProfilerScopeNatives, a Trusted index, a pcall into
-- the native, a coroutine.running() and a weak-table read plus write - and, for the fence, a label
-- lookup on top. That is roughly ten virtualized operations plus a native transition, about two
-- hundred times a second, permanently, to record nothing. Under Luraph those are the expensive kind.
--
-- Two flags, not one, and the asymmetry is the point. Several workers hold a scope open ACROSS
-- their Citizen.Wait - the loop closes the previous iteration's scope at the top - so a switch that
-- gated both halves would, on a live DevMode toggle, skip an End for a Begin that already happened
-- and leave that coroutine's nesting wrong for the rest of the session. Ends are therefore gated on
-- a latch that is set the first time any scope actually opens and never cleared: once anything has
-- been opened, Ends always run and drain correctly, and profilerScopeEnd is a no-op at depth zero.
-- Until then an End site is a single field read.
--
-- A chunk-level local would have been one operation cheaper, but the main function is already at
-- its 200-local ceiling (trap 1 in AGENTS.md), so these live on Trusted. Reads are still just an
-- upvalue read plus a field read, and the arguments - including gameplayCycleLabel's string
-- lookups - are not evaluated at all.
Trusted.PROFILER_SCOPES_BUILD = false
Trusted.PROFILER_SCOPES = Trusted.PROFILER_SCOPES_BUILD
Trusted.PROFILER_SCOPES_ANY = Trusted.PROFILER_SCOPES_BUILD

-- DEBUG-PROFILERSCOPE (temporary, strip before release, pairs with DEBUG-THREADPRINT): names a
-- region for FiveM's own profiler (`profiler record N` / `profiler view`). Needed because the whole
-- client is one fused chunk, so every Wails coroutine shows up in a trace as the same anonymous
-- `thread @Wails/stuff/client/client.lua[3..3]` and the expensive one cannot be told from the free
-- one. Unlike Trusted.clientProfiler these scopes are real: that one measures with GetGameTimer,
-- which is a per-frame cached value, so any body that does not yield always measures exactly zero.
-- Depth is tracked per coroutine so an End can never pop a scope this worker did not open. Several
-- of these loops wait at the top, which means their End sits before the Wait and runs once before
-- anything has been opened; without this it would close somebody else's region and silently
-- misattribute the entire trace.
--
-- Resolved through a plain `_G` index, never rawget. Game natives are produced on demand by _G's
-- __index metatable and are invisible to rawget, so the first version of this silently resolved nil
-- and recorded an entire 190MB trace containing not one named scope.
Trusted.profilerScopeDepth = Trusted.setmetatable({}, { __mode = 'k' })
Trusted.profilerScopeNatives = nil
Trusted.resolveProfilerScopeNatives = function()
    if Trusted.profilerScopeNatives ~= nil then return Trusted.profilerScopeNatives end
    -- Bootstrap captures come first. The `_G` fallback exists only for the case where this file is
    -- loaded without that bootstrap block having run; inside the hardened chunk it resolves nil.
    local enter, exit = Trusted.ProfilerEnterScope, Trusted.ProfilerExitScope
    local ok = true
    if Trusted.type(enter) ~= 'function' or Trusted.type(exit) ~= 'function' then
        ok, enter, exit = Trusted.pcall(function()
            return _G.ProfilerEnterScope, _G.ProfilerExitScope
        end)
    end
    if ok and Trusted.type(enter) == 'function' and Trusted.type(exit) == 'function' then
        Trusted.profilerScopeNatives = { enter = enter, exit = exit }
    else
        -- Say so loudly instead of no-opping. A silent failure here costs a full record/view/
        -- download cycle before anyone notices the trace is unusable.
        Trusted.profilerScopeNatives = false
        if Trusted.type(Trusted.print) == 'function' then
            Trusted.pcall(Trusted.print,
                '^1[Wails-PROFILER]^7 ProfilerEnterScope/ExitScope unavailable - scopes disabled')
        end
    end
    return Trusted.profilerScopeNatives
end
Trusted.profilerScopeBegin = function(name)
    local natives = Trusted.resolveProfilerScopeNatives()
    if not natives then return end
    if not Trusted.pcall(natives.enter, name) then return end
    -- Latch the End gate only once a scope has actually opened, so Ends can drain a Begin that
    -- happened before the switch was turned back off.
    Trusted.PROFILER_SCOPES_ANY = true
    local co = Trusted.coroutine.running and Trusted.coroutine.running() or nil
    if co then Trusted.profilerScopeDepth[co] = (Trusted.profilerScopeDepth[co] or 0) + 1 end
end
Trusted.profilerScopeEnd = function()
    local co = Trusted.coroutine.running and Trusted.coroutine.running() or nil
    local depth = co and Trusted.profilerScopeDepth[co] or 0
    if depth <= 0 then return end
    local natives = Trusted.resolveProfilerScopeNatives()
    if not natives then return end
    if not Trusted.pcall(natives.exit) then return end
    Trusted.profilerScopeDepth[co] = depth - 1
end

-- Detection code must never obtain a native through the compatibility-facing
-- Wails.Native proxy. That proxy intentionally has a disposable public backing
-- so integrations cannot reach the real snapshot, but a pre-captured debug
-- primitive could still replace one public entry for a single detection tick
-- and restore it before the watchdog observes the change. Keep this accessor
-- lexical and read only from the bootstrap-pinned table instead. It deliberately
-- returns no raw table, bridge, or mutable compatibility object to callers.
-- LPH_JIT_MAX for the same reason as the fence and the two watchdogs: high-frequency shared
-- infrastructure with no detection semantics of its own. This is a table read plus a type check,
-- and it is reached from 114 direct call sites plus every single native() call in the client -
-- easily the most executed function in the chunk. JIT keeps it inside the VM (so it is not plain
-- readable bytecode an attacker can locate and stub out, which is exactly what a devirtualized
-- native accessor would be); it only drops the per-opcode security passes.
local privatePinnedNative = LPH_JIT_MAX(function(name)
    local fn = protectedDynamicFunctions[name]
    if Trusted.type(fn) ~= 'function' then return nil end
    return fn
end)

local MAX_LATCHED_TAMPER_FINDINGS = 16
local MAX_HEARTBEAT_TAMPER_REASON_LENGTH = 160
local MAX_HEARTBEAT_DETECTION_TYPE_LENGTH = 48
local MAX_HEARTBEAT_DETECTION_REASON_LENGTH = 96
local MAX_PENDING_DETECTION_REPORTS = 8
local latchedTamperFindings = {}
local latchedTamperSet = {}
local pendingTamperFindings = {}
local pendingTamperSet = {}
-- A blocked call outside a Wails-owned coroutine is useful telemetry and reaches the server's
-- containment carrier immediately. It is not, by itself, durable evidence of an overwrite: Cfx
-- callback scheduling and a resource regression can produce the same stack shape. Do not copy
-- this context into the heartbeat's terminal finding field, which used to turn a blocked call into
-- a generic reconnect for a legitimate player.
local pendingDetectionReports = {}
local pendingDetectionReportSet = {}
local detectionReportAlreadySent = false
local trustedDetectionReportAlreadySent = false
local liveStateCounter = 0
-- Declared before the heartbeat detection-witness helpers so every fallback report is bound to
-- the exact Panel policy snapshot under which the local finding was raised. The actual config
-- tables live in the main block further below; only these scalar revision cells must be visible
-- this early.
local detectionConfigRevision = 0
local trustedDetectionConfigRevision = 0
local gameplayProofRevision = 0
local trustedGameplayProofRevision = 0
local securityThreadPulses = {
    heartbeat = 0,
    chunkEnvironment = 0,
    globalWatchdog = 0,
    nativeExecWatchdog = 0,
    nativeCrossCheck = 0,
    gameplayThread = 0,
    gameplayDecision = 0,
    -- Keep the heartbeat wire format stable while proving every independent gameplay worker.
    -- `gameplayThread` advances only after every worker below advanced at least once; stopping a
    -- single detector therefore stalls the authenticated aggregate instead of being hidden by the
    -- remaining workers.
    gameplayWorkers = {
        nativeInvariant = { pulse = 0, committed = 0 },
        vanity = { pulse = 0, committed = 0 },
        legacyLocalGuard = { pulse = 0, committed = 0 },
        executorSampler = { pulse = 0, committed = 0 },
        legacyMain = { pulse = 0, committed = 0 },
        aimBot = { pulse = 0, committed = 0 },
        luaMenu = { pulse = 0, committed = 0 },
        noClipV1V15 = { pulse = 0, committed = 0 },
        noClipLegacy = { pulse = 0, committed = 0 },
        antiPlayerCrasher = { pulse = 0, committed = 0 },
        resourceLiveness = { pulse = 0, committed = 0 },
    },
    nativeWatch = 0,
    nativeWatchGeneration = 0,
    latchedHardTamperFinding = nil,
}
-- Mandatory honeypots can fire while this freshly restarted resource is still waiting for
-- wails:init. Keep exactly one private capsule: a mutable field on securityThreadPulses could be
-- cleared with one rawset after the honeypot fired, erasing the only pre-session witness. The
-- issued/consumed pair and the capsule's duplicated scalar snapshot make a one-cell mutation
-- detectable while keeping the latch strictly bounded.
local setPreReadyMandatoryReport, takePreReadyMandatoryReport = (function()
    local issued = 0
    local consumed = 0
    local capsule = nil

    local function createCapsule(generation, reason)
        local reader = (function(readerGeneration, readerReason)
            return function() return readerGeneration, readerReason end
        end)(generation, reason)
        return (function(expectedReader, expectedGeneration, expectedReason)
            return function()
                local currentGeneration, currentReason = reader()
                return currentGeneration, currentReason,
                    reader == expectedReader
                    and currentGeneration == expectedGeneration
                    and currentReason == expectedReason
            end
        end)(reader, generation, reason)
    end

    local function setReport(reason)
            local runningThread = Trusted.coroutine.running and Trusted.coroutine.running() or nil
            if not runningThread or Trusted.WailsCoroutines[runningThread] ~= true then
                if reportTamper then reportTamper('execution-context', 'pre-ready-report-set') end
                return false
            end
            if issued ~= consumed then return true end
            if Trusted.type(reason) ~= 'string' then return false end
            issued = issued + 1
            capsule = createCapsule(issued, Trusted.string.sub(reason, 1, 256))
            return true
    end

    local function takeReport()
        -- Consuming the only pre-ready honeypot witness is privileged. The public BanPlayer
        -- closure necessarily reaches the setter; keep the consumer in a separate closure so that
        -- recursive inspection of the public report path cannot invoke it at all.
        if Trusted.type(isAuthoritativeServerEvent) ~= 'function'
            or not isAuthoritativeServerEvent('pre-ready-mandatory-report-take')
        then
            return issued ~= consumed, nil, false
        end

        local pending = issued ~= consumed
        if not pending then
            return false, nil, capsule == nil and issued == consumed
        end
        if issued ~= consumed + 1 or Trusted.type(capsule) ~= 'function' then
            return true, nil, false
        end
        local ok, generation, storedReason, intact = Trusted.pcall(capsule)
        if not ok or intact ~= true or generation ~= issued
            or Trusted.type(storedReason) ~= 'string'
        then
            return true, nil, false
        end
        consumed = issued
        capsule = nil
        return true, storedReason, true
    end
    return setReport, takeReport
end)()
-- Scheduling is not liveness. Each worker is declared synchronously while this chunk registers its
-- thread, bound to the real scheduler coroutine before its body starts, and receives exactly one
-- private cycle ticket after every trusted yield. Commit consumes that ticket before it can advance
-- the heartbeat pulse. This closes both direct/out-of-band pulse forgery and a non-tail fake-Wait
-- which calls the genuine helper, installs a one-shot fake decision after it returns, then restores
-- every visible identity before the old completion fence ran.
-- PRESET(FAST) for the whole cycle block, inherited by every function defined inside it. This is
-- the most frequently executed shared machinery in the client: the three hot detections alone put
-- roughly 35 fence passes per second through it, and each pass does five-way majority votes,
-- capsule reads across three tables and three freshly materialized capsules on commit. Under the
-- default preset that measured ~10x the unobfuscated cost (0.5ms -> 5.4ms peak in resmon,
-- 2026-08-30).
-- FAST lowers the bytecode security passes, it does NOT disable virtualization - everything here
-- still runs inside the VM. That is a deliberately small concession compared to the alternative
-- that was on the table (reverting the whole resource to Luraph v14, whose older VM has far more
-- public devirtualizer/string-dumper coverage). The detection BODIES are intentionally left at the
-- default preset: they are what an attacker most wants to read, and no measurement yet shows they
-- are the bottleneck.
local waitForGameplayDetection, commitGameplayDetection = (LPH_JIT_MAX(function()
    local ownersA, ownersB, ownersC = {}, {}, {}
    local pendingA, pendingB, pendingC = {}, {}, {}
    local progressA, progressB, progressC = {}, {}, {}
    local sequenceA, sequenceB, sequenceC = 0, 0, 0
    local aggregateA, aggregateB, aggregateC = 0, 0, 0
    -- Cheap hint for "every worker has ticked since the last aggregate commit", maintained
    -- incrementally by the two places that can change it: a worker's own pulse advance in commitFn,
    -- and the commit sweep's reset. It exists because the authoritative answer used to be recomputed
    -- by rescanning all eleven progress capsules on EVERY crossing - twelve readProgress calls, each
    -- with three rawgets and three pcalls - to produce a boolean that, by construction, can only
    -- become true as often as the SLOWEST worker ticks. luaMenu waits 8.5-11.5s, so roughly 0.1
    -- times a second against ~35 crossings.
    --
    -- It is a hint and never an authority: the aggregate pulse is only ever advanced on a crossing
    -- where the full eleven-call scan actually ran and itself returned allAdvanced. A wrong counter
    -- can therefore only make the aggregate advance LATER, never earlier and never spuriously, and
    -- the scan overwrites it whenever it runs. That is the whole safety argument for it.
    local advancedWorkers, advancedWorkerCount = {}, 0
    local rosterScanCountdown = 0
    -- Identity of the public gameplayWorkers mirror as of the last completed roster walk. Replacing
    -- that table with a one-worker subset is the concrete shrink attack the walk exists to undo, and
    -- undoing it one crossing later is not good enough - so a swapped table forces the walk on the
    -- spot instead of waiting for the cadence. One reference comparison per crossing buys back the
    -- exact guarantee the cadence would otherwise have weakened.
    local knownWorkerMirrors = nil

    local function readTriplet(tableA, tableB, tableC, workerName)
        local capsuleA = Trusted.rawget(tableA, workerName)
        local capsuleB = Trusted.rawget(tableB, workerName)
        local capsuleC = Trusted.rawget(tableC, workerName)
        if capsuleA == nil and capsuleB == nil and capsuleC == nil then
            return nil, nil, nil, nil, false, true
        end

        local function decode(capsule)
            if Trusted.type(capsule) ~= 'function' then return false end
            local ok, nameValue, threadValue, callerValue, generationValue = Trusted.pcall(capsule)
            if not ok or nameValue ~= workerName or Trusted.type(callerValue) ~= 'function'
                or Trusted.type(generationValue) ~= 'number'
                or generationValue ~= Trusted.math.floor(generationValue)
                or generationValue < 0 or generationValue > 2147483646
            then
                return false
            end
            return true, nameValue, threadValue, callerValue, generationValue
        end

        local validA, nameA, threadA, callerA, generationA = decode(capsuleA)
        local validB, nameB, threadB, callerB, generationB = decode(capsuleB)
        local validC, nameC, threadC, callerC, generationC = decode(capsuleC)
        local function same(validLeft, nameLeft, threadLeft, callerLeft, generationLeft,
                            validRight, nameRight, threadRight, callerRight, generationRight)
            return validLeft == true and validRight == true
                and nameLeft == nameRight and threadLeft == threadRight
                and callerLeft == callerRight and generationLeft == generationRight
        end

        local nameValue, threadValue, callerValue, generationValue
        if same(validA, nameA, threadA, callerA, generationA,
                validB, nameB, threadB, callerB, generationB) then
            nameValue, threadValue, callerValue, generationValue = nameA, threadA, callerA, generationA
        elseif same(validA, nameA, threadA, callerA, generationA,
                validC, nameC, threadC, callerC, generationC) then
            nameValue, threadValue, callerValue, generationValue = nameA, threadA, callerA, generationA
        elseif same(validB, nameB, threadB, callerB, generationB,
                validC, nameC, threadC, callerC, generationC) then
            nameValue, threadValue, callerValue, generationValue = nameB, threadB, callerB, generationB
        else
            return nil, nil, nil, nil, true, false
        end

        local fullyIntact = same(validA, nameA, threadA, callerA, generationA,
            true, nameValue, threadValue, callerValue, generationValue)
            and same(validB, nameB, threadB, callerB, generationB,
                true, nameValue, threadValue, callerValue, generationValue)
            and same(validC, nameC, threadC, callerC, generationC,
                true, nameValue, threadValue, callerValue, generationValue)
        if not fullyIntact then
            -- Declared in the branch that uses it, not at the top of the body. A clean client
            -- never repairs, so the top-level form allocated a closure on every single read and
            -- threw it away: twelve of those per commit crossing once captureProgress walks the
            -- roster. Construction is still PER CALL, which is the property the comment in
            -- readProgress is about - a persistent shared constructor would be a one-cell
            -- authority. Moving it later in the same call changes nothing about that.
            local function materializeCycle(nameValue2, threadValue2, callerValue2, generationValue2)
                return function() return nameValue2, threadValue2, callerValue2, generationValue2 end
            end
            Trusted.rawset(tableA, workerName, materializeCycle(
                nameValue, threadValue, callerValue, generationValue
            ))
            Trusted.rawset(tableB, workerName, materializeCycle(
                nameValue, threadValue, callerValue, generationValue
            ))
            Trusted.rawset(tableC, workerName, materializeCycle(
                nameValue, threadValue, callerValue, generationValue
            ))
        end
        return nameValue, threadValue, callerValue, generationValue, true, fullyIntact
    end

    local function readProgress(workerName)
        local capsuleA = Trusted.rawget(progressA, workerName)
        local capsuleB = Trusted.rawget(progressB, workerName)
        local capsuleC = Trusted.rawget(progressC, workerName)
        if capsuleA == nil and capsuleB == nil and capsuleC == nil then
            return nil, nil, false, true, true
        end

        local function decode(capsule)
            if Trusted.type(capsule) ~= 'function' then return false end
            local ok, nameValue, pulseValue, committedValue = Trusted.pcall(capsule)
            if not ok or nameValue ~= workerName
                or Trusted.type(pulseValue) ~= 'number'
                or pulseValue ~= Trusted.math.floor(pulseValue)
                or pulseValue < 0 or pulseValue > 2147483646
                or Trusted.type(committedValue) ~= 'number'
                or committedValue ~= Trusted.math.floor(committedValue)
                or committedValue < 0 or committedValue > pulseValue
            then
                return false
            end
            return true, pulseValue, committedValue
        end

        local validA, pulseA, committedA = decode(capsuleA)
        local validB, pulseB, committedB = decode(capsuleB)
        local validC, pulseC, committedC = decode(capsuleC)
        local pulse, committed
        if validA and validB and pulseA == pulseB and committedA == committedB then
            pulse, committed = pulseA, committedA
        elseif validA and validC and pulseA == pulseC and committedA == committedC then
            pulse, committed = pulseA, committedA
        elseif validB and validC and pulseB == pulseC and committedB == committedC then
            pulse, committed = pulseB, committedB
        else
            return nil, nil, true, false, false
        end

        local canonicalIntact = validA and validB and validC
            and pulseA == pulse and pulseB == pulse and pulseC == pulse
            and committedA == committed and committedB == committed and committedC == committed
        if not canonicalIntact then
            -- Construction stays inside the non-yielding read operation, and stays PER CALL: a
            -- persistent shared constructor would itself be a one-cell authority - replacing it
            -- once could make every repaired roster entry agree on attacker-selected progress
            -- while all outer function identities stayed clean. It is declared here rather than at
            -- the top of the body only because this is the sole branch that uses it and a clean
            -- client never reaches it; the top-level form allocated and discarded a closure on
            -- every read, twelve times per commit crossing once captureProgress walks the roster.
            local function materializeProgress(nameValue, pulseValue, committedValue)
                return function() return nameValue, pulseValue, committedValue end
            end
            Trusted.rawset(progressA, workerName, materializeProgress(workerName, pulse, committed))
            Trusted.rawset(progressB, workerName, materializeProgress(workerName, pulse, committed))
            Trusted.rawset(progressC, workerName, materializeProgress(workerName, pulse, committed))
        end

        local workers = Trusted.rawget(securityThreadPulses, 'gameplayWorkers')
        local mirrorIntact = Trusted.type(workers) == 'table'
        if not mirrorIntact then
            workers = {}
            Trusted.rawset(securityThreadPulses, 'gameplayWorkers', workers)
        end
        local mirror = Trusted.rawget(workers, workerName)
        if Trusted.type(mirror) ~= 'table'
            or Trusted.rawget(mirror, 'pulse') ~= pulse
            or Trusted.rawget(mirror, 'committed') ~= committed
        then
            Trusted.rawset(workers, workerName, { pulse = pulse, committed = committed })
            mirrorIntact = false
        end
        return pulse, committed, true, canonicalIntact, mirrorIntact
    end

    local function registerOwner(operation, workerName, runningThread, caller)
        local function materializeCycle(nameValue, threadValue, callerValue, generationValue)
            return function() return nameValue, threadValue, callerValue, generationValue end
        end
        local function materializeProgress(nameValue, pulseValue, committedValue)
            return function() return nameValue, pulseValue, committedValue end
        end
        local knownWorker = workerName == 'nativeInvariant' or workerName == 'vanity'
            or workerName == 'legacyLocalGuard' or workerName == 'executorSampler'
            or workerName == 'legacyMain'
            or workerName == 'aimBot' or workerName == 'luaMenu'
            or workerName == 'noClipV1V15' or workerName == 'noClipLegacy'
            or workerName == 'antiPlayerCrasher'
            or workerName == 'resourceLiveness'
        if not knownWorker or Trusted.type(caller) ~= 'function' then return false end
        local _, ownerThread, ownerCaller, generation, present, intact =
            readTriplet(ownersA, ownersB, ownersC, workerName)
        if operation == 'declare' then
            local _, _, progressPresent, progressIntact = readProgress(workerName)
            if present or progressPresent or progressIntact ~= true then return false end
            Trusted.rawset(ownersA, workerName, materializeCycle(workerName, false, caller, 0))
            Trusted.rawset(ownersB, workerName, materializeCycle(workerName, false, caller, 0))
            Trusted.rawset(ownersC, workerName, materializeCycle(workerName, false, caller, 0))
            Trusted.rawset(progressA, workerName, materializeProgress(workerName, 0, 0))
            Trusted.rawset(progressB, workerName, materializeProgress(workerName, 0, 0))
            Trusted.rawset(progressC, workerName, materializeProgress(workerName, 0, 0))
            return true
        end
        if operation ~= 'bind' or not present or intact ~= true or ownerThread ~= false
            or ownerCaller ~= caller or generation ~= 0 or runningThread == nil
        then
            return false
        end
        Trusted.rawset(ownersA, workerName, materializeCycle(workerName, runningThread, caller, 0))
        Trusted.rawset(ownersB, workerName, materializeCycle(workerName, runningThread, caller, 0))
        Trusted.rawset(ownersC, workerName, materializeCycle(workerName, runningThread, caller, 0))
        return true
    end
    Trusted.rawset(threadRuntime, 'registerGameplayWorkerOwner', registerOwner)

    -- Hoisted out of the per-call body and given an agreement fast path. It used to be rebuilt as a
    -- fresh closure on every fence crossing and then run three times per crossing (fence, owner,
    -- pending reader), which is a closure allocation plus ~75 virtualized operations before any
    -- worker does anything - measured at ~0.8ms per crossing across twelve workers.
    --
    -- The fast path is exact, not an approximation: five equal values necessarily elect that value
    -- with five votes in the tally below. Anything else falls through to the unchanged tally, so a
    -- genuine disagreement is counted and reported exactly as before.
    local function gameplayMajorityFive(valueA, valueB, valueC, valueD, valueE)
        if valueA == valueB and valueA == valueC and valueA == valueD and valueA == valueE then
            return valueA, 5
        end
        local candidate, balance = valueA, 1
        if valueB == candidate then balance = balance + 1 else balance = balance - 1 end
        if balance == 0 then candidate, balance = valueB, 1 end
        if valueC == candidate then balance = balance + 1 else balance = balance - 1 end
        if balance == 0 then candidate, balance = valueC, 1 end
        if valueD == candidate then balance = balance + 1 else balance = balance - 1 end
        if balance == 0 then candidate, balance = valueD, 1 end
        if valueE == candidate then balance = balance + 1 else balance = balance - 1 end
        local votes = (valueA == candidate and 1 or 0) + (valueB == candidate and 1 or 0)
            + (valueC == candidate and 1 or 0) + (valueD == candidate and 1 or 0)
            + (valueE == candidate and 1 or 0)
        return candidate, votes
    end

    -- The owner validator's own vote, kept separate from gameplayMajorityFive above on purpose.
    --
    -- This is an exact, allocation-free restatement of the per-call table plus 5x5 nested loop the
    -- validator used to run: tally each of the five candidates by scanning all five, keep the
    -- highest tally, first index wins a tie. Same 25 comparisons, none of the 50 table indices and
    -- none of the per-call table.
    --
    -- It is NOT gameplayMajorityFive, and that is deliberate. The two do not agree: that one's
    -- balance/candidate walk assigns the CURRENT element when the balance hits zero where
    -- Boyer-Moore assigns the NEXT one, so it misses a genuine 3-of-5 majority in the arrangements
    -- GGXXG, GXGXG and GXXGG (it elects the 2-vote value, its exact recount then returns 2, and
    -- the >=3 gate fails). That is fail-closed - the recount means it can never hand back a
    -- minority value as if it had a majority, so a 3-of-5 tampered set reports tamper and errors
    -- the fence instead of repairing and continuing - but it is not what the validator did before,
    -- and making the two agree would change what happens under tampering rather than how fast it
    -- happens. Left alone here; see the note handed to the owner.
    local function ownerMajorityFive(valueA, valueB, valueC, valueD, valueE)
        if valueA == valueB and valueA == valueC and valueA == valueD and valueA == valueE then
            return valueA, 5
        end
        local votesA = (valueA == valueA and 1 or 0) + (valueB == valueA and 1 or 0)
            + (valueC == valueA and 1 or 0) + (valueD == valueA and 1 or 0)
            + (valueE == valueA and 1 or 0)
        local votesB = (valueA == valueB and 1 or 0) + (valueB == valueB and 1 or 0)
            + (valueC == valueB and 1 or 0) + (valueD == valueB and 1 or 0)
            + (valueE == valueB and 1 or 0)
        local votesC = (valueA == valueC and 1 or 0) + (valueB == valueC and 1 or 0)
            + (valueC == valueC and 1 or 0) + (valueD == valueC and 1 or 0)
            + (valueE == valueC and 1 or 0)
        local votesD = (valueA == valueD and 1 or 0) + (valueB == valueD and 1 or 0)
            + (valueC == valueD and 1 or 0) + (valueD == valueD and 1 or 0)
            + (valueE == valueD and 1 or 0)
        local votesE = (valueA == valueE and 1 or 0) + (valueB == valueE and 1 or 0)
            + (valueC == valueE and 1 or 0) + (valueD == valueE and 1 or 0)
            + (valueE == valueE and 1 or 0)
        local value, votes = valueA, votesA
        if votesB > votes then value, votes = valueB, votesB end
        if votesC > votes then value, votes = valueC, votesC end
        if votesD > votes then value, votes = valueD, votesD end
        if votesE > votes then value, votes = valueE, votesE end
        return value, votes
    end

    local function makeOwnerValidator(readerA, readerB, readerC, readerD, readerE)
        -- The boundary captures this validator five times, while the validator itself keeps five
        -- independently repairable reader references. This closes both levels of the former
        -- single-cell authority: the caller cannot replace the validator, nor can it replace the
        -- triplet reader used by an otherwise genuine validator, without losing the majority.
        return function(workerName, runningThread, caller)
            -- Exhaustively verified against the loop it replaces over all 3125 five-slot patterns
            -- (scripts/test-wails-security.mjs): same gate outcome, same elected reader whenever
            -- the gate passes, same repair/tamper-report branch.
            local tripletReader, readerVotes = ownerMajorityFive(
                readerA, readerB, readerC, readerD, readerE
            )
            if readerVotes < 3 or Trusted.type(tripletReader) ~= 'function' then return false end
            if readerA ~= tripletReader or readerB ~= tripletReader or readerC ~= tripletReader
                or readerD ~= tripletReader or readerE ~= tripletReader
            then
                readerA, readerB, readerC, readerD, readerE = tripletReader, tripletReader,
                    tripletReader, tripletReader, tripletReader
                if reportTamper then
                    reportTamper('wails-private-state-leak', 'gameplay-owner-reader')
                end
            end
            local _, ownerThread, ownerCaller, generation, present, intact =
                tripletReader(ownersA, ownersB, ownersC, workerName)
            -- The coroutine is the authority here, not the call stack. `ownerCaller` is the genuine
            -- worker function, handed to declare/bind inside the private scheduler wrapper. The
            -- fence can only offer what debug.getinfo(2) reports, and under a virtualizing
            -- obfuscator that is the VM's dispatch closure, never this file's worker function.
            -- Requiring the two to be equal did not make this stronger, it made it unsatisfiable on
            -- every obfuscated build (Luraph v15, 2026-08-29) - the same structural mistake as the
            -- native-provenance check removed on 2026-07-25. Gating it on LPH_OBFUSCATED was
            -- rejected on purpose: that disables the layer for 100% of production traffic.
            -- What still holds: a foreign coroutine cannot match ownerThread, the owner slot must
            -- hold a real registered function, and the fence keeps comparing its OWN caller
            -- observation across wait/resume (pendingCaller below), so a swap inside the thread
            -- between those two points stays visible - that comparison uses one mechanism on both
            -- sides. What is knowingly given up: noticing that a different function inside the
            -- already-owned coroutine entered the fence at all.
            return present and intact == true and generation == 0
                and Trusted.type(ownerCaller) == 'function'
                and ownerThread == runningThread
        end
    end
    local waitOwnerValidator = makeOwnerValidator(
        readTriplet, readTriplet, readTriplet, readTriplet, readTriplet
    )
    local commitOwnerValidator = makeOwnerValidator(
        readTriplet, readTriplet, readTriplet, readTriplet, readTriplet
    )

    local function runAuthorityFence(context)
        local fenceA = Trusted.rawget(privateInternalApis, 'LegacyDetectionAuthorityFence')
        local fenceB = Trusted.rawget(trustedDebugReferenceBaseline, 'legacyDetectionAuthorityFence')
        local fenceC = Trusted.rawget(nativeSnapshot, '__wailsLegacyDetectionAuthorityFence')
        if fenceA == nil and fenceB == nil and fenceC == nil then return true end
        local authorityFence = nil
        if fenceA == fenceB or fenceA == fenceC then
            authorityFence = fenceA
        elseif fenceB == fenceC then
            authorityFence = fenceB
        end
        if Trusted.type(authorityFence) ~= 'function' then
            if reportTamper then
                reportTamper('wails-private-state-leak', 'legacy-authority-fence-majority')
            end
            return false
        end
        if fenceA ~= authorityFence or fenceB ~= authorityFence or fenceC ~= authorityFence then
            Trusted.rawset(privateInternalApis, 'LegacyDetectionAuthorityFence', authorityFence)
            Trusted.rawset(trustedDebugReferenceBaseline, 'legacyDetectionAuthorityFence', authorityFence)
            Trusted.rawset(nativeSnapshot, '__wailsLegacyDetectionAuthorityFence', authorityFence)
            if reportTamper then
                reportTamper('wails-private-state-leak', 'legacy-authority-fence-mirror')
            end
        end
        local fenceOk, fenceResult = Trusted.pcall(authorityFence, context)
        if not fenceOk or fenceResult ~= true then
            reportScriptError('legacy-authority-fence:' .. Trusted.tostring(context), fenceResult)
            return false
        end
        return true
    end

    local function readAggregatePulse()
        local aggregate = nil
        if aggregateA == aggregateB or aggregateA == aggregateC then
            aggregate = aggregateA
        elseif aggregateB == aggregateC then
            aggregate = aggregateB
        end
        local intact = Trusted.type(aggregate) == 'number'
            and aggregate == Trusted.math.floor(aggregate) and aggregate >= 0
            and aggregateA == aggregate and aggregateB == aggregate and aggregateC == aggregate
        if Trusted.type(aggregate) ~= 'number' or aggregate ~= Trusted.math.floor(aggregate)
            or aggregate < 0
        then
            return nil, false
        end
        if not intact then
            aggregateA, aggregateB, aggregateC = aggregate, aggregate, aggregate
        end
        if securityThreadPulses.gameplayThread ~= aggregate then
            securityThreadPulses.gameplayThread = aggregate
            intact = false
        end
        return aggregate, intact
    end
    Trusted.rawset(privateInternalApis, 'GameplayThreadPulseReader', readAggregatePulse)
    Trusted.rawset(trustedDebugReferenceBaseline, 'gameplayThreadPulseReader', readAggregatePulse)
    Trusted.rawset(nativeSnapshot, '__wailsGameplayThreadPulseReader', readAggregatePulse)

    -- Cycle clocks, keyed by worker. waitFn stamps when the fence work starts and when it hands
    -- control back to the worker body; commitFn closes both out. Diagnostics only - a missing or
    -- stale entry simply produces no sample.
    local gameplayCycleClocks = {}

    -- Roster snapshot slots, keyed by worker name and reused across commits. The commit path used
    -- to build a fresh eleven-entry table plus eleven { pulse, committed } tables on every single
    -- crossing, and aimBot alone crosses roughly nine times a second.
    --
    -- Reuse is safe because a slot is never read unless it was written by the same commit: a worker
    -- whose progress could not be captured clears rosterComplete, and that path returns an error
    -- before commitProgress reads anything. These slots also stay private to the capture step - the
    -- public workerMirrors entries are still built fresh, so nothing that outlives the commit can
    -- alias a slot a later commit will overwrite.
    local gameplayRosterSnapshots = {}
    local function gameplayRosterSlot(name)
        local slot = gameplayRosterSnapshots[name]
        if slot == nil then
            slot = { pulse = 0, committed = 0 }
            gameplayRosterSnapshots[name] = slot
        end
        return slot
    end

    -- Every crossing built three strings from the worker name: the fence's own witness label and,
    -- while the temporary profiler instrumentation is in place, one scope name per half. There are
    -- about a dozen distinct worker names for the life of the client, so they are built once each.
    -- The profiler ones matter more than they look: they were concatenated on every crossing even
    -- when nothing was recording, which put the measurement's own cost inside the thing it measures.
    local gameplayCycleLabels = {}
    local function gameplayCycleLabel(workerName, prefix)
        local byPrefix = gameplayCycleLabels[prefix]
        if byPrefix == nil then
            byPrefix = {}
            gameplayCycleLabels[prefix] = byPrefix
        end
        local label = byPrefix[workerName]
        if label == nil then
            label = prefix .. Trusted.tostring(workerName)
            byPrefix[workerName] = label
        end
        return label
    end

    local waitFn = (function(
            fenceA, fenceB, fenceC, fenceD, fenceE,
            ownerA, ownerB, ownerC, ownerD, ownerE,
            pendingReaderA, pendingReaderB, pendingReaderC, pendingReaderD, pendingReaderE
        )
        return function(workerName, duration, resumeOnly)
            if Trusted.type(duration) ~= 'number' then
                return Trusted.error('waitForGameplayDetection requires a duration', 2)
            end
            Trusted.Citizen.Wait(duration)
            -- Trusted.threadPrint(workerName) -- DEBUG-THREADPRINT
            -- DEBUG-PROFILERSCOPE. Skipped for a resume: resourceLiveness re-enters this fence
            -- mid-scan and commits only once, so opening a second scope there would never be
            -- balanced. The resumed work stays inside the scope its first pass opened.
            if not resumeOnly then
                if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin(gameplayCycleLabel(workerName, 'wails-fence:')) end
            end
            -- Trusted.profilingActive mirrors nativeWatchExpectedEnabled, which is declared far
            -- below this block and cannot be read from here. It replaces a call to
            -- clientProfiler.active() with a field read, and - more to the point - lets the whole
            -- clock bookkeeping be skipped while profiling is off, which is how this ships. The
            -- clock is only ever consumed by clientProfiler.record, and that no-ops on the same
            -- flag, so a missing clock is exactly equivalent to a clock nobody reads. commitFn
            -- already guards on `commitClock and ...`, so a nil entry there takes the same path.
            local cycleClock = nil
            if Trusted.profilingActive == true then
                cycleClock = gameplayCycleClocks[workerName]
                if not cycleClock then
                    cycleClock = { fenceStartedAt = 0, bodyStartedAt = 0 }
                    gameplayCycleClocks[workerName] = cycleClock
                end
                cycleClock.fenceStartedAt = readClientTimer()
                cycleClock.bodyStartedAt = 0
            end
            local callerInfo = Trusted.debug.getinfo(2, 'f')
            local caller = Trusted.type(callerInfo) == 'table' and callerInfo.func or nil
            local runningThread = Trusted.coroutine.running and Trusted.coroutine.running() or nil

            local fence, fenceVotes = gameplayMajorityFive(fenceA, fenceB, fenceC, fenceD, fenceE)
            if fenceVotes < 3 or Trusted.type(fence) ~= 'function'
                or fence(gameplayCycleLabel(workerName, 'worker:')) ~= true
            then
                if reportTamper then
                    reportTamper('wails-private-state-leak', 'gameplay-cycle-fence:'
                        .. Trusted.tostring(workerName))
                end
                return Trusted.error('gameplay detection authority fence failed', 2)
            end
            if fenceA ~= fence or fenceB ~= fence or fenceC ~= fence
                or fenceD ~= fence or fenceE ~= fence
            then
                fenceA, fenceB, fenceC, fenceD, fenceE = fence, fence, fence, fence, fence
                if reportTamper then
                    reportTamper('wails-private-state-leak', 'gameplay-cycle-fence-reference')
                end
            end
            local ownerValidator, ownerVotes = gameplayMajorityFive(ownerA, ownerB, ownerC, ownerD, ownerE)
            local pendingReader, pendingReaderVotes = gameplayMajorityFive(
                pendingReaderA, pendingReaderB, pendingReaderC, pendingReaderD, pendingReaderE
            )
            if ownerVotes >= 3 and Trusted.type(ownerValidator) == 'function'
                and (ownerA ~= ownerValidator or ownerB ~= ownerValidator
                    or ownerC ~= ownerValidator or ownerD ~= ownerValidator
                    or ownerE ~= ownerValidator)
            then
                ownerA, ownerB, ownerC, ownerD, ownerE = ownerValidator, ownerValidator,
                    ownerValidator, ownerValidator, ownerValidator
                if reportTamper then
                    reportTamper('wails-private-state-leak', 'gameplay-cycle-owner-reference')
                end
            end
            if pendingReaderVotes >= 3 and Trusted.type(pendingReader) == 'function'
                and (pendingReaderA ~= pendingReader or pendingReaderB ~= pendingReader
                    or pendingReaderC ~= pendingReader or pendingReaderD ~= pendingReader
                    or pendingReaderE ~= pendingReader)
            then
                pendingReaderA, pendingReaderB, pendingReaderC, pendingReaderD, pendingReaderE =
                    pendingReader, pendingReader, pendingReader, pendingReader, pendingReader
                if reportTamper then
                    reportTamper('wails-private-state-leak', 'gameplay-cycle-reader-reference')
                end
            end
            local witnessAccepted = ownerVotes >= 3 and pendingReaderVotes >= 3
                and Trusted.type(ownerValidator) == 'function'
                and Trusted.type(pendingReader) == 'function'
                and ownerValidator(workerName, runningThread, caller) == true
            if witnessAccepted then
                local _, pendingThread, pendingCaller, generation, present, intact =
                    pendingReader(pendingA, pendingB, pendingC, workerName)
                if resumeOnly == true then
                    witnessAccepted = present and intact == true
                        and pendingThread == runningThread and pendingCaller == caller
                        and generation > 0
                else
                    witnessAccepted = not present and intact == true
                    local sequence = nil
                    if sequenceA == sequenceB or sequenceA == sequenceC then
                        sequence = sequenceA
                    elseif sequenceB == sequenceC then
                        sequence = sequenceB
                    end
                    if Trusted.type(sequence) ~= 'number'
                        or sequence ~= Trusted.math.floor(sequence)
                        or sequence < 0 or sequence > 2147483646
                        or sequenceA ~= sequence or sequenceB ~= sequence or sequenceC ~= sequence
                    then
                        witnessAccepted = false
                    end
                    if witnessAccepted then
                        sequence = sequence + 1
                        if sequence > 2147483646 then sequence = 1 end
                        sequenceA, sequenceB, sequenceC = sequence, sequence, sequence
                        -- Constructed here rather than shared across crossings, for the reason
                        -- readProgress states: a persistent shared constructor is itself a
                        -- one-cell authority. Poisoning a per-call local needs a hook active
                        -- inside this non-yielding body on every single crossing; poisoning a
                        -- shared upvalue needs one write and then holds forever, and these three
                        -- capsules ARE the pending-cycle authority. Measured at 1.01x
                        -- (npm run bench:shapes) - the three inner closures below dominate either
                        -- way, so sharing this one bought nothing worth that difference.
                        local function materializeCycle(nameValue, threadValue, callerValue, generationValue)
                            return function() return nameValue, threadValue, callerValue, generationValue end
                        end
                        Trusted.rawset(
                            pendingA, workerName,
                            materializeCycle(workerName, runningThread, caller, sequence)
                        )
                        Trusted.rawset(
                            pendingB, workerName,
                            materializeCycle(workerName, runningThread, caller, sequence)
                        )
                        Trusted.rawset(
                            pendingC, workerName,
                            materializeCycle(workerName, runningThread, caller, sequence)
                        )
                    end
                end
            end
            if witnessAccepted ~= true then
                if reportTamper then
                    reportTamper('wails-private-state-leak', 'gameplay-cycle-witness:'
                        .. Trusted.tostring(workerName))
                end
                return Trusted.error('gameplay cycle witness rejected wait/resume:'
                    .. Trusted.tostring(workerName), 2)
            end
            if cycleClock and cycleClock.fenceStartedAt > 0 then
                local handedBackAt = readClientTimer()
                Trusted.clientProfiler.record('gameplay-cycle', cycleClock.fenceStartedAt)
                cycleClock.bodyStartedAt = handedBackAt
            end
            -- DEBUG-PROFILERSCOPE: fence is done here, the worker body starts. Closing and
            -- reopening splits the trace into the shared authority machinery every worker pays for
            -- and the detection work that is actually specific to this one.
            if not resumeOnly then
                if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end
                if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin(gameplayCycleLabel(workerName, 'wails-body:')) end
            end
            return true
        end
    end)(
        runAuthorityFence, runAuthorityFence, runAuthorityFence, runAuthorityFence, runAuthorityFence,
        waitOwnerValidator, waitOwnerValidator, waitOwnerValidator,
        waitOwnerValidator, waitOwnerValidator,
        readTriplet, readTriplet, readTriplet, readTriplet, readTriplet
    )

    local commitFn = (function(
            fenceA, fenceB, fenceC, fenceD, fenceE,
            ownerA, ownerB, ownerC, ownerD, ownerE,
            pendingReaderA, pendingReaderB, pendingReaderC, pendingReaderD, pendingReaderE,
            progressReaderA, progressReaderB, progressReaderC, progressReaderD, progressReaderE
        )
        return function(workerName, cycleOk, cycleError)
            if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end -- DEBUG-PROFILERSCOPE: closes the wails-body scope
            local commitClock = gameplayCycleClocks[workerName]
            if commitClock and commitClock.bodyStartedAt > 0 then
                Trusted.clientProfiler.record(
                    'gameplay:' .. Trusted.tostring(workerName),
                    commitClock.bodyStartedAt
                )
                commitClock.bodyStartedAt = 0
            end
            local function materializeProgress(nameValue, pulseValue, committedValue)
                return function() return nameValue, pulseValue, committedValue end
            end
            local callerInfo = Trusted.debug.getinfo(2, 'f')
            local caller = Trusted.type(callerInfo) == 'table' and callerInfo.func or nil
            local runningThread = Trusted.coroutine.running and Trusted.coroutine.running() or nil
            -- Uses the single enclosing gameplayMajorityFive rather than the byte-identical private
            -- copy this body used to declare on every commit. waitFn already called the shared one;
            -- only this half still paid a closure per crossing for the same function.
            local ownerValidator, ownerVotes = gameplayMajorityFive(ownerA, ownerB, ownerC, ownerD, ownerE)
            local pendingReader, pendingReaderVotes = gameplayMajorityFive(
                pendingReaderA, pendingReaderB, pendingReaderC, pendingReaderD, pendingReaderE
            )
            local progressReader, progressReaderVotes = gameplayMajorityFive(
                progressReaderA, progressReaderB, progressReaderC, progressReaderD, progressReaderE
            )
            if ownerVotes >= 3 and Trusted.type(ownerValidator) == 'function'
                and (ownerA ~= ownerValidator or ownerB ~= ownerValidator
                    or ownerC ~= ownerValidator or ownerD ~= ownerValidator
                    or ownerE ~= ownerValidator)
            then
                ownerA, ownerB, ownerC, ownerD, ownerE = ownerValidator, ownerValidator,
                    ownerValidator, ownerValidator, ownerValidator
                if reportTamper then
                    reportTamper('wails-private-state-leak', 'gameplay-commit-owner-reference')
                end
            end
            if pendingReaderVotes >= 3 and Trusted.type(pendingReader) == 'function'
                and (pendingReaderA ~= pendingReader or pendingReaderB ~= pendingReader
                    or pendingReaderC ~= pendingReader or pendingReaderD ~= pendingReader
                    or pendingReaderE ~= pendingReader)
            then
                pendingReaderA, pendingReaderB, pendingReaderC, pendingReaderD, pendingReaderE =
                    pendingReader, pendingReader, pendingReader, pendingReader, pendingReader
                if reportTamper then
                    reportTamper('wails-private-state-leak', 'gameplay-commit-reader-reference')
                end
            end
            if progressReaderVotes >= 3 and Trusted.type(progressReader) == 'function'
                and (progressReaderA ~= progressReader or progressReaderB ~= progressReader
                    or progressReaderC ~= progressReader or progressReaderD ~= progressReader
                    or progressReaderE ~= progressReader)
            then
                progressReaderA, progressReaderB, progressReaderC, progressReaderD, progressReaderE =
                    progressReader, progressReader, progressReader, progressReader, progressReader
                if reportTamper then
                    reportTamper('wails-private-state-leak', 'gameplay-progress-reader-reference')
                end
            end
            local _, pendingThread, pendingCaller, generation, present, intact
            if Trusted.type(pendingReader) == 'function' and pendingReaderVotes >= 3 then
                _, pendingThread, pendingCaller, generation, present, intact =
                    pendingReader(pendingA, pendingB, pendingC, workerName)
            end
            if ownerVotes < 3 or Trusted.type(ownerValidator) ~= 'function'
                or ownerValidator(workerName, runningThread, caller) ~= true
                or not present or intact ~= true or pendingThread ~= runningThread
                or pendingCaller ~= caller or generation <= 0
            then
                if reportTamper then
                    reportTamper('wails-private-state-leak', 'gameplay-cycle-commit:'
                        .. Trusted.tostring(workerName))
                end
                return Trusted.error('gameplay cycle commit had no matching owner ticket', 2)
            end
            -- Consume before running the completion fence or error path. A failed detector body may
            -- retry on its next loop; it must not leave a reusable ticket that an extracted helper can
            -- replay out-of-band to manufacture liveness.
            Trusted.rawset(pendingA, workerName, nil)
            Trusted.rawset(pendingB, workerName, nil)
            Trusted.rawset(pendingC, workerName, nil)
            local fence, fenceVotes = gameplayMajorityFive(fenceA, fenceB, fenceC, fenceD, fenceE)
            if fenceVotes < 3 or Trusted.type(fence) ~= 'function'
                or fence(gameplayCycleLabel(workerName, 'completion:')) ~= true
            then
                if reportTamper then
                    reportTamper('wails-private-state-leak', 'gameplay-completion-fence:'
                        .. Trusted.tostring(workerName))
                end
                return Trusted.error('gameplay completion authority fence failed', 2)
            end
            if fenceA ~= fence or fenceB ~= fence or fenceC ~= fence
                or fenceD ~= fence or fenceE ~= fence
            then
                fenceA, fenceB, fenceC, fenceD, fenceE = fence, fence, fence, fence, fence
                if reportTamper then
                    reportTamper('wails-private-state-leak', 'gameplay-completion-fence-reference')
                end
            end
            if cycleOk ~= true then
                reportScriptError('gameplay-worker:' .. Trusted.tostring(workerName), cycleError)
                return false
            end
            if progressReaderVotes < 3 or Trusted.type(progressReader) ~= 'function' then
                if reportTamper then
                    reportTamper('wails-private-state-leak', 'gameplay-progress-reader:'
                        .. Trusted.tostring(workerName))
                end
                return Trusted.error('gameplay worker progress reader lost its majority', 2)
            end
            local pulse, committed, progressPresent, progressCanonicalIntact, progressMirrorIntact =
                progressReader(workerName)
            if not progressPresent or pulse == nil or pulse >= 2147483646 then
                if reportTamper then reportTamper('wails-private-state-leak', 'gameplay-worker-state') end
                return Trusted.error('gameplay worker progress missing', 2)
            end
            if (progressCanonicalIntact ~= true or progressMirrorIntact ~= true) and reportTamper then
                reportTamper('wails-private-state-leak', 'gameplay-worker-progress:'
                    .. Trusted.tostring(workerName))
            end
            pulse = pulse + 1
            Trusted.rawset(progressA, workerName, materializeProgress(workerName, pulse, committed))
            Trusted.rawset(progressB, workerName, materializeProgress(workerName, pulse, committed))
            Trusted.rawset(progressC, workerName, materializeProgress(workerName, pulse, committed))
            local workerMirrors = Trusted.rawget(securityThreadPulses, 'gameplayWorkers')
            if Trusted.type(workerMirrors) ~= 'table' then
                workerMirrors = {}
                Trusted.rawset(securityThreadPulses, 'gameplayWorkers', workerMirrors)
            end
            Trusted.rawset(workerMirrors, workerName, { pulse = pulse, committed = committed })

            -- The public heartbeat table is only a disposable compatibility mirror. Evaluate the
            -- exact fixed roster from three private progress capsules; replacing the live table with
            -- a one-worker subset can no longer shrink the liveness quorum.
            -- This worker just advanced its own pulse above, and readProgress guarantees
            -- committed <= pulse, so after the increment it necessarily holds pulse > committed:
            -- the worker is "advanced" unconditionally at this point.
            if not advancedWorkers[workerName] then
                advancedWorkers[workerName] = true
                advancedWorkerCount = advancedWorkerCount + 1
            end
            -- The eleven literal calls below stay literal and stay sourced from the three private
            -- progress capsules - that is the anti-shrink property the comment above states, and it
            -- is about the SET being fixed in code, not about how often it is walked. Only the
            -- frequency changes: a full walk runs every fourth crossing, and unconditionally
            -- whenever the hint says the aggregate might be ready. Roster loss and mirror drift are
            -- therefore caught within four crossings instead of one (well under a second at aimBot's
            -- cadence) rather than on every single one.
            local rosterScanDue = rosterScanCountdown <= 0
                or advancedWorkerCount >= 11
                or Trusted.rawget(securityThreadPulses, 'gameplayWorkers') ~= knownWorkerMirrors
            rosterScanCountdown = rosterScanDue and 3 or (rosterScanCountdown - 1)
            -- Starts false, not true: a crossing that does not run the walk below must never reach
            -- the aggregate commit. The hint can only bring the walk forward, never stand in for it.
            local allAdvanced = false
            local rosterComplete = true
            local progressDrift = false
            local function captureProgress(name)
                local currentPulse, currentCommitted, currentPresent,
                    canonicalIntact, mirrorIntact = progressReader(name)
                if not currentPresent or currentPulse == nil then
                    rosterComplete = false
                    allAdvanced = false
                    if advancedWorkers[name] then
                        advancedWorkers[name] = nil
                        advancedWorkerCount = advancedWorkerCount - 1
                    end
                    return
                end
                if canonicalIntact ~= true or mirrorIntact ~= true then progressDrift = true end
                local slot = gameplayRosterSlot(name)
                slot.pulse, slot.committed = currentPulse, currentCommitted
                -- The walk is the authority; the hint is reconciled to whatever it observes, and
                -- silently. A disagreement is deliberately NOT a tamper finding: the hint is a
                -- private optimisation cell with no security meaning of its own, and treating a
                -- stale one as evidence would manufacture findings out of ordinary scheduling.
                local workerAdvanced = currentPulse > currentCommitted
                if workerAdvanced ~= (advancedWorkers[name] == true) then
                    advancedWorkers[name] = workerAdvanced or nil
                    advancedWorkerCount = advancedWorkerCount + (workerAdvanced and 1 or -1)
                end
                if not workerAdvanced then allAdvanced = false end
            end
            if rosterScanDue then
                allAdvanced = true
                captureProgress('nativeInvariant')
                captureProgress('vanity')
                captureProgress('legacyLocalGuard')
                captureProgress('executorSampler')
                captureProgress('legacyMain')
                captureProgress('aimBot')
                captureProgress('luaMenu')
                captureProgress('noClipV1V15')
                captureProgress('noClipLegacy')
                captureProgress('antiPlayerCrasher')
                captureProgress('resourceLiveness')
                if not rosterComplete then
                    if reportTamper then reportTamper('wails-private-state-leak', 'gameplay-roster') end
                    return Trusted.error('gameplay worker roster incomplete', 2)
                end
                if progressDrift and reportTamper then
                    reportTamper('wails-private-state-leak', 'gameplay-progress-mirror')
                end
                -- Re-read rather than reuse the value tested above: readProgress rebuilds this
                -- table when it finds a non-table, so the identity that matters is the one the
                -- completed walk left behind.
                knownWorkerMirrors = Trusted.rawget(securityThreadPulses, 'gameplayWorkers')
            end
            if allAdvanced then
                local function commitProgress(name)
                    local snapshot = gameplayRosterSnapshots[name]
                    Trusted.rawset(
                        progressA, name,
                        materializeProgress(name, snapshot.pulse, snapshot.pulse)
                    )
                    Trusted.rawset(
                        progressB, name,
                        materializeProgress(name, snapshot.pulse, snapshot.pulse)
                    )
                    Trusted.rawset(
                        progressC, name,
                        materializeProgress(name, snapshot.pulse, snapshot.pulse)
                    )
                    Trusted.rawset(
                        workerMirrors, name,
                        { pulse = snapshot.pulse, committed = snapshot.pulse }
                    )
                    -- committed now equals pulse, so this worker is no longer advanced. Mirrors
                    -- the reset into the hint. antiPlayerCrasher is deliberately absent from the
                    -- ten calls below, exactly as it was before this change - see the note handed
                    -- to the owner about that asymmetry. It is preserved here, not introduced.
                    if advancedWorkers[name] then
                        advancedWorkers[name] = nil
                        advancedWorkerCount = advancedWorkerCount - 1
                    end
                end
                commitProgress('nativeInvariant')
                commitProgress('vanity')
                commitProgress('legacyLocalGuard')
                commitProgress('executorSampler')
                commitProgress('legacyMain')
                commitProgress('aimBot')
                commitProgress('luaMenu')
                commitProgress('noClipV1V15')
                commitProgress('noClipLegacy')
                commitProgress('resourceLiveness')
                local aggregate, aggregateIntact = readAggregatePulse()
                if aggregate == nil then
                    if reportTamper then
                        reportTamper('wails-private-state-leak', 'gameplay-aggregate-majority')
                    end
                    return Trusted.error('gameplay aggregate pulse lost its majority', 2)
                end
                if aggregateIntact ~= true and reportTamper then
                    reportTamper('wails-private-state-leak', 'gameplay-aggregate-mirror')
                end
                aggregate = aggregate + 1
                aggregateA, aggregateB, aggregateC = aggregate, aggregate, aggregate
                securityThreadPulses.gameplayThread = aggregate
            end
            return true
        end
    end)(
        runAuthorityFence, runAuthorityFence, runAuthorityFence, runAuthorityFence, runAuthorityFence,
        commitOwnerValidator, commitOwnerValidator, commitOwnerValidator,
        commitOwnerValidator, commitOwnerValidator,
        readTriplet, readTriplet, readTriplet, readTriplet, readTriplet,
        readProgress, readProgress, readProgress, readProgress, readProgress
    )
    return waitFn, commitFn
end))()
-- No internal detection code needs the compatibility-facing Wait function any longer. Do not retain
-- an otherwise unnecessary public timing hook for a same-context executor to interpose on.
updatePublicNativeEntry('Wait', Trusted.PublicSurface.deny)
local MAX_PENDING_LIVE_STATE_DEVLOGS = 8
local MAX_LIVE_STATE_DEVLOG_MESSAGE_LENGTH = 512
-- Mirrors the server's single DEV switch, delivered in the wails:init envelope. Everything the
-- client wants to say about itself goes through devLog, which routes into the same authenticated
-- live_state lane as the rest of the client diagnostics - so it reaches the operator's server
-- console instead of the player's F8, and costs nothing at all while DEV is off.
local clientDevMode = false

local pendingLiveStateDevLogs = {}

-- Player diagnostics piggyback on the already authenticated live_state packet. This remains
-- diagnostic-only: the server timestamps, attributes, validates and persists the entries; a
-- client-provided entry can never influence a detection or ban decision.
local function queueLiveStateDevLog(severity, message)
    if Trusted.type(severity) ~= 'string' or Trusted.type(message) ~= 'string' then return end
    if severity ~= 'info' and severity ~= 'ok' and severity ~= 'warn' and severity ~= 'dev' then return end
    if #message == 0 then return end
    if #pendingLiveStateDevLogs >= MAX_PENDING_LIVE_STATE_DEVLOGS then Trusted.table.remove(pendingLiveStateDevLogs, 1) end
    pendingLiveStateDevLogs[#pendingLiveStateDevLogs + 1] = {
        severity = severity,
        message = Trusted.string.sub(message, 1, MAX_LIVE_STATE_DEVLOG_MESSAGE_LENGTH),
    }
end

Trusted.devLog = function(message)
    if not clientDevMode then return end
    if Trusted.type(message) ~= 'string' then
        local ok, converted = Trusted.pcall(Trusted.tostring, message)
        if not ok then return end
        message = converted
    end
    queueLiveStateDevLog('dev', message)
end

reportTamper = function(context, key)
    local contextOk, contextText = Trusted.pcall(Trusted.tostring, context)
    local keyOk, keyText = Trusted.pcall(Trusted.tostring, key)
    if not contextOk or not keyOk then return end
    local finding = contextText .. ':' .. keyText
    -- Visible while it happens, not only in the ban reason afterwards. Latched findings are
    -- deduplicated further down; this line is the raw per-report trace.
    Trusted.devLog('tamper finding: ' .. finding)
    -- The heartbeat has a bounded single-reason field. Prefer the first server-classified, proven
    -- mutation independently from the ordinary 16-entry diagnostic list, so cheap soft findings
    -- cannot occupy slot one (or fill the list) and downgrade a later real mutation to reconnect.
    local provenContext = (contextText == 'debug-private-reference' and keyText == 'identity')
        or contextText == 'chunk-environment-upvalue'
        or contextText == 'global-environment-metatable'
        or contextText == 'global-environment-slot'
        or contextText == 'wails-private-state-leak'
        or contextText == 'public-native-backing'
        or contextText == 'public-native-extra'
        or contextText == 'global-native-slot'
        or contextText == 'dynamic-native-slot'
        or contextText == 'global-library-slot'
        or contextText == 'global-library-member'
        or contextText == 'global-library-extra'
        or contextText == 'library-public-backing'
        or contextText == 'library-public-extra'
        or contextText == 'library-shadow'
        or contextText == 'native-proxy-metatable'
        or contextText == 'library-proxy-metatable'
        or contextText == 'string-metatable'
        or contextText == 'transport-proxy-metatable'
        or contextText == 'detection-config-metatable'
        or contextText == 'citizen-metatable'
        or contextText == 'wails-native-slot'
        or contextText == 'native-shadow'
        or contextText == 'wails-api-slot'
        or contextText == 'transport-shadow'
        or contextText == 'wails-functions-shadow'
        or contextText == 'detection-config-shadow'
        or contextText == 'detection-config-public-backing'
        or contextText == 'detection-config-public-extra'
        or contextText == 'wails-metatable'
        or contextText == 'wails-metatable-field'
        or contextText == 'native-exec-shadow'
        or contextText == 'citizen-member-shadow'
        or contextText == 'debug-member-shadow'
        or contextText == 'closure-upvalue'
        or contextText == 'detection-config-upvalue'
        or contextText == 'state-bag-token-write'
        or contextText == 'debug-hook'
    if securityThreadPulses.latchedHardTamperFinding == nil and provenContext then
        securityThreadPulses.latchedHardTamperFinding = finding
    end
    if contextText ~= 'native-exec-unisolated'
        and not latchedTamperSet[finding]
        and #latchedTamperFindings < MAX_LATCHED_TAMPER_FINDINGS
    then
        latchedTamperSet[finding] = true
        latchedTamperFindings[#latchedTamperFindings + 1] = finding
    end
    if not pendingTamperSet[finding] then
        pendingTamperSet[finding] = true
        pendingTamperFindings[#pendingTamperFindings + 1] = finding
        queueLiveStateDevLog('warn', 'runtime tamper finding: ' .. finding)
    end
end

-- Weak execution-context anomalies are intentionally not treated like a direct protected-slot
-- overwrite. Citizen threads legitimately yield through Wait(), and transient scheduler states
-- must never create a one-off ban. Only three consecutive observations in the SAME Wails security
-- thread are promoted into the normal tamper pipeline. A real public coroutine-table replacement
-- is still a hard finding through the frozen-library watchdog above.
local WEAK_EXECUTION_ANOMALY_THRESHOLD = 3
local weakExecutionAnomalies = {}

local function noteWeakExecutionAnomaly(context, key)
    local id = context .. ':' .. key
    local count = (weakExecutionAnomalies[id] or 0) + 1
    weakExecutionAnomalies[id] = count
    if count >= WEAK_EXECUTION_ANOMALY_THRESHOLD then
        weakExecutionAnomalies[id] = nil
        if reportTamper then reportTamper('execution-anomaly-threshold', id) end
    end
end

local function clearWeakExecutionAnomaly(context, key)
    weakExecutionAnomalies[context .. ':' .. key] = nil
end

-- This observes only the currently-running Wails security coroutine. It cannot and must not try
-- to enumerate arbitrary executor coroutines: those are outside this resource's authority and
-- FiveM/NUI routinely creates legitimate scheduler coroutines. A malformed context here is a weak
-- signal and therefore uses the threshold above, while a debug hook on this same thread is handled
-- separately as a direct hard finding by clearCurrentDebugHook().
local function verifySecurityCoroutineContext(context)
    if Trusted.type(Trusted.coroutine.running) ~= 'function' or
       Trusted.type(Trusted.coroutine.status) ~= 'function' then
        noteWeakExecutionAnomaly(context, 'coroutine-prerequisite')
        return false
    end

    local runningOk, runningThread, isMain = Trusted.pcall(Trusted.coroutine.running)
    if not runningOk or runningThread == nil or isMain == true then
        noteWeakExecutionAnomaly(context, 'coroutine-running')
        return false
    end

    local statusOk, status = Trusted.pcall(Trusted.coroutine.status, runningThread)
    if not statusOk or status ~= 'running' then
        noteWeakExecutionAnomaly(context, 'coroutine-status')
        return false
    end

    clearWeakExecutionAnomaly(context, 'coroutine-prerequisite')
    clearWeakExecutionAnomaly(context, 'coroutine-running')
    clearWeakExecutionAnomaly(context, 'coroutine-status')
    return true
end

-- Re-check the private debug roots periodically, not just their public wrappers. Identity drift
-- against this already-established baseline is direct post-bootstrap mutation evidence. Do not
-- repeatedly reinterpret debug.getinfo's own source metadata here: Cfx/Luraph may legitimately
-- alter that metadata contract, while identity comparison remains deterministic.
local function verifyTrustedDebugReferences()
    local repaired = false
    if Trusted.debug.getinfo ~= trustedDebugReferenceBaseline.getinfo then
        Trusted.debug.getinfo = trustedDebugReferenceBaseline.getinfo
        repaired = true
    end
    if Trusted.debug.getupvalue ~= trustedDebugReferenceBaseline.getupvalue then
        Trusted.debug.getupvalue = trustedDebugReferenceBaseline.getupvalue
        repaired = true
    end
    if Trusted.debug.setupvalue ~= trustedDebugReferenceBaseline.setupvalue then
        Trusted.debug.setupvalue = trustedDebugReferenceBaseline.setupvalue
        repaired = true
    end
    if Trusted.debug.gethook ~= trustedDebugReferenceBaseline.gethook then
        Trusted.debug.gethook = trustedDebugReferenceBaseline.gethook
        repaired = true
    end
    if Trusted.debug.sethook ~= trustedDebugReferenceBaseline.sethook then
        Trusted.debug.sethook = trustedDebugReferenceBaseline.sethook
        repaired = true
    end
    if Trusted.debug.getmetatable ~= trustedDebugReferenceBaseline.getmetatable then
        Trusted.debug.getmetatable = trustedDebugReferenceBaseline.getmetatable
        repaired = true
    end
    if Trusted.debug.setmetatable ~= trustedDebugReferenceBaseline.setmetatable then
        Trusted.debug.setmetatable = trustedDebugReferenceBaseline.setmetatable
        repaired = true
    end
    if repaired and reportTamper then reportTamper('debug-private-reference', 'identity') end
end

-- The heartbeat is a backup carrier for an already-latched tamper signal. A count alone is useless
-- for incident response (and made an investigation of a join-time false ban impossible), so send
-- the first exact finding too. Keep a strictly bounded, protocol-safe alphabet because this string
-- is parsed before MAC verification on the server; the MAC still authenticates the final payload.
local function sanitizeHeartbeatField(value, maxLength, allowComma)
    local ok, text = Trusted.pcall(Trusted.tostring, value)
    if not ok then text = 'unknown' end
    local disallowedPattern = allowComma and '[^%w%._:,%-%?]' or '[^%w%._:%-%?]'
    text = Trusted.string.gsub(text, disallowedPattern, '?')
    if #text > maxLength then
        text = Trusted.string.sub(text, 1, maxLength)
    end
    return text ~= '' and text or 'unknown'
end

-- Identifies this exact loaded client chunk, not the player/account. A client-resource restart
-- creates a fresh table/coroutine identity even when GetGameTimer happens to be close to its prior
-- value. The server binds this generation to the AES and heartbeat session so a new chunk can
-- never restart counters/nonces under an old key domain.
local clientBootGeneration = Trusted.string.gsub(
    Trusted.tostring({}) .. Trusted.tostring(Trusted.coroutine.running()) .. Trusted.tostring(readClientTimer()),
    '[^%w]',
    ''
)
if #clientBootGeneration < 16 then
    clientBootGeneration = clientBootGeneration .. 'wailsclientboot'
end
if #clientBootGeneration > 64 then
    clientBootGeneration = Trusted.string.sub(clientBootGeneration, 1, 64)
end

local heartbeatTamperReason = (function()
    local canonical = {}
    local canonicalSeal = {}
    local canonicalCount = 0
    local canonicalCountMirror = 0
    local canonicalSequence = 0
    local canonicalSequenceMirror = 0
    Trusted.rawset(canonical, canonicalSeal, canonicalSeal)

    local function createCapsule(id, detectionType, reason, createdHeartbeatTick, configRevision, witness)
        local reader = (function(
            readerId,
            readerDetectionType,
            readerReason,
            readerCreatedHeartbeatTick,
            readerConfigRevision,
            readerWitness
        )
            return function()
                return readerId, readerDetectionType, readerReason, readerCreatedHeartbeatTick,
                    readerConfigRevision, readerWitness
            end
        end)(id, detectionType, reason, createdHeartbeatTick, configRevision, witness)
        return (function(
            expectedReader,
            expectedId,
            expectedDetectionType,
            expectedReason,
            expectedCreatedHeartbeatTick,
            expectedConfigRevision,
            expectedWitness
        )
            return function()
                local currentId, currentDetectionType, currentReason, currentCreatedHeartbeatTick,
                    currentConfigRevision, currentWitness = reader()
                return currentId, currentDetectionType, currentReason, currentCreatedHeartbeatTick,
                    currentConfigRevision, currentWitness,
                    reader == expectedReader
                    and currentId == expectedId
                    and currentDetectionType == expectedDetectionType
                    and currentReason == expectedReason
                    and currentCreatedHeartbeatTick == expectedCreatedHeartbeatTick
                    and currentConfigRevision == expectedConfigRevision
                    and currentWitness == expectedWitness
            end
        end)(reader, id, detectionType, reason, createdHeartbeatTick, configRevision, witness)
    end

    local function readCapsule(capsule)
        if Trusted.type(capsule) ~= 'function' then return nil, false end
        local ok, id, detectionType, reason, createdHeartbeatTick, configRevision, witness, intact =
            Trusted.pcall(capsule)
        local numericId = ok and Trusted.tonumber(id) or nil
        local expectedWitness = ok and Trusted.type(configRevision) == 'number'
            and Trusted.type(detectionType) == 'string' and Trusted.type(reason) == 'string'
            and Trusted.tostring(id) .. ',' .. Trusted.tostring(configRevision) .. ','
                .. detectionType .. ',' .. reason
            or nil
        local valid = ok and intact == true
            and Trusted.type(id) == 'string'
            and Trusted.string.match(id, '^%d+$') ~= nil
            and Trusted.type(numericId) == 'number'
            and numericId == Trusted.math.floor(numericId)
            and numericId >= 1 and numericId <= 1000000000000
            and Trusted.type(detectionType) == 'string'
            and detectionType == sanitizeHeartbeatField(
                detectionType, MAX_HEARTBEAT_DETECTION_TYPE_LENGTH, false
            )
            and Trusted.type(reason) == 'string'
            and reason == sanitizeHeartbeatField(
                reason, MAX_HEARTBEAT_DETECTION_REASON_LENGTH, false
            )
            and Trusted.type(createdHeartbeatTick) == 'number'
            and createdHeartbeatTick == Trusted.math.floor(createdHeartbeatTick)
            and createdHeartbeatTick >= 0
            and createdHeartbeatTick <= securityThreadPulses.heartbeat
            and Trusted.type(configRevision) == 'number'
            and configRevision == Trusted.math.floor(configRevision)
            and configRevision >= 0 and configRevision <= 1000000000000
            and witness == expectedWitness
        if not valid then return nil, false end
        return {
            id = id,
            detectionType = detectionType,
            reason = reason,
            createdHeartbeatTick = createdHeartbeatTick,
            configRevision = configRevision,
            witness = witness,
        }, true, numericId
    end

    local function viewMatches(view, expected)
        if Trusted.type(view) ~= 'table' or Trusted.type(expected) ~= 'table' then return false end
        local metaOk, currentMetatable = Trusted.pcall(Trusted.debug.getmetatable, view)
        if not metaOk or currentMetatable ~= nil then return false end
        local keyCount = 0
        local allowedKeys = {
            id = true,
            detectionType = true,
            reason = true,
            createdHeartbeatTick = true,
            configRevision = true,
            witness = true,
        }
        for key in Trusted.next, view do
            if allowedKeys[key] ~= true then return false end
            keyCount = keyCount + 1
        end
        return keyCount == 6
            and Trusted.rawget(view, 'id') == expected.id
            and Trusted.rawget(view, 'detectionType') == expected.detectionType
            and Trusted.rawget(view, 'reason') == expected.reason
            and Trusted.rawget(view, 'createdHeartbeatTick') == expected.createdHeartbeatTick
            and Trusted.rawget(view, 'configRevision') == expected.configRevision
            and Trusted.rawget(view, 'witness') == expected.witness
    end

    local function cloneView(entry)
        return {
            id = entry.id,
            detectionType = entry.detectionType,
            reason = entry.reason,
            createdHeartbeatTick = entry.createdHeartbeatTick,
            configRevision = entry.configRevision,
            witness = entry.witness,
        }
    end

    return function(operation, value)
        if operation ~= true
            and operation ~= 'append'
            and operation ~= 'remove'
            and operation ~= 'find'
            and operation ~= 'witness'
        then
            local finding = securityThreadPulses.latchedHardTamperFinding or latchedTamperFindings[1]
            if finding == nil then return '-' end
            return sanitizeHeartbeatField(finding, MAX_HEARTBEAT_TAMPER_REASON_LENGTH, true)
        end

        if operation == 'append' then
            local runningThread = Trusted.coroutine.running and Trusted.coroutine.running() or nil
            if not runningThread or Trusted.WailsCoroutines[runningThread] ~= true then
                if reportTamper then reportTamper('execution-context', 'detection-report-append') end
                return nil
            end
            if Trusted.type(value) ~= 'table'
                or canonicalCount ~= canonicalCountMirror
                or canonicalSequence ~= canonicalSequenceMirror
                or canonicalCount >= MAX_PENDING_DETECTION_REPORTS
                or canonicalSequence >= 1000000000000
            then
                if reportTamper and (
                    canonicalCount ~= canonicalCountMirror
                    or canonicalSequence ~= canonicalSequenceMirror
                    or canonicalSequence >= 1000000000000
                )
                then
                    local detail = canonicalSequence >= 1000000000000
                        and 'detection-report-sequence-exhausted'
                        or 'detection-report-ledger-scalar'
                    reportTamper('wails-private-state-leak', detail)
                end
                return nil
            end
            canonicalSequence = canonicalSequence + 1
            canonicalSequenceMirror = canonicalSequence
            local reportId = Trusted.tostring(canonicalSequence)
            local typeText = Trusted.rawget(value, 'detectionType')
            local reasonText = Trusted.rawget(value, 'reason')
            local createdHeartbeatTick = Trusted.rawget(value, 'createdHeartbeatTick')
            local configRevision = Trusted.rawget(value, 'configRevision')
            local witness = reportId .. ',' .. Trusted.tostring(configRevision)
                .. ',' .. Trusted.tostring(typeText) .. ',' .. Trusted.tostring(reasonText)
            local capsule = createCapsule(
                reportId, typeText, reasonText, createdHeartbeatTick, configRevision, witness
            )
            local snapshot, intact = readCapsule(capsule)
            if intact ~= true or snapshot == nil then return nil end
            Trusted.rawset(canonical, reportId, capsule)
            Trusted.rawset(canonical, capsule, reportId)
            canonicalCount = canonicalCount + 1
            canonicalCountMirror = canonicalCount
            local publicView = cloneView(snapshot)
            Trusted.rawset(pendingDetectionReports, #pendingDetectionReports + 1, publicView)
            Trusted.rawset(pendingDetectionReportSet, reportId, publicView)
            return reportId
        end

        if operation == 'remove' then
            if Trusted.type(value) ~= 'table'
                or Trusted.rawget(value, 'token') ~= sessionToken
                or Trusted.type(isAuthoritativeServerEvent) ~= 'function'
                or not isAuthoritativeServerEvent('detection-report-remove')
            then
                return false
            end
            local reportId = Trusted.rawget(value, 'reportId')
            if Trusted.type(reportId) ~= 'string' then return false end
            local capsule = Trusted.rawget(canonical, reportId)
            local snapshot, intact = readCapsule(capsule)
            if intact ~= true or snapshot == nil or snapshot.id ~= reportId
                or Trusted.rawget(canonical, capsule) ~= reportId
            then
                return false
            end
            Trusted.rawset(canonical, reportId, nil)
            Trusted.rawset(canonical, capsule, nil)
            canonicalCount = Trusted.math.max(0, canonicalCount - 1)
            canonicalCountMirror = canonicalCount
            Trusted.rawset(pendingDetectionReportSet, reportId, nil)
            for index = #pendingDetectionReports, 1, -1 do
                local publicView = Trusted.rawget(pendingDetectionReports, index)
                if Trusted.type(publicView) == 'table'
                    and Trusted.rawget(publicView, 'id') == reportId
                then
                    Trusted.table.remove(pendingDetectionReports, index)
                    break
                end
            end
            return true
        end

        if operation == 'find' then
            if Trusted.type(value) ~= 'table' then return nil end
            local expectedType = Trusted.rawget(value, 'detectionType')
            local expectedReason = Trusted.rawget(value, 'reason')
            for key, capsule in Trusted.next, canonical do
                if Trusted.type(key) == 'string' then
                    local snapshot, intact = readCapsule(capsule)
                    if intact == true and snapshot
                        and snapshot.detectionType == expectedType
                        and snapshot.reason == expectedReason
                    then
                        return snapshot.id
                    end
                end
            end
            return nil
        end

        if operation == 'witness' then
            local heartbeatTick = Trusted.type(value) == 'number' and value or 0
            local oldestId = nil
            local oldestWitness = '-'
            for key, capsule in Trusted.next, canonical do
                if Trusted.type(key) == 'string' then
                    local snapshot, intact, numericId = readCapsule(capsule)
                    if intact == true and snapshot
                        and heartbeatTick - snapshot.createdHeartbeatTick >= 2
                        and (oldestId == nil or numericId < oldestId)
                    then
                        oldestId = numericId
                        oldestWitness = snapshot.witness
                    end
                end
            end
            return oldestWitness
        end

        local repaired = false
        local containers = { pendingDetectionReports, pendingDetectionReportSet, canonical }
        for index = 1, #containers do
            local metaOk, currentMetatable = Trusted.pcall(Trusted.debug.getmetatable, containers[index])
            if not metaOk or currentMetatable ~= nil then
                Trusted.pcall(Trusted.debug.setmetatable, containers[index], nil)
                repaired = true
            end
        end
        if Trusted.rawget(canonical, canonicalSeal) ~= canonicalSeal then
            Trusted.rawset(canonical, canonicalSeal, canonicalSeal)
            repaired = true
        end

        local candidates = {}
        local duplicateIds = {}
        for key, reverseId in Trusted.next, canonical do
            if Trusted.type(key) == 'function' then
                local snapshot, intact = readCapsule(key)
                if intact == true and snapshot and reverseId == snapshot.id then
                    if candidates[snapshot.id] and candidates[snapshot.id] ~= key then
                        duplicateIds[snapshot.id] = true
                    else
                        candidates[snapshot.id] = key
                    end
                else
                    repaired = true
                end
            end
        end
        for key, capsule in Trusted.next, canonical do
            if key ~= canonicalSeal and Trusted.type(key) == 'string' then
                local snapshot, intact = readCapsule(capsule)
                if intact == true and snapshot and snapshot.id == key then
                    if candidates[key] and candidates[key] ~= capsule then
                        duplicateIds[key] = true
                    else
                        candidates[key] = capsule
                    end
                else
                    repaired = true
                end
            elseif key ~= canonicalSeal and Trusted.type(key) ~= 'function' then
                repaired = true
            end
        end

        local validEntries = {}
        local validIds = {}
        local highestId = 0
        for id, capsule in Trusted.next, candidates do
            local snapshot, intact, numericId = readCapsule(capsule)
            if duplicateIds[id] ~= true and intact == true and snapshot
                and #validEntries < MAX_PENDING_DETECTION_REPORTS
            then
                local insertionIndex = #validEntries + 1
                while insertionIndex > 1
                    and validEntries[insertionIndex - 1].numericId > numericId
                do
                    validEntries[insertionIndex] = validEntries[insertionIndex - 1]
                    insertionIndex = insertionIndex - 1
                end
                validEntries[insertionIndex] = { capsule = capsule, view = snapshot, numericId = numericId }
                validIds[id] = snapshot
                highestId = Trusted.math.max(highestId, numericId)
            else
                repaired = true
            end
        end

        local sequenceValid = Trusted.type(canonicalSequence) == 'number'
            and canonicalSequence == Trusted.math.floor(canonicalSequence)
            and canonicalSequence >= highestId and canonicalSequence <= 1000000000000
        local sequenceMirrorValid = Trusted.type(canonicalSequenceMirror) == 'number'
            and canonicalSequenceMirror == Trusted.math.floor(canonicalSequenceMirror)
            and canonicalSequenceMirror >= highestId and canonicalSequenceMirror <= 1000000000000
        if not sequenceValid or not sequenceMirrorValid
            or canonicalSequence ~= canonicalSequenceMirror
        then
            canonicalSequence = Trusted.math.max(
                highestId,
                sequenceValid and canonicalSequence or 0,
                sequenceMirrorValid and canonicalSequenceMirror or 0
            )
            canonicalSequenceMirror = canonicalSequence
            repaired = true
        end
        if canonicalCount ~= #validEntries or canonicalCountMirror ~= #validEntries then
            canonicalCount = #validEntries
            canonicalCountMirror = canonicalCount
            repaired = true
        end

        local queueKeyCount = 0
        for key, currentView in Trusted.next, pendingDetectionReports do
            queueKeyCount = queueKeyCount + 1
            local expected = Trusted.type(key) == 'number' and validEntries[key] or nil
            if not expected or not viewMatches(currentView, expected.view) then repaired = true end
        end
        if queueKeyCount ~= #validEntries then repaired = true end
        local setKeyCount = 0
        for id, currentView in Trusted.next, pendingDetectionReportSet do
            setKeyCount = setKeyCount + 1
            local expected = validIds[id]
            if not expected or not viewMatches(currentView, expected) then repaired = true end
        end
        if setKeyCount ~= #validEntries then repaired = true end

        for key in Trusted.next, pendingDetectionReports do
            Trusted.rawset(pendingDetectionReports, key, nil)
        end
        for key in Trusted.next, pendingDetectionReportSet do
            Trusted.rawset(pendingDetectionReportSet, key, nil)
        end
        for key in Trusted.next, canonical do
            if key ~= canonicalSeal then Trusted.rawset(canonical, key, nil) end
        end
        for index = 1, #validEntries do
            local item = validEntries[index]
            local currentView = cloneView(item.view)
            Trusted.rawset(pendingDetectionReports, index, currentView)
            Trusted.rawset(pendingDetectionReportSet, item.view.id, currentView)
            Trusted.rawset(canonical, item.view.id, item.capsule)
            Trusted.rawset(canonical, item.capsule, item.view.id)
        end

        -- Any shape, alias, capsule or scalar drift is private-state mutation. Report it as the
        -- proven context carried by the authenticated heartbeat instead of allowing a rewritten
        -- report to downgrade itself to a candidate-only detection.
        if repaired and reportTamper then
            reportTamper('wails-private-state-leak', 'detection-report-queue')
        end
        return #validEntries
    end
end)()

local function notePendingDetectionReport(detectionType, reason)
    heartbeatTamperReason(true)
    local typeText = sanitizeHeartbeatField(detectionType or 'unknown', MAX_HEARTBEAT_DETECTION_TYPE_LENGTH, false)
    local reasonText = sanitizeHeartbeatField(reason or '', MAX_HEARTBEAT_DETECTION_REASON_LENGTH, false)

    -- A still-pending identical finding already owns both delivery lanes. Treat it as accepted by
    -- the local queue instead of allocating another id on every detector tick. Different findings
    -- remain independent, so one slow ACK can no longer silence the rest of the detector suite.
    local existingReportId = heartbeatTamperReason('find', {
        detectionType = typeText,
        reason = reasonText,
    })
    if existingReportId then return existingReportId, false end

    -- Never evict an unacknowledged finding. The previous ring-buffer behaviour removed the
    -- oldest (and therefore usually most urgent) heartbeat witness when the queue filled. Keep the
    -- bounded queue fail-closed and let callers retry after an authenticated ACK frees a slot.
    if #pendingDetectionReports >= MAX_PENDING_DETECTION_REPORTS then
        return nil, false
    end

    local reportId = heartbeatTamperReason('append', {
        detectionType = typeText,
        reason = reasonText,
        createdHeartbeatTick = securityThreadPulses.heartbeat,
        configRevision = detectionConfigRevision,
    })
    if not reportId then return nil, false end
    heartbeatTamperReason(true)
    return reportId, true
end

local function clearPendingDetectionReport(token, reportId)
    heartbeatTamperReason(true)
    if Trusted.type(reportId) ~= 'string' or not pendingDetectionReportSet[reportId] then return false end
    if heartbeatTamperReason('remove', { token = token, reportId = reportId }) ~= true then return false end
    heartbeatTamperReason(true)
    return true
end

local function heartbeatDetectionReportWitness()
    heartbeatTamperReason(true)
    local reportPending = #pendingDetectionReports > 0
    if detectionReportAlreadySent ~= reportPending
        or trustedDetectionReportAlreadySent ~= reportPending
    then
        detectionReportAlreadySent = reportPending
        trustedDetectionReportAlreadySent = reportPending
        if reportTamper then reportTamper('detection-report-state', 'heartbeat-latch-invariant') end
    end
    return heartbeatTamperReason('witness', securityThreadPulses.heartbeat)
end
if preexistingWailsValue ~= nil then
    -- A resource restart may leave an old, inaccessible global table visible for the first tick
    -- of the replacement chunk. We discard it synchronously above and never use it to construct
    -- any trusted state, so its mere presence is not post-bootstrap mutation evidence. Latching it
    -- into the authenticated heartbeat instead created a deterministic reconnect loop on clean
    -- Cfx restarts before live state, streams, or evidence could initialize.
    --
    -- Actual writes after this point remain protected by the global-slot watchdog below and still
    -- become authenticated tamper findings. Keep this boot observation diagnostic-only.
    queueLiveStateDevLog('warn', 'bootstrap cleared pre-existing Wails global')
end

-- debug.sethook can target a single coroutine. Checking only the main watchdog coroutine leaves
-- heartbeat/native-watch threads observable and interruptible through a pre-captured raw debug
-- reference, so every long-running security thread calls this helper from inside its own context.
local function clearCurrentDebugHook(context)
    local getHookType = Trusted.type(Trusted.debug.gethook)
    local setHookType = Trusted.type(Trusted.debug.sethook)
    if getHookType == 'nil' and setHookType == 'nil' then
        -- Stock Cfx deliberately omits both APIs. There is no hook capability to inspect or clear.
        return true
    end
    if getHookType ~= 'function' or setHookType ~= 'function' then
        if reportTamper then reportTamper('debug-hook-api', context .. ':missing') end
        return false
    end
    local hookOk, hook = Trusted.pcall(Trusted.debug.gethook)
    if not hookOk then
        if reportTamper then reportTamper('debug-hook-api', context .. ':get-failed') end
        return false
    end
    if hook ~= nil then
        local clearOk = Trusted.pcall(Trusted.debug.sethook)
        local verifyOk, remainingHook = Trusted.pcall(Trusted.debug.gethook)
        if reportTamper then
            reportTamper(
                clearOk and verifyOk and remainingHook == nil and 'debug-hook' or 'debug-hook-api',
                clearOk and verifyOk and remainingHook == nil and context or (context .. ':clear-failed')
            )
        end
        return clearOk and verifyOk and remainingHook == nil
    end
    return true
end

-- Keep this tiny guard outside Luraph virtualization: if the fused chunk's `_ENV` upvalue itself
-- is destroyed, the recovery path must not depend on a virtual machine that may consult that same
-- environment. Every callable used after the comparison is a trusted local captured above.
local CHUNK_ENVIRONMENT_HOOK_CHECK_INTERVAL_MS = 1000
local chunkEnvironmentGuard = LPH_NO_VIRTUALIZE(function()
    local hookCheckTicks = 0
    local hookCheckEveryTicks = Trusted.math.floor(CHUNK_ENVIRONMENT_HOOK_CHECK_INTERVAL_MS / 250)
    while true do
        if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end -- DEBUG-PROFILERSCOPE
        Trusted.Citizen.Wait(250)
        -- Trusted.threadPrint('chunkEnvironmentGuard') -- DEBUG-THREADPRINT
        if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin('chunkEnvironmentGuard') end -- DEBUG-PROFILERSCOPE
        hookCheckTicks = hookCheckTicks + 1
        local guardPass = true
        if hookCheckTicks >= hookCheckEveryTicks then
            hookCheckTicks = 0
            guardPass = clearCurrentDebugHook('chunk-environment')
                and verifySecurityCoroutineContext('chunk-environment')
        end
        if _ENV ~= trustedChunkEnvironment then
            -- SETUPVAL does not index the current environment, so this assignment still works when
            -- `_ENV` is nil. Restore first, then send the guaranteed-ban tamper event directly.
            _ENV = trustedChunkEnvironment
            Trusted.pcall(reportTamper, 'chunk-environment-upvalue', '_ENV')
            Trusted.pcall(
                trustedTriggerServerEvent,
                'wails:nativeTampered',
                'aggregate',
                'chunk-environment-upvalue:_ENV'
            )
        end
        if guardPass then
            securityThreadPulses.chunkEnvironment = securityThreadPulses.chunkEnvironment + 1
        end
    end
end)
Trusted.pcall(threadRuntime.create, chunkEnvironmentGuard)

local function flushTamperReport()
    if #pendingTamperFindings == 0 or Trusted.type(trustedTriggerServerEvent) ~= 'function' then return end
    -- Do not pass private findings to an unproven higher-order sorting implementation. The
    -- finding cap is sixteen, so a tiny in-place insertion sort is bounded and removes that
    -- callback/data exfiltration surface without changing the deterministic aggregate format.
    for index = 2, #pendingTamperFindings do
        local value = pendingTamperFindings[index]
        local cursor = index - 1
        while cursor >= 1 and pendingTamperFindings[cursor] > value do
            pendingTamperFindings[cursor + 1] = pendingTamperFindings[cursor]
            cursor = cursor - 1
        end
        pendingTamperFindings[cursor + 1] = value
    end
    local summary = Trusted.table.concat(pendingTamperFindings, ',')
    if #summary > 220 then summary = Trusted.string.sub(summary, 1, 220) end
    pendingTamperFindings = {}
    pendingTamperSet = {}
    Trusted.pcall(trustedTriggerServerEvent, 'wails:nativeTampered', 'aggregate', summary)
end

local WAILS_METATABLE_LOCK = 'Wails:locked'
-- __newindex only runs for absent keys; it cannot prevent replacing an already-present protected
-- slot anyway. Use the genuine raw C primitive directly so this public metatable exposes no
-- Trusted/reporting closure through pre-captured debug introspection. The watchdog below remains
-- the actual authority for every protected slot.
local trustedWailsNewIndex = nativeSnapshot.rawset
local wailsMetatable = {
    __newindex = trustedWailsNewIndex,
    __metatable = WAILS_METATABLE_LOCK,
}
local trustedWailsMetatableFields = {
    __newindex = trustedWailsNewIndex,
    __metatable = WAILS_METATABLE_LOCK,
}
-- Never trust or publish through `_G.Wails` after this point. `rawset(_G, 'Wails', fake)` bypasses
-- a table metatable completely; the private lexical identity is the stable root used by this fused
-- chunk, while the watchdog keeps the public slot nil and treats any value there as injection.
local trustedWailsTable = Wails
setmetatable(trustedWailsTable, wailsMetatable)
local nativeProxyMetatable = {
    -- These public metamethods intentionally close over only the disposable public backing. In
    -- particular they do not expose Trusted, reportTamper, nativeSnapshot, or any raw bridge through
    -- debug.getupvalue held before bootstrap.
    __index = function(_, key) return publicNativeBacking[key] end,
    __newindex = function() end,
    __metatable = false,
    __pairs = function() return readonlyPublicNativePairs(publicNativeBacking) end,
}
local trustedNativeProxyMetatableFields = {
    __index = nativeProxyMetatable.__index,
    __newindex = nativeProxyMetatable.__newindex,
    __metatable = nativeProxyMetatable.__metatable,
    __pairs = nativeProxyMetatable.__pairs,
}
trustedWailsTable.Native = setmetatable({}, nativeProxyMetatable)

-- Keep the trusted native proxy in a local upvalue. A hostile `rawset(Wails, "Native", fake)`
-- bypasses Wails' __newindex guard, but it cannot rewrite this local reference. The watchdog below
-- restores the public slot for later user detections and reports the tamper through the already
-- captured TriggerServerEvent reference.
local Native = trustedWailsTable.Native
-- Period of both watchdogs, and therefore of flushTamperReport's static-event send below.
--
-- Raised from 1000 to 2000 on the owner's explicit call (2026-09-02). The two watchdogs measured
-- 27.5 of the client's 38.1 ms/s, and by then they were already sliced into four sub-ticks, hoisted
-- and JIT-marked - there was no structural work left in them, only their coverage. Halving how
-- often that coverage runs is the one remaining lever and it buys roughly 13.7 ms/s, more than
-- every other client change combined.
--
-- What it costs, stated plainly because it is a real trade and not a free win:
--   * An overwritten native/global slot now persists up to 2s instead of 1s before it is restored
--     and reported.
--   * flushTamperReport's static wails:nativeTampered send moves from 1s to 2s. The latched finding
--     also rides every authenticated heartbeat, which is already 2s, so both channels now sit at
--     the same latency rather than one being twice as fast.
--   * The comments at the transport-shadow and heartbeat-self-check sites quote this window as part
--     of their reasoning; both were updated with this change rather than left stating 1s.
local NATIVE_SLOT_GUARD_INTERVAL_MS = 2000
local trustedBanPlayer = nil
local trustedTransport = nil
local trustedIsEnabled = nil
local trustedFunctions = nil
local trustedDetectionConfigView = nil
local trustedTransportMetatable = nil
local trustedTransportMetatableFields = nil
local trustedDetectionConfigMetatable = nil
local trustedDetectionConfigMetatableFields = nil
local trustedDetectionConfigPublicBacking = nil
local trustedDetectionConfigPublicBaseline = nil
local verifyTrustedPublicClosures = nil
local protectedGlobalFunctions = {
    'TriggerServerEvent', 'RegisterNetEvent', 'AddEventHandler', 'RegisterNUICallback',
    'SendNUIMessage', 'CreateThread', 'Wait', 'pcall', 'rawget', 'rawset', 'setmetatable',
    'getmetatable', 'type', 'tostring', 'pairs', 'next', 'ipairs',
    'assert', 'collectgarbage', 'dofile', 'error', 'load', 'loadfile', 'print', 'rawequal',
    'rawlen', 'select', 'tonumber', 'require', 'xpcall', 'unpack', 'loadstring', 'module',
    'joaat', 'dostring', 'getallocator', 'getregistry', 'newproxy', 'version', 'warn',
    'DuplicateFunctionReference', 'DeleteFunctionReference', 'CreateThreadOld',
    'clock', 'date', 'difftime', 'execute', 'exit', 'getenv', 'remove', 'rename', 'setlocale',
    'time', 'tmpname', 'open', 'close', 'flush', 'input', 'lines', 'output', 'popen', 'read',
    'tmpfile', 'write', 'byte', 'char', 'dump', 'find', 'format', 'gmatch', 'gsub', 'len',
    'lower', 'match', 'rep', 'reverse', 'sub', 'upper', 'pack', 'packsize', 'concat', 'insert',
    'move', 'sort', 'abs', 'acos', 'asin', 'atan', 'ceil', 'cos', 'deg', 'exp', 'floor',
    'fmod', 'frexp', 'ldexp', 'log', 'log10', 'max', 'min', 'modf', 'rad', 'random',
    'randomseed', 'sin', 'sqrt', 'tan', 'create', 'resume', 'running', 'status', 'wrap',
    'yield', 'isequal', 'deepcopy', 'encode', 'decode', 'null', 'array', 'object', 'rawencode',
    'rawdecode',
}

-- The static list above preserves explicit review intent, but FiveM artifacts add/remove globals
-- over time. Protect every function that was actually enumerable at this boot as well, so a new
-- Cfx runtime helper cannot silently sit outside the watchdog merely because its name was unknown
-- when this file was written. `nativeSnapshot` also holds a few Wails-private authority mirrors;
-- they are intentionally never globals. Adding one of those helpers to this loop made the
-- watchdog create a missing `_G.__wails…` slot and report its own write as global-native-slot on
-- a clean join. Only a snapshot function that still occupies the same real global slot belongs
-- to the public-global watchdog.
local protectedGlobalFunctionSet = {}
for i = 1, #protectedGlobalFunctions do
    protectedGlobalFunctionSet[protectedGlobalFunctions[i]] = true
end
for name, value in Trusted.next, nativeSnapshot do
    if Trusted.type(name) == 'string'
        and Trusted.type(value) == 'function'
        and Trusted.rawget(globalEnvironment, name) == value
        and not protectedGlobalFunctionSet[name]
    then
        protectedGlobalFunctionSet[name] = true
        protectedGlobalFunctions[#protectedGlobalFunctions + 1] = name
    end
end

local function repairProtectedMetatable(object, expectedMetatable, expectedFields, context)
    if Trusted.type(expectedMetatable) ~= 'table'
        or Trusted.type(expectedFields) ~= 'table'
        or Trusted.type(Trusted.debug.getmetatable) ~= 'function'
        or Trusted.type(Trusted.debug.setmetatable) ~= 'function'
    then
        return
    end

    local mtOk, currentMetatable = Trusted.pcall(Trusted.debug.getmetatable, object)
    if not mtOk or currentMetatable ~= expectedMetatable then
        local repaired = Trusted.pcall(Trusted.debug.setmetatable, object, expectedMetatable)
        if reportTamper then
            reportTamper(context, repaired and 'identity' or 'repair-failed')
        end
        return
    end

    for key in Trusted.next, expectedMetatable do
        if expectedFields[key] == nil then
            Trusted.rawset(expectedMetatable, key, nil)
            if reportTamper then reportTamper(context, 'extra:' .. Trusted.tostring(key)) end
        end
    end
    for key, expected in Trusted.next, expectedFields do
        if Trusted.rawget(expectedMetatable, key) ~= expected then
            Trusted.rawset(expectedMetatable, key, expected)
            if reportTamper then reportTamper(context, 'field:' .. Trusted.tostring(key)) end
        end
    end
end

-- PRESET(FAST), same class as the gameplay cycle fence and the native-exec watchdog: shared
-- security infrastructure that runs on a fixed cadence, not detection logic. This is the largest
-- per-tick sweep in the client - the public native baseline and backing, every name in
-- PROTECTED_DYNAMIC_FUNCTION_NAMES, and four member walks for each deep-frozen stdlib table - so
-- it pays the VM's per-instruction cost more than anything else here. Everything the sweep does is
-- identity comparison and restoration; lowering the bytecode security passes changes none of it,
-- and the block stays virtualized.
threadRuntime.create(LPH_JIT_MAX(function()
    -- Sliced the same way the native-slot sweep is, and for the same reason: the sweep measured
    -- 2.141ms in one burst once a second, and its three index-addressable loops - 272 dynamic native
    -- names, 122 protected globals, ten deep-frozen tables with four member walks each - are about
    -- three quarters of that. Each sub-tick now walks its own quarter of those, so a full pass still
    -- completes once per NATIVE_SLOT_GUARD_INTERVAL_MS and every name is still visited exactly once
    -- per period; only the per-frame share drops.
    --
    -- The two hash walks over the public native tables are sliced too, but by a key snapshot
    -- rather than a carried cursor: the second one removes entries as it goes, and resuming a
    -- `next` cursor on a removed key is how a sweep starts silently skipping its own baseline.
    local INTEGRITY_PHASES = 4
    local integrityInterval = Trusted.math.floor(NATIVE_SLOT_GUARD_INTERVAL_MS / INTEGRITY_PHASES)
    local integrityPhase = 0
    local integrityEmptySet = {}
    -- Reused across periods so a sweep does not allocate two arrays every second. Only phase 0
    -- writes them; the other three phases read a fixed prefix of what phase 0 recorded.
    local publicBaselineKeys, publicBaselineKeyCount = {}, 0
    local publicBackingKeys, publicBackingKeyCount = {}, 0
    -- Splits a 1..count range into the slice belonging to this phase. Ranges are derived from the
    -- phase rather than carried in a cursor so a list that changes length cannot leave a gap.
    local function integritySlice(count, phase)
        if count <= 0 then return 1, 0 end
        local first = Trusted.math.floor(count * phase / INTEGRITY_PHASES) + 1
        local last = Trusted.math.floor(count * (phase + 1) / INTEGRITY_PHASES)
        return first, last
    end
    while true do
        if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end -- DEBUG-PROFILERSCOPE
        Trusted.Citizen.Wait(integrityInterval)
        -- Trusted.threadPrint('globalIntegrityWatchdog') -- DEBUG-THREADPRINT
        if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin('globalIntegrityWatchdog') end -- DEBUG-PROFILERSCOPE
        local phase = integrityPhase
        integrityPhase = (integrityPhase + 1) % INTEGRITY_PHASES
        local watchdogContextOk = false
        local integrityOk, integrityError = Trusted.pcall(function()
        -- Bound once for this sub-tick from the same Trusted slots the literal calls used to read
        -- per iteration. The dynamic-name sweep further down already did exactly this for three
        -- slots and states the reason; the rest of the body simply never got the same treatment,
        -- and its loops walk the public-native baseline, the protected globals and every
        -- deep-frozen member, so they were paying several hundred pure lookups per sub-tick.
        --
        -- Same safety argument, unchanged: this body never yields, so no Trusted slot can be
        -- swapped between binding and use - which is the single property the literal form exists
        -- to guarantee. Binding that spans a yield would NOT be equivalent, which is why these
        -- stay inside the per-tick body and are not hoisted to chunk scope.
        local sweepRawget, sweepRawset, sweepNext = Trusted.rawget, Trusted.rawset, Trusted.next
        local sweepTostring = Trusted.tostring
        local sweepGlobalOverrides = Trusted.PublicSurface.globalOverrides
        local sweepMetatableSnapshots = Trusted.metatableSnapshots
        local sweepGlobalMetatable = sweepMetatableSnapshots.globalMetatable
        if sweepGlobalMetatable then
            local sweepGlobalFields = sweepMetatableSnapshots.globalFields
            local globalMtOk, currentGlobalMetatable = Trusted.pcall(Trusted.debug.getmetatable, globalEnvironment)
            if not globalMtOk or currentGlobalMetatable ~= sweepGlobalMetatable then
                Trusted.pcall(Trusted.debug.setmetatable, globalEnvironment, sweepGlobalMetatable)
                if reportTamper then reportTamper('global-environment-metatable', 'identity') end
            else
                for key in sweepNext, sweepGlobalMetatable do
                    if sweepGlobalFields[key] == nil then
                        sweepRawset(sweepGlobalMetatable, key, nil)
                        if reportTamper then reportTamper('global-environment-metatable', sweepTostring(key)) end
                    end
                end
                for key, expected in sweepNext, sweepGlobalFields do
                    if sweepRawget(sweepGlobalMetatable, key) ~= expected then
                        sweepRawset(sweepGlobalMetatable, key, expected)
                        if reportTamper then reportTamper('global-environment-metatable', sweepTostring(key)) end
                    end
                end
            end
        end
        if sweepRawget(globalEnvironment, '_G') ~= globalEnvironment then
            sweepRawset(globalEnvironment, '_G', globalEnvironment)
            if reportTamper then reportTamper('global-environment-slot', '_G') end
        end
        if sweepRawget(globalEnvironment, 'VERSION') ~= trustedVersionGlobal then
            sweepRawset(globalEnvironment, 'VERSION', trustedVersionGlobal)
            if reportTamper then reportTamper('global-environment-slot', 'VERSION') end
        end
        if sweepRawget(globalEnvironment, 'Wails') ~= nil then
            sweepRawset(globalEnvironment, 'Wails', nil)
            if reportTamper then reportTamper('global-environment-slot', 'Wails') end
        end
        if sweepRawget(trustedWailsTable, 'SessionToken') ~= nil then
            sweepRawset(trustedWailsTable, 'SessionToken', nil)
            if reportTamper then reportTamper('wails-private-state-leak', 'SessionToken') end
        end
        repairProtectedMetatable(
            Native,
            nativeProxyMetatable,
            trustedNativeProxyMetatableFields,
            'native-proxy-metatable'
        )
        if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin('integrity:publicNative') end -- DEBUG-PROFILERSCOPE
        -- These two walks used to run whole on phase 0, which is what made one sub-tick in four
        -- cost several times the others - the visible spike. They could not carry a `next` cursor
        -- across sub-ticks because the second one removes entries as it goes, and resuming a cursor
        -- on a removed key is how a sweep starts silently skipping the rest of its own baseline.
        --
        -- So the cursor is not carried: the key sets are snapshotted into arrays on phase 0 and
        -- indexed by phase after that. An array index cannot be invalidated by a later deletion,
        -- and every name is still visited exactly once per NATIVE_SLOT_GUARD_INTERVAL_MS.
        --
        -- A name that appears mid-period is picked up in the next one, which is exactly what
        -- already happened to anything added after phase 0's walk had passed it.
        if phase == 0 then
            publicBaselineKeyCount = 0
            for name in sweepNext, publicNativeBaseline do
                publicBaselineKeyCount = publicBaselineKeyCount + 1
                publicBaselineKeys[publicBaselineKeyCount] = name
            end
            publicBackingKeyCount = 0
            for name in sweepNext, publicNativeBacking do
                publicBackingKeyCount = publicBackingKeyCount + 1
                publicBackingKeys[publicBackingKeyCount] = name
            end
        end
        local baselineFirst, baselineLast = integritySlice(publicBaselineKeyCount, phase)
        for keyIndex = baselineFirst, baselineLast do
            local name = publicBaselineKeys[keyIndex]
            local expected = name ~= nil and sweepRawget(publicNativeBaseline, name) or nil
            -- A name dropped from the baseline since the snapshot is not a finding, it is simply
            -- gone; the second walk is what removes its backing entry.
            if expected ~= nil and sweepRawget(publicNativeBacking, name) ~= expected then
                sweepRawset(publicNativeBacking, name, expected)
                if reportTamper then reportTamper('public-native-backing', sweepTostring(name)) end
            end
        end
        local backingFirst, backingLast = integritySlice(publicBackingKeyCount, phase)
        for keyIndex = backingFirst, backingLast do
            local name = publicBackingKeys[keyIndex]
            if name ~= nil and sweepRawget(publicNativeBacking, name) ~= nil
                and sweepRawget(publicNativeBaseline, name) == nil
            then
                sweepRawset(publicNativeBacking, name, nil)
                if reportTamper then reportTamper('public-native-extra', sweepTostring(name)) end
            end
        end
        -- Restore every framework/stdlib function the encrypted transport depends on. A simple
        -- Lua wrapper cannot selectively spare heartbeat traffic without touching one of these.
        if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end -- DEBUG-PROFILERSCOPE
        if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin('integrity:globalFunctions') end -- DEBUG-PROFILERSCOPE
        local globalFirst, globalLast = integritySlice(#protectedGlobalFunctions, phase)
        for globalIndex = globalFirst, globalLast do
            local name = protectedGlobalFunctions[globalIndex]
            local trusted = sweepGlobalOverrides[name] or nativeSnapshot[name]
            if trusted and sweepRawget(globalEnvironment, name) ~= trusted then
                sweepRawset(globalEnvironment, name, trusted)
                if reportTamper then reportTamper('global-native-slot', name) end
            end
        end
        if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end -- DEBUG-PROFILERSCOPE
        if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin('integrity:dynamicNames') end -- DEBUG-PROFILERSCOPE
        local dynamicFirst, dynamicLast = integritySlice(#PROTECTED_DYNAMIC_FUNCTION_NAMES, phase)
        for dynamicIndex = dynamicFirst, dynamicLast do
            local name = PROTECTED_DYNAMIC_FUNCTION_NAMES[dynamicIndex]
            -- nativeSnapshot is updated together with every legitimate private wrapper install and
            -- is independent from the table every detector reads. Treating the live private table
            -- as its own authority let a retained debug/rawset capability replace a getter forever:
            -- the watchdog then faithfully restored the attacker's function into _G as well.
            local privateExpected = nativeSnapshot[name]
            if privateExpected and protectedDynamicFunctions[name] ~= privateExpected then
                protectedDynamicFunctions[name] = privateExpected
                if reportTamper then reportTamper('dynamic-native-slot', 'private:' .. name) end
            end
            local trusted = sweepGlobalOverrides[name] or privateExpected
            if trusted and sweepRawget(globalEnvironment, name) ~= trusted then
                sweepRawset(globalEnvironment, name, trusted)
                if reportTamper then reportTamper('dynamic-native-slot', name) end
            end
        end
        -- Non-static framework tables are not deep-frozen, but their public global identity is
        -- still part of the baseline. This covers Citizen/Entity/Player/new artifact tables
        -- without copying their live proxy contents.
        if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end -- DEBUG-PROFILERSCOPE
        if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin('integrity:tableIdentities') end -- DEBUG-PROFILERSCOPE
        -- Small and hash-keyed, so it keeps the original cadence rather than being sliced.
        local tableIdentitySweep = phase == 0 and originalTableIdentities or integrityEmptySet
        for tableName, original in sweepNext, tableIdentitySweep do
            if sweepRawget(globalEnvironment, tableName) ~= original then
                sweepRawset(globalEnvironment, tableName, original)
                if reportTamper then reportTamper('global-library-slot', tableName) end
            end
        end
        if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end -- DEBUG-PROFILERSCOPE
        if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin('integrity:deepFreeze') end -- DEBUG-PROFILERSCOPE
        -- Sliced by table, which carries the four member walks inside each one with it.
        local freezeFirst, freezeLast = integritySlice(#DEEP_FREEZE_TABLE_NAMES, phase)
        for freezeIndex = freezeFirst, freezeLast do
            local tableName = DEEP_FREEZE_TABLE_NAMES[freezeIndex]
            local original = originalTableIdentities[tableName]
            local backing = frozenTableBackings[tableName]
            local baseline = frozenTableBaselines[tableName]
            local proxy = frozenTableProxies[tableName]
            if original and sweepRawget(globalEnvironment, tableName) ~= original then
                sweepRawset(globalEnvironment, tableName, original)
                if reportTamper then reportTamper('global-library-slot', tableName) end
            end
            if original and backing and baseline then
                for member, trustedValue in sweepNext, baseline do
                    if sweepRawget(original, member) ~= trustedValue then
                        sweepRawset(original, member, trustedValue)
                        if reportTamper then reportTamper('global-library-member', tableName .. '.' .. sweepTostring(member)) end
                    end
                    if sweepRawget(backing, member) ~= trustedValue then
                        sweepRawset(backing, member, trustedValue)
                        if reportTamper then reportTamper('library-public-backing', tableName .. '.' .. sweepTostring(member)) end
                    end
                end
                for member in sweepNext, original do
                    if sweepRawget(baseline, member) == nil then
                        sweepRawset(original, member, nil)
                        if reportTamper then reportTamper('global-library-extra', tableName .. '.' .. sweepTostring(member)) end
                    end
                end
                for member in sweepNext, backing do
                    if sweepRawget(baseline, member) == nil then
                        sweepRawset(backing, member, nil)
                        if reportTamper then reportTamper('library-public-extra', tableName .. '.' .. sweepTostring(member)) end
                    end
                end
            end
            if proxy then
                repairProtectedMetatable(
                    proxy,
                    frozenTableMetatables[tableName],
                    frozenTableMetatableFields[tableName],
                    'library-proxy-metatable:' .. tableName
                )
                for member in sweepNext, proxy do
                    sweepRawset(proxy, member, nil)
                    if reportTamper then reportTamper('library-shadow', tableName .. '.' .. sweepTostring(member)) end
                end
            end
        end
        -- String method syntax (`value:sub(...)`) resolves through the shared string metatable
        -- before it ever looks at the public `_G.string` slot. Repair the complete baseline instead
        -- of only __index so an injected extra metamethod cannot become a hidden execution hook.
        if Trusted.metatableSnapshots.stringMetatable then
            repairProtectedMetatable(
                '',
                Trusted.metatableSnapshots.stringMetatable,
                Trusted.metatableSnapshots.stringFields,
                'string-metatable'
            )
        end
        if sweepRawget(trustedWailsTable, 'Native') ~= Native then
            sweepRawset(trustedWailsTable, 'Native', Native)
            if reportTamper then reportTamper('wails-native-slot', 'Native') end
        end
        -- The legitimate proxy owns no raw keys at all. A curated purge list is structurally
        -- incomplete (json/debug/Citizen/new artifact names used to survive); remove every shadow.
        for name in sweepNext, Native do
            sweepRawset(Native, name, nil)
            if reportTamper then reportTamper('native-shadow', sweepTostring(name)) end
        end
        if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end -- DEBUG-PROFILERSCOPE
        local expectedBanPlayer = trustedBanPlayer
        if trustedDebugReferenceBaseline.banPlayerAuthorityA ~= nil then
            -- Allocation-free restatement of the five-entry table plus 5x5 nested loop this used to
            -- build on every sub-tick, four times a second, forever. Exactly the rewrite
            -- ownerMajorityFive in the gameplay cycle already got, and for the same reason; this
            -- copy was simply missed. Same 25 comparisons and the same tie rule - tally each of the
            -- five by scanning all five, highest tally wins, first position wins a tie, which the
            -- strict `>` preserves - with none of the 50 table indices and no per-tick table.
            local authorityA = trustedDebugReferenceBaseline.banPlayerAuthorityA
            local authorityB = trustedDebugReferenceBaseline.banPlayerAuthorityB
            local authorityC = trustedDebugReferenceBaseline.banPlayerAuthorityC
            local authorityD = trustedDebugReferenceBaseline.banPlayerAuthorityD
            local authorityE = trustedDebugReferenceBaseline.banPlayerAuthorityE
            local bestCandidate, bestVotes
            if authorityA == authorityB and authorityA == authorityC
                and authorityA == authorityD and authorityA == authorityE
            then
                -- Exact, not an approximation: five equal values necessarily tally five below.
                bestCandidate, bestVotes = authorityA, 5
            else
                local votesA = (authorityA == authorityA and 1 or 0) + (authorityB == authorityA and 1 or 0)
                    + (authorityC == authorityA and 1 or 0) + (authorityD == authorityA and 1 or 0)
                    + (authorityE == authorityA and 1 or 0)
                local votesB = (authorityA == authorityB and 1 or 0) + (authorityB == authorityB and 1 or 0)
                    + (authorityC == authorityB and 1 or 0) + (authorityD == authorityB and 1 or 0)
                    + (authorityE == authorityB and 1 or 0)
                local votesC = (authorityA == authorityC and 1 or 0) + (authorityB == authorityC and 1 or 0)
                    + (authorityC == authorityC and 1 or 0) + (authorityD == authorityC and 1 or 0)
                    + (authorityE == authorityC and 1 or 0)
                local votesD = (authorityA == authorityD and 1 or 0) + (authorityB == authorityD and 1 or 0)
                    + (authorityC == authorityD and 1 or 0) + (authorityD == authorityD and 1 or 0)
                    + (authorityE == authorityD and 1 or 0)
                local votesE = (authorityA == authorityE and 1 or 0) + (authorityB == authorityE and 1 or 0)
                    + (authorityC == authorityE and 1 or 0) + (authorityD == authorityE and 1 or 0)
                    + (authorityE == authorityE and 1 or 0)
                bestCandidate, bestVotes = authorityA, votesA
                if votesB > bestVotes then bestCandidate, bestVotes = authorityB, votesB end
                if votesC > bestVotes then bestCandidate, bestVotes = authorityC, votesC end
                if votesD > bestVotes then bestCandidate, bestVotes = authorityD, votesD end
                if votesE > bestVotes then bestCandidate, bestVotes = authorityE, votesE end
            end
            expectedBanPlayer = bestCandidate
            if bestVotes < 3 and reportTamper then
                reportTamper('wails-private-state-leak', 'ban-player-authority-majority')
            end
            if trustedDebugReferenceBaseline.banPlayerAuthorityA ~= expectedBanPlayer
                or trustedDebugReferenceBaseline.banPlayerAuthorityB ~= expectedBanPlayer
                or trustedDebugReferenceBaseline.banPlayerAuthorityC ~= expectedBanPlayer
                or trustedDebugReferenceBaseline.banPlayerAuthorityD ~= expectedBanPlayer
                or trustedDebugReferenceBaseline.banPlayerAuthorityE ~= expectedBanPlayer
            then
                trustedDebugReferenceBaseline.banPlayerAuthorityA = expectedBanPlayer
                trustedDebugReferenceBaseline.banPlayerAuthorityB = expectedBanPlayer
                trustedDebugReferenceBaseline.banPlayerAuthorityC = expectedBanPlayer
                trustedDebugReferenceBaseline.banPlayerAuthorityD = expectedBanPlayer
                trustedDebugReferenceBaseline.banPlayerAuthorityE = expectedBanPlayer
                if reportTamper then reportTamper('wails-private-state-leak', 'ban-player-authority') end
            end
            if trustedBanPlayer ~= expectedBanPlayer then
                trustedBanPlayer = expectedBanPlayer
                if reportTamper then reportTamper('wails-private-state-leak', 'ban-player-local') end
            end
        end
        if expectedBanPlayer
            and sweepRawget(trustedWailsTable, 'BanPlayer') ~= expectedBanPlayer
        then
            sweepRawset(trustedWailsTable, 'BanPlayer', expectedBanPlayer)
            if reportTamper then reportTamper('wails-api-slot', 'BanPlayer') end
        end
        if trustedTransport and sweepRawget(trustedWailsTable, 'Transport') ~= trustedTransport then
            sweepRawset(trustedWailsTable, 'Transport', trustedTransport)
            if reportTamper then reportTamper('wails-api-slot', 'Transport') end
        end
        if trustedTransport and sweepRawget(trustedTransport, 'Send') ~= nil then
            sweepRawset(trustedTransport, 'Send', nil)
            if reportTamper then reportTamper('transport-shadow', 'Send') end
        end
        if trustedTransport then
            repairProtectedMetatable(
                trustedTransport,
                trustedTransportMetatable,
                trustedTransportMetatableFields,
                'transport-proxy-metatable'
            )
        end
        if trustedIsEnabled and sweepRawget(trustedWailsTable, 'IsEnabled') ~= trustedIsEnabled then
            sweepRawset(trustedWailsTable, 'IsEnabled', trustedIsEnabled)
            if reportTamper then reportTamper('wails-api-slot', 'IsEnabled') end
        end
        if trustedFunctions and sweepRawget(trustedWailsTable, 'Functions') ~= trustedFunctions then
            sweepRawset(trustedWailsTable, 'Functions', trustedFunctions)
            if reportTamper then reportTamper('wails-api-slot', 'Functions') end
        end
        if trustedFunctions then
            for key in sweepNext, trustedFunctions do
                sweepRawset(trustedFunctions, key, nil)
                if reportTamper then reportTamper('wails-functions-shadow', sweepTostring(key)) end
            end
        end
        -- DetectionConfig isn't in protectedWailsSlots (see its declaration above), so this is the
        -- ONLY defense against both a hostile Wails.DetectionConfig = fake AND a rawset bypass -
        -- restoring the last legitimately-issued readonly view, same as Transport just above.
        if trustedDetectionConfigView and sweepRawget(trustedWailsTable, 'DetectionConfig') ~= trustedDetectionConfigView then
            sweepRawset(trustedWailsTable, 'DetectionConfig', trustedDetectionConfigView)
            if reportTamper then reportTamper('wails-api-slot', 'DetectionConfig') end
        end
        if trustedDetectionConfigView then
            repairProtectedMetatable(
                trustedDetectionConfigView,
                trustedDetectionConfigMetatable,
                trustedDetectionConfigMetatableFields,
                'detection-config-metatable'
            )
            for key in sweepNext, trustedDetectionConfigView do
                sweepRawset(trustedDetectionConfigView, key, nil)
                if reportTamper then reportTamper('detection-config-shadow', sweepTostring(key)) end
            end
        end
        if trustedDetectionConfigPublicBacking and trustedDetectionConfigPublicBaseline then
            for key, expected in sweepNext, trustedDetectionConfigPublicBaseline do
                if sweepRawget(trustedDetectionConfigPublicBacking, key) ~= expected then
                    sweepRawset(trustedDetectionConfigPublicBacking, key, expected)
                    if reportTamper then reportTamper('detection-config-public-backing', sweepTostring(key)) end
                end
            end
            for key in sweepNext, trustedDetectionConfigPublicBacking do
                if sweepRawget(trustedDetectionConfigPublicBaseline, key) == nil then
                    sweepRawset(trustedDetectionConfigPublicBacking, key, nil)
                    if reportTamper then reportTamper('detection-config-public-extra', sweepTostring(key)) end
                end
            end
        end
        -- Public getmetatable(Wails) intentionally returns only WAILS_METATABLE_LOCK. Use the
        -- privately captured debug primitive for identity/field repair so poisoning __metatable
        -- cannot make setmetatable throw and kill this watchdog.
        local mtOk, currentWailsMetatable = Trusted.pcall(Trusted.debug.getmetatable, trustedWailsTable)
        if not mtOk or currentWailsMetatable ~= wailsMetatable then
            local repaired = Trusted.pcall(Trusted.debug.setmetatable, trustedWailsTable, wailsMetatable)
            if reportTamper then
                reportTamper('wails-metatable', repaired and 'identity' or 'repair-failed')
            end
        else
            for key in sweepNext, wailsMetatable do
                if trustedWailsMetatableFields[key] == nil then
                    sweepRawset(wailsMetatable, key, nil)
                    if reportTamper then reportTamper('wails-metatable-field', sweepTostring(key)) end
                end
            end
            for key, expected in sweepNext, trustedWailsMetatableFields do
                if sweepRawget(wailsMetatable, key) ~= expected then
                    sweepRawset(wailsMetatable, key, expected)
                    if reportTamper then reportTamper('wails-metatable-field', key) end
                end
            end
        end
        if verifyTrustedPublicClosures then
            watchdogContextOk = verifyTrustedPublicClosures() == true
        end
        flushTamperReport()
        end)
        if not integrityOk then
            reportScriptError('global-watchdog', integrityError)
        elseif watchdogContextOk then
            securityThreadPulses.globalWatchdog = securityThreadPulses.globalWatchdog + 1
        end
    end
end))
