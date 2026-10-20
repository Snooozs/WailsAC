import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { lua, lauxlib, lualib, to_luastring } from "fengari";

const server = readFileSync(new URL("../Wails/stuff/server/server.lua", import.meta.url), "utf8");
function extract(start, end) {
  const first = server.indexOf(start, server.indexOf("WailsSessionSecurityPrivate.autoClientLoaderBroker = {"));
  const last = server.indexOf(end, first);
  assert.ok(first >= 0 && last > first, start);
  return server.slice(first, last);
}
const prepare = extract("WailsSessionSecurityPrivate.prepareAutoClientLoaderPayload = function", "WailsSessionSecurityPrivate.isAutoClientLoaderSessionReady = function");
const acknowledgements = extract("WailsSessionSecurityPrivate.autoClientLoaderFileChunkCount = function", "WailsSessionSecurityPrivate.sendAutoClientLoaderStatus = function");
const worker = extract("WailsSessionSecurityPrivate.startAutoClientLoaderTransferWorker = function", "WailsSessionSecurityPrivate.trackAutoClientLoaderPlayer = function");
const lifecycle = extract("AddEventHandler('onResourceStop', function(stoppedResource)", "exports('IsAutoClientLoaderReady', function(serverId)");
const stateFunctions = extract("WailsSessionSecurityPrivate.forgetAutoClientLoaderResource = function", "WailsSessionSecurityPrivate.failAutoClientLoaderPlayer = function");
const base64 = extract("WailsSessionSecurityPrivate.base64Alphabet =", "WailsSessionSecurityPrivate.prepareAutoClientLoaderPayload = function");
const deadline = extract("WailsSessionSecurityPrivate.startAutoClientLoaderDeliveryDeadline = function", "WailsSessionSecurityPrivate.autoClientLoaderFileChunkCount = function");
// The cache lifetime follows private prepared files; changing chunk size would require another key.
assert.equal((server.match(/\bchunkBytes\s*=/g) || []).length, 1);
assert.match(server, /chunkBytes = 64 \* 1024/);
assert.doesNotMatch(server, /\bentry\.fileCode\s*=(?!=)/);

