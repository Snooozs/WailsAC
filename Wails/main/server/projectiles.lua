
    AddEventHandler('startProjectileEvent', function(sender, data)
        sender = validPlayer(sender)
        if not sender or type(data) ~= 'table' then return end
        local projectileWhitelistActive = activeFor(sender, 'ProjectileWhitelist')
        local projectileLimiterActive = activeFor(sender, 'ProjectileLimiter')
        local weaponHash = data.weaponHash
        local projectileAllowed = policyHashContains('WhiteListedProjectiles', weaponHash)
        if projectileWhitelistActive and not projectileAllowed then
            CancelEvent()
            return ban(sender, 'ProjectileWhitelist', 'Projectile weapon was not allowlisted: ' .. tostring(weaponHash))
        end
        -- Constant-time allowlist verdict first, guard second: a burst of allowlisted projectiles
        -- must not silence the ban for a non-allowlisted one later in the same window.
        if (projectileWhitelistActive or projectileLimiterActive)
            and aggregateRateExceeded(sender, 'projectile', 72)
        then
            CancelEvent()
            return
        end
        if projectileLimiterActive then
            local exceeded, count = exceedsRate(
                sender,
                'projectile',
                policyNumber('ProjectilesLimitIn5Seconds'),
                policyNumber('ProjectileWindowMs')
            )
            if exceeded then
                CancelEvent()
                return ban(sender, 'ProjectileLimiter', ('Created %d projectiles in five seconds'):format(count))
            end
        end
        if WailsSessionSecurityPrivate.legacyDetectionPolicy.LogProjectileSpawnsToConsole == true then
            logDev(('legacy projectile weapon=%s source=%s'):format(tostring(weaponHash), tostring(sender)))
        end
    end)
