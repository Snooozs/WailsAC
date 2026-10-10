-- identifier_watch (Server): reine Beobachtung, kein Urteil, kein Ban-Pfad, keine Anbindung an Wails/.
--
-- Zweck: waehrend die Session laeuft pruefen, ob sich bei einem Spieler irgendetwas aendert, das
-- ein Identifier ist -- GetPlayerIdentifiers, GetPlayerTokens, Endpoint, Name, GUID -- und jede
-- Aenderung mit Namen auszugeben ("identifier changed"). Ein Spoofer, der mitten in der Session
-- etwas umschreibt, faellt hier auf; ein sauberer Spieler darf nie eine Zeile erzeugen.
--
-- Was geprueft wird (dieselben Dinge, die identifier_probe beim Connect erfasst):
--   * jeder Eintrag aus GetPlayerIdentifiers (license, license2, steam, fivem, discord, xbl, live, ip)
--   * jeder Eintrag aus GetPlayerTokens
--   * Endpoint (ip und port getrennt), Name, GUID
--   * Konsistenz der APIs untereinander (GetNumPlayer*/GetPlayerIdentifier/GetPlayerIdentifierByType/
--     GetPlayerToken gegen die Listen)
--   * Wechsel zwischen playerConnecting, +2s und playerJoining (derselbe Spieler, andere Werte)
-- Der Client-Teil (client/client.lua + nui/) meldet Aenderungen an Name, GUID, Netzwerk-Hash, Server-
-- Endpoint, KVP-Geraete-ID und dem Browser-Fingerabdruck an den Handler unten.
--
-- Benutzung:
--   1. In resources/ legen, in server.cfg: ensure identifier_watch (NUR auf einem Test-/Dev-Server).
--   2. Optional: set identifier_watch_interval_ms <ms> (Standard 1000, Minimum 250).
--   3. Verbinden und spielen. Konsolen-Output lesen oder identifier_watch.log (eine JSON-Zeile
--      pro Ereignis). "identifier changed" ist die gesuchte Zeile.
--   4. Konsolenbefehl `identifier_watch` zeigt den aktuellen Stand pro Spieler.
--   5. Im Spiel `idwatch_fake` loest eine kuenstliche Aenderung aus: damit ist die ganze Kette
--      (Client -> Server -> Konsole/Log) einmal sichtbar bewiesen.

local LOG_FILE = 'identifier_watch.log'
local LOG_MAX_BYTES = 2 * 1024 * 1024
local KNOWN_TYPES = { 'license', 'license2', 'steam', 'fivem', 'discord', 'xbl', 'live', 'ip' }

local POLL_MS = tonumber(GetConvar('identifier_watch_interval_ms', '1000')) or 1000
if POLL_MS < 250 then POLL_MS = 250 end

local watch = {}            -- src -> { name, baseline, last, since, changes }
local connectSnapshots = {} -- name -> Momentaufnahme aus playerConnecting
local clientRate = {}       -- src -> { at, count }

local function safe(fn, ...)
    local ok, result = pcall(fn, ...)
    if ok then return result end
    return nil
end

local function show(value)
    if value == nil then return '-' end
    if value == '' then return '(leer)' end
    return tostring(value)
end

local function appendLog(entry)
    local ok, line = pcall(json.encode, entry)
    if not ok then return end
    local existing = LoadResourceFile(GetCurrentResourceName(), LOG_FILE) or ''
    if #existing > LOG_MAX_BYTES then existing = '' end
    SaveResourceFile(GetCurrentResourceName(), LOG_FILE, existing .. line .. '\n', -1)
end

-- "type:value" -> (type, value). Tokens heissen "4:abcd..." (Zahl statt Name), passt auf dasselbe Muster.
local function splitEntry(raw)
    local kind, value = tostring(raw):match('^([%w_]+):(.*)$')
    return kind or 'unknown', value or tostring(raw)
end

