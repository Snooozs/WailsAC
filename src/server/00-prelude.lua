-- BEGIN LPH DEV SHIM (unobfuscated runs only; the build strips these lines from the Luraph upload)
-- globals, not locals (200 local limit). NONE and FAST need a value or the deny gate recurses
if not LPH_OBFUSCATED then
    LPH_ATTRIBUTES = function() end
    VM = function() end
    PRESET = function() end
    ERROR_HANDLING = function() end
    NONE = false
    FAST = false
end
-- END LPH DEV SHIM
LPH_ATTRIBUTES(ERROR_HANDLING(false))
-- 200 local limit: new top level stuff goes in a table or a do block, not a new local
Wails = Wails or {}

local resourceName = GetCurrentResourceName()
local logPlayerDev
local trustedGetInvokingResource = GetInvokingResource
local trustedPcall = pcall
local trustedRawget = rawget
local trustedRawset = rawset
local trustedExecuteCommand = ExecuteCommand
local trustedSaveResourceFile = SaveResourceFile
local trustedLoadResourceFile = LoadResourceFile
local trustedIsPrincipalAceAllowed = IsPrincipalAceAllowed

function Wails.genuineSelfStop(stoppedResource)
    if stoppedResource ~= resourceName then return false end
    local invokerOk, invoker = trustedPcall(trustedGetInvokingResource)
    if invokerOk and type(invoker) == 'string' and invoker ~= '' and invoker ~= resourceName then
        local stateOk, state = trustedPcall(GetResourceState, resourceName)
        if stateOk and state == 'started' then return false end
    end
    return true
end

AddEventHandler('onResourceStop', function(stoppedResource)
    if not Wails.genuineSelfStop(stoppedResource) then return end
    for _, playerId in ipairs(GetPlayers()) do
        DropPlayer(
            tonumber(playerId),
            '[WailsAC]\nServer protection is unavailable.\nPlease reconnect later.'
        )
    end
end)

do
    local function pingIngress()
        trustedPcall(function() exports[resourceName]:wailsLuaAttach() end)
        Citizen.SetTimeout(8000, pingIngress)
    end
    pingIngress()
end

if not trustedIsPrincipalAceAllowed('resource.Wails', 'command') then
    do
        local reminders = 0
        local function announce()
            if resourceName ~= 'Wails' then
                print(('[Wails] This folder is named "%s". Wails only runs from a folder named exactly "Wails" (capital W): rename it first.'):format(
                    (tostring(resourceName):gsub('[%c"]', '?'):sub(1, 64))
                ))
            end
            print('[Wails] Wails is stopping: add_ace resource.Wails command allow must exist before "ensure Wails" in server.cfg.')
            print('[Wails] Put these three lines above "ensure Wails" in server.cfg:')
            print('[Wails]   add_ace resource.Wails command allow')
            print('[Wails]   add_unsafe_child_process_permission "Wails"')
            print('[Wails]   add_unsafe_worker_permission "Wails"')
            print('[Wails] Then restart the whole server (stop and start FXServer, or "Restart Server" in txAdmin). Restarting only the resource is not enough.')
        end
        local function remind()
            reminders = reminders + 1
            print('[Wails] Reminder: Wails is not protecting this server yet.')
            announce()
            Citizen.SetTimeout(reminders < 4 and 300000 or 1800000, remind)
        end
        announce()
        Citizen.SetTimeout(60000, remind)
    end
    AddEventHandler('playerConnecting', function(_, _, deferrals)
        deferrals.defer()
        Wait(0)
        deferrals.done('[WailsAC] Server protection is unavailable because its command permission is missing.')
    end)
    do
        local players = GetPlayers()
        for _, playerId in ipairs(players) do
            DropPlayer(
                tonumber(playerId),
                '[WailsAC] Server protection is unavailable because its command permission is missing.'
            )
        end
    end
    return
end

for _, aceObject in ipairs({
    'wails.integration.grace',
    'wails.integration.ban',
    'wails.integration.log',
    'command',
}) do
    if trustedIsPrincipalAceAllowed('builtin.everyone', aceObject) then
        print(('[Wails] Security warning: builtin.everyone has broad ACE "%s"; remove that grant.'):format(aceObject))
    end
end

local WAILS_VERSION = GetResourceMetadata(resourceName, 'version', 0)

local sessionTokens = {}
local WailsSessionSecurityPrivate = {
    heartbeatIntervalMs = 15000,
    reconnectPollMs = 250,
    reconnectInitialBackoffMs = 250,
    reconnectMaximumBackoffMs = 15000,
    requestedReconnectDelayMs = 0,
    maxReceivedDetectionReportIds = 64,
    liveStateHeartbeatCounterSlack = 8,
    heartbeatMissConfirmations = 2,
    heartbeatMonitorHitchThresholdMs = 3500,
    heartbeatMonitorHitchGraceMs = 8000,
    heartbeatMonitorLastCheckAt = 0,
    heartbeatSchedulerGraceUntil = 0,
    bootstrapWatchdogIntervalMs = 100,
    bootstrapSchedulerHitchThresholdMs = 1000,
    bootstrapHitchGraceBudgetMs = 180000,
    bootstrapWatchdogLastCheckAt = 0,
    crossChannelCounterLeadConfirmations = 4,
    crossChannelCounterLeadMinMs = 6000,
    webrtcHeartbeatProbeTimeoutMs = 15000,
    webrtcHeartbeatProbeRequiredHealthChecks = 2,
    webrtcHeartbeatProbeMinGapMs = 1500,
    timerModulus = 4294967296,
    timerHalfRange = 2147483648,
    previousTokens = {},
    clientBootGenerations = {},
    clientBrowserGenerations = {},
    connectionEpochs = {},
    nextConnectionEpoch = 0,
    admittedAt = {},
    resourceBootId = nil,
    detectionConfigRevision = 1,
    gameplayProofRevision = 1,
    devMode = false,
    detectionConfigHistory = {},
    detectionConfigHistoryTtlMs = 120000,
    legacyDetectionPolicy = {},
    fxServerDetectionProtections = {
        {
            detection = 'AntiRequestControl',
            convar = 'sv_filterRequestControl',
            enabledValue = '4',
            defaultValue = '0',
            setter = SetConvar,
        },
        {
            detection = 'AntiRequestControl',
            convar = 'sv_enableNetworkedScriptEntityStates',
            enabledValue = 'false',
            defaultValue = 'true',
            setter = SetConvar,
        },
        {
            detection = 'AntiSoundExploits',
            convar = 'sv_enableNetworkedSounds',
            enabledValue = 'false',
            defaultValue = 'true',
            setter = SetConvar,
        },
        {
            detection = 'AntiBombVehicles',
            convar = 'sv_enableNetworkedPhoneExplosions',
            enabledValue = 'false',
            defaultValue = 'false',
            setter = SetConvar,
        },
        {
            detection = 'AntiRagdollExploit',
            convar = 'game_sanitizeRagdollEvents',
            enabledValue = 'true',
            defaultValue = 'true',
            setter = SetConvarReplicated,
            forceWriteWhenEnabled = true,
        },
    },
    fxServerDetectionProtectionRetryScheduled = false,
    fxServerDetectionProtectionRetryConfiguration = {},
    fxServerDetectionProtectionsReady = true,
    blockedNetGameEvents = {
        { detection = 'AntiRagdollExploit', hash = 935852904, name = 'RAGDOLL_REQUEST_EVENT' },
        { detection = 'AntiPickupSpawn', hash = 3002107268, name = 'NETWORK_GIVE_PICKUP_REWARDS_EVENT' },
        { detection = 'AntiPickupSpawn', hash = 1167173304, name = 'GIVE_PICKUP_REWARDS_EVENT' },
        { detection = 'AntiNetEventAbuse', hash = 1537535389, name = 'PLAYER_TAUNT_EVENT' },
        { detection = 'AntiNetEventAbuse', hash = 2639765290, name = 'NETWORK_PLAY_AIRDEFENSE_FIRE_EVENT' },
        { detection = 'AntiNetEventAbuse', hash = 1992295566, name = 'BLOCK_WEAPON_SELECTION' },
        { detection = 'AntiNetEventAbuse', hash = 2654380799, name = 'NETWORK_SPECIAL_FIRE_EQUIPPED_WEAPON' },
        { detection = 'AntiPedTaskHijack', hash = 3746913983, name = 'GIVE_PED_SEQUENCE_TASK_EVENT' },
    },
    blockedNetGameEventsApplied = {},
    startedResourceGeneration = 0,
    startedResourceCatalogMaxAgeMs = 15000,
    blockedNetGameEventRestartAnnounced = {},
    detectionConfigHistoryMax = 32,
    protectionHardLockReason = nil,
    controlPlaneSessionMode = nil,
    isPlayerAceAllowed = IsPlayerAceAllowed,
    requiredServerPermissionsReady = false,
    authConfigurationReady = false,
    policySynchronized = false,
    integrityAccepted = false,
    bootPreflightComplete = false,
    bootPreflightGeneration = nil,
    bootPreflightInFlight = false,
    sharedInstallerInFlight = false,
    sharedInstallerPolicyRevision = 0,
    sharedInstallerAdmissionState = 'pending',
    sharedInstallerStrictEligible = false,
    sharedInstallerReconcilePending = true,
    sharedInstallerForceRestartPending = false,
    sharedInstallerMutationPending = false,
    sharedInstallerRerunScheduled = false,
    sharedInstallerRestartRequested = false,
    sharedInstallerRestartScheduled = false,
    sharedInstallerRetryAfter = nil,
    sharedInstallerAutoRunDecisionMade = false,
    sharedInstallerStateKvp = 'wails:shared-installer-state',
    sharedInstallerSkipAutomaticForBoot = false,
    sharedInstallerCoverage = nil,
    sharedInstallerStrictBlockers = nil,
    sharedInstallerResourceCatalog = {},
    sharedInstallerCoverageRevision = 0,
    installedEventPolicyBuckets = {},
    installedEventRejectLogs = {},
    installedEventPolicyBucketCount = 0,
    installedEventRejectLogCount = 0,
    installedEventSweptAt = 0,
    updatePending = false,
    controlPlaneResyncGeneration = 0,
    controlPlaneConnectionEpoch = 0,
    controlPlanePolicyRevision = 0,
    gameplayBypassPolicyGeneration = 0,
    policySyncInFlight = false,
    banRefreshInFlight = false,
    initialBanListRefreshSettled = false,
    banCacheMutationRevision = 0,
    banCacheAdditiveRevision = 0,
    banRefreshMinimumIntervalMs = 5000,
    lastBanRefreshStartedAt = nil,
    nextIsolationClaimId = 0,
    integrationRateBuckets = {},
    actionGrants = {},
    vehicleLockState = {},
    vehicleLockTrackedCount = 0,
    clientReportActionWindows = {},
    installedActionDurationMs = 3000,
    clientReportDeliveryGraceMs = 5000,
    clientMovementWitnesses = {},
    clientMovementWitnessTtlMs = 5000,
    clientMovementWitnessBudget = 4,
    clientMovementWitnessWindowMs = 60000,
    clientMovementWitnessRadius = 12.0,
    clientMovementWitnessDestinations = 8,
    clientAppearanceWitnesses = {},
    clientAppearanceWitnessTtlMs = 9000,
    clientAppearanceWitnessBudget = 20,
    clientAppearanceWitnessWindowMs = 60000,
    clientHealthRefillWitnesses = {},
    clientHealthRefillWitnessTtlMs = 8000,
    clientHealthRefillWitnessBudget = 6,
    clientHealthRefillWitnessWindowMs = 60000,
    pedIdentitySamples = {},
    pedIdentitySampleFreshnessMs = 9000,
    nonExemptibleDetections = {
        AntiCheatTamper = true,
        AntiVanity = true,
        AntiTriggerClientEvent = true,
        AntiTriggerServerEvent = true,
        Manuell = true,
    },
    alwaysOnClientReportTypes = {
        AntiVanity = true,
        AntiTriggerClientEvent = true,
    },
    installedPersistentStates = {},
    deadPlayersByAttacker = {},
    victimHistory = {},
    cheatIncidents = {},
    installedEntityIntents = {},
    installedServerEventIntents = {},
    autoClientLoaderBootstraps = {},
    connectedAdmissionLicenses = {},
    connectedAdmissionNames = {},
    liveStateIdentifierMemo = {},
    resourceCatalogBroadcastPending = false,
    antiBackdoorStopScheduled = false,
    trustedMysqlConvarReads = {},
    allowedActionGrants = {
        movement = true,
        tutorial = true,
        appearance = true,
        protection = true,
        vehicle = true,
        entity = true,
        resource = true,
        weapon = true,
        camera = true,
        stamina = true,
        ui = true,
        voice = true,
    },
    clientReportActionCategories = {
        AntiSoloSession = { tutorial = true },
        AntiResourceInjection = { resource = true },
        AntiResourceStop = { resource = true },
        E1 = { ui = true, camera = true }, E2 = { ui = true, camera = true },
        E3 = { ui = true, camera = true }, E4 = { ui = true, camera = true },
        E5 = { ui = true, camera = true }, E6 = { ui = true, camera = true },
        Teleport = { movement = true }, SpeedHack = { movement = true }, NoClip = { movement = true },
        AntiTeleportInVehicle = { movement = true }, AntiSuperJump = { movement = true },
        AntiFreeCam = { camera = true }, AntiSpectate = { camera = true },
        AntiNightVisions = { camera = true },
        Invisible = { appearance = true }, AntiPedModelChange = { appearance = true },
        AntiChangeOutfit = { appearance = true },
        AntiNoRagdoll = { appearance = true }, AntiVehiclePlateChanger = { appearance = true },
        AntiInvincible = { protection = true }, AntiOverrideHealthStats = { protection = true },
        AntiInfiniteRefill = { protection = true }, AntiNoCombatDamages = { protection = true },
        AntiSelfRevive = { protection = true },
        AntiInfiniteStamina = { stamina = true }, AntiInputBox = { ui = true },
        AntiLuaMenu = { ui = true }, AntiVoiceExploits = { voice = true },
        AimBot = { camera = true }, SilentAim = { camera = true, weapon = true },
        SilentAimV2 = { camera = true, weapon = true },
        ExplosiveBullets = { weapon = true }, AntiNoRecoil = { weapon = true },
        AntiAmmoCheating = { weapon = true }, InfiniteAmmo = { weapon = true }, AntiNoReload = { weapon = true },
        AntiWeaponDamagesModifier = { weapon = true }, AntiWeaponComponentModifier = { weapon = true },
        AntiWeaponSpawner = { weapon = true }, AntiSpoofedBullets = { weapon = true },
        AntiVehicleModifications = { vehicle = true },
        AntiVehicleRepair = { vehicle = true }, AntiVehicleFuel = { vehicle = true },
        AntiVehicleParachute = { vehicle = true }, AntiBulletproofTires = { vehicle = true },
        AntiRainbowVehicle = { vehicle = true, appearance = true },
        AntiVehicleGodmode = { vehicle = true, protection = true },
        AntiRemoteExplosions = { entity = true },
        AntiAmmoGive = { weapon = true }, AntiKill = { weapon = true },
        AntiIllegalHits = { weapon = true }, AntiAimlessHits = { weapon = true }, AntiWallHits = { weapon = true },
        AntiAttachVehicles = { entity = true }, Magneto = { entity = true },
        AntiSpawnIsolatedVehicles = { entity = true },
        AntiBlinkTeleport = { movement = true },
        AntiReplicatedFastRun = { movement = true },
        AntiReplicatedInvisible = { appearance = true, protection = true },
        AntiAttachToPlayer = { entity = true },
        AntiPedClipping = { movement = true, protection = true },
        AntiWeaponSpoof = { weapon = true },
    },
    installedActionNativeCategories = {
        NetworkStartSoloTutorialSession = 'tutorial', NetworkEndTutorialSession = 'tutorial',
        SetEntityCoords = 'movement', SetEntityCoordsNoOffset = 'movement',
        SetPedCoordsKeepVehicle = 'movement', SetPedIntoVehicle = 'movement',
        TaskWarpPedIntoVehicle = 'movement', StartPlayerTeleport = 'movement',
        SetPlayerModel = 'appearance', SetVehicleNumberPlateText = 'appearance',
        SetDefaultVehicleNumberPlateTextPattern = 'appearance',
        SetEntityVisible = 'appearance', SetEntityHealth = 'protection',
        SetEntityAlpha = 'appearance', ResetEntityAlpha = 'appearance',
        SetPedCanRagdoll = 'appearance', SetPedCanRagdollFromPlayerImpact = 'appearance',
        ResurrectPed = 'protection', ReviveInjuredPed = 'protection',
        NetworkResurrectLocalPlayer = 'protection', SetEntityProofs = 'protection',
        SetEntityCanBeDamaged = 'protection', SetEntityInvincible = 'protection',
        SetPlayerInvincible = 'protection', SetVehicleFixed = 'vehicle',
        SetVehicleDeformationFixed = 'vehicle', SetVehicleEngineHealth = 'vehicle',
        SetVehicleBodyHealth = 'vehicle', SetVehiclePetrolTankHealth = 'vehicle',
        ModifyVehicleTopSpeed = 'vehicle', SetVehicleEnginePowerMultiplier = 'vehicle',
        SetVehicleCheatPowerIncrease = 'vehicle', SetVehicleEngineTorqueMultiplier = 'vehicle',
        SetVehicleGravityAmount = 'vehicle', SetVehicleHandlingFloat = 'vehicle',
        AddAmmoToPed = 'weapon', AddAmmoToPedByType = 'weapon', RefillAmmoInstantly = 'weapon',
        SetAmmoInClip = 'weapon', SetPedAmmo = 'weapon', SetPedAmmoByType = 'weapon',
        GiveWeaponToPed = 'weapon', GiveDelayedWeaponToPed = 'weapon',
        RemoveAllPedWeapons = 'weapon', RemoveWeaponFromPed = 'weapon',
        AddPedAmmo = 'weapon', PedSkipNextReloading = 'weapon', CreateWeaponObject = 'weapon',
        SetWeaponDamageModifier = 'weapon', SetWeaponDamageModifierThisFrame = 'weapon',
        N_0x4757f00bc6323cfe = 'weapon',
        CreateObject = 'entity', CreateObjectNoOffset = 'entity', CreateVehicle = 'entity',
        CreateVehicleServerSetter = 'entity',
        CreatePed = 'entity', CreatePedInsideVehicle = 'entity', ClonePed = 'entity',
        ClonePedEx = 'entity', NetworkRegisterEntityAsNetworked = 'entity',
        AddExplosion = 'entity', AddOwnedExplosion = 'entity',
        StartNetworkedParticleFxLoopedOnEntity = 'entity',
        StartNetworkedParticleFxLoopedOnEntityBone = 'entity',
        StartNetworkedParticleFxNonLoopedAtCoord = 'entity',
        StartNetworkedParticleFxNonLoopedOnEntity = 'entity',
        StartNetworkedParticleFxNonLoopedOnEntityBone = 'entity',
        StartNetworkedParticleFxNonLoopedOnPedBone = 'entity',
        CreateCam = 'camera', CreateCamera = 'camera', CreateCamWithParams = 'camera',
        CreateCameraWithParams = 'camera', DestroyCam = 'camera', DestroyAllCams = 'camera',
        RenderScriptCams = 'camera', NetworkSetInSpectatorMode = 'camera',
        NetworkSetInSpectatorModeExtended = 'camera',
        SetNightvision = 'camera', SetSeethrough = 'camera',
        RestorePlayerStamina = 'stamina', ResetPlayerStamina = 'stamina',
        SetRunSprintMultiplierForPlayer = 'stamina', SetSwimMultiplierForPlayer = 'stamina',
        SetPedMoveRateOverride = 'stamina',
        DisplayOnscreenKeyboard = 'ui', DisplayOnscreenKeyboardWithLongerInitialString = 'ui',
        UpdateOnscreenKeyboard = 'ui', SetMouseCursorActiveThisFrame = 'ui',
        ShowCursorThisFrame = 'ui', DisableAllControlActions = 'ui', DisableControlAction = 'ui',
        RequestStreamedTextureDict = 'ui', DrawSprite = 'ui', CreateRuntimeTxd = 'ui',
        RequestScaleformMovie = 'ui', RequestScaleformMovie_2 = 'ui',
        MumbleSetTalkerProximity = 'voice', NetworkSetTalkerProximity = 'voice',
        MumbleSetAudioOutputDistance = 'voice',
    },
    installedIntentNativeKinds = {
        CreateObject = 3, CreateObjectNoOffset = 3, CreateVehicle = 2, CreateVehicleServerSetter = 2,
        CreatePed = 1, CreatePedInsideVehicle = 1, ClonePed = 1, ClonePedEx = 1,
        StartNetworkedParticleFxLoopedOnEntity = 'particle',
        StartNetworkedParticleFxLoopedOnEntityBone = 'particle',
        StartNetworkedParticleFxNonLoopedAtCoord = 'particle',
        StartNetworkedParticleFxNonLoopedOnEntity = 'particle',
        StartNetworkedParticleFxNonLoopedOnEntityBone = 'particle',
        StartNetworkedParticleFxNonLoopedOnPedBone = 'particle',
        AddExplosion = 'explosion', AddOwnedExplosion = 'explosion',
    },
    installedPersistentNativeRules = {
        NetworkStartSoloTutorialSession = { detection = 'AntiSoloSession', group = 'tutorial-session', mode = 'always' },
        NetworkEndTutorialSession = { detection = 'AntiSoloSession', group = 'tutorial-session', mode = 'never' },
        SetEntityVisible = { detection = 'Invisible', group = 'visibility', mode = 'false-toggle' },
        SetEntityAlpha = { detection = 'Invisible', group = 'alpha', mode = 'low-alpha' },
        ResetEntityAlpha = { detection = 'Invisible', group = 'alpha', mode = 'never' },
        SetEntityInvincible = { detection = 'AntiInvincible', group = 'invincible', mode = 'true-toggle' },
        SetPlayerInvincible = { detection = 'AntiInvincible', group = 'invincible', mode = 'true-toggle' },
        SetEntityCanBeDamaged = { detection = 'AntiInvincible', group = 'damageable', mode = 'false-toggle' },
        SetEntityProofs = { detection = 'AntiNoCombatDamages', group = 'combat-proofs', mode = 'combat-proofs' },
        SetPedCanRagdoll = { detection = 'AntiNoRagdoll', group = 'ragdoll', mode = 'false-toggle' },
        SetPedCanRagdollFromPlayerImpact = { detection = 'AntiNoRagdoll', group = 'ragdoll-impact', mode = 'false-toggle' },
        NetworkSetInSpectatorMode = { detection = 'AntiSpectate', group = 'spectator', mode = 'true-toggle' },
        NetworkSetInSpectatorModeExtended = { detection = 'AntiSpectate', group = 'spectator', mode = 'true-toggle' },
        RenderScriptCams = { detection = 'AntiFreeCam', group = 'script-cams', mode = 'true-toggle' },
        SetNightvision = { detection = 'AntiNightVisions', group = 'nightvision', mode = 'true-toggle' },
        SetSeethrough = { detection = 'AntiNightVisions', group = 'seethrough', mode = 'true-toggle' },
        ModifyVehicleTopSpeed = { detection = 'AntiVehicleModifications', group = 'top-speed', mode = 'speed-modifier', scope = 'vehicle' },
        SetVehicleEnginePowerMultiplier = { detection = 'AntiVehicleModifications', group = 'engine-power', mode = 'speed-modifier', scope = 'vehicle' },
        SetVehicleCheatPowerIncrease = { detection = 'AntiVehicleModifications', group = 'cheat-power', mode = 'speed-modifier', scope = 'vehicle' },
        SetVehicleEngineTorqueMultiplier = { detection = 'AntiVehicleModifications', group = 'engine-torque', mode = 'speed-modifier', scope = 'vehicle' },
        SetVehicleGravityAmount = { detection = 'AntiVehicleModifications', group = 'gravity', mode = 'gravity', scope = 'vehicle' },
        SetVehicleHandlingFloat = { detection = 'AntiVehicleModifications', group = 'handling-float', mode = 'always', scope = 'vehicle' },
        SetWeaponDamageModifier = { detection = 'AntiWeaponDamagesModifier', group = 'weapon-damage', mode = 'weapon-modifier' },
        N_0x4757f00bc6323cfe = { detection = 'AntiWeaponDamagesModifier', group = 'weapon-damage', mode = 'weapon-modifier' },
        MumbleSetTalkerProximity = { detection = 'AntiVoiceExploits', group = 'voice-range', mode = 'voice-range' },
        NetworkSetTalkerProximity = { detection = 'AntiVoiceExploits', group = 'voice-range', mode = 'voice-range' },
        MumbleSetAudioOutputDistance = { detection = 'AntiVoiceExploits', group = 'voice-range', mode = 'voice-range' },
    },
    maxConcurrentEvidenceCaptures = 4,
    maxEvidenceCaptureAttempts = 1,
    maxEvidenceCaptureChunks = 256,
    maxEvidenceCaptureBase64Bytes = 5600000,
    evidenceAckWindowChunks = 1,
    webrtcClientSessions = {},
    webrtcMaxActiveStreams = 4,
    webrtcEvictMinAgeMs = 20000,
    webrtcMaxInFlight = 1,
    webrtcMaxQueuedEvents = 32,
    webrtcMaxQueuedBytes = 1024 * 1024,
    webrtcSignalingTtlMs = 300000,
    webrtcClosingTtlMs = 15000,
}
function WailsSessionSecurityPrivate.readFxServerDetectionProtection(rule)
    local missingMarker = '__wails_unset__:' .. rule.convar
    local ok, value = pcall(GetConvar, rule.convar, missingMarker)
    if not ok or type(value) ~= 'string' then return false, nil, false end
    local explicitlySet = value ~= missingMarker
    if not explicitlySet then value = rule.defaultValue end
    return true, value, explicitlySet
