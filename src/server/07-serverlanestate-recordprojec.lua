nd)

    function serverLaneState.recordProjectileLaunch(sender)
        local lane = serverLaneState
        local ped = GetPlayerPed(sender)
        if not ped or ped == 0 then return end
        local coordsOk, coords = pcall(GetEntityCoords, ped)
        if not coordsOk or not coords then return end
        local launches = lane.projectileLaunches[sender]
        local epoch = WailsSessionSecurityPrivate.connectionEpochs[sender]
        if type(launches) ~= 'table' or launches.epoch ~= epoch then
            launches = { epoch = epoch, next = 1 }
            lane.projectileLaunches[sender] = launches
        end
        launches[launches.next] = { pos = vector3(coords.x, coords.y, coords.z), at = GetGameTimer() }
        launches.next = launches.next % lane.detonationLaunchLimit + 1
    end

    function serverLaneState.judgeRemoteDetonation(sender, explosionType, data)
        local lane = serverLaneState
        local px, py, pz = tonumber(data.posX), tonumber(data.posY), tonumber(data.posZ)
        if not px or not py or not pz or (math.abs(px) <= 1.0 and math.abs(py) <= 1.0) then return false end
        if WailsSessionSecurityPrivate.hasActionGrant(sender, 'entity') == true then return false end
        local senderPed = GetPlayerPed(sender)
        if not senderPed or senderPed == 0 then return false end
        local explosion = vector3(px, py, pz)
        local senderOk, senderCoords = pcall(GetEntityCoords, senderPed)
        if not senderOk or not senderCoords then return false end
        local senderDistance = #(senderCoords - explosion)
        if senderDistance <= lane.detonationSenderDistance then return false end
        local victim = nil
        for _, playerId in ipairs(GetPlayers()) do
            local other = tonumber(playerId)
            local otherPed = other and other ~= sender and GetPlayerPed(other) or 0
            if otherPed and otherPed ~= 0 then
                local otherOk, otherCoords = pcall(GetEntityCoords, otherPed)
                if otherOk and otherCoords and #(otherCoords - explosion) <= lane.detonationVictimRadius then
                    victim = other
                    break
                end
            end
        end
        if not victim then return false end
        local launches = lane.projectileLaunches[sender]
        local now = GetGameTimer()
        if type(launches) == 'table' and launches.epoch == WailsSessionSecurityPrivate.connectionEpochs[sender] then
            for index = 1, lane.detonationLaunchLimit do
                local launch = launches[index]
                if launch and WailsSessionSecurityPrivate.timerElapsed(now, launch.at) <= lane.detonationLaunchTtlMs
                    and #(launch.pos - explosion) <= lane.detonationLaunchRadius
                then
                    return false
                end
            end
        end
        CancelEvent()
        local confirmed, count = strikeState(
            foreignEntityEventStrikes, sender, 'remote-detonation', lane.detonationStrikes, lane.detonationWindowMs
        )
        logPlayerDev(sender, ('explosion type %d next to player %d, %.0fm away, nothing thrown there %d/%d'):format(
            explosionType, victim, senderDistance, count, lane.detonationStrikes
        ))
        if confirmed then
            ban(sender, 'AntiRemoteDetonation', 'Player tried to detonate remotely (V221)')
        end
        return true
    end

    function serverLaneState.judgeFrameworkSpawn(src, coords, callbackName)
        local lane = serverLaneState
        local coordsType = type(coords)
        if coordsType ~= 'table' and coordsType ~= 'vector3' and coordsType ~= 'vector4' then return end
        src = validPlayer(src)
        if not src or not activeFor(src, 'AntiFrameworkSpawnAbuse') then return end
        local cx = coords ~= nil and tonumber(coords.x) or nil
        local cy = coords ~= nil and tonumber(coords.y) or nil
        local cz = coords ~= nil and tonumber(coords.z) or nil
        if not cx or not cy or not cz then return end
        local ped = GetPlayerPed(src)
        if not ped or ped == 0 then return end
        local pedOk, pedCoords = pcall(GetEntityCoords, ped)
        if not pedOk or not pedCoords then return end
        local target = vector3(cx, cy, cz)
        local requesterDistance = #(pedCoords - target)
        if requesterDistance <= lane.frameworkSpawnDistance then return end
        local victim = nil
        local radiusSquared = lane.remoteSpawnVictimRadius * lane.remoteSpawnVictimRadius
        for _, playerId in ipairs(GetPlayers()) do
            local other = tonumber(playerId)
            local otherPed = other and other ~= src and GetPlayerPed(other) or 0
            if otherPed and otherPed ~= 0 then
                local otherOk, otherCoords = pcall(GetEntityCoords, otherPed)
                if otherOk and otherCoords then
                    local dx, dy, dz = cx - otherCoords.x, cy - otherCoords.y, cz - otherCoords.z
                    if dx * dx + dy * dy <= radiusSquared
                        and dz >= -lane.remoteSpawnVictimBelow and dz <= lane.remoteSpawnVictimAbove
                    then
                        victim = other
                        break
                    end
                end
            end
        end
        if not victim then return end
        logPlayerDev(src, ('%s spawn requested next to player %d, %.0fm from the requester'):format(
            tostring(callbackName), victim, requesterDistance
        ))
        local now = GetGameTimer()
        local epoch = WailsSessionSecurityPrivate.connectionEpochs[src]
        local last = lane.frameworkSpawnLastStrike[src]
        if last and last.epoch == epoch
            and WailsSessionSecurityPrivate.timerElapsed(now, last.at) < lane.frameworkSpawnBurstMs
        then
            return
        end
        lane.frameworkSpawnLastStrike[src] = { at = now, epoch = epoch }
        local confirmed, count = strikeState(
            foreignEntityEventStrikes, src, 'framework-spawn', lane.frameworkSpawnStrikes, lane.frameworkSpawnWindowMs
        )
        if confirmed then
            ban(src, 'AntiFrameworkSpawnAbuse', 'Player tried to abuse framework spawn (V222)')
        end
    end

    RegisterNetEvent('QBCore:Server:TriggerCallback')
    AddEventHandler('QBCore:Server:TriggerCallback', function(name, _, coords)
        if name ~= 'QBCore:Server:SpawnVehicle' and name ~= 'QBCore:Server:CreateVehicle' then return end
        if type(coords) ~= 'table' and type(coords) ~= 'vector3' and type(coords) ~= 'vector4' then return end
        serverLaneState.judgeFrameworkSpawn(source, coords, name)
    end)
    RegisterNetEvent('__xLib_cb_esx:spawnVehicle')
    AddEventHandler('__xLib_cb_esx:spawnVehicle', function(_, _, vehData)
        if type(vehData) ~= 'table' then return end
        serverLaneState.judgeFrameworkSpawn(source, vehData.coords, 'esx:spawnVehicle')
    end)
    RegisterNetEvent('esx:triggerServerCallback')
    AddEventHandler('esx:triggerServerCallback', function(name, _, _, vehData)
        if name ~= 'esx:spawnVehicle' or type(vehData) ~= 'table' then return end
        serverLaneState.judgeFrameworkSpawn(source, vehData.coords, name)
    end)

    AddEventHandler('explosionEvent', function(sender, data)
        sender = validPlayer(sender)
        if not sender or type(data) ~= 'table' then return end
        if enabled('AntiVehicleTelekinesis') then serverLaneState.recordExplosion(data) end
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
        local remoteExplosionActive = activeFor(sender, 'AntiRemoteExplosions')
        local explosionType = tonumber(data.explosionType)
        if not explosionType then return end
        if DEV then
            local ownPed = GetPlayerPed(sender)
            local ownDistance = (ownPed and ownPed ~= 0 and tonumber(data.posX) and tonumber(data.posY) and tonumber(data.posZ))
                and #(GetEntityCoords(ownPed) - vector3(tonumber(data.posX), tonumber(data.posY), tonumber(data.posZ))) or -1
            logPlayerDev(sender, ('explosion type=%d scale=%s weapon=%s at %.0fm from the sender'):format(
                explosionType, tostring(data.damageScale), tostring(data.f164), ownDistance
            ))
        end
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
        if enabled('AntiVehicleExplode') and serverLaneState.judgeVehicleExplosion(explosionType, data, GetGameTimer()) then
            CancelEvent()
            return
        end
        local blacklistedExplosion = policyListContains('BlackListedExplosions', explosionType)
        if explosionBlacklistActive and blacklistedExplosion then
            CancelEvent()
            return ban(sender, 'ExplosionBlacklist', 'Player tried to cause blacklisted explosion (V223): ' .. tostring(explosionType))
        end
        if invisibleExplosionActive and data.isInvisible == true then
            CancelEvent()
            return ban(sender, 'InvisibleExplosion', 'Player tried to cause invisible explosion (V224): ' .. tostring(explosionType))
        end
        if inaudibleExplosionActive and data.isAudible == false then
            CancelEvent()
            return ban(sender, 'InaudibleExplosion', 'Player tried to cause inaudible explosion (V225): ' .. tostring(explosionType))
        end
        if (explosionBlacklistActive or invisibleExplosionActive or inaudibleExplosionActive
            or explosionLimiterActive or spawnExplosionActive or remoteExplosionActive)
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
                return ban(sender, 'ExplosionLimiter', 'Player tried to exceed explosion limit (V226)')
            end
        end
        local weaponHash = tonumber(data.f164) or 0
        if weaponHash < 0 then weaponHash = weaponHash + 4294967296 end
        if serverLaneState.remoteExplosionTypes[explosionType] == true
            and ignoredExplosionWeaponHashes[weaponHash] ~= true
            and remoteExplosionActive
            and not WailsSessionSecurityPrivate.hasClientReportActionWindow(sender, 'AntiRemoteExplosions')
        then
            local lane = serverLaneState
            local senderPed = GetPlayerPed(sender)
            local px, py, pz = tonumber(data.posX), tonumber(data.posY), tonumber(data.posZ)
            local vehicleOk, vehicle = pcall(GetVehiclePedIsIn, senderPed, false)
            local weaponOk, heldWeapon = pcall(GetSelectedPedWeapon, senderPed)
            local _, longRangeWeapon = serverLaneWeaponInfo(weaponOk and heldWeapon or 0)
            if senderPed and senderPed ~= 0 and px and py and pz and (math.abs(px) > 1.0 or math.abs(py) > 1.0)
                and vehicleOk and vehicle == 0 and weaponOk and not longRangeWeapon
            then
                local explosion = vector3(px, py, pz)
                local senderDistance = #(GetEntityCoords(senderPed) - explosion)
                local victim = nil
                if senderDistance > lane.remoteExplosionDistance then
                    for _, playerId in ipairs(GetPlayers()) do
                        local other = tonumber(playerId)
                        local otherPed = other and other ~= sender and GetPlayerPed(other) or 0
                        if otherPed ~= 0 and #(GetEntityCoords(otherPed) - explosion) <= lane.remoteExplosionVictimRadius then
                            victim = other
                            break
                        end
                    end
                end
                if victim then
                    CancelEvent()
                    local confirmed, count = strikeState(foreignEntityEventStrikes, sender, 'remote-explosion', 3, 20000)
                    logPlayerDev(sender, ('explosion type %d next to player %d, %.0fm from the sender %d/3'):format(
                        explosionType, victim, senderDistance, count
                    ))
                    if confirmed then
                        return ban(sender, 'AntiRemoteExplosions', 'Player tried to cause remote explosions (V227)')
                    end
                    return
                end
            end
        end
        if serverLaneState.detonationTypes[explosionType] == true and activeFor(sender, 'AntiRemoteDetonation')
            and serverLaneState.judgeRemoteDetonation(sender, explosionType, data)
        then
            return
        end
        if spawnExplosionActive
            and explosionType ~= 34
            and ignoredExplosionWeaponHashes[weaponHash] ~= true
            and (not projectileExplosionTypes[explosionType] or data.f240 ~= true)
        then
            local hasExplosionActionGrant = WailsSessionSecurityPrivate.hasActionGrant(sender, 'entity')
            local hasInstalledExplosionIntent =
                WailsSessionSecurityPrivate.consumeInstalledEntityIntent(sender, 'explosion', explosionType)
            if not hasExplosionActionGrant and not hasInstalledExplosionIntent then
                CancelEvent()
                return ban(sender, 'SpawnExplosion', 'Player tried to spawn explosion (V228): ' .. tostring(explosionType))
            end
        end
        if WailsSessionSecurityPrivate.legacyDetectionPolicy.LogExplosionSpawnsToConsole == true then
            logDev(('legacy explosion type=%s source=%s'):format(tostring(explosionType), tostring(sender)))
        end
    end)

    AddEventHandler('fireEvent', function(sender, data)
        sender = validPlayer(sender)
        if WailsSessionSecurityPrivate.legacyDetectionPolicy.CancelAllFires == true
            and sender and not bypassed(sender, 'CancelAllFires')
        then
            CancelEvent()
        end
        if not sender or not activeFor(sender, 'AntiBurnPlayer') or type(data) ~= 'table' then
            return
        end
        local fires = type(data.fires) == 'table' and data.fires or data[1]
        if type(fires) ~= 'table' then return end
        local owner = nil
        for index = 1, math.min(#fires, 16) do
            local fire = fires[index]
            if type(fire) == 'table' and (fire.isEntity == true or fire.isEntity == 1) then
                owner = foreignPlayerPed(sender, fire.entityGlobalId)
                if owner then break end
            end
        end
        if not owner then return end
        CancelEvent()
        local confirmed, count = strikeState(burnPlayerStrikes, sender, 'burn', 3, 15000)
        logPlayerDev(sender, ('fire event ignited foreign player %s %d/3'):format(tostring(owner), count))
        if confirmed then
            ban(sender, 'AntiBurnPlayer', 'Player tried to burn players (V229)')
        end
    end)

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
            return ban(sender, 'ParticleWhitelist', 'Player tried to spawn non-whitelisted particle (V230): ' .. tostring(data.effectHash))
        end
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
                return ban(sender, 'AttachedParticle', 'Player tried to spawn attached particle (V231)')
            end
        end
        local scale = tonumber(data.scale)
        if particleScaleActive and scale and scale > policyNumber('MaxParticleScale') then
            CancelEvent()
            return ban(sender, 'ParticleScale', 'Player tried to use particle scale (V232)')
        end
        if spawnParticleActive and not particleAllowed then
            local hasParticleActionGrant = WailsSessionSecurityPrivate.hasActionGrant(sender, 'entity')
            local hasInstalledParticleIntent =
                WailsSessionSecurityPrivate.consumeInstalledEntityIntent(sender, 'particle', data.effectHash)
            if not hasParticleActionGrant and not hasInstalledParticleIntent then
                CancelEvent()
                return ban(sender, 'SpawnParticle', 'Player tried to spawn particle (V233): ' .. tostring(data.effectHash))
            end
        end
        if WailsSessionSecurityPrivate.legacyDetectionPolicy.LogParticleSpawnsToConsole == true then
            logDev(('legacy particle hash=%s source=%s'):format(tostring(data.effectHash), tostring(sender)))
        end
    end)

    function serverLaneState.judgeRemoteKill(sender, senderPed, target, hitEntity, weaponType, damage, parentGlobalId)
        local lane = serverLaneState
        local payload = weaponType % 4294967296
        if not lane.vehicleWeapons then
            local hashes = {}
            for _, name in ipairs(lane.vehicleWeaponNames) do hashes[GetHashKey(name) % 4294967296] = true end
            lane.vehicleWeapons = hashes
        end
        if WailsSessionSecurityPrivate.hasActionGrant(sender, 'weapon') == true then return false end
        local function strike(key, threshold, windowMs, detail, cancelOnly)
            CancelEvent()
            if cancelOnly == true then
                logPlayerDev(sender, ('%s against player %d (cancelled, no ban)'):format(detail, target))
                return true
            end
            local confirmed, count = strikeState(foreignEntityEventStrikes, sender, key, threshold, windowMs)
            logPlayerDev(sender, ('%s against player %d %d/%d'):format(detail, target, count, threshold))
            if confirmed then
                ban(sender, 'AntiRemoteKill', 'Player tried to kill remotely (V234)')
            end
            return true
        end
        if damage >= lane.killOverrideDamage then
            return strike('kill-damage', lane.killStrikes, lane.killWindowMs,
                ('Bullet hit with damage %.0f (weapon %.0f)'):format(damage, payload))
        end
        local vehicleOk, vehicle = pcall(GetVehiclePedIsIn, senderPed, false)
        local anyOk, anyVehicle = pcall(IsPedInAnyVehicle, senderPed, false)
        local movement = trustedMovement[sender]
        local onFoot = vehicleOk and vehicle == 0 and anyOk and anyVehicle ~= true and anyVehicle ~= 1
            and not (type(movement) == 'table' and movement.status == 'IN_VEHICLE')
        if onFoot and lane.vehicleWeapons[payload] == true then
            return strike('kill-vehicle-weapon', lane.killStrikes, lane.killWindowMs,
                ('Vehicle weapon %.0f fired on foot'):format(payload))
        end
        if parentGlobalId and parentGlobalId > 0 then
            local parentOk, parent = pcall(NetworkGetEntityFromNetworkId, parentGlobalId)
            if parentOk and parent and parent ~= 0 and parent ~= senderPed and DoesEntityExist(parent)
                and GetEntityType(parent) == 1 and (IsPedAPlayer(parent) == true or IsPedAPlayer(parent) == 1)
            then
                return strike('kill-framing', lane.killAimStrikes, lane.killAimWindowMs,
                    ('Bullet attributed to another player\'s ped (weapon %.0f)'):format(payload))
            end
        end
        local range, longRange = serverLaneWeaponInfo(payload)
        if not onFoot or not (range or longRange) then return false end
        local camera = lane.killCamera[sender]
        if type(camera) ~= 'table' or camera.epoch ~= WailsSessionSecurityPrivate.connectionEpochs[sender]
            or type(camera.previousHeading) ~= 'number'
        then
            return false
        end
        local rotOk, rotation = pcall(GetPlayerCameraRotation, sender)
        local shooterOk, shooterCoords = pcall(GetEntityCoords, senderPed)
        local victimOk, victimCoords = pcall(GetEntityCoords, hitEntity)
        if not rotOk or not rotation or not shooterOk or not victimOk or not shooterCoords or not victimCoords then
            return false
        end
        local dx, dy = victimCoords.x - shooterCoords.x, victimCoords.y - shooterCoords.y
        if dx * dx + dy * dy < lane.killAimMinDistance * lane.killAimMinDistance then return false end
        local function angle(a, b) return math.abs((a - b + 180) % 360 - 180) end
        local heading = math.deg(rotation.z)
        if angle(heading, camera.heading) > lane.killAimStableDegrees
            or angle(camera.heading, camera.previousHeading) > lane.killAimStableDegrees
        then
            return false
        end
        local bearing = math.deg(math.atan(-dx, dy))
        local off = angle(heading, bearing)
        if off <= lane.killAimDegrees then return false end
        return strike('kill-aim', lane.killAimStrikes, lane.killAimWindowMs,
            ('Gun hit %.0f degrees away from a steady camera (weapon %.0f)'):format(off, payload), true)
    end

    function serverLaneState.judgeIllegalHit(sender, senderPed, target, hitEntity, weaponType, hitComponent,
        willKill, illegalActive, aimlessActive)
        local lane = serverLaneState
        local P = WailsSessionSecurityPrivate
        if P.hasActionGrant(sender, 'weapon') == true then return false end
        local now = GetGameTimer()
        local epoch = P.connectionEpochs[sender]
        local payload = weaponType % 4294967296
        local range = serverLaneWeaponInfo(payload)
        local function strike(detection, key, threshold, windowMs, detail, spacingMs)
            CancelEvent()
            if spacingMs then
                local spaced = lane.hitStrikeAt[sender]
                if not spaced or spaced.epoch ~= epoch then
                    spaced = { epoch = epoch }
                    lane.hitStrikeAt[sender] = spaced
                end
                if spaced[key] and P.timerElapsed(now, spaced[key]) < spacingMs then return true end
                spaced[key] = now
            end
            local confirmed, count = strikeState(foreignEntityEventStrikes, sender, key, threshold, windowMs)
            logPlayerDev(sender, ('%s (player %d, weapon %.0f) %d/%d'):format(detail, target, payload, count, threshold))
            if confirmed then
                ban(sender, detection, detection == 'AntiAimlessHits'
                    and 'Player tried to land aimless hits (V288)'
                    or 'Player tried to land illegal hits (V287)')
            end
            return true
        end
        local shooterOk, shooter = pcall(GetEntityCoords, senderPed)
        local victimOk, victim = pcall(GetEntityCoords, hitEntity)
        local positioned = shooterOk and victimOk and shooter ~= nil and victim ~= nil
        local distance = positioned and #(shooter - victim) or nil

        if illegalActive then
            local senderBucketOk, senderBucket = pcall(GetPlayerRoutingBucket, sender)
            local targetBucketOk, targetBucket = pcall(GetPlayerRoutingBucket, target)
            if senderBucketOk and targetBucketOk and type(senderBucket) == 'number'
                and type(targetBucket) == 'number' and senderBucket ~= targetBucket
            then
                return strike('AntiIllegalHits', 'hit-bucket', lane.rareHitStrikes, lane.rareHitWindowMs,
                    ('Hit a player in routing bucket %d from bucket %d'):format(targetBucket, senderBucket))
            end
            if distance and distance > lane.outOfScopeDistance then
                return strike('AntiIllegalHits', 'hit-out-of-scope', lane.rareHitStrikes, lane.rareHitWindowMs,
                    ('Hit a player %.0fm away, beyond streaming range'):format(distance))
            end
            local healthOk, health = pcall(GetEntityHealth, senderPed)
            if healthOk and type(health) == 'number' and health <= 100 then
                return strike('AntiIllegalHits', 'hit-dead-shooter', lane.stateHitStrikes, lane.stateHitWindowMs,
                    'Hit a player while dead', lane.stateHitSpacingMs)
            end
            if not P.hasActionGrant(sender, 'appearance') then
                local visibleOk, visible = pcall(IsEntityVisible, senderPed)
                if visibleOk and (visible == false or visible == 0) then
                    return strike('AntiIllegalHits', 'hit-invisible', lane.rareHitStrikes, lane.rareHitWindowMs,
                        'Hit a player while invisible')
                end
            end
            local ragdollOk, ragdoll = pcall(IsPedRagdoll, senderPed)
            if ragdollOk and (ragdoll == true or ragdoll == 1) then
                return strike('AntiIllegalHits', 'hit-ragdoll', lane.stateHitStrikes, lane.stateHitWindowMs,
                    'Hit a player while ragdolled', lane.stateHitSpacingMs)
            end
            if not lane.rapidFireExempt then
                local exempt = {}
                for _, name in ipairs(lane.rapidFireExemptNames) do exempt[GetHashKey(name) % 4294967296] = true end
                lane.rapidFireExempt = exempt
            end
            if range and range >= 120 and not lane.rapidFireExempt[payload] then
                local rate = lane.hitRate[sender]
                if not rate or rate.epoch ~= epoch or P.timerElapsed(now, rate.startedAt) >= 1000 then
                    rate = { epoch = epoch, startedAt = now, count = 0 }
                    lane.hitRate[sender] = rate
                end
                rate.count = rate.count + 1
                if rate.count > lane.rapidFireHitsPerSecond then
                    CancelEvent()
                    if not rate.struck then
                        rate.struck = true
                        local confirmed, count = strikeState(foreignEntityEventStrikes, sender, 'hit-rapid-fire',
                            lane.rapidFireStrikes, lane.rapidFireWindowMs)
                        logPlayerDev(sender, ('more than %d player hits within 1s (weapon %.0f) %d/%d'):format(
                            lane.rapidFireHitsPerSecond, payload, count, lane.rapidFireStrikes))
                        if confirmed then
                            ban(sender, 'AntiIllegalHits', 'Player tried to land illegal hits (V235)')
                        end
                    end
                    return true
                end
            end
            if willKill then
                local kills = lane.massKills[sender]
                if not kills or kills.epoch ~= epoch then
                    kills = { epoch = epoch, victims = {} }
                    lane.massKills[sender] = kills
                end
                kills.victims[target] = now
                local distinct = 0
                for victimId, at in pairs(kills.victims) do
                    if P.timerElapsed(now, at) > lane.massKillWindowMs then
                        kills.victims[victimId] = nil
                    else
                        distinct = distinct + 1
                    end
                end
                if distinct >= lane.massKillVictims then
                    CancelEvent()
                    lane.massKills[sender] = nil
                    ban(sender, 'AntiIllegalHits', 'Player tried to land illegal hits (V236)')
                    return true
                end
            end
        end

        if not aimlessActive or not range or not positioned then return false end
        local vehicleOk, vehicle = pcall(GetVehiclePedIsIn, senderPed, false)
        local anyOk, anyVehicle = pcall(IsPedInAnyVehicle, senderPed, false)
        local movement = trustedMovement[sender]
        local onFoot = vehicleOk and vehicle == 0 and anyOk and anyVehicle ~= true and anyVehicle ~= 1
            and not (type(movement) == 'table' and movement.status == 'IN_VEHICLE')
        if not onFoot then return false end
        local function angle(a, b) return math.abs((a - b + 180) % 360 - 180) end
        local dx, dy, dz = victim.x - shooter.x, victim.y - shooter.y, victim.z - shooter.z
        local horizontal = math.sqrt(dx * dx + dy * dy)
        local bearing = math.deg(math.atan(-dx, dy))

        if distance >= lane.notAimingMinDistance then
            local aimOk, aiming = pcall(IsPlayerFreeAiming, sender)
            if aimOk and (aiming == false or aiming == 0) then
                return strike('AntiAimlessHits', 'hit-not-aiming', lane.aimStrikes, lane.aimWindowMs,
                    ('Hit a player %.0fm away without aiming'):format(distance))
            end
        end
        if distance >= lane.behindBackMinDistance then
            local headingOk, heading = pcall(GetEntityHeading, senderPed)
            if headingOk and type(heading) == 'number' and angle(heading, bearing) > lane.behindBackDegrees then
                return strike('AntiAimlessHits', 'hit-behind-back', lane.aimStrikes, lane.aimWindowMs,
                    ('Hit a player %.0f degrees behind the shooter'):format(angle(heading, bearing)))
            end
        end
        local camera = lane.killCamera[sender]
        if horizontal >= lane.cameraPitchMinDistance and type(camera) == 'table' and camera.epoch == epoch
            and type(camera.pitch) == 'number' and type(camera.previousPitch) == 'number'
            and angle(camera.pitch, camera.previousPitch) <= lane.killAimStableDegrees
        then
            local elevation = math.deg(math.atan(dz - lane.cameraEyeHeight, horizontal))
            local off = math.abs(camera.pitch - elevation)
            if off > lane.cameraPitchDegrees then
                return strike('AntiAimlessHits', 'hit-camera-pitch', lane.aimStrikes, lane.aimWindowMs,
                    ('Hit a player %.0f degrees above/below a steady camera'):format(off))
            end
        end
        if range >= 120 and distance >= lane.headshotMinDistance then
            local targetVehicleOk, targetVehicle = pcall(GetVehiclePedIsIn, hitEntity, false)
            if targetVehicleOk and targetVehicle == 0 then
                local ring = lane.headshots[sender]
                if not ring or ring.epoch ~= epoch then
                    ring = { epoch = epoch, hits = {} }
                    lane.headshots[sender] = ring
                end
                local hits = ring.hits
                hits[#hits + 1] = { at = now, head = hitComponent == lane.headComponent }
                while #hits > lane.headshotSamples
                    or (#hits > 0 and P.timerElapsed(now, hits[1].at) > lane.headshotMaxAgeMs)
                do
                    table.remove(hits, 1)
                end
                if #hits >= lane.headshotSamples then
                    local heads = 0
                    for index = 1, #hits do
                        if hits[index].head then heads = heads + 1 end
                    end
                    if heads >= lane.headshotLimit then
                        CancelEvent()
                        lane.headshots[sender] = nil
                        ban(sender, 'AntiAimlessHits', 'Player tried to land aimless hits (V237)')
                        return true
                    end
                end
            end
        end
        return false
    end

    function serverLaneState.judgeVehicleHit(sender, senderPed, vehicle, weaponType, damage, parentGlobalId)
        local lane = serverLaneState
        local payload = weaponType % 4294967296
        if not lane.vehicleWeapons then
            local hashes = {}
            for _, name in ipairs(lane.vehicleWeaponNames) do hashes[GetHashKey(name) % 4294967296] = true end
            lane.vehicleWeapons = hashes
        end
        if WailsSessionSecurityPrivate.hasActionGrant(sender, 'weapon') == true then return false end
        local function strike(key, detail, cancelOnly)
            CancelEvent()
            if cancelOnly == true then
                logPlayerDev(sender, ('%s against a vehicle (cancelled, no ban)'):format(detail))
                return true
            end
            local confirmed, count = strikeState(
                foreignEntityEventStrikes, sender, key, lane.vehicleHitStrikes, lane.vehicleHitWindowMs
            )
            logPlayerDev(sender, ('%s against a vehicle %d/%d'):format(detail, count, lane.vehicleHitStrikes))
            if confirmed then
                ban(sender, 'AntiVehicleExplode', 'Player tried to explode vehicle (V238)')
            end
            return true
        end
        if damage >= lane.killOverrideDamage then
            return strike('vehicle-damage',
                ('Bullet hit with damage %.0f (weapon %.0f)'):format(damage, payload))
        end
        local vehicleOk, shooterVehicle = pcall(GetVehiclePedIsIn, senderPed, false)
        local inside = vehicleOk and shooterVehicle == vehicle
        if not inside then
            for seat = -1, 8 do
                local seatOk, seatPed = pcall(GetPedInVehicleSeat, vehicle, seat)
                if seatOk and seatPed == senderPed then
                    inside = true
                    break
                end
            end
        end
        if inside then return false end
        local anyOk, anyVehicle = pcall(IsPedInAnyVehicle, senderPed, false)
        local movement = trustedMovement[sender]
        local onFoot = vehicleOk and shooterVehicle == 0 and anyOk and anyVehicle ~= true and anyVehicle ~= 1
            and not (type(movement) == 'table' and movement.status == 'IN_VEHICLE')
        if onFoot and lane.vehicleWeapons[payload] == true then
            return strike('vehicle-weapon', ('Vehicle weapon %.0f fired on foot'):format(payload))
        end
        if parentGlobalId and parentGlobalId > 0 then
            local parentOk, parent = pcall(NetworkGetEntityFromNetworkId, parentGlobalId)
            if parentOk and parent and parent ~= 0 and parent ~= senderPed and DoesEntityExist(parent)
                and GetEntityType(parent) == 1 and (IsPedAPlayer(parent) == true or IsPedAPlayer(parent) == 1)
            then
                return strike('vehicle-framing',
                    ('Bullet attributed to another player\'s ped (weapon %.0f)'):format(payload))
            end
        end
        local now = GetGameTimer()
        local epoch = WailsSessionSecurityPrivate.connectionEpochs[sender]
        if onFoot then
            local heldOk, held = pcall(GetSelectedPedWeapon, senderPed)
            if heldOk and type(held) == 'number' and payload ~= held % 4294967296
                and ignoredSpoofedBulletWeapons[payload] ~= true
            then
                local history = weaponHistory[sender]
                local justSwitched = history and type(history.previous) == 'number'
                    and history.connectionEpoch == epoch
                    and WailsSessionSecurityPrivate.timerElapsed(now, history.changedAt) <= 750
                    and history.previous % 4294967296 == payload
                if not justSwitched then
                    return strike('vehicle-weapon-mismatch',
                        ('Hit with weapon %.0f while holding %.0f'):format(payload, held % 4294967296))
                end
            end
        end
        local weaponRange = serverLaneWeaponInfo(payload)
        if weaponRange and weaponRange >= 120 then
            if not lane.rapidFireExempt then
                local exempt = {}
                for _, name in ipairs(lane.rapidFireExemptNames) do exempt[GetHashKey(name) % 4294967296] = true end
                lane.rapidFireExempt = exempt
            end
            if not lane.rapidFireExempt[payload] then
                local rate = lane.vehicleHitRate[sender]
                if not rate or rate.epoch ~= epoch or WailsSessionSecurityPrivate.timerElapsed(now, rate.startedAt) >= 1000 then
                    rate = { epoch = epoch, startedAt = now, count = 0 }
                    lane.vehicleHitRate[sender] = rate
                end
                rate.count = rate.count + 1
                if rate.count > lane.rapidFireHitsPerSecond then
                    if rate.struck then
                        CancelEvent()
                        return true
                    end
                    rate.struck = true
                    return strike('vehicle-rapid',
                        ('More than %d hits per second with weapon %.0f'):format(lane.rapidFireHitsPerSecond, payload))
                end
            end
        end
        local budget = lane.vehicleDamage[sender]
        if not budget or budget.epoch ~= epoch or WailsSessionSecurityPrivate.timerElapsed(now, budget.startedAt) >= 1000 then
            budget = { epoch = epoch, startedAt = now, total = 0 }
            lane.vehicleDamage[sender] = budget
        end
        budget.total = budget.total + damage
        if budget.total > lane.vehicleDamageBudget then
            return strike('vehicle-budget',
                ('%.0f damage dealt to vehicles within one second (weapon %.0f)'):format(budget.total, payload), true)
        end
        local range = onFoot and weaponRange or nil
        if range then
            local shooterOk, shooterCoords = pcall(GetEntityCoords, senderPed)
            local targetOk, targetCoords = pcall(GetEntityCoords, vehicle)
            if shooterOk and targetOk and shooterCoords and targetCoords then
                local cap = range * lane.componentRangeModifier * lane.rangeFactor + lane.rangeSlack
                local distance = #(shooterCoords - targetCoords)
                if distance > cap then
                    return strike('vehicle-range',
                        ('Gun hit at %.0fm with weapon %.0f (cap %.0fm)'):format(distance, payload, cap), true)
                end
            end
        end
        lane.noteVehicleHit(sender, vehicle, damage, now, epoch)
        return false
    end

    function serverLaneState.noteVehicleHit(sender, vehicle, damage, now, epoch)
        local lane = serverLaneState
        local watch = lane.vehicleWatch[vehicle]
        if watch and (watch.sender ~= sender or watch.epoch ~= epoch
            or WailsSessionSecurityPrivate.timerElapsed(now, watch.lastAt) > lane.vehicleWatchTtlMs)
        then
            watch = nil
        end
        if not watch then
            local count = 0
            for _ in pairs(lane.vehicleWatch) do count = count + 1 end
            if count >= lane.vehicleWatchMax then return end
            local bodyOk, body = pcall(GetVehicleBodyHealth, vehicle)
            local engineOk, engine = pcall(GetVehicleEngineHealth, vehicle)
            if not (bodyOk and engineOk and tonumber(body) and tonumber(engine)) then return end
            if tonumber(body) < lane.collapseMinHealth or tonumber(engine) < lane.collapseMinHealth then return end
            local netOk, netId = pcall(NetworkGetNetworkIdFromEntity, vehicle)
            watch = {
                sender = sender, epoch = epoch, startedAt = now, hits = 0, damage = 0,
                body = tonumber(body), engine = tonumber(engine), netId = netOk and tonumber(netId) or 0,
            }
            lane.vehicleWatch[vehicle] = watch
        end
        watch.hits = watch.hits + 1
        watch.damage = watch.damage + damage
        watch.lastAt = now
    end

    function serverLaneState.vehicleCollapsed(vehicle, watch, now, body, engine)
        local lane = serverLaneState
        local posOk, pos = pcall(GetEntityCoords, vehicle)
        local key = (watch.netId and watch.netId ~= 0) and watch.netId or ('h' .. tostring(vehicle))
        lane.collapsed[key] = {
            at = now, pos = posOk and pos or nil, sender = watch.sender, epoch = watch.epoch, hits = watch.hits,
        }
        local kept = 0
        for _ in pairs(lane.collapsed) do kept = kept + 1 end
        if kept > lane.collapsedMax then
            local oldestKey, oldestAt
            for recordKey, record in pairs(lane.collapsed) do
                if not oldestAt or record.at < oldestAt then oldestKey, oldestAt = recordKey, record.at end
            end
            lane.collapsed[oldestKey] = nil
        end
        if type(SetVehicleBodyHealth) == 'function' then pcall(SetVehicleBodyHealth, vehicle, watch.body + 0.0) end
        if type(SetVehicleEngineHealth) == 'function' then pcall(SetVehicleEngineHealth, vehicle, watch.engine + 0.0) end
        local confirmed, count = strikeState(
            foreignEntityEventStrikes, watch.sender, 'vehicle-collapse', lane.collapseStrikes, lane.collapseWindowMs
        )
        logPlayerDev(watch.sender, ('vehicle fell from %.0f to %.0f health after %d hits %d/%d'):format(
            watch.body + watch.engine, (tonumber(body) or 0) + (tonumber(engine) or 0), watch.hits,
            count, lane.collapseStrikes
        ))
        if confirmed and WailsSessionSecurityPrivate.connectionEpochs[watch.sender] == watch.epoch then
            ban(watch.sender, 'AntiVehicleExplode', 'Player tried to explode vehicle (V239)')
        end
    end

    function serverLaneState.scanVehicleCollapse(now)
        local lane = serverLaneState
        for vehicle, watch in pairs(lane.vehicleWatch) do
            if WailsSessionSecurityPrivate.timerElapsed(now, watch.lastAt) > lane.vehicleWatchTtlMs
                or not DoesEntityExist(vehicle)
            then
                lane.vehicleWatch[vehicle] = nil
            else
                local bodyOk, body = pcall(GetVehicleBodyHealth, vehicle)
                local engineOk, engine = pcall(GetVehicleEngineHealth, vehicle)
                if bodyOk and engineOk and tonumber(body) and tonumber(engine)
                    and watch.hits <= lane.collapseMaxHits
                    and WailsSessionSecurityPrivate.timerElapsed(now, watch.startedAt) <= lane.collapseMaxMs
                    and tonumber(body) + tonumber(engine) <= (watch.body + watch.engine) * lane.collapseRatio
                then
                    lane.vehicleWatch[vehicle] = nil
                    lane.vehicleCollapsed(vehicle, watch, now, body, engine)
                end
            end
        end
    end

    function serverLaneState.judgeVehicleExplosion(explosionType, data, now)
        local lane = serverLaneState
        if lane.vehicleExplosionTypes[explosionType] ~= true then return false end
        local px, py, pz = tonumber(data.posX), tonumber(data.posY), tonumber(data.posZ)
        if not (px and py and pz) then return false end
        local at = vector3(px, py, pz)
        for vehicle, watch in pairs(lane.vehicleWatch) do
            if watch.hits <= lane.collapseMaxHits
                and WailsSessionSecurityPrivate.timerElapsed(now, watch.startedAt) <= lane.collapseMaxMs
                and DoesEntityExist(vehicle)
            then
                local posOk, pos = pcall(GetEntityCoords, vehicle)
                if posOk and pos and #(pos - at) <= lane.collapseCancelRadius then
                    lane.vehicleWatch[vehicle] = nil
                    lane.vehicleCollapsed(vehicle, watch, now, 0, 0)
                    return true
                end
            end
        end
        for key, record in pairs(lane.collapsed) do
            if WailsSessionSecurityPrivate.timerElapsed(now, record.at) > lane.collapseCancelMs then
                lane.collapsed[key] = nil
            elseif record.pos and #(record.pos - at) <= lane.collapseCancelRadius then
                return true
            end
        end
        return false
    end

    function serverLaneState.judgeCollapseReport(src, netId)
        local lane = serverLaneState
        local now = GetGameTimer()
        local record = lane.collapsed[netId]
        if record and WailsSessionSecurityPrivate.timerElapsed(now, record.at) <= lane.collapseReportMs then
            return record.sender == src and 'seen' or 'other'
        end
        if not netId or netId == 0 then return 'unconfirmed' end
        local vehicleOk, vehicle = pcall(NetworkGetEntityFromNetworkId, netId)
        if not vehicleOk or type(vehicle) ~= 'number' or vehicle == 0 or not DoesEntityExist(vehicle)
            or GetEntityType(vehicle) ~= 2
        then
            return 'unconfirmed'
        end
        local bodyOk, body = pcall(GetVehicleBodyHealth, vehicle)
        local engineOk, engine = pcall(GetVehicleEngineHealth, vehicle)
        if not (bodyOk and engineOk and tonumber(body) and tonumber(engine)) or tonumber(body) + tonumber(engine) > 250 then
            return 'unconfirmed'
        end
        local ped = GetPlayerPed(src)
        if not ped or ped == 0 or not DoesEntityExist(ped) then return 'unconfirmed' end
        local heldOk, held = pcall(GetSelectedPedWeapon, ped)
        local range = heldOk and type(held) == 'number' and serverLaneWeaponInfo(held % 4294967296) or nil
        if not range then return 'unconfirmed' end
        local shooterOk, shooterCoords = pcall(GetEntityCoords, ped)
        local targetOk, targetCoords = pcall(GetEntityCoords, vehicle)
        if not (shooterOk and targetOk and shooterCoords and targetCoords)
            or #(shooterCoords - targetCoords) > range * lane.componentRangeModifier * lane.rangeFactor + lane.rangeSlack
        then
            return 'unconfirmed'
        end
        local confirmed, count = strikeState(
            foreignEntityEventStrikes, src, 'vehicle-collapse-report', lane.collapseStrikes, lane.collapseWindowMs
        )
        logPlayerDev(src, ('client reported a vehicle collapse the server confirmed %d/%d'):format(count, lane.collapseStrikes))
        return confirmed and 'ban' or 'hold'
    end
    WailsSessionSecurityPrivate.judgeVehicleCollapseReport = serverLaneState.judgeCollapseReport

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
            return ban(sender, 'AntiKill', 'Player tried to kill players (V240)')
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
                return ban(sender, 'AntiKill', 'Player tried to kill players (V241)')
            end
        end

        local senderPed = GetPlayerPed(sender)
        local hitEntity = type(data.hitGlobalId) == 'number'
            and data.hitGlobalId ~= 0 and NetworkGetEntityFromNetworkId(data.hitGlobalId) or 0
        local hitLive = hitEntity ~= 0 and DoesEntityExist(hitEntity)
        local hitIsPlayerPed = hitLive and IsPedAPlayer(hitEntity)
        local hitOwner = hitIsPlayerPed and validPlayer(NetworkGetEntityOwner(hitEntity)) or nil
        local senderPedLive = senderPed and senderPed ~= 0 and DoesEntityExist(senderPed)
        if hitOwner and hitOwner ~= sender then
            WailsSessionSecurityPrivate.recordCheatIncident(sender, nil, hitOwner)
            if data.willKill == true then
                local victims = WailsSessionSecurityPrivate.deadPlayersByAttacker[sender]
                if type(victims) ~= 'table' then
                    victims = {}
                    WailsSessionSecurityPrivate.deadPlayersByAttacker[sender] = victims
                end
                if #victims >= 32 then table.remove(victims, 1) end
                victims[#victims + 1] = { at = os.time(), target = hitOwner }
            end
        end
        if antiKillActive and fists and flags == 522 and hitLive and senderPed ~= 0
            and #(GetEntityCoords(senderPed) - GetEntityCoords(hitEntity)) > 5.0
        then
            local exceeded = exceedsRate(sender, 'anti-kill:punch-distance', 10, 2500)
            if exceeded then
                CancelEvent()
                return ban(sender, 'AntiKill', 'Player tried to kill players (V242)')
            end
        end
        if antiKillActive and (damageType == 3 or damageType == 10) and not fists
            and hitIsPlayerPed and hitOwner ~= sender
            and senderPedLive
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
                        return ban(sender, 'AntiKill', 'Player tried to kill players (V243)')
                    end
                    return
                end
            end
        end
        local hitPlayerTarget = (DEV or remoteKillActive or illegalHitsActive or aimlessHitsActive)
            and hitOwner or nil
        if hitPlayerTarget == sender then hitPlayerTarget = nil end
        if DEV and hitPlayerTarget then
            logPlayerDev(sender, ('hit player %d weapon=%.0f damage=%s override=%s flags=%s type=%s parent=%s willKill=%s held=%s'):format(
                hitPlayerTarget, weaponType % 4294967296, tostring(damage), tostring(data.overrideDefaultDamage),
                tostring(flags), tostring(damageType), tostring(parentGlobalId), tostring(data.willKill),
                tostring(senderPed ~= 0 and GetSelectedPedWeapon(senderPed) or nil)
            ))
        end
        if hitPlayerTarget and (damageType == 3 or damageType == 10) and not fists
            and senderPedLive
            and remoteKillActive
            and serverLaneState.judgeRemoteKill(
                sender, senderPed, hitPlayerTarget, hitEntity, weaponType, damage, parentGlobalId
            )
        then
            return
        end
        if hitPlayerTarget and (damageType == 3 or damageType == 10) and not fists
            and senderPedLive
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
                and hitLive and GetEntityType(hitEntity) == 2
            if impossiblePlayerPunch or impossibleVehiclePunch then
                CancelEvent()
                return ban(sender, 'AntiSuperPunch', 'Player tried to use super punch (V244)')
            end
        end
        if DEV and hitLive and GetEntityType(hitEntity) == 2 then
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
            and hitLive and GetEntityType(hitEntity) == 2
            and senderPedLive
            and serverLaneState.judgeVehicleHit(sender, senderPed, hitEntity, weaponType, damage, parentGlobalId)
        then
            return
        end

        local lane = serverLaneState
        local hitExists = hitLive
        local senderPedValid = senderPedLive
        local hitType = hitExists and senderPedValid and GetEntityType(hitEntity) or nil
        if hitType == 1 and serverLaneWeaponInfo(weaponType)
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
        if hitExists and senderPedValid and hitIsPlayerPed and activeFor(sender, 'AntiLongRangeHits') then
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
                        return ban(sender, 'AntiLongRangeHits', 'Player tried to land long range hits (V245)')
                    end
                    return
                end
            end
        end
        local mayHaveYielded = false
        if hitType == 2 and damage > 0 then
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
                and not WailsSessionSecurityPrivate.clientHolderExcuses(driver, 'vehicle-godmode', nil, data.hitGlobalId)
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
                        mayHaveYielded = true
                        ban(driver, 'AntiReplicatedVehicleGodmode', 'Player tried to use replicated vehicle godmode (V246)')
                    end
                end
            end
        end

        local senderPedExists = senderPedLive
        if mayHaveYielded then
            senderPedExists = senderPed and senderPed ~= 0 and DoesEntityExist(senderPed)
        end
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
                        return ban(sender, 'AntiSpoofedBullets', 'Player tried to use spoofed bullets (V247)')
                    end
                end
            end
        end

        if enabled('Anti-Invincible V2') and damage > 0
            and type(data.hitGlobalId) == 'number' and data.hitGlobalId ~= 0
        then
            local targetPed, target = hitEntity, hitOwner
            if mayHaveYielded then
                targetPed = NetworkGetEntityFromNetworkId(data.hitGlobalId)
                target = targetPed and targetPed ~= 0 and DoesEntityExist(targetPed)
                    and IsPedAPlayer(targetPed) and validPlayer(NetworkGetEntityOwner(targetPed)) or nil
            end
            local plausibleHit = false
            if target and senderPedExists then
                local okS, sPos = pcall(GetEntityCoords, senderPed)
                local okT, tPos = pcall(GetEntityCoords, targetPed)
                plausibleHit = okS and okT and #(sPos - tPos) <= 250.0
            end
            if target and target ~= sender and plausibleHit and GetEntityHealth(targetPed) > 100
                and activeFor(target, 'Anti-Invincible V2')
                and not WailsSessionSecurityPrivate.clientHolderExcuses(target, 'invincible-v2')
                and not WailsSessionSecurityPrivate.hasActionGrant(target, 'protection')
                and not (WailsSessionSecurityPrivate.hitCancelledElsewhere
                    and WailsSessionSecurityPrivate.hitCancelledElsewhere(target, sender))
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
                local hitAt = GetGameTimer()
                CreateThread(function()
                    Wait(800)
                    if not activeFor(target, 'Anti-Invincible V2')
                        or WailsSessionSecurityPrivate.connectionEpochs[target] ~= targetEpoch
                        or GetPlayerName(target) == nil
                        or not DoesEntityExist(targetPed)
                        or GetEntityHealth(targetPed) <= 100
                        or WailsSessionSecurityPrivate.clientHolderExcuses(target, 'invincible-v2')
                        or WailsSessionSecurityPrivate.hasActionGrant(target, 'protection')
                        or (WailsSessionSecurityPrivate.hitCancelledElsewhere
                            and WailsSessionSecurityPrivate.hitCancelledElsewhere(target, sender, hitAt))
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
                                'Player tried to use invincible (V289)'
                            )
                            logPlayerDev(target, ('invincible: four damaging events without a health/armour decrease (%d -> %d)'):format(
                                before,
                                after
                            ))
                        end
                    else
                        invincibleShots[target] = nil
                    end
                end)
            end
        end
    end)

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

    local function vehicleHasAnyOccupant(vehicle)
        for seat = -1, 31 do
            local readOk, occupant = pcall(GetPedInVehicleSeat, vehicle, seat)
            if not readOk or occupant == nil or occupant ~= 0 then return true end
        end
        return false
    end

    function serverLaneState.scanRemoteVehicleControl(now) LPH_ATTRIBUTES(PRESET(FAST))
        local lane = serverLaneState
        if not enabled('AntiRemoteVehicleControl') then
            lane.remoteVehicleLast, lane.remoteVehicleStruck = {}, {}
            return
        end
        local players = GetPlayers()
        if #players < 2 then
            lane.remoteVehicleLast = {}
            return
        end
        local pedCoords, peds = {}, {}
        for _, playerId in ipairs(players) do
            local src = tonumber(playerId)
            local ped = src and GetPlayerPed(src) or 0
            if ped and ped ~= 0 then
                local coordsOk, coords = pcall(GetEntityCoords, ped)
                if coordsOk and coords then
                    pedCoords[src] = coords
                    peds[#peds + 1] = { src = src, coords = coords }
                end
            end
        end
        local vehiclesOk, vehicles = pcall(GetAllVehicles)
        if not vehiclesOk or type(vehicles) ~= 'table' then return end
        local seen, struck = {}, {}
        local ownerRadiusSquared = lane.remoteVehicleOwnerDistance * lane.remoteVehicleOwnerDistance
        for _, vehicle in ipairs(vehicles) do
            local ownerOk, owner = pcall(NetworkGetEntityOwner, vehicle)
            local ownerCoords = ownerOk and pedCoords[owner] or nil
            if ownerCoords then
                local coordsOk, coords = pcall(GetEntityCoords, vehicle)
                if coordsOk and coords then
                    local last = lane.remoteVehicleLast[vehicle]
                    seen[vehicle] = { pos = coords, owner = owner }
                    if lane.remoteVehicleStruck[vehicle] then struck[vehicle] = true end
                    local ox, oy, oz = coords.x - ownerCoords.x, coords.y - ownerCoords.y, coords.z - ownerCoords.z
                    if ox * ox + oy * oy + oz * oz > ownerRadiusSquared and not struck[vehicle] then
                        local victim = nil
                        for index = 1, #peds do
                            local other = peds[index]
                            if other.src ~= owner and #(other.coords - coords) <= lane.remoteVehicleVictimRadius then
                                victim = other.src
                                break
                            end
                        end
                        local attachedOk, attachedTo = pcall(GetEntityAttachedTo, vehicle)
                        if victim and attachedOk and attachedTo == 0 and not vehicleHasAnyOccupant(vehicle) then
                            local speedOk, speed = pcall(GetEntitySpeed, vehicle)
                            local jumped = last and last.owner == owner and #(coords - last.pos) > lane.remoteVehicleJump
                            if (speedOk and type(speed) == 'number' and speed >= lane.remoteVehicleSpeed) or jumped then
                                if activeFor(owner, 'AntiRemoteVehicleControl')
                                    and WailsSessionSecurityPrivate.hasActionGrant(owner, 'entity') ~= true
                                then
                                    struck[vehicle] = true
                                    WailsSessionSecurityPrivate.recordCheatIncident(owner, coords, victim)
                                    pcall(DeleteEntity, vehicle)
                                    local confirmed, count = strikeState(
                                        foreignEntityEventStrikes, owner, 'remote-vehicle',
                                        lane.remoteVehicleStrikes, lane.remoteVehicleWindowMs
                                    )
                                    logPlayerDev(owner, ('deleted empty vehicle driven at player %d from %.0fm away (%s) %d/%d'):format(
                                        victim, math.sqrt(ox * ox + oy * oy + oz * oz), jumped and 'jumped' or 'moving',
                                        count, lane.remoteVehicleStrikes
                                    ))
                                    if confirmed then
                                        ban(owner, 'AntiRemoteVehicleControl', 'Player tried to control vehicles remotely (V248)')
                                    end
                                end
                            end
                        end
                    end
                end
            end
        end
        lane.remoteVehicleLast, lane.remoteVehicleStruck = seen, struck
    end
    CreateThread(function()
        while true do
            Wait(1000)
            local scanOk, scanError = pcall(serverLaneState.scanRemoteVehicleControl, GetGameTimer())
            if not scanOk then logDev('remote vehicle scan failed: ' .. tostring(scanError)) end
        end
    end)
    CreateThread(function()
        while true do
            Wait(250)
            if next(serverLaneState.vehicleWatch) ~= nil then
                local scanOk, scanError = pcall(serverLaneState.scanVehicleCollapse, GetGameTimer())
                if not scanOk then logDev('vehicle collapse scan failed: ' .. tostring(scanError)) end
            end
        end
    end)

    function serverLaneState.recordExplosion(data)
        local lane = serverLaneState
        local px, py, pz = tonumber(data.posX), tonumber(data.posY), tonumber(data.posZ)
        if not px or not py or not pz then return end
        lane.recentExplosions[lane.recentExplosionNext] = { pos = vector3(px, py, pz), at = GetGameTimer() }
        lane.recentExplosionNext = lane.recentExplosionNext % lane.telekinesisExplosionLimit + 1
    end

    function serverLaneState.telekinesisExplained(sample, now, fast)
        local lane = serverLaneState
        for _, explosion in pairs(lane.recentExplosions) do
            if now - explosion.at <= lane.telekinesisExplosionMs
                and (#(explosion.pos - sample.pos) <= lane.telekinesisExplosionRadius
                    or #(explosion.pos - sample.prev) <= lane.telekinesisExplosionRadius)
            then
                return true
            end
        end
        for index = 1, #fast do
            local other = fast[index]
            if other.handle ~= sample.handle
                and (#(other.pos - sample.pos) <= lane.telekinesisRamRadius
                    or #(other.pos - sample.prev) <= lane.telekinesisRamRadius)
            then
                if other.rammer == nil then
                    local typeOk, vehicleType = pcall(GetVehicleType, other.handle)
                    other.rammer = (typeOk and vehicleType == 'train') or vehicleHasAnyOccupant(other.handle)
                end
                if other.rammer then return true end
            end
        end
        return false
    end

    function serverLaneState.restoreVehicle(vehicle, target, rotation)
        if not target then return end
        local function apply()
            if not DoesEntityExist(vehicle) or vehicleHasAnyOccupant(vehicle) then return end
            pcall(SetEntityVelocity, vehicle, 0.0, 0.0, 0.0)
            local coordsOk, coords = pcall(GetEntityCoords, vehicle)
            if coordsOk and coords and #(coords - target) > 1.0 then
                pcall(SetEntityCoords, vehicle, target.x, target.y, target.z, false, false, false, false)
                if rotation then pcall(SetEntityRotation, vehicle, rotation.x, rotation.y, rotation.z, 2, true) end
            end
        end
        for _, delay in ipairs(serverLaneState.telekinesisRestoreMs) do
            if delay == 0 then pcall(apply) else Citizen.SetTimeout(delay, function() pcall(apply) end) end
        end
    end

    function serverLaneState.scanVehicleTelekinesis(now) LPH_ATTRIBUTES(PRESET(FAST))
        local lane = serverLaneState
        if not enabled('AntiVehicleTelekinesis') then
            lane.telekinesisLast, lane.telekinesisStruck, lane.recentExplosions = {}, {}, {}
            return
        end
        local vehiclesOk, vehicles = pcall(GetAllVehicles)
        if not vehiclesOk or type(vehicles) ~= 'table' then return end
        local seen, struck, candidates, fast = {}, {}, {}, {}
        local lastSamples, struckSamples = lane.telekinesisLast, lane.telekinesisStruck
        local speedReuse, ramSpeed, maxGapMs = lane.telekinesisSpeedReuse, lane.telekinesisRamSpeed, lane.telekinesisMaxGapMs
        local launchDelta, launchSpeed, launchAccel =
            lane.telekinesisLaunchDelta, lane.telekinesisLaunchSpeed, lane.telekinesisLaunchAccel
        local dragMaxSpeed, dragRate, dragSamples, dragHoldMs =
            lane.telekinesisDragMaxSpeed, lane.telekinesisDragRate, lane.telekinesisDragSamples, lane.telekinesisDragHoldMs
        local anchorMs, driveSpeed = lane.telekinesisAnchorMs, lane.telekinesisDriveSpeed
        local fastParkedOk = launchDelta > 0 and dragRate > 0
        local parkedRefreshOk = fastParkedOk and launchSpeed > 0.5 and ramSpeed > 0.5
        for _, vehicle in ipairs(vehicles) do
            local last = lastSamples[vehicle]
            local coordsOk, coords = pcall(GetEntityCoords, vehicle)
            local moved
            if last and coordsOk and coords then moved = #(coords - last.pos) end
            repeat
                local rest
                if moved == 0 and fastParkedOk then
                    rest = last.rest
                    if rest == nil then
                        rest = last.anchor ~= nil and last.dragStreak == 0 and last.kind == nil
                        last.rest = rest
                    end
                end
                if rest and last.speedAge < speedReuse and struckSamples[vehicle] == nil then
                    local lastSpeed, elapsed = last.speed, now - last.at
                    if lastSpeed < ramSpeed and elapsed > 0 and elapsed <= maxGapMs then
                        local settled = nil
                        local newStill = nil
                        if lastSpeed < 0.5 then
                            settled = last.stillSince or last.at
                            newStill = settled
                            if now - settled >= anchorMs then
                                local far = last.anchorFar
                                if far == nil then
                                    far = #(coords - last.anchor.pos) > 0.5
                                    last.anchorFar = far
                                end
                                if far then settled = false end
                            end
                        elseif lastSpeed >= driveSpeed then
                            settled = false
                        end
                        if settled ~= false then
                            last.prev = last.pos
                            last.pos = coords
                            last.speedAge = last.speedAge + 1
                            last.at = now
                            last.stillSince = newStill
                            seen[vehicle] = last
                            break
                        end
                    end
                end
                local speedOk, speed, speedAge = true, nil, 0
                if moved and type(last.speed) == 'number'
                    and last.speedAge < speedReuse and moved < 0.05
                then
                    speed, speedAge = last.speed, last.speedAge + 1
                else
                    speedOk, speed = pcall(GetEntitySpeed, vehicle)
                end
                if coordsOk and coords and speedOk and type(speed) == 'number' and speed == speed then
                    if rest and parkedRefreshOk and speed < 0.5 and last.rammer == nil
                        and struckSamples[vehicle] == nil
                    then
                        local gap = now - last.at
                        if gap > 0 and gap <= maxGapMs then
                            local stillSince = last.stillSince or last.at
                            local far = false
                            if now - stillSince >= anchorMs then
                                far = last.anchorFar
                                if far == nil then
                                    far = #(coords - last.anchor.pos) > 0.5
                                    last.anchorFar = far
                                end
                            end
                            if not far then
                                last.prev = last.pos
                                last.pos = coords
                                last.speed = speed
                                last.speedAge = speedAge
                                last.at = now
                                last.stillSince = stillSince
                                seen[vehicle] = last
                                break
                            end
                        end
                    end
                    local sample = {
                        handle = vehicle, pos = coords, speed = speed, speedAge = speedAge, at = now, dragStreak = 0,
                        anchor = last and last.anchor or nil,
                    }
                    seen[vehicle] = sample
                    local struckUntil = struckSamples[vehicle]
                    if struckUntil and now < struckUntil then struck[vehicle] = struckUntil end
                    if speed >= ramSpeed then fast[#fast + 1] = sample end
                    local elapsed = last and now - last.at or 0
                    if last and elapsed > 0 and elapsed <= maxGapMs and not struck[vehicle] then
                        sample.prev = last.pos
                        local gained = speed - last.speed
                        if gained >= launchDelta and speed >= launchSpeed
                            and gained * 1000 / elapsed >= launchAccel
                        then
                            sample.kind = 'launch'
                            sample.gained, sample.elapsed = gained, elapsed
                            candidates[#candidates + 1] = sample
                        elseif speed < dragMaxSpeed and last.speed < dragMaxSpeed
                            and moved * 1000 / elapsed >= dragRate
                        then
                            local ownerOk, owner = pcall(NetworkGetEntityOwner, vehicle)
                            sample.owner = ownerOk and owner or nil
                            local continued = last.dragStreak > 0 and sample.owner ~= nil and sample.owner == last.owner
                            sample.dragStreak = continued and last.dragStreak + 1 or 1
                            sample.dragFrom = continued and last.dragFrom or last.pos
                            sample.dragAt = now
                            sample.rate = moved * 1000 / elapsed
                            if sample.dragStreak >= dragSamples then
                                sample.kind = 'drag'
                                candidates[#candidates + 1] = sample
                            end
                        elseif last.dragStreak > 0 and speed < dragMaxSpeed
                            and moved < 0.05
                            and WailsSessionSecurityPrivate.timerElapsed(now, last.dragAt) <= dragHoldMs
                        then
                            sample.dragStreak, sample.dragFrom, sample.dragAt = last.dragStreak, last.dragFrom, last.dragAt
                            sample.owner, sample.rate = last.owner, last.rate
                        end
                    end
                    if last and speed < 0.5 and moved < 0.2 then
                        sample.stillSince = last.stillSince or last.at
                        if now - sample.stillSince >= anchorMs
                            and (sample.anchor == nil or #(coords - sample.anchor.pos) > 0.5)
                        then
                            local rotationOk, rotation = pcall(GetEntityRotation, vehicle)
                            sample.anchor = { pos = coords, rot = rotationOk and rotation or nil }
                        end
                    elseif speed >= driveSpeed and sample.kind == nil then
                        sample.anchor = nil
                    end
                end
            until true
        end
        lane.telekinesisLast = seen
        for _, sample in ipairs(candidates) do
            local vehicle = sample.handle
            local ownerOk, owner = pcall(NetworkGetEntityOwner, vehicle)
            local ownerPed = ownerOk and type(owner) == 'number' and owner > 0 and GetPlayerPed(owner) or 0
            local attachedOk, attachedTo = pcall(GetEntityAttachedTo, vehicle)
            local typeOk, vehicleType = pcall(GetVehicleType, vehicle)
            if ownerPed and ownerPed ~= 0 and attachedOk and attachedTo == 0
                and typeOk and vehicleType ~= 'train'
                and not struck[vehicle]
                and not vehicleHasAnyOccupant(vehicle)
                and (sample.kind == 'drag' or not serverLaneState.telekinesisExplained(sample, now, fast))
                and activeFor(owner, 'AntiVehicleTelekinesis')
                and WailsSessionSecurityPrivate.hasActionGrant(owner, 'entity') ~= true
                and not WailsSessionSecurityPrivate.hasClientReportActionWindow(owner, 'AntiVehicleTelekinesis')
            then
                struck[vehicle] = now + lane.telekinesisRestoreMs[#lane.telekinesisRestoreMs] + 1000
                local launch = sample.kind == 'launch'
                local anchor = sample.anchor
                WailsSessionSecurityPrivate.recordCheatIncident(owner, sample.pos)
                if sample.prev then WailsSessionSecurityPrivate.recordCheatIncident(owner, sample.prev) end
                serverLaneState.restoreVehicle(
                    vehicle,
                    anchor and anchor.pos or (launch and sample.prev or sample.dragFrom),
                    anchor and anchor.rot or nil
                )
                local confirmed, count = strikeState(
                    foreignEntityEventStrikes, owner, launch and 'telekinesis-launch' or 'telekinesis-drag',
                    launch and lane.telekinesisLaunchStrikes or lane.telekinesisDragStrikes, lane.telekinesisWindowMs
                )
                if launch then
                    logPlayerDev(owner, ('returned empty vehicle launched to %.0f m/s (+%.0f in %d ms) %d/%d'):format(
                        sample.speed, sample.gained, sample.elapsed, count, lane.telekinesisLaunchStrikes
                    ))
                    if confirmed then
                        ban(owner, 'AntiVehicleTelekinesis', 'Player tried to use vehicle telekinesis (V249)')
                    end
                else
                    logPlayerDev(owner, ('returned empty vehicle dragged at %.1f m/s with zero velocity %d/%d'):format(
                        sample.rate, count, lane.telekinesisDragStrikes
                    ))
                    if confirmed then
                        ban(owner, 'AntiVehicleTelekinesis', 'Player tried to use vehicle telekinesis (V250)')
                    end
                end
            end
        end
        lane.telekinesisStruck = struck
    end
    CreateThread(function()
        while true do
            Wait(serverLaneState.telekinesisScanMs)
            local scanOk, scanError = pcall(serverLaneState.scanVehicleTelekinesis, GetGameTimer())
            if not scanOk then logDev('vehicle telekinesis scan failed: ' .. tostring(scanError)) end
        end
    end)

    function serverLaneState.readHijackSnapshot(vehicle, previous, now, details) LPH_ATTRIBUTES(PRESET(FAST))
        local P = WailsSessionSecurityPrivate
        local coordsOk, coords = pcall(GetEntityCoords, vehicle)
        if not coordsOk or not coords then return previous end
        local headingOk, heading = pcall(GetEntityHeading, vehicle)
        local snapshot = {
            pos = coords,
            heading = headingOk and tonumber(heading) or (previous and previous.heading) or 0.0,
            model = previous and previous.model,
            vehicleType = previous and previous.vehicleType,
            plate = previous and previous.plate,
            primary = previous and previous.primary,
            secondary = previous and previous.secondary,
            detailsAt = previous and previous.detailsAt,
        }
        if snapshot.model == nil then
            local modelOk, model = pcall(GetEntityModel, vehicle)
            local typeOk, vehicleType = pcall(GetVehicleType, vehicle)
            snapshot.model = modelOk and tonumber(model) or nil
            snapshot.vehicleType = typeOk and type(vehicleType) == 'string' and vehicleType or nil
        end
        if details and (snapshot.detailsAt == nil
            or P.timerElapsed(now, snapshot.detailsAt) >= serverLaneState.hijackDetailsMs)
        then
            local plateOk, plate = pcall(GetVehicleNumberPlateText, vehicle)
            if plateOk and type(plate) == 'string' then snapshot.plate = plate:sub(1, 8) end
            local coloursOk, primary, secondary = pcall(GetVehicleColours, vehicle)
            if coloursOk and type(primary) == 'number' and type(secondary) == 'number' then
                snapshot.primary, snapshot.secondary = primary, secondary
            end
            snapshot.detailsAt = now
        end
        return snapshot
    end

    function serverLaneState.restoreHijackedVehicle(snapshot, attacker, driver, driverAt, driverEpoch)
        local P = WailsSessionSecurityPrivate
        local lane = serverLaneState
        if not enabled('RestoreHijackedVehicles') or type(snapshot) ~= 'table' or not snapshot.pos
            or type(snapshot.model) ~= 'number' or type(snapshot.vehicleType) ~= 'string'
            or snapshot.vehicleType == 'train'
        then
            return false
        end
        CreateThread(function()
            local createOk, vehicle = pcall(CreateVehicleServerSetter, snapshot.model, snapshot.vehicleType,
                snapshot.pos.x, snapshot.pos.y, snapshot.pos.z, snapshot.heading or 0.0)
            if not createOk or type(vehicle) ~= 'number' or vehicle == 0 then
                logDev('hijacked vehicle restore failed: ' .. tostring(vehicle))
                return
            end
            for _ = 1, lane.hijackRestoreWaitSteps do
                if DoesEntityExist(vehicle) then break end
                Wait(50)
            end
            if not DoesEntityExist(vehicle) then return end
            if type(snapshot.plate) == 'string' and snapshot.plate ~= '' then
                pcall(SetVehicleNumberPlateText, vehicle, snapshot.plate)
            end
            if type(snapshot.primary) == 'number' and type(snapshot.secondary) == 'number' then
                pcall(SetVehicleColours, vehicle, snapshot.primary, snapshot.secondary)
            end
            local seated = false
            driver = validPlayer(driver)
            if driver and driver ~= attacker and driverEpoch == P.connectionEpochs[driver]
                and type(driverAt) == 'number'
                and P.timerElapsed(GetGameTimer(), driverAt) <= lane.hijackDriverReturnMs
            then
                local ped = GetPlayerPed(driver)
                local posOk, pos = pcall(GetEntityCoords, ped)
                local inOk, current = pcall(GetVehiclePedIsIn, ped, false)
                local healthOk, health = pcall(GetEntityHealth, ped)
                if ped and ped ~= 0 and posOk and pos and #(pos - snapshot.pos) <= lane.hijackDriverReturnRadius
                    and inOk and current == 0 and healthOk and type(health) == 'number' and health > 100
                then
                    P.grantPlayerAction(driver, 'movement', lane.hijackGrantMs, { remainingUses = 8, resource = 'Wails' })
                    seated = pcall(SetPedIntoVehicle, ped, vehicle, -1)
                end
            end
            logPlayerDev(attacker, ('restored hijacked vehicle %s%s'):format(
                tostring(snapshot.plate or snapshot.model), seated and (' with driver ' .. tostring(driver)) or ''
            ))
        end)
        return true
    end

    function serverLaneState.scanVehicleHijack(now) LPH_ATTRIBUTES(PRESET(FAST))
        local P = WailsSessionSecurityPrivate
        local lane = serverLaneState
        if not enabled('AntiVehicleHijack') and not enabled('Magneto') and not enabled('AntiAttachVehicles') then
            if next(lane.hijackPlayers) ~= nil or next(lane.hijackVehicles) ~= nil or next(lane.hijackMarked) ~= nil
                or next(lane.attachedVictims) ~= nil
            then
                lane.hijackPlayers, lane.hijackVehicles, lane.hijackMarked = {}, {}, {}
                lane.attachedVictims = {}
            end
            return
        end
        local details = enabled('RestoreHijackedVehicles')
        local verdicts, positions, pedOwners, players, buckets = {}, {}, {}, {}, {}
        for _, playerId in ipairs(GetPlayers()) do
            local src = tonumber(playerId)
            local ped = src and GetPlayerPed(src) or 0
            if src and ped and ped ~= 0 then
                local bucketOk, bucket = pcall(GetPlayerRoutingBucket, src)
                if bucketOk and type(bucket) == 'number' then buckets[src] = bucket end
                local posOk, pos = pcall(GetEntityCoords, ped)
                local vehicleOk, vehicle = pcall(GetVehiclePedIsIn, ped, false)
                if posOk and pos and vehicleOk and type(vehicle) == 'number' then
                    positions[src], pedOwners[ped] = pos, src
                    local epoch = P.connectionEpochs[src]
                    local speedOk, speed = pcall(GetEntitySpeed, vehicle ~= 0 and vehicle or ped)
                    speed = speedOk and tonumber(speed) and math.abs(speed) or 0.0
                    local record = nil
                    if vehicle ~= 0 then
                        record = lane.hijackVehicles[vehicle]
                        if not record then
                            local typeOk, vehicleType = pcall(GetVehicleType, vehicle)
                            if typeOk and vehicleType ~= 'train' then
                                record = { occupants = {}, owners = {} }
                                lane.hijackVehicles[vehicle] = record
                            end
                        end
                        if record then
                            record.occupants[src] = { at = now, epoch = epoch }
                            record.occupiedAt = now
                            local driverOk, driverPed = pcall(GetPedInVehicleSeat, vehicle, -1)
                            if driverOk and driverPed == ped then
                                record.driver, record.driverAt, record.driverEpoch = src, now, epoch
                            end
                        end
                    end
                    local last = lane.hijackPlayers[src]
                    local admittedAt = P.admittedAt[src]
                    if record and last and last.vehicle == 0 and last.epoch == epoch and last.ped == ped
                        and type(admittedAt) == 'number' and P.timerElapsed(now, admittedAt) >= lane.admissionGraceMs
                        and activeFor(src, 'AntiVehicleHijack', now)
                    then
                        local distance = #(pos - last.pos)
                        local elapsed = math.min(2.0, math.max(0.001, P.timerElapsed(now, last.at) / 1000))
                        local envelope = math.max(lane.hijackWarpFloor,
                            math.min(math.max(speed, last.speed), 90.0) * elapsed + lane.hijackWarpFloor)
                        if distance > envelope then
                            local victim = lane.foreignVehicleVictim(vehicle, src, ped)
                            if victim and not P.hasActionGrant(src, 'movement') then
                                verdicts[#verdicts + 1] = {
                                    offender = src, victim = victim, vehicle = vehicle, pos = pos,
                                    reason = ('Warped %.0fm into a vehicle of player %s'):format(distance, tostring(victim)),
                                    banReason = 'Player tried to hijack vehicle (V290)',
                                }
                            end
                        end
                    end
                    players[src] = { epoch = epoch, ped = ped, pos = pos, at = now, speed = speed, vehicle = vehicle }
                end
            end
        end
        lane.hijackPlayers = players

        local function outsideOf(src, vehicleBucket) LPH_ATTRIBUTES(PRESET(FAST))
            if banInProgress[src] or not validPlayer(src) then return true end
            return vehicleBucket ~= nil and buckets[src] ~= nil and buckets[src] ~= vehicleBucket
        end
        local handles = {}
        for vehicle in pairs(lane.hijackVehicles) do handles[#handles + 1] = vehicle end
        for _, vehicle in ipairs(handles) do
            local record = lane.hijackVehicles[vehicle]
            if not DoesEntityExist(vehicle) or P.timerElapsed(now, record.occupiedAt) > lane.hijackTrackMs then
                lane.hijackVehicles[vehicle] = nil
            else
                record.snapshot = lane.readHijackSnapshot(vehicle, record.snapshot, now, details)
                for src, seat in pairs(record.occupants) do
                    if P.timerElapsed(now, seat.at) > lane.hijackTrackMs then record.occupants[src] = nil end
                end
                for src, seenAt in pairs(record.owners) do
                    if P.timerElapsed(now, seenAt) > lane.hijackTrackMs then record.owners[src] = nil end
                end
                local ownerOk, owner = pcall(NetworkGetEntityOwner, vehicle)
                owner = ownerOk and validPlayer(owner) or nil
                if owner then record.owners[owner] = now end
                local vehicleBucketOk, vehicleBucket = pcall(GetEntityRoutingBucket, vehicle)
                vehicleBucket = vehicleBucketOk and type(vehicleBucket) == 'number' and vehicleBucket or nil
                local driverOk, driverPed = pcall(GetPedInVehicleSeat, vehicle, -1)
                local driver = driverOk and pedOwners[driverPed] or nil
                if driver and outsideOf(driver, vehicleBucket) then driver = nil end
                if not driver then
                    record.drivenOwned = nil
                elseif driver == owner then
                    record.drivenOwned = driver
                end
                local attachedOk, attachedTo = pcall(GetEntityAttachedTo, vehicle)
                if attachedOk and type(attachedTo) == 'number' and attachedTo ~= 0 then
                    local victim = pedOwners[attachedTo]
                    if not victim then
                        local typeOk, parentType = pcall(GetEntityType, attachedTo)
                        if typeOk and parentType == 2 then
                            local parentDriverOk, parentDriver = pcall(GetPedInVehicleSeat, attachedTo, -1)
                            victim = parentDriverOk and pedOwners[parentDriver] or nil
                        end
                    end
                    local victimSeat = victim and record.occupants[victim]
                    if victim and not (victimSeat and P.timerElapsed(now, victimSeat.at) <= lane.hijackAttachFreshMs) then
                        local offender = nil
                        for src, seat in pairs(record.occupants) do
                            if src ~= victim and validPlayer(src) and seat.epoch == P.connectionEpochs[src]
                                and P.timerElapsed(now, seat.at) <= lane.hijackAttachFreshMs
                            then
                                local near = seat.at ~= now and positions[src] and positions[victim]
                                    and #(positions[src] - positions[victim]) <= lane.hijackAttachBystander
                                if not near then offender = src break end
                            end
                        end
                        if offender then
                            lane.attachedVictims[victim] = { at = now, epoch = P.connectionEpochs[victim], offender = offender }
                            if not record.attachJudged then
                                record.attachJudged = true
                                verdicts[#verdicts + 1] = {
                                    offender = offender, victim = victim, vehicle = vehicle, attach = true,
                                    pos = record.snapshot and record.snapshot.pos or positions[victim],
                                    reason = ('Hung a vehicle they sat in %dms earlier on player %d'):format(
                                        P.timerElapsed(now, record.occupants[offender].at), victim),
                                    banReason = 'Player tried to hijack vehicle (V291)',
                                }
                            end
                        end
                    end
                end
                local takeover = nil
                if owner and not record.struck and record.snapshot and attachedOk and attachedTo == 0
                    and not outsideOf(owner, vehicleBucket)
                then
                    if driver and driver ~= owner and record.drivenOwned == driver then
                        takeover = { kind = 'driver', victim = driver }
                    elseif driverOk and driverPed == 0 and positions[owner]
                        and #(positions[owner] - record.snapshot.pos) > lane.hijackOwnerDistance
                    then
                        local usedByOther, ownedByOther = false, false
                        for src in pairs(record.occupants) do
                            if src ~= owner and not outsideOf(src, vehicleBucket) then usedByOther = true break end
                        end
                        for src in pairs(record.owners) do
                            if src ~= owner and not outsideOf(src, vehicleBucket) then ownedByOther = true break end
                        end
                        if usedByOther and ownedByOther and not vehicleHasAnyOccupant(vehicle) then
                            for src, pos in pairs(positions) do
                                if src ~= owner and not outsideOf(src, vehicleBucket)
                                    and #(pos - record.snapshot.pos) <= lane.hijackVictimRadius
                                then
                                    takeover = { kind = 'far', victim = src }
                                    break
                                end
                            end
                        end
                    end
                end
                local held = record.takeover
                if takeover and held and held.owner == owner and held.kind == takeover.kind then
                    if not held.excused and P.timerElapsed(now, held.since) >= lane.hijackTakeoverMs then
                        local distance = positions[owner] and #(positions[owner] - record.snapshot.pos) or 0.0
                        verdicts[#verdicts + 1] = {
                            offender = owner, victim = takeover.victim, vehicle = vehicle, pos = record.snapshot.pos,
                            takeover = true,
                            banReason = takeover.kind == 'driver'
                                and 'Player tried to hijack vehicle (V292)'
                                or 'Player tried to hijack vehicle (V293)',
                            reason = takeover.kind == 'driver'
                                and ('Held control of a vehicle player %s was driving for %dms'):format(
                                    tostring(takeover.victim), P.timerElapsed(now, held.since))
                                or ('Held control of an empty vehicle %.0fm away next to player %s for %dms'):format(
                                    distance, tostring(takeover.victim), P.timerElapsed(now, held.since)),
                        }
                    end
                else
                    record.takeover = takeover
                        and { owner = owner, kind = takeover.kind, since = now } or nil
                end
            end
        end

        local expired = {}
        for vehicle, marked in pairs(lane.hijackMarked) do
            if P.timerElapsed(now, marked.at) > lane.hijackMarkMs then expired[#expired + 1] = vehicle end
        end
        for _, vehicle in ipairs(expired) do lane.hijackMarked[vehicle] = nil end

        for _, verdict in ipairs(verdicts) do
            local record = lane.hijackVehicles[verdict.vehicle]
            local offender = verdict.offender
            local excused = (verdict.takeover or verdict.attach) and P.hasActionGrant(offender, 'entity') == true
            if verdict.attach and P.hasClientReportActionWindow(offender, 'AntiVehicleHijack') then excused = true end
            if excused and record and record.takeover then record.takeover.excused = true end
            if not excused and not (record and record.struck) and not banInProgress[offender]
                and activeFor(offender, 'AntiVehicleHijack', now)
            then
                if record then record.struck = true end
                local exists = DoesEntityExist(verdict.vehicle)
                local snapshot = record and record.snapshot
                    or lane.readHijackSnapshot(verdict.vehicle, nil, now, details)
                lane.hijackMarked[verdict.vehicle] = exists and {
                    at = now, snapshot = snapshot, attacker = offender,
                    driver = record and record.driver, driverAt = record and record.driverAt,
                    driverEpoch = record and record.driverEpoch,
                } or nil
                P.recordCheatIncident(offender, verdict.pos, verdict.victim)
                logPlayerDev(offender, 'vehicle hijack: ' .. verdict.reason)
                if verdict.attach and exists and details then pcall(DeleteEntity, verdict.vehicle) end
                ban(offender, 'AntiVehicleHijack', verdict.banReason)
            end
        end
    end

    function serverLaneState.judgeHijackRemoval(vehicle, now)
        local P = WailsSessionSecurityPrivate
        local lane = serverLaneState
        local marked = lane.hijackMarked[vehicle]
        local record = lane.hijackVehicles[vehicle]
        lane.hijackMarked[vehicle], lane.hijackVehicles[vehicle] = nil, nil
        if not enabled('AntiVehicleHijack') then return false end
        if marked and P.timerElapsed(now, marked.at) <= lane.hijackMarkMs then
            lane.restoreHijackedVehicle(marked.snapshot, marked.attacker, marked.driver, marked.driverAt, marked.driverEpoch)
            return false
        end
        if not record or record.struck then return false end
        local ownerOk, owner = pcall(NetworkGetEntityOwner, vehicle)
        owner = ownerOk and validPlayer(owner) or nil
        if not owner then return false end
        local victim, satAt = nil, nil
        for src, seat in pairs(record.occupants) do
            if src ~= owner and validPlayer(src) and seat.epoch == P.connectionEpochs[src]
                and P.timerElapsed(now, seat.at) <= lane.hijackRemoveMs
            then
                victim, satAt = src, seat.at
                break
            end
        end
        if not victim then return false end
        local pos = P.entityPosition(vehicle) or (record.snapshot and record.snapshot.pos)
        local ownerPos = P.entityPosition(GetPlayerPed(owner))
        if not pos or not ownerPos then return false end
        local distance = #(ownerPos - pos)
        if distance <= lane.hijackRemoveDistance or banInProgress[owner]
            or not activeFor(owner, 'AntiVehicleHijack', now)
        then
            return false
        end
        local txOk, txDeleting = pcall(P.txAdminGrants, owner, 'vehicle-delete')
        if txOk and txDeleting == true then
            logPlayerDev(owner, 'vehicle removal not judged: txAdmin delete vehicle')
            return false
        end
        P.recordCheatIncident(owner, pos, victim)
        lane.restoreHijackedVehicle(record.snapshot, owner, record.driver, record.driverAt, record.driverEpoch)
        local reason = ('Deleted a vehicle player %s sat in %dms earlier from %.0fm away'):format(
            tostring(victim), P.timerElapsed(now, satAt), distance
        )
        logPlayerDev(owner, 'vehicle hijack: ' .. reason)
        return ban(owner, 'AntiVehicleHijack', 'Player tried to hijack vehicle (V294)')
    end
    CreateThread(function()
        while true do
            Wait(serverLaneState.hijackScanMs)
            local scanOk, scanError = pcall(serverLaneState.scanVehicleHijack, GetGameTimer())
            if not scanOk then logDev('vehicle hijack scan failed: ' .. tostring(scanError)) end
        end
    end)

    function serverLaneState.findPedLaunch(history) LPH_ATTRIBUTES(PRESET(FAST))
        local P = WailsSessionSecurityPrivate
        local lane = serverLaneState
        local samples = history.samples
        local ragdolled = false
        for index = history.last, math.max(history.first + 1, history.last - lane.clipLookbackSamples + 1), -1 do
            local to, from = samples[index], samples[index - 1]
            ragdolled = ragdolled or to.ragdoll
            if ragdolled and to.ped == from.ped and to.onFoot and from.onFoot
                and not to.attached and not from.attached and to.health > 100 and from.health > 100
            then
                local elapsed = P.timerElapsed(to.at, from.at) / 1000
                local jump = lane.horizontalDistance(to.pos, from.pos)
                if elapsed > 0 and jump >= lane.clipLaunchMeters and jump / elapsed >= lane.clipLaunchRate then
                    return from, to
                end
            end
        end
        return nil
    end

    function serverLaneState.horizontalDistance(a, b)
        local dx, dy = a.x - b.x, a.y - b.y
        return math.sqrt(dx * dx + dy * dy)
    end

    function serverLaneState.pedArrival(history, untilAt)
        local P = WailsSessionSecurityPrivate
        local lane = serverLaneState
        local since = untilAt - lane.clipArrivalMs
        local samples = history.samples
        if history.last < history.first or P.timerDelta(samples[history.first].at, since) > 0 then
            return 'unknown'
        end
        local previous = nil
        for index = history.first, history.last do
            local sample = samples[index]
            if P.timerDelta(sample.at, untilAt) > 0 then break end
            if P.timerDelta(sample.at, since) >= 0 then
                if sample.health <= 100 or (previous and previous.ped ~= sample.ped) then return 'respawn' end
                if previous and not previous.ragdoll and not sample.ragdoll
                    and lane.horizontalDistance(sample.pos, previous.pos) >= lane.clipArrivalJump
                then
                    return 'teleport'
                end
            end
            previous = sample
        end
        return nil
    end

    function serverLaneState.judgePedClipping(case, now)
        local P = WailsSessionSecurityPrivate
        local lane = serverLaneState
        local attacker, victim = case.attacker, case.victim
        if not activeFor(attacker, 'AntiPedClipping', now) then return false end
        local admittedAt = P.admittedAt[attacker]
        if type(admittedAt) ~= 'number' or P.timerElapsed(now, admittedAt) < lane.admissionGraceMs then return false end
        for _, sample in ipairs({ case.before, case.after }) do
            if not sample.onFoot or sample.ragdoll or sample.attached or sample.health <= 100
                or sample.ped ~= case.before.ped
            then
                return false
            end
        end
        local function excused(why)
            logPlayerDev(attacker, ('ped clipping on player %d not judged: %s'):format(victim, why))
            return false
        end
        local victimArrival = lane.pedArrival(case.victimHistory, case.from.at)
        if victimArrival then return excused(('player %d arrived there (%s)'):format(victim, victimArrival)) end
        local attackerArrival = lane.pedArrival(case.attackerHistory, case.after.at)
        if attackerArrival == 'respawn' or attackerArrival == 'unknown' then
            return excused(('arrived there (%s)'):format(attackerArrival))
        end
        if attackerArrival == 'teleport'
            and P.clientMovementWitnessRecent(attacker, lane.clipArrivalMs + 2000, case.from.pos)
        then
            return excused('witnessed teleport')
        end
        if P.hasClientReportActionWindow(attacker, 'AntiPedClipping')
            or P.hasClientReportActionWindow(victim, 'AntiPedClipping')
        then
            return excused('server grant')
        end
        local jump = lane.horizontalDistance(case.to.pos, case.from.pos)
        local elapsed = math.max(1, P.timerElapsed(case.to.at, case.from.at))
        P.recordCheatIncident(attacker, case.from.pos, victim, case.from.at)
        local confirmed, count = strikeState(foreignEntityEventStrikes, attacker, 'ped-clipping',
            lane.clipStrikes, lane.clipWindowMs)
        local hard = attackerArrival == 'teleport' and jump / elapsed * 1000 >= lane.clipHardRate
        if hard then confirmed, count = true, math.max(count, lane.clipStrikes) end
        logPlayerDev(attacker, ('ped inside player %d, who was thrown %.0fm at %.0fm/s %d/%d%s'):format(
            victim, jump, jump / elapsed * 1000, count, lane.clipStrikes, hard and ' (teleported in)' or ''
        ))
        if not confirmed then return false end
        if hard then
            return ban(attacker, 'AntiPedClipping', 'Player tried to use ped clipping (V251)')
        end
        return ban(attacker, 'AntiPedClipping', 'Player tried to use ped clipping (V252)')
    end

    function serverLaneState.scanPedClipping(now) LPH_ATTRIBUTES(PRESET(FAST))
        local P = WailsSessionSecurityPrivate
        local lane = serverLaneState
        if not enabled('AntiPedClipping') then
            if next(lane.clipJudged) ~= nil then lane.clipJudged = {} end
            return
        end
        local function inside(a, b)
            return lane.horizontalDistance(a, b) <= lane.clipRadius and math.abs(a.z - b.z) <= lane.clipHeight
        end
        local found = {}
        for victim, history in pairs(P.victimHistory) do
            if type(history) == 'table' and history.epoch == P.connectionEpochs[victim] then
                local from, to = lane.findPedLaunch(history)
                local judged = lane.clipJudged[victim]
                if from and not (judged and judged.epoch == history.epoch and judged.at == from.at) then
                    lane.clipJudged[victim] = { epoch = history.epoch, at = from.at }
                    local admittedAt = P.admittedAt[victim]
                    local settled = type(admittedAt) == 'number'
                        and P.timerElapsed(now, admittedAt) >= lane.admissionGraceMs
                    for attacker, other in pairs(P.victimHistory) do
                        if settled and attacker ~= victim and type(other) == 'table'
                            and other.epoch == P.connectionEpochs[attacker]
                        then
                            local before, gapBefore = P.victimSampleNearest(other, from.at)
                            local after, gapAfter = P.victimSampleNearest(other, to.at)
                            if before and after and gapBefore <= lane.clipPairGapMs and gapAfter <= lane.clipPairGapMs
                                and (inside(before.pos, from.pos) or inside(after.pos, from.pos))
                            then
                                found[#found + 1] = {
                                    victim = victim, attacker = attacker, from = from, to = to,
                                    before = before, after = after, victimHistory = history, attackerHistory = other,
                                }
                            end
                        end
                    end
                end
            end
        end
        for _, case in ipairs(found) do
            local judgeOk, judgeError = pcall(lane.judgePedClipping, case, now)
            if not judgeOk then logDev('ped clipping judge failed: ' .. tostring(judgeError)) end
        end
    end
    function serverLaneState.judgePedAttachLaunch(case, now)
        local P = WailsSessionSecurityPrivate
        local lane = serverLaneState
        local child, victim = case.child, case.victim
        if not activeFor(child, 'AntiAttachToPlayer', now) then return false end
        local admittedAt = P.admittedAt[child]
        if type(admittedAt) ~= 'number' or P.timerElapsed(now, admittedAt) < lane.admissionGraceMs then return false end
        local function excused(why)
            logPlayerDev(child, ('ped hung on player %d around a launch not judged: %s'):format(victim, why))
            return false
        end
        local victimArrival = lane.pedArrival(case.victimHistory, case.from.at)
        if victimArrival then return excused(('player %d arrived there (%s)'):format(victim, victimArrival)) end
        if P.hasClientReportActionWindow(child, 'AntiAttachToPlayer')
            or P.hasClientReportActionWindow(victim, 'AntiAttachToPlayer')
        then
            return excused('server grant')
        end
        local jump = lane.horizontalDistance(case.to.pos, case.from.pos)
        local elapsed = math.max(1, P.timerElapsed(case.to.at, case.from.at))
        P.recordCheatIncident(child, case.from.pos, victim, case.from.at)
        logPlayerDev(child, ('ped hung on player %d, who was thrown %.0fm at %.0fm/s'):format(
            victim, jump, jump / elapsed * 1000
        ))
        return ban(child, 'AntiAttachToPlayer', 'Player tried to attach to player (V253)')
    end

    function serverLaneState.scanPedAttachLaunch(now) LPH_ATTRIBUTES(PRESET(FAST))
        local P = WailsSessionSecurityPrivate
        local lane = serverLaneState
        if not enabled('AntiAttachToPlayer') then
            if next(lane.attachLaunchJudged) ~= nil then lane.attachLaunchJudged = {} end
            return
        end
        local found = {}
        for victim, history in pairs(P.victimHistory) do
            if type(history) == 'table' and history.epoch == P.connectionEpochs[victim] then
                local from, to = lane.findPedLaunch(history)
                local judged = lane.attachLaunchJudged[victim]
                if from and not (judged and judged.epoch == history.epoch
                    and P.timerDelta(from.at, judged.at) <= lane.attachCarryMs)
                then
                    lane.attachLaunchJudged[victim] = { epoch = history.epoch, at = from.at }
                    local admittedAt = P.admittedAt[victim]
                    local settled = type(admittedAt) == 'number'
                        and P.timerElapsed(now, admittedAt) >= lane.admissionGraceMs
                    for child, other in pairs(P.victimHistory) do
                        if settled and child ~= victim and type(other) == 'table'
                            and other.epoch == P.connectionEpochs[child]
                        then
                            local hung = false
                            for index = other.last, other.first, -1 do
                                local sample = other.samples[index]
                                if P.timerDelta(sample.at, from.at) < -lane.attachLaunchLeadMs then break end
                                if P.timerDelta(sample.at, to.at) <= lane.attachLaunchTrailMs
                                    and sample.parent == from.ped
                                then
                                    hung = true
                                    break
                                end
                            end
                            if hung then
                                local earlier, gap = P.victimSampleNearest(other, from.at - lane.attachCarryMs)
                                if earlier and gap <= lane.clipPairGapMs and earlier.parent ~= from.ped then
                                    found[#found + 1] = {
                                        victim = victim, child = child, from = from, to = to, victimHistory = history,
                                    }
                                end
                            end
                        end
                    end
                end
            end
        end
        for _, case in ipairs(found) do
            local judgeOk, judgeError = pcall(lane.judgePedAttachLaunch, case, now)
            if not judgeOk then logDev('ped attach judge failed: ' .. tostring(judgeError)) end
        end
    end

    function WailsSessionSecurityPrivate.isForeignAttachVictim(src)
        local lane = serverLaneState
        local entry = lane.attachedVictims[src]
        if type(entry) ~= 'table' then return false end
        local P = WailsSessionSecurityPrivate
        if entry.epoch ~= P.connectionEpochs[src] or P.timerElapsed(GetGameTimer(), entry.at) > lane.attachedVictimMs then
            lane.attachedVictims[src] = nil
            return false
        end
        return true
    end

    CreateThread(function()
        while true do
            Wait(serverLaneState.clipScanMs)
            local scanOk, scanError = pcall(serverLaneState.scanPedClipping, GetGameTimer())
            if not scanOk then logDev('ped clipping scan failed: ' .. tostring(scanError)) end
            local attachOk, attachError = pcall(serverLaneState.scanPedAttachLaunch, GetGameTimer())
            if not attachOk then logDev('ped attach scan failed: ' .. tostring(attachError)) end
        end
    end)

    function serverLaneState.scanAttachedToPlayers(now)
        local P = WailsSessionSecurityPrivate
        local lane = serverLaneState
        if not enabled('AntiAttachToPlayer') then
            if next(lane.attachStruck) ~= nil then lane.attachStruck = {} end
            return
        end
        local found = {}
        for netId, record in pairs(P.entityCreators.byNetId) do
            if type(record) == 'table' and not record.attachJudged
                and P.timerElapsed(now, record.at) <= lane.attachFreshMs
                and P.connectionEpochs[record.creator] == record.epoch
            then
                found[#found + 1] = { netId = netId, record = record }
            end
        end
        for _, candidate in ipairs(found) do
            local record = candidate.record
            local creator = record.creator
            local entity = NetworkGetEntityFromNetworkId(candidate.netId)
            local parentOk, parent = false, 0
            if entity and entity ~= 0 and DoesEntityExist(entity) then
                parentOk, parent = pcall(GetEntityAttachedTo, entity)
            end
            local victim = parentOk and type(parent) == 'number' and parent ~= 0
                and IsPedAPlayer(parent) and validPlayer(NetworkGetEntityOwner(parent)) or nil
            local modelOk, model = false, nil
            if victim and victim ~= creator then modelOk, model = pcall(GetEntityModel, entity) end
            if modelOk and type(model) == 'number' and model % 4294967296 == record.model
                and not (record.entityType == 1 and IsPedAPlayer(entity))
            then
                local owner = NetworkGetEntityOwner(entity)
                local migratedVehicle = record.entityType == 2 and owner == victim
                    and P.timerElapsed(now, record.at) <= lane.attachMigratedVehicleMs
                if (owner == creator or migratedVehicle)
                    and activeFor(creator, 'AntiAttachToPlayer', now)
                    and not P.hasClientReportActionWindow(creator, 'AntiAttachToPlayer')
                then
                    record.attachJudged = true
                    local struck = lane.attachStruck[creator]
                    if type(struck) ~= 'table' or struck.epoch ~= record.epoch
                        or P.timerElapsed(now, struck.at) > lane.attachWindowMs
                    then
                        struck = { epoch = record.epoch, at = now, entities = {} }
                        lane.attachStruck[creator] = struck
                    end
                    struck.entities[#struck.entities + 1] = entity
                    P.recordCheatIncident(creator, nil, victim)
                    local vehicle = record.entityType == 2
                    logPlayerDev(creator, ('attached entity type=%d model=%.0f to player %d %d/%d'):format(
                        record.entityType, record.model, victim, #struck.entities, lane.attachStrikes
                    ))
                    if vehicle then pcall(DeleteEntity, entity) end
                    if vehicle or #struck.entities >= lane.attachStrikes then
                        lane.attachStruck[creator] = nil
                        for _, attached in ipairs(struck.entities) do
                            if DoesEntityExist(attached) then pcall(DeleteEntity, attached) end
                        end
                        ban(creator, 'AntiAttachToPlayer', 'Player tried to attach to player (V254)')
                    end
                end
            end
        end
    end
    CreateThread(function()
        while true do
            Wait(serverLaneState.attachScanMs)
            local scanOk, scanError = pcall(serverLaneState.scanAttachedToPlayers, GetGameTimer())
            if not scanOk then logDev('attach scan failed: ' .. tostring(scanError)) end
        end
    end)


    serverLaneState.releasedPedArrival = {
        graceMs = 180000,
        pollMs = 500,
        logEveryMs = 5000,
        banRadius = 10.0,
        bucket = {},
        epoch = {},
        changedAt = {},
        loggedAt = {},
    }

    function serverLaneState.refreshPedArrival(src, now) LPH_ATTRIBUTES(PRESET(FAST))
        local arrival = serverLaneState.releasedPedArrival
        local bucketReadOk, bucket = pcall(GetPlayerRoutingBucket, src)
        if not bucketReadOk or type(bucket) ~= 'number' then return end
        local epoch = WailsSessionSecurityPrivate.connectionEpochs[src]
        if arrival.changedAt[src] == nil or arrival.bucket[src] ~= bucket or arrival.epoch[src] ~= epoch then
            arrival.bucket[src], arrival.epoch[src], arrival.changedAt[src] = bucket, epoch, now
        end
    end

    function serverLaneState.pollPedArrivals(now) LPH_ATTRIBUTES(PRESET(FAST))
        local arrival = serverLaneState.releasedPedArrival
        local seen = {}
        for _, name in ipairs(GetPlayers()) do
            local src = tonumber(name)
            if src then
                seen[src] = true
                serverLaneState.refreshPedArrival(src, now)
            end
        end
        for src in pairs(arrival.changedAt) do
            if not seen[src] then
                arrival.bucket[src], arrival.epoch[src] = nil, nil
                arrival.changedAt[src], arrival.loggedAt[src] = nil, nil
            end
        end
    end

    function serverLaneState.pedArrivalGrace(src, now)
        local arrival = serverLaneState.releasedPedArrival
        local P = WailsSessionSecurityPrivate
        serverLaneState.refreshPedArrival(src, now)
        local changedAt, admittedAt = arrival.changedAt[src], P.admittedAt[src]
        local sinceChange = type(changedAt) == 'number' and P.timerElapsed(now, changedAt) or nil
        local sinceAdmit = type(admittedAt) == 'number' and P.timerElapsed(now, admittedAt) or nil
        local inGrace = (sinceChange ~= nil and sinceChange < arrival.graceMs)
            or (sinceAdmit ~= nil and sinceAdmit < arrival.graceMs)
        return inGrace, sinceChange, sinceAdmit
    end

    function serverLaneState.describeReleasedPed(ped, sender, sinceChange, sinceAdmit)
        local function read(fn, ...)
            local ok, value = pcall(fn, ...)
            if ok and value ~= nil then return value end
            return nil
        end
        local pedCoords = read(GetEntityCoords, ped)
        local senderPed = read(GetPlayerPed, sender)
        local senderCoords = senderPed and senderPed ~= 0 and read(GetEntityCoords, senderPed) or nil
        local distance = 'n/a'
        if pedCoords and senderCoords then
            local distanceOk, meters = pcall(function() return #(pedCoords - senderCoords) end)
            if distanceOk and type(meters) == 'number' then distance = ('%.1fm'):format(meters) end
        end
        local function milliseconds(value)
            if type(value) ~= 'number' or value ~= value or value == math.huge then return 'n/a' end
            return ('%dms'):format(math.floor(value))
        end
        local parts = {
            'dist=' .. distance,
            'bucket=' .. tostring(read(GetPlayerRoutingBucket, sender)) .. '/' .. tostring(read(GetEntityRoutingBucket, ped)),
            'pop=' .. tostring(read(GetEntityPopulationType, ped)),
            'script=' .. tostring(read(GetEntityScript, ped)),
            'sinceBucket=' .. milliseconds(sinceChange),
            'sinceAdmit=' .. milliseconds(sinceAdmit),
        }
        return table.concat(parts, ' ')
    end

    function serverLaneState.entityNearSender(entity, sender, radius)
        local entityOk, entityCoords = pcall(GetEntityCoords, entity)
        local senderPedOk, senderPed = pcall(GetPlayerPed, sender)
        if not entityOk or entityCoords == nil or not senderPedOk or not senderPed or senderPed == 0 then
            return false
        end
        local senderOk, senderCoords = pcall(GetEntityCoords, senderPed)
        if not senderOk or senderCoords == nil then return false end
        local distanceOk, meters = pcall(function() return #(entityCoords - senderCoords) end)
        return distanceOk and type(meters) == 'number' and meters == meters and meters <= radius
    end

    function serverLaneState.releasedPedNearSpawner(ped, sender)
        return serverLaneState.entityNearSender(ped, sender, serverLaneState.releasedPedArrival.banRadius)
    end

    function serverLaneState.logReleasedPedSkip(sender, ped, model, sinceChange, sinceAdmit, now, why)
        local arrival = serverLaneState.releasedPedArrival
        local lastLoggedAt = arrival.loggedAt[sender]
        if lastLoggedAt ~= nil and WailsSessionSecurityPrivate.timerElapsed(now, lastLoggedAt) < arrival.logEveryMs then
            return
        end
        arrival.loggedAt[sender] = now
        logPlayerDev(sender, ('released ped left alone %s: model=%s %s'):format(
            why or 'during the arrival window',
            tostring(model), serverLaneState.describeReleasedPed(ped, sender, sinceChange, sinceAdmit)
        ))
    end
    -- END released ped arrival window

    serverLaneState.objectSpawn = {
        banRadius = 15.0,
        logEveryMs = 5000,
        loggedAt = {},
    }

    function serverLaneState.describeObjectSpawn(entity, sender)
        local function read(fn, ...)
            local ok, value = pcall(fn, ...)
            if ok and value ~= nil then return value end
            return nil
        end
        local function metersBetween(a, b)
            local ok, meters = pcall(function() return #(a - b) end)
            if ok and type(meters) == 'number' and meters == meters then return meters end
            return nil
        end
        local entityCoords = read(GetEntityCoords, entity)
        local senderPed = read(GetPlayerPed, sender)
        local senderCoords = senderPed and senderPed ~= 0 and read(GetEntityCoords, senderPed) or nil
        local distance = 'n/a'
        if entityCoords and senderCoords then
            local meters = metersBetween(entityCoords, senderCoords)
            if meters then distance = ('%.1fm'):format(meters) end
        end
        local nearestId, nearestMeters
        local players = entityCoords and read(GetPlayers) or nil
        if type(players) == 'table' then
            for _, name in ipairs(players) do
                local id = tonumber(name)
                if id and id ~= sender then
                    local otherPed = read(GetPlayerPed, id)
                    local otherCoords = otherPed and otherPed ~= 0 and read(GetEntityCoords, otherPed) or nil
                    local meters = otherCoords and metersBetween(entityCoords, otherCoords) or nil
                    if meters and (nearestMeters == nil or meters < nearestMeters) then
                        nearestId, nearestMeters = id, meters
                    end
                end
            end
        end
        return table.concat({
            'dist=' .. distance,
            'bucket=' .. tostring(read(GetPlayerRoutingBucket, sender)) .. '/' .. tostring(read(GetEntityRoutingBucket, entity)),
            'script=' .. tostring(read(GetEntityScript, entity)),
            'owner=' .. tostring(read(NetworkGetEntityOwner, entity)) .. '/' .. tostring(read(NetworkGetFirstEntityOwner, entity)),
            'attachedTo=' .. tostring(read(GetEntityAttachedTo, entity)),
            'nearestOther=' .. (nearestId and ('%d@%.1fm'):format(nearestId, nearestMeters) or 'n/a'),
        }, ' ')
    end

    function serverLaneState.logObjectSkip(sender, model, detail, now)
        local state = serverLaneState.objectSpawn
        local lastLoggedAt = state.loggedAt[sender]
        if lastLoggedAt ~= nil and WailsSessionSecurityPrivate.timerElapsed(now, lastLoggedAt) < state.logEveryMs then
            return
        end
        state.loggedAt[sender] = now
        logPlayerDev(sender, ('unattributed object cancelled without a ban, too far from the player to be a menu spawn: model=%s %s'):format(
            tostring(model), detail
        ))
    end

    function serverLaneState.judgeUnattributedObject(entity, sender, model, attributed, whitelisted)
        if attributed == true or whitelisted == true then return false end
        local nearOk, near = pcall(serverLaneState.entityNearSender, entity, sender, serverLaneState.objectSpawn.banRadius)
        CancelEvent()
        local detailOk, detail = pcall(serverLaneState.describeObjectSpawn, entity, sender)
        if not detailOk then detail = 'context unavailable' end
        if not nearOk or near ~= true then
            pcall(serverLaneState.logObjectSkip, sender, model, detail, GetGameTimer())
            return true
        end
        logPlayerDev(sender, ('unattributed object: model=%s %s'):format(tostring(model), detail))
        pcall(WailsSessionSecurityPrivate.shadowClientCreation, sender, 'object', model)
        ban(sender, 'SpawnObject', ('Player tried to spawn object (V255): %s'):format(tostring(model)))
        return true
    end
    -- END SpawnObject proximity

    CreateThread(function()
        while true do
            Wait(serverLaneState.releasedPedArrival.pollMs)
            if enabled('SpawnPed') then
                local pollOk, pollError = pcall(serverLaneState.pollPedArrivals, GetGameTimer())
                if not pollOk then logDev('ped arrival poll failed: ' .. tostring(pollError)) end
            end
        end
    end)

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

    local releasedVehicleLimits = {
        sustainedThrowMps = 24.0,
        creationThrowMps = 50.0,
        stagedSpawnRadius = 3.0,
    }

    local function hasReleasedPlayerOwnedVehicle(vehicle, sender)
        if not vehicleRemainsAttributedToPlayer(vehicle, sender) then return false end
        local markedReadOk, markedNoLongerNeeded = pcall(HasEntityBeenMarkedAsNoLongerNeeded, vehicle)
        if not markedReadOk or not nativeResultIsTrue(markedNoLongerNeeded) then return false end

        local ownedReadOk, ownedByPlayer = pcall(HasVehicleBeenOwnedByPlayer, vehicle)
        if not ownedReadOk then return false end
        if nativeResultIsTrue(ownedByPlayer) then return true, 'released-player-owned' end
        return false
    end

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

    local function hasPedAiV2Evidence(ped, sender)
        if not entityRemainsAttributedToPlayer(ped, sender) then return false end
        local playerReadOk, playerPed = pcall(IsPedAPlayer, ped)
        if not playerReadOk or nativeResultIsTrue(playerPed) then return false end
        local markedReadOk, markedNoLongerNeeded = pcall(HasEntityBeenMarkedAsNoLongerNeeded, ped)
        return markedReadOk and nativeResultIsTrue(markedNoLongerNeeded)
    end

    local function handleUnattributedReleasedPed(ped, sender)
        if not hasPedAiV2Evidence(ped, sender) then return false end
        local modelOk, model = pcall(GetEntityModel, ped)
        if not modelOk or type(model) ~= 'number' or model == 0 then return false end
        local now = GetGameTimer()
        local graceOk, inGrace, sinceChange, sinceAdmit = pcall(serverLaneState.pedArrivalGrace, sender, now)
        if not graceOk then
            logDev('released ped arrival window failed: ' .. tostring(inGrace))
            return false
        end
        if inGrace then
            pcall(serverLaneState.logReleasedPedSkip, sender, ped, model, sinceChange, sinceAdmit, now)
            return false
        end
        local nearOk, nearSpawner = pcall(serverLaneState.releasedPedNearSpawner, ped, sender)
        if not nearOk or nearSpawner ~= true then
            pcall(
                serverLaneState.logReleasedPedSkip, sender, ped, model, sinceChange, sinceAdmit, now,
                'too far from the player to be a menu spawn'
            )
            return false
        end
        if WailsSessionSecurityPrivate.hasActionGrant(sender, 'entity') == true
            or WailsSessionSecurityPrivate.consumeInstalledEntityIntent(sender, 1, model) == true
        then
            return false
        end
        if not DoesEntityExist(ped) or not entityRemainsAttributedToPlayer(ped, sender) then return false end
        local detailOk, detail = pcall(serverLaneState.describeReleasedPed, ped, sender, sinceChange, sinceAdmit)
        if not detailOk then detail = 'context unavailable' end
        CancelEvent()
        logPlayerDev(sender, ('released ped without a script: model=%s %s'):format(tostring(model), detail))
        ban(sender, 'SpawnPed', ('Player tried to spawn ped (V256): %s'):format(tostring(model)))
        return true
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

    local function banUnattributedReleasedVehicle(vehicle, sender, evidenceKind)
        local modelOk, model = pcall(GetEntityModel, vehicle)
        if not modelOk or type(model) ~= 'number' or model == 0 then return false end
        if WailsSessionSecurityPrivate.hasActionGrant(sender, 'entity') == true
            or WailsSessionSecurityPrivate.consumeInstalledEntityIntent(sender, 2, model) == true
        then
            return false
        end
        if not DoesEntityExist(vehicle) or not entityRemainsAttributedToPlayer(vehicle, sender) then return false end
        CancelEvent()
        ban(sender, 'SpawnVehicle', ('Player tried to spawn vehicle (V257): %s'):format(tostring(model)))
        return true
    end

    local function handleReleasedVehicleCreation(vehicle, sender, aiV2Active)
        local blacklistActive = activeFor(sender, 'VehicleBlacklist')
        local throwActive = activeFor(sender, 'AntiThrowVehicles')
        local spawnActive = activeFor(sender, 'SpawnVehicle')
        if not blacklistActive and not throwActive and not aiV2Active and not spawnActive then return end

        local releasedOwned, releasedOwnedKind = hasReleasedPlayerOwnedVehicle(vehicle, sender)
        if releasedOwned then
            local modelReadOk, model = pcall(GetEntityModel, vehicle)
            if blacklistActive and modelReadOk and type(model) == 'number' and model ~= 0 then
                local blacklisted, blacklistedName = policyHashContains('BlackListedVehicles', model)
                if blacklisted then
                    CancelEvent()
                    return ban(sender, 'VehicleBlacklist', ('Player tried to spawn blacklisted vehicle (V258): %s'):format(tostring(blacklistedName)))
                end
            end
            if throwActive then
                local speedReadOk, speed = pcall(GetEntitySpeed, vehicle)
                if speedReadOk and type(speed) == 'number' and speed == speed
                    and speed >= releasedVehicleLimits.creationThrowMps
                    and speed < math.huge
                    and not vehicleHasAnyOccupant(vehicle)
                    and vehicleRemainsAttributedToPlayer(vehicle, sender)
                then
                    CancelEvent()
                    WailsSessionSecurityPrivate.recordCheatIncident(sender, WailsSessionSecurityPrivate.entityPosition(vehicle))
                    pcall(DeleteEntity, vehicle)
                    return ban(sender, 'AntiThrowVehicles', 'Player tried to throw vehicles (V259)')
                end
            end
            if spawnActive and banUnattributedReleasedVehicle(vehicle, sender, releasedOwnedKind) then return end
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

        if not aiV2Active and not spawnActive then return end
        local staged, stagedKind = hasStagedVehicleSpawnEvidence(vehicle, sender)
        if staged and spawnActive and banUnattributedReleasedVehicle(vehicle, sender, stagedKind) then return end
        if not aiV2Active then return end
        if staged and DoesEntityExist(vehicle)
            and entityRemainsAttributedToPlayer(vehicle, sender)
        then
            CancelEvent()
            logPlayerDev(sender, ('blocked vehicle Type-5 AIv2 signature from source=%s evidence=%s'):format(
                tostring(sender), tostring(stagedKind)
            ))
        end
    