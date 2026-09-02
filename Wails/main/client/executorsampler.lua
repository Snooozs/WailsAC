
    threadRuntime.create(function()
        local modifiersApplied = false
        -- Two constant weapon hashes. They were resolved on every pass of this loop, which is a
        -- native call per hash per tick for a value that cannot change for the lifetime of the
        -- client. Resolve them once here and re-resolve only while a lookup actually failed.
        local rammed = 0
        local runOver = 0
        while true do
            waitForGameplayDetection('executorSampler', Trusted.math.random(1900, 2100))
            local active = trustedSessionState.legacyDetectionPolicy.NoCarKill == true
            if rammed == 0 then rammed = native('GetHashKey', 0, 'WEAPON_RAMMED_BY_CAR') end
            if runOver == 0 then runOver = native('GetHashKey', 0, 'WEAPON_RUN_OVER_BY_CAR') end
            if active then
                if rammed ~= 0 then setWeaponDamageModifier(rammed, 0.0) end
                if runOver ~= 0 then setWeaponDamageModifier(runOver, 0.0) end
                modifiersApplied = true
            elseif modifiersApplied then
                if rammed ~= 0 then setWeaponDamageModifier(rammed, 1.0) end
                if runOver ~= 0 then setWeaponDamageModifier(runOver, 1.0) end
                modifiersApplied = false
            end
            commitGameplayDetection('executorSampler', true)
            -- The long disabled-policy sleep happens only after a completed ticket. The next loop
            -- always crosses the trusted wait/fence before reading policy or touching gameplay.
            if not active then Trusted.Citizen.Wait(9000) end
        end
    end, 'executorSampler')
