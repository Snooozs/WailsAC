import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { lua, lauxlib, lualib, to_luastring } from "fengari";

// Normalised because the comparisons below are exact multi-line template literals: on a CRLF
// working copy (git autocrlf on Windows) every one of them silently matches nothing and reports as
// if the wrapper had regressed. The text is only ever compared and compiled, never hashed.
const client = readFileSync(new URL("../Wails/stuff/client/client.lua", import.meta.url), "utf8")
  .replace(/\r\n?/g, "\n");
const first = client.indexOf("threadRuntime.wrap = function(");
const last = client.indexOf("threadRuntime.create = function(fn, gameplayWorkerName)", first);
assert.ok(first >= 0 && last > first);
const wrapper = client.slice(first, last);
const oldMetadata = `        local sourceLabel = 'unknown'
        if Trusted.debug.getinfo then
            local infoOk, info = Trusted.pcall(Trusted.debug.getinfo, fn, 'S')
            if infoOk and Trusted.type(info) == 'table' and info.short_src then
                sourceLabel = Trusted.tostring(info.short_src) .. ':' .. Trusted.tostring(info.linedefined)
            end
        end`;
const newMetadata = `            local sourceLabel = 'unknown'
            if sourceGetInfo then
                local infoOk, info = sourcePcall(sourceGetInfo, sourceFn, 'S')
                if infoOk and Trusted.type(info) == 'table' and info.short_src then
                    sourceLabel = Trusted.tostring(info.short_src) .. ':' .. Trusted.tostring(info.linedefined)
                end
            end
`;
assert.equal(wrapper.split(newMetadata).length, 2, "one error-only metadata lookup");
assert.equal(wrapper.split("local sourceFn, sourceGetInfo, sourcePcall = fn, Trusted.debug.getinfo, Trusted.pcall").length, 2);
// Restore the exact previous placement and worker call as the reference, not a second model.
const reference = wrapper
  .replace("        local sourceFn, sourceGetInfo, sourcePcall = fn, Trusted.debug.getinfo, Trusted.pcall", oldMetadata)
  .replace("sourcePcall(sourceFn, ...)", "Trusted.pcall(fn, ...)")
  .replace(newMetadata, "");

