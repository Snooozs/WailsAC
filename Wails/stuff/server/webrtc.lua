-- Server-side relay for live player spectate (multistream): forwards WebRTC signaling both
-- directions between the Panel and a specific player's NUI. Two directions:
--
-- FiveM -> Panel (request/reply, uses the existing Wails.CallIngress pattern): the target
-- player's client answers/reports via 'wails:webrtc:clientEvent' (see stuff/client/webrtc.lua),
-- relayed here to ingress-api's wailsSyncWebrtcEvent export.
--
-- Panel -> FiveM (server push, no request preceded it): ingress.js forwards unsolicited
-- messages from the Panel via TriggerEvent('wails:push:<type>', ...) — see ingress.js's
-- onmessage handler. Each is targeted at one specific player (data.playerId), never broadcast.

local function relayToTargetPlayer(payloadJson, clientEventName)
    local ok, data = pcall(json.decode, payloadJson)
    if not ok then
        print(('^1[Wails]^7 webrtc: bad push payload for %s: %s'):format(clientEventName, tostring(data)))
        return
    end

    local playerId = tonumber(data.playerId)
    if not playerId then
        print(('^1[Wails]^7 webrtc: push for %s missing a valid playerId'):format(clientEventName))
        return
    end

    TriggerClientEvent(clientEventName, playerId, json.encode(data))
end

AddEventHandler('wails:push:webrtc:start_stream_request', function(payloadJson)
    relayToTargetPlayer(payloadJson, 'wails:webrtc:startStream')
end)

AddEventHandler('wails:push:webrtc:offer', function(payloadJson)
    relayToTargetPlayer(payloadJson, 'wails:webrtc:offer')
end)

AddEventHandler('wails:push:webrtc:ice_candidate_remote', function(payloadJson)
    relayToTargetPlayer(payloadJson, 'wails:webrtc:iceCandidate')
end)

AddEventHandler('wails:push:webrtc:stop_stream', function(payloadJson)
    relayToTargetPlayer(payloadJson, 'wails:webrtc:stopStream')
end)

RegisterServerEvent('wails:webrtc:clientEvent')
AddEventHandler('wails:webrtc:clientEvent', function(eventType, dataJson)
    local ok, data = pcall(json.decode, dataJson)
    if not ok then
        print(('^1[Wails]^7 webrtc: bad client event payload (%s): %s'):format(eventType, tostring(data)))
        return
    end

    local payload = json.encode({
        eventType = eventType,
        streamId = data.streamId,
        data = data,
    })

    local result = Wails.CallIngress(
        function(payloadJson, requestId) Wails.Ingress():wailsSyncWebrtcEvent(payloadJson, requestId) end,
        10000,
        payload
    )
    if not result.ok then
        print(('^1[Wails]^7 Failed to relay WebRTC client event (%s): %s'):format(eventType, result.error or 'unknown error'))
    end
end)