end
function WailsSessionSecurityPrivate.captureFxServerDetectionProtectionBaselines()
    for _, rule in ipairs(WailsSessionSecurityPrivate.fxServerDetectionProtections) do
        local ok, value, explicitlySet =
            WailsSessionSecurityPrivate.readFxServerDetectionProtection(rule)
        rule.baselineKnown = ok == true
        rule.baselineValue = ok and value or nil
        rule.baselineExplicitlySet = ok and explicitlySet == true
        rule.managed = false
    end
end
function WailsSessionSecurityPrivate.writeFxServerDetectionProtection(rule, value, requireExplicit)
    local setOk = pcall(rule.setter, rule.convar, value)
    local readOk, actualValue, explicitlySet =
        WailsSessionSecurityPrivate.readFxServerDetectionProtection(rule)
    return setOk and readOk and actualValue == value
        and (requireExplicit ~= true or explicitlySet == true)
end
function WailsSessionSecurityPrivate.reconcileFxServerDetectionProtections(configuration, allowRetry)
    configuration = type(configuration) == 'table' and configuration or {}
    local retryConfiguration = {}
    for _, rule in ipairs(WailsSessionSecurityPrivate.fxServerDetectionProtections) do
        retryConfiguration[rule.detection] = configuration[rule.detection] == true
    end
    WailsSessionSecurityPrivate.fxServerDetectionProtectionRetryConfiguration = retryConfiguration

    local allApplied = true
    for _, rule in ipairs(WailsSessionSecurityPrivate.fxServerDetectionProtections) do
        local shouldProtect = retryConfiguration[rule.detection] == true
        local readOk, currentValue, explicitlySet =
            WailsSessionSecurityPrivate.readFxServerDetectionProtection(rule)
        if shouldProtect and rule.managed ~= true and readOk then
            rule.baselineKnown = true
            rule.baselineValue = currentValue
            rule.baselineExplicitlySet = explicitlySet == true
        end
        if not readOk then
            if shouldProtect or rule.managed == true then
                allApplied = false
                print(('[Wails] Could not read FXServer protection convar %s.'):format(rule.convar))
            end
        elseif shouldProtect and rule.baselineKnown ~= true then
            allApplied = false
            print(('[Wails] Could not capture FXServer protection baseline %s.'):format(rule.convar))
        elseif shouldProtect then
            local requiresWrite = currentValue ~= rule.enabledValue
                or (rule.forceWriteWhenEnabled == true and not explicitlySet)
            if requiresWrite then
                rule.managed = true
                local applied = WailsSessionSecurityPrivate.writeFxServerDetectionProtection(
                    rule,
                    rule.enabledValue,
                    rule.forceWriteWhenEnabled == true
                )
                if not applied then
                    allApplied = false
                    print(('[Wails] Could not verify FXServer protection convar %s.'):format(rule.convar))
                end
            end
        elseif rule.managed == true then
            if currentValue ~= rule.enabledValue or currentValue == rule.baselineValue then
                rule.managed = false
            else
                local restored = WailsSessionSecurityPrivate.writeFxServerDetectionProtection(
                    rule,
                    rule.baselineValue,
                    rule.baselineExplicitlySet == true
                )
                if restored then
                    rule.managed = false
                else
                    allApplied = false
                    print(('[Wails] Could not verify restored FXServer convar %s.'):format(rule.convar))
                end
            end
        end
    end
    WailsSessionSecurityPrivate.fxServerDetectionProtectionsReady = allApplied
    if not allApplied and allowRetry ~= false then
        WailsSessionSecurityPrivate.scheduleFxServerDetectionProtectionRetry()
    end
    return allApplied
end
function WailsSessionSecurityPrivate.failFxServerDetectionProtection(reason)
    WailsSessionSecurityPrivate.fxServerDetectionProtectionRetryScheduled = false
    WailsSessionSecurityPrivate.fxServerDetectionProtectionsReady = false
    print('[Wails] ' .. tostring(reason))
    local lock = WailsSessionSecurityPrivate.lockProtectionGate
    if type(lock) == 'function' then
        lock('FXServer detection protection could not be applied consistently', true)
    end
end
function WailsSessionSecurityPrivate.scheduleFxServerDetectionProtectionRetry()
    if WailsSessionSecurityPrivate.fxServerDetectionProtectionRetryScheduled then return end
    WailsSessionSecurityPrivate.fxServerDetectionProtectionRetryScheduled = true
    local started = pcall(CreateThread, function()
        local workerOk, applied = pcall(function()
            for attempt = 1, 3 do
                Wait(attempt * 500)
                local retryConfiguration =
                    WailsSessionSecurityPrivate.fxServerDetectionProtectionRetryConfiguration
                if WailsSessionSecurityPrivate.reconcileFxServerDetectionProtections(
                    retryConfiguration,
                    false
                ) then
                    return true
                end
            end
            return false
        end)
        if workerOk and applied == true then
            WailsSessionSecurityPrivate.fxServerDetectionProtectionRetryScheduled = false
            local open = WailsSessionSecurityPrivate.openProtectionGate
            if type(open) == 'function' then open() end
            return
        end
        WailsSessionSecurityPrivate.failFxServerDetectionProtection(
            workerOk
                and 'FXServer detection protection could not be verified after three retries.'
                or 'FXServer detection protection retry worker crashed.'
        )
    end)
    if not started then
        WailsSessionSecurityPrivate.failFxServerDetectionProtection(
            'Could not start FXServer detection protection retry worker.'
        )
    end
end
function WailsSessionSecurityPrivate.readFxServerBuild()
    local ok, version = pcall(GetConvar, 'version', '')
    if not ok or type(version) ~= 'string' then return nil end
    local build = tonumber(string.match(string.lower(version), 'v1%.0%.0%.(%d+)') or '')
    if type(build) ~= 'number' then return nil end
    return build
end
function WailsSessionSecurityPrivate.applyBlockedNetGameEvents(configuration)
    configuration = type(configuration) == 'table' and configuration or {}
    local build = WailsSessionSecurityPrivate.readFxServerBuild()
    if type(build) ~= 'number' or build < 16276 then return end
    local useNames = build >= 16563
    for _, rule in ipairs(WailsSessionSecurityPrivate.blockedNetGameEvents) do
        local wanted = configuration[rule.detection] == true
        local applied = WailsSessionSecurityPrivate.blockedNetGameEventsApplied[rule.name] == true
        if wanted and not applied then
            local token = useNames and rule.name or tostring(rule.hash)
            if pcall(ExecuteCommand, 'block_net_game_event ' .. token) then
                WailsSessionSecurityPrivate.blockedNetGameEventsApplied[rule.name] = true
            else
                print(('[Wails] Could not block net game event %s for %s.'):format(rule.name, rule.detection))
            end
        elseif not wanted and applied
            and WailsSessionSecurityPrivate.blockedNetGameEventRestartAnnounced[rule.name] ~= true
        then
            WailsSessionSecurityPrivate.blockedNetGameEventRestartAnnounced[rule.name] = true
            print((
                '[Wails] %s was disabled, but Wails does not unblock %s (a server.cfg block would be lost). Restart the server to restore it.'
            ):format(rule.detection, rule.name))
        end
    end
end
function WailsSessionSecurityPrivate.restoreFxServerDetectionProtectionBaselines()
    for _ = 1, 3 do
        if WailsSessionSecurityPrivate.reconcileFxServerDetectionProtections({}, false) then
            return true
        end
    end
    print('[Wails] Could not restore every FXServer detection protection before resource stop.')
    return false
end
WailsSessionSecurityPrivate.captureFxServerDetectionProtectionBaselines()
function WailsSessionSecurityPrivate.enableFxServerNetworkEventObservation()
    SetConvar('sv_experimentalNetGameEventHandler', 'true')
end
WailsSessionSecurityPrivate.enableFxServerNetworkEventObservation()
AddEventHandler('onResourceStop', function(stoppedResource)
    if Wails.genuineSelfStop(stoppedResource) then
        WailsSessionSecurityPrivate.restoreFxServerDetectionProtectionBaselines()
    end
end)
function WailsSessionSecurityPrivate.timerDelta(later, earlier) LPH_ATTRIBUTES(VM(NONE))
    local delta = ((later % WailsSessionSecurityPrivate.timerModulus) - (earlier % WailsSessionSecurityPrivate.timerModulus))
        % WailsSessionSecurityPrivate.timerModulus
    if delta >= WailsSessionSecurityPrivate.timerHalfRange then
        delta = delta - WailsSessionSecurityPrivate.timerModulus
    end
    return delta
end
function WailsSessionSecurityPrivate.timerElapsed(later, earlier) LPH_ATTRIBUTES(VM(NONE))
    local delta = ((later % WailsSessionSecurityPrivate.timerModulus) - (earlier % WailsSessionSecurityPrivate.timerModulus))
        % WailsSessionSecurityPrivate.timerModulus
    if delta >= WailsSessionSecurityPrivate.timerHalfRange then
        delta = delta - WailsSessionSecurityPrivate.timerModulus
    end
    return delta >= 0 and delta or 0
end
function WailsSessionSecurityPrivate.timerReached(now, deadline) LPH_ATTRIBUTES(VM(NONE))
    return WailsSessionSecurityPrivate.timerDelta(now, deadline) >= 0
end
function WailsSessionSecurityPrivate.ensureConnectionEpoch(src) LPH_ATTRIBUTES(PRESET(FAST))
    local epoch = WailsSessionSecurityPrivate.connectionEpochs[src]
    if epoch then return epoch end
    WailsSessionSecurityPrivate.nextConnectionEpoch = WailsSessionSecurityPrivate.nextConnectionEpoch + 1
    epoch = WailsSessionSecurityPrivate.nextConnectionEpoch
    WailsSessionSecurityPrivate.connectionEpochs[src] = epoch
    return epoch
end
WailsSessionSecurityPrivate.bypassListSets = {
    [true] = setmetatable({}, { __mode = 'k' }),
    [false] = setmetatable({}, { __mode = 'k' }),
}
function WailsSessionSecurityPrivate.bypassListSet(list, lowered)
    local sets = WailsSessionSecurityPrivate.bypassListSets[lowered]
    local set = sets[list]
    if set == nil then
        set = {}
        for index = 1, #list do
            local value = list[index]
            if type(value) == 'string' then set[lowered and value:lower() or value] = true end
        end
        sets[list] = set
    end
    return set
end
WailsSessionSecurityPrivate.bypassIdentifierSets = {}
function WailsSessionSecurityPrivate.bypassIdentifierSet(src)
    local epoch = src <= 65535 and WailsSessionSecurityPrivate.connectionEpochs[src] or nil
    if epoch ~= nil then
        local memo = WailsSessionSecurityPrivate.bypassIdentifierSets[src]
        if memo ~= nil and memo.epoch == epoch then return memo.set end
    end
    local set = {}
    local ok, identifiers = trustedPcall(GetPlayerIdentifiers, src)
    if ok and type(identifiers) == 'table' then
        for index = 1, #identifiers do
            local value = identifiers[index]
            if type(value) == 'string' then set[value:lower()] = true end
        end
        if epoch ~= nil then
            WailsSessionSecurityPrivate.bypassIdentifierSets[src] = { epoch = epoch, set = set }
        end
    end
    return set
end

WailsSessionSecurityPrivate.bypassAceMemo = setmetatable({}, { __mode = 'k' })
-- Only an ACE object can change a player's bypass answer while the policy and the connection stay the
-- same (identifiers are fixed per connection), which is the one reason the answer cache has an age
-- limit. A policy that lists none needs no age limit. Memoised per group list, which is never written
-- in place (see bypassListSet); a policy snapshot replaces it.
function WailsSessionSecurityPrivate.bypassGroupsUseAce() LPH_ATTRIBUTES(PRESET(FAST))
    local groups = Wails.RuntimeSettings and Wails.RuntimeSettings.BypassGroups
    if type(groups) ~= 'table' then return false end
    local memo = WailsSessionSecurityPrivate.bypassAceMemo
    local known = memo[groups]
    if known ~= nil then return known end
    local uses = false
    for index = 1, #groups do
        local group = groups[index]
        if type(group) == 'table' and type(group.aceObjects) == 'table' and #group.aceObjects > 0 then
            uses = true
            break
        end
    end
    memo[groups] = uses
    return uses
end

function WailsSessionSecurityPrivate.hasGameplayBypass(src, detectionType) LPH_ATTRIBUTES(PRESET(FAST))
    src = tonumber(src)
    if not src or src <= 0 or GetPlayerName(src) == nil then return false end
    if type(detectionType) == 'string'
        and WailsSessionSecurityPrivate.nonExemptibleDetections[detectionType] == true
    then
        return false
    end
    local groups = Wails.RuntimeSettings and Wails.RuntimeSettings.BypassGroups
    if type(groups) ~= 'table' or #groups == 0 then return false end

    local identifierSet = nil
    for groupIndex = 1, #groups do
        local group = groups[groupIndex]
        if type(group) == 'table' and group.enabled == true then
            local covers = group.allDetections == true
            if not covers and type(detectionType) == 'string' and type(group.detections) == 'table' then
                covers = WailsSessionSecurityPrivate.bypassListSet(group.detections, false)[detectionType] == true
            end
            if not covers and detectionType == nil then
                covers = type(group.detections) == 'table' and #group.detections > 0
            end
            if covers then
                if identifierSet == nil then
                    identifierSet = WailsSessionSecurityPrivate.bypassIdentifierSet(src)
                end
                if type(group.identifiers) == 'table' then
                    local wanted = WailsSessionSecurityPrivate.bypassListSet(group.identifiers, true)
                    for value in pairs(identifierSet) do
                        if wanted[value] then return true end
                    end
                end
                if type(group.aceObjects) == 'table' then
                    for index = 1, #group.aceObjects do
                        local object = group.aceObjects[index]
                        if type(object) == 'string' and #object > 0 then
                            local aceOk, allowed = trustedPcall(
                                WailsSessionSecurityPrivate.isPlayerAceAllowed,
                                tostring(src),
                                object
                            )
                            if aceOk and allowed == true then return true end
                        end
                    end
                end
            end
        end
    end
    return false
