
    AddEventHandler('ptFxEvent', function(sender, data)
        sender = validPlayer(sender)
        if not sender or type(data) ~= 'table' then return end
        local particleWhitelistActive = activeFor(sender, 'ParticleWhitelist')
        local attachedParticleActive = activeFor(sender, 'AttachedParticle')
        local particleScaleActive = activeFor(sender, 'ParticleScale')
        local spawnParticleActive = activeFor(sender, 'SpawnParticle')
        local particleAllowed = policyHashContains('WhiteListedParticles', data.effectHash)
        if particleWhitelistActive and data.effectHash ~= nil and data.assetHash ~= nil
            and not particleAllowed
        then
            CancelEvent()
            return ban(sender, 'ParticleWhitelist', 'Particle was not allowlisted: ' .. tostring(data.effectHash))
        end
        -- The allowlist verdict is a constant-time hash lookup and now precedes the guard, so a
        -- burst of allowlisted particles cannot buy immunity from it. The paths below read network
        -- entities or consume provenance, which is exactly the work the guard exists to bound.
        if (particleWhitelistActive or attachedParticleActive or particleScaleActive
            or spawnParticleActive) and aggregateRateExceeded(sender, 'particle', 90)
        then
            CancelEvent()
            return
        end
        if attachedParticleActive and type(data.entityNetId) == 'number' and data.entityNetId ~= 0 then
            local entity = NetworkGetEntityFromNetworkId(data.entityNetId)
            if entity and entity ~= 0 and DoesEntityExist(entity)
                and NetworkGetEntityOwner(entity) ~= sender
            then
                CancelEvent()
                return ban(sender, 'AttachedParticle', 'Particle was attached to an entity owned by another player')
            end
        end
        local scale = tonumber(data.scale)
        if particleScaleActive and scale and scale > policyNumber('MaxParticleScale') then
            CancelEvent()
            return ban(sender, 'ParticleScale', ('Particle scale exceeded limit: %.2f'):format(scale))
        end
        if spawnParticleActive and not particleAllowed then
            -- As in explosionEvent: resolve provenance only where this lane actually judges. An
            -- allowlisted particle, a rate-cancelled burst or a foreign particle rule must never
            -- spend the one-shot intent belonging to the next legitimate spawn.
            local hasParticleActionGrant = WailsSessionSecurityPrivate.hasActionGrant(sender, 'entity')
            local hasInstalledParticleIntent =
                WailsSessionSecurityPrivate.consumeInstalledEntityIntent(sender, 'particle', data.effectHash)
            if not hasParticleActionGrant and not hasInstalledParticleIntent then
                CancelEvent()
                return ban(sender, 'SpawnParticle', 'Created an unattributed particle: ' .. tostring(data.effectHash))
            end
        end
        if WailsSessionSecurityPrivate.legacyDetectionPolicy.LogParticleSpawnsToConsole == true then
            logDev(('legacy particle hash=%s source=%s'):format(tostring(data.effectHash), tostring(sender)))
        end
    end)
