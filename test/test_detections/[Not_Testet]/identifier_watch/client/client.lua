-- identifier_watch (Client): liest alle ein bis zwei Sekunden, was der Client ueber sich selbst
-- wissen kann, und meldet jede Aenderung an den Server-Teil (server/server.lua), der sie ausgibt.
-- Reine Beobachtung, kein Urteil, kein Ban-Pfad, keine Anbindung an Wails/.
--
-- Gelesen wird: Name, Server-ID, Player-Index, GUID, Netzwerk-Hash, Server-Endpoint, eine eigene
-- KVP-Geraete-ID (wird einmal angelegt; ein Cleaner/Spoofer, der KVP loescht, faellt hier auf) und
-- der Browser-Fingerabdruck aus nui/script.js. Was sich zwischen zwei Messungen aendert, steht in F8
-- und in der Server-Konsole.
--
-- Befehle (F8):
--   idwatch        gibt den aktuellen Stand und die Baseline aus
--   idwatch_fake   fuegt fuer ca. 2 Sekunden eine kuenstliche Aenderung ein -- beweist die Kette
--   idwatch_reset  setzt die Baseline auf den aktuellen Stand

local INTERVAL_MS = 1000
local NUI_WAIT_MS = 8000
local KVP_KEY = 'identifier_watch:device'

-- Aendert sich beim Neuladen der NUI-Seite von selbst; das ist kein Identifier, sondern ein Hinweis.
local NOT_IDENTIFIERS = { ['nui.pageLoadId'] = true }

local NUI_SILENT_MS = 10000

local nui = {}
local lastFingerprintAt = nil
local baseline, last, baselineAt = nil, nil, 0
local fakeUntil = 0
local baselineHasNui = false

local function show(value)
    if value == nil then return '-' end
    if value == '' then return '(leer)' end
    return tostring(value)
end

local function randomId()
    math.randomseed(GetGameTimer() + (tonumber(GetNetworkTime()) or 0))
    local parts = {}
    for index = 1, 4 do parts[index] = ('%08x'):format(math.random(0, 0x7fffffff)) end
    return table.concat(parts)
end

local function ensureKvp()
    local existing = GetResourceKvpString(KVP_KEY)
    if existing == nil or existing == '' then
        SetResourceKvp(KVP_KEY, randomId())
    end
end

RegisterNUICallback('fp', function(data, cb)
    if type(data) == 'table' then
        local out = {}
        for key, value in pairs(data) do
            local valueType = type(value)
            if type(key) == 'string' and #key <= 32
                and (valueType == 'string' or valueType == 'number' or valueType == 'boolean')
            then
                out['nui.' .. key] = tostring(value):sub(1, 160)
            end
        end
        nui = out
        lastFingerprintAt = GetGameTimer()
    end
    cb('ok')
end)

local function sample()
    local values = {}
    local playerId = PlayerId()
    values['player.index'] = tostring(playerId)
    values['player.serverId'] = tostring(GetPlayerServerId(playerId))
    values['player.name'] = tostring(GetPlayerName(playerId))

    local guidOk, guid = pcall(GetPlayerGuid, playerId)
    if guidOk and guid ~= nil then values['player.guid'] = tostring(guid) end

    local hashOk, networkHash = pcall(NetworkHashFromPlayerHandle, playerId)
    if hashOk and networkHash ~= nil then values['player.networkHash'] = tostring(networkHash) end

    local endpointOk, endpoint = pcall(GetCurrentServerEndpoint)
    if endpointOk and endpoint ~= nil then values['server.endpoint'] = tostring(endpoint) end

    values['kvp.deviceId'] = tostring(GetResourceKvpString(KVP_KEY))

    for key, value in pairs(nui) do values[key] = value end

    -- Schweigt die NUI, ist "es hat sich nichts geaendert" nicht von "die NUI ist tot" zu
    -- unterscheiden. Deshalb ist die Lebendigkeit selbst ein Messwert.
    if lastFingerprintAt ~= nil then
        values['nui.alive'] = (GetGameTimer() - lastFingerprintAt) <= NUI_SILENT_MS and 'yes' or 'NO'
    end

    if GetGameTimer() < fakeUntil then
        values['player.name'] = values['player.name'] .. ' (idwatch_fake)'
        values['kvp.deviceId'] = 'idwatch_fake'
    end
    return values
end

