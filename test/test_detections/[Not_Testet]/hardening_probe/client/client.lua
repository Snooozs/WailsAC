-- Misst auf einem echten FiveM-Client, was die Selbstschutz-Haertung in Wails/ voraussetzt.
-- Nur Ausgabe in F8 (print), keine Detection, kein Ban-Pfad. Zeilen beginnen mit [hardening-probe].
-- Befehl: hardeningprobe  (nach dem Join ausfuehren, danach 60 s spielen: Schiessen, Ressourcen neu starten)

local function out(label, value)
    print(('[hardening-probe] %s = %s'):format(label, tostring(value)))
end

local function upvalueCount(fn)
    if type(fn) ~= 'function' then return 'no function' end
    local ok, info = pcall(debug.getinfo, fn, 'uS')
    if not ok or type(info) ~= 'table' then return 'getinfo failed' end
    return ('nups=%s what=%s source=%s'):format(tostring(info.nups), tostring(info.what), tostring(info.source))
end

local function runStaticProbes()
    -- 1. Haben die geprueften C-Primitive Upvalues? (Grundlage fuer "keine Upvalues verlangen")
    local primitives = {
        { 'type', type }, { 'pcall', pcall }, { 'xpcall', xpcall }, { 'tonumber', tonumber },
        { 'error', error }, { 'load', load }, { 'rawget', rawget }, { 'rawset', rawset },
        { 'rawequal', rawequal }, { 'setmetatable', setmetatable }, { 'getmetatable', getmetatable },
        { 'pairs', pairs }, { 'next', next }, { 'ipairs', ipairs }, { 'tostring', tostring },
        { 'string.byte', string.byte }, { 'string.char', string.char }, { 'string.sub', string.sub },
        { 'string.len', string.len }, { 'string.format', string.format }, { 'string.find', string.find },
        { 'string.lower', string.lower }, { 'string.match', string.match }, { 'string.gsub', string.gsub },
        { 'string.dump', string.dump }, { 'table.concat', table.concat }, { 'table.insert', table.insert },
        { 'table.remove', table.remove }, { 'table.pack', table.pack }, { 'table.unpack', table.unpack },
        { 'table.sort', table.sort }, { 'math.random', math.random }, { 'math.floor', math.floor },
        { 'math.min', math.min }, { 'math.max', math.max }, { 'math.abs', math.abs },
        { 'coroutine.running', coroutine.running }, { 'coroutine.status', coroutine.status },
        { 'json.encode', json.encode }, { 'json.decode', json.decode },
        { 'Citizen.CreateThread', Citizen.CreateThread }, { 'Citizen.CreateThreadNow', Citizen.CreateThreadNow },
        { 'Citizen.Wait', Citizen.Wait }, { 'debug.getinfo', debug.getinfo },
        { 'debug.getupvalue', debug.getupvalue },
    }
    for _, entry in ipairs(primitives) do
        out('primitive ' .. entry[1], upvalueCount(entry[2]))
    end

    -- 2. Debug-Hook-API: existiert sie, und welcher Hook steht pro Thread?
    out('debug.gethook type', type(debug.gethook))
    out('debug.sethook type', type(debug.sethook))
    if type(debug.gethook) == 'function' then
        out('gethook() main', tostring(debug.gethook()))
        local thread = coroutine.running()
        local ok, hook = pcall(debug.gethook, thread)
        out('gethook(running thread)', ok and tostring(hook) or 'error')
    end

    -- 3. Ist rawget auf den Slots dasselbe wie normaler Zugriff? (Grundlage der Eintritts-Pruefung)
    out('rawget(Citizen, CreateThreadNow) is function', type(rawget(Citizen, 'CreateThreadNow')) == 'function')
    out('Citizen.CreateThreadNow == rawget', Citizen.CreateThreadNow == rawget(Citizen, 'CreateThreadNow'))
    out('rawget(string, len/sub/format) all functions',
        type(rawget(string, 'len')) == 'function' and type(rawget(string, 'sub')) == 'function'
        and type(rawget(string, 'format')) == 'function')
    local stringMetatable = getmetatable('')
    out('getmetatable("") type', type(stringMetatable))
    if type(stringMetatable) == 'table' then
        out('string metatable __index is string table', rawget(stringMetatable, '__index') == string)
        out('string metatable has __metatable', rawget(stringMetatable, '__metatable') ~= nil)
    end
    out('Citizen has a metatable', getmetatable(Citizen) ~= nil)

    -- 4. Beachtet debug.getmetatable ein __metatable?
    local poisoned = setmetatable({}, { __metatable = 'locked' })
    local ok, seen = pcall(debug.getmetatable, poisoned)
    out('debug.getmetatable honours __metatable', ok and seen == 'locked')

    -- 5. Der Lazy-Native-Loader: gleiche Form wie beim Bootstrap von Wails erwartet
    local globalMetatable = getmetatable(_G)
    local lazyIndex = type(globalMetatable) == 'table' and rawget(globalMetatable, '__index') or nil
    out('_G lazy __index', type(lazyIndex))
    if type(lazyIndex) == 'function' then
        local names, nativeEnv = {}, nil
        for index = 1, 32 do
            local name, value = debug.getupvalue(lazyIndex, index)
            if not name then break end
            names[#names + 1] = name
            if name == 'nativeEnv' then nativeEnv = value end
        end
        out('lazy loader upvalues', table.concat(names, ','))
        if type(nativeEnv) == 'table' then
            out('nativeEnv._in == Citizen.InvokeNative', rawget(nativeEnv, '_in') == Citizen.InvokeNative)
            out('nativeEnv has a metatable', getmetatable(nativeEnv) ~= nil)
        end
    end
end

-- 6. Kommt bei Engine-Events je eine aufrufende Resource an? (Grundlage der Herkunftspruefung)
local seenEvents = {}
local function probeEvent(eventName)
    AddEventHandler(eventName, function()
        local invoker = GetInvokingResource()
        local key = eventName .. '|' .. tostring(invoker)
        if not seenEvents[key] then
            seenEvents[key] = true
            out('event ' .. eventName .. ' invoker', tostring(invoker))
        end
    end)
end
for _, eventName in ipairs({
    'onClientResourceStart', 'onClientResourceStop', 'gameEventTriggered', 'CEventGunShot',
    'CEventGunShotBulletImpact', 'CEventShockingExplosion', 'CEventShockingFire', 'populationPedCreating',
}) do
    probeEvent(eventName)
end

RegisterCommand('hardeningprobe', function()
    runStaticProbes()
    -- Kontrolle: ein lokal ausgeloestes Event muss diese Resource als Aufrufer zeigen
    TriggerEvent('onClientResourceStart', 'hardening_probe_control')
    out('hint', 'jetzt schiessen / eine Resource neu starten (restart <name>), die event-Zeilen erscheinen automatisch')
end, false)
