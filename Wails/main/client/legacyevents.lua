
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
