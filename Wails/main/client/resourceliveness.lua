
    local function playerCanMoveNormally(ped)
        return native('IsPedFalling', false, ped)
            or native('IsPedRagdoll', false, ped)
            or native('IsPedClimbing', false, ped)
            or native('IsPedJumping', false, ped)
            or native('IsPedSwimming', false, ped)
            or native('IsPedSwimmingUnderWater', false, ped)
            or native('IsPedInParachuteFreeFall', false, ped)
            or native('IsPedGettingIntoAVehicle', false, ped)
    end

    local resourceCount = native('GetNumResources', 0)
    for index = 0, resourceCount - 1 do
        local resourceName = native('GetResourceByFindIndex', nil, index)
        if resourceName then
            suite.states.knownResources[resourceName] = true
            if Trusted.string.find(Trusted.string.lower(resourceName), 'vmenu', 1, true) then
                for textureIndex = 1, #suite.vmenuTextures do
                    local _, textureStateIntact = textureBaselineAuthority(
                        'allow', suite.states, suite.vmenuTextures[textureIndex], textureBaselineMutation
                    )
                    if textureStateIntact ~= true and reportTamper then
                        reportTamper('wails-private-state-leak', 'texture-baseline-vmenu-bootstrap')
                    end
                end
            end
        end
    end

    for i = 1, #suite.menuTextures do
        local texture = suite.menuTextures[i]
        native('SetStreamedTextureDictAsNoLongerNeeded', nil, texture)
        local textureAllowed, textureStateIntact = textureBaselineAuthority(
            'contains', suite.states, texture
        )
        if textureStateIntact ~= true and reportTamper then
            reportTamper('wails-private-state-leak', 'texture-baseline-bootstrap-read')
        end
        if textureAllowed or native('HasStreamedTextureDictLoaded', false, texture) then
            local _, allowStateIntact = textureBaselineAuthority(
                'allow', suite.states, texture, textureBaselineMutation
            )
            if allowStateIntact ~= true and reportTamper then
                reportTamper('wails-private-state-leak', 'texture-baseline-bootstrap-write')
            end
        end
    end
    -- No scheduler callback can run during the synchronous bootstrap above. Close its only
    -- non-coroutine mutation path before registering later resource callbacks; from here on every
    -- texture-baseline write must execute under internalAddEventHandler's private Wails lease.
    local textureBootstrapSealed = textureBaselineAuthority(
        'seal-bootstrap', suite.states, nil, textureBaselineMutation
    )
    if textureBootstrapSealed ~= true and reportTamper then
        reportTamper('wails-private-state-leak', 'texture-baseline-bootstrap-seal')
    end

    internalAddEventHandler('onClientResourceStart', function(resourceName)
        if Trusted.type(resourceName) ~= 'string' then return end
        resetStrike('resource-heartbeat:' .. resourceName)
        trustedSessionState.resourceHeartbeats[resourceName] = nil
        local now = native('GetGameTimer', 0)
        local graceRemaining = (trustedSessionState.resourceCatalogGraceUntil - now) % 4294967296
        local catalogGrace = graceRemaining > 0 and graceRemaining < 2147483648
        if enabled('AntiResourceInjection') and trustedSessionState.resourceCatalogReady
            and not catalogGrace and trustedSessionState.expectedResources[resourceName] ~= true
            and not hasGrant('resource')
        then
            confirm(
                'AntiResourceInjection', 'resource-start', 2, 10000,
                'Repeated unexpected client resource start: ' .. resourceName, 'resource'
            )
        end
        suite.states.knownResources[resourceName] = true
        if Trusted.string.find(Trusted.string.lower(resourceName), 'vmenu', 1, true) then
            for textureIndex = 1, #suite.vmenuTextures do
                local _, textureStateIntact = textureBaselineAuthority(
                    'allow', suite.states, suite.vmenuTextures[textureIndex], textureBaselineMutation
                )
                if textureStateIntact ~= true and reportTamper then
                    reportTamper('wails-private-state-leak', 'texture-baseline-vmenu-start')
                end
            end
        end
    end)

    internalAddEventHandler('onClientResourceStop', function(resourceName)
        if Trusted.type(resourceName) ~= 'string' then return end
        trustedSessionState.resourceHeartbeats[resourceName] = nil
        if resourceName == native('GetCurrentResourceName', 'Wails') then
            local state = suite.states
            if state.pickupSuppressionApplied and Trusted.type(state.pickupHashes) == 'table' then
                local playerId = native('PlayerId', -1)
                if playerId >= 0 then
                    for index = 1, #state.pickupHashes do
                        togglePickupForPlayer(playerId, state.pickupHashes[index], true)
                    end
                end
                state.pickupSuppressionApplied = false
            end
            return
        end
        local now = native('GetGameTimer', 0)
        local graceRemaining = (trustedSessionState.resourceCatalogGraceUntil - now) % 4294967296
        local catalogGrace = graceRemaining > 0 and graceRemaining < 2147483648
        if enabled('AntiResourceStop') and trustedSessionState.resourceCatalogReady
            and not catalogGrace and trustedSessionState.expectedResources[resourceName] == true
            and not hasGrant('resource')
        then
            confirm(
                'AntiResourceStop', 'resource-stop:' .. resourceName, 2, 15000,
                'Repeated client resource stop: ' .. resourceName, 'resource'
            )
        end
    end)

    threadRuntime.create(function()
        local nextScanAt = 0
        -- The per-resource WailsIsAlive call crosses the Lua state boundary and is by far the most
        -- expensive thing in this scan; on a framework server almost every resource is
        -- instrumented, so checking all of them in one pass produced a visible client stall every
        -- scan. The cheap GetResourceState check - the primary "resource stopped" detection - still
        -- runs for every resource on every scan and keeps its original latency. Only the secondary
        -- liveness probe rotates, one third of the instrumented resources per scan.
        --
        -- HEARTBEAT_ROTATION and the confirm window below are one setting: a resource is probed
        -- every HEARTBEAT_ROTATION scans, so two strikes are up to that many scan intervals apart
        -- and the confirm window has to outlast them or the detection silently never fires. The
        -- security suite enforces the relationship.
        local HEARTBEAT_ROTATION = 3
        local heartbeatPhase = 0
        while true do
            waitForGameplayDetection('resourceLiveness', 1000)
            local now = native('GetGameTimer', 0)
            local graceRemaining = 0
            local untilNextScan = (nextScanAt - now) % 4294967296
            if nextScanAt ~= 0 and untilNextScan > 0 and untilNextScan < 2147483648
                or not trustedSessionState.resourceCatalogReady
            then
                goto continueResourceScan
            end
            nextScanAt = (now + Trusted.math.random(8500, 11500)) % 4294967296
            graceRemaining = (trustedSessionState.resourceCatalogGraceUntil - now) % 4294967296
            if graceRemaining > 0 and graceRemaining < 2147483648 then goto continueResourceScan end

            if enabled('AntiResourceInjection') then
                local count = native('GetNumResources', 0)
                -- Both natives resolved once for the scan rather than once per resource; a server
                -- runs dozens, and each native() call re-looks-up and type-checks before its pcall.
                local resourceByIndexFn = privatePinnedNative('GetResourceByFindIndex')
                local resourceStateFn = privatePinnedNative('GetResourceState')
                for index = 0, count - 1 do
                    local candidateOk, candidateValue = Trusted.pcall(resourceByIndexFn, index)
                    local candidate = candidateOk and candidateValue or nil
                    local stateOk, stateValue = false, nil
                    if candidate and candidate ~= '_cfx_internal' then
                        stateOk, stateValue = Trusted.pcall(resourceStateFn, candidate)
                    end
                    if candidate and candidate ~= '_cfx_internal'
                        and (stateOk and stateValue or 'missing') == 'started'
                        and trustedSessionState.expectedResources[candidate] ~= true
                    then
                        report('AntiResourceInjection', 'Unexpected client resource is running: ' .. candidate)
                        break
                    end
                end
            end

            if enabled('AntiResourceStop') then
                local checked = 0
                -- Counted over instrumented resources only, so the rotation stays balanced no
                -- matter how many uninstrumented ones sit between them.
                local instrumented = 0
                heartbeatPhase = (heartbeatPhase + 1) % HEARTBEAT_ROTATION
                -- Both natives resolved once for the scan, exactly as the AntiResourceInjection
                -- block above already does and for the same reason: native() re-looks-up the name
                -- in protectedDynamicFunctions, type-checks it and pcalls it on every call, and
                -- this loop runs twice per expected resource. A framework server has hundreds, so
                -- that was several hundred dispatcher round trips per scan. The repo's own
                -- bench:shapes puts a hoisted reference against a per-iteration call at 3.6x, and
                -- more than that under the VM.
                --
                -- Resolved per scan rather than once for the thread: the loop yields through
                -- waitForGameplayDetection every five resources, and the slot watchdog is what
                -- owns a swapped native across a yield, not this loop.
                local resourceStateFn = privatePinnedNative('GetResourceState')
                local resourceMetadataFn = privatePinnedNative('GetResourceMetadata')
                for resourceName in Trusted.pairs(trustedSessionState.expectedResources) do
                    if resourceName ~= '_cfx_internal' then
                        local stateOk, stateValue = Trusted.pcall(resourceStateFn, resourceName)
                        local state = stateOk and stateValue or 'missing'
                        if state ~= 'started' then
                            confirm(
                                'AntiResourceStop', 'resource-stop:' .. resourceName, 2, 15000,
                                'Expected client resource stopped: ' .. resourceName, 'resource'
                            )
                            break
                        end
                        local metadataOk, metadataValue = Trusted.pcall(
                            resourceMetadataFn, resourceName, 'wails_shared_integration', 0
                        )
                        local isInstrumented = (metadataOk and metadataValue or nil) == '6'
                        if isInstrumented then instrumented = instrumented + 1 end
                        if isInstrumented and instrumented % HEARTBEAT_ROTATION == heartbeatPhase then
                            local callOk, alive, heartbeat = Trusted.pcall(function()
                                return nativeSnapshot.exports[resourceName]:WailsIsAlive()
                            end)
                            if callOk and Trusted.type(alive) == 'table' then
                                heartbeat = alive.heartbeat or alive[2]
                                alive = alive.alive ~= nil and alive.alive or alive[1]
                            end
                            local heartbeatFresh = callOk and alive == true
                                and Trusted.type(heartbeat) == 'number'
                                and heartbeat == heartbeat
                                and heartbeat >= 0 and heartbeat <= 4294967295
                                and heartbeat == Trusted.math.floor(heartbeat)
                                and (now - heartbeat) % 4294967296 <= 5000
                            local heartbeatState = trustedSessionState.resourceHeartbeats[resourceName]
                            if Trusted.type(heartbeatState) ~= 'table' then
                                heartbeatState = { armed = false, last = nil }
                                trustedSessionState.resourceHeartbeats[resourceName] = heartbeatState
                            end
                            if heartbeatFresh then
                                -- Compatibility is proven only after the installed runtime has
                                -- advanced its heartbeat between two independent scans. A resource
                                -- which keeps its own clientloader may expose no compatible liveness
                                -- worker at all; that must not be mistaken for a stopped resource.
                                if heartbeatState.last ~= nil and heartbeatState.last ~= heartbeat then
                                    heartbeatState.armed = true
                                end
                                heartbeatState.last = heartbeat
                                resetStrike('resource-heartbeat:' .. resourceName)
                            elseif heartbeatState.armed then
                                confirm(
                                    -- Widened with HEARTBEAT_ROTATION: a resource is probed every
                                    -- third scan, so two strikes sit up to three scan intervals
                                    -- apart and a 15s window would never see both.
                                    'AntiResourceStop', 'resource-heartbeat:' .. resourceName, 2, 45000,
                                    'Installed client resource heartbeat stopped: ' .. resourceName, 'resource'
                                )
                                break
                            else
                                resetStrike('resource-heartbeat:' .. resourceName)
                            end
                        end
                        checked = checked + 1
                        if checked % 5 == 0 then
                            -- The scan yields to avoid a long client frame, but every resume must
                            -- cross the same worker/fence ticket before the next resource sample.
                            waitForGameplayDetection('resourceLiveness', 10, true)
                        end
                    end
                end
            end
            ::continueResourceScan::
            commitGameplayDetection('resourceLiveness', true)
        end
    end, 'resourceLiveness')
