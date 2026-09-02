
    threadRuntime.create(function()
        while true do
            -- One rawget against a marker that, once an executor has set it, stays set. Nothing
            -- here is rate-sensitive, so this polls at the same two-second cadence as the rest of
            -- the periodic workers rather than holding its own faster slot.
            waitForGameplayDetection('vanity', 2000)
            local citizenTable = originalTableIdentities.Citizen
            if Trusted.type(citizenTable) == 'table'
                and Trusted.rawget(citizenTable, 'Bongs') ~= nil
            then
                trustedBanPlayer('AntiVanity', 'Legacy Citizen.Bongs executor marker was present')
            end
            commitGameplayDetection('vanity', true)
        end
    end, 'vanity')
