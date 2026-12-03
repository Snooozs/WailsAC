end

WailsSessionSecurityPrivate.reassertBootstrapIsolation = function(src, state, now)
    local liveness = crossChannelLiveness[src]
    if state.banning or (liveness and liveness.clientReadyConfirmed) then return true end
    if type(state.bootstrapIsolationReassertAt) == 'number'
        and not WailsSessionSecurityPrivate.timerReached(now, state.bootstrapIsolationReassertAt)
    then
        return true
    end
    state.bootstrapIsolationReassertAt = now + WailsSessionSecurityPrivate.BOOTSTRAP_ISOLATION_REASSERT_MS

    local isolation = state.spawnIsolation
    if not isolation or not isolation.active then
        state.spawnIsolation = placePlayerInSoloSession(src, SPAWN_SOLO_BUCKET_BASE, 'bootstrap', 100)
        return state.spawnIsolation.active == true
    end

    local isolationState = WailsSessionSecurityPrivate.isolations[src]
    local entry = isolationState
        and type(isolationState.reasons) == 'table'
        and isolationState.reasons[isolation.reason]
    if not isolationState
        or isolationState.connectionEpoch ~= isolation.connectionEpoch
        or not entry
        or type(entry.claims) ~= 'table'
        or entry.claims[isolation.claimId] ~= true
    then
        return false
    end

    state.bootstrapIsolationChecks = (tonumber(state.bootstrapIsolationChecks) or 0) + 1
    if state.bootstrapIsolationChecks % WailsSessionSecurityPrivate.BOOTSTRAP_ISOLATION_ROTATE_EVERY_CHECKS == 0 then
        local previousBucket = entry.bucket
        local rotatedBucket = nil
        local randomOffset = math.random(0, 65535)
        local occupiedBuckets = {}
        for otherSrc, otherState in pairs(WailsSessionSecurityPrivate.isolations) do
            if otherSrc ~= src and type(otherState) == 'table' and type(otherState.reasons) == 'table' then
                for _, otherEntry in pairs(otherState.reasons) do
                    if type(otherEntry) == 'table' and otherEntry.bucket ~= nil then
                        occupiedBuckets[otherEntry.bucket] = true
                    end
                end
            end
        end
        for offset = 0, 65535 do
            local candidate = SPAWN_SOLO_BUCKET_BASE + ((randomOffset + offset) % 65536)
            if candidate ~= previousBucket and not occupiedBuckets[candidate] then
                rotatedBucket = candidate
                break
            end
        end
        if not rotatedBucket then return false end

        entry.bucket = rotatedBucket
        isolation.soloBucket = rotatedBucket
        local rotationTarget = WailsSessionSecurityPrivate.selectIsolationTarget(isolationState)
        if WailsSessionSecurityPrivate.applyIsolationTarget(src, isolationState, rotationTarget) then
            return true
        end

        entry.bucket = previousBucket
        isolation.soloBucket = previousBucket
        return false
    end

    local targetBucket = WailsSessionSecurityPrivate.selectIsolationTarget(isolationState)
    local readOk, currentBucket = pcall(GetPlayerRoutingBucket, src)
    if readOk and currentBucket == targetBucket then return true end
    return WailsSessionSecurityPrivate.applyIsolationTarget(src, isolationState, targetBucket)
end

local hexToBytesServer = (function()
    local hexPairToByte = {}
    local hexDigits = '0123456789abcdef0123456789ABCDEF'
    for high = 1, 32 do
        for low = 1, 32 do
            hexPairToByte[hexDigits:sub(high, high) .. hexDigits:sub(low, low)] =
                string.char(((high - 1) % 16) * 16 + ((low - 1) % 16))
        end
    end
    return function(hex) LPH_ATTRIBUTES(VM(NONE))
        if type(hex) ~= 'string' or #hex == 0 or #hex % 2 ~= 0 then return nil end
        local decoded, replaced = hex:gsub('%x%x', hexPairToByte)
        if replaced ~= #hex / 2 or #decoded ~= replaced then return nil end
        return decoded
    end
end)()

local function decodeHeartbeatKeyBatchJson(batchJson)
    if type(batchJson) ~= 'string' then return nil end
    local ok, hexArray = pcall(json.decode, batchJson)
    if not ok or type(hexArray) ~= 'table' or #hexArray == 0 then return nil end
    local keys = {}
    for i = 1, #hexArray do
        local raw = hexToBytesServer(hexArray[i])
        if not raw or #raw ~= 32 then return nil end
        keys[i] = raw
    end
    return keys
end

local function decodeTransportSessionIdentity(configJson)
    if type(configJson) ~= 'string' or #configJson == 0 or #configJson > 16384 then return nil end
    local ok, config = pcall(json.decode, configJson)
    if not ok or type(config) ~= 'table' then return nil end
    if type(config.sessionId) ~= 'string'
        or #config.sessionId ~= 32
        or config.sessionId:match('^[0-9a-f]+$') == nil
        or type(config.epoch) ~= 'number'
        or config.epoch ~= math.floor(config.epoch)
        or config.epoch < 1
        or config.epoch > 4294967295
    then
        return nil
    end
    return config.sessionId, config.epoch
end

local function sendClientInit(src, rotateToken)
    if not src or GetPlayerName(src) == nil then return end
    local token = sessionTokens[src]
    if rotateToken or not token then
        local previousToken = token
        token = generateToken()
        sessionTokens[src] = token
        WailsSessionSecurityPrivate.installedServerEventIntents[src] = nil
        WailsSessionSecurityPrivate.autoClientLoaderBootstraps[src] = nil
        if previousToken then
            WailsSessionSecurityPrivate.previousTokens[src] = {
                token = previousToken,
                expiresAt = GetGameTimer() + 5000,
            }
        end
        local state = transportWatch[src]
        if not state then
            state = newTransportWatchState(src)
            transportWatch[src] = state
        elseif state.banning then
            return
        else
            local now = GetGameTimer()
            state.ready = false
            state.initDeadline = now + TRANSPORT_INIT_TIMEOUT_MS
            state.heartbeatDeadline = now + HEARTBEAT_FIRST_MISS_GRACE_MS
            state.bootstrapStartedAt = now
            state.bootstrapHitchGraceUsedMs = 0
            state.bootstrapStageLogs = {}
            if not state.spawnIsolation then
                state.spawnIsolation = placePlayerInSoloSession(src, SPAWN_SOLO_BUCKET_BASE, 'bootstrap', 100)
                if not state.spawnIsolation.active then
                    state.isolationFailed = true
                    state.banning = true
                    DropPlayer(src, '[WailsAC]\nClient protection isolation failed.\nPlease reconnect.')
                    return
                end
            end
            WailsSessionSecurityPrivate.logBootstrapStage(
                src,
                state,
                'isolated',
                ('bucket=%d spawned=%s rotated=true'):format(
                    tonumber(state.spawnIsolation.soloBucket) or -1,
                    tostring(state.spawned)
                )
            )
            if state.spawned then
                WailsSessionSecurityPrivate.logBootstrapStage(
                    src,
                    state,
                    'spawn_observed',
                    'source=existing-ped'
                )
            end
        end
        if state.banning then return end
        crossChannelLiveness[src] = nil
        heartbeatKeyBatches[src] = nil
        heartbeatCounters[src] = nil
        heartbeatLastCounterAt[src] = nil
        heartbeatLastSeenAt[src] = nil
        heartbeatMissPending[src] = nil
        receivedDetectionReportIds[src] = nil
        heartbeatLiveStateCounters[src] = nil
        secureLiveStateCounters[src] = nil
        heartbeatWebrtcProbes[src] = nil
        ingress():wailsTransportDestroySession(src)
    elseif not transportWatch[src] then
        transportWatch[src] = newTransportWatchState(src)
    end
    local transportConfigJson = ingress():wailsTransportCreateSession(src)
    if type(transportConfigJson) ~= 'string' then
        local state = transportWatch[src]
        if state then state.banning = true end
        DropPlayer(src, '[WailsAC] Secure transport initialization failed. Please reconnect shortly.')
        return
    end
    local transportSessionId, transportSessionEpoch = decodeTransportSessionIdentity(transportConfigJson)
    local transportState = transportWatch[src]
    if not transportSessionId
        or not transportState
        or transportState.connectionEpoch ~= WailsSessionSecurityPrivate.connectionEpochs[src]
    then
        ingress():wailsTransportDestroySession(src)
        if transportState then transportState.banning = true end
        DropPlayer(src, '[WailsAC] Secure transport identity is invalid. Please reconnect shortly.')
        return
    end
    transportState.transportSessionId = transportSessionId
    transportState.transportSessionEpoch = transportSessionEpoch

    local heartbeatKeyBatchJson = ingress():wailsHeartbeatKeyBatch(src)
    local currentBatch = heartbeatKeyBatches[src]
    local batchMemo = currentBatch and WailsSessionSecurityPrivate.heartbeatKeyBatchMemo[currentBatch]
    local decodedKeys
    if batchMemo and batchMemo.json == heartbeatKeyBatchJson then
        decodedKeys = batchMemo.firstKey
    else
        decodedKeys = decodeHeartbeatKeyBatchJson(heartbeatKeyBatchJson)
    end
    if decodedKeys then
        local existing = heartbeatKeyBatches[src]
        if existing and existing.fingerprint ~= decodedKeys[1] then
            heartbeatContainment.isolate(src)
            local state = transportWatch[src]
            if state then state.banning = true end
            ingress():wailsTransportDestroySession(src)
            DropPlayer(src, '[WailsAC]\nClient protection session changed.\nPlease reconnect.')
            return
        end
        if not existing then
            heartbeatKeyBatches[src] = {
                keys = decodedKeys,
                startCounter = 0,
                fingerprint = decodedKeys[1],
                issuedAt = GetGameTimer(),
            }
            heartbeatCounters[src] = 0
            heartbeatLastCounterAt[src] = nil
        end
        if decodedKeys ~= (batchMemo and batchMemo.firstKey) then
            WailsSessionSecurityPrivate.heartbeatKeyBatchMemo[heartbeatKeyBatches[src]] = {
                json = heartbeatKeyBatchJson,
                firstKey = { decodedKeys[1] },
            }
        end
    else
        heartbeatKeyBatches[src] = nil
        heartbeatCounters[src] = nil
        heartbeatLastCounterAt[src] = nil
        logDev('failed to obtain client heartbeat key batch for ' .. tostring(src))
        ingress():wailsTransportDestroySession(src)
        local state = transportWatch[src]
        if state then state.banning = true end
        DropPlayer(src, '[WailsAC] Heartbeat key initialization failed. Please reconnect shortly.')
        return
    end

    TriggerClientEvent(
        'wails:init',
        src,
        token,
        detectionConfig,
        transportConfigJson,
        heartbeatKeyBatchJson,
        gameplayProofEnabled,
        WailsSessionSecurityPrivate.detectionConfigRevision,
        WailsSessionSecurityPrivate.gameplayProofRevision,
        (Wails.NativeWatch and Wails.NativeWatch.revisions and Wails.NativeWatch.revisions[src]) or 0,
        Wails.NativeWatch ~= nil
            and Wails.NativeWatch.active ~= nil
            and Wails.NativeWatch.active[src] == true,
        WailsSessionSecurityPrivate.legacyDetectionPolicy,
        DEV,
        WailsSessionSecurityPrivate.routingEnvelope(src)
    )
    SetTimeout(0, function()
        if sessionTokens[src] == token and GetPlayerName(src) ~= nil then
            WailsSessionSecurityPrivate.pushActiveActionGrants(src)
            WailsSessionSecurityPrivate.pushResourceCatalog(src)
        end
    end)
end

function WailsSessionSecurityPrivate.scheduleResourceCatalogBroadcast()
    if WailsSessionSecurityPrivate.resourceCatalogBroadcastPending then return end
    WailsSessionSecurityPrivate.resourceCatalogBroadcastPending = true
    SetTimeout(250, function()
        WailsSessionSecurityPrivate.resourceCatalogBroadcastPending = false
        local catalog = nil
        for _, player in ipairs(GetPlayers()) do
            local target = tonumber(player)
            if target and sessionTokens[target] then
                catalog = catalog or WailsSessionSecurityPrivate.buildStartedResourceCatalog()
                WailsSessionSecurityPrivate.pushResourceCatalog(target, catalog)
            end
        end
    end)
end
function WailsSessionSecurityPrivate.noteResourceLifecycleChange()
    WailsSessionSecurityPrivate.startedResourceGeneration =
        (WailsSessionSecurityPrivate.startedResourceGeneration or 0) + 1
end
AddEventHandler('onResourceStart', WailsSessionSecurityPrivate.scheduleResourceCatalogBroadcast)
AddEventHandler('onResourceStop', WailsSessionSecurityPrivate.scheduleResourceCatalogBroadcast)
AddEventHandler('onResourceStart', WailsSessionSecurityPrivate.noteResourceLifecycleChange)
AddEventHandler('onResourceStop', WailsSessionSecurityPrivate.noteResourceLifecycleChange)

local function buildBanCardPayload(category, ban, evidenceImageBase64)
    local body = {
        {
            type = 'TextBlock',
            text = 'Banned by Wails',
            weight = 'Bolder',
            size = 'Large',
            wrap = true,
            color = 'Attention',
        },
    }

    if type(evidenceImageBase64) == 'string' and evidenceImageBase64 ~= '' then
        body[#body + 1] = {
            type = 'Image',
            url = 'data:image/webp;base64,' .. evidenceImageBase64,
            size = 'Medium',
            horizontalAlignment = 'Center',
        }
    end

    body[#body + 1] = {
        type = 'TextBlock',
        text = 'Detected: ' .. tostring(category),
        wrap = true,
        spacing = 'Medium',
    }

    local actions = {}

    if ban and ban.banId then
        body[#body + 1] = {
            type = 'TextBlock',
            text = 'Ban ID: ' .. tostring(ban.banId),
            wrap = true,
            isSubtle = true,
            spacing = 'Small',
        }
        actions[#actions + 1] = {
            type = 'Action.ShowCard',
            title = 'Copy Ban ID',
            card = {
                type = 'AdaptiveCard',
                body = {
                    {
                        type = 'Input.Text',
                        id = 'banId',
                        value = tostring(ban.banId),
                        isReadOnly = true,
                    },
                },
            },
        }
    end

    if ban and type(ban.appealDiscordUrl) == 'string' and ban.appealDiscordUrl ~= '' then
        actions[#actions + 1] = {
            type = 'Action.OpenUrl',
            title = 'Appeal on Discord',
            url = ban.appealDiscordUrl,
        }
    end

    local card = {
        type = 'AdaptiveCard',
        ['$schema'] = 'http://adaptivecards.io/schemas/adaptive-card.json',
        version = '1.5',
        body = body,
        fallbackText = ('Banned by Wails. Detected: %s'):format(tostring(category)),
    }

    if #actions > 0 then
        card.actions = actions
    end

    return card
end

function Wails.SyncPlayerIdentifiers(src, includeClientFingerprints)
    if not src or GetPlayerName(src) == nil or not ingress():wailsIsConnected() then return end
    local connectionEpoch = WailsSessionSecurityPrivate.ensureConnectionEpoch(src)
    local playerLicense = GetPlayerIdentifierByType(src, 'license')
    local playerName = GetPlayerName(src)
    if type(playerLicense) ~= 'string' or #playerLicense == 0 or type(playerName) ~= 'string' or #playerName == 0 then
        return
    end

    local identifiers = Wails.GetPlayerSecurityIdentifiers(src, includeClientFingerprints == true)
    local roster = {
        players = {
            {
                playerLicense = playerLicense,
                playerName = playerName,
                identifiers = identifiers,
            },
        },
    }

    CreateThread(function()
        local encoded, payload = pcall(json.encode, roster.players)
        if not encoded then
            logDev('player identifier sync encode failed for src=' .. tostring(src))
            return
        end
        local result = callIngress(
            function(playersJson, requestId)
                ingress():wailsSyncPlayers(playersJson, requestId)
            end,
            10000,
            payload
        )
        if not result.ok then
            logDev('player identifier sync failed for src=' .. tostring(src) .. ': ' .. tostring(result.error or 'unknown error'))
            return
        end

        local match = type(result.data) == 'table' and result.data.banMatch or nil
        if type(match) ~= 'table' or type(match.detectionType) ~= 'string' then return end

        local cacheEntry = {
            category = match.detectionType,
            banId = match.banId,
            appealDiscordUrl = match.appealDiscordUrl,
        }
        local includeIpInBan = Wails.RuntimeSettings.BanIpAddress == true
        for _, identifier in ipairs(identifiers) do
            if includeIpInBan or identifier.type ~= 'IP' then
                WailsSessionSecurityPrivate.cacheBannedIdentifier(
                    identifier.value,
                    cacheEntry
                )
            end
        end
        log(('^1BLOCKED BAN EVASION^7 %s ^8|^7 %s'):format(playerName, match.detectionType))
        if WailsSessionSecurityPrivate.connectionEpochs[src] == connectionEpoch
            and GetPlayerName(src) ~= nil
        then
            DropPlayer(src, ('Wails Anticheat: %s'):format(match.detectionType))
        end
    end)
