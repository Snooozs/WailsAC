-- test script für detections die sich um weapons drehen.
-- der server trigger muss bevor es ins anticheat implementiert wird in den heartbeat implementiert werden
-- damit es nicht bypassable ist oder wir unnötige extra sachen haben die wir nicht brauchen

-- Alle Natives hier sind reine Datenerfassung (GET_/HAS_/IS_/CAN_-Namespace WEAPON), aus
-- https://runtime.fivem.net/doc/natives.json verifiziert (WEAPON-Kategorie, Stand 2026-09-01),
-- keine Check-/Threshold-/Ban-Logik. Die eigentlichen Checks kommen vom User.
--
-- Bewusst NICHT aufgenommen (brauchen einen konkreten componentHash/gadgetHash/weaponSlot-Wert,
-- den es hier nicht sinnvoll zu raten gibt): DOES_WEAPON_TAKE_WEAPON_COMPONENT,
-- GET_IS_PED_GADGET_EQUIPPED, GET_PED_WEAPONTYPE_IN_SLOT, GET_WEAPON_COMPONENT_HUD_STATS,
-- GET_WEAPON_COMPONENT_TYPE_MODEL, HAS_PED_GOT_WEAPON_COMPONENT, HAS_WEAPON_GOT_WEAPON_COMPONENT,
-- IS_PED_WEAPON_COMPONENT_ACTIVE, HAS_ENTITY_BEEN_DAMAGED_BY_WEAPON,
-- HAS_PED_BEEN_DAMAGED_BY_WEAPON, HAS_VEHICLE_GOT_PROJECTILE_ATTACHED (Vehicle-Weapon-Kontext).

