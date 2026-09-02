
-- ---------------------------------------------------------------------------
-- Continuous runtime re-verification (ported from the pre-rewrite project's auth.lua, which
-- re-ran its checks every 3-8s forever instead of only once at boot). Everything above only runs
-- once, at boot - a hook installed a few minutes into a session would never be caught otherwise.
-- Re-runs the checks already calibrated as safe to enforce directly, plus runExperimentalChecks
-- (still internally gated by ENFORCE_EXPERIMENTAL_CHECKS, so this is log-only for those until
-- that's flipped on).
--
-- Detection here and the actual ban report below are deliberately decoupled via a second thread on
-- its own randomized interval - matching the pre-rewrite project's separate detection/ban-delivery
-- threads - so the moment tamper is noticed can't be correlated with the moment the ban lands.
-- pendingTamperReason itself is declared much earlier in this file (right before reportServerTamper)
-- so the console-listener tripwire below can feed it too.
-- ---------------------------------------------------------------------------

-- Fast loop, matching the pre-rewrite project's 3-8s detection cadence (an earlier version of this
-- had the two intervals backwards - slow detection, fast reporting - which defeats the point).
CreateThread(function()
    while true do
        Wait(math.random(3000, 8000))

        local metaOk, metaReason = checkMetatables()
        local artifactOk, artifactReason = checkNoCrackToolArtifacts()
        local scriptsOk, scriptsReason = checkServerScriptAllowList()
        local clientScriptsOk, clientScriptsReason = checkClientScriptAllowList()

        if not metaOk then
            latchPendingServerTamper(metaReason)
        elseif not artifactOk then
            latchPendingServerTamper(artifactReason)
        elseif not scriptsOk then
            latchPendingServerTamper(scriptsReason)
        elseif not clientScriptsOk then
            latchPendingServerTamper(clientScriptsReason)
        end

        runExperimentalChecks()
    end
end)

-- Slow, randomized loop, matching the pre-rewrite project's 15-45s ban-delivery cadence - the
-- whole point of the decoupling is that this fires well after detection, on an interval detection
-- doesn't control.
CreateThread(function()
    while true do
        Wait(math.random(15000, 45000))
        if pendingTamperReason then
            local reason = pendingTamperReason
            pendingTamperReason = nil
            reportServerTamper(reason)
        end
    end
end)

-- ---------------------------------------------------------------------------
-- Health / compliance telemetry. Reports this server's version + a map of named self-check
-- results to the Panel (per-license status + the admin "how many servers healthy" aggregate).
-- `checks` is an OPEN map: add your own server-side self-checks / auth checks below and each shows
-- up per-license in the Panel and feeds the "passed all checks" aggregate automatically.
-- ---------------------------------------------------------------------------
local HEALTH_REPORT_INTERVAL_MS = 60000

local function buildHealthChecks()
    return {
        configLoaded = next(detectionConfig) ~= nil, -- Panel detection config received
        banListReady = banListLoaded,                 -- ban list successfully loaded from the Panel
    }
end

local function sendHealthReport()
    if not ingress():wailsIsConnected() then return false end
    local payload = json.encode({
        version = WAILS_VERSION,
        checks = buildHealthChecks(),
    })
    local result = callIngress(function(p, requestId)
        ingress():wailsReportHealth(p, requestId)
    end, 12000, payload)
    if not result.ok then
        logDev('health report failed: ' .. tostring(result.error or 'unknown error'))
        return false
    end
    return true
end

CreateThread(function()
    -- Synchronize with the real boot operation instead of guessing how long it needs. If the first
    -- refresh fails, the wrapper still settles the flag and the false result is reported at once.
    while not WailsSessionSecurityPrivate.initialBanListRefreshSettled do
        Wait(250)
    end
    while not sendHealthReport() do
        Wait(5000)
    end
    while true do
        Wait(HEALTH_REPORT_INTERVAL_MS)
        sendHealthReport()
    end
end)
