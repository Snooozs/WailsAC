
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
            return ban(sender, 'AntiRequestControl', ('Blacklisted synced scene animation=%s camera=%s'):format(
                tostring(animation), tostring(camera)
            ))
        end

        local attachBone = tonumber(data.attachEntityBone)
        local rate = tonumber(data.rate) or 0
        if rate >= 1 and data.hasAttachEntity == true and (attachBone == 24 or attachBone == 28)
            and camera > 0
        then
            CancelEvent()
            return
        end

        -- The aggregate guard bounds work under a flood, so it must never run before the two
        -- deterministic signature judgements above. Filling this bucket with benign synced scenes
        -- would otherwise buy permanent immunity from the blacklisted-animation ban for the rest
        -- of the window: every later event, cheat signature included, would only be cancelled.
        -- Both checks above are constant-time table lookups and range compares, so evaluating
        -- them first costs nothing even while a flood is in progress.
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
                    -- Current network ownership can migrate during legitimate synchronized
                    -- scenes. It is sufficient to prevent and diagnose repeated foreign-control
                    -- requests, but it is not creator/malice evidence for a permanent ban.
                    logPlayerDev(sender, ('blocked %d repeated foreign-owner synced-scene requests'):format(count))
                    return
                end
            end
        end
    end)
