
-- ----------------------------------------------------------------------------
-- Native invariant engine (telemetry-only until its legitimate-state matrix passes live).
--
-- Each rotating rule captures every value it compares in one entity/policy generation. The
-- declarative evaluator deliberately supports more rule kinds than are currently armed so future
-- additions do not grow one-off strike machines. Call-stack/native identity failures stay in the
-- always-on anti-tamper path above; gameplay contradictions remain behind their own detection
-- switch. No rule below bans, kicks or grants a bypass.
-- ----------------------------------------------------------------------------
Trusted.pcall(function()
    local catalog = {}
    local function catalogNative(name, argumentForm, resultType, hash, stability, cost, serverSource)
        local previous = catalog[name] or {}
        catalog[name] = {
            argumentForm = argumentForm,
            resultType = resultType,
            clientHash = hash or false,
            stability = stability,
            cost = cost,
            serverSource = serverSource or 'none',
            protectedReference = previous.protectedReference == true,
            rawCrossCheck = previous.rawCrossCheck == true,
            nativeWatch = previous.nativeWatch == true,
            invariant = previous.invariant == true,
        }
    end
    -- Consolidate every protected getter/predicate reference, even where a raw hash or server
    -- equivalent has not been verified yet. Unknown metadata is explicit, never guessed.
    for _, name in Trusted.ipairs(PROTECTED_DYNAMIC_FUNCTION_NAMES) do
        if Trusted.type(name) == 'string'
            and (name:match('^Get') or name:match('^Is') or name:match('^Has')
                or name:match('^Does') or name:match('^Can') or name:match('^NetworkGet')
                or name == 'PlayerPedId' or name == 'PlayerId')
        then
            catalogNative(name, 'unverified', 'unverified', false, 'telemetry-only', 'unmeasured', 'none')
            catalog[name].protectedReference = true
        end
    end
    for _, target in Trusted.ipairs(nativeCrossCheckConfig.targets) do
        local serverSource = 'none'
        if target.name == 'GetEntityCoords' or target.name == 'GetEntityHealth'
            or target.name == 'GetEntityModel'
        then
            serverSource = target.name
        end
        catalogNative(
            target.name,
            target.secondArgument ~= nil and '(entity,value)' or '(entity)',
            target.result,
            target.hash,
            'stable',
            'measured-low',
            serverSource
        )
        catalog[target.name].rawCrossCheck = true
        catalog[target.name].protectedReference = true
    end
    for _, entry in Trusted.ipairs(NATIVE_WATCH_LIST) do
        if not catalog[entry.name] then
            catalogNative(entry.name, 'watch-context', 'boolean-or-scalar', false,
                'telemetry-only', 'low', 'none')
        end
        catalog[entry.name].nativeWatch = true
        catalog[entry.name].protectedReference = true
    end
    catalogNative('PlayerPedId', '()', 'entity', false, 'stable', 'low', 'GetPlayerPed')
    catalogNative('PlayerId', '()', 'player', false, 'stable', 'low', 'source')
    catalogNative('GetEntityModel', '(entity)', 'hash', 0x9F47B058362C84B5, 'stable', 'low', 'GetEntityModel')
    catalogNative('GetVehiclePedIsIn', '(ped,false)', 'entity', false, 'transitional', 'low', 'GetVehiclePedIsIn')
    catalogNative('DoesEntityExist', '(entity)', 'boolean', 0x7239B21A38F536BA, 'stable', 'low', 'DoesEntityExist')
    catalogNative('IsPedInAnyVehicle', '(ped,false)', 'boolean', 0x997ABD671D25CA0B, 'transitional', 'low', 'GetVehiclePedIsIn')
    catalogNative('IsPedOnFoot', '(ped)', 'boolean', false, 'transitional', 'low', 'none')
    catalogNative('IsPedSwimming', '(ped)', 'boolean', false, 'transitional', 'low', 'none')
    catalogNative('IsPedSwimmingUnderWater', '(ped)', 'boolean', false, 'transitional', 'low', 'none')
    catalogNative('IsEntityInWater', '(entity)', 'boolean', false, 'transitional', 'low', 'none')
    catalogNative('GetEntitySpeed', '(entity)', 'float', 0xD5037BA82E12416F, 'stable', 'low', 'velocity')
    catalogNative('GetEntityVelocity', '(entity)', 'vector3', 0x4805D2B1D8CF94A9, 'stable', 'low', 'velocity')
    catalogNative('GetEntityCoords', '(entity,false)', 'vector3', 0x3FEF770D40960D5A, 'stable', 'low', 'GetEntityCoords')
    catalogNative('GetEntityHealth', '(entity)', 'integer', 0xEEF059FAD016D209, 'stable', 'low', 'GetEntityHealth')
    catalogNative('IsPedDeadOrDying', '(ped,true)', 'boolean', false, 'transitional', 'low', 'GetEntityHealth')
    catalogNative('IsPedFatallyInjured', '(ped)', 'boolean', false, 'transitional', 'low', 'GetEntityHealth')
    catalogNative('IsEntityDead', '(entity)', 'boolean', false, 'transitional', 'low', 'GetEntityHealth')
    catalogNative('IsPedClimbing', '(ped)', 'boolean', false, 'transitional', 'low', 'none')
    catalogNative('IsPlayerClimbing', '(player)', 'boolean', false, 'transitional', 'low', 'none')
    catalogNative('IsPedArmed', '(ped,7)', 'boolean', false, 'transitional', 'low', 'none')
    catalogNative('GetSelectedPedWeapon', '(ped)', 'hash', false, 'transitional', 'low', 'GetSelectedPedWeapon')
    for _, name in Trusted.ipairs({
        'PlayerPedId', 'PlayerId', 'GetEntityModel', 'GetVehiclePedIsIn', 'DoesEntityExist',
        'IsPedInAnyVehicle', 'IsPedOnFoot', 'IsPedSwimming', 'IsPedSwimmingUnderWater',
        'IsEntityInWater', 'GetEntitySpeed', 'GetEntityVelocity', 'GetEntityCoords',
        'GetEntityHealth', 'IsPedDeadOrDying', 'IsPedFatallyInjured', 'IsEntityDead',
        'IsPedClimbing', 'IsPlayerClimbing', 'IsPedArmed', 'GetSelectedPedWeapon',
    }) do
        catalog[name].invariant = true
        catalog[name].protectedReference = true
    end
    Trusted.NativeInvariantCatalog = catalog

    local function pinned(name, ...)
        local entry = catalog[name]
        local fn = entry and protectedDynamicFunctions[name] or nil
        if Trusted.type(fn) ~= 'function' then return nil end
        local ok, value = Trusted.pcall(fn, ...)
        if not ok then return nil end
        return value
    end

    local function finiteNumber(value)
        return Trusted.type(value) == 'number' and value == value
            and value ~= Trusted.math.huge and value ~= -Trusted.math.huge
    end

    local function vectorMagnitude(value)
        if Trusted.type(value) ~= 'vector3' and Trusted.type(value) ~= 'table' then return nil end
        local x, y, z = value.x, value.y, value.z
        if not finiteNumber(x) or not finiteNumber(y) or not finiteNumber(z) then return nil end
        return Trusted.math.sqrt(x * x + y * y + z * z)
    end

    local function coordinateDistance(current, previous)
        if vectorMagnitude(current) == nil or vectorMagnitude(previous) == nil then return nil end
        -- Numeric components work for both CitizenFX vectors and plain Lua tables. Never invoke a
        -- potentially absent/forged vector subtraction metamethod inside this long-running worker.
        local dx = current.x - previous.x
        local dy = current.y - previous.y
        local dz = current.z - previous.z
        return Trusted.math.sqrt(dx * dx + dy * dy + dz * dz)
    end

    local function compactValue(value)
        local valueType = Trusted.type(value)
        if valueType == 'boolean' or valueType == 'number' or valueType == 'string' then
            return Trusted.tostring(value):sub(1, 96)
        end
        if valueType == 'vector3' or valueType == 'table' then
            local x, y, z = value.x, value.y, value.z
            if finiteNumber(x) and finiteNumber(y) and finiteNumber(z) then
                return Trusted.string.format('%.3f,%.3f,%.3f', x, y, z)
            end
        end
        return valueType
    end

    local function evaluateRule(rule, values, history)
        if rule.kind == 'equality' then
            local left, right = values[rule.left], values[rule.right]
            if finiteNumber(left) and finiteNumber(right) and rule.epsilon then
                return Trusted.math.abs(left - right) > rule.epsilon
            end
            return left ~= right
        end
        if rule.kind == 'implication' then
            return values[rule.left] == true and values[rule.right] ~= true
        end
        if rule.kind == 'exclusive' then
            return values[rule.left] == true and values[rule.right] == true
        end
        if rule.kind == 'range' then
            local value = values[rule.value]
            return not finiteNumber(value) or value < rule.minimum or value > rule.maximum
        end
        if rule.kind == 'sequence' then
            if Trusted.type(rule.sequence) ~= 'function' then return false end
            return rule.sequence(values, history) == true
        end
        if rule.kind == 'cross-check' then
            local clientValue, serverValue = values[rule.client], values[rule.server]
            if serverValue == nil then return false end
            if finiteNumber(clientValue) and finiteNumber(serverValue) then
                return Trusted.math.abs(clientValue - serverValue) > (rule.epsilon or 0)
            end
            return clientValue ~= serverValue
        end
        return false
    end

    local rules = {
        {
            name = 'vehicle-handle-exists', kind = 'implication', left = 'vehiclePresent', right = 'vehicleExists',
            classification = 'stable', securityClass = 'integrity', confirmations = 3, windowMs = 12000,
            sample = function(ctx)
                local vehicle = pinned('GetVehiclePedIsIn', ctx.ped, false) or 0
                return { vehicle = vehicle, vehiclePresent = vehicle ~= 0,
                    vehicleExists = vehicle == 0 or pinned('DoesEntityExist', vehicle) == true }
            end,
        },
        {
            name = 'vehicle-state-equality', kind = 'equality', left = 'inVehicle', right = 'vehiclePresent',
            classification = 'transitional', securityClass = 'gameplay', detection = 'NoClip',
            confirmations = 3, windowMs = 12000,
            sample = function(ctx)
                local vehicle = pinned('GetVehiclePedIsIn', ctx.ped, false) or 0
                return { vehicle = vehicle, vehiclePresent = vehicle ~= 0,
                    inVehicle = pinned('IsPedInAnyVehicle', ctx.ped, false) == true }
            end,
        },
        {
            name = 'vehicle-onfoot-exclusive', kind = 'exclusive', left = 'inVehicle', right = 'onFoot',
            classification = 'transitional', securityClass = 'gameplay', detection = 'NoClip',
            confirmations = 3, windowMs = 12000,
            sample = function(ctx) return {
                inVehicle = pinned('IsPedInAnyVehicle', ctx.ped, false) == true,
                onFoot = pinned('IsPedOnFoot', ctx.ped) == true,
            } end,
        },
        {
            name = 'underwater-water-implication', kind = 'implication', left = 'underwater', right = 'waterState',
            classification = 'transitional', securityClass = 'gameplay', detection = 'NoClip',
            confirmations = 3, windowMs = 15000,
            sample = function(ctx)
                local swimming = pinned('IsPedSwimming', ctx.ped) == true
                local inWater = pinned('IsEntityInWater', ctx.ped) == true
                return { underwater = pinned('IsPedSwimmingUnderWater', ctx.ped) == true,
                    swimming = swimming, inWater = inWater, waterState = swimming or inWater }
            end,
        },
        {
            name = 'speed-velocity-equality', kind = 'equality', left = 'speed', right = 'velocityMagnitude', epsilon = 2.0,
            classification = 'stable', securityClass = 'gameplay', detection = 'NoClip',
            confirmations = 3, windowMs = 15000,
            sample = function(ctx) return {
                speed = pinned('GetEntitySpeed', ctx.ped),
                velocityMagnitude = vectorMagnitude(pinned('GetEntityVelocity', ctx.ped)),
            } end,
        },
        {
            name = 'coordinate-delta-sequence', kind = 'sequence',
            classification = 'telemetry-only', securityClass = 'gameplay', detection = 'NoClip',
            confirmations = 2, windowMs = 20000,
            sample = function(ctx) return {
                coords = pinned('GetEntityCoords', ctx.ped, false),
                speed = pinned('GetEntitySpeed', ctx.ped),
            } end,
            sequence = function(values, history)
                if not history or not finiteNumber(values.speed) then return false end
                local dt = (values.sampleAt - history.sampleAt) % 4294967296
                if dt < 250 or dt > 30000 then return false end
                local delta = coordinateDistance(values.coords, history.coords)
                if not finiteNumber(delta) then return false end
                values.coordinateDelta = delta
                values.allowedDelta = values.speed * (dt / 1000) + 12.0
                return delta > values.allowedDelta
            end,
        },
        {
            name = 'health-range', kind = 'range', value = 'health', minimum = 0, maximum = 10000,
            classification = 'stable', securityClass = 'integrity', confirmations = 3, windowMs = 15000,
            sample = function(ctx) return { health = pinned('GetEntityHealth', ctx.ped) } end,
        },
        {
            name = 'fatal-death-implication', kind = 'implication', left = 'fatal', right = 'deadState',
            classification = 'transitional', securityClass = 'gameplay', detection = 'AntiInvincible',
            confirmations = 3, windowMs = 15000,
            sample = function(ctx)
                local deadOrDying = pinned('IsPedDeadOrDying', ctx.ped, true) == true
                local entityDead = pinned('IsEntityDead', ctx.ped) == true
                return { fatal = pinned('IsPedFatallyInjured', ctx.ped) == true,
                    deadOrDying = deadOrDying, entityDead = entityDead, deadState = deadOrDying or entityDead }
            end,
        },
        {
            -- Existing NoClip contradiction, kept telemetry-only here. The original V1 rule below
            -- remains untouched and separately regression-tested.
            name = 'ped-player-climbing-implication', kind = 'implication', left = 'pedClimbing', right = 'playerClimbing',
            classification = 'telemetry-only', securityClass = 'gameplay', detection = 'NoClip',
            confirmations = 3, windowMs = 15000,
            sample = function(ctx) return {
                pedClimbing = pinned('IsPedClimbing', ctx.ped) == true,
                playerClimbing = pinned('IsPlayerClimbing', ctx.playerId) == true,
            } end,
        },
        {
            -- IsPedArmed returns a boolean; comparing it with the numeric flag values 2/4 was the
            -- legacy bug. A zero selected hash while the same ped reports armed is useful
            -- anti-bypass telemetry, but not sufficient ban proof and must never mutate weapons.
            name = 'armed-selected-weapon-implication', kind = 'implication',
            left = 'armed', right = 'selectedWeaponPresent',
            classification = 'telemetry-only', securityClass = 'integrity',
            confirmations = 3, windowMs = 8000,
            sample = function(ctx)
                local selectedWeapon = pinned('GetSelectedPedWeapon', ctx.ped)
                return {
                    armed = pinned('IsPedArmed', ctx.ped, 7) == true,
                    selectedWeapon = selectedWeapon,
                    selectedWeaponPresent = finiteNumber(selectedWeapon) and selectedWeapon ~= 0,
                }
            end,
        },
        {
            -- Declares the supported client/server comparison form. The client has no authoritative
            -- server value in this sample, so it can never fire by itself.
            name = 'server-speed-cross-check', kind = 'cross-check', client = 'speed', server = 'serverSpeed', epsilon = 3.0,
            classification = 'telemetry-only', securityClass = 'gameplay', detection = 'NoClip',
            confirmations = 3, windowMs = 15000,
            sample = function(ctx) return { speed = pinned('GetEntitySpeed', ctx.ped), serverSpeed = nil } end,
        },
    }

    local states = {}
    local entityGeneration, connectionGeneration = 0, 0
    local lastPed, lastModel, lastVehicle, lastSession = 0, 0, 0, nil
    local diagnosticCooldownMs = 30000

    threadRuntime.create(function()
        -- Reused across rules and cycles. Every rule used to be handed a freshly built four-field
        -- table, so a cycle allocated one per rule for a value none of them keeps: the sample
        -- functions read ped/playerId/model/vehicle off it and return a separate table, which is
        -- the one the rule state retains as history. The sampling rate is untouched - it cannot be
        -- lowered, see the note below - so the allocation is the only thing there was to remove.
        local ruleContext = { ped = 0, playerId = -1, model = 0, vehicle = 0 }
        while true do
            -- A narrow jitter prevents an executor from reliably restoring a forged native value
            -- between two predictable samples. Rule windows use GetGameTimer(), so this changes
            -- neither their confirmation count nor any gameplay ignore condition.
            -- Two seconds, jittered. The tightest rule in the catalog below needs three
            -- confirmations inside 8000ms; three samples at this cadence span at most 4200ms, so
            -- every configured window is still reachable. Do not raise this further without
            -- re-checking the smallest `windowMs` - the previous round-robin design missed those
            -- windows entirely and the rules could never confirm.
            waitForGameplayDetection('nativeInvariant', Trusted.math.random(1900, 2100))
            local startedAt = readClientTimer()
            local ped = pinned('PlayerPedId') or 0
            local playerId = pinned('PlayerId') or -1
            local model = ped ~= 0 and (pinned('GetEntityModel', ped) or 0) or 0
            local vehicle = ped ~= 0 and (pinned('GetVehiclePedIsIn', ped, false) or 0) or 0
            if sessionToken ~= lastSession then
                connectionGeneration = connectionGeneration + 1
                lastSession = sessionToken
                states = {}
            end
            if ped ~= lastPed or model ~= lastModel or vehicle ~= lastVehicle then
                entityGeneration = entityGeneration + 1
                lastPed, lastModel, lastVehicle = ped, model, vehicle
                states = {}
            end
            -- Sample every enabled rule in the same jittered cycle. The former one-rule round robin
            -- revisited a rule only every 12.1-15.4 seconds; three-confirmation windows of 8-15
            -- seconds could therefore never reach their threshold. These rules are bounded,
            -- read-only telemetry (eleven catalog entries), so a complete pass is both cheap and
            -- makes the configured confirmation windows meaningful.
            ruleContext.ped = ped
            ruleContext.playerId = playerId
            ruleContext.model = model
            ruleContext.vehicle = vehicle
            for ruleIndex = 1, #rules do
                local rule = rules[ruleIndex]
                local enabled = rule.securityClass == 'integrity'
                    or not rule.detection or isDetectionEnabled(rule.detection)
                if enabled and ped ~= 0 and playerId >= 0 then
                    local values = rule.sample(ruleContext) or {}
                    values.sampleAt = startedAt
                    local state = states[rule.name]
                    if not state then
                        state = { series = 0, firstAt = startedAt, lastResetReason = 'generation', history = nil }
                        states[rule.name] = state
                    end
                    local violation = evaluateRule(rule, values, state.history)
                    state.history = values
                    if violation then
                        if state.series == 0 or (startedAt - state.firstAt) % 4294967296 > rule.windowMs then
                            local resetReason = state.series == 0 and 'series-start' or 'window'
                            state.series = 1
                            state.firstAt = startedAt
                            state.lastResetReason = resetReason
                        else
                            state.series = state.series + 1
                        end
                        if state.series >= rule.confirmations
                            and (not state.lastReportedAt
                                or (startedAt - state.lastReportedAt) % 4294967296 >= diagnosticCooldownMs)
                            and sessionToken
                        then
                            state.lastReportedAt = startedAt
                            local leftKey = rule.left or rule.value or rule.client or 'coordinateDelta'
                            local rightKey = rule.right or rule.server or 'allowedDelta'
                            secureSend('native_invariant', {
                                rule = rule.name,
                                classification = rule.classification,
                                securityClass = rule.securityClass,
                                left = compactValue(values[leftKey]),
                                right = compactValue(values[rightKey]),
                                entityGeneration = entityGeneration,
                                connectionGeneration = connectionGeneration,
                                policyRevision = detectionConfigRevision,
                                sampleAt = startedAt,
                                series = state.series,
                                resetReason = state.lastResetReason,
                                elapsedMs = (readClientTimer() - startedAt) % 4294967296,
                            }, 'normal')
                        end
                    else
                        state.series = 0
                        state.firstAt = startedAt
                        state.lastResetReason = 'clean-sample'
                    end
                else
                    states[rule.name] = nil
                end
            end
            commitGameplayDetection('nativeInvariant', true)
        end
    end, 'nativeInvariant')
end)
