-- Synthetic ESX/QBCore-style server resource for `npm run bench:server -- --resources N` (dev
-- tooling, never shipped). Every --resources runtime runs this file, with or without shared.lua's
-- managed block in front of it; the work here is identical in both, so the difference between two
-- runs is what the instrumentation costs.
--
-- Traffic: the ghosts send `<resource>:action1..4` (tokenized and signed when shared.lua is on, as
-- the instrumented client does); the harness hands each resource its share of the server-side
-- traffic (local events, broadcasts, hooked natives, GetConvar, PerformHttpRequest) through
-- __benchQueue, which a resource thread drains every 250ms.
local resourceName = GetCurrentResourceName()
local hits, players = 0, {}

for action = 1, 4 do
    RegisterNetEvent(resourceName .. ':action' .. action, function(payload)
        local src = source
        hits = hits + 1
        -- Counted outside the workload's own state so the harness can compare it with what the
        -- ghosts sent: an event that never arrives is a routing fault, not a cheaper run.
        __benchActionHits = (__benchActionHits or 0) + 1
        local player = players[src]
        if not player then
            player = { actions = 0 }
            players[src] = player
        end
        player.actions = player.actions + 1
        player.last = type(payload) == 'table' and payload.value or nil
        if action == 1 then
            TriggerClientEvent(resourceName .. ':result', src, hits)
        elseif action == 2 then
            TriggerEvent(resourceName .. ':local', src, payload)
        end
    end)
end
AddEventHandler(resourceName .. ':local', function(_, data)
    hits = hits + 1
    if type(data) == 'table' then players.lastLocal = data.value end
end)
AddEventHandler('bench:broadcast', function(_, data)
    hits = hits + 1
    if type(data) == 'table' then players.lastBroadcast = data.value end
end)
AddEventHandler('playerDropped', function()
    players[source] = nil
end)

local natives = {
    SetEntityCoords = function(a) SetEntityCoords(a.ped, a.x, a.y, a.z, false, false, false, false) end,
    SetEntityHealth = function(a) SetEntityHealth(a.ped, 200) end,
    GiveWeaponToPed = function(a) GiveWeaponToPed(a.ped, a.weapon, 120, false, false) end,
    CreateVehicle = function(a) CreateVehicle(a.model, a.x, a.y, a.z, 0.0, true, true) end,
    CreateObject = function(a) CreateObject(a.model, a.x, a.y, a.z, true, true, false) end,
}

local function perform(a)
    if a.kind == 'local' then
        TriggerEvent(a.target .. ':local', 0, { value = a.value })
    elseif a.kind == 'broadcast' then
        TriggerEvent('bench:broadcast', 'tick', { value = a.value })
    elseif a.kind == 'native' then
        natives[a.native](a)
    elseif a.kind == 'convar' then
        GetConvar('sv_hostname', '')
    elseif a.kind == 'http' then
        PerformHttpRequest('https://discord.com/api/webhooks/0/bench', function() end, 'POST', '{}',
            { ['Content-Type'] = 'application/json' })
    end
end

CreateThread(function()
    while true do
        Wait(250)
        local queue = __benchQueue
        if #queue > 0 then
            __benchQueue = {}
            for i = 1, #queue do perform(queue[i]) end
        end
    end
end)
