
    do
        local FC = {
            pollMinMs = 800, pollMaxMs = 1200, maxGapMs = 1800, samples = 3, windowMs = 6000,
            disabledWaitMs = 2000, resourceGraceMs = 2000, scriptCamSettleMs = 2000,
            inputMin = 0.5, camStepMin = 3.0, pedStepMax = 1.2, alignMin = 0.8, lookInputMax = 0.05,
            footMinDist = 2.0, vehicleMinDist = 15.0, footScriptCamDist = 25.0, vehicleScriptCamDist = 50.0,
            instrumentationCacheMs = 10000,
            prev = nil, lastScriptCamAt = nil, instrumentationCheckedAt = nil, uninstrumented = true,
        }

        local NR, guarded = {}, Trusted.pcall
        function FC.resolveNatives()
            local names = {
                'GetGameTimer', 'PlayerPedId', 'GetFinalRenderedCamCoord', 'GetFinalRenderedCamRot', 'GetEntityCoords',
                'GetRenderingCam', 'IsPedInAnyVehicle', 'GetDisabledControlNormal', 'GetFollowPedCamViewMode',
                'IsFirstPersonAimCamActive', 'GetPedBoneCoords', 'IsEntityOnScreen',
            }
            for index = 1, #names do
                NR[names[index]] = privatePinnedNative(names[index])
            end
        end

        function FC.elapsed(now, since)
            return since ~= nil and (now - since) % 4294967296 or 4294967296
        end

        function FC.clear()
            resetStrike('freecam-input')
            resetStrike('freecam-look-away')
        end

        function FC.uninstrumentedClientCode(now)
            if FC.elapsed(now, FC.instrumentationCheckedAt) < FC.instrumentationCacheMs then
                return FC.uninstrumented
            end
            FC.instrumentationCheckedAt = now
            local found = false
            local count = native('GetNumResources', 0)
            for index = 0, count - 1 do
                local name = native('GetResourceByFindIndex', nil, index)
                if Trusted.type(name) == 'string' and name ~= 'Wails' and name ~= 'monitor'
                    and native('GetResourceState', 'missing', name) == 'started'
                    and native('GetResourceMetadata', nil, name, 'wails_shared_integration', 0) ~= '6'
                    and (native('GetNumResourceMetadata', 1, name, 'client_script') > 0
                        or native('GetNumResourceMetadata', 1, name, 'shared_script') > 0)
                then
                    found = true
                    break
                end
            end
            FC.uninstrumented = found
            return found
        end
        Trusted.UninstrumentedClientCode = FC.uninstrumentedClientCode

        function FC.skipped(now, ped, scriptCam, renderingCam, settling)
            return settling
                or FC.elapsed(now, trustedSessionState.installedCameraActionAt) < FC.resourceGraceMs
                or native('IsPedDeadOrDying', true, ped, true) or native('IsEntityDead', true, ped)
                or native('NetworkIsInSpectatorMode', true) or native('IsPlayerSwitchInProgress', true)
                or native('IsCutscenePlaying', true)
                or Trusted.foreignNuiFocusExcuses()
                or native('IsScreenFadedOut', true) or native('IsScreenFadingOut', true)
                or native('IsScreenFadingIn', true)
                or native('IsCinematicCamRendering', true) or native('IsCinematicIdleCamRendering', true)
                or native('IsGameplayHintActive', true)
                or scriptCam and (trustedSessionState.installedCameras[renderingCam] ~= nil
                    or Trusted.IsWhitelistedFreeCamera(renderingCam)
                    or native('IsCamInterpolating', true, renderingCam))
        end

        function FC.sample() LPH_ATTRIBUTES(PRESET(FAST))
            local ok, now = guarded(NR.GetGameTimer)
            if not ok then now = 0 end
            local ped
            ok, ped = guarded(NR.PlayerPedId)
            if not ok then ped = 0 end
            local cam
            ok, cam = guarded(NR.GetFinalRenderedCamCoord)
            if not ok then cam = nil end
            local rot
            ok, rot = guarded(NR.GetFinalRenderedCamRot, 2)
            if not ok then rot = nil end
            local pos = nil
            if ped ~= 0 then
                ok, pos = guarded(NR.GetEntityCoords, ped)
                if not ok or not pos then pos = nil end
            end
            local renderingCam
            ok, renderingCam = guarded(NR.GetRenderingCam)
            if not ok then renderingCam = -1 end
            local scriptCam = renderingCam ~= -1
            local prev = FC.prev
            FC.prev = nil
            if not cam or not rot or not pos then return FC.clear() end
            FC.prev = { at = now, ped = ped, cam = cam, pos = pos }
            local contiguous = prev ~= nil and prev.ped == ped and (now - prev.at) % 4294967296 <= FC.maxGapMs
            if not contiguous then FC.clear() end
            local lastScriptCamAt = FC.lastScriptCamAt
            local settling = not scriptCam
                and (lastScriptCamAt ~= nil and (now - lastScriptCamAt) % 4294967296 or 4294967296) < FC.scriptCamSettleMs
            if scriptCam then FC.lastScriptCamAt = now end
            if scriptCam and FC.skipped(now, ped, scriptCam, renderingCam, settling) then
                return FC.clear()
            end

            local inVehicleRead
            ok, inVehicleRead = guarded(NR.IsPedInAnyVehicle, ped, false)
            if not ok then inVehicleRead = true end
            local inVehicle = inVehicleRead == true
            local attributionComplete = scriptCam and not FC.uninstrumentedClientCode(now)
            local yaw = rot.z * Trusted.math.pi / 180.0
            local pitch = rot.x * Trusted.math.pi / 180.0

            local inputHit, inputDetail = false, nil
            if contiguous then
                local ud, lr
                ok, ud = guarded(NR.GetDisabledControlNormal, 0, 31)
                if not ok then ud = 0.0 end
                ok, lr = guarded(NR.GetDisabledControlNormal, 0, 30)
                if not ok then lr = 0.0 end
                local ex, ey, expected, dx, dy, camStep, pedStep
                if Trusted.math.max(Trusted.math.abs(ud), Trusted.math.abs(lr)) >= FC.inputMin then
                    ex = -Trusted.math.sin(yaw) * -ud + Trusted.math.cos(yaw) * lr
                    ey = Trusted.math.cos(yaw) * -ud + Trusted.math.sin(yaw) * lr
                    expected = Trusted.math.sqrt(ex * ex + ey * ey)
                    dx, dy = cam.x - prev.cam.x, cam.y - prev.cam.y
                    camStep = Trusted.math.sqrt(dx * dx + dy * dy)
                    local px, py, pz = pos.x - prev.pos.x, pos.y - prev.pos.y, pos.z - prev.pos.z
                    pedStep = Trusted.math.sqrt(px * px + py * py + pz * pz)
                end
                if expected ~= nil
                    and expected > 0.01 and camStep >= FC.camStepMin and pedStep < FC.pedStepMax
                    and (dx * ex + dy * ey) / (camStep * expected) >= FC.alignMin
                then
                    if scriptCam then
                        local cx, cy, cz = cam.x - pos.x, cam.y - pos.y, cam.z - pos.z
                        inputHit = attributionComplete or Trusted.math.sqrt(cx * cx + cy * cy + cz * cz)
                            > (inVehicle and FC.vehicleScriptCamDist or FC.footScriptCamDist)
                    else
                        inputHit = Trusted.math.abs(native('GetDisabledControlNormal', 1.0, 0, 1)) < FC.lookInputMax
                            and Trusted.math.abs(native('GetDisabledControlNormal', 1.0, 0, 2)) < FC.lookInputMax
                    end
                    inputDetail = Trusted.string.format('camera %.2fm, ped %.2fm, %s', camStep, pedStep,
                        scriptCam and 'script camera' or 'gameplay camera')
                end
            end

            local lookHit, lookDetail = false, nil
            if not scriptCam or attributionComplete then
                local target, entity, minDist = nil, ped, FC.footMinDist
                if inVehicle then
                    local vehicle = native('GetVehiclePedIsIn', 0, ped, false)
                    if vehicle ~= 0 and native('GetPedInVehicleSeat', 0, vehicle, -1) == ped
                        and (scriptCam or native('GetFollowVehicleCamViewMode', 4) ~= 4)
                    then
                        target, entity, minDist = native('GetEntityCoords', nil, vehicle), vehicle, FC.vehicleMinDist
                    end
                else
                    local watch = scriptCam
                    if not watch then
                        local viewMode
                        ok, viewMode = guarded(NR.GetFollowPedCamViewMode)
                        if not ok then viewMode = 4 end
                        if viewMode ~= 4 then
                            local aiming
                            ok, aiming = guarded(NR.IsFirstPersonAimCamActive)
                            if not ok then aiming = true end
                            watch = not aiming
                        end
                    end
                    if watch then
                        ok, target = guarded(NR.GetPedBoneCoords, ped, 31086, 0.0, 0.0, 0.0)
                        if not ok then target = nil end
                    end
                end
                if target then
                    local tx, ty, tz = target.x - cam.x, target.y - cam.y, target.z - cam.z
                    local distance = Trusted.math.sqrt(tx * tx + ty * ty + tz * tz)
                    if distance >= minDist then
                        local fx = -Trusted.math.sin(yaw) * Trusted.math.cos(pitch)
                        local fy = Trusted.math.cos(yaw) * Trusted.math.cos(pitch)
                        local fz = Trusted.math.sin(pitch)
                        local facing = (fx * tx + fy * ty + fz * tz) / distance
                        lookHit = false
                        if facing < 0.0 then
                            local onScreen
                            ok, onScreen = guarded(NR.IsEntityOnScreen, entity)
                            if not ok then onScreen = true end
                            lookHit = onScreen ~= true
                        end
                        lookDetail = Trusted.string.format('%.1fm, facing %.2f, %s', distance, facing,
                            scriptCam and 'script camera' or 'gameplay camera')
                    end
                end
            end

            if not scriptCam and (inputHit or lookHit) and FC.skipped(now, ped, scriptCam, renderingCam, settling) then
                return FC.clear()
            end
            if inputHit then
                confirm('AntiFreeCam', 'freecam-input', FC.samples, FC.windowMs,
                    'Player tried to use free cam (V147)',
                    'camera')
            else
                resetStrike('freecam-input')
            end
            if lookHit then
                confirm('AntiFreeCam', 'freecam-look-away', FC.samples, FC.windowMs,
                    'Player tried to use free cam (V148)', 'camera')
            else
                resetStrike('freecam-look-away')
            end
        end

        threadRuntime.create(function() LPH_ATTRIBUTES(PRESET(FAST))
            FC.resolveNatives()
            while true do
                local active = isDetectionEnabled('AntiFreeCam')
                waitForGameplayDetection(
                    'freeCam',
                    active and Trusted.math.random(FC.pollMinMs, FC.pollMaxMs) or FC.disabledWaitMs
                )
                local cycleOk, cycleError = true, nil
                if active then
                    local timerOk, batchStartedAt = guarded(NR.GetGameTimer)
                    if not timerOk then batchStartedAt = 0 end
                    while true do
                        local sampleScope = false
                        if Trusted.PROFILER_SCOPES then sampleScope = Trusted.profilerScopeBegin('sample:freeCam') == true end
                        cycleOk, cycleError = Trusted.pcall(FC.sample)
                        if sampleScope and Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end
                        if not cycleOk then break end
                        if not isDetectionEnabled('AntiFreeCam') then
                            break
                        end
                        local nextWaitMs = Trusted.math.random(FC.pollMinMs, FC.pollMaxMs)
                        local nowMs
                        timerOk, nowMs = guarded(NR.GetGameTimer)
                        if not timerOk then nowMs = 0 end
                        if (nowMs - batchStartedAt) % 4294967296 + nextWaitMs
                            > Trusted.GAMEPLAY_SAMPLE_BATCH_MS
                        then
                            break
                        end
                        waitForGameplayDetection('freeCam', nextWaitMs, true)
                    end
                else
                    FC.prev = nil
                end
                commitGameplayDetection('freeCam', cycleOk, cycleError)
            end
        end, 'freeCam')
    end

    do
        local IC = {
            pollMs = 500, openPollMs = 40, disabledWaitMs = 2000, maxGapMs = 800, probeCloseMarginMs = 100,
            focusMs = 1500, restMinMs = 6000, restMaxMs = 10000,
            clickSettleMs = 120, fireGraceMs = 3000, v1Hits = 2, v1WindowMs = 60000,
            lookMin = 0.02, rotMin = 0.05, lookPollMs = 200, moveSilenceMs = 1000, v3Hits = 8, v3WindowMs = 30000,
            probeMinMs = 20000, probeMaxMs = 40000, probeSetAfterMs = 80, probeJudgeAfterMs = 350,
            probeCalibrations = 2, v4Hits = 3, v4WindowMs = 300000, admitGraceMs = 30000,
            handSettleMs = 120, handHitchMs = 200, quietWaitMaxMs = 30000,
            retryMinMs = 3000, retryMaxMs = 6000, quickRetries = 3, quickRetryCount = 0,
            tabbedOut = false, hot = false, owned = false, mode = nil, openedAt = nil,
            nextOpenAt = nil, nextProbeAt = nil, prev = nil, hand = nil, quietSince = nil,
            moveSeq = 0, lastMoveAt = nil, pendingClickAt = nil, lastFireAt = nil,
            v3Calibrated = false, v4Answers = 0, probe = nil,
        }

        local NR, guarded = {}, Trusted.pcall
        function IC.resolveNatives()
            local names = {
                'GetGameTimer', 'PlayerPedId', 'GetNuiCursorPosition', 'GetGameplayCamCoord', 'GetFinalRenderedCamRot',
                'IsControlPressed', 'IsDisabledControlPressed', 'IsPedDeadOrDying', 'IsEntityDead',
                'NetworkIsInSpectatorMode', 'IsPlayerSwitchInProgress', 'IsCutscenePlaying', 'IsPauseMenuActive',
                'IsScreenFadedOut', 'IsScreenFadingOut', 'IsScreenFadingIn', 'GetRenderingCam',
            }
            for index = 1, #names do
                NR[names[index]] = privatePinnedNative(names[index])
            end
        end

        function IC.elapsed(now, since) LPH_ATTRIBUTES(PRESET(FAST))
            return since ~= nil and (now - since) % 4294967296 or 4294967296
        end

        function IC.reached(now, at)
            return at == nil or (now - at) % 4294967296 < 2147483648
        end

        function IC.angle(a, b)
            local delta = Trusted.math.abs(a - b) % 360.0
            return delta > 180.0 and 360.0 - delta or delta
        end

        function IC.now()
            local fn = privatePinnedNative('GetGameTimer')
            if Trusted.type(fn) ~= 'function' then return nil end
            local ok, value = Trusted.pcall(fn)
            return ok and Trusted.type(value) == 'number' and value or nil
        end

        function IC.notify(armed)
            if Trusted.type(webrtcBrowserCapability) == 'string' then
                sendWebrtcNuiMessage({ type = 'internal_cheat_probe', data = { armed = armed == true } })
            end
        end

        function IC.clear()
            IC.pendingClickAt = nil
            if not IC.hot then return end
            IC.hot = false
            resetStrike('internal-cheat-v1')
            resetStrike('internal-cheat-v3')
        end

        function IC.open(now, mode)
            native('SetNuiFocus', nil, true, mode == 'probe')
            native('SetNuiFocusKeepInput', nil, true)
            IC.owned, IC.mode, IC.openedAt = true, mode, now
            IC.pendingClickAt, IC.probe, IC.look = nil, nil, nil
            IC.hand, IC.quietSince = mode == 'probe' and { dirty = false } or nil, nil
            trustedSessionState.nuiFocusOwned = true
            IC.notify(true)
        end

        function IC.close(now)
            if not IC.owned then return end
            local mode = IC.mode
            IC.owned, IC.mode, IC.probe, IC.pendingClickAt, IC.hand = false, nil, nil, nil, nil
            trustedSessionState.nuiFocusOwned = false
            IC.notify(false)
            native('SetNuiFocus', nil, false, false)
            native('SetNuiFocusKeepInput', nil, false)
            if mode == 'probe' then
                IC.nextProbeAt = now + Trusted.math.random(IC.probeMinMs, IC.probeMaxMs)
            else
                IC.nextOpenAt = now + Trusted.math.random(IC.restMinMs, IC.restMaxMs)
            end
        end

        function IC.blocked(now, ped) LPH_ATTRIBUTES(PRESET(FAST))
            local admittedAt = trustedSessionState.sessionAdmittedAt
            if IC.tabbedOut
                or Trusted.type(webrtcBrowserCapability) ~= 'string'
                or admittedAt == 0 or IC.elapsed(now, admittedAt) < IC.admitGraceMs
            then
                return true
            end
            local ok, value = guarded(NR.IsPedDeadOrDying, ped, true)
            if not ok or value then return true end
            ok, value = guarded(NR.IsEntityDead, ped)
            if not ok or value then return true end
            ok, value = guarded(NR.NetworkIsInSpectatorMode)
            if not ok or value then return true end
            ok, value = guarded(NR.IsPlayerSwitchInProgress)
            if not ok or value then return true end
            ok, value = guarded(NR.IsCutscenePlaying)
            if not ok or value then return true end
            ok, value = guarded(NR.IsPauseMenuActive)
            if not ok or value then return true end
            ok, value = guarded(NR.IsScreenFadedOut)
            if not ok or value then return true end
            ok, value = guarded(NR.IsScreenFadingOut)
            if not ok or value then return true end
            ok, value = guarded(NR.IsScreenFadingIn)
            if not ok or value then return true end
            ok, value = guarded(NR.GetRenderingCam)
            return ok and value ~= -1
        end

        function IC.trackTabOut(prev, contiguous, cx, cy, cam) LPH_ATTRIBUTES(PRESET(FAST))
            if not contiguous or prev.cx == 0 or cx == 0 then return end
            local camMoved = cam.x ~= prev.cam.x or cam.y ~= prev.cam.y or cam.z ~= prev.cam.z
            if IC.tabbedOut then
                if camMoved then IC.tabbedOut = false end
            elseif (cx ~= prev.cx or cy ~= prev.cy) and not camMoved then
                IC.tabbedOut = true
            end
        end

        function IC.judgeClick(now, v1)
            local at = IC.pendingClickAt
            if at == nil then return end
            local clickAge = IC.elapsed(now, at)
            if clickAge < IC.clickSettleMs then return end
            IC.pendingClickAt = nil
            if v1 and IC.elapsed(now, IC.lastFireAt) > clickAge + IC.fireGraceMs then
                IC.hot = true
                confirm('AntiInternalCheatV1', 'internal-cheat-v1', IC.v1Hits, IC.v1WindowMs,
                    'Player tried to use internal cheat v1 (V149)')
            end
        end

        function IC.judgeLook(now, cx, cy, rot, v3) LPH_ATTRIBUTES(PRESET(FAST))
            if not v3 then IC.look = nil return end
            local base = IC.look
            if base ~= nil and IC.elapsed(now, base.at) < IC.lookPollMs then return end
            IC.look = { at = now, cx = cx, cy = cy, rot = rot, moveSeq = IC.moveSeq }
            if base == nil or IC.elapsed(now, base.at) > IC.maxGapMs + IC.lookPollMs then return end
            local lookX = native('GetDisabledControlNormal', 0.0, 0, 1)
            local lookY = native('GetDisabledControlNormal', 0.0, 0, 2)
            local realLook = Trusted.math.max(Trusted.math.abs(lookX), Trusted.math.abs(lookY)) >= IC.lookMin
            local rotated = IC.angle(rot.x, base.rot.x) + IC.angle(rot.z, base.rot.z) >= IC.rotMin
            local cursorMoved = cx ~= base.cx or cy ~= base.cy
            if not (realLook and rotated and cursorMoved) or native('IsUsingKeyboard', false, 0) ~= true then
                return
            end
            if IC.moveSeq ~= base.moveSeq then
                IC.v3Calibrated = true
                resetStrike('internal-cheat-v3')
            elseif IC.v3Calibrated and IC.elapsed(now, IC.lastMoveAt) >= IC.moveSilenceMs then
                IC.hot = true
                confirm('AntiInternalCheatV3', 'internal-cheat-v3', IC.v3Hits, IC.v3WindowMs,
                    'Player tried to use internal cheat v3 (V150)')
            end
        end

        function IC.lookActive() LPH_ATTRIBUTES(PRESET(FAST))
            local lookX = native('GetDisabledControlNormal', 0.0, 0, 1)
            local lookY = native('GetDisabledControlNormal', 0.0, 0, 2)
            return Trusted.math.max(Trusted.math.abs(lookX), Trusted.math.abs(lookY)) >= IC.lookMin
        end

        function IC.mouseQuiet(now) LPH_ATTRIBUTES(PRESET(FAST))
            if not IC.lookActive() then
                IC.quietSince = nil
                return true
            end
            local since = IC.quietSince
            if since == nil then
                IC.quietSince = now
                return false
            end
            return IC.elapsed(now, since) >= IC.quietWaitMaxMs
        end

        function IC.probeAllowed(now, ped)
            return IC.elapsed(now, IC.lastFireAt) > 1500
                and not native('IsPlayerFreeAiming', false, native('PlayerId', 0))
                and not native('IsPedShooting', false, ped)
                and not native('IsControlPressed', false, 0, 25)
                and IC.mouseQuiet(now)
        end

        function IC.watchHand(now, cx, cy) LPH_ATTRIBUTES(PRESET(FAST))
            local hand = IC.hand
            if hand == nil or hand.dirty then return end
            local last = hand.at
            hand.at = now
            if last ~= nil and IC.elapsed(now, last) > IC.handHitchMs then
                hand.dirty = true
                return
            end
            local probe = IC.probe
            if probe == nil then
                if hand.cx ~= nil and (cx ~= hand.cx or cy ~= hand.cy or IC.lookActive()) then
                    hand.dirty = true
                end
                hand.cx, hand.cy = cx, cy
                return
            end
            if IC.elapsed(now, probe.at) < IC.handSettleMs then return end
            if hand.settledX == nil then
                hand.settledX, hand.settledY = cx, cy
                return
            end
            if cx ~= hand.settledX or cy ~= hand.settledY or IC.lookActive() then hand.dirty = true end
        end

        function IC.retryProbeSoon(now)
            if IC.quickRetryCount >= IC.quickRetries then
                IC.quickRetryCount = 0
                return
            end
            IC.quickRetryCount = IC.quickRetryCount + 1
            IC.nextProbeAt = now + Trusted.math.random(IC.retryMinMs, IC.retryMaxMs)
        end

        function IC.runProbe(now, age, cx, cy, v4)
            local probe = IC.probe
            if probe == nil then
                if age < IC.probeSetAfterMs then return end
                local tx = 0.4 + Trusted.math.random() * 0.2
                local ty = 0.4 + Trusted.math.random() * 0.2
                probe = {
                    seq = IC.moveSeq, cx = cx, cy = cy, at = now,
                    axisX = native('GetControlNormal', 0.0, 0, 239),
                    axisY = native('GetControlNormal', 0.0, 0, 240),
                }
                IC.probe = probe
                native('SetCursorLocation', nil, tx, ty)
                return
            end
            if IC.elapsed(now, probe.at) < IC.probeJudgeAfterMs then return end
            local taken = (cx ~= probe.cx or cy ~= probe.cy)
                and (native('GetControlNormal', 0.0, 0, 239) ~= probe.axisX
                    or native('GetControlNormal', 0.0, 0, 240) ~= probe.axisY)
            local handTouched = IC.hand ~= nil and IC.hand.dirty
            local inconclusive = false
            if taken then
                if IC.moveSeq ~= probe.seq then
                    IC.v4Answers = IC.v4Answers + 1
                    resetStrike('internal-cheat-v4')
                    IC.quickRetryCount = 0
                elseif handTouched then
                    inconclusive = true
                elseif IC.v4Answers >= IC.probeCalibrations and v4 then
                    IC.quickRetryCount = 0
                    confirm('AntiInternalCheatV4', 'internal-cheat-v4', IC.v4Hits, IC.v4WindowMs,
                        'Player tried to use internal cheat v4 (V151)')
                end
            end
            IC.close(now)
            if inconclusive then IC.retryProbeSoon(now) end
        end

        function IC.sample() LPH_ATTRIBUTES(PRESET(FAST))
            local ok, now = guarded(NR.GetGameTimer)
            if not ok then now = 0 end
            local ped
            ok, ped = guarded(NR.PlayerPedId)
            if not ok then ped = 0 end
            local cx, cy
            local cursorOk, cursorX, cursorY = guarded(NR.GetNuiCursorPosition)
            if cursorOk and Trusted.type(cursorX) == 'number' and Trusted.type(cursorY) == 'number' then
                cx, cy = cursorX, cursorY
            end
            local cam
            ok, cam = guarded(NR.GetGameplayCamCoord)
            if not ok then cam = nil end
            local prev = IC.prev
            IC.prev = nil
            if cx == nil or not cam or ped == 0 then
                IC.close(now)
                return IC.clear()
            end
            IC.prev = { at = now, ped = ped, cx = cx, cy = cy, cam = cam }
            local contiguous = prev ~= nil and prev.ped == ped and (now - prev.at) % 4294967296 <= IC.maxGapMs
            if not contiguous then IC.clear() end
            IC.trackTabOut(prev, contiguous, cx, cy, cam)
            local pressed
            ok, pressed = guarded(NR.IsControlPressed, 0, 24)
            if not (ok and pressed) then ok, pressed = guarded(NR.IsDisabledControlPressed, 0, 24) end
            if ok and pressed then IC.lastFireAt = now end

            if IC.nextOpenAt == nil then
                IC.nextOpenAt = now + Trusted.math.random(IC.restMinMs, IC.restMaxMs)
                IC.nextProbeAt = now + Trusted.math.random(IC.probeMinMs, IC.probeMaxMs)
            end
            local nextProbeAt, nextOpenAt = IC.nextProbeAt, IC.nextOpenAt
            local probeDue = nextProbeAt == nil or (now - nextProbeAt) % 4294967296 < 2147483648
            local openDue = nextOpenAt == nil or (now - nextOpenAt) % 4294967296 < 2147483648
            if not IC.owned and not IC.hot and not probeDue and not openDue then return end
            local v1 = enabled('AntiInternalCheatV1')
            local v3 = enabled('AntiInternalCheatV3')
            local v4 = enabled('AntiInternalCheatV4')
            if not IC.owned and not IC.hot
                and not (v4 and probeDue)
                and not ((v1 or v3) and openDue)
            then
                return
            end
            local rot
            ok, rot = guarded(NR.GetFinalRenderedCamRot, 2)
            if not ok or not rot then
                IC.prev = nil
                IC.close(now)
                return IC.clear()
            end
            local blocked = IC.blocked(now, ped)
            if IC.owned then
                local age = IC.elapsed(now, IC.openedAt)
                local probing = IC.mode == 'probe'
                if blocked or not contiguous then
                    IC.close(now)
                    IC.clear()
                elseif age >= (probing and IC.probeSetAfterMs + IC.probeJudgeAfterMs + IC.probeCloseMarginMs or IC.focusMs)
                    or probing and not v4 or not probing and not (v1 or v3)
                then
                    IC.close(now)
                elseif probing then
                    IC.watchHand(now, cx, cy)
                    IC.runProbe(now, age, cx, cy, v4)
                else
                    IC.judgeClick(now, v1)
                    IC.judgeLook(now, cx, cy, rot, v3)
                end
                return
            end
            if blocked or not contiguous or native('IsNuiFocused', true) then
                IC.clear()
                return
            end
            if v4 and IC.reached(now, IC.nextProbeAt) and IC.probeAllowed(now, ped) then
                IC.open(now, 'probe')
            elseif (v1 or v3) and IC.reached(now, IC.nextOpenAt) then
                IC.open(now, 'input')
            end
        end

        function IC.authorized(data)
            return Trusted.type(data) == 'table' and Trusted.type(webrtcBrowserCapability) == 'string'
                and data.browserCapability == webrtcBrowserCapability
        end

        internalRegisterNUICallback('internal_cheat_mousedown', function(data, cb)
            local accepted = IC.authorized(data)
            if Trusted.type(cb) == 'function' then Trusted.pcall(cb, { success = accepted }) end
            if accepted and IC.owned and IC.mode == 'input' and IC.pendingClickAt == nil then
                IC.pendingClickAt = IC.now()
            end
        end)

        internalRegisterNUICallback('internal_cheat_mousemove', function(data, cb)
            local accepted = IC.authorized(data)
            if Trusted.type(cb) == 'function' then Trusted.pcall(cb, { success = accepted }) end
            if accepted and IC.owned then
                IC.moveSeq = IC.moveSeq + 1
                IC.lastMoveAt = IC.now()
            end
        end)

        internalAddEventHandler('onClientResourceStop', function(stoppedResource)
            if stoppedResource ~= native('GetCurrentResourceName', nil) or not IC.owned then return end
            IC.close(IC.now() or 0)
        end)

        threadRuntime.create(function() LPH_ATTRIBUTES(PRESET(FAST))
            IC.resolveNatives()
            while true do
                local active = isDetectionEnabled('AntiInternalCheatV1')
                    or isDetectionEnabled('AntiInternalCheatV3')
                    or isDetectionEnabled('AntiInternalCheatV4')
                waitForGameplayDetection(
                    'internalCheat',
                    not active and IC.disabledWaitMs or IC.owned and IC.openPollMs or IC.pollMs
                )
                local cycleOk, cycleError = true, nil
                if active then
                    local timerOk, batchStartedAt = guarded(NR.GetGameTimer)
                    if not timerOk then batchStartedAt = 0 end
                    while true do
                        local sampleScope = false
                        if Trusted.PROFILER_SCOPES then sampleScope = Trusted.profilerScopeBegin('sample:internalCheat') == true end
                        cycleOk, cycleError = Trusted.pcall(IC.sample)
                        if sampleScope and Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end
                        if not cycleOk then break end
                        if not (isDetectionEnabled('AntiInternalCheatV1')
                            or isDetectionEnabled('AntiInternalCheatV3')
                            or isDetectionEnabled('AntiInternalCheatV4'))
                        then
                            break
                        end
                        local nextWaitMs = IC.owned and IC.openPollMs or IC.pollMs
                        local nowMs
                        timerOk, nowMs = guarded(NR.GetGameTimer)
                        if not timerOk then nowMs = 0 end
                        if (nowMs - batchStartedAt) % 4294967296 + nextWaitMs
                            > Trusted.GAMEPLAY_SAMPLE_BATCH_MS
                        then
                            break
                        end
                        waitForGameplayDetection('internalCheat', nextWaitMs, true)
                    end
                else
                    IC.close(native('GetGameTimer', 0))
                    IC.prev = nil
                end
                if not cycleOk then IC.close(native('GetGameTimer', 0)) end
                commitGameplayDetection('internalCheat', cycleOk, cycleError)
            end
        end, 'internalCheat')
    end

    threadRuntime.create(function()
        local luaMenuWhitelistCache = { policy = nil, set = {} }
        while true do
            waitForGameplayDetection(
                'luaMenu',
                trustedSessionState.sessionAdmittedAt == 0 and 1000 or Trusted.math.random(8500, 11500)
            )
            local cycleOk, cycleError = true, nil
            if trustedSessionState.sessionAdmittedAt ~= 0 and enabled('AntiLuaMenu') then
                cycleOk, cycleError = Trusted.pcall(function() LPH_ATTRIBUTES(PRESET(FAST))
                    local policy = trustedSessionState.legacyDetectionPolicy
                    if luaMenuWhitelistCache.policy ~= policy then
                        local set = {}
                        for _, allowed in Trusted.ipairs(policy.LuaMenuWhitelist or {}) do
                            set[Trusted.string.lower(allowed)] = true
                        end
                        luaMenuWhitelistCache = { policy = policy, set = set }
                    end
                    local whitelistSet = luaMenuWhitelistCache.set
                    for i = 1, #suite.menuTextures do
                        local texture = suite.menuTextures[i]
                        local textureAllowed, textureStateIntact = textureBaselineAuthority(
                            'contains', suite.states, texture
                        )
                        if textureStateIntact ~= true and reportTamper then
                            reportTamper('wails-private-state-leak', 'texture-baseline-read')
                        end
                        if whitelistSet[texture] then
                            textureAllowed = true
                        end
                        if not textureAllowed
                            and native('HasStreamedTextureDictLoaded', false, texture)
                            and not Trusted.installedStateHeld('menu-texture', nil, nil, texture)
                        then
                            confirm(
                                'AntiLuaMenu', 'menu-texture:' .. texture, 2, 25000,
                                'Player tried to use lua menu (V152): ' .. texture
                            )
                            break
                        end
                    end
                end)
            end
            commitGameplayDetection('luaMenu', cycleOk, cycleError)
        end
    end, 'luaMenu')
