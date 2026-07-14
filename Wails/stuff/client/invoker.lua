-- Native invoker: MUST be the first client script loaded (see fxmanifest.lua's client_scripts
-- order), before any other Wails file, so this snapshot runs before anything else in this
-- resource's Lua environment has a chance to reassign a global.
--
-- Snapshots every global FUNCTION *and* every global TABLE (Lua's own string/table/math/os/
-- debug libraries, FiveM/CitizenFX framework tables like Citizen/json, etc.) available at this
-- exact moment into Wails.Native, then freezes all of it: an already-captured function can't be
-- overwritten, an already-captured table's own members can't be overwritten either (one level
-- deep — matches how these libraries are actually shaped, e.g. string.format), and the
-- Wails.Native slot itself can't be replaced wholesale. All later Wails code calls natives via
-- Wails.Native.X(...) / Wails.Native.string.format(...) instead of the bare global.
--
-- Capturing tables by *reference* alone (without also freezing their contents) would not be
-- enough: `_G.string = nil` doesn't touch the table object our cache still points to, so a
-- bare reference survives that — but `string.format = function() return "" end` mutates the
-- SAME table object we hold a reference to, so a bare reference alone does NOT survive that.
-- Freezing each captured table's members closes that gap too — but ONLY for a hand-picked
-- allowlist of known-static standard-library tables (string/table/math/os/debug/json/utf8/
-- coroutine). FiveM has special *dynamic* proxy globals (Entity, Player, GlobalState,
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
-- `:format`/`:gsub`/etc. colon-call in the codebase still routes through the real `string`
-- table and stays vulnerable to in-place mutation of `string.format`. This is Lua-inherent and
-- cannot be closed from inside this file — the mitigation is: don't rely on colon-call sugar
-- for security-relevant string ops, call Wails.Native.string.<fn>(s, ...) explicitly. (That is
-- why the debug print at the bottom of this file no longer uses `(...):format(...)`.)
--
-- WHAT THIS PROTECTS AGAINST: something else running in THIS resource's own Lua environment
-- reassigning a bare global, nil-ing out a whole library table, or mutating a library table's
-- members in place — as long as it happens *after* this file's first tick, and as long as our
-- own code actually calls through Wails.Native instead of the bare global (see below for the
-- real, concrete gap that turned up: our own Wails.Report was calling bare TriggerServerEvent).
-- Every blocked overwrite is ALSO reported to the server as a tamper signal (see reportTamper
-- below) instead of being swallowed silently — a legit resource never tries to overwrite an
-- already-frozen native, so an attempt is itself high-signal.
--
-- WHAT THIS DOES NOT PROTECT AGAINST:
-- 1. An external, DLL-injected mod menu hooking the actual native dispatch below the Lua VM.
--    If that dispatch is hooked, Wails.Native.GetEntityHealth still calls through the exact
--    same hooked path and gets the exact same spoofed value. No Lua-level defense reaches that
--    — the real mitigation is server-authoritative cross-checking (the server's own native
--    calls run in the dedicated server process, unreachable from a client-side mod menu) — see
--    stuff/server/live-state.lua, which already does this via OneSync.
-- 2. Tampering that happens *before* this file's first tick — e.g. if whatever injection
--    mechanism can run arbitrary Lua inside this resource's environment manages to run before
--    our very first line, it could nil out setmetatable/pairs/etc. before we ever get to use
--    them, in which case our own snapshot loop below would fail. The guard immediately below
--    doesn't just log that: it reports it to the server as an immediate ban (stuff/server/
--    main.lua's `wails:bootstrapCompromised` handler, no session-token check needed since none
--    has been issued yet at this point — `source` on the server side is always the real
--    connection regardless, so this can only ever ban the actual player who triggered it).
--    Finding a core Lua primitive already broken this early has no innocent explanation, so
--    this is the one signal in this file that acts immediately instead of just informing later
--    code. Uses the bare TriggerServerEvent global, not Wails.Native — the snapshot hasn't run
--    yet at this point, there is nothing else to call through. TriggerServerEvent is itself in
--    the required-primitives list: if it's the thing that got nil'd, we can't report through it,
--    so falling through the guard would crash the report path instead of reporting — checking it
--    up front lets us at least fail loudly on the same tick rather than throwing mid-report.