end

function WailsSessionSecurityPrivate.resolveBoundPlayerTarget(data, idField)
    if type(data) ~= 'table' or type(idField) ~= 'string' then
        return nil, 'invalid target envelope'
    end
    local src = data[idField]
    if type(src) ~= 'number'
        or src ~= math.floor(src)
        or src <= 0
        or src > 65535
        or GetPlayerName(src) == nil
    then
        return nil, 'target is not connected'
    end
    if type(data.playerLicense) ~= 'string'
        or #data.playerLicense < 1
        or #data.playerLicense > 256
        or data.playerLicense:find('[%z\r\n]')
    then
        return nil, 'invalid target license'
    end
    if type(data.connectionEpoch) ~= 'number'
        or data.connectionEpoch ~= math.floor(data.connectionEpoch)
        or data.connectionEpoch < 1
        or data.connectionEpoch > 9007199254740991
    then
        return nil, 'invalid target connection epoch'
    end
    if type(data.resourceBootId) ~= 'string'
        or #data.resourceBootId ~= 64
        or data.resourceBootId:match('^[0-9a-f]+$') == nil
    then
        return nil, 'invalid target resource boot id'
    end

    local currentLicense = GetPlayerIdentifierByType(src, 'license')
    local currentEpoch = WailsSessionSecurityPrivate.connectionEpochs[src]
    if type(currentLicense) ~= 'string'
        or currentLicense ~= data.playerLicense
        or currentEpoch == nil
        or currentEpoch ~= data.connectionEpoch
        or data.resourceBootId ~= WailsSessionSecurityPrivate.resourceBootId
    then
        return nil, 'stale target identity'
    end
    return src
end
function WailsSessionSecurityPrivate.validClientBootGeneration(value)
    return type(value) == 'string'
        and #value >= 16
        and #value <= 64
        and value:match('^%w+$') ~= nil
end
function WailsSessionSecurityPrivate.validBrowserGeneration(value)
    return value == nil
        or (type(value) == 'string'
            and #value == 64
            and value:match('^[0-9a-f]+$') ~= nil)