end

WailsSessionSecurityPrivate.validateAdmissionIdentifiers = function(identifiers)
    if type(identifiers) ~= 'table' or #identifiers < 1
        or #identifiers > WailsSessionSecurityPrivate.MAX_PLAYER_IDENTIFIERS
    then
        return false, 'missing-identifiers'
    end
    local primaryLicense = nil
    for index = 1, #identifiers do
        local identifier = identifiers[index]
        if type(identifier) ~= 'table' or type(identifier.type) ~= 'string'
            or type(identifier.value) ~= 'string' or #identifier.value < 1 or #identifier.value > 512
        then
            return false, 'malformed-identifier'
        end
        if identifier.type == 'LICENSE' then
            if primaryLicense and primaryLicense ~= identifier.value then
                return false, 'contradictory-license-identifiers'
            end
            primaryLicense = identifier.value
        end
    end
    if not primaryLicense then return false, 'missing-license-identifier' end
    return true
end

function WailsSessionSecurityPrivate.findConnectedLicenseOwner(license, connectingSource)
    if type(license) ~= 'string' or license == '' then return nil end
    local cached = WailsSessionSecurityPrivate.connectedAdmissionLicenses[license]
    if cached and cached ~= connectingSource and GetPlayerName(cached) ~= nil then return cached end
    for _, player in ipairs(GetPlayers()) do
        local playerSource = tonumber(player)
        if playerSource and playerSource ~= connectingSource
            and GetPlayerIdentifierByType(playerSource, 'license') == license
        then
            return playerSource
        end
    end
    return nil
end

function WailsSessionSecurityPrivate.connectionPolicyReject(deferrals, src, playerName, reason)
    if Wails.RuntimeSettings.LogConnectionsToConsole == true
        and Wails.RuntimeSettings.LogOnConnect == true
    then
        log(('^3%s^7 [%s] connection rejected: %s'):format(
            tostring(playerName), tostring(src), tostring(reason)
        ))
    end
    deferrals.done('[WailsAC] ' .. tostring(reason))
end

function WailsSessionSecurityPrivate.connectionUsesVpn(src, deferrals)
    local endpoint = GetPlayerEndpoint(src)
    if type(endpoint) ~= 'string' or endpoint == '' then return false end
    deferrals.update('[WailsAC] Checking connection security...')
    local result = promise.new()
    local settled = false
    PerformHttpRequest('https://blackbox.ipinfo.app/lookup/' .. endpoint, function(status, body)
        if settled then return end
        settled = true
        local verdict = type(body) == 'string' and body:match('^%s*([YN])%s*$') or nil
        result:resolve(status == 200 and verdict == 'Y')
    end, 'GET')
    SetTimeout(5000, function()
        if settled then return end
        settled = true
        result:resolve(false)
    end)
    return Citizen.Await(result) == true
end

WailsSessionSecurityPrivate.countryLookup = {
    cacheMs = 300000,
    cacheMax = 2048,
    budget = 240,
    budgetWindowMs = 60000,
    cache = {},
    cacheSize = 0,
    windowStartedAt = nil,
    used = 0,
}

-- True unless the connecting address is positively known to be outside `allowed`. Every doubt lets
-- the player in: no endpoint, a lookup that failed or timed out, an address the database cannot
-- place, a malformed answer, or a burst of lookups past the local budget. A refused join that was a
-- GeoIP gap costs a customer a player; an admitted one costs nothing the other checks do not cover.
-- The budget keeps a connection flood from turning into lookup traffic that would trip the license
-- server's own work limit and close the socket.
function WailsSessionSecurityPrivate.connectionCountryAllowed(src, allowed)
    local state = WailsSessionSecurityPrivate.countryLookup
    local endpoint = GetPlayerEndpoint(src)
    if type(endpoint) ~= 'string' or endpoint == '' then return true end

    local now = GetGameTimer()
    local country = nil
    local cached = state.cache[endpoint]
    if cached and WailsSessionSecurityPrivate.timerElapsed(now, cached.at) < state.cacheMs then
        country = cached.country
    else
        if state.windowStartedAt == nil
            or WailsSessionSecurityPrivate.timerElapsed(now, state.windowStartedAt) >= state.budgetWindowMs
        then
            state.windowStartedAt = now
            state.used = 0
        end
        if state.used >= state.budget then
            logDev('country lookup budget exhausted, letting the connection in')
            return true
        end
        state.used = state.used + 1

        local ok, result = pcall(callIngress, function(requestId)
            ingress():wailsLookupCountry(endpoint, requestId)
        end, 3500)
        if not ok or type(result) ~= 'table' or result.ok ~= true or type(result.data) ~= 'table' then
            return true
        end
        country = result.data.country
        if type(country) ~= 'string' or not country:match('^[A-Z][A-Z]$') then
            return true
        end
        if state.cacheSize >= state.cacheMax then
            state.cache = {}
            state.cacheSize = 0
        end
        if state.cache[endpoint] == nil then state.cacheSize = state.cacheSize + 1 end
        state.cache[endpoint] = { country = country, at = now }
    end

    if type(country) ~= 'string' then return true end
    for index = 1, #allowed do
        if allowed[index] == country then return true end
    end
    return false
end

function WailsSessionSecurityPrivate.discordAccountTooNew(src, thresholdMs)
    local raw = GetPlayerIdentifierByType(src, 'discord')
    if type(raw) ~= 'string' or raw == '' then return false end
    local idStr = raw:match('^discord:(%d+)$') or (raw:match('^%d+$') and raw) or nil
    if not idStr then return false end
    local id = tonumber(idStr)
    if type(id) ~= 'number' or math.type(id) ~= 'integer' then return false end
    local DISCORD_EPOCH_MS = 1420070400000
    local createdAtMs = (id >> 22) + DISCORD_EPOCH_MS
    return (os.time() * 1000 - createdAtMs) < thresholdMs
end

WailsSessionSecurityPrivate.blockedIpSets = setmetatable({}, { __mode = 'k' })

-- True only when the connecting IPv4 address is on the owner's list. Every doubt lets the player in:
-- no endpoint, or a form that is not plain dotted decimal. No lookup and no network call, so nothing
-- here can time out or fail. The set is built once per list; every policy snapshot brings a new table.
function WailsSessionSecurityPrivate.connectionIpBlocked(src, blocked)
    local endpoint = GetPlayerEndpoint(src)
    if type(endpoint) ~= 'string' or endpoint == '' then return false end
    local address = endpoint:match('^::[Ff][Ff][Ff][Ff]:(%d+%.%d+%.%d+%.%d+)$')
        or endpoint:match('^(%d+%.%d+%.%d+%.%d+)$')
        or endpoint:match('^(%d+%.%d+%.%d+%.%d+):%d+$')
    if not address then return false end
    local sets = WailsSessionSecurityPrivate.blockedIpSets
    local set = sets[blocked]
    if set == nil then
        set = {}
        for index = 1, #blocked do set[blocked[index]] = true end
        sets[blocked] = set
    end
    return set[address] == true
end

function WailsSessionSecurityPrivate.hasActiveSteamBan(src)
    local raw = GetPlayerIdentifierByType(src, 'steam')
    if type(raw) ~= 'string' or raw == '' then return false end
    local hex = raw:match('^steam:(%x+)$') or (raw:match('^%x+$') and raw) or nil
    if not hex then return false end
    local steamId64 = tonumber(hex, 16)
    if type(steamId64) ~= 'number' or math.type(steamId64) ~= 'integer' then return false end

    local result = callIngress(function(requestId)
        ingress():wailsCheckSteamBan(('%d'):format(steamId64), requestId)
    end, 4000)

    return type(result) == 'table' and result.ok == true
        and type(result.data) == 'table' and result.data.vacBanned == true
end

AddEventHandler('playerConnecting', function(name, setKickReason, deferrals)
    local src = source
    deferrals.defer()
    Wait(0)

    if not WailsSessionSecurityPrivate.isProtectionReadyForAdmission(true) then
        local hintOk, hint = pcall(WailsSessionSecurityPrivate.setupJoinHint)
        deferrals.done('[WailsAC] This server is temporarily unavailable because its protection service cannot be verified. Please try again shortly.'
            .. ((hintOk and type(hint) == 'string') and hint or ''))
        return
    end

    local securityIdentifiers = Wails.GetPlayerSecurityIdentifiers(src)
    local identifiersValid, identifierReason =
        WailsSessionSecurityPrivate.validateAdmissionIdentifiers(securityIdentifiers)
    if not identifiersValid then
        logDev(('connection rejected for unverifiable identifiers src=%s reason=%s'):format(
            tostring(src),
            tostring(identifierReason)
        ))
        deferrals.done('[WailsAC] Your FiveM identifiers could not be verified. Please restart FiveM and reconnect.')
        return
    end

    if WailsSessionSecurityPrivate.admissionCoolingDown(GetPlayerIdentifierByType(src, 'license')) then
        deferrals.done('[WailsAC] Too many failed connection attempts. Please wait a few minutes and try again.')
        return
    end

    if not WailsSessionSecurityPrivate.hasGameplayBypass(src) then
        local playerLicense = GetPlayerIdentifierByType(src, 'license')
        if Wails.RuntimeSettings.AntiConnectionDupe == true
            and WailsSessionSecurityPrivate.findConnectedLicenseOwner(playerLicense, src)
        then
            WailsSessionSecurityPrivate.connectionPolicyReject(deferrals, src, name, 'Another connection is already using this FiveM account.')
            return
        end
        local blockedIps = Wails.RuntimeSettings.BlockedIPs
        if type(blockedIps) == 'table' and #blockedIps > 0
            and WailsSessionSecurityPrivate.connectionIpBlocked(src, blockedIps)
        then
            WailsSessionSecurityPrivate.connectionPolicyReject(deferrals, src, name, 'Your IP address is blocked on this server.')
            return
        end
        if Wails.RuntimeSettings.AntiVPN == true
            and WailsSessionSecurityPrivate.connectionUsesVpn(src, deferrals)
        then
            WailsSessionSecurityPrivate.connectionPolicyReject(deferrals, src, name, 'VPN or proxy connections are not allowed on this server.')
            return
        end
        if Wails.RuntimeSettings.AntiSteamBan == true
            and WailsSessionSecurityPrivate.hasActiveSteamBan(src)
        then
            WailsSessionSecurityPrivate.connectionPolicyReject(deferrals, src, name, 'Your Steam account has an active VAC ban.')
            return
        end
        local allowedCountries = Wails.RuntimeSettings.AllowedCountries
        if type(allowedCountries) == 'table' and #allowedCountries > 0
            and not WailsSessionSecurityPrivate.connectionCountryAllowed(src, allowedCountries)
        then
            WailsSessionSecurityPrivate.connectionPolicyReject(deferrals, src, name, 'Players from your country are not allowed to join this server.')
            return
        end
        if Wails.RuntimeSettings.AntiNewDiscordAccount == true
            and WailsSessionSecurityPrivate.discordAccountTooNew(src, 86400000)
        then
            WailsSessionSecurityPrivate.connectionPolicyReject(deferrals, src, name, 'Your Discord account is too new to join this server.')
            return
        end
        if Wails.RuntimeSettings.RequireDiscord == true
            and not GetPlayerIdentifierByType(src, 'discord')
        then
            WailsSessionSecurityPrivate.connectionPolicyReject(deferrals, src, name, 'Discord must be linked to your FiveM account.')
            return
        end
        local loweredName = type(name) == 'string' and name:lower() or ''
        if Wails.RuntimeSettings.AntiXSSInjections == true and loweredName:find('<', 1, true)
            and (loweredName:find('script', 1, true) or loweredName:find('http', 1, true)
                or loweredName:find('src', 1, true) or loweredName:find('img', 1, true))
        then
            WailsSessionSecurityPrivate.connectionPolicyReject(deferrals, src, name, 'Potential security exploit detected in username.')
            return
        end
        if Wails.RuntimeSettings.RequireAlphanumericName == true
            and (not loweredName:match('^[%w .,?!+%-%*:/~#_<>|%^%[%]%(%)%{%}]+$')
                or loweredName:find('http', 1, true))
        then
            WailsSessionSecurityPrivate.connectionPolicyReject(deferrals, src, name, 'Your username contains prohibited characters.')
            return
        end
    end

    for _, identifier in ipairs(securityIdentifiers) do
        local id = identifier.value
        local ban = bannedIdentifiers[id]
        if ban then
            local category = type(ban) == 'table' and ban.category or ban
            local configuredMessage = type(Wails.RuntimeSettings.BanMessage) == 'string'
                and Wails.RuntimeSettings.BanMessage or 'You have been banned from this server.'
            local fallbackText = ('[WailsAC] %s\nReason: %s'):format(configuredMessage, tostring(category))

            Wails.SyncPlayerIdentifiers(src, false)

            local evidenceImage = nil
            if type(ban) == 'table' and ban.banId then
                local evidenceOk, evidenceResult = pcall(function()
                    return callIngress(function(requestId)
                        ingress():wailsGetBanEvidence(tostring(ban.banId), requestId)
                    end, 3500)
                end)
                if evidenceOk and type(evidenceResult) == 'table' and evidenceResult.ok == true
                    and type(evidenceResult.data) == 'table'
                    and type(evidenceResult.data.imageBase64) == 'string'
                    and evidenceResult.data.imageBase64 ~= ''
                then
                    evidenceImage = evidenceResult.data.imageBase64
                end
            end

            local cardOk, card = pcall(buildBanCardPayload, category, type(ban) == 'table' and ban or nil, evidenceImage)
            if cardOk then
                local encodeOk, cardJson = pcall(json.encode, card)
                if encodeOk then
                    deferrals.presentCard(cardJson, function() end)
                end
            end

            deferrals.done(fallbackText)
            return
        end
    end

    deferrals.done()
end)

AddEventHandler('playerJoining', function()
    local src = source
    local connectedName = GetPlayerName(src) or ('player:' .. tostring(src))
    local playerLicense = GetPlayerIdentifierByType(src, 'license')
    if type(playerLicense) == 'string' and playerLicense ~= '' then
        WailsSessionSecurityPrivate.connectedAdmissionLicenses[playerLicense] = src
    end
    WailsSessionSecurityPrivate.connectedAdmissionNames[src] = connectedName
    if Wails.RuntimeSettings.LogConnectionsToConsole == true
        and Wails.RuntimeSettings.LogOnConnect == true
    then
        log(('^3%s^7 [%s] joined the server.'):format(tostring(connectedName), tostring(src)))
    end
    if WailsSessionSecurityPrivate.isProtectionReadyForAdmission(true) then
        sendClientInit(src, false)

        Wails.SyncPlayerIdentifiers(src, false)
    else
        WailsSessionSecurityPrivate.emitSupportNotice(
            'Join refused',
            'Join refused while protection is paused: ' .. WailsSessionSecurityPrivate.supportGateText(WailsSessionSecurityPrivate.protectionGateReason)
        )
        DropPlayer(src, '[WailsAC] Server protection is temporarily unavailable. Please reconnect shortly.')
    end
end)

RegisterNetEvent('wails:requestInit')
AddEventHandler('wails:requestInit', function(bootGeneration, browserGeneration)
    local src = source
    if not allowRequest(src, 'init') then
        logPlayerDev(src, ('rate-limited repeated wails:requestInit from src=%s'):format(tostring(src)))
        local state = transportWatch[src]
        if state then state.banning = true end
        DropPlayer(src, '[WailsAC]\nClient protection initialization rate exceeded.\nPlease reconnect.')
        return
    end
    if not WailsSessionSecurityPrivate.validClientBootGeneration(bootGeneration)
        or not WailsSessionSecurityPrivate.validBrowserGeneration(browserGeneration)
    then
        local state = transportWatch[src]
        if state then state.banning = true end
        DropPlayer(src, '[WailsAC]\nClient protection generation is invalid.\nPlease reconnect.')
        return
    end
    if WailsSessionSecurityPrivate.isProtectionReadyForAdmission(true) then
        local previousBoot = WailsSessionSecurityPrivate.clientBootGenerations[src]
        local previousBrowser = WailsSessionSecurityPrivate.clientBrowserGenerations[src]
        if (previousBoot ~= nil and previousBoot ~= bootGeneration)
            or (browserGeneration ~= nil
                and previousBrowser ~= nil
                and previousBrowser ~= browserGeneration)
        then
            local state = transportWatch[src]
            if state then state.banning = true end
            DropPlayer(src, '[WailsAC]\nClient protection generation changed.\nPlease reconnect.')
            return
        end
        WailsSessionSecurityPrivate.clientBootGenerations[src] = bootGeneration
        if browserGeneration ~= nil then
            WailsSessionSecurityPrivate.clientBrowserGenerations[src] = browserGeneration
        end
        sendClientInit(src, false)
    else
        local state = transportWatch[src]
        if state then state.banning = true end
        WailsSessionSecurityPrivate.emitSupportNotice(
            'Join refused',
            'Join refused while protection is paused: ' .. WailsSessionSecurityPrivate.supportGateText(WailsSessionSecurityPrivate.protectionGateReason)
        )
        DropPlayer(src, '[WailsAC] Server protection is temporarily unavailable. Please reconnect shortly.')
    end
end)

