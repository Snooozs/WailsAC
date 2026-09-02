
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
local function callPinnedWatchNative(name, ...)
    local fn = protectedDynamicFunctions[name]
    if Trusted.type(fn) ~= 'function' then return nil end
    return fn(...)
end

local NATIVE_WATCH_LIST = {
    -- Movement / locomotion
    { name = 'IsPedFalling', call = function(ctx) return callPinnedWatchNative('IsPedFalling', ctx.ped) end },
    { name = 'IsPedRagdoll', call = function(ctx) return callPinnedWatchNative('IsPedRagdoll', ctx.ped) end },
    { name = 'IsPedRunning', call = function(ctx) return callPinnedWatchNative('IsPedRunning', ctx.ped) end },
    { name = 'IsPedSprinting', call = function(ctx) return callPinnedWatchNative('IsPedSprinting', ctx.ped) end },
    { name = 'IsPedStrafing', call = function(ctx) return callPinnedWatchNative('IsPedStrafing', ctx.ped) end },
    { name = 'IsPedWalking', call = function(ctx) return callPinnedWatchNative('IsPedWalking', ctx.ped) end },
    { name = 'IsPedStopped', call = function(ctx) return callPinnedWatchNative('IsPedStopped', ctx.ped) end },
    { name = 'IsPedSwimming', call = function(ctx) return callPinnedWatchNative('IsPedSwimming', ctx.ped) end },
    { name = 'IsPedSwimmingUnderWater', call = function(ctx) return callPinnedWatchNative('IsPedSwimmingUnderWater', ctx.ped) end },
    { name = 'IsPedJumping', call = function(ctx) return callPinnedWatchNative('IsPedJumping', ctx.ped) end },
    { name = 'IsPedDiving', call = function(ctx) return callPinnedWatchNative('IsPedDiving', ctx.ped) end },
    { name = 'IsPedClimbing', call = function(ctx) return callPinnedWatchNative('IsPedClimbing', ctx.ped) end },
    { name = 'IsPedVaulting', call = function(ctx) return callPinnedWatchNative('IsPedVaulting', ctx.ped) end },
    { name = 'IsPedOnFoot', call = function(ctx) return callPinnedWatchNative('IsPedOnFoot', ctx.ped) end },
    { name = 'IsPedOnVehicle', call = function(ctx) return callPinnedWatchNative('IsPedOnVehicle', ctx.ped) end },
    { name = 'IsPedInParachuteFreeFall', call = function(ctx) return callPinnedWatchNative('IsPedInParachuteFreeFall', ctx.ped) end },
    { name = 'IsPedInFlyingVehicle', call = function(ctx) return callPinnedWatchNative('IsPedInFlyingVehicle', ctx.ped) end },
    { name = 'IsPedDucking', call = function(ctx) return callPinnedWatchNative('IsPedDucking', ctx.ped) end },
    { name = 'IsPedGettingUp', call = function(ctx) return callPinnedWatchNative('IsPedGettingUp', ctx.ped) end },
    { name = 'IsPedGettingIntoAVehicle', call = function(ctx) return callPinnedWatchNative('IsPedGettingIntoAVehicle', ctx.ped) end },

    -- Combat / weapon state
    { name = 'IsPedShooting', call = function(ctx) return callPinnedWatchNative('IsPedShooting', ctx.ped) end },
    { name = 'IsPedReloading', call = function(ctx) return callPinnedWatchNative('IsPedReloading', ctx.ped) end },
    { name = 'IsPedInMeleeCombat', call = function(ctx) return callPinnedWatchNative('IsPedInMeleeCombat', ctx.ped) end },
    { name = 'IsPedDoingDriveby', call = function(ctx) return callPinnedWatchNative('IsPedDoingDriveby', ctx.ped) end },
    { name = 'IsPedAimingFromCover', call = function(ctx) return callPinnedWatchNative('IsPedAimingFromCover', ctx.ped) end },
    { name = 'IsPedInCover', call = function(ctx) return callPinnedWatchNative('IsPedInCover', ctx.ped) end },
    { name = 'IsPedArmed', call = function(ctx) return callPinnedWatchNative('IsPedArmed', ctx.ped, 7) end }, -- 7 = all weapon types bitmask
    { name = 'IsPedCurrentWeaponSilenced', call = function(ctx) return callPinnedWatchNative('IsPedCurrentWeaponSilenced', ctx.ped) end },
    { name = 'IsPedGoingIntoCover', call = function(ctx) return callPinnedWatchNative('IsPedGoingIntoCover', ctx.ped) end },
    { name = 'IsPlayerFreeAiming', call = function(ctx) return callPinnedWatchNative('IsPlayerFreeAiming', ctx.playerId) end },
    { name = 'IsPlayerTargettingAnything', call = function(ctx) return callPinnedWatchNative('IsPlayerTargettingAnything', ctx.playerId) end },

    -- Health / status
    { name = 'IsPedDeadOrDying', call = function(ctx) return callPinnedWatchNative('IsPedDeadOrDying', ctx.ped, true) end },
    { name = 'IsEntityDead', call = function(ctx) return callPinnedWatchNative('IsEntityDead', ctx.ped) end },
    { name = 'IsPedFatallyInjured', call = function(ctx) return callPinnedWatchNative('IsPedFatallyInjured', ctx.ped) end },
    { name = 'IsPedInjured', call = function(ctx) return callPinnedWatchNative('IsPedInjured', ctx.ped) end },
    { name = 'IsPedHuman', call = function(ctx) return callPinnedWatchNative('IsPedHuman', ctx.ped) end },
    { name = 'IsPedCuffed', call = function(ctx) return callPinnedWatchNative('IsPedCuffed', ctx.ped) end },
    { name = 'IsPedBeingArrested', call = function(ctx) return callPinnedWatchNative('IsPedBeingArrested', ctx.ped) end },
    { name = 'IsPedBeingJacked', call = function(ctx) return callPinnedWatchNative('IsPedBeingJacked', ctx.ped) end },
    { name = 'IsPedJacking', call = function(ctx) return callPinnedWatchNative('IsPedJacking', ctx.ped) end },
    { name = 'IsEntityInvincible', call = function(ctx) return callPinnedWatchNative('IsEntityInvincible', ctx.ped) end },

    -- Vehicle-related
    { name = 'IsPedInAnyVehicle', call = function(ctx) return callPinnedWatchNative('IsPedInAnyVehicle', ctx.ped, false) end },
    { name = 'IsPedInAnyPoliceVehicle', call = function(ctx) return callPinnedWatchNative('IsPedInAnyPoliceVehicle', ctx.ped) end },
    { name = 'IsPedInAnyHeli', call = function(ctx) return callPinnedWatchNative('IsPedInAnyHeli', ctx.ped) end },
    { name = 'IsPedInAnyPlane', call = function(ctx) return callPinnedWatchNative('IsPedInAnyPlane', ctx.ped) end },
    { name = 'IsPedInAnyBoat', call = function(ctx) return callPinnedWatchNative('IsPedInAnyBoat', ctx.ped) end },
    { name = 'IsPedInAnySub', call = function(ctx) return callPinnedWatchNative('IsPedInAnySub', ctx.ped) end },
    { name = 'IsPedInAnyTaxi', call = function(ctx) return callPinnedWatchNative('IsPedInAnyTaxi', ctx.ped) end },
    { name = 'IsPedHangingOnToVehicle', call = function(ctx) return callPinnedWatchNative('IsPedHangingOnToVehicle', ctx.ped) end },
    { name = 'IsPedOnMount', call = function(ctx) return callPinnedWatchNative('IsPedOnMount', ctx.ped) end },

    -- Camera (client-only — no server equivalent, still useful telemetry)
    { name = 'IsAimCamActive', call = function() return callPinnedWatchNative('IsAimCamActive') end },
    { name = 'IsFirstPersonAimCamActive', call = function() return callPinnedWatchNative('IsFirstPersonAimCamActive') end },
    { name = 'IsGameplayCamRendering', call = function() return callPinnedWatchNative('IsGameplayCamRendering') end },

    -- Numeric getters (still worth diffing on change)
    { name = 'GetEntityHealth', call = function(ctx) return callPinnedWatchNative('GetEntityHealth', ctx.ped) end },
    { name = 'GetPedArmour', call = function(ctx) return callPinnedWatchNative('GetPedArmour', ctx.ped) end },
    { name = 'GetEntitySpeed', call = function(ctx) return callPinnedWatchNative('GetEntitySpeed', ctx.ped) end },
    { name = 'GetSelectedPedWeapon', call = function(ctx)
        return Trusted.tostring(callPinnedWatchNative('GetSelectedPedWeapon', ctx.ped))
    end },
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
            local tickOk, tickError = Trusted.pcall(function()
                -- PlayerPedId/PlayerId are game natives too (bare, same reasoning as the watch list).
                local ctx = {
                    ped = protectedDynamicFunctions.PlayerPedId(),
                    playerId = protectedDynamicFunctions.PlayerId(),
                }
                local changes = {}
                local pending = nativeWatchBaseline.__pending
                local callErrors = 0
                for _, entry in Trusted.ipairs(nativeWatchAvailable) do
                    local callOk, value = Trusted.pcall(entry.call, ctx)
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
                        for _ = 1, count do Trusted.table.remove(pending, 1) end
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
            end)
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
