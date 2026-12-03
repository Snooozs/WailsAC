)()

;(function()
    local rateWindows = {}
    local aggregateRateWindows = {}
    local entityCounts = {}
    local invincibleShots = {}
    local spoofedBulletStrikes = {}
    local projectileOwnerStrikes = {}
    local weaponBlacklistStrikes = {}
    local burnPlayerStrikes = {}
    local foreignEntityEventStrikes = {}
    local pedTaskHijackLimits = {
        playerStrikes = 3,
        npcDistinctPedsForBan = 8,
        windowMs = 10000,
        aggressionTasks = {
            [62] = true, [63] = true, [128] = true, [200] = true, [286] = true, [289] = true,
            [290] = true, [295] = true, [296] = true, [307] = true, [314] = true, [343] = true,
            [352] = true, [356] = true, [361] = true, [369] = true, [372] = true, [375] = true,
            [485] = true, [486] = true,
        },
    }
    local serverLaneState = {
        admissionGraceMs = 30000,
        flagSpanMs = 5000,
        damageModifierCeiling = 5.0,
        freeCamDistance = 150.0,
        freeCamSpanMs = 5000,
        cameraSpanMs = 5000,
        cameraStableDegrees = 2.0,
        cameraDivergenceDegrees = 20.0,
        cameraLogIntervalMs = 10000,
        camera = {},
        skipHitMarginMs = 500,
        skipClaimGapMs = 5000,
        skipStrikes = 3,
        skipWindowMs = 30000,
        skipJudged = {},
        skipClaimSpanMs = 5000,
        skipClaimFreshMs = 2500,
        weaponRangeNames = {
            [120] = {
                'WEAPON_PISTOL', 'WEAPON_PISTOL_MK2', 'WEAPON_COMBATPISTOL', 'WEAPON_APPISTOL',
                'WEAPON_PISTOL50', 'WEAPON_SNSPISTOL', 'WEAPON_SNSPISTOL_MK2', 'WEAPON_HEAVYPISTOL',
                'WEAPON_VINTAGEPISTOL', 'WEAPON_MARKSMANPISTOL', 'WEAPON_REVOLVER', 'WEAPON_REVOLVER_MK2',
                'WEAPON_DOUBLEACTION', 'WEAPON_CERAMICPISTOL', 'WEAPON_NAVYREVOLVER', 'WEAPON_GADGETPISTOL',
                'WEAPON_PISTOLXM3', 'WEAPON_TECPISTOL', 'WEAPON_MICROSMG', 'WEAPON_SMG', 'WEAPON_SMG_MK2',
                'WEAPON_ASSAULTSMG', 'WEAPON_COMBATPDW', 'WEAPON_MACHINEPISTOL', 'WEAPON_MINISMG',
                'WEAPON_ASSAULTRIFLE', 'WEAPON_ASSAULTRIFLE_MK2', 'WEAPON_CARBINERIFLE',
                'WEAPON_CARBINERIFLE_MK2', 'WEAPON_ADVANCEDRIFLE', 'WEAPON_SPECIALCARBINE',
                'WEAPON_SPECIALCARBINE_MK2', 'WEAPON_BULLPUPRIFLE', 'WEAPON_BULLPUPRIFLE_MK2',
                'WEAPON_COMPACTRIFLE', 'WEAPON_MILITARYRIFLE', 'WEAPON_HEAVYRIFLE', 'WEAPON_TACTICALRIFLE',
                'WEAPON_BATTLERIFLE', 'WEAPON_MG', 'WEAPON_COMBATMG', 'WEAPON_COMBATMG_MK2',
                'WEAPON_GUSENBERG', 'WEAPON_MINIGUN',
            },
            [50] = { 'WEAPON_HEAVYSHOTGUN' },
            [40] = {
                'WEAPON_PUMPSHOTGUN', 'WEAPON_PUMPSHOTGUN_MK2', 'WEAPON_SAWNOFFSHOTGUN',
                'WEAPON_ASSAULTSHOTGUN', 'WEAPON_BULLPUPSHOTGUN', 'WEAPON_AUTOSHOTGUN', 'WEAPON_COMBATSHOTGUN',
            },
            [30] = { 'WEAPON_DBSHOTGUN' },
        },
        componentRangeModifier = 1.25,
        rangeFactor = 2.0,
        rangeSlack = 30.0,
        longRangeWeaponNames = {
            'WEAPON_SNIPERRIFLE', 'WEAPON_HEAVYSNIPER', 'WEAPON_HEAVYSNIPER_MK2', 'WEAPON_MARKSMANRIFLE',
            'WEAPON_MARKSMANRIFLE_MK2', 'WEAPON_PRECISIONRIFLE', 'WEAPON_MUSKET', 'WEAPON_RPG',
            'WEAPON_HOMINGLAUNCHER', 'WEAPON_GRENADELAUNCHER', 'WEAPON_GRENADELAUNCHER_SMOKE',
            'WEAPON_COMPACTLAUNCHER', 'WEAPON_FIREWORK', 'WEAPON_RAILGUN', 'WEAPON_RAILGUNXM3',
            'WEAPON_EMPLAUNCHER',
        },
        remoteExplosionTypes = {
            [6] = true, [7] = true, [8] = true, [9] = true, [10] = true, [12] = true, [13] = true,
            [14] = true, [15] = true, [16] = true, [17] = true, [23] = true, [26] = true, [27] = true,
            [28] = true, [30] = true, [31] = true, [34] = true, [35] = true, [37] = true, [39] = true,
        },
        remoteExplosionDistance = 300.0,
        remoteExplosionVictimRadius = 8.0,
        vehicleGodmodeHits = 8,
        vehicleGodmodeSenders = 2,
        vehicleGodmodeMinMs = 3000,
        vehicleGodmodeWindowMs = 20000,
        vehicleShooterRadius = 250.0,
        armoredModelNames = { 'rhino', 'khanjali', 'apc', 'scarab', 'scarab2', 'scarab3', 'minitank', 'chernobog' },
        vehicleHits = {},
        remoteSpawnDistance = 150.0,
        remoteSpawnVictimRadius = 10.0,
        remoteSpawnVictimBelow = 5.0,
        remoteSpawnVictimAbove = 60.0,
        remoteSpawnConfirmMs = 1500,
        remoteSpawnStrikes = 3,
        remoteSpawnWindowMs = 60000,
        remoteSpawnMaxPending = 8,
        remoteSpawnBurstMs = 3000,
        remoteSpawnPending = {},
        remoteSpawnLastStrike = {},
        killOverrideDamage = 1000,
        killStrikes = 2,
        killWindowMs = 30000,
        killAimMinDistance = 10.0,
        killAimDegrees = 100.0,
        killAimStableDegrees = 30.0,
        killAimStrikes = 3,
        killAimWindowMs = 20000,
        killCamera = {},
        vehicleHitStrikes = 2,
        vehicleHitWindowMs = 30000,
        vehicleHitRate = {},
        vehicleDamageBudget = 3000,
        vehicleDamage = {},
        vehicleWatch = {},
        vehicleWatchMax = 64,
        vehicleWatchTtlMs = 3000,
        collapseMinHealth = 800,
        collapseRatio = 0.25,
        collapseMaxHits = 10,
        collapseMaxMs = 2000,
        collapseStrikes = 2,
        collapseWindowMs = 120000,
        collapsed = {},
        collapsedMax = 32,
        collapseCancelMs = 4000,
        collapseCancelRadius = 10.0,
        collapseReportMs = 15000,
        vehicleExplosionTypes = { [6] = true, [7] = true, [8] = true, [10] = true, [15] = true, [16] = true, [17] = true },
        massKillVictims = 4,
        massKillWindowMs = 3000,
        rapidFireHitsPerSecond = 25,
        rapidFireExemptNames = { 'WEAPON_MINIGUN' },
        rapidFireStrikes = 2,
        rapidFireWindowMs = 10000,
        outOfScopeDistance = 600.0,
        stateHitStrikes = 3,
        stateHitWindowMs = 10000,
        stateHitSpacingMs = 1000,
        rareHitStrikes = 2,
        rareHitWindowMs = 30000,
        notAimingMinDistance = 10.0,
        aimStrikes = 3,
        aimWindowMs = 20000,
        behindBackMinDistance = 5.0,
        behindBackDegrees = 120.0,
        cameraPitchOffset = 90.0,
        cameraPitchDegrees = 45.0,
        cameraPitchMinDistance = 10.0,
        cameraEyeHeight = 0.6,
        hitStrikeAt = {},
        hitRate = {},
        massKills = {},
        stateBagTightLimits = { topEntries = 10, nodes = 64, depth = 4, stringBytes = 8192 },
        stateBagLooseLimits = { topEntries = 2048, nodes = 16384, depth = 12, stringBytes = 262144 },
        stateBagCookie = nil,
        detonationTypes = { [0] = true, [2] = true, [3] = true, [25] = true, [40] = true, [43] = true },
        detonationSenderDistance = 150.0,
        detonationVictimRadius = 8.0,
        detonationLaunchRadius = 80.0,
        detonationLaunchTtlMs = 3600000,
        detonationLaunchLimit = 32,
        detonationStrikes = 2,
        detonationWindowMs = 60000,
        projectileLaunches = {},
        remoteVehicleOwnerDistance = 150.0,
        remoteVehicleVictimRadius = 12.0,
        remoteVehicleSpeed = 8.0,
        remoteVehicleJump = 60.0,
        remoteVehicleStrikes = 2,
        remoteVehicleWindowMs = 60000,
        remoteVehicleLast = {},
        remoteVehicleStruck = {},
        telekinesisScanMs = 250,
        telekinesisMaxGapMs = 1000,
        telekinesisLaunchDelta = 20.0,
        telekinesisLaunchAccel = 40.0,
        telekinesisLaunchSpeed = 25.0,
        telekinesisRamRadius = 20.0,
        telekinesisRamSpeed = 10.0,
        telekinesisExplosionRadius = 20.0,
        telekinesisExplosionMs = 3000,
        telekinesisExplosionLimit = 64,
        telekinesisDragRate = 6.0,
        telekinesisDragMaxSpeed = 1.0,
        telekinesisDragSamples = 2,
        telekinesisDragHoldMs = 400,
        telekinesisSpeedReuse = 2,
        telekinesisAnchorMs = 3000,
        telekinesisDriveSpeed = 3.0,
        telekinesisRestoreMs = { 0, 250, 750, 1500, 3000, 5000, 8000 },
        telekinesisLaunchStrikes = 1,
        telekinesisDragStrikes = 1,
        telekinesisWindowMs = 60000,
        telekinesisLast = {},
        telekinesisStruck = {},
        recentExplosions = {},
        recentExplosionNext = 1,
        taskSpamWindowMs = 10000,
        taskSpamChanges = 16,
        taskSpam = {},
        reviveDeadMinMs = 2000,
        reviveJudgeDelayMs = 3000,
        reviveWitnessBeforeMs = 15000,
        revive = {},
        txAdminHealAt = {},
        txAdminHealAllAt = nil,
        frameworkSpawnDistance = 150.0,
        frameworkSpawnStrikes = 3,
        frameworkSpawnWindowMs = 60000,
        frameworkSpawnBurstMs = 3000,
        frameworkSpawnLastStrike = {},
        blinkMinJump = 25.0,
        blinkSlack = 15.0,
        blinkReturnRadius = 15.0,
        blinkWindowMs = 6000,
        blinkStrikes = 2,
        blinkStrikeWindowMs = 120000,
        blink = {},
        hijackScanMs = 250,
        hijackWarpFloor = 10.0,
        boardLookbackMs = 5000,
        boardFrozenRadius = 1.0,
        boardPairGapMs = 600,
        boardReach = 10.0,
        warpStallMs = 3000,
        hijackTrackMs = 10000,
        hijackTakeoverMs = 750,
        hijackOwnerDistance = 150.0,
        hijackVictimRadius = 15.0,
        hijackRemoveMs = 5000,
        hijackRemoveDistance = 50.0,
        hijackMarkMs = 30000,
        hijackDetailsMs = 2000,
        hijackDriverReturnMs = 15000,
        hijackDriverReturnRadius = 50.0,
        hijackGrantMs = 5000,
        hijackRestoreWaitSteps = 40,
        hijackPlayers = {},
        hijackVehicles = {},
        hijackMarked = {},
        hijackAttachFreshMs = 8000,
        hijackAttachBystander = 6.0,
        attachedVictimMs = 20000,
        attachedVictims = {},
        clipRadius = 0.5,
        clipHeight = 1.5,
        clipLaunchRate = 12.0,
        clipLaunchMeters = 3.0,
        clipLookbackSamples = 2,
        clipPairGapMs = 400,
        clipArrivalMs = 5000,
        clipArrivalJump = 10.0,
        clipStrikes = 2,
        clipWindowMs = 60000,
        clipHardRate = 25.0,
        clipScanMs = 250,
        clipJudged = {},
        attachLaunchLeadMs = 750,
        attachLaunchTrailMs = 750,
        attachCarryMs = 1500,
        attachLaunchJudged = {},
        invisibleSpanMs = 5000,
        invisibleMinRate = 1.5,
        invisiblePos = {},
        fastRunMinRate = 11.5,
        fastRunLowRate = 9.5,
        fastRunWitnessMs = 900000,
        fastRunStrikes = 4,
        fastRunWindowMs = 8000,
        fastRunVehicleRadius = 20.0,
        fastRunVehicleSpeed = 5.0,
        slowNoClipMinRate = 2.0,
        slowNoClipStrikes = 2,
        slowNoClipWindowMs = 3000,
        slowNoClipWitnessMs = 5000,
        attachScanMs = 500,
        attachFreshMs = 60000,
        attachStrikes = 2,
        attachWindowMs = 30000,
        attachMigratedVehicleMs = 2000,
        attachStruck = {},
        jackLogRadius = 15.0,
        jackCorrelationMs = 2000,
        jackSeenAt = nil,
        jackSeats = {},
        vehicleWeaponNames = {
            'VEHICLE_WEAPON_ROTORS', 'VEHICLE_WEAPON_TANK', 'VEHICLE_WEAPON_SPACE_ROCKET',
            'VEHICLE_WEAPON_PLANE_ROCKET', 'VEHICLE_WEAPON_PLAYER_LASER', 'VEHICLE_WEAPON_PLAYER_BULLET',
            'VEHICLE_WEAPON_PLAYER_BUZZARD', 'VEHICLE_WEAPON_PLAYER_HUNTER', 'VEHICLE_WEAPON_PLAYER_LAZER',
            'VEHICLE_WEAPON_ENEMY_LASER', 'VEHICLE_WEAPON_SEARCHLIGHT', 'VEHICLE_WEAPON_RADAR',
            'VEHICLE_WEAPON_WATER_CANNON', 'VEHICLE_WEAPON_TURRET_INSURGENT', 'VEHICLE_WEAPON_TURRET_TECHNICAL',
            'VEHICLE_WEAPON_NOSE_TURRET_VALKYRIE', 'VEHICLE_WEAPON_PLAYER_SAVAGE', 'VEHICLE_WEAPON_TURRET_LIMO',
            'VEHICLE_WEAPON_CANNON_BLAZER', 'VEHICLE_WEAPON_TURRET_BOXVILLE', 'VEHICLE_WEAPON_RUINER_BULLET',
            'VEHICLE_WEAPON_RUINER_ROCKET', 'VEHICLE_WEAPON_HUNTER_MG', 'VEHICLE_WEAPON_HUNTER_MISSILE',
            'VEHICLE_WEAPON_HUNTER_CANNON', 'VEHICLE_WEAPON_HUNTER_BARRAGE', 'VEHICLE_WEAPON_TULA_NOSEMG',
            'VEHICLE_WEAPON_TULA_MG', 'VEHICLE_WEAPON_TULA_DUALMG', 'VEHICLE_WEAPON_TULA_MINIGUN',
            'VEHICLE_WEAPON_SEABREEZE_MG', 'VEHICLE_WEAPON_MICROLIGHT_MG', 'VEHICLE_WEAPON_DOGFIGHTER_MG',
            'VEHICLE_WEAPON_DOGFIGHTER_MISSILE', 'VEHICLE_WEAPON_MOGUL_NOSE', 'VEHICLE_WEAPON_MOGUL_DUALNOSE',
            'VEHICLE_WEAPON_MOGUL_TURRET', 'VEHICLE_WEAPON_MOGUL_DUALTURRET', 'VEHICLE_WEAPON_ROGUE_MG',
            'VEHICLE_WEAPON_ROGUE_CANNON', 'VEHICLE_WEAPON_ROGUE_MISSILE', 'VEHICLE_WEAPON_BOMBUSHKA_DUALMG',
            'VEHICLE_WEAPON_BOMBUSHKA_CANNON', 'VEHICLE_WEAPON_HAVOK_MINIGUN', 'VEHICLE_WEAPON_VIGILANTE_MG',
            'VEHICLE_WEAPON_VIGILANTE_MISSILE', 'VEHICLE_WEAPON_TURRET_AVENGER', 'VEHICLE_WEAPON_AVENGER_CANNON',
            'VEHICLE_WEAPON_BARRAGE_TOP_MG', 'VEHICLE_WEAPON_BARRAGE_TOP_MINIGUN', 'VEHICLE_WEAPON_BARRAGE_REAR_MG',
            'VEHICLE_WEAPON_BARRAGE_REAR_MINIGUN', 'VEHICLE_WEAPON_BARRAGE_REAR_GL', 'VEHICLE_WEAPON_CHERNO_MISSILE',
            'VEHICLE_WEAPON_COMET_MG', 'VEHICLE_WEAPON_DELUXO_MG', 'VEHICLE_WEAPON_DELUXO_MISSILE',
            'VEHICLE_WEAPON_KHANJALI_CANNON', 'VEHICLE_WEAPON_KHANJALI_CANNON_HEAVY', 'VEHICLE_WEAPON_KHANJALI_MG',
            'VEHICLE_WEAPON_KHANJALI_GL', 'VEHICLE_WEAPON_REVOLTER_MG', 'VEHICLE_WEAPON_SAVESTRA_MG',
            'VEHICLE_WEAPON_SUBCAR_MG', 'VEHICLE_WEAPON_SUBCAR_MISSILE', 'VEHICLE_WEAPON_SUBCAR_TORPEDO',
            'VEHICLE_WEAPON_THRUSTER_MG', 'VEHICLE_WEAPON_THRUSTER_MISSILE', 'VEHICLE_WEAPON_VISERIS_MG',
            'VEHICLE_WEAPON_VOLATOL_DUALMG', 'VEHICLE_WEAPON_AKULA_TURRET_SINGLE', 'VEHICLE_WEAPON_AKULA_TURRET_DUAL',
            'VEHICLE_WEAPON_AKULA_MINIGUN', 'VEHICLE_WEAPON_AKULA_MISSILE', 'VEHICLE_WEAPON_AKULA_BARRAGE',
            'VEHICLE_WEAPON_APC_CANNON', 'VEHICLE_WEAPON_APC_MISSILE', 'VEHICLE_WEAPON_APC_MG',
            'VEHICLE_WEAPON_ARDENT_MG', 'VEHICLE_WEAPON_CARACARA_MG', 'VEHICLE_WEAPON_CARACARA_MINIGUN',
            'VEHICLE_WEAPON_DUNE_MG', 'VEHICLE_WEAPON_DUNE_GRENADELAUNCHER', 'VEHICLE_WEAPON_DUNE_MINIGUN',
            'VEHICLE_WEAPON_HALFTRACK_DUALMG', 'VEHICLE_WEAPON_HALFTRACK_QUADMG', 'VEHICLE_WEAPON_INSURGENT_MINIGUN',
            'VEHICLE_WEAPON_MENACER_MG', 'VEHICLE_WEAPON_MOBILEOPS_CANNON', 'VEHICLE_WEAPON_NIGHTSHARK_MG',
            'VEHICLE_WEAPON_OPPRESSOR_MG', 'VEHICLE_WEAPON_OPPRESSOR_MISSILE', 'VEHICLE_WEAPON_OPPRESSOR2_MG',
            'VEHICLE_WEAPON_OPPRESSOR2_CANNON', 'VEHICLE_WEAPON_OPPRESSOR2_MISSILE', 'VEHICLE_WEAPON_PATRIOT2_MG',
            'VEHICLE_WEAPON_PATRIOT3_MG', 'VEHICLE_WEAPON_POUNDER2_MINI', 'VEHICLE_WEAPON_POUNDER2_MISSILE',
            'VEHICLE_WEAPON_POUNDER2_BARRAGE', 'VEHICLE_WEAPON_POUNDER2_GL', 'VEHICLE_WEAPON_SCRAMJET_MG',
            'VEHICLE_WEAPON_SCRAMJET_MISSILE', 'VEHICLE_WEAPON_SPEEDO4_MG', 'VEHICLE_WEAPON_SPEEDO4_TURRET_MG',
            'VEHICLE_WEAPON_SPEEDO4_TURRET_MINI', 'VEHICLE_WEAPON_STROMBERG_MG', 'VEHICLE_WEAPON_STROMBERG_MISSILE',
            'VEHICLE_WEAPON_TAMPA_MISSILE', 'VEHICLE_WEAPON_TAMPA_MORTAR', 'VEHICLE_WEAPON_TAMPA_FIXEDMINIGUN',
            'VEHICLE_WEAPON_TAMPA_DUALMINIGUN', 'VEHICLE_WEAPON_TECHNICAL_MINIGUN', 'VEHICLE_WEAPON_TRAILER_QUADMG',
            'VEHICLE_WEAPON_TRAILER_DUALAA', 'VEHICLE_WEAPON_TRAILER_MISSILE', 'VEHICLE_WEAPON_BRUISER_MG',
            'VEHICLE_WEAPON_BRUTUS_MG', 'VEHICLE_WEAPON_DOMINATOR4_MG', 'VEHICLE_WEAPON_IMPALER2_50CAL',
            'VEHICLE_WEAPON_IMPERATOR_50CAL', 'VEHICLE_WEAPON_ISSI4_50CAL', 'VEHICLE_WEAPON_SLAMVAN4_50CAL',
            'VEHICLE_WEAPON_ZR380_50CAL', 'VEHICLE_WEAPON_DEATHBIKE_DUALMINIGUN', 'VEHICLE_WEAPON_DEATHBIKE2_MINIGUN_LASER',
            'VEHICLE_WEAPON_MONSTER3_GLKIN', 'VEHICLE_WEAPON_SCARAB_50CAL', 'VEHICLE_WEAPON_MINITANK_RIFLE',
            'VEHICLE_WEAPON_MINITANK_FLAME', 'VEHICLE_WEAPON_MINITANK_MG', 'VEHICLE_WEAPON_TOREADOR_MISSILE',
            'VEHICLE_WEAPON_JB700_MG', 'VEHICLE_WEAPON_ANNIHILATOR2_MG', 'VEHICLE_WEAPON_ANNIHILATOR2_MISSILE',
            'VEHICLE_WEAPON_ANNIHILATOR2_MINI', 'VEHICLE_WEAPON_PATROLBOAT_DUALMG', 'VEHICLE_WEAPON_STRIKEFORCE_MG',
            'VEHICLE_WEAPON_STRIKEFORCE_CANNON', 'VEHICLE_WEAPON_STRIKEFORCE_MISSILE', 'VEHICLE_WEAPON_BUFFALO4_MG',
            'VEHICLE_WEAPON_CHAMPION_MG', 'VEHICLE_WEAPON_DEITY_MG', 'VEHICLE_WEAPON_GRANGER2_MG',
            'VEHICLE_WEAPON_JUBILEE_MG', 'VEHICLE_WEAPON_TITAN2_MG', 'VEHICLE_WEAPON_RCTANK_GUN',
            'VEHICLE_WEAPON_RCTANK_FLAME', 'VEHICLE_WEAPON_RCTANK_ROCKET', 'VEHICLE_WEAPON_RCTANK_LAZER',
            'VEHICLE_WEAPON_BOMB', 'VEHICLE_WEAPON_BOMB_CLUSTER', 'VEHICLE_WEAPON_BOMB_GAS',
            'VEHICLE_WEAPON_BOMB_INCENDIARY', 'VEHICLE_WEAPON_BOMB_STANDARD_WIDE',
            'VEHICLE_WEAPON_AATANK', 'VEHICLE_WEAPON_AKULA_TURRET', 'VEHICLE_WEAPON_AVENGER3_MINIGUN',
            'VEHICLE_WEAPON_BARRAGE_TOP_GL', 'VEHICLE_WEAPON_HACKER_MISSILE', 'VEHICLE_WEAPON_INSURGENT3_MINIGUN',
            'VEHICLE_WEAPON_MOGUL_DUAL_NOSE', 'VEHICLE_WEAPON_MOGUL_DUAL_TURRET', 'VEHICLE_WEAPON_MULE4_MG',
            'VEHICLE_WEAPON_MULE4_MISSILE', 'VEHICLE_WEAPON_MULE4_TURRET_GL', 'VEHICLE_WEAPON_PATRIOT3_MINIGUN',
            'VEHICLE_WEAPON_RAIJU_CANNON', 'VEHICLE_WEAPON_STREAMER_NOSEMG', 'VEHICLE_WEAPON_STRIKEFORCE_BARRAGE',
            'VEHICLE_WEAPON_SUBMARINECRASH', 'VEHICLE_WEAPON_SUBMARINE_MISSILES', 'VEHICLE_WEAPON_SUBMARINE_TORPEDOES',
            'VEHICLE_WEAPON_TAMPA_FIXEDMG', 'VEHICLE_WEAPON_TECHNICAL3_MINIGUN', 'VEHICLE_WEAPON_TURRET_MINISUB',
            'VEHICLE_WEAPON_TURRET_VALKYRIE', 'VEHICLE_WEAPON_ZR3802_50CAL_LASER',
        },
    }
    local function serverLaneWeaponInfo(weaponType)
        local lane = serverLaneState
        if not lane.weaponRanges then
            local ranges, longRange = {}, {}
            for range, names in pairs(lane.weaponRangeNames) do
                for _, name in ipairs(names) do ranges[GetHashKey(name) % 4294967296] = range end
            end
            for _, name in ipairs(lane.longRangeWeaponNames) do longRange[GetHashKey(name) % 4294967296] = true end
            lane.weaponRanges, lane.longRangeWeapons = ranges, longRange
        end
        local normalized = (tonumber(weaponType) or 0) % 4294967296
        return lane.weaponRanges[normalized], lane.longRangeWeapons[normalized] == true
    end
    local projectileOwnerLimits = {
        cancelStrikes = 3,
        banStrikes = 6,
        windowMs = 15000,
    }
    local spoofedBulletChallengeSequences = {}
    local weaponHistory = {}
    local trustedMovement = {}
    WailsSessionSecurityPrivate.trustedMovement = trustedMovement
    local serverMovementStrikes = {}
    local pedIdentityStrikes = {}
    local dropSnapshots = {}
    local soundDedup = {}
    local bypassScopeCache = {}
    local BYPASS_SCOPE_CACHE_TTL_MS = 5000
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

    local function enabled(name) LPH_ATTRIBUTES(PRESET(FAST))
        return WailsSessionSecurityPrivate.authConfigurationReady
            and detectionConfig[name] == true
    end

    local function validPlayer(src) LPH_ATTRIBUTES(PRESET(FAST))
        src = tonumber(src)
        return src and src > 0 and GetPlayerName(src) ~= nil and src or nil
    end

    local function bypassed(src, detectionType, nowHint) LPH_ATTRIBUTES(PRESET(FAST))
        if type(detectionType) ~= 'string' or detectionType == '' then return false end
        local numericSrc = tonumber(src)
        if numericSrc == nil or numericSrc <= 0 then return false end
        local revision = WailsSessionSecurityPrivate.gameplayBypassPolicyGeneration
        local connectionEpoch = WailsSessionSecurityPrivate.connectionEpochs[numericSrc] or 0
        local cached = bypassScopeCache[numericSrc]
        local now = type(nowHint) == 'number' and nowHint or GetGameTimer()
        local fresh = cached ~= nil
            and cached.revision == revision
            and cached.connectionEpoch == connectionEpoch
            and (cached.freshAt == now
                or WailsSessionSecurityPrivate.timerElapsed(now, cached.checkedAt) <= BYPASS_SCOPE_CACHE_TTL_MS)
        if fresh then
            cached.freshAt = now
            local fastResult = cached.scopes[detectionType]
            if fastResult ~= nil then return fastResult end
        end
        src = validPlayer(numericSrc)
        if src == nil then return false end
        if not fresh then
            if cached ~= nil
                and cached.revision == revision
                and cached.connectionEpoch == connectionEpoch
                and connectionEpoch ~= 0
                and not WailsSessionSecurityPrivate.bypassGroupsUseAce()
            then
                cached.checkedAt = now
                cached.freshAt = now
            else
                cached = {
                    revision = revision,
                    connectionEpoch = connectionEpoch,
                    checkedAt = now,
                    scopes = {},
                }
            end
            bypassScopeCache[src] = cached
        end
        local cachedResult = cached.scopes[detectionType]
        if cachedResult ~= nil then return cachedResult end
        local result = WailsSessionSecurityPrivate.hasGameplayBypass(src, detectionType)
        cached.scopes[detectionType] = result == true
        return result == true
    end

    local function activeFor(src, detectionType, nowHint) LPH_ATTRIBUTES(PRESET(FAST))
        local P = WailsSessionSecurityPrivate
        local ready = P.authConfigurationReady
        if not ready then return ready end
        if detectionConfig[detectionType] ~= true then return false end
        local cached = bypassScopeCache[src]
        if cached ~= nil then
            if nowHint == nil then nowHint = GetGameTimer() end
            if cached.freshAt == nowHint
                and cached.revision == P.gameplayBypassPolicyGeneration
                and cached.connectionEpoch == (P.connectionEpochs[src] or 0)
            then
                local answer = cached.scopes[detectionType]
                if answer ~= nil then return not answer end
            end
            return not bypassed(src, detectionType, nowHint)
        end
        return not bypassed(src, detectionType, nowHint)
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

    local RESOURCE_MODEL_ALLOWLIST_SEED = {
        WhiteListedObjects = {
            ['default'] = {
                 'p_parachute1_mp_s', 'p_parachute1_mp_dec', 'imp_prop_impexp_para_s', 'prop_roadcone01a',
                 'prop_roadcone02a', 'prop_juicestand', 'xm_prop_x17_tem_control_01', 'prop_npc_phone',
                 'prop_npc_phone_02', 'prop_cs_phone_01', 'prop_amb_phone', 'prop_cs_burger_01',
                 'prop_sandwich_01', 'prop_ld_flow_bottle', 'L1_1',
            },
            ['dpemotes'] = {
                 'ba_prop_battle_hobby_horse', 'ba_prop_battle_hobby_horse', 'ba_prop_battle_hobby_horse',
                 'ng_proc_cigarette01a', 'p_amb_brolly_01', 'hei_prop_heist_box', 'bzzz_prop_cake_birthday_001',
                 'bzzz_prop_cake_baby_001', 'bzzz_prop_cake_casino001', 'bzzz_prop_cake_love_001', 'pata_cake',
                 'pata_cake2', 'pata_cake3', 'prop_single_rose', 'heart_balloon', 'prop_ld_suitcase_01',
                 'prop_security_case_01', 'prop_boombox_01', 'prop_cs_sol_glasses', 'prop_tool_box_04',
                 'imp_prop_tool_box_01a', 'xm3_prop_xm3_tool_box_01a', 'xm3_prop_xm3_tool_box_02a',
                 'prop_cs_street_binbag_01', 'v_ret_ml_beerdus', 'v_ret_ml_beeram', 'v_ret_ml_beerpride',
                 'v_ret_ml_beerbar', 'pata_christmasfood7', 'prop_energy_drink', 'sf_prop_sf_can_01a',
                 'sf_p_sf_grass_gls_s_01a', 'vw_prop_casino_water_bottle_01a', 'natty_lollipop_spin01',
                 'natty_lollipop_spin02', 'natty_lollipop_spin03', 'natty_lollipop_spin04',
                 'natty_lollipop_spin05', 'sf_prop_sf_guitar_case_01a', 'prop_acc_guitar_01',
                 'prop_el_guitar_01', 'prop_el_guitar_02', 'prop_el_guitar_03', 'vw_prop_casino_art_guitar_01a',
                 'sf_prop_sf_el_guitar_02a', 'prop_acc_guitar_01', 'prop_tourist_map_01', 'prop_ing_camera_01',
                 'prop_ld_case_01', 'prop_ld_case_01', 'prop_gun_case_01', 'prop_cs_tablet', 'prop_cs_tablet',
                 'sf_prop_sf_tablet_01a', 'sf_prop_sf_tablet_01a', 'prop_phone_taymckenzienz',
                 'prop_phone_taymckenzienz', 'prop_cs_hand_radio', 'prop_cs_hand_radio', 'prop_cs_hand_radio',
                 'prop_cs_hand_radio', 'prop_sponge_01', 'prop_sponge_01', 'prop_cs_protest_sign_01',
                 'pride_sign_01', 'prop_binoc_01', 'prop_binoc_01', 'prop_tennis_bag_01', 'prop_curl_bar_01',
                 'prop_curl_bar_01', 'w_am_jerrycan', 'w_am_jerrycan', 'w_am_jerrycan', 'prop_sign_road_01a',
                 'prop_sign_road_02a', 'prop_sign_road_03d', 'prop_sign_road_04a', 'prop_sign_road_04w',
                 'prop_sign_road_05a', 'prop_sign_road_05t', 'prop_sign_freewayentrance',
                 'prop_snow_sign_road_01a', 'prop_roadcone02b', 'prop_food_bs_tray_03', 'prop_food_bs_tray_02',
                 'prop_food_cb_tray_02', 'prop_food_tray_02', 'prop_food_tray_03', 'prop_food_bs_tray_02',
                 'prop_food_cb_tray_02', 'prop_food_tray_02', 'prop_food_tray_02', 'prop_food_bs_tray_02',
                 'prop_food_bs_tray_02', 'prop_food_bs_tray_03', 'prop_food_cb_tray_02', 'prop_food_tray_02',
                 'prop_food_tray_02', 'prop_pizza_box_02', 'prop_food_bs_bag_01', 'prop_food_cb_bag_01',
                 'prop_food_bag1', 'prop_cs_spray_can', 'prop_cs_spray_can', 'prop_cs_spray_can',
                 'prop_cs_spray_can', 'prop_cs_spray_can', 'prop_cs_spray_can', 'h4_prop_h4_caviar_tin_01a',
                 'prop_cs_plate_01', 'prop_v_cam_01', 'p_ing_microphonel_01', 'prop_v_bmike_01',
                 'sf_prop_sf_mic_01a', 'sf_prop_sf_mic_01a', 'sf_prop_sf_mic_01a', 'sf_prop_sf_mic_01a',
                 'sf_prop_sf_mic_01a', 'v_ilev_fos_mic', 'v_ilev_fos_mic', 'sf_prop_sf_mic_01a',
                 'sf_prop_sf_mic_01a', 'sf_prop_sf_mic_01a', 'prop_leaf_blower_01', 'prop_fish_slice_01',
                 'prop_veg_crop_03_pump', 'prop_veg_crop_03_pump', 'reh_prop_reh_lantern_pk_01a',
                 'reh_prop_reh_lantern_pk_01b', 'reh_prop_reh_lantern_pk_01c', 'prop_cs_mop_s', 'prop_cs_mop_s',
                 'prop_tool_rake', 'prop_tool_rake', 'prop_tool_rake', 'prop_tool_rake', 'prop_tool_broom',
                 'prop_tool_broom', 'prop_tool_broom', 'prop_tool_broom', 'vw_prop_vw_tray_01a',
                 'prop_toilet_roll_01', 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz',
                 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz',
                 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz',
                 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz',
                 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz',
                 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz',
                 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz',
                 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz',
                 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz',
                 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz',
                 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz',
                 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz', 'v_res_tre_remote', 'p_armchair_01_s',
                 'ba_prop_battle_club_chair_03', 'ba_prop_battle_club_chair_03', 'ba_prop_battle_club_chair_03',
                 'ba_prop_battle_club_chair_03', 'prop_tool_shovel', 'prop_bongos_01',
                 'xm_prop_x17_bag_med_01a', 'bkr_prop_duffel_bag_01a', 'vw_prop_casino_shopping_bag_01a',
                 'prop_shopping_bags02', 'prop_cs_shopping_bag', 'prop_franklin_dl', 'prop_fib_badge',
                 'prop_michael_sec_id', 'prop_trev_sec_id', 'p_ld_id_card_002', 'prop_cs_r_business_card',
                 'prop_michael_sec_id', 'prop_cop_badge', 'bkr_prop_fakeid_singledriverl',
                 'bkr_prop_fakeid_openpassport', 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz',
                 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz',
                 'prop_phone_taymckenzienz', 'prop_wheel_tyre', 'prop_golf_wood_01', 'v_ret_gc_cashreg',
                 'prop_weed_block_01', 'bkr_prop_weed_bigbag_01a', 'bkr_prop_weed_01_small_01c',
                 'bkr_prop_weed_01_small_01b', 'bkr_prop_weed_lrg_01b', 'bkr_prop_weed_bucket_open_01a',
                 'prop_skid_chair_02', 'prop_skid_chair_02', 'prop_skid_chair_02', 'prop_single_rose',
                 'prop_single_rose', 'v_ret_ml_beerben1', 'v_ret_ml_beerbla1', 'v_ret_ml_beerjak1',
                 'v_ret_ml_beerlog1', 'v_ret_ml_beerpis1', 'prop_beer_box_01', 'prop_bin_08open',
                 'prop_cs_bin_01', 'prop_cs_bin_03', 'prop_bin_08a', 'prop_bin_07d', 'prop_parking_wand_01',
                 'prop_parking_wand_01', 'prop_phone_taymckenzienz', 'prop_ld_flow_bottle',
                 'prop_surf_board_01', 'xs_prop_arena_screen_tv_01', 'prop_beach_ring_01',
                 'bkr_prop_biker_case_shut', 'prop_cash_case_01', 'prop_cash_case_02',
                 'ch_prop_ch_security_case_01a', 'prop_suitcase_01c', 'prop_suitcase_03', 'prop_megaphone_01',
                 'prop_megaphone_01', 'prop_megaphone_01', 'bzzz_event_easter_basket_b',
                 'bzzz_event_easter_bunny_a', 'prop_bskball_01', 'prop_bskball_01', 'prop_bskball_01',
                 'prop_bskball_01', 'bzzz_prop_torch_fire001', 'bzzz_prop_torch_fire001', 'prop_beer_am',
                 'apple_1', 'xm3_prop_xm3_pineapple_01a', 'xm3_prop_xm3_present_01a', 'xm3_prop_xm3_papers_01a',
                 'taymckenzienz_skateboard02', 'prop_cs_sol_glasses', 'taymckenzienz_skateboard01',
                 'taymckenzienz_skateboard01', 'prop_cs_sol_glasses', 'taymckenzienz_skateboard02',
                 'taymckenzienz_skateboard02', 'w_pi_revolver_b', 'prop_riot_shield', 'prop_ballistic_shield',
                 'prop_fib_coffee',
            },
            ['esx_basicneeds'] = {
                 'prop_cs_burger_01', 'prop_choc_ego', 'ng_proc_food_ornge1a', 'v_ret_ml_chips4',
                 'prop_sandwich_01', 'prop_ld_flow_bottle', 'prop_ecola_can', 'prop_ld_can_01',
                 'prop_fib_coffee', 'prop_amb_beer_bottle', 'prop_wine_bot_01', 'prop_vodka_bottle',
                 'prop_cs_whiskey_bottle', 'prop_tequila_bottle', 'prop_cs_milk_01', 'prop_rum_bottle',
                 'prop_bottle_cognac', 'prop_wine_white', 'prop_cs_hotdog_01', 'prop_taco_01', 'prop_donut_01',
                 'prop_donut_02', 'prop_food_bs_chips', 'p_amb_coffeecup_01',
            },
            ['lb-phone'] = {
                 'lb_phone_prop',
            },
            ['ox_inventory'] = {
                 'w_am_baseball', 'w_am_brfcase', 'w_am_case', 'w_am_digiscanner', 'w_am_digiscanner_reh',
                 'w_am_fire_exting', 'w_am_flare', 'w_am_jerrycan', 'w_am_jerrycan_sf', 'w_am_papers_xm3',
                 'w_ar_advancedrifle', 'w_ar_advancedrifle_luxe', 'w_ar_advancedrifle_luxe_mag1',
                 'w_ar_advancedrifle_luxe_mag2', 'w_ar_advancedrifle_mag1', 'w_ar_advancedrifle_mag2',
                 'w_ar_assaultrifle', 'w_ar_assaultrifle_boxmag', 'w_ar_assaultrifle_boxmag_luxe',
                 'w_ar_assaultrifle_luxe', 'w_ar_assaultrifle_luxe_mag1', 'w_ar_assaultrifle_luxe_mag2',
                 'w_ar_assaultrifle_mag1', 'w_ar_assaultrifle_mag2', 'w_ar_assaultrifle_smg',
                 'w_ar_assaultrifle_smg_mag1', 'w_ar_assaultrifle_smg_mag2', 'w_ar_assaultriflemk2',
                 'w_ar_assaultriflemk2_mag_ap', 'w_ar_assaultriflemk2_mag_fmj', 'w_ar_assaultriflemk2_mag_inc',
                 'w_ar_assaultriflemk2_mag_tr', 'w_ar_assaultriflemk2_mag1', 'w_ar_assaultriflemk2_mag2',
                 'w_ar_bp_mk2_barrel1', 'w_ar_bp_mk2_barrel2', 'w_ar_bullpuprifle', 'w_ar_bullpuprifle_luxe',
                 'w_ar_bullpuprifle_luxe_mag1', 'w_ar_bullpuprifle_luxe_mag2', 'w_ar_bullpuprifle_mag1',
                 'w_ar_bullpuprifle_mag2', 'w_ar_bullpuprifleh4', 'w_ar_bullpuprifleh4_mag1',
                 'w_ar_bullpuprifleh4_mag2', 'w_ar_bullpuprifleh4_sight', 'w_ar_bullpupriflemk2',
                 'w_ar_bullpupriflemk2_camo_ind1', 'w_ar_bullpupriflemk2_camo1', 'w_ar_bullpupriflemk2_camo10',
                 'w_ar_bullpupriflemk2_camo2', 'w_ar_bullpupriflemk2_camo3', 'w_ar_bullpupriflemk2_camo4',
                 'w_ar_bullpupriflemk2_camo5', 'w_ar_bullpupriflemk2_camo6', 'w_ar_bullpupriflemk2_camo7',
                 'w_ar_bullpupriflemk2_camo8', 'w_ar_bullpupriflemk2_camo9', 'w_ar_bullpupriflemk2_mag_ap',
                 'w_ar_bullpupriflemk2_mag_fmj', 'w_ar_bullpupriflemk2_mag_inc', 'w_ar_bullpupriflemk2_mag_tr',
                 'w_ar_bullpupriflemk2_mag1', 'w_ar_bullpupriflemk2_mag2', 'w_ar_carbinerifle',
                 'w_ar_carbinerifle_boxmag', 'w_ar_carbinerifle_boxmag_luxe', 'w_ar_carbinerifle_luxe',
                 'w_ar_carbinerifle_luxe_mag1', 'w_ar_carbinerifle_luxe_mag2', 'w_ar_carbinerifle_mag1',
                 'w_ar_carbinerifle_mag2', 'w_ar_carbinerifle_reh', 'w_ar_carbineriflemk2',
                 'w_ar_carbineriflemk2_camo_ind1', 'w_ar_carbineriflemk2_camo1', 'w_ar_carbineriflemk2_camo10',
                 'w_ar_carbineriflemk2_camo2', 'w_ar_carbineriflemk2_camo3', 'w_ar_carbineriflemk2_camo4',
                 'w_ar_carbineriflemk2_camo5', 'w_ar_carbineriflemk2_camo6', 'w_ar_carbineriflemk2_camo7',
                 'w_ar_carbineriflemk2_camo8', 'w_ar_carbineriflemk2_camo9', 'w_ar_carbineriflemk2_mag_ap',
                 'w_ar_carbineriflemk2_mag_fmj', 'w_ar_carbineriflemk2_mag_inc', 'w_ar_carbineriflemk2_mag_tr',
                 'w_ar_carbineriflemk2_mag1', 'w_ar_carbineriflemk2_mag2', 'w_ar_heavyrifleh',
                 'w_ar_heavyrifleh_sight', 'w_ar_musket', 'w_ar_railgun', 'w_ar_railgun_mag1',
                 'w_ar_railgun_xm3', 'w_ar_sc_barrel_1', 'w_ar_sc_barrel_2', 'w_ar_specialcarbine',
                 'w_ar_specialcarbine_boxmag', 'w_ar_specialcarbine_boxmag_luxe', 'w_ar_specialcarbine_luxe',
                 'w_ar_specialcarbine_luxe_mag1', 'w_ar_specialcarbine_luxe_mag2', 'w_ar_specialcarbine_mag1',
                 'w_ar_specialcarbine_mag2', 'w_ar_specialcarbinemk2', 'w_ar_specialcarbinemk2_camo_ind',
                 'w_ar_specialcarbinemk2_camo1', 'w_ar_specialcarbinemk2_camo10',
                 'w_ar_specialcarbinemk2_camo2', 'w_ar_specialcarbinemk2_camo3', 'w_ar_specialcarbinemk2_camo4',
                 'w_ar_specialcarbinemk2_camo5', 'w_ar_specialcarbinemk2_camo6', 'w_ar_specialcarbinemk2_camo7',
                 'w_ar_specialcarbinemk2_camo8', 'w_ar_specialcarbinemk2_camo9',
                 'w_ar_specialcarbinemk2_mag_ap', 'w_ar_specialcarbinemk2_mag_fmj',
                 'w_ar_specialcarbinemk2_mag_inc', 'w_ar_specialcarbinemk2_mag_tr',
                 'w_ar_specialcarbinemk2_mag1', 'w_ar_specialcarbinemk2_mag2', 'w_ar_srifle',
                 'w_arena_airmissile_01a', 'w_at_afgrip_2', 'w_at_ar_afgrip', 'w_at_ar_afgrip_luxe',
                 'w_at_ar_barrel_1', 'w_at_ar_barrel_2', 'w_at_ar_flsh', 'w_at_ar_flsh_luxe',
                 'w_at_ar_flsh_pdluxe', 'w_at_ar_flsh_reh', 'w_at_ar_supp', 'w_at_ar_supp_02',
                 'w_at_ar_supp_luxe', 'w_at_ar_supp_luxe_02', 'w_at_armk2_camo_ind1', 'w_at_armk2_camo1',
                 'w_at_armk2_camo10', 'w_at_armk2_camo2', 'w_at_armk2_camo3', 'w_at_armk2_camo4',
                 'w_at_armk2_camo5', 'w_at_armk2_camo6', 'w_at_armk2_camo7', 'w_at_armk2_camo8',
                 'w_at_armk2_camo9', 'w_at_cr_barrel_1', 'w_at_cr_barrel_2', 'w_at_heavysnipermk2_camo_ind1',
                 'w_at_heavysnipermk2_camo1', 'w_at_heavysnipermk2_camo10', 'w_at_heavysnipermk2_camo2',
                 'w_at_heavysnipermk2_camo3', 'w_at_heavysnipermk2_camo4', 'w_at_heavysnipermk2_camo5',
                 'w_at_heavysnipermk2_camo6', 'w_at_heavysnipermk2_camo7', 'w_at_heavysnipermk2_camo8',
                 'w_at_heavysnipermk2_camo9', 'w_at_hrh_camo1', 'w_at_mg_barrel_1', 'w_at_mg_barrel_2',
                 'w_at_muzzle_1', 'w_at_muzzle_2', 'w_at_muzzle_3', 'w_at_muzzle_4', 'w_at_muzzle_5',
                 'w_at_muzzle_6', 'w_at_muzzle_7', 'w_at_muzzle_8', 'w_at_muzzle_8_xm17', 'w_at_muzzle_9',
                 'w_at_pi_comp_1', 'w_at_pi_comp_2', 'w_at_pi_comp_3', 'w_at_pi_flsh', 'w_at_pi_flsh_2',
                 'w_at_pi_flsh_luxe', 'w_at_pi_flsh_pdluxe', 'w_at_pi_rail_1', 'w_at_pi_rail_2',
                 'w_at_pi_snsmk2_flsh_1', 'w_at_pi_supp', 'w_at_pi_supp_2', 'w_at_pi_supp_luxe',
                 'w_at_pi_supp_luxe_2', 'w_at_railcover_01', 'w_at_sb_barrel_1', 'w_at_sb_barrel_2',
                 'w_at_scope_large', 'w_at_scope_large_luxe', 'w_at_scope_macro', 'w_at_scope_macro_02_luxe',
                 'w_at_scope_macro_2', 'w_at_scope_macro_2_mk2', 'w_at_scope_macro_luxe', 'w_at_scope_max',
                 'w_at_scope_max_luxe', 'w_at_scope_medium', 'w_at_scope_medium_2', 'w_at_scope_medium_luxe',
                 'w_at_scope_nv', 'w_at_scope_small', 'w_at_scope_small_02a_luxe', 'w_at_scope_small_2',
                 'w_at_scope_small_luxe', 'w_at_scope_small_mk2', 'w_at_sights_1', 'w_at_sights_smg',
                 'w_at_smgmk2_camo_ind1', 'w_at_smgmk2_camo1', 'w_at_smgmk2_camo10', 'w_at_smgmk2_camo2',
                 'w_at_smgmk2_camo3', 'w_at_smgmk2_camo4', 'w_at_smgmk2_camo5', 'w_at_smgmk2_camo6',
                 'w_at_smgmk2_camo7', 'w_at_smgmk2_camo8', 'w_at_smgmk2_camo9', 'w_at_sr_barrel_1',
                 'w_at_sr_barrel_2', 'w_at_sr_supp', 'w_at_sr_supp_2', 'w_at_sr_supp_luxe', 'w_at_sr_supp3',
                 'w_battle_airmissile_01', 'w_ch_jerrycan', 'w_ex_apmine', 'w_ex_arena_landmine_01b',
                 'w_ex_birdshat', 'w_ex_grenadefrag', 'w_ex_grenadesmoke', 'w_ex_molotov', 'w_ex_pe',
                 'w_ex_pipebomb', 'w_ex_snowball', 'w_ex_vehiclegrenade', 'w_ex_vehiclemine',
                 'w_ex_vehiclemissile_1', 'w_ex_vehiclemissile_2', 'w_ex_vehiclemissile_3',
                 'w_ex_vehiclemissile_4', 'w_ex_vehiclemortar', 'w_lr_40mm', 'w_lr_compactgl',
                 'w_lr_compactgl_mag1', 'w_lr_compactml', 'w_lr_compactml_mag1', 'w_lr_firework',
                 'w_lr_firework_rocket', 'w_lr_grenadelauncher', 'w_lr_homing', 'w_lr_homing_rocket',
                 'w_lr_ml_40mm', 'w_lr_rpg', 'w_lr_rpg_rocket', 'w_me_bat', 'w_me_bat_xm3', 'w_me_bat_xm3_01',
                 'w_me_bat_xm3_02', 'w_me_bat_xm3_03', 'w_me_bat_xm3_04', 'w_me_bat_xm3_05', 'w_me_bat_xm3_06',
                 'w_me_bat_xm3_07', 'w_me_bat_xm3_08', 'w_me_bat_xm3_09', 'w_me_battleaxe', 'w_me_bottle',
                 'w_me_candy_xm3', 'w_me_crowbar', 'w_me_dagger', 'w_me_flashlight', 'w_me_flashlight_flash',
                 'w_me_gclub', 'w_me_hammer', 'w_me_hatchet', 'w_me_knife_01', 'w_me_knife_xm3',
                 'w_me_knife_xm3_01', 'w_me_knife_xm3_02', 'w_me_knife_xm3_03', 'w_me_knife_xm3_04',
                 'w_me_knife_xm3_05', 'w_me_knife_xm3_06', 'w_me_knife_xm3_07', 'w_me_knife_xm3_08',
                 'w_me_knife_xm3_09', 'w_me_knuckle', 'w_me_knuckle_02', 'w_me_knuckle_bg', 'w_me_knuckle_dlr',
                 'w_me_knuckle_dmd', 'w_me_knuckle_ht', 'w_me_knuckle_lv', 'w_me_knuckle_pc',
                 'w_me_knuckle_slg', 'w_me_knuckle_vg', 'w_me_machette_lr', 'w_me_nightstick', 'w_me_poolcue',
                 'w_me_stonehatchet', 'w_me_switchblade', 'w_me_switchblade_b', 'w_me_switchblade_g',
                 'w_me_wrench', 'w_mg_combatmg', 'w_mg_combatmg_luxe', 'w_mg_combatmg_luxe_mag1',
                 'w_mg_combatmg_luxe_mag2', 'w_mg_combatmg_mag1', 'w_mg_combatmg_mag2', 'w_mg_combatmgmk2',
                 'w_mg_combatmgmk2_camo_ind1', 'w_mg_combatmgmk2_camo1', 'w_mg_combatmgmk2_camo10',
                 'w_mg_combatmgmk2_camo2', 'w_mg_combatmgmk2_camo3', 'w_mg_combatmgmk2_camo4',
                 'w_mg_combatmgmk2_camo5', 'w_mg_combatmgmk2_camo6', 'w_mg_combatmgmk2_camo7',
                 'w_mg_combatmgmk2_camo8', 'w_mg_combatmgmk2_camo9', 'w_mg_combatmgmk2_mag_ap',
                 'w_mg_combatmgmk2_mag_fmj', 'w_mg_combatmgmk2_mag_inc', 'w_mg_combatmgmk2_mag_tr',
                 'w_mg_combatmgmk2_mag1', 'w_mg_combatmgmk2_mag2', 'w_mg_mg', 'w_mg_mg_luxe',
                 'w_mg_mg_luxe_mag1', 'w_mg_mg_luxe_mag2', 'w_mg_mg_mag1', 'w_mg_mg_mag2', 'w_mg_minigun',
                 'w_mg_sminigun', 'w_pi_appistol', 'w_pi_appistol_luxe', 'w_pi_appistol_mag1',
                 'w_pi_appistol_mag1_luxe', 'w_pi_appistol_mag2', 'w_pi_appistol_mag2_luxe',
                 'w_pi_appistol_sts', 'w_pi_ceramic_mag1', 'w_pi_ceramic_pistol', 'w_pi_ceramic_supp',
                 'w_pi_combatpistol', 'w_pi_combatpistol_luxe', 'w_pi_combatpistol_luxe_mag1',
                 'w_pi_combatpistol_luxe_mag2', 'w_pi_combatpistol_mag1', 'w_pi_combatpistol_mag2',
                 'w_pi_flaregun', 'w_pi_flaregun_mag1', 'w_pi_flaregun_shell', 'w_pi_heavypistol',
                 'w_pi_heavypistol_luxe', 'w_pi_heavypistol_luxe_mag1', 'w_pi_heavypistol_luxe_mag2',
                 'w_pi_heavypistol_mag1', 'w_pi_heavypistol_mag2', 'w_pi_pistol', 'w_pi_pistol_luxe',
                 'w_pi_pistol_luxe_mag1', 'w_pi_pistol_luxe_mag2', 'w_pi_pistol_mag1', 'w_pi_pistol_mag2',
                 'w_pi_pistol_xm3', 'w_pi_pistol_xm3_mag1', 'w_pi_pistol_xm3_supp', 'w_pi_pistol50',
                 'w_pi_pistol50_luxe', 'w_pi_pistol50_mag1', 'w_pi_pistol50_mag1_luxe', 'w_pi_pistol50_mag2',
                 'w_pi_pistol50_mag2_luxe', 'w_pi_pistolmk2', 'w_pi_pistolmk2_camo_ind1',
                 'w_pi_pistolmk2_camo_sg', 'w_pi_pistolmk2_camo_sl_ind1', 'w_pi_pistolmk2_camo_sl_sg',
                 'w_pi_pistolmk2_camo1', 'w_pi_pistolmk2_camo10', 'w_pi_pistolmk2_camo2',
                 'w_pi_pistolmk2_camo3', 'w_pi_pistolmk2_camo4', 'w_pi_pistolmk2_camo5', 'w_pi_pistolmk2_camo6',
                 'w_pi_pistolmk2_camo7', 'w_pi_pistolmk2_camo8', 'w_pi_pistolmk2_camo9',
                 'w_pi_pistolmk2_mag_fmj', 'w_pi_pistolmk2_mag_hp', 'w_pi_pistolmk2_mag_inc',
                 'w_pi_pistolmk2_mag_tr', 'w_pi_pistolmk2_mag1', 'w_pi_pistolmk2_mag2',
                 'w_pi_pistolmk2_slide_camo1', 'w_pi_pistolmk2_slide_camo10', 'w_pi_pistolmk2_slide_camo2',
                 'w_pi_pistolmk2_slide_camo3', 'w_pi_pistolmk2_slide_camo4', 'w_pi_pistolmk2_slide_camo5',
                 'w_pi_pistolmk2_slide_camo6', 'w_pi_pistolmk2_slide_camo7', 'w_pi_pistolmk2_slide_camo8',
                 'w_pi_pistolmk2_slide_camo9', 'w_pi_raygun', 'w_pi_raygun_ev', 'w_pi_revolver',
                 'w_pi_revolver_b', 'w_pi_revolver_g', 'w_pi_revolver_mag1', 'w_pi_revolvermk2',
                 'w_pi_revolvermk2_camo_ind', 'w_pi_revolvermk2_camo1', 'w_pi_revolvermk2_camo10',
                 'w_pi_revolvermk2_camo2', 'w_pi_revolvermk2_camo3', 'w_pi_revolvermk2_camo4',
                 'w_pi_revolvermk2_camo5', 'w_pi_revolvermk2_camo6', 'w_pi_revolvermk2_camo7',
                 'w_pi_revolvermk2_camo8', 'w_pi_revolvermk2_camo9', 'w_pi_revolvermk2_mag1',
                 'w_pi_revolvermk2_mag2', 'w_pi_revolvermk2_mag3', 'w_pi_revolvermk2_mag4',
                 'w_pi_revolvermk2_mag5', 'w_pi_singleshot', 'w_pi_singleshot_shell', 'w_pi_singleshoth4',
                 'w_pi_singleshoth4_shell', 'w_pi_sns_pistol', 'w_pi_sns_pistol_luxe',
                 'w_pi_sns_pistol_luxe_mag1', 'w_pi_sns_pistol_luxe_mag2', 'w_pi_sns_pistol_mag1',
                 'w_pi_sns_pistol_mag2', 'w_pi_sns_pistolmk2', 'w_pi_sns_pistolmk2_camo_ind1',
                 'w_pi_sns_pistolmk2_camo1', 'w_pi_sns_pistolmk2_camo10', 'w_pi_sns_pistolmk2_camo2',
                 'w_pi_sns_pistolmk2_camo3', 'w_pi_sns_pistolmk2_camo4', 'w_pi_sns_pistolmk2_camo5',
                 'w_pi_sns_pistolmk2_camo6', 'w_pi_sns_pistolmk2_camo7', 'w_pi_sns_pistolmk2_camo8',
                 'w_pi_sns_pistolmk2_camo9', 'w_pi_sns_pistolmk2_mag_fmj', 'w_pi_sns_pistolmk2_mag_hp',
                 'w_pi_sns_pistolmk2_mag_inc', 'w_pi_sns_pistolmk2_mag_tr', 'w_pi_sns_pistolmk2_mag1',
                 'w_pi_sns_pistolmk2_mag2', 'w_pi_sns_pistolmk2_sl_camo_ind1', 'w_pi_sns_pistolmk2_sl_camo1',
                 'w_pi_sns_pistolmk2_sl_camo10', 'w_pi_sns_pistolmk2_sl_camo2', 'w_pi_sns_pistolmk2_sl_camo3',
                 'w_pi_sns_pistolmk2_sl_camo4', 'w_pi_sns_pistolmk2_sl_camo5', 'w_pi_sns_pistolmk2_sl_camo6',
                 'w_pi_sns_pistolmk2_sl_camo7', 'w_pi_sns_pistolmk2_sl_camo8', 'w_pi_sns_pistolmk2_sl_camo9',
                 'w_pi_stungun', 'w_pi_vintage_pistol', 'w_pi_vintage_pistol_mag1', 'w_pi_vintage_pistol_mag2',
                 'w_pi_wep1_gun', 'w_pi_wep1_mag1', 'w_pi_wep2_gun', 'w_pi_wep2_gun_mag1', 'w_sb_assaultsmg',
                 'w_sb_assaultsmg_luxe', 'w_sb_assaultsmg_luxe_mag1', 'w_sb_assaultsmg_luxe_mag2',
                 'w_sb_assaultsmg_mag1', 'w_sb_assaultsmg_mag2', 'w_sb_compactsmg', 'w_sb_compactsmg_boxmag',
                 'w_sb_compactsmg_mag1', 'w_sb_compactsmg_mag2', 'w_sb_gusenberg', 'w_sb_gusenberg_mag1',
                 'w_sb_gusenberg_mag2', 'w_sb_microsmg', 'w_sb_microsmg_las', 'w_sb_microsmg_luxe',
                 'w_sb_microsmg_mag1', 'w_sb_microsmg_mag1_luxe', 'w_sb_microsmg_mag2',
                 'w_sb_microsmg_mag2_luxe', 'w_sb_microsmg_xm3', 'w_sb_minismg', 'w_sb_minismg_mag1',
                 'w_sb_minismg_mag2', 'w_sb_pdw', 'w_sb_pdw_boxmag', 'w_sb_pdw_mag1', 'w_sb_pdw_mag2',
                 'w_sb_smg', 'w_sb_smg_boxmag', 'w_sb_smg_boxmag_luxe', 'w_sb_smg_luxe', 'w_sb_smg_luxe_mag1',
                 'w_sb_smg_luxe_mag2', 'w_sb_smg_mag1', 'w_sb_smg_mag2', 'w_sb_smgmk2', 'w_sb_smgmk2_mag_fmj',
                 'w_sb_smgmk2_mag_hp', 'w_sb_smgmk2_mag_inc', 'w_sb_smgmk2_mag_tr', 'w_sb_smgmk2_mag1',
                 'w_sb_smgmk2_mag2', 'w_sg_assaultshotgun', 'w_sg_assaultshotgun_mag1',
                 'w_sg_assaultshotgun_mag2', 'w_sg_bullpupshotgun', 'w_sg_doublebarrel',
                 'w_sg_doublebarrel_mag1', 'w_sg_heavyshotgun', 'w_sg_heavyshotgun_boxmag',
                 'w_sg_heavyshotgun_mag1', 'w_sg_heavyshotgun_mag2', 'w_sg_pumpshotgun', 'w_sg_pumpshotgun_chs',
                 'w_sg_pumpshotgun_luxe', 'w_sg_pumpshotgun_xm3', 'w_sg_pumpshotgunh4',
                 'w_sg_pumpshotgunh4_mag1', 'w_sg_pumpshotgunmk2', 'w_sg_pumpshotgunmk2_camo_ind1',
                 'w_sg_pumpshotgunmk2_camo1', 'w_sg_pumpshotgunmk2_camo10', 'w_sg_pumpshotgunmk2_camo2',
                 'w_sg_pumpshotgunmk2_camo3', 'w_sg_pumpshotgunmk2_camo4', 'w_sg_pumpshotgunmk2_camo5',
                 'w_sg_pumpshotgunmk2_camo6', 'w_sg_pumpshotgunmk2_camo7', 'w_sg_pumpshotgunmk2_camo8',
                 'w_sg_pumpshotgunmk2_camo9', 'w_sg_pumpshotgunmk2_mag_ap', 'w_sg_pumpshotgunmk2_mag_exp',
                 'w_sg_pumpshotgunmk2_mag_hp', 'w_sg_pumpshotgunmk2_mag_inc', 'w_sg_pumpshotgunmk2_mag1',
                 'w_sg_sawnoff', 'w_sg_sawnoff_luxe', 'w_sg_sweeper', 'w_sg_sweeper_mag1',
                 'w_smug_airmissile_01b', 'w_smug_airmissile_02', 'w_smug_bomb_01', 'w_smug_bomb_02',
                 'w_smug_bomb_03', 'w_smug_bomb_04', 'w_sr_heavysniper', 'w_sr_heavysniper_mag1',
                 'w_sr_heavysnipermk2', 'w_sr_heavysnipermk2_mag_ap', 'w_sr_heavysnipermk2_mag_ap2',
                 'w_sr_heavysnipermk2_mag_fmj', 'w_sr_heavysnipermk2_mag_inc', 'w_sr_heavysnipermk2_mag1',
                 'w_sr_heavysnipermk2_mag2', 'w_sr_marksmanrifle', 'w_sr_marksmanrifle_luxe',
                 'w_sr_marksmanrifle_luxe_mag1', 'w_sr_marksmanrifle_luxe_mag2', 'w_sr_marksmanrifle_mag1',
                 'w_sr_marksmanrifle_mag2', 'w_sr_marksmanriflemk2', 'w_sr_marksmanriflemk2_camo_ind',
                 'w_sr_marksmanriflemk2_camo1', 'w_sr_marksmanriflemk2_camo10', 'w_sr_marksmanriflemk2_camo2',
                 'w_sr_marksmanriflemk2_camo3', 'w_sr_marksmanriflemk2_camo4', 'w_sr_marksmanriflemk2_camo5',
                 'w_sr_marksmanriflemk2_camo6', 'w_sr_marksmanriflemk2_camo7', 'w_sr_marksmanriflemk2_camo8',
                 'w_sr_marksmanriflemk2_camo9', 'w_sr_marksmanriflemk2_mag_ap', 'w_sr_marksmanriflemk2_mag_fmj',
                 'w_sr_marksmanriflemk2_mag_inc', 'w_sr_marksmanriflemk2_mag_tr', 'w_sr_marksmanriflemk2_mag1',
                 'w_sr_marksmanriflemk2_mag2', 'w_sr_mr_mk2_barrel_1', 'w_sr_mr_mk2_barrel_2',
                 'w_sr_precisionrifle_reh', 'w_sr_sniperrifle', 'w_sr_sniperrifle_luxe',
                 'w_sr_sniperrifle_mag1', 'w_sr_sniperrifle_mag1_luxe', 'w_sr_w_sr_precisionrifle_reh_mag1',
            },
            ['rcore_beerpong'] = {
                 'prop_cs_paper_cup', 'prop_plastic_cup_02', 'prop_ping_pong', 'prop_amb_beer_bottle',
            },
            ['rcore_casino'] = {
                 'vw_des_vine_casino_doors_01', 'vw_des_vine_casino_doors_02', 'vw_des_vine_casino_doors_03',
                 'vw_des_vine_casino_doors_04', 'vw_des_vine_casino_doors_05', 'vw_des_vine_casino_doors_end',
                 'vw_prop_animscreen_temp_01', 'vw_prop_art_football_01a', 'vw_prop_art_mic_01a',
                 'vw_prop_art_pug_01a', 'vw_prop_art_pug_01b', 'vw_prop_art_pug_02a', 'vw_prop_art_pug_02b',
                 'vw_prop_art_pug_03a', 'vw_prop_art_pug_03b', 'vw_prop_art_resin_balls_01a',
                 'vw_prop_art_resin_guns_01a', 'vw_prop_art_wall_segment_01a', 'vw_prop_art_wall_segment_02a',
                 'vw_prop_art_wall_segment_02b', 'vw_prop_art_wall_segment_03a', 'vw_prop_art_wings_01a',
                 'vw_prop_art_wings_01b', 'vw_prop_book_stack_01a', 'vw_prop_book_stack_01b',
                 'vw_prop_book_stack_01c', 'vw_prop_book_stack_02a', 'vw_prop_book_stack_02b',
                 'vw_prop_book_stack_02c', 'vw_prop_book_stack_03a', 'vw_prop_book_stack_03b',
                 'vw_prop_book_stack_03c', 'vw_prop_casino_3cardpoker_01', 'vw_prop_casino_3cardpoker_01b',
                 'vw_prop_casino_art_absman_01a', 'vw_prop_casino_art_basketball_01a',
                 'vw_prop_casino_art_basketball_02a', 'vw_prop_casino_art_bird_01a',
                 'vw_prop_casino_art_bottle_01a', 'vw_prop_casino_art_bowling_01a',
                 'vw_prop_casino_art_bowling_01b', 'vw_prop_casino_art_bowling_02a',
                 'vw_prop_casino_art_car_01a', 'vw_prop_casino_art_car_02a', 'vw_prop_casino_art_car_03a',
                 'vw_prop_casino_art_car_04a', 'vw_prop_casino_art_car_05a', 'vw_prop_casino_art_car_06a',
                 'vw_prop_casino_art_car_07a', 'vw_prop_casino_art_car_08a', 'vw_prop_casino_art_car_09a',
                 'vw_prop_casino_art_car_10a', 'vw_prop_casino_art_car_11a', 'vw_prop_casino_art_car_12a',
                 'vw_prop_casino_art_cherries_01a', 'vw_prop_casino_art_concrete_01a',
                 'vw_prop_casino_art_concrete_02a', 'vw_prop_casino_art_console_01a',
                 'vw_prop_casino_art_console_02a', 'vw_prop_casino_art_deer_01a', 'vw_prop_casino_art_dog_01a',
                 'vw_prop_casino_art_egg_01a', 'vw_prop_casino_art_ego_01a', 'vw_prop_casino_art_figurines_01a',
                 'vw_prop_casino_art_figurines_02a', 'vw_prop_casino_art_grenade_01a',
                 'vw_prop_casino_art_grenade_01b', 'vw_prop_casino_art_grenade_01c',
                 'vw_prop_casino_art_grenade_01d', 'vw_prop_casino_art_guitar_01a',
                 'vw_prop_casino_art_gun_01a', 'vw_prop_casino_art_gun_02a', 'vw_prop_casino_art_head_01a',
                 'vw_prop_casino_art_head_01b', 'vw_prop_casino_art_head_01c', 'vw_prop_casino_art_head_01d',
                 'vw_prop_casino_art_horse_01a', 'vw_prop_casino_art_horse_01b', 'vw_prop_casino_art_horse_01c',
                 'vw_prop_casino_art_lampf_01a', 'vw_prop_casino_art_lampm_01a',
                 'vw_prop_casino_art_lollipop_01a', 'vw_prop_casino_art_miniature_05a',
                 'vw_prop_casino_art_miniature_05b', 'vw_prop_casino_art_miniature_05c',
                 'vw_prop_casino_art_miniature_09a', 'vw_prop_casino_art_miniature_09b',
                 'vw_prop_casino_art_miniature_09c', 'vw_prop_casino_art_mod_01a', 'vw_prop_casino_art_mod_02a',
                 'vw_prop_casino_art_mod_03a', 'vw_prop_casino_art_mod_03a_a', 'vw_prop_casino_art_mod_03a_b',
                 'vw_prop_casino_art_mod_03a_c', 'vw_prop_casino_art_mod_03b', 'vw_prop_casino_art_mod_03b_a',
                 'vw_prop_casino_art_mod_03b_b', 'vw_prop_casino_art_mod_03b_c', 'vw_prop_casino_art_mod_04a',
                 'vw_prop_casino_art_mod_04b', 'vw_prop_casino_art_mod_04c', 'vw_prop_casino_art_mod_05a',
                 'vw_prop_casino_art_mod_06a', 'vw_prop_casino_art_panther_01a',
                 'vw_prop_casino_art_panther_01b', 'vw_prop_casino_art_panther_01c',
                 'vw_prop_casino_art_pill_01a', 'vw_prop_casino_art_pill_01b', 'vw_prop_casino_art_pill_01c',
                 'vw_prop_casino_art_plant_01a', 'vw_prop_casino_art_plant_02a', 'vw_prop_casino_art_plant_03a',
                 'vw_prop_casino_art_plant_04a', 'vw_prop_casino_art_plant_05a', 'vw_prop_casino_art_plant_06a',
                 'vw_prop_casino_art_plant_07a', 'vw_prop_casino_art_plant_08a', 'vw_prop_casino_art_plant_09a',
                 'vw_prop_casino_art_plant_10a', 'vw_prop_casino_art_plant_11a', 'vw_prop_casino_art_plant_12a',
                 'vw_prop_casino_art_rocket_01a', 'vw_prop_casino_art_sculpture_01a',
                 'vw_prop_casino_art_sculpture_02a', 'vw_prop_casino_art_sculpture_02b',
                 'vw_prop_casino_art_sh_01a', 'vw_prop_casino_art_skull_01a', 'vw_prop_casino_art_skull_01b',
                 'vw_prop_casino_art_skull_02a', 'vw_prop_casino_art_skull_02b', 'vw_prop_casino_art_skull_03a',
                 'vw_prop_casino_art_skull_03b', 'vw_prop_casino_art_statue_01a',
                 'vw_prop_casino_art_statue_02a', 'vw_prop_casino_art_statue_04a',
                 'vw_prop_casino_art_vase_01a', 'vw_prop_casino_art_vase_02a', 'vw_prop_casino_art_vase_03a',
                 'vw_prop_casino_art_vase_04a', 'vw_prop_casino_art_vase_05a', 'vw_prop_casino_art_vase_06a',
                 'vw_prop_casino_art_vase_07a', 'vw_prop_casino_art_vase_08a', 'vw_prop_casino_art_vase_09a',
                 'vw_prop_casino_art_vase_10a', 'vw_prop_casino_art_vase_11a', 'vw_prop_casino_art_vase_12a',
                 'vw_prop_casino_art_v_01a', 'vw_prop_casino_art_v_01b', 'vw_prop_casino_blckjack_01',
                 'vw_prop_casino_blckjack_01b', 'vw_prop_casino_calc', 'vw_prop_casino_cards_01',
                 'vw_prop_casino_cards_02', 'vw_prop_casino_cards_single', 'vw_prop_casino_chair_01a',
                 'vw_prop_casino_champset', 'vw_prop_casino_chip_tray_01', 'vw_prop_casino_chip_tray_02',
                 'vw_prop_casino_keypad_01', 'vw_prop_casino_keypad_02', 'vw_prop_casino_magazine_01a',
                 'vw_prop_casino_mediaplayer_play', 'vw_prop_casino_mediaplayer_stop',
                 'vw_prop_casino_phone_01a', 'vw_prop_casino_phone_01b', 'vw_prop_casino_phone_01b_handle',
                 'vw_prop_casino_roulette_01', 'vw_prop_casino_roulette_01b', 'vw_prop_casino_schedule_01a',
                 'vw_prop_casino_shopping_bag_01a', 'vw_prop_casino_slot_01a', 'vw_prop_casino_slot_01a_reels',
                 'vw_prop_casino_slot_01b_reels', 'vw_prop_casino_slot_02a', 'vw_prop_casino_slot_02a_reels',
                 'vw_prop_casino_slot_02b_reels', 'vw_prop_casino_slot_03a', 'vw_prop_casino_slot_03a_reels',
                 'vw_prop_casino_slot_03b_reels', 'vw_prop_casino_slot_04a', 'vw_prop_casino_slot_04a_reels',
                 'vw_prop_casino_slot_04b_reels', 'vw_prop_casino_slot_05a', 'vw_prop_casino_slot_05a_reels',
                 'vw_prop_casino_slot_05b_reels', 'vw_prop_casino_slot_06a', 'vw_prop_casino_slot_06a_reels',
                 'vw_prop_casino_slot_06b_reels', 'vw_prop_casino_slot_07a', 'vw_prop_casino_slot_07a_reels',
                 'vw_prop_casino_slot_07b_reels', 'vw_prop_casino_slot_08a', 'vw_prop_casino_slot_08a_reels',
                 'vw_prop_casino_slot_08b_reels', 'vw_prop_casino_slot_betmax', 'vw_prop_casino_slot_betone',
                 'vw_prop_casino_slot_spin', 'vw_prop_casino_stool_02a', 'vw_prop_casino_till',
                 'vw_prop_casino_track_chair_01', 'vw_prop_casino_water_bottle_01a',
                 'vw_prop_casino_wine_glass_01a', 'vw_prop_casino_wine_glass_01b', 'vw_prop_cas_card_club_02',
                 'vw_prop_cas_card_club_03', 'vw_prop_cas_card_club_04', 'vw_prop_cas_card_club_05',
                 'vw_prop_cas_card_club_06', 'vw_prop_cas_card_club_07', 'vw_prop_cas_card_club_08',
                 'vw_prop_cas_card_club_09', 'vw_prop_cas_card_club_10', 'vw_prop_cas_card_club_ace',
                 'vw_prop_cas_card_club_jack', 'vw_prop_cas_card_club_king', 'vw_prop_cas_card_club_queen',
                 'vw_prop_cas_card_dia_02', 'vw_prop_cas_card_dia_03', 'vw_prop_cas_card_dia_04',
                 'vw_prop_cas_card_dia_05', 'vw_prop_cas_card_dia_06', 'vw_prop_cas_card_dia_07',
                 'vw_prop_cas_card_dia_08', 'vw_prop_cas_card_dia_09', 'vw_prop_cas_card_dia_10',
                 'vw_prop_cas_card_dia_ace', 'vw_prop_cas_card_dia_jack', 'vw_prop_cas_card_dia_king',
                 'vw_prop_cas_card_dia_queen', 'vw_prop_cas_card_hrt_02', 'vw_prop_cas_card_hrt_03',
                 'vw_prop_cas_card_hrt_04', 'vw_prop_cas_card_hrt_05', 'vw_prop_cas_card_hrt_06',
                 'vw_prop_cas_card_hrt_07', 'vw_prop_cas_card_hrt_08', 'vw_prop_cas_card_hrt_09',
                 'vw_prop_cas_card_hrt_10', 'vw_prop_cas_card_hrt_ace', 'vw_prop_cas_card_hrt_jack',
                 'vw_prop_cas_card_hrt_king', 'vw_prop_cas_card_hrt_queen', 'vw_prop_cas_card_spd_02',
                 'vw_prop_cas_card_spd_03', 'vw_prop_cas_card_spd_04', 'vw_prop_cas_card_spd_05',
                 'vw_prop_cas_card_spd_06', 'vw_prop_cas_card_spd_07', 'vw_prop_cas_card_spd_08',
                 'vw_prop_cas_card_spd_09', 'vw_prop_cas_card_spd_10', 'vw_prop_cas_card_spd_ace',
                 'vw_prop_cas_card_spd_jack', 'vw_prop_cas_card_spd_king', 'vw_prop_cas_card_spd_queen',
                 'vw_prop_chip_100dollar_st', 'vw_prop_chip_100dollar_x1', 'vw_prop_chip_10dollar_st',
                 'vw_prop_chip_10dollar_x1', 'vw_prop_chip_10kdollar_st', 'vw_prop_chip_10kdollar_x1',
                 'vw_prop_chip_1kdollar_st', 'vw_prop_chip_1kdollar_x1', 'vw_prop_chip_500dollar_st',
                 'vw_prop_chip_500dollar_x1', 'vw_prop_chip_50dollar_st', 'vw_prop_chip_50dollar_x1',
                 'vw_prop_chip_5kdollar_st', 'vw_prop_chip_5kdollar_x1', 'vw_prop_door_country_club_01a',
                 'vw_prop_flowers_potted_01a', 'vw_prop_flowers_potted_02a', 'vw_prop_flowers_potted_03a',
                 'vw_prop_flowers_vase_01a', 'vw_prop_flowers_vase_02a', 'vw_prop_flowers_vase_03a',
                 'vw_prop_garage_control_panel_01a', 'vw_prop_miniature_yacht_01a',
                 'vw_prop_miniature_yacht_01b', 'vw_prop_miniature_yacht_01c', 'vw_prop_notebook_01a',
                 'vw_prop_plaque_01a', 'vw_prop_plaque_02a', 'vw_prop_plaque_02b', 'vw_prop_plaq_10kdollar_st',
                 'vw_prop_plaq_10kdollar_x1', 'vw_prop_plaq_1kdollar_x1', 'vw_prop_plaq_5kdollar_st',
                 'vw_prop_plaq_5kdollar_x1', 'vw_prop_roulette_ball', 'vw_prop_roulette_marker',
                 'vw_prop_roulette_rake', 'vw_prop_toy_sculpture_01a', 'vw_prop_toy_sculpture_02a',
                 'vw_prop_vw_3card_01a', 'vw_prop_vw_aircon_m_01', 'vw_prop_vw_arcade_01a',
                 'vw_prop_vw_arcade_01_screen', 'vw_prop_vw_arcade_02a', 'vw_prop_vw_arcade_02b',
                 'vw_prop_vw_arcade_02b_screen', 'vw_prop_vw_arcade_02c', 'vw_prop_vw_arcade_02c_screen',
                 'vw_prop_vw_arcade_02d', 'vw_prop_vw_arcade_02d_screen', 'vw_prop_vw_arcade_02_screen',
                 'vw_prop_vw_arcade_03a', 'vw_prop_vw_arcade_03b', 'vw_prop_vw_arcade_03c',
                 'vw_prop_vw_arcade_03d', 'vw_prop_vw_arcade_03_screen', 'vw_prop_vw_arcade_04b_screen',
                 'vw_prop_vw_arcade_04c_screen', 'vw_prop_vw_arcade_04d_screen', 'vw_prop_vw_arcade_04_screen',
                 'vw_prop_vw_backpack_01a', 'vw_prop_vw_barrier_rope_01a', 'vw_prop_vw_barrier_rope_01b',
                 'vw_prop_vw_barrier_rope_01c', 'vw_prop_vw_barrier_rope_02a', 'vw_prop_vw_barrier_rope_03a',
                 'vw_prop_vw_barrier_rope_03b', 'vw_prop_vw_bblock_huge_01', 'vw_prop_vw_bblock_huge_02',
                 'vw_prop_vw_bblock_huge_03', 'vw_prop_vw_bblock_huge_04', 'vw_prop_vw_bblock_huge_05',
                 'vw_prop_vw_board_01a', 'vw_prop_vw_box_empty_01a', 'vw_prop_vw_card_case_01a',
                 'vw_prop_vw_casino_bin_01a', 'vw_prop_vw_casino_cards_01', 'vw_prop_vw_casino_door_01a',
                 'vw_prop_vw_casino_door_01b', 'vw_prop_vw_casino_door_01c', 'vw_prop_vw_casino_door_01d',
                 'vw_prop_vw_casino_door_02a', 'vw_prop_vw_casino_door_r_02a', 'vw_prop_vw_casino_podium_01a',
                 'vw_prop_vw_champ_closed', 'vw_prop_vw_champ_cool', 'vw_prop_vw_champ_open',
                 'vw_prop_vw_chips_bag_01a', 'vw_prop_vw_chips_pile_01a', 'vw_prop_vw_chips_pile_02a',
                 'vw_prop_vw_chips_pile_03a', 'vw_prop_vw_cinema_tv_01', 'vw_prop_vw_club_char_02a',
                 'vw_prop_vw_club_char_03a', 'vw_prop_vw_club_char_04a', 'vw_prop_vw_club_char_05a',
                 'vw_prop_vw_club_char_06a', 'vw_prop_vw_club_char_07a', 'vw_prop_vw_club_char_08a',
                 'vw_prop_vw_club_char_09a', 'vw_prop_vw_club_char_10a', 'vw_prop_vw_club_char_a_a',
                 'vw_prop_vw_club_char_j_a', 'vw_prop_vw_club_char_k_a', 'vw_prop_vw_club_char_q_a',
                 'vw_prop_vw_coin_01a', 'vw_prop_vw_colle_alien', 'vw_prop_vw_colle_beast',
                 'vw_prop_vw_colle_imporage', 'vw_prop_vw_colle_pogo', 'vw_prop_vw_colle_prbubble',
                 'vw_prop_vw_colle_rsrcomm', 'vw_prop_vw_colle_rsrgeneric', 'vw_prop_vw_colle_sasquatch',
                 'vw_prop_vw_crate_01a', 'vw_prop_vw_crate_02a', 'vw_prop_vw_dia_char_02a',
                 'vw_prop_vw_dia_char_03a', 'vw_prop_vw_dia_char_04a', 'vw_prop_vw_dia_char_05a',
                 'vw_prop_vw_dia_char_06a', 'vw_prop_vw_dia_char_07a', 'vw_prop_vw_dia_char_08a',
                 'vw_prop_vw_dia_char_09a', 'vw_prop_vw_dia_char_10a', 'vw_prop_vw_dia_char_a_a',
                 'vw_prop_vw_dia_char_j_a', 'vw_prop_vw_dia_char_k_a', 'vw_prop_vw_dia_char_q_a',
                 'vw_prop_vw_door_bath_01a', 'vw_prop_vw_door_ddl_01a', 'vw_prop_vw_door_dd_01a',
                 'vw_prop_vw_door_lounge_01a', 'vw_prop_vw_door_sd_01a', 'vw_prop_vw_door_slide_01a',
                 'vw_prop_vw_elecbox_01a', 'vw_prop_vw_ex_pe_01a', 'vw_prop_vw_garagedoor_01a',
                 'vw_prop_vw_garage_coll_01a', 'vw_prop_vw_headset_01a', 'vw_prop_vw_hrt_char_02a',
                 'vw_prop_vw_hrt_char_03a', 'vw_prop_vw_hrt_char_04a', 'vw_prop_vw_hrt_char_05a',
                 'vw_prop_vw_hrt_char_06a', 'vw_prop_vw_hrt_char_07a', 'vw_prop_vw_hrt_char_08a',
                 'vw_prop_vw_hrt_char_09a', 'vw_prop_vw_hrt_char_10a', 'vw_prop_vw_hrt_char_a_a',
                 'vw_prop_vw_hrt_char_j_a', 'vw_prop_vw_hrt_char_k_a', 'vw_prop_vw_hrt_char_q_a',
                 'vw_prop_vw_ice_bucket_01a', 'vw_prop_vw_ice_bucket_02a', 'vw_prop_vw_jackpot_off',
                 'vw_prop_vw_jackpot_on', 'vw_prop_vw_jo_char_01a', 'vw_prop_vw_jo_char_02a',
                 'vw_prop_vw_key_cabinet_01a', 'vw_prop_vw_key_card_01a', 'vw_prop_vw_lamp_01',
                 'vw_prop_vw_lrggate_05a', 'vw_prop_vw_luckylight_off', 'vw_prop_vw_luckylight_on',
                 'vw_prop_vw_luckywheel_01a', 'vw_prop_vw_lux_card_01a', 'vw_prop_vw_marker_01a',
                 'vw_prop_vw_marker_02a', 'vw_prop_vw_monitor_01', 'vw_prop_vw_offchair_01',
                 'vw_prop_vw_offchair_02', 'vw_prop_vw_offchair_03', 'vw_prop_vw_panel_off_door_01',
                 'vw_prop_vw_panel_off_frame_01', 'vw_prop_vw_ped_business_01a', 'vw_prop_vw_ped_epsilon_01a',
                 'vw_prop_vw_ped_hillbilly_01a', 'vw_prop_vw_ped_hooker_01a', 'vw_prop_vw_planter_01',
                 'vw_prop_vw_planter_02', 'vw_prop_vw_plant_int_03a', 'vw_prop_vw_player_01a',
                 'vw_prop_vw_pogo_gold_01a', 'vw_prop_vw_radiomast_01a', 'vw_prop_vw_roof_door_01a',
                 'vw_prop_vw_roof_door_02a', 'vw_prop_vw_safedoor_office2a_l', 'vw_prop_vw_safedoor_office2a_r',
                 'vw_prop_vw_slot_wheel_04a', 'vw_prop_vw_slot_wheel_04b', 'vw_prop_vw_slot_wheel_08a',
                 'vw_prop_vw_slot_wheel_08b', 'vw_prop_vw_spd_char_02a', 'vw_prop_vw_spd_char_03a',
                 'vw_prop_vw_spd_char_04a', 'vw_prop_vw_spd_char_05a', 'vw_prop_vw_spd_char_06a',
                 'vw_prop_vw_spd_char_07a', 'vw_prop_vw_spd_char_08a', 'vw_prop_vw_spd_char_09a',
                 'vw_prop_vw_spd_char_10a', 'vw_prop_vw_spd_char_a_a', 'vw_prop_vw_spd_char_j_a',
                 'vw_prop_vw_spd_char_k_a', 'vw_prop_vw_spd_char_q_a', 'vw_prop_vw_table_casino_short_01',
                 'vw_prop_vw_table_casino_short_02', 'vw_prop_vw_table_casino_tall_01',
                 'vw_prop_vw_trailer_monitor_01', 'vw_prop_vw_tray_01a', 'vw_prop_vw_trolly_01a',
                 'vw_prop_vw_tv_rt_01a', 'vw_prop_vw_valet_01a', 'vw_prop_vw_v_blueprt_01a',
                 'vw_prop_vw_v_brochure_01a', 'vw_prop_vw_wallart_01a', 'vw_prop_vw_wallart_02a',
                 'vw_prop_vw_wallart_03a', 'vw_prop_vw_wallart_04a', 'vw_prop_vw_wallart_05a',
                 'vw_prop_vw_wallart_06a', 'vw_prop_vw_wallart_07a', 'vw_prop_vw_wallart_08a',
                 'vw_prop_vw_wallart_09a', 'vw_prop_vw_wallart_100a', 'vw_prop_vw_wallart_101a',
                 'vw_prop_vw_wallart_102a', 'vw_prop_vw_wallart_103a', 'vw_prop_vw_wallart_104a',
                 'vw_prop_vw_wallart_105a', 'vw_prop_vw_wallart_106a', 'vw_prop_vw_wallart_107a',
                 'vw_prop_vw_wallart_108a', 'vw_prop_vw_wallart_109a', 'vw_prop_vw_wallart_10a',
                 'vw_prop_vw_wallart_110a', 'vw_prop_vw_wallart_111a', 'vw_prop_vw_wallart_112a',
                 'vw_prop_vw_wallart_113a', 'vw_prop_vw_wallart_114a', 'vw_prop_vw_wallart_115a',
                 'vw_prop_vw_wallart_116a', 'vw_prop_vw_wallart_117a', 'vw_prop_vw_wallart_118a',
                 'vw_prop_vw_wallart_11a', 'vw_prop_vw_wallart_123a', 'vw_prop_vw_wallart_124a',
                 'vw_prop_vw_wallart_125a', 'vw_prop_vw_wallart_126a', 'vw_prop_vw_wallart_127a',
                 'vw_prop_vw_wallart_128a', 'vw_prop_vw_wallart_129a', 'vw_prop_vw_wallart_12a',
                 'vw_prop_vw_wallart_130a', 'vw_prop_vw_wallart_131a', 'vw_prop_vw_wallart_132a',
                 'vw_prop_vw_wallart_133a', 'vw_prop_vw_wallart_134a', 'vw_prop_vw_wallart_135a',
                 'vw_prop_vw_wallart_136a', 'vw_prop_vw_wallart_137a', 'vw_prop_vw_wallart_138a',
                 'vw_prop_vw_wallart_139a', 'vw_prop_vw_wallart_140a', 'vw_prop_vw_wallart_141a',
                 'vw_prop_vw_wallart_142a', 'vw_prop_vw_wallart_143a', 'vw_prop_vw_wallart_144a',
                 'vw_prop_vw_wallart_145a', 'vw_prop_vw_wallart_146a', 'vw_prop_vw_wallart_147a',
                 'vw_prop_vw_wallart_14a', 'vw_prop_vw_wallart_150a', 'vw_prop_vw_wallart_151a',
                 'vw_prop_vw_wallart_151b', 'vw_prop_vw_wallart_151c', 'vw_prop_vw_wallart_151d',
                 'vw_prop_vw_wallart_151e', 'vw_prop_vw_wallart_151f', 'vw_prop_vw_wallart_152a',
                 'vw_prop_vw_wallart_153a', 'vw_prop_vw_wallart_154a', 'vw_prop_vw_wallart_155a',
                 'vw_prop_vw_wallart_156a', 'vw_prop_vw_wallart_157a', 'vw_prop_vw_wallart_158a',
                 'vw_prop_vw_wallart_159a', 'vw_prop_vw_wallart_15a', 'vw_prop_vw_wallart_160a',
                 'vw_prop_vw_wallart_161a', 'vw_prop_vw_wallart_162a', 'vw_prop_vw_wallart_163a',
                 'vw_prop_vw_wallart_164a', 'vw_prop_vw_wallart_165a', 'vw_prop_vw_wallart_166a',
                 'vw_prop_vw_wallart_167a', 'vw_prop_vw_wallart_168a', 'vw_prop_vw_wallart_169a',
                 'vw_prop_vw_wallart_16a', 'vw_prop_vw_wallart_170a', 'vw_prop_vw_wallart_171a',
                 'vw_prop_vw_wallart_172a', 'vw_prop_vw_wallart_173a', 'vw_prop_vw_wallart_174a',
                 'vw_prop_vw_wallart_17a', 'vw_prop_vw_wallart_18a', 'vw_prop_vw_wallart_19a',
                 'vw_prop_vw_wallart_20a', 'vw_prop_vw_wallart_21a', 'vw_prop_vw_wallart_22a',
                 'vw_prop_vw_wallart_23a', 'vw_prop_vw_wallart_24a', 'vw_prop_vw_wallart_25a',
                 'vw_prop_vw_wallart_26a', 'vw_prop_vw_wallart_28a', 'vw_prop_vw_wallart_29a',
                 'vw_prop_vw_wallart_30a', 'vw_prop_vw_wallart_31a', 'vw_prop_vw_wallart_32a',
                 'vw_prop_vw_wallart_33a', 'vw_prop_vw_wallart_34a', 'vw_prop_vw_wallart_35a',
                 'vw_prop_vw_wallart_36a', 'vw_prop_vw_wallart_37a', 'vw_prop_vw_wallart_38a',
                 'vw_prop_vw_wallart_39a', 'vw_prop_vw_wallart_40a', 'vw_prop_vw_wallart_41a',
                 'vw_prop_vw_wallart_42a', 'vw_prop_vw_wallart_43a', 'vw_prop_vw_wallart_44a',
                 'vw_prop_vw_wallart_46a', 'vw_prop_vw_wallart_47a', 'vw_prop_vw_wallart_48a',
                 'vw_prop_vw_wallart_49a', 'vw_prop_vw_wallart_50a', 'vw_prop_vw_wallart_51a',
                 'vw_prop_vw_wallart_52a', 'vw_prop_vw_wallart_53a', 'vw_prop_vw_wallart_54a_01a',
                 'vw_prop_vw_wallart_55a', 'vw_prop_vw_wallart_56a', 'vw_prop_vw_wallart_57a',
                 'vw_prop_vw_wallart_58a', 'vw_prop_vw_wallart_59a', 'vw_prop_vw_wallart_60a',
                 'vw_prop_vw_wallart_61a', 'vw_prop_vw_wallart_62a', 'vw_prop_vw_wallart_63a',
                 'vw_prop_vw_wallart_64a', 'vw_prop_vw_wallart_65a', 'vw_prop_vw_wallart_66a',
                 'vw_prop_vw_wallart_67a', 'vw_prop_vw_wallart_68a', 'vw_prop_vw_wallart_69a',
                 'vw_prop_vw_wallart_70a', 'vw_prop_vw_wallart_71a', 'vw_prop_vw_wallart_72a',
                 'vw_prop_vw_wallart_73a', 'vw_prop_vw_wallart_74a', 'vw_prop_vw_wallart_75a',
                 'vw_prop_vw_wallart_76a', 'vw_prop_vw_wallart_77a', 'vw_prop_vw_wallart_78a',
                 'vw_prop_vw_wallart_79a', 'vw_prop_vw_wallart_80a', 'vw_prop_vw_wallart_81a',
                 'vw_prop_vw_wallart_82a', 'vw_prop_vw_wallart_83a', 'vw_prop_vw_wallart_84a',
                 'vw_prop_vw_wallart_85a', 'vw_prop_vw_wallart_86a', 'vw_prop_vw_wallart_87a',
                 'vw_prop_vw_wallart_88a', 'vw_prop_vw_wallart_89a', 'vw_prop_vw_wallart_90a',
                 'vw_prop_vw_wallart_91a', 'vw_prop_vw_wallart_92a', 'vw_prop_vw_wallart_93a',
                 'vw_prop_vw_wallart_94a', 'vw_prop_vw_wallart_95a', 'vw_prop_vw_wallart_96a',
                 'vw_prop_vw_wallart_97a', 'vw_prop_vw_wallart_98a', 'vw_prop_vw_wallart_99a',
                 'vw_prop_vw_watch_case_01b', 'vw_prop_vw_whousedoor_01a', 'vw_p_para_bag_vine_s',
                 'vw_p_vw_cs_bandana_s',
            },
            ['rcore_pool'] = {
                 'prop_pool_cue', 'prop_poolball_1', 'prop_poolball_10', 'prop_poolball_11', 'prop_poolball_12',
                 'prop_poolball_13', 'prop_poolball_14', 'prop_poolball_15', 'prop_poolball_2',
                 'prop_poolball_3', 'prop_poolball_4', 'prop_poolball_5', 'prop_poolball_6', 'prop_poolball_7',
                 'prop_poolball_8', 'prop_poolball_9', 'prop_poolball_cue',
            },
            ['rcore_spray'] = {
                 'p_loose_rag_01_s', 'ng_proc_spraycan01b',
            },
            ['rcore_tennis'] = {
                 'prop_tennis_rack_01', 'prop_tennis_rack_01b', 'prop_tennis_ball', 'prop_tennis_net_01',
            },
            ['rpemotes'] = {
                 'ba_prop_battle_hobby_horse', 'ba_prop_battle_hobby_horse', 'ba_prop_battle_hobby_horse',
                 'ng_proc_cigarette01a', 'p_amb_brolly_01', 'hei_prop_heist_box', 'bzzz_prop_cake_birthday_001',
                 'bzzz_prop_cake_baby_001', 'bzzz_prop_cake_casino001', 'bzzz_prop_cake_love_001', 'pata_cake',
                 'pata_cake2', 'pata_cake3', 'prop_single_rose', 'heart_balloon', 'prop_ld_suitcase_01',
                 'prop_security_case_01', 'prop_boombox_01', 'prop_cs_sol_glasses', 'prop_tool_box_04',
                 'imp_prop_tool_box_01a', 'xm3_prop_xm3_tool_box_01a', 'xm3_prop_xm3_tool_box_02a',
                 'prop_cs_street_binbag_01', 'v_ret_ml_beerdus', 'v_ret_ml_beeram', 'v_ret_ml_beerpride',
                 'v_ret_ml_beerbar', 'p_amb_coffeecup_01', 'pata_christmasfood7', 'prop_energy_drink',
                 'sf_prop_sf_can_01a', 'sf_p_sf_grass_gls_s_01a', 'vw_prop_casino_water_bottle_01a',
                 'natty_lollipop_spin01', 'natty_lollipop_spin02', 'natty_lollipop_spin03',
                 'natty_lollipop_spin04', 'natty_lollipop_spin05', 'sf_prop_sf_guitar_case_01a',
                 'prop_acc_guitar_01', 'prop_el_guitar_01', 'prop_el_guitar_02', 'prop_el_guitar_03',
                 'vw_prop_casino_art_guitar_01a', 'sf_prop_sf_el_guitar_02a', 'prop_acc_guitar_01',
                 'prop_tourist_map_01', 'prop_ing_camera_01', 'prop_ld_case_01', 'prop_ld_case_01',
                 'prop_gun_case_01', 'prop_cs_tablet', 'prop_cs_tablet', 'sf_prop_sf_tablet_01a',
                 'sf_prop_sf_tablet_01a', 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz',
                 'prop_cs_hand_radio', 'prop_cs_hand_radio', 'prop_cs_hand_radio', 'prop_cs_hand_radio',
                 'prop_sponge_01', 'prop_sponge_01', 'prop_cs_protest_sign_01', 'pride_sign_01',
                 'prop_binoc_01', 'prop_binoc_01', 'prop_tennis_bag_01', 'prop_curl_bar_01', 'prop_curl_bar_01',
                 'w_am_jerrycan', 'w_am_jerrycan', 'w_am_jerrycan', 'prop_sign_road_01a', 'prop_sign_road_02a',
                 'prop_sign_road_03d', 'prop_sign_road_04a', 'prop_sign_road_04w', 'prop_sign_road_05a',
                 'prop_sign_road_05t', 'prop_sign_freewayentrance', 'prop_snow_sign_road_01a',
                 'prop_roadcone02b', 'prop_food_bs_tray_03', 'prop_food_bs_tray_02', 'prop_food_cb_tray_02',
                 'prop_food_tray_02', 'prop_food_tray_03', 'prop_food_bs_tray_02', 'prop_food_cb_tray_02',
                 'prop_food_tray_02', 'prop_food_tray_02', 'prop_food_bs_tray_02', 'prop_food_bs_tray_02',
                 'prop_food_bs_tray_03', 'prop_food_cb_tray_02', 'prop_food_tray_02', 'prop_food_tray_02',
                 'prop_pizza_box_02', 'prop_food_bs_bag_01', 'prop_food_cb_bag_01', 'prop_food_bag1',
                 'prop_cs_spray_can', 'prop_cs_spray_can', 'prop_cs_spray_can', 'prop_cs_spray_can',
                 'prop_cs_spray_can', 'prop_cs_spray_can', 'h4_prop_h4_caviar_tin_01a', 'prop_cs_plate_01',
                 'prop_v_cam_01', 'p_ing_microphonel_01', 'prop_v_bmike_01', 'sf_prop_sf_mic_01a',
                 'sf_prop_sf_mic_01a', 'sf_prop_sf_mic_01a', 'sf_prop_sf_mic_01a', 'sf_prop_sf_mic_01a',
                 'v_ilev_fos_mic', 'v_ilev_fos_mic', 'sf_prop_sf_mic_01a', 'sf_prop_sf_mic_01a',
                 'sf_prop_sf_mic_01a', 'prop_leaf_blower_01', 'prop_fish_slice_01', 'prop_veg_crop_03_pump',
                 'prop_veg_crop_03_pump', 'reh_prop_reh_lantern_pk_01a', 'reh_prop_reh_lantern_pk_01b',
                 'reh_prop_reh_lantern_pk_01c', 'prop_cs_mop_s', 'prop_cs_mop_s', 'prop_tool_rake',
                 'prop_tool_rake', 'prop_tool_rake', 'prop_tool_rake', 'prop_tool_broom', 'prop_tool_broom',
                 'prop_tool_broom', 'prop_tool_broom', 'vw_prop_vw_tray_01a', 'prop_toilet_roll_01',
                 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz',
                 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz',
                 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz',
                 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz',
                 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz',
                 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz',
                 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz',
                 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz',
                 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz',
                 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz',
                 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz',
                 'prop_phone_taymckenzienz', 'v_res_tre_remote', 'p_armchair_01_s',
                 'ba_prop_battle_club_chair_03', 'ba_prop_battle_club_chair_03', 'ba_prop_battle_club_chair_03',
                 'ba_prop_battle_club_chair_03', 'prop_tool_shovel', 'prop_bongos_01',
                 'xm_prop_x17_bag_med_01a', 'bkr_prop_duffel_bag_01a', 'vw_prop_casino_shopping_bag_01a',
                 'prop_shopping_bags02', 'prop_cs_shopping_bag', 'prop_franklin_dl', 'prop_fib_badge',
                 'prop_michael_sec_id', 'prop_trev_sec_id', 'p_ld_id_card_002', 'prop_cs_r_business_card',
                 'prop_michael_sec_id', 'prop_cop_badge', 'bkr_prop_fakeid_singledriverl',
                 'bkr_prop_fakeid_openpassport', 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz',
                 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz',
                 'prop_phone_taymckenzienz', 'prop_wheel_tyre', 'prop_golf_wood_01', 'v_ret_gc_cashreg',
                 'prop_weed_block_01', 'bkr_prop_weed_bigbag_01a', 'bkr_prop_weed_01_small_01c',
                 'bkr_prop_weed_01_small_01b', 'bkr_prop_weed_lrg_01b', 'bkr_prop_weed_bucket_open_01a',
                 'prop_skid_chair_02', 'prop_skid_chair_02', 'prop_skid_chair_02', 'prop_single_rose',
                 'prop_single_rose', 'v_ret_ml_beerben1', 'v_ret_ml_beerbla1', 'v_ret_ml_beerjak1',
                 'v_ret_ml_beerlog1', 'v_ret_ml_beerpis1', 'prop_beer_box_01', 'prop_bin_08open',
                 'prop_cs_bin_01', 'prop_cs_bin_03', 'prop_bin_08a', 'prop_bin_07d', 'prop_parking_wand_01',
                 'prop_parking_wand_01', 'prop_phone_taymckenzienz', 'prop_ld_flow_bottle',
                 'prop_surf_board_01', 'xs_prop_arena_screen_tv_01', 'prop_beach_ring_01',
                 'bkr_prop_biker_case_shut', 'prop_cash_case_01', 'prop_cash_case_02',
                 'ch_prop_ch_security_case_01a', 'prop_suitcase_01c', 'prop_suitcase_03', 'prop_megaphone_01',
                 'prop_megaphone_01', 'prop_megaphone_01', 'bzzz_event_easter_basket_b',
                 'bzzz_event_easter_bunny_a', 'prop_bskball_01', 'prop_bskball_01', 'prop_bskball_01',
                 'prop_bskball_01', 'bzzz_prop_torch_fire001', 'bzzz_prop_torch_fire001', 'prop_beer_am',
                 'apple_1', 'xm3_prop_xm3_pineapple_01a', 'xm3_prop_xm3_present_01a', 'xm3_prop_xm3_papers_01a',
                 'taymckenzienz_skateboard02', 'prop_cs_sol_glasses', 'taymckenzienz_skateboard01',
                 'taymckenzienz_skateboard01', 'prop_cs_sol_glasses', 'taymckenzienz_skateboard02',
                 'taymckenzienz_skateboard02', 'w_pi_revolver_b', 'prop_riot_shield', 'prop_ballistic_shield',
                 'prop_fib_coffee',
            },
        },
        WhiteListedPeds = {
            ['lb-phone'] = {
                 'S_M_Y_XMech_01',
            },
            ['qs-smartphone'] = {
                 'mp_m_freemode_01', 'mp_f_freemode_01',
            },
        },
        WhiteListedParticles = {
            ['rcore_spray'] = {
                 'scr_recartheft', 'scr_wheel_burnout',
            },
        },
    }

    local policyHashSetCache = { policy = nil, resourceGeneration = nil, sets = {} }
    local function policyHashSet(name) LPH_ATTRIBUTES(PRESET(FAST))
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

    local function policyHashContains(name, candidate) LPH_ATTRIBUTES(PRESET(FAST))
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
    WailsSessionSecurityPrivate.laneBan = ban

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
        WailsSessionSecurityPrivate.cancelledHits[src] = nil
        WailsSessionSecurityPrivate.callsiteAttestation.players[src] = nil
        spoofedBulletStrikes[src] = nil
        projectileOwnerStrikes[src] = nil
        weaponBlacklistStrikes[src] = nil
        burnPlayerStrikes[src] = nil
        foreignEntityEventStrikes[src] = nil
        serverLaneState.camera[src] = nil
        serverLaneState.killCamera[src] = nil
        serverLaneState.hitStrikeAt[src] = nil
        serverLaneState.hitRate[src] = nil
        serverLaneState.vehicleHitRate[src] = nil
        serverLaneState.vehicleDamage[src] = nil
        serverLaneState.massKills[src] = nil
        serverLaneState.remoteSpawnPending[src] = nil
        serverLaneState.remoteSpawnLastStrike[src] = nil
        serverLaneState.projectileLaunches[src] = nil
        serverLaneState.frameworkSpawnLastStrike[src] = nil
        serverLaneState.skipJudged[src] = nil
        serverLaneState.vehicleHits[src] = nil
        serverLaneState.blink[src] = nil
        serverLaneState.hijackPlayers[src] = nil
        serverLaneState.invisiblePos[src] = nil
        serverLaneState.attachStruck[src] = nil
        serverLaneState.jackSeats[src] = nil
        serverLaneState.clipJudged[src] = nil
        WailsSessionSecurityPrivate.clientSprintWitnesses[src] = nil
        WailsSessionSecurityPrivate.clientHolderMirror[src] = nil
        WailsSessionSecurityPrivate.announcedIntents[src] = nil
        spoofedBulletChallengeSequences[src] = nil
        weaponHistory[src] = nil
        trustedMovement[src] = nil
        serverMovementStrikes[src] = nil
        pedIdentityStrikes[src] = nil
        WailsSessionSecurityPrivate.admittedAt[src] = nil
        WailsSessionSecurityPrivate.maskedTamper[src] = nil
        WailsSessionSecurityPrivate.fastCadence[src] = nil
        soundDedup[src] = nil
        bypassScopeCache[src] = nil
        WailsSessionSecurityPrivate.clientMovementWitnesses[src] = nil
        WailsSessionSecurityPrivate.clientAppearanceWitnesses[src] = nil
        WailsSessionSecurityPrivate.clientHealthRefillWitnesses[src] = nil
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

    function serverLaneState.judgeRemoteSpawn(entity, sender, entityType, populationType)
        local lane = serverLaneState
        if entityType ~= 1 and entityType ~= 2 and entityType ~= 3 then return false end
        if entityType ~= 3 and (type(populationType) ~= 'number' or populationType < 5 or populationType > 7) then
            return false
        end
        if not activeFor(sender, 'AntiRemoteSpawn') then return false end
        if entityType == 1 then
            local playerOk, isPlayer = pcall(IsPedAPlayer, entity)
            if not playerOk or isPlayer == true or isPlayer == 1 then return false end
        end
        local isTrain = false
        if entityType == 2 then
            local typeOk, vehicleType = pcall(GetVehicleType, entity)
            if not typeOk then return false end
            isTrain = vehicleType == 'train'
        end
        if WailsSessionSecurityPrivate.hasActionGrant(sender, 'entity') == true then return false end
        local senderPed = GetPlayerPed(sender)
        if not senderPed or senderPed == 0 then return false end
        local entityOk, entityCoords = pcall(GetEntityCoords, entity)
        local senderOk, senderCoords = pcall(GetEntityCoords, senderPed)
        if not entityOk or not senderOk or not entityCoords or not senderCoords then return false end
        if math.abs(entityCoords.x) <= 1.0 and math.abs(entityCoords.y) <= 1.0 then return false end
        local senderDistance = #(entityCoords - senderCoords)
        if senderDistance <= lane.remoteSpawnDistance then return false end
        local victim = nil
        local radiusSquared = lane.remoteSpawnVictimRadius * lane.remoteSpawnVictimRadius
        for _, playerId in ipairs(GetPlayers()) do
            local other = tonumber(playerId)
            local otherPed = other and other ~= sender and GetPlayerPed(other) or 0
            if otherPed and otherPed ~= 0 then
                local otherOk, otherCoords = pcall(GetEntityCoords, otherPed)
                if otherOk and otherCoords then
                    local dx, dy = entityCoords.x - otherCoords.x, entityCoords.y - otherCoords.y
                    local dz = entityCoords.z - otherCoords.z
                    if dx * dx + dy * dy <= radiusSquared
                        and dz >= -lane.remoteSpawnVictimBelow and dz <= lane.remoteSpawnVictimAbove
                    then
                        victim = other
                        break
                    end
                end
            end
        end
        if not victim then return false end
        CancelEvent()
        local modelOk, model = pcall(GetEntityModel, entity)
        model = modelOk and type(model) == 'number' and model % 4294967296 or 0
        logPlayerDev(sender, ('cancelled %s type=%d model=%.0f created next to player %d, %.0fm from the creator'):format(
            isTrain and 'train' or 'entity', entityType, model, victim, senderDistance
        ))
        if isTrain then return true end
        local pending = lane.remoteSpawnPending[sender] or 0
        if pending >= lane.remoteSpawnMaxPending then return true end
        lane.remoteSpawnPending[sender] = pending + 1
        local epoch = WailsSessionSecurityPrivate.connectionEpochs[sender]
        local spawnAt = vector3(entityCoords.x, entityCoords.y, entityCoords.z)
        Citizen.SetTimeout(lane.remoteSpawnConfirmMs, function()
            local remaining = (lane.remoteSpawnPending[sender] or 1) - 1
            lane.remoteSpawnPending[sender] = remaining > 0 and remaining or nil
            if WailsSessionSecurityPrivate.connectionEpochs[sender] ~= epoch
                or not activeFor(sender, 'AntiRemoteSpawn')
            then
                return
            end
            local ped = GetPlayerPed(sender)
            local pedOk, pedCoords = pcall(GetEntityCoords, ped)
            if not ped or ped == 0 or not pedOk or not pedCoords then return end
            local laterDistance = #(pedCoords - spawnAt)
            if laterDistance <= lane.remoteSpawnDistance then
                logPlayerDev(sender, ('remote entity spawn not counted: creator is %.0fm from it now'):format(laterDistance))
                return
            end
            local now = GetGameTimer()
            local last = lane.remoteSpawnLastStrike[sender]
            if last and last.epoch == epoch
                and WailsSessionSecurityPrivate.timerElapsed(now, last.at) < lane.remoteSpawnBurstMs
            then
                return
            end
            lane.remoteSpawnLastStrike[sender] = { at = now, epoch = epoch }
            local confirmed, count = strikeState(
                foreignEntityEventStrikes, sender, 'remote-spawn', lane.remoteSpawnStrikes, lane.remoteSpawnWindowMs
            )
            logPlayerDev(sender, ('remote entity spawn next to player %d, creator %.0fm away %d/%d'):format(
                victim, laterDistance, count, lane.remoteSpawnStrikes
            ))
            if confirmed then
                ban(sender, 'AntiRemoteSpawn', 'Player tried to spawn remotely (V175)')
            end
        end)
        return true
    end

    function serverLaneState.stateBagValueExceeds(value, limits)
        if type(value) == 'string' then
            return #value > limits.stringBytes, 'string length'
        end
        if type(value) == 'function' then return true, 'function reference' end
        if type(value) ~= 'table' then return false end
        local stack, stackCount = { value }, 1
        local depths = { [value] = 1 }
        local nodes, stringBytes = 0, 0
        while stackCount > 0 do
            local current = stack[stackCount]
            stack[stackCount] = nil
            stackCount = stackCount - 1
            if rawget(current, '__cfx_functionReference') ~= nil then return true, 'function reference' end
            local depth = depths[current]
            local entries = 0
            for key, child in pairs(current) do
                entries = entries + 1
                nodes = nodes + 1
                if depth == 1 and entries > limits.topEntries then return true, 'entry count' end
                if nodes > limits.nodes then return true, 'node count' end
                if type(key) == 'string' then stringBytes = stringBytes + #key end
                if type(child) == 'string' then
                    stringBytes = stringBytes + #child
                elseif type(child) == 'table' and depths[child] == nil then
                    if depth >= limits.depth then return true, 'depth' end
                    depths[child] = depth + 1
                    stackCount = stackCount + 1
                    stack[stackCount] = child
                end
                if stringBytes > limits.stringBytes then return true, 'string bytes' end
            end
        end
        return false
    end

    function serverLaneState.judgeStateBagChange(bagName, key, value)
        local lane = serverLaneState
        if not enabled('AntiStateBagCrash') or type(bagName) ~= 'string' or type(key) ~= 'string' then return end
        local valueType = type(value)
        if valueType ~= 'table' and valueType ~= 'string' and valueType ~= 'function' then return end
        local invokingOk, invoking = pcall(GetInvokingResource)
        if not invokingOk or (invoking ~= nil and invoking ~= '') then return end
        local src, entity = nil, nil
        local playerId = tonumber(bagName:match('^player:(%d+)$'))
        if playerId then
            src = validPlayer(playerId)
        else
            local netId = tonumber(bagName:match('^entity:(%d+)$'))
            if netId then
                local entityOk, found = pcall(NetworkGetEntityFromNetworkId, netId)
                if entityOk and found and found ~= 0 then
                    entity = found
                    src = validPlayer(NetworkGetEntityOwner(found))
                end
            end
        end
        if not src or not activeFor(src, 'AntiStateBagCrash') then return end
        local tight = key:find(':progressProps$') ~= nil or key == 'VehTempAttachObjects' or key:sub(1, 4) == 'ptfx'
        local exceeded, what = lane.stateBagValueExceeds(value, tight and lane.stateBagTightLimits or lane.stateBagLooseLimits)
        if not exceeded then return end
        pcall(function()
            if playerId then Player(playerId).state:set(key, nil, true) else Entity(entity).state:set(key, nil, true) end
        end)
        local keyText = #key <= 64 and not key:find('[%z\r\n]') and key or 'unprintable'
        if what == 'function reference' then
            ban(src, 'AntiStateBagCrash', 'Player tried to use state bag crash (V176)')
            return
        end
        ban(src, 'AntiStateBagCrash', 'Player tried to use state bag crash (V177)')
    end

    function serverLaneState.syncStateBagWatch()
        local lane = serverLaneState
        local wanted = enabled('AntiStateBagCrash')
        if wanted and lane.stateBagCookie == nil then
            local addOk, cookie = pcall(AddStateBagChangeHandler, nil, nil, function(bagName, key, value)
                local judgeOk, judgeError = pcall(lane.judgeStateBagChange, bagName, key, value)
                if not judgeOk then logDev('state bag judge failed: ' .. tostring(judgeError)) end
            end)
            if addOk and cookie ~= nil then lane.stateBagCookie = cookie end
        elseif not wanted and lane.stateBagCookie ~= nil then
            pcall(RemoveStateBagChangeHandler, lane.stateBagCookie)
            lane.stateBagCookie = nil
        end
    end

    function serverLaneState.logRemoteJack(src, ped, now)
        local lane = serverLaneState
        local taskTypes, entering = {}, false
        for index = 0, 3 do
            local taskOk, taskType = pcall(GetPedSpecificTaskType, ped, index)
            if not taskOk or type(taskType) ~= 'number' then break end
            taskTypes[#taskTypes + 1] = tostring(taskType)
            if taskType >= 160 and taskType <= 167 then entering = true end
        end
        lane.enterVehicleCommand = lane.enterVehicleCommand or GetHashKey('SCRIPT_TASK_ENTER_VEHICLE') % 4294967296
        local commandOk, command = pcall(GetPedScriptTaskCommand, ped)
        if commandOk and type(command) == 'number' and command % 4294967296 == lane.enterVehicleCommand then
            entering = true
        end
        local vehicleOk, vehicle = pcall(GetVehiclePedIsIn, ped, false)
        if not vehicleOk or type(vehicle) ~= 'number' then vehicle = -1 end
        if entering and vehicle == 0 then
            local posOk, pos = pcall(GetEntityCoords, ped)
            local vehiclesOk, vehicles = pcall(GetAllVehicles)
            local nearest = math.huge
            if posOk and pos ~= nil and vehiclesOk and type(vehicles) == 'table' then
                for _, candidate in ipairs(vehicles) do
                    local candidateOk, candidatePos = pcall(GetEntityCoords, candidate)
                    if candidateOk and candidatePos ~= nil then
                        local distance = #(candidatePos - pos)
                        if distance < nearest then nearest = distance end
                    end
                end
            end
            if nearest > lane.jackLogRadius then
                lane.jackSeenAt = now
                logPlayerDev(src, ('enter-vehicle task with no vehicle within %.0fm (nearest %.0fm) tasks=%s command=%s'):format(
                    lane.jackLogRadius, nearest, table.concat(taskTypes, ','), tostring(command)
                ))
            end
        end
        local drivenVehicle = 0
        if vehicle > 0 then
            local driverOk, driver = pcall(GetPedInVehicleSeat, vehicle, -1)
            if driverOk and driver == ped then drivenVehicle = vehicle end
        end
        local previous = lane.jackSeats[src]
        if previous and previous ~= 0 and drivenVehicle ~= previous and lane.jackSeenAt
            and WailsSessionSecurityPrivate.timerElapsed(now, lane.jackSeenAt) <= lane.jackCorrelationMs
        then
            local netOk, netId = pcall(NetworkGetNetworkIdFromEntity, previous)
            logPlayerDev(src, ('lost the driver seat of vehicle netId %s within %dms of a remote enter-vehicle task'):format(
                netOk and tostring(netId) or '?', WailsSessionSecurityPrivate.timerElapsed(now, lane.jackSeenAt)
            ))
        end
        lane.jackSeats[src] = drivenVehicle
    end

    function serverLaneState.slowNoClipSignal(ped)
        local frozenOk, frozen = pcall(IsEntityPositionFrozen, ped)
        if frozenOk and (frozen == true or frozen == 1) then return 'frozen' end
        local collisionOk, collisionDisabled = pcall(GetEntityCollisionDisabled, ped)
        if collisionOk and (collisionDisabled == true or collisionDisabled == 1) then
            return 'collision disabled'
        end
        return nil
    end

    function serverLaneState.fastRunUnexplained(ped)
        local lane = serverLaneState
        local ragdollOk, ragdoll = pcall(IsPedRagdoll, ped)
        if not ragdollOk or ragdoll == true or ragdoll == 1 then return false end
        local parentOk, parent = pcall(GetEntityAttachedTo, ped)
        if not parentOk or parent ~= 0 then return false end
        local posOk, pos = pcall(GetEntityCoords, ped)
        local vehiclesOk, vehicles = pcall(GetAllVehicles)
        if not posOk or pos == nil or not vehiclesOk or type(vehicles) ~= 'table' then return false end
        for _, vehicle in ipairs(vehicles) do
            local vehiclePosOk, vehiclePos = pcall(GetEntityCoords, vehicle)
            if vehiclePosOk and vehiclePos ~= nil and #(vehiclePos - pos) <= lane.fastRunVehicleRadius then
                local speedOk, speed = pcall(GetEntitySpeed, vehicle)
                if not speedOk or type(speed) ~= 'number' or math.abs(speed) >= lane.fastRunVehicleSpeed then
                    return false
                end
            end
        end
        return true
    end

    function serverLaneState.foreignVehicleVictim(vehicle, src, ped, ambientIsNobodys)
        if type(vehicle) ~= 'number' or vehicle == 0 then return nil end
        local firstOk, first = pcall(NetworkGetFirstEntityOwner, vehicle)
        local creator = firstOk and validPlayer(first) or nil
        if creator and creator ~= src then
            if ambientIsNobodys ~= true then return creator end
            local populationOk, population = pcall(GetEntityPopulationType, vehicle)
            if not populationOk or type(population) ~= 'number' or population < 1 or population > 5 then
                return creator
            end
        end
        for seat = -1, 31 do
            local seatOk, occupant = pcall(GetPedInVehicleSeat, vehicle, seat)
            if seatOk and type(occupant) == 'number' and occupant ~= 0
                and occupant ~= ped and IsPedAPlayer(occupant)
            then
                local occupantOwner = validPlayer(NetworkGetEntityOwner(occupant))
                if occupantOwner and occupantOwner ~= src then return occupantOwner end
            end
        end
        return nil
    end

    function serverLaneState.boardedNearVehicle(src, ped, vehicle, now)
        local P = WailsSessionSecurityPrivate
        local lane = serverLaneState
        local own = P.victimHistory[src]
        if type(own) ~= 'table' or type(vehicle) ~= 'number' or vehicle == 0 then return false end
        local approach = {}
        for index = own.last, own.first, -1 do
            local sample = own.samples[index]
            if P.timerElapsed(now, sample.at) > lane.boardLookbackMs then break end
            if sample.onFoot == true and sample.ped == ped then
                if #approach == 0 or #(sample.pos - approach[1].pos) <= lane.boardFrozenRadius then
                    approach[#approach + 1] = sample
                else
                    break
                end
            elseif #approach > 0 then
                break
            end
        end
        if #approach == 0 then return false end
        for other, history in pairs(P.victimHistory) do
            if other ~= src and type(history) == 'table' and type(history.samples) == 'table' then
                for index = history.last, history.first, -1 do
                    local ride = history.samples[index]
                    if P.timerElapsed(now, ride.at) > lane.boardLookbackMs + lane.boardPairGapMs then break end
                    if ride.vehicle == vehicle then
                        for _, sample in ipairs(approach) do
                            if math.abs(P.timerDelta(ride.at, sample.at)) <= lane.boardPairGapMs
                                and #(ride.pos - sample.pos) <= lane.boardReach
                            then
                                return true
                            end
                        end
                    end
                end
            end
        end
        return false
    end

    function serverLaneState.sampleBlink(src, ped, now) LPH_ATTRIBUTES(PRESET(FAST))
        local P = WailsSessionSecurityPrivate
        local lane = serverLaneState
        local epoch = P.connectionEpochs[src]
        local posOk, pos = pcall(GetEntityCoords, ped)
        local healthOk, health = pcall(GetEntityHealth, ped)
        if not posOk or pos == nil or not healthOk or type(health) ~= 'number' or health <= 100
            or (math.abs(pos.x) < 1.0 and math.abs(pos.y) < 1.0)
        then
            lane.blink[src] = nil
            return false
        end
        local speedOk, speed = pcall(GetEntitySpeed, ped)
        speed = speedOk and tonumber(speed) or 0.0
        local vehicleOk, vehicle = pcall(GetVehiclePedIsIn, ped, false)
        if vehicleOk and type(vehicle) == 'number' and vehicle ~= 0 then
            local vehicleSpeedOk, vehicleSpeed = pcall(GetEntitySpeed, vehicle)
            if vehicleSpeedOk and tonumber(vehicleSpeed) then speed = math.max(speed, tonumber(vehicleSpeed)) end
        end
        speed = math.abs(speed)
        local state = lane.blink[src]
        if type(state) ~= 'table' or state.epoch ~= epoch or state.ped ~= ped then
            lane.blink[src] = { epoch = epoch, ped = ped, pos = pos, at = now, speed = speed }
            return false
        end
        local admittedAt = P.admittedAt[src]
        local judging = type(admittedAt) == 'number' and P.timerElapsed(now, admittedAt) >= lane.admissionGraceMs
        local elapsed = math.min(3.0, math.max(0.001, P.timerElapsed(now, state.at) / 1000))
        local jump = #(pos - state.pos)
        local envelope = math.max(lane.blinkMinJump,
            math.min(math.max(speed, state.speed), 90.0) * elapsed * 1.5 + lane.blinkSlack)
        local out = state.out
        if out and P.timerElapsed(now, out.at) > lane.blinkWindowMs then
            out, state.out = nil, nil
        end
        local banned = false
        if judging and jump > envelope then
            local excused = P.hasClientReportActionWindow(src, 'AntiBlinkTeleport')
                or P.clientMovementWitnessRecent(src, lane.blinkWindowMs, pos)
            if out and #(pos - out.from) <= lane.blinkReturnRadius then
                state.out = nil
                if out.excused or excused then
                    logPlayerDev(src, ('blink %.0fm and back not judged: grant or movement witness'):format(out.distance))
                else
                    local confirmed, count = strikeState(foreignEntityEventStrikes, src, 'blink-teleport',
                        lane.blinkStrikes, lane.blinkStrikeWindowMs)
                    logPlayerDev(src, ('warped %.0fm and back within %dms %d/%d'):format(
                        out.distance, P.timerElapsed(now, out.at), count, lane.blinkStrikes
                    ))
                    if confirmed then
                        banned = ban(src, 'AntiBlinkTeleport', 'Player tried to blink teleport (V178)') ~= false
                    end
                end
            elseif not out then
                state.out = { from = state.pos, at = now, distance = jump, excused = excused }
            end
        end
        state.pos, state.at, state.speed = pos, now, speed
        return banned
    end

    function serverLaneState.sampleTaskSpam(src, ped, now) LPH_ATTRIBUTES(PRESET(FAST))
        local P = WailsSessionSecurityPrivate
        local lane = serverLaneState
        local commandOk, command = pcall(GetPedScriptTaskCommand, ped)
        if not commandOk or type(command) ~= 'number' then return end
        command = command % 4294967296
        local epoch = P.connectionEpochs[src]
        local state = lane.taskSpam[src]
        if type(state) ~= 'table' or state.epoch ~= epoch or state.ped ~= ped then
            lane.taskSpam[src] = { epoch = epoch, ped = ped, command = command, changes = {} }
            return
        end
        if command == state.command then return end
        state.command = command
        local kept = {}
        for _, at in ipairs(state.changes) do
            if P.timerElapsed(now, at) < lane.taskSpamWindowMs then kept[#kept + 1] = at end
        end
        kept[#kept + 1] = now
        state.changes = kept
        if #kept >= lane.taskSpamChanges and not P.hasClientReportActionWindow(src, 'AntiTaskSpam') then
            state.changes = {}
            ban(src, 'AntiTaskSpam', 'Player tried to spam tasks (V179)')
        end
    end

    function serverLaneState.observeRevive(src, ped, now, rawHealth) LPH_ATTRIBUTES(PRESET(FAST))
        local P = WailsSessionSecurityPrivate
        local lane = serverLaneState
        if type(rawHealth) ~= 'number' then return end
        local epoch = P.connectionEpochs[src]
        local state = lane.revive[src]
        if type(state) ~= 'table' or state.epoch ~= epoch or state.ped ~= ped then
            lane.revive[src] = { epoch = epoch, ped = ped, seenAlive = rawHealth > 100 }
            return
        end
        if rawHealth <= 100 then
            if state.seenAlive then state.deadSince = state.deadSince or now end
            return
        end
        state.seenAlive = true
        local deadSince = state.deadSince
        state.deadSince = nil
        if deadSince == nil or P.timerElapsed(now, deadSince) < lane.reviveDeadMinMs then return end
        Citizen.SetTimeout(lane.reviveJudgeDelayMs, function()
            local judgeOk, judgeError = pcall(serverLaneState.judgeRevive, src, epoch, now, rawHealth)
            if not judgeOk then logDev('revive judge failed: ' .. tostring(judgeError)) end
        end)
    end

    function serverLaneState.judgeRevive(src, epoch, revivedAt, rawHealth)
        local P = WailsSessionSecurityPrivate
        local lane = serverLaneState
        if P.connectionEpochs[src] ~= epoch or not activeFor(src, 'AntiSelfRevive') then return end
        local function within(at)
            if type(at) ~= 'number' then return false end
            local after = P.timerDelta(at, revivedAt)
            return after >= -lane.reviveWitnessBeforeMs and after <= lane.reviveJudgeDelayMs
        end
        local witness = P.reviveWitnesses[src]
        if type(witness) == 'table' and witness.connectionEpoch == epoch and within(witness.at) then
            logPlayerDev(src, 'revive excused: witnessed resurrect')
            return
        end
        if within(lane.txAdminHealAt[src]) or within(lane.txAdminHealAllAt) then
            logPlayerDev(src, 'revive excused: txAdmin heal')
            return
        end
        if P.hasActionGrant(src, 'protection') == true or P.hasClientReportActionWindow(src, 'AntiSelfRevive') then
            logPlayerDev(src, 'revive excused: server grant')
            return
        end
        if not P.reviveGateOpen() then
            logPlayerDev(src, 'revive not judged: this server has shown no witnessed resurrect in 7 days')
            return
        end
        ban(src, 'AntiSelfRevive', 'Player tried to revive self (V180)')
    end

    function serverLaneState.recordTxAdminHeal(target)
        if GetInvokingResource() ~= 'monitor' then return end
        target = tonumber(target)
        local now = GetGameTimer()
        if target == -1 then
            serverLaneState.txAdminHealAllAt = now
        elseif target and target > 0 then
            serverLaneState.txAdminHealAt[target] = now
        end
    end
    AddEventHandler('txAdmin:events:healedPlayer', function(data)
        if type(data) == 'table' then serverLaneState.recordTxAdminHeal(data.id) end
    end)
    AddEventHandler('txAdmin:events:playerHealed', function(data)
        if type(data) == 'table' then serverLaneState.recordTxAdminHeal(data.target) end
    end)
    -- END AntiSelfRevive

    local function judgeReplicatedPlayerState(src, ped, now) LPH_ATTRIBUTES(PRESET(FAST))
        local P = WailsSessionSecurityPrivate
        local lane = serverLaneState
        local admittedAt = P.admittedAt[src]
        if type(admittedAt) ~= 'number' or P.timerElapsed(now, admittedAt) < lane.admissionGraceMs then return end
        local healthOk, rawHealth = pcall(GetEntityHealth, ped)
        local alive = healthOk and type(rawHealth) == 'number' and rawHealth > 100
        local function exempt(detection) LPH_ATTRIBUTES(PRESET(FAST))
            return bypassed(src, detection, now) or P.hasClientReportActionWindow(src, detection)
        end
        local function truthy(ok, value) LPH_ATTRIBUTES(PRESET(FAST)) return ok and (value == true or value == 1) end

        if healthOk and activeFor(src, 'AntiSelfRevive', now) then
            serverLaneState.observeRevive(src, ped, now, rawHealth)
        elseif lane.revive[src] then
            lane.revive[src] = nil
        end

        if activeFor(src, 'AntiReplicatedPlayerFlags', now) then
            local function judgeFlag(laneName, reason, signal, detection, first, second) LPH_ATTRIBUTES(PRESET(FAST))
                local unexplained = alive and signal and not exempt(detection)
                local holderReason
                if unexplained then
                    local held
                    held, holderReason = P.clientHolderExcuses(src, laneName, now)
                    unexplained = not held
                end
                if P.observeTelemetryDivergence(src, laneName, unexplained, now, lane.flagSpanMs, ped) then
                    if DEV then
                        local details
                        if laneName == 'replicated-invincible' then
                            details = ('invincible=%s sceneHeld=%s'):format(tostring(first), tostring(second))
                        elseif laneName == 'replicated-superjump' then
                            details = 'superJump=' .. tostring(first)
                        else
                            details = ('weaponModifier=%s meleeModifier=%s'):format(tostring(first), tostring(second))
                        end
                        logPlayerDev(src, ('replicated player flags %s: %s holder=%s'):format(
                            reason:match('V%d+'), details, tostring(holderReason or 'unresolved')
                        ))
                    end
                    ban(src, 'AntiReplicatedPlayerFlags', reason)
                end
            end
            local parked = serverLaneState.sceneHeld(ped, false)
            local invincible = alive and not parked and truthy(pcall(GetPlayerInvincible, src))
            judgeFlag('replicated-invincible', 'Player tried to use replicated player flags (V181)',
                invincible, 'AntiInvincible', invincible, parked)
            local superJump = alive and truthy(pcall(IsPlayerUsingSuperJump, src))
            judgeFlag('replicated-superjump', 'Player tried to use replicated player flags (V182)',
                superJump, 'AntiSuperJump', superJump)
            local weaponOk, weaponModifier = pcall(GetPlayerWeaponDamageModifier, src)
            local meleeOk, meleeModifier = pcall(GetPlayerMeleeWeaponDamageModifier, src)
            local weapon = weaponOk and tonumber(weaponModifier) or nil
            local melee = meleeOk and tonumber(meleeModifier) or nil
            local boosted = (weapon ~= nil and weapon > lane.damageModifierCeiling and weapon < math.huge)
                or (melee ~= nil and melee > lane.damageModifierCeiling and melee < math.huge)
            judgeFlag('replicated-damage-modifier', 'Player tried to use replicated player flags (V183)',
                boosted, 'AntiWeaponDamagesModifier', weapon, melee)
        end

        local freeCamOk, inFreeCam = pcall(IsPlayerInFreeCamMode, src)
        local freeCam = truthy(freeCamOk, inFreeCam)
        if activeFor(src, 'AntiReplicatedFreeCam', now) then
            local focusOk, focus = pcall(GetPlayerFocusPos, src)
            local distance = 0.0
            if freeCam and focusOk and focus and (focus.x ~= 0.0 or focus.y ~= 0.0) then
                distance = #(focus - GetEntityCoords(ped))
            end
            local away = alive and distance > lane.freeCamDistance
                and not exempt('AntiFreeCam') and not exempt('AntiSpectate')
                and not serverLaneState.sceneHeld(ped, true)
                and not P.clientHolderExcuses(src, 'replicated-freecam', now)
            if P.observeTelemetryDivergence(src, 'replicated-freecam', away, now, lane.freeCamSpanMs) then
                ban(src, 'AntiReplicatedFreeCam', 'Player tried to use replicated free cam (V184)')
            end
        end

        if activeFor(src, 'AntiReplicatedInvisible', now) then
            local visibleOk, visible = pcall(IsEntityVisible, ped)
            local invisible = visibleOk and (visible == false or visible == 0)
            local posOk, pos = pcall(GetEntityCoords, ped)
            local last = lane.invisiblePos[src]
            local moving = false
            if posOk and pos ~= nil then
                if type(last) == 'table' and last.ped == ped then
                    local elapsed = math.max(0.001, P.timerElapsed(now, last.at) / 1000)
                    moving = #(pos - last.pos) / elapsed > lane.invisibleMinRate
                end
                lane.invisiblePos[src] = { ped = ped, pos = pos, at = now }
            else
                lane.invisiblePos[src] = nil
            end
            local vehicleOk, vehicle = pcall(GetVehiclePedIsIn, ped, false)
            local onFoot = vehicleOk and vehicle == 0
            local parentOk, parent = pcall(GetEntityAttachedTo, ped)
            local ridingPlayer = parentOk and type(parent) == 'number' and parent ~= 0
                and IsPedAPlayer(parent)
            local different = invisible and alive and ((onFoot and moving) or ridingPlayer)
                and not exempt('Invisible')
                and not P.clientHolderExcuses(src, 'replicated-invisible', now)
            if P.observeTelemetryDivergence(src, 'replicated-invisible', different, now, lane.invisibleSpanMs) then
                ban(src, 'AntiReplicatedInvisible', ridingPlayer
                    and 'Player tried to use replicated invisible (V285)'
                    or 'Player tried to use replicated invisible (V286)')
            end
        elseif lane.invisiblePos[src] then
            lane.invisiblePos[src] = nil
        end

        if activeFor(src, 'AntiSkipStateSpoof', now) then
            local live = clientLiveState[src]
            if type(live) == 'table' and lane.skipJudged[src] ~= live then
                lane.skipJudged[src] = live
                local before, after = live.previousSkip, live.skip
                local claimed = type(before) == 'table' and type(after) == 'table'
                    and ((before.cutscene and after.cutscene and 'cutscene')
                        or (before.playerSwitch and after.playerSwitch and 'player switch')
                        or (before.spectator and after.spectator and 'spectator mode'))
                if claimed and alive
                    and type(live.previousHitAt) == 'number' and type(live.previousReceivedAt) == 'number'
                    and P.timerElapsed(live.receivedAt, live.previousReceivedAt) <= lane.skipClaimGapMs
                    and P.timerElapsed(live.receivedAt, live.previousHitAt) >= lane.skipHitMarginMs
                then
                    local confirmed, count = strikeState(foreignEntityEventStrikes, src, 'skip-state-spoof',
                        lane.skipStrikes, lane.skipWindowMs)
                    logPlayerDev(src, ('hit a ped with a hand weapon while reporting a %s %d/%d'):format(
                        claimed, count, lane.skipStrikes
                    ))
                    if confirmed then
                        ban(src, 'AntiSkipStateSpoof', 'Player tried to use skip state spoof (V185)')
                    end
                end
            end
        end

        do
            local live = clientLiveState[src]
            local skip = type(live) == 'table' and live.skip or nil
            local fresh = type(skip) == 'table' and type(live.receivedAt) == 'number'
                and P.timerElapsed(now, live.receivedAt) <= lane.skipClaimFreshMs
            local vehicleOk, vehicle = pcall(GetVehiclePedIsIn, ped, false)
            local anyOk, anyVehicle = pcall(IsPedInAnyVehicle, ped, false)
            local onFoot = vehicleOk and anyOk and vehicle == 0 and anyVehicle ~= true and anyVehicle ~= 1
            if activeFor(src, 'AntiVehicleStateSpoof', now) then
                local different = fresh and skip.inVehicle == true and onFoot and alive
                if P.observeTelemetryDivergence(src, 'vehicle-claim', different, now, lane.skipClaimSpanMs) then
                    ban(src, 'AntiVehicleStateSpoof', 'Player tried to use vehicle state spoof (V186)')
                end
            end
            if activeFor(src, 'AntiDeathStateSpoof', now) then
                local different = fresh and skip.dead == true and healthOk and type(rawHealth) == 'number'
                    and rawHealth > 101
                if P.observeTelemetryDivergence(src, 'death-claim', different, now, lane.skipClaimSpanMs) then
                    ban(src, 'AntiDeathStateSpoof', 'Player tried to use death state spoof (V187)')
                end
            end
            if activeFor(src, 'AntiSwimStateSpoof', now) then
                local swimmingOk, swimming = pcall(IsPedSwimming, ped)
                local different = fresh and skip.swimming == true and swimmingOk
                    and swimming ~= true and swimming ~= 1 and onFoot and alive
                if P.observeTelemetryDivergence(src, 'swim-claim', different, now, lane.skipClaimSpanMs) then
                    ban(src, 'AntiSwimStateSpoof', 'Player tried to use swim state spoof (V188)')
                end
            end
            if activeFor(src, 'AntiModelStateSpoof', now) then
                local claimed = fresh and type(skip.model) == 'number'
                    and type(live.previousSkip) == 'table' and live.previousSkip.model == skip.model
                    and skip.model or nil
                local modelOk, model = pcall(GetEntityModel, ped)
                local serverModel = modelOk and type(model) == 'number' and model % 4294967296 or nil
                local different = claimed ~= nil and serverModel ~= nil and serverModel ~= claimed and alive
                if P.observeTelemetryDivergence(src, 'model-claim', different, now, lane.skipClaimSpanMs) then
                    ban(src, 'AntiModelStateSpoof', 'Player tried to use model state spoof (V189)')
                end
            end
            if activeFor(src, 'AntiAttachStateSpoof', now) then
                local parentOk, parent = pcall(GetEntityAttachedTo, ped)
                local different = fresh and skip.attached == true and parentOk and parent == 0 and onFoot and alive
                if P.observeTelemetryDivergence(src, 'attach-claim', different, now, lane.skipClaimSpanMs) then
                    ban(src, 'AntiAttachStateSpoof', 'Player tried to use attach state spoof (V190)')
                end
            end
        end

        local live = clientLiveState[src]
        local claim = type(live) == 'table' and live.camRot or nil
        if not claim or type(live.receivedAt) ~= 'number'
            or P.timerElapsed(now, live.receivedAt) > P.telemetryClaimLimits.freshMs
        then
            return
        end
        local previous = lane.camera[src]
        local epoch = P.connectionEpochs[src]
        if previous and previous.epoch == epoch and previous.receivedAt == live.receivedAt then return end
        local rotOk, rotation = pcall(GetPlayerCameraRotation, src)
        if not rotOk or not rotation then return end
        local rawServerPitch = math.deg(rotation.x)
        local serverPitch, serverHeading = rawServerPitch - 90.0, math.deg(rotation.z)
        local function angle(a, b) LPH_ATTRIBUTES(PRESET(FAST)) return math.abs((a - b + 180) % 360 - 180) end
        local sample = {
            epoch = epoch, receivedAt = live.receivedAt, claimX = claim.x, claimZ = claim.z,
            serverPitch = serverPitch, serverHeading = serverHeading,
            loggedAt = previous and previous.epoch == epoch and previous.loggedAt or nil,
        }
        lane.camera[src] = sample
        if DEV and (sample.loggedAt == nil or P.timerElapsed(now, sample.loggedAt) >= lane.cameraLogIntervalMs) then
            sample.loggedAt = now
            local headingOk, pedHeading = pcall(GetEntityHeading, ped)
            logPlayerDev(src, ('camera anti-spoof sample client pitch=%.1f heading=%.1f server pitch=%.1f (raw %.1f) heading=%.1f ped heading=%.1f scriptCam=%s freeCam=%s'):format(
                claim.x, claim.z, serverPitch, rawServerPitch, serverHeading, headingOk and tonumber(pedHeading) or -1,
                tostring(claim.scriptCam), tostring(freeCam)
            ))
        end
        if not activeFor(src, 'AntiTelemetrySpoof', now) then return end
        local stable = previous and previous.epoch == epoch
            and angle(claim.z, previous.claimZ) <= lane.cameraStableDegrees
            and math.abs(claim.x - previous.claimX) <= lane.cameraStableDegrees
            and angle(serverHeading, previous.serverHeading) <= lane.cameraStableDegrees
            and math.abs(serverPitch - previous.serverPitch) <= lane.cameraStableDegrees
        local vehicleOk, vehicle = pcall(GetVehiclePedIsIn, ped, false)
        local different = stable and alive and not claim.scriptCam and not freeCam
            and vehicleOk and vehicle == 0 and not exempt('AntiFreeCam')
            and (angle(claim.z, serverHeading) > lane.cameraDivergenceDegrees
                or math.abs(claim.x - serverPitch) > lane.cameraDivergenceDegrees)
        if P.observeTelemetryDivergence(src, 'camera-spoof', different, now, lane.cameraSpanMs) then
            ban(src, 'AntiTelemetrySpoof', 'Player tried to use telemetry spoof (V191)')
        end
    end

    function serverLaneState.sceneHeld(ped, needHidden) LPH_ATTRIBUTES(PRESET(FAST))
        local frozenOk, frozen = pcall(IsEntityPositionFrozen, ped)
        if not (frozenOk and (frozen == true or frozen == 1)) then return false end
        if needHidden then
            local visibleOk, visible = pcall(IsEntityVisible, ped)
            if not (visibleOk and (visible == false or visible == 0)) then return false end
        end
        local weaponOk, weapon = pcall(GetSelectedPedWeapon, ped)
        if weaponOk and type(weapon) == 'number' and weapon % 4294967296 ~= 0
            and weapon % 4294967296 ~= WailsSessionSecurityPrivate.unarmedWeaponHash
        then
            return false
        end
        return true
    end

    function serverLaneState.armoredVehicle(vehicle)
        local lane = serverLaneState
        local set = lane.armoredModelSet
        if not set then
            set = {}
            for _, name in ipairs(lane.armoredModelNames) do
                local hashOk, hash = pcall(GetHashKey, name)
                if hashOk and type(hash) == 'number' then set[hash % 4294967296] = true end
            end
            lane.armoredModelSet = set
        end
        local modelOk, model = pcall(GetEntityModel, vehicle)
        return modelOk and type(model) == 'number' and set[model % 4294967296] == true
    end

    function WailsSessionSecurityPrivate.describeBanScene(src, detectionType, reason)
        if not DEV then return end
        local ped = GetPlayerPed(src)
        if not ped or ped == 0 then return end
        local function read(fn, ...)
            local ok, value = pcall(fn, ...)
            if not ok then return '?' end
            if type(value) == 'number' then
                if value == math.floor(value) then return ('%.0f'):format(value) end
                return ('%.2f'):format(value)
            end
            return tostring(value)
        end
        local freeCamText = '-'
        local freeOk, freeCam = pcall(IsPlayerInFreeCamMode, src)
        if freeOk and (freeCam == true or freeCam == 1) then
            local focusOk, focus = pcall(GetPlayerFocusPos, src)
            local posOk, pedPosition = pcall(GetEntityCoords, ped)
            freeCamText = (focusOk and posOk and focus and pedPosition)
                and ('%.0fm'):format(#(focus - pedPosition)) or '?'
        end
        local vehicleOk, vehicle = pcall(GetVehiclePedIsIn, ped, false)
        local nowOk, now = pcall(GetGameTimer)
        local admittedAt = WailsSessionSecurityPrivate.admittedAt[src]
        local sinceAdmission = (nowOk and type(admittedAt) == 'number')
            and ('%dms'):format(WailsSessionSecurityPrivate.timerElapsed(now, admittedAt)) or '-'
        local code = type(reason) == 'string' and reason:match('%((V%d+)') or '-'
        logPlayerDev(src, ('scene at ban: type=%s code=%s frozen=%s visible=%s collisionOff=%s weapon=%s invincible=%s '
            .. 'superJump=%s health=%s speed=%s bucket=%s freeCamDistance=%s weaponModifier=%s meleeModifier=%s inVehicle=%s attachedTo=%s '
            .. 'sinceAdmission=%s'):format(
            tostring(detectionType), code, read(IsEntityPositionFrozen, ped), read(IsEntityVisible, ped),
            read(GetEntityCollisionDisabled, ped), read(GetSelectedPedWeapon, ped), read(GetPlayerInvincible, src),
            read(IsPlayerUsingSuperJump, src),
            read(GetEntityHealth, ped), read(GetEntitySpeed, ped), read(GetPlayerRoutingBucket, src), freeCamText,
            read(GetPlayerWeaponDamageModifier, src), read(GetPlayerMeleeWeaponDamageModifier, src),
            vehicleOk and tostring(vehicle ~= 0) or '?',
            read(GetEntityAttachedTo, ped), sinceAdmission
        ))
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

    CreateThread(function() LPH_ATTRIBUTES(PRESET(FAST))
        local lastMovementAt = 0
        local nextMovementDelayMs = math.random(850, 1150)
        while true do
            Wait(500)
            local revision = WailsSessionSecurityPrivate.detectionConfigRevision
            if observedConfigRevision ~= revision then
                rateWindows = {}
                entityCounts = {}
                invincibleShots = {}
                spoofedBulletStrikes = {}
                projectileOwnerStrikes = {}
                weaponBlacklistStrikes = {}
                burnPlayerStrikes = {}
                foreignEntityEventStrikes = {}
                serverLaneState.camera = {}
                serverLaneState.killCamera = {}
                serverLaneState.blink = {}
                serverLaneState.invisiblePos = {}
                serverLaneState.attachStruck = {}
                serverLaneState.jackSeats = {}
                serverLaneState.clipJudged = {}
                serverLaneState.skipJudged = {}
                serverLaneState.vehicleHits = {}
                spoofedBulletChallengeSequences = {}
                weaponHistory = {}
                trustedMovement = {}
                serverMovementStrikes = {}
                pedIdentityStrikes = {}
                soundDedup = {}
                bypassScopeCache = {}
                observedConfigRevision = revision
            end
            serverLaneState.syncStateBagWatch()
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
                        pcall(WailsSessionSecurityPrivate.recordVictimHistory, src, ped, now)
                        local heldWeaponActive = activeFor(src, 'AntiWeaponSpawner', now)
                        local weaponSpoofActive = activeFor(src, 'AntiWeaponSpoof', now)
                        if heldWeaponActive or weaponSpoofActive or activeFor(src, 'AntiSpoofedBullets', now) then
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
                            local heldRecord = weaponHistory[src]
                            if (heldWeaponActive or weaponSpoofActive)
                                and heldRecord.connectionEpoch == WailsSessionSecurityPrivate.connectionEpochs[src]
                            then
                                local observedOk, mismatch = pcall(
                                    WailsSessionSecurityPrivate.observeHeldWeaponClaim,
                                    src,
                                    heldRecord.current,
                                    heldRecord.changedAt,
                                    now
                                )
                                if observedOk and type(mismatch) == 'table' then
                                    local vehicleOk, vehicle = pcall(GetVehiclePedIsIn, ped, false)
                                    local anyOk, anyVehicle = pcall(IsPedInAnyVehicle, ped, false)
                                    local healthOk, health = pcall(GetEntityHealth, ped)
                                    local serverOnFoot = vehicleOk and anyOk and vehicle == 0
                                        and anyVehicle ~= true and anyVehicle ~= 1
                                    local serverAlive = healthOk and type(health) == 'number' and health > 101
                                    local judgedOk, spawnerBanned = false, false
                                    if heldWeaponActive then
                                        judgedOk, spawnerBanned = pcall(
                                            WailsSessionSecurityPrivate.judgeHeldWeaponMismatch,
                                            src,
                                            mismatch,
                                            serverOnFoot,
                                            serverAlive
                                        )
                                    end
                                    if weaponSpoofActive and not (judgedOk and spawnerBanned == true) then
                                        pcall(WailsSessionSecurityPrivate.judgeWeaponSpoof, src, mismatch, serverOnFoot, serverAlive)
                                    end
                                end
                            end
                        end
                        if activeFor(src, 'AntiRemoteKill', now) or activeFor(src, 'AntiAimlessHits', now) then
                            local rotOk, rotation = pcall(GetPlayerCameraRotation, src)
                            if rotOk and rotation then
                                local epoch = WailsSessionSecurityPrivate.connectionEpochs[src]
                                local record = serverLaneState.killCamera[src]
                                if not record or record.epoch ~= epoch then
                                    record = { epoch = epoch }
                                    serverLaneState.killCamera[src] = record
                                end
                                record.previousHeading, record.previousAt = record.heading, record.at
                                record.heading, record.at = math.deg(rotation.z), now
                                record.previousPitch = record.pitch
                                record.pitch = math.deg(rotation.x) - serverLaneState.cameraPitchOffset
                            end
                        end
                        if activeFor(src, 'AntiBlinkTeleport', now) then
                            local blinkOk, blinkError = pcall(serverLaneState.sampleBlink, src, ped, now)
                            if not blinkOk then logDev('blink sampler failed: ' .. tostring(blinkError)) end
                        elseif serverLaneState.blink[src] then
                            serverLaneState.blink[src] = nil
                        end
                        if activeFor(src, 'AntiTaskSpam', now) then
                            local spamOk, spamError = pcall(serverLaneState.sampleTaskSpam, src, ped, now)
                            if not spamOk then logDev('task spam sampler failed: ' .. tostring(spamError)) end
                        elseif serverLaneState.taskSpam[src] then
                            serverLaneState.taskSpam[src] = nil
                        end
                        if DEV then
                            local jackOk, jackError = pcall(serverLaneState.logRemoteJack, src, ped, now)
                            if not jackOk then logDev('jack logger failed: ' .. tostring(jackError)) end
                        end
                        if sampleMovement and activeFor(src, 'WeaponBlacklist', now) then
                            local heldOk, held = pcall(GetSelectedPedWeapon, ped)
                            local listed, listedName = false, nil
                            if heldOk and type(held) == 'number' and held ~= 0 then
                                listed, listedName = policyHashContains('BlackListedWeapons', held)
                            end
                            if listed then
                                local confirmed, evidence = strikeState(
                                    weaponBlacklistStrikes, src, 'held', 3, 15000
                                )
                                logPlayerDev(src, ('server-side blacklisted weapon %s held %d/3'):format(
                                    tostring(listedName or held),
                                    evidence
                                ))
                                if confirmed then
                                    ban(src, 'WeaponBlacklist', ('Player tried to use blacklisted weapon (V192): %s'):format(tostring(listedName or held)))
                                end
                            elseif weaponBlacklistStrikes[src] then
                                weaponBlacklistStrikes[src]['held'] = nil
                            end
                        end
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
                                        ban(src, 'AntiPedModelChange', 'Player tried to change ped model (V193)')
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
                                        ban(src, 'AntiPedModelChange', 'Player tried to change ped model (V194)')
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
                        local healthTelemetryActive = activeFor(src, 'AntiInfiniteRefill', now)
                        local slowNoClipActive = noClipActive
                        if sampleMovement
                            and (teleportActive or speedHackActive or noClipActive or healthTelemetryActive
                                or slowNoClipActive
                                or activeFor(src, 'AntiReplicatedFastRun', now)
                                or activeFor(src, 'AntiNativeHookSpoof', now))
                        then
                            local current = readTrustedPlayerState(src)
                            local previous = trustedMovement[src]
                            if not current or current.status ~= 'ON_FOOT'
                                or current.health <= 0 or not previous
                                or previous.connectionEpoch ~= current.connectionEpoch
                                or previous.ped ~= current.ped or previous.status ~= 'ON_FOOT'
                            then
                                local warpedIntoForeignVehicle = false
                                local boardedNearby = false
                                if current and previous and teleportActive
                                    and current.status == 'IN_VEHICLE' and previous.status == 'ON_FOOT'
                                    and previous.connectionEpoch == current.connectionEpoch
                                    and previous.ped == current.ped
                                then
                                    local wx = current.position.x - previous.position.x
                                    local wy = current.position.y - previous.position.y
                                    local wz = current.position.z - previous.position.z
                                    local warpDistance = math.sqrt(wx * wx + wy * wy + wz * wz)
                                    local warpElapsed = math.min(2.0, math.max(0.001,
                                        WailsSessionSecurityPrivate.timerElapsed(now, previous.sampledAt) / 1000))
                                    local vehicleSpeed = current.vehicle and type(current.vehicle.speed) == 'number'
                                        and math.abs(current.vehicle.speed) or 0.0
                                    local pedSpeed = type(previous.speed) == 'number' and math.abs(previous.speed) or 0.0
                                    if warpDistance > math.max(10.0, math.min(math.max(vehicleSpeed, pedSpeed), 90.0) * warpElapsed + 10.0)
                                        and not WailsSessionSecurityPrivate.hasActionGrant(src, 'movement')
                                    then
                                        local vehicleOk, vehicle = pcall(GetVehiclePedIsIn, current.ped, false)
                                        local victim = vehicleOk
                                            and serverLaneState.foreignVehicleVictim(vehicle, src, current.ped, true) or nil
                                        if victim then
                                            local boardedOk, boarded = pcall(
                                                serverLaneState.boardedNearVehicle, src, current.ped, vehicle, now
                                            )
                                            local sampleGapMs = WailsSessionSecurityPrivate.timerElapsed(now, previous.sampledAt)
                                            if boardedOk and boarded == true then
                                                boardedNearby = true
                                                logPlayerDev(src, ('boarded a moving vehicle of player %s, %.0fm since the last sample'):format(
                                                    tostring(victim), warpDistance
                                                ))
                                            elseif not boardedOk or sampleGapMs > serverLaneState.warpStallMs then
                                                logPlayerDev(src, ('vehicle warp of %.0fm not judged (%s)'):format(
                                                    warpDistance, boardedOk and 'sample gap' or 'history unreadable'
                                                ))
                                            else
                                                warpedIntoForeignVehicle = true
                                                ban(src, 'Teleport', 'Player tried to teleport (V195)')
                                            end
                                        end
                                    end
                                end
                                if current and previous and teleportActive and not warpedIntoForeignVehicle
                                    and not boardedNearby
                                    and (current.status == 'IN_VEHICLE' or previous.status == 'IN_VEHICLE')
                                    and (current.status == 'IN_VEHICLE' or current.status == 'ON_FOOT')
                                    and (previous.status == 'IN_VEHICLE' or previous.status == 'ON_FOOT')
                                    and previous.connectionEpoch == current.connectionEpoch
                                    and previous.ped == current.ped
                                then
                                    local function fastest(state) LPH_ATTRIBUTES(PRESET(FAST))
                                        local pedSpeed = type(state.speed) == 'number' and math.abs(state.speed) or 0.0
                                        local carSpeed = state.vehicle and type(state.vehicle.speed) == 'number'
                                            and math.abs(state.vehicle.speed) or 0.0
                                        return math.max(pedSpeed, carSpeed)
                                    end
                                    local jx = current.position.x - previous.position.x
                                    local jy = current.position.y - previous.position.y
                                    local jz = current.position.z - previous.position.z
                                    local jump = math.sqrt(jx * jx + jy * jy + jz * jz)
                                    local jumpElapsed = math.min(5.0, math.max(0.001,
                                        WailsSessionSecurityPrivate.timerElapsed(now, previous.sampledAt) / 1000))
                                    local speed = math.min(250.0, math.max(fastest(previous), fastest(current)))
                                    if jump > math.max(50.0, speed * jumpElapsed * 1.5 + 25.0)
                                        and not WailsSessionSecurityPrivate.hasActionGrant(src, 'movement')
                                    then
                                        local carOk, car = pcall(GetVehiclePedIsIn, current.ped, false)
                                        local attachedOk, attachedTo = false, 0
                                        if carOk and type(car) == 'number' and car ~= 0 then
                                            attachedOk, attachedTo = pcall(GetEntityAttachedTo, car)
                                        else
                                            attachedOk = carOk
                                        end
                                        if attachedOk and attachedTo == 0
                                            and not WailsSessionSecurityPrivate.consumeClientMovementWitness(src, current.position)
                                        then
                                            local threshold = Wails.RuntimeSettings.TeleportDetectionThreshold or 2
                                            local confirmed, count = strikeState(serverMovementStrikes, src, 'teleport', threshold, 8000)
                                            local longConfirmed, longCount = strikeState(
                                                serverMovementStrikes, src, 'teleport-long', math.max(4, threshold + 1), 120000
                                            )
                                            logPlayerDev(src, ('%s -> %s jump of %.0fm at %.0fm/s %d/%d'):format(
                                                previous.status, current.status, jump, speed, count, threshold
                                            ))
                                            if confirmed then
                                                ban(src, 'Teleport', 'Player tried to teleport (V196)')
                                            elseif longConfirmed then
                                                ban(src, 'Teleport', 'Player tried to teleport (V197)')
                                            end
                                        end
                                    end
                                end
                                if current then
                                    current.noClipOnFootStableSince = current.status == 'ON_FOOT'
                                        and current.vehicleStateKnown == true and now or nil
                                end
                                trustedMovement[src] = current
                                local teleportStrike = serverMovementStrikes[src] and serverMovementStrikes[src].teleport
                                serverMovementStrikes[src] = teleportStrike and { teleport = teleportStrike } or nil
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
                                local admittedAt = WailsSessionSecurityPrivate.admittedAt[src]
                                local pastAdmissionGrace = type(admittedAt) ~= 'number'
                                    or WailsSessionSecurityPrivate.timerElapsed(now, admittedAt) >= 10000
                                local noClipStableOnFoot =
                                    type(current.noClipOnFootStableSince) == 'number'
                                    and WailsSessionSecurityPrivate.timerElapsed(
                                        now,
                                        current.noClipOnFootStableSince
                                    ) >= 3000
                                    and pastAdmissionGrace
                                local elapsedMs = WailsSessionSecurityPrivate.timerElapsed(now, previous.sampledAt)
                                local elapsed = math.max(0.001, elapsedMs / 1000)
                                local dx = current.position.x - previous.position.x
                                local dy = current.position.y - previous.position.y
                                local dz = current.position.z - previous.position.z
                                local distance = math.sqrt(dx * dx + dy * dy + dz * dz)
                                local movementRate = distance / elapsed
                                local descending = dz < -1.5
                                local fallVelocityObserved = descending
                                    and ((type(current.verticalVelocity) == 'number'
                                            and current.verticalVelocity < -1.5)
                                        or (type(previous.verticalVelocity) == 'number'
                                            and previous.verticalVelocity < -1.5))
                                local descentVelocityInconclusive = descending and not fallVelocityObserved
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
                                local horizontalDistance = math.sqrt(dx * dx + dy * dy)
                                local descentIsFallShaped = fallVelocityObserved
                                    or (descentVelocityInconclusive
                                        and math.abs(dz) >= horizontalDistance)
                                local teleportCandidate = teleportActive
                                    and distance > teleportAllowedDistance
                                    and not descentIsFallShaped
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
                                local fastRunCandidate = noClipStableOnFoot
                                    and not (fallVelocityObserved or descentVelocityInconclusive)
                                    and horizontalDistance / elapsed >= serverLaneState.fastRunLowRate
                                    and activeFor(src, 'AntiReplicatedFastRun', now)
                                    and (horizontalDistance / elapsed >= serverLaneState.fastRunMinRate
                                        or not WailsSessionSecurityPrivate.clientSprintWitnessRecent(
                                            src, serverLaneState.fastRunWitnessMs
                                        ))
                                    and serverLaneState.fastRunUnexplained(current.ped)
                                local slowNoClipSignal = nil
                                if slowNoClipActive and noClipStableOnFoot and not fallVelocityObserved
                                    and movementRate >= serverLaneState.slowNoClipMinRate
                                then
                                    slowNoClipSignal = serverLaneState.slowNoClipSignal(current.ped)
                                    if slowNoClipSignal and (not serverLaneState.fastRunUnexplained(current.ped)
                                        or WailsSessionSecurityPrivate.clientMovementWitnessRecent(
                                            src, serverLaneState.slowNoClipWitnessMs, current.position
                                        ))
                                    then
                                        slowNoClipSignal = nil
                                    end
                                    if slowNoClipSignal and WailsSessionSecurityPrivate.clientHolderExcuses(
                                        src, slowNoClipSignal == 'frozen' and 'slow-noclip-frozen' or 'slow-noclip-collision', now
                                    ) then
                                        slowNoClipSignal = nil
                                    end
                                end
                                local slowNoClipCandidate = slowNoClipSignal ~= nil
                                local movementCandidate = teleportCandidate or speedCandidate
                                    or verticalNoClipCandidate or horizontalNoClipCandidate
                                    or fastRunCandidate or slowNoClipCandidate
                                local granted = movementCandidate
                                    and WailsSessionSecurityPrivate.hasActionGrant(src, 'movement')
                                if granted then
                                    serverMovementStrikes[src] = nil
                                elseif teleportCandidate then
                                    if not WailsSessionSecurityPrivate.consumeClientMovementWitness(src, current.position) then
                                        local threshold = Wails.RuntimeSettings.TeleportDetectionThreshold or 2
                                        local confirmed = strikeState(serverMovementStrikes, src, 'teleport', threshold, 8000)
                                        local longConfirmed, longCount = strikeState(
                                            serverMovementStrikes, src, 'teleport-long', math.max(4, threshold + 1), 120000
                                        )
                                        if confirmed then
                                            ban(src, 'Teleport', 'Player tried to teleport (V198)')
                                        elseif longConfirmed then
                                            ban(src, 'Teleport', 'Player tried to teleport (V199)')
                                        end
                                    end
                                end
                                if not granted and speedCandidate then
                                    local confirmed = strikeState(serverMovementStrikes, src, 'speed', 4, 8000)
                                    if confirmed then
                                        ban(src, 'SpeedHack', 'Player tried to use speed hack (V200)')
                                    end
                                elseif not granted and serverMovementStrikes[src] then
                                    serverMovementStrikes[src].speed = nil
                                end
                                if fallVelocityObserved or descentVelocityInconclusive then
                                    if serverMovementStrikes[src] then
                                        serverMovementStrikes[src].noclip = nil
                                    end
                                elseif not granted and verticalNoClipCandidate then
                                    local confirmed = strikeState(serverMovementStrikes, src, 'noclip', 3, 10000)
                                    if confirmed then
                                        ban(src, 'NoClip', 'Player tried to use noclip (V201)')
                                    end
                                elseif not granted and serverMovementStrikes[src] then
                                    serverMovementStrikes[src].noclip = nil
                                end
                                if not granted and fastRunCandidate then
                                    local confirmed = strikeState(serverMovementStrikes, src, 'fast-run',
                                        serverLaneState.fastRunStrikes, serverLaneState.fastRunWindowMs)
                                    if confirmed then
                                        ban(src, 'AntiReplicatedFastRun', 'Player tried to use replicated fast run (V202)')
                                    end
                                elseif not granted and serverMovementStrikes[src] then
                                    serverMovementStrikes[src]['fast-run'] = nil
                                end
                                if not granted and slowNoClipCandidate then
                                    local confirmed = strikeState(serverMovementStrikes, src, 'slow-noclip',
                                        serverLaneState.slowNoClipStrikes, serverLaneState.slowNoClipWindowMs)
                                    if confirmed then
                                        ban(src, 'NoClip', 'Player tried to use noclip (V203)')
                                    end
                                elseif not granted and serverMovementStrikes[src] then
                                    serverMovementStrikes[src]['slow-noclip'] = nil
                                end
                                if not granted and horizontalNoClipCandidate then
                                    local confirmed = strikeState(serverMovementStrikes, src, 'noclip-horizontal', 3, 10000)
                                    if confirmed then
                                        ban(src, 'NoClip', 'Player tried to use noclip (V204)')
                                    end
                                elseif not granted and serverMovementStrikes[src] then
                                    serverMovementStrikes[src]['noclip-horizontal'] = nil
                                end
                                current.sampledAt = now
                                trustedMovement[src] = current
                            end
                            if current and current.sampledAt == nil then current.sampledAt = now end
                            if current and current.status == 'IN_VEHICLE' and current.vehicle
                                and current.vehicle.position
                                and previous and previous.connectionEpoch == current.connectionEpoch
                                and previous.ped == current.ped and previous.status == 'IN_VEHICLE'
                                and previous.vehicle and previous.vehicle.position
                            then
                                current.vehicleNoClipStableSince =
                                    type(previous.vehicleNoClipStableSince) == 'number'
                                    and previous.vehicleNoClipStableSince or now
                                local vehicleStable = WailsSessionSecurityPrivate.timerElapsed(
                                    now, current.vehicleNoClipStableSince
                                ) >= 3000
                                local vElapsed = math.max(
                                    0.001, WailsSessionSecurityPrivate.timerElapsed(now, previous.sampledAt) / 1000
                                )
                                local vdx = current.vehicle.position.x - previous.vehicle.position.x
                                local vdy = current.vehicle.position.y - previous.vehicle.position.y
                                local vdz = current.vehicle.position.z - previous.vehicle.position.z
                                local vDistance = math.sqrt(vdx * vdx + vdy * vdy + vdz * vdz)
                                local vRate = vDistance / vElapsed
                                local vehicleNoClipCandidate = noClipActive and vehicleStable
                                    and type(current.vehicle.speed) == 'number'
                                    and current.vehicle.speed < 1.5
                                    and vDistance > 10 and vRate > 12
                                if vehicleNoClipCandidate
                                    and WailsSessionSecurityPrivate.hasActionGrant(src, 'vehicle')
                                then
                                    if serverMovementStrikes[src] then
                                        serverMovementStrikes[src]['vehicle-noclip'] = nil
                                    end
                                elseif vehicleNoClipCandidate then
                                    local confirmed = strikeState(serverMovementStrikes, src, 'vehicle-noclip', 3, 10000)
                                    if confirmed then
                                        ban(src, 'NoClip', 'Player tried to use noclip (V205)')
                                    end
                                elseif serverMovementStrikes[src] then
                                    serverMovementStrikes[src]['vehicle-noclip'] = nil
                                end
                            elseif current then
                                current.vehicleNoClipStableSince = nil
                            end
                            if current then
                                local live = clientLiveState[src]
                                local liveFresh = type(live) == 'table' and type(live.receivedAt) == 'number'
                                    and WailsSessionSecurityPrivate.timerElapsed(now, live.receivedAt)
                                        <= WailsSessionSecurityPrivate.telemetryClaimLimits.freshMs
                                if speedHackActive then
                                    local speedDifferent = liveFresh and type(live.speed) == 'number'
                                        and current.status == 'ON_FOOT' and type(current.speed) == 'number'
                                        and current.speed > 8.0 and live.speed < 2.0
                                        and not WailsSessionSecurityPrivate.hasActionGrant(src, 'movement')
                                    if WailsSessionSecurityPrivate.observeTelemetryDivergence(src, 'speed', speedDifferent, now) then
                                        ban(src, 'SpeedHack', 'Player tried to use speed hack (V206)')
                                    end
                                    local vehicleSpeedDifferent = liveFresh and type(live.vehicle) == 'table'
                                        and type(live.vehicle.speed) == 'number'
                                        and current.status == 'IN_VEHICLE' and current.vehicle
                                        and type(current.vehicle.speed) == 'number'
                                        and current.vehicle.speed > 8.0 and live.vehicle.speed < 2.0
                                        and not WailsSessionSecurityPrivate.hasActionGrant(src, 'movement')
                                    if WailsSessionSecurityPrivate.observeTelemetryDivergence(src, 'vehicleSpeed', vehicleSpeedDifferent, now) then
                                        ban(src, 'SpeedHack', 'Player tried to use speed hack (V207)')
                                    end
                                end
                                if activeFor(src, 'AntiNativeHookSpoof', now) then
                                    local limits = WailsSessionSecurityPrivate.nativeHookSpoofLimits
                                    local pedZero = liveFresh and live.speed == 0
                                        and current.status == 'ON_FOOT' and type(current.speed) == 'number'
                                        and current.speed > limits.minServerSpeed
                                    local vehicleZero = liveFresh and type(live.vehicle) == 'table'
                                        and live.vehicle.speed == 0
                                        and current.status == 'IN_VEHICLE' and current.vehicle
                                        and type(current.vehicle.speed) == 'number'
                                        and current.vehicle.speed > limits.minServerSpeed
                                    if WailsSessionSecurityPrivate.observeTelemetryDivergence(
                                        src, 'hookedSpeed', pedZero or vehicleZero, now, limits.spanMs
                                    ) then
                                        ban(src, 'AntiNativeHookSpoof', 'Player tried to use native hook spoof (V208)')
                                    end
                                end
                                if teleportActive then
                                    local positionDifferent = liveFresh and type(live.position) == 'table'
                                        and current.status == 'ON_FOOT' and type(current.speed) == 'number'
                                        and current.speed < 2.0 and type(current.position) == 'table'
                                        and not WailsSessionSecurityPrivate.hasActionGrant(src, 'movement')
                                        and (function() LPH_ATTRIBUTES(PRESET(FAST))
                                            local dx = current.position.x - live.position.x
                                            local dy = current.position.y - live.position.y
                                            local dz = current.position.z - live.position.z
                                            return math.sqrt(dx * dx + dy * dy + dz * dz) > 40.0
                                        end)()
                                    if WailsSessionSecurityPrivate.observeTelemetryDivergence(src, 'position', positionDifferent, now) then
                                        ban(src, 'Teleport', 'Player tried to teleport (V209)')
                                    end
                                end
                                if healthTelemetryActive then
                                    local liveHealthNormalized = type(live) == 'table' and type(live.health) == 'number'
                                        and math.max(0, live.health - 100) or nil
                                    local healthDifferent = liveFresh and liveHealthNormalized ~= nil
                                        and current.status == 'ON_FOOT' and type(current.health) == 'number'
                                        and current.health < 30 and liveHealthNormalized > 70
                                        and not WailsSessionSecurityPrivate.hasActionGrant(src, 'protection')
                                    if WailsSessionSecurityPrivate.observeTelemetryDivergence(src, 'health', healthDifferent, now) then
                                        ban(src, 'AntiInfiniteRefill', 'Player tried to use infinite refill (V210)')
                                    end
                                end
                            end
                        end
                        if sampleMovement then
                            local laneOk, laneError = pcall(judgeReplicatedPlayerState, src, ped, now)
                            if not laneOk then logDev('replicated state lane failed: ' .. tostring(laneError)) end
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

    AddEventHandler('clearPedTasksEvent', function(sender, data)
        if type(data) ~= 'table' then return end
        sender = validPlayer(sender)
        if not sender or not activeFor(sender, 'AntiClearTasks') then return end
        local owner = foreignPlayerPed(sender, data.pedId)
        if not owner then return end
        if WailsSessionSecurityPrivate.consumeForeignTargetIntent(sender, 'tasks', owner) then return end
        CancelEvent()
        local function judge() ban(sender, 'AntiClearTasks', 'Player tried to clear tasks (V211)') end
        if not WailsSessionSecurityPrivate.deferForeignTargetVerdict(sender, 'tasks', owner, judge) then judge() end
    end)

    AddEventHandler('givePedScriptedTaskEvent', function(sender, data)
        if type(data) ~= 'table' then return end
        sender = validPlayer(sender)
        if not sender or not activeFor(sender, 'AntiPedTaskHijack') then return end
        local limits = pedTaskHijackLimits
        local owner = foreignPlayerPed(sender, data.entityNetId)
        if owner then
            CancelEvent()
            local confirmed, count = strikeState(
                foreignEntityEventStrikes, sender, 'player-task', limits.playerStrikes, limits.windowMs
            )
            logPlayerDev(sender, ('scripted task %s on foreign player %s %d/%d'):format(
                tostring(data.taskId), tostring(owner), count, limits.playerStrikes
            ))
            if confirmed then
                ban(sender, 'AntiPedTaskHijack', 'Player tried to hijack ped tasks (V212)')
            end
            return
        end
        if limits.aggressionTasks[tonumber(data.taskId)] ~= true then return end
        local netId = data.entityNetId
        local ped = type(netId) == 'number' and NetworkGetEntityFromNetworkId(netId) or 0
        if not ped or ped == 0 or not DoesEntityExist(ped) or GetEntityType(ped) ~= 1 then return end
        local npcOwner = NetworkGetEntityOwner(ped)
        if type(npcOwner) ~= 'number' or npcOwner <= 0 or npcOwner == sender then return end
        CancelEvent()
        local now = GetGameTimer()
        local playerState = foreignEntityEventStrikes[sender] or {}
        foreignEntityEventStrikes[sender] = playerState
        local window = playerState.npcTask
        if not window or now < window.startedAt or now - window.startedAt > limits.windowMs then
            window = { startedAt = now, peds = {}, count = 0 }
            playerState.npcTask = window
        end
        if not window.peds[netId] then
            window.peds[netId] = true
            window.count = window.count + 1
        end
        logPlayerDev(sender, ('cancelled aggression task %s on foreign NPC %s (%d distinct/%d)'):format(
            tostring(data.taskId), tostring(netId), window.count, limits.npcDistinctPedsForBan
        ))
        if window.count >= limits.npcDistinctPedsForBan then
            playerState.npcTask = nil
            ban(sender, 'AntiPedTaskHijack', 'Player tried to hijack ped tasks (V213)')
        end
    end)

    AddEventHandler('vehicleComponentControlEvent', function(sender, data)
        if type(data) ~= 'table' then return end
        sender = validPlayer(sender)
        if not sender or not activeFor(sender, 'AntiForeignNetEvents') then return end
        local owner = foreignPlayerPed(sender, data.pedGlobalId)
        if not owner then return end
        CancelEvent()
        local confirmed, count = strikeState(foreignEntityEventStrikes, sender, 'vehicle-component', 3, 10000)
        logPlayerDev(sender, ('vehicle component request on behalf of player %s %d/3'):format(tostring(owner), count))
        if confirmed then
            ban(sender, 'AntiForeignNetEvents', 'Player tried to trigger foreign net events (V214)')
        end
    end)

    AddEventHandler('giveWeaponEvent', function(sender, data)
        sender = validPlayer(sender)
        if not sender or type(data) ~= 'table' then return end
        local ped = type(data.pedId) == 'number' and NetworkGetEntityFromNetworkId(data.pedId) or 0
        local owner = ped ~= 0 and DoesEntityExist(ped) and IsPedAPlayer(ped)
            and NetworkGetEntityOwner(ped) or nil
        if owner and WailsSessionSecurityPrivate.hasActionGrant(owner, 'weapon') then return end
        if owner == tonumber(sender) and activeFor(sender, 'AntiWeaponSpawner') then
            CancelEvent()
            return ban(sender, 'AntiWeaponSpawner', 'Player tried to use weapon spawner (V215): ' .. tostring(data.weaponType))
        end
        if not activeFor(sender, 'GiveWeapon') then return end
        owner = foreignPlayerPed(sender, data.pedId)
        if not owner then return end
        if WailsSessionSecurityPrivate.consumeForeignTargetIntent(sender, 'give-weapon', owner) then return end
        CancelEvent()
        local function judge()
            ban(sender, 'GiveWeapon', ('Player tried to give weapon (V216): %s'):format(tostring(data.weaponType)))
        end
        if not WailsSessionSecurityPrivate.deferForeignTargetVerdict(sender, 'give-weapon', owner, judge) then judge() end
    end)

    local function handleRemoveWeapon(sender, data)
        if type(data) ~= 'table' then return end
        sender = validPlayer(sender)
        if not sender or not activeFor(sender, 'AntiRemoveWeapons') then return end
        local owner = foreignPlayerPed(sender, data.pedId)
        if not owner then return end
        if WailsSessionSecurityPrivate.consumeForeignTargetIntent(sender, 'remove-weapon', owner) then return end
        CancelEvent()
        local function judge() ban(sender, 'AntiRemoveWeapons', 'Player tried to remove weapons (V217)') end
        if not WailsSessionSecurityPrivate.deferForeignTargetVerdict(sender, 'remove-weapon', owner, judge) then judge() end
    end
    AddEventHandler('removeWeaponEvent', handleRemoveWeapon)
    AddEventHandler('removeAllWeaponsEvent', handleRemoveWeapon)

    AddEventHandler('startProjectileEvent', function(sender, data)
        sender = validPlayer(sender)
        if not sender or type(data) ~= 'table' then return end
        if enabled('AntiRemoteDetonation') then serverLaneState.recordProjectileLaunch(sender) end
        local projectileWhitelistActive = activeFor(sender, 'ProjectileWhitelist')
        local projectileLimiterActive = activeFor(sender, 'ProjectileLimiter')
        local projectileOwnerActive = activeFor(sender, 'AntiSpoofedBullets')
        local weaponHash = data.weaponHash
        local projectileAllowed = policyHashContains('WhiteListedProjectiles', weaponHash)
        if projectileWhitelistActive and not projectileAllowed then
            CancelEvent()
            return ban(sender, 'ProjectileWhitelist', 'Player tried to fire non-whitelisted projectile (V218): ' .. tostring(weaponHash))
        end
        if (projectileWhitelistActive or projectileLimiterActive or projectileOwnerActive)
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
                return ban(sender, 'ProjectileLimiter', 'Player tried to exceed projectile limit (V219)')
            end
        end
        if projectileOwnerActive and type(weaponHash) == 'number'
            and not WailsSessionSecurityPrivate.hasActionGrant(sender, 'weapon')
        then
            local senderPed = GetPlayerPed(sender)
            local onFootKnown = false
            if senderPed and senderPed ~= 0 and DoesEntityExist(senderPed) then
                local vehicleOk, vehicle = pcall(GetVehiclePedIsIn, senderPed, false)
                local anyOk, anyVehicle = pcall(IsPedInAnyVehicle, senderPed, false)
                if vehicleOk and anyOk and type(vehicle) == 'number' then
                    onFootKnown = vehicle == 0 and anyVehicle ~= true and anyVehicle ~= 1
                end
            else
                senderPed = nil
            end
            if senderPed and onFootKnown then
                local selectedOk, selected = pcall(GetSelectedPedWeapon, senderPed)
                if selectedOk and type(selected) == 'number' then
                    local normalizedSelected = selected < 0 and selected + 4294967296 or selected
                    local normalizedCarrier = weaponHash < 0 and weaponHash + 4294967296 or weaponHash
                    local history = weaponHistory[sender]
                    local previous = history and history.previous or selected
                    local normalizedPrevious = previous < 0 and previous + 4294967296 or previous
                    local previousFresh = history
                        and history.connectionEpoch == WailsSessionSecurityPrivate.connectionEpochs[sender]
                        and WailsSessionSecurityPrivate.timerElapsed(GetGameTimer(), history.changedAt) <= 750
                    local mismatch = normalizedCarrier ~= normalizedSelected
                        and (not previousFresh or normalizedCarrier ~= normalizedPrevious)
                    if mismatch then
                        local _, evidence = strikeState(
                            projectileOwnerStrikes,
                            sender,
                            'projectile-carrier',
                            projectileOwnerLimits.banStrikes,
                            projectileOwnerLimits.windowMs
                        )
                        if evidence >= projectileOwnerLimits.cancelStrikes then CancelEvent() end
                        if evidence >= projectileOwnerLimits.banStrikes then
                            return ban(sender, 'AntiSpoofedBullets', 'Player tried to use spoofed bullets (V220)')
                        end
                        logPlayerDev(sender, ('projectile carrier mismatch %d/%d: payload %s, server %s'):format(
                            evidence,
                            projectileOwnerLimits.banStrikes,
                            tostring(normalizedCarrier),
                            tostring(normalizedSelected)
                        ))
                    elseif projectileOwnerStrikes[sender] then
                        projectileOwnerStrikes[sender]['projectile-carrier'] = nil
                    end
                end
            end
        end
        if WailsSessionSecurityPrivate.legacyDetectionPolicy.LogProjectileSpawnsToConsole == true then
            logDev(('legacy projectile weapon=%s source=%s'):format(tostring(weaponHash), tostring(sender)))
        end
    e