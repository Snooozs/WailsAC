Wails = Wails or {}

local resourceName = GetCurrentResourceName()
local WAILS_VERSION = GetResourceMetadata(resourceName, 'version', 0) -- single source of truth: fxmanifest.lua's version field, not a separate config
local HEARTBEAT_INTERVAL_MS = 15000

local sessionTokens = {} -- [playerSrc] = token, required on every detection report event
local detectionConfig = {} -- nothing enabled until the Panel says otherwise via connect() below — no local defaults

local function ingress()
    return exports[resourceName]
end

-- ---------------------------------------------------------------------------
-- Result delivery from ingress.js (see stuff/server/ingress.js header for why):
-- exported functions do NOT hand back a promise for Citizen.Await() — that bridge was
-- confirmed unreliable even for genuinely resolved promises that settle across tick
-- boundaries (network I/O). Instead every call gets a requestId, and ingress.js delivers the
-- result via TriggerEvent('wails:internal:result', requestId, json) once it's ready. This
-- pairs it with a promise.new() so call sites can keep awaiting synchronously via
-- Citizen.Await(), just on our own promise instead of the export's.
-- ---------------------------------------------------------------------------

local pendingRequests = {} -- [requestId] = promise
local nextRequestId = 0

local function newRequestId()
    nextRequestId = nextRequestId + 1
    return ('r%d'):format(nextRequestId)
end

