-- Anti-Internal-Probe. Portiert V1-V4 aus dem alten AC (Anticheat/client/client.lua
-- :1200-1384) als reine Messung: jedes Probe-Fenster wird einmal mit dem ORIGINAL-Urteil
-- und einmal mit dem GEHAERTETEN Urteil bewertet, beides nur geloggt. Kein Kick, kein Ban.
--
-- Prinzip (unveraendert vom Original): kurz SetNuiFocus + SetNuiFocusKeepInput, damit
-- Spiel UND NUI denselben OS-Input bekommen, dann die beiden Empfaenger vergleichen.
-- Ein Internal/Menue, das Input fuer sich abzweigt, erzeugt einen Widerspruch.
--
--   V1  Linksklick kommt in der NUI an, das Spiel sieht keinen LMB-Control
--   V2  Insert kommt in der NUI an, das Spiel sieht Control 121 nicht
--   V3  Kamera + NUI-Cursor bewegen sich, die NUI bekommt aber kein mousemove
--   V4  Cursor per SetCursorLocation warpen, die NUI bekommt kein mousemove
--
-- Gehaertet gegenueber dem Original:
--   * Laeuft durchgehend wie das Original (Fenster direkt hintereinander), startet aber
--     nie ein Fenster, wenn eine andere Resource Fokus hat. /iprobe slow = alle 20-40s
--   * V1 prueft alle LMB-gebundenen Controls (normal UND disabled), nicht nur 24
--   * Fenster mit Pause/Tod/Gamepad/Tab-out/Hitch (> hitchMs Frame) zaehlen nicht
--   * V3 zaehlt pro Fenster neu (das Original hat nie zurueckgesetzt) und braucht
--     echte Kamerabewegung statt exakter Float-Ungleichheit
--   * V4 warpt bei Fehlschlag ein zweites Mal; erst zwei Fehlschlaege ohne Hitch zaehlen
--     (das Original-"Spiel sah Input" war durch den eigenen Warp immer wahr)
--   * "Wuerde bannen" erst bei Treffern in >= 2 sauberen Fenstern innerhalb 5 Min
--
-- Startet automatisch. Befehle nur optional: /iprobe [on|off|slow|cont|now|stats]
-- Ausgabe: F8 pro Fenster, dazu eine JSON-Zeile pro Fenster in internal_probe.log (Server).

local CFG = {
    intervalMs = { 250, 750 },
    slowIntervalMs = { 20000, 40000 },
    windowMs = 3000,
    warpWaitMs = 250,
    hitchMs = 100,
    statsWaitMs = 500,
    lmbMatchBeforeMs = 1500, -- NUI-Callback kommt nach dem Spiel-Frame an
    lmbMatchAfterMs = 300,
    camMovedDeg = 0.05,
    confirmWindows = 2,
    confirmSpanMs = 300000,
}

-- Welche davon wirklich an LMB haengen, ist Teil der Messung (siehe gameLmbControls im Log).
local LMB_CONTROLS = { 24, 257, 237, 69, 92, 142, 176 }
local INSERT_CONTROL = 121 -- aus dem Original uebernommen

local enabled, slow = true, false
local seq = 0
local win = nil
local lastJsMoveAt = -1e9
local hitWindows = {}
local totals = { windows = 0, clean = 0, skipped = 0, orig = {}, new = {}, wouldBan = 0 }

local function now() return GetGameTimer() end

local function log(line) print(('[iprobe] %s'):format(line)) end

local function camDelta(a, b)
    local function axis(x, y)
        local d = math.abs(x - y) % 360.0
        return d > 180.0 and 360.0 - d or d
    end
    return axis(a.x, b.x) + axis(a.y, b.y) + axis(a.z, b.z)
end

-- IsTabbedOut stand im alten AC; ob es auf jedem Build existiert, ist nicht verifiziert.
local function tabbedOut()
    if type(IsTabbedOut) ~= 'function' then return nil end
    local ok, v = pcall(IsTabbedOut)
    if not ok then return nil end
    return v == true or v == 1
end

local function hasNear(list, t, beforeMs, afterMs)
    for i = 1, #list do
        local d = t - list[i]
        if d >= -afterMs and d <= beforeMs then return true end
    end
    return false
end