AddEventHandler('playerDropped', function()
    local src = source
    local disconnectedName = WailsSessionSecurityPrivate.connectedAdmissionNames[src]
    local disconnectedLicense = GetPlayerIdentifierByType(src, 'license')
    if type(disconnectedLicense) == 'string'
        and WailsSessionSecurityPrivate.connectedAdmissionLicenses[disconnectedLicense] == src
    then
        WailsSessionSecurityPrivate.connectedAdmissionLicenses[disconnectedLicense] = nil
    end
    WailsSessionSecurityPrivate.connectedAdmissionNames[src] = nil
    WailsSessionSecurityPrivate.routingSecrets[src] = nil
    if Wails.RuntimeSettings.LogConnectionsToConsole == true
        and Wails.RuntimeSettings.LogOnDisconnect == true
    then
        log(('^3%s^7 [%s] disconnected.'):format(
            tostring(disconnectedName or ('player:' .. tostring(src))), tostring(src)
        ))
    end
    local playerLicense = DEVLOG_STATE.playerLicenseBySource[src]
    local pendingCapture = pendingEvidenceCaptures[src]
    local disconnectedEvidence = nil

    if pendingCapture
        and type(pendingCapture.captureId) == 'string'
        and pendingCapture.phase ~= 'awaiting_begin'
        and type(pendingCapture.nextChunk) == 'number'
        and pendingCapture.nextChunk >= 1
    then
        local finalizeOk, resultJson = pcall(function()
            return ingress():wailsEvidenceFinalizePartial(pendingCapture.captureId)
        end)
        if finalizeOk and type(resultJson) == 'string' and #resultJson <= 2048 then
            local decodeOk, result = pcall(json.decode, resultJson)
            if decodeOk
                and type(result) == 'table'
                and result.captureId == pendingCapture.captureId
                and result.cached == true
                and type(result.videoBytes) == 'number'
                and result.videoBytes == math.floor(result.videoBytes)
                and result.videoBytes >= 1
                and result.videoBytes <= (4 * 1024 * 1024)
                and type(result.evidenceHash) == 'string'
                and #result.evidenceHash == 64
                and result.evidenceHash:match('^[a-f0-9]+$') ~= nil
            then
                disconnectedEvidence = {
                    captureId = pendingCapture.captureId,
                    cached = true,
                    partial = true,
                    videoBytes = result.videoBytes,
                    evidenceHash = result.evidenceHash,
                }
                logDev(('preserved partial evidence on disconnect src=%s: %s'):format(
                    tostring(src), pendingCapture.captureId
                ))
            end
        end
    end

    sessionTokens[src] = nil
    WailsSessionSecurityPrivate.previousTokens[src] = nil
    WailsSessionSecurityPrivate.clientBootGenerations[src] = nil
    WailsSessionSecurityPrivate.clientBrowserGenerations[src] = nil
    WailsSessionSecurityPrivate.connectionEpochs[src] = nil
    WailsSessionSecurityPrivate.bypassIdentifierSets[src] = nil
    WailsSessionSecurityPrivate.actionGrants[src] = nil
    WailsSessionSecurityPrivate.clientReportActionWindows[src] = nil
    WailsSessionSecurityPrivate.clientMovementWitnesses[src] = nil
    WailsSessionSecurityPrivate.clientAppearanceWitnesses[src] = nil
    WailsSessionSecurityPrivate.clientHealthRefillWitnesses[src] = nil
    WailsSessionSecurityPrivate.weaponAttributionMirror[src] = nil
    WailsSessionSecurityPrivate.pendingWeaponSuspicions[src] = nil
    WailsSessionSecurityPrivate.heldWeaponClaims[src] = nil
    WailsSessionSecurityPrivate.pedIdentitySamples[src] = nil
    WailsSessionSecurityPrivate.installedPersistentStates[src] = nil
    WailsSessionSecurityPrivate.actionTrails[src] = nil
    WailsSessionSecurityPrivate.clientHolderMirror[src] = nil
    WailsSessionSecurityPrivate.announcedIntents[src] = nil
    WailsSessionSecurityPrivate.txAdminStates[src] = nil
    WailsSessionSecurityPrivate.deadPlayersByAttacker[src] = nil
    WailsSessionSecurityPrivate.victimHistory[src] = nil
    WailsSessionSecurityPrivate.returnHomeUses[src] = nil
    WailsSessionSecurityPrivate.cheatIncidents[src] = nil
    for attacker, victims in pairs(WailsSessionSecurityPrivate.deadPlayersByAttacker) do
        if type(victims) == 'table' then
            for index = #victims, 1, -1 do
                if victims[index].target == src then table.remove(victims, index) end
            end
            if #victims == 0 then WailsSessionSecurityPrivate.deadPlayersByAttacker[attacker] = nil end
        end
    end
    WailsSessionSecurityPrivate.installedEntityIntents[src] = nil
    WailsSessionSecurityPrivate.installedServerEventIntents[src] = nil
    WailsSessionSecurityPrivate.autoClientLoaderBootstraps[src] = nil
    WailsSessionSecurityPrivate.isolations[src] = nil
    transportWatch[src] = nil
    clientLiveState[src] = nil
    WailsSessionSecurityPrivate.liveStateIdentifierMemo[src] = nil
    heartbeatKeyBatches[src] = nil
    heartbeatCounters[src] = nil
    heartbeatLastCounterAt[src] = nil
    heartbeatLastSeenAt[src] = nil
    heartbeatMissPending[src] = nil
    receivedDetectionReportIds[src] = nil
    heartbeatLiveStateCounters[src] = nil
    secureLiveStateCounters[src] = nil
    heartbeatWebrtcProbes[src] = nil
    crossChannelLiveness[src] = nil
    WailsSessionSecurityPrivate.webrtcClientSessions[src] = nil
    DEVLOG_STATE.playerLicenseBySource[src] = nil
    pendingEvidenceCaptures[src] = nil
    banInProgress[src] = nil
    for _, buckets in pairs(rateBuckets) do
        buckets[src] = nil
    end

    if type(Wails.NativeWatch) == 'table' then
        for _, mapName in ipairs({
            'active',
            'lastClientValue',
            'mismatchSince',
            'mismatchReported',
            'revisions',
        }) do
            local map = Wails.NativeWatch[mapName]
            if type(map) == 'table' then map[src] = nil end
        end
    end

    if pendingCapture and pendingCapture.promise then
        local resolved, resolveError = pcall(function()
            pendingCapture.promise:resolve(disconnectedEvidence)
        end)
        if not resolved then
            logDev('failed to resolve disconnected evidence capture: ' .. tostring(resolveError))
        end
    end
    if type(playerLicense) == 'string' then
        local flushOk, flushError = pcall(flushPlayerDevLogBuffer, playerLicense)
        if not flushOk then
            logDev('failed to schedule disconnected player devlog flush: ' .. tostring(flushError))
        end
    end

    local destroyOk, destroyError = pcall(function()
        ingress():wailsTransportDestroySession(src)
    end)
    if not destroyOk then
        logDev('failed to destroy disconnected secure transport session: ' .. tostring(destroyError))
    end
end)

WailsSessionSecurityPrivate.victimRestore = {
    historyMs = 20000, historyLimit = 90, incidentMs = 60000, incidentLimit = 32, deadVictimSeconds = 300,
    nearRadius = 60.0, displacedMeters = 3.0, healthSlack = 5, baselineLeadMs = 500,
    passesMs = { 1500, 5000 }, grantMs = 5000,
}

function WailsSessionSecurityPrivate.recordVictimHistory(src, ped, now) LPH_ATTRIBUTES(PRESET(FAST))
    local cfg = WailsSessionSecurityPrivate.victimRestore
    local healthOk, health = pcall(GetEntityHealth, ped)
    local posOk, pos = pcall(GetEntityCoords, ped)
    if not healthOk or type(health) ~= 'number' or not posOk or not pos then return end
    local vehicleOk, vehicle = pcall(GetVehiclePedIsIn, ped, false)
    local ragdollOk, ragdoll = pcall(IsPedRagdoll, ped)
    local parentOk, parent = pcall(GetEntityAttachedTo, ped)
    local epoch = WailsSessionSecurityPrivate.connectionEpochs[src]
    local history = WailsSessionSecurityPrivate.victimHistory[src]
    if type(history) ~= 'table' or history.epoch ~= epoch then
        history = { epoch = epoch, samples = {}, first = 1, last = 0 }
        WailsSessionSecurityPrivate.victimHistory[src] = history
    end
    local samples = history.samples
    history.last = history.last + 1
    samples[history.last] = {
        at = now, pos = pos, health = health, ped = ped,
        onFoot = vehicleOk and vehicle == 0,
        vehicle = vehicleOk and type(vehicle) == 'number' and vehicle ~= 0 and vehicle or nil,
        ragdoll = ragdollOk and (ragdoll == true or ragdoll == 1),
        attached = not parentOk or parent ~= 0,
        parent = parentOk and type(parent) == 'number' and parent ~= 0 and parent or nil,
    }
    while history.last - history.first + 1 > cfg.historyLimit
        or WailsSessionSecurityPrivate.timerElapsed(now, samples[history.first].at) > cfg.historyMs
    do
        samples[history.first] = nil
        history.first = history.first + 1
    end
    if history.first > 256 then
        local count = history.last - history.first + 1
        table.move(samples, history.first, history.last, 1)
        for index = count + 1, history.last do samples[index] = nil end
        history.first, history.last = 1, count
    end
end

function WailsSessionSecurityPrivate.victimSampleNearest(history, at)
    local low, high = history.first, history.last
    if high < low then return nil, math.huge end
    while low < high do
        local middle = (low + high) // 2
        if WailsSessionSecurityPrivate.timerDelta(history.samples[middle].at, at) < 0 then
            low = middle + 1
        else
            high = middle
        end
    end
    local best, gap = nil, math.huge
    for index = math.max(history.first, low - 1), math.min(history.last, low) do
        local sample = history.samples[index]
        local distance = math.abs(WailsSessionSecurityPrivate.timerDelta(sample.at, at))
        if distance < gap then best, gap = sample, distance end
    end
    return best, gap
end

WailsSessionSecurityPrivate.returnHome = {
    lookbackMs = 15000, minAgeMs = 250, radius = 6.0, height = 6.0, landedSpeed = 3.0, budget = 2, windowMs = 30000,
}
WailsSessionSecurityPrivate.returnHomeUses = {}

function WailsSessionSecurityPrivate.consumeReturnHome(src, now)
    local cfg = WailsSessionSecurityPrivate.returnHome
    local epoch = WailsSessionSecurityPrivate.connectionEpochs[src]
    local uses = WailsSessionSecurityPrivate.returnHomeUses[src]
    if type(uses) ~= 'table' or uses.epoch ~= epoch
        or WailsSessionSecurityPrivate.timerElapsed(now, uses.since) >= cfg.windowMs
    then
        uses = { epoch = epoch, since = now, count = 0 }
        WailsSessionSecurityPrivate.returnHomeUses[src] = uses
    end
    if uses.count >= cfg.budget then return false end
    uses.count = uses.count + 1
    return true
end

function WailsSessionSecurityPrivate.returnedToRecentPosition(src, ped, position, before) LPH_ATTRIBUTES(PRESET(FAST))
    local history = WailsSessionSecurityPrivate.victimHistory[src]
    if type(history) ~= 'table' or history.epoch ~= WailsSessionSecurityPrivate.connectionEpochs[src]
        or type(position) ~= 'table' and type(position) ~= 'vector3' or type(before) ~= 'number'
    then
        return false
    end
    local cfg = WailsSessionSecurityPrivate.returnHome
    local radiusSquared = cfg.radius * cfg.radius
    for index = history.last, history.first, -1 do
        local sample = history.samples[index]
        local age = WailsSessionSecurityPrivate.timerDelta(before, sample.at)
        if age > cfg.lookbackMs then break end
        if age >= cfg.minAgeMs and sample.ped == ped and sample.onFoot == true and sample.attached ~= true
            and type(sample.health) == 'number' and sample.health > 0
        then
            local dx, dy = position.x - sample.pos.x, position.y - sample.pos.y
            if dx * dx + dy * dy <= radiusSquared and math.abs(position.z - sample.pos.z) <= cfg.height then
                return true
            end
        end
    end
    return false
end

function WailsSessionSecurityPrivate.recordCheatIncident(attacker, position, victim, at, cancelledDamage)
    attacker = tonumber(attacker)
    if not attacker then return end
    local cfg = WailsSessionSecurityPrivate.victimRestore
    local list = WailsSessionSecurityPrivate.cheatIncidents[attacker]
    if type(list) ~= 'table' then
        list = {}
        WailsSessionSecurityPrivate.cheatIncidents[attacker] = list
    end
    if #list >= cfg.incidentLimit then table.remove(list, 1) end
    list[#list + 1] = {
        at = tonumber(at) or GetGameTimer(), pos = position, victim = tonumber(victim), cancelledDamage = cancelledDamage,
    }
end

function WailsSessionSecurityPrivate.entityPosition(entity)
    local ok, pos = pcall(GetEntityCoords, entity)
    return ok and pos or nil
end

function WailsSessionSecurityPrivate.fireFrameworkRevive(target)
    local reviveEvent = WailsSessionSecurityPrivate.legacyDetectionPolicy.ClientReviveEvent
    if type(reviveEvent) ~= 'string' or reviveEvent == '' then
        reviveEvent = 'esx_ambulancejob:revive'
    end
    if #reviveEvent > 160 or reviveEvent:find('[%z\r\n]') then return false end
    TriggerClientEvent(reviveEvent, target)
    return true
end

