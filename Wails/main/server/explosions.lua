
    AddEventHandler('explosionEvent', function(sender, data)
        sender = validPlayer(sender)
        if not sender or type(data) ~= 'table' then return end
        if WailsSessionSecurityPrivate.legacyDetectionPolicy.CancelAllExplosions == true
            and not bypassed(sender, 'CancelAllExplosions')
        then
            CancelEvent()
        end
        local explosionBlacklistActive = activeFor(sender, 'ExplosionBlacklist')
        local invisibleExplosionActive = activeFor(sender, 'InvisibleExplosion')
        local inaudibleExplosionActive = activeFor(sender, 'InaudibleExplosion')
        local explosionLimiterActive = activeFor(sender, 'ExplosionLimiter')
        local spawnExplosionActive = activeFor(sender, 'SpawnExplosion')
        local explosionType = tonumber(data.explosionType)
        if not explosionType then return end
        if tonumber(data.damageScale or 0) <= 0
            or tonumber(data.f210 or 0) ~= 0
            or data.f190 == true
            or data.f240 == true
            or data.f241 == true
            or data.f242 == true
            or data.f243 == true
            or explosionType == 11
        then
            return
        end
        local blacklistedExplosion = policyListContains('BlackListedExplosions', explosionType)
        if explosionBlacklistActive and blacklistedExplosion then
            CancelEvent()
            return ban(sender, 'ExplosionBlacklist', 'Blacklisted explosion type: ' .. tostring(explosionType))
        end
        if invisibleExplosionActive and data.isInvisible == true then
            CancelEvent()
            return ban(sender, 'InvisibleExplosion', 'Invisible explosion type: ' .. tostring(explosionType))
        end
        if inaudibleExplosionActive and data.isAudible == false then
            CancelEvent()
            return ban(sender, 'InaudibleExplosion', 'Inaudible explosion type: ' .. tostring(explosionType))
        end
        -- After the three constant-time payload judgements, never before them: a burst of benign
        -- explosions must not buy immunity from the blacklist for the rest of the window. The
        -- stateful limiter and the provenance-consuming spawn lane below stay behind the guard,
        -- which is what it was built to bound.
        if (explosionBlacklistActive or invisibleExplosionActive or inaudibleExplosionActive
            or explosionLimiterActive or spawnExplosionActive)
            and aggregateRateExceeded(sender, 'explosion', 60)
        then
            CancelEvent()
            return
        end
        if explosionLimiterActive then
            local exceeded, count = exceedsRate(
                sender,
                'explosion',
                policyNumber('ExplosionsLimitIn5Seconds'),
                policyNumber('ExplosionWindowMs')
            )
            if exceeded then
                CancelEvent()
                return ban(sender, 'ExplosionLimiter', ('Created %d explosions in five seconds'):format(count))
            end
        end
        local weaponHash = tonumber(data.f164) or 0
        if weaponHash < 0 then weaponHash = weaponHash + 4294967296 end
        if spawnExplosionActive
            and explosionType ~= 34
            and ignoredExplosionWeaponHashes[weaponHash] ~= true
            and (not projectileExplosionTypes[explosionType] or data.f240 ~= true)
        then
            -- These one-shot capabilities only authorize SpawnExplosion, and only for an event
            -- this lane is actually about to judge. Resolving them any earlier spends the intent
            -- that belongs to the next legitimate spawn on an event that returns benignly
            -- (damageScale, type 11, the ignored weapon hashes) or that a different explosion rule
            -- merely observes. Both sources are consumed together so a stale intent cannot survive
            -- past an event the action grant already authorized.
            local hasExplosionActionGrant = WailsSessionSecurityPrivate.hasActionGrant(sender, 'entity')
            local hasInstalledExplosionIntent =
                WailsSessionSecurityPrivate.consumeInstalledEntityIntent(sender, 'explosion', explosionType)
            if not hasExplosionActionGrant and not hasInstalledExplosionIntent then
                CancelEvent()
                return ban(sender, 'SpawnExplosion', 'Created an unattributed explosion: ' .. tostring(explosionType))
            end
        end
        if WailsSessionSecurityPrivate.legacyDetectionPolicy.LogExplosionSpawnsToConsole == true then
            logDev(('legacy explosion type=%s source=%s'):format(tostring(explosionType), tostring(sender)))
        end
    end)

    AddEventHandler('fireEvent', function(sender)
        if WailsSessionSecurityPrivate.legacyDetectionPolicy.CancelAllFires ~= true then
            return
        end
        sender = validPlayer(sender)
        if sender and not bypassed(sender, 'CancelAllFires') then CancelEvent() end
    end)
