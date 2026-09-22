-- Visual-Preview fuer das geplante Ban-Hologramm. /testbanhologram spawnt an der
-- eigenen aktuellen Position ein schwebendes Wails-Logo + Bann-Text ueber einem
-- Clown-Hologramm mit zwei nach oben wandernden Scan-Ringen, 10 Sekunden sichtbar,
-- dann weg. Reiner Client-Test, kein Server-Roundtrip, keine Anbindung an die echte
-- Solo-Session-Pipeline.

local DURATION_MS = 10000
local FADE_OUT_MS = 1800
local CLOWN_MODEL = `s_m_y_clown_01`
local hologram = nil -- { coords = vector3, expiresAt = GetGameTimer(), clownPed = entity|nil }

local logoTxd = CreateRuntimeTxd('wails_hologram')
local logoTexture = CreateRuntimeTextureFromImage(logoTxd, 'logo', 'client/wails-logo.png')

local function drawLogo(coords, size, r, g, b, a)
    local onScreen, x, y = World3dToScreen2d(coords.x, coords.y, coords.z)
    if not onScreen or not logoTexture then return end
    local resX, resY = GetActiveScreenResolution()
    DrawSprite('wails_hologram', 'logo', x, y, size, size * (resX / resY), 0.0, r, g, b, a)
end

local function drawText3D(coords, text, scale, r, g, b, a)
    local onScreen, x, y = World3dToScreen2d(coords.x, coords.y, coords.z)
    if not onScreen then return end
    SetTextScale(scale, scale)
    SetTextFont(4)
    SetTextProportional(true)
    SetTextColour(r, g, b, a)
    SetTextDropshadow(0, 0, 0, 0, 255)
    SetTextEdge(2, 0, 0, 0, 150)
    SetTextEntry('STRING')
    SetTextCentre(true)
    AddTextComponentString(text)
    DrawText(x, y)
end

-- Flat spinning disc, used for the traveling scan rings. `rotate=true` makes the game engine
-- spin the marker on its own, no manual angle math needed.
local function drawRing(x, y, z, radius, r, g, b, a)
    DrawMarker(1, x, y, z, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0,
        radius, radius, 0.06, r, g, b, a, false, true, 2, true, nil, nil, false)
end

local function deleteClown()
    if hologram and hologram.clownPed and DoesEntityExist(hologram.clownPed) then
        DeleteEntity(hologram.clownPed)
    end
end

local function spawnClown(coords)
    RequestModel(CLOWN_MODEL)
    local attempts = 0
    while not HasModelLoaded(CLOWN_MODEL) and attempts < 100 do
        Wait(10)
        attempts = attempts + 1
    end
    if not HasModelLoaded(CLOWN_MODEL) then return nil end
    -- GTA-Peds haben kein Scale-Native (nur Objects/Vehicles) -- als Kleiner-Trick sinkt er
    -- ein Stueck in den Marker-Sockel ein, statt echt zu skalieren.
    local ped = CreatePed(4, CLOWN_MODEL, coords.x, coords.y, coords.z - 1.4, 0.0, false, false)
    SetEntityInvincible(ped, true)
    SetBlockingOfNonTemporaryEvents(ped, true)
    SetEntityCollision(ped, false, false)
    FreezeEntityPosition(ped, true)
    TaskStartScenarioInPlace(ped, 'WORLD_HUMAN_STAND_IMPATIENT', 0, true)
    SetModelAsNoLongerNeeded(CLOWN_MODEL)
    return ped
end

CreateThread(function()
    while true do
        if hologram then
            Wait(0)
            local now = GetGameTimer()
            if now >= hologram.expiresAt then
                deleteClown()
                hologram = nil
            else
                local c = hologram.coords
                -- In the final FADE_OUT_MS everything ramps down to 0 instead of cutting off.
                local remaining = hologram.expiresAt - now
                local fade = remaining < FADE_OUT_MS and (remaining / FADE_OUT_MS) or 1.0
                local clownAlpha = math.floor(230 * fade) -- clown stays ~90% opaque, only fades out at the end
                local baseZ = c.z - 0.9
                local beamHeight = 1.4 -- rings travel baseZ..baseZ+1.4, ends lower now that there's no UFO
                -- two scan rings traveling up, half a cycle apart.
                local scanT1 = (now % 1400) / 1400
                local scanT2 = (scanT1 + 0.5) % 1.0
                local scanAlpha1 = math.floor(math.sin(scanT1 * math.pi) * 180 * fade)
                local scanAlpha2 = math.floor(math.sin(scanT2 * math.pi) * 180 * fade)
                drawRing(c.x, c.y, baseZ + scanT1 * beamHeight, 1.0, 120, 240, 255, scanAlpha1)
                drawRing(c.x, c.y, baseZ + scanT2 * beamHeight, 1.0, 120, 240, 255, scanAlpha2)
                if hologram.clownPed and DoesEntityExist(hologram.clownPed) then
                    SetEntityAlpha(hologram.clownPed, clownAlpha, false)
                end
                drawLogo(vector3(c.x, c.y, c.z + 1.75), 0.18, 80, 220, 255, math.floor(235 * fade))
                drawText3D(vector3(c.x, c.y, c.z + 1.5), '[WAILS-AC]', 0.4, 255, 60, 60, math.floor(235 * fade))
                drawText3D(vector3(c.x, c.y, c.z + 1.3), 'This Player was banned by our anticheat system', 0.3, 210, 240, 255, math.floor(220 * fade))
            end
        else
            Wait(400)
        end
    end
end)

RegisterCommand('testbanhologram', function()
    deleteClown()
    local coords = GetEntityCoords(PlayerPedId())
    hologram = { coords = coords, expiresAt = GetGameTimer() + DURATION_MS, clownPed = nil }
    hologram.clownPed = spawnClown(coords)
end, false)
