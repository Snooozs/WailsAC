
-- ----------------------------------------------------------------------------
-- Legacy gameplay detection suite
--
-- Rewritten from the active checks in the predecessor resource. Every report path is controlled
-- only by its own Panel toggle. AntiVanity and every trust-boundary/self-protection layer are
-- non-configurable and always on; NoClip remains an independently toggleable gameplay layer.
-- ----------------------------------------------------------------------------
;(function()
    local suite = {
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
            pickupNextCheckAt = 0,
            pickupHashes = nil,
            pickupSuppressionApplied = false,
            allowedWeapons = {},
            knownResources = {},
            knownVehicles = {},
            ownedVehicles = {},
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
            lastArmourValue = nil,
            lastAmmoTotal = nil,
            lastOnFootCoords = nil,
            transitionSettleUntil = 0,
            weaponMissStreak = {},
            lastOnFootAt = 0,
            wasInVehicleSample = false,
            vehicleHijackStrikes = 0,
            vehicleHijackStrikeStarted = 0,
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
            'commonmenu', 'commonmenutu', 'mpleaderboard', 'mpinventory', 'mplobby', 'shared',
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
        return function(name)
            -- Agreement fast path. The full vote below is ~25 virtualized operations, and the
            -- legacy suite alone calls this 59 times per tick - about 1770 VM dispatches spent on
            -- the gate before a single detection looks at anything, which measured as 4.514ms per
            -- legacyMain body.
            --
            -- Provably the same result, not an approximation: when all five cells hold the same
            -- function and the outer local agrees, the vote below necessarily elects that value
            -- with five votes, finds nothing to repair and returns candidate(name). Any
            -- disagreement, a non-function, or a drifted `isDetectionEnabled` fails one of these
            -- comparisons and falls through to the unchanged slow path, which still reports and
            -- repairs. The tamper surface is identical; only the cost of proving it is not.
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

    -- JIT_MAX, same criterion as privatePinnedNative above: 337 call sites, reached from inside
    -- every detection body's inner loops, and it carries no detection semantics - it resolves a
    -- name and pcalls it. The detection BODIES stay fully virtualized; this is the plumbing they
    -- run on. Deliberately not LPH_NO_VIRTUALIZE: a devirtualized native dispatcher is the single
    -- most valuable thing in the chunk to locate and stub, and it would disable every detection at
    -- once.
    local native = LPH_JIT_MAX(function(name, fallback, ...)
        -- privatePinnedNative already returns nil for anything that is not a function, so the
        -- second type() call was a pure duplicate on the hottest path in the client: every native
        -- call in every detection body paid an extra table lookup plus call, and under the VM that
        -- is not free. `fn == nil` is exactly as strict, because nil is the only other value that
        -- helper can produce.
        local fn = privatePinnedNative(name)
        if fn == nil then return fallback end
        local ok, value = Trusted.pcall(fn, ...)
        if not ok then return fallback end
        return value
    end)

    -- These side-effect natives are intentionally protected by native-exec. The generic native()
    -- helper above cannot call them: its pcall C frame becomes the wrapper's immediate caller and
    -- correctly fails the source gate. Keep the few legitimate Wails actions in named lexical
    -- helpers whose literal native callsites remain attributable to this fused client chunk.
    local function togglePickupForPlayer(playerId, pickupHash, enabledForPlayer)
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
            -- Repair the report target before consulting the toggle. The post-yield/event authority
            -- fence deliberately calls this wrapper with an impossible internal name; that call must
            -- repair both targets without emitting a gameplay report.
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

    -- The wrappers above protect their own inner function cells, but detector/event closures hold a
    -- separate shared `enabled`/`report` caller cell. Keep five independent identities for each in a
    -- private fence, then expose only three disposable mirrors to the two scheduler boundaries that
    -- invoke it. A one- or two-cell caller mutation is repaired synchronously before any detector or
    -- event callback can observe the forged wrapper; the periodic local guard remains defense in
    -- depth rather than the first line of detection.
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
            -- Agreement fast path over both authority sets. This runs on every gameplay fence
            -- crossing, and with AimBot and the executor checks enabled that is about seventeen
            -- crossings a second - each one otherwise allocating two five-element tables and running
            -- two 5x5 vote loops. Obfuscated that costs roughly 26x what it does in plain Lua, which
            -- makes it the highest-leverage work left in the client.
            --
            -- Exact, not an approximation: when all five cells of a set hold the same function and
            -- the local agrees, the tally below necessarily elects that value with five votes, finds
            -- nothing to repair and reaches the same probe call and the same `return true`. Any
            -- disagreement, a non-function, or a drifted local fails one of these comparisons and
            -- falls through to the unchanged slow path, which still reports and repairs.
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

            -- This name is not part of the accepted policy catalog. report() still performs its
            -- inner authority repair first, then returns false at enabled() without queuing anything.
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

    -- WaveShield's client honeypots remain a permanent Wails trust-boundary
    -- control, not a customer-policy toggle. They are registered through the
    -- same private event bridge as the rest of this fused chunk so a public
    -- RegisterNetEvent/AddEventHandler replacement cannot suppress them.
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
            trustedBanPlayer('AntiTriggerClientEvent', 'Triggered client honeypot event: ' .. eventName)
        end
        -- The admitted Cfx scheduler table remains writable to a pre-saved rawset. Three sealed
        -- registrations make a transient one-slot replacement insufficient; BanPlayer's report-id
        -- dedup/latch keeps the replicated callbacks exactly-once at the enforcement boundary.
        internalRegisterNetEvent(eventName)
        for replica = 1, 3 do
            -- RegisterNetEvent replaces an existing Cfx scheduler lane, so it happens once.
            -- The explicit local-honeypot flag keeps all three sealed callbacks networked.
            internalAddEventHandler(eventName, handleClientTriggerHoneypot, false, true)
        end
    end

    -- Challenge ordering and the two-hit confirmation count are enforcement authorities. Keeping
    -- them only in suite.states let a raw write replay an old server challenge or reset the count
    -- before every second hit. Three private scalar copies now decide the value; suite.states is a
    -- checked and repairable diagnostic mirror only.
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
                -- No majority means proven private-state mutation. Preserve the greatest sane
                -- sequence copy so corruption cannot reopen acceptance of an older challenge.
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

    -- Match WaveShield's second-side spoofed-bullet confirmation, but keep Wails' authenticated
    -- report pipeline and authoritative server-event source check. The server has already filtered
    -- environmental/melee hashes and impossible event shapes before this request is emitted.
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
                Trusted.string.format(
                    'Repeated server/client-confirmed spoofed bullet payload=%s current=%s server=%s',
                    Trusted.tostring(spoofedWeapon),
                    Trusted.tostring(currentWeapon),
                    Trusted.tostring(selectedServerWeapon)
                )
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

    -- A client-side action grant is notification, never an anti-cheat bypass decision. If this
    -- local can be replaced, a cheat can return true here and suppress every detection path that
    -- names a grant category. Continue evaluating locally and let the server suppress only reports
    -- covered by its own short-lived action-grant record. That record cannot be forged by this VM.
    local function hasGrant(action)
        return false
    end

    -- Confirmation counters are enforcement state: changing either the count or its window start
    -- in suite.states used to reset every multi-sample detector. Five private ledgers hold one
    -- scalar witness (`count,start`) per key; suite.states remains a checked/repairable mirror only.
    local strikeLedger, strikeLedgerMutation = (function()
        local ledgerA, ledgerB, ledgerC, ledgerD, ledgerE = {}, {}, {}, {}, {}
        local strikeMirror = suite.states.strikes
        local timeMirror = suite.states.strikeTimes
        local mutationCapability = function() end
        local function access(operation, state, key, now, windowMs, providedCapability)
            if providedCapability ~= mutationCapability then return nil, false end
            local runningThread = Trusted.coroutine.running and Trusted.coroutine.running() or nil
            if not runningThread or Trusted.WailsCoroutines[runningThread] ~= true then
                return nil, false
            end
            local containersIntact = Trusted.type(ledgerA) == 'table'
                and Trusted.type(ledgerB) == 'table' and Trusted.type(ledgerC) == 'table'
                and Trusted.type(ledgerD) == 'table' and Trusted.type(ledgerE) == 'table'
            if Trusted.type(ledgerA) ~= 'table' then ledgerA = {} end
            if Trusted.type(ledgerB) ~= 'table' then ledgerB = {} end
            if Trusted.type(ledgerC) ~= 'table' then ledgerC = {} end
            if Trusted.type(ledgerD) ~= 'table' then ledgerD = {} end
            if Trusted.type(ledgerE) ~= 'table' then ledgerE = {} end

            local mirrorIdentityIntact = state.strikes == strikeMirror and state.strikeTimes == timeMirror
            if state.strikes ~= strikeMirror then state.strikes = strikeMirror end
            if state.strikeTimes ~= timeMirror then state.strikeTimes = timeMirror end

            if operation == 'clear-all' then
                ledgerA, ledgerB, ledgerC, ledgerD, ledgerE = {}, {}, {}, {}, {}
                for mirrorKey in Trusted.next, strikeMirror do Trusted.rawset(strikeMirror, mirrorKey, nil) end
                for mirrorKey in Trusted.next, timeMirror do Trusted.rawset(timeMirror, mirrorKey, nil) end
                return true, containersIntact and mirrorIdentityIntact
            end
            if Trusted.type(key) ~= 'string' or key == '' or #key > 192 then
                return nil, false
            end

            local entryA = Trusted.rawget(ledgerA, key)
            local entryB = Trusted.rawget(ledgerB, key)
            local entryC = Trusted.rawget(ledgerC, key)
            local entryD = Trusted.rawget(ledgerD, key)
            local entryE = Trusted.rawget(ledgerE, key)
            local entry, balance = entryA, 1
            if entryB == entry then balance = balance + 1 else balance = balance - 1 end
            if balance == 0 then entry, balance = entryC, 1
            elseif entryC == entry then balance = balance + 1 else balance = balance - 1 end
            if entryD == entry then balance = balance + 1 else balance = balance - 1 end
            if balance == 0 then entry, balance = entryE, 1
            elseif entryE == entry then balance = balance + 1 else balance = balance - 1 end
            local votes = (entryA == entry and 1 or 0) + (entryB == entry and 1 or 0)
                + (entryC == entry and 1 or 0) + (entryD == entry and 1 or 0)
                + (entryE == entry and 1 or 0)
            local privateIntact = votes == 5
            if votes < 3 then
                entry = nil
                privateIntact = false
            end

            local count, startedAt = nil, nil
            if entry ~= nil then
                if Trusted.type(entry) == 'string' then
                    local countText, startedText = Trusted.string.match(entry, '^(%d+),(%d+)$')
                    count = Trusted.tonumber(countText)
                    startedAt = Trusted.tonumber(startedText)
                end
                if Trusted.type(count) ~= 'number' or count ~= Trusted.math.floor(count)
                    or count < 0 or count > 1000000
                    or Trusted.type(startedAt) ~= 'number' or startedAt ~= Trusted.math.floor(startedAt)
                    or startedAt < 0 or startedAt > 4294967295
                then
                    entry, count, startedAt = nil, nil, nil
                    privateIntact = false
                end
            end

            local mirrorCount = Trusted.rawget(strikeMirror, key)
            local mirrorStartedAt = Trusted.rawget(timeMirror, key)
            local mirrorIntact = mirrorCount == count and mirrorStartedAt == startedAt
            Trusted.rawset(ledgerA, key, entry)
            Trusted.rawset(ledgerB, key, entry)
            Trusted.rawset(ledgerC, key, entry)
            Trusted.rawset(ledgerD, key, entry)
            Trusted.rawset(ledgerE, key, entry)
            Trusted.rawset(strikeMirror, key, count)
            Trusted.rawset(timeMirror, key, startedAt)
            local intact = containersIntact and mirrorIdentityIntact and privateIntact and mirrorIntact

            if operation == 'reset' then
                Trusted.rawset(ledgerA, key, nil)
                Trusted.rawset(ledgerB, key, nil)
                Trusted.rawset(ledgerC, key, nil)
                Trusted.rawset(ledgerD, key, nil)
                Trusted.rawset(ledgerE, key, nil)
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
            entry = Trusted.tostring(count) .. ',' .. Trusted.tostring(startedAt)
            Trusted.rawset(ledgerA, key, entry)
            Trusted.rawset(ledgerB, key, entry)
            Trusted.rawset(ledgerC, key, entry)
            Trusted.rawset(ledgerD, key, entry)
            Trusted.rawset(ledgerE, key, entry)
            Trusted.rawset(strikeMirror, key, count)
            Trusted.rawset(timeMirror, key, startedAt)
            return count, intact
        end
        return access, mutationCapability
    end)()

    -- Per-key boolean authorities for the two legacy allow maps. Each read takes a five-way vote
    -- from private maps and repairs the public mirror before returning. A forged mirror value can
    -- therefore neither authorize an injected weapon nor whitelist a Lua-menu texture.
    local allowedWeaponsAuthority, allowedWeaponsMutation,
        textureBaselineAuthority, textureBaselineMutation, allowedWeaponsBatch = (function()
        local function createAuthority(mirrorField, mirror, keyKind, permitBootstrap)
            local mapA, mapB, mapC, mapD, mapE = {}, {}, {}, {}, {}
            local mutationCapability = function() end
            local bootstrapOpen = permitBootstrap == true
            -- Split into a key-independent half and a per-key half. The weapon inventory pass calls
            -- this once for every catalog entry the player does NOT own - well over a hundred times
            -- per scan - and repeated the capability, coroutine-context, container-type and
            -- mirror-identity checks on every one of them, none of which depend on the key.
            -- `accessBatch` below pays that half once and still runs the full per-key verification
            -- for every key, so nothing is checked less often than before.
            local function verifyContainers(state)
                local containersIntact = Trusted.type(mapA) == 'table' and Trusted.type(mapB) == 'table'
                    and Trusted.type(mapC) == 'table' and Trusted.type(mapD) == 'table'
                    and Trusted.type(mapE) == 'table'
                if Trusted.type(mapA) ~= 'table' then mapA = {} end
                if Trusted.type(mapB) ~= 'table' then mapB = {} end
                if Trusted.type(mapC) ~= 'table' then mapC = {} end
                if Trusted.type(mapD) ~= 'table' then mapD = {} end
                if Trusted.type(mapE) ~= 'table' then mapE = {} end
                local mirrorIdentityIntact = Trusted.rawget(state, mirrorField) == mirror
                if not mirrorIdentityIntact then Trusted.rawset(state, mirrorField, mirror) end
                return containersIntact, mirrorIdentityIntact
            end

            local function gateOperation(operation, providedCapability)
                if operation == 'contains' then return true end
                if providedCapability ~= mutationCapability then return false end
                local runningThread = Trusted.coroutine.running and Trusted.coroutine.running() or nil
                local ownedContext = runningThread and Trusted.WailsCoroutines[runningThread] == true
                if not ownedContext and not (keyKind == 'texture' and bootstrapOpen == true) then
                    return false
                end
                return true
            end

            local function applyKey(operation, key, containersIntact, mirrorIdentityIntact)
                local validKey = keyKind == 'weapon' and Trusted.type(key) == 'number'
                    and key == key and key == Trusted.math.floor(key) and key >= 0 and key <= 4294967295
                    or keyKind == 'texture' and Trusted.type(key) == 'string'
                        and key ~= '' and #key <= 128 and not Trusted.string.find(key, '[%z\r\n]')
                if not validKey then return false, false end

                local rawA = Trusted.rawget(mapA, key)
                local rawB = Trusted.rawget(mapB, key)
                local rawC = Trusted.rawget(mapC, key)
                local rawD = Trusted.rawget(mapD, key)
                local rawE = Trusted.rawget(mapE, key)
                local votes = (rawA == true and 1 or 0) + (rawB == true and 1 or 0)
                    + (rawC == true and 1 or 0) + (rawD == true and 1 or 0)
                    + (rawE == true and 1 or 0)
                local present = votes >= 3
                local expectedRaw = present and true or nil
                local privateIntact = rawA == expectedRaw and rawB == expectedRaw
                    and rawC == expectedRaw and rawD == expectedRaw and rawE == expectedRaw
                local mirrorIntact = Trusted.rawget(mirror, key) == expectedRaw
                -- Absent-key fast path, exact. When all five cells and the mirror already hold nil,
                -- expectedRaw is nil, so the normalisation below and a following 'remove' write nil
                -- over nil twelve times for nothing. That is the overwhelmingly common case in the
                -- weapon pass: a catalog entry the player has never owned. Any disagreement among
                -- the cells makes privateIntact or mirrorIntact false and falls through to the
                -- unchanged path, so a tampered cell is still normalised and still reported.
                if expectedRaw == nil and privateIntact and mirrorIntact
                    and (operation == 'remove' or operation == 'contains')
                then
                    return operation == 'remove', containersIntact and mirrorIdentityIntact
                end
                Trusted.rawset(mapA, key, expectedRaw)
                Trusted.rawset(mapB, key, expectedRaw)
                Trusted.rawset(mapC, key, expectedRaw)
                Trusted.rawset(mapD, key, expectedRaw)
                Trusted.rawset(mapE, key, expectedRaw)
                Trusted.rawset(mirror, key, expectedRaw)
                local intact = containersIntact and mirrorIdentityIntact and privateIntact and mirrorIntact

                if operation == 'allow' then
                    Trusted.rawset(mapA, key, true)
                    Trusted.rawset(mapB, key, true)
                    Trusted.rawset(mapC, key, true)
                    Trusted.rawset(mapD, key, true)
                    Trusted.rawset(mapE, key, true)
                    Trusted.rawset(mirror, key, true)
                    return true, intact
                end
                if operation == 'remove' then
                    Trusted.rawset(mapA, key, nil)
                    Trusted.rawset(mapB, key, nil)
                    Trusted.rawset(mapC, key, nil)
                    Trusted.rawset(mapD, key, nil)
                    Trusted.rawset(mapE, key, nil)
                    Trusted.rawset(mirror, key, nil)
                    return true, intact
                end
                if operation == 'contains' then return present, intact end
                return false, false
            end

            local function access(operation, state, key, providedCapability)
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

            -- Same gate and the same per-key verification as `access`, with the key-independent
            -- half paid once for the whole list instead of once per key. `intact` is the
            -- conjunction over every key, so one tampered cell anywhere in the batch still surfaces.
            local function accessBatch(operation, state, keys, providedCapability)
                if Trusted.type(keys) ~= 'table' then return false, false end
                if not gateOperation(operation, providedCapability) then return false, false end
                local containersIntact, mirrorIdentityIntact = verifyContainers(state)
                local batchIntact = true
                for index = 1, #keys do
                    local _, keyIntact = applyKey(
                        operation, keys[index], containersIntact, mirrorIdentityIntact
                    )
                    if keyIntact ~= true then batchIntact = false end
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

    local function resetStrike(key)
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

    local function policyHashName(listName, hash)
        local values = trustedSessionState.legacyDetectionPolicy[listName]
        if Trusted.type(values) ~= 'table' then return nil end
        for index = 1, #values do
            if native('GetHashKey', nil, values[index]) == hash then return values[index] end
        end
        return nil
    end

    local function normalizedWeaponHash(value)
        if Trusted.type(value) ~= 'number' then return nil end
        if value < 0 then value = value + 4294967296 end
        return value
    end

    local function buildWeaponCatalog()
        local catalog, seen = {}, {}
        local function append(name, defaultDamage)
            if Trusted.type(name) ~= 'string' or name == '' then return end
            local hash = native('GetHashKey', nil, name)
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
        -- The authenticated report queue already deduplicates an identical still-pending finding.
        -- Do not add a second mutable suppression bit here: setting that public state field to true
        -- used to silence every later DevTools probe without leaving any heartbeat witness.
        if enabled('AntiDevTools') then
            report('AntiDevTools', 'NUI developer tools inspected a protected console probe')
        end
    end)

    -- FiveM mirrors NUI console output into F8. Let the page query both existing rollout gates
    -- before it emits the inspection probe, so the default-disabled legacy detector is completely
    -- silent instead of printing `[object Object]` every ten seconds.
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
