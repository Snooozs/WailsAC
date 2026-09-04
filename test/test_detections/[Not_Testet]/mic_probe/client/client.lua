-- NUI-Mikrofon-Probe. Beantwortet genau eine Frage: liefert FiveMs CEF ueberhaupt
-- einen getUserMedia-Audiotrack, und laesst sich daraus ein Pegel lesen.
-- Alles Interessante passiert in web/ui.html; Lua ist nur Kommando + F8-Ausgabe.

local probing = true -- die NUI startet von selbst, der Toggle muss davon ausgehen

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

-- Urteil der NUI. Nur 'denied' (ausdrueckliche Ablehnung) fuehrt zum Kick;
-- 'nodevice'/'busy'/'unavailable' sind Unvermoegen und werden nur geloggt.
RegisterNUICallback('verdict', function(data, cb)
    local verdict = data and data.verdict or 'unavailable'
    log(('verdict=%s'):format(verdict))
    if verdict == 'denied' then
        TriggerServerEvent('mic_probe:verdict', verdict)
    end
    cb('ok')
end)

-- Desktop-Audio-Test (Spiel-SFX + Mumble in einem Stream). Loest einen eigenen
-- Dialog mit "Capture your desktop sound" aus. Kein Kick-Pfad.
RegisterCommand('micdisplay', function()
    SendNUIMessage({ action = 'display' })
    log('getDisplayMedia angefordert -- im Dialog "Capture your desktop sound" ankreuzen')
end, false)

-- Fragt nur den Permission-Stand ab und loest dabei KEINEN Allow-Dialog aus.
RegisterCommand('micperm', function()
    SendNUIMessage({ action = 'perm' })
end, false)

CreateThread(function()
    Wait(500)
    log('probe laeuft automatisch beim Laden -- /micprobe wiederholt, /micperm zeigt den Permission-Stand')
end)
