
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
