    Trusted.InstalledInjectionFindings = {
        injected = 'Player tried to use code injection (V154): %s',
        ['forged-file'] = 'Player tried to use code injection (V155): %s',
        ['forged-line'] = 'Player tried to use code injection (V156): %s',
        ['forged-function'] = 'Player tried to use code injection (V157): %s',
        ['forged-callsite'] = 'Player tried to use code injection (V158): %s',
    }
    function Trusted.admitInstalledInjectionReport(invokingResource, allowGuard)
        local markerOk, marker = Trusted.pcall(
            protectedDynamicFunctions.GetResourceMetadata,
            invokingResource,
            'wails_shared_integration',
            0
        )
        local guardMarker = allowGuard == true and marker == 'guard' and invokingResource == 'monitor'
        if not markerOk or marker ~= '6' and not guardMarker then return false end
        local stateOk, resourceState = Trusted.pcall(protectedDynamicFunctions.GetResourceState, invokingResource)
        if not stateOk or resourceState ~= 'started' and resourceState ~= 'starting' then return false end
        local now = privatePinnedNative('GetGameTimer')()
        local buckets = suite.states.injectionReportBuckets
        local bucket = buckets[invokingResource]
        if not bucket or (now - bucket.startedAt) % 4294967296 > 10000 then
            bucket = { startedAt = now, count = 0 }
            buckets[invokingResource] = bucket
        end
        bucket.count = bucket.count + 1
        return bucket.count <= 8
    end
    Trusted.pcall(Trusted.registerInstalledActionExport, 'ReportInstalledInjection', function(nativeName, eventName, finding)
        local invokingResource = protectedDynamicFunctions.GetInvokingResource()
        if Trusted.type(invokingResource) ~= 'string' or invokingResource == '' or invokingResource == 'Wails'
            or Trusted.type(nativeName) ~= 'string'
            or Trusted.InstalledInjectionNativeNames[nativeName] ~= true
            or finding ~= nil and Trusted.InstalledInjectionFindings[finding] == nil
        then
            return false
        end
        local serverEvent = nativeName == 'TriggerServerEvent' or nativeName == 'TriggerLatentServerEvent'
        local localEvent = nativeName == 'TriggerEvent'
        if (serverEvent or localEvent) and (Trusted.type(eventName) ~= 'string' or #eventName < 1 or #eventName > 96
            or Trusted.string.find(eventName, '[%z\r\n]') ~= nil)
        then
            return false
        end
        if not Trusted.admitInstalledInjectionReport(invokingResource, not serverEvent) then return false end

        local runningThread = Trusted.coroutine.running and Trusted.coroutine.running() or nil
        local previousLease = runningThread and Trusted.WailsCoroutines[runningThread] or nil
        if runningThread then Trusted.WailsCoroutines[runningThread] = true end
        local results = Trusted.table.pack(Trusted.pcall(function()
            if serverEvent then
                return report('AntiCodeInjection', Trusted.string.format('Player tried to use code injection (V57): %s / %s', eventName, invokingResource))
            end
            if localEvent then
                return report('AntiCodeInjection', Trusted.string.format('Player tried to use code injection (V58): %s / %s', eventName, invokingResource))
            end
            return report('AntiCodeInjection', Trusted.string.format(
                Trusted.InstalledInjectionFindings[finding or 'injected'],
                invokingResource
            ))
        end))
        if runningThread and previousLease ~= true then Trusted.WailsCoroutines[runningThread] = nil end
        if results[1] ~= true then
            reportScriptError('export:ReportInstalledInjection', results[2])
            return false
        end
        return results[2] == true
    end)

    Trusted.InstalledDropKinds = {
        ['wails-not-ready'] = true, ['local-dispatch-blocked'] = true,
        ['local-trigger-no-caller'] = true, ['server-event-dropped'] = true,
    }
    Trusted.installedDropBudget = { startedAt = nil, count = 0 }
    Trusted.pcall(Trusted.registerInstalledActionExport, 'ReportInstalledDrop', function(kind, eventName, detail)
        local invokingResource = protectedDynamicFunctions.GetInvokingResource()
        if Trusted.type(invokingResource) ~= 'string' or invokingResource == '' or invokingResource == 'Wails'
            or #invokingResource > 64 or Trusted.InstalledDropKinds[kind] ~= true
            or Trusted.type(eventName) ~= 'string' or #eventName < 1 or #eventName > 96
            or Trusted.string.find(eventName, '[%z\r\n]') ~= nil
        then
            return false
        end
        local markerOk, marker = Trusted.pcall(
            protectedDynamicFunctions.GetResourceMetadata,
            invokingResource,
            'wails_shared_integration',
            0
        )
        if not markerOk or marker ~= '6' then return false end
        if Trusted.type(detail) ~= 'string' then detail = '' end
        detail = Trusted.string.sub(Trusted.string.gsub(detail, '[%z\r\n]', ' '), 1, 80)
        local now = privatePinnedNative('GetGameTimer')()
        local budget = Trusted.installedDropBudget
        if budget.startedAt == nil or (now - budget.startedAt) % 4294967296 >= 60000 then
            budget.startedAt, budget.count = now, 0
        end
        if budget.count >= 30 then return false end
        budget.count = budget.count + 1

        local runningThread = Trusted.coroutine.running and Trusted.coroutine.running() or nil
        local previousLease = runningThread and Trusted.WailsCoroutines[runningThread] or nil
        if runningThread then Trusted.WailsCoroutines[runningThread] = true end
        local sent = Trusted.pcall(secureSend, 'installed_drop', {
            resource = invokingResource,
            kind = kind,
            event = eventName,
            detail = detail,
        }, 'normal')
        if runningThread and previousLease ~= true then Trusted.WailsCoroutines[runningThread] = nil end
        return sent == true
    end)

    -- BEGIN announced intents
    -- A script acting on another player's ped, or creating a networked entity, is announced to the server
    -- with the resource that did it. The value is the target's server id or the model hash.
    Trusted.AnnouncedIntentNatives = {
        ClearPedTasksImmediately = 'tasks', ClearPedTasks = 'tasks',
        RemoveWeaponFromPed = 'remove-weapon', RemoveAllPedWeapons = 'remove-weapon',
        GiveWeaponToPed = 'give-weapon',
        CreateVehicle = 'vehicle', CreatePed = 'ped', CreatePedInsideVehicle = 'ped',
        CreateObject = 'object', CreateObjectNoOffset = 'object',
    }
    Trusted.AnnouncedCreationKinds = { vehicle = true, ped = true, object = true }
    Trusted.announcedIntentBudget = { startedAt = nil, count = 0 }
    function Trusted.announcedIntentPayload(resource, nativeName, value, now)
        local kind = Trusted.AnnouncedIntentNatives[nativeName]
        if kind == nil or Trusted.type(resource) ~= 'string' or #resource > 64
            or Trusted.type(value) ~= 'number' or value ~= value or value ~= Trusted.math.floor(value)
        then
            return nil
        end
        local payload
        if Trusted.AnnouncedCreationKinds[kind] == true then
            if Trusted.math.abs(value) > 4294967295 then return nil end
            payload = { resource = resource, kind = 'create', entity = kind, model = value % 4294967296 }
        else
            if value < 1 or value > 65535 then return nil end
            payload = { resource = resource, kind = kind, target = value }
        end
        local budget = Trusted.announcedIntentBudget
        if budget.startedAt == nil or (now - budget.startedAt) % 4294967296 >= 10000 then
            budget.startedAt, budget.count = now, 0
        end
        if budget.count >= 12 then return nil end
        budget.count = budget.count + 1
        return payload
    end
    Trusted.pcall(Trusted.registerInstalledActionExport, 'AnnounceInstalledIntent', function(nativeName, value)
        local resource = Trusted.managedObservationResource(nil)
        if resource == nil then return false end
        local payload = Trusted.announcedIntentPayload(resource, nativeName, value, privatePinnedNative('GetGameTimer')())
        if payload == nil then return false end
        local runningThread = Trusted.coroutine.running and Trusted.coroutine.running() or nil
        local previousLease = runningThread and Trusted.WailsCoroutines[runningThread] or nil
        if runningThread then Trusted.WailsCoroutines[runningThread] = true end
        local sent = Trusted.pcall(secureSend, 'installed_intent', payload, 'normal')
        if runningThread and previousLease ~= true then Trusted.WailsCoroutines[runningThread] = nil end
        return sent == true
    end)
    -- END announced intents

    -- BEGIN callsite attestation
    Trusted.CallsiteAttest = { budgetAt = nil, budget = 0, BUDGET = 8, WINDOW_MS = 10000, MAX_ENTRIES = 64 }
    Trusted.pcall(Trusted.registerInstalledActionExport, 'AttestInstalledCallsites', function(batch)
        local A = Trusted.CallsiteAttest
        local resource = Trusted.managedObservationResource(nil)
        if resource == nil or Trusted.type(batch) ~= 'table' or trustedIsEnabledBody('AntiLoadInjection') ~= true then
            return false
        end
        local count = #batch
        if count < 1 or count > A.MAX_ENTRIES then return false end
        local now = privatePinnedNative('GetGameTimer')()
        if A.budgetAt == nil or (now - A.budgetAt) % 4294967296 >= A.WINDOW_MS then A.budgetAt, A.budget = now, 0 end
        if A.budget >= A.BUDGET then return false end
        local entries = {}
        for index = 1, count do
            local item = batch[index]
            if Trusted.type(item) == 'table' then
                local name, path, line, lineDefined, lastDefined, nativeName = item[1], item[2], item[3], item[4], item[5], item[6]
                if Trusted.type(name) == 'string' and #name >= 1 and #name <= 64
                    and Trusted.type(path) == 'string' and #path >= 5 and #path <= 256
                    and Trusted.type(line) == 'number' and Trusted.type(lineDefined) == 'number'
                    and Trusted.type(lastDefined) == 'number'
                    and Trusted.type(nativeName) == 'string' and #nativeName >= 1 and #nativeName <= 64
                then
                    entries[#entries + 1] = { name, path, line, lineDefined, lastDefined, nativeName, item[7] == true }
                end
            end
        end
        if #entries == 0 then return false end
        A.budget = A.budget + 1
        local runningThread = Trusted.coroutine.running and Trusted.coroutine.running() or nil
        local previousLease = runningThread and Trusted.WailsCoroutines[runningThread] or nil
        if runningThread then Trusted.WailsCoroutines[runningThread] = true end
        local sent = Trusted.pcall(secureSend, 'callsite_attest', { entries = entries }, 'bulk')
        if runningThread and previousLease ~= true then Trusted.WailsCoroutines[runningThread] = nil end
        return sent == true
    end)
    -- END callsite attestation

    Trusted.ExecutorApiNames = {
        MachoHookNative = true, MachoUnhookNative = true, MachoInjectResource = true,
        MachoInjectResource2 = true, MachoInjectResource4 = true, MachoInjectResourceRaw = true,
        MachoInjectThread = true, MachoIsolatedInject = true, MachoInjectJavaScript = true,
        MachoResourceStop = true, MachoResourceStart = true, MachoResourceInjectable = true,
        MachoBlockEvent = true, MachoCreateDui = true, MachoSendDuiMessage = true, MachoWebRequest = true,
        MachoLockLogger = true, MachoMenuNotification = true, MachoPremiumWriteMemoryAdress = true,
        Macho9HookNative = true, ambani = true,
    }
    function Trusted.reportFromInstalledExport(exportName, detection, reason)
        local runningThread = Trusted.coroutine.running and Trusted.coroutine.running() or nil
        local previousLease = runningThread and Trusted.WailsCoroutines[runningThread] or nil
        if runningThread then Trusted.WailsCoroutines[runningThread] = true end
        local results = Trusted.table.pack(Trusted.pcall(report, detection, reason))
        if runningThread and previousLease ~= true then Trusted.WailsCoroutines[runningThread] = nil end
        if results[1] ~= true then
            reportScriptError('export:' .. exportName, results[2])
            return false
        end
        return results[2] == true
    end
    Trusted.pcall(Trusted.registerInstalledActionExport, 'ReportInstalledExecutorApi', function(apiName, where)
        local invokingResource = protectedDynamicFunctions.GetInvokingResource()
        if Trusted.type(invokingResource) ~= 'string' or invokingResource == '' or invokingResource == 'Wails'
            or Trusted.type(apiName) ~= 'string' or Trusted.ExecutorApiNames[apiName] ~= true
            or (where ~= 'global' and where ~= 'env')
        then
            return false
        end
        if not Trusted.admitInstalledInjectionReport(invokingResource, true) then return false end
        return Trusted.reportFromInstalledExport('ReportInstalledExecutorApi', 'AntiExecutorApi', Trusted.string.format('Player tried to use executor api (V59): %s', invokingResource))
    end)
    Trusted.pcall(Trusted.registerInstalledActionExport, 'ReportInstalledThreadInjection', function(kind, finding)
        local invokingResource = protectedDynamicFunctions.GetInvokingResource()
        if Trusted.type(invokingResource) ~= 'string' or invokingResource == '' or invokingResource == 'Wails'
            or (kind ~= 'CreateThread' and kind ~= 'SetTimeout')
            or finding ~= nil and Trusted.InstalledInjectionFindings[finding] == nil
        then
            return false
        end
        if not Trusted.admitInstalledInjectionReport(invokingResource, true) then return false end
        local reason = (finding == nil or finding == 'injected')
            and 'Player tried to use thread injection (V159): %s'
            or Trusted.InstalledInjectionFindings[finding]
        return Trusted.reportFromInstalledExport('ReportInstalledThreadInjection', 'AntiThreadInjection', Trusted.string.format(
            reason,
            invokingResource
        ))
    end)

    Trusted.pcall(Trusted.registerInstalledActionExport, 'InstalledGuardState', function()
        return trustedIsEnabledBody('AntiCodeInjection') == true,
            trustedIsEnabledBody('AntiThreadInjection') == true,
            trustedIsEnabledBody('AntiExecutorApi') == true,
            trustedIsEnabledBody('AntiLoadInjection') == true
    end)

    Trusted.InstalledHookFindings = {
        injected = 'Player tried to use code injection (V160): %s',
        ['forged-file'] = 'Player tried to use code injection (V161): %s',
        ['forged-line'] = 'Player tried to use code injection (V162): %s',
        ['forged-function'] = 'Player tried to use code injection (V163): %s',
    }
    Trusted.pcall(Trusted.registerInstalledActionExport, 'ReportInstalledGlobalHook', function(slotName, finding)
        local invokingResource = protectedDynamicFunctions.GetInvokingResource()
        if Trusted.type(invokingResource) ~= 'string' or invokingResource == '' or invokingResource == 'Wails'
            or Trusted.type(slotName) ~= 'string' or #slotName < 1 or #slotName > 64
            or Trusted.string.find(slotName, '^[%a_][%w_]*%.?[%w_]*$') == nil
            or Trusted.type(finding) ~= 'string' or Trusted.InstalledHookFindings[finding] == nil
        then
            return false
        end
        if not Trusted.admitInstalledInjectionReport(invokingResource, true) then return false end
        return Trusted.reportFromInstalledExport('ReportInstalledGlobalHook', 'AntiCodeInjection', Trusted.string.format(
            Trusted.InstalledHookFindings[finding],
            invokingResource
        ))
    end)

    Trusted.pcall(Trusted.registerInstalledActionExport, 'ReportInstalledForeignTrigger', function(eventName, senderResource)
        local invokingResource = protectedDynamicFunctions.GetInvokingResource()
        if Trusted.type(invokingResource) ~= 'string' or invokingResource == '' or invokingResource == 'Wails'
            or Trusted.type(eventName) ~= 'string' or #eventName < 1 or #eventName > 96
            or Trusted.string.find(eventName, '[%z\r\n]') ~= nil
            or Trusted.type(senderResource) ~= 'string' or #senderResource < 1 or #senderResource > 64
            or Trusted.string.find(senderResource, '[%z\r\n]') ~= nil
        then
            return false
        end
        local fromMonitor = senderResource == 'monitor'
        if fromMonitor then
            if Trusted.string.sub(eventName, 1, 5) == 'chat:' or Trusted.string.sub(eventName, 1, 8) == 'freecam:' then
                return false
            end
        else
            local senderOk, senderState = Trusted.pcall(protectedDynamicFunctions.GetResourceState, senderResource)
            if not senderOk or senderState == 'started' or senderState == 'starting' or senderState == 'stopping' then
                return false
            end
        end
        if not Trusted.admitInstalledInjectionReport(invokingResource) then return false end

        local runningThread = Trusted.coroutine.running and Trusted.coroutine.running() or nil
        local previousLease = runningThread and Trusted.WailsCoroutines[runningThread] or nil
        if runningThread then Trusted.WailsCoroutines[runningThread] = true end
        local results = Trusted.table.pack(Trusted.pcall(function()
            if fromMonitor then
                return report('AntiMonitorInjection', Trusted.string.format('Player tried to use monitor injection (V60): %s / %s', eventName, invokingResource))
            end
            return report('AntiCodeInjection', Trusted.string.format('Player tried to use code injection (V61): %s / %s', eventName, senderResource))
        end))
        if runningThread and previousLease ~= true then Trusted.WailsCoroutines[runningThread] = nil end
        if results[1] ~= true then
            reportScriptError('export:ReportInstalledForeignTrigger', results[2])
            return false
        end
        return results[2] == true
    end)

    -- Observation only until these are flipped (owner rule 2026-10-23: new checks start off, never ran on a
    -- FXServer). Flip one after the livetest in TODO.md shows no report for honest play. Not a panel key.
    Trusted.ENFORCE_DYNAMIC_GUARDS = false
    Trusted.ENFORCE_JS_GUARDS = false
    Trusted.ENFORCE_FRESH_TAMPER_COUNT = false
    Trusted.DynamicGuardNames = {
        load = true, loadstring = true, LoadResourceFile = true, WailsExports = true,
        FreezeEntityPosition = true, SetEntityCollision = true, SetPlayerControl = true,
        SetVehicleDoorsLocked = true, SetVehicleDoorsLockedForAllPlayers = true,
        SetNetworkIdCanMigrate = true, NetworkSetEntityInvisibleToNetwork = true,
        SetPlayerWeaponDamageModifier = true, SetPlayerMeleeWeaponDamageModifier = true,
    }
    Trusted.JsGuardKinds = { ['executor-api'] = 'AntiExecutorApi', setTick = 'AntiThreadInjection', setInterval = 'AntiThreadInjection' }
    Trusted.pcall(Trusted.registerInstalledActionExport, 'ReportInstalledDynamicGuard', function(name, finding)
        local invokingResource = protectedDynamicFunctions.GetInvokingResource()
        if Trusted.type(invokingResource) ~= 'string' or invokingResource == '' or invokingResource == 'Wails'
            or Trusted.type(name) ~= 'string' or Trusted.DynamicGuardNames[name] ~= true
            or finding ~= nil and Trusted.InstalledInjectionFindings[finding] == nil
        then
            return false
        end
        local reason = Trusted.string.format(
            Trusted.InstalledInjectionFindings[finding or 'injected'],
            invokingResource
        )
        if Trusted.ENFORCE_DYNAMIC_GUARDS ~= true then
            Trusted.devLog('dynamic guard (observed only): ' .. reason)
            return false
        end
        if not Trusted.admitInstalledInjectionReport(invokingResource) then return false end
        return Trusted.reportFromInstalledExport('ReportInstalledDynamicGuard', 'AntiCodeInjection', reason)
    end)
    Trusted.pcall(Trusted.registerInstalledActionExport, 'ReportInstalledJsGuard', function(kind, name)
        local invokingResource = protectedDynamicFunctions.GetInvokingResource()
        local detection = Trusted.type(kind) == 'string' and Trusted.JsGuardKinds[kind] or nil
        if Trusted.type(invokingResource) ~= 'string' or invokingResource == '' or invokingResource == 'Wails'
            or detection == nil
            or kind == 'executor-api' and (Trusted.type(name) ~= 'string' or Trusted.ExecutorApiNames[name] ~= true)
        then
            return false
        end
        local reason
        if kind == 'executor-api' then
            reason = Trusted.string.format('Player tried to use executor api (V164): %s', invokingResource)
        else
            reason = Trusted.string.format('Player tried to use thread injection (V165): %s', invokingResource)
        end
        if Trusted.ENFORCE_JS_GUARDS ~= true then
            Trusted.devLog('js guard (observed only): ' .. reason)
            return false
        end
        if not Trusted.admitInstalledInjectionReport(invokingResource) then return false end
        return Trusted.reportFromInstalledExport('ReportInstalledJsGuard', detection, reason)
    end)

    Trusted.TxAdminClientEvents = {
        'txcl:setPlayerMode', 'txcl:heal', 'txcl:tpToCoords', 'txcl:tpToWaypoint',
        'txcl:vehicle:fix', 'txcl:vehicle:boost', 'txcl:spectate:start', 'txcl:seatInVehicle',
        'txcl:clearArea', 'txcl:setAdmin', 'txcl:showPlayerIDs', 'txcl:vehicle:spawn:redm',
    }
    for index = 1, #Trusted.TxAdminClientEvents do
        local eventName = Trusted.TxAdminClientEvents[index]
        internalRegisterNetEvent(eventName)
        internalAddEventHandler(eventName, function(detail)
            local invoker = native('GetInvokingResource', nil)
            if Trusted.rawget(globalEnvironment, 'source') == 65535 and (invoker == nil or invoker == false) then
                return
            end
            local detailText = Trusted.type(detail) == 'string' and #detail <= 24
                and Trusted.string.find(detail, '^[%w_%-]+$') ~= nil and detail or Trusted.type(detail)
            local invokerText = Trusted.type(invoker) == 'string' and #invoker <= 64
                and Trusted.string.find(invoker, '[%z\r\n]') == nil and invoker or 'unknown'
            report('AntiTxAdminSpoof', Trusted.string.format('Player tried to use tx admin spoof (V62): %s', eventName))
        end, false, true)
    end

    local addStateBagChangeHandler = privatePinnedNative('AddStateBagChangeHandler')
    if Trusted.type(addStateBagChangeHandler) == 'function' then
        Trusted.pcall(addStateBagChangeHandler, 'lib:progressProps', '', function(bagName, _key, value, _reserved, replicated)
            local runningThread = Trusted.coroutine.running and Trusted.coroutine.running() or nil
            local previousLease = runningThread and Trusted.WailsCoroutines[runningThread] or nil
            if runningThread then Trusted.WailsCoroutines[runningThread] = true end
            local results = Trusted.table.pack(Trusted.pcall(function()
                if not enabled('StateBagCrashPayload') or replicated ~= true
                    or Trusted.type(value) ~= 'table' then return end
                local sourcePlayer = native('GetPlayerFromStateBagName', -1, bagName)
                if sourcePlayer ~= native('PlayerId', -2) then return end
                if not stateBagPayloadExceedsBounds(value) then return end
                report(
                    'StateBagCrashPayload',
                    'Player tried to send state bag crash payload (V63)'
                )
            end))
            if runningThread and previousLease ~= true then Trusted.WailsCoroutines[runningThread] = nil end
            if results[1] ~= true then
                reportScriptError('statebag:lib:progressProps', results[2])
                return
            end
            return Trusted.table.unpack(results, 2, results.n)
        end)
    end

    threadRuntime.create(function()
        if Trusted.type(addStateBagChangeHandler) ~= 'function' then return end
        local serverId = 0
        for _ = 1, 1200 do
            local candidate = native('GetPlayerServerId', 0, native('PlayerId', -2))
            if Trusted.type(candidate) == 'number' and candidate > 0 then
                serverId = candidate
                break
            end
            Trusted.Citizen.Wait(1000)
        end
        if serverId <= 0 then return end
        Trusted.pcall(addStateBagChangeHandler, nil, 'player:' .. Trusted.tostring(serverId), function(bagName, _key, value, _reserved, replicated)
            if replicated ~= true or Trusted.type(value) ~= 'table' then return end
            local runningThread = Trusted.coroutine.running and Trusted.coroutine.running() or nil
            local previousLease = runningThread and Trusted.WailsCoroutines[runningThread] or nil
            if runningThread then Trusted.WailsCoroutines[runningThread] = true end
            local results = Trusted.table.pack(Trusted.pcall(function()
                if not enabled('StateBagCrashPayload') then return end
                local carriesReference = Trusted.rawget(value, '__cfx_functionReference') ~= nil
                if not carriesReference then
                    local key, child = nil, nil
                    for _ = 1, 8 do
                        key, child = Trusted.next(value, key)
                        if key == nil then break end
                        if Trusted.type(child) == 'table' and Trusted.rawget(child, '__cfx_functionReference') ~= nil then
                            carriesReference = true
                            break
                        end
                    end
                end
                if not carriesReference then return end
                if native('GetPlayerFromStateBagName', -1, bagName) ~= native('PlayerId', -2) then return end
                report('StateBagCrashPayload', 'Player tried to send state bag crash payload (V64)')
            end))
            if runningThread and previousLease ~= true then Trusted.WailsCoroutines[runningThread] = nil end
            if results[1] ~= true then
                reportScriptError('statebag:own-function-reference', results[2])
                return
            end
            return Trusted.table.unpack(results, 2, results.n)
        end)
    end)

    local function isRappelVehicle(vehicle)
        if Trusted.type(vehicle) ~= 'number' or vehicle == 0
            or not native('DoesEntityExist', false, vehicle)
        then
            return false
        end
        if native('GetVehicleClass', -1, vehicle) == 15 then return true end
        local model = native('GetEntityModel', 0, vehicle)
        return model == native('GetHashKey', 0, 'blimp')
            or model == native('GetHashKey', 0, 'blimp2')
            or model == native('GetHashKey', 0, 'blimp3')
    end

    local function isNearbyRappelVehicle(ped, vehicle)
        if not isRappelVehicle(vehicle) then return false end
        local pedCoords = native('GetEntityCoords', nil, ped)
        local vehicleCoords = native('GetEntityCoords', nil, vehicle)
        return pedCoords ~= nil and vehicleCoords ~= nil
            and #(pedCoords - vehicleCoords) <= 200.0
    end

    local function clearInvalidRappelTask(ped)
        local clearTasks = privatePinnedNative('ClearPedTasksImmediately')
        if Trusted.type(clearTasks) ~= 'function' then return false end
        clearTasks(ped)
        return true
    end

    threadRuntime.create(function()
        local observedPed = 0
        local invalidSamples = 0
        local invalidSince = 0
        local reportLatched = false
        local function crasherCycle(antiPlayerCrasherActive)
            if not antiPlayerCrasherActive then
                observedPed = 0
                invalidSamples = 0
                invalidSince = 0
                reportLatched = false
                return
            end

            local ped = native('PlayerPedId', 0)
            if ped == 0 or not native('DoesEntityExist', false, ped)
                or native('IsPedDeadOrDying', false, ped, true)
            then
                observedPed = ped
                invalidSamples = 0
                invalidSince = 0
                reportLatched = false
                return
            end
            if observedPed ~= ped then
                observedPed = ped
                invalidSamples = 0
                invalidSince = 0
                reportLatched = false
            end

            local taskActive = native('GetIsTaskActive', false, ped, 67)
            if not taskActive then
                invalidSamples = 0
                invalidSince = 0
                reportLatched = false
                return
            end

            local currentVehicle = native('IsPedInAnyVehicle', false, ped, false)
                and native('GetVehiclePedIsIn', 0, ped, false) or 0
            local validContext = isRappelVehicle(currentVehicle)
            if not validContext and currentVehicle == 0 then
                validContext = isNearbyRappelVehicle(
                    ped,
                    native('GetVehiclePedIsIn', 0, ped, true)
                )
            end
            if validContext then
                invalidSamples = 0
                invalidSince = 0
                reportLatched = false
                return
            end

            local now = native('GetGameTimer', 0)
            if invalidSamples == 0
                or (now - invalidSince) % 4294967296 > 6000
            then
                invalidSamples = 1
                invalidSince = now
            else
                invalidSamples = invalidSamples + 1
            end
            if reportLatched or invalidSamples < 3
                or (now - invalidSince) % 4294967296 < 100
            then
                return
            end

            clearInvalidRappelTask(ped)
            reportLatched = report(
                'AntiPlayerCrasher',
                'Player tried to use player crasher (V65)'
            ) == true
        end
        while true do
            waitForGameplayDetection('antiPlayerCrasher', Trusted.math.random(950, 1050))
            local antiPlayerCrasherActive = enabled('AntiPlayerCrasher')
            local cycleOk, cycleError = Trusted.pcall(crasherCycle, antiPlayerCrasherActive)
            commitGameplayDetection('antiPlayerCrasher', cycleOk, cycleError)
            if not antiPlayerCrasherActive then Trusted.Citizen.Wait(920) end
        end
    end, 'antiPlayerCrasher')

    threadRuntime.create(function()
        local modifiersApplied = false
        local rammed = 0
        local runOver = 0
        while true do
            waitForGameplayDetection(
                'executorSampler',
                trustedSessionState.sessionAdmittedAt == 0 and 1000 or Trusted.math.random(4900, 5100)
            )
            local active = trustedSessionState.legacyDetectionPolicy.NoCarKill == true
            if rammed == 0 then rammed = native('GetHashKey', 0, 'WEAPON_RAMMED_BY_CAR') end
            if runOver == 0 then runOver = native('GetHashKey', 0, 'WEAPON_RUN_OVER_BY_CAR') end
            if active then
                if rammed ~= 0 then setWeaponDamageModifier(rammed, 0.0) end
                if runOver ~= 0 then setWeaponDamageModifier(runOver, 0.0) end
                modifiersApplied = true
            elseif modifiersApplied then
                if rammed ~= 0 then setWeaponDamageModifier(rammed, 1.0) end
                if runOver ~= 0 then setWeaponDamageModifier(runOver, 1.0) end
                modifiersApplied = false
            end
            commitGameplayDetection('executorSampler', true)
            if not active then Trusted.Citizen.Wait(9000) end
        end
    end, 'executorSampler')

    privateInternalApis.LegacyDetectionAuthorityFence = (function(
        baseFence, expectedGameEvent, expectedDestroyedVehicle
    )
        local constructionIntact = Trusted.type(baseFence) == 'function'
            and Trusted.type(expectedGameEvent) == 'function'
            and Trusted.type(expectedDestroyedVehicle) == 'function'
        return function(context) LPH_ATTRIBUTES(PRESET(FAST))
            if constructionIntact
                and handleLegacyGameEvent == expectedGameEvent
                and deleteOwnedDestroyedVehicle == expectedDestroyedVehicle
            then
                return baseFence(context)
            end
            if reportTamper then
                if not constructionIntact then
                    reportTamper('wails-private-state-leak', 'late-legacy-majority:base')
                end
                if handleLegacyGameEvent ~= expectedGameEvent then
                    reportTamper('wails-private-state-leak', 'late-legacy-local:handleLegacyGameEvent')
                end
                if deleteOwnedDestroyedVehicle ~= expectedDestroyedVehicle then
                    reportTamper('wails-private-state-leak', 'late-legacy-local:deleteOwnedDestroyedVehicle')
                end
            end
            return false
        end
    end)(
        Trusted.rawget(privateInternalApis, 'LegacyDetectionAuthorityFence'),
        handleLegacyGameEvent,
        deleteOwnedDestroyedVehicle
    )
    trustedDebugReferenceBaseline.legacyDetectionAuthorityFence =
        privateInternalApis.LegacyDetectionAuthorityFence
    nativeSnapshot.__wailsLegacyDetectionAuthorityFence =
        privateInternalApis.LegacyDetectionAuthorityFence


    threadRuntime.create(function() LPH_ATTRIBUTES(PRESET(FAST))
        local weaponOwnershipContext
        local vehicleModificationContext
        local soloSessionContext
        local WEAPON_PREFETCH_SLICE = 40
        local function weaponPrefetchSlice(job, count, hasFn, clipFn) LPH_ATTRIBUTES(PRESET(FAST))
            local catalog, owned, ped, safePcall = job.catalog, job.owned, job.ped, Trusted.pcall
            local last = Trusted.math.min(job.next + count - 1, #catalog)
            for index = job.next, last do
                local hash = catalog[index].hash
                if hash ~= -1569615261 then
                    local ok, owns = safePcall(hasFn, ped, hash, false)
                    owns = ok and (owns == true or owns == 1)
                    if not owns then
                        local clipOk, hasClip = safePcall(clipFn, ped, hash)
                        owns = clipOk and (hasClip == true or hasClip == 1)
                    end
                    owned[hash] = owns
                end
            end
            job.next = last + 1
            return job.next > #catalog
        end
        local legacySectionOpen = false
        local function legacySection(name) LPH_ATTRIBUTES(PRESET(FAST))
            if Trusted.PROFILER_SCOPES then Trusted.stallSection(name) end
            if legacySectionOpen then
                if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end
                legacySectionOpen = false
            end
            if name ~= nil then
                if Trusted.PROFILER_SCOPES then legacySectionOpen = Trusted.profilerScopeBegin(name) == true end
            end
        end
        local SLOTS = Trusted.GAMEPLAY_SLOTS
        local slotClock = Trusted.newSlotClock(SLOTS.legacyMovement)
        local sliceSnapshot = {}
        local guarded = Trusted.pcall
        local SR = {}
        for _, name in Trusted.ipairs({
            'PlayerPedId', 'IsPedDeadOrDying', 'IsPlayerSwitchInProgress', 'IsCutscenePlaying', 'IsScreenFadedOut',
            'IsScreenFadingIn', 'IsPedInAnyVehicle', 'GetVehiclePedIsIn', 'GetGameTimer',
        }) do
            SR[name] = privatePinnedNative(name)
        end
        local nextWeaponOwnershipContext, nextVehicleModificationContext, nextSoloSessionContext
        local weaponPrefetch
        local function sliceReady(needsNow) LPH_ATTRIBUTES(PRESET(FAST))
            local pedOk, currentPed = guarded(SR.PlayerPedId)
            if not pedOk then currentPed = 0 end
            if currentPed == 0 or currentPed ~= sliceSnapshot.ped then return false end
            local deadOk, deadNow = guarded(SR.IsPedDeadOrDying, currentPed, true)
            if not deadOk then deadNow = false end
            if (deadNow == true) ~= sliceSnapshot.dead then return false end
            if sliceSnapshot.nativeTrigger ~= true then
                local switchOk, switching = guarded(SR.IsPlayerSwitchInProgress)
                if switchOk and switching == true then return false end
                local cutsceneOk, cutscene = guarded(SR.IsCutscenePlaying)
                if cutsceneOk and cutscene == true then return false end
                local fadedOk, faded = guarded(SR.IsScreenFadedOut)
                if fadedOk and faded == true then return false end
                local fadingOk, fading = guarded(SR.IsScreenFadingIn)
                if fadingOk and fading == true then return false end
            end
            local carOk, inCar = guarded(SR.IsPedInAnyVehicle, currentPed, false)
            local inVehicle = carOk and not not inCar
            sliceSnapshot.inVehicle = inVehicle
            local vehicle = 0
            if inVehicle then
                local vehicleOk, found = guarded(SR.GetVehiclePedIsIn, currentPed, false)
                vehicle = vehicleOk and found or 0
            end
            sliceSnapshot.vehicle = vehicle
            if needsNow then
                local timerOk, now = guarded(SR.GetGameTimer)
                sliceSnapshot.now = timerOk and now or 0
            end
            return true
        end
        local function sliceMovement() LPH_ATTRIBUTES(PRESET(FAST))
                    if Trusted.PROFILER_SCOPES then legacySection('legacy:setup') end
                    local state = suite.states
                    syncLegacyPolicyRevision()
                    local ped = native('PlayerPedId', 0)
                    local playerId = native('PlayerId', -1)
                    if ped == 0 or playerId < 0 or not native('DoesEntityExist', false, ped) then
                        return
                    end

                    local dead = native('IsPedDeadOrDying', false, ped, true) == true
                    local previousPed, previousDead, pedStateIntact = pedGenerationState('read', state)
                    if pedStateIntact ~= true then
                        reportTamper('wails-private-state-leak', 'legacy-ped-generation')
                    end
                    if previousPed ~= ped or previousDead ~= dead then
                        local previousModel = state.lastModel
                        local nextModel = native('GetEntityModel', 0, ped)
                        local aliveReplacement = previousPed ~= 0 and previousPed ~= ped
                            and previousDead ~= true and dead ~= true
                        local resurrected = previousPed ~= 0 and previousDead == true and dead ~= true
                        local preserveSecurityEvidence = previousPed ~= 0
                        local modelTransition = enabled('AntiPedModelChange')
                            and aliveReplacement
                            and Trusted.type(previousModel) == 'number' and previousModel ~= 0
                            and Trusted.type(nextModel) == 'number' and nextModel ~= 0
                            and previousModel ~= nextModel
                        resetRuntimeState(preserveSecurityEvidence)
                        pedGenerationState('write', state, ped, dead)
                        state.lastHealth = native('GetEntityHealth', 0, ped)
                        state.lastModel = nextModel
                        if previousPed == 0 then
                            teleportContinuityState(
                                'grace',
                                state,
                                (native('GetGameTimer', 0) + 5000) % 4294967296
                            )
                        end
                        if modelTransition then
                            state.pendingModelTransition = {
                                from = previousModel,
                                to = nextModel,
                                ped = ped,
                                observedAt = native('GetGameTimer', 0),
                            }
                        end
                        if not aliveReplacement and not resurrected then return end
                    end
                    local coords = native('GetEntityCoords', nil, ped)
                    local speed = native('GetEntitySpeed', 0, ped)

                    do
                    local pedOrDeathChanged = previousPed ~= ped or previousDead ~= dead
                    local nativeTrigger = native('IsPlayerSwitchInProgress', false) == true
                        or native('IsCutscenePlaying', false) == true
                        or native('IsScreenFadedOut', false) == true
                        or native('IsScreenFadingIn', false) == true
                    sliceSnapshot.nativeTrigger = nativeTrigger
                    local settleClock = native('GetGameTimer', 0)
                    if not nativeTrigger then
                        state.settleNativeSince = nil
                    elseif state.settleNativeSince == nil then
                        state.settleNativeSince = settleClock
                    end
                    local nativeWithinCap = nativeTrigger
                        and (settleClock - state.settleNativeSince) % 4294967296 <= 60000
                    if pedOrDeathChanged or nativeWithinCap then
                        if previousPed ~= ped then
                            state.settleFromPedChange = true
                        elseif state.transitionSettleUntil == 0 then
                            state.settleFromPedChange = false
                        end
                        state.transitionSettleUntil = (native('GetGameTimer', 0) + 8000) % 4294967296
                    end
                    end
                    local transitionSettling = false
                    if state.transitionSettleUntil ~= 0 then
                        local remaining = (state.transitionSettleUntil - native('GetGameTimer', 0)) % 4294967296
                        if remaining > 0 and remaining < 2147483648 then
                            transitionSettling = true
                        else
                            state.transitionSettleUntil = 0
                            state.settleFromPedChange = false
                        end
                    end

                    local inVehicle = not not native('IsPedInAnyVehicle', false, ped, false)

                    local vehicle = inVehicle and native('GetVehiclePedIsIn', 0, ped, false) or 0
                    local vehicleSpeed = vehicle ~= 0 and native('GetEntitySpeed', 0.0, vehicle) or 0.0

                    do
                        local entryNow = native('GetGameTimer', 0)
                        if enabled('AntiTeleportInVehicle') and not hasGrant('movement')
                            and inVehicle and not state.wasInVehicleSample and vehicle ~= 0
                            and state.lastOnFootCoords
                            and Trusted.type(state.lastOnFootAt) == 'number'
                        then
                            local elapsed = (entryNow - state.lastOnFootAt) % 4294967296
                            local airborne = native('GetPedParachuteState', 0, ped) > 0
                                or native('IsPedFalling', false, ped) == true
                            if elapsed > 0 and elapsed <= 5000 and not airborne then
                                local walked = #(native('GetEntityCoords', nil, vehicle) - state.lastOnFootCoords)
                                local reachable = Trusted.math.max(30.0, elapsed / 1000.0 * 12.0)
                                if walked > reachable then
                                    confirm(
                                        'AntiTeleportInVehicle', 'vehicle-entry-distance', 2, 15000,
                                        'Player tried to teleport in vehicle (V66)',
                                        'movement'
                                    )
                                end
                            end
                        end
                        if not inVehicle then
                            state.lastOnFootCoords = coords
                            state.lastOnFootAt = entryNow
                        end
                        state.wasInVehicleSample = inVehicle
                    end

                    local attachedTo = native('GetEntityAttachedTo', 0, ped)
                    local attachedToPlayer = attachedTo ~= 0 and native('IsPedAPlayer', false, attachedTo)
                    local movementNow = readClientTimer()
                    local teleportState, teleportStateIntact = teleportContinuityState('read', state)
                    if teleportStateIntact ~= true then
                        reportTamper('wails-private-state-leak', 'teleport-continuity')
                    end
                    local teleportGraceRemaining = (teleportState.grace - movementNow) % 4294967296
                    local teleportGraceActive = teleportState.grace ~= 0
                        and teleportGraceRemaining > 0 and teleportGraceRemaining < 2147483648
                    local coordsType = Trusted.type(coords)
                    local coordinatesFinite = (coordsType == 'vector3' or coordsType == 'table')
                        and Trusted.type(coords.x) == 'number' and coords.x == coords.x
                        and Trusted.type(coords.y) == 'number' and coords.y == coords.y
                        and Trusted.type(coords.z) == 'number' and coords.z == coords.z
                        and Trusted.math.abs(coords.x) < Trusted.math.huge
                        and Trusted.math.abs(coords.y) < Trusted.math.huge
                        and Trusted.math.abs(coords.z) < Trusted.math.huge
                    local movementAuthorized = teleportGraceActive
                    local pedSpeedFinite = Trusted.type(speed) == 'number' and speed == speed
                        and Trusted.math.abs(speed) < Trusted.math.huge
                    local vehicleSpeedFinite = Trusted.type(vehicleSpeed) == 'number' and vehicleSpeed == vehicleSpeed
                        and Trusted.math.abs(vehicleSpeed) < Trusted.math.huge
                    local movementSpeed = pedSpeedFinite and Trusted.math.abs(speed) or 0.0
                    if inVehicle and vehicleSpeedFinite then
                        movementSpeed = Trusted.math.max(movementSpeed, Trusted.math.abs(vehicleSpeed))
                    end
                    if Trusted.PROFILER_SCOPES then legacySection('legacy:movement') end
                    if coordinatesFinite and not dead then
                        local currentCoords = { x = coords.x, y = coords.y, z = coords.z }
                        if movementAuthorized then
                            teleportContinuityState('write', state, {
                                valid = false,
                                x = currentCoords.x,
                                y = currentCoords.y,
                                z = currentCoords.z,
                                at = movementNow,
                                speed = movementSpeed,
                                grace = teleportState.grace,
                            })
                        else
                            local previousFinite = Trusted.type(teleportState.x) == 'number'
                                and teleportState.x == teleportState.x
                                and Trusted.type(teleportState.y) == 'number'
                                and teleportState.y == teleportState.y
                                and Trusted.type(teleportState.z) == 'number'
                                and teleportState.z == teleportState.z
                            local announced = Trusted.installedMovementRebase(coords, movementNow, ped, 'teleport',
                                previousFinite and teleportState or nil)
                            if teleportState.valid and previousFinite and not announced then
                                local elapsedMs = (movementNow - teleportState.at) % 4294967296
                                local dx = currentCoords.x - teleportState.x
                                local dy = currentCoords.y - teleportState.y
                                local dz = currentCoords.z - teleportState.z
                                local distance = Trusted.math.sqrt(dx * dx + dy * dy + dz * dz)
                                local previousSpeed = Trusted.type(teleportState.speed) == 'number'
                                    and Trusted.math.abs(teleportState.speed) or 0.0
                                local observedSpeed = Trusted.math.max(movementSpeed, previousSpeed)
                                local maximumTrustedSpeed = inVehicle and 120.0 or 30.0
                                observedSpeed = Trusted.math.min(observedSpeed, maximumTrustedSpeed)
                                local envelopeElapsedMs = Trusted.math.min(elapsedMs, 4500)
                                local allowedDistance = Trusted.math.max(
                                    50.0,
                                    observedSpeed * (envelopeElapsedMs / 1000.0) + 20.0
                                )
                                if distance > allowedDistance then
                                    report('Teleport', 'Player tried to teleport (V67)')
                                end
                            end
                            teleportContinuityState('write', state, {
                                valid = true,
                                x = currentCoords.x,
                                y = currentCoords.y,
                                z = currentCoords.z,
                                at = movementNow,
                                speed = movementSpeed,
                                grace = teleportState.grace,
                            })
                        end
                    end
                    state.teleportInVehicle = inVehicle == true

                    local speedNow = native('GetGameTimer', 0)
                    if Trusted.PROFILER_SCOPES then legacySection('legacy:speedHack') end
                    if enabled('SpeedHack') and (state.speedNextCheckAt == 0
                        or (speedNow - state.speedNextCheckAt) % 4294967296 < 2147483648)
                    then
                        state.speedNextCheckAt = (speedNow + 1000) % 4294967296
                        local climbing = native('IsPedClimbing', false, ped)
                        local validSpeedState = (
                            not inVehicle and not native('IsPedOnVehicle', false, ped)
                            and not native('IsPedRunningRagdollTask', false, ped)
                            and not attachedToPlayer and native('IsPlayerFreeForAmbientTask', false, playerId)
                            and not native('IsPlayerUnderground', false)
                            and not native('IsPedJumpingOutOfVehicle', false, ped)
                            and not native('IsPedRunningMeleeTask', false, ped)
                            and not native('IsPedDiving', false, ped)
                            and not native('GetPedConfigFlag', false, ped, 148, true)
                            and not native('GetPedConfigFlag', false, ped, 147, true)
                            and native('GetPedType', 0, ped) ~= 28
                            and not native('NetworkIsInSpectatorMode', false)
                        ) or climbing
                        if validSpeedState and not hasGrant('movement')
                            and not Trusted.installedStateHeld('velocity', ped, nil, nil, speedNow)
                        then
                            local maxSpeed, action = 9.5, 'Default'
                            if native('IsEntityInAir', false, ped) then
                                if native('IsPedFalling', false, ped)
                                    or native('IsPedInParachuteFreeFall', false, ped)
                                    or native('GetPedParachuteState', 0, ped) > 0
                                then
                                    maxSpeed, action = 60.0, 'Falling'
                                end
                            elseif native('IsPedSwimmingUnderWater', false, ped) or native('IsPedSwimming', false, ped) then
                                maxSpeed, action = 18.0, 'Swimming'
                            elseif native('IsPedSprinting', false, ped) then
                                action = 'Sprinting'
                            elseif climbing then
                                action = 'Climbing'
                            end
                            if speed > maxSpeed then
                                confirm(
                                    'SpeedHack', 'speed-hack:' .. action, 3, 12000,
                                    'Player tried to use speed hack (V68)',
                                    'movement'
                                )
                            end
                        end
                    elseif not enabled('SpeedHack') then
                        state.speedNextCheckAt = 0
                        resetStrike('speed-hack:Default')
                        resetStrike('speed-hack:Sprinting')
                        resetStrike('speed-hack:Swimming')
                        resetStrike('speed-hack:Falling')
                        resetStrike('speed-hack:Climbing')
                    end

                    local freecamNow = native('GetGameTimer', 0)
                    if Trusted.PROFILER_SCOPES then legacySection('legacy:freeCam') end
                    if enabled('AntiFreeCam') and (state.freecamNextCheckAt == 0
                        or (freecamNow - state.freecamNextCheckAt) % 4294967296 < 2147483648)
                    then
                        state.freecamNextCheckAt = (freecamNow + 2250) % 4294967296
                        local renderingCam = native('GetRenderingCam', -1)
                        local camera = native('GetFinalRenderedCamCoord', nil)
                        local distanceFromCam = camera and #(camera - coords) or 0.0
                        local head = native('GetPedBoneCoords', nil, ped, 31086, 0.0, 0.0, 0.0)
                        local screenCallOk, _, screenX, screenY = false, false, 0.0, 0.0
                        if head then
                            screenCallOk, _, screenX, screenY = Trusted.pcall(
                                privatePinnedNative('GetScreenCoordFromWorldCoord'), head.x, head.y, head.z
                            )
                        end
                        local hasScreenCoord = screenCallOk and Trusted.type(screenX) == 'number'
                            and Trusted.type(screenY) == 'number'
                        local onScreen = native('IsEntityOnScreen', false, ped)
                        local occluded = native('IsEntityOccluded', false, ped)
                        local viewModeContext = native('GetCamActiveViewModeContext', -1)
                        local isCamFoot = viewModeContext == 0
                        local isCamVehicle = viewModeContext == 1 or viewModeContext == 2
                        local isFirstPersonCam = native('GetFollowPedCamViewMode', -1) == 4
                        local distanceIsLegit = distanceFromCam <= ((isCamVehicle or inVehicle) and 50.0 or 25.0)
                        local attachedTo = native('GetEntityAttachedTo', 0, ped)
                        local attachedToPlayer = attachedTo ~= 0 and native('IsPedAPlayer', false, attachedTo)
                        local camRotation = native('GetFinalRenderedCamRot', nil, 2)
                        local previousRotation = state.freecamLastRotation
                        local sameRotation = camRotation and previousRotation
                            and camRotation.x == previousRotation.x and camRotation.y == previousRotation.y
                            and camRotation.z == previousRotation.z
                        local whitelistedCamera = renderingCam ~= -1 and Trusted.IsWhitelistedFreeCamera(renderingCam)
                        if whitelistedCamera then
                            resetStrike('freecam-rendering-camera')
                            resetStrike('freecam-occluded-foot')
                            resetStrike('freecam-occluded')
                            resetStrike('freecam-distance-fov')
                        end
                        local installerCamera = not whitelistedCamera and renderingCam ~= -1
                            and Trusted.IsInstalledRenderingCamera(renderingCam)
                        if installerCamera then resetStrike('freecam-rendering-camera') end
                        local common = not whitelistedCamera and not hasGrant('camera') and not dead
                            and not transitionSettling
                            and not native('NetworkIsInSpectatorMode', true)
                            and not native('IsPlayerSwitchInProgress', true)
                            and not Trusted.foreignNuiFocusExcuses()
                            and not native('IsCutscenePlaying', true)

                        if common and hasScreenCoord and screenX == 0 and screenY == 0
                            and onScreen and occluded
                        then
                            report('AntiFreeCam', 'Player tried to use free cam (V69)')
                        elseif common and renderingCam ~= -1
                            and not installerCamera
                            and not distanceIsLegit
                            and not native('IsCinematicCamRendering', true)
                            and not native('IsCinematicIdleCamRendering', true)
                            and trustedSessionState.sessionAdmittedAt ~= 0
                            and (freecamNow - trustedSessionState.sessionAdmittedAt) % 4294967296 >= 30000
                        then
                            confirm(
                                'AntiFreeCam', 'freecam-rendering-camera', 2, 9000,
                                'Player tried to use free cam (V70)', 'camera'
                            )
                        elseif common and renderingCam == -1 and not onScreen
                            and not native('IsCinematicIdleCamRendering', true)
                            and native('IsCinematicCamRendering', false)
                            and (isCamFoot or not distanceIsLegit)
                            and not native('IsCinematicCamInputActive', true)
                            and (isCamFoot or (isCamVehicle and not isFirstPersonCam))
                        then
                            report('AntiFreeCam', 'Player tried to use free cam (V71)')
                        elseif common and renderingCam == -1 and distanceIsLegit
                            and native('IsGameplayCamRendering', false)
                            and not native('IsCinematicCamRendering', true)
                            and not native('IsCinematicCamInputActive', true)
                            and not native('IsCinematicIdleCamRendering', true)
                            and not native('IsPlayerCamControlDisabled', true)
                            and not native('IsFirstPersonAimCamActive', true)
                            and isCamFoot and native('GetFollowPedCamViewMode', -1) == 1
                            and native('IsFollowPedCamActive', false)
                            and hasScreenCoord and screenX == -1.0 and screenY == -1.0
                            and onScreen and occluded and not native('IsCamInterpolating', true, renderingCam)
                            and native('GetPedMovementClipset', 0, ped) ~= native('GetHashKey', 0, 'move_ped_crouched')
                            and not native('IsEntityPositionFrozen', true, ped)
                            and sameRotation and native('IsPlayerFreeForAmbientTask', false, playerId)
                        then
                            confirm(
                                'AntiFreeCam', 'freecam-occluded-foot', 2, 9000,
                                'Player tried to use free cam (V72)', 'camera'
                            )
                        elseif common and renderingCam == -1
                            and ((hasScreenCoord and screenX == -1.0 and screenY == -1.0) or occluded)
                            and not onScreen and not native('IsCinematicIdleCamRendering', true)
                            and not native('IsCinematicCamRendering', true) and distanceIsLegit
                            and not isFirstPersonCam
                            and (not inVehicle or native('GetVehicleClass', 99, native('GetVehiclePedIsIn', 0, ped, false)) < 10)
                            and not native('IsCamInterpolating', true, renderingCam)
                            and native('IsPlayerFreeForAmbientTask', false, playerId)
                            and native('GetPedMovementClipset', 0, ped) ~= native('GetHashKey', 0, 'move_ped_crouched')
                            and not attachedToPlayer and not native('IsEntityAttached', true, ped)
                            and native('GetEntityAlpha', 255, ped) == 255
                        then
                            confirm(
                                'AntiFreeCam', 'freecam-occluded', 2, 9000,
                                'Player tried to use free cam (V73)', 'camera'
                            )
                        elseif common
                            and renderingCam == -1 and viewModeContext <= 2
                            and not native('IsCinematicCamRendering', true)
                            and not native('IsCinematicIdleCamRendering', true)
                            and not native('IsPedFalling', true, ped)
                            and native('GetGameplayCamFov', 0.0) >= 50.0
                            and native('GetGameplayCamFov', 0.0) <= 52.0
                            and not distanceIsLegit and not native('IsPedOnVehicle', true, ped)
                            and not native('IsPedInParachuteFreeFall', true, ped)
                            and native('GetVehiclePedIsEntering', 0, ped) == 0
                            and not native('IsPedJumpingOutOfVehicle', true, ped)
                            and not native('IsEntityAttached', true, ped) and not attachedToPlayer
                        then
                            confirm(
                                'AntiFreeCam', 'freecam-distance-fov', 2, 9000,
                                'Player tried to use free cam (V74)', 'camera'
                            )
                        end
                        state.freecamLastRotation = not whitelistedCamera and camRotation or nil
                    elseif not enabled('AntiFreeCam') then
                        state.freecamNextCheckAt = 0
                        state.freecamLastRotation = nil
                        resetStrike('freecam-rendering-camera')
                        resetStrike('freecam-occluded-foot')
                        resetStrike('freecam-occluded')
                        resetStrike('freecam-distance-fov')
                    end
                    sliceSnapshot.state, sliceSnapshot.ped, sliceSnapshot.playerId = state, ped, playerId
                    sliceSnapshot.dead, sliceSnapshot.previousPed = dead, previousPed
                    sliceSnapshot.transitionSettling = transitionSettling
            return true
        end
        local function slicePed() LPH_ATTRIBUTES(PRESET(FAST))
                    local state, ped, playerId, dead = sliceSnapshot.state, sliceSnapshot.ped, sliceSnapshot.playerId, sliceSnapshot.dead
                    local transitionSettling, inVehicle = sliceSnapshot.transitionSettling, sliceSnapshot.inVehicle
                    local detectionNow = sliceSnapshot.now
                    if Trusted.PROFILER_SCOPES then legacySection('legacy:invisible') end
                    if enabled('Invisible') and (state.invisibleNextCheckAt == 0
                        or (detectionNow - state.invisibleNextCheckAt) % 4294967296 < 2147483648)
                    then
                        state.invisibleNextCheckAt = (detectionNow + (state.invisibleNextCheckAt == 0 and 13000 or 10000)) % 4294967296
                        local invisible = not native('IsEntityVisibleToScript', true, ped)
                            or not native('IsEntityVisible', true, ped)
                            or native('GetEntityAlpha', 255, ped) < 180
                        local menuFocused = Trusted.foreignNuiFocusExcuses()
                        local sceneHeld = invisible and not menuFocused and not transitionSettling
                            and (native('IsEntityPositionFrozen', false, ped)
                                or native('IsPlayerCamControlDisabled', false, playerId)
                                or Trusted.installedStateHeld('visibility', ped)
                                or Trusted.installedStateHeld('alpha', ped))
                        if menuFocused or transitionSettling or sceneHeld then
                            resetStrike('invisible')
                        elseif invisible and not hasGrant('appearance') and not dead
                            and not native('IsEntityAttached', false, ped)
                        then
                            confirm(
                                'Invisible', 'invisible', 2, 15000,
                                'Player tried to use invisible (V75)', 'appearance'
                            )
                        end
                    elseif not enabled('Invisible') then
                        state.invisibleNextCheckAt = 0
                        resetStrike('invisible')
                    end

                    if Trusted.PROFILER_SCOPES then legacySection('legacy:invincible') end
                    if enabled('AntiInvincible') and (state.protectionNextCheckAt == 0
                        or (detectionNow - state.protectionNextCheckAt) % 4294967296 < 2147483648)
                    then
                        state.protectionNextCheckAt = (detectionNow + 2250) % 4294967296
                        local invincibleMenuFocused = Trusted.foreignNuiFocusExcuses()
                        local invincibleStateValid = not hasGrant('protection') and not dead
                            and not native('IsEntityPositionFrozen', false, ped)
                            and not native('IsPlayerCamControlDisabled', false, playerId)
                            and not native('IsPedRunningRagdollTask', false, ped)
                        local heldInvincible, heldUndamageable = false, false
                        for _, holder in Trusted.pairs(trustedSessionState.installedProtectionHolders) do
                            if holder.ped == nil or holder.ped == ped then
                                if holder.group == 'invincible' then heldInvincible = true end
                                heldUndamageable = true
                            end
                        end
                        if invincibleMenuFocused or transitionSettling then
                            resetStrike('invincible-flag')
                            resetStrike('invincible-damageable')
                        elseif invincibleStateValid then
                            if heldInvincible then
                                resetStrike('invincible-flag')
                            elseif native('GetPlayerInvincible', false, playerId)
                                or native('GetPlayerInvincible_2', false, playerId)
                            then
                                confirm('AntiInvincible', 'invincible-flag', 2, 10000,
                                    'Player tried to use invincible (V76)', 'protection')
                            end
                            if heldUndamageable then
                                resetStrike('invincible-damageable')
                            elseif not native('GetEntityCanBeDamaged', true, ped) then
                                confirm('AntiInvincible', 'invincible-damageable', 2, 10000,
                                    'Player tried to use invincible (V77)', 'protection')
                            end
                            if native('GetPedConfigFlag', false, ped, 6, true) then
                                report('AntiInvincible', 'Player tried to use invincible (V78)')
                            end
                        end
                    elseif not enabled('AntiInvincible') then
                        state.protectionNextCheckAt = 0
                        resetStrike('invincible-flag')
                        resetStrike('invincible-damageable')
                    end

                    if Trusted.PROFILER_SCOPES then legacySection('legacy:health') end
                    if enabled('AntiOverrideHealthStats') and not hasGrant('protection') and not dead then
                        local health = native('GetEntityHealth', 0, ped)
                        local maxHealth = native('GetEntityMaxHealth', 0, ped)
                        local armour = native('GetPedArmour', 0, ped)
                        if (health > 200 or maxHealth > 200) and not Trusted.installedStateHeld('max-health', ped)
                            or armour > 100 and not Trusted.installedStateHeld('max-armour')
                        then
                            report('AntiOverrideHealthStats', 'Player tried to override health stats (V79)')
                        end
                    end

                    if enabled('AntiInfiniteRefill') and not hasGrant('protection') and not dead then
                        local health = native('GetEntityHealth', 0, ped)
                        if state.lastHealth and health - state.lastHealth >= 40 then
                            confirm(
                                'AntiInfiniteRefill', 'health-refill', 2, 8000,
                                Trusted.string.format('Player tried to use infinite refill (V80): %d', health - state.lastHealth),
                                'protection'
                            )
                        end
                        state.lastHealth = health
                    else
                        state.lastHealth = native('GetEntityHealth', 0, ped)
                    end

                    if enabled('AntiInfiniteRefill') and not hasGrant('protection') and not dead then
                        local armourValue = native('GetPedArmour', 0, ped)
                        if Trusted.type(armourValue) == 'number'
                            and Trusted.type(state.lastArmourValue) == 'number'
                            and armourValue - state.lastArmourValue >= 40
                            and not Trusted.installedStateHeld('armour', ped, nil, nil, detectionNow)
                        then
                            confirm(
                                'AntiInfiniteRefill', 'armour-refill', 2, 8000,
                                'Player tried to use infinite refill (V81)',
                                'protection'
                            )
                        end
                        state.lastArmourValue =
                            Trusted.type(armourValue) == 'number' and armourValue or nil
                    else
                        state.lastArmourValue = native('GetPedArmour', 0, ped)
                    end

                    if enabled('AntiAmmoGive') and not hasGrant('weapon') and not dead then
                        local currentWeapon = native('GetSelectedPedWeapon', 0, ped)
                        local ammoTotal = native('GetAmmoInPedWeapon', -1, ped, currentWeapon)
                        local previousAmmo = state.lastAmmoTotal
                        if Trusted.type(ammoTotal) == 'number' and ammoTotal >= 0
                            and Trusted.type(previousAmmo) == 'table'
                            and previousAmmo.weapon == currentWeapon
                            and Trusted.type(previousAmmo.total) == 'number'
                            and ammoTotal - previousAmmo.total >= 60
                        then
                            confirm(
                                'AntiAmmoGive', 'ammo-given', 2, 10000,
                                'Player tried to give ammo (V82)',
                                'weapon'
                            )
                        end
                        state.lastAmmoTotal = Trusted.type(ammoTotal) == 'number'
                            and { weapon = currentWeapon, total = ammoTotal } or nil
                    else
                        state.lastAmmoTotal = nil
                    end

                    if Trusted.PROFILER_SCOPES then legacySection('legacy:animation') end
                    if enabled('ForcedAnimationBlock') and not dead then
                        local blacklist = trustedSessionState.legacyDetectionPolicy.BlackListedAnimations
                        if Trusted.type(blacklist) == 'table' then
                            local isPlayingAnim = privatePinnedNative('IsEntityPlayingAnim')
                            if isPlayingAnim then
                                for index = 1, #blacklist do
                                    local entry = blacklist[index]
                                    if Trusted.type(entry) == 'string' then
                                        local separator = Trusted.string.find(entry, '|', 1, true)
                                        local dictionary = separator and Trusted.string.sub(entry, 1, separator - 1)
                                        local clip = separator and Trusted.string.sub(entry, separator + 1)
                                        if dictionary and clip and #dictionary > 0 and #clip > 0 then
                                            local ok, playing = Trusted.pcall(isPlayingAnim, ped, dictionary, clip, 3)
                                            if ok and playing == true then
                                                native('ClearPedTasks', nil, ped)
                                                Trusted.devLog(Trusted.string.format(
                                                    'ForcedAnimationBlock cleared blacklisted animation %s', entry
                                                ))
                                                break
                                            end
                                        end
                                    end
                                end
                            end
                        end
                    end


                    if Trusted.PROFILER_SCOPES then legacySection('legacy:combatProofs') end
                    if enabled('AntiNoCombatDamages') and (state.combatProofNextCheckAt == 0
                        or (detectionNow - state.combatProofNextCheckAt) % 4294967296 < 2147483648)
                    then
                        state.combatProofNextCheckAt = (detectionNow + 2250) % 4294967296
                    if not hasGrant('protection') and not dead and not Trusted.installedCombatProofsHeld(ped) then
                        local callOk, nativeOk, bulletProof, _, _, _, meleeProof =
                            Trusted.pcall(privatePinnedNative('GetEntityProofs'), ped)
                        local proofReadOk = callOk and (nativeOk == true or nativeOk == 1)
                        local proofed = proofReadOk and (bulletProof == true or bulletProof == 1
                            or meleeProof == true or meleeProof == 1)
                        if proofed then
                            confirm('AntiNoCombatDamages', 'combat-proofs', 3, 9000,
                                'Player tried to use no combat damages (V83)')
                        else
                            resetStrike('combat-proofs')
                        end
                    else
                        resetStrike('combat-proofs')
                    end
                    elseif not enabled('AntiNoCombatDamages') then
                        state.combatProofNextCheckAt = 0
                    end

                    if enabled('AntiNoRagdoll') and (state.ragdollNextCheckAt == 0
                        or (detectionNow - state.ragdollNextCheckAt) % 4294967296 < 2147483648)
                    then
                        state.ragdollNextCheckAt = (detectionNow + 5000) % 4294967296
                    if not hasGrant('appearance') and not dead and not inVehicle
                        and not transitionSettling
                        and native('IsPlayerFreeForAmbientTask', false, playerId)
                        and not native('IsPedJumpingOutOfVehicle', false, ped)
                        and not native('IsPedJacking', false, ped)
                        and not native('IsPedRunningRagdollTask', false, ped)
                        and not native('IsEntityPositionFrozen', false, ped)
                        and native('IsPlayerControlOn', true, playerId)
                        and not native('IsEntityAttached', false, ped)
                        and not Trusted.installedStateHeld('ragdoll', ped)
                    then
                        if not native('CanPedRagdoll', true, ped) then
                            confirm('AntiNoRagdoll', 'no-ragdoll', 2, 15000,
                                'Player tried to use no ragdoll (V84)')
                        end
                    end
                    elseif not enabled('AntiNoRagdoll') then
                        state.ragdollNextCheckAt = 0
                        resetStrike('no-ragdoll')
                    end

                    if Trusted.PROFILER_SCOPES then legacySection('legacy:spectateJumpStamina') end
                    if enabled('AntiSpectate') and not hasGrant('camera')
                        and not Trusted.installedStateHeld('spectator')
                    then
                        state.spectate = native('NetworkIsInSpectatorMode', false)
                            and (state.spectate + 1) or 0
                    else
                        state.spectate = 0
                    end
                    if state.spectate >= 3 then report('AntiSpectate', 'Player tried to spectate (V85)') end

                    if enabled('AntiSuperJump') and not hasGrant('movement')
                        and native('IsPedDoingBeastJump', false, ped)
                        and not Trusted.installedStateHeld('superjump', nil, nil, nil, detectionNow)
                    then
                        report('AntiSuperJump', 'Player tried to use super jump (V86)')
                    end

                    if enabled('AntiInfiniteStamina') and not hasGrant('stamina')
                        and not Trusted.recentStamp(trustedSessionState.installedStaminaActionAt, detectionNow, 5000)
                        and native('IsPedSprinting', false, ped)
                    then
                        local stamina = native('GetPlayerSprintStaminaRemaining', 0, playerId)
                        state.stamina = stamina >= 99.5 and (state.stamina + 1) or 0
                    else
                        state.stamina = 0
                    end
                    if state.stamina >= 6 then report('AntiInfiniteStamina', 'Player tried to use infinite stamina (V87)') end

                    if Trusted.PROFILER_SCOPES then legacySection('legacy:pedChecks') end
                    if enabled('AntiNightVisions') and (state.nightVisionNextCheckAt == 0
                        or (detectionNow - state.nightVisionNextCheckAt) % 4294967296 < 2147483648)
                    then
                        state.nightVisionNextCheckAt = (detectionNow + (state.nightVisionNextCheckAt == 0 and 11500 or 10000)) % 4294967296
                    if not hasGrant('camera')
                        and not native('IsPedInAnyHeli', false, ped)
                        and native('IsGameplayCamRendering', true)
                    then
                        local active = (native('GetUsingnightvision', false) and not Trusted.installedStateHeld('nightvision'))
                            or (native('GetUsingseethrough', false) and not Trusted.installedStateHeld('seethrough'))
                        if active then
                            report('AntiNightVisions', 'Player tried to use night visions (V88)')
                        end
                    end
                    elseif not enabled('AntiNightVisions') then
                        state.nightVisionNextCheckAt = 0
                    end

                    if enabled('AntiPedModelChange') and (state.pedModelNextCheckAt == 0
                        or (detectionNow - state.pedModelNextCheckAt) % 4294967296 < 2147483648)
                    then
                        state.pedModelNextCheckAt = (detectionNow + 2250) % 4294967296
                        local model = native('GetEntityModel', 0, ped)
                        local pendingTransition = state.pendingModelTransition
                        if pendingTransition then
                            local transitionAge = (detectionNow - pendingTransition.observedAt) % 4294967296
                            local transitionStillValid = transitionAge <= 5000
                                and pendingTransition.ped == ped and pendingTransition.to == model
                                and not dead and native('HasModelLoaded', false, model)
                            if transitionAge < 500 then
                            elseif transitionStillValid then
                                if report('AntiPedModelChange', 'Player tried to change ped model (V89)') then
                                    state.pendingModelTransition = nil
                                end
                            else
                                state.pendingModelTransition = nil
                            end
                        end
                        if state.lastModel and state.lastModel ~= 0 and model ~= 0
                            and model ~= state.lastModel and not hasGrant('appearance')
                            and native('HasModelLoaded', false, model)
                        then
                            report('AntiPedModelChange', 'Player tried to change ped model (V90)')
                        end
                        state.lastModel = model
                        state.modelMismatch = 0
                    elseif not enabled('AntiPedModelChange') then
                        state.pedModelNextCheckAt = 0
                        state.lastModel = native('GetEntityModel', 0, ped)
                        state.modelMismatch = 0
                        state.pendingModelTransition = nil
                    end

                    if enabled('AntiAFKBypass') and (state.afkNextCheckAt == 0
                        or (detectionNow - state.afkNextCheckAt) % 4294967296 < 2147483648)
                    then
                        state.afkNextCheckAt = (detectionNow + (state.afkNextCheckAt == 0 and 16000 or 10000)) % 4294967296
                        for i = 1, #suite.afkTasks do
                            if native('GetIsTaskActive', false, ped, suite.afkTasks[i]) then
                                report('AntiAFKBypass',
                                    'Player tried to use afk bypass (V91)')
                                break
                            end
                        end
                    elseif not enabled('AntiAFKBypass') then
                        state.afkNextCheckAt = 0
                    end

                    if enabled('AntiInputBox') and not hasGrant('ui')
                        and native('UpdateOnscreenKeyboard', 1) == 0
                    then
                        report('AntiInputBox', 'Player tried to use input box (V92)')
                    end
            return true
        end
        local function sliceWeaponScan() LPH_ATTRIBUTES(PRESET(FAST))
                    local state, ped, playerId, dead = sliceSnapshot.state, sliceSnapshot.ped, sliceSnapshot.playerId, sliceSnapshot.dead
                    local transitionSettling = sliceSnapshot.transitionSettling
                    local detectionNow = sliceSnapshot.now
                    if Trusted.PROFILER_SCOPES then legacySection('legacy:pickups') end
                    if enabled('AntiPickupSpawn') then
                        if Trusted.type(state.pickupHashes) ~= 'table' then
                            state.pickupHashes = {}
                            for index = 1, #suite.standardWeaponNames do
                                state.pickupHashes[#state.pickupHashes + 1] = native(
                                    'GetHashKey',
                                    0,
                                    'PICKUP_' .. suite.standardWeaponNames[index]
                                )
                            end
                            for index = 1, #suite.extraPickupNames do
                                state.pickupHashes[#state.pickupHashes + 1] = native(
                                    'GetHashKey',
                                    0,
                                    suite.extraPickupNames[index]
                                )
                            end
                        end
                        local pickupTotal = #state.pickupHashes
                        local pickupCount = pickupTotal
                        if pickupTotal > 0 and state.pickupNextCheckAt ~= 0 then
                            pickupCount = Trusted.pickupSliceCount(
                                pickupTotal, (detectionNow - state.pickupNextCheckAt) % 4294967296, 10000
                            )
                            local pickupCap = Trusted.math.floor(
                                (pickupTotal + Trusted.PICKUP_WARMUP_CYCLES - 1) / Trusted.PICKUP_WARMUP_CYCLES
                            )
                            if pickupCount > pickupCap then pickupCount = pickupCap end
                        end
                        if state.pickupNextCheckAt == 0 then
                            state.pickupCursor = 0
                            state.pickupNextCheckAt = detectionNow
                            state.pickupWarmupLeft = Trusted.PICKUP_WARMUP_CYCLES
                            state.pickupWarmupDone = 0
                        elseif pickupCount > 0 then
                            state.pickupNextCheckAt = (state.pickupNextCheckAt
                                + Trusted.math.floor(pickupCount * 10000 / pickupTotal)) % 4294967296
                        end
                        if (state.pickupWarmupLeft or 0) > 0 and pickupTotal > 0 then
                            pickupCount = Trusted.math.floor(
                                (pickupTotal - state.pickupWarmupDone + state.pickupWarmupLeft - 1) / state.pickupWarmupLeft
                            )
                            state.pickupWarmupDone = state.pickupWarmupDone + pickupCount
                            state.pickupWarmupLeft = state.pickupWarmupLeft - 1
                            state.pickupNextCheckAt = detectionNow
                        end
                        local pickupCursor = state.pickupCursor or 0
                        for step = 0, pickupCount - 1 do
                            local index = (pickupCursor + step) % pickupTotal + 1
                            togglePickupForPlayer(playerId, state.pickupHashes[index], false)
                        end
                        if pickupTotal > 0 then state.pickupCursor = (pickupCursor + pickupCount) % pickupTotal end
                        state.pickupSuppressionApplied = true
                    elseif not enabled('AntiPickupSpawn') then
                        state.pickupNextCheckAt = 0
                        if state.pickupSuppressionApplied and Trusted.type(state.pickupHashes) == 'table' then
                            for index = 1, #state.pickupHashes do
                                togglePickupForPlayer(playerId, state.pickupHashes[index], true)
                            end
                            state.pickupSuppressionApplied = false
                        end
                    end

                    if Trusted.PROFILER_SCOPES then legacySection('legacy:weaponScan') end
                    if (enabled('AntiWeaponSpawner') or enabled('WeaponBlacklist'))
                        and (state.weaponInventoryNextCheckAt == 0
                            or (detectionNow - state.weaponInventoryNextCheckAt) % 4294967296 < 2147483648)
                    then
                        state.weaponInventoryNextCheckAt = (detectionNow + weaponBaselineLimits.scanIntervalMs) % 4294967296
                        if Trusted.type(state.weaponCatalog) ~= 'table' then
                            state.weaponCatalog = buildWeaponCatalog()
                        end
                        local inventoryBaselineReady, inventoryBaselineIntact =
                            weaponInventoryBaselineLatch('read', state)
                        if inventoryBaselineIntact ~= true and reportTamper then
                            reportTamper('wails-private-state-leak', 'weapon-inventory-baseline')
                        end
                        local disarmedAmmo = state.disarmedWeaponAmmo
                        if Trusted.type(disarmedAmmo) ~= 'table' then
                            disarmedAmmo = {}
                            state.disarmedWeaponAmmo = disarmedAmmo
                        end
                        local suspectAmmo = state.suspectWeaponAmmo
                        if Trusted.type(suspectAmmo) ~= 'table' then
                            suspectAmmo = {}
                            state.suspectWeaponAmmo = suspectAmmo
                        end
                        local reportedAt = state.weaponReportedAt
                        if Trusted.type(reportedAt) ~= 'table' then
                            reportedAt = {}
                            state.weaponReportedAt = reportedAt
                        end
                        if state.weaponBaselineDeadlineAt == 0 then
                            state.weaponBaselineDeadlineAt =
                                (detectionNow + weaponBaselineLimits.deadlineMs) % 4294967296
                        end
                        local admittedAt = trustedSessionState.sessionAdmittedAt
                        local baselineGateOpen = (detectionNow - state.weaponBaselineDeadlineAt)
                            % 4294967296 < 2147483648
                        if not baselineGateOpen and Trusted.type(admittedAt) == 'number'
                            and admittedAt ~= 0
                        then
                            local admittedFor = (detectionNow - admittedAt) % 4294967296
                            baselineGateOpen = admittedFor < 2147483648
                                and admittedFor >= weaponBaselineLimits.admitGraceMs
                        end
                        if dead then baselineGateOpen = false end
                        local observedWeapons = {}
                        local hasPedGotWeaponFn = privatePinnedNative('HasPedGotWeapon')
                        local getAmmoInClipFn = privatePinnedNative('GetAmmoInClip')
                        local scanInterrupted = false
                        local walkCatalog, walkPcall = state.weaponCatalog, Trusted.pcall
                        local prefetchedOwned = weaponPrefetch ~= nil and weaponPrefetch.ped == ped
                            and weaponPrefetch.catalog == walkCatalog and weaponPrefetch.owned or nil
                        for index = 1, #walkCatalog do
                            local candidate = walkCatalog[index]
                            local candidateHash = candidate.hash
                            if candidateHash ~= -1569615261 then
                                local ownsWeapon = prefetchedOwned and prefetchedOwned[candidateHash]
                                if ownsWeapon == nil then
                                    local ownsOk
                                    ownsOk, ownsWeapon = walkPcall(
                                        hasPedGotWeaponFn, ped, candidateHash, false
                                    )
                                    ownsWeapon = ownsOk and (ownsWeapon == true or ownsWeapon == 1)
                                    if not ownsWeapon then
                                        local clipOk, hasClip = walkPcall(
                                            getAmmoInClipFn, ped, candidateHash
                                        )
                                        ownsWeapon = clipOk and (hasClip == true or hasClip == 1)
                                    end
                                end
                                if ownsWeapon then
                                    observedWeapons[candidate.normalized] = true
                                    if transitionSettling and enabled('AntiWeaponSpawner')
                                        and disarmedAmmo[candidate.normalized] == nil
                                    then
                                        local sparedLocally = allowedWeaponsAuthority(
                                            'contains', state, candidate.normalized
                                        )
                                        if not sparedLocally
                                            and not Trusted.IsInstalledWeaponAllowed(candidate.normalized)
                                        then
                                            local ammo = native(
                                                'GetAmmoInPedWeapon', -1, ped, candidate.hash
                                            )
                                            if Trusted.type(ammo) == 'number' and ammo > 0
                                                and setWeaponAmmo(ped, candidate.hash, 0)
                                            then
                                                disarmedAmmo[candidate.normalized] =
                                                    { hash = candidate.hash, ammo = ammo }
                                            end
                                        end
                                    end
                                    local blacklistedWeapon = policyHashName(
                                        'BlackListedWeapons',
                                        candidate.hash
                                    )
                                    if enabled('WeaponBlacklist') and blacklistedWeapon then
                                        removeWeaponFromPed(ped, candidate.hash)
                                        report('WeaponBlacklist', 'Player tried to use blacklisted weapon (V93): ' .. blacklistedWeapon)
                                        scanInterrupted = true
                                        break
                                    elseif not inventoryBaselineReady
                                        or (transitionSettling and state.settleFromPedChange == true)
                                    then
                                        local _, allowedStateIntact = allowedWeaponsAuthority(
                                            'allow', state, candidate.normalized, allowedWeaponsMutation
                                        )
                                        if allowedStateIntact ~= true and reportTamper then
                                            reportTamper('wails-private-state-leak', 'allowed-weapon-baseline')
                                        end
                                    elseif enabled('AntiWeaponSpawner') and not transitionSettling then
                                        local locallyAllowed, allowedStateIntact = allowedWeaponsAuthority(
                                            'contains', state, candidate.normalized
                                        )
                                        if allowedStateIntact ~= true and reportTamper then
                                            reportTamper('wails-private-state-leak', 'allowed-weapon-read')
                                        end
                                        local attributed = locallyAllowed
                                        if not attributed
                                            and Trusted.IsInstalledWeaponAllowed(candidate.normalized)
                                        then
                                            local _, pinIntact = allowedWeaponsAuthority(
                                                'allow', state, candidate.normalized, allowedWeaponsMutation
                                            )
                                            if pinIntact ~= true and reportTamper then
                                                reportTamper(
                                                    'wails-private-state-leak', 'allowed-weapon-attribution-pin'
                                                )
                                            end
                                            attributed = true
                                        end
                                        local suspect = suspectAmmo[candidate.normalized]
                                        local strikeKey = 'weapon-unattributed:'
                                            .. Trusted.tostring(candidate.normalized)
                                        if attributed then
                                            if suspect ~= nil then
                                                setWeaponAmmo(ped, suspect.hash, suspect.ammo)
                                                suspectAmmo[candidate.normalized] = nil
                                                reportedAt[candidate.normalized] = nil
                                                resetStrike(strikeKey)
                                            end
                                        else
                                            if suspect == nil then
                                                local ammo = native(
                                                    'GetAmmoInPedWeapon', -1, ped, candidate.hash
                                                )
                                                suspectAmmo[candidate.normalized] = {
                                                    hash = candidate.hash,
                                                    ammo = Trusted.type(ammo) == 'number'
                                                        and ammo > 0 and ammo or 0,
                                                }
                                                setWeaponAmmo(ped, candidate.hash, 0)
                                            end
                                            local lastReportedAt = reportedAt[candidate.normalized]
                                            local awaitingVerdict = lastReportedAt ~= nil
                                                and (detectionNow - lastReportedAt) % 4294967296
                                                    < weaponBaselineLimits.reportRepeatMs
                                            if not awaitingVerdict and confirm(
                                                'AntiWeaponSpawner',
                                                strikeKey,
                                                weaponBaselineLimits.confirmSamples,
                                                weaponBaselineLimits.confirmWindowMs,
                                                'Player tried to use weapon spawner (V94): ' .. candidate.name
                                            ) then
                                                reportedAt[candidate.normalized] = detectionNow
                                            end
                                        end
                                    end
                                end
                            end
                        end
                        local missStreak = state.weaponMissStreak
                        if Trusted.type(missStreak) ~= 'table' then
                            missStreak = {}
                            state.weaponMissStreak = missStreak
                        end
                        local suspectIdle = Trusted.next(suspectAmmo) == nil
                        local reportedIdle = Trusted.next(reportedAt) == nil
                        local unownedWeapons, droppedSuspects = Trusted.weaponCatalogPartition(
                            state.weaponCatalog, observedWeapons, missStreak, scanInterrupted,
                            suspectAmmo, reportedAt, suspectIdle, reportedIdle
                        )
                        for index = 1, #droppedSuspects do
                            resetStrike('weapon-unattributed:' .. Trusted.tostring(droppedSuspects[index]))
                        end
                        local evictableWeapons = {}
                        if not transitionSettling and not dead then
                            evictableWeapons = Trusted.weaponMissEvictions(
                                unownedWeapons, missStreak, weaponBaselineLimits.evictionMisses
                            )
                        end
                        if #evictableWeapons > 0 then
                            local _, allowedStateIntact = allowedWeaponsBatch(
                                'remove', state, evictableWeapons, allowedWeaponsMutation
                            )
                            if allowedStateIntact ~= true and reportTamper then
                                reportTamper('wails-private-state-leak', 'allowed-weapon-remove')
                            end
                        end
                        if not transitionSettling then
                            for _, entry in Trusted.pairs(disarmedAmmo) do
                                if Trusted.type(entry) == 'table' then
                                    setWeaponAmmo(ped, entry.hash, entry.ammo)
                                end
                            end
                            disarmedAmmo = {}
                            state.disarmedWeaponAmmo = disarmedAmmo
                            if baselineGateOpen and not scanInterrupted then
                                local baselineMarked, baselineMarkIntact =
                                    weaponInventoryBaselineLatch('mark', state)
                                if (baselineMarked ~= true or baselineMarkIntact ~= true) and reportTamper then
                                    reportTamper('wails-private-state-leak', 'weapon-inventory-baseline-mark')
                                end
                            end
                        end
                    elseif not (enabled('AntiWeaponSpawner') or enabled('WeaponBlacklist')) then
                        state.weaponInventoryNextCheckAt = 0
                        state.weaponCatalog = nil
                    end
            return true
        end
        local function sliceWeaponHits() LPH_ATTRIBUTES(PRESET(FAST))
                    local state, ped, playerId, dead = sliceSnapshot.state, sliceSnapshot.ped, sliceSnapshot.playerId, sliceSnapshot.dead
                    local previousPed, inVehicle = sliceSnapshot.previousPed, sliceSnapshot.inVehicle
                    local detectionNow = sliceSnapshot.now
                    local selectedWeapon = native('GetSelectedPedWeapon', 0, ped)
                    if Trusted.PROFILER_SCOPES then legacySection('legacy:weaponHeld') end
                    local holding, weapon = false, selectedWeapon
                    local weaponCallOk, weaponHolding, currentWeapon =
                        Trusted.pcall(privatePinnedNative('GetCurrentPedWeapon'), ped, true)
                    if weaponCallOk then
                        holding = weaponHolding == true or weaponHolding == 1
                        weapon = currentWeapon or weapon
                    end
                    if enabled('AntiWeaponSpawner') and weaponCallOk then
                        local armed = native('IsPedArmed', false, ped, 7)
                        local bestWeapon = native('GetBestPedWeapon', 0, ped, false)
                        local ownershipReason
                        local currentWeaponValid = Trusted.type(currentWeapon) == 'number'
                            and currentWeapon >= -2147483648 and currentWeapon <= 4294967295
                            and currentWeapon == Trusted.math.floor(currentWeapon)
                            and currentWeapon ~= 0 and currentWeapon ~= -1569615261
                            and currentWeapon ~= 2725352035
                        local ownsCurrentWeapon
                        if holding and currentWeaponValid then
                            ownsCurrentWeapon = native('HasPedGotWeapon', nil, ped, currentWeapon, false)
                        end
                        local currentWeaponUnowned = ownsCurrentWeapon == false or ownsCurrentWeapon == 0
                        local validHoldingType = Trusted.type(weaponHolding) == 'boolean'
                            or Trusted.type(weaponHolding) == 'number'
                                and (weaponHolding == 0 or weaponHolding == 1)
                        if not validHoldingType then
                            report('AntiWeaponSpawner', 'Player tried to use weapon spawner (V95)')
                        elseif holding and weapon == -1569615261 then
                            report('AntiWeaponSpawner', 'Player tried to use weapon spawner (V96)')
                        elseif holding and currentWeaponUnowned
                            and not dead and not inVehicle
                            and native('IsPlayerFreeForAmbientTask', false, playerId) and armed
                        then
                            ownershipReason = 'Player tried to use weapon spawner (V168)'
                        elseif not holding and weapon == -1569615261 and armed then
                            report('AntiWeaponSpawner', 'Player tried to use weapon spawner (V97)')
                        elseif holding and selectedWeapon == -1569615261 and weapon ~= 0
                            and weapon ~= selectedWeapon
                            and currentWeaponUnowned
                        then
                            ownershipReason = 'Player tried to use weapon spawner (V169)'
                        elseif not holding and weapon == 0 and selectedWeapon ~= weapon
                            and bestWeapon ~= weapon and selectedWeapon == -1569615261
                        then
                            report('AntiWeaponSpawner', 'Player tried to use weapon spawner (V98)')
                        elseif not holding and weapon == -1569615261
                            and native('GetWeaponObjectFromPed', 0, ped, false) > 0
                        then
                            confirm(
                                'AntiWeaponSpawner', 'weapon-spoof-object', 2, 10000,
                                'Player tried to use weapon spawner (V99)'
                            )
                        end
                        if ownershipReason and previousPed == ped
                            and native('PlayerPedId', 0) == ped
                            and native('DoesEntityExist', false, ped) == true
                            and Trusted.type(selectedWeapon) == 'number'
                            and selectedWeapon >= -2147483648 and selectedWeapon <= 4294967295
                            and selectedWeapon == Trusted.math.floor(selectedWeapon) and selectedWeapon ~= 0
                        then
                            nextWeaponOwnershipContext = Trusted.tostring(ped) .. ':'
                                .. Trusted.tostring(normalizedWeaponHash(currentWeapon)) .. ':'
                                .. Trusted.tostring(normalizedWeaponHash(selectedWeapon)) .. ':'
                                .. Trusted.tostring(detectionConfigRevision) .. ':' .. ownershipReason
                            if weaponOwnershipContext ~= nextWeaponOwnershipContext then
                                resetStrike('weapon-state-ownership')
                            end
                            confirm('AntiWeaponSpawner', 'weapon-state-ownership', 2, 10000, ownershipReason)
                        end
                    end
                    if holding and weapon ~= 0 and weapon ~= -1569615261 then
                        local blacklistedWeapon = policyHashName('BlackListedWeapons', weapon)
                        if enabled('WeaponBlacklist') and blacklistedWeapon then
                            report('WeaponBlacklist', 'Player tried to use blacklisted weapon (V100): ' .. blacklistedWeapon)
                        end

                        local damageType = native('GetWeaponDamageType', 0, weapon)
                        if state.weaponAmmoNextCheckAt == 0
                            or (detectionNow - state.weaponAmmoNextCheckAt) % 4294967296 < 2147483648
                        then
                            state.weaponAmmoNextCheckAt = (detectionNow + 5000) % 4294967296
                            local weaponGroup = native('GetWeapontypeGroup', 0, weapon)
                            local unexpectedExplosive = (damageType == 5 or damageType == 6 or damageType == 13)
                                and not native('IsPedArmed', false, ped, 2)
                                and weaponGroup ~= native('GetHashKey', 0, 'GROUP_HEAVY')
                            local unexpectedStun = damageType == 4 and weaponGroup ~= 690389602
                            if enabled('ExplosiveBullets') and not hasGrant('weapon')
                                and (unexpectedExplosive or unexpectedStun)
                            then
                                report('ExplosiveBullets',
                                    (unexpectedStun and 'Player tried to use explosive bullets (V166): '
                                        or 'Player tried to use explosive bullets (V167): ') .. Trusted.tostring(weapon))
                            end

                            if enabled('AntiNoRecoil') and not hasGrant('weapon') and damageType == 3
                                and native('GetWeaponRecoilShakeAmplitude', 1.0, weapon) <= 0.0
                                and not Trusted.installedRecoilHeld(ped, weapon)
                            then
                                report('AntiNoRecoil', 'Player tried to use no recoil (V101): ' .. Trusted.tostring(weapon))
                            end

                            if enabled('AntiAmmoCheating') and not hasGrant('weapon') and damageType == 3 then
                                local ammo = native('GetAmmoInPedWeapon', 0, ped, weapon)
                                local clipCallOk, hasClip, clip =
                                    Trusted.pcall(privatePinnedNative('GetAmmoInClip'), ped, weapon)
                                local maxCallOk, hasMaximum, maxAmmo =
                                    Trusted.pcall(privatePinnedNative('GetMaxAmmo'), ped, weapon)
                                if maxCallOk and (hasMaximum == true or hasMaximum == 1)
                                    and Trusted.type(maxAmmo) == 'number' and maxAmmo >= 0
                                    and (ammo > maxAmmo
                                        or (clipCallOk and (hasClip == true or hasClip == 1)
                                            and Trusted.type(clip) == 'number' and clip > maxAmmo))
                                then
                                    report('AntiAmmoCheating', 'Player tried to use ammo cheating (V102)')
                                end
                            end
                        elseif not (enabled('ExplosiveBullets') or enabled('AntiNoRecoil')
                            or enabled('AntiAmmoCheating'))
                        then
                            state.weaponAmmoNextCheckAt = 0
                        end

                    end

                    if Trusted.PROFILER_SCOPES then legacySection('legacy:weaponDamage') end
                    local weaponDamageDue = (enabled('AntiWeaponDamagesModifier') or enabled('AntiWeaponComponentModifier'))
                        and (state.weaponDamageNextCheckAt == 0
                            or (detectionNow - state.weaponDamageNextCheckAt) % 4294967296 < 2147483648)
                    if weaponDamageDue then
                        state.weaponDamageNextCheckAt = (detectionNow + (state.weaponDamageNextCheckAt == 0 and 14500 or 10000)) % 4294967296
                        if state.weaponComponentCursor == nil and enabled('AntiWeaponComponentModifier') then
                            state.weaponComponentCursor = 1
                        end
                    end
                    if state.weaponComponentCursor ~= nil then
                        if enabled('AntiWeaponComponentModifier') then
                            if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin('legacy:weaponComponents') end
                            if Trusted.type(state.weaponComponentHashes) ~= 'table' then
                                state.weaponComponentHashes = {}
                                for componentIndex = 1, #suite.weaponComponentNames do
                                    state.weaponComponentHashes[componentIndex] = native(
                                        'GetHashKey', 0, suite.weaponComponentNames[componentIndex]
                                    )
                                end
                            end
                            local componentHudStatsFn = privatePinnedNative('GetWeaponComponentHudStats')
                            local componentDamageEnabled = enabled('AntiWeaponDamagesModifier')
                            local componentTotal = #suite.weaponComponentNames
                            local componentFirst = state.weaponComponentCursor
                            local componentLast = Trusted.weaponComponentSliceEnd(componentFirst, componentTotal)
                            state.weaponComponentCursor = componentLast < componentTotal and componentLast + 1 or nil
                            for componentIndex = componentFirst, componentLast do
                                local componentName = suite.weaponComponentNames[componentIndex]
                                local componentHash = state.weaponComponentHashes[componentIndex]
                                local statsOk, componentExists = Trusted.pcall(
                                    componentHudStatsFn,
                                    componentHash
                                )
                                if statsOk and (componentExists == true or componentExists == 1) then
                                    local damageModifier = native('GetWeaponComponentDamageModifier', 1.0, componentHash)
                                    local accuracyModifier = native('GetWeaponComponentAccuracyModifier', 1.0, componentHash)
                                    local rangeDamageModifier = native(
                                        'GetWeaponComponentRangeDamageModifier',
                                        1.0,
                                        componentHash
                                    )
                                    local rangeModifier = native('GetWeaponComponentRangeModifier', 1.0, componentHash)
                                    if componentDamageEnabled and damageModifier > 1.1 then
                                        report('AntiWeaponDamagesModifier', 'Player tried to use weapon damages modifier (V103)')
                                        state.weaponComponentCursor = nil
                                        break
                                    elseif accuracyModifier > 1.2 or rangeDamageModifier > 1.0
                                        or rangeModifier > 1.0
                                    then
                                        report('AntiWeaponComponentModifier', 'Player tried to use weapon component modifier (V104)')
                                        state.weaponComponentCursor = nil
                                        break
                                    end
                                end
                            end
                            if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end
                        else
                            state.weaponComponentCursor = nil
                        end
                    end
                    if weaponDamageDue then
                        if enabled('AntiWeaponDamagesModifier') and holding
                            and weapon ~= 0 and weapon ~= -1569615261
                        then
                            if Trusted.type(state.weaponCatalog) ~= 'table' then
                                state.weaponCatalog = buildWeaponCatalog()
                            end
                            local expectedDamage = nil
                            for index = 1, #state.weaponCatalog do
                                local candidate = state.weaponCatalog[index]
                                if candidate.hash == weapon or candidate.normalized == normalizedWeaponHash(weapon) then
                                    expectedDamage = candidate.defaultDamage
                                    break
                                end
                            end
                            local damage = native('GetWeaponDamage', nil, weapon, false)
                            if Trusted.type(damage) == 'number' and Trusted.type(expectedDamage) == 'number'
                                and expectedDamage > 0 and Trusted.math.floor(damage) > expectedDamage + 1
                            then
                                report('AntiWeaponDamagesModifier', Trusted.string.format('Player tried to use weapon damages modifier (V105): %s', Trusted.tostring(weapon)))
                            elseif native('GetWeaponDamageModifier', 1.0, weapon) > 1.1
                                and not Trusted.installedStateHeld('weapon-damage', nil, nil,
                                    Trusted.string.format('%.0f', weapon % 4294967296))
                            then
                                report('AntiWeaponDamagesModifier', 'Player tried to use weapon damages modifier (V106)')
                            elseif native('GetPlayerWeaponDamageModifier', 1.0, playerId) > 1.0
                                and not Trusted.installedStateHeld('player-weapon-damage')
                            then
                                report('AntiWeaponDamagesModifier', 'Player tried to use weapon damages modifier (V107)')
                            elseif native('GetPlayerWeaponDefenseModifier', 1.0, playerId) > 1.0
                                and not Trusted.installedStateHeld('player-weapon-defense')
                            then
                                report('AntiWeaponDamagesModifier', 'Player tried to use weapon damages modifier (V108)')
                            elseif native('GetPlayerWeaponDefenseModifier_2', 1.0, playerId) > 1.0
                                and not Trusted.installedStateHeld('player-weapon-defense-2')
                            then
                                report('AntiWeaponDamagesModifier', 'Player tried to use weapon damages modifier (V109)')
                            elseif native('GetPlayerMeleeWeaponDefenseModifier', 1.0, playerId) > 1.0
                                and not Trusted.installedStateHeld('player-melee-defense')
                            then
                                report('AntiWeaponDamagesModifier', 'Player tried to use weapon damages modifier (V110)')
                            elseif native('GetPlayerMeleeWeaponDamageModifier', 1.0, playerId) > 1.0
                                and not Trusted.installedStateHeld('player-melee-damage')
                            then
                                report('AntiWeaponDamagesModifier', 'Player tried to use weapon damages modifier (V111)')
                            elseif Trusted.type(damage) == 'number' and damage > 0 and expectedDamage == nil then
                                local baseline = state.weaponDamage[weapon]
                                if baseline and damage > baseline * 1.5 + 1.0 then
                                    confirm(
                                        'AntiWeaponDamagesModifier', 'weapon-damage:' .. Trusted.tostring(weapon),
                                        3, 30000, 'Player tried to use weapon damages modifier (V112)'
                                    )
                                elseif not baseline then
                                    state.weaponDamage[weapon] = damage
                                end
                            end
                        end
                    elseif not (enabled('AntiWeaponDamagesModifier') or enabled('AntiWeaponComponentModifier')) then
                        state.weaponDamageNextCheckAt = 0
                    end

                    if Trusted.PROFILER_SCOPES then legacySection('legacy:hitbox') end
                    if enabled('AntiHitboxModifier') and native('HasModelLoaded', false, 1885233650) then
                        local dimensionsOk, minimum, maximum =
                            Trusted.pcall(privatePinnedNative('GetModelDimensions'), 1885233650)
                        if dimensionsOk and minimum and maximum then
                            local minimumX, minimumY, minimumZ = minimum.x, minimum.y, minimum.z
                            local maximumX, maximumY, maximumZ = maximum.x, maximum.y, maximum.z
                            local dimensionsAreFinite = Trusted.type(minimumX) == 'number'
                                and Trusted.type(minimumY) == 'number'
                                and Trusted.type(minimumZ) == 'number'
                                and Trusted.type(maximumX) == 'number'
                                and Trusted.type(maximumY) == 'number'
                                and Trusted.type(maximumZ) == 'number'
                                and minimumX == minimumX and minimumY == minimumY and minimumZ == minimumZ
                                and maximumX == maximumX and maximumY == maximumY and maximumZ == maximumZ
                                and Trusted.math.abs(minimumX) < Trusted.math.huge
                                and Trusted.math.abs(minimumY) < Trusted.math.huge
                                and Trusted.math.abs(minimumZ) < Trusted.math.huge
                                and Trusted.math.abs(maximumX) < Trusted.math.huge
                                and Trusted.math.abs(maximumY) < Trusted.math.huge
                                and Trusted.math.abs(maximumZ) < Trusted.math.huge
                            if dimensionsAreFinite then
                                local minimumDx = minimumX - -0.6095175
                                local minimumDy = minimumY - -0.25
                                local minimumDz = minimumZ - -1.3
                                local maximumDx = maximumX - 0.6099811
                                local maximumDy = maximumY - 0.25
                                local maximumDz = maximumZ - 0.945
                                local minOffset = Trusted.math.sqrt(
                                    minimumDx * minimumDx + minimumDy * minimumDy + minimumDz * minimumDz
                                )
                                local maxOffset = Trusted.math.sqrt(
                                    maximumDx * maximumDx + maximumDy * maximumDy + maximumDz * maximumDz
                                )
                                if minOffset > 0.01 or maxOffset > 0.01 then
                                confirm(
                                    'AntiHitboxModifier', 'hitbox', 3, 9000,
                                    'Player tried to use hitbox modifier (V113)'
                                )
                                end
                            end
                        end
                    elseif enabled('AntiHitboxModifier') then
                        native('RequestModel', nil, 1885233650)
                    end
            return true
        end
        local function sliceSession() LPH_ATTRIBUTES(PRESET(FAST))
                    local state, ped, dead = sliceSnapshot.state, sliceSnapshot.ped, sliceSnapshot.dead
                    if Trusted.PROFILER_SCOPES then legacySection('legacy:executorApi') end
                    if enabled('AntiExecutorApi') then
                        local now = native('GetGameTimer', nil)
                        if Trusted.type(now) == 'number' and now == now and Trusted.math.abs(now) < Trusted.math.huge
                            and (Trusted.type(state.executorApiScanAt) ~= 'number'
                                or (now - state.executorApiScanAt) % 4294967296 >= 5000)
                        then
                            state.executorApiScanAt = now
                            state.executorApiReported = state.executorApiReported or {}
                            for apiName in Trusted.pairs(Trusted.ExecutorApiNames) do
                                local readOk, value = Trusted.pcall(Trusted.rawget, globalEnvironment, apiName)
                                if readOk and value ~= nil and not state.executorApiReported[apiName] then
                                    state.executorApiReported[apiName] = report('AntiExecutorApi', 'Player tried to use executor api (V114)') == true
                                end
                            end
                        end
                    end

                    if Trusted.PROFILER_SCOPES then legacySection('legacy:nativeHookSpoof') end
                    if enabled('AntiNativeHookSpoof') and not dead then
                        local speed = native('GetEntitySpeed', nil, ped)
                        local velocity = native('GetEntityVelocity', nil, ped)
                        local velocityOk, velocitySpeed = Trusted.pcall(function()
                            return Trusted.math.sqrt(velocity.x * velocity.x + velocity.y * velocity.y + velocity.z * velocity.z)
                        end)
                        if speed == 0 and velocityOk and Trusted.type(velocitySpeed) == 'number'
                            and velocitySpeed > 5.0 and velocitySpeed < Trusted.math.huge
                        then
                            confirm(
                                'AntiNativeHookSpoof', 'speed-hook', 3, 10000,
                                'Player tried to use native hook spoof (V115)'
                            )
                        else
                            resetStrike('speed-hook')
                        end
                        local hasUnarmed = native('HasPedGotWeapon', nil, ped, -1569615261, false)
                        if hasUnarmed == false or hasUnarmed == 0 then
                            confirm(
                                'AntiNativeHookSpoof', 'unarmed-hook', 3, 10000,
                                'Player tried to use native hook spoof (V116)'
                            )
                        else
                            resetStrike('unarmed-hook')
                        end
                    else
                        resetStrike('speed-hook')
                        resetStrike('unarmed-hook')
                    end

                    if Trusted.PROFILER_SCOPES then legacySection('legacy:eventBlock') end
                    if enabled('AntiEventBlock') then
                        local now = native('GetGameTimer', nil)
                        if Trusted.type(now) == 'number' and now == now and Trusted.math.abs(now) < Trusted.math.huge then
                            local canary = state.eventCanary
                            if Trusted.type(canary) ~= 'table' or canary.revision ~= detectionConfigRevision then
                                canary = { revision = detectionConfigRevision, nextAt = (now + 5000) % 4294967296 }
                                state.eventCanary = canary
                            end
                            if canary.nonce ~= nil and (now - canary.sentAt) % 4294967296 >= 900 then
                                if canary.received == canary.nonce then
                                    resetStrike('event-canary')
                                else
                                    confirm(
                                        'AntiEventBlock', 'event-canary', 3, 90000,
                                        'Player tried to use event block (V117)'
                                    )
                                end
                                canary.nonce, canary.received = nil, nil
                            end
                            if canary.nonce == nil and (now - canary.nextAt) % 4294967296 < 2147483648 then
                                local letters = {}
                                for index = 1, 12 do letters[index] = Trusted.string.char(Trusted.math.random(97, 122)) end
                                canary.name = 'CEvent' .. Trusted.table.concat(letters, '', 1, 6)
                                canary.nonce = Trusted.table.concat(letters, '', 7, 12) .. Trusted.tostring(Trusted.math.random(100000, 999999))
                                canary.sentAt = now
                                canary.nextAt = (now + Trusted.math.random(10000, 20000)) % 4294967296
                                Trusted.pcall(Trusted.SignalEventCanary, canary.name, canary.nonce)
                            end
                        end
                    elseif state.eventCanary ~= nil then
                        state.eventCanary = nil
                        resetStrike('event-canary')
                    end

                    if Trusted.PROFILER_SCOPES then legacySection('legacy:soloSession') end
                    if enabled('AntiSoloSession') then
                        local sample = soloSessionContext
                        local now = native('GetGameTimer', nil)
                        if Trusted.type(now) == 'number' and now == now and Trusted.math.abs(now) < Trusted.math.huge then
                            if not sample or sample.ped ~= ped or sample.revision ~= detectionConfigRevision then
                                sample = { ped = ped, revision = detectionConfigRevision,
                                    lastCheck = (now - 5000) % 4294967296, wasDetected = false }
                            end
                            if (now - sample.lastCheck) % 4294967296 >= 5000 then
                                sample.lastCheck = now
                                local detected = native('NetworkIsInTutorialSession', nil)
                                if detected == false or detected == 0 then
                                    sample.wasDetected = false
                                elseif (detected == true or detected == 1) and not sample.wasDetected
                                    and not Trusted.installedTutorialHeld(now)
                                then
                                    sample.wasDetected = report('AntiSoloSession', 'Player tried to use solo session (V118)')
                                end
                            end
                            nextSoloSessionContext = sample
                        end
                    end

                    if Trusted.PROFILER_SCOPES then legacySection('legacy:voice') end
                    if enabled('AntiVoiceExploits') and not Trusted.installedStateHeld('voice-range') then
                        local networkRange = native('NetworkGetTalkerProximity', 0)
                        local mumbleRange = native('MumbleGetTalkerProximity', 0)
                        if (Trusted.type(networkRange) == 'number' and networkRange >= 20 and networkRange < 3e38)
                            or (Trusted.type(mumbleRange) == 'number' and mumbleRange >= 20 and mumbleRange < 3e38)
                        then
                            confirm(
                                'AntiVoiceExploits', 'voice-range', 3, 9000,
                                'Player tried to use voice exploits (V119)',
                                'voice'
                            )
                        end
                    end
            return true
        end
        local function sliceVehicle() LPH_ATTRIBUTES(PRESET(FAST))
                    local state, ped, playerId = sliceSnapshot.state, sliceSnapshot.ped, sliceSnapshot.playerId
                    local inVehicle, vehicle = sliceSnapshot.inVehicle, sliceSnapshot.vehicle
                    local detectionNow = sliceSnapshot.now
                    if Trusted.PROFILER_SCOPES then legacySection('legacy:vehicleMods') end
                    do
                        local vehicleDetectionEnabled = enabled('AntiVehicleModifications')
                        local native, report = native, report
                        local vehicleTrace
                        if nativeWatchExpectedEnabled then
                            local previous = vehicleModificationContext
                            vehicleTrace = { Trusted.string.format(
                                'enabled=%s inVehicle=%s vehicle=%s ped=%s revision=%s previous=%s/%s/%s boost=%s',
                                Trusted.tostring(vehicleDetectionEnabled), Trusted.tostring(inVehicle),
                                Trusted.tostring(vehicle), Trusted.tostring(ped), Trusted.tostring(detectionConfigRevision),
                                Trusted.tostring(previous and previous.lastVehicle),
                                Trusted.tostring(previous and previous.lastSpeed),
                                Trusted.tostring(previous and previous.lastTime),
                                Trusted.tostring(previous and previous.boostVehicle)
                            ) }
                            local function traceValue(name, status, value)
                                local kind = Trusted.type(value)
                                local detail = status
                                if status == 'ok' then
                                    detail = kind
                                    if kind == 'boolean' or kind == 'number' then
                                        detail = detail .. ':' .. Trusted.tostring(value)
                                    end
                                end
                                vehicleTrace[#vehicleTrace + 1] = name .. '=' .. detail
                            end
                            native = function(name, fallback, ...)
                                local fn = protectedDynamicFunctions[name]
                                if Trusted.type(fn) ~= 'function' then
                                    Trusted.pcall(traceValue, name, 'missing')
                                    return fallback
                                end
                                local ok, value = Trusted.pcall(fn, ...)
                                Trusted.pcall(traceValue, name, ok and 'ok' or 'error', value)
                                if not ok then return fallback end
                                return value
                            end
                            local reportTarget = report
                            report = function(name, reason)
                                local accepted = reportTarget(name, reason)
                                Trusted.pcall(traceValue, 'report', 'ok', accepted)
                                return accepted
                            end
                        end

                        if vehicleDetectionEnabled and vehicle ~= 0 then
                            local sample = vehicleModificationContext
                            if not sample or sample.ped ~= ped or sample.revision ~= detectionConfigRevision then
                                sample = { ped = ped, revision = detectionConfigRevision,
                                    lastVehicle = 0, lastSpeed = 0.0, lastTime = 0, boostVehicle = 0 }
                            end
                            if vehicle ~= sample.boostVehicle then sample.boostVehicle = 0 end
                            local boostActive = native('IsVehicleRocketBoostActive', nil, vehicle)
                            local model = native('GetEntityModel', 0, vehicle)

                            if Trusted.VEHICLE_MODIFIER_PROBE_ENABLED
                                and native('GetPedInVehicleSeat', 0, vehicle, -1) == ped
                            then
                                local topSpeedMod = native('GetVehicleTopSpeedModifier', 1.0, vehicle)
                                local cheatPower = native('GetVehicleCheatPowerIncrease', 1.0, vehicle)
                                local gravityAmount = native('GetVehicleGravityAmount', 25.0, vehicle)
                                if Trusted.type(topSpeedMod) == 'number' and topSpeedMod == topSpeedMod
                                    and Trusted.math.abs(topSpeedMod) < Trusted.math.huge
                                then
                                    local topSpeedLimit = 2.1
                                    if model == native('GetHashKey', 0, 'sanchez')
                                        or model == native('GetHashKey', 0, 'sanchez2')
                                    then
                                        topSpeedLimit = 18.0
                                    elseif model == native('GetHashKey', 0, 'banshee2') then
                                        topSpeedLimit = 20.0
                                    end
                                    if topSpeedMod > topSpeedLimit then
                                        confirm(
                                            'AntiVehicleModifications', 'vehicle-modifier-topspeed', 3, 9000,
                                            'Player tried to use vehicle modifications (V120)', 'vehicle'
                                        )
                                    end
                                end
                                if Trusted.type(cheatPower) == 'number' and cheatPower == cheatPower
                                    and Trusted.math.abs(cheatPower) < Trusted.math.huge
                                    and Trusted.math.floor(cheatPower) > 1
                                then
                                    confirm(
                                        'AntiVehicleModifications', 'vehicle-modifier-power', 3, 9000,
                                        'Player tried to use vehicle modifications (V121)', 'vehicle'
                                    )
                                end
                                if Trusted.type(gravityAmount) == 'number' and gravityAmount == gravityAmount
                                    and Trusted.math.abs(gravityAmount) < Trusted.math.huge
                                    and Trusted.math.floor(gravityAmount) > 25
                                then
                                    confirm(
                                        'AntiVehicleModifications', 'vehicle-modifier-gravity', 3, 9000,
                                        'Player tried to use vehicle modifications (V122)', 'vehicle'
                                    )
                                end
                            end

                            local pitch = native('GetEntityPitch', nil, vehicle)
                            if boostActive or Trusted.installedVehiclePowerHeld(vehicle, detectionNow) then
                                sample.boostVehicle = vehicle
                                sample.lastVehicle = 0
                            elseif boostActive == false
                                and native('GetPedInVehicleSeat', 0, vehicle, -1) == ped
                                and native('IsEntityDead', true, ped) == false
                                and (native('IsThisModelACar', false, model)
                                    or native('IsThisModelABike', false, model))
                                and native('IsVehicleOnAllWheels', false, vehicle)
                                and native('HasEntityCollidedWithAnything', true, vehicle) == false
                                and Trusted.type(pitch) == 'number' and Trusted.math.abs(pitch) < 5.0
                            then
                                local currentSpeed = native('GetEntitySpeed', nil, vehicle)
                                local maxSpeed = native('GetVehicleModelEstimatedMaxSpeed', nil, model)
                                local now = native('GetGameTimer', nil)
                                if Trusted.type(currentSpeed) == 'number' and currentSpeed == currentSpeed
                                    and currentSpeed >= 0.0 and currentSpeed < Trusted.math.huge
                                    and Trusted.type(maxSpeed) == 'number' and maxSpeed == maxSpeed
                                    and Trusted.math.abs(maxSpeed) < Trusted.math.huge
                                    and Trusted.type(now) == 'number' and now == now
                                    and Trusted.math.abs(now) < Trusted.math.huge
                                then
                                    local elapsed = ((now - sample.lastTime) % 4294967296) / 1000.0
                                    local tolerance = trustedSessionState.legacyDetectionPolicy.VehicleSpeedToleranceKmh
                                    local speedLimit = tolerance and tolerance >= 0
                                        and (maxSpeed + tolerance / 3.6) or (maxSpeed * 1.5)
                                    if maxSpeed > 0.0 and currentSpeed <= speedLimit then
                                        sample.boostVehicle = 0
                                    end
                                    if vehicle == sample.lastVehicle and elapsed > 0.0 and elapsed < 3.0 then
                                        local acceleration = (currentSpeed - sample.lastSpeed) / elapsed
                                        local tooFast = sample.boostVehicle ~= vehicle
                                            and maxSpeed > 0.0 and currentSpeed > speedLimit
                                        local tooQuick = acceleration > 15.0
                                        if tooFast then
                                            report('AntiVehicleModifications', 'Player tried to use vehicle modifications (V123)')
                                        elseif tooQuick then
                                            confirm(
                                                'AntiVehicleModifications', 'vehicle-modifier-acceleration', 3, 9000,
                                                'Player tried to use vehicle modifications (V124)', 'vehicle'
                                            )
                                        end
                                    end
                                    sample.lastVehicle, sample.lastSpeed, sample.lastTime = vehicle, currentSpeed, now
                                else
                                    sample.lastVehicle = 0
                                end
                            else
                                sample.lastVehicle = 0
                            end
                            nextVehicleModificationContext = sample
                        end
                        if vehicleTrace then
                            Trusted.pcall(function()
                                local message = Trusted.table.concat(vehicleTrace, ' ')
                                for offset = 1, Trusted.math.min(#message, 960), 480 do
                                    queueLiveStateDevLog('dev', 'vehicle-probe ' .. Trusted.string.sub(message, offset, offset + 479))
                                end
                            end)
                        end
                    end

                    if Trusted.PROFILER_SCOPES then legacySection('legacy:inVehicle') end
                    if inVehicle then
                        local vehicle = native('GetVehiclePedIsIn', 0, ped, false)
                        local vehicleCoords = vehicle ~= 0 and native('GetEntityCoords', nil, vehicle) or nil
                        local previousVehicle = state.lastVehicle
                        if enabled('AntiTeleportInVehicle') and vehicle == previousVehicle
                            and vehicleCoords and state.lastVehicleCoords
                            and #(vehicleCoords - state.lastVehicleCoords) > 600.0
                        then
                            confirm(
                                'AntiTeleportInVehicle', 'vehicle-teleport', 2, 8000,
                                'Player tried to teleport in vehicle (V125)', 'movement'
                            )
                        end
                        if vehicle == previousVehicle then
                            do
                                local driver = native('GetPedInVehicleSeat', 0, vehicle, -1) == ped
                                local engineHealth = native('GetVehicleEngineHealth', -1.0, vehicle)

                                if enabled('AntiVehicleRepair') and driver and not hasGrant('vehicle')
                                    and Trusted.type(engineHealth) == 'number'
                                    and Trusted.type(state.lastVehicleEngineHealth) == 'number'
                                    and engineHealth - state.lastVehicleEngineHealth >= 150.0
                                then
                                    confirm(
                                        'AntiVehicleRepair', 'vehicle-repair', 2, 8000,
                                        'Player tried to repair vehicle (V126)', 'vehicle'
                                    )
                                end

                                if enabled('AntiVehicleGodmode') and driver
                                    and not hasGrant('vehicle') and not hasGrant('protection')
                                    and native('GetEntityCanBeDamaged', true, vehicle) == false
                                    and not Trusted.installedVehicleProtectionHeld(vehicle)
                                then
                                    confirm(
                                        'AntiVehicleGodmode', 'vehicle-godmode', 3, 10000,
                                        'Player tried to use vehicle godmode (V127)', 'vehicle'
                                    )
                                end

                                if enabled('NoClip') and driver and not hasGrant('vehicle')
                                    and native('GetEntityCollisionDisabled', false, vehicle) == true
                                    and not Trusted.installedStateHeld('vehicle-collision-off', nil, vehicle)
                                    and vehicleCoords and state.lastVehicleCoords
                                    and #(vehicleCoords - state.lastVehicleCoords) > 3.0
                                then
                                    confirm(
                                        'NoClip', 'vehicle-noclip', 3, 10000,
                                        'Player tried to use noclip (V128)', 'vehicle'
                                    )
                                end

                                if enabled('NoClip') and driver and not hasGrant('vehicle') and vehicleCoords
                                    and native('IsEntityInAir', false, vehicle) == true
                                    and native('IsVehicleOnAllWheels', true, vehicle) == false
                                then
                                    local vehicleHeight = native('GetEntityHeightAboveGround', 0.0, vehicle)
                                    if state.vehicleHeightFreezeValue == nil
                                        or Trusted.math.abs(vehicleHeight - state.vehicleHeightFreezeValue) >= 0.05
                                    then
                                        state.vehicleHeightFreezeValue = vehicleHeight
                                        state.vehicleHeightFreezeZ = vehicleCoords.z
                                    elseif state.vehicleHeightFreezeZ
                                        and Trusted.math.abs(vehicleCoords.z - state.vehicleHeightFreezeZ) > 1.0
                                    then
                                        confirm(
                                            'NoClip', 'vehicle-height-freeze', 3, 10000,
                                            'Player tried to use noclip (V129)', 'vehicle'
                                        )
                                    end
                                else
                                    state.vehicleHeightFreezeValue = nil
                                    state.vehicleHeightFreezeZ = nil
                                end

                                if enabled('AntiVehicleFuel') and driver and not hasGrant('vehicle') then
                                    local fuel = native('GetVehicleFuelLevel', -1.0, vehicle)
                                    if Trusted.type(fuel) == 'number' and fuel > 150.0
                                        and not Trusted.installedStateHeld('fuel', nil, vehicle)
                                    then
                                        confirm(
                                            'AntiVehicleFuel', 'vehicle-fuel', 2, 8000,
                                            'Player tried to use vehicle fuel (V130)',
                                            'vehicle'
                                        )
                                    end
                                end

                                if enabled('AntiVehicleParachute') and driver and not hasGrant('vehicle')
                                    and native('IsVehicleParachuteActive', false, vehicle) == true
                                    and native('GetEntityModel', 0, vehicle) ~= native('GetHashKey', 0, 'ruiner2')
                                then
                                    confirm(
                                        'AntiVehicleParachute', 'vehicle-parachute', 2, 10000,
                                        'Player tried to use vehicle parachute (V131)', 'vehicle'
                                    )
                                end

                                if enabled('AntiBulletproofTires') and driver and not hasGrant('vehicle') then
                                    local class = native('GetVehicleClass', -1, vehicle)
                                    if class ~= 10 and class ~= 11 and class ~= 13 and class ~= 14
                                        and class ~= 15 and class ~= 16 and class ~= 19 and class ~= 21
                                        and native('GetVehicleTyresCanBurst', true, vehicle) == false
                                        and not Trusted.installedStateHeld('tyres', nil, vehicle)
                                    then
                                        confirm(
                                            'AntiBulletproofTires', 'vehicle-tyres', 3, 30000,
                                            'Player tried to use bulletproof tires (V132)', 'vehicle'
                                        )
                                    end
                                end

                                local rainbowJudged = enabled('AntiRainbowVehicle') and driver
                                    and native('NetworkGetEntityOwner', -2, vehicle) == native('PlayerId', -1)
                                if not rainbowJudged then
                                    state.lastVehicleColour = nil
                                    state.vehicleColourChanges = 0
                                    state.vehicleColourWindowAt = detectionNow
                                elseif not hasGrant('vehicle') and not hasGrant('appearance')
                                    and not Trusted.installedStateHeld('vehicle-colour', nil, vehicle, nil, detectionNow)
                                then
                                    local colourOk, red, green, blue = Trusted.pcall(
                                        privatePinnedNative('GetVehicleCustomPrimaryColour'), vehicle
                                    )
                                    if colourOk and Trusted.type(red) == 'number'
                                        and Trusted.type(green) == 'number' and Trusted.type(blue) == 'number'
                                    then
                                        local packed = red * 65536 + green * 256 + blue
                                        if (detectionNow - state.vehicleColourWindowAt) % 4294967296 > 10000 then
                                            state.vehicleColourWindowAt = detectionNow
                                            state.vehicleColourChanges = 0
                                        end
                                        if state.lastVehicleColour and packed ~= state.lastVehicleColour then
                                            state.vehicleColourChanges = state.vehicleColourChanges + 1
                                            if state.vehicleColourChanges >= 5 then
                                                state.vehicleColourChanges = 0
                                                report('AntiRainbowVehicle',
                                                    'Player tried to use rainbow vehicle (V133)')
                                            end
                                        end
                                        state.lastVehicleColour = packed
                                    end
                                end

                                state.lastVehicleEngineHealth =
                                    Trusted.type(engineHealth) == 'number' and engineHealth or nil
                            end
                        else
                            state.lastVehicleEngineHealth = nil
                            state.lastVehicleColour = nil
                            state.vehicleColourChanges = 0
                            state.vehicleColourWindowAt = detectionNow
                            state.vehicleHeightFreezeValue = nil
                            state.vehicleHeightFreezeZ = nil
                        end

                        if enabled('AntiVehiclePlateChanger') then
                            local plate = native('GetVehicleNumberPlateText', nil, vehicle)
                            local plateNow = privatePinnedNative('GetGameTimer')()
                            if vehicle ~= previousVehicle or not state.lastVehiclePlate then
                                state.plateSettleAt = plateNow
                            end
                            if vehicle == previousVehicle and state.lastVehiclePlate
                                and plate and plate ~= state.lastVehiclePlate
                            then
                                local plateWitnessAt = trustedSessionState.installedPlateActionAt
                                local plateExplained = Trusted.recentStamp(plateWitnessAt, plateNow, 5000)
                                    or Trusted.recentStamp(state.plateSettleAt, plateNow, 8000)
                                    or Trusted.UninstrumentedClientCode(plateNow) == true
                                if not plateExplained then
                                    report('AntiVehiclePlateChanger', 'Player tried to change vehicle plate (V134)')
                                end
                            end
                            state.lastVehiclePlate = plate
                        end
                        state.lastVehicle = vehicle
                        state.lastVehicleCoords = vehicleCoords

                        if enabled('AntiAttachVehicles') and native('GetEntityAttachedTo', 0, vehicle) ~= 0
                            and not Trusted.installedStateHeld('vehicle-attached', nil, vehicle)
                        then
                            confirm(
                                'AntiAttachVehicles', 'attached-vehicle', 3, 9000,
                                'Player tried to attach vehicles (V135)', 'entity'
                            )
                        end
                    else
                        state.lastVehicle = 0
                        state.vehicleHijackEntered = 0
                        state.lastVehicleCoords = nil
                        state.lastVehiclePlate = nil
                        state.vehicleHeightFreezeValue = nil
                        state.vehicleHeightFreezeZ = nil
                    end

                    if Trusted.PROFILER_SCOPES then legacySection('legacy:vehiclePool') end
                    state.collapseOn = enabled('AntiVehicleExplode')
                    local magnetoOn, attachOn = enabled('Magneto'), enabled('AntiAttachVehicles')
                    local isolatedOn, monitorOn = enabled('AntiSpawnIsolatedVehicles'), enabled('AntiMonitorInjection')
                    if magnetoOn or attachOn or isolatedOn or monitorOn or state.collapseOn then
                        local vehicles = native('GetGamePool', {}, 'CVehicle')
                        if Trusted.type(vehicles) == 'table' then
                            local currentVehicles = {}
                            local airborneStreaks = {}
                            local magnetoHeld = false
                            local ownVehicle = native('GetVehiclePedIsIn', 0, ped, false)
                            local sampledVehicle = state.lastVehicle
                            for _, vehicle in Trusted.ipairs(vehicles) do
                                currentVehicles[vehicle] = true
                                if state.collapseOn then
                                    local health = native('GetEntityHealth', 1000, vehicle)
                                    state.vehicleHealthNext[vehicle] = health
                                    local previousHealth = state.vehicleHealth[vehicle]
                                    if previousHealth and previousHealth >= 800 and health <= 0
                                        and native('GetVehiclePedIsIn', 0, ped, false) ~= vehicle
                                        and native('HasEntityBeenDamagedByEntity', false, vehicle, ped, true)
                                        and native('GetWeaponDamageType', 0, native('GetSelectedPedWeapon', 0, ped)) == 3
                                    then
                                        local netOk, netId = Trusted.pcall(
                                            privatePinnedNative('NetworkGetNetworkIdFromEntity'), vehicle
                                        )
                                        if netOk and Trusted.type(netId) == 'number' and netId ~= 0 then
                                            report('AntiVehicleExplode', Trusted.string.format('Player tried to explode vehicle (V136): %d', netId))
                                        end
                                    end
                                end
                                if magnetoOn and vehicle ~= ownVehicle and vehicle ~= sampledVehicle
                                    and native('GetEntityAttachedTo', 0, vehicle) == ped
                                then
                                    confirm(
                                        'Magneto', 'magneto', 3, 9000,
                                        'Player tried to use magneto (V137)', 'entity'
                                    )
                                end
                                local owner = (magnetoOn or attachOn or isolatedOn)
                                    and native('NetworkGetEntityOwner', -1, vehicle) or -1
                                local populationType = 0
                                if attachOn or isolatedOn then
                                    populationType = native('GetEntityPopulationType', 0, vehicle)
                                end
                                local isPlayerOrScriptVehicle = populationType == 6 or populationType == 7
                                local previouslyOwned = (magnetoOn or attachOn)
                                    and native('IsVehiclePreviouslyOwnedByPlayer', true, vehicle)

                                if magnetoOn and owner == playerId and not previouslyOwned then
                                    local inAir = native('IsEntityInAir', false, vehicle)
                                    local onAllWheels = native('IsVehicleOnAllWheels', true, vehicle)
                                    local heightAboveGround = native('GetEntityHeightAboveGround', 0.0, vehicle)
                                    if inAir == true and onAllWheels == false and heightAboveGround >= 1.1 then
                                        local streak = (state.magnetoAirborneStreaks[vehicle] or 0) + 1
                                        airborneStreaks[vehicle] = streak
                                        if streak >= 3 then magnetoHeld = true end
                                    end
                                end

                                if isPlayerOrScriptVehicle and owner == playerId and not previouslyOwned then
                                    if attachOn then
                                        state.ownedVehicles[vehicle] = detectionNow
                                    end
                                end
                                local firstObservedVehicle = state.vehiclePoolBaselineReady
                                    and state.knownVehicles[vehicle] ~= true
                                if isolatedOn and firstObservedVehicle
                                    and owner == playerId
                                then
                                    local script = native('GetEntityScript', nil, vehicle)
                                    if (populationType == 6 or populationType == 7)
                                        and Trusted.type(script) == 'string' and script ~= '' and script ~= 'startup'
                                    then
                                        local resourceKnown = trustedSessionState.resourceCatalogReady
                                            and trustedSessionState.expectedResources[script] == true
                                            or not trustedSessionState.resourceCatalogReady
                                                and state.knownResources[script] == true
                                        if script == '_cfx_internal' or not resourceKnown
                                            or native('GetResourceState', 'missing', script) == 'missing'
                                        then
                                            local model = native('GetEntityModel', 0, vehicle)
                                            local preserveAuthorizedVehicle = Trusted.HasActionGrant(
                                                'entity',
                                                'CreateVehicleServerSetter',
                                                model
                                            )
                                            if not preserveAuthorizedVehicle then deleteVehicle(vehicle) end
                                            report('AntiSpawnIsolatedVehicles', Trusted.string.format('Player tried to spawn isolated vehicles (V138): %s / %s', Trusted.tostring(model), script))
                                        end
                                    elseif populationType == 6 or populationType == 7 then
                                        local model = native('GetEntityModel', 0, vehicle)
                                        if not (Trusted.type(script) == 'string' and script ~= '') then
                                            local pedCoords = native('GetEntityCoords', nil, ped)
                                            local vehicleCoords = native('GetEntityCoords', nil, vehicle)
                                            local spawnedAtPlayer = pedCoords ~= nil and vehicleCoords ~= nil
                                                and #(pedCoords - vehicleCoords) <= 15.0
                                            local netOk, netId = Trusted.pcall(
                                                privatePinnedNative('NetworkGetNetworkIdFromEntity'), vehicle
                                            )
                                            deleteVehicle(vehicle)
                                            if spawnedAtPlayer then
                                                report('AntiSpawnIsolatedVehicles', Trusted.string.format('Player tried to spawn isolated vehicles (V139): %s / %s', Trusted.tostring(model), Trusted.tostring(netOk and Trusted.type(netId) == 'number' and netId or 0)))
                                            else
                                                queueLiveStateDevLog('warn', Trusted.string.format(
                                                    'isolated vehicle without an owning script model=%s (deleted, far away, not banned)',
                                                    Trusted.tostring(model)
                                                ))
                                            end
                                        else
                                            local netOk, netId = Trusted.pcall(
                                                privatePinnedNative('NetworkGetNetworkIdFromEntity'), vehicle
                                            )
                                            if netOk and Trusted.type(netId) == 'number' and netId == 0 then
                                                queueLiveStateDevLog('warn', Trusted.string.format(
                                                    'isolated vehicle not networked model=%s script=%s (observed only)',
                                                    Trusted.tostring(model),
                                                    script
                                                ))
                                            end
                                        end
                                    end
                                end
                                if firstObservedVehicle and monitorOn
                                    and native('GetEntityScript', nil, vehicle) == 'monitor'
                                then
                                    local model = native('GetEntityModel', 0, vehicle)
                                    local netOk, netId = Trusted.pcall(
                                        privatePinnedNative('NetworkGetNetworkIdFromEntity'), vehicle
                                    )
                                    report('AntiMonitorInjection', Trusted.string.format('Player tried to use monitor injection (V140): %s / %s', Trusted.tostring(model), Trusted.tostring(netOk and Trusted.type(netId) == 'number' and netId or 0)))
                                end
                            end
                            state.magnetoAirborneStreaks = airborneStreaks
                            state.vehicleHealth = state.vehicleHealthNext
                            state.vehicleHealthNext = {}
                            if magnetoHeld then
                                confirm(
                                    'Magneto', 'magneto-airborne', 3, 9000,
                                    'Player tried to use magneto (V141)', 'entity'
                                )
                            end
                            if attachOn then
                                for vehicle, firstOwnedAt in Trusted.pairs(state.ownedVehicles) do
                                    local stillExists = native('DoesEntityExist', false, vehicle)
                                    if not stillExists
                                        or (detectionNow - firstOwnedAt) % 4294967296 > 60000
                                    then
                                        state.ownedVehicles[vehicle] = nil
                                    else
                                        local owner = native('NetworkGetEntityOwner', -1, vehicle)
                                        if owner ~= -1 and owner ~= playerId then
                                            state.ownedVehicles[vehicle] = nil
                                            local attached = native('GetEntityAttachedTo', 0, vehicle)
                                            if attached ~= 0 and native('DoesEntityExist', false, attached)
                                                and native('IsEntityAPed', false, attached)
                                                and native('IsPedAPlayer', false, attached) and attached ~= ped
                                            then
                                                detachAndDeleteEntity(vehicle)
                                                report('AntiAttachVehicles',
                                                    'Player tried to attach vehicles (V142)')
                                            end
                                        end
                                    end
                                end
                            else
                                state.ownedVehicles = {}
                            end
                            state.knownVehicles = currentVehicles
                            state.vehiclePoolBaselineReady = true
                        end
                        if monitorOn then
                            for poolIndex = 1, 2 do
                                local entityType = poolIndex == 1 and 1 or 3
                                local pool = native('GetGamePool', {}, poolIndex == 1 and 'CPed' or 'CObject')
                                local known = poolIndex == 1 and state.monitorKnownPeds or state.monitorKnownObjects
                                if Trusted.type(pool) == 'table' and #pool <= 4096 then
                                    local current, fresh = Trusted.poolNewEntities(pool, known)
                                    for index = 1, #fresh do
                                        local entity = fresh[index]
                                        if native('GetEntityScript', nil, entity) == 'monitor' then
                                            local model = native('GetEntityModel', 0, entity)
                                            if Trusted.type(model) == 'number'
                                                and not (entityType == 1 and Trusted.TxAdminWildAttackModels[model % 4294967296])
                                            then
                                                local netOk, netId = Trusted.pcall(
                                                    privatePinnedNative('NetworkGetNetworkIdFromEntity'), entity
                                                )
                                                report('AntiMonitorInjection', Trusted.string.format('Player tried to use monitor injection (V143): %d / %s / %s', entityType, Trusted.tostring(model), Trusted.tostring(netOk and Trusted.type(netId) == 'number' and netId or 0)))
                                            end
                                        end
                                    end
                                    if poolIndex == 1 then state.monitorKnownPeds = current
                                    else state.monitorKnownObjects = current end
                                end
                            end
                        else
                            state.monitorKnownPeds = nil
                            state.monitorKnownObjects = nil
                        end
                    else
                        state.knownVehicles = {}
                        state.ownedVehicles = {}
                        state.vehicleHealth = {}
                        state.vehicleHealthNext = {}
                        state.magnetoAirborneStreaks = {}
                        state.vehiclePoolBaselineReady = false
                        resetStrike('isolated-vehicle')
                    end

                    if Trusted.PROFILER_SCOPES then legacySection('legacy:isolatedVehicle') end
                    if enabled('AntiSpawnIsolatedVehicles') and inVehicle then
                        local currentVehicle = native('GetVehiclePedIsIn', 0, ped, false)
                        local populationType = currentVehicle ~= 0
                            and native('GetEntityPopulationType', 0, currentVehicle) or 0
                        local firstObservedVehicle = currentVehicle ~= 0
                            and state.vehiclePoolBaselineReady
                            and state.knownVehicles[currentVehicle] ~= true
                        if firstObservedVehicle
                            and (populationType == 6 or populationType == 7)
                            and native('GetPedInVehicleSeat', 0, currentVehicle, -1) == ped
                        then
                            local script = native('GetEntityScript', nil, currentVehicle)
                            if Trusted.type(script) == 'string' and script ~= '' then
                                local resourceKnown = trustedSessionState.resourceCatalogReady
                                    and trustedSessionState.expectedResources[script] == true
                                    or not trustedSessionState.resourceCatalogReady
                                        and state.knownResources[script] == true
                                if script == '_cfx_internal' or not resourceKnown
                                    or native('GetResourceState', 'missing', script) == 'missing'
                                then
                                    local model = native('GetEntityModel', 0, currentVehicle)
                                    local preserveAuthorizedVehicle = Trusted.HasActionGrant(
                                        'entity',
                                        'CreateVehicleServerSetter',
                                        model
                                    )
                                    if not preserveAuthorizedVehicle then deleteVehicle(currentVehicle) end
                                    report('AntiSpawnIsolatedVehicles', Trusted.string.format('Player tried to spawn isolated vehicles (V144): %s / %s', Trusted.tostring(model), script))
                                end
                            end
                        end
                    end
            return true
        end
        while true do
            waitForGameplayDetection('legacyMain', slotClock.cycle())
            nextWeaponOwnershipContext, nextVehicleModificationContext, nextSoloSessionContext = nil, nil, nil
            local cycleOk, cycleError = true, nil
            local proceed
            do
                local sliceOk, sliceResult = Trusted.pcall(sliceMovement)
                cycleOk, proceed = sliceOk, sliceOk and sliceResult == true
                if not sliceOk then cycleError = sliceResult end
                if Trusted.PROFILER_SCOPES_ANY and legacySectionOpen then legacySection(nil) end
            end
            if proceed then
                waitForGameplayDetection('legacyMain', slotClock.within(SLOTS.legacyPed - SLOTS.legacyMovement), true)
                if sliceReady(true) then
                    local sliceOk, sliceResult = Trusted.pcall(slicePed)
                    cycleOk, proceed = sliceOk, sliceOk and sliceResult == true
                    if not sliceOk then cycleError = sliceResult end
                    if Trusted.PROFILER_SCOPES_ANY and legacySectionOpen then legacySection(nil) end
                else
                    proceed = false
                end
            end
            if proceed then
                waitForGameplayDetection('legacyMain', slotClock.within(SLOTS.legacyWeaponScan - SLOTS.legacyMovement), true)
                weaponPrefetch = nil
                do
                    local prefetchState = suite.states
                    local prefetchCatalog = Trusted.type(prefetchState) == 'table' and prefetchState.weaponCatalog or nil
                    if Trusted.type(prefetchCatalog) == 'table' and #prefetchCatalog > 0
                        and (enabled('AntiWeaponSpawner') or enabled('WeaponBlacklist'))
                    then
                        local dueAt = prefetchState.weaponInventoryNextCheckAt
                        if dueAt == 0 or (native('GetGameTimer', 0) + 50 - dueAt) % 4294967296 < 2147483648 then
                            local prefetchPed = native('PlayerPedId', 0)
                            local hasFn = privatePinnedNative('HasPedGotWeapon')
                            local clipFn = privatePinnedNative('GetAmmoInClip')
                            if prefetchPed ~= 0 and Trusted.type(hasFn) == 'function'
                                and Trusted.type(clipFn) == 'function'
                            then
                                local job = { ped = prefetchPed, catalog = prefetchCatalog, owned = {}, next = 1 }
                                while true do
                                    if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin('legacy:prefetchSlice') end
                                    local sliceOk, finished = Trusted.pcall(
                                        weaponPrefetchSlice, job, WEAPON_PREFETCH_SLICE, hasFn, clipFn
                                    )
                                    if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end
                                    if not sliceOk then break end
                                    if finished then
                                        weaponPrefetch = job
                                        break
                                    end
                                    waitForGameplayDetection('legacyMain', 0, true)
                                    if native('PlayerPedId', 0) ~= prefetchPed
                                        or prefetchState.weaponCatalog ~= prefetchCatalog
                                    then
                                        break
                                    end
                                end
                            end
                        end
                    end
                end
                if sliceReady(true) then
                    local sliceOk, sliceResult = Trusted.pcall(sliceWeaponScan)
                    cycleOk, proceed = sliceOk, sliceOk and sliceResult == true
                    if not sliceOk then cycleError = sliceResult end
                    if Trusted.PROFILER_SCOPES_ANY and legacySectionOpen then legacySection(nil) end
                else
                    proceed = false
                end
            end
            if proceed then
                waitForGameplayDetection('legacyMain', slotClock.within(SLOTS.legacyWeaponHits - SLOTS.legacyMovement), true)
                if sliceReady(true) then
                    local sliceOk, sliceResult = Trusted.pcall(sliceWeaponHits)
                    cycleOk, proceed = sliceOk, sliceOk and sliceResult == true
                    if not sliceOk then cycleError = sliceResult end
                    if Trusted.PROFILER_SCOPES_ANY and legacySectionOpen then legacySection(nil) end
                else
                    proceed = false
                end
            end
            if proceed then
                waitForGameplayDetection('legacyMain', slotClock.within(SLOTS.legacySession - SLOTS.legacyMovement), true)
                if sliceReady() then
                    local sliceOk, sliceResult = Trusted.pcall(sliceSession)
                    cycleOk, proceed = sliceOk, sliceOk and sliceResult == true
                    if not sliceOk then cycleError = sliceResult end
                    if Trusted.PROFILER_SCOPES_ANY and legacySectionOpen then legacySection(nil) end
                else
                    proceed = false
                end
            end
            if proceed then
                waitForGameplayDetection('legacyMain', slotClock.within(SLOTS.legacyVehicle - SLOTS.legacyMovement), true)
                if sliceReady(true) then
                    local sliceOk, sliceResult = Trusted.pcall(sliceVehicle)
                    cycleOk, proceed = sliceOk, sliceOk and sliceResult == true
                    if not sliceOk then cycleError = sliceResult end
                    if Trusted.PROFILER_SCOPES_ANY and legacySectionOpen then legacySection(nil) end
                else
                    proceed = false
                end
            end
            if not cycleOk or nextWeaponOwnershipContext == nil then
                if weaponOwnershipContext ~= nil or nextWeaponOwnershipContext ~= nil then
                    local resetOk, resetError = Trusted.pcall(resetStrike, 'weapon-state-ownership')
                    if not resetOk then cycleOk, cycleError = false, resetError end
                end
                weaponOwnershipContext = nil
            else
                weaponOwnershipContext = nextWeaponOwnershipContext
            end
            if Trusted.PROFILER_SCOPES_ANY and legacySectionOpen then legacySection(nil) end
            if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin('legacy:tail') end
            vehicleModificationContext = cycleOk and nextVehicleModificationContext or nil
            soloSessionContext = cycleOk and nextSoloSessionContext or nil
            if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end
            if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin('legacy:commit') end
            commitGameplayDetection('legacyMain', cycleOk, cycleError)
            if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end
        end
    end, 'legacyMain')

    local aimPollFast = true
    local aimFastSince = 0
    threadRuntime.create(function() LPH_ATTRIBUTES(PRESET(FAST))
        local function aimSample(aimIntervalFast)
            local ped = native('PlayerPedId', 0)
            local playerId = native('PlayerId', -1)
            if ped == 0 or playerId < 0 then return end
            local state = suite.states
            local now = native('GetGameTimer', 0)
            local weapon = native('GetSelectedPedWeapon', -1569615261, ped)
            local rotation = native('GetGameplayCamRot', nil, 2)
            local freeAiming = native('IsPlayerFreeAiming', false, playerId)
            local aimingNow = freeAiming == true or native('IsAimCamActive', false) == true
            if not aimingNow then
                aimPollFast = false
                aimFastSince = 0
            else
                if not aimPollFast or aimFastSince == 0 then aimFastSince = now end
                aimPollFast = true
            end
            local aimMayJudge = aimIntervalFast and aimFastSince ~= 0
                and (now - aimFastSince) % 4294967296 >= 1000
            if freeAiming and rotation and state.lastCamRot and aimMayJudge then
                local yawDelta = Trusted.math.abs((rotation.z - state.lastCamRot.z + 180.0) % 360.0 - 180.0)
                local pitchDelta = Trusted.math.abs((rotation.x - state.lastCamRot.x + 180.0) % 360.0 - 180.0)
                local delta = yawDelta + pitchDelta
                local inputX = Trusted.math.max(
                    Trusted.math.abs(native('GetControlNormal', 0, 0, 1)),
                    Trusted.math.abs(native('GetDisabledControlNormal', 0, 0, 1))
                )
                local inputY = Trusted.math.max(
                    Trusted.math.abs(native('GetControlNormal', 0, 0, 2)),
                    Trusted.math.abs(native('GetDisabledControlNormal', 0, 0, 2))
                )
                local input = inputX + inputY
                state.aimSnap = delta > 12.0 and input < 0.001 and (state.aimSnap + 1) or 0
                if state.aimSnap >= 3 then
                    report('AimBot', 'Player tried to use aimbot (V145)')
                end
            elseif not freeAiming then
                state.aimSnap = 0
                state.lastCamRot = nil
            elseif not aimMayJudge then
                state.aimSnap = 0
            end
            if rotation then state.lastCamRot = rotation end

            if native('GetIsTaskActive', false, ped, 299) then state.aimLastWeaponBlocked = now end
            local collisionNormal = native('GetCollisionNormalOfLastHitForEntity', nil, ped)
            if collisionNormal and #collisionNormal > 0 then state.aimLastCollision = now end
            if state.aimLastWeapon ~= weapon then state.aimLastWeaponChanged = now end
            state.aimLastWeapon = weapon

            if not aimMayJudge then
                state.aimSteadyFrames = 0
                state.aimLastFov = 0
                return
            end

            if not native('IsAimCamActive', false)
                or not native('GetPedConfigFlag', false, ped, 78, true)
                or native('IsPedInCover', false, ped, 0)
                or (now - state.aimLastWeaponBlocked) % 4294967296 <= 1000
                or (now - state.aimLastWeaponChanged) % 4294967296 <= 1000
                or (now - state.aimLastCollision) % 4294967296 <= 1000
                or native('IsGameplayCamShaking', false)
                    and (native('IsPedInAnyVehicle', false, ped, false)
                        or native('GetFollowPedCamViewMode', 0) ~= 4
                        or not freeAiming)
                or not native('IsUsingKeyboard', false, 0)
                or native('IsEntityInAir', false, ped)
            then
                return
            end
            local weaponGroup = native('GetWeapontypeGroup', 0, weapon)
            if weaponGroup == -1212426201 or weaponGroup == -1569042529 or not rotation then return end
            local heading = native('GetGameplayCamRelativeHeading', 0.0)
            local currentFov = native('GetGameplayCamFov', 0.0)
            local input = Trusted.math.abs(native('GetDisabledControlNormal', 0.0, 0, 1))
                + Trusted.math.abs(native('GetDisabledControlNormal', 0.0, 0, 2))
            if state.aimLastFov ~= 0 and Trusted.math.abs(currentFov - state.aimLastFov) < 0.05 then
                state.aimSteadyFrames = state.aimSteadyFrames + 1
            else
                state.aimSteadyFrames = 0
            end
            if state.aimReferenceCamRot and state.aimSteadyFrames > 3 then
                local yawDelta = Trusted.math.abs(rotation.z - state.aimReferenceCamRot.z)
                local headingDelta = Trusted.math.abs(heading - state.aimReferenceHeading)
                if yawDelta > 0.005 and headingDelta == 0.0 and input == 0.0
                    and state.aimLastInput == 0.0
                then
                    state.aimInternalStrikes = state.aimInternalStrikes + 1
                else
                    state.aimInternalStrikes = 0
                end
            else
                state.aimInternalStrikes = 0
            end
            if state.aimInternalStrikes >= 10 then
                confirm(
                    'AimBot', 'aimbot-steady-fov', 5, 8000,
                    'Player tried to use aimbot (V146)'
                )
                state.aimInternalStrikes = 0
            end
            state.aimLastInput = input
            state.aimLastFov = currentFov
            state.aimReferenceCamRot = rotation
            state.aimReferenceHeading = heading
        end
        while true do
            local aimIntervalFast = aimPollFast
            waitForGameplayDetection(
                'aimBot',
                aimIntervalFast and Trusted.math.random(75, 135) or Trusted.math.random(900, 1100)
            )
            local cycleOk, cycleError = true, nil
            local aimBotActive
            local batchStartedAt = native('GetGameTimer', 0)
            while true do
                aimBotActive = isDetectionEnabled('AimBot')
                if aimBotActive then
                    local sampleScope = false
                    if Trusted.PROFILER_SCOPES then sampleScope = Trusted.profilerScopeBegin('sample:aimBot') == true end
                    cycleOk, cycleError = Trusted.pcall(aimSample, aimIntervalFast)
                    if sampleScope and Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end
                else
                    suite.states.aimSnap = 0
                    suite.states.lastCamRot = nil
                    suite.states.aimReferenceCamRot = nil
                    suite.states.aimSteadyFrames = 0
                    suite.states.aimInternalStrikes = 0
                end
                if not cycleOk or not aimBotActive then break end
                aimIntervalFast = aimPollFast
                local nextWaitMs = aimIntervalFast and Trusted.math.random(75, 135)
                    or Trusted.math.random(900, 1100)
                if (native('GetGameTimer', 0) - batchStartedAt) % 4294967296 + nextWaitMs
                    > Trusted.GAMEPLAY_SAMPLE_BATCH_MS
                then
                    break
                end
                waitForGameplayDetection('aimBot', nextWaitMs, true)
            end
            commitGameplayDetection('aimBot', cycleOk, cycleError)
            if not aimBotActive then Trusted.Citizen.Wait(9000) end
        end
    end, 'aimBot')
