
-- ---------------------------------------------------------------------------
-- Result delivery from ingress.js (see stuff/server/ingress.js header for why):
-- exported functions do NOT hand back a promise for Citizen.Await() — that bridge
-- was confirmed unreliable even for genuinely resolved promises that settle across
-- tick boundaries (network I/O). Instead every call gets a requestId, and ingress.js
-- delivers the result via TriggerEvent('wails:internal:result', requestId, json)
-- once it's ready. This pairs it with a promise.new() so call sites can keep
-- awaiting synchronously via Citizen.Await(), just on our own promise instead of
-- the export's.
-- ---------------------------------------------------------------------------
local pendingRequests = {} -- [requestId] = promise
local nextRequestId = 0

local function newRequestId()
    nextRequestId = nextRequestId + 1
    return ('r%d'):format(nextRequestId)
end

--- Calls `exportFn(...args, requestId)` and waits for the resource-local promise.
--- a result for that requestId. Always returns a plain { ok, ... } table, never nil — on
--- timeout, returns { ok = false, error = 'timeout' } itself instead of leaving the caller to
--- guess what a nil result meant.
local function callIngress(exportFn, timeoutMs, ...)
    local requestId = newRequestId()

    -- `...` isn't the last item in the exportFn(...) call below (requestId follows it), and Lua
    -- truncates a mid-expression `...` to one value — so it has to be captured into a
    -- table + explicit count first, or multi-arg calls (e.g. heartbeat's 4 args) would silently
    -- lose everything after the first vararg.
    local argCount = select('#', ...)
    local args = { ... }
    args[argCount + 1] = requestId

    local p = promise.new()
    pendingRequests[requestId] = p
    exportFn(table.unpack(args, 1, argCount + 1))

    Citizen.SetTimeout(timeoutMs, function()
        if pendingRequests[requestId] then
            pendingRequests[requestId] = nil
            p:resolve({ ok = false, error = 'timeout waiting for ingress.js result' })
        end
    end)

    return Citizen.Await(p)
end

-- Exposed on the Wails global so later blocks (live-state, webrtc, console) can reuse this exact
-- requestId/TriggerEvent pattern instead of duplicating it — required per CLAUDE.md.
-- Later sections are part of this same fused chunk and use the private lexical functions directly.

AddEventHandler('wails:internal:result', function(capability, requestId, resultJson)
    if not isTrustedInternalEvent(capability) then
        logDev('blocked untrusted wails:internal:result event')
        return
    end
    local p = pendingRequests[requestId]
    if not p then return end -- already timed out, or a stray/duplicate delivery
    pendingRequests[requestId] = nil
    local ok, decoded = pcall(json.decode, resultJson)
    p:resolve(ok and decoded or { ok = false, error = 'bad result JSON: ' .. tostring(resultJson) })
end)

AddEventHandler('wails:internal:fatal', function(capability, reason)
    if not isTrustedInternalEvent(capability) then return end
    local lock = WailsSessionSecurityPrivate.lockProtectionGate
    if type(lock) == 'function' then
        lock(tostring(reason or 'ingress runtime fault'), true)
    end
end)

-- Best-effort, not security-critical (unlike bans): a lost batch on a failed flush just means
-- staff see a gap in diagnostic history, not a missed detection. Buffer is only cleared on a
-- successful flush - see pushDevLog's own comment on why a failed attempt keeps the entries.
local function flushPlayerDevLogBuffer(playerLicense)
    local buffer = DEVLOG_STATE.playerBuffers[playerLicense]
    if not buffer or #buffer.entries == 0 or DEVLOG_STATE.playerFlushInFlight[playerLicense] or not ingress():wailsIsConnected() then return end
    DEVLOG_STATE.playerFlushInFlight[playerLicense] = true

    CreateThread(function()
        -- Copy the current prefix. New entries can arrive while the ingress request awaits and
        -- must remain queued for the next authenticated live_state frame.
        local batchCount = #buffer.entries
        local batch = {}
        for index = 1, batchCount do batch[index] = buffer.entries[index] end
        local encodeOk, batchJson = pcall(json.encode, batch)
        if encodeOk then
            local result = callIngress(
                function(payload, scope, license, playerName, requestId)
                    ingress():wailsReportDevLogs(payload, scope, license, playerName, requestId)
                end,
                12000,
                batchJson,
                'PLAYER',
                buffer.playerLicense,
                buffer.playerName
            )
            if result.ok then
                for _ = 1, batchCount do table.remove(buffer.entries, 1) end
                if #buffer.entries == 0 then
                    DEVLOG_STATE.playerBuffers[playerLicense] = nil
                    DEVLOG_STATE.playerBufferCount = DEVLOG_STATE.playerBufferCount - 1
                end
            end
        end
        DEVLOG_STATE.playerFlushInFlight[playerLicense] = nil
    end)
end

local function flushPlayerDevLogForSource(src)
    local playerLicense = DEVLOG_STATE.playerLicenseBySource[tonumber(src)] or GetPlayerIdentifierByType(src, 'license')
    if type(playerLicense) == 'string' then flushPlayerDevLogBuffer(playerLicense) end
end

local DEVLOG_FLUSH_INTERVAL_MS = 30000
CreateThread(function()
    while true do
        Wait(DEVLOG_FLUSH_INTERVAL_MS)
        if #DEVLOG_STATE.serverBuffer > 0 and ingress():wailsIsConnected() then
            local batch = {}
            for index, entry in ipairs(DEVLOG_STATE.serverBuffer) do batch[index] = entry end
            local encodeOk, batchJson = pcall(json.encode, batch)
            if encodeOk then
                local result = callIngress(
                    function(payload, requestId)
                        ingress():wailsReportDevLogs(payload, 'SERVER', nil, nil, requestId)
                    end,
                    12000,
                    batchJson
                )
                if result.ok then
                    -- Only drop entries this exact flush actually sent - pushDevLog may have
                    -- appended more to the server buffer while callIngress was awaiting the response.
                    for _ = 1, #batch do table.remove(DEVLOG_STATE.serverBuffer, 1) end
                end
            else
                -- Can't buffer this failure into the server buffer itself (json.encode failing on the
                -- buffer's own contents would risk looping) - local console only.
                logDev('failed to encode devlog batch for flush')
            end
        end
    end
end)

local function lockProtectionGate(reason, hard)
    reason = tostring(reason or 'unknown reason')
    if hard == true and not WailsSessionSecurityPrivate.protectionHardLockReason then
        WailsSessionSecurityPrivate.protectionHardLockReason = reason
    end
    local wasOpen = protectionGateOpen
    protectionGateOpen = false
    -- Log once per lockdown episode (not on every call while already locked) so a flapping
    -- connection doesn't spam the console, but the operator ALWAYS sees why players got dropped —
    -- previously `reason` was accepted and silently discarded, making a real outage invisible.
    if wasOpen or not protectionLockdownAnnounced then
        protectionLockdownAnnounced = true
        logWarn('Protection gate closed: ' .. reason)
    end

    -- Do not leave already-connected players on an unprotected server. This also handles a
    -- resource that was started after players had already joined.
    for _, playerId in ipairs(GetPlayers()) do
        local src = tonumber(playerId)
        if src then
            local state = transportWatch[src]
            if state then state.banning = true end
            DropPlayer(src, '[WailsAC] Server protection is temporarily unavailable. Please try again shortly.')
        end
    end
end
WailsSessionSecurityPrivate.lockProtectionGate = lockProtectionGate

-- WaveShield refuses to run with client-side NPC suppression while OneSync Population remains
-- enabled. Mirror that fail-closed prerequisite, but stop only this resource rather than the
-- entire FXServer. `onesync_population` defaults to true when absent, so every value other than
-- the explicit server.cfg setting `false` is rejected.
WailsSessionSecurityPrivate.enforceNpcPopulationRequirement = function(policy)
    if type(policy) ~= 'table' or policy.DisableNPCPopulation ~= true then return true end

    local populationState = string.lower(tostring(GetConvar('onesync_population', 'true')))
    if populationState == 'false' then return true end

    local reason = 'DisableNPCPopulation requires onesync_population false'
    lockProtectionGate(reason, true)
    logWarn('Wails is stopping because DisableNPCPopulation is enabled but OneSync Population is still active.')
    logWarn('Add this line before "ensure Wails" in server.cfg, then restart FXServer:')
    logWarn('  set onesync_population false')
    local stopped = trustedPcall(StopResource, resourceName)
    if not stopped then
        logWarn('Wails could not stop itself automatically; protection remains hard-locked.')
    end
    return false
end
