-- Frozen copy of the weaponDamageEvent handler of Wails/stuff/server/server.lua as of ad192743, before its
-- hit-entity facts were read once. scripts/test-damage-handler.mjs runs it next to the shipped handler.
    AddEventHandler('weaponDamageEvent', function(sender, data)
        sender = validPlayer(sender)
        if not sender or type(data) ~= 'table' then return end
        local antiKillActive = activeFor(sender, 'AntiKill')
        local antiSuperPunchActive = activeFor(sender, 'AntiSuperPunch')
        local antiSpoofedBulletsActive = activeFor(sender, 'AntiSpoofedBullets')
        local remoteKillActive = activeFor(sender, 'AntiRemoteKill')
        local illegalHitsActive = activeFor(sender, 'AntiIllegalHits')
        local aimlessHitsActive = activeFor(sender, 'AntiAimlessHits')
        local vehicleExplodeActive = activeFor(sender, 'AntiVehicleExplode')
        local senderDamageAggregateCounted = antiKillActive or antiSuperPunchActive
            or antiSpoofedBulletsActive or remoteKillActive or illegalHitsActive or aimlessHitsActive
            or vehicleExplodeActive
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
        if hitEntity ~= 0 and DoesEntityExist(hitEntity) and IsPedAPlayer(hitEntity) then
            local targetOwner = validPlayer(NetworkGetEntityOwner(hitEntity))
            if targetOwner and targetOwner ~= sender then
                WailsSessionSecurityPrivate.recordCheatIncident(sender, nil, targetOwner)
                if data.willKill == true then
                    local victims = WailsSessionSecurityPrivate.deadPlayersByAttacker[sender]
                    if type(victims) ~= 'table' then
                        victims = {}
                        WailsSessionSecurityPrivate.deadPlayersByAttacker[sender] = victims
                    end
                    if #victims >= 32 then table.remove(victims, 1) end
                    victims[#victims + 1] = { at = os.time(), target = targetOwner }
                end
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
        if antiKillActive and (damageType == 3 or damageType == 10) and not fists
            and hitEntity ~= 0 and DoesEntityExist(hitEntity) and IsPedAPlayer(hitEntity)
            and validPlayer(NetworkGetEntityOwner(hitEntity)) ~= sender
            and senderPed ~= 0 and DoesEntityExist(senderPed)
            and not WailsSessionSecurityPrivate.hasActionGrant(sender, 'weapon')
        then
            local payload = weaponType % 4294967296
            local heldOk, held = pcall(GetSelectedPedWeapon, senderPed)
            local vehicleOk, vehicle = pcall(GetVehiclePedIsIn, senderPed, false)
            local anyOk, anyVehicle = pcall(IsPedInAnyVehicle, senderPed, false)
            if heldOk and type(held) == 'number' and payload ~= held % 4294967296
                and vehicleOk and vehicle == 0 and anyOk and anyVehicle ~= true and anyVehicle ~= 1
                and ignoredSpoofedBulletWeapons[payload] ~= true
            then
                local history = weaponHistory[sender]
                local justSwitched = history and type(history.previous) == 'number'
                    and history.connectionEpoch == WailsSessionSecurityPrivate.connectionEpochs[sender]
                    and WailsSessionSecurityPrivate.timerElapsed(GetGameTimer(), history.changedAt) <= 750
                    and history.previous % 4294967296 == payload
                if not justSwitched then
                    CancelEvent()
                    local confirmed, count = strikeState(foreignEntityEventStrikes, sender, 'kill-weapon-mismatch', 3, 10000)
                    logPlayerDev(sender, ('hit a player with weapon %.0f while holding %.0f %d/3'):format(
                        payload, held % 4294967296, count
                    ))
                    if confirmed then
                        return ban(sender, 'AntiKill', ('Hit players with weapon %.0f while holding %.0f, %d times'):format(
                            payload, held % 4294967296, count
                        ))
                    end
                    return
                end
            end
        end
        local hitPlayerTarget = (DEV or remoteKillActive or illegalHitsActive or aimlessHitsActive)
            and hitEntity ~= 0 and DoesEntityExist(hitEntity)
            and IsPedAPlayer(hitEntity) and validPlayer(NetworkGetEntityOwner(hitEntity)) or nil
        if hitPlayerTarget == sender then hitPlayerTarget = nil end
        if DEV and hitPlayerTarget then
            logPlayerDev(sender, ('hit player %d weapon=%.0f damage=%s override=%s flags=%s type=%s parent=%s willKill=%s held=%s'):format(
                hitPlayerTarget, weaponType % 4294967296, tostring(damage), tostring(data.overrideDefaultDamage),
                tostring(flags), tostring(damageType), tostring(parentGlobalId), tostring(data.willKill),
                tostring(senderPed ~= 0 and GetSelectedPedWeapon(senderPed) or nil)
            ))
        end
        if hitPlayerTarget and (damageType == 3 or damageType == 10) and not fists
            and senderPed ~= 0 and DoesEntityExist(senderPed)
            and remoteKillActive
            and serverLaneState.judgeRemoteKill(
                sender, senderPed, hitPlayerTarget, hitEntity, weaponType, damage, parentGlobalId
            )
        then
            return
        end
        if hitPlayerTarget and (damageType == 3 or damageType == 10) and not fists
            and senderPed ~= 0 and DoesEntityExist(senderPed)
            and (illegalHitsActive or aimlessHitsActive)
            and serverLaneState.judgeIllegalHit(
                sender, senderPed, hitPlayerTarget, hitEntity, weaponType, hitComponent,
                data.willKill == true, illegalHitsActive, aimlessHitsActive
            )
        then
            return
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
        if DEV and hitEntity ~= 0 and DoesEntityExist(hitEntity) and GetEntityType(hitEntity) == 2 then
            local bodyOk, bodyHealth = pcall(GetVehicleBodyHealth, hitEntity)
            local engineOk, engineHealth = pcall(GetVehicleEngineHealth, hitEntity)
            logPlayerDev(sender, ('hit vehicle owner=%s weapon=%.0f damage=%s override=%s flags=%s type=%s parent=%s held=%s body=%s engine=%s'):format(
                tostring(NetworkGetEntityOwner(hitEntity)), weaponType % 4294967296, tostring(damage),
                tostring(data.overrideDefaultDamage), tostring(flags), tostring(damageType),
                tostring(parentGlobalId), tostring(senderPed ~= 0 and GetSelectedPedWeapon(senderPed) or nil),
                tostring(bodyOk and bodyHealth or nil), tostring(engineOk and engineHealth or nil)
            ))
        end
        if vehicleExplodeActive and (damageType == 3 or damageType == 10) and not fists
            and hitEntity ~= 0 and DoesEntityExist(hitEntity) and GetEntityType(hitEntity) == 2
            and senderPed ~= 0 and DoesEntityExist(senderPed)
            and serverLaneState.judgeVehicleHit(sender, senderPed, hitEntity, weaponType, damage, parentGlobalId)
        then
            return
        end

        local lane = serverLaneState
        local hitExists = hitEntity ~= 0 and DoesEntityExist(hitEntity)
        local senderPedValid = senderPed and senderPed ~= 0 and DoesEntityExist(senderPed)
        if hitExists and senderPedValid and GetEntityType(hitEntity) == 1 and serverLaneWeaponInfo(weaponType)
            and activeFor(sender, 'AntiSkipStateSpoof')
        then
            local live = clientLiveState[sender]
            local hitAt = GetGameTimer()
            if type(live) == 'table' and live.hitAt == nil and type(live.receivedAt) == 'number'
                and WailsSessionSecurityPrivate.timerElapsed(hitAt, live.receivedAt) >= lane.skipHitMarginMs
            then
                live.hitAt = hitAt
            end
        end
        if hitExists and senderPedValid and IsPedAPlayer(hitEntity) and activeFor(sender, 'AntiLongRangeHits') then
            local range = serverLaneWeaponInfo(weaponType)
            if range then
                local distance = #(GetEntityCoords(senderPed) - GetEntityCoords(hitEntity))
                local cap = range * lane.componentRangeModifier * lane.rangeFactor + lane.rangeSlack
                if distance > cap then
                    CancelEvent()
                    local confirmed, count = strikeState(foreignEntityEventStrikes, sender, 'long-range-hit', 3, 15000)
                    logPlayerDev(sender, ('hit a player at %.0fm with weapon %s (cap %.0fm) %d/3'):format(
                        distance, tostring(weaponType), cap, count
                    ))
                    if confirmed then
                        return ban(sender, 'AntiLongRangeHits', ('Hit players at %.0fm with a %.0fm weapon %d times'):format(
                            distance, range, count
                        ))
                    end
                    return
                end
            end
        end
        if hitExists and senderPedValid and damage > 0 and GetEntityType(hitEntity) == 2 then
            local driverPed = GetPedInVehicleSeat(hitEntity, -1)
            local driver = driverPed and driverPed ~= 0 and IsPedAPlayer(driverPed)
                and validPlayer(NetworkGetEntityOwner(driverPed)) or nil
            local shooterInside = false
            if driver then
                local insideOk, insideVehicle = pcall(GetVehiclePedIsIn, senderPed, false)
                shooterInside = insideOk and insideVehicle == hitEntity
                if not shooterInside then
                    for seat = -1, 8 do
                        local seatOk, seatPed = pcall(GetPedInVehicleSeat, hitEntity, seat)
                        if seatOk and seatPed == senderPed then
                            shooterInside = true
                            break
                        end
                    end
                end
            end
            if driver and driver ~= sender and not shooterInside and NetworkGetEntityOwner(hitEntity) == driver
                and activeFor(driver, 'AntiReplicatedVehicleGodmode')
                and not bypassed(driver, 'AntiVehicleGodmode')
                and not WailsSessionSecurityPrivate.hasClientReportActionWindow(driver, 'AntiVehicleGodmode')
                and #(GetEntityCoords(senderPed) - GetEntityCoords(hitEntity)) <= lane.vehicleShooterRadius
                and not lane.armoredVehicle(hitEntity)
            then
                local bodyOk, body = pcall(GetVehicleBodyHealth, hitEntity)
                local engineOk, engine = pcall(GetVehicleEngineHealth, hitEntity)
                if bodyOk and engineOk and tonumber(body) and tonumber(engine) then
                    local health = tonumber(body) + tonumber(engine)
                    local now = GetGameTimer()
                    local epoch = WailsSessionSecurityPrivate.connectionEpochs[driver]
                    local window = lane.vehicleHits[driver]
                    if not window or window.vehicle ~= hitEntity or window.epoch ~= epoch
                        or WailsSessionSecurityPrivate.timerElapsed(now, window.startedAt) > lane.vehicleGodmodeWindowMs
                        or health < window.health - 1.0
                    then
                        window = { vehicle = hitEntity, epoch = epoch, startedAt = now, health = health, hits = 0, senders = {}, senderCount = 0 }
                        lane.vehicleHits[driver] = window
                    end
                    if health > window.health then window.health = health end
                    window.hits = window.hits + 1
                    if not window.senders[sender] then
                        window.senders[sender] = true
                        window.senderCount = window.senderCount + 1
                    end
                    if window.hits >= lane.vehicleGodmodeHits and window.senderCount >= lane.vehicleGodmodeSenders
                        and WailsSessionSecurityPrivate.timerElapsed(now, window.startedAt) >= lane.vehicleGodmodeMinMs
                    then
                        lane.vehicleHits[driver] = nil
                        ban(driver, 'AntiReplicatedVehicleGodmode', ('Vehicle took %d hits from %d players without losing health'):format(
                            window.hits, window.senderCount
                        ))
                    end
                end
            end
        end

        local senderPedExists = senderPed and senderPed ~= 0 and DoesEntityExist(senderPed)
        local selectedWeaponOk, selectedWeapon = false, 0
        if senderPedExists then
            local weaponOk, weaponValue = pcall(GetSelectedPedWeapon, senderPed)
            if weaponOk and type(weaponValue) == 'number' then
                selectedWeaponOk, selectedWeapon = true, weaponValue
            end
        end
        local normalizedSelected = selectedWeapon < 0 and selectedWeapon + 4294967296 or selectedWeapon
        local normalizedPayload = weaponType < 0 and weaponType + 4294967296 or weaponType
        local spoofCandidate = parentGlobalId == 0 and (damageType == 3 or damageType == 10)
            and (flags == 513 or flags == 1 or normalizedPayload == 911657153)
            and data.f133 ~= true and ignoredSpoofedBulletWeapons[normalizedPayload] ~= true
        if antiSpoofedBulletsActive and spoofCandidate and selectedWeaponOk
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

        if antiSpoofedBulletsActive and spoofCandidate and senderPedExists
            and not WailsSessionSecurityPrivate.hasActionGrant(sender, 'weapon')
        then
            local vehicleOk, vehicle = pcall(GetVehiclePedIsIn, senderPed, false)
            local anyOk, anyVehicle = pcall(IsPedInAnyVehicle, senderPed, false)
            local onFootKnown = vehicleOk and anyOk and type(vehicle) == 'number'
                and vehicle == 0 and anyVehicle ~= true and anyVehicle ~= 1
            if onFootKnown then
                local aimOk, aiming = pcall(IsPlayerFreeAiming, sender)
                if aimOk and aiming == false then
                    CancelEvent()
                    local confirmed, evidenceCount = strikeState(
                        spoofedBulletStrikes,
                        sender,
                        'not-aiming',
                        3,
                        5000
                    )
                    if confirmed then
                        return ban(sender, 'AntiSpoofedBullets', ('Owner-less shot without server free-aim, %d times'):format(
                            evidenceCount
                        ))
                    end
                end
            end
        end

        if enabled('Anti-Invincible V2') and damage > 0
            and type(data.hitGlobalId) == 'number' and data.hitGlobalId ~= 0
        then
            local targetPed = NetworkGetEntityFromNetworkId(data.hitGlobalId)
            local target = targetPed and targetPed ~= 0 and DoesEntityExist(targetPed)
                and IsPedAPlayer(targetPed) and validPlayer(NetworkGetEntityOwner(targetPed)) or nil
            local plausibleHit = false
            if target and senderPed and senderPed ~= 0 and DoesEntityExist(senderPed) then
                local okS, sPos = pcall(GetEntityCoords, senderPed)
                local okT, tPos = pcall(GetEntityCoords, targetPed)
                plausibleHit = okS and okT and #(sPos - tPos) <= 250.0
            end
            if target and target ~= sender and plausibleHit and GetEntityHealth(targetPed) > 100
                and activeFor(target, 'Anti-Invincible V2')
                and not WailsSessionSecurityPrivate.hasActionGrant(target, 'protection')
            then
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
                        senders = {},
                        senderCount = 0,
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
                        or GetEntityHealth(targetPed) <= 100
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
                            currentState.senders = {}
                            currentState.senderCount = 0
                        end
                        currentState.lastCounted = sequence
                        currentState.count = currentState.count + 1
                        currentState.senders = currentState.senders or {}
                        if not currentState.senders[sender] then
                            currentState.senders[sender] = true
                            currentState.senderCount = (currentState.senderCount or 0) + 1
                        end
                        if currentState.count >= 4 and currentState.senderCount >= 2 then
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

