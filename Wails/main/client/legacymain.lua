
    -- These helpers are declared after the initial legacy authority snapshot. Chain a second
    -- five-vote fence before the corresponding thread starts; the sealed event wrapper resolves
    -- this newest fence dynamically, so GunShot/Impact handlers are covered as well. Each captured
    -- authority is a scalar function identity, never the mutable detector-state tables themselves.
    privateInternalApis.LegacyDetectionAuthorityFence = (function(
        baseA, baseB, baseC, baseD, baseE,
        gameEventA, gameEventB, gameEventC, gameEventD, gameEventE,
        destroyedVehicleA, destroyedVehicleB, destroyedVehicleC, destroyedVehicleD, destroyedVehicleE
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
                    reportTamper('wails-private-state-leak', 'late-legacy-majority:' .. name)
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
                if reportTamper then reportTamper('wails-private-state-leak', 'late-legacy-base-drift') end
            end
            local baseOk, baseResult = Trusted.pcall(expectedBase, context)
            if not baseOk or baseResult ~= true then return fail('base-call') end

            local expectedGameEvent, gameEventVotes = gameplayMajorityFive(
                gameEventA, gameEventB, gameEventC, gameEventD, gameEventE
            )
            if gameEventVotes < 3 or Trusted.type(expectedGameEvent) ~= 'function' then
                return fail('handleLegacyGameEvent')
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
                return fail('deleteOwnedDestroyedVehicle')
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
        end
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
        while true do
            waitForGameplayDetection('legacyMain', Trusted.math.random(1900, 2100))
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
                        state.transitionSettleUntil = (native('GetGameTimer', 0) + 8000) % 4294967296
                    end
                    local transitionSettling = false
                    if state.transitionSettleUntil ~= 0 then
                        local remaining = (state.transitionSettleUntil - native('GetGameTimer', 0)) % 4294967296
                        if remaining > 0 and remaining < 2147483648 then
                            transitionSettling = true
                        else
                            state.transitionSettleUntil = 0
                        end
                    end

                    local inVehicle = native('IsPedInAnyVehicle', false, ped, false) == true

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
                                -- less time than actually elapsed. At the previous ~1000ms poll a
                                -- 1500ms cap never bound; at ~2000ms it would have allowed a
                                -- vehicle only 200m for two seconds of travel that can legitimately
                                -- cover 240m, banning fast aircraft on sight. Raise this together
                                -- with the poll interval above, never independently.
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
                        state.speedNextCheckAt = (speedNow + 2000) % 4294967296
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
                        state.freecamNextCheckAt = (freecamNow + 3000) % 4294967296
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
                        local common = not hasGrant('camera') and not dead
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
                        state.freecamLastRotation = camRotation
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
                        if invisible and not hasGrant('appearance') and not dead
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
                        state.protectionNextCheckAt = (detectionNow + 3000) % 4294967296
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
                        state.combatProofNextCheckAt = (detectionNow + 3000) % 4294967296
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
                    if state.spectate >= 2 then report('AntiSpectate', 'Network spectator mode stayed active') end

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
                        state.pedModelNextCheckAt = (detectionNow + 3000) % 4294967296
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

                    -- NUI focus that no instrumented resource took. A cheat menu has to hold
                    -- focus to be usable, and unlike its Lua chunk that focus is observable.
                    --
                    -- Three properties carry this and none of them are padding. First, only the
                    -- RISING edge is judged: focus already held when this detector starts (spawn
                    -- screens and multicharacter UIs routinely take it before the client is
                    -- initialised, when no observation can be sent yet) establishes the baseline
                    -- instead of being adjudicated. `nuiFocusHeld == nil` is that first sample and
                    -- reports nothing whatever it finds. A settle window DROPS the baseline rather
                    -- than carrying it across the gap, which is the same distinction the NoClip
                    -- V1-V15 settle makes: resuming with a stale `false` would read a framework's
                    -- own respawn menu as a fresh rising edge and ban it. Second, the edge only
                    -- arms a candidate; the report needs focus to survive to the next cycle, which
                    -- gives the resource's own observation the ~2s it needs to reach the server
                    -- ahead of the report. Third, enforcement is not here at all - the server
                    -- consumes a bounded witness the client cannot mint, because a locally
                    -- mirrored grant is attacker-controlled.
                    if not enabled('AntiNuiFocus') or transitionSettling then
                        state.nuiFocusHeld = nil
                        state.nuiFocusCandidate = false
                    else
                        local focused = native('IsNuiFocused', false) == true
                        if not focused then
                            state.nuiFocusCandidate = false
                        elseif state.nuiFocusCandidate then
                            state.nuiFocusCandidate = false
                            if not hasGrant('ui') then
                                report(
                                    'AntiNuiFocus',
                                    'NUI focus held without any instrumented resource taking it'
                                )
                            end
                        elseif state.nuiFocusHeld == false then
                            state.nuiFocusCandidate = true
                        end
                        state.nuiFocusHeld = focused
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
                        state.weaponInventoryNextCheckAt = (detectionNow + 3000) % 4294967296
                        if Trusted.type(state.weaponCatalog) ~= 'table' then
                            state.weaponCatalog = buildWeaponCatalog()
                        end
                        local inventoryBaselineReady, inventoryBaselineIntact =
                            weaponInventoryBaselineLatch('read', state)
                        if inventoryBaselineIntact ~= true and reportTamper then
                            reportTamper('wails-private-state-leak', 'weapon-inventory-baseline')
                        end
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
                                        break
                                    elseif not inventoryBaselineReady then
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
                                        if not locallyAllowed
                                            and not Trusted.IsInstalledWeaponAllowed(candidate.normalized)
                                        then
                                            removeWeaponFromPed(ped, candidate.hash)
                                            report('AntiWeaponSpawner', 'Unattributed weapon appeared: ' .. candidate.name)
                                            break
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
                        for index = 1, #state.weaponCatalog do
                            local normalized = state.weaponCatalog[index].normalized
                            if normalized ~= nil and observedWeapons[normalized] ~= true then
                                unownedWeapons[#unownedWeapons + 1] = normalized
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
                        -- Two guards, both only on the removal path. Adding a weapon still reports
                        -- immediately, so this opens no window in which a spawned weapon goes
                        -- unnoticed: a cheater who drops and re-takes a weapon buys one extra scan
                        -- of grace, which is worth trading for a class of ban on honest players.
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
                                -- A genuine removal stays absent, so it still loses attribution on
                                -- the following scan. A single missed observation does not.
                                if misses >= 2 then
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
                        local baselineMarked, baselineMarkIntact =
                            weaponInventoryBaselineLatch('mark', state)
                        if (baselineMarked ~= true or baselineMarkIntact ~= true) and reportTamper then
                            reportTamper('wails-private-state-leak', 'weapon-inventory-baseline-mark')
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
                        local validHoldingType = Trusted.type(weaponHolding) == 'boolean'
                            or Trusted.type(weaponHolding) == 'number'
                                and (weaponHolding == 0 or weaponHolding == 1)
                        if not validHoldingType then
                            report('AntiWeaponSpawner', 'Weapon state contradiction #7: invalid holding result')
                        elseif holding and weapon == -1569615261 then
                            report('AntiWeaponSpawner', 'Weapon state contradiction #1: held weapon resolved as unarmed')
                        elseif holding and not native('HasPedGotWeapon', false, ped, weapon, false)
                            and not dead and not inVehicle
                            and native('IsPlayerFreeForAmbientTask', false, playerId) and armed
                        then
                            report('AntiWeaponSpawner', 'Weapon state contradiction #2: held weapon is not owned')
                        elseif not holding and weapon == -1569615261 and armed then
                            report('AntiWeaponSpawner', 'Weapon state contradiction #3: armed state without held weapon')
                        elseif holding and selectedWeapon == -1569615261 and weapon ~= 0
                            and weapon ~= selectedWeapon
                            and not native('HasPedGotWeapon', false, ped, weapon, false)
                        then
                            report('AntiWeaponSpawner', 'Weapon state contradiction #8: hidden unowned current weapon')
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
                        if native('GetPedInVehicleSeat', 0, vehicle, -1) == ped then
                            if enabled('AntiSpeedModifier') then
                                local modifier = native('GetVehicleTopSpeedModifier', 1.0, vehicle)
                                local power = native('GetVehicleCheatPowerIncrease', 1.0, vehicle)
                                local vehicleModel = native('GetEntityModel', 0, vehicle)
                                local boostLimit = 2.1
                                if vehicleModel == native('GetHashKey', 0, 'sanchez')
                                    or vehicleModel == native('GetHashKey', 0, 'sanchez2')
                                then
                                    boostLimit = 18.0
                                elseif vehicleModel == native('GetHashKey', 0, 'banshee2') then
                                    boostLimit = 20.0
                                end
                                if modifier > boostLimit or power > 1.1001 then
                                    confirm(
                                        'AntiSpeedModifier', 'vehicle-speed-modifier', 3, 6000,
                                        Trusted.string.format(
                                            'Vehicle speed/power modifier repeatedly exceeded limits '
                                                .. '(speed %.2f/%.2f, power %.4f/1.1001)',
                                            modifier,
                                            boostLimit,
                                            power
                                        ), 'vehicle'
                                    )
                                end
                            end
                            if enabled('AntiHandlingModifier') then
                                local gravity = native('GetVehicleGravityAmount', 9.8, vehicle)
                                if gravity < 1.0 or gravity > 20.0 then
                                    confirm(
                                        'AntiHandlingModifier', 'vehicle-handling', 3, 6000,
                                        Trusted.string.format(
                                            'Vehicle gravity stayed outside the expected range (%.2f)',
                                            gravity
                                        ), 'vehicle'
                                    )
                                end
                                if Trusted.math.floor(gravity) > Trusted.math.floor(25.0) then
                                    report('AntiHandlingModifier', Trusted.string.format(
                                        'Vehicle gravity modifier %.2f exceeded 25.0',
                                        gravity
                                    ))
                                end
                            end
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
            commitGameplayDetection('legacyMain', cycleOk, cycleError)
        end
    end, 'legacyMain')
