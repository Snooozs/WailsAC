-- test script für detections die sich um weapons drehen.
-- der server trigger muss bevor es ins anticheat implementiert wird in den heartbeat implementiert werden
-- damit es nicht bypassable ist oder wir unnötige extra sachen haben die wir nicht brauchen




CreateThread(function()
    while true do
        Wait(1000)
        







        local ZeugDassWirSendenMuessen = {
            ["GetSelectedPedWeapon"] = GetSelectedPedWeapon(PlayerPedId()),
            ["GetAmmoInPedWeapon"] = GetAmmoInPedWeapon(PlayerPedId(), GetSelectedPedWeapon(PlayerPedId())),
        }



        TriggerServerEvent("weapon_event_server", ZeugDassWirSendenMuessen)
    end
end)

