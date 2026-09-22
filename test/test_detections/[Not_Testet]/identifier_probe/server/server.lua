-- identifier_probe: reine Datenerfassung, kein Urteil, kein Ban-Pfad, keine Anbindung an Wails/.
--
-- Zweck: den playerConnecting/playerJoining-Ablauf selbst vermessen (Timing, wiederholte
-- Versuche) UND die Identifier-/Token-Werte auf absolute Formatfehler pruefen -- beides ohne
-- dass ein Vergleichslauf noetig ist. Ein einzelner Connect reicht.
--
-- Benutzung:
--   1. In resources/ legen, in server.cfg: ensure identifier_probe (NUR auf einem Test-/
--      Dev-Server, nie auf einem Produktivserver mit echten Spielern).
--   2. Optional: set identifier_probe_label <text>, um Runs im Log auseinanderzuhalten.
--   3. Verbinden (mit oder ohne Cheat).
--   4. Konsolen-Output lesen oder resources/identifier_probe/identifier_probe.log
--      (eine JSON-Zeile pro Capture). "!!"-Zeilen sind die auffaelligen.

local LOG_FILE = 'identifier_probe.log'

local function currentLabel()
    local label = GetConvar('identifier_probe_label', 'unlabeled')
    return label ~= '' and label or 'unlabeled'
end

local function appendLog(line)
    local existing = LoadResourceFile(GetCurrentResourceName(), LOG_FILE) or ''
    SaveResourceFile(GetCurrentResourceName(), LOG_FILE, existing .. line .. '\n', -1)
end

local function dumpList(list)
    local out = {}
    for i, v in ipairs(list or {}) do
        out[i] = tostring(v)
    end
    return out
end

-- Zerlegt "type:value" in (type, value). Identifiers nutzen "license:abcd...",
-- Tokens nutzen "4:abcd..." (Zahl statt Name) -- beide passen auf dasselbe Muster.
local function splitEntry(raw)
    local kind, value = raw:match('^([%w_]+):(.*)$')
    return kind or 'unknown', value or raw
end

