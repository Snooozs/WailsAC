-- test script für detections die sich um weapons drehen.

-- Gleiche Natives wie client.lua (siehe Kommentar dort für die bewusst ausgelassenen
-- component-/gadget-/slot-Natives), hier serverseitig auf GetPlayerPed(source) angewendet.
-- WICHTIG: FXServers "Game State Awareness" unterstützt nur einen Teil der Client-Natives
-- serverseitig live über OneSync -- welche davon hier tatsächlich brauchbare Werte statt
-- 0/false/nil liefern, ist NICHT aus der Doku ableitbar und muss per echtem FXServer-Livetest
-- geprüft werden (siehe AGENTS.md Regel Nr. 3). Deshalb pcall um jeden einzelnen Aufruf --
-- ein serverseitig nicht unterstütztes Native darf die restliche Erfassung nicht abreißen.

local function tryNative(fn, ...)
    local packed = table.pack(pcall(fn, ...))
    if not packed[1] then
        return { ok = false }
    end
    return { ok = true, table.unpack(packed, 2, packed.n) }
end

local function CollectWeaponNativesServer(ped)
    local weaponHashResult = tryNative(GetSelectedPedWeapon, ped)
    local weaponHash = weaponHashResult.ok and weaponHashResult[1] or nil

    local ammoTypeResult = weaponHash and tryNative(GetPedAmmoTypeFromWeapon, ped, weaponHash) or { ok = false }
    local ammoType = ammoTypeResult.ok and ammoTypeResult[1] or nil

    local weaponObjectResult = tryNative(GetWeaponObjectFromPed, ped, false)
    local weaponObject = weaponObjectResult.ok and weaponObjectResult[1] or nil

    local bestWeaponResult = tryNative(GetBestPedWeapon, ped, false)
    local bestWeaponHash = bestWeaponResult.ok and bestWeaponResult[1] or nil
    local hasBestWeaponResult = bestWeaponHash and tryNative(HasPedGotWeapon, ped, bestWeaponHash, false) or { ok = false }

    local data = {
        -- ped-gebunden, aktuell ausgerüstete Waffe
        ["GetSelectedPedWeapon"] = weaponHashResult,
        ["GetCurrentPedWeapon"] = tryNative(GetCurrentPedWeapon, ped, false),
        ["GetCurrentPedVehicleWeapon"] = tryNative(GetCurrentPedVehicleWeapon, ped),
        ["GetCurrentPedWeaponEntityIndex"] = tryNative(GetCurrentPedWeaponEntityIndex, ped),
        ["GetBestPedWeapon"] = bestWeaponResult,
        ["HasPedGotBestWeapon"] = hasBestWeaponResult,
        ["GetWeaponObjectFromPed"] = weaponObjectResult,
        ["GetWeaponObjectTintIndex"] = (weaponObject and weaponObject > 0)
            and tryNative(GetWeaponObjectTintIndex, weaponObject) or { ok = false },

        -- Ammo
        ["GetAmmoInPedWeapon"] = weaponHash and tryNative(GetAmmoInPedWeapon, ped, weaponHash) or { ok = false },
        ["GetAmmoInClip"] = weaponHash and tryNative(GetAmmoInClip, ped, weaponHash) or { ok = false },
        ["GetMaxAmmo"] = weaponHash and tryNative(GetMaxAmmo, ped, weaponHash) or { ok = false },
        ["GetMaxAmmoInClip"] = weaponHash and tryNative(GetMaxAmmoInClip, ped, weaponHash, true) or { ok = false },
        ["GetPedAmmoTypeFromWeapon"] = ammoTypeResult,
        ["GetPedAmmoByType"] = ammoType and tryNative(GetPedAmmoByType, ped, ammoType) or { ok = false },

        -- Waffen-Metadaten (nur vom weaponHash abhängig, kein Ped-Zustand)
        ["GetWeaponClipSize"] = weaponHash and tryNative(GetWeaponClipSize, weaponHash) or { ok = false },
        ["GetWeaponDamage"] = weaponHash and tryNative(GetWeaponDamage, weaponHash, 0) or { ok = false },
        ["GetWeaponDamageType"] = weaponHash and tryNative(GetWeaponDamageType, weaponHash) or { ok = false },
        ["GetWeaponTintCount"] = weaponHash and tryNative(GetWeaponTintCount, weaponHash) or { ok = false },
        ["GetWeapontypeGroup"] = weaponHash and tryNative(GetWeapontypeGroup, weaponHash) or { ok = false },
        ["GetWeapontypeModel"] = weaponHash and tryNative(GetWeapontypeModel, weaponHash) or { ok = false },
        ["GetWeapontypeSlot"] = weaponHash and tryNative(GetWeapontypeSlot, weaponHash) or { ok = false },
        ["IsWeaponValid"] = weaponHash and tryNative(IsWeaponValid, weaponHash) or { ok = false },
        ["CanUseWeaponOnParachute"] = weaponHash and tryNative(CanUseWeaponOnParachute, weaponHash) or { ok = false },
        ["HasWeaponAssetLoaded"] = weaponHash and tryNative(HasWeaponAssetLoaded, weaponHash) or { ok = false },

        -- Ped-Zustand rund um die Waffe
        ["HasPedGotWeapon"] = weaponHash and tryNative(HasPedGotWeapon, ped, weaponHash, false) or { ok = false },
        ["IsPedArmed"] = tryNative(IsPedArmed, ped, 7), -- Flags: 1=Melee,2=Weapon,4=Thrown -- selbst verifizieren
        ["IsPedCurrentWeaponSilenced"] = tryNative(IsPedCurrentWeaponSilenced, ped),
        ["IsPedWeaponReadyToShoot"] = tryNative(IsPedWeaponReadyToShoot, ped),
        ["IsFlashLightOn"] = tryNative(IsFlashLightOn, ped),
        ["GetPedWeaponTintIndex"] = weaponHash and tryNative(GetPedWeaponTintIndex, ped, weaponHash) or { ok = false },
        ["GetLockonDistanceOfCurrentPedWeapon"] = tryNative(GetLockonDistanceOfCurrentPedWeapon, ped),
        ["GetMaxRangeOfCurrentPedWeapon"] = tryNative(GetMaxRangeOfCurrentPedWeapon, ped),
        ["GetPedLastWeaponImpactCoord"] = tryNative(GetPedLastWeaponImpactCoord, ped, 0.0),
    }

    return data