local function CollectWeaponNatives(ped)
    local weaponHash = GetSelectedPedWeapon(ped)

    local hasClipAmmo, ammoInClip = GetAmmoInClip(ped, weaponHash)
    local hasMaxAmmo, maxAmmo = GetMaxAmmo(ped, weaponHash)
    local hasVehicleWeapon, vehicleWeaponHash = GetCurrentPedVehicleWeapon(ped)
    local hasCurrentWeapon, currentWeaponHash = GetCurrentPedWeapon(ped, false)
    local hasImpactCoord, impactCoords = GetPedLastWeaponImpactCoord(ped, 0.0)
    local ammoType = GetPedAmmoTypeFromWeapon(ped, weaponHash)
    local weaponObject = GetWeaponObjectFromPed(ped, false)
    local bestWeaponHash = GetBestPedWeapon(ped, false)
    -- p2/componentHash bei GET_WEAPON_DAMAGE ist nicht dokumentiert -- 0 als neutraler Wert,
    -- live gegen echte Waffen verifizieren, nicht blind übernehmen
    local weaponDamage = GetWeaponDamage(weaponHash, 0)

    return {
        -- ped-gebunden, aktuell ausgerüstete Waffe
        ["GetSelectedPedWeapon"] = weaponHash,
        ["GetCurrentPedWeapon"] = { has = hasCurrentWeapon, weaponHash = currentWeaponHash },
        ["GetCurrentPedVehicleWeapon"] = { has = hasVehicleWeapon, weaponHash = vehicleWeaponHash },
        ["GetCurrentPedWeaponEntityIndex"] = GetCurrentPedWeaponEntityIndex(ped),
        ["GetBestPedWeapon"] = bestWeaponHash,
        ["HasPedGotBestWeapon"] = HasPedGotWeapon(ped, bestWeaponHash, false),
        ["GetWeaponObjectFromPed"] = weaponObject,
        ["GetWeaponObjectTintIndex"] = weaponObject and weaponObject > 0 and GetWeaponObjectTintIndex(weaponObject) or nil,

        -- Ammo
        ["GetAmmoInPedWeapon"] = GetAmmoInPedWeapon(ped, weaponHash),
        ["GetAmmoInClip"] = { has = hasClipAmmo, ammo = ammoInClip },
        ["GetMaxAmmo"] = { has = hasMaxAmmo, ammo = maxAmmo },
        ["GetMaxAmmoInClip"] = GetMaxAmmoInClip(ped, weaponHash, true),
        ["GetPedAmmoTypeFromWeapon"] = ammoType,
        ["GetPedAmmoByType"] = GetPedAmmoByType(ped, ammoType),

        -- Waffen-Metadaten (nur vom weaponHash abhängig, kein Ped-Zustand)
        ["GetWeaponClipSize"] = GetWeaponClipSize(weaponHash),
        ["GetWeaponDamage"] = weaponDamage,
        ["GetWeaponDamageType"] = GetWeaponDamageType(weaponHash),
        ["GetWeaponTintCount"] = GetWeaponTintCount(weaponHash),
        ["GetWeapontypeGroup"] = GetWeapontypeGroup(weaponHash),
        ["GetWeapontypeModel"] = GetWeapontypeModel(weaponHash),
        ["GetWeapontypeSlot"] = GetWeapontypeSlot(weaponHash),
        ["IsWeaponValid"] = IsWeaponValid(weaponHash),
        ["CanUseWeaponOnParachute"] = CanUseWeaponOnParachute(weaponHash),
        ["HasWeaponAssetLoaded"] = HasWeaponAssetLoaded(weaponHash),

        -- Ped-Zustand rund um die Waffe
        ["HasPedGotWeapon"] = HasPedGotWeapon(ped, weaponHash, false),
        ["IsPedArmed"] = IsPedArmed(ped, 7), -- Flags: 1=Melee,2=Weapon,4=Thrown -- Bedeutung selbst verifizieren
        ["IsPedCurrentWeaponSilenced"] = IsPedCurrentWeaponSilenced(ped),
        ["IsPedWeaponReadyToShoot"] = IsPedWeaponReadyToShoot(ped),
        ["IsFlashLightOn"] = IsFlashLightOn(ped),
        ["GetPedWeaponTintIndex"] = GetPedWeaponTintIndex(ped, weaponHash),
        ["GetLockonDistanceOfCurrentPedWeapon"] = GetLockonDistanceOfCurrentPedWeapon(ped),
        ["GetMaxRangeOfCurrentPedWeapon"] = GetMaxRangeOfCurrentPedWeapon(ped),
        ["GetPedLastWeaponImpactCoord"] = { has = hasImpactCoord, coords = impactCoords },
    }
end

-- Widerspruchs-Checks: reine Konsistenzprüfung zwischen mehreren Natives, die sich unter einem
-- unmanipulierten Client eigentlich nie widersprechen dürften -- ausdrücklich OHNE Strikes/
-- Streak-Zähler (User-Vorgabe: erstmal alles roh raus, dann auf einem echten Server beobachten,
-- ob und wo das Fehlbans/Fehlalarme produziert). Kein Ban-/Report-Pfad, nur print().
--
-- Checks sind mit "NIEDRIGE KONFIDENZ" markiert, wo die Native-Semantik nicht offiziell
-- dokumentiert oder von mir nicht zweifelsfrei verifizierbar war -- das sind die ersten
-- Kandidaten, die beim Livetest rausfliegen, falls sie spammen.
--
-- GetCurrentPedWeapon kann während des kurzen Waffenwechsel-Übergangs legitim kurz abweichen
-- (siehe AGENTS.md: "Ein Sample-Intervall ist nie allein änderbar"), das gilt bewusst weiterhin
-- als Finding, nur eben ohne Streak-Bestätigung.
local WEAPON_UNARMED_HASH = GetHashKey("WEAPON_UNARMED")

