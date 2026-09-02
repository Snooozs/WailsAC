
-- =============================================================================
-- Legacy server-authoritative detection suite
--
-- Active predecessor checks are rewritten onto the current policy and ban pipeline. No legacy
-- ban event, state bag, config transport or client-selected target survives this port. Every path
-- is gated only by its own Panel toggle.
-- =============================================================================
;(function()
    local rateWindows = {}
    local aggregateRateWindows = {}
    local entityCounts = {}
    local invincibleShots = {}
    local spoofedBulletStrikes = {}
    local spoofedBulletChallengeSequences = {}
    local weaponHistory = {}
    local trustedMovement = {}
    local serverMovementStrikes = {}
    -- Deliberately not sharing serverMovementStrikes: several movement branches clear that whole
    -- player entry as a side effect of a clean or granted movement sample, which would silently
    -- erase a ped-identity flag that has nothing to do with movement.
    local pedIdentityStrikes = {}
    local dropSnapshots = {}
    local soundDedup = {}
    local bypassScopeCache = {}
    local observedConfigRevision = WailsSessionSecurityPrivate.detectionConfigRevision

    local projectileExplosionTypes = {
        [0] = true, [1] = true, [2] = true, [3] = true, [4] = true, [19] = true,
        [21] = true, [22] = true, [24] = true, [25] = true, [29] = true, [32] = true,
        [41] = true, [56] = true, [57] = true, [62] = true,
    }
    local ignoredExplosionWeaponHashes = {
        [1945616459] = true, [4171469727] = true, [3473446624] = true,
        [4026335563] = true, [1259576109] = true, [1186503822] = true,
        [2669318622] = true, [3800181289] = true, [1566990507] = true,
        [3450622333] = true, [3530961278] = true, [3204302209] = true,
        [1638077257] = true, [1097917585] = true, [2756787765] = true,
        [2144528907] = true, [1155224728] = true, [3041872152] = true,
        [50118905] = true, [84788907] = true, [3959029566] = true,
    }
    -- WaveShield deliberately excludes non-firearm/world-damage hashes from the spoofed-bullet
    -- comparison. Without this set, ordinary melee, vehicle, fire and environmental damage can
    -- be compared with the player's selected gun and create false positives.
    local ignoredSpoofedBulletWeapons = {
        [0] = true, [126349499] = true, [600439132] = true, [2725352035] = true,
        [1198879012] = true, [4222310262] = true, [2461879995] = true, [3425972830] = true,
        [133987706] = true, [2741846334] = true, [3452007600] = true, [4194021054] = true,
        [324506233] = true, [2339582971] = true, [2294779575] = true, [28811031] = true,
        [148160082] = true, [1223143800] = true, [4284007675] = true, [1936677264] = true,
        [539292904] = true, [910830060] = true, [3750660587] = true, [341774354] = true,
        [3204302209] = true, [2282558706] = true, [431576697] = true, [2092838988] = true,
        [476907586] = true, [3048454573] = true, [328167896] = true, [190244068] = true,
        [1151689097] = true, [3293463361] = true, [2556895291] = true, [2756453005] = true,
        [1200179045] = true, [525623141] = true, [4148791700] = true, [1000258817] = true,
        [3628350041] = true, [741027160] = true, [3959029566] = true, [1817275304] = true,
        [1338760315] = true, [2722615358] = true, [3936892403] = true, [2600428406] = true,
        [3036244276] = true, [1595421922] = true, [3393648765] = true, [2700898573] = true,
        [3507816399] = true, [1416047217] = true, [1566990507] = true, [1987049393] = true,
        [2011877270] = true, [1331922171] = true, [1226518132] = true, [855547631] = true,
        [785467445] = true, [704686874] = true, [1119518887] = true, [153396725] = true,
        [2861067768] = true, [507170720] = true, [2206953837] = true, [394659298] = true,
        [711953949] = true, [3754621092] = true, [3303022956] = true, [3846072740] = true,
        [3857952303] = true, [3123149825] = true, [4128808778] = true, [3808236382] = true,
        [2220197671] = true, [1198717003] = true, [3708963429] = true, [2786772340] = true,
        [1097917585] = true, [3643944669] = true, [2344076862] = true, [3595383913] = true,
        [3796180438] = true, [1966766321] = true, [3473446624] = true, [1186503822] = true,
        [3800181289] = true, [1638077257] = true, [2456521956] = true, [2467888918] = true,
        [2263283790] = true, [162065050] = true, [3530961278] = true, [3177079402] = true,
        [3878337474] = true, [158495693] = true, [1820910717] = true, [50118905] = true,
        [84788907] = true, [3946965070] = true, [231629074] = true, [3169388763] = true,
        [1371067624] = true, [3450622333] = true, [4171469727] = true, [3355244860] = true,
        [3595964737] = true, [2667462330] = true, [968648323] = true, [955522731] = true,
        [519052682] = true, [1176362416] = true, [3565779982] = true, [3884172218] = true,
        [1744687076] = true, [3670375085] = true, [2656583842] = true, [1015268368] = true,
        [1945616459] = true, [3683206664] = true, [1697521053] = true, [1177935125] = true,
        [2156678476] = true, [341154295] = true, [1192341548] = true, [2966510603] = true,
        [1217122433] = true, [376489128] = true, [1100844565] = true, [3041872152] = true,
        [1155224728] = true, [729375873] = true, [2144528907] = true, [2756787765] = true,
        [4094131943] = true, [1347266149] = true, [2275421702] = true, [1150790720] = true,
        [1741783703] = true, [1392289305] = true, [3940737434] = true, [4161575695] = true,
        [3948829706] = true, [3014743549] = true, [3794660812] = true, [3746472001] = true,
        [3611149825] = true, [3059926651] = true, [2361261192] = true, [1984488269] = true,
        [1790524546] = true, [1599495177] = true, [984313451] = true, [562032424] = true,
        [816319410] = true,
    }
    local requestControlAnimHashes = {
        [274603296] = true, [269768552] = true,
        [789512159] = true, [2178555905] = true, [1050245] = true, [1050677] = true,
        [137702147] = true, [2151786840] = true, [418136066] = true, [134355605] = true,
        [134363797] = true, [134277781] = true, [134271637] = true, [2148346200] = true,
        [2149820760] = true, [2148444504] = true, [3024097374] = true, [3236761604] = true,
        [1049653] = true, [1049717] = true,
    }
    local requestControlCameraHashes = {
        [3918430216] = true, [100666202] = true, [444598280] = true, [444598277] = true,
        [444598281] = true, [173650] = true, [2236392730] = true, [109036198] = true,
    }

    local function enabled(name)
        return WailsSessionSecurityPrivate.authConfigurationReady
            and detectionConfig[name] == true
    end

    local function validPlayer(src)
        src = tonumber(src)
        return src and src > 0 and GetPlayerName(src) ~= nil and src or nil
    end

    -- Scoped to the detection being enforced, so a group exempted from NoClip alone does not
    -- also silence Teleport or SpeedHack coming out of this same lane. Entity/movement hot paths
    -- ask about several scopes per player, so cache each answer for at most one second. Policy
    -- revision and connection-epoch changes invalidate it immediately; the short TTL preserves
    -- live ACE changes without repeating identifier/group scans for every network event.
    -- `nowHint` lets a caller that already holds a GetGameTimer reading for this tick pass it in
    -- instead of making this function take another one. It is only ever a timer value; nothing about
    -- the bypass decision itself can be influenced through it, and an absent or malformed hint
    -- simply falls back to reading the clock here.
    local function bypassed(src, detectionType, nowHint)
        if type(detectionType) ~= 'string' or detectionType == '' then return false end
        local numericSrc = tonumber(src)
        if numericSrc == nil or numericSrc <= 0 then return false end
        local revision = WailsSessionSecurityPrivate.gameplayBypassPolicyGeneration
        local connectionEpoch = WailsSessionSecurityPrivate.connectionEpochs[numericSrc] or 0
        local cached = bypassScopeCache[numericSrc]
        local now = type(nowHint) == 'number' and nowHint or GetGameTimer()
        -- Fast path, and the reason this function was worth touching at all: the entity and damage
        -- handlers ask about several scopes for the SAME player in one event, and the 250ms lane
        -- asks four times per player per tick. Every one of those used to run validPlayer first,
        -- which means a GetPlayerName native call across the Lua/C boundary, before it was allowed
        -- to look at the cache it was going to hit anyway. On 64 slots that alone was roughly 2500
        -- native calls a second spent proving something the cache entry already proves.
        --
        -- An entry that still matches this player's connection epoch and the current policy
        -- revision was necessarily built while they were connected, and it cannot outlive them:
        -- clearPlayerState drops it from playerDropped, and the 250ms lane drops it again for any
        -- source whose ped has gone. So the probe would only ever repeat a proof already in hand.
        if cached ~= nil
            and cached.revision == revision
            and cached.connectionEpoch == connectionEpoch
            and WailsSessionSecurityPrivate.timerElapsed(now, cached.checkedAt) <= 1000
        then
            local fastResult = cached.scopes[detectionType]
            if fastResult ~= nil then return fastResult end
        end
        -- Slow path keeps the full probe: building or refreshing an entry still has to establish
        -- that this source is a real connected player before anything is cached against it.
        src = validPlayer(numericSrc)
        if src == nil then return false end
        if not cached or cached.revision ~= revision or cached.connectionEpoch ~= connectionEpoch
            or WailsSessionSecurityPrivate.timerElapsed(now, cached.checkedAt) > 1000
        then
            cached = {
                revision = revision,
                connectionEpoch = connectionEpoch,
                checkedAt = now,
                scopes = {},
            }
            bypassScopeCache[src] = cached
        end
        local cachedResult = cached.scopes[detectionType]
        if cachedResult ~= nil then return cachedResult end
        local result = WailsSessionSecurityPrivate.hasGameplayBypass(src, detectionType)
        cached.scopes[detectionType] = result == true
        return result == true
    end

    local function activeFor(src, detectionType, nowHint)
        return enabled(detectionType) and not bypassed(src, detectionType, nowHint)
    end

    local function policyNumber(name)
        local value = WailsSessionSecurityPrivate.legacyDetectionPolicy[name]
        return value
    end

    local function policyListContains(name, candidate)
        local values = WailsSessionSecurityPrivate.legacyDetectionPolicy[name]
        if type(values) ~= 'table' then return false, nil end
        for index = 1, #values do
            if values[index] == candidate then return true, values[index] end
        end
        return false, nil
    end
