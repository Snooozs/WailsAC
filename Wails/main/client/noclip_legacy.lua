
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

    local function legacyNcNative(name, fallback, ...)
        -- This predecessor family is intentionally additive, but it must not
        -- read the public compatibility proxy: an executor can shadow that
        -- surface for one tick without changing the bootstrap-pinned native.
        local fn = privatePinnedNative(name)
        if Trusted.type(fn) ~= 'function' then return fallback end
        local ok, value = Trusted.pcall(fn, ...)
        return ok and value or fallback
    end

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
        return function(context)
            local function gameplayMajorityFive(valueA, valueB, valueC, valueD, valueE)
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
            end
            local function fail(name)
                if reportTamper then
                    reportTamper('wails-private-state-leak', 'legacy-noclip-majority:' .. name)
                end
                return false
            end
            local expectedBase, baseVotes = gameplayMajorityFive(baseA, baseB, baseC, baseD, baseE)
            if baseVotes < 3 or Trusted.type(expectedBase) ~= 'function' then return fail('base') end
            if baseA ~= expectedBase or baseB ~= expectedBase or baseC ~= expectedBase
                or baseD ~= expectedBase or baseE ~= expectedBase
            then
                baseA, baseB, baseC, baseD, baseE =
                    expectedBase, expectedBase, expectedBase, expectedBase, expectedBase
                if reportTamper then reportTamper('wails-private-state-leak', 'legacy-noclip-base-drift') end
            end
            local baseOk, baseResult = Trusted.pcall(expectedBase, context)
            if not baseOk or baseResult ~= true then return fail('base-call') end

            local expectedEnabled, enabledVotes = gameplayMajorityFive(
                enabledA, enabledB, enabledC, enabledD, enabledE
            )
            if enabledVotes < 3 or Trusted.type(expectedEnabled) ~= 'function' then
                return fail('legacyNcEnabled')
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
                return fail('legacyNcNative')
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
                return fail('legacyNcStrike')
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
                return fail('resetLegacyNc')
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
                return fail('legitimateLegacyMovement')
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
        end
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
                Trusted.math.random(1700, 2300)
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
                                10000,
                                Trusted.string.format(
                                    'Legacy NoClip height bypass (stable difference %.3f)',
                                    heightDifference
                                )
                            )
                        end
                    end

                    if inVehicle and vehicle == 0 and not legacyNcNative('GetPedConfigFlag', false, ped, 62, true) then
                        legacyNcStrike('vehicle-bypass', 2, 10000, 'Legacy NoClip vehicle handle bypass')
                    end
                    if inVehicle and legacyNcNative('GetVehiclePedIsIn', 0, ped, false) == 0 then
                        legacyNcStrike('vehicle-state-bypass', 3, 10000, 'Legacy NoClip vehicle-state bypass')
                    end
                    if falling and not legacyNcNative('GetIsTaskActive', false, ped, 423)
                        and (not runningRagdoll or not ragdoll)
                    then
                        legacyNcStrike('fall-bypass', 3, 10000, 'Legacy NoClip fall-task bypass')
                    end
                    if falling and ragdoll and runningRagdoll and not legacyNcNative('CanPedRagdoll', true, ped) then
                        legacyNcStrike('ragdoll-bypass', 3, 10000, 'Legacy NoClip ragdoll bypass')
                    end
                    if falling and not legacyNcNative('GetPedConfigFlag', true, ped, 76)
                        and (runningRagdoll or ragdoll)
                        and not legacyNcNative('CanPedRagdoll', true, ped)
                    then
                        legacyNcStrike('fall-config-bypass', 3, 10000, 'Legacy NoClip fall/config-flag bypass')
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
                            legacyNcStrike('on-vehicle-bypass', 3, 8000, 'Legacy NoClip on-vehicle spoof')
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
                            'attached-entity', 3, 10000,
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
                            'frozen-collision', 2, 10000,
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
