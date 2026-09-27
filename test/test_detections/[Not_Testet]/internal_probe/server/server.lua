-- Sammelt die Fensterauswertungen aller Clients in internal_probe.log (eine JSON-Zeile
-- pro Probe-Fenster), damit saubere Sessions und Menue-Sessions spaeter nebeneinander
-- ausgewertet werden koennen. Kein Kick, kein Ban -- reine Ablage.

local LOG_PATH = GetResourcePath(GetCurrentResourceName()) .. '/internal_probe.log'
local MAX_LINE = 4000

RegisterNetEvent('internal_probe:window', function(record)
    local src = source
    if type(record) ~= 'string' or #record > MAX_LINE then return end

    local line = ('{"t":"%s","src":%d,"name":%s,"w":%s}'):format(
        os.date('!%Y-%m-%dT%H:%M:%SZ'), src, json.encode(GetPlayerName(src) or '?'), record)

    local ok, err = pcall(function()
        local f = assert(io.open(LOG_PATH, 'a'))
        f:write(line, '\n')
        f:close()
    end)
    if not ok then print(('[iprobe] log schreiben fehlgeschlagen: %s'):format(tostring(err))) end

    if record:find('"hitNew":%[%"') or record:find('"wouldBan":true') then
        print(('[iprobe] player %d %s: %s'):format(src, GetPlayerName(src) or '?', record))
    end
end)
