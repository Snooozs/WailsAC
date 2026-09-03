
local function handleSecureDetectionReport(src, body)
    if type(body) ~= 'table' then
        WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nMalformed encrypted detection report.\nPlease reconnect.'
        )
        return
    end

    local detectionType = body.detectionType
    local reason = body.reason
    local reportId = normalizeDetectionReportId(body.reportId)
    local reportRevision = tonumber(body.configRevision)
    if not reportId
        or type(detectionType) ~= 'string'
        or #detectionType == 0
        or #detectionType > 64
        or type(reason) ~= 'string'
        or #reason == 0
        or #reason > 512
        or not reportRevision
        or reportRevision ~= math.floor(reportRevision)
        or reportRevision < 1
        or reportRevision > 1000000000000
    then
        WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nMalformed encrypted detection report.\nPlease reconnect.'
        )
        return
    end

    -- The encrypted lane authenticates the current session, but the public client API still chooses
    -- this free-form reason. Concrete runtime mutations use the fixed-code heartbeat tamper field
    -- and its server allowlist. A legacy/arbitrary AntiCheatTamper report is therefore contained and
    -- disconnected, never persisted by default.
    if detectionType == 'AntiCheatTamper' then
        logPlayerDev(
            src,
            ('disconnecting %s after legacy secure AntiCheatTamper report: %s'):format(
                tostring(src),
                WailsSessionSecurityPrivate.boundedPublicDiagnostic(reason, 160)
            )
        )
        WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nClient protection reported an unsafe runtime state.\nPlease reconnect.'
        )
        return
    end

    if detectionType ~= 'AntiCheatTamper' and not isClientDetectionReady(src) then
        logPlayerDev(src, 'ignoring detection report from ' .. src .. ': client heartbeat initialization incomplete')
        return
    end
    if not allowRequest(src, 'detection') then
        logPlayerDev(src, 'rate-limited detection report from ' .. src)
        return
    end

    if reportRevision > WailsSessionSecurityPrivate.detectionConfigRevision then
        WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nClient protection policy is invalid.\nPlease reconnect.'
        )
        return
    end

    local reportConfig = WailsSessionSecurityPrivate.resolveDetectionConfig(
        reportRevision,
        detectionConfig
    )
    if not reportConfig then
        -- No ACK until an exact policy revision admitted the report. Otherwise the client clears
        -- its durable witness even though the server deliberately refused to persist/enforce it.
        WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nClient protection policy changed during a report.\nPlease reconnect.'
        )
        return
    end

    local alwaysOnReport = WailsSessionSecurityPrivate.isAlwaysOnClientReport(detectionType)
    if not alwaysOnReport and reportConfig[detectionType] ~= true then
        -- A disabled/unknown type proves a mixed or invalid policy session, but not its cause.
        -- Replace the session; never convert protocol drift into a permanent player record.
        logPlayerDev(src, 'disconnecting ' .. src .. ': disabled/unknown detection type ' .. tostring(detectionType))
        WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nClient protection policy is invalid.\nPlease reconnect.'
        )
        return
    end

    -- Keep transport, readiness, rate-limit and policy validation authoritative even for ACE
    -- holders. Only the final gameplay enforcement is bypassed; self-protection remains always-on.
    if not alwaysOnReport and WailsSessionSecurityPrivate.hasGameplayBypass(src, detectionType) then
        acknowledgeDurableDetectionReport(src, reportId)
        return
    end
    -- Client-side action grants are not a permission bit. The local detector always reports; only
    -- this server-owned grant window may suppress the policy-valid report.
    if not alwaysOnReport
        and WailsSessionSecurityPrivate.hasClientReportActionWindow(src, detectionType)
    then
        acknowledgeDurableDetectionReport(src, reportId)
        return
    end

    -- Structurally identical to the Teleport and AntiVehicleGodmode branches below: a client
    -- witness that the server can check against its own OneSync view, or against a bounded witness
    -- the client could not mint without an instrumented resource actually replacing the ped.
    -- Same unreachable-grant problem as AntiPedModelChange below, one category over: SetNuiFocus
    -- is client-only, so `hasGrant('ui')` can never be true for a menu and every legitimate one
    -- would otherwise be a ban. The witness is the only escape and it is bounded; a focus taken by
    -- something the installer never instrumented still reports, which is the whole point of the
    -- detection, so this stays fail-open only for resources Wails can actually see.
    if detectionType == 'AntiNuiFocus'
        and WailsSessionSecurityPrivate.consumeClientNuiFocusWitness(src)
    then
        logPlayerDev(src, 'client AntiNuiFocus report suppressed: an instrumented resource announced SetNuiFocus')
        acknowledgeDurableDetectionReport(src, reportId)
        return
    end

    if detectionType == 'AntiPedModelChange' then
        local suppressed, why = WailsSessionSecurityPrivate.pedModelReportSuppressed(src)
        if suppressed then
            logPlayerDev(src, 'client AntiPedModelChange report suppressed: ' .. tostring(why))
            acknowledgeDurableDetectionReport(src, reportId)
            return
        end
    end

    -- A client-side coordinate delta is useful evidence, but it cannot distinguish a cheat from
    -- a legitimate cutscene or a client-only framework teleport reliably enough to persist a ban.
    -- Keep the candidate visible in dev logs and ACK its durable client witness; the independent
    -- OneSync movement sampler below is the enforcement authority and requires repeated,
    -- server-observed displacement outside a server-issued movement grant.
    if detectionType == 'Teleport' then
        logPlayerDev(
            src,
            ('client Teleport candidate (awaiting server corroboration): %s'):format(
                WailsSessionSecurityPrivate.boundedPublicDiagnostic(reason, 160)
            )
        )
        acknowledgeDurableDetectionReport(src, reportId)
        return
    end

    -- Vehicle godmode is reported from a client-side damage flag, which a hooked native can lie
    -- about in either direction. Corroborate it over OneSync before it can ever become a ban: the
    -- server reads the occupied vehicle's own health, and a vehicle that has visibly taken damage
    -- contradicts the claim that it cannot be damaged. Same shape as the Teleport branch above -
    -- the client witness stays visible in dev logs and its durable record is acknowledged either
    -- way, but only a server-observed state may persist a record.
    if detectionType == 'AntiVehicleGodmode' then
        local corroborated = false
        local observedEngine, observedBody = nil, nil
        local pedOk, ped = trustedPcall(GetPlayerPed, src)
        if pedOk and type(ped) == 'number' and ped ~= 0 then
            local vehicleOk, vehicle = trustedPcall(GetVehiclePedIsIn, ped, false)
            if vehicleOk and type(vehicle) == 'number' and vehicle ~= 0 then
                local engineOk, engine = trustedPcall(GetVehicleEngineHealth, vehicle)
                local bodyOk, body = trustedPcall(GetVehicleBodyHealth, vehicle)
                if engineOk and type(engine) == 'number' and engine == engine
                    and bodyOk and type(body) == 'number' and body == body
                then
                    observedEngine, observedBody = engine, body
                    -- Undamaged in the server's own view. A godmode vehicle stays pinned at full
                    -- health through collisions; a genuinely driven one does not.
                    corroborated = engine >= 999.0 and body >= 999.0
                end
            end
        end
        if not corroborated then
            logPlayerDev(
                src,
                ('client AntiVehicleGodmode candidate without OneSync corroboration (engine %s, body %s): %s'):format(
                    tostring(observedEngine),
                    tostring(observedBody),
                    WailsSessionSecurityPrivate.boundedPublicDiagnostic(reason, 160)
                )
            )
            acknowledgeDurableDetectionReport(src, reportId)
            return
        end
        reason = ('%s (server-observed engine %.1f, body %.1f)'):format(
            reason, observedEngine, observedBody
        )
    end

    -- AntiCheatTamper returned through the unconditional containment branch above. The shared
    -- self-protection set is admitted independently of customer policy; all other types need config.
    reportAndBanPlayer(
        src,
        detectionType,
        reason,
        false,
        function()
            acknowledgeDurableDetectionReport(src, reportId)
        end
    )
