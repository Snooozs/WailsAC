-- test script für detections die sich um weapons drehen.

local info = {
    client = nil,
    server = {
        ["weapon"] = nil,
        ["ammo"] = nil,
    },
}

RegisterNetEvent("weapon_event_server", function(info_client)
    info.client = info_client
end)

CreateThread(function()
    while true do
        Wait(1000)


    end
end)