--- Calls `exportFn(...args, requestId)`, then waits up to timeoutMs for ingress.js to deliver
--- a result for that requestId. Always returns a plain { ok, ... } table, never nil — on
--- timeout, returns { ok = false, error = 'timeout' } itself instead of leaving the caller to
--- guess what a nil result meant.
local function callIngress(exportFn, timeoutMs, ...)
    local requestId = newRequestId()
    -- `...` isn't the last item in the exportFn(...) call below (requestId follows it), and Lua
    -- truncates a mid-expression `...` to one value — so it has to be captured into a
    -- table + explicit count first, or multi-arg calls (e.g. heartbeat's 4 args) would silently
    -- lose everything after the first vararg.
    local argCount = select('#', ...)
    local args = { ... }
    args[argCount + 1] = requestId

    local p = promise.new()
    pendingRequests[requestId] = p

    exportFn(table.unpack(args, 1, argCount + 1))

    Citizen.SetTimeout(timeoutMs, function()
        if pendingRequests[requestId] then
            pendingRequests[requestId] = nil
            p:resolve({ ok = false, error = 'timeout waiting for ingress.js result' })
        end
    end)

    return Citizen.Await(p)
end

-- Exposed on the Wails global so other files (e.g. stuff/server/live-state.lua) can reuse this
-- exact requestId/TriggerEvent pattern instead of duplicating it — required per
-- CLAUDE.md, and previously impossible since both were file-scoped `local`.
Wails.CallIngress = callIngress
Wails.Ingress = ingress

AddEventHandler('wails:internal:result', function(requestId, resultJson)
    local p = pendingRequests[requestId]
    if not p then return end -- already timed out, or a stray/duplicate delivery
    pendingRequests[requestId] = nil

    local ok, decoded = pcall(json.decode, resultJson)
    p:resolve(ok and decoded or { ok = false, error = 'bad result JSON: ' .. tostring(resultJson) })
end)

-- ---------------------------------------------------------------------------
-- Auth handshake + WebSocket session (see stuff/server/ingress.js) — reconnects
-- automatically; the heartbeat loop below is what drives reconnect attempts.
-- ---------------------------------------------------------------------------

local function connect()
    local result = callIngress(function(version, requestId) ingress():wailsConnect(version, requestId) end, 12000, WAILS_VERSION)

    if not result.ok then
        print(('^1[Wails]^7 Connect failed: %s'):format(result.error or 'unknown error'))
        return false
    end

    detectionConfig = result.configuration or {}
    print(('^2[Wails]^7 Connected as "%s". Detections: %s'):format(
        result.serverName or '?',
        json.encode(detectionConfig)
    ))
    return true
end

-- ---------------------------------------------------------------------------
-- Heartbeat (also drives reconnect: if the socket dropped, reconnect first)
-- ---------------------------------------------------------------------------

local function heartbeat()
    if not ingress():wailsIsConnected() then
        connect()
        if not ingress():wailsIsConnected() then return end
    end

    local players = GetPlayers()
    local result = callIngress(
        function(isOnline, playerCount, maxSlots, version, requestId)
            ingress():wailsHeartbeat(isOnline, playerCount, maxSlots, version, requestId)
        end,
        12000,
        true, #players, GetConvarInt('sv_maxclients', 32), WAILS_VERSION
    )
    if not result.ok then
        print(('^1[Wails]^7 Heartbeat failed: %s'):format(result.error or 'unknown error'))
    end
end

CreateThread(function()
    connect()
    while true do
        Wait(HEARTBEAT_INTERVAL_MS)
        heartbeat()
    end
end)

-- ---------------------------------------------------------------------------
-- Session tokens (client must echo this back on every detection report — cheap
-- protection against a client directly firing forged "ban" events; the real
-- security boundary is still server-side validation before punishing anyone)
-- ---------------------------------------------------------------------------

local function generateToken()
    local chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
    local parts = {}
    for i = 1, 32 do
        local idx = math.random(1, #chars)
        parts[i] = chars:sub(idx, idx)
    end
    return table.concat(parts)
end

AddEventHandler('playerJoining', function()
    local src = source
    local token = generateToken()
    sessionTokens[src] = token
    TriggerClientEvent('wails:init', src, token, detectionConfig)
end)

AddEventHandler('playerDropped', function()
    sessionTokens[source] = nil
end)

-- ---------------------------------------------------------------------------
-- Detection reports from clients / bans
-- ---------------------------------------------------------------------------

--- Shared by every path that ends in a ban: resolves the player's identifiers, reports the ban
--- to ingress-api, and drops them on success. `src` is always the real triggering player's
--- server ID (FXServer sets this from the actual network connection — a client cannot spoof it
--- to point at someone else), so this is safe to call without any additional verification.
local function reportAndBanPlayer(src, detectionType, reason)
    if not ingress():wailsIsConnected() then return end

    local identifiers = {}
    for _, id in ipairs(GetPlayerIdentifiers(src)) do
        local idType = id:match('^(%a+):')
        if idType then
            local typeMap = { steam = 'STEAM', discord = 'DISCORD', license = 'LICENSE', xbl = 'XBL', live = 'LIVE' }
            local mapped = typeMap[idType]
            if mapped then
                table.insert(identifiers, { type = mapped, value = id })
            end
        end
    end

    local payload = json.encode({
        playerLicense = GetPlayerIdentifierByType(src, 'license') or ('unknown:' .. src),
        playerName = GetPlayerName(src),
        identifiers = identifiers,
        reason = reason,
        detectionType = detectionType,
    })

    local result = callIngress(
        function(banJson, requestId) ingress():wailsReportBan(banJson, requestId) end,
        12000,
        payload
    )

    if result.ok then
        DropPlayer(src, ('Wails Anticheat: %s'):format(reason))
    else
        print(('^1[Wails]^7 Failed to report ban to ingress-api: %s'):format(result.error or 'unknown error'))
    end
end

RegisterServerEvent('wails:reportDetection')
AddEventHandler('wails:reportDetection', function(token, detectionType, reason)
    local src = source
    if sessionTokens[src] ~= token then
        print(('^1[Wails]^7 Rejected detection report from %d: bad session token'):format(src))
        return
    end
    reportAndBanPlayer(src, detectionType, reason)
end)

-- Fired by stuff/client/invoker.lua when the core Lua environment (setmetatable/pairs/etc.) is
-- already not behaving like real functions at the very first tick — i.e. something tampered
-- with this client's Lua environment before our own native invoker could even initialize.
-- Deliberately no session-token check: this fires before playerJoining's token has even been
-- issued to this client, by design. Safe without one regardless — `source` is always the real
-- triggering connection, so this can only ever ban the player who actually sent it, never
-- someone else. The signal itself (this happening at all, this early) is severe and specific
-- enough to act on directly, unlike a gameplay detection type — no "is this enabled" gate,
-- always bans.
RegisterServerEvent('wails:bootstrapCompromised')
AddEventHandler('wails:bootstrapCompromised', function(primitiveName)
    local src = source
    print(('^1[Wails]^7 Bootstrap compromise reported by %d: %s'):format(src, tostring(primitiveName)))
    reportAndBanPlayer(
        src,
        'AntiCheatTamper',
        ('Core Lua primitive "%s" was already compromised before the client could initialize'):format(tostring(primitiveName))
    )
end)

-- Fired by stuff/client/invoker.lua's tamper reporter when a blocked overwrite attempt is
-- detected AFTER the native snapshot froze: something in this resource's Lua environment tried
-- to reassign an already-frozen native, a frozen standard-library table member (e.g.
-- string.format), or the Wails.Native slot itself. A legitimate resource never does this, so an
-- attempt is high-signal on its own. Like wails:bootstrapCompromised: no session-token check
-- (this can fire before playerJoining issues a token, and `source` is always the real triggering
-- connection so it can only ban the actual sender), always bans, no config gate. The client side
-- throttles these (5s per context|key) so this handler won't be flooded by a tight mutation loop.
RegisterServerEvent('wails:nativeTampered')
AddEventHandler('wails:nativeTampered', function(context, key)
    local src = source
    print(('^1[Wails]^7 Native tamper reported by %d: %s "%s"'):format(src, tostring(context), tostring(key)))
    reportAndBanPlayer(
        src,
        'AntiCheatTamper',
        ('Attempted in-place overwrite of a frozen native/library member (%s: %s) after snapshot'):format(
            tostring(context), tostring(key)
        )
    )
end)

-- ---------------------------------------------------------------------------
-- Exports for detections/other resources that want to log without banning
-- ---------------------------------------------------------------------------

exports('WailsLog', function(severity, category, message, playerName)
    if not ingress():wailsIsConnected() then return end
    local logsJson = json.encode({
        { severity = severity, category = category, message = message, playerName = playerName },
    })
    local result = callIngress(
        function(payload, requestId) ingress():wailsReportLogs(payload, requestId) end,
        12000,
        logsJson
    )
    if not result.ok then
        print(('^1[Wails]^7 Failed to report log to ingress-api: %s'):format(result.error or 'unknown error'))
    end
end)