end

-- handleNativeProvenanceObservation / native_provenance_observation REMOVED 2026-07-25 along with
-- client.lua's checkNativeProvenance - debug.getinfo(fn,'S').what == 'C' can never be true for any
-- named FiveM native on real FXServer (every one, including framework calls like GetGameTimer, is a
-- generated Lua wrapper around Citizen.InvokeNative - confirmed against the real local
-- citizen/scripting/lua/natives_server.lua), so the check had no possible true-positive case. See
-- client.lua's removal note for the full incident.

local secureMessageHandlers = {
    transport_ready = function(src)
        handleSecureTransportReady(src)
    end,
    detection_report = function(src, body)
        handleSecureDetectionReport(src, body)
    end,
}

AddEventHandler('wails:transport:v2:message', function(capability, src, messageType, bodyJson, metaJson)
    if not guardInternalEvent(capability, 'wails:transport:v2:message') then return end
    src = tonumber(src)
    if not src or GetPlayerName(src) == nil or not sessionTokens[src] then return end
    if type(messageType) ~= 'string' or type(bodyJson) ~= 'string' or type(metaJson) ~= 'string' then return end

    local bodyOk, body = pcall(json.decode, bodyJson)
    local metaOk, meta = pcall(json.decode, metaJson)
    local state = transportWatch[src]
    if not state or state.banning then return end
    if not metaOk
        or type(meta) ~= 'table'
        or meta.sessionId ~= state.transportSessionId
        or meta.epoch ~= state.transportSessionEpoch
        or state.connectionEpoch ~= WailsSessionSecurityPrivate.connectionEpochs[src]
    then
        logPlayerDev(src, 'ignored stale secure-transport message for a replaced connection')
        return
    end
    if not bodyOk or type(body) ~= 'table' or not metaOk or type(meta) ~= 'table' then
        disconnectForTransportProtocolFault(src, state, 'invalid internal message')
        return
    end

    local handler = secureMessageHandlers[messageType]
    if not handler then
        disconnectForTransportProtocolFault(src, state, 'unknown internal message type')
        return
    end
    handler(src, body, meta)
end)

