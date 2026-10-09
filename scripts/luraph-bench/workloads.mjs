// The Wails-shaped workloads shared by build.mjs (v14 vs v15) and tune.mjs (v15 attribute tuning).
// `setup` runs once at file level (its locals are upvalues of the measured function, like the private
// captures in client.lua); `body` is the function literal that is measured.
export const WORKLOADS = [
  {
    name: "arith",
    note: "integer and bit arithmetic (the poly1305 / digest shape)",
    n: 750000,
    setup: ``,
    body: String.raw`function(n)
    local a, b, c, d, e = 1, 2, 3, 4, 5
    for i = 1, n do
        a = (a * 17 + i) % 8191
        b = (b + (a << 3)) & 0xFFFF
        c = c ~ (b >> 2)
        d = (d * 31 + c) % 65521
        e = (e + d * 7 - a) % 99991
    end
    return a + b + c + d + e
end`,
  },
  {
    name: "fence",
    note: "upvalue + table reads and compares (the authority fence / watchdog shape)",
    n: 60000,
    setup: String.raw`local cells = {}
for i = 1, 40 do cells[i] = i * 3 end
local flags = { armed = true, mirror = cells }`,
    body: String.raw`function(n)
    local bad, seen = 0, 0
    for i = 1, n do
        if flags.armed and flags.mirror == cells then
            for j = 1, #cells do
                if cells[j] ~= j * 3 then bad = bad + 1 end
                seen = seen + 1
            end
        else
            bad = bad + 1
        end
    end
    return bad * 1000003 + seen
end`,
  },
  {
    name: "native",
    note: "table lookup + type check + pcall + call (the native() wrapper shape)",
    n: 200000,
    setup: String.raw`local registry = {
    GetEntityHealth = function(e) return e % 200 end,
    GetEntitySpeed = function(e) return (e * 3) % 40 end,
    GetVehicleBodyHealth = function(e) return (e * 7) % 1000 end,
    GetGameTimer = function(e) return e * 16 end,
}`,
    body: String.raw`function(n)
    local names = { 'GetEntityHealth', 'GetEntitySpeed', 'GetVehicleBodyHealth', 'GetGameTimer' }
    local function native(name, fallback, ...)
        local fn = registry[name]
        if type(fn) == 'function' then
            local ok, value = pcall(fn, ...)
            if ok then return value end
        end
        return fallback
    end
    local acc = 0
    for i = 1, n do
        acc = (acc + native(names[(i & 3) + 1], 0, i)) % 1000003
    end
    return acc
end`,
  },
  {
    name: "hexloop",
    note: "string work in a Lua loop (per-byte decode)",
    n: 40000,
    setup: ``,
    body: String.raw`function(n)
    local acc = 0
    for i = 1, n do
        local hex = string.format('%016x', (i * 2654435761) % 4294967296)
        local sum = 0
        for j = 1, #hex, 2 do
            sum = sum + tonumber(string.sub(hex, j, j + 1), 16)
        end
        acc = (acc + sum) % 1000003
    end
    return acc
end`,
  },
  {
    name: "hexgsub",
    note: "the same job as one C call (string.gsub with a replacement table)",
    n: 40000,
    setup: String.raw`local pairsTable = {}
for i = 0, 255 do pairsTable[string.format('%02x', i)] = string.char(i) end`,
    body: String.raw`function(n)
    local acc = 0
    for i = 1, n do
        local hex = string.format('%032x', i * 7919)
        local raw, count = hex:gsub('%x%x', pairsTable)
        acc = (acc + #raw + count + raw:byte(1)) % 1000003
    end
    return acc
end`,
  },
  {
    name: "tables",
    note: "small table churn (state samples, report payloads)",
    n: 80000,
    setup: ``,
    body: String.raw`function(n)
    local acc = 0
    for i = 1, n do
        local t = { x = i, y = i * 2, z = i * 3 }
        t.w = t.x + t.y
        local list = { t.x, t.y, t.z, t.w }
        table.insert(list, i)
        acc = (acc + t.w + #list + table.remove(list)) % 1000003
    end
    return acc
end`,
  },
  {
    name: "closures",
    note: "closure creation + pcall, an error now and then (confirm(), event handlers)",
    n: 150000,
    setup: ``,
    body: String.raw`function(n)
    local acc = 0
    for i = 1, n do
        local f = function(a) return a + i end
        local ok, v = pcall(f, acc)
        acc = (acc + v) % 1000003
        if i % 97 == 0 then pcall(error, 'x') end
    end
    return acc
end`,
  },
  {
    name: "detect",
    note: "a detection body: reads, float math, branches, strike bookkeeping",
    n: 250000,
    setup: ``,
    body: String.raw`function(n)
    local sqrt = math.sqrt
    local state = { strikes = 0, lastX = 0.0, lastY = 0.0, lastZ = 0.0, lastAt = 0, struckAt = -100000 }
    local policy = { maxSpeed = 15.0, window = 8000, threshold = 2 }
    local function sample(i)
        local t = i * 16
        local x = (i % 97) * 1.5 + (i & 7) * 0.25
        local y = (i % 53) * 0.75
        local z = (i % 11) * 0.1
        local speed = (i % 40) * 0.5
        return t, x, y, z, speed
    end
    local bans = 0
    for i = 1, n do
        local t, x, y, z, speed = sample(i)
        local dx, dy, dz = x - state.lastX, y - state.lastY, z - state.lastZ
        local dist = sqrt(dx * dx + dy * dy + dz * dz)
        local dt = (t - state.lastAt) / 1000.0
        if dt > 0 and dist > 20.0 then
            local rate = dist / dt
            if rate > policy.maxSpeed and speed < 2.0 then
                if t - state.struckAt > policy.window then state.strikes = 0 end
                state.strikes = state.strikes + 1
                state.struckAt = t
                if state.strikes >= policy.threshold then
                    bans = bans + 1
                    state.strikes = 0
                end
            end
        end
        state.lastX, state.lastY, state.lastZ, state.lastAt = x, y, z, t
    end
    return bans
end`,
  },
  {
    name: "report",
    note: "string.format / sub / find (ban reasons, log lines)",
    n: 40000,
    setup: ``,
    body: String.raw`function(n)
    local acc = 0
    for i = 1, n do
        local reason = string.format('%s #%d: dist=%.1f speed=%.2f res=%s', 'Teleport', i, (i % 500) * 1.5, (i % 40) * 0.5, 'res_' .. (i % 90))
        local clipped = #reason > 64 and reason:sub(1, 64) or reason
        if clipped:find('dist=', 1, true) then acc = acc + #clipped end
        acc = acc % 1000003
    end
    return acc
end`,
  },
  {
    name: "ledger",
    note: "packed counters in a keyed table (the strike ledger shape)",
    n: 400000,
    setup: ``,
    body: String.raw`function(n)
    local ledger = {}
    local acc = 0
    for i = 1, n do
        local key = 'strike:' .. (i & 31)
        local entry = ledger[key]
        local count, startedAt = 0, i
        if entry then
            count = entry >> 32
            startedAt = entry & 0xFFFFFFFF
        end
        if i - startedAt > 200 then count = 0; startedAt = i end
        count = count + 1
        ledger[key] = (count << 32) | startedAt
        acc = (acc + count) % 1000003
    end
    return acc
end`,
  },
];
