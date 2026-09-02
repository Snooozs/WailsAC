
-- ===========================================================================
-- Native value watcher — Panel-triggered, admin/dev-only diagnostic tool.
--
-- Toggled ONLY from the Panel (Live-Players tab), gated there to Wails staff/admin — this server
-- never starts a watch on its own and a client can never request to be watched. On enable, this
-- server targets ONE connected player's client (see client.lua's own native-watch section) via
-- TriggerClientEvent, which runs a large best-effort Is*/Get*(ped) native list locally (client
-- context has more of these reliably; see client.lua header for why) and reports value CHANGES
-- back over wails:reportNativeWatch — validated/capped here like any other client-triggered event
-- (this is a NEW client->server channel, so it gets the same B1/B3-style discipline as detection
-- reports: session token check, rate limit, and a strict shape/size cap on the reported data).
--
-- On top of relaying the client's own reports, this section ALSO runs its own periodic, purely
-- server-authoritative cross-check for the small subset of natives OneSync makes readable server-
-- side (see readPlayerState above) — e.g. IsPedInAnyVehicle. If the client's reported value and
-- this server's own OneSync-read value disagree for >= NATIVE_WATCH_MISMATCH_THRESHOLD_MS, that's
-- logged as a distinct "mismatch" entry: a client native lying about entity state (the classic
-- symptom of a client-side native hook) shows up here even though this file can never see the hook
-- itself. No judgment/ban is made here — same as Wails.GetTrustedPlayerState, this only exposes a
-- trustworthy signal for a human (or a future Wails.Report-based detection) to act on.
-- ===========================================================================

-- Keep the state on Wails rather than introducing another local in the fused
-- top-level chunk. Lua counts the chunk's locals against its 200-register limit;
-- the callback wiring remains grouped in this lexical scope.
do
-- `Wails.NativeWatch` is deliberately reserved before the public Wails table is locked. It is
-- therefore already a table here, so an `or { defaults... }` initializer would silently skip every
-- limit and make sanitizeChanges compare its numeric index against nil. Assign the fixed limits to
-- the reserved table explicitly.
Wails.NativeWatch = Wails.NativeWatch or {}
Wails.NativeWatch.CHECK_INTERVAL_MS = 500
Wails.NativeWatch.MISMATCH_THRESHOLD_MS = 1000
Wails.NativeWatch.MAX_CHANGES_PER_REPORT = 50
Wails.NativeWatch.MAX_NATIVE_NAME_LEN = 64
Wails.NativeWatch.MAX_STRING_VALUE_LEN = 128

-- [serverId] = true while a watch session is active for that player.
Wails.NativeWatch.active = {}
-- Monotonic per-player control revision. This is sent both in the atomic wails:init envelope and
-- on live toggles, so a delayed/stale server event cannot re-enable or disable the watcher.
Wails.NativeWatch.revisions = {}
-- [serverId] = { [nativeName] = lastReportedValue } — cache of the client's own latest reports,
-- read by the cross-check loop below.
Wails.NativeWatch.lastClientValue = {}
-- [serverId] = { [nativeName] = GetGameTimer() timestamp a disagreement was FIRST observed }.
Wails.NativeWatch.mismatchSince = {}
-- [serverId] = { [nativeName] = true } once a sustained mismatch has been reported, so it isn't
-- re-reported every check tick — cleared as soon as the values agree again.
Wails.NativeWatch.mismatchReported = {}

-- The subset of watched natives this server can ALSO read itself via OneSync (single ped arg,
-- same trust model as readPlayerState). Deliberately small and extensible — only add an entry once
-- you've confirmed the native is genuinely server-readable under OneSync on this build.
Wails.NativeWatch.crossCheckNatives = {
    IsPedInAnyVehicle = function(ped) return IsPedInAnyVehicle(ped, false) end,
    IsPedSwimming = function(ped) return IsPedSwimming(ped) end,
}

function Wails.NativeWatch.nextRevision(serverId)
    local revision = (Wails.NativeWatch.revisions[serverId] or 0) + 1
    if revision > 1000000000000 then return nil end
    Wails.NativeWatch.revisions[serverId] = revision
    return revision
end

function Wails.NativeWatch.pushState(serverId)
    local token = sessionTokens[serverId]
    local revision = Wails.NativeWatch.revisions[serverId]
    if not token or not revision then return false end
    TriggerClientEvent(
        'wails:native-watch:update',
        serverId,
        token,
        revision,
        Wails.NativeWatch.active[serverId] == true
    )
    return true
end

