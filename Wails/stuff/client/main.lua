Wails = Wails or {}

Wails.SessionToken = nil
Wails.DetectionConfig = {} -- nothing enabled until the server relays real config from the Panel via wails:init

-- Routed through Wails.Native (see invoker.lua) rather than bare globals — a same-environment
-- tamper attempt that wraps/no-ops the bare TriggerServerEvent (a real, observed technique:
-- silently dropping calls whose event name matches a pattern) would otherwise neuter our own
-- reporting pipeline even with the invoker in place, since caching natives only helps the code
-- that actually uses the cached reference.
Wails.Native.RegisterNetEvent('wails:init')
Wails.Native.AddEventHandler('wails:init', function(token, config)
    Wails.SessionToken = token
    Wails.DetectionConfig = config
end)

--- Reports a confirmed detection to the server for validation + banning.
--- @param detectionType string one of the categories from CLAUDE.md (e.g. "Teleport", "NoClip")
--- @param reason string human-readable reason shown in the Panel's ban list
function Wails.Report(detectionType, reason)
    if not Wails.SessionToken then return end
    Wails.Native.TriggerServerEvent('wails:reportDetection', Wails.SessionToken, detectionType, reason)
end

--- Detections should check this before running their loop body, so a Panel-side toggle
--- (delivered at auth handshake) actually disables them without a resource restart.
function Wails.IsEnabled(detectionType)
    return Wails.DetectionConfig[detectionType] == true
end