const vector = `
local chunkBytes = 65536
local broker = { chunkBytes = chunkBytes, maxChunksPerFile = 4096,
  latentBps = 1048576, resendMs = 100, chunkWindow = 16, frameBytes = 102400, maxFiles = 1024, maxPayloadBytes = 209715200,
  payloads = {}, players = {} }
local WailsSessionSecurityPrivate = { autoClientLoaderBroker = broker }
local private = WailsSessionSecurityPrivate
local sources = {
  ['large.lua'] = string.rep('abcdef', 21846),
  ['exact.lua'] = string.rep('x', chunkBytes),
  ['empty.lua'] = '',
}
local filenames = { 'large.lua', 'exact.lua', 'empty.lua' }
local hashCalls, reads, sends, executionWaits, hashInputs = 0, 0, 0, 0, {}
-- Instrument the unchanged checksum boundary, not an alternative production algorithm.
local function checksum(value)
  local result = 0
  for index = 1, #value do result = (result * 31 + string.byte(value, index)) % 1000003 end
  return result
end
private.autoClientLoaderHash = function(value)
  hashCalls = hashCalls + 1
  hashInputs[#hashInputs + 1] = value
  return checksum(value)
end
private.isAutoClientLoaderResource = function(name) return name == 'fixture' end
private.autoClientLoaderSafePath = function(name) return sources[name] ~= nil end
local trustedPcall = pcall
local function GetNumResourceMetadata() return #filenames end
local function GetResourceMetadata(_, _, index) return filenames[index + 1] end
local function trustedLoadResourceFile(_, name) reads = reads + 1; return sources[name] end
${prepare}
${acknowledgements}
local transferredLogs = 0
private.logAutoClientLoaderStep = function(_, _, step) if step == 'transferred' then transferredLogs = transferredLogs + 1 end end
local handlers, threads = {}, {}
local function AddEventHandler(name, fn) handlers[name] = fn end
private.forgetAutoClientLoaderResource = function()
  for _, state in pairs(broker.players) do state.current = false end
end
${lifecycle}
private.autoClientLoaderStateCurrent = function(id, state)
  return state.current and broker.players[id] == state
end
private.startAutoClientLoaderDeliveryDeadline = function() end
private.failAutoClientLoaderPlayer = function() error('unexpected transfer failure') end
local function CreateThread(fn) threads[#threads + 1] = { co = coroutine.create(fn) } end
-- The worker must not park on the client's execution ACK any more; transfers are pipelined.
local function Wait(ms)
  if ms == 100 then executionWaits = executionWaits + 1 end
  coroutine.yield(ms)
end
local LPH_ATTRIBUTES, VM, PRESET, ERROR_HANDLING = function() end, function() end, function() end, function() end
${base64}
local frames = 0
local function sendChunk(id, payload)
  sends = sends + 1
  local fileIndex, chunkIndex, chunkChecksum = payload.fileIndex, payload.chunkIndex, payload.chunkChecksum
  local state = broker.players[id]
  local delivery = state.delivered.fixture
  local entry = delivery.prepared.files[fileIndex]
  assert(payload.resource == 'fixture' and payload.token == 'token-' .. id)
  assert(payload.fileCount == #filenames and payload.fileName == entry.fileName and payload.fileChecksum == entry.checksum)
  assert(payload.chunkCount == private.autoClientLoaderFileChunkCount(entry.fileCode))
  local data = entry.fileCode:sub((chunkIndex - 1) * chunkBytes + 1, chunkIndex * chunkBytes)
  assert(payload.data == private.base64Encode(data), 'the wire carries exactly the base64 of the chunk bytes')
  assert(chunkChecksum == checksum(data), 'cached hash must cover exactly the sent bytes')
  assert(type(chunkChecksum) == 'number')
  local key = fileIndex .. ':' .. chunkIndex
  state.attempts[key] = (state.attempts[key] or 0) + 1
  if id ~= 6 and not (id == 1 and fileIndex == 1 and chunkIndex == 1 and state.attempts[key] == 1) then
    delivery.ackedChunks[fileIndex][chunkIndex] = true
  end
end
local function sendSecureControl(id, kind, frame)
  assert(kind == 'clientloader_chunks', 'chunks travel only on the encrypted control channel')
  assert(type(frame.chunks) == 'table' and #frame.chunks >= 1)
  frames = frames + 1
  for _, payload in ipairs(frame.chunks) do sendChunk(id, payload) end
  return true
end
${worker}
local function start(id, prepared)
  local state = { current = true, transferQueue = { 'fixture' }, queuedResources = { fixture = true },
    completed = {}, attempts = {}, delivered = { fixture = {
      prepared = prepared, token = 'token-' .. id, ackedChunks = {} } } }
  broker.players[id] = state
  private.startAutoClientLoaderTransferWorker(id, state)
  threads[#threads].id = id
  return state
end
local function drain()
  for tick = 1, 200 do
    local alive = false
    for _, thread in ipairs(threads) do
      if coroutine.status(thread.co) ~= 'dead' then
        alive = true
        local ok, message = coroutine.resume(thread.co)
        assert(ok, message)
      end
    end
    if not alive then threads = {}; return end
  end
  error('transfer did not drain')
end
local prepared = assert(private.prepareAutoClientLoaderPayload('fixture'))
assert(hashCalls == 3 and reads == 3)
local first, second = start(1, prepared), start(2, private.prepareAutoClientLoaderPayload('fixture'))
assert(first.delivered.fixture.prepared == second.delivered.fixture.prepared)
drain()
assert(hashCalls == 8 and reads == 3, 'three file hashes plus five unique chunk hashes, not per player/resend')
assert(sends == 11 and executionWaits == 0)
assert(frames == 7, 'small chunks share a frame: 3 frames per player plus one resend')
assert(first.attempts['1:1'] == 2 and second.attempts['1:1'] == 1)
assert(private.autoClientLoaderAllChunksAcknowledged(first.delivered.fixture))
assert(private.autoClientLoaderAllChunksAcknowledged(second.delivered.fixture))
assert(not first.transferWorkerRunning and not second.transferWorkerRunning)
assert(prepared.files[3].chunkChecksums[1] == 0, 'zero checksum must be a cache hit')
start(3, prepared)
drain()
assert(hashCalls == 8 and sends == 16)

-- Execute the production stop/start handlers: the same resource name must not retain old hashes.
handlers.onResourceStop('fixture')
assert(broker.payloads.fixture == nil)
sources['large.lua'] = string.rep('q', chunkBytes + 7)
local fresh = assert(private.prepareAutoClientLoaderPayload('fixture'))
assert(fresh ~= prepared and fresh.files[1].chunkChecksums == nil)
start(4, fresh)
drain()
assert(hashCalls == 15 and sends == 20, 'new generation needs three file hashes and four chunk hashes')
handlers.onResourceStart('fixture')
assert(broker.payloads.fixture == nil)
local restarted = assert(private.prepareAutoClientLoaderPayload('fixture'))
assert(restarted ~= fresh and restarted.files[1].chunkChecksums == nil)
start(5, restarted)
drain()
assert(hashCalls == 22 and sends == 24 and executionWaits == 0)
assert(transferredLogs == 5, 'one transfer timing line per fully acknowledged delivery')

-- The window bounds unacknowledged chunks for the whole player, not per resource.
broker.chunkWindow = 2
broker.frameBytes = 1 -- one chunk per frame, so the frame window equals the chunk count
local silent = start(6, restarted)
for _ = 1, 20 do
  local ok, message = coroutine.resume(threads[1].co)
  assert(ok, message)
  local distinct = 0
  for _ in pairs(silent.attempts) do distinct = distinct + 1 end
  assert(distinct <= 2, 'more chunks outstanding than the window allows')
end
for fileIndex, entry in ipairs(restarted.files) do
  for chunkIndex = 1, private.autoClientLoaderFileChunkCount(entry.fileCode) do
    silent.delivered.fixture.ackedChunks[fileIndex] = silent.delivered.fixture.ackedChunks[fileIndex] or {}
    silent.delivered.fixture.ackedChunks[fileIndex][chunkIndex] = true
  end
end
drain()
assert(transferredLogs == 6 and not silent.transferWorkerRunning)
return 'PASS'
`;
const state = lauxlib.luaL_newstate();
lualib.luaL_openlibs(state);
try {
  const status = lauxlib.luaL_dostring(state, to_luastring(vector));
  assert.equal(status, lua.LUA_OK, lua.lua_tojsstring(state, -1));
} finally {
  lua.lua_close(state);
}
console.log("Clientloader checksum cache: shared players, retransmit, empty/tail chunks, no execution wait and restart invalidation passed.");

