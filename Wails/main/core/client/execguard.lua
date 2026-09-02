
-- ----------------------------------------------------------------------------
-- [1b/4] Native-call stack validation ("IsValidExecution", ported 2026-07-23 from the pre-rewrite
-- project's stuff/include.lua + stuff/client/main.lua — user-directed first-pass 1:1 port, meant to
-- be reworked afterward, not a final design). Different failure mode than the invoker/watchdog
-- above: that protects WHETHER a captured reference is still the expected one; this validates WHO
-- is actually calling a curated set of natives Wails' own code has no legitimate reason to ever
-- call (SetEntityHealth, CreateVehicle, CreatePed, SetPlayerInvincible, ...) by walking the Lua call
-- stack (debug.getinfo) and cross-checking it against the ACTUAL source file content on disk for
-- this resource — a call whose reported stack/line doesn't match real, unmodified source is treated
-- as injected code executing inside Wails' own environment. Same threat model as the boot invoker
-- above (code running inside Wails' own Lua VM that isn't Wails' own legitimate script), NOT a
-- player's own native-level mod menu below the Lua VM — that remains only reachable by
-- server-authoritative cross-checking (see the server file's live-state section).
--
-- ADAPTATIONS FROM THE ORIGINAL (disclosed, not silent):
-- - No LPH_* Luraph macros in this native-watch block. The selective performance hints below are
--   reserved for the heartbeat's isolated, arithmetic-heavy Poly1305 path; this event-driven
--   validation code does not justify exposing a wider surface for a marginal gain.
-- - No Configuration.Beta.AntiUnisolatedInjection/IgnoredExecutionPatterns gate. Wails receives
--   policy through its authenticated init channel, but deliberately does not accept customer-owned
--   hashes as bypasses for a mandatory anti-tamper boundary. The compatibility field remains in the
--   wire schema for predecessor configs and is intentionally not exposed in the Panel UI.
-- - Collapsed the original two-layer design (a shared include.lua stack-gathers, then calls across
--   an exports() boundary into main.lua's validator) into one direct function call — this project
--   is a single fused chunk, so the cross-resource export boundary the original needed doesn't
--   apply. Stack-depth offsets were re-derived for this shallower call shape, not copied verbatim
--   (the original's exact numbers are structurally tied to its extra indirection layer).
-- - Reports through the existing reportTamper()/flushTamperReport() aggregate pipeline
--   (wails:nativeTampered) instead of the original's separate Wails.DetectPlayer/AntiCrack.BlackList
--   path — this project doesn't have that pipeline, and this is the same signal category as every
--   other invoker finding above.
-- - Detection #8 (tamper-checks the original's own include.lua at a hardcoded line) dropped
--   outright — the file structure it defended doesn't exist in this fused-chunk layout.
-- - Native list trimmed to the concrete, unambiguous ones from the original (entity/ped/vehicle/
--   object manipulation natives, plus TriggerEvent/TriggerServerEvent/RegisterCommand/InvokeNative/
--   RenderScriptCams). Deliberately NOT wrapping pcall/xpcall/CreateThread/load: those are both
--   extremely hot-path (called constantly, including by this project's own Native.pcall/
--   Native.CreateThread-based code and by whatever gameplay detections get added to this file later
--   per CLAUDE.md) and structurally risky to self-wrap (this validator's own internals must never
--   go through a wrapped primitive they themselves gate, or every call recurses into itself).
--   Revisit if the rework pass wants them back with real profiling data.
-- - Its own dedicated periodic re-assert loop for the newly wrapped native slots, separate from the
--   invoker watchdog above — keeps this addition self-contained for the rework pass instead of
--   threading new state through the existing, already-dense watchdog body.
--
-- Host scheduler line-number whitelists were removed: they are private Cfx implementation details,
-- not a stable security contract. The durable boundary is the private coroutine lease plus exact
-- runtime-slot ownership; development-only source checks are limited to this resource's own file.
-- ----------------------------------------------------------------------------

-- REMOVED 2026-07-25 (native-provenance-by-C-check, was here as checkNativeProvenance +
-- PROTECTED_NATIVE_PROVENANCE_NAMES inside initNativeExecValidation below): re-arming it produced
-- a mass false-ban on the very first live join
-- (execution-anomaly-threshold:native-provenance:CancelEvent,DeleteObject,DeletePed,... - basically
-- the entire PROTECTED_NATIVE_PROVENANCE_NAMES set at once). This was not a targeting/logic bug
-- like the earlier same-day false-bans - the check's whole premise is false on this platform.
-- Confirmed against the real local FXServer install's own
-- citizen/scripting/lua/natives_server.lua: EVERY named native, including harmless framework calls
-- like GetGameTimer, is generated as `function Global.GetGameTimer() return
-- _in(0xa4ea0691, _rl) end` - a genuine LUA function calling Citizen.InvokeNative internally, never
-- a raw C function - and natives_loader.lua's `__index` metamethod resolves any not-yet-seen name
-- the same way (Citizen.LoadNative + load()). debug.getinfo(fn,'S').what therefore reports 'Lua'
-- for every legitimate native on this runtime, tampered or not - there is no threshold, set
-- difference, or log-only cooldown that fixes a check whose "trusted" case can never actually
-- happen. This is exactly the risk the original provenancePrimitives bootstrap comment already
-- flagged for game natives specifically ("Cfx can implement public bridges differently, a C-source
-- requirement risks false bans") - this feature ignored that same warning for the exact same class
-- of function. The independent native cross-check further down (compares a named native's return
-- value against a raw Citizen.InvokeNative call using the same hash, not debug.getinfo) does not
-- share this flaw and remains the real pre-boot cross-check defense.

-- Wrapped in a real function (not a plain do...end block): a bare `return` inside a do...end block
-- doesn't exit just that block, it exits the enclosing function/chunk - since this sits directly at
-- the top level of the file, an early `return` in a plain do...end would have silently aborted
-- everything after it (sections [2/3]/[3/3]/native-watch included). Caught in review before deploy.
local function initNativeExecValidation()
    -- No local shadow copies of Trusted.debug.getinfo/ipairs/pairs/string.find/string.match/
    -- string.gsub/table.insert/table.remove here anymore (2026-07-25 cleanup) - this function
    -- already closes over the single top-level Trusted table as an upvalue, a per-function shadow
    -- of the exact same values added nothing but another place for the same name to drift.
    local trustedLoadResourceFile = protectedDynamicFunctions.LoadResourceFile
    local trustedGetResourceState = protectedDynamicFunctions.GetResourceState
    local trustedGetCurrentResourceName = protectedDynamicFunctions.GetCurrentResourceName

    -- This validator is only useful when it can establish a real source/resource boundary. A
    -- pre-bootstrap executor could previously nil one of these dynamic helpers: the invoker would
    -- snapshot that absence and this function would silently return, leaving every protected native
    -- and Citizen raw-dispatch entry unwrapped. That is an Anti-Unisolated-Execution bypass, not a
    -- benign feature downgrade. Keep the client running so the ordinary heartbeat/transport path
    -- can report the latched finding, but never make the disabled validator invisible.
    local function rejectNativeExecBootstrap(reason)
        -- Missing/private host capabilities are a fail-closed runtime admission failure, not proof
        -- that the player changed them. Without this validator the native-exec pulse never becomes
        -- healthy, so the server keeps the player isolated and reconnects the session.
        reportScriptError('native-exec-bootstrap', reason)
    end

    local requiredDynamicBridges = {
        'GetInvokingResource',
        'TriggerServerEventInternal',
        'TriggerEventInternal',
        'TriggerLatentServerEventInternal',
        'RegisterResourceAsEventHandler',
        'RegisterNuiCallbackType',
    }
    for i = 1, #requiredDynamicBridges do
        local name = requiredDynamicBridges[i]
        if Trusted.type(protectedDynamicFunctions[name]) ~= 'function' then
            rejectNativeExecBootstrap('missing-bridge:' .. name)
            return
        end
    end
    for _, name in Trusted.ipairs({ 'InvokeNative', 'InvokeNative2', 'GetNative', 'LoadNative' }) do
        if Trusted.type(nativeSnapshot.Citizen)
                ~= 'table' or Trusted.type(Trusted.rawget(nativeSnapshot.Citizen, name)) ~= 'function'
        then
            rejectNativeExecBootstrap('missing-citizen-native:' .. name)
            return
        end
    end
    if Trusted.type(privateInternalApis.RegisterNetEvent) ~= 'function'
        or Trusted.type(privateInternalApis.AddEventHandler) ~= 'function'
        or Trusted.type(privateInternalApis.SendNuiMessage) ~= 'function'
        or Trusted.type(privateInternalApis.RegisterNuiCallbackType) ~= 'function'
        or Trusted.type(privateInternalApis.RegisterResourceAsEventHandler) ~= 'function'
        or Trusted.type(Trusted.json.encode) ~= 'function'
        or Trusted.registrationBridgeReady ~= true
    then
        rejectNativeExecBootstrap('missing-private-api')
        return
    end
    if Trusted.eventBridgeReady ~= true then
        rejectNativeExecBootstrap('missing-direct-event-bridge')
        return
    end
    if Trusted.nuiBridgeReady ~= true then
        rejectNativeExecBootstrap('missing-direct-nui-bridge')
        return
    end

    if Trusted.type(Trusted.debug.getinfo) ~= 'function'
        or Trusted.type(trustedLoadResourceFile) ~= 'function'
        or Trusted.type(trustedGetResourceState) ~= 'function'
        or Trusted.type(trustedGetCurrentResourceName) ~= 'function'
    then
        rejectNativeExecBootstrap('missing-prerequisite')
        return
    end

    local ok, resourceName = Trusted.pcall(trustedGetCurrentResourceName)
    if not ok or Trusted.type(resourceName) ~= 'string' or #resourceName == 0 then
        rejectNativeExecBootstrap('invalid-resource-name')
        return
    end

    -- GetResourceState is also used for every later source-file validation. Confirm its basic
    -- contract up front instead of allowing a pre-bootstrap replacement to make every later
    -- callsite look unverifiable or attacker-controlled.
    local stateOk, resourceState = Trusted.pcall(trustedGetResourceState, resourceName)
    if not stateOk or (resourceState ~= 'starting' and resourceState ~= 'started') then
        rejectNativeExecBootstrap('invalid-resource-state')
        return
    end

    -- This resource deliberately has exactly one client script (fxmanifest.lua). Therefore any
    -- non-Citizen caller of a protected execution native must resolve back to this single file.
    -- Accepting a valid-looking line in an arbitrary other resource allowed a pre-loaded executor
    -- to spoof that other resource's source metadata and satisfy the old content-only check.
    local WAILS_CLIENT_SCRIPT_PATH = 'stuff/client/client.lua'
    -- Split the token so this scanner does not find its own source-code string literal and mark
    -- the entire fused file as containing C-style comments.
    local C_COMMENT_OPEN = '/' .. '*'

    local CITIZEN_PREFIX = 'citizen:/scripting/lua/'
    local CITIZEN_PREFIX_LEN = #CITIZEN_PREFIX

    local BLACKLISTED_SOURCES = { ['[string ""]'] = true }
    local FUNCTION_START_TERMS = { 'function', 'CreateThread', 'SetTimeout', 'AddEventHandler' }

    -- ----- caches (same shape as the original: hash-free string keys here for auditability, a
    -- perf-only difference from the original's numeric hash - see the file's own header note) -----
    -- siteValidityCache/activeLinesCache aren't LRU-tracked like the file caches below: their keys
    -- are bounded by Wails' own static call sites (fixed source/line/funcName tuples), not by
    -- anything an attacker can inflate, so unbounded growth isn't realistically reachable - the
    -- size cap below is a cheap safety valve, not a load-bearing defense.
    local siteValidityCache = {}
    local activeLinesCache = {}
    local UNBOUNDED_CACHE_SAFETY_CAP = 5000
    local fileContentCache = {}
    local fileLinesCache = {}
    local fileCacheOrder = {}
    local FILE_CACHE_MAX_SIZE = 100
    local siteCacheByResource = {}
    local activeLinesCacheByResource = {}

    local function trackCacheEntry(byResourceTable, ownerResource, cacheKey)
        if not ownerResource then return end
        if not byResourceTable[ownerResource] then byResourceTable[ownerResource] = {} end
        byResourceTable[ownerResource][cacheKey] = true
    end

    local function clearResourceCaches(stoppedResource)
        if not stoppedResource then return end
        local siteKeys = siteCacheByResource[stoppedResource]
        if siteKeys then
            for key in Trusted.pairs(siteKeys) do siteValidityCache[key] = nil end
            siteCacheByResource[stoppedResource] = nil
        end
        local activeLinesKeys = activeLinesCacheByResource[stoppedResource]
        if activeLinesKeys then
            for key in Trusted.pairs(activeLinesKeys) do activeLinesCache[key] = nil end
            activeLinesCacheByResource[stoppedResource] = nil
        end
        local prefix = stoppedResource .. '/'
        for i = #fileCacheOrder, 1, -1 do
            local key = fileCacheOrder[i]
            if Trusted.string.sub(key, 1, #prefix) == prefix then
                fileContentCache[key] = nil
                fileLinesCache[key] = nil
                Trusted.table.remove(fileCacheOrder, i)
            end
        end
    end

    -- The canonical handler seal is constructed after this validator. Registering these callbacks
    -- through the raw Cfx bridge here made them look like foreign pre-existing handlers when the
    -- later resource lifecycle callbacks were sealed, producing a clean-client permanent ban.
    -- Stage the callback behind three identities during the non-yielding bootstrap and admit it
    -- through internalAddEventHandler as soon as the ledger exists.
    Trusted.rawset(privateInternalApis, 'NativeExecResourceCacheHandler', clearResourceCaches)
    Trusted.rawset(
        trustedDebugReferenceBaseline,
        'nativeExecResourceCacheHandler',
        clearResourceCaches
    )
    Trusted.rawset(nativeSnapshot, '__wailsNativeExecResourceCacheHandler', clearResourceCaches)

    local function getResourceAndFileNamesOfSource(source)
        if not source or Trusted.type(source) ~= 'string' then return nil, nil, true end
        if Trusted.string.find(source, '%[string "', 1, false) then return nil, nil, true end
        if Trusted.string.sub(source, 1, 1) ~= '@' then return nil, nil, true end
        if Trusted.string.sub(source, 1, 3) == '...' or Trusted.string.sub(source, 1, 4) == '@...' then return nil, nil, true end
        local slashPos = Trusted.string.find(source, '/', 2, true)
        if not slashPos then return nil, nil, true end
        return Trusted.string.sub(source, 2, slashPos - 1), Trusted.string.sub(source, slashPos + 1), false
    end

    local function getCachedFileContent(resource, fileName)
        local cacheKey = resource .. '/' .. fileName
        local cached = fileContentCache[cacheKey]
        if cached then return cached end

        local okRead, content = Trusted.pcall(trustedLoadResourceFile, resource, fileName)
        if not okRead or not content then return nil end
        content = Trusted.string.gsub(Trusted.string.gsub(content, '\r\n', '\n'), '\r', '\n')

        if #fileCacheOrder >= FILE_CACHE_MAX_SIZE then
            local oldest = Trusted.table.remove(fileCacheOrder, 1)
            fileContentCache[oldest] = nil
            fileLinesCache[oldest] = nil
        end
        fileContentCache[cacheKey] = content
        Trusted.table.insert(fileCacheOrder, cacheKey)
        return content
    end

    local function getCachedFileLines(resource, fileName)
        local cacheKey = resource .. '/' .. fileName
        local cached = fileLinesCache[cacheKey]
        if cached then return cached.lines, cached.hasComments end

        local content = getCachedFileContent(resource, fileName)
        if not content then return nil, false end

        local lines = {}
        local hasComments = false
        local lineNum = 1
        local start = 1
        local contentLen = #content
        for i = 1, contentLen do
            if Trusted.string.sub(content, i, i) == '\n' then
                local line = Trusted.string.sub(content, start, i - 1)
                lines[lineNum] = line
                if not hasComments then
                    local trimmed = Trusted.string.match(line, '^%s*(.-)%s*$') or ''
                    if not Trusted.string.match(trimmed, '^%-%-')
                        and Trusted.string.find(trimmed, C_COMMENT_OPEN, 1, true)
                    then
                        hasComments = true
                    end
                end
                lineNum = lineNum + 1
                start = i + 1
            end
        end
        if start <= contentLen then lines[lineNum] = Trusted.string.sub(content, start) end

        fileLinesCache[cacheKey] = { lines = lines, hasComments = hasComments }
        return lines, hasComments
    end

    -- Source-line provenance is useful in the unobfuscated development artifact, but Luraph
    -- deliberately collapses/rebuilds those line tables. Trying to guess individual valid
    -- callsites from a token such as `_ENV`/`getfenv` inside one huge generated line made the
    -- validator both bypassable and prone to banning legitimate production calls.
    --
    -- The build marker is the authoritative switch for source-line validation. Guessing Luraph
    -- from line counts/line lengths made protection behavior depend on the obfuscator's output
    -- formatting and could route a legitimate production build through development-only source
    -- checks. The private coroutine lease remains mandatory in both modes, so setting this flag
    -- cannot make an external coroutine authorized.
    local obfuscatedClientArtifact = LPH_OBFUSCATED == true

    -- debug.getinfo doesn't count lines inside C-style /* */ comments the way the raw file does,
    -- so the "slow path" below remaps a reported line number onto the real file line when a file
    -- is known to contain any - same reasoning as the original.
    local function doesLineContainString(resource, fileName, lineNumber, stringToFind)
        if not resource or not fileName or Trusted.type(lineNumber) ~= 'number' or lineNumber <= 0 then
            return nil, false
        end
        local lines, hasComments = getCachedFileLines(resource, fileName)
        if not lines then return nil, false end
        if lineNumber > #lines then return nil, false end

        if not hasComments then
            local targetLine = lines[lineNumber]
            return targetLine, Trusted.string.find(targetLine, stringToFind, 1, true) ~= nil
        end

        local codeLineCount = 0
        local inComment = false
        for _, line in Trusted.ipairs(lines) do
            local trimmedLine = Trusted.string.match(line, '^%s*(.-)%s*$') or ''
            if Trusted.string.sub(trimmedLine, 1, 2) == '--' or Trusted.string.sub(trimmedLine, 1, 4) == '--[[' then
                -- comment line, does not count
            else
                if not inComment and Trusted.string.sub(trimmedLine, 1, 2) == C_COMMENT_OPEN then inComment = true end
                if inComment and Trusted.string.match(trimmedLine, '%*/$') then inComment = false end
                if not inComment then
                    codeLineCount = codeLineCount + 1
                    if codeLineCount == lineNumber then
                        return line, Trusted.string.find(line, stringToFind, 1, true) ~= nil
                    end
                end
            end
        end
        return nil, false
    end

    local function validateActiveLines(info)
        local cacheKey = Trusted.table.concat({
            Trusted.tostring(info.short_src), Trusted.tostring(info.name or ''),
            Trusted.tostring(info.currentline or -100), Trusted.tostring(info.linedefined or -100),
            Trusted.tostring(info.lastlinedefined or -100),
        }, '|')

        local activeLinesHash = 0
        if info.activelines then
            for line, active in Trusted.pairs(info.activelines) do
                if active then activeLinesHash = activeLinesHash + line end
            end
        end

        local cached = activeLinesCache[cacheKey]
        if cached and cached.hash == activeLinesHash then return cached.isValid end

        -- FXServer's own internal scripting files (scheduler.lua etc.) are genuinely trustworthy
        -- and never '@'-prefixed, so they'd otherwise hit the "can't resolve a resource file" path
        -- right below - carve them out explicitly first, same as isCallSiteValid does.
        if Trusted.string.sub(info.short_src, 1, CITIZEN_PREFIX_LEN) == CITIZEN_PREFIX then return true end

        local resource, fileName = getResourceAndFileNamesOfSource(info.short_src)
        if not resource or not fileName then
            -- Closes a bypass found during adversarial self-review 2026-07-23 (fixed 2026-07-24):
            -- this used to `return true` here - "can't cross-check a dynamically-loaded chunk's
            -- content against a real file, so assume it's fine" - which meant ANY caller whose own
            -- containing function came from an anonymous load()/loadstring() chunk skipped this
            -- entire structural check with zero scrutiny (ported faithfully from the original,
            -- which has the exact same shortcut). None of the natives this file wraps have any
            -- legitimate reason to ever be called from a dynamically-loaded chunk within Wails' own
            -- resource, so "can't verify" now fails closed instead of auto-passing.
            activeLinesCache[cacheKey] = { isValid = false, hash = activeLinesHash }
            trackCacheEntry(activeLinesCacheByResource, resourceName, cacheKey)
            return false
        end

        local lines, hasComments = getCachedFileLines(resource, fileName)
        if not lines or hasComments then
            activeLinesCache[cacheKey] = { isValid = true, hash = activeLinesHash }
            trackCacheEntry(activeLinesCacheByResource, resource, cacheKey)
            return true
        end

        local isValid = true
        for lineNum = info.linedefined, info.lastlinedefined do
            local line = lines[lineNum]
            if line then
                local trimmedLine = Trusted.string.match(line, '^%s*(.-)%s*$') or ''
                local isActive = info.activelines and info.activelines[lineNum] or false
                local isEmpty = trimmedLine == ''
                local isComment = Trusted.string.match(trimmedLine, '^%-%-[^%[]') or trimmedLine == '--'
                if (isEmpty or isComment) and isActive then
                    isValid = false
                    break
                end
                if lineNum ~= info.linedefined then
                    local mustBeActive = (lineNum == info.currentline or lineNum == info.lastlinedefined)
                    if mustBeActive and not isActive then
                        isValid = false
                        break
                    end
                end
            end
        end
        if not isValid and lines[info.linedefined] and Trusted.string.match(lines[info.linedefined], '^%s*function%s*%(') then
            isValid = true
        end

        activeLinesCache[cacheKey] = { isValid = isValid, hash = activeLinesHash }
        trackCacheEntry(activeLinesCacheByResource, resource, cacheKey)
        return isValid
    end

    -- info4/fullSource params dropped: the original CheckIsValidExecution(resourceName, info4,
    -- fullSource, source, currentLine, funcName, nativeName) never actually read either of them in
    -- its body either (confirmed against the source this was ported from) - not a behavior change.
    local function isCallSiteValid(source, currentLine, funcName)
        local cacheKey = Trusted.table.concat(
            { Trusted.tostring(source), Trusted.tostring(funcName), Trusted.tostring(currentLine) }, '|')
        local cached = siteValidityCache[cacheKey]
        if cached ~= nil then return cached end

        if Trusted.string.sub(source, 1, CITIZEN_PREFIX_LEN) == CITIZEN_PREFIX then
            siteValidityCache[cacheKey] = true
            trackCacheEntry(siteCacheByResource, resourceName, cacheKey)
            return true
        end

        -- Closes the same bypass as validateActiveLines above (adversarial self-review 2026-07-23,
        -- fixed 2026-07-24): loadCall used to auto-pass here too - "can't check a dynamically-loaded
        -- chunk's content against a real file" defaulted to trusting it rather than rejecting it.
        -- None of the natives this validates have any legitimate reason to be called from a
        -- dynamically-loaded chunk within Wails' own resource, so fail closed instead.
        local resource, fileName, loadCall = getResourceAndFileNamesOfSource(source)
        if loadCall then
            siteValidityCache[cacheKey] = false
            trackCacheEntry(siteCacheByResource, resource or resourceName, cacheKey)
            return false
        end

        if resource ~= resourceName or fileName ~= WAILS_CLIENT_SCRIPT_PATH then
            siteValidityCache[cacheKey] = false
            trackCacheEntry(siteCacheByResource, resource or resourceName, cacheKey)
            return false
        end

        local okState, state = Trusted.pcall(trustedGetResourceState, resource)
        if not resource or not fileName or not okState or state == 'missing' then
            return false
        end

        local _, stringMatch = doesLineContainString(resource, fileName, currentLine, funcName)
        if not stringMatch then
            return false
        end

        siteValidityCache[cacheKey] = true
        trackCacheEntry(siteCacheByResource, resource, cacheKey)
        return true
    end

    local function searchInStacksDesc(stacks, targetSrc, lineDef, lastLineDef, currLine, targetName)
        for i = #stacks, 1, -1 do
            local info = stacks[i]
            if info and info.short_src == targetSrc and info.linedefined == lineDef and
               info.lastlinedefined == lastLineDef and info.currentline == currLine and
               info.name == targetName then
                return i, info
            end
        end
        return nil, nil
    end

    --- Returns isValid, shortReason (shortReason is nil when isValid). Ported detection numbering
    --- kept as-is (with #8 dropped, see the block header) purely so this stays cross-referenceable
    --- against the original during the rework pass.
    local function validateNativeCallStack(funcName, stacks, additionalStacks)
        additionalStacks = additionalStacks or 0
        local wrapperFrame = stacks[1 + additionalStacks] or {}
        local info2 = stacks[2 + additionalStacks] or {}
        local info = stacks[3 + additionalStacks] or {}
        local info4 = stacks[4 + additionalStacks] or {}

        local functionToCheck = (info2.name and info2.name ~= '?' and info2.name ~= '') and info2.name or funcName

        -- DETECTION #4: a real Lua tail call removes its caller from the stack. `name == nil` is
        -- not evidence of that: ordinary anonymous callbacks invoked through pcall/xpcall have no
        -- inferable name either. Lua 5.4 exposes the actual condition through `istailcall` on the
        -- callee frame (requested by gatherStack's `t` option), so use that authoritative bit.
        if wrapperFrame.istailcall == true then
            return false, 'exec#4:' .. funcName
        end

        -- gatherStack(2) runs inside a helper called by the native wrapper. Entry 1 is therefore
        -- the wrapper and entry 2 is the real immediate caller. The legacy checks below mostly
        -- inspect entry 3 (the caller's parent), which made a Citizen scheduler parent an
        -- accidental allow-all. Validate the immediate callsite first and fail closed before any
        -- parent-frame shortcut can run.
        local directCaller = stacks[2 + additionalStacks] or {}
        local directSource = directCaller.short_src
        if Trusted.type(directSource) ~= 'string'
            or directSource == '?'
            or directSource == '[C]'
            or directSource == '=[C]'
            or directCaller.currentline == nil
            or directCaller.currentline <= 0
        then
            return false, 'exec-direct-source:' .. funcName
        end
        if Trusted.string.sub(directSource, 1, CITIZEN_PREFIX_LEN) == CITIZEN_PREFIX then
            return false, 'exec-direct-citizen:' .. funcName
        end
        if BLACKLISTED_SOURCES[directSource] then
            return false, 'exec-direct-blacklist:' .. funcName
        end
        if not isCallSiteValid(directSource, directCaller.currentline, funcName) then
            return false, 'exec-direct-callsite:' .. funcName
        end

        -- Retired detection #6: exact line tuples inside Cfx's scheduler.lua/deferred.lua are not
        -- an API contract and shifted in newer artifacts. A few coincidental matches could arm the
        -- old global calibration counter and then reject every legitimate callback using a shifted
        -- tuple. Resource ownership, private coroutine enrolment, exact protected-slot fencing and
        -- the remaining callsite checks provide the stable boundaries; host file line numbers do
        -- not participate in enforcement.

        -- DETECTION #7: Luraph obfuscation bypass attempt.
        if info.source and Trusted.string.find(info.source, 'Luraph', 1, true) then
            if not Trusted.string.match(info.source, '^Luraph%s+$') or
               info.linedefined ~= 1 or info.currentline ~= 1 or info.lastlinedefined ~= 1 then
                return false, 'exec#7:' .. funcName
            end
        end

        -- DETECTION #3: blacklisted source (e.g. an anonymous load()'d string).
        if BLACKLISTED_SOURCES[info.short_src] then
            return false, 'exec#3:' .. funcName
        end

        -- DETECTION #1: unknown/undeterminable source ("Macho"-style injection). short_src == '?'
        -- means Lua could not resolve ANY source info for this call - by construction that should
        -- never legitimately happen for one of the natives this file wraps (Wails' own code never
        -- calls any of them - confirmed by scanning the whole file for bare call sites). Found
        -- during a second adversarial review pass (2026-07-24): this used to only reject when
        -- source == '=?' AND info2.name was present too (ported verbatim from the original); a
        -- short_src=='?' call that didn't also match those two extra conditions fell through to the
        -- later early-exit below and was auto-trusted. Closed by making short_src=='?' alone
        -- sufficient here, and removing it from that later early-exit (which now only carves out
        -- genuinely trustworthy citizen:/ sources, not "unknown for any reason").
        if info.short_src == '?' then
            return false, 'exec#1:' .. funcName
        end

        -- DETECTION #1.3-#1.6: injected-coroutine variants, all anchored at the scheduler's wrap().
        local level, levelInfo = searchInStacksDesc(stacks, 'citizen:/scripting/lua/scheduler.lua', 64, 69, 67, 'wrap')
        if level and levelInfo then
            local underInfo = stacks[level - 1]
            local under2Info = stacks[level - 2]

            if underInfo and underInfo.source == '=?' and underInfo.what == 'main' and
               underInfo.name == 'fn' and underInfo.namewhat == 'upvalue' and
               underInfo.linedefined == 0 and underInfo.lastlinedefined == 0 then
                if info.namewhat ~= 'metamethod' or info.short_src ~= 'citizen:/scripting/lua/scheduler.lua' or info.currentline ~= 708 then
                    return false, 'exec#1.3:' .. funcName
                end
            end
            if underInfo and underInfo.name == 'fn' and underInfo.namewhat == 'upvalue' then
                if under2Info and under2Info.name == 'Wait' then
                    return false, 'exec#1.4:' .. funcName
                end
            end
            if underInfo and underInfo.short_src and Trusted.string.find(underInfo.short_src, '%[string "') then
                if underInfo.what == 'Lua' and underInfo.name == 'fn' then
                    if under2Info and under2Info.short_src and Trusted.string.find(under2Info.short_src, '%[string "') and under2Info.what == 'main' then
                        return false, 'exec#1.5:' .. funcName
                    end
                end
            end
            if underInfo and underInfo.name == 'fn' and underInfo.namewhat == 'upvalue' then
                if under2Info and under2Info.source == Trusted.string.format('@%s.lua', under2Info.name) then
                    return false, 'exec#1.6:' .. funcName
                end
            end
        end

        -- short_src == '?' is deliberately NOT carved out here anymore - detection #1 above is now
        -- the sole authority on that case and already returned false for it if reached this far.
        if Trusted.string.sub(info.short_src, 1, CITIZEN_PREFIX_LEN) == CITIZEN_PREFIX then
            return true
        end

        -- Function-boundary validation: the caller's own containing function must really look like
        -- a function in this resource's real source (start/end/name/active-lines all cross-checked).
        if info.what == 'Lua' and info.namewhat ~= 'metamethod' and info2.namewhat ~= '' and
           info.linedefined > 0 and info.lastlinedefined > 0 and info.short_src and info.short_src ~= '?' and
           (funcName ~= 'pcall' or info4.name ~= 'require') then

            local isValidActiveLines = validateActiveLines(info)
            local isValidFunctionEnd = isCallSiteValid(info.short_src, info.lastlinedefined, 'end')

            local isValidFunctionStart = false
            local instantFlag = false
            for _, term in Trusted.ipairs(FUNCTION_START_TERMS) do
                isValidFunctionStart = isCallSiteValid(info.short_src, info.linedefined, term)
                if term == 'AddEventHandler' and isValidFunctionStart then instantFlag = true; break end
                if isValidFunctionStart then break end
            end

            local isValidFunctionName = isCallSiteValid(info.short_src, info.currentline, functionToCheck)

            local isValidNested = true
            if info4.what == 'Lua' and info4.namewhat == 'upvalue' and info.name and info.name ~= '?' and info.name ~= '' and info4.short_src ~= '?' then
                isValidNested = isCallSiteValid(info4.short_src, info4.currentline, info.name)
            end

            if not isValidActiveLines or not isValidFunctionStart or not isValidFunctionEnd or
               instantFlag or not isValidNested or not isValidFunctionName then
                return false, 'exec:' .. funcName
            end
        end

        -- DETECTION #2: main-chunk injection.
        if info.what == 'main' and (info.namewhat == 'upvalue' or (not info.name and info.namewhat == '')) and
           info.linedefined == 0 and info.lastlinedefined == 0 and info.currentline > 0 then
            local shortSrc = info.short_src
            if not Trusted.string.find(shortSrc, '@', 1, true) then shortSrc = '@' .. shortSrc end
            if not isCallSiteValid(shortSrc, info.currentline, functionToCheck) then
                return false, 'exec#2:' .. funcName
            end
        end

        return true
    end

    -- Reusable stack buffer, cleared and refilled per call to avoid a table allocation on every
    -- single wrapped native invocation.
    local stackBuffer = {}
    local stackBufferSize = 0
    local function gatherStack(startLevel)
        for i = 1, stackBufferSize do stackBuffer[i] = nil end
        stackBufferSize = 0
        for i = startLevel, startLevel + 24 do
            -- Capital L requests the active-line table used by validateActiveLines. Lowercase `l`
            -- only supplies currentline and made the later boundary proof fail by construction.
            local info = Trusted.debug.getinfo(i, 'SnlLt')
            if not info then break end
            stackBuffer[i - startLevel + 1] = info
            stackBufferSize = i - startLevel + 1
        end
        return stackBuffer
    end

    -- ----- native wrapping -----
    local wrappedNativeWrappers = {}
    local wrappedCitizenMembers = {}
    local wrappedDebugMembers = {}
    local protectedStateBagKeys = {
        Ban_Event_Token = true,
        State_Bags_Token = true,
        HB_Event_Token = true,
    }

    -- Cfx writes every lazily generated named native back into the receiver table. A preboot
    -- injector could therefore resolve an otherwise-unlisted setter before this chunk starts and
    -- leave the resulting `@NativeName.lua` stub in `_G`: the bootstrap snapshot would preserve
    -- that raw slot, while the curated PROTECTED_EXEC_NATIVES list below would never wrap it. The
    -- post-bootstrap `__index` deny gate cannot help because no lookup is needed anymore.
    --
    -- Apply the cheap coroutine-membership gate to EVERY genuine pre-resolved Cfx native stub,
    -- not just the curated high-risk names. Curated entries still receive the heavier source/stack
    -- validator below. Framework functions from scheduler.lua are deliberately excluded; their
    -- source is `citizen:/...`, not Cfx's exact per-native `@<name>.lua` stub identity.
    local function protectPreResolvedNative(name, original)
        local privateWrapper = function(...)
            local runningThread = Trusted.coroutine.running and Trusted.coroutine.running() or nil
            if not runningThread or Trusted.WailsCoroutines[runningThread] ~= true then
                if reportTamper then reportTamper('native-exec-unisolated', name) end
                return
            end
            return original(...)
        end

        wrappedNativeWrappers[name] = Trusted.PublicSurface.deny
        nativeSnapshot[name] = privateWrapper
        updatePublicNativeEntry(name, privateWrapper)
        Trusted.PublicSurface.globalOverrides[name] = Trusted.PublicSurface.deny
        Trusted.rawset(globalEnvironment, name, Trusted.PublicSurface.deny)
    end

    for name, original in Trusted.next, nativeSnapshot do
        if Trusted.type(name) == 'string'
            and Trusted.type(original) == 'function'
            and protectedDynamicFunctions[name] == nil
        then
            local infoOk, info = Trusted.pcall(Trusted.debug.getinfo, original, 'S')
            if infoOk
                and Trusted.type(info) == 'table'
                and info.what == 'Lua'
                and info.source == '@' .. name .. '.lua'
            then
                protectPreResolvedNative(name, original)
            end
        end
    end

    --- Wraps globalEnvironment[name] so every call is validated against the current Lua call stack
    --- before the real native runs. A rejected call is reported (aggregated, see reportTamper
    --- above) and NEVER reaches the real native - unlike the read-only watchdog above, this can
    --- actively block, since a legitimate caller inside Wails' own resource is never expected to
    --- hit these detections in the first place.
    local function protectNative(name)
        local original = globalEnvironment[name]
        if Trusted.type(original) ~= 'function' then return end -- not present on this build, skip

        local privateWrapper = function(...)
            local runningThread = Trusted.coroutine.running and Trusted.coroutine.running() or nil
            if not runningThread or Trusted.WailsCoroutines[runningThread] ~= true then
                if reportTamper then reportTamper('native-exec-unisolated', name) end
                return
            end
            if name == 'SetStateBagValue' then
                local bagName, key = ...
                if bagName == 'global' and protectedStateBagKeys[key] then
                    if reportTamper then reportTamper('state-bag-token-write', key) end
                    return
                end
            end
            if not obfuscatedClientArtifact then
                -- Level 1 = this wrapper itself, so real callers start at level 2. Source-line
                -- validation is intentionally a development-artifact proof only; see the
                -- obfuscatedClientArtifact explanation above.
                local stacks = gatherStack(2)
                local callOk, isValid, reason = Trusted.pcall(validateNativeCallStack, name, stacks, 0)
                if not callOk or not isValid then
                    if reportTamper then
                        reportTamper('native-exec', callOk and (reason or name) or ('exec-error:' .. name))
                    end
                    return
                end
            end
            return original(...)
        end

        wrappedNativeWrappers[name] = Trusted.PublicSurface.deny
        -- Keep private call baselines aligned with the guarded wrapper, while both public watchdogs
        -- use PublicSurface.globalOverrides and restore only the zero-upvalue deny function.
        nativeSnapshot[name] = privateWrapper
        if protectedDynamicFunctions[name] ~= nil then
            protectedDynamicFunctions[name] = privateWrapper
        end
        updatePublicNativeEntry(name, privateWrapper)
        Trusted.PublicSurface.globalOverrides[name] = Trusted.PublicSurface.deny
        Trusted.rawset(globalEnvironment, name, Trusted.PublicSurface.deny)
    end

    -- Entity/ped/vehicle/object manipulation natives Wails' own code has no legitimate reason to
    -- ever call, plus a handful of moderate-frequency control-flow natives from the original list.
    -- See the block header for which natives were deliberately left out and why.
    --
    -- TriggerServerEvent is deliberately NOT in this list (removed 2026-07-24, caused a real false
    -- ban on join - root-caused below). It's also listed in protectedGlobalFunctions above, whose
    -- watchdog restores _G[name] back to nativeSnapshot[name] (the ORIGINAL unwrapped native) every
    -- tick. protectNative below only ever sets the raw global, never nativeSnapshot - so that
    -- watchdog kept undoing this one's wrapper, and THIS block's own watchdog kept reinstalling it
    -- right back, every single tick, forever: two watchdogs fighting over the same slot, each firing
    -- reportTamper on every flip (global-native-slot vs native-exec-shadow). That's a continuous
    -- stream of aggregated findings that inevitably flushes into wails:nativeTampered and bans -
    -- confirmed in the wild as "native-exec-shadow:TriggerServerEvent" on every join. The
    -- load()/loadstring() wrappers below hit the exact same nativeSnapshot conflict but were fixed
    -- correctly (nativeSnapshot[name] = wrapper, so the existing watchdog defends OUR wrapper
    -- instead of fighting it) - that fix should have been applied here too, but TriggerServerEvent
    -- carries a stronger reason to just leave it unwrapped entirely: Native.TriggerServerEvent is
    -- the delivery path for EVERY encrypted secure-transport frame (heartbeat acks, detection
    -- reports, evidence chunks, webrtc signaling - see the secure_transport_packet handler further
    -- down). Routing that hot, mission-critical path through a validator still this freshly-written
    -- is a worse trade than losing native-exec stack validation for this one native; the existing
    -- protectedGlobalFunctions watchdog already covers "is the reference still correct" for it.
    -- 'InvokeNative' (bare global) deliberately NOT here (removed 2026-07-24, fourth adversarial
    -- review pass) - it was a no-op. The real low-level native-dispatch mechanism underneath every
    -- named native is Citizen.InvokeNative (a table member, not a bare global) - confirmed via
    -- existing precedent in server.lua, which already treats Citizen.InvokeNative as the trusted
    -- reference for its own debug-tool detection. protectNative's own safety guard
    -- (`if type(original) ~= 'function' then return end`) meant wrapping the nonexistent bare
    -- global silently did nothing, giving a false sense of coverage. See protectCitizenNative below
    -- for the real fix - closes what would otherwise be a near-total bypass of every native this
    -- file wraps (Citizen.InvokeNative(rawHash, ...) skips every one of these named wrappers).
    local PROTECTED_EXEC_NATIVES = {
        'TriggerEvent', 'TriggerLatentServerEvent', 'RegisterCommand',
        'RenderScriptCams',
        'SetEntityCoords', 'SetEntityCoordsNoOffset', 'SetPedCoordsKeepVehicle', 'SetPedIntoVehicle',
        'TaskWarpPedIntoVehicle', 'SetEntityHealth', 'SetEntityProofs', 'SetEntityCanBeDamaged',
        'SetPlayerInvincible', 'SetEntityInvincible', 'SetEntityVisible',
        'CreateRuntimeTxd', 'CreateWeaponObject', 'NetworkRegisterEntityAsNetworked',
        'CreateObject', 'CreateObjectNoOffset', 'CreateVehicle', 'CreatePed',
        'CreatePedInsideVehicle', 'ClonePed', 'ClonePedEx', 'SpawnVehicle', 'SpawnObject',
        'SetStateBagValue',
        -- Added 2026-07-25 (Codex bypass review): weapon/movement/vehicle-cheat natives that were
        -- reachable completely unchecked - not listed here, not in PROTECTED_DYNAMIC_FUNCTION_NAMES
        -- either, so neither call-gated nor even identity-watchdogged. Same "Wails' own code never
        -- legitimately calls these" reasoning as the rest of this list.
        'GiveWeaponToPed', 'AddAmmoToPed', 'SetPedInfiniteAmmo', 'SetRunSprintMultiplierForPlayer',
        'SetPedMoveRateOverride', 'SetEntityVelocity', 'ApplyForceToEntity',
        'SetVehicleCheatPowerIncrease', 'NetworkSetInSpectatorMode', 'SetNightvision', 'AddExplosion',
        -- Same class, second pass: common movement/collision, weapon/ammo and vehicle-state setters
        -- that a same-environment executor would otherwise be able to call by name from Wails.
        'SetEntityCollision', 'SetEntityCompletelyDisableCollision', 'SetEntityNoCollisionEntity',
        'FreezeEntityPosition', 'SetEntityAlpha', 'ResetEntityAlpha',
        'SetPedArmour', 'SetPedMaxHealth', 'SetEntityMaxHealth', 'SetPedCanRagdoll',
        'SetPedConfigFlag', 'SetPedSuffersCriticalHits', 'SetCurrentPedWeapon',
        'GiveDelayedWeaponToPed', 'RemoveAllPedWeapons', 'SetPedAmmo', 'SetAmmoInClip',
        'ModifyVehicleTopSpeed', 'SetVehicleEnginePowerMultiplier', 'SetVehicleEngineTorqueMultiplier',
        'SetVehicleFixed', 'SetVehicleEngineHealth', 'SetVehicleBodyHealth', 'SetVehicleUndriveable',
        'NetworkResurrectLocalPlayer', 'ResurrectPed', 'ClearPedTasksImmediately',
        -- Already hidden from Wails.Native, but the named global wrappers also need a call gate:
        -- generated CFX native wrappers retain their own pre-Wails raw dispatcher and therefore do
        -- not pass through the later Citizen.InvokeNative wrapper.
        'QuitGame', 'ToggleUsePickupsForPlayer', 'DisableVehicleWeapon',
        'SetEntityAsMissionEntity', 'DeleteVehicle', 'DeleteObject', 'DeletePed',
        'RemoveWeaponFromPed', 'DeleteEntity', 'DetachEntity',
        'SetWeaponDamageModifier', 'ClearPedLastWeaponDamage', 'ClearEntityLastWeaponDamage',
        -- CancelEvent remains pinned and private, but must not use the native-exec stack gate.
        -- FiveM can invoke its client event-cancellation path through an opaque host callback with
        -- no stable Lua source/line. Treating that shape as a direct executor source produced the
        -- live false reconnect `exec-direct-source:CancelEvent` even after all managed-resource
        -- hooks were uninstalled. The ordinary identity watchdog and the server-authoritative
        -- transport/heartbeat checks remain in force; only this non-attributable stack heuristic
        -- is removed.
        -- Wails' identifier bootstrap calls the private pre-captured references. No user detection
        -- needs resource-KVP mutation or enumeration.
        'GetResourceKvpString', 'GetResourceKvpInt', 'GetResourceKvpFloat',
        'SetResourceKvp', 'SetResourceKvpNoSync', 'SetResourceKvpInt', 'SetResourceKvpIntNoSync',
        'SetResourceKvpFloat', 'SetResourceKvpFloatNoSync', 'DeleteResourceKvp',
        'StartFindKvp', 'FindKvp', 'EndFindKvp',
    }
    for i = 1, #PROTECTED_EXEC_NATIVES do
        local name = PROTECTED_EXEC_NATIVES[i]
        -- The existing user-authored NoClip recovery path legitimately uses SetEntityCoords.
        -- Every other setter/control primitive is private to the gate and must not be discoverable
        -- through the convenience Wails.Native proxy.
        if name ~= 'SetEntityCoords' then PRIVATE_NATIVE_KEYS[name] = true end
        protectNative(name)
    end

    -- load()/loadstring() previously used a validating wrapper to reject forged debug chunk names.
    -- The wrapper itself retained the raw compiler and Trusted, so a pre-saved genuine
    -- debug.getupvalue turned the guard into a capability extractor. This fused resource has no
    -- legitimate runtime compiler call at all: deny the complete public surface instead.
    local function protectLoadFunction(name)
        local original = globalEnvironment[name]
        if Trusted.type(original) ~= 'function' then return end -- not present on this build (e.g. loadstring on Lua 5.4), skip

        -- This fused chunk never legitimately loads post-bootstrap Lua. A validating public wrapper
        -- would retain both the raw compiler and Trusted through Lua upvalues; deny the capability
        -- outright and keep no callable public path to the original.
        wrappedNativeWrappers[name] = Trusted.PublicSurface.denyLoader
        nativeSnapshot[name] = Trusted.PublicSurface.denyLoader
        Trusted.PublicSurface.globalOverrides[name] = Trusted.PublicSurface.denyLoader
        updatePublicNativeEntry(name, Trusted.PublicSurface.denyLoader)
        Trusted.rawset(globalEnvironment, name, Trusted.PublicSurface.denyLoader)
    end

    protectLoadFunction('load')
    protectLoadFunction('loadstring')

    -- This fused resource has no legitimate post-bootstrap file loader. Unlike load(), these APIs
    -- can manufacture caller-controlled source identities without passing through the chunkname
    -- wrapper above. Install a blocker even when the artifact exposed no function at boot, so a
    -- preboot nil -> late restore cannot silently re-open either path.
    local blockedFileLoader = Trusted.PublicSurface.denyLoader
    for _, name in Trusted.ipairs({ 'loadfile', 'dofile' }) do
        wrappedNativeWrappers[name] = blockedFileLoader
        nativeSnapshot[name] = blockedFileLoader
        updatePublicNativeEntry(name, blockedFileLoader)
        Trusted.rawset(globalEnvironment, name, blockedFileLoader)
    end

    -- Event/NUI registration and runtime bridges are deny-only on the public surface. The previous
    -- wrappers closed directly over a reusable capability, the raw original and a mutable nesting
    -- counter. A debug.getupvalue reference held before Wails boot could read those values without
    -- changing any watched slot. Core registrations now use privateInternalApis directly below;
    -- this single blocker has no upvalues at all.
    local blockedInternalApi = Trusted.PublicSurface.deny
    local function protectInternalApi(name)
        wrappedNativeWrappers[name] = blockedInternalApi
        nativeSnapshot[name] = blockedInternalApi
        if protectedDynamicFunctions[name] ~= nil then
            protectedDynamicFunctions[name] = blockedInternalApi
        end
        updatePublicNativeEntry(name, blockedInternalApi)
        Trusted.rawset(globalEnvironment, name, blockedInternalApi)
    end

    for _, name in Trusted.ipairs({
        'TriggerServerEvent',
        'RegisterNetEvent',
        'AddEventHandler',
        'RemoveEventHandler',
        'RegisterNUICallback',
        'SendNUIMessage',
        'RegisterNuiCallbackType',
        'SendNuiMessage',
    }) do
        protectInternalApi(name)
    end

    -- Added 2026-07-25 (Codex bypass review). TriggerServerEventInternal/TriggerEventInternal/
    -- TriggerLatentServerEventInternal/RegisterResourceAsEventHandler sit one layer below the public
    -- TriggerServerEvent/TriggerEvent/AddEventHandler/RegisterNetEvent wrappers protectInternalApi
    -- guards above - CFX's own scheduler.lua implements those public functions by calling straight
    -- into these bridges. Until now the four were only in PROTECTED_DYNAMIC_FUNCTION_NAMES (identity
    -- watchdog: restores the reference if overwritten) but never call-gated, so a pre-saved raw
    -- reference to e.g. TriggerServerEventInternal fires an arbitrary server net event directly,
    -- completely skipping the guarded high-level API.
    --
    -- protectNative's generic validateNativeCallStack cannot be reused here: it explicitly REJECTS a
    -- direct citizen:-prefixed caller (see 'exec-direct-citizen' above) - correct for natives like
    -- SetEntityHealth, where scheduler.lua calling directly would itself be anomalous, but backwards
    -- for these four, where scheduler.lua calling directly is the ONLY legitimate shape (that's
    -- literally how CFX implements TriggerServerEvent/AddEventHandler/RegisterNetEvent under the
    -- hood). Wails' own code never calls any of these four directly - the sole exception,
    -- TriggerServerEventInternal's fast path above (trustedTriggerServerEventInternal), captures its
    -- reference from protectedDynamicFunctions BEFORE this wrapper installs and never touches the
    -- global again, so it is unaffected by anything below. The correct polarity is therefore inverted
    -- from protectNative: allow only when the immediate caller is genuinely citizen:-sourced, reject
    -- and report everything else.
    --
    -- nativeSnapshot/protectedDynamicFunctions are kept in sync with the wrapper (same fix protectNative
    -- already applies) - otherwise the general invoker watchdog would restore the raw original every
    -- tick while this wrapper reinstalls itself, the exact two-watchdogs-fighting bug documented above
    -- for TriggerServerEvent (continuous reportTamper flapping that flushes into a guaranteed ban).
    local blockedEventBridge = Trusted.PublicSurface.deny
    local function protectEventBridge(name)
        wrappedNativeWrappers[name] = blockedEventBridge
        nativeSnapshot[name] = blockedEventBridge
        if protectedDynamicFunctions[name] ~= nil then
            protectedDynamicFunctions[name] = blockedEventBridge
        end
        updatePublicNativeEntry(name, blockedEventBridge)
        Trusted.rawset(globalEnvironment, name, blockedEventBridge)
    end

    for _, name in Trusted.ipairs({
        'TriggerServerEventInternal', 'TriggerEventInternal', 'TriggerLatentServerEventInternal',
        'RegisterResourceAsEventHandler',
    }) do
        protectEventBridge(name)
    end

    -- The InvokeNative/GetNative/LoadNative family recreates or directly exposes raw native
    -- dispatch. Wails captured the exact internal primitives in Trusted.Citizen before touching the
    -- live Citizen table, so no public caller needs these members. They are deny-only rather than
    -- validating wrappers: any wrapper capable of forwarding would itself retain the raw dispatcher
    -- in a Lua upvalue that a pre-saved genuine debug.getupvalue could extract.
    local function protectCitizenNative(name)
        local citizenTable = nativeSnapshot.Citizen
        if Trusted.type(citizenTable) ~= 'table' then return end
        local original = citizenTable[name]
        if Trusted.type(original) ~= 'function' then return end

        -- Wails' raw dispatcher was captured in Trusted.Citizen before this public live table was
        -- changed. Publishing a validating wrapper here would hand a pre-saved debug.getupvalue the
        -- raw dispatcher and the entire Trusted table. The public dispatcher is therefore deny-only.
        wrappedCitizenMembers[name] = Trusted.PublicSurface.deny
        Trusted.rawset(citizenTable, name, Trusted.PublicSurface.deny)
    end

    protectCitizenNative('InvokeNative')
    protectCitizenNative('InvokeNative2')
    protectCitizenNative('GetNative')
    protectCitizenNative('LoadNative')

    -- CreateThread is public-denied from the first synchronous bootstrap pass; Wait remains the
    -- genuine scheduler primitive because yielding by itself grants no Wails coroutine membership.
    if Trusted.type(nativeSnapshot.Citizen) == 'table' then
        wrappedCitizenMembers.CreateThread = Trusted.PublicSurface.deny
        wrappedCitizenMembers.Wait = Trusted.Citizen.Wait
    end

    -- Every OTHER Citizen member, blanket cheap identity-only re-assertion (2026-07-25, user request
    -- after the CreateThread/Wait incident: "wirklich ALLES was möglich ist"). This list was pulled
    -- directly from FXServer's own real scripting runtime (grepped every `Citizen\.\w+` reference
    -- across citizen/scripting/lua/{scheduler,natives_loader,natives_server,graph}.lua on the actual
    -- local FXServer install, not guessed from memory or documentation) - it is the authoritative
    -- set of members that exist at all, not a curated guess. These are ordinary runtime helpers, not
    -- Wails-authored forwarding wrappers, so they retain their boot identities and get cheap
    -- capture-once/restore-if-diverged coverage only.
    --
    -- AwaitSentinel is expected to be a no-op here: scheduler.lua calls it once at its own load time
    -- and immediately sets `Citizen.AwaitSentinel = nil` afterwards (confirmed in the same real
    -- source), so by the time this file's invoker runs it is already nil, not a function - the
    -- Trusted.type guard below simply skips it, same as it would for any other absent/renamed member
    -- on a future FXServer artifact.
    local CITIZEN_REMAINING_WATCHED_MEMBERS = {
        'Await', 'AwaitSentinel', 'CanonicalizeRef', 'ClearTimeout', 'CreateThreadNow',
        'GetFunctionReference', 'Graph', 'InvokeFunctionReference', 'PointerValueFloat',
        'PointerValueFloatInitialized', 'PointerValueInt', 'PointerValueIntInitialized',
        'PointerValueVector', 'ResultAsFloat', 'ResultAsInteger', 'ResultAsLong', 'ResultAsObject2',
        'ResultAsString', 'ResultAsVector', 'ReturnResultAnyway', 'SetTimeout', 'SubmitBoundaryEnd',
        'SubmitBoundaryStart', 'Trace',
    }
    if Trusted.type(nativeSnapshot.Citizen) == 'table' then
        for _, name in Trusted.ipairs(CITIZEN_REMAINING_WATCHED_MEMBERS) do
            if wrappedCitizenMembers[name] == nil then
                local original = Trusted.rawget(nativeSnapshot.Citizen, name)
                if Trusted.type(original) == 'function' then
                    wrappedCitizenMembers[name] = original
                end
            end
        end
    end

    -- The scheduler installs these host callbacks before any resource script starts and keeps its
    -- real routines in private locals. Wails never has a legitimate reason to replace them later.
    -- Leaving the public setters callable lets injected Lua replace the entire event dispatcher or
    -- function-reference machinery without changing a table member, so an identity watchdog alone
    -- cannot observe the attack. Trap the invocation itself and keep the slots re-asserted by the
    -- wrappedCitizenMembers watchdog below.
    local function blockCitizenRuntimeSetter(name)
        local citizenTable = nativeSnapshot.Citizen
        if Trusted.type(citizenTable) ~= 'table' then return end
        local original = Trusted.rawget(citizenTable, name)
        if Trusted.type(original) ~= 'function' then return end

        wrappedCitizenMembers[name] = Trusted.PublicSurface.deny
        Trusted.rawset(citizenTable, name, Trusted.PublicSurface.deny)
    end

    for _, name in Trusted.ipairs({
        'SetBoundaryRoutine',
        'SetEventRoutine',
        'SetStackTraceRoutine',
        'SetCallRefRoutine',
        'SetDuplicateRefRoutine',
        'SetDeleteRefRoutine',
    }) do
        blockCitizenRuntimeSetter(name)
    end

    -- Once this fused chunk has finished creating its fixed set of top-level threads, public
    -- CreateThread becomes deny-only. Internal runtime paths retain Trusted.Citizen.CreateThread.
    -- This prevents post-boot injected code from enrolling its own coroutine in the registry above.
    local blockedPublicCreateThread = Trusted.PublicSurface.deny
    Trusted.lockPublicThreadCreation = function()
        wrappedCitizenMembers.CreateThread = blockedPublicCreateThread
        Trusted.Citizen.CreateThread = blockedPublicCreateThread
        threadRuntime.rawCreateThread = blockedPublicCreateThread
        threadRuntime.create = blockedPublicCreateThread
        threadRuntime.wrap = blockedPublicCreateThread
        threadRuntime.registerGameplayWorkerOwner = blockedPublicCreateThread
        nativeSnapshot.CreateThread = blockedPublicCreateThread
        protectedDynamicFunctions.CreateThread = blockedPublicCreateThread
        updatePublicNativeEntry('CreateThread', blockedPublicCreateThread)
        Trusted.rawset(globalEnvironment, 'CreateThread', blockedPublicCreateThread)
        if Trusted.type(nativeSnapshot.Citizen) == 'table' then
            Trusted.rawset(nativeSnapshot.Citizen, 'CreateThread', blockedPublicCreateThread)
        end
    end

    -- Upvalue mutation bypasses every public-slot identity check: the function object stays exactly
    -- the same while debug.setupvalue swaps its private dependencies. Protect the introspection and
    -- mutation entry points themselves. Wails never legitimately calls these PUBLIC debug members
    -- (its integrity code holds private references captured above), so this boundary is intentionally
    -- stricter than the general native validator: only a direct Citizen-internal caller is allowed.
    -- Injected/resource code is blocked, latched and reported before the debug primitive can run.
    --
    -- Updating frozenTableBackings is essential: Wails.Native.debug is a readonly proxy over that
    -- backing. Leaving the original C function there would hand an attacker the exact bypass again
    -- even after the public global debug table was wrapped.
    local function protectDebugFunction(name)
        local debugTable = originalTableIdentities.debug
        local debugBacking = frozenTableBackings.debug
        local debugBaseline = frozenTableBaselines.debug
        if Trusted.type(debugTable) ~= 'table'
            or Trusted.type(debugBacking) ~= 'table'
            or Trusted.type(debugBaseline) ~= 'table'
        then
            return
        end
        local original = Trusted.rawget(debugTable, name)
        if Trusted.type(original) ~= 'function' then return end

        -- Citizen's scheduler and Wails both captured private references before this point. Keep the
        -- public table as a zero-upvalue deny surface; a reporting wrapper would itself expose its
        -- reportTamper/Trusted dependency graph to a pre-saved genuine debug.getupvalue.
        wrappedDebugMembers[name] = Trusted.PublicSurface.deny
        debugBacking[name] = Trusted.PublicSurface.deny
        debugBaseline[name] = Trusted.PublicSurface.deny
        Trusted.rawset(debugTable, name, Trusted.PublicSurface.deny)
    end

    local PROTECTED_DEBUG_FUNCTIONS = {
        'getinfo', 'getupvalue', 'setupvalue', 'upvalueid', 'upvaluejoin',
        'getlocal', 'setlocal', 'sethook', 'gethook', 'getregistry',
        'getmetatable', 'setmetatable', 'getuservalue', 'setuservalue', 'debug',
    }
    for i = 1, #PROTECTED_DEBUG_FUNCTIONS do
        protectDebugFunction(PROTECTED_DEBUG_FUNCTIONS[i])
    end

    -- A generated named-native Lua stub commonly retains the raw dispatcher in its own upvalues.
    -- Even read-only natives therefore cannot remain in public _G after an attacker had a chance to
    -- save the genuine debug.getupvalue before this resource booted. Wails already captured every
    -- reviewed callable in nativeSnapshot/protectedDynamicFunctions and the lexical Wails.Native
    -- proxy; replace the public aliases only. This deliberately happens after all specialized
    -- installers above have captured/constructed their private values.
    for i = 1, #PROTECTED_DYNAMIC_FUNCTION_NAMES do
        local name = PROTECTED_DYNAMIC_FUNCTION_NAMES[i]
        if Trusted.type(protectedDynamicFunctions[name]) == 'function' then
            if name == 'DuplicateFunctionReference' or name == 'DeleteFunctionReference' then
                -- MsgPack decoding and its __gc finalizer run before/outside Wails callback leases.
                -- Keep the raw runtime helper instead of routing it through a stack/coroutine gate.
                local runtimeOriginal = protectedDynamicFunctions[name]
                wrappedNativeWrappers[name] = runtimeOriginal
                nativeSnapshot[name] = runtimeOriginal
                Trusted.PublicSurface.globalOverrides[name] = runtimeOriginal
                updatePublicNativeEntry(name, runtimeOriginal)
                Trusted.rawset(globalEnvironment, name, runtimeOriginal)
            else
                wrappedNativeWrappers[name] = Trusted.PublicSurface.deny
                Trusted.PublicSurface.globalOverrides[name] = Trusted.PublicSurface.deny
                Trusted.rawset(globalEnvironment, name, Trusted.PublicSurface.deny)
            end
        end
    end

    -- Cfx's global metatable lazily resolves named natives through __index and writes the result
    -- into whatever receiver table it is given. Calling that raw metamethod with a disposable
    -- receiver previously returned an unwrapped native without changing any watched _G slot.
    -- Every native Wails legitimately needs has already been resolved above. Replace the loader
    -- with a no-upvalue deny function instead of publishing a guard closure which itself retains
    -- the original loader and all private native baselines through debug.getupvalue.
    if Trusted.type(Trusted.metatableSnapshots.globalMetatable) ~= 'table' then
        rejectNativeExecBootstrap('missing-global-metatable')
        return
    end
    if Trusted.type(Trusted.rawget(Trusted.metatableSnapshots.globalMetatable, '__index')) ~= 'function' then
        rejectNativeExecBootstrap('missing-global-native-index')
        return
    end
    local blockedGlobalNativeIndex = Trusted.PublicSurface.deny
    Trusted.rawset(Trusted.metatableSnapshots.globalMetatable, '__index', blockedGlobalNativeIndex)
    Trusted.rawset(Trusted.metatableSnapshots.globalMetatable, '__metatable', false)
    Trusted.metatableSnapshots.globalFields.__index = blockedGlobalNativeIndex
    Trusted.metatableSnapshots.globalFields.__metatable = false

    -- Cheap safety valve for siteValidityCache/activeLinesCache (see their declaration above for
    -- why unbounded growth isn't realistically reachable here - this is defense-in-depth, not a
    -- load-bearing guard). Bounded iteration: bails the moment it confirms the cache is oversized,
    -- never walks further than UNBOUNDED_CACHE_SAFETY_CAP + 1 entries.
    local function clearCacheIfOversized(cache)
        local count = 0
        for _ in Trusted.pairs(cache) do
            count = count + 1
            if count > UNBOUNDED_CACHE_SAFETY_CAP then
                for staleKey in Trusted.pairs(cache) do cache[staleKey] = nil end
                return
            end
        end
    end

    -- Periodic native-provenance-by-debug.getinfo check REMOVED 2026-07-25 - see the removal note
    -- near this function's old top-level `nativeProvenanceMismatches` declaration far above for the
    -- full reasoning (confirmed against real FXServer source: every named native, including harmless
    -- framework calls, is a genuine Lua function, so "must currently be C" can never pass on this
    -- platform, live incident: banned on join for CancelEvent/DeleteObject/DeletePed/... on
    -- essentially the whole PROTECTED_DYNAMIC_FUNCTION_NAMES \ PROTECTED_EXEC_NATIVES set at once).

    -- Dedicated re-assert loop for these slots (see "own dedicated periodic re-assert loop" in the
    -- block header for why this isn't folded into the invoker watchdog above in this first pass).
    -- PRESET(FAST), same reasoning as the gameplay cycle fence: this is high-frequency shared
    -- security infrastructure, not detection logic. It stays inside the VM; only the extra
    -- bytecode security passes come off.
    threadRuntime.create(LPH_JIT_MAX(function()
        -- The slot sweep walks several hundred entries. Doing that in one burst once a second put
        -- the whole cost into a single frame, which is what a resmon peak measures. Splitting it
        -- over four sub-ticks keeps the coverage identical - every slot is still visited once per
        -- NATIVE_SLOT_GUARD_INTERVAL_MS - while the per-frame share drops to a quarter.
        --
        -- Safe to resume with `next` across ticks: wrappedNativeWrappers is fully populated during
        -- the synchronous bootstrap above and never written again afterwards, so the cursor key
        -- cannot be removed under us. The cursor is reset whenever a tick fails, so even an
        -- unexpected mutation degrades to a restarted sweep rather than a repeating error.
        local SWEEP_PHASES = 4
        local sweepInterval = Trusted.math.floor(NATIVE_SLOT_GUARD_INTERVAL_MS / SWEEP_PHASES)
        local sweepBudget = 0
        for _ in Trusted.pairs(wrappedNativeWrappers) do sweepBudget = sweepBudget + 1 end
        -- +1 so an entry count that does not divide evenly still completes inside one full period.
        sweepBudget = Trusted.math.floor(sweepBudget / SWEEP_PHASES) + 1
        local sweepCursor = nil
        local sweepPhase = 0
        -- Callback-cell verification cadence, expressed as a RELATIONSHIP to the watchdog period
        -- rather than as a second constant beside it. Sub-scope profiling put the record audit at
        -- 2.937ms against 0.110/0.028/0.021ms for everything else in this worker, and inside the
        -- record audit the cost is concentrated in one place: three pcall(debug.getupvalue) per
        -- active record, about 81 debug-library calls per pass. There is no cheaper stand-in - the
        -- upvalue has to be read to know it is unchanged - so the only lever is how often.
        --
        -- Deriving it from the period is the point. Both numbers move together, so a later change
        -- to NATIVE_SLOT_GUARD_INTERVAL_MS cannot silently stretch or collapse the window a swapped
        -- handler body can live in: that window stays about four seconds either way. Writing it as
        -- a bare "every 4th period" would have made the doubling above quietly turn 4s into 8s,
        -- which is exactly the silent-coupling failure AGENTS.md warns about for sample intervals.
        local CELL_AUDIT_WINDOW_MS = 4000
        local cellAuditEveryNPeriods = Trusted.math.floor(
            CELL_AUDIT_WINDOW_MS / NATIVE_SLOT_GUARD_INTERVAL_MS
        )
        if cellAuditEveryNPeriods < 1 then cellAuditEveryNPeriods = 1 end
        local cellAuditCountdown = 0
        local cellAuditDue = true
        -- Protected-event audit cursor, carried across sub-ticks. A trace put the record audit at
        -- 2.48ms in one burst once a second while the four sub-ticks around it did 0.19ms each, so
        -- it is sliced the same way the slot sweep above already is: a quarter of the ledger per
        -- sub-tick, one complete pass per NATIVE_SLOT_GUARD_INTERVAL_MS. Coverage and worst-case
        -- detection latency are unchanged - every record is still visited once per period - only
        -- the per-frame share drops to a quarter.
        --
        -- auditExpected accumulates across the slices because the cross-check that consumes it has
        -- to see the COMPLETE record set: it deletes scheduler/mirror handlers that no record
        -- accounts for, so running it against a partial set would remove live handlers. It is
        -- therefore gated on the pass actually finishing, and any change to the ledger size
        -- restarts the pass rather than mixing two generations.
        --
        -- The two halves are separated in TIME rather than sharing a sub-tick. The record pass runs
        -- on phases 0-1, the cross-check on phases 2-3 against the set phase 1 froze. That is what
        -- removes the burst: before, one sub-tick in four carried a whole record slice AND the
        -- entire cross-check, which is the 6-14ms outlier a profile of the shipping build shows.
        --
        -- The period is unchanged at NATIVE_SLOT_GUARD_INTERVAL_MS and so is the detection latency:
        -- the pass still completes and is still cross-checked inside one period.
        --
        -- The frozen set is only usable while the ledger it was built from is unchanged. If the
        -- count moves between phase 1 and either cross-check half, the whole cross-check is skipped
        -- for this period rather than run against a stale set - skipping finds nothing, running
        -- stale deletes live handlers, so the fail-safe direction is obvious.
        local auditCount = 0
        local auditExpected = nil
        local auditEmptySet = {}
        local auditPending = nil
        local auditPendingCount = 0
        local auditRecordKeys, auditRecordKeyCount = {}, 0
        local auditMirrorKeys, auditMirrorKeyCount = {}, 0
        while true do
            if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end -- DEBUG-PROFILERSCOPE
            Trusted.Citizen.Wait(sweepInterval)
            -- Trusted.threadPrint('nativeExecWatchdog') -- DEBUG-THREADPRINT
            if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin('nativeExecWatchdog') end -- DEBUG-PROFILERSCOPE
            local executionContextOk = clearCurrentDebugHook('native-exec-watchdog')
                and verifySecurityCoroutineContext('native-exec-watchdog')
            local tickOk, tickError = Trusted.pcall(function()
            -- Bound once for this sub-tick, exactly as the sibling globalIntegrityWatchdog body
            -- does and for the same reason: the slot sweep walks a quarter of several hundred
            -- wrappers and the record audit runs about fourteen type checks per record, all of
            -- which were plain table lookups on every iteration.
            --
            -- Same safety argument: this body never yields, so nothing can swap a Trusted slot
            -- between binding and use. A binding that spanned a yield would not be equivalent,
            -- which is why these stay per-tick rather than moving to chunk scope.
            local tickRawget, tickRawset, tickNext = Trusted.rawget, Trusted.rawset, Trusted.next
            local tickType, tickTostring = Trusted.type, Trusted.tostring
            local tickFloor = Trusted.math.floor
            if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin('nativeExec:slotSweep') end -- DEBUG-PROFILERSCOPE
            local swept = 0
            while swept < sweepBudget do
                local name, wrapper = tickNext(wrappedNativeWrappers, sweepCursor)
                if name == nil then sweepCursor = nil break end
                sweepCursor = name
                if tickRawget(globalEnvironment, name) ~= wrapper then
                    tickRawset(globalEnvironment, name, wrapper)
                    if reportTamper then reportTamper('native-exec-shadow', name) end
                end
                swept = swept + 1
            end
            if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end -- DEBUG-PROFILERSCOPE
            -- Everything below used to be gated to one sub-tick in four, which put the whole
            -- remainder of this worker into a single frame. Named sub-scopes then measured that
            -- remainder: libraries 0.028ms, privateApi 0.018ms, ledgerAuthority 0.110ms and caches
            -- 0.021ms, against records at 2.937ms. The cheap sections were never worth gating - the
            -- record audit was the entire reason the gate existed - so they simply run every
            -- sub-tick now, which also checks them four times as often rather than less.
            --
            -- Only the cache trim and the tamper flush stay per-period, to leave the outbound
            -- report cadence exactly where it was.
            sweepPhase = sweepPhase + 1
            local fullPeriod = sweepPhase >= SWEEP_PHASES
            if fullPeriod then sweepPhase = 0 end
            -- 0-based index of this sub-tick within the period. sweepPhase has already been advanced
            -- and wrapped above, so it reads 1,2,3,0 for the four ticks; the record pass runs on 0-1
            -- and the cross-check on 2-3 against the set phase 1 froze.
            local auditPhase = fullPeriod and (SWEEP_PHASES - 1) or (sweepPhase - 1)
            if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin('nativeExec:libraries') end -- DEBUG-PROFILERSCOPE
            local citizenTable = nativeSnapshot.Citizen
            if tickType(citizenTable) == 'table' then
                if tickRawget(globalEnvironment, 'Citizen') ~= citizenTable then
                    tickRawset(globalEnvironment, 'Citizen', citizenTable)
                    if reportTamper then reportTamper('global-library-slot', 'Citizen') end
                end
                if Trusted.metatableSnapshots.citizenMetatable then
                    repairProtectedMetatable(
                        citizenTable,
                        Trusted.metatableSnapshots.citizenMetatable,
                        Trusted.metatableSnapshots.citizenFields,
                        'citizen-metatable'
                    )
                end
                for name, wrapper in Trusted.pairs(wrappedCitizenMembers) do
                    if tickRawget(citizenTable, name) ~= wrapper then
                        tickRawset(citizenTable, name, wrapper)
                        if reportTamper then reportTamper('citizen-member-shadow', name) end
                    end
                end
            end
            local debugTable = originalTableIdentities.debug
            if tickType(debugTable) == 'table' then
                for name, wrapper in Trusted.pairs(wrappedDebugMembers) do
                    if tickRawget(debugTable, name) ~= wrapper then
                        tickRawset(debugTable, name, wrapper)
                        if reportTamper then reportTamper('debug-member-shadow', name) end
                    end
                end
            end
            if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end -- DEBUG-PROFILERSCOPE (libraries)
            if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin('nativeExec:privateApi') end -- DEBUG-PROFILERSCOPE
            local privateApiMetatableOk, privateApiMetatable = Trusted.pcall(
                Trusted.debug.getmetatable,
                privateInternalApis
            )
            if not privateApiMetatableOk or privateApiMetatable ~= nil then
                Trusted.pcall(Trusted.debug.setmetatable, privateInternalApis, nil)
                reportTamper('wails-private-state-leak', 'private-api-metatable')
            end
            local privateApiBaselines = {
                AddEventHandler = trustedDebugReferenceBaseline.privateAddEventHandler,
                RegisterNetEvent = trustedDebugReferenceBaseline.privateRegisterNetEvent,
                RemoveEventHandler = trustedDebugReferenceBaseline.privateRemoveEventHandler,
                RegisterNuiCallbackType = trustedDebugReferenceBaseline.privateRegisterNuiCallbackType,
                RegisterResourceAsEventHandler =
                    trustedDebugReferenceBaseline.privateRegisterResourceAsEventHandler,
                RetireProtectedEventHandler = trustedDebugReferenceBaseline.retireProtectedEventHandler,
            }
            for apiName, expectedApi in tickNext, privateApiBaselines do
                if tickRawget(privateInternalApis, apiName) ~= expectedApi then
                    tickRawset(privateInternalApis, apiName, expectedApi)
                    reportTamper('wails-private-state-leak', 'private-api:' .. apiName)
                end
            end
            if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end -- DEBUG-PROFILERSCOPE (privateApi)
            if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin('nativeExec:ledgerAuthority') end -- DEBUG-PROFILERSCOPE
            -- Keep the authoritative registration ledger behind the private registration bridge.
            -- The public/diagnostic mirror and scheduler entry are both disposable: rebuilding
            -- only from either of those two mutable tables let an attacker erase both coherently
            -- and remove an init, honeypot, NUI or gameplay handler without a watchdog finding.
            local schedulerHandlers = trustedDebugReferenceBaseline.schedulerEventHandlers
            local protectedMirror = trustedDebugReferenceBaseline.protectedHandlerMirror
            local ledgerA = tickRawget(privateInternalApis, 'ProtectedHandlerLedger')
            local ledgerB = tickRawget(trustedDebugReferenceBaseline, 'protectedHandlerLedger')
            local ledgerC = tickRawget(nativeSnapshot, '__wailsProtectedHandlerLedger')
            local trustedLedger = nil
            if ledgerA == ledgerB or ledgerA == ledgerC then
                trustedLedger = ledgerA
            elseif ledgerB == ledgerC then
                trustedLedger = ledgerB
            end
            if tickType(trustedLedger) ~= 'function' then
                reportTamper('wails-private-state-leak', 'event-ledger-authority-majority')
            else
                if protectedHandlerLedger ~= trustedLedger or ledgerA ~= trustedLedger
                    or ledgerB ~= trustedLedger or ledgerC ~= trustedLedger
                then
                    protectedHandlerLedger = trustedLedger
                    tickRawset(privateInternalApis, 'ProtectedHandlerLedger', trustedLedger)
                    tickRawset(trustedDebugReferenceBaseline, 'protectedHandlerLedger', trustedLedger)
                    tickRawset(nativeSnapshot, '__wailsProtectedHandlerLedger', trustedLedger)
                    reportTamper('wails-private-state-leak', 'event-ledger-authority-reference')
                end
            end
            local protectedCount, protectedLedgerIntact
            if trustedLedger then
                protectedCount, protectedLedgerIntact = trustedLedger('count')
            end
            if tickType(schedulerHandlers) == 'table'
                and tickType(protectedMirror) == 'table'
                and tickType(protectedCount) == 'number'
                and protectedCount == tickFloor(protectedCount)
                and protectedCount >= 0 and protectedCount <= 512
            then
                if protectedLedgerIntact ~= true then
                    reportTamper('wails-private-state-leak', 'event-canonical-ledger')
                end
                if privateInternalApis.protectedHandlerCount ~= protectedCount then
                    tickRawset(privateInternalApis, 'protectedHandlerCount', protectedCount)
                    reportTamper('wails-private-state-leak', 'event-canonical-count')
                end
                if privateInternalApis.schedulerEventHandlers ~= schedulerHandlers then
                    privateInternalApis.schedulerEventHandlers = schedulerHandlers
                    reportTamper('wails-private-state-leak', 'event-registry-private-root')
                end
                if privateInternalApis.protectedHandlerMirror ~= protectedMirror then
                    privateInternalApis.protectedHandlerMirror = protectedMirror
                    reportTamper('wails-private-state-leak', 'event-mirror-root-identity')
                end
                if nativeSnapshot.__wailsSchedulerEventHandlers ~= schedulerHandlers then
                    nativeSnapshot.__wailsSchedulerEventHandlers = schedulerHandlers
                    reportTamper('wails-private-state-leak', 'event-registry-private-identity')
                end
                if Trusted.schedulerEventHandlers ~= schedulerHandlers then
                    Trusted.schedulerEventHandlers = schedulerHandlers
                    reportTamper('wails-private-state-leak', 'event-registry-identity')
                end
                if nativeSnapshot.__wailsProtectedNetEventHandlers ~= protectedMirror then
                    nativeSnapshot.__wailsProtectedNetEventHandlers = protectedMirror
                    reportTamper('wails-private-state-leak', 'event-registry-mirror-identity')
                end
                if Trusted.protectedNetEventHandlers ~= protectedMirror then
                    Trusted.protectedNetEventHandlers = protectedMirror
                    reportTamper('wails-private-state-leak', 'event-registry-baseline')
                end
                local registryMetaOk, registryMetatable = Trusted.pcall(
                    Trusted.debug.getmetatable,
                    schedulerHandlers
                )
                if not registryMetaOk or registryMetatable ~= nil then
                    Trusted.pcall(Trusted.debug.setmetatable, schedulerHandlers, nil)
                    reportTamper('wails-private-state-leak', 'event-registry-metatable')
                end
                if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end -- DEBUG-PROFILERSCOPE (ledgerAuthority)
                if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin('nativeExec:records') end -- DEBUG-PROFILERSCOPE
                -- Phase 0 always starts a fresh pass; phase 1 continues it only while the ledger it
                -- began against is still the same size. Mixing records from two generations into one
                -- accumulator is what would let the cross-check below delete a handler that is
                -- perfectly live, so a change abandons the pass instead of resuming it.
                if auditPhase == 0 then
                    auditExpected = {}
                    auditCount = protectedCount
                    -- Decided once, at the start of the pass, so both halves of the same pass agree.
                    -- Deciding per half would check one part of the ledger and skip the other in the
                    -- same period, which is a coverage hole rather than a cadence.
                    cellAuditDue = cellAuditCountdown <= 0
                    cellAuditCountdown = cellAuditDue
                        and (cellAuditEveryNPeriods - 1)
                        or (cellAuditCountdown - 1)
                elseif auditExpected ~= nil and auditCount ~= protectedCount then
                    auditExpected = nil
                end
                local expectedByEvent = auditExpected or auditEmptySet
                local recordFirst, recordLast = 1, 0
                if auditPhase <= 1 and auditExpected ~= nil then
                    recordFirst = tickFloor(protectedCount * auditPhase / 2) + 1
                    recordLast = tickFloor(protectedCount * (auditPhase + 1) / 2)
                end
                for recordIndex = recordFirst, recordLast do
                    local record, recordIntegrityIntact = trustedLedger('record', recordIndex)
                    if recordIntegrityIntact ~= true then
                        reportTamper('wails-private-state-leak', 'event-canonical-ledger-record:'
                            .. tickTostring(recordIndex))
                    end
                    local recordActive, retirementIntegrityIntact
                    if tickType(record) == 'table'
                        and tickType(record.registration) == 'table'
                    then
                        recordActive, retirementIntegrityIntact = trustedLedger(
                            'active',
                            record.registration
                        )
                        if retirementIntegrityIntact ~= true then
                            reportTamper('wails-private-state-leak', 'event-canonical-retirement:'
                                .. tickTostring(recordIndex))
                        end
                    end
                    if tickType(record) ~= 'table'
                        or tickType(record.eventName) ~= 'string'
                        or tickType(record.key) ~= 'number'
                        or record.key ~= tickFloor(record.key)
                        or record.key < 0
                        or tickType(record.entry) ~= 'table'
                        or tickType(record.handlers) ~= 'table'
                        or tickType(record.callback) ~= 'function'
                        or tickType(record.innerCallback) ~= 'function'
                        or tickType(record.registration) ~= 'table'
                        or tickType(record.networked) ~= 'boolean'
                        or tickType(record.hadSafeForNet) ~= 'boolean'
                        or tickType(record.callbackCells) ~= 'table'
                    then
                        reportTamper('wails-private-state-leak', 'event-canonical-record:'
                            .. tickTostring(recordIndex))
                    elseif recordActive == true then
                        -- Verify the three callback cells by the POSITIONS bound at registration
                        -- time, never by upvalue name. Luraph strips upvalue names even from an
                        -- non-virtualized closure, so the previous name comparison counted
                        -- zero of three on every real obfuscated build and reported an
                        -- authenticated hard tamper finding for all 27 protected events on every
                        -- join - while the unobfuscated build passed. Value identity against
                        -- innerCallback is the property this audit actually needs; the names were
                        -- only ever a way to find the cells, and internalAddEventHandler now does
                        -- that once while the closure is provably pristine.
                        --
                        -- Gated on cellAuditDue: this loop is the single most expensive thing in
                        -- either watchdog (three debug-library calls per active record, ~81 per
                        -- pass, and the record audit measured 2.937ms against 0.110ms for the next
                        -- largest section). It now runs on a period derived from the watchdog
                        -- interval so the window a swapped handler body can live in stays at about
                        -- four seconds regardless of that interval. Everything else in this record
                        -- audit - shape validation, alias and duplicate-key detection, and the
                        -- cross-check that removes unaccounted handlers - still runs every pass.
                        local callbackCells = cellAuditDue and record.callbackCells or nil
                        for cellIndex = 1, callbackCells and #callbackCells or 0 do
                            local upvalueIndex = callbackCells[cellIndex]
                            local readOk, upvalueName, upvalueValue = Trusted.pcall(
                                trustedDebugReferenceBaseline.getupvalue,
                                record.callback,
                                upvalueIndex
                            )
                            if not readOk or upvalueName == nil then
                                reportTamper(
                                    'wails-private-state-leak',
                                    'event-callback-shape:' .. record.eventName
                                )
                            elseif upvalueValue ~= record.innerCallback then
                                Trusted.pcall(
                                    trustedDebugReferenceBaseline.setupvalue,
                                    record.callback,
                                    upvalueIndex,
                                    record.innerCallback
                                )
                                reportTamper(
                                    'wails-private-state-leak',
                                    'event-callback-ledger:' .. record.eventName
                                )
                            end
                        end
                        local expected = expectedByEvent[record.eventName]
                        if not expected then
                            expected = {
                                entry = record.entry,
                                handlers = record.handlers,
                                safeForNet = record.safeForNet,
                                hadSafeForNet = record.hadSafeForNet,
                                records = {},
                            }
                            expectedByEvent[record.eventName] = expected
                        elseif expected.entry ~= record.entry or expected.handlers ~= record.handlers then
                            reportTamper('wails-private-state-leak', 'event-canonical-alias:'
                                .. record.eventName)
                        end
                        if expected.records[record.key] ~= nil then
                            reportTamper('wails-private-state-leak', 'event-canonical-key:'
                                .. record.eventName)
                        else
                            expected.records[record.key] = record
                        end
                    end
                end

                if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end -- DEBUG-PROFILERSCOPE (records)
                -- Phase 1 completed the pass, so hand the set over to the cross-check phases and
                -- snapshot both key lists now. Arrays rather than a `next` cursor for the same
                -- reason as the integrity walks: the mirror walk deletes entries as it goes.
                if auditPhase == 1 and auditExpected ~= nil and auditCount == protectedCount then
                    auditPending = auditExpected
                    auditPendingCount = auditCount
                    auditRecordKeyCount = 0
                    for eventName in tickNext, auditPending do
                        auditRecordKeyCount = auditRecordKeyCount + 1
                        auditRecordKeys[auditRecordKeyCount] = eventName
                    end
                    auditMirrorKeyCount = 0
                    for eventName in tickNext, protectedMirror do
                        auditMirrorKeyCount = auditMirrorKeyCount + 1
                        auditMirrorKeys[auditMirrorKeyCount] = eventName
                    end
                end
                auditExpected = auditPhase == 1 and nil or auditExpected

                -- The cross-check removes every scheduler and mirror handler that no ledger record
                -- accounts for. It may therefore only ever see a COMPLETE set built from the ledger
                -- as it is right now: a partial or stale set deletes live handlers instead of
                -- finding tampered ones. Both conditions are re-checked on every half.
                --
                -- Expressed by feeding the walks an empty set rather than by returning early: an
                -- early return would also skip the tamper flush below, and a pass that restarts
                -- mid-period would then hold findings back for several periods.
                local crossCheckUsable = auditPhase >= 2
                    and auditPending ~= nil
                    and auditPendingCount == protectedCount
                local expectedByEvent = crossCheckUsable and auditPending or auditEmptySet
                local crossCheckFirst, crossCheckLast = 1, 0
                local mirrorFirst, mirrorLast = 1, 0
                if crossCheckUsable then
                    local half = auditPhase - 2
                    crossCheckFirst = tickFloor(auditRecordKeyCount * half / 2) + 1
                    crossCheckLast = tickFloor(auditRecordKeyCount * (half + 1) / 2)
                    mirrorFirst = tickFloor(auditMirrorKeyCount * half / 2) + 1
                    mirrorLast = tickFloor(auditMirrorKeyCount * (half + 1) / 2)
                end
                if auditPhase == 3 then auditPending = nil end
                if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin('nativeExec:crossCheck') end -- DEBUG-PROFILERSCOPE
                for keyIndex = crossCheckFirst, crossCheckLast do
                    local eventName = auditRecordKeys[keyIndex]
                    local expected = eventName ~= nil and tickRawget(expectedByEvent, eventName) or nil
                    if expected ~= nil then
                    local entry = tickRawget(schedulerHandlers, eventName)
                    if entry ~= expected.entry then
                        tickRawset(schedulerHandlers, eventName, expected.entry)
                        entry = expected.entry
                        reportTamper('wails-private-state-leak', 'event-entry:' .. eventName)
                    end
                    if tickRawget(entry, 'handlers') ~= expected.handlers then
                        tickRawset(entry, 'handlers', expected.handlers)
                        reportTamper('wails-private-state-leak', 'event-handlers:' .. eventName)
                    end
                    local currentSafeForNet = tickRawget(entry, 'safeForNet')
                    if currentSafeForNet ~= expected.safeForNet
                        or (currentSafeForNet ~= nil) ~= expected.hadSafeForNet
                    then
                        tickRawset(entry, 'safeForNet', expected.hadSafeForNet
                            and expected.safeForNet or nil)
                        reportTamper('wails-private-state-leak', 'event-safe:' .. eventName)
                    end
                    for handlerKey, handler in tickNext, expected.handlers do
                        local expectedRecord = expected.records[handlerKey]
                        if not expectedRecord or handler ~= expectedRecord.callback then
                            tickRawset(expected.handlers, handlerKey, nil)
                            reportTamper('wails-private-state-leak', 'event-handler-extra:' .. eventName)
                        end
                    end
                    for handlerKey, record in tickNext, expected.records do
                        if tickRawget(expected.handlers, handlerKey) ~= record.callback then
                            tickRawset(expected.handlers, handlerKey, record.callback)
                            reportTamper('wails-private-state-leak', 'event-handler:' .. eventName)
                        end
                    end

                    local mirrorRecords = tickRawget(protectedMirror, eventName)
                    if tickType(mirrorRecords) ~= 'table' then
                        mirrorRecords = {}
                        tickRawset(protectedMirror, eventName, mirrorRecords)
                        reportTamper('wails-private-state-leak', 'event-mirror:' .. eventName)
                    end
                    for handlerKey, record in tickNext, mirrorRecords do
                        local expectedRecord = expected.records[handlerKey]
                        if not expectedRecord or record ~= expectedRecord.callback then
                            tickRawset(mirrorRecords, handlerKey, nil)
                            reportTamper('wails-private-state-leak', 'event-mirror-extra:' .. eventName)
                        end
                    end
                    for handlerKey, record in tickNext, expected.records do
                        if tickRawget(mirrorRecords, handlerKey) ~= record.callback then
                            tickRawset(mirrorRecords, handlerKey, record.callback)
                            reportTamper('wails-private-state-leak', 'event-mirror-record:' .. eventName)
                        end
                    end
                    end
                end
                for keyIndex = mirrorFirst, mirrorLast do
                    local eventName = auditMirrorKeys[keyIndex]
                    if eventName ~= nil and tickRawget(protectedMirror, eventName) ~= nil
                        and tickRawget(expectedByEvent, eventName) == nil
                    then
                        tickRawset(protectedMirror, eventName, nil)
                        reportTamper('wails-private-state-leak', 'event-mirror-retired:'
                            .. tickTostring(eventName))
                    end
                end
                if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end -- DEBUG-PROFILERSCOPE (crossCheck)
            else
                -- DEBUG-PROFILERSCOPE: the ledgerAuthority scope is still open on this path,
                -- because the records/crossCheck scopes that would have closed it are skipped.
                if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end
                -- The ledger root is unusable this tick, so any half-finished pass is abandoned
                -- rather than resumed against whatever the ledger becomes next.
                auditExpected = nil
                -- The frozen set goes with it. It was built from a ledger root that is no longer
                -- trustworthy, and the cross-check deletes on the strength of that set.
                auditPending = nil
                reportTamper('wails-private-state-leak', 'event-canonical-root')
            end
            if fullPeriod then
                if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin('nativeExec:caches') end -- DEBUG-PROFILERSCOPE
                clearCacheIfOversized(siteValidityCache)
                clearCacheIfOversized(activeLinesCache)
                flushTamperReport()
                if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end -- DEBUG-PROFILERSCOPE (caches)
            end
            end)
            if not tickOk then
                -- Restart the sweep rather than resuming from a cursor whose key may no longer be
                -- in the table; a stale cursor would otherwise fail every following tick too.
                sweepCursor = nil
                sweepPhase = 0
                reportScriptError('native-exec-watchdog', tickError)
            elseif executionContextOk then
                securityThreadPulses.nativeExecWatchdog = securityThreadPulses.nativeExecWatchdog + 1
            end
        end
    end))
end

initNativeExecValidation()

-- Do not continue with attacker-supplied registration closures after merely latching a finding:
-- that forwarder controls whether the later init/refill/ACK handlers exist at all. The direct,
-- already-proven TriggerServerEvent bridge can still deliver the unconditional bootstrap report;
-- aborting here leaves no heartbeat emulator/session material behind.
if Trusted.registrationBridgeReady ~= true then
    Trusted.pcall(
        trustedTriggerServerEvent,
        'wails:bootstrapCompromised',
        'event-registration-provenance'
    )
    return
end

-- Public registration/NUI globals are deny-only. Core code uses pre-captured originals that are
-- never reachable from the public Wails.Native proxy. AddEventHandler's scheduler implementation
-- performs a public RegisterResourceAsEventHandler lookup; that slot is intentionally blocked, so
-- repeat the host registration through the private raw bridge after updating the scheduler table.
local internalTriggerServerEvent = trustedTriggerServerEvent
privateInternalApis.schedulerEventHandlers = Trusted.schedulerEventHandlers
protectedHandlerLedger = (function()
    local records = {}
    local recordSeal = {}
    local retirements = {}
    local retirementSeal = {}
    local count = 0
    local retirementCount = 0
    records[recordSeal] = recordSeal
    retirements[retirementSeal] = retirementSeal

    local function createRecordCapsule(record)
        local eventName = Trusted.rawget(record, 'eventName')
        local entry = Trusted.rawget(record, 'entry')
        local handlers = Trusted.rawget(record, 'handlers')
        local key = Trusted.rawget(record, 'key')
        local callback = Trusted.rawget(record, 'callback')
        local innerCallback = Trusted.rawget(record, 'innerCallback')
        local callbackCells = Trusted.rawget(record, 'callbackCells')
        local registration = Trusted.rawget(record, 'registration')
        local networked = Trusted.rawget(record, 'networked')
        local hadSafeForNet = Trusted.rawget(record, 'hadSafeForNet')
        local safeForNet = Trusted.rawget(record, 'safeForNet')
        local retirable = Trusted.rawget(record, 'retirable') == true
        local reader = (function(
            readerEventName,
            readerEntry,
            readerHandlers,
            readerKey,
            readerCallback,
            readerInnerCallback,
            readerCallbackCells,
            readerRegistration,
            readerNetworked,
            readerHadSafeForNet,
            readerSafeForNet,
            readerRetirable
        )
            return function()
                return readerEventName, readerEntry, readerHandlers, readerKey, readerCallback,
                    readerInnerCallback, readerCallbackCells, readerRegistration, readerNetworked,
                    readerHadSafeForNet, readerSafeForNet, readerRetirable
            end
        end)(
            eventName, entry, handlers, key, callback, innerCallback, callbackCells, registration,
            networked, hadSafeForNet, safeForNet, retirable
        )
        return (function(
            expectedReader,
            expectedEventName,
            expectedEntry,
            expectedHandlers,
            expectedKey,
            expectedCallback,
            expectedInnerCallback,
            expectedCallbackCells,
            expectedRegistration,
            expectedNetworked,
            expectedHadSafeForNet,
            expectedSafeForNet,
            expectedRetirable
        )
            return function()
                local currentEventName, currentEntry, currentHandlers, currentKey, currentCallback,
                    currentInnerCallback, currentCallbackCells, currentRegistration,
                    currentNetworked, currentHadSafeForNet, currentSafeForNet,
                    currentRetirable = reader()
                return currentEventName, currentEntry, currentHandlers, currentKey, currentCallback,
                    currentInnerCallback, currentCallbackCells, currentRegistration,
                    currentNetworked, currentHadSafeForNet, currentSafeForNet, currentRetirable,
                    reader == expectedReader
                    and currentEventName == expectedEventName
                    and currentEntry == expectedEntry
                    and currentHandlers == expectedHandlers
                    and currentKey == expectedKey
                    and currentCallback == expectedCallback
                    and currentInnerCallback == expectedInnerCallback
                    and currentCallbackCells == expectedCallbackCells
                    and currentRegistration == expectedRegistration
                    and currentNetworked == expectedNetworked
                    and currentHadSafeForNet == expectedHadSafeForNet
                    and currentSafeForNet == expectedSafeForNet
                    and currentRetirable == expectedRetirable
            end
        end)(
            reader, eventName, entry, handlers, key, callback, innerCallback, callbackCells,
            registration, networked, hadSafeForNet, safeForNet, retirable
        )
    end

    local function readRecordCapsule(capsule)
        if Trusted.type(capsule) ~= 'function' then return nil, false end
        local ok, eventName, entry, handlers, key, callback, innerCallback, callbackCells,
            registration, networked, hadSafeForNet, safeForNet, retirable, intact =
            Trusted.pcall(capsule)
        if not ok or intact ~= true then return nil, false end
        return {
            eventName = eventName,
            entry = entry,
            handlers = handlers,
            key = key,
            callback = callback,
            innerCallback = innerCallback,
            callbackCells = callbackCells,
            registration = registration,
            networked = networked,
            hadSafeForNet = hadSafeForNet,
            safeForNet = safeForNet,
            retirable = retirable,
        }, true
    end

    local function createRetirementCapsule(registration)
        local reader = (function(readerRegistration)
            return function() return readerRegistration end
        end)(registration)
        return (function(expectedReader, expectedRegistration)
            return function()
                local currentRegistration = reader()
                return currentRegistration,
                    reader == expectedReader and currentRegistration == expectedRegistration
            end
        end)(reader, registration)
    end

    local function readRetirementCapsule(capsule)
        if Trusted.type(capsule) ~= 'function' then return nil, false end
        local ok, registration, intact = Trusted.pcall(capsule)
        if not ok or intact ~= true or Trusted.type(registration) ~= 'table' then
            return nil, false
        end
        return registration, true
    end

    -- LPH_NO_VIRTUALIZE for the same reason as detectionConfigFingerprint: this runs twice on every
    -- `count` call, walks both 512-slot journals, and measured 1.638ms per period as
    -- `nativeExec:ledgerAuthority`. It is a structural sequence/seal walk over integers and table
    -- keys - it carries no detection semantics and no secret, so the VM dispatch per comparison is
    -- pure cost. The tamper decisions it feeds stay virtualized in the caller.
    local validateSequence = LPH_NO_VIRTUALIZE(function(sequence, seal, expectedCount, bidirectional)
        local intact = sequence[seal] == seal
        if not intact then sequence[seal] = seal end
        local reverseByIndex = {}
        if bidirectional then
            for key, value in Trusted.next, sequence do
                if Trusted.type(key) == 'function'
                    and Trusted.type(value) == 'number'
                    and value == Trusted.math.floor(value)
                    and value >= 1 and value <= 512
                then
                    if reverseByIndex[value] and reverseByIndex[value] ~= key then
                        intact = false
                    else
                        reverseByIndex[value] = key
                    end
                elseif key ~= seal and Trusted.type(key) ~= 'number' then
                    intact = false
                end
            end
        end
        local highest = 0
        local sawGap = false
        for index = 1, 512 do
            local current = Trusted.rawget(sequence, index)
            local reverse = bidirectional and reverseByIndex[index] or nil
            if reverse and current ~= reverse then
                Trusted.rawset(sequence, index, reverse)
                current = reverse
                intact = false
            elseif bidirectional and current and reverse == nil then
                Trusted.rawset(sequence, current, index)
                intact = false
            end
            if current == nil then
                if index <= expectedCount then intact = false end
                sawGap = true
            else
                if bidirectional and Trusted.type(current) ~= 'function' then intact = false end
                if sawGap then intact = false end
                highest = index
            end
        end
        if highest ~= expectedCount then intact = false end
        return highest, intact
    end)

    local function compactRetiredRecords()
        local retained = {}
        local intact = true
        for recordIndex = 1, count do
            local capsule = Trusted.rawget(records, recordIndex)
            local record, recordIntact = readRecordCapsule(capsule)
            if recordIntact ~= true or record == nil then
                -- Preserve an unreadable capsule so compaction can never turn corruption into a
                -- clean deletion. The caller reports the damaged ledger and the watchdog fails
                -- closed on that same record.
                retained[#retained + 1] = capsule
                intact = false
            else
                local retired = false
                for retirementIndex = 1, retirementCount do
                    local registration, retirementIntact = readRetirementCapsule(
                        Trusted.rawget(retirements, retirementIndex)
                    )
                    if retirementIntact ~= true then
                        intact = false
                    elseif registration == record.registration then
                        retired = true
                        break
                    end
                end
                if not retired then retained[#retained + 1] = capsule end
            end
        end

        for key in Trusted.next, records do
            if key ~= recordSeal then Trusted.rawset(records, key, nil) end
        end
        for index = 1, #retained do
            local capsule = retained[index]
            Trusted.rawset(records, index, capsule)
            Trusted.rawset(records, capsule, index)
        end
        for key in Trusted.next, retirements do
            if key ~= retirementSeal then Trusted.rawset(retirements, key, nil) end
        end
        count = #retained
        retirementCount = 0
        return intact
    end

    return function(operation, value)
        -- Every watchdog/registration/retirement pass starts with `count`, and none of those
        -- synchronous passes yields. Reuse that validation for the per-record reads instead of
        -- rescanning both 512-slot journals twice for every protected callback.
        if operation == 'record' then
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
        local recordsIntact, retirementsIntact
        count, recordsIntact = validateSequence(records, recordSeal, count, true)
        retirementCount, retirementsIntact = validateSequence(
            retirements,
            retirementSeal,
            retirementCount,
            true
        )
        local intact = recordsIntact and retirementsIntact
        if operation == 'count' then return count, intact end
        if operation == 'append' then
            -- Dynamic secure-transport lanes are the only legitimately retired handlers. Compact
            -- them before the fixed journal ceiling so a clean long-lived client cannot exhaust
            -- the ledger after repeated authenticated session rotations.
            if count >= 96 and retirementCount > 0 then
                intact = compactRetiredRecords() and intact
            end
            if count >= 512 then return nil, intact end
            count = count + 1
            local capsule = createRecordCapsule(value)
            records[count] = capsule
            records[capsule] = count
            return count, intact
        end
        if operation == 'retire' then
            local eligible = false
            for recordIndex = 1, count do
                local record, recordIntact = readRecordCapsule(
                    Trusted.rawget(records, recordIndex)
                )
                if recordIntact ~= true then
                    intact = false
                elseif record and record.registration == value then
                    eligible = record.retirable == true
                    break
                end
            end
            -- The check belongs inside the ledger, not only in the convenience wrapper. Otherwise
            -- a caller that reached this closure could invoke `retire` directly and bypass the
            -- wrapper's dynamic-lane restriction.
            if not eligible then return false, intact end
            for index = 1, retirementCount do
                local registration, retirementIntact = readRetirementCapsule(
                    Trusted.rawget(retirements, index)
                )
                if retirementIntact ~= true then intact = false end
                if registration == value then return false, intact end
            end
            if retirementCount >= 512 then return false, false end
            retirementCount = retirementCount + 1
            local capsule = createRetirementCapsule(value)
            retirements[retirementCount] = capsule
            retirements[capsule] = retirementCount
            return true, intact
        end
        return nil, false
    end
end)()
Trusted.rawset(privateInternalApis, 'ProtectedHandlerLedger', protectedHandlerLedger)
Trusted.rawset(trustedDebugReferenceBaseline, 'protectedHandlerLedger', protectedHandlerLedger)
Trusted.rawset(nativeSnapshot, '__wailsProtectedHandlerLedger', protectedHandlerLedger)
privateInternalApis.protectedHandlerMirror = {}
privateInternalApis.protectedHandlerCount = 0
privateInternalApis.pendingNetEvents = {}
trustedDebugReferenceBaseline.schedulerEventHandlers = privateInternalApis.schedulerEventHandlers
trustedDebugReferenceBaseline.protectedHandlerMirror = privateInternalApis.protectedHandlerMirror
Trusted.protectedNetEventHandlers = privateInternalApis.protectedHandlerMirror
nativeSnapshot.__wailsProtectedNetEventHandlers = privateInternalApis.protectedHandlerMirror
local internalRegisterNetEvent = function(eventName)
    local schedulerHandlers = privateInternalApis.schedulerEventHandlers
    local pendingNetEvents = privateInternalApis.pendingNetEvents
    if Trusted.type(eventName) ~= 'string' or eventName == ''
        or Trusted.type(schedulerHandlers) ~= 'table'
        or Trusted.type(pendingNetEvents) ~= 'table'
    then
        reportTamper('wails-private-state-leak', 'event-registry-invalid-name')
        return false
    end
    if Trusted.schedulerEventHandlers ~= schedulerHandlers then
        Trusted.schedulerEventHandlers = schedulerHandlers
        reportTamper('wails-private-state-leak', 'event-registry-identity')
    end
    local existing = Trusted.rawget(schedulerHandlers, eventName)
    if existing ~= nil then
        local existingHandlers = Trusted.type(existing) == 'table'
            and Trusted.rawget(existing, 'handlers') or nil
        local foreignHandler = Trusted.type(existingHandlers) ~= 'table'
        if Trusted.type(existingHandlers) == 'table' then
            for key in Trusted.next, existingHandlers do
                Trusted.rawset(existingHandlers, key, nil)
                foreignHandler = true
            end
        end
        if foreignHandler then
            Trusted.rawset(schedulerHandlers, eventName, nil)
            reportTamper('wails-private-state-leak', 'event-registry-preexisting:' .. eventName)
        end
    end

    local registerOk, registerResult = Trusted.pcall(privateInternalApis.RegisterNetEvent, eventName)
    if not registerOk then
        reportScriptError('register-net-event:' .. eventName, registerResult)
        return false
    end
    local registeredEntry = Trusted.rawget(schedulerHandlers, eventName)
    local registeredHandlers = Trusted.type(registeredEntry) == 'table'
        and Trusted.rawget(registeredEntry, 'handlers') or nil
    if Trusted.type(registeredEntry) ~= 'table'
        or Trusted.rawget(registeredEntry, 'safeForNet') ~= true
        or registeredHandlers ~= nil and Trusted.type(registeredHandlers) ~= 'table'
    then
        reportTamper('wails-private-state-leak', 'event-registry-register:' .. eventName)
        return false
    end
    Trusted.rawset(pendingNetEvents, eventName, true)
    return registerResult
end
local internalAddEventHandler = function(eventName, callback, retirable, allowLocalNetworkEvent)
    local pendingNetEvents = privateInternalApis.pendingNetEvents
    local networked = Trusted.type(pendingNetEvents) == 'table'
        and Trusted.rawget(pendingNetEvents, eventName) == true
    -- A deliberately local-triggerable network event is admitted only for the replicated
    -- honeypot lane below.  Its first registration still has to pass internalRegisterNetEvent;
    -- the explicit flag merely lets the two additional sealed callbacks share that already
    -- registered scheduler lane without calling RegisterNetEvent again (which clears its
    -- existing Cfx handlers).
    if allowLocalNetworkEvent == true then networked = true end
    if networked then Trusted.rawset(pendingNetEvents, eventName, nil) end
    -- Keep three independent callback cells. The scheduler/mirror/ledger all intentionally share
    -- the wrapper identity, so checking identity alone cannot notice debug.setupvalue replacing its
    -- live callback. A single changed cell is repaired by majority before attacker code can run;
    -- loss of a majority fails closed and becomes authenticated hard-tamper evidence.
    local callbackA = callback
    local callbackB = callback
    local callbackC = callback
    local networkedA, networkedB, networkedC = networked, networked, networked
    local localNetworkA, localNetworkB, localNetworkC = allowLocalNetworkEvent == true,
        allowLocalNetworkEvent == true, allowLocalNetworkEvent == true
    local invokingResourceA = protectedDynamicFunctions.GetInvokingResource
    local invokingResourceB = protectedDynamicFunctions.GetInvokingResource
    local invokingResourceC = protectedDynamicFunctions.GetInvokingResource
    local invokingResourceD = protectedDynamicFunctions.GetInvokingResource
    local invokingResourceE = protectedDynamicFunctions.GetInvokingResource
    -- VM(NONE), for the reason AGENTS.md trap 3 spells out: the canonical-record audit
    -- reads this closure's own upvalues by name (callbackA/B/C, see the event-callback-shape
    -- check) and Luraph's virtualization replaces them with its interpreter's cells. The audit then
    -- counts zero of three and reports authenticated tamper - a false ban for every joiner on an
    -- obfuscated build, while an unobfuscated one passes. Keeping this one wrapper as real compiled
    -- bytecode is the same trade already made for debugProbe and chunkEnvironmentGuard.
    local wrappedCallback = LPH_NO_VIRTUALIZE(function(...)
        local trustedCallback = nil
        if callbackA == callbackB or callbackA == callbackC then
            trustedCallback = callbackA
        elseif callbackB == callbackC then
            trustedCallback = callbackB
        end
        if Trusted.type(trustedCallback) ~= 'function' then
            reportTamper('wails-private-state-leak', 'event-callback-majority:'
                .. Trusted.tostring(eventName))
            return
        end
        if callbackA ~= trustedCallback or callbackB ~= trustedCallback or callbackC ~= trustedCallback then
            callbackA = trustedCallback
            callbackB = trustedCallback
            callbackC = trustedCallback
            reportTamper('wails-private-state-leak', 'event-callback-upvalue:'
                .. Trusted.tostring(eventName))
        end
        local trustedNetworked = nil
        if networkedA == networkedB or networkedA == networkedC then
            trustedNetworked = networkedA
        elseif networkedB == networkedC then
            trustedNetworked = networkedB
        end
        if Trusted.type(trustedNetworked) ~= 'boolean' then
            reportTamper('wails-private-state-leak', 'event-networked-majority:'
                .. Trusted.tostring(eventName))
            return
        end
        if networkedA ~= trustedNetworked or networkedB ~= trustedNetworked
            or networkedC ~= trustedNetworked
        then
            networkedA, networkedB, networkedC = trustedNetworked, trustedNetworked, trustedNetworked
            reportTamper('wails-private-state-leak', 'event-networked-upvalue:'
                .. Trusted.tostring(eventName))
        end
        local trustedLocalNetwork = nil
        if localNetworkA == localNetworkB or localNetworkA == localNetworkC then
            trustedLocalNetwork = localNetworkA
        elseif localNetworkB == localNetworkC then
            trustedLocalNetwork = localNetworkB
        end
        if Trusted.type(trustedLocalNetwork) ~= 'boolean' then
            reportTamper('wails-private-state-leak', 'event-local-network-majority:'
                .. Trusted.tostring(eventName))
            return
        end
        if localNetworkA ~= trustedLocalNetwork or localNetworkB ~= trustedLocalNetwork
            or localNetworkC ~= trustedLocalNetwork
        then
            localNetworkA, localNetworkB, localNetworkC = trustedLocalNetwork,
                trustedLocalNetwork, trustedLocalNetwork
            reportTamper('wails-private-state-leak', 'event-local-network-upvalue:'
                .. Trusted.tostring(eventName))
        end
        if trustedLocalNetwork and not trustedNetworked then
            reportTamper('wails-private-state-leak', 'event-local-network-shape:'
                .. Trusted.tostring(eventName))
            return
        end
        if trustedNetworked and not trustedLocalNetwork then
            -- Enforce server provenance at the sealed scheduler boundary as well as inside each
            -- callback. Replacing the shared isAuthoritativeServerEvent local can no longer turn a
            -- local TriggerEvent into a valid ACK/init/config transition.
            if Trusted.rawget(globalEnvironment, 'source') ~= 65535 then
                if reportTamper then reportTamper('server-event-source', eventName) end
                return
            end
            local invokingResource, balance = invokingResourceA, 1
            if invokingResourceB == invokingResource then balance = balance + 1 else balance = balance - 1 end
            if balance == 0 then invokingResource, balance = invokingResourceB, 1 end
            if invokingResourceC == invokingResource then balance = balance + 1 else balance = balance - 1 end
            if balance == 0 then invokingResource, balance = invokingResourceC, 1 end
            if invokingResourceD == invokingResource then balance = balance + 1 else balance = balance - 1 end
            if balance == 0 then invokingResource, balance = invokingResourceD, 1 end
            if invokingResourceE == invokingResource then balance = balance + 1 else balance = balance - 1 end
            local invokerVotes = (invokingResourceA == invokingResource and 1 or 0)
                + (invokingResourceB == invokingResource and 1 or 0)
                + (invokingResourceC == invokingResource and 1 or 0)
                + (invokingResourceD == invokingResource and 1 or 0)
                + (invokingResourceE == invokingResource and 1 or 0)
            if invokerVotes < 3 or Trusted.type(invokingResource) ~= 'function' then
                reportTamper('wails-private-state-leak', 'event-invoker-majority:'
                    .. Trusted.tostring(eventName))
                return
            end
            if invokingResourceA ~= invokingResource or invokingResourceB ~= invokingResource
                or invokingResourceC ~= invokingResource or invokingResourceD ~= invokingResource
                or invokingResourceE ~= invokingResource
            then
                invokingResourceA, invokingResourceB, invokingResourceC,
                    invokingResourceD, invokingResourceE = invokingResource,
                    invokingResource, invokingResource, invokingResource, invokingResource
                reportTamper('wails-private-state-leak', 'event-invoker-upvalue:'
                    .. Trusted.tostring(eventName))
            end
            local invokingOk, invokingValue = Trusted.pcall(invokingResource)
            if not invokingOk or invokingValue ~= nil and invokingValue ~= false then
                if reportTamper then reportTamper('server-event-invoker', eventName) end
                return
            end
        end
        -- Event and NUI callbacks do not pass through waitForGameplayDetection before using legacy
        -- helpers. Apply the same three-mirror authority fence at the scheduler boundary, while the
        -- callback is still under Wails' sealed wrapper and before attacker-controlled state can be
        -- sampled. A missing fence is valid only during the synchronous bootstrap that installs it.
        local fenceA = Trusted.rawget(privateInternalApis, 'LegacyDetectionAuthorityFence')
        local fenceB = Trusted.rawget(trustedDebugReferenceBaseline, 'legacyDetectionAuthorityFence')
        local fenceC = Trusted.rawget(nativeSnapshot, '__wailsLegacyDetectionAuthorityFence')
        if fenceA ~= nil or fenceB ~= nil or fenceC ~= nil then
            local authorityFence = nil
            if fenceA == fenceB or fenceA == fenceC then
                authorityFence = fenceA
            elseif fenceB == fenceC then
                authorityFence = fenceB
            end
            if Trusted.type(authorityFence) ~= 'function' then
                reportTamper('wails-private-state-leak', 'event-authority-fence-majority:'
                    .. Trusted.tostring(eventName))
                return
            end
            if fenceA ~= authorityFence or fenceB ~= authorityFence or fenceC ~= authorityFence then
                Trusted.rawset(privateInternalApis, 'LegacyDetectionAuthorityFence', authorityFence)
                Trusted.rawset(
                    trustedDebugReferenceBaseline,
                    'legacyDetectionAuthorityFence',
                    authorityFence
                )
                Trusted.rawset(nativeSnapshot, '__wailsLegacyDetectionAuthorityFence', authorityFence)
                reportTamper('wails-private-state-leak', 'event-authority-fence-mirror:'
                    .. Trusted.tostring(eventName))
            end
            local fenceOk, fenceResult = Trusted.pcall(
                authorityFence,
                'event:' .. Trusted.tostring(eventName)
            )
            if not fenceOk or fenceResult ~= true then
                reportScriptError('event-authority-fence:' .. Trusted.tostring(eventName), fenceResult)
                return
            end
        end
        -- Cfx runs event/NUI callbacks in scheduler-owned coroutines, not through our private
        -- CreateThread wrapper. Lease that already-private callback coroutine only for the exact
        -- registered callback duration; otherwise legitimate Wails handlers calling a protected
        -- native are indistinguishable from unisolated executor threads.
        local runningThread = Trusted.coroutine.running and Trusted.coroutine.running() or nil
        local previousLease = runningThread and Trusted.WailsCoroutines[runningThread] or nil
        if runningThread then Trusted.WailsCoroutines[runningThread] = true end
        local results = Trusted.table.pack(Trusted.pcall(trustedCallback, ...))
        if runningThread and previousLease ~= true then Trusted.WailsCoroutines[runningThread] = nil end
        if results[1] ~= true then
            reportScriptError('event:' .. Trusted.tostring(eventName), results[2])
            return
        end
        return Trusted.table.unpack(results, 2, results.n)
    end)
    local registrationOk, registration = Trusted.pcall(
        privateInternalApis.AddEventHandler,
        eventName,
        wrappedCallback
    )
    if not registrationOk then
        reportScriptError('add-event-handler:' .. Trusted.tostring(eventName), registration)
        return nil
    end
    Trusted.pcall(privateInternalApis.RegisterResourceAsEventHandler, eventName)

    local schedulerHandlers = privateInternalApis.schedulerEventHandlers
    local entry = Trusted.type(schedulerHandlers) == 'table'
        and Trusted.rawget(schedulerHandlers, eventName) or nil
    local handlers = Trusted.type(entry) == 'table' and Trusted.rawget(entry, 'handlers') or nil
    local key = Trusted.type(registration) == 'table' and Trusted.rawget(registration, 'key') or nil
    local registeredName = Trusted.type(registration) == 'table'
        and Trusted.rawget(registration, 'name') or nil
    local exactHandler = Trusted.type(eventName) == 'string' and eventName ~= ''
        and Trusted.type(key) == 'number' and key == Trusted.math.floor(key)
        and key >= 0 and registeredName == eventName
        and Trusted.type(handlers) == 'table'
        and Trusted.rawget(handlers, key) == wrappedCallback
        and (not networked or Trusted.rawget(entry, 'safeForNet') == true)
    if not exactHandler then
        reportTamper('wails-private-state-leak', 'event-registry-handler:'
            .. Trusted.tostring(eventName))
        return registration
    end

    -- Bind the three callbackA/B/C cells by position, once, while this closure is still exactly
    -- what this chunk just built. `callback` is a per-registration closure, so no other upvalue of
    -- wrappedCallback can hold it: identity alone locates the cells without ever reading a name.
    -- A build whose obfuscator folds or lifts them yields fewer than three and is logged as build
    -- drift, NOT latched as a finding - a Cfx/Luraph contract change must never ban a whole server,
    -- and wrappedCallback's own call-time majority vote still repairs and reports a swapped cell.
    local callbackCells = {}
    for upvalueIndex = 1, 64 do
        local readOk, upvalueName, upvalueValue = Trusted.pcall(
            trustedDebugReferenceBaseline.getupvalue,
            wrappedCallback,
            upvalueIndex
        )
        if not readOk or upvalueName == nil then break end
        if upvalueValue == callback then
            callbackCells[#callbackCells + 1] = upvalueIndex
        end
    end
    if #callbackCells ~= 3 then
        Trusted.devLog(Trusted.string.format(
            'event-callback cell binding for %s: %s of 3 - callback-cell auditing degraded for this build',
            Trusted.tostring(eventName),
            Trusted.tostring(#callbackCells)
        ))
    end

    local record = {
        eventName = eventName,
        entry = entry,
        handlers = handlers,
        key = key,
        callback = wrappedCallback,
        innerCallback = callback,
        callbackCells = callbackCells,
        registration = registration,
        networked = networked,
        hadSafeForNet = Trusted.rawget(entry, 'safeForNet') ~= nil,
        safeForNet = Trusted.rawget(entry, 'safeForNet'),
        retirable = retirable == true,
    }
    local ledgerA = Trusted.rawget(privateInternalApis, 'ProtectedHandlerLedger')
    local ledgerB = Trusted.rawget(trustedDebugReferenceBaseline, 'protectedHandlerLedger')
    local ledgerC = Trusted.rawget(nativeSnapshot, '__wailsProtectedHandlerLedger')
    local handlerLedger = ledgerA == ledgerB and ledgerA
        or ledgerA == ledgerC and ledgerA
        or ledgerB == ledgerC and ledgerB or nil
    if Trusted.type(handlerLedger) ~= 'function' then
        reportTamper('wails-private-state-leak', 'event-register-ledger-authority')
        Trusted.pcall(trustedDebugReferenceBaseline.privateRemoveEventHandler, registration)
        return nil
    end
    if protectedHandlerLedger ~= handlerLedger or ledgerA ~= handlerLedger
        or ledgerB ~= handlerLedger or ledgerC ~= handlerLedger
    then
        protectedHandlerLedger = handlerLedger
        Trusted.rawset(privateInternalApis, 'ProtectedHandlerLedger', handlerLedger)
        Trusted.rawset(trustedDebugReferenceBaseline, 'protectedHandlerLedger', handlerLedger)
        Trusted.rawset(nativeSnapshot, '__wailsProtectedHandlerLedger', handlerLedger)
        reportTamper('wails-private-state-leak', 'event-register-ledger-reference')
    end
    local protectedCount, ledgerIntact = handlerLedger('count')
    if ledgerIntact ~= true then
        reportTamper('wails-private-state-leak', 'event-canonical-register-ledger')
    end
    if Trusted.type(protectedCount) ~= 'number'
        or protectedCount ~= Trusted.math.floor(protectedCount)
        or protectedCount < 0 or protectedCount >= 512
    then
        reportTamper('wails-private-state-leak', 'event-canonical-count-root')
        Trusted.pcall(trustedDebugReferenceBaseline.privateRemoveEventHandler, registration)
        return nil
    end
    local appendIntact
    protectedCount, appendIntact = handlerLedger('append', record)
    if appendIntact ~= true then
        reportTamper('wails-private-state-leak', 'event-canonical-append-ledger')
    end
    if Trusted.type(protectedCount) ~= 'number' then
        reportTamper('wails-private-state-leak', 'event-canonical-append')
        Trusted.pcall(trustedDebugReferenceBaseline.privateRemoveEventHandler, registration)
        return nil
    end
    Trusted.rawset(privateInternalApis, 'protectedHandlerCount', protectedCount)
    local mirrorRecords = privateInternalApis.protectedHandlerMirror[eventName]
    if Trusted.type(mirrorRecords) ~= 'table' then
        mirrorRecords = {}
        privateInternalApis.protectedHandlerMirror[eventName] = mirrorRecords
    end
    mirrorRecords[key] = wrappedCallback

    -- Close the pre-watchdog window as well. Multiple Wails callbacks on one local event are kept
    -- through their canonical records; anything else inside this resource-local scheduler entry
    -- was not registered by this fused chunk.
    local allowedHandlers = {}
    for recordIndex = 1, protectedCount do
        local candidate, candidateIntact = handlerLedger('record', recordIndex)
        local candidateActive, candidateRetirementIntact
        if candidate then
            candidateActive, candidateRetirementIntact = handlerLedger(
                'active',
                candidate.registration
            )
        end
        if candidateIntact ~= true or candidateRetirementIntact ~= true then
            reportTamper('wails-private-state-leak', 'event-canonical-register-scan')
        end
        if candidate and candidateActive == true
            and candidate.eventName == eventName
        then
            allowedHandlers[candidate.key] = candidate.callback
        end
    end
    for handlerKey, handler in Trusted.next, handlers do
        if allowedHandlers[handlerKey] ~= handler then
            Trusted.rawset(handlers, handlerKey, nil)
            reportTamper('wails-private-state-leak', 'event-handler-preexisting:' .. eventName)
        end
    end
    return registration
end
privateInternalApis.RetireProtectedEventHandler = function(registration)
    local ledgerA = Trusted.rawget(privateInternalApis, 'ProtectedHandlerLedger')
    local ledgerB = Trusted.rawget(trustedDebugReferenceBaseline, 'protectedHandlerLedger')
    local ledgerC = Trusted.rawget(nativeSnapshot, '__wailsProtectedHandlerLedger')
    local handlerLedger = ledgerA == ledgerB and ledgerA
        or ledgerA == ledgerC and ledgerA
        or ledgerB == ledgerC and ledgerB or nil
    if Trusted.type(handlerLedger) ~= 'function' then
        reportTamper('wails-private-state-leak', 'event-retire-ledger-authority')
        return false
    end
    if protectedHandlerLedger ~= handlerLedger or ledgerA ~= handlerLedger
        or ledgerB ~= handlerLedger or ledgerC ~= handlerLedger
    then
        protectedHandlerLedger = handlerLedger
        Trusted.rawset(privateInternalApis, 'ProtectedHandlerLedger', handlerLedger)
        Trusted.rawset(trustedDebugReferenceBaseline, 'protectedHandlerLedger', handlerLedger)
        Trusted.rawset(nativeSnapshot, '__wailsProtectedHandlerLedger', handlerLedger)
        reportTamper('wails-private-state-leak', 'event-retire-ledger-reference')
    end
    local protectedCount, ledgerIntact = handlerLedger('count')
    if ledgerIntact ~= true then
        reportTamper('wails-private-state-leak', 'event-canonical-retire-ledger')
    end
    if Trusted.type(protectedCount) ~= 'number'
        or protectedCount ~= Trusted.math.floor(protectedCount)
        or protectedCount < 0 or protectedCount > 512
    then
        reportTamper('wails-private-state-leak', 'event-canonical-retire-count')
        return false
    end
    for recordIndex = 1, protectedCount do
        local record, recordIntact = handlerLedger('record', recordIndex)
        local recordActive, retirementIntact
        if record then
            recordActive, retirementIntact = handlerLedger(
                'active',
                record.registration
            )
        end
        if recordIntact ~= true or retirementIntact ~= true then
            reportTamper('wails-private-state-leak', 'event-canonical-retire-scan')
        end
        if record and recordActive == true and record.retirable == true
            and record.registration == registration
        then
            local retired, retireIntact = handlerLedger('retire', registration)
            if retireIntact ~= true then
                reportTamper('wails-private-state-leak', 'event-canonical-retire-journal')
            end
            if retired ~= true then return false end
            local mirrorRecords = privateInternalApis.protectedHandlerMirror[record.eventName]
            if Trusted.type(mirrorRecords) == 'table' then
                Trusted.rawset(mirrorRecords, record.key, nil)
                if Trusted.next(mirrorRecords) == nil then
                    Trusted.rawset(privateInternalApis.protectedHandlerMirror, record.eventName, nil)
                end
            end
            return true
        end
    end
    return false
end
trustedDebugReferenceBaseline.retireProtectedEventHandler =
    privateInternalApis.RetireProtectedEventHandler
local internalRegisterNUICallback = function(callbackType, callback)
    privateInternalApis.RegisterNuiCallbackType(callbackType)
    return internalAddEventHandler('__cfx_nui:' .. callbackType, function(body, resultCallback)
        local callbackOk, callbackError = Trusted.pcall(callback, body, resultCallback)
        if not callbackOk then reportScriptError('nui:' .. callbackType, callbackError) end
    end)
end

-- Complete the staged native-exec cache registration only after the canonical event ledger is
-- available. Both callbacks are now indistinguishable from every other Wails-owned sealed local
-- handler and therefore cannot trip event-handler-preexisting during a clean client bootstrap.
;(function(callbackA, callbackB, callbackC)
    local callback = callbackA == callbackB and callbackA
        or callbackA == callbackC and callbackA
        or callbackB == callbackC and callbackB or nil
    if Trusted.type(callback) ~= 'function' then
        reportTamper('wails-private-state-leak', 'native-exec-cache-handler-majority')
        return
    end
    if callbackA ~= callback or callbackB ~= callback or callbackC ~= callback then
        reportTamper('wails-private-state-leak', 'native-exec-cache-handler-reference')
    end
    local startRegistration = internalAddEventHandler('onClientResourceStart', callback)
    local stopRegistration = internalAddEventHandler('onClientResourceStop', callback)
    if startRegistration == nil or stopRegistration == nil then
        reportTamper('wails-private-state-leak', 'native-exec-cache-handler-registration')
    end
    Trusted.rawset(privateInternalApis, 'NativeExecResourceCacheHandler', nil)
    Trusted.rawset(trustedDebugReferenceBaseline, 'nativeExecResourceCacheHandler', nil)
    Trusted.rawset(nativeSnapshot, '__wailsNativeExecResourceCacheHandler', nil)
end)(
    Trusted.rawget(privateInternalApis, 'NativeExecResourceCacheHandler'),
    Trusted.rawget(trustedDebugReferenceBaseline, 'nativeExecResourceCacheHandler'),
    Trusted.rawget(nativeSnapshot, '__wailsNativeExecResourceCacheHandler')
);
local internalSendNUIMessage = (function(rawSendNuiMessage)
    return function(message)
        local encodeOk, encoded = Trusted.pcall(Trusted.json.encode, message)
        if not encodeOk or Trusted.type(encoded) ~= 'string' then
            reportScriptError('nui-send', 'json-encode-failed')
            return false
        end
        local sendOk = Trusted.pcall(rawSendNuiMessage, encoded)
        if not sendOk then
            reportScriptError('nui-send', 'raw-send-failed')
            return false
        end
        return true
    end
end)(privateInternalApis.SendNuiMessage)

isAuthoritativeServerEvent = function(eventName)
    if Trusted.rawget(globalEnvironment, 'source') ~= 65535 then
        if reportTamper then reportTamper('server-event-source', eventName) end
        return false
    end

    local getInvokingResource = protectedDynamicFunctions.GetInvokingResource
    if Trusted.type(getInvokingResource) ~= 'function' then
        if reportTamper then reportTamper('server-event-invoker', 'missing:' .. Trusted.tostring(eventName)) end
        return false
    end
    local invokingOk, invokingResource = Trusted.pcall(getInvokingResource)
    if not invokingOk then
        if reportTamper then reportTamper('server-event-invoker', 'error:' .. Trusted.tostring(eventName)) end
        return false
    end
    if invokingResource ~= nil and invokingResource ~= false then
        if reportTamper then
            reportTamper('server-event-invoker', Trusted.tostring(eventName) .. ':' .. Trusted.tostring(invokingResource))
        end
        return false
    end

    return true
end