-- Reine Struktur-Analyse, kein Urteil: Laenge pro Eintrag, doppelte Typen (z.B. zwei
-- license:-Eintraege -- sollte nie vorkommen), und Werte, die von mehreren Typen geteilt
-- werden (z.B. license:==license2:).
local function analyzeList(list)
    local lengths = {}
    local typeCounts = {}
    local valueOwners = {}

    for _, raw in ipairs(list or {}) do
        local kind, value = splitEntry(raw)
        lengths[#lengths + 1] = ('%s=%d'):format(kind, #value)
        typeCounts[kind] = (typeCounts[kind] or 0) + 1
        valueOwners[value] = valueOwners[value] or {}
        table.insert(valueOwners[value], kind)
    end

    local duplicateTypes = {}
    for kind, count in pairs(typeCounts) do
        if count > 1 then
            duplicateTypes[#duplicateTypes + 1] = ('%s x%d'):format(kind, count)
        end
    end

    local sharedValues = {}
    for _, kinds in pairs(valueOwners) do
        if #kinds > 1 then
            sharedValues[#sharedValues + 1] = table.concat(kinds, '=')
        end
    end

    return lengths, duplicateTypes, sharedValues
end

-- Absolute Formatpruefung, kein Vergleich noetig. Nur Faelle, die wirklich bekannt sind:
-- license/license2 = 40 Hex-Zeichen und discord = rein numerisch sind aus FiveMs eigenem
-- Identifier-Schema und aus den bisherigen echten Captures verifiziert. steam/fivem/xbl/live
-- bekommen bewusst KEINE Pruefung -- dafuer fehlt eine verlaessliche Formatreferenz, und ein
-- geratener Check produziert nur Fehlalarme (siehe token-type-Duplikat weiter unten, der
-- genau deshalb wieder entfernt wurde).
local function checkIdentifierFormat(kind, value)
    if kind == 'license' or kind == 'license2' then
        if #value ~= 40 or not value:match('^%x+$') then
            return ('%s: erwartet 40 Hex-Zeichen, hat %d ("%s")'):format(kind, #value, value)
        end
    elseif kind == 'discord' then
        if not value:match('^%d+$') then
            return ('discord: erwartet nur Ziffern, ist "%s"'):format(value)
        elseif #value < 15 or #value > 20 then
            return ('discord: ungewoehnliche Laenge %d (Snowflakes liegen aktuell bei ~17-19)'):format(#value)
        end
    elseif kind == 'ip' then
        local a, b, c, d = value:match('^(%d+)%.(%d+)%.(%d+)%.(%d+)$')
        if not a then
            return ('ip: sieht nicht wie IPv4 aus: "%s"'):format(value)
        end
        for _, octet in ipairs({ a, b, c, d }) do
            if tonumber(octet) > 255 then
                return ('ip: Oktett aus dem gueltigen Bereich: "%s"'):format(value)
            end
        end
    end
    return nil
end

-- Tokens waren in jeder bisherigen Capture 64 Hex-Zeichen (SHA-256-Laenge). Das ist eine
-- beobachtete Konstante aus echten Daten, keine verifizierte Spezifikation -- deshalb die
-- Formulierung "weicht ab von", nicht "ist falsch".
local function checkTokenFormat(hexValue)
    if not hexValue:match('^%x+$') then
        return ('Token-Payload ist kein Hex: "%s"'):format(hexValue)
    end
    if #hexValue ~= 64 then
        return ('Token-Laenge %d weicht von den bisher immer beobachteten 64 Zeichen ab'):format(#hexValue)
    end
    return nil
end

-- Verfolgt den Ablauf pro Spielername (nicht src, der wechselt zwischen den Stages):
-- wie oft feuert playerConnecting, wie lange bis playerJoining. GetGameTimer() ist
-- Server-Millisekunden seit Boot -- fuer reine Zeitdifferenzen unproblematisch, siehe
-- AGENTS.md zur Zeitbasis-Falle (nur ein absoluter Nullpunkt beim Serverstart waere heikel).
local connectTracker = {}

local function noteConnectingAttempt(name)
    local now = GetGameTimer()
    local existing = connectTracker[name]
    -- Nur ein Retry OHNE zwischenzeitlichen Disconnect (existing.ended == false) ist
    -- ungewoehnlich -- ein Reconnect nach normalem Disconnect ist einfach "Spieler war weg"
    -- und bekommt einen frischen Eintrag samt frischem firstConnectingAt.
    if existing and not existing.ended then
        existing.connectingCount = existing.connectingCount + 1
        local sinceLastMs = now - existing.lastConnectingAt
        print(('^1[identifier_probe]^7 !! wiederholtes playerConnecting fuer %s (#%d) OHNE Disconnect dazwischen, %dms seit letztem Versuch'):format(
            name, existing.connectingCount, sinceLastMs))
        existing.lastConnectingAt = now
    else
        connectTracker[name] = { firstConnectingAt = now, lastConnectingAt = now, connectingCount = 1, ended = false }
    end
end

local function noteJoining(name)
    local now = GetGameTimer()
    local tracked = connectTracker[name]
    if not tracked then
        print(('^1[identifier_probe]^7 !! playerJoining fuer %s ohne vorher gesehenes playerConnecting'):format(name))
        return
    end
    local elapsedMs = now - tracked.firstConnectingAt
    print(('^3[identifier_probe]^7 connecting->joining fuer %s: %dms (playerConnecting feuerte %dx)'):format(
        name, elapsedMs, tracked.connectingCount))
end

AddEventHandler('playerDropped', function(_reason)
    local name = GetPlayerName(source)
    local tracked = name and connectTracker[name]
    if tracked then
        tracked.ended = true
    end
end)

local function capture(stage, src, name)
    local idOk, identifiers = pcall(GetPlayerIdentifiers, src)
    local tokOk, tokens = pcall(GetPlayerTokens, src)
    local epOk, endpoint = pcall(GetPlayerEndpoint, src)

    local identifierList = dumpList(idOk and identifiers or nil)
    local tokenList = dumpList(tokOk and tokens or nil)

    local idLengths, idDupTypes, idSharedValues = analyzeList(identifierList)
    local tokLengths, _tokDupTypes, tokSharedValues = analyzeList(tokenList)

    local formatIssues = {}
    for _, raw in ipairs(identifierList) do
        local kind, value = splitEntry(raw)
        local issue = checkIdentifierFormat(kind, value)
        if issue then formatIssues[#formatIssues + 1] = issue end
    end
    for _, raw in ipairs(tokenList) do
        local _, value = splitEntry(raw)
        local issue = checkTokenFormat(value)
        if issue then formatIssues[#formatIssues + 1] = issue end
    end

    local entry = {
        ts = os.date('%Y-%m-%d %H:%M:%S'),
        gameTimerMs = GetGameTimer(),
        label = currentLabel(),
        stage = stage,
        src = tostring(src),
        name = name,
        identifiers = identifierList,
        tokens = tokenList,
        endpoint = epOk and endpoint or nil,
        identifierLengths = idLengths,
        identifierDuplicateTypes = idDupTypes,
        identifierSharedValues = idSharedValues,
        tokenLengths = tokLengths,
        tokenSharedValues = tokSharedValues,
        formatIssues = formatIssues,
    }

    local jsonOk, line = pcall(json.encode, entry)
    if jsonOk then
        appendLog(line)
    end

    print(('^3[identifier_probe]^7 stage=%s label=%s src=%s name=%s'):format(
        stage, entry.label, entry.src, tostring(name)))
    print(('  identifiers: %s'):format(table.concat(entry.identifiers, ', ')))
    print(('  id-lengths:  %s'):format(table.concat(idLengths, ', ')))
    print(('  tokens:      %s'):format(table.concat(entry.tokens, ', ')))
    print(('  tok-lengths: %s'):format(table.concat(tokLengths, ', ')))
    print(('  endpoint:    %s'):format(tostring(entry.endpoint)))
    if #idDupTypes > 0 then
        print(('  !! duplicate identifier types: %s'):format(table.concat(idDupTypes, ', ')))
    end
    if #idSharedValues > 0 then
        print(('  !! identifier types sharing one value: %s'):format(table.concat(idSharedValues, ', ')))
    end
    if #tokSharedValues > 0 then
        print(('  !! token types sharing one value: %s'):format(table.concat(tokSharedValues, ', ')))
    end
    for _, issue in ipairs(formatIssues) do
        print(('  !! format: %s'):format(issue))
    end
end

AddEventHandler('playerConnecting', function(name, _setKickReason, _deferrals)
    local src = source
    noteConnectingAttempt(name)
    capture('connecting', src, name)

    -- Testet, ob GetPlayerIdentifiers/GetPlayerTokens beim allerersten synchronen Tick schon
    -- vollstaendig sind, oder ob sich bis hierhin noch etwas nachtraegt (Wails' eigener Handler
    -- traut den Identifiers erst nach deferrals.defer()+Wait(0)). Rein additiv, fasst deferrals
    -- nicht an -- kann also keinen Connect aufhaengen.
    CreateThread(function()
        Wait(2000)
        capture('connecting+2s', src, name)
    end)
end)

AddEventHandler('playerJoining', function()
    local src = source
    local name = GetPlayerName(src)
    noteJoining(name)
    capture('joining', src, name)
end)
