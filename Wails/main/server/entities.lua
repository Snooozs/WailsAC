
    local function entityRateExceeded(sender, kind, entity, limit, windowMs)
        local now = GetGameTimer()
        entityCounts[sender] = entityCounts[sender] or {}
        local state = entityCounts[sender][kind]
        if not state or now < state.startedAt or now - state.startedAt >= windowMs then
            state = { startedAt = now, entities = {} }
            entityCounts[sender][kind] = state
        end
        for index = #state.entities, 1, -1 do
            if not DoesEntityExist(state.entities[index]) then table.remove(state.entities, index) end
        end
        state.entities[#state.entities + 1] = entity
        local count = #state.entities
        if count >= limit then
            for index = 1, count do
                local spawnedEntity = state.entities[index]
                if DoesEntityExist(spawnedEntity) then DeleteEntity(spawnedEntity) end
            end
            state.entities = {}
            return true, count
        end
        return false, count
    end

    -- Player/script population (types 6/7) has a different trust model from ambient AI
    -- population (type 5). Keep the normal entity families free of the AIv2 switches so an
    -- independently enabled AI rule cannot sanitize a script entity or consume its one-shot
    -- integration provenance before the dedicated Type-5 branch has even been selected.
    local function playerScriptEntityFamilyActiveFor(sender, entityType)
        if entityType == 2 then
            return activeFor(sender, 'SpawnVehicle')
                or activeFor(sender, 'VehicleBlacklist')
                or activeFor(sender, 'VehicleWhitelist')
                or activeFor(sender, 'VehicleLimiter')
                or activeFor(sender, 'AntiThrowVehicles')
        end
        if entityType == 1 then
            return activeFor(sender, 'SpawnPed')
                or activeFor(sender, 'PedBlacklist')
                or activeFor(sender, 'PedWhitelist')
                or activeFor(sender, 'PedLimiter')
        end
        if entityType == 3 then
            return activeFor(sender, 'SpawnObject')
                or activeFor(sender, 'ObjectBlacklist')
                or activeFor(sender, 'ObjectWhitelist')
                or activeFor(sender, 'ObjectLimiter')
        end
        return entityType == 0 and activeFor(sender, 'AntiPickupSpawn')
    end

    -- A driven or occupied vehicle is never an AntiThrowVehicles candidate. Re-check every seat
    -- before each delayed velocity sample because a player can enter between entityCreating and
    -- the worker tick. An unavailable/failed seat read is inconclusive and therefore also skips
    -- enforcement instead of risking a ban from incomplete OneSync state.
    local function vehicleHasAnyOccupant(vehicle)
        for seat = -1, 31 do
            local readOk, occupant = pcall(GetPedInVehicleSeat, vehicle, seat)
            if not readOk or occupant == nil or occupant ~= 0 then return true end
        end
        return false
    end

    -- Network ownership can migrate after creation. Both AIv2 prevention and AntiThrowVehicles
    -- require current and first owner to remain bound to the same connected player. A failed or
    -- incomplete read is inconclusive and must not cancel an entity.
    local function entityRemainsAttributedToPlayer(entity, sender)
        local currentReadOk, currentOwner = pcall(NetworkGetEntityOwner, entity)
        local firstReadOk, firstOwner = pcall(NetworkGetFirstEntityOwner, entity)
        return currentReadOk and firstReadOk
            and validPlayer(currentOwner) == sender
            and currentOwner == sender
            and firstOwner == sender
    end

    local function vehicleRemainsAttributedToPlayer(vehicle, sender)
        return entityRemainsAttributedToPlayer(vehicle, sender)
    end

    local function nativeResultIsTrue(value)
        return value == true or value == 1
    end

    -- AntiThrowVehicles has two lanes carrying one meaning: an empty, player-attributed vehicle
    -- moving in a way a freshly created vehicle cannot. The delayed lane proves it across four
    -- 200ms samples and can therefore use the lower sustained bar; the creation lane sees exactly
    -- one reading and must stay clearly above it. They live in one table so the instant bar can
    -- never silently drift below the sustained one -- scripts/test-wails-security.mjs pins the
    -- relation between them, not the individual numbers.
    local releasedVehicleLimits = {
        sustainedThrowMps = 24.0,
        creationThrowMps = 50.0,
        -- WaveShield's staged-spawn radius, measured from the spawning player's own ped.
        stagedSpawnRadius = 3.0,
    }

    -- WaveShield's AIv2 vehicle path does not treat population type 5 by itself as malicious. It
    -- additionally requires the entity to have been released by a script and to have been
    -- player-owned. Preserve that stronger shape, add stable owner attribution and fail open
    -- whenever a build-specific native is unavailable. WaveShield's alternative `train` condition
    -- is deliberately omitted because an ordinary ambient train can satisfy it.
    local function hasReleasedPlayerOwnedVehicle(vehicle, sender)
        if not vehicleRemainsAttributedToPlayer(vehicle, sender) then return false end
        local markedReadOk, markedNoLongerNeeded = pcall(HasEntityBeenMarkedAsNoLongerNeeded, vehicle)
        if not markedReadOk or not nativeResultIsTrue(markedNoLongerNeeded) then return false end

        local ownedReadOk, ownedByPlayer = pcall(HasVehicleBeenOwnedByPlayer, vehicle)
        if not ownedReadOk then return false end
        if nativeResultIsTrue(ownedByPlayer) then return true, 'released-player-owned' end
        return false
    end

    -- WaveShield's second AIv2 vehicle branch, which the first port left out entirely: a released
    -- vehicle the player never owned, standing still with the engine off and unlocked doors,
    -- materializing within arm's reach of the spawner. That is the classic menu-spawn shape and is
    -- a genuinely different signature from the released-player-owned one above, which is why
    -- WaveShield keeps both. Every native read fails open, so a build missing one of them simply
    -- produces no evidence rather than a wrong verdict. Prevention-only, like its sibling.
    local function hasStagedVehicleSpawnEvidence(vehicle, sender)
        if not vehicleRemainsAttributedToPlayer(vehicle, sender) then return false end
        local markedReadOk, markedNoLongerNeeded = pcall(HasEntityBeenMarkedAsNoLongerNeeded, vehicle)
        if not markedReadOk or not nativeResultIsTrue(markedNoLongerNeeded) then return false end
        local ownedReadOk, ownedByPlayer = pcall(HasVehicleBeenOwnedByPlayer, vehicle)
        if not ownedReadOk or nativeResultIsTrue(ownedByPlayer) then return false end

        local speedOk, speed = pcall(GetEntitySpeed, vehicle)
        if not speedOk or type(speed) ~= 'number' or speed > 0.0 then return false end
        local engineOk, engineRunning = pcall(GetIsVehicleEngineRunning, vehicle)
        if not engineOk or nativeResultIsTrue(engineRunning) then return false end
        local lockOk, lockStatus = pcall(GetVehicleDoorLockStatus, vehicle)
        if not lockOk or lockStatus ~= 0 then return false end

        local senderPedOk, senderPed = pcall(GetPlayerPed, sender)
        if not senderPedOk or not senderPed or senderPed == 0 then return false end
        local vehicleCoordsOk, vehicleCoords = pcall(GetEntityCoords, vehicle)
        local senderCoordsOk, senderCoords = pcall(GetEntityCoords, senderPed)
        if not vehicleCoordsOk or not senderCoordsOk then return false end
        local distanceOk, distance = pcall(function() return #(vehicleCoords - senderCoords) end)
        if not distanceOk or type(distance) ~= 'number' then return false end
        if distance >= releasedVehicleLimits.stagedSpawnRadius then return false end
        return true, 'released-staged-at-spawner'
    end

    -- WaveShield's ped task branch contains expressly noisy fallbacks, waits inside entityCreating
    -- and even documents that it sometimes deletes legitimate peds. Wails therefore uses only the
    -- stable-owner + released marker here; the handler adds a bounded six-in-one-second threshold
    -- before cancelling. Native failure remains untouched and this branch never bans.
    local function hasPedAiV2Evidence(ped, sender)
        if not entityRemainsAttributedToPlayer(ped, sender) then return false end
        local playerReadOk, playerPed = pcall(IsPedAPlayer, ped)
        if not playerReadOk or nativeResultIsTrue(playerPed) then return false end
        local markedReadOk, markedNoLongerNeeded = pcall(HasEntityBeenMarkedAsNoLongerNeeded, ped)
        return markedReadOk and nativeResultIsTrue(markedNoLongerNeeded)
    end

    local function readAntiThrowVehicleSpeed(vehicle, sender, expectedConnectionEpoch)
        if WailsSessionSecurityPrivate.connectionEpochs[sender] ~= expectedConnectionEpoch
            or not activeFor(sender, 'AntiThrowVehicles') or not DoesEntityExist(vehicle)
            or not vehicleRemainsAttributedToPlayer(vehicle, sender)
            or vehicleHasAnyOccupant(vehicle)
        then
            return nil
        end
        local velocityReadOk, velocity = pcall(GetEntityVelocity, vehicle)
        if not velocityReadOk or velocity == nil then return nil end
        local speedReadOk, speed = pcall(function()
            return #(velocity - vector3(0.0, 0.0, 0.0))
        end)
        if not speedReadOk or type(speed) ~= 'number' or speed ~= speed
            or speed < 0 or speed >= math.huge
        then
            return nil
        end
        return speed
    end

    -- Population type 5 is a vehicle a script has released. WaveShield does not treat that alone
    -- as malicious, but it keeps three separate judgements on this lane and the first port
    -- returned before all of them: the curated model blacklist, an instant AntiThrowVehicles
    -- reading, and the two AIv2 shapes. The blacklist matters most -- spawning a vehicle and
    -- immediately marking it as no longer needed is the standard way to walk a blacklisted model
    -- past a check that only looks at population types 6/7.
    local function handleReleasedVehicleCreation(vehicle, sender, aiV2Active)
        local blacklistActive = activeFor(sender, 'VehicleBlacklist')
        local throwActive = activeFor(sender, 'AntiThrowVehicles')
        if not blacklistActive and not throwActive and not aiV2Active then return end

        local releasedOwned, releasedOwnedKind = hasReleasedPlayerOwnedVehicle(vehicle, sender)
        if releasedOwned then
            local modelReadOk, model = pcall(GetEntityModel, vehicle)
            if blacklistActive and modelReadOk and type(model) == 'number' and model ~= 0 then
                local blacklisted, blacklistedName = policyHashContains('BlackListedVehicles', model)
                if blacklisted then
                    CancelEvent()
                    return ban(sender, 'VehicleBlacklist', (
                        'Blacklisted vehicle released immediately after creation: %s'
                    ):format(tostring(blacklistedName)))
                end
            end
            -- Single-sample lane, so it carries the higher bar and the same attribution and
            -- occupancy guards as the delayed one. An empty vehicle cannot be created already
            -- travelling at this speed without something driving it from outside the game.
            if throwActive then
                local speedReadOk, speed = pcall(GetEntitySpeed, vehicle)
                if speedReadOk and type(speed) == 'number' and speed == speed
                    and speed >= releasedVehicleLimits.creationThrowMps
                    and speed < math.huge
                    and not vehicleHasAnyOccupant(vehicle)
                    and vehicleRemainsAttributedToPlayer(vehicle, sender)
                then
                    CancelEvent()
                    pcall(DeleteEntity, vehicle)
                    return ban(sender, 'AntiThrowVehicles', (
                        'Vehicle was created empty and already moving at %.2fm/s'
                    ):format(speed))
                end
            end
            if aiV2Active and DoesEntityExist(vehicle)
                and entityRemainsAttributedToPlayer(vehicle, sender)
            then
                CancelEvent()
                logPlayerDev(sender, ('blocked vehicle Type-5 AIv2 signature from source=%s evidence=%s'):format(
                    tostring(sender), tostring(releasedOwnedKind)
                ))
            end
            return
        end

        if not aiV2Active then return end
        local staged, stagedKind = hasStagedVehicleSpawnEvidence(vehicle, sender)
        -- Rebind immediately before cancellation: the reads above are an external boundary and
        -- ownership may migrate independently of this handler.
        if staged and DoesEntityExist(vehicle)
            and entityRemainsAttributedToPlayer(vehicle, sender)
        then
            CancelEvent()
            logPlayerDev(sender, ('blocked vehicle Type-5 AIv2 signature from source=%s evidence=%s'):format(
                tostring(sender), tostring(stagedKind)
            ))
        end
    end

    AddEventHandler('entityCreating', function(entity)
        if not entity or entity == 0 or not DoesEntityExist(entity) then return end
        local sender = validPlayer(NetworkGetEntityOwner(entity))
        if not sender then return end
        local entityType = GetEntityType(entity)
        local isPed = entityType == 1
        local isVehicle = entityType == 2
        local spawnVehicleAiActive = isVehicle and activeFor(sender, 'SpawnVehicleAI')
        local spawnPedAiActive = isPed and activeFor(sender, 'SpawnPedAI')
        local disableNpcPopulation = (isPed or isVehicle)
            and WailsSessionSecurityPrivate.legacyDetectionPolicy.DisableNPCPopulation == true
            and not bypassed(sender, 'DisableNPCPopulation')
        local playerScriptFamilyActive = playerScriptEntityFamilyActiveFor(sender, entityType)
        if not playerScriptFamilyActive and not spawnVehicleAiActive and not spawnPedAiActive
            and not disableNpcPopulation
        then
            return
        end
        local populationType = GetEntityPopulationType(entity)
        -- OneSync can briefly assign ambient population to a nearby player or expose an incomplete
        -- population value while entityCreating is running. Types 1-4 are ordinary gameplay
        -- population and never enter player-spawn attribution. Type 5 is isolated below for the
        -- dedicated AIv2 switches before model reads or provenance consumption; it must not leak
        -- into blacklist/whitelist/limiter decisions. Unknown/out-of-range state is inconclusive.
        if isPed or isVehicle then
            if type(populationType) ~= 'number' or populationType < 1 or populationType > 7 then return end
            if populationType <= 4 then
                if disableNpcPopulation then CancelEvent() end
                return
            end
            if populationType == 5 then
                if disableNpcPopulation then
                    CancelEvent()
                    return
                end

                -- Vehicles keep their own released-lane handler because, unlike peds, WaveShield
                -- judges more than the AIv2 switch here: a released vehicle still has to face the
                -- curated model blacklist and the instant AntiThrowVehicles reading.
                if isVehicle then
                    return handleReleasedVehicleCreation(entity, sender, spawnVehicleAiActive)
                end

                if not spawnPedAiActive then return end
                local hasAiEvidence = hasPedAiV2Evidence(entity, sender)
                local evidenceKind
                -- Do not let a migrated/inconclusive sample advance the sender's burst bucket.
                if hasAiEvidence and entityRemainsAttributedToPlayer(entity, sender) then
                    local exceeded, count = exceedsRate(sender, 'entity:ai-ped-marked', 6, 1000)
                    hasAiEvidence = exceeded
                    evidenceKind = ('released-burst-%d'):format(count)
                else
                    hasAiEvidence = false
                end
                -- Rebind immediately before cancellation: although this handler does not yield,
                -- native reads are an external boundary and ownership may migrate independently.
                if hasAiEvidence and DoesEntityExist(entity)
                    and entityRemainsAttributedToPlayer(entity, sender)
                then
                    CancelEvent()
                    logPlayerDev(sender, ('blocked ped Type-5 AIv2 signature from source=%s evidence=%s'):format(
                        tostring(sender),
                        tostring(evidenceKind)
                    ))
                end
                return
            end
            -- AIv2 is Type-5-only. With no normal player/script family active, types 6/7 must
            -- return before model sanitization and before either one-shot provenance source.
            if not playerScriptFamilyActive then return end
        end
        local firstOwner = NetworkGetFirstEntityOwner(entity)
        if firstOwner ~= sender then
            if isPed or isVehicle then return end
            CancelEvent()
            return
        end
        if isPed and IsPedAPlayer(entity) then return end

        local isPlayerOrScriptVehicle = isVehicle and (populationType == 6 or populationType == 7)
        local model = GetEntityModel(entity)
        if model == 0 and entityType ~= 0 then
            CancelEvent()
            return
        end
        -- Consume the exact one-shot installer intent independently from the broader entity grant.
        -- VehicleBlacklist uses only this resource/native/type/model proof; a generic grace cannot
        -- turn into a blacklist bypass. Current and first network owner were already bound to the
        -- same player above, so the intent is also tied to the entity attributed to that player.
        --
        -- Resolved lazily and at most once. Two different orderings need that: an entity cancelled
        -- by the aggregate guard below must not spend the intent belonging to the next legitimate
        -- spawn, and the blacklist verdict genuinely depends on the intent, so it cannot simply be
        -- moved above the guard instead. A memoized resolver satisfies both.
        local entityProvenanceState = nil
        local function resolveEntityProvenance()
            if entityProvenanceState == nil then
                entityProvenanceState = {
                    actionGrant = WailsSessionSecurityPrivate.hasActionGrant(sender, 'entity') == true,
                    installedIntent = WailsSessionSecurityPrivate.consumeInstalledEntityIntent(
                        sender, entityType, model
                    ) == true,
                }
            end
            return entityProvenanceState
        end
        local function hasInstalledEntityIntent()
            return resolveEntityProvenance().installedIntent
        end
        local function hasEntityProvenance()
            local resolved = resolveEntityProvenance()
            return resolved.actionGrant or resolved.installedIntent
        end
        local vehicleLimiterApplies = activeFor(sender, 'VehicleLimiter') and isPlayerOrScriptVehicle
        if (vehicleLimiterApplies or activeFor(sender, 'VehicleBlacklist')
            or activeFor(sender, 'VehicleWhitelist') or activeFor(sender, 'PedLimiter')
            or activeFor(sender, 'PedBlacklist') or activeFor(sender, 'PedWhitelist')
            or activeFor(sender, 'ObjectLimiter') or activeFor(sender, 'ObjectBlacklist')
            or activeFor(sender, 'ObjectWhitelist') or activeFor(sender, 'SpawnVehicle')
            or activeFor(sender, 'SpawnPed') or activeFor(sender, 'SpawnObject'))
            and aggregateRateExceeded(sender, 'entity', 240)
        then
            CancelEvent()
            return
        end

        if entityType == 0 and activeFor(sender, 'AntiPickupSpawn') then
            CancelEvent()
            return ban(sender, 'AntiPickupSpawn', 'Requested a network pickup: ' .. tostring(model))
        end

        if entityType == 2 then
            local vehicleBlacklisted, blacklistedVehicle = policyHashContains('BlackListedVehicles', model)
            local vehicleAllowed = policyHashContains('WhiteListedVehicles', model)
            -- A population vehicle can be network-owned by a nearby player without that player
            -- having created it. Network ownership alone is therefore not ban attribution.
            -- Only population types 6/7 enter the player/script-created blacklist path; ambient
            -- types 1-5 remain untouched by VehicleBlacklist even when their model is listed.
            if activeFor(sender, 'VehicleBlacklist') and vehicleBlacklisted and isPlayerOrScriptVehicle then
                CancelEvent()
                if hasInstalledEntityIntent() then return end
                return ban(sender, 'VehicleBlacklist', 'Blacklisted vehicle: ' .. tostring(blacklistedVehicle))
            end
            if activeFor(sender, 'VehicleWhitelist') and not vehicleAllowed then
                CancelEvent()
                return ban(sender, 'VehicleWhitelist', 'Vehicle was not present in the legacy whitelist: ' .. tostring(model))
            end
            -- VehicleLimiter is a player/script spawn-rate rule. Ambient population types 1-5 may
            -- be assigned to a nearby network owner but are never added to that player's counter.
            if vehicleLimiterApplies then
                local exceeded, count = entityRateExceeded(
                    sender,
                    'vehicle',
                    entity,
                    policyNumber('VehiclesLimitIn5Seconds'),
                    policyNumber('VehicleWindowMs')
                )
                if exceeded then
                    CancelEvent()
                    return ban(sender, 'VehicleLimiter', ('Created %d vehicles in five seconds'):format(count))
                end
            end
            if activeFor(sender, 'AntiThrowVehicles') and vehicleRemainsAttributedToPlayer(entity, sender)
                and not vehicleHasAnyOccupant(entity)
            then
                local senderConnectionEpoch = WailsSessionSecurityPrivate.connectionEpochs[sender]
                if type(senderConnectionEpoch) == 'number' then
                    CreateThread(function()
                        local speeds = {}
                        for sample = 1, 4 do
                            local speed = readAntiThrowVehicleSpeed(
                                entity,
                                sender,
                                senderConnectionEpoch
                            )
                            if speed == nil then return end
                            speeds[sample] = speed
                            if sample < 4 then Wait(200) end
                        end

                        local firstGain = speeds[2] - speeds[1]
                        local secondGain = speeds[3] - speeds[2]
                        local thirdGain = speeds[4] - speeds[3]
                        -- Ordinary momentum after a player exits is safe. A clear slowdown at any
                        -- point disproves sustained acceleration, while small positive corrections
                        -- remain below the repeated-gain threshold.
                        if firstGain <= -3.0 or secondGain <= -3.0 or thirdGain <= -3.0 then return end
                        local repeatedSignificantAcceleration =
                            (firstGain >= 4.0 and secondGain >= 4.0)
                            or (secondGain >= 4.0 and thirdGain >= 4.0)
                        local totalGain = speeds[4] - speeds[1]
                        if repeatedSignificantAcceleration and totalGain >= 10.0
                            and speeds[4] >= releasedVehicleLimits.sustainedThrowMps
                            and WailsSessionSecurityPrivate.connectionEpochs[sender]
                                == senderConnectionEpoch
                            and activeFor(sender, 'AntiThrowVehicles')
                            and DoesEntityExist(entity)
                            and vehicleRemainsAttributedToPlayer(entity, sender)
                            and not vehicleHasAnyOccupant(entity)
                        then
                            DeleteEntity(entity)
                            ban(sender, 'AntiThrowVehicles', (
                                'Empty attributed vehicle repeatedly accelerated %.2fm/s -> %.2fm/s'
                            ):format(
                                speeds[1],
                                speeds[4]
                            ))
                        end
                    end)
                end
            end
            if activeFor(sender, 'SpawnVehicle') and (populationType == 6 or populationType == 7)
                and not hasEntityProvenance()
            then
                CancelEvent()
                return ban(sender, 'SpawnVehicle', 'Created an unattributed player-owned vehicle: ' .. tostring(model))
            end
            if WailsSessionSecurityPrivate.legacyDetectionPolicy.LogVehicleSpawnsToConsole == true then
                logDev(('legacy vehicle model=%s source=%s'):format(tostring(model), tostring(sender)))
            end
        elseif entityType == 1 then
            local pedBlacklisted, blacklistedPed = policyHashContains('BlackListedPeds', model)
            local pedAllowed = policyHashContains('WhiteListedPeds', model)
            if activeFor(sender, 'PedBlacklist') and pedBlacklisted and not pedAllowed then
                CancelEvent()
                return ban(sender, 'PedBlacklist', 'Blacklisted ped: ' .. tostring(blacklistedPed))
            end
            if activeFor(sender, 'PedWhitelist') and not pedAllowed then
                CancelEvent()
                return ban(sender, 'PedWhitelist', 'Ped was not present in the legacy whitelist: ' .. tostring(model))
            end
            if activeFor(sender, 'PedLimiter') then
                local exceeded, count = entityRateExceeded(
                    sender,
                    'ped',
                    entity,
                    policyNumber('PedsLimitIn5Seconds'),
                    policyNumber('PedWindowMs')
                )
                if exceeded then
                    CancelEvent()
                    return ban(sender, 'PedLimiter', ('Created %d peds in five seconds'):format(count))
                end
            end
            if activeFor(sender, 'SpawnPed') and (populationType == 6 or populationType == 7)
                and not hasEntityProvenance()
            then
                CancelEvent()
                return ban(sender, 'SpawnPed', 'Created an unattributed player-owned ped: ' .. tostring(model))
            end
            if WailsSessionSecurityPrivate.legacyDetectionPolicy.LogPedSpawnsToConsole == true then
                logDev(('legacy ped model=%s source=%s'):format(tostring(model), tostring(sender)))
            end
        elseif entityType == 3 then
            local objectBlacklisted, blacklistedObject = policyHashContains('BlackListedObjects', model)
            local objectAllowed = policyHashContains('WhiteListedObjects', model)
            if activeFor(sender, 'ObjectBlacklist') and objectBlacklisted and not objectAllowed then
                CancelEvent()
                return ban(sender, 'ObjectBlacklist', 'Blacklisted object: ' .. tostring(blacklistedObject))
            end
            if activeFor(sender, 'ObjectWhitelist') and not objectAllowed then
                CancelEvent()
                return ban(sender, 'ObjectWhitelist', 'Object was not present in the legacy whitelist: ' .. tostring(model))
            end
            if activeFor(sender, 'ObjectLimiter') then
                local exceeded, count = entityRateExceeded(
                    sender,
                    'object',
                    entity,
                    policyNumber('ObjectsLimitIn5Seconds'),
                    policyNumber('ObjectWindowMs')
                )
                if exceeded then
                    CancelEvent()
                    return ban(sender, 'ObjectLimiter', ('Created %d objects in five seconds'):format(count))
                end
            end
            if activeFor(sender, 'SpawnObject') and not hasEntityProvenance() then
                CancelEvent()
                return ban(sender, 'SpawnObject', ('Created an unattributed player-owned object: %s'):format(
                    tostring(model)
                ))
            end
            if WailsSessionSecurityPrivate.legacyDetectionPolicy.LogObjectSpawnsToConsole == true then
                logDev(('legacy object model=%s source=%s'):format(tostring(model), tostring(sender)))
            end
        end
    end)
