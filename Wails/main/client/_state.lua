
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
        state.weaponMissStreak = {}
        state.lastOnFootAt = 0
        state.wasInVehicleSample = false
        state.speedNextCheckAt = 0
        state.invisibleNextCheckAt = 0
        state.ragdollNextCheckAt = 0
        state.nightVisionNextCheckAt = 0
        state.pedModelNextCheckAt = 0
        state.afkNextCheckAt = 0
        state.nuiFocusHeld = nil
        state.nuiFocusCandidate = false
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
            return function(name) return Trusted.rawget(guard, name) end
        end

        local readerA = makeReader()
        local readerB = makeReader()
        local readerC = makeReader()
        return function(context)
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
            local function resolve(name, expectedType)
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
            end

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

            local function repair(name, current, expected)
                if current ~= expected then
                    if reportTamper then
                        reportTamper('wails-private-state-leak', 'legacy-caller-local:' .. name)
                    end
                    return expected
                end
                return current
            end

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
        end
    end)(trustedLegacyLocalGuard)
    trustedDebugReferenceBaseline.legacyDetectionAuthorityFence =
        privateInternalApis.LegacyDetectionAuthorityFence
    nativeSnapshot.__wailsLegacyDetectionAuthorityFence =
        privateInternalApis.LegacyDetectionAuthorityFence
