-- Kick-Gegenstueck zur Mikrofon-Probe. Der Client kann sich nicht selbst kicken,
-- DropPlayer ist serverseitig -- deshalb meldet die NUI ihr Urteil hierher.
--
-- Wichtig fuer die Bewertung des Tests: dieses Urteil ist reine Client-Aussage und
-- serverseitig nicht nachpruefbar. Wer den Event einfach nicht sendet, wird nicht
-- gekickt. Als Nudge fuer ehrliche Spieler taugt es, als Zwang nicht.

local KICK_REASON = 'Mikrofonzugriff abgelehnt'

RegisterNetEvent('mic_probe:verdict', function(verdict)
    local src = source
    print(('[micprobe] player %s meldet verdict=%s'):format(src, tostring(verdict)))

    -- Nur die ausdrueckliche Ablehnung kickt. 'nodevice'/'busy'/'unavailable' sind
    -- Unvermoegen, nicht Verweigerung.
    if verdict == 'denied' then
        DropPlayer(src, KICK_REASON)
    end
end)