local function diff(oldValues, newValues)
    local changes = {}
    for key, value in pairs(newValues) do
        local before = oldValues[key]
        if not NOT_IDENTIFIERS[key] then
            if before == nil then
                changes[#changes + 1] = { kind = 'added', key = key, after = value }
            elseif before ~= value then
                changes[#changes + 1] = { kind = 'changed', key = key, before = before, after = value }
            end
        end
    end
    for key, value in pairs(oldValues) do
        if newValues[key] == nil and not NOT_IDENTIFIERS[key] then
            changes[#changes + 1] = { kind = 'removed', key = key, before = value }
        end
    end
    table.sort(changes, function(a, b)
        if a.key ~= b.key then return a.key < b.key end
        return a.kind < b.kind
    end)
    return changes
end

local function hasNui(values)
    for key in pairs(values) do
        if key:sub(1, 4) == 'nui.' and key ~= 'nui.pageLoadId' and key ~= 'nui.alive' then return true end
    end
    return false
end

local function printChanges(changes, ageMs)
    print(('^1[identifier_watch]^7 identifier changed (client) nach %ds -- %d Aenderung(en)'):format(
        math.floor(ageMs / 1000), #changes))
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

local function sortedKeys(values)
    local keys = {}
    for key in pairs(values) do keys[#keys + 1] = key end
    table.sort(keys)
    return keys
end

local function printValues(title, values)
    print(('^3[identifier_watch]^7 %s'):format(title))
    for _, key in ipairs(sortedKeys(values)) do
        print(('  %-22s %s'):format(key, show(values[key])))
    end
end

local function setBaseline(values)
    baseline, last, baselineAt = values, values, GetGameTimer()
    baselineHasNui = hasNui(values)
    printValues('Client-Baseline', values)
    TriggerServerEvent('identifier_watch:clientBaseline', values)
end

RegisterCommand('idwatch', function()
    if not last then
        print('^3[identifier_watch]^7 noch keine Baseline')
        return
    end
    local fingerprintAge = lastFingerprintAt and math.floor((GetGameTimer() - lastFingerprintAt) / 1000) or nil
    printValues(('aktueller Stand (Baseline vor %ds, letzter NUI-Fingerabdruck vor %s)'):format(
        math.floor((GetGameTimer() - baselineAt) / 1000),
        fingerprintAge and (fingerprintAge .. 's') or 'nie'), sample())
end, false)

RegisterCommand('idwatch_fake', function()
    fakeUntil = GetGameTimer() + 2000
    print('^3[identifier_watch]^7 kuenstliche Aenderung fuer ca. 2 Sekunden -- Name und KVP muessen als geaendert erscheinen')
end, false)

RegisterCommand('idwatch_reset', function()
    setBaseline(sample())
end, false)

CreateThread(function()
    while not NetworkIsSessionStarted() do Wait(250) end
    ensureKvp()

    -- Auf den ersten Fingerabdruck der NUI warten, sonst waere jedes nui.*-Feld spaeter "added".
    local waited = 0
    while not hasNui(nui) and waited < NUI_WAIT_MS do
        Wait(250)
        waited = waited + 250
    end
    if not hasNui(nui) then
        print('^3[identifier_watch]^7 NUI-Fingerabdruck fehlt nach 8s; Baseline ohne ihn, er wird beim ersten Eintreffen nachgetragen')
    end
    setBaseline(sample())

    while true do
        Wait(INTERVAL_MS)
        local now = sample()

        -- Der Fingerabdruck kam nach der Baseline: einmal nachtragen, keine Aenderung.
        if not baselineHasNui and hasNui(now) then
            for key, value in pairs(now) do
                if key:sub(1, 4) == 'nui.' then
                    baseline[key] = value
                    last[key] = value
                end
            end
            baselineHasNui = true
            print('^3[identifier_watch]^7 NUI-Fingerabdruck eingetroffen und der Baseline hinzugefuegt')
        end

        if last['nui.pageLoadId'] ~= nil and now['nui.pageLoadId'] ~= nil
            and last['nui.pageLoadId'] ~= now['nui.pageLoadId']
        then
            print('^3[identifier_watch]^7 NUI-Seite wurde neu geladen (pageLoadId anders) -- nur ein Hinweis')
        end

        local changes = diff(last, now)
        if #changes > 0 then
            local ageMs = GetGameTimer() - baselineAt
            printChanges(changes, ageMs)
            TriggerServerEvent('identifier_watch:clientChange', 'running', ageMs, changes)
        end
        last = now
    end
end)
