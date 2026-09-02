
-- ---------------------------------------------------------------------------
-- Exports for detections/other resources that want to log without banning
-- ---------------------------------------------------------------------------
exports('WailsLog', function(severity, category, message, playerName)
    local invokingResource = trustedGetInvokingResource()
    if not WailsSessionSecurityPrivate.integrationAuthorized(
        invokingResource,
        'wails.integration.log'
    ) then
        return false, 'resource_not_authorized'
    end
    if not WailsSessionSecurityPrivate.allowIntegrationRequest(
        invokingResource,
        'log',
        60,
        10000
    ) then
        return false, 'rate_limited'
    end
    if not ingress():wailsIsConnected() then return false, 'ingress_offline' end
    if severity ~= 'info' and severity ~= 'warning' and severity ~= 'detection' and severity ~= 'critical' then
        return false, 'invalid_severity'
    end
    if type(category) ~= 'string' or category == '' or type(message) ~= 'string' or message == '' then
        return false, 'invalid_log'
    end

    local logsJson = json.encode({
        {
            severity = severity,
            category = category:sub(1, 100),
            message = message:sub(1, 1000),
            playerName = type(playerName) == 'string' and playerName:sub(1, 100) or nil,
        },
    })

    local result = callIngress(
        function(payload, requestId)
            ingress():wailsReportLogs(payload, requestId)
        end,
        12000,
        logsJson
    )

    if not result.ok then
        logDev('failed to report log to ingress-api: ' .. tostring(result.error or 'unknown error'))
        return false, tostring(result.error or 'unknown_error')
    end
    return true
end)
