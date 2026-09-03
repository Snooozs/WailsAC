
    -- A 250ms server-only weapon history absorbs normal OneSync replication skew between a shot
    -- payload and GetSelectedPedWeapon. Movement judgment remains at one second and uses only the
    -- trusted state reader above; client telemetry never enters these decisions.
    CreateThread(function()
        local lastMovementAt = 0
        local nextMovementDelayMs = math.random(850, 1150)
        while true do
            Wait(250)
            local revision = WailsSessionSecurityPrivate.detectionConfigRevision
            if observedConfigRevision ~= revision then
                rateWindows = {}
                entityCounts = {}
                invincibleShots = {}
                spoofedBulletStrikes = {}
                spoofedBulletChallengeSequences = {}
                weaponHistory = {}
                trustedMovement = {}
                serverMovementStrikes = {}
                pedIdentityStrikes = {}
                soundDedup = {}
                bypassScopeCache = {}
                observedConfigRevision = revision
            end
            local now = GetGameTimer()
                local sampleMovement = now < lastMovementAt or now - lastMovementAt >= nextMovementDelayMs
                if sampleMovement then
                    lastMovementAt = now
                    nextMovementDelayMs = math.random(850, 1150)
                end
                for _, playerId in ipairs(GetPlayers()) do
                    local src = tonumber(playerId)
                    if src and dropSnapshots[src] then
                        dropSnapshots[src].suspiciousDropBypass =
                            bypassed(src, 'SuspiciousDropReason', now)
                    end
                    local ped = src and GetPlayerPed(src) or 0
                    if src and ped and ped ~= 0 and DoesEntityExist(ped) then
                        if activeFor(src, 'AntiSpoofedBullets', now) then
                            local selected = GetSelectedPedWeapon(ped)
                            local history = weaponHistory[src]
                            if not history or history.current ~= selected then
                                weaponHistory[src] = {
                                    current = selected,
                                    previous = history and history.current or selected,
                                    changedAt = now,
                                    connectionEpoch = WailsSessionSecurityPrivate.connectionEpochs[src],
                                }
                            end
                        end
                        -- Client/server ped cross-check. AntiPedModelChange itself runs entirely
                        -- in the client VM, so a native hooked before our bootstrap can keep
                        -- reporting the old model and the detector never observes the swap. This
                        -- compares the client own authenticated claim against what OneSync
                        -- replicates, which a mod menu in another process cannot reach.
                        --
                        -- Two independent flags, each requiring two confirmations:
                        --   identity - the client says it is driving a different networked ped
                        --   model    - same ped, different model
                        --
                        -- Everything below fails open. A missing, stale or already-judged sample,
                        -- an unread server value, a ped that is not networked yet, or any ped or
                        -- model change still settling on the server side clears the flags instead
                        -- of accumulating them. Load-in, respawn and character switch all pass
                        -- through exactly those states, which is what made the original detector
                        -- ban on every join.
                        if activeFor(src, 'AntiPedModelChange') then
                            local flags = pedIdentityStrikes[src]
                            if not flags then
                                flags = {}
                                pedIdentityStrikes[src] = flags
                            end
                            local sample = WailsSessionSecurityPrivate.pedIdentitySamples[src]
                            local epoch = WailsSessionSecurityPrivate.connectionEpochs[src]
                            local serverModel, serverNetId = nil, nil
                            local modelOk, observedModel = pcall(GetEntityModel, ped)
                            if modelOk and type(observedModel) == 'number'
                                and observedModel == math.floor(observedModel)
                            then
                                serverModel = observedModel < 0
                                    and observedModel + 4294967296 or observedModel
                            end
                            local netOk, observedNetId = pcall(NetworkGetNetworkIdFromEntity, ped)
                            if netOk and type(observedNetId) == 'number'
                                and observedNetId == math.floor(observedNetId)
                                and observedNetId >= 0
                            then
                                serverNetId = observedNetId
                            end
                            -- The previous tick server-side reading. A ped or model that is still
                            -- changing on this side cannot produce a meaningful comparison against
                            -- a client sample taken at an unknown point inside that window.
                            local settled = serverModel ~= nil and serverModel ~= 0
                                and serverNetId ~= nil and serverNetId ~= 0
                                and flags.observedModel == serverModel
                                and flags.observedNetId == serverNetId
                                and flags.observedEpoch == epoch
                            flags.observedModel = serverModel
                            flags.observedNetId = serverNetId
                            flags.observedEpoch = epoch
                            local judgeable = settled
                                and type(sample) == 'table'
                                and sample.connectionEpoch == epoch
                                and sample.netId ~= 0
                                and flags.judgedSequence ~= sample.sequence
                                and WailsSessionSecurityPrivate.timerElapsed(now, sample.receivedAt)
                                    <= WailsSessionSecurityPrivate.pedIdentitySampleFreshnessMs
                            if not judgeable then
                                flags.identity = nil
                                flags.model = nil
                            else
                                flags.judgedSequence = sample.sequence
                                if sample.netId ~= serverNetId then
                                    flags.model = nil
                                    local confirmed, count = strikeState(
                                        pedIdentityStrikes, src, 'identity', 2, 30000
                                    )
                                    logPlayerDev(src, ('ped identity mismatch %d/2: client netId %s, server netId %s'):format(
                                        count,
                                        tostring(sample.netId),
                                        tostring(serverNetId)
                                    ))
                                    if confirmed then
                                        ban(src, 'AntiPedModelChange', ('Client reported networked ped %s while the server replicates ped %s'):format(
                                            tostring(sample.netId),
                                            tostring(serverNetId)
                                        ))
                                    end
                                elseif sample.model ~= serverModel then
                                    flags.identity = nil
                                    local confirmed, count = strikeState(
                                        pedIdentityStrikes, src, 'model', 2, 30000
                                    )
                                    logPlayerDev(src, ('ped model mismatch %d/2 on netId %s: client %s, server %s'):format(
                                        count,
                                        tostring(serverNetId),
                                        tostring(sample.model),
                                        tostring(serverModel)
                                    ))
                                    if confirmed then
                                        ban(src, 'AntiPedModelChange', ('Client reported ped model %s while the server replicates %s on the same ped'):format(
                                            tostring(sample.model),
                                            tostring(serverModel)
                                        ))
                                    end
                                else
                                    flags.identity = nil
                                    flags.model = nil
                                end
                            end
                        elseif pedIdentityStrikes[src] then
                            pedIdentityStrikes[src] = nil
                        end
                        local teleportActive = activeFor(src, 'Teleport', now)
                        local speedHackActive = activeFor(src, 'SpeedHack', now)
                        local noClipActive = activeFor(src, 'NoClip', now)
                        if sampleMovement and (teleportActive or speedHackActive or noClipActive) then
                            local current = readTrustedPlayerState(src)
                            local previous = trustedMovement[src]
                            if not current or current.status ~= 'ON_FOOT'
                                or current.health <= 0 or not previous
                                or previous.connectionEpoch ~= current.connectionEpoch
                                or previous.ped ~= current.ped or previous.status ~= 'ON_FOOT'
                            then
                                if current then
                                    current.noClipOnFootStableSince = current.status == 'ON_FOOT'
                                        and current.vehicleStateKnown == true and now or nil
                                end
                                trustedMovement[src] = current
                                serverMovementStrikes[src] = nil
                            else
                                if current.vehicleStateKnown == true
                                    and previous.vehicleStateKnown == true
                                then
                                    current.noClipOnFootStableSince =
                                        type(previous.noClipOnFootStableSince) == 'number'
                                        and previous.noClipOnFootStableSince or now
                                else
                                    current.noClipOnFootStableSince = nil
                                end
                                local noClipStableOnFoot =
                                    type(current.noClipOnFootStableSince) == 'number'
                                    and WailsSessionSecurityPrivate.timerElapsed(
                                        now,
                                        current.noClipOnFootStableSince
                                    ) >= 3000
                                local elapsedMs = WailsSessionSecurityPrivate.timerElapsed(now, previous.sampledAt)
                                local elapsed = math.max(0.001, elapsedMs / 1000)
                                local dx = current.position.x - previous.position.x
                                local dy = current.position.y - previous.position.y
                                local dz = current.position.z - previous.position.z
                                local distance = math.sqrt(dx * dx + dy * dy + dz * dz)
                                local movementRate = distance / elapsed
                                -- A fixed 50m threshold had no time or physics component at all,
                                -- so ordinary free fall qualified: a falling ped keeps status
                                -- ON_FOOT and covers 50-60m per one second sample, which reached
                                -- the two-strike threshold without any teleport. Judge the
                                -- displacement against what the replicated velocity could actually
                                -- have produced instead. Both speeds come from OneSync, never from
                                -- client telemetry. The clamp bounds how far a spoofed replicated
                                -- speed can stretch its own envelope, and a speed high enough to
                                -- matter there is itself adjudicated by the SpeedHack lane below.
                                local replicatedSpeed = math.max(
                                    type(previous.speed) == 'number'
                                        and math.abs(previous.speed) or 0.0,
                                    type(current.speed) == 'number'
                                        and math.abs(current.speed) or 0.0
                                )
                                local teleportAllowedDistance = math.max(
                                    50.0,
                                    math.min(replicatedSpeed, 90.0) * math.min(elapsed, 2.0) + 25.0
                                )
                                local teleportCandidate = teleportActive
                                    and distance > teleportAllowedDistance
                                local descending = dz < -1.5
                                local fallVelocityObserved = descending
                                    and ((type(current.verticalVelocity) == 'number'
                                            and current.verticalVelocity < -1.5)
                                        or (type(previous.verticalVelocity) == 'number'
                                            and previous.verticalVelocity < -1.5))
                                local descentVelocityInconclusive = descending and not fallVelocityObserved
                                -- Gravity inflates scalar speed with no hack involved: a falling ped
                                -- keeps status ON_FOOT and reaches terminal velocity, so every sample
                                -- of a parachute jump cleared the on-foot ceiling and the four strike
                                -- series banned it. IsPedFalling and GetPedParachuteState do not exist
                                -- server side, so the descent is established from replicated velocity
                                -- exactly like the NoClip branch below. The ceiling is raised, never
                                -- skipped: 60m/s is the same Falling limit the client detector already
                                -- ships, and gravity does not carry an on-foot ped past it.
                                local speedCandidate = speedHackActive and type(current.speed) == 'number'
                                    and current.speed > ((fallVelocityObserved
                                        or descentVelocityInconclusive) and 60 or 15)
                                    and movementRate > 12
                                local verticalNoClipCandidate = noClipActive and noClipStableOnFoot
                                    and type(current.speed) == 'number'
                                    and movementRate > 8 and current.speed < 1.5 and dz > 1.5
                                local horizontalNoClipCandidate = noClipActive and noClipStableOnFoot
                                    and type(current.speed) == 'number'
                                    and distance > 10 and movementRate > 12 and current.speed < 1.5
                                    and math.abs(dz) <= 1.5
                                local movementCandidate = teleportCandidate or speedCandidate
                                    or verticalNoClipCandidate or horizontalNoClipCandidate
                                -- Grants are one-shot capabilities for an actual protected action.
                                -- Do not consume one on a baseline or clean sample before the
                                -- framework's delayed client teleport has replicated to OneSync.
                                local granted = movementCandidate
                                    and WailsSessionSecurityPrivate.hasActionGrant(src, 'movement')
                                if granted then
                                    serverMovementStrikes[src] = nil
                                elseif teleportCandidate then
                                    -- Only the Teleport lane may fall back to the bounded client
                                    -- movement witness. SpeedHack and NoClip keep the server-issued
                                    -- grant as their sole authority, so a forged witness can never
                                    -- silence a replicated velocity contradiction. A consumed
                                    -- witness suppresses this one adjudication and deliberately
                                    -- does not erase an already recorded strike: the two-hop
                                    -- pattern stays detectable across a single forged witness.
                                    if not WailsSessionSecurityPrivate.consumeClientMovementWitness(src) then
                                        local confirmed = strikeState(serverMovementStrikes, src, 'teleport', 2, 8000)
                                        if confirmed then
                                            ban(src, 'Teleport', ('Server confirmed repeated %.1fm on-foot displacement'):format(distance))
                                        end
                                    end
                                end
                                if not granted and speedCandidate then
                                    local confirmed = strikeState(serverMovementStrikes, src, 'speed', 4, 8000)
                                    if confirmed then
                                        ban(src, 'SpeedHack', ('Server confirmed sustained on-foot speed %.2fm/s'):format(current.speed))
                                    end
                                elseif not granted and serverMovementStrikes[src] then
                                    serverMovementStrikes[src].speed = nil
                                end
                                -- A downward coordinate delta is never sufficient ban evidence.
                                -- Negative server velocity confirms ordinary gravity; a stale or
                                -- unavailable velocity makes the descent inconclusive. Both cases
                                -- clear vertical strikes instead of accumulating a false NoClip ban.
                                if fallVelocityObserved or descentVelocityInconclusive then
                                    if serverMovementStrikes[src] then
                                        serverMovementStrikes[src].noclip = nil
                                    end
                                elseif not granted and verticalNoClipCandidate then
                                    local confirmed = strikeState(serverMovementStrikes, src, 'noclip', 3, 10000)
                                    if confirmed then
                                        ban(src, 'NoClip', ('Server confirmed movement/replication mismatch %.2fm/s'):format(movementRate))
                                    end
                                elseif not granted and serverMovementStrikes[src] then
                                    serverMovementStrikes[src].noclip = nil
                                end
                                -- A horizontal toggle-and-restore path can keep dz close to zero.
                                -- Repeated large coordinate deltas with nearly stationary replicated
                                -- velocity are a separate server-observed contradiction. Three hits,
                                -- the existing movement-grant gate above and the ordinary NoClip
                                -- switch keep legitimate scripted teleports out of this path.
                                if not granted and horizontalNoClipCandidate then
                                    local confirmed = strikeState(serverMovementStrikes, src, 'noclip-horizontal', 3, 10000)
                                    if confirmed then
                                        ban(src, 'NoClip', ('Server confirmed horizontal movement/replication mismatch %.2fm/s'):format(movementRate))
                                    end
                                elseif not granted and serverMovementStrikes[src] then
                                    serverMovementStrikes[src]['noclip-horizontal'] = nil
                                end
                                current.sampledAt = now
                                trustedMovement[src] = current
                            end
                            if current and current.sampledAt == nil then current.sampledAt = now end
                        end
                    elseif src then
                        clearPlayerState(src)
                    end
                end
        end
    end)

    local function foreignPlayerPed(sender, networkId)
        if type(networkId) ~= 'number' then return nil end
        local ped = NetworkGetEntityFromNetworkId(networkId)
        if not ped or ped == 0 or not DoesEntityExist(ped) or not IsPedAPlayer(ped) then return nil end
        local owner = NetworkGetEntityOwner(ped)
        if not owner or owner == tonumber(sender) then return nil end
        return owner, ped
    end
