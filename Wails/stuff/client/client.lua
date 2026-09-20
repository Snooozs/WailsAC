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
    -- the standard-library primitives and Cfx scheduler bindings below, however, the origin is
    -- deterministic: they must be non-dumpable C/runtime closures and debug.getinfo must describe
    -- them as C code. This is deliberately limited to stable runtime primitives, not FiveM game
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
        { 'Citizen.CreateThreadNow', Citizen.CreateThreadNow },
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
    RegisterNuiCallback = true,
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
    'NetworkIsInSpectatorMode', 'NetworkIsInTutorialSession', 'HasPedGotWeapon', 'GetVehicleNumberPlateText', 'GetWeaponDamageType',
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
    'GetVehicleModelEstimatedMaxSpeed', 'IsVehicleRocketBoostActive', 'GetEntityPitch',
    'IsThisModelACar', 'IsThisModelABike', 'HasEntityCollidedWithAnything',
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
        -- Keep entry identities across yields; source metadata is only needed after a failure.
        local sourceFn, sourceGetInfo, sourcePcall = fn, Trusted.debug.getinfo, Trusted.pcall
        -- pcall is provenance-admitted before any private closure exists. Passing `fn` through a
        -- merely behavior-probed xpcall wrapper let a preboot forwarder retain every Wails worker
        -- closure and recursively inspect its session/native state.
        local results = Trusted.table.pack(sourcePcall(sourceFn, ...))
        if runningThread then Trusted.WailsCoroutines[runningThread] = nil end
        if results[1] ~= true then
            local sourceLabel = 'unknown'
            if sourceGetInfo then
                local infoOk, info = sourcePcall(sourceGetInfo, sourceFn, 'S')
                if infoOk and Trusted.type(info) == 'table' and info.short_src then
                    sourceLabel = Trusted.tostring(info.short_src) .. ':' .. Trusted.tostring(info.linedefined)
                end
            end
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

-- Can this runtime actually answer the question every metatable identity check below asks?
--
-- Fifteen objects carry a deliberately poisoned __metatable - _G's metatable, the Wails table, the
-- Native proxy, the transport and detection-config views, and all ten deep-frozen stdlib proxies -
-- and every one is then verified by comparing debug.getmetatable(obj) against a privately held
-- reference. That comparison only means anything while debug.getmetatable IGNORES __metatable.
-- Stock Lua does. FiveM is not stock Lua, it was never checked, and it does not:
--
--   _VERSION                        = LuaGLM 5.4
--   debug.getmetatable == getmetatable = true      <- the plain one; honours __metatable
--   debug.getmetatable(poisoned)    = false        <- the poison value, not the metatable
--   debug.setmetatable(poisoned, m) = error "cannot change a protected metatable"
--
-- (measured on a live client, 2026-09-04). So all fifteen mismatched at once, on a completely clean
-- client, every sweep - and every one of those contexts is durable-ban evidence server-side. That
-- is the reported ban: `global-environment-metatable:identity`, the first of the fifteen the sweep
-- reaches, twelve findings deep by heartbeat 12. AGENTS.md already records one mass false-ban of
-- exactly this class (`library-semantics:debug.getupvalue` under Luraph). Testing the assumption
-- costs three lines; assuming it cost the whole player base.
--
-- What this does NOT cost, and the reason the identity half is simply dropped rather than rebuilt
-- on a sentinel: the third line above means no code in this Lua state can swap a protected
-- metatable in the first place. setmetatable and debug.setmetatable both refuse it. The identity
-- comparison was watching for something the __metatable poison already makes impossible here, while
-- the field walks - which read through the private reference and never involved __metatable at all
-- - are the ones that catch a replaced __index, and they keep running in both runtimes.
--
-- The probe uses a throwaway table, so it settles the primitive's behaviour without touching
-- anything protected. A false result is NOT a tamper signal: it says nothing about the player, only
-- about the runtime. If FiveM ever ships a transparent debug.getmetatable, this flips back to true
-- on its own and the identity checks light up again with no code change.
Trusted.metatableIntrospectionTrusted = false
do
    if Trusted.type(Trusted.debug.getmetatable) == 'function'
        and Trusted.type(Trusted.debug.setmetatable) == 'function'
    then
        local probe = {}
        local probeMetatable = { __metatable = false }
        local setOk = Trusted.pcall(Trusted.debug.setmetatable, probe, probeMetatable)
        local readOk, seen = Trusted.pcall(Trusted.debug.getmetatable, probe)
        Trusted.metatableIntrospectionTrusted = setOk == true and readOk == true
            and seen == probeMetatable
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
    local natives = Trusted.profilerScopeNatives
    if natives == nil then natives = Trusted.resolveProfilerScopeNatives() end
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
    local natives = Trusted.profilerScopeNatives
    if natives == nil then natives = Trusted.resolveProfilerScopeNatives() end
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

        local validA, nameA, threadA, callerA, generationA = false
        if Trusted.type(capsuleA) == 'function' then
            validA, nameA, threadA, callerA, generationA = Trusted.pcall(capsuleA)
            validA = not (not validA or nameA ~= workerName or Trusted.type(callerA) ~= 'function'
                or Trusted.type(generationA) ~= 'number'
                or generationA ~= Trusted.math.floor(generationA)
                or generationA < 0 or generationA > 2147483646)
        end
        local validB, nameB, threadB, callerB, generationB = false
        if Trusted.type(capsuleB) == 'function' then
            validB, nameB, threadB, callerB, generationB = Trusted.pcall(capsuleB)
            validB = not (not validB or nameB ~= workerName or Trusted.type(callerB) ~= 'function'
                or Trusted.type(generationB) ~= 'number'
                or generationB ~= Trusted.math.floor(generationB)
                or generationB < 0 or generationB > 2147483646)
        end
        local validC, nameC, threadC, callerC, generationC = false
        if Trusted.type(capsuleC) == 'function' then
            validC, nameC, threadC, callerC, generationC = Trusted.pcall(capsuleC)
            validC = not (not validC or nameC ~= workerName or Trusted.type(callerC) ~= 'function'
                or Trusted.type(generationC) ~= 'number'
                or generationC ~= Trusted.math.floor(generationC)
                or generationC < 0 or generationC > 2147483646)
        end
        local nameValue, threadValue, callerValue, generationValue
        if validA == true and validB == true
            and nameA == nameB and threadA == threadB
            and callerA == callerB and generationA == generationB
        then
            nameValue, threadValue, callerValue, generationValue = nameA, threadA, callerA, generationA
        elseif validA == true and validC == true
            and nameA == nameC and threadA == threadC
            and callerA == callerC and generationA == generationC
        then
            nameValue, threadValue, callerValue, generationValue = nameA, threadA, callerA, generationA
        elseif validB == true and validC == true
            and nameB == nameC and threadB == threadC
            and callerB == callerC and generationB == generationC
        then
            nameValue, threadValue, callerValue, generationValue = nameB, threadB, callerB, generationB
        else
            return nil, nil, nil, nil, true, false
        end

        local fullyIntact = validA == true
            and nameA == nameValue and threadA == threadValue
            and callerA == callerValue and generationA == generationValue
            and validB == true
            and nameB == nameValue and threadB == threadValue
            and callerB == callerValue and generationB == generationValue
            and validC == true
            and nameC == nameValue and threadC == threadValue
            and callerC == callerValue and generationC == generationValue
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

        local validA, pulseA, committedA = false
        if Trusted.type(capsuleA) == 'function' then
            local nameValue
            validA, nameValue, pulseA, committedA = Trusted.pcall(capsuleA)
            validA = not (not validA or nameValue ~= workerName
                or Trusted.type(pulseA) ~= 'number'
                or pulseA ~= Trusted.math.floor(pulseA)
                or pulseA < 0 or pulseA > 2147483646
                or Trusted.type(committedA) ~= 'number'
                or committedA ~= Trusted.math.floor(committedA)
                or committedA < 0 or committedA > pulseA)
        end
        local validB, pulseB, committedB = false
        if Trusted.type(capsuleB) == 'function' then
            local nameValue
            validB, nameValue, pulseB, committedB = Trusted.pcall(capsuleB)
            validB = not (not validB or nameValue ~= workerName
                or Trusted.type(pulseB) ~= 'number'
                or pulseB ~= Trusted.math.floor(pulseB)
                or pulseB < 0 or pulseB > 2147483646
                or Trusted.type(committedB) ~= 'number'
                or committedB ~= Trusted.math.floor(committedB)
                or committedB < 0 or committedB > pulseB)
        end
        local validC, pulseC, committedC = false
        if Trusted.type(capsuleC) == 'function' then
            local nameValue
            validC, nameValue, pulseC, committedC = Trusted.pcall(capsuleC)
            validC = not (not validC or nameValue ~= workerName
                or Trusted.type(pulseC) ~= 'number'
                or pulseC ~= Trusted.math.floor(pulseC)
                or pulseC < 0 or pulseC > 2147483646
                or Trusted.type(committedC) ~= 'number'
                or committedC ~= Trusted.math.floor(committedC)
                or committedC < 0 or committedC > pulseC)
        end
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
            if rosterScanDue then
                allAdvanced = true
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
                    local slot = gameplayRosterSnapshots[name]
                    if slot == nil then
                        slot = { pulse = 0, committed = 0 }
                        gameplayRosterSnapshots[name] = slot
                    end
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

    weakExecutionAnomalies[context .. ':' .. 'coroutine-prerequisite'] = nil
    weakExecutionAnomalies[context .. ':' .. 'coroutine-running'] = nil
    weakExecutionAnomalies[context .. ':' .. 'coroutine-status'] = nil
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

    -- Take the mismatch branch only when the identity question was actually ANSWERED, and answered
    -- wrong. Two things used to land here that are not mutations: a failed read (`not mtOk`), and a
    -- comparison this runtime cannot answer at all - see the metatableIntrospectionTrusted probe.
    -- Both fire on a completely clean client, and this context is durable-ban evidence server-side.
    --
    -- The early return is the other half, and the more damaging one: it skipped the field walks
    -- below. Those compare and repair through the private metatable reference this function already
    -- holds, so __metatable never affected them - they are the part that still works, and the part
    -- that actually catches a mutation (a replaced __index is the attack; a replaced metatable
    -- object is not even reachable on FiveM, where setmetatable and debug.setmetatable both refuse
    -- a protected metatable). Falling through keeps them running in every runtime.
    local mtOk, currentMetatable
    if Trusted.metatableIntrospectionTrusted then
        mtOk, currentMetatable = Trusted.pcall(Trusted.debug.getmetatable, object)
    end
    if mtOk and Trusted.metatableIntrospectionTrusted and currentMetatable ~= expectedMetatable then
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
    -- Derive each range directly from its phase; no cursor or helper call is needed.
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
            -- Same rule as repairProtectedMetatable, and this is the site that actually fired: _G's
            -- metatable carries __metatable=false from initNativeExecValidation, and it is the
            -- first of the fifteen the sweep reaches, so it is what landed in
            -- latchedHardTamperFinding and became the ban reason. The else branch below is the
            -- field walk, which works in every runtime and must not be skipped over an identity
            -- comparison the runtime cannot answer.
            local globalMtOk, currentGlobalMetatable
            if Trusted.metatableIntrospectionTrusted then
                globalMtOk, currentGlobalMetatable = Trusted.pcall(Trusted.debug.getmetatable, globalEnvironment)
            end
            if globalMtOk and Trusted.metatableIntrospectionTrusted
                and currentGlobalMetatable ~= sweepGlobalMetatable
            then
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
        local baselineCount = publicBaselineKeyCount
        local baselineFirst = baselineCount <= 0 and 1 or Trusted.math.floor(baselineCount * phase / INTEGRITY_PHASES) + 1
        local baselineLast = baselineCount <= 0 and 0 or Trusted.math.floor(baselineCount * (phase + 1) / INTEGRITY_PHASES)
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
        local backingCount = publicBackingKeyCount
        local backingFirst = backingCount <= 0 and 1 or Trusted.math.floor(backingCount * phase / INTEGRITY_PHASES) + 1
        local backingLast = backingCount <= 0 and 0 or Trusted.math.floor(backingCount * (phase + 1) / INTEGRITY_PHASES)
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
        local globalCount = #protectedGlobalFunctions
        local globalFirst = globalCount <= 0 and 1 or Trusted.math.floor(globalCount * phase / INTEGRITY_PHASES) + 1
        local globalLast = globalCount <= 0 and 0 or Trusted.math.floor(globalCount * (phase + 1) / INTEGRITY_PHASES)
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
        local dynamicCount = #PROTECTED_DYNAMIC_FUNCTION_NAMES
        local dynamicFirst = dynamicCount <= 0 and 1 or Trusted.math.floor(dynamicCount * phase / INTEGRITY_PHASES) + 1
        local dynamicLast = dynamicCount <= 0 and 0 or Trusted.math.floor(dynamicCount * (phase + 1) / INTEGRITY_PHASES)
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
        local freezeCount = #DEEP_FREEZE_TABLE_NAMES
        local freezeFirst = freezeCount <= 0 and 1 or Trusted.math.floor(freezeCount * phase / INTEGRITY_PHASES) + 1
        local freezeLast = freezeCount <= 0 and 0 or Trusted.math.floor(freezeCount * (phase + 1) / INTEGRITY_PHASES)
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
        -- Same rule again. trustedWailsTable's __metatable is WAILS_METATABLE_LOCK rather than
        -- false, which changes nothing: a runtime whose debug.getmetatable honours __metatable
        -- hands back the lock instead of wailsMetatable, so this mismatched too - and took the
        -- wails-metatable-field walk in the else branch down with it.
        local mtOk, currentWailsMetatable
        if Trusted.metatableIntrospectionTrusted then
            mtOk, currentWailsMetatable = Trusted.pcall(Trusted.debug.getmetatable, trustedWailsTable)
        end
        if mtOk and Trusted.metatableIntrospectionTrusted and currentWailsMetatable ~= wailsMetatable then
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

-- ----------------------------------------------------------------------------
-- [1b/4] Native-call stack validation ("IsValidExecution", ported 2026-07-23 from the pre-rewrite
-- project's stuff/include.lua + stuff/client/main.lua — user-directed first-pass 1:1 port, meant to
-- be reworked afterward, not a final design). Different failure mode than the invoker/watchdog
-- above: that protects WHETHER a captured reference is still the expected one; this validates WHO
-- is actually calling a curated set of natives Wails' own code has no legitimate reason to ever
-- call (SetEntityHealth, CreateVehicle, CreatePed, SetPlayerInvincible, ...) by walking the Lua call
-- stack (debug.getinfo) and cross-checking it against the ACTUAL source file content on disk for
-- this resource — a call whose reported stack/line doesn't match real, unmodified source is treated
-- as injected code executing inside Wails' own environment. Same threat model as the boot invoker
-- above (code running inside Wails' own Lua VM that isn't Wails' own legitimate script), NOT a
-- player's own native-level mod menu below the Lua VM — that remains only reachable by
-- server-authoritative cross-checking (see the server file's live-state section).
--
-- ADAPTATIONS FROM THE ORIGINAL (disclosed, not silent):
-- - No LPH_* Luraph macros in this native-watch block. The selective performance hints below are
--   reserved for the heartbeat's isolated, arithmetic-heavy Poly1305 path; this event-driven
--   validation code does not justify exposing a wider surface for a marginal gain.
-- - No Configuration.Beta.AntiUnisolatedInjection/IgnoredExecutionPatterns gate. Wails receives
--   policy through its authenticated init channel, but deliberately does not accept customer-owned
--   hashes as bypasses for a mandatory anti-tamper boundary. The compatibility field remains in the
--   wire schema for predecessor configs and is intentionally not exposed in the Panel UI.
-- - Collapsed the original two-layer design (a shared include.lua stack-gathers, then calls across
--   an exports() boundary into main.lua's validator) into one direct function call — this project
--   is a single fused chunk, so the cross-resource export boundary the original needed doesn't
--   apply. Stack-depth offsets were re-derived for this shallower call shape, not copied verbatim
--   (the original's exact numbers are structurally tied to its extra indirection layer).
-- - Reports through the existing reportTamper()/flushTamperReport() aggregate pipeline
--   (wails:nativeTampered) instead of the original's separate Wails.DetectPlayer/AntiCrack.BlackList
--   path — this project doesn't have that pipeline, and this is the same signal category as every
--   other invoker finding above.
-- - Detection #8 (tamper-checks the original's own include.lua at a hardcoded line) dropped
--   outright — the file structure it defended doesn't exist in this fused-chunk layout.
-- - Native list trimmed to the concrete, unambiguous ones from the original (entity/ped/vehicle/
--   object manipulation natives, plus TriggerEvent/TriggerServerEvent/RegisterCommand/InvokeNative/
--   RenderScriptCams). Deliberately NOT wrapping pcall/xpcall/CreateThread/load: those are both
--   extremely hot-path (called constantly, including by this project's own Native.pcall/
--   Native.CreateThread-based code and by whatever gameplay detections get added to this file later
--   per CLAUDE.md) and structurally risky to self-wrap (this validator's own internals must never
--   go through a wrapped primitive they themselves gate, or every call recurses into itself).
--   Revisit if the rework pass wants them back with real profiling data.
-- - Its own dedicated periodic re-assert loop for the newly wrapped native slots, separate from the
--   invoker watchdog above — keeps this addition self-contained for the rework pass instead of
--   threading new state through the existing, already-dense watchdog body.
--
-- Host scheduler line-number whitelists were removed: they are private Cfx implementation details,
-- not a stable security contract. The durable boundary is the private coroutine lease plus exact
-- runtime-slot ownership; development-only source checks are limited to this resource's own file.
-- ----------------------------------------------------------------------------

-- REMOVED 2026-07-25 (native-provenance-by-C-check, was here as checkNativeProvenance +
-- PROTECTED_NATIVE_PROVENANCE_NAMES inside initNativeExecValidation below): re-arming it produced
-- a mass false-ban on the very first live join
-- (execution-anomaly-threshold:native-provenance:CancelEvent,DeleteObject,DeletePed,... - basically
-- the entire PROTECTED_NATIVE_PROVENANCE_NAMES set at once). This was not a targeting/logic bug
-- like the earlier same-day false-bans - the check's whole premise is false on this platform.
-- Confirmed against the real local FXServer install's own
-- citizen/scripting/lua/natives_server.lua: EVERY named native, including harmless framework calls
-- like GetGameTimer, is generated as `function Global.GetGameTimer() return
-- _in(0xa4ea0691, _rl) end` - a genuine LUA function calling Citizen.InvokeNative internally, never
-- a raw C function - and natives_loader.lua's `__index` metamethod resolves any not-yet-seen name
-- the same way (Citizen.LoadNative + load()). debug.getinfo(fn,'S').what therefore reports 'Lua'
-- for every legitimate native on this runtime, tampered or not - there is no threshold, set
-- difference, or log-only cooldown that fixes a check whose "trusted" case can never actually
-- happen. This is exactly the risk the original provenancePrimitives bootstrap comment already
-- flagged for game natives specifically ("Cfx can implement public bridges differently, a C-source
-- requirement risks false bans") - this feature ignored that same warning for the exact same class
-- of function. The independent native cross-check further down (compares a named native's return
-- value against a raw Citizen.InvokeNative call using the same hash, not debug.getinfo) does not
-- share this flaw and remains the real pre-boot cross-check defense.

-- Wrapped in a real function (not a plain do...end block): a bare `return` inside a do...end block
-- doesn't exit just that block, it exits the enclosing function/chunk - since this sits directly at
-- the top level of the file, an early `return` in a plain do...end would have silently aborted
-- everything after it (sections [2/3]/[3/3]/native-watch included). Caught in review before deploy.
local function initNativeExecValidation()
    -- No local shadow copies of Trusted.debug.getinfo/ipairs/pairs/string.find/string.match/
    -- string.gsub/table.insert/table.remove here anymore (2026-07-25 cleanup) - this function
    -- already closes over the single top-level Trusted table as an upvalue, a per-function shadow
    -- of the exact same values added nothing but another place for the same name to drift.
    local trustedLoadResourceFile = protectedDynamicFunctions.LoadResourceFile
    local trustedGetResourceState = protectedDynamicFunctions.GetResourceState
    local trustedGetCurrentResourceName = protectedDynamicFunctions.GetCurrentResourceName

    -- This validator is only useful when it can establish a real source/resource boundary. A
    -- pre-bootstrap executor could previously nil one of these dynamic helpers: the invoker would
    -- snapshot that absence and this function would silently return, leaving every protected native
    -- and Citizen raw-dispatch entry unwrapped. That is an Anti-Unisolated-Execution bypass, not a
    -- benign feature downgrade. Keep the client running so the ordinary heartbeat/transport path
    -- can report the latched finding, but never make the disabled validator invisible.
    local function rejectNativeExecBootstrap(reason)
        -- Missing/private host capabilities are a fail-closed runtime admission failure, not proof
        -- that the player changed them. Without this validator the native-exec pulse never becomes
        -- healthy, so the server keeps the player isolated and reconnects the session.
        reportScriptError('native-exec-bootstrap', reason)
    end

    local requiredDynamicBridges = {
        'GetInvokingResource',
        'TriggerServerEventInternal',
        'TriggerEventInternal',
        'TriggerLatentServerEventInternal',
        'RegisterResourceAsEventHandler',
        'RegisterNuiCallbackType',
    }
    for i = 1, #requiredDynamicBridges do
        local name = requiredDynamicBridges[i]
        if Trusted.type(protectedDynamicFunctions[name]) ~= 'function' then
            rejectNativeExecBootstrap('missing-bridge:' .. name)
            return
        end
    end
    for _, name in Trusted.ipairs({ 'InvokeNative', 'InvokeNative2', 'GetNative', 'LoadNative' }) do
        if Trusted.type(nativeSnapshot.Citizen)
                ~= 'table' or Trusted.type(Trusted.rawget(nativeSnapshot.Citizen, name)) ~= 'function'
        then
            rejectNativeExecBootstrap('missing-citizen-native:' .. name)
            return
        end
    end
    if Trusted.type(privateInternalApis.RegisterNetEvent) ~= 'function'
        or Trusted.type(privateInternalApis.AddEventHandler) ~= 'function'
        or Trusted.type(privateInternalApis.SendNuiMessage) ~= 'function'
        or Trusted.type(privateInternalApis.RegisterNuiCallbackType) ~= 'function'
        or Trusted.type(privateInternalApis.RegisterResourceAsEventHandler) ~= 'function'
        or Trusted.type(Trusted.json.encode) ~= 'function'
        or Trusted.registrationBridgeReady ~= true
    then
        rejectNativeExecBootstrap('missing-private-api')
        return
    end
    if Trusted.eventBridgeReady ~= true then
        rejectNativeExecBootstrap('missing-direct-event-bridge')
        return
    end
    if Trusted.nuiBridgeReady ~= true then
        rejectNativeExecBootstrap('missing-direct-nui-bridge')
        return
    end

    if Trusted.type(Trusted.debug.getinfo) ~= 'function'
        or Trusted.type(trustedLoadResourceFile) ~= 'function'
        or Trusted.type(trustedGetResourceState) ~= 'function'
        or Trusted.type(trustedGetCurrentResourceName) ~= 'function'
    then
        rejectNativeExecBootstrap('missing-prerequisite')
        return
    end

    local ok, resourceName = Trusted.pcall(trustedGetCurrentResourceName)
    if not ok or Trusted.type(resourceName) ~= 'string' or #resourceName == 0 then
        rejectNativeExecBootstrap('invalid-resource-name')
        return
    end

    -- GetResourceState is also used for every later source-file validation. Confirm its basic
    -- contract up front instead of allowing a pre-bootstrap replacement to make every later
    -- callsite look unverifiable or attacker-controlled.
    local stateOk, resourceState = Trusted.pcall(trustedGetResourceState, resourceName)
    if not stateOk or (resourceState ~= 'starting' and resourceState ~= 'started') then
        rejectNativeExecBootstrap('invalid-resource-state')
        return
    end

    -- This resource deliberately has exactly one client script (fxmanifest.lua). Therefore any
    -- non-Citizen caller of a protected execution native must resolve back to this single file.
    -- Accepting a valid-looking line in an arbitrary other resource allowed a pre-loaded executor
    -- to spoof that other resource's source metadata and satisfy the old content-only check.
    local WAILS_CLIENT_SCRIPT_PATH = 'stuff/client/client.lua'
    -- Split the token so this scanner does not find its own source-code string literal and mark
    -- the entire fused file as containing C-style comments.
    local C_COMMENT_OPEN = '/' .. '*'

    local CITIZEN_PREFIX = 'citizen:/scripting/lua/'
    local CITIZEN_PREFIX_LEN = #CITIZEN_PREFIX

    local BLACKLISTED_SOURCES = { ['[string ""]'] = true }
    local FUNCTION_START_TERMS = { 'function', 'CreateThread', 'SetTimeout', 'AddEventHandler' }

    -- ----- caches (same shape as the original: hash-free string keys here for auditability, a
    -- perf-only difference from the original's numeric hash - see the file's own header note) -----
    -- siteValidityCache/activeLinesCache aren't LRU-tracked like the file caches below: their keys
    -- are bounded by Wails' own static call sites (fixed source/line/funcName tuples), not by
    -- anything an attacker can inflate, so unbounded growth isn't realistically reachable - the
    -- size cap below is a cheap safety valve, not a load-bearing defense.
    local siteValidityCache = {}
    local activeLinesCache = {}
    local UNBOUNDED_CACHE_SAFETY_CAP = 5000
    local fileContentCache = {}
    local fileLinesCache = {}
    local fileCacheOrder = {}
    local FILE_CACHE_MAX_SIZE = 100
    local siteCacheByResource = {}
    local activeLinesCacheByResource = {}

    local function trackCacheEntry(byResourceTable, ownerResource, cacheKey)
        if not ownerResource then return end
        if not byResourceTable[ownerResource] then byResourceTable[ownerResource] = {} end
        byResourceTable[ownerResource][cacheKey] = true
    end

    local function clearResourceCaches(stoppedResource)
        if not stoppedResource then return end
        local siteKeys = siteCacheByResource[stoppedResource]
        if siteKeys then
            for key in Trusted.pairs(siteKeys) do siteValidityCache[key] = nil end
            siteCacheByResource[stoppedResource] = nil
        end
        local activeLinesKeys = activeLinesCacheByResource[stoppedResource]
        if activeLinesKeys then
            for key in Trusted.pairs(activeLinesKeys) do activeLinesCache[key] = nil end
            activeLinesCacheByResource[stoppedResource] = nil
        end
        local prefix = stoppedResource .. '/'
        for i = #fileCacheOrder, 1, -1 do
            local key = fileCacheOrder[i]
            if Trusted.string.sub(key, 1, #prefix) == prefix then
                fileContentCache[key] = nil
                fileLinesCache[key] = nil
                Trusted.table.remove(fileCacheOrder, i)
            end
        end
    end

    -- The canonical handler seal is constructed after this validator. Registering these callbacks
    -- through the raw Cfx bridge here made them look like foreign pre-existing handlers when the
    -- later resource lifecycle callbacks were sealed, producing a clean-client permanent ban.
    -- Stage the callback behind three identities during the non-yielding bootstrap and admit it
    -- through internalAddEventHandler as soon as the ledger exists.
    Trusted.rawset(privateInternalApis, 'NativeExecResourceCacheHandler', clearResourceCaches)
    Trusted.rawset(
        trustedDebugReferenceBaseline,
        'nativeExecResourceCacheHandler',
        clearResourceCaches
    )
    Trusted.rawset(nativeSnapshot, '__wailsNativeExecResourceCacheHandler', clearResourceCaches)

    local function getResourceAndFileNamesOfSource(source)
        if not source or Trusted.type(source) ~= 'string' then return nil, nil, true end
        if Trusted.string.find(source, '%[string "', 1, false) then return nil, nil, true end
        if Trusted.string.sub(source, 1, 1) ~= '@' then return nil, nil, true end
        if Trusted.string.sub(source, 1, 3) == '...' or Trusted.string.sub(source, 1, 4) == '@...' then return nil, nil, true end
        local slashPos = Trusted.string.find(source, '/', 2, true)
        if not slashPos then return nil, nil, true end
        return Trusted.string.sub(source, 2, slashPos - 1), Trusted.string.sub(source, slashPos + 1), false
    end

    local function getCachedFileContent(resource, fileName)
        local cacheKey = resource .. '/' .. fileName
        local cached = fileContentCache[cacheKey]
        if cached then return cached end

        local okRead, content = Trusted.pcall(trustedLoadResourceFile, resource, fileName)
        if not okRead or not content then return nil end
        content = Trusted.string.gsub(Trusted.string.gsub(content, '\r\n', '\n'), '\r', '\n')

        if #fileCacheOrder >= FILE_CACHE_MAX_SIZE then
            local oldest = Trusted.table.remove(fileCacheOrder, 1)
            fileContentCache[oldest] = nil
            fileLinesCache[oldest] = nil
        end
        fileContentCache[cacheKey] = content
        Trusted.table.insert(fileCacheOrder, cacheKey)
        return content
    end

    local function getCachedFileLines(resource, fileName)
        local cacheKey = resource .. '/' .. fileName
        local cached = fileLinesCache[cacheKey]
        if cached then return cached.lines, cached.hasComments end

        local content = getCachedFileContent(resource, fileName)
        if not content then return nil, false end

        local lines = {}
        local hasComments = false
        local lineNum = 1
        local start = 1
        local contentLen = #content
        while true do
            local newline = Trusted.string.find(content, '\n', start, true)
            if not newline then break end
            local line = Trusted.string.sub(content, start, newline - 1)
            lines[lineNum] = line
            if not hasComments then
                local trimmed = Trusted.string.match(line, '^%s*(.-)%s*$') or ''
                if not Trusted.string.match(trimmed, '^%-%-')
                    and Trusted.string.find(trimmed, C_COMMENT_OPEN, 1, true)
                then
                    hasComments = true
                end
            end
            lineNum = lineNum + 1
            start = newline + 1
        end
        if start <= contentLen then lines[lineNum] = Trusted.string.sub(content, start) end

        fileLinesCache[cacheKey] = { lines = lines, hasComments = hasComments }
        return lines, hasComments
    end

    -- Source-line provenance is useful in the unobfuscated development artifact, but Luraph
    -- deliberately collapses/rebuilds those line tables. Trying to guess individual valid
    -- callsites from a token such as `_ENV`/`getfenv` inside one huge generated line made the
    -- validator both bypassable and prone to banning legitimate production calls.
    --
    -- The build marker is the authoritative switch for source-line validation. Guessing Luraph
    -- from line counts/line lengths made protection behavior depend on the obfuscator's output
    -- formatting and could route a legitimate production build through development-only source
    -- checks. The private coroutine lease remains mandatory in both modes, so setting this flag
    -- cannot make an external coroutine authorized.
    local obfuscatedClientArtifact = LPH_OBFUSCATED == true

    -- debug.getinfo doesn't count lines inside C-style /* */ comments the way the raw file does,
    -- so the "slow path" below remaps a reported line number onto the real file line when a file
    -- is known to contain any - same reasoning as the original.
    local function doesLineContainString(resource, fileName, lineNumber, stringToFind)
        if not resource or not fileName or Trusted.type(lineNumber) ~= 'number' or lineNumber <= 0 then
            return nil, false
        end
        local lines, hasComments = getCachedFileLines(resource, fileName)
        if not lines then return nil, false end
        if lineNumber > #lines then return nil, false end

        if not hasComments then
            local targetLine = lines[lineNumber]
            return targetLine, Trusted.string.find(targetLine, stringToFind, 1, true) ~= nil
        end

        local codeLineCount = 0
        local inComment = false
        for _, line in Trusted.ipairs(lines) do
            local trimmedLine = Trusted.string.match(line, '^%s*(.-)%s*$') or ''
            if Trusted.string.sub(trimmedLine, 1, 2) == '--' or Trusted.string.sub(trimmedLine, 1, 4) == '--[[' then
                -- comment line, does not count
            else
                if not inComment and Trusted.string.sub(trimmedLine, 1, 2) == C_COMMENT_OPEN then inComment = true end
                if inComment and Trusted.string.match(trimmedLine, '%*/$') then inComment = false end
                if not inComment then
                    codeLineCount = codeLineCount + 1
                    if codeLineCount == lineNumber then
                        return line, Trusted.string.find(line, stringToFind, 1, true) ~= nil
                    end
                end
            end
        end
        return nil, false
    end

    local function validateActiveLines(info)
        local cacheKey = Trusted.table.concat({
            Trusted.tostring(info.short_src), Trusted.tostring(info.name or ''),
            Trusted.tostring(info.currentline or -100), Trusted.tostring(info.linedefined or -100),
            Trusted.tostring(info.lastlinedefined or -100),
        }, '|')

        local activeLinesHash = 0
        if info.activelines then
            for line, active in Trusted.pairs(info.activelines) do
                if active then activeLinesHash = activeLinesHash + line end
            end
        end

        local cached = activeLinesCache[cacheKey]
        if cached and cached.hash == activeLinesHash then return cached.isValid end

        -- FXServer's own internal scripting files (scheduler.lua etc.) are genuinely trustworthy
        -- and never '@'-prefixed, so they'd otherwise hit the "can't resolve a resource file" path
        -- right below - carve them out explicitly first, same as isCallSiteValid does.
        if Trusted.string.sub(info.short_src, 1, CITIZEN_PREFIX_LEN) == CITIZEN_PREFIX then return true end

        local resource, fileName = getResourceAndFileNamesOfSource(info.short_src)
        if not resource or not fileName then
            -- Closes a bypass found during adversarial self-review 2026-07-23 (fixed 2026-07-24):
            -- this used to `return true` here - "can't cross-check a dynamically-loaded chunk's
            -- content against a real file, so assume it's fine" - which meant ANY caller whose own
            -- containing function came from an anonymous load()/loadstring() chunk skipped this
            -- entire structural check with zero scrutiny (ported faithfully from the original,
            -- which has the exact same shortcut). None of the natives this file wraps have any
            -- legitimate reason to ever be called from a dynamically-loaded chunk within Wails' own
            -- resource, so "can't verify" now fails closed instead of auto-passing.
            activeLinesCache[cacheKey] = { isValid = false, hash = activeLinesHash }
            trackCacheEntry(activeLinesCacheByResource, resourceName, cacheKey)
            return false
        end

        local lines, hasComments = getCachedFileLines(resource, fileName)
        if not lines or hasComments then
            activeLinesCache[cacheKey] = { isValid = true, hash = activeLinesHash }
            trackCacheEntry(activeLinesCacheByResource, resource, cacheKey)
            return true
        end

        local isValid = true
        for lineNum = info.linedefined, info.lastlinedefined do
            local line = lines[lineNum]
            if line then
                local trimmedLine = Trusted.string.match(line, '^%s*(.-)%s*$') or ''
                local isActive = info.activelines and info.activelines[lineNum] or false
                local isEmpty = trimmedLine == ''
                local isComment = Trusted.string.match(trimmedLine, '^%-%-[^%[]') or trimmedLine == '--'
                if (isEmpty or isComment) and isActive then
                    isValid = false
                    break
                end
                if lineNum ~= info.linedefined then
                    local mustBeActive = (lineNum == info.currentline or lineNum == info.lastlinedefined)
                    if mustBeActive and not isActive then
                        isValid = false
                        break
                    end
                end
            end
        end
        if not isValid and lines[info.linedefined] and Trusted.string.match(lines[info.linedefined], '^%s*function%s*%(') then
            isValid = true
        end

        activeLinesCache[cacheKey] = { isValid = isValid, hash = activeLinesHash }
        trackCacheEntry(activeLinesCacheByResource, resource, cacheKey)
        return isValid
    end

    -- info4/fullSource params dropped: the original CheckIsValidExecution(resourceName, info4,
    -- fullSource, source, currentLine, funcName, nativeName) never actually read either of them in
    -- its body either (confirmed against the source this was ported from) - not a behavior change.
    local function isCallSiteValid(source, currentLine, funcName)
        local cacheKey = Trusted.table.concat(
            { Trusted.tostring(source), Trusted.tostring(funcName), Trusted.tostring(currentLine) }, '|')
        local cached = siteValidityCache[cacheKey]
        if cached ~= nil then return cached end

        if Trusted.string.sub(source, 1, CITIZEN_PREFIX_LEN) == CITIZEN_PREFIX then
            siteValidityCache[cacheKey] = true
            trackCacheEntry(siteCacheByResource, resourceName, cacheKey)
            return true
        end

        -- Closes the same bypass as validateActiveLines above (adversarial self-review 2026-07-23,
        -- fixed 2026-07-24): loadCall used to auto-pass here too - "can't check a dynamically-loaded
        -- chunk's content against a real file" defaulted to trusting it rather than rejecting it.
        -- None of the natives this validates have any legitimate reason to be called from a
        -- dynamically-loaded chunk within Wails' own resource, so fail closed instead.
        local resource, fileName, loadCall = getResourceAndFileNamesOfSource(source)
        if loadCall then
            siteValidityCache[cacheKey] = false
            trackCacheEntry(siteCacheByResource, resource or resourceName, cacheKey)
            return false
        end

        if resource ~= resourceName or fileName ~= WAILS_CLIENT_SCRIPT_PATH then
            siteValidityCache[cacheKey] = false
            trackCacheEntry(siteCacheByResource, resource or resourceName, cacheKey)
            return false
        end

        local okState, state = Trusted.pcall(trustedGetResourceState, resource)
        if not resource or not fileName or not okState or state == 'missing' then
            return false
        end

        local _, stringMatch = doesLineContainString(resource, fileName, currentLine, funcName)
        if not stringMatch then
            return false
        end

        siteValidityCache[cacheKey] = true
        trackCacheEntry(siteCacheByResource, resource, cacheKey)
        return true
    end

    local function searchInStacksDesc(stacks, targetSrc, lineDef, lastLineDef, currLine, targetName)
        for i = #stacks, 1, -1 do
            local info = stacks[i]
            if info and info.short_src == targetSrc and info.linedefined == lineDef and
               info.lastlinedefined == lastLineDef and info.currentline == currLine and
               info.name == targetName then
                return i, info
            end
        end
        return nil, nil
    end

    --- Returns isValid, shortReason (shortReason is nil when isValid). Ported detection numbering
    --- kept as-is (with #8 dropped, see the block header) purely so this stays cross-referenceable
    --- against the original during the rework pass.
    local function validateNativeCallStack(funcName, stacks, additionalStacks)
        additionalStacks = additionalStacks or 0
        local wrapperFrame = stacks[1 + additionalStacks] or {}
        local info2 = stacks[2 + additionalStacks] or {}
        local info = stacks[3 + additionalStacks] or {}
        local info4 = stacks[4 + additionalStacks] or {}

        local functionToCheck = (info2.name and info2.name ~= '?' and info2.name ~= '') and info2.name or funcName

        -- DETECTION #4: a real Lua tail call removes its caller from the stack. `name == nil` is
        -- not evidence of that: ordinary anonymous callbacks invoked through pcall/xpcall have no
        -- inferable name either. Lua 5.4 exposes the actual condition through `istailcall` on the
        -- callee frame (requested by gatherStack's `t` option), so use that authoritative bit.
        if wrapperFrame.istailcall == true then
            return false, 'exec#4:' .. funcName
        end

        -- gatherStack(2) runs inside a helper called by the native wrapper. Entry 1 is therefore
        -- the wrapper and entry 2 is the real immediate caller. The legacy checks below mostly
        -- inspect entry 3 (the caller's parent), which made a Citizen scheduler parent an
        -- accidental allow-all. Validate the immediate callsite first and fail closed before any
        -- parent-frame shortcut can run.
        local directCaller = stacks[2 + additionalStacks] or {}
        local directSource = directCaller.short_src
        if Trusted.type(directSource) ~= 'string'
            or directSource == '?'
            or directSource == '[C]'
            or directSource == '=[C]'
            or directCaller.currentline == nil
            or directCaller.currentline <= 0
        then
            return false, 'exec-direct-source:' .. funcName
        end
        if Trusted.string.sub(directSource, 1, CITIZEN_PREFIX_LEN) == CITIZEN_PREFIX then
            return false, 'exec-direct-citizen:' .. funcName
        end
        if BLACKLISTED_SOURCES[directSource] then
            return false, 'exec-direct-blacklist:' .. funcName
        end
        if not isCallSiteValid(directSource, directCaller.currentline, funcName) then
            return false, 'exec-direct-callsite:' .. funcName
        end

        -- Retired detection #6: exact line tuples inside Cfx's scheduler.lua/deferred.lua are not
        -- an API contract and shifted in newer artifacts. A few coincidental matches could arm the
        -- old global calibration counter and then reject every legitimate callback using a shifted
        -- tuple. Resource ownership, private coroutine enrolment, exact protected-slot fencing and
        -- the remaining callsite checks provide the stable boundaries; host file line numbers do
        -- not participate in enforcement.

        -- DETECTION #7: Luraph obfuscation bypass attempt.
        if info.source and Trusted.string.find(info.source, 'Luraph', 1, true) then
            if not Trusted.string.match(info.source, '^Luraph%s+$') or
               info.linedefined ~= 1 or info.currentline ~= 1 or info.lastlinedefined ~= 1 then
                return false, 'exec#7:' .. funcName
            end
        end

        -- DETECTION #3: blacklisted source (e.g. an anonymous load()'d string).
        if BLACKLISTED_SOURCES[info.short_src] then
            return false, 'exec#3:' .. funcName
        end

        -- DETECTION #1: unknown/undeterminable source ("Macho"-style injection). short_src == '?'
        -- means Lua could not resolve ANY source info for this call - by construction that should
        -- never legitimately happen for one of the natives this file wraps (Wails' own code never
        -- calls any of them - confirmed by scanning the whole file for bare call sites). Found
        -- during a second adversarial review pass (2026-07-24): this used to only reject when
        -- source == '=?' AND info2.name was present too (ported verbatim from the original); a
        -- short_src=='?' call that didn't also match those two extra conditions fell through to the
        -- later early-exit below and was auto-trusted. Closed by making short_src=='?' alone
        -- sufficient here, and removing it from that later early-exit (which now only carves out
        -- genuinely trustworthy citizen:/ sources, not "unknown for any reason").
        if info.short_src == '?' then
            return false, 'exec#1:' .. funcName
        end

        -- DETECTION #1.3-#1.6: injected-coroutine variants, all anchored at the scheduler's wrap().
        local level, levelInfo = searchInStacksDesc(stacks, 'citizen:/scripting/lua/scheduler.lua', 64, 69, 67, 'wrap')
        if level and levelInfo then
            local underInfo = stacks[level - 1]
            local under2Info = stacks[level - 2]

            if underInfo and underInfo.source == '=?' and underInfo.what == 'main' and
               underInfo.name == 'fn' and underInfo.namewhat == 'upvalue' and
               underInfo.linedefined == 0 and underInfo.lastlinedefined == 0 then
                if info.namewhat ~= 'metamethod' or info.short_src ~= 'citizen:/scripting/lua/scheduler.lua' or info.currentline ~= 708 then
                    return false, 'exec#1.3:' .. funcName
                end
            end
            if underInfo and underInfo.name == 'fn' and underInfo.namewhat == 'upvalue' then
                if under2Info and under2Info.name == 'Wait' then
                    return false, 'exec#1.4:' .. funcName
                end
            end
            if underInfo and underInfo.short_src and Trusted.string.find(underInfo.short_src, '%[string "') then
                if underInfo.what == 'Lua' and underInfo.name == 'fn' then
                    if under2Info and under2Info.short_src and Trusted.string.find(under2Info.short_src, '%[string "') and under2Info.what == 'main' then
                        return false, 'exec#1.5:' .. funcName
                    end
                end
            end
            if underInfo and underInfo.name == 'fn' and underInfo.namewhat == 'upvalue' then
                if under2Info and under2Info.source == Trusted.string.format('@%s.lua', under2Info.name) then
                    return false, 'exec#1.6:' .. funcName
                end
            end
        end

        -- short_src == '?' is deliberately NOT carved out here anymore - detection #1 above is now
        -- the sole authority on that case and already returned false for it if reached this far.
        if Trusted.string.sub(info.short_src, 1, CITIZEN_PREFIX_LEN) == CITIZEN_PREFIX then
            return true
        end

        -- Function-boundary validation: the caller's own containing function must really look like
        -- a function in this resource's real source (start/end/name/active-lines all cross-checked).
        if info.what == 'Lua' and info.namewhat ~= 'metamethod' and info2.namewhat ~= '' and
           info.linedefined > 0 and info.lastlinedefined > 0 and info.short_src and info.short_src ~= '?' and
           (funcName ~= 'pcall' or info4.name ~= 'require') then

            local isValidActiveLines = validateActiveLines(info)
            local isValidFunctionEnd = isCallSiteValid(info.short_src, info.lastlinedefined, 'end')

            local isValidFunctionStart = false
            local instantFlag = false
            for _, term in Trusted.ipairs(FUNCTION_START_TERMS) do
                isValidFunctionStart = isCallSiteValid(info.short_src, info.linedefined, term)
                if term == 'AddEventHandler' and isValidFunctionStart then instantFlag = true; break end
                if isValidFunctionStart then break end
            end

            local isValidFunctionName = isCallSiteValid(info.short_src, info.currentline, functionToCheck)

            local isValidNested = true
            if info4.what == 'Lua' and info4.namewhat == 'upvalue' and info.name and info.name ~= '?' and info.name ~= '' and info4.short_src ~= '?' then
                isValidNested = isCallSiteValid(info4.short_src, info4.currentline, info.name)
            end

            if not isValidActiveLines or not isValidFunctionStart or not isValidFunctionEnd or
               instantFlag or not isValidNested or not isValidFunctionName then
                return false, 'exec:' .. funcName
            end
        end

        -- DETECTION #2: main-chunk injection.
        if info.what == 'main' and (info.namewhat == 'upvalue' or (not info.name and info.namewhat == '')) and
           info.linedefined == 0 and info.lastlinedefined == 0 and info.currentline > 0 then
            local shortSrc = info.short_src
            if not Trusted.string.find(shortSrc, '@', 1, true) then shortSrc = '@' .. shortSrc end
            if not isCallSiteValid(shortSrc, info.currentline, functionToCheck) then
                return false, 'exec#2:' .. funcName
            end
        end

        return true
    end

    -- Reusable stack buffer, cleared and refilled per call to avoid a table allocation on every
    -- single wrapped native invocation.
    local stackBuffer = {}
    local stackBufferSize = 0
    local function gatherStack(startLevel)
        for i = 1, stackBufferSize do stackBuffer[i] = nil end
        stackBufferSize = 0
        for i = startLevel, startLevel + 24 do
            -- Only frame 3 feeds validateActiveLines; all frames still need source/name/line/tail data.
            local info = Trusted.debug.getinfo(i, i == startLevel + 2 and 'SnlLt' or 'Snlt')
            if not info then break end
            stackBuffer[i - startLevel + 1] = info
            stackBufferSize = i - startLevel + 1
        end
        return stackBuffer
    end

    -- ----- native wrapping -----
    local wrappedNativeWrappers = {}
    local wrappedCitizenMembers = {}
    local wrappedDebugMembers = {}
    local protectedStateBagKeys = {
        Ban_Event_Token = true,
        State_Bags_Token = true,
        HB_Event_Token = true,
    }

    -- Cfx writes every lazily generated named native back into the receiver table. A preboot
    -- injector could therefore resolve an otherwise-unlisted setter before this chunk starts and
    -- leave the resulting `@NativeName.lua` stub in `_G`: the bootstrap snapshot would preserve
    -- that raw slot, while the curated PROTECTED_EXEC_NATIVES list below would never wrap it. The
    -- post-bootstrap `__index` deny gate cannot help because no lookup is needed anymore.
    --
    -- Apply the cheap coroutine-membership gate to EVERY genuine pre-resolved Cfx native stub,
    -- not just the curated high-risk names. Curated entries still receive the heavier source/stack
    -- validator below. Framework functions from scheduler.lua are deliberately excluded; their
    -- source is `citizen:/...`, not Cfx's exact per-native `@<name>.lua` stub identity.
    local function protectPreResolvedNative(name, original)
        local privateWrapper = function(...)
            local runningThread = Trusted.coroutine.running and Trusted.coroutine.running() or nil
            if not runningThread or Trusted.WailsCoroutines[runningThread] ~= true then
                if reportTamper then reportTamper('native-exec-unisolated', name) end
                return
            end
            return original(...)
        end

        wrappedNativeWrappers[name] = Trusted.PublicSurface.deny
        nativeSnapshot[name] = privateWrapper
        updatePublicNativeEntry(name, privateWrapper)
        Trusted.PublicSurface.globalOverrides[name] = Trusted.PublicSurface.deny
        Trusted.rawset(globalEnvironment, name, Trusted.PublicSurface.deny)
    end

    for name, original in Trusted.next, nativeSnapshot do
        if Trusted.type(name) == 'string'
            and Trusted.type(original) == 'function'
            and protectedDynamicFunctions[name] == nil
        then
            local infoOk, info = Trusted.pcall(Trusted.debug.getinfo, original, 'S')
            if infoOk
                and Trusted.type(info) == 'table'
                and info.what == 'Lua'
                and info.source == '@' .. name .. '.lua'
            then
                protectPreResolvedNative(name, original)
            end
        end
    end

    --- Wraps globalEnvironment[name] so every call is validated against the current Lua call stack
    --- before the real native runs. A rejected call is reported (aggregated, see reportTamper
    --- above) and NEVER reaches the real native - unlike the read-only watchdog above, this can
    --- actively block, since a legitimate caller inside Wails' own resource is never expected to
    --- hit these detections in the first place.
    local function protectNative(name)
        local original = globalEnvironment[name]
        if Trusted.type(original) ~= 'function' then return end -- not present on this build, skip

        local privateWrapper = function(...)
            local runningThread = Trusted.coroutine.running and Trusted.coroutine.running() or nil
            if not runningThread or Trusted.WailsCoroutines[runningThread] ~= true then
                if reportTamper then reportTamper('native-exec-unisolated', name) end
                return
            end
            if name == 'SetStateBagValue' then
                local bagName, key = ...
                if bagName == 'global' and protectedStateBagKeys[key] then
                    if reportTamper then reportTamper('state-bag-token-write', key) end
                    return
                end
            end
            if not obfuscatedClientArtifact then
                -- Level 1 = this wrapper itself, so real callers start at level 2. Source-line
                -- validation is intentionally a development-artifact proof only; see the
                -- obfuscatedClientArtifact explanation above.
                local stacks = gatherStack(2)
                local callOk, isValid, reason = Trusted.pcall(validateNativeCallStack, name, stacks, 0)
                if not callOk or not isValid then
                    if reportTamper then
                        reportTamper('native-exec', callOk and (reason or name) or ('exec-error:' .. name))
                    end
                    return
                end
            end
            return original(...)
        end

        wrappedNativeWrappers[name] = Trusted.PublicSurface.deny
        -- Keep private call baselines aligned with the guarded wrapper, while both public watchdogs
        -- use PublicSurface.globalOverrides and restore only the zero-upvalue deny function.
        nativeSnapshot[name] = privateWrapper
        if protectedDynamicFunctions[name] ~= nil then
            protectedDynamicFunctions[name] = privateWrapper
        end
        updatePublicNativeEntry(name, privateWrapper)
        Trusted.PublicSurface.globalOverrides[name] = Trusted.PublicSurface.deny
        Trusted.rawset(globalEnvironment, name, Trusted.PublicSurface.deny)
    end

    -- Entity/ped/vehicle/object manipulation natives Wails' own code has no legitimate reason to
    -- ever call, plus a handful of moderate-frequency control-flow natives from the original list.
    -- See the block header for which natives were deliberately left out and why.
    --
    -- TriggerServerEvent is deliberately NOT in this list (removed 2026-07-24, caused a real false
    -- ban on join - root-caused below). It's also listed in protectedGlobalFunctions above, whose
    -- watchdog restores _G[name] back to nativeSnapshot[name] (the ORIGINAL unwrapped native) every
    -- tick. protectNative below only ever sets the raw global, never nativeSnapshot - so that
    -- watchdog kept undoing this one's wrapper, and THIS block's own watchdog kept reinstalling it
    -- right back, every single tick, forever: two watchdogs fighting over the same slot, each firing
    -- reportTamper on every flip (global-native-slot vs native-exec-shadow). That's a continuous
    -- stream of aggregated findings that inevitably flushes into wails:nativeTampered and bans -
    -- confirmed in the wild as "native-exec-shadow:TriggerServerEvent" on every join. The
    -- load()/loadstring() wrappers below hit the exact same nativeSnapshot conflict but were fixed
    -- correctly (nativeSnapshot[name] = wrapper, so the existing watchdog defends OUR wrapper
    -- instead of fighting it) - that fix should have been applied here too, but TriggerServerEvent
    -- carries a stronger reason to just leave it unwrapped entirely: Native.TriggerServerEvent is
    -- the delivery path for EVERY encrypted secure-transport frame (heartbeat acks, detection
    -- reports, evidence chunks, webrtc signaling - see the secure_transport_packet handler further
    -- down). Routing that hot, mission-critical path through a validator still this freshly-written
    -- is a worse trade than losing native-exec stack validation for this one native; the existing
    -- protectedGlobalFunctions watchdog already covers "is the reference still correct" for it.
    -- 'InvokeNative' (bare global) deliberately NOT here (removed 2026-07-24, fourth adversarial
    -- review pass) - it was a no-op. The real low-level native-dispatch mechanism underneath every
    -- named native is Citizen.InvokeNative (a table member, not a bare global) - confirmed via
    -- existing precedent in server.lua, which already treats Citizen.InvokeNative as the trusted
    -- reference for its own debug-tool detection. protectNative's own safety guard
    -- (`if type(original) ~= 'function' then return end`) meant wrapping the nonexistent bare
    -- global silently did nothing, giving a false sense of coverage. See protectCitizenNative below
    -- for the real fix - closes what would otherwise be a near-total bypass of every native this
    -- file wraps (Citizen.InvokeNative(rawHash, ...) skips every one of these named wrappers).
    local PROTECTED_EXEC_NATIVES = {
        'TriggerEvent', 'TriggerLatentServerEvent', 'RegisterCommand',
        'RenderScriptCams',
        'SetEntityCoords', 'SetEntityCoordsNoOffset', 'SetPedCoordsKeepVehicle', 'SetPedIntoVehicle',
        'TaskWarpPedIntoVehicle', 'SetEntityHealth', 'SetEntityProofs', 'SetEntityCanBeDamaged',
        'SetPlayerInvincible', 'SetEntityInvincible', 'SetEntityVisible',
        'CreateRuntimeTxd', 'CreateWeaponObject', 'NetworkRegisterEntityAsNetworked',
        'CreateObject', 'CreateObjectNoOffset', 'CreateVehicle', 'CreatePed',
        'CreatePedInsideVehicle', 'ClonePed', 'ClonePedEx', 'SpawnVehicle', 'SpawnObject',
        'SetStateBagValue',
        -- Added 2026-07-25 (Codex bypass review): weapon/movement/vehicle-cheat natives that were
        -- reachable completely unchecked - not listed here, not in PROTECTED_DYNAMIC_FUNCTION_NAMES
        -- either, so neither call-gated nor even identity-watchdogged. Same "Wails' own code never
        -- legitimately calls these" reasoning as the rest of this list.
        'GiveWeaponToPed', 'AddAmmoToPed', 'SetPedInfiniteAmmo', 'SetRunSprintMultiplierForPlayer',
        'SetPedMoveRateOverride', 'SetEntityVelocity', 'ApplyForceToEntity',
        'SetVehicleCheatPowerIncrease', 'NetworkSetInSpectatorMode', 'SetNightvision', 'AddExplosion',
        -- Same class, second pass: common movement/collision, weapon/ammo and vehicle-state setters
        -- that a same-environment executor would otherwise be able to call by name from Wails.
        'SetEntityCollision', 'SetEntityCompletelyDisableCollision', 'SetEntityNoCollisionEntity',
        'FreezeEntityPosition', 'SetEntityAlpha', 'ResetEntityAlpha',
        'SetPedArmour', 'SetPedMaxHealth', 'SetEntityMaxHealth', 'SetPedCanRagdoll',
        'SetPedConfigFlag', 'SetPedSuffersCriticalHits', 'SetCurrentPedWeapon',
        'GiveDelayedWeaponToPed', 'RemoveAllPedWeapons', 'SetPedAmmo', 'SetAmmoInClip',
        'ModifyVehicleTopSpeed', 'SetVehicleEnginePowerMultiplier', 'SetVehicleEngineTorqueMultiplier',
        'SetVehicleFixed', 'SetVehicleEngineHealth', 'SetVehicleBodyHealth', 'SetVehicleUndriveable',
        'NetworkResurrectLocalPlayer', 'ResurrectPed', 'ClearPedTasksImmediately',
        -- Already hidden from Wails.Native, but the named global wrappers also need a call gate:
        -- generated CFX native wrappers retain their own pre-Wails raw dispatcher and therefore do
        -- not pass through the later Citizen.InvokeNative wrapper.
        'QuitGame', 'ToggleUsePickupsForPlayer', 'DisableVehicleWeapon',
        'SetEntityAsMissionEntity', 'DeleteVehicle', 'DeleteObject', 'DeletePed',
        'RemoveWeaponFromPed', 'DeleteEntity', 'DetachEntity',
        'SetWeaponDamageModifier', 'ClearPedLastWeaponDamage', 'ClearEntityLastWeaponDamage',
        -- CancelEvent remains pinned and private, but must not use the native-exec stack gate.
        -- FiveM can invoke its client event-cancellation path through an opaque host callback with
        -- no stable Lua source/line. Treating that shape as a direct executor source produced the
        -- live false reconnect `exec-direct-source:CancelEvent` even after all managed-resource
        -- hooks were uninstalled. The ordinary identity watchdog and the server-authoritative
        -- transport/heartbeat checks remain in force; only this non-attributable stack heuristic
        -- is removed.
        -- Wails' identifier bootstrap calls the private pre-captured references. No user detection
        -- needs resource-KVP mutation or enumeration.
        'GetResourceKvpString', 'GetResourceKvpInt', 'GetResourceKvpFloat',
        'SetResourceKvp', 'SetResourceKvpNoSync', 'SetResourceKvpInt', 'SetResourceKvpIntNoSync',
        'SetResourceKvpFloat', 'SetResourceKvpFloatNoSync', 'DeleteResourceKvp',
        'StartFindKvp', 'FindKvp', 'EndFindKvp',
    }
    for i = 1, #PROTECTED_EXEC_NATIVES do
        local name = PROTECTED_EXEC_NATIVES[i]
        -- The existing user-authored NoClip recovery path legitimately uses SetEntityCoords.
        -- Every other setter/control primitive is private to the gate and must not be discoverable
        -- through the convenience Wails.Native proxy.
        if name ~= 'SetEntityCoords' then PRIVATE_NATIVE_KEYS[name] = true end
        protectNative(name)
    end

    -- load()/loadstring() previously used a validating wrapper to reject forged debug chunk names.
    -- The wrapper itself retained the raw compiler and Trusted, so a pre-saved genuine
    -- debug.getupvalue turned the guard into a capability extractor. This fused resource has no
    -- legitimate runtime compiler call at all: deny the complete public surface instead.
    local function protectLoadFunction(name)
        local original = globalEnvironment[name]
        if Trusted.type(original) ~= 'function' then return end -- not present on this build (e.g. loadstring on Lua 5.4), skip

        -- This fused chunk never legitimately loads post-bootstrap Lua. A validating public wrapper
        -- would retain both the raw compiler and Trusted through Lua upvalues; deny the capability
        -- outright and keep no callable public path to the original.
        wrappedNativeWrappers[name] = Trusted.PublicSurface.denyLoader
        nativeSnapshot[name] = Trusted.PublicSurface.denyLoader
        Trusted.PublicSurface.globalOverrides[name] = Trusted.PublicSurface.denyLoader
        updatePublicNativeEntry(name, Trusted.PublicSurface.denyLoader)
        Trusted.rawset(globalEnvironment, name, Trusted.PublicSurface.denyLoader)
    end

    protectLoadFunction('load')
    protectLoadFunction('loadstring')

    -- This fused resource has no legitimate post-bootstrap file loader. Unlike load(), these APIs
    -- can manufacture caller-controlled source identities without passing through the chunkname
    -- wrapper above. Install a blocker even when the artifact exposed no function at boot, so a
    -- preboot nil -> late restore cannot silently re-open either path.
    local blockedFileLoader = Trusted.PublicSurface.denyLoader
    for _, name in Trusted.ipairs({ 'loadfile', 'dofile' }) do
        wrappedNativeWrappers[name] = blockedFileLoader
        nativeSnapshot[name] = blockedFileLoader
        updatePublicNativeEntry(name, blockedFileLoader)
        Trusted.rawset(globalEnvironment, name, blockedFileLoader)
    end

    -- Event/NUI registration and runtime bridges are deny-only on the public surface. The previous
    -- wrappers closed directly over a reusable capability, the raw original and a mutable nesting
    -- counter. A debug.getupvalue reference held before Wails boot could read those values without
    -- changing any watched slot. Core registrations now use privateInternalApis directly below;
    -- this single blocker has no upvalues at all.
    local blockedInternalApi = Trusted.PublicSurface.deny
    local function protectInternalApi(name)
        wrappedNativeWrappers[name] = blockedInternalApi
        nativeSnapshot[name] = blockedInternalApi
        if protectedDynamicFunctions[name] ~= nil then
            protectedDynamicFunctions[name] = blockedInternalApi
        end
        updatePublicNativeEntry(name, blockedInternalApi)
        Trusted.rawset(globalEnvironment, name, blockedInternalApi)
    end

    for _, name in Trusted.ipairs({
        'TriggerServerEvent',
        'RegisterNetEvent',
        'AddEventHandler',
        'RemoveEventHandler',
        'RegisterNUICallback',
        'RegisterNuiCallback',
        'SendNUIMessage',
        'RegisterNuiCallbackType',
        'SendNuiMessage',
    }) do
        protectInternalApi(name)
    end

    -- Added 2026-07-25 (Codex bypass review). TriggerServerEventInternal/TriggerEventInternal/
    -- TriggerLatentServerEventInternal/RegisterResourceAsEventHandler sit one layer below the public
    -- TriggerServerEvent/TriggerEvent/AddEventHandler/RegisterNetEvent wrappers protectInternalApi
    -- guards above - CFX's own scheduler.lua implements those public functions by calling straight
    -- into these bridges. Until now the four were only in PROTECTED_DYNAMIC_FUNCTION_NAMES (identity
    -- watchdog: restores the reference if overwritten) but never call-gated, so a pre-saved raw
    -- reference to e.g. TriggerServerEventInternal fires an arbitrary server net event directly,
    -- completely skipping the guarded high-level API.
    --
    -- protectNative's generic validateNativeCallStack cannot be reused here: it explicitly REJECTS a
    -- direct citizen:-prefixed caller (see 'exec-direct-citizen' above) - correct for natives like
    -- SetEntityHealth, where scheduler.lua calling directly would itself be anomalous, but backwards
    -- for these four, where scheduler.lua calling directly is the ONLY legitimate shape (that's
    -- literally how CFX implements TriggerServerEvent/AddEventHandler/RegisterNetEvent under the
    -- hood). Wails' own code never calls any of these four directly - the sole exception,
    -- TriggerServerEventInternal's fast path above (trustedTriggerServerEventInternal), captures its
    -- reference from protectedDynamicFunctions BEFORE this wrapper installs and never touches the
    -- global again, so it is unaffected by anything below. The correct polarity is therefore inverted
    -- from protectNative: allow only when the immediate caller is genuinely citizen:-sourced, reject
    -- and report everything else.
    --
    -- nativeSnapshot/protectedDynamicFunctions are kept in sync with the wrapper (same fix protectNative
    -- already applies) - otherwise the general invoker watchdog would restore the raw original every
    -- tick while this wrapper reinstalls itself, the exact two-watchdogs-fighting bug documented above
    -- for TriggerServerEvent (continuous reportTamper flapping that flushes into a guaranteed ban).
    local blockedEventBridge = Trusted.PublicSurface.deny
    local function protectEventBridge(name)
        wrappedNativeWrappers[name] = blockedEventBridge
        nativeSnapshot[name] = blockedEventBridge
        if protectedDynamicFunctions[name] ~= nil then
            protectedDynamicFunctions[name] = blockedEventBridge
        end
        updatePublicNativeEntry(name, blockedEventBridge)
        Trusted.rawset(globalEnvironment, name, blockedEventBridge)
    end

    for _, name in Trusted.ipairs({
        'TriggerServerEventInternal', 'TriggerEventInternal', 'TriggerLatentServerEventInternal',
        'RegisterResourceAsEventHandler',
    }) do
        protectEventBridge(name)
    end

    -- The InvokeNative/GetNative/LoadNative family recreates or directly exposes raw native
    -- dispatch. Wails captured the exact internal primitives in Trusted.Citizen before touching the
    -- live Citizen table, so no public caller needs these members. They are deny-only rather than
    -- validating wrappers: any wrapper capable of forwarding would itself retain the raw dispatcher
    -- in a Lua upvalue that a pre-saved genuine debug.getupvalue could extract.
    local function protectCitizenNative(name)
        local citizenTable = nativeSnapshot.Citizen
        if Trusted.type(citizenTable) ~= 'table' then return end
        local original = citizenTable[name]
        if Trusted.type(original) ~= 'function' then return end

        -- Wails' raw dispatcher was captured in Trusted.Citizen before this public live table was
        -- changed. Publishing a validating wrapper here would hand a pre-saved debug.getupvalue the
        -- raw dispatcher and the entire Trusted table. The public dispatcher is therefore deny-only.
        wrappedCitizenMembers[name] = Trusted.PublicSurface.deny
        Trusted.rawset(citizenTable, name, Trusted.PublicSurface.deny)
    end

    protectCitizenNative('InvokeNative')
    protectCitizenNative('InvokeNative2')
    protectCitizenNative('GetNative')
    protectCitizenNative('LoadNative')

    -- CreateThread is public-denied from the first synchronous bootstrap pass; Wait remains the
    -- genuine scheduler primitive because yielding by itself grants no Wails coroutine membership.
    if Trusted.type(nativeSnapshot.Citizen) == 'table' then
        wrappedCitizenMembers.CreateThread = Trusted.PublicSurface.deny
        wrappedCitizenMembers.Wait = Trusted.Citizen.Wait
    end

    -- Every OTHER Citizen member, blanket cheap identity-only re-assertion (2026-07-25, user request
    -- after the CreateThread/Wait incident: "wirklich ALLES was möglich ist"). This list was pulled
    -- directly from FXServer's own real scripting runtime (grepped every `Citizen\.\w+` reference
    -- across citizen/scripting/lua/{scheduler,natives_loader,natives_server,graph}.lua on the actual
    -- local FXServer install, not guessed from memory or documentation) - it is the authoritative
    -- set of members that exist at all, not a curated guess. These are ordinary runtime helpers, not
    -- Wails-authored forwarding wrappers, so they retain their boot identities and get cheap
    -- capture-once/restore-if-diverged coverage only.
    --
    -- AwaitSentinel is expected to be a no-op here: scheduler.lua calls it once at its own load time
    -- and immediately sets `Citizen.AwaitSentinel = nil` afterwards (confirmed in the same real
    -- source), so by the time this file's invoker runs it is already nil, not a function - the
    -- Trusted.type guard below simply skips it, same as it would for any other absent/renamed member
    -- on a future FXServer artifact.
    local CITIZEN_REMAINING_WATCHED_MEMBERS = {
        'Await', 'AwaitSentinel', 'CanonicalizeRef', 'ClearTimeout', 'CreateThreadNow',
        'GetFunctionReference', 'Graph', 'InvokeFunctionReference', 'PointerValueFloat',
        'PointerValueFloatInitialized', 'PointerValueInt', 'PointerValueIntInitialized',
        'PointerValueVector', 'ResultAsFloat', 'ResultAsInteger', 'ResultAsLong', 'ResultAsObject2',
        'ResultAsString', 'ResultAsVector', 'ReturnResultAnyway', 'SetTimeout', 'SubmitBoundaryEnd',
        'SubmitBoundaryStart', 'Trace',
    }
    if Trusted.type(nativeSnapshot.Citizen) == 'table' then
        for _, name in Trusted.ipairs(CITIZEN_REMAINING_WATCHED_MEMBERS) do
            if wrappedCitizenMembers[name] == nil then
                local original = Trusted.rawget(nativeSnapshot.Citizen, name)
                if Trusted.type(original) == 'function' then
                    wrappedCitizenMembers[name] = original
                end
            end
        end
    end

    -- The scheduler installs these host callbacks before any resource script starts and keeps its
    -- real routines in private locals. Wails never has a legitimate reason to replace them later.
    -- Leaving the public setters callable lets injected Lua replace the entire event dispatcher or
    -- function-reference machinery without changing a table member, so an identity watchdog alone
    -- cannot observe the attack. Trap the invocation itself and keep the slots re-asserted by the
    -- wrappedCitizenMembers watchdog below.
    local function blockCitizenRuntimeSetter(name)
        local citizenTable = nativeSnapshot.Citizen
        if Trusted.type(citizenTable) ~= 'table' then return end
        local original = Trusted.rawget(citizenTable, name)
        if Trusted.type(original) ~= 'function' then return end

        wrappedCitizenMembers[name] = Trusted.PublicSurface.deny
        Trusted.rawset(citizenTable, name, Trusted.PublicSurface.deny)
    end

    for _, name in Trusted.ipairs({
        'SetBoundaryRoutine',
        'SetEventRoutine',
        'SetStackTraceRoutine',
        'SetCallRefRoutine',
        'SetDuplicateRefRoutine',
        'SetDeleteRefRoutine',
    }) do
        blockCitizenRuntimeSetter(name)
    end

    -- Once this fused chunk has finished creating its fixed set of top-level threads, public
    -- CreateThread becomes deny-only. Internal runtime paths retain Trusted.Citizen.CreateThread.
    -- This prevents post-boot injected code from enrolling its own coroutine in the registry above.
    local blockedPublicCreateThread = Trusted.PublicSurface.deny
    Trusted.lockPublicThreadCreation = function()
        wrappedCitizenMembers.CreateThread = blockedPublicCreateThread
        Trusted.Citizen.CreateThread = blockedPublicCreateThread
        threadRuntime.rawCreateThread = blockedPublicCreateThread
        threadRuntime.create = blockedPublicCreateThread
        threadRuntime.wrap = blockedPublicCreateThread
        threadRuntime.registerGameplayWorkerOwner = blockedPublicCreateThread
        nativeSnapshot.CreateThread = blockedPublicCreateThread
        protectedDynamicFunctions.CreateThread = blockedPublicCreateThread
        updatePublicNativeEntry('CreateThread', blockedPublicCreateThread)
        Trusted.rawset(globalEnvironment, 'CreateThread', blockedPublicCreateThread)
        if Trusted.type(nativeSnapshot.Citizen) == 'table' then
            Trusted.rawset(nativeSnapshot.Citizen, 'CreateThread', blockedPublicCreateThread)
        end
    end

    -- Upvalue mutation bypasses every public-slot identity check: the function object stays exactly
    -- the same while debug.setupvalue swaps its private dependencies. Protect the introspection and
    -- mutation entry points themselves. Wails never legitimately calls these PUBLIC debug members
    -- (its integrity code holds private references captured above), so this boundary is intentionally
    -- stricter than the general native validator: only a direct Citizen-internal caller is allowed.
    -- Injected/resource code is blocked, latched and reported before the debug primitive can run.
    --
    -- Updating frozenTableBackings is essential: Wails.Native.debug is a readonly proxy over that
    -- backing. Leaving the original C function there would hand an attacker the exact bypass again
    -- even after the public global debug table was wrapped.
    local function protectDebugFunction(name)
        local debugTable = originalTableIdentities.debug
        local debugBacking = frozenTableBackings.debug
        local debugBaseline = frozenTableBaselines.debug
        if Trusted.type(debugTable) ~= 'table'
            or Trusted.type(debugBacking) ~= 'table'
            or Trusted.type(debugBaseline) ~= 'table'
        then
            return
        end
        local original = Trusted.rawget(debugTable, name)
        if Trusted.type(original) ~= 'function' then return end

        -- Citizen's scheduler and Wails both captured private references before this point. Keep the
        -- public table as a zero-upvalue deny surface; a reporting wrapper would itself expose its
        -- reportTamper/Trusted dependency graph to a pre-saved genuine debug.getupvalue.
        wrappedDebugMembers[name] = Trusted.PublicSurface.deny
        debugBacking[name] = Trusted.PublicSurface.deny
        debugBaseline[name] = Trusted.PublicSurface.deny
        Trusted.rawset(debugTable, name, Trusted.PublicSurface.deny)
    end

    local PROTECTED_DEBUG_FUNCTIONS = {
        'getinfo', 'getupvalue', 'setupvalue', 'upvalueid', 'upvaluejoin',
        'getlocal', 'setlocal', 'sethook', 'gethook', 'getregistry',
        'getmetatable', 'setmetatable', 'getuservalue', 'setuservalue', 'debug',
    }
    for i = 1, #PROTECTED_DEBUG_FUNCTIONS do
        protectDebugFunction(PROTECTED_DEBUG_FUNCTIONS[i])
    end

    -- A generated named-native Lua stub commonly retains the raw dispatcher in its own upvalues.
    -- Even read-only natives therefore cannot remain in public _G after an attacker had a chance to
    -- save the genuine debug.getupvalue before this resource booted. Wails already captured every
    -- reviewed callable in nativeSnapshot/protectedDynamicFunctions and the lexical Wails.Native
    -- proxy; replace the public aliases only. This deliberately happens after all specialized
    -- installers above have captured/constructed their private values.
    for i = 1, #PROTECTED_DYNAMIC_FUNCTION_NAMES do
        local name = PROTECTED_DYNAMIC_FUNCTION_NAMES[i]
        if Trusted.type(protectedDynamicFunctions[name]) == 'function' then
            if name == 'DuplicateFunctionReference' or name == 'DeleteFunctionReference' then
                -- MsgPack decoding and its __gc finalizer run before/outside Wails callback leases.
                -- Keep the raw runtime helper instead of routing it through a stack/coroutine gate.
                local runtimeOriginal = protectedDynamicFunctions[name]
                wrappedNativeWrappers[name] = runtimeOriginal
                nativeSnapshot[name] = runtimeOriginal
                Trusted.PublicSurface.globalOverrides[name] = runtimeOriginal
                updatePublicNativeEntry(name, runtimeOriginal)
                Trusted.rawset(globalEnvironment, name, runtimeOriginal)
            else
                wrappedNativeWrappers[name] = Trusted.PublicSurface.deny
                Trusted.PublicSurface.globalOverrides[name] = Trusted.PublicSurface.deny
                Trusted.rawset(globalEnvironment, name, Trusted.PublicSurface.deny)
            end
        end
    end

    -- Cfx's global metatable lazily resolves named natives through __index and writes the result
    -- into whatever receiver table it is given. Calling that raw metamethod with a disposable
    -- receiver previously returned an unwrapped native without changing any watched _G slot.
    -- Every native Wails legitimately needs has already been resolved above. Replace the loader
    -- with a no-upvalue deny function instead of publishing a guard closure which itself retains
    -- the original loader and all private native baselines through debug.getupvalue.
    if Trusted.type(Trusted.metatableSnapshots.globalMetatable) ~= 'table' then
        rejectNativeExecBootstrap('missing-global-metatable')
        return
    end
    if Trusted.type(Trusted.rawget(Trusted.metatableSnapshots.globalMetatable, '__index')) ~= 'function' then
        rejectNativeExecBootstrap('missing-global-native-index')
        return
    end
    local blockedGlobalNativeIndex = Trusted.PublicSurface.deny
    Trusted.rawset(Trusted.metatableSnapshots.globalMetatable, '__index', blockedGlobalNativeIndex)
    Trusted.rawset(Trusted.metatableSnapshots.globalMetatable, '__metatable', false)
    Trusted.metatableSnapshots.globalFields.__index = blockedGlobalNativeIndex
    Trusted.metatableSnapshots.globalFields.__metatable = false

    -- Cheap safety valve for siteValidityCache/activeLinesCache (see their declaration above for
    -- why unbounded growth isn't realistically reachable here - this is defense-in-depth, not a
    -- load-bearing guard). Bounded iteration: bails the moment it confirms the cache is oversized,
    -- never walks further than UNBOUNDED_CACHE_SAFETY_CAP + 1 entries.
    local function clearCacheIfOversized(cache)
        local count = 0
        for _ in Trusted.pairs(cache) do
            count = count + 1
            if count > UNBOUNDED_CACHE_SAFETY_CAP then
                for staleKey in Trusted.pairs(cache) do cache[staleKey] = nil end
                return
            end
        end
    end

    -- Periodic native-provenance-by-debug.getinfo check REMOVED 2026-07-25 - see the removal note
    -- near this function's old top-level `nativeProvenanceMismatches` declaration far above for the
    -- full reasoning (confirmed against real FXServer source: every named native, including harmless
    -- framework calls, is a genuine Lua function, so "must currently be C" can never pass on this
    -- platform, live incident: banned on join for CancelEvent/DeleteObject/DeletePed/... on
    -- essentially the whole PROTECTED_DYNAMIC_FUNCTION_NAMES \ PROTECTED_EXEC_NATIVES set at once).

    -- Dedicated re-assert loop for these slots (see "own dedicated periodic re-assert loop" in the
    -- block header for why this isn't folded into the invoker watchdog above in this first pass).
    -- PRESET(FAST), same reasoning as the gameplay cycle fence: this is high-frequency shared
    -- security infrastructure, not detection logic. It stays inside the VM; only the extra
    -- bytecode security passes come off.
    threadRuntime.create(LPH_JIT_MAX(function()
        -- The slot sweep walks several hundred entries. Doing that in one burst once a second put
        -- the whole cost into a single frame, which is what a resmon peak measures. Splitting it
        -- over four sub-ticks keeps the coverage identical - every slot is still visited once per
        -- NATIVE_SLOT_GUARD_INTERVAL_MS - while the per-frame share drops to a quarter.
        --
        -- Safe to resume with `next` across ticks: wrappedNativeWrappers is fully populated during
        -- the synchronous bootstrap above and never written again afterwards, so the cursor key
        -- cannot be removed under us. The cursor is reset whenever a tick fails, so even an
        -- unexpected mutation degrades to a restarted sweep rather than a repeating error.
        local SWEEP_PHASES = 4
        local sweepInterval = Trusted.math.floor(NATIVE_SLOT_GUARD_INTERVAL_MS / SWEEP_PHASES)
        local sweepBudget = 0
        for _ in Trusted.pairs(wrappedNativeWrappers) do sweepBudget = sweepBudget + 1 end
        -- +1 so an entry count that does not divide evenly still completes inside one full period.
        sweepBudget = Trusted.math.floor(sweepBudget / SWEEP_PHASES) + 1
        local sweepCursor = nil
        local sweepPhase = 0
        -- Callback-cell verification cadence, expressed as a RELATIONSHIP to the watchdog period
        -- rather than as a second constant beside it. Sub-scope profiling put the record audit at
        -- 2.937ms against 0.110/0.028/0.021ms for everything else in this worker, and inside the
        -- record audit the cost is concentrated in one place: three pcall(debug.getupvalue) per
        -- active record, about 81 debug-library calls per pass. There is no cheaper stand-in - the
        -- upvalue has to be read to know it is unchanged - so the only lever is how often.
        --
        -- Deriving it from the period is the point. Both numbers move together, so a later change
        -- to NATIVE_SLOT_GUARD_INTERVAL_MS cannot silently stretch or collapse the window a swapped
        -- handler body can live in: that window stays about four seconds either way. Writing it as
        -- a bare "every 4th period" would have made the doubling above quietly turn 4s into 8s,
        -- which is exactly the silent-coupling failure AGENTS.md warns about for sample intervals.
        local CELL_AUDIT_WINDOW_MS = 4000
        local cellAuditEveryNPeriods = Trusted.math.floor(
            CELL_AUDIT_WINDOW_MS / NATIVE_SLOT_GUARD_INTERVAL_MS
        )
        if cellAuditEveryNPeriods < 1 then cellAuditEveryNPeriods = 1 end
        local cellAuditCountdown = 0
        local cellAuditDue = true
        -- Protected-event audit cursor, carried across sub-ticks. A trace put the record audit at
        -- 2.48ms in one burst once a second while the four sub-ticks around it did 0.19ms each, so
        -- it is sliced the same way the slot sweep above already is: a quarter of the ledger per
        -- sub-tick, one complete pass per NATIVE_SLOT_GUARD_INTERVAL_MS. Coverage and worst-case
        -- detection latency are unchanged - every record is still visited once per period - only
        -- the per-frame share drops to a quarter.
        --
        -- auditExpected accumulates across the slices because the cross-check that consumes it has
        -- to see the COMPLETE record set: it deletes scheduler/mirror handlers that no record
        -- accounts for, so running it against a partial set would remove live handlers. It is
        -- therefore gated on the pass actually finishing, and any change to the ledger size
        -- restarts the pass rather than mixing two generations.
        --
        -- The two halves are separated in TIME rather than sharing a sub-tick. The record pass runs
        -- on phases 0-1, the cross-check on phases 2-3 against the set phase 1 froze. That is what
        -- removes the burst: before, one sub-tick in four carried a whole record slice AND the
        -- entire cross-check, which is the 6-14ms outlier a profile of the shipping build shows.
        --
        -- The period is unchanged at NATIVE_SLOT_GUARD_INTERVAL_MS and so is the detection latency:
        -- the pass still completes and is still cross-checked inside one period.
        --
        -- The frozen set is only usable while the ledger it was built from is unchanged. If the
        -- count moves between phase 1 and either cross-check half, the whole cross-check is skipped
        -- for this period rather than run against a stale set - skipping finds nothing, running
        -- stale deletes live handlers, so the fail-safe direction is obvious.
        local auditCount = 0
        local auditExpected = nil
        local auditEmptySet = {}
        local auditPending = nil
        local auditPendingCount = 0
        local auditRecordKeys, auditRecordKeyCount = {}, 0
        local auditMirrorKeys, auditMirrorKeyCount = {}, 0
        while true do
            if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end -- DEBUG-PROFILERSCOPE
            Trusted.Citizen.Wait(sweepInterval)
            -- Trusted.threadPrint('nativeExecWatchdog') -- DEBUG-THREADPRINT
            if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin('nativeExecWatchdog') end -- DEBUG-PROFILERSCOPE
            local executionContextOk = clearCurrentDebugHook('native-exec-watchdog')
                and verifySecurityCoroutineContext('native-exec-watchdog')
            local tickOk, tickError = Trusted.pcall(function()
            -- Bound once for this sub-tick, exactly as the sibling globalIntegrityWatchdog body
            -- does and for the same reason: the slot sweep walks a quarter of several hundred
            -- wrappers and the record audit runs about fourteen type checks per record, all of
            -- which were plain table lookups on every iteration.
            --
            -- Same safety argument: this body never yields, so nothing can swap a Trusted slot
            -- between binding and use. A binding that spanned a yield would not be equivalent,
            -- which is why these stay per-tick rather than moving to chunk scope.
            local tickRawget, tickRawset, tickNext = Trusted.rawget, Trusted.rawset, Trusted.next
            local tickType, tickTostring = Trusted.type, Trusted.tostring
            local tickFloor = Trusted.math.floor
            if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin('nativeExec:slotSweep') end -- DEBUG-PROFILERSCOPE
            local swept = 0
            while swept < sweepBudget do
                local name, wrapper = tickNext(wrappedNativeWrappers, sweepCursor)
                if name == nil then sweepCursor = nil break end
                sweepCursor = name
                if tickRawget(globalEnvironment, name) ~= wrapper then
                    tickRawset(globalEnvironment, name, wrapper)
                    if reportTamper then reportTamper('native-exec-shadow', name) end
                end
                swept = swept + 1
            end
            if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end -- DEBUG-PROFILERSCOPE
            -- Everything below used to be gated to one sub-tick in four, which put the whole
            -- remainder of this worker into a single frame. Named sub-scopes then measured that
            -- remainder: libraries 0.028ms, privateApi 0.018ms, ledgerAuthority 0.110ms and caches
            -- 0.021ms, against records at 2.937ms. The cheap sections were never worth gating - the
            -- record audit was the entire reason the gate existed - so they simply run every
            -- sub-tick now, which also checks them four times as often rather than less.
            --
            -- Only the cache trim and the tamper flush stay per-period, to leave the outbound
            -- report cadence exactly where it was.
            sweepPhase = sweepPhase + 1
            local fullPeriod = sweepPhase >= SWEEP_PHASES
            if fullPeriod then sweepPhase = 0 end
            -- 0-based index of this sub-tick within the period. sweepPhase has already been advanced
            -- and wrapped above, so it reads 1,2,3,0 for the four ticks; the record pass runs on 0-1
            -- and the cross-check on 2-3 against the set phase 1 froze.
            local auditPhase = fullPeriod and (SWEEP_PHASES - 1) or (sweepPhase - 1)
            if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin('nativeExec:libraries') end -- DEBUG-PROFILERSCOPE
            local citizenTable = nativeSnapshot.Citizen
            if tickType(citizenTable) == 'table' then
                if tickRawget(globalEnvironment, 'Citizen') ~= citizenTable then
                    tickRawset(globalEnvironment, 'Citizen', citizenTable)
                    if reportTamper then reportTamper('global-library-slot', 'Citizen') end
                end
                if Trusted.metatableSnapshots.citizenMetatable then
                    repairProtectedMetatable(
                        citizenTable,
                        Trusted.metatableSnapshots.citizenMetatable,
                        Trusted.metatableSnapshots.citizenFields,
                        'citizen-metatable'
                    )
                end
                for name, wrapper in Trusted.pairs(wrappedCitizenMembers) do
                    if tickRawget(citizenTable, name) ~= wrapper then
                        tickRawset(citizenTable, name, wrapper)
                        if reportTamper then reportTamper('citizen-member-shadow', name) end
                    end
                end
            end
            local debugTable = originalTableIdentities.debug
            if tickType(debugTable) == 'table' then
                for name, wrapper in Trusted.pairs(wrappedDebugMembers) do
                    if tickRawget(debugTable, name) ~= wrapper then
                        tickRawset(debugTable, name, wrapper)
                        if reportTamper then reportTamper('debug-member-shadow', name) end
                    end
                end
            end
            if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end -- DEBUG-PROFILERSCOPE (libraries)
            if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin('nativeExec:privateApi') end -- DEBUG-PROFILERSCOPE
            local privateApiMetatableOk, privateApiMetatable = Trusted.pcall(
                Trusted.debug.getmetatable,
                privateInternalApis
            )
            if not privateApiMetatableOk or privateApiMetatable ~= nil then
                Trusted.pcall(Trusted.debug.setmetatable, privateInternalApis, nil)
                reportTamper('wails-private-state-leak', 'private-api-metatable')
            end
            local privateApiBaselines = {
                AddEventHandler = trustedDebugReferenceBaseline.privateAddEventHandler,
                RegisterNetEvent = trustedDebugReferenceBaseline.privateRegisterNetEvent,
                RemoveEventHandler = trustedDebugReferenceBaseline.privateRemoveEventHandler,
                RegisterNuiCallbackType = trustedDebugReferenceBaseline.privateRegisterNuiCallbackType,
                RegisterResourceAsEventHandler =
                    trustedDebugReferenceBaseline.privateRegisterResourceAsEventHandler,
                RetireProtectedEventHandler = trustedDebugReferenceBaseline.retireProtectedEventHandler,
            }
            for apiName, expectedApi in tickNext, privateApiBaselines do
                if tickRawget(privateInternalApis, apiName) ~= expectedApi then
                    tickRawset(privateInternalApis, apiName, expectedApi)
                    reportTamper('wails-private-state-leak', 'private-api:' .. apiName)
                end
            end
            if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end -- DEBUG-PROFILERSCOPE (privateApi)
            if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin('nativeExec:ledgerAuthority') end -- DEBUG-PROFILERSCOPE
            -- Keep the authoritative registration ledger behind the private registration bridge.
            -- The public/diagnostic mirror and scheduler entry are both disposable: rebuilding
            -- only from either of those two mutable tables let an attacker erase both coherently
            -- and remove an init, honeypot, NUI or gameplay handler without a watchdog finding.
            local schedulerHandlers = trustedDebugReferenceBaseline.schedulerEventHandlers
            local protectedMirror = trustedDebugReferenceBaseline.protectedHandlerMirror
            local ledgerA = tickRawget(privateInternalApis, 'ProtectedHandlerLedger')
            local ledgerB = tickRawget(trustedDebugReferenceBaseline, 'protectedHandlerLedger')
            local ledgerC = tickRawget(nativeSnapshot, '__wailsProtectedHandlerLedger')
            local trustedLedger = nil
            if ledgerA == ledgerB or ledgerA == ledgerC then
                trustedLedger = ledgerA
            elseif ledgerB == ledgerC then
                trustedLedger = ledgerB
            end
            if tickType(trustedLedger) ~= 'function' then
                reportTamper('wails-private-state-leak', 'event-ledger-authority-majority')
            else
                if protectedHandlerLedger ~= trustedLedger or ledgerA ~= trustedLedger
                    or ledgerB ~= trustedLedger or ledgerC ~= trustedLedger
                then
                    protectedHandlerLedger = trustedLedger
                    tickRawset(privateInternalApis, 'ProtectedHandlerLedger', trustedLedger)
                    tickRawset(trustedDebugReferenceBaseline, 'protectedHandlerLedger', trustedLedger)
                    tickRawset(nativeSnapshot, '__wailsProtectedHandlerLedger', trustedLedger)
                    reportTamper('wails-private-state-leak', 'event-ledger-authority-reference')
                end
            end
            local protectedCount, protectedLedgerIntact
            if trustedLedger then
                protectedCount, protectedLedgerIntact = trustedLedger('count')
            end
            if tickType(schedulerHandlers) == 'table'
                and tickType(protectedMirror) == 'table'
                and tickType(protectedCount) == 'number'
                and protectedCount == tickFloor(protectedCount)
                and protectedCount >= 0 and protectedCount <= 512
            then
                if protectedLedgerIntact ~= true then
                    reportTamper('wails-private-state-leak', 'event-canonical-ledger')
                end
                if privateInternalApis.protectedHandlerCount ~= protectedCount then
                    tickRawset(privateInternalApis, 'protectedHandlerCount', protectedCount)
                    reportTamper('wails-private-state-leak', 'event-canonical-count')
                end
                if privateInternalApis.schedulerEventHandlers ~= schedulerHandlers then
                    privateInternalApis.schedulerEventHandlers = schedulerHandlers
                    reportTamper('wails-private-state-leak', 'event-registry-private-root')
                end
                if privateInternalApis.protectedHandlerMirror ~= protectedMirror then
                    privateInternalApis.protectedHandlerMirror = protectedMirror
                    reportTamper('wails-private-state-leak', 'event-mirror-root-identity')
                end
                if nativeSnapshot.__wailsSchedulerEventHandlers ~= schedulerHandlers then
                    nativeSnapshot.__wailsSchedulerEventHandlers = schedulerHandlers
                    reportTamper('wails-private-state-leak', 'event-registry-private-identity')
                end
                if Trusted.schedulerEventHandlers ~= schedulerHandlers then
                    Trusted.schedulerEventHandlers = schedulerHandlers
                    reportTamper('wails-private-state-leak', 'event-registry-identity')
                end
                if nativeSnapshot.__wailsProtectedNetEventHandlers ~= protectedMirror then
                    nativeSnapshot.__wailsProtectedNetEventHandlers = protectedMirror
                    reportTamper('wails-private-state-leak', 'event-registry-mirror-identity')
                end
                if Trusted.protectedNetEventHandlers ~= protectedMirror then
                    Trusted.protectedNetEventHandlers = protectedMirror
                    reportTamper('wails-private-state-leak', 'event-registry-baseline')
                end
                local registryMetaOk, registryMetatable = Trusted.pcall(
                    Trusted.debug.getmetatable,
                    schedulerHandlers
                )
                if not registryMetaOk or registryMetatable ~= nil then
                    Trusted.pcall(Trusted.debug.setmetatable, schedulerHandlers, nil)
                    reportTamper('wails-private-state-leak', 'event-registry-metatable')
                end
                if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end -- DEBUG-PROFILERSCOPE (ledgerAuthority)
                if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin('nativeExec:records') end -- DEBUG-PROFILERSCOPE
                -- Phase 0 always starts a fresh pass; phase 1 continues it only while the ledger it
                -- began against is still the same size. Mixing records from two generations into one
                -- accumulator is what would let the cross-check below delete a handler that is
                -- perfectly live, so a change abandons the pass instead of resuming it.
                if auditPhase == 0 then
                    auditExpected = {}
                    auditCount = protectedCount
                    -- Decided once, at the start of the pass, so both halves of the same pass agree.
                    -- Deciding per half would check one part of the ledger and skip the other in the
                    -- same period, which is a coverage hole rather than a cadence.
                    cellAuditDue = cellAuditCountdown <= 0
                    cellAuditCountdown = cellAuditDue
                        and (cellAuditEveryNPeriods - 1)
                        or (cellAuditCountdown - 1)
                elseif auditExpected ~= nil and auditCount ~= protectedCount then
                    auditExpected = nil
                end
                local expectedByEvent = auditExpected or auditEmptySet
                local recordFirst, recordLast = 1, 0
                if auditPhase <= 1 and auditExpected ~= nil then
                    recordFirst = tickFloor(protectedCount * auditPhase / 2) + 1
                    recordLast = tickFloor(protectedCount * (auditPhase + 1) / 2)
                end
                for recordIndex = recordFirst, recordLast do
                    local record, recordIntegrityIntact = trustedLedger('record', recordIndex)
                    if recordIntegrityIntact ~= true then
                        reportTamper('wails-private-state-leak', 'event-canonical-ledger-record:'
                            .. tickTostring(recordIndex))
                    end
                    local recordActive, retirementIntegrityIntact
                    if tickType(record) == 'table'
                        and tickType(record.registration) == 'table'
                    then
                        recordActive, retirementIntegrityIntact = trustedLedger(
                            'active',
                            record.registration
                        )
                        if retirementIntegrityIntact ~= true then
                            reportTamper('wails-private-state-leak', 'event-canonical-retirement:'
                                .. tickTostring(recordIndex))
                        end
                    end
                    if tickType(record) ~= 'table'
                        or tickType(record.eventName) ~= 'string'
                        or tickType(record.key) ~= 'number'
                        or record.key ~= tickFloor(record.key)
                        or record.key < 0
                        or tickType(record.entry) ~= 'table'
                        or tickType(record.handlers) ~= 'table'
                        or tickType(record.callback) ~= 'function'
                        or tickType(record.innerCallback) ~= 'function'
                        or tickType(record.registration) ~= 'table'
                        or tickType(record.networked) ~= 'boolean'
                        or tickType(record.hadSafeForNet) ~= 'boolean'
                        or tickType(record.callbackCells) ~= 'table'
                    then
                        reportTamper('wails-private-state-leak', 'event-canonical-record:'
                            .. tickTostring(recordIndex))
                    elseif recordActive == true then
                        -- Verify the three callback cells by the POSITIONS bound at registration
                        -- time, never by upvalue name. Luraph strips upvalue names even from an
                        -- non-virtualized closure, so the previous name comparison counted
                        -- zero of three on every real obfuscated build and reported an
                        -- authenticated hard tamper finding for all 27 protected events on every
                        -- join - while the unobfuscated build passed. Value identity against
                        -- innerCallback is the property this audit actually needs; the names were
                        -- only ever a way to find the cells, and internalAddEventHandler now does
                        -- that once while the closure is provably pristine.
                        --
                        -- Gated on cellAuditDue: this loop is the single most expensive thing in
                        -- either watchdog (three debug-library calls per active record, ~81 per
                        -- pass, and the record audit measured 2.937ms against 0.110ms for the next
                        -- largest section). It now runs on a period derived from the watchdog
                        -- interval so the window a swapped handler body can live in stays at about
                        -- four seconds regardless of that interval. Everything else in this record
                        -- audit - shape validation, alias and duplicate-key detection, and the
                        -- cross-check that removes unaccounted handlers - still runs every pass.
                        local callbackCells = cellAuditDue and record.callbackCells or nil
                        for cellIndex = 1, callbackCells and #callbackCells or 0 do
                            local upvalueIndex = callbackCells[cellIndex]
                            local readOk, upvalueName, upvalueValue = Trusted.pcall(
                                trustedDebugReferenceBaseline.getupvalue,
                                record.callback,
                                upvalueIndex
                            )
                            if not readOk or upvalueName == nil then
                                reportTamper(
                                    'wails-private-state-leak',
                                    'event-callback-shape:' .. record.eventName
                                )
                            elseif upvalueValue ~= record.innerCallback then
                                Trusted.pcall(
                                    trustedDebugReferenceBaseline.setupvalue,
                                    record.callback,
                                    upvalueIndex,
                                    record.innerCallback
                                )
                                reportTamper(
                                    'wails-private-state-leak',
                                    'event-callback-ledger:' .. record.eventName
                                )
                            end
                        end
                        local expected = expectedByEvent[record.eventName]
                        if not expected then
                            expected = {
                                entry = record.entry,
                                handlers = record.handlers,
                                safeForNet = record.safeForNet,
                                hadSafeForNet = record.hadSafeForNet,
                                records = {},
                            }
                            expectedByEvent[record.eventName] = expected
                        elseif expected.entry ~= record.entry or expected.handlers ~= record.handlers then
                            reportTamper('wails-private-state-leak', 'event-canonical-alias:'
                                .. record.eventName)
                        end
                        if expected.records[record.key] ~= nil then
                            reportTamper('wails-private-state-leak', 'event-canonical-key:'
                                .. record.eventName)
                        else
                            expected.records[record.key] = record
                        end
                    end
                end

                if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end -- DEBUG-PROFILERSCOPE (records)
                -- Phase 1 completed the pass, so hand the set over to the cross-check phases and
                -- snapshot both key lists now. Arrays rather than a `next` cursor for the same
                -- reason as the integrity walks: the mirror walk deletes entries as it goes.
                if auditPhase == 1 and auditExpected ~= nil and auditCount == protectedCount then
                    auditPending = auditExpected
                    auditPendingCount = auditCount
                    auditRecordKeyCount = 0
                    for eventName in tickNext, auditPending do
                        auditRecordKeyCount = auditRecordKeyCount + 1
                        auditRecordKeys[auditRecordKeyCount] = eventName
                    end
                    auditMirrorKeyCount = 0
                    for eventName in tickNext, protectedMirror do
                        auditMirrorKeyCount = auditMirrorKeyCount + 1
                        auditMirrorKeys[auditMirrorKeyCount] = eventName
                    end
                end
                auditExpected = auditPhase == 1 and nil or auditExpected

                -- The cross-check removes every scheduler and mirror handler that no ledger record
                -- accounts for. It may therefore only ever see a COMPLETE set built from the ledger
                -- as it is right now: a partial or stale set deletes live handlers instead of
                -- finding tampered ones. Both conditions are re-checked on every half.
                --
                -- Expressed by feeding the walks an empty set rather than by returning early: an
                -- early return would also skip the tamper flush below, and a pass that restarts
                -- mid-period would then hold findings back for several periods.
                local crossCheckUsable = auditPhase >= 2
                    and auditPending ~= nil
                    and auditPendingCount == protectedCount
                local expectedByEvent = crossCheckUsable and auditPending or auditEmptySet
                local crossCheckFirst, crossCheckLast = 1, 0
                local mirrorFirst, mirrorLast = 1, 0
                if crossCheckUsable then
                    local half = auditPhase - 2
                    crossCheckFirst = tickFloor(auditRecordKeyCount * half / 2) + 1
                    crossCheckLast = tickFloor(auditRecordKeyCount * (half + 1) / 2)
                    mirrorFirst = tickFloor(auditMirrorKeyCount * half / 2) + 1
                    mirrorLast = tickFloor(auditMirrorKeyCount * (half + 1) / 2)
                end
                if auditPhase == 3 then auditPending = nil end
                if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin('nativeExec:crossCheck') end -- DEBUG-PROFILERSCOPE
                for keyIndex = crossCheckFirst, crossCheckLast do
                    local eventName = auditRecordKeys[keyIndex]
                    local expected = eventName ~= nil and tickRawget(expectedByEvent, eventName) or nil
                    if expected ~= nil then
                    local entry = tickRawget(schedulerHandlers, eventName)
                    if entry ~= expected.entry then
                        tickRawset(schedulerHandlers, eventName, expected.entry)
                        entry = expected.entry
                        reportTamper('wails-private-state-leak', 'event-entry:' .. eventName)
                    end
                    if tickRawget(entry, 'handlers') ~= expected.handlers then
                        tickRawset(entry, 'handlers', expected.handlers)
                        reportTamper('wails-private-state-leak', 'event-handlers:' .. eventName)
                    end
                    local currentSafeForNet = tickRawget(entry, 'safeForNet')
                    if currentSafeForNet ~= expected.safeForNet
                        or (currentSafeForNet ~= nil) ~= expected.hadSafeForNet
                    then
                        tickRawset(entry, 'safeForNet', expected.hadSafeForNet
                            and expected.safeForNet or nil)
                        reportTamper('wails-private-state-leak', 'event-safe:' .. eventName)
                    end
                    for handlerKey, handler in tickNext, expected.handlers do
                        local expectedRecord = expected.records[handlerKey]
                        if not expectedRecord or handler ~= expectedRecord.callback then
                            tickRawset(expected.handlers, handlerKey, nil)
                            reportTamper('wails-private-state-leak', 'event-handler-extra:' .. eventName)
                        end
                    end
                    for handlerKey, record in tickNext, expected.records do
                        if tickRawget(expected.handlers, handlerKey) ~= record.callback then
                            tickRawset(expected.handlers, handlerKey, record.callback)
                            reportTamper('wails-private-state-leak', 'event-handler:' .. eventName)
                        end
                    end

                    local mirrorRecords = tickRawget(protectedMirror, eventName)
                    if tickType(mirrorRecords) ~= 'table' then
                        mirrorRecords = {}
                        tickRawset(protectedMirror, eventName, mirrorRecords)
                        reportTamper('wails-private-state-leak', 'event-mirror:' .. eventName)
                    end
                    for handlerKey, record in tickNext, mirrorRecords do
                        local expectedRecord = expected.records[handlerKey]
                        if not expectedRecord or record ~= expectedRecord.callback then
                            tickRawset(mirrorRecords, handlerKey, nil)
                            reportTamper('wails-private-state-leak', 'event-mirror-extra:' .. eventName)
                        end
                    end
                    for handlerKey, record in tickNext, expected.records do
                        if tickRawget(mirrorRecords, handlerKey) ~= record.callback then
                            tickRawset(mirrorRecords, handlerKey, record.callback)
                            reportTamper('wails-private-state-leak', 'event-mirror-record:' .. eventName)
                        end
                    end
                    end
                end
                for keyIndex = mirrorFirst, mirrorLast do
                    local eventName = auditMirrorKeys[keyIndex]
                    if eventName ~= nil and tickRawget(protectedMirror, eventName) ~= nil
                        and tickRawget(expectedByEvent, eventName) == nil
                    then
                        tickRawset(protectedMirror, eventName, nil)
                        reportTamper('wails-private-state-leak', 'event-mirror-retired:'
                            .. tickTostring(eventName))
                    end
                end
                if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end -- DEBUG-PROFILERSCOPE (crossCheck)
            else
                -- DEBUG-PROFILERSCOPE: the ledgerAuthority scope is still open on this path,
                -- because the records/crossCheck scopes that would have closed it are skipped.
                if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end
                -- The ledger root is unusable this tick, so any half-finished pass is abandoned
                -- rather than resumed against whatever the ledger becomes next.
                auditExpected = nil
                -- The frozen set goes with it. It was built from a ledger root that is no longer
                -- trustworthy, and the cross-check deletes on the strength of that set.
                auditPending = nil
                reportTamper('wails-private-state-leak', 'event-canonical-root')
            end
            if fullPeriod then
                if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin('nativeExec:caches') end -- DEBUG-PROFILERSCOPE
                clearCacheIfOversized(siteValidityCache)
                clearCacheIfOversized(activeLinesCache)
                flushTamperReport()
                if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end -- DEBUG-PROFILERSCOPE (caches)
            end
            end)
            if not tickOk then
                -- Restart the sweep rather than resuming from a cursor whose key may no longer be
                -- in the table; a stale cursor would otherwise fail every following tick too.
                sweepCursor = nil
                sweepPhase = 0
                reportScriptError('native-exec-watchdog', tickError)
            elseif executionContextOk then
                securityThreadPulses.nativeExecWatchdog = securityThreadPulses.nativeExecWatchdog + 1
            end
        end
    end))
end

initNativeExecValidation()

-- Do not continue with attacker-supplied registration closures after merely latching a finding:
-- that forwarder controls whether the later init/refill/ACK handlers exist at all. The direct,
-- already-proven TriggerServerEvent bridge can still deliver the unconditional bootstrap report;
-- aborting here leaves no heartbeat emulator/session material behind.
if Trusted.registrationBridgeReady ~= true then
    Trusted.pcall(
        trustedTriggerServerEvent,
        'wails:bootstrapCompromised',
        'event-registration-provenance'
    )
    return
end

-- Public registration/NUI globals are deny-only. Core code uses pre-captured originals that are
-- never reachable from the public Wails.Native proxy. AddEventHandler's scheduler implementation
-- performs a public RegisterResourceAsEventHandler lookup; that slot is intentionally blocked, so
-- repeat the host registration through the private raw bridge after updating the scheduler table.
local internalTriggerServerEvent = trustedTriggerServerEvent
privateInternalApis.schedulerEventHandlers = Trusted.schedulerEventHandlers
protectedHandlerLedger = (function()
    local records = {}
    local recordSeal = {}
    local retirements = {}
    local retirementSeal = {}
    local count = 0
    local retirementCount = 0
    records[recordSeal] = recordSeal
    retirements[retirementSeal] = retirementSeal

    local function createRecordCapsule(record)
        local eventName = Trusted.rawget(record, 'eventName')
        local entry = Trusted.rawget(record, 'entry')
        local handlers = Trusted.rawget(record, 'handlers')
        local key = Trusted.rawget(record, 'key')
        local callback = Trusted.rawget(record, 'callback')
        local innerCallback = Trusted.rawget(record, 'innerCallback')
        local callbackCells = Trusted.rawget(record, 'callbackCells')
        local registration = Trusted.rawget(record, 'registration')
        local networked = Trusted.rawget(record, 'networked')
        local hadSafeForNet = Trusted.rawget(record, 'hadSafeForNet')
        local safeForNet = Trusted.rawget(record, 'safeForNet')
        local retirable = Trusted.rawget(record, 'retirable') == true
        local reader = (function(
            readerEventName,
            readerEntry,
            readerHandlers,
            readerKey,
            readerCallback,
            readerInnerCallback,
            readerCallbackCells,
            readerRegistration,
            readerNetworked,
            readerHadSafeForNet,
            readerSafeForNet,
            readerRetirable
        )
            return function()
                return readerEventName, readerEntry, readerHandlers, readerKey, readerCallback,
                    readerInnerCallback, readerCallbackCells, readerRegistration, readerNetworked,
                    readerHadSafeForNet, readerSafeForNet, readerRetirable
            end
        end)(
            eventName, entry, handlers, key, callback, innerCallback, callbackCells, registration,
            networked, hadSafeForNet, safeForNet, retirable
        )
        return (function(
            expectedReader,
            expectedEventName,
            expectedEntry,
            expectedHandlers,
            expectedKey,
            expectedCallback,
            expectedInnerCallback,
            expectedCallbackCells,
            expectedRegistration,
            expectedNetworked,
            expectedHadSafeForNet,
            expectedSafeForNet,
            expectedRetirable
        )
            return function()
                local currentEventName, currentEntry, currentHandlers, currentKey, currentCallback,
                    currentInnerCallback, currentCallbackCells, currentRegistration,
                    currentNetworked, currentHadSafeForNet, currentSafeForNet,
                    currentRetirable = reader()
                return currentEventName, currentEntry, currentHandlers, currentKey, currentCallback,
                    currentInnerCallback, currentCallbackCells, currentRegistration,
                    currentNetworked, currentHadSafeForNet, currentSafeForNet, currentRetirable,
                    reader == expectedReader
                    and currentEventName == expectedEventName
                    and currentEntry == expectedEntry
                    and currentHandlers == expectedHandlers
                    and currentKey == expectedKey
                    and currentCallback == expectedCallback
                    and currentInnerCallback == expectedInnerCallback
                    and currentCallbackCells == expectedCallbackCells
                    and currentRegistration == expectedRegistration
                    and currentNetworked == expectedNetworked
                    and currentHadSafeForNet == expectedHadSafeForNet
                    and currentSafeForNet == expectedSafeForNet
                    and currentRetirable == expectedRetirable
            end
        end)(
            reader, eventName, entry, handlers, key, callback, innerCallback, callbackCells,
            registration, networked, hadSafeForNet, safeForNet, retirable
        )
    end

    local function readRecordCapsule(capsule)
        if Trusted.type(capsule) ~= 'function' then return nil, false end
        local ok, eventName, entry, handlers, key, callback, innerCallback, callbackCells,
            registration, networked, hadSafeForNet, safeForNet, retirable, intact =
            Trusted.pcall(capsule)
        if not ok or intact ~= true then return nil, false end
        return {
            eventName = eventName,
            entry = entry,
            handlers = handlers,
            key = key,
            callback = callback,
            innerCallback = innerCallback,
            callbackCells = callbackCells,
            registration = registration,
            networked = networked,
            hadSafeForNet = hadSafeForNet,
            safeForNet = safeForNet,
            retirable = retirable,
        }, true
    end

    local function createRetirementCapsule(registration)
        local reader = (function(readerRegistration)
            return function() return readerRegistration end
        end)(registration)
        return (function(expectedReader, expectedRegistration)
            return function()
                local currentRegistration = reader()
                return currentRegistration,
                    reader == expectedReader and currentRegistration == expectedRegistration
            end
        end)(reader, registration)
    end

    local function readRetirementCapsule(capsule)
        if Trusted.type(capsule) ~= 'function' then return nil, false end
        local ok, registration, intact = Trusted.pcall(capsule)
        if not ok or intact ~= true or Trusted.type(registration) ~= 'table' then
            return nil, false
        end
        return registration, true
    end

    -- LPH_NO_VIRTUALIZE for the same reason as detectionConfigFingerprint: this runs twice on every
    -- `count` call, walks both 512-slot journals, and measured 1.638ms per period as
    -- `nativeExec:ledgerAuthority`. It is a structural sequence/seal walk over integers and table
    -- keys - it carries no detection semantics and no secret, so the VM dispatch per comparison is
    -- pure cost. The tamper decisions it feeds stay virtualized in the caller.
    local validateSequence = LPH_NO_VIRTUALIZE(function(sequence, seal, expectedCount, bidirectional)
        local intact = sequence[seal] == seal
        if not intact then sequence[seal] = seal end
        local reverseByIndex = {}
        if bidirectional then
            for key, value in Trusted.next, sequence do
                if Trusted.type(key) == 'function'
                    and Trusted.type(value) == 'number'
                    and value == Trusted.math.floor(value)
                    and value >= 1 and value <= 512
                then
                    if reverseByIndex[value] and reverseByIndex[value] ~= key then
                        intact = false
                    else
                        reverseByIndex[value] = key
                    end
                elseif key ~= seal and Trusted.type(key) ~= 'number' then
                    intact = false
                end
            end
        end
        local highest = 0
        local sawGap = false
        for index = 1, 512 do
            local current = Trusted.rawget(sequence, index)
            local reverse = bidirectional and reverseByIndex[index] or nil
            if reverse and current ~= reverse then
                Trusted.rawset(sequence, index, reverse)
                current = reverse
                intact = false
            elseif bidirectional and current and reverse == nil then
                Trusted.rawset(sequence, current, index)
                intact = false
            end
            if current == nil then
                if index <= expectedCount then intact = false end
                sawGap = true
            else
                if bidirectional and Trusted.type(current) ~= 'function' then intact = false end
                if sawGap then intact = false end
                highest = index
            end
        end
        if highest ~= expectedCount then intact = false end
        return highest, intact
    end)

    local function compactRetiredRecords()
        local retained = {}
        local intact = true
        for recordIndex = 1, count do
            local capsule = Trusted.rawget(records, recordIndex)
            local record, recordIntact = readRecordCapsule(capsule)
            if recordIntact ~= true or record == nil then
                -- Preserve an unreadable capsule so compaction can never turn corruption into a
                -- clean deletion. The caller reports the damaged ledger and the watchdog fails
                -- closed on that same record.
                retained[#retained + 1] = capsule
                intact = false
            else
                local retired = false
                for retirementIndex = 1, retirementCount do
                    local registration, retirementIntact = readRetirementCapsule(
                        Trusted.rawget(retirements, retirementIndex)
                    )
                    if retirementIntact ~= true then
                        intact = false
                    elseif registration == record.registration then
                        retired = true
                        break
                    end
                end
                if not retired then retained[#retained + 1] = capsule end
            end
        end

        for key in Trusted.next, records do
            if key ~= recordSeal then Trusted.rawset(records, key, nil) end
        end
        for index = 1, #retained do
            local capsule = retained[index]
            Trusted.rawset(records, index, capsule)
            Trusted.rawset(records, capsule, index)
        end
        for key in Trusted.next, retirements do
            if key ~= retirementSeal then Trusted.rawset(retirements, key, nil) end
        end
        count = #retained
        retirementCount = 0
        return intact
    end

    return function(operation, value)
        -- Every watchdog/registration/retirement pass starts with `count`, and none of those
        -- synchronous passes yields. Reuse that validation for the per-record reads instead of
        -- rescanning both 512-slot journals twice for every protected callback.
        if operation == 'record' then
            local capsule = Trusted.rawget(records, value)
            if Trusted.type(capsule) ~= 'function' then return nil, false end
            local ok, eventName, entry, handlers, key, callback, innerCallback, callbackCells,
                registration, networked, hadSafeForNet, safeForNet, retirable, intact =
                Trusted.pcall(capsule)
            if not ok or intact ~= true then return nil, false end
            return {
                eventName = eventName,
                entry = entry,
                handlers = handlers,
                key = key,
                callback = callback,
                innerCallback = innerCallback,
                callbackCells = callbackCells,
                registration = registration,
                networked = networked,
                hadSafeForNet = hadSafeForNet,
                safeForNet = safeForNet,
                retirable = retirable,
            }, true
        end
        if operation == 'active' then
            for index = 1, retirementCount do
                local capsule = Trusted.rawget(retirements, index)
                if Trusted.type(capsule) ~= 'function' then return true, false end
                local ok, registration, intact = Trusted.pcall(capsule)
                if not ok or intact ~= true or Trusted.type(registration) ~= 'table' then
                    return true, false
                end
                if registration == value then return false, true end
            end
            return true, true
        end
        local recordsIntact, retirementsIntact
        count, recordsIntact = validateSequence(records, recordSeal, count, true)
        retirementCount, retirementsIntact = validateSequence(
            retirements,
            retirementSeal,
            retirementCount,
            true
        )
        local intact = recordsIntact and retirementsIntact
        if operation == 'count' then return count, intact end
        if operation == 'append' then
            -- Dynamic secure-transport lanes are the only legitimately retired handlers. Compact
            -- them before the fixed journal ceiling so a clean long-lived client cannot exhaust
            -- the ledger after repeated authenticated session rotations.
            if count >= 96 and retirementCount > 0 then
                intact = compactRetiredRecords() and intact
            end
            if count >= 512 then return nil, intact end
            count = count + 1
            local capsule = createRecordCapsule(value)
            records[count] = capsule
            records[capsule] = count
            return count, intact
        end
        if operation == 'retire' then
            local eligible = false
            for recordIndex = 1, count do
                local record, recordIntact = readRecordCapsule(
                    Trusted.rawget(records, recordIndex)
                )
                if recordIntact ~= true then
                    intact = false
                elseif record and record.registration == value then
                    eligible = record.retirable == true
                    break
                end
            end
            -- The check belongs inside the ledger, not only in the convenience wrapper. Otherwise
            -- a caller that reached this closure could invoke `retire` directly and bypass the
            -- wrapper's dynamic-lane restriction.
            if not eligible then return false, intact end
            for index = 1, retirementCount do
                local registration, retirementIntact = readRetirementCapsule(
                    Trusted.rawget(retirements, index)
                )
                if retirementIntact ~= true then intact = false end
                if registration == value then return false, intact end
            end
            if retirementCount >= 512 then return false, false end
            retirementCount = retirementCount + 1
            local capsule = createRetirementCapsule(value)
            retirements[retirementCount] = capsule
            retirements[capsule] = retirementCount
            return true, intact
        end
        return nil, false
    end
end)()
Trusted.rawset(privateInternalApis, 'ProtectedHandlerLedger', protectedHandlerLedger)
Trusted.rawset(trustedDebugReferenceBaseline, 'protectedHandlerLedger', protectedHandlerLedger)
Trusted.rawset(nativeSnapshot, '__wailsProtectedHandlerLedger', protectedHandlerLedger)
privateInternalApis.protectedHandlerMirror = {}
privateInternalApis.protectedHandlerCount = 0
privateInternalApis.pendingNetEvents = {}
trustedDebugReferenceBaseline.schedulerEventHandlers = privateInternalApis.schedulerEventHandlers
trustedDebugReferenceBaseline.protectedHandlerMirror = privateInternalApis.protectedHandlerMirror
Trusted.protectedNetEventHandlers = privateInternalApis.protectedHandlerMirror
nativeSnapshot.__wailsProtectedNetEventHandlers = privateInternalApis.protectedHandlerMirror
local internalRegisterNetEvent = function(eventName)
    local schedulerHandlers = privateInternalApis.schedulerEventHandlers
    local pendingNetEvents = privateInternalApis.pendingNetEvents
    if Trusted.type(eventName) ~= 'string' or eventName == ''
        or Trusted.type(schedulerHandlers) ~= 'table'
        or Trusted.type(pendingNetEvents) ~= 'table'
    then
        reportTamper('wails-private-state-leak', 'event-registry-invalid-name')
        return false
    end
    if Trusted.schedulerEventHandlers ~= schedulerHandlers then
        Trusted.schedulerEventHandlers = schedulerHandlers
        reportTamper('wails-private-state-leak', 'event-registry-identity')
    end
    local existing = Trusted.rawget(schedulerHandlers, eventName)
    if existing ~= nil then
        local existingHandlers = Trusted.type(existing) == 'table'
            and Trusted.rawget(existing, 'handlers') or nil
        local foreignHandler = Trusted.type(existingHandlers) ~= 'table'
        if Trusted.type(existingHandlers) == 'table' then
            for key in Trusted.next, existingHandlers do
                Trusted.rawset(existingHandlers, key, nil)
                foreignHandler = true
            end
        end
        if foreignHandler then
            Trusted.rawset(schedulerHandlers, eventName, nil)
            reportTamper('wails-private-state-leak', 'event-registry-preexisting:' .. eventName)
        end
    end

    local registerOk, registerResult = Trusted.pcall(privateInternalApis.RegisterNetEvent, eventName)
    if not registerOk then
        reportScriptError('register-net-event:' .. eventName, registerResult)
        return false
    end
    local registeredEntry = Trusted.rawget(schedulerHandlers, eventName)
    local registeredHandlers = Trusted.type(registeredEntry) == 'table'
        and Trusted.rawget(registeredEntry, 'handlers') or nil
    if Trusted.type(registeredEntry) ~= 'table'
        or Trusted.rawget(registeredEntry, 'safeForNet') ~= true
        or registeredHandlers ~= nil and Trusted.type(registeredHandlers) ~= 'table'
    then
        reportTamper('wails-private-state-leak', 'event-registry-register:' .. eventName)
        return false
    end
    Trusted.rawset(pendingNetEvents, eventName, true)
    return registerResult
end
local internalAddEventHandler = function(eventName, callback, retirable, allowLocalNetworkEvent)
    local pendingNetEvents = privateInternalApis.pendingNetEvents
    local networked = Trusted.type(pendingNetEvents) == 'table'
        and Trusted.rawget(pendingNetEvents, eventName) == true
    -- A deliberately local-triggerable network event is admitted only for the replicated
    -- honeypot lane below.  Its first registration still has to pass internalRegisterNetEvent;
    -- the explicit flag merely lets the two additional sealed callbacks share that already
    -- registered scheduler lane without calling RegisterNetEvent again (which clears its
    -- existing Cfx handlers).
    if allowLocalNetworkEvent == true then networked = true end
    if networked then Trusted.rawset(pendingNetEvents, eventName, nil) end
    -- Keep three independent callback cells. The scheduler/mirror/ledger all intentionally share
    -- the wrapper identity, so checking identity alone cannot notice debug.setupvalue replacing its
    -- live callback. A single changed cell is repaired by majority before attacker code can run;
    -- loss of a majority fails closed and becomes authenticated hard-tamper evidence.
    local callbackA = callback
    local callbackB = callback
    local callbackC = callback
    local networkedA, networkedB, networkedC = networked, networked, networked
    local localNetworkA, localNetworkB, localNetworkC = allowLocalNetworkEvent == true,
        allowLocalNetworkEvent == true, allowLocalNetworkEvent == true
    local invokingResourceA = protectedDynamicFunctions.GetInvokingResource
    local invokingResourceB = protectedDynamicFunctions.GetInvokingResource
    local invokingResourceC = protectedDynamicFunctions.GetInvokingResource
    local invokingResourceD = protectedDynamicFunctions.GetInvokingResource
    local invokingResourceE = protectedDynamicFunctions.GetInvokingResource
    -- VM(NONE), for the reason AGENTS.md trap 3 spells out: the canonical-record audit
    -- reads this closure's own upvalues by name (callbackA/B/C, see the event-callback-shape
    -- check) and Luraph's virtualization replaces them with its interpreter's cells. The audit then
    -- counts zero of three and reports authenticated tamper - a false ban for every joiner on an
    -- obfuscated build, while an unobfuscated one passes. Keeping this one wrapper as real compiled
    -- bytecode is the same trade already made for debugProbe and chunkEnvironmentGuard.
    local wrappedCallback = LPH_NO_VIRTUALIZE(function(...)
        local trustedCallback = nil
        if callbackA == callbackB or callbackA == callbackC then
            trustedCallback = callbackA
        elseif callbackB == callbackC then
            trustedCallback = callbackB
        end
        if Trusted.type(trustedCallback) ~= 'function' then
            reportTamper('wails-private-state-leak', 'event-callback-majority:'
                .. Trusted.tostring(eventName))
            return
        end
        if callbackA ~= trustedCallback or callbackB ~= trustedCallback or callbackC ~= trustedCallback then
            callbackA = trustedCallback
            callbackB = trustedCallback
            callbackC = trustedCallback
            reportTamper('wails-private-state-leak', 'event-callback-upvalue:'
                .. Trusted.tostring(eventName))
        end
        local trustedNetworked = nil
        if networkedA == networkedB or networkedA == networkedC then
            trustedNetworked = networkedA
        elseif networkedB == networkedC then
            trustedNetworked = networkedB
        end
        if Trusted.type(trustedNetworked) ~= 'boolean' then
            reportTamper('wails-private-state-leak', 'event-networked-majority:'
                .. Trusted.tostring(eventName))
            return
        end
        if networkedA ~= trustedNetworked or networkedB ~= trustedNetworked
            or networkedC ~= trustedNetworked
        then
            networkedA, networkedB, networkedC = trustedNetworked, trustedNetworked, trustedNetworked
            reportTamper('wails-private-state-leak', 'event-networked-upvalue:'
                .. Trusted.tostring(eventName))
        end
        local trustedLocalNetwork = nil
        if localNetworkA == localNetworkB or localNetworkA == localNetworkC then
            trustedLocalNetwork = localNetworkA
        elseif localNetworkB == localNetworkC then
            trustedLocalNetwork = localNetworkB
        end
        if Trusted.type(trustedLocalNetwork) ~= 'boolean' then
            reportTamper('wails-private-state-leak', 'event-local-network-majority:'
                .. Trusted.tostring(eventName))
            return
        end
        if localNetworkA ~= trustedLocalNetwork or localNetworkB ~= trustedLocalNetwork
            or localNetworkC ~= trustedLocalNetwork
        then
            localNetworkA, localNetworkB, localNetworkC = trustedLocalNetwork,
                trustedLocalNetwork, trustedLocalNetwork
            reportTamper('wails-private-state-leak', 'event-local-network-upvalue:'
                .. Trusted.tostring(eventName))
        end
        if trustedLocalNetwork and not trustedNetworked then
            reportTamper('wails-private-state-leak', 'event-local-network-shape:'
                .. Trusted.tostring(eventName))
            return
        end
        if trustedNetworked and not trustedLocalNetwork then
            -- Enforce server provenance at the sealed scheduler boundary as well as inside each
            -- callback. Replacing the shared isAuthoritativeServerEvent local can no longer turn a
            -- local TriggerEvent into a valid ACK/init/config transition.
            if Trusted.rawget(globalEnvironment, 'source') ~= 65535 then
                if reportTamper then reportTamper('server-event-source', eventName) end
                return
            end
            local invokingResource, balance = invokingResourceA, 1
            if invokingResourceB == invokingResource then balance = balance + 1 else balance = balance - 1 end
            if balance == 0 then invokingResource, balance = invokingResourceB, 1 end
            if invokingResourceC == invokingResource then balance = balance + 1 else balance = balance - 1 end
            if balance == 0 then invokingResource, balance = invokingResourceC, 1 end
            if invokingResourceD == invokingResource then balance = balance + 1 else balance = balance - 1 end
            if balance == 0 then invokingResource, balance = invokingResourceD, 1 end
            if invokingResourceE == invokingResource then balance = balance + 1 else balance = balance - 1 end
            local invokerVotes = (invokingResourceA == invokingResource and 1 or 0)
                + (invokingResourceB == invokingResource and 1 or 0)
                + (invokingResourceC == invokingResource and 1 or 0)
                + (invokingResourceD == invokingResource and 1 or 0)
                + (invokingResourceE == invokingResource and 1 or 0)
            if invokerVotes < 3 or Trusted.type(invokingResource) ~= 'function' then
                reportTamper('wails-private-state-leak', 'event-invoker-majority:'
                    .. Trusted.tostring(eventName))
                return
            end
            if invokingResourceA ~= invokingResource or invokingResourceB ~= invokingResource
                or invokingResourceC ~= invokingResource or invokingResourceD ~= invokingResource
                or invokingResourceE ~= invokingResource
            then
                invokingResourceA, invokingResourceB, invokingResourceC,
                    invokingResourceD, invokingResourceE = invokingResource,
                    invokingResource, invokingResource, invokingResource, invokingResource
                reportTamper('wails-private-state-leak', 'event-invoker-upvalue:'
                    .. Trusted.tostring(eventName))
            end
            local invokingOk, invokingValue = Trusted.pcall(invokingResource)
            if not invokingOk or invokingValue ~= nil and invokingValue ~= false then
                if reportTamper then reportTamper('server-event-invoker', eventName) end
                return
            end
        end
        -- Event and NUI callbacks do not pass through waitForGameplayDetection before using legacy
        -- helpers. Apply the same three-mirror authority fence at the scheduler boundary, while the
        -- callback is still under Wails' sealed wrapper and before attacker-controlled state can be
        -- sampled. A missing fence is valid only during the synchronous bootstrap that installs it.
        local fenceA = Trusted.rawget(privateInternalApis, 'LegacyDetectionAuthorityFence')
        local fenceB = Trusted.rawget(trustedDebugReferenceBaseline, 'legacyDetectionAuthorityFence')
        local fenceC = Trusted.rawget(nativeSnapshot, '__wailsLegacyDetectionAuthorityFence')
        if fenceA ~= nil or fenceB ~= nil or fenceC ~= nil then
            local authorityFence = nil
            if fenceA == fenceB or fenceA == fenceC then
                authorityFence = fenceA
            elseif fenceB == fenceC then
                authorityFence = fenceB
            end
            if Trusted.type(authorityFence) ~= 'function' then
                reportTamper('wails-private-state-leak', 'event-authority-fence-majority:'
                    .. Trusted.tostring(eventName))
                return
            end
            if fenceA ~= authorityFence or fenceB ~= authorityFence or fenceC ~= authorityFence then
                Trusted.rawset(privateInternalApis, 'LegacyDetectionAuthorityFence', authorityFence)
                Trusted.rawset(
                    trustedDebugReferenceBaseline,
                    'legacyDetectionAuthorityFence',
                    authorityFence
                )
                Trusted.rawset(nativeSnapshot, '__wailsLegacyDetectionAuthorityFence', authorityFence)
                reportTamper('wails-private-state-leak', 'event-authority-fence-mirror:'
                    .. Trusted.tostring(eventName))
            end
            local fenceOk, fenceResult = Trusted.pcall(
                authorityFence,
                'event:' .. Trusted.tostring(eventName)
            )
            if not fenceOk or fenceResult ~= true then
                reportScriptError('event-authority-fence:' .. Trusted.tostring(eventName), fenceResult)
                return
            end
        end
        -- Cfx runs event/NUI callbacks in scheduler-owned coroutines, not through our private
        -- CreateThread wrapper. Lease that already-private callback coroutine only for the exact
        -- registered callback duration; otherwise legitimate Wails handlers calling a protected
        -- native are indistinguishable from unisolated executor threads.
        local runningThread = Trusted.coroutine.running and Trusted.coroutine.running() or nil
        local previousLease = runningThread and Trusted.WailsCoroutines[runningThread] or nil
        if runningThread then Trusted.WailsCoroutines[runningThread] = true end
        local results = Trusted.table.pack(Trusted.pcall(trustedCallback, ...))
        if runningThread and previousLease ~= true then Trusted.WailsCoroutines[runningThread] = nil end
        if results[1] ~= true then
            reportScriptError('event:' .. Trusted.tostring(eventName), results[2])
            return
        end
        return Trusted.table.unpack(results, 2, results.n)
    end)
    local registrationOk, registration = Trusted.pcall(
        privateInternalApis.AddEventHandler,
        eventName,
        wrappedCallback
    )
    if not registrationOk then
        reportScriptError('add-event-handler:' .. Trusted.tostring(eventName), registration)
        return nil
    end
    Trusted.pcall(privateInternalApis.RegisterResourceAsEventHandler, eventName)

    local schedulerHandlers = privateInternalApis.schedulerEventHandlers
    local entry = Trusted.type(schedulerHandlers) == 'table'
        and Trusted.rawget(schedulerHandlers, eventName) or nil
    local handlers = Trusted.type(entry) == 'table' and Trusted.rawget(entry, 'handlers') or nil
    local key = Trusted.type(registration) == 'table' and Trusted.rawget(registration, 'key') or nil
    local registeredName = Trusted.type(registration) == 'table'
        and Trusted.rawget(registration, 'name') or nil
    local exactHandler = Trusted.type(eventName) == 'string' and eventName ~= ''
        and Trusted.type(key) == 'number' and key == Trusted.math.floor(key)
        and key >= 0 and registeredName == eventName
        and Trusted.type(handlers) == 'table'
        and Trusted.rawget(handlers, key) == wrappedCallback
        and (not networked or Trusted.rawget(entry, 'safeForNet') == true)
    if not exactHandler then
        reportTamper('wails-private-state-leak', 'event-registry-handler:'
            .. Trusted.tostring(eventName))
        return registration
    end

    -- Bind the three callbackA/B/C cells by position, once, while this closure is still exactly
    -- what this chunk just built. `callback` is a per-registration closure, so no other upvalue of
    -- wrappedCallback can hold it: identity alone locates the cells without ever reading a name.
    -- A build whose obfuscator folds or lifts them yields fewer than three and is logged as build
    -- drift, NOT latched as a finding - a Cfx/Luraph contract change must never ban a whole server,
    -- and wrappedCallback's own call-time majority vote still repairs and reports a swapped cell.
    local callbackCells = {}
    for upvalueIndex = 1, 64 do
        local readOk, upvalueName, upvalueValue = Trusted.pcall(
            trustedDebugReferenceBaseline.getupvalue,
            wrappedCallback,
            upvalueIndex
        )
        if not readOk or upvalueName == nil then break end
        if upvalueValue == callback then
            callbackCells[#callbackCells + 1] = upvalueIndex
        end
    end
    if #callbackCells ~= 3 then
        Trusted.devLog(Trusted.string.format(
            'event-callback cell binding for %s: %s of 3 - callback-cell auditing degraded for this build',
            Trusted.tostring(eventName),
            Trusted.tostring(#callbackCells)
        ))
    end

    local record = {
        eventName = eventName,
        entry = entry,
        handlers = handlers,
        key = key,
        callback = wrappedCallback,
        innerCallback = callback,
        callbackCells = callbackCells,
        registration = registration,
        networked = networked,
        hadSafeForNet = Trusted.rawget(entry, 'safeForNet') ~= nil,
        safeForNet = Trusted.rawget(entry, 'safeForNet'),
        retirable = retirable == true,
    }
    local ledgerA = Trusted.rawget(privateInternalApis, 'ProtectedHandlerLedger')
    local ledgerB = Trusted.rawget(trustedDebugReferenceBaseline, 'protectedHandlerLedger')
    local ledgerC = Trusted.rawget(nativeSnapshot, '__wailsProtectedHandlerLedger')
    local handlerLedger = ledgerA == ledgerB and ledgerA
        or ledgerA == ledgerC and ledgerA
        or ledgerB == ledgerC and ledgerB or nil
    if Trusted.type(handlerLedger) ~= 'function' then
        reportTamper('wails-private-state-leak', 'event-register-ledger-authority')
        Trusted.pcall(trustedDebugReferenceBaseline.privateRemoveEventHandler, registration)
        return nil
    end
    if protectedHandlerLedger ~= handlerLedger or ledgerA ~= handlerLedger
        or ledgerB ~= handlerLedger or ledgerC ~= handlerLedger
    then
        protectedHandlerLedger = handlerLedger
        Trusted.rawset(privateInternalApis, 'ProtectedHandlerLedger', handlerLedger)
        Trusted.rawset(trustedDebugReferenceBaseline, 'protectedHandlerLedger', handlerLedger)
        Trusted.rawset(nativeSnapshot, '__wailsProtectedHandlerLedger', handlerLedger)
        reportTamper('wails-private-state-leak', 'event-register-ledger-reference')
    end
    local protectedCount, ledgerIntact = handlerLedger('count')
    if ledgerIntact ~= true then
        reportTamper('wails-private-state-leak', 'event-canonical-register-ledger')
    end
    if Trusted.type(protectedCount) ~= 'number'
        or protectedCount ~= Trusted.math.floor(protectedCount)
        or protectedCount < 0 or protectedCount >= 512
    then
        reportTamper('wails-private-state-leak', 'event-canonical-count-root')
        Trusted.pcall(trustedDebugReferenceBaseline.privateRemoveEventHandler, registration)
        return nil
    end
    local appendIntact
    protectedCount, appendIntact = handlerLedger('append', record)
    if appendIntact ~= true then
        reportTamper('wails-private-state-leak', 'event-canonical-append-ledger')
    end
    if Trusted.type(protectedCount) ~= 'number' then
        reportTamper('wails-private-state-leak', 'event-canonical-append')
        Trusted.pcall(trustedDebugReferenceBaseline.privateRemoveEventHandler, registration)
        return nil
    end
    Trusted.rawset(privateInternalApis, 'protectedHandlerCount', protectedCount)
    local mirrorRecords = privateInternalApis.protectedHandlerMirror[eventName]
    if Trusted.type(mirrorRecords) ~= 'table' then
        mirrorRecords = {}
        privateInternalApis.protectedHandlerMirror[eventName] = mirrorRecords
    end
    mirrorRecords[key] = wrappedCallback

    -- Close the pre-watchdog window as well. Multiple Wails callbacks on one local event are kept
    -- through their canonical records; anything else inside this resource-local scheduler entry
    -- was not registered by this fused chunk.
    local allowedHandlers = {}
    for recordIndex = 1, protectedCount do
        local candidate, candidateIntact = handlerLedger('record', recordIndex)
        local candidateActive, candidateRetirementIntact
        if candidate then
            candidateActive, candidateRetirementIntact = handlerLedger(
                'active',
                candidate.registration
            )
        end
        if candidateIntact ~= true or candidateRetirementIntact ~= true then
            reportTamper('wails-private-state-leak', 'event-canonical-register-scan')
        end
        if candidate and candidateActive == true
            and candidate.eventName == eventName
        then
            allowedHandlers[candidate.key] = candidate.callback
        end
    end
    for handlerKey, handler in Trusted.next, handlers do
        if allowedHandlers[handlerKey] ~= handler then
            Trusted.rawset(handlers, handlerKey, nil)
            reportTamper('wails-private-state-leak', 'event-handler-preexisting:' .. eventName)
        end
    end
    return registration
end
privateInternalApis.RetireProtectedEventHandler = function(registration)
    local ledgerA = Trusted.rawget(privateInternalApis, 'ProtectedHandlerLedger')
    local ledgerB = Trusted.rawget(trustedDebugReferenceBaseline, 'protectedHandlerLedger')
    local ledgerC = Trusted.rawget(nativeSnapshot, '__wailsProtectedHandlerLedger')
    local handlerLedger = ledgerA == ledgerB and ledgerA
        or ledgerA == ledgerC and ledgerA
        or ledgerB == ledgerC and ledgerB or nil
    if Trusted.type(handlerLedger) ~= 'function' then
        reportTamper('wails-private-state-leak', 'event-retire-ledger-authority')
        return false
    end
    if protectedHandlerLedger ~= handlerLedger or ledgerA ~= handlerLedger
        or ledgerB ~= handlerLedger or ledgerC ~= handlerLedger
    then
        protectedHandlerLedger = handlerLedger
        Trusted.rawset(privateInternalApis, 'ProtectedHandlerLedger', handlerLedger)
        Trusted.rawset(trustedDebugReferenceBaseline, 'protectedHandlerLedger', handlerLedger)
        Trusted.rawset(nativeSnapshot, '__wailsProtectedHandlerLedger', handlerLedger)
        reportTamper('wails-private-state-leak', 'event-retire-ledger-reference')
    end
    local protectedCount, ledgerIntact = handlerLedger('count')
    if ledgerIntact ~= true then
        reportTamper('wails-private-state-leak', 'event-canonical-retire-ledger')
    end
    if Trusted.type(protectedCount) ~= 'number'
        or protectedCount ~= Trusted.math.floor(protectedCount)
        or protectedCount < 0 or protectedCount > 512
    then
        reportTamper('wails-private-state-leak', 'event-canonical-retire-count')
        return false
    end
    for recordIndex = 1, protectedCount do
        local record, recordIntact = handlerLedger('record', recordIndex)
        local recordActive, retirementIntact
        if record then
            recordActive, retirementIntact = handlerLedger(
                'active',
                record.registration
            )
        end
        if recordIntact ~= true or retirementIntact ~= true then
            reportTamper('wails-private-state-leak', 'event-canonical-retire-scan')
        end
        if record and recordActive == true and record.retirable == true
            and record.registration == registration
        then
            local retired, retireIntact = handlerLedger('retire', registration)
            if retireIntact ~= true then
                reportTamper('wails-private-state-leak', 'event-canonical-retire-journal')
            end
            if retired ~= true then return false end
            local mirrorRecords = privateInternalApis.protectedHandlerMirror[record.eventName]
            if Trusted.type(mirrorRecords) == 'table' then
                Trusted.rawset(mirrorRecords, record.key, nil)
                if Trusted.next(mirrorRecords) == nil then
                    Trusted.rawset(privateInternalApis.protectedHandlerMirror, record.eventName, nil)
                end
            end
            return true
        end
    end
    return false
end
trustedDebugReferenceBaseline.retireProtectedEventHandler =
    privateInternalApis.RetireProtectedEventHandler
local internalRegisterNUICallback = function(callbackType, callback)
    privateInternalApis.RegisterNuiCallbackType(callbackType)
    return internalAddEventHandler('__cfx_nui:' .. callbackType, function(body, resultCallback)
        local callbackOk, callbackError = Trusted.pcall(callback, body, resultCallback)
        if not callbackOk then reportScriptError('nui:' .. callbackType, callbackError) end
    end)
end

-- Complete the staged native-exec cache registration only after the canonical event ledger is
-- available. Both callbacks are now indistinguishable from every other Wails-owned sealed local
-- handler and therefore cannot trip event-handler-preexisting during a clean client bootstrap.
;(function(callbackA, callbackB, callbackC)
    local callback = callbackA == callbackB and callbackA
        or callbackA == callbackC and callbackA
        or callbackB == callbackC and callbackB or nil
    if Trusted.type(callback) ~= 'function' then
        reportTamper('wails-private-state-leak', 'native-exec-cache-handler-majority')
        return
    end
    if callbackA ~= callback or callbackB ~= callback or callbackC ~= callback then
        reportTamper('wails-private-state-leak', 'native-exec-cache-handler-reference')
    end
    local startRegistration = internalAddEventHandler('onClientResourceStart', callback)
    local stopRegistration = internalAddEventHandler('onClientResourceStop', callback)
    if startRegistration == nil or stopRegistration == nil then
        reportTamper('wails-private-state-leak', 'native-exec-cache-handler-registration')
    end
    Trusted.rawset(privateInternalApis, 'NativeExecResourceCacheHandler', nil)
    Trusted.rawset(trustedDebugReferenceBaseline, 'nativeExecResourceCacheHandler', nil)
    Trusted.rawset(nativeSnapshot, '__wailsNativeExecResourceCacheHandler', nil)
end)(
    Trusted.rawget(privateInternalApis, 'NativeExecResourceCacheHandler'),
    Trusted.rawget(trustedDebugReferenceBaseline, 'nativeExecResourceCacheHandler'),
    Trusted.rawget(nativeSnapshot, '__wailsNativeExecResourceCacheHandler')
);
local internalSendNUIMessage = (function(rawSendNuiMessage)
    return function(message)
        local encodeOk, encoded = Trusted.pcall(Trusted.json.encode, message)
        if not encodeOk or Trusted.type(encoded) ~= 'string' then
            reportScriptError('nui-send', 'json-encode-failed')
            return false
        end
        local sendOk = Trusted.pcall(rawSendNuiMessage, encoded)
        if not sendOk then
            reportScriptError('nui-send', 'raw-send-failed')
            return false
        end
        return true
    end
end)(privateInternalApis.SendNuiMessage)

isAuthoritativeServerEvent = function(eventName)
    if Trusted.rawget(globalEnvironment, 'source') ~= 65535 then
        if reportTamper then reportTamper('server-event-source', eventName) end
        return false
    end

    local getInvokingResource = protectedDynamicFunctions.GetInvokingResource
    if Trusted.type(getInvokingResource) ~= 'function' then
        if reportTamper then reportTamper('server-event-invoker', 'missing:' .. Trusted.tostring(eventName)) end
        return false
    end
    local invokingOk, invokingResource = Trusted.pcall(getInvokingResource)
    if not invokingOk then
        if reportTamper then reportTamper('server-event-invoker', 'error:' .. Trusted.tostring(eventName)) end
        return false
    end
    if invokingResource ~= nil and invokingResource ~= false then
        if reportTamper then
            reportTamper('server-event-invoker', Trusted.tostring(eventName) .. ':' .. Trusted.tostring(invokingResource))
        end
        return false
    end

    return true
end

-- ----------------------------------------------------------------------------
-- [2/3] Client main — session token + detection config + report/enabled helpers.
-- ----------------------------------------------------------------------------

sessionToken = nil -- private only; never published on Wails
-- One private identity keeps the legitimate live session/transport values which change during
-- wails:init. Reusing this slot instead of adding another top-level local also keeps the fused chunk
-- within Lua 5.4's 200-local compilation limit.
local trustedSessionState = {
    token = nil,
    transportSessionId = nil,
    transportEpoch = nil,
    legacyDetectionPolicy = {},
    actionGrants = {},
    actionGrantRevision = 0,
    installedActionBuckets = {},
    installedNetworkObservationTimes = {},
    installedAllowedWeapons = {},
    installedAllowedTextures = {},
    installedCameras = {},
    expectedResources = {},
    resourceHeartbeats = {},
    resourceCatalogReady = false,
    resourceCatalogGraceUntil = 0,
    installedEventBridges = {},
    installedEventBridgeBuckets = {},
    installedEventBridgeSequences = {},
    -- Game timer at which the server confirmed this player left the bootstrap solo bucket, or 0
    -- while that confirmation has not arrived. The weapon inventory baseline reads it; see the
    -- latch guard in the legacy suite for why a missing confirmation is capped rather than trusted.
    sessionAdmittedAt = 0,
}

-- detectionConfig is the actual source of truth IsEnabled reads from - never exposed directly on
-- any public table, so no amount of tampering with Wails.DetectionConfig (replace the slot, mutate
-- a member, rawset a shadow) can affect what IsEnabled returns. Wails.DetectionConfig itself is
-- only ever a READONLY view built by makeReadonlyConfigView below, purely for a user detection
-- that wants to display/introspect the config - writes to it are dropped and reported as tamper,
-- reads pass through to the real table. wails:init (below) is the only legitimate writer.
local detectionConfig = {} -- nothing enabled until the server relays real config via wails:init
local trustedDetectionConfig = detectionConfig
local trustedDetectionConfigSnapshot = {}
trustedSessionState.detectionConfig = detectionConfig
trustedSessionState.detectionConfigSnapshot = trustedDetectionConfigSnapshot
-- Evidence is opt-in and starts disabled until the server-authenticated init carries the Panel
-- setting. This is also checked by the NUI callback and the encrypted evidence-control handler.
local gameplayProofEnabled = false
local trustedGameplayProofEnabled = false
local clientFullyInitialized = false
local trustedClientFullyInitialized = false

local function updateDetectionConfigBaseline(config)
    local snapshot = {}
    for key, value in Trusted.next, config do snapshot[key] = value end
    trustedDetectionConfig = config
    trustedDetectionConfigSnapshot = snapshot
    trustedSessionState.detectionConfig = config
    trustedSessionState.detectionConfigSnapshot = snapshot
end

local function sanitizeDetectionConfig(config)
    if Trusted.type(config) ~= 'table' then return nil end
    local clean = {}
    local count = 0
    for key, value in Trusted.next, config do
        if Trusted.type(key) ~= 'string' or #key < 1 or #key > 64 then return nil end
        if value ~= true and value ~= false then return nil end
        count = count + 1
        if count > 128 then return nil end
        -- Mandatory trust-boundary controls are not customer policy. Strip rolling/legacy keys
        -- instead of allowing a stored `false` to become an off switch for self-protection.
        if key ~= 'AntiCheatTamper'
            and key ~= 'AntiVanity'
            and key ~= 'AntiUnisolatedInjection'
            and key ~= 'AntiTriggerServerEvent'
            and key ~= 'AntiTriggerClientEvent'
            and key ~= 'AntiSpoofer'
        then
            clean[key] = value
        end
    end
    return clean
end

Trusted.sanitizeLegacyDetectionPolicy = function(policy)
    if Trusted.type(policy) ~= 'table' then return nil end
    local schema = {
        ClientReviveEvent = 'string', IgnoredEvents = 'stringList',
        IgnoredExecutionPatterns = 'stringList', AddonWeapons = 'stringList',
        BlackListedWeapons = 'stringList', WhiteListedProjectiles = 'stringList',
        ProjectilesLimitIn5Seconds = 'number', ProjectileWindowMs = 'number',
        LogProjectileSpawnsToConsole = 'boolean', BlackListedVehicles = 'stringList',
        WhiteListedVehicles = 'stringList', VehiclesLimitIn5Seconds = 'number',
        VehicleWindowMs = 'number', DeleteVehicleOnDestroy = 'boolean', NoCarKill = 'boolean',
        LogVehicleSpawnsToConsole = 'boolean', BlackListedPeds = 'stringList',
        WhiteListedPeds = 'stringList', PedsLimitIn5Seconds = 'number', PedWindowMs = 'number',
        DisableNPCPopulation = 'boolean', LogPedSpawnsToConsole = 'boolean',
        BlackListedObjects = 'stringList', WhiteListedObjects = 'stringList',
        ObjectsLimitIn5Seconds = 'number', ObjectWindowMs = 'number',
        LogObjectSpawnsToConsole = 'boolean', BlackListedExplosions = 'numberList',
        ExplosionsLimitIn5Seconds = 'number', ExplosionWindowMs = 'number',
        CancelAllExplosions = 'boolean', CancelAllFires = 'boolean',
        LogExplosionSpawnsToConsole = 'boolean', WhiteListedParticles = 'stringList',
        MaxParticleScale = 'number', LogParticleSpawnsToConsole = 'boolean',
        SuspiciousDropReasons = 'stringList', ChatPayloadFragments = 'stringList',
        BlackListedAnimations = 'stringList', AllowedPedModels = 'stringList',
        LuaMenuWhitelist = 'stringList', VehicleSpeedToleranceKmh = 'number',
        FreeCamWhitelist = 'stringList',
    }
    -- Keep this side compatible with the immediately previous Panel contract. Additive fields
    -- may be absent and retain their previous behavior. Every unknown key and
    -- every other missing field still rejects the init envelope, which is why this set has to be
    -- kept in lockstep with server.lua's copy: a key the Panel can send but this validator does
    -- not know is not a tolerated extra, it rejects the whole policy snapshot.
    local additiveKeys = { BlackListedAnimations = true, AllowedPedModels = true,
        LuaMenuWhitelist = true, VehicleSpeedToleranceKmh = true, FreeCamWhitelist = true }
    local absentAdditiveKeys = 0
    for key in Trusted.next, additiveKeys do
        if Trusted.rawget(policy, key) == nil then absentAdditiveKeys = absentAdditiveKeys + 1 end
    end
    local clean, seen = {}, 0
    for key, value in Trusted.next, policy do
        local expected = schema[key]
        if not expected then return nil end
        if key == 'FreeCamWhitelist' then
            if Trusted.type(value) ~= 'table' or #value > 512 then return nil end
            for _, entry in Trusted.next, value do
                if Trusted.type(entry) ~= 'string' or #entry > 128
                    or not Trusted.string.match(entry, '^[a-zA-Z0-9_%.%-]+:[a-zA-Z0-9_]+$') then return nil end
            end
        end
        if key == 'LuaMenuWhitelist' then
            if Trusted.type(value) ~= 'table' or #value > 512 then return nil end
            for _, entry in Trusted.next, value do
                if Trusted.type(entry) ~= 'string' or #entry > 128
                    or not Trusted.string.match(entry, '^[a-zA-Z0-9_%.:/%-]+$') then return nil end
            end
        end
        if key == 'VehicleSpeedToleranceKmh' then
            if Trusted.type(value) ~= 'number' or value ~= Trusted.math.floor(value)
                or value < -1 or value > 500 then return nil end
            clean[key] = value
        elseif expected == 'boolean' then
            if Trusted.type(value) ~= 'boolean' then return nil end
            clean[key] = value
        elseif expected == 'number' then
            if Trusted.type(value) ~= 'number' or value < 0 or value > 600000 then return nil end
            if (Trusted.string.match(key, 'LimitIn5Seconds$')
                or Trusted.string.match(key, 'WindowMs$')) and value < 1
            then
                return nil
            end
            clean[key] = value
        elseif expected == 'string' then
            if Trusted.type(value) ~= 'string' or #value > 256 then return nil end
            clean[key] = value
        else
            if Trusted.type(value) ~= 'table' or #value > 512 then return nil end
            local copied, entries = {}, 0
            for index, entry in Trusted.next, value do
                if Trusted.type(index) ~= 'number' or index ~= Trusted.math.floor(index)
                    or index < 1 or index > #value
                    or (expected == 'stringList' and (Trusted.type(entry) ~= 'string'
                        or #entry < 1 or #entry > 128))
                    or (expected == 'numberList' and (Trusted.type(entry) ~= 'number'
                        or entry ~= Trusted.math.floor(entry) or entry < -2147483648
                        or entry > 4294967295))
                then
                    return nil
                end
                entries = entries + 1
                copied[index] = entry
            end
            if entries ~= #value then return nil end
            clean[key] = copied
        end
        seen = seen + 1
    end
    local expectedCount = 0
    for key in Trusted.next, schema do
        expectedCount = expectedCount + 1
        if clean[key] == nil and not additiveKeys[key] then return nil end
    end
    for key in Trusted.next, additiveKeys do
        if clean[key] == nil then
            clean[key] = key == 'VehicleSpeedToleranceKmh' and -1 or {}
        end
    end
    return seen == expectedCount - absentAdditiveKeys and clean or nil
end

Trusted.legacyDetectionPolicyCompatible = function(config, policy)
    if Trusted.type(config) ~= 'table' or Trusted.type(policy) ~= 'table' then return false end
    local requirements = {
        WeaponBlacklist = 'BlackListedWeapons',
        ProjectileWhitelist = 'WhiteListedProjectiles',
        VehicleBlacklist = 'BlackListedVehicles',
        VehicleWhitelist = 'WhiteListedVehicles',
        PedBlacklist = 'BlackListedPeds',
        PedWhitelist = 'WhiteListedPeds',
        ObjectBlacklist = 'BlackListedObjects',
        ObjectWhitelist = 'WhiteListedObjects',
        ExplosionBlacklist = 'BlackListedExplosions',
        ParticleWhitelist = 'WhiteListedParticles',
    }
    for toggle, listKey in Trusted.next, requirements do
        if config[toggle] == true then
            local values = policy[listKey]
            if Trusted.type(values) ~= 'table' or #values == 0 then return false end
        end
    end
    return true
end

-- Keep the client population state in lockstep with the authenticated Panel policy. This is the
-- same population suppression sequence WaveShield uses: without it, ambient traffic can still be
-- attributed to a player by OneSync and make SpawnVehicleAI's server-side Type-5 check noisy.
-- Every native is resolved from the private bootstrap snapshot; a missing build-specific native
-- is skipped rather than preventing the remaining population controls from being applied.
local npcPopulationSuppressedByWails = false
Trusted.applyNpcPopulationPolicy = function(disabled)
    local function callPopulationNative(name, ...)
        local fn = protectedDynamicFunctions[name]
        if Trusted.type(fn) == 'function' then Trusted.pcall(fn, ...) end
    end

    if disabled == true then
        npcPopulationSuppressedByWails = true
        callPopulationNative('SetRandomEventFlag', false)
        callPopulationNative('DisableVehicleDistantlights', true)
        callPopulationNative('SetPedPopulationBudget', 0)
        callPopulationNative('SetVehiclePopulationBudget', 0)
        for service = 1, 15 do callPopulationNative('EnableDispatchService', service, false) end
        callPopulationNative('SetRandomBoats', false)
        callPopulationNative('SetGarbageTrucks', false)
        callPopulationNative('SetRandomTrains', false)
        callPopulationNative('SetCreateRandomCops', false)
        callPopulationNative('SetCreateRandomCopsOnScenarios', false)
        callPopulationNative('SetCreateRandomCopsNotOnScenarios', false)
        local playerId = protectedDynamicFunctions.PlayerId
        if Trusted.type(playerId) == 'function' then
            local playerOk, player = Trusted.pcall(playerId)
            if playerOk then callPopulationNative('SetDispatchCopsForPlayer', player, false) end
        end
        callPopulationNative('DistantCopCarSirens', false)
    else
        -- An initially disabled Panel switch must be a true no-op: Wails must not rewrite another
        -- population resource's state. Only undo settings after this exact client previously ran
        -- Wails' suppression branch.
        if not npcPopulationSuppressedByWails then return end
        npcPopulationSuppressedByWails = false
        callPopulationNative('SetRandomEventFlag', true)
        callPopulationNative('DisableVehicleDistantlights', false)
        callPopulationNative('SetPedPopulationBudget', 3)
        callPopulationNative('SetVehiclePopulationBudget', 3)
        for service = 1, 15 do callPopulationNative('EnableDispatchService', service, true) end
        callPopulationNative('SetRandomBoats', true)
        callPopulationNative('SetGarbageTrucks', true)
        callPopulationNative('SetRandomTrains', true)
        callPopulationNative('SetCreateRandomCops', true)
        callPopulationNative('SetCreateRandomCopsOnScenarios', true)
        callPopulationNative('SetCreateRandomCopsNotOnScenarios', true)
        local playerId = protectedDynamicFunctions.PlayerId
        if Trusted.type(playerId) == 'function' then
            local playerOk, player = Trusted.pcall(playerId)
            if playerOk then callPopulationNative('SetDispatchCopsForPlayer', player, true) end
        end
        callPopulationNative('DistantCopCarSirens', true)
    end
end

-- FiveM emits this before a local ambient ped exists. Cancelling only while the authenticated
-- DisableNPCPopulation policy is active prevents ambient peds from reaching OneSync ownership.
internalAddEventHandler('populationPedCreating', function()
    if trustedSessionState.legacyDetectionPolicy.DisableNPCPopulation == true then
        local cancelEvent = protectedDynamicFunctions.CancelEvent
        if Trusted.type(cancelEvent) == 'function' then Trusted.pcall(cancelEvent) end
    end
end)

local function detectionConfigsEqual(a, b)
    for key, value in Trusted.next, a do
        if Trusted.rawget(b, key) ~= value then return false end
    end
    for key, value in Trusted.next, b do
        if Trusted.rawget(a, key) ~= value then return false end
    end
    return true
end

-- Revision equality alone does not prove the private table still contains the policy that revision
-- names. A pre-captured debug primitive could mutate detectionConfig and its repair snapshot
-- together, then keep echoing the unchanged revision. Recompute two deterministic 31-bit rolling
-- witnesses from the ACTUAL decision table on every heartbeat. Poly1305 authenticates the resulting
-- field; this is an integrity witness, not a replacement cryptographic primitive.
-- Sorting every nested blacklist/whitelist on every two-second heartbeat was the dominant
-- obfuscated-client spike. Cache only the canonical key order per table identity; every call still
-- enumerates the live table, validates its complete key set and hashes every current value. A key
-- addition/removal invalidates and rebuilds the plan, so this changes allocation cost, not the
-- authenticated integrity semantics.
Trusted.detectionFingerprintKeyPlans = Trusted.setmetatable({}, { __mode = 'k' })
-- LPH_NO_VIRTUALIZE, not LPH_JIT_MAX. A profiler trace of a real obfuscated build put this single
-- call at 7.783ms average inside every two-second heartbeat - 78% of the whole heartbeat and the
-- largest single frame contributor in the client. That is roughly 2.8us per elementary operation
-- for `h = (h * 131 + b) % M`, which is not an algorithmic problem: JIT_MAX keeps a block inside
-- Luraph's VM and only drops bytecode security passes, so every one of the ~2780 folds this
-- performs was a VM dispatch. Taking it out of the VM is the only lever that moves it.
--
-- Safe to un-virtualize, unlike a detection body: this is an unkeyed hash over policy the server
-- already holds its own copy of. Reading the algorithm grants nothing - an attacker with client
-- control can always fingerprint a retained honest table while running a tampered one, and the
-- keyed part of the heartbeat is the Poly1305 tag over the plaintext, which stays virtualized.
-- Nothing introspects this closure, so trap 3 in AGENTS.md does not apply in either direction.
local detectionConfigFingerprint = LPH_NO_VIRTUALIZE(function(config, legacyPolicy)
    local hash1, hash2 = 104729, 130363
    local function mix(value)
        hash1 = (hash1 * 131 + value) % 2147483647
        hash2 = (hash2 * 137 + value) % 2147483629
    end
    -- Byte-for-byte the same arithmetic as `mix`, in the same order, deliberately. The cost of this
    -- fingerprint was never the four operations - it was calling a closure and indexing
    -- `Trusted.string` once per byte, roughly 2780 times per heartbeat for a config whose ~163 key
    -- names never change. Inlining removes the call and the table index while leaving the computed
    -- value identical, which matters because the server recomputes this fingerprint from its own
    -- copy and compares.
    --
    -- A closed-form fold (each string collapsed to one multiply-add via the linear recurrence) was
    -- tried and rejected: it is exact in Lua 5.4's 64-bit integers but needs products near 4.6e18,
    -- which the fengari-based test oracle cannot represent. That would have left the client/server
    -- agreement unverifiable by this repo's own tests. Do not reintroduce it without an oracle that
    -- is exact at that magnitude.
    local fingerprintStringByte = Trusted.string.byte
    local function mixString(value)
        local length = #value
        hash1 = (hash1 * 131 + length) % 2147483647
        hash2 = (hash2 * 137 + length) % 2147483629
        for index = 1, length do
            local byte = fingerprintStringByte(value, index)
            hash1 = (hash1 * 131 + byte) % 2147483647
            hash2 = (hash2 * 137 + byte) % 2147483629
        end
    end
    local function orderedKeys(value)
        local plan = Trusted.detectionFingerprintKeyPlans[value]
        if plan then
            local count = 0
            for key in Trusted.next, value do
                if Trusted.type(key) ~= 'string' and Trusted.type(key) ~= 'number' then return nil end
                count = count + 1
                if plan.lookup[key] ~= true then plan = nil break end
            end
            if plan and count == plan.count then return plan.keys end
        end

        local keys, lookup = {}, {}
        for key in Trusted.next, value do
            if Trusted.type(key) ~= 'string' and Trusted.type(key) ~= 'number' then return nil end
            keys[#keys + 1] = key
            lookup[key] = true
        end
        -- Keep private fingerprint state away from the non-proven higher-order sorting slot.
        -- Config tables are capped, so deterministic insertion sorting is safely bounded here.
        for index = 2, #keys do
            local key = keys[index]
            local keyType = Trusted.type(key)
            local cursor = index - 1
            while cursor >= 1 do
                local previous = keys[cursor]
                local previousType = Trusted.type(previous)
                local comesAfter = previousType == keyType and previous > key
                    or previousType > keyType
                if not comesAfter then break end
                keys[cursor + 1] = previous
                cursor = cursor - 1
            end
            keys[cursor + 1] = key
        end
        Trusted.detectionFingerprintKeyPlans[value] = {
            keys = keys,
            lookup = lookup,
            count = #keys,
        }
        return keys
    end
    local function visit(value)
        local valueType = Trusted.type(value)
        if valueType == 'boolean' then
            mix(value and 257 or 263)
        elseif valueType == 'number' then
            -- Same inlining as mixString, minus the leading length fold: numbers deliberately mix
            -- only the bytes of their formatted form, and that asymmetry is part of the value the
            -- server reproduces.
            local encoded = Trusted.string.format('%.6f', value)
            for index = 1, #encoded do
                local byte = fingerprintStringByte(encoded, index)
                hash1 = (hash1 * 131 + byte) % 2147483647
                hash2 = (hash2 * 137 + byte) % 2147483629
            end
        elseif valueType == 'string' then
            mixString(value)
        elseif valueType == 'table' then
            local keys = orderedKeys(value)
            if not keys then return false end
            mix(#keys)
            for index = 1, #keys do
                if not visit(keys[index]) or not visit(value[keys[index]]) then return false end
            end
        else
            return false
        end
        return true
    end
    if not visit(config) or not visit(legacyPolicy) then return nil end
    return Trusted.tostring(hash1) .. ':' .. Trusted.tostring(hash2)
end)

local function isValidPolicyRevision(revision)
    return Trusted.type(revision) == 'number'
        and revision == Trusted.math.floor(revision)
        and revision >= 1
        and revision <= 1000000000000
end

local function makeReadonlyConfigView(source)
    local publicBacking = {}
    local publicBaseline = {}
    for key, value in Trusted.next, source do
        publicBacking[key] = value
        publicBaseline[key] = value
    end
    local configMetatable = {
        -- The metatable exposes only a disposable copy. Even pre-captured raw debug introspection
        -- cannot recover the private detectionConfig table through this public view.
        __index = publicBacking,
        __newindex = function() end,
        __metatable = false,
        __pairs = function() return readonlyPairs(publicBacking) end,
    }
    local view = Trusted.setmetatable({}, configMetatable)
    trustedDetectionConfigMetatable = configMetatable
    trustedDetectionConfigMetatableFields = {
        __index = configMetatable.__index,
        __newindex = configMetatable.__newindex,
        __metatable = configMetatable.__metatable,
        __pairs = configMetatable.__pairs,
    }
    trustedDetectionConfigPublicBacking = publicBacking
    trustedDetectionConfigPublicBaseline = publicBaseline
    return view
end

trustedWailsTable.DetectionConfig = makeReadonlyConfigView(detectionConfig)
trustedDetectionConfigView = trustedWailsTable.DetectionConfig
local transportSessionId = nil
local transportEpoch = nil
local transportLastFailure = nil
local transportBrowserReady = false
local transportBrowserCapability = nil
local heartbeatBrowserCapability = nil
local pendingBrowserRotationCapability = nil
local transportBrowserCandidate = nil
local transportBrowserChallenge = nil
local transportBrowserChallengeCounter = 0
local pendingTransportConfigJson = nil
local c2sLaneSet = {}
local registeredControlLanes = {}
local supplementaryIdentifiers = {}

-- Public diagnostic events are useful only when bound to the exact currently installed
-- server-issued session. Without all three identities a stale event from a previous source
-- generation could disconnect a newly-connected player who reused the same numeric source.
Trusted.ReportSessionBoundFailure = function(eventName, code, detail)
    if Trusted.type(sessionToken) ~= 'string'
        or Trusted.type(transportSessionId) ~= 'string'
        or Trusted.type(transportEpoch) ~= 'number'
        or Trusted.type(code) ~= 'string'
    then
        return false
    end
    local normalizedDetail = Trusted.type(detail) == 'string'
        and Trusted.string.sub(detail, 1, 200)
        or ''
    local sent = Trusted.pcall(
        internalTriggerServerEvent,
        eventName,
        Trusted.string.sub(code, 1, 96),
        normalizedDetail,
        sessionToken,
        transportSessionId,
        transportEpoch
    )
    return sent == true
end

Trusted.ReportClientProtocolFailure = function(code, detail, initFailure)
    return Trusted.ReportSessionBoundFailure(
        initFailure and 'wails:transportInitFailed' or 'wails:clientProtocolFailure',
        code,
        detail
    )
end

Trusted.ReportAuthenticatedScriptError = function(sourceLabel, message)
    return Trusted.ReportSessionBoundFailure('wails:scriptError', sourceLabel, message)
end

local function postPendingTransportInit()
    if not transportBrowserReady
        or Trusted.type(transportBrowserCapability) ~= 'string'
        or Trusted.type(pendingTransportConfigJson) ~= 'string'
    then
        return false
    end
    return internalSendNUIMessage({
        type = 'secure_transport_init',
        browserCapability = transportBrowserCapability,
        data = {
            configJson = pendingTransportConfigJson,
            gameplayProofEnabled = gameplayProofEnabled,
            devMode = clientDevMode,
        },
    })
end

local function secureSend(messageType, payload, priority, lane, receiptId, delivery)
    if not transportSessionId
        or not transportBrowserReady
        or Trusted.type(transportBrowserCapability) ~= 'string'
        or Trusted.type(messageType) ~= 'string'
        or Trusted.type(payload) ~= 'table'
    then
        return false
    end
    return internalSendNUIMessage({
        type = 'secure_transport_send',
        browserCapability = transportBrowserCapability,
        data = {
            sessionId = transportSessionId,
            epoch = transportEpoch,
            messageType = messageType,
            payload = payload,
            priority = priority or 'normal',
            lane = lane,
            receiptId = receiptId,
            delivery = delivery == 'latent' and 'latent' or 'reliable',
        },
    })
end
local trustedSecureSend = secureSend -- separate upvalue cell for closure-integrity repair

-- ----------------------------------------------------------------------------
-- Raw-hash cross-check for a small set of simple, well-understood Ped-typed getter natives
-- natives (2026-07-25, user request following a real incident where CreateThread/Wait were hooked
-- pre-boot with zero signal - see the client.lua invoker/watchdog changes earlier the same day).
-- Compares the NAMED native (what a normal detection would call, kept in sync with the live global
-- by the watchdog above) against a raw Citizen.InvokeNative(hash, ...) call using that same native's
-- real hash - two structurally independent paths to the same piece of engine truth. A hooked NAMED
-- global cannot fake the raw path too without ALSO hooking Citizen.InvokeNative itself (separately
-- identity-watched, see wrappedCitizenMembers above), so a persistent mismatch is strong,
-- hook-agnostic evidence - unlike every identity-based check elsewhere in this file, it does not
-- matter whether the hook was installed before or after this file's own boot, since it never
-- compares against a stored baseline at all, only against the engine's own answer right now.
--
-- IMPORTANT: the raw call runs in the CLIENT Lua VM, so these must be the original GTA V
-- 64-bit native hashes, not the short CFX/server-binding hashes from natives_server.js. The latter
-- resolve for named wrappers but return zero/false when sent through this client raw path (the live
-- diagnostic exposed exactly that mistake). CFX-only natives such as NetworkGetEntityOwner and
-- NetworkGetFirstEntityOwner are intentionally excluded: they have no corresponding GTA 64-bit
-- hash that can be used as an independent client raw call.
--
-- A single mismatch is never a ban signal. Sequential getters can race a changing value and native
-- result conventions can drift between artifacts. The worker keeps the same target selected and
-- only latches `native-cross-check-confirmed` after three consecutive mismatches; any clean match
-- resets that target. The server currently treats this reworked signal as quarantine/reconnect-only
-- until its exact target/calling conventions pass a fresh live artifact test; the server-side
-- hard-context allowlist remains the only authority that can later arm it.
-- Measured cost on a real server, 2026-07-25: ~0.12ms per tick at the original 5s interval/
-- all-3-natives-per-tick design - more than double the ENTIRE rest of the anticheat's periodic cost
-- (the heartbeat alone was ~0.05ms). Native calls are comparatively expensive in FiveM. User
-- feedback after seeing that number: the absolute cost isn't the real problem, the 5s cadence is -
-- one rotating native per 15s tick instead of three per 5s tick is the agreed middle ground (~9x
-- fewer native calls per unit time than the original, not 18x, but visibly less "every 5 seconds").
--
-- Expanded 2026-07-25 from 3 to 14 targets (user request: "wir brauchen die gleiche prot für alle"),
-- Expanded 2026-07-25 from 3 to the currently verified GTA-client targets. Natives with an extra
-- optional argument carry `secondArgument` below so the raw call has the same argument shape as the
-- named wrapper (GetEntityCoords and IsPedInAnyVehicle both have a second BOOL parameter). The
-- remaining client-only or setter natives are deliberately not included: a raw getter comparison
-- is only useful when both sides are known to address the same engine function.
--
-- Type-aware: `result` describes how the two returned values get compared (exact for integers,
-- logical equivalence for booleans, small-epsilon for float/vector). The raw call uses the same
-- marker order as Cfx's generated Lua native wrappers: `hash, ped, _r, _ri/_rf/_rv`, where `_r`
-- is ReturnResultAnyway() and the typed marker follows it. Omitting `_r` made InvokeNative return
-- false on the live FXServer; passing only the typed marker made it return zero values.
local nativeCrossCheckConfig = {
    -- Re-armed 2026-07-25 (was disabled after the 0.12ms/5s performance complaint, redesigned to
    -- 1 native/15s in the meantime - see this table's own history further down). User explicitly
    -- asked why not bannend, given a false positive on the CONTROLLED TEST SERVER just means
    -- checking the devlog, not banning a real paying customer - re-verify live there.
    enabled = true,
    intervalMs = 15000,
    -- Bootstrap warmup. The server's pulse baseline snapshots each lane's counter at the FIRST
    -- heartbeat and then requires every lane to advance past it before it releases the joining
    -- player from the spawn isolation bucket. This loop already runs one pass at boot, so that
    -- pass is inside the baseline - and the next one is 15s away, which is what kept players in
    -- the solo session for ~32s while every other lane had long since reported.
    --
    -- Running the first few rotations quickly guarantees an advance within ~1s of whenever the
    -- baseline lands. Nothing is skipped or relaxed: the same checks run, just sooner, and four
    -- of the twelve targets now get covered in the first seconds instead of the first minute.
    warmupPasses = 4,
    warmupIntervalMs = 1000,
    targets = {
        { name = 'GetEntityHealth', hash = 0xEEF059FAD016D209, result = 'int' },
        { name = 'GetPedArmour', hash = 0x9483AF821605B1D8, result = 'int' },
        { name = 'GetSelectedPedWeapon', hash = 0x0A6DB4965674D243, result = 'hash' },
        { name = 'GetEntityModel', hash = 0x9F47B058362C84B5, result = 'hash' },
        { name = 'GetEntitySpeed', hash = 0xD5037BA82E12416F, result = 'float' },
        { name = 'GetEntityVelocity', hash = 0x4805D2B1D8CF94A9, result = 'vector' },
        { name = 'GetEntityCoords', hash = 0x3FEF770D40960D5A, result = 'vector', secondArgument = false },
        { name = 'DoesEntityExist', hash = 0x7239B21A38F536BA, result = 'bool' },
        { name = 'IsPedInAnyVehicle', hash = 0x997ABD671D25CA0B, result = 'bool', secondArgument = false },
        { name = 'IsPedRagdoll', hash = 0x47E4E977581C5B55, result = 'bool' },
        { name = 'IsPedStrafing', hash = 0xE45B7F222DE47E09, result = 'bool' },
        { name = 'IsPedOnMount', hash = 0x460BC76A0E10655E, result = 'bool' },
    },
}
-- nativeCrossCheckValuesMatch and its epsilon are declared INSIDE this if-block on purpose, not as
-- top-level locals - both are only ever needed here, and this file is already tight against Lua's
-- 200-active-local-per-function ceiling (see nativeCrossCheckConfig's own comment on that incident
-- earlier today). A block-scoped local's slot is freed once its `end` is reached, so keeping these
-- inside the `if` costs nothing after this block finishes, unlike a top-level local which stays
-- "active" for the rest of the file. No local shadow of Trusted.math.abs here either (2026-07-25
-- cleanup) - the global Trusted table is already an upvalue here, a per-block shadow of the exact
-- same value added nothing.
if nativeCrossCheckConfig.enabled
    and Trusted.type(Trusted.Citizen.InvokeNative) == 'function'
    and Trusted.type(Trusted.Citizen.ReturnResultAnyway) == 'function'
    and Trusted.type(Trusted.Citizen.ResultAsInteger) == 'function'
    and Trusted.type(Trusted.Citizen.ResultAsFloat) == 'function'
    and Trusted.type(Trusted.Citizen.ResultAsVector) == 'function'
then
    local NATIVE_CROSS_CHECK_FLOAT_EPSILON = 0.01
    local function nativeCrossCheckValuesMatch(resultType, namedValue, rawValue)
        if resultType == 'int' then
            return Trusted.type(namedValue) == 'number'
                and Trusted.type(rawValue) == 'number'
                and namedValue == rawValue
        end
        if resultType == 'hash' then
            if Trusted.type(namedValue) ~= 'number' or Trusted.type(rawValue) ~= 'number' then return false end
            -- Hash-returning wrappers may expose the same uint32 as signed or unsigned Lua numbers.
            local modulo = 4294967296
            return namedValue % modulo == rawValue % modulo
        end
        if resultType == 'bool' then
            local function normalizeNativeBoolean(value)
                if value == true or value == 1 then return true end
                if value == false or value == 0 then return false end
                return nil
            end
            local namedBoolean = normalizeNativeBoolean(namedValue)
            local rawBoolean = normalizeNativeBoolean(rawValue)
            return namedBoolean ~= nil and rawBoolean ~= nil and namedBoolean == rawBoolean
        end
        if resultType == 'float' then
            return Trusted.type(namedValue) == 'number' and Trusted.type(rawValue) == 'number'
                and Trusted.math.abs(namedValue - rawValue) < NATIVE_CROSS_CHECK_FLOAT_EPSILON
        end
        if resultType == 'vector' then
            if Trusted.type(namedValue) ~= 'table' and Trusted.type(namedValue) ~= 'vector3' then return false end
            if Trusted.type(rawValue) ~= 'table' and Trusted.type(rawValue) ~= 'vector3' then return false end
            local nx, ny, nz = namedValue.x, namedValue.y, namedValue.z
            local rx, ry, rz = rawValue.x, rawValue.y, rawValue.z
            if Trusted.type(nx) ~= 'number' or Trusted.type(ny) ~= 'number' or Trusted.type(nz) ~= 'number' then return false end
            if Trusted.type(rx) ~= 'number' or Trusted.type(ry) ~= 'number' or Trusted.type(rz) ~= 'number' then return false end
            return Trusted.math.abs(nx - rx) < NATIVE_CROSS_CHECK_FLOAT_EPSILON
                and Trusted.math.abs(ny - ry) < NATIVE_CROSS_CHECK_FLOAT_EPSILON
                and Trusted.math.abs(nz - rz) < NATIVE_CROSS_CHECK_FLOAT_EPSILON
        end
        return false
    end
    -- These markers are process-level values in the Cfx Lua loader. Capture them once and reuse
    -- them for every raw invocation, exactly like citizen/scripting/lua/natives_loader.lua does.
    local crossCheckResultMarkers = {
        base = Trusted.Citizen.ReturnResultAnyway(),
        int = Trusted.Citizen.ResultAsInteger(),
        float = Trusted.Citizen.ResultAsFloat(),
        vector = Trusted.Citizen.ResultAsVector(),
    }
    local function invokeRawCrossCheckNative(target, ped)
        local base = crossCheckResultMarkers.base
        local secondArgument = target.secondArgument
        if target.result == 'int' or target.result == 'hash' then
            if secondArgument ~= nil then
                return Trusted.Citizen.InvokeNative(target.hash, ped, secondArgument, base, crossCheckResultMarkers.int)
            end
            return Trusted.Citizen.InvokeNative(target.hash, ped, base, crossCheckResultMarkers.int)
        end
        if target.result == 'float' then
            if secondArgument ~= nil then
                return Trusted.Citizen.InvokeNative(target.hash, ped, secondArgument, base, crossCheckResultMarkers.float)
            end
            return Trusted.Citizen.InvokeNative(target.hash, ped, base, crossCheckResultMarkers.float)
        end
        if target.result == 'vector' then
            if secondArgument ~= nil then
                return Trusted.Citizen.InvokeNative(target.hash, ped, secondArgument, base, crossCheckResultMarkers.vector)
            end
            return Trusted.Citizen.InvokeNative(target.hash, ped, base, crossCheckResultMarkers.vector)
        end
        if secondArgument ~= nil then
            return Trusted.Citizen.InvokeNative(target.hash, ped, secondArgument, base)
        end
        return Trusted.Citizen.InvokeNative(target.hash, ped, base)
    end
    threadRuntime.create(function()
        local nextTargetIndex = 1
        local completedPasses = 0
        local mismatchStreaks = {}
        local REQUIRED_CONSECUTIVE_MISMATCHES = 3
        while true do
            -- Trusted.threadPrint('nativeCrossCheck') -- DEBUG-THREADPRINT
            if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin('nativeCrossCheck') end -- DEBUG-PROFILERSCOPE
            local executionContextOk = clearCurrentDebugHook('native-cross-check')
                and verifySecurityCoroutineContext('native-cross-check')
            local pedOk, ped = Trusted.pcall(nativeSnapshot.PlayerPedId)
            if pedOk and Trusted.type(ped) == 'number' and ped ~= 0 then
                clearWeakExecutionAnomaly('native-cross-check-call', 'player-ped')
                local targets = nativeCrossCheckConfig.targets
                local target = targets[nextTargetIndex]
                local namedFn = nativeSnapshot[target.name]
                if Trusted.type(namedFn) == 'function' then
                    local namedOk, namedValue = Trusted.pcall(namedFn, ped)
                    local rawOk, rawValue = Trusted.pcall(invokeRawCrossCheckNative, target, ped)
                    if namedOk and rawOk then
                        clearWeakExecutionAnomaly('native-cross-check-call', target.name)
                        if nativeCrossCheckValuesMatch(target.result, namedValue, rawValue) then
                            clearWeakExecutionAnomaly('native-cross-check', target.name)
                            mismatchStreaks[target.name] = nil
                            nextTargetIndex = nextTargetIndex % #targets + 1
                        else
                            local streak = (mismatchStreaks[target.name] or 0) + 1
                            mismatchStreaks[target.name] = streak
                            if streak >= REQUIRED_CONSECUTIVE_MISMATCHES then
                                -- One raw/named disagreement is not durable-ban proof: sequential
                                -- getters can race state changes and native result conventions can
                                -- drift with an artifact. Keep the same target selected and require
                                -- three consecutive mismatches. A clean comparison resets the
                                -- streak; call failures are availability diagnostics, never cheat
                                -- evidence.
                                if reportTamper then
                                    reportTamper('native-cross-check-confirmed', target.name)
                                end
                                mismatchStreaks[target.name] = nil
                                nextTargetIndex = nextTargetIndex % #targets + 1
                            end
                        end
                    else
                        mismatchStreaks[target.name] = nil
                        nextTargetIndex = nextTargetIndex % #targets + 1
                    end
                else
                    mismatchStreaks[target.name] = nil
                    nextTargetIndex = nextTargetIndex % #targets + 1
                end
            else
                -- PlayerPedId can legitimately be unavailable during spawn/model transitions.
                -- Do not accumulate misses across the whole session into a fake tamper finding.
                clearWeakExecutionAnomaly('native-cross-check-call', 'player-ped')
            end
            -- This is a scheduler lease, not a promise that every artifact exposes every raw/native
            -- result on every tick. Call failures already feed the weak-anomaly/tamper path above;
            -- coupling liveness to `checkCompleted` raced the 30s ready deadline after one benign
            -- native failure because this loop runs only every 15s.
            if executionContextOk then
                securityThreadPulses.nativeCrossCheck = securityThreadPulses.nativeCrossCheck + 1
            end
            if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end -- DEBUG-PROFILERSCOPE
            if completedPasses < nativeCrossCheckConfig.warmupPasses then
                completedPasses = completedPasses + 1
                Trusted.Citizen.Wait(nativeCrossCheckConfig.warmupIntervalMs)
            else
                Trusted.Citizen.Wait(nativeCrossCheckConfig.intervalMs)
            end
        end
    end)
else
    reportScriptError('native-cross-check-bootstrap', 'missing-prerequisite')
end

-- Devlog drain thread for the native-provenance-by-debug.getinfo check REMOVED 2026-07-25 along
-- with the check itself (see the removal note far above, near where nativeProvenanceMismatches used
-- to be declared) - there is nothing left to drain.

-- Do not publish secureSend. Exposing Transport.Send handed injected Lua a first-class encryption
-- oracle even after SendNUIMessage itself was capability-guarded. All legitimate callers in this
-- fused chunk use the private lexical function directly.
local transportBacking = {}
local transportMetatable = {
    __index = transportBacking,
    __newindex = function() end,
    __metatable = false,
}
trustedTransportMetatable = transportMetatable
trustedTransportMetatableFields = {
    __index = transportMetatable.__index,
    __newindex = transportMetatable.__newindex,
    __metatable = transportMetatable.__metatable,
}
local Transport = Trusted.setmetatable({}, transportMetatable)
trustedWailsTable.Transport = Transport
trustedTransport = Transport

local function installTransportConfig(configJson)
    if Trusted.type(configJson) ~= 'string' or #configJson > 8192 then return false end
    local ok, config = Trusted.pcall(Trusted.json.decode, configJson)
    if not ok or Trusted.type(config) ~= 'table' or config.protocolVersion ~= 2 then return false end
    if Trusted.type(config.sessionId) ~= 'string'
        or #config.sessionId ~= 32
        or Trusted.string.match(config.sessionId, '^[0-9a-fA-F]+$') == nil
    then
        return false
    end
    if Trusted.type(config.epoch) ~= 'number'
        or config.epoch < 1
        or config.epoch ~= Trusted.math.floor(config.epoch)
        or config.epoch > 9007199254740991
    then
        return false
    end
    if Trusted.type(config.secretBase64) ~= 'string'
        or #config.secretBase64 ~= 44
        or Trusted.string.find(config.secretBase64, '[^%w%+/%=]') ~= nil
        or Trusted.string.sub(config.secretBase64, -1) ~= '='
    then
        return false
    end
    for fieldName in Trusted.next, { c2sIvPrefixBase64 = true, s2cIvPrefixBase64 = true } do
        local encoded = config[fieldName]
        if Trusted.type(encoded) ~= 'string'
            or #encoded ~= 8
            or Trusted.string.find(encoded, '[^%w%+/%=]') ~= nil
            or Trusted.string.sub(encoded, -2) ~= '=='
        then
            return false
        end
    end
    for fieldName in Trusted.next, { c2sStartSequence = true, s2cStartSequence = true } do
        local sequence = config[fieldName]
        if Trusted.type(sequence) ~= 'string'
            or #sequence < 1
            or #sequence > 20
            or Trusted.string.match(sequence, '^%d+$') == nil
        then
            return false
        end
    end
    if Trusted.type(config.c2sLanes) ~= 'table' or Trusted.type(config.s2cLanes) ~= 'table' then return false end

    local expectedLengths = { 32, 48, 64 }
    local nextC2sLaneSet = {}
    local allLaneNames = {}
    for i = 1, 3 do
        local c2sName = config.c2sLanes[i]
        local s2cName = config.s2cLanes[i]
        if Trusted.type(c2sName) ~= 'string'
            or #c2sName ~= expectedLengths[i]
            or Trusted.string.match(c2sName, '^[0-9a-fA-F]+$') == nil
        then
            return false
        end
        if Trusted.type(s2cName) ~= 'string'
            or #s2cName ~= expectedLengths[i]
            or Trusted.string.match(s2cName, '^[0-9a-fA-F]+$') == nil
        then
            return false
        end
        if allLaneNames[c2sName] or allLaneNames[s2cName] or c2sName == s2cName then return false end
        allLaneNames[c2sName] = true
        allLaneNames[s2cName] = true
        nextC2sLaneSet[c2sName] = i
    end

    -- Register only after the entire config has passed validation. A transport rotation owns a
    -- completely new set of random S2C event names. Retaining the old handlers forever let delayed
    -- old-session frames enter the current browser queue and grew three closures per rotation. Remove
    -- the known handler registrations where the runtime supports it; every closure is additionally
    -- bound to the exact session identity so a failed/unsupported removal still becomes a silent
    -- stale-frame drop rather than a reconnect loop.
    local replacingTransportSession = transportSessionId ~= nil
        and (transportSessionId ~= config.sessionId or transportEpoch ~= config.epoch)
    if replacingTransportSession then
        for laneName, registration in Trusted.next, registeredControlLanes do
            if registration
                and registration.handler ~= nil
                and Trusted.type(privateInternalApis.RemoveEventHandler) == 'function'
            then
                -- Stop guarding this exact dynamic lane before asking Cfx to remove it; otherwise
                -- the watchdog would correctly interpret the legitimate rotation as tampering and
                -- resurrect the stale session callback. Retirement changes only the matching
                -- canonical record, never every handler sharing an event name.
                if Trusted.type(privateInternalApis.RetireProtectedEventHandler) ~= 'function'
                    or privateInternalApis.RetireProtectedEventHandler(registration.handler) ~= true
                then
                    reportTamper('wails-private-state-leak', 'event-retire:' .. laneName)
                end
                Trusted.pcall(privateInternalApis.RemoveEventHandler, registration.handler)
            end
            registeredControlLanes[laneName] = nil
        end
    end

    for i = 1, 3 do
        local s2cName = config.s2cLanes[i]
        if not registeredControlLanes[s2cName] then
            local laneIndex = i
            local laneName = s2cName
            local laneSessionId = config.sessionId
            local laneSessionEpoch = config.epoch
            internalRegisterNetEvent(laneName)
            local handlerRegistration = internalAddEventHandler(laneName, function(frameJson)
                -- RegisterNetEvent is callable from the same client context too. Only the reserved
                -- server net id is authoritative; reject and latch local TriggerEvent/Internal
                -- attempts before their attacker-controlled frame reaches the NUI decrypt queue.
                if not isAuthoritativeServerEvent('transport-control:' .. laneName) then
                    return
                end
                if transportSessionId ~= laneSessionId or transportEpoch ~= laneSessionEpoch then
                    return
                end
                if Trusted.type(frameJson) ~= 'string'
                    or #frameJson > Trusted.maxSecureTransportFrameBytes
                then
                    -- This frame originated on the authoritative server lane. Corruption,
                    -- truncation or a server-side oversize regression is not authenticated client
                    -- misconduct; force a fresh session instead of latching a permanent tamper ban.
                    Trusted.ReportClientProtocolFailure('control-frame-invalid')
                    return
                end
                internalSendNUIMessage({
                    type = 'secure_transport_control',
                    browserCapability = transportBrowserCapability,
                    data = { lane = laneIndex, frameJson = frameJson },
                })
            end)
            registeredControlLanes[s2cName] = {
                handler = handlerRegistration,
                sessionId = laneSessionId,
                epoch = laneSessionEpoch,
            }
        end
    end

    transportSessionId = config.sessionId
    transportEpoch = config.epoch
    trustedSessionState.transportSessionId = config.sessionId
    trustedSessionState.transportEpoch = config.epoch
    transportLastFailure = nil
    c2sLaneSet = nextC2sLaneSet
    pendingTransportConfigJson = configJson
    postPendingTransportInit()
    return true
end

-- SendNUIMessage is not a queued delivery mechanism during page startup. The browser therefore
-- calls this only after ui.js's secure-transport block (top of the file, see its own marker
-- comments) installed its message listener; only then do we post the cached bootstrap. A NUI
-- reload repeats the callback and receives the same live session.
local function issueTransportBrowserChallenge(candidate)
    if Trusted.type(sessionToken) ~= 'string'
        or Trusted.type(transportSessionId) ~= 'string'
        or Trusted.type(transportEpoch) ~= 'number'
    then
        return false
    end
    local now = readClientTimer()
    if Trusted.type(transportBrowserChallenge) == 'table' then
        local age = (now - transportBrowserChallenge.issuedAt) % 4294967296
        if age <= 2000 and transportBrowserCandidate ~= candidate then return false end
    end
    transportBrowserChallengeCounter = transportBrowserChallengeCounter + 1
    transportBrowserCandidate = candidate
    local challengeValue = Trusted.string.format(
        '%s:%d:%s:%s:%d',
        transportSessionId,
        transportEpoch,
        sessionToken,
        candidate,
        transportBrowserChallengeCounter
    )
    transportBrowserChallenge = {
        value = challengeValue,
        issuedAt = now,
        attempts = 0,
        sessionId = transportSessionId,
        epoch = transportEpoch,
    }
    internalSendNUIMessage({
        type = 'secure_transport_capability_challenge',
        browserCapability = candidate,
        data = { challenge = challengeValue },
    })
    return true
end

internalRegisterNUICallback('secure_transport_browser_ready', function(data, cb)
    if Trusted.type(data) ~= 'table'
        or Trusted.type(data.browserCapability) ~= 'string'
        or #data.browserCapability ~= 64
        or not Trusted.string.match(data.browserCapability, '^[0-9a-f]+$')
    then
        cb({ success = false, error = 'invalid_browser_capability' })
        return
    end
    if Trusted.type(sessionToken) ~= 'string' or Trusted.type(transportSessionId) ~= 'string' then
        cb({ success = false, error = 'transport_session_pending' })
        return
    end
    -- Do not trust a callback merely because it supplied a well-shaped capability: __cfx_nui
    -- callbacks are local events underneath and an injected chunk can invoke that route too. Prove
    -- the caller owns this resource's actual NUI document by sending a challenge that only
    -- SendNUIMessage delivers to that document; the page must echo it through the confirm callback.
    if not issueTransportBrowserChallenge(data.browserCapability) then
        cb({ success = false, error = 'browser_challenge_pending' })
        return
    end
    cb({ success = true, challengePosted = true })
end)

internalRegisterNUICallback('secure_transport_browser_confirm', function(data, cb)
    local challenge = transportBrowserChallenge
    local challengeAge = Trusted.type(challenge) == 'table'
        and (readClientTimer() - challenge.issuedAt) % 4294967296 or 4294967295
    if Trusted.type(data) ~= 'table' or Trusted.type(challenge) ~= 'table'
        or data.browserCapability ~= transportBrowserCandidate
        or Trusted.type(data.challenge) ~= 'string'
        or data.challenge ~= challenge.value
        or challengeAge > 2000
        or challenge.sessionId ~= transportSessionId
        or challenge.epoch ~= transportEpoch
        or challenge.attempts >= 3
    then
        if Trusted.type(challenge) == 'table' then
            challenge.attempts = challenge.attempts + 1
            if challenge.attempts >= 3 or challengeAge > 2000 then
                transportBrowserCandidate = nil
                transportBrowserChallenge = nil
            end
        end
        cb({ success = false, error = 'invalid_browser_challenge' })
        return
    end
    local previousBrowserCapability = transportBrowserCapability
    transportBrowserCapability = transportBrowserCandidate
    transportBrowserReady = true
    transportBrowserCandidate = nil
    transportBrowserChallenge = nil
    if previousBrowserCapability ~= transportBrowserCapability
        and sessionToken ~= nil
    then
        -- Bind the first proven NUI capability to the server, too. Without that initial nil->value
        -- request the server cannot distinguish the next real CEF reload from first boot and may
        -- hand the fresh document an old AES key/sequence domain. A later capability change asks
        -- the server for one atomic AES+heartbeat rotation.
        if previousBrowserCapability == nil then
            heartbeatBrowserCapability = transportBrowserCapability
        else
            -- Keep old-token heartbeats bound to the old browser generation until the rotated
            -- wails:init commits. This closes the event-order race where the heartbeat could reach
            -- the server before requestInit and look like a generation change under the old key.
            pendingBrowserRotationCapability = transportBrowserCapability
        end
        internalTriggerServerEvent(
            'wails:requestInit',
            clientBootGeneration,
            transportBrowserCapability
        )
        cb({ success = true, initPosted = false, rotationRequested = true })
        return
    end
    local posted = postPendingTransportInit()
    cb({ success = true, initPosted = posted })
end)

internalRegisterNUICallback('secure_transport_packet', function(data, cb)
    if Trusted.type(data) ~= 'table'
        or transportBrowserReady ~= true
        or Trusted.type(transportBrowserCapability) ~= 'string'
        or data.browserCapability ~= transportBrowserCapability
        or data.sessionId ~= transportSessionId
        or Trusted.type(data.eventName) ~= 'string'
        or not c2sLaneSet[data.eventName]
        or Trusted.type(data.frameJson) ~= 'string'
        or #data.frameJson > Trusted.maxSecureTransportFrameBytes
        or (data.delivery ~= 'reliable' and data.delivery ~= 'latent')
    then
        cb({ success = false, error = 'invalid_secure_packet' })
        return
    end
    transportLastFailure = nil
    local sentOk
    if data.delivery == 'latent' then
        -- Cfx's latent carrier is explicitly designed for multi-KiB payloads and internally meters
        -- bytes instead of filling the normal reliable-event queue. The encrypted frame and dynamic
        -- session event name are unchanged; only the Cfx delivery primitive differs.
        sentOk = Trusted.pcall(
            privateInternalApis.TriggerLatentServerEvent,
            data.eventName,
            512 * 1024,
            data.frameJson
        )
    else
        sentOk = Trusted.pcall(internalTriggerServerEvent, data.eventName, data.frameJson)
    end
    if not sentOk then
        cb({ success = false, error = 'network_send_failed' })
        return
    end
    cb({ success = true })
end)

internalRegisterNUICallback('secure_transport_ready', function(data, cb)
    if Trusted.type(data) == 'table'
        and transportBrowserReady == true
        and Trusted.type(transportBrowserCapability) == 'string'
        and data.browserCapability == transportBrowserCapability
        and data.sessionId == transportSessionId
        and data.epoch == transportEpoch
    then
        transportLastFailure = nil
        secureSend('transport_ready', { clientTimer = readClientTimer() }, 'critical')
        cb({ success = true })
        return
    end
    cb({ success = false, error = 'session_mismatch' })
end)

internalRegisterNUICallback('identifier_fingerprint', function(data, cb)
    if Trusted.type(data) ~= 'table'
        or transportBrowserReady ~= true
        or Trusted.type(transportBrowserCapability) ~= 'string'
        or data.browserCapability ~= transportBrowserCapability
        or Trusted.type(data.fingerprint) ~= 'string'
        or not Trusted.string.match(data.fingerprint, '^fid:[0-9a-f][0-9a-f]+$')
        or #data.fingerprint ~= 68
        or Trusted.type(data.storageId) ~= 'string'
        or not Trusted.string.match(data.storageId, '^sid:[0-9a-f][0-9a-f]+$')
        or #data.storageId ~= 68
        or Trusted.type(data.kvpSeed) ~= 'string'
        or not Trusted.string.match(data.kvpSeed, '^sid2:[0-9a-f][0-9a-f]+$')
        or #data.kvpSeed ~= 69
    then
        cb({ success = false, error = 'invalid_identifiers' })
        return
    end

    local kvpKey = '__WAILS_RESOURCE_DEVICE_ID'
    local kvpIdentifier = privateInternalApis.GetResourceKvpString(kvpKey)
    if Trusted.type(kvpIdentifier) ~= 'string'
        or not Trusted.string.match(kvpIdentifier, '^sid2:[0-9a-f][0-9a-f]+$')
        or #kvpIdentifier ~= 69
    then
        kvpIdentifier = data.kvpSeed
        privateInternalApis.SetResourceKvp(kvpKey, kvpIdentifier)
    end

    supplementaryIdentifiers = {
        { type = 'HWID', value = data.fingerprint },
        { type = 'OTHER', value = data.storageId },
        { type = 'OTHER', value = kvpIdentifier },
    }
    cb({ success = true })
end)

internalRegisterNUICallback('secure_transport_status', function(data, cb)
    if Trusted.type(data) == 'table'
        and transportBrowserReady == true
        and Trusted.type(transportBrowserCapability) == 'string'
        and data.browserCapability == transportBrowserCapability
        and data.sessionId == transportSessionId
        and data.epoch == transportEpoch
        and Trusted.type(data.code) == 'string'
    then
        transportLastFailure = Trusted.string.sub(data.code, 1, 64)
        if data.code == 'init_failed'
            or data.code == 'control_failed'
            or data.code == 'control_queue_overflow'
            or data.code == 'send_failed'
            or data.code == 'send_queue_overflow'
        then
            Trusted.ReportClientProtocolFailure(
                transportLastFailure,
                Trusted.type(data.detail) == 'string' and Trusted.string.sub(data.detail, 1, 160) or '',
                data.code == 'init_failed'
            )
        end
    end
    cb({ success = true })
end)

local secureControlHandlers = {}
local setNativeWatchEnabled
local nativeWatchRevision = 0
local nativeWatchExpectedEnabled = false
-- Public mirror of the gate above, read by the gameplay cycle fence, which sits far above this
-- declaration and therefore cannot see the local. Keep the two assigned together; the fence uses
-- it only to decide whether to keep timing clocks at all, never for any enforcement decision.
Trusted.profilingActive = false

-- The staff-controlled native watch is the existing diagnostic mode. Keep profiling dormant for
-- ordinary players and send at most one bounded summary per window through the authenticated
-- live-state dev-log lane; it never affects detection, transport, or enforcement state.
do
    local profileState = {
        windowStartedAt = 0,
        samples = {},
        windowMs = 60000,
        timerWrapMs = 4294967296,
        lanes = {
            'heartbeat', 'heartbeat-config', 'heartbeat-mac', 'heartbeat-send',
            'live-state', 'native-watch',
            -- Gameplay workers were entirely unmeasured: a periodic client stall could be
            -- attributed to any of twelve loops and to the shared cycle machinery, with nothing to
            -- separate them. `gameplay-cycle` is the wait/commit fence overhead every worker pays
            -- whether its detection is switched on or off; the per-worker lanes are the bodies.
            'gameplay-cycle',
            'gameplay:nativeInvariant', 'gameplay:vanity', 'gameplay:legacyLocalGuard',
            'gameplay:executorSampler', 'gameplay:legacyMain',
            'gameplay:aimBot', 'gameplay:luaMenu', 'gameplay:noClipV1V15',
            'gameplay:noClipLegacy', 'gameplay:antiPlayerCrasher', 'gameplay:resourceLiveness',
        },
    }

    local function reset(startedAt)
        profileState.windowStartedAt = startedAt
        profileState.samples = {}
        for _, lane in Trusted.ipairs(profileState.lanes) do
            profileState.samples[lane] = { count = 0, totalMs = 0, maxMs = 0 }
        end
    end

    Trusted.clientProfiler = {
        -- The gameplay cycle sits above nativeWatchExpectedEnabled's declaration and cannot read
        -- it directly. Expose the same gate so those clocks cost nothing while profiling is off.
        active = function() return nativeWatchExpectedEnabled end,
        reset = function()
            reset(0)
        end,
        record = function(lane, startedAt)
            if not nativeWatchExpectedEnabled or startedAt <= 0 then return end
            local endedAt = readClientTimer()
            if endedAt <= 0 then return end
            if profileState.windowStartedAt == 0 then reset(endedAt) end

            local sample = profileState.samples[lane]
            if not sample then return end
            local elapsedMs
            if endedAt >= startedAt then
                elapsedMs = endedAt - startedAt
            else
                elapsedMs = profileState.timerWrapMs - startedAt + endedAt
            end
            if elapsedMs < 0 or elapsedMs > profileState.windowMs then return end

            sample.count = sample.count + 1
            sample.totalMs = sample.totalMs + elapsedMs
            if elapsedMs > sample.maxMs then sample.maxMs = elapsedMs end

            local windowStartedAt = profileState.windowStartedAt
            local windowElapsedMs
            if endedAt >= windowStartedAt then
                windowElapsedMs = endedAt - windowStartedAt
            else
                windowElapsedMs = profileState.timerWrapMs - windowStartedAt + endedAt
            end
            if windowElapsedMs < profileState.windowMs then return end

            local parts = {}
            for _, profileLane in Trusted.ipairs(profileState.lanes) do
                local laneSample = profileState.samples[profileLane]
                local averageMs = laneSample.count > 0
                    and Trusted.math.floor((laneSample.totalMs * 100 / laneSample.count) + 0.5) / 100
                    or 0
                parts[#parts + 1] = profileLane
                    .. '=' .. Trusted.tostring(laneSample.count)
                    .. '/' .. Trusted.tostring(averageMs)
                    .. '/' .. Trusted.tostring(laneSample.maxMs)
            end
            queueLiveStateDevLog('dev', 'client-profile samples/avgMs/maxMs ' .. Trusted.table.concat(parts, ' '))
            reset(endedAt)
        end,
    }
end

internalRegisterNUICallback('secure_transport_control', function(data, cb)
    if Trusted.type(data) ~= 'table'
        or transportBrowserReady ~= true
        or Trusted.type(transportBrowserCapability) ~= 'string'
        or data.browserCapability ~= transportBrowserCapability
        or data.sessionId ~= transportSessionId
        or Trusted.type(data.payload) ~= 'table'
    then
        cb({ success = false, error = 'session_mismatch' })
        return
    end

    local handler = secureControlHandlers[data.messageType]
    if Trusted.type(handler) ~= 'function' then
        cb({ success = false, error = 'unknown_control_message' })
        return
    end

    local callOk, accepted, controlError = Trusted.pcall(handler, data.payload, data.lane)
    if not callOk or accepted ~= true then
        cb({ success = false, error = controlError or 'control_handler_failed' })
        return
    end
    cb({ success = true })
end)

-- ----------------------------------------------------------------------------
-- Client liveness heartbeat (user-authored originally, redesigned 2026-07-24 — kept as its own
-- distinct mechanism, separate from the encrypted AES-GCM detection/evidence/webrtc carriers
-- above). History:
--   1. Key was a hardcoded string baked into the client - replaced with a real per-session key
--      generated server-side by Node's CSPRNG.
--   2. Plaintext was tostring(a function reference) - meaningless, the server never actually
--      checked it. Replaced with a strictly-increasing counter the server tracks per player, so a
--      captured packet can't be replayed later.
--   3. The original's own internal self-checks (comparing key/nonce/counter against hardcoded
--      values, plus a `richtig1..richtig8`/SetTimeout self-heal loop comparing this function and
--      its inner helpers against backup references) were never ported: in that project's presumed
--      multi-file layout a bare global could plausibly be reassigned by something else running in
--      the same environment. Here every one of these is a genuine Lua `local` inside this single
--      fused chunk - not reachable or reassignable from any other code at all, hook or not - and
--      the always-running watchdog thread just above already restores/reports tampering with the
--      bare globals (string/table/math/TriggerServerEvent/etc.) this function's helpers read from,
--      within NATIVE_SLOT_GUARD_INTERVAL_MS (2s). A second, narrower self-check here would just be
--      dead code checking a condition that can't occur in this architecture.
--   4. Redesigned 2026-07-24 (perf + correctness follow-up to the ChaCha20-Poly1305 version this
--      replaced): the counter has no confidentiality requirement, only authenticity, so encrypting
--      it with a hand-rolled ARX cipher was solving a problem this heartbeat never had - and was
--      the sole source of every bug this mechanism ever had (see git history / project memory).
--      Now authenticate-only: Poly1305 tags the plaintext counter directly, keyed by a genuinely
--      random one-time key the server pre-generates and hands out ahead of use (real CSPRNG
--      output, never derived from anything, so there is no key-schedule/cipher to get subtly
--      wrong). Both sides index into their local copy of the key batch by
--      (counter - batch start), not by consumption order, so one ordinary lost heartbeat packet
--      can never desync the two sides - see server.lua's mirrored comment. No nonce is needed
--      anymore either: uniqueness comes from each key being used exactly once, not from a per-
--      message nonce.
-- ----------------------------------------------------------------------------

-- Lowered from 5000ms (2026-07-24, same day as the Poly1305 redesign above): a tick is now a
-- single cheap Poly1305 call instead of two ChaCha20 block computations, so there is no longer a
-- performance reason to keep this slow - a stopped/hooked client is now detected roughly 2.5x
-- faster. See server.lua's CLIENT_HEARTBEAT_MISS_THRESHOLD_MS/CLIENT_HEARTBEAT_CHECK_INTERVAL_MS
-- and ingress.js's HEARTBEAT_KEY_*_BATCH_SIZE, which are all scaled together with this value.
local HEARTBEAT_SEND_INTERVAL_MS = 2000
-- The server pushes a refill directly over an authoritative server->client net event once the
-- authenticated heartbeat reaches the low-water mark. Heartbeat keys never travel through the NUI
-- AES/WebCrypto channel: that page is intentionally treated as a presentation/transport layer,
-- not as a place where one-time heartbeat secrets may be exposed.
local HEARTBEAT_KEY_REFILL_EVENT = 'wails:heartbeat:key-refill'
local HEARTBEAT_READY_EVENT = 'wails:heartbeat:ready'
local AUTHORITATIVE_CLIENT_EVENTS = {
    detectionReportAck = 'wails:detection-report:ack',
    detectionConfigUpdate = 'wails:detection-config:update',
    gameplayProofUpdate = 'wails:gameplay-proof:update',
    nativeWatchUpdate = 'wails:native-watch:update',
    actionGrantUpdate = 'wails:action-grant:update',
    spoofedBulletCheck = 'wails:spoofed-bullet:check',
    installedWeaponUpdate = 'wails:installed-weapon:update',
    resourceCatalogUpdate = 'wails:resource-catalog:update',
}
local REQUIRED_HEARTBEAT_SUCCESSES = 3
local heartbeatKeyBatch = {} -- [i] = raw 32-byte one-time key; index (counter - heartbeatBatchStartCounter)
local heartbeatBatchStartCounter = 0
local heartbeatSessionFingerprint = nil -- first key ever seen this session; nil until wails:init's first real batch
local heartbeatCounter = 0
local heartbeatThreadStarted = false

-- One wails:init and one key refill each decode a batch of 320 hex-encoded 32-byte keys, which is
-- 10240 bytes, and the per-byte shape below cost two library calls plus a table append for each of
-- them - roughly 150k virtualized operations inside a single frame, twice per session and then
-- every ~10 minutes. That is a hitch, not a cost.
--
-- string.gsub accepts a table as the replacement, so a 1024-entry pair map (all four case
-- combinations of every byte, built once) turns the whole 64-character key into ONE C call with no
-- Lua loop at all. Measured 4.7x in fengari (scripts/test-heartbeat-crypto.mjs); under Luraph the
-- gap is larger, because what disappears is precisely the virtualized loop while gsub stays native.
--
-- The validation is equivalent, not merely similar. gsub's matches are non-overlapping and
-- left-to-right, so getting exactly #hex/2 matches of two characters each from a string of length
-- #hex requires them to tile it without gaps - which is exactly the aligned pairs the old loop
-- stepped through. Any non-hex character anywhere makes the count fall short and returns nil, and a
-- half-decodable batch is still rejected whole.
--
-- LPH_NO_VIRTUALIZE on the same criterion as poly1305 below: no secret and no detection semantics
-- live in this code. It is hex decoding; the secret is the key material it carries, which a process
-- with full control can read either way.
local hexToBytes = (function()
    local hexPairToByte = {}
    local hexDigits = '0123456789abcdef0123456789ABCDEF'
    for high = 1, 32 do
        for low = 1, 32 do
            hexPairToByte[
                Trusted.string.sub(hexDigits, high, high) .. Trusted.string.sub(hexDigits, low, low)
            ] = Trusted.string.char(((high - 1) % 16) * 16 + ((low - 1) % 16))
        end
    end
    return LPH_NO_VIRTUALIZE(function(hex)
        if Trusted.type(hex) ~= 'string' or #hex == 0 or #hex % 2 ~= 0 then return nil end
        local decoded, replaced = Trusted.string.gsub(hex, '%x%x', hexPairToByte)
        if replaced ~= #hex / 2 or #decoded ~= replaced then return nil end
        return decoded
    end)
end)()

-- The encoding direction of the hexToBytes rewrite above, and the same reasoning: a Lua loop over
-- a string is the shape that virtualizes worst, so it becomes one gsub through a 256-entry table
-- and no Lua loop at all. `.` matches every byte including NUL, which a raw Poly1305 tag routinely
-- contains, and the replacement count is checked so a partial pass can never return a short string.
local bytesToHex = (function()
    local byteToHexPair = {}
    for byteValue = 0, 255 do
        byteToHexPair[Trusted.string.char(byteValue)] =
            Trusted.string.format('%02x', byteValue)
    end
    return LPH_JIT_MAX(function(value)
        if Trusted.type(value) ~= 'string' then return nil end
        local encoded, replaced = Trusted.string.gsub(value, '.', byteToHexPair)
        if replaced ~= #value or #encoded ~= replaced * 2 then return nil end
        return encoded
    end)
end)()

-- Decodes and validates a JSON array of hex-encoded 32-byte keys (from wails:init or the
-- authoritative server heartbeat-refill event) - nil (not a partial array) on any malformed entry, matching
-- server.lua's decodeHeartbeatKeyBatchJson: a batch that's half-decodable is not safely usable.
local function decodeHeartbeatKeyBatch(keys)
    if Trusted.type(keys) ~= 'table' or #keys == 0 then return nil end
    local decoded = {}
    for i = 1, #keys do
        local raw = hexToBytes(keys[i])
        if not raw or #raw ~= 32 then return nil end
        decoded[i] = raw
    end
    return decoded
end

-- ----------------------------------------------------------------------------
-- Poly1305 authentication tag (RFC 8439 §2.5), the ONLY crypto primitive this heartbeat uses since
-- the 2026-07-24 redesign (see header comment above - a ChaCha20 keystream previously sat on top
-- of this to encrypt the counter, removed entirely since the counter has no confidentiality
-- requirement). Uses 13-bit limbs (10 limbs = 130 bits) rather than the usual 26-bit/5-limb
-- reference layout: the standard layout's intermediate multiply-accumulate sums need ~56 bits of
-- precision, which plain Lua numbers cannot represent exactly (53-bit mantissa) - 13-bit limbs keep
-- every intermediate comfortably under 40 bits. Verified byte-for-byte against Node's native
-- chacha20-poly1305 (real OpenSSL, not a self-consistency check) and against the RFC 8439 §2.5.2
-- published test vector - see scripts/test-heartbeat-crypto.mjs.
-- ----------------------------------------------------------------------------
-- Keep ten 13-bit float limbs: Lua 5.4 supports wider integers, but the repository's Fengari
-- oracle does not. Every partial product and folded sum stays below 2^40, exactly representable
-- in both runtimes. Tests compare the resulting tags and block products with a BigInt RFC oracle.
local POLY_LIMB_BITS = 13
local POLY_LIMB_SIZE = 2 ^ POLY_LIMB_BITS
local POLY_NUM_LIMBS = 10
-- 2^130 - 5 in 13-bit limbs (all-ones limbs except the lowest, which is 5 less).
local POLY_P_LIMBS = {
    POLY_LIMB_SIZE - 5, POLY_LIMB_SIZE - 1, POLY_LIMB_SIZE - 1, POLY_LIMB_SIZE - 1, POLY_LIMB_SIZE - 1,
    POLY_LIMB_SIZE - 1, POLY_LIMB_SIZE - 1, POLY_LIMB_SIZE - 1, POLY_LIMB_SIZE - 1, POLY_LIMB_SIZE - 1,
}

-- Packs up to 17 bytes (LE), optionally with one extra "1" bit appended right after the data (the
-- per-block padding RFC 8439 §2.5.1 requires), into POLY_NUM_LIMBS limbs, LSB-first. Never holds
-- more than ~20 bits in the rolling buffer at once.
-- The Poly1305 block below is LPH_NO_VIRTUALIZE for the same measured reason as
-- detectionConfigFingerprint. Once the fingerprint came out of the VM, the MAC became the
-- heartbeat's remaining cost: 2.236ms of a 3.056ms heartbeat, emulating 130-bit arithmetic in Lua
-- limbs where every partial product was a VM dispatch.
--
-- Same criterion, and it holds here too: this is RFC 8439, a published standard. All of its
-- security is in the one-time key, which arrives from the server per counter and lives in a table,
-- not in this code. Un-virtualizing reveals an algorithm anyone can read in the RFC and no key.
-- What stays virtualized is everything that decides something: the heartbeat's tamper witnesses,
-- the enforcement paths and the detection bodies.
-- Writes into a caller-owned limbs table and reads the block straight out of `data` between
-- `first` and `last`. Two allocations per 16-byte block are gone with it: the closure this used to
-- declare and call once per byte, and the substring poly1305Mac used to cut for every block.
-- Mirrors the server's polyBytesToLimbs exactly; the two must keep producing identical tags.
--
-- The arithmetic is byte-identical to the closure form - the pad bit is the same `push(1, 1)`
-- written out, and the same trailing partial limb is flushed afterwards.
local polyBytesToLimbs = LPH_NO_VIRTUALIZE(function(limbs, data, first, last, addPadBit)
    local floor, byte = Trusted.math.floor, Trusted.string.byte
    local limbSize, limbBits, numLimbs = POLY_LIMB_SIZE, POLY_LIMB_BITS, POLY_NUM_LIMBS
    for i = 1, numLimbs do limbs[i] = 0 end
    local bitBuffer, bitCount, limbIndex = 0, 0, 1
    for i = first, last do
        bitBuffer = bitBuffer + byte(data, i) * (2 ^ bitCount)
        bitCount = bitCount + 8
        while bitCount >= limbBits and limbIndex <= numLimbs do
            limbs[limbIndex] = bitBuffer % limbSize
            bitBuffer = floor(bitBuffer / limbSize)
            bitCount = bitCount - limbBits
            limbIndex = limbIndex + 1
        end
    end
    if addPadBit then
        bitBuffer = bitBuffer + (2 ^ bitCount)
        bitCount = bitCount + 1
        while bitCount >= limbBits and limbIndex <= numLimbs do
            limbs[limbIndex] = bitBuffer % limbSize
            bitBuffer = floor(bitBuffer / limbSize)
            bitCount = bitCount - limbBits
            limbIndex = limbIndex + 1
        end
    end
    if bitCount > 0 and limbIndex <= numLimbs then
        limbs[limbIndex] = bitBuffer % limbSize
    end
    return limbs
end)

-- Inverse of polyBytesToLimbs, fixed at 16 output bytes - only used after the accumulator has
-- already been reduced to fit in 128 bits.
-- Pack all numeric bytes in one call instead of concatenating sixteen strings.
local polyLimbsToBytes16 = LPH_NO_VIRTUALIZE(function(limbs)
    local bytes = {}
    local bitBuffer, bitCount, byteIndex = 0, 0, 1
    for i = 1, POLY_NUM_LIMBS do
        bitBuffer = bitBuffer + limbs[i] * (2 ^ bitCount)
        bitCount = bitCount + POLY_LIMB_BITS
        while bitCount >= 8 and byteIndex <= 16 do
            bytes[byteIndex] = bitBuffer % 256
            bitBuffer = Trusted.math.floor(bitBuffer / 256)
            bitCount = bitCount - 8
            byteIndex = byteIndex + 1
        end
    end
    while byteIndex <= 16 do
        bytes[byteIndex] = 0
        byteIndex = byteIndex + 1
    end
    return Trusted.string.char(
        bytes[1], bytes[2], bytes[3], bytes[4], bytes[5], bytes[6], bytes[7], bytes[8],
        bytes[9], bytes[10], bytes[11], bytes[12], bytes[13], bytes[14], bytes[15], bytes[16]
    )
end)

-- RFC 8439 §2.5.1 clamp, applied directly to the raw r bytes before limb-splitting.
-- Same clamp, two C calls instead of thirty-four: one multi-return string.byte in, one
-- sixteen-argument string.char out. The masked positions and their masks are unchanged.
local polyClampR = LPH_NO_VIRTUALIZE(function(rBytes)
    local b1, b2, b3, b4, b5, b6, b7, b8, b9, b10, b11, b12, b13, b14, b15, b16 =
        Trusted.string.byte(rBytes, 1, 16)
    b4 = b4 % 16
    b8 = b8 % 16
    b12 = b12 % 16
    b16 = b16 % 16
    b5 = b5 - (b5 % 4)
    b9 = b9 - (b9 % 4)
    b13 = b13 - (b13 % 4)
    return Trusted.string.char(
        b1, b2, b3, b4, b5, b6, b7, b8, b9, b10, b11, b12, b13, b14, b15, b16
    )
end)

-- h = (h + block) * r mod (2^130 - 5), all in 13-bit limbs. Every intermediate product/sum here
-- stays comfortably under 2^40 - see the header comment above for why that matters in plain Lua.
-- `d` and `out` are supplied by the caller and reused within one MAC. Fold the 100 products
-- directly into ten accumulators instead of zeroing, accumulating and folding nineteen table
-- slots. The carry chain is unchanged; no scratch state is shared between MAC calls.
local polyBlock = LPH_NO_VIRTUALIZE(function(h, blockLimbs, d, out,
                                             r1, r2, r3, r4, r5, r6, r7, r8, r9, r10)
    local floor = Trusted.math.floor
    local limbSize, numLimbs = POLY_LIMB_SIZE, POLY_NUM_LIMBS
    for i = 1, numLimbs do h[i] = h[i] + blockLimbs[i] end

    local h1, h2, h3, h4, h5 = h[1], h[2], h[3], h[4], h[5]
    local h6, h7, h8, h9, h10 = h[6], h[7], h[8], h[9], h[10]
    local s2, s3, s4, s5 = r2 * 5, r3 * 5, r4 * 5, r5 * 5
    local s6, s7, s8, s9, s10 = r6 * 5, r7 * 5, r8 * 5, r9 * 5, r10 * 5
    -- Fold terms above bit 129 as they are multiplied: 2^130 = 5 modulo p.
    -- All sums stay below 2^40, exactly representable with the existing 13-bit float limbs.
    d[0] = h1*r1  + h2*s10 + h3*s9  + h4*s8  + h5*s7  + h6*s6  + h7*s5  + h8*s4  + h9*s3  + h10*s2
    d[1] = h1*r2  + h2*r1  + h3*s10 + h4*s9  + h5*s8  + h6*s7  + h7*s6  + h8*s5  + h9*s4  + h10*s3
    d[2] = h1*r3  + h2*r2  + h3*r1  + h4*s10 + h5*s9  + h6*s8  + h7*s7  + h8*s6  + h9*s5  + h10*s4
    d[3] = h1*r4  + h2*r3  + h3*r2  + h4*r1  + h5*s10 + h6*s9  + h7*s8  + h8*s7  + h9*s6  + h10*s5
    d[4] = h1*r5  + h2*r4  + h3*r3  + h4*r2  + h5*r1  + h6*s10 + h7*s9  + h8*s8  + h9*s7  + h10*s6
    d[5] = h1*r6  + h2*r5  + h3*r4  + h4*r3  + h5*r2  + h6*r1  + h7*s10 + h8*s9  + h9*s8  + h10*s7
    d[6] = h1*r7  + h2*r6  + h3*r5  + h4*r4  + h5*r3  + h6*r2  + h7*r1  + h8*s10 + h9*s9  + h10*s8
    d[7] = h1*r8  + h2*r7  + h3*r6  + h4*r5  + h5*r4  + h6*r3  + h7*r2  + h8*r1  + h9*s10 + h10*s9
    d[8] = h1*r9  + h2*r8  + h3*r7  + h4*r6  + h5*r5  + h6*r4  + h7*r3  + h8*r2  + h9*r1  + h10*s10
    d[9] = h1*r10 + h2*r9  + h3*r8  + h4*r7  + h5*r6  + h6*r5  + h7*r4  + h8*r3  + h9*r2  + h10*r1

    local carry = 0
    for i = 0, numLimbs - 1 do
        local v = d[i] + carry
        out[i + 1] = v % limbSize
        carry = floor(v / limbSize)
    end
    while carry > 0 do
        local v = out[1] + carry * 5
        out[1] = v % limbSize
        carry = floor(v / limbSize)
        local idx = 2
        while carry > 0 and idx <= numLimbs do
            local v2 = out[idx] + carry
            out[idx] = v2 % limbSize
            carry = floor(v2 / limbSize)
            idx = idx + 1
        end
    end
    return out
end)

local polyLimbsGE = LPH_NO_VIRTUALIZE(function(a, b)
    for i = POLY_NUM_LIMBS, 1, -1 do
        if a[i] > b[i] then return true end
        if a[i] < b[i] then return false end
    end
    return true
end)

local polyLimbsSub = LPH_NO_VIRTUALIZE(function(a, b)
    local out = {}
    local borrow = 0
    for i = 1, POLY_NUM_LIMBS do
        local v = a[i] - b[i] - borrow
        if v < 0 then v = v + POLY_LIMB_SIZE; borrow = 1 else borrow = 0 end
        out[i] = v
    end
    return out
end)

local poly1305Mac = LPH_NO_VIRTUALIZE(function(msg, otk)
    local floor, byte, char = Trusted.math.floor, Trusted.string.byte, Trusted.string.char
    -- Scratch owned by this call and reused across every block below. Per-call rather than shared
    -- upvalues on purpose: it measured the same either way, and a crypto primitive that keeps no
    -- state between calls cannot be made to leak one call's intermediates into the next.
    local rLimbs, blockLimbs = {}, {}
    local scratchD, scratchOut = {}, {}
    polyBytesToLimbs(rLimbs, polyClampR(Trusted.string.sub(otk, 1, 16)), 1, 16, false)
    local r1, r2, r3, r4, r5 = rLimbs[1], rLimbs[2], rLimbs[3], rLimbs[4], rLimbs[5]
    local r6, r7, r8, r9, r10 = rLimbs[6], rLimbs[7], rLimbs[8], rLimbs[9], rLimbs[10]
    local s = Trusted.string.sub(otk, 17, 32)

    local h = {}
    for i = 1, POLY_NUM_LIMBS do h[i] = 0 end

    -- Blocks are addressed by offset instead of being cut out of msg, so a 450-byte heartbeat no
    -- longer allocates twenty-nine substrings on its way through the accumulator.
    local pos, n = 1, #msg
    while pos <= n do
        local last = pos + Trusted.math.min(16, n - pos + 1) - 1
        polyBytesToLimbs(blockLimbs, msg, pos, last, true)
        -- The next block overwrites every limb in the previous accumulator's buffer.
        h, scratchOut = polyBlock(h, blockLimbs, scratchD, scratchOut,
            r1, r2, r3, r4, r5, r6, r7, r8, r9, r10), h
        pos = last + 1
    end

    if polyLimbsGE(h, POLY_P_LIMBS) then h = polyLimbsSub(h, POLY_P_LIMBS) end
    h[POLY_NUM_LIMBS] = h[POLY_NUM_LIMBS] % 2048 -- keep only the low 11 bits of the top limb -> h mod 2^128

    local hBytes = polyLimbsToBytes16(h)
    -- Same little-endian add of s with the same carry chain, written out so the tail costs two C
    -- calls instead of sixteen string.chars plus a concat.
    local h1, h2, h3, h4, h5, h6, h7, h8, h9, h10, h11, h12, h13, h14, h15, h16 =
        byte(hBytes, 1, 16)
    local s1, s2, s3, s4, s5, s6, s7, s8, s9, s10, s11, s12, s13, s14, s15, s16 =
        byte(s, 1, 16)
    local sum, carry
    sum = h1 + s1;           local m1 = sum % 256;  carry = floor(sum / 256)
    sum = h2 + s2 + carry;   local m2 = sum % 256;  carry = floor(sum / 256)
    sum = h3 + s3 + carry;   local m3 = sum % 256;  carry = floor(sum / 256)
    sum = h4 + s4 + carry;   local m4 = sum % 256;  carry = floor(sum / 256)
    sum = h5 + s5 + carry;   local m5 = sum % 256;  carry = floor(sum / 256)
    sum = h6 + s6 + carry;   local m6 = sum % 256;  carry = floor(sum / 256)
    sum = h7 + s7 + carry;   local m7 = sum % 256;  carry = floor(sum / 256)
    sum = h8 + s8 + carry;   local m8 = sum % 256;  carry = floor(sum / 256)
    sum = h9 + s9 + carry;   local m9 = sum % 256;  carry = floor(sum / 256)
    sum = h10 + s10 + carry; local m10 = sum % 256; carry = floor(sum / 256)
    sum = h11 + s11 + carry; local m11 = sum % 256; carry = floor(sum / 256)
    sum = h12 + s12 + carry; local m12 = sum % 256; carry = floor(sum / 256)
    sum = h13 + s13 + carry; local m13 = sum % 256; carry = floor(sum / 256)
    sum = h14 + s14 + carry; local m14 = sum % 256; carry = floor(sum / 256)
    sum = h15 + s15 + carry; local m15 = sum % 256; carry = floor(sum / 256)
    sum = h16 + s16 + carry; local m16 = sum % 256
    return char(m1, m2, m3, m4, m5, m6, m7, m8, m9, m10, m11, m12, m13, m14, m15, m16)
end)

-- zumserver: the trusted captured TriggerServerEvent reference, not the bare global - same
-- reasoning as flushTamperReport above, a same-environment wrapper/no-op on the bare global must
-- not be able to silently eat heartbeat traffic.
local zumserver = trustedTriggerServerEvent

local function ensureHeartbeatThreadStarted()
    if heartbeatThreadStarted then return end
    heartbeatThreadStarted = true
    threadRuntime.create(function()
        while true do
            -- Trusted.threadPrint('heartbeat') -- DEBUG-THREADPRINT
            if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin('heartbeat') end -- DEBUG-PROFILERSCOPE
            local profileStartedAt = nativeWatchExpectedEnabled and readClientTimer() or 0
            local heartbeatContextOk = clearCurrentDebugHook('heartbeat')
                and verifySecurityCoroutineContext('heartbeat')
            local nextCounter = heartbeatCounter + 1
            local keyIndex = nextCounter - heartbeatBatchStartCounter
            local key = heartbeatKeyBatch[keyIndex]
            if key then
                heartbeatCounter = nextCounter
                if heartbeatContextOk then
                    securityThreadPulses.heartbeat = securityThreadPulses.heartbeat + 1
                end
                -- Second, independent channel for the same latched tamper signal flushTamperReport
                -- already sends every NATIVE_SLOT_GUARD_INTERVAL_MS over the static
                -- wails:nativeTampered event: if that specific static event were ever the one thing
                -- a same-environment hook managed to intercept, this Poly1305-authenticated
                -- heartbeat - different key(s), different event, different carrier entirely -
                -- still gets the same tamper signal through. It sends both the count and the first
                -- exact finding: count preserves escalation context; the reason makes a heartbeat-
                -- first ban diagnosable even when the static aggregate event loses the race.
                local tamperCount = #latchedTamperFindings
                local configProfileStartedAt = nativeWatchExpectedEnabled and readClientTimer() or 0
                if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin('heartbeat:config') end -- DEBUG-PROFILERSCOPE
                local configFingerprint = detectionConfigFingerprint(
                    detectionConfig,
                    trustedSessionState.legacyDetectionPolicy
                )
                local pulseReaderA = Trusted.rawget(privateInternalApis, 'GameplayThreadPulseReader')
                local pulseReaderB = Trusted.rawget(
                    trustedDebugReferenceBaseline,
                    'gameplayThreadPulseReader'
                )
                local pulseReaderC = Trusted.rawget(nativeSnapshot, '__wailsGameplayThreadPulseReader')
                local pulseReader = nil
                if pulseReaderA == pulseReaderB or pulseReaderA == pulseReaderC then
                    pulseReader = pulseReaderA
                elseif pulseReaderB == pulseReaderC then
                    pulseReader = pulseReaderB
                end
                local gameplayThreadPulse = 0
                if Trusted.type(pulseReader) ~= 'function' then
                    reportTamper('wails-private-state-leak', 'gameplay-pulse-reader-majority')
                else
                    if pulseReaderA ~= pulseReader or pulseReaderB ~= pulseReader
                        or pulseReaderC ~= pulseReader
                    then
                        Trusted.rawset(privateInternalApis, 'GameplayThreadPulseReader', pulseReader)
                        Trusted.rawset(
                            trustedDebugReferenceBaseline,
                            'gameplayThreadPulseReader',
                            pulseReader
                        )
                        Trusted.rawset(nativeSnapshot, '__wailsGameplayThreadPulseReader', pulseReader)
                        reportTamper('wails-private-state-leak', 'gameplay-pulse-reader-mirror')
                    end
                    local pulseOk, pulseValue, pulseIntact = Trusted.pcall(pulseReader)
                    if not pulseOk or Trusted.type(pulseValue) ~= 'number'
                        or pulseValue ~= Trusted.math.floor(pulseValue) or pulseValue < 0
                    then
                        reportTamper('wails-private-state-leak', 'gameplay-pulse-reader-value')
                    else
                        gameplayThreadPulse = pulseValue
                        if pulseIntact ~= true then
                            reportTamper('wails-private-state-leak', 'gameplay-pulse-mirror')
                        end
                    end
                end
                if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end -- DEBUG-PROFILERSCOPE (heartbeat:config)
                if nativeWatchExpectedEnabled then Trusted.clientProfiler.record('heartbeat-config', configProfileStartedAt) end
                local plaintext = 'v9|' .. Trusted.table.concat({
                    sessionToken,
                    transportSessionId,
                    Trusted.tostring(transportEpoch),
                    clientBootGeneration,
                    heartbeatBrowserCapability or '-',
                    Trusted.tostring(heartbeatCounter),
                    Trusted.tostring(tamperCount),
                    heartbeatTamperReason(),
                    heartbeatDetectionReportWitness(),
                    Trusted.tostring(liveStateCounter),
                    clientFullyInitialized and '1' or '0',
                    Trusted.tostring(detectionConfigRevision),
                    configFingerprint,
                    Trusted.tostring(gameplayProofRevision),
                    gameplayProofEnabled and '1' or '0',
                    Trusted.tostring(nativeWatchRevision),
                    nativeWatchExpectedEnabled and '1' or '0',
                    Trusted.tostring(securityThreadPulses.nativeWatch),
                    Trusted.tostring(securityThreadPulses.heartbeat),
                    Trusted.tostring(securityThreadPulses.chunkEnvironment),
                    Trusted.tostring(securityThreadPulses.globalWatchdog),
                    Trusted.tostring(securityThreadPulses.nativeExecWatchdog),
                    Trusted.tostring(securityThreadPulses.nativeCrossCheck),
                    Trusted.tostring(gameplayThreadPulse),
                    Trusted.tostring(securityThreadPulses.gameplayDecision),
                    -- Dev mode is server-owned state the client only mirrors. Carrying it inside
                    -- the MAC'd payload makes the local copy provable: the server knows what it
                    -- sent, so a client claiming anything else has had the local overwritten.
                    clientDevMode and '1' or '0',
                }, '|')
                -- Keep the Cfx/msgpack boundary text-only. A raw Poly1305 tag routinely contains
                -- NUL bytes; strict lowercase hex removes the malformed-buffer class without
                -- changing the authenticated value.
                local macProfileStartedAt = nativeWatchExpectedEnabled and readClientTimer() or 0
                if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin('heartbeat:mac') end -- DEBUG-PROFILERSCOPE
                local tag = bytesToHex(poly1305Mac(plaintext, key))
                if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end -- DEBUG-PROFILERSCOPE (heartbeat:mac)
                if nativeWatchExpectedEnabled then Trusted.clientProfiler.record('heartbeat-mac', macProfileStartedAt) end
                local sendProfileStartedAt = nativeWatchExpectedEnabled and readClientTimer() or 0
                if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin('heartbeat:send') end -- DEBUG-PROFILERSCOPE
                Trusted.pcall(zumserver, 'machmaldieseseinedingoderso', plaintext, tag)
                if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end -- DEBUG-PROFILERSCOPE (heartbeat:send)
                if nativeWatchExpectedEnabled then Trusted.clientProfiler.record('heartbeat-send', sendProfileStartedAt) end

                -- Used one-time keys can never authenticate a future counter or a replay. Compact
                -- in bounded chunks so multi-day sessions do not retain tens of thousands of dead
                -- 32-byte strings; startCounter preserves the global counter-to-key mapping.
                if keyIndex >= 256 then
                    local remainingKeys = {}
                    for i = keyIndex + 1, #heartbeatKeyBatch do
                        remainingKeys[#remainingKeys + 1] = heartbeatKeyBatch[i]
                    end
                    heartbeatKeyBatch = remainingKeys
                    heartbeatBatchStartCounter = heartbeatCounter
                end
            end
            -- If key is nil (batch exhausted and a refill hasn't landed yet), this tick is simply
            -- skipped - heartbeatCounter is NOT advanced, so the next successful send just needs to
            -- be greater than the last one the server accepted, same as it always has. A gap here
            -- reads as a slightly longer heartbeat interval, not a replay/desync - see
            -- HEARTBEAT_FIRST_MISS_GRACE_MS/the miss-check thread in server.lua for what happens if
            -- this genuinely never recovers.
            if nativeWatchExpectedEnabled then Trusted.clientProfiler.record('heartbeat', profileStartedAt) end
            Trusted.lastHeartbeatCompletedAt = readClientTimer()
            if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end -- DEBUG-PROFILERSCOPE
            Trusted.Citizen.Wait(HEARTBEAT_SEND_INTERVAL_MS)
        end
    end)
end

-- Register the fixed heartbeat coroutine before the end-of-chunk CreateThread seal. It remains
-- dormant while no authenticated key batch exists, and ensureHeartbeatThreadStarted() therefore
-- becomes an idempotent readiness signal instead of a post-boot thread-creation capability.
ensureHeartbeatThreadStarted()

-- Key refills deliberately bypass the NUI/AES control route. That page receives plaintext control
-- payloads after WebCrypto decryption, so placing one-time heartbeat keys there would let a local
-- NUI/executor path harvest fresh keys and forge an arbitrary higher counter. The reserved source
-- check below accepts only the actual server net-event sender (65535).
internalRegisterNetEvent(HEARTBEAT_KEY_REFILL_EVENT)
internalAddEventHandler(HEARTBEAT_KEY_REFILL_EVENT, function(token, firstCounter, refillJson)
    if not isAuthoritativeServerEvent('heartbeat-key-refill') then return end
    if token ~= sessionToken then return end
    if Trusted.type(firstCounter) ~= 'number'
        or firstCounter ~= Trusted.math.floor(firstCounter)
        or firstCounter < 1
    then
        Trusted.ReportClientProtocolFailure('invalid-heartbeat-refill-offset')
        return
    end
    local expectedFirstCounter = heartbeatBatchStartCounter + #heartbeatKeyBatch + 1
    if firstCounter < expectedFirstCounter then return end -- idempotent delayed duplicate
    if firstCounter ~= expectedFirstCounter then
        Trusted.ReportClientProtocolFailure('gapped-heartbeat-refill')
        return
    end
    local decodeOk, hexKeys = Trusted.pcall(Trusted.json.decode, refillJson)
    local decodedKeys = (decodeOk and Trusted.type(hexKeys) == 'table') and decodeHeartbeatKeyBatch(hexKeys) or nil
    if not decodedKeys then
        Trusted.ReportClientProtocolFailure('invalid-heartbeat-refill')
        return
    end
    for i = 1, #decodedKeys do
        heartbeatKeyBatch[#heartbeatKeyBatch + 1] = decodedKeys[i]
    end
end)

-- Gameplay detections remain disabled until the server has accepted three authenticated
-- heartbeats for this session. The reserved source check prevents a same-context TriggerEvent
-- from faking the ready state; Anti-Tamper infrastructure itself never uses IsEnabled.
internalRegisterNetEvent(HEARTBEAT_READY_EVENT)
internalAddEventHandler(HEARTBEAT_READY_EVENT, function(token, successCount)
    if not isAuthoritativeServerEvent('heartbeat-ready') then return end
    if token ~= sessionToken then return end
    if Trusted.type(successCount) ~= 'number'
        or successCount < REQUIRED_HEARTBEAT_SUCCESSES
        or successCount ~= Trusted.math.floor(successCount)
    then
        Trusted.ReportClientProtocolFailure('invalid-heartbeat-ready')
        return
    end
    clientFullyInitialized = true
    trustedClientFullyInitialized = true
    local preReadyPending, preReadyReason, preReadyIntact = takePreReadyMandatoryReport()
    if preReadyIntact ~= true then
        reportTamper('wails-private-state-leak', 'pre-ready-mandatory-report')
    elseif preReadyPending and Trusted.type(trustedBanPlayer) == 'function' then
        trustedBanPlayer('AntiTriggerClientEvent', preReadyReason)
    end
end)

internalRegisterNetEvent(AUTHORITATIVE_CLIENT_EVENTS.detectionReportAck)
internalAddEventHandler(AUTHORITATIVE_CLIENT_EVENTS.detectionReportAck, function(token, reportId)
    if not isAuthoritativeServerEvent('detection-report-ack') or token ~= sessionToken then return end
    -- Delayed duplicate ACKs are harmless. Only the exact still-pending report may release the
    -- one-shot; an arbitrary report id must never unlock it.
    if clearPendingDetectionReport(token, reportId) then
        local reportPending = #pendingDetectionReports > 0
        detectionReportAlreadySent = reportPending
        trustedDetectionReportAlreadySent = reportPending
    end
end)

internalRegisterNetEvent(AUTHORITATIVE_CLIENT_EVENTS.detectionConfigUpdate)
internalAddEventHandler(AUTHORITATIVE_CLIENT_EVENTS.detectionConfigUpdate, function(
    token,
    revision,
    configuration,
    legacyPolicy,
    devMode
)
    if not isAuthoritativeServerEvent('detection-config-update') or token ~= sessionToken then return end
    if not isValidPolicyRevision(revision) then
        Trusted.ReportClientProtocolFailure('invalid-detection-config-revision')
        return
    end
    if revision < detectionConfigRevision then return end -- delayed duplicate from an older snapshot
    local cleanConfig = sanitizeDetectionConfig(configuration)
    local cleanLegacyPolicy = Trusted.sanitizeLegacyDetectionPolicy(legacyPolicy)
    if not cleanConfig or not cleanLegacyPolicy
        or not Trusted.legacyDetectionPolicyCompatible(cleanConfig, cleanLegacyPolicy)
    then
        Trusted.ReportClientProtocolFailure('invalid-detection-config')
        return
    end
    if revision == detectionConfigRevision and (
        not detectionConfigsEqual(cleanConfig, detectionConfig)
        or detectionConfigFingerprint(cleanConfig, cleanLegacyPolicy)
            ~= detectionConfigFingerprint(detectionConfig, trustedSessionState.legacyDetectionPolicy)
    ) then
        Trusted.ReportClientProtocolFailure('detection-config-revision-collision')
        return
    end
    -- Keep initialization/heartbeat readiness unchanged: this is a live toggle update for the
    -- current authenticated session, not a new session. Replace the private source of truth and
    -- every integrity baseline/view together inside this non-yielding handler.
    detectionConfig = cleanConfig
    trustedSessionState.legacyDetectionPolicy = cleanLegacyPolicy
    Trusted.applyNpcPopulationPolicy(cleanLegacyPolicy.DisableNPCPopulation == true)
    updateDetectionConfigBaseline(detectionConfig)
    detectionConfigRevision = revision
    trustedDetectionConfigRevision = revision
    -- Mirrors the server-owned diagnostics switch in the same revision that changed it, so a live
    -- Panel toggle cannot leave this local disagreeing with the value the heartbeat witness is
    -- checked against. Strictly a boolean, like the wails:init envelope: anything else leaves the
    -- previous value in place rather than silently turning diagnostics off.
    if Trusted.type(devMode) == 'boolean' then clientDevMode = devMode end
    -- DevMode turns the profiler scopes on without a rebuild. PROFILER_SCOPES_BUILD still wins,
    -- so a measuring build stays on even for a license that has DevMode off.
    Trusted.PROFILER_SCOPES = Trusted.PROFILER_SCOPES_BUILD or clientDevMode == true
    if Trusted.PROFILER_SCOPES then Trusted.PROFILER_SCOPES_ANY = true end
    trustedWailsTable.DetectionConfig = makeReadonlyConfigView(detectionConfig)
    trustedDetectionConfigView = trustedWailsTable.DetectionConfig
end)

Trusted.allowedActionGrants = {
    movement = true,
    tutorial = true,
    appearance = true,
    protection = true,
    vehicle = true,
    entity = true,
    resource = true,
    weapon = true,
    camera = true,
    stamina = true,
    ui = true,
    voice = true,
}
Trusted.installedActionNativeCategories = {
    NetworkStartSoloTutorialSession = 'tutorial', NetworkEndTutorialSession = 'tutorial',
    SetEntityCoords = 'movement', SetEntityCoordsNoOffset = 'movement',
    SetPedCoordsKeepVehicle = 'movement', SetPedIntoVehicle = 'movement',
    TaskWarpPedIntoVehicle = 'movement', StartPlayerTeleport = 'movement',
    SetPlayerModel = 'appearance', SetVehicleNumberPlateText = 'appearance',
    SetDefaultVehicleNumberPlateTextPattern = 'appearance',
    SetEntityVisible = 'appearance', SetEntityAlpha = 'appearance', ResetEntityAlpha = 'appearance',
    SetPedCanRagdoll = 'appearance', SetPedCanRagdollFromPlayerImpact = 'appearance',
    SetEntityHealth = 'protection',
    ResurrectPed = 'protection', ReviveInjuredPed = 'protection',
    NetworkResurrectLocalPlayer = 'protection', SetEntityProofs = 'protection',
    SetEntityCanBeDamaged = 'protection', SetEntityInvincible = 'protection',
    SetPlayerInvincible = 'protection', SetVehicleFixed = 'vehicle',
    SetVehicleDeformationFixed = 'vehicle', SetVehicleEngineHealth = 'vehicle',
    SetVehicleBodyHealth = 'vehicle', SetVehiclePetrolTankHealth = 'vehicle',
    ModifyVehicleTopSpeed = 'vehicle', SetVehicleEnginePowerMultiplier = 'vehicle',
    SetVehicleCheatPowerIncrease = 'vehicle', SetVehicleEngineTorqueMultiplier = 'vehicle',
    SetVehicleGravityAmount = 'vehicle', SetVehicleHandlingFloat = 'vehicle',
    AddAmmoToPed = 'weapon', AddAmmoToPedByType = 'weapon', RefillAmmoInstantly = 'weapon',
    SetAmmoInClip = 'weapon', SetPedAmmo = 'weapon', SetPedAmmoByType = 'weapon',
    GiveWeaponToPed = 'weapon', RemoveAllPedWeapons = 'weapon', RemoveWeaponFromPed = 'weapon',
    AddPedAmmo = 'weapon', PedSkipNextReloading = 'weapon', CreateWeaponObject = 'weapon',
    SetWeaponDamageModifier = 'weapon', SetWeaponDamageModifierThisFrame = 'weapon',
    N_0x4757f00bc6323cfe = 'weapon',
    CreateObject = 'entity', CreateObjectNoOffset = 'entity', CreateVehicle = 'entity',
    CreateVehicleServerSetter = 'entity',
    CreatePed = 'entity', CreatePedInsideVehicle = 'entity', ClonePed = 'entity',
    ClonePedEx = 'entity', NetworkRegisterEntityAsNetworked = 'entity',
    AddExplosion = 'entity', AddOwnedExplosion = 'entity',
    StartNetworkedParticleFxLoopedOnEntity = 'entity',
    StartNetworkedParticleFxLoopedOnEntityBone = 'entity',
    StartNetworkedParticleFxNonLoopedAtCoord = 'entity',
    StartNetworkedParticleFxNonLoopedOnEntity = 'entity',
    StartNetworkedParticleFxNonLoopedOnEntityBone = 'entity',
    StartNetworkedParticleFxNonLoopedOnPedBone = 'entity',
    CreateCam = 'camera', CreateCamera = 'camera', CreateCamWithParams = 'camera',
    CreateCameraWithParams = 'camera', DestroyCam = 'camera', DestroyAllCams = 'camera',
    RenderScriptCams = 'camera', NetworkSetInSpectatorMode = 'camera',
    NetworkSetInSpectatorModeExtended = 'camera', SetNightvision = 'camera', SetSeethrough = 'camera',
    RestorePlayerStamina = 'stamina', ResetPlayerStamina = 'stamina',
    DisplayOnscreenKeyboard = 'ui', DisplayOnscreenKeyboardWithLongerInitialString = 'ui',
    UpdateOnscreenKeyboard = 'ui', SetMouseCursorActiveThisFrame = 'ui',
    ShowCursorThisFrame = 'ui', DisableAllControlActions = 'ui', DisableControlAction = 'ui',
    RequestStreamedTextureDict = 'ui', DrawSprite = 'ui', CreateRuntimeTxd = 'ui',
    RequestScaleformMovie = 'ui', RequestScaleformMovie_2 = 'ui',
    MumbleSetTalkerProximity = 'voice', NetworkSetTalkerProximity = 'voice',
    MumbleSetAudioOutputDistance = 'voice',
}
Trusted.installedIntentNativeKinds = {
    CreateObject = 3, CreateObjectNoOffset = 3, CreateVehicle = 2, CreateVehicleServerSetter = 2,
    CreatePed = 1, CreatePedInsideVehicle = 1, ClonePed = 1, ClonePedEx = 1,
    StartNetworkedParticleFxLoopedOnEntity = 'particle',
    StartNetworkedParticleFxLoopedOnEntityBone = 'particle',
    StartNetworkedParticleFxNonLoopedAtCoord = 'particle',
    StartNetworkedParticleFxNonLoopedOnEntity = 'particle',
    StartNetworkedParticleFxNonLoopedOnEntityBone = 'particle',
    StartNetworkedParticleFxNonLoopedOnPedBone = 'particle',
    AddExplosion = 'explosion', AddOwnedExplosion = 'explosion',
}
Trusted.HasActionGrant = function(action, expectedNativeName, expectedDetail)
    if Trusted.type(action) ~= 'string' or Trusted.allowedActionGrants[action] ~= true then return false end
    local grant = trustedSessionState.actionGrants[action]
    if Trusted.type(grant) ~= 'table' or Trusted.type(grant.expiresAt) ~= 'number'
        or Trusted.type(grant.remainingUses) ~= 'number' or grant.remainingUses < 1
    then
        return false
    end
    local now = privatePinnedNative('GetGameTimer')()
    local remaining = (grant.expiresAt - now) % 4294967296
    if remaining == 0 or remaining >= 2147483648 then
        trustedSessionState.actionGrants[action] = nil
        return false
    end
    if Trusted.type(grant.resource) == 'string' and grant.resource ~= '' then
        local stateOk, resourceState = Trusted.pcall(protectedDynamicFunctions.GetResourceState, grant.resource)
        if not stateOk or resourceState ~= 'started' and resourceState ~= 'starting' then
            trustedSessionState.actionGrants[action] = nil
            return false
        end
    end
    if expectedNativeName ~= nil and grant.nativeName ~= expectedNativeName then return false end
    if expectedDetail ~= nil then
        local normalize = Trusted.NormalizeInstalledIntentValue
        if Trusted.type(normalize) ~= 'function' then return false end
        local expected = normalize(expectedDetail)
        local granted = normalize(grant.detail)
        if expected == nil or granted == nil or expected ~= granted then return false end
    end
    grant.remainingUses = grant.remainingUses - 1
    if grant.remainingUses <= 0 then trustedSessionState.actionGrants[action] = nil end
    return true
end

Trusted.HasInstalledActionObservation = function(action)
    -- A client resource can call ObserveInstalledAction directly, so its declaration is telemetry,
    -- never enforcement authority. Only the server-issued action-grant event may suppress a check.
    return false
end

Trusted.ConsumeInstalledEntityObservation = function(model)
    -- Exact model claims from the client have the same trust problem as blanket action claims.
    -- Server resources can create authoritative entity intents through the server-side export.
    return false
end

Trusted.HasAnyActionGrace = function(action)
    return Trusted.HasActionGrant(action)
end

Trusted.NormalizeInstalledIntentValue = function(value)
    if Trusted.type(value) == 'string' then
        if #value < 1 or #value > 96 or value:find('[%z\r\n]') then return nil end
        local hashOk, hash = Trusted.pcall(privatePinnedNative('GetHashKey'), value)
        if not hashOk then return nil end
        value = hash
    end
    if Trusted.type(value) ~= 'number' or value ~= value
        or value ~= Trusted.math.floor(value) or value < -2147483648 or value > 4294967295
    then
        return nil
    end
    return value % 4294967296
end

Trusted.TrackInstalledCamera = function(resource, nativeName, detail)
    local cameras = trustedSessionState.installedCameras
    if nativeName == 'DestroyAllCams' then
        for handle, camera in Trusted.pairs(cameras) do
            if camera.resource == resource then cameras[handle] = nil end
        end
        return
    end
    if nativeName == 'DestroyCam' then
        if cameras[detail] and cameras[detail].resource == resource then cameras[detail] = nil end
        return
    end
    if nativeName ~= 'CreateCam' and nativeName ~= 'CreateCamera'
        and nativeName ~= 'CreateCamWithParams' and nativeName ~= 'CreateCameraWithParams'
    then return end
    if Trusted.type(detail) ~= 'table' then return end
    local handle = detail.handle
    if Trusted.type(handle) ~= 'number' or handle ~= Trusted.math.floor(handle)
        or handle < 1 or handle > 2147483647 then return end
    local cameraType = Trusted.NormalizeInstalledIntentValue(detail.cameraType)
    if not cameraType then return end
    local existsOk, exists = Trusted.pcall(privatePinnedNative('DoesCamExist'), handle)
    if not existsOk or exists ~= true and exists ~= 1 then return end
    local count = 0
    for tracked, _ in Trusted.pairs(cameras) do
        local ok, alive = Trusted.pcall(privatePinnedNative('DoesCamExist'), tracked)
        if not ok or alive ~= true and alive ~= 1 then cameras[tracked] = nil
        else count = count + 1 end
    end
    if count >= 512 and not cameras[handle] then return end
    cameras[handle] = { resource = resource, cameraType = cameraType }
end

Trusted.IsWhitelistedFreeCamera = function(handle)
    local camera = trustedSessionState.installedCameras[handle]
    if not camera then return false end
    local renderingOk, rendering = Trusted.pcall(privatePinnedNative('GetRenderingCam'))
    if not renderingOk or rendering ~= handle then return false end
    local stateOk, resourceState = Trusted.pcall(protectedDynamicFunctions.GetResourceState, camera.resource)
    local existsOk, exists = Trusted.pcall(privatePinnedNative('DoesCamExist'), handle)
    if not stateOk or resourceState ~= 'started' or not existsOk or exists ~= true and exists ~= 1 then
        trustedSessionState.installedCameras[handle] = nil
        return false
    end
    local policy = trustedSessionState.legacyDetectionPolicy
    if trustedSessionState.cameraWhitelistPolicy ~= policy then
        local allowed = {}
        for _, entry in Trusted.ipairs(policy.FreeCamWhitelist or {}) do
            local resource, name = Trusted.string.match(entry, '^([a-zA-Z0-9_%.%-]+):([a-zA-Z0-9_]+)$')
            local hash = name and Trusted.NormalizeInstalledIntentValue(name)
            if resource and hash then
                local key = Trusted.string.lower(resource)
                allowed[key] = allowed[key] or {}
                allowed[key][hash] = true
            end
        end
        trustedSessionState.cameraWhitelist = allowed
        trustedSessionState.cameraWhitelistPolicy = policy
    end
    local allowed = trustedSessionState.cameraWhitelist[Trusted.string.lower(camera.resource)]
    return allowed ~= nil and allowed[camera.cameraType] == true
end

Trusted.UpdateInstalledWeaponAuthorization = function(nativeName, detail, resource)
    if Trusted.type(resource) ~= 'string' or resource == '' then return false end
    if nativeName == 'RemoveAllPedWeapons' then
        for weaponHash, owners in Trusted.pairs(trustedSessionState.installedAllowedWeapons) do
            if Trusted.type(owners) == 'table' then owners[resource] = nil end
            if Trusted.type(owners) ~= 'table' or Trusted.next(owners) == nil then
                trustedSessionState.installedAllowedWeapons[weaponHash] = nil
            end
        end
        return true
    end
    if nativeName ~= 'GiveWeaponToPed' and nativeName ~= 'RemoveWeaponFromPed' then return false end
    local weaponHash = Trusted.NormalizeInstalledIntentValue(detail)
    if weaponHash == nil then return false end
    local owners = trustedSessionState.installedAllowedWeapons[weaponHash]
    if nativeName == 'GiveWeaponToPed' then
        if Trusted.type(owners) ~= 'table' then
            owners = {}
            trustedSessionState.installedAllowedWeapons[weaponHash] = owners
        end
        owners[resource] = true
    elseif Trusted.type(owners) == 'table' then
        owners[resource] = nil
        if Trusted.next(owners) == nil then trustedSessionState.installedAllowedWeapons[weaponHash] = nil end
    end
    return true
end

Trusted.IsInstalledWeaponAllowed = function(weaponHash)
    weaponHash = Trusted.NormalizeInstalledIntentValue(weaponHash)
    if weaponHash == nil then return false end
    local owners = trustedSessionState.installedAllowedWeapons[weaponHash]
    if Trusted.type(owners) ~= 'table' then return false end
    for resource in Trusted.pairs(owners) do
        local stateOk, resourceState = Trusted.pcall(protectedDynamicFunctions.GetResourceState, resource)
        if not stateOk or resourceState ~= 'started' and resourceState ~= 'starting' then
            owners[resource] = nil
        else
            return true
        end
    end
    trustedSessionState.installedAllowedWeapons[weaponHash] = nil
    return false
end

Trusted.UpdateInstalledTextureAuthorization = function(nativeName, detail, resource)
    if Trusted.type(resource) ~= 'string' or resource == ''
        or nativeName ~= 'RequestStreamedTextureDict' and nativeName ~= 'DrawSprite'
            and nativeName ~= 'CreateRuntimeTxd'
    then
        return false
    end
    if Trusted.type(detail) ~= 'string' or #detail < 1 or #detail > 96
        or Trusted.string.find(detail, '[%z\r\n]') ~= nil
    then
        return false
    end
    local texture = Trusted.string.lower(detail)
    local owners = trustedSessionState.installedAllowedTextures[texture]
    if Trusted.type(owners) ~= 'table' then
        owners = {}
        trustedSessionState.installedAllowedTextures[texture] = owners
    end
    owners[resource] = true
    return true
end

Trusted.IsInstalledTextureAllowed = function(texture)
    if Trusted.type(texture) ~= 'string' or texture == '' then return false end
    local normalized = Trusted.string.lower(texture)
    local owners = trustedSessionState.installedAllowedTextures[normalized]
    if Trusted.type(owners) ~= 'table' then return false end
    for resource in Trusted.pairs(owners) do
        local stateOk, resourceState = Trusted.pcall(protectedDynamicFunctions.GetResourceState, resource)
        local markerOk, marker = Trusted.pcall(
            protectedDynamicFunctions.GetResourceMetadata,
            resource,
            'wails_shared_integration',
            0
        )
        if not stateOk or resourceState ~= 'started' and resourceState ~= 'starting'
            or not markerOk or marker ~= '6'
        then
            owners[resource] = nil
        else
            return true
        end
    end
    trustedSessionState.installedAllowedTextures[normalized] = nil
    return false
end

internalRegisterNetEvent(AUTHORITATIVE_CLIENT_EVENTS.installedWeaponUpdate)
internalAddEventHandler(AUTHORITATIVE_CLIENT_EVENTS.installedWeaponUpdate, function(
    token,
    nativeName,
    detail,
    originResource
)
    if not isAuthoritativeServerEvent('installed-weapon-update') or token ~= sessionToken then return end
    Trusted.UpdateInstalledWeaponAuthorization(nativeName, detail, originResource)
end)

internalRegisterNetEvent(AUTHORITATIVE_CLIENT_EVENTS.resourceCatalogUpdate)
internalAddEventHandler(AUTHORITATIVE_CLIENT_EVENTS.resourceCatalogUpdate, function(token, resources)
    if not isAuthoritativeServerEvent('resource-catalog-update') or token ~= sessionToken
        or Trusted.type(resources) ~= 'table' or #resources > 2048
    then
        return
    end
    local expected = {}
    for index = 1, #resources do
        local name = resources[index]
        if Trusted.type(name) ~= 'string' or #name < 1 or #name > 128
            or name:find('[^%w_.%-]')
        then
            Trusted.ReportClientProtocolFailure('invalid-resource-catalog')
            return
        end
        expected[name] = true
    end
    trustedSessionState.expectedResources = expected
    trustedSessionState.resourceHeartbeats = {}
    trustedSessionState.resourceCatalogReady = true
    trustedSessionState.resourceCatalogGraceUntil = (privatePinnedNative('GetGameTimer')() + 30000) % 4294967296
end)

Trusted.registerInstalledActionExport = nativeSnapshot.exports
if Trusted.registerInstalledActionExport then
    Trusted.InstalledPersistentObservationNatives = {
        NetworkStartSoloTutorialSession = true, NetworkEndTutorialSession = true,
        SetEntityVisible = true, SetEntityAlpha = true, ResetEntityAlpha = true,
        SetEntityInvincible = true, SetPlayerInvincible = true,
        SetEntityCanBeDamaged = true, SetEntityProofs = true,
        SetPedCanRagdoll = true, SetPedCanRagdollFromPlayerImpact = true,
        NetworkSetInSpectatorMode = true, NetworkSetInSpectatorModeExtended = true,
        RenderScriptCams = true, SetNightvision = true, SetSeethrough = true,
        ModifyVehicleTopSpeed = true, SetVehicleEnginePowerMultiplier = true,
        SetVehicleCheatPowerIncrease = true, SetVehicleEngineTorqueMultiplier = true,
        SetVehicleGravityAmount = true, SetVehicleHandlingFloat = true,
        SetWeaponDamageModifier = true, N_0x4757f00bc6323cfe = true,
        MumbleSetTalkerProximity = true, NetworkSetTalkerProximity = true,
        MumbleSetAudioOutputDistance = true,
    }

    Trusted.MatchesConfiguredEventPattern = function(eventName, pattern)
        if Trusted.type(eventName) ~= 'string' or Trusted.type(pattern) ~= 'string'
            or #eventName < 1 or #eventName > 160 or #pattern < 1 or #pattern > 128
        then
            return false
        end
        local star = Trusted.string.find(pattern, '*', 1, true)
        if not star then return eventName == pattern end
        if Trusted.string.find(pattern, '*', star + 1, true) then return false end
        local prefix = Trusted.string.sub(pattern, 1, star - 1)
        local suffix = Trusted.string.sub(pattern, star + 1)
        return Trusted.string.sub(eventName, 1, #prefix) == prefix
            and (#suffix == 0 or Trusted.string.sub(eventName, -#suffix) == suffix)
    end

    Trusted.pcall(Trusted.registerInstalledActionExport, 'IsInstalledEventIgnored', function(eventName)
        local invokingResource = protectedDynamicFunctions.GetInvokingResource()
        if Trusted.type(invokingResource) ~= 'string' or invokingResource == '' or invokingResource == 'Wails'
            or Trusted.type(eventName) ~= 'string' or #eventName < 1 or #eventName > 160
            or Trusted.string.find(eventName, '[%z\r\n]') ~= nil
        then
            return false
        end
        local markerOk, marker = Trusted.pcall(
            protectedDynamicFunctions.GetResourceMetadata,
            invokingResource,
            'wails_shared_integration',
            0
        )
        if not markerOk or marker ~= '6' then return false end
        local stateOk, resourceState = Trusted.pcall(protectedDynamicFunctions.GetResourceState, invokingResource)
        if not stateOk or resourceState ~= 'started' and resourceState ~= 'starting' then return false end
        for _, pattern in Trusted.ipairs(trustedSessionState.legacyDetectionPolicy.IgnoredEvents or {}) do
            if Trusted.MatchesConfiguredEventPattern(eventName, pattern) then return true end
        end
        return false
    end)

    Trusted.pcall(Trusted.registerInstalledActionExport, 'RegisterInstalledEventBridge', function(runtimeKind)
        local invokingResource = protectedDynamicFunctions.GetInvokingResource()
        if Trusted.type(invokingResource) ~= 'string' or invokingResource == '' or invokingResource == 'Wails'
            or runtimeKind ~= 'lua' and runtimeKind ~= 'js'
        then
            return false
        end
        local markerOk, marker = Trusted.pcall(
            protectedDynamicFunctions.GetResourceMetadata,
            invokingResource,
            'wails_shared_integration',
            0
        )
        if not markerOk or marker ~= '6' then return false end
        local stateOk, resourceState = Trusted.pcall(protectedDynamicFunctions.GetResourceState, invokingResource)
        if not stateOk or resourceState ~= 'started' and resourceState ~= 'starting' then return false end

        local bridgeKey = invokingResource .. '\0' .. runtimeKind
        if trustedSessionState.installedEventBridges[bridgeKey] ~= nil then
            -- The managed shared script is prepended to the manifest and gets the opaque callable
            -- exactly once. A later executor/export call cannot retrieve the existing capability.
            return false
        end

        local bridge = function(eventName, sourceFile, sourceLine, rpcName)
            if Trusted.type(eventName) ~= 'string' or #eventName < 1 or #eventName > 160
                or Trusted.string.find(eventName, '[%z\r\n]') ~= nil
                or Trusted.type(sourceFile) ~= 'string' or #sourceFile < 1 or #sourceFile > 512
                or Trusted.string.find(sourceFile, '[%z\r\n]') ~= nil
                or Trusted.string.find(sourceFile, '../', 1, true) ~= nil
                or Trusted.type(sourceLine) ~= 'number' or sourceLine ~= Trusted.math.floor(sourceLine)
                or sourceLine < 1 or sourceLine > 10000000
                or Trusted.type(rpcName) ~= 'string' or #rpcName > 160
                or Trusted.string.find(rpcName, '[%z\r\n]') ~= nil
            then
                return false
            end
            local liveOk, liveState = Trusted.pcall(protectedDynamicFunctions.GetResourceState, invokingResource)
            if not liveOk or liveState ~= 'started' and liveState ~= 'starting' then return false end
            if Trusted.type(sessionToken) ~= 'string'
                or Trusted.type(transportSessionId) ~= 'string'
                or Trusted.type(transportEpoch) ~= 'number'
            then
                -- The resource-side installer uses this explicit result to queue its own startup
                -- callbacks. Its event authorization is independent from HEARTBEAT_READY: this
                -- bridge is already bound to the authenticated token and transport identity,
                -- while clientFullyInitialized remains the separate gameplay-detection gate.
                return 'pending'
            end

            local now = privatePinnedNative('GetGameTimer')()
            local bucket = trustedSessionState.installedEventBridgeBuckets[bridgeKey]
            if not bucket or (now - bucket.startedAt) % 4294967296 > 10000 then
                bucket = { startedAt = now, count = 0 }
                trustedSessionState.installedEventBridgeBuckets[bridgeKey] = bucket
            end
            bucket.count = bucket.count + 1
            if bucket.count > 512 then return false end

            local sequence = (trustedSessionState.installedEventBridgeSequences[bridgeKey] or 0) + 1
            if sequence > 9007199254740991 then return false end
            trustedSessionState.installedEventBridgeSequences[bridgeKey] = sequence

            internalTriggerServerEvent(
                'wails:installedServerEventIntent',
                invokingResource,
                runtimeKind,
                eventName,
                sourceFile,
                sourceLine,
                rpcName,
                sequence,
                sessionToken,
                transportSessionId,
                transportEpoch
            )
            return true
        end
        trustedSessionState.installedEventBridges[bridgeKey] = bridge
        return bridge
    end)

    Trusted.pcall(Trusted.registerInstalledActionExport, 'ObserveInstalledAction', function(nativeName, detail)
        local invokingResource = protectedDynamicFunctions.GetInvokingResource()
        local action = Trusted.type(nativeName) == 'string'
            and Trusted.installedActionNativeCategories[nativeName] or nil
        if Trusted.type(invokingResource) ~= 'string' or invokingResource == '' or invokingResource == 'Wails'
            or Trusted.type(nativeName) ~= 'string'
            or Trusted.type(action) ~= 'string' or Trusted.allowedActionGrants[action] ~= true
        then
            return false
        end
        local markerOk, marker = Trusted.pcall(
            protectedDynamicFunctions.GetResourceMetadata,
            invokingResource,
            'wails_shared_integration',
            0
        )
        if not markerOk or marker ~= '6' then return false end
        local stateOk, resourceState = Trusted.pcall(protectedDynamicFunctions.GetResourceState, invokingResource)
        if not stateOk or resourceState ~= 'started' and resourceState ~= 'starting' then return false end

        local now = privatePinnedNative('GetGameTimer')()
        local bucket = trustedSessionState.installedActionBuckets[invokingResource]
        if not bucket or (now - bucket.startedAt) % 4294967296 > 10000 then
            bucket = { startedAt = now, count = 0 }
            trustedSessionState.installedActionBuckets[invokingResource] = bucket
        end
        bucket.count = bucket.count + 1
        if bucket.count > 80 then return false end
        -- Camera attribution is opt-in through an exact authenticated resource:type whitelist.
        -- It never creates a generic action grant or suppresses any other detection.
        if action == 'camera' then Trusted.TrackInstalledCamera(invokingResource, nativeName, detail) end
        -- All other observations remain diagnostics, not weapon/texture/entity authorization.
        local intentKind = Trusted.installedIntentNativeKinds[nativeName]
        if intentKind ~= nil then
            local normalizedDetail = Trusted.NormalizeInstalledIntentValue(detail)
            if normalizedDetail == nil then return false end
            if sessionToken and transportSessionId and transportEpoch then
                internalTriggerServerEvent(
                    'wails:installedActionObservation',
                    invokingResource,
                    nativeName,
                    normalizedDetail,
                    sessionToken,
                    transportSessionId,
                    transportEpoch
                )
            end
        elseif action ~= 'entity' then
            local observationKey = action .. '\0' .. nativeName
            local lastSentAt = trustedSessionState.installedNetworkObservationTimes[observationKey]
            local mustSynchronizeState = Trusted.InstalledPersistentObservationNatives[nativeName] == true
            if mustSynchronizeState or not lastSentAt
                or (now - lastSentAt) % 4294967296 >= 500
            then
                trustedSessionState.installedNetworkObservationTimes[observationKey] = now
                if sessionToken and transportSessionId and transportEpoch then
                        internalTriggerServerEvent(
                        'wails:installedActionObservation',
                        invokingResource,
                        nativeName,
                        detail,
                        sessionToken,
                        transportSessionId,
                        transportEpoch
                    )
                end
            end
        end
        return true
    end)
end

-- `GetResourceState('Wails') == 'started'` can become visible to dependent client resources while
-- this fused chunk is still inside FiveM's queued initialization batch. Publish readiness only
-- after all installer-facing exports above are callable. A target loaded later probes this local
-- event; a target already waiting receives the broadcast below. Neither event is networked.
-- Never route this through the protected high-level TriggerEvent wrapper: passing that wrapper
-- straight to pcall produces a source-less direct caller, while its later global Internal lookup
-- points at Wails' intentionally sealed public slot. The private capability is fixed to the one
-- readiness event and was built from the provenance-checked raw bridge above.
do
    local signalInstalledRuntimeReady = Trusted.SignalInstalledRuntimeReady
    internalAddEventHandler('__cfx_internal:wails:installed-runtime-probe', function()
        local invokingResource = protectedDynamicFunctions.GetInvokingResource()
        if Trusted.type(invokingResource) ~= 'string' or invokingResource == ''
            or invokingResource == 'Wails'
        then
            return
        end
        local markerOk, marker = Trusted.pcall(
            protectedDynamicFunctions.GetResourceMetadata,
            invokingResource,
            'wails_shared_integration',
            0
        )
        local stateOk, resourceState = Trusted.pcall(
            protectedDynamicFunctions.GetResourceState,
            invokingResource
        )
        if not markerOk or marker ~= '6' or not stateOk
            or resourceState ~= 'started' and resourceState ~= 'starting'
        then
            return
        end
        Trusted.pcall(signalInstalledRuntimeReady)
    end)
    -- Schedule before the final thread-creation seal. This gives the fixed emitter Wails' private
    -- error/ownership boundary and reaches targets which probed before this handler existed.
    threadRuntime.create(signalInstalledRuntimeReady)
end

internalAddEventHandler('onClientResourceStop', function(stoppedResource)
    if Trusted.type(stoppedResource) ~= 'string' or stoppedResource == '' then return end
    Trusted.TrackInstalledCamera(stoppedResource, 'DestroyAllCams')
    for _, runtimeKind in Trusted.ipairs({ 'lua', 'js' }) do
        local bridgeKey = stoppedResource .. '\0' .. runtimeKind
        trustedSessionState.installedEventBridges[bridgeKey] = nil
        trustedSessionState.installedEventBridgeBuckets[bridgeKey] = nil
        trustedSessionState.installedEventBridgeSequences[bridgeKey] = nil
    end
    for weaponHash, owners in Trusted.pairs(trustedSessionState.installedAllowedWeapons) do
        if Trusted.type(owners) == 'table' then owners[stoppedResource] = nil end
        if Trusted.type(owners) ~= 'table' or Trusted.next(owners) == nil then
            trustedSessionState.installedAllowedWeapons[weaponHash] = nil
        end
    end
    for texture, owners in Trusted.pairs(trustedSessionState.installedAllowedTextures) do
        if Trusted.type(owners) == 'table' then owners[stoppedResource] = nil end
        if Trusted.type(owners) ~= 'table' or Trusted.next(owners) == nil then
            trustedSessionState.installedAllowedTextures[texture] = nil
        end
    end
end)

internalRegisterNetEvent(AUTHORITATIVE_CLIENT_EVENTS.actionGrantUpdate)
internalAddEventHandler(AUTHORITATIVE_CLIENT_EVENTS.actionGrantUpdate, function(
    token,
    revision,
    action,
    durationMs,
    remainingUses,
    nativeName,
    detail,
    originResource
)
    if not isAuthoritativeServerEvent('action-grant-update') or token ~= sessionToken then return end
    if Trusted.type(revision) ~= 'number' or revision ~= Trusted.math.floor(revision)
        or revision <= trustedSessionState.actionGrantRevision or revision > 1000000000000
        or Trusted.type(action) ~= 'string' or Trusted.allowedActionGrants[action] ~= true
        or Trusted.type(durationMs) ~= 'number' or durationMs ~= Trusted.math.floor(durationMs)
        or durationMs < 0 or durationMs > 5000
        or Trusted.type(remainingUses) ~= 'number' or remainingUses ~= Trusted.math.floor(remainingUses)
        or remainingUses < 0 or remainingUses > 8
        or nativeName ~= nil and (Trusted.type(nativeName) ~= 'string' or #nativeName > 96)
        or originResource ~= nil and (Trusted.type(originResource) ~= 'string' or #originResource > 128)
    then
        Trusted.ReportClientProtocolFailure('invalid-action-grant')
        return
    end
    trustedSessionState.actionGrantRevision = revision
    if durationMs == 0 then
        trustedSessionState.actionGrants[action] = nil
    else
        trustedSessionState.actionGrants[action] = {
            expiresAt = (privatePinnedNative('GetGameTimer')() + durationMs) % 4294967296,
            remainingUses = remainingUses,
            nativeName = nativeName,
            detail = detail,
            resource = originResource,
        }
    end
end)

-- Routed through Wails.Native (see invoker block above) rather than bare globals — a same-
-- environment tamper attempt that wraps/no-ops the bare TriggerServerEvent would otherwise
-- neuter our own reporting pipeline even with the snapshot in place.
internalRegisterNetEvent('wails:init')
internalAddEventHandler('wails:init', function(
    token,
    config,
    transportConfigJson,
    heartbeatKeyBatchJson,
    gameplayProof,
    configRevision,
    proofRevision,
    nativeWatchRevisionEnvelope,
    nativeWatchEnabledEnvelope,
    legacyPolicyEnvelope,
    devModeEnvelope
)
    -- Cfx net events are also locally triggerable. For a server -> client event the runtime sets
    -- source to the reserved net id 65535; anything else is a same-context injection attempt.
    if not isAuthoritativeServerEvent('wails:init') then
        return
    end
    local cleanConfig = sanitizeDetectionConfig(config)
    local cleanLegacyPolicy = Trusted.sanitizeLegacyDetectionPolicy(legacyPolicyEnvelope)
    if Trusted.type(token) ~= 'string'
        or #token ~= 32
        or Trusted.string.match(token, '^[A-Za-z0-9]+$') == nil
        or not cleanConfig
        or not cleanLegacyPolicy
        or not Trusted.legacyDetectionPolicyCompatible(cleanConfig, cleanLegacyPolicy)
        or Trusted.type(gameplayProof) ~= 'boolean'
        or not isValidPolicyRevision(configRevision)
        or not isValidPolicyRevision(proofRevision)
        or Trusted.type(nativeWatchRevisionEnvelope) ~= 'number'
        or nativeWatchRevisionEnvelope ~= Trusted.math.floor(nativeWatchRevisionEnvelope)
        or nativeWatchRevisionEnvelope < 0
        or nativeWatchRevisionEnvelope > 1000000000000
        or Trusted.type(nativeWatchEnabledEnvelope) ~= 'boolean'
    then
        Trusted.ReportClientProtocolFailure('invalid-init-envelope')
        return
    end
    local tokenChanged = sessionToken ~= token
    if sessionToken == token
        and (configRevision < detectionConfigRevision or proofRevision < gameplayProofRevision)
    then
        return -- delayed duplicate init from an older policy snapshot
    end
    if sessionToken == token
        and configRevision == detectionConfigRevision
        and (
            not detectionConfigsEqual(cleanConfig, detectionConfig)
            or detectionConfigFingerprint(cleanConfig, cleanLegacyPolicy)
                ~= detectionConfigFingerprint(detectionConfig, trustedSessionState.legacyDetectionPolicy)
        )
    then
        Trusted.ReportClientProtocolFailure('init-config-revision-collision')
        return
    end
    if sessionToken == token
        and proofRevision == gameplayProofRevision
        and gameplayProof ~= gameplayProofEnabled
    then
        Trusted.ReportClientProtocolFailure('init-gameplay-proof-revision-collision')
        return
    end
    -- Validate the independent native-watch revision before installTransportConfig registers
    -- lanes or mutates transport state. Previously an equal-revision collision was discovered
    -- only after token/config/transport had already committed, leaving a malformed init half-live.
    if not tokenChanged
        and nativeWatchRevisionEnvelope == nativeWatchRevision
        and nativeWatchEnabledEnvelope ~= nativeWatchExpectedEnabled
    then
        Trusted.ReportClientProtocolFailure('native-watch-init-revision-collision')
        return
    end

    local decodeOk, hexKeys = Trusted.pcall(Trusted.json.decode, heartbeatKeyBatchJson)
    local decodedKeys = (decodeOk and Trusted.type(hexKeys) == 'table') and decodeHeartbeatKeyBatch(hexKeys) or nil
    if not decodedKeys then
        Trusted.ReportClientProtocolFailure('invalid-heartbeat-key-batch')
        return
    end
    if sessionToken == token
        and heartbeatSessionFingerprint ~= nil
        and heartbeatSessionFingerprint ~= decodedKeys[1]
    then
        -- A cryptographic batch is session state. Replacing it under the same token would carry a
        -- stale Ready/pulse baseline into a new key domain; reconnect into an atomic fresh session.
        Trusted.ReportClientProtocolFailure('heartbeat-batch-without-session-rotation')
        return
    end
    if not installTransportConfig(transportConfigJson) then
        Trusted.ReportClientProtocolFailure('invalid-transport-config')
        return
    end

    -- Commit the new session only after every component validated. A malformed init must never
    -- become the new trusted token/config baseline and then fail later in transport/key parsing.
    if tokenChanged then
        -- A server token change is not proof that an already-latched local report was delivered.
        -- Keep its heartbeat witness until the new server session explicitly ACKs it. Clearing this
        -- queue here let a forced requestInit rotation erase a detection between secure-send loss
        -- and the two-heartbeat fallback.
        if #pendingDetectionReports == 0 then
            detectionReportAlreadySent = false
            trustedDetectionReportAlreadySent = false
        end
        clientFullyInitialized = false
        trustedClientFullyInitialized = false
    end
    if pendingBrowserRotationCapability ~= nil
        and pendingBrowserRotationCapability == transportBrowserCapability
    then
        heartbeatBrowserCapability = pendingBrowserRotationCapability
        pendingBrowserRotationCapability = nil
    elseif heartbeatBrowserCapability == nil and transportBrowserCapability ~= nil then
        heartbeatBrowserCapability = transportBrowserCapability
    end
    sessionToken = token
    trustedSessionState.token = token
    if tokenChanged then
        trustedSessionState.actionGrants = {}
        trustedSessionState.actionGrantRevision = 0
        trustedSessionState.installedActionBuckets = {}
        trustedSessionState.installedNetworkObservationTimes = {}
        trustedSessionState.installedAllowedWeapons = {}
        trustedSessionState.installedAllowedTextures = {}
        trustedSessionState.expectedResources = {}
        trustedSessionState.resourceHeartbeats = {}
        trustedSessionState.resourceCatalogReady = false
        trustedSessionState.resourceCatalogGraceUntil = 0
        trustedSessionState.installedEventBridgeBuckets = {}
        trustedSessionState.installedEventBridgeSequences = {}
    end
    -- Real config lands in the private local; the public slot only ever gets a fresh readonly
    -- view over it. wails:init can legitimately fire more than once (reconnect, config push),
    -- which is exactly why DetectionConfig isn't in protectedWailsSlots - see its declaration.
    detectionConfig = cleanConfig
    trustedSessionState.legacyDetectionPolicy = cleanLegacyPolicy
    Trusted.applyNpcPopulationPolicy(cleanLegacyPolicy.DisableNPCPopulation == true)
    updateDetectionConfigBaseline(detectionConfig)
    detectionConfigRevision = configRevision
    trustedDetectionConfigRevision = configRevision
    gameplayProofEnabled = gameplayProof == true
    trustedGameplayProofEnabled = gameplayProofEnabled
    -- Strictly a boolean from the authenticated envelope: anything else leaves diagnostics off, so
    -- a malformed or spoofed init can only ever be quieter than intended, never louder.
    clientDevMode = devModeEnvelope == true
    -- DevMode turns the profiler scopes on without a rebuild. PROFILER_SCOPES_BUILD still wins,
    -- so a measuring build stays on even for a license that has DevMode off.
    Trusted.PROFILER_SCOPES = Trusted.PROFILER_SCOPES_BUILD or clientDevMode == true
    if Trusted.PROFILER_SCOPES then Trusted.PROFILER_SCOPES_ANY = true end
    Trusted.devLog(Trusted.string.format(
        'init applied: configRevision=%s proofRevision=%s gameplayProof=%s nativeWatch=%s policyKeys=%s',
        Trusted.tostring(configRevision),
        Trusted.tostring(proofRevision),
        gameplayProofEnabled and 'on' or 'off',
        nativeWatchEnabledEnvelope and 'on' or 'off',
        Trusted.tostring(nativeWatchRevisionEnvelope)
    ))
    gameplayProofRevision = proofRevision
    trustedGameplayProofRevision = proofRevision
    trustedWailsTable.DetectionConfig = makeReadonlyConfigView(detectionConfig)
    trustedDetectionConfigView = trustedWailsTable.DetectionConfig
    -- This state rides inside the atomic init envelope so a client-resource restart cannot
    -- silently lose an already-active staff diagnostic. Live changes use the separately
    -- source-checked authoritative event registered beside the watcher implementation below.
    if tokenChanged or nativeWatchRevisionEnvelope >= nativeWatchRevision then
        nativeWatchRevision = nativeWatchRevisionEnvelope
        nativeWatchExpectedEnabled = nativeWatchEnabledEnvelope
        Trusted.profilingActive = nativeWatchEnabledEnvelope == true
        if setNativeWatchEnabled then setNativeWatchEnabled(nativeWatchEnabledEnvelope) end
    end

    -- Only reset the counter/batch when the batch actually changed (compared by its first
    -- key) - wails:init fires more than once per connection for the SAME batch (playerJoining
    -- + this client's own wails:requestInit thread below both fire on every normal join), and
    -- resetting on every fire raced against the already-running heartbeat thread: a heartbeat
    -- accepted between two same-batch wails:init fires got rejected as a replay the moment the
    -- second reset landed after it. See server.lua's mirrored fix for the full timeline, and
    -- the separate append-only server heartbeat-refill event above (which must never re-trigger
    -- this reset).
    if heartbeatSessionFingerprint ~= decodedKeys[1] then
        heartbeatKeyBatch = decodedKeys
        heartbeatBatchStartCounter = 0
        heartbeatCounter = 0
        heartbeatSessionFingerprint = decodedKeys[1]
    end
    ensureHeartbeatThreadStarted()
    local preReadyPending, preReadyReason, preReadyIntact = takePreReadyMandatoryReport()
    if preReadyIntact ~= true then
        reportTamper('wails-private-state-leak', 'pre-ready-mandatory-report')
    elseif preReadyPending and Trusted.type(trustedBanPlayer) == 'function' then
        trustedBanPlayer('AntiTriggerClientEvent', preReadyReason)
    end
end)

-- Bootstrap recovery is intentionally static; all normal client->server traffic, including the
-- liveness challenge response, moves to the encrypted dynamic carriers after wails:init.
-- A resource restart does not fire playerJoining again for an already connected player.
-- Request the existing per-player secure session once this client resource has booted so reporting
-- works after `restart Wails` without requiring the player to reconnect.
threadRuntime.create(function()
    Trusted.Citizen.Wait(0)
    internalTriggerServerEvent('wails:requestInit', clientBootGeneration, transportBrowserCapability)
end)

-- Display-only live telemetry. Some OneSync builds expose speed/ammo/model natives unreliably
-- on the server, so the server may use this authenticated, rate-limited snapshot as a fallback
-- for the Panel's live player card. This is never used as an anti-cheat signal.
--
-- Sampled every two seconds because that is the rate the Panel actually consumes: live-state.lua
-- broadcasts each player's position/health/ping to the license channel on a 2s cadence, so a 1s
-- client sample had every second snapshot discarded before it reached a browser.
threadRuntime.create(function()
    while true do
        Trusted.Citizen.Wait(2000)
        -- Trusted.threadPrint('liveState') -- DEBUG-THREADPRINT
        if sessionToken then
            -- This snapshot is display-only. Keep it away from the heartbeat's current and next
            -- work window so two periodic jobs do not land in one resmon frame.
            local heartbeatCompletedAt = Trusted.lastHeartbeatCompletedAt
            if Trusted.type(heartbeatCompletedAt) == 'number' and heartbeatCompletedAt > 0 then
                local sinceHeartbeat = (readClientTimer() - heartbeatCompletedAt) % 4294967296
                if sinceHeartbeat < 250 then
                    Trusted.Citizen.Wait(250 - sinceHeartbeat)
                elseif sinceHeartbeat >= 1600 and sinceHeartbeat < 2250 then
                    Trusted.Citizen.Wait(2250 - sinceHeartbeat)
                end
            end
            local profileStartedAt = nativeWatchExpectedEnabled and readClientTimer() or 0
            -- DEBUG-PROFILERSCOPE: opened after the phase-separation waits above, so the scope
            -- measures the snapshot itself and not the deliberate idle that keeps it out of the
            -- heartbeat's frame.
            if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin('liveState') end
            Trusted.pcall(function()
                local ped = protectedDynamicFunctions.PlayerPedId()
                local weaponHash = protectedDynamicFunctions.GetSelectedPedWeapon(ped)
                local nextLiveStateCounter = liveStateCounter + 1
                local fps = nil
                local getFrameTime = protectedDynamicFunctions.GetFrameTime
                if Trusted.type(getFrameTime) == 'function' then
                    local frameTimeOk, frameTime = Trusted.pcall(getFrameTime)
                    if frameTimeOk and Trusted.type(frameTime) == 'number'
                        and frameTime == frameTime and frameTime > 0 and frameTime <= 1
                    then
                        local sampledFps = Trusted.math.floor((1.0 / frameTime) + 0.5)
                        if sampledFps >= 1 and sampledFps <= 1000 then fps = sampledFps end
                    end
                end
                local state = {
                    luaCounter = Trusted.tostring(nextLiveStateCounter),
                    fps = fps,
                    speed = protectedDynamicFunctions.GetEntitySpeed(ped),
                    weapon = Trusted.tostring(weaponHash),
                    ammo = protectedDynamicFunctions.GetAmmoInPedWeapon(ped, weaponHash),
                    vehicle = false,
                }
                if #supplementaryIdentifiers == 3 then
                    state.extraIdentifiers = supplementaryIdentifiers
                end
                local queuedDevLogCount = #pendingLiveStateDevLogs
                if queuedDevLogCount > 0 then
                    state.devLogs = {}
                    for index = 1, queuedDevLogCount do state.devLogs[index] = pendingLiveStateDevLogs[index] end
                end
                if protectedDynamicFunctions.IsPedInAnyVehicle(ped, false) then
                    local vehicle = protectedDynamicFunctions.GetVehiclePedIsIn(ped, false)
                    if vehicle and vehicle ~= 0 then
                        state.vehicle = {
                            model = Trusted.tostring(protectedDynamicFunctions.GetEntityModel(vehicle)),
                            speed = protectedDynamicFunctions.GetEntitySpeed(vehicle),
                            health = protectedDynamicFunctions.GetEntityHealth(vehicle),
                        }
                    end
                end
                if secureSend('live_state', state, 'normal') then
                    liveStateCounter = nextLiveStateCounter
                    local pendingCount = #pendingLiveStateDevLogs
                    local removeCount = Trusted.math.min(queuedDevLogCount, pendingCount)
                    local remaining = pendingCount - removeCount
                    for index = 1, remaining do
                        pendingLiveStateDevLogs[index] = pendingLiveStateDevLogs[index + removeCount]
                    end
                    for index = remaining + 1, pendingCount do pendingLiveStateDevLogs[index] = nil end
                end
            end)
            if nativeWatchExpectedEnabled then Trusted.clientProfiler.record('live-state', profileStartedAt) end
            if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end -- DEBUG-PROFILERSCOPE
        end
    end
end)

--- Requests a confirmed player ban from the server for validation + enforcement.
--- @param detectionType string one of the categories from CLAUDE.md (e.g. "Teleport", "NoClip")
--- @param reason string human-readable reason shown in the Panel's ban list
-- User-authored detections call the single public entry point `Wails.BanPlayer(type, reason)`.
-- The function still sends a validated detection report over the authenticated transport; the
-- server remains the only side that actually decides/enforces the ban.
-- Calls the private secureSend directly, NOT Transport.Send/Wails.Transport.Send. The watchdog
-- above only clears a rawset(Transport, "Send", noop) shadow once every
-- NATIVE_SLOT_GUARD_INTERVAL_MS (2000ms) - an attacker who sets the shadow, waits for exactly this
-- call to route through it, then clears the shadow again before the next tick would silently eat
-- every detection report and never show up as a lasting mismatch. Ordinary table/global shadowing
-- cannot touch secureSend; the debug-upvalue path is separately blocked and repaired below.
local trustedBanPlayerBody = function(detectionType, reason)
    -- The one-shot flags are derived state, not an authority of their own. Setting both mirror
    -- cells to true used to suppress every future detection without creating a witness because the
    -- watchdog only checked that the two values agreed. A legitimate latch always has an actual
    -- pending report entry, and an ACK removes that entry and both flags atomically.
    heartbeatTamperReason(true)
    local reportPending = #pendingDetectionReports > 0
    if detectionReportAlreadySent ~= reportPending
        or trustedDetectionReportAlreadySent ~= reportPending
    then
        detectionReportAlreadySent = reportPending
        trustedDetectionReportAlreadySent = reportPending
        if reportTamper then reportTamper('detection-report-state', 'latch-invariant') end
    end
    if not sessionToken then
        if detectionType == 'AntiTriggerClientEvent'
            and Trusted.type(reason) == 'string'
        then
            return setPreReadyMandatoryReport(reason)
        end
        return false
    end
    if detectionType ~= 'AntiCheatTamper'
        and detectionType ~= 'AntiTriggerClientEvent'
        and not clientFullyInitialized
    then
        return false
    end
    local reportId, isNewReport = notePendingDetectionReport(detectionType, reason)
    if not reportId then return false end
    if not isNewReport then return true end
    -- Own the aggregate pending latch as soon as this local finding exists. A transient/forced
    -- secureSend failure must not delete its independent heartbeat witness. Only an authenticated
    -- ACK for each exact id removes it; other findings can use the remaining bounded queue slots.
    detectionReportAlreadySent = true
    trustedDetectionReportAlreadySent = true
    secureSend('detection_report', {
        reportId = reportId,
        detectionType = detectionType,
        reason = reason,
        configRevision = detectionConfigRevision,
    }, 'critical')
    return true
end
-- Do not use LPH_NO_UPVALUES here: Luraph only permits that macro for Lua runtimes with
-- getfenv/setfenv, while FiveM runs Lua 5.4. These bodies are instead protected by the stable
-- upvalue baseline/recovery below, which works on the actual target runtime.
trustedWailsTable.BanPlayer = trustedBanPlayerBody
trustedBanPlayer = trustedWailsTable.BanPlayer
trustedDebugReferenceBaseline.banPlayerAuthorityA = trustedBanPlayer
trustedDebugReferenceBaseline.banPlayerAuthorityB = trustedBanPlayer
trustedDebugReferenceBaseline.banPlayerAuthorityC = trustedBanPlayer
trustedDebugReferenceBaseline.banPlayerAuthorityD = trustedBanPlayer
trustedDebugReferenceBaseline.banPlayerAuthorityE = trustedBanPlayer

--- Detections should check this before running their loop body, so a Panel-side toggle
--- (delivered at auth handshake) actually disables them without a resource restart.
-- Reads the private detectionConfig, never trustedWailsTable.DetectionConfig - see that variable's
-- declaration for why the public slot can never be trusted for this, even fully replaced.
local trustedIsEnabledBody = function(detectionType)
    if detectionConfig ~= trustedDetectionConfig then
        detectionConfig = trustedDetectionConfig
        if reportTamper then reportTamper('detection-config-upvalue', 'identity') end
    end
    -- Return the authenticated snapshot value, never a live table value which can be changed and
    -- restored between watchdog ticks. Only the requested key is repaired here; the periodic full
    -- scan still removes unrelated extras without adding an O(config-size) cost to 100 ms workers.
    local expected = Trusted.rawget(trustedDetectionConfigSnapshot, detectionType)
    if Trusted.rawget(trustedDetectionConfig, detectionType) ~= expected then
        Trusted.rawset(trustedDetectionConfig, detectionType, expected)
        if reportTamper then
            reportTamper('detection-config-upvalue', Trusted.tostring(detectionType))
        end
    end
    if detectionType == 'AntiCheatTamper' or detectionType == 'AntiVanity' then return true end
    if not clientFullyInitialized then return false end
    return expected == true
end
trustedWailsTable.IsEnabled = trustedIsEnabledBody
trustedIsEnabled = trustedWailsTable.IsEnabled
local isDetectionEnabled = function(detectionType)
    securityThreadPulses.gameplayDecision = securityThreadPulses.gameplayDecision + 1
    return trustedIsEnabledBody(detectionType)
end
-- `isDetectionEnabled` is the actual predicate every gameplay detector closes over. The public
-- Wails.IsEnabled slot and its private body were already guarded, but this small lexical forwarder
-- was not independently retained. An executor that changes just this upvalue could therefore make
-- every legacy detector return false while leaving the Panel-policy heartbeat fingerprint intact.
-- Keep an independent identity witness so that narrow local replacement is repaired and reported.
local trustedIsDetectionEnabled = isDetectionEnabled

-- Ped identity sample for the server-side cross-check. This is deliberately NOT part of the
-- display-only live_state snapshot: that one is documented as never usable for a detection, and a
-- witness the server adjudicates has to be its own authenticated message kind.
--
-- What it is for: AntiPedModelChange runs entirely in the client VM, so a hooked GetEntityModel
-- can simply keep reporting the old model and the detector never observes the swap at all. The
-- server reads the same ped over OneSync, where a mod menu in another process cannot reach. The
-- sequence number exists so the server adjudicates each sample at most once - its own sampler runs
-- faster than this cadence, and re-judging one stale sample twice would turn a single replication
-- skew into the two independent confirmations the lane requires.
--
-- Placed after trustedIsEnabledBody because it is the private, snapshot-backed enable check; the
-- raw detectionConfig table is repairable-but-writable between watchdog ticks.
threadRuntime.create(function()
    local sequence = 0
    while true do
        Trusted.Citizen.Wait(4000)
        if sessionToken and trustedIsEnabledBody('AntiPedModelChange') then
            Trusted.pcall(function()
                local ped = protectedDynamicFunctions.PlayerPedId()
                if Trusted.type(ped) ~= 'number' or ped == 0 then return end
                local model = protectedDynamicFunctions.GetEntityModel(ped)
                local netId = protectedDynamicFunctions.NetworkGetNetworkIdFromEntity(ped)
                if Trusted.type(model) ~= 'number' or model ~= Trusted.math.floor(model)
                    or Trusted.type(netId) ~= 'number' or netId ~= Trusted.math.floor(netId)
                then
                    return
                end
                sequence = sequence + 1
                secureSend('ped_identity', {
                    seq = Trusted.tostring(sequence),
                    model = Trusted.tostring(model),
                    netId = Trusted.tostring(netId),
                }, 'normal')
            end)
        end
    end
end)

-- Keep the compatibility table identity, but expose no introspection helper. The previous
-- GetFunctionSource closure captured the complete Trusted table as a single upvalue, making raw
-- debug primitives and Citizen.InvokeNative recoverable through a public function.
trustedWailsTable.Functions = {}
trustedFunctions = trustedWailsTable.Functions

-- Public function identity alone is insufficient: debug.setupvalue can rewrite a closure while
-- leaving `before == Wails.BanPlayer` true. This runtime verifier repairs both public bodies and
-- their mutable state if a pre-captured debug primitive bypasses the public debug wrappers above.
local function captureStableUpvalues(fn, excludedNames)
    local baseline = {}
    if Trusted.type(Trusted.debug.getupvalue) ~= 'function' then return baseline end
    for i = 1, 30 do
        local name, value = Trusted.debug.getupvalue(fn, i)
        if not name then break end
        if not excludedNames or not excludedNames[name] then
            baseline[i] = { name = name, value = value }
        end
    end
    return baseline
end

local publicClosureBaselines = {
    {
        label = 'BanPlayer',
        fn = trustedBanPlayer,
        -- These are legitimate live cells. Their current authoritative values are restored
        -- explicitly below; freezing the boot-time nil values here used to undo wails:init.
        upvalues = captureStableUpvalues(trustedBanPlayer, {
            sessionToken = true,
            secureSend = true,
            detectionReportAlreadySent = true,
            trustedDetectionReportAlreadySent = true,
            clientFullyInitialized = true,
            trustedClientFullyInitialized = true,
            detectionConfigRevision = true,
            trustedDetectionConfigRevision = true,
        }),
    },
    {
        label = 'heartbeatTamperReason',
        fn = heartbeatTamperReason,
        -- BanPlayer deliberately reaches the queue repairer. Baseline that nested closure too so
        -- replacing its private canonical-root upvalue cannot turn queue validation into an
        -- attacker-selected empty ledger while the public BanPlayer identity remains unchanged.
        -- Count and sequence pairs legitimately change on enqueue/ACK. Each has an independent
        -- mirror checked by the capsule ledger, so do not freeze them to their boot-time zero.
        upvalues = captureStableUpvalues(heartbeatTamperReason, {
            canonicalCount = true,
            canonicalCountMirror = true,
            canonicalSequence = true,
            canonicalSequenceMirror = true,
            sessionToken = true,
        }),
    },
    {
        label = 'IsEnabled',
        fn = trustedIsEnabled,
        -- detectionConfig is replaced whenever a valid server init/config update arrives.
        upvalues = captureStableUpvalues(trustedIsEnabled, {
            detectionConfig = true,
            trustedDetectionConfig = true,
            trustedDetectionConfigSnapshot = true,
            clientFullyInitialized = true,
            trustedClientFullyInitialized = true,
        }),
    },
    {
        label = 'isDetectionEnabled',
        fn = trustedIsDetectionEnabled,
        -- The decision pulse and the private IsEnabled body are both immutable dependencies. A
        -- changed result with the same function identity is just as dangerous as replacing the
        -- forwarder outright, so include both in the ordinary upvalue baseline.
        upvalues = captureStableUpvalues(trustedIsDetectionEnabled),
    },
    {
        label = 'secureSend',
        fn = trustedSecureSend,
        -- The session/browser fields legitimately change during wails:init and NUI recovery.
        -- All remaining dependencies (the private capability, SendNUI bridge and trusted type
        -- primitive) must never change; an upvalue swap here would otherwise silence every secure
        -- report while Wails.BanPlayer itself still has the correct function identity.
        upvalues = captureStableUpvalues(trustedSecureSend, {
            transportSessionId = true,
            transportEpoch = true,
            transportBrowserReady = true,
            transportBrowserCapability = true,
        }),
    },
    {
        label = 'chunkEnvironmentGuard',
        fn = chunkEnvironmentGuard,
        upvalues = captureStableUpvalues(chunkEnvironmentGuard),
    },
    {
        label = 'internalTriggerServerEvent',
        fn = internalTriggerServerEvent,
        upvalues = captureStableUpvalues(internalTriggerServerEvent),
    },
}

-- Share only name-to-index discovery within one non-yielding watchdog pass. Values are always
-- read live, including previously found cells; no layout or integrity verdict survives a tick.
local restoreNamedUpvalue = LPH_JIT_MAX(function(fn, functionName, targetName, expectedValue, scans)
    if Trusted.type(Trusted.debug.getupvalue) ~= 'function' then return true end
    if Trusted.type(fn) ~= 'function' then return false end
    local scan = scans[fn]
    if not scan then
        -- Function keys hold name indices; table keys hold their next unread index.
        scan = {}
        scans[scan] = 1
        scans[fn] = scan
    end
    local knownIndex = scan[targetName]
    for i = knownIndex or scans[scan], knownIndex or 30 do
        local readOk, name, value = Trusted.pcall(Trusted.debug.getupvalue, fn, i)
        if not readOk then return false end
        if knownIndex and name ~= targetName then return false end
        if not name then
            scans[scan] = 31
            return true
        end
        if not knownIndex then
            -- Keep the first occurrence, matching the original per-name search.
            if scan[name] == nil then scan[name] = i end
            scans[scan] = i + 1
        end
        if name == targetName then
            if value ~= expectedValue then
                if reportTamper then reportTamper('closure-upvalue', functionName .. '.' .. targetName) end
                if Trusted.type(Trusted.debug.setupvalue) ~= 'function' then return false end
                local repairOk = Trusted.pcall(Trusted.debug.setupvalue, fn, i, expectedValue)
                local verifyOk, verifyName, verifyValue =
                    Trusted.pcall(Trusted.debug.getupvalue, fn, i)
                return repairOk and verifyOk and verifyName == targetName and verifyValue == expectedValue
            end
            return true
        end
    end
    return true
end)

verifyTrustedPublicClosures = LPH_JIT_MAX(function()
    verifyTrustedDebugReferences()
    local executionContextOk = verifySecurityCoroutineContext('wails-watchdog')
    local closureIntegrityOk = true

    -- Repair shared lexical cells first. setupvalue on either private body updates the same cell
    -- every other Wails closure sees, which is why comparing only the public function is useless.
    if sessionToken ~= trustedSessionState.token then
        sessionToken = trustedSessionState.token
        if reportTamper then reportTamper('closure-upvalue', 'BanPlayer.sessionToken') end
    end
    if transportSessionId ~= trustedSessionState.transportSessionId then
        transportSessionId = trustedSessionState.transportSessionId
        if reportTamper then reportTamper('closure-upvalue', 'secureSend.transportSessionId') end
    end
    if transportEpoch ~= trustedSessionState.transportEpoch then
        transportEpoch = trustedSessionState.transportEpoch
        if reportTamper then reportTamper('closure-upvalue', 'secureSend.transportEpoch') end
    end
    if secureSend ~= trustedSecureSend then
        secureSend = trustedSecureSend
        if reportTamper then reportTamper('closure-upvalue', 'BanPlayer.secureSend') end
    end
    if detectionReportAlreadySent ~= trustedDetectionReportAlreadySent then
        detectionReportAlreadySent = trustedDetectionReportAlreadySent
        if reportTamper then reportTamper('closure-upvalue', 'BanPlayer.detectionReportAlreadySent') end
    end
    if clientFullyInitialized ~= trustedClientFullyInitialized then
        clientFullyInitialized = trustedClientFullyInitialized
        if reportTamper then reportTamper('closure-upvalue', 'IsEnabled.clientFullyInitialized') end
    end
    if isDetectionEnabled ~= trustedIsDetectionEnabled then
        isDetectionEnabled = trustedIsDetectionEnabled
        if reportTamper then reportTamper('closure-upvalue', 'legacy-gate.isDetectionEnabled') end
    end
    if trustedDetectionConfig ~= trustedSessionState.detectionConfig then
        trustedDetectionConfig = trustedSessionState.detectionConfig
        if reportTamper then reportTamper('closure-upvalue', 'IsEnabled.trustedDetectionConfig') end
    end
    if trustedDetectionConfigSnapshot ~= trustedSessionState.detectionConfigSnapshot then
        trustedDetectionConfigSnapshot = trustedSessionState.detectionConfigSnapshot
        if reportTamper then
            reportTamper('closure-upvalue', 'IsEnabled.trustedDetectionConfigSnapshot')
        end
    end
    if detectionConfig ~= trustedDetectionConfig then
        detectionConfig = trustedDetectionConfig
        if reportTamper then reportTamper('closure-upvalue', 'IsEnabled.detectionConfig') end
    end
    if detectionConfigRevision ~= trustedDetectionConfigRevision then
        detectionConfigRevision = trustedDetectionConfigRevision
        if reportTamper then reportTamper('closure-upvalue', 'BanPlayer.detectionConfigRevision') end
    end
    if gameplayProofRevision ~= trustedGameplayProofRevision then
        gameplayProofRevision = trustedGameplayProofRevision
        if reportTamper then reportTamper('closure-upvalue', 'heartbeat.gameplayProofRevision') end
    end
    if gameplayProofEnabled ~= trustedGameplayProofEnabled then
        gameplayProofEnabled = trustedGameplayProofEnabled
        if reportTamper then reportTamper('closure-upvalue', 'evidence.gameplayProofEnabled') end
    end

    local upvalueScans = {}
    closureIntegrityOk = restoreNamedUpvalue(
        trustedBanPlayerBody, 'BanPlayer', 'sessionToken', trustedSessionState.token, upvalueScans
    ) and closureIntegrityOk
    closureIntegrityOk = restoreNamedUpvalue(
        trustedBanPlayerBody, 'BanPlayer', 'secureSend', trustedSecureSend, upvalueScans
    ) and closureIntegrityOk
    closureIntegrityOk = restoreNamedUpvalue(
        trustedBanPlayerBody, 'BanPlayer', 'detectionReportAlreadySent', trustedDetectionReportAlreadySent, upvalueScans
    ) and closureIntegrityOk
    closureIntegrityOk = restoreNamedUpvalue(
        trustedBanPlayerBody,
        'BanPlayer',
        'trustedDetectionReportAlreadySent',
        trustedDetectionReportAlreadySent,
        upvalueScans
    ) and closureIntegrityOk
    closureIntegrityOk = restoreNamedUpvalue(
        trustedBanPlayerBody, 'BanPlayer', 'clientFullyInitialized', trustedClientFullyInitialized, upvalueScans
    ) and closureIntegrityOk
    closureIntegrityOk = restoreNamedUpvalue(
        trustedBanPlayerBody,
        'BanPlayer',
        'trustedClientFullyInitialized',
        trustedClientFullyInitialized,
        upvalueScans
    ) and closureIntegrityOk
    closureIntegrityOk = restoreNamedUpvalue(
        trustedBanPlayerBody, 'BanPlayer', 'detectionConfigRevision', trustedDetectionConfigRevision, upvalueScans
    ) and closureIntegrityOk
    closureIntegrityOk = restoreNamedUpvalue(
        trustedBanPlayerBody,
        'BanPlayer',
        'trustedDetectionConfigRevision',
        trustedDetectionConfigRevision,
        upvalueScans
    ) and closureIntegrityOk
    closureIntegrityOk = restoreNamedUpvalue(
        trustedIsEnabledBody, 'IsEnabled', 'detectionConfig', trustedDetectionConfig, upvalueScans
    ) and closureIntegrityOk
    closureIntegrityOk = restoreNamedUpvalue(
        trustedIsEnabledBody,
        'IsEnabled',
        'trustedDetectionConfig',
        trustedSessionState.detectionConfig,
        upvalueScans
    ) and closureIntegrityOk
    closureIntegrityOk = restoreNamedUpvalue(
        trustedIsEnabledBody,
        'IsEnabled',
        'trustedDetectionConfigSnapshot',
        trustedSessionState.detectionConfigSnapshot,
        upvalueScans
    ) and closureIntegrityOk
    closureIntegrityOk = restoreNamedUpvalue(
        trustedIsEnabledBody, 'IsEnabled', 'clientFullyInitialized', trustedClientFullyInitialized, upvalueScans
    ) and closureIntegrityOk
    closureIntegrityOk = restoreNamedUpvalue(
        trustedIsEnabledBody,
        'IsEnabled',
        'trustedClientFullyInitialized',
        trustedClientFullyInitialized,
        upvalueScans
    ) and closureIntegrityOk
    closureIntegrityOk = restoreNamedUpvalue(
        trustedSecureSend,
        'secureSend',
        'transportSessionId',
        trustedSessionState.transportSessionId,
        upvalueScans
    ) and closureIntegrityOk
    closureIntegrityOk = restoreNamedUpvalue(
        trustedSecureSend,
        'secureSend',
        'transportEpoch',
        trustedSessionState.transportEpoch,
        upvalueScans
    ) and closureIntegrityOk
    closureIntegrityOk = restoreNamedUpvalue(
        heartbeatTamperReason,
        'heartbeatTamperReason',
        'sessionToken',
        trustedSessionState.token,
        upvalueScans
    ) and closureIntegrityOk

    -- Restore in-place edits such as `for k in pairs(config) do config[k] = false end`.
    for key, expected in Trusted.next, trustedDetectionConfigSnapshot do
        if Trusted.rawget(trustedDetectionConfig, key) ~= expected then
            Trusted.rawset(trustedDetectionConfig, key, expected)
            if reportTamper then reportTamper('detection-config-upvalue', Trusted.tostring(key)) end
        end
    end
    for key in Trusted.next, trustedDetectionConfig do
        if Trusted.rawget(trustedDetectionConfigSnapshot, key) == nil then
            Trusted.rawset(trustedDetectionConfig, key, nil)
            if reportTamper then reportTamper('detection-config-upvalue', Trusted.tostring(key)) end
        end
    end

    -- Verify every upvalue exposed by the public functions themselves. Normal callers cannot
    -- introspect these (debug APIs are guarded above); this closes the pre-captured-debug case.
    if Trusted.type(Trusted.debug.getupvalue) == 'function' then
        for i = 1, #publicClosureBaselines do
            local closure = publicClosureBaselines[i]
            for index, expected in Trusted.next, closure.upvalues do
                local readOk, currentName, currentValue =
                    Trusted.pcall(Trusted.debug.getupvalue, closure.fn, index)
                if not readOk or currentName ~= expected.name or currentValue ~= expected.value then
                    if reportTamper then
                        local context = expected.name == '_ENV'
                            and 'critical-closure-environment'
                            or 'public-closure-upvalue'
                        reportTamper(context, closure.label .. '.' .. Trusted.tostring(expected.name))
                    end
                    local repairOk = false
                    if readOk
                        and currentName == expected.name
                        and Trusted.type(Trusted.debug.setupvalue) == 'function'
                    then
                        repairOk = Trusted.pcall(Trusted.debug.setupvalue, closure.fn, index, expected.value)
                        local verifyOk, verifyName, verifyValue =
                            Trusted.pcall(Trusted.debug.getupvalue, closure.fn, index)
                        repairOk = repairOk
                            and verifyOk
                            and verifyName == expected.name
                            and verifyValue == expected.value
                    end
                    if not repairOk then closureIntegrityOk = false end
                end
            end
        end
    end

    local hookOk = clearCurrentDebugHook('wails-watchdog')
    return executionContextOk and hookOk and closureIntegrityOk
end)

-- ----------------------------------------------------------------------------
-- [3/3] Client WebRTC glue — thin relay between the NUI page (web/ui.js) and the
-- server webrtc section. Never touches the WebRTC/WebGL logic itself, just moves
-- JSON both directions across the NUI boundary. Routed through Wails.Native.
-- ----------------------------------------------------------------------------

local webrtcBrowserCapability = nil
local webrtcBrowserCandidate = nil
local webrtcBrowserChallenge = nil
local webrtcBrowserChallengeCounter = 0

local function sendWebrtcNuiMessage(message)
    if Trusted.type(webrtcBrowserCapability) ~= 'string' or Trusted.type(message) ~= 'table' then
        return false
    end
    message.browserCapability = webrtcBrowserCapability
    return internalSendNUIMessage(message)
end

internalRegisterNetEvent(AUTHORITATIVE_CLIENT_EVENTS.gameplayProofUpdate)
internalAddEventHandler(AUTHORITATIVE_CLIENT_EVENTS.gameplayProofUpdate, function(token, revision, enabled)
    if not isAuthoritativeServerEvent('gameplay-proof-update') or token ~= sessionToken then return end
    if not isValidPolicyRevision(revision) or Trusted.type(enabled) ~= 'boolean' then
        Trusted.ReportClientProtocolFailure('invalid-gameplay-proof')
        return
    end
    if revision < gameplayProofRevision then return end
    if revision == gameplayProofRevision and enabled ~= gameplayProofEnabled then
        Trusted.ReportClientProtocolFailure('gameplay-proof-revision-collision')
        return
    end
    gameplayProofEnabled = enabled
    trustedGameplayProofEnabled = enabled
    gameplayProofRevision = revision
    trustedGameplayProofRevision = revision
    if Trusted.type(webrtcBrowserCapability) == 'string' then
        sendWebrtcNuiMessage({ type = 'gameplay_proof_config', data = { enabled = enabled } })
    end
end)

local function issueWebrtcBrowserChallenge(candidate)
    if transportBrowserReady ~= true
        or Trusted.type(transportBrowserCapability) ~= 'string'
        or Trusted.type(sessionToken) ~= 'string'
        or Trusted.type(transportSessionId) ~= 'string'
        or Trusted.type(transportEpoch) ~= 'number'
    then
        return false
    end
    local now = readClientTimer()
    if Trusted.type(webrtcBrowserChallenge) == 'table' then
        local age = (now - webrtcBrowserChallenge.issuedAt) % 4294967296
        if age <= 2000 and webrtcBrowserCandidate ~= candidate then return false end
    end
    webrtcBrowserChallengeCounter = webrtcBrowserChallengeCounter + 1
    webrtcBrowserCandidate = candidate
    local challengeValue = Trusted.string.format(
        '%s:%d:%s:%s:%s:%d',
        transportSessionId,
        transportEpoch,
        sessionToken,
        transportBrowserCapability,
        candidate,
        webrtcBrowserChallengeCounter
    )
    webrtcBrowserChallenge = {
        value = challengeValue,
        issuedAt = now,
        attempts = 0,
        sessionId = transportSessionId,
        epoch = transportEpoch,
    }
    internalSendNUIMessage({
        type = 'webrtc_capability_challenge',
        browserCapability = candidate,
        data = { challenge = challengeValue },
    })
    return true
end

internalRegisterNUICallback('webrtc_browser_ready', function(data, cb)
    if Trusted.type(data) ~= 'table'
        or Trusted.type(data.browserCapability) ~= 'string'
        or #data.browserCapability ~= 64
        or not Trusted.string.match(data.browserCapability, '^[0-9a-f]+$')
    then
        cb({ success = false, error = 'invalid_browser_capability' })
        return
    end
    if not issueWebrtcBrowserChallenge(data.browserCapability) then
        cb({ success = false, error = 'transport_browser_pending' })
        return
    end
    cb({ success = true, challengePosted = true })
end)

internalRegisterNUICallback('webrtc_browser_confirm', function(data, cb)
    local challenge = webrtcBrowserChallenge
    local challengeAge = Trusted.type(challenge) == 'table'
        and (readClientTimer() - challenge.issuedAt) % 4294967296 or 4294967295
    if Trusted.type(data) ~= 'table' or Trusted.type(challenge) ~= 'table'
        or data.browserCapability ~= webrtcBrowserCandidate
        or Trusted.type(data.challenge) ~= 'string'
        or data.challenge ~= challenge.value
        or challengeAge > 2000
        or challenge.sessionId ~= transportSessionId
        or challenge.epoch ~= transportEpoch
        or challenge.attempts >= 3
    then
        if Trusted.type(challenge) == 'table' then
            challenge.attempts = challenge.attempts + 1
            if challenge.attempts >= 3 or challengeAge > 2000 then
                webrtcBrowserCandidate = nil
                webrtcBrowserChallenge = nil
            end
        end
        cb({ success = false, error = 'invalid_browser_challenge' })
        return
    end
    webrtcBrowserCapability = webrtcBrowserCandidate
    webrtcBrowserCandidate = nil
    webrtcBrowserChallenge = nil
    cb({ success = true })
end)

internalRegisterNUICallback('webrtc_event', function(data, cb)
    if Trusted.type(data) ~= 'table'
        or Trusted.type(webrtcBrowserCapability) ~= 'string'
        or data.browserCapability ~= webrtcBrowserCapability
        or Trusted.type(data.eventType) ~= 'string'
        or #data.eventType < 1
        or #data.eventType > 64
        or Trusted.type(data.data) ~= 'table'
    then
        cb({ success = false, error = 'invalid_payload' })
        return
    end
    local sent = secureSend('webrtc_client_event', { eventType = data.eventType, data = data.data }, 'normal')
    cb(sent and { success = true } or { success = false, error = 'transport_unavailable' })
end)

-- Evidence clips are created by the NUI's local ring buffer only after the server asks for a
-- capture as part of a pending ban. The NUI never receives a target player id: FXServer's event
-- `source` remains the authoritative identity on the server-side upload path.
-- Note: this can only ever confirm that TriggerServerEvent was actually called, not that FXServer
-- accepted the resulting network event - a payload big enough to overflow the reliable-event size
-- ceiling still fires this callback with success = true, since that failure happens beneath Lua's
-- visibility (see AGENTS.md's evidence-upload debugging history). What this DOES fix: the
-- callback used to report success = true unconditionally even when the `if` below was false and
-- TriggerServerEvent was never called at all (no SessionToken yet, or a malformed NUI payload) -
-- ui.js had no way to tell "sent, might have been dropped" apart from "never sent", which cost
-- real debugging time chasing the wrong half of the pipeline.
internalRegisterNUICallback('evidence_dev_log', function(data, cb)
    if Trusted.type(data) ~= 'table'
        or Trusted.type(webrtcBrowserCapability) ~= 'string'
        or data.browserCapability ~= webrtcBrowserCapability
        or Trusted.type(data.message) ~= 'string'
        or #data.message < 1
        or #data.message > 480
    then
        cb({ success = false, error = 'invalid_payload' })
        return
    end
    local message = Trusted.string.gsub(data.message, '[%z\r\n]', ' ')
    queueLiveStateDevLog('dev', 'evidence: ' .. message)
    cb({ success = true })
end)

internalRegisterNUICallback('evidence_upload', function(data, cb)
    local isCaptureAbort = Trusted.type(data) == 'table' and data.phase == 'abort'
    if not gameplayProofEnabled and not isCaptureAbort then
        cb({ success = false, error = 'gameplay_proof_disabled' })
        return
    end
    if not sessionToken then
        cb({ success = false, error = 'no_session_token' })
        return
    end
    if Trusted.type(data) ~= 'table'
        or Trusted.type(webrtcBrowserCapability) ~= 'string'
        or data.browserCapability ~= webrtcBrowserCapability
        or Trusted.type(data.sendReceipt) ~= 'string'
        or #data.sendReceipt ~= 32
        or Trusted.string.match(data.sendReceipt, '^[0-9a-f]+$') == nil
    then
        cb({ success = false, error = 'invalid_payload' })
        return
    end
    -- `sendReceipt` is local browser/Lua backpressure metadata, never part of the authenticated
    -- server payload. The browser waits for ui.js to finish WebCrypto + the NUI packet callback
    -- before posting the next chunk, so a bounded queue cannot silently discard evidence.
    local payload = {
        captureId = data.captureId,
        phase = data.phase,
        mimeType = data.mimeType,
        chunkIndex = data.chunkIndex,
        chunkBase64 = data.chunkBase64,
        totalChunks = data.totalChunks,
        failureCode = data.failureCode,
    }
    local sent = secureSend('evidence_upload', payload, 'bulk', nil, data.sendReceipt, 'latent')
    cb(sent and { success = true } or { success = false, error = 'transport_unavailable' })
end)

secureControlHandlers.evidence_upload_ack = function(data)
    if Trusted.type(data.captureId) ~= 'string'
        or #data.captureId > 128
        or Trusted.string.match(data.captureId, '^%d+%-%d+%-%d+$') == nil
        or Trusted.type(data.nextChunk) ~= 'number'
        or data.nextChunk ~= Trusted.math.floor(data.nextChunk)
        -- Zero acknowledges the locally durable begin phase. Positive values acknowledge the
        -- next chunk index, so ui.js never lets separate latent transfers overtake each other.
        -- Keep this aligned with the server/browser 4MiB / 16KiB contract: a valid capture may
        -- finish at nextChunk 256, especially for a five-second 720p/40fps high-motion clip.
        or data.nextChunk < 0
        or data.nextChunk > 256
    then
        return false, 'invalid_evidence_upload_ack'
    end
    return sendWebrtcNuiMessage({
        type = 'evidence_upload_ack',
        data = {
            captureId = data.captureId,
            nextChunk = data.nextChunk,
        },
    })
end

secureControlHandlers.evidence_capture = function(data)
    if not gameplayProofEnabled then return false, 'gameplay_proof_disabled' end
    if Trusted.type(data.captureId) ~= 'string' or #data.captureId > 128 then return false, 'invalid_capture_id' end
    return sendWebrtcNuiMessage({ type = 'capture_evidence', data = { captureId = data.captureId } })
end

secureControlHandlers.webrtc_start_stream = function(data)
    return sendWebrtcNuiMessage({ type = 'start_stream', data = {
        streamId = data.streamId,
        iceServers = data.iceServers,
        probeId = data.probeId,
    } })
end

secureControlHandlers.webrtc_offer = function(data)
    return sendWebrtcNuiMessage({ type = 'webrtc_offer', data = { offer = data.offer, streamId = data.streamId } })
end

secureControlHandlers.webrtc_ice_candidate = function(data)
    return sendWebrtcNuiMessage({ type = 'webrtc_ice_candidate', data = { candidate = data.candidate, streamId = data.streamId } })
end

secureControlHandlers.webrtc_stop_stream = function(data)
    return sendWebrtcNuiMessage({ type = 'stop_stream', data = { streamId = data.streamId } })
end

-- Session toast. Cosmetic mirror of the server's bootstrap admission: 'loading' while the player
-- sits in the spawn solo bucket, 'admitted' once server.lua released them into their real routing
-- bucket. Deliberately NOT gated on gameplayProofEnabled or any capability — it drives no capture,
-- reads no state and returns no value to the server, so a client that drops or fakes it changes
-- nothing. Admission itself stays server-authoritative in server.lua's spawn isolation.
secureControlHandlers.session_gate = function(data)
    if data.phase ~= 'loading' and data.phase ~= 'admitted' and data.phase ~= 'hidden' then
        return false, 'invalid_phase'
    end
    -- `phase` alone cannot carry this: with WailsConnectionLogs disabled both the loading and the
    -- release send arrive as 'hidden', so the cosmetic string is not a usable admission signal.
    -- The separate flag is, and it is set once per session - a later frame cannot revoke it.
    --
    -- Only reachable from an authenticated, session-bound control frame, so this cannot be forged.
    -- It can be withheld by a fully controlled client, which is why the consumer caps the wait
    -- instead of blocking on it forever.
    if data.admitted == true and trustedSessionState.sessionAdmittedAt == 0 then
        local timerOk, admittedAt = Trusted.pcall(privatePinnedNative('GetGameTimer'))
        if timerOk and Trusted.type(admittedAt) == 'number' then
            trustedSessionState.sessionAdmittedAt = admittedAt % 4294967296
        end
    end
    return internalSendNUIMessage({ type = 'wails_session_toast', phase = data.phase })
end

-- Private Panel message. It arrives inside the same authenticated per-player control session as
-- the join toast and WebRTC commands, then crosses only the local client -> NUI boundary. This is
-- cosmetic and has no client acknowledgement that could influence server-side state.
secureControlHandlers.admin_message = function(data)
    if Trusted.type(data.sender) ~= 'string'
        or #data.sender < 1
        or #data.sender > 64
        or Trusted.string.find(data.sender, '[%c]')
        or Trusted.string.find(data.sender, '%S') == nil
    then
        return false, 'invalid_sender'
    end
    if Trusted.type(data.message) ~= 'string'
        or #data.message < 1
        or #data.message > 300
        or Trusted.string.find(data.message, '[%c]')
        or Trusted.string.find(data.message, '%S') == nil
    then
        return false, 'invalid_message'
    end
    return internalSendNUIMessage({
        type = 'wails_admin_message',
        sender = data.sender,
        message = data.message,
    })
end

-- Ban/kick overlay for trusted staff. Recipient selection happens exclusively on the FXServer via
-- the live Wails.Bypass ACE; this client only validates the authenticated control payload and
-- mirrors it into its own NUI. No acknowledgement can influence the enforcement that already ran.
secureControlHandlers.ban_notify = function(data)
    if data.action ~= 'ban' and data.action ~= 'kick' then return false, 'invalid_action' end
    if Trusted.type(data.player) ~= 'string'
        or #data.player < 1
        or #data.player > 256
        or Trusted.string.find(data.player, '[%c]')
        or Trusted.string.find(data.player, '%S') == nil
    then
        return false, 'invalid_player'
    end
    if Trusted.type(data.reason) ~= 'string'
        or #data.reason < 1
        or #data.reason > 256
        or Trusted.string.find(data.reason, '[%c]')
        or Trusted.string.find(data.reason, '%S') == nil
    then
        return false, 'invalid_reason'
    end
    if Trusted.type(data.occurredAt) ~= 'number'
        or data.occurredAt ~= Trusted.math.floor(data.occurredAt)
        or data.occurredAt < 0
        or data.occurredAt > 4102444800
    then
        return false, 'invalid_occurred_at'
    end
    return internalSendNUIMessage({
        type = 'wails_ban_notify',
        action = data.action,
        player = data.player,
        reason = data.reason,
        occurredAt = data.occurredAt,
    })
end

-- ----------------------------------------------------------------------------
-- [4/4] Native value watcher — Panel-triggered, admin/dev-only diagnostic tool.
--
-- Watches a large, best-effort list of read-only client-side Is*/Get*(ped/player) natives and
-- reports every value CHANGE (not every value) to the server — e.g. IsPedFalling flipping
-- false -> true. This client NEVER starts watching itself: it only ever runs after the server
-- targets it through the source-checked, session-token- and revision-bound native-watch event,
-- which the server only ever sends in response to a Panel action gated there to Wails staff/admin.
--
-- GAME NATIVE READS USE PRIVATE PINNED REFERENCES. FiveM normally resolves them lazily through
-- `_G.__index`, so they are absent from pairs(_G). The bootstrap explicitly resolves every name
-- below into protectedDynamicFunctions. The watcher calls that private table directly; it does not
-- re-read either the mutable raw global slot or the public Wails.Native proxy on each sample.
-- This still cannot detect an engine-level native dispatcher hook below Lua; server-authoritative
-- OneSync remains necessary.
--
-- Single-context (ped, playerId) natives only — no arbitrary/unknown arguments, so nothing here can
-- reference an invalid handle and crash the client. A couple of natives that need one extra FIXED
-- constant (e.g. IsPedArmed's weapon-type bitmask) are wrapped the same way. Best-effort: some of
-- these may not exist on a given build; buildAvailableNativeWatchList() below silently drops any
-- entry whose native isn't a function at watch-start, and every call is still pcall-guarded on top
-- of that (a wrong signature just means that one entry never contributes a value, never a crash).
local NATIVE_WATCH_LIST = {
    -- Movement / locomotion
    { name = 'IsPedFalling', context = 'ped' },
    { name = 'IsPedRagdoll', context = 'ped' },
    { name = 'IsPedRunning', context = 'ped' },
    { name = 'IsPedSprinting', context = 'ped' },
    { name = 'IsPedStrafing', context = 'ped' },
    { name = 'IsPedWalking', context = 'ped' },
    { name = 'IsPedStopped', context = 'ped' },
    { name = 'IsPedSwimming', context = 'ped' },
    { name = 'IsPedSwimmingUnderWater', context = 'ped' },
    { name = 'IsPedJumping', context = 'ped' },
    { name = 'IsPedDiving', context = 'ped' },
    { name = 'IsPedClimbing', context = 'ped' },
    { name = 'IsPedVaulting', context = 'ped' },
    { name = 'IsPedOnFoot', context = 'ped' },
    { name = 'IsPedOnVehicle', context = 'ped' },
    { name = 'IsPedInParachuteFreeFall', context = 'ped' },
    { name = 'IsPedInFlyingVehicle', context = 'ped' },
    { name = 'IsPedDucking', context = 'ped' },
    { name = 'IsPedGettingUp', context = 'ped' },
    { name = 'IsPedGettingIntoAVehicle', context = 'ped' },

    -- Combat / weapon state
    { name = 'IsPedShooting', context = 'ped' },
    { name = 'IsPedReloading', context = 'ped' },
    { name = 'IsPedInMeleeCombat', context = 'ped' },
    { name = 'IsPedDoingDriveby', context = 'ped' },
    { name = 'IsPedAimingFromCover', context = 'ped' },
    { name = 'IsPedInCover', context = 'ped' },
    { name = 'IsPedArmed', context = 'ped', extra = 7 }, -- 7 = all weapon types bitmask
    { name = 'IsPedCurrentWeaponSilenced', context = 'ped' },
    { name = 'IsPedGoingIntoCover', context = 'ped' },
    { name = 'IsPlayerFreeAiming', context = 'playerId' },
    { name = 'IsPlayerTargettingAnything', context = 'playerId' },

    -- Health / status
    { name = 'IsPedDeadOrDying', context = 'ped', extra = true },
    { name = 'IsEntityDead', context = 'ped' },
    { name = 'IsPedFatallyInjured', context = 'ped' },
    { name = 'IsPedInjured', context = 'ped' },
    { name = 'IsPedHuman', context = 'ped' },
    { name = 'IsPedCuffed', context = 'ped' },
    { name = 'IsPedBeingArrested', context = 'ped' },
    { name = 'IsPedBeingJacked', context = 'ped' },
    { name = 'IsPedJacking', context = 'ped' },
    { name = 'IsEntityInvincible', context = 'ped' },

    -- Vehicle-related
    { name = 'IsPedInAnyVehicle', context = 'ped', extra = false },
    { name = 'IsPedInAnyPoliceVehicle', context = 'ped' },
    { name = 'IsPedInAnyHeli', context = 'ped' },
    { name = 'IsPedInAnyPlane', context = 'ped' },
    { name = 'IsPedInAnyBoat', context = 'ped' },
    { name = 'IsPedInAnySub', context = 'ped' },
    { name = 'IsPedInAnyTaxi', context = 'ped' },
    { name = 'IsPedHangingOnToVehicle', context = 'ped' },
    { name = 'IsPedOnMount', context = 'ped' },

    -- Camera (client-only — no server equivalent, still useful telemetry)
    { name = 'IsAimCamActive' },
    { name = 'IsFirstPersonAimCamActive' },
    { name = 'IsGameplayCamRendering' },

    -- Numeric getters (still worth diffing on change)
    { name = 'GetEntityHealth', context = 'ped' },
    { name = 'GetPedArmour', context = 'ped' },
    { name = 'GetEntitySpeed', context = 'ped' },
    { name = 'GetSelectedPedWeapon', context = 'ped', stringify = true },
}

local NATIVE_WATCH_INTERVAL_MS = 250
-- Was a hardcoded `false` that needed an edit and a rebuild to flip, and printed into the player's
-- own F8 console where no operator would ever see it. It follows the server's DEV switch now, and
-- its output goes through devLog into the same lane as every other client diagnostic.

-- Must stay in lockstep with the server and ingress schemas. A fresh watch contains 57
-- readable values on the current list, so its baseline is delivered in two bounded frames.
local NATIVE_WATCH_MAX_CHANGES_PER_REPORT = 50
-- Browser WebSocket state is intentionally not persisted. Re-announce a bounded full baseline so
-- a dashboard that reconnects after a short network blip gets a complete feed again without an
-- operator having to stop/start the watcher or wait for a value to change.

local nativeWatchAvailable = nil -- built lazily on first start; entries confirmed to exist on this build
local nativeWatchBaseline = {}
local nativeWatchRunning = false
local nativeWatchTickCount = 0

local function buildAvailableNativeWatchList()
    local available = {}
    local missing = {}
    for _, entry in Trusted.ipairs(NATIVE_WATCH_LIST) do
        -- The bootstrap pinned available protected game natives into `_G`, so this lookup verifies
        -- that this build supplied the native and that the watch entry can safely run.
        if Trusted.type(protectedDynamicFunctions[entry.name]) == 'function' then
            Trusted.table.insert(available, entry)
        else
            Trusted.table.insert(missing, entry.name)
        end
    end
    -- Native-watch test prints, silenced 2026-07-23 (was previously deliberately not gated behind
    -- DEV - kept as comments rather than deleted in case the count is needed again to debug
    -- native-watch reporting nothing).
    -- print(('^3[Wails]^7 native-watch: %d/%d natives available'):format(#available, #NATIVE_WATCH_LIST))
    -- if #missing > 0 then
    --     print('^3[Wails]^7 native-watch: unavailable -> ' .. table.concat(missing, ', '))
    -- end
    return available
end

setNativeWatchEnabled = function(enabled)
    if not enabled then
        Trusted.clientProfiler.reset()
        -- Retain a monotonic policy-generation diagnostic while disarming the one fixed worker.
        -- No replacement worker is created: fast disable/enable transitions therefore cannot leave
        -- two overlapping native-watch loops alive.
        securityThreadPulses.nativeWatchGeneration = securityThreadPulses.nativeWatchGeneration + 1
        nativeWatchRunning = false
        nativeWatchBaseline.__snapshotInProgress = false
        nativeWatchBaseline.__snapshotStartPending = false
        nativeWatchBaseline.__nextResyncAt = 0
        return true
    end
    if nativeWatchRunning then return true end -- already running

    securityThreadPulses.nativeWatchGeneration = securityThreadPulses.nativeWatchGeneration + 1
    nativeWatchRunning = true
    Trusted.clientProfiler.reset()
    -- A watcher that only reports later transitions is indistinguishable from a broken transport
    -- while the player is idle. Keep its initial readings as a bounded, transport-retryable
    -- snapshot (entries omit `from`) so the Panel can confirm both activation and the native
    -- surface immediately. Subsequent entries retain the normal from -> to delta form.
    nativeWatchBaseline = { __pending = {} }
    nativeWatchTickCount = 0
    nativeWatchBaseline.__snapshotInProgress = true
    nativeWatchBaseline.__snapshotStartPending = true
    nativeWatchBaseline.__nextResyncAt = 0
    if not nativeWatchAvailable then
        nativeWatchAvailable = buildAvailableNativeWatchList()
    end
    return true
end

-- One fixed watcher is registered before CreateThread is sealed. Policy changes only arm/disarm
-- this coroutine and reset its bounded snapshot state; they never expose a reusable post-boot
-- scheduler capability or create overlapping generations after a fast disable/enable transition.
threadRuntime.create(function()
    while true do
        -- Staff diagnostic. Unarmed - which is every ordinary client - this loop used to wake four
        -- times a second purely to test one boolean, making it one of the most frequent threads in
        -- the resource for no work at all. Idling at 1000ms is safe against the pulse contract:
        -- the pulse is only bumped inside the armed branch below, and the server drops the
        -- expectation entirely while native-watch is off (nativeWatchPulse = nil). Arming is
        -- noticed within one idle interval, so the first pulse lands ~1.25s in, against the
        -- server's 6000ms HEARTBEAT_NATIVE_WATCH_PULSE_TIMEOUT_MS.
        if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end -- DEBUG-PROFILERSCOPE
        Trusted.Citizen.Wait(nativeWatchRunning and NATIVE_WATCH_INTERVAL_MS or 1000)
        -- Trusted.threadPrint('nativeWatch') -- DEBUG-THREADPRINT
        if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin('nativeWatch') end -- DEBUG-PROFILERSCOPE
        if nativeWatchRunning then
            local profileStartedAt = readClientTimer()
            local nativeWatchContextOk = clearCurrentDebugHook('native-watch')
                and verifySecurityCoroutineContext('native-watch')
            nativeWatchTickCount = nativeWatchTickCount + 1

            -- pcall around the whole tick: a single misbehaving native/metatable must not be able
            -- to kill this loop (or, worse, propagate into an uncaught client-side error).
            local tickOk, tickError = Trusted.pcall(LPH_JIT_MAX(function()
                -- PlayerPedId/PlayerId are game natives too (bare, same reasoning as the watch list).
                local ctx = {
                    ped = protectedDynamicFunctions.PlayerPedId(),
                    playerId = protectedDynamicFunctions.PlayerId(),
                }
                local changes = {}
                local pending = nativeWatchBaseline.__pending
                local callErrors = 0
                for _, entry in Trusted.ipairs(nativeWatchAvailable) do
                    -- Read the live private slot; only string conversion needs a Lua callback.
                    local fn = protectedDynamicFunctions[entry.name]
                    local callOk, value = true, nil
                    if entry.stringify then
                        callOk, value = Trusted.pcall(function()
                            if Trusted.type(fn) ~= 'function' then return Trusted.tostring(nil) end
                            return Trusted.tostring(fn(ctx[entry.context]))
                        end)
                    elseif Trusted.type(fn) == 'function' then
                        if entry.context then
                            if entry.extra ~= nil then
                                callOk, value = Trusted.pcall(fn, ctx[entry.context], entry.extra)
                            else
                                callOk, value = Trusted.pcall(fn, ctx[entry.context])
                            end
                        else
                            callOk, value = Trusted.pcall(fn)
                        end
                    end
                    if callOk then
                        local prev = nativeWatchBaseline[entry.name]
                        if prev == nil then
                            nativeWatchBaseline[entry.name] = value
                            -- `to` is mandatory at every downstream boundary. Ignore a native
                            -- with no usable return value instead of queuing an invalid JSON entry.
                            if value ~= nil then
                                Trusted.table.insert(pending, { native = entry.name, to = value })
                            end
                        elseif value ~= prev then
                            Trusted.table.insert(changes, { native = entry.name, from = prev, to = value })
                            nativeWatchBaseline[entry.name] = value
                        end
                    elseif clientDevMode then
                        callErrors = callErrors + 1
                    end
                end
                if clientDevMode and (nativeWatchTickCount == 1 or #changes > 0 or callErrors > 0) then
                    Trusted.devLog(Trusted.string.format('native-watch tick=%d ped=%s changes=%d callErrors=%d',
                        nativeWatchTickCount, Trusted.tostring(ctx.ped), #changes, callErrors
                    ))
                end
                for _, change in Trusted.ipairs(changes) do
                    Trusted.table.insert(pending, change)
                end
                local now = readClientTimer()
                if not nativeWatchBaseline.__snapshotInProgress
                    and (nativeWatchBaseline.__nextResyncAt == 0
                        or (now - nativeWatchBaseline.__nextResyncAt) % 4294967296 < 2147483648)
                then
                    nativeWatchBaseline.__snapshotInProgress = true
                    nativeWatchBaseline.__snapshotStartPending = true
                    for _, entry in Trusted.ipairs(nativeWatchAvailable) do
                        local value = nativeWatchBaseline[entry.name]
                        if value ~= nil then
                            Trusted.table.insert(pending, { native = entry.name, to = value })
                        end
                    end
                end
                if #pending > 0 and sessionToken then
                    local count = Trusted.math.min(#pending, NATIVE_WATCH_MAX_CHANGES_PER_REPORT)
                    local report = {}
                    for index = 1, count do report[index] = pending[index] end
                    local snapshot = nativeWatchBaseline.__snapshotInProgress
                    local snapshotStart = snapshot and nativeWatchBaseline.__snapshotStartPending
                    if clientDevMode then
                        Trusted.devLog(Trusted.string.format('native-watch sending %d change(s)', count))
                    end
                    if secureSend('native_watch', {
                        changes = report,
                        snapshot = snapshot,
                        snapshotStart = snapshotStart,
                    }, 'normal') then
                        local pendingCount = #pending
                        local removeCount = Trusted.math.min(count, pendingCount)
                        local remaining = pendingCount - removeCount
                        for index = 1, remaining do pending[index] = pending[index + removeCount] end
                        for index = remaining + 1, pendingCount do pending[index] = nil end
                        if snapshot then
                            nativeWatchBaseline.__snapshotStartPending = false
                            if #pending == 0 then
                                nativeWatchBaseline.__snapshotInProgress = false
                                nativeWatchBaseline.__nextResyncAt = (now + 15000) % 4294967296
                            end
                        end
                    end
                elseif nativeWatchBaseline.__snapshotInProgress and #pending == 0 then
                    nativeWatchBaseline.__snapshotInProgress = false
                    nativeWatchBaseline.__snapshotStartPending = false
                    nativeWatchBaseline.__nextResyncAt = (now + 15000) % 4294967296
                elseif #pending > 0 and clientDevMode then
                    Trusted.devLog('native-watch has pending changes but no session token')
                end
            end))
            if clientDevMode and not tickOk then
                Trusted.devLog(Trusted.string.format('native-watch tick failed: %s', Trusted.tostring(tickError)))
            elseif tickOk and nativeWatchContextOk then
                securityThreadPulses.nativeWatch = securityThreadPulses.nativeWatch + 1
            end
            Trusted.clientProfiler.record('native-watch', profileStartedAt)
        end
    end
end)

-- Do not accept this security-relevant switch back from the NUI plaintext-control callback. The
-- browser legitimately sees decrypted control messages, so a manipulated page could otherwise
-- call the same callback directly and stop the watcher. Only the actual server net source, current
-- session token and a monotonic revision may change it.
internalRegisterNetEvent(AUTHORITATIVE_CLIENT_EVENTS.nativeWatchUpdate)
internalAddEventHandler(AUTHORITATIVE_CLIENT_EVENTS.nativeWatchUpdate, function(token, revision, enabled)
    if not isAuthoritativeServerEvent('native-watch-update') or token ~= sessionToken then return end
    if Trusted.type(revision) ~= 'number'
        or revision ~= Trusted.math.floor(revision)
        or revision < 1
        or revision > 1000000000000
        or Trusted.type(enabled) ~= 'boolean'
    then
        Trusted.ReportClientProtocolFailure('invalid-native-watch-update')
        return
    end
    if revision < nativeWatchRevision then return end
    if revision == nativeWatchRevision then
        if enabled ~= nativeWatchExpectedEnabled then
            Trusted.ReportClientProtocolFailure('native-watch-revision-collision')
        end
        return
    end

    nativeWatchRevision = revision
    nativeWatchExpectedEnabled = enabled
    Trusted.profilingActive = enabled == true
    if not setNativeWatchEnabled(enabled) then
        Trusted.ReportClientProtocolFailure('native-watch-state-rejected')
    end
end)

-- ----------------------------------------------------------------------------
-- Native invariant engine (telemetry-only until its legitimate-state matrix passes live).
--
-- Each rotating rule captures every value it compares in one entity/policy generation. The
-- declarative evaluator deliberately supports more rule kinds than are currently armed so future
-- additions do not grow one-off strike machines. Call-stack/native identity failures stay in the
-- always-on anti-tamper path above; gameplay contradictions remain behind their own detection
-- switch. No rule below bans, kicks or grants a bypass.
-- ----------------------------------------------------------------------------
Trusted.pcall(function()
    local catalog = {}
    local function catalogNative(name, argumentForm, resultType, hash, stability, cost, serverSource)
        local previous = catalog[name] or {}
        catalog[name] = {
            argumentForm = argumentForm,
            resultType = resultType,
            clientHash = hash or false,
            stability = stability,
            cost = cost,
            serverSource = serverSource or 'none',
            protectedReference = previous.protectedReference == true,
            rawCrossCheck = previous.rawCrossCheck == true,
            nativeWatch = previous.nativeWatch == true,
            invariant = previous.invariant == true,
        }
    end
    -- Consolidate every protected getter/predicate reference, even where a raw hash or server
    -- equivalent has not been verified yet. Unknown metadata is explicit, never guessed.
    for _, name in Trusted.ipairs(PROTECTED_DYNAMIC_FUNCTION_NAMES) do
        if Trusted.type(name) == 'string'
            and (name:match('^Get') or name:match('^Is') or name:match('^Has')
                or name:match('^Does') or name:match('^Can') or name:match('^NetworkGet')
                or name == 'PlayerPedId' or name == 'PlayerId')
        then
            catalogNative(name, 'unverified', 'unverified', false, 'telemetry-only', 'unmeasured', 'none')
            catalog[name].protectedReference = true
        end
    end
    for _, target in Trusted.ipairs(nativeCrossCheckConfig.targets) do
        local serverSource = 'none'
        if target.name == 'GetEntityCoords' or target.name == 'GetEntityHealth'
            or target.name == 'GetEntityModel'
        then
            serverSource = target.name
        end
        catalogNative(
            target.name,
            target.secondArgument ~= nil and '(entity,value)' or '(entity)',
            target.result,
            target.hash,
            'stable',
            'measured-low',
            serverSource
        )
        catalog[target.name].rawCrossCheck = true
        catalog[target.name].protectedReference = true
    end
    for _, entry in Trusted.ipairs(NATIVE_WATCH_LIST) do
        if not catalog[entry.name] then
            catalogNative(entry.name, 'watch-context', 'boolean-or-scalar', false,
                'telemetry-only', 'low', 'none')
        end
        catalog[entry.name].nativeWatch = true
        catalog[entry.name].protectedReference = true
    end
    catalogNative('PlayerPedId', '()', 'entity', false, 'stable', 'low', 'GetPlayerPed')
    catalogNative('PlayerId', '()', 'player', false, 'stable', 'low', 'source')
    catalogNative('GetEntityModel', '(entity)', 'hash', 0x9F47B058362C84B5, 'stable', 'low', 'GetEntityModel')
    catalogNative('GetVehiclePedIsIn', '(ped,false)', 'entity', false, 'transitional', 'low', 'GetVehiclePedIsIn')
    catalogNative('DoesEntityExist', '(entity)', 'boolean', 0x7239B21A38F536BA, 'stable', 'low', 'DoesEntityExist')
    catalogNative('IsPedInAnyVehicle', '(ped,false)', 'boolean', 0x997ABD671D25CA0B, 'transitional', 'low', 'GetVehiclePedIsIn')
    catalogNative('IsPedOnFoot', '(ped)', 'boolean', false, 'transitional', 'low', 'none')
    catalogNative('IsPedSwimming', '(ped)', 'boolean', false, 'transitional', 'low', 'none')
    catalogNative('IsPedSwimmingUnderWater', '(ped)', 'boolean', false, 'transitional', 'low', 'none')
    catalogNative('IsEntityInWater', '(entity)', 'boolean', false, 'transitional', 'low', 'none')
    catalogNative('GetEntitySpeed', '(entity)', 'float', 0xD5037BA82E12416F, 'stable', 'low', 'velocity')
    catalogNative('GetEntityVelocity', '(entity)', 'vector3', 0x4805D2B1D8CF94A9, 'stable', 'low', 'velocity')
    catalogNative('GetEntityCoords', '(entity,false)', 'vector3', 0x3FEF770D40960D5A, 'stable', 'low', 'GetEntityCoords')
    catalogNative('GetEntityHealth', '(entity)', 'integer', 0xEEF059FAD016D209, 'stable', 'low', 'GetEntityHealth')
    catalogNative('IsPedDeadOrDying', '(ped,true)', 'boolean', false, 'transitional', 'low', 'GetEntityHealth')
    catalogNative('IsPedFatallyInjured', '(ped)', 'boolean', false, 'transitional', 'low', 'GetEntityHealth')
    catalogNative('IsEntityDead', '(entity)', 'boolean', false, 'transitional', 'low', 'GetEntityHealth')
    catalogNative('IsPedClimbing', '(ped)', 'boolean', false, 'transitional', 'low', 'none')
    catalogNative('IsPlayerClimbing', '(player)', 'boolean', false, 'transitional', 'low', 'none')
    catalogNative('IsPedArmed', '(ped,7)', 'boolean', false, 'transitional', 'low', 'none')
    catalogNative('GetSelectedPedWeapon', '(ped)', 'hash', false, 'transitional', 'low', 'GetSelectedPedWeapon')
    for _, name in Trusted.ipairs({
        'PlayerPedId', 'PlayerId', 'GetEntityModel', 'GetVehiclePedIsIn', 'DoesEntityExist',
        'IsPedInAnyVehicle', 'IsPedOnFoot', 'IsPedSwimming', 'IsPedSwimmingUnderWater',
        'IsEntityInWater', 'GetEntitySpeed', 'GetEntityVelocity', 'GetEntityCoords',
        'GetEntityHealth', 'IsPedDeadOrDying', 'IsPedFatallyInjured', 'IsEntityDead',
        'IsPedClimbing', 'IsPlayerClimbing', 'IsPedArmed', 'GetSelectedPedWeapon',
    }) do
        catalog[name].invariant = true
        catalog[name].protectedReference = true
    end
    Trusted.NativeInvariantCatalog = catalog

    local function pinned(name, ...)
        local entry = catalog[name]
        local fn = entry and protectedDynamicFunctions[name] or nil
        if Trusted.type(fn) ~= 'function' then return nil end
        local ok, value = Trusted.pcall(fn, ...)
        if not ok then return nil end
        return value
    end

    local function finiteNumber(value)
        return Trusted.type(value) == 'number' and value == value
            and value ~= Trusted.math.huge and value ~= -Trusted.math.huge
    end

    local function vectorMagnitude(value)
        if Trusted.type(value) ~= 'vector3' and Trusted.type(value) ~= 'table' then return nil end
        local x, y, z = value.x, value.y, value.z
        if not finiteNumber(x) or not finiteNumber(y) or not finiteNumber(z) then return nil end
        return Trusted.math.sqrt(x * x + y * y + z * z)
    end

    local function coordinateDistance(current, previous)
        if vectorMagnitude(current) == nil or vectorMagnitude(previous) == nil then return nil end
        -- Numeric components work for both CitizenFX vectors and plain Lua tables. Never invoke a
        -- potentially absent/forged vector subtraction metamethod inside this long-running worker.
        local dx = current.x - previous.x
        local dy = current.y - previous.y
        local dz = current.z - previous.z
        return Trusted.math.sqrt(dx * dx + dy * dy + dz * dz)
    end

    local function compactValue(value)
        local valueType = Trusted.type(value)
        if valueType == 'boolean' or valueType == 'number' or valueType == 'string' then
            return Trusted.tostring(value):sub(1, 96)
        end
        if valueType == 'vector3' or valueType == 'table' then
            local x, y, z = value.x, value.y, value.z
            if finiteNumber(x) and finiteNumber(y) and finiteNumber(z) then
                return Trusted.string.format('%.3f,%.3f,%.3f', x, y, z)
            end
        end
        return valueType
    end

    local function evaluateRule(rule, values, history)
        if rule.kind == 'equality' then
            local left, right = values[rule.left], values[rule.right]
            if finiteNumber(left) and finiteNumber(right) and rule.epsilon then
                return Trusted.math.abs(left - right) > rule.epsilon
            end
            return left ~= right
        end
        if rule.kind == 'implication' then
            return values[rule.left] == true and values[rule.right] ~= true
        end
        if rule.kind == 'exclusive' then
            return values[rule.left] == true and values[rule.right] == true
        end
        if rule.kind == 'range' then
            local value = values[rule.value]
            return not finiteNumber(value) or value < rule.minimum or value > rule.maximum
        end
        if rule.kind == 'sequence' then
            if Trusted.type(rule.sequence) ~= 'function' then return false end
            return rule.sequence(values, history) == true
        end
        if rule.kind == 'cross-check' then
            local clientValue, serverValue = values[rule.client], values[rule.server]
            if serverValue == nil then return false end
            if finiteNumber(clientValue) and finiteNumber(serverValue) then
                return Trusted.math.abs(clientValue - serverValue) > (rule.epsilon or 0)
            end
            return clientValue ~= serverValue
        end
        return false
    end

    local rules = {
        {
            name = 'vehicle-handle-exists', kind = 'implication', left = 'vehiclePresent', right = 'vehicleExists',
            classification = 'stable', securityClass = 'integrity', confirmations = 3, windowMs = 12000,
            sample = function(ctx)
                local vehicle = pinned('GetVehiclePedIsIn', ctx.ped, false) or 0
                return { vehicle = vehicle, vehiclePresent = vehicle ~= 0,
                    vehicleExists = vehicle == 0 or pinned('DoesEntityExist', vehicle) == true }
            end,
        },
        {
            name = 'vehicle-state-equality', kind = 'equality', left = 'inVehicle', right = 'vehiclePresent',
            classification = 'transitional', securityClass = 'gameplay', detection = 'NoClip',
            confirmations = 3, windowMs = 12000,
            sample = function(ctx)
                local vehicle = pinned('GetVehiclePedIsIn', ctx.ped, false) or 0
                return { vehicle = vehicle, vehiclePresent = vehicle ~= 0,
                    inVehicle = pinned('IsPedInAnyVehicle', ctx.ped, false) == true }
            end,
        },
        {
            name = 'vehicle-onfoot-exclusive', kind = 'exclusive', left = 'inVehicle', right = 'onFoot',
            classification = 'transitional', securityClass = 'gameplay', detection = 'NoClip',
            confirmations = 3, windowMs = 12000,
            sample = function(ctx) return {
                inVehicle = pinned('IsPedInAnyVehicle', ctx.ped, false) == true,
                onFoot = pinned('IsPedOnFoot', ctx.ped) == true,
            } end,
        },
        {
            name = 'underwater-water-implication', kind = 'implication', left = 'underwater', right = 'waterState',
            classification = 'transitional', securityClass = 'gameplay', detection = 'NoClip',
            confirmations = 3, windowMs = 15000,
            sample = function(ctx)
                local swimming = pinned('IsPedSwimming', ctx.ped) == true
                local inWater = pinned('IsEntityInWater', ctx.ped) == true
                return { underwater = pinned('IsPedSwimmingUnderWater', ctx.ped) == true,
                    swimming = swimming, inWater = inWater, waterState = swimming or inWater }
            end,
        },
        {
            name = 'speed-velocity-equality', kind = 'equality', left = 'speed', right = 'velocityMagnitude', epsilon = 2.0,
            classification = 'stable', securityClass = 'gameplay', detection = 'NoClip',
            confirmations = 3, windowMs = 15000,
            sample = function(ctx) return {
                speed = pinned('GetEntitySpeed', ctx.ped),
                velocityMagnitude = vectorMagnitude(pinned('GetEntityVelocity', ctx.ped)),
            } end,
        },
        {
            name = 'coordinate-delta-sequence', kind = 'sequence',
            classification = 'telemetry-only', securityClass = 'gameplay', detection = 'NoClip',
            confirmations = 2, windowMs = 20000,
            sample = function(ctx) return {
                coords = pinned('GetEntityCoords', ctx.ped, false),
                speed = pinned('GetEntitySpeed', ctx.ped),
            } end,
            sequence = function(values, history)
                if not history or not finiteNumber(values.speed) then return false end
                local dt = (values.sampleAt - history.sampleAt) % 4294967296
                if dt < 250 or dt > 30000 then return false end
                local delta = coordinateDistance(values.coords, history.coords)
                if not finiteNumber(delta) then return false end
                values.coordinateDelta = delta
                values.allowedDelta = values.speed * (dt / 1000) + 12.0
                return delta > values.allowedDelta
            end,
        },
        {
            name = 'health-range', kind = 'range', value = 'health', minimum = 0, maximum = 10000,
            classification = 'stable', securityClass = 'integrity', confirmations = 3, windowMs = 15000,
            sample = function(ctx) return { health = pinned('GetEntityHealth', ctx.ped) } end,
        },
        {
            name = 'fatal-death-implication', kind = 'implication', left = 'fatal', right = 'deadState',
            classification = 'transitional', securityClass = 'gameplay', detection = 'AntiInvincible',
            confirmations = 3, windowMs = 15000,
            sample = function(ctx)
                local deadOrDying = pinned('IsPedDeadOrDying', ctx.ped, true) == true
                local entityDead = pinned('IsEntityDead', ctx.ped) == true
                return { fatal = pinned('IsPedFatallyInjured', ctx.ped) == true,
                    deadOrDying = deadOrDying, entityDead = entityDead, deadState = deadOrDying or entityDead }
            end,
        },
        {
            -- Existing NoClip contradiction, kept telemetry-only here. The original V1 rule below
            -- remains untouched and separately regression-tested.
            name = 'ped-player-climbing-implication', kind = 'implication', left = 'pedClimbing', right = 'playerClimbing',
            classification = 'telemetry-only', securityClass = 'gameplay', detection = 'NoClip',
            confirmations = 3, windowMs = 15000,
            sample = function(ctx) return {
                pedClimbing = pinned('IsPedClimbing', ctx.ped) == true,
                playerClimbing = pinned('IsPlayerClimbing', ctx.playerId) == true,
            } end,
        },
        {
            -- IsPedArmed returns a boolean; comparing it with the numeric flag values 2/4 was the
            -- legacy bug. A zero selected hash while the same ped reports armed is useful
            -- anti-bypass telemetry, but not sufficient ban proof and must never mutate weapons.
            name = 'armed-selected-weapon-implication', kind = 'implication',
            left = 'armed', right = 'selectedWeaponPresent',
            classification = 'telemetry-only', securityClass = 'integrity',
            confirmations = 3, windowMs = 8000,
            sample = function(ctx)
                local selectedWeapon = pinned('GetSelectedPedWeapon', ctx.ped)
                return {
                    armed = pinned('IsPedArmed', ctx.ped, 7) == true,
                    selectedWeapon = selectedWeapon,
                    selectedWeaponPresent = finiteNumber(selectedWeapon) and selectedWeapon ~= 0,
                }
            end,
        },
        {
            -- Declares the supported client/server comparison form. The client has no authoritative
            -- server value in this sample, so it can never fire by itself.
            name = 'server-speed-cross-check', kind = 'cross-check', client = 'speed', server = 'serverSpeed', epsilon = 3.0,
            classification = 'telemetry-only', securityClass = 'gameplay', detection = 'NoClip',
            confirmations = 3, windowMs = 15000,
            sample = function(ctx) return { speed = pinned('GetEntitySpeed', ctx.ped), serverSpeed = nil } end,
        },
    }

    local states = {}
    local entityGeneration, connectionGeneration = 0, 0
    local lastPed, lastModel, lastVehicle, lastSession = 0, 0, 0, nil
    local diagnosticCooldownMs = 30000

    threadRuntime.create(function()
        -- Reused across rules and cycles. Every rule used to be handed a freshly built four-field
        -- table, so a cycle allocated one per rule for a value none of them keeps: the sample
        -- functions read ped/playerId/model/vehicle off it and return a separate table, which is
        -- the one the rule state retains as history. The sampling rate is untouched - it cannot be
        -- lowered, see the note below - so the allocation is the only thing there was to remove.
        local ruleContext = { ped = 0, playerId = -1, model = 0, vehicle = 0 }
        while true do
            -- A narrow jitter prevents an executor from reliably restoring a forged native value
            -- between two predictable samples. Rule windows use GetGameTimer(), so this changes
            -- neither their confirmation count nor any gameplay ignore condition.
            -- Two seconds, jittered. The tightest rule in the catalog below needs three
            -- confirmations inside 8000ms; three samples at this cadence span at most 4200ms, so
            -- every configured window is still reachable. Do not raise this further without
            -- re-checking the smallest `windowMs` - the previous round-robin design missed those
            -- windows entirely and the rules could never confirm.
            waitForGameplayDetection('nativeInvariant', Trusted.math.random(1900, 2100))
            local startedAt = readClientTimer()
            local ped = pinned('PlayerPedId') or 0
            local playerId = pinned('PlayerId') or -1
            local model = ped ~= 0 and (pinned('GetEntityModel', ped) or 0) or 0
            local vehicle = ped ~= 0 and (pinned('GetVehiclePedIsIn', ped, false) or 0) or 0
            if sessionToken ~= lastSession then
                connectionGeneration = connectionGeneration + 1
                lastSession = sessionToken
                states = {}
            end
            if ped ~= lastPed or model ~= lastModel or vehicle ~= lastVehicle then
                entityGeneration = entityGeneration + 1
                lastPed, lastModel, lastVehicle = ped, model, vehicle
                states = {}
            end
            -- Sample every enabled rule in the same jittered cycle. The former one-rule round robin
            -- revisited a rule only every 12.1-15.4 seconds; three-confirmation windows of 8-15
            -- seconds could therefore never reach their threshold. These rules are bounded,
            -- read-only telemetry (eleven catalog entries), so a complete pass is both cheap and
            -- makes the configured confirmation windows meaningful.
            ruleContext.ped = ped
            ruleContext.playerId = playerId
            ruleContext.model = model
            ruleContext.vehicle = vehicle
            for ruleIndex = 1, #rules do
                local rule = rules[ruleIndex]
                local enabled = rule.securityClass == 'integrity'
                    or not rule.detection or isDetectionEnabled(rule.detection)
                if enabled and ped ~= 0 and playerId >= 0 then
                    local values = rule.sample(ruleContext) or {}
                    values.sampleAt = startedAt
                    local state = states[rule.name]
                    if not state then
                        state = { series = 0, firstAt = startedAt, lastResetReason = 'generation', history = nil }
                        states[rule.name] = state
                    end
                    local violation = evaluateRule(rule, values, state.history)
                    state.history = values
                    if violation then
                        if state.series == 0 or (startedAt - state.firstAt) % 4294967296 > rule.windowMs then
                            local resetReason = state.series == 0 and 'series-start' or 'window'
                            state.series = 1
                            state.firstAt = startedAt
                            state.lastResetReason = resetReason
                        else
                            state.series = state.series + 1
                        end
                        if state.series >= rule.confirmations
                            and (not state.lastReportedAt
                                or (startedAt - state.lastReportedAt) % 4294967296 >= diagnosticCooldownMs)
                            and sessionToken
                        then
                            state.lastReportedAt = startedAt
                            local leftKey = rule.left or rule.value or rule.client or 'coordinateDelta'
                            local rightKey = rule.right or rule.server or 'allowedDelta'
                            secureSend('native_invariant', {
                                rule = rule.name,
                                classification = rule.classification,
                                securityClass = rule.securityClass,
                                left = compactValue(values[leftKey]),
                                right = compactValue(values[rightKey]),
                                entityGeneration = entityGeneration,
                                connectionGeneration = connectionGeneration,
                                policyRevision = detectionConfigRevision,
                                sampleAt = startedAt,
                                series = state.series,
                                resetReason = state.lastResetReason,
                                elapsedMs = (readClientTimer() - startedAt) % 4294967296,
                            }, 'normal')
                        end
                    else
                        state.series = 0
                        state.firstAt = startedAt
                        state.lastResetReason = 'clean-sample'
                    end
                else
                    states[rule.name] = nil
                end
            end
            commitGameplayDetection('nativeInvariant', true)
        end
    end, 'nativeInvariant')
end)

-- ----------------------------------------------------------------------------
-- Legacy gameplay detection suite
--
-- Rewritten from the active checks in the predecessor resource. Every report path is controlled
-- only by its own Panel toggle. AntiVanity and every trust-boundary/self-protection layer are
-- non-configurable and always on; NoClip remains an independently toggleable gameplay layer.
-- ----------------------------------------------------------------------------
;(function()
    local suite = {
        states = {
            lastCoords = nil,
            lastCoordsAt = 0,
            lastMovementSpeed = 0.0,
            lastVehicleCoords = nil,
            lastVehicle = 0,
            lastVehiclePlate = nil,
            lastHealth = nil,
            lastModel = nil,
            modelMismatch = 0,
            freecam = 0,
            freecamNextCheckAt = 0,
            freecamLastRotation = nil,
            teleportStateValid = false,
            teleportInVehicle = false,
            teleportGraceUntil = 0,
            speedNextCheckAt = 0,
            invisibleNextCheckAt = 0,
            ragdollNextCheckAt = 0,
            nightVisionNextCheckAt = 0,
            pedModelNextCheckAt = 0,
            afkNextCheckAt = 0,
            protectionNextCheckAt = 0,
            combatProofNextCheckAt = 0,
            speed = 0,
            invisible = 0,
            invincible = 0,
            proofs = 0,
            ragdoll = 0,
            spectate = 0,
            nightVision = 0,
            stamina = 0,
            inputBox = 0,
            weaponAmmo = {},
            weaponDamage = {},
            weaponDamageNextCheckAt = 0,
            weaponAmmoNextCheckAt = 0,
            weaponInventoryNextCheckAt = 0,
            weaponInventoryBaselineReady = false,
            -- Deliberately outside resetRuntimeState: the baseline deadline has to run monotonically
            -- from the first scan of the session. Clearing it on a ped/death/policy reset would let
            -- anything that triggers one extend the admitting window indefinitely, which is the same
            -- reopening the baseline latch itself refuses.
            weaponBaselineDeadlineAt = 0,
            suspectWeaponAmmo = {},
            pickupNextCheckAt = 0,
            pickupHashes = nil,
            pickupSuppressionApplied = false,
            allowedWeapons = {},
            knownResources = {},
            knownVehicles = {},
            ownedVehicles = {},
            textureBaseline = {},
            aimSnap = 0,
            silentAim = 0,
            silentAimData = {
                lastShotTime = 0,
                shotFired = false,
                shotData = nil,
                lastCameraRotation = nil,
                lastMovementTime = 0,
                mouseVelocity = 0,
                recentHits = {},
                totalSuspiciousShots = 0,
            },
            aimReferenceCamRot = nil,
            aimReferenceHeading = 0,
            aimLastFov = 0,
            aimLastInput = 0,
            aimSteadyFrames = 0,
            aimInternalStrikes = 0,
            aimLastWeaponBlocked = 0,
            aimLastCollision = 0,
            aimLastWeaponChanged = 0,
            aimLastWeapon = -1569615261,
            lastCamRot = nil,
            lastVehicleHijackEvent = 0,
            lastVehicleEngineHealth = nil,
            lastVehicleColour = nil,
            vehicleColourChanges = 0,
            vehicleColourWindowAt = 0,
            lastArmourValue = nil,
            lastAmmoTotal = nil,
            lastOnFootCoords = nil,
            transitionSettleUntil = 0,
            settleFromPedChange = false,
            disarmedWeaponAmmo = {},
            weaponMissStreak = {},
            lastOnFootAt = 0,
            wasInVehicleSample = false,
            vehicleHijackStrikes = 0,
            vehicleHijackStrikeStarted = 0,
            currentPed = 0,
            wasDead = false,
            pendingModelTransition = nil,
            strikes = {},
            strikeTimes = {},
            vehiclePoolBaselineReady = false,
            lastShotAt = 0,
            lastShotPed = 0,
            lastShotWeapon = 0,
            lastShotAmmo = -1,
            lastShotClip = -1,
            spoofedBulletConfirmations = 0,
            spoofedBulletConfirmationAt = 0,
            spoofedBulletLastChallengeId = 0,
            policyRevision = 0,
        },
        menuTextures = {
            'commonmenu', 'commonmenutu', 'mpleaderboard', 'mpinventory', 'mplobby', 'shared',
            '__reaper18__', 'john', 'darkside', 'dopatest', 'fm', 'fs12', 'fs1', 'fs22', 'fs32',
            'fs62', 'hugeware2', 'hugeware', 'fs6', 'fs7', 'fs72', 'aafov', 'wave', 'vallmenu',
            'meow2', 'deadline', 'ismmenu', 'medusabannergif', 'absolute', 'absolute2', 'absolute3',
            'absolute4', 'hydromenu', 'wave1', 'adb831a7fdd83d_guest_d1e2a309ce7591dff86',
            'hugev_gif_dsguhsdgisdg', '32909fjj2kfk2e', 'rampage_tr_main', 'rampage_tr_animated',
            'shopui_title_graphics_franklin', 'menyooextras', 'kekhack_fivem_premium', 'burrito_bus',
            'burrito_menu',
        },
        vmenuTextures = { 'commonmenu', 'commonmenutu', 'mpleaderboard', 'mpinventory', 'shared' },
        afkTasks = { 100, 101, 151, 221, 222 },
        standardWeaponNames = {
            'WEAPON_UNARMED', 'WEAPON_KNIFE', 'WEAPON_NIGHTSTICK', 'WEAPON_HAMMER', 'WEAPON_BAT',
            'WEAPON_GOLFCLUB', 'WEAPON_CROWBAR', 'WEAPON_PISTOL', 'WEAPON_COMBATPISTOL',
            'WEAPON_APPISTOL', 'WEAPON_PISTOL50', 'WEAPON_MICROSMG', 'WEAPON_SMG', 'WEAPON_ASSAULTSMG',
            'WEAPON_ASSAULTRIFLE', 'WEAPON_CARBINERIFLE', 'WEAPON_ADVANCEDRIFLE', 'WEAPON_MG',
            'WEAPON_COMBATMG', 'WEAPON_PUMPSHOTGUN', 'WEAPON_SAWNOFFSHOTGUN', 'WEAPON_ASSAULTSHOTGUN',
            'WEAPON_BULLPUPSHOTGUN', 'WEAPON_STUNGUN', 'WEAPON_SNIPERRIFLE', 'WEAPON_HEAVYSNIPER',
            'WEAPON_REMOTESNIPER', 'WEAPON_GRENADELAUNCHER', 'WEAPON_GRENADELAUNCHER_SMOKE',
            'WEAPON_RPG', 'WEAPON_MINIGUN', 'WEAPON_GRENADE', 'WEAPON_STICKYBOMB', 'WEAPON_SMOKEGRENADE',
            'WEAPON_BZGAS', 'WEAPON_MOLOTOV', 'WEAPON_FIREEXTINGUISHER', 'WEAPON_PETROLCAN',
            'WEAPON_BALL', 'WEAPON_FLARE', 'WEAPON_BOTTLE', 'WEAPON_SNSPISTOL', 'WEAPON_HEAVYPISTOL',
            'WEAPON_BULLPUPRIFLE', 'WEAPON_SPECIALCARBINE', 'WEAPON_SNSPISTOL_MK2',
            'WEAPON_SPECIALCARBINE_MK2', 'WEAPON_PUMPSHOTGUN_MK2', 'WEAPON_BULLPUPRIFLE_MK2',
            'WEAPON_MARKSMANRIFLE_MK2', 'WEAPON_CANDYCANE', 'WEAPON_PISTOLXM3', 'WEAPON_RAILGUNXM3',
            'WEAPON_ACIDPACKAGE', 'WEAPON_HOMINGLAUNCHER', 'WEAPON_PROXMINE', 'WEAPON_SNOWBALL',
            'WEAPON_DOUBLEACTION', 'WEAPON_REVOLVER_MK2', 'WEAPON_RAYPISTOL', 'WEAPON_RAYCARBINE',
            'WEAPON_RAYMINIGUN', 'WEAPON_GUSENBERG', 'WEAPON_DAGGER', 'WEAPON_VINTAGEPISTOL',
            'WEAPON_FIREWORK', 'WEAPON_MUSKET', 'WEAPON_HATCHET', 'WEAPON_RAILGUN',
            'WEAPON_MARKSMANRIFLE', 'WEAPON_HEAVYSHOTGUN', 'WEAPON_CERAMICPISTOL',
            'WEAPON_MILITARYRIFLE', 'WEAPON_GADGETPISTOL', 'WEAPON_HAZARDCAN', 'WEAPON_COMBATSHOTGUN',
            'WEAPON_NAVYREVOLVER', 'WEAPON_FLAREGUN', 'WEAPON_KNUCKLE', 'WEAPON_COMBATPDW',
            'WEAPON_MARKSMANPISTOL', 'WEAPON_DBSHOTGUN', 'WEAPON_COMPACTRIFLE', 'WEAPON_MACHINEPISTOL',
            'WEAPON_MACHETE', 'WEAPON_FLASHLIGHT', 'WEAPON_SWITCHBLADE', 'WEAPON_REVOLVER',
            'WEAPON_WRENCH', 'WEAPON_POOLCUE', 'WEAPON_MINISMG', 'WEAPON_BATTLEAXE',
            'WEAPON_AUTOSHOTGUN', 'WEAPON_COMPACTLAUNCHER', 'WEAPON_PIPEBOMB', 'WEAPON_SMG_MK2',
            'WEAPON_COMBATMG_MK2', 'WEAPON_CARBINERIFLE_MK2', 'WEAPON_ASSAULTRIFLE_MK2',
            'WEAPON_HEAVYSNIPER_MK2', 'WEAPON_PISTOL_MK2', 'WEAPON_STONE_HATCHET',
            'WEAPON_TACTICALRIFLE', 'WEAPON_PRECISIONRIFLE', 'WEAPON_HEAVYRIFLE',
            'WEAPON_FERTILIZERCAN', 'WEAPON_EMPLAUNCHER', 'WEAPON_STUNGUN_MP', 'WEAPON_TECPISTOL',
            'WEAPON_SNOWLAUNCHER', 'WEAPON_HACKINGDEVICE', 'WEAPON_BATTLERIFLE', 'WEAPON_STUNROD',
            'WEAPON_STRICKLER', 'WEAPON_BRIEFCASE_03',
        },
        standardWeaponDamages = {
            WEAPON_PISTOL = 26.0, WEAPON_COMBATPISTOL = 27.0, WEAPON_APPISTOL = 25.0,
            WEAPON_PISTOL50 = 51.0, WEAPON_MICROSMG = 21.0, WEAPON_SMG = 22.0,
            WEAPON_ASSAULTSMG = 23.0, WEAPON_ASSAULTRIFLE = 30.0, WEAPON_CARBINERIFLE = 32.0,
            WEAPON_ADVANCEDRIFLE = 34.0, WEAPON_MG = 40.0, WEAPON_COMBATMG = 45.0,
            WEAPON_PUMPSHOTGUN = 29.0, WEAPON_SAWNOFFSHOTGUN = 40.0,
            WEAPON_ASSAULTSHOTGUN = 32.0, WEAPON_BULLPUPSHOTGUN = 14.0, WEAPON_STUNGUN = 1.0,
            WEAPON_SNIPERRIFLE = 101.0, WEAPON_HEAVYSNIPER = 216.0, WEAPON_REMOTESNIPER = 101.0,
            WEAPON_MINIGUN = 30.0, WEAPON_SNSPISTOL = 28.0, WEAPON_HEAVYPISTOL = 40.0,
            WEAPON_BULLPUPRIFLE = 32.0, WEAPON_SPECIALCARBINE = 32.0,
            WEAPON_SNSPISTOL_MK2 = 30.0, WEAPON_SPECIALCARBINE_MK2 = 32.5,
            WEAPON_PUMPSHOTGUN_MK2 = 32.0, WEAPON_BULLPUPRIFLE_MK2 = 33.0,
            WEAPON_MARKSMANRIFLE_MK2 = 75.0, WEAPON_PISTOLXM3 = 35.0, WEAPON_RAILGUNXM3 = 25.0,
            WEAPON_DOUBLEACTION = 81.0, WEAPON_REVOLVER_MK2 = 200.0, WEAPON_RAYPISTOL = 10.0,
            WEAPON_RAYCARBINE = 45.0, WEAPON_RAYMINIGUN = 30.0, WEAPON_GUSENBERG = 34.0,
            WEAPON_VINTAGEPISTOL = 34.0, WEAPON_MUSKET = 165.0, WEAPON_RAILGUN = 30.0,
            WEAPON_MARKSMANRIFLE = 65.0, WEAPON_HEAVYSHOTGUN = 117.0,
            WEAPON_CERAMICPISTOL = 32.0, WEAPON_MILITARYRIFLE = 37.5,
            WEAPON_GADGETPISTOL = 195.0, WEAPON_COMBATSHOTGUN = 31.0,
            WEAPON_NAVYREVOLVER = 160.0, WEAPON_FLAREGUN = 10.0, WEAPON_COMBATPDW = 28.0,
            WEAPON_MARKSMANPISTOL = 220.0, WEAPON_DBSHOTGUN = 30.0,
            WEAPON_COMPACTRIFLE = 34.0, WEAPON_MACHINEPISTOL = 27.0, WEAPON_REVOLVER = 160.0,
            WEAPON_MINISMG = 22.0, WEAPON_AUTOSHOTGUN = 27.0, WEAPON_SMG_MK2 = 25.0,
            WEAPON_COMBATMG_MK2 = 47.0, WEAPON_CARBINERIFLE_MK2 = 33.0,
            WEAPON_ASSAULTRIFLE_MK2 = 40.0, WEAPON_HEAVYSNIPER_MK2 = 230.0,
            WEAPON_PISTOL_MK2 = 32.0, WEAPON_TACTICALRIFLE = 34.75,
            WEAPON_PRECISIONRIFLE = 101.0, WEAPON_HEAVYRIFLE = 34.0,
            WEAPON_STUNGUN_MP = 20.0, WEAPON_TECPISTOL = 25.0, WEAPON_BATTLERIFLE = 38.0,
        },
        weaponComponentNames = {
            'COMPONENT_COMBATPISTOL_CLIP_01', 'COMPONENT_COMBATPISTOL_CLIP_02',
            'COMPONENT_APPISTOL_CLIP_01', 'COMPONENT_APPISTOL_CLIP_02',
            'COMPONENT_MICROSMG_CLIP_01', 'COMPONENT_MICROSMG_CLIP_02',
            'COMPONENT_REVOLVER_CLIP_01', 'COMPONENT_SNSPISTOL_CLIP_01',
            'COMPONENT_HEAVYPISTOL_CLIP_01', 'COMPONENT_HEAVYPISTOL_CLIP_02',
            'COMPONENT_VINTAGEPISTOL_CLIP_01', 'COMPONENT_VINTAGEPISTOL_CLIP_02',
            'COMPONENT_CERAMICPISTOL_CLIP_01', 'COMPONENT_CERAMICPISTOL_CLIP_02',
            'COMPONENT_MACHINEPISTOL_CLIP_01', 'COMPONENT_MACHINEPISTOL_CLIP_03',
            'COMPONENT_SMG_CLIP_01', 'COMPONENT_SMG_CLIP_02', 'COMPONENT_SMG_CLIP_03',
            'COMPONENT_MINISMG_CLIP_01', 'COMPONENT_MINISMG_CLIP_02',
            'COMPONENT_ASSAULTRIFLE_CLIP_01', 'COMPONENT_ASSAULTRIFLE_CLIP_02',
            'COMPONENT_CARBINERIFLE_CLIP_01', 'COMPONENT_CARBINERIFLE_CLIP_02',
            'COMPONENT_ADVANCEDRIFLE_CLIP_01', 'COMPONENT_ADVANCEDRIFLE_CLIP_02',
            'COMPONENT_MG_CLIP_01', 'COMPONENT_MG_CLIP_02',
            'COMPONENT_COMBATMG_CLIP_01', 'COMPONENT_COMBATMG_CLIP_02',
            'COMPONENT_PUMPSHOTGUN_CLIP_01', 'COMPONENT_SAWNOFFSHOTGUN_CLIP_01',
            'COMPONENT_ASSAULTSHOTGUN_CLIP_01', 'COMPONENT_ASSAULTSHOTGUN_CLIP_02',
            'COMPONENT_SNIPERRIFLE_CLIP_01', 'COMPONENT_HEAVYSNIPER_CLIP_01',
            'COMPONENT_MINIGUN_CLIP_01', 'COMPONENT_RPG_CLIP_01',
            'COMPONENT_GRENADELAUNCHER_CLIP_01', 'COMPONENT_BULLPUPSHOTGUN_CLIP_01',
            'COMPONENT_ADVANCEDRIFLE_VARMOD_LUXE', 'COMPONENT_PISTOL_CLIP_01',
            'COMPONENT_PISTOL_CLIP_02', 'COMPONENT_PISTOL50_CLIP_01',
            'COMPONENT_PISTOL50_CLIP_02', 'COMPONENT_ASSAULTSMG_CLIP_01',
            'COMPONENT_ASSAULTSMG_CLIP_02', 'COMPONENT_AT_RAILCOVER_01',
            'COMPONENT_AT_PI_FLSH', 'COMPONENT_AT_PI_SUPP', 'COMPONENT_AT_PI_SUPP_02',
            'COMPONENT_AT_AR_FLSH', 'COMPONENT_AT_AR_AFGRIP', 'COMPONENT_AT_AR_SUPP',
            'COMPONENT_AT_AR_SUPP_02', 'COMPONENT_AT_SR_SUPP', 'COMPONENT_AT_SCOPE_MACRO',
            'COMPONENT_AT_SCOPE_MACRO_02', 'COMPONENT_AT_SCOPE_SMALL',
            'COMPONENT_AT_SCOPE_SMALL_02', 'COMPONENT_AT_SCOPE_MEDIUM',
            'COMPONENT_AT_SCOPE_LARGE', 'COMPONENT_AT_SCOPE_MAX',
        },
        extraPickupNames = {
            'PICKUP_AMMO_BULLET_MP', 'PICKUP_AMMO_EMPLAUNCHER', 'PICKUP_AMMO_FIREWORK',
            'PICKUP_AMMO_FIREWORK_MP', 'PICKUP_AMMO_FLAREGUN', 'PICKUP_AMMO_GRENADELAUNCHER',
            'PICKUP_AMMO_GRENADELAUNCHER_MP', 'PICKUP_AMMO_HOMINGLAUNCHER', 'PICKUP_AMMO_MG',
            'PICKUP_AMMO_MINIGUN', 'PICKUP_AMMO_MISSILE_MP', 'PICKUP_AMMO_PISTOL',
            'PICKUP_AMMO_RIFLE', 'PICKUP_AMMO_RPG', 'PICKUP_AMMO_SHOTGUN', 'PICKUP_AMMO_SMG',
            'PICKUP_AMMO_SNIPER', 'PICKUP_ARMOUR_STANDARD', 'PICKUP_CAMERA', 'PICKUP_CUSTOM_SCRIPT',
            'PICKUP_GANG_ATTACK_MONEY', 'PICKUP_HEALTH_SNACK', 'PICKUP_HEALTH_STANDARD',
            'PICKUP_MONEY_CASE', 'PICKUP_MONEY_DEP_BAG', 'PICKUP_MONEY_MED_BAG',
            'PICKUP_MONEY_PAPER_BAG', 'PICKUP_MONEY_PURSE', 'PICKUP_MONEY_SECURITY_CASE',
            'PICKUP_MONEY_VARIABLE', 'PICKUP_MONEY_WALLET', 'PICKUP_PARACHUTE',
            'PICKUP_PORTABLE_CRATE_FIXED_INCAR', 'PICKUP_PORTABLE_CRATE_FIXED_INCAR_SMALL',
            'PICKUP_PORTABLE_CRATE_FIXED_INCAR_WITH_PASSENGERS', 'PICKUP_PORTABLE_CRATE_UNFIXED',
            'PICKUP_PORTABLE_CRATE_UNFIXED_INAIRVEHICLE_WITH_PASSENGERS',
            'PICKUP_PORTABLE_CRATE_UNFIXED_INAIRVEHICLE_WITH_PASSENGERS_UPRIGHT',
            'PICKUP_PORTABLE_CRATE_UNFIXED_INCAR', 'PICKUP_PORTABLE_CRATE_UNFIXED_INCAR_SMALL',
            'PICKUP_PORTABLE_CRATE_UNFIXED_INCAR_WITH_PASSENGERS',
            'PICKUP_PORTABLE_CRATE_UNFIXED_LOW_GLOW', 'PICKUP_PORTABLE_DLC_VEHICLE_PACKAGE',
            'PICKUP_PORTABLE_FM_CONTENT_MISSION_ENTITY_SMALL', 'PICKUP_PORTABLE_PACKAGE',
            'PICKUP_PORTABLE_PACKAGE_LARGE_RADIUS', 'PICKUP_SUBMARINE',
            'PICKUP_VEHICLE_ARMOUR_STANDARD', 'PICKUP_VEHICLE_CUSTOM_SCRIPT',
            'PICKUP_VEHICLE_CUSTOM_SCRIPT_LOW_GLOW', 'PICKUP_VEHICLE_CUSTOM_SCRIPT_NO_ROTATE',
            'PICKUP_VEHICLE_HEALTH_STANDARD', 'PICKUP_VEHICLE_HEALTH_STANDARD_LOW_GLOW',
            'PICKUP_VEHICLE_MONEY_VARIABLE', 'PICKUP_VEHICLE_WEAPON_APPISTOL',
            'PICKUP_VEHICLE_WEAPON_ASSAULTSMG', 'PICKUP_VEHICLE_WEAPON_COMBATPISTOL',
            'PICKUP_VEHICLE_WEAPON_GRENADE', 'PICKUP_VEHICLE_WEAPON_MICROSMG',
            'PICKUP_VEHICLE_WEAPON_MOLOTOV', 'PICKUP_VEHICLE_WEAPON_PISTOL',
            'PICKUP_VEHICLE_WEAPON_PISTOL50', 'PICKUP_VEHICLE_WEAPON_SAWNOFF',
            'PICKUP_VEHICLE_WEAPON_SMG', 'PICKUP_VEHICLE_WEAPON_SMOKEGRENADE',
            'PICKUP_VEHICLE_WEAPON_STICKYBOMB', 'PICKUP_WEAPON_METALDETECTOR',
            'PICKUP_WEAPON_PETROLCAN_SMALL_RADIUS',
        },
    }

    local enabled = (function(authorityA, authorityB, authorityC, authorityD, authorityE)
        return function(name)
            -- Agreement fast path. The full vote below is ~25 virtualized operations, and the
            -- legacy suite alone calls this 59 times per tick - about 1770 VM dispatches spent on
            -- the gate before a single detection looks at anything, which measured as 4.514ms per
            -- legacyMain body.
            --
            -- Provably the same result, not an approximation: when all five cells hold the same
            -- function and the outer local agrees, the vote below necessarily elects that value
            -- with five votes, finds nothing to repair and returns candidate(name). Any
            -- disagreement, a non-function, or a drifted `isDetectionEnabled` fails one of these
            -- comparisons and falls through to the unchanged slow path, which still reports and
            -- repairs. The tamper surface is identical; only the cost of proving it is not.
            if authorityA == authorityB and authorityA == authorityC
                and authorityA == authorityD and authorityA == authorityE
                and isDetectionEnabled == authorityA
                and Trusted.type(authorityA) == 'function'
            then
                return authorityA(name)
            end
            local candidate, balance = authorityA, 1
            if authorityB == candidate then balance = balance + 1 else balance = balance - 1 end
            if balance == 0 then candidate, balance = authorityB, 1 end
            if authorityC == candidate then balance = balance + 1 else balance = balance - 1 end
            if balance == 0 then candidate, balance = authorityC, 1 end
            if authorityD == candidate then balance = balance + 1 else balance = balance - 1 end
            if balance == 0 then candidate, balance = authorityD, 1 end
            if authorityE == candidate then balance = balance + 1 else balance = balance - 1 end
            local votes = (authorityA == candidate and 1 or 0)
                + (authorityB == candidate and 1 or 0)
                + (authorityC == candidate and 1 or 0)
                + (authorityD == candidate and 1 or 0)
                + (authorityE == candidate and 1 or 0)
            if votes < 3 or Trusted.type(candidate) ~= 'function' then
                if reportTamper then reportTamper('wails-private-state-leak', 'enabled-inline-majority') end
                return false
            end
            if authorityA ~= candidate or authorityB ~= candidate or authorityC ~= candidate
                or authorityD ~= candidate or authorityE ~= candidate
            then
                authorityA, authorityB, authorityC, authorityD, authorityE =
                    candidate, candidate, candidate, candidate, candidate
                if reportTamper then reportTamper('wails-private-state-leak', 'enabled-inline-authority') end
            end
            if isDetectionEnabled ~= candidate then
                isDetectionEnabled = candidate
                if reportTamper then reportTamper('wails-private-state-leak', 'enabled-inline-local') end
            end
            return candidate(name)
        end
    end)(
        isDetectionEnabled,
        isDetectionEnabled,
        isDetectionEnabled,
        isDetectionEnabled,
        isDetectionEnabled
    )

    -- JIT_MAX, same criterion as privatePinnedNative above: 337 call sites, reached from inside
    -- every detection body's inner loops, and it carries no detection semantics - it resolves a
    -- name and pcalls it. The detection BODIES stay fully virtualized; this is the plumbing they
    -- run on. Deliberately not LPH_NO_VIRTUALIZE: a devirtualized native dispatcher is the single
    -- most valuable thing in the chunk to locate and stub, and it would disable every detection at
    -- once.
    local native = LPH_JIT_MAX(function(name, fallback, ...)
        -- Same private root and type guard as privatePinnedNative, without another VM call.
        local fn = protectedDynamicFunctions[name]
        if Trusted.type(fn) ~= 'function' then return fallback end
        local ok, value = Trusted.pcall(fn, ...)
        if not ok then return fallback end
        return value
    end)

    -- These side-effect natives are intentionally protected by native-exec. The generic native()
    -- helper above cannot call them: its pcall C frame becomes the wrapper's immediate caller and
    -- correctly fails the source gate. Keep the few legitimate Wails actions in named lexical
    -- helpers whose literal native callsites remain attributable to this fused client chunk.
    local function togglePickupForPlayer(playerId, pickupHash, enabledForPlayer)
        if Trusted.type(privatePinnedNative('ToggleUsePickupsForPlayer')) ~= 'function' then return end
        privatePinnedNative('ToggleUsePickupsForPlayer')(playerId, pickupHash, enabledForPlayer == true)
    end

    local function deleteVehicle(vehicle)
        if Trusted.type(privatePinnedNative('SetEntityAsMissionEntity')) == 'function' then
            privatePinnedNative('SetEntityAsMissionEntity')(vehicle, true, true)
        end
        if Trusted.type(privatePinnedNative('DeleteVehicle')) == 'function' then
            privatePinnedNative('DeleteVehicle')(vehicle)
        end
    end

    local function markEntityAsMission(entity)
        if Trusted.type(privatePinnedNative('SetEntityAsMissionEntity')) ~= 'function' then return end
        privatePinnedNative('SetEntityAsMissionEntity')(entity, true, true)
    end

    local function removeWeaponFromPed(ped, weaponHash)
        if Trusted.type(privatePinnedNative('RemoveWeaponFromPed')) ~= 'function' then return end
        privatePinnedNative('RemoveWeaponFromPed')(ped, weaponHash)
    end

    local function setWeaponAmmo(ped, weaponHash, ammo)
        -- Direct call for the same reason removeWeaponFromPed makes one: SetPedAmmo sits on the
        -- native-exec guarded list, and routing it through native()'s pcall would present a
        -- source-less C frame to the stack gate and latch exec-direct-source on a clean client.
        if Trusted.type(privatePinnedNative('SetPedAmmo')) ~= 'function' then return false end
        privatePinnedNative('SetPedAmmo')(ped, weaponHash, ammo)
        return true
    end

    local function clearLastWeaponDamage(entity)
        if Trusted.type(privatePinnedNative('ClearPedLastWeaponDamage')) == 'function' then
            privatePinnedNative('ClearPedLastWeaponDamage')(entity)
        end
        if Trusted.type(privatePinnedNative('ClearEntityLastWeaponDamage')) == 'function' then
            privatePinnedNative('ClearEntityLastWeaponDamage')(entity)
        end
    end

    local function setWeaponDamageModifier(weaponHash, modifier)
        if Trusted.type(privatePinnedNative('SetWeaponDamageModifier')) ~= 'function' then return end
        privatePinnedNative('SetWeaponDamageModifier')(weaponHash, modifier)
    end

    local function detachAndDeleteEntity(entity)
        if Trusted.type(privatePinnedNative('DetachEntity')) == 'function' then
            privatePinnedNative('DetachEntity')(entity, true, true)
        end
        markEntityAsMission(entity)
        if Trusted.type(privatePinnedNative('DeleteEntity')) == 'function' then
            privatePinnedNative('DeleteEntity')(entity)
        end
    end

    local report = (function(authorityA, authorityB, authorityC, authorityD, authorityE)
        return function(name, reason)
            local candidate = authorityA
            if Trusted.type(candidate) == 'function'
                and candidate == authorityB and candidate == authorityC
                and candidate == authorityD and candidate == authorityE
                and trustedBanPlayer == candidate
            then
                if not enabled(name) then return false end
                return candidate(name, reason) == true
            end
            local balance = 1
            if authorityB == candidate then balance = balance + 1 else balance = balance - 1 end
            if balance == 0 then candidate, balance = authorityB, 1 end
            if authorityC == candidate then balance = balance + 1 else balance = balance - 1 end
            if balance == 0 then candidate, balance = authorityC, 1 end
            if authorityD == candidate then balance = balance + 1 else balance = balance - 1 end
            if balance == 0 then candidate, balance = authorityD, 1 end
            if authorityE == candidate then balance = balance + 1 else balance = balance - 1 end
            local votes = (authorityA == candidate and 1 or 0)
                + (authorityB == candidate and 1 or 0)
                + (authorityC == candidate and 1 or 0)
                + (authorityD == candidate and 1 or 0)
                + (authorityE == candidate and 1 or 0)
            if votes < 3 or Trusted.type(candidate) ~= 'function' then
                if reportTamper then reportTamper('wails-private-state-leak', 'report-inline-majority') end
                return false
            end
            if authorityA ~= candidate or authorityB ~= candidate or authorityC ~= candidate
                or authorityD ~= candidate or authorityE ~= candidate
            then
                authorityA, authorityB, authorityC, authorityD, authorityE =
                    candidate, candidate, candidate, candidate, candidate
                if reportTamper then reportTamper('wails-private-state-leak', 'report-inline-authority') end
            end
            if trustedBanPlayer ~= candidate then
                trustedBanPlayer = candidate
                if reportTamper then reportTamper('wails-private-state-leak', 'report-inline-local') end
            end
            -- Repair the report target before consulting the toggle. The post-yield/event authority
            -- fence deliberately calls this wrapper with an impossible internal name; that call must
            -- repair both targets without emitting a gameplay report.
            if not enabled(name) then return false end
            return candidate(name, reason) == true
        end
    end)(
        trustedBanPlayer,
        trustedBanPlayer,
        trustedBanPlayer,
        trustedBanPlayer,
        trustedBanPlayer
    )

    -- The wrappers above protect their own inner function cells, but detector/event closures hold a
    -- separate shared `enabled`/`report` caller cell. Keep five independent identities for each in a
    -- private fence, then expose only three disposable mirrors to the two scheduler boundaries that
    -- invoke it. A one- or two-cell caller mutation is repaired synchronously before any detector or
    -- event callback can observe the forged wrapper; the periodic local guard remains defense in
    -- depth rather than the first line of detection.
    privateInternalApis.LegacyDetectionAuthorityFence = (function(
        enabledAuthorityA,
        enabledAuthorityB,
        enabledAuthorityC,
        enabledAuthorityD,
        enabledAuthorityE,
        reportAuthorityA,
        reportAuthorityB,
        reportAuthorityC,
        reportAuthorityD,
        reportAuthorityE
    )
        return function(context)
            -- Agreement fast path over both authority sets. This runs on every gameplay fence
            -- crossing, and with AimBot and the executor checks enabled that is about seventeen
            -- crossings a second - each one otherwise allocating two five-element tables and running
            -- two 5x5 vote loops. Obfuscated that costs roughly 26x what it does in plain Lua, which
            -- makes it the highest-leverage work left in the client.
            --
            -- Exact, not an approximation: when all five cells of a set hold the same function and
            -- the local agrees, the tally below necessarily elects that value with five votes, finds
            -- nothing to repair and reaches the same probe call and the same `return true`. Any
            -- disagreement, a non-function, or a drifted local fails one of these comparisons and
            -- falls through to the unchanged slow path, which still reports and repairs.
            if enabledAuthorityA == enabledAuthorityB and enabledAuthorityA == enabledAuthorityC
                and enabledAuthorityA == enabledAuthorityD and enabledAuthorityA == enabledAuthorityE
                and enabled == enabledAuthorityA
                and Trusted.type(enabledAuthorityA) == 'function'
                and reportAuthorityA == reportAuthorityB and reportAuthorityA == reportAuthorityC
                and reportAuthorityA == reportAuthorityD and reportAuthorityA == reportAuthorityE
                and report == reportAuthorityA
                and Trusted.type(reportAuthorityA) == 'function'
            then
                reportAuthorityA('__wails_internal_authority_fence__', '')
                return true
            end
            local enabledAuthorities = {
                enabledAuthorityA,
                enabledAuthorityB,
                enabledAuthorityC,
                enabledAuthorityD,
                enabledAuthorityE,
            }
            local expectedEnabled, enabledVotes = enabledAuthorities[1], 0
            for candidateIndex = 1, 5 do
                local votes = 0
                for comparisonIndex = 1, 5 do
                    if enabledAuthorities[comparisonIndex] == enabledAuthorities[candidateIndex] then
                        votes = votes + 1
                    end
                end
                if votes > enabledVotes then
                    expectedEnabled, enabledVotes = enabledAuthorities[candidateIndex], votes
                end
            end
            if enabledVotes < 3 or Trusted.type(expectedEnabled) ~= 'function' then
                if reportTamper then
                    reportTamper('wails-private-state-leak', 'enabled-caller-majority:'
                        .. Trusted.tostring(context))
                end
                return false
            end
            if enabledAuthorityA ~= expectedEnabled or enabledAuthorityB ~= expectedEnabled
                or enabledAuthorityC ~= expectedEnabled or enabledAuthorityD ~= expectedEnabled
                or enabledAuthorityE ~= expectedEnabled
            then
                enabledAuthorityA, enabledAuthorityB, enabledAuthorityC,
                    enabledAuthorityD, enabledAuthorityE = expectedEnabled, expectedEnabled,
                    expectedEnabled, expectedEnabled, expectedEnabled
                if reportTamper then
                    reportTamper('wails-private-state-leak', 'enabled-caller-authority')
                end
            end
            if enabled ~= expectedEnabled then
                enabled = expectedEnabled
                if reportTamper then reportTamper('wails-private-state-leak', 'enabled-caller-local') end
            end

            local reportAuthorities = {
                reportAuthorityA,
                reportAuthorityB,
                reportAuthorityC,
                reportAuthorityD,
                reportAuthorityE,
            }
            local expectedReport, reportVotes = reportAuthorities[1], 0
            for candidateIndex = 1, 5 do
                local votes = 0
                for comparisonIndex = 1, 5 do
                    if reportAuthorities[comparisonIndex] == reportAuthorities[candidateIndex] then
                        votes = votes + 1
                    end
                end
                if votes > reportVotes then
                    expectedReport, reportVotes = reportAuthorities[candidateIndex], votes
                end
            end
            if reportVotes < 3 or Trusted.type(expectedReport) ~= 'function' then
                if reportTamper then
                    reportTamper('wails-private-state-leak', 'report-caller-majority:'
                        .. Trusted.tostring(context))
                end
                return false
            end
            if reportAuthorityA ~= expectedReport or reportAuthorityB ~= expectedReport
                or reportAuthorityC ~= expectedReport or reportAuthorityD ~= expectedReport
                or reportAuthorityE ~= expectedReport
            then
                reportAuthorityA, reportAuthorityB, reportAuthorityC,
                    reportAuthorityD, reportAuthorityE = expectedReport, expectedReport,
                    expectedReport, expectedReport, expectedReport
                if reportTamper then
                    reportTamper('wails-private-state-leak', 'report-caller-authority')
                end
            end
            if report ~= expectedReport then
                report = expectedReport
                if reportTamper then reportTamper('wails-private-state-leak', 'report-caller-local') end
            end

            -- This name is not part of the accepted policy catalog. report() still performs its
            -- inner authority repair first, then returns false at enabled() without queuing anything.
            expectedReport('__wails_internal_authority_fence__', '')
            return true
        end
    end)(
        enabled,
        enabled,
        enabled,
        enabled,
        enabled,
        report,
        report,
        report,
        report,
        report
    )
    trustedDebugReferenceBaseline.legacyDetectionAuthorityFence =
        privateInternalApis.LegacyDetectionAuthorityFence
    nativeSnapshot.__wailsLegacyDetectionAuthorityFence =
        privateInternalApis.LegacyDetectionAuthorityFence

    -- WaveShield's client honeypots remain a permanent Wails trust-boundary
    -- control, not a customer-policy toggle. They are registered through the
    -- same private event bridge as the rest of this fused chunk so a public
    -- RegisterNetEvent/AddEventHandler replacement cannot suppress them.
    local clientTriggerHoneypots = {
        (native('GetCurrentResourceName', 'Wails') or 'Wails') .. '.verify',
        'HCheat:TempDisableDetection',
        'adminmenu:allowall',
        'antilynx8:crashuser',
        'shilling=yet5',
        'antilynxr4:crashuser',
        'shilling=yet7',
        'antilynxr4:crashuser1',
    }
    for i = 1, #clientTriggerHoneypots do
        local eventName = clientTriggerHoneypots[i]
        local function handleClientTriggerHoneypot()
            trustedBanPlayer('AntiTriggerClientEvent', 'Triggered client honeypot event: ' .. eventName)
        end
        -- The admitted Cfx scheduler table remains writable to a pre-saved rawset. Three sealed
        -- registrations make a transient one-slot replacement insufficient; BanPlayer's report-id
        -- dedup/latch keeps the replicated callbacks exactly-once at the enforcement boundary.
        internalRegisterNetEvent(eventName)
        for replica = 1, 3 do
            -- RegisterNetEvent replaces an existing Cfx scheduler lane, so it happens once.
            -- The explicit local-honeypot flag keeps all three sealed callbacks networked.
            internalAddEventHandler(eventName, handleClientTriggerHoneypot, false, true)
        end
    end

    -- Challenge ordering and the two-hit confirmation count are enforcement authorities. Keeping
    -- them only in suite.states let a raw write replay an old server challenge or reset the count
    -- before every second hit. Three private scalar copies now decide the value; suite.states is a
    -- checked and repairable diagnostic mirror only.
    local spoofedBulletChallengeState, spoofedBulletChallengeMutation = (function()
        local challengeA, challengeB, challengeC = 0, 0, 0
        local confirmationsA, confirmationsB, confirmationsC = 0, 0, 0
        local confirmationAtA, confirmationAtB, confirmationAtC = 0, 0, 0
        local mutationCapability = function() end
        local function access(operation, state, value, providedCapability)
            if providedCapability ~= mutationCapability then return nil, false end
            local runningThread = Trusted.coroutine.running and Trusted.coroutine.running() or nil
            if not runningThread or Trusted.WailsCoroutines[runningThread] ~= true then
                return nil, false
            end
            local challenge, challengePrivateIntact
            if challengeA == challengeB or challengeA == challengeC then
                challenge = challengeA
                challengePrivateIntact = challengeA == challengeB and challengeA == challengeC
            elseif challengeB == challengeC then
                challenge = challengeB
                challengePrivateIntact = false
            else
                -- No majority means proven private-state mutation. Preserve the greatest sane
                -- sequence copy so corruption cannot reopen acceptance of an older challenge.
                challenge = Trusted.type(challengeA) == 'number' and challengeA == challengeA
                    and challengeA >= 0 and challengeA <= 9007199254740991
                    and challengeA == Trusted.math.floor(challengeA) and challengeA or 0
                if Trusted.type(challengeB) == 'number' and challengeB == challengeB
                    and challengeB >= 0 and challengeB <= 9007199254740991
                    and challengeB == Trusted.math.floor(challengeB) and challengeB > challenge
                then
                    challenge = challengeB
                end
                if Trusted.type(challengeC) == 'number' and challengeC == challengeC
                    and challengeC >= 0 and challengeC <= 9007199254740991
                    and challengeC == Trusted.math.floor(challengeC) and challengeC > challenge
                then
                    challenge = challengeC
                end
                challengePrivateIntact = false
            end

            local confirmations, confirmationsPrivateIntact
            if confirmationsA == confirmationsB or confirmationsA == confirmationsC then
                confirmations = confirmationsA
                confirmationsPrivateIntact = confirmationsA == confirmationsB
                    and confirmationsA == confirmationsC
            elseif confirmationsB == confirmationsC then
                confirmations = confirmationsB
                confirmationsPrivateIntact = false
            else
                confirmations = 0
                confirmationsPrivateIntact = false
            end

            local confirmationAt, confirmationAtPrivateIntact
            if confirmationAtA == confirmationAtB or confirmationAtA == confirmationAtC then
                confirmationAt = confirmationAtA
                confirmationAtPrivateIntact = confirmationAtA == confirmationAtB
                    and confirmationAtA == confirmationAtC
            elseif confirmationAtB == confirmationAtC then
                confirmationAt = confirmationAtB
                confirmationAtPrivateIntact = false
            else
                confirmationAt = 0
                confirmationAtPrivateIntact = false
            end

            local mirrorIntact = state.spoofedBulletLastChallengeId == challenge
                and state.spoofedBulletConfirmations == confirmations
                and state.spoofedBulletConfirmationAt == confirmationAt
            local intact = challengePrivateIntact and confirmationsPrivateIntact
                and confirmationAtPrivateIntact and mirrorIntact

            challengeA, challengeB, challengeC = challenge, challenge, challenge
            confirmationsA, confirmationsB, confirmationsC = confirmations, confirmations, confirmations
            confirmationAtA, confirmationAtB, confirmationAtC = confirmationAt, confirmationAt, confirmationAt
            state.spoofedBulletLastChallengeId = challenge
            state.spoofedBulletConfirmations = confirmations
            state.spoofedBulletConfirmationAt = confirmationAt

            if operation == 'accept' then
                if Trusted.type(value) ~= 'number' or value ~= value
                    or value ~= Trusted.math.floor(value) or value <= challenge
                    or value > 9007199254740991
                then
                    return false, intact
                end
                challengeA, challengeB, challengeC = value, value, value
                state.spoofedBulletLastChallengeId = value
                return true, intact
            end

            if operation == 'confirm' then
                if Trusted.type(value) ~= 'number' or value ~= value then return 0, false end
                local age = (value - confirmationAt) % 4294967296
                confirmations = age <= 2500 and confirmations + 1 or 1
                confirmationsA, confirmationsB, confirmationsC = confirmations, confirmations, confirmations
                confirmationAtA, confirmationAtB, confirmationAtC = value, value, value
                state.spoofedBulletConfirmations = confirmations
                state.spoofedBulletConfirmationAt = value
                return confirmations, intact
            end

            if operation == 'clear' then
                confirmationsA, confirmationsB, confirmationsC = 0, 0, 0
                confirmationAtA, confirmationAtB, confirmationAtC = 0, 0, 0
                state.spoofedBulletConfirmations = 0
                state.spoofedBulletConfirmationAt = 0
                return true, intact
            end
            return nil, intact
        end
        return access, mutationCapability
    end)()

    -- Match WaveShield's second-side spoofed-bullet confirmation, but keep Wails' authenticated
    -- report pipeline and authoritative server-event source check. The server has already filtered
    -- environmental/melee hashes and impossible event shapes before this request is emitted.
    internalRegisterNetEvent(AUTHORITATIVE_CLIENT_EVENTS.spoofedBulletCheck)
    internalAddEventHandler(AUTHORITATIVE_CLIENT_EVENTS.spoofedBulletCheck, function(
        token,
        selectedServerWeapon,
        spoofedWeapon,
        challengeId
    )
        if not isAuthoritativeServerEvent('spoofed-bullet-check') or token ~= sessionToken then return end
        local authorityFence = privateInternalApis.LegacyDetectionAuthorityFence
        local fenceOk, fenceIntact = Trusted.pcall(authorityFence, 'spoofed-bullet-handler')
        if not fenceOk or fenceIntact ~= true then
            if reportTamper then reportTamper('legacy-local', 'spoofed-bullet-handler') end
            return
        end
        if not enabled('AntiSpoofedBullets')
            or Trusted.type(selectedServerWeapon) ~= 'number'
            or Trusted.type(spoofedWeapon) ~= 'number'
            or Trusted.type(challengeId) ~= 'number'
            or challengeId ~= Trusted.math.floor(challengeId)
            or challengeId > 9007199254740991
        then
            return
        end
        local challengeAccepted, challengeStateIntact = spoofedBulletChallengeState(
            'accept', suite.states, challengeId, spoofedBulletChallengeMutation
        )
        if challengeStateIntact ~= true and reportTamper then
            reportTamper('wails-private-state-leak', 'spoofed-bullet-challenge')
        end
        if challengeAccepted ~= true then return end
        local ped = native('PlayerPedId', 0)
        if ped == 0 or native('IsPedDeadOrDying', true, ped, true)
            or native('IsPedRunningMeleeTask', false, ped)
            or native('IsPedDoingDriveby', false, ped)
            or native('IsPedInFlyingVehicle', false, ped)
        then
            return
        end
        local currentOk, _, currentWeapon = Trusted.pcall(privatePinnedNative('GetCurrentPedWeapon'), ped, true)
        if not currentOk or Trusted.type(currentWeapon) ~= 'number' then return end
        if currentWeapon < 0 then currentWeapon = currentWeapon + 4294967296 end
        if spoofedWeapon < 0 then spoofedWeapon = spoofedWeapon + 4294967296 end
        if selectedServerWeapon < 0 then selectedServerWeapon = selectedServerWeapon + 4294967296 end
        local damageKind = native('GetWeaponDamageType', 0, spoofedWeapon)
        if currentWeapon == selectedServerWeapon and spoofedWeapon ~= selectedServerWeapon
            and (damageKind == 3 or damageKind == 10)
        then
            local confirmationAt = native('GetGameTimer', 0)
            local confirmations, confirmationStateIntact = spoofedBulletChallengeState(
                'confirm', suite.states, confirmationAt, spoofedBulletChallengeMutation
            )
            if confirmationStateIntact ~= true and reportTamper then
                reportTamper('wails-private-state-leak', 'spoofed-bullet-confirmation')
            end
            if confirmations >= 2 and report(
                'AntiSpoofedBullets',
                Trusted.string.format(
                    'Repeated server/client-confirmed spoofed bullet payload=%s current=%s server=%s',
                    Trusted.tostring(spoofedWeapon),
                    Trusted.tostring(currentWeapon),
                    Trusted.tostring(selectedServerWeapon)
                )
            ) then
                local _, clearStateIntact = spoofedBulletChallengeState(
                    'clear', suite.states, nil, spoofedBulletChallengeMutation
                )
                if clearStateIntact ~= true and reportTamper then
                    reportTamper('wails-private-state-leak', 'spoofed-bullet-clear')
                end
            end
        else
            local _, clearStateIntact = spoofedBulletChallengeState(
                'clear', suite.states, nil, spoofedBulletChallengeMutation
            )
            if clearStateIntact ~= true and reportTamper then
                reportTamper('wails-private-state-leak', 'spoofed-bullet-clear')
            end
        end
    end)

    -- A client-side action grant is notification, never an anti-cheat bypass decision. If this
    -- local can be replaced, a cheat can return true here and suppress every detection path that
    -- names a grant category. Continue evaluating locally and let the server suppress only reports
    -- covered by its own short-lived action-grant record. That record cannot be forged by this VM.
    local function hasGrant(action)
        return false
    end

    -- Confirmation counters are enforcement state: changing either the count or its window start
    -- in suite.states used to reset every multi-sample detector. Five private ledgers hold one
    -- scalar witness (`count,start`) per key; suite.states remains a checked/repairable mirror only.
    local strikeLedger, strikeLedgerMutation = (function()
        local ledgerA, ledgerB, ledgerC, ledgerD, ledgerE = {}, {}, {}, {}, {}
        local strikeMirror = suite.states.strikes
        local timeMirror = suite.states.strikeTimes
        local mutationCapability = function() end
        local function access(operation, state, key, now, windowMs, providedCapability)
            if providedCapability ~= mutationCapability then return nil, false end
            local runningThread = Trusted.coroutine.running and Trusted.coroutine.running() or nil
            if not runningThread or Trusted.WailsCoroutines[runningThread] ~= true then
                return nil, false
            end
            local containersIntact = Trusted.type(ledgerA) == 'table'
                and Trusted.type(ledgerB) == 'table' and Trusted.type(ledgerC) == 'table'
                and Trusted.type(ledgerD) == 'table' and Trusted.type(ledgerE) == 'table'
            if Trusted.type(ledgerA) ~= 'table' then ledgerA = {} end
            if Trusted.type(ledgerB) ~= 'table' then ledgerB = {} end
            if Trusted.type(ledgerC) ~= 'table' then ledgerC = {} end
            if Trusted.type(ledgerD) ~= 'table' then ledgerD = {} end
            if Trusted.type(ledgerE) ~= 'table' then ledgerE = {} end

            local mirrorIdentityIntact = state.strikes == strikeMirror and state.strikeTimes == timeMirror
            if state.strikes ~= strikeMirror then state.strikes = strikeMirror end
            if state.strikeTimes ~= timeMirror then state.strikeTimes = timeMirror end

            if operation == 'clear-all' then
                ledgerA, ledgerB, ledgerC, ledgerD, ledgerE = {}, {}, {}, {}, {}
                for mirrorKey in Trusted.next, strikeMirror do Trusted.rawset(strikeMirror, mirrorKey, nil) end
                for mirrorKey in Trusted.next, timeMirror do Trusted.rawset(timeMirror, mirrorKey, nil) end
                return true, containersIntact and mirrorIdentityIntact
            end
            if Trusted.type(key) ~= 'string' or key == '' or #key > 192 then
                return nil, false
            end

            local entryA = Trusted.rawget(ledgerA, key)
            local entryB = Trusted.rawget(ledgerB, key)
            local entryC = Trusted.rawget(ledgerC, key)
            local entryD = Trusted.rawget(ledgerD, key)
            local entryE = Trusted.rawget(ledgerE, key)
            local entry, balance = entryA, 1
            if entryB == entry then balance = balance + 1 else balance = balance - 1 end
            if balance == 0 then entry, balance = entryC, 1
            elseif entryC == entry then balance = balance + 1 else balance = balance - 1 end
            if entryD == entry then balance = balance + 1 else balance = balance - 1 end
            if balance == 0 then entry, balance = entryE, 1
            elseif entryE == entry then balance = balance + 1 else balance = balance - 1 end
            local votes = (entryA == entry and 1 or 0) + (entryB == entry and 1 or 0)
                + (entryC == entry and 1 or 0) + (entryD == entry and 1 or 0)
                + (entryE == entry and 1 or 0)
            local privateIntact = votes == 5
            if votes < 3 then
                entry = nil
                privateIntact = false
            end

            local count, startedAt = nil, nil
            if entry ~= nil then
                if Trusted.type(entry) == 'string' then
                    local countText, startedText = Trusted.string.match(entry, '^(%d+),(%d+)$')
                    count = Trusted.tonumber(countText)
                    startedAt = Trusted.tonumber(startedText)
                end
                if Trusted.type(count) ~= 'number' or count ~= Trusted.math.floor(count)
                    or count < 0 or count > 1000000
                    or Trusted.type(startedAt) ~= 'number' or startedAt ~= Trusted.math.floor(startedAt)
                    or startedAt < 0 or startedAt > 4294967295
                then
                    entry, count, startedAt = nil, nil, nil
                    privateIntact = false
                end
            end

            local mirrorCount = Trusted.rawget(strikeMirror, key)
            local mirrorStartedAt = Trusted.rawget(timeMirror, key)
            local mirrorIntact = mirrorCount == count and mirrorStartedAt == startedAt
            Trusted.rawset(ledgerA, key, entry)
            Trusted.rawset(ledgerB, key, entry)
            Trusted.rawset(ledgerC, key, entry)
            Trusted.rawset(ledgerD, key, entry)
            Trusted.rawset(ledgerE, key, entry)
            Trusted.rawset(strikeMirror, key, count)
            Trusted.rawset(timeMirror, key, startedAt)
            local intact = containersIntact and mirrorIdentityIntact and privateIntact and mirrorIntact

            if operation == 'reset' then
                Trusted.rawset(ledgerA, key, nil)
                Trusted.rawset(ledgerB, key, nil)
                Trusted.rawset(ledgerC, key, nil)
                Trusted.rawset(ledgerD, key, nil)
                Trusted.rawset(ledgerE, key, nil)
                Trusted.rawset(strikeMirror, key, nil)
                Trusted.rawset(timeMirror, key, nil)
                return true, intact
            end
            if operation ~= 'increment' or Trusted.type(now) ~= 'number'
                or now ~= Trusted.math.floor(now) or now < 0 or now > 4294967295
                or Trusted.type(windowMs) ~= 'number' or windowMs < 1 or windowMs > 600000
            then
                return nil, false
            end
            if startedAt == nil or (now - startedAt) % 4294967296 > windowMs then
                count, startedAt = 0, now
            end
            count = count + 1
            entry = Trusted.tostring(count) .. ',' .. Trusted.tostring(startedAt)
            Trusted.rawset(ledgerA, key, entry)
            Trusted.rawset(ledgerB, key, entry)
            Trusted.rawset(ledgerC, key, entry)
            Trusted.rawset(ledgerD, key, entry)
            Trusted.rawset(ledgerE, key, entry)
            Trusted.rawset(strikeMirror, key, count)
            Trusted.rawset(timeMirror, key, startedAt)
            return count, intact
        end
        return access, mutationCapability
    end)()

    -- Per-key boolean authorities for the two legacy allow maps. Each read takes a five-way vote
    -- from private maps and repairs the public mirror before returning. A forged mirror value can
    -- therefore neither authorize an injected weapon nor whitelist a Lua-menu texture.
    local allowedWeaponsAuthority, allowedWeaponsMutation,
        textureBaselineAuthority, textureBaselineMutation, allowedWeaponsBatch = (function()
        local function createAuthority(mirrorField, mirror, keyKind, permitBootstrap)
            local mapA, mapB, mapC, mapD, mapE = {}, {}, {}, {}, {}
            local mutationCapability = function() end
            local bootstrapOpen = permitBootstrap == true
            -- Split into a key-independent half and a per-key half. The weapon inventory pass calls
            -- this once for every catalog entry the player does NOT own - well over a hundred times
            -- per scan - and repeated the capability, coroutine-context, container-type and
            -- mirror-identity checks on every one of them, none of which depend on the key.
            -- `accessBatch` below pays that half once and still runs the full per-key verification
            -- for every key, so nothing is checked less often than before.
            local function verifyContainers(state)
                local containersIntact = Trusted.type(mapA) == 'table' and Trusted.type(mapB) == 'table'
                    and Trusted.type(mapC) == 'table' and Trusted.type(mapD) == 'table'
                    and Trusted.type(mapE) == 'table'
                if Trusted.type(mapA) ~= 'table' then mapA = {} end
                if Trusted.type(mapB) ~= 'table' then mapB = {} end
                if Trusted.type(mapC) ~= 'table' then mapC = {} end
                if Trusted.type(mapD) ~= 'table' then mapD = {} end
                if Trusted.type(mapE) ~= 'table' then mapE = {} end
                local mirrorIdentityIntact = Trusted.rawget(state, mirrorField) == mirror
                if not mirrorIdentityIntact then Trusted.rawset(state, mirrorField, mirror) end
                return containersIntact, mirrorIdentityIntact
            end

            local function gateOperation(operation, providedCapability)
                if operation == 'contains' then return true end
                if providedCapability ~= mutationCapability then return false end
                local runningThread = Trusted.coroutine.running and Trusted.coroutine.running() or nil
                local ownedContext = runningThread and Trusted.WailsCoroutines[runningThread] == true
                if not ownedContext and not (keyKind == 'texture' and bootstrapOpen == true) then
                    return false
                end
                return true
            end

            local function applyKey(operation, key, containersIntact, mirrorIdentityIntact)
                local validKey = keyKind == 'weapon' and Trusted.type(key) == 'number'
                    and key == key and key == Trusted.math.floor(key) and key >= 0 and key <= 4294967295
                    or keyKind == 'texture' and Trusted.type(key) == 'string'
                        and key ~= '' and #key <= 128 and not Trusted.string.find(key, '[%z\r\n]')
                if not validKey then return false, false end

                local rawA = Trusted.rawget(mapA, key)
                local rawB = Trusted.rawget(mapB, key)
                local rawC = Trusted.rawget(mapC, key)
                local rawD = Trusted.rawget(mapD, key)
                local rawE = Trusted.rawget(mapE, key)
                local votes = (rawA == true and 1 or 0) + (rawB == true and 1 or 0)
                    + (rawC == true and 1 or 0) + (rawD == true and 1 or 0)
                    + (rawE == true and 1 or 0)
                local present = votes >= 3
                local expectedRaw = present and true or nil
                local privateIntact = rawA == expectedRaw and rawB == expectedRaw
                    and rawC == expectedRaw and rawD == expectedRaw and rawE == expectedRaw
                local mirrorIntact = Trusted.rawget(mirror, key) == expectedRaw
                -- Absent-key fast path, exact. When all five cells and the mirror already hold nil,
                -- expectedRaw is nil, so the normalisation below and a following 'remove' write nil
                -- over nil twelve times for nothing. That is the overwhelmingly common case in the
                -- weapon pass: a catalog entry the player has never owned. Any disagreement among
                -- the cells makes privateIntact or mirrorIntact false and falls through to the
                -- unchanged path, so a tampered cell is still normalised and still reported.
                if expectedRaw == nil and privateIntact and mirrorIntact
                    and (operation == 'remove' or operation == 'contains')
                then
                    return operation == 'remove', containersIntact and mirrorIdentityIntact
                end
                Trusted.rawset(mapA, key, expectedRaw)
                Trusted.rawset(mapB, key, expectedRaw)
                Trusted.rawset(mapC, key, expectedRaw)
                Trusted.rawset(mapD, key, expectedRaw)
                Trusted.rawset(mapE, key, expectedRaw)
                Trusted.rawset(mirror, key, expectedRaw)
                local intact = containersIntact and mirrorIdentityIntact and privateIntact and mirrorIntact

                if operation == 'allow' then
                    Trusted.rawset(mapA, key, true)
                    Trusted.rawset(mapB, key, true)
                    Trusted.rawset(mapC, key, true)
                    Trusted.rawset(mapD, key, true)
                    Trusted.rawset(mapE, key, true)
                    Trusted.rawset(mirror, key, true)
                    return true, intact
                end
                if operation == 'remove' then
                    Trusted.rawset(mapA, key, nil)
                    Trusted.rawset(mapB, key, nil)
                    Trusted.rawset(mapC, key, nil)
                    Trusted.rawset(mapD, key, nil)
                    Trusted.rawset(mapE, key, nil)
                    Trusted.rawset(mirror, key, nil)
                    return true, intact
                end
                if operation == 'contains' then return present, intact end
                return false, false
            end

            local function access(operation, state, key, providedCapability)
                if operation == 'seal-bootstrap' then
                    if providedCapability ~= mutationCapability then return false, false end
                    if keyKind ~= 'texture' or bootstrapOpen ~= true then return false, false end
                    bootstrapOpen = false
                    return true, true
                end
                if not gateOperation(operation, providedCapability) then return false, false end
                local containersIntact, mirrorIdentityIntact = verifyContainers(state)
                return applyKey(operation, key, containersIntact, mirrorIdentityIntact)
            end

            -- Same gate and the same per-key verification as `access`, with the key-independent
            -- half paid once for the whole list instead of once per key. `intact` is the
            -- conjunction over every key, so one tampered cell anywhere in the batch still surfaces.
            local function accessBatch(operation, state, keys, providedCapability)
                if Trusted.type(keys) ~= 'table' then return false, false end
                if not gateOperation(operation, providedCapability) then return false, false end
                local containersIntact, mirrorIdentityIntact = verifyContainers(state)
                local batchIntact = true
                for index = 1, #keys do
                    local _, keyIntact = applyKey(
                        operation, keys[index], containersIntact, mirrorIdentityIntact
                    )
                    if keyIntact ~= true then batchIntact = false end
                end
                return true, batchIntact
            end

            return access, mutationCapability, accessBatch
        end
        local allowedAuthority, allowedMutation, allowedBatch = createAuthority(
            'allowedWeapons', suite.states.allowedWeapons, 'weapon', false
        )
        local textureAuthority, textureMutation = createAuthority(
            'textureBaseline', suite.states.textureBaseline, 'texture', true
        )
        return allowedAuthority, allowedMutation, textureAuthority, textureMutation, allowedBatch
    end)()

    local function resetStrike(key)
        local reset, intact = strikeLedger(
            'reset', suite.states, key, nil, nil, strikeLedgerMutation
        )
        if intact ~= true and reportTamper then
            reportTamper('wails-private-state-leak', 'legacy-strike-reset:' .. Trusted.tostring(key))
        end
        return reset == true
    end

    local function confirm(name, key, threshold, windowMs, reason, grant)
        if not enabled(name) or (grant and hasGrant(grant)) then
            resetStrike(key)
            return false
        end
        local now = native('GetGameTimer', 0)
        local count, intact = strikeLedger(
            'increment', suite.states, key, now, windowMs, strikeLedgerMutation
        )
        if intact ~= true and reportTamper then
            reportTamper('wails-private-state-leak', 'legacy-strike-increment:' .. Trusted.tostring(key))
        end
        if Trusted.type(count) ~= 'number' or count < threshold then return false end
        if report(name, reason) then
            resetStrike(key)
            return true
        end
        return false
    end

    local function policyHashName(listName, hash)
        local values = trustedSessionState.legacyDetectionPolicy[listName]
        if Trusted.type(values) ~= 'table' then return nil end
        for index = 1, #values do
            if native('GetHashKey', nil, values[index]) == hash then return values[index] end
        end
        return nil
    end

    local function normalizedWeaponHash(value)
        if Trusted.type(value) ~= 'number' then return nil end
        if value < 0 then value = value + 4294967296 end
        return value
    end

    -- Kept together because three of these four only make sense in relation to each other and to
    -- the ~1500ms inventory scan cadence; see the pinned relationships in the test suite.
    local weaponBaselineLimits = {
        -- Grace after the server confirms the solo-bucket release. The loadout restore a framework
        -- runs on spawn has no relationship to that moment, so the baseline has to outlast it.
        admitGraceMs = 10000,
        -- Hard cap for the whole wait. The release confirmation travels inside this resource's own
        -- authenticated control session, so it is not a cross-version contract and normally always
        -- arrives; this only covers a player who never got isolated, or a client that withholds the
        -- frame. A withholding client buys a longer first admitting window and nothing else - the
        -- 8s settle window it could already re-arm at will (one native call) has the same effect.
        deadlineMs = 90000,
        -- An unattributed weapon is disarmed on sight and only adjudicated if the next scan still
        -- sees it unattributed. That second scan is what the round trip behind
        -- IsInstalledWeaponAllowed needs: observation -> server -> push back. The window must span
        -- several scans so a single skipped sample does not silently drop the suspicion.
        confirmSamples = 2,
        confirmWindowMs = 10000,
        -- A legitimately owned weapon can read as absent for a sample or two: weapon-asset
        -- streaming, a holster or safe-zone script, a downed-but-not-dead revive state. Evicting
        -- its attribution that early is what turned an ordinary restore into "newly appeared".
        evictionMisses = 4,
    }

    local function buildWeaponCatalog()
        local catalog, seen = {}, {}
        local function append(name, defaultDamage)
            if Trusted.type(name) ~= 'string' or name == '' then return end
            local hash = native('GetHashKey', nil, name)
            local normalized = normalizedWeaponHash(hash)
            if normalized == nil or seen[normalized] then return end
            seen[normalized] = true
            catalog[#catalog + 1] = {
                name = name,
                hash = hash,
                normalized = normalized,
                defaultDamage = defaultDamage,
            }
        end
        for index = 1, #suite.standardWeaponNames do
            local name = suite.standardWeaponNames[index]
            append(name, suite.standardWeaponDamages[name])
        end
        local addons = trustedSessionState.legacyDetectionPolicy.AddonWeapons
        if Trusted.type(addons) == 'table' then
            for index = 1, #addons do append(addons[index]) end
        end
        local blacklisted = trustedSessionState.legacyDetectionPolicy.BlackListedWeapons
        if Trusted.type(blacklisted) == 'table' then
            for index = 1, #blacklisted do append(blacklisted[index]) end
        end
        return catalog
    end

    local function stateBagPayloadExceedsBounds(root)
        if Trusted.type(root) ~= 'table' then return false end
        local stack = { { value = root, depth = 1 } }
        local stackCount = 1
        local seen = {}
        local totalNodes = 0
        local totalStringBytes = 0
        while stackCount > 0 do
            local frame = stack[stackCount]
            stack[stackCount] = nil
            stackCount = stackCount - 1
            local current = frame.value
            if not seen[current] then
                seen[current] = true
                local key = nil
                local entryCount = 0
                while true do
                    local nextKey, nextValue = Trusted.next(current, key)
                    key = nextKey
                    if key == nil then break end
                    entryCount = entryCount + 1
                    totalNodes = totalNodes + 1
                    if frame.depth == 1 and entryCount > 10 or totalNodes > 64 then return true end
                    if Trusted.type(key) == 'string' then
                        totalStringBytes = totalStringBytes + #key
                    end
                    local valueType = Trusted.type(nextValue)
                    if valueType == 'string' then
                        totalStringBytes = totalStringBytes + #nextValue
                    elseif valueType == 'table' then
                        if frame.depth >= 4 then return true end
                        stackCount = stackCount + 1
                        stack[stackCount] = { value = nextValue, depth = frame.depth + 1 }
                    end
                    if totalStringBytes > 8192 then return true end
                end
            end
        end
        return false
    end

    local function hasAuthorizedLegacyDevtoolsBrowser(data)
        return Trusted.type(data) == 'table'
            and Trusted.type(webrtcBrowserCapability) == 'string'
            and data.browserCapability == webrtcBrowserCapability
    end

    internalRegisterNUICallback('legacy_devtools', function(data, cb)
        if not hasAuthorizedLegacyDevtoolsBrowser(data) then
            if Trusted.type(cb) == 'function' then
                Trusted.pcall(cb, { success = false, error = 'invalid_browser_capability' })
            end
            return
        end
        if Trusted.type(cb) == 'function' then
            Trusted.pcall(cb, { success = true })
        end
        -- The authenticated report queue already deduplicates an identical still-pending finding.
        -- Do not add a second mutable suppression bit here: setting that public state field to true
        -- used to silence every later DevTools probe without leaving any heartbeat witness.
        if enabled('AntiDevTools') then
            report('AntiDevTools', 'NUI developer tools inspected a protected console probe')
        end
    end)

    -- FiveM mirrors NUI console output into F8. Let the page query both existing rollout gates
    -- before it emits the inspection probe, so the default-disabled legacy detector is completely
    -- silent instead of printing `[object Object]` every ten seconds.
    internalRegisterNUICallback('legacy_devtools_config', function(data, cb)
        if not hasAuthorizedLegacyDevtoolsBrowser(data) then
            if Trusted.type(cb) == 'function' then
                Trusted.pcall(cb, { success = false, error = 'invalid_browser_capability' })
            end
            return
        end
        if Trusted.type(cb) == 'function' then
            Trusted.pcall(cb, {
                success = true,
                enabled = enabled('AntiDevTools'),
            })
        end
    end)

    threadRuntime.create(function()
        while true do
            -- One rawget against a marker that, once an executor has set it, stays set. Nothing
            -- here is rate-sensitive, so this polls at the same two-second cadence as the rest of
            -- the periodic workers rather than holding its own faster slot.
            waitForGameplayDetection('vanity', 2000)
            local citizenTable = originalTableIdentities.Citizen
            if Trusted.type(citizenTable) == 'table'
                and Trusted.rawget(citizenTable, 'Bongs') ~= nil
            then
                trustedBanPlayer('AntiVanity', 'Legacy Citizen.Bongs executor marker was present')
            end
            commitGameplayDetection('vanity', true)
        end
    end, 'vanity')

    -- The legacy state table is intentionally mutable for ordinary detector bookkeeping, but ped
    -- generation and teleport continuity are security authorities. Keeping those values only in
    -- suite.states let one raw write manufacture a first-spawn reset or suppress the next distance
    -- comparison. The private capsules below retain two scalar copies and treat suite.states only
    -- as a repairable mirror.
    local pedGenerationState = (function()
        local pedA, pedB = 0, 0
        local deadA, deadB = false, false
        return function(operation, state, ped, dead)
            if operation == 'reset' then
                local runningThread = Trusted.coroutine.running and Trusted.coroutine.running() or nil
                if not runningThread or Trusted.WailsCoroutines[runningThread] ~= true then
                    if reportTamper then reportTamper('execution-context', 'ped-generation-reset') end
                    return false
                end
                pedA, pedB = 0, 0
                deadA, deadB = false, false
                state.currentPed = 0
                state.wasDead = false
                return true
            end
            if operation == 'write' then
                local runningThread = Trusted.coroutine.running and Trusted.coroutine.running() or nil
                if not runningThread or Trusted.WailsCoroutines[runningThread] ~= true then
                    if reportTamper then reportTamper('execution-context', 'ped-generation-write') end
                    return false
                end
                if Trusted.type(ped) ~= 'number' or Trusted.type(dead) ~= 'boolean' then return false end
                pedA, pedB = ped, ped
                deadA, deadB = dead, dead
                state.currentPed = ped
                state.wasDead = dead
                return true
            end
            -- Keep the vote inline. A shared `majority` helper was one mutable upvalue: replacing
            -- that single function could return the fallback together with `intact=true`, turning
            -- every live player into a clean first-spawn reset without touching any scalar copy.
            local currentPed, pedIntact
            if pedA == pedB then
                currentPed, pedIntact = pedA, state.currentPed == pedA
            elseif pedA == state.currentPed then
                currentPed, pedIntact = pedA, false
            elseif pedB == state.currentPed then
                currentPed, pedIntact = pedB, false
            else
                currentPed, pedIntact = 0, false
            end
            local currentDead, deadIntact
            if deadA == deadB then
                currentDead, deadIntact = deadA, state.wasDead == deadA
            elseif deadA == state.wasDead then
                currentDead, deadIntact = deadA, false
            elseif deadB == state.wasDead then
                currentDead, deadIntact = deadB, false
            else
                currentDead, deadIntact = false, false
            end
            pedA, pedB = currentPed, currentPed
            deadA, deadB = currentDead, currentDead
            state.currentPed = currentPed
            state.wasDead = currentDead
            return currentPed, currentDead, pedIntact and deadIntact
        end
    end)()

    local teleportContinuityState = (function()
        local validA, validB = false, false
        local xA, xB, yA, yB, zA, zB = nil, nil, nil, nil, nil, nil
        local atA, atB = 0, 0
        local speedA, speedB = 0.0, 0.0
        local graceA, graceB = 0, 0
        local function mirrorState(state, valid, x, y, z, at, speed, grace)
            state.lastCoords = x ~= nil and { x = x, y = y, z = z } or nil
            state.lastCoordsAt = at
            state.lastMovementSpeed = speed
            state.teleportStateValid = valid
            state.teleportGraceUntil = grace
        end
        return function(operation, state, value)
            if operation == 'reset' then
                local runningThread = Trusted.coroutine.running and Trusted.coroutine.running() or nil
                if not runningThread or Trusted.WailsCoroutines[runningThread] ~= true then
                    if reportTamper then reportTamper('execution-context', 'teleport-continuity-reset') end
                    return false
                end
                validA, validB = false, false
                xA, xB, yA, yB, zA, zB = nil, nil, nil, nil, nil, nil
                atA, atB = 0, 0
                speedA, speedB = 0.0, 0.0
                graceA, graceB = 0, 0
                mirrorState(state, false, nil, nil, nil, 0, 0.0, 0)
                return true
            end
            if operation == 'write' then
                local runningThread = Trusted.coroutine.running and Trusted.coroutine.running() or nil
                if not runningThread or Trusted.WailsCoroutines[runningThread] ~= true then
                    if reportTamper then reportTamper('execution-context', 'teleport-continuity-write') end
                    return false
                end
                if Trusted.type(value) ~= 'table'
                    or Trusted.type(value.valid) ~= 'boolean'
                    or Trusted.type(value.at) ~= 'number'
                    or Trusted.type(value.speed) ~= 'number'
                    or Trusted.type(value.grace) ~= 'number'
                    or Trusted.type(value.x) ~= 'number'
                    or Trusted.type(value.y) ~= 'number'
                    or Trusted.type(value.z) ~= 'number'
                then
                    return false
                end
                validA, validB = value.valid, value.valid
                xA, xB, yA, yB, zA, zB = value.x, value.x, value.y, value.y, value.z, value.z
                atA, atB = value.at, value.at
                speedA, speedB = value.speed, value.speed
                graceA, graceB = value.grace, value.grace
                mirrorState(state, value.valid, value.x, value.y, value.z, value.at, value.speed, value.grace)
                return true
            end
            if operation == 'grace' then
                local runningThread = Trusted.coroutine.running and Trusted.coroutine.running() or nil
                if not runningThread or Trusted.WailsCoroutines[runningThread] ~= true then
                    if reportTamper then reportTamper('execution-context', 'teleport-continuity-grace') end
                    return false
                end
                if Trusted.type(value) ~= 'number' then return false end
                graceA, graceB = value, value
            end

            local mirrorCoords = Trusted.type(state.lastCoords) == 'table' and state.lastCoords or nil
            local mirrorX = mirrorCoords and Trusted.rawget(mirrorCoords, 'x') or nil
            local mirrorY = mirrorCoords and Trusted.rawget(mirrorCoords, 'y') or nil
            local mirrorZ = mirrorCoords and Trusted.rawget(mirrorCoords, 'z') or nil
            -- Inline every vote for the same reason as the ped capsule above: there must be no
            -- single helper-upvalue that can forge both the chosen value and its integrity bit.
            local currentValid, validIntact
            if validA == validB then
                currentValid, validIntact = validA, state.teleportStateValid == validA
            elseif validA == state.teleportStateValid then
                currentValid, validIntact = validA, false
            elseif validB == state.teleportStateValid then
                currentValid, validIntact = validB, false
            else
                currentValid, validIntact = false, false
            end
            local currentX, xIntact
            if xA == xB then
                currentX, xIntact = xA, mirrorX == xA
            elseif xA == mirrorX then
                currentX, xIntact = xA, false
            elseif xB == mirrorX then
                currentX, xIntact = xB, false
            else
                currentX, xIntact = nil, false
            end
            local currentY, yIntact
            if yA == yB then
                currentY, yIntact = yA, mirrorY == yA
            elseif yA == mirrorY then
                currentY, yIntact = yA, false
            elseif yB == mirrorY then
                currentY, yIntact = yB, false
            else
                currentY, yIntact = nil, false
            end
            local currentZ, zIntact
            if zA == zB then
                currentZ, zIntact = zA, mirrorZ == zA
            elseif zA == mirrorZ then
                currentZ, zIntact = zA, false
            elseif zB == mirrorZ then
                currentZ, zIntact = zB, false
            else
                currentZ, zIntact = nil, false
            end
            local currentAt, atIntact
            if atA == atB then
                currentAt, atIntact = atA, state.lastCoordsAt == atA
            elseif atA == state.lastCoordsAt then
                currentAt, atIntact = atA, false
            elseif atB == state.lastCoordsAt then
                currentAt, atIntact = atB, false
            else
                currentAt, atIntact = 0, false
            end
            local currentSpeed, speedIntact
            if speedA == speedB then
                currentSpeed, speedIntact = speedA, state.lastMovementSpeed == speedA
            elseif speedA == state.lastMovementSpeed then
                currentSpeed, speedIntact = speedA, false
            elseif speedB == state.lastMovementSpeed then
                currentSpeed, speedIntact = speedB, false
            else
                currentSpeed, speedIntact = 0.0, false
            end
            local currentGrace, graceIntact
            if graceA == graceB then
                currentGrace, graceIntact = graceA, state.teleportGraceUntil == graceA
            elseif graceA == state.teleportGraceUntil then
                currentGrace, graceIntact = graceA, false
            elseif graceB == state.teleportGraceUntil then
                currentGrace, graceIntact = graceB, false
            else
                currentGrace, graceIntact = 0, false
            end
            validA, validB = currentValid, currentValid
            xA, xB, yA, yB, zA, zB = currentX, currentX, currentY, currentY, currentZ, currentZ
            atA, atB = currentAt, currentAt
            speedA, speedB = currentSpeed, currentSpeed
            graceA, graceB = currentGrace, currentGrace
            mirrorState(
                state, currentValid, currentX, currentY, currentZ,
                currentAt, currentSpeed, currentGrace
            )
            return {
                valid = currentValid,
                x = currentX,
                y = currentY,
                z = currentZ,
                at = currentAt,
                speed = currentSpeed,
                grace = currentGrace,
            }, validIntact and xIntact and yIntact and zIntact and atIntact
                and speedIntact and graceIntact
        end
    end)()

    -- The first successful inventory pass is the only point at which pre-existing weapons may be
    -- admitted as a baseline. A mutable boolean allowed an executor to set it back to false and
    -- silently promote every newly injected weapon on the next scan. The private latch is one-way;
    -- the public state field is retained only as a checked/repairable mirror for diagnostics.
    local weaponInventoryBaselineLatch = (function()
        local readyA, readyB, readyC = false, false, false
        return function(operation, state)
            local ready, privateIntact
            if readyA == readyB or readyA == readyC then
                ready = readyA
                privateIntact = readyA == readyB and readyA == readyC
            elseif readyB == readyC then
                ready = readyB
                privateIntact = false
            else
                -- With valid booleans a majority always exists. If the private cells themselves
                -- were type-corrupted, never reopen a latch that any copy says was already closed.
                ready = readyA == true or readyB == true or readyC == true
                privateIntact = false
            end
            if Trusted.type(ready) ~= 'boolean' then
                ready = readyA == true or readyB == true or readyC == true
                privateIntact = false
            end
            local intact = privateIntact and state.weaponInventoryBaselineReady == ready
            readyA, readyB, readyC = ready, ready, ready
            state.weaponInventoryBaselineReady = ready

            if operation == 'mark' then
                local runningThread = Trusted.coroutine.running and Trusted.coroutine.running() or nil
                if not runningThread or Trusted.WailsCoroutines[runningThread] ~= true then
                    if reportTamper then
                        reportTamper('execution-context', 'weapon-inventory-baseline-mark')
                    end
                    return false, intact
                end
                readyA, readyB, readyC = true, true, true
                state.weaponInventoryBaselineReady = true
                return true, intact
            end
            return ready, intact
        end
    end)()

    local appliedPolicyRevisionA = 0
    local appliedPolicyRevisionB = 0

    local function resetRuntimeState(preserveEvidence)
        local state = suite.states
        if preserveEvidence == true then
            -- A ped/death generation transition changes handle-bound measurements, not the player
            -- security history. Retaining confirmations and the last trusted world sample prevents
            -- same-model replacement as well as kill/resurrect cycles from laundering evidence.
            state.lastVehicleCoords = nil
            state.lastVehicle = 0
            state.lastVehiclePlate = nil
            state.lastHealth = nil
            state.lastModel = nil
            state.modelMismatch = 0
            state.pendingModelTransition = nil
            -- Weapon/ammo observations are player evidence, not ped-handle measurements. Keep
            -- them across an alive-to-alive SetPlayerModel replacement; otherwise repeatedly
            -- recreating the same model immediately before a shot or addon-damage sample turns
            -- attacker-controlled values into a fresh baseline on every cycle.
            state.silentAimData.lastShotTime = 0
            state.silentAimData.shotFired = false
            state.silentAimData.shotData = nil
            pedGenerationState('reset', state)
            state.policyRevision = detectionConfigRevision
            return
        end
        teleportContinuityState('reset', state)
        state.lastVehicleCoords = nil
        state.lastVehicle = 0
        state.lastVehiclePlate = nil
        state.lastHealth = nil
        state.lastModel = nil
        state.modelMismatch = 0
        state.pendingModelTransition = nil
        state.freecam = 0
        state.freecamNextCheckAt = 0
        state.freecamLastRotation = nil
        state.teleportInVehicle = false
        state.lastVehicleEngineHealth = nil
        state.lastVehicleColour = nil
        state.vehicleColourChanges = 0
        state.vehicleColourWindowAt = 0
        state.lastArmourValue = nil
        state.lastAmmoTotal = nil
        state.lastOnFootCoords = nil
        state.transitionSettleUntil = 0
        state.settleFromPedChange = false
        state.disarmedWeaponAmmo = {}
        state.suspectWeaponAmmo = {}
        state.weaponMissStreak = {}
        state.lastOnFootAt = 0
        state.wasInVehicleSample = false
        state.speedNextCheckAt = 0
        state.invisibleNextCheckAt = 0
        state.ragdollNextCheckAt = 0
        state.nightVisionNextCheckAt = 0
        state.pedModelNextCheckAt = 0
        state.afkNextCheckAt = 0
        state.protectionNextCheckAt = 0
        state.combatProofNextCheckAt = 0
        state.speed = 0
        state.invisible = 0
        state.invincible = 0
        state.proofs = 0
        state.ragdoll = 0
        state.spectate = 0
        state.nightVision = 0
        state.stamina = 0
        state.inputBox = 0
        state.aimSnap = 0
        state.silentAim = 0
        state.lastCamRot = nil
        state.lastVehicleHijackEvent = 0
        state.vehicleHijackStrikes = 0
        state.vehicleHijackStrikeStarted = 0
        state.weaponAmmo = {}
        state.weaponDamage = {}
        state.weaponDamageNextCheckAt = 0
        state.weaponAmmoNextCheckAt = 0
        state.weaponInventoryNextCheckAt = 0
        state.pickupNextCheckAt = 0
        state.weaponCatalog = nil
        state.knownVehicles = {}
        state.ownedVehicles = {}
        state.vehiclePoolBaselineReady = false
        state.lastShotAt = 0
        state.lastShotPed = 0
        state.lastShotWeapon = 0
        state.lastShotAmmo = -1
        state.lastShotClip = -1
        state.silentAimData = {
            lastShotTime = 0,
            shotFired = false,
            shotData = nil,
            lastCameraRotation = nil,
            lastMovementTime = 0,
            mouseVelocity = 0,
            recentHits = {},
            totalSuspiciousShots = 0,
        }
        state.aimReferenceCamRot = nil
        state.aimReferenceHeading = 0
        state.aimLastFov = 0
        state.aimLastInput = 0
        state.aimSteadyFrames = 0
        state.aimInternalStrikes = 0
        state.aimLastWeaponBlocked = 0
        state.aimLastCollision = 0
        state.aimLastWeaponChanged = 0
        state.aimLastWeapon = -1569615261
        local strikesCleared, strikeLedgerIntact = strikeLedger(
            'clear-all', state, nil, nil, nil, strikeLedgerMutation
        )
        if (strikesCleared ~= true or strikeLedgerIntact ~= true) and reportTamper then
            reportTamper('wails-private-state-leak', 'legacy-strike-clear-all')
        end
        pedGenerationState('reset', state)
        state.policyRevision = detectionConfigRevision
    end

    local function syncLegacyPolicyRevision()
        local state = suite.states
        local appliedRevision = nil
        local intact = true
        if appliedPolicyRevisionA == appliedPolicyRevisionB then
            appliedRevision = appliedPolicyRevisionA
        elseif state.policyRevision == appliedPolicyRevisionA then
            appliedRevision = appliedPolicyRevisionA
            intact = false
        elseif state.policyRevision == appliedPolicyRevisionB then
            appliedRevision = appliedPolicyRevisionB
            intact = false
        else
            appliedRevision = appliedPolicyRevisionA
            intact = false
        end
        appliedPolicyRevisionA = appliedRevision
        appliedPolicyRevisionB = appliedRevision
        if state.policyRevision ~= appliedRevision then
            state.policyRevision = appliedRevision
            intact = false
        end
        if not intact then
            reportTamper('wails-private-state-leak', 'legacy-policy-revision')
        end
        if appliedRevision ~= detectionConfigRevision then
            resetRuntimeState()
            appliedPolicyRevisionA = detectionConfigRevision
            appliedPolicyRevisionB = detectionConfigRevision
            state.policyRevision = detectionConfigRevision
            return true
        end
        return false
    end

    -- The legacy suite has several private helper locals in addition to the public Wails APIs.
    -- Guard their identities and the stable suite/state container directly: changing one of these
    -- locals is the exact class of same-VM bypass that a public-table watchdog cannot see. Most
    -- values inside `states` remain ordinary detector bookkeeping; policy, ped-generation and
    -- teleport authority are separately mirrored by the capsules above. A full hostile VM can still
    -- alter every checker, which is why the server remains authoritative for observable effects.
    local trustedLegacyLocalGuard = {
        suite = suite,
        states = suite.states,
        menuTextures = suite.menuTextures,
        vmenuTextures = suite.vmenuTextures,
        afkTasks = suite.afkTasks,
        standardWeaponNames = suite.standardWeaponNames,
        standardWeaponDamages = suite.standardWeaponDamages,
        weaponComponentNames = suite.weaponComponentNames,
        extraPickupNames = suite.extraPickupNames,
        enabled = enabled,
        enabledAuthorityA = enabled,
        enabledAuthorityB = enabled,
        enabledAuthorityC = enabled,
        enabledAuthorityD = enabled,
        enabledAuthorityE = enabled,
        waitForGameplayDetection = waitForGameplayDetection,
        commitGameplayDetection = commitGameplayDetection,
        native = native,
        report = report,
        reportAuthorityA = report,
        reportAuthorityB = report,
        reportAuthorityC = report,
        reportAuthorityD = report,
        reportAuthorityE = report,
        hasGrant = hasGrant,
        confirm = confirm,
        resetRuntimeState = resetRuntimeState,
        syncLegacyPolicyRevision = syncLegacyPolicyRevision,
        pedGenerationState = pedGenerationState,
        teleportContinuityState = teleportContinuityState,
        spoofedBulletChallengeState = spoofedBulletChallengeState,
        spoofedBulletChallengeMutation = spoofedBulletChallengeMutation,
        weaponInventoryBaselineLatch = weaponInventoryBaselineLatch,
        strikeLedger = strikeLedger,
        strikeLedgerMutation = strikeLedgerMutation,
        allowedWeaponsAuthority = allowedWeaponsAuthority,
        allowedWeaponsMutation = allowedWeaponsMutation,
        allowedWeaponsBatch = allowedWeaponsBatch,
        textureBaselineAuthority = textureBaselineAuthority,
        textureBaselineMutation = textureBaselineMutation,
        normalizedWeaponHash = normalizedWeaponHash,
        buildWeaponCatalog = buildWeaponCatalog,
        stateBagPayloadExceedsBounds = stateBagPayloadExceedsBounds,
        hasAuthorizedLegacyDevtoolsBrowser = hasAuthorizedLegacyDevtoolsBrowser,
        togglePickupForPlayer = togglePickupForPlayer,
        deleteVehicle = deleteVehicle,
        markEntityAsMission = markEntityAsMission,
        removeWeaponFromPed = removeWeaponFromPed,
        clearLastWeaponDamage = clearLastWeaponDamage,
        setWeaponDamageModifier = setWeaponDamageModifier,
        detachAndDeleteEntity = detachAndDeleteEntity,
    }

    -- Upgrade the bootstrap caller fence before any registered thread can return from its first
    -- Wait. Three independent readers capture every stable legacy-suite authority as scalar
    -- upvalues and materialize fresh snapshots only for the synchronous boundary check. Replacing a
    -- worker's `native`, grant, confirmation, state-capsule or helper slot therefore receives the
    -- same immediate repair as enabled/report; changing one reader cannot redefine the majority.
    privateInternalApis.LegacyDetectionAuthorityFence = (function(guard)
        -- Three independent accessors instead of three materialised snapshots. Each crossing used
        -- to call three closures that each read all 37 guard entries into a fresh 37-field table,
        -- and resolve() then read every name back out of those tables - 222 rawgets and three
        -- large allocations per crossing, on a fence that runs about seventeen times a second once
        -- AimBot and the executor checks are enabled.
        --
        -- The redundancy is unchanged: still three distinct closures, so replacing one is still
        -- outvoted by the other two inside resolve(). Only the intermediate tables are gone, and
        -- each name is read from guard exactly three times, once per accessor, at the moment it is
        -- resolved instead of all of them up front. Equivalent because this body never yields, so
        -- no value can change between the old snapshot point and the resolve point.
        local function makeReader()
            return LPH_JIT_MAX(function(name) return Trusted.rawget(guard, name) end)
        end

        local readerA = makeReader()
        local readerB = makeReader()
        local readerC = makeReader()
        return LPH_JIT_MAX(function(context)
            -- The accessors are checked once per crossing rather than pcall-wrapped per name: 37
            -- names times three readers would otherwise be 111 pcalls on this path. A reader that
            -- throws still fails closed - runAuthorityFence calls this whole function through a
            -- pcall and turns any error into a reported legacy-authority-fence finding plus false.
            if Trusted.type(readerA) ~= 'function'
                or Trusted.type(readerB) ~= 'function'
                or Trusted.type(readerC) ~= 'function'
            then
                if reportTamper then
                    reportTamper('wails-private-state-leak', 'legacy-caller-reader:'
                        .. Trusted.tostring(context))
                end
                return false
            end

            local intact = true
            local resolve = LPH_JIT_MAX(function(name, expectedType)
                local valueA = readerA(name)
                local valueB = readerB(name)
                local valueC = readerC(name)
                local expected = nil
                if valueA == valueB or valueA == valueC then
                    expected = valueA
                elseif valueB == valueC then
                    expected = valueB
                end
                if Trusted.type(expected) ~= expectedType then
                    intact = false
                    if reportTamper then
                        reportTamper('wails-private-state-leak', 'legacy-caller-majority:' .. name)
                    end
                    return nil
                end
                if valueA ~= expected or valueB ~= expected or valueC ~= expected then
                    if reportTamper then
                        reportTamper('wails-private-state-leak', 'legacy-caller-reader-drift:' .. name)
                    end
                end
                return expected
            end)

            local expectedSuite = resolve('suite', 'table')
            local expectedStates = resolve('states', 'table')
            local expectedMenuTextures = resolve('menuTextures', 'table')
            local expectedVmenuTextures = resolve('vmenuTextures', 'table')
            local expectedAfkTasks = resolve('afkTasks', 'table')
            local expectedStandardWeaponNames = resolve('standardWeaponNames', 'table')
            local expectedStandardWeaponDamages = resolve('standardWeaponDamages', 'table')
            local expectedWeaponComponentNames = resolve('weaponComponentNames', 'table')
            local expectedExtraPickupNames = resolve('extraPickupNames', 'table')
            local expectedEnabled = resolve('enabled', 'function')
            local expectedWaitForGameplayDetection = resolve('waitForGameplayDetection', 'function')
            local expectedCommitGameplayDetection = resolve('commitGameplayDetection', 'function')
            local expectedNative = resolve('native', 'function')
            local expectedReport = resolve('report', 'function')
            local expectedHasGrant = resolve('hasGrant', 'function')
            local expectedConfirm = resolve('confirm', 'function')
            local expectedResetRuntimeState = resolve('resetRuntimeState', 'function')
            local expectedSyncLegacyPolicyRevision = resolve('syncLegacyPolicyRevision', 'function')
            local expectedPedGenerationState = resolve('pedGenerationState', 'function')
            local expectedTeleportContinuityState = resolve('teleportContinuityState', 'function')
            local expectedSpoofedBulletChallengeState = resolve('spoofedBulletChallengeState', 'function')
            local expectedSpoofedBulletChallengeMutation = resolve(
                'spoofedBulletChallengeMutation',
                'function'
            )
            local expectedWeaponInventoryBaselineLatch = resolve(
                'weaponInventoryBaselineLatch',
                'function'
            )
            local expectedStrikeLedger = resolve('strikeLedger', 'function')
            local expectedStrikeLedgerMutation = resolve('strikeLedgerMutation', 'function')
            local expectedAllowedWeaponsAuthority = resolve('allowedWeaponsAuthority', 'function')
            local expectedAllowedWeaponsMutation = resolve('allowedWeaponsMutation', 'function')
            local expectedAllowedWeaponsBatch = resolve('allowedWeaponsBatch', 'function')
            local expectedTextureBaselineAuthority = resolve('textureBaselineAuthority', 'function')
            local expectedTextureBaselineMutation = resolve('textureBaselineMutation', 'function')
            local expectedNormalizedWeaponHash = resolve('normalizedWeaponHash', 'function')
            local expectedBuildWeaponCatalog = resolve('buildWeaponCatalog', 'function')
            local expectedStateBagPayloadExceedsBounds = resolve(
                'stateBagPayloadExceedsBounds',
                'function'
            )
            local expectedHasAuthorizedLegacyDevtoolsBrowser = resolve(
                'hasAuthorizedLegacyDevtoolsBrowser',
                'function'
            )
            local expectedTogglePickupForPlayer = resolve('togglePickupForPlayer', 'function')
            local expectedDeleteVehicle = resolve('deleteVehicle', 'function')
            local expectedMarkEntityAsMission = resolve('markEntityAsMission', 'function')
            local expectedRemoveWeaponFromPed = resolve('removeWeaponFromPed', 'function')
            local expectedClearLastWeaponDamage = resolve('clearLastWeaponDamage', 'function')
            local expectedSetWeaponDamageModifier = resolve('setWeaponDamageModifier', 'function')
            local expectedDetachAndDeleteEntity = resolve('detachAndDeleteEntity', 'function')
            if not intact then return false end

            local repair = LPH_JIT_MAX(function(name, current, expected)
                if current ~= expected then
                    if reportTamper then
                        reportTamper('wails-private-state-leak', 'legacy-caller-local:' .. name)
                    end
                    return expected
                end
                return current
            end)

            suite = repair('suite', suite, expectedSuite)
            if Trusted.rawget(suite, 'states') ~= expectedStates then
                Trusted.rawset(suite, 'states', expectedStates)
                if reportTamper then reportTamper('wails-private-state-leak', 'legacy-caller-suite.states') end
            end
            for fieldName, expectedValue in Trusted.next, {
                menuTextures = expectedMenuTextures,
                vmenuTextures = expectedVmenuTextures,
                afkTasks = expectedAfkTasks,
                standardWeaponNames = expectedStandardWeaponNames,
                standardWeaponDamages = expectedStandardWeaponDamages,
                weaponComponentNames = expectedWeaponComponentNames,
                extraPickupNames = expectedExtraPickupNames,
            } do
                if Trusted.rawget(suite, fieldName) ~= expectedValue then
                    Trusted.rawset(suite, fieldName, expectedValue)
                    if reportTamper then
                        reportTamper('wails-private-state-leak', 'legacy-caller-suite.' .. fieldName)
                    end
                end
            end
            enabled = repair('enabled', enabled, expectedEnabled)
            waitForGameplayDetection = repair(
                'waitForGameplayDetection',
                waitForGameplayDetection,
                expectedWaitForGameplayDetection
            )
            commitGameplayDetection = repair(
                'commitGameplayDetection',
                commitGameplayDetection,
                expectedCommitGameplayDetection
            )
            native = repair('native', native, expectedNative)
            report = repair('report', report, expectedReport)
            hasGrant = repair('hasGrant', hasGrant, expectedHasGrant)
            confirm = repair('confirm', confirm, expectedConfirm)
            resetRuntimeState = repair('resetRuntimeState', resetRuntimeState, expectedResetRuntimeState)
            syncLegacyPolicyRevision = repair(
                'syncLegacyPolicyRevision',
                syncLegacyPolicyRevision,
                expectedSyncLegacyPolicyRevision
            )
            pedGenerationState = repair('pedGenerationState', pedGenerationState, expectedPedGenerationState)
            teleportContinuityState = repair(
                'teleportContinuityState',
                teleportContinuityState,
                expectedTeleportContinuityState
            )
            spoofedBulletChallengeState = repair(
                'spoofedBulletChallengeState',
                spoofedBulletChallengeState,
                expectedSpoofedBulletChallengeState
            )
            spoofedBulletChallengeMutation = repair(
                'spoofedBulletChallengeMutation',
                spoofedBulletChallengeMutation,
                expectedSpoofedBulletChallengeMutation
            )
            weaponInventoryBaselineLatch = repair(
                'weaponInventoryBaselineLatch',
                weaponInventoryBaselineLatch,
                expectedWeaponInventoryBaselineLatch
            )
            strikeLedger = repair('strikeLedger', strikeLedger, expectedStrikeLedger)
            strikeLedgerMutation = repair(
                'strikeLedgerMutation',
                strikeLedgerMutation,
                expectedStrikeLedgerMutation
            )
            allowedWeaponsAuthority = repair(
                'allowedWeaponsAuthority',
                allowedWeaponsAuthority,
                expectedAllowedWeaponsAuthority
            )
            allowedWeaponsMutation = repair(
                'allowedWeaponsMutation',
                allowedWeaponsMutation,
                expectedAllowedWeaponsMutation
            )
            allowedWeaponsBatch = repair(
                'allowedWeaponsBatch',
                allowedWeaponsBatch,
                expectedAllowedWeaponsBatch
            )
            textureBaselineAuthority = repair(
                'textureBaselineAuthority',
                textureBaselineAuthority,
                expectedTextureBaselineAuthority
            )
            textureBaselineMutation = repair(
                'textureBaselineMutation',
                textureBaselineMutation,
                expectedTextureBaselineMutation
            )
            normalizedWeaponHash = repair(
                'normalizedWeaponHash',
                normalizedWeaponHash,
                expectedNormalizedWeaponHash
            )
            buildWeaponCatalog = repair('buildWeaponCatalog', buildWeaponCatalog, expectedBuildWeaponCatalog)
            stateBagPayloadExceedsBounds = repair(
                'stateBagPayloadExceedsBounds',
                stateBagPayloadExceedsBounds,
                expectedStateBagPayloadExceedsBounds
            )
            hasAuthorizedLegacyDevtoolsBrowser = repair(
                'hasAuthorizedLegacyDevtoolsBrowser',
                hasAuthorizedLegacyDevtoolsBrowser,
                expectedHasAuthorizedLegacyDevtoolsBrowser
            )
            togglePickupForPlayer = repair(
                'togglePickupForPlayer',
                togglePickupForPlayer,
                expectedTogglePickupForPlayer
            )
            deleteVehicle = repair('deleteVehicle', deleteVehicle, expectedDeleteVehicle)
            markEntityAsMission = repair('markEntityAsMission', markEntityAsMission, expectedMarkEntityAsMission)
            removeWeaponFromPed = repair('removeWeaponFromPed', removeWeaponFromPed, expectedRemoveWeaponFromPed)
            clearLastWeaponDamage = repair(
                'clearLastWeaponDamage',
                clearLastWeaponDamage,
                expectedClearLastWeaponDamage
            )
            setWeaponDamageModifier = repair(
                'setWeaponDamageModifier',
                setWeaponDamageModifier,
                expectedSetWeaponDamageModifier
            )
            detachAndDeleteEntity = repair(
                'detachAndDeleteEntity',
                detachAndDeleteEntity,
                expectedDetachAndDeleteEntity
            )

            -- report() repairs the lower-level trustedBanPlayer and enabled() repairs the direct
            -- isDetectionEnabled target before rejecting this impossible internal policy name.
            expectedReport('__wails_internal_authority_fence__', '')
            return true
        end)
    end)(trustedLegacyLocalGuard)
    trustedDebugReferenceBaseline.legacyDetectionAuthorityFence =
        privateInternalApis.LegacyDetectionAuthorityFence
    nativeSnapshot.__wailsLegacyDetectionAuthorityFence =
        privateInternalApis.LegacyDetectionAuthorityFence

    local function repairLegacyLocal(name)
        if reportTamper then reportTamper('legacy-local', name) end
    end
    threadRuntime.create(function()
        while true do
            waitForGameplayDetection('legacyLocalGuard', 1250)
            if suite ~= trustedLegacyLocalGuard.suite then
                suite = trustedLegacyLocalGuard.suite
                repairLegacyLocal('suite')
            end
            if suite.states ~= trustedLegacyLocalGuard.states then
                suite.states = trustedLegacyLocalGuard.states
                repairLegacyLocal('suite.states')
            end
            if suite.menuTextures ~= trustedLegacyLocalGuard.menuTextures then
                suite.menuTextures = trustedLegacyLocalGuard.menuTextures
                repairLegacyLocal('suite.menuTextures')
            end
            if suite.vmenuTextures ~= trustedLegacyLocalGuard.vmenuTextures then
                suite.vmenuTextures = trustedLegacyLocalGuard.vmenuTextures
                repairLegacyLocal('suite.vmenuTextures')
            end
            if suite.afkTasks ~= trustedLegacyLocalGuard.afkTasks then
                suite.afkTasks = trustedLegacyLocalGuard.afkTasks
                repairLegacyLocal('suite.afkTasks')
            end
            if suite.standardWeaponNames ~= trustedLegacyLocalGuard.standardWeaponNames then
                suite.standardWeaponNames = trustedLegacyLocalGuard.standardWeaponNames
                repairLegacyLocal('suite.standardWeaponNames')
            end
            if suite.standardWeaponDamages ~= trustedLegacyLocalGuard.standardWeaponDamages then
                suite.standardWeaponDamages = trustedLegacyLocalGuard.standardWeaponDamages
                repairLegacyLocal('suite.standardWeaponDamages')
            end
            if suite.weaponComponentNames ~= trustedLegacyLocalGuard.weaponComponentNames then
                suite.weaponComponentNames = trustedLegacyLocalGuard.weaponComponentNames
                repairLegacyLocal('suite.weaponComponentNames')
            end
            if suite.extraPickupNames ~= trustedLegacyLocalGuard.extraPickupNames then
                suite.extraPickupNames = trustedLegacyLocalGuard.extraPickupNames
                repairLegacyLocal('suite.extraPickupNames')
            end
            local enabledAuthorities = {
                trustedLegacyLocalGuard.enabledAuthorityA,
                trustedLegacyLocalGuard.enabledAuthorityB,
                trustedLegacyLocalGuard.enabledAuthorityC,
                trustedLegacyLocalGuard.enabledAuthorityD,
                trustedLegacyLocalGuard.enabledAuthorityE,
            }
            local expectedEnabled, enabledVotes = enabledAuthorities[1], 0
            for candidateIndex = 1, 5 do
                local votes = 0
                for comparisonIndex = 1, 5 do
                    if enabledAuthorities[comparisonIndex] == enabledAuthorities[candidateIndex] then
                        votes = votes + 1
                    end
                end
                if votes > enabledVotes then
                    expectedEnabled, enabledVotes = enabledAuthorities[candidateIndex], votes
                end
            end
            if enabledVotes < 3 then repairLegacyLocal('enabled-authority-majority') end
            if trustedLegacyLocalGuard.enabledAuthorityA ~= expectedEnabled
                or trustedLegacyLocalGuard.enabledAuthorityB ~= expectedEnabled
                or trustedLegacyLocalGuard.enabledAuthorityC ~= expectedEnabled
                or trustedLegacyLocalGuard.enabledAuthorityD ~= expectedEnabled
                or trustedLegacyLocalGuard.enabledAuthorityE ~= expectedEnabled
            then
                trustedLegacyLocalGuard.enabledAuthorityA = expectedEnabled
                trustedLegacyLocalGuard.enabledAuthorityB = expectedEnabled
                trustedLegacyLocalGuard.enabledAuthorityC = expectedEnabled
                trustedLegacyLocalGuard.enabledAuthorityD = expectedEnabled
                trustedLegacyLocalGuard.enabledAuthorityE = expectedEnabled
                repairLegacyLocal('enabled-authority')
            end
            trustedLegacyLocalGuard.enabled = expectedEnabled
            if enabled ~= expectedEnabled then
                enabled = expectedEnabled
                repairLegacyLocal('enabled')
            end
            if waitForGameplayDetection ~= trustedLegacyLocalGuard.waitForGameplayDetection then
                waitForGameplayDetection = trustedLegacyLocalGuard.waitForGameplayDetection
                repairLegacyLocal('waitForGameplayDetection')
            end
            if commitGameplayDetection ~= trustedLegacyLocalGuard.commitGameplayDetection then
                commitGameplayDetection = trustedLegacyLocalGuard.commitGameplayDetection
                repairLegacyLocal('commitGameplayDetection')
            end
            if native ~= trustedLegacyLocalGuard.native then
                native = trustedLegacyLocalGuard.native
                repairLegacyLocal('native')
            end
            local reportAuthorities = {
                trustedLegacyLocalGuard.reportAuthorityA,
                trustedLegacyLocalGuard.reportAuthorityB,
                trustedLegacyLocalGuard.reportAuthorityC,
                trustedLegacyLocalGuard.reportAuthorityD,
                trustedLegacyLocalGuard.reportAuthorityE,
            }
            local expectedReport, reportVotes = reportAuthorities[1], 0
            for candidateIndex = 1, 5 do
                local votes = 0
                for comparisonIndex = 1, 5 do
                    if reportAuthorities[comparisonIndex] == reportAuthorities[candidateIndex] then
                        votes = votes + 1
                    end
                end
                if votes > reportVotes then
                    expectedReport, reportVotes = reportAuthorities[candidateIndex], votes
                end
            end
            if reportVotes < 3 then repairLegacyLocal('report-authority-majority') end
            if trustedLegacyLocalGuard.reportAuthorityA ~= expectedReport
                or trustedLegacyLocalGuard.reportAuthorityB ~= expectedReport
                or trustedLegacyLocalGuard.reportAuthorityC ~= expectedReport
                or trustedLegacyLocalGuard.reportAuthorityD ~= expectedReport
                or trustedLegacyLocalGuard.reportAuthorityE ~= expectedReport
            then
                trustedLegacyLocalGuard.reportAuthorityA = expectedReport
                trustedLegacyLocalGuard.reportAuthorityB = expectedReport
                trustedLegacyLocalGuard.reportAuthorityC = expectedReport
                trustedLegacyLocalGuard.reportAuthorityD = expectedReport
                trustedLegacyLocalGuard.reportAuthorityE = expectedReport
                repairLegacyLocal('report-authority')
            end
            trustedLegacyLocalGuard.report = expectedReport
            if report ~= expectedReport then
                report = expectedReport
                repairLegacyLocal('report')
            end
            if hasGrant ~= trustedLegacyLocalGuard.hasGrant then
                hasGrant = trustedLegacyLocalGuard.hasGrant
                repairLegacyLocal('hasGrant')
            end
            if confirm ~= trustedLegacyLocalGuard.confirm then
                confirm = trustedLegacyLocalGuard.confirm
                repairLegacyLocal('confirm')
            end
            if resetRuntimeState ~= trustedLegacyLocalGuard.resetRuntimeState then
                resetRuntimeState = trustedLegacyLocalGuard.resetRuntimeState
                repairLegacyLocal('resetRuntimeState')
            end
            if syncLegacyPolicyRevision ~= trustedLegacyLocalGuard.syncLegacyPolicyRevision then
                syncLegacyPolicyRevision = trustedLegacyLocalGuard.syncLegacyPolicyRevision
                repairLegacyLocal('syncLegacyPolicyRevision')
            end
            if pedGenerationState ~= trustedLegacyLocalGuard.pedGenerationState then
                pedGenerationState = trustedLegacyLocalGuard.pedGenerationState
                repairLegacyLocal('pedGenerationState')
            end
            if teleportContinuityState ~= trustedLegacyLocalGuard.teleportContinuityState then
                teleportContinuityState = trustedLegacyLocalGuard.teleportContinuityState
                repairLegacyLocal('teleportContinuityState')
            end
            if spoofedBulletChallengeState ~= trustedLegacyLocalGuard.spoofedBulletChallengeState then
                spoofedBulletChallengeState = trustedLegacyLocalGuard.spoofedBulletChallengeState
                repairLegacyLocal('spoofedBulletChallengeState')
            end
            if spoofedBulletChallengeMutation ~= trustedLegacyLocalGuard.spoofedBulletChallengeMutation then
                spoofedBulletChallengeMutation = trustedLegacyLocalGuard.spoofedBulletChallengeMutation
                repairLegacyLocal('spoofedBulletChallengeMutation')
            end
            if weaponInventoryBaselineLatch ~= trustedLegacyLocalGuard.weaponInventoryBaselineLatch then
                weaponInventoryBaselineLatch = trustedLegacyLocalGuard.weaponInventoryBaselineLatch
                repairLegacyLocal('weaponInventoryBaselineLatch')
            end
            if strikeLedger ~= trustedLegacyLocalGuard.strikeLedger then
                strikeLedger = trustedLegacyLocalGuard.strikeLedger
                repairLegacyLocal('strikeLedger')
            end
            if strikeLedgerMutation ~= trustedLegacyLocalGuard.strikeLedgerMutation then
                strikeLedgerMutation = trustedLegacyLocalGuard.strikeLedgerMutation
                repairLegacyLocal('strikeLedgerMutation')
            end
            if allowedWeaponsAuthority ~= trustedLegacyLocalGuard.allowedWeaponsAuthority then
                allowedWeaponsAuthority = trustedLegacyLocalGuard.allowedWeaponsAuthority
                repairLegacyLocal('allowedWeaponsAuthority')
            end
            if allowedWeaponsMutation ~= trustedLegacyLocalGuard.allowedWeaponsMutation then
                allowedWeaponsMutation = trustedLegacyLocalGuard.allowedWeaponsMutation
                repairLegacyLocal('allowedWeaponsMutation')
            end
            if allowedWeaponsBatch ~= trustedLegacyLocalGuard.allowedWeaponsBatch then
                allowedWeaponsBatch = trustedLegacyLocalGuard.allowedWeaponsBatch
                repairLegacyLocal('allowedWeaponsBatch')
            end
            if textureBaselineAuthority ~= trustedLegacyLocalGuard.textureBaselineAuthority then
                textureBaselineAuthority = trustedLegacyLocalGuard.textureBaselineAuthority
                repairLegacyLocal('textureBaselineAuthority')
            end
            if textureBaselineMutation ~= trustedLegacyLocalGuard.textureBaselineMutation then
                textureBaselineMutation = trustedLegacyLocalGuard.textureBaselineMutation
                repairLegacyLocal('textureBaselineMutation')
            end
            if normalizedWeaponHash ~= trustedLegacyLocalGuard.normalizedWeaponHash then
                normalizedWeaponHash = trustedLegacyLocalGuard.normalizedWeaponHash
                repairLegacyLocal('normalizedWeaponHash')
            end
            if buildWeaponCatalog ~= trustedLegacyLocalGuard.buildWeaponCatalog then
                buildWeaponCatalog = trustedLegacyLocalGuard.buildWeaponCatalog
                repairLegacyLocal('buildWeaponCatalog')
            end
            if stateBagPayloadExceedsBounds ~= trustedLegacyLocalGuard.stateBagPayloadExceedsBounds then
                stateBagPayloadExceedsBounds = trustedLegacyLocalGuard.stateBagPayloadExceedsBounds
                repairLegacyLocal('stateBagPayloadExceedsBounds')
            end
            if hasAuthorizedLegacyDevtoolsBrowser ~= trustedLegacyLocalGuard.hasAuthorizedLegacyDevtoolsBrowser then
                hasAuthorizedLegacyDevtoolsBrowser = trustedLegacyLocalGuard.hasAuthorizedLegacyDevtoolsBrowser
                repairLegacyLocal('hasAuthorizedLegacyDevtoolsBrowser')
            end
            if togglePickupForPlayer ~= trustedLegacyLocalGuard.togglePickupForPlayer then
                togglePickupForPlayer = trustedLegacyLocalGuard.togglePickupForPlayer
                repairLegacyLocal('togglePickupForPlayer')
            end
            if deleteVehicle ~= trustedLegacyLocalGuard.deleteVehicle then
                deleteVehicle = trustedLegacyLocalGuard.deleteVehicle
                repairLegacyLocal('deleteVehicle')
            end
            if markEntityAsMission ~= trustedLegacyLocalGuard.markEntityAsMission then
                markEntityAsMission = trustedLegacyLocalGuard.markEntityAsMission
                repairLegacyLocal('markEntityAsMission')
            end
            if removeWeaponFromPed ~= trustedLegacyLocalGuard.removeWeaponFromPed then
                removeWeaponFromPed = trustedLegacyLocalGuard.removeWeaponFromPed
                repairLegacyLocal('removeWeaponFromPed')
            end
            if clearLastWeaponDamage ~= trustedLegacyLocalGuard.clearLastWeaponDamage then
                clearLastWeaponDamage = trustedLegacyLocalGuard.clearLastWeaponDamage
                repairLegacyLocal('clearLastWeaponDamage')
            end
            if setWeaponDamageModifier ~= trustedLegacyLocalGuard.setWeaponDamageModifier then
                setWeaponDamageModifier = trustedLegacyLocalGuard.setWeaponDamageModifier
                repairLegacyLocal('setWeaponDamageModifier')
            end
            if detachAndDeleteEntity ~= trustedLegacyLocalGuard.detachAndDeleteEntity then
                detachAndDeleteEntity = trustedLegacyLocalGuard.detachAndDeleteEntity
                repairLegacyLocal('detachAndDeleteEntity')
            end
            if not verifySecurityCoroutineContext('legacy-local-guard')
                or not clearCurrentDebugHook('legacy-local-guard')
            then
                repairLegacyLocal('execution-context')
            end
            commitGameplayDetection('legacyLocalGuard', true)
        end
    end, 'legacyLocalGuard')

    local function playerCanMoveNormally(ped)
        return native('IsPedFalling', false, ped)
            or native('IsPedRagdoll', false, ped)
            or native('IsPedClimbing', false, ped)
            or native('IsPedJumping', false, ped)
            or native('IsPedSwimming', false, ped)
            or native('IsPedSwimmingUnderWater', false, ped)
            or native('IsPedInParachuteFreeFall', false, ped)
            or native('IsPedGettingIntoAVehicle', false, ped)
    end

    local resourceCount = native('GetNumResources', 0)
    for index = 0, resourceCount - 1 do
        local resourceName = native('GetResourceByFindIndex', nil, index)
        if resourceName then
            suite.states.knownResources[resourceName] = true
            if Trusted.string.find(Trusted.string.lower(resourceName), 'vmenu', 1, true) then
                for textureIndex = 1, #suite.vmenuTextures do
                    local _, textureStateIntact = textureBaselineAuthority(
                        'allow', suite.states, suite.vmenuTextures[textureIndex], textureBaselineMutation
                    )
                    if textureStateIntact ~= true and reportTamper then
                        reportTamper('wails-private-state-leak', 'texture-baseline-vmenu-bootstrap')
                    end
                end
            end
        end
    end

    for i = 1, #suite.menuTextures do
        local texture = suite.menuTextures[i]
        native('SetStreamedTextureDictAsNoLongerNeeded', nil, texture)
        local textureAllowed, textureStateIntact = textureBaselineAuthority(
            'contains', suite.states, texture
        )
        if textureStateIntact ~= true and reportTamper then
            reportTamper('wails-private-state-leak', 'texture-baseline-bootstrap-read')
        end
        if textureAllowed or native('HasStreamedTextureDictLoaded', false, texture) then
            local _, allowStateIntact = textureBaselineAuthority(
                'allow', suite.states, texture, textureBaselineMutation
            )
            if allowStateIntact ~= true and reportTamper then
                reportTamper('wails-private-state-leak', 'texture-baseline-bootstrap-write')
            end
        end
    end
    -- No scheduler callback can run during the synchronous bootstrap above. Close its only
    -- non-coroutine mutation path before registering later resource callbacks; from here on every
    -- texture-baseline write must execute under internalAddEventHandler's private Wails lease.
    local textureBootstrapSealed = textureBaselineAuthority(
        'seal-bootstrap', suite.states, nil, textureBaselineMutation
    )
    if textureBootstrapSealed ~= true and reportTamper then
        reportTamper('wails-private-state-leak', 'texture-baseline-bootstrap-seal')
    end

    internalAddEventHandler('onClientResourceStart', function(resourceName)
        if Trusted.type(resourceName) ~= 'string' then return end
        resetStrike('resource-heartbeat:' .. resourceName)
        trustedSessionState.resourceHeartbeats[resourceName] = nil
        local now = native('GetGameTimer', 0)
        local graceRemaining = (trustedSessionState.resourceCatalogGraceUntil - now) % 4294967296
        local catalogGrace = graceRemaining > 0 and graceRemaining < 2147483648
        if enabled('AntiResourceInjection') and trustedSessionState.resourceCatalogReady
            and not catalogGrace and trustedSessionState.expectedResources[resourceName] ~= true
            and not hasGrant('resource')
        then
            confirm(
                'AntiResourceInjection', 'resource-start', 2, 10000,
                'Repeated unexpected client resource start: ' .. resourceName, 'resource'
            )
        end
        suite.states.knownResources[resourceName] = true
        if Trusted.string.find(Trusted.string.lower(resourceName), 'vmenu', 1, true) then
            for textureIndex = 1, #suite.vmenuTextures do
                local _, textureStateIntact = textureBaselineAuthority(
                    'allow', suite.states, suite.vmenuTextures[textureIndex], textureBaselineMutation
                )
                if textureStateIntact ~= true and reportTamper then
                    reportTamper('wails-private-state-leak', 'texture-baseline-vmenu-start')
                end
            end
        end
    end)

    internalAddEventHandler('onClientResourceStop', function(resourceName)
        if Trusted.type(resourceName) ~= 'string' then return end
        trustedSessionState.resourceHeartbeats[resourceName] = nil
        if resourceName == native('GetCurrentResourceName', 'Wails') then
            local state = suite.states
            if state.pickupSuppressionApplied and Trusted.type(state.pickupHashes) == 'table' then
                local playerId = native('PlayerId', -1)
                if playerId >= 0 then
                    for index = 1, #state.pickupHashes do
                        togglePickupForPlayer(playerId, state.pickupHashes[index], true)
                    end
                end
                state.pickupSuppressionApplied = false
            end
            return
        end
        local now = native('GetGameTimer', 0)
        local graceRemaining = (trustedSessionState.resourceCatalogGraceUntil - now) % 4294967296
        local catalogGrace = graceRemaining > 0 and graceRemaining < 2147483648
        if enabled('AntiResourceStop') and trustedSessionState.resourceCatalogReady
            and not catalogGrace and trustedSessionState.expectedResources[resourceName] == true
            and not hasGrant('resource')
        then
            confirm(
                'AntiResourceStop', 'resource-stop:' .. resourceName, 2, 15000,
                'Repeated client resource stop: ' .. resourceName, 'resource'
            )
        end
    end)

    threadRuntime.create(function()
        local nextScanAt = 0
        -- The per-resource WailsIsAlive call crosses the Lua state boundary and is by far the most
        -- expensive thing in this scan; on a framework server almost every resource is
        -- instrumented, so checking all of them in one pass produced a visible client stall every
        -- scan. The cheap GetResourceState check - the primary "resource stopped" detection - still
        -- runs for every resource on every scan and keeps its original latency. Only the secondary
        -- liveness probe rotates, one third of the instrumented resources per scan.
        --
        -- HEARTBEAT_ROTATION and the confirm window below are one setting: a resource is probed
        -- every HEARTBEAT_ROTATION scans, so two strikes are up to that many scan intervals apart
        -- and the confirm window has to outlast them or the detection silently never fires. The
        -- security suite enforces the relationship.
        local HEARTBEAT_ROTATION = 3
        local heartbeatPhase = 0
        while true do
            waitForGameplayDetection('resourceLiveness', 1000)
            local now = native('GetGameTimer', 0)
            local graceRemaining = 0
            local untilNextScan = (nextScanAt - now) % 4294967296
            if nextScanAt ~= 0 and untilNextScan > 0 and untilNextScan < 2147483648
                or not trustedSessionState.resourceCatalogReady
            then
                goto continueResourceScan
            end
            nextScanAt = (now + Trusted.math.random(8500, 11500)) % 4294967296
            graceRemaining = (trustedSessionState.resourceCatalogGraceUntil - now) % 4294967296
            if graceRemaining > 0 and graceRemaining < 2147483648 then goto continueResourceScan end

            if enabled('AntiResourceInjection') then
                local count = native('GetNumResources', 0)
                -- Both natives resolved once for the scan rather than once per resource; a server
                -- runs dozens, and each native() call re-looks-up and type-checks before its pcall.
                local resourceByIndexFn = privatePinnedNative('GetResourceByFindIndex')
                local resourceStateFn = privatePinnedNative('GetResourceState')
                for index = 0, count - 1 do
                    local candidateOk, candidateValue = Trusted.pcall(resourceByIndexFn, index)
                    local candidate = candidateOk and candidateValue or nil
                    local stateOk, stateValue = false, nil
                    if candidate and candidate ~= '_cfx_internal' then
                        stateOk, stateValue = Trusted.pcall(resourceStateFn, candidate)
                    end
                    if candidate and candidate ~= '_cfx_internal'
                        and (stateOk and stateValue or 'missing') == 'started'
                        and trustedSessionState.expectedResources[candidate] ~= true
                    then
                        report('AntiResourceInjection', 'Unexpected client resource is running: ' .. candidate)
                        break
                    end
                end
            end

            if enabled('AntiResourceStop') then
                local checked = 0
                -- Counted over instrumented resources only, so the rotation stays balanced no
                -- matter how many uninstrumented ones sit between them.
                local instrumented = 0
                heartbeatPhase = (heartbeatPhase + 1) % HEARTBEAT_ROTATION
                -- Both natives resolved once for the scan, exactly as the AntiResourceInjection
                -- block above already does and for the same reason: native() re-looks-up the name
                -- in protectedDynamicFunctions, type-checks it and pcalls it on every call, and
                -- this loop runs twice per expected resource. A framework server has hundreds, so
                -- that was several hundred dispatcher round trips per scan. The repo's own
                -- bench:shapes puts a hoisted reference against a per-iteration call at 3.6x, and
                -- more than that under the VM.
                --
                -- Resolved per scan rather than once for the thread: the loop yields through
                -- waitForGameplayDetection every five resources, and the slot watchdog is what
                -- owns a swapped native across a yield, not this loop.
                local resourceStateFn = privatePinnedNative('GetResourceState')
                local resourceMetadataFn = privatePinnedNative('GetResourceMetadata')
                for resourceName in Trusted.pairs(trustedSessionState.expectedResources) do
                    if resourceName ~= '_cfx_internal' then
                        local stateOk, stateValue = Trusted.pcall(resourceStateFn, resourceName)
                        local state = stateOk and stateValue or 'missing'
                        if state ~= 'started' then
                            confirm(
                                'AntiResourceStop', 'resource-stop:' .. resourceName, 2, 15000,
                                'Expected client resource stopped: ' .. resourceName, 'resource'
                            )
                            break
                        end
                        local metadataOk, metadataValue = Trusted.pcall(
                            resourceMetadataFn, resourceName, 'wails_shared_integration', 0
                        )
                        local isInstrumented = (metadataOk and metadataValue or nil) == '6'
                        if isInstrumented then instrumented = instrumented + 1 end
                        if isInstrumented and instrumented % HEARTBEAT_ROTATION == heartbeatPhase then
                            local callOk, alive, heartbeat = Trusted.pcall(function()
                                return nativeSnapshot.exports[resourceName]:WailsIsAlive()
                            end)
                            if callOk and Trusted.type(alive) == 'table' then
                                heartbeat = alive.heartbeat or alive[2]
                                alive = alive.alive ~= nil and alive.alive or alive[1]
                            end
                            local heartbeatFresh = callOk and alive == true
                                and Trusted.type(heartbeat) == 'number'
                                and heartbeat == heartbeat
                                and heartbeat >= 0 and heartbeat <= 4294967295
                                and heartbeat == Trusted.math.floor(heartbeat)
                                and (now - heartbeat) % 4294967296 <= 5000
                            local heartbeatState = trustedSessionState.resourceHeartbeats[resourceName]
                            if Trusted.type(heartbeatState) ~= 'table' then
                                heartbeatState = { armed = false, last = nil }
                                trustedSessionState.resourceHeartbeats[resourceName] = heartbeatState
                            end
                            if heartbeatFresh then
                                -- Compatibility is proven only after the installed runtime has
                                -- advanced its heartbeat between two independent scans. A resource
                                -- which keeps its own clientloader may expose no compatible liveness
                                -- worker at all; that must not be mistaken for a stopped resource.
                                if heartbeatState.last ~= nil and heartbeatState.last ~= heartbeat then
                                    heartbeatState.armed = true
                                end
                                heartbeatState.last = heartbeat
                                resetStrike('resource-heartbeat:' .. resourceName)
                            elseif heartbeatState.armed then
                                confirm(
                                    -- Widened with HEARTBEAT_ROTATION: a resource is probed every
                                    -- third scan, so two strikes sit up to three scan intervals
                                    -- apart and a 15s window would never see both.
                                    'AntiResourceStop', 'resource-heartbeat:' .. resourceName, 2, 45000,
                                    'Installed client resource heartbeat stopped: ' .. resourceName, 'resource'
                                )
                                break
                            else
                                resetStrike('resource-heartbeat:' .. resourceName)
                            end
                        end
                        checked = checked + 1
                        if checked % 5 == 0 then
                            -- The scan yields to avoid a long client frame, but every resume must
                            -- cross the same worker/fence ticket before the next resource sample.
                            waitForGameplayDetection('resourceLiveness', 10, true)
                        end
                    end
                end
            end
            ::continueResourceScan::
            commitGameplayDetection('resourceLiveness', true)
        end
    end, 'resourceLiveness')

    local function deleteOwnedDestroyedVehicle(vehicle)
        if trustedSessionState.legacyDetectionPolicy.DeleteVehicleOnDestroy ~= true then return end
        local playerId = native('PlayerId', -1)
        if native('DoesEntityExist', false, vehicle)
            and native('NetworkGetEntityOwner', -2, vehicle) == playerId
            and native('GetVehicleCauseOfDestruction', 0, vehicle) == 539292904
        then
            deleteVehicle(vehicle)
        end
    end

    local function handleLegacyGameEvent(eventName, eventData, directShooter)
        if native('GetInvokingResource', nil) ~= nil then return end
        if Trusted.type(eventName) ~= 'string' then return end
        if directShooter ~= nil and directShooter ~= native('PlayerPedId', 0) then return end

        if (eventName == 'CEventNetworkPlayerCollectedAmbientPickup'
                or eventName == 'CEventNetworkPlayerCollectedPortablePickup')
            and Trusted.type(eventData) == 'table'
        then
            local weaponHash = normalizedWeaponHash(eventData[1])
            if weaponHash ~= nil then
                local _, allowedStateIntact = allowedWeaponsAuthority(
                    'allow', suite.states, weaponHash, allowedWeaponsMutation
                )
                if allowedStateIntact ~= true and reportTamper then
                    reportTamper('wails-private-state-leak', 'allowed-weapon-pickup')
                end
            end
            return
        end

        if eventName == 'CEventNetworkVehicleUndrivable' and Trusted.type(eventData) == 'table' then
            deleteOwnedDestroyedVehicle(eventData[1])
            return
        end

        if eventName == 'CEventNetworkPlayerEnteredVehicle' then
            if enabled('AntiTeleportInVehicle') and Trusted.type(eventData) == 'table' then
                Trusted.pcall(function()
                    local state = suite.states
                    local ped = native('PlayerPedId', 0)
                    local playerId = native('PlayerId', -1)
                    local enteringPed = eventData[1]
                    local vehicle = eventData[2]
                    if ped == 0 or (enteringPed ~= ped and enteringPed ~= playerId)
                        or not native('DoesEntityExist', false, vehicle)
                        or native('GetSeatPedIsTryingToEnter', -1, ped) ~= -3
                        or native('GetPedInVehicleSeat', 0, vehicle, -1) ~= 0
                    then
                        return
                    end

                    local now = native('GetGameTimer', 0)
                    if (now - state.lastVehicleHijackEvent) % 4294967296 < 100 then
                        if state.vehicleHijackStrikeStarted == 0
                            or (now - state.vehicleHijackStrikeStarted) % 4294967296 > 10000
                        then
                            state.vehicleHijackStrikeStarted = now
                            state.vehicleHijackStrikes = 0
                        end
                        state.vehicleHijackStrikes = state.vehicleHijackStrikes + 1
                        state.lastVehicleHijackEvent = 0
                        if state.vehicleHijackStrikes >= 3 then
                            state.vehicleHijackStrikes = 0
                            state.vehicleHijackStrikeStarted = now
                            report('AntiTeleportInVehicle', 'Legacy vehicle-hijack event duplication detected')
                        end
                    else
                        state.lastVehicleHijackEvent = now
                    end
                end)
            end
            return
        end

        if eventName == 'CEventNetworkEntityDamage' then
            if not enabled('AntiKill') or Trusted.type(eventData) ~= 'table' then return end
            local ped = native('PlayerPedId', 0)
            local victim, attacker, weaponHash = eventData[1], eventData[2], eventData[7]
            if ped == 0 or attacker ~= ped or victim == ped
                or Trusted.type(victim) ~= 'number' or Trusted.type(weaponHash) ~= 'number'
            then
                return
            end
            if native('DoesEntityExist', false, victim) ~= true
                or native('IsPedAPlayer', false, victim) ~= true
            then
                return
            end
            -- Melee, rams and explosions never emit a gunshot event, so they can never satisfy a
            -- "recent shot" test. The predecessor put this check last in an elseif chain with no
            -- such filter, which made every punch and every vehicle collision report as a spoofed
            -- shot. Restrict it to bullet damage dealt on foot, where a preceding CEventGunShot is
            -- the norm rather than the exception.
            if native('GetWeaponDamageType', 0, weaponHash) ~= 3
                or native('IsPedInAnyVehicle', false, ped, false) == true
            then
                return
            end
            local damageNow = native('GetGameTimer', 0)
            local lastShot = suite.states.lastShotAt or 0
            if lastShot ~= 0 and (damageNow - lastShot) % 4294967296 <= 3000 then return end
            -- Client witness, not a trust root: a hook that keeps its own shot timestamp fresh
            -- defeats this outright. It costs a cheat one more thing to get right and catches the
            -- ones that only forge the damage event, which is why it needs a strike series and
            -- the weapon grant rather than reporting on a single event.
            confirm(
                'AntiKill', 'damage-without-shot', 3, 20000,
                'Bullet damage attributed to this player without a preceding gunshot event',
                'weapon'
            )
            return
        end

        if eventName == 'CEventGunShotBulletImpact' then
            if not enabled('SilentAim') then return end
            local ped = native('PlayerPedId', 0)
            local state = suite.states.silentAimData
            local now = native('GetGameTimer', 0)
            if ped == 0 or not state.shotFired
                or (now - state.lastShotTime) % 4294967296 >= 50
                or native('GetPedParachuteState', 0, ped) > 0
                or native('GetRenderingCam', -1) ~= -1
                or native('IsPedDeadOrDying', false, ped, true)
                or native('IsPedRagdoll', false, ped)
            then
                state.shotFired = false
                return
            end

            local holdOk, holding, weapon = Trusted.pcall(privatePinnedNative('GetCurrentPedWeapon'), ped, true)
            if not holdOk or holding ~= true and holding ~= 1 or Trusted.type(weapon) ~= 'number' then
                state.shotFired = false
                return
            end
            local impactOk, hasImpact, impact = Trusted.pcall(privatePinnedNative('GetPedLastWeaponImpactCoord'), ped)
            if not impactOk or hasImpact ~= true and hasImpact ~= 1 or not impact then
                state.shotFired = false
                report('SilentAim', 'Bullet impact coordinates were unavailable after a confirmed shot')
                return
            end
            if impact.x == 0.0 and impact.y == 0.0 and impact.z == 0.0 then
                state.shotFired = false
                report('SilentAim', 'Bullet impact coordinates were replaced with a zero vector')
                return
            end

            local peds = native('GetGamePool', {}, 'CPed')
            local victim, victimDistance = nil, 3.0
            if Trusted.type(peds) == 'table' then
                -- Runs over the whole ped pool on every registered shot, so the three natives are
                -- resolved once instead of once per ped: native() looks each one up and type-checks
                -- it before its pcall, and in a busy area this pool is hundreds of entries. The
                -- short-circuit order is kept exactly - a candidate that is not a player still never
                -- reaches the death check, and neither reaches the coordinate read.
                local isPedAPlayerFn = privatePinnedNative('IsPedAPlayer')
                local isEntityDeadFn = privatePinnedNative('IsEntityDead')
                local getEntityCoordsFn = privatePinnedNative('GetEntityCoords')
                for index = 1, #peds do
                    local candidate = peds[index]
                    local isPlayerOk, candidateIsPlayer = false, false
                    if candidate ~= ped then
                        isPlayerOk, candidateIsPlayer = Trusted.pcall(isPedAPlayerFn, candidate)
                    end
                    local isDeadOk, candidateIsDead = false, false
                    if isPlayerOk and candidateIsPlayer then
                        isDeadOk, candidateIsDead = Trusted.pcall(isEntityDeadFn, candidate)
                    end
                    if isPlayerOk and candidateIsPlayer
                        and not (isDeadOk and candidateIsDead)
                    then
                        local coordsOk, coordsValue = Trusted.pcall(getEntityCoordsFn, candidate)
                        local candidateCoords = coordsOk and coordsValue or nil
                        if candidateCoords then
                            local distance = #(impact - candidateCoords)
                            if distance < victimDistance then
                                victim = candidate
                                victimDistance = distance
                            end
                        end
                    end
                end
            end
            if not victim or native('IsPedInAnyVehicle', false, victim, false)
                or not native('HasEntityBeenDamagedByWeapon', false, victim, weapon, 0)
            then
                state.shotFired = false
                return
            end
            local damageAt = native('GetTimeOfLastPedWeaponDamage', 0, victim, weapon)
            if Trusted.type(damageAt) ~= 'number'
                or (now - damageAt) % 4294967296 > 50
            then
                state.shotFired = false
                return
            end
            clearLastWeaponDamage(victim)

            local shot = state.shotData
            local shooterCoords = native('GetEntityCoords', nil, ped)
            local victimCoords = native('GetEntityCoords', nil, victim)
            if not shot or not shot.cameraCoords or not shot.cameraDirection or not shooterCoords or not victimCoords then
                state.shotFired = false
                return
            end
            local distanceToVictim = #(shooterCoords - victimCoords)
            if distanceToVictim < 4.0 or distanceToVictim > 250.0 or (shot.mouseVelocity or 0) > 100 then
                state.shotFired = false
                return
            end
            local weaponGroup = native('GetWeapontypeGroup', 0, weapon)
            if weaponGroup == native('GetHashKey', 0, 'GROUP_SHOTGUN')
                or weaponGroup == native('GetHashKey', 0, 'GROUP_SNIPER')
                or weaponGroup == native('GetHashKey', 0, 'GROUP_THROWN')
                or weaponGroup == native('GetHashKey', 0, 'GROUP_HEAVY')
                or weaponGroup == native('GetHashKey', 0, 'GROUP_MELEE')
                or native('GetWeaponDamageType', 0, weapon) ~= 3
            then
                state.shotFired = false
                return
            end

            local impactDistance = #(shot.cameraCoords - impact)
            local expectedX = shot.cameraCoords.x + shot.cameraDirection.x * impactDistance
            local expectedY = shot.cameraCoords.y + shot.cameraDirection.y * impactDistance
            local expectedZ = shot.cameraCoords.z + shot.cameraDirection.z * impactDistance
            local trajectoryX, trajectoryY, trajectoryZ = expectedX - impact.x, expectedY - impact.y, expectedZ - impact.z
            local trajectoryDeviation = Trusted.math.sqrt(
                trajectoryX * trajectoryX + trajectoryY * trajectoryY + trajectoryZ * trajectoryZ
            )
            local screenDeviation = 0
            local screenOk, onScreen, screenX, screenY = Trusted.pcall(
                privatePinnedNative('GetScreenCoordFromWorldCoord'),
                impact.x,
                impact.y,
                impact.z
            )
            if screenOk and (onScreen == true or onScreen == 1) then
                local resolutionOk, width, height = Trusted.pcall(privatePinnedNative('GetActiveScreenResolution'))
                if resolutionOk and Trusted.type(width) == 'number' and Trusted.type(height) == 'number' then
                    local deltaX = screenX * width - width / 2
                    local deltaY = screenY * height - height / 2
                    screenDeviation = Trusted.math.sqrt(deltaX * deltaX + deltaY * deltaY)
                end
            end
            local suspicious = trajectoryDeviation > 2.0 or screenDeviation > 70
            for index = #state.recentHits, 1, -1 do
                if (now - state.recentHits[index].time) % 4294967296 > 30000 then
                    Trusted.table.remove(state.recentHits, index)
                end
            end
            state.recentHits[#state.recentHits + 1] = { time = now, suspicious = suspicious }
            if suspicious then state.totalSuspiciousShots = state.totalSuspiciousShots + 1 end
            local recentSuspicious = 0
            for index = 1, #state.recentHits do
                if state.recentHits[index].suspicious then recentSuspicious = recentSuspicious + 1 end
            end
            local instantTrajectory = trajectoryDeviation > 3.0
            local instantScreen = screenDeviation > 210
            local distanceViolation = distanceToVictim > 30.0
                and trajectoryDeviation > 1.4 and screenDeviation > 49
            if instantTrajectory or instantScreen or recentSuspicious >= 3 or distanceViolation then
                report('SilentAim', Trusted.string.format(
                    'Invalid bullet trajectory deviation=%.2fm screen=%.1fpx distance=%.1fm samples=%d',
                    trajectoryDeviation,
                    screenDeviation,
                    distanceToVictim,
                    recentSuspicious
                ))
            elseif trajectoryDeviation > 0.01 then
                local cameraDeltaX = impact.x - shot.cameraCoords.x
                local cameraDeltaY = impact.y - shot.cameraCoords.y
                local cameraDeltaZ = impact.z - shot.cameraCoords.z
                local cameraMagnitude = Trusted.math.sqrt(
                    cameraDeltaX * cameraDeltaX + cameraDeltaY * cameraDeltaY + cameraDeltaZ * cameraDeltaZ
                )
                if cameraMagnitude > 0.01 then
                    local dot = (cameraDeltaX * shot.cameraDirection.x
                        + cameraDeltaY * shot.cameraDirection.y
                        + cameraDeltaZ * shot.cameraDirection.z) / cameraMagnitude
                    if dot < 0.82 then
                        -- Owner-authorised single-sample escalation: an impact off the camera ray
                        -- with no bullet near the shooter at fire time reports immediately instead
                        -- of waiting out the strike series. Strict false only - an unsampled or
                        -- failed probe is nil and still has to earn the three strikes below.
                        if shot.bulletNearby == false then
                            report('SilentAim', Trusted.string.format(
                                'Impact deviated from camera ray with no bullet near the shooter (dot %.3f)',
                                dot
                            ))
                        else
                            confirm(
                                'SilentAim', 'silent-aim-dot', 3, 30000,
                                Trusted.string.format('Repeated impact deviation from camera ray (dot %.3f)', dot)
                            )
                        end
                    end
                end
            end
            state.shotFired = false
            return
        end

        if eventName ~= 'CEventGunShot' then return end

        local ped = native('PlayerPedId', 0)
        if ped == 0 or native('IsPedDeadOrDying', false, ped, true) then
            suite.states.weaponAmmo = {}
            suite.states.silentAimData.shotFired = false
            return
        end
        local policyChanged = syncLegacyPolicyRevision()
        local currentPed, _, pedStateIntact = pedGenerationState('read', suite.states)
        if pedStateIntact ~= true then
            reportTamper('wails-private-state-leak', 'legacy-ped-generation')
        end
        if policyChanged then
            pedGenerationState('write', suite.states, ped, false)
        elseif currentPed ~= ped then
            -- The main sampler owns ped-generation transitions because it still has the previous
            -- model needed by AntiPedModelChange. Do not update currentPed here, but continue to
            -- sample this shot: returning (or clearing weapon history) let a same-model replacement
            -- before every shot suppress InfiniteAmmo/AntiNoReload and re-baseline addon damage.
            -- Only a pending SilentAim trajectory is handle-bound and must be invalidated.
            suite.states.silentAimData.shotFired = false
            suite.states.silentAimData.shotData = nil
        end
        local weapon = native('GetSelectedPedWeapon', 0, ped)
        if weapon == 0 or weapon == -1569615261 then return end

        local ammo = native('GetAmmoInPedWeapon', -1, ped, weapon)
        local clipCallOk, hasClip, clip = Trusted.pcall(privatePinnedNative('GetAmmoInClip'), ped, weapon)
        clip = clipCallOk and (hasClip == true or hasClip == 1) and Trusted.tonumber(clip) or -1
        local shotAt = native('GetGameTimer', 0)
        if ped == suite.states.lastShotPed and weapon == suite.states.lastShotWeapon
            and ammo == suite.states.lastShotAmmo and clip == suite.states.lastShotClip
            and (shotAt - suite.states.lastShotAt) % 4294967296 <= 25
        then
            return
        end

        local currentOk, holding, currentWeapon = Trusted.pcall(privatePinnedNative('GetCurrentPedWeapon'), ped, true)
        local validAmmoSample = currentOk and (holding == true or holding == 1) and currentWeapon == weapon
            and native('GetWeaponDamageType', 0, weapon) == 3
            and (native('IsPlayerFreeAiming', false, native('PlayerId', -1)) or native('IsAimCamActive', false))
            and not native('IsPedInAnyVehicle', false, ped, false)
            and not native('IsEntityAttached', false, ped)
        local previous = suite.states.weaponAmmo[weapon]
        local infiniteCount, infiniteFirstAt = 1, shotAt
        if validAmmoSample and previous then
            local sampleElapsed = (shotAt - (previous.lastAt or shotAt)) % 4294967296
            local seriesElapsed = (shotAt - (previous.infiniteFirstAt or shotAt)) % 4294967296
            if enabled('InfiniteAmmo') and ammo > 0 and ammo >= previous.ammo
                and sampleElapsed > 25 and sampleElapsed <= 15000
                and seriesElapsed <= 15000
            then
                infiniteCount = (previous.infiniteCount or 1) + 1
                infiniteFirstAt = previous.infiniteFirstAt or previous.lastAt or shotAt
                if infiniteCount >= 3 then
                    report('InfiniteAmmo', 'Weapon ammo did not decrease across three shots: '
                        .. Trusted.tostring(weapon))
                end
            end
            if sampleElapsed < 500
                and enabled('AntiNoReload') and clip >= 0
                and clip == previous.clip and ammo ~= previous.ammo
            then
                report('AntiNoReload', 'Weapon clip stayed unchanged while reserve ammo changed: '
                    .. Trusted.tostring(weapon))
            end
        end
        if validAmmoSample then
            suite.states.weaponAmmo[weapon] = {
                ammo = ammo,
                clip = clip,
                lastAt = shotAt,
                infiniteCount = infiniteCount,
                infiniteFirstAt = infiniteFirstAt,
            }
        end
        suite.states.lastShotAt = shotAt
        suite.states.lastShotPed = ped
        suite.states.lastShotWeapon = weapon
        suite.states.lastShotAmmo = ammo
        suite.states.lastShotClip = clip

        if enabled('SilentAim') and native('GetPedParachuteState', 0, ped) <= 0
            and native('GetRenderingCam', -1) == -1 and currentOk and (holding == true or holding == 1)
            and native('GetWeaponDamageType', 0, currentWeapon) == 3
        then
            local state = suite.states.silentAimData
            local camera = native('GetGameplayCamCoord', nil)
            local rotation = native('GetGameplayCamRot', nil, 2)
            if camera and rotation then
                state.mouseVelocity = 0
                if state.lastCameraRotation then
                    local elapsed = (shotAt - state.lastMovementTime) % 4294967296
                    if elapsed > 0 and elapsed < 500 then
                        local rotationX = rotation.x - state.lastCameraRotation.x
                        local rotationY = rotation.y - state.lastCameraRotation.y
                        local rotationZ = rotation.z - state.lastCameraRotation.z
                        state.mouseVelocity = Trusted.math.sqrt(
                            rotationX * rotationX + rotationY * rotationY + rotationZ * rotationZ
                        ) / (elapsed / 1000)
                    end
                end
                state.lastCameraRotation = rotation
                state.lastMovementTime = shotAt
                local pitch = rotation.x * 0.017453292519943
                local yaw = rotation.z * 0.017453292519943
                local cosine = Trusted.math.abs(Trusted.math.cos(pitch))
                -- Sampled here and not in the impact branch on purpose: by the time
                -- CEventGunShotBulletImpact runs the projectile has always left a 5m radius, so the
                -- answer would be worthless there. Tri-state - nil means the probe produced no
                -- usable answer and must never escalate, only an explicit false does.
                local bulletNearby = nil
                do
                    local shooterCoords = native('GetEntityCoords', nil, ped)
                    if shooterCoords then
                        local bulletOk, bulletFound = Trusted.pcall(
                            privatePinnedNative('IsBulletInArea'),
                            shooterCoords.x, shooterCoords.y, shooterCoords.z, 5.0, true
                        )
                        if bulletOk then
                            if bulletFound == true or bulletFound == 1 then
                                bulletNearby = true
                            elseif bulletFound == false or bulletFound == 0 then
                                bulletNearby = false
                            end
                        end
                    end
                end
                state.shotData = {
                    cameraCoords = camera,
                    cameraDirection = {
                        x = -Trusted.math.sin(yaw) * cosine,
                        y = Trusted.math.cos(yaw) * cosine,
                        z = Trusted.math.sin(pitch),
                    },
                    mouseVelocity = state.mouseVelocity,
                    bulletNearby = bulletNearby,
                }
                state.lastShotTime = shotAt
                state.shotFired = true
            end
        end
    end
    internalAddEventHandler('gameEventTriggered', function(eventName, eventData)
        handleLegacyGameEvent(eventName, eventData, nil)
    end)
    internalAddEventHandler('CEventGunShot', function(witnesses, shooter)
        handleLegacyGameEvent('CEventGunShot', witnesses, shooter)
    end)
    internalAddEventHandler('CEventGunShotBulletImpact', function(witnesses, shooter)
        handleLegacyGameEvent('CEventGunShotBulletImpact', witnesses, shooter)
    end)
    -- WaveShield receives two direct engine events which are not guaranteed to be mirrored through
    -- gameEventTriggered on every artifact. Keep all three paths behind the same owner/cause check.
    internalAddEventHandler('CEventShockingExplosion', function(_, vehicle)
        if native('GetInvokingResource', nil) ~= nil then return end
        deleteOwnedDestroyedVehicle(vehicle)
    end)
    internalAddEventHandler('CEventShockingFire', function(_, vehicle)
        if native('GetInvokingResource', nil) ~= nil then return end
        deleteOwnedDestroyedVehicle(vehicle)
    end)

    local addStateBagChangeHandler = privatePinnedNative('AddStateBagChangeHandler')
    if Trusted.type(addStateBagChangeHandler) == 'function' then
        -- Port only WaveShield's bounded predicate. Its client-exit + busy-loop response is
        -- intentionally excluded: Wails reports through the authenticated ban path without
        -- self-denial-of-service. The new toggle remains disabled by default pending a live test.
        Trusted.pcall(addStateBagChangeHandler, 'lib:progressProps', '', function(bagName, _key, value, _reserved, replicated)
            local runningThread = Trusted.coroutine.running and Trusted.coroutine.running() or nil
            local previousLease = runningThread and Trusted.WailsCoroutines[runningThread] or nil
            if runningThread then Trusted.WailsCoroutines[runningThread] = true end
            local results = Trusted.table.pack(Trusted.pcall(function()
                if not enabled('StateBagCrashPayload') or replicated ~= true
                    or Trusted.type(value) ~= 'table' then return end
                local sourcePlayer = native('GetPlayerFromStateBagName', -1, bagName)
                if sourcePlayer ~= native('PlayerId', -2) then return end
                if not stateBagPayloadExceedsBounds(value) then return end
                report(
                    'StateBagCrashPayload',
                    'Replicated lib:progressProps exceeded bounded shape limits'
                )
            end))
            if runningThread and previousLease ~= true then Trusted.WailsCoroutines[runningThread] = nil end
            if results[1] ~= true then
                reportScriptError('statebag:lib:progressProps', results[2])
                return
            end
            return Trusted.table.unpack(results, 2, results.n)
        end)
    end

    -- Task index 67, TASK_HELI_PASSENGER_RAPPEL, dereferences the ped's current vehicle inside
    -- GTA. A deliberately replicated task with no helicopter/blimp context can therefore crash
    -- clients which process that ped. Detect only the local player's own task so an untrusted
    -- observer can never nominate somebody else for a ban. The task is cancelled before the
    -- authenticated self-report enters the normal isolation/evidence/ban pipeline.
    --
    -- A real rappel transitions the ped out of the helicopter. Accept either a current
    -- helicopter/blimp or a nearby last helicopter/blimp, and require three consecutive invalid
    -- samples before enforcement. This remains disabled by default until a controlled FXServer
    -- test has covered legitimate rappels, destroyed/despawned helicopters and supported builds.
    local function isRappelVehicle(vehicle)
        if Trusted.type(vehicle) ~= 'number' or vehicle == 0
            or not native('DoesEntityExist', false, vehicle)
        then
            return false
        end
        if native('GetVehicleClass', -1, vehicle) == 15 then return true end
        local model = native('GetEntityModel', 0, vehicle)
        return model == native('GetHashKey', 0, 'blimp')
            or model == native('GetHashKey', 0, 'blimp2')
            or model == native('GetHashKey', 0, 'blimp3')
    end

    local function isNearbyRappelVehicle(ped, vehicle)
        if not isRappelVehicle(vehicle) then return false end
        local pedCoords = native('GetEntityCoords', nil, ped)
        local vehicleCoords = native('GetEntityCoords', nil, vehicle)
        return pedCoords ~= nil and vehicleCoords ~= nil
            and #(pedCoords - vehicleCoords) <= 200.0
    end

    local function clearInvalidRappelTask(ped)
        local clearTasks = privatePinnedNative('ClearPedTasksImmediately')
        if Trusted.type(clearTasks) ~= 'function' then return false end
        clearTasks(ped)
        return true
    end

    threadRuntime.create(function()
        local observedPed = 0
        local invalidSamples = 0
        local invalidSince = 0
        local reportLatched = false
        while true do
            -- This interval and the sample window below are ONE setting, not two. A report needs
            -- three invalid samples, and the counter resets once the first one is older than the
            -- window, so the third sample lands at twice the interval and the window has to be
            -- larger than that with room for scheduler jitter. Raise one without the other and the
            -- counter resets forever: no error, no finding, the detection simply never fires
            -- again. scripts/test-wails-security.mjs enforces the relationship.
            --
            -- At the original 50-80ms this worker alone drove 15 of the ~35 detection cycles per
            -- second, and every cycle pays the authority fence twice - roughly a third of the
            -- client's entire steady-state CPU - to run a body that normally exits after about
            -- five native calls. Owner-approved trade (2026-08-30): ~5 cycles per second instead
            -- of 15, at the cost of confirming an invalid rappel task in up to ~2s instead of
            -- ~0.2s, and three samples counting as one incident across a wider span.
            waitForGameplayDetection('antiPlayerCrasher', Trusted.math.random(950, 1050))
            local antiPlayerCrasherActive = enabled('AntiPlayerCrasher')
            local cycleOk, cycleError = Trusted.pcall(function()
                if not antiPlayerCrasherActive then
                    observedPed = 0
                    invalidSamples = 0
                    invalidSince = 0
                    reportLatched = false
                    return
                end

                local ped = native('PlayerPedId', 0)
                if ped == 0 or not native('DoesEntityExist', false, ped)
                    or native('IsPedDeadOrDying', false, ped, true)
                then
                    observedPed = ped
                    invalidSamples = 0
                    invalidSince = 0
                    reportLatched = false
                    return
                end
                if observedPed ~= ped then
                    observedPed = ped
                    invalidSamples = 0
                    invalidSince = 0
                    reportLatched = false
                end

                local taskActive = native('GetIsTaskActive', false, ped, 67)
                if not taskActive then
                    invalidSamples = 0
                    invalidSince = 0
                    reportLatched = false
                    return
                end

                local currentVehicle = native('IsPedInAnyVehicle', false, ped, false)
                    and native('GetVehiclePedIsIn', 0, ped, false) or 0
                local validContext = isRappelVehicle(currentVehicle)
                if not validContext and currentVehicle == 0 then
                    validContext = isNearbyRappelVehicle(
                        ped,
                        native('GetVehiclePedIsIn', 0, ped, true)
                    )
                end
                if validContext then
                    invalidSamples = 0
                    invalidSince = 0
                    reportLatched = false
                    return
                end

                local now = native('GetGameTimer', 0)
                -- Sample window, coupled to the poll interval above: it must stay comfortably
                -- larger than twice the slowest poll, or the third sample always arrives after
                -- the reset and the counter never reaches three. The poll has been 500-1000ms,
                -- then ~2000ms, and is now ~1000ms again; at the widest of those twice the slowest
                -- poll was 4200ms, which is why the window sits at 6000ms rather than the original
                -- 2500ms. Kept at 6000 across the move back down: shrinking it buys nothing and
                -- every reduction risks the unreachable-detection failure mode. The confirmation
                -- now spans roughly two seconds of sustained invalid task instead of four.
                if invalidSamples == 0
                    or (now - invalidSince) % 4294967296 > 6000
                then
                    invalidSamples = 1
                    invalidSince = now
                else
                    invalidSamples = invalidSamples + 1
                end
                if reportLatched or invalidSamples < 3
                    or (now - invalidSince) % 4294967296 < 100
                then
                    return
                end

                -- Best-effort client containment. The current signed FiveM artifact remains the
                -- authoritative engine-level crash guard; this clears the malicious task before
                -- the offender is isolated so it cannot keep replicating through ordinary play.
                clearInvalidRappelTask(ped)
                reportLatched = report(
                    'AntiPlayerCrasher',
                    'Invalid task 67: TASK_HELI_PASSENGER_RAPPEL without helicopter or blimp context'
                ) == true
            end)
            commitGameplayDetection('antiPlayerCrasher', cycleOk, cycleError)
            if not antiPlayerCrasherActive then Trusted.Citizen.Wait(920) end
        end
    end, 'antiPlayerCrasher')

    threadRuntime.create(function()
        local modifiersApplied = false
        -- Two constant weapon hashes. They were resolved on every pass of this loop, which is a
        -- native call per hash per tick for a value that cannot change for the lifetime of the
        -- client. Resolve them once here and re-resolve only while a lookup actually failed.
        local rammed = 0
        local runOver = 0
        while true do
            waitForGameplayDetection('executorSampler', Trusted.math.random(1900, 2100))
            local active = trustedSessionState.legacyDetectionPolicy.NoCarKill == true
            if rammed == 0 then rammed = native('GetHashKey', 0, 'WEAPON_RAMMED_BY_CAR') end
            if runOver == 0 then runOver = native('GetHashKey', 0, 'WEAPON_RUN_OVER_BY_CAR') end
            if active then
                if rammed ~= 0 then setWeaponDamageModifier(rammed, 0.0) end
                if runOver ~= 0 then setWeaponDamageModifier(runOver, 0.0) end
                modifiersApplied = true
            elseif modifiersApplied then
                if rammed ~= 0 then setWeaponDamageModifier(rammed, 1.0) end
                if runOver ~= 0 then setWeaponDamageModifier(runOver, 1.0) end
                modifiersApplied = false
            end
            commitGameplayDetection('executorSampler', true)
            -- The long disabled-policy sleep happens only after a completed ticket. The next loop
            -- always crosses the trusted wait/fence before reading policy or touching gameplay.
            if not active then Trusted.Citizen.Wait(9000) end
        end
    end, 'executorSampler')

    -- These helpers are declared after the initial legacy authority snapshot. Chain a second
    -- five-vote fence before the corresponding thread starts; the sealed event wrapper resolves
    -- this newest fence dynamically, so GunShot/Impact handlers are covered as well. Each captured
    -- authority is a scalar function identity, never the mutable detector-state tables themselves.
    privateInternalApis.LegacyDetectionAuthorityFence = (function(
        baseA, baseB, baseC, baseD, baseE,
        gameEventA, gameEventB, gameEventC, gameEventD, gameEventE,
        destroyedVehicleA, destroyedVehicleB, destroyedVehicleC, destroyedVehicleD, destroyedVehicleE
    )
        return LPH_JIT_MAX(function(context)
            local gameplayMajorityFive = LPH_JIT_MAX(function(valueA, valueB, valueC, valueD, valueE)
                -- Exact agreement fast path: five equal values elect that value with five votes below.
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
            end)
            local expectedBase, baseVotes = gameplayMajorityFive(baseA, baseB, baseC, baseD, baseE)
            if baseVotes < 3 or Trusted.type(expectedBase) ~= 'function' then
                if reportTamper then reportTamper('wails-private-state-leak', 'late-legacy-majority:base') end
                return false
            end
            if baseA ~= expectedBase or baseB ~= expectedBase or baseC ~= expectedBase
                or baseD ~= expectedBase or baseE ~= expectedBase
            then
                baseA, baseB, baseC, baseD, baseE =
                    expectedBase, expectedBase, expectedBase, expectedBase, expectedBase
                if reportTamper then reportTamper('wails-private-state-leak', 'late-legacy-base-drift') end
            end
            local baseOk, baseResult = Trusted.pcall(expectedBase, context)
            if not baseOk or baseResult ~= true then
                if reportTamper then reportTamper('wails-private-state-leak', 'late-legacy-majority:base-call') end
                return false
            end

            local expectedGameEvent, gameEventVotes = gameplayMajorityFive(
                gameEventA, gameEventB, gameEventC, gameEventD, gameEventE
            )
            if gameEventVotes < 3 or Trusted.type(expectedGameEvent) ~= 'function' then
                if reportTamper then reportTamper('wails-private-state-leak', 'late-legacy-majority:handleLegacyGameEvent') end
                return false
            end
            if gameEventA ~= expectedGameEvent or gameEventB ~= expectedGameEvent
                or gameEventC ~= expectedGameEvent or gameEventD ~= expectedGameEvent
                or gameEventE ~= expectedGameEvent
            then
                gameEventA, gameEventB, gameEventC, gameEventD, gameEventE =
                    expectedGameEvent, expectedGameEvent, expectedGameEvent,
                    expectedGameEvent, expectedGameEvent
                if reportTamper then reportTamper('wails-private-state-leak', 'late-legacy-reader:handleLegacyGameEvent') end
            end
            if handleLegacyGameEvent ~= expectedGameEvent then
                handleLegacyGameEvent = expectedGameEvent
                if reportTamper then reportTamper('wails-private-state-leak', 'late-legacy-local:handleLegacyGameEvent') end
            end

            local expectedDestroyedVehicle, destroyedVehicleVotes = gameplayMajorityFive(
                destroyedVehicleA, destroyedVehicleB, destroyedVehicleC,
                destroyedVehicleD, destroyedVehicleE
            )
            if destroyedVehicleVotes < 3 or Trusted.type(expectedDestroyedVehicle) ~= 'function' then
                if reportTamper then reportTamper('wails-private-state-leak', 'late-legacy-majority:deleteOwnedDestroyedVehicle') end
                return false
            end
            if destroyedVehicleA ~= expectedDestroyedVehicle or destroyedVehicleB ~= expectedDestroyedVehicle
                or destroyedVehicleC ~= expectedDestroyedVehicle or destroyedVehicleD ~= expectedDestroyedVehicle
                or destroyedVehicleE ~= expectedDestroyedVehicle
            then
                destroyedVehicleA, destroyedVehicleB, destroyedVehicleC,
                    destroyedVehicleD, destroyedVehicleE = expectedDestroyedVehicle,
                    expectedDestroyedVehicle, expectedDestroyedVehicle,
                    expectedDestroyedVehicle, expectedDestroyedVehicle
                if reportTamper then reportTamper('wails-private-state-leak', 'late-legacy-reader:deleteOwnedDestroyedVehicle') end
            end
            if deleteOwnedDestroyedVehicle ~= expectedDestroyedVehicle then
                deleteOwnedDestroyedVehicle = expectedDestroyedVehicle
                if reportTamper then reportTamper('wails-private-state-leak', 'late-legacy-local:deleteOwnedDestroyedVehicle') end
            end

            return true
        end)
    end)(
        Trusted.rawget(privateInternalApis, 'LegacyDetectionAuthorityFence'),
        Trusted.rawget(trustedDebugReferenceBaseline, 'legacyDetectionAuthorityFence'),
        Trusted.rawget(nativeSnapshot, '__wailsLegacyDetectionAuthorityFence'),
        Trusted.rawget(trustedDebugReferenceBaseline, 'legacyDetectionAuthorityFence'),
        Trusted.rawget(nativeSnapshot, '__wailsLegacyDetectionAuthorityFence'),
        handleLegacyGameEvent, handleLegacyGameEvent, handleLegacyGameEvent,
        handleLegacyGameEvent, handleLegacyGameEvent,
        deleteOwnedDestroyedVehicle, deleteOwnedDestroyedVehicle, deleteOwnedDestroyedVehicle,
        deleteOwnedDestroyedVehicle, deleteOwnedDestroyedVehicle
    )
    trustedDebugReferenceBaseline.legacyDetectionAuthorityFence =
        privateInternalApis.LegacyDetectionAuthorityFence
    nativeSnapshot.__wailsLegacyDetectionAuthorityFence =
        privateInternalApis.LegacyDetectionAuthorityFence


    threadRuntime.create(function()
        local weaponOwnershipContext
        local vehicleModificationContext
        local soloSessionContext
        while true do
            waitForGameplayDetection('legacyMain', Trusted.math.random(950, 1050))
            local nextWeaponOwnershipContext
            local nextVehicleModificationContext
            local nextSoloSessionContext
            local cycleOk, cycleError = Trusted.pcall(function()
                    local state = suite.states
                    syncLegacyPolicyRevision()
                    local ped = native('PlayerPedId', 0)
                    local playerId = native('PlayerId', -1)
                    if ped == 0 or playerId < 0 or not native('DoesEntityExist', false, ped) then
                        resetRuntimeState()
                        return
                    end

                    local dead = native('IsPedDeadOrDying', false, ped, true) == true
                    local previousPed, previousDead, pedStateIntact = pedGenerationState('read', state)
                    if pedStateIntact ~= true then
                        reportTamper('wails-private-state-leak', 'legacy-ped-generation')
                    end
                    if previousPed ~= ped or previousDead ~= dead then
                        local previousModel = state.lastModel
                        local nextModel = native('GetEntityModel', 0, ped)
                        local aliveReplacement = previousPed ~= 0 and previousPed ~= ped
                            and previousDead ~= true and dead ~= true
                        local resurrected = previousPed ~= 0 and previousDead == true and dead ~= true
                        local preserveSecurityEvidence = previousPed ~= 0
                        local modelTransition = enabled('AntiPedModelChange')
                            and aliveReplacement
                            and Trusted.type(previousModel) == 'number' and previousModel ~= 0
                            and Trusted.type(nextModel) == 'number' and nextModel ~= 0
                            and previousModel ~= nextModel
                        resetRuntimeState(preserveSecurityEvidence)
                        pedGenerationState('write', state, ped, dead)
                        state.lastHealth = native('GetEntityHealth', 0, ped)
                        state.lastModel = nextModel
                        if previousPed == 0 then
                            teleportContinuityState(
                                'grace',
                                state,
                                (native('GetGameTimer', 0) + 5000) % 4294967296
                            )
                        end
                        if modelTransition then
                            -- SetPlayerModel replaces the ped handle. Preserve the pre-reset model
                            -- long enough to verify the replacement on the next stable sample;
                            -- otherwise the new model launders itself into lastModel immediately.
                            state.pendingModelTransition = {
                                from = previousModel,
                                to = nextModel,
                                ped = ped,
                                observedAt = native('GetGameTimer', 0),
                            }
                        end
                        if not aliveReplacement and not resurrected then return end
                    end
                    local coords = native('GetEntityCoords', nil, ped)
                    local speed = native('GetEntitySpeed', 0, ped)

                    -- Loading, respawn, character switch and cutscenes all pass through states that
                    -- several lanes below cannot distinguish from cheat evidence: a framework
                    -- places the spawning ped with ragdoll disabled, and the weapon inventory reads
                    -- empty for a sample before the loadout is restored. Both produced real bans on
                    -- a live server (AntiNoRagdoll on load, AntiWeaponSpawner on a legitimately
                    -- owned WEAPON_PISTOL). Same remedy the NoClip lane already documents: arm a
                    -- settle window on every transition and let the affected lanes skip it, instead
                    -- of weakening their individual predicates.
                    if previousPed ~= ped or previousDead ~= dead
                        or native('IsPlayerSwitchInProgress', false) == true
                        or native('IsCutscenePlaying', false) == true
                        or native('IsScreenFadedOut', false) == true
                        or native('IsScreenFadingIn', false) == true
                    then
                        -- Which trigger armed the window decides whether it may also attribute a
                        -- weapon, because the weapon baseline is the only lane where the window
                        -- grants something permanent rather than just skipping a sample. Death and
                        -- a screen fade are one native call away from any executor, so a window
                        -- armed only by those must never admit. A ped replacement is the one
                        -- trigger that cannot be faked quietly: it runs the generation transition
                        -- and replicates a new entity the server sees. The flag is sticky for the
                        -- life of the window - a fade re-arming the same window must not downgrade
                        -- a character switch that is still in progress.
                        if previousPed ~= ped then
                            state.settleFromPedChange = true
                        elseif state.transitionSettleUntil == 0 then
                            state.settleFromPedChange = false
                        end
                        state.transitionSettleUntil = (native('GetGameTimer', 0) + 8000) % 4294967296
                    end
                    local transitionSettling = false
                    if state.transitionSettleUntil ~= 0 then
                        local remaining = (state.transitionSettleUntil - native('GetGameTimer', 0)) % 4294967296
                        if remaining > 0 and remaining < 2147483648 then
                            transitionSettling = true
                        else
                            state.transitionSettleUntil = 0
                            state.settleFromPedChange = false
                        end
                    end

                    local inVehicle = not not native('IsPedInAnyVehicle', false, ped, false)

                    local vehicle = inVehicle and native('GetVehiclePedIsIn', 0, ped, false) or 0
                    local vehicleSpeed = vehicle ~= 0 and native('GetEntitySpeed', 0.0, vehicle) or 0.0

                    -- Second AntiTeleportInVehicle signal, taken from the predecessor's idea but not
                    -- its mechanism. It watched CTaskEnterVehicle (163) and reported when a player
                    -- was seated without it; at this worker's 1900-2100ms cadence a normal entry
                    -- animation frequently finishes between two samples, so that transient would
                    -- have banned honest players for ordinary driving. Distance is a state rather
                    -- than a transient and survives any poll rate: a player who did not walk to the
                    -- car did not walk to the car, whichever sample observes it.
                    --
                    -- The timer is read here rather than reusing detectionNow: that local is only
                    -- declared further down this same function, so referencing it from here
                    -- resolved to a nil global and made every on-foot sample store a nil timestamp.
                    do
                        local entryNow = native('GetGameTimer', 0)
                        if enabled('AntiTeleportInVehicle') and not hasGrant('movement')
                            and inVehicle and not state.wasInVehicleSample and vehicle ~= 0
                            and state.lastOnFootCoords
                            and Trusted.type(state.lastOnFootAt) == 'number'
                        then
                            local elapsed = (entryNow - state.lastOnFootAt) % 4294967296
                            -- Falling and parachuting cover ground far faster than any gait, and
                            -- the player is still on foot throughout. Same reason the OneSync
                            -- teleport lane carries a velocity envelope instead of a fixed distance.
                            local airborne = native('GetPedParachuteState', 0, ped) > 0
                                or native('IsPedFalling', false, ped) == true
                            if elapsed > 0 and elapsed <= 5000 and not airborne then
                                local walked = #(native('GetEntityCoords', nil, vehicle) - state.lastOnFootCoords)
                                -- 12 m/s is generous for a sprinting ped; the 30m floor absorbs one
                                -- missed sample so a single scheduler hiccup cannot create evidence.
                                local reachable = Trusted.math.max(30.0, elapsed / 1000.0 * 12.0)
                                if walked > reachable then
                                    confirm(
                                        'AntiTeleportInVehicle', 'vehicle-entry-distance', 2, 15000,
                                        Trusted.string.format(
                                            'Entered a vehicle %.1fm away after standing there %.1fs ago (reachable %.1fm)',
                                            walked, elapsed / 1000.0, reachable
                                        ),
                                        'movement'
                                    )
                                end
                            end
                        end
                        if not inVehicle then
                            state.lastOnFootCoords = coords
                            state.lastOnFootAt = entryNow
                        end
                        state.wasInVehicleSample = inVehicle
                    end

                    local attachedTo = native('GetEntityAttachedTo', 0, ped)
                    local attachedToPlayer = attachedTo ~= 0 and native('IsPedAPlayer', false, attachedTo)
                    local movementNow = readClientTimer()
                    local teleportState, teleportStateIntact = teleportContinuityState('read', state)
                    if teleportStateIntact ~= true then
                        reportTamper('wails-private-state-leak', 'teleport-continuity')
                    end
                    local teleportGraceRemaining = (teleportState.grace - movementNow) % 4294967296
                    local teleportGraceActive = teleportState.grace ~= 0
                        and teleportGraceRemaining > 0 and teleportGraceRemaining < 2147483648
                    local coordsType = Trusted.type(coords)
                    local coordinatesFinite = (coordsType == 'vector3' or coordsType == 'table')
                        and Trusted.type(coords.x) == 'number' and coords.x == coords.x
                        and Trusted.type(coords.y) == 'number' and coords.y == coords.y
                        and Trusted.type(coords.z) == 'number' and coords.z == coords.z
                        and Trusted.math.abs(coords.x) < Trusted.math.huge
                        and Trusted.math.abs(coords.y) < Trusted.math.huge
                        and Trusted.math.abs(coords.z) < Trusted.math.huge
                    -- Physical animation states (falling, ragdoll, attachment, parachute, cutscene)
                    -- are observations, not authorization. Treating any of them as a full baseline
                    -- reset let an attacker assert one spoofed predicate for one sample, move, and
                    -- re-arm at the destination. Only the bounded first-spawn grace resets
                    -- continuity; a server-issued movement grant suppresses the resulting report on
                    -- the server without turning a client bit into authority. A capped speed/time
                    -- envelope preserves normal fast movement without allowing a hooked speed
                    -- native to expand its own exemption arbitrarily. The client report is only a
                    -- candidate; permanent Teleport enforcement is corroborated from OneSync on
                    -- the server because cutscenes and client-only framework teleports cannot be
                    -- distinguished safely from this Lua VM alone.
                    local movementAuthorized = teleportGraceActive
                    local pedSpeedFinite = Trusted.type(speed) == 'number' and speed == speed
                        and Trusted.math.abs(speed) < Trusted.math.huge
                    local vehicleSpeedFinite = Trusted.type(vehicleSpeed) == 'number' and vehicleSpeed == vehicleSpeed
                        and Trusted.math.abs(vehicleSpeed) < Trusted.math.huge
                    local movementSpeed = pedSpeedFinite and Trusted.math.abs(speed) or 0.0
                    if inVehicle and vehicleSpeedFinite then
                        movementSpeed = Trusted.math.max(movementSpeed, Trusted.math.abs(vehicleSpeed))
                    end
                    -- Dead-ped coordinates are not an authorization boundary and must not replace
                    -- the last trusted live baseline. A full dead sampler tick previously wrote the
                    -- corpse position and marked continuity invalid, so resurrection at a displaced
                    -- destination was accepted as a fresh baseline. Skip dead samples completely;
                    -- the first live sample after resurrection is compared with the pre-death point.
                    if coordinatesFinite and not dead then
                        local currentCoords = { x = coords.x, y = coords.y, z = coords.z }
                        if movementAuthorized then
                            teleportContinuityState('write', state, {
                                valid = false,
                                x = currentCoords.x,
                                y = currentCoords.y,
                                z = currentCoords.z,
                                at = movementNow,
                                speed = movementSpeed,
                                grace = teleportState.grace,
                            })
                        else
                            local previousFinite = Trusted.type(teleportState.x) == 'number'
                                and teleportState.x == teleportState.x
                                and Trusted.type(teleportState.y) == 'number'
                                and teleportState.y == teleportState.y
                                and Trusted.type(teleportState.z) == 'number'
                                and teleportState.z == teleportState.z
                            if teleportState.valid and previousFinite then
                                local elapsedMs = (movementNow - teleportState.at) % 4294967296
                                local dx = currentCoords.x - teleportState.x
                                local dy = currentCoords.y - teleportState.y
                                local dz = currentCoords.z - teleportState.z
                                local distance = Trusted.math.sqrt(dx * dx + dy * dy + dz * dz)
                                local previousSpeed = Trusted.type(teleportState.speed) == 'number'
                                    and Trusted.math.abs(teleportState.speed) or 0.0
                                local observedSpeed = Trusted.math.max(movementSpeed, previousSpeed)
                                local maximumTrustedSpeed = inVehicle and 120.0 or 30.0
                                observedSpeed = Trusted.math.min(observedSpeed, maximumTrustedSpeed)
                                -- The cap must stay above the slowest poll of this worker, or a
                                -- legitimately fast player is judged against an envelope covering
                                -- less time than actually elapsed - a 1500ms cap at a ~2000ms poll
                                -- would have allowed a vehicle only 200m for two seconds of travel
                                -- that can legitimately cover 240m, banning fast aircraft on sight.
                                -- The poll is back at ~1000ms, so 3000ms no longer binds in steady
                                -- state and only limits forgiveness after a scheduler hitch.
                                -- Deliberately not lowered with the poll: this direction is the
                                -- lenient one, and every metre taken off it is a false ban on a
                                -- player whose sample was late. Only ever raise it with the poll,
                                -- never independently.
                                local envelopeElapsedMs = Trusted.math.min(elapsedMs, 3000)
                                local allowedDistance = Trusted.math.max(
                                    50.0,
                                    observedSpeed * (envelopeElapsedMs / 1000.0) + 20.0
                                )
                                if distance > allowedDistance then
                                    report('Teleport', Trusted.string.format(
                                        'Player displacement %.1fm exceeded the %.1fm speed/time envelope',
                                        distance,
                                        allowedDistance
                                    ))
                                end
                            end
                            teleportContinuityState('write', state, {
                                valid = true,
                                x = currentCoords.x,
                                y = currentCoords.y,
                                z = currentCoords.z,
                                at = movementNow,
                                speed = movementSpeed,
                                grace = teleportState.grace,
                            })
                        end
                    end
                    state.teleportInVehicle = inVehicle == true

                    local speedNow = native('GetGameTimer', 0)
                    if enabled('SpeedHack') and (state.speedNextCheckAt == 0
                        or (speedNow - state.speedNextCheckAt) % 4294967296 < 2147483648)
                    then
                        state.speedNextCheckAt = (speedNow + 1000) % 4294967296
                        local climbing = native('IsPedClimbing', false, ped)
                        local validSpeedState = (
                            not inVehicle and not native('IsPedOnVehicle', false, ped)
                            and not native('IsPedRunningRagdollTask', false, ped)
                            and not attachedToPlayer and native('IsPlayerFreeForAmbientTask', false, playerId)
                            and not native('IsPlayerUnderground', false)
                            and not native('IsPedJumpingOutOfVehicle', false, ped)
                            and not native('IsPedRunningMeleeTask', false, ped)
                            and not native('IsPedDiving', false, ped)
                            and not native('GetPedConfigFlag', false, ped, 148, true)
                            and not native('GetPedConfigFlag', false, ped, 147, true)
                            and native('GetPedType', 0, ped) ~= 28
                            and not native('NetworkIsInSpectatorMode', false)
                        ) or climbing
                        if validSpeedState and not hasGrant('movement') then
                            -- 9.5 m/s, not 14.0: a GTA sprint tops out near 7 m/s, so the old
                            -- ceiling left a wide band in which a moderate speed hack simply did
                            -- not register. The strike series below absorbs the margin the old
                            -- ceiling was carrying.
                            local maxSpeed, action = 9.5, 'Default'
                            if native('IsEntityInAir', false, ped) then
                                if native('IsPedFalling', false, ped)
                                    or native('IsPedInParachuteFreeFall', false, ped)
                                    or native('GetPedParachuteState', 0, ped) > 0
                                then
                                    maxSpeed, action = 60.0, 'Falling'
                                end
                            elseif native('IsPedSwimmingUnderWater', false, ped) or native('IsPedSwimming', false, ped) then
                                maxSpeed, action = 18.0, 'Swimming'
                            elseif native('IsPedSprinting', false, ped) then
                                action = 'Sprinting'
                            elseif climbing then
                                action = 'Climbing'
                            end
                            if speed > maxSpeed then
                                confirm(
                                    'SpeedHack', 'speed-hack:' .. action, 3, 12000,
                                    Trusted.string.format('Speed %.2fm/s exceeded %s limit %.2fm/s', speed, action, maxSpeed),
                                    'movement'
                                )
                            end
                        end
                    elseif not enabled('SpeedHack') then
                        state.speedNextCheckAt = 0
                        resetStrike('speed-hack:Default')
                        resetStrike('speed-hack:Sprinting')
                        resetStrike('speed-hack:Swimming')
                        resetStrike('speed-hack:Falling')
                        resetStrike('speed-hack:Climbing')
                    end

                    -- WaveShield's four independent FreeCam paths are evaluated every three
                    -- seconds and retain its two samples / nine second confirmation windows. Wails
                    -- additionally honours the authenticated camera grant before any path can fire.
                    local freecamNow = native('GetGameTimer', 0)
                    if enabled('AntiFreeCam') and (state.freecamNextCheckAt == 0
                        or (freecamNow - state.freecamNextCheckAt) % 4294967296 < 2147483648)
                    then
                        state.freecamNextCheckAt = (freecamNow + 1500) % 4294967296
                        local renderingCam = native('GetRenderingCam', -1)
                        local camera = native('GetFinalRenderedCamCoord', nil)
                        local distanceFromCam = camera and #(camera - coords) or 0.0
                        local head = native('GetPedBoneCoords', nil, ped, 31086, 0.0, 0.0, 0.0)
                        local screenCallOk, _, screenX, screenY = false, false, 0.0, 0.0
                        if head then
                            screenCallOk, _, screenX, screenY = Trusted.pcall(
                                privatePinnedNative('GetScreenCoordFromWorldCoord'), head.x, head.y, head.z
                            )
                        end
                        local hasScreenCoord = screenCallOk and Trusted.type(screenX) == 'number'
                            and Trusted.type(screenY) == 'number'
                        local onScreen = native('IsEntityOnScreen', false, ped)
                        local occluded = native('IsEntityOccluded', false, ped)
                        local viewModeContext = native('GetCamActiveViewModeContext', -1)
                        local isCamFoot = viewModeContext == 0
                        local isCamVehicle = viewModeContext == 1 or viewModeContext == 2
                        local isFirstPersonCam = native('GetFollowPedCamViewMode', -1) == 4
                        local distanceIsLegit = distanceFromCam <= ((isCamVehicle or inVehicle) and 50.0 or 25.0)
                        local attachedTo = native('GetEntityAttachedTo', 0, ped)
                        local attachedToPlayer = attachedTo ~= 0 and native('IsPedAPlayer', false, attachedTo)
                        local camRotation = native('GetFinalRenderedCamRot', nil, 2)
                        local previousRotation = state.freecamLastRotation
                        local sameRotation = camRotation and previousRotation
                            and camRotation.x == previousRotation.x and camRotation.y == previousRotation.y
                            and camRotation.z == previousRotation.z
                        local whitelistedCamera = renderingCam ~= -1 and Trusted.IsWhitelistedFreeCamera(renderingCam)
                        if whitelistedCamera then
                            resetStrike('freecam-rendering-camera')
                            resetStrike('freecam-occluded-foot')
                            resetStrike('freecam-occluded')
                            resetStrike('freecam-distance-fov')
                        end
                        local common = not whitelistedCamera and not hasGrant('camera') and not dead
                            and not transitionSettling
                            and not native('NetworkIsInSpectatorMode', true)
                            and not native('IsPlayerSwitchInProgress', true)
                            and not native('IsNuiFocused', true)
                            and not native('IsCutscenePlaying', true)

                        if common and hasScreenCoord and screenX == 0 and screenY == 0
                            and onScreen and occluded
                        then
                            report('AntiFreeCam', 'FreeCam Phaze screen/occlusion contradiction')
                        -- A rendering camera on its own is not freecam evidence. Death cams,
                        -- clothing and vehicle shops, housing previews and menu cameras all
                        -- render script cams for far longer than the 3000ms check interval,
                        -- and the camera grant that was meant to excuse them cannot fire for
                        -- any of them: grants only come from a server-side ObserveInstalledAction
                        -- and every one of those cameras is created client-side. That made this
                        -- branch a deterministic ban on ESX death cams rather than an occasional
                        -- one. Require the camera to be somewhere the ped is not; distanceFromCam
                        -- falls back to 0.0 when the camera coordinate cannot be read, so a
                        -- failed read counts as legitimate rather than as evidence.
                        elseif common and renderingCam ~= -1
                            and not distanceIsLegit
                            and not native('IsCinematicCamRendering', true)
                            and not native('IsCinematicIdleCamRendering', true)
                        then
                            confirm(
                                'AntiFreeCam', 'freecam-rendering-camera', 2, 9000,
                                'Unexpected rendering camera remained active without a resource camera grant', 'camera'
                            )
                        elseif common and renderingCam == -1 and not onScreen
                            and not native('IsCinematicIdleCamRendering', true)
                            and native('IsCinematicCamRendering', false)
                            and (isCamFoot or not distanceIsLegit)
                            and not native('IsCinematicCamInputActive', true)
                            and (isCamFoot or (isCamVehicle and not isFirstPersonCam))
                        then
                            report('AntiFreeCam', 'FreeCam cinematic camera contradiction')
                        elseif common and renderingCam == -1 and distanceIsLegit
                            and native('IsGameplayCamRendering', false)
                            and not native('IsCinematicCamRendering', true)
                            and not native('IsCinematicCamInputActive', true)
                            and not native('IsCinematicIdleCamRendering', true)
                            and not native('IsPlayerCamControlDisabled', true)
                            and not native('IsFirstPersonAimCamActive', true)
                            and isCamFoot and native('GetFollowPedCamViewMode', -1) == 1
                            and native('IsFollowPedCamActive', false)
                            and hasScreenCoord and screenX == -1.0 and screenY == -1.0
                            and onScreen and occluded and not native('IsCamInterpolating', true, renderingCam)
                            and native('GetPedMovementClipset', 0, ped) ~= native('GetHashKey', 0, 'move_ped_crouched')
                            and not native('IsEntityPositionFrozen', true, ped)
                            and sameRotation and native('IsPlayerFreeForAmbientTask', false, playerId)
                        then
                            confirm(
                                'AntiFreeCam', 'freecam-occluded-foot', 2, 9000,
                                'Repeated occluded follow-camera contradiction', 'camera'
                            )
                        elseif common and renderingCam == -1
                            and ((hasScreenCoord and screenX == -1.0 and screenY == -1.0) or occluded)
                            and not onScreen and not native('IsCinematicIdleCamRendering', true)
                            and not native('IsCinematicCamRendering', true) and distanceIsLegit
                            and not isFirstPersonCam
                            and (not inVehicle or native('GetVehicleClass', 99, native('GetVehiclePedIsIn', 0, ped, false)) < 10)
                            and not native('IsCamInterpolating', true, renderingCam)
                            and native('IsPlayerFreeForAmbientTask', false, playerId)
                            and native('GetPedMovementClipset', 0, ped) ~= native('GetHashKey', 0, 'move_ped_crouched')
                            and not attachedToPlayer and not native('IsEntityAttached', true, ped)
                            and native('GetEntityAlpha', 255, ped) == 255
                        then
                            confirm(
                                'AntiFreeCam', 'freecam-occluded', 2, 9000,
                                'Repeated detached, occluded gameplay camera', 'camera'
                            )
                        elseif common
                            and renderingCam == -1 and viewModeContext <= 2
                            and not native('IsCinematicCamRendering', true)
                            and not native('IsCinematicIdleCamRendering', true)
                            and not native('IsPedFalling', true, ped)
                            and native('GetGameplayCamFov', 0.0) >= 50.0
                            and native('GetGameplayCamFov', 0.0) <= 52.0
                            and not distanceIsLegit and not native('IsPedOnVehicle', true, ped)
                            and not native('IsPedInParachuteFreeFall', true, ped)
                            and native('GetVehiclePedIsEntering', 0, ped) == 0
                            and not native('IsPedJumpingOutOfVehicle', true, ped)
                            and not native('IsEntityAttached', true, ped) and not attachedToPlayer
                        then
                            confirm(
                                'AntiFreeCam', 'freecam-distance-fov', 2, 9000,
                                'Repeated detached gameplay camera outside the allowed distance', 'camera'
                            )
                        end
                        state.freecamLastRotation = not whitelistedCamera and camRotation or nil
                    elseif not enabled('AntiFreeCam') then
                        state.freecamNextCheckAt = 0
                        state.freecamLastRotation = nil
                        resetStrike('freecam-rendering-camera')
                        resetStrike('freecam-occluded-foot')
                        resetStrike('freecam-occluded')
                        resetStrike('freecam-distance-fov')
                    end

                    local detectionNow = native('GetGameTimer', 0)
                    if enabled('Invisible') and (state.invisibleNextCheckAt == 0
                        or (detectionNow - state.invisibleNextCheckAt) % 4294967296 < 2147483648)
                    then
                        state.invisibleNextCheckAt = (detectionNow + 10000) % 4294967296
                        -- WaveShield's primary check is script visibility. Keep Wails' alpha and
                        -- engine-visibility observations as additional evidence, but preserve the
                        -- original two strikes / fifteen seconds confirmation window.
                        local invisible = not native('IsEntityVisibleToScript', true, ped)
                            or not native('IsEntityVisible', true, ped)
                            or native('GetEntityAlpha', 255, ped) < 180
                        -- A character creator holds the ped invisible for minutes, and the only
                        -- escape this lane had was the `appearance` action grant, which lasts
                        -- 3000ms. So the creator survived the first sample and was banned by the
                        -- second one ten seconds later - reported from a live server.
                        --
                        -- Same skip AntiFreeCam already uses, for the same reason and with the same
                        -- residual: NUI focus is client-side and a cheat can set it. It is
                        -- self-limiting though - holding focus routes input to the NUI, so the
                        -- player cannot move or look around. Invisible AND unable to play is not a
                        -- state worth buying.
                        --
                        -- The strike reset is load-bearing, not tidiness: without it a strike set
                        -- before the menu opened survives it, and the first sample after closing
                        -- the creator is the second strike - the ban simply moves to the moment the
                        -- player leaves the menu.
                        local menuFocused = native('IsNuiFocused', true) == true
                        if menuFocused or transitionSettling then
                            resetStrike('invisible')
                        elseif invisible and not hasGrant('appearance') and not dead
                            and not native('IsEntityAttached', false, ped)
                        then
                            confirm(
                                'Invisible', 'invisible', 2, 15000,
                                'Player entity stayed invisible or transparent without an appearance grant', 'appearance'
                            )
                        end
                    elseif not enabled('Invisible') then
                        state.invisibleNextCheckAt = 0
                        resetStrike('invisible')
                    end

                    if enabled('AntiInvincible') and (state.protectionNextCheckAt == 0
                        or (detectionNow - state.protectionNextCheckAt) % 4294967296 < 2147483648)
                    then
                        state.protectionNextCheckAt = (detectionNow + 1500) % 4294967296
                        local invincibleStateValid = not hasGrant('protection') and not dead
                            and not native('IsEntityPositionFrozen', false, ped)
                            and not native('IsPlayerCamControlDisabled', false, playerId)
                            and not native('IsPedRunningRagdollTask', false, ped)
                        if invincibleStateValid then
                            if native('GetPlayerInvincible', false, playerId)
                                or native('GetPlayerInvincible_2', false, playerId)
                            then
                                confirm('AntiInvincible', 'invincible-flag', 2, 10000,
                                    'Player invincibility native stayed enabled', 'protection')
                            end
                            if not native('GetEntityCanBeDamaged', true, ped) then
                                confirm('AntiInvincible', 'invincible-damageable', 2, 10000,
                                    'Player entity remained non-damageable', 'protection')
                            end
                            if native('GetPedConfigFlag', false, ped, 6, true) then
                                report('AntiInvincible', 'Bullet-proof vest config flag was enabled')
                            end
                        end
                    elseif not enabled('AntiInvincible') then
                        state.protectionNextCheckAt = 0
                        resetStrike('invincible-flag')
                        resetStrike('invincible-damageable')
                    end

                    if enabled('AntiOverrideHealthStats') and not hasGrant('protection') and not dead then
                        local health = native('GetEntityHealth', 0, ped)
                        local maxHealth = native('GetEntityMaxHealth', 0, ped)
                        local armour = native('GetPedArmour', 0, ped)
                        if health > 200 or maxHealth > 200 or armour > 100 then
                            report('AntiOverrideHealthStats', Trusted.string.format(
                                'Invalid health stats health=%d max=%d armour=%d', health, maxHealth, armour
                            ))
                        end
                    end

                    if enabled('AntiInfiniteRefill') and not hasGrant('protection') and not dead then
                        local health = native('GetEntityHealth', 0, ped)
                        if state.lastHealth and health - state.lastHealth >= 40 then
                            confirm(
                                'AntiInfiniteRefill', 'health-refill', 2, 8000,
                                Trusted.string.format(
                                    'Repeated health increase by %d in one second',
                                    health - state.lastHealth
                                ),
                                'protection'
                            )
                        end
                        state.lastHealth = health
                    else
                        state.lastHealth = native('GetEntityHealth', 0, ped)
                    end

                    -- Armour has no delta lane of its own: AntiOverrideHealthStats only judges the
                    -- absolute ceiling (armour > 100) and AntiInfiniteRefill only tracks health, so
                    -- a cheat that repeatedly refills 0 -> 100 stayed inside both. Mirrors the
                    -- health lane exactly, including its protection grant.
                    if enabled('AntiInfiniteRefill') and not hasGrant('protection') and not dead then
                        local armourValue = native('GetPedArmour', 0, ped)
                        if Trusted.type(armourValue) == 'number'
                            and Trusted.type(state.lastArmourValue) == 'number'
                            and armourValue - state.lastArmourValue >= 40
                        then
                            confirm(
                                'AntiInfiniteRefill', 'armour-refill', 2, 8000,
                                Trusted.string.format(
                                    'Repeated armour increase by %d in one second',
                                    armourValue - state.lastArmourValue
                                ),
                                'protection'
                            )
                        end
                        state.lastArmourValue =
                            Trusted.type(armourValue) == 'number' and armourValue or nil
                    else
                        state.lastArmourValue = native('GetPedArmour', 0, ped)
                    end

                    -- Reserve ammo rising without an instrumented giver. A reload moves rounds from
                    -- the reserve into the clip and leaves the total flat, so only an actual grant
                    -- of ammo reaches this branch. Ammunation, pickups and job scripts run through
                    -- the installed AddAmmoToPed/SetPedAmmo natives and hold the weapon grant.
                    if enabled('AntiAmmoGive') and not hasGrant('weapon') and not dead then
                        local currentWeapon = native('GetSelectedPedWeapon', 0, ped)
                        local ammoTotal = native('GetAmmoInPedWeapon', -1, ped, currentWeapon)
                        local previousAmmo = state.lastAmmoTotal
                        if Trusted.type(ammoTotal) == 'number' and ammoTotal >= 0
                            and Trusted.type(previousAmmo) == 'table'
                            and previousAmmo.weapon == currentWeapon
                            and Trusted.type(previousAmmo.total) == 'number'
                            and ammoTotal - previousAmmo.total >= 60
                        then
                            confirm(
                                'AntiAmmoGive', 'ammo-given', 2, 10000,
                                Trusted.string.format(
                                    'Reserve ammo rose by %d without an instrumented giver',
                                    ammoTotal - previousAmmo.total
                                ),
                                'weapon'
                            )
                        end
                        state.lastAmmoTotal = Trusted.type(ammoTotal) == 'number'
                            and { weapon = currentWeapon, total = ammoTotal } or nil
                    else
                        state.lastAmmoTotal = nil
                    end

                    -- Mitigation, never a ban. Which client started an animation is not observable
                    -- from Lua, so the player carrying a blacklisted clip is as likely to be the
                    -- victim of a forced animation as its author. Clearing the task on our own ped
                    -- ends the grief without attributing it to anybody.
                    if enabled('ForcedAnimationBlock') and not dead then
                        local blacklist = trustedSessionState.legacyDetectionPolicy.BlackListedAnimations
                        if Trusted.type(blacklist) == 'table' then
                            for index = 1, #blacklist do
                                local entry = blacklist[index]
                                if Trusted.type(entry) == 'string' then
                                    local separator = Trusted.string.find(entry, '|', 1, true)
                                    local dictionary = separator and Trusted.string.sub(entry, 1, separator - 1)
                                    local clip = separator and Trusted.string.sub(entry, separator + 1)
                                    if dictionary and clip and #dictionary > 0 and #clip > 0
                                        and native('IsEntityPlayingAnim', false, ped, dictionary, clip, 3) == true
                                    then
                                        native('ClearPedTasks', nil, ped)
                                        Trusted.devLog(Trusted.string.format(
                                            'ForcedAnimationBlock cleared blacklisted animation %s', entry
                                        ))
                                        break
                                    end
                                end
                            end
                        end
                    end


                    if enabled('AntiNoCombatDamages') and (state.combatProofNextCheckAt == 0
                        or (detectionNow - state.combatProofNextCheckAt) % 4294967296 < 2147483648)
                    then
                        state.combatProofNextCheckAt = (detectionNow + 1500) % 4294967296
                    if not hasGrant('protection') and not dead then
                        -- GetEntityProofs returns its own success value before the eight proof
                        -- outputs. pcall adds another value in front of that. Keep both layers
                        -- explicit so the native success flag, fireProof or collisionProof can
                        -- never be mistaken for a combat proof again. WaveShield intentionally
                        -- treats only bullet/melee immunity as AntiNoCombatDamages.
                        local callOk, nativeOk, bulletProof, _, _, _, meleeProof =
                            Trusted.pcall(privatePinnedNative('GetEntityProofs'), ped)
                        local proofReadOk = callOk and (nativeOk == true or nativeOk == 1)
                        local proofed = proofReadOk and (bulletProof == true or bulletProof == 1
                            or meleeProof == true or meleeProof == 1)
                        if proofed then
                            -- This follows WaveShield's semantic threshold (a real bullet/melee
                            -- proof is enough), while retaining the corrected pcall/native return
                            -- layout above so ordinary successful reads can never look like proof.
                            report('AntiNoCombatDamages', 'Bullet or melee combat proof is enabled')
                        end
                    else
                        -- A protection grant is the Wails equivalent of WaveShield's explicit
                        -- proofsEnabled integration signal; never infer a combat-proof finding
                        -- while that server-authorized grace is active.
                    end
                    elseif not enabled('AntiNoCombatDamages') then
                        state.combatProofNextCheckAt = 0
                    end

                    if enabled('AntiNoRagdoll') and (state.ragdollNextCheckAt == 0
                        or (detectionNow - state.ragdollNextCheckAt) % 4294967296 < 2147483648)
                    then
                        state.ragdollNextCheckAt = (detectionNow + 5000) % 4294967296
                    -- transitionSettling is load-bearing here, not defensive padding: a
                    -- framework places the spawning ped with ragdoll disabled, and this lane
                    -- banned real players on load for exactly that.
                    if not hasGrant('appearance') and not dead and not inVehicle
                        and not transitionSettling
                        and native('IsPlayerFreeForAmbientTask', false, playerId)
                        and not native('IsPedJumpingOutOfVehicle', false, ped)
                        and not native('IsPedJacking', false, ped)
                        and not native('IsPedRunningRagdollTask', false, ped)
                        and not native('IsEntityPositionFrozen', false, ped)
                        and native('IsPlayerControlOn', true, playerId)
                        and not native('IsEntityAttached', false, ped)
                    then
                        if not native('CanPedRagdoll', true, ped) then
                            confirm('AntiNoRagdoll', 'no-ragdoll', 2, 15000,
                                'Player could not ragdoll outside a protected gameplay state')
                        end
                    end
                    elseif not enabled('AntiNoRagdoll') then
                        state.ragdollNextCheckAt = 0
                        resetStrike('no-ragdoll')
                    end

                    if enabled('AntiSpectate') and not hasGrant('camera') then
                        state.spectate = native('NetworkIsInSpectatorMode', false)
                            and (state.spectate + 1) or 0
                    else
                        state.spectate = 0
                    end
                    -- A consecutive-sample counter, so it is coupled to this worker's poll and
                    -- must move with it: two samples meant roughly four seconds of held spectator
                    -- mode at the old ~2000ms poll, and leaving the threshold alone across the
                    -- halving would have silently cut the required persistence in half. Four
                    -- samples at ~1000ms restores the original four seconds.
                    if state.spectate >= 4 then report('AntiSpectate', 'Network spectator mode stayed active') end

                    if enabled('AntiSuperJump') and not hasGrant('movement')
                        and native('IsPedDoingBeastJump', false, ped)
                    then
                        report('AntiSuperJump', 'Beast-jump task was active')
                    end

                    if enabled('AntiInfiniteStamina') and not hasGrant('stamina')
                        and native('IsPedSprinting', false, ped)
                    then
                        local stamina = native('GetPlayerSprintStaminaRemaining', 0, playerId)
                        state.stamina = stamina >= 99.5 and (state.stamina + 1) or 0
                    else
                        state.stamina = 0
                    end
                    -- Also a consecutive-sample counter. Unlike spectate above, eight samples at
                    -- the current ~1000ms poll is exactly the eight seconds the reason string
                    -- claims; at the previous ~2000ms poll it was sixteen. Left at eight on
                    -- purpose - the halving made the message true rather than breaking it.
                    if state.stamina >= 8 then report('AntiInfiniteStamina', 'Sprint stamina remained full for eight seconds') end

                    if enabled('AntiNightVisions') and (state.nightVisionNextCheckAt == 0
                        or (detectionNow - state.nightVisionNextCheckAt) % 4294967296 < 2147483648)
                    then
                        state.nightVisionNextCheckAt = (detectionNow + 10000) % 4294967296
                    if not hasGrant('camera')
                        and not native('IsPedInAnyHeli', false, ped)
                        and native('IsGameplayCamRendering', true)
                    then
                        local active = native('GetUsingnightvision', false) or native('GetUsingseethrough', false)
                        if active then
                            report('AntiNightVisions', 'Night or thermal vision was active outside helicopter gameplay')
                        end
                    end
                    elseif not enabled('AntiNightVisions') then
                        state.nightVisionNextCheckAt = 0
                    end

                    if enabled('AntiPedModelChange') and (state.pedModelNextCheckAt == 0
                        or (detectionNow - state.pedModelNextCheckAt) % 4294967296 < 2147483648)
                    then
                        state.pedModelNextCheckAt = (detectionNow + 1500) % 4294967296
                        local model = native('GetEntityModel', 0, ped)
                        local pendingTransition = state.pendingModelTransition
                        if pendingTransition then
                            local transitionAge = (detectionNow - pendingTransition.observedAt) % 4294967296
                            local transitionStillValid = transitionAge <= 5000
                                and pendingTransition.ped == ped and pendingTransition.to == model
                                and not dead and native('HasModelLoaded', false, model)
                            if transitionAge < 500 then
                                -- Require a second stable sample instead of enforcing in the same
                                -- scheduler pass that first observed the replacement.
                            elseif transitionStillValid then
                                if report('AntiPedModelChange', Trusted.string.format(
                                    'Player ped generation changed model from %s to %s without an appearance grant',
                                    Trusted.tostring(pendingTransition.from),
                                    Trusted.tostring(model)
                                )) then
                                    state.pendingModelTransition = nil
                                end
                            else
                                state.pendingModelTransition = nil
                            end
                        end
                        if state.lastModel and state.lastModel ~= 0 and model ~= 0
                            and model ~= state.lastModel and not hasGrant('appearance')
                            and native('HasModelLoaded', false, model)
                        then
                            report('AntiPedModelChange', Trusted.string.format(
                                'Player ped model changed from %s to %s without an appearance grant',
                                Trusted.tostring(state.lastModel), Trusted.tostring(model)
                            ))
                        end
                        state.lastModel = model
                        state.modelMismatch = 0
                    elseif not enabled('AntiPedModelChange') then
                        state.pedModelNextCheckAt = 0
                        state.lastModel = native('GetEntityModel', 0, ped)
                        state.modelMismatch = 0
                        state.pendingModelTransition = nil
                    end

                    if enabled('AntiAFKBypass') and (state.afkNextCheckAt == 0
                        or (detectionNow - state.afkNextCheckAt) % 4294967296 < 2147483648)
                    then
                        state.afkNextCheckAt = (detectionNow + 10000) % 4294967296
                        for i = 1, #suite.afkTasks do
                            if native('GetIsTaskActive', false, ped, suite.afkTasks[i]) then
                                report('AntiAFKBypass',
                                    'WaveShield AFK/wander task active: ' .. Trusted.tostring(suite.afkTasks[i]))
                                break
                            end
                        end
                    elseif not enabled('AntiAFKBypass') then
                        state.afkNextCheckAt = 0
                    end

                    if enabled('AntiInputBox') and not hasGrant('ui')
                        and native('UpdateOnscreenKeyboard', 1) == 0
                    then
                        report('AntiInputBox', 'Onscreen keyboard opened without a UI authorization')
                    end

                    if enabled('AntiPickupSpawn') and (state.pickupNextCheckAt == 0
                        or (detectionNow - state.pickupNextCheckAt) % 4294967296 < 2147483648)
                    then
                        state.pickupNextCheckAt = (detectionNow + 10000) % 4294967296
                        if Trusted.type(state.pickupHashes) ~= 'table' then
                            state.pickupHashes = {}
                            for index = 1, #suite.standardWeaponNames do
                                state.pickupHashes[#state.pickupHashes + 1] = native(
                                    'GetHashKey',
                                    0,
                                    'PICKUP_' .. suite.standardWeaponNames[index]
                                )
                            end
                            for index = 1, #suite.extraPickupNames do
                                state.pickupHashes[#state.pickupHashes + 1] = native(
                                    'GetHashKey',
                                    0,
                                    suite.extraPickupNames[index]
                                )
                            end
                        end
                        for index = 1, #state.pickupHashes do
                            -- This side-effect native is protected by native-exec's source/stack gate.
                            -- Do not route it through native(): that helper invokes through pcall, so
                            -- the gate sees pcall's source-less C frame as the direct caller and
                            -- latches exec-direct-source on a clean client. The lexical projection
                            -- still resolves the same private guarded wrapper, while this direct call
                            -- preserves the real client.lua callsite for validation.
                            togglePickupForPlayer(playerId, state.pickupHashes[index], false)
                        end
                        state.pickupSuppressionApplied = true
                    elseif not enabled('AntiPickupSpawn') then
                        state.pickupNextCheckAt = 0
                        if state.pickupSuppressionApplied and Trusted.type(state.pickupHashes) == 'table' then
                            for index = 1, #state.pickupHashes do
                                togglePickupForPlayer(playerId, state.pickupHashes[index], true)
                            end
                            state.pickupSuppressionApplied = false
                        end
                    end

                    if (enabled('AntiWeaponSpawner') or enabled('WeaponBlacklist'))
                        and (state.weaponInventoryNextCheckAt == 0
                            or (detectionNow - state.weaponInventoryNextCheckAt) % 4294967296 < 2147483648)
                    then
                        state.weaponInventoryNextCheckAt = (detectionNow + 1500) % 4294967296
                        if Trusted.type(state.weaponCatalog) ~= 'table' then
                            state.weaponCatalog = buildWeaponCatalog()
                        end
                        local inventoryBaselineReady, inventoryBaselineIntact =
                            weaponInventoryBaselineLatch('read', state)
                        if inventoryBaselineIntact ~= true and reportTamper then
                            reportTamper('wails-private-state-leak', 'weapon-inventory-baseline')
                        end
                        local disarmedAmmo = state.disarmedWeaponAmmo
                        if Trusted.type(disarmedAmmo) ~= 'table' then
                            disarmedAmmo = {}
                            state.disarmedWeaponAmmo = disarmedAmmo
                        end
                        local suspectAmmo = state.suspectWeaponAmmo
                        if Trusted.type(suspectAmmo) ~= 'table' then
                            suspectAmmo = {}
                            state.suspectWeaponAmmo = suspectAmmo
                        end
                        -- Closing the latch on the first settled sample was still too early. That
                        -- sample runs while the framework is very often not finished handing over
                        -- the loadout: the settle window is armed by transients (screen fade, player
                        -- switch) sampled at this worker's ~1s cadence, so a fade that opens and
                        -- closes between two samples arms nothing at all, and a restore that lands
                        -- more than 8s after the last observed transient lands on a closed latch.
                        -- Both produced exactly the WEAPON_PISTOL join ban this lane keeps getting
                        -- reported for.
                        --
                        -- The server already knows the one moment that is not a guess: the player
                        -- left the bootstrap solo bucket. Wait for that plus a grace, and cap the
                        -- wait so a client that never reports it cannot hold the latch open forever.
                        if state.weaponBaselineDeadlineAt == 0 then
                            state.weaponBaselineDeadlineAt =
                                (detectionNow + weaponBaselineLimits.deadlineMs) % 4294967296
                        end
                        local admittedAt = trustedSessionState.sessionAdmittedAt
                        local baselineGateOpen = (detectionNow - state.weaponBaselineDeadlineAt)
                            % 4294967296 < 2147483648
                        if not baselineGateOpen and Trusted.type(admittedAt) == 'number'
                            and admittedAt ~= 0
                        then
                            local admittedFor = (detectionNow - admittedAt) % 4294967296
                            baselineGateOpen = admittedFor < 2147483648
                                and admittedFor >= weaponBaselineLimits.admitGraceMs
                        end
                        -- A dead ped owns nothing, so its inventory is never a usable baseline.
                        -- Capturing it produced the other half of the join ban: a Wails restart
                        -- while the player happened to be dead latched an empty set, and the real
                        -- loadout returning on respawn was then "unattributed".
                        if dead then baselineGateOpen = false end
                        local observedWeapons = {}
                        -- Both natives were resolved through a table lookup on every iteration of a
                        -- catalog that is well over a hundred entries, and native() adds its own
                        -- pcall on top. Resolve once for the pass instead. GetAmmoInClip is also
                        -- only consulted when HasPedGotWeapon already said no - the `or` below
                        -- always had that shape, the call was simply hoisted above it - so an owned
                        -- weapon no longer pays for both. Neither change alters which weapons are
                        -- reported as owned.
                        local hasPedGotWeaponFn = privatePinnedNative('HasPedGotWeapon')
                        local getAmmoInClipFn = privatePinnedNative('GetAmmoInClip')
                        -- Both adjudicating branches below break out of the catalog walk, so
                        -- observedWeapons is only a complete picture when the walk ran to the end.
                        -- Eviction reads it as "everything not in here is not owned", which is the
                        -- same mistake the ledger cross-check documents: acting on a partial set
                        -- removes live entries. It bit hardest where the break is not followed by a
                        -- kick - a report that is refused (bypass group, rate bucket, a ban already
                        -- in progress) still breaks, so a bypassed player carrying a blacklisted
                        -- weapon lost the rest of their baseline on every single scan.
                        local scanInterrupted = false
                        for index = 1, #state.weaponCatalog do
                            local candidate = state.weaponCatalog[index]
                            if candidate.hash ~= -1569615261 then
                                local ownsOk, ownsWeapon = Trusted.pcall(
                                    hasPedGotWeaponFn, ped, candidate.hash, false
                                )
                                ownsWeapon = ownsOk and (ownsWeapon == true or ownsWeapon == 1)
                                if not ownsWeapon then
                                    local clipOk, hasClip = Trusted.pcall(
                                        getAmmoInClipFn, ped, candidate.hash
                                    )
                                    ownsWeapon = clipOk and (hasClip == true or hasClip == 1)
                                end
                                if ownsWeapon then
                                    observedWeapons[candidate.normalized] = true
                                    -- Nothing can be adjudicated while a transition settles, and
                                    -- until now nothing was prevented either: a weapon spawned
                                    -- inside the window was freely usable for eight seconds and
                                    -- only then judged. Take its ammo for the duration instead.
                                    -- The case this is for is the death-armed window, the one an
                                    -- executor arms for free - what it spawns there cannot be
                                    -- fired before the window ends and the lane reports it.
                                    --
                                    -- The spared set is exactly the judging branch's: local
                                    -- baseline or installed attribution, nothing else. If those
                                    -- two ever diverge, this disarms weapons the lane would have
                                    -- accepted.
                                    if transitionSettling and enabled('AntiWeaponSpawner')
                                        and disarmedAmmo[candidate.normalized] == nil
                                    then
                                        local sparedLocally = allowedWeaponsAuthority(
                                            'contains', state, candidate.normalized
                                        )
                                        if not sparedLocally
                                            and not Trusted.IsInstalledWeaponAllowed(candidate.normalized)
                                        then
                                            local ammo = native(
                                                'GetAmmoInPedWeapon', -1, ped, candidate.hash
                                            )
                                            if Trusted.type(ammo) == 'number' and ammo > 0
                                                and setWeaponAmmo(ped, candidate.hash, 0)
                                            then
                                                disarmedAmmo[candidate.normalized] =
                                                    { hash = candidate.hash, ammo = ammo }
                                            end
                                        end
                                    end
                                    -- Blacklist policy is authoritative even on the first inventory
                                    -- pass. The previous nesting silently promoted a blacklisted
                                    -- weapon into the trusted baseline whenever it existed at join.
                                    local blacklistedWeapon = policyHashName(
                                        'BlackListedWeapons',
                                        candidate.hash
                                    )
                                    if enabled('WeaponBlacklist') and blacklistedWeapon then
                                        removeWeaponFromPed(ped, candidate.hash)
                                        report('WeaponBlacklist', 'Blacklisted weapon owned: ' .. blacklistedWeapon)
                                        scanInterrupted = true
                                        break
                                    elseif not inventoryBaselineReady
                                        or (transitionSettling and state.settleFromPedChange == true)
                                    then
                                        -- A weapon that first appears inside the window has to be
                                        -- attributed, not merely spared. Sparing only the report
                                        -- left the spawn loadout out of the baseline entirely, so
                                        -- the first scan after the window reported it as
                                        -- unattributed - the WEAPON_PISTOL join ban this window was
                                        -- added to prevent, moved eight seconds later.
                                        --
                                        -- The join needs no trigger check: the latch is still open
                                        -- there, and it stays open until the world has settled (see
                                        -- the deferred mark below). Only a window that reopens
                                        -- admission on an already-closed latch has to prove it was
                                        -- a ped replacement.
                                        local _, allowedStateIntact = allowedWeaponsAuthority(
                                            'allow', state, candidate.normalized, allowedWeaponsMutation
                                        )
                                        if allowedStateIntact ~= true and reportTamper then
                                            reportTamper('wails-private-state-leak', 'allowed-weapon-baseline')
                                        end
                                    elseif enabled('AntiWeaponSpawner') and not transitionSettling then
                                        local locallyAllowed, allowedStateIntact = allowedWeaponsAuthority(
                                            'contains', state, candidate.normalized
                                        )
                                        if allowedStateIntact ~= true and reportTamper then
                                            reportTamper('wails-private-state-leak', 'allowed-weapon-read')
                                        end
                                        local attributed = locallyAllowed
                                        if not attributed
                                            and Trusted.IsInstalledWeaponAllowed(candidate.normalized)
                                        then
                                            -- An attribution proves the ownership period it was
                                            -- issued in, but it evaporates for reasons that say
                                            -- nothing about the weapon: IsInstalledWeaponAllowed
                                            -- drops owners whose resource is no longer started, and
                                            -- that resource calling RemoveAllPedWeapons clears its
                                            -- whole set. Restarting an inventory script therefore
                                            -- turned every weapon it had handed out into a ban.
                                            -- Pin it into the local baseline, where the miss-streak
                                            -- eviction below is what expires it instead.
                                            local _, pinIntact = allowedWeaponsAuthority(
                                                'allow', state, candidate.normalized, allowedWeaponsMutation
                                            )
                                            if pinIntact ~= true and reportTamper then
                                                reportTamper(
                                                    'wails-private-state-leak', 'allowed-weapon-attribution-pin'
                                                )
                                            end
                                            attributed = true
                                        end
                                        local suspect = suspectAmmo[candidate.normalized]
                                        local strikeKey = 'weapon-unattributed:'
                                            .. Trusted.tostring(candidate.normalized)
                                        if attributed then
                                            if suspect ~= nil then
                                                -- Suspicion resolved, and in practice this is the
                                                -- common exit: the attribution round trip
                                                -- (client observation -> server -> push back) lands
                                                -- between the two scans. Give the ammo back.
                                                setWeaponAmmo(ped, suspect.hash, suspect.ammo)
                                                suspectAmmo[candidate.normalized] = nil
                                                resetStrike(strikeKey)
                                            end
                                        else
                                            -- One sample was never enough here, and removing the
                                            -- weapon on that sample is why: the evidence deleted
                                            -- itself, so a second look was impossible and the lane
                                            -- had no choice but to ban immediately. Take the ammo
                                            -- instead. The weapon stays observable and unusable,
                                            -- and the scan after this one decides.
                                            if suspect == nil then
                                                local ammo = native(
                                                    'GetAmmoInPedWeapon', -1, ped, candidate.hash
                                                )
                                                suspectAmmo[candidate.normalized] = {
                                                    hash = candidate.hash,
                                                    ammo = Trusted.type(ammo) == 'number'
                                                        and ammo > 0 and ammo or 0,
                                                }
                                                setWeaponAmmo(ped, candidate.hash, 0)
                                            end
                                            if confirm(
                                                'AntiWeaponSpawner',
                                                strikeKey,
                                                weaponBaselineLimits.confirmSamples,
                                                weaponBaselineLimits.confirmWindowMs,
                                                'Unattributed weapon appeared: ' .. candidate.name
                                            ) then
                                                removeWeaponFromPed(ped, candidate.hash)
                                                suspectAmmo[candidate.normalized] = nil
                                                scanInterrupted = true
                                                break
                                            end
                                        end
                                    end
                                end
                            end
                        end
                        -- A baseline/grant covers one continuous ownership period. Removing and
                        -- later reacquiring the weapon requires fresh attribution.
                        --
                        -- Collected first, then cleared in one batch. This called the authority once
                        -- per unowned catalog entry - well over a hundred times per scan, each
                        -- repeating the same capability, coroutine-context, container-type and
                        -- mirror-identity checks before it reached the key. The batch pays that half
                        -- once and still verifies every key individually, so no cell is checked less
                        -- often than before and a single tampered one still reports.
                        local unownedWeapons = {}
                        for index = 1, scanInterrupted and 0 or #state.weaponCatalog do
                            local normalized = state.weaponCatalog[index].normalized
                            if normalized ~= nil and observedWeapons[normalized] ~= true then
                                unownedWeapons[#unownedWeapons + 1] = normalized
                                -- A suspicion is about a weapon that is present. Once it is gone
                                -- the suspicion has to go with it, strike included, and this is
                                -- load-bearing rather than tidiness: a retained strike means the
                                -- weapon coming back legitimately would be adjudicated on its
                                -- FIRST sighting - reinstating exactly the single-sample ban the
                                -- confirmation above exists to remove, and doing it on the
                                -- drop-and-restore path that already produced false bans.
                                if suspectAmmo[normalized] ~= nil then
                                    suspectAmmo[normalized] = nil
                                    resetStrike('weapon-unattributed:' .. Trusted.tostring(normalized))
                                end
                            end
                        end
                        -- Eviction, not detection, is what produced the AntiWeaponSpawner false
                        -- ban. A weapon that is legitimately owned but momentarily unobserved (the
                        -- ped is being replaced, the player is dead, the loadout is mid-restore)
                        -- lost its baseline entry here, and the next scan saw the restored weapon
                        -- as newly appeared with no installer attribution to fall back on - the
                        -- attribution only exists if some instrumented resource called
                        -- GiveWeaponToPed on the client, which is not how a server-side or
                        -- pre-existing loadout arrives.
                        --
                        -- Two guards, both only on the removal path. Adding a weapon still enters
                        -- adjudication immediately, so this opens no window in which a spawned
                        -- weapon goes unnoticed: a cheater who drops and re-takes a weapon buys a
                        -- few extra scans of grace, which is worth trading for a class of ban on
                        -- honest players.
                        --
                        -- Two misses (~3s) was still inside the normal transient: weapon-asset
                        -- streaming, a holster or safe-zone script, and above all a downed-but-not-
                        -- dead revive state, which strips weapons while IsPedDeadOrDying stays
                        -- false so the `not dead` guard below never engages.
                        local missStreak = state.weaponMissStreak
                        if Trusted.type(missStreak) ~= 'table' then
                            missStreak = {}
                            state.weaponMissStreak = missStreak
                        end
                        for index = 1, #state.weaponCatalog do
                            local normalized = state.weaponCatalog[index].normalized
                            if normalized ~= nil and observedWeapons[normalized] == true then
                                missStreak[normalized] = nil
                            end
                        end
                        local evictableWeapons = {}
                        if not transitionSettling and not dead then
                            for index = 1, #unownedWeapons do
                                local normalized = unownedWeapons[index]
                                local misses = (missStreak[normalized] or 0) + 1
                                missStreak[normalized] = misses
                                -- A genuine removal stays absent, so it still loses attribution a
                                -- few scans later. A short run of missed observations does not.
                                if misses >= weaponBaselineLimits.evictionMisses then
                                    evictableWeapons[#evictableWeapons + 1] = normalized
                                end
                            end
                        end
                        if #evictableWeapons > 0 then
                            local _, allowedStateIntact = allowedWeaponsBatch(
                                'remove', state, evictableWeapons, allowedWeaponsMutation
                            )
                            if allowedStateIntact ~= true and reportTamper then
                                reportTamper('wails-private-state-leak', 'allowed-weapon-remove')
                            end
                        end
                        -- Closing the latch mid-transition is what made the join ban possible: the
                        -- first scan runs behind the loading screen with an empty inventory, so the
                        -- baseline it captured was empty and everything the framework handed over a
                        -- moment later was already too late. A settled world is now the first of
                        -- two conditions; baselineGateOpen above is the second, because "settled"
                        -- is inferred from client-visible transients and says nothing about whether
                        -- the framework has finished handing over the loadout.
                        --
                        -- Residual, unchanged in kind: an executor that keeps re-arming the window
                        -- (a screen fade costs one native call) keeps the latch open and therefore
                        -- keeps admitting. It could equally re-arm the window every eight seconds
                        -- under the old rule, so waiting on the server's admission confirmation
                        -- widens the first window without adding a way to hold it open forever -
                        -- that is what weaponBaselineLimits.deadlineMs caps.
                        if not transitionSettling then
                            -- Give back what the settle window took. Unconditional on purpose, and
                            -- deliberately separate from suspectAmmo: this container is emptied on
                            -- a timer (the window ended), the suspicion container is emptied on an
                            -- outcome (attributed, gone, or adjudicated). Sharing one container
                            -- would make the settle timer silently re-arm a suspect weapon.
                            for _, entry in Trusted.pairs(disarmedAmmo) do
                                if Trusted.type(entry) == 'table' then
                                    setWeaponAmmo(ped, entry.hash, entry.ammo)
                                end
                            end
                            disarmedAmmo = {}
                            state.disarmedWeaponAmmo = disarmedAmmo
                            -- An interrupted walk never reached the rest of the catalog, so latching
                            -- here would freeze a baseline containing only the entries before the
                            -- break and every weapon after it would read as newly appeared on the
                            -- next complete scan. The latch is one-shot, so this has to be right the
                            -- first time; waiting for a complete walk costs at most one scan.
                            if baselineGateOpen and not scanInterrupted then
                                local baselineMarked, baselineMarkIntact =
                                    weaponInventoryBaselineLatch('mark', state)
                                if (baselineMarked ~= true or baselineMarkIntact ~= true) and reportTamper then
                                    reportTamper('wails-private-state-leak', 'weapon-inventory-baseline-mark')
                                end
                            end
                        end
                    elseif not (enabled('AntiWeaponSpawner') or enabled('WeaponBlacklist')) then
                        state.weaponInventoryNextCheckAt = 0
                        state.weaponCatalog = nil
                    end

                    local selectedWeapon = native('GetSelectedPedWeapon', 0, ped)
                    local holding, weapon = false, selectedWeapon
                    local weaponCallOk, weaponHolding, currentWeapon =
                        Trusted.pcall(privatePinnedNative('GetCurrentPedWeapon'), ped, true)
                    if weaponCallOk then
                        holding = weaponHolding == true or weaponHolding == 1
                        weapon = currentWeapon or weapon
                    end
                    if enabled('AntiWeaponSpawner') and weaponCallOk then
                        local armed = native('IsPedArmed', false, ped, 7)
                        local bestWeapon = native('GetBestPedWeapon', 0, ped, false)
                        local ownershipReason
                        local currentWeaponValid = Trusted.type(currentWeapon) == 'number'
                            and currentWeapon >= -2147483648 and currentWeapon <= 4294967295
                            and currentWeapon == Trusted.math.floor(currentWeapon)
                            and currentWeapon ~= 0 and currentWeapon ~= -1569615261
                            and currentWeapon ~= 2725352035
                        local ownsCurrentWeapon
                        if holding and currentWeaponValid then
                            ownsCurrentWeapon = native('HasPedGotWeapon', nil, ped, currentWeapon, false)
                        end
                        local currentWeaponUnowned = ownsCurrentWeapon == false or ownsCurrentWeapon == 0
                        local validHoldingType = Trusted.type(weaponHolding) == 'boolean'
                            or Trusted.type(weaponHolding) == 'number'
                                and (weaponHolding == 0 or weaponHolding == 1)
                        if not validHoldingType then
                            report('AntiWeaponSpawner', 'Weapon state contradiction #7: invalid holding result')
                        elseif holding and weapon == -1569615261 then
                            report('AntiWeaponSpawner', 'Weapon state contradiction #1: held weapon resolved as unarmed')
                        elseif holding and currentWeaponUnowned
                            and not dead and not inVehicle
                            and native('IsPlayerFreeForAmbientTask', false, playerId) and armed
                        then
                            ownershipReason = 'Weapon state contradiction #2: held weapon is not owned'
                        elseif not holding and weapon == -1569615261 and armed then
                            report('AntiWeaponSpawner', 'Weapon state contradiction #3: armed state without held weapon')
                        elseif holding and selectedWeapon == -1569615261 and weapon ~= 0
                            and weapon ~= selectedWeapon
                            and currentWeaponUnowned
                        then
                            ownershipReason = 'Weapon state contradiction #8: hidden unowned current weapon'
                        elseif not holding and weapon == 0 and selectedWeapon ~= weapon
                            and bestWeapon ~= weapon and selectedWeapon == -1569615261
                        then
                            report('AntiWeaponSpawner', 'Weapon state contradiction #4: weapon selector mismatch')
                        elseif not holding and weapon == -1569615261
                            and native('GetWeaponObjectFromPed', 0, ped, false) > 0
                        then
                            confirm(
                                'AntiWeaponSpawner', 'weapon-spoof-object', 2, 10000,
                                'Weapon state contradiction #5: weapon object remained while unarmed'
                            )
                        end
                        if ownershipReason and previousPed == ped
                            and native('PlayerPedId', 0) == ped
                            and native('DoesEntityExist', false, ped) == true
                            and Trusted.type(selectedWeapon) == 'number'
                            and selectedWeapon >= -2147483648 and selectedWeapon <= 4294967295
                            and selectedWeapon == Trusted.math.floor(selectedWeapon) and selectedWeapon ~= 0
                        then
                            -- One inconsistent equip sample is not proof; keep the context private
                            -- and require the same state on the next regular worker tick.
                            nextWeaponOwnershipContext = Trusted.tostring(ped) .. ':'
                                .. Trusted.tostring(normalizedWeaponHash(currentWeapon)) .. ':'
                                .. Trusted.tostring(normalizedWeaponHash(selectedWeapon)) .. ':'
                                .. Trusted.tostring(detectionConfigRevision) .. ':' .. ownershipReason
                            if weaponOwnershipContext ~= nextWeaponOwnershipContext then
                                resetStrike('weapon-state-ownership')
                            end
                            confirm('AntiWeaponSpawner', 'weapon-state-ownership', 2, 10000, ownershipReason)
                        end
                    end
                    if holding and weapon ~= 0 and weapon ~= -1569615261 then
                        local blacklistedWeapon = policyHashName('BlackListedWeapons', weapon)
                        if enabled('WeaponBlacklist') and blacklistedWeapon then
                            report('WeaponBlacklist', 'Blacklisted weapon equipped: ' .. blacklistedWeapon)
                        end

                        local damageType = native('GetWeaponDamageType', 0, weapon)
                        if state.weaponAmmoNextCheckAt == 0
                            or (detectionNow - state.weaponAmmoNextCheckAt) % 4294967296 < 2147483648
                        then
                            state.weaponAmmoNextCheckAt = (detectionNow + 5000) % 4294967296
                            local weaponGroup = native('GetWeapontypeGroup', 0, weapon)
                            local unexpectedExplosive = (damageType == 5 or damageType == 6 or damageType == 13)
                                and not native('IsPedArmed', false, ped, 2)
                                and weaponGroup ~= native('GetHashKey', 0, 'GROUP_HEAVY')
                            local unexpectedStun = damageType == 4 and weaponGroup ~= 690389602
                            if enabled('ExplosiveBullets') and not hasGrant('weapon')
                                and (unexpectedExplosive or unexpectedStun)
                            then
                                report('ExplosiveBullets',
                                    (unexpectedStun and 'Unexpected stunning bullet damage type: '
                                        or 'Unexpected explosive bullet damage type: ') .. Trusted.tostring(weapon))
                            end

                            if enabled('AntiNoRecoil') and not hasGrant('weapon') and damageType == 3
                                and native('GetWeaponRecoilShakeAmplitude', 1.0, weapon) <= 0.0
                            then
                                report('AntiNoRecoil', 'Weapon recoil amplitude was zero: ' .. Trusted.tostring(weapon))
                            end

                            if enabled('AntiAmmoCheating') and not hasGrant('weapon') and damageType == 3 then
                                local ammo = native('GetAmmoInPedWeapon', 0, ped, weapon)
                                local clipCallOk, hasClip, clip =
                                    Trusted.pcall(privatePinnedNative('GetAmmoInClip'), ped, weapon)
                                local maxCallOk, hasMaximum, maxAmmo =
                                    Trusted.pcall(privatePinnedNative('GetMaxAmmo'), ped, weapon)
                                if maxCallOk and (hasMaximum == true or hasMaximum == 1)
                                    and Trusted.type(maxAmmo) == 'number' and maxAmmo >= 0
                                    and (ammo > maxAmmo
                                        or (clipCallOk and (hasClip == true or hasClip == 1)
                                            and Trusted.type(clip) == 'number' and clip > maxAmmo))
                                then
                                    report('AntiAmmoCheating', Trusted.string.format(
                                        'Weapon ammo exceeded maximum (%d/%d)', ammo, maxAmmo
                                    ))
                                end
                            end
                        elseif not (enabled('ExplosiveBullets') or enabled('AntiNoRecoil')
                            or enabled('AntiAmmoCheating'))
                        then
                            state.weaponAmmoNextCheckAt = 0
                        end

                    end

                    if (enabled('AntiWeaponDamagesModifier') or enabled('AntiWeaponComponentModifier'))
                        and (state.weaponDamageNextCheckAt == 0
                            or (detectionNow - state.weaponDamageNextCheckAt) % 4294967296 < 2147483648)
                    then
                        state.weaponDamageNextCheckAt = (detectionNow + 10000) % 4294967296
                        if enabled('AntiWeaponComponentModifier') then
                            if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin('legacy:weaponComponents') end -- DEBUG-PROFILERSCOPE
                            -- 64 component names, each hashed from a constant string on every pass
                            -- and each resolving GetWeaponComponentHudStats through a fresh table
                            -- lookup. Cached the same way the pickup hashes above already are; the
                            -- damage gate is read once instead of once per component.
                            if Trusted.type(state.weaponComponentHashes) ~= 'table' then
                                state.weaponComponentHashes = {}
                                for componentIndex = 1, #suite.weaponComponentNames do
                                    state.weaponComponentHashes[componentIndex] = native(
                                        'GetHashKey', 0, suite.weaponComponentNames[componentIndex]
                                    )
                                end
                            end
                            local componentHudStatsFn = privatePinnedNative('GetWeaponComponentHudStats')
                            local componentDamageEnabled = enabled('AntiWeaponDamagesModifier')
                            for componentIndex = 1, #suite.weaponComponentNames do
                                local componentName = suite.weaponComponentNames[componentIndex]
                                local componentHash = state.weaponComponentHashes[componentIndex]
                                local statsOk, componentExists = Trusted.pcall(
                                    componentHudStatsFn,
                                    componentHash
                                )
                                if statsOk and (componentExists == true or componentExists == 1) then
                                    local damageModifier = native('GetWeaponComponentDamageModifier', 1.0, componentHash)
                                    local accuracyModifier = native('GetWeaponComponentAccuracyModifier', 1.0, componentHash)
                                    local rangeDamageModifier = native(
                                        'GetWeaponComponentRangeDamageModifier',
                                        1.0,
                                        componentHash
                                    )
                                    local rangeModifier = native('GetWeaponComponentRangeModifier', 1.0, componentHash)
                                    if componentDamageEnabled and damageModifier > 1.1 then
                                        report('AntiWeaponDamagesModifier', Trusted.string.format(
                                            'Weapon component %s damage modifier %.2f exceeded 1.10',
                                            componentName,
                                            damageModifier
                                        ))
                                        break
                                    elseif accuracyModifier > 1.2 or rangeDamageModifier > 1.0
                                        or rangeModifier > 1.0
                                    then
                                        report('AntiWeaponComponentModifier', Trusted.string.format(
                                            'Weapon component %s modifiers accuracy=%.2f rangeDamage=%.2f range=%.2f',
                                            componentName,
                                            accuracyModifier,
                                            rangeDamageModifier,
                                            rangeModifier
                                        ))
                                        break
                                    end
                                end
                            end
                            if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end -- DEBUG-PROFILERSCOPE (legacy:weaponComponents)
                        end

                        if enabled('AntiWeaponDamagesModifier') and holding
                            and weapon ~= 0 and weapon ~= -1569615261
                        then
                            if Trusted.type(state.weaponCatalog) ~= 'table' then
                                state.weaponCatalog = buildWeaponCatalog()
                            end
                            local expectedDamage = nil
                            for index = 1, #state.weaponCatalog do
                                local candidate = state.weaponCatalog[index]
                                if candidate.hash == weapon or candidate.normalized == normalizedWeaponHash(weapon) then
                                    expectedDamage = candidate.defaultDamage
                                    break
                                end
                            end
                            local damage = native('GetWeaponDamage', nil, weapon, false)
                            if Trusted.type(damage) == 'number' and Trusted.type(expectedDamage) == 'number'
                                and expectedDamage > 0 and Trusted.math.floor(damage) > expectedDamage + 1
                            then
                                report('AntiWeaponDamagesModifier', Trusted.string.format(
                                    'Weapon damage %.2f exceeded fixed default %.2f for %s',
                                    damage,
                                    expectedDamage,
                                    Trusted.tostring(weapon)
                                ))
                            elseif native('GetWeaponDamageModifier', 1.0, weapon) > 1.1 then
                                report('AntiWeaponDamagesModifier', 'Weapon damage multiplier exceeded 1.10')
                            elseif native('GetPlayerWeaponDamageModifier', 1.0, playerId) > 1.0 then
                                report('AntiWeaponDamagesModifier', 'Player weapon damage multiplier exceeded 1.00')
                            elseif native('GetPlayerWeaponDefenseModifier', 1.0, playerId) > 1.0 then
                                report('AntiWeaponDamagesModifier', 'Player weapon defense multiplier exceeded 1.00')
                            elseif native('GetPlayerWeaponDefenseModifier_2', 1.0, playerId) > 1.0 then
                                report('AntiWeaponDamagesModifier', 'Player weapon defense multiplier 2 exceeded 1.00')
                            elseif native('GetPlayerMeleeWeaponDefenseModifier', 1.0, playerId) > 1.0 then
                                report('AntiWeaponDamagesModifier', 'Player melee defense multiplier exceeded 1.00')
                            elseif native('GetPlayerMeleeWeaponDamageModifier', 1.0, playerId) > 1.0 then
                                report('AntiWeaponDamagesModifier', 'Player melee damage multiplier exceeded 1.00')
                            elseif Trusted.type(damage) == 'number' and damage > 0 and expectedDamage == nil then
                                local baseline = state.weaponDamage[weapon]
                                if baseline and damage > baseline * 1.5 + 1.0 then
                                    confirm(
                                        'AntiWeaponDamagesModifier', 'weapon-damage:' .. Trusted.tostring(weapon),
                                        3, 30000, Trusted.string.format(
                                            'Addon weapon damage repeatedly changed from %.2f to %.2f',
                                            baseline,
                                            damage
                                        )
                                    )
                                elseif not baseline then
                                    state.weaponDamage[weapon] = damage
                                end
                            end
                        end
                    elseif not (enabled('AntiWeaponDamagesModifier') or enabled('AntiWeaponComponentModifier')) then
                        state.weaponDamageNextCheckAt = 0
                    end

                    if enabled('AntiHitboxModifier') and native('HasModelLoaded', false, 1885233650) then
                        local dimensionsOk, minimum, maximum =
                            Trusted.pcall(privatePinnedNative('GetModelDimensions'), 1885233650)
                        if dimensionsOk and minimum and maximum then
                            local minimumX, minimumY, minimumZ = minimum.x, minimum.y, minimum.z
                            local maximumX, maximumY, maximumZ = maximum.x, maximum.y, maximum.z
                            local dimensionsAreFinite = Trusted.type(minimumX) == 'number'
                                and Trusted.type(minimumY) == 'number'
                                and Trusted.type(minimumZ) == 'number'
                                and Trusted.type(maximumX) == 'number'
                                and Trusted.type(maximumY) == 'number'
                                and Trusted.type(maximumZ) == 'number'
                                and minimumX == minimumX and minimumY == minimumY and minimumZ == minimumZ
                                and maximumX == maximumX and maximumY == maximumY and maximumZ == maximumZ
                                and Trusted.math.abs(minimumX) < Trusted.math.huge
                                and Trusted.math.abs(minimumY) < Trusted.math.huge
                                and Trusted.math.abs(minimumZ) < Trusted.math.huge
                                and Trusted.math.abs(maximumX) < Trusted.math.huge
                                and Trusted.math.abs(maximumY) < Trusted.math.huge
                                and Trusted.math.abs(maximumZ) < Trusted.math.huge
                            if dimensionsAreFinite then
                                local minimumDx = minimumX - -0.6095175
                                local minimumDy = minimumY - -0.25
                                local minimumDz = minimumZ - -1.3
                                local maximumDx = maximumX - 0.6099811
                                local maximumDy = maximumY - 0.25
                                local maximumDz = maximumZ - 0.945
                                local minOffset = Trusted.math.sqrt(
                                    minimumDx * minimumDx + minimumDy * minimumDy + minimumDz * minimumDz
                                )
                                local maxOffset = Trusted.math.sqrt(
                                    maximumDx * maximumDx + maximumDy * maximumDy + maximumDz * maximumDz
                                )
                                if minOffset > 0.01 or maxOffset > 0.01 then
                                confirm(
                                    'AntiHitboxModifier', 'hitbox', 3, 6000,
                                    Trusted.string.format(
                                        'Freemode hitbox stayed changed (%.4f/%.4f)',
                                        minOffset, maxOffset
                                    )
                                )
                                end
                            end
                        end
                    elseif enabled('AntiHitboxModifier') then
                        native('RequestModel', nil, 1885233650)
                    end

                    if enabled('AntiSoloSession') then
                        local sample = soloSessionContext
                        local now = native('GetGameTimer', nil)
                        if Trusted.type(now) == 'number' and now == now and Trusted.math.abs(now) < Trusted.math.huge then
                            if not sample or sample.ped ~= ped or sample.revision ~= detectionConfigRevision then
                                sample = { ped = ped, revision = detectionConfigRevision,
                                    lastCheck = (now - 5000) % 4294967296, wasDetected = false }
                            end
                            if (now - sample.lastCheck) % 4294967296 >= 5000 then
                                sample.lastCheck = now
                                local detected = native('NetworkIsInTutorialSession', nil)
                                if detected == false or detected == 0 then
                                    sample.wasDetected = false
                                elseif (detected == true or detected == 1) and not sample.wasDetected then
                                    sample.wasDetected = report('AntiSoloSession', 'Tutorial session detected')
                                end
                            end
                            nextSoloSessionContext = sample
                        end
                    end

                    do
                        local vehicleDetectionEnabled = enabled('AntiVehicleModifications')
                        local native, report = native, report
                        local vehicleTrace
                        if nativeWatchExpectedEnabled then
                            local previous = vehicleModificationContext
                            vehicleTrace = { Trusted.string.format(
                                'enabled=%s inVehicle=%s vehicle=%s ped=%s revision=%s previous=%s/%s/%s boost=%s',
                                Trusted.tostring(vehicleDetectionEnabled), Trusted.tostring(inVehicle),
                                Trusted.tostring(vehicle), Trusted.tostring(ped), Trusted.tostring(detectionConfigRevision),
                                Trusted.tostring(previous and previous.lastVehicle),
                                Trusted.tostring(previous and previous.lastSpeed),
                                Trusted.tostring(previous and previous.lastTime),
                                Trusted.tostring(previous and previous.boostVehicle)
                            ) }
                            local function traceValue(name, status, value)
                                local kind = Trusted.type(value)
                                local detail = status
                                if status == 'ok' then
                                    detail = kind
                                    if kind == 'boolean' or kind == 'number' then
                                        detail = detail .. ':' .. Trusted.tostring(value)
                                    end
                                end
                                vehicleTrace[#vehicleTrace + 1] = name .. '=' .. detail
                            end
                            native = function(name, fallback, ...)
                                local fn = protectedDynamicFunctions[name]
                                if Trusted.type(fn) ~= 'function' then
                                    Trusted.pcall(traceValue, name, 'missing')
                                    return fallback
                                end
                                local ok, value = Trusted.pcall(fn, ...)
                                Trusted.pcall(traceValue, name, ok and 'ok' or 'error', value)
                                if not ok then return fallback end
                                return value
                            end
                            local reportTarget = report
                            report = function(name, reason)
                                local accepted = reportTarget(name, reason)
                                Trusted.pcall(traceValue, 'report', 'ok', accepted)
                                return accepted
                            end
                        end

                        if vehicleDetectionEnabled and vehicle ~= 0 then
                            local sample = vehicleModificationContext
                            if not sample or sample.ped ~= ped or sample.revision ~= detectionConfigRevision then
                                sample = { ped = ped, revision = detectionConfigRevision,
                                    lastVehicle = 0, lastSpeed = 0.0, lastTime = 0, boostVehicle = 0 }
                            end
                            if vehicle ~= sample.boostVehicle then sample.boostVehicle = 0 end
                            local boostActive = native('IsVehicleRocketBoostActive', nil, vehicle)
                            local model = native('GetEntityModel', 0, vehicle)
                            local pitch = native('GetEntityPitch', nil, vehicle)
                            if boostActive then
                                sample.boostVehicle = vehicle
                                sample.lastVehicle = 0
                            elseif boostActive == false
                                and native('GetPedInVehicleSeat', 0, vehicle, -1) == ped
                                and native('IsEntityDead', true, ped) == false
                                and (native('IsThisModelACar', false, model)
                                    or native('IsThisModelABike', false, model))
                                and native('IsVehicleOnAllWheels', false, vehicle)
                                and native('HasEntityCollidedWithAnything', true, vehicle) == false
                                and Trusted.type(pitch) == 'number' and Trusted.math.abs(pitch) < 5.0
                            then
                                local currentSpeed = native('GetEntitySpeed', nil, vehicle)
                                local maxSpeed = native('GetVehicleModelEstimatedMaxSpeed', nil, model)
                                local now = native('GetGameTimer', nil)
                                if Trusted.type(currentSpeed) == 'number' and currentSpeed == currentSpeed
                                    and currentSpeed >= 0.0 and currentSpeed < Trusted.math.huge
                                    and Trusted.type(maxSpeed) == 'number' and maxSpeed == maxSpeed
                                    and Trusted.math.abs(maxSpeed) < Trusted.math.huge
                                    and Trusted.type(now) == 'number' and now == now
                                    and Trusted.math.abs(now) < Trusted.math.huge
                                then
                                    local elapsed = ((now - sample.lastTime) % 4294967296) / 1000.0
                                    local tolerance = trustedSessionState.legacyDetectionPolicy.VehicleSpeedToleranceKmh
                                    local speedLimit = tolerance and tolerance >= 0
                                        and (maxSpeed + tolerance / 3.6) or (maxSpeed * 1.5)
                                    if maxSpeed > 0.0 and currentSpeed <= speedLimit then
                                        sample.boostVehicle = 0
                                    end
                                    if vehicle == sample.lastVehicle and elapsed > 0.0 and elapsed < 2.0 then
                                        local acceleration = (currentSpeed - sample.lastSpeed) / elapsed
                                        local tooFast = sample.boostVehicle ~= vehicle
                                            and maxSpeed > 0.0 and currentSpeed > speedLimit
                                        local tooQuick = acceleration > 15.0
                                        if tooFast or tooQuick then
                                            report('AntiVehicleModifications', Trusted.string.format(
                                                'Vehicle modification: %s (%.1f km/h, model max %.1f km/h, %.2f m/s2)',
                                                tooFast and 'Top Speed' or 'Acceleration',
                                                currentSpeed * 3.6, maxSpeed * 3.6, acceleration
                                            ))
                                        end
                                    end
                                    sample.lastVehicle, sample.lastSpeed, sample.lastTime = vehicle, currentSpeed, now
                                else
                                    sample.lastVehicle = 0
                                end
                            else
                                sample.lastVehicle = 0
                            end
                            nextVehicleModificationContext = sample
                        end
                        if vehicleTrace then
                            Trusted.pcall(function()
                                local message = Trusted.table.concat(vehicleTrace, ' ')
                                for offset = 1, Trusted.math.min(#message, 960), 480 do
                                    queueLiveStateDevLog('dev', 'vehicle-probe ' .. Trusted.string.sub(message, offset, offset + 479))
                                end
                            end)
                        end
                    end

                    if inVehicle then
                        local vehicle = native('GetVehiclePedIsIn', 0, ped, false)
                        local vehicleCoords = vehicle ~= 0 and native('GetEntityCoords', nil, vehicle) or nil
                        local previousVehicle = state.lastVehicle
                        if enabled('AntiTeleportInVehicle') and vehicle == previousVehicle
                            and vehicleCoords and state.lastVehicleCoords
                            and #(vehicleCoords - state.lastVehicleCoords) > 400.0
                        then
                            confirm(
                                'AntiTeleportInVehicle', 'vehicle-teleport', 2, 8000,
                                Trusted.string.format(
                                    'Vehicle repeatedly displaced %.1fm in one second',
                                    #(vehicleCoords - state.lastVehicleCoords)
                                ), 'movement'
                            )
                        end
                        -- New vehicle detections share this sampler instead of each spawning their
                        -- own thread: the obfuscated client is thread-cost sensitive, and vehicle,
                        -- vehicleCoords and previousVehicle are already resolved here.
                        if vehicle == previousVehicle then
                            do
                                local driver = native('GetPedInVehicleSeat', 0, vehicle, -1) == ped
                                local engineHealth = native('GetVehicleEngineHealth', -1.0, vehicle)

                                if enabled('AntiVehicleRepair') and driver and not hasGrant('vehicle')
                                    and Trusted.type(engineHealth) == 'number'
                                    and Trusted.type(state.lastVehicleEngineHealth) == 'number'
                                    and engineHealth - state.lastVehicleEngineHealth >= 150.0
                                then
                                    confirm(
                                        'AntiVehicleRepair', 'vehicle-repair', 2, 8000,
                                        Trusted.string.format(
                                            'Occupied vehicle engine health rose by %.1f without an instrumented repair',
                                            engineHealth - state.lastVehicleEngineHealth
                                        ), 'vehicle'
                                    )
                                end

                                -- Passive only. The predecessor probe wrote SetVehicleEngineHealth
                                -- twice a second to see whether the write stuck; that races every
                                -- legitimate damage script, replicates to other players, and never
                                -- restores the true value. Read the damage flag instead, and let the
                                -- server confirm it over OneSync before this can ever ban.
                                if enabled('AntiVehicleGodmode') and driver
                                    and not hasGrant('vehicle') and not hasGrant('protection')
                                    and native('GetEntityCanBeDamaged', true, vehicle) == false
                                then
                                    confirm(
                                        'AntiVehicleGodmode', 'vehicle-godmode', 3, 10000,
                                        'Occupied vehicle was repeatedly flagged as undamageable', 'vehicle'
                                    )
                                end

                                if enabled('AntiVehicleFuel') and driver and not hasGrant('vehicle') then
                                    local fuel = native('GetVehicleFuelLevel', -1.0, vehicle)
                                    -- Servers running a statebag fuel script never write this native
                                    -- at all, in which case it reads 0 and the branch is inert.
                                    if Trusted.type(fuel) == 'number' and fuel > 150.0 then
                                        confirm(
                                            'AntiVehicleFuel', 'vehicle-fuel', 2, 8000,
                                            Trusted.string.format('Occupied vehicle fuel level was %.1f', fuel),
                                            'vehicle'
                                        )
                                    end
                                end

                                if enabled('AntiVehicleParachute') and driver and not hasGrant('vehicle')
                                    and native('IsVehicleParachuteActive', false, vehicle) == true
                                    -- The Ruiner 2000 ships with a deployable parachute, so an
                                    -- active one is not evidence there. This exemption is stock
                                    -- knowledge and deliberately narrow: a server running addon
                                    -- vehicles that carry the parachute flag has to extend it, or
                                    -- their drivers collect strikes for using the car as intended.
                                    and native('GetEntityModel', 0, vehicle) ~= native('GetHashKey', 0, 'ruiner2')
                                then
                                    confirm(
                                        'AntiVehicleParachute', 'vehicle-parachute', 2, 10000,
                                        'Occupied vehicle repeatedly had an active parachute', 'vehicle'
                                    )
                                end

                                if enabled('AntiBulletproofTires') and driver and not hasGrant('vehicle') then
                                    local class = native('GetVehicleClass', -1, vehicle)
                                    -- Classes whose wheels legitimately do not burst, or have none.
                                    -- The predecessor returned out of its while loop for these,
                                    -- which terminated the whole detection thread for the session.
                                    if class ~= 10 and class ~= 11 and class ~= 13 and class ~= 14
                                        and class ~= 15 and class ~= 16 and class ~= 19 and class ~= 21
                                        and native('GetVehicleTyresCanBurst', true, vehicle) == false
                                    then
                                        confirm(
                                            'AntiBulletproofTires', 'vehicle-tyres', 3, 30000,
                                            Trusted.string.format(
                                                'Occupied vehicle tyres stayed unburstable (class %d)', class
                                            ), 'vehicle'
                                        )
                                    end
                                end

                                if enabled('AntiRainbowVehicle') and not hasGrant('vehicle')
                                    and not hasGrant('appearance')
                                then
                                    local colourOk, red, green, blue = Trusted.pcall(
                                        privatePinnedNative('GetVehicleCustomPrimaryColour'), vehicle
                                    )
                                    if colourOk and Trusted.type(red) == 'number'
                                        and Trusted.type(green) == 'number' and Trusted.type(blue) == 'number'
                                    then
                                        -- Count transitions rather than compare three fixed samples:
                                        -- a cycle that repeats one channel between two samples
                                        -- defeats the latter, and a vehicle without a custom colour
                                        -- reads a constant 0,0,0 and therefore never counts at all.
                                        local packed = red * 65536 + green * 256 + blue
                                        if (detectionNow - state.vehicleColourWindowAt) % 4294967296 > 10000 then
                                            state.vehicleColourWindowAt = detectionNow
                                            state.vehicleColourChanges = 0
                                        end
                                        if state.lastVehicleColour and packed ~= state.lastVehicleColour then
                                            state.vehicleColourChanges = state.vehicleColourChanges + 1
                                            if state.vehicleColourChanges >= 5 then
                                                state.vehicleColourChanges = 0
                                                report('AntiRainbowVehicle',
                                                    'Occupied vehicle custom colour changed five times within 10s')
                                            end
                                        end
                                        state.lastVehicleColour = packed
                                    end
                                end

                                state.lastVehicleEngineHealth =
                                    Trusted.type(engineHealth) == 'number' and engineHealth or nil
                            end
                        else
                            state.lastVehicleEngineHealth = nil
                            state.lastVehicleColour = nil
                            state.vehicleColourChanges = 0
                            state.vehicleColourWindowAt = detectionNow
                        end

                        if enabled('AntiVehiclePlateChanger') then
                            local plate = native('GetVehicleNumberPlateText', nil, vehicle)
                            if vehicle == previousVehicle and state.lastVehiclePlate
                                and plate and plate ~= state.lastVehiclePlate
                            then
                                report('AntiVehiclePlateChanger', Trusted.string.format(
                                    'Occupied vehicle plate changed from %s to %s',
                                    Trusted.tostring(state.lastVehiclePlate),
                                    Trusted.tostring(plate)
                                ))
                            end
                            state.lastVehiclePlate = plate
                        end
                        state.lastVehicle = vehicle
                        state.lastVehicleCoords = vehicleCoords

                        if enabled('AntiAttachVehicles') and native('GetEntityAttachedTo', 0, vehicle) ~= 0 then
                            confirm(
                                'AntiAttachVehicles', 'attached-vehicle', 3, 6000,
                                'Occupied vehicle stayed attached to another entity', 'entity'
                            )
                        end
                    else
                        state.lastVehicle = 0
                        state.lastVehicleCoords = nil
                        state.lastVehiclePlate = nil
                    end

                    if enabled('Magneto') or enabled('AntiAttachVehicles')
                        or enabled('AntiSpawnIsolatedVehicles')
                    then
                        local vehicles = native('GetGamePool', {}, 'CVehicle')
                        if Trusted.type(vehicles) == 'table' then
                            local currentVehicles = {}
                            for _, vehicle in Trusted.ipairs(vehicles) do
                                currentVehicles[vehicle] = true
                                if enabled('Magneto') and native('GetEntityAttachedTo', 0, vehicle) == ped then
                                    confirm(
                                        'Magneto', 'magneto', 3, 6000,
                                        'Vehicles stayed attached to the local player ped', 'entity'
                                    )
                                end
                                local owner = native('NetworkGetEntityOwner', -1, vehicle)
                                local populationType = 0
                                if enabled('AntiAttachVehicles') or enabled('AntiSpawnIsolatedVehicles') then
                                    populationType = native('GetEntityPopulationType', 0, vehicle)
                                end
                                local isPlayerOrScriptVehicle = populationType == 6 or populationType == 7
                                local previouslyOwned = native('IsVehiclePreviouslyOwnedByPlayer', true, vehicle)
                                if isPlayerOrScriptVehicle and owner == playerId and not previouslyOwned then
                                    if enabled('AntiAttachVehicles') then
                                        state.ownedVehicles[vehicle] = detectionNow
                                    end
                                end
                                local firstObservedVehicle = state.vehiclePoolBaselineReady
                                    and state.knownVehicles[vehicle] ~= true
                                if enabled('AntiSpawnIsolatedVehicles') and firstObservedVehicle
                                    and owner == playerId
                                then
                                    local script = native('GetEntityScript', nil, vehicle)
                                    if (populationType == 6 or populationType == 7)
                                        and Trusted.type(script) == 'string' and script ~= '' and script ~= 'startup'
                                    then
                                        local resourceKnown = trustedSessionState.resourceCatalogReady
                                            and trustedSessionState.expectedResources[script] == true
                                            or not trustedSessionState.resourceCatalogReady
                                                and state.knownResources[script] == true
                                        if script == '_cfx_internal' or not resourceKnown
                                            or native('GetResourceState', 'missing', script) == 'missing'
                                        then
                                            local model = native('GetEntityModel', 0, vehicle)
                                            -- Client-side entity observations are deliberately not
                                            -- authorization (the compatibility consumer always
                                            -- returns false). A mutable per-handle allowlist made
                                            -- this branch bypassable with one raw table write.
                                            -- A client-side grant is never enforcement authority: the
                                            -- report is still sent and only the server may suppress it.
                                            -- It may, however, prevent destructive cleanup during the
                                            -- exact txAdmin server-setter/model window. Evaluating only
                                            -- the first pool observation keeps a short authorization from
                                            -- expiring underneath a legitimate persistent vehicle.
                                            local preserveAuthorizedVehicle = Trusted.HasActionGrant(
                                                'entity',
                                                'CreateVehicleServerSetter',
                                                model
                                            )
                                            if not preserveAuthorizedVehicle then deleteVehicle(vehicle) end
                                            report('AntiSpawnIsolatedVehicles', Trusted.string.format(
                                                'Locally-owned isolated vehicle model=%s script=%s',
                                                Trusted.tostring(model),
                                                script
                                            ))
                                        end
                                    elseif populationType == 6 or populationType == 7 then
                                        -- Two blind spots the branch above has by construction.
                                        -- Both only observe: neither has ever run, and unlike an
                                        -- unknown script name they have a legitimate counterpart.
                                        local model = native('GetEntityModel', 0, vehicle)
                                        if not (Trusted.type(script) == 'string' and script ~= '') then
                                            -- A script/player vehicle with no owning script at all.
                                            -- The branch above requires a non-empty script name to
                                            -- look it up, so a vehicle created outside any resource
                                            -- context fell through it entirely. Deleted, because
                                            -- nothing legitimate claims this one either.
                                            deleteVehicle(vehicle)
                                            queueLiveStateDevLog('warn', Trusted.string.format(
                                                'isolated vehicle without an owning script model=%s (deleted, not banned)',
                                                Trusted.tostring(model)
                                            ))
                                        else
                                            -- Owned, script-attributed, but never registered with
                                            -- the network: invisible to the server and to every
                                            -- other player. Deliberately NOT deleted - dealership,
                                            -- garage and tuning previews are exactly this shape,
                                            -- and an escrowed one leaves no entity intent to tell
                                            -- them apart. Deleting a preview is visible damage to
                                            -- a paying customer; observing it costs nothing.
                                            local netOk, netId = Trusted.pcall(
                                                privatePinnedNative('NetworkGetNetworkIdFromEntity'), vehicle
                                            )
                                            if netOk and Trusted.type(netId) == 'number' and netId == 0 then
                                                queueLiveStateDevLog('warn', Trusted.string.format(
                                                    'isolated vehicle not networked model=%s script=%s (observed only)',
                                                    Trusted.tostring(model),
                                                    script
                                                ))
                                            end
                                        end
                                    end
                                end
                            end
                            if enabled('AntiAttachVehicles') then
                                for vehicle, firstOwnedAt in Trusted.pairs(state.ownedVehicles) do
                                    local stillExists = native('DoesEntityExist', false, vehicle)
                                    if not stillExists
                                        or (detectionNow - firstOwnedAt) % 4294967296 > 60000
                                    then
                                        state.ownedVehicles[vehicle] = nil
                                    else
                                        local owner = native('NetworkGetEntityOwner', -1, vehicle)
                                        if owner ~= -1 and owner ~= playerId then
                                            state.ownedVehicles[vehicle] = nil
                                            local attached = native('GetEntityAttachedTo', 0, vehicle)
                                            if attached ~= 0 and native('DoesEntityExist', false, attached)
                                                and native('IsEntityAPed', false, attached)
                                                and native('IsPedAPlayer', false, attached) and attached ~= ped
                                            then
                                                detachAndDeleteEntity(vehicle)
                                                report('AntiAttachVehicles',
                                                    'Locally-owned NPC vehicle was transferred and attached to another player')
                                            end
                                        end
                                    end
                                end
                            else
                                state.ownedVehicles = {}
                            end
                            for vehicle in Trusted.next, state.knownVehicles do
                                if not currentVehicles[vehicle] then
                                    state.knownVehicles[vehicle] = nil
                                end
                            end
                            for vehicle in Trusted.next, currentVehicles do state.knownVehicles[vehicle] = true end
                            state.vehiclePoolBaselineReady = true
                        end
                    else
                        state.knownVehicles = {}
                        state.ownedVehicles = {}
                        state.vehiclePoolBaselineReady = false
                        resetStrike('isolated-vehicle')
                    end

                    if enabled('AntiSpawnIsolatedVehicles') and inVehicle then
                        local currentVehicle = native('GetVehiclePedIsIn', 0, ped, false)
                        local populationType = currentVehicle ~= 0
                            and native('GetEntityPopulationType', 0, currentVehicle) or 0
                        local firstObservedVehicle = currentVehicle ~= 0
                            and state.vehiclePoolBaselineReady
                            and state.knownVehicles[currentVehicle] ~= true
                        if firstObservedVehicle
                            and (populationType == 6 or populationType == 7)
                            and native('GetPedInVehicleSeat', 0, currentVehicle, -1) == ped
                        then
                            local script = native('GetEntityScript', nil, currentVehicle)
                            if Trusted.type(script) == 'string' and script ~= '' then
                                local resourceKnown = trustedSessionState.resourceCatalogReady
                                    and trustedSessionState.expectedResources[script] == true
                                    or not trustedSessionState.resourceCatalogReady
                                        and state.knownResources[script] == true
                                if script == '_cfx_internal' or not resourceKnown
                                    or native('GetResourceState', 'missing', script) == 'missing'
                                then
                                    local model = native('GetEntityModel', 0, currentVehicle)
                                    local preserveAuthorizedVehicle = Trusted.HasActionGrant(
                                        'entity',
                                        'CreateVehicleServerSetter',
                                        model
                                    )
                                    if not preserveAuthorizedVehicle then deleteVehicle(currentVehicle) end
                                    report('AntiSpawnIsolatedVehicles', Trusted.string.format(
                                        'Driver vehicle model=%s had isolated script=%s',
                                        Trusted.tostring(model),
                                        script
                                    ))
                                end
                            end
                        end
                    end

                    if enabled('AntiVoiceExploits') then
                        local networkRange = native('NetworkGetTalkerProximity', 0)
                        local mumbleRange = native('MumbleGetTalkerProximity', 0)
                        if (Trusted.type(networkRange) == 'number' and networkRange >= 20 and networkRange < 3e38)
                            or (Trusted.type(mumbleRange) == 'number' and mumbleRange >= 20 and mumbleRange < 3e38)
                        then
                            confirm(
                                'AntiVoiceExploits', 'voice-range', 3, 6000,
                                Trusted.string.format(
                                    'Voice range repeatedly exceeded limit (%.2f/%.2f)',
                                    networkRange or 0, mumbleRange or 0
                                ),
                                'voice'
                            )
                        end
                    end
                end)
            if not cycleOk or nextWeaponOwnershipContext == nil then
                if weaponOwnershipContext ~= nil or nextWeaponOwnershipContext ~= nil then
                    local resetOk, resetError = Trusted.pcall(resetStrike, 'weapon-state-ownership')
                    if not resetOk then cycleOk, cycleError = false, resetError end
                end
                weaponOwnershipContext = nil
            else
                weaponOwnershipContext = nextWeaponOwnershipContext
            end
            vehicleModificationContext = cycleOk and nextVehicleModificationContext or nil
            soloSessionContext = cycleOk and nextSoloSessionContext or nil
            commitGameplayDetection('legacyMain', cycleOk, cycleError)
        end
    end, 'legacyMain')

    -- Adaptive poll rate. Both halves of this detection require the player to be aiming - the snap
    -- path needs IsPlayerFreeAiming, the steady-FOV path needs IsAimCamActive plus config flag 78 -
    -- so a sample taken while nobody is aiming can never detect anything, and at 75-135ms this
    -- worker was the joint-largest cost in the client purely through fence crossings.
    --
    -- While aiming the cadence is untouched, so nothing about the detection changes where it can
    -- actually fire. While not aiming it polls slowly and only refreshes baselines.
    --
    -- Two guards make that safe rather than merely cheaper. A slow sample must never be evaluated:
    -- `delta > 12.0` is the camera movement BETWEEN samples, so over half a second it is an ordinary
    -- fast turn rather than a snap. And the suppression evidence this detection relies on -
    -- recoil task 299, a collision normal, a weapon change - is itself only recorded when the worker
    -- runs, so a transient missed during the slow phase would otherwise leave the following aim
    -- unsuppressed. Evaluation therefore resumes only after a full suppression window (1000ms, the
    -- longest of those guards) of uninterrupted fast sampling.
    local aimPollFast = true
    local aimFastSince = 0
    -- LPH_JIT_MAX on the worker BODY, not just the shared fence it crosses. This is the one place
    -- the doc line 'detection bodies stay fully virtualized and without JIT' gets narrowed, and
    -- only in the half its own reasoning supports: the stated reason is that a body is what an
    -- attacker most wants to READ, which argues against LPH_NO_VIRTUALIZE. JIT does not
    -- devirtualize - the block stays inside the VM and stays unreadable - it only drops the
    -- per-opcode bytecode security passes.
    --
    -- Applied to exactly the two workers that were measured as the joint-largest cost in the
    -- client, and to no others, because how much JIT_MAX saves over full virtualization has never
    -- been measured in this repo - only NO_VIRTUALIZE over JIT_MAX (13-15x). Keep it revertible on
    -- its own if an obfuscated profile says it does not pay.
    threadRuntime.create(LPH_JIT_MAX(function()
        while true do
            local aimIntervalFast = aimPollFast
            waitForGameplayDetection(
                'aimBot',
                aimIntervalFast and Trusted.math.random(75, 135) or Trusted.math.random(400, 600)
            )
            local cycleOk, cycleError = true, nil
            local aimBotActive = isDetectionEnabled('AimBot')
            if aimBotActive then
                cycleOk, cycleError = Trusted.pcall(function()
                    local ped = native('PlayerPedId', 0)
                    local playerId = native('PlayerId', -1)
                    if ped == 0 or playerId < 0 then return end
                    local state = suite.states
                    local now = native('GetGameTimer', 0)
                    local weapon = native('GetSelectedPedWeapon', -1569615261, ped)
                    local rotation = native('GetGameplayCamRot', nil, 2)
                    local freeAiming = native('IsPlayerFreeAiming', false, playerId)
                    -- Cadence decision for the NEXT cycle, plus whether this sample may be judged.
                    -- Both detection paths need one of these two, so neither being true means this
                    -- sample could not have produced a finding anyway.
                    local aimingNow = freeAiming == true or native('IsAimCamActive', false) == true
                    if not aimingNow then
                        aimPollFast = false
                        aimFastSince = 0
                    else
                        if not aimPollFast or aimFastSince == 0 then aimFastSince = now end
                        aimPollFast = true
                    end
                    -- Judged only on a sample that followed a fast wait, and only once the fast
                    -- phase has lasted a full suppression window. Both conditions are required: the
                    -- first because the snap threshold is a per-sample delta, the second because a
                    -- recoil, collision or weapon change during the slow phase was never recorded
                    -- and so could not suppress the aim that follows it.
                    local aimMayJudge = aimIntervalFast and aimFastSince ~= 0
                        and (now - aimFastSince) % 4294967296 >= 1000
                    if freeAiming and rotation and state.lastCamRot and aimMayJudge then
                        local yawDelta = Trusted.math.abs((rotation.z - state.lastCamRot.z + 180.0) % 360.0 - 180.0)
                        local pitchDelta = Trusted.math.abs((rotation.x - state.lastCamRot.x + 180.0) % 360.0 - 180.0)
                        local delta = yawDelta + pitchDelta
                        local inputX = Trusted.math.max(
                            Trusted.math.abs(native('GetControlNormal', 0, 0, 1)),
                            Trusted.math.abs(native('GetDisabledControlNormal', 0, 0, 1))
                        )
                        local inputY = Trusted.math.max(
                            Trusted.math.abs(native('GetControlNormal', 0, 0, 2)),
                            Trusted.math.abs(native('GetDisabledControlNormal', 0, 0, 2))
                        )
                        local input = inputX + inputY
                        state.aimSnap = delta > 12.0 and input < 0.001 and (state.aimSnap + 1) or 0
                        if state.aimSnap >= 3 then
                            report('AimBot', Trusted.string.format(
                                'Repeated camera snap without matching aim input (delta %.2f)',
                                delta
                            ))
                        end
                    elseif not freeAiming then
                        state.aimSnap = 0
                        state.lastCamRot = nil
                    elseif not aimMayJudge then
                        -- Aiming, but this sample is not comparable. Drop the streak rather than
                        -- carry it across a gap it was never measured over.
                        state.aimSnap = 0
                    end
                    if rotation then state.lastCamRot = rotation end

                    if native('GetIsTaskActive', false, ped, 299) then state.aimLastWeaponBlocked = now end
                    local collisionNormal = native('GetCollisionNormalOfLastHitForEntity', nil, ped)
                    if collisionNormal and #collisionNormal > 0 then state.aimLastCollision = now end
                    if state.aimLastWeapon ~= weapon then state.aimLastWeaponChanged = now end
                    state.aimLastWeapon = weapon

                    -- The suppression timestamps above are refreshed on every cycle, fast or slow,
                    -- so they stay usable. The steady-FOV path below is not evaluated on a sample
                    -- that may not be judged, and its accumulators are cleared so a streak measured
                    -- before the gap cannot be completed after it.
                    if not aimMayJudge then
                        state.aimSteadyFrames = 0
                        state.aimLastFov = 0
                        return
                    end

                    if not native('IsAimCamActive', false)
                        or not native('GetPedConfigFlag', false, ped, 78, true)
                        or native('IsPedInCover', false, ped, 0)
                        or (now - state.aimLastWeaponBlocked) % 4294967296 <= 1000
                        or (now - state.aimLastWeaponChanged) % 4294967296 <= 1000
                        or (now - state.aimLastCollision) % 4294967296 <= 1000
                        or native('IsGameplayCamShaking', false)
                            and (native('IsPedInAnyVehicle', false, ped, false)
                                or native('GetFollowPedCamViewMode', 0) ~= 4
                                or not freeAiming)
                        or not native('IsUsingKeyboard', false, 0)
                        or native('IsEntityInAir', false, ped)
                    then
                        return
                    end
                    local weaponGroup = native('GetWeapontypeGroup', 0, weapon)
                    if weaponGroup == -1212426201 or weaponGroup == -1569042529 or not rotation then return end
                    local heading = native('GetGameplayCamRelativeHeading', 0.0)
                    local currentFov = native('GetGameplayCamFov', 0.0)
                    local input = Trusted.math.abs(native('GetDisabledControlNormal', 0.0, 0, 1))
                        + Trusted.math.abs(native('GetDisabledControlNormal', 0.0, 0, 2))
                    if state.aimLastFov ~= 0 and Trusted.math.abs(currentFov - state.aimLastFov) < 0.05 then
                        state.aimSteadyFrames = state.aimSteadyFrames + 1
                    else
                        state.aimSteadyFrames = 0
                    end
                    if state.aimReferenceCamRot and state.aimSteadyFrames > 3 then
                        local yawDelta = Trusted.math.abs(rotation.z - state.aimReferenceCamRot.z)
                        local headingDelta = Trusted.math.abs(heading - state.aimReferenceHeading)
                        if yawDelta > 0.005 and headingDelta == 0.0 and input == 0.0
                            and state.aimLastInput == 0.0
                        then
                            state.aimInternalStrikes = state.aimInternalStrikes + 1
                        else
                            state.aimInternalStrikes = 0
                        end
                    else
                        state.aimInternalStrikes = 0
                    end
                    if state.aimInternalStrikes >= 10 then
                        confirm(
                            'AimBot', 'aimbot-steady-fov', 5, 8000,
                            'Repeated camera yaw changed without heading or input movement'
                        )
                        state.aimInternalStrikes = 0
                    end
                    state.aimLastInput = input
                    state.aimLastFov = currentFov
                    state.aimReferenceCamRot = rotation
                    state.aimReferenceHeading = heading
                end)
            else
                suite.states.aimSnap = 0
                suite.states.lastCamRot = nil
                suite.states.aimReferenceCamRot = nil
                suite.states.aimSteadyFrames = 0
                suite.states.aimInternalStrikes = 0
            end
            commitGameplayDetection('aimBot', cycleOk, cycleError)
            -- The same disabled-backoff antiPlayerCrasher, executorSampler and
            -- both NoClip workers already had. aimBot is the most frequent worker in the client at
            -- roughly 9.5 cycles a second, and without this it kept paying a full authority-fence
            -- pass at that rate for a detection the customer had switched off in the panel.
            if not aimBotActive then Trusted.Citizen.Wait(9000) end
        end
    end), 'aimBot')

    threadRuntime.create(function()
        while true do
            waitForGameplayDetection('luaMenu', Trusted.math.random(8500, 11500))
            local cycleOk, cycleError = true, nil
            if enabled('AntiLuaMenu') then
                cycleOk, cycleError = Trusted.pcall(function()
                    for i = 1, #suite.menuTextures do
                        local texture = suite.menuTextures[i]
                        local textureAllowed, textureStateIntact = textureBaselineAuthority(
                            'contains', suite.states, texture
                        )
                        if textureStateIntact ~= true and reportTamper then
                            reportTamper('wails-private-state-leak', 'texture-baseline-read')
                        end
                        for _, allowed in Trusted.ipairs(trustedSessionState.legacyDetectionPolicy.LuaMenuWhitelist or {}) do
                            if Trusted.string.lower(allowed) == texture then
                                textureAllowed = true
                                break
                            end
                        end
                        if not textureAllowed
                            and not Trusted.IsInstalledTextureAllowed(texture)
                            and native('HasStreamedTextureDictLoaded', false, texture)
                        then
                            confirm(
                                'AntiLuaMenu', 'menu-texture:' .. texture, 2, 25000,
                                'Blacklisted texture dictionary stayed loaded: ' .. texture
                            )
                            break
                        end
                    end
                end)
            end
            commitGameplayDetection('luaMenu', cycleOk, cycleError)
        end
    end, 'luaMenu')
end)()




----------------------------------------------------------------
------------------Anti Trigger Client Event----------------------
----------------------------------------------------------------

-- Ported from the WaveShield source (owner-supplied, 2026-08-29): honeypot net events.
--
-- These names belong to known cheat menus and executors. No legitimate resource ever triggers
-- them, so registering them as net events and banning on the first invocation needs no policy
-- decision, no inventory and no signature - which is exactly why this half of their model carries
-- no false-positive risk, unlike a route check that has to decide whether a real event was
-- legitimate.
--
-- The full WaveShield model additionally renames every protected event and validates a signature;
-- that part replaces our installed-event route policy and is deliberately NOT in this block.
--
-- No config gate, matching both WaveShield's own unconditional loop and this codebase's rule that
-- anticheat self-protection is never customer policy - `AntiTriggerClientEvent` is already on the
-- non-configurable protection list, so a Panel switch for it would be a contradiction.
;(function()
    local honeypotEvents = {
        'HCheat:TempDisableDetection',
        'adminmenu:allowall',
        'antilynx8:crashuser',
        'antilynxr4:crashuser',
        'antilynxr4:crashuser1',
        'shilling=yet5',
        'shilling=yet7',
    }

    for index = 1, #honeypotEvents do
        local eventName = honeypotEvents[index]
        Trusted.pcall(function()
            privatePinnedNative('RegisterNetEvent')(eventName)
            internalAddEventHandler(eventName, function()
                trustedBanPlayer(
                    'AntiTriggerClientEvent',
                    'Triggered a known cheat-menu event: ' .. eventName
                )
            end)
        end)
    end
end)()

----------------------------------------------------------------
---------------------Anti Noclip--------------------------------
----------------------------------------------------------------

-- Both NoClip workers perform their policy decision only after the trusted scheduler boundary.
-- When disabled they add the remaining idle delay after commit, so the next security operation is
-- still preceded by a fresh fence while the historical low-cost cadence remains unchanged.












threadRuntime.create(function()
    local state = {
        ped = 0,
        safeCoords = nil,
        universalWarns = 0,
        universalWindowAt = 0,
        lastCoords = nil,
        lastCoordsAt = nil,
        settleUntil = 0,
        armed = false,
        ragdollMotionRun = 0,
    }

    -- Every variant below reads a single sample and bans on it. That is only defensible while the
    -- ped is in steady state: a spawn, a respawn, a character switch and a vehicle exit all pass
    -- through transitional task/flag combinations that are indistinguishable from the cheat
    -- signatures here (a landing ped is falling, running a ragdoll task and not ragdolling; a
    -- framework-frozen spawn ped is falling with zero velocity). Those transitions produced real
    -- bans on legitimate ESX joins. Arm a settle window whenever the ped leaves steady state and
    -- evaluate nothing until it is back, instead of weakening the individual predicates.
    local SETTLE_MS = 8000
    -- Consecutive samples, deliberately not a time window. At this worker's ~1s poll three
    -- unbroken samples is roughly three seconds of the state actually holding, which a stumble
    -- does not survive. A window of a comparable size would be measured against a poll that
    -- jitters and drifts, so a single long tick would reset the count just short of the
    -- threshold every time - the detection would stop firing and nothing would say so.
    local NOCLIP_RAGDOLL_MOTION_SAMPLES = 3

    local function beginSettleWindow()
        state.settleUntil = privatePinnedNative('GetGameTimer')() + SETTLE_MS
    end

    local function settling(now)
        if state.settleUntil == 0 then return false end
        local remaining = (state.settleUntil - now) % 4294967296
        if remaining > 0 and remaining < 2147483648 then return true end
        state.settleUntil = 0
        return false
    end

    local function resetCurrentNoClip(ped, preserveEvidence)
        state.ped = ped or 0
        -- An unbroken run cannot span a ped replacement or a transition; restarting it is the
        -- whole point of counting consecutively.
        state.ragdollMotionRun = 0
        if preserveEvidence == true then return end
        state.safeCoords = nil
        state.universalWarns = 0
        state.universalWindowAt = privatePinnedNative('GetGameTimer')()
        state.lastCoords = nil
        state.lastCoordsAt = nil
    end

    while true do
        waitForGameplayDetection(
            'noClipV1V15',
            Trusted.math.random(950, 1050)
        )
        local cycleOk, cycleError = true, nil
        local noClipActive = isDetectionEnabled('NoClip')
        if not noClipActive then
            state.armed = false
            resetCurrentNoClip(0)
        else
            if not state.armed then
                -- First cycle after the policy snapshot enabled NoClip. On a normal join that
                -- lands mid-spawn, so the very first sample would otherwise judge a ped the
                -- framework is still placing.
                state.armed = true
                beginSettleWindow()
            end
            cycleOk, cycleError = Trusted.pcall(function()
                local ped = privatePinnedNative('PlayerPedId')()
                local playerId = privatePinnedNative('PlayerId')()
                if ped == 0 or not privatePinnedNative('DoesEntityExist')(ped)
                    or privatePinnedNative('IsPedDeadOrDying')(ped, true)
                    or privatePinnedNative('IsPedInAnyVehicle')(ped, false)
                    or privatePinnedNative('IsCutscenePlaying')()
                    or privatePinnedNative('IsPlayerSwitchInProgress')()
                    or privatePinnedNative('IsEntityPositionFrozen')(ped)
                then
                    beginSettleWindow()
                    resetCurrentNoClip(ped)
                    return
                end
                if state.ped ~= ped then
                    beginSettleWindow()
                    -- A live SetPlayerModel replacement is not movement authorization. Keep the
                    -- prior world/camera evidence so repeating a same-model replacement cannot
                    -- zero the universal NoClip counters on every sample.
                    resetCurrentNoClip(ped, true)
                end

                local height = privatePinnedNative('GetEntityHeightAboveGround')(ped)
                local vel = privatePinnedNative('GetEntityVelocity')(ped)
                local coords = privatePinnedNative('GetEntityCoords')(ped)
                local now = privatePinnedNative('GetGameTimer')()
                if (now - state.universalWindowAt) % 4294967296 >= 30000 then
                    state.universalWindowAt = now
                    state.universalWarns = 0
                end
                if not state.safeCoords then state.safeCoords = coords end

                if settling(now) then
                    -- Keep the continuity baselines moving with the ped so the first sample after
                    -- the window is compared against the settled position, not a stale one.
                    state.safeCoords = coords
                    state.lastCoords = coords
                    state.lastCoordsAt = now
                    state.universalWarns = 0
                    return
                end

                if privatePinnedNative('IsPedClimbing')(ped)
                    and not privatePinnedNative('IsPlayerClimbing')(playerId)
                    and privatePinnedNative('GetEntityCollisionDisabled')(ped)
                then
                    trustedBanPlayer('NoClip', 'Player tried to use noclip (V1)')
                end

                local _, _, _, matrixPosition = privatePinnedNative('GetEntityMatrix')(ped)
                local camera = privatePinnedNative('GetFinalRenderedCamCoord')()
                if matrixPosition and camera and state.safeCoords
                    and #(state.safeCoords - matrixPosition) > 0.05
                    and #(state.safeCoords - camera) < 0.05
                    and privatePinnedNative('GetFollowPedCamViewMode')() ~= 0
                then
                    trustedBanPlayer('NoClip', 'Player tried to use noclip (V2)')
                end

                if privatePinnedNative('IsPedRagdoll')(ped) and privatePinnedNative('GetEntityCollisionDisabled')(ped)
                    and privatePinnedNative('IsPedFalling')(ped)
                    and not privatePinnedNative('IsPedRunningRagdollTask')(ped)
                then
                    trustedBanPlayer('NoClip', 'Player tried to use noclip (V4)')
                end
                if not privatePinnedNative('IsEntityInWater')(ped) and privatePinnedNative('IsPedSwimming')(ped) then
                    trustedBanPlayer('NoClip', 'Player tried to use noclip (V5)')
                end
                -- V6 removed. It banned on `IsPedFalling and not GetIsTaskActive(ped, 423)`, but
                -- task 423 is CTaskNMHighFall - the natural-motion task for a HIGH fall. An
                -- ordinary jump, a step off a kerb, falling out of a vehicle and a parachute
                -- descent all set IsPedFalling without ever running 423, so the signature was
                -- plain jumping. It only banned intermittently because most jumps fall between
                -- two samples of this ~1s worker, which is what made it look random on a live
                -- server.
                --
                -- No coverage is lost: noClipLegacy runs off the same NoClip switch and makes the
                -- identical comparison as its `fall-bypass` strike, with two guards V6 never had -
                -- a ragdoll exclusion and a confirmation series instead of a single sample.
                if privatePinnedNative('IsPedFalling')(ped) and privatePinnedNative('IsPedRagdoll')(ped)
                    and privatePinnedNative('IsPedRunningRagdollTask')(ped)
                    and not privatePinnedNative('CanPedRagdoll')(ped)
                then
                    trustedBanPlayer('NoClip', 'Player tried to use noclip (V7)')
                end
                if privatePinnedNative('IsPedRagdoll')(ped) and privatePinnedNative('IsPedFalling')(ped)
                    and not privatePinnedNative('IsPedRunningRagdollTask')(ped)
                    and not privatePinnedNative('IsPedGettingUp')(ped)
                then
                    trustedBanPlayer('NoClip', 'Player tried to use noclip (V8)')
                end
                if privatePinnedNative('IsPedFalling')(ped) and privatePinnedNative('IsPedOnFoot')(ped)
                    and not privatePinnedNative('IsPedRunningRagdollTask')(ped)
                    and not privatePinnedNative('IsPedRagdoll')(ped)
                    and Trusted.math.abs(vel.z) < 0.02 and Trusted.math.abs(vel.y) < 0.02
                    and Trusted.math.abs(vel.x) < 0.02
                then
                    trustedBanPlayer('NoClip', 'Player tried to use noclip (V9)')
                end
                -- V10 needs consecutive samples, not a single one. CanPedRagdoll is true for
                -- every normal player, so it filters nothing, and what remains - moving AND
                -- falling AND ragdolling - is exactly a stumble: clipped by a car, walking into
                -- geometry, tased, caught by an explosion. The movement task is still running
                -- while the ragdoll has already taken over.
                --
                -- Counted as an unbroken run rather than hits inside a time window, and that is
                -- the point: a stumble resolves within a sample or two and resets the run, while
                -- a noclip ragdoll holds. A time window would instead let two separate stumbles
                -- minutes apart add up. It is also immune to scheduler drift - a window sized
                -- near this worker's own ~1s poll silently never completes when a tick runs long.
                if (privatePinnedNative('IsPedRunning')(ped) or privatePinnedNative('IsPedWalking')(ped))
                    and privatePinnedNative('IsPedFalling')(ped) and privatePinnedNative('IsPedRagdoll')(ped)
                    and privatePinnedNative('IsPedRunningRagdollTask')(ped)
                    and privatePinnedNative('CanPedRagdoll')(ped)
                then
                    state.ragdollMotionRun = (state.ragdollMotionRun or 0) + 1
                    if state.ragdollMotionRun >= NOCLIP_RAGDOLL_MOTION_SAMPLES then
                        state.ragdollMotionRun = 0
                        trustedBanPlayer('NoClip', 'Player tried to use noclip (V10 / Eulen)')
                    end
                else
                    state.ragdollMotionRun = 0
                end
                if not privatePinnedNative('IsEntityInAir')(ped) and privatePinnedNative('IsPedFalling')(ped)
                    and privatePinnedNative('IsPedRunningRagdollTask')(ped)
                    and not privatePinnedNative('IsPedRagdoll')(ped)
                    and not privatePinnedNative('IsPedGettingUp')(ped)
                then
                    trustedBanPlayer('NoClip', 'Player tried to use noclip (V11)')
                end

                local universalAnomaly = height > 5 and privatePinnedNative('IsPedOnFoot')(ped)
                    and not privatePinnedNative('IsEntityInWater')(ped)
                    and not privatePinnedNative('IsPedJumping')(ped)
                    and not privatePinnedNative('IsPedFalling')(ped)
                    and not privatePinnedNative('IsPedRagdoll')(ped)
                    and not privatePinnedNative('IsPedRunningRagdollTask')(ped)
                    and (privatePinnedNative('IsPedWalking')(ped) or privatePinnedNative('IsPedRunning')(ped))
                if universalAnomaly then
                    state.universalWarns = state.universalWarns + 1
                    if state.safeCoords and #(coords - state.safeCoords) > 10.0 then
                        trustedBanPlayer('NoClip', 'Player tried to use noclip (V13)')
                    end
                    if state.universalWarns >= 3 then
                        state.universalWarns = 0
                        -- V14 is intentionally the one aggregate check in this V1-V15 family:
                        -- keep its three-observation confirmation before the direct ban.
                        trustedBanPlayer('NoClip', 'Player tried to use noclip (V14)')
                    end
                else
                    state.safeCoords = coords
                end

                local legitimate = privatePinnedNative('IsPedClimbing')(ped)
                    or privatePinnedNative('IsPlayerClimbing')(playerId)
                    or privatePinnedNative('IsPedVaulting')(ped) or privatePinnedNative('IsPedJumping')(ped)
                    or privatePinnedNative('IsPedFalling')(ped) or privatePinnedNative('IsPedRagdoll')(ped)
                    or privatePinnedNative('IsPedRunningRagdollTask')(ped)
                    or privatePinnedNative('IsPedSwimming')(ped) or privatePinnedNative('IsPedGettingUp')(ped)
                -- V15 asks whether a collision-disabled ped is moving under its own power. That is
                -- a speed question, so it must be evaluated against the time that actually elapsed
                -- rather than against a raw per-sample distance: the poll is jittered, and at a
                -- two-second cadence a fixed 1.0m threshold would have meant 0.5m/s instead of the
                -- 1.0m/s this check was written for - a walking pace either side of the line.
                -- Derive the speed explicitly and keep the original 1.0m/s intent intact.
                local movement = state.lastCoords and #(coords - state.lastCoords) or 0
                local movedForMs = state.lastCoordsAt
                    and (now - state.lastCoordsAt) % 4294967296 or 0
                state.lastCoords = coords
                state.lastCoordsAt = now
                if movedForMs > 0 and movedForMs < 10000
                    and privatePinnedNative('IsPedOnFoot')(ped)
                    and privatePinnedNative('GetEntityCollisionDisabled')(ped)
                    and not legitimate
                    and movement / (movedForMs / 1000.0) >= 1.0
                then
                    trustedBanPlayer('NoClip', 'Player tried to use noclip (V15 / Susano)')
                end
            end, true)
        end
        commitGameplayDetection('noClipV1V15', cycleOk, cycleError)
        if not noClipActive and clientFullyInitialized then Trusted.Citizen.Wait(9000) end
    end
end, 'noClipV1V15')

-- The predecessor NoClip family remains a separate worker so the current V1-V15 checks above stay
-- byte-for-byte independent. Both implementations share only the individual `NoClip` policy
-- switch, so enabling it adds the predecessor checks without replacing either block.
;(function()
    local legacyNc = {
        counters = {},
        counterTimes = {},
        lastCoords = nil,
        lastSpeed = 0,
        lastStateValid = false,
        lastSample = nil,
        suspectA = 0,
        lastSafeCoords = nil,
        lastSafeTime = 0,
        warns = 0,
        lastWarnTime = 0,
        ped = 0,
        wasInVehicle = false,
        lastSampleAt = 0,
    }

    local function legacyNcEnabled()
        return isDetectionEnabled('NoClip')
    end

    local legacyNcNative = LPH_JIT_MAX(function(name, fallback, ...)
        -- This predecessor family is intentionally additive, but it must not
        -- read the public compatibility proxy: an executor can shadow that
        -- surface for one tick without changing the bootstrap-pinned native.
        local fn = protectedDynamicFunctions[name]
        if Trusted.type(fn) ~= 'function' then return fallback end
        local ok, value = Trusted.pcall(fn, ...)
        return ok and value or fallback
    end)

    -- Confirmation window for the direct per-sample legacy checks. Derived, not picked: this
    -- worker polls at 850-1150ms, so the highest threshold here (3) needs two intervals, i.e.
    -- up to 2300ms before the deciding hit even arrives. A window near that figure leaves no
    -- room for FiveM's thread wake-ups drifting under load, and the failure is silent: the
    -- counter resets just short of the threshold every time and the check simply stops firing.
    -- This keeps a margin over one long tick while still confirming far faster than the 10s it
    -- replaced - the poll rate, not this number, is what bounds how quickly a real hit lands.
    --
    -- Deliberately NOT applied to displacement-mismatch, universal-height or universal-envelope:
    -- those gate on an inner counter or on an accumulated time span before they ever call in
    -- here, so a short window would cut their series off mid-confirmation.
    local LEGACY_NC_CONFIRM_WINDOW_MS = 4000

    local function legacyNcStrike(name, threshold, windowMs, reason)
        local now = legacyNcNative('GetGameTimer', 0)
        local startedAt = legacyNc.counterTimes[name]
        if not startedAt or (now - startedAt) % 4294967296 > windowMs then
            legacyNc.counterTimes[name] = now
            legacyNc.counters[name] = 0
        end
        legacyNc.counters[name] = (legacyNc.counters[name] or 0) + 1
        if legacyNc.counters[name] >= threshold then
            legacyNc.counters[name] = 0
            legacyNc.counterTimes[name] = now
            trustedBanPlayer('NoClip', reason)
        end
    end

    local function resetLegacyNc()
        legacyNc.counters = {}
        legacyNc.counterTimes = {}
        legacyNc.lastCoords = nil
        legacyNc.lastSpeed = 0
        legacyNc.lastStateValid = false
        legacyNc.lastSample = nil
        legacyNc.suspectA = 0
        legacyNc.lastSafeCoords = nil
        legacyNc.lastSafeTime = 0
        legacyNc.warns = 0
        legacyNc.lastWarnTime = 0
        legacyNc.ped = 0
        legacyNc.wasInVehicle = false
        legacyNc.lastSampleAt = 0
    end

    local function legitimateLegacyMovement(ped)
        return legacyNcNative('IsPedJumping', false, ped)
            or legacyNcNative('IsPedFalling', false, ped)
            or legacyNcNative('IsPedRagdoll', false, ped)
            or legacyNcNative('IsPedRunningRagdollTask', false, ped)
            or legacyNcNative('IsPedClimbing', false, ped)
            or legacyNcNative('IsPedVaulting', false, ped)
            or legacyNcNative('IsPedSwimming', false, ped)
            or legacyNcNative('IsPedSwimmingUnderWater', false, ped)
            or legacyNcNative('IsPedGettingUp', false, ped)
            or legacyNcNative('IsPedInParachuteFreeFall', false, ped)
    end

    -- The predecessor NoClip helpers live in a later lexical scope than the main legacy snapshot.
    -- Extend the active fence once more so a persistent or one-shot replacement is repaired before
    -- the policy decision and before every sampled native/report path.
    privateInternalApis.LegacyDetectionAuthorityFence = (function(
        baseA, baseB, baseC, baseD, baseE,
        enabledA, enabledB, enabledC, enabledD, enabledE,
        nativeA, nativeB, nativeC, nativeD, nativeE,
        strikeA, strikeB, strikeC, strikeD, strikeE,
        resetA, resetB, resetC, resetD, resetE,
        movementA, movementB, movementC, movementD, movementE
    )
        return LPH_JIT_MAX(function(context)
            local gameplayMajorityFive = LPH_JIT_MAX(function(valueA, valueB, valueC, valueD, valueE)
                -- Exact agreement fast path: five equal values elect that value with five votes below.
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
            end)
            local expectedBase, baseVotes = gameplayMajorityFive(baseA, baseB, baseC, baseD, baseE)
            if baseVotes < 3 or Trusted.type(expectedBase) ~= 'function' then
                if reportTamper then reportTamper('wails-private-state-leak', 'legacy-noclip-majority:base') end
                return false
            end
            if baseA ~= expectedBase or baseB ~= expectedBase or baseC ~= expectedBase
                or baseD ~= expectedBase or baseE ~= expectedBase
            then
                baseA, baseB, baseC, baseD, baseE =
                    expectedBase, expectedBase, expectedBase, expectedBase, expectedBase
                if reportTamper then reportTamper('wails-private-state-leak', 'legacy-noclip-base-drift') end
            end
            local baseOk, baseResult = Trusted.pcall(expectedBase, context)
            if not baseOk or baseResult ~= true then
                if reportTamper then reportTamper('wails-private-state-leak', 'legacy-noclip-majority:base-call') end
                return false
            end

            local expectedEnabled, enabledVotes = gameplayMajorityFive(
                enabledA, enabledB, enabledC, enabledD, enabledE
            )
            if enabledVotes < 3 or Trusted.type(expectedEnabled) ~= 'function' then
                if reportTamper then reportTamper('wails-private-state-leak', 'legacy-noclip-majority:legacyNcEnabled') end
                return false
            end
            if enabledA ~= expectedEnabled or enabledB ~= expectedEnabled or enabledC ~= expectedEnabled
                or enabledD ~= expectedEnabled or enabledE ~= expectedEnabled
            then
                enabledA, enabledB, enabledC, enabledD, enabledE =
                    expectedEnabled, expectedEnabled, expectedEnabled, expectedEnabled, expectedEnabled
                if reportTamper then reportTamper('wails-private-state-leak', 'legacy-noclip-reader:legacyNcEnabled') end
            end
            if legacyNcEnabled ~= expectedEnabled then
                legacyNcEnabled = expectedEnabled
                if reportTamper then reportTamper('wails-private-state-leak', 'legacy-noclip-local:legacyNcEnabled') end
            end

            local expectedNative, nativeVotes = gameplayMajorityFive(nativeA, nativeB, nativeC, nativeD, nativeE)
            if nativeVotes < 3 or Trusted.type(expectedNative) ~= 'function' then
                if reportTamper then reportTamper('wails-private-state-leak', 'legacy-noclip-majority:legacyNcNative') end
                return false
            end
            if nativeA ~= expectedNative or nativeB ~= expectedNative or nativeC ~= expectedNative
                or nativeD ~= expectedNative or nativeE ~= expectedNative
            then
                nativeA, nativeB, nativeC, nativeD, nativeE =
                    expectedNative, expectedNative, expectedNative, expectedNative, expectedNative
                if reportTamper then reportTamper('wails-private-state-leak', 'legacy-noclip-reader:legacyNcNative') end
            end
            if legacyNcNative ~= expectedNative then
                legacyNcNative = expectedNative
                if reportTamper then reportTamper('wails-private-state-leak', 'legacy-noclip-local:legacyNcNative') end
            end

            local expectedStrike, strikeVotes = gameplayMajorityFive(strikeA, strikeB, strikeC, strikeD, strikeE)
            if strikeVotes < 3 or Trusted.type(expectedStrike) ~= 'function' then
                if reportTamper then reportTamper('wails-private-state-leak', 'legacy-noclip-majority:legacyNcStrike') end
                return false
            end
            if strikeA ~= expectedStrike or strikeB ~= expectedStrike or strikeC ~= expectedStrike
                or strikeD ~= expectedStrike or strikeE ~= expectedStrike
            then
                strikeA, strikeB, strikeC, strikeD, strikeE =
                    expectedStrike, expectedStrike, expectedStrike, expectedStrike, expectedStrike
                if reportTamper then reportTamper('wails-private-state-leak', 'legacy-noclip-reader:legacyNcStrike') end
            end
            if legacyNcStrike ~= expectedStrike then
                legacyNcStrike = expectedStrike
                if reportTamper then reportTamper('wails-private-state-leak', 'legacy-noclip-local:legacyNcStrike') end
            end

            local expectedReset, resetVotes = gameplayMajorityFive(resetA, resetB, resetC, resetD, resetE)
            if resetVotes < 3 or Trusted.type(expectedReset) ~= 'function' then
                if reportTamper then reportTamper('wails-private-state-leak', 'legacy-noclip-majority:resetLegacyNc') end
                return false
            end
            if resetA ~= expectedReset or resetB ~= expectedReset or resetC ~= expectedReset
                or resetD ~= expectedReset or resetE ~= expectedReset
            then
                resetA, resetB, resetC, resetD, resetE =
                    expectedReset, expectedReset, expectedReset, expectedReset, expectedReset
                if reportTamper then reportTamper('wails-private-state-leak', 'legacy-noclip-reader:resetLegacyNc') end
            end
            if resetLegacyNc ~= expectedReset then
                resetLegacyNc = expectedReset
                if reportTamper then reportTamper('wails-private-state-leak', 'legacy-noclip-local:resetLegacyNc') end
            end

            local expectedMovement, movementVotes = gameplayMajorityFive(
                movementA, movementB, movementC, movementD, movementE
            )
            if movementVotes < 3 or Trusted.type(expectedMovement) ~= 'function' then
                if reportTamper then reportTamper('wails-private-state-leak', 'legacy-noclip-majority:legitimateLegacyMovement') end
                return false
            end
            if movementA ~= expectedMovement or movementB ~= expectedMovement
                or movementC ~= expectedMovement or movementD ~= expectedMovement
                or movementE ~= expectedMovement
            then
                movementA, movementB, movementC, movementD, movementE =
                    expectedMovement, expectedMovement, expectedMovement,
                    expectedMovement, expectedMovement
                if reportTamper then reportTamper('wails-private-state-leak', 'legacy-noclip-reader:legitimateLegacyMovement') end
            end
            if legitimateLegacyMovement ~= expectedMovement then
                legitimateLegacyMovement = expectedMovement
                if reportTamper then reportTamper('wails-private-state-leak', 'legacy-noclip-local:legitimateLegacyMovement') end
            end
            return true
        end)
    end)(
        Trusted.rawget(privateInternalApis, 'LegacyDetectionAuthorityFence'),
        Trusted.rawget(trustedDebugReferenceBaseline, 'legacyDetectionAuthorityFence'),
        Trusted.rawget(nativeSnapshot, '__wailsLegacyDetectionAuthorityFence'),
        Trusted.rawget(trustedDebugReferenceBaseline, 'legacyDetectionAuthorityFence'),
        Trusted.rawget(nativeSnapshot, '__wailsLegacyDetectionAuthorityFence'),
        legacyNcEnabled, legacyNcEnabled, legacyNcEnabled, legacyNcEnabled, legacyNcEnabled,
        legacyNcNative, legacyNcNative, legacyNcNative, legacyNcNative, legacyNcNative,
        legacyNcStrike, legacyNcStrike, legacyNcStrike, legacyNcStrike, legacyNcStrike,
        resetLegacyNc, resetLegacyNc, resetLegacyNc, resetLegacyNc, resetLegacyNc,
        legitimateLegacyMovement, legitimateLegacyMovement, legitimateLegacyMovement,
        legitimateLegacyMovement, legitimateLegacyMovement
    )
    trustedDebugReferenceBaseline.legacyDetectionAuthorityFence =
        privateInternalApis.LegacyDetectionAuthorityFence
    nativeSnapshot.__wailsLegacyDetectionAuthorityFence =
        privateInternalApis.LegacyDetectionAuthorityFence

    threadRuntime.create(function()
        while true do
            waitForGameplayDetection(
                'noClipLegacy',
                Trusted.math.random(850, 1150)
            )
            local cycleOk, cycleError = true, nil
            local noClipActive = legacyNcEnabled()
            if not noClipActive then
                resetLegacyNc()
            else
                cycleOk, cycleError = Trusted.pcall(function()
                    local ped = legacyNcNative('PlayerPedId', 0)
                    if ped == 0 or not legacyNcNative('DoesEntityExist', false, ped) then return end
                    local coords = legacyNcNative('GetEntityCoords', nil, ped)
                    if not coords then return end
                    local playerId = legacyNcNative('PlayerId', -1)
                    local speed = legacyNcNative('GetEntitySpeed', 0, ped)
                    local height = legacyNcNative('GetEntityHeightAboveGround', 0, ped)
                    local dead = legacyNcNative('IsPedDeadOrDying', false, ped, true)
                    local inVehicle = legacyNcNative('IsPedInAnyVehicle', false, ped, false)
                    local vehicle = inVehicle and legacyNcNative('GetVehiclePedIsIn', 0, ped, false) or 0
                    local onFoot = legacyNcNative('IsPedOnFoot', false, ped)
                    local falling = legacyNcNative('IsPedFalling', false, ped)
                    local ragdoll = legacyNcNative('IsPedRagdoll', false, ped)
                    local runningRagdoll = legacyNcNative('IsPedRunningRagdollTask', false, ped)
                    local climbing = legacyNcNative('IsPedClimbing', false, ped)
                    local jumping = legacyNcNative('IsPedJumping', false, ped)
                    local onVehicle = legacyNcNative('IsPedOnVehicle', false, ped)
                    local attached = legacyNcNative('IsEntityAttached', false, ped)
                    local enteringVehicle = legacyNcNative('GetVehiclePedIsEntering', 0, ped)
                    local pedType = legacyNcNative('GetPedType', 0, ped)
                    -- Client-side grant mirrors are notification only. Keep measuring and let the
                    -- server suppress the resulting report against its own unforgeable action
                    -- window; trusting this mutable local mirror made both NoClip workers skippable.
                    if dead or legacyNcNative('IsCutscenePlaying', false)
                        or legacyNcNative('IsPlayerSwitchInProgress', false)
                    then
                        resetLegacyNc()
                        legacyNc.ped = ped
                        legacyNc.wasInVehicle = inVehicle
                        return
                    end
                    if legacyNc.ped ~= ped then
                        -- Preserve player-level movement history across a live ped replacement.
                        -- Establish a baseline only for the very first generation; later handles
                        -- must remain comparable to the last trusted world sample.
                        legacyNc.ped = ped
                        legacyNc.wasInVehicle = inVehicle
                        if legacyNc.lastSample == nil then
                            legacyNc.lastSample = coords
                            legacyNc.lastSampleAt = legacyNcNative('GetGameTimer', 0)
                            return
                        end
                    elseif legacyNc.wasInVehicle ~= inVehicle then
                        resetLegacyNc()
                        legacyNc.ped = ped
                        legacyNc.wasInVehicle = inVehicle
                        legacyNc.lastSample = coords
                        legacyNc.lastSampleAt = legacyNcNative('GetGameTimer', 0)
                        return
                    end

                    local groundOk, foundGround, groundZ =
                        Trusted.pcall(privatePinnedNative('GetGroundZFor_3dCoord'), coords.x, coords.y, coords.z, false)
                    if groundOk and foundGround and Trusted.type(groundZ) == 'number' then
                        local calculatedHeight = coords.z - groundZ
                        local heightDifference = Trusted.math.abs(height - calculatedHeight)
                        if heightDifference > 0.75 and not inVehicle and not dead and not onVehicle
                            and not jumping and not climbing and not falling and not ragdoll
                        then
                            legacyNcStrike(
                                'height-bypass',
                                3,
                                LEGACY_NC_CONFIRM_WINDOW_MS,
                                Trusted.string.format(
                                    'Legacy NoClip height bypass (stable difference %.3f)',
                                    heightDifference
                                )
                            )
                        end
                    end

                    if inVehicle and vehicle == 0 and not legacyNcNative('GetPedConfigFlag', false, ped, 62, true) then
                        legacyNcStrike('vehicle-bypass', 2, LEGACY_NC_CONFIRM_WINDOW_MS, 'Legacy NoClip vehicle handle bypass')
                    end
                    if inVehicle and legacyNcNative('GetVehiclePedIsIn', 0, ped, false) == 0 then
                        legacyNcStrike('vehicle-state-bypass', 3, LEGACY_NC_CONFIRM_WINDOW_MS, 'Legacy NoClip vehicle-state bypass')
                    end
                    if falling and not legacyNcNative('GetIsTaskActive', false, ped, 423)
                        and (not runningRagdoll or not ragdoll)
                    then
                        legacyNcStrike('fall-bypass', 3, LEGACY_NC_CONFIRM_WINDOW_MS, 'Legacy NoClip fall-task bypass')
                    end
                    if falling and ragdoll and runningRagdoll and not legacyNcNative('CanPedRagdoll', true, ped) then
                        legacyNcStrike('ragdoll-bypass', 3, LEGACY_NC_CONFIRM_WINDOW_MS, 'Legacy NoClip ragdoll bypass')
                    end
                    if falling and not legacyNcNative('GetPedConfigFlag', true, ped, 76)
                        and (runningRagdoll or ragdoll)
                        and not legacyNcNative('CanPedRagdoll', true, ped)
                    then
                        legacyNcStrike('fall-config-bypass', 3, LEGACY_NC_CONFIRM_WINDOW_MS, 'Legacy NoClip fall/config-flag bypass')
                    end

                    local previous = legacyNc.lastSample
                    local sampleNow = legacyNcNative('GetGameTimer', 0)
                    local sampleSeconds = legacyNc.lastSampleAt > 0
                        and Trusted.math.max(
                            0.001,
                            ((sampleNow - legacyNc.lastSampleAt) % 4294967296) / 1000.0
                        ) or 0
                    local displacement = previous and sampleSeconds > 0
                        and #(coords - previous) / sampleSeconds or 0
                    local exemptAB = inVehicle or dead or falling or jumping or ragdoll or climbing
                        or legacyNcNative('IsPedSwimming', false, ped) or not onFoot or onVehicle
                    if exemptAB then
                        if legacyNc.suspectA > 0 then legacyNc.suspectA = legacyNc.suspectA - 1 end
                        if onVehicle and displacement > 5.0 and speed < 1.5
                            and legacyNcNative('GetClosestVehicle', 0, coords.x, coords.y, coords.z, 8.0, 0, 70) == 0
                        then
                            legacyNcStrike('on-vehicle-bypass', 3, LEGACY_NC_CONFIRM_WINDOW_MS, 'Legacy NoClip on-vehicle spoof')
                        end
                    else
                        if previous and displacement > 5.0 and speed < 1.5 then
                            legacyNc.suspectA = legacyNc.suspectA + 1
                        elseif legacyNc.suspectA > 0 then
                            legacyNc.suspectA = legacyNc.suspectA - 1
                        end
                        if legacyNc.suspectA >= 2 then
                            legacyNc.suspectA = 0
                            legacyNcStrike(
                                'displacement-mismatch', 2, 10000,
                                Trusted.string.format(
                                    'Legacy NoClip displacement mismatch (rate %.1f speed %.2f)',
                                    displacement, speed
                                )
                            )
                        end

                    end
                    legacyNc.lastSample = coords
                    legacyNc.lastSampleAt = sampleNow

                    local now = legacyNcNative('GetGameTimer', 0)
                    local universalExempt = not onFoot or legacyNcNative('IsEntityInWater', false, ped)
                        or legitimateLegacyMovement(ped) or dead
                    local walking = legacyNcNative('IsPedWalking', false, ped)
                        or legacyNcNative('IsPedRunning', false, ped)
                    if universalExempt or not walking then
                        if height < 1.5 then
                            legacyNc.lastSafeCoords = coords
                            legacyNc.lastSafeTime = now
                        end
                        if universalExempt then legacyNc.warns = 0 end
                    else
                        if height > 3.5
                            and (now - legacyNc.lastWarnTime) % 4294967296 >= 1500
                        then
                            legacyNc.warns = legacyNc.warns + 1
                            legacyNc.lastWarnTime = now
                            if legacyNc.warns >= 3 then
                                legacyNc.warns = 0
                                legacyNcStrike(
                                    'universal-height', 2, 15000,
                                    'Legacy universal NoClip height path'
                                )
                            end
                        elseif height < 1.5 then
                            legacyNc.lastSafeCoords = coords
                            legacyNc.lastSafeTime = now
                            legacyNc.warns = 0
                        end

                        if legacyNc.lastSafeCoords then
                            local moved = #(coords - legacyNc.lastSafeCoords)
                            local timeDelta = ((now - legacyNc.lastSafeTime) % 4294967296) / 1000.0
                            local maximumExpected = (speed + 0.5) * timeDelta * 1.3
                            if timeDelta > 0.1 and moved > maximumExpected and moved > 5.0 then
                                legacyNcStrike(
                                    'universal-envelope', 2, 10000,
                                    'Legacy universal NoClip movement envelope'
                                )
                                legacyNc.lastSafeCoords = coords
                                legacyNc.lastSafeTime = now
                                legacyNc.warns = 0
                            end
                        end
                    end

                    local entityAttached = legacyNcNative('GetEntityAttachedTo', 0, ped)
                    if entityAttached > 0
                        and legacyNcNative('IsEntityPositionFrozen', false, ped)
                        and #(coords - legacyNcNative('GetEntityCoords', coords, entityAttached)) < 0.02
                        and legacyNcNative('NetworkGetNetworkIdFromEntity', -1, entityAttached)
                            == legacyNcNative('NetworkGetNetworkIdFromEntity', -2, ped)
                    then
                        legacyNcStrike(
                            'attached-entity', 3, LEGACY_NC_CONFIRM_WINDOW_MS,
                            'Legacy attached-entity NoClip bypass'
                        )
                    end

                    local vehicleStateValid = not inVehicle
                    if inVehicle and vehicle ~= 0 then
                        vehicleStateValid = legacyNcNative('GetPedInVehicleSeat', 0, vehicle, -1) == ped
                            and not dead
                            and legacyNcNative('GetEntitySpeed', 0, vehicle) < 3
                            and legacyNcNative('IsVehicleStopped', false, vehicle)
                            and (
                                not legacyNcNative('IsVehicleOnAllWheels', true, vehicle)
                                or legacyNcNative('IsEntityPositionFrozen', false, vehicle)
                                or legacyNcNative('GetEntityCollisionDisabled', false, vehicle)
                            )
                    end
                    local currentStateValid = vehicleStateValid
                        and not onVehicle
                        and (not falling or speed == 0.0)
                        and not attached
                        and not legacyNcNative('IsCutscenePlaying', false)
                        and pedType ~= 28
                        and (
                            legacyNcNative('IsEntityPositionFrozen', false, ped)
                            or legacyNcNative('GetEntityCollisionDisabled', false, ped)
                            or (height > 4.0 and speed < 1)
                        )
                        and enteringVehicle == 0
                        and not legacyNcNative('IsPedInParachuteFreeFall', false, ped)
                    if legacyNc.lastStateValid and currentStateValid and legacyNc.lastCoords
                        and (Trusted.math.abs(legacyNc.lastSpeed - speed) < 0.05
                            or (speed < 1.2 and legacyNc.lastSpeed < 1.2))
                        and #(legacyNc.lastCoords - coords) > 15
                    then
                        legacyNcStrike(
                            'frozen-collision', 2, LEGACY_NC_CONFIRM_WINDOW_MS,
                            'Legacy frozen/collision-state NoClip displacement'
                        )
                    end
                    legacyNc.lastCoords = coords
                    legacyNc.lastSpeed = speed
                    legacyNc.lastStateValid = currentStateValid
                end)
            end
            commitGameplayDetection('noClipLegacy', cycleOk, cycleError)
            if not noClipActive and clientFullyInitialized then Trusted.Citizen.Wait(8000) end
        end
    end, 'noClipLegacy')
end)()

-- Seal coroutine enrollment synchronously at the literal end of the fused chunk. Every legitimate
-- static Wails thread above has already been handed to the private scheduler wrapper, even though
-- its body will only start after this top-level chunk yields. Deferring this lock through another
-- CreateThread/Wait(0) left one scheduler window in which an already-running executor coroutine
-- could call the still-public wrapper and get its own child entered into WailsCoroutines.
if Trusted.type(Trusted.lockPublicThreadCreation) == 'function' then
    Trusted.lockPublicThreadCreation()
end
