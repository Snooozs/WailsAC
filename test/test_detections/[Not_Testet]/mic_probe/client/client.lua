-- NUI-Mikrofon-Probe. Beantwortet genau eine Frage: liefert FiveMs CEF ueberhaupt
-- einen getUserMedia-Audiotrack, und laesst sich daraus ein Pegel lesen.
-- Alles Interessante passiert in web/ui.html; Lua ist nur Kommando + F8-Ausgabe.

local probing = false

local function log(line)
    print(('[micprobe] %s'):format(tostring(line)))
end

RegisterNUICallback('report', function(data, cb)
    log(data and data.line or '<leer>')
    cb('ok')
end)

RegisterCommand('micprobe', function()
    probing = not probing
    SendNUIMessage({ action = probing and 'start' or 'stop' })
    log(probing and 'start angefordert' or 'stop angefordert')
end, false)

CreateThread(function()
    Wait(500)
    log('bereit -- /micprobe zum Umschalten')
end)