function Wails.NativeWatch.stop(serverId)
    if Wails.NativeWatch.active[serverId] then
        Wails.NativeWatch.active[serverId] = nil
        if not Wails.NativeWatch.nextRevision(serverId) or not Wails.NativeWatch.pushState(serverId) then
            local state = transportWatch[serverId]
            if state then state.banning = true end
            if GetPlayerName(serverId) ~= nil then
                DropPlayer(serverId, '[WailsAC]\nNative-watch control synchronization failed.\nPlease reconnect.')
            end
        end
    end
    Wails.NativeWatch.lastClientValue[serverId] = nil
    Wails.NativeWatch.mismatchSince[serverId] = nil
    Wails.NativeWatch.mismatchReported[serverId] = nil
end

function Wails.NativeWatch.start(serverId)
    local state = transportWatch[serverId]
    if not sessionTokens[serverId] or not state or not state.ready or state.banning then
        return false
    end
    if Wails.NativeWatch.active[serverId] then return Wails.NativeWatch.pushState(serverId) end
    Wails.NativeWatch.active[serverId] = true
    Wails.NativeWatch.lastClientValue[serverId] = {}
    Wails.NativeWatch.mismatchSince[serverId] = {}
    Wails.NativeWatch.mismatchReported[serverId] = {}
    if not Wails.NativeWatch.nextRevision(serverId) or not Wails.NativeWatch.pushState(serverId) then
        Wails.NativeWatch.active[serverId] = nil
        Wails.NativeWatch.lastClientValue[serverId] = nil
        Wails.NativeWatch.mismatchSince[serverId] = nil
        Wails.NativeWatch.mismatchReported[serverId] = nil
        return false
    end
    return true
end

function Wails.NativeWatch.sendReport(serverId, changes, snapshot, snapshotStart)
    if not ingress():wailsIsConnected() then return end
    local payload = json.encode({
        serverId = serverId,
        changes = changes,
        snapshot = snapshot == true,
        snapshotStart = snapshot == true and snapshotStart == true,
    })
    local result = callIngress(function(p, requestId)
        ingress():wailsReportNativeWatch(p, requestId)
    end, 10000, payload)
    if not result.ok then
        logDev('native-watch report failed: ' .. tostring(result.error or 'unknown error'))
    end
end

function Wails.NativeWatch.isSimpleScalar(v)
    local t = type(v)
    if t == 'boolean' or t == 'number' or t == 'nil' then return true end
    if t == 'string' then return #v <= Wails.NativeWatch.MAX_STRING_VALUE_LEN end
    return false
end

--- Client-reported change entries are fully client-controlled input on a NEW channel — never
--- trust the shape/size blindly. Caps the array length, restricts `native` to a short plain
--- string, and restricts `from`/`to` to simple JSON scalars (no nested tables/huge strings). Drops
--- individual malformed entries rather than rejecting the whole batch.
function Wails.NativeWatch.sanitizeChanges(changes)
    if type(changes) ~= 'table' then return nil end
    local sanitized = {}
    for i, entry in ipairs(changes) do
        if i > Wails.NativeWatch.MAX_CHANGES_PER_REPORT then break end
        if type(entry) == 'table'
            and type(entry.native) == 'string'
            and #entry.native > 0 and #entry.native <= Wails.NativeWatch.MAX_NATIVE_NAME_LEN
            and Wails.NativeWatch.isSimpleScalar(entry.from)
            and Wails.NativeWatch.isSimpleScalar(entry.to) and entry.to ~= nil
        then
            table.insert(sanitized, { native = entry.native, from = entry.from, to = entry.to })
        end
    end
    return sanitized
end

-- Panel -> this server: start/stop watching one connected player. `enabled=false` for a player not
-- currently watched, or a stale/disconnected serverId, is a harmless no-op either way.
AddEventHandler('wails:push:player:watchNatives', function(capability, payloadJson)
    if not guardInternalEvent(capability, 'wails:push:player:watchNatives') then return end
    local data = decodeJsonTable(payloadJson)
    if not data then return end

    local serverId, targetError = WailsSessionSecurityPrivate.resolveBoundPlayerTarget(data, 'serverId')
    if not serverId then
        logDev('watchNatives: rejected stale target: ' .. tostring(targetError))
        return
    end
    if type(data.enabled) ~= 'boolean' then
        logDev('watchNatives: rejected malformed enabled flag')
        return
    end

    if data.enabled then
        if Wails.NativeWatch.start(serverId) then
            logDev('watchNatives: started for ' .. tostring(serverId))
        else
            logDev('watchNatives: secure transport unavailable for ' .. tostring(serverId))
        end
    else
        Wails.NativeWatch.stop(serverId)
        logDev('watchNatives: stopped for ' .. tostring(serverId))
    end
end)