local function newWindow()
    seq = seq + 1
    local cx, cy = GetNuiCursorPosition()
    return {
        id = seq, startedAt = now(),
        maxFrameMs = 0, paused = false, dead = false, gamepad = false, tabbed = tabbedOut(),
        gameLmb = {}, game24 = {}, gameInsert = {}, gameLmbControls = {}, gameLookFrames = 0,
        camSum = 0.0, cursorSum = 0, lastCam = GetFinalRenderedCamRot(2), lastCx = cx, lastCy = cy,
        jsClicks = {}, jsKeys = {}, jsMoveCallbacks = 0, stats = nil,
        v3Orig = 0, v3New = 0, v4 = {},
    }
end

local function sampleFrame(w)
    local t = now()
    local ft = GetFrameTime() * 1000.0
    if ft > w.maxFrameMs then w.maxFrameMs = ft end
    if IsPauseMenuActive() then w.paused = true end
    if not IsUsingKeyboard(2) then w.gamepad = true end
    if IsPedDeadOrDying(PlayerPedId(), true) then w.dead = true end
    if tabbedOut() then w.tabbed = true end

    local lmb = false
    for i = 1, #LMB_CONTROLS do
        local c = LMB_CONTROLS[i]
        if IsDisabledControlJustPressed(0, c) or IsControlJustPressed(0, c) then
            lmb = true
            w.gameLmbControls[tostring(c)] = (w.gameLmbControls[tostring(c)] or 0) + 1
            if c == 24 then w.game24[#w.game24 + 1] = t end
        end
    end
    if lmb then w.gameLmb[#w.gameLmb + 1] = t end

    if IsDisabledControlJustPressed(0, INSERT_CONTROL) or IsControlJustPressed(0, INSERT_CONTROL) then
        w.gameInsert[#w.gameInsert + 1] = t
    end

    if GetDisabledControlNormal(0, 1) ~= 0.0 or GetDisabledControlNormal(0, 2) ~= 0.0 then
        w.gameLookFrames = w.gameLookFrames + 1
    end

    local cam = GetFinalRenderedCamRot(2)
    w.camSum = w.camSum + camDelta(cam, w.lastCam)
    w.lastCam = cam
    local cx, cy = GetNuiCursorPosition()
    w.cursorSum = w.cursorSum + math.abs(cx - w.lastCx) + math.abs(cy - w.lastCy)
    w.lastCx, w.lastCy = cx, cy
end

-- Sampler laeuft jeden Frame, solange ein Fenster offen ist (inkl. Nachlauf fuer spaete Callbacks).
CreateThread(function()
    while true do
        if win then
            sampleFrame(win)
            Wait(0)
        else
            Wait(200)
        end
    end
end)

RegisterNUICallback('click', function(_, cb)
    if win then win.jsClicks[#win.jsClicks + 1] = now() end
    cb('ok')
end)

RegisterNUICallback('key', function(_, cb)
    if win then win.jsKeys[#win.jsKeys + 1] = now() end
    cb('ok')
end)

RegisterNUICallback('move', function(_, cb)
    lastJsMoveAt = now()
    if win then win.jsMoveCallbacks = win.jsMoveCallbacks + 1 end
    cb('ok')
end)

RegisterNUICallback('stats', function(data, cb)
    if win and type(data) == 'table' and data.id == win.id then win.stats = data end
    cb('ok')
end)

-- V4: Cursor sichtbar (wie im Original), warpen, auf ein mousemove der NUI warten.
local function runV4(w)
    SetNuiFocus(true, true)
    SetNuiFocusKeepInput(true)
    Wait(50)
    for attempt = 1, 2 do
        local cam0 = GetFinalRenderedCamRot(2)
        local jsBefore = lastJsMoveAt
        local warpAt = now()
        SetCursorLocation(math.random() * 0.2 + 0.4, math.random() * 0.2 + 0.4)
        local wx, wy = GetNuiCursorPosition()
        local latency, maxFt = nil, 0.0
        while now() - warpAt < CFG.warpWaitMs do
            Wait(0)
            local ft = GetFrameTime() * 1000.0
            if ft > maxFt then maxFt = ft end
            if lastJsMoveAt >= warpAt then
                latency = lastJsMoveAt - warpAt
                break
            end
        end
        local cx, cy = GetNuiCursorPosition()
        w.v4[attempt] = {
            latency = latency,
            maxFrameMs = math.floor(maxFt + 0.5),
            camStill = camDelta(GetFinalRenderedCamRot(2), cam0) < 0.01,
            cursorStill = cx == wx and cy == wy,
            jsSilentBefore = warpAt - jsBefore > 1200,
        }
        if latency then break end
    end
    SetNuiFocus(true, false)
    SetNuiFocusKeepInput(true)
end

-- V3-Ticks im Sekundentakt, wie im Original; orig = exakte Ungleichheit, new = Schwelle.
local function runMainWindow(w)
    local tickCam = GetFinalRenderedCamRot(2)
    local tickCx, tickCy = GetNuiCursorPosition()
    local ticks = math.floor(CFG.windowMs / 1000)
    for _ = 1, ticks do
        Wait(1000)
        local cam = GetFinalRenderedCamRot(2)
        local cx, cy = GetNuiCursorPosition()
        local cursorMoved = cx ~= tickCx or cy ~= tickCy
        local jsSilent = now() - lastJsMoveAt > 2000
        if cursorMoved and jsSilent and not IsCinematicIdleCamRendering() then
            if cam ~= tickCam then w.v3Orig = w.v3Orig + 1 end
            if camDelta(cam, tickCam) > CFG.camMovedDeg then w.v3New = w.v3New + 1 end
        end
        tickCam, tickCx, tickCy = cam, cx, cy
    end
end

local function evaluate(w)
    local clean = not w.paused and not w.dead and not w.gamepad and w.tabbed ~= true
        and w.maxFrameMs < CFG.hitchMs

    local v1OrigHit, v1Unmatched = false, 0
    for i = 1, #w.jsClicks do
        local t = w.jsClicks[i]
        if not hasNear(w.game24, t, 3000, 0) then v1OrigHit = true end
        if not hasNear(w.gameLmb, t, CFG.lmbMatchBeforeMs, CFG.lmbMatchAfterMs) then v1Unmatched = v1Unmatched + 1 end
    end
    local jsMoves = w.stats and w.stats.moves or w.jsMoveCallbacks
    local v1New = v1Unmatched >= 2 or (v1Unmatched >= 1 and jsMoves >= 5 and w.gameLookFrames == 0)

    local v2OrigHit, v2New = false, false
    for i = 1, #w.jsKeys do
        local t = w.jsKeys[i]
        if not hasNear(w.gameInsert, t, 1000, 0) then v2OrigHit = true end
        if not hasNear(w.gameInsert, t, CFG.lmbMatchBeforeMs, CFG.lmbMatchAfterMs) then v2New = true end
    end

    local a1, a2 = w.v4[1], w.v4[2]
    local v4OrigHit = a1 ~= nil and a1.latency == nil and a1.camStill and a1.cursorStill and a1.jsSilentBefore
    local v4New = a1 ~= nil and a2 ~= nil and a1.latency == nil and a2.latency == nil
        and a1.maxFrameMs < CFG.hitchMs and a2.maxFrameMs < CFG.hitchMs and a1.camStill and a2.camStill

    local orig, new = {}, {}
    if v1OrigHit then orig[#orig + 1] = 'v1' end
    if v2OrigHit then orig[#orig + 1] = 'v2' end
    if w.v3Orig >= 2 then orig[#orig + 1] = 'v3' end
    if v4OrigHit then orig[#orig + 1] = 'v4' end
    if clean then
        if v1New then new[#new + 1] = 'v1' end
        if v2New then new[#new + 1] = 'v2' end
        if w.v3New >= 2 then new[#new + 1] = 'v3' end
        if v4New then new[#new + 1] = 'v4' end
    end

    local t = now()
    if #new > 0 then hitWindows[#hitWindows + 1] = t end
    local recent = {}
    for i = 1, #hitWindows do
        if t - hitWindows[i] <= CFG.confirmSpanMs then recent[#recent + 1] = hitWindows[i] end
    end
    hitWindows = recent
    local wouldBan = #new > 0 and #recent >= CFG.confirmWindows

    return clean, orig, new, wouldBan, v1Unmatched, jsMoves
end

local function report(w)
    local clean, orig, new, wouldBan, v1Unmatched, jsMoves = evaluate(w)
    local s = w.stats or {}

    totals.windows = totals.windows + 1
    if clean then totals.clean = totals.clean + 1 end
    for _, v in ipairs(orig) do totals.orig[v] = (totals.orig[v] or 0) + 1 end
    for _, v in ipairs(new) do totals.new[v] = (totals.new[v] or 0) + 1 end
    if wouldBan then totals.wouldBan = totals.wouldBan + 1 end

    local function v4Str(a)
        if not a then return '-' end
        return a.latency and ('%dms'):format(a.latency) or ('MISS(f%d)'):format(a.maxFrameMs)
    end

    log(('#%d clean=%s frame=%dms%s%s%s | js c=%d k=%d m=%d blur=%d | game lmb=%d ins=%d look=%d | cam=%.1f cur=%d | v3 %d/%d | v4 %s %s | orig=[%s] new=[%s]%s')
        :format(w.id, clean and 'yes' or 'NO', math.floor(w.maxFrameMs + 0.5),
            w.paused and ' paused' or '', w.dead and ' dead' or '', w.gamepad and ' pad' or '',
            #w.jsClicks, #w.jsKeys, jsMoves, s.blurs or -1,
            #w.gameLmb, #w.gameInsert, w.gameLookFrames,
            w.camSum, w.cursorSum, w.v3Orig, w.v3New,
            v4Str(w.v4[1]), v4Str(w.v4[2]),
            table.concat(orig, ','), table.concat(new, ','),
            wouldBan and ' >>> WUERDE BANNEN' or ''))

    TriggerServerEvent('internal_probe:window', json.encode({
        id = w.id, clean = clean, maxFrameMs = math.floor(w.maxFrameMs + 0.5),
        paused = w.paused, dead = w.dead, gamepad = w.gamepad, tabbed = w.tabbed,
        jsClicks = #w.jsClicks, jsKeys = #w.jsKeys, jsMoves = jsMoves, v1Unmatched = v1Unmatched,
        blurs = s.blurs, focuses = s.focuses, hasFocusStart = s.hasFocusStart, hasFocusEnd = s.hasFocusEnd,
        visStart = s.visStart, visEnd = s.visEnd, statsArrived = w.stats ~= nil,
        gameLmb = #w.gameLmb, game24 = #w.game24, gameInsert = #w.gameInsert,
        gameLmbControls = w.gameLmbControls, gameLookFrames = w.gameLookFrames,
        camSum = w.camSum, cursorSum = w.cursorSum, v3Orig = w.v3Orig, v3New = w.v3New, v4 = w.v4,
        inVehicle = IsPedInAnyVehicle(PlayerPedId(), false),
        hitOrig = orig, hitNew = new, wouldBan = wouldBan,
    }))
end

local function probeOnce()
    if win then return end
    if IsNuiFocused() or IsPauseMenuActive() or not NetworkIsPlayerActive(PlayerId()) then
        totals.skipped = totals.skipped + 1
        return
    end

    local w = newWindow()
    win = w
    SendNUIMessage({ action = 'begin', id = w.id })

    local ok, err = pcall(function()
        runV4(w)
        runMainWindow(w)
    end)
    SetNuiFocus(false, false)
    SetNuiFocusKeepInput(false)
    if not ok then log(('fenster #%d abgebrochen: %s'):format(w.id, tostring(err))) end

    SendNUIMessage({ action = 'end', id = w.id })
    local deadline = now() + CFG.statsWaitMs
    while not w.stats and now() < deadline do Wait(0) end
    win = nil

    report(w)
end

CreateThread(function()
    math.randomseed(GetGameTimer())
    while not NetworkIsPlayerActive(PlayerId()) do Wait(500) end
    Wait(10000)
    log('laeuft durchgehend -- optional /iprobe [on|off|slow|cont|now|stats]')
    while true do
        local range = slow and CFG.slowIntervalMs or CFG.intervalMs
        Wait(math.random(range[1], range[2]))
        if enabled then probeOnce() end
    end
end)

local function printStats()
    local function fmt(t)
        local parts = {}
        for _, v in ipairs({ 'v1', 'v2', 'v3', 'v4' }) do parts[#parts + 1] = ('%s=%d'):format(v, t[v] or 0) end
        return table.concat(parts, ' ')
    end
    log(('fenster=%d sauber=%d uebersprungen=%d | orig %s | new %s | wuerde-bannen=%d')
        :format(totals.windows, totals.clean, totals.skipped, fmt(totals.orig), fmt(totals.new), totals.wouldBan))
end

RegisterCommand('iprobe', function(_, args)
    local a = args[1]
    if a == 'off' then enabled = false; log('aus')
    elseif a == 'on' then enabled = true; log('an')
    elseif a == 'slow' then slow = true; log('gestaffelt: alle 20-40s')
    elseif a == 'cont' then slow = false; log('durchgehend')
    elseif a == 'now' then CreateThread(probeOnce)
    else printStats() end
end, false)