function WailsSessionSecurityPrivate.restoreVictim(victim, incidentAt, attacker, named)
    local P = WailsSessionSecurityPrivate
    local cfg = P.victimRestore
    if GetPlayerName(victim) == nil or banInProgress[victim] then return end
    local history = P.victimHistory[victim]
    local valid = type(history) == 'table' and history.epoch == P.connectionEpochs[victim]
    local baseline, ragdolled = nil, false
    for index = valid and history.first or 1, valid and history.last or 0 do
        local sample = history.samples[index]
        if P.timerDelta(sample.at, incidentAt) <= -cfg.baselineLeadMs then
            baseline = sample
        elseif sample.ragdoll then
            ragdolled = true
        end
    end
    if not baseline then
        local healthOk, health = pcall(GetEntityHealth, GetPlayerPed(victim))
        if named and healthOk and type(health) == 'number' and health <= 100 and P.fireFrameworkRevive(victim) then
            P.reviveWitnesses[victim] = { at = GetGameTimer(), connectionEpoch = P.connectionEpochs[victim] }
            logPlayerDev(victim, ('restored after the ban of %s: revived'):format(tostring(attacker)))
        end
        return
    end
    if baseline.health <= 100 then return end
    local ped = GetPlayerPed(victim)
    if not ped or ped == 0 or ped ~= baseline.ped then return end
    local healthOk, health = pcall(GetEntityHealth, ped)
    if not healthOk or type(health) ~= 'number' then return end
    local dead = health <= 100
    local hurt = health < baseline.health - cfg.healthSlack
    if not dead and not hurt and not ragdolled then return end

    P.grantPlayerAction(victim, 'movement', cfg.grantMs, { remainingUses = 8, resource = 'Wails' })
    P.grantPlayerAction(victim, 'protection', cfg.grantMs, { remainingUses = 8, resource = 'Wails' })
    local done = {}
    if dead then
        if P.fireFrameworkRevive(victim) then
            P.reviveWitnesses[victim] = { at = GetGameTimer(), connectionEpoch = P.connectionEpochs[victim] }
            done[#done + 1] = 'revived'
        end
    elseif hurt and sendSecureControl(victim, 'victim_restore', { health = math.min(200, math.floor(baseline.health)) }) then
        done[#done + 1] = ('health %d -> %d'):format(math.floor(health), math.floor(baseline.health))
    end
    local posOk, pos = pcall(GetEntityCoords, ped)
    local vehicleOk, vehicle = pcall(GetVehiclePedIsIn, ped, false)
    if baseline.onFoot and posOk and pos and vehicleOk and vehicle == 0
        and #(pos - baseline.pos) >= cfg.displacedMeters
    then
        pcall(ClearPedTasksImmediately, ped)
        pcall(SetEntityCoords, ped, baseline.pos.x, baseline.pos.y, baseline.pos.z, false, false, false, false)
        done[#done + 1] = ('moved back %.0fm'):format(#(pos - baseline.pos))
    end
    if #done > 0 then
        logPlayerDev(victim, ('restored after the ban of %s: %s'):format(tostring(attacker), table.concat(done, ', ')))
    end
end

function WailsSessionSecurityPrivate.collectCheatVictims(attacker, incidentList, deadList, now)
    local P = WailsSessionSecurityPrivate
    local cfg = P.victimRestore
    local incidents = {}
    for _, incident in ipairs(incidentList) do
        if type(incident) == 'table' and P.timerElapsed(now, incident.at) <= cfg.incidentMs then
            incidents[#incidents + 1] = incident
        end
    end
    local wallNow = os.time()
    for _, entry in ipairs(deadList) do
        if type(entry) == 'table' and type(entry.target) == 'number' and type(entry.at) == 'number'
            and wallNow - entry.at >= 0 and wallNow - entry.at <= cfg.deadVictimSeconds
        then
            incidents[#incidents + 1] = { at = now - (wallNow - entry.at) * 1000, victim = entry.target }
        end
    end
    local firstAt, named = {}, {}
    local function reached(victim, at)
        if victim and victim ~= attacker and (firstAt[victim] == nil or P.timerDelta(at, firstAt[victim]) < 0) then
            firstAt[victim] = at
        end
    end
    for _, incident in ipairs(incidents) do
        reached(incident.victim, incident.at)
        if incident.victim and incident.victim ~= attacker then named[incident.victim] = true end
        if incident.pos then
            for src, history in pairs(P.victimHistory) do
                local closest, gap = nil, math.huge
                if type(history) == 'table' then closest, gap = P.victimSampleNearest(history, incident.at) end
                if closest and gap <= 1000 and #(closest.pos - incident.pos) <= cfg.nearRadius then
                    reached(src, incident.at)
                end
            end
        end
    end
    return firstAt, named
end

function WailsSessionSecurityPrivate.reviveRecentVictims(attacker)
    local P = WailsSessionSecurityPrivate
    local incidentList = P.cheatIncidents[attacker]
    if type(incidentList) ~= 'table' then
        incidentList = {}
        P.cheatIncidents[attacker] = incidentList
    end
    local deadList = P.deadPlayersByAttacker[attacker]
    P.deadPlayersByAttacker[attacker] = nil
    if type(deadList) ~= 'table' then deadList = {} end
    for _, delay in ipairs(P.victimRestore.passesMs) do
        Citizen.SetTimeout(delay, function()
            local collectOk, firstAt, named = pcall(P.collectCheatVictims, attacker, incidentList, deadList, GetGameTimer())
            if not collectOk then
                logDev('victim collection failed: ' .. tostring(firstAt))
                return
            end
            for victim, at in pairs(firstAt) do
                local restoreOk, restoreError = pcall(P.restoreVictim, victim, at, attacker, named[victim] == true)
                if not restoreOk then logDev('victim restore failed: ' .. tostring(restoreError)) end
            end
        end)
    end
end

function WailsSessionSecurityPrivate.logEvidenceTiming(capture)
    if not DEV or type(capture) ~= 'table' or type(capture.requestedAt) ~= 'number' then return end
    local function since(from, to)
        if type(from) ~= 'number' or type(to) ~= 'number' then return 'n/a' end
        return ('%dms'):format((to - from) % 4294967296)
    end
    local doneAt = GetGameTimer()
    logDev(('evidence timing %s: request->begin=%s begin->firstChunk=%s stream=%s chunks=%d lastChunk->finalize=%s finalize=%s total=%s')
        :format(
            tostring(capture.captureId),
            since(capture.requestedAt, capture.beganAt),
            since(capture.beganAt, capture.firstChunkAt),
            since(capture.firstChunkAt, capture.lastChunkAt),
            tonumber(capture.nextChunk) or 0,
            since(capture.lastChunkAt, capture.finalizeAt),
            since(capture.finalizeAt, doneAt),
            since(capture.requestedAt, doneAt)
        ))
end

local function requestBanEvidence(src, banRecord, captureId)
    if GetPlayerName(src) == nil or not gameplayProofEnabled then return nil end
    if pendingEvidenceCaptures[src] ~= nil then
        logDev('skipping overlapping evidence capture for ' .. tostring(src))
        return nil
    end
    local concurrentCaptures = 0
    for _ in pairs(pendingEvidenceCaptures) do
        concurrentCaptures = concurrentCaptures + 1
    end
    if concurrentCaptures >= WailsSessionSecurityPrivate.maxConcurrentEvidenceCaptures then
        logDev('skipping evidence capture: global capture limit reached')
        return nil
    end

    if type(banRecord) ~= 'table'
        or type(captureId) ~= 'string'
        or captureId:match('^%d+%-%d+%-%d+$') == nil
    then
        return nil
    end
    local capture = {
        captureId = captureId,
        promise = promise.new(),
        requestedAt = GetGameTimer(),
        beganAt = nil,
        firstChunkAt = nil,
        lastChunkAt = nil,
        finalizeAt = nil,
        playerName = banRecord.playerName,
        playerLicense = banRecord.playerLicense,
        detectionType = banRecord.detectionType,
        reason = banRecord.reason,
        phase = 'awaiting_begin',
        nextChunk = 0,
        base64Bytes = 0,
    }
    pendingEvidenceCaptures[src] = capture
    local windowOk, windowOpened = pcall(function()
        return ingress():wailsTransportSetEvidenceWindow(src, capture.captureId, true)
    end)
    if not windowOk or windowOpened ~= true then
        pendingEvidenceCaptures[src] = nil
        logDev('failed to open evidence transport window for ' .. tostring(src))
        return nil
    end
    if not sendSecureControl(src, 'evidence_capture', { captureId = capture.captureId }) then
        pendingEvidenceCaptures[src] = nil
        pcall(function()
            ingress():wailsTransportSetEvidenceWindow(src, capture.captureId, false)
        end)
        logDev('failed to send encrypted evidence capture request to ' .. tostring(src))
        return nil
    end

    SetTimeout(75000, function()
        local stillPending = pendingEvidenceCaptures[src] == capture
        pcall(function()
            ingress():wailsTransportSetEvidenceWindow(src, capture.captureId, false)
        end)
        if not stillPending then return end
        pendingEvidenceCaptures[src] = nil
        capture.promise:resolve(nil)
    end)

    local awaited = Citizen.Await(capture.promise)
    WailsSessionSecurityPrivate.logEvidenceTiming(capture)
    return awaited
end

local function reportAndBanPlayer(src, detectionType, reason, dropIfOffline, onDurable)
    src = tonumber(src)
    if not src or GetPlayerName(src) == nil then return end
    reason = sanitizeReason(reason)
    if WailsSessionSecurityPrivate.nonExemptibleDetections[detectionType] ~= true
        and detectionType ~= 'ExternalResource'
        and WailsSessionSecurityPrivate.admittedAt[src] == nil
    then
        logPlayerDev(src, ('gameplay detection before admission ignored: type=%s'):format(tostring(detectionType)))
        return
    end
    if detectionType == 'AntiVehicleModifications' then
        pcall(WailsSessionSecurityPrivate.sanitizeDetectedVehicle, src)
    end
    if detectionType == 'AntiCheatTamper' then
        pcall(sendSecureControl, src, 'tamper_enforce', {})
    end
    local playerName = GetPlayerName(src) or ('#' .. src)
    local notificationReason = detectionType == 'Manuell' and reason or tostring(detectionType)
    local notificationSent = false
    local configuredBanMessage = type(Wails.RuntimeSettings.BanMessage) == 'string'
        and Wails.RuntimeSettings.BanMessage or 'You have been banned from this server.'
    local function dropForDetection(currentDetectionType, action, dropMessage)
        if not notificationSent then
            notificationSent = true
            WailsSessionSecurityPrivate.notifyGameplayBypassHolders(action, playerName, notificationReason)
        end
        DropPlayer(src, dropMessage or (configuredBanMessage .. '\nReason: ' .. tostring(currentDetectionType)))
    end

    if Wails.RuntimeSettings.EnableBans ~= true
        and not WailsSessionSecurityPrivate.tamperKeepsBan(detectionType)
    then
        logPlayerWarn(src, ('kick-only detection: type=%s reason=%s'):format(
            tostring(detectionType),
            WailsSessionSecurityPrivate.boundedPublicDiagnostic(reason, 160)
        ))
        if detectionType == 'AntiReplicatedPlayerFlags' then
            pcall(WailsSessionSecurityPrivate.describeBanScene, src, detectionType, reason)
        end
        pcall(WailsSessionSecurityPrivate.logBanScriptContext, src, detectionType)
        if type(onDurable) == 'function' then
            local callbackOk, callbackError = pcall(onDurable, { kickOnly = true })
            if not callbackOk then logDev('kick-only detection callback failed: ' .. tostring(callbackError)) end
        end
        dropForDetection(detectionType, 'kick')
        return
    end

    local existingOperation = banInProgress[src]
    local operationPriority = detectionType == 'AntiCheatTamper' and 3
        or (dropIfOffline == true and 2 or 1)
    if existingOperation then
        if operationPriority > (existingOperation.priority or 1) then
            existingOperation.superseded = true
        else
            if existingOperation.durable == true and type(onDurable) == 'function' then
                local callbackOk, callbackError = pcall(
                    onDurable,
                    existingOperation.durableRecord
                )
                if not callbackOk then
                    logDev('durable ban callback failed: ' .. tostring(callbackError))
                end
            end
            return
        end
    end
    local connectionEpoch = WailsSessionSecurityPrivate.ensureConnectionEpoch(src)
    local operation = {
        detectionType = detectionType,
        priority = operationPriority,
        connectionEpoch = connectionEpoch,
        superseded = false,
        durable = false,
        durableRecord = nil,
    }
    banInProgress[src] = operation
    local function sameConnection()
        return not operation.superseded
            and banInProgress[src] == operation
            and WailsSessionSecurityPrivate.connectionEpochs[src] == connectionEpoch
            and GetPlayerName(src) ~= nil
    end
    local function markTerminal()
        if not sameConnection() then return false end
        local state = transportWatch[src]
        if state then state.banning = true end
        return true
    end
    local identifiers = Wails.GetPlayerSecurityIdentifiers(src, true)
    local banIdentifiers = {}
    local banIdentifierValues = {}
    local includeIpInBan = Wails.RuntimeSettings.BanIpAddress == true
    for _, identifier in ipairs(identifiers) do
        if includeIpInBan or identifier.type ~= 'IP' then
            banIdentifiers[#banIdentifiers + 1] = identifier
            banIdentifierValues[#banIdentifierValues + 1] = identifier.value
        end
    end

    local playerLicense = GetPlayerIdentifierByType(src, 'license') or ('unknown:' .. src)
    local banDurationDays = math.min(36500, math.max(0, math.floor(tonumber(Wails.RuntimeSettings.BanDuration) or 0)))
    local banExpiresAtUnix = banDurationDays > 0 and (os.time() + (banDurationDays * 86400)) or nil
    local banPipelineStartedAt = GetGameTimer()
    local banIsolatedAt = nil
    local function banLatency(from, to)
        if type(from) ~= 'number' then return 'n/a' end
        return ('%dms'):format(((to or GetGameTimer()) - from) % 4294967296)
    end
    pcall(WailsSessionSecurityPrivate.describeBanScene, src, detectionType, reason)
    pcall(WailsSessionSecurityPrivate.logBanScriptContext, src, detectionType)
    pushPlayerDevLog(src, 'warn', ('ban pipeline started: detectionType=%s'):format(tostring(detectionType)))
    flushPlayerDevLogBuffer(playerLicense)

    local banIsolation = placePlayerInSoloSession(src, BAN_SOLO_BUCKET_BASE, 'ban', 300)
    banIsolatedAt = GetGameTimer()
    WailsSessionSecurityPrivate.reviveRecentVictims(src)
    do
        local banPositionOk, banPositionState = pcall(Wails.GetTrustedPlayerState, src)
        if banPositionOk and banPositionState and banPositionState.position
            and Wails.RuntimeSettings.BanHologram ~= false
        then
            pcall(WailsSessionSecurityPrivate.broadcastBanHologram, src, banPositionState.position)
        end
    end
    local enforcedImmediately = not gameplayProofEnabled
        or detectionType == 'AntiCheatTamper'
        or not banIsolation.active

    local banRecord = {
        playerLicense = playerLicense,
        playerName = playerName,
        identifiers = identifiers,
        banIdentifiers = banIdentifiers,
        reason = reason,
        detectionType = detectionType,
        operationPriority = operationPriority,
        ruleVersion = WAILS_VERSION,
        expiresAtUnix = banExpiresAtUnix,
    }
    local staged
    staged, banRecord = queueOfflineBan(banRecord)
    if not staged or not banRecord then
        logPlayerWarn(src, ('ban could not be saved, player kicked instead: type=%s'):format(tostring(detectionType)))
        logDev('unsaved ban reason: ' .. WailsSessionSecurityPrivate.boundedPublicDiagnostic(reason, 160))
        for _, id in ipairs(banIdentifierValues) do
            WailsSessionSecurityPrivate.cacheBannedIdentifier(id, { category = detectionType })
        end
        if markTerminal() then
            dropForDetection(detectionType, 'kick')
        end
        return
    end
    local recordOwned = OFFLINE_STATE.claimRecord(banRecord, operation)
    local function releaseRecord()
        if recordOwned then
            OFFLINE_STATE.releaseRecord(banRecord, operation)
            recordOwned = false
        end
    end
    operation.durable = true
    operation.durableRecord = banRecord
    operation.banId = banRecord.banId
    if type(onDurable) == 'function' then
        local callbackOk, callbackError = pcall(onDurable, banRecord)
        if not callbackOk then
            logDev('durable ban callback failed: ' .. tostring(callbackError))
        end
    end

    if not recordOwned then
        for _, id in ipairs(banIdentifierValues) do
            WailsSessionSecurityPrivate.cacheBannedIdentifier(
                id,
                { category = banRecord.detectionType, banId = banRecord.banId }
            )
        end
        logDev('durable ban record already in flight; skipping duplicate remote work')
        if markTerminal() then
            dropForDetection(banRecord.detectionType, 'ban')
        end
        return
    end

    for _, id in ipairs(banIdentifierValues) do
        WailsSessionSecurityPrivate.cacheBannedIdentifier(
            id,
            { category = banRecord.detectionType, banId = banRecord.banId }
        )
    end
    if not enforcedImmediately
        and gameplayProofEnabled
        and banRecord.detectionType ~= 'AntiCheatTamper'
        and banRecord.evidenceUrl == nil
        and banRecord.evidenceCaptureId == nil
    then
        for attempt = 1, WailsSessionSecurityPrivate.maxEvidenceCaptureAttempts do
            local captureTimer = GetGameTimer() % 4294967296
            local captureIdOk, captureId = pcall(function()
                return ingress():wailsCreateEvidenceCaptureId(src, captureTimer)
            end)
            if not captureIdOk
                or type(captureId) ~= 'string'
                or #captureId > 96
                or captureId:match('^%d+%-%d+%-%d+$') == nil
            then
                captureId = nil
                logDev('failed to create a CSPRNG evidence capture id for ' .. tostring(src))
            end
            if captureId == nil then break end

            banRecord.evidenceCaptureId = captureId
            if not OFFLINE_STATE.persistSpool(banRecord) then
                banRecord.evidenceCaptureId = nil
                logDev('failed to stage local evidence reference for ' .. tostring(src))
                if markTerminal() then
                    dropForDetection(banRecord.detectionType, 'ban')
                end
                releaseRecord()
                return
            end

            local evidence = requestBanEvidence(src, banRecord, captureId)
            if operation.superseded then
                pcall(function()
                    ingress():wailsEvidenceAbort(captureId)
                    ingress():wailsEvidenceDeleteCached(captureId)
                end)
                releaseRecord()
                return
            end
            if evidence
                and evidence.cached == true
                and evidence.captureId == captureId
            then
                break
            end

            local retryable = type(evidence) == 'table' and evidence.retryable == true
            if not OFFLINE_STATE.clearEvidenceReference(
                banRecord,
                captureId,
                'client capture did not reach the local durable boundary'
            ) then
                if markTerminal() then
                    dropForDetection(banRecord.detectionType, 'ban')
                end
                releaseRecord()
                return
            end
            if not retryable
                or attempt >= WailsSessionSecurityPrivate.maxEvidenceCaptureAttempts
                or not sameConnection()
            then
                break
            end
            logPlayerWarn(src, ('Retrying gameplay evidence capture for %s (attempt %d/%d).'):format(
                tostring(src),
                attempt + 1,
                WailsSessionSecurityPrivate.maxEvidenceCaptureAttempts
            ))
            Wait(250)
        end
    end

    if operation.superseded then
        releaseRecord()
        return
    end

    if not enforcedImmediately then
        log(('^1BANNED^7 %s ^8|^7 %s ^8|^7 BAN-ID: %s'):format(
            playerName,
            banRecord.detectionType,
            banRecord.banId
        ))
        logDev(('ban latency: detect->isolated=%s detect->drop=%s'):format(
            banLatency(banPipelineStartedAt, banIsolatedAt),
            banLatency(banPipelineStartedAt)
        ))
        local shouldDrop = markTerminal()
        releaseRecord()
        CreateThread(function()
            Citizen.Wait(0)
            if ingress():wailsIsConnected() then flushOfflineBanQueue() end
        end)
        if shouldDrop then dropForDetection(banRecord.detectionType, 'ban') end
        return
    end

    if not ingress():wailsIsConnected() then
        log(('^1BANNED (offline, queued)^7 %s ^8|^7 %s ^8|^7 BAN-ID: %s'):format(
            playerName,
            banRecord.detectionType,
            banRecord.banId
        ))
        if markTerminal() then
            dropForDetection(banRecord.detectionType, 'ban')
        end
        releaseRecord()
        return
    end

    if enforcedImmediately then
        local encodeOk, payload = OFFLINE_STATE.encodeIngressBan(banRecord)
        if not encodeOk then
            logDev('failed to encode ban payload for ' .. tostring(src) .. ': ' .. tostring(payload))
            if markTerminal() then
                dropForDetection(banRecord.detectionType, 'ban')
            end
            releaseRecord()
            return
        end
        local requestId = newRequestId()
        local banPromise = promise.new()
        pendingRequests[requestId] = banPromise
        local exportOk, startError = pcall(function()
            ingress():wailsReportBan(payload, requestId)
        end)
        if exportOk then
            Citizen.SetTimeout(12000, function()
                if pendingRequests[requestId] then
                    pendingRequests[requestId] = nil
                    banPromise:resolve({ ok = false, error = 'timeout waiting for ingress.js result' })
                end
            end)
        else
            pendingRequests[requestId] = nil
            banPromise = nil
        end
        if not banPromise then
            logDev('failed to start ban report after immediate drop: ' .. tostring(startError))
            if markTerminal() then
                dropForDetection(banRecord.detectionType, 'ban')
            end
            releaseRecord()
            return
        end
        CreateThread(function()
            local result = Citizen.Await(banPromise)
            local resultData = OFFLINE_STATE.validBanAckData(result, banRecord.banId)
            if resultData then
                if not operation.superseded then
                    local removed, removeReason =
                        OFFLINE_STATE.removeDurableRecord(banRecord)
                    if removed then
                        local appealDiscordUrl = type(resultData.appealDiscordUrl) == 'string'
                            and #resultData.appealDiscordUrl <= 2048
                            and resultData.appealDiscordUrl
                            or nil
                        local cacheEntry = {
                            category = banRecord.detectionType,
                            banId = resultData.banId,
                            appealDiscordUrl = appealDiscordUrl,
                        }
                        for _, id in ipairs(banIdentifierValues) do
                            WailsSessionSecurityPrivate.cacheBannedIdentifier(id, cacheEntry)
                        end
                        log(('^1BANNED^7 %s ^8|^7 %s ^8|^7 BAN-ID: %s'):format(
                            playerName,
                            banRecord.detectionType,
                            banRecord.banId
                        ))
                        logDev(('ban latency: detect->isolated=%s detect->drop=%s'):format(
                            banLatency(banPipelineStartedAt, banIsolatedAt),
                            banLatency(banPipelineStartedAt)
                        ))
                    elseif removeReason ~= 'superseded' then
                        enterOfflineModeOrLockGate('durable ban acknowledgement could not be committed')
                    end
                end
            elseif type(result) == 'table' and result.ok == true then
                logDev('malformed ingress acknowledgement for immediate ban; keeping it queued')
                enterOfflineModeOrLockGate('malformed ban acknowledgement')
            else
                local resultError = type(result) == 'table' and result.error or 'unknown error'
                logDev('failed to report immediate ban to ingress-api: ' .. tostring(resultError))
                if OFFLINE_STATE.PERMANENT_UPLOAD_ERRORS[resultError] == true then
                    OFFLINE_STATE.abandonRejectedRecord(banRecord, resultError)
                end
            end
            releaseRecord()
        end)
        if markTerminal() then
            dropForDetection(
                banRecord.detectionType,
                'ban',
                ('Wails Anticheat: %s'):format(banRecord.detectionType)
            )
        end
        return
    end
end

function WailsSessionSecurityPrivate.stageDisconnectedBan(snapshot, detectionType, reason)
    if type(snapshot) ~= 'table'
        or type(snapshot.playerLicense) ~= 'string' or #snapshot.playerLicense < 1
        or type(snapshot.playerName) ~= 'string' or #snapshot.playerName < 1
        or type(snapshot.identifiers) ~= 'table'
    then
        return false
    end
    local banIdentifiers = {}
    local identifierValues = {}
    for _, identifier in ipairs(snapshot.identifiers) do
        if type(identifier) == 'table' and type(identifier.value) == 'string'
            and (Wails.RuntimeSettings.BanIpAddress == true or identifier.type ~= 'IP')
        then
            banIdentifiers[#banIdentifiers + 1] = identifier
            identifierValues[#identifierValues + 1] = identifier.value
        end
    end
    if #banIdentifiers == 0 then return false end
    local banDurationDays = math.min(
        36500,
        math.max(0, math.floor(tonumber(Wails.RuntimeSettings.BanDuration) or 0))
    )
    local record = {
        playerLicense = snapshot.playerLicense,
        playerName = snapshot.playerName,
        identifiers = snapshot.identifiers,
        banIdentifiers = banIdentifiers,
        reason = sanitizeReason(reason),
        detectionType = detectionType,
        operationPriority = 1,
        ruleVersion = WAILS_VERSION,
        expiresAtUnix = banDurationDays > 0 and (os.time() + (banDurationDays * 86400)) or nil,
    }
    local staged, durableRecord = queueOfflineBan(record)
    if not staged or not durableRecord then return false end
    for _, identifierValue in ipairs(identifierValues) do
        WailsSessionSecurityPrivate.cacheBannedIdentifier(
            identifierValue,
            { category = detectionType, banId = durableRecord.banId }
        )
    end
    CreateThread(function()
        if ingress():wailsIsConnected() then flushOfflineBanQueue() end
    end)
    return true
end

local function disconnectForTransportProtocolFault(src, state, reason)
    if not state or state.banning then return end
    logPlayerDev(src, 'replacing malformed secure transport session: ' .. tostring(reason))
    WailsSessionSecurityPrivate.disconnectClientSession(
        src,
        '[WailsAC]\nSecure client transport failed.\nPlease reconnect.'
    )
end

local function makeHeartbeatWebrtcProbeId(src)
    return ('hb-%d-%d-%d'):format(src, os.time() * 1000, math.random(100000, 999999))
end

local function startHeartbeatWebrtcProbe(src, heartbeatAt)
    local existing = heartbeatWebrtcProbes[src]
    if existing and existing.heartbeatAt == heartbeatAt then return existing end
    if GetPlayerName(src) == nil then return nil end

    local playerLicense = GetPlayerIdentifierByType(src, 'license')
    local connectionEpoch = WailsSessionSecurityPrivate.connectionEpochs[src]
    if type(playerLicense) ~= 'string' or #playerLicense < 1 or not connectionEpoch then return nil end
    local now = os.time() * 1000
    local probe = {
        probeId = makeHeartbeatWebrtcProbeId(src),
        playerLicense = playerLicense,
        connectionEpoch = connectionEpoch,
        resourceBootId = WailsSessionSecurityPrivate.resourceBootId,
        heartbeatAt = heartbeatAt,
        deadlineAt = now + WailsSessionSecurityPrivate.webrtcHeartbeatProbeTimeoutMs,
        streamId = nil,
        healthChecks = 0,
        firstHealthAt = nil,
    }
    heartbeatWebrtcProbes[src] = probe

    CreateThread(function()
        local payload = json.encode({
            playerId = src,
            playerLicense = probe.playerLicense,
            connectionEpoch = probe.connectionEpoch,
            resourceBootId = probe.resourceBootId,
            probeId = probe.probeId,
        })
        local result = callIngress(
            function(payloadJson, requestId)
                ingress():wailsRequestHeartbeatWebrtcProbe(payloadJson, requestId)
            end,
            10000,
            payload
        )
        if heartbeatWebrtcProbes[src] == probe and not result.ok then
            logDev(('heartbeat WebRTC probe request failed for %s: %s'):format(
                tostring(src), tostring(result.error or 'unknown error')
            ))
        end
    end)

    return probe
end

local function handleHeartbeatWebrtcProbeHealth(src, data)
    local probe = heartbeatWebrtcProbes[src]
    if not probe or type(data) ~= 'table' then return end
    if WailsSessionSecurityPrivate.connectionEpochs[src] ~= probe.connectionEpoch
        or GetPlayerIdentifierByType(src, 'license') ~= probe.playerLicense
    then
        heartbeatWebrtcProbes[src] = nil
        return
    end
    if type(data.probeId) ~= 'string' or data.probeId ~= probe.probeId then return end
    if type(data.streamId) ~= 'string' or data.streamId ~= probe.streamId then return end

    local sequence = tonumber(data.sequence)
    if not sequence or sequence % 1 ~= 0 then return end
    local now = os.time() * 1000
    if now > probe.deadlineAt then return end

    if sequence == 1 and probe.healthChecks == 0 then
        probe.healthChecks = 1
        probe.firstHealthAt = now
        return
    end
    if sequence ~= WailsSessionSecurityPrivate.webrtcHeartbeatProbeRequiredHealthChecks
        or probe.healthChecks ~=
            WailsSessionSecurityPrivate.webrtcHeartbeatProbeRequiredHealthChecks - 1
        or not probe.firstHealthAt
        or now - probe.firstHealthAt < WailsSessionSecurityPrivate.webrtcHeartbeatProbeMinGapMs
    then
        return
    end

    probe.healthChecks = WailsSessionSecurityPrivate.webrtcHeartbeatProbeRequiredHealthChecks
    if heartbeatLastSeenAt[src] == probe.heartbeatAt and GetPlayerName(src) ~= nil then
        heartbeatWebrtcProbes[src] = nil
        heartbeatLastSeenAt[src] = nil
        heartbeatMissPending[src] = nil
        WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC] Client liveness channels desynchronized. Please reconnect.'
        )
    end
end

local function handleSecureTransportReady(src)
    local state = transportWatch[src]
    if not state or state.banning then return end
    WailsSessionSecurityPrivate.noteBootstrapWatchdogTick(GetGameTimer())
    if not state.ready then
        state.ready = true
        state.initDeadline = 0
        WailsSessionSecurityPrivate.logBootstrapStage(
            src,
            state,
            'transport_ready',
            ('hitch_grace_used_ms=%d'):format(tonumber(state.bootstrapHitchGraceUsedMs) or 0)
        )
        logDev(('secure transport ready for %s'):format(GetPlayerName(src) or ('#' .. tostring(src))))
    end
    WailsSessionSecurityPrivate.pushDetectionConfig(src)
    WailsSessionSecurityPrivate.pushGameplayProof(src)
    pcall(WailsSessionSecurityPrivate.pushAntiEsp, src)
    if state.spawnIsolation then
        sendSecureControl(src, 'session_gate', {
            phase = Wails.RuntimeSettings.WailsConnectionLogs == false and 'hidden' or 'loading',
            admitted = false,
        })
    end
end

-- 13 bit float limbs on purpose, 26 bit int limbs cant be checked in fengari
-- the poly functions are VM(NONE): no secrets in them, hot path. dont virtualize
local POLY_LIMB_BITS = 13
local POLY_LIMB_SIZE = 2 ^ POLY_LIMB_BITS
local POLY_NUM_LIMBS = 10
local POLY_P_LIMBS = {
    POLY_LIMB_SIZE - 5, POLY_LIMB_SIZE - 1, POLY_LIMB_SIZE - 1, POLY_LIMB_SIZE - 1, POLY_LIMB_SIZE - 1,
    POLY_LIMB_SIZE - 1, POLY_LIMB_SIZE - 1, POLY_LIMB_SIZE - 1, POLY_LIMB_SIZE - 1, POLY_LIMB_SIZE - 1,
}

local polyBytesToLimbs = function(limbs, data, first, last, addPadBit) LPH_ATTRIBUTES(VM(NONE))
    local floor, byte = math.floor, string.byte
    local limbSize, limbBits, numLimbs = POLY_LIMB_SIZE, POLY_LIMB_BITS, POLY_NUM_LIMBS
    if last - first == 15 then
        local b1, b2, b3, b4, b5, b6, b7, b8, b9, b10, b11, b12, b13, b14, b15, b16 =
            byte(data, first, last)
        local w0 = b1 + b2 * 256.0 + b3 * 65536.0 + b4 * 16777216.0
        local w1 = b5 + b6 * 256.0 + b7 * 65536.0 + b8 * 16777216.0
        local w2 = b9 + b10 * 256.0 + b11 * 65536.0 + b12 * 16777216.0
        local w3 = b13 + b14 * 256.0 + b15 * 65536.0 + b16 * 16777216.0
        limbs[1] = w0 % 8192.0
        limbs[2] = floor(w0 / 8192.0) % 8192.0
        limbs[3] = floor(w0 / 67108864.0) + (w1 % 128.0) * 64.0
        limbs[4] = floor(w1 / 128.0) % 8192.0
        limbs[5] = floor(w1 / 1048576.0) + (w2 % 2.0) * 4096.0
        limbs[6] = floor(w2 / 2.0) % 8192.0
        limbs[7] = floor(w2 / 16384.0) % 8192.0
        limbs[8] = floor(w2 / 134217728.0) + (w3 % 256.0) * 32.0
        limbs[9] = floor(w3 / 256.0) % 8192.0
        limbs[10] = floor(w3 / 2097152.0) + (addPadBit and 2048.0 or 0.0)
        return limbs
    end
    for i = 1, numLimbs do limbs[i] = 0 end
    local bitBuffer, bitCount, limbIndex = 0, 0, 1
    for i = first, last do
        bitBuffer = bitBuffer + byte(data, i) * (2 ^ bitCount)
        bitCount = bitCount + 8
        while bitCount >= limbBits and limbIndex <= numLimbs do
            limbs[limbIndex] = bitBuffer % limbSize
            bitBuffer = floor(bitBuffer / limbSize)
            bitCount = bitCount - limbBits
            limbIndex = limbIndex + 1
        end
    end
    if addPadBit then
        bitBuffer = bitBuffer + (2 ^ bitCount)
        bitCount = bitCount + 1
        while bitCount >= limbBits and limbIndex <= numLimbs do
            limbs[limbIndex] = bitBuffer % limbSize
            bitBuffer = floor(bitBuffer / limbSize)
            bitCount = bitCount - limbBits
            limbIndex = limbIndex + 1
        end
    end
    if bitCount > 0 and limbIndex <= numLimbs then
        limbs[limbIndex] = bitBuffer % limbSize
    end
    return limbs
end

local polyLimbsToBytes16 = function(limbs) LPH_ATTRIBUTES(VM(NONE))
    local bytes = {}
    local bitBuffer, bitCount, byteIndex = 0, 0, 1
    for i = 1, POLY_NUM_LIMBS do
        bitBuffer = bitBuffer + limbs[i] * (2 ^ bitCount)
        bitCount = bitCount + POLY_LIMB_BITS
        while bitCount >= 8 and byteIndex <= 16 do
            bytes[byteIndex] = bitBuffer % 256
            bitBuffer = math.floor(bitBuffer / 256)
            bitCount = bitCount - 8
            byteIndex = byteIndex + 1
        end
    end
    while byteIndex <= 16 do
        bytes[byteIndex] = 0
        byteIndex = byteIndex + 1
    end
    return string.char(
        bytes[1], bytes[2], bytes[3], bytes[4], bytes[5], bytes[6], bytes[7], bytes[8],
        bytes[9], bytes[10], bytes[11], bytes[12], bytes[13], bytes[14], bytes[15], bytes[16]
    )
end

local polyClampR = function(rBytes) LPH_ATTRIBUTES(VM(NONE))
    local b1, b2, b3, b4, b5, b6, b7, b8, b9, b10, b11, b12, b13, b14, b15, b16 =
        string.byte(rBytes, 1, 16)
    b4 = b4 % 16
    b8 = b8 % 16
    b12 = b12 % 16
    b16 = b16 % 16
    b5 = b5 - (b5 % 4)
    b9 = b9 - (b9 % 4)
    b13 = b13 - (b13 % 4)
    return string.char(b1, b2, b3, b4, b5, b6, b7, b8, b9, b10, b11, b12, b13, b14, b15, b16)
end

local polyBlock = function(h, blockLimbs, d, out,
                                             r1, r2, r3, r4, r5, r6, r7, r8, r9, r10) LPH_ATTRIBUTES(VM(NONE))
    local floor = math.floor
    local limbSize, numLimbs = POLY_LIMB_SIZE, POLY_NUM_LIMBS
    local h1, h2, h3, h4, h5 = h[1] + blockLimbs[1], h[2] + blockLimbs[2], h[3] + blockLimbs[3],
        h[4] + blockLimbs[4], h[5] + blockLimbs[5]
    local h6, h7, h8, h9, h10 = h[6] + blockLimbs[6], h[7] + blockLimbs[7], h[8] + blockLimbs[8],
        h[9] + blockLimbs[9], h[10] + blockLimbs[10]
    local s2, s3, s4, s5 = r2 * 5, r3 * 5, r4 * 5, r5 * 5
    local s6, s7, s8, s9, s10 = r6 * 5, r7 * 5, r8 * 5, r9 * 5, r10 * 5
    local d0 = h1*r1  + h2*s10 + h3*s9  + h4*s8  + h5*s7  + h6*s6  + h7*s5  + h8*s4  + h9*s3  + h10*s2
    local d1 = h1*r2  + h2*r1  + h3*s10 + h4*s9  + h5*s8  + h6*s7  + h7*s6  + h8*s5  + h9*s4  + h10*s3
    local d2 = h1*r3  + h2*r2  + h3*r1  + h4*s10 + h5*s9  + h6*s8  + h7*s7  + h8*s6  + h9*s5  + h10*s4
    local d3 = h1*r4  + h2*r3  + h3*r2  + h4*r1  + h5*s10 + h6*s9  + h7*s8  + h8*s7  + h9*s6  + h10*s5
    local d4 = h1*r5  + h2*r4  + h3*r3  + h4*r2  + h5*r1  + h6*s10 + h7*s9  + h8*s8  + h9*s7  + h10*s6
    local d5 = h1*r6  + h2*r5  + h3*r4  + h4*r3  + h5*r2  + h6*r1  + h7*s10 + h8*s9  + h9*s8  + h10*s7
    local d6 = h1*r7  + h2*r6  + h3*r5  + h4*r4  + h5*r3  + h6*r2  + h7*r1  + h8*s10 + h9*s9  + h10*s8
    local d7 = h1*r8  + h2*r7  + h3*r6  + h4*r5  + h5*r4  + h6*r3  + h7*r2  + h8*r1  + h9*s10 + h10*s9
    local d8 = h1*r9  + h2*r8  + h3*r7  + h4*r6  + h5*r5  + h6*r4  + h7*r3  + h8*r2  + h9*r1  + h10*s10
    local d9 = h1*r10 + h2*r9  + h3*r8  + h4*r7  + h5*r6  + h6*r5  + h7*r4  + h8*r3  + h9*r2  + h10*r1

    local carry = 0
    local v = d0 + carry
    out[1] = v % limbSize; carry = floor(v / limbSize)
    v = d1 + carry; out[2] = v % limbSize; carry = floor(v / limbSize)
    v = d2 + carry; out[3] = v % limbSize; carry = floor(v / limbSize)
    v = d3 + carry; out[4] = v % limbSize; carry = floor(v / limbSize)
    v = d4 + carry; out[5] = v % limbSize; carry = floor(v / limbSize)
    v = d5 + carry; out[6] = v % limbSize; carry = floor(v / limbSize)
    v = d6 + carry; out[7] = v % limbSize; carry = floor(v / limbSize)
    v = d7 + carry; out[8] = v % limbSize; carry = floor(v / limbSize)
    v = d8 + carry; out[9] = v % limbSize; carry = floor(v / limbSize)
    v = d9 + carry; out[10] = v % limbSize; carry = floor(v / limbSize)
    while carry > 0 do
        local v = out[1] + carry * 5
        out[1] = v % limbSize
        carry = floor(v / limbSize)
        local idx = 2
        while carry > 0 and idx <= numLimbs do
            local v2 = out[idx] + carry
            out[idx] = v2 % limbSize
            carry = floor(v2 / limbSize)
            idx = idx + 1
        end
    end
    return out
end

local polyLimbsGE = function(a, b) LPH_ATTRIBUTES(VM(NONE))
    for i = POLY_NUM_LIMBS, 1, -1 do
        if a[i] > b[i] then return true end
        if a[i] < b[i] then return false end
    end
    return true
end

local polyLimbsSub = function(a, b) LPH_ATTRIBUTES(VM(NONE))
    local out = {}
    local borrow = 0
    for i = 1, POLY_NUM_LIMBS do
        local v = a[i] - b[i] - borrow
        if v < 0 then v = v + POLY_LIMB_SIZE; borrow = 1 else borrow = 0 end
        out[i] = v
    end
    return out
end

local poly1305Mac = function(msg, otk) LPH_ATTRIBUTES(VM(NONE))
    local floor, byte, char = math.floor, string.byte, string.char
    local rLimbs, blockLimbs = {}, {}
    local scratchD, scratchOut = {}, {}
    polyBytesToLimbs(rLimbs, polyClampR(otk:sub(1, 16)), 1, 16, false)
    local r1, r2, r3, r4, r5 = rLimbs[1], rLimbs[2], rLimbs[3], rLimbs[4], rLimbs[5]
    local r6, r7, r8, r9, r10 = rLimbs[6], rLimbs[7], rLimbs[8], rLimbs[9], rLimbs[10]
    local s = otk:sub(17, 32)

    local h = {}
    for i = 1, POLY_NUM_LIMBS do h[i] = 0 end

    local pos, n = 1, #msg
    while pos <= n do
        local last = pos + math.min(16, n - pos + 1) - 1
        polyBytesToLimbs(blockLimbs, msg, pos, last, true)
        h, scratchOut = polyBlock(h, blockLimbs, scratchD, scratchOut,
            r1, r2, r3, r4, r5, r6, r7, r8, r9, r10), h
        pos = last + 1
    end

    if polyLimbsGE(h, POLY_P_LIMBS) then h = polyLimbsSub(h, POLY_P_LIMBS) end
    h[POLY_NUM_LIMBS] = h[POLY_NUM_LIMBS] % 2048

    local hBytes = polyLimbsToBytes16(h)
    local h1, h2, h3, h4, h5, h6, h7, h8, h9, h10, h11, h12, h13, h14, h15, h16 =
        byte(hBytes, 1, 16)
    local s1, s2, s3, s4, s5, s6, s7, s8, s9, s10, s11, s12, s13, s14, s15, s16 =
        byte(s, 1, 16)
    local sum, carry
    sum = h1 + s1;           local m1 = sum % 256;  carry = floor(sum / 256)
    sum = h2 + s2 + carry;   local m2 = sum % 256;  carry = floor(sum / 256)
    sum = h3 + s3 + carry;   local m3 = sum % 256;  carry = floor(sum / 256)
    sum = h4 + s4 + carry;   local m4 = sum % 256;  carry = floor(sum / 256)
    sum = h5 + s5 + carry;   local m5 = sum % 256;  carry = floor(sum / 256)
    sum = h6 + s6 + carry;   local m6 = sum % 256;  carry = floor(sum / 256)
    sum = h7 + s7 + carry;   local m7 = sum % 256;  carry = floor(sum / 256)
    sum = h8 + s8 + carry;   local m8 = sum % 256;  carry = floor(sum / 256)
    sum = h9 + s9 + carry;   local m9 = sum % 256;  carry = floor(sum / 256)
    sum = h10 + s10 + carry; local m10 = sum % 256; carry = floor(sum / 256)
    sum = h11 + s11 + carry; local m11 = sum % 256; carry = floor(sum / 256)
    sum = h12 + s12 + carry; local m12 = sum % 256; carry = floor(sum / 256)
    sum = h13 + s13 + carry; local m13 = sum % 256; carry = floor(sum / 256)
    sum = h14 + s14 + carry; local m14 = sum % 256; carry = floor(sum / 256)
    sum = h15 + s15 + carry; local m15 = sum % 256; carry = floor(sum / 256)
    sum = h16 + s16 + carry; local m16 = sum % 256
    return char(m1, m2, m3, m4, m5, m6, m7, m8, m9, m10, m11, m12, m13, m14, m15, m16)
end

local function heartbeatKeyForCounter(src, counter)
    local batch = heartbeatKeyBatches[src]
    if not batch then return nil end
    local index = counter - batch.startCounter
    if index < 1 or index > #batch.keys then return nil end
    return batch.keys[index]
end

local function maybeRefillHeartbeatKeys(src, batch, counter)
    if not batch then return end
    local now = GetGameTimer()
    local pending = batch.pendingRefill
    if pending then
        if counter >= pending.firstCounter then
            batch.pendingRefill = nil
        else
            local resendElapsed = WailsSessionSecurityPrivate.timerElapsed(now, pending.lastSentAt)
            if resendElapsed >= 5000 then
                TriggerClientEvent(
                    HEARTBEAT_KEY_REFILL_EVENT,
                    src,
                    sessionTokens[src],
                    pending.firstCounter,
                    pending.json
                )
                pending.lastSentAt = now
            end
            return
        end
    end

    local index = counter - batch.startCounter
    local remaining = #batch.keys - index
    if remaining >= HEARTBEAT_KEY_REFILL_THRESHOLD then return end

    local attemptElapsed = batch.refillAttemptAt
        and WailsSessionSecurityPrivate.timerElapsed(now, batch.refillAttemptAt)
        or nil
    if attemptElapsed and attemptElapsed < 10000 then return end
    batch.refillAttemptAt = now

    local callOk, refillJson = pcall(function()
        return ingress():wailsHeartbeatKeyRefill(src)
    end)
    if not callOk or type(refillJson) ~= 'string' then
        logDev('failed to refill heartbeat key batch for ' .. tostring(src))
        return
    end

    local rawKeys = decodeHeartbeatKeyBatchJson(refillJson)
    if not rawKeys then
        logDev('malformed heartbeat key refill entry for ' .. tostring(src))
        return
    end
    local keyCount = #batch.keys
    local firstCounter = batch.startCounter + keyCount + 1
    for i = 1, #rawKeys do
        batch.keys[keyCount + i] = rawKeys[i]
    end
    local consumed = counter - batch.startCounter
    if consumed >= 256 then
        local compacted = {}
        for i = consumed + 1, #batch.keys do
            compacted[#compacted + 1] = batch.keys[i]
        end
        batch.keys = compacted
        batch.startCounter = batch.startCounter + consumed
    end
    batch.pendingRefill = {
        firstCounter = firstCounter,
        json = refillJson,
        lastSentAt = now,
    }
    TriggerClientEvent(HEARTBEAT_KEY_REFILL_EVENT, src, sessionTokens[src], firstCounter, refillJson)
end

local function normalizeDetectionReportId(reportId)
    if type(reportId) ~= 'string' or #reportId == 0 or #reportId > 20 or reportId:find('%D') then
        return nil
    end
    return reportId
end

local function markReceivedDetectionReportId(src, reportId)
    reportId = normalizeDetectionReportId(reportId)
    if not reportId then return nil end

    local state = receivedDetectionReportIds[src]
    if not state then
        state = { ids = {}, order = {}, ackWitnessCounts = {} }
        receivedDetectionReportIds[src] = state
    end
    state.ackWitnessCounts = state.ackWitnessCounts or {}
    if not state.ids[reportId] then
        state.ids[reportId] = true
        state.order[#state.order + 1] = reportId
        while #state.order > WailsSessionSecurityPrivate.maxReceivedDetectionReportIds do
            local removed = table.remove(state.order, 1)
            if removed then
                state.ids[removed] = nil
                state.ackWitnessCounts[removed] = nil
                if state.healthRefillReports then state.healthRefillReports[removed] = nil end
            end
        end
    end

    return reportId
end

function WailsSessionSecurityPrivate.healthRefillReportKey(detectionType, reason)
    if detectionType ~= 'AntiInfiniteRefill' or type(reason) ~= 'string' or #reason > 128 then return nil end
    local delta = tonumber(reason:match('^Player tried to use infinite refill %(V80%): (%d+)$')
        or reason:match('^Player%?tried%?to%?use%?infinite%?refill%?%(V80%):%?(%d+)$'))
    if not delta or delta ~= math.floor(delta) or delta < 40 or delta > 200 then return nil end
    return ('health-refill:%d'):format(delta)
end

local function acknowledgeDurableDetectionReport(src, reportId, detectionType, reason, reportRevision)
    reportId = normalizeDetectionReportId(reportId)
    if not reportId then return false end
    local state = receivedDetectionReportIds[src]
    local alreadyReceived = state and state.ids[reportId] == true
    reportId = markReceivedDetectionReportId(src, reportId)
    if not reportId then return false end
    local canonicalReason = WailsSessionSecurityPrivate.healthRefillReportKey(detectionType, reason)
    if canonicalReason and not alreadyReceived and type(reportRevision) == 'number'
        and reportRevision == math.floor(reportRevision) and reportRevision >= 1 and reportRevision <= 1000000000000
    then
        state = receivedDetectionReportIds[src]
        state.healthRefillReports = state.healthRefillReports or {}
        state.healthRefillReports[reportId] = { canonicalReason = canonicalReason, revision = reportRevision }
    end
    TriggerClientEvent('wails:detection-report:ack', src, sessionTokens[src], reportId)
    return true
end

local function hasReceivedDetectionReportId(src, reportId)
    reportId = normalizeDetectionReportId(reportId)
    local state = reportId and receivedDetectionReportIds[src] or nil
    return state ~= nil and state.ids[reportId] == true
end

function WailsSessionSecurityPrivate.suppressInstalledHealthRefillReport(
    src, detectionType, reason, reportId, reportRevision
)
    local canonicalReason = WailsSessionSecurityPrivate.healthRefillReportKey(detectionType, reason)
    if not canonicalReason then return false end
    reportId = normalizeDetectionReportId(reportId)
    if not reportId or type(reportRevision) ~= 'number' or reportRevision ~= math.floor(reportRevision)
        or reportRevision < 1 or reportRevision > 1000000000000
    then
        return false
    end
    local state = receivedDetectionReportIds[src]
    if state and state.ids[reportId] then
        local previous = state.healthRefillReports and state.healthRefillReports[reportId]
        if not previous or previous.canonicalReason ~= canonicalReason or previous.revision ~= reportRevision then
            return false
        end
        return acknowledgeDurableDetectionReport(src, reportId)
    end
    if not WailsSessionSecurityPrivate.consumeClientHealthRefillWitness(src) then return false end
    return acknowledgeDurableDetectionReport(src, reportId, detectionType, reason, reportRevision)
end

WailsSessionSecurityPrivate.recordAdmissionFailure = function(license)
    if type(license) ~= 'string' or license == '' then return end
    local limits = WailsSessionSecurityPrivate.admissionLoopLimits
    local log = WailsSessionSecurityPrivate.admissionFailureLog
    local now = GetGameTimer()
    local entry = log[license]
    if not entry
        or WailsSessionSecurityPrivate.timerElapsed(now, entry.windowStartAt) > limits.failureWindowMs
    then
        entry = { count = 0, windowStartAt = now, cooldownUntil = nil }
        log[license] = entry
    end
    entry.count = entry.count + 1
    if entry.count >= limits.failureThreshold then
        entry.cooldownUntil = now + limits.cooldownMs
        entry.count = 0
        entry.windowStartAt = now
    end
end

WailsSessionSecurityPrivate.clearAdmissionFailures = function(license)
    if type(license) == 'string' and license ~= '' then
        WailsSessionSecurityPrivate.admissionFailureLog[license] = nil
    end
end

WailsSessionSecurityPrivate.admissionCoolingDown = function(license)
    if type(license) ~= 'string' or license == '' then return false end
    local entry = WailsSessionSecurityPrivate.admissionFailureLog[license]
    if not entry or not entry.cooldownUntil then return false end
    if WailsSessionSecurityPrivate.timerReached(GetGameTimer(), entry.cooldownUntil) then
        entry.cooldownUntil = nil
        return false
    end
    return true
end

WailsSessionSecurityPrivate.disconnectClientSession = function(src, message)
    local liveness = crossChannelLiveness[src]
    if not liveness or not liveness.clientReadyIssued then
        WailsSessionSecurityPrivate.recordAdmissionFailure(GetPlayerIdentifierByType(src, 'license'))
    else
        pcall(WailsSessionSecurityPrivate.notePostReadyKick, GetPlayerIdentifierByType(src, 'license'), message)
    end
    pcall(WailsSessionSecurityPrivate.noteMaskedTamper, src, message)
    local isolated = heartbeatContainment.isolate(src)
    local state = transportWatch[src]
    if state then
        state.banning = true
        if not isolated then state.isolationFailed = true end
    end
    heartbeatLastSeenAt[src] = nil
    heartbeatMissPending[src] = nil
    DropPlayer(src, message or '[WailsAC]\nClient protection failed.\nPlease reconnect.')
    return false
end

WailsSessionSecurityPrivate.provenClientTamperContexts = {
    ['chunk-environment-upvalue'] = true,
    ['global-environment-metatable'] = true,
    ['global-environment-slot'] = true,
    ['wails-private-state-leak'] = true,
    ['public-native-backing'] = true,
    ['public-native-extra'] = true,
    ['global-native-slot'] = true,
    ['dynamic-native-slot'] = true,
    ['global-library-slot'] = true,
    ['global-library-member'] = true,
    ['global-library-extra'] = true,
    ['library-public-backing'] = true,
    ['library-public-extra'] = true,
    ['library-shadow'] = true,
    ['native-proxy-metatable'] = true,
    ['library-proxy-metatable'] = true,
    ['string-metatable'] = true,
    ['transport-proxy-metatable'] = true,
    ['detection-config-metatable'] = true,
    ['citizen-metatable'] = true,
    ['wails-native-slot'] = true,
    ['native-shadow'] = true,
    ['wails-api-slot'] = true,
    ['transport-shadow'] = true,
    ['wails-functions-shadow'] = true,
    ['detection-config-shadow'] = true,
    ['detection-config-public-backing'] = true,
    ['detection-config-public-extra'] = true,
    ['wails-metatable'] = true,
    ['wails-metatable-field'] = true,
    ['native-exec-shadow'] = true,
    ['citizen-member-shadow'] = true,
    ['debug-member-shadow'] = true,
    ['closure-upvalue'] = true,
    ['detection-config-upvalue'] = true,
    ['state-bag-token-write'] = true,
    ['debug-hook'] = true,
}

WailsSessionSecurityPrivate.classifyClientTamperSummary = function(summary)
    if type(summary) ~= 'string' or summary == '' or #summary > 220 then
        return false, nil
    end
    for finding in summary:gmatch('[^,]+') do
        local context, detail = finding:match('^([%w%-]+):(.*)$')
        if context == 'debug-private-reference' and detail == 'identity' then
            return true, finding
        end
        if context and WailsSessionSecurityPrivate.provenClientTamperContexts[context] == true then
            return true, finding
        end
    end
    return false, nil
end

WailsSessionSecurityPrivate.enforceAuthenticatedClientTamper = function(src, summary, carrier)
    local proven, evidence = WailsSessionSecurityPrivate.classifyClientTamperSummary(summary)
    if not proven then
        logPlayerWarn(
            src,
            ('disconnecting %s after inconclusive client integrity finding via %s: %s'):format(
                tostring(src),
                tostring(carrier),
                tostring(summary)
            )
        )
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nClient protection reported an incompatible or unsafe runtime state.\nPlease reconnect.'
        )
    end

    logPlayerWarn(
        src,
        ('banning %s for client integrity finding via %s: %s (full authenticated summary: %s)'):format(
            tostring(src),
            tostring(carrier),
            tostring(evidence),
            tostring(summary)
        )
    )
    reportAndBanPlayer(
        src,
        'AntiCheatTamper',
        'Player tried to tamper the anticheat (V172)',
        true
    )
    return false
end

local function handleHeartbeatDetectionReportWitness(src, reportWitness)
    if reportWitness == '-' then return true end
    if type(reportWitness) ~= 'string' or #reportWitness > 180 then
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nMalformed heartbeat report witness.\nPlease reconnect.'
        )
    end

    local reportId, revisionPart, detectionType, reason =
        reportWitness:match('^(%d+),(%d+),([^,]+),([^,]*)$')
    local reportRevision = tonumber(revisionPart)
    if not reportId
        or #reportId > 20
        or not reportRevision
        or reportRevision ~= math.floor(reportRevision)
        or reportRevision < 1
        or reportRevision > 1000000000000
        or #detectionType > 64
        or #reason > 128
    then
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nMalformed heartbeat report witness.\nPlease reconnect.'
        )
    end

    local receivedState = receivedDetectionReportIds[src]
    local healthRefillReplay = receivedState and receivedState.healthRefillReports
        and receivedState.healthRefillReports[reportId]
    if hasReceivedDetectionReportId(src, reportId) and not healthRefillReplay
        and not WailsSessionSecurityPrivate.healthRefillReportKey(detectionType, reason)
    then
        local reportState = receivedDetectionReportIds[src]
        reportState.ackWitnessCounts = reportState.ackWitnessCounts or {}
        reportState.ackWitnessCounts[reportId] = (reportState.ackWitnessCounts[reportId] or 0) + 1
        TriggerClientEvent('wails:detection-report:ack', src, sessionTokens[src], reportId)
        if reportState.ackWitnessCounts[reportId] >= 5 then
            return WailsSessionSecurityPrivate.disconnectClientSession(
                src,
                '[WailsAC]\nClient protection acknowledgement stalled.\nPlease reconnect.'
            )
        end
        return true
    end

    local reasonText = reason ~= '' and reason or 'no-reason'
    if detectionType == 'AntiCheatTamper' then
        logPlayerDev(
            src,
            ('disconnecting %s after legacy heartbeat AntiCheatTamper report: %s'):format(
                tostring(src),
                reasonText
            )
        )
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nClient protection reported an unsafe runtime state.\nPlease reconnect.'
        )
    end

    if reportRevision > WailsSessionSecurityPrivate.detectionConfigRevision then
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nClient protection policy is invalid.\nPlease reconnect.'
        )
    end
    local reportConfig = WailsSessionSecurityPrivate.resolveDetectionConfig(
        reportRevision,
        detectionConfig
    )
    if not reportConfig then
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nClient protection policy changed during a report.\nPlease reconnect.'
        )
    end
    local alwaysOnReport = WailsSessionSecurityPrivate.isAlwaysOnClientReport(detectionType)
    local readyState = crossChannelLiveness[src]
    if not readyState
        or readyState.clientReadyIssued ~= true
        or type(detectionType) ~= 'string'
        or (not alwaysOnReport and reportConfig[detectionType] ~= true)
    then
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nInvalid heartbeat report witness.\nPlease reconnect.'
        )
    end

    if healthRefillReplay and healthRefillReplay.revision == reportRevision
        and healthRefillReplay.canonicalReason == WailsSessionSecurityPrivate.healthRefillReportKey(detectionType, reason)
    then
        receivedState.ackWitnessCounts[reportId] = (receivedState.ackWitnessCounts[reportId] or 0) + 1
        if receivedState.ackWitnessCounts[reportId] >= 5 then
            acknowledgeDurableDetectionReport(src, reportId)
            return WailsSessionSecurityPrivate.disconnectClientSession(
                src,
                '[WailsAC]\nClient protection acknowledgement stalled.\nPlease reconnect.'
            )
        end
    end

    if WailsSessionSecurityPrivate.arbitrateWeaponInventoryReport(src, detectionType, reasonText, function()
        acknowledgeDurableDetectionReport(src, reportId)
    end) then
        return true
    end
    if WailsSessionSecurityPrivate.arbitrateEntityCreatorReport(src, detectionType, reasonText, function()
        acknowledgeDurableDetectionReport(src, reportId)
    end) then
        return true
    end
    if WailsSessionSecurityPrivate.arbitrateVehicleCollapseReport(src, detectionType, reasonText, function()
        acknowledgeDurableDetectionReport(src, reportId)
    end) then
        return true
    end
    if WailsSessionSecurityPrivate.arbitrateForeignAttachReport(src, detectionType, reasonText, function()
        acknowledgeDurableDetectionReport(src, reportId)
    end) then
        return true
    end

    if not alwaysOnReport and WailsSessionSecurityPrivate.hasGameplayBypass(src, detectionType) then
        acknowledgeDurableDetectionReport(src, reportId, detectionType, reasonText, reportRevision)
        return true
    end
    if not alwaysOnReport
        and WailsSessionSecurityPrivate.hasClientReportActionWindow(src, detectionType, reason)
    then
        acknowledgeDurableDetectionReport(src, reportId, detectionType, reasonText, reportRevision)
        return true
    end

    if WailsSessionSecurityPrivate.suppressInstalledHealthRefillReport(
        src, detectionType, reasonText, reportId, reportRevision
    ) then
        return true
    end

    if detectionType == 'AntiPedModelChange' then
        local suppressed, why = WailsSessionSecurityPrivate.pedModelReportSuppressed(src)
        if suppressed then
            logPlayerDev(src, 'client AntiPedModelChange report via heartbeat suppressed: ' .. tostring(why))
            acknowledgeDurableDetectionReport(src, reportId)
            return true
        end
    end

    if detectionType == 'Teleport' then
        logPlayerDev(
            src,
            ('client Teleport candidate via heartbeat (awaiting server corroboration): %s'):format(
                WailsSessionSecurityPrivate.boundedPublicDiagnostic(reasonText, 160)
            )
        )
        acknowledgeDurableDetectionReport(src, reportId)
        return true
    end

    reportAndBanPlayer(
        src,
        detectionType,
        reasonText,
        false,
        function()
            acknowledgeDurableDetectionReport(src, reportId)
        end
    )
    return false
end

local function describeHeartbeatPacketValue(value)
    local valueType = type(value)
    if valueType ~= 'string' then return valueType end
    return valueType .. ':' .. tostring(#value)
end

local function logMalformedHeartbeatPacket(src, stage, plaintext, tag)
    logPlayerWarn(src, ('Rejected malformed heartbeat packet (%s; plaintext=%s; tag=%s)'):format(
        stage,
        describeHeartbeatPacketValue(plaintext),
        describeHeartbeatPacketValue(tag)
    ))
end

do
local HEARTBEAT_SECURITY_PULSE_MAX = 1000000000000
local HEARTBEAT_FAST_SECURITY_PULSE_TIMEOUT_MS = 30000
local HEARTBEAT_CROSS_CHECK_PULSE_TIMEOUT_MS = 75000
local HEARTBEAT_NATIVE_WATCH_PULSE_TIMEOUT_MS = 6000
local HEARTBEAT_SECURITY_PULSE_FIELDS = {
    { key = 'heartbeat', label = 'heartbeat-context', timeout = HEARTBEAT_FAST_SECURITY_PULSE_TIMEOUT_MS },
    { key = 'chunk', label = 'chunk-environment', timeout = HEARTBEAT_FAST_SECURITY_PULSE_TIMEOUT_MS },
    { key = 'global', label = 'global-watchdog', timeout = HEARTBEAT_FAST_SECURITY_PULSE_TIMEOUT_MS },
    { key = 'nativeExec', label = 'native-exec-watchdog', timeout = HEARTBEAT_FAST_SECURITY_PULSE_TIMEOUT_MS },
    { key = 'crossCheck', label = 'native-cross-check', timeout = HEARTBEAT_CROSS_CHECK_PULSE_TIMEOUT_MS },
    { key = 'gameplay', label = 'gameplay-thread', timeout = HEARTBEAT_FAST_SECURITY_PULSE_TIMEOUT_MS },
    { key = 'gameplayDecision', label = 'gameplay-decision-gate', timeout = HEARTBEAT_FAST_SECURITY_PULSE_TIMEOUT_MS },
}

local function isValidHeartbeatSecurityPulse(value) LPH_ATTRIBUTES(PRESET(FAST))
    return type(value) == 'number'
        and value == math.floor(value)
        and value >= 0
        and value <= HEARTBEAT_SECURITY_PULSE_MAX
end

local function validateHeartbeatSecurityPulses(src, acceptedTimer, pulseValues) LPH_ATTRIBUTES(PRESET(FAST))
    local batch = heartbeatKeyBatches[src]
    if not batch then return false, 'regression', 'missing-key-batch' end
    local state = batch.securityPulses
    if not state then
        state = {}
        for index = 1, #HEARTBEAT_SECURITY_PULSE_FIELDS do
            local field = HEARTBEAT_SECURITY_PULSE_FIELDS[index]
            state[field.key] = {
                value = pulseValues[field.key],
                lastAdvancedAt = acceptedTimer,
                advanced = false,
            }
        end
        batch.securityPulses = state
        local allAdvanced = true
        for index = 1, #HEARTBEAT_SECURITY_PULSE_FIELDS do
            local field = HEARTBEAT_SECURITY_PULSE_FIELDS[index]
            if not state[field.key].advanced then allAdvanced = false; break end
        end
        return true, nil, nil, allAdvanced
    end

    for index = 1, #HEARTBEAT_SECURITY_PULSE_FIELDS do
        local field = HEARTBEAT_SECURITY_PULSE_FIELDS[index]
        local previous = state[field.key]
        local current = pulseValues[field.key]
        if not previous then
            return false, 'regression', field.label
        end
        if current < previous.value then
            return false, 'regression', field.label
        end

        local elapsed = WailsSessionSecurityPrivate.timerElapsed(acceptedTimer, previous.lastAdvancedAt)
        if current == previous.value
            and elapsed > field.timeout
        then
            return false, 'stalled', field.label
        end
    end

    for index = 1, #HEARTBEAT_SECURITY_PULSE_FIELDS do
        local field = HEARTBEAT_SECURITY_PULSE_FIELDS[index]
        local previous = state[field.key]
        local current = pulseValues[field.key]
        if current > previous.value then
            previous.advanced = true
            previous.value = current
            previous.lastAdvancedAt = acceptedTimer
        end
    end

    local allAdvanced = true
    local pendingLanes = nil
    for index = 1, #HEARTBEAT_SECURITY_PULSE_FIELDS do
        local field = HEARTBEAT_SECURITY_PULSE_FIELDS[index]
        if not state[field.key].advanced then
            allAdvanced = false
            if DEV then
                pendingLanes = pendingLanes and (pendingLanes .. ',' .. field.label) or field.label
            else
                break
            end
        end
    end
    if pendingLanes and state.announcedPendingLanes ~= pendingLanes then
        state.announcedPendingLanes = pendingLanes
        logPlayerDev(src, ('bootstrap pulses pending: %s'):format(pendingLanes))
    end
    return true, nil, nil, allAdvanced
end

local function validateNativeWatchPulse(
    src,
    acceptedTimer,
    revision,
    enabled,
    pulse,
    expectedRevision,
    expectedEnabled
)
    local batch = heartbeatKeyBatches[src]
    if not batch then return false, 'regression' end
    if revision ~= expectedRevision or enabled ~= expectedEnabled then
        return true
    end
    if not expectedEnabled then
        batch.nativeWatchPulse = nil
        return true
    end

    local state = batch.nativeWatchPulse
    if not state or state.revision ~= revision then
        batch.nativeWatchPulse = {
            revision = revision,
            value = pulse,
            lastAdvancedAt = acceptedTimer,
        }
        return true
    end
    if pulse < state.value then return false, 'regression' end
    if pulse == state.value
        and WailsSessionSecurityPrivate.timerElapsed(acceptedTimer, state.lastAdvancedAt)
            > HEARTBEAT_NATIVE_WATCH_PULSE_TIMEOUT_MS
    then
        return false, 'stalled'
    end
    if pulse > state.value then
        state.value = pulse
        state.lastAdvancedAt = acceptedTimer
    end
    return true
end


RegisterNetEvent('machmaldieseseinedingoderso')
AddEventHandler('machmaldieseseinedingoderso', function(plaintext, tag) LPH_ATTRIBUTES(PRESET(FAST))
    local src = source
    if not sessionTokens[src] then return end
    if type(plaintext) ~= 'string'
        or #plaintext == 0
        or #plaintext > 1024
    then
        if allowRequest(src, 'heartbeatMalformedLog') then
            logMalformedHeartbeatPacket(src, 'argument-shape', plaintext, tag)
        end
        return
    end

    local identityToken, identityTransportSessionId, identityTransportSessionEpochPart =
        plaintext:match('^v9|([%w]+)|([0-9a-f]+)|(%d+)|')
    local identityTransportSessionEpoch = tonumber(identityTransportSessionEpochPart)
    if not WailsSessionSecurityPrivate.matchesCurrentPublicSession(
        src,
        identityToken,
        identityTransportSessionId,
        identityTransportSessionEpoch
    ) then
        return
    end
    if not allowRequest(src, 'heartbeat') then
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nHeartbeat packet rate exceeded.\nPlease reconnect.'
        )
    end
    if type(tag) ~= 'string'
        or #tag ~= 32
        or tag:match('^[0-9a-f]+$') == nil
    then
        logMalformedHeartbeatPacket(src, 'argument-shape', plaintext, tag)
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nMalformed client heartbeat packet.\nPlease reconnect.'
        )
    end

    local sessionPart, transportSessionIdPart, transportSessionEpochPart,
        bootGeneration, browserGenerationPart, counterPart, tamperCountPart,
        tamperFinding, reportWitness, liveStateCounterPart, clientReadyPart, configRevisionPart,
        configFingerprintPart, proofRevisionPart, proofEnabledPart, nativeWatchRevisionPart,
        nativeWatchEnabledPart, nativeWatchPulsePart, heartbeatPulsePart, chunkPulsePart, globalPulsePart,
        nativeExecPulsePart, crossCheckPulsePart, gameplayPulsePart, gameplayDecisionPulsePart,
        devModePart =
        plaintext:match(
            '^v9|([%w]+)|([0-9a-f]+)|(%d+)|([%w]+)|([0-9a-f%-]+)|(%d+)|(%d+)|([^|]*)|([^|]*)|(%d+)|([01])|'
                .. '(%d+)|(%d+:%d+)|(%d+)|([01])|(%d+)|([01])|(%d+)|'
                .. '(%d+)|(%d+)|(%d+)|(%d+)|(%d+)|(%d+)|(%d+)|([01])$'
        )
    local transportSessionEpoch = tonumber(transportSessionEpochPart)
    local counter = tonumber(counterPart)
    local tamperCount = tonumber(tamperCountPart)
    local liveStateCounter = tonumber(liveStateCounterPart)
    local clientReadyWitness = clientReadyPart == '1'
    local configRevision = tonumber(configRevisionPart)
    local proofRevision = tonumber(proofRevisionPart)
    local proofEnabled = proofEnabledPart == '1'
    local nativeWatchRevision = tonumber(nativeWatchRevisionPart)
    local nativeWatchEnabled = nativeWatchEnabledPart == '1'
    local nativeWatchPulse = tonumber(nativeWatchPulsePart)
    local heartbeatPulse = tonumber(heartbeatPulsePart)
    local chunkPulse = tonumber(chunkPulsePart)
    local globalPulse = tonumber(globalPulsePart)
    local nativeExecPulse = tonumber(nativeExecPulsePart)
    local crossCheckPulse = tonumber(crossCheckPulsePart)
    local gameplayPulse = tonumber(gameplayPulsePart)
    local gameplayDecisionPulse = tonumber(gameplayDecisionPulsePart)
    local clientDevMode = devModePart == '1'
    local browserGeneration = browserGenerationPart ~= '-' and browserGenerationPart or nil
    if type(sessionPart) ~= 'string'
        or #sessionPart ~= 32
        or sessionPart ~= identityToken
        or transportSessionIdPart ~= identityTransportSessionId
        or transportSessionEpoch ~= identityTransportSessionEpoch
        or not WailsSessionSecurityPrivate.validClientBootGeneration(bootGeneration)
        or not WailsSessionSecurityPrivate.validBrowserGeneration(browserGeneration)
        or not counter
        or counter ~= math.floor(counter)
        or counter < 1
        or not tamperCount
        or tamperCount ~= math.floor(tamperCount)
        or not liveStateCounter
        or liveStateCounter ~= math.floor(liveStateCounter)
        or liveStateCounter < 0
        or liveStateCounter > HEARTBEAT_SECURITY_PULSE_MAX
        or not configRevision
        or configRevision ~= math.floor(configRevision)
        or configRevision < 1
        or configRevision > HEARTBEAT_SECURITY_PULSE_MAX
        or type(configFingerprintPart) ~= 'string'
        or #configFingerprintPart < 3
        or #configFingerprintPart > 21
        or configFingerprintPart:match('^%d+:%d+$') == nil
        or not proofRevision
        or proofRevision ~= math.floor(proofRevision)
        or proofRevision < 1
        or proofRevision > HEARTBEAT_SECURITY_PULSE_MAX
        or not nativeWatchRevision
        or nativeWatchRevision ~= math.floor(nativeWatchRevision)
        or nativeWatchRevision < 0
        or nativeWatchRevision > HEARTBEAT_SECURITY_PULSE_MAX
        or not isValidHeartbeatSecurityPulse(nativeWatchPulse)
        or not isValidHeartbeatSecurityPulse(heartbeatPulse)
        or not isValidHeartbeatSecurityPulse(chunkPulse)
        or not isValidHeartbeatSecurityPulse(globalPulse)
        or not isValidHeartbeatSecurityPulse(nativeExecPulse)
        or not isValidHeartbeatSecurityPulse(crossCheckPulse)
        or not isValidHeartbeatSecurityPulse(gameplayPulse)
        or not isValidHeartbeatSecurityPulse(gameplayDecisionPulse)
        or tamperCount < 0
        or tamperCount > 16
        or #tamperFinding > 160
        or tamperFinding:find('[^%w%._:,%-?]')
        or type(reportWitness) ~= 'string'
        or #reportWitness > 180
        or (tamperCount == 0 and tamperFinding ~= '-')
        or (tamperCount > 0 and tamperFinding == '-')
    then
        logMalformedHeartbeatPacket(src, 'plaintext-shape', plaintext, tag)
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nMalformed client heartbeat packet.\nPlease reconnect.'
        )
    end

    local key = heartbeatKeyForCounter(src, counter)
    if not key then
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nClient heartbeat key sequence is invalid.\nPlease reconnect.'
        )
    end

    local tagOk, expectedTag = pcall(poly1305Mac, plaintext, key)
    expectedTag = tagOk and WailsSessionSecurityPrivate.bytesToHex(expectedTag) or nil
    if not expectedTag or expectedTag ~= tag then
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nClient heartbeat authentication failed.\nPlease reconnect.'
        )
    end

    local boundBootGeneration = WailsSessionSecurityPrivate.clientBootGenerations[src]
    if not boundBootGeneration then
        WailsSessionSecurityPrivate.clientBootGenerations[src] = bootGeneration
    elseif boundBootGeneration ~= bootGeneration then
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nClient resource generation changed.\nPlease reconnect.'
        )
    end
    local boundBrowserGeneration = WailsSessionSecurityPrivate.clientBrowserGenerations[src]
    if browserGeneration then
        if not boundBrowserGeneration then
            WailsSessionSecurityPrivate.clientBrowserGenerations[src] = browserGeneration
        elseif boundBrowserGeneration ~= browserGeneration then
            return WailsSessionSecurityPrivate.disconnectClientSession(
                src,
                '[WailsAC]\nClient browser generation changed.\nPlease reconnect.'
            )
        end
    elseif boundBrowserGeneration then
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nClient browser generation regressed.\nPlease reconnect.'
        )
    end

    local lastCounter = heartbeatCounters[src]
    if not lastCounter or counter <= lastCounter then
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nClient heartbeat replayed or arrived out of order.\nPlease reconnect.'
        )
    end

    local counterAdvance = counter - lastCounter
    local acceptedTimer = GetGameTimer()
    local lastCounterAt = heartbeatLastCounterAt[src]
    local maxCounterAdvance = HEARTBEAT_COUNTER_INITIAL_MAX
    if lastCounterAt then
        local elapsed = WailsSessionSecurityPrivate.timerElapsed(acceptedTimer, lastCounterAt)
        maxCounterAdvance = math.max(
            1,
            math.floor(elapsed / HEARTBEAT_SEND_INTERVAL_MS) + HEARTBEAT_COUNTER_JUMP_SLACK
        )
    else
        local heartbeatBatch = heartbeatKeyBatches[src]
        local elapsedSinceIssue = heartbeatBatch and heartbeatBatch.issuedAt
            and WailsSessionSecurityPrivate.timerElapsed(acceptedTimer, heartbeatBatch.issuedAt)
            or 0
        maxCounterAdvance = math.max(
            HEARTBEAT_COUNTER_INITIAL_MAX,
            math.floor(elapsedSinceIssue / HEARTBEAT_SEND_INTERVAL_MS) + HEARTBEAT_COUNTER_JUMP_SLACK
        )
        maxCounterAdvance = math.min(
            maxCounterAdvance,
            HEARTBEAT_COUNTER_INITIAL_MAX
                + math.floor(HEARTBEAT_FIRST_MISS_GRACE_MS / HEARTBEAT_SEND_INTERVAL_MS)
        )
    end
    if counterAdvance > maxCounterAdvance then
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nClient heartbeat counter jumped outside its time window.\nPlease reconnect.'
        )
    end
    local earlyOk, earlyEnforced = pcall(WailsSessionSecurityPrivate.observeEarlyTamper, src, tamperCount, tamperFinding)
    if earlyOk and earlyEnforced == true then return end
    pcall(WailsSessionSecurityPrivate.observeAdmissionCadence, src, acceptedTimer, lastCounterAt)

    if configRevision == WailsSessionSecurityPrivate.detectionConfigRevision
        and clientDevMode ~= DEV
    then
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nClient diagnostics policy mismatched.\nPlease reconnect.'
        )
    end

    local pulseOk, pulseFailure, pulseLabel, securityPulsesReady = validateHeartbeatSecurityPulses(src, acceptedTimer, {
        heartbeat = heartbeatPulse,
        chunk = chunkPulse,
        global = globalPulse,
        nativeExec = nativeExecPulse,
        crossCheck = crossCheckPulse,
        gameplay = gameplayPulse,
        gameplayDecision = gameplayDecisionPulse,
    })
    if not pulseOk then
        WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            ('[WailsAC]\nClient protection watchdog became invalid (%s: %s).\nPlease reconnect.'):format(
                pulseLabel,
                pulseFailure
            )
        )
        return
    end
    if securityPulsesReady then
        WailsSessionSecurityPrivate.logBootstrapStage(src, transportWatch[src], 'security_pulses_ready')
    end

    local expectedNativeWatchRevision =
        (Wails.NativeWatch and Wails.NativeWatch.revisions and Wails.NativeWatch.revisions[src]) or 0
    local expectedNativeWatchEnabled = Wails.NativeWatch ~= nil
        and Wails.NativeWatch.active ~= nil
        and Wails.NativeWatch.active[src] == true
    local nativeWatchPulseOk, nativeWatchPulseFailure = validateNativeWatchPulse(
        src,
        acceptedTimer,
        nativeWatchRevision,
        nativeWatchEnabled,
        nativeWatchPulse,
        expectedNativeWatchRevision,
        expectedNativeWatchEnabled
    )
    if not nativeWatchPulseOk then
        WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            ('[WailsAC]\nClient native-watch protection became invalid (%s).\nPlease reconnect.'):format(
                nativeWatchPulseFailure
            )
        )
        return
    end

    local livenessState = getCrossChannelLiveness(src)
    if livenessState.clientReadyConfirmed and not clientReadyWitness then
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nClient protection readiness regressed.\nPlease reconnect.'
        )
    end
    if clientReadyWitness
        and (not livenessState.clientReadyIssued
            or livenessState.heartbeatTotal < REQUIRED_HEARTBEAT_SUCCESSES
            or not livenessState.liveStateEstablished
            or not securityPulsesReady)
    then
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nClient protection readiness was out of sequence.\nPlease reconnect.'
        )
    end

    if configRevision > WailsSessionSecurityPrivate.detectionConfigRevision
        or proofRevision > WailsSessionSecurityPrivate.gameplayProofRevision
        or nativeWatchRevision > expectedNativeWatchRevision
    then
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nClient protection policy revision is invalid.\nPlease reconnect.'
        )
    end
    if configRevision == WailsSessionSecurityPrivate.detectionConfigRevision
        and configFingerprintPart ~= WailsSessionSecurityPrivate.cachedDetectionConfigFingerprint(
            detectionConfig,
            WailsSessionSecurityPrivate.legacyDetectionPolicy,
            WailsSessionSecurityPrivate.detectionConfigRevision
        )
    then
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nClient protection policy fingerprint mismatched.\nPlease reconnect.'
        )
    end
    if proofRevision == WailsSessionSecurityPrivate.gameplayProofRevision
        and proofEnabled ~= gameplayProofEnabled
    then
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nClient evidence policy mismatched.\nPlease reconnect.'
        )
    end
    if nativeWatchRevision == expectedNativeWatchRevision
        and nativeWatchEnabled ~= expectedNativeWatchEnabled
    then
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nClient native-watch policy mismatched.\nPlease reconnect.'
        )
    end
    local policyCurrent = configRevision == WailsSessionSecurityPrivate.detectionConfigRevision
        and proofRevision == WailsSessionSecurityPrivate.gameplayProofRevision
        and nativeWatchRevision == expectedNativeWatchRevision
        and nativeWatchEnabled == expectedNativeWatchEnabled
    local heartbeatBatch = heartbeatKeyBatches[src]
    if not policyCurrent then
        local policyLagKey = tostring(WailsSessionSecurityPrivate.detectionConfigRevision)
            .. ':' .. tostring(WailsSessionSecurityPrivate.gameplayProofRevision)
            .. ':' .. tostring(expectedNativeWatchRevision)
            .. ':' .. tostring(expectedNativeWatchEnabled)
        if heartbeatBatch.policyLagKey ~= policyLagKey then
            heartbeatBatch.policyLagKey = policyLagKey
            heartbeatBatch.policyLagCount = 0
        end
        heartbeatBatch.policyLagCount = (heartbeatBatch.policyLagCount or 0) + 1
        if configRevision < WailsSessionSecurityPrivate.detectionConfigRevision then
            WailsSessionSecurityPrivate.pushDetectionConfig(src)
        end
        if proofRevision < WailsSessionSecurityPrivate.gameplayProofRevision then
            WailsSessionSecurityPrivate.pushGameplayProof(src)
        end
        if nativeWatchRevision < expectedNativeWatchRevision
            and Wails.NativeWatch
            and Wails.NativeWatch.pushState
        then
            Wails.NativeWatch.pushState(src)
        end
        if not heartbeatContainment.isolate(src) then
            return WailsSessionSecurityPrivate.disconnectClientSession(
                src,
                '[WailsAC]\nClient policy isolation failed.\nPlease reconnect.'
            )
        end
        if heartbeatBatch.policyLagCount >= 5 then
            return WailsSessionSecurityPrivate.disconnectClientSession(
                src,
                '[WailsAC]\nClient protection policy did not synchronize.\nPlease reconnect.'
            )
        end
    else
        heartbeatBatch.policyLagKey = nil
        heartbeatBatch.policyLagCount = nil
    end

    heartbeatCounters[src] = counter
    heartbeatLastCounterAt[src] = acceptedTimer
    local acceptedAt = acceptedTimer
    heartbeatLastSeenAt[src] = acceptedAt
    local usedKeyIndex = heartbeatBatch and (counter - heartbeatBatch.startCounter) or 0
    if heartbeatBatch and usedKeyIndex >= 256 then
        local remainingKeys = {}
        for i = usedKeyIndex + 1, #heartbeatBatch.keys do
            remainingKeys[#remainingKeys + 1] = heartbeatBatch.keys[i]
        end
        heartbeatBatch.keys = remainingKeys
        heartbeatBatch.startCounter = counter
    end
    maybeRefillHeartbeatKeys(src, heartbeatBatch, counter)

    if tamperCount > 0 then
        return WailsSessionSecurityPrivate.enforceAuthenticatedClientTamper(
            src,
            tamperFinding,
            ('heartbeat/%d'):format(tamperCount)
        )
    end
    if not handleHeartbeatDetectionReportWitness(src, reportWitness) then
        return
    end

    heartbeatWebrtcProbes[src] = nil
    heartbeatMissPending[src] = nil
    if policyCurrent and not heartbeatContainment.restore(src) then
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nClient protection isolation could not be released.\nPlease reconnect.'
        )
    end

    WailsSessionSecurityPrivate.noteBootstrapWatchdogTick(acceptedAt)
    local schedulerGraceActive =
        WailsSessionSecurityPrivate.isHeartbeatSchedulerGraceActive(acceptedAt)
    if noteAcceptedHeartbeat(
        src,
        acceptedAt,
        clientReadyWitness,
        securityPulsesReady,
        policyCurrent,
        schedulerGraceActive
    ) then
        WailsSessionSecurityPrivate.logProtectionChannelDesync(
            src,
            'heartbeat_active_live_state_stale',
            ('confirmations=%d stale_ms=%d'):format(
                livenessState.heartbeatSuccessesSinceLiveState,
                WailsSessionSecurityPrivate.timerElapsed(acceptedAt, livenessState.lastLiveStateAt)
            )
        )
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC] Client protection channels desynchronized. Please reconnect.'
        )
    end

    if liveStateCounter then
        heartbeatLiveStateCounters[src] = liveStateCounter
        local acceptedLiveStateCounter = secureLiveStateCounters[src]
        local sustainedCounterLead, counterLead =
            WailsSessionSecurityPrivate.noteLiveStateCounterLead(
            livenessState,
            acceptedAt,
            acceptedLiveStateCounter,
            liveStateCounter,
            schedulerGraceActive
        )
        if sustainedCounterLead then
            WailsSessionSecurityPrivate.logProtectionChannelDesync(
                src,
                'live_state_counter_lead',
                ('lead=%d confirmations=%d duration_ms=%d'):format(
                    counterLead,
                    livenessState.counterLeadConfirmations,
                    WailsSessionSecurityPrivate.timerElapsed(
                        acceptedAt,
                        livenessState.counterLeadFirstAt
                    )
                )
            )
            WailsSessionSecurityPrivate.disconnectClientSession(
                src,
                '[WailsAC] Client protection channels desynchronized. Please reconnect.'
            )
            return
        end
        pcall(
            WailsSessionSecurityPrivate.observeLiveStateDrop,
            src,
            livenessState,
            acceptedAt,
            acceptedLiveStateCounter,
            liveStateCounter
        )
    else
        livenessState.counterLeadConfirmations = 0
        livenessState.counterLeadFirstAt = 0
    end

    if livenessState.clientReadyConfirmed and policyCurrent
        and WailsSessionSecurityPrivate.autoClientLoaderReleaseReady(src)
    then
        local state = transportWatch[src]
        if state and state.spawnIsolation then
            local releasedBucket = tonumber(state.spawnIsolation.soloBucket) or -1
            if not restorePlayerFromSoloSession(src, state.spawnIsolation) then
                return WailsSessionSecurityPrivate.disconnectClientSession(
                    src,
                    '[WailsAC]\nClient bootstrap isolation could not be released.\nPlease reconnect.'
                )
            end
            state.spawnIsolation = nil
            sendSecureControl(src, 'session_gate', {
                phase = Wails.RuntimeSettings.WailsConnectionLogs == false and 'hidden' or 'admitted',
                admitted = true,
            })
            WailsSessionSecurityPrivate.admittedAt[src] = acceptedAt
            WailsSessionSecurityPrivate.logBootstrapStage(
                src,
                state,
                'bucket_released',
                ('bucket=%d total_ms=%d hitch_grace_used_ms=%d'):format(
                    releasedBucket,
                    WailsSessionSecurityPrivate.timerElapsed(
                        acceptedAt,
                        tonumber(state.bootstrapStartedAt) or acceptedAt
                    ),
                    tonumber(state.bootstrapHitchGraceUsedMs) or 0
                )
            )
        end
    end

end)
