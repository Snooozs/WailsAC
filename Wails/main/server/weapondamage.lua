
    AddEventHandler('weaponDamageEvent', function(sender, data)
        sender = validPlayer(sender)
        if not sender or type(data) ~= 'table' then return end
        local antiKillActive = activeFor(sender, 'AntiKill')
        local antiSuperPunchActive = activeFor(sender, 'AntiSuperPunch')
        local antiSpoofedBulletsActive = activeFor(sender, 'AntiSpoofedBullets')
        local senderDamageAggregateCounted = antiKillActive or antiSuperPunchActive
            or antiSpoofedBulletsActive
        local weaponType = tonumber(data.weaponType) or 0
        local damage = tonumber(data.weaponDamage) or 0
        local flags = tonumber(data.damageFlags) or 0
        local hitComponent = tonumber(data.hitComponent) or 0
        local damageType = tonumber(data.damageType) or 0
        local actionResult = tonumber(data.actionResultId) or 0
        local parentGlobalId = tonumber(data.parentGlobalId) or -1
        local damageTime = tonumber(data.damageTime) or 0
        local fists = weaponType == 2725352035
        if (weaponType == 539292904
                and WailsSessionSecurityPrivate.legacyDetectionPolicy.CancelAllExplosions == true
                and not bypassed(sender, 'CancelAllExplosions'))
            or (weaponType == 3750660587
                and WailsSessionSecurityPrivate.legacyDetectionPolicy.CancelAllFires == true
                and not bypassed(sender, 'CancelAllFires'))
        then
            CancelEvent()
            return
        end

        if antiKillActive and (
            (data.silenced and damage == 0 and (fists or weaponType == 3452007600))
            or (data.silenced and weaponType == 849905853 and damage == 0 and (flags == 513 or flags == 1))
            or (data.silenced and weaponType == 1003267566 and flags == 1581104)
            or (fists and flags == 454 and damage == 0 and (damageType == 2 or damageType == 3)
                and hitComponent == 0 and actionResult == 0)
            or (fists and flags == 525312 and damage > 0 and hitComponent == 0 and actionResult == 0)
            or (fists and flags == 524288 and damage == 100)
            or (fists and damage >= 200 and flags >= 1500000)
            or (weaponType == 133987706 and damage > 200 and flags == 525312)
            or (fists and flags == 198 and damage == 1)
            or (fists and (flags == 524810 or flags == 8339382) and damage == 0)
            or (parentGlobalId == 0 and (damageType == 3 or damageType == 10) and (
                (weaponType == 2339582971 and damage == 9999 and flags == 525312)
                or (weaponType == 3452007600 and damage >= 512 and flags == 16)
                or (weaponType == 1834887169 and flags == 2642962 and damageTime > 200000)
            ))
        ) then
            CancelEvent()
            return ban(sender, 'AntiKill', ('Illegal damage payload weapon=%s damage=%s flags=%s'):format(
                tostring(weaponType), tostring(damage), tostring(flags)
            ))
        end

        -- The payload signature block above is pure field comparison, so it runs before the guard.
        -- A cheat that first floods 300 ordinary damage events would otherwise be cancel-only for
        -- the rest of the window and never reach its own AntiKill verdict. Everything below this
        -- point reads peds, entities or rate state, which is the work the guard bounds.
        if senderDamageAggregateCounted
            and aggregateRateExceeded(sender, 'damage', 300)
        then
            CancelEvent()
            return
        end

        if antiKillActive and fists and flags == 454 and damage == 0
            and hitComponent == 20 and damageType == 3
        then
            local exceeded = exceedsRate(sender, 'anti-kill:stealth', 3, 5000)
            if exceeded then
                CancelEvent()
                return ban(sender, 'AntiKill', 'Repeated legacy stealth-kill damage tuple')
            end
        end

        local senderPed = GetPlayerPed(sender)
        local hitEntity = type(data.hitGlobalId) == 'number'
            and data.hitGlobalId ~= 0 and NetworkGetEntityFromNetworkId(data.hitGlobalId) or 0
        if data.willKill == true and hitEntity ~= 0 and DoesEntityExist(hitEntity)
            and IsPedAPlayer(hitEntity)
        then
            local targetOwner = validPlayer(NetworkGetEntityOwner(hitEntity))
            if targetOwner and targetOwner ~= sender then
                local victims = WailsSessionSecurityPrivate.deadPlayersByAttacker[sender]
                if type(victims) ~= 'table' then
                    victims = {}
                    WailsSessionSecurityPrivate.deadPlayersByAttacker[sender] = victims
                end
                if #victims >= 32 then table.remove(victims, 1) end
                victims[#victims + 1] = { at = os.time(), target = targetOwner }
            end
        end
        if antiKillActive and fists and flags == 522 and hitEntity ~= 0
            and DoesEntityExist(hitEntity) and senderPed ~= 0
            and #(GetEntityCoords(senderPed) - GetEntityCoords(hitEntity)) > 5.0
        then
            local exceeded = exceedsRate(sender, 'anti-kill:punch-distance', 10, 2500)
            if exceeded then
                CancelEvent()
                return ban(sender, 'AntiKill', 'Repeated impossible-distance unarmed hits')
            end
        end
        if antiSuperPunchActive and fists then
            local impossiblePlayerPunch = parentGlobalId == 0 and damageType == 3 and damage > 500
            local impossibleVehiclePunch = data.hasImpactDir == true and damageType == 1 and damage > 400
                and hitEntity ~= 0 and DoesEntityExist(hitEntity) and GetEntityType(hitEntity) == 2
            if impossiblePlayerPunch or impossibleVehiclePunch then
                CancelEvent()
                return ban(sender, 'AntiSuperPunch', 'Unarmed impact exceeded the legacy entity threshold: ' .. tostring(damage))
            end
        end

        local selectedWeapon = senderPed and senderPed ~= 0 and GetSelectedPedWeapon(senderPed) or 0
        local normalizedSelected = selectedWeapon < 0 and selectedWeapon + 4294967296 or selectedWeapon
        local normalizedPayload = weaponType < 0 and weaponType + 4294967296 or weaponType
        local spoofCandidate = parentGlobalId == 0 and (damageType == 3 or damageType == 10)
            and (flags == 513 or flags == 1 or normalizedPayload == 911657153)
            and data.f133 ~= true and ignoredSpoofedBulletWeapons[normalizedPayload] ~= true
        if antiSpoofedBulletsActive and spoofCandidate and selectedWeapon ~= 0
            and not WailsSessionSecurityPrivate.hasActionGrant(sender, 'weapon')
        then
            local history = weaponHistory[sender]
            local previous = history and history.previous or selectedWeapon
            local normalizedPrevious = previous < 0 and previous + 4294967296 or previous
            local previousFresh = history
                and history.connectionEpoch == WailsSessionSecurityPrivate.connectionEpochs[sender]
                and WailsSessionSecurityPrivate.timerElapsed(GetGameTimer(), history.changedAt) <= 750
            local stableWeaponMismatch = normalizedPayload ~= normalizedSelected
                and (not previousFresh or normalizedPayload ~= normalizedPrevious)
            if stableWeaponMismatch then
                local confirmed, evidenceCount = strikeState(
                    spoofedBulletStrikes,
                    sender,
                    'weapon-mismatch',
                    3,
                    2500
                )
                if confirmed then
                    -- Server-selected weapon replication and the damage event can arrive in a
                    -- different order during a rapid legitimate switch. The third stable server
                    -- mismatch may cancel the shot, but is not permanent ban proof by itself. The
                    -- independently scheduled client sample below must corroborate two consecutive
                    -- candidates before the normal authenticated report path can enforce.
                    CancelEvent()
                end
                if evidenceCount >= 2
                    and (flags ~= 513 or data.willKill == true or hitComponent == 0
                        or normalizedPayload == 911657153)
                then
                    local challengeId = (spoofedBulletChallengeSequences[sender] or 0) + 1
                    if challengeId > 9007199254740991 then challengeId = 1 end
                    spoofedBulletChallengeSequences[sender] = challengeId
                    TriggerClientEvent(
                        'wails:spoofed-bullet:check',
                        sender,
                        sessionTokens[sender],
                        normalizedSelected,
                        normalizedPayload,
                        challengeId
                    )
                end
            else
                spoofedBulletStrikes[sender] = nil
            end
        end

        if enabled('Anti-Invincible V2') and damage > 0
            and type(data.hitGlobalId) == 'number' and data.hitGlobalId ~= 0
        then
            local targetPed = NetworkGetEntityFromNetworkId(data.hitGlobalId)
            local target = targetPed and targetPed ~= 0 and DoesEntityExist(targetPed)
                and IsPedAPlayer(targetPed) and validPlayer(NetworkGetEntityOwner(targetPed)) or nil
            if target and target ~= sender and not IsEntityDead(targetPed)
                and activeFor(target, 'Anti-Invincible V2')
                and not WailsSessionSecurityPrivate.hasActionGrant(target, 'protection')
            then
                -- This detection belongs to the target, not the attacker. Keep its thread budget
                -- behind the target's exact bypass/grant checks. Count the global total here only
                -- when no active sender-side damage lane already counted this same event.
                if aggregateRateExceeded(
                    sender,
                    'damage:invincible',
                    300,
                    not senderDamageAggregateCounted
                ) then
                    CancelEvent()
                    return
                end
                local before = GetEntityHealth(targetPed) + GetPedArmour(targetPed)
                local targetEpoch = WailsSessionSecurityPrivate.connectionEpochs[target]
                local state = invincibleShots[target]
                if not state or state.connectionEpoch ~= targetEpoch or state.ped ~= targetPed then
                    state = {
                        connectionEpoch = targetEpoch,
                        ped = targetPed,
                        sequence = 0,
                        lastCounted = 0,
                        startedAt = GetGameTimer(),
                        count = 0,
                    }
                    invincibleShots[target] = state
                end
                state.sequence = state.sequence + 1
                local sequence = state.sequence
                CreateThread(function()
                    Wait(800)
                    if not activeFor(target, 'Anti-Invincible V2')
                        or WailsSessionSecurityPrivate.connectionEpochs[target] ~= targetEpoch
                        or GetPlayerName(target) == nil
                        or not DoesEntityExist(targetPed)
                        or IsEntityDead(targetPed)
                        or WailsSessionSecurityPrivate.hasActionGrant(target, 'protection')
                    then
                        return
                    end
                    local after = GetEntityHealth(targetPed) + GetPedArmour(targetPed)
                    local now = GetGameTimer()
                    local currentState = invincibleShots[target]
                    if currentState ~= state or currentState.ped ~= targetPed
                        or sequence <= currentState.lastCounted
                    then
                        return
                    end
                    if after >= before then
                        if now < currentState.startedAt or now - currentState.startedAt > 8000 then
                            currentState.startedAt = now
                            currentState.count = 0
                        end
                        currentState.lastCounted = sequence
                        currentState.count = currentState.count + 1
                        if currentState.count >= 4 then
                            invincibleShots[target] = nil
                            ban(
                                target,
                                'Anti-Invincible V2',
                                ('Server observed four damaging events without a health/armour decrease (%d -> %d)'):format(
                                    before,
                                    after
                                )
                            )
                        end
                    else
                        invincibleShots[target] = nil
                    end
                end)
            end
        end
    end)
