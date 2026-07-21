-- =============================================================================
-- Wails Anticheat — CLIENT (fused)
-- The order in this file is intentional: invoker → main → webrtc → native-watch. The invoker
-- block MUST run first so it snapshots the natives before anything else in this resource's
-- Lua environment can reassign a global variable.
-- Previously: stuff/client/{invoker,main,webrtc}.lua. [4/4] (native-watch) was added later.
-- =============================================================================

-- ----------------------------------------------------------------------------
-- [1/3] Native invoker — MUST run first.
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
-- for security-relevant string ops, call Wails.Native.string.<fn>(s, ...) explicitly.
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
--    reports that to the server as an immediate ban (server `wails:bootstrapCompromised`).
-- ----------------------------------------------------------------------------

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
                QuitGame()
            end
            return
        end
    end
end

Wails = Wails or {}

-- Forward declaration so freezeTable's __newindex (created before the snapshot runs) can close
-- over the tamper reporter that is only wired up *after* the snapshot captured a trusted
-- TriggerServerEvent reference.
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

-- Trusted references captured from the snapshot, immune to later global reassignment.
local trustedTriggerServerEvent = nativeSnapshot.TriggerServerEvent
local trustedGetGameTimer = nativeSnapshot.GetGameTimer
local trustedRawget = nativeSnapshot.rawget
local trustedRawset = nativeSnapshot.rawset

do
    -- Throttle: one report per (context,key) per window; the server still gets the signal, we
    -- just don't emit it thousands of times per frame.
    local lastReportAt = {}
    reportTamper = function(context, key)
        if type(trustedTriggerServerEvent) ~= 'function' then return end
        local now = (type(trustedGetGameTimer) == 'function') and trustedGetGameTimer() or 0
        local id = context .. '|' .. key
        local prev = lastReportAt[id]
        if prev and (now - prev) < 5000 and now ~= 0 then
            return
        end
        lastReportAt[id] = now
        -- pcall so a hostile string metatable / erroring handler can't turn our defensive report
        -- into a client-side crash (which would itself be a bypass). Server: wails:nativeTampered.
        pcall(trustedTriggerServerEvent, 'wails:nativeTampered', context, key)
    end
end