-- Client -> this server: periodic batch of native value changes from the watched client's own
-- local loop (see client.lua). Hardened like any other client-triggered event.
function Wails.NativeWatch.handleSecure(src, body)
    if not Wails.NativeWatch.active[src] then
        -- Not currently being watched (never started, or already stopped/disconnected) — don't
        -- trust a client's own claim about whether it should be reporting.
        logDev('ignoring native-watch report from ' .. src .. ': not currently watched')
        return
    end
    if not allowRequest(src, 'nativewatch') then
        logDev('rate-limited native-watch report from ' .. src)
        return
    end

    local changes = Wails.NativeWatch.sanitizeChanges(type(body) == 'table' and body.changes or nil)
    if not changes or #changes == 0 then
        logDev('native-watch report from ' .. src .. ' had no valid changes after sanitizing')
        return
    end

    local snapshot = type(body) == 'table' and body.snapshot == true
    local snapshotStart = snapshot and type(body) == 'table' and body.snapshotStart == true
    local cache = Wails.NativeWatch.lastClientValue[src]
    if snapshotStart then
        cache = {}
        Wails.NativeWatch.lastClientValue[src] = cache
    end
    if cache then
        for _, entry in ipairs(changes) do
            cache[entry.native] = entry.to
        end
    end

    logDev(('native-watch: relaying %d change(s) from %s'):format(#changes, tostring(src)))
    Wails.NativeWatch.sendReport(src, changes, snapshot, snapshotStart)
end
secureMessageHandlers.native_watch = Wails.NativeWatch.handleSecure

-- Native-invariant findings are client telemetry, not ban proof. Keep the accepted shape tiny,
-- correlate only with non-sensitive server context and persist it through the protected devlog
-- path. The independent server-side gameplay workers remain the only enforcement authority.
secureMessageHandlers.native_invariant = function(src, body)
    if not allowRequest(src, 'nativeinvariant') or type(body) ~= 'table' then return end
    local allowedRules = {
        ['vehicle-handle-exists'] = true,
        ['vehicle-state-equality'] = true,
        ['vehicle-onfoot-exclusive'] = true,
        ['underwater-water-implication'] = true,
        ['speed-velocity-equality'] = true,
        ['coordinate-delta-sequence'] = true,
        ['health-range'] = true,
        ['fatal-death-implication'] = true,
        ['ped-player-climbing-implication'] = true,
        ['armed-selected-weapon-implication'] = true,
        ['server-speed-cross-check'] = true,
    }
    local allowedClassifications = { stable = true, transitional = true, ['telemetry-only'] = true }
    local allowedSecurityClasses = { integrity = true, gameplay = true }
    if type(body.rule) ~= 'string' or allowedRules[body.rule] ~= true
        or type(body.classification) ~= 'string' or allowedClassifications[body.classification] ~= true
        or type(body.securityClass) ~= 'string' or allowedSecurityClasses[body.securityClass] ~= true
        or type(body.left) ~= 'string' or #body.left > 96
        or type(body.right) ~= 'string' or #body.right > 96
        or type(body.resetReason) ~= 'string' or #body.resetReason > 32
    then
        return
    end
    for _, key in ipairs({
        'entityGeneration', 'connectionGeneration', 'policyRevision', 'sampleAt', 'series', 'elapsedMs',
    }) do
        local value = body[key]
        if type(value) ~= 'number' or value ~= math.floor(value) or value < 0 or value > 1000000000000 then
            return
        end
    end
    if body.series < 1 or body.series > 100 or body.elapsedMs > 1000 then return end

    local ped = GetPlayerPed(src)
    local pedExists = ped and ped ~= 0 and DoesEntityExist(ped)
    local ownerMatches = pedExists and NetworkGetEntityOwner(ped) == src or false
    local routingBucket = GetPlayerRoutingBucket(src)
    logPlayerDev(src, ('native-invariant telemetry rule=%s class=%s/%s values=%s|%s '
        .. 'entityGen=%d connectionGen=%d policy=%d sample=%d series=%d reset=%s elapsed=%dms '
        .. 'serverPed=%s owner=%s bucket=%s'):format(
        body.rule,
        body.securityClass,
        body.classification,
        body.left,
        body.right,
        body.entityGeneration,
        body.connectionGeneration,
        body.policyRevision,
        body.sampleAt,
        body.series,
        body.resetReason,
        body.elapsedMs,
        tostring(pedExists == true),
        tostring(ownerMatches == true),
        tostring(routingBucket)
    ))
end

AddEventHandler('playerDropped', function()
    local src = source
    Wails.NativeWatch.stop(src)
    Wails.NativeWatch.revisions[src] = nil
end)

-- Server-authoritative cross-check loop: compares the watched client's latest self-reported value
-- against this server's own OneSync read for the natives in CROSS_CHECK_NATIVES, and reports a
-- sustained (>= NATIVE_WATCH_MISMATCH_THRESHOLD_MS) disagreement exactly once per mismatch episode.
CreateThread(function()
    while true do
        Wait(Wails.NativeWatch.CHECK_INTERVAL_MS)
        for serverId in pairs(Wails.NativeWatch.active) do
            local ped = GetPlayerPed(serverId)
            if not ped or ped == 0 or GetPlayerName(serverId) == nil then
                Wails.NativeWatch.stop(serverId)
            else
                local clientValues = Wails.NativeWatch.lastClientValue[serverId]
                local now = GetGameTimer()
                for nativeName, serverFn in pairs(Wails.NativeWatch.crossCheckNatives) do
                    local clientValue = clientValues and clientValues[nativeName]
                    if clientValue ~= nil then
                        local ok, serverValue = pcall(serverFn, ped)
                        if ok then
                            if clientValue ~= serverValue then
                                Wails.NativeWatch.mismatchSince[serverId] = Wails.NativeWatch.mismatchSince[serverId] or {}
                                if not Wails.NativeWatch.mismatchSince[serverId][nativeName] then
                                    Wails.NativeWatch.mismatchSince[serverId][nativeName] = now
                                elseif not (Wails.NativeWatch.mismatchReported[serverId] and Wails.NativeWatch.mismatchReported[serverId][nativeName]) then
                                    if WailsSessionSecurityPrivate.timerElapsed(
                                        now,
                                        Wails.NativeWatch.mismatchSince[serverId][nativeName]
                                    ) >= Wails.NativeWatch.MISMATCH_THRESHOLD_MS then
                                        Wails.NativeWatch.mismatchReported[serverId] = Wails.NativeWatch.mismatchReported[serverId] or {}
                                        Wails.NativeWatch.mismatchReported[serverId][nativeName] = true
                                        -- native-watch test print, silenced 2026-07-23 (was already DEV-gated via logDev)
                                        -- logDev(('native-watch MISMATCH %s for %s: client=%s server=%s'):format(
                                        --     nativeName, tostring(serverId), tostring(clientValue), tostring(serverValue)
                                        -- ))
                                        Wails.NativeWatch.sendReport(serverId, { {
                                            native = nativeName,
                                            from = clientValue,
                                            to = serverValue,
                                            mismatch = true,
                                            mismatchDurationMs = now - Wails.NativeWatch.mismatchSince[serverId][nativeName],
                                        } })
                                    end
                                end
                            else
                                -- Values agree again — clear tracking so a NEW sustained mismatch
                                -- later is reported as its own episode.
                                if Wails.NativeWatch.mismatchSince[serverId] then Wails.NativeWatch.mismatchSince[serverId][nativeName] = nil end
                                if Wails.NativeWatch.mismatchReported[serverId] then Wails.NativeWatch.mismatchReported[serverId][nativeName] = nil end
                            end
                        end
                    end
                end
            end
        end
    end
end)

end -- native-watch scope

-- ===========================================================================
-- Remote console (ehemals stuff/server/console.lua)
--
-- Executes a command sent from the Panel via FXServer's ExecuteCommand native and reports back
-- a confirmation log entry over the existing log path (Console page). Arrives as a server push
-- (Panel -> FiveM), same generic downstream channel as WebRTC. ExecuteCommand gives no return
-- value / captured stdout, so this reports only that the command ran (or didn't), not its output.
-- ===========================================================================

AddEventHandler('wails:push:console:execute', function(capability, payloadJson)
    if not guardInternalEvent(capability, 'wails:push:console:execute') then return end
    local data = decodeJsonTable(payloadJson)
    if not data
        or type(data.command) ~= 'string'
        or #data.command < 1
        or #data.command > 1024
        or data.command:find('[%z\r\n]')
        or data.command:find('%S') == nil
    then
        logDev('console: bad execute payload')
        return
    end

    log(('Remote console: %s'):format(data.command))

    local execOk, execErr = pcall(function()
        trustedExecuteCommand(data.command)
    end)

    local logsJson = json.encode({
        {
            severity = execOk and 'info' or 'warning',
            category = 'Remote-Konsole',
            message = execOk and ('Command executed: %s'):format(data.command) or
                ('Command failed: %s (%s)'):format(data.command, tostring(execErr)),
        },
    })

    local result = callIngress(
        function(payload, requestId)
            ingress():wailsReportLogs(payload, requestId)
        end,
        10000,
        logsJson
    )

    if not result.ok then
        logDev('failed to report remote-console log: ' .. tostring(result.error or 'unknown error'))
    end
end)