end

-- Widerspruchs-Checks wie in client.lua, aber gegen die tryNative()-Ergebnisse: ein Vergleich
-- feuert NUR, wenn ALLE beteiligten Natives hier serverseitig tatsächlich ok=true geliefert
-- haben. Ohne dieses Gate wäre ein "false"/fehlender Wert aus einer serverseitig gar nicht
-- unterstützten Native (siehe Kommentar oben) kein echter Widerspruch, sondern nur fehlende
-- Abdeckung -- das würde Fehlalarme erzeugen, die nichts mit dem Spieler zu tun haben.
--
-- Ausdrücklich OHNE Strikes/Streaks (User-Vorgabe): jeder Fund wird sofort geprinted, keine
-- Bestätigung über mehrere Ticks. Kein Ban-/Report-Pfad.
--
-- "NIEDRIGE KONFIDENZ" markiert Checks, deren Native-Semantik nicht offiziell dokumentiert oder
-- von mir nicht zweifelsfrei verifizierbar war -- erste Kandidaten zum Rausfliegen, falls der
-- Livetest zeigt, dass sie unter legitimen Spielern spammen.
local WEAPON_UNARMED_HASH = GetHashKey("WEAPON_UNARMED")

local function DetectWeaponContradictionsServer(w)
    local findings = {}

    local selected = w["GetSelectedPedWeapon"]
    if not selected.ok then
        return findings -- ohne den Basiswert ist jeder Folgevergleich bedeutungslos
    end
    local weaponHash = selected[1]
    local isArmedSelection = weaponHash ~= WEAPON_UNARMED_HASH

    local hasWeapon = w["HasPedGotWeapon"]
    if isArmedSelection and hasWeapon.ok and hasWeapon[1] == false then
        findings[#findings + 1] = ("GetSelectedPedWeapon meldet %s, aber HasPedGotWeapon sagt nein"):format(weaponHash)
    end

    local weaponValid = w["IsWeaponValid"]
    if isArmedSelection and weaponValid.ok and weaponValid[1] == false then
        findings[#findings + 1] = ("GetSelectedPedWeapon meldet %s, aber IsWeaponValid sagt nein"):format(weaponHash)
    end

    local assetLoaded = w["HasWeaponAssetLoaded"]
    if isArmedSelection and assetLoaded.ok and assetLoaded[1] == false then
        findings[#findings + 1] = ("GetSelectedPedWeapon meldet %s, aber HasWeaponAssetLoaded sagt nein"):format(weaponHash)
    end

    local current = w["GetCurrentPedWeapon"]
    if isArmedSelection and current.ok and current[1] == true and current[2] ~= weaponHash then
        findings[#findings + 1] = ("GetSelectedPedWeapon (%s) und GetCurrentPedWeapon (%s) weichen voneinander ab"):format(weaponHash, tostring(current[2]))
    end

    local bestWeapon = w["GetBestPedWeapon"]
    local hasBestWeapon = w["HasPedGotBestWeapon"]
    if bestWeapon.ok and bestWeapon[1] ~= WEAPON_UNARMED_HASH and hasBestWeapon.ok and hasBestWeapon[1] == false then
        findings[#findings + 1] = ("GetBestPedWeapon meldet %s, aber HasPedGotWeapon(%s) sagt nein"):format(bestWeapon[1], bestWeapon[1])
    end

    local clipSize = w["GetWeaponClipSize"]
    if isArmedSelection and weaponValid.ok and weaponValid[1] == false and clipSize.ok and clipSize[1] > 0 then
        findings[#findings + 1] = ("IsWeaponValid sagt nein zu %s, aber GetWeaponClipSize liefert %d"):format(weaponHash, clipSize[1])
    end

    -- NIEDRIGE KONFIDENZ: nicht offiziell als Alias dokumentiert
    local weaponEntity = w["GetCurrentPedWeaponEntityIndex"]
    local weaponObject = w["GetWeaponObjectFromPed"]
    if weaponEntity.ok and weaponObject.ok and weaponEntity[1] ~= weaponObject[1] then
        findings[#findings + 1] = ("GetCurrentPedWeaponEntityIndex (%s) und GetWeaponObjectFromPed (%s) weichen voneinander ab"):format(tostring(weaponEntity[1]), tostring(weaponObject[1]))
    end

    local objectTint = w["GetWeaponObjectTintIndex"]
    local pedTint = w["GetPedWeaponTintIndex"]
    if objectTint.ok and pedTint.ok and objectTint[1] ~= pedTint[1] then
        findings[#findings + 1] = ("GetWeaponObjectTintIndex (%d) und GetPedWeaponTintIndex (%d) weichen voneinander ab"):format(objectTint[1], pedTint[1])
    end

    local clip = w["GetAmmoInClip"]
    local maxClip = w["GetMaxAmmoInClip"]
    local maxAmmo = w["GetMaxAmmo"]
    local totalAmmo = w["GetAmmoInPedWeapon"]

    if clip.ok and clip[1] == true and maxClip.ok and clip[2] > maxClip[1] then
        findings[#findings + 1] = ("GetAmmoInClip (%d) > GetMaxAmmoInClip (%d)"):format(clip[2], maxClip[1])
    end

    if clip.ok and clip[1] == true and totalAmmo.ok and totalAmmo[1] < clip[2] then
        findings[#findings + 1] = ("GetAmmoInPedWeapon (%d) < GetAmmoInClip (%d)"):format(totalAmmo[1], clip[2])
    end

    if maxAmmo.ok and maxAmmo[1] == true and totalAmmo.ok and totalAmmo[1] > maxAmmo[2] then
        findings[#findings + 1] = ("GetAmmoInPedWeapon (%d) > GetMaxAmmo (%d)"):format(totalAmmo[1], maxAmmo[2])
    end

    if maxAmmo.ok and maxAmmo[1] == true and maxClip.ok and maxAmmo[2] < maxClip[1] then
        findings[#findings + 1] = ("GetMaxAmmo (%d) < GetMaxAmmoInClip (%d)"):format(maxAmmo[2], maxClip[1])
    end

    if maxAmmo.ok and maxAmmo[1] == true and clip.ok and clip[1] == true and clip[2] > maxAmmo[2] then
        findings[#findings + 1] = ("GetAmmoInClip (%d) > GetMaxAmmo (%d)"):format(clip[2], maxAmmo[2])
    end

    -- NIEDRIGE KONFIDENZ: geht davon aus, dass Munition pro Ammo-Type gepoolt wird
    local ammoByType = w["GetPedAmmoByType"]
    if isArmedSelection and totalAmmo.ok and ammoByType.ok and totalAmmo[1] ~= ammoByType[1] then
        findings[#findings + 1] = ("GetAmmoInPedWeapon (%d) und GetPedAmmoByType (%d) weichen voneinander ab"):format(totalAmmo[1], ammoByType[1])
    end

    local readyToShoot = w["IsPedWeaponReadyToShoot"]
    if clip.ok and clip[1] == true and readyToShoot.ok and readyToShoot[1] == true and clip[2] == 0 then
        findings[#findings + 1] = "IsPedWeaponReadyToShoot ist wahr, aber GetAmmoInClip ist 0"
    end

    local silenced = w["IsPedCurrentWeaponSilenced"]
    if not isArmedSelection and silenced.ok and silenced[1] == true then
        findings[#findings + 1] = "Ped ist unbewaffnet, aber IsPedCurrentWeaponSilenced sagt ja"
    end

    -- NIEDRIGE KONFIDENZ
    local flashlight = w["IsFlashLightOn"]
    if not isArmedSelection and flashlight.ok and flashlight[1] == true then
        findings[#findings + 1] = "Ped ist unbewaffnet, aber IsFlashLightOn sagt ja"
    end

    -- NIEDRIGE KONFIDENZ
    local maxRange = w["GetMaxRangeOfCurrentPedWeapon"]
    if isArmedSelection and maxRange.ok and maxRange[1] <= 0.0 then
        findings[#findings + 1] = ("Waffe %s ausgerüstet, aber GetMaxRangeOfCurrentPedWeapon ist %.2f"):format(weaponHash, maxRange[1])
    end

    return findings
end

local playerWeaponInfo = {}

-- Kick bei jedem Fund, OHNE Strikes/Bestätigung über mehrere Ticks (User-Vorgabe) -- genau das
-- soll auf einem echten Server beobachtet werden, um zu sehen, welche der oben markierten
-- Checks (v.a. die "NIEDRIGE KONFIDENZ"-Fälle) unter legitimen Spielern Fehlbans/Fehlkicks
-- produzieren. Kein Ban, nur DropPlayer -- reversibel, kein Datenbank-/Panel-Eintrag.
local MAX_CLIENT_FINDINGS = 32

RegisterNetEvent("weapon_event_server", function(info_client, clientFindings)
    local src = source
    local ped = GetPlayerPed(src)
    local serverData = CollectWeaponNativesServer(ped)
    local serverFindings = DetectWeaponContradictionsServer(serverData)

    playerWeaponInfo[src] = {
        client = info_client,
        server = serverData,
    }

    local kickReasons = {}
    for _, finding in ipairs(serverFindings) do
        print(("[weapon_test][server] source=%d: %s"):format(src, finding))
        kickReasons[#kickReasons + 1] = ("[server] %s"):format(finding)
    end

    -- clientFindings kommt über das Netz vom selben Spieler, der dadurch höchstens sich selbst
    -- kickt (kein Effekt auf andere) -- trotzdem defensiv: Typ prüfen, Anzahl und Länge deckeln,
    -- damit ein absichtlich kaputtes Payload weder crasht noch die Konsole flutet.
    if type(clientFindings) == "table" then
        for i, finding in ipairs(clientFindings) do
            if i > MAX_CLIENT_FINDINGS then
                break
            end
            local text = tostring(finding):sub(1, 200)
            print(("[weapon_test][client-reported] source=%d: %s"):format(src, text))
            kickReasons[#kickReasons + 1] = ("[client] %s"):format(text)
        end
    end

    if #kickReasons > 0 then
        print(("[weapon_test] Kicke source=%d wegen %d Widerspruchsfund(en)"):format(src, #kickReasons))
        DropPlayer(src, ("[weapon_test] Widerspruch erkannt: %s"):format(table.concat(kickReasons, " | "):sub(1, 500)))
    end
end)

AddEventHandler("playerDropped", function()
    playerWeaponInfo[source] = nil
end)

CreateThread(function()
    while true do
        Wait(2000)


    end
end)