-- Fired when the first client admission pass cannot establish a trustworthy runtime. This event
-- intentionally exists before session credentials do, so it can only reject the connection; it
-- must never write a durable player ban.
RegisterServerEvent('wails:bootstrapCompromised')
AddEventHandler('wails:bootstrapCompromised', function(primitiveName)
    local src = source
    local primitive = WailsSessionSecurityPrivate.boundedPublicDiagnostic(primitiveName, 96)
    -- This is a pre-session, client-authored capability/metadata diagnostic. It can reject an
    -- untrusted runtime, but it cannot distinguish injection from Cfx/Luraph contract drift.
    logPlayerDev(src, 'rejecting client bootstrap for ' .. src .. ': ' .. primitive)
    WailsSessionSecurityPrivate.disconnectClientSession(
        src,
        ('[WailsAC]\nClient runtime could not be admitted (%s).\nPlease reconnect.'):format(primitive)
    )
end)

-- Early static carrier for post-bootstrap findings. It isolates immediately; durable action waits
-- for the authenticated heartbeat copy and the server-side hard-context allowlist.
RegisterServerEvent('wails:nativeTampered')
AddEventHandler('wails:nativeTampered', function(context, key)
    local src = source
    -- This public/static event is only an early containment carrier. Any client resource can emit
    -- it for its own connection; the independently authenticated heartbeat is the authority for
    -- classifying a fixed finding as durable mutation evidence or reconnect-only ambiguity.
    local summary
    if context == 'aggregate' and type(key) == 'string' then
        summary = WailsSessionSecurityPrivate.boundedPublicDiagnostic(key, 220)
            :gsub('[^%w%._:%-,]', '?')
        if summary == '' then summary = 'empty-aggregate' end
    else
        summary = ('invalid-report:%s:%s'):format(
            WailsSessionSecurityPrivate.boundedPublicDiagnostic(context, 48),
            WailsSessionSecurityPrivate.boundedPublicDiagnostic(key, 128)
        )
    end
    logPlayerDev(src, ('legacy native-tamper carrier from %s: %s'):format(tostring(src), summary))
    if not heartbeatContainment.isolate(src) then
        WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nClient integrity isolation failed.\nPlease reconnect.'
        )
    end
end)

-- A wrapped client thread error proves only that this build/runtime failed, not that the player
-- caused it. Accept the diagnostic exclusively from the current token + transport identity, keep
-- the player isolated and replace the session. Turning an ordinary Lua bug into a durable ban made
-- rollout regressions indistinguishable from an explicit tamper witness.
RegisterServerEvent('wails:scriptError')
AddEventHandler('wails:scriptError', function(
    sourceLabel,
    message,
    token,
    transportSessionId,
    transportSessionEpoch
)
    local src = source
    if not WailsSessionSecurityPrivate.matchesCurrentPublicSession(
        src,
        token,
        transportSessionId,
        transportSessionEpoch
    ) then
        return
    end
    local detail = ('%s: %s'):format(
        WailsSessionSecurityPrivate.boundedPublicDiagnostic(sourceLabel, 64),
        WailsSessionSecurityPrivate.boundedPublicDiagnostic(message, 152)
    )
    logPlayerWarn(src, ('authenticated client runtime fault for %s: %s'):format(tostring(src), detail))
    WailsSessionSecurityPrivate.disconnectClientSession(
        src,
        '[WailsAC]\nClient protection runtime failed.\nPlease reconnect.'
    )
end)

-- Wails live-console command surface. RegisterCommand output is visible in the host console, but
-- ExecuteCommand cannot capture stdout for the Panel's remote console. Every response therefore
-- also travels over the existing authenticated log path under the `Wails Command` category.
WailsSessionSecurityPrivate.writeCommandOutput = function(lines, severity)
    if type(lines) == 'string' then lines = { lines } end
    if type(lines) ~= 'table' or #lines < 1 or #lines > 12 then return false end
    severity = severity == 'warning' and 'warning' or 'info'
    local entries = {}
    for index = 1, #lines do
        local line = tostring(lines[index]):gsub('[%z\r\n]', ' ')
        if #line > 512 then line = line:sub(1, 512) end
        if severity == 'warning' then logWarn(line) else log(line) end
        entries[#entries + 1] = {
            severity = severity,
            category = 'Wails Command',
            message = line,
        }
    end
    local encodeOk, payload = pcall(json.encode, entries)
    if not encodeOk or type(payload) ~= 'string' then return false end
    CreateThread(function()
        if not ingress():wailsIsConnected() then return end
        local result = callIngress(function(logsJson, requestId)
            ingress():wailsReportLogs(logsJson, requestId)
        end, 10000, payload)
        if not result.ok then
            logDev('failed to publish wails command output: ' .. tostring(result.error))
        end
    end)
    return true
end
