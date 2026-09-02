
    local function handleSoundExploit(sender, data)
        sender = validPlayer(sender)
        if not sender or not activeFor(sender, 'AntiSoundExploits') or type(data) ~= 'table' then return end
        if aggregateRateExceeded(sender, 'sound', 180) then
            CancelEvent()
            return
        end
        local now = GetGameTimer()
        local signature = table.concat({
            tostring(data.soundId),
            tostring(data.networkId),
            tostring(data.nameHash),
            tostring(data.entityNetId),
        }, ':')
        local previous = soundDedup[sender]
        if previous and previous.signature == signature
            and WailsSessionSecurityPrivate.timerElapsed(now, previous.at) <= 75
        then
            return
        end
        soundDedup[sender] = { signature = signature, at = now }
        local exceeded, count = exceedsRate(sender, 'sound', 20, 5000)
        if exceeded then
            CancelEvent()
            ban(sender, 'AntiSoundExploits', ('Created %d networked sounds in five seconds'):format(count))
        end
    end
    AddEventHandler('startNetworkedSoundEvent', handleSoundExploit)
    AddEventHandler('playSoundEvent', handleSoundExploit)

    local function handleBombVehicle(sender, data)
        sender = validPlayer(sender)
        if not sender or not activeFor(sender, 'AntiBombVehicles') then return end
        if WailsSessionSecurityPrivate.hasActionGrant(sender, 'entity') then return end
        CancelEvent()
        local exceeded, count = exceedsRate(sender, 'bomb-vehicle', 2, 5000)
        if exceeded then
            ban(sender, 'AntiBombVehicles', ('Repeated vehicle phone-explosion request %d times'):format(count))
        end
    end
    AddEventHandler('requestPhoneExplosionEvent', handleBombVehicle)
    AddEventHandler('WS_wails_requestPhoneExplosionEvent', handleBombVehicle)

    local function handleRagdollExploit(sender, data)
        sender = validPlayer(sender)
        if not sender or not activeFor(sender, 'AntiRagdollExploit') then return end
        if WailsSessionSecurityPrivate.hasActionGrant(sender, 'entity') then return end
        CancelEvent()
        local exceeded, count = exceedsRate(sender, 'ragdoll-request', 2, 5000)
        if exceeded then
            ban(sender, 'AntiRagdollExploit', ('Repeated remote ragdoll request %d times'):format(count))
        end
    end
    AddEventHandler('ragdollRequestEvent', handleRagdollExploit)
    AddEventHandler('WS_wails_ragdollRequestEvent', handleRagdollExploit)

    local function handleEntityStateChange(sender, data)
        if type(data) ~= 'table' or data.stateChangeName ~= 'SetExclusiveDriver'
        then
            return
        end
        sender = validPlayer(sender)
        if not sender or not activeFor(sender, 'AntiRequestControl') then return end
        if WailsSessionSecurityPrivate.hasActionGrant(sender, 'entity') then return end
        CancelEvent()
        local exceeded, count = exceedsRate(sender, 'exclusive-driver', 2, 5000)
        if exceeded then
            ban(sender, 'AntiRequestControl', ('Repeated exclusive-driver state change %d times'):format(count))
        end
    end
    AddEventHandler('scriptEntityStateChangeEvent', handleEntityStateChange)
    AddEventHandler('WS_wails_scriptEntityStateChangeEvent', handleEntityStateChange)

    local function checkChatCrashPayload(sender, message)
        if type(message) ~= 'string' then return end
        sender = validPlayer(sender)
        if not sender or not activeFor(sender, 'ChatCrashPayload') then return end
        local lowered = string.lower(message)
        local fragments = WailsSessionSecurityPrivate.legacyDetectionPolicy.ChatPayloadFragments
        if type(fragments) ~= 'table' or #fragments == 0 then fragments = { '<', 'img', 'src' } end
        for index = 1, #fragments do
            if not lowered:find(string.lower(fragments[index]), 1, true) then return end
        end
        CancelEvent()
        ban(sender, 'ChatCrashPayload', 'Legacy chat crash/XSS payload was blocked')
    end
    AddEventHandler('chatMessage', function(sender, _, message)
        checkChatCrashPayload(sender, message)
    end)
    RegisterNetEvent('3dme:shareDisplay')
    AddEventHandler('3dme:shareDisplay', function(message)
        checkChatCrashPayload(source, message)
    end)

    AddEventHandler('playerDropped', function(reason)
        local src = tonumber(source)
        if not src then return end
        local snapshot = dropSnapshots[src]
        if detectionConfig.SuspiciousDropReason == true
            and type(reason) == 'string'
        then
            local suspicious = false
            local loweredReason = string.lower(reason)
            local suspiciousReasons = WailsSessionSecurityPrivate.legacyDetectionPolicy.SuspiciousDropReasons
            if type(suspiciousReasons) == 'table' then
                for index = 1, #suspiciousReasons do
                    local candidate = string.lower(suspiciousReasons[index])
                    if #candidate > 0 and loweredReason:find(candidate, 1, true) then
                        suspicious = true
                        break
                    end
                end
            end
            if suspicious and snapshot and snapshot.suspiciousDropBypass ~= true then
                WailsSessionSecurityPrivate.stageDisconnectedBan(
                    snapshot,
                    'SuspiciousDropReason',
                    'Legacy malicious disconnect reason: ' .. reason
                )
            end
        end
        dropSnapshots[src] = nil
        clearPlayerState(src)
    end)
