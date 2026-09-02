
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
    }

    -- Every variant below reads a single sample and bans on it. That is only defensible while the
    -- ped is in steady state: a spawn, a respawn, a character switch and a vehicle exit all pass
    -- through transitional task/flag combinations that are indistinguishable from the cheat
    -- signatures here (a landing ped is falling, running a ragdoll task and not ragdolling; a
    -- framework-frozen spawn ped is falling with zero velocity). Those transitions produced real
    -- bans on legitimate ESX joins. Arm a settle window whenever the ped leaves steady state and
    -- evaluate nothing until it is back, instead of weakening the individual predicates.
    local SETTLE_MS = 8000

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
            Trusted.math.random(1900, 2100)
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
                if privatePinnedNative('IsPedFalling')(ped) and not privatePinnedNative('GetIsTaskActive')(ped, 423) then
                    trustedBanPlayer('NoClip', 'Player tried to use noclip (V6)')
                end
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
                if (privatePinnedNative('IsPedRunning')(ped) or privatePinnedNative('IsPedWalking')(ped))
                    and privatePinnedNative('IsPedFalling')(ped) and privatePinnedNative('IsPedRagdoll')(ped)
                    and privatePinnedNative('IsPedRunningRagdollTask')(ped)
                    and privatePinnedNative('CanPedRagdoll')(ped)
                then
                    trustedBanPlayer('NoClip', 'Player tried to use noclip (V10 / Eulen)')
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
