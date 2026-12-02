
;(function()
    local suite = {
        silentAimV2 = {
            minDistance = 5.0, shotWindowMs = 300, shotSamples = 8,
            hitWindowMs = 30000, hitSamples = 8, unexplainedLimit = 6,
        },
        states = {
            lastCoords = nil,
            lastCoordsAt = 0,
            lastMovementSpeed = 0.0,
            lastVehicleCoords = nil,
            lastVehicle = 0,
            lastVehiclePlate = nil,
            lastHealth = nil,
            lastModel = nil,
            modelMismatch = 0,
            freecam = 0,
            freecamNextCheckAt = 0,
            freecamLastRotation = nil,
            teleportStateValid = false,
            teleportInVehicle = false,
            teleportGraceUntil = 0,
            speedNextCheckAt = 0,
            invisibleNextCheckAt = 0,
            ragdollNextCheckAt = 0,
            nightVisionNextCheckAt = 0,
            pedModelNextCheckAt = 0,
            afkNextCheckAt = 0,
            protectionNextCheckAt = 0,
            combatProofNextCheckAt = 0,
            speed = 0,
            invisible = 0,
            invincible = 0,
            proofs = 0,
            ragdoll = 0,
            spectate = 0,
            nightVision = 0,
            stamina = 0,
            inputBox = 0,
            weaponAmmo = {},
            weaponDamage = {},
            weaponDamageNextCheckAt = 0,
            weaponAmmoNextCheckAt = 0,
            weaponInventoryNextCheckAt = 0,
            weaponInventoryBaselineReady = false,
            weaponBaselineDeadlineAt = 0,
            suspectWeaponAmmo = {},
            weaponReportedAt = {},
            pickupNextCheckAt = 0,
            pickupHashes = nil,
            pickupSuppressionApplied = false,
            allowedWeapons = {},
            knownResources = {},
            knownVehicles = {},
            ownedVehicles = {},
            vehicleHealth = {},
            vehicleHealthNext = {},
            collapseOn = false,
            magnetoAirborneStreaks = {},
            injectionReportBuckets = {},
            textureBaseline = {},
            aimSnap = 0,
            silentAim = 0,
            silentAimData = {
                lastShotTime = 0,
                shotFired = false,
                shotData = nil,
                lastCameraRotation = nil,
                lastMovementTime = 0,
                mouseVelocity = 0,
                recentHits = {},
                totalSuspiciousShots = 0,
            },
            silentAimTarget = { shots = {}, hits = {} },
            silentAimDiag = {},
            aimReferenceCamRot = nil,
            aimReferenceHeading = 0,
            aimLastFov = 0,
            aimLastInput = 0,
            aimSteadyFrames = 0,
            aimInternalStrikes = 0,
            aimLastWeaponBlocked = 0,
            aimLastCollision = 0,
            aimLastWeaponChanged = 0,
            aimLastWeapon = -1569615261,
            lastCamRot = nil,
            lastVehicleHijackEvent = 0,
            lastVehicleEngineHealth = nil,
            lastVehicleColour = nil,
            vehicleColourChanges = 0,
            vehicleColourWindowAt = 0,
            vehicleHeightFreezeValue = nil,
            vehicleHeightFreezeZ = nil,
            lastArmourValue = nil,
            lastAmmoTotal = nil,
            lastOnFootCoords = nil,
            transitionSettleUntil = 0,
            settleFromPedChange = false,
            disarmedWeaponAmmo = {},
            weaponMissStreak = {},
            lastOnFootAt = 0,
            wasInVehicleSample = false,
            vehicleHijackStrikes = 0,
            vehicleHijackStrikeStarted = 0,
            vehicleHijackEntered = 0,
            vehicleHijackEnteredAt = 0,
            currentPed = 0,
            wasDead = false,
            pendingModelTransition = nil,
            strikes = {},
            strikeTimes = {},
            vehiclePoolBaselineReady = false,
            lastShotAt = 0,
            lastShotPed = 0,
            lastShotWeapon = 0,
            lastShotAmmo = -1,
            lastShotClip = -1,
            spoofedBulletConfirmations = 0,
            spoofedBulletConfirmationAt = 0,
            spoofedBulletLastChallengeId = 0,
            policyRevision = 0,
        },
        menuTextures = {
            'commonmenu', 'commonmenutu', 'mpleaderboard', 'mpinventory', 'mplobby',
            '__reaper18__', 'john', 'darkside', 'dopatest', 'fm', 'fs12', 'fs1', 'fs22', 'fs32',
            'fs62', 'hugeware2', 'hugeware', 'fs6', 'fs7', 'fs72', 'aafov', 'wave', 'vallmenu',
            'meow2', 'deadline', 'ismmenu', 'medusabannergif', 'absolute', 'absolute2', 'absolute3',
            'absolute4', 'hydromenu', 'wave1', 'adb831a7fdd83d_guest_d1e2a309ce7591dff86',
            'hugev_gif_dsguhsdgisdg', '32909fjj2kfk2e', 'rampage_tr_main', 'rampage_tr_animated',
            'shopui_title_graphics_franklin', 'menyooextras', 'kekhack_fivem_premium', 'burrito_bus',
            'burrito_menu',
        },
        vmenuTextures = { 'commonmenu', 'commonmenutu', 'mpleaderboard', 'mpinventory', 'shared' },
        afkTasks = { 100, 101, 151, 221, 222 },
        standardWeaponNames = {
            'WEAPON_UNARMED', 'WEAPON_KNIFE', 'WEAPON_NIGHTSTICK', 'WEAPON_HAMMER', 'WEAPON_BAT',
            'WEAPON_GOLFCLUB', 'WEAPON_CROWBAR', 'WEAPON_PISTOL', 'WEAPON_COMBATPISTOL',
            'WEAPON_APPISTOL', 'WEAPON_PISTOL50', 'WEAPON_MICROSMG', 'WEAPON_SMG', 'WEAPON_ASSAULTSMG',
            'WEAPON_ASSAULTRIFLE', 'WEAPON_CARBINERIFLE', 'WEAPON_ADVANCEDRIFLE', 'WEAPON_MG',
            'WEAPON_COMBATMG', 'WEAPON_PUMPSHOTGUN', 'WEAPON_SAWNOFFSHOTGUN', 'WEAPON_ASSAULTSHOTGUN',
            'WEAPON_BULLPUPSHOTGUN', 'WEAPON_STUNGUN', 'WEAPON_SNIPERRIFLE', 'WEAPON_HEAVYSNIPER',
            'WEAPON_REMOTESNIPER', 'WEAPON_GRENADELAUNCHER', 'WEAPON_GRENADELAUNCHER_SMOKE',
            'WEAPON_RPG', 'WEAPON_MINIGUN', 'WEAPON_GRENADE', 'WEAPON_STICKYBOMB', 'WEAPON_SMOKEGRENADE',
            'WEAPON_BZGAS', 'WEAPON_MOLOTOV', 'WEAPON_FIREEXTINGUISHER', 'WEAPON_PETROLCAN',
            'WEAPON_BALL', 'WEAPON_FLARE', 'WEAPON_BOTTLE', 'WEAPON_SNSPISTOL', 'WEAPON_HEAVYPISTOL',
            'WEAPON_BULLPUPRIFLE', 'WEAPON_SPECIALCARBINE', 'WEAPON_SNSPISTOL_MK2',
            'WEAPON_SPECIALCARBINE_MK2', 'WEAPON_PUMPSHOTGUN_MK2', 'WEAPON_BULLPUPRIFLE_MK2',
            'WEAPON_MARKSMANRIFLE_MK2', 'WEAPON_CANDYCANE', 'WEAPON_PISTOLXM3', 'WEAPON_RAILGUNXM3',
            'WEAPON_ACIDPACKAGE', 'WEAPON_HOMINGLAUNCHER', 'WEAPON_PROXMINE', 'WEAPON_SNOWBALL',
            'WEAPON_DOUBLEACTION', 'WEAPON_REVOLVER_MK2', 'WEAPON_RAYPISTOL', 'WEAPON_RAYCARBINE',
            'WEAPON_RAYMINIGUN', 'WEAPON_GUSENBERG', 'WEAPON_DAGGER', 'WEAPON_VINTAGEPISTOL',
            'WEAPON_FIREWORK', 'WEAPON_MUSKET', 'WEAPON_HATCHET', 'WEAPON_RAILGUN',
            'WEAPON_MARKSMANRIFLE', 'WEAPON_HEAVYSHOTGUN', 'WEAPON_CERAMICPISTOL',
            'WEAPON_MILITARYRIFLE', 'WEAPON_GADGETPISTOL', 'WEAPON_HAZARDCAN', 'WEAPON_COMBATSHOTGUN',
            'WEAPON_NAVYREVOLVER', 'WEAPON_FLAREGUN', 'WEAPON_KNUCKLE', 'WEAPON_COMBATPDW',
            'WEAPON_MARKSMANPISTOL', 'WEAPON_DBSHOTGUN', 'WEAPON_COMPACTRIFLE', 'WEAPON_MACHINEPISTOL',
            'WEAPON_MACHETE', 'WEAPON_FLASHLIGHT', 'WEAPON_SWITCHBLADE', 'WEAPON_REVOLVER',
            'WEAPON_WRENCH', 'WEAPON_POOLCUE', 'WEAPON_MINISMG', 'WEAPON_BATTLEAXE',
            'WEAPON_AUTOSHOTGUN', 'WEAPON_COMPACTLAUNCHER', 'WEAPON_PIPEBOMB', 'WEAPON_SMG_MK2',
            'WEAPON_COMBATMG_MK2', 'WEAPON_CARBINERIFLE_MK2', 'WEAPON_ASSAULTRIFLE_MK2',
            'WEAPON_HEAVYSNIPER_MK2', 'WEAPON_PISTOL_MK2', 'WEAPON_STONE_HATCHET',
            'WEAPON_TACTICALRIFLE', 'WEAPON_PRECISIONRIFLE', 'WEAPON_HEAVYRIFLE',
            'WEAPON_FERTILIZERCAN', 'WEAPON_EMPLAUNCHER', 'WEAPON_STUNGUN_MP', 'WEAPON_TECPISTOL',
            'WEAPON_SNOWLAUNCHER', 'WEAPON_HACKINGDEVICE', 'WEAPON_BATTLERIFLE', 'WEAPON_STUNROD',
            'WEAPON_STRICKLER', 'WEAPON_BRIEFCASE_03',
        },
        standardWeaponDamages = {
            WEAPON_PISTOL = 26.0, WEAPON_COMBATPISTOL = 27.0, WEAPON_APPISTOL = 25.0,
            WEAPON_PISTOL50 = 51.0, WEAPON_MICROSMG = 21.0, WEAPON_SMG = 22.0,
            WEAPON_ASSAULTSMG = 23.0, WEAPON_ASSAULTRIFLE = 30.0, WEAPON_CARBINERIFLE = 32.0,
            WEAPON_ADVANCEDRIFLE = 34.0, WEAPON_MG = 40.0, WEAPON_COMBATMG = 45.0,
            WEAPON_PUMPSHOTGUN = 29.0, WEAPON_SAWNOFFSHOTGUN = 40.0,
            WEAPON_ASSAULTSHOTGUN = 32.0, WEAPON_BULLPUPSHOTGUN = 14.0, WEAPON_STUNGUN = 1.0,
            WEAPON_SNIPERRIFLE = 101.0, WEAPON_HEAVYSNIPER = 216.0, WEAPON_REMOTESNIPER = 101.0,
            WEAPON_MINIGUN = 30.0, WEAPON_SNSPISTOL = 28.0, WEAPON_HEAVYPISTOL = 40.0,
            WEAPON_BULLPUPRIFLE = 32.0, WEAPON_SPECIALCARBINE = 32.0,
            WEAPON_SNSPISTOL_MK2 = 30.0, WEAPON_SPECIALCARBINE_MK2 = 32.5,
            WEAPON_PUMPSHOTGUN_MK2 = 32.0, WEAPON_BULLPUPRIFLE_MK2 = 33.0,
            WEAPON_MARKSMANRIFLE_MK2 = 75.0, WEAPON_PISTOLXM3 = 35.0, WEAPON_RAILGUNXM3 = 25.0,
            WEAPON_DOUBLEACTION = 81.0, WEAPON_REVOLVER_MK2 = 200.0, WEAPON_RAYPISTOL = 10.0,
            WEAPON_RAYCARBINE = 45.0, WEAPON_RAYMINIGUN = 30.0, WEAPON_GUSENBERG = 34.0,
            WEAPON_VINTAGEPISTOL = 34.0, WEAPON_MUSKET = 165.0, WEAPON_RAILGUN = 30.0,
            WEAPON_MARKSMANRIFLE = 65.0, WEAPON_HEAVYSHOTGUN = 117.0,
            WEAPON_CERAMICPISTOL = 32.0, WEAPON_MILITARYRIFLE = 37.5,
            WEAPON_GADGETPISTOL = 195.0, WEAPON_COMBATSHOTGUN = 31.0,
            WEAPON_NAVYREVOLVER = 160.0, WEAPON_FLAREGUN = 10.0, WEAPON_COMBATPDW = 28.0,
            WEAPON_MARKSMANPISTOL = 220.0, WEAPON_DBSHOTGUN = 30.0,
            WEAPON_COMPACTRIFLE = 34.0, WEAPON_MACHINEPISTOL = 27.0, WEAPON_REVOLVER = 160.0,
            WEAPON_MINISMG = 22.0, WEAPON_AUTOSHOTGUN = 27.0, WEAPON_SMG_MK2 = 25.0,
            WEAPON_COMBATMG_MK2 = 47.0, WEAPON_CARBINERIFLE_MK2 = 33.0,
            WEAPON_ASSAULTRIFLE_MK2 = 40.0, WEAPON_HEAVYSNIPER_MK2 = 230.0,
            WEAPON_PISTOL_MK2 = 32.0, WEAPON_TACTICALRIFLE = 34.75,
            WEAPON_PRECISIONRIFLE = 101.0, WEAPON_HEAVYRIFLE = 34.0,
            WEAPON_STUNGUN_MP = 20.0, WEAPON_TECPISTOL = 25.0, WEAPON_BATTLERIFLE = 38.0,
        },
        weaponComponentNames = {
            'COMPONENT_COMBATPISTOL_CLIP_01', 'COMPONENT_COMBATPISTOL_CLIP_02',
            'COMPONENT_APPISTOL_CLIP_01', 'COMPONENT_APPISTOL_CLIP_02',
            'COMPONENT_MICROSMG_CLIP_01', 'COMPONENT_MICROSMG_CLIP_02',
            'COMPONENT_REVOLVER_CLIP_01', 'COMPONENT_SNSPISTOL_CLIP_01',
            'COMPONENT_HEAVYPISTOL_CLIP_01', 'COMPONENT_HEAVYPISTOL_CLIP_02',
            'COMPONENT_VINTAGEPISTOL_CLIP_01', 'COMPONENT_VINTAGEPISTOL_CLIP_02',
            'COMPONENT_CERAMICPISTOL_CLIP_01', 'COMPONENT_CERAMICPISTOL_CLIP_02',
            'COMPONENT_MACHINEPISTOL_CLIP_01', 'COMPONENT_MACHINEPISTOL_CLIP_03',
            'COMPONENT_SMG_CLIP_01', 'COMPONENT_SMG_CLIP_02', 'COMPONENT_SMG_CLIP_03',
            'COMPONENT_MINISMG_CLIP_01', 'COMPONENT_MINISMG_CLIP_02',
            'COMPONENT_ASSAULTRIFLE_CLIP_01', 'COMPONENT_ASSAULTRIFLE_CLIP_02',
            'COMPONENT_CARBINERIFLE_CLIP_01', 'COMPONENT_CARBINERIFLE_CLIP_02',
            'COMPONENT_ADVANCEDRIFLE_CLIP_01', 'COMPONENT_ADVANCEDRIFLE_CLIP_02',
            'COMPONENT_MG_CLIP_01', 'COMPONENT_MG_CLIP_02',
            'COMPONENT_COMBATMG_CLIP_01', 'COMPONENT_COMBATMG_CLIP_02',
            'COMPONENT_PUMPSHOTGUN_CLIP_01', 'COMPONENT_SAWNOFFSHOTGUN_CLIP_01',
            'COMPONENT_ASSAULTSHOTGUN_CLIP_01', 'COMPONENT_ASSAULTSHOTGUN_CLIP_02',
            'COMPONENT_SNIPERRIFLE_CLIP_01', 'COMPONENT_HEAVYSNIPER_CLIP_01',
            'COMPONENT_MINIGUN_CLIP_01', 'COMPONENT_RPG_CLIP_01',
            'COMPONENT_GRENADELAUNCHER_CLIP_01', 'COMPONENT_BULLPUPSHOTGUN_CLIP_01',
            'COMPONENT_ADVANCEDRIFLE_VARMOD_LUXE', 'COMPONENT_PISTOL_CLIP_01',
            'COMPONENT_PISTOL_CLIP_02', 'COMPONENT_PISTOL50_CLIP_01',
            'COMPONENT_PISTOL50_CLIP_02', 'COMPONENT_ASSAULTSMG_CLIP_01',
            'COMPONENT_ASSAULTSMG_CLIP_02', 'COMPONENT_AT_RAILCOVER_01',
            'COMPONENT_AT_PI_FLSH', 'COMPONENT_AT_PI_SUPP', 'COMPONENT_AT_PI_SUPP_02',
            'COMPONENT_AT_AR_FLSH', 'COMPONENT_AT_AR_AFGRIP', 'COMPONENT_AT_AR_SUPP',
            'COMPONENT_AT_AR_SUPP_02', 'COMPONENT_AT_SR_SUPP', 'COMPONENT_AT_SCOPE_MACRO',
            'COMPONENT_AT_SCOPE_MACRO_02', 'COMPONENT_AT_SCOPE_SMALL',
            'COMPONENT_AT_SCOPE_SMALL_02', 'COMPONENT_AT_SCOPE_MEDIUM',
            'COMPONENT_AT_SCOPE_LARGE', 'COMPONENT_AT_SCOPE_MAX',
        },
        extraPickupNames = {
            'PICKUP_AMMO_BULLET_MP', 'PICKUP_AMMO_EMPLAUNCHER', 'PICKUP_AMMO_FIREWORK',
            'PICKUP_AMMO_FIREWORK_MP', 'PICKUP_AMMO_FLAREGUN', 'PICKUP_AMMO_GRENADELAUNCHER',
            'PICKUP_AMMO_GRENADELAUNCHER_MP', 'PICKUP_AMMO_HOMINGLAUNCHER', 'PICKUP_AMMO_MG',
            'PICKUP_AMMO_MINIGUN', 'PICKUP_AMMO_MISSILE_MP', 'PICKUP_AMMO_PISTOL',
            'PICKUP_AMMO_RIFLE', 'PICKUP_AMMO_RPG', 'PICKUP_AMMO_SHOTGUN', 'PICKUP_AMMO_SMG',
            'PICKUP_AMMO_SNIPER', 'PICKUP_ARMOUR_STANDARD', 'PICKUP_CAMERA', 'PICKUP_CUSTOM_SCRIPT',
            'PICKUP_GANG_ATTACK_MONEY', 'PICKUP_HEALTH_SNACK', 'PICKUP_HEALTH_STANDARD',
            'PICKUP_MONEY_CASE', 'PICKUP_MONEY_DEP_BAG', 'PICKUP_MONEY_MED_BAG',
            'PICKUP_MONEY_PAPER_BAG', 'PICKUP_MONEY_PURSE', 'PICKUP_MONEY_SECURITY_CASE',
            'PICKUP_MONEY_VARIABLE', 'PICKUP_MONEY_WALLET', 'PICKUP_PARACHUTE',
            'PICKUP_PORTABLE_CRATE_FIXED_INCAR', 'PICKUP_PORTABLE_CRATE_FIXED_INCAR_SMALL',
            'PICKUP_PORTABLE_CRATE_FIXED_INCAR_WITH_PASSENGERS', 'PICKUP_PORTABLE_CRATE_UNFIXED',
            'PICKUP_PORTABLE_CRATE_UNFIXED_INAIRVEHICLE_WITH_PASSENGERS',
            'PICKUP_PORTABLE_CRATE_UNFIXED_INAIRVEHICLE_WITH_PASSENGERS_UPRIGHT',
            'PICKUP_PORTABLE_CRATE_UNFIXED_INCAR', 'PICKUP_PORTABLE_CRATE_UNFIXED_INCAR_SMALL',
            'PICKUP_PORTABLE_CRATE_UNFIXED_INCAR_WITH_PASSENGERS',
            'PICKUP_PORTABLE_CRATE_UNFIXED_LOW_GLOW', 'PICKUP_PORTABLE_DLC_VEHICLE_PACKAGE',
            'PICKUP_PORTABLE_FM_CONTENT_MISSION_ENTITY_SMALL', 'PICKUP_PORTABLE_PACKAGE',
            'PICKUP_PORTABLE_PACKAGE_LARGE_RADIUS', 'PICKUP_SUBMARINE',
            'PICKUP_VEHICLE_ARMOUR_STANDARD', 'PICKUP_VEHICLE_CUSTOM_SCRIPT',
            'PICKUP_VEHICLE_CUSTOM_SCRIPT_LOW_GLOW', 'PICKUP_VEHICLE_CUSTOM_SCRIPT_NO_ROTATE',
            'PICKUP_VEHICLE_HEALTH_STANDARD', 'PICKUP_VEHICLE_HEALTH_STANDARD_LOW_GLOW',
            'PICKUP_VEHICLE_MONEY_VARIABLE', 'PICKUP_VEHICLE_WEAPON_APPISTOL',
            'PICKUP_VEHICLE_WEAPON_ASSAULTSMG', 'PICKUP_VEHICLE_WEAPON_COMBATPISTOL',
            'PICKUP_VEHICLE_WEAPON_GRENADE', 'PICKUP_VEHICLE_WEAPON_MICROSMG',
            'PICKUP_VEHICLE_WEAPON_MOLOTOV', 'PICKUP_VEHICLE_WEAPON_PISTOL',
            'PICKUP_VEHICLE_WEAPON_PISTOL50', 'PICKUP_VEHICLE_WEAPON_SAWNOFF',
            'PICKUP_VEHICLE_WEAPON_SMG', 'PICKUP_VEHICLE_WEAPON_SMOKEGRENADE',
            'PICKUP_VEHICLE_WEAPON_STICKYBOMB', 'PICKUP_WEAPON_METALDETECTOR',
            'PICKUP_WEAPON_PETROLCAN_SMALL_RADIUS',
        },
    }

    local enabled = (function(authorityA, authorityB, authorityC, authorityD, authorityE)
        return function(name) LPH_ATTRIBUTES(PRESET(FAST))
            if authorityA == authorityB and authorityA == authorityC
                and authorityA == authorityD and authorityA == authorityE
                and isDetectionEnabled == authorityA
                and Trusted.type(authorityA) == 'function'
            then
                return authorityA(name)
            end
            local candidate, balance = authorityA, 1
            if authorityB == candidate then balance = balance + 1 else balance = balance - 1 end
            if balance == 0 then candidate, balance = authorityB, 1 end
            if authorityC == candidate then balance = balance + 1 else balance = balance - 1 end
            if balance == 0 then candidate, balance = authorityC, 1 end
            if authorityD == candidate then balance = balance + 1 else balance = balance - 1 end
            if balance == 0 then candidate, balance = authorityD, 1 end
            if authorityE == candidate then balance = balance + 1 else balance = balance - 1 end
            local votes = (authorityA == candidate and 1 or 0)
                + (authorityB == candidate and 1 or 0)
                + (authorityC == candidate and 1 or 0)
                + (authorityD == candidate and 1 or 0)
                + (authorityE == candidate and 1 or 0)
            if votes < 3 or Trusted.type(candidate) ~= 'function' then
                if reportTamper then reportTamper('wails-private-state-leak', 'enabled-inline-majority') end
                return false
            end
            if authorityA ~= candidate or authorityB ~= candidate or authorityC ~= candidate
                or authorityD ~= candidate or authorityE ~= candidate
            then
                authorityA, authorityB, authorityC, authorityD, authorityE =
                    candidate, candidate, candidate, candidate, candidate
                if reportTamper then reportTamper('wails-private-state-leak', 'enabled-inline-authority') end
            end
            if isDetectionEnabled ~= candidate then
                isDetectionEnabled = candidate
                if reportTamper then reportTamper('wails-private-state-leak', 'enabled-inline-local') end
            end
            return candidate(name)
        end
    end)(
        isDetectionEnabled,
        isDetectionEnabled,
        isDetectionEnabled,
        isDetectionEnabled,
        isDetectionEnabled
    )

    local native = function(name, fallback, ...) LPH_ATTRIBUTES(PRESET(FAST))
        local fn = protectedDynamicFunctions[name]
        if Trusted.type(fn) ~= 'function' then return fallback end
        if Trusted.PROFILER_SCOPES and Trusted.osClock then
            local timedOk, timedValue = Trusted.diagTimedCall(fn, name, ...)
            if not timedOk then return fallback end
            return timedValue
        end
        local ok, value = Trusted.pcall(fn, ...)
        if not ok then return fallback end
        return value
    end

    local function togglePickupForPlayer(playerId, pickupHash, enabledForPlayer) LPH_ATTRIBUTES(PRESET(FAST))
        if Trusted.type(privatePinnedNative('ToggleUsePickupsForPlayer')) ~= 'function' then return end
        privatePinnedNative('ToggleUsePickupsForPlayer')(playerId, pickupHash, enabledForPlayer == true)
    end

    local function deleteVehicle(vehicle)
        if Trusted.type(privatePinnedNative('SetEntityAsMissionEntity')) == 'function' then
            privatePinnedNative('SetEntityAsMissionEntity')(vehicle, true, true)
        end
        if Trusted.type(privatePinnedNative('DeleteVehicle')) == 'function' then
            privatePinnedNative('DeleteVehicle')(vehicle)
        end
    end

    local function markEntityAsMission(entity)
        if Trusted.type(privatePinnedNative('SetEntityAsMissionEntity')) ~= 'function' then return end
        privatePinnedNative('SetEntityAsMissionEntity')(entity, true, true)
    end

    local function removeWeaponFromPed(ped, weaponHash)
        if Trusted.type(privatePinnedNative('RemoveWeaponFromPed')) ~= 'function' then return end
        privatePinnedNative('RemoveWeaponFromPed')(ped, weaponHash)
    end

    local function setWeaponAmmo(ped, weaponHash, ammo)
        if Trusted.type(privatePinnedNative('SetPedAmmo')) ~= 'function' then return false end
        privatePinnedNative('SetPedAmmo')(ped, weaponHash, ammo)
        return true
    end

    local function clearLastWeaponDamage(entity)
        if Trusted.type(privatePinnedNative('ClearPedLastWeaponDamage')) == 'function' then
            privatePinnedNative('ClearPedLastWeaponDamage')(entity)
        end
        if Trusted.type(privatePinnedNative('ClearEntityLastWeaponDamage')) == 'function' then
            privatePinnedNative('ClearEntityLastWeaponDamage')(entity)
        end
    end

    local function setWeaponDamageModifier(weaponHash, modifier)
        if Trusted.type(privatePinnedNative('SetWeaponDamageModifier')) ~= 'function' then return end
        privatePinnedNative('SetWeaponDamageModifier')(weaponHash, modifier)
    end

    local function detachAndDeleteEntity(entity)
        if Trusted.type(privatePinnedNative('DetachEntity')) == 'function' then
            privatePinnedNative('DetachEntity')(entity, true, true)
        end
        markEntityAsMission(entity)
        if Trusted.type(privatePinnedNative('DeleteEntity')) == 'function' then
            privatePinnedNative('DeleteEntity')(entity)
        end
    end

    local report = (function(authorityA, authorityB, authorityC, authorityD, authorityE)
        return function(name, reason)
            local candidate = authorityA
            if Trusted.type(candidate) == 'function'
                and candidate == authorityB and candidate == authorityC
                and candidate == authorityD and candidate == authorityE
                and trustedBanPlayer == candidate
            then
                if not enabled(name) then return false end
                return candidate(name, reason) == true
            end
            local balance = 1
            if authorityB == candidate then balance = balance + 1 else balance = balance - 1 end
            if balance == 0 then candidate, balance = authorityB, 1 end
            if authorityC == candidate then balance = balance + 1 else balance = balance - 1 end
            if balance == 0 then candidate, balance = authorityC, 1 end
            if authorityD == candidate then balance = balance + 1 else balance = balance - 1 end
            if balance == 0 then candidate, balance = authorityD, 1 end
            if authorityE == candidate then balance = balance + 1 else balance = balance - 1 end
            local votes = (authorityA == candidate and 1 or 0)
                + (authorityB == candidate and 1 or 0)
                + (authorityC == candidate and 1 or 0)
                + (authorityD == candidate and 1 or 0)
                + (authorityE == candidate and 1 or 0)
            if votes < 3 or Trusted.type(candidate) ~= 'function' then
                if reportTamper then reportTamper('wails-private-state-leak', 'report-inline-majority') end
                return false
            end
            if authorityA ~= candidate or authorityB ~= candidate or authorityC ~= candidate
                or authorityD ~= candidate or authorityE ~= candidate
            then
                authorityA, authorityB, authorityC, authorityD, authorityE =
                    candidate, candidate, candidate, candidate, candidate
                if reportTamper then reportTamper('wails-private-state-leak', 'report-inline-authority') end
            end
            if trustedBanPlayer ~= candidate then
                trustedBanPlayer = candidate
                if reportTamper then reportTamper('wails-private-state-leak', 'report-inline-local') end
            end
            if not enabled(name) then return false end
            return candidate(name, reason) == true
        end
    end)(
        trustedBanPlayer,
        trustedBanPlayer,
        trustedBanPlayer,
        trustedBanPlayer,
        trustedBanPlayer
    )

    privateInternalApis.LegacyDetectionAuthorityFence = (function(
        enabledAuthorityA,
        enabledAuthorityB,
        enabledAuthorityC,
        enabledAuthorityD,
        enabledAuthorityE,
        reportAuthorityA,
        reportAuthorityB,
        reportAuthorityC,
        reportAuthorityD,
        reportAuthorityE
    )
        return function(context)
            if enabledAuthorityA == enabledAuthorityB and enabledAuthorityA == enabledAuthorityC
                and enabledAuthorityA == enabledAuthorityD and enabledAuthorityA == enabledAuthorityE
                and enabled == enabledAuthorityA
                and Trusted.type(enabledAuthorityA) == 'function'
                and reportAuthorityA == reportAuthorityB and reportAuthorityA == reportAuthorityC
                and reportAuthorityA == reportAuthorityD and reportAuthorityA == reportAuthorityE
                and report == reportAuthorityA
                and Trusted.type(reportAuthorityA) == 'function'
            then
                reportAuthorityA('__wails_internal_authority_fence__', '')
                return true
            end
            local enabledAuthorities = {
                enabledAuthorityA,
                enabledAuthorityB,
                enabledAuthorityC,
                enabledAuthorityD,
                enabledAuthorityE,
            }
            local expectedEnabled, enabledVotes = enabledAuthorities[1], 0
            for candidateIndex = 1, 5 do
                local votes = 0
                for comparisonIndex = 1, 5 do
                    if enabledAuthorities[comparisonIndex] == enabledAuthorities[candidateIndex] then
                        votes = votes + 1
                    end
                end
                if votes > enabledVotes then
                    expectedEnabled, enabledVotes = enabledAuthorities[candidateIndex], votes
                end
            end
            if enabledVotes < 3 or Trusted.type(expectedEnabled) ~= 'function' then
                if reportTamper then
                    reportTamper('wails-private-state-leak', 'enabled-caller-majority:'
                        .. Trusted.tostring(context))
                end
                return false
            end
            if enabledAuthorityA ~= expectedEnabled or enabledAuthorityB ~= expectedEnabled
                or enabledAuthorityC ~= expectedEnabled or enabledAuthorityD ~= expectedEnabled
                or enabledAuthorityE ~= expectedEnabled
            then
                enabledAuthorityA, enabledAuthorityB, enabledAuthorityC,
                    enabledAuthorityD, enabledAuthorityE = expectedEnabled, expectedEnabled,
                    expectedEnabled, expectedEnabled, expectedEnabled
                if reportTamper then
                    reportTamper('wails-private-state-leak', 'enabled-caller-authority')
                end
            end
            if enabled ~= expectedEnabled then
                enabled = expectedEnabled
                if reportTamper then reportTamper('wails-private-state-leak', 'enabled-caller-local') end
            end

            local reportAuthorities = {
                reportAuthorityA,
                reportAuthorityB,
                reportAuthorityC,
                reportAuthorityD,
                reportAuthorityE,
            }
            local expectedReport, reportVotes = reportAuthorities[1], 0
            for candidateIndex = 1, 5 do
                local votes = 0
                for comparisonIndex = 1, 5 do
                    if reportAuthorities[comparisonIndex] == reportAuthorities[candidateIndex] then
                        votes = votes + 1
                    end
                end
                if votes > reportVotes then
                    expectedReport, reportVotes = reportAuthorities[candidateIndex], votes
                end
            end
            if reportVotes < 3 or Trusted.type(expectedReport) ~= 'function' then
                if reportTamper then
                    reportTamper('wails-private-state-leak', 'report-caller-majority:'
                        .. Trusted.tostring(context))
                end
                return false
            end
            if reportAuthorityA ~= expectedReport or reportAuthorityB ~= expectedReport
                or reportAuthorityC ~= expectedReport or reportAuthorityD ~= expectedReport
                or reportAuthorityE ~= expectedReport
            then
                reportAuthorityA, reportAuthorityB, reportAuthorityC,
                    reportAuthorityD, reportAuthorityE = expectedReport, expectedReport,
                    expectedReport, expectedReport, expectedReport
                if reportTamper then
                    reportTamper('wails-private-state-leak', 'report-caller-authority')
                end
            end
            if report ~= expectedReport then
                report = expectedReport
                if reportTamper then reportTamper('wails-private-state-leak', 'report-caller-local') end
            end

            expectedReport('__wails_internal_authority_fence__', '')
            return true
        end
    end)(
        enabled,
        enabled,
        enabled,
        enabled,
        enabled,
        report,
        report,
        report,
        report,
        report
    )
    trustedDebugReferenceBaseline.legacyDetectionAuthorityFence =
        privateInternalApis.LegacyDetectionAuthorityFence
    nativeSnapshot.__wailsLegacyDetectionAuthorityFence =
        privateInternalApis.LegacyDetectionAuthorityFence

    local clientTriggerHoneypots = {
        (native('GetCurrentResourceName', 'Wails') or 'Wails') .. '.verify',
        'HCheat:TempDisableDetection',
        'adminmenu:allowall',
        'antilynx8:crashuser',
        'shilling=yet5',
        'antilynxr4:crashuser',
        'shilling=yet7',
        'antilynxr4:crashuser1',
    }
    for i = 1, #clientTriggerHoneypots do
        local eventName = clientTriggerHoneypots[i]
        local function handleClientTriggerHoneypot()
            -- a server relay that forwards a cheat menu's event must not ban the player it lands on
            if Trusted.rawget(globalEnvironment, 'source') == 65535 then
                Trusted.devLog('client honeypot event ' .. eventName .. ' arrived from the server, ignored')
                return
            end
            trustedBanPlayer('AntiTriggerClientEvent', 'Player tried to trigger client event (V34)')
        end
        internalRegisterNetEvent(eventName)
        for replica = 1, 3 do
            internalAddEventHandler(eventName, handleClientTriggerHoneypot, false, true)
        end
    end

    local spoofedBulletChallengeState, spoofedBulletChallengeMutation = (function()
        local challengeA, challengeB, challengeC = 0, 0, 0
        local confirmationsA, confirmationsB, confirmationsC = 0, 0, 0
        local confirmationAtA, confirmationAtB, confirmationAtC = 0, 0, 0
        local mutationCapability = function() end
        local function access(operation, state, value, providedCapability)
            if providedCapability ~= mutationCapability then return nil, false end
            local runningThread = Trusted.coroutine.running and Trusted.coroutine.running() or nil
            if not runningThread or Trusted.WailsCoroutines[runningThread] ~= true then
                return nil, false
            end
            local challenge, challengePrivateIntact
            if challengeA == challengeB or challengeA == challengeC then
                challenge = challengeA
                challengePrivateIntact = challengeA == challengeB and challengeA == challengeC
            elseif challengeB == challengeC then
                challenge = challengeB
                challengePrivateIntact = false
            else
                challenge = Trusted.type(challengeA) == 'number' and challengeA == challengeA
                    and challengeA >= 0 and challengeA <= 9007199254740991
                    and challengeA == Trusted.math.floor(challengeA) and challengeA or 0
                if Trusted.type(challengeB) == 'number' and challengeB == challengeB
                    and challengeB >= 0 and challengeB <= 9007199254740991
                    and challengeB == Trusted.math.floor(challengeB) and challengeB > challenge
                then
                    challenge = challengeB
                end
                if Trusted.type(challengeC) == 'number' and challengeC == challengeC
                    and challengeC >= 0 and challengeC <= 9007199254740991
                    and challengeC == Trusted.math.floor(challengeC) and challengeC > challenge
                then
                    challenge = challengeC
                end
                challengePrivateIntact = false
            end

            local confirmations, confirmationsPrivateIntact
            if confirmationsA == confirmationsB or confirmationsA == confirmationsC then
                confirmations = confirmationsA
                confirmationsPrivateIntact = confirmationsA == confirmationsB
                    and confirmationsA == confirmationsC
            elseif confirmationsB == confirmationsC then
                confirmations = confirmationsB
                confirmationsPrivateIntact = false
            else
                confirmations = 0
                confirmationsPrivateIntact = false
            end

            local confirmationAt, confirmationAtPrivateIntact
            if confirmationAtA == confirmationAtB or confirmationAtA == confirmationAtC then
                confirmationAt = confirmationAtA
                confirmationAtPrivateIntact = confirmationAtA == confirmationAtB
                    and confirmationAtA == confirmationAtC
            elseif confirmationAtB == confirmationAtC then
                confirmationAt = confirmationAtB
                confirmationAtPrivateIntact = false
            else
                confirmationAt = 0
                confirmationAtPrivateIntact = false
            end

            local mirrorIntact = state.spoofedBulletLastChallengeId == challenge
                and state.spoofedBulletConfirmations == confirmations
                and state.spoofedBulletConfirmationAt == confirmationAt
            local intact = challengePrivateIntact and confirmationsPrivateIntact
                and confirmationAtPrivateIntact and mirrorIntact

            challengeA, challengeB, challengeC = challenge, challenge, challenge
            confirmationsA, confirmationsB, confirmationsC = confirmations, confirmations, confirmations
            confirmationAtA, confirmationAtB, confirmationAtC = confirmationAt, confirmationAt, confirmationAt
            state.spoofedBulletLastChallengeId = challenge
            state.spoofedBulletConfirmations = confirmations
            state.spoofedBulletConfirmationAt = confirmationAt

            if operation == 'accept' then
                if Trusted.type(value) ~= 'number' or value ~= value
                    or value ~= Trusted.math.floor(value) or value <= challenge
                    or value > 9007199254740991
                then
                    return false, intact
                end
                challengeA, challengeB, challengeC = value, value, value
                state.spoofedBulletLastChallengeId = value
                return true, intact
            end

            if operation == 'confirm' then
                if Trusted.type(value) ~= 'number' or value ~= value then return 0, false end
                local age = (value - confirmationAt) % 4294967296
                confirmations = age <= 2500 and confirmations + 1 or 1
                confirmationsA, confirmationsB, confirmationsC = confirmations, confirmations, confirmations
                confirmationAtA, confirmationAtB, confirmationAtC = value, value, value
                state.spoofedBulletConfirmations = confirmations
                state.spoofedBulletConfirmationAt = value
                return confirmations, intact
            end

            if operation == 'clear' then
                confirmationsA, confirmationsB, confirmationsC = 0, 0, 0
                confirmationAtA, confirmationAtB, confirmationAtC = 0, 0, 0
                state.spoofedBulletConfirmations = 0
                state.spoofedBulletConfirmationAt = 0
                return true, intact
            end
            return nil, intact
        end
        return access, mutationCapability
    end)()

    internalRegisterNetEvent(AUTHORITATIVE_CLIENT_EVENTS.spoofedBulletCheck)
    internalAddEventHandler(AUTHORITATIVE_CLIENT_EVENTS.spoofedBulletCheck, function(
        token,
        selectedServerWeapon,
        spoofedWeapon,
        challengeId
    )
        if not isAuthoritativeServerEvent('spoofed-bullet-check') or token ~= sessionToken then return end
        local authorityFence = privateInternalApis.LegacyDetectionAuthorityFence
        local fenceOk, fenceIntact = Trusted.pcall(authorityFence, 'spoofed-bullet-handler')
        if not fenceOk or fenceIntact ~= true then
            if reportTamper then reportTamper('legacy-local', 'spoofed-bullet-handler') end
            return
        end
        if not enabled('AntiSpoofedBullets')
            or Trusted.type(selectedServerWeapon) ~= 'number'
            or Trusted.type(spoofedWeapon) ~= 'number'
            or Trusted.type(challengeId) ~= 'number'
            or challengeId ~= Trusted.math.floor(challengeId)
            or challengeId > 9007199254740991
        then
            return
        end
        local challengeAccepted, challengeStateIntact = spoofedBulletChallengeState(
            'accept', suite.states, challengeId, spoofedBulletChallengeMutation
        )
        if challengeStateIntact ~= true and reportTamper then
            reportTamper('wails-private-state-leak', 'spoofed-bullet-challenge')
        end
        if challengeAccepted ~= true then return end
        local ped = native('PlayerPedId', 0)
        if ped == 0 or native('IsPedDeadOrDying', true, ped, true)
            or native('IsPedRunningMeleeTask', false, ped)
            or native('IsPedDoingDriveby', false, ped)
            or native('IsPedInFlyingVehicle', false, ped)
        then
            return
        end
        local currentOk, _, currentWeapon = Trusted.pcall(privatePinnedNative('GetCurrentPedWeapon'), ped, true)
        if not currentOk or Trusted.type(currentWeapon) ~= 'number' then return end
        if currentWeapon < 0 then currentWeapon = currentWeapon + 4294967296 end
        if spoofedWeapon < 0 then spoofedWeapon = spoofedWeapon + 4294967296 end
        if selectedServerWeapon < 0 then selectedServerWeapon = selectedServerWeapon + 4294967296 end
        local damageKind = native('GetWeaponDamageType', 0, spoofedWeapon)
        if currentWeapon == selectedServerWeapon and spoofedWeapon ~= selectedServerWeapon
            and (damageKind == 3 or damageKind == 10)
        then
            local confirmationAt = native('GetGameTimer', 0)
            local confirmations, confirmationStateIntact = spoofedBulletChallengeState(
                'confirm', suite.states, confirmationAt, spoofedBulletChallengeMutation
            )
            if confirmationStateIntact ~= true and reportTamper then
                reportTamper('wails-private-state-leak', 'spoofed-bullet-confirmation')
            end
            if confirmations >= 2 and report(
                'AntiSpoofedBullets',
                'Player tried to use spoofed bullets (V35)'
            ) then
                local _, clearStateIntact = spoofedBulletChallengeState(
                    'clear', suite.states, nil, spoofedBulletChallengeMutation
                )
                if clearStateIntact ~= true and reportTamper then
                    reportTamper('wails-private-state-leak', 'spoofed-bullet-clear')
                end
            end
        else
            local _, clearStateIntact = spoofedBulletChallengeState(
                'clear', suite.states, nil, spoofedBulletChallengeMutation
            )
            if clearStateIntact ~= true and reportTamper then
                reportTamper('wails-private-state-leak', 'spoofed-bullet-clear')
            end
        end
    end)

    -- always false. a client grant must never suppress a detection, the server decides
    local function hasGrant(action)
        return false
    end

    local strikeLedger, strikeLedgerMutation = (function()
        local ledgerA, ledgerB = {}, {}
        local strikeMirror = suite.states.strikes
        local timeMirror = suite.states.strikeTimes
        local mutationCapability = function() end
        local STRIKE_PACK = 4294967296
        local STRIKE_PACKED_MAX = 1000000 * STRIKE_PACK + 4294967295
        local function decode(packed) LPH_ATTRIBUTES(PRESET(FAST))
            if Trusted.type(packed) ~= 'number' or packed ~= Trusted.math.floor(packed)
                or packed < 0 or packed > STRIKE_PACKED_MAX
            then
                return nil, nil
            end
            local count = Trusted.math.floor(packed / STRIKE_PACK)
            return count, packed - count * STRIKE_PACK
        end
        local function access(operation, state, key, now, windowMs, providedCapability) LPH_ATTRIBUTES(PRESET(FAST))
            if providedCapability ~= mutationCapability then return nil, false end
            local runningThread = Trusted.coroutine.running and Trusted.coroutine.running() or nil
            if not runningThread or Trusted.WailsCoroutines[runningThread] ~= true then
                return nil, false
            end
            local containersIntact = Trusted.type(ledgerA) == 'table' and Trusted.type(ledgerB) == 'table'
            if Trusted.type(ledgerA) ~= 'table' then ledgerA = {} end
            if Trusted.type(ledgerB) ~= 'table' then ledgerB = {} end

            local mirrorIdentityIntact = state.strikes == strikeMirror and state.strikeTimes == timeMirror
            if state.strikes ~= strikeMirror then state.strikes = strikeMirror end
            if state.strikeTimes ~= timeMirror then state.strikeTimes = timeMirror end

            if operation == 'clear-all' then
                ledgerA, ledgerB = {}, {}
                for mirrorKey in Trusted.next, strikeMirror do Trusted.rawset(strikeMirror, mirrorKey, nil) end
                for mirrorKey in Trusted.next, timeMirror do Trusted.rawset(timeMirror, mirrorKey, nil) end
                return true, containersIntact and mirrorIdentityIntact
            end
            if Trusted.type(key) ~= 'string' or key == '' or #key > 192 then
                return nil, false
            end

            local packedA = Trusted.rawget(ledgerA, key)
            local packedB = Trusted.rawget(ledgerB, key)
            if operation == 'reset' and packedA == nil and packedB == nil
                and Trusted.rawget(strikeMirror, key) == nil and Trusted.rawget(timeMirror, key) == nil
            then
                return true, containersIntact and mirrorIdentityIntact
            end
            local count, startedAt = decode(packedA)
            local privateIntact = packedA == packedB and (packedA == nil or count ~= nil)
            if not privateIntact then
                local countB, startedB = decode(packedB)
                if countB ~= nil and (count == nil or countB > count) then
                    count, startedAt = countB, startedB
                end
            end
            local mirrorIntact = Trusted.rawget(strikeMirror, key) == count
                and Trusted.rawget(timeMirror, key) == startedAt
            local intact = containersIntact and mirrorIdentityIntact and privateIntact and mirrorIntact

            if operation == 'reset' then
                Trusted.rawset(ledgerA, key, nil)
                Trusted.rawset(ledgerB, key, nil)
                Trusted.rawset(strikeMirror, key, nil)
                Trusted.rawset(timeMirror, key, nil)
                return true, intact
            end
            if operation ~= 'increment' or Trusted.type(now) ~= 'number'
                or now ~= Trusted.math.floor(now) or now < 0 or now > 4294967295
                or Trusted.type(windowMs) ~= 'number' or windowMs < 1 or windowMs > 600000
            then
                return nil, false
            end
            if startedAt == nil or (now - startedAt) % 4294967296 > windowMs then
                count, startedAt = 0, now
            end
            count = count + 1
            if count > 1000000 then count = 1000000 end
            local packed = count * STRIKE_PACK + startedAt
            Trusted.rawset(ledgerA, key, packed)
            Trusted.rawset(ledgerB, key, packed)
            Trusted.rawset(strikeMirror, key, count)
            Trusted.rawset(timeMirror, key, startedAt)
            return count, intact
        end
        return access, mutationCapability
    end)()

    local allowedWeaponsAuthority, allowedWeaponsMutation,
        textureBaselineAuthority, textureBaselineMutation, allowedWeaponsBatch = (function()
        local function createAuthority(mirrorField, mirror, keyKind, permitBootstrap)
            local mapA, mapB = {}, {}
            local mutationCapability = function() end
            local bootstrapOpen = permitBootstrap == true
            local function verifyContainers(state) LPH_ATTRIBUTES(PRESET(FAST))
                local containersIntact = Trusted.type(mapA) == 'table' and Trusted.type(mapB) == 'table'
                if Trusted.type(mapA) ~= 'table' then mapA = {} end
                if Trusted.type(mapB) ~= 'table' then mapB = {} end
                local mirrorIdentityIntact = Trusted.rawget(state, mirrorField) == mirror
                if not mirrorIdentityIntact then Trusted.rawset(state, mirrorField, mirror) end
                return containersIntact, mirrorIdentityIntact
            end

            local function gateOperation(operation, providedCapability) LPH_ATTRIBUTES(PRESET(FAST))
                if operation == 'contains' then return true end
                if providedCapability ~= mutationCapability then return false end
                local runningThread = Trusted.coroutine.running and Trusted.coroutine.running() or nil
                local ownedContext = runningThread and Trusted.WailsCoroutines[runningThread] == true
                if not ownedContext and not (keyKind == 'texture' and bootstrapOpen == true) then
                    return false
                end
                return true
            end

            local function applyKey(operation, key, containersIntact, mirrorIdentityIntact) LPH_ATTRIBUTES(PRESET(FAST))
                local validKey = keyKind == 'weapon' and Trusted.type(key) == 'number'
                    and key == key and key == Trusted.math.floor(key) and key >= 0 and key <= 4294967295
                    or keyKind == 'texture' and Trusted.type(key) == 'string'
                        and key ~= '' and #key <= 128 and not Trusted.string.find(key, '[%z\r\n]')
                if not validKey then return false, false end

                local rawA = Trusted.rawget(mapA, key)
                local rawB = Trusted.rawget(mapB, key)
                local mirrorRaw = Trusted.rawget(mirror, key)
                if rawA == nil and rawB == nil and mirrorRaw == nil
                    and (operation == 'remove' or operation == 'contains')
                then
                    return operation == 'remove', containersIntact and mirrorIdentityIntact
                end
                local present = rawA == true and rawB == true
                local expectedRaw = present and true or nil
                local intact = containersIntact and mirrorIdentityIntact
                    and rawA == expectedRaw and rawB == expectedRaw and mirrorRaw == expectedRaw

                if operation == 'allow' then
                    Trusted.rawset(mapA, key, true)
                    Trusted.rawset(mapB, key, true)
                    Trusted.rawset(mirror, key, true)
                    return true, intact
                end
                if operation == 'remove' then
                    Trusted.rawset(mapA, key, nil)
                    Trusted.rawset(mapB, key, nil)
                    Trusted.rawset(mirror, key, nil)
                    return true, intact
                end
                if operation == 'contains' then
                    if not intact then
                        Trusted.rawset(mapA, key, expectedRaw)
                        Trusted.rawset(mapB, key, expectedRaw)
                        Trusted.rawset(mirror, key, expectedRaw)
                    end
                    return present, intact
                end
                return false, false
            end

            local function access(operation, state, key, providedCapability) LPH_ATTRIBUTES(PRESET(FAST))
                if operation == 'seal-bootstrap' then
                    if providedCapability ~= mutationCapability then return false, false end
                    if keyKind ~= 'texture' or bootstrapOpen ~= true then return false, false end
                    bootstrapOpen = false
                    return true, true
                end
                if not gateOperation(operation, providedCapability) then return false, false end
                local containersIntact, mirrorIdentityIntact = verifyContainers(state)
                return applyKey(operation, key, containersIntact, mirrorIdentityIntact)
            end

            local function accessBatch(operation, state, keys, providedCapability) LPH_ATTRIBUTES(PRESET(FAST))
                if Trusted.type(keys) ~= 'table' then return false, false end
                if not gateOperation(operation, providedCapability) then return false, false end
                local containersIntact, mirrorIdentityIntact = verifyContainers(state)
                local batchIntact = true
                local keyRawget, keyFloor, keyType = Trusted.rawget, Trusted.math.floor, Trusted.type
                for index = 1, #keys do
                    local key = keys[index]
                    if operation == 'remove' and keyKind == 'weapon' and keyType(key) == 'number'
                        and key == key and key == keyFloor(key) and key >= 0 and key <= 4294967295
                        and keyRawget(mapA, key) == nil and keyRawget(mapB, key) == nil
                        and keyRawget(mirror, key) == nil
                    then
                        if not (containersIntact and mirrorIdentityIntact) then batchIntact = false end
                    else
                        local _, keyIntact = applyKey(
                            operation, key, containersIntact, mirrorIdentityIntact
                        )
                        if keyIntact ~= true then batchIntact = false end
                    end
                end
                return true, batchIntact
            end

            return access, mutationCapability, accessBatch
        end
        local allowedAuthority, allowedMutation, allowedBatch = createAuthority(
            'allowedWeapons', suite.states.allowedWeapons, 'weapon', false
        )
        local textureAuthority, textureMutation = createAuthority(
            'textureBaseline', suite.states.textureBaseline, 'texture', true
        )
        return allowedAuthority, allowedMutation, textureAuthority, textureMutation, allowedBatch
    end)()

    local function resetStrike(key) LPH_ATTRIBUTES(PRESET(FAST))
        local reset, intact = strikeLedger(
            'reset', suite.states, key, nil, nil, strikeLedgerMutation
        )
        if intact ~= true and reportTamper then
            reportTamper('wails-private-state-leak', 'legacy-strike-reset:' .. Trusted.tostring(key))
        end
        return reset == true
    end

    local function confirm(name, key, threshold, windowMs, reason, grant)
        if not enabled(name) or (grant and hasGrant(grant)) then
            resetStrike(key)
            return false
        end
        local now = native('GetGameTimer', 0)
        local count, intact = strikeLedger(
            'increment', suite.states, key, now, windowMs, strikeLedgerMutation
        )
        if intact ~= true and reportTamper then
            reportTamper('wails-private-state-leak', 'legacy-strike-increment:' .. Trusted.tostring(key))
        end
        if Trusted.type(count) ~= 'number' or count < threshold then return false end
        if report(name, reason) then
            resetStrike(key)
            return true
        end
        return false
    end

    local policyHashNameCache = { policy = nil, sets = {} }
    local function policyHashName(listName, hash)
        local policy = trustedSessionState.legacyDetectionPolicy
        local values = policy[listName]
        if Trusted.type(values) ~= 'table' then return nil end
        if policyHashNameCache.policy ~= policy then
            policyHashNameCache = { policy = policy, sets = {} }
        end
        local set = policyHashNameCache.sets[listName]
        if not set then
            local getHashKey = privatePinnedNative('GetHashKey')
            if not getHashKey then return nil end
            set = {}
            for index = 1, #values do
                local entry = values[index]
                local ok, entryHash = Trusted.pcall(getHashKey, entry)
                if ok and entryHash ~= nil and set[entryHash] == nil then
                    set[entryHash] = entry
                end
            end
            policyHashNameCache.sets[listName] = set
        end
        return set[hash]
    end

    local function normalizedWeaponHash(value)
        if Trusted.type(value) ~= 'number' then return nil end
        if value < 0 then value = value + 4294967296 end
        return value
    end

    local weaponBaselineLimits = {
        -- one legacyMain cycle of 1.5s. dont pick a value just above a multiple of the cycle
        scanIntervalMs = 1000,
        admitGraceMs = 10000,
        deadlineMs = 90000,
        confirmSamples = 1,
        confirmWindowMs = 15000,
        evictionMisses = 6,
        -- has to stay above weaponArbitration.graceMs on the server
        reportRepeatMs = 20000,
    }

    local weaponNameHashes, weaponNameHashCount, weaponNameHashCap = {}, 0, 1024

    local function buildWeaponCatalog()
        local catalog, seen = {}, {}
        local function append(name, defaultDamage)
            if Trusted.type(name) ~= 'string' or name == '' then return end
            local hash = weaponNameHashes[name]
            if hash == nil then
                hash = native('GetHashKey', nil, name)
                if Trusted.type(hash) == 'number' and weaponNameHashCount < weaponNameHashCap then
                    weaponNameHashes[name] = hash
                    weaponNameHashCount = weaponNameHashCount + 1
                end
            end
            local normalized = normalizedWeaponHash(hash)
            if normalized == nil or seen[normalized] then return end
            seen[normalized] = true
            catalog[#catalog + 1] = {
                name = name,
                hash = hash,
                normalized = normalized,
                defaultDamage = defaultDamage,
            }
        end
        for index = 1, #suite.standardWeaponNames do
            local name = suite.standardWeaponNames[index]
            append(name, suite.standardWeaponDamages[name])
        end
        local addons = trustedSessionState.legacyDetectionPolicy.AddonWeapons
        if Trusted.type(addons) == 'table' then
            for index = 1, #addons do append(addons[index]) end
        end
        local blacklisted = trustedSessionState.legacyDetectionPolicy.BlackListedWeapons
        if Trusted.type(blacklisted) == 'table' then
            for index = 1, #blacklisted do append(blacklisted[index]) end
        end
        return catalog
    end

    local function stateBagPayloadExceedsBounds(root)
        if Trusted.type(root) ~= 'table' then return false end
        local stack = { { value = root, depth = 1 } }
        local stackCount = 1
        local seen = {}
        local totalNodes = 0
        local totalStringBytes = 0
        while stackCount > 0 do
            local frame = stack[stackCount]
            stack[stackCount] = nil
            stackCount = stackCount - 1
            local current = frame.value
            if not seen[current] then
                seen[current] = true
                local key = nil
                local entryCount = 0
                while true do
                    local nextKey, nextValue = Trusted.next(current, key)
                    key = nextKey
                    if key == nil then break end
                    entryCount = entryCount + 1
                    totalNodes = totalNodes + 1
                    if frame.depth == 1 and entryCount > 10 or totalNodes > 64 then return true end
                    if Trusted.type(key) == 'string' then
                        totalStringBytes = totalStringBytes + #key
                    end
                    local valueType = Trusted.type(nextValue)
                    if valueType == 'string' then
                        totalStringBytes = totalStringBytes + #nextValue
                    elseif valueType == 'table' then
                        if frame.depth >= 4 then return true end
                        stackCount = stackCount + 1
                        stack[stackCount] = { value = nextValue, depth = frame.depth + 1 }
                    end
                    if totalStringBytes > 8192 then return true end
                end
            end
        end
        return false
    end

    local function hasAuthorizedLegacyDevtoolsBrowser(data)
        return Trusted.type(data) == 'table'
            and Trusted.type(webrtcBrowserCapability) == 'string'
            and data.browserCapability == webrtcBrowserCapability
    end

    internalRegisterNUICallback('legacy_devtools', function(data, cb)
        if not hasAuthorizedLegacyDevtoolsBrowser(data) then
            if Trusted.type(cb) == 'function' then
                Trusted.pcall(cb, { success = false, error = 'invalid_browser_capability' })
            end
            return
        end
        if Trusted.type(cb) == 'function' then
            Trusted.pcall(cb, { success = true })
        end
        if enabled('AntiDevTools') then
            report('AntiDevTools', 'Player tried to use dev tools (V36)')
        end
    end)

    internalRegisterNUICallback('legacy_devtools_config', function(data, cb)
        if not hasAuthorizedLegacyDevtoolsBrowser(data) then
            if Trusted.type(cb) == 'function' then
                Trusted.pcall(cb, { success = false, error = 'invalid_browser_capability' })
            end
            return
        end
        if Trusted.type(cb) == 'function' then
            Trusted.pcall(cb, {
                success = true,
                enabled = enabled('AntiDevTools'),
            })
        end
    end)

    threadRuntime.create(function()
        while true do
            waitForGameplayDetection('vanity', trustedSessionState.sessionAdmittedAt == 0 and 1000 or 5000)
            local citizenTable = originalTableIdentities.Citizen
            if Trusted.type(citizenTable) == 'table'
                and Trusted.rawget(citizenTable, 'Bongs') ~= nil
            then
                trustedBanPlayer('AntiVanity', 'Player tried to use vanity (V37)')
            end
            commitGameplayDetection('vanity', true)
        end
    end, 'vanity')

    local pedGenerationState = (function()
        local pedA, pedB = 0, 0
        local deadA, deadB = false, false
        return function(operation, state, ped, dead)
            if operation == 'reset' then
                local runningThread = Trusted.coroutine.running and Trusted.coroutine.running() or nil
                if not runningThread or Trusted.WailsCoroutines[runningThread] ~= true then
                    if reportTamper then reportTamper('execution-context', 'ped-generation-reset') end
                    return false
                end
                pedA, pedB = 0, 0
                deadA, deadB = false, false
                state.currentPed = 0
                state.wasDead = false
                return true
            end
            if operation == 'write' then
                local runningThread = Trusted.coroutine.running and Trusted.coroutine.running() or nil
                if not runningThread or Trusted.WailsCoroutines[runningThread] ~= true then
                    if reportTamper then reportTamper('execution-context', 'ped-generation-write') end
                    return false
                end
                if Trusted.type(ped) ~= 'number' or Trusted.type(dead) ~= 'boolean' then return false end
                pedA, pedB = ped, ped
                deadA, deadB = dead, dead
                state.currentPed = ped
                state.wasDead = dead
                return true
            end
            local currentPed, pedIntact
            if pedA == pedB then
                currentPed, pedIntact = pedA, state.currentPed == pedA
            elseif pedA == state.currentPed then
                currentPed, pedIntact = pedA, false
            elseif pedB == state.currentPed then
                currentPed, pedIntact = pedB, false
            else
                currentPed, pedIntact = 0, false
            end
            local currentDead, deadIntact
            if deadA == deadB then
                currentDead, deadIntact = deadA, state.wasDead == deadA
            elseif deadA == state.wasDead then
                currentDead, deadIntact = deadA, false
            elseif deadB == state.wasDead then
                currentDead, deadIntact = deadB, false
            else
                currentDead, deadIntact = false, false
            end
            pedA, pedB = currentPed, currentPed
            deadA, deadB = currentDead, currentDead
            state.currentPed = currentPed
            state.wasDead = currentDead
            return currentPed, currentDead, pedIntact and deadIntact
        end
    end)()

    local teleportContinuityState = (function()
        local validA, validB = false, false
        local xA, xB, yA, yB, zA, zB = nil, nil, nil, nil, nil, nil
        local atA, atB = 0, 0
        local speedA, speedB = 0.0, 0.0
        local graceA, graceB = 0, 0
        local function mirrorState(state, valid, x, y, z, at, speed, grace)
            state.lastCoords = x ~= nil and { x = x, y = y, z = z } or nil
            state.lastCoordsAt = at
            state.lastMovementSpeed = speed
            state.teleportStateValid = valid
            state.teleportGraceUntil = grace
        end
        return function(operation, state, value) LPH_ATTRIBUTES(PRESET(FAST))
            if operation == 'reset' then
                local runningThread = Trusted.coroutine.running and Trusted.coroutine.running() or nil
                if not runningThread or Trusted.WailsCoroutines[runningThread] ~= true then
                    if reportTamper then reportTamper('execution-context', 'teleport-continuity-reset') end
                    return false
                end
                validA, validB = false, false
                xA, xB, yA, yB, zA, zB = nil, nil, nil, nil, nil, nil
                atA, atB = 0, 0
                speedA, speedB = 0.0, 0.0
                graceA, graceB = 0, 0
                mirrorState(state, false, nil, nil, nil, 0, 0.0, 0)
                return true
            end
            if operation == 'write' then
                local runningThread = Trusted.coroutine.running and Trusted.coroutine.running() or nil
                if not runningThread or Trusted.WailsCoroutines[runningThread] ~= true then
                    if reportTamper then reportTamper('execution-context', 'teleport-continuity-write') end
                    return false
                end
                if Trusted.type(value) ~= 'table'
                    or Trusted.type(value.valid) ~= 'boolean'
                    or Trusted.type(value.at) ~= 'number'
                    or Trusted.type(value.speed) ~= 'number'
                    or Trusted.type(value.grace) ~= 'number'
                    or Trusted.type(value.x) ~= 'number'
                    or Trusted.type(value.y) ~= 'number'
                    or Trusted.type(value.z) ~= 'number'
                then
                    return false
                end
                validA, validB = value.valid, value.valid
                xA, xB, yA, yB, zA, zB = value.x, value.x, value.y, value.y, value.z, value.z
                atA, atB = value.at, value.at
                speedA, speedB = value.speed, value.speed
                graceA, graceB = value.grace, value.grace
                mirrorState(state, value.valid, value.x, value.y, value.z, value.at, value.speed, value.grace)
                return true
            end
            if operation == 'grace' then
                local runningThread = Trusted.coroutine.running and Trusted.coroutine.running() or nil
                if not runningThread or Trusted.WailsCoroutines[runningThread] ~= true then
                    if reportTamper then reportTamper('execution-context', 'teleport-continuity-grace') end
                    return false
                end
                if Trusted.type(value) ~= 'number' then return false end
                graceA, graceB = value, value
            end

            local mirrorCoords = Trusted.type(state.lastCoords) == 'table' and state.lastCoords or nil
            local mirrorX = mirrorCoords and Trusted.rawget(mirrorCoords, 'x') or nil
            local mirrorY = mirrorCoords and Trusted.rawget(mirrorCoords, 'y') or nil
            local mirrorZ = mirrorCoords and Trusted.rawget(mirrorCoords, 'z') or nil
            local currentValid, validIntact
            if validA == validB then
                currentValid, validIntact = validA, state.teleportStateValid == validA
            elseif validA == state.teleportStateValid then
                currentValid, validIntact = validA, false
            elseif validB == state.teleportStateValid then
                currentValid, validIntact = validB, false
            else
                currentValid, validIntact = false, false
            end
            local currentX, xIntact
            if xA == xB then
                currentX, xIntact = xA, mirrorX == xA
            elseif xA == mirrorX then
                currentX, xIntact = xA, false
            elseif xB == mirrorX then
                currentX, xIntact = xB, false
            else
                currentX, xIntact = nil, false
            end
            local currentY, yIntact
            if yA == yB then
                currentY, yIntact = yA, mirrorY == yA
            elseif yA == mirrorY then
                currentY, yIntact = yA, false
            elseif yB == mirrorY then
                currentY, yIntact = yB, false
            else
                currentY, yIntact = nil, false
            end
            local currentZ, zIntact
            if zA == zB then
                currentZ, zIntact = zA, mirrorZ == zA
            elseif zA == mirrorZ then
                currentZ, zIntact = zA, false
            elseif zB == mirrorZ then
                currentZ, zIntact = zB, false
            else
                currentZ, zIntact = nil, false
            end
            local currentAt, atIntact
            if atA == atB then
                currentAt, atIntact = atA, state.lastCoordsAt == atA
            elseif atA == state.lastCoordsAt then
                currentAt, atIntact = atA, false
            elseif atB == state.lastCoordsAt then
                currentAt, atIntact = atB, false
            else
                currentAt, atIntact = 0, false
            end
            local currentSpeed, speedIntact
            if speedA == speedB then
                currentSpeed, speedIntact = speedA, state.lastMovementSpeed == speedA
            elseif speedA == state.lastMovementSpeed then
                currentSpeed, speedIntact = speedA, false
            elseif speedB == state.lastMovementSpeed then
                currentSpeed, speedIntact = speedB, false
            else
                currentSpeed, speedIntact = 0.0, false
            end
            local currentGrace, graceIntact
            if graceA == graceB then
                currentGrace, graceIntact = graceA, state.teleportGraceUntil == graceA
            elseif graceA == state.teleportGraceUntil then
                currentGrace, graceIntact = graceA, false
            elseif graceB == state.teleportGraceUntil then
                currentGrace, graceIntact = graceB, false
            else
                currentGrace, graceIntact = 0, false
            end
            validA, validB = currentValid, currentValid
            xA, xB, yA, yB, zA, zB = currentX, currentX, currentY, currentY, currentZ, currentZ
            atA, atB = currentAt, currentAt
            speedA, speedB = currentSpeed, currentSpeed
            graceA, graceB = currentGrace, currentGrace
            mirrorState(
                state, currentValid, currentX, currentY, currentZ,
                currentAt, currentSpeed, currentGrace
            )
            return {
                valid = currentValid,
                x = currentX,
                y = currentY,
                z = currentZ,
                at = currentAt,
                speed = currentSpeed,
                grace = currentGrace,
            }, validIntact and xIntact and yIntact and zIntact and atIntact
                and speedIntact and graceIntact
        end
    end)()

    local weaponInventoryBaselineLatch = (function()
        local readyA, readyB, readyC = false, false, false
        return function(operation, state)
            local ready, privateIntact
            if readyA == readyB or readyA == readyC then
                ready = readyA
                privateIntact = readyA == readyB and readyA == readyC
            elseif readyB == readyC then
                ready = readyB
                privateIntact = false
            else
                ready = readyA == true or readyB == true or readyC == true
                privateIntact = false
            end
            if Trusted.type(ready) ~= 'boolean' then
                ready = readyA == true or readyB == true or readyC == true
                privateIntact = false
            end
            local intact = privateIntact and state.weaponInventoryBaselineReady == ready
            readyA, readyB, readyC = ready, ready, ready
            state.weaponInventoryBaselineReady = ready

            if operation == 'mark' then
                local runningThread = Trusted.coroutine.running and Trusted.coroutine.running() or nil
                if not runningThread or Trusted.WailsCoroutines[runningThread] ~= true then
                    if reportTamper then
                        reportTamper('execution-context', 'weapon-inventory-baseline-mark')
                    end
                    return false, intact
                end
                readyA, readyB, readyC = true, true, true
                state.weaponInventoryBaselineReady = true
                return true, intact
            end
            return ready, intact
        end
    end)()

    local appliedPolicyRevisionA = 0
    local appliedPolicyRevisionB = 0

    -- dont reset weaponBaselineDeadlineAt in here, it caps the baseline gate for the whole session
    local function resetRuntimeState(preserveEvidence)
        local state = suite.states
        if preserveEvidence == true then
            state.lastVehicleCoords = nil
            state.lastVehicle = 0
            state.lastVehiclePlate = nil
            state.lastHealth = nil
            state.lastModel = nil
            state.modelMismatch = 0
            state.pendingModelTransition = nil
            state.silentAimData.lastShotTime = 0
            state.silentAimData.shotFired = false
            state.silentAimData.shotData = nil
            pedGenerationState('reset', state)
            state.policyRevision = detectionConfigRevision
            return
        end
        teleportContinuityState('reset', state)
        state.lastVehicleCoords = nil
        state.lastVehicle = 0
        state.lastVehiclePlate = nil
        state.lastHealth = nil
        state.lastModel = nil
        state.modelMismatch = 0
        state.pendingModelTransition = nil
        state.freecam = 0
        state.freecamNextCheckAt = 0
        state.freecamLastRotation = nil
        state.teleportInVehicle = false
        state.lastVehicleEngineHealth = nil
        state.lastVehicleColour = nil
        state.vehicleColourChanges = 0
        state.vehicleColourWindowAt = 0
        state.vehicleHeightFreezeValue = nil
        state.vehicleHeightFreezeZ = nil
        state.lastArmourValue = nil
        state.lastAmmoTotal = nil
        state.lastOnFootCoords = nil
        state.transitionSettleUntil = 0
        state.settleFromPedChange = false
        state.disarmedWeaponAmmo = {}
        state.suspectWeaponAmmo = {}
        state.weaponReportedAt = {}
        state.weaponMissStreak = {}
        state.lastOnFootAt = 0
        state.wasInVehicleSample = false
        state.speedNextCheckAt = 0
        state.invisibleNextCheckAt = 0
        state.ragdollNextCheckAt = 0
        state.nightVisionNextCheckAt = 0
        state.pedModelNextCheckAt = 0
        state.afkNextCheckAt = 0
        state.protectionNextCheckAt = 0
        state.combatProofNextCheckAt = 0
        state.speed = 0
        state.invisible = 0
        state.invincible = 0
        state.proofs = 0
        state.ragdoll = 0
        state.spectate = 0
        state.nightVision = 0
        state.stamina = 0
        state.inputBox = 0
        state.aimSnap = 0
        state.silentAim = 0
        state.lastCamRot = nil
        state.lastVehicleHijackEvent = 0
        state.vehicleHijackStrikes = 0
        state.vehicleHijackStrikeStarted = 0
        state.vehicleHijackEntered = 0
        state.vehicleHijackEnteredAt = 0
        state.weaponAmmo = {}
        state.weaponDamage = {}
        state.weaponDamageNextCheckAt = 0
        state.weaponComponentCursor = nil
        state.weaponAmmoNextCheckAt = 0
        state.weaponInventoryNextCheckAt = 0
        state.pickupNextCheckAt = 0
        state.weaponCatalog = nil
        state.knownVehicles = {}
        state.ownedVehicles = {}
        state.vehicleHealth = {}
        state.vehicleHealthNext = {}
        state.magnetoAirborneStreaks = {}
        state.vehiclePoolBaselineReady = false
        state.lastShotAt = 0
        state.lastShotPed = 0
        state.lastShotWeapon = 0
        state.lastShotAmmo = -1
        state.lastShotClip = -1
        state.silentAimData = {
            lastShotTime = 0,
            shotFired = false,
            shotData = nil,
            lastCameraRotation = nil,
            lastMovementTime = 0,
            mouseVelocity = 0,
            recentHits = {},
            totalSuspiciousShots = 0,
        }
        state.silentAimTarget = { shots = {}, hits = {} }
        state.aimReferenceCamRot = nil
        state.aimReferenceHeading = 0
        state.aimLastFov = 0
        state.aimLastInput = 0
        state.aimSteadyFrames = 0
        state.aimInternalStrikes = 0
        state.aimLastWeaponBlocked = 0
        state.aimLastCollision = 0
        state.aimLastWeaponChanged = 0
        state.aimLastWeapon = -1569615261
        local strikesCleared, strikeLedgerIntact = strikeLedger(
            'clear-all', state, nil, nil, nil, strikeLedgerMutation
        )
        if (strikesCleared ~= true or strikeLedgerIntact ~= true) and reportTamper then
            reportTamper('wails-private-state-leak', 'legacy-strike-clear-all')
        end
        pedGenerationState('reset', state)
        state.policyRevision = detectionConfigRevision
    end

    local function syncLegacyPolicyRevision()
        local state = suite.states
        local appliedRevision = nil
        local intact = true
        if appliedPolicyRevisionA == appliedPolicyRevisionB then
            appliedRevision = appliedPolicyRevisionA
        elseif state.policyRevision == appliedPolicyRevisionA then
            appliedRevision = appliedPolicyRevisionA
            intact = false
        elseif state.policyRevision == appliedPolicyRevisionB then
            appliedRevision = appliedPolicyRevisionB
            intact = false
        else
            appliedRevision = appliedPolicyRevisionA
            intact = false
        end
        appliedPolicyRevisionA = appliedRevision
        appliedPolicyRevisionB = appliedRevision
        if state.policyRevision ~= appliedRevision then
            state.policyRevision = appliedRevision
            intact = false
        end
        if not intact then
            reportTamper('wails-private-state-leak', 'legacy-policy-revision')
        end
        if appliedRevision ~= detectionConfigRevision then
            resetRuntimeState()
            appliedPolicyRevisionA = detectionConfigRevision
            appliedPolicyRevisionB = detectionConfigRevision
            state.policyRevision = detectionConfigRevision
            return true
        end
        return false
    end

    local trustedLegacyLocalGuard = {
        suite = suite,
        states = suite.states,
        menuTextures = suite.menuTextures,
        vmenuTextures = suite.vmenuTextures,
        afkTasks = suite.afkTasks,
        standardWeaponNames = suite.standardWeaponNames,
        standardWeaponDamages = suite.standardWeaponDamages,
        weaponComponentNames = suite.weaponComponentNames,
        extraPickupNames = suite.extraPickupNames,
        enabled = enabled,
        enabledAuthorityA = enabled,
        enabledAuthorityB = enabled,
        enabledAuthorityC = enabled,
        enabledAuthorityD = enabled,
        enabledAuthorityE = enabled,
        waitForGameplayDetection = waitForGameplayDetection,
        commitGameplayDetection = commitGameplayDetection,
        native = native,
        report = report,
        reportAuthorityA = report,
        reportAuthorityB = report,
        reportAuthorityC = report,
        reportAuthorityD = report,
        reportAuthorityE = report,
        hasGrant = hasGrant,
        confirm = confirm,
        resetRuntimeState = resetRuntimeState,
        syncLegacyPolicyRevision = syncLegacyPolicyRevision,
        pedGenerationState = pedGenerationState,
        teleportContinuityState = teleportContinuityState,
        spoofedBulletChallengeState = spoofedBulletChallengeState,
        spoofedBulletChallengeMutation = spoofedBulletChallengeMutation,
        weaponInventoryBaselineLatch = weaponInventoryBaselineLatch,
        strikeLedger = strikeLedger,
        strikeLedgerMutation = strikeLedgerMutation,
        allowedWeaponsAuthority = allowedWeaponsAuthority,
        allowedWeaponsMutation = allowedWeaponsMutation,
        allowedWeaponsBatch = allowedWeaponsBatch,
        textureBaselineAuthority = textureBaselineAuthority,
        textureBaselineMutation = textureBaselineMutation,
        normalizedWeaponHash = normalizedWeaponHash,
        buildWeaponCatalog = buildWeaponCatalog,
        stateBagPayloadExceedsBounds = stateBagPayloadExceedsBounds,
        hasAuthorizedLegacyDevtoolsBrowser = hasAuthorizedLegacyDevtoolsBrowser,
        togglePickupForPlayer = togglePickupForPlayer,
        deleteVehicle = deleteVehicle,
        markEntityAsMission = markEntityAsMission,
        removeWeaponFromPed = removeWeaponFromPed,
        clearLastWeaponDamage = clearLastWeaponDamage,
        setWeaponDamageModifier = setWeaponDamageModifier,
        detachAndDeleteEntity = detachAndDeleteEntity,
    }

    privateInternalApis.LegacyDetectionAuthorityFence = (function(guard)
        local expectedSuite = guard.suite
        local expectedSuiteStates = guard.states
        local expectedSuiteMenuTextures = guard.menuTextures
        local expectedSuiteVmenuTextures = guard.vmenuTextures
        local expectedSuiteAfkTasks = guard.afkTasks
        local expectedSuiteStandardWeaponNames = guard.standardWeaponNames
        local expectedSuiteStandardWeaponDamages = guard.standardWeaponDamages
        local expectedSuiteWeaponComponentNames = guard.weaponComponentNames
        local expectedSuiteExtraPickupNames = guard.extraPickupNames
        local expectedEnabled = guard.enabled
        local expectedWaitForGameplayDetection = guard.waitForGameplayDetection
        local expectedCommitGameplayDetection = guard.commitGameplayDetection
        local expectedNative = guard.native
        local expectedReport = guard.report
        local expectedHasGrant = guard.hasGrant
        local expectedConfirm = guard.confirm
        local expectedResetRuntimeState = guard.resetRuntimeState
        local expectedSyncLegacyPolicyRevision = guard.syncLegacyPolicyRevision
        local expectedPedGenerationState = guard.pedGenerationState
        local expectedTeleportContinuityState = guard.teleportContinuityState
        local expectedSpoofedBulletChallengeState = guard.spoofedBulletChallengeState
        local expectedSpoofedBulletChallengeMutation = guard.spoofedBulletChallengeMutation
        local expectedWeaponInventoryBaselineLatch = guard.weaponInventoryBaselineLatch
        local expectedStrikeLedger = guard.strikeLedger
        local expectedStrikeLedgerMutation = guard.strikeLedgerMutation
        local expectedAllowedWeaponsAuthority = guard.allowedWeaponsAuthority
        local expectedAllowedWeaponsMutation = guard.allowedWeaponsMutation
        local expectedAllowedWeaponsBatch = guard.allowedWeaponsBatch
        local expectedTextureBaselineAuthority = guard.textureBaselineAuthority
        local expectedTextureBaselineMutation = guard.textureBaselineMutation
        local expectedNormalizedWeaponHash = guard.normalizedWeaponHash
        local expectedBuildWeaponCatalog = guard.buildWeaponCatalog
        local expectedStateBagPayloadExceedsBounds = guard.stateBagPayloadExceedsBounds
        local expectedHasAuthorizedLegacyDevtoolsBrowser = guard.hasAuthorizedLegacyDevtoolsBrowser
        local expectedTogglePickupForPlayer = guard.togglePickupForPlayer
        local expectedDeleteVehicle = guard.deleteVehicle
        local expectedMarkEntityAsMission = guard.markEntityAsMission
        local expectedRemoveWeaponFromPed = guard.removeWeaponFromPed
        local expectedClearLastWeaponDamage = guard.clearLastWeaponDamage
        local expectedSetWeaponDamageModifier = guard.setWeaponDamageModifier
        local expectedDetachAndDeleteEntity = guard.detachAndDeleteEntity
        local expectedIsDetectionEnabled = isDetectionEnabled
        local expectedTrustedBanPlayer = trustedBanPlayer
        local constructionIntact = Trusted.type(expectedSuite) == 'table'
            and Trusted.type(expectedSuiteStates) == 'table'
            and Trusted.type(expectedSuiteMenuTextures) == 'table'
            and Trusted.type(expectedSuiteVmenuTextures) == 'table'
            and Trusted.type(expectedSuiteAfkTasks) == 'table'
            and Trusted.type(expectedSuiteStandardWeaponNames) == 'table'
            and Trusted.type(expectedSuiteStandardWeaponDamages) == 'table'
            and Trusted.type(expectedSuiteWeaponComponentNames) == 'table'
            and Trusted.type(expectedSuiteExtraPickupNames) == 'table'
            and Trusted.type(expectedEnabled) == 'function'
            and Trusted.type(expectedWaitForGameplayDetection) == 'function'
            and Trusted.type(expectedCommitGameplayDetection) == 'function'
            and Trusted.type(expectedNative) == 'function'
            and Trusted.type(expectedReport) == 'function'
            and Trusted.type(expectedHasGrant) == 'function'
            and Trusted.type(expectedConfirm) == 'function'
            and Trusted.type(expectedResetRuntimeState) == 'function'
            and Trusted.type(expectedSyncLegacyPolicyRevision) == 'function'
            and Trusted.type(expectedPedGenerationState) == 'function'
            and Trusted.type(expectedTeleportContinuityState) == 'function'
            and Trusted.type(expectedSpoofedBulletChallengeState) == 'function'
            and Trusted.type(expectedSpoofedBulletChallengeMutation) == 'function'
            and Trusted.type(expectedWeaponInventoryBaselineLatch) == 'function'
            and Trusted.type(expectedStrikeLedger) == 'function'
            and Trusted.type(expectedStrikeLedgerMutation) == 'function'
            and Trusted.type(expectedAllowedWeaponsAuthority) == 'function'
            and Trusted.type(expectedAllowedWeaponsMutation) == 'function'
            and Trusted.type(expectedAllowedWeaponsBatch) == 'function'
            and Trusted.type(expectedTextureBaselineAuthority) == 'function'
            and Trusted.type(expectedTextureBaselineMutation) == 'function'
            and Trusted.type(expectedNormalizedWeaponHash) == 'function'
            and Trusted.type(expectedBuildWeaponCatalog) == 'function'
            and Trusted.type(expectedStateBagPayloadExceedsBounds) == 'function'
            and Trusted.type(expectedHasAuthorizedLegacyDevtoolsBrowser) == 'function'
            and Trusted.type(expectedTogglePickupForPlayer) == 'function'
            and Trusted.type(expectedDeleteVehicle) == 'function'
            and Trusted.type(expectedMarkEntityAsMission) == 'function'
            and Trusted.type(expectedRemoveWeaponFromPed) == 'function'
            and Trusted.type(expectedClearLastWeaponDamage) == 'function'
            and Trusted.type(expectedSetWeaponDamageModifier) == 'function'
            and Trusted.type(expectedDetachAndDeleteEntity) == 'function'
            and Trusted.type(expectedIsDetectionEnabled) == 'function'
            and Trusted.type(expectedTrustedBanPlayer) == 'function'

        return function(context) LPH_ATTRIBUTES(PRESET(FAST))
            if constructionIntact
                and suite == expectedSuite
                and Trusted.rawget(expectedSuite, 'states') == expectedSuiteStates
                and Trusted.rawget(expectedSuite, 'menuTextures') == expectedSuiteMenuTextures
                and Trusted.rawget(expectedSuite, 'vmenuTextures') == expectedSuiteVmenuTextures
                and Trusted.rawget(expectedSuite, 'afkTasks') == expectedSuiteAfkTasks
                and Trusted.rawget(expectedSuite, 'standardWeaponNames') == expectedSuiteStandardWeaponNames
                and Trusted.rawget(expectedSuite, 'standardWeaponDamages') == expectedSuiteStandardWeaponDamages
                and Trusted.rawget(expectedSuite, 'weaponComponentNames') == expectedSuiteWeaponComponentNames
                and Trusted.rawget(expectedSuite, 'extraPickupNames') == expectedSuiteExtraPickupNames
                and enabled == expectedEnabled
                and waitForGameplayDetection == expectedWaitForGameplayDetection
                and commitGameplayDetection == expectedCommitGameplayDetection
                and native == expectedNative
                and report == expectedReport
                and hasGrant == expectedHasGrant
                and confirm == expectedConfirm
                and resetRuntimeState == expectedResetRuntimeState
                and syncLegacyPolicyRevision == expectedSyncLegacyPolicyRevision
                and pedGenerationState == expectedPedGenerationState
                and teleportContinuityState == expectedTeleportContinuityState
                and spoofedBulletChallengeState == expectedSpoofedBulletChallengeState
                and spoofedBulletChallengeMutation == expectedSpoofedBulletChallengeMutation
                and weaponInventoryBaselineLatch == expectedWeaponInventoryBaselineLatch
                and strikeLedger == expectedStrikeLedger
                and strikeLedgerMutation == expectedStrikeLedgerMutation
                and allowedWeaponsAuthority == expectedAllowedWeaponsAuthority
                and allowedWeaponsMutation == expectedAllowedWeaponsMutation
                and allowedWeaponsBatch == expectedAllowedWeaponsBatch
                and textureBaselineAuthority == expectedTextureBaselineAuthority
                and textureBaselineMutation == expectedTextureBaselineMutation
                and normalizedWeaponHash == expectedNormalizedWeaponHash
                and buildWeaponCatalog == expectedBuildWeaponCatalog
                and stateBagPayloadExceedsBounds == expectedStateBagPayloadExceedsBounds
                and hasAuthorizedLegacyDevtoolsBrowser == expectedHasAuthorizedLegacyDevtoolsBrowser
                and togglePickupForPlayer == expectedTogglePickupForPlayer
                and deleteVehicle == expectedDeleteVehicle
                and markEntityAsMission == expectedMarkEntityAsMission
                and removeWeaponFromPed == expectedRemoveWeaponFromPed
                and clearLastWeaponDamage == expectedClearLastWeaponDamage
                and setWeaponDamageModifier == expectedSetWeaponDamageModifier
                and detachAndDeleteEntity == expectedDetachAndDeleteEntity
                and isDetectionEnabled == expectedIsDetectionEnabled
                and trustedBanPlayer == expectedTrustedBanPlayer
            then
                return true
            end
            if reportTamper then
                if not constructionIntact then
                    reportTamper('wails-private-state-leak', 'legacy-caller-reader:' .. Trusted.tostring(context))
                end
                if suite ~= expectedSuite then
                    reportTamper('wails-private-state-leak', 'legacy-caller-local:suite')
                end
                if Trusted.rawget(expectedSuite, 'states') ~= expectedSuiteStates then
                    reportTamper('wails-private-state-leak', 'legacy-caller-suite.states')
                end
                if Trusted.rawget(expectedSuite, 'menuTextures') ~= expectedSuiteMenuTextures then
                    reportTamper('wails-private-state-leak', 'legacy-caller-suite.menuTextures')
                end
                if Trusted.rawget(expectedSuite, 'vmenuTextures') ~= expectedSuiteVmenuTextures then
                    reportTamper('wails-private-state-leak', 'legacy-caller-suite.vmenuTextures')
                end
                if Trusted.rawget(expectedSuite, 'afkTasks') ~= expectedSuiteAfkTasks then
                    reportTamper('wails-private-state-leak', 'legacy-caller-suite.afkTasks')
                end
                if Trusted.rawget(expectedSuite, 'standardWeaponNames') ~= expectedSuiteStandardWeaponNames then
                    reportTamper('wails-private-state-leak', 'legacy-caller-suite.standardWeaponNames')
                end
                if Trusted.rawget(expectedSuite, 'standardWeaponDamages') ~= expectedSuiteStandardWeaponDamages then
                    reportTamper('wails-private-state-leak', 'legacy-caller-suite.standardWeaponDamages')
                end
                if Trusted.rawget(expectedSuite, 'weaponComponentNames') ~= expectedSuiteWeaponComponentNames then
                    reportTamper('wails-private-state-leak', 'legacy-caller-suite.weaponComponentNames')
                end
                if Trusted.rawget(expectedSuite, 'extraPickupNames') ~= expectedSuiteExtraPickupNames then
                    reportTamper('wails-private-state-leak', 'legacy-caller-suite.extraPickupNames')
                end
                if enabled ~= expectedEnabled then
                    reportTamper('wails-private-state-leak', 'legacy-caller-local:enabled')
                end
                if waitForGameplayDetection ~= expectedWaitForGameplayDetection then
                    reportTamper('wails-private-state-leak', 'legacy-caller-local:waitForGameplayDetection')
                end
                if commitGameplayDetection ~= expectedCommitGameplayDetection then
                    reportTamper('wails-private-state-leak', 'legacy-caller-local:commitGameplayDetection')
                end
                if native ~= expectedNative then
                    reportTamper('wails-private-state-leak', 'legacy-caller-local:native')
                end
                if report ~= expectedReport then
                    reportTamper('wails-private-state-leak', 'legacy-caller-local:report')
                end
                if hasGrant ~= expectedHasGrant then
                    reportTamper('wails-private-state-leak', 'legacy-caller-local:hasGrant')
                end
                if confirm ~= expectedConfirm then
                    reportTamper('wails-private-state-leak', 'legacy-caller-local:confirm')
                end
                if resetRuntimeState ~= expectedResetRuntimeState then
                    reportTamper('wails-private-state-leak', 'legacy-caller-local:resetRuntimeState')
                end
                if syncLegacyPolicyRevision ~= expectedSyncLegacyPolicyRevision then
                    reportTamper('wails-private-state-leak', 'legacy-caller-local:syncLegacyPolicyRevision')
                end
                if pedGenerationState ~= expectedPedGenerationState then
                    reportTamper('wails-private-state-leak', 'legacy-caller-local:pedGenerationState')
                end
                if teleportContinuityState ~= expectedTeleportContinuityState then
                    reportTamper('wails-private-state-leak', 'legacy-caller-local:teleportContinuityState')
                end
                if spoofedBulletChallengeState ~= expectedSpoofedBulletChallengeState then
                    reportTamper('wails-private-state-leak', 'legacy-caller-local:spoofedBulletChallengeState')
                end
                if spoofedBulletChallengeMutation ~= expectedSpoofedBulletChallengeMutation then
                    reportTamper('wails-private-state-leak', 'legacy-caller-local:spoofedBulletChallengeMutation')
                end
                if weaponInventoryBaselineLatch ~= expectedWeaponInventoryBaselineLatch then
                    reportTamper('wails-private-state-leak', 'legacy-caller-local:weaponInventoryBaselineLatch')
                end
                if strikeLedger ~= expectedStrikeLedger then
                    reportTamper('wails-private-state-leak', 'legacy-caller-local:strikeLedger')
                end
                if strikeLedgerMutation ~= expectedStrikeLedgerMutation then
                    reportTamper('wails-private-state-leak', 'legacy-caller-local:strikeLedgerMutation')
                end
                if allowedWeaponsAuthority ~= expectedAllowedWeaponsAuthority then
                    reportTamper('wails-private-state-leak', 'legacy-caller-local:allowedWeaponsAuthority')
                end
                if allowedWeaponsMutation ~= expectedAllowedWeaponsMutation then
                    reportTamper('wails-private-state-leak', 'legacy-caller-local:allowedWeaponsMutation')
                end
                if allowedWeaponsBatch ~= expectedAllowedWeaponsBatch then
                    reportTamper('wails-private-state-leak', 'legacy-caller-local:allowedWeaponsBatch')
                end
                if textureBaselineAuthority ~= expectedTextureBaselineAuthority then
                    reportTamper('wails-private-state-leak', 'legacy-caller-local:textureBaselineAuthority')
                end
                if textureBaselineMutation ~= expectedTextureBaselineMutation then
                    reportTamper('wails-private-state-leak', 'legacy-caller-local:textureBaselineMutation')
                end
                if normalizedWeaponHash ~= expectedNormalizedWeaponHash then
                    reportTamper('wails-private-state-leak', 'legacy-caller-local:normalizedWeaponHash')
                end
                if buildWeaponCatalog ~= expectedBuildWeaponCatalog then
                    reportTamper('wails-private-state-leak', 'legacy-caller-local:buildWeaponCatalog')
                end
                if stateBagPayloadExceedsBounds ~= expectedStateBagPayloadExceedsBounds then
                    reportTamper('wails-private-state-leak', 'legacy-caller-local:stateBagPayloadExceedsBounds')
                end
                if hasAuthorizedLegacyDevtoolsBrowser ~= expectedHasAuthorizedLegacyDevtoolsBrowser then
                    reportTamper('wails-private-state-leak', 'legacy-caller-local:hasAuthorizedLegacyDevtoolsBrowser')
                end
                if togglePickupForPlayer ~= expectedTogglePickupForPlayer then
                    reportTamper('wails-private-state-leak', 'legacy-caller-local:togglePickupForPlayer')
                end
                if deleteVehicle ~= expectedDeleteVehicle then
                    reportTamper('wails-private-state-leak', 'legacy-caller-local:deleteVehicle')
                end
                if markEntityAsMission ~= expectedMarkEntityAsMission then
                    reportTamper('wails-private-state-leak', 'legacy-caller-local:markEntityAsMission')
                end
                if removeWeaponFromPed ~= expectedRemoveWeaponFromPed then
                    reportTamper('wails-private-state-leak', 'legacy-caller-local:removeWeaponFromPed')
                end
                if clearLastWeaponDamage ~= expectedClearLastWeaponDamage then
                    reportTamper('wails-private-state-leak', 'legacy-caller-local:clearLastWeaponDamage')
                end
                if setWeaponDamageModifier ~= expectedSetWeaponDamageModifier then
                    reportTamper('wails-private-state-leak', 'legacy-caller-local:setWeaponDamageModifier')
                end
                if detachAndDeleteEntity ~= expectedDetachAndDeleteEntity then
                    reportTamper('wails-private-state-leak', 'legacy-caller-local:detachAndDeleteEntity')
                end
                if isDetectionEnabled ~= expectedIsDetectionEnabled then
                    reportTamper('wails-private-state-leak', 'enabled-inline-local')
                end
                if trustedBanPlayer ~= expectedTrustedBanPlayer then
                    reportTamper('wails-private-state-leak', 'report-inline-local')
                end
            end
            return false
        end
    end)(trustedLegacyLocalGuard)
    trustedDebugReferenceBaseline.legacyDetectionAuthorityFence =
        privateInternalApis.LegacyDetectionAuthorityFence
    nativeSnapshot.__wailsLegacyDetectionAuthorityFence =
        privateInternalApis.LegacyDetectionAuthorityFence

    threadRuntime.create(function()
        while true do
            waitForGameplayDetection(
                'legacyLocalGuard', trustedSessionState.sessionAdmittedAt == 0 and 1250 or 5000
            )
            if not verifySecurityCoroutineContext('legacy-local-guard')
                or not clearCurrentDebugHook('legacy-local-guard')
            then
                if reportTamper then reportTamper('legacy-local', 'execution-context') end
            end
            commitGameplayDetection('legacyLocalGuard', true)
        end
    end, 'legacyLocalGuard')

    local resourceCount = native('GetNumResources', 0)
    for index = 0, resourceCount - 1 do
        local resourceName = native('GetResourceByFindIndex', nil, index)
        if resourceName then
            suite.states.knownResources[resourceName] = true
            if Trusted.string.find(Trusted.string.lower(resourceName), 'vmenu', 1, true) then
                for textureIndex = 1, #suite.vmenuTextures do
                    local _, textureStateIntact = textureBaselineAuthority(
                        'allow', suite.states, suite.vmenuTextures[textureIndex], textureBaselineMutation
                    )
                    if textureStateIntact ~= true and reportTamper then
                        reportTamper('wails-private-state-leak', 'texture-baseline-vmenu-bootstrap')
                    end
                end
            end
        end
    end

    for i = 1, #suite.menuTextures do
        local texture = suite.menuTextures[i]
        native('SetStreamedTextureDictAsNoLongerNeeded', nil, texture)
        local textureAllowed, textureStateIntact = textureBaselineAuthority(
            'contains', suite.states, texture
        )
        if textureStateIntact ~= true and reportTamper then
            reportTamper('wails-private-state-leak', 'texture-baseline-bootstrap-read')
        end
        if textureAllowed or native('HasStreamedTextureDictLoaded', false, texture) then
            local _, allowStateIntact = textureBaselineAuthority(
                'allow', suite.states, texture, textureBaselineMutation
            )
            if allowStateIntact ~= true and reportTamper then
                reportTamper('wails-private-state-leak', 'texture-baseline-bootstrap-write')
            end
        end
    end
    local textureBootstrapSealed = textureBaselineAuthority(
        'seal-bootstrap', suite.states, nil, textureBaselineMutation
    )
    if textureBootstrapSealed ~= true and reportTamper then
        reportTamper('wails-private-state-leak', 'texture-baseline-bootstrap-seal')
    end

    internalAddEventHandler('onClientResourceStart', function(resourceName)
        if Trusted.type(resourceName) ~= 'string' then return end
        resetStrike('resource-heartbeat:' .. resourceName)
        trustedSessionState.resourceHeartbeats[resourceName] = nil
        Trusted.ExportOwnership.seen[resourceName] = nil
        local now = native('GetGameTimer', 0)
        local graceRemaining = (trustedSessionState.resourceCatalogGraceUntil - now) % 4294967296
        local catalogGrace = graceRemaining > 0 and graceRemaining < 2147483648
        if enabled('AntiResourceInjection') and trustedSessionState.resourceCatalogReady
            and not catalogGrace and trustedSessionState.expectedResources[resourceName] ~= true
            and not hasGrant('resource')
        then
            confirm(
                'AntiResourceInjection', 'resource-start', 2, 10000,
                'Player tried to use resource injection (V38): ' .. resourceName, 'resource'
            )
        end
        suite.states.knownResources[resourceName] = true
        if Trusted.string.find(Trusted.string.lower(resourceName), 'vmenu', 1, true) then
            for textureIndex = 1, #suite.vmenuTextures do
                local _, textureStateIntact = textureBaselineAuthority(
                    'allow', suite.states, suite.vmenuTextures[textureIndex], textureBaselineMutation
                )
                if textureStateIntact ~= true and reportTamper then
                    reportTamper('wails-private-state-leak', 'texture-baseline-vmenu-start')
                end
            end
        end
    end)

    internalAddEventHandler('onClientResourceStop', function(resourceName)
        if Trusted.type(resourceName) ~= 'string' then return end
        trustedSessionState.resourceHeartbeats[resourceName] = nil
        Trusted.ExportOwnership.seen[resourceName] = nil
        if resourceName == native('GetCurrentResourceName', 'Wails') then
            local state = suite.states
            if state.pickupSuppressionApplied and Trusted.type(state.pickupHashes) == 'table' then
                local playerId = native('PlayerId', -1)
                if playerId >= 0 then
                    for index = 1, #state.pickupHashes do
                        togglePickupForPlayer(playerId, state.pickupHashes[index], true)
                    end
                end
                state.pickupSuppressionApplied = false
            end
            return
        end
        local now = native('GetGameTimer', 0)
        local graceRemaining = (trustedSessionState.resourceCatalogGraceUntil - now) % 4294967296
        local catalogGrace = graceRemaining > 0 and graceRemaining < 2147483648
        if enabled('AntiResourceStop') and trustedSessionState.resourceCatalogReady
            and not catalogGrace and trustedSessionState.expectedResources[resourceName] == true
            and not hasGrant('resource')
        then
            confirm(
                'AntiResourceStop', 'resource-stop:' .. resourceName, 2, 15000,
                'Player tried to stop resource (V39): ' .. resourceName, 'resource'
            )
        end
    end)

    threadRuntime.create(function() LPH_ATTRIBUTES(PRESET(FAST))
        local nextScanAt = 0
        local HEARTBEAT_ROTATION = 3
        local heartbeatPhase = 0
        local INJECTION_BATCH, OWN_EXPORT_BATCH = 25, 5
        local lvSectionOpen = false
        local function lvSection(name) LPH_ATTRIBUTES(PRESET(FAST))
            if lvSectionOpen then
                if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end
                lvSectionOpen = false
            end
            if name ~= nil and Trusted.PROFILER_SCOPES then lvSectionOpen = Trusted.profilerScopeBegin(name) == true end
        end
        while true do
            local scanWaitMs = 1000
            if trustedSessionState.sessionAdmittedAt ~= 0 and trustedSessionState.resourceCatalogReady
                and nextScanAt ~= 0
            then
                local untilScan = (nextScanAt - native('GetGameTimer', 0)) % 4294967296
                scanWaitMs = untilScan < 2147483648
                    and Trusted.math.max(100, Trusted.math.min(5000, untilScan)) or 100
            end
            waitForGameplayDetection('resourceLiveness', scanWaitMs)
            local now = native('GetGameTimer', 0)
            local graceRemaining = 0
            local untilNextScan = (nextScanAt - now) % 4294967296
            if nextScanAt ~= 0 and untilNextScan > 0 and untilNextScan < 2147483648
                or not trustedSessionState.resourceCatalogReady
            then
                goto continueResourceScan
            end
            nextScanAt = (now + Trusted.math.random(8500, 11500)) % 4294967296
            graceRemaining = (trustedSessionState.resourceCatalogGraceUntil - now) % 4294967296
            if graceRemaining > 0 and graceRemaining < 2147483648 then goto continueResourceScan end

            if enabled('AntiResourceInjection') then
                if Trusted.PROFILER_SCOPES then lvSection('liveness:injection') end
                local count = native('GetNumResources', 0)
                local resourceByIndexFn = privatePinnedNative('GetResourceByFindIndex')
                local resourceStateFn = privatePinnedNative('GetResourceState')
                for index = 0, count - 1 do
                    if index > 0 and index % INJECTION_BATCH == 0 then
                        if Trusted.PROFILER_SCOPES_ANY and lvSectionOpen then lvSection(nil) end
                        waitForGameplayDetection('resourceLiveness', 10, true)
                        if Trusted.PROFILER_SCOPES then lvSection('liveness:injection') end
                    end
                    local candidateOk, candidateValue = Trusted.pcall(resourceByIndexFn, index)
                    local candidate = candidateOk and candidateValue or nil
                    local stateOk, stateValue = false, nil
                    if candidate and candidate ~= '_cfx_internal' then
                        stateOk, stateValue = Trusted.pcall(resourceStateFn, candidate)
                    end
                    if candidate and candidate ~= '_cfx_internal'
                        and (stateOk and stateValue or 'missing') == 'started'
                        and trustedSessionState.expectedResources[candidate] ~= true
                    then
                        report('AntiResourceInjection', 'Player tried to use resource injection (V40): ' .. candidate)
                        break
                    end
                end
            end

            if enabled('AntiResourceStop') then
                if Trusted.PROFILER_SCOPES then lvSection('liveness:stop') end
                local checked = 0
                local instrumented = 0
                heartbeatPhase = (heartbeatPhase + 1) % HEARTBEAT_ROTATION
                local resourceStateFn = privatePinnedNative('GetResourceState')
                local resourceMetadataFn = privatePinnedNative('GetResourceMetadata')
                for resourceName in Trusted.pairs(trustedSessionState.expectedResources) do
                    if resourceName ~= '_cfx_internal' then
                        local stateOk, stateValue = Trusted.pcall(resourceStateFn, resourceName)
                        local state = stateOk and stateValue or 'missing'
                        if state ~= 'started' then
                            confirm(
                                'AntiResourceStop', 'resource-stop:' .. resourceName, 2, 15000,
                                'Player tried to stop resource (V41): ' .. resourceName, 'resource'
                            )
                            break
                        end
                        local metadataOk, metadataValue = Trusted.pcall(
                            resourceMetadataFn, resourceName, 'wails_shared_integration', 0
                        )
                        local isInstrumented = (metadataOk and metadataValue or nil) == '6'
                        if isInstrumented then instrumented = instrumented + 1 end
                        if isInstrumented and instrumented % HEARTBEAT_ROTATION == heartbeatPhase then
                            local callOk, alive, heartbeat = Trusted.pcall(function()
                                return nativeSnapshot.exports[resourceName]:WailsIsAlive()
                            end)
                            if callOk and Trusted.type(alive) == 'table' then
                                heartbeat = alive.heartbeat or alive[2]
                                alive = alive.alive ~= nil and alive.alive or alive[1]
                            end
                            local heartbeatFresh = callOk and alive == true
                                and Trusted.type(heartbeat) == 'number'
                                and heartbeat == heartbeat
                                and heartbeat >= 0 and heartbeat <= 4294967295
                                and heartbeat == Trusted.math.floor(heartbeat)
                                and (now - heartbeat) % 4294967296 <= 5000
                            local heartbeatState = trustedSessionState.resourceHeartbeats[resourceName]
                            if Trusted.type(heartbeatState) ~= 'table' then
                                heartbeatState = { armed = false, last = nil }
                                trustedSessionState.resourceHeartbeats[resourceName] = heartbeatState
                            end
                            if heartbeatFresh then
                                if heartbeatState.last ~= nil and heartbeatState.last ~= heartbeat then
                                    heartbeatState.armed = true
                                end
                                heartbeatState.last = heartbeat
                                resetStrike('resource-heartbeat:' .. resourceName)
                            elseif heartbeatState.armed then
                                confirm(
                                    'AntiResourceStop', 'resource-heartbeat:' .. resourceName, 2, 45000,
                                    'Player tried to stop resource (V42): ' .. resourceName, 'resource'
                                )
                                break
                            else
                                resetStrike('resource-heartbeat:' .. resourceName)
                            end
                        end
                        checked = checked + 1
                        if checked % 5 == 0 then
                            if Trusted.PROFILER_SCOPES_ANY and lvSectionOpen then lvSection(nil) end
                            waitForGameplayDetection('resourceLiveness', 10, true)
                            if Trusted.PROFILER_SCOPES then lvSection('liveness:stop') end
                        end
                    end
                end
            end

            do
            local hijackOn, stopOn = enabled('AntiResourceHijack'), enabled('AntiResourceStop')
            if hijackOn or stopOn then
                local ownership = Trusted.ExportOwnership
                local probe = Trusted.ProbeExportHandlers
                if hijackOn then
                    if Trusted.PROFILER_SCOPES then lvSection('liveness:hijackOwn') end
                    local observed = clientDevMode and {} or nil
                    local exportName, found, expected = nil, nil, nil
                    local registrations = Trusted.ExportRegistrations
                    local ownNames = {}
                    for name in Trusted.pairs(registrations) do ownNames[#ownNames + 1] = name end
                    for ownIndex = 1, #ownNames do
                        local name = ownNames[ownIndex]
                        local registered = registrations[name]
                        if registered ~= nil then
                            exportName, found, expected = ownership.judgeOwnOne(name, registered, probe, observed)
                            if exportName ~= nil then break end
                        end
                        if ownIndex % OWN_EXPORT_BATCH == 0 and ownIndex < #ownNames then
                            if Trusted.PROFILER_SCOPES_ANY and lvSectionOpen then lvSection(nil) end
                            waitForGameplayDetection('resourceLiveness', 10, true)
                            if Trusted.PROFILER_SCOPES then lvSection('liveness:hijackOwn') end
                        end
                    end
                    if observed ~= nil then
                        local parts = {}
                        for exportKey, answers in Trusted.pairs(observed) do
                            parts[#parts + 1] = exportKey .. '=' .. Trusted.tostring(answers)
                        end
                        Trusted.devLog('export-owner: ' .. Trusted.table.concat(parts, ' '))
                    end
                    if exportName ~= nil then
                        confirm(
                            'AntiResourceHijack', 'export-owner:' .. exportName, 2, ownership.ownWindowMs,
                            'Player tried to hijack resource (V43)'
                        )
                    end
                end
                if Trusted.PROFILER_SCOPES then lvSection('liveness:exportResources') end
                ownership.phase = (ownership.phase + 1) % ownership.resourceRotation
                local metadataCountFn = privatePinnedNative('GetNumResourceMetadata')
                local metadataValueFn = privatePinnedNative('GetResourceMetadata')
                local stateFn = privatePinnedNative('GetResourceState')
                local ownName = native('GetCurrentResourceName', 'Wails')
                local position, probed = 0, 0
                for resourceName in Trusted.pairs(trustedSessionState.expectedResources) do
                    position = position + 1
                    if position % ownership.resourceRotation == ownership.phase
                        and resourceName ~= '_cfx_internal' and resourceName ~= ownName
                    then
                        local markerOk, marker = Trusted.pcall(
                            metadataValueFn, resourceName, 'wails_shared_integration', 0
                        )
                        if markerOk and (marker == '6' or marker == 'guard') then
                            local verdict, found, declared = ownership.judgeResource(
                                resourceName, probe, metadataCountFn, metadataValueFn
                            )
                            if verdict == 'hijack' and hijackOn then
                                confirm(
                                    'AntiResourceHijack', 'export-owner:' .. resourceName, 2,
                                    ownership.resourceWindowMs,
                                    'Player tried to hijack resource (V170): ' .. resourceName
                                )
                            elseif verdict == 'vanished' and stopOn then
                                local stateOk, stateValue = Trusted.pcall(stateFn, resourceName)
                                if stateOk and stateValue == 'started' then
                                    confirm(
                                        'AntiResourceStop', 'resource-export:' .. resourceName, 2,
                                        ownership.resourceWindowMs,
                                        'Player tried to stop resource (V44): ' .. resourceName,
                                        'resource'
                                    )
                                end
                            end
                            probed = probed + 1
                            if probed % 8 == 0 then
                                if Trusted.PROFILER_SCOPES_ANY and lvSectionOpen then lvSection(nil) end
                                waitForGameplayDetection('resourceLiveness', 10, true)
                                if Trusted.PROFILER_SCOPES then lvSection('liveness:exportResources') end
                            end
                        end
                    end
                end
            end
            end
            ::continueResourceScan::
            if Trusted.PROFILER_SCOPES_ANY and lvSectionOpen then lvSection(nil) end
            commitGameplayDetection('resourceLiveness', true)
        end
    end, 'resourceLiveness')

    local function deleteOwnedDestroyedVehicle(vehicle)
        if trustedSessionState.legacyDetectionPolicy.DeleteVehicleOnDestroy ~= true then return end
        local playerId = native('PlayerId', -1)
        if native('DoesEntityExist', false, vehicle)
            and native('NetworkGetEntityOwner', -2, vehicle) == playerId
            and native('GetVehicleCauseOfDestruction', 0, vehicle) == 539292904
        then
            deleteVehicle(vehicle)
        end
    end

    function suite.silentAimSkip(reason)
        if not clientDevMode then return end
        local diag = suite.states.silentAimDiag
        local now = native('GetGameTimer', 0)
        if diag[reason] ~= nil and (now - diag[reason]) % 4294967296 < 2000 then return end
        diag[reason] = now
        Trusted.devLog('SilentAim skipped a hit: ' .. reason)
    end

    local function handleLegacyGameEvent(eventName, eventData, directShooter)
        if native('GetInvokingResource', nil) ~= nil then return end
        if Trusted.type(eventName) ~= 'string' then return end
        if directShooter ~= nil and directShooter ~= native('PlayerPedId', 0) then return end

        if (eventName == 'CEventNetworkPlayerCollectedAmbientPickup'
                or eventName == 'CEventNetworkPlayerCollectedPortablePickup')
            and Trusted.type(eventData) == 'table'
        then
            local weaponHash = normalizedWeaponHash(eventData[1])
            if weaponHash ~= nil then
                local _, allowedStateIntact = allowedWeaponsAuthority(
                    'allow', suite.states, weaponHash, allowedWeaponsMutation
                )
                if allowedStateIntact ~= true and reportTamper then
                    reportTamper('wails-private-state-leak', 'allowed-weapon-pickup')
                end
            end
            return
        end

        if eventName == 'CEventNetworkVehicleUndrivable' and Trusted.type(eventData) == 'table' then
            deleteOwnedDestroyedVehicle(eventData[1])
            return
        end

        if eventName == 'CEventNetworkPlayerEnteredVehicle' then
            if enabled('AntiTeleportInVehicle') and Trusted.type(eventData) == 'table' then
                Trusted.pcall(function()
                    local state = suite.states
                    local ped = native('PlayerPedId', 0)
                    local playerId = native('PlayerId', -1)
                    local enteringPed = eventData[1]
                    local vehicle = eventData[2]
                    if ped == 0 or (enteringPed ~= ped and enteringPed ~= playerId)
                        or not native('DoesEntityExist', false, vehicle)
                        or native('GetSeatPedIsTryingToEnter', -1, ped) ~= -3
                        or native('GetPedInVehicleSeat', 0, vehicle, -1) ~= 0
                    then
                        return
                    end

                    local now = native('GetGameTimer', 0)
                    local reseat = state.lastVehicle == vehicle
                        or (state.vehicleHijackEntered == vehicle
                            and (now - state.vehicleHijackEnteredAt) % 4294967296 >= 250
                            and (now - state.vehicleHijackEnteredAt) % 4294967296 <= 10000)
                    if state.vehicleHijackEntered ~= vehicle
                        or (now - state.vehicleHijackEnteredAt) % 4294967296 > 10000
                    then
                        state.vehicleHijackEntered = vehicle
                        state.vehicleHijackEnteredAt = now
                    end
                    if reseat then
                        state.lastVehicleHijackEvent = 0
                        return
                    end
                    if (now - state.lastVehicleHijackEvent) % 4294967296 < 100 then
                        if state.vehicleHijackStrikeStarted == 0
                            or (now - state.vehicleHijackStrikeStarted) % 4294967296 > 10000
                        then
                            state.vehicleHijackStrikeStarted = now
                            state.vehicleHijackStrikes = 0
                        end
                        state.vehicleHijackStrikes = state.vehicleHijackStrikes + 1
                        state.lastVehicleHijackEvent = 0
                        if state.vehicleHijackStrikes >= 3 then
                            state.vehicleHijackStrikes = 0
                            state.vehicleHijackStrikeStarted = now
                            report('AntiTeleportInVehicle', 'Player tried to teleport in vehicle (V45)')
                        end
                    else
                        state.lastVehicleHijackEvent = now
                    end
                end)
            end
            return
        end

        if eventName == 'CEventNetworkEntityDamage' then
            if Trusted.type(eventData) ~= 'table' then return end
            local ped = native('PlayerPedId', 0)
            local victim, attacker, weaponHash = eventData[1], eventData[2], eventData[7]
            if ped == 0 or attacker ~= ped or victim == ped
                or Trusted.type(victim) ~= 'number' or Trusted.type(weaponHash) ~= 'number'
            then
                return
            end
            local antiKill = enabled('AntiKill')
            local aimlessHits = enabled('AntiAimlessHits')
            local wallHits = enabled('AntiWallHits')
            local silentAimV2 = enabled('SilentAimV2')
            if not (antiKill or aimlessHits or wallHits or silentAimV2) then return end
            if native('DoesEntityExist', false, victim) ~= true
                or native('IsPedAPlayer', false, victim) ~= true
            then
                return
            end
            if native('GetWeaponDamageType', 0, weaponHash) ~= 3
                or native('IsPedInAnyVehicle', false, ped, false) == true
            then
                return
            end
            if silentAimV2 and not hasGrant('weapon') then
                local target = suite.states.silentAimTarget
                local limits = suite.silentAimV2
                local hitAt = native('GetGameTimer', 0)
                local group = native('GetWeapontypeGroup', 0, weaponHash)
                local shooterCoords = native('GetEntityCoords', nil, ped)
                local victimCoords = native('GetEntityCoords', nil, victim)
                local judged = group ~= native('GetHashKey', 0, 'GROUP_SHOTGUN')
                    and group ~= native('GetHashKey', 0, 'GROUP_THROWN')
                    and group ~= native('GetHashKey', 0, 'GROUP_HEAVY')
                    and group ~= native('GetHashKey', 0, 'GROUP_MELEE')
                    and native('IsPedRagdoll', false, ped) ~= true
                    and native('IsPedDoingDriveby', false, ped) ~= true
                    and shooterCoords ~= nil and victimCoords ~= nil
                    and #(shooterCoords - victimCoords) >= limits.minDistance
                local victimVehicle = judged and native('GetVehiclePedIsIn', 0, victim, false) or 0
                local recentShot, explained = false, false
                if judged then
                    for index = 1, #target.shots do
                        local shot = target.shots[index]
                        if (hitAt - shot.at) % 4294967296 <= limits.shotWindowMs then
                            recentShot = true
                            if shot.entity ~= 0 and (shot.entity == victim or shot.entity == victimVehicle) then
                                explained = true
                            end
                        end
                    end
                end
                if recentShot and not explained then
                    local playerId = native('PlayerId', -1)
                    local aimOk, aiming, aimEntity = Trusted.pcall(
                        privatePinnedNative('GetEntityPlayerIsFreeAimingAt'), playerId
                    )
                    if aimOk and (aiming == true or aiming == 1)
                        and (aimEntity == victim or (victimVehicle ~= 0 and aimEntity == victimVehicle))
                    then
                        explained = true
                    elseif native('IsPlayerTargettingEntity', false, playerId, victim) == true then
                        explained = true
                    end
                end
                if recentShot then
                    local hits = target.hits
                    for index = #hits, 1, -1 do
                        if (hitAt - hits[index].at) % 4294967296 > limits.hitWindowMs then
                            Trusted.table.remove(hits, index)
                        end
                    end
                    hits[#hits + 1] = { at = hitAt, unexplained = not explained }
                    while #hits > limits.hitSamples do Trusted.table.remove(hits, 1) end
                    local unexplained = 0
                    for index = 1, #hits do
                        if hits[index].unexplained then unexplained = unexplained + 1 end
                    end
                    if not explained then
                        Trusted.devLog(Trusted.string.format(
                            'SilentAimV2 hit on a player the crosshair was not on (%d/%d of the last %d hits)',
                            unexplained, limits.unexplainedLimit, #hits
                        ))
                    end
                    if #hits >= limits.hitSamples and unexplained >= limits.unexplainedLimit then
                        target.hits = {}
                        report('SilentAimV2', 'Player tried to use silent aim (V297)')
                    end
                end
            end
            if not (antiKill or aimlessHits or wallHits) then return end
            if aimlessHits then
                local playerId = native('PlayerId', -1)
                if native('IsPlayerFreeAiming', true, playerId) ~= true
                    and native('IsPlayerTargettingAnything', true, playerId) ~= true
                    and native('IsAimCamActive', true) ~= true
                    and native('IsPedShooting', true, ped) ~= true
                then
                    confirm(
                        'AntiAimlessHits', 'client-not-aiming', 3, 10000,
                        'Player tried to land aimless hits (V46)',
                        'weapon'
                    )
                end
            end
            if wallHits and not (Trusted.type(Trusted.IsAntiEspHidden) == 'function'
                and Trusted.IsAntiEspHidden(victim))
            then
                local probe = privatePinnedNative('StartExpensiveSynchronousShapeTestLosProbe')
                local result = privatePinnedNative('GetShapeTestResult')
                local origins, targets = {}, {}
                origins[#origins + 1] = native('GetPedBoneCoords', nil, ped, 31086, 0.0, 0.0, 0.0)
                local weaponObject = native('GetWeaponObjectFromPed', 0, ped, false)
                if weaponObject ~= 0 and native('DoesEntityExist', false, weaponObject) == true then
                    origins[#origins + 1] = native('GetEntityCoords', nil, weaponObject)
                end
                for _, bone in Trusted.ipairs({ 31086, 24818, 11816 }) do
                    targets[#targets + 1] = native('GetPedBoneCoords', nil, victim, bone, 0.0, 0.0, 0.0)
                end
                local blocked = Trusted.type(probe) == 'function' and Trusted.type(result) == 'function'
                    and #origins > 0 and #targets == 3
                for o = 1, #origins do
                    for t = 1, #targets do
                        if not blocked then break end
                        local from, to = origins[o], targets[t]
                        local probeOk, handle = Trusted.pcall(probe, from.x, from.y, from.z, to.x, to.y, to.z, 1, ped, 7)
                        local resultOk, _, hit = false, nil, nil
                        if probeOk and handle then resultOk, _, hit = Trusted.pcall(result, handle) end
                        if not resultOk or not (hit == true or hit == 1) then blocked = false end
                    end
                end
                if blocked then
                    confirm(
                        'AntiWallHits', 'wall-hit', 3, 20000,
                        'Player tried to land wall hits (V47)',
                        'weapon'
                    )
                end
            end
            if not antiKill then return end
            local damageNow = native('GetGameTimer', 0)
            local lastShot = suite.states.lastShotAt or 0
            if lastShot ~= 0 and (damageNow - lastShot) % 4294967296 <= 3000 then return end
            confirm(
                'AntiKill', 'damage-without-shot', 3, 20000,
                'Player tried to kill players (V48)',
                'weapon'
            )
            return
        end

        if eventName == 'CEventGunShotBulletImpact' then
            if not enabled('SilentAim') then return end
            local ped = native('PlayerPedId', 0)
            local state = suite.states.silentAimData
            local now = native('GetGameTimer', 0)
            if ped == 0 or not state.shotFired
                or (now - state.lastShotTime) % 4294967296 >= 50
                or native('GetPedParachuteState', 0, ped) > 0
                or native('GetRenderingCam', -1) ~= -1
                or native('IsPedDeadOrDying', false, ped, true)
                or native('IsPedRagdoll', false, ped)
            then
                state.shotFired = false
                return
            end

            local holdOk, holding, weapon = Trusted.pcall(privatePinnedNative('GetCurrentPedWeapon'), ped, true)
            if not holdOk or holding ~= true and holding ~= 1 or Trusted.type(weapon) ~= 'number' then
                state.shotFired = false
                return
            end
            local impactOk, hasImpact, impact = Trusted.pcall(privatePinnedNative('GetPedLastWeaponImpactCoord'), ped)
            if not impactOk or hasImpact ~= true and hasImpact ~= 1 or not impact then
                state.shotFired = false
                report('SilentAim', 'Player tried to use silent aim (V49)')
                return
            end
            if impact.x == 0.0 and impact.y == 0.0 and impact.z == 0.0 then
                state.shotFired = false
                report('SilentAim', 'Player tried to use silent aim (V50)')
                return
            end

            local peds = native('GetGamePool', {}, 'CPed')
            local victim, victimDistance = nil, 3.0
            if Trusted.type(peds) == 'table' then
                local isPedAPlayerFn = privatePinnedNative('IsPedAPlayer')
                local isEntityDeadFn = privatePinnedNative('IsEntityDead')
                local getEntityCoordsFn = privatePinnedNative('GetEntityCoords')
                for index = 1, #peds do
                    local candidate = peds[index]
                    local isPlayerOk, candidateIsPlayer = false, false
                    if candidate ~= ped then
                        isPlayerOk, candidateIsPlayer = Trusted.pcall(isPedAPlayerFn, candidate)
                    end
                    local isDeadOk, candidateIsDead = false, false
                    if isPlayerOk and candidateIsPlayer then
                        isDeadOk, candidateIsDead = Trusted.pcall(isEntityDeadFn, candidate)
                    end
                    if isPlayerOk and candidateIsPlayer
                        and not (isDeadOk and candidateIsDead)
                    then
                        local coordsOk, coordsValue = Trusted.pcall(getEntityCoordsFn, candidate)
                        local candidateCoords = coordsOk and coordsValue or nil
                        if candidateCoords then
                            local distance = #(impact - candidateCoords)
                            if distance < victimDistance then
                                victim = candidate
                                victimDistance = distance
                            end
                        end
                    end
                end
            end
            if not victim or native('IsPedInAnyVehicle', false, victim, false)
                or not native('HasEntityBeenDamagedByWeapon', false, victim, weapon, 0)
            then
                state.shotFired = false
                suite.silentAimSkip(not victim and 'no player within 3 m of the impact'
                    or 'victim in a vehicle or not damaged by this weapon')
                return
            end
            local damageAt = native('GetTimeOfLastPedWeaponDamage', 0, victim, weapon)
            if Trusted.type(damageAt) ~= 'number'
                or (now - damageAt) % 4294967296 > 50
            then
                state.shotFired = false
                suite.silentAimSkip('victim damage not registered within 50 ms')
                return
            end
            clearLastWeaponDamage(victim)

            local shot = state.shotData
            local shooterCoords = native('GetEntityCoords', nil, ped)
            local victimCoords = native('GetEntityCoords', nil, victim)
            if not shot or not shot.cameraCoords or not shot.cameraDirection or not shooterCoords or not victimCoords then
                state.shotFired = false
                return
            end
            local distanceToVictim = #(shooterCoords - victimCoords)
            if distanceToVictim < 4.0 or distanceToVictim > 250.0 or (shot.mouseVelocity or 0) > 100 then
                state.shotFired = false
                suite.silentAimSkip('distance outside 4-250 m or fast mouse')
                return
            end
            local weaponGroup = native('GetWeapontypeGroup', 0, weapon)
            if weaponGroup == native('GetHashKey', 0, 'GROUP_SHOTGUN')
                or weaponGroup == native('GetHashKey', 0, 'GROUP_SNIPER')
                or weaponGroup == native('GetHashKey', 0, 'GROUP_THROWN')
                or weaponGroup == native('GetHashKey', 0, 'GROUP_HEAVY')
                or weaponGroup == native('GetHashKey', 0, 'GROUP_MELEE')
                or native('GetWeaponDamageType', 0, weapon) ~= 3
            then
                state.shotFired = false
                return
            end

            local impactDistance = #(shot.cameraCoords - impact)
            local expectedX = shot.cameraCoords.x + shot.cameraDirection.x * impactDistance
            local expectedY = shot.cameraCoords.y + shot.cameraDirection.y * impactDistance
            local expectedZ = shot.cameraCoords.z + shot.cameraDirection.z * impactDistance
            local trajectoryX, trajectoryY, trajectoryZ = expectedX - impact.x, expectedY - impact.y, expectedZ - impact.z
            local trajectoryDeviation = Trusted.math.sqrt(
                trajectoryX * trajectoryX + trajectoryY * trajectoryY + trajectoryZ * trajectoryZ
            )
            local screenDeviation = 0
            local screenOk, onScreen, screenX, screenY = Trusted.pcall(
                privatePinnedNative('GetScreenCoordFromWorldCoord'),
                impact.x,
                impact.y,
                impact.z
            )
            if screenOk and (onScreen == true or onScreen == 1) then
                local resolutionOk, width, height = Trusted.pcall(privatePinnedNative('GetActiveScreenResolution'))
                if resolutionOk and Trusted.type(width) == 'number' and Trusted.type(height) == 'number' then
                    local deltaX = screenX * width - width / 2
                    local deltaY = screenY * height - height / 2
                    screenDeviation = Trusted.math.sqrt(deltaX * deltaX + deltaY * deltaY)
                end
            end
            local suspicious = trajectoryDeviation > 2.0 or screenDeviation > 70
            for index = #state.recentHits, 1, -1 do
                if (now - state.recentHits[index].time) % 4294967296 > 30000 then
                    Trusted.table.remove(state.recentHits, index)
                end
            end
            state.recentHits[#state.recentHits + 1] = { time = now, suspicious = suspicious }
            if suspicious then state.totalSuspiciousShots = state.totalSuspiciousShots + 1 end
            local recentSuspicious = 0
            for index = 1, #state.recentHits do
                if state.recentHits[index].suspicious then recentSuspicious = recentSuspicious + 1 end
            end
            local instantTrajectory = trajectoryDeviation > 3.0
            local instantScreen = screenDeviation > 210
            local distanceViolation = distanceToVictim > 30.0
                and trajectoryDeviation > 1.4 and screenDeviation > 49
            if instantTrajectory or instantScreen or recentSuspicious >= 3 or distanceViolation then
                report('SilentAim', 'Player tried to use silent aim (V51)')
            elseif trajectoryDeviation > 0.01 then
                local cameraDeltaX = impact.x - shot.cameraCoords.x
                local cameraDeltaY = impact.y - shot.cameraCoords.y
                local cameraDeltaZ = impact.z - shot.cameraCoords.z
                local cameraMagnitude = Trusted.math.sqrt(
                    cameraDeltaX * cameraDeltaX + cameraDeltaY * cameraDeltaY + cameraDeltaZ * cameraDeltaZ
                )
                if cameraMagnitude > 0.01 then
                    local dot = (cameraDeltaX * shot.cameraDirection.x
                        + cameraDeltaY * shot.cameraDirection.y
                        + cameraDeltaZ * shot.cameraDirection.z) / cameraMagnitude
                    if dot < 0.82 then
                        if shot.bulletNearby == false then
                            report('SilentAim', 'Player tried to use silent aim (V52)')
                        else
                            confirm(
                                'SilentAim', 'silent-aim-dot', 3, 30000,
                                'Player tried to use silent aim (V53)'
                            )
                        end
                    end
                end
            end
            state.shotFired = false
            return
        end

        if eventName ~= 'CEventGunShot' then return end

        local ped = native('PlayerPedId', 0)
        if ped == 0 or native('IsPedDeadOrDying', false, ped, true) then
            suite.states.weaponAmmo = {}
            suite.states.silentAimData.shotFired = false
            return
        end
        local policyChanged = syncLegacyPolicyRevision()
        local currentPed, _, pedStateIntact = pedGenerationState('read', suite.states)
        if pedStateIntact ~= true then
            reportTamper('wails-private-state-leak', 'legacy-ped-generation')
        end
        if policyChanged then
            pedGenerationState('write', suite.states, ped, false)
        elseif currentPed ~= ped then
            suite.states.silentAimData.shotFired = false
            suite.states.silentAimData.shotData = nil
        end
        local gunshotAt = native('GetGameTimer', 0)
        Trusted.ownShotAt = gunshotAt
        local weapon = native('GetSelectedPedWeapon', 0, ped)
        local armedSeenAt = Trusted.ownArmedSeenAt
        local heldOk, _, heldWeapon = Trusted.pcall(privatePinnedNative('GetCurrentPedWeapon'), ped, true)
        if weapon == -1569615261 and directShooter == ped and enabled('AntiIllegalHits')
            and native('IsPedInAnyVehicle', true, ped, false) ~= true
            and native('IsPedDoingDriveby', true, ped) ~= true
            and native('IsPedArmed', true, ped, 7) ~= true
            and heldOk and (heldWeapon == -1569615261 or heldWeapon == 0)
            and not (Trusted.type(armedSeenAt) == 'number' and (gunshotAt - armedSeenAt) % 4294967296 <= 5000)
        then
            confirm(
                'AntiIllegalHits', 'unarmed-gunshot', 3, 10000,
                'Player tried to land illegal hits (V54)',
                'weapon'
            )
        end
        suite.states.lastShotAt = gunshotAt
        if weapon == 0 or weapon == -1569615261 then return end
        Trusted.ownArmedSeenAt = gunshotAt
        if enabled('SilentAimV2') then
            local target = suite.states.silentAimTarget
            local aimOk, aiming, aimEntity = Trusted.pcall(
                privatePinnedNative('GetEntityPlayerIsFreeAimingAt'), native('PlayerId', -1)
            )
            local shots = target.shots
            shots[#shots + 1] = {
                at = gunshotAt,
                entity = aimOk and (aiming == true or aiming == 1) and Trusted.type(aimEntity) == 'number'
                    and aimEntity or 0,
            }
            while #shots > suite.silentAimV2.shotSamples do Trusted.table.remove(shots, 1) end
        end

        local ammo = native('GetAmmoInPedWeapon', -1, ped, weapon)
        local clipCallOk, hasClip, clip = Trusted.pcall(privatePinnedNative('GetAmmoInClip'), ped, weapon)
        clip = clipCallOk and (hasClip == true or hasClip == 1) and Trusted.tonumber(clip) or -1
        local shotAt = native('GetGameTimer', 0)
        if ped == suite.states.lastShotPed and weapon == suite.states.lastShotWeapon
            and ammo == suite.states.lastShotAmmo and clip == suite.states.lastShotClip
            and (shotAt - suite.states.lastShotAt) % 4294967296 <= 25
        then
            return
        end

        local currentOk, holding, currentWeapon = Trusted.pcall(privatePinnedNative('GetCurrentPedWeapon'), ped, true)
        local validAmmoSample = currentOk and (holding == true or holding == 1) and currentWeapon == weapon
            and native('GetWeaponDamageType', 0, weapon) == 3
            and (native('IsPlayerFreeAiming', false, native('PlayerId', -1)) or native('IsAimCamActive', false))
            and not native('IsPedInAnyVehicle', false, ped, false)
            and not native('IsEntityAttached', false, ped)
        local previous = suite.states.weaponAmmo[weapon]
        local infiniteCount, infiniteFirstAt = 1, shotAt
        if validAmmoSample and previous then
            local sampleElapsed = (shotAt - (previous.lastAt or shotAt)) % 4294967296
            local seriesElapsed = (shotAt - (previous.infiniteFirstAt or shotAt)) % 4294967296
            if enabled('InfiniteAmmo') and ammo > 0 and ammo >= previous.ammo
                and not Trusted.installedAmmoHeld(ped, weapon, false)
                and sampleElapsed > 25 and sampleElapsed <= 15000
                and seriesElapsed <= 15000
            then
                infiniteCount = (previous.infiniteCount or 1) + 1
                infiniteFirstAt = previous.infiniteFirstAt or previous.lastAt or shotAt
                if infiniteCount >= 3 then
                    report('InfiniteAmmo', 'Player tried to use infinite ammo (V55): '
                        .. Trusted.tostring(weapon))
                end
            end
            if sampleElapsed < 500
                and enabled('AntiNoReload') and clip >= 0
                and clip == previous.clip and ammo ~= previous.ammo
                and not Trusted.installedAmmoHeld(ped, weapon, true)
            then
                report('AntiNoReload', 'Player tried to use no reload (V56): '
                    .. Trusted.tostring(weapon))
            end
        end
        if validAmmoSample then
            suite.states.weaponAmmo[weapon] = {
                ammo = ammo,
                clip = clip,
                lastAt = shotAt,
                infiniteCount = infiniteCount,
                infiniteFirstAt = infiniteFirstAt,
            }
        end
        suite.states.lastShotAt = shotAt
        suite.states.lastShotPed = ped
        suite.states.lastShotWeapon = weapon
        suite.states.lastShotAmmo = ammo
        suite.states.lastShotClip = clip

        if enabled('SilentAim') and native('GetPedParachuteState', 0, ped) <= 0
            and native('GetRenderingCam', -1) == -1 and currentOk and (holding == true or holding == 1)
            and native('GetWeaponDamageType', 0, currentWeapon) == 3
        then
            local state = suite.states.silentAimData
            local camera = native('GetGameplayCamCoord', nil)
            local rotation = native('GetGameplayCamRot', nil, 2)
            if camera and rotation then
                state.mouseVelocity = 0
                if state.lastCameraRotation then
                    local elapsed = (shotAt - state.lastMovementTime) % 4294967296
                    if elapsed > 0 and elapsed < 500 then
                        local rotationX = rotation.x - state.lastCameraRotation.x
                        local rotationY = rotation.y - state.lastCameraRotation.y
                        local rotationZ = rotation.z - state.lastCameraRotation.z
                        state.mouseVelocity = Trusted.math.sqrt(
                            rotationX * rotationX + rotationY * rotationY + rotationZ * rotationZ
                        ) / (elapsed / 1000)
                    end
                end
                state.lastCameraRotation = rotation
                state.lastMovementTime = shotAt
                local pitch = rotation.x * 0.017453292519943
                local yaw = rotation.z * 0.017453292519943
                local cosine = Trusted.math.abs(Trusted.math.cos(pitch))
                local bulletNearby = nil
                do
                    local shooterCoords = native('GetEntityCoords', nil, ped)
                    if shooterCoords then
                        local bulletOk, bulletFound = Trusted.pcall(
                            privatePinnedNative('IsBulletInArea'),
                            shooterCoords.x, shooterCoords.y, shooterCoords.z, 5.0, true
                        )
                        if bulletOk then
                            if bulletFound == true or bulletFound == 1 then
                                bulletNearby = true
                            elseif bulletFound == false or bulletFound == 0 then
                                bulletNearby = false
                            end
                        end
                    end
                end
                state.shotData = {
                    cameraCoords = camera,
                    cameraDirection = {
                        x = -Trusted.math.sin(yaw) * cosine,
                        y = Trusted.math.cos(yaw) * cosine,
                        z = Trusted.math.sin(pitch),
                    },
                    mouseVelocity = state.mouseVelocity,
                    bulletNearby = bulletNearby,
                }
                state.lastShotTime = shotAt
                state.shotFired = true
            end
        end
    end
    internalAddEventHandler('gameEventTriggered', function(eventName, eventData)
        local canary = suite.states.eventCanary
        if Trusted.type(canary) == 'table' and canary.nonce ~= nil and eventName == canary.name
            and Trusted.type(eventData) == 'table' and eventData[1] == canary.nonce
        then
            canary.received = canary.nonce
            return
        end
        handleLegacyGameEvent(eventName, eventData, nil)
    end)
    internalAddEventHandler('CEventGunShot', function(witnesses, shooter)
        handleLegacyGameEvent('CEventGunShot', witnesses, shooter)
    end)
    internalAddEventHandler('CEventGunShotBulletImpact', function(witnesses, shooter)
        handleLegacyGameEvent('CEventGunShotBulletImpact', witnesses, shooter)
    end)
    internalAddEventHandler('CEventShockingExplosion', function(_, vehicle)
        if native('GetInvokingResource', nil) ~= nil then return end
        deleteOwnedDestroyedVehicle(vehicle)
    end)
    internalAddEventHandler('CEventShockingFire', function(_, vehicle)
        if native('GetInvokingResource', nil) ~= nil then return end
        deleteOwnedDestroyedVehicle(vehicle)
    end)

    Trusted.InstalledInjectionNativeNames = {
        CreateVehicle = true, CreatePed = true, CreatePedInsideVehicle = true, CreateObject = true,
        CreateObjectNoOffset = true, ClonePed = true, AddExplosion = true, AddOwnedExplosion = true,
        ShootSingleBulletBetweenCoords = true, ShootSingleBulletBetweenCoordsIgnoreEntity = true,
        ShootSingleBulletBetweenCoordsIgnoreEntityNew = true, StartScriptFire = true,
        StartEntityFire = true, ApplyDamageToPed = true, GiveWeaponToPed = true,
        GiveDelayedWeaponToPed = true, NetworkExplodeVehicle = true, ExplodeVehicle = true,
        ExplodePedHead = true, TriggerServerEvent = true, TriggerLatentServerEvent = true, TriggerEvent = true,
        NetworkRequestControlOfEntity = true, AttachEntityToEntity = true, AttachEntityToEntityPhysically = true,
        ClearPedTasksImmediately = true, SetEntityVelocity = true, ApplyForceToEntity = true,
        SetVehicleForwardSpeed = true, TaskEnterVehicle = true, DeleteEntity = true,
        NetworkSetInSpectatorMode = true, SetPedToRagdoll = true, SetEntityInvincible = true,
        SetPlayerInvincible = true, SetEntityProofs = true, SetEntityVisible = true,
        GiveWeaponComponentToPed = true,
        SetEntityCoords = true, SetEntityCoordsNoOffset = true, SetPedCoordsKeepVehicle = true,
        SetPedIntoVehicle = true, TaskWarpPedIntoVehicle = true, StartPlayerTeleport = true,
        SetPlayerModel = true, SetEntityHealth = true, ResurrectPed = true, ReviveInjuredPed = true,
        NetworkResurrectLocalPlayer = true,
        SetRunSprintMultiplierForPlayer = true, SetSwimMultiplierForPlayer = true, SetPedMoveRateOverride = true,
        NetworkStartSoloTutorialSession = true, NetworkEndTutorialSession = true,
        SetVehicleNumberPlateText = true, SetDefaultVehicleNumberPlateTextPattern = true, SetEntityAlpha = true,
        ResetEntityAlpha = true, SetPedCanRagdoll = true, SetPedCanRagdollFromPlayerImpact = true,
        SetEntityCanBeDamaged = true, RestorePlayerStamina = true, ResetPlayerStamina = true,
        SetVehicleFixed = true, SetVehicleDeformationFixed = true, SetVehicleEngineHealth = true,
        SetVehicleBodyHealth = true, SetVehiclePetrolTankHealth = true, ModifyVehicleTopSpeed = true,
        SetVehicleEnginePowerMultiplier = true, SetVehicleCheatPowerIncrease = true, SetVehicleGravityAmount = true,
        SetVehicleHandlingFloat = true, AddAmmoToPed = true, AddAmmoToPedByType = true, AddPedAmmo = true,
        RefillAmmoInstantly = true, PedSkipNextReloading = true, SetAmmoInClip = true, SetPedAmmo = true,
        SetPedAmmoByType = true, RemoveWeaponFromPed = true, RemoveAllPedWeapons = true, ClonePedEx = true,
        SetWeaponDamageModifier = true, N_0x4757f00bc6323cfe = true, CreateWeaponObject = true,
        NetworkRegisterEntityAsNetworked = true, StartNetworkedParticleFxLoopedOnEntity = true,
        StartNetworkedParticleFxLoopedOnEntityBone = true, StartNetworkedParticleFxNonLoopedAtCoord = true,
        StartNetworkedParticleFxNonLoopedOnEntity = true, StartNetworkedParticleFxNonLoopedOnEntityBone = true,
        StartNetworkedParticleFxNonLoopedOnPedBone = true, CreateCam = true, CreateCamera = true,
        CreateCamWithParams = true, CreateCameraWithParams = true, DestroyCam = true, DestroyAllCams = true,
        RenderScriptCams = true, NetworkSetInSpectatorModeExtended = true, SetNightvision = true,
        SetSeethrough = true, DisplayOnscreenKeyboard = true, DisplayOnscreenKeyboardWithLongerInitialString = true,
        CreateRuntimeTxd = true, MumbleSetTalkerProximity = true, NetworkSetTalkerProximity = true,
        MumbleSetAudioOutputDistance = true,
        SetVehicleModKit = true, SetVehicleMod = true, ToggleVehicleMod = true, SetVehicleColours = true,
        SetVehicleExtraColours = true, SetVehicleCustomPrimaryColour = true, SetVehicleCustomSecondaryColour = true,
        SetVehicleWindowTint = true, SetVehicleWheelType = true, SetVehicleLivery = true,
        SetVehicleNeonLightEnabled = true, SetVehicleNeonLightsColour = true, SetVehicleXenonLightsColour = true,
        SetVehicleTyreSmokeColor = true,
    }
