import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { lua, lauxlib, lualib, to_luastring } from "fengari";

const client = readFileSync(new URL("../Wails/stuff/client/client.lua", import.meta.url), "utf8");
const start = client.indexOf("protectedHandlerLedger = (function()");
const end = client.indexOf("Trusted.rawset(privateInternalApis, 'ProtectedHandlerLedger'", start);
assert.ok(start >= 0 && end > start, "extract the full production ledger");
const production = client.slice(start, end);
const hotStart = production.indexOf("        if operation == 'record' then");
const hotEnd = production.indexOf("        local recordsIntact, retirementsIntact", hotStart);
assert.ok(hotStart >= 0 && hotEnd > hotStart);
assert.doesNotMatch(production.slice(hotStart, hotEnd), /read(?:Record|Retirement)Capsule\(/);
// Only restore the two original call sites. Both reference decoders and all journal operations
// still come from the production source, including their independent protected capsule reads.
const reference = production.slice(0, hotStart) + `        if operation == 'record' then
            return readRecordCapsule(Trusted.rawget(records, value))
        end
        if operation == 'active' then
            for index = 1, retirementCount do
                local registration, retirementIntact = readRetirementCapsule(
                    Trusted.rawget(retirements, index)
                )
                if retirementIntact ~= true then return true, false end
                if registration == value then return false, true end
            end
            return true, true
        end
` + production.slice(hotEnd);
function counted(source) {
  for (const kind of ["Record", "Retirement"]) {
    const declaration = `local function read${kind}Capsule(capsule)`;
    assert.equal(source.split(declaration).length, 2);
    source = source.replace(declaration, `${declaration} calls.${kind} = calls.${kind} + 1`);
  }
  return source;
}

const vector = `
local checked = 0
local fields = { 'eventName', 'entry', 'handlers', 'key', 'callback', 'innerCallback',
  'callbackCells', 'registration', 'networked', 'hadSafeForNet', 'safeForNet', 'retirable' }
local registrations, records = {}, {}
for i = 1, 100 do
  registrations[i] = {}
  records[i] = { eventName = 'event:' .. i, entry = {}, handlers = {}, key = i,
    callback = function() end, innerCallback = function() end, callbackCells = { 1, 2, 3 },
    registration = registrations[i], networked = i % 2 == 0, hadSafeForNet = i % 3 == 0,
    safeForNet = i % 3 == 0 and true or nil, retirable = true }
end
local function sameTuple(a, b, recordResult)
  assert(a.n == b.n, 'return arity changed')
  for i = 1, a.n do
    if i == 1 and recordResult and type(a[i]) == 'table' then
      assert(type(b[i]) == 'table' and a[i] ~= b[i], 'record must remain a fresh table')
      local countA, countB = 0, 0
      for key, value in next, a[i] do countA = countA + 1; assert(b[i][key] == value, key) end
      for _ in next, b[i] do countB = countB + 1 end
      assert(countA == countB, 'record field set changed')
    else assert(a[i] == b[i], 'return value changed: ' .. i) end
  end
end
local function make(optimized, count, retired)
  local calls = { Record = 0, Retirement = 0, pcall = 0 }
  local trace = {}
  local function note(text) trace[#trace + 1] = text end
  local Trusted = { rawset = rawset, next = next, math = math }
  Trusted.rawget = function(t, key)
    note('rawget:' .. type(key) .. ':' .. (type(key) == 'number' and key or ''))
    return rawget(t, key)
  end
  Trusted.type = function(value) note('type:' .. type(value)); return type(value) end
  Trusted.pcall = function(...)
    calls.pcall = calls.pcall + 1; note('pcall'); return pcall(...)
  end
  local LPH_ATTRIBUTES, VM, PRESET, ERROR_HANDLING = function() end, function() end, function() end, function() end
  local protectedHandlerLedger
  if optimized then ${counted(production)} else ${counted(reference)} end
  for i = 1, count do assert(protectedHandlerLedger('append', records[i]) == i) end
  for i = 1, retired do assert(protectedHandlerLedger('retire', registrations[i])) end
  assert(protectedHandlerLedger('count') == count)
  local function cell(name)
    for i = 1, 30 do
      local key, value = debug.getupvalue(protectedHandlerLedger, i)
      if key == name then return value end
    end
    error('missing production upvalue: ' .. name)
  end
  local function reset()
    calls.Record, calls.Retirement, calls.pcall = 0, 0, 0
    for key in next, trace do trace[key] = nil end
  end
  reset()
  return { ledger = protectedHandlerLedger, calls = calls, trace = trace, cell = cell,
    reset = reset, Trusted = Trusted, note = note }
end
local function compare(a, b, operation, value)
  a.reset(); b.reset()
  local old = table.pack(a.ledger(operation, value))
  local new = table.pack(b.ledger(operation, value))
  sameTuple(old, new, operation == 'record')
  assert(table.concat(a.trace, '|') == table.concat(b.trace, '|'), 'read/call/validation order changed')
  assert(a.calls.pcall == b.calls.pcall, 'protected reads changed')
  checked = checked + 1
  return old, new
end
local function recordCapsule(fixture, mode)
  if mode == 'nil' then return nil end
  if mode == 'false' then return false end
  if mode == 'number' then return 7 end
  if mode == 'callable-table' then return setmetatable({}, { __call = function() error('not a function') end }) end
  local run = 0
  return function()
    run = run + 1; fixture.note('record-capsule:' .. run)
    if mode == 'throw' then error('broken', 0) end
    if mode == 'empty' then return end
    local values = {}
    for i, key in ipairs(fields) do values[i] = records[1][key] end
    values[13] = true
    if mode == 'false-seal' then values[13] = false end
    if mode == 'numeric-seal' then values[13] = 1 end
    if mode == 'missing-seal' then values[13] = nil end
    if mode == 'nil-fields' then values = { [13] = true } end
    if mode == 'live' then values[1] = 'changed:' .. run end
    if mode == 'replace-pcall' then
      fixture.Trusted.pcall = function(...)
        fixture.calls.pcall = fixture.calls.pcall + 1
        fixture.note('replacement-pcall'); return pcall(...)
      end
    end
    return table.unpack(values, 1, 13)
  end
end
for _, mode in ipairs({ 'nil', 'false', 'number', 'callable-table', 'throw', 'empty',
  'false-seal', 'numeric-seal', 'missing-seal', 'nil-fields', 'valid', 'live', 'replace-pcall' }) do
  local a, b = make(false, 3, 0), make(true, 3, 0)
  a.cell('records')[1] = recordCapsule(a, mode)
  b.cell('records')[1] = recordCapsule(b, mode)
  local _, first = compare(a, b, 'record', 1)
  if type(first[1]) == 'table' then first[1].eventName = 'caller-mutation'; first[1].extra = true end
  local _, second = compare(a, b, 'record', 1)
  if type(second[1]) == 'table' then
    assert(second[1] ~= first[1] and second[1].extra == nil and second[1].eventName ~= 'caller-mutation')
  end
  compare(a, b, 'record', 2)
  compare(a, b, 'record', 999)
end
local function retirementCapsule(fixture, mode, index)
  if mode == 'nil' then return nil end
  if mode == 'table' then return {} end
  return function()
    fixture.note('retirement-capsule:' .. index)
    if mode == 'throw' then error('broken', 0) end
    if mode == 'empty' then return end
    if mode == 'bad-registration' then return false, true end
    if mode == 'false-seal' then return registrations[index], false end
    if mode == 'numeric-seal' then return registrations[index], 1 end
    if mode == 'replace-next' then
      fixture.cell('retirements')[index + 1] = function()
        fixture.note('replacement-next'); return registrations[4], true
      end
    end
    if mode == 'replace-type' then
      fixture.Trusted.type = function(value)
        fixture.note('replacement-type:' .. type(value)); return type(value)
      end
    end
    return registrations[index], true
  end
end
for _, mode in ipairs({ 'nil', 'table', 'throw', 'empty', 'bad-registration',
  'false-seal', 'numeric-seal', 'valid', 'replace-next', 'replace-type' }) do
  for position = 1, 3 do
    for target = 1, 4 do
      local a, b = make(false, 4, 3), make(true, 4, 3)
      for index = 1, 3 do
        a.cell('retirements')[index] = retirementCapsule(a, index == position and mode or 'valid', index)
        b.cell('retirements')[index] = retirementCapsule(b, index == position and mode or 'valid', index)
      end
      compare(a, b, 'active', registrations[target])
    end
  end
end
-- A hostile equality metamethod must see the same number/order of live comparisons.
for _, matchOn in ipairs({ 1, 2, 3, 4 }) do
  local a, b = make(false, 4, 3), make(true, 4, 3)
  local function install(fixture)
    local equalCalls = 0
    local mt = { __eq = function()
      equalCalls = equalCalls + 1; fixture.note('eq:' .. equalCalls); return equalCalls == matchOn
    end }
    for index = 1, 3 do
      local registration = setmetatable({}, mt)
      fixture.cell('retirements')[index] = function() return registration, true end
    end
    return setmetatable({}, mt)
  end
  local targetA, targetB = install(a), install(b)
  sameTuple(table.pack(a.ledger('active', targetA)), table.pack(b.ledger('active', targetB)))
  assert(table.concat(a.trace, '|') == table.concat(b.trace, '|'))
  checked = checked + 1
end
-- Cold operations keep their helpers: append/retire/compaction/count remain the original code.
do
  local a, b = make(false, 95, 12), make(true, 95, 12)
  compare(a, b, 'retire', registrations[1])
  compare(a, b, 'append', records[96])
  compare(a, b, 'append', records[97])
  local count = compare(a, b, 'count')
  assert(count[1] == 85 and count[2] == true)
  for index = 1, 85 do compare(a, b, 'record', index) end
  compare(a, b, 'active', registrations[13])
end
do
  local a, b = make(false, 40, 12), make(true, 40, 12)
  for index = 1, 40 do
    local old = table.pack(a.ledger('record', index))
    local new = table.pack(b.ledger('record', index))
    sameTuple(old, new, true)
    sameTuple(table.pack(a.ledger('active', old[1].registration)), table.pack(b.ledger('active', new[1].registration)))
  end
  assert(a.calls.Record == 40 and a.calls.Retirement == 414)
  assert(b.calls.Record == 0 and b.calls.Retirement == 0)
  assert(a.calls.pcall == 454 and b.calls.pcall == 454)
  assert(table.concat(a.trace, '|') == table.concat(b.trace, '|'))
  checked = checked + 1
end
return checked
`;
const state = lauxlib.luaL_newstate();
lualib.luaL_openlibs(state);
try {
  const status = lauxlib.luaL_dostring(state, to_luastring(vector));
  assert.equal(status, lua.LUA_OK, lua.lua_tojsstring(state, -1));
  console.log(`Event-ledger decoders: ${lua.lua_tonumber(state, -1)} equivalence cases passed; 40/12 audit removes 454 helper calls, retains 454 protected reads.`);
} finally {
  lua.lua_close(state);
}
