
    AddEventHandler('clearPedTasksEvent', function(sender, data)
        if type(data) ~= 'table' then return end
        sender = validPlayer(sender)
        if not sender or not activeFor(sender, 'AntiClearTasks') then return end
        local owner = foreignPlayerPed(sender, data.pedId)
        if not owner then return end
        CancelEvent()
        ban(sender, 'AntiClearTasks', ('Attempted to clear player %s tasks'):format(tostring(owner)))
    end)

    AddEventHandler('giveWeaponEvent', function(sender, data)
        sender = validPlayer(sender)
        if not sender or type(data) ~= 'table' then return end
        local ped = type(data.pedId) == 'number' and NetworkGetEntityFromNetworkId(data.pedId) or 0
        local owner = ped ~= 0 and DoesEntityExist(ped) and IsPedAPlayer(ped)
            and NetworkGetEntityOwner(ped) or nil
        if owner and WailsSessionSecurityPrivate.hasActionGrant(owner, 'weapon') then return end
        if owner == tonumber(sender) and activeFor(sender, 'AntiWeaponSpawner') then
            CancelEvent()
            return ban(sender, 'AntiWeaponSpawner', 'Attempted to give a weapon to the sender ped: ' .. tostring(data.weaponType))
        end
        if not activeFor(sender, 'GiveWeapon') then return end
        owner = foreignPlayerPed(sender, data.pedId)
        if not owner then return end
        CancelEvent()
        ban(sender, 'GiveWeapon', ('Attempted to give weapon %s to player %s'):format(
            tostring(data.weaponType), tostring(owner)
        ))
    end)

    local function handleRemoveWeapon(sender, data)
        if type(data) ~= 'table' then return end
        sender = validPlayer(sender)
        if not sender or not activeFor(sender, 'AntiRemoveWeapons') then return end
        local owner = foreignPlayerPed(sender, data.pedId)
        if not owner then return end
        CancelEvent()
        ban(sender, 'AntiRemoveWeapons', ('Attempted to remove a weapon from player %s'):format(tostring(owner)))
    end
    AddEventHandler('removeWeaponEvent', handleRemoveWeapon)
    AddEventHandler('removeAllWeaponsEvent', handleRemoveWeapon)