const restartVector = `
for _, phase in ipairs({ 'chunk', 'resend' }) do
  local broker = { chunkBytes = 65536, latentBps = 1048576, maxChunksPerFile = 4096,
    resendMs = 100, chunkWindow = 16, frameBytes = 102400, timeoutMs = 80000, maxFiles = 1024, maxPayloadBytes = 209715200,
    players = {}, payloads = {} }
  local WailsSessionSecurityPrivate = { autoClientLoaderBroker = broker }
  local private = WailsSessionSecurityPrivate
  local sources = { fixture = { string.rep('a', 65543), 'old tail' }, other = { 'other bytes' } }
  local filenames = { 'main.lua', 'tail.lua' }
  local hashCalls, reads = 0, 0
  local function checksum(value)
    return #value * 31 + (string.byte(value, 1) or 0) + (string.byte(value, -1) or 0)
  end
  private.autoClientLoaderHash = function(value) hashCalls = hashCalls + 1; return checksum(value) end
  private.isAutoClientLoaderResource = function(name) return sources[name] ~= nil end
  private.autoClientLoaderSafePath = function(name) return name == filenames[1] or name == filenames[2] end
  local trustedPcall = pcall
  local function GetNumResourceMetadata(name) return #sources[name] end
  local function GetResourceMetadata(_, _, index) return filenames[index + 1] end
  local function trustedLoadResourceFile(name, file)
    reads = reads + 1
    return sources[name][file == filenames[1] and 1 or 2]
  end
  local handlers, threads, sent, deliveries, restarted = {}, {}, {}, {}, false
  local function AddEventHandler(name, fn) handlers[name] = fn end
  local function GetPlayerName() return 'fixture player' end
  local function GetGameTimer() return 1 end
  local function CreateThread(fn) threads[#threads + 1] = coroutine.create(fn) end
  local function Wait(ms) coroutine.yield(ms) end
  private.failAutoClientLoaderPlayer = function() error('unexpected transfer failure: ' .. phase) end
  ${prepare}
  ${acknowledgements}
  private.logAutoClientLoaderStep = function() end
  ${stateFunctions}
  ${deadline}
  ${lifecycle}
  local activeToken
  local LPH_ATTRIBUTES, VM, PRESET, ERROR_HANDLING = function() end, function() end, function() end, function() end
  ${base64}
  local frames = 0
  local function sendChunk(id, payload)
    local fields = 0
    for field in pairs(payload) do
      fields = fields + 1
      assert(({ resource = 1, token = 1, fileCount = 1, fileIndex = 1, fileName = 1, fileChecksum = 1,
        chunkIndex = 1, chunkCount = 1, data = 1, chunkChecksum = 1 })[field], 'unexpected wire field ' .. field)
    end
    assert(fields == 10, 'cache fields must never enter the wire payload')
    local targetResource, token, fileCount, fileIndex, fileName = payload.resource, payload.token,
      payload.fileCount, payload.fileIndex, payload.fileName
    local fileChecksum, chunkIndex, chunkCount, chunkChecksum = payload.fileChecksum,
      payload.chunkIndex, payload.chunkCount, payload.chunkChecksum
    assert(not restarted or token ~= 'old', 'invalidated delivery sent another chunk: ' .. phase)
    local delivery = deliveries[token]
    local resource = token == 'other' and 'other' or 'fixture'
    local entry = delivery.prepared.files[fileIndex]
    local data = entry.fileCode:sub((chunkIndex - 1) * broker.chunkBytes + 1, chunkIndex * broker.chunkBytes)
    assert(targetResource == resource and id == 1)
    assert(fileCount == #delivery.prepared.files and fileName == entry.fileName)
    assert(fileChecksum == entry.checksum and chunkChecksum == checksum(data))
    assert(chunkCount == private.autoClientLoaderFileChunkCount(entry.fileCode))
    assert(payload.data == private.base64Encode(data))
    sent[#sent + 1] = token
    activeToken = token
    if token ~= 'old' then
      delivery.ackedChunks[fileIndex][chunkIndex] = true
    end
  end
  local function sendSecureControl(id, kind, frame)
    assert(kind == 'clientloader_chunks' and type(frame.chunks) == 'table')
    for field in pairs(frame) do assert(field == 'chunks', 'unexpected frame field ' .. field) end
    frames = frames + 1
    for _, payload in ipairs(frame.chunks) do sendChunk(id, payload) end
    return true
  end
  ${worker}
  local prepared = assert(private.prepareAutoClientLoaderPayload('fixture'))
  local otherPrepared = assert(private.prepareAutoClientLoaderPayload('other'))
  local oldDelivery = { token = 'old', prepared = prepared, ackedChunks = {} }
  local otherDelivery = { token = 'other', prepared = otherPrepared, ackedChunks = {} }
  deliveries.old, deliveries.other = oldDelivery, otherDelivery
  local state = { expected = { fixture = true, other = true }, completed = {},
    requested = { fixture = true, other = true }, delivered = { fixture = oldDelivery, other = otherDelivery },
    queuedResources = { fixture = true, other = true }, transferQueue = { 'fixture', 'other' } }
  broker.players[1] = state
  private.startAutoClientLoaderTransferWorker(1, state)
  local transfer = threads[1]
  -- Restart during the first frame's pacing wait, or during the first ACK wait.
  local found = false
  for step = 1, 20 do
    local ok, wait = coroutine.resume(transfer)
    assert(ok, wait)
    if (phase == 'chunk') == (wait ~= 50) then found = true; break end
  end
  assert(found, 'could not reach requested restart phase: ' .. phase)
  local startedThreads = 3
  assert(#threads == startedThreads and oldDelivery.transferStarted == true)
  assert(#sent == 4 and sent[4] == 'other', 'the next resource must stream while the previous one is unacknowledged')
  assert(frames == 1, 'chunks of several resources share one frame')
  local oldDeadline = threads[2]
  local oldHashCalls, oldReads, oldSends = hashCalls, reads, #sent
  handlers.onResourceStop('fixture')
  handlers.onResourceStart('fixture')
  restarted = true
  assert(private.autoClientLoaderStateCurrent(1, state), 'restart must retain the shared player worker')
  assert(state.delivered.fixture == nil and broker.payloads.fixture == nil)
  assert(state.delivered.other == otherDelivery and broker.payloads.other == otherPrepared)
  sources.fixture = { string.rep('q', 65545), 'new tail bytes' }
  local fresh = assert(private.prepareAutoClientLoaderPayload('fixture'))
  assert(fresh ~= prepared and fresh.files[1].chunkChecksums == nil)
  local replacement = { token = 'new', prepared = fresh, ackedChunks = {} }
  deliveries.new, state.delivered.fixture = replacement, replacement
  state.queuedResources.fixture = true
  state.transferQueue[#state.transferQueue + 1] = 'fixture'
  private.startAutoClientLoaderTransferWorker(1, state)
  assert(#threads == startedThreads, 'existing queue worker must resume, not create a parallel worker')
  assert(coroutine.resume(oldDeadline))
  assert(coroutine.resume(oldDeadline))
  assert(coroutine.status(oldDeadline) == 'dead')
  for step = 1, 30 do
    if coroutine.status(transfer) == 'dead' then break end
    local ok, wait = coroutine.resume(transfer)
    assert(ok, wait)
    assert(wait ~= 50, 'invalidated delivery must not keep its resend wait: ' .. phase)
    assert(wait ~= 100, 'the worker must not wait for execution: ' .. phase)
  end
  assert(coroutine.status(transfer) == 'dead' and state.transferWorkerRunning == false)
  assert(private.autoClientLoaderAllChunksAcknowledged(state.delivered.fixture))
  assert(private.autoClientLoaderAllChunksAcknowledged(state.delivered.other) and #state.transferQueue == 0)
  assert(#sent == oldSends + 3 and sent[oldSends + 1] == 'new' and sent[#sent] == 'new')
  assert(hashCalls == oldHashCalls + 5 and reads == oldReads + 2,
    'fresh snapshot requires two file hashes and three chunk hashes')
  assert(fresh.files[1].chunkChecksums[1] == checksum(sources.fixture[1]:sub(1, broker.chunkBytes)))
  assert(fresh.files[1].chunkChecksums[2] == checksum(sources.fixture[1]:sub(broker.chunkBytes + 1)))
  assert(prepared.files[1].chunkChecksums[1] ~= fresh.files[1].chunkChecksums[1])
  -- Deadlines of pipelined deliveries ('other', then 'new'): progress re-arms them, a stall fails
  -- exactly the one still pending, a completed one exits.
  assert(#threads == 4)
  for index = 3, 4 do assert(coroutine.resume(threads[index])) end
  state.completions = 1
  for index = 3, 4 do
    assert(coroutine.resume(threads[index]))
    assert(coroutine.status(threads[index]) == 'suspended', 'progress must re-arm the deadline')
  end
  state.completed.other = true
  local stalled
  private.failAutoClientLoaderPlayer = function(_, _, _, resources) stalled = resources[1] end
  for index = 3, 4 do
    assert(coroutine.resume(threads[index]))
    assert(coroutine.status(threads[index]) == 'dead', 'expired or completed delivery deadline must exit')
  end
  assert(stalled == 'fixture', 'only the stalled delivery may fail the player')
end
return 'PASS'
`;
const restartState = lauxlib.luaL_newstate();
lualib.luaL_openlibs(restartState);
try {
  const status = lauxlib.luaL_dostring(restartState, to_luastring(restartVector));
  assert.equal(status, lua.LUA_OK, lua.lua_tojsstring(restartState, -1));
} finally {
  lua.lua_close(restartState);
}
console.log("Clientloader in-flight restart: production lifecycle/deadlines, chunk/resend/execution waits, fresh hashes and unrelated queue order passed.");
