-- Frozen copy of the per-player part of the transport watch loop of Wails/stuff/server/server.lua as of
-- ad192743, before it skipped players whose handshake and readiness are done. scripts/test-transport-watch.mjs
-- runs it next to the shipped loop body.
            for src in pairs(sessionTokens) do
                if GetPlayerName(src) == nil then
                    sessionTokens[src] = nil
                    transportWatch[src] = nil
                    ingress():wailsTransportDestroySession(src)
                else
                    local state = transportWatch[src]
                    if not state then
                        state = newTransportWatchState(src)
                        transportWatch[src] = state
                    end

                    if not state.banning and not state.ready and not state.spawned then
                        markSpawnedIfMoved(src, state, now)
                    end

                    local liveness = crossChannelLiveness[src]
                    if not state.banning and not WailsSessionSecurityPrivate.reassertBootstrapIsolation(src, state, now) then
                        state.banning = true
                        DropPlayer(src, '[WailsAC]\nClient protection isolation could not be reasserted. Please reconnect.')
                    end

                    if not state.banning
                        and not state.ready
                        and WailsSessionSecurityPrivate.timerReached(now, state.initDeadline)
                    then
                        state.banning = true
                        logPlayerDev(src, 'transport bootstrap never completed; disconnecting')
                        WailsSessionSecurityPrivate.emitSupportNotice(
                            'Bootstrap timeout',
                            ('A client did not finish the secure handshake within %ds of spawning and was disconnected (reached: %s). No ban was issued.'):format(
                                math.floor(TRANSPORT_INIT_TIMEOUT_MS / 1000),
                                WailsSessionSecurityPrivate.supportStageSummary(state)
                            )
                        )
                        DropPlayer(src, '[WailsAC]\nHeartbeat could not start (2).\nPlease reconnect.')
                    end

                    if not state.banning
                        and (not liveness or not liveness.clientReadyConfirmed)
                        and WailsSessionSecurityPrivate.timerReached(now, state.heartbeatDeadline)
                    then
                        state.banning = true
                        logPlayerDev(src, 'client readiness never confirmed; disconnecting')
                        WailsSessionSecurityPrivate.emitSupportNotice(
                            'Readiness timeout',
                            ('A client did not confirm readiness within %ds and was disconnected (reached: %s). No ban was issued.'):format(
                                math.floor(HEARTBEAT_FIRST_MISS_GRACE_MS / 1000),
                                WailsSessionSecurityPrivate.supportStageSummary(state)
                            )
                        )
                        DropPlayer(src, '[WailsAC]\nClient protection did not become ready.\nPlease reconnect.')
                    end
                end
            end
