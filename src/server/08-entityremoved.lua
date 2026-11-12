end

    AddEventHandler('entityRemoved', function(entity)
        if entity and entity ~= 0 then pcall(WailsSessionSecurityPrivate.forgetEntityCreator, entity) end
        if entity and entity ~= 0
            and (serverLaneState.hijackVehicles[entity] ~= nil or serverLaneState.hijackMarked[entity] ~= nil)
        then
            local judgedOk, judgeError = pcall(serverLaneState.judgeHijackRemoval, entity, GetGameTimer())
            if not judgedOk then logDev('vehicle hijack removal failed: ' .. tostring(judgeError)) end
        end
    end)

    AddEventHandler('entityCreating', function(entity)
        if not entity or entity == 0 or not DoesEntityExist(entity) then return end
        local sender = validPlayer(NetworkGetEntityOwner(entity))
        if not sender then return end
        local entityType = GetEntityType(entity)
        local recordCreator = enabled('AntiSpawnIsolatedVehicles') or enabled('AntiMonitorInjection')
            or enabled('AntiAttachToPlayer')
        if (entityType == 3 or entityType == 1 or entityType == 2)
            and (recordCreator or enabled('AntiRemoteSpawn'))
        then
            local firstOk, firstOwner = pcall(NetworkGetFirstEntityOwner, entity)
            local creator = firstOk and validPlayer(firstOwner) or nil
            if creator then
                local creatorPopulation = entityType == 3 and 7 or GetEntityPopulationType(entity)
                if recordCreator and type(creatorPopulation) == 'number' and creatorPopulation >= 5 then
                    WailsSessionSecurityPrivate.recordEntityCreator(entity, creator, entityType)
                end
                if serverLaneState.judgeRemoteSpawn(entity, creator, entityType, creatorPopulation) then return end
            end
        end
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

                if isVehicle then
                    return handleReleasedVehicleCreation(entity, sender, spawnVehicleAiActive)
                end

                if activeFor(sender, 'SpawnPed') and handleUnattributedReleasedPed(entity, sender) then return end
                if not spawnPedAiActive then return end
                local hasAiEvidence = hasPedAiV2Evidence(entity, sender)
                local evidenceKind
                if hasAiEvidence and entityRemainsAttributedToPlayer(entity, sender) then
                    local exceeded, count = exceedsRate(sender, 'entity:ai-ped-marked', 6, 1000)
                    hasAiEvidence = exceeded
                    evidenceKind = ('released-burst-%d'):format(count)
                else
                    hasAiEvidence = false
                end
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
            if not playerScriptFamilyActive then return end
        end
        local firstOwner = NetworkGetFirstEntityOwner(entity)
        if firstOwner ~= sender then
            if isPed or isVehicle then
                local migratedModel = GetEntityModel(entity)
                if type(migratedModel) == 'number' and migratedModel ~= 0 then
                    if isVehicle and (populationType == 6 or populationType == 7)
                        and activeFor(sender, 'VehicleBlacklist')
                        and policyHashContains('BlackListedVehicles', migratedModel)
                    then
                        CancelEvent()
                    elseif isPed and activeFor(sender, 'PedBlacklist')
                        and policyHashContains('BlackListedPeds', migratedModel)
                        and not policyHashContains('WhiteListedPeds', migratedModel)
                    then
                        CancelEvent()
                    end
                end
                return
            end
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
            return ban(sender, 'AntiPickupSpawn', 'Player tried to spawn pickups (V260): ' .. tostring(model))
        end

        if entityType == 2 then
            local vehicleBlacklisted, blacklistedVehicle = policyHashContains('BlackListedVehicles', model)
            local vehicleAllowed = policyHashContains('WhiteListedVehicles', model)
            if activeFor(sender, 'VehicleBlacklist') and vehicleBlacklisted and isPlayerOrScriptVehicle then
                CancelEvent()
                if hasInstalledEntityIntent() then return end
                return ban(sender, 'VehicleBlacklist', 'Player tried to spawn blacklisted vehicle (V261): ' .. tostring(blacklistedVehicle))
            end
            if activeFor(sender, 'VehicleWhitelist') and not vehicleAllowed then
                CancelEvent()
                return ban(sender, 'VehicleWhitelist', 'Player tried to spawn non-whitelisted vehicle (V262): ' .. tostring(model))
            end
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
                    return ban(sender, 'VehicleLimiter', 'Player tried to exceed vehicle limit (V263)')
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
                            WailsSessionSecurityPrivate.recordCheatIncident(sender, WailsSessionSecurityPrivate.entityPosition(entity))
                            DeleteEntity(entity)
                            ban(sender, 'AntiThrowVehicles', 'Player tried to throw vehicles (V264)')
                        end
                    end)
                end
            end
            if activeFor(sender, 'SpawnVehicle') and (populationType == 6 or populationType == 7)
                and not hasEntityProvenance()
            then
                CancelEvent()
                pcall(WailsSessionSecurityPrivate.shadowClientCreation, sender, 'vehicle', model)
                return ban(sender, 'SpawnVehicle', 'Player tried to spawn vehicle (V265): ' .. tostring(model))
            end
            if WailsSessionSecurityPrivate.legacyDetectionPolicy.LogVehicleSpawnsToConsole == true then
                logDev(('legacy vehicle model=%s source=%s'):format(tostring(model), tostring(sender)))
            end
        elseif entityType == 1 then
            local pedBlacklisted, blacklistedPed = policyHashContains('BlackListedPeds', model)
            local pedAllowed = policyHashContains('WhiteListedPeds', model)
            if activeFor(sender, 'PedBlacklist') and pedBlacklisted and not pedAllowed then
                CancelEvent()
                return ban(sender, 'PedBlacklist', 'Player tried to spawn blacklisted ped (V266): ' .. tostring(blacklistedPed))
            end
            if activeFor(sender, 'PedWhitelist') and not pedAllowed then
                CancelEvent()
                return ban(sender, 'PedWhitelist', 'Player tried to spawn non-whitelisted ped (V267): ' .. tostring(model))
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
                    return ban(sender, 'PedLimiter', 'Player tried to exceed ped limit (V268)')
                end
            end
            if activeFor(sender, 'SpawnPed') and (populationType == 6 or populationType == 7)
                and not hasEntityProvenance()
            then
                CancelEvent()
                pcall(WailsSessionSecurityPrivate.shadowClientCreation, sender, 'ped', model)
                return ban(sender, 'SpawnPed', 'Player tried to spawn ped (V269): ' .. tostring(model))
            end
            if WailsSessionSecurityPrivate.legacyDetectionPolicy.LogPedSpawnsToConsole == true then
                logDev(('legacy ped model=%s source=%s'):format(tostring(model), tostring(sender)))
            end
        elseif entityType == 3 then
            local objectBlacklisted, blacklistedObject = policyHashContains('BlackListedObjects', model)
            local objectAllowed = policyHashContains('WhiteListedObjects', model)
            if activeFor(sender, 'ObjectBlacklist') and objectBlacklisted and not objectAllowed then
                CancelEvent()
                return ban(sender, 'ObjectBlacklist', 'Player tried to spawn blacklisted object (V270): ' .. tostring(blacklistedObject))
            end
            if activeFor(sender, 'ObjectWhitelist') and not objectAllowed then
                CancelEvent()
                return ban(sender, 'ObjectWhitelist', 'Player tried to spawn non-whitelisted object (V271): ' .. tostring(model))
            end
            if activeFor(sender, 'ObjectLimiter') and not objectAllowed then
                local exceeded, count = entityRateExceeded(
                    sender,
                    'object',
                    entity,
                    policyNumber('ObjectsLimitIn5Seconds'),
                    policyNumber('ObjectWindowMs')
                )
                if exceeded then
                    CancelEvent()
                    return ban(sender, 'ObjectLimiter', 'Player tried to exceed object limit (V272)')
                end
            end
            if activeFor(sender, 'SpawnObject')
                and serverLaneState.judgeUnattributedObject(entity, sender, model, hasEntityProvenance(), objectAllowed)
            then
                return
            end
            if WailsSessionSecurityPrivate.legacyDetectionPolicy.LogObjectSpawnsToConsole == true then
                logDev(('legacy object model=%s source=%s'):format(tostring(model), tostring(sender)))
            end
        end
    end)

    AddEventHandler('startNetworkSyncedSceneEvent', function(sender, data)
        if type(data) ~= 'table' then return end
        sender = validPlayer(sender)
        if not sender or not activeFor(sender, 'AntiRequestControl') then return end
        local pedEntities = data.pedEntities
        if type(pedEntities) ~= 'table' or #pedEntities ~= 1 then return end
        local firstPed = pedEntities[1]
        if type(firstPed) ~= 'table' then return end
        local animation = tonumber(firstPed.animPartialHash) or 0
        local camera = tonumber(data.cameraAnimHash) or 0
        local exactBlacklistedAnimation = requestControlAnimHashes[animation] == true
        local broadAnimationRange = (animation >= 134200000 and animation <= 134500000)
            or (animation >= 2148000000 and animation <= 2159000000)
            or (animation >= 1048000 and animation <= 1051000)
        local exactBlacklistedCamera = requestControlCameraHashes[camera] == true
        local broadCameraRange = camera >= 444598000 and camera <= 444599000
        if exactBlacklistedAnimation or broadAnimationRange
            or exactBlacklistedCamera or broadCameraRange
        then
            CancelEvent()
            return ban(sender, 'AntiRequestControl', ('Player tried to request control (V273): %s / %s'):format(tostring(animation), tostring(camera)))
        end

        local attachBone = tonumber(data.attachEntityBone)
        local rate = tonumber(data.rate) or 0
        if rate >= 1 and data.hasAttachEntity == true and (attachBone == 24 or attachBone == 28)
            and camera > 0
        then
            CancelEvent()
            return
        end

        if aggregateRateExceeded(sender, 'control-request', 60) then
            CancelEvent()
            return
        end

        local objectId = tonumber(firstPed.objectId)
        if objectId then
            local entity = NetworkGetEntityFromNetworkId(objectId)
            if entity and entity ~= 0 and DoesEntityExist(entity) and NetworkGetEntityOwner(entity) ~= sender then
                local entityType = GetEntityType(entity)
                if entityType ~= 1 and entityType ~= 2 then return end
                local exceeded, count = exceedsRate(sender, 'request-control', 3, 5000)
                if exceeded then
                    CancelEvent()
                    logPlayerDev(sender, ('blocked %d repeated foreign-owner synced-scene requests'):format(count))
                    return
                end
            end
        end
    end)

    local function handleForeignSyncedSceneControl(sender, data)
        if type(data) ~= 'table' then return end
        sender = validPlayer(sender)
        if not sender or not activeFor(sender, 'AntiForeignNetEvents') then return end
        local sceneId = tonumber(data.sceneId)
        if not sceneId or sceneId < 0 or sceneId ~= math.floor(sceneId) then return end
        local sceneOwner = validPlayer(math.floor(sceneId / 64) + 1)
        if not sceneOwner or sceneOwner == sender then return end
        CancelEvent()
        logPlayerDev(sender, ('cancelled synced-scene control of scene %d owned by player %d'):format(sceneId, sceneOwner))
    end
    AddEventHandler('updateNetworkSyncedSceneEvent', handleForeignSyncedSceneControl)
    AddEventHandler('stopNetworkSyncedSceneEvent', handleForeignSyncedSceneControl)

    local function handleSoundExploit(sender, data)
        sender = validPlayer(sender)
        if not sender or not activeFor(sender, 'AntiSoundExploits') or type(data) ~= 'table' then return end
        if aggregateRateExceeded(sender, 'sound', 180) then
            CancelEvent()
            return
        end
        local now = GetGameTimer()
        local signature = table.concat({
            tostring(data.soundId),
            tostring(data.networkId),
            tostring(data.nameHash),
            tostring(data.entityNetId),
        }, ':')
        local previous = soundDedup[sender]
        if previous and previous.signature == signature
            and WailsSessionSecurityPrivate.timerElapsed(now, previous.at) <= 75
        then
            return
        end
        soundDedup[sender] = { signature = signature, at = now }
        local exceeded, count = exceedsRate(sender, 'sound', 20, 5000)
        if exceeded then
            CancelEvent()
            ban(sender, 'AntiSoundExploits', 'Player tried to use sound exploits (V274)')
        end
    end
    AddEventHandler('startNetworkedSoundEvent', handleSoundExploit)
    AddEventHandler('playSoundEvent', handleSoundExploit)

    local function handleBombVehicle(sender, data)
        sender = validPlayer(sender)
        if not sender or not activeFor(sender, 'AntiBombVehicles') then return end
        if WailsSessionSecurityPrivate.hasActionGrant(sender, 'entity') then return end
        CancelEvent()
        local exceeded, count = exceedsRate(sender, 'bomb-vehicle', 2, 5000)
        if exceeded then
            ban(sender, 'AntiBombVehicles', 'Player tried to bomb vehicles (V275)')
        end
    end
    AddEventHandler('requestPhoneExplosionEvent', handleBombVehicle)
    AddEventHandler('WS_wails_requestPhoneExplosionEvent', handleBombVehicle)

    local function handleRagdollExploit(sender, data)
        sender = validPlayer(sender)
        if not sender or not activeFor(sender, 'AntiRagdollExploit') then return end
        if WailsSessionSecurityPrivate.hasActionGrant(sender, 'entity') then return end
        CancelEvent()
        local exceeded, count = exceedsRate(sender, 'ragdoll-request', 2, 5000)
        if exceeded then
            ban(sender, 'AntiRagdollExploit', 'Player tried to use ragdoll exploit (V276)')
        end
    end
    AddEventHandler('ragdollRequestEvent', handleRagdollExploit)
    AddEventHandler('WS_wails_ragdollRequestEvent', handleRagdollExploit)

    local function handleEntityStateChange(sender, data)
        if type(data) ~= 'table' or data.stateChangeName ~= 'SetExclusiveDriver'
        then
            return
        end
        sender = validPlayer(sender)
        if not sender or not activeFor(sender, 'AntiRequestControl') then return end
        if WailsSessionSecurityPrivate.hasActionGrant(sender, 'entity') then return end
        CancelEvent()
        local exceeded, count = exceedsRate(sender, 'exclusive-driver', 2, 5000)
        if exceeded then
            ban(sender, 'AntiRequestControl', 'Player tried to request control (V277)')
        end
    end
    AddEventHandler('scriptEntityStateChangeEvent', handleEntityStateChange)
    AddEventHandler('WS_wails_scriptEntityStateChangeEvent', handleEntityStateChange)

    local function checkChatCrashPayload(sender, message)
        if type(message) ~= 'string' then return end
        sender = validPlayer(sender)
        if not sender or not activeFor(sender, 'ChatCrashPayload') then return end
        local lowered = string.lower(message)
        local fragments = WailsSessionSecurityPrivate.legacyDetectionPolicy.ChatPayloadFragments
        if type(fragments) ~= 'table' or #fragments == 0 then fragments = { '<', 'img', 'src' } end
        for index = 1, #fragments do
            if not lowered:find(string.lower(fragments[index]), 1, true) then return end
        end
        CancelEvent()
        ban(sender, 'ChatCrashPayload', 'Player tried to send chat crash payload (V278)')
    end
    AddEventHandler('chatMessage', function(sender, _, message)
        checkChatCrashPayload(sender, message)
    end)
    RegisterNetEvent('3dme:shareDisplay')
    AddEventHandler('3dme:shareDisplay', function(message)
        checkChatCrashPayload(source, message)
    end)

    AddEventHandler('playerDropped', function(reason)
        local src = tonumber(source)
        if not src then return end
        local snapshot = dropSnapshots[src]
        if detectionConfig.SuspiciousDropReason == true
            and type(reason) == 'string'
        then
            local suspicious = false
            local loweredReason = string.lower(reason)
            local suspiciousReasons = WailsSessionSecurityPrivate.legacyDetectionPolicy.SuspiciousDropReasons
            if type(suspiciousReasons) == 'table' then
                for index = 1, #suspiciousReasons do
                    local candidate = string.lower(suspiciousReasons[index])
                    if #candidate > 0 and loweredReason:find(candidate, 1, true) then
                        suspicious = true
                        break
                    end
                end
            end
            if suspicious and snapshot and snapshot.suspiciousDropBypass ~= true then
                WailsSessionSecurityPrivate.stageDisconnectedBan(
                    snapshot,
                    'SuspiciousDropReason',
                    'Player tried to disconnect with suspicious reason (V295): ' .. reason
                )
            end
        end
        dropSnapshots[src] = nil
        clearPlayerState(src)
    end)
end)()
