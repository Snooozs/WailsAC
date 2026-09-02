end)()




----------------------------------------------------------------
------------------Anti Trigger Client Event----------------------
----------------------------------------------------------------

-- Ported from the WaveShield source (owner-supplied, 2026-08-29): honeypot net events.
--
-- These names belong to known cheat menus and executors. No legitimate resource ever triggers
-- them, so registering them as net events and banning on the first invocation needs no policy
-- decision, no inventory and no signature - which is exactly why this half of their model carries
-- no false-positive risk, unlike a route check that has to decide whether a real event was
-- legitimate.
--
-- The full WaveShield model additionally renames every protected event and validates a signature;
-- that part replaces our installed-event route policy and is deliberately NOT in this block.
--
-- No config gate, matching both WaveShield's own unconditional loop and this codebase's rule that
-- anticheat self-protection is never customer policy - `AntiTriggerClientEvent` is already on the
-- non-configurable protection list, so a Panel switch for it would be a contradiction.
;(function()
    local honeypotEvents = {
        'HCheat:TempDisableDetection',
        'adminmenu:allowall',
        'antilynx8:crashuser',
        'antilynxr4:crashuser',
        'antilynxr4:crashuser1',
        'shilling=yet5',
        'shilling=yet7',
    }

    for index = 1, #honeypotEvents do
        local eventName = honeypotEvents[index]
        Trusted.pcall(function()
            privatePinnedNative('RegisterNetEvent')(eventName)
            internalAddEventHandler(eventName, function()
                trustedBanPlayer(
                    'AntiTriggerClientEvent',
                    'Triggered a known cheat-menu event: ' .. eventName
                )
            end)
        end)
    end
end)()