const vector = `
local checked = 0
local function pack(...) return table.pack(...) end
local function equalTuple(a, b)
  assert(a.n == b.n, 'return arity changed')
  for i = 1, a.n do assert(a[i] == b[i], 'return value changed: ' .. i) end
end
local function make(optimized, behavior, infoMode, ownerMode, yieldFirst, mutate, poisonPcall)
  local calls = { info = 0, replacementInfo = 0, pcall = 0, replacementPcall = 0,
    body = 0, owner = 0, report = 0, tamper = 0 }
  local Trusted = { type = type, tostring = tostring, table = table,
    coroutine = coroutine, WailsCoroutines = {}, debug = {} }
  Trusted.pcall = function(fn, ...)
    calls.pcall = calls.pcall + 1
    return pcall(fn, ...)
  end
  local threadRuntime = {}
  local function reportTamper(kind, detail)
    calls.tamper = calls.tamper + 1
    calls.tamperDetail = kind .. ':' .. detail
  end
  local function reportScriptError(label, message)
    assert(Trusted.WailsCoroutines[coroutine.running()] == nil, 'report must follow lease cleanup')
    calls.report = calls.report + 1
    calls.label, calls.message = label, message
  end
  if optimized then ${wrapper} else ${reference} end
  local wrapped, body
  local function replacement() error('replacement failure', 0) end
  local function replacementInfo(fn, options)
    calls.replacementInfo = calls.replacementInfo + 1
    assert(fn == replacement and options == 'S', 'next invocation must inspect its own function')
    return { short_src = 'replacement.lua', linedefined = 71 }
  end
  local function changeTarget()
    for i = 1, 30 do
      local name = debug.getupvalue(wrapped, i)
      if name == 'fn' then debug.setupvalue(wrapped, i, replacement); return end
    end
    error('production fn cell not found')
  end
  body = function(...)
    calls.body = calls.body + 1
    assert(Trusted.WailsCoroutines[coroutine.running()] == true, 'worker must own its lease')
    equalTuple(pack(...), pack('input', nil, false, 19))
    if mutate then changeTarget(); Trusted.debug.getinfo = replacementInfo end
    if poisonPcall then
      Trusted.pcall = function()
        calls.replacementPcall = calls.replacementPcall + 1
        error('replacement pcall must not receive private worker references', 0)
      end
    end
    if yieldFirst then
      local resumed = pack(coroutine.yield('paused', nil, 17))
      equalTuple(resumed, pack(nil, false, 'resume'))
      assert(Trusted.WailsCoroutines[coroutine.running()] == true, 'yield must retain the lease')
    end
    if behavior == 'error' then error('worker failure', 0) end
    if behavior == 'empty' then return end
    return nil, false, 0, 'tail', nil
  end
  if infoMode ~= 'absent' then
    Trusted.debug.getinfo = function(fn, options)
      calls.info = calls.info + 1
      assert(fn == body and options == 'S', 'metadata must use the invocation entry function')
      if infoMode == 'throw' then error('metadata read failed', 0) end
      if infoMode == 'nil' then return nil end
      if infoMode == 'malformed' then return false end
      if infoMode == 'missing-source' then return { linedefined = 41 } end
      return { short_src = 'worker.lua', linedefined = 41 }
    end
  end
  local function owner(operation, name, thread, fn)
    calls.owner = calls.owner + 1
    assert(operation == 'bind' and name == 'fixture' and thread == coroutine.running())
    assert(fn == body or fn == replacement)
    return ownerMode ~= 'reject'
  end
  local function otherOwner() error('minority registrar must not execute') end
  local name
  if ownerMode ~= 'none' then name = 'fixture' end
  wrapped = threadRuntime.wrap(body, name, owner, owner, owner,
    ownerMode == 'minority' and otherOwner or owner, owner)
  local function invoke()
    local co = coroutine.create(wrapped)
    local result = pack(coroutine.resume(co, 'input', nil, false, 19))
    assert(result[1] == true, result[2])
    if coroutine.status(co) ~= 'dead' then
      equalTuple(result, pack(true, 'paused', nil, 17))
      assert(Trusted.WailsCoroutines[co] == true)
      assert(calls.info == (optimized and 0 or infoMode ~= 'absent' and 1 or 0),
        'a suspended worker must not pay for diagnostic metadata')
      result = pack(coroutine.resume(co, nil, false, 'resume'))
      assert(result[1] == true, result[2])
    end
    assert(coroutine.status(co) == 'dead' and Trusted.WailsCoroutines[co] == nil)
    return result
  end
  assert(threadRuntime.wrap(7) == 7 and threadRuntime.wrap(nil) == nil)
  return invoke, calls
end
for _, behavior in ipairs({ 'empty', 'returns', 'error' }) do
  for _, infoMode in ipairs({ 'valid', 'absent', 'throw', 'nil', 'malformed', 'missing-source' }) do
    for _, ownerMode in ipairs({ 'none', 'accepted', 'minority', 'reject' }) do
      for _, yieldFirst in ipairs({ false, true }) do
        for _, mutate in ipairs({ false, true }) do
          local oldRun, oldCalls = make(false, behavior, infoMode, ownerMode, yieldFirst, mutate)
          local newRun, newCalls = make(true, behavior, infoMode, ownerMode, yieldFirst, mutate)
          equalTuple(oldRun(), newRun())
          for _, key in ipairs({ 'body', 'owner', 'report', 'tamper', 'label', 'message', 'tamperDetail', 'replacementInfo' }) do
            assert(oldCalls[key] == newCalls[key], 'behavior changed: ' .. key)
          end
          local expectedInfo = ownerMode ~= 'reject' and infoMode ~= 'absent' and 1 or 0
          assert(oldCalls.info == expectedInfo)
          assert(newCalls.info == (behavior == 'error' and expectedInfo or 0))
          assert(oldCalls.pcall - newCalls.pcall == (behavior ~= 'error' and expectedInfo or 0),
            'successful invocations must omit exactly the metadata pcall')
          if mutate and ownerMode ~= 'reject' then
            equalTuple(oldRun(), newRun())
            assert(newCalls.label == 'replacement.lua:71' and newCalls.message == 'replacement failure')
            assert(oldCalls.label == newCalls.label and oldCalls.message == newCalls.message)
            assert(oldCalls.replacementInfo == 1 and newCalls.replacementInfo == 1,
              'metadata reference may not survive into another invocation')
          end
          checked = checked + 1
        end
      end
    end
  end
end
for _, behavior in ipairs({ 'returns', 'error' }) do
  for _, infoMode in ipairs({ 'valid', 'absent', 'throw' }) do
    for _, yieldFirst in ipairs({ false, true }) do
      for _, mutate in ipairs({ false, true }) do
        local oldRun, oldCalls = make(false, behavior, infoMode, 'accepted', yieldFirst, mutate, true)
        local newRun, newCalls = make(true, behavior, infoMode, 'accepted', yieldFirst, mutate, true)
        equalTuple(oldRun(), newRun())
        for _, key in ipairs({ 'body', 'owner', 'report', 'tamper', 'label', 'message', 'replacementInfo' }) do
          assert(oldCalls[key] == newCalls[key], 'pcall mutation changed behavior: ' .. key)
        end
        assert(oldCalls.replacementPcall == 0 and newCalls.replacementPcall == 0,
          'a replaced pcall must never receive the entry worker or metadata reader')
        checked = checked + 1
      end
    end
  end
end
return checked
`;
const state = lauxlib.luaL_newstate();
lualib.luaL_openlibs(state);
try {
  const status = lauxlib.luaL_dostring(state, to_luastring(vector));
  assert.equal(status, lua.LUA_OK, lua.lua_tojsstring(state, -1));
  console.log(`Thread error metadata: ${lua.lua_tonumber(state, -1)} equivalence cases passed; successful starts skip getinfo/pcall, errors retain labels and leases.`);
} finally {
  lua.lua_close(state);
}