-- Schreibt jeden Listeneintrag unter "<prefix><type>" ab; ein doppelter Typ bekommt "#2", "#3" ...,
-- damit eine zweite license: eine eigene, sichtbare Zeile ist und nichts ueberschreibt.
local function addEntries(prefix, list, values, order)
    local seen = {}
    for _, raw in ipairs(list or {}) do
        local kind, value = splitEntry(raw)
        seen[kind] = (seen[kind] or 0) + 1
        local key = seen[kind] == 1 and (prefix .. kind) or ('%s%s#%d'):format(prefix, kind, seen[kind])
        values[key] = value
        order[#order + 1] = key
    end
end

local function firstOfType(list, kind)
    for _, raw in ipairs(list or {}) do
        local entryKind = splitEntry(raw)
        if entryKind == kind then return tostring(raw) end
    end
    return nil
end

-- Die verschiedenen Lese-APIs muessen dasselbe sagen. Ein Widerspruch ist selbst eine Beobachtung.
local function consistencyProblems(src, identifiers, tokens)
    local problems = {}
    local numIdentifiers = safe(GetNumPlayerIdentifiers, src)
    if numIdentifiers ~= nil and tonumber(numIdentifiers) ~= #identifiers then
        problems[#problems + 1] = ('GetNumPlayerIdentifiers=%s, Liste=%d'):format(tostring(numIdentifiers), #identifiers)
    end
    for index = 1, #identifiers do
        local single = safe(GetPlayerIdentifier, src, index - 1)
        if single ~= nil and tostring(single) ~= tostring(identifiers[index]) then
            problems[#problems + 1] = ('GetPlayerIdentifier(%d) weicht von der Liste ab'):format(index - 1)
        end
    end
    for _, kind in ipairs(KNOWN_TYPES) do
        local byType = safe(GetPlayerIdentifierByType, src, kind)
        local listed = firstOfType(identifiers, kind)
        if (byType ~= nil and tostring(byType) or nil) ~= listed then
            problems[#problems + 1] = ('GetPlayerIdentifierByType(%s)=%s, Liste=%s'):format(kind, show(byType), show(listed))
        end
    end
    local numTokens = safe(GetNumPlayerTokens, src)
    if numTokens ~= nil and tonumber(numTokens) ~= #tokens then
        problems[#problems + 1] = ('GetNumPlayerTokens=%s, Liste=%d'):format(tostring(numTokens), #tokens)
    end
    for index = 1, #tokens do
        local single = safe(GetPlayerToken, src, index - 1)
        if single ~= nil and tostring(single) ~= tostring(tokens[index]) then
            problems[#problems + 1] = ('GetPlayerToken(%d) weicht von der Liste ab'):format(index - 1)
        end
    end
    return problems
end

-- Eine flache Momentaufnahme: key -> Wert (alles Strings), dazu die Reihenfolge der Listen.
local function snapshot(src)
    local name = safe(GetPlayerName, src)
    if name == nil then return nil end
    local values, order = {}, {}
    local identifiers = safe(GetPlayerIdentifiers, src) or {}
    local tokens = safe(GetPlayerTokens, src) or {}
    addEntries('identifier:', identifiers, values, order)
    addEntries('token:', tokens, values, order)
    values['name'] = tostring(name)
    local guid = safe(GetPlayerGuid, src)
    if guid ~= nil then values['guid'] = tostring(guid) end
    local endpoint = safe(GetPlayerEndpoint, src)
    if endpoint ~= nil then
        endpoint = tostring(endpoint)
        local ip, port = endpoint:match('^(.*):(%d+)$')
        values['endpoint.ip'] = ip or endpoint
        if port then values['endpoint.port'] = port end
    end
    local problems = consistencyProblems(src, identifiers, tokens)
    values['api.consistency'] = table.concat(problems, '; ')
    return {
        values = values,
        order = table.concat(order, ','),
        problems = problems,
        identifierCount = #identifiers,
        tokenCount = #tokens,
    }
end

local function diff(oldValues, newValues)
    local changes = {}
    for key, value in pairs(newValues) do
        local before = oldValues[key]
        if before == nil then
            changes[#changes + 1] = { kind = 'added', key = key, after = value }
        elseif before ~= value then
            changes[#changes + 1] = { kind = 'changed', key = key, before = before, after = value }
        end
    end
    for key, value in pairs(oldValues) do
        if newValues[key] == nil then
            changes[#changes + 1] = { kind = 'removed', key = key, before = value }
        end
    end
    table.sort(changes, function(a, b)
        if a.key ~= b.key then return a.key < b.key end
        return a.kind < b.kind
    end)
    return changes
end

local function printChanges(side, src, name, stage, ageMs, changes)
    print(('^1[identifier_watch]^7 identifier changed (%s) src=%s name=%s stage=%s nach %ds -- %d Aenderung(en)'):format(
        side, tostring(src), tostring(name), stage, math.floor((ageMs or 0) / 1000), #changes))
    for _, change in ipairs(changes) do
        if change.kind == 'changed' then
            print(('  ^1changed^7 %-22s %s  ->  %s'):format(change.key, show(change.before), show(change.after)))
        elseif change.kind == 'added' then
            print(('  ^3added^7   %-22s %s'):format(change.key, show(change.after)))
        else
            print(('  ^3removed^7 %-22s %s'):format(change.key, show(change.before)))
        end
    end
end

local function logChanges(side, src, name, stage, ageMs, changes)
    appendLog({
        ts = os.date('%Y-%m-%d %H:%M:%S'),
        gameTimerMs = GetGameTimer(),
        event = 'identifier_changed',
        side = side,
        stage = stage,
        src = tostring(src),
        name = name,
        ageMs = ageMs,
        changes = changes,
    })
end

local function orderChanged(old, new)
    return old ~= nil and new ~= nil and old ~= new
end

local function reportOrder(side, src, name, stage, ageMs, oldOrder, newOrder)
    print(('^1[identifier_watch]^7 identifier changed (%s) src=%s name=%s stage=%s nach %ds -- Reihenfolge der Listen'):format(
        side, tostring(src), tostring(name), stage, math.floor((ageMs or 0) / 1000)))
    print(('  vorher: %s'):format(oldOrder))
    print(('  jetzt:  %s'):format(newOrder))
    appendLog({
        ts = os.date('%Y-%m-%d %H:%M:%S'),
        event = 'identifier_order_changed',
        side = side,
        stage = stage,
        src = tostring(src),
        name = name,
        before = oldOrder,
        after = newOrder,
    })
end

local function printBaseline(src, name, snap)
    print(('^2[identifier_watch]^7 baseline src=%s name=%s: %d Identifier, %d Tokens, Abfrage alle %dms'):format(
        tostring(src), tostring(name), snap.identifierCount, snap.tokenCount, POLL_MS))
    for _, problem in ipairs(snap.problems) do
        print(('  ^3!! API-Widerspruch:^7 %s'):format(problem))
    end
    appendLog({
        ts = os.date('%Y-%m-%d %H:%M:%S'),
        event = 'baseline',
        src = tostring(src),
        name = name,
        values = snap.values,
    })
end

-- Nur die Werte, die ueber Connect -> Join hinweg gleich sein muessen. Name, GUID und Endpoint-Port
-- duerfen in dieser Phase noch nachgetragen werden und sind deshalb kein Vergleichsgegenstand.
local function connectionRelevant(values)
    local out = {}
    for key, value in pairs(values) do
        if key:match('^identifier:') or key:match('^token:') or key == 'endpoint.ip' then
            out[key] = value
        end
    end
    return out
end

local function compareConnecting(stage, src, name)
    local before = connectSnapshots[name]
    if not before then return end
    local now = snapshot(src)
    if not now then return end
    local changes = diff(connectionRelevant(before.values), connectionRelevant(now.values))
    if #changes > 0 then
        printChanges('server', src, name, stage, 0, changes)
        logChanges('server', src, name, stage, 0, changes)
    end
end

AddEventHandler('playerConnecting', function(name)
    local src = source
    local snap = snapshot(src)
    if snap then connectSnapshots[name] = snap end
    CreateThread(function()
        Wait(2000)
        compareConnecting('connecting+2s', src, name)
    end)
end)

AddEventHandler('playerJoining', function()
    local src = source
    local name = safe(GetPlayerName, src)
    if name then
        compareConnecting('joining', src, name)
        connectSnapshots[name] = nil
    end
end)

AddEventHandler('playerDropped', function(reason)
    local src = source
    local state = watch[src]
    if state and state.changes > 0 then
        print(('^3[identifier_watch]^7 src=%s name=%s getrennt (%s): %d Aenderung(en) in %ds Session'):format(
            tostring(src), tostring(state.name), tostring(reason), state.changes,
            math.floor((GetGameTimer() - state.since) / 1000)))
    end
    watch[src] = nil
    clientRate[src] = nil
end)

local function pollPlayer(src)
    local snap = snapshot(src)
    if not snap then return end
    local state = watch[src]
    if not state then
        watch[src] = {
            name = snap.values['name'],
            baseline = snap,
            last = snap,
            since = GetGameTimer(),
            changes = 0,
        }
        printBaseline(src, snap.values['name'], snap)
        return
    end
    local ageMs = GetGameTimer() - state.since
    local changes = diff(state.last.values, snap.values)
    if #changes > 0 then
        state.changes = state.changes + #changes
        printChanges('server', src, snap.values['name'], 'running', ageMs, changes)
        logChanges('server', src, snap.values['name'], 'running', ageMs, changes)
    elseif orderChanged(state.last.order, snap.order) then
        state.changes = state.changes + 1
        reportOrder('server', src, snap.values['name'], 'running', ageMs, state.last.order, snap.order)
    end
    state.last = snap
    state.name = snap.values['name']
end

CreateThread(function()
    while true do
        Wait(POLL_MS)
        for _, idString in ipairs(GetPlayers()) do
            local src = tonumber(idString)
            if src then
                local ok, err = pcall(pollPlayer, src)
                if not ok then
                    print(('^1[identifier_watch]^7 Fehler beim Pruefen von src=%s: %s'):format(tostring(src), tostring(err)))
                end
            end
        end
    end
end)

-- Client-Teil: Aenderungen an Dingen, die nur der Client lesen kann. Der Server fuehrt sie mit den
-- eigenen zusammen, damit alles an einer Stelle steht. Eingabe wird als untrusted behandelt (Test-
-- Resource, aber ein Client kann beliebige Events schicken), begrenzt und gekuerzt.
local function clientString(value, maxLength)
    if type(value) ~= 'string' then return nil end
    return value:sub(1, maxLength or 160)
end

local function rateAllowed(src)
    local now = GetGameTimer()
    local entry = clientRate[src]
    if not entry or now - entry.at >= 10000 or now < entry.at then
        entry = { at = now, count = 0 }
        clientRate[src] = entry
    end
    entry.count = entry.count + 1
    return entry.count <= 30
end

RegisterNetEvent('identifier_watch:clientChange', function(stage, ageMs, changes)
    local src = source
    if not rateAllowed(src) then return end
    if type(changes) ~= 'table' or #changes == 0 or #changes > 40 then return end
    local clean = {}
    for _, change in ipairs(changes) do
        if type(change) == 'table' then
            local kind = clientString(change.kind, 16)
            local key = clientString(change.key, 64)
            if key and (kind == 'changed' or kind == 'added' or kind == 'removed') then
                clean[#clean + 1] = {
                    kind = kind,
                    key = key,
                    before = clientString(change.before),
                    after = clientString(change.after),
                }
            end
        end
    end
    if #clean == 0 then return end
    local name = safe(GetPlayerName, src) or '?'
    local age = tonumber(ageMs) or 0
    local state = watch[src]
    if state then state.changes = state.changes + #clean end
    printChanges('client', src, name, clientString(stage, 24) or 'running', age, clean)
    logChanges('client', src, name, clientString(stage, 24) or 'running', age, clean)
end)

RegisterNetEvent('identifier_watch:clientBaseline', function(values)
    local src = source
    if not rateAllowed(src) then return end
    if type(values) ~= 'table' then return end
    local keys, clean = {}, {}
    for key, value in pairs(values) do
        local cleanKey, cleanValue = clientString(key, 64), clientString(value)
        if cleanKey and cleanValue and #keys < 60 then
            keys[#keys + 1] = cleanKey
            clean[cleanKey] = cleanValue
        end
    end
    table.sort(keys)
    local name = safe(GetPlayerName, src) or '?'
    print(('^2[identifier_watch]^7 client-baseline src=%s name=%s: %d Werte'):format(tostring(src), name, #keys))
    for _, key in ipairs(keys) do
        print(('  %-22s %s'):format(key, show(clean[key])))
    end
    appendLog({
        ts = os.date('%Y-%m-%d %H:%M:%S'),
        event = 'client_baseline',
        src = tostring(src),
        name = name,
        values = clean,
    })
end)

RegisterCommand('identifier_watch', function(source)
    if source ~= 0 then return end
    local any = false
    for src, state in pairs(watch) do
        any = true
        print(('^3[identifier_watch]^7 src=%s name=%s seit %ds, %d Aenderung(en)'):format(
            tostring(src), tostring(state.name),
            math.floor((GetGameTimer() - state.since) / 1000), state.changes))
        local keys = {}
        for key in pairs(state.last.values) do keys[#keys + 1] = key end
        table.sort(keys)
        for _, key in ipairs(keys) do
            print(('  %-22s %s'):format(key, show(state.last.values[key])))
        end
    end
    if not any then print('^3[identifier_watch]^7 kein Spieler wird beobachtet') end
end, true)

print(('^2[identifier_watch]^7 gestartet, Abfrage alle %dms, Log: %s'):format(POLL_MS, LOG_FILE))