local function DetectWeaponContradictions(w)
    local findings = {}
    local weaponHash = w["GetSelectedPedWeapon"]
    local isArmedSelection = weaponHash ~= WEAPON_UNARMED_HASH

    -- Identität: was "die ausgewählte Waffe" ist, muss zu allem anderen passen, was über
    -- dieselbe Waffe Auskunft gibt
    if isArmedSelection and not w["HasPedGotWeapon"] then
        findings[#findings + 1] = ("GetSelectedPedWeapon meldet %s, aber HasPedGotWeapon sagt nein"):format(weaponHash)
    end

    if isArmedSelection and not w["IsWeaponValid"] then
        findings[#findings + 1] = ("GetSelectedPedWeapon meldet %s, aber IsWeaponValid sagt nein"):format(weaponHash)
    end

    if isArmedSelection and not w["HasWeaponAssetLoaded"] then
        findings[#findings + 1] = ("GetSelectedPedWeapon meldet %s, aber HasWeaponAssetLoaded sagt nein"):format(weaponHash)
    end

    local current = w["GetCurrentPedWeapon"]
    if isArmedSelection and current.has and current.weaponHash ~= weaponHash then
        findings[#findings + 1] = ("GetSelectedPedWeapon (%s) und GetCurrentPedWeapon (%s) weichen voneinander ab"):format(weaponHash, tostring(current.weaponHash))
    end

    -- GetBestPedWeapon ist per Definition "die beste Waffe, die der Ped BESITZT" -- widerspricht
    -- HasPedGotWeapon dem, ist eine der beiden Natives kompromittiert
    local bestWeaponHash = w["GetBestPedWeapon"]
    if bestWeaponHash ~= WEAPON_UNARMED_HASH and not w["HasPedGotBestWeapon"] then
        findings[#findings + 1] = ("GetBestPedWeapon meldet %s, aber HasPedGotWeapon(%s) sagt nein"):format(bestWeaponHash, bestWeaponHash)
    end

    -- IsWeaponValid=false sollte auch bei den vom weaponHash abhängigen Metadaten-Natives
    -- durchschlagen -- eine "ungültige" Waffe mit plausiblen Metadaten ist verdächtig
    if isArmedSelection and not w["IsWeaponValid"] and w["GetWeaponClipSize"] > 0 then
        findings[#findings + 1] = ("IsWeaponValid sagt nein zu %s, aber GetWeaponClipSize liefert %d"):format(weaponHash, w["GetWeaponClipSize"])
    end

    -- NIEDRIGE KONFIDENZ: nicht offiziell als Alias dokumentiert -- live verifizieren, ob beide
    -- wirklich denselben Handle für das physische Waffenobjekt liefern sollen
    local weaponEntity = w["GetCurrentPedWeaponEntityIndex"]
    local weaponObject = w["GetWeaponObjectFromPed"]
    if weaponEntity ~= weaponObject then
        findings[#findings + 1] = ("GetCurrentPedWeaponEntityIndex (%s) und GetWeaponObjectFromPed (%s) weichen voneinander ab"):format(tostring(weaponEntity), tostring(weaponObject))
    end

    -- Tint-Index über zwei verschiedene Natives (Ped+Hash vs. Waffen-Objekt) -- sollten
    -- übereinstimmen, wenn beide auflösbar sind
    local objectTint = w["GetWeaponObjectTintIndex"]
    if objectTint ~= nil and objectTint ~= w["GetPedWeaponTintIndex"] then
        findings[#findings + 1] = ("GetWeaponObjectTintIndex (%d) und GetPedWeaponTintIndex (%d) weichen voneinander ab"):format(objectTint, w["GetPedWeaponTintIndex"])
    end

    -- Munition: direkte paarweise Vergleiche statt Transitivität über mehrere Natives -- jede
    -- einzelne könnte für sich gehookt sein, ohne dass eine Kettenschlussfolgerung das auffängt
    local clip = w["GetAmmoInClip"]
    local maxClip = w["GetMaxAmmoInClip"]
    local maxAmmo = w["GetMaxAmmo"]
    local totalAmmo = w["GetAmmoInPedWeapon"]

    if clip.has and clip.ammo > maxClip then
        findings[#findings + 1] = ("GetAmmoInClip (%d) > GetMaxAmmoInClip (%d)"):format(clip.ammo, maxClip)
    end

    if clip.has and totalAmmo < clip.ammo then
        findings[#findings + 1] = ("GetAmmoInPedWeapon (%d) < GetAmmoInClip (%d) -- Gesamtmunition kann nicht kleiner als das Magazin sein"):format(totalAmmo, clip.ammo)
    end

    if maxAmmo.has and totalAmmo > maxAmmo.ammo then
        findings[#findings + 1] = ("GetAmmoInPedWeapon (%d) > GetMaxAmmo (%d)"):format(totalAmmo, maxAmmo.ammo)
    end

    if maxAmmo.has and maxAmmo.ammo < maxClip then
        findings[#findings + 1] = ("GetMaxAmmo (%d) < GetMaxAmmoInClip (%d) -- ein volles Magazin kann nicht mehr sein als das erlaubte Maximum"):format(maxAmmo.ammo, maxClip)
    end

    if maxAmmo.has and clip.has and clip.ammo > maxAmmo.ammo then
        findings[#findings + 1] = ("GetAmmoInClip (%d) > GetMaxAmmo (%d)"):format(clip.ammo, maxAmmo.ammo)
    end

    -- NIEDRIGE KONFIDENZ: geht davon aus, dass Munition pro Ammo-Type gepoolt wird und
    -- GetAmmoInPedWeapon exakt den Pool-Wert von GetPedAmmoByType widerspiegelt -- live gegen
    -- mehrere Waffen mit gleichem und unterschiedlichem Ammo-Type verifizieren
    if isArmedSelection and totalAmmo ~= w["GetPedAmmoByType"] then
        findings[#findings + 1] = ("GetAmmoInPedWeapon (%d) und GetPedAmmoByType (%d) weichen voneinander ab"):format(totalAmmo, w["GetPedAmmoByType"])
    end

    -- Zustand: schussbereit ohne Munition im Magazin ist bei magazinbasierten Waffen ein
    -- Widerspruch
    if clip.has and w["IsPedWeaponReadyToShoot"] and clip.ammo == 0 then
        findings[#findings + 1] = "IsPedWeaponReadyToShoot ist wahr, aber GetAmmoInClip ist 0"
    end

    if not isArmedSelection and w["IsPedCurrentWeaponSilenced"] then
        findings[#findings + 1] = "Ped ist unbewaffnet, aber IsPedCurrentWeaponSilenced sagt ja"
    end

    -- NIEDRIGE KONFIDENZ: Flashlight könnte theoretisch unabhängig von einer Waffe existieren
    -- -- live verifizieren
    if not isArmedSelection and w["IsFlashLightOn"] then
        findings[#findings + 1] = "Ped ist unbewaffnet, aber IsFlashLightOn sagt ja"
    end

    -- NIEDRIGE KONFIDENZ: nicht jede Waffe hat zwingend eine Reichweite > 0 über diese Native
    -- (Nahkampf?) -- live gegen mehrere Waffentypen verifizieren
    if isArmedSelection and w["GetMaxRangeOfCurrentPedWeapon"] <= 0.0 then
        findings[#findings + 1] = ("Waffe %s ausgerüstet, aber GetMaxRangeOfCurrentPedWeapon ist %.2f"):format(weaponHash, w["GetMaxRangeOfCurrentPedWeapon"])
    end

    return findings
end

CreateThread(function()
    while true do
        Wait(2000)

        local ped = PlayerPedId()
        local ZeugDassWirSendenMuessen = CollectWeaponNatives(ped)
        local findings = DetectWeaponContradictions(ZeugDassWirSendenMuessen)

        for _, finding in ipairs(findings) do
            print(("[weapon_test][client] %s"):format(finding))
        end

        -- Findings gehen mit raus, damit der Server (der allein kicken kann/darf) davon weiß --
        -- client-seitig lässt sich niemand selbst kicken, das muss server-autoritativ passieren.
        TriggerServerEvent("weapon_event_server", ZeugDassWirSendenMuessen, findings)
    end
end)
