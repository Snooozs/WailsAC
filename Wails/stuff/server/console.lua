-- Remote console: executes a command sent from the Panel via FXServer's own ExecuteCommand
-- native (a real, documented native — unlike the multistream GameView hook, nothing
-- reverse-engineered here) and reports back a confirmation log entry over the existing
-- log-reporting path so it shows up live in the Panel's Console page.
--
-- Arrives as a server push (Panel -> FiveM), same generic downstream channel already built for
-- WebRTC signaling (see stuff/server/webrtc.lua's header) — no ingress.js/ws.ts changes needed,
-- that plumbing is generic, not WebRTC-specific.
--
-- FXServer's ExecuteCommand doesn't give us a return value or captured stdout for an arbitrary
-- command, so this can't echo the command's actual output back to the Panel — only that it ran
-- (or didn't). Capturing real output would need hooking the console print stream, a separate,
-- larger piece of work.

AddEventHandler('wails:push:console:execute', function(payloadJson)
    local ok, data = pcall(json.decode, payloadJson)
    if not ok or not data.command then
        print(('^1[Wails]^7 console: bad execute payload: %s'):format(tostring(data)))
        return
    end

    print(('^3[Wails]^7 Remote console: executing "%s"'):format(data.command))
    local execOk, execErr = pcall(function()
        ExecuteCommand(data.command)
    end)

    local logsJson = json.encode({
        {
            severity = execOk and 'info' or 'warning',
            category = 'Remote-Konsole',
            message = execOk
                and ('Befehl ausgeführt: %s'):format(data.command)
                or ('Befehl fehlgeschlagen: %s (%s)'):format(data.command, tostring(execErr)),
        },
    })

    local result = Wails.CallIngress(
        function(payload, requestId) Wails.Ingress():wailsReportLogs(payload, requestId) end,
        10000,
        logsJson
    )
    if not result.ok then
        print(('^1[Wails]^7 Failed to report remote-console log: %s'):format(result.error or 'unknown error'))
    end
end)