end
WailsSessionSecurityPrivate.detectionFingerprintKeyPlans = setmetatable({}, { __mode = 'k' })
WailsSessionSecurityPrivate.heartbeatKeyBatchMemo = setmetatable({}, { __mode = 'k' })
WailsSessionSecurityPrivate.detectionConfigFingerprint = function(config, legacyPolicy) LPH_ATTRIBUTES(PRESET(FAST))
    if type(config) ~= 'table' or type(legacyPolicy) ~= 'table' then return nil end
    local hash1, hash2 = 104729, 130363
    local function digestBytes(value, digest1, digest2)
        local length = #value
        digest1 = (digest1 * 131 + length) % 2147483647
        digest2 = (digest2 * 137 + length) % 2147483629
        for index = 1, length do
            local byte = string.byte(value, index)
            digest1 = (digest1 * 131 + byte) % 2147483647
            digest2 = (digest2 * 137 + byte) % 2147483629
        end
        return digest1, digest2
    end
    local function orderedKeys(value)
        local plan = WailsSessionSecurityPrivate.detectionFingerprintKeyPlans[value]
        if plan then
            local count = 0
            for key in pairs(value) do
                if type(key) ~= 'string' and type(key) ~= 'number' then return nil end
                count = count + 1
                if plan.lookup[key] ~= true then plan = nil break end
            end
            if plan and count == plan.count then return plan.keys end
        end

        local keys, lookup = {}, {}
        for key in pairs(value) do
            if type(key) ~= 'string' and type(key) ~= 'number' then return nil end
            keys[#keys + 1] = key
            lookup[key] = true
        end
        table.sort(keys, function(left, right)
            return type(left) == type(right) and left < right or type(left) < type(right)
        end)
        WailsSessionSecurityPrivate.detectionFingerprintKeyPlans[value] = {
            keys = keys,
            lookup = lookup,
            count = #keys,
        }
        return keys
    end
    local function visit(value)
        local valueType = type(value)
        if valueType == 'string' then
            local digest1, digest2 = digestBytes(value, 104729, 130363)
            hash1 = (hash1 * 131 + digest1) % 2147483647
            hash2 = (hash2 * 137 + digest2) % 2147483629
        elseif valueType == 'number' then
            local digest1, digest2 = digestBytes(string.format('%.6f', value), 7919, 7927)
            hash1 = (hash1 * 131 + digest1) % 2147483647
            hash2 = (hash2 * 137 + digest2) % 2147483629
        elseif valueType == 'boolean' then
            local tag = value and 257 or 263
            hash1 = (hash1 * 131 + tag) % 2147483647
            hash2 = (hash2 * 137 + tag) % 2147483629
        elseif valueType == 'table' then
            local keys = orderedKeys(value)
            if not keys then return false end
            local count = #keys
            hash1 = (hash1 * 131 + count) % 2147483647
            hash2 = (hash2 * 137 + count) % 2147483629
            for index = 1, count do
                local key = keys[index]
                if not visit(key) or not visit(value[key]) then return false end
            end
        else
            return false
        end
        return true
    end
    if not visit(config) or not visit(legacyPolicy) then return nil end
    return tostring(hash1) .. ':' .. tostring(hash2)
end

WailsSessionSecurityPrivate.detectionConfigFingerprintCache = nil
function WailsSessionSecurityPrivate.cachedDetectionConfigFingerprint(config, legacyPolicy, revision)
    local cache = WailsSessionSecurityPrivate.detectionConfigFingerprintCache
    if cache ~= nil and cache.config == config and cache.legacyPolicy == legacyPolicy
        and cache.revision == revision
    then
        return cache.value
    end
    local value = WailsSessionSecurityPrivate.detectionConfigFingerprint(config, legacyPolicy)
    WailsSessionSecurityPrivate.detectionConfigFingerprintCache = {
        config = config,
        legacyPolicy = legacyPolicy,
        revision = revision,
        value = value,
    }
    return value
end

function WailsSessionSecurityPrivate.validateDetectionConfiguration(config) LPH_ATTRIBUTES(PRESET(FAST))
    if type(config) ~= 'table' then return nil end
    local clean = {}
    local count = 0
    for key, value in pairs(config) do
        if type(key) ~= 'string'
            or #key < 1
            or #key > 64
            or type(value) ~= 'boolean'
        then
            return nil
        end
        count = count + 1
        -- same limit as MAX_POLICY_CONFIGURATION_KEYS in ingress.js
        if count > 1024 then return nil end
        if key ~= 'AntiCheatTamper'
            and key ~= 'AntiVanity'
            and key ~= 'AntiUnisolatedInjection'
            and key ~= 'AntiTriggerServerEvent'
            and key ~= 'AntiTriggerClientEvent'
            and key ~= 'AntiSpoofer'
        then
            clean[key] = value
        end
    end
    return clean
end
-- new settings key: also ROLLING_RUNTIME_SETTING_KEYS in ingress.js, licenses.ts, license-configuration.ts
function WailsSessionSecurityPrivate.validateRuntimeSettings(settings) LPH_ATTRIBUTES(PRESET(FAST))
    if type(settings) ~= 'table' then return nil end
    local booleanKeys = {
        EnableBans = true,
        BanIpAddress = true,
        LogConnectionsToConsole = true,
        WailsConnectionLogs = true,
        LogOnConnect = true,
        LogOnDisconnect = true,
        AntiVPN = true,
        AntiXSSInjections = true,
        AntiConnectionDupe = true,
        AntiSteamBan = true,
        AntiNewDiscordAccount = true,
        BanHologram = true,
        AntiESP = true,
        RequireDiscord = true,
        RequireAlphanumericName = true,
        EnableAntiBackdoors = true,
        StopServerWhenDetected = true,
        AutoClientLoader = true,
        DevMode = true,
        AutoUpdate = true,
    }
    local clean = {}
    local seen = 0
    for key, value in pairs(settings) do
        if type(key) ~= 'string' then return nil end
        if booleanKeys[key] then
            if type(value) ~= 'boolean' then return nil end
            clean[key] = value
        elseif key == 'TeleportDetectionThreshold' then
            if type(value) ~= 'number' or value ~= math.floor(value)
                or value < 1 or value > 5 then return nil end
            clean[key] = value
        elseif key == 'BanDuration' then
            if type(value) ~= 'number'
                or value ~= math.floor(value)
                or value < 0
                or value > 36500
            then
                return nil
            end
            clean[key] = value
        elseif key == 'BanMessage' then
            if type(value) ~= 'string' or #value < 1 or #value > 512 then return nil end
            clean[key] = value
        elseif key == 'CommandPrefix' then
            if type(value) ~= 'string' or #value < 1 or #value > 16 then return nil end
            clean[key] = value
        elseif key == 'IgnoredScripts' then
            if type(value) ~= 'table' or #value > 256 then return nil end
            local copied = {}
            local entries = 0
            for index, entry in pairs(value) do
                if type(index) ~= 'number'
                    or index ~= math.floor(index)
                    or index < 1
                    or index > #value
                    or type(entry) ~= 'string'
                    or #entry < 1
                    or #entry > 128
                then
                    return nil
                end
                entries = entries + 1
                copied[index] = entry
            end
            if entries ~= #value then return nil end
            clean[key] = copied
        elseif key == 'BypassGroups' then
            if type(value) ~= 'table' or #value > 32 then return nil end
            local groups = {}
            local groupCount = 0
            for index, group in pairs(value) do
                if type(index) ~= 'number'
                    or index ~= math.floor(index)
                    or index < 1
                    or index > #value
                    or type(group) ~= 'table'
                    or type(group.name) ~= 'string'
                    or #group.name < 1
                    or #group.name > 64
                    or type(group.enabled) ~= 'boolean'
                    or type(group.allDetections) ~= 'boolean'
                then
                    return nil
                end
                local lists = {}
                for _, listName in ipairs({ 'identifiers', 'aceObjects', 'detections' }) do
                    local list = group[listName]
                    local limit = listName == 'identifiers' and 512
                        or (listName == 'aceObjects' and 16 or 128)
                    if type(list) ~= 'table' or #list > limit then return nil end
                    local copied = {}
                    local entries = 0
                    for listIndex, entry in pairs(list) do
                        if type(listIndex) ~= 'number'
                            or listIndex ~= math.floor(listIndex)
                            or listIndex < 1
                            or listIndex > #list
                            or type(entry) ~= 'string'
                            or #entry < 1
                            or #entry > 128
                        then
                            return nil
                        end
                        entries = entries + 1
                        copied[listIndex] = entry
                    end
                    if entries ~= #list then return nil end
                    lists[listName] = copied
                end
                groupCount = groupCount + 1
                groups[index] = {
                    name = group.name,
                    enabled = group.enabled,
                    allDetections = group.allDetections,
                    identifiers = lists.identifiers,
                    aceObjects = lists.aceObjects,
                    detections = lists.detections,
                }
            end
            if groupCount ~= #value then return nil end
            clean[key] = groups
        elseif key == 'ClientLoaderBlacklist' then
            if type(value) ~= 'table' or #value > 256 then return nil end
            local copied = {}
            local entries = 0
            for index, entry in pairs(value) do
                if type(index) ~= 'number'
                    or index ~= math.floor(index)
                    or index < 1
                    or index > #value
                    or type(entry) ~= 'string'
                    or #entry < 1
                    or #entry > 128
                then
                    return nil
                end
                entries = entries + 1
                copied[index] = entry
            end
            if entries ~= #value then return nil end
            clean[key] = copied
        elseif key == 'DisableBypassesForAdmins' then
            if type(value) ~= 'boolean' then return nil end
        elseif key == 'AllowedCountries' then
            if type(value) ~= 'table' or #value > 256 then return nil end
            local copied = {}
            local entries = 0
            for index, entry in pairs(value) do
                if type(index) ~= 'number'
                    or index ~= math.floor(index)
                    or index < 1
                    or index > #value
                    or type(entry) ~= 'string'
                    or not entry:match('^[A-Z][A-Z]$')
                then
                    return nil
                end
                entries = entries + 1
                copied[index] = entry
            end
            if entries ~= #value then return nil end
            clean[key] = copied
        elseif key == 'BlockedIPs' then
            if type(value) ~= 'table' or #value > 256 then return nil end
            local copied = {}
            local entries = 0
            for index, entry in pairs(value) do
                if type(index) ~= 'number'
                    or index ~= math.floor(index)
                    or index < 1
                    or index > #value
                    or type(entry) ~= 'string'
                    or #entry > 15
                then
                    return nil
                end
                local a, b, c, d = entry:match('^(%d+)%.(%d+)%.(%d+)%.(%d+)$')
                if not a then return nil end
                for _, octet in ipairs({ a, b, c, d }) do
                    if #octet > 3 or (#octet > 1 and octet:sub(1, 1) == '0') or tonumber(octet) > 255 then
                        return nil
                    end
                end
                entries = entries + 1
                copied[index] = entry
            end
            if entries ~= #value then return nil end
            clean[key] = copied
        else
            return nil
        end
        seen = seen + 1
    end
    if seen < 16 or seen > 29 then return nil end
    if clean.WailsConnectionLogs == nil then clean.WailsConnectionLogs = true end
    if clean.AutoClientLoader == nil then clean.AutoClientLoader = false end
    if clean.DevMode == nil then clean.DevMode = false end
    if clean.AutoUpdate == nil then clean.AutoUpdate = true end
    if clean.AntiSteamBan == nil then clean.AntiSteamBan = false end
    if clean.AntiNewDiscordAccount == nil then clean.AntiNewDiscordAccount = false end
    if clean.BanHologram == nil then clean.BanHologram = true end
    if clean.AntiESP == nil then clean.AntiESP = false end
    if clean.ClientLoaderBlacklist == nil then clean.ClientLoaderBlacklist = {} end
    for key in pairs(booleanKeys) do
        if clean[key] == nil then return nil end
    end
    if clean.BanDuration == nil
        or clean.BanMessage == nil
        or clean.CommandPrefix == nil
        or clean.IgnoredScripts == nil
    then
        return nil
    end
    return clean
end
function WailsSessionSecurityPrivate.validateLegacyDetectionPolicy(policy) LPH_ATTRIBUTES(PRESET(FAST))
    if type(policy) ~= 'table' then return nil end
    local schema = {
        ClientReviveEvent = 'string', IgnoredEvents = 'stringList',
        IgnoredExecutionPatterns = 'stringList', AddonWeapons = 'stringList',
        BlackListedWeapons = 'stringList', WhiteListedProjectiles = 'stringList',
        ProjectilesLimitIn5Seconds = 'number', ProjectileWindowMs = 'number',
        LogProjectileSpawnsToConsole = 'boolean', BlackListedVehicles = 'stringList',
        WhiteListedVehicles = 'stringList', VehiclesLimitIn5Seconds = 'number',
        VehicleWindowMs = 'number', DeleteVehicleOnDestroy = 'boolean', NoCarKill = 'boolean',
        LogVehicleSpawnsToConsole = 'boolean', BlackListedPeds = 'stringList',
        WhiteListedPeds = 'stringList', PedsLimitIn5Seconds = 'number', PedWindowMs = 'number',
        DisableNPCPopulation = 'boolean', LogPedSpawnsToConsole = 'boolean',
        BlackListedObjects = 'stringList', WhiteListedObjects = 'stringList',
        ObjectsLimitIn5Seconds = 'number', ObjectWindowMs = 'number',
        LogObjectSpawnsToConsole = 'boolean', BlackListedExplosions = 'numberList',
        ExplosionsLimitIn5Seconds = 'number', ExplosionWindowMs = 'number',
        CancelAllExplosions = 'boolean', CancelAllFires = 'boolean',
        LogExplosionSpawnsToConsole = 'boolean', WhiteListedParticles = 'stringList',
        MaxParticleScale = 'number', LogParticleSpawnsToConsole = 'boolean',
        SuspiciousDropReasons = 'stringList', ChatPayloadFragments = 'stringList',
        BlackListedAnimations = 'stringList', AllowedPedModels = 'stringList',
        LuaMenuWhitelist = 'stringList', VehicleSpeedToleranceKmh = 'number',
        FreeCamWhitelist = 'stringList',
    }
    local additiveKeys = { BlackListedAnimations = true, AllowedPedModels = true,
        LuaMenuWhitelist = true, VehicleSpeedToleranceKmh = true, FreeCamWhitelist = true }
    local absentAdditiveKeys = 0
    for key in pairs(additiveKeys) do
        if rawget(policy, key) == nil then absentAdditiveKeys = absentAdditiveKeys + 1 end
    end
    local clean, seen = {}, 0
    for key, value in pairs(policy) do
        local expected = schema[key]
        if not expected then return nil end
        if key == 'FreeCamWhitelist' then
            if type(value) ~= 'table' or #value > 512 then return nil end
            for _, entry in pairs(value) do
                if type(entry) ~= 'string' or #entry > 128
                    or not entry:match('^[a-zA-Z0-9_%.%-]+:[a-zA-Z0-9_]+$') then return nil end
            end
        end
        if key == 'LuaMenuWhitelist' then
            if type(value) ~= 'table' or #value > 512 then return nil end
            for _, entry in pairs(value) do
                if type(entry) ~= 'string' or #entry > 128
                    or not entry:match('^[a-zA-Z0-9_%.:/%-]+$') then return nil end
            end
        end
        if key == 'VehicleSpeedToleranceKmh' then
            if type(value) ~= 'number' or value ~= math.floor(value)
                or value < -1 or value > 500 then return nil end
            clean[key] = value
        elseif expected == 'boolean' then
            if type(value) ~= 'boolean' then return nil end
            clean[key] = value
        elseif expected == 'number' then
            if type(value) ~= 'number' or value < 0 or value > 600000 then return nil end
            if (key:match('LimitIn5Seconds$') or key:match('WindowMs$')) and value < 1 then return nil end
            clean[key] = value
        elseif expected == 'string' then
            if type(value) ~= 'string' or #value > 256 then return nil end
            clean[key] = value
        else
            if type(value) ~= 'table' or #value > 512 then return nil end
            local copied, entries = {}, 0
            for index, entry in pairs(value) do
                if type(index) ~= 'number' or index ~= math.floor(index)
                    or index < 1 or index > #value
                    or (expected == 'stringList' and (type(entry) ~= 'string' or #entry < 1 or #entry > 128))
                    or (expected == 'numberList' and (type(entry) ~= 'number' or entry ~= math.floor(entry)
                        or entry < -2147483648 or entry > 4294967295))
                then
                    return nil
                end
                entries = entries + 1
                copied[index] = entry
            end
            if entries ~= #value then return nil end
            clean[key] = copied
        end
        seen = seen + 1
    end
    local expectedCount = 0
    for key in pairs(schema) do
        expectedCount = expectedCount + 1
        if clean[key] == nil and not additiveKeys[key] then return nil end
    end
    for key in pairs(additiveKeys) do
        if clean[key] == nil then
            clean[key] = key == 'VehicleSpeedToleranceKmh' and -1 or {}
        end
    end
    return seen == expectedCount - absentAdditiveKeys and clean or nil
end
function WailsSessionSecurityPrivate.legacyDetectionPolicyCompatible(config, policy)
    if type(config) ~= 'table' or type(policy) ~= 'table' then return false end
    local requirements = {
        WeaponBlacklist = 'BlackListedWeapons',
        ProjectileWhitelist = 'WhiteListedProjectiles',
        VehicleBlacklist = 'BlackListedVehicles',
        VehicleWhitelist = 'WhiteListedVehicles',
        PedBlacklist = 'BlackListedPeds',
        PedWhitelist = 'WhiteListedPeds',
        ObjectBlacklist = 'BlackListedObjects',
        ObjectWhitelist = 'WhiteListedObjects',
        ExplosionBlacklist = 'BlackListedExplosions',
        ParticleWhitelist = 'WhiteListedParticles',
        ForcedAnimationBlock = 'BlackListedAnimations',
    }
    for toggle, listKey in pairs(requirements) do
        if config[toggle] == true then
            local values = policy[listKey]
            if type(values) ~= 'table' or #values == 0 then return false end
        end
    end
    return true
end

function WailsSessionSecurityPrivate.disabledLegacyDetectionPolicyFallback()
    return {
        ClientReviveEvent = '', IgnoredEvents = {}, IgnoredExecutionPatterns = {}, AddonWeapons = {},
        BlackListedWeapons = {}, WhiteListedProjectiles = {}, ProjectilesLimitIn5Seconds = 8,
        ProjectileWindowMs = 5000, LogProjectileSpawnsToConsole = false, BlackListedVehicles = {},
        WhiteListedVehicles = {}, VehiclesLimitIn5Seconds = 10, VehicleWindowMs = 5000,
        DeleteVehicleOnDestroy = false, NoCarKill = false, LogVehicleSpawnsToConsole = false,
        BlackListedPeds = {}, WhiteListedPeds = {}, PedsLimitIn5Seconds = 10, PedWindowMs = 5000,
        DisableNPCPopulation = false, LogPedSpawnsToConsole = false, BlackListedObjects = {},
        WhiteListedObjects = {}, ObjectsLimitIn5Seconds = 15, ObjectWindowMs = 5000,
        LogObjectSpawnsToConsole = false, BlackListedExplosions = {}, ExplosionsLimitIn5Seconds = 5,
        ExplosionWindowMs = 5000, CancelAllExplosions = false, CancelAllFires = false,
        LogExplosionSpawnsToConsole = false, WhiteListedParticles = {}, MaxParticleScale = 10,
        LogParticleSpawnsToConsole = false, SuspiciousDropReasons = {}, ChatPayloadFragments = {},
        BlackListedAnimations = {}, AllowedPedModels = {},
        LuaMenuWhitelist = {}, VehicleSpeedToleranceKmh = -1,
        FreeCamWhitelist = {},
    }
end
function WailsSessionSecurityPrivate.recordDetectionConfigSnapshot(config, revision)
    if type(config) ~= 'table' or type(revision) ~= 'number' then return end
    local now = GetGameTimer()
    local history = WailsSessionSecurityPrivate.detectionConfigHistory
    local snapshot = {}
    for key, value in pairs(config) do snapshot[key] = value end
    for index = #history, 1, -1 do
        if WailsSessionSecurityPrivate.timerReached(now, history[index].expiresAt) then
            table.remove(history, index)
        end
    end
    history[#history + 1] = {
        revision = revision,
        config = snapshot,
        expiresAt = now + WailsSessionSecurityPrivate.detectionConfigHistoryTtlMs,
    }
    while #history > WailsSessionSecurityPrivate.detectionConfigHistoryMax do
        table.remove(history, 1)
    end
end
function WailsSessionSecurityPrivate.resolveDetectionConfig(revision, currentConfig)
    if revision == WailsSessionSecurityPrivate.detectionConfigRevision then
        return currentConfig
    end
    local now = GetGameTimer()
    local history = WailsSessionSecurityPrivate.detectionConfigHistory
    for index = #history, 1, -1 do
        local entry = history[index]
        if WailsSessionSecurityPrivate.timerReached(now, entry.expiresAt) then
            table.remove(history, index)
        elseif entry.revision == revision then
            return entry.config
        end
    end
    return nil
end
WailsSessionSecurityPrivate.bytesToHex = (function()
    local byteToHexPair = {}
    for byteValue = 0, 255 do
        byteToHexPair[string.char(byteValue)] = ('%02x'):format(byteValue)
    end
    return function(value) LPH_ATTRIBUTES(PRESET(FAST))
        if type(value) ~= 'string' then return nil end
        local encoded, replaced = value:gsub('.', byteToHexPair)
        if replaced ~= #value or #encoded ~= replaced * 2 then return nil end
        return encoded
    end
end)()
local transportWatch = {}
local heartbeatKeyBatches = {}
local heartbeatCounters = {}
local heartbeatLastCounterAt = {}
local heartbeatLastSeenAt = {}
local heartbeatMissPending = {}
local receivedDetectionReportIds = {}
local heartbeatLiveStateCounters = {}
local secureLiveStateCounters = {}
local heartbeatWebrtcProbes = {}
local CLIENT_HEARTBEAT_MISS_THRESHOLD_MS = 12000
local CLIENT_HEARTBEAT_CHECK_INTERVAL_MS = 2000
-- only the divisor of the counter budget, not the client send interval
local HEARTBEAT_SEND_INTERVAL_MS = 2000
local HEARTBEAT_COUNTER_JUMP_SLACK = 4
local HEARTBEAT_COUNTER_INITIAL_MAX = 8
local HEARTBEAT_KEY_REFILL_THRESHOLD = 60
local HEARTBEAT_KEY_REFILL_EVENT = 'wails:heartbeat:key-refill'
local HEARTBEAT_READY_EVENT = 'wails:heartbeat:ready'
WailsSessionSecurityPrivate.heartbeatNowEvent = 'wails:heartbeat:now'
local REQUIRED_HEARTBEAT_SUCCESSES = 3
WailsSessionSecurityPrivate.admissionLoopLimits = { failureWindowMs = 900000, failureThreshold = 8, cooldownMs = 600000 }
WailsSessionSecurityPrivate.admissionFailureLog = {}
local crossChannelLiveness = {}
local CROSS_CHANNEL_REQUIRED_SUCCESSES = 4
local CROSS_CHANNEL_LIVE_STATE_FRESHNESS_MS = 3500
WailsSessionSecurityPrivate.heartbeatMonitorLastCheckAt = GetGameTimer()
local clientLiveState = {}
local pendingEvidenceCaptures = {}
local detectionConfig = {}
Wails.RuntimeSettings = {}
local gameplayProofEnabled = false

function WailsSessionSecurityPrivate.matchesCurrentPublicSession(
    src,
    token,
    transportSessionId,
    transportSessionEpoch
) LPH_ATTRIBUTES(PRESET(FAST))
    local state = transportWatch[src]
    return state ~= nil
        and state.banning ~= true
        and type(token) == 'string'
        and token == sessionTokens[src]
        and type(transportSessionId) == 'string'
        and transportSessionId == state.transportSessionId
        and type(transportSessionEpoch) == 'number'
        and transportSessionEpoch == math.floor(transportSessionEpoch)
        and transportSessionEpoch == state.transportSessionEpoch
        and state.connectionEpoch == WailsSessionSecurityPrivate.connectionEpochs[src]
end
function WailsSessionSecurityPrivate.boundedPublicDiagnostic(value, maxLength)
    if type(value) ~= 'string' then return '<invalid>' end
    value = value:sub(1, maxLength)
    return (value:gsub('[%z\r\n]', '?'))
end

function WailsSessionSecurityPrivate.pushDetectionConfig(target)
    if not target or not sessionTokens[target] then return end
    TriggerClientEvent(
        'wails:detection-config:update',
        target,
        sessionTokens[target],
        WailsSessionSecurityPrivate.detectionConfigRevision,
        detectionConfig,
        WailsSessionSecurityPrivate.legacyDetectionPolicy,
        WailsSessionSecurityPrivate.devMode == true
    )
end
function WailsSessionSecurityPrivate.pushGameplayProof(target)
    if not target or not sessionTokens[target] then return end
    TriggerClientEvent(
        'wails:gameplay-proof:update',
        target,
        sessionTokens[target],
        WailsSessionSecurityPrivate.gameplayProofRevision,
        gameplayProofEnabled
    )
end
function WailsSessionSecurityPrivate.pushActionGrant(target, action, durationMs, revision, grant)
    if not target or not sessionTokens[target] then return false end
    TriggerClientEvent(
        'wails:action-grant:update',
        target,
        sessionTokens[target],
        revision,
        action,
        durationMs,
        grant and grant.remainingUses or 0,
        grant and grant.nativeName or nil,
        grant and grant.detail or nil,
        grant and grant.resource or nil
    )
    return true
end
function WailsSessionSecurityPrivate.pushInstalledWeaponUpdate(target, nativeName, detail, resource)
    if not target or not sessionTokens[target] then return false end
    if nativeName == 'GiveDelayedWeaponToPed' then nativeName = 'GiveWeaponToPed' end
    if nativeName ~= 'GiveWeaponToPed' and nativeName ~= 'RemoveWeaponFromPed'
        and nativeName ~= 'RemoveAllPedWeapons'
    then
        return false
    end
    pcall(WailsSessionSecurityPrivate.recordWeaponAttribution, target, nativeName, detail, resource)
    TriggerClientEvent(
        'wails:installed-weapon:update',
        target,
        sessionTokens[target],
        nativeName,
        detail,
        resource
    )
    return true
end
function WailsSessionSecurityPrivate.buildStartedResourceCatalog()
    local P = WailsSessionSecurityPrivate
    local total, cached = GetNumResources(), P.startedResourceCatalogCache
    if cached ~= nil and cached.generation == P.startedResourceGeneration and cached.total == total
        and P.timerElapsed(GetGameTimer(), cached.at) < P.startedResourceCatalogMaxAgeMs
    then
        return cached.resources
    end
    local resources = {}
    local count = math.min(total, 2048)
    for index = 0, count - 1 do
        local name = GetResourceByFindIndex(index)
        if type(name) == 'string' and #name >= 1 and #name <= 128 and not name:find('%c')
            and GetResourceState(name) == 'started'
        then
            resources[#resources + 1] = name
        end
    end
    table.sort(resources)
    P.startedResourceCatalogCache = {
        generation = P.startedResourceGeneration, total = total, at = GetGameTimer(), resources = resources,
    }
    return resources
end
function WailsSessionSecurityPrivate.pushResourceCatalog(target, catalog)
    if not target or not sessionTokens[target] then return false end
    TriggerClientEvent(
        'wails:resource-catalog:update',
        target,
        sessionTokens[target],
        catalog or WailsSessionSecurityPrivate.buildStartedResourceCatalog()
    )
    return true
end
function WailsSessionSecurityPrivate.hasActionGrant(target, action)
    local txStates = WailsSessionSecurityPrivate.txAdminStates
    if txStates and txStates[target] ~= nil and WailsSessionSecurityPrivate.txAdminGrants(target, action) then
        return true
    end
    local state = WailsSessionSecurityPrivate.actionGrants[target]
    if not state
        or state.connectionEpoch ~= WailsSessionSecurityPrivate.connectionEpochs[target]
        or WailsSessionSecurityPrivate.allowedActionGrants[action] ~= true
    then
        return false
    end
    local grant = state.actions[action]
    if type(grant) ~= 'table' or type(grant.expiresAt) ~= 'number'
        or type(grant.remainingUses) ~= 'number' or grant.remainingUses < 1
    then
        return false
    end
    if type(grant.resource) == 'string' and grant.resource ~= ''
        and not WailsSessionSecurityPrivate.isInstalledIntegrationResource(grant.resource)
    then
        state.actions[action] = nil
        return false
    end
    if WailsSessionSecurityPrivate.timerReached(GetGameTimer(), grant.expiresAt) then
        state.actions[action] = nil
        return false
    end
    grant.remainingUses = grant.remainingUses - 1
    if grant.remainingUses <= 0 then state.actions[action] = nil end
    return true
end
function WailsSessionSecurityPrivate.evaluateInstalledPersistentState(rule, detail)
    if type(rule) ~= 'table' then return nil end
    local entityNetId = nil
    if rule.scope == 'vehicle' then
        if type(detail) ~= 'table' then return nil end
        entityNetId = tonumber(detail.entityNetId)
        if not entityNetId or entityNetId ~= math.floor(entityNetId) or entityNetId <= 0 then return nil end
        detail = detail.value
    end
    local mode = rule.mode
    if mode == 'never' then return false, entityNetId end
    if mode == 'always' then return true, entityNetId end
    if mode == 'true-toggle' then
        local toggle = type(detail) == 'table' and detail.toggle or detail
        return toggle == true or toggle == 1, entityNetId
    end
    if mode == 'false-toggle' then return detail == false or detail == 0, entityNetId end
    if mode == 'low-alpha' then
        return type(detail) == 'number' and detail >= 0 and detail < 180, entityNetId
    end
    if mode == 'combat-proofs' then
        return type(detail) == 'table'
            and (detail.bulletProof == true or detail.bulletProof == 1
                or detail.meleeProof == true or detail.meleeProof == 1), entityNetId
    end
    if mode == 'speed-modifier' then
        return type(detail) == 'number' and math.abs(detail) > 1.25, entityNetId
    end
    if mode == 'gravity' then
        return type(detail) == 'number' and (detail < 1.0 or detail > 20.0), entityNetId
    end
    if mode == 'weapon-modifier' then
        return type(detail) == 'table' and type(detail.value) == 'number' and detail.value > 1.1, entityNetId
    end
    if mode == 'voice-range' then
        return type(detail) == 'number' and detail >= 20 and detail < 3e38, entityNetId
    end
    return nil
end
function WailsSessionSecurityPrivate.recordInstalledPersistentState(target, nativeName, detail, resource)
    local rule = WailsSessionSecurityPrivate.installedPersistentNativeRules[nativeName]
    if type(rule) ~= 'table' or type(resource) ~= 'string' then return false end
    local active, entityNetId = WailsSessionSecurityPrivate.evaluateInstalledPersistentState(rule, detail)
    if type(active) ~= 'boolean' then return false end
    local epoch = WailsSessionSecurityPrivate.ensureConnectionEpoch(target)
    local state = WailsSessionSecurityPrivate.installedPersistentStates[target]
    if not state or state.connectionEpoch ~= epoch then
        state = { connectionEpoch = epoch, natives = {} }
        WailsSessionSecurityPrivate.installedPersistentStates[target] = state
    end
    for existingNative, entry in pairs(state.natives) do
        if type(entry) == 'table' and entry.resource == resource and entry.group == rule.group then
            state.natives[existingNative] = nil
        end
    end
    if active then
        state.natives[nativeName] = {
            detection = rule.detection,
            group = rule.group,
            resource = resource,
            scope = rule.scope,
            entityNetId = entityNetId,
        }
    else
        state.natives[nativeName] = nil
    end
    pcall(WailsSessionSecurityPrivate.noteScriptAction, target, 'server-state', resource, nativeName,
        rule.detection, active and 'held' or 'released')
    return true
end
function WailsSessionSecurityPrivate.currentPlayerVehicleNetworkId(target)
    local ped = GetPlayerPed(target)
    if not ped or ped == 0 then return nil end
    local vehicle = GetVehiclePedIsIn(ped, false)
    if not vehicle or vehicle == 0 then return nil end
    local ok, networkId = pcall(NetworkGetNetworkIdFromEntity, vehicle)
    networkId = ok and tonumber(networkId) or nil
    if not networkId or networkId <= 0 then return nil end
    return networkId
end
function WailsSessionSecurityPrivate.hasInstalledPersistentDetection(target, detectionType)
    local state = WailsSessionSecurityPrivate.installedPersistentStates[target]
    if not state or state.connectionEpoch ~= WailsSessionSecurityPrivate.connectionEpochs[target] then
        return false
    end
    for nativeName, entry in pairs(state.natives) do
        if type(entry) ~= 'table' or type(entry.resource) ~= 'string'
            or not WailsSessionSecurityPrivate.isInstalledIntegrationResource(entry.resource)
            or GetResourceState(entry.resource) ~= 'started'
        then
            state.natives[nativeName] = nil
        elseif entry.detection == detectionType then
            if entry.scope ~= 'vehicle' then return true end
            local currentNetworkId = WailsSessionSecurityPrivate.currentPlayerVehicleNetworkId(target)
            if currentNetworkId and currentNetworkId == entry.entityNetId then return true end
        end
    end
    return false
end
function WailsSessionSecurityPrivate.hasClientReportActionWindow(target, detectionType, reason) LPH_ATTRIBUTES(PRESET(FAST))
    if WailsSessionSecurityPrivate.hasInstalledPersistentDetection(target, detectionType) then
        return true
    end
    local categories = WailsSessionSecurityPrivate.clientReportActionCategories[detectionType]
    if type(categories) ~= 'table' then return false end
    local txStates = WailsSessionSecurityPrivate.txAdminStates
    if txStates then
        if txStates[target] ~= nil then
            for action in pairs(categories) do
                if WailsSessionSecurityPrivate.txAdminGrants(target, action) then return true end
            end
        end
        if detectionType == 'AntiVehicleModifications'
            and WailsSessionSecurityPrivate.txAdminBoostedVehicle(target)
        then
            return true
        end
        if detectionType == 'AntiFreeCam' and txStates[target] ~= nil
            and WailsSessionSecurityPrivate.txAdminExcusesFreeCam(target)
        then
            return true
        end
    end
    local windows = WailsSessionSecurityPrivate.clientReportActionWindows[target]
    if type(windows) == 'table' then
        local now = GetGameTimer()
        local epoch = WailsSessionSecurityPrivate.connectionEpochs[target]
        for action in pairs(categories) do
            local window = windows[action]
            if type(window) == 'table'
                and window.connectionEpoch == epoch
                and type(window.expiresAt) == 'number'
            then
                if not WailsSessionSecurityPrivate.timerReached(now, window.expiresAt) then
                    return true
                end
                windows[action] = nil
            end
        end
    end
    return detectionType == 'AntiTeleportInVehicle' and type(reason) == 'string'
        and WailsSessionSecurityPrivate.consumeVehicleReportWitness(target, detectionType, reason)
end
WailsSessionSecurityPrivate.allowedPedModelCache = { policy = nil, set = {} }
function WailsSessionSecurityPrivate.isAllowedPedModel(hash)
    if type(hash) ~= 'number' or hash ~= math.floor(hash) then return false, nil end
    local policy = WailsSessionSecurityPrivate.legacyDetectionPolicy
    local cache = WailsSessionSecurityPrivate.allowedPedModelCache
    if cache.policy ~= policy then
        local set = {}
        for _, seedName in ipairs({ 'mp_m_freemode_01', 'mp_f_freemode_01' }) do
            local seedOk, seedHash = pcall(GetHashKey, seedName)
            if seedOk and type(seedHash) == 'number' then
                if seedHash < 0 then seedHash = seedHash + 4294967296 end
                set[seedHash] = seedName
            end
        end
        local values = type(policy) == 'table' and policy.AllowedPedModels or nil
        if type(values) == 'table' then
            for index = 1, #values do
                local entry = values[index]
                local resolved = nil
                if type(entry) == 'number' then
                    resolved = entry
                elseif type(entry) == 'string' and #entry > 0 then
                    local numeric = tonumber(entry)
                    if numeric and numeric == math.floor(numeric)
                        and numeric >= -2147483648 and numeric <= 4294967295
                    then
                        resolved = numeric
                    else
                        local hashOk, hashed = pcall(GetHashKey, entry)
                        if hashOk and type(hashed) == 'number' then resolved = hashed end
                    end
                end
                if type(resolved) == 'number' and resolved == math.floor(resolved) then
                    if resolved < 0 then resolved = resolved + 4294967296 end
                    if resolved >= 0 and resolved <= 4294967295 and set[resolved] == nil then
                        set[resolved] = entry
                    end
                end
            end
        end
        cache = { policy = policy, set = set }
        WailsSessionSecurityPrivate.allowedPedModelCache = cache
    end
    local normalized = hash
    if normalized < 0 then normalized = normalized + 4294967296 end
    local matched = cache.set[normalized]
    return matched ~= nil, matched
end
function WailsSessionSecurityPrivate.pedModelReportSuppressed(target)
    local pedOk, ped = trustedPcall(GetPlayerPed, target)
    if pedOk and type(ped) == 'number' and ped ~= 0 then
        local modelOk, model = trustedPcall(GetEntityModel, ped)
        if modelOk and type(model) == 'number' and model ~= 0 then
            local allowed, entry = WailsSessionSecurityPrivate.isAllowedPedModel(model)
            if allowed then
                return true, ('server-observed model %s is allowlisted (%s)'):format(
                    tostring(model),
                    tostring(entry)
                )
            end
        end
    end
    if WailsSessionSecurityPrivate.consumeClientAppearanceWitness(target) then
        return true, 'an instrumented resource announced SetPlayerModel'
    end
    return false, nil
end
function WailsSessionSecurityPrivate.movementWitnessDestination(detail)
    if type(detail) ~= 'table' then return nil end
    local x, y, z = tonumber(detail.x), tonumber(detail.y), tonumber(detail.z)
    if not x or not y or not z then return nil end
    for _, value in ipairs({ x, y, z }) do
        if value ~= value or value < -50000 or value > 50000 then return nil end
    end
    return { x = x, y = y, z = z }
end
WailsSessionSecurityPrivate.movementRebaseSequence = 0
function WailsSessionSecurityPrivate.pushMovementRebase(target, detail)
    local P = WailsSessionSecurityPrivate
    local token = sessionTokens[target]
    local destination = token and P.movementWitnessDestination(detail)
    if not destination then return false end
    local pedOk, ped = trustedPcall(GetPlayerPed, target)
    if not pedOk or type(ped) ~= 'number' or ped == 0 then return false end
    local netOk, netId = trustedPcall(NetworkGetNetworkIdFromEntity, ped)
    if not netOk or type(netId) ~= 'number' or netId ~= math.floor(netId) or netId < 1 or netId > 65535 then
        return false
    end
    P.movementRebaseSequence = P.movementRebaseSequence + 1
    TriggerClientEvent('wails:movement-rebase', target, token, P.movementRebaseSequence,
        netId, destination.x, destination.y, destination.z)
    return true
end
function WailsSessionSecurityPrivate.recordClientMovementWitness(target, originResource, detail, nativeName)
    local epoch = WailsSessionSecurityPrivate.connectionEpochs[target]
    if epoch == nil then return false end
    local destination = WailsSessionSecurityPrivate.movementWitnessDestination(detail)
    if not destination then
        logPlayerDev(target, 'movement witness refused: no valid destination')
        return false
    end
    local now = GetGameTimer()
    local state = WailsSessionSecurityPrivate.clientMovementWitnesses[target]
    if type(state) ~= 'table' or state.connectionEpoch ~= epoch
        or WailsSessionSecurityPrivate.timerElapsed(now, state.windowStartedAt)
            >= WailsSessionSecurityPrivate.clientMovementWitnessWindowMs
    then
        state = { connectionEpoch = epoch, windowStartedAt = now, spent = 0 }
        WailsSessionSecurityPrivate.clientMovementWitnesses[target] = state
    end
    state.expiresAt = (now + WailsSessionSecurityPrivate.clientMovementWitnessTtlMs)
        % WailsSessionSecurityPrivate.timerModulus
    state.resource = type(originResource) == 'string' and originResource:sub(1, 128) or nil
    state.recordedAt = now
    destination.at = now
    local destinations = state.destinations or {}
    destination.resource = originResource
    destination.nativeName = nativeName
    local vehicleNetId = detail.vehicleNetId
    if type(vehicleNetId) == 'number' and vehicleNetId == math.floor(vehicleNetId)
        and vehicleNetId >= 1 and vehicleNetId <= 65535
    then
        destination.vehicleNetId = vehicleNetId
    end
    destinations[#destinations + 1] = destination
    while #destinations > WailsSessionSecurityPrivate.clientMovementWitnessDestinations do
        table.remove(destinations, 1)
    end
    state.destinations = destinations
    return true
end
function WailsSessionSecurityPrivate.movementWitnessCovers(state, position, withinMs)
    local P = WailsSessionSecurityPrivate
    if type(state.destinations) ~= 'table' or position == nil then return false, nil end
    local x, y = tonumber(position.x), tonumber(position.y)
    if not x or not y then return false, nil end
    local now, nearest = GetGameTimer(), nil
    for _, destination in ipairs(state.destinations) do
        if P.timerElapsed(now, destination.at) <= withinMs then
            local dx, dy = destination.x - x, destination.y - y
            local distance = math.sqrt(dx * dx + dy * dy)
            if distance <= P.clientMovementWitnessRadius then return true, distance end
            if not nearest or distance < nearest then nearest = distance end
        end
    end
    return false, nearest
end
function WailsSessionSecurityPrivate.clientMovementWitnessRecent(target, withinMs, position)
    local P = WailsSessionSecurityPrivate
    local state = P.clientMovementWitnesses[target]
    if type(state) ~= 'table' or state.connectionEpoch ~= P.connectionEpochs[target]
        or type(state.recordedAt) ~= 'number'
        or P.timerElapsed(GetGameTimer(), state.recordedAt) > withinMs
        or not P.movementWitnessCovers(state, position, withinMs)
    then
        return false
    end
    return type(state.resource) ~= 'string' or P.isInstalledIntegrationResource(state.resource)
end
function WailsSessionSecurityPrivate.consumeVehicleReportWitness(target, detectionType, reason)
    if detectionType ~= 'AntiTeleportInVehicle' then return false end
    local entry = reason:find('(V66)', 1, true) ~= nil
    if not entry and not reason:find('(V125)', 1, true) then return false end
    local P = WailsSessionSecurityPrivate
    local state = P.clientMovementWitnesses[target]
    local now = GetGameTimer()
    if not state or state.connectionEpoch ~= P.connectionEpochs[target] or type(state.destinations) ~= 'table' then
        return false
    end
    local spent = state.vehicleReportsSpent or 0
    if state.vehicleWindowStartedAt == nil
        or P.timerElapsed(now, state.vehicleWindowStartedAt) >= P.clientMovementWitnessWindowMs
    then
        spent = 0
    end
    if spent >= P.clientMovementWitnessBudget then return false end
    local pedOk, ped = trustedPcall(GetPlayerPed, target)
    if not pedOk or type(ped) ~= 'number' or ped == 0 then return false end
    local vehicleOk, vehicle = trustedPcall(GetVehiclePedIsIn, ped, false)
    if not vehicleOk or type(vehicle) ~= 'number' or vehicle == 0 then return false end
    local netOk, netId = trustedPcall(NetworkGetNetworkIdFromEntity, vehicle)
    local posOk, position = trustedPcall(GetEntityCoords, vehicle)
    if not netOk or not posOk or position == nil then return false end
    for index = #state.destinations, 1, -1 do
        local destination = state.destinations[index]
        local nativeName = destination.nativeName
        local matchingNative = entry and (nativeName == 'TaskWarpPedIntoVehicle' or nativeName == 'SetPedIntoVehicle')
            or not entry and (nativeName == 'SetEntityCoords' or nativeName == 'SetEntityCoordsNoOffset'
                or nativeName == 'SetPedCoordsKeepVehicle')
        if matchingNative and destination.vehicleNetId ~= nil and destination.vehicleNetId == netId
            and not destination.vehicleReportUsed and P.timerElapsed(now, destination.at) < P.clientMovementWitnessTtlMs
            and P.isInstalledIntegrationResource(destination.resource)
        then
            local dx, dy = destination.x - position.x, destination.y - position.y
            if dx * dx + dy * dy <= P.clientMovementWitnessRadius * P.clientMovementWitnessRadius then
                destination.vehicleReportUsed = true
                if spent == 0 then state.vehicleWindowStartedAt = now end
                state.vehicleReportsSpent = spent + 1
                return true
            end
        end
    end
    return false
end
WailsSessionSecurityPrivate.clientSprintWitnesses = {}
function WailsSessionSecurityPrivate.recordClientSprintWitness(target, originResource)
    local P = WailsSessionSecurityPrivate
    local epoch = P.connectionEpochs[target]
    if epoch == nil then return false end
    P.clientSprintWitnesses[target] = {
        connectionEpoch = epoch,
        at = GetGameTimer(),
        resource = type(originResource) == 'string' and originResource:sub(1, 128) or nil,
    }
    return true
end
function WailsSessionSecurityPrivate.clientSprintWitnessRecent(target, withinMs)
    local P = WailsSessionSecurityPrivate
    local state = P.clientSprintWitnesses[target]
    if type(state) ~= 'table' or state.connectionEpoch ~= P.connectionEpochs[target]
        or type(state.at) ~= 'number' or P.timerElapsed(GetGameTimer(), state.at) > withinMs
    then
        return false
    end
    return type(state.resource) ~= 'string' or P.isInstalledIntegrationResource(state.resource)
end
function WailsSessionSecurityPrivate.consumeClientMovementWitness(target, position)
    local function refuse(reason)
        logPlayerDev(target, 'movement witness refused: ' .. reason)
        return false
    end
    local state = WailsSessionSecurityPrivate.clientMovementWitnesses[target]
    if type(state) ~= 'table'
        or state.connectionEpoch ~= WailsSessionSecurityPrivate.connectionEpochs[target]
        or type(state.expiresAt) ~= 'number'
    then
        return refuse('none recorded (teleporting resource is not shared-instrumented, or used a native outside the movement category)')
    end
    local now = GetGameTimer()
    if WailsSessionSecurityPrivate.timerReached(now, state.expiresAt) then
        state.expiresAt = nil
        return refuse(('expired after %dms TTL'):format(
            WailsSessionSecurityPrivate.clientMovementWitnessTtlMs
        ))
    end
    if type(state.resource) == 'string'
        and not WailsSessionSecurityPrivate.isInstalledIntegrationResource(state.resource)
    then
        state.expiresAt = nil
        return refuse('observing resource ' .. tostring(state.resource) .. ' is no longer instrumented')
    end
    if WailsSessionSecurityPrivate.timerElapsed(now, state.windowStartedAt)
        >= WailsSessionSecurityPrivate.clientMovementWitnessWindowMs
    then
        state.windowStartedAt = now
        state.spent = 0
    end
    if state.spent >= WailsSessionSecurityPrivate.clientMovementWitnessBudget then
        state.expiresAt = nil
        return refuse(('budget exhausted (%d per %dms)'):format(
            WailsSessionSecurityPrivate.clientMovementWitnessBudget,
            WailsSessionSecurityPrivate.clientMovementWitnessWindowMs
        ))
    end
    local covered, nearest = WailsSessionSecurityPrivate.movementWitnessCovers(
        state, position, WailsSessionSecurityPrivate.clientMovementWitnessTtlMs
    )
    if not covered then
        return refuse(nearest and ('landed %.0fm from the announced destination'):format(nearest)
            or 'no announced destination')
    end
    state.spent = state.spent + 1
    state.expiresAt = nil
    logPlayerDev(target, ('movement witness consumed (%d/%d in window, from %s)'):format(
        state.spent,
        WailsSessionSecurityPrivate.clientMovementWitnessBudget,
        tostring(state.resource or 'unknown')
    ))
    return true
end
function WailsSessionSecurityPrivate.recordClientAppearanceWitness(target, originResource)
    local epoch = WailsSessionSecurityPrivate.connectionEpochs[target]
    if epoch == nil then return false end
    local now = GetGameTimer()
    local state = WailsSessionSecurityPrivate.clientAppearanceWitnesses[target]
    if type(state) ~= 'table' or state.connectionEpoch ~= epoch
        or WailsSessionSecurityPrivate.timerElapsed(now, state.windowStartedAt)
            >= WailsSessionSecurityPrivate.clientAppearanceWitnessWindowMs
    then
        state = { connectionEpoch = epoch, windowStartedAt = now, spent = 0 }
        WailsSessionSecurityPrivate.clientAppearanceWitnesses[target] = state
    end
    state.expiresAt = (now + WailsSessionSecurityPrivate.clientAppearanceWitnessTtlMs)
        % WailsSessionSecurityPrivate.timerModulus
    state.resource = type(originResource) == 'string' and originResource:sub(1, 128) or nil
    return true
end
function WailsSessionSecurityPrivate.consumeClientAppearanceWitness(target)
    local function refuse(reason)
        logPlayerDev(target, 'appearance witness refused: ' .. reason)
        return false
    end
    local state = WailsSessionSecurityPrivate.clientAppearanceWitnesses[target]
    if type(state) ~= 'table'
        or state.connectionEpoch ~= WailsSessionSecurityPrivate.connectionEpochs[target]
        or type(state.expiresAt) ~= 'number'
    then
        return refuse('none recorded (the resource changing the ped model is not shared-instrumented)')
    end
    local now = GetGameTimer()
    if WailsSessionSecurityPrivate.timerReached(now, state.expiresAt) then
        state.expiresAt = nil
        return refuse(('expired after %dms TTL'):format(
            WailsSessionSecurityPrivate.clientAppearanceWitnessTtlMs
        ))
    end
    if type(state.resource) == 'string'
        and not WailsSessionSecurityPrivate.isInstalledIntegrationResource(state.resource)
    then
        state.expiresAt = nil
        return refuse('observing resource ' .. tostring(state.resource) .. ' is no longer instrumented')
    end
    if WailsSessionSecurityPrivate.timerElapsed(now, state.windowStartedAt)
        >= WailsSessionSecurityPrivate.clientAppearanceWitnessWindowMs
    then
        state.windowStartedAt = now
        state.spent = 0
    end
    if state.spent >= WailsSessionSecurityPrivate.clientAppearanceWitnessBudget then
        state.expiresAt = nil
        return refuse(('budget exhausted (%d per %dms)'):format(
            WailsSessionSecurityPrivate.clientAppearanceWitnessBudget,
            WailsSessionSecurityPrivate.clientAppearanceWitnessWindowMs
        ))
    end
    state.spent = state.spent + 1
    state.expiresAt = nil
    logPlayerDev(target, ('appearance witness consumed (%d/%d in window, from %s)'):format(
        state.spent,
        WailsSessionSecurityPrivate.clientAppearanceWitnessBudget,
        tostring(state.resource or 'unknown')
    ))
    return true
end
WailsSessionSecurityPrivate.reviveWitnesses = {}
WailsSessionSecurityPrivate.reviveGate = {
    kvp = 'wails:revive:witnessedAt', maxAgeSeconds = 7 * 86400, rewriteSeconds = 3600,
    lastSeen = nil, loaded = false,
}
function WailsSessionSecurityPrivate.reviveGateLastSeen()
    local gate = WailsSessionSecurityPrivate.reviveGate
    if not gate.loaded then
        gate.loaded = true
        local ok, stored = pcall(GetResourceKvpInt, gate.kvp)
        if ok and type(stored) == 'number' and stored > 0 then gate.lastSeen = stored end
    end
    return gate.lastSeen
end
function WailsSessionSecurityPrivate.noteRevivePathWitnessed()
    local gate = WailsSessionSecurityPrivate.reviveGate
    local now = os.time()
    local last = WailsSessionSecurityPrivate.reviveGateLastSeen()
    if last and now >= last and now - last < gate.rewriteSeconds then return end
    gate.lastSeen = now
    pcall(SetResourceKvpInt, gate.kvp, now)
end
function WailsSessionSecurityPrivate.reviveGateOpen()
    local last = WailsSessionSecurityPrivate.reviveGateLastSeen()
    local now = os.time()
    return last ~= nil and now >= last and now - last <= WailsSessionSecurityPrivate.reviveGate.maxAgeSeconds
end
function WailsSessionSecurityPrivate.recordClientHealthRefillWitness(target, originResource, nativeName)
    if nativeName ~= 'SetEntityHealth' and nativeName ~= 'ResurrectPed'
        and nativeName ~= 'ReviveInjuredPed' and nativeName ~= 'NetworkResurrectLocalPlayer'
    then
        return false
    end
    local epoch = WailsSessionSecurityPrivate.connectionEpochs[target]
    if epoch == nil then return false end
    local now = GetGameTimer()
    if nativeName ~= 'SetEntityHealth' then
        WailsSessionSecurityPrivate.reviveWitnesses[target] = { at = now, connectionEpoch = epoch }
        WailsSessionSecurityPrivate.noteRevivePathWitnessed()
    end
    local state = WailsSessionSecurityPrivate.clientHealthRefillWitnesses[target]
    if type(state) ~= 'table' or state.connectionEpoch ~= epoch
        or WailsSessionSecurityPrivate.timerElapsed(now, state.windowStartedAt)
            >= WailsSessionSecurityPrivate.clientHealthRefillWitnessWindowMs
    then
        state = { connectionEpoch = epoch, windowStartedAt = now, spent = 0 }
        WailsSessionSecurityPrivate.clientHealthRefillWitnesses[target] = state
    end
    state.expiresAt = (now + WailsSessionSecurityPrivate.clientHealthRefillWitnessTtlMs)
        % WailsSessionSecurityPrivate.timerModulus
    state.resource = type(originResource) == 'string' and originResource:sub(1, 128) or nil
    return true
end
function WailsSessionSecurityPrivate.consumeClientHealthRefillWitness(target)
    local function refuse(reason)
        logPlayerDev(target, 'health refill witness refused: ' .. reason)
        return false
    end
    local state = WailsSessionSecurityPrivate.clientHealthRefillWitnesses[target]
    if type(state) ~= 'table'
        or state.connectionEpoch ~= WailsSessionSecurityPrivate.connectionEpochs[target]
        or type(state.expiresAt) ~= 'number'
    then
        return refuse('none recorded for this connection')
    end
    local now = GetGameTimer()
    if WailsSessionSecurityPrivate.timerReached(now, state.expiresAt) then
        state.expiresAt = nil
        return refuse('expired')
    end
    if not WailsSessionSecurityPrivate.isInstalledIntegrationResource(state.resource) then
        state.expiresAt = nil
        return refuse('observing resource is no longer instrumented')
    end
    if WailsSessionSecurityPrivate.timerElapsed(now, state.windowStartedAt)
        >= WailsSessionSecurityPrivate.clientHealthRefillWitnessWindowMs
    then
        state.windowStartedAt = now
        state.spent = 0
    end
    if state.spent >= WailsSessionSecurityPrivate.clientHealthRefillWitnessBudget then
        state.expiresAt = nil
        return refuse('budget exhausted')
    end
    state.spent = state.spent + 1
    state.expiresAt = nil
    logPlayerDev(target, ('health refill witness consumed (%d/%d in window, from %s)'):format(
        state.spent,
        WailsSessionSecurityPrivate.clientHealthRefillWitnessBudget,
        state.resource
    ))
    return true
end
WailsSessionSecurityPrivate.clientWeaponWitnesses = {}
WailsSessionSecurityPrivate.announcedWeaponAttributionResources = {}
WailsSessionSecurityPrivate.strictWeaponAttributionResolved = nil
function WailsSessionSecurityPrivate.strictWeaponAttribution()
    local cached = WailsSessionSecurityPrivate.strictWeaponAttributionResolved
    if cached ~= nil then return cached end
    local ok, allowed = pcall(
        IsPrincipalAceAllowed,
        'resource.' .. resourceName,
        'wails.strict.weapon-attribution'
    )
    local strict = ok and allowed == true
    WailsSessionSecurityPrivate.strictWeaponAttributionResolved = strict
    if strict then
        print('^0[^1Wails^0] Strict weapon attribution is ON: client observations no longer attribute weapons. '
            .. 'Loadouts must use exports.Wails:AttributeWeapon(serverId, weaponHash).')
    end
    return strict
end
WailsSessionSecurityPrivate.clientWeaponWitnessBudget = 24
WailsSessionSecurityPrivate.clientWeaponWitnessWindowMs = 60000
function WailsSessionSecurityPrivate.recordClientWeaponWitness(target, originResource, detail)
    local epoch = WailsSessionSecurityPrivate.connectionEpochs[target]
    if epoch == nil then return false end
    if type(detail) == 'string' then
        if #detail < 1 or #detail > 96 or detail:find('[%z\r\n]') then return false end
    elseif type(detail) == 'number' then
        if detail ~= detail or detail ~= math.floor(detail)
            or detail < -2147483648 or detail > 4294967295
        then
            return false
        end
    else
        return false
    end
    if WailsSessionSecurityPrivate.strictWeaponAttribution() then
        return false
    end
    local now = GetGameTimer()
    local state = WailsSessionSecurityPrivate.clientWeaponWitnesses[target]
    if type(state) ~= 'table' or state.connectionEpoch ~= epoch
        or WailsSessionSecurityPrivate.timerElapsed(now, state.windowStartedAt)
            >= WailsSessionSecurityPrivate.clientWeaponWitnessWindowMs
    then
        state = { connectionEpoch = epoch, windowStartedAt = now, spent = 0 }
        WailsSessionSecurityPrivate.clientWeaponWitnesses[target] = state
    end
    if state.spent >= WailsSessionSecurityPrivate.clientWeaponWitnessBudget then
        if not state.budgetAnnounced then
            state.budgetAnnounced = true
            WailsSessionSecurityPrivate.emitPanelLog(
                'warning',
                'Weapon attribution',
                ('%s exhausted the weapon attribution budget for %s (%d per %dms); further weapons are unattributed'):format(
                    tostring(originResource),
                    tostring(GetPlayerName(target) or ('#' .. tostring(target))),
                    WailsSessionSecurityPrivate.clientWeaponWitnessBudget,
                    WailsSessionSecurityPrivate.clientWeaponWitnessWindowMs
                )
            )
        end
        logPlayerDev(target, ('weapon witness refused: budget exhausted (%d per %dms)'):format(
            WailsSessionSecurityPrivate.clientWeaponWitnessBudget,
            WailsSessionSecurityPrivate.clientWeaponWitnessWindowMs
        ))
        return false
    end
    state.spent = state.spent + 1
    if type(originResource) == 'string' and originResource ~= ''
        and not WailsSessionSecurityPrivate.announcedWeaponAttributionResources[originResource]
    then
        WailsSessionSecurityPrivate.announcedWeaponAttributionResources[originResource] = true
        WailsSessionSecurityPrivate.emitPanelLog(
            'info',
            'Weapon attribution',
            ('Resource %s attributes weapons for players; what it hands over is exempt from AntiWeaponSpawner'):format(
                tostring(originResource)
            )
        )
    end
    logPlayerDev(target, ('weapon attributed to client observation from %s (%d/%d in window): %s'):format(
        tostring(originResource),
        state.spent,
        WailsSessionSecurityPrivate.clientWeaponWitnessBudget,
        tostring(detail)
    ))
    return WailsSessionSecurityPrivate.pushInstalledWeaponUpdate(
        target,
        'GiveWeaponToPed',
        detail,
        originResource
    )
end

-- BEGIN weapon attribution mirror
WailsSessionSecurityPrivate.weaponMirrorLimits = { maxHashes = 128 }
WailsSessionSecurityPrivate.weaponAttributionMirror = {}
WailsSessionSecurityPrivate.weaponAttributionSeenAt = nil
function WailsSessionSecurityPrivate.normalizeWeaponHash(value) LPH_ATTRIBUTES(VM(NONE))
    if type(value) ~= 'number' or value ~= value or value ~= math.floor(value)
        or value < -2147483648 or value > 4294967295
    then
        return nil
    end
    return value % 4294967296
end
function WailsSessionSecurityPrivate.normalizeWeaponAttributionDetail(detail)
    if type(detail) == 'string' then
        if #detail < 1 or #detail > 96 or detail:find('[%z\r\n]') then return nil end
        local hashOk, hash = pcall(GetHashKey, detail)
        if not hashOk then return nil end
        detail = hash
    end
    return WailsSessionSecurityPrivate.normalizeWeaponHash(detail)
end
function WailsSessionSecurityPrivate.recordWeaponAttribution(target, nativeName, detail, resource)
    local epoch = WailsSessionSecurityPrivate.connectionEpochs[target]
    if epoch == nil or type(resource) ~= 'string' or resource == '' then return false end
    local state = WailsSessionSecurityPrivate.weaponAttributionMirror[target]
    if type(state) ~= 'table' or state.connectionEpoch ~= epoch then
        state = { connectionEpoch = epoch, owners = {}, count = 0 }
        WailsSessionSecurityPrivate.weaponAttributionMirror[target] = state
    end
    if nativeName == 'RemoveAllPedWeapons' then
        for hash, owners in pairs(state.owners) do
            if owners[resource] then
                owners[resource] = nil
                if next(owners) == nil then
                    state.owners[hash] = nil
                    state.count = state.count - 1
                end
            end
        end
        return true
    end
    local hash = WailsSessionSecurityPrivate.normalizeWeaponAttributionDetail(detail)
    if hash == nil then return false end
    local owners = state.owners[hash]
    if nativeName == 'RemoveWeaponFromPed' then
        if owners then
            owners[resource] = nil
            if next(owners) == nil then
                state.owners[hash] = nil
                state.count = state.count - 1
            end
        end
        return true
    end
    if nativeName ~= 'GiveWeaponToPed' then return false end
    if owners == nil then
        if state.count >= WailsSessionSecurityPrivate.weaponMirrorLimits.maxHashes then return false end
        owners = {}
        state.owners[hash] = owners
        state.count = state.count + 1
    end
    owners[resource] = true
    state.lastGiveAt = GetGameTimer()
    if resource ~= resourceName then
        WailsSessionSecurityPrivate.weaponAttributionSeenAt = GetGameTimer()
    end
    return true
end
function WailsSessionSecurityPrivate.weaponAttributedFor(target, hash)
    local state = WailsSessionSecurityPrivate.weaponAttributionMirror[target]
    if type(state) ~= 'table' or state.connectionEpoch ~= WailsSessionSecurityPrivate.connectionEpochs[target] then
        return false
    end
    local owners = state.owners[hash]
    if type(owners) ~= 'table' then return false end
    for resource in pairs(owners) do
        local resourceState
        if resource == resourceName then
            resourceState = WailsSessionSecurityPrivate.weaponAttributionSeenAt == nil and 'started' or nil
        else
            resourceState = GetResourceState(resource)
        end
        if resourceState == 'started' or resourceState == 'starting' then return true end
        owners[resource] = nil
    end
    state.owners[hash] = nil
    state.count = state.count - 1
    return false
end
-- END weapon attribution mirror

-- BEGIN script action trail
WailsSessionSecurityPrivate.actionTrails = {}
WailsSessionSecurityPrivate.actionTrailLimits = { entries = 32, contextMs = 15000, shown = 8, resources = 4 }
function WailsSessionSecurityPrivate.cleanTrailText(value, limit)
    if type(value) == 'number' then value = ('%.0f'):format(value) end
    if type(value) ~= 'string' or value == '' then return '-' end
    return (value:sub(1, limit):gsub('[^%w_.:%-]', '?'))
end
function WailsSessionSecurityPrivate.noteScriptAction(target, origin, resource, nativeName, category, outcome)
    local P = WailsSessionSecurityPrivate
    target = tonumber(target)
    local epoch = target and P.connectionEpochs[target]
    if not epoch then return false end
    local trail = P.actionTrails[target]
    if type(trail) ~= 'table' or trail.connectionEpoch ~= epoch then
        trail = { connectionEpoch = epoch, entries = {}, cursor = 0 }
        P.actionTrails[target] = trail
    end
    local now = GetGameTimer()
    origin = P.cleanTrailText(origin, 16)
    resource = P.cleanTrailText(resource, 64)
    nativeName = P.cleanTrailText(nativeName, 64)
    category = P.cleanTrailText(category, 32)
    outcome = P.cleanTrailText(outcome, 32)
    local newest = trail.entries[trail.cursor]
    if newest and newest.origin == origin and newest.resource == resource and newest.native == nativeName
        and newest.category == category and newest.outcome == outcome
    then
        newest.at = now
        newest.count = newest.count + 1
        return true
    end
    trail.cursor = trail.cursor % P.actionTrailLimits.entries + 1
    trail.entries[trail.cursor] = {
        at = now, origin = origin, resource = resource, native = nativeName,
        category = category, outcome = outcome, count = 1,
    }
    return true
end
function WailsSessionSecurityPrivate.banScriptContext(src, detectionType)
    local P = WailsSessionSecurityPrivate
    local limits = P.actionTrailLimits
    local now = GetGameTimer()
    local categories = P.clientReportActionCategories[detectionType]
    local details, resources, seen = {}, {}, {}
    local trail = P.actionTrails[src]
    if type(trail) == 'table' and trail.connectionEpoch == P.connectionEpochs[src] then
        local index = trail.cursor
        for _ = 1, limits.entries do
            local entry = trail.entries[index]
            if not entry then break end
            local age = P.timerElapsed(now, entry.at)
            if age > limits.contextMs then break end
            if type(categories) ~= 'table' or categories[entry.category] == true or entry.origin == 'txadmin' then
                if #details < limits.shown then
                    details[#details + 1] = ('%.1fs %s %s %s %s %s x%d'):format(
                        age / 1000, entry.origin, entry.resource, entry.native, entry.category,
                        entry.outcome, entry.count
                    )
                end
                local label = entry.origin == 'txadmin' and ('txAdmin (' .. entry.native .. ')')
                    or (entry.resource .. ' (' .. entry.category .. ')')
                if entry.resource ~= '-' and not seen[label] and #resources < limits.resources then
                    seen[label] = true
                    resources[#resources + 1] = label
                end
            end
            index = index - 1
            if index < 1 then index = limits.entries end
        end
    end
    local txText = P.describeTxAdminState and P.describeTxAdminState(src, now) or nil
    if #details == 0 and not txText then return nil, nil end
    local detail = (#details > 0 and table.concat(details, '; ') or 'no script action')
        .. (txText and (' | txadmin=' .. txText) or '')
    return detail, #resources > 0 and table.concat(resources, ', ') or nil
end
function WailsSessionSecurityPrivate.logBanScriptContext(src, detectionType)
    local P = WailsSessionSecurityPrivate
    local detail, summary = P.banScriptContext(src, detectionType)
    logPlayerDev(src, ('script context at ban: type=%s %s'):format(tostring(detectionType), detail or 'none'))
    local trail = P.actionTrails[src]
    local now = GetGameTimer()
    if summary and type(trail) == 'table'
        and (not trail.contextAt or P.timerElapsed(now, trail.contextAt) >= 10000)
    then
        trail.contextAt = now
        P.emitPanelLog('info', 'Ban context', ('Before the %s action against %s, these scripts acted on the player: %s'):format(
            P.cleanTrailText(detectionType, 48),
            P.boundedPublicDiagnostic(GetPlayerName(src) or ('#' .. tostring(src)), 48),
            summary
        ))
    end
end
-- END script action trail

-- BEGIN txAdmin bridge
WailsSessionSecurityPrivate.ENFORCE_TXADMIN_BRIDGE = true
WailsSessionSecurityPrivate.cancelledHits = {}
WailsSessionSecurityPrivate.cancelledHitWindowMs = 3000
function WailsSessionSecurityPrivate.recordCancelledHit(sender, hitGlobalId)
    local P = WailsSessionSecurityPrivate
    sender = tonumber(sender)
    if not sender or sender ~= math.floor(sender) or sender <= 0 or GetPlayerName(sender) == nil
        or type(hitGlobalId) ~= 'number' or hitGlobalId ~= math.floor(hitGlobalId)
        or hitGlobalId <= 0 or hitGlobalId > 65535
    then
        return false
    end
    local entityOk, entity = pcall(NetworkGetEntityFromNetworkId, hitGlobalId)
    if not entityOk or type(entity) ~= 'number' or entity == 0 then return false end
    local playerOk, isPlayer = pcall(IsPedAPlayer, entity)
    if not playerOk or not (isPlayer == true or isPlayer == 1) then return false end
    local ownerOk, target = pcall(NetworkGetEntityOwner, entity)
    if not ownerOk or type(target) ~= 'number' or target <= 0 then return false end
    local epoch = P.connectionEpochs[target]
    if epoch == nil then return false end
    local entry = P.cancelledHits[target]
    if type(entry) ~= 'table' or entry.connectionEpoch ~= epoch then
        entry = { connectionEpoch = epoch, senders = {}, count = 0 }
        P.cancelledHits[target] = entry
    end
    if entry.senders[sender] == nil then
        if entry.count >= 64 then entry.senders, entry.count = {}, 0 end
        entry.count = entry.count + 1
    end
    entry.senders[sender] = GetGameTimer()
    return true
end
function WailsSessionSecurityPrivate.hitCancelledElsewhere(target, sender, sinceAt)
    local P = WailsSessionSecurityPrivate
    if sinceAt == nil then
        if type(WasEventCanceled) ~= 'function' then return false end
        local cancelledOk, cancelled = pcall(WasEventCanceled)
        return cancelledOk and (cancelled == true or cancelled == 1)
    end
    local entry = P.cancelledHits[target]
    if type(entry) ~= 'table' or entry.connectionEpoch ~= P.connectionEpochs[target] then return false end
    local at = entry.senders[sender]
    if type(at) ~= 'number' then return false end
    local delta = P.timerDelta(at, sinceAt)
    return delta >= -100 and delta <= P.cancelledHitWindowMs
end
WailsSessionSecurityPrivate.txAdminStates = {}
WailsSessionSecurityPrivate.txAdminBoostedVehicles = {}
WailsSessionSecurityPrivate.txAdminBoostedCount = 0
WailsSessionSecurityPrivate.txAdminUnknownActions = {}
WailsSessionSecurityPrivate.txAdminLimits = {
    fallTrailMs = 30000, modeTrailMs = 3000, teleportMs = 8000, healMs = 8000, repairMs = 5000, deleteMs = 8000,
    spectateTrailMs = 8000, spectateSanityMs = 30000, spectateCheckMs = 2000, spectateMaxMs = 3600000,
    freeCamTrailMs = 30000, maxBoosted = 256,
}
WailsSessionSecurityPrivate.txAdminModeActions = {
    noclip = { movement = true, protection = true, appearance = true, camera = true, vehicle = true },
    godmode = { protection = true },
    superjump = { movement = true, stamina = true },
    spectate = { movement = true, appearance = true, camera = true },
    fall = { movement = true, protection = true, appearance = true, vehicle = true },
}
WailsSessionSecurityPrivate.txAdminKnownActions = {
    playerModeChanged = true, teleportCoords = true, teleportWaypoint = true, teleportPlayer = true,
    summonPlayer = true, healSelf = true, healPlayer = true, vehicleRepair = true, vehicleBoost = true,
    spectatePlayer = true, deleteVehicle = true,
    healAll = false, announcement = false, clearArea = false, showPlayerIDs = false,
    freezePlayer = false, drunkEffect = false, setOnFire = false, wildAttack = false, spawnVehicle = false,
}
function WailsSessionSecurityPrivate.txAdminState(target)
    local P = WailsSessionSecurityPrivate
    local epoch = P.connectionEpochs[target]
    if not epoch then return nil end
    local state = P.txAdminStates[target]
    if type(state) ~= 'table' or state.connectionEpoch ~= epoch then
        state = { connectionEpoch = epoch, windows = {} }
        P.txAdminStates[target] = state
    end
    return state
end
function WailsSessionSecurityPrivate.txAdminTrail(state, modeKey, durationMs, now)
    local P = WailsSessionSecurityPrivate
    local actions = {}
    for action in pairs(P.txAdminModeActions[modeKey]) do actions[action] = true end
    local untilAt = (now + durationMs) % P.timerModulus
    if state.trailUntil and not P.timerReached(now, state.trailUntil) then
        for action in pairs(state.trailActions) do actions[action] = true end
        if P.timerDelta(state.trailUntil, untilAt) > 0 then untilAt = state.trailUntil end
    end
    state.trailActions = actions
    state.trailUntil = untilAt
end
function WailsSessionSecurityPrivate.txAdminWindow(target, action, durationMs)
    local P = WailsSessionSecurityPrivate
    target = tonumber(target)
    if not target or target ~= math.floor(target) or target <= 0 or GetPlayerName(target) == nil then return false end
    local state = P.txAdminState(target)
    if not state then return false end
    state.windows[action] = (GetGameTimer() + durationMs) % P.timerModulus
    return true
end
function WailsSessionSecurityPrivate.txAdminEndSpectate(target, reason)
    local P = WailsSessionSecurityPrivate
    local state = P.txAdminStates[target]
    if type(state) ~= 'table' or not state.spectateSince then return false end
    state.spectateSince = nil
    state.spectateCheckedAt = nil
    P.txAdminTrail(state, 'spectate', P.txAdminLimits.spectateTrailMs, GetGameTimer())
    P.txAdminFreeCamTrail(state, GetGameTimer())
    pcall(P.noteScriptAction, target, 'txadmin', 'monitor', 'spectateEnd', reason, 'released')
    logPlayerDev(target, 'txAdmin spectate holder released: ' .. tostring(reason))
    return true
end
function WailsSessionSecurityPrivate.txAdminGrants(target, action) LPH_ATTRIBUTES(PRESET(FAST))
    local P = WailsSessionSecurityPrivate
    local state = P.txAdminStates[target]
    if state == nil then return false end
    if state.connectionEpoch ~= P.connectionEpochs[target] then
        P.txAdminStates[target] = nil
        return false
    end
    local now = GetGameTimer()
    local modes = P.txAdminModeActions
    local granted = state.mode ~= nil and modes[state.mode][action] == true
    if not granted and state.trailUntil then
        if P.timerReached(now, state.trailUntil) then
            state.trailUntil = nil
            state.trailActions = nil
        else
            granted = state.trailActions[action] == true
        end
    end
    if state.spectateSince then
        local limits = P.txAdminLimits
        local age = P.timerElapsed(now, state.spectateSince)
        if age > limits.spectateMaxMs then
            P.txAdminEndSpectate(target, 'timeout')
        elseif age > limits.spectateSanityMs
            and P.timerElapsed(now, state.spectateCheckedAt or state.spectateSince) >= limits.spectateCheckMs
        then
            state.spectateCheckedAt = now
            local ped = GetPlayerPed(target)
            local visibleOk, visible = pcall(IsEntityVisible, ped)
            if visibleOk and (visible == true or visible == 1) then
                P.txAdminEndSpectate(target, 'visible')
            end
        end
        if not granted then
            granted = state.spectateSince ~= nil and modes.spectate[action] == true
                or state.trailUntil ~= nil and state.trailActions[action] == true
        end
    end
    if not granted then
        local untilAt = state.windows[action]
        if untilAt then
            if P.timerReached(now, untilAt) then
                state.windows[action] = nil
            else
                granted = true
            end
        end
    end
    if granted and P.ENFORCE_TXADMIN_BRIDGE ~= true then
        if not state.shadowLoggedAt or P.timerElapsed(now, state.shadowLoggedAt) >= 10000 then
            state.shadowLoggedAt = now
            logPlayerDev(target, ('txAdmin bridge would excuse %s (not enforced)'):format(tostring(action)))
        end
        return false
    end
    return granted
end
function WailsSessionSecurityPrivate.txAdminFreeCamTrail(state, now)
    local P = WailsSessionSecurityPrivate
    local untilAt = (now + P.txAdminLimits.freeCamTrailMs) % P.timerModulus
    if state.freeCamUntil and not P.timerReached(now, state.freeCamUntil)
        and P.timerDelta(state.freeCamUntil, untilAt) > 0
    then
        untilAt = state.freeCamUntil
    end
    state.freeCamUntil = untilAt
end
function WailsSessionSecurityPrivate.txAdminExcusesFreeCam(target) LPH_ATTRIBUTES(PRESET(FAST))
    local P = WailsSessionSecurityPrivate
    local state = P.txAdminStates[target]
    if type(state) ~= 'table' or state.connectionEpoch ~= P.connectionEpochs[target]
        or not state.freeCamUntil
    then
        return false
    end
    if P.timerReached(GetGameTimer(), state.freeCamUntil) then
        state.freeCamUntil = nil
        return false
    end
    return P.ENFORCE_TXADMIN_BRIDGE == true
end
function WailsSessionSecurityPrivate.txAdminBoostedVehicle(target)
    local P = WailsSessionSecurityPrivate
    if P.txAdminBoostedCount < 1 or P.ENFORCE_TXADMIN_BRIDGE ~= true then return false end
    local netId = P.currentPlayerVehicleNetworkId(target)
    local model = netId and P.txAdminBoostedVehicles[netId]
    if not model then return false end
    local entityOk, entity = pcall(NetworkGetEntityFromNetworkId, netId)
    local modelOk, current = pcall(GetEntityModel, entityOk and entity or 0)
    if modelOk and current == model then return true end
    P.txAdminBoostedVehicles[netId] = nil
    P.txAdminBoostedCount = P.txAdminBoostedCount - 1
    return false
end
function WailsSessionSecurityPrivate.describeTxAdminState(target, now)
    local P = WailsSessionSecurityPrivate
    local state = P.txAdminStates[target]
    if type(state) ~= 'table' or state.connectionEpoch ~= P.connectionEpochs[target] then return nil end
    local parts = {}
    if state.mode then parts[#parts + 1] = 'mode:' .. state.mode end
    if state.spectateSince then
        parts[#parts + 1] = ('spectate:%.0fs'):format(P.timerElapsed(now, state.spectateSince) / 1000)
    end
    if state.trailUntil and not P.timerReached(now, state.trailUntil) then
        parts[#parts + 1] = ('trail:%.0fs'):format(P.timerDelta(state.trailUntil, now) / 1000)
    end
    for action, untilAt in pairs(state.windows) do
        if not P.timerReached(now, untilAt) then
            parts[#parts + 1] = ('%s:%.0fs'):format(action, P.timerDelta(untilAt, now) / 1000)
        end
    end
    table.sort(parts)
    return #parts > 0 and table.concat(parts, ',') or nil
end
function WailsSessionSecurityPrivate.handleTxAdminMenuAction(target, action, allowed, data)
    local P = WailsSessionSecurityPrivate
    target = tonumber(target)
    if not target or target ~= math.floor(target) or target <= 0 or GetPlayerName(target) == nil
        or type(action) ~= 'string' or #action < 1 or #action > 32
    then
        return false
    end
    local acts = P.txAdminKnownActions[action]
    local detail = (type(data) == 'string' or type(data) == 'number') and data or '-'
    pcall(P.noteScriptAction, target, 'txadmin', 'monitor', action, detail, allowed == true and 'allowed' or 'denied')
    if acts == nil then
        if not P.txAdminUnknownActions[action] and P.cleanTrailText(action, 32) == action then
            P.txAdminUnknownActions[action] = true
            logPlayerDev(target, 'txAdmin bridge saw an unknown menu action: ' .. action)
        end
        return false
    end
    if acts ~= true or allowed ~= true then return false end
    local limits = P.txAdminLimits
    local now = GetGameTimer()
    if action == 'playerModeChanged' then
        if data ~= 'noclip' and data ~= 'godmode' and data ~= 'superjump' and data ~= 'none' then return false end
        local state = P.txAdminState(target)
        if not state then return false end
        local previous = state.mode
        if previous == 'noclip' and data ~= 'noclip' then
            P.txAdminTrail(state, 'fall', limits.fallTrailMs, now)
            P.txAdminFreeCamTrail(state, now)
        elseif previous and previous ~= data then
            P.txAdminTrail(state, previous, limits.modeTrailMs, now)
        end
        state.mode = data ~= 'none' and data or nil
        logPlayerDev(target, ('txAdmin player mode %s -> %s'):format(tostring(previous or 'none'), data))
    elseif action == 'teleportCoords' or action == 'teleportWaypoint' or action == 'teleportPlayer' then
        -- teleportWaypoint logs the ped 250 ms after the request, before the faded jump: not a destination.
        if P.txAdminWindow(target, 'movement', limits.teleportMs) and P.ENFORCE_TXADMIN_BRIDGE == true
            and action ~= 'teleportWaypoint'
        then
            P.pushMovementRebase(target, data)
        end
    elseif action == 'summonPlayer' then
        if P.txAdminWindow(data, 'movement', limits.teleportMs) then
            pcall(P.noteScriptAction, data, 'txadmin', 'monitor', 'summoned', target, 'allowed')
            if P.ENFORCE_TXADMIN_BRIDGE == true then
                local pedOk, ped = trustedPcall(GetPlayerPed, target)
                if pedOk and type(ped) == 'number' and ped ~= 0 then
                    local coordsOk, coords = trustedPcall(GetEntityCoords, ped)
                    if coordsOk and coords then
                        P.pushMovementRebase(tonumber(data), { x = coords.x, y = coords.y, z = coords.z })
                    end
                end
            end
        end
    elseif action == 'healSelf' then
        P.txAdminWindow(target, 'protection', limits.healMs)
    elseif action == 'healPlayer' then
        if P.txAdminWindow(data, 'protection', limits.healMs) then
            pcall(P.noteScriptAction, data, 'txadmin', 'monitor', 'healed', target, 'allowed')
        end
    elseif action == 'vehicleRepair' then
        P.txAdminWindow(target, 'vehicle', limits.repairMs)
    elseif action == 'deleteVehicle' then
        -- Its own key, not a grant category: only the vehicle removal lane asks for it.
        P.txAdminWindow(target, 'vehicle-delete', limits.deleteMs)
    elseif action == 'vehicleBoost' then
        local netId = P.currentPlayerVehicleNetworkId(target)
        local entityOk, entity = pcall(NetworkGetEntityFromNetworkId, netId or 0)
        local modelOk, model = pcall(GetEntityModel, entityOk and entity or 0)
        if netId and modelOk and type(model) == 'number' and model ~= 0 then
            if P.txAdminBoostedCount >= limits.maxBoosted then
                P.txAdminBoostedVehicles = {}
                P.txAdminBoostedCount = 0
            end
            if not P.txAdminBoostedVehicles[netId] then P.txAdminBoostedCount = P.txAdminBoostedCount + 1 end
            P.txAdminBoostedVehicles[netId] = model
        end
    elseif action == 'spectatePlayer' then
        local state = P.txAdminState(target)
        if not state then return false end
        state.spectateSince = now
        state.spectateCheckedAt = now
    end
    return true
end
function WailsSessionSecurityPrivate.handleTxAdminHealAll()
    local P = WailsSessionSecurityPrivate
    for _, player in ipairs(GetPlayers()) do
        P.txAdminWindow(player, 'protection', P.txAdminLimits.healMs)
    end
end
function WailsSessionSecurityPrivate.clearTxAdminStates()
    WailsSessionSecurityPrivate.txAdminStates = {}
end
-- END txAdmin bridge

function WailsSessionSecurityPrivate.isAlwaysOnClientReport(detectionType)
    return type(detectionType) == 'string'
        and WailsSessionSecurityPrivate.alwaysOnClientReportTypes[detectionType] == true
end

-- BEGIN client holder mirror
WailsSessionSecurityPrivate.ENFORCE_HOLDER_MIRROR = true
WailsSessionSecurityPrivate.clientHolderMirror = {}
WailsSessionSecurityPrivate.clientHolderLimits = {
    entries = 24, ttlMs = 180000, trailMs = 3000, quietHandsMs = 10000, shadowLogMs = 10000,
}
WailsSessionSecurityPrivate.clientHolderGroups = {
    invincible = 'protection', undamageable = 'protection', ['combat-proofs'] = 'protection',
    visibility = 'appearance', spectator = 'camera', camera = 'camera',
    frozen = 'movement', ['collision-off'] = 'movement', superjump = 'movement',
    ['player-damage'] = 'weapon', ['vehicle-invincible'] = 'vehicle',
}
WailsSessionSecurityPrivate.clientHolderVehicleGroups = { ['vehicle-invincible'] = true }
WailsSessionSecurityPrivate.clientHolderLanes = {
    ['replicated-invincible'] = { groups = { invincible = true, undamageable = true }, quietHands = true },
    ['invincible-v2'] = {
        groups = { invincible = true, undamageable = true, ['combat-proofs'] = true }, quietHands = true,
    },
    ['replicated-superjump'] = { groups = { superjump = true } },
    ['replicated-damage-modifier'] = { groups = { ['player-damage'] = true } },
    ['replicated-freecam'] = { groups = { spectator = true, camera = true } },
    ['replicated-invisible'] = { groups = { visibility = true, spectator = true }, unarmed = true },
    ['slow-noclip-frozen'] = { groups = { frozen = true } },
    ['slow-noclip-collision'] = { groups = { ['collision-off'] = true } },
    ['vehicle-godmode'] = { groups = { ['vehicle-invincible'] = true }, vehicle = true },
}

function WailsSessionSecurityPrivate.clientHolderLive(entry, now)
    local P = WailsSessionSecurityPrivate
    local limits = P.clientHolderLimits
    if entry.releasedAt ~= nil then
        return P.timerElapsed(now, entry.releasedAt) <= limits.trailMs
    end
    return P.timerElapsed(now, entry.seenAt) <= limits.ttlMs
end

function WailsSessionSecurityPrivate.noteClientHolder(src, body)
    local P = WailsSessionSecurityPrivate
    local epoch = P.connectionEpochs[src]
    if epoch == nil or type(body) ~= 'table' then return false end
    local resource, group, active, netId = body.resource, body.group, body.active, body.netId
    local pedNetId = body.pedNetId
    local category = type(group) == 'string' and P.clientHolderGroups[group] or nil
    if type(resource) ~= 'string' or #resource < 1 or #resource > 64 or resource:find('[^%w_.%-]')
        or category == nil or type(active) ~= 'boolean'
    then
        return false
    end
    if P.clientHolderVehicleGroups[group] == true then
        if type(netId) ~= 'number' or netId ~= math.floor(netId) or netId < 1 or netId > 65535 then
            return false
        end
    else
        netId = 0
    end
    if pedNetId ~= nil and ((group ~= 'invincible' and group ~= 'undamageable')
        or type(pedNetId) ~= 'number' or pedNetId ~= math.floor(pedNetId) or pedNetId < 1 or pedNetId > 65535)
    then
        return false
    end
    local now = GetGameTimer()
    local mirror = P.clientHolderMirror[src]
    if type(mirror) ~= 'table' or mirror.connectionEpoch ~= epoch then
        mirror = { connectionEpoch = epoch, holders = {}, count = 0 }
        P.clientHolderMirror[src] = mirror
    end
    local key = resource .. '\0' .. group .. '\0' .. ('%.0f'):format(netId)
    if pedNetId ~= nil then key = key .. '\0' .. ('%.0f'):format(pedNetId) end
    local entry = mirror.holders[key]
    if not active then
        if entry ~= nil and entry.releasedAt == nil then
            entry.releasedAt = now
            pcall(P.noteScriptAction, src, 'client-holder', resource, group, category, 'released')
            logPlayerDev(src, ('client holder released: %s by %s'):format(group, resource))
        end
        return true
    end
    if not P.isInstalledIntegrationResource(resource) then
        pcall(P.noteScriptAction, src, 'client-holder', resource, group, category, 'not-integrated')
        return false
    end
    if entry == nil then
        if mirror.count >= P.clientHolderLimits.entries then
            for staleKey, stale in pairs(mirror.holders) do
                if not P.clientHolderLive(stale, now) then
                    mirror.holders[staleKey] = nil
                    mirror.count = mirror.count - 1
                end
            end
            if mirror.count >= P.clientHolderLimits.entries then
                pcall(P.noteScriptAction, src, 'client-holder', resource, group, category, 'budget')
                return false
            end
        end
        entry = { resource = resource, group = group, netId = netId, pedNetId = pedNetId }
        mirror.holders[key] = entry
        mirror.count = mirror.count + 1
    end
    if entry.seenAt == nil or entry.releasedAt ~= nil then
        pcall(P.noteScriptAction, src, 'client-holder', resource, group, category, 'held')
        logPlayerDev(src, ('client holder held: %s by %s'):format(group, resource))
    end
    entry.seenAt = now
    entry.releasedAt = nil
    return true
end

function WailsSessionSecurityPrivate.clientHolderExcuses(target, laneName, now, netId) LPH_ATTRIBUTES(PRESET(FAST))
    local P = WailsSessionSecurityPrivate
    local mirror = P.clientHolderMirror[target]
    if mirror == nil then return false, 'no-mirror' end
    if mirror.connectionEpoch ~= P.connectionEpochs[target] then
        P.clientHolderMirror[target] = nil
        return false, 'stale-connection'
    end
    local lane = P.clientHolderLanes[laneName]
    if lane == nil then return false, 'unknown-lane' end
    now = now or GetGameTimer()
    local held, currentPedNetId, rejection = nil, nil, 'no-matching-holder'
    for key, entry in pairs(mirror.holders) do
        if not P.clientHolderLive(entry, now) then
            mirror.holders[key] = nil
            mirror.count = mirror.count - 1
            if lane.groups[entry.group] == true then rejection = 'expired-holder' end
        elseif held == nil and lane.groups[entry.group] == true
            and (lane.vehicle ~= true or entry.netId == netId)
        then
            if entry.pedNetId ~= nil and currentPedNetId == nil then
                local pedOk, ped = pcall(GetPlayerPed, target)
                local netOk, current = false, nil
                if pedOk and type(ped) == 'number' and ped ~= 0 then
                    netOk, current = pcall(NetworkGetNetworkIdFromEntity, ped)
                end
                currentPedNetId = netOk and current or false
            end
            if entry.pedNetId ~= nil and entry.pedNetId ~= currentPedNetId then
                rejection = 'ped-changed-or-unreadable'
            elseif not P.isInstalledIntegrationResource(entry.resource) then
                rejection = 'resource-unavailable'
            else
                held = entry
            end
        end
    end
    if held == nil then return false, rejection end
    if lane.quietHands == true then
        local incidents = P.cheatIncidents[target]
        if type(incidents) == 'table' then
            local quietMs = P.clientHolderLimits.quietHandsMs
            for index = 1, #incidents do
                local incident = incidents[index]
                if incident.victim ~= nil and P.timerElapsed(now, incident.at) <= quietMs
                    and (laneName ~= 'replicated-invincible' or incident.cancelledDamage ~= true)
                then
                    return false, 'recent-outgoing-incident'
                end
            end
        end
    end
    if lane.unarmed == true then
        local weaponOk, weapon = pcall(GetSelectedPedWeapon, GetPlayerPed(target))
        if weaponOk and type(weapon) == 'number' and weapon % 4294967296 ~= 0
            and weapon % 4294967296 ~= P.unarmedWeaponHash
        then
            return false, 'armed'
        end
    end
    if P.ENFORCE_HOLDER_MIRROR ~= true then
        if not mirror.shadowLoggedAt or P.timerElapsed(now, mirror.shadowLoggedAt) >= P.clientHolderLimits.shadowLogMs then
            mirror.shadowLoggedAt = now
            logPlayerDev(target, ('holder mirror would excuse %s: %s held by %s (not enforced)'):format(
                laneName, held.group, held.resource
            ))
        end
        return false, 'mirror-not-enforced'
    end
    return true
end
-- END client holder mirror

-- BEGIN announced client intents
WailsSessionSecurityPrivate.ENFORCE_FOREIGN_TARGET_INTENTS = true
WailsSessionSecurityPrivate.announcedIntents = {}
WailsSessionSecurityPrivate.announcedIntentLimits = {
    intentMs = 3000, pendingMs = 1500, entries = 8, uses = 16,
    creationMs = 5000, creations = 16, lateCreationMs = 5000,
}
WailsSessionSecurityPrivate.foreignTargetKinds = { tasks = true, ['remove-weapon'] = true, ['give-weapon'] = true }
WailsSessionSecurityPrivate.clientCreationKinds = { vehicle = true, ped = true, object = true }

function WailsSessionSecurityPrivate.announcedIntentState(src)
    local P = WailsSessionSecurityPrivate
    local epoch = P.connectionEpochs[src]
    if epoch == nil then return nil end
    local state = P.announcedIntents[src]
    if type(state) ~= 'table' or state.connectionEpoch ~= epoch then
        state = { connectionEpoch = epoch, intents = {}, pending = {}, creations = {}, verdicts = {} }
        P.announcedIntents[src] = state
    end
    return state
end

function WailsSessionSecurityPrivate.noteForeignTargetIntent(src, state, resource, kind, target)
    local P = WailsSessionSecurityPrivate
    if type(target) ~= 'number' or target ~= math.floor(target) or target < 1 or target > 65535
        or target == src or P.connectionEpochs[target] == nil
    then
        return false
    end
    local now = GetGameTimer()
    local limits = P.announcedIntentLimits
    for index = #state.intents, 1, -1 do
        if P.timerElapsed(now, state.intents[index].at) > limits.intentMs then table.remove(state.intents, index) end
    end
    if #state.intents >= limits.entries then
        pcall(P.noteScriptAction, src, 'client-intent', resource, kind, 'entity', 'budget')
        return false
    end
    state.intents[#state.intents + 1] = { kind = kind, target = target, at = now, resource = resource, uses = 0 }
    -- The net event usually arrives first: a verdict waiting for exactly this intent is withdrawn.
    for index = #state.pending, 1, -1 do
        local pending = state.pending[index]
        if pending.kind == kind and pending.target == target then
            pending.withdrawn = true
            table.remove(state.pending, index)
        end
    end
    pcall(P.noteScriptAction, src, 'client-intent', resource, kind, 'entity', 'announced')
    logPlayerDev(src, ('foreign target intent: %s on player %d by %s'):format(kind, target, resource))
    return true
end

function WailsSessionSecurityPrivate.noteClientCreation(src, state, resource, entityKind, model)
    local P = WailsSessionSecurityPrivate
    if P.clientCreationKinds[entityKind] ~= true or type(model) ~= 'number' or model ~= model
        or model ~= math.floor(model) or math.abs(model) > 4294967295
    then
        return false
    end
    model = model % 4294967296
    local now = GetGameTimer()
    local limits = P.announcedIntentLimits
    for index = #state.creations, 1, -1 do
        if P.timerElapsed(now, state.creations[index].at) > limits.creationMs then table.remove(state.creations, index) end
    end
    for index = #state.verdicts, 1, -1 do
        local verdict = state.verdicts[index]
        local age = P.timerElapsed(now, verdict.at)
        if age > limits.lateCreationMs then
            table.remove(state.verdicts, index)
        elseif verdict.entityKind == entityKind and verdict.model == model then
            table.remove(state.verdicts, index)
            logPlayerDev(src, ('creation witness arrived %d ms late for %s %.0f by %s'):format(
                age, entityKind, model, resource
            ))
            return true
        end
    end
    if #state.creations >= limits.creations then return false end
    state.creations[#state.creations + 1] = { entityKind = entityKind, model = model, at = now, resource = resource }
    return true
end

function WailsSessionSecurityPrivate.noteAnnouncedIntent(src, body)
    local P = WailsSessionSecurityPrivate
    if type(body) ~= 'table' then return false end
    local resource, kind = body.resource, body.kind
    if type(resource) ~= 'string' or #resource < 1 or #resource > 64 or resource:find('[^%w_.%-]')
        or type(kind) ~= 'string'
    then
        return false
    end
    local creation = kind == 'create'
    if not creation and P.foreignTargetKinds[kind] ~= true then return false end
    local state = P.announcedIntentState(src)
    if state == nil then return false end
    if not P.isInstalledIntegrationResource(resource) then
        pcall(P.noteScriptAction, src, 'client-intent', resource, kind, 'entity', 'not-integrated')
        return false
    end
    if creation then return P.noteClientCreation(src, state, resource, body.entity, body.model) end
    return P.noteForeignTargetIntent(src, state, resource, kind, body.target)
end

function WailsSessionSecurityPrivate.consumeForeignTargetIntent(sender, kind, target)
    local P = WailsSessionSecurityPrivate
    local state = P.announcedIntents[sender]
    if state == nil then return false end
    if state.connectionEpoch ~= P.connectionEpochs[sender] then
        P.announcedIntents[sender] = nil
        return false
    end
    local now = GetGameTimer()
    local limits = P.announcedIntentLimits
    for index = #state.intents, 1, -1 do
        local intent = state.intents[index]
        if P.timerElapsed(now, intent.at) > limits.intentMs or intent.uses >= limits.uses then
            table.remove(state.intents, index)
        elseif intent.kind == kind and intent.target == target
            and P.isInstalledIntegrationResource(intent.resource)
        then
            if P.ENFORCE_FOREIGN_TARGET_INTENTS ~= true then
                logPlayerDev(sender, ('foreign target intent would excuse %s on player %d by %s (not enforced)'):format(
                    kind, target, intent.resource
                ))
                return false
            end
            intent.uses = intent.uses + 1
            return true
        end
    end
    return false
end

-- The net event of a foreign-target native reaches the server ahead of the announcement. The event is
-- cancelled at once; the ban waits this long for the announcement and is dropped if it arrives.
function WailsSessionSecurityPrivate.deferForeignTargetVerdict(sender, kind, target, judge)
    local P = WailsSessionSecurityPrivate
    if P.ENFORCE_FOREIGN_TARGET_INTENTS ~= true then return false end
    local state = P.announcedIntentState(sender)
    if state == nil then return false end
    for index = 1, #state.pending do
        local pending = state.pending[index]
        if pending.kind == kind and pending.target == target then return true end
    end
    if #state.pending >= P.announcedIntentLimits.entries then return false end
    local pending = { kind = kind, target = target, epoch = state.connectionEpoch }
    state.pending[#state.pending + 1] = pending
    Citizen.SetTimeout(P.announcedIntentLimits.pendingMs, function()
        if pending.withdrawn == true then return end
        local current = P.announcedIntents[sender]
        if current ~= nil then
            for index = #current.pending, 1, -1 do
                if current.pending[index] == pending then table.remove(current.pending, index) end
            end
        end
        if P.connectionEpochs[sender] ~= pending.epoch then return end
        judge()
    end)
    return true
end

-- Observe only: says whether a client announcement would have explained a spawn verdict. It never changes one.
function WailsSessionSecurityPrivate.shadowClientCreation(sender, entityKind, model)
    local P = WailsSessionSecurityPrivate
    local state = P.announcedIntentState(sender)
    if state == nil or type(model) ~= 'number' then return false end
    model = model % 4294967296
    local now = GetGameTimer()
    local limits = P.announcedIntentLimits
    for index = #state.creations, 1, -1 do
        local creation = state.creations[index]
        if P.timerElapsed(now, creation.at) > limits.creationMs then
            table.remove(state.creations, index)
        elseif creation.entityKind == entityKind and creation.model == model
            and P.isInstalledIntegrationResource(creation.resource)
        then
            table.remove(state.creations, index)
            logPlayerDev(sender, ('creation witness would excuse %s %.0f by %s (not enforced)'):format(
                entityKind, model, creation.resource
            ))
            return true
        end
    end
    if #state.verdicts >= limits.creations then table.remove(state.verdicts, 1) end
    state.verdicts[#state.verdicts + 1] = { entityKind = entityKind, model = model, at = now }
    return false
end
-- END announced client intents

function WailsSessionSecurityPrivate.pushActiveActionGrants(target)
    local state = WailsSessionSecurityPrivate.actionGrants[target]
    if not state or state.connectionEpoch ~= WailsSessionSecurityPrivate.connectionEpochs[target] then return end
    local now = GetGameTimer()
    for action, grant in pairs(state.actions) do
        local remaining = type(grant) == 'table' and type(grant.expiresAt) == 'number'
            and WailsSessionSecurityPrivate.timerDelta(grant.expiresAt, now) or 0
        if remaining > 0 and remaining <= 5000 then
            state.revision = state.revision + 1
            WailsSessionSecurityPrivate.pushActionGrant(target, action, math.floor(remaining), state.revision, grant)
        else
            state.actions[action] = nil
        end
    end
end
function WailsSessionSecurityPrivate.grantPlayerAction(target, action, durationMs, scope)
    target = tonumber(target)
    if not target or GetPlayerName(target) == nil
        or WailsSessionSecurityPrivate.allowedActionGrants[action] ~= true
        or type(durationMs) ~= 'number' or durationMs ~= math.floor(durationMs)
        or durationMs < 0 or durationMs > 5000
    then
        return false
    end
    local epoch = WailsSessionSecurityPrivate.ensureConnectionEpoch(target)
    local state = WailsSessionSecurityPrivate.actionGrants[target]
    if not state or state.connectionEpoch ~= epoch then
        state = { connectionEpoch = epoch, revision = 0, actions = {} }
        WailsSessionSecurityPrivate.actionGrants[target] = state
    end
    state.revision = state.revision + 1
    if durationMs == 0 then
        state.actions[action] = nil
        local reportWindows = WailsSessionSecurityPrivate.clientReportActionWindows[target]
        if reportWindows then reportWindows[action] = nil end
        pcall(WailsSessionSecurityPrivate.noteScriptAction, target, 'grant', '-', '-', action, 'revoked')
    else
        scope = type(scope) == 'table' and scope or {}
        local remainingUses = tonumber(scope.remainingUses) or 1
        if remainingUses ~= math.floor(remainingUses) or remainingUses < 1 or remainingUses > 8 then return false end
        pcall(WailsSessionSecurityPrivate.noteScriptAction, target, 'grant', scope.resource, scope.nativeName,
            action, 'granted')
        local expiresAt = (GetGameTimer() + durationMs) % WailsSessionSecurityPrivate.timerModulus
        state.actions[action] = {
            expiresAt = expiresAt,
            remainingUses = remainingUses,
            nativeName = type(scope.nativeName) == 'string' and scope.nativeName:sub(1, 96) or nil,
            detail = scope.detail,
            resource = type(scope.resource) == 'string' and scope.resource:sub(1, 128) or nil,
        }
        local reportWindows = WailsSessionSecurityPrivate.clientReportActionWindows[target]
        if not reportWindows then
            reportWindows = {}
            WailsSessionSecurityPrivate.clientReportActionWindows[target] = reportWindows
        end
        reportWindows[action] = {
            connectionEpoch = epoch,
            expiresAt = (expiresAt + WailsSessionSecurityPrivate.clientReportDeliveryGraceMs)
                % WailsSessionSecurityPrivate.timerModulus,
        }
    end
    return WailsSessionSecurityPrivate.pushActionGrant(
        target,
        action,
        durationMs,
        state.revision,
        state.actions[action]
    )
end
function WailsSessionSecurityPrivate.normalizeInstalledIntentValue(value)
    if type(value) == 'string' then
        if #value < 1 or #value > 96 or value:find('[%z\r\n]') then return nil end
        local hashOk, hash = trustedPcall(GetHashKey, value)
        if not hashOk then return nil end
        value = hash
    end
    if type(value) ~= 'number' or value ~= value or value ~= math.floor(value)
        or value < -2147483648 or value > 4294967295
    then
        return nil
    end
    return value % WailsSessionSecurityPrivate.timerModulus
end
function WailsSessionSecurityPrivate.recordInstalledEntityIntent(ownerKey, nativeName, value, invokingResource)
    local kind = WailsSessionSecurityPrivate.installedIntentNativeKinds[nativeName]
    local normalizedValue = WailsSessionSecurityPrivate.normalizeInstalledIntentValue(value)
    if kind == nil or normalizedValue == nil then return false end

    ownerKey = tonumber(ownerKey)
    if ownerKey == nil or ownerKey ~= math.floor(ownerKey) or ownerKey < 0 then return false end
    local connectionEpoch = ownerKey == 0 and 0 or WailsSessionSecurityPrivate.connectionEpochs[ownerKey]
    if ownerKey ~= 0 and (connectionEpoch == nil or GetPlayerName(ownerKey) == nil) then return false end

    local state = WailsSessionSecurityPrivate.installedEntityIntents[ownerKey]
    if not state or state.connectionEpoch ~= connectionEpoch then
        state = { connectionEpoch = connectionEpoch, intents = {} }
        WailsSessionSecurityPrivate.installedEntityIntents[ownerKey] = state
    end
    local now = GetGameTimer()
    for index = #state.intents, 1, -1 do
        if WailsSessionSecurityPrivate.timerReached(now, state.intents[index].expiresAt) then
            table.remove(state.intents, index)
        end
    end
    while #state.intents >= 128 do table.remove(state.intents, 1) end
    state.intents[#state.intents + 1] = {
        kind = kind,
        value = normalizedValue,
        expiresAt = (now + WailsSessionSecurityPrivate.installedActionDurationMs)
            % WailsSessionSecurityPrivate.timerModulus,
        resource = invokingResource,
    }
    return true
end
function WailsSessionSecurityPrivate.consumeInstalledEntityIntent(sender, kind, value)
    local normalizedValue = WailsSessionSecurityPrivate.normalizeInstalledIntentValue(value)
    if normalizedValue == nil or kind == nil then return false end
    local now = GetGameTimer()
    for _, ownerKey in ipairs({ sender, 0 }) do
        local state = WailsSessionSecurityPrivate.installedEntityIntents[ownerKey]
        local connectionEpoch = ownerKey == 0 and 0 or WailsSessionSecurityPrivate.connectionEpochs[ownerKey]
        if state and state.connectionEpoch == connectionEpoch then
            for index = #state.intents, 1, -1 do
                local intent = state.intents[index]
                if WailsSessionSecurityPrivate.timerReached(now, intent.expiresAt) then
                    table.remove(state.intents, index)
                elseif intent.kind == kind and intent.value == normalizedValue then
                    table.remove(state.intents, index)
                    return true
                end
            end
        elseif state then
            WailsSessionSecurityPrivate.installedEntityIntents[ownerKey] = nil
        end
    end
    return false
end
function WailsSessionSecurityPrivate.isLiveInstalledHookResource(invokingResource)
    if type(invokingResource) ~= 'string' or #invokingResource < 1 or #invokingResource > 128
        or invokingResource == resourceName
    then
        return false
    end
    local stateOk, currentState = trustedPcall(GetResourceState, invokingResource)
    if not stateOk or currentState ~= 'started' and currentState ~= 'starting' then return false end
    local markerOk, marker = trustedPcall(GetResourceMetadata, invokingResource, 'wails_shared_integration', 0)
    if not markerOk or marker ~= '6' then return false end
    return true
end

function WailsSessionSecurityPrivate.isInstalledIntegrationResource(invokingResource)
    if not WailsSessionSecurityPrivate.isLiveInstalledHookResource(invokingResource) then return false end
    local normalizedName = invokingResource:lower()
    for _, ignoredResource in ipairs(Wails.RuntimeSettings.IgnoredScripts or {}) do
        if type(ignoredResource) == 'string' and ignoredResource:lower() == normalizedName then return false end
    end
    return true
end

WailsSessionSecurityPrivate.ESCROW_CALLSITE_FILE = '?escrow'

function WailsSessionSecurityPrivate.isEscrowInstalledResource(invokingResource)
    if not WailsSessionSecurityPrivate.isInstalledIntegrationResource(invokingResource) then return false end
    local markerOk, marker = trustedPcall(GetResourceMetadata, invokingResource, 'wails_shared_escrow', 0)
    return markerOk and marker == '1'
end

function WailsSessionSecurityPrivate.normalizeInstalledSourcePath(value)
    if type(value) ~= 'string' or #value < 1 or #value > 512 or value:find('[%z\r\n]')
        or value:find('../', 1, true)
    then
        return nil
    end
    value = value:gsub('\\', '/'):gsub('^%./', '')
    return value
end

function WailsSessionSecurityPrivate.normalizeInstalledRpcName(value)
    if value == nil or value == '' then return nil end
    if type(value) ~= 'string' or #value > 160 or value:find('[%z\r\n]') then return false end
    return value
end

function WailsSessionSecurityPrivate.applySharedInstallerCoverage(coverage)
    if type(coverage) ~= 'table' or coverage.version ~= 1 or type(coverage.resources) ~= 'table'
        or #coverage.resources > 2048
        or type(coverage.totals) ~= 'table' or type(coverage.truncated) ~= 'boolean'
        or type(coverage.fingerprint) ~= 'string' or #coverage.fingerprint ~= 64
        or coverage.fingerprint:match('^[0-9a-f]+$') == nil
    then
        return false
    end
    local totals = {}
    for _, key in ipairs({
        'total', 'instrumented', 'ignored', 'escrow', 'unsupported', 'failed', 'dynamic'
    }) do
        local value = tonumber(coverage.totals[key])
        if not value or value ~= math.floor(value) or value < 0 or value > 2048 then return false end
        totals[key] = value
    end
    if not coverage.truncated and totals.total ~= #coverage.resources then return false end

    local catalog = {}
    local statusTotals = {
        instrumented = 0, ignored = 0, escrow = 0, unsupported = 0, failed = 0, dynamic = 0,
    }
    local globalEventCallRecords = 0
    local globalRpcCallRecords = 0
    local strictEligible = not coverage.truncated
    local strictBlockers = {}
    local function noteStrictBlocker(name, cause)
        strictEligible = false
        if #strictBlockers >= 8 then return end
        strictBlockers[#strictBlockers + 1] = tostring(name) .. ' (' .. cause .. ')'
    end
    local allowedStatuses = {
        instrumented = true, ignored = true, escrow = true, unsupported = true,
        uninstalled = true, failed = true,
    }
    for index = 1, #coverage.resources do
        local entry = coverage.resources[index]
        if type(entry) ~= 'table' or type(entry.name) ~= 'string' or #entry.name < 1 or #entry.name > 128
            or entry.name:find('[^%w_.%-]') or catalog[entry.name] ~= nil
            or type(entry.status) ~= 'string' or not allowedStatuses[entry.status]
            or type(entry.sourceHash) ~= 'string'
            or entry.sourceHash ~= 'unavailable'
                and (#entry.sourceHash ~= 64 or entry.sourceHash:match('^[0-9a-f]+$') == nil)
            or type(entry.lua) ~= 'boolean' or type(entry.js) ~= 'boolean'
            or type(entry.clientLua) ~= 'boolean' or type(entry.clientJs) ~= 'boolean'
            or type(entry.serverLua) ~= 'boolean' or type(entry.serverJs) ~= 'boolean'
            or type(entry.trustedBootstrapIgnored) ~= 'boolean'
            or type(entry.truncated) ~= 'boolean'
        then
            return false
        end
        local dynamicOutgoing = tonumber(entry.dynamicOutgoing)
        local dynamicHandlers = tonumber(entry.dynamicHandlers)
        if not dynamicOutgoing or dynamicOutgoing ~= math.floor(dynamicOutgoing)
            or dynamicOutgoing < 0 or dynamicOutgoing > 4096
            or not dynamicHandlers or dynamicHandlers ~= math.floor(dynamicHandlers)
            or dynamicHandlers < 0 or dynamicHandlers > 4096
        then
            return false
        end
        local instrumented = entry.status == 'instrumented'
        local hasManagedLane = entry.clientLua or entry.clientJs or entry.serverLua or entry.serverJs
        if instrumented ~= hasManagedLane
            or (entry.clientLua or entry.serverLua) and not entry.lua
            or (entry.clientJs or entry.serverJs) and not entry.js
            or entry.trustedBootstrapIgnored and entry.status ~= 'ignored'
        then
            return false
        end
        local resource = {
            status = entry.status,
            sourceHash = entry.sourceHash,
            lua = entry.lua == true,
            js = entry.js == true,
            clientLua = entry.clientLua,
            clientJs = entry.clientJs,
            serverLua = entry.serverLua,
            serverJs = entry.serverJs,
            trustedBootstrapIgnored = entry.trustedBootstrapIgnored,
            dynamicOutgoing = dynamicOutgoing,
            dynamicHandlers = dynamicHandlers,
            truncated = entry.truncated == true,
            exact = instrumented and entry.truncated ~= true
                and dynamicOutgoing == 0 and dynamicHandlers == 0,
            mysqlProvider = entry.mysqlProvider == true,
            outgoing = {},
            handlers = {},
            rpcOutgoing = {},
            rpcHandlers = {},
        }
        if instrumented and (resource.truncated
            or resource.dynamicOutgoing > 0 or resource.dynamicHandlers > 0)
        then
            noteStrictBlocker(entry.name, resource.truncated
                and 'event inventory truncated'
                or 'builds event names at runtime')
        elseif entry.status == 'ignored' and not entry.trustedBootstrapIgnored then
            noteStrictBlocker(entry.name, 'ignored by configuration')
        elseif entry.status == 'escrow' or entry.status == 'unsupported'
            or entry.status == 'uninstalled' or entry.status == 'failed'
        then
            if entry.lua or entry.js then
                noteStrictBlocker(entry.name, entry.status)
            end
        end
        local function indexCalls(values, target, maximum, includeCallsite, rpcRecords)
            if type(values) ~= 'table' or #values > maximum then return false end
            if rpcRecords then
                globalRpcCallRecords = globalRpcCallRecords + #values
                if globalRpcCallRecords > 512 then return false end
            else
                globalEventCallRecords = globalEventCallRecords + #values
                if globalEventCallRecords > 512 then return false end
            end
            for callIndex = 1, #values do
                local call = values[callIndex]
                local sourcePath = type(call) == 'table'
                    and WailsSessionSecurityPrivate.normalizeInstalledSourcePath(call.file) or nil
                local sourceLine = type(call) == 'table' and tonumber(call.line) or nil
                if not sourcePath or (call.runtime ~= 'lua' and call.runtime ~= 'js')
                    or type(call.name) ~= 'string' or #call.name < 1 or #call.name > 160
                    or call.name:find('[%z\r\n]')
                    or not sourceLine or sourceLine ~= math.floor(sourceLine)
                    or sourceLine < 1 or sourceLine > 10000000
                then
                    return false
                end
                local key = call.runtime .. '\0' .. call.name
                if includeCallsite then key = key .. '\0' .. sourcePath .. '\0' .. tostring(sourceLine) end
                target[key] = true
            end
            return true
        end
        if not indexCalls(entry.outgoing, resource.outgoing, 128, true, false)
            or not indexCalls(entry.handlers, resource.handlers, 128, false, false)
            or not indexCalls(entry.rpcOutgoing, resource.rpcOutgoing, 64, true, true)
            or not indexCalls(entry.rpcHandlers, resource.rpcHandlers, 64, false, true)
        then
            return false
        end
        catalog[entry.name] = resource
        if entry.status == 'instrumented' then statusTotals.instrumented = statusTotals.instrumented + 1
        elseif entry.status == 'ignored' then statusTotals.ignored = statusTotals.ignored + 1
        elseif entry.status == 'escrow' then statusTotals.escrow = statusTotals.escrow + 1
        elseif entry.status == 'failed' then statusTotals.failed = statusTotals.failed + 1
        else statusTotals.unsupported = statusTotals.unsupported + 1 end
        if dynamicOutgoing > 0 or dynamicHandlers > 0 then
            statusTotals.dynamic = statusTotals.dynamic + 1
        end
    end
    for _, key in ipairs({ 'instrumented', 'ignored', 'escrow', 'unsupported', 'failed', 'dynamic' }) do
        if statusTotals[key] ~= totals[key] then return false end
    end
    WailsSessionSecurityPrivate.sharedInstallerCoverage = coverage
    WailsSessionSecurityPrivate.sharedInstallerResourceCatalog = catalog
    WailsSessionSecurityPrivate.sharedInstallerStrictEligible = strictEligible
    WailsSessionSecurityPrivate.sharedInstallerStrictBlockers = strictBlockers
    WailsSessionSecurityPrivate.sharedInstallerCoverageRevision =
        WailsSessionSecurityPrivate.sharedInstallerCoverageRevision + 1
    return true
end
