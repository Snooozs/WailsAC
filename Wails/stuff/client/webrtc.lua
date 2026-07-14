-- Client-side glue for live player spectate (multistream): thin relay between the NUI page
-- (web/ui.js — the actual WebRTC peer + WebGL capture) and the server
-- (stuff/server/webrtc.lua). This file never touches the WebRTC/WebGL logic itself, just moves
-- JSON both directions across the NUI boundary via SendNUIMessage/RegisterNUICallback.
--
-- Routed through Wails.Native (see invoker.lua) rather than bare globals/json — same reasoning
-- as main.lua's Wails.Report.

Wails.Native.RegisterNUICallback('webrtc_event', function(data, cb)
    Wails.Native.TriggerServerEvent('wails:webrtc:clientEvent', data.eventType, Wails.Native.json.encode(data.data))
    cb({ success = true })
end)

Wails.Native.RegisterNetEvent('wails:webrtc:startStream')
Wails.Native.AddEventHandler('wails:webrtc:startStream', function(dataJson)
    local ok, data = Wails.Native.pcall(Wails.Native.json.decode, dataJson)
    if not ok then return end
    Wails.Native.SendNUIMessage({ type = 'start_stream', data = { streamId = data.streamId, iceServers = data.iceServers } })
end)

Wails.Native.RegisterNetEvent('wails:webrtc:offer')
Wails.Native.AddEventHandler('wails:webrtc:offer', function(dataJson)
    local ok, data = Wails.Native.pcall(Wails.Native.json.decode, dataJson)
    if not ok then return end
    Wails.Native.SendNUIMessage({ type = 'webrtc_offer', data = { offer = data.offer, streamId = data.streamId } })
end)

Wails.Native.RegisterNetEvent('wails:webrtc:iceCandidate')
Wails.Native.AddEventHandler('wails:webrtc:iceCandidate', function(dataJson)
    local ok, data = Wails.Native.pcall(Wails.Native.json.decode, dataJson)
    if not ok then return end
    Wails.Native.SendNUIMessage({ type = 'webrtc_ice_candidate', data = { candidate = data.candidate, streamId = data.streamId } })
end)

Wails.Native.RegisterNetEvent('wails:webrtc:stopStream')
Wails.Native.AddEventHandler('wails:webrtc:stopStream', function(dataJson)
    local ok, data = Wails.Native.pcall(Wails.Native.json.decode, dataJson)
    if not ok then return end
    Wails.Native.SendNUIMessage({ type = 'stop_stream', data = { streamId = data.streamId } })
end)