end)()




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
                    'Player tried to trigger client event (V153)'
                )
            end)
        end)
    end
end)()












threadRuntime.create(function()
    local state = {
        ped = 0,
        safeCoords = nil,
        universalWarns = 0,
        universalWindowAt = 0,
        lastCoords = nil,
        lastCoordsAt = nil,
        settleUntil = 0,
        armed = false,
        ragdollSince = nil,
        externalRagdoll = false,
    }

    local PN = {}
    do
        local names = {
            'CanPedRagdoll',
            'DoesEntityExist',
            'GetEntityCollisionDisabled',
            'GetEntityCoords',
            'GetEntityHeading',
            'GetEntityHeightAboveGround',
            'GetEntityMatrix',
            'GetEntitySpeed',
            'GetEntityVelocity',
            'GetFinalRenderedCamCoord',
            'GetFinalRenderedCamRot',
            'GetFollowPedCamViewMode',
            'GetGamePool',
            'GetGameTimer',
            'GetPedParachuteState',
            'HasCollisionLoadedAroundEntity',
            'IsAimCamActive',
            'IsCutscenePlaying',
            'IsEntityAttached',
            'IsEntityInAir',
            'IsEntityInWater',
            'IsEntityPositionFrozen',
            'IsFirstPersonAimCamActive',
            'IsPedClimbing',
            'IsPedDeadOrDying',
            'IsPedFalling',
            'IsPedGettingUp',
            'IsPedInAnyVehicle',
            'IsPedInParachuteFreeFall',
            'IsPedJumping',
            'IsPedOnFoot',
            'IsPedRagdoll',
            'IsPedReloading',
            'IsPedRunning',
            'IsPedRunningRagdollTask',
            'IsPedShooting',
            'IsPedSprinting',
            'IsPedSwimming',
            'IsPedVaulting',
            'IsPedWalking',
            'IsPlayerClimbing',
            'IsPlayerFreeAiming',
            'IsPlayerSwitchInProgress',
            'IsPlayerTargettingAnything',
            'IsScreenFadedOut',
            'PlayerId',
            'PlayerPedId',
        }
        for index = 1, #names do
            PN[names[index]] = privatePinnedNative(names[index])
        end
    end

    local SETTLE_MS = 8000
    local EXTERNAL_PED_RADIUS = 2.5
    local EXTERNAL_VEHICLE_RADIUS = 8.0
    local EXTERNAL_MOVING_VEHICLE_RADIUS = 25.0
    local EXTERNAL_MOVING_VEHICLE_SPEED = 5.0
    local EXTERNAL_RAGDOLL_MAX_MS = 20000

    local function externalBodyNear(ped, coords, previous)
        local function distance(at)
            local nearest = #(at - coords)
            if previous then nearest = Trusted.math.min(nearest, #(at - previous)) end
            return nearest
        end
        for _, other in Trusted.ipairs(PN.GetGamePool('CPed') or {}) do
            if other ~= ped and distance(PN.GetEntityCoords(other)) <= EXTERNAL_PED_RADIUS then
                return true
            end
        end
        for _, vehicle in Trusted.ipairs(PN.GetGamePool('CVehicle') or {}) do
            local gap = distance(PN.GetEntityCoords(vehicle))
            if gap <= EXTERNAL_VEHICLE_RADIUS or (gap <= EXTERNAL_MOVING_VEHICLE_RADIUS
                and PN.GetEntitySpeed(vehicle) >= EXTERNAL_MOVING_VEHICLE_SPEED)
            then
                return true
            end
        end
        return false
    end

    local function beginSettleWindow()
        state.settleUntil = PN.GetGameTimer() + SETTLE_MS
    end

    local function settling(now)
        if state.settleUntil == 0 then return false end
        local remaining = (state.settleUntil - now) % 4294967296
        if remaining > 0 and remaining < 2147483648 then return true end
        state.settleUntil = 0
        return false
    end

    local function resetCurrentNoClip(ped, preserveEvidence)
        state.ped = ped or 0
        state.ragdollSince = nil
        state.externalRagdoll = false
        state.teleportSettle = nil
        if preserveEvidence == true then return end
        state.safeCoords = nil
        state.universalWarns = 0
        state.universalWindowAt = PN.GetGameTimer()
        state.lastCoords = nil
        state.lastCoordsAt = nil
    end

    local HEADING = {
        toleranceDeg = 0.6, wideToleranceDeg = 8.0, wideMaxSpeed = 0.5, wideBand = false,
        movedDeg = 0.05, confirm = 3, hitWindowMs = 4000, combatGraceMs = 5000,
        ped = 0, rot = nil, cam = nil, hits = 0, lastHitAt = 0,
    }
    local GROUND = {
        confirm = 2, rayUp = 5.0, rayDown = 20.0,
        flags = 19,
        offsets = {
            { 0.0, 0.0 }, { 3.0, 0.0 }, { -3.0, 0.0 }, { 0.0, 3.0 }, { 0.0, -3.0 },
            { 2.1, 2.1 }, { -2.1, 2.1 }, { 2.1, -2.1 }, { -2.1, -2.1 },
        },
        ped = 0, hits = 0,
    }

    local function headingDelta(a, b)
        local diff = Trusted.math.abs(a - b) % 360.0
        if diff > 180.0 then diff = 360.0 - diff end
        return diff
    end

    local function sampleHeading(ped, now)
        local rot = PN.GetEntityHeading(ped) % 360.0
        local cam = PN.GetFinalRenderedCamRot(2).z % 360.0
        local lastRot, lastCam, lastPed = HEADING.rot, HEADING.cam, HEADING.ped
        HEADING.ped, HEADING.rot, HEADING.cam = ped, rot, cam
        if lastRot == nil or lastPed ~= ped then
            HEADING.hits = 0
            return
        end
        if headingDelta(rot, lastRot) <= HEADING.movedDeg or headingDelta(cam, lastCam) <= HEADING.movedDeg then
            return
        end
        if PN.IsPedWalking(ped) or PN.IsPedRunning(ped)
            or PN.IsPedSprinting(ped)
            or PN.GetFollowPedCamViewMode() == 4
            or PN.IsPlayerFreeAiming(PN.PlayerId())
            or PN.IsPlayerTargettingAnything(PN.PlayerId())
            or PN.IsAimCamActive()
            or PN.IsFirstPersonAimCamActive()
            or PN.IsPedShooting(ped)
            or PN.IsPedReloading(ped)
            or (Trusted.type(Trusted.ownShotAt) == 'number'
                and (now - Trusted.ownShotAt) % 4294967296 <= HEADING.combatGraceMs)
            or (PN.IsPedSwimming(ped) and PN.IsEntityInWater(ped))
        then
            HEADING.hits = 0
            return
        end
        local gap = headingDelta(rot, cam)
        if gap >= HEADING.toleranceDeg
            and (not HEADING.wideBand
                or gap >= HEADING.wideToleranceDeg
                or PN.GetEntitySpeed(ped) >= HEADING.wideMaxSpeed)
        then
            HEADING.hits = 0
            return
        end
        if HEADING.hits > 0 and (now - HEADING.lastHitAt) % 4294967296 > HEADING.hitWindowMs then
            HEADING.hits = 0
        end
        HEADING.hits = HEADING.hits + 1
        HEADING.lastHitAt = now
        if HEADING.hits >= HEADING.confirm then
            HEADING.hits = 0
            trustedBanPlayer('NoClip', 'Player tried to use noclip (V17)')
        end
    end

    local function groundBelow(ped) LPH_ATTRIBUTES(PRESET(FAST))
        local coords = PN.GetEntityCoords(ped)
        local startRay = privatePinnedNative('StartShapeTestRay')
        local readRay = privatePinnedNative('GetShapeTestResult')
        local pending = false
        for i = 1, #GROUND.offsets do
            local x = coords.x + GROUND.offsets[i][1]
            local y = coords.y + GROUND.offsets[i][2]
            local ray = startRay(
                x, y, coords.z + GROUND.rayUp, x, y, coords.z - GROUND.rayDown, GROUND.flags, ped, 0
            )
            local ready, hit = readRay(ray)
            if ready ~= 2 then
                pending = true
            elseif hit == true or hit == 1 then
                return true
            end
        end
        if pending then return nil end
        return false
    end

    local function sampleGround(ped) LPH_ATTRIBUTES(PRESET(FAST))
        if GROUND.ped ~= ped then
            GROUND.ped, GROUND.hits = ped, 0
        end
        if PN.IsPedRagdoll(ped) or PN.IsPedFalling(ped) or PN.IsPedSwimming(ped)
            or PN.IsPedClimbing(ped) or PN.IsEntityAttached(ped)
            or PN.IsEntityPositionFrozen(ped) or PN.IsScreenFadedOut()
            or PN.IsPedInParachuteFreeFall(ped)
            or PN.GetPedParachuteState(ped) > 0
            or not PN.HasCollisionLoadedAroundEntity(ped)
        then
            GROUND.hits = 0
            return
        end
        local ground = groundBelow(ped)
        if ground == nil then return end
        if ground then
            GROUND.hits = 0
            return
        end
        GROUND.hits = GROUND.hits + 1
        if GROUND.hits >= GROUND.confirm then
            GROUND.hits = 0
            trustedBanPlayer('NoClip', 'Player tried to use noclip (V18)')
        end
    end

    local function resetNoClipExtras()
        HEADING.ped, HEADING.rot, HEADING.cam, HEADING.hits = 0, nil, nil, 0
        GROUND.ped, GROUND.hits = 0, 0
    end

    local function sampleNoClipExtras()
        local ped = PN.PlayerPedId()
        if ped == 0 or not PN.DoesEntityExist(ped)
            or PN.IsPedDeadOrDying(ped, true)
            or PN.IsPedInAnyVehicle(ped, false)
            or PN.IsCutscenePlaying()
            or PN.IsPlayerSwitchInProgress()
        then
            resetNoClipExtras()
            return
        end
        sampleHeading(ped, PN.GetGameTimer())
        sampleGround(ped)
    end

    local function universalTeleportSettling(ped, coords, now, height)
        if Trusted.installedMovementRebase(coords, now, ped, 'variants', state.lastCoords) then
            state.teleportSettle = { at = now, coords = coords }
            state.safeCoords = nil
            state.universalWarns = 0
        end
        local settle = state.teleportSettle
        if not settle then return false end
        local dx, dy = coords.x - settle.coords.x, coords.y - settle.coords.y
        local radius = Trusted.INSTALLED_MOVEMENT_RADIUS
        if (now - settle.at) % 4294967296 >= 3000 or dx * dx + dy * dy > radius * radius
            or height < 1.5 and PN.HasCollisionLoadedAroundEntity(ped)
        then
            state.teleportSettle = nil
            return false
        end
        return true
    end

    local function variantsCheck() LPH_ATTRIBUTES(PRESET(FAST))
        local ped = PN.PlayerPedId()
        local playerId = PN.PlayerId()
        if ped == 0 or not PN.DoesEntityExist(ped)
            or PN.IsPedDeadOrDying(ped, true)
            or PN.IsPedInAnyVehicle(ped, false)
            or PN.IsCutscenePlaying()
            or PN.IsPlayerSwitchInProgress()
            or PN.IsEntityPositionFrozen(ped)
        then
            beginSettleWindow()
            resetCurrentNoClip(ped)
            return
        end
        if state.ped ~= ped then
            beginSettleWindow()
            resetCurrentNoClip(ped, true)
        end

        local height = PN.GetEntityHeightAboveGround(ped)
        local vel = PN.GetEntityVelocity(ped)
        local coords = PN.GetEntityCoords(ped)
        local now = PN.GetGameTimer()
        if (now - state.universalWindowAt) % 4294967296 >= 30000 then
            state.universalWindowAt = now
            state.universalWarns = 0
        end
        local ragdoll = PN.IsPedRagdoll(ped)
        if ragdoll then
            if state.ragdollSince == nil then
                state.ragdollSince = now
                state.externalRagdoll = externalBodyNear(ped, coords, state.lastCoords)
            end
            if state.externalRagdoll
                and (now - state.ragdollSince) % 4294967296 < EXTERNAL_RAGDOLL_MAX_MS
            then
                beginSettleWindow()
            end
        else
            state.ragdollSince = nil
            state.externalRagdoll = false
        end

        if settling(now) then
            state.safeCoords = coords
            state.lastCoords = coords
            state.lastCoordsAt = now
            state.universalWarns = 0
            return
        end

        local falling = PN.IsPedFalling(ped)
        local climbing = PN.IsPedClimbing(ped)
        if climbing
            and not PN.IsPlayerClimbing(playerId)
            and PN.GetEntityCollisionDisabled(ped)
            and not Trusted.installedStateHeld('collision-off', ped)
        then
            trustedBanPlayer('NoClip', 'Player tried to use noclip (V1)')
        end

        local _, _, _, matrixPosition = PN.GetEntityMatrix(ped)
        local camera = PN.GetFinalRenderedCamCoord()
        if matrixPosition and camera and state.safeCoords
            and #(state.safeCoords - matrixPosition) > 0.05
            and #(state.safeCoords - camera) < 0.05
            and PN.GetFollowPedCamViewMode() ~= 0
        then
            trustedBanPlayer('NoClip', 'Player tried to use noclip (V2)')
        end

        if ragdoll and falling and PN.GetEntityCollisionDisabled(ped)
            and not PN.IsPedRunningRagdollTask(ped)
            and not Trusted.installedStateHeld('collision-off', ped)
        then
            trustedBanPlayer('NoClip', 'Player tried to use noclip (V4)')
        end
        if not PN.IsEntityInWater(ped) and PN.IsPedSwimming(ped) then
            trustedBanPlayer('NoClip', 'Player tried to use noclip (V5)')
        end
        if falling and ragdoll
            and PN.IsPedRunningRagdollTask(ped)
            and not PN.CanPedRagdoll(ped)
        then
            trustedBanPlayer('NoClip', 'Player tried to use noclip (V7)')
        end
        if ragdoll and falling
            and not PN.IsPedRunningRagdollTask(ped)
            and not PN.IsPedGettingUp(ped)
        then
            trustedBanPlayer('NoClip', 'Player tried to use noclip (V8)')
        end
        if falling and not ragdoll and PN.IsPedOnFoot(ped)
            and not PN.IsPedRunningRagdollTask(ped)
            and Trusted.math.abs(vel.z) < 0.02 and Trusted.math.abs(vel.y) < 0.02
            and Trusted.math.abs(vel.x) < 0.02
        then
            trustedBanPlayer('NoClip', 'Player tried to use noclip (V9)')
        end
        if falling and not ragdoll and not PN.IsEntityInAir(ped)
            and PN.IsPedRunningRagdollTask(ped)
            and not PN.IsPedGettingUp(ped)
        then
            trustedBanPlayer('NoClip', 'Player tried to use noclip (V11)')
        end

        local universalAnomaly = height > 5 and not falling and not ragdoll
            and PN.IsPedOnFoot(ped)
            and not PN.IsEntityInWater(ped)
            and not PN.IsPedJumping(ped)
            and not PN.IsPedRunningRagdollTask(ped)
            and (PN.IsPedWalking(ped) or PN.IsPedRunning(ped))
        if universalTeleportSettling(ped, coords, now, height) then
            state.universalWarns = 0
        elseif universalAnomaly then
            state.universalWarns = state.universalWarns + 1
            if state.universalWarns >= 3 then
                state.universalWarns = 0
                if state.safeCoords and #(coords - state.safeCoords) > 10.0 then
                    trustedBanPlayer('NoClip', 'Player tried to use noclip (V13)')
                else
                    trustedBanPlayer('NoClip', 'Player tried to use noclip (V14)')
                end
            elseif state.safeCoords then
                privatePinnedNative('SetEntityCoords')(ped, state.safeCoords.x, state.safeCoords.y, state.safeCoords.z, false, false, false, false)
                Trusted.noteOwnMovementReset(state.safeCoords, now, ped)
            end
        else
            state.safeCoords = coords
        end

        local legitimate = climbing or falling or ragdoll
            or PN.IsPlayerClimbing(playerId)
            or PN.IsPedVaulting(ped) or PN.IsPedJumping(ped)
            or PN.IsPedRunningRagdollTask(ped)
            or PN.IsPedSwimming(ped) or PN.IsPedGettingUp(ped)
        local movement = state.lastCoords and #(coords - state.lastCoords) or 0
        local movedForMs = state.lastCoordsAt
            and (now - state.lastCoordsAt) % 4294967296 or 0
        state.lastCoords = coords
        state.lastCoordsAt = now
        if movedForMs > 0 and movedForMs < 10000
            and PN.IsPedOnFoot(ped)
            and PN.GetEntityCollisionDisabled(ped)
            and not legitimate
            and movement / (movedForMs / 1000.0) >= 1.0
            and not Trusted.installedStateHeld('collision-off', ped)
        then
            trustedBanPlayer('NoClip', 'Player tried to use noclip (V15 / Susano)')
        end
    end
    local slotClock = Trusted.newSlotClock(Trusted.GAMEPLAY_SLOTS.noClipV1V15)
    while true do
        waitForGameplayDetection('noClipV1V15', slotClock.cycle())
        local cycleOk, cycleError = true, nil
        local noClipActive = isDetectionEnabled('NoClip')
        if not noClipActive then
            state.armed = false
            resetCurrentNoClip(0)
            resetNoClipExtras()
        else
            if not state.armed then
                state.armed = true
                beginSettleWindow()
            end
            local variantsScope = Trusted.PROFILER_SCOPES and Trusted.profilerScopeBegin('v1v15:variants') == true
            cycleOk, cycleError = Trusted.pcall(variantsCheck, true)
            if variantsScope then Trusted.profilerScopeEnd() end
            local extrasScope = Trusted.PROFILER_SCOPES and Trusted.profilerScopeBegin('v1v15:extras') == true
            local extrasOk = Trusted.pcall(sampleNoClipExtras)
            if extrasScope then Trusted.profilerScopeEnd() end
            if not extrasOk then resetNoClipExtras() end
        end
        commitGameplayDetection('noClipV1V15', cycleOk, cycleError)
        if not noClipActive and clientFullyInitialized then Trusted.Citizen.Wait(9000) end
    end
end, 'noClipV1V15')

;(function()
    local legacyNc = {
        counters = {},
        counterTimes = {},
        lastCoords = nil,
        lastSpeed = 0,
        lastStateValid = false,
        lastSample = nil,
        suspectA = 0,
        lastSafeCoords = nil,
        lastSafeTime = 0,
        warns = 0,
        lastWarnTime = 0,
        ped = 0,
        wasInVehicle = false,
        lastSampleAt = 0,
        heightFreezeValue = nil,
        heightFreezeZ = nil,
        flightPed = 0,
        flightLast = nil,
        flightStreak = 0,
        statePed = 0,
        stateRuns = {},
    }

    local function legacyNcEnabled()
        return isDetectionEnabled('NoClip')
    end

    local legacyNcNative = function(name, fallback, ...) LPH_ATTRIBUTES(PRESET(FAST))
        local fn = protectedDynamicFunctions[name]
        if Trusted.type(fn) ~= 'function' then return fallback end
        if Trusted.PROFILER_SCOPES and Trusted.osClock then
            local timedOk, timedValue = Trusted.diagTimedCall(fn, name, ...)
            return timedOk and timedValue or fallback
        end
        local ok, value = Trusted.pcall(fn, ...)
        return ok and value or fallback
    end

    -- has to stay above 2x the slowest noClipLegacy poll or the check never fires
    local LEGACY_NC_CONFIRM_WINDOW_MS = 6000
    local FROZEN_FLIGHT_MIN_STEP = 3.0
    local FROZEN_FLIGHT_SAMPLES = 3

    local STATE_CAPS = {
        jump = { ms = 4000, samples = 4 },
        fall = { ms = 20000, samples = 10 },
        ragdoll = { ms = 15000, samples = 8 },
        climb = { ms = 20000, samples = 10 },
        vault = { ms = 8000, samples = 4 },
        getup = { ms = 8000, samples = 4 },
    }
    local STATE_RUN_MAX_GAP_MS = 4000
    local STATE_JUMP_MAX_VERTICAL = 2.0
    local STATE_RAGDOLL_MIN_SPEED = 3.0

    local function stateFlag(value) LPH_ATTRIBUTES(PRESET(FAST))
        return value == true or value == 1
    end

    local OUTFIT = {
        components = { 0, 1, 2, 3, 4, 6, 7, 8, 9, 10, 11 },
        props = { 0, 1, 2, 6, 7 },
        knockableProps = { [0] = true, [1] = true },
        everyCycles = 1, cycles = 0,
        witnessWindowMs = 4000,
        settleAfterVehicleMs = 5000,
        maxGapMs = 4000,
        maxRestores = 3,
        restoreWindowMs = 60000,
        suspendMs = 300000,
        ped = 0, model = 0, base = nil, lastAt = 0, lastInVehicleAt = nil,
        restores = {}, suspendedAt = nil,
    }

    function OUTFIT.resolve()
        OUTFIT.drawableFn = privatePinnedNative('GetPedDrawableVariation')
        OUTFIT.textureFn = privatePinnedNative('GetPedTextureVariation')
        OUTFIT.paletteFn = privatePinnedNative('GetPedPaletteVariation')
        OUTFIT.propIndexFn = privatePinnedNative('GetPedPropIndex')
        OUTFIT.propTextureFn = privatePinnedNative('GetPedPropTextureIndex')
        OUTFIT.resolved = true
    end

    function OUTFIT.read(ped) LPH_ATTRIBUTES(PRESET(FAST))
        if not OUTFIT.resolved then OUTFIT.resolve() end
        local guarded = Trusted.pcall
        local drawableFn, textureFn, paletteFn = OUTFIT.drawableFn, OUTFIT.textureFn, OUTFIT.paletteFn
        local components, props = {}, {}
        for _, slot in Trusted.ipairs(OUTFIT.components) do
            local drawableOk, drawable = guarded(drawableFn, ped, slot)
            local textureOk, texture = guarded(textureFn, ped, slot)
            local paletteOk, palette = guarded(paletteFn, ped, slot)
            if not (drawableOk and textureOk and paletteOk)
                or Trusted.type(drawable) ~= 'number' or Trusted.type(texture) ~= 'number'
                or Trusted.type(palette) ~= 'number'
            then
                return nil
            end
            components[slot] = { drawable, texture, palette }
        end
        local propIndexFn, propTextureFn = OUTFIT.propIndexFn, OUTFIT.propTextureFn
        for _, slot in Trusted.ipairs(OUTFIT.props) do
            local indexOk, index = guarded(propIndexFn, ped, slot)
            local textureOk, texture = guarded(propTextureFn, ped, slot)
            if not (indexOk and textureOk) or Trusted.type(index) ~= 'number' or Trusted.type(texture) ~= 'number' then
                return nil
            end
            props[slot] = { index, texture }
        end
        return { components = components, props = props }
    end

    function OUTFIT.diff(base, sig, helmetExempt) LPH_ATTRIBUTES(PRESET(FAST))
        local components, props = {}, {}
        for _, slot in Trusted.ipairs(OUTFIT.components) do
            local was, now = base.components[slot], sig.components[slot]
            if was[1] ~= now[1] or was[2] ~= now[2] then components[#components + 1] = slot end
        end
        for _, slot in Trusted.ipairs(OUTFIT.props) do
            local was, now = base.props[slot], sig.props[slot]
            local knockedOff = OUTFIT.knockableProps[slot] == true and now[1] < 0
            if (was[1] ~= now[1] or was[2] ~= now[2]) and not (slot == 0 and helmetExempt) and not knockedOff then
                props[#props + 1] = slot
            end
        end
        return components, props
    end

    function OUTFIT.step(now, ped, model, ctx)
        local sig = ctx.sig
        if sig == nil or ctx.skip or OUTFIT.ped ~= ped or OUTFIT.model ~= model or OUTFIT.base == nil
            or (now - OUTFIT.lastAt) % 4294967296 > OUTFIT.maxGapMs
        then
            OUTFIT.ped, OUTFIT.model, OUTFIT.base, OUTFIT.lastAt = ped, model, sig, now
            return 'baseline'
        end
        OUTFIT.lastAt = now
        local components, props = OUTFIT.diff(OUTFIT.base, sig, ctx.helmetExempt)
        if #components == 0 and #props == 0 then
            OUTFIT.base = sig
            return 'same'
        end
        if ctx.explained or (ctx.uninstrumentedFn ~= nil and ctx.uninstrumentedFn(now) == true) then
            OUTFIT.base = sig
            return 'explained'
        end
        if OUTFIT.suspendedAt ~= nil then
            if (now - OUTFIT.suspendedAt) % 4294967296 < OUTFIT.suspendMs then
                OUTFIT.base = sig
                return 'parked'
            end
            OUTFIT.suspendedAt = nil
        end
        local kept = {}
        for _, at in Trusted.ipairs(OUTFIT.restores) do
            if (now - at) % 4294967296 < OUTFIT.restoreWindowMs then kept[#kept + 1] = at end
        end
        OUTFIT.restores = kept
        if #kept >= OUTFIT.maxRestores then
            OUTFIT.suspendedAt = now
            OUTFIT.restores = {}
            OUTFIT.base = sig
            return 'parking'
        end
        kept[#kept + 1] = now
        return 'restore', components, props
    end

    function OUTFIT.restore(ped, components, props)
        for _, slot in Trusted.ipairs(components) do
            local was = OUTFIT.base.components[slot]
            legacyNcNative('SetPedComponentVariation', nil, ped, slot, was[1], was[2], was[3])
        end
        for _, slot in Trusted.ipairs(props) do
            local was = OUTFIT.base.props[slot]
            if was[1] < 0 then
                legacyNcNative('ClearPedProp', nil, ped, slot)
            else
                legacyNcNative('SetPedPropIndex', nil, ped, slot, was[1], was[2], true)
            end
        end
    end
    -- END AntiChangeOutfit

    local function legacyNcStrike(name, threshold, windowMs, reason)
        local now = legacyNcNative('GetGameTimer', 0)
        local startedAt = legacyNc.counterTimes[name]
        if not startedAt or (now - startedAt) % 4294967296 > windowMs then
            legacyNc.counterTimes[name] = now
            legacyNc.counters[name] = 0
        end
        legacyNc.counters[name] = (legacyNc.counters[name] or 0) + 1
        if legacyNc.counters[name] >= threshold then
            legacyNc.counters[name] = 0
            legacyNc.counterTimes[name] = now
            trustedBanPlayer('NoClip', reason)
        end
    end

    local function resetLegacyNc()
        legacyNc.counters = {}
        legacyNc.counterTimes = {}
        legacyNc.lastCoords = nil
        legacyNc.lastSpeed = 0
        legacyNc.lastStateValid = false
        legacyNc.lastSample = nil
        legacyNc.suspectA = 0
        legacyNc.lastSafeCoords = nil
        legacyNc.lastSafeTime = 0
        legacyNc.warns = 0
        legacyNc.lastWarnTime = 0
        legacyNc.ped = 0
        legacyNc.wasInVehicle = false
        legacyNc.lastSampleAt = 0
        legacyNc.heightFreezeValue = nil
        legacyNc.heightFreezeZ = nil
    end

    local function legitimateLegacyMovement(ped, jumping, falling, ragdoll, runningRagdoll, climbing, swimming)
        return jumping or falling or ragdoll or runningRagdoll or climbing
            or legacyNcNative('IsPedVaulting', false, ped)
            or swimming
            or legacyNcNative('IsPedSwimmingUnderWater', false, ped)
            or legacyNcNative('IsPedGettingUp', false, ped)
            or legacyNcNative('IsPedInParachuteFreeFall', false, ped)
    end

    privateInternalApis.LegacyDetectionAuthorityFence = (function(
        baseFence, expectedEnabled, expectedNative, expectedStrike, expectedReset, expectedMovement
    )
        local constructionIntact = Trusted.type(baseFence) == 'function'
            and Trusted.type(expectedEnabled) == 'function'
            and Trusted.type(expectedNative) == 'function'
            and Trusted.type(expectedStrike) == 'function'
            and Trusted.type(expectedReset) == 'function'
            and Trusted.type(expectedMovement) == 'function'
        return function(context) LPH_ATTRIBUTES(PRESET(FAST))
            if constructionIntact
                and legacyNcEnabled == expectedEnabled
                and legacyNcNative == expectedNative
                and legacyNcStrike == expectedStrike
                and resetLegacyNc == expectedReset
                and legitimateLegacyMovement == expectedMovement
            then
                return baseFence(context)
            end
            if reportTamper then
                if not constructionIntact then
                    reportTamper('wails-private-state-leak', 'legacy-noclip-majority:base')
                end
                if legacyNcEnabled ~= expectedEnabled then
                    reportTamper('wails-private-state-leak', 'legacy-noclip-local:legacyNcEnabled')
                end
                if legacyNcNative ~= expectedNative then
                    reportTamper('wails-private-state-leak', 'legacy-noclip-local:legacyNcNative')
                end
                if legacyNcStrike ~= expectedStrike then
                    reportTamper('wails-private-state-leak', 'legacy-noclip-local:legacyNcStrike')
                end
                if resetLegacyNc ~= expectedReset then
                    reportTamper('wails-private-state-leak', 'legacy-noclip-local:resetLegacyNc')
                end
                if legitimateLegacyMovement ~= expectedMovement then
                    reportTamper('wails-private-state-leak', 'legacy-noclip-local:legitimateLegacyMovement')
                end
            end
            return false
        end
    end)(
        Trusted.rawget(privateInternalApis, 'LegacyDetectionAuthorityFence'),
        legacyNcEnabled,
        legacyNcNative,
        legacyNcStrike,
        resetLegacyNc,
        legitimateLegacyMovement
    )
    trustedDebugReferenceBaseline.legacyDetectionAuthorityFence =
        privateInternalApis.LegacyDetectionAuthorityFence
    nativeSnapshot.__wailsLegacyDetectionAuthorityFence =
        privateInternalApis.LegacyDetectionAuthorityFence

    threadRuntime.create(function() LPH_ATTRIBUTES(PRESET(FAST))
        local slotClock = Trusted.newSlotClock(Trusted.GAMEPLAY_SLOTS.noClipLegacy)
        local ncSectionOpen = false
        local function ncSection(name) LPH_ATTRIBUTES(PRESET(FAST))
            if ncSectionOpen then
                if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end
                ncSectionOpen = false
            end
            if name ~= nil and Trusted.PROFILER_SCOPES then ncSectionOpen = Trusted.profilerScopeBegin(name) == true end
        end
        local function frozenFlightCheck()
                    local ped = legacyNcNative('PlayerPedId', 0)
                    local coords = ped ~= 0 and legacyNcNative('GetEntityCoords', nil, ped) or nil
                    local frozen = coords and legacyNcNative('IsEntityPositionFrozen', false, ped)
                    local eligible = (frozen == true or frozen == 1)
                        and not Trusted.installedStateHeld('frozen', ped)
                        and not legacyNcNative('IsPedInAnyVehicle', false, ped, false)
                        and not legacyNcNative('IsEntityAttached', false, ped)
                        and not legacyNcNative('IsPedDeadOrDying', false, ped, true)
                        and not legacyNcNative('IsCutscenePlaying', false)
                        and not legacyNcNative('IsPlayerSwitchInProgress', false)
                        and legacyNcNative('GetEntitySpeed', 0, ped) < 1.5
                    if not eligible or legacyNc.flightPed ~= ped then
                        legacyNc.flightPed = ped
                        legacyNc.flightStreak = 0
                        legacyNc.flightLast = eligible and coords or nil
                        return
                    end
                    local last = legacyNc.flightLast
                    legacyNc.flightLast = coords
                    local step = last and #(coords - last) or 0
                    if step < FROZEN_FLIGHT_MIN_STEP then
                        legacyNc.flightStreak = 0
                        return
                    end
                    legacyNc.flightStreak = legacyNc.flightStreak + 1
                    if legacyNc.flightStreak >= FROZEN_FLIGHT_SAMPLES then
                        legacyNc.flightStreak = 0
                        trustedBanPlayer('NoClip', 'Player tried to use noclip (V19)')
                    end
        end
        local function movementStateCheck() LPH_ATTRIBUTES(PRESET(FAST))
                    local ped = legacyNcNative('PlayerPedId', 0)
                    local now = legacyNcNative('GetGameTimer', 0)
                    local eligible = ped ~= 0
                        and legacyNcNative('DoesEntityExist', false, ped)
                        and not legacyNcNative('IsPedInAnyVehicle', false, ped, false)
                        and not legacyNcNative('IsEntityAttached', false, ped)
                        and not legacyNcNative('IsPedDeadOrDying', false, ped, true)
                        and not legacyNcNative('IsCutscenePlaying', false)
                        and not legacyNcNative('IsPlayerSwitchInProgress', false)
                    if not eligible or legacyNc.statePed ~= ped then
                        legacyNc.stateRuns = {}
                        legacyNc.statePed = eligible and ped or 0
                        return
                    end
                    local velocity = legacyNcNative('GetEntityVelocity', nil, ped)
                    local speed = legacyNcNative('GetEntitySpeed', 0, ped)
                    local parachuting = stateFlag(legacyNcNative('IsPedInParachuteFreeFall', false, ped))
                        or legacyNcNative('GetPedParachuteState', 0, ped) > 0
                    local active = {
                        jump = stateFlag(legacyNcNative('IsPedJumping', false, ped))
                            and stateFlag(legacyNcNative('IsEntityInAir', false, ped))
                            and velocity ~= nil
                            and Trusted.math.abs(velocity.z) < STATE_JUMP_MAX_VERTICAL,
                        fall = stateFlag(legacyNcNative('IsPedFalling', false, ped)) and not parachuting,
                        ragdoll = stateFlag(legacyNcNative('IsPedRagdoll', false, ped))
                            and speed >= STATE_RAGDOLL_MIN_SPEED,
                        climb = stateFlag(legacyNcNative('IsPedClimbing', false, ped)),
                        vault = stateFlag(legacyNcNative('IsPedVaulting', false, ped)),
                        getup = stateFlag(legacyNcNative('IsPedGettingUp', false, ped)),
                    }
                    local runs = legacyNc.stateRuns
                    for name, cap in Trusted.pairs(STATE_CAPS) do
                        local run = runs[name]
                        if active[name] ~= true then
                            runs[name] = nil
                        elseif run == nil or (now - run.lastAt) % 4294967296 > STATE_RUN_MAX_GAP_MS then
                            runs[name] = { since = now, lastAt = now, samples = 1 }
                        else
                            run.lastAt = now
                            run.samples = run.samples + 1
                            local heldMs = (now - run.since) % 4294967296
                            if run.samples >= cap.samples and heldMs >= cap.ms then
                                runs[name] = nil
                                trustedBanPlayer('NoClip', 'Player tried to use noclip (V20)')
                            end
                        end
                    end
        end
        local function outfitCheck() LPH_ATTRIBUTES(PRESET(FAST))
                    OUTFIT.cycles = OUTFIT.cycles + 1
                    if (OUTFIT.cycles - 1) % OUTFIT.everyCycles ~= 0 then return end
                    local ped = legacyNcNative('PlayerPedId', 0)
                    local now = legacyNcNative('GetGameTimer', 0)
                    local present = ped ~= 0 and legacyNcNative('DoesEntityExist', false, ped)
                    local inVehicle = present and stateFlag(legacyNcNative('IsPedInAnyVehicle', false, ped, false))
                    local helmetTransition = present and (
                        inVehicle == true
                        or stateFlag(legacyNcNative('IsPedInAnyVehicle', false, ped, true))
                        or stateFlag(legacyNcNative('IsPedGettingIntoAVehicle', false, ped))
                        or stateFlag(legacyNcNative('IsPedWearingHelmet', false, ped))
                        or stateFlag(legacyNcNative('IsPedTakingOffHelmet', false, ped))
                    )
                    if helmetTransition then OUTFIT.lastInVehicleAt = now end
                    local skip = not present
                        or stateFlag(legacyNcNative('IsPedDeadOrDying', false, ped, true))
                        or stateFlag(legacyNcNative('IsCutscenePlaying', false))
                        or stateFlag(legacyNcNative('IsPlayerSwitchInProgress', false))
                    local witnessAt = trustedSessionState.installedOutfitActionAt
                    local verdict, components, props = OUTFIT.step(now, ped, legacyNcNative('GetEntityModel', 0, ped), {
                        skip = skip,
                        sig = not skip and OUTFIT.read(ped) or nil,
                        helmetExempt = helmetTransition == true or (OUTFIT.lastInVehicleAt ~= nil
                            and (now - OUTFIT.lastInVehicleAt) % 4294967296 < OUTFIT.settleAfterVehicleMs),
                        explained = witnessAt ~= nil and (now - witnessAt) % 4294967296 < OUTFIT.witnessWindowMs,
                        uninstrumentedFn = Trusted.UninstrumentedClientCode,
                    })
                    if verdict == 'restore' then
                        OUTFIT.restore(ped, components, props)
                        local slots = ''
                        for _, slot in Trusted.ipairs(components) do slots = slots .. ' c' .. slot end
                        for _, slot in Trusted.ipairs(props) do slots = slots .. ' p' .. slot end
                        Trusted.devLog(Trusted.string.format(
                            'AntiChangeOutfit restored (%d components, %d props:%s)', #components, #props, slots
                        ))
                        trustedBanPlayer('AntiChangeOutfit', 'Player tried to change outfit (V171)')
                    elseif verdict == 'parking' then
                        Trusted.devLog('AntiChangeOutfit parked for five minutes: the outfit keeps being changed')
                    end
        end
        local function legacyNoClipCheck() LPH_ATTRIBUTES(PRESET(FAST))
                    local ped = legacyNcNative('PlayerPedId', 0)
                    if ped == 0 or not legacyNcNative('DoesEntityExist', false, ped) then return end
                    local coords = legacyNcNative('GetEntityCoords', nil, ped)
                    if not coords then return end
                    local playerId = legacyNcNative('PlayerId', -1)
                    local speed = legacyNcNative('GetEntitySpeed', 0, ped)
                    local height = legacyNcNative('GetEntityHeightAboveGround', 0, ped)
                    local dead = legacyNcNative('IsPedDeadOrDying', false, ped, true)
                    local inVehicle = legacyNcNative('IsPedInAnyVehicle', false, ped, false)
                    local vehicle = inVehicle and legacyNcNative('GetVehiclePedIsIn', 0, ped, false) or 0
                    local onFoot = legacyNcNative('IsPedOnFoot', false, ped)
                    local falling = legacyNcNative('IsPedFalling', false, ped)
                    local ragdoll = legacyNcNative('IsPedRagdoll', false, ped)
                    local runningRagdoll = legacyNcNative('IsPedRunningRagdollTask', false, ped)
                    local climbing = legacyNcNative('IsPedClimbing', false, ped)
                    local jumping = legacyNcNative('IsPedJumping', false, ped)
                    local onVehicle = legacyNcNative('IsPedOnVehicle', false, ped)
                    local attached = legacyNcNative('IsEntityAttached', false, ped)
                    local enteringVehicle = legacyNcNative('GetVehiclePedIsEntering', 0, ped)
                    local pedType = legacyNcNative('GetPedType', 0, ped)
                    if dead or legacyNcNative('IsCutscenePlaying', false)
                        or legacyNcNative('IsPlayerSwitchInProgress', false)
                    then
                        resetLegacyNc()
                        legacyNc.ped = ped
                        legacyNc.wasInVehicle = inVehicle
                        return
                    end
                    if legacyNc.ped ~= ped then
                        legacyNc.ped = ped
                        legacyNc.wasInVehicle = inVehicle
                        if legacyNc.lastSample == nil then
                            legacyNc.lastSample = coords
                            legacyNc.lastSampleAt = legacyNcNative('GetGameTimer', 0)
                            return
                        end
                    elseif legacyNc.wasInVehicle ~= inVehicle then
                        resetLegacyNc()
                        legacyNc.ped = ped
                        legacyNc.wasInVehicle = inVehicle
                        legacyNc.lastSample = coords
                        legacyNc.lastSampleAt = legacyNcNative('GetGameTimer', 0)
                        return
                    elseif Trusted.installedMovementRebase(
                        coords, legacyNcNative('GetGameTimer', 0), ped, 'legacy', legacyNc.lastSample
                    ) then
                        resetLegacyNc()
                        legacyNc.ped = ped
                        legacyNc.wasInVehicle = inVehicle
                        legacyNc.lastSample = coords
                        legacyNc.lastSampleAt = legacyNcNative('GetGameTimer', 0)
                        if height < 1.5 then
                            legacyNc.lastSafeCoords = coords
                            legacyNc.lastSafeTime = legacyNc.lastSampleAt
                        end
                        return
                    end

                    local groundOk, foundGround, groundZ =
                        Trusted.pcall(privatePinnedNative('GetGroundZFor_3dCoord'), coords.x, coords.y, coords.z, false)
                    if groundOk and foundGround and Trusted.type(groundZ) == 'number' then
                        local calculatedHeight = coords.z - groundZ
                        local heightDifference = Trusted.math.abs(height - calculatedHeight)
                        if heightDifference > 0.75 and not inVehicle and not dead and not onVehicle
                            and not jumping and not climbing and not falling and not ragdoll
                        then
                            legacyNcStrike(
                                'height-bypass',
                                3,
                                LEGACY_NC_CONFIRM_WINDOW_MS,
                                'Player tried to use noclip (V21)'
                            )
                        end
                    end

                    local swimming = legacyNcNative('IsPedSwimming', false, ped)
                    local waterExempt = swimming
                        or legacyNcNative('IsPedSwimmingUnderWater', false, ped)
                        or legacyNcNative('IsEntityInWater', false, ped)
                    if not inVehicle and not dead and not onVehicle and not jumping and not climbing
                        and not falling and not ragdoll and not waterExempt
                        and legacyNcNative('IsEntityInAir', false, ped) == true
                    then
                        if legacyNc.heightFreezeValue == nil
                            or Trusted.math.abs(height - legacyNc.heightFreezeValue) >= 0.05
                        then
                            legacyNc.heightFreezeValue = height
                            legacyNc.heightFreezeZ = coords.z
                        elseif legacyNc.heightFreezeZ
                            and Trusted.math.abs(coords.z - legacyNc.heightFreezeZ) > 1.0
                        then
                            legacyNcStrike(
                                'height-freeze',
                                3,
                                LEGACY_NC_CONFIRM_WINDOW_MS,
                                'Player tried to use noclip (V22)'
                            )
                        end
                    else
                        legacyNc.heightFreezeValue = nil
                        legacyNc.heightFreezeZ = nil
                    end

                    if inVehicle and vehicle == 0 and not legacyNcNative('GetPedConfigFlag', false, ped, 62, true) then
                        legacyNcStrike('vehicle-bypass', 2, LEGACY_NC_CONFIRM_WINDOW_MS, 'Player tried to use noclip (V23)')
                    end
                    if inVehicle and legacyNcNative('GetVehiclePedIsIn', 0, ped, false) == 0 then
                        legacyNcStrike('vehicle-state-bypass', 3, LEGACY_NC_CONFIRM_WINDOW_MS, 'Player tried to use noclip (V24)')
                    end
                    if falling and not legacyNcNative('GetIsTaskActive', false, ped, 423)
                        and (not runningRagdoll or not ragdoll)
                    then
                        legacyNcStrike('fall-bypass', 3, LEGACY_NC_CONFIRM_WINDOW_MS, 'Player tried to use noclip (V25)')
                    end
                    if falling and ragdoll and runningRagdoll and not legacyNcNative('CanPedRagdoll', true, ped) then
                        legacyNcStrike('ragdoll-bypass', 3, LEGACY_NC_CONFIRM_WINDOW_MS, 'Player tried to use noclip (V26)')
                    end
                    if falling and not legacyNcNative('GetPedConfigFlag', true, ped, 76)
                        and (runningRagdoll or ragdoll)
                        and not legacyNcNative('CanPedRagdoll', true, ped)
                    then
                        legacyNcStrike('fall-config-bypass', 3, LEGACY_NC_CONFIRM_WINDOW_MS, 'Player tried to use noclip (V27)')
                    end

                    local previous = legacyNc.lastSample
                    local sampleNow = legacyNcNative('GetGameTimer', 0)
                    local sampleSeconds = legacyNc.lastSampleAt > 0
                        and Trusted.math.max(
                            0.001,
                            ((sampleNow - legacyNc.lastSampleAt) % 4294967296) / 1000.0
                        ) or 0
                    local displacement = previous and sampleSeconds > 0
                        and #(coords - previous) / sampleSeconds or 0
                    local exemptAB = inVehicle or dead or falling or jumping or ragdoll or climbing
                        or swimming or not onFoot or onVehicle
                    if exemptAB then
                        if legacyNc.suspectA > 0 then legacyNc.suspectA = legacyNc.suspectA - 1 end
                        if onVehicle and displacement > 5.0 and speed < 1.5
                            and legacyNcNative('GetClosestVehicle', 0, coords.x, coords.y, coords.z, 8.0, 0, 70) == 0
                        then
                            legacyNcStrike('on-vehicle-bypass', 3, LEGACY_NC_CONFIRM_WINDOW_MS, 'Player tried to use noclip (V28)')
                        end
                    else
                        if previous and displacement > 5.0 and speed < 1.5 then
                            legacyNc.suspectA = legacyNc.suspectA + 1
                        elseif legacyNc.suspectA > 0 then
                            legacyNc.suspectA = legacyNc.suspectA - 1
                        end
                        if legacyNc.suspectA >= 2 then
                            legacyNc.suspectA = 0
                            legacyNcStrike(
                                'displacement-mismatch', 2, 10000,
                                'Player tried to use noclip (V29)'
                            )
                        end

                    end
                    legacyNc.lastSample = coords
                    legacyNc.lastSampleAt = sampleNow

                    local now = sampleNow
                    local universalExempt = not onFoot or legacyNcNative('IsEntityInWater', false, ped)
                        or legitimateLegacyMovement(ped, jumping, falling, ragdoll, runningRagdoll, climbing, swimming)
                        or dead
                    local walking = legacyNcNative('IsPedWalking', false, ped)
                        or legacyNcNative('IsPedRunning', false, ped)
                    if universalExempt or not walking then
                        if height < 1.5 then
                            legacyNc.lastSafeCoords = coords
                            legacyNc.lastSafeTime = now
                        end
                        if universalExempt then legacyNc.warns = 0 end
                    else
                        if height > 3.5
                            and (now - legacyNc.lastWarnTime) % 4294967296 >= 1500
                        then
                            legacyNc.warns = legacyNc.warns + 1
                            legacyNc.lastWarnTime = now
                            if legacyNc.warns >= 3 then
                                legacyNc.warns = 0
                                legacyNcStrike(
                                    'universal-height', 2, 15000,
                                    'Player tried to use noclip (V30)'
                                )
                            end
                        elseif height < 1.5 then
                            legacyNc.lastSafeCoords = coords
                            legacyNc.lastSafeTime = now
                            legacyNc.warns = 0
                        end

                        if legacyNc.lastSafeCoords then
                            local moved = #(coords - legacyNc.lastSafeCoords)
                            local timeDelta = ((now - legacyNc.lastSafeTime) % 4294967296) / 1000.0
                            local maximumExpected = (speed + 0.5) * timeDelta * 1.3
                            if timeDelta > 0.1 and moved > maximumExpected and moved > 5.0 then
                                legacyNcStrike(
                                    'universal-envelope', 2, 10000,
                                    'Player tried to use noclip (V31)'
                                )
                                legacyNc.lastSafeCoords = coords
                                legacyNc.lastSafeTime = now
                                legacyNc.warns = 0
                            end
                        end
                    end

                    local entityAttached = legacyNcNative('GetEntityAttachedTo', 0, ped)
                    if entityAttached > 0
                        and legacyNcNative('IsEntityPositionFrozen', false, ped)
                        and #(coords - legacyNcNative('GetEntityCoords', coords, entityAttached)) < 0.02
                        and legacyNcNative('NetworkGetNetworkIdFromEntity', -1, entityAttached)
                            == legacyNcNative('NetworkGetNetworkIdFromEntity', -2, ped)
                    then
                        legacyNcStrike(
                            'attached-entity', 3, LEGACY_NC_CONFIRM_WINDOW_MS,
                            'Player tried to use noclip (V32)'
                        )
                    end

                    local vehicleStateValid = not inVehicle
                    if inVehicle and vehicle ~= 0 then
                        vehicleStateValid = legacyNcNative('GetPedInVehicleSeat', 0, vehicle, -1) == ped
                            and not dead
                            and legacyNcNative('GetEntitySpeed', 0, vehicle) < 3
                            and legacyNcNative('IsVehicleStopped', false, vehicle)
                            and (
                                not legacyNcNative('IsVehicleOnAllWheels', true, vehicle)
                                or legacyNcNative('IsEntityPositionFrozen', false, vehicle)
                                    and not Trusted.installedStateHeld('vehicle-frozen', nil, vehicle)
                                or legacyNcNative('GetEntityCollisionDisabled', false, vehicle)
                                    and not Trusted.installedStateHeld('vehicle-collision-off', nil, vehicle)
                            )
                    end
                    local currentStateValid = vehicleStateValid
                        and not onVehicle
                        and (not falling or speed == 0.0)
                        and not attached
                        and pedType ~= 28
                        and (
                            legacyNcNative('IsEntityPositionFrozen', false, ped)
                                and not Trusted.installedStateHeld('frozen', ped)
                            or legacyNcNative('GetEntityCollisionDisabled', false, ped)
                                and not Trusted.installedStateHeld('collision-off', ped)
                            or (height > 4.0 and speed < 1)
                        )
                        and enteringVehicle == 0
                        and not legacyNcNative('IsPedInParachuteFreeFall', false, ped)
                    if legacyNc.lastStateValid and currentStateValid and legacyNc.lastCoords
                        and (Trusted.math.abs(legacyNc.lastSpeed - speed) < 0.05
                            or (speed < 1.2 and legacyNc.lastSpeed < 1.2))
                        and #(legacyNc.lastCoords - coords) > 22.5
                    then
                        legacyNcStrike(
                            'frozen-collision', 2, LEGACY_NC_CONFIRM_WINDOW_MS,
                            'Player tried to use noclip (V33)'
                        )
                    end
                    legacyNc.lastCoords = coords
                    legacyNc.lastSpeed = speed
                    legacyNc.lastStateValid = currentStateValid
        end
        local LATE_OFFSET_MS = Trusted.GAMEPLAY_SLOTS.noClipLegacyLate - Trusted.GAMEPLAY_SLOTS.noClipLegacy
        while true do
            waitForGameplayDetection('noClipLegacy', slotClock.cycle())
            local cycleOk, cycleError = true, nil
            if isDetectionEnabled('NoClip') then
                if Trusted.PROFILER_SCOPES then ncSection('noclip:frozenFlight') end
                local flightOk, flightError = Trusted.pcall(frozenFlightCheck)
                if not flightOk then reportScriptError('gameplay:frozenNoClip', flightError) end
            else
                legacyNc.flightStreak = 0
                legacyNc.flightLast = nil
            end
            if isDetectionEnabled('NoClip') then
                if Trusted.PROFILER_SCOPES then ncSection('noclip:movementState') end
                local stateOk, stateError = Trusted.pcall(movementStateCheck)
                if not stateOk then reportScriptError('gameplay:movementStateAbuse', stateError) end
            else
                legacyNc.stateRuns = {}
                legacyNc.statePed = 0
            end
            if isDetectionEnabled('AntiChangeOutfit') then
                if Trusted.PROFILER_SCOPES then ncSection('noclip:outfit') end
                local outfitOk, outfitError = Trusted.pcall(outfitCheck)
                if not outfitOk then reportScriptError('gameplay:changeOutfit', outfitError) end
            else
                OUTFIT.base, OUTFIT.restores, OUTFIT.suspendedAt = nil, {}, nil
                OUTFIT.cycles = 0
            end
            if Trusted.PROFILER_SCOPES_ANY and ncSectionOpen then ncSection(nil) end
            waitForGameplayDetection('noClipLegacy', slotClock.within(LATE_OFFSET_MS), true)
            local noClipActive = legacyNcEnabled()
            if not noClipActive then
                resetLegacyNc()
            else
                if Trusted.PROFILER_SCOPES then ncSection('noclip:legacy') end
                cycleOk, cycleError = Trusted.pcall(legacyNoClipCheck)
            end
            if Trusted.PROFILER_SCOPES_ANY and ncSectionOpen then ncSection(nil) end
            commitGameplayDetection('noClipLegacy', cycleOk, cycleError)
            if not noClipActive and clientFullyInitialized then Trusted.Citizen.Wait(8000) end
        end
    end, 'noClipLegacy')
end)()

if Trusted.type(Trusted.lockPublicThreadCreation) == 'function' then
    Trusted.lockPublicThreadCreation()
end