do
    local requiredPrimitives = { 'setmetatable', 'pairs', 'next', 'rawget', 'type', 'ipairs', 'TriggerServerEvent' }
    for i = 1, #requiredPrimitives do
        local name = requiredPrimitives[i]
        if type(_G[name]) ~= 'function' then
            -- If TriggerServerEvent itself is the broken primitive we can't report it; fail loud.
            if type(TriggerServerEvent) == 'function' then
                TriggerServerEvent('wails:bootstrapCompromised', name)
            else
                error('[Wails] bootstrap compromised: core primitive missing (' .. tostring(name) .. ')')
            end
            return
        end
    end
end

Wails = Wails or {}

-- Forward declaration so freezeTable's __newindex (created before the snapshot runs) can close
-- over the tamper reporter that is only wired up *after* the snapshot captured a trusted
-- TriggerServerEvent reference. The closures are defined now but never *invoked* until a runtime
-- overwrite attempt, by which point reportTamper is assigned — so the upvalue is live in time.
local reportTamper

local function freezeTable(source)
    local backing = {}
    for k, v in pairs(source) do backing[k] = v end
    return setmetatable({}, {
        __index = backing,
        __newindex = function(_, key, value)
            if backing[key] == nil then
                backing[key] = value
            elseif reportTamper then
                reportTamper('table-member', tostring(key))
            end
        end,
        __metatable = false,
        __pairs = function() return next, backing, nil end,
    })
end

local DEEP_FREEZE_TABLES = {
    string = true, table = true, math = true, os = true, debug = true,
    json = true, utf8 = true, coroutine = true,
}

local nativeSnapshot = {}
for name, value in pairs(_G) do
    local kind = type(value)
    if name ~= 'Wails' and name ~= '_G' then
        if kind == 'function' then
            nativeSnapshot[name] = value
        elseif kind == 'table' then
            nativeSnapshot[name] = DEEP_FREEZE_TABLES[name] and freezeTable(value) or value
        end
    end
end

-- Trusted references captured from the snapshot, immune to later global reassignment. Used only
-- by the tamper reporter so that a blocked overwrite can still phone home even if the attacker
-- has meanwhile re-pointed the bare _G.TriggerServerEvent at a no-op.
local trustedTriggerServerEvent = nativeSnapshot.TriggerServerEvent
local trustedGetGameTimer = nativeSnapshot.GetGameTimer

do
    -- Throttle: a mutation attempt inside a tight loop must not turn our own reporter into a
    -- self-inflicted event flood. One report per (context,key) per window; the server still gets
    -- the signal, we just don't emit it thousands of times per frame.
    local WINDOW_MS = 5000
    local lastReportAt = {}
    reportTamper = function(context, key)
        if type(trustedTriggerServerEvent) ~= 'function' then return end
        local now = (type(trustedGetGameTimer) == 'function') and trustedGetGameTimer() or 0
        local id = context .. '|' .. key
        local prev = lastReportAt[id]
        if prev and (now - prev) < WINDOW_MS and now ~= 0 then
            return
        end
        lastReportAt[id] = now
        -- pcall so a hostile string metatable / erroring handler can't turn our defensive report
        -- into a client-side crash (which would itself be a bypass: kill the reporter, kill the
        -- signal). Server handler: stuff/server/main.lua `wails:nativeTampered`.
        pcall(trustedTriggerServerEvent, 'wails:nativeTampered', context, key)
    end
end

setmetatable(Wails, {
    __newindex = function(t, key, value)
        if key == 'Native' and rawget(t, 'Native') ~= nil then
            if reportTamper then reportTamper('wails-native-slot', 'Native') end
            return
        end
        rawset(t, key, value)
    end,
})
Wails.Native = setmetatable({}, {
    __index = nativeSnapshot,
    __newindex = function(_, key, value)
        if nativeSnapshot[key] == nil then
            nativeSnapshot[key] = value
        elseif reportTamper then
            reportTamper('native', tostring(key))
        end
    end,
    __metatable = false,
    __pairs = function() return next, nativeSnapshot, nil end,
})

CreateThread(function()
    local count = 0
    for _ in pairs(nativeSnapshot) do count = count + 1 end
    -- Explicit Wails.Native.string.format call, NOT colon-call sugar — see the "method-call
    -- syntax bypasses the string freeze" note in the header.
    print(Wails.Native.string.format('^2[Wails]^7 Native invoker: captured and froze %d global functions/tables', count))
end)