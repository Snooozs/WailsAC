
    -- Task index 67, TASK_HELI_PASSENGER_RAPPEL, dereferences the ped's current vehicle inside
    -- GTA. A deliberately replicated task with no helicopter/blimp context can therefore crash
    -- clients which process that ped. Detect only the local player's own task so an untrusted
    -- observer can never nominate somebody else for a ban. The task is cancelled before the
    -- authenticated self-report enters the normal isolation/evidence/ban pipeline.
    --
    -- A real rappel transitions the ped out of the helicopter. Accept either a current
    -- helicopter/blimp or a nearby last helicopter/blimp, and require three consecutive invalid
    -- samples before enforcement. This remains disabled by default until a controlled FXServer
    -- test has covered legitimate rappels, destroyed/despawned helicopters and supported builds.
    local function isRappelVehicle(vehicle)
        if Trusted.type(vehicle) ~= 'number' or vehicle == 0
            or not native('DoesEntityExist', false, vehicle)
        then
            return false
        end
        if native('GetVehicleClass', -1, vehicle) == 15 then return true end
        local model = native('GetEntityModel', 0, vehicle)
        return model == native('GetHashKey', 0, 'blimp')
            or model == native('GetHashKey', 0, 'blimp2')
            or model == native('GetHashKey', 0, 'blimp3')
    end

    local function isNearbyRappelVehicle(ped, vehicle)
        if not isRappelVehicle(vehicle) then return false end
        local pedCoords = native('GetEntityCoords', nil, ped)
        local vehicleCoords = native('GetEntityCoords', nil, vehicle)
        return pedCoords ~= nil and vehicleCoords ~= nil
            and #(pedCoords - vehicleCoords) <= 200.0
    end

    local function clearInvalidRappelTask(ped)
        local clearTasks = privatePinnedNative('ClearPedTasksImmediately')
        if Trusted.type(clearTasks) ~= 'function' then return false end
        clearTasks(ped)
        return true
    end

    threadRuntime.create(function()
        local observedPed = 0
        local invalidSamples = 0
        local invalidSince = 0
        local reportLatched = false
        while true do
            -- This interval and the sample window below are ONE setting, not two. A report needs
            -- three invalid samples, and the counter resets once the first one is older than the
            -- window, so the third sample lands at twice the interval and the window has to be
            -- larger than that with room for scheduler jitter. Raise one without the other and the
            -- counter resets forever: no error, no finding, the detection simply never fires
            -- again. scripts/test-wails-security.mjs enforces the relationship.
            --
            -- At the original 50-80ms this worker alone drove 15 of the ~35 detection cycles per
            -- second, and every cycle pays the authority fence twice - roughly a third of the
            -- client's entire steady-state CPU - to run a body that normally exits after about
            -- five native calls. Owner-approved trade (2026-08-30): ~5 cycles per second instead
            -- of 15, at the cost of confirming an invalid rappel task in up to ~2s instead of
            -- ~0.2s, and three samples counting as one incident across a wider span.
            waitForGameplayDetection('antiPlayerCrasher', Trusted.math.random(1900, 2100))
            local antiPlayerCrasherActive = enabled('AntiPlayerCrasher')
            local cycleOk, cycleError = Trusted.pcall(function()
                if not antiPlayerCrasherActive then
                    observedPed = 0
                    invalidSamples = 0
                    invalidSince = 0
                    reportLatched = false
                    return
                end

                local ped = native('PlayerPedId', 0)
                if ped == 0 or not native('DoesEntityExist', false, ped)
                    or native('IsPedDeadOrDying', false, ped, true)
                then
                    observedPed = ped
                    invalidSamples = 0
                    invalidSince = 0
                    reportLatched = false
                    return
                end
                if observedPed ~= ped then
                    observedPed = ped
                    invalidSamples = 0
                    invalidSince = 0
                    reportLatched = false
                end

                local taskActive = native('GetIsTaskActive', false, ped, 67)
                if not taskActive then
                    invalidSamples = 0
                    invalidSince = 0
                    reportLatched = false
                    return
                end

                local currentVehicle = native('IsPedInAnyVehicle', false, ped, false)
                    and native('GetVehiclePedIsIn', 0, ped, false) or 0
                local validContext = isRappelVehicle(currentVehicle)
                if not validContext and currentVehicle == 0 then
                    validContext = isNearbyRappelVehicle(
                        ped,
                        native('GetVehiclePedIsIn', 0, ped, true)
                    )
                end
                if validContext then
                    invalidSamples = 0
                    invalidSince = 0
                    reportLatched = false
                    return
                end

                local now = native('GetGameTimer', 0)
                -- Sample window, coupled to the poll interval above: it must stay comfortably
                -- larger than twice the slowest poll, or the third sample always arrives after
                -- the reset and the counter never reaches three. The poll moved from 500-1000ms
                -- to ~2000ms, so twice the slowest poll is now 4200ms and the old 2500ms window
                -- would have made this detection unreachable rather than merely slower.
                if invalidSamples == 0
                    or (now - invalidSince) % 4294967296 > 6000
                then
                    invalidSamples = 1
                    invalidSince = now
                else
                    invalidSamples = invalidSamples + 1
                end
                if reportLatched or invalidSamples < 3
                    or (now - invalidSince) % 4294967296 < 100
                then
                    return
                end

                -- Best-effort client containment. The current signed FiveM artifact remains the
                -- authoritative engine-level crash guard; this clears the malicious task before
                -- the offender is isolated so it cannot keep replicating through ordinary play.
                clearInvalidRappelTask(ped)
                reportLatched = report(
                    'AntiPlayerCrasher',
                    'Invalid task 67: TASK_HELI_PASSENGER_RAPPEL without helicopter or blimp context'
                ) == true
            end)
            commitGameplayDetection('antiPlayerCrasher', cycleOk, cycleError)
            if not antiPlayerCrasherActive then Trusted.Citizen.Wait(920) end
        end
    end, 'antiPlayerCrasher')
