    local function policyHashSet(name)
        local policy = WailsSessionSecurityPrivate.legacyDetectionPolicy
        local resourceGeneration = WailsSessionSecurityPrivate.startedResourceGeneration
        if policyHashSetCache.policy ~= policy
            or policyHashSetCache.resourceGeneration ~= resourceGeneration
        then
            policyHashSetCache = { policy = policy, resourceGeneration = resourceGeneration, sets = {} }
        end
        local cached = policyHashSetCache.sets[name]
        if cached then return cached end
        local set = {}
        -- A numeric entry is a raw model hash, not a name to hash. WaveShield's
        -- transformTableValuesInHashKeys makes the same distinction and its Panel tells owners to
        -- paste hashes, so without this every hash an owner enters silently matches nothing: it
        -- would be hashed a second time as the literal string. Server-side collection can only
        -- produce hashes in the first place, since a model name cannot be recovered from one.
        local function add(entry)
            local hash
            if type(entry) == 'number' then
                hash = entry
            elseif type(entry) == 'string' and #entry > 0 then
                local numeric = tonumber(entry)
                if numeric and numeric == math.floor(numeric)
                    and numeric >= -2147483648 and numeric <= 4294967295
                then
                    hash = numeric
                else
                    local hashOk, hashed = pcall(GetHashKey, entry)
                    if not hashOk or type(hashed) ~= 'number' then return end
                    hash = hashed
                end
            else
                return
            end
            if hash ~= math.floor(hash) then return end
            if hash < 0 then hash = hash + 4294967296 end
            if hash < 0 or hash > 4294967295 then return end
            -- First writer wins so an owner's own entry keeps its name in the ban reason even when
            -- a seeded set carries the same model.
            if set[hash] == nil then set[hash] = entry end
        end
        local values = policy[name]
        if type(values) == 'table' then
            for index = 1, #values do add(values[index]) end
        end
        local seeded = RESOURCE_MODEL_ALLOWLIST_SEED[name]
        if seeded then
            for resource, models in pairs(seeded) do
                local started = resource == 'default'
                if not started then
                    local stateOk, state = pcall(GetResourceState, resource)
                    started = stateOk and state == 'started'
                end
                if started then
                    for index = 1, #models do add(models[index]) end
                end
            end
        end
        policyHashSetCache.sets[name] = set
        return set
    end

    local function policyHashContains(name, candidate)
        if type(candidate) ~= 'number' then return false, nil end
        local normalized = candidate
        if normalized < 0 then normalized = normalized + 4294967296 end
        local matched = policyHashSet(name)[normalized]
        if matched == nil then return false, nil end
        return true, matched
    end

    local function ban(src, detectionType, reason)
        src = validPlayer(src)
        if not src or bypassed(src, detectionType) or not enabled(detectionType) then return false end
        reportAndBanPlayer(src, detectionType, reason, false)
        return true
    end

    local function exceedsRate(src, category, limit, windowMs)
        src = validPlayer(src)
        if not src then return false, 0 end
        local now = GetGameTimer()
        local playerRates = rateWindows[src]
        if not playerRates then
            playerRates = {}
            rateWindows[src] = playerRates
        end
        local state = playerRates[category]
        if not state or now < state.startedAt or now - state.startedAt >= windowMs then
            state = { startedAt = now, count = 0 }
            playerRates[category] = state
        end
        state.count = state.count + 1
        return state.count >= limit, state.count
    end

    -- Long-window aggregate guard for distributed low-and-slow abuse. It never bans by itself;
    -- generous limits only cancel the excess operation and write one bounded player devlog. The
    -- category-specific detections below still own all enforcement decisions and their switches.
    local function aggregateRateExceeded(src, family, familyLimit, includeGlobalTotal)
        src = validPlayer(src)
        if not src then return false, 0 end
        local now = GetGameTimer()
        local state = aggregateRateWindows[src]
        if not state or now < state.startedAt or now - state.startedAt >= 60000 then
            state = { startedAt = now, total = 0, families = {}, logged = {} }
            aggregateRateWindows[src] = state
        end
        if includeGlobalTotal ~= false then state.total = state.total + 1 end
        state.families[family] = (state.families[family] or 0) + 1
        local exceeded = (includeGlobalTotal ~= false and state.total > 360)
            or state.families[family] > familyLimit
        if exceeded and state.logged[family] ~= true then
            state.logged[family] = true
            logPlayerDev(src, ('cancelled aggregate low-rate %s spam family=%d total=%d/60s'):format(
                family,
                state.families[family],
                state.total
            ))
        end
        return exceeded, state.families[family]
    end

    local function clearPlayerState(src)
        rateWindows[src] = nil
        aggregateRateWindows[src] = nil
        entityCounts[src] = nil
        invincibleShots[src] = nil
        spoofedBulletStrikes[src] = nil
        spoofedBulletChallengeSequences[src] = nil
        weaponHistory[src] = nil
        trustedMovement[src] = nil
        serverMovementStrikes[src] = nil
        pedIdentityStrikes[src] = nil
        soundDedup[src] = nil
        bypassScopeCache[src] = nil
        WailsSessionSecurityPrivate.clientMovementWitnesses[src] = nil
        WailsSessionSecurityPrivate.clientAppearanceWitnesses[src] = nil
        WailsSessionSecurityPrivate.pedIdentitySamples[src] = nil
    end

    local function strikeState(storage, src, key, threshold, windowMs)
        local now = GetGameTimer()
        local playerState = storage[src]
        if not playerState then
            playerState = {}
            storage[src] = playerState
        end
        local state = playerState[key]
        if not state or now < state.startedAt or now - state.startedAt > windowMs then
            state = { startedAt = now, count = 0 }
            playerState[key] = state
        end
        state.count = state.count + 1
        if state.count < threshold then return false, state.count end
        playerState[key] = nil
        return true, state.count
    end

    local function captureDropSnapshot(src)
        src = validPlayer(src)
        if not src then return end
        local playerLicense = GetPlayerIdentifierByType(src, 'license')
        if type(playerLicense) ~= 'string' or #playerLicense < 1 then return end
        dropSnapshots[src] = {
            playerLicense = playerLicense,
            playerName = GetPlayerName(src),
            identifiers = Wails.GetPlayerSecurityIdentifiers(src, true),
            connectionEpoch = WailsSessionSecurityPrivate.ensureConnectionEpoch(src),
            suspiciousDropBypass = bypassed(src, 'SuspiciousDropReason'),
        }
    end

    for _, playerId in ipairs(GetPlayers()) do captureDropSnapshot(tonumber(playerId)) end
    AddEventHandler('playerJoining', function() captureDropSnapshot(source) end)