setmetatable(Wails, {
    __newindex = function(t, key, value)
        if key == 'Native' and trustedRawget(t, 'Native') ~= nil then
            if reportTamper then reportTamper('wails-native-slot', 'Native') end
            return
        end
        trustedRawset(t, key, value)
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

-- Keep the trusted native proxy in a local upvalue. A hostile `rawset(Wails, "Native", fake)`
-- bypasses Wails' __newindex guard, but it cannot rewrite this local reference. The watchdog below
-- restores the public slot for later user detections and reports the tamper through the already
-- captured TriggerServerEvent reference.
local Native = Wails.Native
local NATIVE_SLOT_GUARD_INTERVAL_MS = 1000
local trustedReport = nil

Native.CreateThread(function()
    while true do
        Native.Wait(NATIVE_SLOT_GUARD_INTERVAL_MS)
        if trustedRawget(Wails, 'Native') ~= Native then
            trustedRawset(Wails, 'Native', Native)
            if reportTamper then reportTamper('wails-native-slot', 'Native') end
        end
        if trustedReport and trustedRawget(Wails, 'Report') ~= trustedReport then
            trustedRawset(Wails, 'Report', trustedReport)
            if reportTamper then reportTamper('wails-api-slot', 'Report') end
        end
    end
end)

-- ----------------------------------------------------------------------------
-- [2/3] Client main — session token + detection config + report/enabled helpers.
-- ----------------------------------------------------------------------------

Wails.SessionToken = nil
Wails.DetectionConfig = {} -- nothing enabled until the server relays real config from the Panel via wails:init

-- Routed through Wails.Native (see invoker block above) rather than bare globals — a same-
-- environment tamper attempt that wraps/no-ops the bare TriggerServerEvent would otherwise
-- neuter our own reporting pipeline even with the snapshot in place.
Native.RegisterNetEvent('wails:init')
Native.AddEventHandler('wails:init', function(token, config)
    Wails.SessionToken = token
    Wails.DetectionConfig = config
end)

-- A resource restart does not fire playerJoining again for an already connected player.
-- Request a fresh per-player token once this client resource has booted so reporting also
-- works after `restart Wails` without requiring the player to reconnect.
Native.CreateThread(function()
    Native.Wait(0)
    Native.TriggerServerEvent('wails:requestInit')
end)

-- Display-only live telemetry. Some OneSync builds expose speed/ammo/model natives unreliably
-- on the server, so the server may use this authenticated, rate-limited snapshot as a fallback
-- for the Panel's live player card. This is never used as an anti-cheat signal.
Native.CreateThread(function()
    while true do
        Native.Wait(1000)
        if Wails.SessionToken then
            Native.pcall(function()
                local ped = PlayerPedId()
                local weaponHash = GetSelectedPedWeapon(ped)
                local state = {
                    speed = GetEntitySpeed(ped),
                    weapon = tostring(weaponHash),
                    ammo = GetAmmoInPedWeapon(ped, weaponHash),
                    vehicle = false,
                }
                if IsPedInAnyVehicle(ped, false) then
                    local vehicle = GetVehiclePedIsIn(ped, false)
                    if vehicle and vehicle ~= 0 then
                        state.vehicle = {
                            model = tostring(GetEntityModel(vehicle)),
                            speed = GetEntitySpeed(vehicle),
                            health = GetEntityHealth(vehicle),
                        }
                    end
                end
                Native.TriggerServerEvent(
                    'wails:reportLiveState',
                    Wails.SessionToken,
                    Native.json.encode(state)
                )
            end)
        end
    end
end)

--- Reports a confirmed detection to the server for validation + banning.
--- @param detectionType string one of the categories from CLAUDE.md (e.g. "Teleport", "NoClip")
--- @param reason string human-readable reason shown in the Panel's ban list
function Wails.Report(detectionType, reason)
    if not Wails.SessionToken then return end
    Native.TriggerServerEvent('wails:reportDetection', Wails.SessionToken, detectionType, reason)
end
trustedReport = Wails.Report

--- Detections should check this before running their loop body, so a Panel-side toggle
--- (delivered at auth handshake) actually disables them without a resource restart.
function Wails.IsEnabled(detectionType)
    return Wails.DetectionConfig[detectionType] == true
end

-- ----------------------------------------------------------------------------
-- [3/3] Client WebRTC glue — thin relay between the NUI page (web/ui.js) and the
-- server webrtc section. Never touches the WebRTC/WebGL logic itself, just moves
-- JSON both directions across the NUI boundary. Routed through Wails.Native.
-- ----------------------------------------------------------------------------

Native.RegisterNUICallback('webrtc_event', function(data, cb)
    Native.TriggerServerEvent('wails:webrtc:clientEvent', data.eventType, Native.json.encode(data.data))
    cb({ success = true })
end)

-- Evidence clips are created by the NUI's local ring buffer only after the server asks for a
-- capture as part of a pending ban. The NUI never receives a target player id: FXServer's event
-- `source` remains the authoritative identity on the server-side upload path.
-- Note: this can only ever confirm that TriggerServerEvent was actually called, not that FXServer
-- accepted the resulting network event - a payload big enough to overflow the reliable-event size
-- ceiling still fires this callback with success = true, since that failure happens beneath Lua's
-- visibility (see Wails/CLAUDE.md's evidence-upload debugging history). What this DOES fix: the
-- callback used to report success = true unconditionally even when the `if` below was false and
-- TriggerServerEvent was never called at all (no SessionToken yet, or a malformed NUI payload) -
-- ui.js had no way to tell "sent, might have been dropped" apart from "never sent", which cost
-- real debugging time chasing the wrong half of the pipeline.
Native.RegisterNUICallback('evidence_upload', function(data, cb)
    if not Wails.SessionToken then
        cb({ success = false, error = 'no_session_token' })
        return
    end
    if type(data) ~= 'table' then
        cb({ success = false, error = 'invalid_payload' })
        return
    end
    Native.TriggerServerEvent('wails:evidence:upload', Wails.SessionToken, Native.json.encode(data))
    cb({ success = true })
end)

Native.RegisterNetEvent('wails:evidence:capture')
Native.AddEventHandler('wails:evidence:capture', function(captureId)
    Native.SendNUIMessage({ type = 'capture_evidence', data = { captureId = captureId } })
end)

Native.RegisterNetEvent('wails:webrtc:startStream')
Native.AddEventHandler('wails:webrtc:startStream', function(dataJson)
    local ok, data = Native.pcall(Native.json.decode, dataJson)
    if not ok then return end
    Native.SendNUIMessage({ type = 'start_stream', data = { streamId = data.streamId, iceServers = data.iceServers } })
end)

Native.RegisterNetEvent('wails:webrtc:offer')
Native.AddEventHandler('wails:webrtc:offer', function(dataJson)
    local ok, data = Native.pcall(Native.json.decode, dataJson)
    if not ok then return end
    Native.SendNUIMessage({ type = 'webrtc_offer', data = { offer = data.offer, streamId = data.streamId } })
end)

Native.RegisterNetEvent('wails:webrtc:iceCandidate')
Native.AddEventHandler('wails:webrtc:iceCandidate', function(dataJson)
    local ok, data = Native.pcall(Native.json.decode, dataJson)
    if not ok then return end
    Native.SendNUIMessage({ type = 'webrtc_ice_candidate', data = { candidate = data.candidate, streamId = data.streamId } })
end)

Native.RegisterNetEvent('wails:webrtc:stopStream')
Native.AddEventHandler('wails:webrtc:stopStream', function(dataJson)
    local ok, data = Native.pcall(Native.json.decode, dataJson)
    if not ok then return end
    Native.SendNUIMessage({ type = 'stop_stream', data = { streamId = data.streamId } })
end)

-- ----------------------------------------------------------------------------
-- [4/4] Native value watcher — Panel-triggered, admin/dev-only diagnostic tool.
--
-- Watches a large, best-effort list of read-only client-side Is*/Get*(ped/player) natives and
-- reports every value CHANGE (not every value) to the server — e.g. IsPedFalling flipping
-- false -> true. This client NEVER starts watching itself: it only ever runs after the server
-- targets it with wails:nativeWatch:setEnabled, which the server only ever sends in response to a
-- Panel action gated there to Wails staff/admin (see server.lua's native-watch section).
--
-- GAME NATIVE READS ARE BARE GLOBALS, NOT Wails.Native — this differs from the rest of this file
-- and needs its own explanation. FiveM's CFX-framework functions (TriggerServerEvent, CreateThread,
-- RegisterNetEvent, etc.) really are literal, pre-existing keys in `_G` at boot, so the [1/3]
-- invoker's `pairs(_G)` snapshot genuinely captures and freezes them — Wails.Native works for those.
-- GTA5 GAME natives (IsPedFalling, GetEntityHealth, etc.) are NOT: FiveM resolves them through a
-- metatable `__index` on `_G` that computes/looks up the native on demand, so they never show up as
-- an enumerable key `pairs(_G)` can see — confirmed empirically (native-watch first shipped calling
-- these through Wails.Native and reported 0/57 available; server.lua's readPlayerState has always
-- called the exact same kind of native as a bare global and works fine). Wails.Native therefore
-- provides NO protection for game natives either way — it's not a security regression to call them
-- bare here, it matches the trust level server.lua's own OneSync reads already have. The REPORT
-- TRANSPORT below (Wails.Native.TriggerServerEvent / Wails.Native.json.encode) stays routed through
-- Wails.Native, since those genuinely are snapshot-protected CFX functions.
--
-- Single-context (ped, playerId) natives only — no arbitrary/unknown arguments, so nothing here can
-- reference an invalid handle and crash the client. A couple of natives that need one extra FIXED
-- constant (e.g. IsPedArmed's weapon-type bitmask) are wrapped the same way. Best-effort: some of
-- these may not exist on a given build; buildAvailableNativeWatchList() below silently drops any
-- entry whose native isn't a function at watch-start, and every call is still pcall-guarded on top
-- of that (a wrong signature just means that one entry never contributes a value, never a crash).
local NATIVE_WATCH_LIST = {
    -- Movement / locomotion
    { name = 'IsPedFalling', call = function(ctx) return IsPedFalling(ctx.ped) end },
    { name = 'IsPedRagdoll', call = function(ctx) return IsPedRagdoll(ctx.ped) end },
    { name = 'IsPedRunning', call = function(ctx) return IsPedRunning(ctx.ped) end },
    { name = 'IsPedSprinting', call = function(ctx) return IsPedSprinting(ctx.ped) end },
    { name = 'IsPedStrafing', call = function(ctx) return IsPedStrafing(ctx.ped) end },
    { name = 'IsPedWalking', call = function(ctx) return IsPedWalking(ctx.ped) end },
    { name = 'IsPedStopped', call = function(ctx) return IsPedStopped(ctx.ped) end },
    { name = 'IsPedSwimming', call = function(ctx) return IsPedSwimming(ctx.ped) end },
    { name = 'IsPedSwimmingUnderWater', call = function(ctx) return IsPedSwimmingUnderWater(ctx.ped) end },
    { name = 'IsPedJumping', call = function(ctx) return IsPedJumping(ctx.ped) end },
    { name = 'IsPedDiving', call = function(ctx) return IsPedDiving(ctx.ped) end },
    { name = 'IsPedClimbing', call = function(ctx) return IsPedClimbing(ctx.ped) end },
    { name = 'IsPedVaulting', call = function(ctx) return IsPedVaulting(ctx.ped) end },
    { name = 'IsPedOnFoot', call = function(ctx) return IsPedOnFoot(ctx.ped) end },
    { name = 'IsPedOnVehicle', call = function(ctx) return IsPedOnVehicle(ctx.ped) end },
    { name = 'IsPedInParachuteFreeFall', call = function(ctx) return IsPedInParachuteFreeFall(ctx.ped) end },
    { name = 'IsPedInFlyingVehicle', call = function(ctx) return IsPedInFlyingVehicle(ctx.ped) end },
    { name = 'IsPedDucking', call = function(ctx) return IsPedDucking(ctx.ped) end },
    { name = 'IsPedGettingUp', call = function(ctx) return IsPedGettingUp(ctx.ped) end },
    { name = 'IsPedGettingIntoAVehicle', call = function(ctx) return IsPedGettingIntoAVehicle(ctx.ped) end },

    -- Combat / weapon state
    { name = 'IsPedShooting', call = function(ctx) return IsPedShooting(ctx.ped) end },
    { name = 'IsPedReloading', call = function(ctx) return IsPedReloading(ctx.ped) end },
    { name = 'IsPedInMeleeCombat', call = function(ctx) return IsPedInMeleeCombat(ctx.ped) end },
    { name = 'IsPedDoingDriveby', call = function(ctx) return IsPedDoingDriveby(ctx.ped) end },
    { name = 'IsPedAimingFromCover', call = function(ctx) return IsPedAimingFromCover(ctx.ped) end },
    { name = 'IsPedInCover', call = function(ctx) return IsPedInCover(ctx.ped) end },
    { name = 'IsPedArmed', call = function(ctx) return IsPedArmed(ctx.ped, 7) end }, -- 7 = all weapon types bitmask
    { name = 'IsPedCurrentWeaponSilenced', call = function(ctx) return IsPedCurrentWeaponSilenced(ctx.ped) end },
    { name = 'IsPedGoingIntoCover', call = function(ctx) return IsPedGoingIntoCover(ctx.ped) end },
    { name = 'IsPlayerFreeAiming', call = function(ctx) return IsPlayerFreeAiming(ctx.playerId) end },
    { name = 'IsPlayerTargettingAnything', call = function(ctx) return IsPlayerTargettingAnything(ctx.playerId) end },

    -- Health / status
    { name = 'IsPedDeadOrDying', call = function(ctx) return IsPedDeadOrDying(ctx.ped, true) end },
    { name = 'IsEntityDead', call = function(ctx) return IsEntityDead(ctx.ped) end },
    { name = 'IsPedFatallyInjured', call = function(ctx) return IsPedFatallyInjured(ctx.ped) end },
    { name = 'IsPedInjured', call = function(ctx) return IsPedInjured(ctx.ped) end },
    { name = 'IsPedHuman', call = function(ctx) return IsPedHuman(ctx.ped) end },
    { name = 'IsPedCuffed', call = function(ctx) return IsPedCuffed(ctx.ped) end },
    { name = 'IsPedBeingArrested', call = function(ctx) return IsPedBeingArrested(ctx.ped) end },
    { name = 'IsPedBeingJacked', call = function(ctx) return IsPedBeingJacked(ctx.ped) end },
    { name = 'IsPedJacking', call = function(ctx) return IsPedJacking(ctx.ped) end },
    { name = 'IsEntityInvincible', call = function(ctx) return IsEntityInvincible(ctx.ped) end },

    -- Vehicle-related
    { name = 'IsPedInAnyVehicle', call = function(ctx) return IsPedInAnyVehicle(ctx.ped, false) end },
    { name = 'IsPedInAnyPoliceVehicle', call = function(ctx) return IsPedInAnyPoliceVehicle(ctx.ped) end },
    { name = 'IsPedInAnyHeli', call = function(ctx) return IsPedInAnyHeli(ctx.ped) end },
    { name = 'IsPedInAnyPlane', call = function(ctx) return IsPedInAnyPlane(ctx.ped) end },
    { name = 'IsPedInAnyBoat', call = function(ctx) return IsPedInAnyBoat(ctx.ped) end },
    { name = 'IsPedInAnySub', call = function(ctx) return IsPedInAnySub(ctx.ped) end },
    { name = 'IsPedInAnyTaxi', call = function(ctx) return IsPedInAnyTaxi(ctx.ped) end },
    { name = 'IsPedHangingOnToVehicle', call = function(ctx) return IsPedHangingOnToVehicle(ctx.ped) end },
    { name = 'IsPedOnMount', call = function(ctx) return IsPedOnMount(ctx.ped) end },

    -- Camera (client-only — no server equivalent, still useful telemetry)
    { name = 'IsAimCamActive', call = function() return IsAimCamActive() end },
    { name = 'IsFirstPersonAimCamActive', call = function() return IsFirstPersonAimCamActive() end },
    { name = 'IsGameplayCamRendering', call = function() return IsGameplayCamRendering() end },

    -- Numeric getters (still worth diffing on change)
    { name = 'GetEntityHealth', call = function(ctx) return GetEntityHealth(ctx.ped) end },
    { name = 'GetPedArmour', call = function(ctx) return GetPedArmour(ctx.ped) end },
    { name = 'GetEntitySpeed', call = function(ctx) return GetEntitySpeed(ctx.ped) end },
    { name = 'GetSelectedPedWeapon', call = function(ctx) return tostring(GetSelectedPedWeapon(ctx.ped)) end },
}

local NATIVE_WATCH_INTERVAL_MS = 250
local NATIVE_WATCH_DEBUG = false

local nativeWatchAvailable = nil -- built lazily on first start; entries confirmed to exist on this build
local nativeWatchBaseline = {}
local nativeWatchRunning = false
local nativeWatchTickCount = 0

local function buildAvailableNativeWatchList()
    local available = {}
    local missing = {}
    for _, entry in ipairs(NATIVE_WATCH_LIST) do
        -- Bare global lookup by name (_G[name]), NOT Wails.Native — see the NATIVE_WATCH_LIST
        -- header comment above for why game natives are never present in the Wails.Native snapshot.
        -- `_G[name]` triggers the exact same metatable-backed native resolution a literal bare
        -- reference would, so this correctly reports availability for FiveM's dynamically-resolved
        -- game natives.
        if type(_G[entry.name]) == 'function' then
            table.insert(available, entry)
        else
            table.insert(missing, entry.name)
        end
    end
    -- Diagnostic, not gated behind DEV: this only prints once per watch session (not a hot loop),
    -- and the count is the single most useful signal if native-watch ever reports nothing.
    print(('^3[Wails]^7 native-watch: %d/%d natives available'):format(#available, #NATIVE_WATCH_LIST))
    if #missing > 0 then
        print('^3[Wails]^7 native-watch: unavailable -> ' .. table.concat(missing, ', '))
    end
    return available
end

Native.RegisterNetEvent('wails:nativeWatch:setEnabled')
Native.AddEventHandler('wails:nativeWatch:setEnabled', function(enabled)
    if not enabled then
        nativeWatchRunning = false
        return
    end
    if nativeWatchRunning then return end -- already running

    nativeWatchRunning = true
    nativeWatchBaseline = {}
    nativeWatchTickCount = 0
    if not nativeWatchAvailable then
        nativeWatchAvailable = buildAvailableNativeWatchList()
    end

    Native.CreateThread(function()
        while nativeWatchRunning do
            Native.Wait(NATIVE_WATCH_INTERVAL_MS)
            nativeWatchTickCount = nativeWatchTickCount + 1

            -- pcall around the whole tick: a single misbehaving native/metatable must not be able
            -- to kill this loop (or, worse, propagate into an uncaught client-side error).
            local tickOk, tickError = Native.pcall(function()
                -- PlayerPedId/PlayerId are game natives too (bare, same reasoning as the watch list).
                local ctx = { ped = PlayerPedId(), playerId = PlayerId() }
                local changes = {}
                local callErrors = 0
                for _, entry in ipairs(nativeWatchAvailable) do
                    local callOk, value = Native.pcall(entry.call, ctx)
                    if callOk then
                        local prev = nativeWatchBaseline[entry.name]
                        if prev == nil then
                            nativeWatchBaseline[entry.name] = value -- first read: capture baseline only, no noisy nil->value report
                        elseif value ~= prev then
                            table.insert(changes, { native = entry.name, from = prev, to = value })
                            nativeWatchBaseline[entry.name] = value
                        end
                    elseif NATIVE_WATCH_DEBUG then
                        callErrors = callErrors + 1
                    end
                end
                if NATIVE_WATCH_DEBUG and (nativeWatchTickCount == 1 or #changes > 0 or callErrors > 0) then
                    print(('^3[Wails]^7 native-watch tick=%d ped=%s changes=%d callErrors=%d'):format(
                        nativeWatchTickCount, tostring(ctx.ped), #changes, callErrors
                    ))
                end
                if #changes > 0 and Wails.SessionToken then
                    if NATIVE_WATCH_DEBUG then
                        print(('^3[Wails]^7 native-watch sending %d change(s)'):format(#changes))
                    end
                    Native.TriggerServerEvent('wails:reportNativeWatch', Wails.SessionToken, Native.json.encode(changes))
                elseif #changes > 0 and NATIVE_WATCH_DEBUG then
                    print('^3[Wails]^7 native-watch has changes but no session token')
                end
            end)
            if NATIVE_WATCH_DEBUG and not tickOk then
                print(('^1[Wails]^7 native-watch tick failed: %s'):format(tostring(tickError)))
            end
        end
    end)
end)
