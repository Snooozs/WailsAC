-- =============================================================================
-- Wails Anticheat — SERVER (fused)
-- Order: main → live-state → webrtc → console. The main block MUST run first
-- run (defines Wails.CallIngress / Wails.Ingress, which all other blocks use).
-- Runs AFTER ingress.js (see fxmanifest.lua), which provides auth + secure-transport exports.
-- Ehemals: stuff/server/{main,live-state,webrtc,console}.lua.
-- =============================================================================

if not LPH_OBFUSCATED then

    -- Luraph v14 exposes each per-function directive as a macro, and it reserves the LPH_ prefix:
    -- shimming a name that is not a real v14 macro is a hard compiler error, so v15's attribute
    -- names (LPH_ATTRIBUTES/VM/PRESET) must never be shimmed here.
    LPH_JIT = function(...) return ... end
    LPH_JIT_MAX = function(...) return ... end
    LPH_JIT_ULTRA = function(...) return ... end
    LPH_NO_VIRTUALIZE = function(...) return ... end
    LPH_NO_UPVALUES = function(f) return(function(...) return f(...) end) end
    LPH_CRASH = function() return print(debug.traceback()) end

end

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

-- A foreign resource with command permission can request StopResource('Wails'). Resource teardown
-- cannot preserve active protection, so disconnect every current player synchronously before this
-- chunk is destroyed. No yield/await belongs in a stop handler.
AddEventHandler('onResourceStop', function(stoppedResource)
    if stoppedResource ~= resourceName then return end
    for _, playerId in ipairs(GetPlayers()) do
        DropPlayer(
            tonumber(playerId),
            '[WailsAC]\nServer protection is unavailable.\nPlease reconnect later.'
        )
    end
end)

-- This has to run before *any* event handler or background thread is registered. A preflight
-- hidden in the main CreateThread leaves the rest of the resource already initialized while that
-- thread is blocked. The old Wails resource checks this exact generic ACE object as well.
if not trustedIsPrincipalAceAllowed('resource.Wails', 'command') then
    print('[Wails] Wails is stopping: add_ace resource.Wails command allow must exist before "ensure Wails" in server.cfg.')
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

local WAILS_VERSION = GetResourceMetadata(resourceName, 'version', 0) -- single source of truth: fxmanifest.lua's version field, not a separate config

local sessionTokens = {} -- [playerSrc] = private session-ready marker/token issued with wails:init
-- Consolidated into one top-level local because this fused Lua chunk is intentionally close to
-- Lua 5.4's 200-local main-function limit. These fields remain private to this chunk.
local WailsSessionSecurityPrivate = {
    heartbeatIntervalMs = 15000,
    reconnectPollMs = 250,
    reconnectInitialBackoffMs = 250,
    -- /auth permits ten attempts per minute. A 15s ceiling plus exponential backoff stays below
    -- that budget during an outage instead of turning the original fault into a secondary 429.
    reconnectMaximumBackoffMs = 15000,
    requestedReconnectDelayMs = 0,
    maxReceivedDetectionReportIds = 64,
    liveStateHeartbeatCounterSlack = 8,
    heartbeatMissConfirmations = 5,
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
    -- GetGameTimer() at the moment session_gate's admitted=true was sent (the same server-
    -- authoritative moment the weapon inventory baseline already keys its own admission grace on,
    -- see weaponAttributionSeenAt/admitGraceMs in client.lua). Used to give the OneSync on-foot
    -- NoClip correlation below a settle window: a normal spawn/character-load teleport can
    -- reposition a ped over several sub-12m/s samples while OneSync-replicated speed still reads
    -- near zero, which looks identical to the slow-creep drift this block exists to catch.
    admittedAt = {},
    resourceBootId = nil,
    detectionConfigRevision = 1,
    gameplayProofRevision = 1,
    -- Mirror of the DEV local declared much further down. pushDetectionConfig is defined above
    -- that declaration and cannot see it, and the value has to travel with the policy revision it
    -- was committed in. applyRuntimeAdminSettings is the only writer of both.
    devMode = false,
    detectionConfigHistory = {},
    detectionConfigHistoryTtlMs = 120000,
    legacyDetectionPolicy = {},
    -- WaveShield applied these FXServer protections unconditionally. Wails binds each one to the
    -- matching authenticated detection switch instead: a disabled/default policy changes no
    -- gameplay, while an enabled policy closes event classes that stock FXServer does not expose
    -- completely to Lua (most importantly REQUEST_CONTROL_EVENT). These filters are server-wide;
    -- player-specific bypasses and one-shot action grants continue to govern the observable Lua
    -- handlers, but cannot override an engine routing decision.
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
    -- Admission must not open while an authenticated policy expects an engine-level protection
    -- that has not yet been read back successfully. A bounded retry may repair it, but until then
    -- the effective FXServer state and the policy snapshot disagree.
    fxServerDetectionProtectionsReady = true,
    -- WaveShield additionally blocks seven net game events outright. Wails has no Lua handler for
    -- four of them, so without this there is no coverage at all; the other three map onto existing
    -- switches. Deliberately NOT part of fxServerDetectionProtections: `block_net_game_event` is
    -- one-way. FXServer has no unblock counterpart and no way to read the current block set back,
    -- so this can neither be reconciled, restored on resource stop, nor verified by readback. That
    -- also means a failure here must not close the protection gate -- an unverifiable layer cannot
    -- fail closed in a meaningful way, so it logs loudly instead.
    --
    -- RAGDOLL_REQUEST_EVENT note: Wails' `WS_wails_ragdollRequestEvent` handler only ever fires on
    -- a custom FXServer build (WaveShield gates its twin behind GlobalState.WaveShieldCustomServerBuild).
    -- On stock builds this block is the only ragdoll coverage that exists; on a custom build it
    -- trades that build's ban for prevention. Prevention is kept in both cases.
    blockedNetGameEvents = {
        { detection = 'AntiRagdollExploit', hash = 935852904, name = 'RAGDOLL_REQUEST_EVENT' },
        { detection = 'AntiPickupSpawn', hash = 3002107268, name = 'NETWORK_GIVE_PICKUP_REWARDS_EVENT' },
        { detection = 'AntiPickupSpawn', hash = 1167173304, name = 'GIVE_PICKUP_REWARDS_EVENT' },
        { detection = 'AntiNetEventAbuse', hash = 1537535389, name = 'PLAYER_TAUNT_EVENT' },
        { detection = 'AntiNetEventAbuse', hash = 2639765290, name = 'NETWORK_PLAY_AIRDEFENSE_FIRE_EVENT' },
        { detection = 'AntiNetEventAbuse', hash = 1992295566, name = 'BLOCK_WEAPON_SELECTION' },
        { detection = 'AntiNetEventAbuse', hash = 2654380799, name = 'NETWORK_SPECIAL_FIRE_EQUIPPED_WEAPON' },
    },
    blockedNetGameEventsApplied = {},
    -- Bumped whenever a resource starts or stops. The seeded model allowlists are merged only for
    -- started resources, so their cached hash sets have to be rebuilt when that set changes.
    startedResourceGeneration = 0,
    blockedNetGameEventRestartAnnounced = {},
    detectionConfigHistoryMax = 32,
    protectionHardLockReason = nil,
    controlPlaneSessionMode = nil,
    -- Runtime gameplay exemptions are granted only by FXServer ACE. Dashboard ownership/member
    -- roles are deliberately unrelated, and this trusted server native is never exposed to the
    -- client or copied into the policy snapshot.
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
    updatePending = false,
    controlPlaneResyncGeneration = 0,
    controlPlaneConnectionEpoch = 0,
    controlPlanePolicyRevision = 0,
    -- Local generation for runtime decisions derived from the authenticated policy. Unlike the
    -- Panel revision this advances on every accepted commit, including the initial non-broadcast
    -- commit and a same-revision reconnect, so no cached bypass answer can survive a replacement
    -- of RuntimeSettings.BypassGroups.
    gameplayBypassPolicyGeneration = 0,
    policySyncInFlight = false,
    banRefreshInFlight = false,
    -- The initial health snapshot must be taken after the first refresh attempt actually returns.
    -- A fixed delay cannot provide that ordering because getBans may legitimately take longer
    -- under load or while the durable offline-ban queue is being reconciled. This means "attempt
    -- completed", not "succeeded": a real failed refresh still reports banListReady=false.
    initialBanListRefreshSettled = false,
    banCacheMutationRevision = 0,
    -- Bumped only by additive local ban inserts; deliberately not part of the refresh supersession
    -- guard (see cacheBannedIdentifier). Kept as a distinct counter so diagnostics can still tell
    -- an idle cache from a busy one.
    banCacheAdditiveRevision = 0,
    -- getBans is the single most expensive authenticated read the Panel serves and it is work-rate
    -- limited there. Every caller funnels through refreshBanListSafely, so one floor here bounds
    -- the whole resource. Without it, OFFLINE_STATE.active turns the 250ms recovery backoff into a
    -- getBans+heartbeat burst that the Panel answers by closing the socket.
    banRefreshMinimumIntervalMs = 5000,
    lastBanRefreshStartedAt = nil,
    nextIsolationClaimId = 0,
    integrationRateBuckets = {},
    actionGrants = {},
    -- Per-vehicle lock/unlock authority: [netId] = { ownerSrc, ownerEpoch, allowedStatus, updatedAt }.
    -- Opt-in by construction - a vehicle only gets an entry once someone successfully locks/unlocks
    -- it through this feature, so the correction sampler near the transport dispatcher below never
    -- fights a server's own framework lock script on a vehicle nobody has ever touched through Wails.
    vehicleLockState = {},
    vehicleLockTrackedCount = 0,
    -- Reports from client-only detections must never trust the client's mirrored action grant.
    -- This server-owned short grace window is deliberately separate from actionGrants: a server
    -- event can consume the single-use grant while a coincident client observation still needs to
    -- be recognised as authorised. It is not a permission to execute an event, only to suppress a
    -- matching client report during the already-issued grant duration.
    clientReportActionWindows = {},
    installedActionDurationMs = 3000,
    clientReportDeliveryGraceMs = 5000,
    -- Client-observed movement witnesses. A client-side `SetEntityCoords` inside an installed
    -- resource cannot produce an action grant: the observation crosses a player-controlled VM, so a
    -- fully controlled process can emit it without the wrapped native ever running. Ignoring it
    -- outright was worse in practice - every client-side framework teleport (spawn, job marker,
    -- interior entry) reached the OneSync sampler ungranted, and two inside the eight second strike
    -- window produced a false Teleport ban. This witness is therefore deliberately weaker than a
    -- grant and structurally bounded so it cannot become a general teleport bypass:
    --   * it suppresses the server OneSync Teleport lane only - never SpeedHack, never NoClip,
    --     never a self-protection path, and never a client report lane,
    --   * every witness is single-use and expires after clientMovementWitnessTtlMs,
    --   * a per-player budget caps how many may be spent in a rolling window, so a cheater forging
    --     one before each hop exhausts it and is adjudicated normally again.
    -- Residual exposure is a low-rate teleport under a forged witness. That same displacement still
    -- crosses the untouched SpeedHack/NoClip lanes, which judge replicated velocity instead.
    clientMovementWitnesses = {},
    clientMovementWitnessTtlMs = 5000,
    clientMovementWitnessBudget = 4,
    clientMovementWitnessWindowMs = 60000,
    -- Client-observed appearance witnesses. Same construction and the same reasoning as the
    -- movement witness above, for the same structural reason: `SetPlayerModel` is a client-only
    -- native, so the server-side wrapper in shared.lua can never see it and no `appearance` action
    -- window can ever exist for a skin change. AntiPedModelChange's grant category was therefore
    -- unreachable in practice and every framework character load - the mp_f_freemode_01 ->
    -- mp_m_freemode_01 pair a spawn/multicharacter flow produces - reached enforcement ungranted.
    -- Bounds are deliberately tighter than the movement witness: only the AntiPedModelChange lane
    -- may consume one, and the TTL covers the detector's own two-sample confirmation (a transition
    -- is observed, then re-checked up to 5s later) without leaving a standing exemption.
    --
    -- The budget said three per rolling minute was "far above any legitimate skin flow". That was
    -- wrong and it banned players on a live server: a character creator is exactly a flow of model
    -- changes - switch gender, page through heritage, preview a few - and passes three within
    -- seconds. Every change past the third arrived unattributed and reached enforcement. Like the
    -- weapon witness, this budget bounds spam and never bounded an attacker, so it is sized against
    -- the honest worst case instead.
    clientAppearanceWitnesses = {},
    clientAppearanceWitnessTtlMs = 9000,
    clientAppearanceWitnessBudget = 20,
    clientAppearanceWitnessWindowMs = 60000,
    -- ponytail: Bounded client claims only; server-confirmed heal attribution would provide stronger proof.
    clientHealthRefillWitnesses = {},
    clientHealthRefillWitnessTtlMs = 8000,
    clientHealthRefillWitnessBudget = 6,
    clientHealthRefillWitnessWindowMs = 60000,
    -- Latest authenticated client ped identity sample per player, for the OneSync cross-check.
    -- Client-authored by definition: that is the point, the lane compares this claim against the
    -- server's own replicated read. It is never used as a positive assertion about anything.
    pedIdentitySamples = {},
    pedIdentitySampleFreshnessMs = 9000,
    -- Detection types no bypass may ever exempt, whatever a group says. Enforcement already
    -- refuses them structurally - both report lanes return before the exemption check, the
    -- heartbeat tamper witness never consults it, and manual bans go straight to the pipeline -
    -- so this is the second layer, and it earns its place twice over.
    --
    -- It stops `allDetections` from meaning more than its label says. The Panel's picker does not
    -- offer these, so the only way to reach them was the everything switch, and the diagnostic
    -- duly reported AntiCheatTamper as exempt for a player it would in fact have banned. A
    -- diagnostic that disagrees with enforcement is worse than none.
    --
    -- And it makes the helper safe to call from anywhere: a future self-protection path that
    -- reaches for hasGameplayBypass cannot silently hand out an exemption it was never meant to.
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
    installedEntityIntents = {},
    installedServerEventIntents = {},
    autoClientLoaderBootstraps = {},
    connectedAdmissionLicenses = {},
    connectedAdmissionNames = {},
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
        AntiNoRagdoll = { appearance = true }, AntiVehiclePlateChanger = { appearance = true },
        AntiInvincible = { protection = true }, AntiOverrideHealthStats = { protection = true },
        AntiInfiniteRefill = { protection = true }, AntiNoCombatDamages = { protection = true },
        AntiInfiniteStamina = { stamina = true }, AntiInputBox = { ui = true },
        AntiLuaMenu = { ui = true }, AntiVoiceExploits = { voice = true },
        AimBot = { camera = true }, SilentAim = { camera = true, weapon = true },
        ExplosiveBullets = { weapon = true }, AntiNoRecoil = { weapon = true },
        AntiAmmoCheating = { weapon = true }, InfiniteAmmo = { weapon = true }, AntiNoReload = { weapon = true },
        AntiWeaponDamagesModifier = { weapon = true }, AntiWeaponComponentModifier = { weapon = true },
        AntiWeaponSpawner = { weapon = true }, AntiSpoofedBullets = { weapon = true },
        AntiVehicleModifications = { vehicle = true },
        AntiVehicleRepair = { vehicle = true }, AntiVehicleFuel = { vehicle = true },
        AntiVehicleParachute = { vehicle = true }, AntiBulletproofTires = { vehicle = true },
        AntiRainbowVehicle = { vehicle = true, appearance = true },
        AntiVehicleGodmode = { vehicle = true, protection = true },
        AntiAmmoGive = { weapon = true }, AntiKill = { weapon = true },
        AntiAttachVehicles = { entity = true }, Magneto = { entity = true },
        AntiSpawnIsolatedVehicles = { entity = true },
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
    -- A detection gets one exact capture. Retrying would keep the player isolated after
    -- that confirmed window instead of enforcing immediately when the first upload fails.
    maxEvidenceCaptureAttempts = 1,
    maxEvidenceCaptureChunks = 256,
    -- Per-chunk base64 padding makes the sum slightly larger than base64(4MiB).
    maxEvidenceCaptureBase64Bytes = 5600000,
    evidenceAckWindowChunks = 1,
    webrtcClientSessions = {},
    webrtcMaxActiveStreams = 4,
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
        -- Capture the current value whenever Wails is about to (re-)enter an enabled policy from
        -- an unmanaged state. This also repairs an unknown startup baseline. More importantly, if
        -- an administrator changed a previously Wails-owned value and Wails deliberately yielded
        -- ownership, that admin value becomes the next restore baseline instead of the stale boot
        -- value. An already-enabled admin-owned target remains unmanaged and is simply preserved.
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
                -- Ownership begins with the setter attempt, not with its readback. The setter may
                -- have changed the engine successfully while only the verification read failed;
                -- keeping managed=true makes the retry and a later disable restore the baseline.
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
            -- Do not overwrite a value changed by an administrator/another resource while Wails
            -- was active. Restore only the exact value Wails itself still owns.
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
    -- The command does not exist below this build; issuing it would only print an engine error.
    if type(build) ~= 'number' or build < 16276 then return end
    -- 16563 switched the argument from the event hash to its name. Both forms are rejected by the
    -- other build, so the version gate is the whole correctness condition here.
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
            -- Announce once per event rather than once globally: an owner who turns off one switch
            -- needs to know which event stays blocked, not that "something" does.
            WailsSessionSecurityPrivate.blockedNetGameEventRestartAnnounced[rule.name] = true
            print((
                '[Wails] %s was disabled, but FXServer cannot unblock %s. Restart the server to restore it.'
            ):format(rule.detection, rule.name))
        end
    end
end
function WailsSessionSecurityPrivate.restoreFxServerDetectionProtectionBaselines()
    -- A resource-stop handler cannot yield safely. Retry synchronously so a transient readback or
    -- one ignored setter call does not leave Wails' engine target behind as the next start's fake
    -- baseline. Full FXServer shutdown makes a remaining process-local value irrelevant, while a
    -- resource restart/deploy benefits from these bounded attempts.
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
    -- This convar only exposes the server-side net-game-event callbacks consumed below. It does
    -- not filter or cancel gameplay by itself. Every cancellation remains behind the exact
    -- authenticated Detection/Legacy-Policy switch in its corresponding event handler.
    SetConvar('sv_experimentalNetGameEventHandler', 'true')
end
WailsSessionSecurityPrivate.enableFxServerNetworkEventObservation()
AddEventHandler('onResourceStop', function(stoppedResource)
    if stoppedResource == resourceName then
        WailsSessionSecurityPrivate.restoreFxServerDetectionProtectionBaselines()
    end
end)
function WailsSessionSecurityPrivate.timerDelta(later, earlier)
    local delta = ((later % WailsSessionSecurityPrivate.timerModulus) - (earlier % WailsSessionSecurityPrivate.timerModulus))
        % WailsSessionSecurityPrivate.timerModulus
    if delta >= WailsSessionSecurityPrivate.timerHalfRange then
        delta = delta - WailsSessionSecurityPrivate.timerModulus
    end
    return delta
end
function WailsSessionSecurityPrivate.timerElapsed(later, earlier)
    local delta = ((later % WailsSessionSecurityPrivate.timerModulus) - (earlier % WailsSessionSecurityPrivate.timerModulus))
        % WailsSessionSecurityPrivate.timerModulus
    if delta >= WailsSessionSecurityPrivate.timerHalfRange then
        delta = delta - WailsSessionSecurityPrivate.timerModulus
    end
    return delta >= 0 and delta or 0
end
function WailsSessionSecurityPrivate.timerReached(now, deadline)
    return WailsSessionSecurityPrivate.timerDelta(now, deadline) >= 0
end
function WailsSessionSecurityPrivate.ensureConnectionEpoch(src)
    local epoch = WailsSessionSecurityPrivate.connectionEpochs[src]
    if epoch then return epoch end
    WailsSessionSecurityPrivate.nextConnectionEpoch = WailsSessionSecurityPrivate.nextConnectionEpoch + 1
    epoch = WailsSessionSecurityPrivate.nextConnectionEpoch
    WailsSessionSecurityPrivate.connectionEpochs[src] = epoch
    return epoch
end
-- Answers one question: may this player be exempted from this detection right now.
--
-- Membership comes from the authenticated policy snapshot, not from server.cfg. The hardcoded
-- Wails.Bypass ACE this replaces could not be relied on: on the reporting server,
-- IsPrincipalAceAllowed answered `no` at runtime for `resource.Wails`/`command` - a grant this
-- resource verifies at boot and refuses to start without. A grant that is true at boot and false
-- ten minutes later cannot carry an enforcement exemption, and no amount of correctness here fixes
-- that. A group may still name ACE objects for servers where that mechanism does work, but nothing
-- depends on it any more.
--
-- `detectionType` is required for a gameplay exemption. Passing nil asks the weaker question "is
-- this player exempt from anything at all", which is what the connection-policy checks and the
-- moderation notifier want; it must never be used to skip a detection, because a group scoped to
-- NoClip alone would then exempt everything.
--
-- Self-protection is not exemptible and never consults this: tamper, heartbeat, transport, policy
-- and artifact integrity, protection gate and anti-crack have no switch here.
--
-- Not a hot path - admission, a detection report, a confirmed ban, the moderation notifier - so
-- walking a bounded group list costs nothing measurable.
function WailsSessionSecurityPrivate.hasGameplayBypass(src, detectionType)
    src = tonumber(src)
    if not src or src <= 0 or GetPlayerName(src) == nil then return false end
    -- Self-protection is not exemptible, so the answer is no before any group is consulted.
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
            -- Scope first: a group that does not cover this detection cannot exempt it, so its
            -- membership never even needs resolving.
            local covers = group.allDetections == true
            if not covers and type(detectionType) == 'string' and type(group.detections) == 'table' then
                for index = 1, #group.detections do
                    if group.detections[index] == detectionType then covers = true break end
                end
            end
            -- nil detectionType asks "exempt from anything", so any live scope counts.
            if not covers and detectionType == nil then
                covers = type(group.detections) == 'table' and #group.detections > 0
            end
            if covers then
                if identifierSet == nil then
                    identifierSet = {}
                    local ok, identifiers = trustedPcall(GetPlayerIdentifiers, src)
                    if ok and type(identifiers) == 'table' then
                        for index = 1, #identifiers do
                            local value = identifiers[index]
                            if type(value) == 'string' then identifierSet[value:lower()] = true end
                        end
                    end
                end
                if type(group.identifiers) == 'table' then
                    for index = 1, #group.identifiers do
                        local wanted = group.identifiers[index]
                        if type(wanted) == 'string' and identifierSet[wanted:lower()] then
                            return true
                        end
                    end
                end
                -- Optional and off by default. Only a server whose owner typed an ACE object into
                -- the panel reaches this, and it is the last thing tried rather than the first.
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
WailsSessionSecurityPrivate.detectionConfigFingerprint = LPH_JIT_MAX(function(config, legacyPolicy)
    if type(config) ~= 'table' or type(legacyPolicy) ~= 'table' then return nil end
    local hash1, hash2 = 104729, 130363
    local function mix(value)
        hash1 = (hash1 * 131 + value) % 2147483647
        hash2 = (hash2 * 137 + value) % 2147483629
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
        if valueType == 'boolean' then
            mix(value and 257 or 263)
        elseif valueType == 'number' then
            local encoded = string.format('%.6f', value)
            for index = 1, #encoded do mix(string.byte(encoded, index)) end
        elseif valueType == 'string' then
            mix(#value)
            for index = 1, #value do mix(string.byte(value, index)) end
        elseif valueType == 'table' then
            local keys = orderedKeys(value)
            if not keys then return false end
            mix(#keys)
            for index = 1, #keys do
                if not visit(keys[index]) or not visit(value[keys[index]]) then return false end
            end
        else
            return false
        end
        return true
    end
    if not visit(config) or not visit(legacyPolicy) then return nil end
    return tostring(hash1) .. ':' .. tostring(hash2)
end)

-- The heartbeat handler compares each client's reported fingerprint against the server's own, and
-- recomputed that from scratch for every heartbeat of every player - 32 full walks a second on a
-- 64-slot server, over tables that only change when a policy is applied.
--
-- The client cannot cache its side: there the fingerprint IS the witness, and caching it would
-- let a tampered table keep reporting the honest value. On this side the table is the trusted
-- reference, so there is nothing to attest and caching is simply correct.
--
-- Keyed on both table identities AND the revision, deliberately. Revision alone is not safe:
-- applyPolicySnapshot replaces both tables but returns before bumping detectionConfigRevision when
-- `broadcast` is false, so a revision-only key would serve a stale fingerprint for the new policy
-- and disconnect every client with a "fingerprint mismatched" message. Identity alone would miss an
-- in-place mutation. Requiring all three costs two comparisons.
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

function WailsSessionSecurityPrivate.validateDetectionConfiguration(config)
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
        if count > 128 then return nil end
        -- Mandatory trust-boundary controls never enter editable policy. Ignore old rolling
        -- snapshots carrying these names so they cannot act as hidden self-protection switches.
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
function WailsSessionSecurityPrivate.validateRuntimeSettings(settings)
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
        RequireDiscord = true,
        RequireAlphanumericName = true,
        EnableAntiBackdoors = true,
        StopServerWhenDetected = true,
        AutoClientLoader = true,
        -- Admin-only in the Panel, ordinary booleans on the wire: the trust boundary is the
        -- authenticated snapshot, so nothing here needs to know who flipped them.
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
            -- Panel-managed gameplay-detection exemptions. Strict like every other branch here:
            -- a malformed group rejects the snapshot rather than being silently dropped, because
            -- an exemption list that is quietly shorter than the operator configured is worse
            -- than one that visibly fails to apply.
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
            -- Rolling compatibility only. The old Panel may still send this boolean while the
            -- resource updates first; validate and discard it, never expose or enforce it.
            if type(value) ~= 'boolean' then return nil end
        else
            return nil
        end
        seen = seen + 1
    end
    -- AutoClientLoader was added additively to policy schema v1. Accept one rolling snapshot from
    -- the previous Panel and normalize it to the safe disabled default; unknown keys still fail.
    -- The upper bound has to move with every additive key, or a Panel that already sends the new
    -- field takes the whole fleet's protection gate down with "control-plane protocol was
    -- malformed" - which is exactly what shipping DevMode/AutoUpdate ahead of this did on
    -- 2026-08-30, and shipping AntiSteamBan/AntiNewDiscordAccount without moving this bound did
    -- again on 2026-09-22 (malformed_authenticated_configuration, this time on the resource side
    -- of the exact same class of mistake). Deploy order must be resource first, Panel second; this
    -- range is what makes a mistake there survivable instead of fatal.
    if seen < 16 or seen > 25 then return nil end
    if clean.WailsConnectionLogs == nil then clean.WailsConnectionLogs = true end
    if clean.AutoClientLoader == nil then clean.AutoClientLoader = false end
    -- Additive staff switches. An older Panel omits them, so they default here rather than failing
    -- the snapshot: absent means "diagnostics off, updates on", which is the shipped behaviour.
    if clean.DevMode == nil then clean.DevMode = false end
    if clean.AutoUpdate == nil then clean.AutoUpdate = true end
    -- Additive like DevMode/AutoUpdate above, for the same reason: the Panel omits both until a
    -- license actually enables one (see toRuntimeLicenseSettings), so absent means disabled here.
    if clean.AntiSteamBan == nil then clean.AntiSteamBan = false end
    if clean.AntiNewDiscordAccount == nil then clean.AntiNewDiscordAccount = false end
    -- Additive like AutoClientLoader before it: one rolling snapshot from the previous Panel may
    -- still omit the key. An absent blacklist means "exclude nothing", which is what the Panel
    -- sends once it is deployed.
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
function WailsSessionSecurityPrivate.validateLegacyDetectionPolicy(policy)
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
    -- Additive keys. This contract is otherwise exact, and during the rollout of an additive field
    -- a newer Resource routinely receives one snapshot from the previous Panel: it carries every
    -- established field but not the new one. Treat exactly that omission as the safe disabled
    -- value. Unknown keys and every other missing field remain fail-closed. BlackListedAnimations
    -- was the first; the set exists because hardcoding a single name meant the second one could
    -- not be added without breaking the first server that was mid-rollout.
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

-- Safe compatibility policy for the short rollout window where the Resource is newer than the
-- deployed ingress-api. Every list and behavior switch is deliberately inert, while rate/window
-- values remain non-zero so exact validation and heartbeat fingerprinting continue to work. Any
-- individually enabled list-dependent detection is rejected by the compatibility check below.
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
-- The encoding direction of the hexToBytes rewrite, and the same reasoning: a Lua loop over a
-- string is the shape that virtualizes worst, so it becomes one gsub through a 256-entry table and
-- no Lua loop at all. `.` matches every byte including NUL, which a raw Poly1305 tag routinely
-- contains, and the replacement count is checked so a partial pass can never return a short string.
-- The pair table lives in an IIFE and reaches the encoder as an upvalue. A plain top-level local
-- here would count against this chunk's 200-active-locals budget for the rest of the file, which
-- is a compile error rather than a warning (AGENTS.md, trap 1) - it was one when first written.
WailsSessionSecurityPrivate.bytesToHex = (function()
    local byteToHexPair = {}
    for byteValue = 0, 255 do
        byteToHexPair[string.char(byteValue)] = ('%02x'):format(byteValue)
    end
    return LPH_JIT_MAX(function(value)
        if type(value) ~= 'string' then return nil end
        local encoded, replaced = value:gsub('.', byteToHexPair)
        if replaced ~= #value or #encoded ~= replaced * 2 then return nil end
        return encoded
    end)
end)()
local transportWatch = {} -- [playerSrc] = server-owned encrypted carrier liveness state
-- Client liveness heartbeat (user-authored; redesigned 2026-07-24 to authenticate-only via Poly1305
-- instead of ChaCha20-encrypting the counter - see the block near sendClientInit and
-- reportAndBanPlayer's callers further below). Kept fully separate from transportWatch/the AES-GCM
-- carrier above; this is its own mechanism with its own keys.
local heartbeatKeyBatches = {} -- [playerSrc] = { keys = {[i]=raw 32-byte one-time key}, startCounter = N }
local heartbeatCounters = {} -- [playerSrc] = last accepted strictly-increasing heartbeat counter
local heartbeatLastCounterAt = {} -- [playerSrc] = GetGameTimer() at the last accepted heartbeat
local heartbeatLastSeenAt = {} -- [playerSrc] = wrapping GetGameTimer timestamp of the last accepted heartbeat
local heartbeatMissPending = {} -- [playerSrc] = { lastSeenAt, confirmations } for sustained miss confirmation
local receivedDetectionReportIds = {} -- [playerSrc] = { ids = {[reportId]=true}, order = {reportId...} } for heartbeat report-block witnesses
local heartbeatLiveStateCounters = {} -- [playerSrc] = latest live_state luaCounter claimed by an authenticated heartbeat
local secureLiveStateCounters = {} -- [playerSrc] = latest live_state luaCounter accepted from the encrypted carrier
-- The authenticated WebRTC probe state remains reserved for the Panel-side diagnostic stream
-- protocol. It is deliberately NOT opened from the heartbeat timeout path anymore: waiting for a
-- brand-new browser negotiation would violate the 7-9 second containment deadline. A missing
-- Panel viewer or ordinary negotiation failure can therefore never affect this liveness policy.
local heartbeatWebrtcProbes = {} -- [playerSrc] = { probeId, heartbeatAt, deadlineAt, streamId, healthChecks, firstHealthAt }
-- Two independently authenticated, periodic client-to-server channels are available after session
-- setup: the Poly1305 heartbeat (every 2s) and AES-GCM live_state (every 1s). Their payloads are
-- never compared or trusted here; only a VALID arrival is liveness evidence for that channel.
--
-- IMPORTANT: an asymmetric gap is operational liveness evidence, NOT tamper proof. A real low-end
-- client can keep one Citizen thread moving while the other is delayed by native/NUI/Luraph work.
-- Cross-channel gaps may therefore force a reconnect after a sustained outage, but must never ban.
-- A total loss of both lanes is still a reconnect-only condition: the server cannot tell a
-- stopped client from a broken connection. A sustained asymmetric gap is different. Once both
-- authenticated lanes were established, two fresh frames on one lane while the other is beyond a
-- full miss window is evidence that one independent Wails path was selectively stopped.
--
-- These are declared here (rather than next to the heartbeat handler) because both directions
-- must use the exact same stale-window definition.
local CLIENT_HEARTBEAT_MISS_THRESHOLD_MS = 4800
local CLIENT_HEARTBEAT_CHECK_INTERVAL_MS = 2000
local HEARTBEAT_SEND_INTERVAL_MS = 2000
local HEARTBEAT_COUNTER_JUMP_SLACK = 4
local HEARTBEAT_COUNTER_INITIAL_MAX = 8
local HEARTBEAT_KEY_REFILL_THRESHOLD = 60
local HEARTBEAT_KEY_REFILL_EVENT = 'wails:heartbeat:key-refill'
local HEARTBEAT_READY_EVENT = 'wails:heartbeat:ready'
local REQUIRED_HEARTBEAT_SUCCESSES = 3
local crossChannelLiveness = {} -- [playerSrc] = per-session authenticated liveness history
local CROSS_CHANNEL_REQUIRED_SUCCESSES = 4
local CROSS_CHANNEL_LIVE_STATE_FRESHNESS_MS = 3500 -- live_state is sent every 1s; tolerate scheduling jitter
WailsSessionSecurityPrivate.heartbeatMonitorLastCheckAt = GetGameTimer()
local clientLiveState = {} -- [playerSrc] = display-only client telemetry; never used for bans. The one reader outside the Panel display is the held-weapon comparison, which only counts a contradiction of the claim by the server's own reads.
local pendingEvidenceCaptures = {} -- [playerSrc] = { captureId, promise }; cleared on completion/timeout/drop
local detectionConfig = {} -- nothing enabled until the Panel says otherwise via connect() below — no local defaults
-- Fail closed until the authenticated Panel configuration arrives. Evidence is optional; bans are
-- not, so a missing/stale setting can never make the ban pipeline wait for an upload.
Wails.RuntimeSettings = {}
local gameplayProofEnabled = false

-- Public Cfx events are reachable by every client script and can outlive a resource restart for one
-- final scheduler tick. They may report a local failure only for the exact token + AES-GCM session
-- currently bound to this numeric source. Unknown/old identities are ignored silently: letting an
-- obsolete chunk disconnect the replacement session turns source reuse into a self-DoS primitive.
function WailsSessionSecurityPrivate.matchesCurrentPublicSession(
    src,
    token,
    transportSessionId,
    transportSessionEpoch
)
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
        -- Dev mode rides the revision it was committed in. Without it a live Panel toggle moved
        -- the server value while every connected client kept the one from wails:init, and the
        -- heartbeat witness read that disagreement as a tampered client local.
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
    -- Same first two parameters and meaning as GiveWeaponToPed; normalised here, the one choke
    -- point every caller of this function shares, so a server-VM ObserveInstalledAction call
    -- (the only caller that can still pass the raw native name through) attributes exactly like
    -- the client-witness path already does instead of being silently refused below.
    if nativeName == 'GiveDelayedWeaponToPed' then nativeName = 'GiveWeaponToPed' end
    if nativeName ~= 'GiveWeaponToPed' and nativeName ~= 'RemoveWeaponFromPed'
        and nativeName ~= 'RemoveAllPedWeapons'
    then
        return false
    end
    -- Every attribution the client is told about is mirrored server-side first (see the weapon
    -- attribution mirror below). The mirror is bookkeeping only: a failure there must never keep
    -- the client from receiving the attribution itself.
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
    local resources = {}
    local count = math.min(GetNumResources(), 2048)
    for index = 0, count - 1 do
        local name = GetResourceByFindIndex(index)
        if type(name) == 'string' and #name >= 1 and #name <= 128
            and GetResourceState(name) == 'started'
        then
            resources[#resources + 1] = name
        end
    end
    table.sort(resources)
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
    -- Several FiveM setters control the same effective state. Replace only the same semantic
    -- group for this resource so `SetEntityInvincible(true)` followed by
    -- `SetPlayerInvincible(false)` cannot leave a stale exception behind, while independent
    -- states (night vision vs thermal vision, alpha vs visibility) remain separately tracked.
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
function WailsSessionSecurityPrivate.hasClientReportActionWindow(target, detectionType)
    if WailsSessionSecurityPrivate.hasInstalledPersistentDetection(target, detectionType) then
        return true
    end
    local categories = WailsSessionSecurityPrivate.clientReportActionCategories[detectionType]
    if type(categories) ~= 'table' then return false end
    local windows = WailsSessionSecurityPrivate.clientReportActionWindows[target]
    if type(windows) ~= 'table' then return false end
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
    return false
end
-- Owner-curated ped models that must never be adjudicated as a model swap. Memoised on the
-- policy table's identity, the same key applyPolicySnapshot already replaces on every accepted
-- commit including the ones that do not advance a revision. A numeric entry is a raw hash and is
-- not hashed a second time, matching policyHashSet's rule for every other model list.
WailsSessionSecurityPrivate.allowedPedModelCache = { policy = nil, set = {} }
function WailsSessionSecurityPrivate.isAllowedPedModel(hash)
    if type(hash) ~= 'number' or hash ~= math.floor(hash) then return false, nil end
    local policy = WailsSessionSecurityPrivate.legacyDetectionPolicy
    local cache = WailsSessionSecurityPrivate.allowedPedModelCache
    if cache.policy ~= policy then
        local set = {}
        -- The two GTA Online freemode bodies are seeded unconditionally. They are what every
        -- framework character creator and multicharacter flow switches between, and the owner
        -- list ships empty, so without this the only escape left was the client witness - which
        -- a creator exhausts by design. Seeding costs no coverage: freemode IS the normal player
        -- state, so arriving at it is not what this detection is looking for. A swap TO an animal,
        -- an NPC or a prop is still adjudicated exactly as before.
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
-- AntiPedModelChange is the one client report whose grant category is structurally unreachable:
-- SetPlayerModel exists only in the client VM, so shared.lua's server-side wrapper never sees it
-- and no `appearance` action window can be issued. Both escapes below are therefore evaluated for
-- this detection alone, in order of strength: the server's own OneSync read of what the player
-- actually is, then the bounded client witness. Neither is reachable from any other detection.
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
-- Record one client-observed movement witness. Every caller-supplied value has already been bound
-- to the unforgeable `source` plus the live token/transport/connection identity before this point;
-- the resource name was verified against the live installer marker. The only thing this adds is a
-- bounded, single-use suppression credit for the server's own Teleport lane. It intentionally does
-- not touch actionGrants, clientReportActionWindows, persistent states or entity intents, so it can
-- never widen any other detection, and it is never pushed back to the client.
function WailsSessionSecurityPrivate.recordClientMovementWitness(target, originResource)
    local epoch = WailsSessionSecurityPrivate.connectionEpochs[target]
    if epoch == nil then return false end
    local now = GetGameTimer()
    local state = WailsSessionSecurityPrivate.clientMovementWitnesses[target]
    if type(state) ~= 'table' or state.connectionEpoch ~= epoch
        or WailsSessionSecurityPrivate.timerElapsed(now, state.windowStartedAt)
            >= WailsSessionSecurityPrivate.clientMovementWitnessWindowMs
    then
        state = { connectionEpoch = epoch, windowStartedAt = now, spent = 0 }
        WailsSessionSecurityPrivate.clientMovementWitnesses[target] = state
    end
    -- A witness that is already pending is refreshed rather than stacked: the budget must count
    -- suppressed adjudications, not how often the wrapper announced itself.
    state.expiresAt = (now + WailsSessionSecurityPrivate.clientMovementWitnessTtlMs)
        % WailsSessionSecurityPrivate.timerModulus
    state.resource = type(originResource) == 'string' and originResource:sub(1, 128) or nil
    return true
end
-- Single-use. Consuming outside the TTL, across a reconnect, past the budget, or after the
-- observing resource stopped being an installed integration resource all fail closed.
function WailsSessionSecurityPrivate.consumeClientMovementWitness(target)
    -- Five distinct reasons can refuse a witness and the caller only ever saw "false", so a
    -- legitimate scripted teleport that got banned looked identical to one that never announced
    -- itself at all. Name the reason: this is the difference between "your resource is not
    -- instrumented" and "your resource teleports more than four times a minute", which need
    -- opposite fixes.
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
    state.spent = state.spent + 1
    state.expiresAt = nil
    logPlayerDev(target, ('movement witness consumed (%d/%d in window, from %s)'):format(
        state.spent,
        WailsSessionSecurityPrivate.clientMovementWitnessBudget,
        tostring(state.resource or 'unknown')
    ))
    return true
end
-- Appearance counterpart of the two functions above. Kept as its own pair rather than a shared
-- parameterised helper on purpose: the two categories must not be able to spend each other's
-- budget, and a future change to one must not silently widen the other.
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
function WailsSessionSecurityPrivate.recordClientHealthRefillWitness(target, originResource, nativeName)
    if nativeName ~= 'SetEntityHealth' and nativeName ~= 'ResurrectPed'
        and nativeName ~= 'ReviveInjuredPed' and nativeName ~= 'NetworkResurrectLocalPlayer'
    then
        return false
    end
    local epoch = WailsSessionSecurityPrivate.connectionEpochs[target]
    if epoch == nil then return false end
    local now = GetGameTimer()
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
-- Weapon counterpart, and the one that differs in kind from the others above - read this before
-- touching the budget, because the budget is not what makes it safe.
--
-- Structural reason it has to exist: AntiWeaponSpawner's inventory lane bans a weapon nobody can
-- be shown to have granted, and the only attribution it has is the server-side ObserveInstalledAction
-- path. Frameworks that hand out weapons client-side - QBCore's inventory/weapon resources, parts of
-- ESX - never reach that path, so every weapon they give is unattributed by construction and the
-- lane banned honest players for owning their own loadout.
--
-- What is different: a movement or appearance witness suppresses exactly one adjudication and then
-- is gone, so a forged one buys a single hop. This one issues the same persistent attribution the
-- server-side export issues, because the weapon stays owned - a time-boxed attribution would simply
-- move the false ban to the moment it expired. The budget therefore bounds spam, NOT a determined
-- attacker: anyone who can send this event names one weapon hash and keeps it. Treat the inventory
-- lane as advisory from here on; it still catches every menu that does not emit the event, which is
-- what it caught before, and it no longer bans players for their own loadout.
--
-- Two things do stay hard, and must stay hard. WeaponBlacklist is adjudicated before attribution is
-- ever consulted in client.lua, so no witness can legitimise a blacklisted weapon. And every mint is
-- logged with the naming resource, so a bypass is visible in the dev log rather than silent.
WailsSessionSecurityPrivate.clientWeaponWitnesses = {}
-- Which resources have already been announced to the operator this boot. The client attribution is
-- the one client-driven path that can legitimise a weapon permanently, so WHO uses it has to be
-- visible without DevMode - a menu abusing it looks exactly like a framework otherwise. One line
-- per resource per boot, not per weapon: at this budget per player that would be a flood, and a
-- flood is what makes an abusing resource invisible.
WailsSessionSecurityPrivate.announcedWeaponAttributionResources = {}
-- Strict mode kills the client attribution path for weapons entirely. Off by default, because
-- turning it on without server-side attribution in place bans every player for their own loadout.
--
-- Deliberately an ACE on Wails' own resource and NOT a RuntimeLicenseSettings key: an additive
-- settings key is a four-place contract where three places fail closed, and it has taken a
-- customer's protection gate down twice (2026-08-30, 2026-08-31). This switch is local to one
-- server, so it does not need to travel and must not be able to break a fleet.
--
-- Resolved ONCE and cached, never per call. A runtime ACE read is not dependable here: on a real
-- customer server IsPrincipalAceAllowed answered `no` for resource.Wails/command minutes after
-- boot where it had demonstrably been true (see the bypass section in AGENTS.md). One early read
-- plus a cache is the shape that survives that, and a switch flipping mid-session is the one thing
-- it must never do - it would start banning honest loadouts halfway through a session.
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
        log('Strict weapon attribution is ON: client observations no longer attribute weapons. '
            .. 'Loadouts must use exports.Wails:AttributeWeapon(serverId, weaponHash).')
    end
    return strict
end
-- Sized against a real loadout, not against an attacker - per the paragraph above, the budget was
-- never the thing standing between a determined one and an attribution. Six was below the honest
-- worst case: a full framework loadout plus a sidearm already exceeds it, and every weapon past the
-- sixth got no attribution and was banned as unattributed. The remaining spam ceiling is the
-- `installed` rate bucket (80/10s), which every one of these messages passes through first and
-- which sits far below this number over the same window.
WailsSessionSecurityPrivate.clientWeaponWitnessBudget = 24
WailsSessionSecurityPrivate.clientWeaponWitnessWindowMs = 60000
function WailsSessionSecurityPrivate.recordClientWeaponWitness(target, originResource, detail)
    local epoch = WailsSessionSecurityPrivate.connectionEpochs[target]
    if epoch == nil then return false end
    -- Bound the claim before it is forwarded. The client normalises names to hashes itself, so both
    -- forms are accepted, but neither may be unbounded or carry framing bytes.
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
        -- The whole point of the switch. Refused before any budget is touched, so forged
        -- observations cannot even be used to reason about budget state.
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
        -- Operator-visible once per window, not per refusal: a resource burning through a budget
        -- sized for a full loadout is the shape worth looking at, and the refusals that follow it
        -- carry no extra information.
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
    -- Unlike the two witnesses above there is no separate consume step: the attribution is the
    -- effect, so the budget is spent where it is issued.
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
--
-- The client keeps its own attribution set (Trusted.installedAllowedWeapons). Until now the server
-- kept none: pushInstalledWeaponUpdate fired the event and forgot it. The server therefore could
-- not answer "was this weapon attributed?" about a report from its own client, and AntiWeaponSpawner's
-- inventory lane banned on whatever the client had concluded from a two-sample window measured in
-- the client's own frames.
--
-- This is a mirror of what was pushed, with the client set's exact semantics: owners per weapon, an
-- owner counts while its resource is started, RemoveWeaponFromPed/RemoveAllPedWeapons drop the
-- owner. It is bounded per session and it is only ever an EXEMPTION source - it can spare a
-- report, it can never create one.
WailsSessionSecurityPrivate.weaponMirrorLimits = { maxHashes = 128 }
WailsSessionSecurityPrivate.weaponAttributionMirror = {} -- [src] = { connectionEpoch, owners = { [hash] = { [resource] = true } }, count }
-- Set the first time any resource other than Wails itself attributes a weapon on this server since
-- boot. It is the one proof that the channel able to legitimise a weapon works here at all: on a
-- server whose weapon givers are not observed, nothing can ever be attributed, every framework
-- loadout looks spawned, and the only thing that decides who gets banned is how fast the client
-- restores it.
WailsSessionSecurityPrivate.weaponAttributionSeenAt = nil
function WailsSessionSecurityPrivate.normalizeWeaponHash(value)
    if type(value) ~= 'number' or value ~= value or value ~= math.floor(value)
        or value < -2147483648 or value > 4294967295
    then
        return nil
    end
    return value % 4294967296
end
-- Same normalisation the client applies to an attribution detail: a name is hashed, a number is
-- taken as a hash, anything else is not an attribution.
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
    -- Read by the held-weapon comparison: a weapon in flight between a giver and the replicated ped
    -- is the one moment client and server legitimately disagree about what is held.
    state.lastGiveAt = GetGameTimer()
    -- The synthetic attribution this resource pushes to resolve a client's suspicion goes through
    -- the same function under its own name. It must not count as proof that real attribution works,
    -- or the first unproven report would switch the very gate that produced it.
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
            -- A Wails-authored entry is written by the arbitration's own fail-open resolution
            -- while the liveness gate is closed (see decideWeaponSuspicion): a placeholder, not
            -- proof. Treating it as started forever would let a weapon that was merely waved
            -- through during an unproven window outlive the gate opening, contradicting "the
            -- first real attribution opens it for good" for exactly the weapons that resolution
            -- touched. Once the gate is open the mechanism it stood in for is proven to work, so
            -- it stops counting - the held-weapon comparison (which never asks the client) is then
            -- free to judge that weapon like any other unattributed one again.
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

function WailsSessionSecurityPrivate.isAlwaysOnClientReport(detectionType)
    return type(detectionType) == 'string'
        and WailsSessionSecurityPrivate.alwaysOnClientReportTypes[detectionType] == true
end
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
    else
        scope = type(scope) == 'table' and scope or {}
        local remainingUses = tonumber(scope.remainingUses) or 1
        if remainingUses ~= math.floor(remainingUses) or remainingUses < 1 or remainingUses > 8 then return false end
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

function WailsSessionSecurityPrivate.isCriticalInstalledEventName(eventName)
    if type(eventName) ~= 'string' then return true end
    local normalized = eventName:lower()
    for _, marker in ipairs({
        'admin', 'money', 'cash', 'bank', 'billing', 'inventory', 'item', 'weapon', 'vehicle',
        'garage', 'job', 'group', 'permission', 'role', 'ban', 'kick', 'delete', 'give', 'remove',
        'purchase', 'reward', 'transfer', 'spawn', 'revive', 'handcuff', 'craft', 'payout',
        'deposit', 'withdraw', 'salary', 'payment',
    }) do
        if normalized:find(marker, 1, true) then return true end
    end
    return false
end

function WailsSessionSecurityPrivate.installedEventCallsiteVerified(
    originResource,
    runtimeKind,
    eventName,
    sourceFile,
    sourceLine,
    rpcName
)
    local resource = WailsSessionSecurityPrivate.sharedInstallerResourceCatalog[originResource]
    if not resource or resource.status ~= 'instrumented' then return false end
    local eventKey = runtimeKind .. '\0' .. eventName .. '\0' .. sourceFile .. '\0' .. tostring(sourceLine)
    if rpcName then
        local rpcKey = runtimeKind .. '\0' .. rpcName .. '\0' .. sourceFile .. '\0' .. tostring(sourceLine)
        -- Frameworks such as ESX/QBCore multiplex concrete callbacks through one generic network
        -- transport. The bridge therefore sees the exact transport callsite, while the concrete
        -- RPC callsite lives in a different consumer resource. Accept either exact form here; the
        -- later installedRpcDestinationVerified check still requires the concrete RPC handler.
        return resource.rpcOutgoing[rpcKey] == true or resource.outgoing[eventKey] == true
    end
    if resource.outgoing[eventKey] == true then return true end
    -- Runtime-mode aliases/external modules may omit a static callsite. Keep that relaxation tied
    -- to framework-startup routes; one dynamic reference must never authorize arbitrary business
    -- events merely because their names evade the critical-word list.
    return resource.exact ~= true
        and not WailsSessionSecurityPrivate.isCriticalInstalledEventName(eventName)
        and WailsSessionSecurityPrivate.isStartupInstalledEventName(eventName)
end

function WailsSessionSecurityPrivate.isStartupInstalledEventName(eventName)
    if type(eventName) ~= 'string' then return false end
    local normalized = eventName:lower()
    for _, marker in ipairs({
        'setupcharacter', 'multicharacter', ':setup', 'character:init',
        'initialize', 'initialise', ':init', ':ready', ':loaded', 'playerloaded',
        'loadplayer', 'session:start', 'session:ready', 'playerjoining',
    }) do
        if normalized:find(marker, 1, true) then return true end
    end
    return false
end

function WailsSessionSecurityPrivate.installedEventDestinationVerified(
    invokingResource,
    runtimeKind,
    eventName,
    rpcName
)
    local resource = WailsSessionSecurityPrivate.sharedInstallerResourceCatalog[invokingResource]
    if not resource or resource.status ~= 'instrumented' then return false end
    if resource.handlers[runtimeKind .. '\0' .. eventName] == true then return true end
    return resource.exact ~= true and rpcName == nil
        and not WailsSessionSecurityPrivate.isCriticalInstalledEventName(eventName)
        and WailsSessionSecurityPrivate.isStartupInstalledEventName(eventName)
end

function WailsSessionSecurityPrivate.installedRpcDestinationVerified(rpcName, eventName)
    local luaKey = 'lua\0' .. rpcName
    local jsKey = 'js\0' .. rpcName
    for _, resource in pairs(WailsSessionSecurityPrivate.sharedInstallerResourceCatalog) do
        if resource.status == 'instrumented'
            and (resource.rpcHandlers[luaKey] == true or resource.rpcHandlers[jsKey] == true)
        then
            return true
        end
    end
    return false
end

function WailsSessionSecurityPrivate.isAutoClientLoaderResource(invokingResource)
    if Wails.RuntimeSettings.AutoClientLoader ~= true
        or not WailsSessionSecurityPrivate.isInstalledIntegrationResource(invokingResource)
    then
        return false
    end
    local markerOk, marker = trustedPcall(
        GetResourceMetadata,
        invokingResource,
        'wails_auto_clientloader',
        0
    )
    return markerOk and marker == '1'
end

function WailsSessionSecurityPrivate.beginAutoClientLoaderBootstrap(src, invokingResource)
    if not WailsSessionSecurityPrivate.isAutoClientLoaderResource(invokingResource) then return false end
    local connectionEpoch = WailsSessionSecurityPrivate.connectionEpochs[src]
    if connectionEpoch == nil or GetPlayerName(src) == nil then return false end
    local state = WailsSessionSecurityPrivate.autoClientLoaderBootstraps[src]
    if not state or state.connectionEpoch ~= connectionEpoch then
        state = { connectionEpoch = connectionEpoch, resources = {} }
        WailsSessionSecurityPrivate.autoClientLoaderBootstraps[src] = state
    end
    state.resources[invokingResource] = {
        phase = 'bootstrap',
        expiresAt = (GetGameTimer() + 10000) % WailsSessionSecurityPrivate.timerModulus,
    }
    return true
end

function WailsSessionSecurityPrivate.completeAutoClientLoaderBootstrap(src, invokingResource, failed)
    local state = WailsSessionSecurityPrivate.autoClientLoaderBootstraps[src]
    if not state or state.connectionEpoch ~= WailsSessionSecurityPrivate.connectionEpochs[src]
        or type(state.resources) ~= 'table'
    then
        return false
    end
    local entry = state.resources[invokingResource]
    if type(entry) ~= 'table' or entry.phase == 'strict' then return false end
    if failed == true then
        entry.phase = 'strict'
        entry.expiresAt = nil
    else
        -- Loaded chunks may have scheduled their first framework requests for the next Cfx tick.
        -- Keep only the already-validated bootstrap route alive briefly while those threads drain.
        entry.phase = 'draining'
        entry.expiresAt = (GetGameTimer() + 3000) % WailsSessionSecurityPrivate.timerModulus
    end
    return true
end

function WailsSessionSecurityPrivate.promoteAutoClientLoaderBootstrap(src, invokingResource)
    local state = WailsSessionSecurityPrivate.autoClientLoaderBootstraps[src]
    if not state or state.connectionEpoch ~= WailsSessionSecurityPrivate.connectionEpochs[src]
        or type(state.resources) ~= 'table'
    then
        return false
    end
    local entry = state.resources[invokingResource]
    if type(entry) ~= 'table' then return false end
    entry.phase = 'strict'
    entry.expiresAt = nil
    return true
end

function WailsSessionSecurityPrivate.allowAutoClientLoaderBootstrapEvent(
    src,
    invokingResource,
    runtimeKind,
    eventName,
    payload
)
    local state = WailsSessionSecurityPrivate.autoClientLoaderBootstraps[src]
    if not state or state.connectionEpoch ~= WailsSessionSecurityPrivate.connectionEpochs[src]
        or type(state.resources) ~= 'table'
        or not WailsSessionSecurityPrivate.isAutoClientLoaderResource(invokingResource)
    then
        return false
    end
    local entry = state.resources[invokingResource]
    if type(entry) ~= 'table' or entry.phase ~= 'bootstrap' and entry.phase ~= 'draining'
        or type(entry.expiresAt) ~= 'number'
    then
        return false
    end
    local now = GetGameTimer()
    if WailsSessionSecurityPrivate.timerReached(now, entry.expiresAt) then
        entry.phase = 'strict'
        entry.expiresAt = nil
        return false
    end

    local rpcName = type(payload) == 'table'
        and WailsSessionSecurityPrivate.normalizeInstalledRpcName(payload.rpcName) or nil
    -- The fallback exists only to let ordinary framework boot requests establish the client.
    -- RPC multiplexers and security-sensitive routes always require their exact signed intent.
    if rpcName ~= nil or WailsSessionSecurityPrivate.isCriticalInstalledEventName(eventName) then
        return false
    end
    local resource = WailsSessionSecurityPrivate.sharedInstallerResourceCatalog[invokingResource]
    if not resource or resource.status ~= 'instrumented'
        or not WailsSessionSecurityPrivate.installedEventDestinationVerified(
            invokingResource,
            runtimeKind,
            eventName
        )
    then
        return false
    end
    local prefix = runtimeKind .. '\0' .. eventName .. '\0'
    local outgoingVerified = false
    for callsiteKey in pairs(resource.outgoing) do
        if callsiteKey:sub(1, #prefix) == prefix then
            outgoingVerified = true
            break
        end
    end
    if not outgoingVerified then return false end
    local policyAllowed = WailsSessionSecurityPrivate.allowInstalledEventPolicy(
        src,
        invokingResource,
        invokingResource,
        eventName,
        nil,
        payload
    )
    return policyAllowed == true
end

function WailsSessionSecurityPrivate.allowInstalledEventPolicy(
    src,
    originResource,
    invokingResource,
    eventName,
    rpcName,
    payload
)
    if type(payload) ~= 'table' or payload.valid ~= true
        or type(payload.count) ~= 'number' or payload.count ~= math.floor(payload.count)
        or payload.count < 0 or payload.count > 32
        or type(payload.bytes) ~= 'number' or payload.bytes ~= math.floor(payload.bytes)
        or payload.bytes < 0 or payload.bytes > 65536
        or type(payload.depth) ~= 'number' or payload.depth ~= math.floor(payload.depth)
        or payload.depth < 0 or payload.depth > 6
    then
        return false, 'payload'
    end
    local criticalEvent = WailsSessionSecurityPrivate.isCriticalInstalledEventName(eventName)
        or rpcName ~= nil and WailsSessionSecurityPrivate.isCriticalInstalledEventName(rpcName)
    if criticalEvent then
        if payload.count > 16 or payload.bytes > 16384 or payload.depth > 4 then
            return false, 'critical-payload'
        end
        local transportState = transportWatch[src]
        local ped = GetPlayerPed(src)
        if not transportState or transportState.ready ~= true or sessionTokens[src] == nil
            or not ped or ped == 0 or not DoesEntityExist(ped)
            or NetworkGetEntityOwner(ped) ~= src
            or type(GetPlayerRoutingBucket(src)) ~= 'number'
        then
            return false, 'critical-player-state'
        end
    end
    local now = GetGameTimer()
    local function consumeBucket(key, limit, windowMs)
        local bucket = WailsSessionSecurityPrivate.installedEventPolicyBuckets[key]
        if not bucket or now < bucket.startedAt or now - bucket.startedAt >= windowMs then
            bucket = { startedAt = now, count = 0 }
            WailsSessionSecurityPrivate.installedEventPolicyBuckets[key] = bucket
        end
        bucket.count = bucket.count + 1
        return bucket.count <= limit
    end
    if not consumeBucket(tostring(src) .. '\0aggregate', 120, 5000) then return false, 'aggregate-rate' end
    local exactKey = table.concat({
        tostring(src), originResource, invokingResource, eventName, rpcName or '-'
    }, '\0')
    if not consumeBucket(exactKey, criticalEvent and 20 or 40, 5000) then return false, 'event-rate' end
    return true
end

function WailsSessionSecurityPrivate.noteInstalledEventRejection(src, reason, eventName, resource)
    local key = table.concat({ tostring(src), tostring(reason), tostring(eventName), tostring(resource) }, '\0')
    local now = GetGameTimer()
    local last = WailsSessionSecurityPrivate.installedEventRejectLogs[key]
    if last and now >= last and now - last < 5000 then return end
    WailsSessionSecurityPrivate.installedEventRejectLogs[key] = now
    if type(WailsSessionSecurityPrivate.logInstalledEventReject) == 'function' then
        WailsSessionSecurityPrivate.logInstalledEventReject(src, reason, eventName, resource)
    end
end

function WailsSessionSecurityPrivate.recordInstalledServerEventIntent(
    src,
    originResource,
    runtimeKind,
    eventName,
    sourceFile,
    sourceLine,
    rpcName,
    sequence
)
    if type(src) ~= 'number' or src <= 0
        or runtimeKind ~= 'lua' and runtimeKind ~= 'js'
        or type(eventName) ~= 'string' or #eventName < 1 or #eventName > 160
        or eventName:find('[%z\r\n]') ~= nil
        or not WailsSessionSecurityPrivate.normalizeInstalledSourcePath(sourceFile)
        or WailsSessionSecurityPrivate.normalizeInstalledRpcName(rpcName) == false
        or type(sourceLine) ~= 'number' or sourceLine ~= math.floor(sourceLine)
        or sourceLine < 1 or sourceLine > 10000000
        or type(sequence) ~= 'number' or sequence ~= math.floor(sequence)
        or sequence < 1 or sequence > 9007199254740991
        or not WailsSessionSecurityPrivate.isInstalledIntegrationResource(originResource)
    then
        return false
    end
    sourceFile = WailsSessionSecurityPrivate.normalizeInstalledSourcePath(sourceFile)
    rpcName = WailsSessionSecurityPrivate.normalizeInstalledRpcName(rpcName)
    local connectionEpoch = WailsSessionSecurityPrivate.connectionEpochs[src]
    if connectionEpoch == nil then return false end
    local state = WailsSessionSecurityPrivate.installedServerEventIntents[src]
    if not state or state.connectionEpoch ~= connectionEpoch then
        state = { connectionEpoch = connectionEpoch, events = {}, eventCount = 0, sequences = {} }
        WailsSessionSecurityPrivate.installedServerEventIntents[src] = state
    end
    local bridgeKey = originResource .. '\0' .. runtimeKind
    local lastSequence = state.sequences[bridgeKey] or 0
    if sequence <= lastSequence then return false end
    local callsiteVerified = WailsSessionSecurityPrivate.installedEventCallsiteVerified(
        originResource,
        runtimeKind,
        eventName,
        sourceFile,
        sourceLine,
        rpcName
    )
    if not callsiteVerified then
        WailsSessionSecurityPrivate.noteInstalledEventRejection(src, 'unverified-callsite', eventName, originResource)
        return false
    end

    local now = GetGameTimer()
    local queue = state.events[eventName]
    if not queue then
        if state.eventCount >= 128 then return false end
        queue = {}
        state.events[eventName] = queue
        state.eventCount = state.eventCount + 1
    end
    for index = #queue, 1, -1 do
        if WailsSessionSecurityPrivate.timerReached(now, queue[index].expiresAt) then
            table.remove(queue, index)
        end
    end
    while #queue >= 8 do table.remove(queue, 1) end
    -- Advance the bridge sequence only after the complete catalog/callsite check succeeded and the
    -- intent can actually be queued. Invalid high sequences must not poison subsequent valid calls.
    state.sequences[bridgeKey] = sequence
    queue[#queue + 1] = {
        expiresAt = (now + 1500) % WailsSessionSecurityPrivate.timerModulus,
        originResource = originResource,
        originRuntime = runtimeKind,
        sourceFile = sourceFile,
        sourceLine = sourceLine,
        rpcName = rpcName,
        sequence = sequence,
        callsiteVerified = callsiteVerified,
        consumedResources = {},
    }
    return true
end
function WailsSessionSecurityPrivate.consumeInstalledServerEventIntent(src, invokingResource, runtimeKind, eventName, payload)
    if type(src) ~= 'number' or src <= 0
        or runtimeKind ~= 'lua' and runtimeKind ~= 'js'
        or type(eventName) ~= 'string' or #eventName < 1 or #eventName > 160
        or eventName:find('[%z\r\n]') ~= nil
        -- During an ignore/uninstall transition the currently running target VM can still carry
        -- the old hook. Recognize that live marker here so compatibility adjudication happens
        -- before the newer policy/catalog would reject the resource outright.
        or not WailsSessionSecurityPrivate.isLiveInstalledHookResource(invokingResource)
    then
        return false
    end
    local rpcName = type(payload) == 'table'
        and WailsSessionSecurityPrivate.normalizeInstalledRpcName(payload.rpcName) or nil
    if type(payload) == 'table' and payload.rpcName ~= nil and rpcName == false then return false end
    local state = WailsSessionSecurityPrivate.installedServerEventIntents[src]
    if not state or state.connectionEpoch ~= WailsSessionSecurityPrivate.connectionEpochs[src] then
        return false
    end
    local queue = state.events[eventName]
    if not queue then return false end
    local now = GetGameTimer()
    for index = #queue, 1, -1 do
        local intent = queue[index]
        if WailsSessionSecurityPrivate.timerReached(now, intent.expiresAt) then
            table.remove(queue, index)
        end
    end
    if #queue == 0 then
        state.events[eventName] = nil
        state.eventCount = math.max(0, state.eventCount - 1)
        return false
    end
    for index = 1, #queue do
        local intent = queue[index]
        if intent.rpcName == rpcName and intent.consumedResources[invokingResource] ~= true then
            local destinationVerified = WailsSessionSecurityPrivate.installedEventDestinationVerified(
                invokingResource,
                runtimeKind,
                eventName,
                rpcName
            )
            local rpcDestinationVerified = rpcName == nil
                or WailsSessionSecurityPrivate.installedRpcDestinationVerified(rpcName, eventName)
            if not intent.callsiteVerified or not destinationVerified or not rpcDestinationVerified then
                WailsSessionSecurityPrivate.noteInstalledEventRejection(
                    src,
                    'unverified-route',
                    eventName,
                    invokingResource
                )
                return false
            end
            local policyAllowed, policyReason = WailsSessionSecurityPrivate.allowInstalledEventPolicy(
                src,
                intent.originResource,
                invokingResource,
                eventName,
                rpcName,
                payload
            )
            if not policyAllowed then
                WailsSessionSecurityPrivate.noteInstalledEventRejection(
                    src,
                    policyReason,
                    eventName,
                    invokingResource
                )
                return false
            end
            intent.consumedResources[invokingResource] = true
            return true
        end
    end
    return false
end
function WailsSessionSecurityPrivate.broadcastClientPolicy()
    for _, playerId in ipairs(GetPlayers()) do
        local target = tonumber(playerId)
        if target then
            WailsSessionSecurityPrivate.pushDetectionConfig(target)
            WailsSessionSecurityPrivate.pushGameplayProof(target)
        end
    end
end
function WailsSessionSecurityPrivate.validatePolicySnapshot(snapshot)
    if type(snapshot) ~= 'table'
        or type(snapshot.policyRevision) ~= 'number'
        or snapshot.policyRevision ~= math.floor(snapshot.policyRevision)
        or snapshot.policyRevision < 1
        or snapshot.policyRevision > 2147483647
        or type(snapshot.gameplayProofEnabled) ~= 'boolean'
    then
        return nil
    end
    local cleanConfig =
        WailsSessionSecurityPrivate.validateDetectionConfiguration(snapshot.configuration)
    local cleanRuntimeSettings =
        WailsSessionSecurityPrivate.validateRuntimeSettings(snapshot.runtimeSettings)
    local legacyPolicySource = snapshot.legacyDetectionPolicy
        or WailsSessionSecurityPrivate.disabledLegacyDetectionPolicyFallback()
    local cleanLegacyPolicy =
        WailsSessionSecurityPrivate.validateLegacyDetectionPolicy(legacyPolicySource)
    if not cleanConfig or not cleanRuntimeSettings or not cleanLegacyPolicy
        or not WailsSessionSecurityPrivate.legacyDetectionPolicyCompatible(cleanConfig, cleanLegacyPolicy)
    then
        return nil
    end
    return {
        policyRevision = snapshot.policyRevision,
        configuration = cleanConfig,
        runtimeSettings = cleanRuntimeSettings,
        gameplayProofEnabled = snapshot.gameplayProofEnabled,
        legacyDetectionPolicy = cleanLegacyPolicy,
    }
end

function WailsSessionSecurityPrivate.sharedInstallerSettingsFingerprint(runtimeSettings)
    runtimeSettings = type(runtimeSettings) == 'table' and runtimeSettings or {}
    local ignored = {}
    for _, value in ipairs(runtimeSettings.IgnoredScripts or {}) do
        if type(value) == 'string' then ignored[#ignored + 1] = value:lower() end
    end
    table.sort(ignored)
    return (runtimeSettings.AutoClientLoader == true and '1' or '0')
        .. '\0' .. table.concat(ignored, '\0')
end

function WailsSessionSecurityPrivate.commitPolicySnapshot(snapshot, broadcast)
    if type(snapshot) ~= 'table' then return false end
    -- This requirement is evaluated against the just-authenticated snapshot before it becomes
    -- live. The checker is installed before the first connection thread can call this function;
    -- the defensive nil guard keeps isolated Lua contract vectors independent from FXServer APIs.
    local enforceNpcPopulationRequirement = WailsSessionSecurityPrivate.enforceNpcPopulationRequirement
    if type(enforceNpcPopulationRequirement) == 'function'
        and not enforceNpcPopulationRequirement(snapshot.legacyDetectionPolicy)
    then
        return false
    end
    local previousConfig = detectionConfig
    local previousConfigRevision = WailsSessionSecurityPrivate.detectionConfigRevision
    local previousPolicyRevision = WailsSessionSecurityPrivate.controlPlanePolicyRevision
    local previousInstallerSettings =
        WailsSessionSecurityPrivate.sharedInstallerSettingsFingerprint(Wails.RuntimeSettings)
    local previousAutoClientLoader = type(Wails.RuntimeSettings) == 'table'
        and Wails.RuntimeSettings.AutoClientLoader == true
    -- Gameplay proof is controlled only by the authenticated policy snapshot. Keeping the
    -- decision at this boundary prevents an unsigned client or local resource from enabling
    -- evidence capture, while allowing the Panel's signed setting to activate the existing
    -- capture, solo-session and first-frame screenshot pipeline.
    local effectiveGameplayProofEnabled = snapshot.gameplayProofEnabled == true
    local disablePendingEvidence = gameplayProofEnabled
        and not effectiveGameplayProofEnabled

    if broadcast then
        WailsSessionSecurityPrivate.recordDetectionConfigSnapshot(
            previousConfig,
            previousConfigRevision
        )
    end
    detectionConfig = snapshot.configuration
    WailsSessionSecurityPrivate.legacyDetectionPolicy = snapshot.legacyDetectionPolicy
    Wails.RuntimeSettings = snapshot.runtimeSettings
    WailsSessionSecurityPrivate.gameplayBypassPolicyGeneration =
        WailsSessionSecurityPrivate.gameplayBypassPolicyGeneration + 1
    -- Before the snapshot dump, so a policy that just turned diagnostics on shows its own arrival.
    WailsSessionSecurityPrivate.applyRuntimeAdminSettings(snapshot.runtimeSettings)
    WailsSessionSecurityPrivate.reconcileFxServerDetectionProtections(detectionConfig)
    WailsSessionSecurityPrivate.applyBlockedNetGameEvents(detectionConfig)
    WailsSessionSecurityPrivate.logPolicySnapshot(snapshot, 'policy applied')
    gameplayProofEnabled = effectiveGameplayProofEnabled
    WailsSessionSecurityPrivate.controlPlanePolicyRevision = snapshot.policyRevision

    local currentInstallerSettings =
        WailsSessionSecurityPrivate.sharedInstallerSettingsFingerprint(Wails.RuntimeSettings)
    if previousPolicyRevision == 0 then
        WailsSessionSecurityPrivate.sharedInstallerReconcilePending = true
        if WailsSessionSecurityPrivate.sharedInstallerAdmissionState ~= 'restart_pending' then
            WailsSessionSecurityPrivate.sharedInstallerAdmissionState = 'pending'
        end
    elseif previousInstallerSettings ~= currentInstallerSettings then
        WailsSessionSecurityPrivate.sharedInstallerReconcilePending = true
        WailsSessionSecurityPrivate.sharedInstallerForceRestartPending =
            WailsSessionSecurityPrivate.sharedInstallerForceRestartPending
            or previousAutoClientLoader ~= (Wails.RuntimeSettings.AutoClientLoader == true)
        if WailsSessionSecurityPrivate.sharedInstallerAdmissionState ~= 'restart_pending' then
            WailsSessionSecurityPrivate.sharedInstallerAdmissionState = 'pending'
        end
    elseif WailsSessionSecurityPrivate.sharedInstallerPolicyRevision == previousPolicyRevision then
        -- Detection-only policy changes do not invalidate the manifest/catalog relationship.
        WailsSessionSecurityPrivate.sharedInstallerPolicyRevision = snapshot.policyRevision
    end

    if not broadcast then return true end
    WailsSessionSecurityPrivate.detectionConfigRevision = previousConfigRevision + 1
    WailsSessionSecurityPrivate.gameplayProofRevision =
        WailsSessionSecurityPrivate.gameplayProofRevision + 1
    if disablePendingEvidence then
        for captureSrc, capture in pairs(pendingEvidenceCaptures) do
            pendingEvidenceCaptures[captureSrc] = nil
            trustedPcall(function()
                exports[resourceName]:wailsTransportSetEvidenceWindow(
                    captureSrc,
                    capture.captureId,
                    false
                )
            end)
            capture.promise:resolve(nil)
        end
    end
    WailsSessionSecurityPrivate.broadcastClientPolicy()
    return true
end

local function getCrossChannelLiveness(src)
    local state = crossChannelLiveness[src]
    if state then return state end
    state = {
        liveStateTotal = 0,
        liveStateEstablished = false,
        heartbeatTotal = 0,
        heartbeatEstablished = false,
        clientReadyIssued = false,
        clientReadyConfirmed = false,
        -- A bounded compatibility window is used only when the installer cannot prove a complete
        -- cross-resource route graph. It lets non-critical framework startup events finish, then
        -- expires even if that server remains in compatibility mode.
        installedEventCompatibilityUntil =
            (GetGameTimer() + 120000) % WailsSessionSecurityPrivate.timerModulus,
        lastHeartbeatAt = 0,
        lastLiveStateAt = 0,
        liveStateSuccessesSinceHeartbeat = 0,
        heartbeatSuccessesSinceLiveState = 0,
        counterLeadConfirmations = 0,
        counterLeadFirstAt = 0,
    }
    crossChannelLiveness[src] = state
    return state
end

WailsSessionSecurityPrivate.isHeartbeatSchedulerGraceActive = function(now)
    if WailsSessionSecurityPrivate.heartbeatSchedulerGraceUntil == 0 then return false end
    if WailsSessionSecurityPrivate.timerReached(
        now,
        WailsSessionSecurityPrivate.heartbeatSchedulerGraceUntil
    ) then
        WailsSessionSecurityPrivate.heartbeatSchedulerGraceUntil = 0
        return false
    end
    return true
end

WailsSessionSecurityPrivate.resetCrossChannelDesyncConfirmations = function(state)
    if type(state) ~= 'table' then return end
    state.liveStateSuccessesSinceHeartbeat = 0
    state.heartbeatSuccessesSinceLiveState = 0
    state.counterLeadConfirmations = 0
    state.counterLeadFirstAt = 0
end

WailsSessionSecurityPrivate.openHeartbeatSchedulerGrace = function(now)
    WailsSessionSecurityPrivate.heartbeatSchedulerGraceUntil =
        (now + WailsSessionSecurityPrivate.heartbeatMonitorHitchGraceMs)
            % WailsSessionSecurityPrivate.timerModulus
    for src in pairs(heartbeatMissPending) do
        heartbeatMissPending[src] = nil
    end
    for _, state in pairs(crossChannelLiveness) do
        WailsSessionSecurityPrivate.resetCrossChannelDesyncConfirmations(state)
    end
end

-- Measure the watchdog's own scheduling delay before judging a client. A delayed watchdog means
-- FXServer itself could not observe either lane on time; that interval is unsuitable evidence for
-- a client-side desync. The bounded grace merely clears accumulated suspicion. Valid MAC/session
-- checks continue normally, and a genuinely stopped lane is isolated and confirmed after it ends.
WailsSessionSecurityPrivate.noteHeartbeatMonitorTick = function(now)
    local elapsed = WailsSessionSecurityPrivate.timerElapsed(
        now,
        WailsSessionSecurityPrivate.heartbeatMonitorLastCheckAt
    )
    WailsSessionSecurityPrivate.heartbeatMonitorLastCheckAt = now
    if elapsed > WailsSessionSecurityPrivate.heartbeatMonitorHitchThresholdMs then
        WailsSessionSecurityPrivate.openHeartbeatSchedulerGrace(now)
        return true, elapsed
    end
    return WailsSessionSecurityPrivate.isHeartbeatSchedulerGraceActive(now), elapsed
end

-- Returns true only after both authenticated lanes were established, live_state has been stale
-- for a full miss window, and four further valid heartbeats arrived. A server-scheduler hitch or
-- a short framework stall resets the confirmation run instead of turning ordinary lag into a kick.
local function noteAcceptedHeartbeat(
    src,
    acceptedAt,
    clientReadyWitness,
    securityPulsesReady,
    policyCurrent,
    schedulerGraceActive
)
    local state = getCrossChannelLiveness(src)
    local watchState = transportWatch[src]
    if state.heartbeatTotal == 0 then
        WailsSessionSecurityPrivate.logBootstrapStage(
            src,
            watchState,
            'first_heartbeat',
            'authenticated=true'
        )
    end
    state.heartbeatTotal = state.heartbeatTotal + 1
    if clientReadyWitness then
        if not state.clientReadyConfirmed then
            WailsSessionSecurityPrivate.logBootstrapStage(
                src,
                watchState,
                'ready_confirmed',
                ('heartbeat_total=%d live_state_total=%d'):format(
                    state.heartbeatTotal,
                    state.liveStateTotal
                )
            )
        end
        state.clientReadyConfirmed = true
    end
    -- Ready is a session-bound state machine, not a one-shot notification. Keep sending it until
    -- the client proves in its independently authenticated heartbeat that the handler ran.
    if state.heartbeatTotal >= REQUIRED_HEARTBEAT_SUCCESSES
        and state.liveStateEstablished
        and securityPulsesReady
        and policyCurrent
        and not state.clientReadyConfirmed
    then
        state.clientReadyIssued = true
        WailsSessionSecurityPrivate.logBootstrapStage(
            src,
            watchState,
            'ready_issued',
            ('heartbeat_total=%d live_state_total=%d'):format(
                state.heartbeatTotal,
                state.liveStateTotal
            )
        )
        TriggerClientEvent(HEARTBEAT_READY_EVENT, src, sessionTokens[src], state.heartbeatTotal)
    end
    if state.heartbeatTotal >= CROSS_CHANNEL_REQUIRED_SUCCESSES then
        state.heartbeatEstablished = true
    end
    state.lastHeartbeatAt = acceptedAt
    state.liveStateSuccessesSinceHeartbeat = 0
    if schedulerGraceActive
        or not state.liveStateEstablished or state.lastLiveStateAt == 0 or
       WailsSessionSecurityPrivate.timerElapsed(acceptedAt, state.lastLiveStateAt)
            <= CLIENT_HEARTBEAT_MISS_THRESHOLD_MS then
        state.heartbeatSuccessesSinceLiveState = 0
        return false
    end

    state.heartbeatSuccessesSinceLiveState = state.heartbeatSuccessesSinceLiveState + 1
    return state.heartbeatSuccessesSinceLiveState >= CROSS_CHANNEL_REQUIRED_SUCCESSES
end

-- Counter distance is only corroboration. Network reordering and a busy client can produce one
-- old heartbeat while independently authenticated live_state frames are already newer. Require
-- four consecutive heartbeats and six seconds of sustained lead before forcing a fresh session.
WailsSessionSecurityPrivate.noteLiveStateCounterLead = function(
    state,
    acceptedAt,
    acceptedLiveStateCounter,
    heartbeatLiveStateCounter,
    schedulerGraceActive
)
    local lead = type(acceptedLiveStateCounter) == 'number'
        and type(heartbeatLiveStateCounter) == 'number'
        and (acceptedLiveStateCounter - heartbeatLiveStateCounter)
        or 0
    if schedulerGraceActive or lead <= WailsSessionSecurityPrivate.liveStateHeartbeatCounterSlack then
        state.counterLeadConfirmations = 0
        state.counterLeadFirstAt = 0
        return false, lead
    end
    if state.counterLeadConfirmations == 0 then
        state.counterLeadFirstAt = acceptedAt
    end
    state.counterLeadConfirmations = state.counterLeadConfirmations + 1
    return state.counterLeadConfirmations
            >= WailsSessionSecurityPrivate.crossChannelCounterLeadConfirmations
        and WailsSessionSecurityPrivate.timerElapsed(acceptedAt, state.counterLeadFirstAt)
            >= WailsSessionSecurityPrivate.crossChannelCounterLeadMinMs,
        lead
end

-- Returns true only once two valid live_state frames have first established the channel. Its
-- payload remains display-only; this only records that the independently authenticated transport
-- itself reached the server.
local function noteAcceptedLiveState(src, acceptedAt)
    local state = getCrossChannelLiveness(src)
    local watchState = transportWatch[src]
    if state.liveStateTotal == 0 then
        WailsSessionSecurityPrivate.logBootstrapStage(
            src,
            watchState,
            'first_live_state',
            'authenticated=true'
        )
    end
    state.liveStateTotal = state.liveStateTotal + 1
    state.lastLiveStateAt = acceptedAt
    if state.liveStateTotal >= CROSS_CHANNEL_REQUIRED_SUCCESSES then
        if not state.liveStateEstablished then
            WailsSessionSecurityPrivate.logBootstrapStage(
                src,
                watchState,
                'live_state_established',
                ('frames=%d'):format(state.liveStateTotal)
            )
        end
        state.liveStateEstablished = true
    end
    state.liveStateSuccessesSinceHeartbeat = state.liveStateSuccessesSinceHeartbeat + 1
    state.heartbeatSuccessesSinceLiveState = 0
end

-- At the final heartbeat-miss confirmation, require proof that live_state is still active rather
-- than merely having arrived early in the interval: four valid frames after the last heartbeat and
-- one within the last 3.5 seconds. This is the inverse of noteAcceptedHeartbeat above.
local function didLiveStateOutliveHeartbeat(src, lastHeartbeatAt, now)
    local state = crossChannelLiveness[src]
    return state ~= nil
        and state.heartbeatEstablished
        and state.liveStateEstablished
        and state.lastHeartbeatAt == lastHeartbeatAt
        and WailsSessionSecurityPrivate.timerDelta(state.lastLiveStateAt, lastHeartbeatAt) > 0
        and state.liveStateSuccessesSinceHeartbeat >= CROSS_CHANNEL_REQUIRED_SUCCESSES
        and WailsSessionSecurityPrivate.timerElapsed(now, state.lastLiveStateAt)
            <= CROSS_CHANNEL_LIVE_STATE_FRESHNESS_MS
end

-- Ban enforcement: a local cache of every banned raw identifier ([identifier] = { category, banId,
-- appealDiscordUrl }), so a banned player is rejected at playerConnecting instead of being able to
-- rejoin freely. Sourced from the Panel (the getBans path), refreshed periodically, and topped up
-- instantly whenever this server issues a ban so a just-banned player can't reconnect before the
-- next refresh window. banId/appealDiscordUrl feed the playerConnecting ban card and may be absent
-- for a few seconds on a just-issued ban (backfilled by the next refreshBanList).
local bannedIdentifiers = {}
local BAN_REFRESH_INTERVAL_MS = 10000
local banListLoaded = false -- true after the first successful ban-list load (a health self-check)
-- Fail closed: this resource is also the server's admission gate. It only opens after the
-- Panel connection is authenticated and the current ban list has been fetched.
local protectionGateOpen = false
local protectionLockdownAnnounced = false
local refreshBanList
-- Adding a locally issued ban is purely additive and never invalidates an in-flight authoritative
-- snapshot: queueOfflineBan already registered the same identifiers in the reconciliation overlay,
-- and mergeReconciliationOverlay re-applies them on top of every fetched snapshot. Counting these
-- writes as a conflicting mutation made refreshBanList supersede itself on every single ban - the
-- ban pipeline mutates the cache at its durable boundary and again on the ingress ACK, while the
-- refresh holds its snapshot across a multi-second queue flush. That produced a fake
-- "License server connection lost" plus a reconnect storm on every ban. Track them separately so
-- the supersession guard still catches a genuinely conflicting publish.
WailsSessionSecurityPrivate.cacheBannedIdentifier = function(identifier, cacheEntry)
    if identifier == nil then return false end
    bannedIdentifiers[identifier] = cacheEntry
    WailsSessionSecurityPrivate.banCacheAdditiveRevision =
        WailsSessionSecurityPrivate.banCacheAdditiveRevision + 1
    return true
end

-- ---------------------------------------------------------------------------
-- Console output — operator (consumer) view vs. developer view.
--
-- DEV = false is the SHIPPING DEFAULT: a clean, branded operator console — a status banner plus
-- only the events an operator cares about (connect, bans, updates). Flip DEV = true LOCALLY for
-- the full verbose transport/diagnostic trace. This single flag also switches ingress.js's logging
-- (pushed to it via wailsSetLogMode at boot), so the whole resource has exactly one switch.
-- Always ship with DEV = false.
-- ---------------------------------------------------------------------------
-- Boot default only. The authenticated policy snapshot owns this from the first successful
-- connect onwards (see applyRuntimeAdminSettings below): it is an admin-only entry in
-- RuntimeLicenseSettings, so staff can turn diagnostics on for one license from the Panel instead
-- of shipping a build with the flag flipped. Everything before that first snapshot - bootstrap,
-- auth, a failed connect - stays on this value, which is why it must remain false.
local DEV = false

-- Auto-update on boot: hardcoded switch (customers only get the pre-built zip, no server.cfg knob).
-- ON by default. Set to false in code to disable. When on, the resource pulls the latest signed
-- bundle from the Panel at boot, writes its own files, and self-restarts.
-- OFF while we're actively testing (standing instruction from the user, 2026-07-24, reconfirmed
-- 2026-07-25 after this drifted back to true) - an in-progress test build self-overwriting/
-- restarting mid-session is exactly what this must not do right now. Flip back to true only right
-- before a real customer-facing build, never as a routine edit.
local AUTO_UPDATE = true

-- Both flags become policy the moment an authenticated snapshot commits. Defined here rather than
-- at the commit site because these two locals are declared above it; the commit function only ever
-- runs after the whole chunk loaded, so calling forward through this table is safe.
-- Deliberately NOT applied to the self-heal path: that runs on a hard auth failure, where no
-- snapshot exists and the boot default has to decide whether a broken fleet may repair itself.
WailsSessionSecurityPrivate.applyRuntimeAdminSettings = function(runtimeSettings)
    if type(runtimeSettings) ~= 'table' then return end
    DEV = runtimeSettings.DevMode == true
    -- Same value, reachable from the push helpers defined above this declaration. Assigned here so
    -- the two can never disagree: this is the only place either is written after boot.
    WailsSessionSecurityPrivate.devMode = DEV
    AUTO_UPDATE = runtimeSettings.AutoUpdate == true
end

local WAILS_TAG = '^0[^1Wails^0] '

-- Staff-only devlog stream (2026-07-24, user-requested): every log/logOk/logWarn/logDev call also
-- gets buffered here and periodically flushed to ingress.js for envelope encryption (see
-- wailsReportDevLogs in ingress.js) and storage in the Panel, visible only to real Wails staff
-- (User.isAdmin - the global role gating /admin - never the per-license Owner/MANAGE_ADMINS tier
-- that already gates ban reasons; explicitly NOT visible to the license owner). This is
-- deliberately independent of the DEV flag below: logDev's own local print stays gated on DEV (no
-- change to existing on-console behavior), but the whole point of this stream is to see what's
-- happening on a live customer server where DEV is false and logDev would otherwise print nothing
-- at all. Capped, not cleared on a failed flush, so a temporary ingress outage - often exactly
-- when something worth seeing is happening - doesn't silently lose recent context; oldest entries
-- drop first once full.
local DEVLOG_STATE = {
    serverMaxBuffer = 200,
    serverBuffer = {},
    playerMaxBuffer = 100,
    playerMaxBuffers = 128,
    playerBuffers = {}, -- [playerLicense] = { playerLicense, playerName, entries }
    playerLicenseBySource = {}, -- [serverId] = playerLicense
    playerBufferCount = 0,
    playerFlushInFlight = {},
}

local function pushDevLog(severity, message)
    if #DEVLOG_STATE.serverBuffer >= DEVLOG_STATE.serverMaxBuffer then table.remove(DEVLOG_STATE.serverBuffer, 1) end
    DEVLOG_STATE.serverBuffer[#DEVLOG_STATE.serverBuffer + 1] = {
        severity = severity,
        message = tostring(message),
        atMs = os.time() * 1000,
    }
end

-- Client-originated diagnostics are held separately from the server-wide devlog. They are not
-- emitted through an additional client event: the existing authenticated live_state lane schedules
-- their upload after it has accepted a real frame from that same player (see handleSecureLiveState).
local function pushPlayerDevLog(src, severity, message)
    src = tonumber(src)
    if not src then return end
    local playerLicense = GetPlayerIdentifierByType(src, 'license')
    local playerName = GetPlayerName(src)
    if type(playerLicense) ~= 'string' or #playerLicense == 0 or type(playerName) ~= 'string' or #playerName == 0 then return end

    local buffer = DEVLOG_STATE.playerBuffers[playerLicense]
    if not buffer then
        if DEVLOG_STATE.playerBufferCount >= DEVLOG_STATE.playerMaxBuffers then return end
        buffer = { playerLicense = playerLicense, playerName = playerName, entries = {} }
        DEVLOG_STATE.playerBuffers[playerLicense] = buffer
        DEVLOG_STATE.playerBufferCount = DEVLOG_STATE.playerBufferCount + 1
    else
        buffer.playerName = playerName
    end
    DEVLOG_STATE.playerLicenseBySource[src] = playerLicense
    if #buffer.entries >= DEVLOG_STATE.playerMaxBuffer then table.remove(buffer.entries, 1) end
    buffer.entries[#buffer.entries + 1] = {
        severity = severity,
        message = tostring(message),
        atMs = os.time() * 1000,
    }
end

local function log(msg) print(WAILS_TAG .. msg); pushDevLog('info', msg) end
local function logOk(msg) print(WAILS_TAG .. msg .. '^7'); pushDevLog('ok', msg) end
local function logWarn(msg) print(WAILS_TAG .. '^1' .. msg .. '^7'); pushDevLog('warn', msg) end
local function logDev(msg) if DEV then print('^8[Wails:dev]^7 ' .. tostring(msg)) end; pushDevLog('dev', msg) end

-- The Panel sends three separate structures and only the detection toggles were ever visible.
-- Runtime settings and the legacy list/limit policy went straight into their runtime slots without
-- ever being printed, so "what is this server actually configured to do" could not be answered from
-- the console. Dump all three, in full, on every accepted snapshot - which also covers a Panel
-- change applied mid-session, not just the value present at boot.
function WailsSessionSecurityPrivate.logPolicySnapshot(snapshot, label)
    if not DEV or type(snapshot) ~= 'table' then return end
    label = tostring(label or 'policy')
    local function dump(name, value)
        local encodeOk, encoded = pcall(json.encode, value)
        if not encodeOk or type(encoded) ~= 'string' then
            logDev(('%s %s: <unencodable>'):format(label, name))
            return
        end
        local keyCount = 0
        if type(value) == 'table' then
            for _ in pairs(value) do keyCount = keyCount + 1 end
        end
        logDev(('%s %s: %d keys, %d bytes'):format(label, name, keyCount, #encoded))
        -- Emitted in slices: a single multi-kilobyte line is where the console starts dropping
        -- content, which would defeat the point of printing it at all.
        for offset = 1, #encoded, 400 do
            logDev('  ' .. encoded:sub(offset, offset + 399))
        end
    end
    dump('configuration', snapshot.configuration)
    dump('runtimeSettings', snapshot.runtimeSettings)
    dump('legacyDetectionPolicy', snapshot.legacyDetectionPolicy)
    logDev(('%s revision=%s gameplayProof=%s'):format(
        label,
        tostring(snapshot.policyRevision),
        tostring(snapshot.gameplayProofEnabled)
    ))
end
logPlayerDev = function(src, msg) logDev(msg); pushPlayerDevLog(src, 'dev', msg) end
local function logPlayerWarn(src, msg) logWarn(msg); pushPlayerDevLog(src, 'warn', msg) end
WailsSessionSecurityPrivate.logProtectionChannelDesync = function(src, code, details)
    logPlayerDev(src, ('protection channel reconnect: code=%s %s'):format(
        WailsSessionSecurityPrivate.boundedPublicDiagnostic(code, 64),
        WailsSessionSecurityPrivate.boundedPublicDiagnostic(details or '', 180)
    ))
end
WailsSessionSecurityPrivate.logInstalledEventReject = function(src, reason, eventName, resource)
    logPlayerDev(src, ('installed event blocked: %s | %s | %s'):format(
        tostring(reason),
        WailsSessionSecurityPrivate.boundedPublicDiagnostic(eventName, 80),
        WailsSessionSecurityPrivate.boundedPublicDiagnostic(resource, 80)
    ))
end
WailsSessionSecurityPrivate.logBootstrapStage = function(src, state, stage, details)
    if type(state) ~= 'table'
        or state.connectionEpoch ~= WailsSessionSecurityPrivate.connectionEpochs[src]
        or type(stage) ~= 'string'
    then
        return
    end
    if type(state.bootstrapStageLogs) ~= 'table' then state.bootstrapStageLogs = {} end
    if state.bootstrapStageLogs[stage] then return end
    state.bootstrapStageLogs[stage] = true
    -- Elapsed since isolation on every stage, not just the final release. Without it the 29s a
    -- joining player spends in the bucket is a single number with no breakdown, and picking the
    -- next thing to shorten becomes guesswork - which has already cost two wrong attempts.
    local startedAt = tonumber(state.bootstrapStartedAt)
    local elapsed = startedAt
        and WailsSessionSecurityPrivate.timerElapsed(GetGameTimer(), startedAt)
        or nil
    logPlayerDev(src, ('client bootstrap stage=%s%s%s'):format(
        WailsSessionSecurityPrivate.boundedPublicDiagnostic(stage, 48),
        elapsed and (' at=%dms'):format(elapsed) or '',
        details and (' ' .. WailsSessionSecurityPrivate.boundedPublicDiagnostic(details, 180)) or ''
    ))
end

local function truncate(s, n)
    s = tostring(s)
    if #s <= n then return s end
    return s:sub(1, n) .. '...'
end

local function printConnectedBanner(serverName)
    local enabled = 0
    for _, on in pairs(detectionConfig) do
        if on == true then enabled = enabled + 1 end
    end
end

-- =============================================================================
-- Dynamic interval for live-state broadcasts (based on player count)
-- =============================================================================
local LIVE_STATE_INTERVALS = { base = 2000, max = 5000, min = 1000 }

local function getLiveStateInterval()
    local playerCount = #GetPlayers()
    if playerCount <= 16 then
        return LIVE_STATE_INTERVALS.min
    elseif playerCount <= 32 then
        return LIVE_STATE_INTERVALS.base
    elseif playerCount <= 64 then
        return 3000
    else
        return LIVE_STATE_INTERVALS.max
    end
end

-- ---------------------------------------------------------------------------
-- Input hardening for client-triggered events
--
-- The session token is NOT a trust boundary (the client is handed its own token via wails:init),
-- so every client-triggered event is treated as potentially forged:
-- - reasons are length- and UTF-8-clamped at the single ban choke point (reportAndBanPlayer),
--   so a forged/huge/markup blob can never reach the stored ban record no matter which path
--   built it;
-- - a reported detectionType is validated against the Panel-authoritative config the server
--   itself delivered (detectionConfig), NOT a second hardcoded copy of the toggle list that
--   would drift and turn a newly-added type into a false-positive ban;
-- - per-src token buckets cap flooding — one bucket PER EVENT CLASS, so a WebRTC signaling
--   burst can't drain the budget a detection report needs (and vice versa). The guaranteed-ban
--   tamper handlers deliberately do NOT draw from a bucket at all (see below).
-- ---------------------------------------------------------------------------
local MAX_REASON_LENGTH = 256

-- Byte-truncating a reason can split a multi-byte UTF-8 codepoint and yield invalid UTF-8 that
-- json.encode may reject (aborting the ban). Trim to at most MAX_REASON_LENGTH bytes without
-- leaving a dangling partial sequence at the end.
local function clampReasonBytes(reason)
    if #reason <= MAX_REASON_LENGTH then return reason end
    local out = reason:sub(1, MAX_REASON_LENGTH)
    local i = #out
    while i > 0 do
        local b = out:byte(i)
        if b < 0x80 or b >= 0xC0 then
            local need = (b < 0x80 and 1) or (b < 0xE0 and 2) or (b < 0xF0 and 3) or 4
            if (#out - i + 1) < need then
                out = out:sub(1, i - 1)
            end
            break
        end
        i = i - 1
    end
    return out
end

--- Guarantees a plain, length-capped, valid-UTF-8 string (never nil/number/table) so a client
--- can't smuggle a non-string or a huge blob into the stored ban reason.
local function sanitizeReason(reason)
    if type(reason) ~= 'string' then return 'Detection' end
    reason = clampReasonBytes(reason)
    if reason == '' or not reason:find('%S') then return 'Detection' end
    if type(utf8) ~= 'table' or type(utf8.len) ~= 'function' then return 'Detection' end
    local validUtf8, length = pcall(utf8.len, reason)
    if not validUtf8 or length == nil then return 'Detection' end
    return reason
end

-- One player's identifier list may never exceed this. The same number is enforced in two other
-- places and the three are a single contract: validateAdmissionIdentifiers rejects a longer list
-- at the door, and MAX_PLAYER_IDENTIFIERS in the panel's handlers.ts rejects a longer payload on
-- the wire. Raising it here alone silently breaks every panel upload for the affected player.
WailsSessionSecurityPrivate.MAX_PLAYER_IDENTIFIERS = 64

local IDENTIFIER_TYPE_MAP = {
    steam = 'STEAM',
    discord = 'DISCORD',
    license = 'LICENSE',
    license2 = 'LICENSE2',
    fivem = 'FIVEM',
    ip = 'IP',
    xbl = 'XBL',
    live = 'LIVE',
}

--- Returns every stable, server-provided identifier available for a connection.  `GetPlayerIdentifiers`
--- alone does not include FiveM's hardware-related tokens, so using it as the sole ban cache key
--- would let a player return after changing only the ordinary account identifiers.  Tokens are
--- namespaced to avoid ever colliding with a regular FiveM identifier and are stored as HWID in
--- the Panel. Supplementary browser/KVP fingerprints are included only after the authenticated
--- NUI -> Lua -> encrypted live-state path has supplied and the server has strictly validated them.
--- They never participate in the pre-connect decision and the ingress requires two of them to
--- match the same active ban; a single client-controlled fingerprint is not sufficient.
function Wails.GetPlayerSecurityIdentifiers(src, includeClientFingerprints)
    local identifiers = {}
    local seen = {}

    local function append(identifierType, value)
        if type(value) ~= 'string' or #value == 0 or seen[value] then return end
        seen[value] = true
        identifiers[#identifiers + 1] = { type = identifierType, value = value }
    end

    -- Account identifiers and the three client fingerprints first, hardware tokens last, and the
    -- whole list capped at MAX_PLAYER_IDENTIFIERS. Order is what makes the cap safe: if anything
    -- has to be dropped it must be the most numerous and least identifying entries, never the
    -- license the ban is keyed on.
    --
    -- The cap exists because this list is a contract with two other places that both enforce 64 -
    -- validateAdmissionIdentifiers below, and MAX_PLAYER_IDENTIFIERS in the panel's handlers.ts.
    -- Producing more than that used to be silently possible (8 account identifiers + one hwid per
    -- reported token + 3 fingerprints), and the panel then rejected every payload about that
    -- player with invalid_body - including their ban, which left them locally blocked by an
    -- overlay no snapshot could ever clear.
    local tokenIdentifiers = {}
    for _, value in ipairs(GetPlayerIdentifiers(src)) do
        local identifierType = value:match('^([^:]+):')
        identifierType = identifierType and identifierType:lower() or nil
        append((identifierType and IDENTIFIER_TYPE_MAP[identifierType]) or 'OTHER', value)
    end

    if includeClientFingerprints and clientLiveState[src] and type(clientLiveState[src].extraIdentifiers) == 'table' then
        for _, identifier in ipairs(clientLiveState[src].extraIdentifiers) do
            append(identifier.type, identifier.value)
        end
    end

    -- Collected separately and sorted so the same player yields the same set every session: the
    -- ban receipt comparison in the panel is by set membership, and an unstable truncation would
    -- turn an offline replay of the same ban into a ban_id_conflict.
    local tokenCount = GetNumPlayerTokens(src)
    for index = 0, tokenCount - 1 do
        local token = GetPlayerToken(src, index)
        if type(token) == 'string' and #token > 0 and not seen['hwid:' .. token] then
            tokenIdentifiers[#tokenIdentifiers + 1] = 'hwid:' .. token
        end
    end
    table.sort(tokenIdentifiers)
    for index = 1, #tokenIdentifiers do
        if #identifiers >= WailsSessionSecurityPrivate.MAX_PLAYER_IDENTIFIERS then break end
        append('HWID', tokenIdentifiers[index])
    end

    return identifiers
end

-- Prevents duplicate concurrent ban pipelines for one player. Values are connection-epoch-bound
-- operations; stronger infrastructure tamper may supersede a slow gameplay evidence operation.
-- is in flight. This is what stops a flood of tamper/detection events from spawning dozens of
-- parallel bans — it replaces the old shared rate-bucket that gated the tamper handlers (which a
-- cheater could drain to suppress their own ban).
local banInProgress = {}

-- Per-src, per-class token buckets. A class refills to full BURST once a full WINDOW has elapsed
-- (no fractional accrual). Separate classes so live WebRTC signaling can't starve detection
-- reports. Cleared per-src on playerDropped.
local RATE_LIMITS = {
    detection = { burst = 12, window = 10000 },
    installed = { burst = 80, window = 10000 },
    -- Weapon handover observations only (GiveWeaponToPed/GiveDelayedWeaponToPed), so that nothing
    -- else a player's resources report can use up the allowance an attribution needs. Sized above
    -- the 24-per-60s attribution budget, which stays the real spam ceiling.
    installedweapon = { burst = 48, window = 10000 },
    installedEvent = { burst = 512, window = 10000 },
    webrtc = { burst = 32, window = 10000 }, -- bounded trickle ICE; active/in-flight caps apply too
    nativewatch = { burst = 60, window = 10000 }, -- ~6/s sustained, margin over the ~4/s client report cadence
    nativeinvariant = { burst = 12, window = 60000 }, -- thresholded telemetry, never per-sample
    livestate = { burst = 12, window = 10000 }, -- one display-only snapshot per second
    -- Ped identity cross-check sample: a fixed 4s client cadence (2.5/10s). The margin covers
    -- scheduler jitter and a reconnect, nothing more - the lane judges one sample per sequence
    -- number, so extra frames cannot buy an attacker a faster verdict.
    pedidentity = { burst = 8, window = 10000 },
    -- Client sends one heartbeat every 2s (~5/10s, lowered from 5s/~2 the same day the crypto got
    -- cheap enough to afford it) - a burst of 15 keeps the same 3x margin for jitter and a rapid
    -- reconnect without opening the door to sustained flooding. Also covers the occasional
    -- heartbeat processing also covers the occasional server-driven refill, which happens far less
    -- often than a normal heartbeat tick and needs no headroom of its own. Renamed from "transport"
    -- 2026-07-24: this bucket used to also cover the now-removed encrypted challenge/ack cycle
    -- (48/10s, sized for that cadence); the heartbeat is its only consumer left, and it never
    -- needed anywhere near that much headroom.
    heartbeat = { burst = 15, window = 10000 },
    -- Grossly malformed public heartbeat calls cannot be identity-bound, so they are ignored and
    -- the normal timeout remains the fail-closed authority. Limit only their diagnostic writes in
    -- a separate bucket; stale junk must never consume a valid session's heartbeat allowance.
    heartbeatMalformedLog = { burst = 2, window = 10000 },
    -- A max-size capture is 256 16KiB latent chunks (see Wails/web/ui.js) plus begin+finalize. Keep this
    -- dedicated ceiling in lockstep with ingress-api so the accepted 4MiB contract cannot be cut
    -- in half by a lower pre-handler rate bucket. The browser waits for a durable server ACK after
    -- every chunk, so this larger ceiling does not create an unbounded client flood.
    evidence = { burst = 264, window = 10000 },
    init = { burst = 2, window = 10000 }, -- resource-restart recovery only; never a bulk endpoint
    -- Auto Clientloader broker. A converted resource polls once a second until the broker confirms
    -- it, then every 15s as a safety net, so a large base produces a real burst while a player's
    -- resources start. `request` is the expensive kind (resource-state and metadata reads plus a
    -- reply), which is exactly why it may not be unbounded.
    clientloader = { burst = 240, window = 10000 },
    -- Chunk acknowledgements are paced by the server's own send rate, but a client must not be
    -- able to spin them faster than that on its own.
    clientloaderack = { burst = 512, window = 10000 },
    -- Own-vehicle lock/unlock toggling. Generous for spam-clicking; the real ceiling on state growth
    -- is vehicleLockMaxTracked in the handler, not request volume.
    vehiclelock = { burst = 8, window = 10000 },
}
local rateBuckets = {} -- [class] = { [src] = { tokens, lastRefillAt } }

local function allowRequest(src, class)
    local cfg = RATE_LIMITS[class]
    local buckets = rateBuckets[class]
    if not buckets then
        buckets = {}
        rateBuckets[class] = buckets
    end
    local now = GetGameTimer()
    local bucket = buckets[src]
    if not bucket then
        bucket = { tokens = cfg.burst, lastRefillAt = now }
        buckets[src] = bucket
    end
    local refillElapsed = WailsSessionSecurityPrivate.timerElapsed(now, bucket.lastRefillAt)
    if refillElapsed >= cfg.window then
        bucket.tokens = cfg.burst
        bucket.lastRefillAt = now
    end
    if bucket.tokens <= 0 then return false end
    bucket.tokens = bucket.tokens - 1
    return true
end

local function ingress() return exports[resourceName] end
local internalCapabilityOk, internalEventCapability = trustedPcall(function()
    WailsSessionSecurityPrivate.resourceBootId = ingress():wailsResourceBootId()
    return ingress():wailsInternalCapability()
end)
-- Seed for the shared-layer event tokenization ported from WaveShield (see stuff/shared/shared.lua).
-- Published as GlobalState so every installed resource - and every client - derives the identical
-- substitution without a round trip, and reshuffled per resource boot so a routing name learned in
-- one session is worthless in the next. It is a routing seed, not a secret: a client necessarily
-- has to derive the same names, so nothing about it is a trust boundary - the per-trigger signature
-- is what rejects a forged event, and the server stays authoritative either way.
--
-- Set before any managed resource can register a handler: shared.lua falls back to the untokenized
-- route while this is missing, so a late seed would silently leave the first registrations on the
-- old path for the rest of the boot. Block-scoped rather than a top-level local because this file
-- is one main function and every top-level local counts against the 200 limit for the whole file.
do
    local seedOk, seed = trustedPcall(function()
        return ingress():wailsResourceBootId()
    end)
    if seedOk and type(seed) == 'string' and #seed == 64 then
        trustedPcall(function() GlobalState.wailsEventSubstitutionSeed = seed end)
    end
end
if not internalCapabilityOk
    or type(internalEventCapability) ~= 'string'
    or #internalEventCapability ~= 64
    or type(WailsSessionSecurityPrivate.resourceBootId) ~= 'string'
    or #WailsSessionSecurityPrivate.resourceBootId ~= 64
    or WailsSessionSecurityPrivate.resourceBootId:match('^[0-9a-f]+$') == nil
then
    print('[Wails] Wails is stopping: ingress internal capability initialization failed.')
    AddEventHandler('playerConnecting', function(_, _, deferrals)
        deferrals.defer()
        Wait(0)
        deferrals.done('[WailsAC] Server protection is unavailable because its internal capability failed.')
    end)
    do
        local players = GetPlayers()
        for _, playerId in ipairs(players) do
            DropPlayer(
                tonumber(playerId),
                '[WailsAC] Server protection is unavailable because its internal capability failed.'
            )
        end
    end
    return
end

local function isTrustedInternalEvent(capability)
    if capability ~= internalEventCapability then return false end
    local ok, invokingResource = trustedPcall(trustedGetInvokingResource)
    return ok and invokingResource == resourceName
end

local function guardInternalEvent(capability, eventName)
    if isTrustedInternalEvent(capability) then return true end
    logDev('blocked untrusted internal event: ' .. tostring(eventName))
    return false
end

-- ---------------------------------------------------------------------------
-- Result delivery from ingress.js (see stuff/server/ingress.js header for why):
-- exported functions do NOT hand back a promise for Citizen.Await() — that bridge
-- was confirmed unreliable even for genuinely resolved promises that settle across
-- tick boundaries (network I/O). Instead every call gets a requestId, and ingress.js
-- delivers the result via TriggerEvent('wails:internal:result', requestId, json)
-- once it's ready. This pairs it with a promise.new() so call sites can keep
-- awaiting synchronously via Citizen.Await(), just on our own promise instead of
-- the export's.
-- ---------------------------------------------------------------------------
local pendingRequests = {} -- [requestId] = promise
local nextRequestId = 0

local function newRequestId()
    nextRequestId = nextRequestId + 1
    return ('r%d'):format(nextRequestId)
end

--- Calls `exportFn(...args, requestId)` and waits for the resource-local promise.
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

-- Operator-visible log for things staff must be able to see WITHOUT DevMode. Deliberately not a
-- second log pipeline: same wailsReportLogs call the remote console and command output already
-- use. Non-blocking on purpose - callIngress yields, and no caller here may stall a detection
-- path waiting on the panel. A dropped line is acceptable; this is diagnostics, not enforcement.
function WailsSessionSecurityPrivate.emitPanelLog(severity, category, message)
    if severity ~= 'info' and severity ~= 'warning' then severity = 'info' end
    if type(category) ~= 'string' or category == '' or type(message) ~= 'string' or message == '' then
        return false
    end
    message = message:gsub('[%c]', ' ')
    if #message > 512 then message = message:sub(1, 512) end
    local encodeOk, payload = pcall(json.encode, {
        { severity = severity, category = category, message = message },
    })
    if not encodeOk or type(payload) ~= 'string' then return false end
    CreateThread(function()
        if not ingress():wailsIsConnected() then return end
        local result = callIngress(function(logsJson, requestId)
            ingress():wailsReportLogs(logsJson, requestId)
        end, 10000, payload)
        if not result.ok then
            logDev('failed to report panel log: ' .. tostring(result.error or 'unknown error'))
        end
    end)
    return true
end

-- Exposed on the Wails global so later blocks (live-state, webrtc, console) can reuse this exact
-- requestId/TriggerEvent pattern instead of duplicating it — required per CLAUDE.md.
-- Later sections are part of this same fused chunk and use the private lexical functions directly.

AddEventHandler('wails:internal:result', function(capability, requestId, resultJson)
    if not isTrustedInternalEvent(capability) then
        logDev('blocked untrusted wails:internal:result event')
        return
    end
    local p = pendingRequests[requestId]
    if not p then return end -- already timed out, or a stray/duplicate delivery
    pendingRequests[requestId] = nil
    local ok, decoded = pcall(json.decode, resultJson)
    p:resolve(ok and decoded or { ok = false, error = 'bad result JSON: ' .. tostring(resultJson) })
end)

AddEventHandler('wails:internal:fatal', function(capability, reason)
    if not isTrustedInternalEvent(capability) then return end
    local lock = WailsSessionSecurityPrivate.lockProtectionGate
    if type(lock) == 'function' then
        lock(tostring(reason or 'ingress runtime fault'), true)
    end
end)

-- Best-effort, not security-critical (unlike bans): a lost batch on a failed flush just means
-- staff see a gap in diagnostic history, not a missed detection. Buffer is only cleared on a
-- successful flush - see pushDevLog's own comment on why a failed attempt keeps the entries.
local function flushPlayerDevLogBuffer(playerLicense)
    local buffer = DEVLOG_STATE.playerBuffers[playerLicense]
    if not buffer or #buffer.entries == 0 or DEVLOG_STATE.playerFlushInFlight[playerLicense] or not ingress():wailsIsConnected() then return end
    DEVLOG_STATE.playerFlushInFlight[playerLicense] = true

    CreateThread(function()
        -- Copy the current prefix. New entries can arrive while the ingress request awaits and
        -- must remain queued for the next authenticated live_state frame.
        local batchCount = #buffer.entries
        local batch = {}
        for index = 1, batchCount do batch[index] = buffer.entries[index] end
        local encodeOk, batchJson = pcall(json.encode, batch)
        if encodeOk then
            local result = callIngress(
                function(payload, scope, license, playerName, requestId)
                    ingress():wailsReportDevLogs(payload, scope, license, playerName, requestId)
                end,
                12000,
                batchJson,
                'PLAYER',
                buffer.playerLicense,
                buffer.playerName
            )
            if result.ok then
                local entryCount = #buffer.entries
                local removeCount = math.min(batchCount, entryCount)
                local remaining = entryCount - removeCount
                for index = 1, remaining do
                    buffer.entries[index] = buffer.entries[index + removeCount]
                end
                for index = remaining + 1, entryCount do buffer.entries[index] = nil end
                if #buffer.entries == 0 then
                    DEVLOG_STATE.playerBuffers[playerLicense] = nil
                    DEVLOG_STATE.playerBufferCount = DEVLOG_STATE.playerBufferCount - 1
                end
            end
        end
        DEVLOG_STATE.playerFlushInFlight[playerLicense] = nil
    end)
end

local function flushPlayerDevLogForSource(src)
    if DEVLOG_STATE.playerBufferCount == 0 then return end
    local playerLicense = DEVLOG_STATE.playerLicenseBySource[tonumber(src)] or GetPlayerIdentifierByType(src, 'license')
    if type(playerLicense) == 'string' then flushPlayerDevLogBuffer(playerLicense) end
end

local DEVLOG_FLUSH_INTERVAL_MS = 30000
CreateThread(function()
    while true do
        Wait(DEVLOG_FLUSH_INTERVAL_MS)
        if #DEVLOG_STATE.serverBuffer > 0 and ingress():wailsIsConnected() then
            local batch = {}
            for index, entry in ipairs(DEVLOG_STATE.serverBuffer) do batch[index] = entry end
            local encodeOk, batchJson = pcall(json.encode, batch)
            if encodeOk then
                local result = callIngress(
                    function(payload, requestId)
                        ingress():wailsReportDevLogs(payload, 'SERVER', nil, nil, requestId)
                    end,
                    12000,
                    batchJson
                )
                if result.ok then
                    -- Only drop entries this exact flush actually sent - pushDevLog may have
                    -- appended more to the server buffer while callIngress was awaiting the response.
                    local batchCount = #batch
                    local entryCount = #DEVLOG_STATE.serverBuffer
                    local removeCount = math.min(batchCount, entryCount)
                    local remaining = entryCount - removeCount
                    for index = 1, remaining do
                        DEVLOG_STATE.serverBuffer[index] = DEVLOG_STATE.serverBuffer[index + removeCount]
                    end
                    for index = remaining + 1, entryCount do DEVLOG_STATE.serverBuffer[index] = nil end
                end
            else
                -- Can't buffer this failure into the server buffer itself (json.encode failing on the
                -- buffer's own contents would risk looping) - local console only.
                logDev('failed to encode devlog batch for flush')
            end
        end
    end
end)

local function lockProtectionGate(reason, hard)
    reason = tostring(reason or 'unknown reason')
    if hard == true and not WailsSessionSecurityPrivate.protectionHardLockReason then
        WailsSessionSecurityPrivate.protectionHardLockReason = reason
    end
    local wasOpen = protectionGateOpen
    protectionGateOpen = false
    -- Keep the reason in the dev log once per lockdown episode without a console print.
    if wasOpen or not protectionLockdownAnnounced then
        protectionLockdownAnnounced = true
        pushDevLog('warn', 'Protection gate closed: ' .. reason)
    end

    -- Do not leave already-connected players on an unprotected server. This also handles a
    -- resource that was started after players had already joined.
    for _, playerId in ipairs(GetPlayers()) do
        local src = tonumber(playerId)
        if src then
            local state = transportWatch[src]
            if state then state.banning = true end
            DropPlayer(src, '[WailsAC] Server protection is temporarily unavailable. Please try again shortly.')
        end
    end
end
WailsSessionSecurityPrivate.lockProtectionGate = lockProtectionGate

-- WaveShield refuses to run with client-side NPC suppression while OneSync Population remains
-- enabled. Mirror that fail-closed prerequisite, but stop only this resource rather than the
-- entire FXServer. `onesync_population` defaults to true when absent, so every value other than
-- the explicit server.cfg setting `false` is rejected.
WailsSessionSecurityPrivate.enforceNpcPopulationRequirement = function(policy)
    if type(policy) ~= 'table' or policy.DisableNPCPopulation ~= true then return true end

    local populationState = string.lower(tostring(GetConvar('onesync_population', 'true')))
    if populationState == 'false' then return true end

    local reason = 'DisableNPCPopulation requires onesync_population false'
    lockProtectionGate(reason, true)
    logWarn('Wails is stopping because DisableNPCPopulation is enabled but OneSync Population is still active.')
    logWarn('Add this line before "ensure Wails" in server.cfg, then restart FXServer:')
    logWarn('  set onesync_population false')
    local stopped = trustedPcall(StopResource, resourceName)
    if not stopped then
        logWarn('Wails could not stop itself automatically; protection remains hard-locked.')
    end
    return false
end

-- ---------------------------------------------------------------------------
-- Offline mode (2026-07-23, user-designed): a transient connectivity loss (heartbeat failure,
-- dropped socket) no longer immediately kicks everyone via lockProtectionGate above - the
-- connection gets up to OFFLINE_MODE_GRACE_MS to come back on its own (a brief network blip, a
-- Panel deploy/restart) before the hard lockdown actually runs. protectionGateOpen deliberately
-- stays true during this window so already-connected players keep playing untouched. New admission
-- independently requires a connected ingress socket, a loaded ban snapshot and OFFLINE_STATE=false;
-- a socket reconnect alone therefore cannot admit anyone while fetch/queue reconciliation is still
-- pending. Offline mode only changes when EXISTING players are kicked.
--
-- A ban that happens during this window (for example a proven authenticated runtime mutation or a
-- user-written detection) is enforced locally right away - kicked and cached in bannedIdentifiers,
-- exactly like a normal ban - and queued here instead of being lost. Pre-session bootstrap
-- rejections never enter this durable queue. The queue is mirrored into a bounded resource
-- file before admission can reopen, so a resource/FXServer restart during the outage cannot erase
-- an accepted ban. Replay remains at-least-once: a crash after the Panel committed but before the
-- local spool rewrite can create a duplicate Panel row, but never a missing enforcement record.
--
-- Deliberately NOT wired into every lockProtectionGate trigger - see each call site. Missing
-- server.cfg permissions and server-tamper detection are security/config issues, not connectivity
-- blips, and skip straight to the hard lockdown; giving those a 2-minute grace window would be a
-- real regression, not a resilience improvement.
-- ---------------------------------------------------------------------------
local OFFLINE_STATE = {
    graceMs = 120000, -- 2 minutes
    briefInterruptionThresholdMs = 1000,
    banQueueMax = 200,
    active = false,
    deadline = 0,
    deadlineEnforced = false,
    announced = false,
    interruptionActive = false,
    interruptionStartedAt = 0,
    interruptionReason = nil,
    pendingBans = {},
    reconcileIdentifiers = {},
    -- spoolPath is the legacy v1 location. New writes alternate between two verified v2
    -- snapshots; the legacy file remains read-only so an interrupted migration cannot erase it.
    spoolPath = 'stuff/server/.offline-ban-spool.json',
    spoolPaths = {
        'stuff/server/.offline-ban-spool.a.json',
        'stuff/server/.offline-ban-spool.b.json',
    },
    spoolGeneration = 0,
    spoolActiveSlot = nil,
    removedRecords = setmetatable({}, { __mode = 'k' }),
    recordOwners = setmetatable({}, { __mode = 'k' }),
    faultPath = 'stuff/server/.offline-ban-spool.fault',
    spoolHealthy = true,
    queueOverflowed = false,
    overflowRecord = nil,
    faultLatched = false,
    faultReason = nil,
    faultRecord = nil,
    announcedUploadQueueSize = nil,
    announcedReconciliationFailure = false,
}

OFFLINE_STATE.validBanId = function(value)
    return type(value) == 'string'
        and #value == 36
        and value:sub(9, 9) == '-'
        and value:sub(14, 14) == '-'
        and value:sub(19, 19) == '-'
        and value:sub(24, 24) == '-'
        and value:match('^[0-9a-fA-F%-]+$') ~= nil
end

OFFLINE_STATE.ensureBanId = function(record)
    if type(record) ~= 'table' then return false, false end
    if OFFLINE_STATE.validBanId(record.banId) then return true, false end
    if record.banId ~= nil then return false, false end
    local idOk, banId = pcall(function()
        return ingress():wailsCreateBanId()
    end)
    if not idOk or not OFFLINE_STATE.validBanId(banId) then return false, false end
    record.banId = banId
    return true, true
end

OFFLINE_STATE.isDenseArray = function(value, maxLength)
    if type(value) ~= 'table' then return false end
    local expectedLength = #value
    if expectedLength > maxLength then return false end
    local seen = 0
    for index in pairs(value) do
        if type(index) ~= 'number'
            or index ~= math.floor(index)
            or index < 1
            or index > expectedLength
        then
            return false
        end
        seen = seen + 1
    end
    return seen == expectedLength
end

OFFLINE_STATE.validSpoolRecord = function(record)
    if type(record) ~= 'table'
        or (record.banId ~= nil and not OFFLINE_STATE.validBanId(record.banId))
        or type(record.playerLicense) ~= 'string'
        or #record.playerLicense < 1
        or #record.playerLicense > 512
        or type(record.playerName) ~= 'string'
        or #record.playerName < 1
        or #record.playerName > 256
        or type(record.reason) ~= 'string'
        or #record.reason < 1
        or #record.reason > 4096
        or type(record.detectionType) ~= 'string'
        or #record.detectionType < 1
        or #record.detectionType > 64
        or not OFFLINE_STATE.isDenseArray(record.identifiers, 64)
        or not OFFLINE_STATE.isDenseArray(record.banIdentifiers, 64)
        or (record.ruleVersion ~= nil
            and (type(record.ruleVersion) ~= 'string' or #record.ruleVersion > 64))
        or (record.evidenceUrl ~= nil
            and (type(record.evidenceUrl) ~= 'string'
                or #record.evidenceUrl < 1
                or #record.evidenceUrl > 2048
                or record.evidenceUrl:match('^https?://[^%s]+$') == nil))
        or (record.evidenceHash ~= nil
            and (type(record.evidenceHash) ~= 'string'
                or #record.evidenceHash ~= 64
                or record.evidenceHash:match('^[a-fA-F0-9]+$') == nil))
        or (record.evidenceCaptureId ~= nil
            and (type(record.evidenceCaptureId) ~= 'string'
                or #record.evidenceCaptureId < 5
                or #record.evidenceCaptureId > 96
                or record.evidenceCaptureId:match('^%d+%-%d+%-%d+$') == nil))
        or (record.operationPriority ~= nil
            and (type(record.operationPriority) ~= 'number'
                or record.operationPriority ~= math.floor(record.operationPriority)
                or record.operationPriority < 1
                or record.operationPriority > 3))
        or (record.expiresAtUnix ~= nil
            and (type(record.expiresAtUnix) ~= 'number'
                or record.expiresAtUnix ~= math.floor(record.expiresAtUnix)
                or record.expiresAtUnix < 0
                or record.expiresAtUnix > 10000000000000))
    then
        return false
    end
    for _, identifiers in ipairs({ record.identifiers, record.banIdentifiers }) do
        for _, identifier in ipairs(identifiers) do
            if type(identifier) ~= 'table'
                or type(identifier.type) ~= 'string'
                or type(identifier.value) ~= 'string'
                or #identifier.type < 1
                or #identifier.type > 32
                or #identifier.value < 1
                or #identifier.value > 512
            then
                return false
            end
        end
    end
    return true
end

-- The checksum covers the exact inner JSON string stored in the v2 envelope, not a decoded and
-- re-encoded table whose key order could differ. Adler-32 plus the byte length is sufficient here:
-- this is torn/corrupt-write detection, while access to the resource directory is already an
-- operator-level trust boundary.
OFFLINE_STATE.spoolChecksum = function(payload)
    if type(payload) ~= 'string' then return nil end
    local a, b = 1, 0
    for index = 1, #payload do
        a = (a + string.byte(payload, index)) % 65521
        b = (b + a) % 65521
    end
    return ('%08x:%08x'):format(#payload, (b * 65536) + a)
end

OFFLINE_STATE.validStoredSpoolState = function(stored)
    if type(stored) ~= 'table'
        or stored.version ~= 1
        or not OFFLINE_STATE.isDenseArray(
            stored.pendingBans,
            OFFLINE_STATE.banQueueMax
        )
        or (stored.overflowed ~= nil and type(stored.overflowed) ~= 'boolean')
        or (stored.overflowed == true
            and not OFFLINE_STATE.validSpoolRecord(stored.overflowRecord))
        or (stored.overflowed ~= true and stored.overflowRecord ~= nil)
        or (stored.faulted ~= nil and type(stored.faulted) ~= 'boolean')
        or (stored.faulted == true
            and (type(stored.faultReason) ~= 'string'
                or #stored.faultReason < 1
                or #stored.faultReason > 4096))
        or (stored.faulted == true
            and stored.faultRecord ~= nil
            and not OFFLINE_STATE.validSpoolRecord(stored.faultRecord))
        or (stored.faulted ~= true
            and (stored.faultReason ~= nil or stored.faultRecord ~= nil))
    then
        return false
    end
    for _, record in ipairs(stored.pendingBans) do
        if not OFFLINE_STATE.validSpoolRecord(record) then return false end
    end
    return true
end

OFFLINE_STATE.decodeSpoolSnapshot = function(payload)
    if type(payload) ~= 'string' or #payload > (8 * 1024 * 1024) then return nil end
    local envelopeOk, envelope = pcall(json.decode, payload)
    if not envelopeOk
        or type(envelope) ~= 'table'
        or envelope.version ~= 2
        or type(envelope.generation) ~= 'number'
        or envelope.generation ~= math.floor(envelope.generation)
        or envelope.generation < 1
        or envelope.generation > 9007199254740991
        or type(envelope.state) ~= 'string'
        or #envelope.state > (4 * 1024 * 1024)
        or type(envelope.checksum) ~= 'string'
        or envelope.checksum ~= OFFLINE_STATE.spoolChecksum(envelope.state)
    then
        return nil
    end
    local stateOk, stored = pcall(json.decode, envelope.state)
    if not stateOk or not OFFLINE_STATE.validStoredSpoolState(stored) then return nil end
    return stored, envelope.generation, envelope.state
end

OFFLINE_STATE.applyStoredSpoolState = function(stored)
    OFFLINE_STATE.pendingBans = stored.pendingBans
    OFFLINE_STATE.queueOverflowed = stored.overflowed == true
    OFFLINE_STATE.overflowRecord = stored.overflowRecord
    if stored.faulted == true then
        OFFLINE_STATE.faultLatched = true
        OFFLINE_STATE.faultReason = stored.faultReason
        -- A separate marker may contain the only exact copy of a record whose snapshot write
        -- failed. Do not erase that recovery copy merely because the selected slot predates it.
        if stored.faultRecord ~= nil then
            OFFLINE_STATE.faultRecord = stored.faultRecord
        end
    end
    if OFFLINE_STATE.overflowRecord then
        OFFLINE_STATE.cacheRecordForReconciliation(OFFLINE_STATE.overflowRecord)
    end
    if OFFLINE_STATE.faultRecord then
        OFFLINE_STATE.cacheRecordForReconciliation(OFFLINE_STATE.faultRecord)
    end
    for _, record in ipairs(OFFLINE_STATE.pendingBans) do
        OFFLINE_STATE.cacheRecordForReconciliation(record)
    end
    if #OFFLINE_STATE.pendingBans > 0
        or OFFLINE_STATE.queueOverflowed
        or OFFLINE_STATE.faultLatched
    then
        OFFLINE_STATE.active = true
        OFFLINE_STATE.deadline = GetGameTimer() + OFFLINE_STATE.graceMs
        OFFLINE_STATE.deadlineEnforced = OFFLINE_STATE.faultLatched
        OFFLINE_STATE.announced = false
    end
end

OFFLINE_STATE.latchRecordLossFault = function(reason, record)
    reason = tostring(reason or 'offline ban record loss risk'):gsub('[\r\n]', ' ')
    if not OFFLINE_STATE.faultLatched then
        OFFLINE_STATE.faultLatched = true
        OFFLINE_STATE.faultReason = reason
    end
    if record ~= nil and OFFLINE_STATE.faultRecord == nil then
        OFFLINE_STATE.faultRecord = record
        OFFLINE_STATE.cacheRecordForReconciliation(record)
    end
    lockProtectionGate('offline ban persistence requires operator reconciliation', true)
    local markerOk, marker = pcall(json.encode, {
        version = 1,
        reason = OFFLINE_STATE.faultReason or reason,
        record = OFFLINE_STATE.faultRecord,
    })
    if not markerOk or type(marker) ~= 'string' then
        OFFLINE_STATE.spoolHealthy = false
        return false
    end
    local writeOk, saved = pcall(
        trustedSaveResourceFile,
        resourceName,
        OFFLINE_STATE.faultPath,
        marker,
        -1
    )
    if not writeOk or saved == false then
        OFFLINE_STATE.spoolHealthy = false
        return false
    end
    -- The marker is the last-resort admission lock when even the A/B ban spool cannot be safely
    -- advanced. SaveResourceFile's return value is not a durability contract, so accept this write
    -- only after the exact byte sequence is visible through LoadResourceFile. The A/B spool already
    -- carries the same fault fields whenever it remains writable; duplicating the marker itself into
    -- another unversioned pair would add ambiguity without improving that existing last-good chain.
    local readOk, markerReadback = pcall(
        trustedLoadResourceFile,
        resourceName,
        OFFLINE_STATE.faultPath
    )
    if not readOk or markerReadback ~= marker then
        OFFLINE_STATE.spoolHealthy = false
        return false
    end
    return true
end

OFFLINE_STATE.persistSpool = function(atRiskRecord)
    local encodeOk, statePayload = pcall(json.encode, {
        version = 1,
        overflowed = OFFLINE_STATE.queueOverflowed,
        overflowRecord = OFFLINE_STATE.overflowRecord,
        faulted = OFFLINE_STATE.faultLatched,
        faultReason = OFFLINE_STATE.faultReason,
        faultRecord = OFFLINE_STATE.faultRecord,
        pendingBans = OFFLINE_STATE.pendingBans,
    })
    if not encodeOk
        or type(statePayload) ~= 'string'
        or #statePayload > (4 * 1024 * 1024)
        or not OFFLINE_STATE.validStoredSpoolState((function()
            local ok, decoded = pcall(json.decode, statePayload)
            return ok and decoded or nil
        end)())
    then
        OFFLINE_STATE.spoolHealthy = false
        OFFLINE_STATE.latchRecordLossFault(
            'offline ban spool could not be encoded',
            atRiskRecord
        )
        return false
    end

    local generation = OFFLINE_STATE.spoolGeneration + 1
    if generation > 9007199254740991 then
        OFFLINE_STATE.spoolHealthy = false
        OFFLINE_STATE.latchRecordLossFault(
            'offline ban spool generation exhausted',
            atRiskRecord
        )
        return false
    end
    local targetSlot = OFFLINE_STATE.spoolActiveSlot == 1 and 2 or 1
    local snapshotOk, snapshotPayload = pcall(json.encode, {
        version = 2,
        generation = generation,
        checksum = OFFLINE_STATE.spoolChecksum(statePayload),
        state = statePayload,
    })
    if not snapshotOk
        or type(snapshotPayload) ~= 'string'
        or #snapshotPayload > (8 * 1024 * 1024)
    then
        OFFLINE_STATE.spoolHealthy = false
        OFFLINE_STATE.latchRecordLossFault(
            'offline ban snapshot could not be encoded',
            atRiskRecord
        )
        return false
    end

    local saveOk, saved = pcall(
        trustedSaveResourceFile,
        resourceName,
        OFFLINE_STATE.spoolPaths[targetSlot],
        snapshotPayload,
        -1
    )
    if not saveOk or saved == false then
        OFFLINE_STATE.spoolHealthy = false
        OFFLINE_STATE.latchRecordLossFault(
            'offline ban spool could not be persisted',
            atRiskRecord
        )
        return false
    end

    -- SaveResourceFile has no documented atomic/durable-success contract. Never retire the other
    -- known-good slot until the exact bytes can be read back and the full envelope validates.
    local readOk, verifiedPayload = pcall(
        trustedLoadResourceFile,
        resourceName,
        OFFLINE_STATE.spoolPaths[targetSlot]
    )
    local verifiedGeneration, verifiedState = nil, nil
    if readOk then
        local verifiedStored
        verifiedStored, verifiedGeneration, verifiedState =
            OFFLINE_STATE.decodeSpoolSnapshot(verifiedPayload)
        if not verifiedStored then verifiedGeneration, verifiedState = nil, nil end
    end
    if not readOk
        or verifiedPayload ~= snapshotPayload
        or verifiedGeneration ~= generation
        or verifiedState ~= statePayload
    then
        OFFLINE_STATE.spoolHealthy = false
        OFFLINE_STATE.latchRecordLossFault(
            'offline ban snapshot failed byte-exact readback verification',
            atRiskRecord
        )
        return false
    end

    OFFLINE_STATE.spoolActiveSlot = targetSlot
    OFFLINE_STATE.spoolGeneration = generation
    OFFLINE_STATE.spoolHealthy = true
    return true
end

OFFLINE_STATE.loadSpool = function()
    local legacyMigrationNeeded = false
    local markerReadOk, faultMarker = pcall(
        trustedLoadResourceFile,
        resourceName,
        OFFLINE_STATE.faultPath
    )
    if not markerReadOk then
        OFFLINE_STATE.spoolHealthy = false
        return false
    end
    if faultMarker == '' then
        -- LoadResourceFile returns nil for a missing marker and an empty string for a real
        -- zero-byte file. The latter is a torn/corrupt fault marker, not "no fault": selecting an
        -- older A/B snapshot after restart would reopen admission across the exact record-loss
        -- condition this marker exists to preserve.
        OFFLINE_STATE.faultLatched = true
        OFFLINE_STATE.faultReason = 'offline ban fault marker is empty or truncated'
        OFFLINE_STATE.spoolHealthy = false
        return false
    end
    if faultMarker ~= nil then
        if type(faultMarker) ~= 'string' or #faultMarker > (1024 * 1024) then
            OFFLINE_STATE.spoolHealthy = false
            return false
        end
        OFFLINE_STATE.faultLatched = true
        local markerDecodeOk, markerData = pcall(json.decode, faultMarker)
        if markerDecodeOk
            and type(markerData) == 'table'
            and markerData.version == 1
            and type(markerData.reason) == 'string'
            and #markerData.reason >= 1
            and #markerData.reason <= 512
            and (markerData.record == nil
                or OFFLINE_STATE.validSpoolRecord(markerData.record))
        then
            OFFLINE_STATE.faultReason = markerData.reason
            OFFLINE_STATE.faultRecord = markerData.record
        else
            -- Keep accepting the previous text-only marker format. It cannot recover an at-risk
            -- record, but its mere presence still permanently closes admission for reconciliation.
            OFFLINE_STATE.faultReason = faultMarker:sub(1, 512)
        end
    end

    local candidates = {}
    local anySlotPresent = false
    for slot, path in ipairs(OFFLINE_STATE.spoolPaths) do
        local readOk, payload = pcall(trustedLoadResourceFile, resourceName, path)
        if not readOk then
            OFFLINE_STATE.spoolHealthy = false
            return false
        end
        if payload ~= nil and payload ~= '' then
            anySlotPresent = true
            local stored, generation, statePayload =
                OFFLINE_STATE.decodeSpoolSnapshot(payload)
            if stored then
                candidates[#candidates + 1] = {
                    slot = slot,
                    stored = stored,
                    generation = generation,
                    statePayload = statePayload,
                }
            end
        end
    end

    local selected = nil
    for _, candidate in ipairs(candidates) do
        if not selected or candidate.generation > selected.generation then
            selected = candidate
        elseif candidate.generation == selected.generation
            and candidate.statePayload ~= selected.statePayload
        then
            -- Two divergent states cannot both be the unique latest commit. Refuse to guess.
            OFFLINE_STATE.spoolHealthy = false
            return false
        end
    end

    if selected then
        OFFLINE_STATE.spoolActiveSlot = selected.slot
        OFFLINE_STATE.spoolGeneration = selected.generation
        OFFLINE_STATE.applyStoredSpoolState(selected.stored)
    elseif anySlotPresent then
        -- Falling back to a legacy file here could resurrect a stale state and lose bans which had
        -- only reached a now-corrupt v2 slot. Existing-but-invalid v2 data is therefore fail-closed.
        OFFLINE_STATE.spoolHealthy = false
        return false
    else
        -- One-time v1 migration. The legacy file is never overwritten or deleted; a crash during
        -- the first v2 write can safely retry the migration on the next boot.
        local legacyReadOk, legacyPayload = pcall(
            trustedLoadResourceFile,
            resourceName,
            OFFLINE_STATE.spoolPath
        )
        if not legacyReadOk then
            OFFLINE_STATE.spoolHealthy = false
            return false
        end
        if legacyPayload ~= nil and legacyPayload ~= '' then
            if type(legacyPayload) ~= 'string' or #legacyPayload > (4 * 1024 * 1024) then
                OFFLINE_STATE.spoolHealthy = false
                return false
            end
            local legacyDecodeOk, legacyStored = pcall(json.decode, legacyPayload)
            if not legacyDecodeOk or not OFFLINE_STATE.validStoredSpoolState(legacyStored) then
                OFFLINE_STATE.spoolHealthy = false
                return false
            end
            OFFLINE_STATE.applyStoredSpoolState(legacyStored)
            legacyMigrationNeeded = true
        end
    end

    -- Pre-Ban-ID v2/v1 snapshots remain readable during a rolling upgrade. Allocate every
    -- missing immutable receipt before any reconnect worker can replay the queue, then commit the
    -- whole migrated state in one verified A/B snapshot. Re-cache after assignment because the
    -- reconciliation overlay stores Ban IDs by value, not by reference.
    local banIdsMigrated = false
    local recordsToMigrate = {}
    for _, record in ipairs(OFFLINE_STATE.pendingBans) do
        recordsToMigrate[#recordsToMigrate + 1] = record
    end
    if OFFLINE_STATE.overflowRecord then
        recordsToMigrate[#recordsToMigrate + 1] = OFFLINE_STATE.overflowRecord
    end
    if OFFLINE_STATE.faultRecord then
        recordsToMigrate[#recordsToMigrate + 1] = OFFLINE_STATE.faultRecord
    end
    for _, record in ipairs(recordsToMigrate) do
        local idReady, assigned = OFFLINE_STATE.ensureBanId(record)
        if not idReady then
            OFFLINE_STATE.spoolHealthy = false
            return false
        end
        if assigned then
            banIdsMigrated = true
            OFFLINE_STATE.cacheRecordForReconciliation(record)
        end
    end
    if (banIdsMigrated or legacyMigrationNeeded) and not OFFLINE_STATE.persistSpool() then
        return false
    end

    OFFLINE_STATE.spoolHealthy = true
    if OFFLINE_STATE.faultLatched then
        OFFLINE_STATE.active = true
        OFFLINE_STATE.deadlineEnforced = true
        OFFLINE_STATE.latchRecordLossFault(OFFLINE_STATE.faultReason)
    end
    return true
end

-- A queued ban blocks its identifiers locally through reconcileIdentifiers until an authoritative
-- snapshot confirms it, and a `pending` overlay has no expiry at all - that is deliberate, because
-- "we have not been able to ask the panel yet" must not let a cheater back in.
--
-- It is only correct while the upload can still succeed. These two bounds cover the cases where it
-- cannot, both of which used to leave a player locally banned forever with no way out: the panel
-- has no record to unban, and the spool survives restarts.
--
--   * A definitive rejection is not a connectivity problem. If the panel answered and the answer
--     was that this payload is invalid, retrying an identical payload forever cannot change it.
--     The panel is the authority on bans, so a record it refuses must not keep enforcing itself
--     locally where the operator can neither see nor revoke it. Unknown errors stay retryable, so
--     the fail-safe direction is to keep enforcing.
--   * The backstop covers everything else, including a permanent transport fault. Six hours is far
--     longer than any real outage - the offline grace window is two minutes - so reaching it means
--     something is broken rather than merely down, and continuing to block silently is worse than
--     surfacing it. Both paths log loudly, to the FXServer console and to the panel.
OFFLINE_STATE.PERMANENT_UPLOAD_ERRORS = {
    invalid_body = true,
    ban_id_conflict = true,
}
OFFLINE_STATE.PENDING_OVERLAY_MAX_MS = 21600000

OFFLINE_STATE.cacheRecordForReconciliation = function(record)
    if type(record) ~= 'table' then return end
    local cacheEntry = {
        category = record.detectionType or 'Banned',
        banId = OFFLINE_STATE.validBanId(record.banId) and record.banId or nil,
    }
    local identifiers = type(record.banIdentifiers) == 'table' and record.banIdentifiers or {}
    for _, identifier in ipairs(identifiers) do
        local value = type(identifier) == 'table' and identifier.value or identifier
        if type(value) == 'string' and value ~= '' then
            OFFLINE_STATE.reconcileIdentifiers[value] = {
                cacheEntry = cacheEntry,
                pending = true,
                startedAt = GetGameTimer(),
            }
        end
    end
    if type(record.playerLicense) == 'string'
        and record.playerLicense ~= ''
        and not record.playerLicense:match('^unknown:')
    then
        OFFLINE_STATE.reconcileIdentifiers[record.playerLicense] = {
            cacheEntry = cacheEntry,
            pending = true,
            startedAt = GetGameTimer(),
        }
    end
end

OFFLINE_STATE.markRecordUploaded = function(record)
    if type(record) ~= 'table' then return end
    local expiresAt = GetGameTimer() + 300000
    local function mark(identifier)
        local overlay = type(identifier) == 'string'
            and OFFLINE_STATE.reconcileIdentifiers[identifier]
            or nil
        if overlay then
            overlay.pending = false
            overlay.expiresAt = expiresAt
        end
    end
    for _, identifier in ipairs(
        type(record.banIdentifiers) == 'table' and record.banIdentifiers or {}
    ) do
        mark(type(identifier) == 'table' and identifier.value or identifier)
    end
    if type(record.playerLicense) == 'string'
        and not record.playerLicense:match('^unknown:')
    then
        mark(record.playerLicense)
    end
end

OFFLINE_STATE.mergeReconciliationOverlay = function(target, authoritativeSnapshot)
    if type(target) ~= 'table' or type(authoritativeSnapshot) ~= 'table' then return false end
    for identifier, overlay in pairs(OFFLINE_STATE.reconcileIdentifiers) do
        -- Only the raw snapshot fetched from the Panel may confirm a local ban. `target` already
        -- contains injected overlay rows after the first merge, so consulting it again would make
        -- the overlay confirm and delete itself before the queued upload appeared in a later
        -- authoritative snapshot.
        if authoritativeSnapshot[identifier] ~= nil then
            OFFLINE_STATE.reconcileIdentifiers[identifier] = nil
        elseif overlay.pending ~= true
            and type(overlay.expiresAt) == 'number'
            and WailsSessionSecurityPrivate.timerReached(GetGameTimer(), overlay.expiresAt)
        then
            -- A ban acknowledged by ingress may be deleted by an administrator before any later
            -- snapshot ever observes it. Keep the local block for a bounded reconciliation window,
            -- then honor the authoritative absence instead of banning that identity forever.
            OFFLINE_STATE.reconcileIdentifiers[identifier] = nil
        elseif overlay.pending == true
            and type(overlay.startedAt) == 'number'
            and WailsSessionSecurityPrivate.timerElapsed(GetGameTimer(), overlay.startedAt)
                >= OFFLINE_STATE.PENDING_OVERLAY_MAX_MS
        then
            -- The backstop. A pending overlay normally has no expiry on purpose, but six hours
            -- without the panel ever accepting this ban is a broken upload, not an outage, and
            -- silently keeping the identity blocked hides it from the operator completely - the
            -- panel has no ban to show, and no unban there can lift this.
            OFFLINE_STATE.reconcileIdentifiers[identifier] = nil
            logWarn(('A queued ban could not be delivered to the panel for %d hours and is no '
                .. 'longer being enforced locally. Check the panel connection and re-ban if '
                .. 'needed.'):format(OFFLINE_STATE.PENDING_OVERLAY_MAX_MS / 3600000))
        else
            target[identifier] = overlay.cacheEntry
        end
    end
    return true
end

OFFLINE_STATE.recordKey = function(record)
    local recordKey = tostring(record.playerLicense or '')
    if recordKey == '' or recordKey:match('^unknown:') then
        local firstIdentifier = type(record.banIdentifiers) == 'table'
            and record.banIdentifiers[1]
            or nil
        recordKey = firstIdentifier
            and tostring(firstIdentifier.value or firstIdentifier)
            or recordKey
    end
    return recordKey
end

OFFLINE_STATE.recordPriority = function(record)
    if type(record) ~= 'table' then return 1 end
    if type(record.operationPriority) == 'number'
        and record.operationPriority == math.floor(record.operationPriority)
        and record.operationPriority >= 1
        and record.operationPriority <= 3
    then
        return record.operationPriority
    end
    return record.detectionType == 'AntiCheatTamper' and 3 or 1
end

OFFLINE_STATE.claimRecord = function(record, owner)
    if type(record) ~= 'table' or owner == nil then return false end
    local current = OFFLINE_STATE.recordOwners[record]
    if current ~= nil and current ~= owner then return false end
    OFFLINE_STATE.recordOwners[record] = owner
    return true
end

OFFLINE_STATE.releaseRecord = function(record, owner)
    if type(record) == 'table' and OFFLINE_STATE.recordOwners[record] == owner then
        OFFLINE_STATE.recordOwners[record] = nil
        return true
    end
    return false
end

local function queueOfflineBan(record)
    local idReady = OFFLINE_STATE.ensureBanId(record)
    if not idReady then
        OFFLINE_STATE.latchRecordLossFault('ban ID allocation failed before durable staging', record)
        return false, nil
    end
    if not OFFLINE_STATE.validSpoolRecord(record) then
        OFFLINE_STATE.latchRecordLossFault('invalid ban record reached durable staging', record)
        return false, nil
    end
    OFFLINE_STATE.cacheRecordForReconciliation(record)
    -- A queued record means the authoritative ban store is not reconciled even if the WebSocket
    -- itself still reports connected. Existing players may use the bounded grace period, but no
    -- new admission is allowed until a fresh fetch and a complete queue flush both succeed.
    if not OFFLINE_STATE.active then
        OFFLINE_STATE.active = true
        OFFLINE_STATE.deadline = GetGameTimer() + OFFLINE_STATE.graceMs
        OFFLINE_STATE.deadlineEnforced = false
        OFFLINE_STATE.announced = false
    end
    if OFFLINE_STATE.faultLatched then
        lockProtectionGate('offline ban persistence requires operator reconciliation', true)
        return false, nil
    end
    -- One disconnecting client must not be able to fill the bounded queue with repeated static
    -- tamper events and evict unrelated players' bans. Dedupe by stable player identity; a later
    -- higher-priority operation upgrades the queued category instead of adding another row.
    local recordKey = OFFLINE_STATE.recordKey(record)
    for index, queued in ipairs(OFFLINE_STATE.pendingBans) do
        local queuedKey = OFFLINE_STATE.recordKey(queued)
        if queuedKey == recordKey then
            if OFFLINE_STATE.recordPriority(record) > OFFLINE_STATE.recordPriority(queued) then
                OFFLINE_STATE.pendingBans[index] = record
                if OFFLINE_STATE.persistSpool(record) then return true, record end
                return false, nil
            end
            return true, queued
        end
    end
    if OFFLINE_STATE.queueOverflowed and OFFLINE_STATE.overflowRecord then
        if OFFLINE_STATE.recordKey(OFFLINE_STATE.overflowRecord) == recordKey then
            if OFFLINE_STATE.recordPriority(record)
                > OFFLINE_STATE.recordPriority(OFFLINE_STATE.overflowRecord)
            then
                OFFLINE_STATE.overflowRecord = record
                if OFFLINE_STATE.persistSpool(record) then return true, record end
                return false, nil
            end
            return true, OFFLINE_STATE.overflowRecord
        end

        -- The first extra record has its own durable overflow slot. A second distinct record means
        -- the bounded automatic queue can no longer promise lossless replay. Preserve that record
        -- for the operator, write a separate restart-stable fault marker and permanently refuse
        -- admission; never overwrite either already-durable record.
        OFFLINE_STATE.latchRecordLossFault(
            'second distinct record exceeded the durable offline ban queue',
            record
        )
        OFFLINE_STATE.persistSpool()
        return false, nil
    end
    if #OFFLINE_STATE.pendingBans >= OFFLINE_STATE.banQueueMax then
        -- Never evict an unpersisted ban to make room for another one. Losing either record would
        -- turn a bounded-memory safeguard into a reconnect bypass. Capacity exhaustion is a hard
        -- protection fault and keeps admission closed for operator intervention.
        OFFLINE_STATE.queueOverflowed = true
        OFFLINE_STATE.overflowRecord = record
        if not OFFLINE_STATE.persistSpool(record) then return false, nil end
        lockProtectionGate('offline ban queue capacity exceeded')
        return true, record
    end
    OFFLINE_STATE.pendingBans[#OFFLINE_STATE.pendingBans + 1] = record
    if OFFLINE_STATE.persistSpool(record) then return true, record end
    return false, nil
end

OFFLINE_STATE.validBanAckData = function(result, expectedBanId)
    local data = type(result) == 'table' and result.ok == true and result.data or nil
    local banId = type(data) == 'table' and data.banId or nil
    if type(banId) ~= 'string'
        or #banId < 1
        or #banId > 128
        or not banId:find('%S')
        or banId:find('[%z\r\n]')
    then
        return nil
    end
    if expectedBanId ~= nil and banId ~= expectedBanId then return nil end
    return data
end

OFFLINE_STATE.validEvidenceAckData = function(result)
    local data = type(result) == 'table' and result.ok == true and result.data or nil
    local evidenceUrl = type(data) == 'table' and data.evidenceUrl or nil
    local evidenceHash = type(data) == 'table' and data.evidenceHash or nil
    if type(evidenceUrl) ~= 'string'
        or #evidenceUrl < 1
        or #evidenceUrl > 2048
        or evidenceUrl:match('^https?://[^%s]+$') == nil
        or evidenceUrl:find('[%z\r\n]')
        or type(evidenceHash) ~= 'string'
        or evidenceHash:match('^[a-f0-9]+$') == nil
        or #evidenceHash ~= 64
        or data.screenshotReady ~= true
    then
        return nil
    end
    return data
end

-- `evidenceCaptureId` and `operationPriority` are local recovery/coordination metadata and are
-- deliberately never sent to the strict ingress ban schema. Keeping this projection in one place
-- prevents future queue fields from accidentally becoming part of the authenticated payload.
OFFLINE_STATE.encodeIngressBan = function(record)
    return pcall(json.encode, {
        banId = record.banId,
        playerLicense = record.playerLicense,
        playerName = record.playerName,
        identifiers = record.identifiers,
        banIdentifiers = record.banIdentifiers,
        reason = record.reason,
        detectionType = record.detectionType,
        ruleVersion = record.ruleVersion,
        evidenceUrl = record.evidenceUrl,
        evidenceHash = record.evidenceHash,
        expiresAtUnix = record.expiresAtUnix,
    })
end

OFFLINE_STATE.clearEvidenceReference = function(record, captureId, reason)
    if type(record) ~= 'table' or record.evidenceCaptureId ~= captureId then return true end
    record.evidenceCaptureId = nil
    if not OFFLINE_STATE.persistSpool(record) then
        record.evidenceCaptureId = captureId
        return false
    end
    pcall(function()
        ingress():wailsEvidenceAbort(captureId)
        ingress():wailsEvidenceDeleteCached(captureId)
    end)
    logDev(('cached evidence omitted for %s: %s'):format(
        tostring(record.playerName),
        tostring(reason or 'capture unavailable')
    ))
    return true
end

-- Uploads one already-finalized local clip as a single acknowledged WebSocket request. The local
-- clip is removed only after URL/hash are part of the byte-verified A/B ban spool. A crash before
-- that point simply retries the same capture id; ingress-api makes that upload idempotent.
OFFLINE_STATE.resolveCachedEvidence = function(record)
    local captureId = type(record) == 'table' and record.evidenceCaptureId or nil
    if captureId == nil then return true end
    if not ingress():wailsIsConnected() then return false end

    local result = callIngress(function(id, requestId)
        ingress():wailsEvidenceUploadCached(id, requestId)
    end, 38000, captureId)
    local evidence = OFFLINE_STATE.validEvidenceAckData(result)
    if evidence then
        local previousUrl = record.evidenceUrl
        local previousHash = record.evidenceHash
        record.evidenceUrl = evidence.evidenceUrl
        record.evidenceHash = evidence.evidenceHash
        record.evidenceCaptureId = nil
        if not OFFLINE_STATE.persistSpool(record) then
            record.evidenceUrl = previousUrl
            record.evidenceHash = previousHash
            record.evidenceCaptureId = captureId
            return false
        end
        local deleteOk, deleted = pcall(function()
            return ingress():wailsEvidenceDeleteCached(captureId)
        end)
        if not deleteOk or deleted ~= true then
            -- The remote object and durable ban reference are already safe. A local orphan is
            -- bounded by ingress.js's quota/TTL and must not poison the ban queue.
            logDev('failed to retire uploaded local evidence ' .. tostring(captureId))
        end
        logDev(('cached ban evidence uploaded: %s | %s'):format(
            tostring(record.playerName),
            tostring(captureId)
        ))
        return true
    end

    local resultError = type(result) == 'table' and tostring(result.error or '') or ''
    local errorCode = type(result) == 'table' and tostring(result.errorCode or '') or ''
    local permanentLocalFailure = errorCode == 'local_evidence_missing'
        or errorCode == 'local_evidence_corrupt'
        or errorCode == 'local_evidence_invalid'
        or errorCode == 'remote_evidence_conflict'
        or resultError == 'gameplay_proof_disabled'
        or resultError == 'evidence_conflict'
        or resultError == 'evidence_hash_mismatch'
    if permanentLocalFailure then
        return OFFLINE_STATE.clearEvidenceReference(
            record,
            captureId,
            errorCode ~= '' and errorCode or resultError
        )
    end
    logDev(('cached evidence upload deferred for %s: %s'):format(
        tostring(record.playerName),
        resultError ~= '' and resultError or errorCode ~= '' and errorCode or 'temporary error'
    ))
    return false
end

-- A valid ingress ACK is not enough to retire a ban. The shortened queue must itself become the
-- next verified A/B snapshot first. A crash anywhere before that point replays the old slot and may
-- create a duplicate Panel row, but cannot lose the ban.
OFFLINE_STATE.removeDurableRecord = function(record)
    if OFFLINE_STATE.removedRecords[record] then return true end

    local pendingBefore = {}
    for index, pending in ipairs(OFFLINE_STATE.pendingBans) do
        pendingBefore[index] = pending
    end
    local overflowedBefore = OFFLINE_STATE.queueOverflowed
    local overflowRecordBefore = OFFLINE_STATE.overflowRecord
    local found = false
    for index, pending in ipairs(OFFLINE_STATE.pendingBans) do
        if pending == record then
            table.remove(OFFLINE_STATE.pendingBans, index)
            found = true
            break
        end
    end
    if not found and OFFLINE_STATE.overflowRecord == record then
        OFFLINE_STATE.overflowRecord = nil
        OFFLINE_STATE.queueOverflowed = false
        found = true
    end
    if not found then
        -- A stronger same-identity record may have replaced this one while its network request was
        -- in flight. Never let the older ACK remove the replacement.
        local recordKey = OFFLINE_STATE.recordKey(record)
        for _, pending in ipairs(OFFLINE_STATE.pendingBans) do
            if OFFLINE_STATE.recordKey(pending) == recordKey then return false, 'superseded' end
        end
        if OFFLINE_STATE.overflowRecord
            and OFFLINE_STATE.recordKey(OFFLINE_STATE.overflowRecord) == recordKey
        then
            return false, 'superseded'
        end
        OFFLINE_STATE.latchRecordLossFault(
            'acknowledged ban was missing from the durable queue',
            record
        )
        return false, 'missing'
    end

    if OFFLINE_STATE.queueOverflowed
        and OFFLINE_STATE.overflowRecord
        and #OFFLINE_STATE.pendingBans < OFFLINE_STATE.banQueueMax
    then
        OFFLINE_STATE.pendingBans[#OFFLINE_STATE.pendingBans + 1] =
            OFFLINE_STATE.overflowRecord
        OFFLINE_STATE.overflowRecord = nil
        OFFLINE_STATE.queueOverflowed = false
    end
    if not OFFLINE_STATE.persistSpool(record) then
        OFFLINE_STATE.pendingBans = pendingBefore
        OFFLINE_STATE.queueOverflowed = overflowedBefore
        OFFLINE_STATE.overflowRecord = overflowRecordBefore
        OFFLINE_STATE.cacheRecordForReconciliation(record)
        return false, 'persist'
    end
    OFFLINE_STATE.removedRecords[record] = true
    OFFLINE_STATE.markRecordUploaded(record)
    return true
end

-- Replays every queued offline ban through the same single-ban ingress path a live ban already
-- uses - no new ingress-api endpoint needed. The durable queue keeps a record in place until its
-- individual ingress acknowledgement has arrived and the shortened spool was written successfully.
-- The panel answered, and the answer was that this record is not acceptable. Retrying an identical
-- payload cannot change that, so the record stops being a queued upload and stops enforcing itself
-- locally: the panel is the authority on bans, and a ban it refuses is one the operator can
-- neither see in the dashboard nor revoke there. Keeping it would be an invisible permanent block,
-- which is exactly the failure this path was added for.
--
-- Loud on both channels on purpose. This means a ban was lost, and losing one silently is worse
-- than the block it replaces.
OFFLINE_STATE.abandonRejectedRecord = function(record, resultError)
    local label = ('%s | %s'):format(
        tostring(record.playerName),
        tostring(record.detectionType or 'Banned')
    )
    logWarn(('The panel rejected a queued ban (%s) as invalid: %s. It has been dropped and is no '
        .. 'longer enforced locally. This is a bug, not a connection problem - please report it.')
        :format(label, tostring(resultError)))
    -- Reuse the acknowledged-ban window rather than clearing immediately, so an admin who is
    -- looking at this right now still sees consistent behaviour for a few minutes.
    OFFLINE_STATE.markRecordUploaded(record)
    OFFLINE_STATE.removeDurableRecord(record)
end

local function flushOneOfflineBan(record)
    local owner = {}
    if not OFFLINE_STATE.claimRecord(record, owner) then
        -- A live ban worker still owns this record while its client capture/finalize or confirmed
        -- upload is in flight. Reconnect flushes must never abort or duplicate that work.
        logDev('queued offline ban is still owned by a live worker; deferring it')
        return false
    end

    if not OFFLINE_STATE.resolveCachedEvidence(record) then
        OFFLINE_STATE.releaseRecord(record, owner)
        return false
    end

    local encodeOk, payload = OFFLINE_STATE.encodeIngressBan(record)
    if not encodeOk then
        logDev('failed to encode queued offline ban, keeping it queued: ' .. tostring(payload))
        OFFLINE_STATE.releaseRecord(record, owner)
        return false
    end

    local result = callIngress(function(banJson, requestId)
        ingress():wailsReportBan(banJson, requestId)
    end, 12000, payload)
    if OFFLINE_STATE.validBanAckData(result, record.banId) then
        local removed, removeReason = OFFLINE_STATE.removeDurableRecord(record)
        OFFLINE_STATE.releaseRecord(record, owner)
        if not removed and removeReason ~= 'superseded' then return false end
        logDev(('ban synced to panel: %s | %s'):format(
            tostring(record.playerName),
            ('%s | BAN-ID: %s'):format(tostring(record.reason), tostring(record.banId))
        ))
        return true
    end

    OFFLINE_STATE.releaseRecord(record, owner)
    if type(result) == 'table' and result.ok == true then
        logDev('malformed ingress acknowledgement for queued offline ban; keeping it queued')
    else
        local resultError = type(result) == 'table' and result.error or 'unknown error'
        if OFFLINE_STATE.PERMANENT_UPLOAD_ERRORS[resultError] == true then
            OFFLINE_STATE.abandonRejectedRecord(record, resultError)
            return false
        end
        logDev('failed to upload queued offline ban, keeping it queued: ' .. tostring(resultError))
    end
    return false
end

local function flushOfflineBanQueue()
    if OFFLINE_STATE.queueOverflowed
        and OFFLINE_STATE.overflowRecord
        and #OFFLINE_STATE.pendingBans < OFFLINE_STATE.banQueueMax
    then
        local promotedRecord = OFFLINE_STATE.overflowRecord
        local pendingBefore = {}
        for index, pending in ipairs(OFFLINE_STATE.pendingBans) do
            pendingBefore[index] = pending
        end
        OFFLINE_STATE.pendingBans[#OFFLINE_STATE.pendingBans + 1] = promotedRecord
        OFFLINE_STATE.overflowRecord = nil
        OFFLINE_STATE.queueOverflowed = false
        if not OFFLINE_STATE.persistSpool(promotedRecord) then
            OFFLINE_STATE.pendingBans = pendingBefore
            OFFLINE_STATE.overflowRecord = promotedRecord
            OFFLINE_STATE.queueOverflowed = true
            OFFLINE_STATE.cacheRecordForReconciliation(promotedRecord)
            return false
        end
    end
    if #OFFLINE_STATE.pendingBans == 0 then
        OFFLINE_STATE.announcedUploadQueueSize = nil
        OFFLINE_STATE.announcedReconciliationFailure = false
        return OFFLINE_STATE.spoolHealthy
            and not OFFLINE_STATE.queueOverflowed
            and not OFFLINE_STATE.faultLatched
    end
    local queue = {}
    for index, record in ipairs(OFFLINE_STATE.pendingBans) do queue[index] = record end
    -- Every ban is staged in this durable queue before its live worker starts evidence/remote
    -- work. Seeing a queued record therefore does NOT mean the control plane is offline. Only
    -- replay records which no live worker owns; treating the expected ownership window as a
    -- reconciliation failure used to manufacture a fake connection loss on every online ban.
    local replayQueue = {}
    for _, record in ipairs(queue) do
        if OFFLINE_STATE.recordOwners[record] == nil then
            replayQueue[#replayQueue + 1] = record
        end
    end
    if #replayQueue == 0 then
        local busyMarker = -#queue
        if OFFLINE_STATE.announcedUploadQueueSize ~= busyMarker then
            OFFLINE_STATE.announcedUploadQueueSize = busyMarker
            logDev(('deferring %d durably staged ban(s) owned by live worker(s)'):format(#queue))
        end
        return false, 'busy'
    end
    if OFFLINE_STATE.announcedUploadQueueSize ~= #replayQueue then
        OFFLINE_STATE.announcedUploadQueueSize = #replayQueue
        if #replayQueue == 1 and ingress():wailsIsConnected() then
            logDev('syncing 1 durably recorded ban to the panel')
        else
            logWarn(('Reconciling %d durably queued ban(s)...'):format(#replayQueue))
        end
    else
        logDev(('retrying %d durable ban reconciliation upload(s)'):format(#replayQueue))
    end
    local allResolved = true
    for _, record in ipairs(replayQueue) do
        if not flushOneOfflineBan(record) then allResolved = false end
    end
    if not allResolved
        or not OFFLINE_STATE.spoolHealthy
        or OFFLINE_STATE.queueOverflowed
        or OFFLINE_STATE.faultLatched
    then
        return false, 'failed'
    end
    if #OFFLINE_STATE.pendingBans ~= 0 then
        return false, 'busy'
    end
    OFFLINE_STATE.announcedReconciliationFailure = false
    return true
end

-- Soft counterpart to lockProtectionGate for a transient connectivity loss during an already-open
-- session. If the gate is already closed (or was never opened - e.g. still starting up), there is
-- no session continuity worth preserving, so this just defers straight to the hard lockdown.
WailsSessionSecurityPrivate.announceControlPlaneInterruption = function(now)
    if not OFFLINE_STATE.interruptionActive or OFFLINE_STATE.announced then
        return false
    end
    local elapsed = WailsSessionSecurityPrivate.timerElapsed(
        now,
        OFFLINE_STATE.interruptionStartedAt
    )
    if elapsed < OFFLINE_STATE.briefInterruptionThresholdMs then return false end
    OFFLINE_STATE.announced = true
    logWarn(('License server connection lost; waiting for recovery (%s).'):format(
        tostring(OFFLINE_STATE.interruptionReason or 'unknown reason')
    ))
    return true
end

WailsSessionSecurityPrivate.finishControlPlaneInterruption = function()
    if not OFFLINE_STATE.interruptionActive then return end
    local now = GetGameTimer()
    local elapsed = WailsSessionSecurityPrivate.timerElapsed(
        now,
        OFFLINE_STATE.interruptionStartedAt
    )
    WailsSessionSecurityPrivate.announceControlPlaneInterruption(now)
    local wasAnnounced = OFFLINE_STATE.announced
    local reason = tostring(OFFLINE_STATE.interruptionReason or 'unknown reason')
    OFFLINE_STATE.interruptionActive = false
    OFFLINE_STATE.interruptionStartedAt = 0
    OFFLINE_STATE.interruptionReason = nil
    OFFLINE_STATE.announced = false
    if wasAnnounced then
        logOk(('Reconnected after %.1f seconds.'):format(elapsed / 1000))
    else
        logDev(('brief license-server interruption recovered in %dms: %s'):format(
            math.floor(elapsed),
            reason
        ))
    end
end

local function enterOfflineModeOrLockGate(reason)
    local now = GetGameTimer()
    if not OFFLINE_STATE.interruptionActive then
        OFFLINE_STATE.interruptionActive = true
        OFFLINE_STATE.interruptionStartedAt = now
        OFFLINE_STATE.interruptionReason = tostring(reason or 'unknown reason')
        OFFLINE_STATE.announced = false
    end

    if not protectionGateOpen then
        lockProtectionGate(reason)
        return
    end

    if not OFFLINE_STATE.active then
        OFFLINE_STATE.active = true
        OFFLINE_STATE.deadline = now + OFFLINE_STATE.graceMs
        OFFLINE_STATE.deadlineEnforced = false
    end

    WailsSessionSecurityPrivate.announceControlPlaneInterruption(now)
    if not OFFLINE_STATE.deadlineEnforced
        and WailsSessionSecurityPrivate.timerReached(now, OFFLINE_STATE.deadline)
    then
        OFFLINE_STATE.deadlineEnforced = true
        lockProtectionGate(reason)
    end
end

WailsSessionSecurityPrivate.resyncAfterControlPlaneFault = function(reason)
    WailsSessionSecurityPrivate.controlPlaneResyncGeneration =
        WailsSessionSecurityPrivate.controlPlaneResyncGeneration + 1
    WailsSessionSecurityPrivate.authConfigurationReady = false
    WailsSessionSecurityPrivate.policySynchronized = false
    WailsSessionSecurityPrivate.integrityAccepted = false
    WailsSessionSecurityPrivate.controlPlaneSessionMode = nil
    WailsSessionSecurityPrivate.bootPreflightComplete = false
    WailsSessionSecurityPrivate.bootPreflightGeneration = nil
    pcall(function() ingress():wailsDisconnect('control_plane_resync') end)
    -- An authenticated-but-malformed response is not a connectivity blip. Immediately remove
    -- every player from the now-untrusted session. The fatal latch deliberately requires an
    -- operator-controlled resource restart before a fresh auth + snapshot may reopen the gate.
    lockProtectionGate(reason or 'authenticated control-plane update was malformed', true)
end

-- Fetch and queued-ban uploads can each await ingress, and a 200-record replay may therefore keep
-- the ordinary heartbeat/reconnect thread occupied far beyond the two-minute grace. Enforce the
-- deadline from an independent scheduler lease so a technically-open WebSocket or slow serial
-- flush can never extend offline play indefinitely. OFFLINE_STATE remains active until a complete
-- fetch+flush succeeds; this watchdog only performs the one-time hard lockdown.
CreateThread(function()
    while true do
        Wait(250)
        local now = GetGameTimer()
        WailsSessionSecurityPrivate.announceControlPlaneInterruption(now)
        if OFFLINE_STATE.active
            and not OFFLINE_STATE.deadlineEnforced
            and WailsSessionSecurityPrivate.timerReached(now, OFFLINE_STATE.deadline)
        then
            OFFLINE_STATE.deadlineEnforced = true
            lockProtectionGate('offline protection grace expired')
        end
    end
end)

local function checkRequiredServerPermissions()
    local missing = {}
    local workerPermissionReadyAfterRestart = false
    local permissionRepairRestartScheduled = false

    local childCheckOk, childProcessAllowed = pcall(function()
        return ingress():wailsHasUnsafeChildProcessPermission()
    end)
    if not childCheckOk or childProcessAllowed ~= true then
        missing[#missing + 1] = 'add_unsafe_child_process_permission "Wails"'
    end

    local workerCheckOk, workerAllowed = pcall(function()
        return ingress():wailsHasUnsafeWorkerPermission()
    end)
    if not workerCheckOk or workerAllowed ~= true then
        if childCheckOk and childProcessAllowed == true then
            local repairOk, repairStatus = pcall(function()
                return ingress():wailsEnsureUnsafeWorkerPermissionConfig()
            end)
            if repairOk and repairStatus == 'worker_permission_added' then
                workerPermissionReadyAfterRestart = true
                logWarn('Wails added add_unsafe_worker_permission "Wails" directly below its existing child-process permission in server.cfg.')
            elseif repairOk and repairStatus == 'worker_permission_present_in_cfg' then
                workerPermissionReadyAfterRestart = true
                logWarn('The worker permission already exists next to the child-process permission but is not active yet.')
            else
                logWarn('Wails could not safely add its worker permission automatically ('
                    .. tostring(repairStatus or 'worker_permission_repair_failed') .. ').')
            end

            if workerPermissionReadyAfterRestart then
                if GetResourceState('monitor') ~= 'started' then
                    logWarn('No txAdmin monitor is active. Restart the complete FXServer process manually.')
                else
                    local scheduleOk, scheduled = pcall(function()
                        return ingress():wailsRestartAfterSharedInstall()
                    end)
                    if scheduleOk and scheduled == true then
                        permissionRepairRestartScheduled = true
                        logWarn('FXServer restarts automatically in 5 seconds to activate the worker permission.')
                    else
                        logWarn('Auto-restart failed. Restart the complete FXServer process manually.')
                    end
                end
            end
        end
        missing[#missing + 1] = 'add_unsafe_worker_permission "Wails"'
    end

    if #missing == 0 then
        WailsSessionSecurityPrivate.requiredServerPermissionsReady = true
        return true
    end

    lockProtectionGate('required server.cfg permissions are missing', true)
    if permissionRepairRestartScheduled then
        logWarn('Protection remains closed until txAdmin completes the automatic FXServer restart.')
    elseif workerPermissionReadyAfterRestart then
        logWarn('The worker permission is written but is not active. Restart the complete FXServer process manually.')
    else
        logWarn('Wails cannot start until these lines exist before "ensure Wails" in server.cfg:')
        for _, line in ipairs(missing) do
            logWarn('  ' .. line)
        end
        logWarn('Restart FXServer after updating server.cfg. A resource restart alone is not sufficient.')
    end
    return false
end

WailsSessionSecurityPrivate.isProtectionReadyForAdmission = function(requireOpenGate)
    if (requireOpenGate ~= false and not protectionGateOpen)
        or WailsSessionSecurityPrivate.protectionHardLockReason
        or WailsSessionSecurityPrivate.fxServerDetectionProtectionsReady ~= true
        or WailsSessionSecurityPrivate.fxServerDetectionProtectionRetryScheduled
        or not WailsSessionSecurityPrivate.requiredServerPermissionsReady
        or not WailsSessionSecurityPrivate.authConfigurationReady
        or not WailsSessionSecurityPrivate.policySynchronized
        or not WailsSessionSecurityPrivate.integrityAccepted
        or not WailsSessionSecurityPrivate.bootPreflightComplete
        or (WailsSessionSecurityPrivate.sharedInstallerAdmissionState ~= 'strict_ready'
            and WailsSessionSecurityPrivate.sharedInstallerAdmissionState ~= 'compatibility_ready')
        or WailsSessionSecurityPrivate.updatePending
        or not banListLoaded
        or OFFLINE_STATE.active
        or not OFFLINE_STATE.spoolHealthy
        or #OFFLINE_STATE.pendingBans ~= 0
        or OFFLINE_STATE.queueOverflowed
        or OFFLINE_STATE.faultLatched
    then
        return false
    end
    local connectedOk, connected = pcall(function() return ingress():wailsIsConnected() end)
    return connectedOk and connected == true
end

local function openProtectionGate()
    if not WailsSessionSecurityPrivate.isProtectionReadyForAdmission(false) then return false end
    if protectionGateOpen then return true end
    protectionGateOpen = true
    protectionLockdownAnnounced = false
    logOk('Anticheat started successfully.')
    return true
end
WailsSessionSecurityPrivate.openProtectionGate = openProtectionGate

-- ---------------------------------------------------------------------------
-- Auth handshake + WebSocket session (see stuff/server/ingress.js) — reconnects
-- automatically; the heartbeat loop below is what drives reconnect attempts.
-- ---------------------------------------------------------------------------
local hasConnectedBefore = false
local function connect()
    WailsSessionSecurityPrivate.authConfigurationReady = false
    WailsSessionSecurityPrivate.policySynchronized = false
    local resyncGeneration = WailsSessionSecurityPrivate.controlPlaneResyncGeneration
    local reconnecting = hasConnectedBefore
    local result = callIngress(function(version, requestId)
        ingress():wailsConnect(version, requestId)
    end, 12000, WAILS_VERSION)

    if not result.ok then
        local retryAfterMs = tonumber(result.retryAfterMs)
        if retryAfterMs
            and retryAfterMs >= 250
            and retryAfterMs <= 300000
        then
            WailsSessionSecurityPrivate.requestedReconnectDelayMs =
                math.floor(retryAfterMs)
        end
        local hardAuthErrors = {
            protocol_upgrade_required = 'resource authentication protocol is unsupported',
            policy_schema_upgrade_required = 'resource policy schema is unsupported',
            auth_protocol_malformed = 'authenticated control-plane protocol was malformed',
        }
        local hardReason = hardAuthErrors[tostring(result.errorCode or '')]
        if hardReason and not WailsSessionSecurityPrivate.attemptSelfHealUpdate(hardReason) then
            lockProtectionGate(hardReason, true)
        end
        logDev('connect failed: ' .. tostring(result.error or 'unknown error'))
        return false, result
    end
    local socketOk, socketConnected = pcall(function() return ingress():wailsIsConnected() end)
    if WailsSessionSecurityPrivate.controlPlaneResyncGeneration ~= resyncGeneration
        or not socketOk
        or socketConnected ~= true
    then
        pcall(function() ingress():wailsDisconnect('superseded_auth') end)
        return false, { ok = false, error = 'connection_superseded_during_auth' }
    end

    local authenticatedPolicy =
        WailsSessionSecurityPrivate.validatePolicySnapshot(result)
    if not authenticatedPolicy
        or type(result.connectionAttemptId) ~= 'string'
        or #result.connectionAttemptId ~= 24
        or not result.connectionAttemptId:match('^[0-9a-f]+$')
        or result.protocolVersion ~= 5
        or result.policySchemaVersion ~= 1
        or (result.sessionMode ~= 'full' and result.sessionMode ~= 'update_only')
        or (WailsSessionSecurityPrivate.controlPlanePolicyRevision > 0
            and authenticatedPolicy.policyRevision
                < WailsSessionSecurityPrivate.controlPlanePolicyRevision)
    then
        WailsSessionSecurityPrivate.resyncAfterControlPlaneFault(
            'authenticated configuration was malformed'
        )
        return false, { ok = false, error = 'malformed_authenticated_configuration' }
    end

    -- The Panel revision is authoritative and monotone across every policy field. Local client
    -- revisions remain separate because they also preserve in-flight report compatibility.
    if not WailsSessionSecurityPrivate.commitPolicySnapshot(authenticatedPolicy, reconnecting) then
        return false, { ok = false, error = 'npc_population_requirement_failed' }
    end
    WailsSessionSecurityPrivate.controlPlaneSessionMode = result.sessionMode
    WailsSessionSecurityPrivate.authConfigurationReady = true
    WailsSessionSecurityPrivate.policySynchronized = true
    -- Authentication works again, so a later unrelated failure deserves its own single attempt.
    -- Leaving the marker would spend the one restart this build is ever allowed on an old problem.
    if result.sessionMode == 'full' then
        pcall(DeleteResourceKvp, WailsSessionSecurityPrivate.selfHealVersionKvp)
    end
    local readyOk, markedReady = pcall(function()
        return ingress():wailsMarkAuthReady(result.connectionAttemptId)
    end)
    if not readyOk or markedReady ~= true then
        WailsSessionSecurityPrivate.resyncAfterControlPlaneFault(
            'authenticated socket commit acknowledgement failed'
        )
        return false, { ok = false, error = 'auth_commit_ack_failed' }
    end
    if WailsSessionSecurityPrivate.controlPlaneResyncGeneration ~= resyncGeneration
        or not WailsSessionSecurityPrivate.authConfigurationReady
    then
        return false, { ok = false, error = 'connection_superseded_after_auth_commit' }
    end
    -- Every fully committed socket owns a distinct epoch. Long-running ban snapshot/replay work
    -- captures this value so an ACK from a socket that was replaced mid-refresh can never publish
    -- stale admission state into the new authenticated session.
    WailsSessionSecurityPrivate.controlPlaneConnectionEpoch =
        WailsSessionSecurityPrivate.controlPlaneConnectionEpoch + 1
    WailsSessionSecurityPrivate.requestedReconnectDelayMs = 0

    logDev('connected; policy contents were dumped by the accepted snapshot above')
    if not hasConnectedBefore then
        hasConnectedBefore = true
        printConnectedBanner(result.serverName or '?')
    elseif OFFLINE_STATE.interruptionActive and not OFFLINE_STATE.announced then
        logDev('license-server socket restored during brief-interruption window')
    else
        logOk('Trying to reconnect to the license server...')
    end
    return true
end

WailsSessionSecurityPrivate.acceptAuthoritativePolicySnapshot = function(
    snapshot,
    minimumRevision
)
    local policy = WailsSessionSecurityPrivate.validatePolicySnapshot(snapshot)
    if not policy then
        WailsSessionSecurityPrivate.resyncAfterControlPlaneFault(
            'authoritative policy snapshot was malformed'
        )
        return false
    end
    local currentRevision = WailsSessionSecurityPrivate.controlPlanePolicyRevision
    if policy.policyRevision < currentRevision then
        -- Heartbeat and an explicit getPolicy reconciliation can overlap. If another response
        -- advanced the local revision after this request began, its older-but-still-valid ACK is
        -- merely stale and must not tear down the newer session. A reply older than the revision
        -- present at request start is a true backend rollback/protocol fault.
        if type(minimumRevision) == 'number'
            and policy.policyRevision >= minimumRevision
        then
            return true
        end
        WailsSessionSecurityPrivate.resyncAfterControlPlaneFault(
            'authoritative policy revision moved backwards'
        )
        return false
    end
    if policy.policyRevision > currentRevision then
        if not WailsSessionSecurityPrivate.commitPolicySnapshot(policy, true) then return false end
        logDev(
            'authoritative policy reconciled at revision '
                .. tostring(policy.policyRevision)
        )
    end
    WailsSessionSecurityPrivate.policySynchronized = true
    openProtectionGate()
    return true
end

WailsSessionSecurityPrivate.synchronizePolicy = function()
    if WailsSessionSecurityPrivate.policySyncInFlight
        or not WailsSessionSecurityPrivate.authConfigurationReady
    then
        return false
    end
    WailsSessionSecurityPrivate.policySyncInFlight = true
    local resyncGeneration = WailsSessionSecurityPrivate.controlPlaneResyncGeneration
    local minimumRevision = WailsSessionSecurityPrivate.controlPlanePolicyRevision
    local result = callIngress(function(requestId)
        ingress():wailsGetPolicy(requestId)
    end, 12000)
    WailsSessionSecurityPrivate.policySyncInFlight = false

    if WailsSessionSecurityPrivate.controlPlaneResyncGeneration ~= resyncGeneration
        or not WailsSessionSecurityPrivate.authConfigurationReady
    then
        return false
    end
    if not result.ok then
        WailsSessionSecurityPrivate.policySynchronized = false
        enterOfflineModeOrLockGate('authoritative policy reconciliation failed')
        return false
    end
    return WailsSessionSecurityPrivate.acceptAuthoritativePolicySnapshot(
        result.data,
        minimumRevision
    )
end

local function logInitialConnectFailure(failure)
    failure = type(failure) == 'table' and failure or {}
    local errorCode = tostring(failure.errorCode or '')

    if errorCode == 'no_license_for_ip' then
        local detectedIp = tostring(failure.callerIp or 'unknown')
        logWarn('No license is assigned to this server IP. Set this IP on the license in the Wails panel.')
        logWarn(("Detected public IP: %s. "):format(detectedIp))
    elseif errorCode == 'license_banned' then
        logWarn('This server license is suspended. Check the license status in the Wails panel.')
    elseif errorCode == 'license_expired' then
        logWarn('This server license has expired. Renew it in the Wails panel.')
    elseif errorCode == 'rate_limited' then
        local retryAfterMs = tonumber(failure.retryAfterMs) or 15000
        logWarn(('License server rate limit reached; retrying in %.1f seconds.'):format(
            retryAfterMs / 1000
        ))
    elseif errorCode == 'previous_session_active' then
        -- Routine after a restart: the panel still holds the previous boot's socket lease. It
        -- expires on its own, and the reconnect loop below is already retrying, so this must not
        -- read like an outage.
        local retryAfterMs = tonumber(failure.retryAfterMs) or 15000
        logWarn(('The previous session of this server is still closing on the license server; reconnecting in up to %.0f seconds.'):format(
            retryAfterMs / 1000
        ))
    elseif errorCode == 'auth_request_timeout' or errorCode == 'auth_network_error' then
        -- Not an outage: the request never got an answer over this server's own connection.
        logWarn('No answer from the license server yet - the request did not get through from this server. Retrying in the background.')
    elseif errorCode == 'session_rejected' then
        logWarn('The license server rejected this session handshake. A fresh attempt follows automatically.')
    elseif errorCode == 'protocol_upgrade_required'
        or errorCode == 'policy_schema_upgrade_required'
        or errorCode == 'auth_protocol_malformed'
    then
        logWarn('This Wails resource and the license server use incompatible auth protocols. Install the latest signed resource build.')
    else
        logWarn('Could not reach the license server yet — retrying in the background. Details: ' ..
            tostring(failure.error or 'unknown error'))
    end
end

-- Close the ingress socket on the way out. Without this the panel never sees a close for a
-- `restart Wails` or an FXServer shutdown: its socket object stays OPEN, its ownership lease keeps
-- being renewed, and the NEXT boot - which carries a fresh resourceBootId - is refused with
-- `concurrent_boot_active` until the corpse finally times out. That surfaced to the operator as a
-- bare 502 and "license server is unavailable" for up to ~60s after every restart.
-- Registered here rather than next to the drop-players handler at the top of this file because
-- `ingress()` is not in lexical scope up there. Fire-and-forget by design: wailsDisconnect writes
-- the close frame synchronously, and there is no tick left to await a reply on.
AddEventHandler('onResourceStop', function(stoppedResource)
    if stoppedResource ~= resourceName then return end
    trustedPcall(function() ingress():wailsDisconnect('resource_stopping') end)
end)

-- ---------------------------------------------------------------------------
-- Heartbeat (also drives reconnect: if the socket dropped, reconnect first)
-- ---------------------------------------------------------------------------
local function heartbeat()
    if not ingress():wailsIsConnected() then
        enterOfflineModeOrLockGate('license server connection lost')
        if not connect() then return false end
    end
    if not WailsSessionSecurityPrivate.completeBootPreflight() then return false end
    if not WailsSessionSecurityPrivate.ensureSharedInstallerReady() then return false end
    if not protectionGateOpen or OFFLINE_STATE.active then
        -- A failed heartbeat can leave the WebSocket technically open. Require a fresh ban-list
        -- response before reopening player access.
        if not WailsSessionSecurityPrivate.refreshBanListSafely() then return false end
    end

    local players = GetPlayers()
    local minimumPolicyRevision = WailsSessionSecurityPrivate.controlPlanePolicyRevision
    local result = callIngress(
        function(isOnline, playerCount, maxSlots, version, requestId)
            ingress():wailsHeartbeat(isOnline, playerCount, maxSlots, version, requestId)
        end,
        12000,
        true,
        #players,
        GetConvarInt('sv_maxclients', 32),
        WAILS_VERSION
    )

    if not result.ok then
        logDev('heartbeat failed: ' .. tostring(result.error or 'unknown error'))
        enterOfflineModeOrLockGate('license server heartbeat failed')
        return false
    else
        -- A Redis push is an optimization, never the source of truth. Ingress attaches one full,
        -- DB-backed snapshot to every heartbeat ACK, bounding a completely lost publish.
        return WailsSessionSecurityPrivate.acceptAuthoritativePolicySnapshot(
            result.data,
            minimumPolicyRevision
        )
    end
end

-- ---------------------------------------------------------------------------
-- Boot-time self-update (see stuff/server/ingress.js's wailsGetUpdate). If this
-- resource is behind the Panel's latest version, it pulls a signed bundle;
-- ingress.js has ALREADY verified the Ed25519 signature (Node crypto, embedded
-- public key) before handing us the files, so the content delivered here is
-- trusted. Lua still revalidates the complete path set, stages/read-verifies every
-- byte, and rolls activation back on failure before a self "ensure" hot-swaps.
--
-- Runs ONCE at boot only (not per heartbeat), per the decided "update on boot" model.
--
-- Operational requirement: the uploaded Version.version MUST equal the `version`
-- field in the bundle's fxmanifest.lua. Otherwise the freshly-updated resource
-- still reports the old version on its next boot and would re-pull every start
-- (update loop).
-- ---------------------------------------------------------------------------
local UPDATE_REQUIRED_FILES = {
    'stuff/client/client.lua',
    'stuff/clientloader/clientloader.lua',
    'web/ui.html',
    'web/ui.js',
    'stuff/shared/shared.lua',
    'stuff/shared/shared.js',
    'stuff/server/ingress.js',
    'stuff/server/server.lua',
    -- Commit the advertised version only after every executable/content file is byte-verified.
    -- If the host dies during an earlier activation write, the old version remains visible and
    -- boot preflight requests the signed bundle again instead of accepting a half-update as current.
    'fxmanifest.lua',
}
local UPDATE_ALLOWED_FILES = {}
for _, path in ipairs(UPDATE_REQUIRED_FILES) do UPDATE_ALLOWED_FILES[path] = true end
-- Decoded (raw) byte budget, the second of the two gates a bundle has to pass; ingress.js's
-- MAX_UPDATE_BUNDLE_BASE64_BYTES is the encoded expansion of maxTotalBytes and must move with it.
-- Both were sized before Luraph-obfuscated client.lua/server.lua grew past them, at which point no
-- signed release could reach a running server at all - keep real headroom over the built artifact
-- rather than trimming these back to whatever the current release happens to measure.
local UPDATE_LIMITS = { maxFileBytes = 12 * 1024 * 1024, maxTotalBytes = 18 * 1024 * 1024 }

local function validateUpdateFiles(files)
    if type(files) ~= 'table' then return nil, 'files_not_table' end
    local byPath = {}
    local seen = {}
    local totalBytes = 0
    local indexedFiles = 0

    -- ipairs would silently truncate a sparse or mixed table. Require exactly one dense array
    -- entry for each signed resource path before any byte reaches SaveResourceFile.
    for key, _ in pairs(files) do
        if type(key) ~= 'number'
            or key % 1 ~= 0
            or key < 1
            or key > #UPDATE_REQUIRED_FILES
        then
            return nil, 'invalid_update_file_index'
        end
        indexedFiles = indexedFiles + 1
    end
    if indexedFiles ~= #UPDATE_REQUIRED_FILES or #files ~= indexedFiles then
        return nil, 'invalid_update_file_count'
    end

    for _, file in ipairs(files) do
        if type(file) ~= 'table'
            or type(file.path) ~= 'string'
            or type(file.content) ~= 'string'
            or not UPDATE_ALLOWED_FILES[file.path]
            or seen[file.path]
            or #file.content > UPDATE_LIMITS.maxFileBytes
        then
            return nil, 'invalid_update_file'
        end
        seen[file.path] = true
        totalBytes = totalBytes + #file.content
        if totalBytes > UPDATE_LIMITS.maxTotalBytes then return nil, 'update_too_large' end
        byPath[file.path] = file.content
    end

    local normalized = {}
    for _, requiredPath in ipairs(UPDATE_REQUIRED_FILES) do
        if not seen[requiredPath] then
            return nil, 'missing_update_file:' .. requiredPath
        end
        normalized[#normalized + 1] = {
            path = requiredPath,
            content = byPath[requiredPath],
        }
    end
    return normalized
end

WailsSessionSecurityPrivate.writeUpdateFileExactly = function(path, content)
    local writeOk, saved = pcall(
        trustedSaveResourceFile,
        resourceName,
        path,
        content,
        -1
    )
    if not writeOk or saved == false then return false, 'write_failed' end
    local readOk, readback = pcall(trustedLoadResourceFile, resourceName, path)
    if not readOk or readback ~= content then return false, 'readback_mismatch' end
    return true
end

WailsSessionSecurityPrivate.rollbackActivatedUpdate = function(originalFiles, attemptedPaths)
    local rollbackOk = true
    local rollbackFailure = nil
    for index = #attemptedPaths, 1, -1 do
        local path = attemptedPaths[index]
        local restored, restoreError = WailsSessionSecurityPrivate.writeUpdateFileExactly(
            path,
            originalFiles[path]
        )
        if not restored then
            rollbackOk = false
            rollbackFailure = rollbackFailure or (path .. ':' .. tostring(restoreError))
        end
    end
    return rollbackOk, rollbackFailure
end

local function checkForUpdate()
    -- Outlasts ingress.js's own getUpdate deadlines on purpose: a multi-megabyte signed bundle is
    -- a transfer, not a round trip, and the layer closest to the socket should be the one that
    -- decides it has stalled. Timing out here first would report a still-downloading update as
    -- unavailable and close the protection gate for it.
    local result = callIngress(function(currentVersion, requestId)
        ingress():wailsGetUpdate(currentVersion, requestId)
    end, 130000, WAILS_VERSION)

    if not result.ok then
        logDev('update check failed: ' .. tostring(result.error or 'unknown error'))
        return false, false
    end
    if result.upToDate == true then return false, true end
    if result.upToDate ~= false then
        logDev('update response rejected: missing exact upToDate state')
        return false, false
    end
    local validatedFiles, validationError = validateUpdateFiles(result.files)
    if not validatedFiles then
        logDev('update response rejected: ' .. tostring(validationError))
        return false, false
    end
    if type(result.version) ~= 'string'
        or #result.version < 1
        or #result.version > 64
        or result.version:find('[%c%s]')
    then
        logDev('update response rejected: invalid target version')
        return false, false
    end
    local targetManifest = nil
    for _, f in ipairs(validatedFiles) do
        if f.path == 'fxmanifest.lua' then targetManifest = f.content break end
    end
    local _, manifestVersion = ('\n' .. tostring(targetManifest or '')):match(
        '\n%s*version%s+([\'"])(.-)%1'
    )
    if manifestVersion ~= result.version then
        logDev('update response rejected: target manifest version mismatch')
        return false, false
    end

    logWarn(('Update %s available — downloading...'):format(tostring(result.version)))

    -- Phase 1: preserve the exact active bytes and prove every signed replacement can be stored at
    -- a non-executable sibling path. No active file changes during staging.
    local originalFiles = {}
    local stagedFiles = {}
    for _, f in ipairs(validatedFiles) do
        local originalReadOk, original = pcall(trustedLoadResourceFile, resourceName, f.path)
        if not originalReadOk or type(original) ~= 'string' then
            logDev('update snapshot failed for ' .. f.path .. '; active files left untouched')
            return false, false
        end
        originalFiles[f.path] = original

        local stagePath = f.path .. '.wails-update-stage'
        local staged, stageError = WailsSessionSecurityPrivate.writeUpdateFileExactly(
            stagePath,
            f.content
        )
        if not staged then
            logDev(
                'update staging failed for ' .. f.path .. ' (' .. tostring(stageError)
                    .. '); active files left untouched'
            )
            return false, false
        end
        local stageReadOk, stageReadback = pcall(
            trustedLoadResourceFile,
            resourceName,
            stagePath
        )
        if not stageReadOk or stageReadback ~= f.content then
            logDev('update staging readback changed for ' .. f.path .. '; active files left untouched')
            return false, false
        end
        stagedFiles[f.path] = stageReadback
    end

    -- Phase 2: activate only the exact staged readback. FiveM exposes no cross-file atomic rename,
    -- so every write is verified and any failure rolls every attempted path (including a possibly
    -- partial failing write) back to its exact pre-update bytes before the function returns.
    local attemptedPaths = {}
    for _, f in ipairs(validatedFiles) do
        attemptedPaths[#attemptedPaths + 1] = f.path
        local activated, activationError = WailsSessionSecurityPrivate.writeUpdateFileExactly(
            f.path,
            stagedFiles[f.path]
        )
        if not activated then
            local rollbackOk, rollbackError =
                WailsSessionSecurityPrivate.rollbackActivatedUpdate(
                    originalFiles,
                    attemptedPaths
                )
            if not rollbackOk then
                lockProtectionGate(
                    'signed update activation and rollback failed: ' .. tostring(rollbackError),
                    true
                )
            end
            logDev(
                'update activation failed for ' .. f.path .. ' ('
                    .. tostring(activationError) .. '); rollback=' .. tostring(rollbackOk)
            )
            return false, false
        end
    end

    -- Re-read the complete set once more immediately before scheduling the restart.
    for _, f in ipairs(validatedFiles) do
        local finalReadOk, finalReadback = pcall(
            trustedLoadResourceFile,
            resourceName,
            f.path
        )
        if not finalReadOk or finalReadback ~= stagedFiles[f.path] then
            local rollbackOk, rollbackError =
                WailsSessionSecurityPrivate.rollbackActivatedUpdate(
                    originalFiles,
                    attemptedPaths
                )
            if not rollbackOk then
                lockProtectionGate(
                    'signed update final verification and rollback failed: '
                        .. tostring(rollbackError),
                    true
                )
            end
            logDev(
                'update final-set verification failed for ' .. f.path
                    .. '; rollback=' .. tostring(rollbackOk)
            )
            return false, false
        end
    end

    logOk(
        ('Update %s applied (%d files, byte-verified) - restarting...'):format(
            tostring(result.version),
            #validatedFiles
        )
    )
    -- Delay so the current tick unwinds cleanly before the resource VM is restarted.
    Citizen.SetTimeout(1500, function()
        trustedExecuteCommand(('ensure %s'):format(resourceName))
    end)
    return true, true
end

-- ---------------------------------------------------------------------------
-- Native/environment shape checks, run once at boot before authenticating (see
-- reportServerTamper below for what happens on a positive). Two techniques ported from the
-- pre-rewrite project's auth.lua, both aimed at a companion script injected into this SAME
-- server-side Lua environment that reassigns or wraps a global/native to intercept what this
-- resource sends or reads (e.g. hooking TriggerServerEvent to swallow ban reports, or
-- LoadResourceFile to fake what the integrity check above reads back).
--
-- Not battle-tested against every real customer environment/FXServer build yet - false-positive
-- risk is real until proven otherwise, which is exactly why blacklistUnlessAdminOwned (Panel
-- side) exists: on an admin-owned license (e.g. this one, while testing) a misfire only warns,
-- never bans. Test locally first; only trust this on real customer licenses once confirmed
-- quiet against a genuinely clean install.
-- ---------------------------------------------------------------------------

-- A genuine, untouched stdlib table never has a metatable - FiveM/Lua never sets one on string/
-- table/os/json/debug. Any metatable's presence there means something is intercepting reads
-- (__index) or writes (__newindex) on it.
--
-- _G deliberately excluded (2026-07-18, real false positive on a clean install): FXServer's own
-- Lua runtime apparently attaches a metatable to _G itself for its own purposes (likely
-- global-tracking/sandboxing, unrelated to tampering), so its mere presence isn't a signal here -
-- would need to inspect the metatable's actual __index/__newindex to tell FXServer's own from a
-- hostile one, which isn't done yet.
local function checkMetatables()
    local guarded = { string = string, table = table, os = os, json = json, debug = debug }
    for name, tbl in pairs(guarded) do
        if getmetatable(tbl) ~= nil then
            return false, 'metatable attached to ' .. name
        end
    end
    return true
end

-- debug.getinfo() metadata for a handful of natives/stdlib functions this resource's own security
-- properties actually depend on. A companion script that reassigns e.g. TriggerServerEvent to a
-- Lua wrapper changes its debug.getinfo shape (gains upvalues/params, moves to a different
-- source) - this is what catches that, not behavior/output. Genuine FXServer natives are either
-- raw C functions ("=[C]") or thin Lua wrappers shipped by CitizenFX's own runtime (source
-- containing "citizen:") - never a path inside this or any other resource.
--
-- Bare identifiers ONLY (2026-07-18, real false positive on a clean install): the first version
-- of this looked functions up dynamically via a string-name table + `_G[name]`, mirroring the
-- pre-rewrite project's structure for less repetition - but unlike that project (which always
-- used a bare reference, e.g. `debug.getinfo(PerformHttpRequest, ...)`), `_G[name]` doesn't
-- reliably resolve FXServer's real natives here (same underlying reason `_G` itself turned out to
-- have an unexpected metatable above) - it read back `TriggerServerEvent` as nil on a genuinely
-- clean server. A bare identifier always resolves through whatever _ENV this chunk actually runs
-- under, which `_G[name]` string lookup does not reliably mirror.
local function checkNativeShapes()
    -- TriggerServerEvent deliberately NOT here (2026-07-18, real false positive): it's a
    -- CLIENT-side-only native (a client calls it to fire an event AT the server) - it simply
    -- doesn't exist in server-side Lua at all, on any clean install, hooked or not. My mistake
    -- putting it in a server-side check list in the first place, not a lookup-mechanism bug like
    -- the _G[name] one earlier. TriggerClientEvent (server -> client, genuinely used throughout
    -- this file for kicks/bans/evidence requests/etc.) is the real equivalent here.
    --
    -- fivemNative = true (2026-07-18, second real false positive): confirmed live that FXServer
    -- generates most action-natives (DropPlayer here, but presumably many others) as an
    -- individual auto-generated stub file named after the native itself
    -- ("@DropPlayer.lua", what="Lua") - a THIRD legitimate shape alongside raw-C and the
    -- citizen:-runtime files, which I only saw documented for a handful of natives in the
    -- pre-rewrite project's own check table and didn't generalize from. Rather than get burned
    -- once per native across several more rounds, every FiveM-provided function below now accepts
    -- all three shapes; only pure Lua-stdlib/FXServer-JSON functions (pcall/xpcall/type/json/
    -- debug.getinfo) are still held to the stricter raw-C-only requirement.
    local checks = {
        { name = 'TriggerClientEvent', func = TriggerClientEvent, fivemNative = true },
        { name = 'RegisterServerEvent', func = RegisterServerEvent, fivemNative = true },
        { name = 'AddEventHandler', func = AddEventHandler, fivemNative = true },
        { name = 'DropPlayer', func = DropPlayer, fivemNative = true },
        { name = 'GetPlayers', func = GetPlayers, fivemNative = true },
        { name = 'GetPlayerName', func = GetPlayerName, fivemNative = true },
        { name = 'GetPlayerIdentifiers', func = GetPlayerIdentifiers, fivemNative = true },
        { name = 'GetNumPlayerTokens', func = GetNumPlayerTokens, fivemNative = true },
        { name = 'GetPlayerToken', func = GetPlayerToken, fivemNative = true },
        { name = 'LoadResourceFile', func = LoadResourceFile, fivemNative = true },
        { name = 'SaveResourceFile', func = SaveResourceFile, fivemNative = true },
        { name = 'GetCurrentResourceName', func = GetCurrentResourceName, fivemNative = true },
        { name = 'GetResourceMetadata', func = GetResourceMetadata, fivemNative = true },
        -- The rest, added 2026-07-19 from the pre-rewrite project's CheckVars table - the first
        -- pass only carried over whatever the earlier native-shape-fix rounds happened to touch.
        { name = 'GetConvar', func = GetConvar, fivemNative = true },
        { name = 'GetStateBagValue', func = GetStateBagValue, fivemNative = true },
        { name = 'RegisterConsoleListener', func = RegisterConsoleListener, fivemNative = true },
        { name = 'Citizen.InvokeNative', func = Citizen and Citizen.InvokeNative },
        { name = 'load', func = load },
        { name = 'print', func = print },
        { name = 'table.concat', func = table.concat },
        -- Some sandboxed FXServer environments strip os.exit entirely - the pre-rewrite project's
        -- CheckVars explicitly allowed it to be nil without flagging, only checking its shape when
        -- present at all.
        { name = 'os.exit', func = os and os.exit, optional = true },
        { name = 'pcall', func = pcall },
        { name = 'xpcall', func = xpcall },
        { name = 'type', func = type },
        { name = 'json.encode', func = json.encode },
        { name = 'debug.getinfo', func = debug.getinfo },
    }

    for _, entry in ipairs(checks) do
        if type(entry.func) ~= 'function' then
            if not entry.optional then
                return false, entry.name .. ' is not a function'
            end
        else
            local info = debug.getinfo(entry.func, 'S')
            if not info then
                return false, entry.name .. ' has no debug info'
            end
            local isC = info.what == 'C' and info.source == '=[C]'
            local isCitizenRuntime = type(info.source) == 'string' and info.source:find('citizen:', 1, true) ~= nil
            local isOwnStub = entry.fivemNative and info.what == 'Lua' and info.source == '@' .. entry.name .. '.lua'
            if not isC and not isCitizenRuntime and not isOwnStub then
                return false, entry.name .. (' shape mismatch (source=%s what=%s)'):format(tostring(info.source), tostring(info.what))
            end
        end
    end

    return true
end

-- Two more checks ported from the pre-rewrite project's auth.lua (CheckStartedFiles/data.json),
-- both direct-enforce like checkMetatables above rather than experimental: there's no "shape" to
-- get subtly wrong here, the file/entry either exists or it doesn't.
local function checkNoCrackToolArtifacts()
    if LoadResourceFile(resourceName, 'data.json') ~= nil then
        return false, 'data.json present (known crack-tool artifact)'
    end
    return true
end

-- A genuine install only ever ships exactly these server_scripts/client_scripts - an extra entry
-- means a patch file is being loaded alongside this resource's own code. The old project's
-- CheckStartedFiles checked both metadata keys; the first pass here only ported server_script.
local ALLOWED_SERVER_SCRIPTS = {
    ['stuff/server/ingress.js'] = true,
    ['stuff/server/server.lua'] = true,
}
local ALLOWED_CLIENT_SCRIPTS = { ['stuff/client/client.lua'] = true }

local function checkResourceScriptAllowList(metadataKey, allowList)
    local count = GetNumResourceMetadata(resourceName, metadataKey)
    for i = 0, count - 1 do
        local path = GetResourceMetadata(resourceName, metadataKey, i)
        if not allowList[path] then
            return false, 'unexpected ' .. metadataKey .. ': ' .. tostring(path)
        end
    end
    return true
end

local function checkServerScriptAllowList()
    return checkResourceScriptAllowList('server_script', ALLOWED_SERVER_SCRIPTS)
end

local function checkClientScriptAllowList()
    return checkResourceScriptAllowList('client_script', ALLOWED_CLIENT_SCRIPTS)
end

-- Declared up here (not just before its two consumer threads further down) so the console-listener
-- tripwire below - which runs from an async callback, not a synchronous check function - can also
-- feed into the same decoupled-reporting mechanism instead of needing its own reporting path.
local pendingTamperReason = nil

-- ---------------------------------------------------------------------------
-- Server-side anti-tamper (ported from the pre-rewrite project's auth.lua/auth.js, 2026-07-18).
-- Threat model: NOT a player's game-client mod menu (that's client.lua's invoker) - this protects
-- the SERVER-SIDE resource itself against whoever has direct access to this FXServer box (the
-- license holder or anyone else with shell access to it) trying to debug, reverse-engineer, or
-- crack the anticheat's own server-side logic or licensing check. Every check below funnels into
-- this one function, which reuses the existing (previously unwired) wailsBlacklist export -
-- exactly the same "client self-reports tampering, Panel bans the license" pattern already used
-- by the player-side bootstrap/native-tamper handlers, just with no src/player involved.
-- ---------------------------------------------------------------------------
local function reportServerTamper(reason)
    reason = tostring(reason)
    logWarn('Server tamper detected: ' .. reason)
    -- Closed unconditionally, before the network round-trip below is even attempted - this alone
    -- already stops every player from being on THIS running instance regardless of whether the
    -- ban report below ever reaches the Panel.
    lockProtectionGate('server tamper: ' .. reason, true)

    -- Retries a few times before giving up. The pre-rewrite project's equivalent (JS-side,
    -- _softKill) killed the entire FXServer.exe process outright if the ban wasn't confirmed
    -- within 5s - deliberately NOT ported as-is: that kills every other resource/gamemode on the
    -- box too, not just this one, which is disproportionate for what's often just a transient
    -- network hiccup rather than a real block. lockProtectionGate above already achieves this
    -- resource's actual goal (no players on an untrusted server) without the collateral damage;
    -- retrying is the adaptation for the "make sure the ban actually lands" half of the old intent.
    local reported = false
    for attempt = 1, 3 do
        local ok, result = pcall(function()
            return callIngress(function(reasonArg, requestId)
                ingress():wailsBlacklist(reasonArg, requestId)
            end, 10000, reason)
        end)
        if ok and result and result.ok then
            reported = true
            break
        end
        if attempt < 3 then Wait(2000) end
    end
    if not reported then
        logDev('failed to report server tamper after 3 attempts: ' .. reason)
    end

    -- Deletes this resource's own files so a plain `ensure`/restart can't just pick back up where
    -- it left off - commented out until tested against a real box (2026-07-18: ported but not yet
    -- verified safe against this project's exact file layout/FXServer version).
    -- nukeResourceFiles()
end

local function latchPendingServerTamper(reason)
    reason = tostring(reason)
    if not pendingTamperReason then pendingTamperReason = reason end
    -- Reporting stays delayed/randomized, but containment cannot be delayed with it: once the
    -- local runtime confirms tamper, no authenticated refresh may reopen this process.
    lockProtectionGate('server tamper pending report: ' .. reason, true)
end

-- local RESOURCE_FILES_TO_ERASE = {
--     'fxmanifest.lua',
--     'stuff/client/client.lua',
--     'stuff/server/server.lua',
--     'stuff/server/ingress.js',
--     'web/ui.html',
--     'web/ui.js',
-- }
--
-- local function nukeResourceFiles()
--     for _, path in ipairs(RESOURCE_FILES_TO_ERASE) do
--         pcall(os.remove, '@' .. resourceName .. '/' .. path)
--     end
-- end

-- Every check below this point is unproven against a real FXServer build (unlike the checks
-- earlier in this file, which have already been calibrated live against a real, clean install
-- after two rounds of false positives). Rather than risk a THIRD blind guess that bans a clean
-- server, these run and log what they WOULD have flagged (via logDev, so DEV=true surfaces it)
-- without calling reportServerTamper - flip this to true once a clean boot on your real server
-- produces zero "[experimental]" log lines, and these start enforcing exactly like the checks above.
local ENFORCE_EXPERIMENTAL_CHECKS = false

-- debug.getinfo introspecting itself should always show the same fixed set of default values on
-- any genuine Lua 5.4 runtime (it's a C function describing another C function) - this is
-- portable across FXServer builds/versions, unlike the native-shape checks above, so lower
-- false-positive risk despite being "experimental" here (kept experimental only because it's
-- new/unvalidated in this codebase, not because the technique itself is shaky).
local DEBUG_GETINFO_DEFAULTS = {
    lastlinedefined = -1, nups = 0, source = '=[C]', isvararg = true, nparams = 0,
    linedefined = -1, what = 'C', short_src = '[C]', namewhat = '', currentline = -1,
}

local function checkSelfReferentialDebugInfo()
    local info = debug.getinfo(debug.getinfo)
    if not info then return false, 'debug.getinfo(debug.getinfo) returned nothing' end
    for key, expected in pairs(DEBUG_GETINFO_DEFAULTS) do
        if info[key] ~= nil and info[key] ~= expected then
            return false, ('debug.getinfo.%s == %s (expected %s)'):format(key, tostring(info[key]), tostring(expected))
        end
    end
    return true
end

-- Deliberately triggers a Lua error from a couple of stdlib functions (matching the pre-rewrite
-- project's exact call shape - string.find needs a pattern as its 2nd argument to even reach the
-- "string expected, got nil" error this relies on, not just a bare `nil`) and checks which FILE
-- debug.traceback shows as the call site. A companion script that WRAPS one of these (forwards to
-- the original after doing something malicious) changes the traceback's call depth even if it
-- fully preserves the original error message - substring match (not exact equality) against this
-- resource's own file, deliberately lenient since the exact traceback format is unconfirmed here.
local function checkErrorTracebacks()
    local badTrace = nil

    local function probe(fn)
        xpcall(fn, function(err)
            local trace = debug.traceback(tostring(err))
            if not trace:find('server.lua', 1, true) then
                badTrace = trace
            end
        end)
    end

    probe(function() string.find(nil, 'x') end)
    if badTrace then return false, 'string.find traceback did not mention server.lua: ' .. badTrace:gsub('\n', ' | ') end

    probe(function() math.random(100, 89) end)
    if badTrace then return false, 'math.random traceback did not mention server.lua: ' .. badTrace:gsub('\n', ' | ') end

    probe(function() math.floor(nil) end)
    if badTrace then return false, 'math.floor traceback did not mention server.lua: ' .. badTrace:gsub('\n', ' | ') end

    probe(function() string.dump(nil) end)
    if badTrace then return false, 'string.dump traceback did not mention server.lua: ' .. badTrace:gsub('\n', ' | ') end

    probe(function() debug.getinfo(1, 123) end)
    if badTrace then return false, 'debug.getinfo traceback did not mention server.lua: ' .. badTrace:gsub('\n', ' | ') end

    return true
end

-- string.dump only succeeds on genuine Lua closures - every function below is a raw C function on
-- a clean install, so dumping it should always error. A second, independent oracle for "has this
-- been replaced by a Lua wrapper" alongside the debug.getinfo-based shape checks above (ported from
-- the pre-rewrite project's auth.lua "Protection" checks, which used the same trick against
-- debug.traceback/json.decode/string.dump/debug.getinfo).
local function checkStringDumpOracle()
    local targets = {
        ['debug.getinfo'] = debug.getinfo,
        ['debug.traceback'] = debug.traceback,
        ['json.decode'] = json and json.decode,
        ['string.dump'] = string.dump,
    }
    for name, fn in pairs(targets) do
        if type(fn) == 'function' then
            local dumpSucceeded = pcall(string.dump, fn)
            if dumpSucceeded then
                return false, name .. ' is dumpable (expected a raw C function to error)'
            end
        end
    end
    return true
end

-- A clean function value never has a metatable attached (that requires an explicit
-- debug.setmetatable call) - presence on any of these suggests something wrapped it to intercept
-- calls via __call rather than replacing the global outright.
local function checkFunctionMetatables()
    local targets = {
        pcall = pcall, xpcall = xpcall,
        ['debug.getinfo'] = debug.getinfo, ['debug.traceback'] = debug.traceback,
        ['string.dump'] = string.dump,
    }
    for name, fn in pairs(targets) do
        if type(fn) == 'function' and getmetatable(fn) ~= nil then
            return false, 'metatable attached to ' .. name
        end
    end
    return true
end

-- Basic Lua VM sanity (ported from the pre-rewrite project's auth.lua __AC checks) - pure Lua
-- semantics, no FXServer-specific shape, so lower false-positive risk than the checks above despite
-- being new/unvalidated here. Catches a broken or faked pcall/xpcall implementation that the
-- shape/dump-based checks wouldn't necessarily notice.
local function checkExecutionSanity()
    local ok, err = pcall(function() error('wails_probe_pcall') end)
    if ok ~= false or type(err) ~= 'string' or not err:find('wails_probe_pcall', 1, true) then
        return false, 'pcall behavior mismatch'
    end

    local ok2, err2 = xpcall(function() error('wails_probe_xpcall') end, function(e) return e end)
    if ok2 ~= false or type(err2) ~= 'string' or not err2:find('wails_probe_xpcall', 1, true) then
        return false, 'xpcall behavior mismatch'
    end

    local function fails() error('wails_probe_consistency') end
    local consistencyOk1 = pcall(fails)
    local consistencyOk2 = xpcall(fails, function(e) return e end)
    if consistencyOk1 ~= consistencyOk2 then
        return false, 'pcall/xpcall consistency mismatch'
    end

    local upvalue = 0
    local function mutateAndFail()
        upvalue = upvalue + 1
        error('wails_probe_upvalue')
    end
    pcall(mutateAndFail)
    if upvalue ~= 1 then
        return false, 'pcall did not preserve upvalue mutation'
    end

    return true
end

-- Narrower version of the blanket "_G has a metatable" check removed above after a real false
-- positive (FXServer's own runtime attaches one to _G, unrelated to tampering) - this only flags
-- __newindex specifically, which a companion script would need to intercept new global writes.
-- Experimental since whether FXServer's own default _G metatable ever sets __newindex is
-- unconfirmed against a real box - exactly the kind of assumption that already burned this file
-- once.
local function checkGlobalNewindexHook()
    local mt = getmetatable(_G)
    if mt and mt.__newindex ~= nil then
        return false, '__newindex hook attached to _G'
    end
    return true
end

-- Overrides Citizen.Trace as a tripwire: legitimate code in this resource never calls it, so any
-- invocation means something else (a debugger/dev-tool integration, or a companion script probing
-- for one) is present. Ported from the pre-rewrite project; kept experimental since Citizen may be
-- one of FXServer's own dynamic proxy globals (see client.lua's invoker docs on Entity/Player/
-- GlobalState) rather than a plain table, unconfirmed whether overriding a field on it is safe.
-- Calls reportServerTamper directly (not gated by ENFORCE_EXPERIMENTAL_CHECKS) since, unlike the
-- other two checks above, there's no ambiguity to log-and-observe here - Citizen.Trace firing at
-- all is itself the only signal, there's no "shape" to get subtly wrong.
local function installTraceTripwire()
    if type(_G.Citizen) ~= 'table' then return end
    local ok = pcall(function()
        Citizen.Trace = function(...)
            reportServerTamper('Citizen.Trace invoked')
        end
    end)
    if not ok then
        logDev('[experimental] could not install Citizen.Trace tripwire')
    end
end

-- ---------------------------------------------------------------------------
-- Console-listener print-tamper tripwire (ported from the pre-rewrite project's
-- RegisterConsoleListener watcher). Registers a permanent listener on this resource's own console
-- channel once at boot: if something is intercepting/suppressing this resource's own console
-- output (e.g. to hide its own tamper logs from the operator), our own prints would never reach it.
--
-- Kept experimental (routed through pendingTamperReason/ENFORCE_EXPERIMENTAL_CHECKS like everything
-- else new in this file) since RegisterConsoleListener's exact FXServer semantics - does `channel`
-- really contain the resource name? can registration itself fail innocuously on some builds? - are
-- unconfirmed here, same caution that already cost three false-positive rounds on the native-shape
-- checks above.
--
-- The DEV-only probe below is the only part that ever prints something extra: production doesn't
-- get a dedicated diagnostic line just to self-test this, it relies on whatever this resource
-- already prints during normal operation (the startup banner, connect/ban log lines) to eventually
-- exercise the listener instead.
-- ---------------------------------------------------------------------------
local sawOwnConsoleOutput = false
local consoleListenerReentrant = false

local function installConsoleListenerTripwire()
    local ok = pcall(function()
        RegisterConsoleListener(function(channel, message)
            if consoleListenerReentrant then return end
            consoleListenerReentrant = true
            if type(channel) == 'string' and channel:find(resourceName, 1, true) and type(message) == 'string' then
                sawOwnConsoleOutput = true
            end
            consoleListenerReentrant = false
        end)
    end)
    if not ok then
        if ENFORCE_EXPERIMENTAL_CHECKS then
            latchPendingServerTamper('RegisterConsoleListener registration failed')
        else
            logDev('[experimental] would have flagged: RegisterConsoleListener registration failed')
        end
    end
    return ok
end

-- DEV-only self-test: prints an explicit random token (via logDev, so it only actually reaches the
-- console when DEV=true - production never gets this extra line) and verifies the listener above
-- actually saw it, so the mechanism itself can be calibrated during local testing.
local function verifyConsoleListenerInDev()
    if not DEV then return end
    sawOwnConsoleOutput = false
    local probeToken = 'wails_console_probe_' .. tostring(math.random(100000, 999999))
    logDev(probeToken)
    Wait(50)
    if not sawOwnConsoleOutput then
        logDev('[experimental] would have flagged: console listener did not observe our own probe output')
    end
end

-- ingress.js's execSync-hook check reports back a reason string (or nil) rather than a Lua
-- ok/reason pair, since it lives across the JS export boundary - wrapped to match the other
-- checks' shape.
local function checkExecSyncHook()
    local ok, reason = pcall(function() return ingress():wailsCheckExecSyncHook() end)
    if ok and reason then return false, reason end
    return true
end

-- Anti-replay/anti-probing check (ported from the pre-rewrite project's checkifstarted/
-- justsomethingshehehe). The paired JS export (see ingress.js's wailsCheckCallSequence) only
-- returns the two expected values on its first two calls ever - deliberately called exactly twice
-- here, matching that. A mismatch means something else already called this export before we did
-- (probing/replaying it out of band), which the export's own call counter turns into a mismatch on
-- our very first legitimate call.
--
-- Boot-only by design, NOT part of runExperimentalChecks: that list is re-run every 3-8s by the
-- periodic loop below, which would exhaust this export's two-call budget on its own second pass and
-- self-flag with nothing having actually tampered.
local function checkExportCallSequence()
    local ok1, seq1 = pcall(function() return ingress():wailsCheckCallSequence() end)
    local ok2, seq2 = pcall(function() return ingress():wailsCheckCallSequence() end)
    if not ok1 or not ok2 then
        return true -- export unavailable - nothing to compare against, fail open like checkExecSyncHook
    end
    if seq1 ~= 'wails_seq_1' or seq2 ~= 'wails_seq_2' then
        return false, ('export call-sequence mismatch (seq1=%s seq2=%s)'):format(tostring(seq1), tostring(seq2))
    end
    return true
end

local function runExperimentalChecks()
    local checks = {
        checkNativeShapes, checkSelfReferentialDebugInfo, checkErrorTracebacks, checkExecSyncHook,
        checkStringDumpOracle, checkFunctionMetatables, checkExecutionSanity, checkGlobalNewindexHook,
    }
    for _, check in ipairs(checks) do
        local ok, reason = check()
        if not ok then
            if ENFORCE_EXPERIMENTAL_CHECKS then
                reportServerTamper(reason)
                return false
            else
                logDev('[experimental] would have flagged: ' .. tostring(reason))
            end
        end
    end
    return true
end

-- ---------------------------------------------------------------------------
-- Resource integrity check (anti-crack). Reads the fixed security-critical resource set, hashes
-- every exact file through ingress.js's captured Node crypto module, and sends only the bounded
-- SHA-256 manifest. Complete post-Luraph/js-confuser artifacts exceeded the former 2 MiB frame and
-- made Lua JSON encoding hitch the server thread. The Panel independently derives expected hashes
-- from its immutable signed VersionBundle and remains the authority for the verdict.
-- ---------------------------------------------------------------------------
local INTEGRITY_CHECK_FILES = {
    'fxmanifest.lua',
    'stuff/server/server.lua',
    'stuff/server/ingress.js',
    'stuff/client/client.lua',
    'stuff/clientloader/clientloader.lua',
    'stuff/shared/shared.lua',
    'stuff/shared/shared.js',
    'web/ui.html',
    -- Was 'web/secure-transport.js' — that file's code now lives inside ui.js (merged 2026-07-22),
    -- so this entry moved with it rather than being dropped. Otherwise the browser-side transport
    -- crypto code would go from checked to silently unchecked as a side effect of the merge.
    'web/ui.js',
}

local function verifyIntegrity()
    WailsSessionSecurityPrivate.integrityAccepted = false
    local files = {}
    for _, path in ipairs(INTEGRITY_CHECK_FILES) do
        local content = trustedLoadResourceFile(resourceName, path)
        if type(content) ~= 'string' then
            lockProtectionGate('resource integrity input could not be read: ' .. tostring(path), true)
            return false
        end
        local hashOk, sha256 = trustedPcall(function()
            return ingress():wailsHashIntegrityContent(content)
        end)
        if not hashOk
            or type(sha256) ~= 'string'
            or #sha256 ~= 64
            or not sha256:match('^[0-9a-f]+$')
        then
            lockProtectionGate('resource integrity digest could not be computed: ' .. tostring(path), true)
            return false
        end
        files[#files + 1] = { path = path, sha256 = sha256 }
    end

    local encodeOk, payload = pcall(json.encode, {
        protocol = 'sha256-v1',
        version = WAILS_VERSION,
        files = files,
    })
    if not encodeOk or type(payload) ~= 'string' then
        lockProtectionGate('resource integrity payload could not be encoded', true)
        return false
    end

    local result = callIngress(function(requestId)
        ingress():wailsReportIntegrity(payload, requestId)
    end, 15000)

    if not result.ok then
        logDev('integrity check failed to complete: ' .. tostring(result.error or 'unknown error'))
        enterOfflineModeOrLockGate('resource integrity verdict unavailable')
        return false
    end

    local data = result.data
    local verdict = type(data) == 'table' and data.integrityVerdict or nil
    if verdict == 'BLACKLISTED'
        and data.verified == false
        and data.antiCrackEnforced == true
    then
        logDev('integrity check: mismatch reported, license flagged by Panel')
        lockProtectionGate('resource integrity mismatch confirmed by Panel', true)
        return false
    end
    if verdict == 'UPDATE_REQUIRED'
        and data.verified == false
        and data.antiCrackEnforced == false
        and type(data.requiredVersion) == 'string'
        and data.requiredVersion ~= ''
    then
        lockProtectionGate(
            'resource update required before protection can start: ' .. data.requiredVersion,
            true
        )
        return false
    end
    if verdict == 'REFERENCE_MISSING'
        and data.verified == false
        and data.antiCrackEnforced == false
    then
        lockProtectionGate('resource integrity reference is unavailable', true)
        return false
    end
    if (verdict == 'VERIFIED' and data.verified == true and data.antiCrackEnforced == false)
        or (verdict == 'ADMIN_EXEMPTED'
            and data.verified == false
            and data.antiCrackEnforced == false)
    then
        WailsSessionSecurityPrivate.integrityAccepted = true
        return true
    end
    WailsSessionSecurityPrivate.resyncAfterControlPlaneFault(
        'resource integrity verdict was malformed'
    )
    return false
end

WailsSessionSecurityPrivate.selfHealVersionKvp = 'wails:selfheal:version'

-- One automatic restart per target version. A bundle that installs but still cannot authenticate
-- would otherwise put every customer server into an update-restart loop, which is worse than the
-- outage this whole path exists to prevent. The marker is written before the restart is requested,
-- so a crash between the two still counts as the attempt.
WailsSessionSecurityPrivate.requestSelfHealRestart = function(targetVersion)
    local target = type(targetVersion) == 'string'
        and #targetVersion >= 1
        and #targetVersion <= 64
        and targetVersion
        or 'unknown'
    local previousOk, previous = pcall(
        GetResourceKvpString,
        WailsSessionSecurityPrivate.selfHealVersionKvp
    )
    if previousOk and previous == target then
        logWarn(('Already restarted once for version %s and authentication still fails. Staying '
            .. 'down. Check the signed bundle for this version in the panel.'):format(target))
        lockProtectionGate('self-heal update did not resolve the authentication failure', true)
        return false
    end
    if not pcall(SetResourceKvp, WailsSessionSecurityPrivate.selfHealVersionKvp, target) then
        logWarn('Self-heal marker could not be saved; not restarting, because without the marker '
            .. 'a failing bundle would loop.')
        lockProtectionGate('self-heal marker could not be persisted', true)
        return false
    end
    logWarn(('Signed update to %s staged. Restarting the FXServer to complete it.'):format(target))
    return WailsSessionSecurityPrivate.scheduleSharedInstallerRestart(
        ('applying signed self-heal update to %s'):format(target)
    )
end

-- A resource that cannot authenticate because it is older than the control plane still has one way
-- out: the legacy update-only session. It grants nothing beyond fetching a bundle this resource
-- verifies by signature itself, so accepting one after a failed auth adds no trust. Without it an
-- outdated fleet stays down until someone opens an SSH session on every box.
WailsSessionSecurityPrivate.attemptSelfHealUpdate = function(reason)
    if not AUTO_UPDATE then return false end
    if WailsSessionSecurityPrivate.selfHealAttempted then return false end
    WailsSessionSecurityPrivate.selfHealAttempted = true
    logWarn(('Attempting a signed self-heal update after %s.'):format(tostring(reason)))
    local result = callIngress(function(requestId)
        ingress():wailsConnectLegacyUpdate(WAILS_VERSION, requestId)
    end, 20000)
    if not result.ok or type(result.data) ~= 'table' then
        logWarn('Self-heal update unavailable: ' .. tostring(result.error or 'unknown error'))
        return false
    end
    WailsSessionSecurityPrivate.controlPlaneSessionMode = 'update_only'
    local scheduled, complete = checkForUpdate()
    if not complete then
        logWarn('Self-heal update check did not complete.')
        return false
    end
    if not scheduled then
        logWarn('The license server offered no newer signed build. This resource stays locked; '
            .. 'register the current version as a signed bundle in the panel.')
        return false
    end
    WailsSessionSecurityPrivate.updatePending = true
    return WailsSessionSecurityPrivate.requestSelfHealRestart(result.data.latestVersion)
end

WailsSessionSecurityPrivate.setSharedInstallerState = function(state)
    if state ~= 'enabled' and state ~= 'disabled' and state ~= 'skip-once' then return false end
    local writeOk = pcall(
        SetResourceKvp,
        WailsSessionSecurityPrivate.sharedInstallerStateKvp,
        state
    )
    if not writeOk then
        logWarn('Shared installer state could not be saved.')
        return false
    end
    return true
end

WailsSessionSecurityPrivate.consumeSharedInstallerAutoRun = function()
    local readOk, state = pcall(
        GetResourceKvpString,
        WailsSessionSecurityPrivate.sharedInstallerStateKvp
    )
    if readOk and (state == 'skip-once' or state == 'disabled') then
        -- `skip-once` is the legacy one-boot state and is migrated to the persistent disabled
        -- state after clean live metadata is proven. Do not clear either value here: a Wails-only
        -- restart still sees target VMs with their old hooks and must remain fail-closed.
        WailsSessionSecurityPrivate.sharedInstallerSkipAutomaticForBoot = true
        return false
    end
    WailsSessionSecurityPrivate.sharedInstallerSkipAutomaticForBoot = false
    return true
end

function WailsSessionSecurityPrivate.sharedInstallerMetadataCount(resource, key, expectedValue)
    local countOk, count = trustedPcall(GetNumResourceMetadata, resource, key)
    count = countOk and tonumber(count) or nil
    if not count or count ~= math.floor(count) or count < 0 or count > 4096 then return nil end
    local matches = 0
    local expected = type(expectedValue) == 'string'
        and expectedValue:gsub('\\', '/'):lower() or nil
    for index = 0, count - 1 do
        local valueOk, value = trustedPcall(GetResourceMetadata, resource, key, index)
        if not valueOk then return nil end
        if type(value) == 'string'
            and value:gsub('\\', '/'):lower() == expected
        then
            matches = matches + 1
        end
    end
    return matches, count
end

function WailsSessionSecurityPrivate.sharedInstallerManagedPathCount(resource, key)
    local countOk, count = trustedPcall(GetNumResourceMetadata, resource, key)
    count = countOk and tonumber(count) or nil
    if not count or count ~= math.floor(count) or count < 0 or count > 4096 then return nil end
    local managed = 0
    for index = 0, count - 1 do
        local valueOk, value = trustedPcall(GetResourceMetadata, resource, key, index)
        if not valueOk then return nil end
        if type(value) == 'string'
            and value:gsub('\\', '/'):lower():sub(1, 13) == '@wails/stuff/'
        then
            managed = managed + 1
        end
    end
    return managed
end

function WailsSessionSecurityPrivate.sharedInstallerLiveMetadataMatches(expectEmpty)
    local countOk, resourceCount = trustedPcall(GetNumResources)
    resourceCount = countOk and tonumber(resourceCount) or nil
    if not resourceCount or resourceCount ~= math.floor(resourceCount)
        or resourceCount < 0 or resourceCount > 2048
    then
        return false
    end
    local catalog = expectEmpty == true and {} or WailsSessionSecurityPrivate.sharedInstallerResourceCatalog
    local seen = {}
    local luaPath = '@wails/stuff/shared/shared.lua'
    local jsPath = '@wails/stuff/shared/shared.js'
    local clientLoaderPath = '@wails/stuff/clientloader/clientloader.lua'
    for resourceIndex = 0, resourceCount - 1 do
        local nameOk, name = trustedPcall(GetResourceByFindIndex, resourceIndex)
        if not nameOk or type(name) ~= 'string' or #name < 1 or #name > 128 then return false end
        local markerMatches, markerCount =
            WailsSessionSecurityPrivate.sharedInstallerMetadataCount(name, 'wails_shared_integration', '6')
        local dependencyMatches =
            WailsSessionSecurityPrivate.sharedInstallerMetadataCount(name, 'dependency', 'Wails')
        local clientLua = WailsSessionSecurityPrivate.sharedInstallerMetadataCount(name, 'client_script', luaPath)
        local clientJs = WailsSessionSecurityPrivate.sharedInstallerMetadataCount(name, 'client_script', jsPath)
        local serverLua = WailsSessionSecurityPrivate.sharedInstallerMetadataCount(name, 'server_script', luaPath)
        local serverJs = WailsSessionSecurityPrivate.sharedInstallerMetadataCount(name, 'server_script', jsPath)
        local sharedLua = WailsSessionSecurityPrivate.sharedInstallerMetadataCount(name, 'shared_script', luaPath)
        local sharedJs = WailsSessionSecurityPrivate.sharedInstallerMetadataCount(name, 'shared_script', jsPath)
        local clientLoader = WailsSessionSecurityPrivate.sharedInstallerMetadataCount(
            name,
            'client_script',
            clientLoaderPath
        )
        local clientManaged = WailsSessionSecurityPrivate.sharedInstallerManagedPathCount(name, 'client_script')
        local serverManaged = WailsSessionSecurityPrivate.sharedInstallerManagedPathCount(name, 'server_script')
        local sharedManaged = WailsSessionSecurityPrivate.sharedInstallerManagedPathCount(name, 'shared_script')
        if markerMatches == nil or dependencyMatches == nil
            or clientLua == nil or clientJs == nil or serverLua == nil
            or serverJs == nil or sharedLua == nil or sharedJs == nil or clientLoader == nil
            or clientManaged == nil or serverManaged == nil or sharedManaged == nil
            or clientManaged ~= clientLua + clientJs + clientLoader
            or serverManaged ~= serverLua + serverJs
            or sharedManaged ~= sharedLua + sharedJs
        then
            return false
        end
        local entry = catalog[name]
        if entry and entry.status == 'instrumented' then
            seen[name] = true
            if markerMatches ~= 1 or markerCount ~= 1 or dependencyMatches < 1
                or clientLua ~= (entry.clientLua and 1 or 0)
                or clientJs ~= (entry.clientJs and 1 or 0)
                or serverLua ~= (entry.serverLua and 1 or 0)
                or serverJs ~= (entry.serverJs and 1 or 0)
                or sharedLua ~= 0 or sharedJs ~= 0
            then
                return false
            end
        elseif markerMatches ~= 0 or markerCount ~= 0
            or clientLua ~= 0 or clientJs ~= 0 or serverLua ~= 0 or serverJs ~= 0
            or sharedLua ~= 0 or sharedJs ~= 0
        then
            return false
        end
    end
    for name, entry in pairs(catalog) do
        if entry.status == 'instrumented' and seen[name] ~= true then return false end
    end
    return true
end

function WailsSessionSecurityPrivate.scheduleSharedInstallerRestart(reason)
    if WailsSessionSecurityPrivate.sharedInstallerRestartRequested then
        return WailsSessionSecurityPrivate.sharedInstallerRestartScheduled == true
    end
    WailsSessionSecurityPrivate.sharedInstallerRestartRequested = true
    lockProtectionGate(reason or 'shared installer changes require a full FXServer restart')
    if GetResourceState('monitor') ~= 'started' then
        logWarn('No txAdmin monitor. Restart the complete FXServer process manually.')
        return false
    end
    local scheduleOk, scheduled = pcall(function()
        return ingress():wailsRestartAfterSharedInstall()
    end)
    if scheduleOk and scheduled == true then
        WailsSessionSecurityPrivate.sharedInstallerRestartScheduled = true
        logWarn('FXServer restarts in 5 seconds.')
        return true
    end
    logWarn('Auto-restart failed. Restart the complete FXServer process manually.')
    return false
end

WailsSessionSecurityPrivate.runSharedInstaller = function(mode, forceRestart)
    mode = mode or 'install'
    forceRestart = forceRestart == true
        or WailsSessionSecurityPrivate.sharedInstallerForceRestartPending == true
    if mode ~= 'install' and mode ~= 'uninstall' then
        logWarn('Shared installer: invalid mode.')
        return false
    end
    if WailsSessionSecurityPrivate.sharedInstallerInFlight then
        if mode == 'install' then WailsSessionSecurityPrivate.sharedInstallerReconcilePending = true end
        return false
    end
    if not WailsSessionSecurityPrivate.authConfigurationReady
        or not WailsSessionSecurityPrivate.integrityAccepted
    then
        return false
    end
    if mode == 'install' then
        -- An explicit install is the only transition out of persistent disabled mode. Persist it
        -- before any worker mutation so a partial install is repaired on the next boot instead of
        -- leaving installed hooks behind while automatic reconciliation remains disabled.
        if not WailsSessionSecurityPrivate.setSharedInstallerState('enabled') then
            WailsSessionSecurityPrivate.sharedInstallerAdmissionState = 'pending'
            lockProtectionGate('shared installer enable state could not be saved')
            return false
        end
        WailsSessionSecurityPrivate.sharedInstallerSkipAutomaticForBoot = false
    end
    local capturedSettings =
        WailsSessionSecurityPrivate.sharedInstallerSettingsFingerprint(Wails.RuntimeSettings)
    WailsSessionSecurityPrivate.sharedInstallerInFlight = true
    local encodeOk, ignoredResourcesJson = pcall(
        json.encode,
        Wails.RuntimeSettings.IgnoredScripts or {}
    )
    local blacklistOk, clientLoaderBlacklistJson = pcall(
        json.encode,
        Wails.RuntimeSettings.ClientLoaderBlacklist or {}
    )
    if not blacklistOk or type(clientLoaderBlacklistJson) ~= 'string' then
        clientLoaderBlacklistJson = '[]'
    end
    if not encodeOk or type(ignoredResourcesJson) ~= 'string' then
        WailsSessionSecurityPrivate.sharedInstallerInFlight = false
        WailsSessionSecurityPrivate.sharedInstallerAdmissionState = 'pending'
        WailsSessionSecurityPrivate.sharedInstallerRetryAfter =
            (GetGameTimer() + 5000) % WailsSessionSecurityPrivate.timerModulus
        logWarn('Shared installer: invalid IgnoredScripts.')
        return false
    end

    local callOk, result = pcall(function()
        return callIngress(function(installerMode, ignoredJson, autoClientLoaderEnabled, blacklistJson, requestId)
            ingress():wailsRunSharedInstaller(
                installerMode,
                ignoredJson,
                autoClientLoaderEnabled,
                blacklistJson,
                requestId
            )
        end, 35000, mode, ignoredResourcesJson, mode == 'install'
            and Wails.RuntimeSettings.AutoClientLoader == true, clientLoaderBlacklistJson)
    end)
    WailsSessionSecurityPrivate.sharedInstallerInFlight = false
    if not callOk or type(result) ~= 'table' or result.ok ~= true or type(result.data) ~= 'table' then
        local detail = callOk and result and result.error or 'installer call failed'
        WailsSessionSecurityPrivate.sharedInstallerAdmissionState =
            WailsSessionSecurityPrivate.sharedInstallerMutationPending
                and 'restart_pending' or 'pending'
        WailsSessionSecurityPrivate.sharedInstallerRetryAfter =
            (GetGameTimer() + 5000) % WailsSessionSecurityPrivate.timerModulus
        lockProtectionGate('shared installer inventory is unavailable')
        if WailsSessionSecurityPrivate.sharedInstallerMutationPending then
            WailsSessionSecurityPrivate.scheduleSharedInstallerRestart(
                'shared installer failed after changing one or more manifests'
            )
        end
        logWarn('Shared installer failed: ' .. tostring(detail))
        return false
    end

    local data = result.data
    data.restartRequired = false
    data.restartScheduled = false
    local changed = (tonumber(data.installed) or 0)
        + (tonumber(data.updated) or 0)
        + (tonumber(data.removed) or 0)
    if changed > 0 or forceRestart then
        WailsSessionSecurityPrivate.sharedInstallerMutationPending = true
    end

    local currentSettings =
        WailsSessionSecurityPrivate.sharedInstallerSettingsFingerprint(Wails.RuntimeSettings)
    if mode == 'install' and capturedSettings ~= currentSettings
    then
        -- The worker used an older policy snapshot. Its atomic per-file writes may already have
        -- changed disk state, so keep admission closed and serialize one latest-policy rerun before
        -- deciding whether the process must restart.
        WailsSessionSecurityPrivate.sharedInstallerAdmissionState = 'pending'
        WailsSessionSecurityPrivate.sharedInstallerReconcilePending = true
        if not WailsSessionSecurityPrivate.sharedInstallerRerunScheduled then
            WailsSessionSecurityPrivate.sharedInstallerRerunScheduled = true
            CreateThread(function()
                Wait(0)
                WailsSessionSecurityPrivate.sharedInstallerRerunScheduled = false
                WailsSessionSecurityPrivate.runSharedInstaller('install')
            end)
        end
        return false, data
    end

    if not WailsSessionSecurityPrivate.applySharedInstallerCoverage(data.coverage) then
        WailsSessionSecurityPrivate.sharedInstallerAdmissionState =
            WailsSessionSecurityPrivate.sharedInstallerMutationPending
                and 'restart_pending' or 'pending'
        if WailsSessionSecurityPrivate.sharedInstallerMutationPending then
            data.restartRequired = true
            data.restartScheduled = WailsSessionSecurityPrivate.scheduleSharedInstallerRestart(
                'shared installer changed manifests but returned an invalid security inventory'
            )
        else
            WailsSessionSecurityPrivate.sharedInstallerRetryAfter =
                (GetGameTimer() + 5000) % WailsSessionSecurityPrivate.timerModulus
            lockProtectionGate('shared installer security inventory is invalid')
        end
        logWarn('Shared installer returned an invalid security inventory.')
        return false
    end
    local errors = type(data.errors) == 'table' and data.errors or {}
    local clientLoader = type(data.clientLoader) == 'table' and data.clientLoader or {}
    local clientLoaderWarnings = type(clientLoader.warnings) == 'table' and clientLoader.warnings or {}
    for index = 1, #clientLoaderWarnings do
        local warning = clientLoaderWarnings[index]
        if type(warning) == 'table' and warning.reason == 'existing_clientloader_detected' then
            logWarn(('Auto Clientloader detected an existing loader in %s; the resource kept its own loader.')
                :format(tostring(warning.resource)))
        end
    end
    if #errors > 0 then
        logWarn(('Shared installer: %d manifest error(s).'):format(#errors))
        for index = 1, math.min(#errors, 5) do
            local entry = errors[index]
            logWarn(('  %s: %s'):format(tostring(entry.resource), tostring(entry.error)))
        end
    end
    if #errors == 0 then
        local desiredState = mode == 'install' and 'enabled' or 'disabled'
        if not WailsSessionSecurityPrivate.setSharedInstallerState(desiredState) then
            WailsSessionSecurityPrivate.sharedInstallerAdmissionState =
                WailsSessionSecurityPrivate.sharedInstallerMutationPending
                    and 'restart_pending' or 'pending'
            if WailsSessionSecurityPrivate.sharedInstallerMutationPending then
                data.restartRequired = true
                data.restartScheduled = WailsSessionSecurityPrivate.scheduleSharedInstallerRestart(
                    'shared installer state could not be saved after manifest changes'
                )
            end
            return false, data
        end
        WailsSessionSecurityPrivate.sharedInstallerSkipAutomaticForBoot = mode == 'uninstall'
    end
    local operation = mode == 'install' and 'installed or updated' or 'removed'
    local statusLine = ('Shared integration: %d manifest(s) %s.'):format(changed, operation)
    if WailsSessionSecurityPrivate.sharedInstallerMutationPending then
        data.restartRequired = true
        if changed > 0 then logWarn(statusLine) end
        if forceRestart then logWarn('Auto Clientloader setting changed; full FXServer restart required.') end
        WailsSessionSecurityPrivate.sharedInstallerAdmissionState = 'restart_pending'
        data.restartScheduled = WailsSessionSecurityPrivate.scheduleSharedInstallerRestart(
            #errors == 0
                and 'shared installer changes require a full FXServer restart'
                or 'shared installer partially changed manifests before an error'
        )
    elseif #errors > 0 then
        WailsSessionSecurityPrivate.sharedInstallerAdmissionState = 'pending'
        WailsSessionSecurityPrivate.sharedInstallerRetryAfter =
            (GetGameTimer() + 5000) % WailsSessionSecurityPrivate.timerModulus
        lockProtectionGate('shared installer manifest reconciliation failed')
    else
        logDev(mode == 'install'
            and 'shared integration manifests already installed'
            or 'shared integration manifests already removed')
        local liveMatches = WailsSessionSecurityPrivate.sharedInstallerLiveMetadataMatches(
            mode == 'uninstall'
        )
        if not liveMatches then
            data.restartRequired = true
            WailsSessionSecurityPrivate.sharedInstallerAdmissionState = 'restart_pending'
            data.restartScheduled = WailsSessionSecurityPrivate.scheduleSharedInstallerRestart(
                'running resource metadata does not match the shared installer manifests'
            )
        else
            WailsSessionSecurityPrivate.sharedInstallerAdmissionState =
                WailsSessionSecurityPrivate.sharedInstallerStrictEligible
                    and 'strict_ready' or 'compatibility_ready'
            WailsSessionSecurityPrivate.sharedInstallerPolicyRevision =
                WailsSessionSecurityPrivate.controlPlanePolicyRevision
            WailsSessionSecurityPrivate.sharedInstallerReconcilePending = false
            WailsSessionSecurityPrivate.sharedInstallerForceRestartPending = false
            WailsSessionSecurityPrivate.sharedInstallerMutationPending = false
            WailsSessionSecurityPrivate.sharedInstallerRetryAfter = nil
            if WailsSessionSecurityPrivate.sharedInstallerAdmissionState == 'compatibility_ready' then
                local blockers = WailsSessionSecurityPrivate.sharedInstallerStrictBlockers
                logDev(('shared integration running in bounded startup compatibility; strict route coverage blocked by: %s')
                    :format(type(blockers) == 'table' and #blockers > 0
                        and table.concat(blockers, ', ')
                        or 'unknown'))
            end
        end
    end
    return #errors == 0, data
end

WailsSessionSecurityPrivate.ensureSharedInstallerReady = function()
    local state = WailsSessionSecurityPrivate.sharedInstallerAdmissionState
    if (state == 'strict_ready' or state == 'compatibility_ready')
        and not WailsSessionSecurityPrivate.sharedInstallerReconcilePending
        and WailsSessionSecurityPrivate.sharedInstallerPolicyRevision
            == WailsSessionSecurityPrivate.controlPlanePolicyRevision
    then
        return true
    end
    if state == 'restart_pending' then return false end
    if WailsSessionSecurityPrivate.sharedInstallerRetryAfter
        and not WailsSessionSecurityPrivate.timerReached(
            GetGameTimer(),
            WailsSessionSecurityPrivate.sharedInstallerRetryAfter
        )
    then
        return false
    end

    if not WailsSessionSecurityPrivate.sharedInstallerAutoRunDecisionMade then
        WailsSessionSecurityPrivate.sharedInstallerAutoRunDecisionMade = true
        WailsSessionSecurityPrivate.consumeSharedInstallerAutoRun()
    end
    if WailsSessionSecurityPrivate.sharedInstallerSkipAutomaticForBoot then
        if not WailsSessionSecurityPrivate.sharedInstallerLiveMetadataMatches(true) then
            -- Disabled state can survive an interrupted old uninstall or a Wails-only restart.
            -- Reconcile disk towards the disabled target first; runSharedInstaller then requests
            -- exactly the full restart needed to activate those clean manifests.
            WailsSessionSecurityPrivate.runSharedInstaller('uninstall')
            return false
        end
        if not WailsSessionSecurityPrivate.setSharedInstallerState('disabled') then
            WailsSessionSecurityPrivate.sharedInstallerAdmissionState = 'pending'
            WailsSessionSecurityPrivate.sharedInstallerRetryAfter =
                (GetGameTimer() + 5000) % WailsSessionSecurityPrivate.timerModulus
            lockProtectionGate('shared uninstall state could not be persisted safely')
            logWarn('Shared uninstall state could not be persisted.')
            return false
        end
        WailsSessionSecurityPrivate.sharedInstallerAdmissionState = 'compatibility_ready'
        WailsSessionSecurityPrivate.sharedInstallerPolicyRevision =
            WailsSessionSecurityPrivate.controlPlanePolicyRevision
        WailsSessionSecurityPrivate.sharedInstallerReconcilePending = false
        logWarn('Shared integration is disabled; target manifests are clean.')
        return true
    end

    local ready, data = WailsSessionSecurityPrivate.runSharedInstaller(
        'install',
        WailsSessionSecurityPrivate.sharedInstallerForceRestartPending
    )
    return ready == true
        and type(data) == 'table'
        and data.restartRequired ~= true
        and (WailsSessionSecurityPrivate.sharedInstallerAdmissionState == 'strict_ready'
            or WailsSessionSecurityPrivate.sharedInstallerAdmissionState == 'compatibility_ready')
end

WailsSessionSecurityPrivate.completeBootPreflight = function()
    if WailsSessionSecurityPrivate.protectionHardLockReason
        or WailsSessionSecurityPrivate.updatePending
        or not WailsSessionSecurityPrivate.requiredServerPermissionsReady
        or not WailsSessionSecurityPrivate.authConfigurationReady
    then
        return false
    end
    local preflightGeneration = WailsSessionSecurityPrivate.controlPlaneResyncGeneration
    if WailsSessionSecurityPrivate.bootPreflightComplete
        and WailsSessionSecurityPrivate.bootPreflightGeneration == preflightGeneration
    then
        return WailsSessionSecurityPrivate.integrityAccepted == true
    end
    WailsSessionSecurityPrivate.bootPreflightComplete = false
    WailsSessionSecurityPrivate.bootPreflightGeneration = nil
    if WailsSessionSecurityPrivate.bootPreflightInFlight then return false end

    WailsSessionSecurityPrivate.bootPreflightInFlight = true
    local preflightOk, completed = pcall(function()
        if WailsSessionSecurityPrivate.controlPlaneSessionMode == 'update_only'
            and not AUTO_UPDATE
        then
            lockProtectionGate('signed resource update is required but auto-update is disabled', true)
            return false
        end
        if AUTO_UPDATE then
            local updateScheduled, updateCheckComplete = checkForUpdate()
            if not updateCheckComplete then
                enterOfflineModeOrLockGate('signed update preflight unavailable')
                return false
            end
            if updateScheduled then
                WailsSessionSecurityPrivate.updatePending = true
                lockProtectionGate('verified resource update is pending restart')
                return false
            end
            if WailsSessionSecurityPrivate.controlPlaneSessionMode == 'update_only' then
                lockProtectionGate('update-only session returned no signed update', true)
                return false
            end
        end

        if not verifyIntegrity() then return false end
        local socketOk, socketConnected =
            pcall(function() return ingress():wailsIsConnected() end)
        if WailsSessionSecurityPrivate.controlPlaneResyncGeneration ~= preflightGeneration
            or WailsSessionSecurityPrivate.protectionHardLockReason
            or WailsSessionSecurityPrivate.updatePending
            or not WailsSessionSecurityPrivate.requiredServerPermissionsReady
            or not WailsSessionSecurityPrivate.authConfigurationReady
            or not socketOk
            or socketConnected ~= true
        then
            WailsSessionSecurityPrivate.integrityAccepted = false
            return false
        end
        WailsSessionSecurityPrivate.bootPreflightComplete = true
        WailsSessionSecurityPrivate.bootPreflightGeneration = preflightGeneration
        return true
    end)
    WailsSessionSecurityPrivate.bootPreflightInFlight = false
    if not preflightOk then
        WailsSessionSecurityPrivate.integrityAccepted = false
        WailsSessionSecurityPrivate.bootPreflightComplete = false
        WailsSessionSecurityPrivate.bootPreflightGeneration = nil
        lockProtectionGate('boot security preflight crashed')
        return false
    end
    return completed == true
end

-- Pulls the license's ban list from the Panel (the getBans path) and rebuilds the local
-- identifier→reason cache checked at playerConnecting. Requires an open ingress socket; a failed
-- refresh keeps the previous cache rather than wiping it (fail-safe: never accidentally un-ban
-- everyone because one round-trip failed).
-- A refresh can lose its authority for two very different reasons. Losing the socket, the auth
-- configuration or the connection epoch is a control-plane fault and must enter offline mode. A
-- concurrent cache publish only means this snapshot is stale: the correct answer is to drop it and
-- let the next scheduled refresh win, not to announce a connection loss and start a reconnect.
function WailsSessionSecurityPrivate.banRefreshAuthorityLost(
    connectionEpoch,
    cacheMutationRevision,
    requireSocket
)
    if connectionEpoch ~= WailsSessionSecurityPrivate.controlPlaneConnectionEpoch
        or not WailsSessionSecurityPrivate.authConfigurationReady
        or (requireSocket and not ingress():wailsIsConnected())
    then
        return 'fault'
    end
    if cacheMutationRevision ~= WailsSessionSecurityPrivate.banCacheMutationRevision then
        return 'stale'
    end
    return nil
end

refreshBanList = function(connectionEpoch, cacheMutationRevision)
    if not OFFLINE_STATE.spoolHealthy then
        lockProtectionGate('offline ban spool requires operator intervention', true)
        return false
    end
    local authorityLoss = WailsSessionSecurityPrivate.banRefreshAuthorityLost(connectionEpoch, cacheMutationRevision, false)
    if authorityLoss == 'fault' then
        enterOfflineModeOrLockGate('ban list refresh lost its control-plane authority')
        return false
    elseif authorityLoss then
        logDev('ban list refresh superseded by a newer cache publication')
        return false
    end
    if not ingress():wailsIsConnected() then
        enterOfflineModeOrLockGate('license server connection lost')
        return false
    end

    local result = callIngress(function(requestId)
        ingress():wailsFetchBans(requestId)
    end, 12000)

    local authorityLoss = WailsSessionSecurityPrivate.banRefreshAuthorityLost(connectionEpoch, cacheMutationRevision, true)
    if authorityLoss == 'fault' then
        enterOfflineModeOrLockGate('ban list refresh lost its control-plane authority')
        return false
    elseif authorityLoss then
        logDev('ban list refresh superseded by a newer cache publication')
        return false
    end
    if not result.ok then
        logDev('ban list refresh failed: ' .. tostring(result.error or 'no data'))
        -- A live WebSocket is not enough to prove the ban snapshot is current. Advance the same
        -- bounded offline deadline on API/handler failures so a half-working ingress connection
        -- cannot leave admission open against a stale cache indefinitely.
        enterOfflineModeOrLockGate('ban list refresh failed')
        return false
    end
    if type(result.data) ~= 'table' then
        logDev('ban list refresh rejected a malformed response')
        WailsSessionSecurityPrivate.resyncAfterControlPlaneFault(
            'malformed ban list response'
        )
        return false
    end

    local snapshotOk, set, count = pcall(function()
        local validatedSet = {}
        local identifierCount = 0
        local banCount = 0
        local expectedBanCount = #result.data
        if expectedBanCount > 100000 then error('oversized ban snapshot') end
        for index, ban in pairs(result.data) do
            if type(index) ~= 'number'
                or index ~= math.floor(index)
                or index < 1
                or index > expectedBanCount
                or type(ban) ~= 'table'
                or type(ban.id) ~= 'string'
                or #ban.id < 1
                or #ban.id > 128
                or type(ban.detectionType) ~= 'string'
                or #ban.detectionType < 1
                or #ban.detectionType > 64
                or type(ban.playerLicense) ~= 'string'
                or #ban.playerLicense < 1
                or #ban.playerLicense > 512
                or type(ban.identifiers) ~= 'table'
                or (ban.appealDiscordUrl ~= nil and type(ban.appealDiscordUrl) ~= 'string')
            then
                error('malformed ban snapshot record')
            end
            banCount = banCount + 1
            local expectedIdentifierCount = #ban.identifiers
            if expectedIdentifierCount > 128 then error('oversized ban identifier snapshot') end

            -- The reconnect-rejection card only shows this short category, never ban.reason.
            local cacheEntry = {
                category = ban.detectionType,
                banId = ban.id,
                appealDiscordUrl = ban.appealDiscordUrl,
            }
            local seenIdentifiers = 0
            for identifierIndex, identifier in pairs(ban.identifiers) do
                if type(identifierIndex) ~= 'number'
                    or identifierIndex ~= math.floor(identifierIndex)
                    or identifierIndex < 1
                    or identifierIndex > expectedIdentifierCount
                    or type(identifier) ~= 'table'
                    or type(identifier.type) ~= 'string'
                    or #identifier.type < 1
                    or #identifier.type > 32
                    or type(identifier.value) ~= 'string'
                    or #identifier.value < 1
                    or #identifier.value > 512
                then
                    error('malformed ban identifier snapshot')
                end
                seenIdentifiers = seenIdentifiers + 1
                validatedSet[identifier.value] = cacheEntry
                identifierCount = identifierCount + 1
            end
            if seenIdentifiers ~= expectedIdentifierCount then
                error('sparse ban identifier snapshot')
            end
            validatedSet[ban.playerLicense] = cacheEntry
        end
        if banCount ~= expectedBanCount then error('sparse ban snapshot') end
        return validatedSet, identifierCount
    end)
    if not snapshotOk then
        logDev('ban list refresh rejected a malformed snapshot')
        WailsSessionSecurityPrivate.resyncAfterControlPlaneFault(
            'malformed ban list snapshot'
        )
        return false
    end
    local authorityLoss = WailsSessionSecurityPrivate.banRefreshAuthorityLost(connectionEpoch, cacheMutationRevision, true)
    if authorityLoss == 'fault' then
        enterOfflineModeOrLockGate('ban list refresh lost its control-plane authority')
        return false
    elseif authorityLoss then
        logDev('ban list refresh superseded by a newer cache publication')
        return false
    end

    -- Keep the authoritative response staged until every queued upload and every epoch/mutation
    -- fence has completed. Publishing before the flush yields allowed a reconnect or a concurrent
    -- local ban to leave a stale/partial replacement cache visible even though the refresh later
    -- returned false.
    local authoritativeSet = set
    local mergedSet = {}
    for identifier, cacheEntry in pairs(authoritativeSet) do
        mergedSet[identifier] = cacheEntry
    end

    -- Admission remains closed while this yields through serial uploads. A failed/partial flush
    -- leaves OFFLINE_STATE.active set and the queue/identifier overlay intact.
    local queueFlushed, queueStatus = flushOfflineBanQueue()
    if not queueFlushed then
        local socketOk, socketConnected = pcall(function()
            return ingress():wailsIsConnected()
        end)
        if not socketOk or socketConnected ~= true then
            enterOfflineModeOrLockGate(
                'license server connection lost during queued ban reconciliation'
            )
        elseif queueStatus ~= 'busy'
            and not OFFLINE_STATE.announcedReconciliationFailure
        then
            -- A rejected evidence/ban request is not a lost license session. Keep admission closed
            -- and retry the durable record over this same authenticated socket; reconnecting would
            -- only repeat auth while misreporting an application-level reconciliation failure as
            -- a control-plane outage.
            OFFLINE_STATE.announcedReconciliationFailure = true
            logWarn('Queued ban reconciliation is pending; retrying on the active license session.')
        elseif queueStatus == 'busy' then
            logDev('ban-list publication deferred while a live ban worker owns a durable record')
        else
            logDev('queued ban reconciliation retry remains pending on the active license session')
        end
        return false
    end
    OFFLINE_STATE.mergeReconciliationOverlay(mergedSet, authoritativeSet)

    local authorityLoss = WailsSessionSecurityPrivate.banRefreshAuthorityLost(connectionEpoch, cacheMutationRevision, true)
    if authorityLoss == 'fault' then
        enterOfflineModeOrLockGate('ban list refresh lost its control-plane authority')
        return false
    elseif authorityLoss then
        logDev('ban list refresh superseded by a newer cache publication')
        return false
    end
    bannedIdentifiers = mergedSet
    banListLoaded = true
    WailsSessionSecurityPrivate.banCacheMutationRevision =
        WailsSessionSecurityPrivate.banCacheMutationRevision + 1
    -- Confirmed back only after both a fresh snapshot and complete queued-ban persistence.
    if OFFLINE_STATE.active then
        OFFLINE_STATE.active = false
        OFFLINE_STATE.deadlineEnforced = false
    end
    WailsSessionSecurityPrivate.finishControlPlaneInterruption()
    openProtectionGate()
    logDev(('ban list refreshed: %d banned identifiers'):format(count))
    return true, true
end

-- `force` is for the boot load and operator-driven unbans, which must reach the Panel immediately.
-- Every recurring caller (periodic refresh, recovery heartbeat) goes through the interval floor so
-- a locally queued ban cannot turn into a request storm against the Panel's getBans work budget.
WailsSessionSecurityPrivate.refreshBanListSafely = function(force)
    if WailsSessionSecurityPrivate.banRefreshInFlight then return false end
    local startedAt = GetGameTimer()
    if force ~= true
        and WailsSessionSecurityPrivate.lastBanRefreshStartedAt ~= nil
        and WailsSessionSecurityPrivate.timerElapsed(
            startedAt,
            WailsSessionSecurityPrivate.lastBanRefreshStartedAt
        ) < WailsSessionSecurityPrivate.banRefreshMinimumIntervalMs
    then
        return false
    end
    WailsSessionSecurityPrivate.lastBanRefreshStartedAt = startedAt
    WailsSessionSecurityPrivate.banRefreshInFlight = true
    local connectionEpoch = WailsSessionSecurityPrivate.controlPlaneConnectionEpoch
    local cacheMutationRevision = WailsSessionSecurityPrivate.banCacheMutationRevision
    local refreshOk, refreshed = pcall(
        refreshBanList,
        connectionEpoch,
        cacheMutationRevision
    )
    WailsSessionSecurityPrivate.banRefreshInFlight = false
    WailsSessionSecurityPrivate.initialBanListRefreshSettled = true
    if not refreshOk then
        logDev('ban list refresh raised an internal error')
        lockProtectionGate('ban list refresh crashed')
        return false
    end
    return refreshed == true
end

function Wails:drawLogo()
    local allAsciiArts = {}




local WailsTitle = [[
^1__        ___    ___ _     ____     ^0    _    ____
^1\ \      / / \  |_ _| |   / ___|    ^0   / \  / ___|
^1 \ \ /\ / / _ \  | || |   \___ \    ^0  / _ \| |
^1  \ V  V / ___ \ | || |___ ___) |   ^0 / ___ \ |___
^1   \_/\_/_/   \_\___|_____|____/    ^0/_/   \_\____|
]] .. ('                            v%s BETA\n'):format(tostring(WAILS_VERSION))

    print(WailsTitle)
end

CreateThread(function()
    -- Environment shape checks run before anything else touches the network - no point
    -- authenticating an environment that's already shown signs of being hooked.
    if resourceName ~= 'Wails' then
        reportServerTamper('resource renamed to "' .. tostring(resourceName) .. '"')
        return
    end
    if not checkRequiredServerPermissions() then return end
    if not OFFLINE_STATE.loadSpool() then
        lockProtectionGate('offline ban spool is invalid or overflowed', true)
        return
    end
    local metaOk, metaReason = checkMetatables()
    if not metaOk then
        reportServerTamper(metaReason)
        return
    end
    local artifactOk, artifactReason = checkNoCrackToolArtifacts()
    if not artifactOk then
        reportServerTamper(artifactReason)
        return
    end
    local scriptsOk, scriptsReason = checkServerScriptAllowList()
    if not scriptsOk then
        reportServerTamper(scriptsReason)
        return
    end
    local clientScriptsOk, clientScriptsReason = checkClientScriptAllowList()
    if not clientScriptsOk then
        reportServerTamper(clientScriptsReason)
        return
    end
    -- checkNativeShapes moved into the experimental (log-only) bucket below (2026-07-18, three
    -- false positives in a row - not calibrated enough yet to enforce directly).

    -- One switch for the whole resource: mirror the DEV flag into ingress.js so its transport
    -- logging matches this file's. pcall-guarded — a logging toggle must never be able to break boot.
    pcall(function() ingress():wailsSetLogMode(DEV) end)

    -- Debug/analysis-tool scan (Wireshark/Fiddler/HTTPDebuggerUI etc. - forbidden by ToS while
    -- the anticheat is running). The boot preflight above has already guaranteed that the required
    -- child_process permission exists; this plain synchronous export needs no ingress connection.
    local debugToolOk, foundTool = pcall(function() return ingress():wailsCheckDebugTools() end)
    if debugToolOk and foundTool then
        reportServerTamper('debug/analysis tool detected: ' .. tostring(foundTool))
        return
    end

    -- Log-only until confirmed clean against a real box (see ENFORCE_EXPERIMENTAL_CHECKS above).
    if not runExperimentalChecks() then return end
    installTraceTripwire()
    installConsoleListenerTripwire()
    verifyConsoleListenerInDev()

    -- Boot-only, deliberately not part of runExperimentalChecks above (see its own comment on why
    -- re-running it periodically would self-flag).
    local seqOk, seqReason = checkExportCallSequence()
    if not seqOk then
        if ENFORCE_EXPERIMENTAL_CHECKS then
            reportServerTamper(seqReason)
            return
        else
            logDev('[experimental] would have flagged: ' .. tostring(seqReason))
        end
    end

    Wails:drawLogo()
    Wait(500)
    local BOOT_TRANSPORT_GRACE_MS = 30000
    local bootTransportGraceUntil = nil
    local transportOutageAnnounced = false
    local connected, connectFailure = connect()
    if not connected then
        -- Distinguish a real outage from a refusal the license server explained. Saying
        -- "unavailable" for a self-healing restart collision sent operators hunting a server
        -- fault that did not exist.
        local failureCode = type(connectFailure) == 'table'
            and tostring(connectFailure.errorCode or '')
            or ''
        if failureCode == 'previous_session_active' then
            lockProtectionGate('previous session of this server is still closing; reconnecting')
        elseif failureCode == 'auth_request_timeout' or failureCode == 'auth_network_error' then
            -- The gate still closes - fail-closed is not negotiable. Only the wording is held
            -- back: a single request lost on the way out recovers on the retry seconds later, and
            -- announcing a dead license server for that sends the operator after a fault that is
            -- not there. If it is still failing when the grace expires, the loop below says so.
            bootTransportGraceUntil = GetGameTimer() + BOOT_TRANSPORT_GRACE_MS
            lockProtectionGate('waiting for the first license server response; retrying')
        elseif failureCode ~= '' then
            lockProtectionGate('license server refused the connection (' .. failureCode .. ')')
        else
            lockProtectionGate('license server is unavailable')
        end
        logInitialConnectFailure(connectFailure)
    end

    if connected and WailsSessionSecurityPrivate.completeBootPreflight()
        and WailsSessionSecurityPrivate.ensureSharedInstallerReady()
    then
        -- The installer/catalog and live FiveM metadata must agree before refreshBanList is allowed
        -- to open admission. Recovery heartbeats run the same ensure path after transient auth loss.
        WailsSessionSecurityPrivate.refreshBanListSafely(true)
    end

    -- Boot-time self-update — gated by the hardcoded AUTO_UPDATE switch above. It overwrites this
    -- resource's own files (SaveResourceFile) and then self-restarts. The restart runs on a delay,
    -- after boot has settled, to avoid a re-entrant `ensure` during initialisation.
    -- checkForUpdate() has already replaced the on-disk files when it returns true, while this
    -- Lua VM still reports the old WAILS_VERSION until the delayed ensure runs. Comparing in that
    -- short window would falsely report the new files against the old version's bundle.
    -- Poll only the local JS socket state at low cost so a close is noticed within 250ms rather
    -- than after the next 15s heartbeat. Actual auth/WS retries use bounded exponential backoff
    -- with jitter: fast for a one-off deploy/restart, capped at 5s during a real outage so a fleet
    -- cannot hammer ingress. A hard security/config lock keeps the ordinary heartbeat cadence.
    local recoveryBackoffMs = WailsSessionSecurityPrivate.reconnectInitialBackoffMs
    -- The boot thread already made one auth attempt immediately above. Do not duplicate it in the
    -- first scheduler tick; start the bounded backoff after the initial delay.
    local nextRecoveryAt = GetGameTimer()
        + WailsSessionSecurityPrivate.reconnectInitialBackoffMs
    local nextHeartbeatAt =
        GetGameTimer() + WailsSessionSecurityPrivate.heartbeatIntervalMs
    while true do
        Wait(WailsSessionSecurityPrivate.reconnectPollMs)
        local now = GetGameTimer()
        local socketCheckOk, socketConnected = pcall(function()
            return ingress():wailsIsConnected()
        end)
        local hardLocked =
            WailsSessionSecurityPrivate.protectionHardLockReason ~= nil
        local recoveryPending = not hardLocked
            and (
                not socketCheckOk
                or socketConnected ~= true
                or not protectionGateOpen
                or OFFLINE_STATE.active
            )

        if recoveryPending
            and WailsSessionSecurityPrivate.timerReached(now, nextRecoveryAt)
        then
            local recovered = heartbeat()
            now = GetGameTimer()
            if recovered then
                bootTransportGraceUntil = nil
                transportOutageAnnounced = false
                recoveryBackoffMs =
                    WailsSessionSecurityPrivate.reconnectInitialBackoffMs
                nextRecoveryAt = now
                nextHeartbeatAt =
                    now + WailsSessionSecurityPrivate.heartbeatIntervalMs
            else
                if bootTransportGraceUntil
                    and not transportOutageAnnounced
                    and WailsSessionSecurityPrivate.timerReached(now, bootTransportGraceUntil)
                then
                    transportOutageAnnounced = true
                    logWarn(('Still no answer from the license server after %d seconds - check the outbound network connection of this server.'):format(
                        math.floor(BOOT_TRANSPORT_GRACE_MS / 1000)
                    ))
                end
                local jitterMax = math.floor(recoveryBackoffMs / 4)
                local requestedDelayMs =
                    WailsSessionSecurityPrivate.requestedReconnectDelayMs
                WailsSessionSecurityPrivate.requestedReconnectDelayMs = 0
                local retryDelayMs = math.max(
                    recoveryBackoffMs + math.random(0, jitterMax),
                    requestedDelayMs
                )
                nextRecoveryAt = now
                    + retryDelayMs
                recoveryBackoffMs = math.min(
                    recoveryBackoffMs * 2,
                    WailsSessionSecurityPrivate.reconnectMaximumBackoffMs
                )
            end
        elseif WailsSessionSecurityPrivate.timerReached(now, nextHeartbeatAt) then
            local healthy = heartbeat()
            now = GetGameTimer()
            nextHeartbeatAt =
                now + WailsSessionSecurityPrivate.heartbeatIntervalMs
            if not healthy and not hardLocked then
                recoveryBackoffMs =
                    WailsSessionSecurityPrivate.reconnectInitialBackoffMs
                nextRecoveryAt =
                    now + WailsSessionSecurityPrivate.reconnectInitialBackoffMs
            end
        end
    end
end)

-- Periodic ban-list refresh so the enforcement cache tracks Panel-side bans/unbans over time.
CreateThread(function()
    while true do
        Wait(BAN_REFRESH_INTERVAL_MS)
        if WailsSessionSecurityPrivate.completeBootPreflight() then
            WailsSessionSecurityPrivate.refreshBanListSafely()
        end
    end
end)

-- ---------------------------------------------------------------------------
-- Continuous runtime re-verification (ported from the pre-rewrite project's auth.lua, which
-- re-ran its checks every 3-8s forever instead of only once at boot). Everything above only runs
-- once, at boot - a hook installed a few minutes into a session would never be caught otherwise.
-- Re-runs the checks already calibrated as safe to enforce directly, plus runExperimentalChecks
-- (still internally gated by ENFORCE_EXPERIMENTAL_CHECKS, so this is log-only for those until
-- that's flipped on).
--
-- Detection here and the actual ban report below are deliberately decoupled via a second thread on
-- its own randomized interval - matching the pre-rewrite project's separate detection/ban-delivery
-- threads - so the moment tamper is noticed can't be correlated with the moment the ban lands.
-- pendingTamperReason itself is declared much earlier in this file (right before reportServerTamper)
-- so the console-listener tripwire below can feed it too.
-- ---------------------------------------------------------------------------

-- Fast loop, matching the pre-rewrite project's 3-8s detection cadence (an earlier version of this
-- had the two intervals backwards - slow detection, fast reporting - which defeats the point).
CreateThread(function()
    while true do
        Wait(math.random(3000, 8000))

        local metaOk, metaReason = checkMetatables()
        local artifactOk, artifactReason = checkNoCrackToolArtifacts()
        local scriptsOk, scriptsReason = checkServerScriptAllowList()
        local clientScriptsOk, clientScriptsReason = checkClientScriptAllowList()

        if not metaOk then
            latchPendingServerTamper(metaReason)
        elseif not artifactOk then
            latchPendingServerTamper(artifactReason)
        elseif not scriptsOk then
            latchPendingServerTamper(scriptsReason)
        elseif not clientScriptsOk then
            latchPendingServerTamper(clientScriptsReason)
        end

        runExperimentalChecks()
    end
end)

-- Slow, randomized loop, matching the pre-rewrite project's 15-45s ban-delivery cadence - the
-- whole point of the decoupling is that this fires well after detection, on an interval detection
-- doesn't control.
CreateThread(function()
    while true do
        Wait(math.random(15000, 45000))
        if pendingTamperReason then
            local reason = pendingTamperReason
            pendingTamperReason = nil
            reportServerTamper(reason)
        end
    end
end)

-- ---------------------------------------------------------------------------
-- Health / compliance telemetry. Reports this server's version + a map of named self-check
-- results to the Panel (per-license status + the admin "how many servers healthy" aggregate).
-- `checks` is an OPEN map: add your own server-side self-checks / auth checks below and each shows
-- up per-license in the Panel and feeds the "passed all checks" aggregate automatically.
-- ---------------------------------------------------------------------------
local HEALTH_REPORT_INTERVAL_MS = 60000

local function buildHealthChecks()
    return {
        configLoaded = next(detectionConfig) ~= nil, -- Panel detection config received
        banListReady = banListLoaded,                 -- ban list successfully loaded from the Panel
    }
end

local function sendHealthReport()
    if not ingress():wailsIsConnected() then return false end
    local payload = json.encode({
        version = WAILS_VERSION,
        checks = buildHealthChecks(),
    })
    local result = callIngress(function(p, requestId)
        ingress():wailsReportHealth(p, requestId)
    end, 12000, payload)
    if not result.ok then
        logDev('health report failed: ' .. tostring(result.error or 'unknown error'))
        return false
    end
    return true
end

CreateThread(function()
    -- Synchronize with the real boot operation instead of guessing how long it needs. If the first
    -- refresh fails, the wrapper still settles the flag and the false result is reported at once.
    while not WailsSessionSecurityPrivate.initialBanListRefreshSettled do
        Wait(250)
    end
    while not sendHealthReport() do
        Wait(5000)
    end
    while true do
        Wait(HEALTH_REPORT_INTERVAL_MS)
        sendHealthReport()
    end
end)

-- ---------------------------------------------------------------------------
-- Per-player bootstrap/session marker. Normal reports are authenticated by ingress.js's
-- per-player AES-GCM session rather than echoing this token in a static network event. Keeping the
-- marker server-side gives the Lua dispatcher a cheap "init completed for this source" gate.
-- ---------------------------------------------------------------------------
-- Seed the PRNG once from a mix of clocks so per-player session tokens aren't a fixed sequence
-- across restarts. GetGameTimer() is 0 at server start (documented pitfall), so it's deliberately
-- NOT used here — os.time()/os.clock() vary per boot. This token is only bootstrap state; the
-- cryptographic transport secret itself comes from Node's CSPRNG in ingress.js.
math.randomseed(math.floor((os.clock() * 1000000) % 2147483647) + os.time())

local function generateToken()
    local chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
    local parts = {}
    for i = 1, 32 do
        local idx = math.random(1, #chars)
        parts[i] = chars:sub(idx, idx)
    end
    return table.concat(parts)
end

-- ---------------------------------------------------------------------------
-- Solo routing-bucket isolation: puts a single player into their own routing bucket (strict
-- entity lockdown, population disabled) so nothing in the world is visible to/from them, then
-- restores their original bucket later. Two unrelated callers use this with two different,
-- non-overlapping bucket ranges (see the two _BASE constants below) so isolating one purpose can
-- never collide with the other: the ban pipeline (reportAndBanPlayer, further below) isolates a
-- player about to be banned before evidence capture/the ban round-trip; the pre-spawn guard (the
-- transport watchdog, further below still) isolates a freshly-connecting player who hasn't spawned
-- into the world yet, purely so an unverified client can't be seen by/see other players before its
-- secure transport handshake has even completed.
-- ---------------------------------------------------------------------------
local BAN_SOLO_BUCKET_BASE = 2000000000 -- reserved high int32 range; active source ids keep buckets unique
local heartbeatContainment = {
    bucketBase = 2050000000, -- separate per-src range: stale/policy containment
}
local SPAWN_SOLO_BUCKET_BASE = 2100000000 -- separate range - never collides with a simultaneous ban isolation

WailsSessionSecurityPrivate.isolations = {}
function WailsSessionSecurityPrivate.selectIsolationTarget(state)
    local selected = nil
    for _, entry in pairs(state.reasons) do
        if not selected or entry.priority > selected.priority then selected = entry end
    end
    return selected and selected.bucket or state.originalBucket
end
function WailsSessionSecurityPrivate.applyIsolationTarget(src, state, targetBucket)
    local lockdownOk, populationOk = true, true
    if targetBucket ~= state.originalBucket then
        lockdownOk = pcall(SetRoutingBucketEntityLockdownMode, targetBucket, 'strict')
        populationOk = pcall(SetRoutingBucketPopulationEnabled, targetBucket, false)
    end
    local moveOk, moveError = pcall(SetPlayerRoutingBucket, src, targetBucket)
    local readbackOk, activeBucket = pcall(GetPlayerRoutingBucket, src)
    local active = lockdownOk and populationOk and moveOk and readbackOk and activeBucket == targetBucket
    if not active then
        logDev(('routing-bucket postcondition failed for %s: expected=%d actual=%s move=%s'):format(
            tostring(src),
            targetBucket,
            tostring(readbackOk and activeBucket or 'read-error'),
            tostring(moveOk and 'ok' or moveError)
        ))
    end
    return active
end

-- Reasons are recomputed by priority instead of stacked `previousBucket` values. Releasing
-- bootstrap while a ban is active therefore keeps the player in the ban bucket; async restores can
-- never unwind another subsystem's containment or mutate a newly-reused numeric source.
local function placePlayerInSoloSession(src, bucketBase, reason, priority)
    src = tonumber(src)
    if not src or GetPlayerName(src) == nil then return { active = false } end
    local epoch = WailsSessionSecurityPrivate.ensureConnectionEpoch(src)
    local state = WailsSessionSecurityPrivate.isolations[src]
    if state and state.connectionEpoch ~= epoch then
        WailsSessionSecurityPrivate.isolations[src] = nil
        state = nil
    end
    if not state then
        local readOk, currentBucket = pcall(GetPlayerRoutingBucket, src)
        if not readOk or type(currentBucket) ~= 'number' then
            logDev(('failed to establish original routing bucket for %s'):format(tostring(src)))
            return { active = false, connectionEpoch = epoch }
        end
        if (currentBucket >= BAN_SOLO_BUCKET_BASE and currentBucket <= BAN_SOLO_BUCKET_BASE + 65535)
            or (currentBucket >= heartbeatContainment.bucketBase
                and currentBucket <= heartbeatContainment.bucketBase + 65535)
            or (currentBucket >= SPAWN_SOLO_BUCKET_BASE
                and currentBucket <= SPAWN_SOLO_BUCKET_BASE + 65535)
        then
            -- Routing buckets survive a Lua-resource restart while this in-memory ownership state
            -- does not. Never adopt an orphaned Wails solo bucket as the player's "original"
            -- destination; reconnect so FXServer rebuilds the routing context cleanly.
            logDev(('refusing orphaned Wails isolation bucket for %s: %d'):format(tostring(src), currentBucket))
            return { active = false, connectionEpoch = epoch }
        end
        state = {
            connectionEpoch = epoch,
            originalBucket = currentBucket,
            reasons = {},
        }
        WailsSessionSecurityPrivate.isolations[src] = state
    end

    reason = reason or ('bucket:' .. tostring(bucketBase))
    local requestedPriority = tonumber(priority) or 0
    local requestedBucket = bucketBase + src
    local entry = state.reasons[reason]
    if entry
        and (entry.priority ~= requestedPriority or entry.bucket ~= requestedBucket)
    then
        logDev(('refusing conflicting isolation reason for %s: %s'):format(
            tostring(src),
            tostring(reason)
        ))
        return {
            active = false,
            reason = reason,
            soloBucket = requestedBucket,
            connectionEpoch = epoch,
        }
    end

    WailsSessionSecurityPrivate.nextIsolationClaimId =
        WailsSessionSecurityPrivate.nextIsolationClaimId + 1
    local claimId = WailsSessionSecurityPrivate.nextIsolationClaimId
    if not entry then
        entry = {
            reason = reason,
            priority = requestedPriority,
            bucket = requestedBucket,
            claims = {},
        }
        state.reasons[reason] = entry
    end
    entry.claims[claimId] = true
    local targetBucket = WailsSessionSecurityPrivate.selectIsolationTarget(state)
    if not WailsSessionSecurityPrivate.applyIsolationTarget(src, state, targetBucket) then
        entry.claims[claimId] = nil
        if next(entry.claims) == nil then state.reasons[reason] = nil end
        if next(state.reasons) == nil then WailsSessionSecurityPrivate.isolations[src] = nil end
        return {
            active = false,
            reason = reason,
            soloBucket = requestedBucket,
            connectionEpoch = epoch,
            claimId = claimId,
        }
    end

    return {
        active = true,
        reason = reason,
        soloBucket = entry.bucket,
        connectionEpoch = epoch,
        claimId = claimId,
    }
end

local function restorePlayerFromSoloSession(src, isolation)
    if not isolation or not isolation.active then return true end
    local state = WailsSessionSecurityPrivate.isolations[src]
    if not state
        or state.connectionEpoch ~= isolation.connectionEpoch
        or WailsSessionSecurityPrivate.connectionEpochs[src] ~= isolation.connectionEpoch
        or GetPlayerName(src) == nil
    then
        return false
    end
    local entry = state.reasons[isolation.reason]
    if not entry
        or type(entry.claims) ~= 'table'
        or entry.claims[isolation.claimId] ~= true
    then
        isolation.active = false
        return true
    end
    entry.claims[isolation.claimId] = nil
    if next(entry.claims) ~= nil then
        isolation.active = false
        return true
    end

    state.reasons[isolation.reason] = nil
    local targetBucket = WailsSessionSecurityPrivate.selectIsolationTarget(state)
    if not WailsSessionSecurityPrivate.applyIsolationTarget(src, state, targetBucket) then
        state.reasons[isolation.reason] = entry
        entry.claims[isolation.claimId] = true
        return false
    end
    isolation.active = false
    if next(state.reasons) == nil then WailsSessionSecurityPrivate.isolations[src] = nil end
    return true
end

-- Transport liveness is a server-owned anti-bypass signal, not a gameplay detection. The bootstrap
-- window below covers initial client resource startup (NUI/WebCrypto handshake); ongoing liveness
-- after that point is owned by the client heartbeat (see near sendClientInit further below), not
-- by this state machine - it only has to prove the encrypted carrier ever came up at all.
-- Generous on purpose (raised from 30s 2026-07-22 after a false kick): this window only has to
-- cover the one-shot NUI/WebCrypto handshake, not anti-hook confirmation, and it now starts at a
-- real sign of life (see TRANSPORT_SPAWN_TIMEOUT_MS below) instead of at playerJoining/connect
-- time - a bypass client that skips the handshake entirely never gets a valid session either way
-- and is still caught, just later.
local TRANSPORT_INIT_TIMEOUT_MS = 150000
-- playerJoining (and the resource-restart recovery paths: wails:requestInit, the watchdog's own
-- proactive re-init below) all fire long before a client on a content-heavy server has necessarily
-- finished streaming in - counting the bootstrap window from that moment punishes ordinary
-- asset-streaming/loading time as if it were a stalled or hooked client (confirmed false kick +
-- false ban 2026-07-22). Instead: hold a freshly-connecting, not-yet-spawned player in an isolated
-- solo routing bucket (see placePlayerInSoloSession above), wait for a real sign of life (their ped
-- moving or turning - newTransportWatchState/markSpawnedIfMoved below), and only then start the
-- real bootstrap clock. A player who never produces that sign of life within TRANSPORT_SPAWN_TIMEOUT_MS
-- is treated as spawned anyway - this only moves the starting line, the real timeout still applies
-- in full afterwards, so nothing is unbounded.
local TRANSPORT_SPAWN_TIMEOUT_MS = 30000
local TRANSPORT_SPAWN_MOVE_THRESHOLD_SQ = 0.0025 -- 0.05 units moved, squared (skips a sqrt every tick)
local TRANSPORT_SPAWN_HEADING_THRESHOLD_DEG = 1.0
local TRANSPORT_LOOP_INTERVAL_MS = 100
-- A client that is still completing the authenticated Ready witness must remain contained even
-- if another server-side component moved its routing bucket. Verify that invariant periodically;
-- do not create a second isolation claim every time, because Ready releases exactly the original
-- bootstrap claim.
WailsSessionSecurityPrivate.BOOTSTRAP_ISOLATION_REASSERT_MS = 2000
-- Rotate the bootstrap bucket after three periodic readback checks. The server owns the bucket
-- assignment and verifies the native readback; a client cannot satisfy the guard by merely
-- presenting the old, fixed bucket value.
WailsSessionSecurityPrivate.BOOTSTRAP_ISOLATION_ROTATE_EVERY_CHECKS = 3
-- A freshly-spawned player stays in their solo isolation bucket until their FIRST client heartbeat
-- arrives (released in the heartbeat event handler below), not just until the transport carrier
-- boots - the heartbeat has its own key/crypto and can legitimately still be a few seconds behind
-- transport readiness. This bound exists so that never arriving at all (broken client, or a real
-- bypass attempt that blocks only this one event) doesn't isolate someone forever: kicked, never
-- banned, once it elapses - same fail-closed-not-guilty reasoning as TRANSPORT_INIT_TIMEOUT_MS.
local HEARTBEAT_FIRST_MISS_GRACE_MS = 150000
WailsSessionSecurityPrivate.bootstrapWatchdogLastCheckAt = GetGameTimer()

WailsSessionSecurityPrivate.extendBootstrapDeadline = function(deadline, extensionMs)
    if type(deadline) ~= 'number' or deadline == 0
        or type(extensionMs) ~= 'number' or extensionMs <= 0
    then
        return deadline
    end
    return (deadline + extensionMs) % WailsSessionSecurityPrivate.timerModulus
end

-- A server scheduler stall cannot be evidence that a client missed a bootstrap deadline. Extend
-- only the still-isolated session's clocks by the time FXServer itself could not run this watchdog.
-- The player remains in a strict solo bucket and every authenticated readiness requirement stays
-- intact. A per-session budget keeps the compatibility allowance bounded even on a broken host.
WailsSessionSecurityPrivate.applyBootstrapHitchGrace = function(now, elapsed)
    if elapsed <= WailsSessionSecurityPrivate.bootstrapSchedulerHitchThresholdMs then
        return 0, 0
    end
    local delayedBy = math.max(
        0,
        elapsed - WailsSessionSecurityPrivate.bootstrapWatchdogIntervalMs
    )
    if delayedBy == 0 then return 0, 0 end

    WailsSessionSecurityPrivate.openHeartbeatSchedulerGrace(now)
    local affected = 0
    local extended = 0
    for src, state in pairs(transportWatch) do
        local liveness = crossChannelLiveness[src]
        if type(state) == 'table' and not state.banning
            and (not liveness or not liveness.clientReadyConfirmed)
        then
            local used = tonumber(state.bootstrapHitchGraceUsedMs) or 0
            local remaining = math.max(
                0,
                WailsSessionSecurityPrivate.bootstrapHitchGraceBudgetMs - used
            )
            local extension = math.min(delayedBy, remaining)
            if extension > 0 then
                state.bootstrapHitchGraceUsedMs = used + extension
                if not state.spawned then
                    state.spawnDeadline = WailsSessionSecurityPrivate.extendBootstrapDeadline(
                        state.spawnDeadline,
                        extension
                    )
                end
                if not state.ready then
                    state.initDeadline = WailsSessionSecurityPrivate.extendBootstrapDeadline(
                        state.initDeadline,
                        extension
                    )
                end
                state.heartbeatDeadline = WailsSessionSecurityPrivate.extendBootstrapDeadline(
                    state.heartbeatDeadline,
                    extension
                )
                state.bootstrapIsolationReassertAt =
                    (now + WailsSessionSecurityPrivate.BOOTSTRAP_ISOLATION_REASSERT_MS)
                        % WailsSessionSecurityPrivate.timerModulus
                if liveness and not liveness.clientReadyConfirmed then
                    liveness.installedEventCompatibilityUntil =
                        WailsSessionSecurityPrivate.extendBootstrapDeadline(
                            liveness.installedEventCompatibilityUntil,
                            extension
                        )
                end
                affected = affected + 1
                extended = math.max(extended, extension)
                WailsSessionSecurityPrivate.logBootstrapStage(
                    src,
                    state,
                    'server_hitch_grace',
                    ('extension_ms=%d budget_used_ms=%d'):format(
                        extension,
                        state.bootstrapHitchGraceUsedMs
                    )
                )
            end
        end
    end
    return affected, extended
end

-- This fast watchdog is also sampled by authenticated transport/heartbeat handlers. If a queued
-- client frame runs before the watchdog thread after a hitch, that handler still observes the old
-- timestamp and opens grace before evaluating cross-channel state.
WailsSessionSecurityPrivate.noteBootstrapWatchdogTick = function(now)
    local elapsed = WailsSessionSecurityPrivate.timerElapsed(
        now,
        WailsSessionSecurityPrivate.bootstrapWatchdogLastCheckAt
    )
    WailsSessionSecurityPrivate.bootstrapWatchdogLastCheckAt = now
    if elapsed > WailsSessionSecurityPrivate.bootstrapSchedulerHitchThresholdMs then
        local affected, extended = WailsSessionSecurityPrivate.applyBootstrapHitchGrace(now, elapsed)
        logDev(('bootstrap watchdog scheduler hitch: elapsed_ms=%d affected=%d extension_ms=%d'):format(
            elapsed,
            affected,
            extended
        ))
        return true, elapsed, affected, extended
    end
    return WailsSessionSecurityPrivate.isHeartbeatSchedulerGraceActive(now), elapsed, 0, 0
end

local function sendSecureControl(src, messageType, payload, lane)
    local state = transportWatch[src]
    if not state or not state.ready or state.banning or type(messageType) ~= 'string' or type(payload) ~= 'table' then
        return false
    end

    local payloadOk, payloadJson = pcall(json.encode, payload)
    if not payloadOk then return false end
    local laneIndex = tonumber(lane) or math.random(1, 3)
    if laneIndex < 1 or laneIndex > 3 or laneIndex % 1 ~= 0 then return false end

    local callOk, sent = pcall(function()
        return ingress():wailsTransportSendControl(src, messageType, payloadJson, laneIndex)
    end)
    return callOk and sent == true
end

-- Moderation notifications are server-selected and delivered through each recipient's encrypted
-- control session. Dashboard roles are deliberately irrelevant: only the live FXServer ACE used
-- for the gameplay bypass grants access to player names and enforcement reasons in this overlay.
function WailsSessionSecurityPrivate.notifyGameplayBypassHolders(action, playerName, reason)
    if action ~= 'ban' and action ~= 'kick' then return end
    local function normalize(value, fallback)
        if type(value) ~= 'string' then return fallback end
        value = value:gsub('[%c]', ' '):gsub('%s+', ' '):match('^%s*(.-)%s*$') or ''
        if value == '' then return fallback end
        value = clampReasonBytes(value)
        if type(utf8) ~= 'table' or type(utf8.len) ~= 'function' then return fallback end
        local validUtf8, length = pcall(utf8.len, value)
        if not validUtf8 or length == nil then return fallback end
        return value
    end
    local payload = {
        action = action,
        player = normalize(playerName, 'Unknown Player'),
        reason = normalize(reason, 'Detection'),
        occurredAt = os.time(),
    }
    for _, playerId in ipairs(GetPlayers()) do
        local recipient = tonumber(playerId)
        if recipient and WailsSessionSecurityPrivate.hasGameplayBypass(recipient) then
            sendSecureControl(recipient, 'ban_notify', payload)
        end
    end
end

-- Purely cosmetic ban-pipeline side effect: every OTHER connected player near the ban position sees
-- a floating hologram over the (about to be dropped) banned player, regardless of bypass/ACE status
-- - unlike notifyGameplayBypassHolders above, which is staff-only. Distance is filtered off each
-- recipient's own server-autoritative OneSync position (Wails.GetTrustedPlayerState), never off
-- anything a client claims about itself. Fire-and-forget: no acknowledgement, no retry, and a
-- recipient whose control session is not ready or who is mid-ban just silently gets nothing.
function WailsSessionSecurityPrivate.broadcastBanHologram(excludeSrc, position)
    if type(position) ~= 'table'
        or type(position.x) ~= 'number' or type(position.y) ~= 'number' or type(position.z) ~= 'number'
    then
        return
    end
    local radiusSq = 60.0 * 60.0
    for _, playerId in ipairs(GetPlayers()) do
        local recipient = tonumber(playerId)
        if recipient and recipient ~= excludeSrc then
            local recipientState = Wails.GetTrustedPlayerState(recipient)
            if recipientState and recipientState.position then
                local dx = recipientState.position.x - position.x
                local dy = recipientState.position.y - position.y
                local dz = recipientState.position.z - position.z
                if (dx * dx + dy * dy + dz * dz) <= radiusSq then
                    sendSecureControl(recipient, 'ban_hologram', { x = position.x, y = position.y, z = position.z })
                end
            end
        end
    end
end

--- Creates the per-player watchdog state. `src` is used to check whether this player's ped
--- already exists: if it does, this is a resource-restart/reconnect-recovery call for someone who
--- was already playing before our bookkeeping got wiped (playerJoining doesn't fire again for an
--- already-connected player - see sendClientInit/the watchdog loop below). Both existing and fresh
--- players are isolated until the full authenticated Ready witness; a player with no ped yet stays
--- on the generous spawn-timeout fallback bound until
--- markSpawnedIfMoved (below) confirms a real sign of life.
local function newTransportWatchState(src)
    local connectionEpoch = WailsSessionSecurityPrivate.ensureConnectionEpoch(src)
    local now = GetGameTimer()
    local state = {
        connectionEpoch = connectionEpoch,
        transportSessionId = nil,
        transportSessionEpoch = nil,
        ready = false,
        banning = false,
        spawned = false,
        spawnDeadline = now + TRANSPORT_SPAWN_TIMEOUT_MS,
        spawnBaselinePos = nil,
        spawnBaselineHeading = nil,
        spawnIsolation = nil,
        bootstrapStartedAt = now,
        bootstrapHitchGraceUsedMs = 0,
        bootstrapStageLogs = {},
        -- The initial placement above already includes a server-side readback. Start periodic
        -- verification two seconds later, so the third scheduled verification rotates at 6s.
        bootstrapIsolationReassertAt = now + WailsSessionSecurityPrivate.BOOTSTRAP_ISOLATION_REASSERT_MS,
        bootstrapIsolationChecks = 0,
        -- An already-verified player is moved here as soon as an established heartbeat first
        -- crosses its stale threshold. This contains the connection while the second confirmation
        -- pass distinguishes a real sustained loss from one ordinary hitch; it is not a ban signal.
        heartbeatIsolation = nil,
    }

    local existingPed = src and GetPlayerPed(src)
    if existingPed and existingPed ~= 0 then
        state.spawned = true
        state.initDeadline = now + TRANSPORT_INIT_TIMEOUT_MS
        state.heartbeatDeadline = now + HEARTBEAT_FIRST_MISS_GRACE_MS
        -- A resource restart must not create an unprotected window for players whose ped already
        -- exists. Preserve their current bucket and contain them until the full ready witness
        -- (heartbeat + live_state + protection pulses) is confirmed.
        state.spawnIsolation = placePlayerInSoloSession(src, SPAWN_SOLO_BUCKET_BASE, 'bootstrap', 100)
    else
        state.spawnIsolation = placePlayerInSoloSession(src, SPAWN_SOLO_BUCKET_BASE, 'bootstrap', 100)
        -- Not spawned yet: only a fallback bound so nothing is ever unbounded even if
        -- markSpawnedIfMoved never runs for some reason - it re-anchors this to the real, shorter
        -- window the moment it confirms (or times out waiting for) a sign of life.
        state.initDeadline = now + TRANSPORT_SPAWN_TIMEOUT_MS + TRANSPORT_INIT_TIMEOUT_MS
        state.heartbeatDeadline = now + TRANSPORT_SPAWN_TIMEOUT_MS + HEARTBEAT_FIRST_MISS_GRACE_MS
    end
    if not state.spawnIsolation or not state.spawnIsolation.active then
        state.isolationFailed = true
        state.banning = true
        DropPlayer(src, '[WailsAC]\nClient protection isolation failed.\nPlease reconnect.')
    else
        WailsSessionSecurityPrivate.logBootstrapStage(
            src,
            state,
            'isolated',
            ('bucket=%d spawned=%s'):format(
                tonumber(state.spawnIsolation.soloBucket) or -1,
                tostring(state.spawned)
            )
        )
        if state.spawned then
            WailsSessionSecurityPrivate.logBootstrapStage(
                src,
                state,
                'spawn_observed',
                'source=existing-ped'
            )
        end
    end

    return state
end

-- This runs synchronously while the resource chunk is still loading, before the boot/auth thread
-- can reach its first network await. On `restart Wails`, playerJoining does not fire for existing
-- players; pre-seeding their watch state here closes the otherwise ~24s normal-bucket window while
-- connect()/ban-list initialization is in flight.
for _, playerId in ipairs(GetPlayers()) do
    local src = tonumber(playerId)
    if src and GetPlayerName(src) ~= nil and not transportWatch[src] then
        transportWatch[src] = newTransportWatchState(src)
    end
end

heartbeatContainment.isolate = function(src)
    local state = transportWatch[src]
    if not state or state.banning or GetPlayerName(src) == nil then return false end
    if state.heartbeatIsolation then return state.heartbeatIsolation.active == true end
    state.heartbeatIsolation = placePlayerInSoloSession(src, heartbeatContainment.bucketBase, 'heartbeat', 200)
    if not state.heartbeatIsolation.active then
        state.isolationFailed = true
        return false
    end
    return true
end

heartbeatContainment.restore = function(src)
    local state = transportWatch[src]
    if not state or not state.heartbeatIsolation then return true end
    if not restorePlayerFromSoloSession(src, state.heartbeatIsolation) then return false end
    state.heartbeatIsolation = nil
    return true
end

local function headingDelta(a, b)
    local diff = math.abs(a - b) % 360.0
    if diff > 180.0 then diff = 360.0 - diff end
    return diff
end

--- Called every watchdog tick for a not-yet-spawned player. Flips state.spawned to true either
--- when their ped has visibly moved or turned since the first tick we could read it (a real sign
--- the client is alive and interactive, not just mid-loading-screen), or unconditionally once
--- TRANSPORT_SPAWN_TIMEOUT_MS has elapsed (never wait forever - an AFK-at-spawn player must still
--- eventually be watched). Either way, this is the point where the real handshake/heartbeat clocks
--- start and the player leaves the pre-spawn solo bucket.
local function markSpawnedIfMoved(src, state, now)
    if state.spawned then return end
    local spawnReason = nil

    if not WailsSessionSecurityPrivate.timerReached(now, state.spawnDeadline) then
        local ped = GetPlayerPed(src)
        if ped and ped ~= 0 then
            local coordsOk, coords = pcall(GetEntityCoords, ped)
            local headingOk, heading = pcall(GetEntityHeading, ped)
            if coordsOk and coords and headingOk then
                if not state.spawnBaselinePos then
                    state.spawnBaselinePos = coords
                    state.spawnBaselineHeading = heading
                else
                    local dx = coords.x - state.spawnBaselinePos.x
                    local dy = coords.y - state.spawnBaselinePos.y
                    local dz = coords.z - state.spawnBaselinePos.z
                    local movedSq = dx * dx + dy * dy + dz * dz
                    local turned = headingDelta(heading, state.spawnBaselineHeading) >= TRANSPORT_SPAWN_HEADING_THRESHOLD_DEG
                    if movedSq >= TRANSPORT_SPAWN_MOVE_THRESHOLD_SQ or turned then
                        state.spawned = true
                        spawnReason = 'movement'
                    end
                end
            end
        end
    else
        state.spawned = true -- hard fallback: never wait for a sign of life forever
        spawnReason = 'deadline'
    end

    if not state.spawned then return end

    state.initDeadline = now + TRANSPORT_INIT_TIMEOUT_MS
    state.heartbeatDeadline = now + HEARTBEAT_FIRST_MISS_GRACE_MS
    state.spawnBaselinePos = nil
    state.spawnBaselineHeading = nil
    WailsSessionSecurityPrivate.logBootstrapStage(
        src,
        state,
        'spawn_observed',
        'source=' .. tostring(spawnReason or 'existing-ped')
    )

    -- Isolation is deliberately NOT released here. Ped movement only proves the transport/game-loop
    -- side is alive - it says nothing about whether this player's Lua heartbeat thread has actually
    -- managed to reach the server yet (separate key, separate crypto, can legitimately lag a few
    -- seconds behind). Release happens in the heartbeat event handler on the first accepted
    -- heartbeat, or via the heartbeatDeadline kick below if one never arrives - both own
    -- state.spawnIsolation from here on, this function no longer touches it after this point.
end

-- The bootstrap claim is created once in newTransportWatchState/sendClientInit. Reasserting with
-- placePlayerInSoloSession() would allocate another claim on every interval and leave the player
-- stranded after the single Ready release. Instead, verify the chosen bucket and repair only a
-- genuine escape while the server still lacks the MAC-confirmed Ready witness.
WailsSessionSecurityPrivate.reassertBootstrapIsolation = function(src, state, now)
    local liveness = crossChannelLiveness[src]
    if state.banning or (liveness and liveness.clientReadyConfirmed) then return true end
    if type(state.bootstrapIsolationReassertAt) == 'number'
        and not WailsSessionSecurityPrivate.timerReached(now, state.bootstrapIsolationReassertAt)
    then
        return true
    end
    state.bootstrapIsolationReassertAt = now + WailsSessionSecurityPrivate.BOOTSTRAP_ISOLATION_REASSERT_MS

    local isolation = state.spawnIsolation
    if not isolation or not isolation.active then
        state.spawnIsolation = placePlayerInSoloSession(src, SPAWN_SOLO_BUCKET_BASE, 'bootstrap', 100)
        return state.spawnIsolation.active == true
    end

    local isolationState = WailsSessionSecurityPrivate.isolations[src]
    local entry = isolationState
        and type(isolationState.reasons) == 'table'
        and isolationState.reasons[isolation.reason]
    if not isolationState
        or isolationState.connectionEpoch ~= isolation.connectionEpoch
        or not entry
        or type(entry.claims) ~= 'table'
        or entry.claims[isolation.claimId] ~= true
    then
        return false
    end

    -- Every third periodic readback moves the still-unverified player into a fresh exclusive
    -- bootstrap bucket. Keep the existing claim: replacing it would leave earlier claims behind
    -- and prevent the one Ready release from restoring the player.
    state.bootstrapIsolationChecks = (tonumber(state.bootstrapIsolationChecks) or 0) + 1
    if state.bootstrapIsolationChecks % WailsSessionSecurityPrivate.BOOTSTRAP_ISOLATION_ROTATE_EVERY_CHECKS == 0 then
        local previousBucket = entry.bucket
        local rotatedBucket = nil
        local randomOffset = math.random(0, 65535)
        -- Occupancy is collected once per rotation instead of being rescanned for every candidate.
        -- The previous form walked every isolation state, and every reason inside each of them, for
        -- each of up to 65536 candidates - so the work was the bucket space times the number of
        -- isolated players. In the normal case the first candidate is free and that never showed;
        -- the case it does show in is a mass join, which is precisely when many players sit in this
        -- path at once, inside the 100ms watchdog loop, on a server that is already busy.
        --
        -- Deliberately built here from WailsSessionSecurityPrivate.isolations rather than kept as a
        -- maintained side index: a second structure would have to be updated at every claim,
        -- release and drop, and one missed update means two players silently sharing a bucket. This
        -- reads the same source of truth and returns the same answer, just once instead of 65536
        -- times.
        local occupiedBuckets = {}
        for otherSrc, otherState in pairs(WailsSessionSecurityPrivate.isolations) do
            if otherSrc ~= src and type(otherState) == 'table' and type(otherState.reasons) == 'table' then
                for _, otherEntry in pairs(otherState.reasons) do
                    if type(otherEntry) == 'table' and otherEntry.bucket ~= nil then
                        occupiedBuckets[otherEntry.bucket] = true
                    end
                end
            end
        end
        for offset = 0, 65535 do
            local candidate = SPAWN_SOLO_BUCKET_BASE + ((randomOffset + offset) % 65536)
            if candidate ~= previousBucket and not occupiedBuckets[candidate] then
                rotatedBucket = candidate
                break
            end
        end
        -- Unchanged fail-closed path: no free bucket means no rotation, and the caller treats that
        -- as a failed reassertion rather than letting two players share one.
        if not rotatedBucket then return false end

        entry.bucket = rotatedBucket
        isolation.soloBucket = rotatedBucket
        local rotationTarget = WailsSessionSecurityPrivate.selectIsolationTarget(isolationState)
        if WailsSessionSecurityPrivate.applyIsolationTarget(src, isolationState, rotationTarget) then
            return true
        end

        entry.bucket = previousBucket
        isolation.soloBucket = previousBucket
        return false
    end

    local targetBucket = WailsSessionSecurityPrivate.selectIsolationTarget(isolationState)
    local readOk, currentBucket = pcall(GetPlayerRoutingBucket, src)
    if readOk and currentBucket == targetBucket then return true end
    return WailsSessionSecurityPrivate.applyIsolationTarget(src, isolationState, targetBucket)
end

-- Same rewrite as the client's hexToBytes, and it matters more here: the server decodes a 320-key
-- batch PER PLAYER, at join and again on every refill, so a busy server pays this 10240-byte
-- per-byte loop once per slot. gsub with a table replacement turns each key into one C call.
--
-- Validation is equivalent, not merely similar - gsub's matches are non-overlapping and
-- left-to-right, so exactly #hex/2 two-character matches can only tile the string as the aligned
-- pairs the old loop stepped through. LPH_NO_VIRTUALIZE for the same reason as the seven poly1305
-- functions below: no secret and no decision live in this code.
local hexToBytesServer = (function()
    local hexPairToByte = {}
    local hexDigits = '0123456789abcdef0123456789ABCDEF'
    for high = 1, 32 do
        for low = 1, 32 do
            hexPairToByte[hexDigits:sub(high, high) .. hexDigits:sub(low, low)] =
                string.char(((high - 1) % 16) * 16 + ((low - 1) % 16))
        end
    end
    return LPH_NO_VIRTUALIZE(function(hex)
        if type(hex) ~= 'string' or #hex == 0 or #hex % 2 ~= 0 then return nil end
        local decoded, replaced = hex:gsub('%x%x', hexPairToByte)
        if replaced ~= #hex / 2 or #decoded ~= replaced then return nil end
        return decoded
    end)
end)()

-- ingress.js hands back a JSON array of HEX strings (session.heartbeatKeyBatch.map(k =>
-- k.toString('hex'))) - each must be decoded to its raw 32-byte key before use, same reasoning as
-- the single-key version this replaced: storing the hex text itself as "the key" was a real,
-- confirmed bug (2026-07-24) that made every heartbeat fail deterministically. Returns nil (not a
-- partial array) on any malformed entry - a batch that's half-decodable is not safely usable.
local function decodeHeartbeatKeyBatchJson(batchJson)
    if type(batchJson) ~= 'string' then return nil end
    local ok, hexArray = pcall(json.decode, batchJson)
    if not ok or type(hexArray) ~= 'table' or #hexArray == 0 then return nil end
    local keys = {}
    for i = 1, #hexArray do
        local raw = hexToBytesServer(hexArray[i])
        if not raw or #raw ~= 32 then return nil end
        keys[i] = raw
    end
    return keys
end

local function decodeTransportSessionIdentity(configJson)
    if type(configJson) ~= 'string' or #configJson == 0 or #configJson > 16384 then return nil end
    local ok, config = pcall(json.decode, configJson)
    if not ok or type(config) ~= 'table' then return nil end
    if type(config.sessionId) ~= 'string'
        or #config.sessionId ~= 32
        or config.sessionId:match('^[0-9a-f]+$') == nil
        or type(config.epoch) ~= 'number'
        or config.epoch ~= math.floor(config.epoch)
        or config.epoch < 1
        or config.epoch > 4294967295
    then
        return nil
    end
    return config.sessionId, config.epoch
end

local function sendClientInit(src, rotateToken)
    if not src or GetPlayerName(src) == nil then return end
    local token = sessionTokens[src]
    if rotateToken or not token then
        local previousToken = token
        token = generateToken()
        sessionTokens[src] = token
        WailsSessionSecurityPrivate.installedServerEventIntents[src] = nil
        WailsSessionSecurityPrivate.autoClientLoaderBootstraps[src] = nil
        if previousToken then
            WailsSessionSecurityPrivate.previousTokens[src] = {
                token = previousToken,
                expiresAt = GetGameTimer() + 5000,
            }
        end
        local state = transportWatch[src]
        if not state then
            state = newTransportWatchState(src)
            transportWatch[src] = state
        elseif state.banning then
            return
        else
            local now = GetGameTimer()
            state.ready = false
            state.initDeadline = now + TRANSPORT_INIT_TIMEOUT_MS
            state.heartbeatDeadline = now + HEARTBEAT_FIRST_MISS_GRACE_MS
            state.bootstrapStartedAt = now
            state.bootstrapHitchGraceUsedMs = 0
            state.bootstrapStageLogs = {}
            if not state.spawnIsolation then
                state.spawnIsolation = placePlayerInSoloSession(src, SPAWN_SOLO_BUCKET_BASE, 'bootstrap', 100)
                if not state.spawnIsolation.active then
                    state.isolationFailed = true
                    state.banning = true
                    DropPlayer(src, '[WailsAC]\nClient protection isolation failed.\nPlease reconnect.')
                    return
                end
            end
            WailsSessionSecurityPrivate.logBootstrapStage(
                src,
                state,
                'isolated',
                ('bucket=%d spawned=%s rotated=true'):format(
                    tonumber(state.spawnIsolation.soloBucket) or -1,
                    tostring(state.spawned)
                )
            )
            if state.spawned then
                WailsSessionSecurityPrivate.logBootstrapStage(
                    src,
                    state,
                    'spawn_observed',
                    'source=existing-ped'
                )
            end
        end
        if state.banning then return end
        crossChannelLiveness[src] = nil
        heartbeatKeyBatches[src] = nil
        heartbeatCounters[src] = nil
        heartbeatLastCounterAt[src] = nil
        heartbeatLastSeenAt[src] = nil
        heartbeatMissPending[src] = nil
        receivedDetectionReportIds[src] = nil
        heartbeatLiveStateCounters[src] = nil
        secureLiveStateCounters[src] = nil
        heartbeatWebrtcProbes[src] = nil
        ingress():wailsTransportDestroySession(src)
    elseif not transportWatch[src] then
        transportWatch[src] = newTransportWatchState(src)
    end
    local transportConfigJson = ingress():wailsTransportCreateSession(src)
    if type(transportConfigJson) ~= 'string' then
        local state = transportWatch[src]
        if state then state.banning = true end
        DropPlayer(src, '[WailsAC] Secure transport initialization failed. Please reconnect shortly.')
        return
    end
    local transportSessionId, transportSessionEpoch = decodeTransportSessionIdentity(transportConfigJson)
    local transportState = transportWatch[src]
    if not transportSessionId
        or not transportState
        or transportState.connectionEpoch ~= WailsSessionSecurityPrivate.connectionEpochs[src]
    then
        ingress():wailsTransportDestroySession(src)
        if transportState then transportState.banning = true end
        DropPlayer(src, '[WailsAC] Secure transport identity is invalid. Please reconnect shortly.')
        return
    end
    transportState.transportSessionId = transportSessionId
    transportState.transportSessionEpoch = transportSessionEpoch

    local heartbeatKeyBatchJson = ingress():wailsHeartbeatKeyBatch(src)
    local decodedKeys = decodeHeartbeatKeyBatchJson(heartbeatKeyBatchJson)
    if decodedKeys then
        -- Only reset the replay counter/batch when the batch actually changed (compared by its
        -- first key). wails:init legitimately fires more than once per connection for the SAME
        -- batch: playerJoining AND the client's own wails:requestInit both fire on every normal
        -- join, not just a resource restart (see wails:requestInit's own comment further below),
        -- and wailsHeartbeatKeyBatch returns the same batch both times unless the session was
        -- actually destroyed (rotateToken branch above). Resetting on every fire raced against the
        -- already-running heartbeat thread: a heartbeat accepted between the two same-batch
        -- wails:init sends got rejected as "replay" the moment the second reset landed after it,
        -- since the client also restarts its own counter at 0. The server-driven refill below is
        -- append-only and never resets this batch mid-session.
        local existing = heartbeatKeyBatches[src]
        if existing and existing.fingerprint ~= decodedKeys[1] then
            -- A key domain may never change underneath an already-issued session token. Carrying
            -- Ready/pulse/report state across that boundary creates a mixed cryptographic session;
            -- reconnect is the only atomic reset across Lua and the Node transport runtime.
            heartbeatContainment.isolate(src)
            local state = transportWatch[src]
            if state then state.banning = true end
            ingress():wailsTransportDestroySession(src)
            DropPlayer(src, '[WailsAC]\nClient protection session changed.\nPlease reconnect.')
            return
        end
        if not existing then
            heartbeatKeyBatches[src] = {
                keys = decodedKeys,
                startCounter = 0,
                fingerprint = decodedKeys[1],
                issuedAt = GetGameTimer(),
            }
            heartbeatCounters[src] = 0
            heartbeatLastCounterAt[src] = nil
        end
        -- heartbeatLastSeenAt is deliberately NOT seeded here. It must only ever be set by a real
        -- accepted heartbeat (see the event handler below) - seeding it at connect time was exactly
        -- the bug that caused false bans on join: sendClientInit fires long before a client on a
        -- content-heavy server has necessarily finished streaming in, and the periodic miss-check
        -- had no way to tell "hasn't sent one yet" apart from "stopped sending". The player instead
        -- stays isolated (transportWatch[src].spawnIsolation/heartbeatDeadline, see
        -- newTransportWatchState/markSpawnedIfMoved above) until their first real heartbeat lands.
    else
        heartbeatKeyBatches[src] = nil
        heartbeatCounters[src] = nil
        heartbeatLastCounterAt[src] = nil
        logDev('failed to obtain client heartbeat key batch for ' .. tostring(src))
        ingress():wailsTransportDestroySession(src)
        local state = transportWatch[src]
        if state then state.banning = true end
        DropPlayer(src, '[WailsAC] Heartbeat key initialization failed. Please reconnect shortly.')
        return
    end

    TriggerClientEvent(
        'wails:init',
        src,
        token,
        detectionConfig,
        transportConfigJson,
        heartbeatKeyBatchJson,
        gameplayProofEnabled,
        WailsSessionSecurityPrivate.detectionConfigRevision,
        WailsSessionSecurityPrivate.gameplayProofRevision,
        (Wails.NativeWatch and Wails.NativeWatch.revisions and Wails.NativeWatch.revisions[src]) or 0,
        Wails.NativeWatch ~= nil
            and Wails.NativeWatch.active ~= nil
            and Wails.NativeWatch.active[src] == true,
        WailsSessionSecurityPrivate.legacyDetectionPolicy,
        -- One switch for the whole resource, not just the server half. DEV used to stop at the
        -- server boundary, so the client kept its own hardcoded debug constants that could only be
        -- changed by editing and rebuilding - and whose output went to the player's F8 console
        -- rather than anywhere the operator could see it.
        DEV
    )
    SetTimeout(0, function()
        if sessionTokens[src] == token and GetPlayerName(src) ~= nil then
            WailsSessionSecurityPrivate.pushActiveActionGrants(src)
            WailsSessionSecurityPrivate.pushResourceCatalog(src)
        end
    end)
end

function WailsSessionSecurityPrivate.scheduleResourceCatalogBroadcast()
    if WailsSessionSecurityPrivate.resourceCatalogBroadcastPending then return end
    WailsSessionSecurityPrivate.resourceCatalogBroadcastPending = true
    SetTimeout(250, function()
        WailsSessionSecurityPrivate.resourceCatalogBroadcastPending = false
        local catalog = nil
        for _, player in ipairs(GetPlayers()) do
            local target = tonumber(player)
            if target and sessionTokens[target] then
                catalog = catalog or WailsSessionSecurityPrivate.buildStartedResourceCatalog()
                WailsSessionSecurityPrivate.pushResourceCatalog(target, catalog)
            end
        end
    end)
end
function WailsSessionSecurityPrivate.noteResourceLifecycleChange()
    WailsSessionSecurityPrivate.startedResourceGeneration =
        (WailsSessionSecurityPrivate.startedResourceGeneration or 0) + 1
end
AddEventHandler('onResourceStart', WailsSessionSecurityPrivate.scheduleResourceCatalogBroadcast)
AddEventHandler('onResourceStop', WailsSessionSecurityPrivate.scheduleResourceCatalogBroadcast)
AddEventHandler('onResourceStart', WailsSessionSecurityPrivate.noteResourceLifecycleChange)
AddEventHandler('onResourceStop', WailsSessionSecurityPrivate.noteResourceLifecycleChange)

-- Builds the Adaptive Card shown via deferrals.presentCard for a rejected reconnect attempt.
-- Deliberately mirrors the same "category only" rule as the plain-text fallback below: no ban.id
-- would even be readable here since bannedIdentifiers never carries the full reason, only the
-- detectionType category, banId and appealDiscordUrl (see refreshBanList/reportAndBanPlayer). No
-- evidence screenshot: Ban.evidenceUrl is a Panel route gated behind an authenticated dashboard
-- session (see routes/evidence.ts), so an anonymous FiveM client can never load it as an image.
local function buildBanCardPayload(category, ban, evidenceImageBase64)
    local body = {
        {
            type = 'TextBlock',
            text = 'Banned by Wails',
            weight = 'Bolder',
            size = 'Large',
            wrap = true,
            color = 'Attention',
        },
    }

    if type(evidenceImageBase64) == 'string' and evidenceImageBase64 ~= '' then
        body[#body + 1] = {
            type = 'Image',
            url = 'data:image/webp;base64,' .. evidenceImageBase64,
            size = 'Medium',
            horizontalAlignment = 'Center',
        }
    end

    body[#body + 1] = {
        type = 'TextBlock',
        text = 'Detected: ' .. tostring(category),
        wrap = true,
        spacing = 'Medium',
    }

    local actions = {}

    if ban and ban.banId then
        body[#body + 1] = {
            type = 'TextBlock',
            text = 'Ban ID: ' .. tostring(ban.banId),
            wrap = true,
            isSubtle = true,
            spacing = 'Small',
        }
        actions[#actions + 1] = {
            type = 'Action.ShowCard',
            title = 'Copy Ban ID',
            card = {
                type = 'AdaptiveCard',
                body = {
                    {
                        type = 'Input.Text',
                        id = 'banId',
                        value = tostring(ban.banId),
                        isReadOnly = true,
                    },
                },
            },
        }
    end

    if ban and type(ban.appealDiscordUrl) == 'string' and ban.appealDiscordUrl ~= '' then
        actions[#actions + 1] = {
            type = 'Action.OpenUrl',
            title = 'Appeal on Discord',
            url = ban.appealDiscordUrl,
        }
    end

    local card = {
        type = 'AdaptiveCard',
        ['$schema'] = 'http://adaptivecards.io/schemas/adaptive-card.json',
        version = '1.5',
        body = body,
        fallbackText = ('Banned by Wails. Detected: %s'):format(tostring(category)),
    }

    if #actions > 0 then
        card.actions = actions
    end

    return card
end

function Wails.SyncPlayerIdentifiers(src, includeClientFingerprints)
    if not src or GetPlayerName(src) == nil or not ingress():wailsIsConnected() then return end
    local connectionEpoch = WailsSessionSecurityPrivate.ensureConnectionEpoch(src)
    local playerLicense = GetPlayerIdentifierByType(src, 'license')
    local playerName = GetPlayerName(src)
    if type(playerLicense) ~= 'string' or #playerLicense == 0 or type(playerName) ~= 'string' or #playerName == 0 then
        return
    end

    local identifiers = Wails.GetPlayerSecurityIdentifiers(src, includeClientFingerprints == true)
    local roster = {
        players = {
            {
                playerLicense = playerLicense,
                playerName = playerName,
                identifiers = identifiers,
            },
        },
    }

    CreateThread(function()
        local encoded, payload = pcall(json.encode, roster.players)
        if not encoded then
            logDev('player identifier sync encode failed for src=' .. tostring(src))
            return
        end
        local result = callIngress(
            function(playersJson, requestId)
                ingress():wailsSyncPlayers(playersJson, requestId)
            end,
            10000,
            payload
        )
        if not result.ok then
            logDev('player identifier sync failed for src=' .. tostring(src) .. ': ' .. tostring(result.error or 'unknown error'))
            return
        end

        local match = type(result.data) == 'table' and result.data.banMatch or nil
        if type(match) ~= 'table' or type(match.detectionType) ~= 'string' then return end

        local cacheEntry = {
            category = match.detectionType,
            banId = match.banId,
            appealDiscordUrl = match.appealDiscordUrl,
        }
        local includeIpInBan = Wails.RuntimeSettings.BanIpAddress == true
        for _, identifier in ipairs(identifiers) do
            if includeIpInBan or identifier.type ~= 'IP' then
                WailsSessionSecurityPrivate.cacheBannedIdentifier(
                    identifier.value,
                    cacheEntry
                )
            end
        end
        log(('^1BLOCKED BAN EVASION^7 %s ^8|^7 %s'):format(playerName, match.detectionType))
        if WailsSessionSecurityPrivate.connectionEpochs[src] == connectionEpoch
            and GetPlayerName(src) ~= nil
        then
            DropPlayer(src, ('Wails Anticheat: %s'):format(match.detectionType))
        end
    end)
end

-- Ban enforcement at the door: reject a connecting player whose any identifier is in the cached
-- ban set, so a banned player can't simply rejoin. Uses the FiveM deferral flow (defer → Wait(0)
-- → presentCard (best-effort rich UI) → done). The cache is primed at boot and refreshed
-- periodically. Admission stays fail-closed until that first authenticated snapshot and any
-- durable offline queue reconciliation have both completed. presentCard never replaces
-- deferrals.done: it's a rich overlay shown alongside the
-- deferral, but the connection is only actually finalized/rejected once done() runs with the
-- fallbackText, which is also what a client that can't render Adaptive Cards falls back to.
WailsSessionSecurityPrivate.validateAdmissionIdentifiers = function(identifiers)
    if type(identifiers) ~= 'table' or #identifiers < 1
        or #identifiers > WailsSessionSecurityPrivate.MAX_PLAYER_IDENTIFIERS
    then
        return false, 'missing-identifiers'
    end
    local primaryLicense = nil
    for index = 1, #identifiers do
        local identifier = identifiers[index]
        if type(identifier) ~= 'table' or type(identifier.type) ~= 'string'
            or type(identifier.value) ~= 'string' or #identifier.value < 1 or #identifier.value > 512
        then
            return false, 'malformed-identifier'
        end
        if identifier.type == 'LICENSE' then
            if primaryLicense and primaryLicense ~= identifier.value then
                return false, 'contradictory-license-identifiers'
            end
            primaryLicense = identifier.value
        end
    end
    if not primaryLicense then return false, 'missing-license-identifier' end
    return true
end

function WailsSessionSecurityPrivate.findConnectedLicenseOwner(license, connectingSource)
    if type(license) ~= 'string' or license == '' then return nil end
    local cached = WailsSessionSecurityPrivate.connectedAdmissionLicenses[license]
    if cached and cached ~= connectingSource and GetPlayerName(cached) ~= nil then return cached end
    for _, player in ipairs(GetPlayers()) do
        local playerSource = tonumber(player)
        if playerSource and playerSource ~= connectingSource
            and GetPlayerIdentifierByType(playerSource, 'license') == license
        then
            return playerSource
        end
    end
    return nil
end

function WailsSessionSecurityPrivate.connectionPolicyReject(deferrals, src, playerName, reason)
    if Wails.RuntimeSettings.LogConnectionsToConsole == true
        and Wails.RuntimeSettings.LogOnConnect == true
    then
        log(('^3%s^7 [%s] connection rejected: %s'):format(
            tostring(playerName), tostring(src), tostring(reason)
        ))
    end
    deferrals.done('[WailsAC] ' .. tostring(reason))
end

function WailsSessionSecurityPrivate.connectionUsesVpn(src, deferrals)
    local endpoint = GetPlayerEndpoint(src)
    if type(endpoint) ~= 'string' or endpoint == '' then return false end
    deferrals.update('[WailsAC] Checking connection security...')
    local result = promise.new()
    local settled = false
    PerformHttpRequest('https://blackbox.ipinfo.app/lookup/' .. endpoint, function(status, body)
        if settled then return end
        settled = true
        local verdict = type(body) == 'string' and body:match('^%s*([YN])%s*$') or nil
        result:resolve(status == 200 and verdict == 'Y')
    end, 'GET')
    SetTimeout(5000, function()
        if settled then return end
        settled = true
        result:resolve(false)
    end)
    return Citizen.Await(result) == true
end

-- Discord snowflakes encode their creation timestamp in the high bits (pure arithmetic, no API
-- call). A weak signal alone -- kept as a soft, tunable threshold rather than anything stronger.
-- No-op (false) with no discord: identifier, a malformed value, or anything that doesn't parse as
-- a real Lua integer (fails closed to "don't block" on doubt, never the other direction).
function WailsSessionSecurityPrivate.discordAccountTooNew(src, thresholdMs)
    local raw = GetPlayerIdentifierByType(src, 'discord')
    if type(raw) ~= 'string' or raw == '' then return false end
    local idStr = raw:match('^discord:(%d+)$') or (raw:match('^%d+$') and raw) or nil
    if not idStr then return false end
    local id = tonumber(idStr)
    if type(id) ~= 'number' or math.type(id) ~= 'integer' then return false end
    local DISCORD_EPOCH_MS = 1420070400000 -- 2015-01-01T00:00:00.000Z
    local createdAtMs = (id >> 22) + DISCORD_EPOCH_MS
    return (os.time() * 1000 - createdAtMs) < thresholdMs
end

-- Steam's GetPlayerBans needs a registered API key, unlike AntiVPN's keyless ipinfo.app lookup --
-- that key lives in ingress-api's environment, never in the distributed resource, so this round-
-- trips through the same authenticated ingress session as getBans/heartbeat/etc. Fails closed to
-- "not banned" on any missing identifier, malformed value, timeout, or ingress error -- a down
-- Steam API must never become a server-wide connection outage.
function WailsSessionSecurityPrivate.hasActiveSteamBan(src)
    local raw = GetPlayerIdentifierByType(src, 'steam')
    if type(raw) ~= 'string' or raw == '' then return false end
    local hex = raw:match('^steam:(%x+)$') or (raw:match('^%x+$') and raw) or nil
    if not hex then return false end
    local steamId64 = tonumber(hex, 16)
    if type(steamId64) ~= 'number' or math.type(steamId64) ~= 'integer' then return false end

    local result = callIngress(function(requestId)
        ingress():wailsCheckSteamBan(('%d'):format(steamId64), requestId)
    end, 4000)

    return type(result) == 'table' and result.ok == true
        and type(result.data) == 'table' and result.data.vacBanned == true
end

AddEventHandler('playerConnecting', function(name, setKickReason, deferrals)
    local src = source
    deferrals.defer()
    Wait(0)

    if not WailsSessionSecurityPrivate.isProtectionReadyForAdmission(true) then
        deferrals.done('[WailsAC] This server is temporarily unavailable because its protection service cannot be verified. Please try again shortly.')
        return
    end

    local securityIdentifiers = Wails.GetPlayerSecurityIdentifiers(src)
    local identifiersValid, identifierReason =
        WailsSessionSecurityPrivate.validateAdmissionIdentifiers(securityIdentifiers)
    if not identifiersValid then
        logDev(('connection rejected for unverifiable identifiers src=%s reason=%s'):format(
            tostring(src),
            tostring(identifierReason)
        ))
        deferrals.done('[WailsAC] Your FiveM identifiers could not be verified. Please restart FiveM and reconnect.')
        return
    end

    if not WailsSessionSecurityPrivate.hasGameplayBypass(src) then
        local playerLicense = GetPlayerIdentifierByType(src, 'license')
        if Wails.RuntimeSettings.AntiConnectionDupe == true
            and WailsSessionSecurityPrivate.findConnectedLicenseOwner(playerLicense, src)
        then
            WailsSessionSecurityPrivate.connectionPolicyReject(deferrals, src, name, 'Another connection is already using this FiveM account.')
            return
        end
        if Wails.RuntimeSettings.AntiVPN == true
            and WailsSessionSecurityPrivate.connectionUsesVpn(src, deferrals)
        then
            WailsSessionSecurityPrivate.connectionPolicyReject(deferrals, src, name, 'VPN or proxy connections are not allowed on this server.')
            return
        end
        if Wails.RuntimeSettings.AntiSteamBan == true
            and WailsSessionSecurityPrivate.hasActiveSteamBan(src)
        then
            WailsSessionSecurityPrivate.connectionPolicyReject(deferrals, src, name, 'Your Steam account has an active VAC ban.')
            return
        end
        if Wails.RuntimeSettings.AntiNewDiscordAccount == true
            and WailsSessionSecurityPrivate.discordAccountTooNew(src, 86400000) -- 24h
        then
            WailsSessionSecurityPrivate.connectionPolicyReject(deferrals, src, name, 'Your Discord account is too new to join this server.')
            return
        end
        if Wails.RuntimeSettings.RequireDiscord == true
            and not GetPlayerIdentifierByType(src, 'discord')
        then
            WailsSessionSecurityPrivate.connectionPolicyReject(deferrals, src, name, 'Discord must be linked to your FiveM account.')
            return
        end
        local loweredName = type(name) == 'string' and name:lower() or ''
        if Wails.RuntimeSettings.AntiXSSInjections == true and loweredName:find('<', 1, true)
            and (loweredName:find('script', 1, true) or loweredName:find('http', 1, true)
                or loweredName:find('src', 1, true) or loweredName:find('img', 1, true))
        then
            WailsSessionSecurityPrivate.connectionPolicyReject(deferrals, src, name, 'Potential security exploit detected in username.')
            return
        end
        if Wails.RuntimeSettings.RequireAlphanumericName == true
            and (not loweredName:match('^[%w .,?!+%-%*:/~#_<>|%^%[%]%(%)%{%}]+$')
                or loweredName:find('http', 1, true))
        then
            WailsSessionSecurityPrivate.connectionPolicyReject(deferrals, src, name, 'Your username contains prohibited characters.')
            return
        end
    end

    for _, identifier in ipairs(securityIdentifiers) do
        local id = identifier.value
        -- bannedIdentifiers stores { category, banId, appealDiscordUrl }, never the full ban
        -- reason - see refreshBanList/reportAndBanPlayer. The banned player themselves is exactly
        -- who a cheat developer would read this screen as, so it deliberately never shows
        -- detection detail.
        local ban = bannedIdentifiers[id]
        if ban then
            local category = type(ban) == 'table' and ban.category or ban
            local configuredMessage = type(Wails.RuntimeSettings.BanMessage) == 'string'
                and Wails.RuntimeSettings.BanMessage or 'You have been banned from this server.'
            local fallbackText = ('[WailsAC] %s\nReason: %s'):format(configuredMessage, tostring(category))

            -- Enrich legacy bans that were created before Cfx hardware tokens/all identifier types
            -- were persisted. The roster payload is captured before deferrals.done disconnects the
            -- player; ingress attaches the complete current set to this already-active ban.
            Wails.SyncPlayerIdentifiers(src, false)

            -- Best-effort: a failed/slow/missing evidence fetch must never delay or block the
            -- rejection itself (callIngress already fails closed to {ok=false} on timeout; pcall
            -- guards against ingress() erroring before the resource has finished booting).
            local evidenceImage = nil
            if type(ban) == 'table' and ban.banId then
                local evidenceOk, evidenceResult = pcall(function()
                    return callIngress(function(requestId)
                        ingress():wailsGetBanEvidence(tostring(ban.banId), requestId)
                    end, 3500)
                end)
                if evidenceOk and type(evidenceResult) == 'table' and evidenceResult.ok == true
                    and type(evidenceResult.data) == 'table'
                    and type(evidenceResult.data.imageBase64) == 'string'
                    and evidenceResult.data.imageBase64 ~= ''
                then
                    evidenceImage = evidenceResult.data.imageBase64
                end
            end

            local cardOk, card = pcall(buildBanCardPayload, category, type(ban) == 'table' and ban or nil, evidenceImage)
            if cardOk then
                local encodeOk, cardJson = pcall(json.encode, card)
                if encodeOk then
                    deferrals.presentCard(cardJson, function() end)
                end
            end

            deferrals.done(fallbackText)
            return
        end
    end

    deferrals.done() -- no matching ban → allow the connection
end)

-- Fail-closed, not fail-silent: playerConnecting can approve a player while the gate is open, and
-- the gate can then close (lockProtectionGate) before playerJoining fires for that SAME player —
-- without this DropPlayer, that player would end up fully connected with sessionTokens[src] never
-- set, permanently unable to send a valid detection/tamper report (every report handler requires a
-- matching token) and with no automatic recovery (wails:requestInit is only client-fired once at
-- boot, never retried). Reviewed 2026-07-17.
-- rotateToken=false (changed 2026-07-24, confirmed live false ban on join): this used to
-- unconditionally rotate. GetPlayers() includes a connecting player before playerJoining fires for
-- them, so the watchdog loop's own proactive re-init below (TRANSPORT_LOOP_INTERVAL_MS=100ms,
-- "not sessionTokens[src] then sendClientInit(src, true)") can win the race and initialize the
-- player first. An unconditional rotate here then destroyed that just-created session and issued a
-- SECOND, different heartbeat key moments later - while the client's heartbeat thread, already
-- running off the FIRST key, had an in-flight heartbeat encrypted with it. That heartbeat then hit
-- the server after heartbeatKeyBatches[src] had already moved to the second batch: decrypting a
-- ciphertext with the wrong key doesn't fail, it just produces garbage that fails the
-- "^(%d+):([01])$" pattern match, which read as "replay or out-of-order counter" and banned a player who had just joined
-- normally. sendClientInit(src, false) already rotates correctly for a genuinely fresh connection
-- (sessionTokens[src] is nil, so "not token" still takes the rotate branch) - passing false only
-- makes this call idempotent when something else (the watchdog) already initialized this src first.
AddEventHandler('playerJoining', function()
    local src = source
    local connectedName = GetPlayerName(src) or ('player:' .. tostring(src))
    local playerLicense = GetPlayerIdentifierByType(src, 'license')
    if type(playerLicense) == 'string' and playerLicense ~= '' then
        WailsSessionSecurityPrivate.connectedAdmissionLicenses[playerLicense] = src
    end
    WailsSessionSecurityPrivate.connectedAdmissionNames[src] = connectedName
    -- playerConnecting exposes a temporary connection handle (commonly 65536), not the final
    -- NetID. playerJoining is the first lifecycle event whose source is the real server ID.
    if Wails.RuntimeSettings.LogConnectionsToConsole == true
        and Wails.RuntimeSettings.LogOnConnect == true
    then
        log(('^3%s^7 [%s] joined the server.'):format(tostring(connectedName), tostring(src)))
    end
    if WailsSessionSecurityPrivate.isProtectionReadyForAdmission(true) then
        sendClientInit(src, false)

        -- Persist every server-provided identifier immediately. The authenticated NUI/KVP
        -- fingerprints arrive shortly afterwards over live_state and trigger one second sync.
        Wails.SyncPlayerIdentifiers(src, false)
    else
        DropPlayer(src, '[WailsAC] Server protection is temporarily unavailable. Please reconnect shortly.')
    end
end)

-- Client resource restarts do not cause playerJoining to fire again. Allow the client
-- to request initialization for its own authoritative source so report channels recover
-- immediately without requiring a reconnect. Same fail-closed reasoning as playerJoining above:
-- an already-connected player must never be left silently tokenless just because the gate happened
-- to be closed at the moment they asked.
RegisterNetEvent('wails:requestInit')
AddEventHandler('wails:requestInit', function(bootGeneration, browserGeneration)
    local src = source
    if not allowRequest(src, 'init') then
        logPlayerDev(src, ('rate-limited repeated wails:requestInit from src=%s'):format(tostring(src)))
        local state = transportWatch[src]
        if state then state.banning = true end
        DropPlayer(src, '[WailsAC]\nClient protection initialization rate exceeded.\nPlease reconnect.')
        return
    end
    if not WailsSessionSecurityPrivate.validClientBootGeneration(bootGeneration)
        or not WailsSessionSecurityPrivate.validBrowserGeneration(browserGeneration)
    then
        local state = transportWatch[src]
        if state then state.banning = true end
        DropPlayer(src, '[WailsAC]\nClient protection generation is invalid.\nPlease reconnect.')
        return
    end
    if WailsSessionSecurityPrivate.isProtectionReadyForAdmission(true) then
        local previousBoot = WailsSessionSecurityPrivate.clientBootGenerations[src]
        local previousBrowser = WailsSessionSecurityPrivate.clientBrowserGenerations[src]
        if (previousBoot ~= nil and previousBoot ~= bootGeneration)
            or (browserGeneration ~= nil
                and previousBrowser ~= nil
                and previousBrowser ~= browserGeneration)
        then
            -- A client-controlled generation change must never authorize an in-place token/key
            -- rotation. Two such requests could previously reset report witnesses, counters and
            -- readiness, then return to the original generation before the fallback ban arrived.
            -- Resource/NUI restarts now cross the trust boundary through a clean reconnect.
            local state = transportWatch[src]
            if state then state.banning = true end
            DropPlayer(src, '[WailsAC]\nClient protection generation changed.\nPlease reconnect.')
            return
        end
        WailsSessionSecurityPrivate.clientBootGenerations[src] = bootGeneration
        if browserGeneration ~= nil then
            WailsSessionSecurityPrivate.clientBrowserGenerations[src] = browserGeneration
        end
        -- The first proven browser capability is a non-rotating bind. Duplicate requests from the
        -- same loaded Lua+NUI generations remain idempotent; later changes require reconnect.
        sendClientInit(src, false)
    else
        local state = transportWatch[src]
        if state then state.banning = true end
        DropPlayer(src, '[WailsAC] Server protection is temporarily unavailable. Please reconnect shortly.')
    end
end)

AddEventHandler('playerDropped', function()
    local src = source
    local disconnectedName = WailsSessionSecurityPrivate.connectedAdmissionNames[src]
    local disconnectedLicense = GetPlayerIdentifierByType(src, 'license')
    if type(disconnectedLicense) == 'string'
        and WailsSessionSecurityPrivate.connectedAdmissionLicenses[disconnectedLicense] == src
    then
        WailsSessionSecurityPrivate.connectedAdmissionLicenses[disconnectedLicense] = nil
    end
    WailsSessionSecurityPrivate.connectedAdmissionNames[src] = nil
    if Wails.RuntimeSettings.LogConnectionsToConsole == true
        and Wails.RuntimeSettings.LogOnDisconnect == true
    then
        log(('^3%s^7 [%s] disconnected.'):format(
            tostring(disconnectedName or ('player:' .. tostring(src))), tostring(src)
        ))
    end
    local playerLicense = DEVLOG_STATE.playerLicenseBySource[src]
    local pendingCapture = pendingEvidenceCaptures[src]
    local disconnectedEvidence = nil

    -- The basis ban and reconnect cache were committed before the capture began. If the player
    -- leaves during the solo-session capture window, atomically close every complete WebM
    -- chunk that already reached the FXServer spool before the transport session tears it down.
    -- Missing future client frames are impossible to recover, but the authenticated prefix remains
    -- useful evidence and follows the same durable background upload path as a complete clip.
    if pendingCapture
        and type(pendingCapture.captureId) == 'string'
        and pendingCapture.phase ~= 'awaiting_begin'
        and type(pendingCapture.nextChunk) == 'number'
        and pendingCapture.nextChunk >= 1
    then
        local finalizeOk, resultJson = pcall(function()
            return ingress():wailsEvidenceFinalizePartial(pendingCapture.captureId)
        end)
        if finalizeOk and type(resultJson) == 'string' and #resultJson <= 2048 then
            local decodeOk, result = pcall(json.decode, resultJson)
            if decodeOk
                and type(result) == 'table'
                and result.captureId == pendingCapture.captureId
                and result.cached == true
                and type(result.videoBytes) == 'number'
                and result.videoBytes == math.floor(result.videoBytes)
                and result.videoBytes >= 1
                and result.videoBytes <= (4 * 1024 * 1024)
                and type(result.evidenceHash) == 'string'
                and #result.evidenceHash == 64
                and result.evidenceHash:match('^[a-f0-9]+$') ~= nil
            then
                disconnectedEvidence = {
                    captureId = pendingCapture.captureId,
                    cached = true,
                    partial = true,
                    videoBytes = result.videoBytes,
                    evidenceHash = result.evidenceHash,
                }
                logDev(('preserved partial evidence on disconnect src=%s: %s'):format(
                    tostring(src), pendingCapture.captureId
                ))
            end
        end
    end

    -- Clear every Lua-side source binding first. Cleanup must remain complete and idempotent even
    -- when the JS runtime/export is already faulted during disconnect.
    sessionTokens[src] = nil
    WailsSessionSecurityPrivate.previousTokens[src] = nil
    WailsSessionSecurityPrivate.clientBootGenerations[src] = nil
    WailsSessionSecurityPrivate.clientBrowserGenerations[src] = nil
    WailsSessionSecurityPrivate.connectionEpochs[src] = nil
    WailsSessionSecurityPrivate.actionGrants[src] = nil
    WailsSessionSecurityPrivate.clientReportActionWindows[src] = nil
    WailsSessionSecurityPrivate.clientMovementWitnesses[src] = nil
    WailsSessionSecurityPrivate.clientAppearanceWitnesses[src] = nil
    WailsSessionSecurityPrivate.clientHealthRefillWitnesses[src] = nil
    WailsSessionSecurityPrivate.weaponAttributionMirror[src] = nil
    WailsSessionSecurityPrivate.pendingWeaponSuspicions[src] = nil
    WailsSessionSecurityPrivate.heldWeaponClaims[src] = nil
    WailsSessionSecurityPrivate.pedIdentitySamples[src] = nil
    WailsSessionSecurityPrivate.installedPersistentStates[src] = nil
    WailsSessionSecurityPrivate.deadPlayersByAttacker[src] = nil
    for attacker, victims in pairs(WailsSessionSecurityPrivate.deadPlayersByAttacker) do
        if type(victims) == 'table' then
            for index = #victims, 1, -1 do
                if victims[index].target == src then table.remove(victims, index) end
            end
            if #victims == 0 then WailsSessionSecurityPrivate.deadPlayersByAttacker[attacker] = nil end
        end
    end
    WailsSessionSecurityPrivate.installedEntityIntents[src] = nil
    WailsSessionSecurityPrivate.installedServerEventIntents[src] = nil
    WailsSessionSecurityPrivate.autoClientLoaderBootstraps[src] = nil
    WailsSessionSecurityPrivate.isolations[src] = nil
    transportWatch[src] = nil
    clientLiveState[src] = nil
    heartbeatKeyBatches[src] = nil
    heartbeatCounters[src] = nil
    heartbeatLastCounterAt[src] = nil
    heartbeatLastSeenAt[src] = nil
    heartbeatMissPending[src] = nil
    receivedDetectionReportIds[src] = nil
    heartbeatLiveStateCounters[src] = nil
    secureLiveStateCounters[src] = nil
    heartbeatWebrtcProbes[src] = nil
    crossChannelLiveness[src] = nil
    WailsSessionSecurityPrivate.webrtcClientSessions[src] = nil
    DEVLOG_STATE.playerLicenseBySource[src] = nil
    pendingEvidenceCaptures[src] = nil
    banInProgress[src] = nil
    for _, buckets in pairs(rateBuckets) do
        buckets[src] = nil
    end

    if type(Wails.NativeWatch) == 'table' then
        for _, mapName in ipairs({
            'active',
            'lastClientValue',
            'mismatchSince',
            'mismatchReported',
            'revisions',
        }) do
            local map = Wails.NativeWatch[mapName]
            if type(map) == 'table' then map[src] = nil end
        end
    end

    if pendingCapture and pendingCapture.promise then
        local resolved, resolveError = pcall(function()
            pendingCapture.promise:resolve(disconnectedEvidence)
        end)
        if not resolved then
            logDev('failed to resolve disconnected evidence capture: ' .. tostring(resolveError))
        end
    end
    if type(playerLicense) == 'string' then
        local flushOk, flushError = pcall(flushPlayerDevLogBuffer, playerLicense)
        if not flushOk then
            logDev('failed to schedule disconnected player devlog flush: ' .. tostring(flushError))
        end
    end

    -- Best-effort JS teardown is deliberately last and must never veto Lua cleanup.
    local destroyOk, destroyError = pcall(function()
        ingress():wailsTransportDestroySession(src)
    end)
    if not destroyOk then
        logDev('failed to destroy disconnected secure transport session: ' .. tostring(destroyError))
    end
end)

-- ---------------------------------------------------------------------------
-- Detection reports from clients / bans
-- ---------------------------------------------------------------------------

function WailsSessionSecurityPrivate.reviveRecentVictims(attacker)
    local victims = WailsSessionSecurityPrivate.deadPlayersByAttacker[attacker]
    WailsSessionSecurityPrivate.deadPlayersByAttacker[attacker] = nil
    if type(victims) ~= 'table' then return end
    local reviveEvent = WailsSessionSecurityPrivate.legacyDetectionPolicy.ClientReviveEvent
    if type(reviveEvent) ~= 'string' or reviveEvent == '' then
        reviveEvent = 'esx_ambulancejob:revive'
    end
    if #reviveEvent > 160 or reviveEvent:find('[%z\r\n]') then return end
    local now = os.time()
    for index = 1, #victims do
        local entry = victims[index]
        if type(entry) == 'table' and type(entry.target) == 'number'
            and GetPlayerName(entry.target) ~= nil and type(entry.at) == 'number'
            and now - entry.at >= 0 and now - entry.at <= 300
        then
            TriggerClientEvent(reviveEvent, entry.target)
        end
    end
end

-- Evidence is best-effort and never delays a ban indefinitely. The client keeps the rolling video
-- locally; only this server-initiated request allows it to upload a clip for the player who is
-- about to be banned. ingress.js first finalizes the clip into its restart-stable local spool;
-- reaching the external ingress and producing the final URL is a separate reconnect-safe step.
-- One line per capture with every phase boundary, so a slow ban can be attributed instead of
-- estimated. Dev channel only: this is diagnostics, not operator information.
function WailsSessionSecurityPrivate.logEvidenceTiming(capture)
    if not DEV or type(capture) ~= 'table' or type(capture.requestedAt) ~= 'number' then return end
    local function since(from, to)
        if type(from) ~= 'number' or type(to) ~= 'number' then return 'n/a' end
        return ('%dms'):format((to - from) % 4294967296)
    end
    local doneAt = GetGameTimer()
    logDev(('evidence timing %s: request->begin=%s begin->firstChunk=%s stream=%s chunks=%d lastChunk->finalize=%s finalize=%s total=%s')
        :format(
            tostring(capture.captureId),
            since(capture.requestedAt, capture.beganAt),
            since(capture.beganAt, capture.firstChunkAt),
            since(capture.firstChunkAt, capture.lastChunkAt),
            tonumber(capture.nextChunk) or 0,
            since(capture.lastChunkAt, capture.finalizeAt),
            since(capture.finalizeAt, doneAt),
            since(capture.requestedAt, doneAt)
        ))
end

local function requestBanEvidence(src, banRecord, captureId)
    if GetPlayerName(src) == nil or not gameplayProofEnabled then return nil end
    -- A stronger operation can supersede an evidence-waiting ban for the same source. Never
    -- overwrite the first capture's promise/window: its late timeout/finalize continuation would
    -- otherwise clear or resolve the replacement capture.
    if pendingEvidenceCaptures[src] ~= nil then
        logDev('skipping overlapping evidence capture for ' .. tostring(src))
        return nil
    end
    local concurrentCaptures = 0
    for _ in pairs(pendingEvidenceCaptures) do
        concurrentCaptures = concurrentCaptures + 1
    end
    if concurrentCaptures >= WailsSessionSecurityPrivate.maxConcurrentEvidenceCaptures then
        logDev('skipping evidence capture: global capture limit reached')
        return nil
    end

    if type(banRecord) ~= 'table'
        or type(captureId) ~= 'string'
        or captureId:match('^%d+%-%d+%-%d+$') == nil
    then
        return nil
    end
    local capture = {
        captureId = captureId,
        promise = promise.new(),
        -- Phase clocks. The ban pipeline blocks on this capture, so its phases ARE the player's
        -- kick latency; without them the only way to explain a slow ban is guesswork.
        requestedAt = GetGameTimer(),
        beganAt = nil,
        firstChunkAt = nil,
        lastChunkAt = nil,
        finalizeAt = nil,
        playerName = banRecord.playerName,
        playerLicense = banRecord.playerLicense,
        detectionType = banRecord.detectionType,
        reason = banRecord.reason,
        phase = 'awaiting_begin',
        nextChunk = 0,
        base64Bytes = 0,
    }
    pendingEvidenceCaptures[src] = capture
    local windowOk, windowOpened = pcall(function()
        return ingress():wailsTransportSetEvidenceWindow(src, capture.captureId, true)
    end)
    if not windowOk or windowOpened ~= true then
        pendingEvidenceCaptures[src] = nil
        logDev('failed to open evidence transport window for ' .. tostring(src))
        return nil
    end
    if not sendSecureControl(src, 'evidence_capture', { captureId = capture.captureId }) then
        pendingEvidenceCaptures[src] = nil
        pcall(function()
            ingress():wailsTransportSetEvidenceWindow(src, capture.captureId, false)
        end)
        logDev('failed to send encrypted evidence capture request to ' .. tostring(src))
        return nil
    end

    -- Must stay comfortably longer than the finalize phase's own 15000ms ingress timeout (see
    -- handleSecureEvidenceUpload's 'finalize' branch) plus room for begin+all chunks to land first —
    -- otherwise this fires before a legitimately-slow-but-successful capture finishes, and
    -- `pendingEvidenceCaptures[src]` gets cleared out from under EVERY later phase of that
    -- capture (begin/chunk/finalize all key off this same entry), silently black-holing the
    -- rest of the upload. Reviewed 2026-07-17: 12000ms was shorter than the 15000ms finalize
    -- timeout it was supposed to bound.
    -- Worst-case allowed capture: 5s recording + 256 serial 16KiB latent chunks with a durable ACK
    -- after each transfer + a 15s finalize await. Keep enough scheduler/network margin so one that
    -- satisfies every individual limit is not discarded by this outer deadline.
    SetTimeout(75000, function()
        local stillPending = pendingEvidenceCaptures[src] == capture
        pcall(function()
            ingress():wailsTransportSetEvidenceWindow(src, capture.captureId, false)
        end)
        if not stillPending then return end
        pendingEvidenceCaptures[src] = nil
        capture.promise:resolve(nil)
    end)

    local awaited = Citizen.Await(capture.promise)
    WailsSessionSecurityPrivate.logEvidenceTiming(capture)
    return awaited
end

--- Shared by every path that ends in a ban: resolves the player's identifiers, reports the ban
--- to ingress-api, and drops them on success. `src` is always the real triggering player's
--- server ID (FXServer sets this from the actual network connection — a client cannot spoof it
--- to point at someone else), so this is safe to call without any additional verification.
--- placePlayerInSoloSession/restorePlayerFromSoloSession/BAN_SOLO_BUCKET_BASE live earlier in this
--- file (shared with the pre-spawn isolation guard - see their declaration for why).
local function reportAndBanPlayer(src, detectionType, reason, dropIfOffline, onDurable)
    src = tonumber(src)
    if not src or GetPlayerName(src) == nil then return end
    reason = sanitizeReason(reason) -- single choke point: every ban path is length/UTF-8 clamped here
    local playerName = GetPlayerName(src) or ('#' .. src)
    local notificationReason = detectionType == 'Manuell' and reason or tostring(detectionType)
    local notificationSent = false
    local configuredBanMessage = type(Wails.RuntimeSettings.BanMessage) == 'string'
        and Wails.RuntimeSettings.BanMessage or 'You have been banned from this server.'
    local function dropForDetection(currentDetectionType, action, dropMessage)
        if not notificationSent then
            notificationSent = true
            WailsSessionSecurityPrivate.notifyGameplayBypassHolders(action, playerName, notificationReason)
        end
        DropPlayer(src, dropMessage or (configuredBanMessage .. '\nReason: ' .. tostring(currentDetectionType)))
    end

    -- Match WaveShield's enforcement contract: only an authenticated exact-true value persists a
    -- ban. Disabled or unavailable policy switches detections to kick-only before durable state.
    if Wails.RuntimeSettings.EnableBans ~= true then
        logPlayerWarn(src, ('kick-only detection: type=%s reason=%s'):format(
            tostring(detectionType),
            WailsSessionSecurityPrivate.boundedPublicDiagnostic(reason, 160)
        ))
        if type(onDurable) == 'function' then
            local callbackOk, callbackError = pcall(onDurable, { kickOnly = true })
            if not callbackOk then logDev('kick-only detection callback failed: ' .. tostring(callbackError)) end
        end
        dropForDetection(detectionType, 'kick')
        return
    end

    -- Dedupe normal repeats, but never let a slow evidence-enabled gameplay ban swallow a later,
    -- stronger infrastructure-tamper signal. The stronger operation supersedes the old one and
    -- drops immediately; every async continuation below is bound to this connection epoch.
    local existingOperation = banInProgress[src]
    local operationPriority = detectionType == 'AntiCheatTamper' and 3
        or (dropIfOffline == true and 2 or 1)
    if existingOperation then
        if operationPriority > (existingOperation.priority or 1) then
            existingOperation.superseded = true
        else
            -- Repeated encrypted/heartbeat delivery may carry a different report ID for the same
            -- already-staged ban. It is safe to ACK only after that existing operation crossed the
            -- durable boundary.
            if existingOperation.durable == true and type(onDurable) == 'function' then
                local callbackOk, callbackError = pcall(
                    onDurable,
                    existingOperation.durableRecord
                )
                if not callbackOk then
                    logDev('durable ban callback failed: ' .. tostring(callbackError))
                end
            end
            return
        end
    end
    local connectionEpoch = WailsSessionSecurityPrivate.ensureConnectionEpoch(src)
    local operation = {
        detectionType = detectionType,
        priority = operationPriority,
        connectionEpoch = connectionEpoch,
        superseded = false,
        durable = false,
        durableRecord = nil,
    }
    banInProgress[src] = operation
    local function sameConnection()
        return not operation.superseded
            and banInProgress[src] == operation
            and WailsSessionSecurityPrivate.connectionEpochs[src] == connectionEpoch
            and GetPlayerName(src) ~= nil
    end
    local function markTerminal()
        if not sameConnection() then return false end
        local state = transportWatch[src]
        if state then state.banning = true end
        return true
    end
    local identifiers = Wails.GetPlayerSecurityIdentifiers(src, true)
    local banIdentifiers = {}
    local banIdentifierValues = {}
    local includeIpInBan = Wails.RuntimeSettings.BanIpAddress == true
    for _, identifier in ipairs(identifiers) do
        if includeIpInBan or identifier.type ~= 'IP' then
            banIdentifiers[#banIdentifiers + 1] = identifier
            banIdentifierValues[#banIdentifierValues + 1] = identifier.value
        end
    end

    local playerLicense = GetPlayerIdentifierByType(src, 'license') or ('unknown:' .. src)
    local banDurationDays = math.min(36500, math.max(0, math.floor(tonumber(Wails.RuntimeSettings.BanDuration) or 0)))
    local banExpiresAtUnix = banDurationDays > 0 and (os.time() + (banDurationDays * 86400)) or nil
    local banPipelineStartedAt = GetGameTimer()
    local banIsolatedAt = nil
    local function banLatency(from, to)
        if type(from) ~= 'number' then return 'n/a' end
        return ('%dms'):format(((to or GetGameTimer()) - from) % 4294967296)
    end
    pushPlayerDevLog(src, 'warn', ('ban pipeline started: detectionType=%s'):format(tostring(detectionType)))
    -- A ban can disconnect the client before its next live_state tick. Flush this final, already
    -- attributed diagnostic immediately so the player investigation trail is not lost on drop.
    flushPlayerDevLogBuffer(playerLicense)

    -- Establish containment before any evidence or ingress await. If the routing-bucket
    -- postcondition cannot be proven, switch to immediate enforcement instead of leaving the
    -- player active while an asynchronous ban pipeline continues.
    local banIsolation = placePlayerInSoloSession(src, BAN_SOLO_BUCKET_BASE, 'ban', 300)
    banIsolatedAt = GetGameTimer()
    WailsSessionSecurityPrivate.reviveRecentVictims(src)
    -- Cosmetic only, never allowed to affect the ban itself: pcall-guarded and reads the
    -- still-live trusted position at the exact isolation instant, before anything below can drop
    -- or move the player.
    do
        local banPositionOk, banPositionState = pcall(Wails.GetTrustedPlayerState, src)
        if banPositionOk and banPositionState and banPositionState.position then
            pcall(WailsSessionSecurityPrivate.broadcastBanHologram, src, banPositionState.position)
        end
    end
    local enforcedImmediately = not gameplayProofEnabled
        or detectionType == 'AntiCheatTamper'
        or not banIsolation.active

    local banRecord = {
        playerLicense = playerLicense,
        playerName = playerName,
        identifiers = identifiers,
        banIdentifiers = banIdentifiers,
        reason = reason,
        detectionType = detectionType,
        operationPriority = operationPriority,
        ruleVersion = WAILS_VERSION,
        expiresAtUnix = banExpiresAtUnix,
    }
    -- This is the acceptance boundary: persist the basis ban before an ACK can make the client
    -- discard its report, before optional evidence yields, and before any network request starts.
    local staged
    staged, banRecord = queueOfflineBan(banRecord)
    if not staged or not banRecord then
        logDev('failed to durably stage ban for ' .. tostring(src))
        for _, id in ipairs(banIdentifierValues) do
            WailsSessionSecurityPrivate.cacheBannedIdentifier(id, { category = detectionType })
        end
        if markTerminal() then
            dropForDetection(detectionType, 'kick')
        end
        return
    end
    local recordOwned = OFFLINE_STATE.claimRecord(banRecord, operation)
    local function releaseRecord()
        if recordOwned then
            OFFLINE_STATE.releaseRecord(banRecord, operation)
            recordOwned = false
        end
    end
    operation.durable = true
    operation.durableRecord = banRecord
    operation.banId = banRecord.banId
    if type(onDurable) == 'function' then
        local callbackOk, callbackError = pcall(onDurable, banRecord)
        if not callbackOk then
            logDev('durable ban callback failed: ' .. tostring(callbackError))
        end
    end

    if not recordOwned then
        -- Another live/reconnect worker already owns this exact durable record. It is safe to ACK
        -- the report and enforce locally, but starting a second evidence/ban request would create
        -- duplicate Panel rows or race the active capture.
        for _, id in ipairs(banIdentifierValues) do
            WailsSessionSecurityPrivate.cacheBannedIdentifier(
                id,
                { category = banRecord.detectionType, banId = banRecord.banId }
            )
        end
        logDev('durable ban record already in flight; skipping duplicate remote work')
        if markTerminal() then
            dropForDetection(banRecord.detectionType, 'ban')
        end
        return
    end

    -- The local cache becomes authoritative at the same durable boundary, not after the remote
    -- round-trip. Reconnects therefore remain blocked throughout evidence capture and upload.
    for _, id in ipairs(banIdentifierValues) do
        WailsSessionSecurityPrivate.cacheBannedIdentifier(
            id,
            { category = banRecord.detectionType, banId = banRecord.banId }
        )
    end
    -- Evidence is an update to an already-safe basis record. The capture id is committed first,
    -- then the clip is fsynced into ingress.js's local resource spool. This path intentionally runs
    -- even while the external ingress socket is offline; only the later remote replay needs it.
    if not enforcedImmediately
        and gameplayProofEnabled
        and banRecord.detectionType ~= 'AntiCheatTamper'
        and banRecord.evidenceUrl == nil
        and banRecord.evidenceCaptureId == nil
    then
        -- One bounded retry covers a transient latent-event replay/rate fault without allowing a
        -- player to postpone enforcement indefinitely. Every attempt gets its own CSPRNG capture
        -- id and durable spool reference; a partial first clip is deleted before the next window.
        for attempt = 1, WailsSessionSecurityPrivate.maxEvidenceCaptureAttempts do
            local captureTimer = GetGameTimer() % 4294967296
            local captureIdOk, captureId = pcall(function()
                return ingress():wailsCreateEvidenceCaptureId(src, captureTimer)
            end)
            if not captureIdOk
                or type(captureId) ~= 'string'
                or #captureId > 96
                or captureId:match('^%d+%-%d+%-%d+$') == nil
            then
                captureId = nil
                logDev('failed to create a CSPRNG evidence capture id for ' .. tostring(src))
            end
            -- Evidence is optional. The already-durable basis ban proceeds without opening a
            -- client upload window if the local secure-id primitive is unavailable.
            if captureId == nil then break end

            banRecord.evidenceCaptureId = captureId
            if not OFFLINE_STATE.persistSpool(banRecord) then
                banRecord.evidenceCaptureId = nil
                logDev('failed to stage local evidence reference for ' .. tostring(src))
                if markTerminal() then
                    dropForDetection(banRecord.detectionType, 'ban')
                end
                releaseRecord()
                return
            end

            local evidence = requestBanEvidence(src, banRecord, captureId)
            if operation.superseded then
                pcall(function()
                    ingress():wailsEvidenceAbort(captureId)
                    ingress():wailsEvidenceDeleteCached(captureId)
                end)
                releaseRecord()
                return
            end
            if evidence
                and evidence.cached == true
                and evidence.captureId == captureId
            then
                break
            end

            local retryable = type(evidence) == 'table' and evidence.retryable == true
            if not OFFLINE_STATE.clearEvidenceReference(
                banRecord,
                captureId,
                'client capture did not reach the local durable boundary'
            ) then
                if markTerminal() then
                    dropForDetection(banRecord.detectionType, 'ban')
                end
                releaseRecord()
                return
            end
            if not retryable
                or attempt >= WailsSessionSecurityPrivate.maxEvidenceCaptureAttempts
                or not sameConnection()
            then
                break
            end
            logPlayerWarn(src, ('Retrying gameplay evidence capture for %s (attempt %d/%d).'):format(
                tostring(src),
                attempt + 1,
                WailsSessionSecurityPrivate.maxEvidenceCaptureAttempts
            ))
            Wait(250)
        end
    end

    if operation.superseded then
        releaseRecord()
        return
    end

    -- A normal gameplay ban becomes enforceable at the durable local boundary, not after the
    -- evidence server has derived its screenshot or acknowledged the Panel row. At this point the
    -- five-second recorder has stopped (or the disconnected prefix was preserved), the identifier
    -- cache already blocks reconnects, and the A/B ban spool owns every remaining remote step.
    -- Release ownership, start the ordinary replay worker and drop immediately; the worker uploads
    -- evidence and creates the Panel ban without keeping the isolated player in-game for seconds.
    if not enforcedImmediately then
        log(('^1BANNED^7 %s ^8|^7 %s ^8|^7 BAN-ID: %s'):format(
            playerName,
            banRecord.detectionType,
            banRecord.banId
        ))
        logDev(('ban latency: detect->isolated=%s detect->drop=%s'):format(
            banLatency(banPipelineStartedAt, banIsolatedAt),
            banLatency(banPipelineStartedAt)
        ))
        local shouldDrop = markTerminal()
        releaseRecord()
        CreateThread(function()
            Citizen.Wait(0)
            if ingress():wailsIsConnected() then flushOfflineBanQueue() end
        end)
        if shouldDrop then dropForDetection(banRecord.detectionType, 'ban') end
        return
    end

    if not ingress():wailsIsConnected() then
        log(('^1BANNED (offline, queued)^7 %s ^8|^7 %s ^8|^7 BAN-ID: %s'):format(
            playerName,
            banRecord.detectionType,
            banRecord.banId
        ))
        if markTerminal() then
            dropForDetection(banRecord.detectionType, 'ban')
        end
        releaseRecord()
        return
    end

    -- Immediate enforcement must not wait for evidence or a solo bucket. Start the ban request on
    -- the authenticated ingress socket first, then drop the player in the same tick. The request is
    -- awaited from a separate thread because DropPlayer can stop the current player event before a
    -- synchronous Citizen.Await() gets a chance to observe the Panel response.
    if enforcedImmediately then
        local encodeOk, payload = OFFLINE_STATE.encodeIngressBan(banRecord)
        if not encodeOk then
            logDev('failed to encode ban payload for ' .. tostring(src) .. ': ' .. tostring(payload))
            if markTerminal() then
                dropForDetection(banRecord.detectionType, 'ban')
            end
            releaseRecord()
            return
        end
        local requestId = newRequestId()
        local banPromise = promise.new()
        pendingRequests[requestId] = banPromise
        local exportOk, startError = pcall(function()
            ingress():wailsReportBan(payload, requestId)
        end)
        if exportOk then
            Citizen.SetTimeout(12000, function()
                if pendingRequests[requestId] then
                    pendingRequests[requestId] = nil
                    banPromise:resolve({ ok = false, error = 'timeout waiting for ingress.js result' })
                end
            end)
        else
            pendingRequests[requestId] = nil
            banPromise = nil
        end
        if not banPromise then
            logDev('failed to start ban report after immediate drop: ' .. tostring(startError))
            if markTerminal() then
                dropForDetection(banRecord.detectionType, 'ban')
            end
            releaseRecord()
            return
        end
        CreateThread(function()
            local result = Citizen.Await(banPromise)
            local resultData = OFFLINE_STATE.validBanAckData(result, banRecord.banId)
            if resultData then
                if not operation.superseded then
                    local removed, removeReason =
                        OFFLINE_STATE.removeDurableRecord(banRecord)
                    if removed then
                        local appealDiscordUrl = type(resultData.appealDiscordUrl) == 'string'
                            and #resultData.appealDiscordUrl <= 2048
                            and resultData.appealDiscordUrl
                            or nil
                        local cacheEntry = {
                            category = banRecord.detectionType,
                            banId = resultData.banId,
                            appealDiscordUrl = appealDiscordUrl,
                        }
                        for _, id in ipairs(banIdentifierValues) do
                            WailsSessionSecurityPrivate.cacheBannedIdentifier(id, cacheEntry)
                        end
                        log(('^1BANNED^7 %s ^8|^7 %s ^8|^7 BAN-ID: %s'):format(
                            playerName,
                            banRecord.detectionType,
                            banRecord.banId
                        ))
                        logDev(('ban latency: detect->isolated=%s detect->drop=%s'):format(
                            banLatency(banPipelineStartedAt, banIsolatedAt),
                            banLatency(banPipelineStartedAt)
                        ))
                    elseif removeReason ~= 'superseded' then
                        enterOfflineModeOrLockGate('durable ban acknowledgement could not be committed')
                    end
                end
            elseif type(result) == 'table' and result.ok == true then
                logDev('malformed ingress acknowledgement for immediate ban; keeping it queued')
                enterOfflineModeOrLockGate('malformed ban acknowledgement')
            else
                local resultError = type(result) == 'table' and result.error or 'unknown error'
                logDev('failed to report immediate ban to ingress-api: ' .. tostring(resultError))
                -- Same reasoning as flushOneOfflineBan: a definitive rejection leaves the record queued and
                -- its identifiers locally blocked forever, because no later snapshot can ever confirm a ban
                -- the panel refused to create.
                if OFFLINE_STATE.PERMANENT_UPLOAD_ERRORS[resultError] == true then
                    OFFLINE_STATE.abandonRejectedRecord(banRecord, resultError)
                end
            end
            releaseRecord()
        end)
        if markTerminal() then
            dropForDetection(
                banRecord.detectionType,
                'ban',
                ('Wails Anticheat: %s'):format(banRecord.detectionType)
            )
        end
        return
    end
end

-- Disconnect detections run after FXServer has already removed the live player handle. Capture the
-- identity while connected and stage the result through the same durable queue used by live bans;
-- never invent a client-selected target or depend on a now-nil GetPlayerName(source).
function WailsSessionSecurityPrivate.stageDisconnectedBan(snapshot, detectionType, reason)
    if type(snapshot) ~= 'table'
        or type(snapshot.playerLicense) ~= 'string' or #snapshot.playerLicense < 1
        or type(snapshot.playerName) ~= 'string' or #snapshot.playerName < 1
        or type(snapshot.identifiers) ~= 'table'
    then
        return false
    end
    local banIdentifiers = {}
    local identifierValues = {}
    for _, identifier in ipairs(snapshot.identifiers) do
        if type(identifier) == 'table' and type(identifier.value) == 'string'
            and (Wails.RuntimeSettings.BanIpAddress == true or identifier.type ~= 'IP')
        then
            banIdentifiers[#banIdentifiers + 1] = identifier
            identifierValues[#identifierValues + 1] = identifier.value
        end
    end
    if #banIdentifiers == 0 then return false end
    local banDurationDays = math.min(
        36500,
        math.max(0, math.floor(tonumber(Wails.RuntimeSettings.BanDuration) or 0))
    )
    local record = {
        playerLicense = snapshot.playerLicense,
        playerName = snapshot.playerName,
        identifiers = snapshot.identifiers,
        banIdentifiers = banIdentifiers,
        reason = sanitizeReason(reason),
        detectionType = detectionType,
        operationPriority = 1,
        ruleVersion = WAILS_VERSION,
        expiresAtUnix = banDurationDays > 0 and (os.time() + (banDurationDays * 86400)) or nil,
    }
    local staged, durableRecord = queueOfflineBan(record)
    if not staged or not durableRecord then return false end
    for _, identifierValue in ipairs(identifierValues) do
        WailsSessionSecurityPrivate.cacheBannedIdentifier(
            identifierValue,
            { category = detectionType, banId = durableRecord.banId }
        )
    end
    CreateThread(function()
        if ingress():wailsIsConnected() then flushOfflineBanQueue() end
    end)
    return true
end

local function disconnectForTransportProtocolFault(src, state, reason)
    if not state or state.banning then return end
    logPlayerDev(src, 'replacing malformed secure transport session: ' .. tostring(reason))
    WailsSessionSecurityPrivate.disconnectClientSession(
        src,
        '[WailsAC]\nSecure client transport failed.\nPlease reconnect.'
    )
end

-- ---------------------------------------------------------------------------
-- WebRTC heartbeat-liveness probe
--
-- The Panel browser is the real WebRTC peer; the FXServer cannot honestly pretend to be one.
-- When the heartbeat has missed twice, this asks connected, authorized dashboard sessions to race
-- for one short-lived probe stream. The successful browser sends the normal offer through the
-- existing downstream channel. The FiveM NUI only reports health after its own RTCPeerConnection
-- reaches `connected`, which means the DTLS/WebRTC path to that browser really exists.
--
-- This request uses its own ingress message type instead of webrtcClientEvent: clients may send
-- signaling events, but they must never be able to manufacture a Panel liveness-probe request.
-- ---------------------------------------------------------------------------
local function makeHeartbeatWebrtcProbeId(src)
    return ('hb-%d-%d-%d'):format(src, os.time() * 1000, math.random(100000, 999999))
end

local function startHeartbeatWebrtcProbe(src, heartbeatAt)
    local existing = heartbeatWebrtcProbes[src]
    if existing and existing.heartbeatAt == heartbeatAt then return existing end
    if GetPlayerName(src) == nil then return nil end

    local playerLicense = GetPlayerIdentifierByType(src, 'license')
    local connectionEpoch = WailsSessionSecurityPrivate.connectionEpochs[src]
    if type(playerLicense) ~= 'string' or #playerLicense < 1 or not connectionEpoch then return nil end
    local now = os.time() * 1000
    local probe = {
        probeId = makeHeartbeatWebrtcProbeId(src),
        playerLicense = playerLicense,
        connectionEpoch = connectionEpoch,
        resourceBootId = WailsSessionSecurityPrivate.resourceBootId,
        heartbeatAt = heartbeatAt,
        deadlineAt = now + WailsSessionSecurityPrivate.webrtcHeartbeatProbeTimeoutMs,
        streamId = nil,
        healthChecks = 0,
        firstHealthAt = nil,
    }
    heartbeatWebrtcProbes[src] = probe

    -- Never await this in the heartbeat watchdog itself. A temporarily unavailable Panel or
    -- ingress must merely make the probe expire to a kick, never stall the watchdog.
    CreateThread(function()
        local payload = json.encode({
            playerId = src,
            playerLicense = probe.playerLicense,
            connectionEpoch = probe.connectionEpoch,
            resourceBootId = probe.resourceBootId,
            probeId = probe.probeId,
        })
        local result = callIngress(
            function(payloadJson, requestId)
                ingress():wailsRequestHeartbeatWebrtcProbe(payloadJson, requestId)
            end,
            10000,
            payload
        )
        if heartbeatWebrtcProbes[src] == probe and not result.ok then
            logDev(('heartbeat WebRTC probe request failed for %s: %s'):format(
                tostring(src), tostring(result.error or 'unknown error')
            ))
        end
    end)

    return probe
end

-- Called only by the encrypted WebRTC-client-event carrier after its probeId/streamId have been
-- matched to a server-created probe. A forged status can only self-incriminate, but matching it
-- anyway prevents an unrelated normal multistream connection from affecting heartbeat policy.
local function handleHeartbeatWebrtcProbeHealth(src, data)
    local probe = heartbeatWebrtcProbes[src]
    if not probe or type(data) ~= 'table' then return end
    if WailsSessionSecurityPrivate.connectionEpochs[src] ~= probe.connectionEpoch
        or GetPlayerIdentifierByType(src, 'license') ~= probe.playerLicense
    then
        heartbeatWebrtcProbes[src] = nil
        return
    end
    if type(data.probeId) ~= 'string' or data.probeId ~= probe.probeId then return end
    if type(data.streamId) ~= 'string' or data.streamId ~= probe.streamId then return end

    local sequence = tonumber(data.sequence)
    if not sequence or sequence % 1 ~= 0 then return end
    local now = os.time() * 1000
    if now > probe.deadlineAt then return end

    -- Require the two browser-side connected observations in order and with time between them;
    -- one duplicated NUI callback is not two independent liveness checks.
    if sequence == 1 and probe.healthChecks == 0 then
        probe.healthChecks = 1
        probe.firstHealthAt = now
        return
    end
    if sequence ~= WailsSessionSecurityPrivate.webrtcHeartbeatProbeRequiredHealthChecks
        or probe.healthChecks ~=
            WailsSessionSecurityPrivate.webrtcHeartbeatProbeRequiredHealthChecks - 1
        or not probe.firstHealthAt
        or now - probe.firstHealthAt < WailsSessionSecurityPrivate.webrtcHeartbeatProbeMinGapMs
    then
        return
    end

    probe.healthChecks = WailsSessionSecurityPrivate.webrtcHeartbeatProbeRequiredHealthChecks
    if heartbeatLastSeenAt[src] == probe.heartbeatAt and GetPlayerName(src) ~= nil then
        -- A connected NUI/WebRTC peer proves that part of the client is alive, but it still does
        -- not prove why the Lua heartbeat stalled. Chromium/NUI and Citizen Lua are independently
        -- scheduled; treating this asymmetry as tamper caused real false positives on weak PCs.
        heartbeatWebrtcProbes[src] = nil
        heartbeatLastSeenAt[src] = nil
        heartbeatMissPending[src] = nil
        WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC] Client liveness channels desynchronized. Please reconnect.'
        )
    end
end

local function handleSecureTransportReady(src)
    local state = transportWatch[src]
    if not state or state.banning then return end
    WailsSessionSecurityPrivate.noteBootstrapWatchdogTick(GetGameTimer())
    if not state.ready then
        state.ready = true
        state.initDeadline = 0
        WailsSessionSecurityPrivate.logBootstrapStage(
            src,
            state,
            'transport_ready',
            ('hitch_grace_used_ms=%d'):format(tonumber(state.bootstrapHitchGraceUsedMs) or 0)
        )
        logDev(('secure transport ready for %s'):format(GetPlayerName(src) or ('#' .. tostring(src))))
    end
    -- Always send the current snapshot after the encrypted carrier is ready. A Panel save can race
    -- the initial wails:init/transport bootstrap; a push attempted before state.ready would be
    -- rejected by sendSecureControl, so this closes that startup window without rotating sessions.
    WailsSessionSecurityPrivate.pushDetectionConfig(src)
    WailsSessionSecurityPrivate.pushGameplayProof(src)
    -- Session toast, cosmetic only. The player is necessarily still held in the spawn solo bucket
    -- here — release happens on the first confirmed heartbeat further below — and the encrypted
    -- carrier only just became usable, so this is the earliest point we can tell them why they are
    -- briefly alone. A failed send means no toast, never a changed admission decision.
    if state.spawnIsolation then
        sendSecureControl(src, 'session_gate', {
            phase = Wails.RuntimeSettings.WailsConnectionLogs == false and 'hidden' or 'loading',
            admitted = false,
        })
    end
end

-- ----------------------------------------------------------------------------
-- Client liveness heartbeat (user-authored originally, redesigned 2026-07-24) - server side.
-- Counterpart to the client block near wails:init in client.lua; see its header comment for the
-- full history (real per-session key(s) instead of a hardcoded one, a real strictly-increasing
-- counter instead of tostring(a function reference), and the 2026-07-24 redesign from
-- ChaCha20-encrypting the counter to authenticating it directly with Poly1305). The counter has no
-- confidentiality requirement - only authenticity/freshness - so there is nothing for a cipher to
-- protect here; encrypting it was solving a problem this heartbeat never had. Poly1305 needs a
-- genuinely fresh, uniformly random 32-byte one-time key per message (reusing one is a known
-- break); rather than derive that from a long-term secret via a cipher/hash (which reintroduces
-- everything just removed), the server pre-generates real CSPRNG one-time keys in ingress.js and
-- both sides simply consume them by position - see the batch handling below and
-- decodeHeartbeatKeyBatchJson above.
-- ----------------------------------------------------------------------------

-- ----------------------------------------------------------------------------
-- Poly1305 authentication tag (RFC 8439) - server-side counterpart to client.lua's block of the
-- same name. See that file's header comment for why 13-bit limbs instead of the usual 26-bit
-- reference layout, and for the external validation this was checked against. No longer wrapped in
-- the RFC 8439 ChaCha20-Poly1305 AEAD's pad16/length framing (see heartbeatTag/heartbeatVerify
-- below) - that framing exists to bind Poly1305 to a specific AAD+ciphertext pairing, which this
-- heartbeat has no use for since it authenticates a single plaintext message directly, exactly
-- Bernstein's original one-time-authenticator usage.
-- ----------------------------------------------------------------------------
-- Keep ten 13-bit float limbs: Lua 5.4 supports wider integers, but the repository's Fengari
-- oracle does not. Every partial product and folded sum stays below 2^40, exactly representable
-- in both runtimes. Tests compare the resulting tags and block products with a BigInt RFC oracle.
local POLY_LIMB_BITS = 13
local POLY_LIMB_SIZE = 2 ^ POLY_LIMB_BITS
local POLY_NUM_LIMBS = 10
local POLY_P_LIMBS = {
    POLY_LIMB_SIZE - 5, POLY_LIMB_SIZE - 1, POLY_LIMB_SIZE - 1, POLY_LIMB_SIZE - 1, POLY_LIMB_SIZE - 1,
    POLY_LIMB_SIZE - 1, POLY_LIMB_SIZE - 1, POLY_LIMB_SIZE - 1, POLY_LIMB_SIZE - 1, POLY_LIMB_SIZE - 1,
}

-- Same measured decision as the client (see AGENTS.md): LPH_JIT_MAX keeps a block inside Luraph's
-- VM, so every partial product of this 130-bit limb arithmetic is a VM dispatch. Client-side that
-- was 2.236ms per heartbeat; here the same MAC runs once per heartbeat per player, so a full
-- server multiplies it by the slot count.
--
-- Safe under the same criterion: RFC 8439 is published and all of its security is in the one-time
-- key, which is data rather than code. Unlike the fingerprint above this cannot be cached - the
-- MAC covers a different plaintext for every player and counter.
-- Writes into a caller-owned limbs table and reads the block straight out of `data` between
-- `first` and `last`. Two allocations per 16-byte block are gone with it: the closure this used to
-- declare and call once per byte, and the substring poly1305Mac used to cut for every block.
--
-- The arithmetic is byte-identical to the closure form - the pad bit is the same
-- `push(1, 1)` written out, and the same trailing partial limb is flushed afterwards. This runs
-- once per player per heartbeat on the server, so a full slot list multiplies it.
local polyBytesToLimbs = LPH_NO_VIRTUALIZE(function(limbs, data, first, last, addPadBit)
    local floor, byte = math.floor, string.byte
    local limbSize, limbBits, numLimbs = POLY_LIMB_SIZE, POLY_LIMB_BITS, POLY_NUM_LIMBS
    for i = 1, numLimbs do limbs[i] = 0 end
    local bitBuffer, bitCount, limbIndex = 0, 0, 1
    for i = first, last do
        bitBuffer = bitBuffer + byte(data, i) * (2 ^ bitCount)
        bitCount = bitCount + 8
        while bitCount >= limbBits and limbIndex <= numLimbs do
            limbs[limbIndex] = bitBuffer % limbSize
            bitBuffer = floor(bitBuffer / limbSize)
            bitCount = bitCount - limbBits
            limbIndex = limbIndex + 1
        end
    end
    if addPadBit then
        bitBuffer = bitBuffer + (2 ^ bitCount)
        bitCount = bitCount + 1
        while bitCount >= limbBits and limbIndex <= numLimbs do
            limbs[limbIndex] = bitBuffer % limbSize
            bitBuffer = floor(bitBuffer / limbSize)
            bitCount = bitCount - limbBits
            limbIndex = limbIndex + 1
        end
    end
    if bitCount > 0 and limbIndex <= numLimbs then
        limbs[limbIndex] = bitBuffer % limbSize
    end
    return limbs
end)

local polyLimbsToBytes16 = LPH_NO_VIRTUALIZE(function(limbs)
    local bytes = {}
    local bitBuffer, bitCount, byteIndex = 0, 0, 1
    for i = 1, POLY_NUM_LIMBS do
        bitBuffer = bitBuffer + limbs[i] * (2 ^ bitCount)
        bitCount = bitCount + POLY_LIMB_BITS
        while bitCount >= 8 and byteIndex <= 16 do
            bytes[byteIndex] = bitBuffer % 256
            bitBuffer = math.floor(bitBuffer / 256)
            bitCount = bitCount - 8
            byteIndex = byteIndex + 1
        end
    end
    while byteIndex <= 16 do
        bytes[byteIndex] = 0
        byteIndex = byteIndex + 1
    end
    return string.char(
        bytes[1], bytes[2], bytes[3], bytes[4], bytes[5], bytes[6], bytes[7], bytes[8],
        bytes[9], bytes[10], bytes[11], bytes[12], bytes[13], bytes[14], bytes[15], bytes[16]
    )
end)

-- Same clamp, two C calls instead of thirty-four: one multi-return string.byte in, one
-- sixteen-argument string.char out. The masked positions and their masks are unchanged.
local polyClampR = LPH_NO_VIRTUALIZE(function(rBytes)
    local b1, b2, b3, b4, b5, b6, b7, b8, b9, b10, b11, b12, b13, b14, b15, b16 =
        string.byte(rBytes, 1, 16)
    b4 = b4 % 16
    b8 = b8 % 16
    b12 = b12 % 16
    b16 = b16 % 16
    b5 = b5 - (b5 % 4)
    b9 = b9 - (b9 % 4)
    b13 = b13 - (b13 % 4)
    return string.char(b1, b2, b3, b4, b5, b6, b7, b8, b9, b10, b11, b12, b13, b14, b15, b16)
end)

-- `d` and `out` are supplied by the caller and reused for every block of one MAC rather than
-- allocated per block, and r arrives already unpacked into ten arguments so the multiply-accumulate
-- loop stops indexing it a hundred times per block. Per-call scratch, not shared upvalues: it
-- measured the same and leaves no cross-call state in a crypto primitive.
--
-- The reduction, the carry chain and the final fold are untouched.
local polyBlock = LPH_NO_VIRTUALIZE(function(h, blockLimbs, d, out,
                                             r1, r2, r3, r4, r5, r6, r7, r8, r9, r10)
    local floor = math.floor
    local limbSize, numLimbs = POLY_LIMB_SIZE, POLY_NUM_LIMBS
    for i = 1, numLimbs do h[i] = h[i] + blockLimbs[i] end

    local h1, h2, h3, h4, h5 = h[1], h[2], h[3], h[4], h[5]
    local h6, h7, h8, h9, h10 = h[6], h[7], h[8], h[9], h[10]
    local s2, s3, s4, s5 = r2 * 5, r3 * 5, r4 * 5, r5 * 5
    local s6, s7, s8, s9, s10 = r6 * 5, r7 * 5, r8 * 5, r9 * 5, r10 * 5
    -- Fold terms above bit 129 as they are multiplied: 2^130 = 5 modulo p.
    -- All sums stay below 2^40, exactly representable with the existing 13-bit float limbs.
    d[0] = h1*r1  + h2*s10 + h3*s9  + h4*s8  + h5*s7  + h6*s6  + h7*s5  + h8*s4  + h9*s3  + h10*s2
    d[1] = h1*r2  + h2*r1  + h3*s10 + h4*s9  + h5*s8  + h6*s7  + h7*s6  + h8*s5  + h9*s4  + h10*s3
    d[2] = h1*r3  + h2*r2  + h3*r1  + h4*s10 + h5*s9  + h6*s8  + h7*s7  + h8*s6  + h9*s5  + h10*s4
    d[3] = h1*r4  + h2*r3  + h3*r2  + h4*r1  + h5*s10 + h6*s9  + h7*s8  + h8*s7  + h9*s6  + h10*s5
    d[4] = h1*r5  + h2*r4  + h3*r3  + h4*r2  + h5*r1  + h6*s10 + h7*s9  + h8*s8  + h9*s7  + h10*s6
    d[5] = h1*r6  + h2*r5  + h3*r4  + h4*r3  + h5*r2  + h6*r1  + h7*s10 + h8*s9  + h9*s8  + h10*s7
    d[6] = h1*r7  + h2*r6  + h3*r5  + h4*r4  + h5*r3  + h6*r2  + h7*r1  + h8*s10 + h9*s9  + h10*s8
    d[7] = h1*r8  + h2*r7  + h3*r6  + h4*r5  + h5*r4  + h6*r3  + h7*r2  + h8*r1  + h9*s10 + h10*s9
    d[8] = h1*r9  + h2*r8  + h3*r7  + h4*r6  + h5*r5  + h6*r4  + h7*r3  + h8*r2  + h9*r1  + h10*s10
    d[9] = h1*r10 + h2*r9  + h3*r8  + h4*r7  + h5*r6  + h6*r5  + h7*r4  + h8*r3  + h9*r2  + h10*r1

    local carry = 0
    for i = 0, numLimbs - 1 do
        local v = d[i] + carry
        out[i + 1] = v % limbSize
        carry = floor(v / limbSize)
    end
    while carry > 0 do
        local v = out[1] + carry * 5
        out[1] = v % limbSize
        carry = floor(v / limbSize)
        local idx = 2
        while carry > 0 and idx <= numLimbs do
            local v2 = out[idx] + carry
            out[idx] = v2 % limbSize
            carry = floor(v2 / limbSize)
            idx = idx + 1
        end
    end
    return out
end)

local polyLimbsGE = LPH_NO_VIRTUALIZE(function(a, b)
    for i = POLY_NUM_LIMBS, 1, -1 do
        if a[i] > b[i] then return true end
        if a[i] < b[i] then return false end
    end
    return true
end)

local polyLimbsSub = LPH_NO_VIRTUALIZE(function(a, b)
    local out = {}
    local borrow = 0
    for i = 1, POLY_NUM_LIMBS do
        local v = a[i] - b[i] - borrow
        if v < 0 then v = v + POLY_LIMB_SIZE; borrow = 1 else borrow = 0 end
        out[i] = v
    end
    return out
end)

local poly1305Mac = LPH_NO_VIRTUALIZE(function(msg, otk)
    local floor, byte, char = math.floor, string.byte, string.char
    -- Scratch owned by this call and reused across every block below. Per-call rather than shared
    -- upvalues on purpose: it measured the same either way, and a crypto primitive that keeps no
    -- state between calls cannot be made to leak one call's intermediates into the next.
    local rLimbs, blockLimbs = {}, {}
    local scratchD, scratchOut = {}, {}
    polyBytesToLimbs(rLimbs, polyClampR(otk:sub(1, 16)), 1, 16, false)
    local r1, r2, r3, r4, r5 = rLimbs[1], rLimbs[2], rLimbs[3], rLimbs[4], rLimbs[5]
    local r6, r7, r8, r9, r10 = rLimbs[6], rLimbs[7], rLimbs[8], rLimbs[9], rLimbs[10]
    local s = otk:sub(17, 32)

    local h = {}
    for i = 1, POLY_NUM_LIMBS do h[i] = 0 end

    -- Blocks are addressed by offset instead of being cut out of msg, so a 450-byte heartbeat no
    -- longer allocates twenty-nine substrings on its way through the accumulator.
    local pos, n = 1, #msg
    while pos <= n do
        local last = pos + math.min(16, n - pos + 1) - 1
        polyBytesToLimbs(blockLimbs, msg, pos, last, true)
        -- The next block overwrites every limb in the previous accumulator's buffer.
        h, scratchOut = polyBlock(h, blockLimbs, scratchD, scratchOut,
            r1, r2, r3, r4, r5, r6, r7, r8, r9, r10), h
        pos = last + 1
    end

    if polyLimbsGE(h, POLY_P_LIMBS) then h = polyLimbsSub(h, POLY_P_LIMBS) end
    h[POLY_NUM_LIMBS] = h[POLY_NUM_LIMBS] % 2048

    local hBytes = polyLimbsToBytes16(h)
    -- Same little-endian add of s with the same carry chain, written out so the tail costs two C
    -- calls instead of sixteen string.chars plus a concat.
    local h1, h2, h3, h4, h5, h6, h7, h8, h9, h10, h11, h12, h13, h14, h15, h16 =
        byte(hBytes, 1, 16)
    local s1, s2, s3, s4, s5, s6, s7, s8, s9, s10, s11, s12, s13, s14, s15, s16 =
        byte(s, 1, 16)
    local sum, carry
    sum = h1 + s1;           local m1 = sum % 256;  carry = floor(sum / 256)
    sum = h2 + s2 + carry;   local m2 = sum % 256;  carry = floor(sum / 256)
    sum = h3 + s3 + carry;   local m3 = sum % 256;  carry = floor(sum / 256)
    sum = h4 + s4 + carry;   local m4 = sum % 256;  carry = floor(sum / 256)
    sum = h5 + s5 + carry;   local m5 = sum % 256;  carry = floor(sum / 256)
    sum = h6 + s6 + carry;   local m6 = sum % 256;  carry = floor(sum / 256)
    sum = h7 + s7 + carry;   local m7 = sum % 256;  carry = floor(sum / 256)
    sum = h8 + s8 + carry;   local m8 = sum % 256;  carry = floor(sum / 256)
    sum = h9 + s9 + carry;   local m9 = sum % 256;  carry = floor(sum / 256)
    sum = h10 + s10 + carry; local m10 = sum % 256; carry = floor(sum / 256)
    sum = h11 + s11 + carry; local m11 = sum % 256; carry = floor(sum / 256)
    sum = h12 + s12 + carry; local m12 = sum % 256; carry = floor(sum / 256)
    sum = h13 + s13 + carry; local m13 = sum % 256; carry = floor(sum / 256)
    sum = h14 + s14 + carry; local m14 = sum % 256; carry = floor(sum / 256)
    sum = h15 + s15 + carry; local m15 = sum % 256; carry = floor(sum / 256)
    sum = h16 + s16 + carry; local m16 = sum % 256
    return char(m1, m2, m3, m4, m5, m6, m7, m8, m9, m10, m11, m12, m13, m14, m15, m16)
end)

-- Position-indexed, not FIFO-consumed: any given counter value always maps to the same batch
-- slot regardless of what happened to messages before or after it, so one ordinary lost heartbeat
-- packet can never desync client and server the way consuming a shared queue in strict send order
-- would - see ingress.js's matching comment on wailsHeartbeatKeyBatch/wailsHeartbeatKeyRefill.
local function heartbeatKeyForCounter(src, counter)
    local batch = heartbeatKeyBatches[src]
    if not batch then return nil end
    local index = counter - batch.startCounter
    if index < 1 or index > #batch.keys then return nil end
    return batch.keys[index]
end

-- Client sends every 2s (see client.lua's HEARTBEAT_SEND_INTERVAL_MS - lowered from 5s on
-- 2026-07-24 now that a tick is a single cheap Poly1305 call, not two ChaCha20 blocks). The miss
-- threshold is a little over 2x that on purpose: a single boundary-hugging send (e.g. one
-- delivered 2050ms after the previous check, pure jitter) must not read as "missing" - the
-- original pasted version used a bare >(send interval) check against an equal check interval,
-- which is a real race against its own send cadence, not a deliberate feature. Both values are
-- scaled down proportionally with the faster send interval, so a stopped/hooked client is now
-- caught in ~4.8s instead of ~12s. The constants are declared with the cross-channel state above
-- so both liveness directions use this identical threshold.

-- Refill is server-driven, never requested through the encrypted NUI control route. The server
-- appends fresh CSPRNG keys only after an already-authenticated heartbeat reaches the low-water
-- mark, then sends the exact same JSON directly to the client via a reserved server->client event.
-- This keeps one-time heartbeat material out of ui.js, where decrypted control payloads are
-- intentionally visible to the browser by design.
local function maybeRefillHeartbeatKeys(src, batch, counter)
    if not batch then return end
    local now = GetGameTimer()
    local pending = batch.pendingRefill
    if pending then
        if counter >= pending.firstCounter then
            batch.pendingRefill = nil
        else
            local resendElapsed = WailsSessionSecurityPrivate.timerElapsed(now, pending.lastSentAt)
            if resendElapsed >= 5000 then
                TriggerClientEvent(
                    HEARTBEAT_KEY_REFILL_EVENT,
                    src,
                    sessionTokens[src],
                    pending.firstCounter,
                    pending.json
                )
                pending.lastSentAt = now
            end
            return
        end
    end

    local index = counter - batch.startCounter
    local remaining = #batch.keys - index
    if remaining >= HEARTBEAT_KEY_REFILL_THRESHOLD then return end

    -- A failed ingress call must not spin on every 2s heartbeat. This is a retry guard only; the
    -- timer comparison treats a GetGameTimer wrap as immediately retryable instead of blocking
    -- refills until the next full wrap.
    local attemptElapsed = batch.refillAttemptAt
        and WailsSessionSecurityPrivate.timerElapsed(now, batch.refillAttemptAt)
        or nil
    if attemptElapsed and attemptElapsed < 10000 then return end
    batch.refillAttemptAt = now

    local callOk, refillJson = pcall(function()
        return ingress():wailsHeartbeatKeyRefill(src)
    end)
    if not callOk or type(refillJson) ~= 'string' then
        logDev('failed to refill heartbeat key batch for ' .. tostring(src))
        return
    end

    local rawKeys = decodeHeartbeatKeyBatchJson(refillJson)
    if not rawKeys then
        logDev('malformed heartbeat key refill entry for ' .. tostring(src))
        return
    end
    local keyCount = #batch.keys
    local firstCounter = batch.startCounter + keyCount + 1
    for i = 1, #rawKeys do
        batch.keys[keyCount + i] = rawKeys[i]
    end
    -- Drop the keys this session has already consumed. ingress.js says outright that "Lua owns the
    -- live append/compaction state" and deliberately keeps no history of its own, and client.lua
    -- has done its half since the beginning (it rebuilds the array once keyIndex reaches 256), but
    -- the server side only ever appended. A batch therefore grew by 320 entries roughly every nine
    -- minutes for the whole session: about 2200 dead 32-byte keys per player per hour that can
    -- never be selected again, since heartbeatKeyForCounter only ever indexes forward of the last
    -- accepted counter.
    --
    -- Safe because this runs after heartbeatCounters[src] was set to `counter`, and the replay gate
    -- above rejects anything with counter <= lastCounter outright. Only counters strictly greater
    -- than the one just accepted can ever be authenticated again, so the keys for `counter` and
    -- everything before it are provably unreachable. Nothing at or ahead of the next usable counter
    -- is touched - a delayed heartbeat still finds its slot, which is the whole reason this batch is
    -- position-indexed rather than a queue - and startCounter moves by exactly the number dropped,
    -- so every surviving key keeps the counter it was issued for.
    local consumed = counter - batch.startCounter
    if consumed >= 256 then
        local compacted = {}
        for i = consumed + 1, #batch.keys do
            compacted[#compacted + 1] = batch.keys[i]
        end
        batch.keys = compacted
        batch.startCounter = batch.startCounter + consumed
    end
    batch.pendingRefill = {
        firstCounter = firstCounter,
        json = refillJson,
        lastSentAt = now,
    }
    TriggerClientEvent(HEARTBEAT_KEY_REFILL_EVENT, src, sessionTokens[src], firstCounter, refillJson)
end

local function normalizeDetectionReportId(reportId)
    if type(reportId) ~= 'string' or #reportId == 0 or #reportId > 20 or reportId:find('%D') then
        return nil
    end
    return reportId
end

local function markReceivedDetectionReportId(src, reportId)
    reportId = normalizeDetectionReportId(reportId)
    if not reportId then return nil end

    local state = receivedDetectionReportIds[src]
    if not state then
        state = { ids = {}, order = {}, ackWitnessCounts = {} }
        receivedDetectionReportIds[src] = state
    end
    state.ackWitnessCounts = state.ackWitnessCounts or {}
    if not state.ids[reportId] then
        state.ids[reportId] = true
        state.order[#state.order + 1] = reportId
        while #state.order > WailsSessionSecurityPrivate.maxReceivedDetectionReportIds do
            local removed = table.remove(state.order, 1)
            if removed then
                state.ids[removed] = nil
                state.ackWitnessCounts[removed] = nil
                if state.healthRefillReports then state.healthRefillReports[removed] = nil end
            end
        end
    end

    return reportId
end

function WailsSessionSecurityPrivate.healthRefillReportKey(detectionType, reason)
    if detectionType ~= 'AntiInfiniteRefill' or type(reason) ~= 'string' or #reason > 128 then return nil end
    local delta = tonumber(reason:match('^Repeated health increase by (%d+) in one second$')
        or reason:match('^Repeated%?health%?increase%?by%?(%d+)%?in%?one%?second$'))
    if not delta or delta ~= math.floor(delta) or delta < 40 or delta > 200 then return nil end
    return ('Repeated health increase by %d in one second'):format(delta)
end

local function acknowledgeDurableDetectionReport(src, reportId, detectionType, reason, reportRevision)
    reportId = normalizeDetectionReportId(reportId)
    if not reportId then return false end
    local state = receivedDetectionReportIds[src]
    local alreadyReceived = state and state.ids[reportId] == true
    reportId = markReceivedDetectionReportId(src, reportId)
    if not reportId then return false end
    local canonicalReason = WailsSessionSecurityPrivate.healthRefillReportKey(detectionType, reason)
    if canonicalReason and not alreadyReceived and type(reportRevision) == 'number'
        and reportRevision == math.floor(reportRevision) and reportRevision >= 1 and reportRevision <= 1000000000000
    then
        state = receivedDetectionReportIds[src]
        state.healthRefillReports = state.healthRefillReports or {}
        state.healthRefillReports[reportId] = { canonicalReason = canonicalReason, revision = reportRevision }
    end
    TriggerClientEvent('wails:detection-report:ack', src, sessionTokens[src], reportId)
    return true
end

local function hasReceivedDetectionReportId(src, reportId)
    reportId = normalizeDetectionReportId(reportId)
    local state = reportId and receivedDetectionReportIds[src] or nil
    return state ~= nil and state.ids[reportId] == true
end

function WailsSessionSecurityPrivate.suppressInstalledHealthRefillReport(
    src, detectionType, reason, reportId, reportRevision
)
    local canonicalReason = WailsSessionSecurityPrivate.healthRefillReportKey(detectionType, reason)
    if not canonicalReason then return false end
    reportId = normalizeDetectionReportId(reportId)
    if not reportId or type(reportRevision) ~= 'number' or reportRevision ~= math.floor(reportRevision)
        or reportRevision < 1 or reportRevision > 1000000000000
    then
        return false
    end
    local state = receivedDetectionReportIds[src]
    if state and state.ids[reportId] then
        local previous = state.healthRefillReports and state.healthRefillReports[reportId]
        if not previous or previous.canonicalReason ~= canonicalReason or previous.revision ~= reportRevision then
            return false
        end
        return acknowledgeDurableDetectionReport(src, reportId)
    end
    if not WailsSessionSecurityPrivate.consumeClientHealthRefillWitness(src) then return false end
    return acknowledgeDurableDetectionReport(src, reportId, detectionType, reason, reportRevision)
end

WailsSessionSecurityPrivate.disconnectClientSession = function(src, message)
    local isolated = heartbeatContainment.isolate(src)
    local state = transportWatch[src]
    if state then
        state.banning = true
        if not isolated then state.isolationFailed = true end
    end
    heartbeatLastSeenAt[src] = nil
    heartbeatMissPending[src] = nil
    DropPlayer(src, message or '[WailsAC]\nClient protection failed.\nPlease reconnect.')
    return false
end

-- Permanent client bans require a concrete post-baseline mutation/action code. Everything else is
-- still fail-closed (isolation + reconnect), but runtime metadata, liveness, protocol drift and
-- unknown future codes can never fall through into the durable ban pipeline by default.
WailsSessionSecurityPrivate.provenClientTamperContexts = {
    ['chunk-environment-upvalue'] = true,
    ['global-environment-metatable'] = true,
    ['global-environment-slot'] = true,
    ['wails-private-state-leak'] = true,
    ['public-native-backing'] = true,
    ['public-native-extra'] = true,
    ['global-native-slot'] = true,
    ['dynamic-native-slot'] = true,
    ['global-library-slot'] = true,
    ['global-library-member'] = true,
    ['global-library-extra'] = true,
    ['library-public-backing'] = true,
    ['library-public-extra'] = true,
    ['library-shadow'] = true,
    ['native-proxy-metatable'] = true,
    ['library-proxy-metatable'] = true,
    ['string-metatable'] = true,
    ['transport-proxy-metatable'] = true,
    ['detection-config-metatable'] = true,
    ['citizen-metatable'] = true,
    ['wails-native-slot'] = true,
    ['native-shadow'] = true,
    ['wails-api-slot'] = true,
    ['transport-shadow'] = true,
    ['wails-functions-shadow'] = true,
    ['detection-config-shadow'] = true,
    ['detection-config-public-backing'] = true,
    ['detection-config-public-extra'] = true,
    ['wails-metatable'] = true,
    ['wails-metatable-field'] = true,
    ['native-exec-shadow'] = true,
    ['citizen-member-shadow'] = true,
    ['debug-member-shadow'] = true,
    ['closure-upvalue'] = true,
    ['detection-config-upvalue'] = true,
    ['state-bag-token-write'] = true,
    ['debug-hook'] = true,
}

WailsSessionSecurityPrivate.classifyClientTamperSummary = function(summary)
    if type(summary) ~= 'string' or summary == '' or #summary > 220 then
        return false, nil
    end
    for finding in summary:gmatch('[^,]+') do
        local context, detail = finding:match('^([%w%-]+):(.*)$')
        if context == 'debug-private-reference' and detail == 'identity' then
            return true, finding
        end
        if context and WailsSessionSecurityPrivate.provenClientTamperContexts[context] == true then
            return true, finding
        end
    end
    return false, nil
end

WailsSessionSecurityPrivate.enforceAuthenticatedClientTamper = function(src, summary, carrier)
    local proven, evidence = WailsSessionSecurityPrivate.classifyClientTamperSummary(summary)
    if not proven then
        -- Keep the player-facing reason generic, but always print the exact authenticated finding
        -- for the server operator. DEV-only logging hid clean-runtime compatibility regressions and
        -- forced every false-reconnect investigation to infer the finding from timing alone.
        logPlayerWarn(
            src,
            ('disconnecting %s after inconclusive client integrity finding via %s: %s'):format(
                tostring(src),
                tostring(carrier),
                tostring(summary)
            )
        )
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nClient protection reported an incompatible or unsafe runtime state.\nPlease reconnect.'
        )
    end

    -- The ban reason carries ONE finding - the first server-classifiable one the client latched -
    -- while the summary holds up to sixteen. When a single shared cause trips several checks at
    -- once, the reason names whichever happened to be reached first and the rest are never written
    -- down anywhere, which is how a fifteen-finding runtime incompatibility arrives looking like a
    -- one-line accusation. The inconclusive path above already prints the whole summary; there is
    -- no reason the path that actually bans someone should print less.
    logPlayerWarn(
        src,
        ('banning %s for client integrity finding via %s: %s (full authenticated summary: %s)'):format(
            tostring(src),
            tostring(carrier),
            tostring(evidence),
            tostring(summary)
        )
    )
    reportAndBanPlayer(
        src,
        'AntiCheatTamper',
        ('Authenticated protected client runtime mutation (%s via %s)'):format(
            evidence,
            tostring(carrier)
        ),
        true
    )
    return false
end

local function handleHeartbeatDetectionReportWitness(src, reportWitness)
    if reportWitness == '-' then return true end
    if type(reportWitness) ~= 'string' or #reportWitness > 180 then
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nMalformed heartbeat report witness.\nPlease reconnect.'
        )
    end

    local reportId, revisionPart, detectionType, reason =
        reportWitness:match('^(%d+),(%d+),([^,]+),([^,]*)$')
    local reportRevision = tonumber(revisionPart)
    if not reportId
        or #reportId > 20
        or not reportRevision
        or reportRevision ~= math.floor(reportRevision)
        or reportRevision < 1
        or reportRevision > 1000000000000
        or #detectionType > 64
        or #reason > 128
    then
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nMalformed heartbeat report witness.\nPlease reconnect.'
        )
    end

    local receivedState = receivedDetectionReportIds[src]
    local healthRefillReplay = receivedState and receivedState.healthRefillReports
        and receivedState.healthRefillReports[reportId]
    if hasReceivedDetectionReportId(src, reportId) and not healthRefillReplay
        and not WailsSessionSecurityPrivate.healthRefillReportKey(detectionType, reason)
    then
        local reportState = receivedDetectionReportIds[src]
        reportState.ackWitnessCounts = reportState.ackWitnessCounts or {}
        reportState.ackWitnessCounts[reportId] = (reportState.ackWitnessCounts[reportId] or 0) + 1
        TriggerClientEvent('wails:detection-report:ack', src, sessionTokens[src], reportId)
        if reportState.ackWitnessCounts[reportId] >= 5 then
            return WailsSessionSecurityPrivate.disconnectClientSession(
                src,
                '[WailsAC]\nClient protection acknowledgement stalled.\nPlease reconnect.'
            )
        end
        return true
    end

    local reasonText = reason ~= '' and reason or 'no-reason'
    if detectionType == 'AntiCheatTamper' then
        -- This witness authenticates delivery, not the semantic truth of an arbitrary reason chosen
        -- through the public Wails.BanPlayer API. Runtime mutation uses the dedicated, allowlisted
        -- heartbeat tamper field instead. Unknown/legacy AntiCheatTamper reports remain fail-closed
        -- without creating a durable player record.
        logPlayerDev(
            src,
            ('disconnecting %s after legacy heartbeat AntiCheatTamper report: %s'):format(
                tostring(src),
                reasonText
            )
        )
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nClient protection reported an unsafe runtime state.\nPlease reconnect.'
        )
    end

    if reportRevision > WailsSessionSecurityPrivate.detectionConfigRevision then
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nClient protection policy is invalid.\nPlease reconnect.'
        )
    end
    local reportConfig = WailsSessionSecurityPrivate.resolveDetectionConfig(
        reportRevision,
        detectionConfig
    )
    if not reportConfig then
        -- Do not ACK an unadmitted report. ACKing before a matching policy snapshot was found let
        -- the client erase its only fallback witness even though no ban record entered the pipeline.
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nClient protection policy changed during a report.\nPlease reconnect.'
        )
    end
    local alwaysOnReport = WailsSessionSecurityPrivate.isAlwaysOnClientReport(detectionType)
    local readyState = crossChannelLiveness[src]
    if not readyState
        or readyState.clientReadyIssued ~= true
        or type(detectionType) ~= 'string'
        or (not alwaysOnReport and reportConfig[detectionType] ~= true)
    then
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nInvalid heartbeat report witness.\nPlease reconnect.'
        )
    end

    if healthRefillReplay and healthRefillReplay.revision == reportRevision
        and healthRefillReplay.canonicalReason == WailsSessionSecurityPrivate.healthRefillReportKey(detectionType, reason)
    then
        receivedState.ackWitnessCounts[reportId] = (receivedState.ackWitnessCounts[reportId] or 0) + 1
        if receivedState.ackWitnessCounts[reportId] >= 5 then
            acknowledgeDurableDetectionReport(src, reportId)
            return WailsSessionSecurityPrivate.disconnectClientSession(
                src,
                '[WailsAC]\nClient protection acknowledgement stalled.\nPlease reconnect.'
            )
        end
    end

    -- Same arbitration as the encrypted lane: the heartbeat carrier exists so that a suppressed
    -- primary lane cannot silence a report, not so that it can skip the server's own judgment.
    if WailsSessionSecurityPrivate.arbitrateWeaponInventoryReport(src, detectionType, reasonText, function()
        acknowledgeDurableDetectionReport(src, reportId)
    end) then
        return true
    end

    -- ACE bypass is an enforcement exemption for admitted gameplay detections only. The report
    -- still had to cross the authenticated heartbeat carrier and match an enabled policy revision.
    -- Always-on self-protection reports intentionally never reach this branch.
    if not alwaysOnReport and WailsSessionSecurityPrivate.hasGameplayBypass(src, detectionType) then
        acknowledgeDurableDetectionReport(src, reportId, detectionType, reasonText, reportRevision)
        return true
    end
    -- The client deliberately never suppresses a gameplay detector from its locally mirrored grant:
    -- that local is attacker-controlled. Match the report against the server-issued short action
    -- window instead. This keeps a legitimate installed script action quiet without letting a
    -- forged client `hasGrant()` value silence the detector before a report exists.
    if not alwaysOnReport
        and WailsSessionSecurityPrivate.hasClientReportActionWindow(src, detectionType)
    then
        acknowledgeDurableDetectionReport(src, reportId, detectionType, reasonText, reportRevision)
        return true
    end

    if WailsSessionSecurityPrivate.suppressInstalledHealthRefillReport(
        src, detectionType, reasonText, reportId, reportRevision
    ) then
        return true
    end

    if detectionType == 'AntiPedModelChange' then
        local suppressed, why = WailsSessionSecurityPrivate.pedModelReportSuppressed(src)
        if suppressed then
            logPlayerDev(src, 'client AntiPedModelChange report via heartbeat suppressed: ' .. tostring(why))
            acknowledgeDurableDetectionReport(src, reportId)
            return true
        end
    end

    -- Keep the heartbeat fallback semantically identical to the encrypted report lane below:
    -- a client Teleport delta is a candidate only. It must never become a durable ban merely
    -- because the primary carrier was delayed or selectively lost; the OneSync sampler owns
    -- enforcement after repeated server-observed displacement outside a movement grant.
    if detectionType == 'Teleport' then
        logPlayerDev(
            src,
            ('client Teleport candidate via heartbeat (awaiting server corroboration): %s'):format(
                WailsSessionSecurityPrivate.boundedPublicDiagnostic(reasonText, 160)
            )
        )
        acknowledgeDurableDetectionReport(src, reportId)
        return true
    end

    -- The Poly1305 heartbeat is an independently authenticated fallback carrier. If the encrypted
    -- report lane was selectively suppressed, enforce the original policy-bound detection rather
    -- than converting transport loss itself into a false tamper finding.
    reportAndBanPlayer(
        src,
        detectionType,
        reasonText,
        false,
        function()
            acknowledgeDurableDetectionReport(src, reportId)
        end
    )
    return false
end

-- Never log packet contents here: plaintext can contain a detection witness and tag is raw binary.
-- The type/length pair is sufficient to distinguish Cfx argument corruption from a malformed
-- heartbeat body without turning a diagnostics path into another source of sensitive client data.
local function describeHeartbeatPacketValue(value)
    local valueType = type(value)
    if valueType ~= 'string' then return valueType end
    return valueType .. ':' .. tostring(#value)
end

local function logMalformedHeartbeatPacket(src, stage, plaintext, tag)
    logPlayerWarn(src, ('Rejected malformed heartbeat packet (%s; plaintext=%s; tag=%s)'):format(
        stage,
        describeHeartbeatPacketValue(plaintext),
        describeHeartbeatPacketValue(tag)
    ))
end

do
local HEARTBEAT_SECURITY_PULSE_MAX = 1000000000000
local HEARTBEAT_FAST_SECURITY_PULSE_TIMEOUT_MS = 30000
local HEARTBEAT_CROSS_CHECK_PULSE_TIMEOUT_MS = 75000
local HEARTBEAT_NATIVE_WATCH_PULSE_TIMEOUT_MS = 6000
local HEARTBEAT_SECURITY_PULSE_FIELDS = {
    { key = 'heartbeat', label = 'heartbeat-context', timeout = HEARTBEAT_FAST_SECURITY_PULSE_TIMEOUT_MS },
    { key = 'chunk', label = 'chunk-environment', timeout = HEARTBEAT_FAST_SECURITY_PULSE_TIMEOUT_MS },
    { key = 'global', label = 'global-watchdog', timeout = HEARTBEAT_FAST_SECURITY_PULSE_TIMEOUT_MS },
    { key = 'nativeExec', label = 'native-exec-watchdog', timeout = HEARTBEAT_FAST_SECURITY_PULSE_TIMEOUT_MS },
    { key = 'crossCheck', label = 'native-cross-check', timeout = HEARTBEAT_CROSS_CHECK_PULSE_TIMEOUT_MS },
    { key = 'gameplay', label = 'gameplay-thread', timeout = HEARTBEAT_FAST_SECURITY_PULSE_TIMEOUT_MS },
    { key = 'gameplayDecision', label = 'gameplay-decision-gate', timeout = HEARTBEAT_FAST_SECURITY_PULSE_TIMEOUT_MS },
}

local function isValidHeartbeatSecurityPulse(value)
    return type(value) == 'number'
        and value == math.floor(value)
        and value >= 0
        and value <= HEARTBEAT_SECURITY_PULSE_MAX
end

-- Pulse values are covered by the same one-time Poly1305 tag as the rest of heartbeat v9. They do
-- not attempt to prove that an entirely hostile client is honest; they make selectively suspending
-- one of the normal Wails protection coroutines visible while the main heartbeat coroutine keeps
-- running. Regression is authenticated protocol tampering. A pulse that merely stops progressing
-- can also be caused by a genuine scheduler/Luraph stall, so it only isolates and forces a reconnect.
local function validateHeartbeatSecurityPulses(src, acceptedTimer, pulseValues)
    local batch = heartbeatKeyBatches[src]
    if not batch then return false, 'regression', 'missing-key-batch' end
    local state = batch.securityPulses
    if not state then
        state = {}
        for index = 1, #HEARTBEAT_SECURITY_PULSE_FIELDS do
            local field = HEARTBEAT_SECURITY_PULSE_FIELDS[index]
            state[field.key] = {
                value = pulseValues[field.key],
                lastAdvancedAt = acceptedTimer,
                -- A value inherited from an older in-memory client session is not fresh liveness.
                -- Every lane must advance at least once after this server-side session baseline.
                advanced = false,
            }
        end
        batch.securityPulses = state
        local allAdvanced = true
        for index = 1, #HEARTBEAT_SECURITY_PULSE_FIELDS do
            local field = HEARTBEAT_SECURITY_PULSE_FIELDS[index]
            if not state[field.key].advanced then allAdvanced = false; break end
        end
        return true, nil, nil, allAdvanced
    end

    -- Inspect the complete authenticated tuple before mutating any field. This keeps a rejected
    -- packet from partially advancing the server baseline.
    for index = 1, #HEARTBEAT_SECURITY_PULSE_FIELDS do
        local field = HEARTBEAT_SECURITY_PULSE_FIELDS[index]
        local previous = state[field.key]
        local current = pulseValues[field.key]
        if not previous then
            return false, 'regression', field.label
        end
        if current < previous.value then
            return false, 'regression', field.label
        end

        local elapsed = WailsSessionSecurityPrivate.timerElapsed(acceptedTimer, previous.lastAdvancedAt)
        if current == previous.value
            and elapsed > field.timeout
        then
            return false, 'stalled', field.label
        end
    end

    for index = 1, #HEARTBEAT_SECURITY_PULSE_FIELDS do
        local field = HEARTBEAT_SECURITY_PULSE_FIELDS[index]
        local previous = state[field.key]
        local current = pulseValues[field.key]
        if current > previous.value then
            previous.advanced = true
            previous.value = current
            previous.lastAdvancedAt = acceptedTimer
        end
    end

    local allAdvanced = true
    local pendingLanes = nil
    for index = 1, #HEARTBEAT_SECURITY_PULSE_FIELDS do
        local field = HEARTBEAT_SECURITY_PULSE_FIELDS[index]
        if not state[field.key].advanced then
            allAdvanced = false
            -- Name the lanes instead of only reporting that readiness is withheld. This gate holds
            -- a joining player in the spawn isolation bucket, and two rounds of reasoning about
            -- which lane was slow produced one correct answer and one wrong one. It is cheap to
            -- stop guessing: DEV only, and only while at least one lane is still pending.
            if DEV then
                pendingLanes = pendingLanes and (pendingLanes .. ',' .. field.label) or field.label
            else
                break
            end
        end
    end
    if pendingLanes and state.announcedPendingLanes ~= pendingLanes then
        state.announcedPendingLanes = pendingLanes
        logPlayerDev(src, ('bootstrap pulses pending: %s'):format(pendingLanes))
    end
    return true, nil, nil, allAdvanced
end

local function validateNativeWatchPulse(
    src,
    acceptedTimer,
    revision,
    enabled,
    pulse,
    expectedRevision,
    expectedEnabled
)
    local batch = heartbeatKeyBatches[src]
    if not batch then return false, 'regression' end
    if revision ~= expectedRevision or enabled ~= expectedEnabled then
        -- The policy-lag state machine below owns resend/containment for this case. Never let a
        -- stale cross-event heartbeat mutate the current revision's liveness baseline.
        return true
    end
    if not expectedEnabled then
        batch.nativeWatchPulse = nil
        return true
    end

    local state = batch.nativeWatchPulse
    if not state or state.revision ~= revision then
        batch.nativeWatchPulse = {
            revision = revision,
            value = pulse,
            lastAdvancedAt = acceptedTimer,
        }
        return true
    end
    if pulse < state.value then return false, 'regression' end
    if pulse == state.value
        and WailsSessionSecurityPrivate.timerElapsed(acceptedTimer, state.lastAdvancedAt)
            > HEARTBEAT_NATIVE_WATCH_PULSE_TIMEOUT_MS
    then
        return false, 'stalled'
    end
    if pulse > state.value then
        state.value = pulse
        state.lastAdvancedAt = acceptedTimer
    end
    return true
end


RegisterNetEvent('machmaldieseseinedingoderso')
AddEventHandler('machmaldieseseinedingoderso', function(plaintext, tag)
    local src = source
    -- No session yet (still connecting) - not evidence of tampering, the client hasn't received
    -- any keys to authenticate with at all.
    if not sessionTokens[src] then return end
    if type(plaintext) ~= 'string'
        or #plaintext == 0
        or #plaintext > 1024
    then
        if allowRequest(src, 'heartbeatMalformedLog') then
            logMalformedHeartbeatPacket(src, 'argument-shape', plaintext, tag)
        end
        return
    end

    -- Bind before charging the public event's bucket. Old resource chunks and anonymous public junk
    -- are ignored without mutating the replacement session; its heartbeat deadline still fails
    -- closed independently.
    local identityToken, identityTransportSessionId, identityTransportSessionEpochPart =
        plaintext:match('^v9|([%w]+)|([0-9a-f]+)|(%d+)|')
    local identityTransportSessionEpoch = tonumber(identityTransportSessionEpochPart)
    if not WailsSessionSecurityPrivate.matchesCurrentPublicSession(
        src,
        identityToken,
        identityTransportSessionId,
        identityTransportSessionEpoch
    ) then
        return
    end
    if not allowRequest(src, 'heartbeat') then
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nHeartbeat packet rate exceeded.\nPlease reconnect.'
        )
    end
    if type(tag) ~= 'string'
        or #tag ~= 32
        or tag:match('^[0-9a-f]+$') == nil
    then
        logMalformedHeartbeatPacket(src, 'argument-shape', plaintext, tag)
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nMalformed client heartbeat packet.\nPlease reconnect.'
        )
    end

    -- Current protocol only. Accepting legacy shapes here would let a caller with the
    -- current session's one-time heartbeat keys deliberately omit the protection-thread witnesses.
    -- Parse/shape-check before authentication only to select the position-indexed one-time key;
    -- nothing is trusted or acted on until the Poly1305 tag matches below.
    local sessionPart, transportSessionIdPart, transportSessionEpochPart,
        bootGeneration, browserGenerationPart, counterPart, tamperCountPart,
        tamperFinding, reportWitness, liveStateCounterPart, clientReadyPart, configRevisionPart,
        configFingerprintPart, proofRevisionPart, proofEnabledPart, nativeWatchRevisionPart,
        nativeWatchEnabledPart, nativeWatchPulsePart, heartbeatPulsePart, chunkPulsePart, globalPulsePart,
        nativeExecPulsePart, crossCheckPulsePart, gameplayPulsePart, gameplayDecisionPulsePart,
        devModePart =
        plaintext:match(
            '^v9|([%w]+)|([0-9a-f]+)|(%d+)|([%w]+)|([0-9a-f%-]+)|(%d+)|(%d+)|([^|]*)|([^|]*)|(%d+)|([01])|'
                .. '(%d+)|(%d+:%d+)|(%d+)|([01])|(%d+)|([01])|(%d+)|'
                .. '(%d+)|(%d+)|(%d+)|(%d+)|(%d+)|(%d+)|(%d+)|([01])$'
        )
    local transportSessionEpoch = tonumber(transportSessionEpochPart)
    local counter = tonumber(counterPart)
    local tamperCount = tonumber(tamperCountPart)
    local liveStateCounter = tonumber(liveStateCounterPart)
    local clientReadyWitness = clientReadyPart == '1'
    local configRevision = tonumber(configRevisionPart)
    local proofRevision = tonumber(proofRevisionPart)
    local proofEnabled = proofEnabledPart == '1'
    local nativeWatchRevision = tonumber(nativeWatchRevisionPart)
    local nativeWatchEnabled = nativeWatchEnabledPart == '1'
    local nativeWatchPulse = tonumber(nativeWatchPulsePart)
    local heartbeatPulse = tonumber(heartbeatPulsePart)
    local chunkPulse = tonumber(chunkPulsePart)
    local globalPulse = tonumber(globalPulsePart)
    local nativeExecPulse = tonumber(nativeExecPulsePart)
    local crossCheckPulse = tonumber(crossCheckPulsePart)
    local gameplayPulse = tonumber(gameplayPulsePart)
    local gameplayDecisionPulse = tonumber(gameplayDecisionPulsePart)
    local clientDevMode = devModePart == '1'
    local browserGeneration = browserGenerationPart ~= '-' and browserGenerationPart or nil
    if type(sessionPart) ~= 'string'
        or #sessionPart ~= 32
        or sessionPart ~= identityToken
        or transportSessionIdPart ~= identityTransportSessionId
        or transportSessionEpoch ~= identityTransportSessionEpoch
        or not WailsSessionSecurityPrivate.validClientBootGeneration(bootGeneration)
        or not WailsSessionSecurityPrivate.validBrowserGeneration(browserGeneration)
        or not counter
        or counter ~= math.floor(counter)
        or counter < 1
        or not tamperCount
        or tamperCount ~= math.floor(tamperCount)
        or not liveStateCounter
        or liveStateCounter ~= math.floor(liveStateCounter)
        or liveStateCounter < 0
        or liveStateCounter > HEARTBEAT_SECURITY_PULSE_MAX
        or not configRevision
        or configRevision ~= math.floor(configRevision)
        or configRevision < 1
        or configRevision > HEARTBEAT_SECURITY_PULSE_MAX
        or type(configFingerprintPart) ~= 'string'
        or #configFingerprintPart < 3
        or #configFingerprintPart > 21
        or configFingerprintPart:match('^%d+:%d+$') == nil
        or not proofRevision
        or proofRevision ~= math.floor(proofRevision)
        or proofRevision < 1
        or proofRevision > HEARTBEAT_SECURITY_PULSE_MAX
        or not nativeWatchRevision
        or nativeWatchRevision ~= math.floor(nativeWatchRevision)
        or nativeWatchRevision < 0
        or nativeWatchRevision > HEARTBEAT_SECURITY_PULSE_MAX
        or not isValidHeartbeatSecurityPulse(nativeWatchPulse)
        or not isValidHeartbeatSecurityPulse(heartbeatPulse)
        or not isValidHeartbeatSecurityPulse(chunkPulse)
        or not isValidHeartbeatSecurityPulse(globalPulse)
        or not isValidHeartbeatSecurityPulse(nativeExecPulse)
        or not isValidHeartbeatSecurityPulse(crossCheckPulse)
        or not isValidHeartbeatSecurityPulse(gameplayPulse)
        or not isValidHeartbeatSecurityPulse(gameplayDecisionPulse)
        or tamperCount < 0
        or tamperCount > 16
        or #tamperFinding > 160
        or tamperFinding:find('[^%w%._:,%-?]')
        or type(reportWitness) ~= 'string'
        or #reportWitness > 180
        or (tamperCount == 0 and tamperFinding ~= '-')
        or (tamperCount > 0 and tamperFinding == '-')
    then
        logMalformedHeartbeatPacket(src, 'plaintext-shape', plaintext, tag)
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nMalformed client heartbeat packet.\nPlease reconnect.'
        )
    end

    local key = heartbeatKeyForCounter(src, counter)
    if not key then
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nClient heartbeat key sequence is invalid.\nPlease reconnect.'
        )
    end

    -- Keep the Cfx boundary text-only: both client and server compare strict lowercase hex.
    local tagOk, expectedTag = pcall(poly1305Mac, plaintext, key)
    expectedTag = tagOk and WailsSessionSecurityPrivate.bytesToHex(expectedTag) or nil
    if not expectedTag or expectedTag ~= tag then
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nClient heartbeat authentication failed.\nPlease reconnect.'
        )
    end

    local boundBootGeneration = WailsSessionSecurityPrivate.clientBootGenerations[src]
    if not boundBootGeneration then
        WailsSessionSecurityPrivate.clientBootGenerations[src] = bootGeneration
    elseif boundBootGeneration ~= bootGeneration then
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nClient resource generation changed.\nPlease reconnect.'
        )
    end
    local boundBrowserGeneration = WailsSessionSecurityPrivate.clientBrowserGenerations[src]
    if browserGeneration then
        if not boundBrowserGeneration then
            -- Covers the narrow ordering race where this authenticated heartbeat arrives before
            -- the initial capability-binding requestInit event.
            WailsSessionSecurityPrivate.clientBrowserGenerations[src] = browserGeneration
        elseif boundBrowserGeneration ~= browserGeneration then
            return WailsSessionSecurityPrivate.disconnectClientSession(
                src,
                '[WailsAC]\nClient browser generation changed.\nPlease reconnect.'
            )
        end
    elseif boundBrowserGeneration then
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nClient browser generation regressed.\nPlease reconnect.'
        )
    end

    local lastCounter = heartbeatCounters[src]
    if not lastCounter or counter <= lastCounter then
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nClient heartbeat replayed or arrived out of order.\nPlease reconnect.'
        )
    end

    -- A valid one-time key authenticates a counter, but it does not by itself make an arbitrarily
    -- large jump plausible. Bound the advance by elapsed server time plus a small jitter allowance;
    -- this closes the old "harvest one fresh key, then jump straight to a far-future counter"
    -- shortcut without punishing a few ordinary lost/delayed heartbeat packets. The first packet is
    -- capped separately because there is no prior timestamp to derive a time budget from.
    local counterAdvance = counter - lastCounter
    local acceptedTimer = GetGameTimer()
    local lastCounterAt = heartbeatLastCounterAt[src]
    local maxCounterAdvance = HEARTBEAT_COUNTER_INITIAL_MAX
    if lastCounterAt then
        local elapsed = WailsSessionSecurityPrivate.timerElapsed(acceptedTimer, lastCounterAt)
        maxCounterAdvance = math.max(
            1,
            math.floor(elapsed / HEARTBEAT_SEND_INTERVAL_MS) + HEARTBEAT_COUNTER_JUMP_SLACK
        )
    else
        local heartbeatBatch = heartbeatKeyBatches[src]
        local elapsedSinceIssue = heartbeatBatch and heartbeatBatch.issuedAt
            and WailsSessionSecurityPrivate.timerElapsed(acceptedTimer, heartbeatBatch.issuedAt)
            or 0
        maxCounterAdvance = math.max(
            HEARTBEAT_COUNTER_INITIAL_MAX,
            math.floor(elapsedSinceIssue / HEARTBEAT_SEND_INTERVAL_MS) + HEARTBEAT_COUNTER_JUMP_SLACK
        )
        maxCounterAdvance = math.min(
            maxCounterAdvance,
            HEARTBEAT_COUNTER_INITIAL_MAX
                + math.floor(HEARTBEAT_FIRST_MISS_GRACE_MS / HEARTBEAT_SEND_INTERVAL_MS)
        )
    end
    if counterAdvance > maxCounterAdvance then
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nClient heartbeat counter jumped outside its time window.\nPlease reconnect.'
        )
    end

    -- Dev mode is server-owned: the client receives it in the authenticated wails:init envelope and
    -- in every wails:detection-config:update, and does nothing but mirror it. It is NOT a boot
    -- constant - it is an admin-only RuntimeLicenseSettings entry, so staff flipping it in the
    -- Panel changes it underneath already-connected players. Compare it only against a client that
    -- reports the current policy revision, exactly like the config fingerprint and the evidence /
    -- native-watch witnesses beside it: a lagging client is sent the new value and isolated by the
    -- policy-lag block further down, and converges on its next heartbeat. Enforcing this
    -- unconditionally against a durable ban made one Panel toggle ban every player who happened to
    -- be online, which is why a disagreement here reconnects rather than banning - a valid MAC
    -- proves the packet belongs to this session, never why the two values differ.
    if configRevision == WailsSessionSecurityPrivate.detectionConfigRevision
        and clientDevMode ~= DEV
    then
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nClient diagnostics policy mismatched.\nPlease reconnect.'
        )
    end

    local pulseOk, pulseFailure, pulseLabel, securityPulsesReady = validateHeartbeatSecurityPulses(src, acceptedTimer, {
        heartbeat = heartbeatPulse,
        chunk = chunkPulse,
        global = globalPulse,
        nativeExec = nativeExecPulse,
        crossCheck = crossCheckPulse,
        gameplay = gameplayPulse,
        gameplayDecision = gameplayDecisionPulse,
    })
    if not pulseOk then
        -- A valid MAC proves the packet belongs to this session, not why a pulse regressed/stalled.
        -- Artifact rollout, server-side baseline loss and a stopped client thread are deliberately
        -- handled by the same fail-closed reconnect policy; none is durable player-ban evidence.
        WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            ('[WailsAC]\nClient protection watchdog became invalid (%s: %s).\nPlease reconnect.'):format(
                pulseLabel,
                pulseFailure
            )
        )
        return
    end

    local expectedNativeWatchRevision =
        (Wails.NativeWatch and Wails.NativeWatch.revisions and Wails.NativeWatch.revisions[src]) or 0
    local expectedNativeWatchEnabled = Wails.NativeWatch ~= nil
        and Wails.NativeWatch.active ~= nil
        and Wails.NativeWatch.active[src] == true
    local nativeWatchPulseOk, nativeWatchPulseFailure = validateNativeWatchPulse(
        src,
        acceptedTimer,
        nativeWatchRevision,
        nativeWatchEnabled,
        nativeWatchPulse,
        expectedNativeWatchRevision,
        expectedNativeWatchEnabled
    )
    if not nativeWatchPulseOk then
        WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            ('[WailsAC]\nClient native-watch protection became invalid (%s).\nPlease reconnect.'):format(
                nativeWatchPulseFailure
            )
        )
        return
    end

    local livenessState = getCrossChannelLiveness(src)
    if livenessState.clientReadyConfirmed and not clientReadyWitness then
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nClient protection readiness regressed.\nPlease reconnect.'
        )
    end
    if clientReadyWitness
        and (not livenessState.clientReadyIssued
            or livenessState.heartbeatTotal < REQUIRED_HEARTBEAT_SUCCESSES
            or not livenessState.liveStateEstablished
            or not securityPulsesReady)
    then
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nClient protection readiness was out of sequence.\nPlease reconnect.'
        )
    end

    if configRevision > WailsSessionSecurityPrivate.detectionConfigRevision
        or proofRevision > WailsSessionSecurityPrivate.gameplayProofRevision
        or nativeWatchRevision > expectedNativeWatchRevision
    then
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nClient protection policy revision is invalid.\nPlease reconnect.'
        )
    end
    if configRevision == WailsSessionSecurityPrivate.detectionConfigRevision
        and configFingerprintPart ~= WailsSessionSecurityPrivate.cachedDetectionConfigFingerprint(
            detectionConfig,
            WailsSessionSecurityPrivate.legacyDetectionPolicy,
            WailsSessionSecurityPrivate.detectionConfigRevision
        )
    then
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nClient protection policy fingerprint mismatched.\nPlease reconnect.'
        )
    end
    if proofRevision == WailsSessionSecurityPrivate.gameplayProofRevision
        and proofEnabled ~= gameplayProofEnabled
    then
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nClient evidence policy mismatched.\nPlease reconnect.'
        )
    end
    if nativeWatchRevision == expectedNativeWatchRevision
        and nativeWatchEnabled ~= expectedNativeWatchEnabled
    then
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nClient native-watch policy mismatched.\nPlease reconnect.'
        )
    end
    local policyCurrent = configRevision == WailsSessionSecurityPrivate.detectionConfigRevision
        and proofRevision == WailsSessionSecurityPrivate.gameplayProofRevision
        and nativeWatchRevision == expectedNativeWatchRevision
        and nativeWatchEnabled == expectedNativeWatchEnabled
    local heartbeatBatch = heartbeatKeyBatches[src]
    if not policyCurrent then
        -- Reset the grace budget only when the SERVER'S expected policy changes. Keying this by
        -- client-reported stale values let a MAC-capable client alternate two old revisions and
        -- keep policyLagCount at one forever. They remained isolated, but the bounded fail-closed
        -- deadline itself was bypassable.
        local policyLagKey = tostring(WailsSessionSecurityPrivate.detectionConfigRevision)
            .. ':' .. tostring(WailsSessionSecurityPrivate.gameplayProofRevision)
            .. ':' .. tostring(expectedNativeWatchRevision)
            .. ':' .. tostring(expectedNativeWatchEnabled)
        if heartbeatBatch.policyLagKey ~= policyLagKey then
            heartbeatBatch.policyLagKey = policyLagKey
            heartbeatBatch.policyLagCount = 0
        end
        heartbeatBatch.policyLagCount = (heartbeatBatch.policyLagCount or 0) + 1
        if configRevision < WailsSessionSecurityPrivate.detectionConfigRevision then
            WailsSessionSecurityPrivate.pushDetectionConfig(src)
        end
        if proofRevision < WailsSessionSecurityPrivate.gameplayProofRevision then
            WailsSessionSecurityPrivate.pushGameplayProof(src)
        end
        if nativeWatchRevision < expectedNativeWatchRevision
            and Wails.NativeWatch
            and Wails.NativeWatch.pushState
        then
            Wails.NativeWatch.pushState(src)
        end
        if not heartbeatContainment.isolate(src) then
            return WailsSessionSecurityPrivate.disconnectClientSession(
                src,
                '[WailsAC]\nClient policy isolation failed.\nPlease reconnect.'
            )
        end
        if heartbeatBatch.policyLagCount >= 5 then
            return WailsSessionSecurityPrivate.disconnectClientSession(
                src,
                '[WailsAC]\nClient protection policy did not synchronize.\nPlease reconnect.'
            )
        end
    else
        heartbeatBatch.policyLagKey = nil
        heartbeatBatch.policyLagCount = nil
    end

    heartbeatCounters[src] = counter
    heartbeatLastCounterAt[src] = acceptedTimer
    local acceptedAt = acceptedTimer
    heartbeatLastSeenAt[src] = acceptedAt
    local usedKeyIndex = heartbeatBatch and (counter - heartbeatBatch.startCounter) or 0
    if heartbeatBatch and usedKeyIndex >= 256 then
        local remainingKeys = {}
        for i = usedKeyIndex + 1, #heartbeatBatch.keys do
            remainingKeys[#remainingKeys + 1] = heartbeatBatch.keys[i]
        end
        heartbeatBatch.keys = remainingKeys
        heartbeatBatch.startCounter = counter
    end
    maybeRefillHeartbeatKeys(src, heartbeatBatch, counter)

    -- Authenticated findings are terminal for this packet. Enforce them before ANY liveness
    -- containment can be restored: otherwise a ready player whose heartbeat was already isolated
    -- briefly re-entered their original routing bucket before reportAndBanPlayer established the
    -- stronger ban isolation. There is no yield in that path today, but fail-closed ordering keeps a
    -- future await/error from turning that implementation detail into an uncontained window.
    if tamperCount > 0 then
        return WailsSessionSecurityPrivate.enforceAuthenticatedClientTamper(
            src,
            tamperFinding,
            ('heartbeat/%d'):format(tamperCount)
        )
    end
    if not handleHeartbeatDetectionReportWitness(src, reportWitness) then
        return
    end

    -- A real accepted heartbeat always wins over a pending timeout probe. Its browser-side
    -- messages are no longer relevant and can never produce a late ban for an already-recovered
    -- client.
    heartbeatWebrtcProbes[src] = nil
    heartbeatMissPending[src] = nil
    -- Containment starts on the first stale-heartbeat observation, before the confirmation pass
    -- decides whether a reconnect is necessary. Liveness ambiguity is never durable ban evidence.
    -- An accepted authenticated heartbeat is the only path that releases this isolation.
    if policyCurrent and not heartbeatContainment.restore(src) then
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nClient protection isolation could not be released.\nPlease reconnect.'
        )
    end

    WailsSessionSecurityPrivate.noteBootstrapWatchdogTick(acceptedAt)
    local schedulerGraceActive =
        WailsSessionSecurityPrivate.isHeartbeatSchedulerGraceActive(acceptedAt)
    if noteAcceptedHeartbeat(
        src,
        acceptedAt,
        clientReadyWitness,
        securityPulsesReady,
        policyCurrent,
        schedulerGraceActive
    ) then
        -- Cross-lane asymmetry proves a broken protection lane, not why it broke. Contain and
        -- reconnect; reserve permanent bans for authenticated tamper findings/regressions.
        WailsSessionSecurityPrivate.logProtectionChannelDesync(
            src,
            'heartbeat_active_live_state_stale',
            ('confirmations=%d stale_ms=%d'):format(
                livenessState.heartbeatSuccessesSinceLiveState,
                WailsSessionSecurityPrivate.timerElapsed(acceptedAt, livenessState.lastLiveStateAt)
            )
        )
        return WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC] Client protection channels desynchronized. Please reconnect.'
        )
    end

    if liveStateCounter then
        heartbeatLiveStateCounters[src] = liveStateCounter
        local acceptedLiveStateCounter = secureLiveStateCounters[src]
        local sustainedCounterLead, counterLead =
            WailsSessionSecurityPrivate.noteLiveStateCounterLead(
            livenessState,
            acceptedAt,
            acceptedLiveStateCounter,
            liveStateCounter,
            schedulerGraceActive
        )
        if sustainedCounterLead then
            -- live_state and heartbeat use independent encrypted Cfx event lanes. A large lead is
            -- meaningful only after a sustained confirmation run. Keep the player contained and
            -- force a completely fresh session; permanent bans remain reserved for allowlisted,
            -- authenticated post-baseline runtime mutations.
            WailsSessionSecurityPrivate.logProtectionChannelDesync(
                src,
                'live_state_counter_lead',
                ('lead=%d confirmations=%d duration_ms=%d'):format(
                    counterLead,
                    livenessState.counterLeadConfirmations,
                    WailsSessionSecurityPrivate.timerElapsed(
                        acceptedAt,
                        livenessState.counterLeadFirstAt
                    )
                )
            )
            WailsSessionSecurityPrivate.disconnectClientSession(
                src,
                '[WailsAC] Client protection channels desynchronized. Please reconnect.'
            )
            return
        end
    else
        livenessState.counterLeadConfirmations = 0
        livenessState.counterLeadFirstAt = 0
    end

    -- Release only after the client has MAC-confirmed the repeated ready event. That state also
    -- requires both authenticated client lanes and all protection-thread pulses to have advanced.
    if livenessState.clientReadyConfirmed and policyCurrent then
        local state = transportWatch[src]
        if state and state.spawnIsolation then
            local releasedBucket = tonumber(state.spawnIsolation.soloBucket) or -1
            if not restorePlayerFromSoloSession(src, state.spawnIsolation) then
                return WailsSessionSecurityPrivate.disconnectClientSession(
                    src,
                    '[WailsAC]\nClient bootstrap isolation could not be released.\nPlease reconnect.'
                )
            end
            state.spawnIsolation = nil
            -- The player is in their real routing bucket from here on; let the toast finish and
            -- close. Cosmetic, and deliberately after the release actually succeeded above.
            -- `admitted` is deliberately independent of the cosmetic phase: with connection logs
            -- disabled the phase is 'hidden' at both sends, so the client cannot tell the release
            -- from the loading notice by phase alone. The weapon inventory baseline waits on this
            -- flag, and it is only correct here - after restorePlayerFromSoloSession succeeded.
            sendSecureControl(src, 'session_gate', {
                phase = Wails.RuntimeSettings.WailsConnectionLogs == false and 'hidden' or 'admitted',
                admitted = true,
            })
            WailsSessionSecurityPrivate.admittedAt[src] = acceptedAt
            WailsSessionSecurityPrivate.logBootstrapStage(
                src,
                state,
                'bucket_released',
                ('bucket=%d total_ms=%d hitch_grace_used_ms=%d'):format(
                    releasedBucket,
                    WailsSessionSecurityPrivate.timerElapsed(
                        acceptedAt,
                        tonumber(state.bootstrapStartedAt) or acceptedAt
                    ),
                    tonumber(state.bootstrapHitchGraceUsedMs) or 0
                )
            )
        end
    end

end)
end

-- Heartbeat loss is reconnect-only and never durable ban evidence. Isolation still starts on the
-- first stale observation, but a kick now needs five consecutive monitor confirmations (normally
-- about 12-15 seconds total). Before judging any client, the watchdog measures its OWN scheduling
-- interval: if FXServer delayed this thread, the affected interval is discarded and a bounded
-- grace window clears accumulated suspicion. This preserves early containment without treating
-- the server's own hitch as proof against a player.
CreateThread(function()
    while true do
        Wait(CLIENT_HEARTBEAT_CHECK_INTERVAL_MS)
        local now = GetGameTimer()
        local schedulerGraceActive, monitorElapsed =
            WailsSessionSecurityPrivate.noteHeartbeatMonitorTick(now)
        if monitorElapsed > WailsSessionSecurityPrivate.heartbeatMonitorHitchThresholdMs then
            logDev(('heartbeat monitor scheduler hitch: elapsed_ms=%d grace_ms=%d'):format(
                monitorElapsed,
                WailsSessionSecurityPrivate.heartbeatMonitorHitchGraceMs
            ))
        end
        for src, lastSeenAt in pairs(heartbeatLastSeenAt) do
            local checkOk, checkError = pcall(function()
            if schedulerGraceActive then
                heartbeatMissPending[src] = nil
            elseif WailsSessionSecurityPrivate.timerElapsed(now, lastSeenAt)
                > CLIENT_HEARTBEAT_MISS_THRESHOLD_MS
            then
                local pending = heartbeatMissPending[src]
                if type(pending) ~= 'table' or pending.lastSeenAt ~= lastSeenAt then
                    pending = { lastSeenAt = lastSeenAt, confirmations = 1 }
                    heartbeatMissPending[src] = pending
                    -- Contain on the first stale observation. A genuine subsequent authenticated
                    -- heartbeat clears this record and restores the original routing bucket.
                    if not heartbeatContainment.isolate(src) then
                        WailsSessionSecurityPrivate.disconnectClientSession(
                            src,
                            '[WailsAC]\nHeartbeat containment failed.\nPlease reconnect.'
                        )
                    end
                else
                    pending.confirmations = math.min(
                        WailsSessionSecurityPrivate.heartbeatMissConfirmations,
                        (tonumber(pending.confirmations) or 1) + 1
                    )
                end

                if pending.confirmations >= WailsSessionSecurityPrivate.heartbeatMissConfirmations then
                    heartbeatMissPending[src] = nil
                    heartbeatWebrtcProbes[src] = nil
                    heartbeatLastSeenAt[src] = nil
                    local liveStateStillActive = didLiveStateOutliveHeartbeat(src, lastSeenAt, now)
                    WailsSessionSecurityPrivate.logProtectionChannelDesync(
                        src,
                        liveStateStillActive
                            and 'heartbeat_stale_live_state_active'
                            or 'heartbeat_stale_all_channels',
                        ('confirmations=%d stale_ms=%d monitor_ms=%d'):format(
                            pending.confirmations,
                            WailsSessionSecurityPrivate.timerElapsed(now, lastSeenAt),
                            monitorElapsed
                        )
                    )
                    WailsSessionSecurityPrivate.disconnectClientSession(
                        src,
                        liveStateStillActive
                            and '[WailsAC]\nClient protection channels desynchronized.\nPlease reconnect.'
                            or '[WailsAC]\nHeartbeat timed out.\nPlease reconnect.'
                    )
                end
            else
                heartbeatMissPending[src] = nil
                -- A fresh heartbeat is not necessarily a CURRENT-policy heartbeat. The v9 handler
                -- deliberately isolates stale detection/proof/native-watch revisions and keeps a
                -- bounded resend budget in this batch. Restoring solely because lastSeenAt is fresh
                -- used to undo that policy isolation between every heartbeat, leaving repeated
                -- normal-bucket windows until policyLagCount finally disconnected the client.
                local heartbeatBatch = heartbeatKeyBatches[src]
                local policyLagActive = heartbeatBatch ~= nil
                    and heartbeatBatch.policyLagCount ~= nil
                if not policyLagActive and not heartbeatContainment.restore(src) then
                    WailsSessionSecurityPrivate.disconnectClientSession(
                        src,
                        '[WailsAC]\nHeartbeat containment could not be released.\nPlease reconnect.'
                    )
                end
            end
            end)
            if not checkOk then
                logPlayerWarn(src, ('Heartbeat monitor recovered from an internal check error: %s'):format(
                    tostring(checkError):sub(1, 160)
                ))
            end
        end
    end
end)

WailsSessionSecurityPrivate.retryableEvidenceTransportFaults = {
    -- Latent Cfx event reassembly can redeliver a completed frame around a connection hitch. The
    -- replay window has already rejected it, so retrying the bounded capture accepts no duplicate
    -- command and grants no additional authority.
    replay = true,
    -- These are delivery/backpressure observations rather than authenticated semantic faults. A
    -- capture owns at most two attempts; repeating the condition still reaches the durable ban.
    frame_rate_exceeded = true,
    message_kind_rate_exceeded = true,
}

AddEventHandler('wails:transport:v2:violation', function(
    capability,
    src,
    reason,
    detail,
    authenticated,
    transportSessionId,
    transportSessionEpoch
)
    if not guardInternalEvent(capability, 'wails:transport:v2:violation') then return end
    src = tonumber(src)
    if not src or GetPlayerName(src) == nil then return end
    local state = transportWatch[src]
    if not state or state.banning then return end
    if transportSessionId ~= state.transportSessionId
        or transportSessionEpoch ~= state.transportSessionEpoch
        or state.connectionEpoch ~= WailsSessionSecurityPrivate.connectionEpochs[src]
    then
        logPlayerDev(src, 'ignored stale secure-transport violation for a replaced connection')
        return
    end
    logPlayerDev(src, ('secure transport violation src=%s reason=%s detail=%s authenticated=%s'):format(
        src,
        tostring(reason),
        tostring(detail),
        tostring(authenticated == true)
    ))
    local pendingCapture = pendingEvidenceCaptures[src]
    if pendingCapture
        and WailsSessionSecurityPrivate.retryableEvidenceTransportFaults[reason] == true
        and type(WailsSessionSecurityPrivate.failEvidenceCapture) == 'function'
        and WailsSessionSecurityPrivate.failEvidenceCapture(
            src,
            pendingCapture,
            'retryable secure transport fault: ' .. tostring(reason),
            true
        )
    then
        logPlayerWarn(src, ('Evidence transport will retry after %s for %s.'):format(
            WailsSessionSecurityPrivate.boundedPublicDiagnostic(reason, 64),
            tostring(src)
        ))
        return
    end
    -- Authentication proves only which session produced these bytes. It does not prove why a
    -- schema/type/size mismatch happened: mixed rollout artifacts and legitimate queue regressions
    -- produce the same observation. Every transport parser/rate/format fault therefore replaces
    -- the session; permanent enforcement is reserved for a separately validated tamper witness.
    disconnectForTransportProtocolFault(
        src,
        state,
        ('%s (authenticated=%s)'):format(tostring(reason), tostring(authenticated == true))
    )
end)

-- Every challenge and every real report uses the same opaque AES-GCM carrier lanes. A hook at the
-- TriggerServerEvent layer cannot allow heartbeat traffic while identifying reportDetection by
-- name, because the message kind exists only inside the authenticated ciphertext.
CreateThread(function()
    -- How often this loop sweeps GetPlayers() for players it has no session for yet. Ten times
    -- slower than the loop itself; see the comment at the scan for why that costs nothing.
    --
    -- Declared inside the thread body rather than at chunk scope on purpose: this file's main
    -- function is at its 200-local ceiling, and adding one more top-level local is not a lint
    -- warning here, it stops the whole resource from loading (AGENTS.md, trap 1 - it failed exactly
    -- that way when this was written at chunk scope first).
    local LATE_INIT_SCAN_INTERVAL_MS = 1000
    local lateInitScanAt = 0
    while true do
        Wait(TRANSPORT_LOOP_INTERVAL_MS)
        local now = GetGameTimer()
        WailsSessionSecurityPrivate.noteBootstrapWatchdogTick(now)

        if not protectionGateOpen then
            -- An ingress outage is not evidence of a compromised client. Grant a fresh bootstrap
            -- window so reconnecting the protection service cannot create false bans from the
            -- initDeadline check below. A not-yet-spawned player is left alone here: they're still
            -- on the generous spawn-wait fallback bound (see newTransportWatchState).
            for _, state in pairs(transportWatch) do
                if state.spawned and not state.ready then
                    state.initDeadline = now + TRANSPORT_INIT_TIMEOUT_MS
                end
            end
        else
            -- Covers resource restarts: playerJoining does not fire again for players who were
            -- already connected when Wails restarted, so the server proactively initializes them.
            --
            -- Deliberately NOT on the 100ms cadence of the loop around it. GetPlayers() allocates a
            -- fresh table and a fresh source STRING per connected player on every call, so at ten
            -- calls a second on 64 slots this was roughly 640 short-lived strings and 10 tables per
            -- second, plus a tonumber and a table lookup each - to catch a condition that arises
            -- exactly twice in a server's life: at a player's join, and once for everyone already
            -- connected when the resource restarts.
            --
            -- The deadline checks below stay at 100ms; they are the fail-closed part and their
            -- latency matters. This scan does not: sendClientInit only brings forward an
            -- initialization that is due anyway, and every timeout it feeds is measured in seconds
            -- to minutes, so a second of extra latency is invisible to it. The restart case is
            -- still covered because this keeps running on a timer rather than being replaced by a
            -- playerJoining handler - a player already connected at restart never fires that event,
            -- which is the whole reason this scan exists.
            if WailsSessionSecurityPrivate.timerReached(now, lateInitScanAt) then
                lateInitScanAt = now + LATE_INIT_SCAN_INTERVAL_MS
                for _, playerId in ipairs(GetPlayers()) do
                    local src = tonumber(playerId)
                    if src and not sessionTokens[src] then
                        sendClientInit(src, true)
                    end
                end
            end

            for src in pairs(sessionTokens) do
                if GetPlayerName(src) == nil then
                    sessionTokens[src] = nil
                    transportWatch[src] = nil
                    ingress():wailsTransportDestroySession(src)
                else
                    local state = transportWatch[src]
                    if not state then
                        state = newTransportWatchState(src)
                        transportWatch[src] = state
                    end

                    if not state.banning and not state.ready and not state.spawned then
                        markSpawnedIfMoved(src, state, now)
                    end

                    local liveness = crossChannelLiveness[src]
                    if not state.banning and not WailsSessionSecurityPrivate.reassertBootstrapIsolation(src, state, now) then
                        state.banning = true
                        DropPlayer(src, '[WailsAC]\nClient protection isolation could not be reasserted. Please reconnect.')
                    end

                    -- A client that never completed WebCrypto/NUI bootstrap is unprotected, but it
                    -- is not evidence of cheating: CEF compatibility or a startup race can cause the
                    -- same symptom. Fail closed by disconnecting, never by recording a ban. Once
                    -- transport_ready was received, the client heartbeat above owns ongoing
                    -- liveness - this branch's only remaining job is the one-shot bootstrap gate.
                    -- Retry window widened to 150s (owner's call, 2026-08-29). Bootstrap was
                    -- being cut off at 60s while a perfectly healthy join on a content-heavy
                    -- server was still measuring ~30s just to reach ready_confirmed - far too
                    -- little headroom. The player keeps trying inside a strict solo bucket the
                    -- whole time, so a long window costs containment nothing; it only decides how
                    -- long a slow client is given before it is told to reconnect.
                    if not state.banning
                        and not state.ready
                        and WailsSessionSecurityPrivate.timerReached(now, state.initDeadline)
                    then
                        state.banning = true
                        logPlayerDev(src, 'transport bootstrap never completed; disconnecting')
                        DropPlayer(src, '[WailsAC]\nHeartbeat could not start (2).\nPlease reconnect.')
                    end

                    -- Deliberately NOT nested under "not state.ready" above: state.ready (the
                    -- encrypted transport) can flip true well before state.spawned does on a
                    -- content-heavy server, and a stalled heartbeat must still be caught either way.
                    -- Kick, not ban - a client that never gets its first heartbeat through within the
                    -- grace window is not distinguishable from an ordinary bootstrap failure.
                    -- Same widened window. Keep the player contained through DropPlayer:
                    -- restoring the bucket first created a short normal-bucket gap at the exact
                    -- fail-close boundary.
                    if not state.banning
                        and (not liveness or not liveness.clientReadyConfirmed)
                        and WailsSessionSecurityPrivate.timerReached(now, state.heartbeatDeadline)
                    then
                        state.banning = true
                        logPlayerDev(src, 'client readiness never confirmed; disconnecting')
                        DropPlayer(src, '[WailsAC]\nClient protection did not become ready.\nPlease reconnect.')
                    end
                end
            end
        end
    end
end)

-- Browser-side WebCrypto initialization failures are compatibility/startup failures, not proof of
-- tampering. This diagnostic path only allows a client to disconnect itself; suppressing it does
-- not bypass protection because the server-owned initDeadline above independently fails closed.
RegisterNetEvent('wails:transportInitFailed')
AddEventHandler('wails:transportInitFailed', function(
    code,
    detail,
    token,
    transportSessionId,
    transportSessionEpoch
)
    local src = source
    local state = transportWatch[src]
    if not WailsSessionSecurityPrivate.matchesCurrentPublicSession(
        src,
        token,
        transportSessionId,
        transportSessionEpoch
    ) or state.ready then
        return
    end
    logPlayerWarn(src, ('Secure client transport failed to initialize for %s: %s (%s)'):format(
        tostring(src),
        WailsSessionSecurityPrivate.boundedPublicDiagnostic(code, 96),
        WailsSessionSecurityPrivate.boundedPublicDiagnostic(detail, 160)
    ))
    WailsSessionSecurityPrivate.disconnectClientSession(
        src,
        '[WailsAC]\nHeartbeat could not start (4).\nPlease reconnect.'
    )
end)

-- Authoritative S2C envelopes are validated again in Lua. A malformed server-originated update is
-- an operational protocol failure, never evidence that the player cheated; the client can only
-- use this event to disconnect itself.
RegisterNetEvent('wails:clientProtocolFailure')
AddEventHandler('wails:clientProtocolFailure', function(
    code,
    detail,
    token,
    transportSessionId,
    transportSessionEpoch
)
    local src = source
    if not WailsSessionSecurityPrivate.matchesCurrentPublicSession(
        src,
        token,
        transportSessionId,
        transportSessionEpoch
    ) then
        return
    end
    logPlayerWarn(src, ('Client rejected an authoritative protection update: %s (%s)'):format(
        WailsSessionSecurityPrivate.boundedPublicDiagnostic(code, 96),
        WailsSessionSecurityPrivate.boundedPublicDiagnostic(detail, 160)
    ))
    WailsSessionSecurityPrivate.disconnectClientSession(
        src,
        '[WailsAC]\nClient protection update failed.\nPlease reconnect.'
    )
end)

-- Automatically installed client hooks may only name the native that just ran. Wails derives the
-- category, binds the observation to this exact authenticated source/session and owns the fixed
-- three-second lifetime. Entity and particle calls become exact one-shot type/hash intents rather
-- than a reusable blanket grant. There is deliberately no client-selected target or duration.
RegisterNetEvent('wails:installedActionObservation')
AddEventHandler('wails:installedActionObservation', function(
    originResource,
    nativeName,
    detail,
    token,
    transportSessionId,
    transportSessionEpoch
)
    local src = source
    if not WailsSessionSecurityPrivate.matchesCurrentPublicSession(
        src,
        token,
        transportSessionId,
        transportSessionEpoch
    ) or type(nativeName) ~= 'string' then
        return
    end
    -- A weapon handover is the one observation whose loss becomes a ban: an attribution that never
    -- arrives leaves a legitimate weapon unattributed. It therefore has its own bucket, so movement,
    -- appearance and health chatter from the same player cannot use up the shared 'installed' one
    -- first, and every refusal is visible in the player's dev log instead of vanishing silently.
    local weaponHandover = nativeName == 'GiveWeaponToPed' or nativeName == 'GiveDelayedWeaponToPed'
    if not allowRequest(src, weaponHandover and 'installedweapon' or 'installed') then
        if weaponHandover then logPlayerDev(src, 'weapon handover observation refused: rate limit') end
        return
    end
    if not WailsSessionSecurityPrivate.isInstalledIntegrationResource(originResource) then
        if weaponHandover then
            logPlayerDev(src, ('weapon handover observation refused: %s is not an integrated resource (manifest marker, resource state or IgnoredScripts)'):format(
                type(originResource) == 'string' and originResource:sub(1, 64):gsub('[^%w_.%-]', '?') or 'unknown'
            ))
        end
        return
    end
    local action = WailsSessionSecurityPrivate.installedActionNativeCategories[nativeName]
    if type(action) ~= 'string' then return end
    -- This event originates on a player-controlled client. A metadata marker proves only that the
    -- named resource is installed; it does not prove that its wrapped native actually ran. Keep
    -- the validated message as bounded telemetry, but never turn it into an action grant,
    -- persistent exception or entity intent. Authoritative integrations use the server-side
    -- ObserveInstalledAction/GrantPlayerAction exports, whose invoking resource is derived inside
    -- the server VM.
    --
    -- The single exception is the movement category, and it is not a grant: it records a bounded,
    -- single-use, budgeted witness that only the server's own OneSync Teleport lane may consume.
    -- Client-side framework teleports have no server-side native call to observe, so without this
    -- the sampler adjudicated every one of them as an ungranted displacement.
    if action == 'movement' then
        WailsSessionSecurityPrivate.recordClientMovementWitness(src, originResource)
    elseif nativeName == 'SetPlayerModel' then
        -- Same exception, same shape, for the same unreachable-grant reason - but keyed on the
        -- exact native, not on its `appearance` category. Six other natives share that category
        -- (SetEntityVisible/SetEntityAlpha/ResetEntityAlpha/SetPedCanRagdoll/... and the plate
        -- setters) and several of them are called constantly by ordinary framework code, so a
        -- category-wide witness would let anything running inside an instrumented resource mint a
        -- steady supply of them. Only a ped model replacement records one, and only the
        -- AntiPedModelChange lane may spend it.
        WailsSessionSecurityPrivate.recordClientAppearanceWitness(src, originResource)
    elseif nativeName == 'GiveWeaponToPed' or nativeName == 'GiveDelayedWeaponToPed' then
        -- Third exception, same unreachable-grant reason, and keyed on the exact native for the
        -- same argument the SetPlayerModel branch makes: the `weapon` category also carries
        -- AddAmmoToPed, SetPedAmmo and RefillAmmoInstantly, which ordinary framework code calls
        -- continuously. Only the two natives that actually hand over a weapon may attribute
        -- one - GiveDelayedWeaponToPed has the same first two parameters and the same meaning
        -- as GiveWeaponToPed, and framework spawn loadouts use it just as often, so leaving it
        -- out made those loadouts unattributable by construction. See
        -- recordClientWeaponWitness for why its budget bounds spam rather than an attacker.
        WailsSessionSecurityPrivate.recordClientWeaponWitness(src, originResource, detail)
    elseif nativeName == 'SetEntityHealth' or nativeName == 'ResurrectPed'
        or nativeName == 'ReviveInjuredPed' or nativeName == 'NetworkResurrectLocalPlayer'
    then
        WailsSessionSecurityPrivate.recordClientHealthRefillWitness(src, originResource, nativeName)
    end
end)

-- Managed client resources must announce the exact outbound event immediately before Cfx queues
-- it. The announcement is bound to the live Wails token + transport identity and can only create a
-- short, resource-scoped intent. The installed server handler consumes that intent before calling
-- the resource callback once the client has confirmed readiness. Before that synchronized switch,
-- shared.lua/js deliberately keep the original bootstrap route live, matching WaveShield.
WailsSessionSecurityPrivate.isInstalledEventProtectionReady = function(src)
    local state = crossChannelLiveness[src]
    return state ~= nil and state.clientReadyConfirmed == true
end

function WailsSessionSecurityPrivate.validInstalledEventPayload(payload)
    return type(payload) == 'table' and payload.valid == true
        and payload.rpcName ~= false
        and type(payload.count) == 'number' and payload.count == math.floor(payload.count)
        and payload.count >= 0 and payload.count <= 32
        and type(payload.bytes) == 'number' and payload.bytes == math.floor(payload.bytes)
        and payload.bytes >= 0 and payload.bytes <= 65536
        and type(payload.depth) == 'number' and payload.depth == math.floor(payload.depth)
        and payload.depth >= 0 and payload.depth <= 6
end

function WailsSessionSecurityPrivate.hasExactInstalledEventOrigin(_, eventName)
    local luaPrefix = 'lua\0' .. eventName .. '\0'
    local jsPrefix = 'js\0' .. eventName .. '\0'
    for _, resource in pairs(WailsSessionSecurityPrivate.sharedInstallerResourceCatalog) do
        if resource.status == 'instrumented' then
            for callsiteKey in pairs(resource.outgoing) do
                if callsiteKey:sub(1, #luaPrefix) == luaPrefix
                    or callsiteKey:sub(1, #jsPrefix) == jsPrefix
                then
                    return true
                end
            end
        end
    end
    return false
end

function WailsSessionSecurityPrivate.allowInstalledEventJoinCompatibility(
    src,
    invokingResource,
    runtimeKind,
    eventName,
    payload
)
    if WailsSessionSecurityPrivate.sharedInstallerAdmissionState ~= 'compatibility_ready'
        or not WailsSessionSecurityPrivate.validInstalledEventPayload(payload)
    then
        return false
    end
    local state = crossChannelLiveness[src]
    if not state or type(state.installedEventCompatibilityUntil) ~= 'number'
        or WailsSessionSecurityPrivate.timerReached(
            GetGameTimer(),
            state.installedEventCompatibilityUntil
        )
    then
        return false
    end
    local rpcName = WailsSessionSecurityPrivate.normalizeInstalledRpcName(payload.rpcName)
    local resource = WailsSessionSecurityPrivate.sharedInstallerResourceCatalog[invokingResource]
    if not resource or resource.status ~= 'instrumented' or resource.exact == true
        or rpcName ~= nil or WailsSessionSecurityPrivate.isCriticalInstalledEventName(eventName)
        or not WailsSessionSecurityPrivate.isStartupInstalledEventName(eventName)
        or WailsSessionSecurityPrivate.hasExactInstalledEventOrigin(runtimeKind, eventName)
    then
        return false
    end
    local allowed = WailsSessionSecurityPrivate.allowInstalledEventPolicy(
        src,
        invokingResource,
        invokingResource,
        eventName,
        nil,
        payload
    )
    return allowed == true
end

-- Auto Clientloader uses one server broker in Wails. Target resources contain only a tiny client
-- bootstrap; the server reads and caches the manifest-declared Lua files centrally. This avoids one
-- Luraph/server VM per managed resource. Small payloads keep the direct path; larger payloads use
-- checksummed 64-KiB chunks, one ordered transfer per player, and acknowledge/resend only missing
-- chunks. Discovery starts after the authenticated Wails session is ready, while each transfer gets
-- its own deadline from the moment it actually begins.
WailsSessionSecurityPrivate.autoClientLoaderBroker = {
    requestEvent = '__wails_clientloader:request',
    chunkAckEvent = '__wails_clientloader:chunk-ack',
    bootstrapEvent = '__wails_clientloader:bootstrap',
    bootstrapAckEvent = '__wails_clientloader:bootstrap-ack',
    failureEvent = '__wails_clientloader:failure',
    successEvent = '__wails_clientloader:success',
    timeoutMs = 80000,
    resendMs = 3000,
    maxFiles = 1024,
    maxPayloadBytes = 200 * 1024 * 1024,
    chunkBytes = 64 * 1024,
    maxChunksPerFile = 4096,
    latentBps = GetConvarInt('wails_clientloader_bps', 4 * 1024 * 1024),
    payloads = {},
    players = {},
}

WailsSessionSecurityPrivate.normalizeAutoClientLoaderResource = function(value)
    if type(value) ~= 'string' or #value < 1 or #value > 128 or value:find('[^%w_.%-]') then
        return nil
    end
    return value
end

WailsSessionSecurityPrivate.autoClientLoaderSafePath = function(value)
    if type(value) ~= 'string'
        or #value < 1
        or #value > 1024
        or value:find('[%z\r\n]')
        or value:sub(1, 1) == '@'
        or value:sub(1, 1) == '/'
        or value:match('^%a:[/\\]')
    then
        return false
    end
    local normalized = value:gsub('\\', '/')
    for segment in normalized:gmatch('[^/]+') do
        if segment == '..' then return false end
    end
    return normalized:lower():sub(-4) == '.lua'
end

WailsSessionSecurityPrivate.autoClientLoaderHash = function(value)
    local hash = 5381
    for index = 1, #value do
        hash = ((hash * 33) + string.byte(value, index)) % 0xFFFFFFFF
    end
    return hash
end

WailsSessionSecurityPrivate.prepareAutoClientLoaderPayload = function(targetResource)
    local cached = WailsSessionSecurityPrivate.autoClientLoaderBroker.payloads[targetResource]
    if cached then return cached end
    if not WailsSessionSecurityPrivate.isAutoClientLoaderResource(targetResource) then
        return nil, 'resource_not_managed'
    end

    local countOk, metadataCount = trustedPcall(
        GetNumResourceMetadata,
        targetResource,
        'clientloader'
    )
    metadataCount = countOk and tonumber(metadataCount) or nil
    if not metadataCount or metadataCount ~= math.floor(metadataCount)
        or metadataCount < 1 or metadataCount > WailsSessionSecurityPrivate.autoClientLoaderBroker.maxFiles
    then
        return nil, 'invalid_metadata_count'
    end

    local payload = {}
    local payloadBytes = 0
    for metadataIndex = 0, metadataCount - 1 do
        local metadataOk, fileName = trustedPcall(
            GetResourceMetadata,
            targetResource,
            'clientloader',
            metadataIndex
        )
        if not metadataOk or not WailsSessionSecurityPrivate.autoClientLoaderSafePath(fileName) then
            return nil, 'invalid_path'
        end
        local readOk, fileCode = trustedPcall(trustedLoadResourceFile, targetResource, fileName)
        if not readOk or type(fileCode) ~= 'string' then
            return nil, 'file_unavailable'
        end
        payloadBytes = payloadBytes + #fileName + #fileCode + 64
        if payloadBytes > WailsSessionSecurityPrivate.autoClientLoaderBroker.maxPayloadBytes then
            return nil, 'payload_too_large'
        end
        payload[#payload + 1] = {
            fileName = fileName,
            fileCode = fileCode,
            checksum = WailsSessionSecurityPrivate.autoClientLoaderHash(fileCode),
        }
    end

    cached = { files = payload, bytes = payloadBytes }
    WailsSessionSecurityPrivate.autoClientLoaderBroker.payloads[targetResource] = cached
    return cached
end

WailsSessionSecurityPrivate.isAutoClientLoaderSessionReady = function(targetId)
    if Wails.RuntimeSettings.AutoClientLoader ~= true
        or not protectionGateOpen
        or not targetId
        or targetId ~= math.floor(targetId)
        or GetPlayerName(targetId) == nil
        or type(sessionTokens[targetId]) ~= 'string'
    then
        return false
    end
    local transportState = transportWatch[targetId]
    return transportState ~= nil
        and transportState.banning ~= true
        and transportState.connectionEpoch == WailsSessionSecurityPrivate.connectionEpochs[targetId]
end

WailsSessionSecurityPrivate.collectAutoClientLoaderResources = function()
    local resources = {}
    local countOk, resourceCount = trustedPcall(GetNumResources)
    resourceCount = countOk and tonumber(resourceCount) or 0
    if not resourceCount or resourceCount < 0 or resourceCount > 2048 then return resources end
    for resourceIndex = 0, resourceCount - 1 do
        local nameOk, targetResource = trustedPcall(GetResourceByFindIndex, resourceIndex)
        if nameOk and WailsSessionSecurityPrivate.normalizeAutoClientLoaderResource(targetResource)
            and WailsSessionSecurityPrivate.isAutoClientLoaderResource(targetResource)
        then
            resources[targetResource] = true
        end
    end
    return resources
end

-- Drops every per-player memory of one resource so its next bootstrap request is served from
-- scratch. `finished` is cleared too: it only means "everything expected has been delivered", and a
-- restarted resource makes that untrue again.
WailsSessionSecurityPrivate.forgetAutoClientLoaderResource = function(targetResource)
    for _, state in pairs(WailsSessionSecurityPrivate.autoClientLoaderBroker.players) do
        if type(state) == 'table' then
            state.completed[targetResource] = nil
            state.delivered[targetResource] = nil
            state.requested[targetResource] = nil
            state.queuedResources[targetResource] = nil
            if state.finished == true then state.finished = false end
        end
    end
end

WailsSessionSecurityPrivate.autoClientLoaderStateCurrent = function(targetId, state)
    return type(state) == 'table'
        and WailsSessionSecurityPrivate.autoClientLoaderBroker.players[targetId] == state
        and state.failed ~= true
        and state.finished ~= true
        and GetPlayerName(targetId) ~= nil
end

WailsSessionSecurityPrivate.failAutoClientLoaderPlayer = function(targetId, state, reason, missing)
    if not WailsSessionSecurityPrivate.autoClientLoaderStateCurrent(targetId, state) then return false end
    state.failed = true
    state.transferQueue = {}
    for targetResource, delivery in pairs(state.delivered or {}) do
        if type(delivery) == 'table' and delivery.bootstrapStarted == true then
            WailsSessionSecurityPrivate.completeAutoClientLoaderBootstrap(
                targetId,
                targetResource,
                true
            )
        end
    end
    print(('[Wails] Auto Clientloader %s for player %d%s.'):format(
        tostring(reason or 'failed'),
        targetId,
        type(missing) == 'table' and #missing > 0 and ('; missing: ' .. table.concat(missing, ', ')) or ''
    ))
    DropPlayer(targetId, '[WailsAC]\nAuto Clientloader could not initialize this server.\nPlease reconnect.')
    return true
end

WailsSessionSecurityPrivate.finishAutoClientLoaderPlayer = function(targetId, state)
    if not WailsSessionSecurityPrivate.autoClientLoaderStateCurrent(targetId, state) then return false end
    for targetResource in pairs(state.expected) do
        if state.completed[targetResource] ~= true then return false end
    end
    state.finished = true
    state.transferQueue = {}
    state.delivered = {}
    logPlayerDev(targetId, 'auto clientloader verified all resources; broker stopped for this player')
    return true
end

WailsSessionSecurityPrivate.startAutoClientLoaderDiscoveryDeadline = function(targetId, state)
    if not WailsSessionSecurityPrivate.autoClientLoaderStateCurrent(targetId, state)
        or state.discoveryStarted == true
    then
        return
    end
    state.discoveryStarted = true
    CreateThread(function()
        Wait(WailsSessionSecurityPrivate.autoClientLoaderBroker.timeoutMs)
        if not WailsSessionSecurityPrivate.autoClientLoaderStateCurrent(targetId, state) then return end
        local missing = {}
        for targetResource in pairs(state.expected) do
            if state.requested[targetResource] ~= true then missing[#missing + 1] = targetResource end
        end
        if #missing == 0 then return end
        table.sort(missing)
        WailsSessionSecurityPrivate.failAutoClientLoaderPlayer(
            targetId,
            state,
            'did not receive every managed resource request',
            missing
        )
    end)
end

WailsSessionSecurityPrivate.startAutoClientLoaderDeliveryDeadline = function(
    targetId,
    state,
    targetResource,
    delivery
)
    if delivery.deadlineStarted == true then return end
    delivery.deadlineStarted = true
    delivery.startedAt = GetGameTimer()
    CreateThread(function()
        Wait(WailsSessionSecurityPrivate.autoClientLoaderBroker.timeoutMs)
        if not WailsSessionSecurityPrivate.autoClientLoaderStateCurrent(targetId, state)
            or state.completed[targetResource] == true
            or state.delivered[targetResource] ~= delivery
        then
            return
        end
        -- The transfer worker blocks on this delivery until the client reports it executed. Mark
        -- the timeout before failing so that wait can never outlive the player it belongs to.
        delivery.deadlineExpired = true
        WailsSessionSecurityPrivate.failAutoClientLoaderPlayer(
            targetId,
            state,
            ('timed out while transferring %s'):format(targetResource),
            { targetResource }
        )
    end)
end

WailsSessionSecurityPrivate.autoClientLoaderFileChunkCount = function(fileCode)
    if type(fileCode) ~= 'string' then return nil end
    return math.max(1, math.ceil(
        #fileCode / WailsSessionSecurityPrivate.autoClientLoaderBroker.chunkBytes
    ))
end

WailsSessionSecurityPrivate.autoClientLoaderAllChunksAcknowledged = function(delivery)
    if type(delivery) ~= 'table' or type(delivery.prepared) ~= 'table'
        or type(delivery.prepared.files) ~= 'table'
    then
        return false
    end
    for fileIndex, entry in ipairs(delivery.prepared.files) do
        local chunkCount = WailsSessionSecurityPrivate.autoClientLoaderFileChunkCount(entry.fileCode)
        local acknowledgements = delivery.ackedChunks[fileIndex]
        if not chunkCount or type(acknowledgements) ~= 'table' then return false end
        for chunkIndex = 1, chunkCount do
            if acknowledgements[chunkIndex] ~= true then return false end
        end
    end
    return true
end

WailsSessionSecurityPrivate.sendAutoClientLoaderStatus = function(
    targetId,
    targetResource,
    delivery
)
    TriggerClientEvent(
        '__wails_clientloader:status:' .. targetResource,
        targetId,
        targetResource,
        delivery.token
    )
end

WailsSessionSecurityPrivate.startAutoClientLoaderTransferWorker = function(targetId, state)
    if not WailsSessionSecurityPrivate.autoClientLoaderStateCurrent(targetId, state)
        or state.transferWorkerRunning == true
    then
        return
    end
    state.transferWorkerRunning = true
    CreateThread(function()
        local broker = WailsSessionSecurityPrivate.autoClientLoaderBroker
        local safeBps = math.max(1024, tonumber(broker.latentBps) or 1024)
        local chunkDelayMs = math.max(1, math.ceil((broker.chunkBytes * 1000) / safeBps))
        while WailsSessionSecurityPrivate.autoClientLoaderStateCurrent(targetId, state) do
            local targetResource = table.remove(state.transferQueue, 1)
            if targetResource == nil then break end
            state.queuedResources[targetResource] = nil
            local delivery = state.delivered[targetResource]
            if type(delivery) == 'table' and state.completed[targetResource] ~= true then
                delivery.transferStarted = true
                WailsSessionSecurityPrivate.startAutoClientLoaderDeliveryDeadline(
                    targetId,
                    state,
                    targetResource,
                    delivery
                )
                local responseEvent = '__wails_clientloader:payload-chunk:' .. targetResource
                while WailsSessionSecurityPrivate.autoClientLoaderStateCurrent(targetId, state)
                    and state.delivered[targetResource] == delivery
                    and state.completed[targetResource] ~= true
                    and not WailsSessionSecurityPrivate.autoClientLoaderAllChunksAcknowledged(delivery)
                do
                    local sent = 0
                    for fileIndex, entry in ipairs(delivery.prepared.files) do
                        local chunkCount = WailsSessionSecurityPrivate.autoClientLoaderFileChunkCount(
                            entry.fileCode
                        )
                        if not chunkCount or chunkCount > broker.maxChunksPerFile then
                            WailsSessionSecurityPrivate.failAutoClientLoaderPlayer(
                                targetId,
                                state,
                                'encountered an invalid chunk count',
                                { targetResource }
                            )
                            break
                        end
                        delivery.ackedChunks[fileIndex] = delivery.ackedChunks[fileIndex] or {}
                        -- Prepared files are shared, immutable server snapshots; cache only hashes.
                        local chunkChecksums = entry.chunkChecksums
                        if chunkChecksums == nil then
                            chunkChecksums = {}
                            entry.chunkChecksums = chunkChecksums
                        end
                        for chunkIndex = 1, chunkCount do
                            if delivery.ackedChunks[fileIndex][chunkIndex] ~= true then
                                local firstByte = (chunkIndex - 1) * broker.chunkBytes + 1
                                local chunkData = entry.fileCode:sub(
                                    firstByte,
                                    firstByte + broker.chunkBytes - 1
                                )
                                local chunkChecksum = chunkChecksums[chunkIndex]
                                if chunkChecksum == nil then
                                    chunkChecksum = WailsSessionSecurityPrivate.autoClientLoaderHash(chunkData)
                                    chunkChecksums[chunkIndex] = chunkChecksum
                                end
                                TriggerClientEvent(
                                    responseEvent,
                                    targetId,
                                    delivery.token,
                                    #delivery.prepared.files,
                                    fileIndex,
                                    entry.fileName,
                                    entry.checksum,
                                    chunkIndex,
                                    chunkCount,
                                    chunkData,
                                    chunkChecksum
                                )
                                sent = sent + 1
                                Wait(chunkDelayMs)
                                if not WailsSessionSecurityPrivate.autoClientLoaderStateCurrent(
                                    targetId,
                                    state
                                ) or state.delivered[targetResource] ~= delivery then
                                    break
                                end
                            end
                        end
                        if not WailsSessionSecurityPrivate.autoClientLoaderStateCurrent(
                            targetId,
                            state
                        ) or state.delivered[targetResource] ~= delivery then
                            break
                        end
                    end
                    if sent == 0 then break end
                    -- Resend after the interval, but stop idling the moment the client is done.
                    -- Waiting the full interval unconditionally cost every resource ~3s even when
                    -- it had acknowledged and executed within milliseconds, which turned join time
                    -- into O(resources x resendMs) once delivery became strictly serial.
                    local waited = 0
                    while waited < broker.resendMs
                        and WailsSessionSecurityPrivate.autoClientLoaderStateCurrent(targetId, state)
                        and state.delivered[targetResource] == delivery
                        and state.completed[targetResource] ~= true
                        and not WailsSessionSecurityPrivate.autoClientLoaderAllChunksAcknowledged(delivery)
                    do
                        Wait(50)
                        waited = waited + 50
                    end
                end
                -- Chunks acknowledged only proves delivery. Hold the queue until the client reports
                -- that the payload executed, so the next resource cannot run before this one - which
                -- is the whole point of preserving request order.
                while WailsSessionSecurityPrivate.autoClientLoaderStateCurrent(targetId, state)
                    and state.delivered[targetResource] == delivery
                    and state.completed[targetResource] ~= true
                    and delivery.deadlineExpired ~= true
                do
                    Wait(100)
                end
            end
        end
        state.transferWorkerRunning = false
        if WailsSessionSecurityPrivate.autoClientLoaderStateCurrent(targetId, state)
            and #state.transferQueue > 0
        then
            WailsSessionSecurityPrivate.startAutoClientLoaderTransferWorker(targetId, state)
        end
    end)
end

WailsSessionSecurityPrivate.trackAutoClientLoaderPlayer = function(targetId)
    if Wails.RuntimeSettings.AutoClientLoader ~= true or not targetId or targetId <= 0 then return nil end
    local connectionEpoch = WailsSessionSecurityPrivate.ensureConnectionEpoch(targetId)
    local state = WailsSessionSecurityPrivate.autoClientLoaderBroker.players[targetId]
    if state and state.connectionEpoch == connectionEpoch then return state end
    state = {
        connectionEpoch = connectionEpoch,
        expected = WailsSessionSecurityPrivate.collectAutoClientLoaderResources(),
        delivered = {},
        completed = {},
        requested = {},
        transferQueue = {},
        queuedResources = {},
        failed = false,
        finished = false,
    }
    WailsSessionSecurityPrivate.autoClientLoaderBroker.players[targetId] = state
    CreateThread(function()
        while WailsSessionSecurityPrivate.autoClientLoaderStateCurrent(targetId, state) do
            if WailsSessionSecurityPrivate.isAutoClientLoaderSessionReady(targetId) then
                WailsSessionSecurityPrivate.startAutoClientLoaderDiscoveryDeadline(targetId, state)
                return
            end
            Wait(250)
        end
    end)
    return state
end

RegisterNetEvent(WailsSessionSecurityPrivate.autoClientLoaderBroker.requestEvent)
AddEventHandler(WailsSessionSecurityPrivate.autoClientLoaderBroker.requestEvent, function(resourceValue)
    local targetId = tonumber(source)
    if not targetId or not allowRequest(targetId, 'clientloader') then return end
    local targetResource = WailsSessionSecurityPrivate.normalizeAutoClientLoaderResource(resourceValue)
    if not targetId or targetId <= 0 or not targetResource
        or not WailsSessionSecurityPrivate.isAutoClientLoaderResource(targetResource)
    then
        return
    end
    local state = WailsSessionSecurityPrivate.trackAutoClientLoaderPlayer(targetId)
    if not state or state.failed or state.finished or state.completed[targetResource] then return end
    state.expected[targetResource] = true
    if not WailsSessionSecurityPrivate.isAutoClientLoaderSessionReady(targetId) then return end
    state.requested[targetResource] = true
    WailsSessionSecurityPrivate.startAutoClientLoaderDiscoveryDeadline(targetId, state)

    local prepared, preparationError = WailsSessionSecurityPrivate.prepareAutoClientLoaderPayload(targetResource)
    if not prepared then
        WailsSessionSecurityPrivate.failAutoClientLoaderPlayer(
            targetId,
            state,
            ('could not prepare %s: %s'):format(targetResource, tostring(preparationError)),
            { targetResource }
        )
        return
    end

    local delivery = state.delivered[targetResource]
    if not delivery then
        delivery = {
            token = generateToken(),
            prepared = prepared,
            ackedChunks = {},
        }
        state.delivered[targetResource] = delivery
        logPlayerDev(targetId, ('auto clientloader request accepted for %s'):format(targetResource))
    end
    prepared = delivery.prepared
    WailsSessionSecurityPrivate.sendAutoClientLoaderStatus(targetId, targetResource, delivery)

    -- Every payload is queued, regardless of size. Request arrival order is FiveM's own resource
    -- start order, which is dependency order, so preserving it is what keeps a dependent resource
    -- from running before the core whose exports it takes at file scope. The small-payload direct
    -- send that used to live here overtook the queue and inverted exactly that.
    if delivery.transferStarted ~= true and state.queuedResources[targetResource] ~= true then
        state.queuedResources[targetResource] = true
        state.transferQueue[#state.transferQueue + 1] = targetResource
        WailsSessionSecurityPrivate.startAutoClientLoaderTransferWorker(targetId, state)
    end
end)

RegisterNetEvent(WailsSessionSecurityPrivate.autoClientLoaderBroker.chunkAckEvent)
AddEventHandler(WailsSessionSecurityPrivate.autoClientLoaderBroker.chunkAckEvent, function(
    resourceValue,
    deliveryToken,
    fileIndex,
    chunkIndex
)
    local targetId = tonumber(source)
    if not targetId or not allowRequest(targetId, 'clientloaderack') then return end
    local targetResource = WailsSessionSecurityPrivate.normalizeAutoClientLoaderResource(resourceValue)
    local state = targetId and WailsSessionSecurityPrivate.autoClientLoaderBroker.players[targetId] or nil
    local delivery = state and targetResource and state.delivered[targetResource] or nil
    if not targetId or targetId <= 0 or not targetResource
        or not WailsSessionSecurityPrivate.autoClientLoaderStateCurrent(targetId, state)
        or type(delivery) ~= 'table' or delivery.transferStarted ~= true
        or type(deliveryToken) ~= 'string' or deliveryToken ~= delivery.token
        or type(fileIndex) ~= 'number' or fileIndex ~= math.floor(fileIndex)
        or type(chunkIndex) ~= 'number' or chunkIndex ~= math.floor(chunkIndex)
        or not WailsSessionSecurityPrivate.isAutoClientLoaderSessionReady(targetId)
    then
        return
    end
    local entry = delivery.prepared.files[fileIndex]
    local chunkCount = entry
        and WailsSessionSecurityPrivate.autoClientLoaderFileChunkCount(entry.fileCode) or nil
    if not chunkCount or fileIndex < 1 or fileIndex > #delivery.prepared.files
        or chunkIndex < 1 or chunkIndex > chunkCount
    then
        return
    end
    delivery.ackedChunks[fileIndex] = delivery.ackedChunks[fileIndex] or {}
    delivery.ackedChunks[fileIndex][chunkIndex] = true
    delivery.lastProgressAt = GetGameTimer()
end)

RegisterNetEvent(WailsSessionSecurityPrivate.autoClientLoaderBroker.bootstrapEvent)
AddEventHandler(WailsSessionSecurityPrivate.autoClientLoaderBroker.bootstrapEvent, function(resourceValue, deliveryToken)
    local targetId = tonumber(source)
    if not targetId or not allowRequest(targetId, 'clientloaderack') then return end
    local targetResource = WailsSessionSecurityPrivate.normalizeAutoClientLoaderResource(resourceValue)
    local state = targetId and WailsSessionSecurityPrivate.autoClientLoaderBroker.players[targetId] or nil
    local delivery = state and targetResource and state.delivered[targetResource] or nil
    if not delivery or state.failed or state.finished or state.completed[targetResource]
        or type(deliveryToken) ~= 'string' or deliveryToken ~= delivery.token
        or not WailsSessionSecurityPrivate.isAutoClientLoaderSessionReady(targetId)
    then
        return
    end
    if delivery.bootstrapStarted ~= true then
        if not WailsSessionSecurityPrivate.beginAutoClientLoaderBootstrap(targetId, targetResource) then return end
        delivery.bootstrapStarted = true
    end
    TriggerClientEvent(
        WailsSessionSecurityPrivate.autoClientLoaderBroker.bootstrapAckEvent,
        targetId,
        targetResource,
        delivery.token
    )
end)

RegisterNetEvent(WailsSessionSecurityPrivate.autoClientLoaderBroker.successEvent)
AddEventHandler(WailsSessionSecurityPrivate.autoClientLoaderBroker.successEvent, function(resourceValue, deliveryToken)
    local targetId = tonumber(source)
    if not targetId or not allowRequest(targetId, 'clientloader') then return end
    local targetResource = WailsSessionSecurityPrivate.normalizeAutoClientLoaderResource(resourceValue)
    local state = targetId and WailsSessionSecurityPrivate.autoClientLoaderBroker.players[targetId] or nil
    local delivery = state and targetResource and state.delivered[targetResource] or nil
    if not WailsSessionSecurityPrivate.autoClientLoaderStateCurrent(targetId, state)
        or not delivery or delivery.bootstrapStarted ~= true
        or type(deliveryToken) ~= 'string' or deliveryToken ~= delivery.token
    then
        return
    end
    if not WailsSessionSecurityPrivate.completeAutoClientLoaderBootstrap(targetId, targetResource, false) then
        state.failed = true
        DropPlayer(targetId, '[WailsAC]\nAuto Clientloader session changed while loading.\nPlease reconnect.')
        return
    end
    state.completed[targetResource] = true
    state.delivered[targetResource] = nil
    state.queuedResources[targetResource] = nil
    logPlayerDev(targetId, ('auto clientloader completed %s'):format(targetResource))
    WailsSessionSecurityPrivate.finishAutoClientLoaderPlayer(targetId, state)
end)

RegisterNetEvent(WailsSessionSecurityPrivate.autoClientLoaderBroker.failureEvent)
AddEventHandler(WailsSessionSecurityPrivate.autoClientLoaderBroker.failureEvent, function(resourceValue, reason, fileName)
    local targetId = tonumber(source)
    if not targetId or not allowRequest(targetId, 'clientloader') then return end
    local targetResource = WailsSessionSecurityPrivate.normalizeAutoClientLoaderResource(resourceValue)
    local state = targetId and WailsSessionSecurityPrivate.autoClientLoaderBroker.players[targetId] or nil
    if not targetId or targetId <= 0 or not targetResource or not state or state.failed or state.finished
        or not state.expected[targetResource]
    then
        return
    end
    local safeReason = type(reason) == 'string' and reason:sub(1, 64) or 'invalid_failure'
    local safeFile = type(fileName) == 'string' and fileName:sub(1, 160) or '?'
    WailsSessionSecurityPrivate.completeAutoClientLoaderBootstrap(targetId, targetResource, true)
    WailsSessionSecurityPrivate.failAutoClientLoaderPlayer(
        targetId,
        state,
        ('failed for %s while loading %s: %s'):format(
            targetResource,
            safeFile,
            safeReason
        ),
        { targetResource }
    )
end)

AddEventHandler('playerJoining', function()
    local targetId = tonumber(source)
    if targetId and targetId > 0 then WailsSessionSecurityPrivate.trackAutoClientLoaderPlayer(targetId) end
end)

AddEventHandler('playerDropped', function()
    local targetId = tonumber(source)
    if targetId then WailsSessionSecurityPrivate.autoClientLoaderBroker.players[targetId] = nil end
end)

AddEventHandler('onResourceStop', function(stoppedResource)
    if type(stoppedResource) == 'string' then
        WailsSessionSecurityPrivate.autoClientLoaderBroker.payloads[stoppedResource] = nil
        WailsSessionSecurityPrivate.forgetAutoClientLoaderResource(stoppedResource)
    end
end)

-- A resource that starts while players are connected must be servable again. Without this the
-- broker still held completed/delivered state from the previous start, returned early on the fresh
-- bootstrap's request, and the client - which now arms its own deadline - failed after 80s and
-- dropped every affected player. `restart <resource>` is a routine admin action.
AddEventHandler('onResourceStart', function(startedResource)
    if type(startedResource) ~= 'string' then return end
    WailsSessionSecurityPrivate.autoClientLoaderBroker.payloads[startedResource] = nil
    WailsSessionSecurityPrivate.forgetAutoClientLoaderResource(startedResource)
end)

-- Compatibility exports remain same-resource/invoking-resource bound for one update cycle. New
-- managed manifests use only the central broker above.
exports('IsAutoClientLoaderReady', function(serverId)
    local invokingResource = trustedGetInvokingResource()
    local targetId = tonumber(serverId)
    if not WailsSessionSecurityPrivate.isAutoClientLoaderResource(invokingResource) then
        return false
    end
    return WailsSessionSecurityPrivate.isAutoClientLoaderSessionReady(targetId)
end)

-- The target resource validates its own one-time delivery token before calling these exports.
-- GetInvokingResource binds every transition to that exact managed resource; the client can neither
-- open another resource's bootstrap lane nor extend the deadline directly.
exports('BeginAutoClientLoaderBootstrap', function(serverId)
    local invokingResource = trustedGetInvokingResource()
    local targetId = tonumber(serverId)
    if not protectionGateOpen
        or not targetId or targetId ~= math.floor(targetId)
        or GetPlayerName(targetId) == nil
        or type(sessionTokens[targetId]) ~= 'string'
        or not WailsSessionSecurityPrivate.isAutoClientLoaderResource(invokingResource)
    then
        return false
    end
    local transportState = transportWatch[targetId]
    if not transportState or transportState.banning == true
        or transportState.connectionEpoch ~= WailsSessionSecurityPrivate.connectionEpochs[targetId]
    then
        return false
    end
    return WailsSessionSecurityPrivate.beginAutoClientLoaderBootstrap(targetId, invokingResource)
end)

exports('CompleteAutoClientLoaderBootstrap', function(serverId)
    local invokingResource = trustedGetInvokingResource()
    local targetId = tonumber(serverId)
    if not targetId or targetId ~= math.floor(targetId)
        or not WailsSessionSecurityPrivate.isAutoClientLoaderResource(invokingResource)
    then
        return false
    end
    return WailsSessionSecurityPrivate.completeAutoClientLoaderBootstrap(
        targetId,
        invokingResource,
        false
    )
end)

exports('CancelAutoClientLoaderBootstrap', function(serverId)
    local invokingResource = trustedGetInvokingResource()
    local targetId = tonumber(serverId)
    if not targetId or targetId ~= math.floor(targetId)
        or not WailsSessionSecurityPrivate.isAutoClientLoaderResource(invokingResource)
    then
        return false
    end
    return WailsSessionSecurityPrivate.completeAutoClientLoaderBootstrap(
        targetId,
        invokingResource,
        true
    )
end)

RegisterNetEvent('wails:installedServerEventIntent')
AddEventHandler('wails:installedServerEventIntent', function(
    originResource,
    runtimeKind,
    eventName,
    sourceFile,
    sourceLine,
    rpcName,
    sequence,
    token,
    transportSessionId,
    transportSessionEpoch
)
    local src = source
    if not WailsSessionSecurityPrivate.matchesCurrentPublicSession(
        src,
        token,
        transportSessionId,
        transportSessionEpoch
    ) or not allowRequest(src, 'installedEvent') then
        return
    end
    if not WailsSessionSecurityPrivate.recordInstalledServerEventIntent(
        src,
        originResource,
        runtimeKind,
        eventName,
        sourceFile,
        sourceLine,
        rpcName,
        sequence
    ) then
        WailsSessionSecurityPrivate.noteInstalledEventRejection(
            src,
            'invalid-intent',
            eventName,
            originResource
        )
    end
end)

-- BEGIN weapon inventory arbitration
--
-- AntiWeaponSpawner's inventory lane used to ban on the client's word: two scans 1.5s apart, both
-- run in the client's own frames, and a ban report the server executed without looking at what it
-- knew itself. On a slow machine that window is shorter than the round trip the attribution needs,
-- and on a server whose weapon givers are not observed there is no attribution at all - the same
-- loadout was then fine or a ban depending on nothing but how quickly the client restored it.
--
-- The client report is now a CANDIDATE, judged here, on the server clock:
--   1. an attribution on record (mirror) resolves it;
--   2. an exempt player or an open grant window resolves it;
--   3. otherwise the decision waits `graceMs` from the first report and is taken again then, so an
--      observation that was merely late still attributes the weapon;
--   4. at that point, if no resource other than Wails has attributed a weapon since boot, the
--      channel is unproven here and the report is not enforced (the operator is told, at most every
--      ten minutes): an integration fault, not a mode - the first real attribution ends it.
-- Every outcome except "keep waiting" hands the client a synthetic attribution, because the client
-- has taken that weapon's ammo while it waits: the attribution is what makes it give the ammo back
-- and stop reporting.
--
-- Only the "Unattributed weapon appeared: <name>" reason is handled here. Every other
-- AntiWeaponSpawner reason - and any unexpected shape of this one - keeps the existing path.
WailsSessionSecurityPrivate.weaponArbitration = {
    -- Measured from the first report, which itself trails the weapon by at least one client scan.
    -- Lowered from 10000 to 5000 (2026-09-22, owner-authorized after risk disclosure): a legitimate
    -- attribution round-trip that takes longer than this now loses the race and gets banned.
    graceMs = 5000,
    tickMs = 1000,
    -- One pending entry per distinct weapon. A player who produces more than this is not a latency
    -- artefact, so the overflow report is judged immediately instead of being queued.
    maxPending = 16,
}
WailsSessionSecurityPrivate.pendingWeaponSuspicions = {} -- [src] = { connectionEpoch, byHash = { [hash] = entry }, count }
function WailsSessionSecurityPrivate.resolveWeaponSuspicionOnClient(src, hash)
    -- Same push the real attributions use, under this resource's own name. The client accepts it
    -- while the resource is started, and recordWeaponAttribution does not count it as proof that
    -- attribution works.
    return WailsSessionSecurityPrivate.pushInstalledWeaponUpdate(src, 'GiveWeaponToPed', hash, resourceName)
end
function WailsSessionSecurityPrivate.arbitrateWeaponInventoryReport(src, detectionType, reason, acknowledge)
    if detectionType ~= 'AntiWeaponSpawner' or type(reason) ~= 'string' then return false end
    -- AddonWeapons is owner-curated free text (Panel, no charset restriction) and reaches this
    -- reason verbatim via candidate.name; a name outside [%w_%-] - a space is realistic for a
    -- human-typed label - must not silently fall back to the old unconditional ban path. Only
    -- control bytes are excluded, matching normalizeWeaponAttributionDetail's own guard against
    -- them reaching a log line.
    local weaponName = reason:match('^Unattributed weapon appeared: ([^%z\r\n]+)$')
    if weaponName == nil or #weaponName > 64 then return false end
    local hashOk, rawHash = pcall(GetHashKey, weaponName)
    local hash = hashOk and WailsSessionSecurityPrivate.normalizeWeaponHash(rawHash) or nil
    if hash == nil then return false end
    local P = WailsSessionSecurityPrivate

    if P.weaponAttributedFor(src, hash) then
        logPlayerDev(src, ('weapon report %s resolved: an attribution is on record'):format(weaponName))
        acknowledge()
        P.resolveWeaponSuspicionOnClient(src, hash)
        return true
    end
    if P.hasGameplayBypass(src, detectionType) or P.hasClientReportActionWindow(src, detectionType) then
        logPlayerDev(src, ('weapon report %s resolved: exempt player or open grant window'):format(weaponName))
        acknowledge()
        P.resolveWeaponSuspicionOnClient(src, hash)
        return true
    end
    -- The liveness gate is NOT checked here but when the grace runs out. A report that arrives
    -- before the first attribution since boot (the first player to join a restarted server) would
    -- otherwise be waved through at once, although the attributions that prove the channel and
    -- resolve this very weapon are typically only seconds away.

    local epoch = P.ensureConnectionEpoch(src)
    local pending = P.pendingWeaponSuspicions[src]
    if type(pending) ~= 'table' or pending.connectionEpoch ~= epoch then
        pending = { connectionEpoch = epoch, byHash = {}, count = 0 }
        P.pendingWeaponSuspicions[src] = pending
    end
    if pending.byHash[hash] == nil then
        if pending.count >= P.weaponArbitration.maxPending then
            -- Overflow is judged now instead of queued (see maxPending's own comment): a player
            -- already producing more distinct weapons than one legitimate loadout does isn't worth
            -- waiting on. No liveness gate here anymore either (2026-09-22, owner-authorized) - see
            -- decideWeaponSuspicion for the reasoning and the accepted false-positive trade-off.
            return false
        end
        pending.byHash[hash] = {
            name = weaponName,
            reason = reason,
            dueAt = (GetGameTimer() + P.weaponArbitration.graceMs) % P.timerModulus,
        }
        pending.count = pending.count + 1
        logPlayerDev(src, ('weapon report %s deferred: no attribution on record, deciding in %dms'):format(
            weaponName, P.weaponArbitration.graceMs
        ))
    end
    -- A repeated report of the same weapon changes nothing: the clock started at the first one.
    acknowledge()
    return true
end
function WailsSessionSecurityPrivate.decideWeaponSuspicion(src, hash, entry)
    local P = WailsSessionSecurityPrivate
    -- The policy or the player's standing may have changed while the report waited. Every exit
    -- from this function must resolve the client, same as the two branches below it: the client
    -- zeroed this weapon's ammo the moment it reported, and only a resolution push gives it back.
    -- Silently returning here left it disarmed forever with nothing to undo it, whether or not the
    -- detection is switched back on later.
    if detectionConfig['AntiWeaponSpawner'] ~= true then
        P.resolveWeaponSuspicionOnClient(src, hash)
        return
    end
    if P.weaponAttributedFor(src, hash)
        or P.hasGameplayBypass(src, 'AntiWeaponSpawner')
        or P.hasClientReportActionWindow(src, 'AntiWeaponSpawner')
    then
        logPlayerDev(src, ('weapon report %s resolved while waiting: attributed or exempt'):format(entry.name))
        P.resolveWeaponSuspicionOnClient(src, hash)
        return
    end
    -- No liveness gate: an unattributed weapon is judged and banned even if this server has never
    -- seen a proven attribution since boot (2026-09-22, owner-authorized after risk disclosure -
    -- see the git log for this change). Accepted trade-off: a server whose weapon-granting
    -- resources are not Wails-integrated (wails install / exports.Wails:AttributeWeapon) will ban
    -- legitimate framework loadouts here, same as any other unattributed weapon.
    logPlayerDev(src, ('weapon report %s confirmed: still no attribution after %dms'):format(
        entry.name, P.weaponArbitration.graceMs
    ))
    reportAndBanPlayer(
        src,
        'AntiWeaponSpawner',
        ('%s (server arbitration: no attribution on record after %dms)'):format(
            entry.reason, P.weaponArbitration.graceMs
        ),
        false,
        nil
    )
end
function WailsSessionSecurityPrivate.processWeaponSuspicions()
    local P = WailsSessionSecurityPrivate
    local now = GetGameTimer()
    -- decideWeaponSuspicion can reach reportAndBanPlayer's evidence capture, which yields this
    -- coroutine for seconds. While it is suspended, a concurrent report for the same or another
    -- player runs arbitrateWeaponInventoryReport and inserts a new key straight into a pending
    -- entry's byHash, or a new player's entry into pendingWeaponSuspicions - inserting into a table
    -- while it is mid-pairs()-traversal is undefined in Lua and in practice throws "invalid key to
    -- 'next'" on the very next step, outside the pcall below, killing this single driving thread
    -- for good: every weapon-inventory and held-weapon verdict for every player, forever, until a
    -- resource restart. Snapshot the keys to visit into plain arrays before anything can yield;
    -- ipairs over a snapshot never calls next() on the live table, so a concurrent insert is picked
    -- up on the next tick instead of corrupting this one.
    local srcs = {}
    for src in pairs(P.pendingWeaponSuspicions) do srcs[#srcs + 1] = src end
    for _, src in ipairs(srcs) do
        local pending = P.pendingWeaponSuspicions[src]
        if type(pending) == 'table' then
            if GetPlayerName(src) == nil or pending.connectionEpoch ~= P.connectionEpochs[src] then
                -- Only clear the slot if it still holds the entry the snapshot saw; a concurrent
                -- reconnect during the yield below may already have replaced it with a fresh one.
                if P.pendingWeaponSuspicions[src] == pending then P.pendingWeaponSuspicions[src] = nil end
            else
                local hashes = {}
                for hash in pairs(pending.byHash) do hashes[#hashes + 1] = hash end
                for _, hash in ipairs(hashes) do
                    local entry = pending.byHash[hash]
                    if entry ~= nil and P.timerReached(now, entry.dueAt) then
                        pending.byHash[hash] = nil
                        pending.count = pending.count - 1
                        local ok, failure = pcall(P.decideWeaponSuspicion, src, hash, entry)
                        if not ok then logDev('weapon arbitration failed: ' .. tostring(failure)) end
                    end
                end
                if pending.count <= 0 and P.pendingWeaponSuspicions[src] == pending then
                    P.pendingWeaponSuspicions[src] = nil
                end
            end
        end
    end
end
CreateThread(function()
    while true do
        Wait(WailsSessionSecurityPrivate.weaponArbitration.tickMs)
        if next(WailsSessionSecurityPrivate.pendingWeaponSuspicions) ~= nil then
            WailsSessionSecurityPrivate.processWeaponSuspicions()
        end
    end
end)
-- END weapon inventory arbitration

-- BEGIN held weapon claim comparison
--
-- live_state carries the weapon the client says it holds (GetSelectedPedWeapon, every ~2s). This
-- compares that claim with what OneSync replicates for the same ped: the server-side half of
-- catching a client that lies to its own anti-cheat chunk. A menu that hooks the native the
-- inventory lane reads can hide a spawned weapon from that lane, but not from OneSync.
--   * The contradiction is the signal, never the claim. ped_identity is the precedent: an
--     authenticated client claim that only the server's own read may contradict.
--   * Only ONE direction can ban: the server sees an UNATTRIBUTED weapon held while the client says
--     it holds something else. The reverse - the client claims a weapon the server does not see -
--     is what replication lag looks like and is never acted on.
--   * A claim that is missing, stale or unparsable means "no comparison", never a mismatch. A
--     client that says nothing is not evidence of anything, and is invisible to this lane.
--   * Both sides must be unchanged for settleMs before a difference counts, it must persist for
--     spanMs without a matching or skipped sample in between, and weapon handovers in flight are
--     skipped. Replication lag and a weapon switch are shorter than all of that.
--   * The verdict reads the SERVER's own vehicle and health state and the attribution mirror. The
--     client's vehicle flag only decides whether a comparison is attempted at all.
-- Runs under AntiWeaponSpawner: same switch, same bypass groups, same default (off).
WailsSessionSecurityPrivate.heldWeaponClaimLimits = {
    freshMs = 3500,
    settleMs = 3000,
    spanMs = 6000,
    quietAfterGiveMs = 10000,
    -- A player whose mismatch was judged is not judged again before this has passed.
    rejudgeMs = 60000,
}
WailsSessionSecurityPrivate.heldWeaponClaims = {} -- [src] = { connectionEpoch, claim, claimSince, mismatchSince, judgedAt }
WailsSessionSecurityPrivate.unarmedWeaponHash = 2725352035 -- GetHashKey('WEAPON_UNARMED'), unsigned
-- Returns a table describing a persistent contradiction, or false. It never acts on it.
function WailsSessionSecurityPrivate.observeHeldWeaponClaim(src, serverHeld, serverChangedAt, now)
    local P = WailsSessionSecurityPrivate
    local limits = P.heldWeaponClaimLimits
    local epoch = P.connectionEpochs[src]
    local state = P.heldWeaponClaims[src]
    if type(state) ~= 'table' or state.connectionEpoch ~= epoch then
        state = { connectionEpoch = epoch }
        P.heldWeaponClaims[src] = state
    end
    local live = clientLiveState[src]
    local claimed = type(live) == 'table' and P.normalizeWeaponHash(tonumber(live.weapon)) or nil
    local replicated = P.normalizeWeaponHash(serverHeld)
    local comparable = claimed ~= nil and replicated ~= nil
        and type(live.receivedAt) == 'number'
        and P.timerElapsed(now, live.receivedAt) <= limits.freshMs
        and live.vehicle == false
    if not comparable then
        state.claim, state.claimSince, state.mismatchSince = nil, nil, nil
        return false
    end
    if state.claim ~= claimed then
        state.claim, state.claimSince = claimed, now
    end
    local mirror = P.weaponAttributionMirror[src]
    local handoverInFlight = type(mirror) == 'table' and mirror.lastGiveAt ~= nil
        and P.timerElapsed(now, mirror.lastGiveAt) < limits.quietAfterGiveMs
    if claimed == replicated or handoverInFlight
        or P.timerElapsed(now, state.claimSince) < limits.settleMs
        or P.timerElapsed(now, serverChangedAt) < limits.settleMs
    then
        state.mismatchSince = nil
        return false
    end
    if state.mismatchSince == nil then
        state.mismatchSince = now
        return false
    end
    if P.timerElapsed(now, state.mismatchSince) < limits.spanMs then return false end
    if state.judgedAt ~= nil and P.timerElapsed(now, state.judgedAt) < limits.rejudgeMs then
        return false
    end
    state.judgedAt = now
    state.mismatchSince = nil
    return { claimed = claimed, replicated = replicated, persistedMs = P.timerElapsed(now, serverChangedAt) }
end
-- The verdict. Every skip is logged, so a mismatch that did not ban is still explainable.
function WailsSessionSecurityPrivate.judgeHeldWeaponMismatch(src, mismatch, serverOnFoot, serverAlive)
    local P = WailsSessionSecurityPrivate
    local skipped = nil
    if serverOnFoot ~= true or serverAlive ~= true then
        skipped = 'the server does not see the player alive and on foot'
    elseif mismatch.replicated == P.unarmedWeaponHash then
        skipped = 'the server sees nothing held'
    elseif P.weaponAttributedFor(src, mismatch.replicated) then
        skipped = 'the weapon the server sees is attributed'
    elseif P.hasGameplayBypass(src, 'AntiWeaponSpawner') or P.hasClientReportActionWindow(src, 'AntiWeaponSpawner') then
        skipped = 'exempt player or open grant window'
    end
    if skipped ~= nil then
        logPlayerDev(src, ('held weapon mismatch (client %s, server %s) not enforced: %s'):format(
            tostring(mismatch.claimed), tostring(mismatch.replicated), skipped
        ))
        return false
    end
    logPlayerDev(src, ('held weapon mismatch confirmed: client says %s, server sees %s held for %ds'):format(
        tostring(mismatch.claimed), tostring(mismatch.replicated), math.floor(mismatch.persistedMs / 1000)
    ))
    reportAndBanPlayer(
        src,
        'AntiWeaponSpawner',
        ('Held weapon contradicts the client report: the client says %s, OneSync shows an unattributed %s held for %ds'):format(
            tostring(mismatch.claimed), tostring(mismatch.replicated), math.floor(mismatch.persistedMs / 1000)
        ),
        false,
        nil
    )
    return true
end
-- END held weapon claim comparison

-- BEGIN client telemetry vs. OneSync divergence (speed/position/health)
--
-- Same principle as the held weapon claim comparison above, generalized across three kinds: a
-- persistent contradiction between what the client's own display-only live_state claims about
-- itself and what the server's OneSync read shows for the same ped/vehicle is evidence the client
-- is lying to its own reporting channel, never a gameplay statement by itself - actual
-- speed/teleport judgment already happens above from OneSync alone. Only one direction is ever
-- judged per kind (documented at each call site below, in the sampleMovement block); the reverse
-- looks exactly like ordinary replication lag and ping and is never acted on.
--
-- observeTelemetryDivergence only tracks "has the caller's own isDifferent predicate held
-- continuously for spanMs, without judging the same src+kind again inside rejudgeMs" - it does not
-- itself know what "different" means for a given kind. Position (vector distance) and speed/health
-- (scalar threshold) have genuinely different notions of "settled", so that decision stays at each
-- call site rather than being forced into one shared comparison.
WailsSessionSecurityPrivate.telemetryClaimLimits = {
    freshMs = 4000,
    spanMs = 8000,
    rejudgeMs = 60000,
}
WailsSessionSecurityPrivate.telemetryClaimState = {} -- [src][kind] = { connectionEpoch, mismatchSince, judgedAt }
function WailsSessionSecurityPrivate.observeTelemetryDivergence(src, kind, isDifferent, now)
    local P = WailsSessionSecurityPrivate
    local limits = P.telemetryClaimLimits
    local epoch = P.connectionEpochs[src]
    local bySrc = P.telemetryClaimState[src]
    if type(bySrc) ~= 'table' then
        bySrc = {}
        P.telemetryClaimState[src] = bySrc
    end
    local state = bySrc[kind]
    if type(state) ~= 'table' or state.connectionEpoch ~= epoch then
        state = { connectionEpoch = epoch }
        bySrc[kind] = state
    end
    if not isDifferent then
        state.mismatchSince = nil
        return false
    end
    if state.mismatchSince == nil then
        state.mismatchSince = now
        return false
    end
    if P.timerElapsed(now, state.mismatchSince) < limits.spanMs then return false end
    if state.judgedAt ~= nil and P.timerElapsed(now, state.judgedAt) < limits.rejudgeMs then
        return false
    end
    state.judgedAt = now
    state.mismatchSince = nil
    return true
end
-- END client telemetry vs. OneSync divergence

local function isClientDetectionReady(src)
    local state = crossChannelLiveness[src]
    return state ~= nil and state.clientReadyIssued == true
end

local function handleSecureDetectionReport(src, body)
    if type(body) ~= 'table' then
        WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nMalformed encrypted detection report.\nPlease reconnect.'
        )
        return
    end

    local detectionType = body.detectionType
    local reason = body.reason
    local reportId = normalizeDetectionReportId(body.reportId)
    local reportRevision = tonumber(body.configRevision)
    if not reportId
        or type(detectionType) ~= 'string'
        or #detectionType == 0
        or #detectionType > 64
        or type(reason) ~= 'string'
        or #reason == 0
        or #reason > 512
        or not reportRevision
        or reportRevision ~= math.floor(reportRevision)
        or reportRevision < 1
        or reportRevision > 1000000000000
    then
        WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nMalformed encrypted detection report.\nPlease reconnect.'
        )
        return
    end

    -- The encrypted lane authenticates the current session, but the public client API still chooses
    -- this free-form reason. Concrete runtime mutations use the fixed-code heartbeat tamper field
    -- and its server allowlist. A legacy/arbitrary AntiCheatTamper report is therefore contained and
    -- disconnected, never persisted by default.
    if detectionType == 'AntiCheatTamper' then
        logPlayerDev(
            src,
            ('disconnecting %s after legacy secure AntiCheatTamper report: %s'):format(
                tostring(src),
                WailsSessionSecurityPrivate.boundedPublicDiagnostic(reason, 160)
            )
        )
        WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nClient protection reported an unsafe runtime state.\nPlease reconnect.'
        )
        return
    end

    if detectionType ~= 'AntiCheatTamper' and not isClientDetectionReady(src) then
        logPlayerDev(src, 'ignoring detection report from ' .. src .. ': client heartbeat initialization incomplete')
        return
    end
    if not allowRequest(src, 'detection') then
        logPlayerDev(src, 'rate-limited detection report from ' .. src)
        return
    end

    if reportRevision > WailsSessionSecurityPrivate.detectionConfigRevision then
        WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nClient protection policy is invalid.\nPlease reconnect.'
        )
        return
    end

    local reportConfig = WailsSessionSecurityPrivate.resolveDetectionConfig(
        reportRevision,
        detectionConfig
    )
    if not reportConfig then
        -- No ACK until an exact policy revision admitted the report. Otherwise the client clears
        -- its durable witness even though the server deliberately refused to persist/enforce it.
        WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nClient protection policy changed during a report.\nPlease reconnect.'
        )
        return
    end

    local alwaysOnReport = WailsSessionSecurityPrivate.isAlwaysOnClientReport(detectionType)
    if not alwaysOnReport and reportConfig[detectionType] ~= true then
        -- A disabled/unknown type proves a mixed or invalid policy session, but not its cause.
        -- Replace the session; never convert protocol drift into a permanent player record.
        logPlayerDev(src, 'disconnecting ' .. src .. ': disabled/unknown detection type ' .. tostring(detectionType))
        WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nClient protection policy is invalid.\nPlease reconnect.'
        )
        return
    end

    -- A weapon inventory candidate is arbitrated on the server clock (see the arbitration block
    -- above). It sits before the exemptions below because it applies them itself: an exempt or
    -- granted player still has to get the client's suspicion resolved, not just ACKed.
    if WailsSessionSecurityPrivate.arbitrateWeaponInventoryReport(src, detectionType, reason, function()
        acknowledgeDurableDetectionReport(src, reportId)
    end) then
        return
    end

    -- Keep transport, readiness, rate-limit and policy validation authoritative even for ACE
    -- holders. Only the final gameplay enforcement is bypassed; self-protection remains always-on.
    if not alwaysOnReport and WailsSessionSecurityPrivate.hasGameplayBypass(src, detectionType) then
        acknowledgeDurableDetectionReport(src, reportId, detectionType, reason, reportRevision)
        return
    end
    -- Client-side action grants are not a permission bit. The local detector always reports; only
    -- this server-owned grant window may suppress the policy-valid report.
    if not alwaysOnReport
        and WailsSessionSecurityPrivate.hasClientReportActionWindow(src, detectionType)
    then
        acknowledgeDurableDetectionReport(src, reportId, detectionType, reason, reportRevision)
        return
    end

    if WailsSessionSecurityPrivate.suppressInstalledHealthRefillReport(
        src, detectionType, reason, reportId, reportRevision
    ) then
        return
    end

    -- Structurally identical to the Teleport and AntiVehicleGodmode branches below: a client
    -- witness that the server can check against its own OneSync view, or against a bounded witness
    -- the client could not mint without an instrumented resource actually replacing the ped.
    if detectionType == 'AntiPedModelChange' then
        local suppressed, why = WailsSessionSecurityPrivate.pedModelReportSuppressed(src)
        if suppressed then
            logPlayerDev(src, 'client AntiPedModelChange report suppressed: ' .. tostring(why))
            acknowledgeDurableDetectionReport(src, reportId)
            return
        end
    end

    -- A client-side coordinate delta is useful evidence, but it cannot distinguish a cheat from
    -- a legitimate cutscene or a client-only framework teleport reliably enough to persist a ban.
    -- Keep the candidate visible in dev logs and ACK its durable client witness; the independent
    -- OneSync movement sampler below is the enforcement authority and requires repeated,
    -- server-observed displacement outside a server-issued movement grant.
    if detectionType == 'Teleport' then
        logPlayerDev(
            src,
            ('client Teleport candidate (awaiting server corroboration): %s'):format(
                WailsSessionSecurityPrivate.boundedPublicDiagnostic(reason, 160)
            )
        )
        acknowledgeDurableDetectionReport(src, reportId)
        return
    end

    -- Vehicle godmode is reported from a client-side damage flag, which a hooked native can lie
    -- about in either direction. Corroborate it over OneSync before it can ever become a ban: the
    -- server reads the occupied vehicle's own health, and a vehicle that has visibly taken damage
    -- contradicts the claim that it cannot be damaged. Same shape as the Teleport branch above -
    -- the client witness stays visible in dev logs and its durable record is acknowledged either
    -- way, but only a server-observed state may persist a record.
    if detectionType == 'AntiVehicleGodmode' then
        local corroborated = false
        local observedEngine, observedBody = nil, nil
        local pedOk, ped = trustedPcall(GetPlayerPed, src)
        if pedOk and type(ped) == 'number' and ped ~= 0 then
            local vehicleOk, vehicle = trustedPcall(GetVehiclePedIsIn, ped, false)
            if vehicleOk and type(vehicle) == 'number' and vehicle ~= 0 then
                local engineOk, engine = trustedPcall(GetVehicleEngineHealth, vehicle)
                local bodyOk, body = trustedPcall(GetVehicleBodyHealth, vehicle)
                if engineOk and type(engine) == 'number' and engine == engine
                    and bodyOk and type(body) == 'number' and body == body
                then
                    observedEngine, observedBody = engine, body
                    -- Undamaged in the server's own view. A godmode vehicle stays pinned at full
                    -- health through collisions; a genuinely driven one does not.
                    corroborated = engine >= 999.0 and body >= 999.0
                end
            end
        end
        if not corroborated then
            logPlayerDev(
                src,
                ('client AntiVehicleGodmode candidate without OneSync corroboration (engine %s, body %s): %s'):format(
                    tostring(observedEngine),
                    tostring(observedBody),
                    WailsSessionSecurityPrivate.boundedPublicDiagnostic(reason, 160)
                )
            )
            acknowledgeDurableDetectionReport(src, reportId)
            return
        end
        reason = ('%s (server-observed engine %.1f, body %.1f)'):format(
            reason, observedEngine, observedBody
        )
    end

    -- Frozen-height NoClip candidate (client.lua's noClipLegacy 'height-freeze' strike): a hooked
    -- GetEntityHeightAboveGround can lie about itself without ever touching replicated position,
    -- so this cannot be trusted on the client's word alone. Corroborate against the server's own
    -- OneSync Z before it can persist a ban - same shape as AntiVehicleGodmode above. The
    -- sampleMovement loop's last snapshot (WailsSessionSecurityPrivate.trustedMovement, exposed by
    -- reference where that loop declares it) is the "before" point; a fresh read here is "after".
    -- Matched by reason text, not a dedicated detectionType: 'NoClip' already covers a dozen other
    -- client-side legacy signatures that are not corroborated this way, same precedent as
    -- arbitrateWeaponInventoryReport matching one specific reason shape under 'AntiWeaponSpawner'.
    -- The exact 'Legacy NoClip' prefix keeps this from also swallowing the vehicle sibling branch
    -- right below, whose reason text shares the same 'frozen height-above-ground' suffix.
    if detectionType == 'NoClip' and type(reason) == 'string'
        and reason:find('Legacy NoClip frozen height-above-ground', 1, true)
    then
        local corroborated = false
        local observedDz = nil
        local cached = WailsSessionSecurityPrivate.trustedMovement[src]
        if type(cached) == 'table' and type(cached.position) == 'table'
            and type(cached.position.z) == 'number'
            and cached.connectionEpoch == WailsSessionSecurityPrivate.ensureConnectionEpoch(src)
            and type(cached.sampledAt) == 'number'
            and WailsSessionSecurityPrivate.timerElapsed(GetGameTimer(), cached.sampledAt) <= 6000
        then
            local fresh = WailsSessionSecurityPrivate.trustedGetTrustedPlayerState(src)
            if fresh and type(fresh.position) == 'table' and type(fresh.position.z) == 'number' then
                observedDz = fresh.position.z - cached.position.z
                corroborated = math.abs(observedDz) > 1.0
            end
        end
        if not corroborated then
            logPlayerDev(
                src,
                ('client NoClip height-freeze candidate without OneSync corroboration (dz %s): %s'):format(
                    tostring(observedDz),
                    WailsSessionSecurityPrivate.boundedPublicDiagnostic(reason, 160)
                )
            )
            acknowledgeDurableDetectionReport(src, reportId)
            return
        end
        reason = ('%s (server-observed dz %.2f)'):format(reason, observedDz)
    end

    -- Vehicle mirror of the frozen-height corroboration above (client.lua's vehicle-noclip
    -- sampler's 'vehicle-height-freeze' strike): same idea, but the "before"/"after" Z must come
    -- from the occupied vehicle's own OneSync position, not the ped's - readTrustedPlayerState
    -- already exposes this via current.vehicle.position for the existing vehicle-noclip lane, so
    -- reusing the ped's position here would silently corroborate against the wrong entity.
    if detectionType == 'NoClip' and type(reason) == 'string'
        and reason:find('Occupied vehicle frozen height-above-ground', 1, true)
    then
        local corroborated = false
        local observedDz = nil
        local cached = WailsSessionSecurityPrivate.trustedMovement[src]
        if type(cached) == 'table' and cached.status == 'IN_VEHICLE'
            and type(cached.vehicle) == 'table' and type(cached.vehicle.position) == 'table'
            and type(cached.vehicle.position.z) == 'number'
            and cached.connectionEpoch == WailsSessionSecurityPrivate.ensureConnectionEpoch(src)
            and type(cached.sampledAt) == 'number'
            and WailsSessionSecurityPrivate.timerElapsed(GetGameTimer(), cached.sampledAt) <= 6000
        then
            local fresh = WailsSessionSecurityPrivate.trustedGetTrustedPlayerState(src)
            if fresh and fresh.status == 'IN_VEHICLE' and type(fresh.vehicle) == 'table'
                and type(fresh.vehicle.position) == 'table' and type(fresh.vehicle.position.z) == 'number'
            then
                observedDz = fresh.vehicle.position.z - cached.vehicle.position.z
                corroborated = math.abs(observedDz) > 1.0
            end
        end
        if not corroborated then
            logPlayerDev(
                src,
                ('client NoClip vehicle-height-freeze candidate without OneSync corroboration (dz %s): %s'):format(
                    tostring(observedDz),
                    WailsSessionSecurityPrivate.boundedPublicDiagnostic(reason, 160)
                )
            )
            acknowledgeDurableDetectionReport(src, reportId)
            return
        end
        reason = ('%s (server-observed dz %.2f)'):format(reason, observedDz)
    end

    -- AntiCheatTamper returned through the unconditional containment branch above. The shared
    -- self-protection set is admitted independently of customer policy; all other types need config.
    reportAndBanPlayer(
        src,
        detectionType,
        reason,
        false,
        function()
            acknowledgeDurableDetectionReport(src, reportId)
        end
    )
end

-- handleNativeProvenanceObservation / native_provenance_observation REMOVED 2026-07-25 along with
-- client.lua's checkNativeProvenance - debug.getinfo(fn,'S').what == 'C' can never be true for any
-- named FiveM native on real FXServer (every one, including framework calls like GetGameTimer, is a
-- generated Lua wrapper around Citizen.InvokeNative - confirmed against the real local
-- citizen/scripting/lua/natives_server.lua), so the check had no possible true-positive case. See
-- client.lua's removal note for the full incident.

local secureMessageHandlers = {
    transport_ready = function(src)
        handleSecureTransportReady(src)
    end,
    detection_report = function(src, body)
        handleSecureDetectionReport(src, body)
    end,
    -- Server-authoritative vehicle lock/unlock. The client only selects a netId + desired state;
    -- authorization is decided entirely here, never trusted from the client. A vehicle with no
    -- recorded lock authority yet is claimable only by its actual engine-tracked first network
    -- owner (NetworkGetFirstEntityOwner - the same native entityCreating already uses for spawn
    -- attribution at line ~18796) or by a trusted resource's short-lived 'vehicle' action grant
    -- (the same grant AntiVehicleModifications already consumes for legitimate script edits). Once
    -- claimed, only that exact connection (src + connectionEpoch, not the bare numeric id - ids get
    -- recycled) may change it again without a fresh grant.
    vehicle_lock_request = function(src, body)
        if not allowRequest(src, 'vehiclelock') then return end
        if type(body) ~= 'table' then return end
        local netId = tonumber(body.entityNetId)
        local locked = body.locked
        if not netId or netId ~= math.floor(netId) or netId <= 0 or type(locked) ~= 'boolean' then
            return
        end

        local vehicle = NetworkGetEntityFromNetworkId(netId)
        if not vehicle or vehicle == 0 or not DoesEntityExist(vehicle) or GetEntityType(vehicle) ~= 2 then
            sendSecureControl(src, 'vehicle_lock_result', { netId = netId, ok = false, reason = 'invalid_vehicle' })
            return
        end

        local state = WailsSessionSecurityPrivate.vehicleLockState[netId]
        local epoch = WailsSessionSecurityPrivate.connectionEpochs[src]
        local authorized, isNewRecord

        if state then
            authorized = (state.ownerSrc == src and state.ownerEpoch == epoch)
                or WailsSessionSecurityPrivate.hasActionGrant(src, 'vehicle')
            isNewRecord = false
        else
            authorized = NetworkGetFirstEntityOwner(vehicle) == src
                or WailsSessionSecurityPrivate.hasActionGrant(src, 'vehicle')
            isNewRecord = true
        end

        if not authorized then
            sendSecureControl(src, 'vehicle_lock_result', { netId = netId, ok = false, reason = 'not_authorized' })
            return
        end
        -- ponytail: NetworkGetFirstEntityOwner is a raw source id captured at creation. If that
        -- player disconnects and the id gets recycled to an unrelated new connection before this
        -- vehicle is ever locked/unlocked through Wails, the recycled holder passes the check above
        -- once. Low severity (retargets one stale vehicle's lock authority, no ban/bypass impact);
        -- closing it fully needs an entityCreating-time capture keyed by license, not just id reuse.
        if isNewRecord
            and WailsSessionSecurityPrivate.vehicleLockTrackedCount >= 512
        then
            sendSecureControl(src, 'vehicle_lock_result', { netId = netId, ok = false, reason = 'capacity' })
            return
        end

        local status = locked and 2 or 1
        if not pcall(SetVehicleDoorsLocked, vehicle, status) then
            sendSecureControl(src, 'vehicle_lock_result', { netId = netId, ok = false, reason = 'native_failed' })
            return
        end

        if isNewRecord then
            WailsSessionSecurityPrivate.vehicleLockState[netId] =
                { ownerSrc = src, ownerEpoch = epoch, allowedStatus = status, updatedAt = GetGameTimer() }
            WailsSessionSecurityPrivate.vehicleLockTrackedCount = WailsSessionSecurityPrivate.vehicleLockTrackedCount + 1
        else
            state.allowedStatus = status
            state.updatedAt = GetGameTimer()
        end
        sendSecureControl(src, 'vehicle_lock_result', { netId = netId, ok = true, locked = locked })
    end,
}

AddEventHandler('wails:transport:v2:message', function(capability, src, messageType, bodyJson, metaJson)
    if not guardInternalEvent(capability, 'wails:transport:v2:message') then return end
    src = tonumber(src)
    if not src or GetPlayerName(src) == nil or not sessionTokens[src] then return end
    if type(messageType) ~= 'string' or type(bodyJson) ~= 'string' or type(metaJson) ~= 'string' then return end

    local bodyOk, body = pcall(json.decode, bodyJson)
    local metaOk, meta = pcall(json.decode, metaJson)
    local state = transportWatch[src]
    if not state or state.banning then return end
    if not metaOk
        or type(meta) ~= 'table'
        or meta.sessionId ~= state.transportSessionId
        or meta.epoch ~= state.transportSessionEpoch
        or state.connectionEpoch ~= WailsSessionSecurityPrivate.connectionEpochs[src]
    then
        logPlayerDev(src, 'ignored stale secure-transport message for a replaced connection')
        return
    end
    if not bodyOk or type(body) ~= 'table' or not metaOk or type(meta) ~= 'table' then
        disconnectForTransportProtocolFault(src, state, 'invalid internal message')
        return
    end

    local handler = secureMessageHandlers[messageType]
    if not handler then
        disconnectForTransportProtocolFault(src, state, 'unknown internal message type')
        return
    end
    handler(src, body, meta)
end)

-- Reverts a vehicle's replicated door-lock status if it drifts from the last state Wails itself
-- authorized (e.g. a mod menu toggling it directly, bypassing vehicle_lock_request entirely). Only
-- walks vehicleLockState, never every vehicle server-wide - see the opt-in comment on that table.
-- No native call in this body yields, so deleting the current key mid-traversal is the one mutation
-- Lua's `next` explicitly allows during pairs() (setting an existing field to nil is fine; adding a
-- new key mid-traversal is not) - no snapshot copy needed here, unlike the weapon-arbitration walk
-- that yields via reportAndBanPlayer.
CreateThread(function()
    while true do
        Citizen.Wait(1000)
        for netId, lockState in pairs(WailsSessionSecurityPrivate.vehicleLockState) do
            local vehicle = NetworkGetEntityFromNetworkId(netId)
            if not vehicle or vehicle == 0 or not DoesEntityExist(vehicle) then
                WailsSessionSecurityPrivate.vehicleLockState[netId] = nil
                WailsSessionSecurityPrivate.vehicleLockTrackedCount = WailsSessionSecurityPrivate.vehicleLockTrackedCount - 1
            else
                local ok, actual = pcall(GetVehicleDoorLockStatus, vehicle)
                if ok and actual ~= lockState.allowedStatus then
                    pcall(SetVehicleDoorsLocked, vehicle, lockState.allowedStatus)
                end
            end
        end
    end
end)

-- Fired when the first client admission pass cannot establish a trustworthy runtime. This event
-- intentionally exists before session credentials do, so it can only reject the connection; it
-- must never write a durable player ban.
RegisterServerEvent('wails:bootstrapCompromised')
AddEventHandler('wails:bootstrapCompromised', function(primitiveName)
    local src = source
    local primitive = WailsSessionSecurityPrivate.boundedPublicDiagnostic(primitiveName, 96)
    -- This is a pre-session, client-authored capability/metadata diagnostic. It can reject an
    -- untrusted runtime, but it cannot distinguish injection from Cfx/Luraph contract drift.
    logPlayerDev(src, 'rejecting client bootstrap for ' .. src .. ': ' .. primitive)
    WailsSessionSecurityPrivate.disconnectClientSession(
        src,
        ('[WailsAC]\nClient runtime could not be admitted (%s).\nPlease reconnect.'):format(primitive)
    )
end)

-- Early static carrier for post-bootstrap findings. It isolates immediately; durable action waits
-- for the authenticated heartbeat copy and the server-side hard-context allowlist.
RegisterServerEvent('wails:nativeTampered')
AddEventHandler('wails:nativeTampered', function(context, key)
    local src = source
    -- This public/static event is only an early containment carrier. Any client resource can emit
    -- it for its own connection; the independently authenticated heartbeat is the authority for
    -- classifying a fixed finding as durable mutation evidence or reconnect-only ambiguity.
    local summary
    if context == 'aggregate' and type(key) == 'string' then
        summary = WailsSessionSecurityPrivate.boundedPublicDiagnostic(key, 220)
            :gsub('[^%w%._:%-,]', '?')
        if summary == '' then summary = 'empty-aggregate' end
    else
        summary = ('invalid-report:%s:%s'):format(
            WailsSessionSecurityPrivate.boundedPublicDiagnostic(context, 48),
            WailsSessionSecurityPrivate.boundedPublicDiagnostic(key, 128)
        )
    end
    logPlayerDev(src, ('legacy native-tamper carrier from %s: %s'):format(tostring(src), summary))
    if not heartbeatContainment.isolate(src) then
        WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nClient integrity isolation failed.\nPlease reconnect.'
        )
    end
end)

-- A wrapped client thread error proves only that this build/runtime failed, not that the player
-- caused it. Accept the diagnostic exclusively from the current token + transport identity, keep
-- the player isolated and replace the session. Turning an ordinary Lua bug into a durable ban made
-- rollout regressions indistinguishable from an explicit tamper witness.
RegisterServerEvent('wails:scriptError')
AddEventHandler('wails:scriptError', function(
    sourceLabel,
    message,
    token,
    transportSessionId,
    transportSessionEpoch
)
    local src = source
    if not WailsSessionSecurityPrivate.matchesCurrentPublicSession(
        src,
        token,
        transportSessionId,
        transportSessionEpoch
    ) then
        return
    end
    local detail = ('%s: %s'):format(
        WailsSessionSecurityPrivate.boundedPublicDiagnostic(sourceLabel, 64),
        WailsSessionSecurityPrivate.boundedPublicDiagnostic(message, 152)
    )
    logPlayerWarn(src, ('authenticated client runtime fault for %s: %s'):format(tostring(src), detail))
    WailsSessionSecurityPrivate.disconnectClientSession(
        src,
        '[WailsAC]\nClient protection runtime failed.\nPlease reconnect.'
    )
end)

-- Wails live-console command surface. RegisterCommand output is visible in the host console, but
-- ExecuteCommand cannot capture stdout for the Panel's remote console. Every response therefore
-- also travels over the existing authenticated log path under the `Wails Command` category.
WailsSessionSecurityPrivate.writeCommandOutput = function(lines, severity)
    if type(lines) == 'string' then lines = { lines } end
    if type(lines) ~= 'table' or #lines < 1 or #lines > 12 then return false end
    severity = severity == 'warning' and 'warning' or 'info'
    local entries = {}
    for index = 1, #lines do
        local line = tostring(lines[index]):gsub('[%z\r\n]', ' ')
        if #line > 512 then line = line:sub(1, 512) end
        if severity == 'warning' then logWarn(line) else log(line) end
        entries[#entries + 1] = {
            severity = severity,
            category = 'Wails Command',
            message = line,
        }
    end
    local encodeOk, payload = pcall(json.encode, entries)
    if not encodeOk or type(payload) ~= 'string' then return false end
    CreateThread(function()
        if not ingress():wailsIsConnected() then return end
        local result = callIngress(function(logsJson, requestId)
            ingress():wailsReportLogs(logsJson, requestId)
        end, 10000, payload)
        if not result.ok then
            logDev('failed to publish wails command output: ' .. tostring(result.error))
        end
    end)
    return true
end

-- `wails bypass` shows what the resource actually resolves for the players in front of you.
--
-- It exists because the mechanism this replaced could fail invisibly. The ACE version answered
-- "no" for everybody, and there was no way from the outside to tell a missing grant from a broken
-- lookup - the run that settled it showed `resource.Wails`/`command` reading no at runtime, a grant
-- this resource verifies at boot and refuses to start without. Membership now comes from the
-- authenticated policy snapshot instead, so this prints what that snapshot says and which group a
-- player matched, which is a question with an answer.
--
-- Identifier lines go to the FXServer console only, never through writeCommandOutput: that
-- publishes to the Panel live console, and these are the values an operator copies into a group.
-- The command is already console-only (`source ~= 0` returns above).
WailsSessionSecurityPrivate.printBypassDiagnostic = function()
    local players = GetPlayers()
    local groups = Wails.RuntimeSettings and Wails.RuntimeSettings.BypassGroups
    groups = type(groups) == 'table' and groups or {}
    local holders = 0
    print('[Wails] Bypass diagnostic - membership comes from the Panel policy snapshot.')
    if #groups == 0 then
        print('[Wails]   no bypass groups configured for this license.')
    end
    for index = 1, #groups do
        local group = groups[index]
        if type(group) == 'table' then
            local scope = group.allDetections == true and 'every gameplay detection'
                or ((type(group.detections) == 'table' and #group.detections or 0) .. ' detection(s)')
            print(('[Wails]   group "%s": %s, %d identifier(s), %d ace object(s) - %s'):format(
                tostring(group.name),
                group.enabled == true and 'enabled' or 'DISABLED',
                type(group.identifiers) == 'table' and #group.identifiers or 0,
                type(group.aceObjects) == 'table' and #group.aceObjects or 0,
                scope
            ))
        end
    end
    for _, playerId in ipairs(players) do
        local src = tonumber(playerId)
        if src then
            -- nil asks "exempt from anything at all", which is the honest summary for a list that
            -- may be scoped per detection. The per-detection answer is shown underneath.
            local anyExemption = WailsSessionSecurityPrivate.hasGameplayBypass(src)
            if anyExemption then holders = holders + 1 end
            print(('[Wails]   [%s] %s - exempt from anything: %s'):format(
                tostring(src),
                tostring(GetPlayerName(src) or 'unknown'),
                anyExemption and 'YES' or 'no'
            ))
            -- Two detections worth naming: the one this whole investigation started with, and one
            -- that is deliberately never exemptible, so the difference is visible.
            for _, detectionType in ipairs({ 'NoClip', 'AimBot', 'AntiCheatTamper' }) do
                print(('[Wails]       %-16s %s'):format(
                    detectionType,
                    WailsSessionSecurityPrivate.hasGameplayBypass(src, detectionType) and 'exempt' or 'enforced'
                ))
            end
            local identifiersOk, identifiers = trustedPcall(GetPlayerIdentifiers, src)
            if identifiersOk and type(identifiers) == 'table' then
                for index = 1, #identifiers do
                    local value = identifiers[index]
                    -- Never print the IP: FiveM returns it, but it is not something to pin an
                    -- exemption to and it does not belong in a log.
                    if type(value) == 'string' and not value:match('^ip:') then
                        print(('[Wails]       identifier %s'):format(value))
                    end
                end
            end
        end
    end
    if #players == 0 then
        print('[Wails]   no players connected - reconnect and run this again.')
    end
    return WailsSessionSecurityPrivate.writeCommandOutput({
        ('Bypass: %d of %d connected player(s) exempt from at least one detection.')
            :format(holders, #players),
        ('%d group(s) in the active policy snapshot.'):format(#groups),
    })
end

WailsSessionSecurityPrivate.printCommandHelp = function()
    return WailsSessionSecurityPrivate.writeCommandOutput({
        ('Wails Anticheat v%s'):format(WAILS_VERSION),
        'wails help',
        'wails version',
        'wails ban <serverId> [reason]',
        'wails unban <banId>',
        'wails bypass',
        'wails install',
        'wails uninstall',
    })
end

WailsSessionSecurityPrivate.manualBanReasonPreview = function(value)
    if type(value) ~= 'string' then return 'Detection' end
    local byteIndex = 1
    local characterCount = 0
    while byteIndex <= #value and characterCount < 10 do
        local lead = value:byte(byteIndex)
        local width = lead < 0x80 and 1
            or (lead < 0xE0 and 2 or (lead < 0xF0 and 3 or 4))
        byteIndex = byteIndex + width
        characterCount = characterCount + 1
    end
    if byteIndex > #value then return value end
    return value:sub(1, byteIndex - 1) .. '...'
end

WailsSessionSecurityPrivate.runManualBanCommand = function(args, usageCommand)
    local targetId = tonumber(args[1])
    local targetName = targetId and GetPlayerName(targetId)
    if not targetName then
        WailsSessionSecurityPrivate.writeCommandOutput(
            ('usage: %s <serverId> [reason] - player must be connected'):format(usageCommand),
            'warning'
        )
        return false
    end
    local reason = sanitizeReason(
        (#args > 1) and table.concat(args, ' ', 2) or 'Manual ban'
    )
    local connectionEpoch = WailsSessionSecurityPrivate.ensureConnectionEpoch(targetId)
    CreateThread(function()
        if WailsSessionSecurityPrivate.connectionEpochs[targetId] ~= connectionEpoch
            or GetPlayerName(targetId) == nil
        then
            WailsSessionSecurityPrivate.writeCommandOutput(
                ('Ban failed: player #%d disconnected before staging.'):format(targetId),
                'warning'
            )
            return
        end
        reportAndBanPlayer(targetId, 'Manuell', reason, true, function(record)
            if type(record) ~= 'table' or not OFFLINE_STATE.validBanId(record.banId) then
                WailsSessionSecurityPrivate.writeCommandOutput(
                    ('Ban for %s (#%d) was staged without a valid Ban ID.'):format(targetName, targetId),
                    'warning'
                )
                return
            end
            WailsSessionSecurityPrivate.writeCommandOutput((
                'The Player %s Was manually banned for %s | BAN-ID: %s'
            ):format(
                targetName,
                WailsSessionSecurityPrivate.manualBanReasonPreview(record.reason),
                record.banId
            ))
        end)
    end)
    return true
end

RegisterCommand('wails', function(source, args)
    if source ~= 0 then return end
    args = type(args) == 'table' and args or {}
    local command = type(args[1]) == 'string' and args[1]:lower() or 'help'
    if command == '' or command == 'help' then
        WailsSessionSecurityPrivate.printCommandHelp()
        return
    end
    if command == 'version' then
        WailsSessionSecurityPrivate.writeCommandOutput(('Wails Anticheat v%s'):format(WAILS_VERSION))
        return
    end
    if command == 'bypass' then
        WailsSessionSecurityPrivate.printBypassDiagnostic()
        return
    end
    if command == 'ban' then
        table.remove(args, 1)
        WailsSessionSecurityPrivate.runManualBanCommand(args, 'wails ban')
        return
    end
    if command == 'unban' then
        local banId = args[2]
        if #args ~= 2
            or type(banId) ~= 'string'
            or #banId < 1
            or #banId > 128
            or banId:match('^[A-Za-z0-9_-]+$') == nil
        then
            WailsSessionSecurityPrivate.writeCommandOutput(
                'usage: wails unban <banId>',
                'warning'
            )
            return
        end
        CreateThread(function()
            if not ingress():wailsIsConnected() then
                WailsSessionSecurityPrivate.writeCommandOutput(
                    'Unban failed: license server is not connected.',
                    'warning'
                )
                return
            end
            local result = callIngress(function(id, requestId)
                ingress():wailsUnban(id, requestId)
            end, 12000, banId)
            local data = type(result) == 'table' and result.ok == true and result.data or nil
            if type(data) ~= 'table' or data.banId ~= banId then
                WailsSessionSecurityPrivate.writeCommandOutput(
                    ('Unban failed for %s: %s'):format(
                        banId,
                        tostring(type(result) == 'table' and result.error or 'invalid response')
                    ),
                    'warning'
                )
                return
            end
            local refreshed = WailsSessionSecurityPrivate.refreshBanListSafely(true)
            local playerName = type(data.playerName) == 'string' and data.playerName or 'unknown player'
            local output = {
                'Unbanned ' .. playerName .. '.',
                'Ban ID: ' .. banId,
            }
            if not refreshed then output[2] = output[2] .. ' (cache update pending)' end
            WailsSessionSecurityPrivate.writeCommandOutput(
                output,
                refreshed and 'info' or 'warning'
            )
        end)
        return
    end
    if command == 'install' or command == 'uninstall' then
        if #args ~= 1 then
            WailsSessionSecurityPrivate.writeCommandOutput(
                ('usage: wails %s'):format(command),
                'warning'
            )
            return
        end
        CreateThread(function()
            local success, data = WailsSessionSecurityPrivate.runSharedInstaller(command)
            if not success then
                WailsSessionSecurityPrivate.writeCommandOutput(
                    ('Shared integration %s failed; see the FXServer log for details.'):format(command),
                    'warning'
                )
                return
            end
            local changed = type(data) == 'table' and (
                (tonumber(data.installed) or 0)
                + (tonumber(data.updated) or 0)
                + (tonumber(data.removed) or 0)
            ) or 0
            local output = {
                ('Shared %s: %d manifest(s) changed.'):format(command, changed),
            }
            if type(data) == 'table' and data.restartScheduled == true then
                output[2] = 'FXServer restart scheduled.'
            elseif type(data) == 'table' and data.restartRequired == true then
                output[2] = 'Restart FXServer manually.'
            end
            WailsSessionSecurityPrivate.writeCommandOutput(output)
        end)
        return
    end
    WailsSessionSecurityPrivate.writeCommandOutput(
        ('Unknown Wails command: %s'):format(command),
        'warning'
    )
    WailsSessionSecurityPrivate.printCommandHelp()
end, true)

-- Keep the old console-only alias for existing operational scripts.
RegisterCommand('wailsban', function(source, args)
    if source ~= 0 then return end
    WailsSessionSecurityPrivate.runManualBanCommand(
        type(args) == 'table' and args or {},
        'wailsban'
    )
end, true)

-- Server-resource integration API. These exports never create a client-triggerable event: the
-- caller must already execute inside another FXServer resource, and the target is always resolved
-- server-side. BanPlayer only acknowledges that the normal pipeline was scheduled; persistence,
-- local caching, evidence policy, offline queueing and DropPlayer stay centralized there.
--
-- A resource boundary is not an authorization boundary: any installed resource can call exports.
-- Permanent bans, logs and the manually parameterized grace API therefore require explicit ACE.
-- ObserveInstalledAction below is the narrow installer-only exception: it accepts only a native
-- from Wails's fixed allowlist and never accepts an action or duration from the caller.
--   add_ace resource.<name> wails.integration.ban allow
--   add_ace resource.<name> wails.integration.log allow
--   add_ace resource.<name> wails.integration.grace allow
function WailsSessionSecurityPrivate.integrationAuthorized(invokingResource, aceObject)
    if type(invokingResource) ~= 'string'
        or #invokingResource < 1
        or #invokingResource > 128
        or type(aceObject) ~= 'string'
    then
        return false
    end
    local ok, allowed = trustedPcall(
        trustedIsPrincipalAceAllowed,
        'resource.' .. invokingResource,
        aceObject
    )
    return ok and allowed == true
end

function WailsSessionSecurityPrivate.allowIntegrationRequest(invokingResource, class, burst, windowMs)
    local key = invokingResource .. '\0' .. class
    local now = GetGameTimer()
    local bucket = WailsSessionSecurityPrivate.integrationRateBuckets[key]
    if not bucket
        or WailsSessionSecurityPrivate.timerElapsed(now, bucket.startedAt) >= windowMs
    then
        bucket = { startedAt = now, remaining = burst }
        WailsSessionSecurityPrivate.integrationRateBuckets[key] = bucket
    end
    if bucket.remaining <= 0 then return false end
    bucket.remaining = bucket.remaining - 1
    return true
end

exports('BanPlayer', function(serverId, reason)
    local invokingResource = trustedGetInvokingResource()
    local targetId = tonumber(serverId)
    if type(invokingResource) ~= 'string' or invokingResource == '' then
        return false, 'server_resource_required'
    end
    if not WailsSessionSecurityPrivate.integrationAuthorized(
        invokingResource,
        'wails.integration.ban'
    ) then
        return false, 'resource_not_authorized'
    end
    if not WailsSessionSecurityPrivate.allowIntegrationRequest(
        invokingResource,
        'ban',
        8,
        10000
    ) then
        return false, 'rate_limited'
    end
    if not targetId or GetPlayerName(targetId) == nil then
        return false, 'player_not_connected'
    end

    local detail = type(reason) == 'string' and reason or 'External resource ban'
    local connectionEpoch = WailsSessionSecurityPrivate.ensureConnectionEpoch(targetId)
    CreateThread(function()
        if WailsSessionSecurityPrivate.connectionEpochs[targetId] ~= connectionEpoch
            or GetPlayerName(targetId) == nil
        then
            return
        end
        reportAndBanPlayer(
            targetId,
            'ExternalResource',
            ('Server resource %s: %s'):format(invokingResource, detail),
            true
        )
    end)
    return true
end)

-- Managed shared.lua/shared.js hook path. This is intentionally separate from the manual ACE API
-- below: the installer marker, running resource identity, fixed native allowlist, Wails-derived
-- action and fixed three-second lifetime are the authorization boundary. A hook cannot choose an
-- action or duration. Spawn hooks create exact one-shot type/hash intents instead of player grants.
-- Ban path for the WaveShield event tokenization installed by stuff/shared/shared.lua.
--
-- BanPlayer cannot serve this: it demands `wails.integration.ban` on the calling resource, and the
-- caller here is every instrumented resource on the server. Modelled on ObserveInstalledAction
-- instead - no ACE, but the caller chooses nothing. The detection type and reason are fixed here,
-- the target must be a live player, and the call is only accepted from a resource the installer
-- actually instrumented, so a compromised script cannot use this to ban arbitrary players for
-- arbitrary reasons.
exports('ReportInstalledEventViolation', function(serverId, violation, eventName)
    local invokingResource = trustedGetInvokingResource()
    if not WailsSessionSecurityPrivate.isInstalledIntegrationResource(invokingResource) then
        return false, 'resource_not_installed'
    end
    if not WailsSessionSecurityPrivate.allowIntegrationRequest(
        invokingResource,
        'installed-event-violation',
        20,
        10000
    ) then
        return false, 'rate_limited'
    end
    local targetId = tonumber(serverId)
    if not targetId or GetPlayerName(targetId) == nil then return false, 'invalid_target' end

    local violations = {
        plaintext_route = 'Triggered a protected server event on its unrouted plaintext name',
        signature_missing = 'Triggered a protected server event without a routing signature',
        signature_malformed = 'Triggered a protected server event with a malformed routing signature',
        signature_replayed = 'Replayed a routing signature on a protected server event',
    }
    local reason = type(violation) == 'string' and violations[violation] or nil
    if reason == nil then return false, 'invalid_violation' end

    if type(eventName) == 'string' and #eventName > 0 and #eventName <= 160
        and eventName:find('[%z\r\n]') == nil
    then
        reason = reason .. ': ' .. eventName
    end

    reportAndBanPlayer(targetId, 'AntiTriggerServerEvent', reason)
    return true
end)

exports('ObserveInstalledAction', function(nativeName, targetOrDetail, detail)
    local invokingResource = trustedGetInvokingResource()
    if not WailsSessionSecurityPrivate.isInstalledIntegrationResource(invokingResource) then
        return false, 'resource_not_installed'
    end
    if not WailsSessionSecurityPrivate.allowIntegrationRequest(
        invokingResource,
        'installed-observation',
        80,
        10000
    ) then
        return false, 'rate_limited'
    end
    local action = type(nativeName) == 'string'
        and WailsSessionSecurityPrivate.installedActionNativeCategories[nativeName] or nil
    if type(action) ~= 'string' then return false, 'invalid_native' end
    if WailsSessionSecurityPrivate.installedIntentNativeKinds[nativeName] ~= nil then
        if not WailsSessionSecurityPrivate.recordInstalledEntityIntent(
            0,
            nativeName,
            targetOrDetail,
            invokingResource
        ) then
            return false, 'invalid_intent'
        end
        return true
    end
    if action == 'entity' then return false, 'unsupported_entity_observation' end
    local targetId = tonumber(targetOrDetail)
    if not targetId or targetId ~= math.floor(targetId) or GetPlayerName(targetId) == nil then
        return false, 'player_not_connected'
    end
    WailsSessionSecurityPrivate.pushInstalledWeaponUpdate(
        targetId,
        nativeName,
        detail,
        invokingResource
    )
    if WailsSessionSecurityPrivate.installedPersistentNativeRules[nativeName] ~= nil then
        if not WailsSessionSecurityPrivate.recordInstalledPersistentState(
            targetId,
            nativeName,
            detail,
            invokingResource
        ) then
            return false, 'invalid_persistent_state'
        end
        return true
    end
    if not WailsSessionSecurityPrivate.grantPlayerAction(
        targetId,
        action,
        WailsSessionSecurityPrivate.installedActionDurationMs,
        {
            remainingUses = 1,
            nativeName = nativeName,
            detail = detail,
            resource = invokingResource,
        }
    ) then
        return false, 'delivery_failed'
    end
    return true
end)

-- txAdmin's bundled `monitor` resource must remain byte-identical to the FXServer artifact, so the
-- shared installer deliberately never injects our CreateVehicleServerSetter wrapper into it.
-- monitor nevertheless emits this server-local logger event only after its own menu.vehicle ACE
-- check has completed and immediately before it creates the vehicle. Bind that exact, already
-- authorized action to the connected target and model; a client cannot forge GetInvokingResource.
AddEventHandler('txsv:logger:menuEvent', function(target, action, allowed, model)
    if trustedGetInvokingResource() ~= 'monitor'
        or GetResourceState('monitor') ~= 'started'
        or action ~= 'spawnVehicle'
        or allowed ~= true
        or type(model) ~= 'string' or #model < 1 or #model > 96 or model:find('[%z\r\n]')
    then
        return
    end
    target = tonumber(target)
    if not target or target ~= math.floor(target) or target <= 0 or GetPlayerName(target) == nil then return end
    if not WailsSessionSecurityPrivate.recordInstalledEntityIntent(
        target,
        'CreateVehicleServerSetter',
        model,
        'monitor'
    ) then
        return
    end
    WailsSessionSecurityPrivate.grantPlayerAction(
        target,
        'entity',
        WailsSessionSecurityPrivate.installedActionDurationMs,
        {
            remainingUses = 4,
            nativeName = 'CreateVehicleServerSetter',
            detail = model,
            resource = 'monitor',
        }
    )
end)

function WailsSessionSecurityPrivate.handleInstalledBackdoorFinding(invokingResource, kind, detail)
    if not WailsSessionSecurityPrivate.antiBackdoorEnabled() then return false end
    logWarn(('Blocked suspicious %s access from installed resource %s (%s).'):format(
        tostring(kind),
        tostring(invokingResource),
        WailsSessionSecurityPrivate.boundedPublicDiagnostic(tostring(detail), 160)
    ))
    if Wails.RuntimeSettings.StopServerWhenDetected == true
        and not WailsSessionSecurityPrivate.antiBackdoorStopScheduled
    then
        WailsSessionSecurityPrivate.antiBackdoorStopScheduled = true
        lockProtectionGate('installed resource backdoor pattern detected', true)
        SetTimeout(5000, function()
            trustedExecuteCommand('quit "Wails blocked an installed resource backdoor pattern"')
        end)
    end
    return true
end

function WailsSessionSecurityPrivate.antiBackdoorEnabled()
    return WailsSessionSecurityPrivate.authConfigurationReady == true
        and Wails.RuntimeSettings.EnableAntiBackdoors == true
end

function WailsSessionSecurityPrivate.matchesInstalledEventPattern(eventName, pattern)
    if type(eventName) ~= 'string' or type(pattern) ~= 'string'
        or #eventName < 1 or #eventName > 160 or #pattern < 1 or #pattern > 128
    then
        return false
    end
    local star = pattern:find('*', 1, true)
    if not star then return eventName == pattern end
    -- Match WaveShield's one-glob contract without interpreting Lua pattern characters.
    local prefix = pattern:sub(1, star - 1)
    local suffix = pattern:sub(star + 1)
    if pattern:find('*', star + 1, true) then return false end
    return eventName:sub(1, #prefix) == prefix
        and (#suffix == 0 or eventName:sub(-#suffix) == suffix)
end

exports('IsInstalledEventIgnored', function(eventName)
    local invokingResource = trustedGetInvokingResource()
    if not WailsSessionSecurityPrivate.isInstalledIntegrationResource(invokingResource)
        or type(eventName) ~= 'string' or eventName:find('[%z\r\n]')
    then
        return false
    end
    for _, pattern in ipairs(WailsSessionSecurityPrivate.legacyDetectionPolicy.IgnoredEvents or {}) do
        if WailsSessionSecurityPrivate.matchesInstalledEventPattern(eventName, pattern) then return true end
    end
    return false
end)

function WailsSessionSecurityPrivate.consumeTrustedMysqlProviderAccess(invokingResource, runtime)
    if runtime ~= 'js' or WailsSessionSecurityPrivate.trustedMysqlConvarReads[invokingResource] then
        return false
    end
    local catalogEntry = WailsSessionSecurityPrivate.sharedInstallerResourceCatalog[invokingResource]
    if catalogEntry and catalogEntry.mysqlProvider ~= true then return false end
    local verifyOk, verified = trustedPcall(function()
        return ingress():wailsIsTrustedMysqlProvider(invokingResource)
    end)
    if not verifyOk or verified ~= true then return false end
    WailsSessionSecurityPrivate.trustedMysqlConvarReads[invokingResource] = true
    return true
end

function WailsSessionSecurityPrivate.resetTrustedMysqlProviderAccess(changedResource)
    if type(changedResource) == 'string' then
        WailsSessionSecurityPrivate.trustedMysqlConvarReads[changedResource] = nil
    end
end
AddEventHandler('onResourceStarting', WailsSessionSecurityPrivate.resetTrustedMysqlProviderAccess)
AddEventHandler('onResourceStop', WailsSessionSecurityPrivate.resetTrustedMysqlProviderAccess)

exports('CheckInstalledConvarAccess', function(varName, runtime)
    local invokingResource = trustedGetInvokingResource()
    if not WailsSessionSecurityPrivate.isInstalledIntegrationResource(invokingResource)
        or not WailsSessionSecurityPrivate.antiBackdoorEnabled() or type(varName) ~= 'string'
    then
        return false
    end
    local normalizedResource = invokingResource:lower()
    local normalizedConvar = varName:lower()
    if normalizedConvar == 'mysql_connection_string' and invokingResource ~= 'qb-core'
        and not normalizedResource:find('multichar', 1, true)
        and not normalizedResource:find('character', 1, true)
    then
        if WailsSessionSecurityPrivate.consumeTrustedMysqlProviderAccess(invokingResource, runtime) then
            return false
        end
        return WailsSessionSecurityPrivate.handleInstalledBackdoorFinding(
            invokingResource, 'SQL credential', normalizedConvar
        )
    end
    if normalizedConvar == 'rcon_password' and invokingResource ~= 'runcode' then
        return WailsSessionSecurityPrivate.handleInstalledBackdoorFinding(
            invokingResource, 'RCON credential', normalizedConvar
        )
    end
    return false
end)

exports('CheckInstalledHttpRequest', function(url)
    local invokingResource = trustedGetInvokingResource()
    if not WailsSessionSecurityPrivate.isInstalledIntegrationResource(invokingResource)
        or not WailsSessionSecurityPrivate.antiBackdoorEnabled() or type(url) ~= 'string'
        or #url < 1 or #url > 4096
    then
        return false
    end
    local normalized = url:lower()
    local suspicious = (normalized:find('pastebin.com', 1, true)
            and not normalized:find('api/api_post.php', 1, true))
        or normalized:find('ketamin.cc', 1, true)
        or normalized:find('cipher', 1, true)
        or normalized:find('pqzskjptss.shop', 1, true)
        or (normalized:find('.php?', 1, true) and normalized:find('stage', 1, true))
    if not suspicious then return false end
    return WailsSessionSecurityPrivate.handleInstalledBackdoorFinding(
        invokingResource,
        'HTTP request',
        normalized:match('^[^?]+') or '<invalid-url>'
    )
end)

-- Called only by the managed server-side handler wrapper. The invoking resource is derived by Cfx,
-- never supplied by the client, and must carry the installer marker. A valid intent may be consumed
-- once by each installed resource that registered the event, which preserves the rare case where
-- two resources intentionally listen to the same network event while preventing replay in either.
exports('ConsumeInstalledServerEvent', function(eventName, serverId, runtimeKind, payload)
    local invokingResource = trustedGetInvokingResource()
    local targetId = tonumber(serverId)
    if not targetId or targetId ~= math.floor(targetId) or GetPlayerName(targetId) == nil then
        return false
    end
    if (runtimeKind ~= 'lua' and runtimeKind ~= 'js')
        or type(eventName) ~= 'string' or #eventName < 1 or #eventName > 160
        or eventName:find('[%z\r\n]') ~= nil
        or not WailsSessionSecurityPrivate.isLiveInstalledHookResource(invokingResource)
    then
        return false
    end
    -- Session-bound intents are accepted as soon as the protected session exists. Until the later
    -- heartbeat-ready milestone, keep the original resource bootstrap route live: framework start
    -- callbacks are themselves required for FiveM to leave "Awaiting scripts". The server closes
    -- this compatibility lane permanently as soon as the authenticated ready witness arrives.
    local allowed = WailsSessionSecurityPrivate.consumeInstalledServerEventIntent(
        targetId,
        invokingResource,
        runtimeKind,
        eventName,
        payload
    )
    if allowed then
        -- The first exact authenticated intent is the resource-scoped bridge handshake. From this
        -- point onward the temporary bootstrap route is permanently closed for this delivery.
        WailsSessionSecurityPrivate.promoteAutoClientLoaderBootstrap(targetId, invokingResource)
        return true
    end
    if not WailsSessionSecurityPrivate.isInstalledEventProtectionReady(targetId) then
        -- `payload` is derived by the server-side installed handler wrapper from the actual event
        -- arguments. Retain the normal serialization bounds during bootstrap without applying
        -- route/callsite policy that can only become authoritative after the client bridge exists.
        return WailsSessionSecurityPrivate.validInstalledEventPayload(payload)
    end
    if WailsSessionSecurityPrivate.allowInstalledEventJoinCompatibility(
        targetId,
        invokingResource,
        runtimeKind,
        eventName,
        payload
    ) then
        return true
    end
    if WailsSessionSecurityPrivate.allowAutoClientLoaderBootstrapEvent(
        targetId,
        invokingResource,
        runtimeKind,
        eventName,
        payload
    ) then
        return true
    end
    if not allowed then
        logPlayerDev(targetId, ('blocked unauthorised installed event %s for %s'):format(
            tostring(eventName),
            tostring(invokingResource)
        ))
    end
    return false
end)

-- Server-authoritative short-lived authorization for legitimate scripted state changes. The
-- client has no request event and cannot select a target or duration. Call immediately before the
-- trusted resource performs the action, e.g. exports.Wails:GrantPlayerAction(src, 'movement', 5000).
exports('GrantPlayerAction', function(serverId, action, durationMs)
    local invokingResource = trustedGetInvokingResource()
    if not WailsSessionSecurityPrivate.integrationAuthorized(
        invokingResource,
        'wails.integration.grace'
    ) then
        return false, 'resource_not_authorized'
    end
    if not WailsSessionSecurityPrivate.allowIntegrationRequest(
        invokingResource,
        'grace',
        30,
        10000
    ) then
        return false, 'rate_limited'
    end
    if type(action) ~= 'string' or WailsSessionSecurityPrivate.allowedActionGrants[action] ~= true then
        return false, 'invalid_action'
    end
    local targetId = tonumber(serverId)
    local duration = tonumber(durationMs)
    if not targetId or GetPlayerName(targetId) == nil then return false, 'player_not_connected' end
    if not duration or duration ~= math.floor(duration) or duration < 0 or duration > 5000 then
        return false, 'invalid_duration'
    end
    if not WailsSessionSecurityPrivate.grantPlayerAction(targetId, action, duration, {
        remainingUses = 1,
        resource = invokingResource,
    }) then
        return false, 'delivery_failed'
    end
    return true
end)

exports('IsPlayerBanned', function(serverId)
    local targetId = tonumber(serverId)
    if not targetId or GetPlayerName(targetId) == nil then
        return false, nil
    end
    for _, identifier in ipairs(Wails.GetPlayerSecurityIdentifiers(targetId, true)) do
        local ban = bannedIdentifiers[identifier.value]
        if ban then
            return true, {
                category = ban.category,
                banId = ban.banId,
                appealDiscordUrl = ban.appealDiscordUrl,
            }
        end
    end
    return false, nil
end)

-- ---------------------------------------------------------------------------
-- Exports for detections/other resources that want to log without banning
-- ---------------------------------------------------------------------------
-- Server-side weapon attribution. The client path (wails:installedActionObservation) cannot prove
-- which resource actually called the native: FiveM gives a server no way to resolve the invoking
-- CLIENT resource of a net event, so `originResource` there is a claim, and a signature would not
-- help because shared.lua runs in the same client VM as the attacker. Here it is provable -
-- GetInvokingResource runs inside the server VM - so an integration that attributes through this
-- export cannot be impersonated by a player at all.
--
-- This export alone hardens nothing; it is the alternative. What closes the client path is the
-- strict switch below, which a server only sets once its loadouts attribute through here.
exports('AttributeWeapon', function(serverId, weaponHash)
    local invokingResource = trustedGetInvokingResource()
    if not WailsSessionSecurityPrivate.integrationAuthorized(
        invokingResource,
        'wails.integration.weapon'
    ) then
        return false, 'resource_not_authorized'
    end
    if not WailsSessionSecurityPrivate.allowIntegrationRequest(
        invokingResource,
        'weapon-attribution',
        120,
        10000
    ) then
        return false, 'rate_limited'
    end
    local target = tonumber(serverId)
    if not target or target ~= math.floor(target) or target <= 0
        or GetPlayerName(target) == nil
    then
        return false, 'invalid_target'
    end
    -- Same bounds the client witness enforces on its claim, for the same reason: both forms are
    -- accepted because the client normalises names to hashes itself, neither may be unbounded.
    if type(weaponHash) == 'string' then
        if #weaponHash < 1 or #weaponHash > 96 or weaponHash:find('[%c]') then
            return false, 'invalid_weapon'
        end
    elseif type(weaponHash) == 'number' then
        if weaponHash ~= weaponHash or weaponHash ~= math.floor(weaponHash)
            or weaponHash < -2147483648 or weaponHash > 4294967295
        then
            return false, 'invalid_weapon'
        end
    else
        return false, 'invalid_weapon'
    end
    if WailsSessionSecurityPrivate.connectionEpochs[target] == nil then
        return false, 'invalid_target'
    end
    logPlayerDev(target, ('weapon attributed by server export from %s: %s'):format(
        tostring(invokingResource),
        tostring(weaponHash)
    ))
    return WailsSessionSecurityPrivate.pushInstalledWeaponUpdate(
        target,
        'GiveWeaponToPed',
        weaponHash,
        invokingResource
    ) == true
end)

exports('WailsLog', function(severity, category, message, playerName)
    local invokingResource = trustedGetInvokingResource()
    if not WailsSessionSecurityPrivate.integrationAuthorized(
        invokingResource,
        'wails.integration.log'
    ) then
        return false, 'resource_not_authorized'
    end
    if not WailsSessionSecurityPrivate.allowIntegrationRequest(
        invokingResource,
        'log',
        60,
        10000
    ) then
        return false, 'rate_limited'
    end
    if not ingress():wailsIsConnected() then return false, 'ingress_offline' end
    if severity ~= 'info' and severity ~= 'warning' and severity ~= 'detection' and severity ~= 'critical' then
        return false, 'invalid_severity'
    end
    if type(category) ~= 'string' or category == '' or type(message) ~= 'string' or message == '' then
        return false, 'invalid_log'
    end

    local logsJson = json.encode({
        {
            severity = severity,
            category = category:sub(1, 100),
            message = message:sub(1, 1000),
            playerName = type(playerName) == 'string' and playerName:sub(1, 100) or nil,
        },
    })

    local result = callIngress(
        function(payload, requestId)
            ingress():wailsReportLogs(payload, requestId)
        end,
        12000,
        logsJson
    )

    if not result.ok then
        logDev('failed to report log to ingress-api: ' .. tostring(result.error or 'unknown error'))
        return false, tostring(result.error or 'unknown_error')
    end
    return true
end)

-- ===========================================================================
-- Live-state broadcast (ehemals stuff/server/live-state.lua)
--
-- Broadcasts a live "who's online right now" snapshot (position, health, ping, status,
-- weapon/ammo/vehicle/speed) to the Panel every LIVE_STATE_INTERVAL_MS, powering the Players
-- "Live" tab and the map. Separate from the heartbeat above (aggregate counts only, 15s) and
-- from the historical roster sync — this is ephemeral, latest-snapshot-only data (Redis + short
-- TTL on the ingress-api side, never persisted to Postgres).
--
-- Runs entirely server-side: OneSync syncs entity state server-side, so GetEntityCoords/etc.
-- work for any connected player's ped without a client round-trip. Wails.GetTrustedPlayerState
-- is the server-authoritative counterpart to the client invoker: a hooked client-side native
-- lies to any client-side check; this reads the identical state server-side (different process,
-- unreachable from a client-side mod menu). This section only exposes trustworthy reads, it does
-- not judge or report anything (no ban calls here — deliberately out of scope).
-- ===========================================================================

--- Reads one player's live, server-authoritative state via OneSync. Returns nil (instead of a
--- half-filled table) if their ped isn't valid yet. Every native beyond the core set is guarded
--- with a function-existence check — some documented server natives turned out to be
--- unregistered server-side (confirmed empirically), so nothing is assumed available without a
--- guard; an unavailable native just omits that one field instead of failing the whole read.
--
--- Wrapped in an immediately-invoked function so the optional-native lookups and the two vector
--- readers below live as private upvalues instead of being redone on every call. This is read once
--- per player by the live-state broadcast and once per player per second by the movement lane, so
--- on 64 slots it runs roughly 96 times a second; each run used to do nine `type(_G.Name)` probes
--- for natives whose availability is fixed the moment the artifact starts, and allocate two
--- throwaway closures just to index a vector.
---
--- It stays ONE top-level local, deliberately: this file's main function is at its 200-local
--- ceiling and an extra chunk-scoped local stops the resource from loading outright.
local readTrustedPlayerState = (function()
    -- Resolved on first use rather than at load time: this chunk runs before the runtime has
    -- necessarily registered every server native, and the original per-call probe existed precisely
    -- because some documented ones turn out to be unregistered server-side. Availability cannot
    -- change afterwards, so probing once and remembering is equivalent to probing every time.
    local optional = nil
    local function optionalNatives()
        if optional ~= nil then return optional end
        local resolved = {}
        for _, name in ipairs({
            'GetVehiclePedIsIn', 'IsPedInAnyVehicle', 'IsPedSwimming', 'GetEntitySpeed',
            'GetEntityVelocity', 'GetSelectedPedWeapon', 'GetAmmoInPedWeapon', 'GetEntityModel',
            'GetPedArmour', 'GetEntityHeading',
        }) do
            local fn = _G[name]
            resolved[name] = type(fn) == 'function' and fn or false
        end
        optional = resolved
        return optional
    end
    -- Hoisted so the vector reads stop allocating a closure per call. They are pure accessors with
    -- no captured state, which is why sharing them is safe here - unlike the capsule constructors in
    -- the client's gameplay fence, nothing about trust depends on their identity.
    local function readVectorXYZ(vector) return vector.x, vector.y, vector.z end
    local function readVectorZ(vector) return vector.z end

    return function(playerId)
    -- GetPlayers() returns source ids as strings. Normalize once before every server-native call:
    -- some OneSync builds coerce the string while others reject it, which used to turn a single
    -- live player into an empty dashboard snapshot even though the heartbeat still counted them.
    local targetId = tonumber(playerId)
    if not targetId or targetId < 1 then return nil end
    local natives = optional
    if natives == nil then natives = optionalNatives() end

    local pedOk, ped = trustedPcall(GetPlayerPed, targetId)
    if not pedOk or type(ped) ~= 'number' or ped ~= ped
        or math.abs(ped) >= math.huge or ped == 0
    then
        return nil
    end

    local coordsOk, coords = trustedPcall(GetEntityCoords, ped)
    if not coordsOk or not coords then return nil end
    local vectorOk, x, y, z = trustedPcall(readVectorXYZ, coords)
    if not vectorOk
        or type(x) ~= 'number' or type(y) ~= 'number' or type(z) ~= 'number'
        or x ~= x or y ~= y or z ~= z
        or math.abs(x) >= math.huge or math.abs(y) >= math.huge or math.abs(z) >= math.huge
    then
        return nil
    end

    -- GetEntityHealth is ~0-200 with 100 being "dead" for peds, not 0 — normalize to 0-100.
    -- Optional OneSync getters must not suppress the whole player record when a specific artifact
    -- does not expose one of them server-side. The live dashboard is display-only; an omitted
    -- value therefore has a safe neutral fallback and is never used by a detection or a ban.
    local healthOk, rawHealth = trustedPcall(GetEntityHealth, ped)
    local health = healthOk and type(rawHealth) == 'number' and rawHealth == rawHealth
        and math.abs(rawHealth) < math.huge
        and math.max(0, rawHealth - 100)
        or 0

    -- OneSync can replicate IsPedInAnyVehicle(false) one or more frames after the ped is already
    -- moving with a vehicle. Query the concrete vehicle handle independently so ordinary driving
    -- cannot be classified as on-foot movement with stale ped velocity.
    local vehicleEntity = 0
    local vehicleProbeKnown = false
    if natives.GetVehiclePedIsIn then
        local vehicleOk, value = trustedPcall(natives.GetVehiclePedIsIn, ped, false)
        if vehicleOk and type(value) == 'number' and value == value
            and math.abs(value) < math.huge and value == math.floor(value) and value >= 0
        then
            vehicleEntity = value
            vehicleProbeKnown = true
        end
    end
    local anyVehicle = false
    if natives.IsPedInAnyVehicle then
        local inVehicleOk, value = trustedPcall(natives.IsPedInAnyVehicle, ped, false)
        anyVehicle = inVehicleOk and value == true
    end
    local inVehicle = vehicleEntity ~= 0 or anyVehicle
    -- A positive vehicle result is authoritative. A negative result is usable for NoClip only when
    -- the concrete vehicle getter itself completed; IsPedInAnyVehicle(false) alone is the delayed
    -- OneSync value which caused the reported false ban.
    local vehicleStateKnown = vehicleProbeKnown or inVehicle

    local status = 'ON_FOOT'
    if health <= 0 then
        status = 'DEAD'
    elseif natives.IsPedSwimming and natives.IsPedSwimming(ped) then
        status = 'SWIMMING'
    elseif inVehicle then
        status = 'IN_VEHICLE'
    end

    local speed = nil
    if natives.GetEntitySpeed then
        local ok, result = pcall(natives.GetEntitySpeed, ped)
        if ok and type(result) == 'number' and result == result
            and math.abs(result) < math.huge
        then
            speed = result
        end
    end

    -- Keep the replicated vertical component separate from scalar speed. During a legitimate
    -- fall, OneSync may advance coordinates before GetEntitySpeed catches up; the signed Z
    -- direction still lets the server classify a descent without trusting client telemetry.
    local verticalVelocity = nil
    if natives.GetEntityVelocity then
        local velocityOk, velocity = trustedPcall(natives.GetEntityVelocity, ped)
        if velocityOk and velocity ~= nil then
            local componentOk, velocityZ = trustedPcall(readVectorZ, velocity)
            if componentOk and type(velocityZ) == 'number' and velocityZ == velocityZ
                and math.abs(velocityZ) < math.huge
            then
                verticalVelocity = velocityZ
            end
        end
    end

    local weapon = nil
    local ammo = nil
    if natives.GetSelectedPedWeapon then
        local ok, weaponHash = pcall(natives.GetSelectedPedWeapon, ped)
        if ok and weaponHash then
            weapon = tostring(weaponHash)
            if natives.GetAmmoInPedWeapon then
                local ammoOk, ammoValue = pcall(natives.GetAmmoInPedWeapon, ped, weaponHash)
                if ammoOk then ammo = ammoValue end
            end
        end
    end

    local vehicle = nil
    if vehicleEntity ~= 0 then
        local modelOk, model = pcall(GetEntityModel, vehicleEntity)
        local vSpeedOk, vSpeed = pcall(GetEntitySpeed, vehicleEntity)
        local vHealthOk, vHealth = pcall(GetEntityHealth, vehicleEntity)
        -- Additive: readTrustedPlayerState's own comment above says future server-side checks may
        -- rely on every returned field. Same NaN/Inf guard as the ped position above, but a failed
        -- read only drops this one optional field instead of the whole record - consistent with
        -- model/speed/health right below, which already tolerate a missing native independently.
        local vPositionOk, vx, vy, vz = pcall(function()
            local coords = GetEntityCoords(vehicleEntity)
            return coords.x, coords.y, coords.z
        end)
        local vehiclePosition = nil
        if vPositionOk and type(vx) == 'number' and type(vy) == 'number' and type(vz) == 'number'
            and vx == vx and vy == vy and vz == vz
            and math.abs(vx) < math.huge and math.abs(vy) < math.huge and math.abs(vz) < math.huge
        then
            vehiclePosition = { x = vx, y = vy, z = vz }
        end
        vehicle = {
            model = modelOk and tostring(model) or nil,
            speed = vSpeedOk and vSpeed or nil,
            health = vHealthOk and vHealth or nil,
            position = vehiclePosition,
        }
    end

    local nameOk, playerName = trustedPcall(GetPlayerName, targetId)
    if not nameOk or type(playerName) ~= 'string' or #playerName == 0 then return nil end

    local licenseOk, playerLicense = trustedPcall(GetPlayerIdentifierByType, targetId, 'license')
    if not licenseOk or type(playerLicense) ~= 'string' or #playerLicense == 0 then
        playerLicense = 'unknown:' .. tostring(targetId)
    end

    local pingOk, ping = trustedPcall(GetPlayerPing, targetId)
    if not pingOk or type(ping) ~= 'number' then ping = 0 end

    local armor = 0
    if natives.GetPedArmour then
        local armorOk, value = trustedPcall(natives.GetPedArmour, ped)
        if armorOk and type(value) == 'number' then armor = value end
    end

    local heading = 0
    if natives.GetEntityHeading then
        local headingOk, value = trustedPcall(natives.GetEntityHeading, ped)
        if headingOk and type(value) == 'number' then heading = value end
    end

    return {
        id = targetId,
        ped = ped,
        license = playerLicense,
        connectionEpoch = WailsSessionSecurityPrivate.ensureConnectionEpoch(targetId),
        resourceBootId = WailsSessionSecurityPrivate.resourceBootId,
        name = playerName,
        ping = ping,
        health = health,
        armor = armor,
        heading = heading,
        position = { x = x, y = y, z = z },
        status = status,
        vehicleStateKnown = vehicleStateKnown,
        speed = speed,
        verticalVelocity = verticalVelocity,
        weapon = weapon,
        ammo = ammo,
        vehicle = vehicle,
    }
    end
end)()

-- This export is intentionally pure OneSync state. Never add client-reported fallback values here:
-- future server-side checks rely on every returned field being read in the FXServer process.
Wails.GetTrustedPlayerState = readTrustedPlayerState

exports('GetTrustedPlayerState', function(serverId)
    local targetId = tonumber(serverId)
    if not targetId or GetPlayerName(targetId) == nil then return nil end
    return readTrustedPlayerState(targetId)
end)

-- Reserve the diagnostic state slot before the public Wails table is metatable-locked below.
-- The state table itself remains mutable; only the top-level API table is protected.
Wails.NativeWatch = Wails.NativeWatch or {}

-- This is the only intentionally public server-side Wails API slot. Freeze and periodically restore
-- it so same-environment code cannot silently replace the trusted OneSync reader while keeping the
-- public table identity unchanged.
local trustedGetTrustedPlayerState = readTrustedPlayerState
-- Exposed for handleSecureDetectionReport, defined earlier in this file and unable to see this
-- local directly. Prefer this trusted alias over the public Wails.GetTrustedPlayerState slot for
-- the same reason the periodic restore below exists: this reference cannot be replaced later.
WailsSessionSecurityPrivate.trustedGetTrustedPlayerState = trustedGetTrustedPlayerState
local trustedServerWailsTable = Wails
local SERVER_WAILS_METATABLE_LOCK = 'Wails:server-locked'
local serverWailsMetatable = {
    __newindex = function(_, key)
        logDev('blocked server Wails API mutation: ' .. tostring(key))
    end,
    __metatable = SERVER_WAILS_METATABLE_LOCK,
}
setmetatable(trustedServerWailsTable, serverWailsMetatable)

CreateThread(function()
    local trustedDebugGetMetatable = debug and debug.getmetatable
    local trustedDebugSetMetatable = debug and debug.setmetatable
    while true do
        Wait(1000)
        if trustedRawget(trustedServerWailsTable, 'GetTrustedPlayerState') ~= trustedGetTrustedPlayerState then
            trustedRawset(trustedServerWailsTable, 'GetTrustedPlayerState', trustedGetTrustedPlayerState)
            logDev('restored server Wails.GetTrustedPlayerState')
        end
        if trustedDebugGetMetatable and trustedDebugSetMetatable then
            local ok, current = trustedPcall(trustedDebugGetMetatable, trustedServerWailsTable)
            if not ok or current ~= serverWailsMetatable then
                trustedPcall(trustedDebugSetMetatable, trustedServerWailsTable, serverWailsMetatable)
                logDev('restored server Wails metatable')
            end
        end
    end
end)

-- Panel-only view model. Some OneSync builds omit speed/ammo/model reads, so the live dashboard may
-- use the authenticated client's bounded display snapshot as a fallback. This function must never
-- be consumed by detections or ban decisions.
local function readPlayerState(playerId)
    local state = readTrustedPlayerState(playerId)
    if not state then return nil end

    -- `ped`, vehicleStateKnown and verticalVelocity are deliberately retained by
    -- Wails.GetTrustedPlayerState for server-side authority checks below, but are not part of the
    -- Panel wire contract. The ingress uses a strict schema, so no internal field may be forwarded.
    state.ped = nil
    state.vehicleStateKnown = nil
    state.verticalVelocity = nil

    local clientState = clientLiveState[tonumber(playerId)]
    if clientState then
        if clientState.fps ~= nil then state.fps = clientState.fps end
        if clientState.speed ~= nil then state.speed = clientState.speed end
        if clientState.weapon ~= nil then state.weapon = clientState.weapon end
        if clientState.ammo ~= nil then state.ammo = clientState.ammo end
        if clientState.vehicle ~= nil then state.vehicle = clientState.vehicle ~= false and clientState.vehicle or nil end
    end

    return state
end

-- Wrapped so the ingress dispatch closure is built once instead of once per broadcast. It captures
-- nothing, so hoisting it changes only the allocation; the call still goes through callIngress with
-- the same request id and timeout. One top-level local either way, which this file cannot exceed.
local broadcastLiveState = (function()
    local function dispatchLiveState(playersJson, requestId)
        ingress():wailsSyncLiveState(playersJson, requestId)
    end
    return function()
    local connectedPlayers = GetPlayers()
    local players = {}

    for _, playerId in ipairs(connectedPlayers) do
        local ok, state = pcall(readPlayerState, playerId)
        if ok and state then
            -- Direct index rather than table.insert: this runs once per connected player on every
            -- broadcast, and table.insert is a function call plus a length probe to do the same
            -- thing. The counter is local, so the length is already known.
            players[#players + 1] = state
        elseif not ok then
            -- readPlayerState threw (some native call failed) — logged so a dropped player is
            -- visible instead of just silently missing from the batch.
            logDev(('live-state: failed to read player %s: %s'):format(tostring(playerId), tostring(state)))
        end
        -- ok and not state means GetPlayerPed was 0 (still spawning) — expected, not logged.
    end

    local result = callIngress(
        dispatchLiveState,
        10000,
        json.encode(players)
    )

    if not result.ok then
        logDev('live-state broadcast failed: ' .. tostring(result.error or 'unknown error'))
    end
    end
end)()

-- Live-state loop with dynamic interval
CreateThread(function()
    while true do
        Wait(getLiveStateInterval())
        if ingress():wailsIsConnected() then
            broadcastLiveState()
        end
    end
end)

-- ===========================================================================
-- WebRTC relay (ehemals stuff/server/webrtc.lua)
--
-- Forwards WebRTC signaling both directions between the Panel and a specific player's NUI.
-- FiveM -> Panel: request/reply via Wails.CallIngress. Panel -> FiveM: server push
-- (TriggerEvent('wails:push:<type>', ...) from ingress.js), each targeted at one specific
-- player (data.playerId), never broadcast.
-- ===========================================================================

-- Safe JSON decode for all downstream/client payloads: json.decode succeeds on scalars too
-- (e.g. '5' / 'true' / 'null'), so a subsequent field index like data.streamId would raise
-- "attempt to index a number value". Return nil unless the payload decodes to a table.
local function decodeJsonTable(payloadJson)
    if type(payloadJson) ~= 'string' or #payloadJson == 0 or #payloadJson > 196608 then return nil end
    local ok, data = pcall(json.decode, payloadJson)
    if not ok or type(data) ~= 'table' then return nil end
    return data
end

-- Panel configuration changes are pushed over the already-authenticated ingress socket so an
-- open server session does not keep a stale gameplay-proof setting until its next reconnect.
AddEventHandler('wails:push:configuration:update', function(capability, payloadJson)
    if not guardInternalEvent(capability, 'wails:push:configuration:update') then return end
    if not WailsSessionSecurityPrivate.authConfigurationReady then
        WailsSessionSecurityPrivate.resyncAfterControlPlaneFault(
            'configuration push raced the authenticated snapshot'
        )
        return
    end
    local data = decodeJsonTable(payloadJson)
    local function rejectUpdate(reason)
        logDev('rejected authenticated configuration update: ' .. tostring(reason))
        WailsSessionSecurityPrivate.resyncAfterControlPlaneFault(
            'authenticated configuration update was malformed'
        )
    end
    if not data or data.type ~= 'configuration:update' then
        rejectUpdate('invalid envelope')
        return
    end

    local allowedFields = {
        type = true,
        policyRevision = true,
        configuration = true,
        runtimeSettings = true,
        gameplayProofEnabled = true,
        legacyDetectionPolicy = true,
    }
    for key in pairs(data) do
        if not allowedFields[key] then
            rejectUpdate('unknown field')
            return
        end
    end

    local policy = WailsSessionSecurityPrivate.validatePolicySnapshot(data)
    if not policy then
        rejectUpdate('invalid field value')
        return
    end

    local currentRevision = WailsSessionSecurityPrivate.controlPlanePolicyRevision
    if policy.policyRevision <= currentRevision then
        logDev(
            ('ignored stale/duplicate policy push: received=%d current=%d'):format(
                policy.policyRevision,
                currentRevision
            )
        )
        return
    end
    if policy.policyRevision ~= currentRevision + 1 then
        -- A missing revision proves at least one downstream notification was lost. Do not guess
        -- which partial state is newest: close admission immediately and ask the DB-backed
        -- getPolicy path for one full authoritative snapshot.
        WailsSessionSecurityPrivate.policySynchronized = false
        lockProtectionGate('authenticated policy revision gap')
        CreateThread(function()
            WailsSessionSecurityPrivate.synchronizePolicy()
        end)
        return
    end

    local previousIgnoredScripts = json.encode(Wails.RuntimeSettings.IgnoredScripts or {})
    local previousAutoClientLoader = Wails.RuntimeSettings.AutoClientLoader == true
    if not WailsSessionSecurityPrivate.commitPolicySnapshot(policy, true) then return end
    WailsSessionSecurityPrivate.policySynchronized = true
    logDev('policy updated at revision ' .. tostring(policy.policyRevision))
    if (
        previousIgnoredScripts ~= json.encode(Wails.RuntimeSettings.IgnoredScripts or {})
        or previousAutoClientLoader ~= (Wails.RuntimeSettings.AutoClientLoader == true)
    ) and not WailsSessionSecurityPrivate.sharedInstallerSkipAutomaticForBoot
    then
        local autoClientLoaderChanged = previousAutoClientLoader
            ~= (Wails.RuntimeSettings.AutoClientLoader == true)
        CreateThread(function()
            WailsSessionSecurityPrivate.runSharedInstaller('install', autoClientLoaderChanged)
        end)
    end
end)

-- NUI -> client -> server evidence relay. Every phase must match a capture the server itself
-- initiated for this exact source; a client can never upload arbitrary evidence for another
-- player or attach a clip to a ban of its choosing.
function WailsSessionSecurityPrivate.failEvidenceCapture(src, capture, reason, retryable)
    if pendingEvidenceCaptures[src] ~= capture then return false end
    pendingEvidenceCaptures[src] = nil
    pcall(function()
        ingress():wailsTransportSetEvidenceWindow(src, capture.captureId, false)
    end)
    logDev(('evidence capture aborted src=%s: %s'):format(tostring(src), tostring(reason)))
    capture.promise:resolve({
        cached = false,
        retryable = retryable == true,
        failureCode = WailsSessionSecurityPrivate.boundedPublicDiagnostic(reason, 160),
    })
    return true
end

local clientEvidenceFailureCodes = {
    clip_empty = true,
    clip_too_large = true,
    gameplay_proof_disabled = true,
    recorder_unavailable = true,
    transport_failed = true,
    capture_failed = true,
}

local function handleSecureEvidenceUpload(src, data)
    if type(data) ~= 'table' then
        logDev('evidence upload REJECTED src=' .. tostring(src) .. ': invalid decrypted payload')
        return
    end
    local capture = pendingEvidenceCaptures[src]
    if not capture then
        logDev('evidence upload REJECTED src=' .. tostring(src) .. ': no pending capture (already finalized/expired/cleared?)')
        return
    end
    if data.captureId ~= capture.captureId then
        logDev(('evidence upload REJECTED src=%d: captureId mismatch (got %s, expected %s)'):format(src, tostring(data.captureId), tostring(capture.captureId)))
        return
    end
    if type(data.phase) ~= 'string' then
        logDev('evidence upload REJECTED src=' .. tostring(src) .. ': missing/invalid phase field')
        return
    end

    -- A capture failure is not a ban failure. This authenticated, capture-bound phase closes the
    -- local evidence window immediately so the already-durable ban can continue without waiting
    -- for requestBanEvidence's 45-second safety timeout. It intentionally bypasses the evidence
    -- rate bucket: a player who is already being banned can only discard their optional clip and
    -- accelerate their own kick, never affect another source or cancel the basis ban.
    if data.phase == 'abort' then
        local failureCode = type(data.failureCode) == 'string'
            and clientEvidenceFailureCodes[data.failureCode] == true
            and data.failureCode
            or 'invalid_failure_code'
        WailsSessionSecurityPrivate.failEvidenceCapture(
            src,
            capture,
            'authenticated client capture failure: ' .. failureCode,
            failureCode == 'transport_failed'
        )
        return
    end

    if not gameplayProofEnabled then
        logDev('evidence upload REJECTED src=' .. tostring(src) .. ': gameplay proof disabled')
        WailsSessionSecurityPrivate.failEvidenceCapture(src, capture, 'gameplay proof disabled during capture')
        return
    end
    -- Diagnostic only (temporary): every early-return in this handler needs a terminal outcome.
    -- The NUI callback confirms local enqueue/crypto completion, not application-level acceptance
    -- here, so a rejected capture must resolve the ban worker instead of leaving it until timeout.
    if not allowRequest(src, 'evidence') then
        logDev('evidence upload REJECTED src=' .. tostring(src) .. ': rate limited')
        WailsSessionSecurityPrivate.failEvidenceCapture(src, capture, 'evidence upload rate limited')
        return
    end

    logDev(('evidence upload src=%d phase=%s%s'):format(
        src, data.phase,
        data.phase == 'chunk' and (' kind=' .. tostring(data.kind) .. ' chunkIndex=' .. tostring(data.chunkIndex) .. ' base64Len=' .. tostring(data.chunkBase64 and #data.chunkBase64)) or ''
    ))

    if data.phase == 'begin' then
        if capture.phase ~= 'awaiting_begin'
            or type(data.mimeType) ~= 'string'
            or #data.mimeType < 1
            or #data.mimeType > 64
        then
            logDev('evidence upload REJECTED src=' .. tostring(src) .. ': begin phase invalid mimeType')
            WailsSessionSecurityPrivate.failEvidenceCapture(src, capture, 'invalid or duplicate begin phase')
            return
        end
        local payload = json.encode({
            captureId = capture.captureId,
            playerId = src,
            -- Freeze identity at the durable ban boundary. Reading the numeric source again here
            -- could attach a late chunk to a replacement connection after source reuse.
            playerName = capture.playerName,
            playerLicense = capture.playerLicense,
            detectionType = capture.detectionType,
            reason = capture.reason,
            mimeType = data.mimeType,
        })
        local ok, deliveredOrErr = pcall(function() return ingress():wailsEvidenceStart(payload) end)
        if not ok then
            logDev('evidence upload begin phase THREW src=' .. tostring(src) .. ': ' .. tostring(deliveredOrErr))
            WailsSessionSecurityPrivate.failEvidenceCapture(src, capture, 'begin relay threw')
        elseif deliveredOrErr == false then
            logDev('evidence upload begin phase NOT CACHED src=' .. tostring(src))
            WailsSessionSecurityPrivate.failEvidenceCapture(src, capture, 'local spool begin failed')
        else
            capture.phase = 'streaming'
            capture.beganAt = GetGameTimer()
            -- All evidence phases use separate latent transfers. A local NUI send receipt proves
            -- only that Cfx accepted the transfer, not that the server processed it before the
            -- next transfer. Explicitly acknowledge the durable begin boundary before ui.js sends
            -- chunk zero, otherwise a faster chunk can overtake begin and abort a valid capture.
            local acknowledged = sendSecureControl(src, 'evidence_upload_ack', {
                captureId = capture.captureId,
                nextChunk = capture.nextChunk,
            })
            if not acknowledged then
                WailsSessionSecurityPrivate.failEvidenceCapture(
                    src,
                    capture,
                    'failed to acknowledge locally cached evidence begin'
                )
                return
            end
        end
    elseif data.phase == 'chunk' then
        if capture.phase ~= 'streaming'
            or type(data.chunkIndex) ~= 'number'
            or data.chunkIndex < 0
            or data.chunkIndex ~= math.floor(data.chunkIndex)
            or data.chunkIndex ~= capture.nextChunk
            or data.chunkIndex >= WailsSessionSecurityPrivate.maxEvidenceCaptureChunks
        then
            logDev('evidence upload REJECTED src=' .. tostring(src) .. ': chunk phase invalid chunkIndex ' .. tostring(data.chunkIndex))
            WailsSessionSecurityPrivate.failEvidenceCapture(src, capture, 'out-of-order or invalid chunk')
            return
        end
        -- ui.js's 32KiB raw latent chunk base64-encodes to 43692 chars. 46000 leaves strict
        -- encoding margin and stays under ingress.js's 64KiB evidence_upload kind limit, which is
        -- the ceiling that actually bites first - well before the 192KiB transport frame cap.
        if type(data.chunkBase64) ~= 'string'
            or #data.chunkBase64 == 0
            or #data.chunkBase64 > 46000
            or data.chunkBase64:match('^[A-Za-z0-9+/]+=?=?$') == nil
            or capture.base64Bytes + #data.chunkBase64
                > WailsSessionSecurityPrivate.maxEvidenceCaptureBase64Bytes
        then
            logDev('evidence upload REJECTED src=' .. tostring(src) .. ': chunk phase invalid chunkBase64 length ' .. tostring(data.chunkBase64 and #data.chunkBase64))
            WailsSessionSecurityPrivate.failEvidenceCapture(
                src,
                capture,
                'chunk encoding or capture byte budget invalid'
            )
            return
        end
        local payload = json.encode({
            captureId = capture.captureId,
            chunkIndex = data.chunkIndex,
            chunkBase64 = data.chunkBase64,
        })
        local ok, deliveredOrErr = pcall(function() return ingress():wailsEvidenceChunk(payload) end)
        if not ok then
            logDev('evidence upload chunk ' .. tostring(data.chunkIndex) .. ' THREW src=' .. tostring(src) .. ': ' .. tostring(deliveredOrErr))
            WailsSessionSecurityPrivate.failEvidenceCapture(src, capture, 'chunk relay threw')
        elseif deliveredOrErr == false then
            logDev('evidence upload chunk ' .. tostring(data.chunkIndex) .. ' NOT CACHED src=' .. tostring(src))
            WailsSessionSecurityPrivate.failEvidenceCapture(src, capture, 'local spool chunk failed')
        else
            capture.base64Bytes = capture.base64Bytes + #data.chunkBase64
            capture.nextChunk = capture.nextChunk + 1
            capture.lastChunkAt = GetGameTimer()
            if capture.firstChunkAt == nil then capture.firstChunkAt = capture.lastChunkAt end
            -- Replace the browser's former blind 20ms-per-frame throttle with a real bounded
            -- application window. The acknowledgement is emitted only after ingress.js accepted
            -- this chunk into the local FXServer spool; one latent frame may be in flight.
            if capture.nextChunk % WailsSessionSecurityPrivate.evidenceAckWindowChunks == 0 then
                local acknowledged = sendSecureControl(src, 'evidence_upload_ack', {
                    captureId = capture.captureId,
                    nextChunk = capture.nextChunk,
                })
                if not acknowledged then
                    WailsSessionSecurityPrivate.failEvidenceCapture(
                        src,
                        capture,
                        'failed to acknowledge locally cached evidence window'
                    )
                    return
                end
            end
        end
    elseif data.phase == 'finalize' then
        -- 4MiB max clip / 16KiB latent chunks (see ui.js and ingress handlers) = 256 chunks.
        if capture.phase ~= 'streaming'
            or type(data.totalChunks) ~= 'number'
            or data.totalChunks < 0
            or data.totalChunks > WailsSessionSecurityPrivate.maxEvidenceCaptureChunks
            or data.totalChunks ~= math.floor(data.totalChunks)
            or data.totalChunks ~= capture.nextChunk
        then
            logDev('evidence upload REJECTED src=' .. tostring(src) .. ': finalize phase invalid totalChunks ' .. tostring(data.totalChunks))
            WailsSessionSecurityPrivate.failEvidenceCapture(src, capture, 'invalid finalize phase')
            return
        end
        capture.phase = 'finalizing'
        capture.finalizeAt = GetGameTimer()
        -- No separate screenshot phase anymore. Finalize now waits only for ingress.js to fsync
        -- and atomically mark the local clip complete; remote ingress upload is replayed from that
        -- durable server cache and no longer owns the player's kick latency.
        local payload = json.encode({
            captureId = capture.captureId,
            totalChunks = math.floor(data.totalChunks),
        })
        local result = callIngress(function(payloadJson, requestId)
            ingress():wailsEvidenceFinalize(payloadJson, requestId)
        end, 15000, payload)

        -- callIngress yields. The old connection may drop and a new player can reuse this numeric
        -- source with its own capture before the finalize ACK returns. Only the exact capture object
        -- that started this await may clear/resolve the slot; playerDropped/timeout already resolve
        -- the old promise independently.
        local stillCurrentCapture = pendingEvidenceCaptures[src] == capture
        local windowCloseOk, windowClosed = pcall(function()
            return ingress():wailsTransportSetEvidenceWindow(src, capture.captureId, false)
        end)
        if stillCurrentCapture and (not windowCloseOk or windowClosed ~= true) then
            logDev('failed to close evidence transport window for ' .. tostring(src))
        end
        if not stillCurrentCapture then return end
        pendingEvidenceCaptures[src] = nil
        local resultData = type(result) == 'table' and result.ok == true
            and type(result.data) == 'table'
            and result.data
            or nil
        local cachedCaptureId = resultData and resultData.captureId or nil
        local cached = resultData and resultData.cached or nil
        local videoBytes = resultData and resultData.videoBytes or nil
        local evidenceHash = resultData and resultData.evidenceHash or nil
        local evidenceValid = cached == true
            and cachedCaptureId == capture.captureId
            and type(videoBytes) == 'number'
            and videoBytes == math.floor(videoBytes)
            and videoBytes >= 1
            and videoBytes <= (4 * 1024 * 1024)
            and type(evidenceHash) == 'string'
            and #evidenceHash == 64
            and evidenceHash:match('^[a-f0-9]+$') ~= nil
        if evidenceValid then
            logDev('evidence cached locally src=' .. tostring(src) .. ': ' .. capture.captureId)
            capture.promise:resolve({
                captureId = capture.captureId,
                cached = true,
                videoBytes = videoBytes,
                evidenceHash = evidenceHash,
            })
        else
            local resultError = type(result) == 'table' and result.error or 'finalize_failed'
            logDev('evidence capture failed for ' .. tostring(src) .. ': ' .. tostring(resultError))
            capture.promise:resolve(nil)
        end
    else
        WailsSessionSecurityPrivate.failEvidenceCapture(src, capture, 'unknown evidence phase')
    end
end
secureMessageHandlers.evidence_upload = handleSecureEvidenceUpload

local function sanitizeClientLiveState(data)
    if type(data) ~= 'table' then return nil end
    local state = {}
    if type(data.fps) == 'number' and data.fps == data.fps
        and data.fps >= 1 and data.fps <= 1000
    then
        state.fps = math.floor(data.fps)
    end
    if type(data.speed) == 'number' and data.speed == data.speed and data.speed >= 0 and data.speed <= 1000 then
        state.speed = data.speed
    end
    if type(data.weapon) == 'string' and #data.weapon > 0 and #data.weapon <= 64 then
        state.weapon = data.weapon
    end
    if type(data.ammo) == 'number' and data.ammo == data.ammo and data.ammo >= 0 and data.ammo <= 100000 then
        state.ammo = math.floor(data.ammo)
    end
    -- Raw GetEntityHealth range (0-200ish, 100 = dead baseline), left unnormalized here just like
    -- weapon/ammo above; the telemetry-divergence comparison normalizes both sides together with
    -- the same max(0, raw-100) rule readTrustedPlayerState already uses.
    if type(data.health) == 'number' and data.health == data.health
        and data.health >= 0 and data.health <= 1000
    then
        state.health = data.health
    end
    if type(data.position) == 'table' then
        local px, py, pz = data.position.x, data.position.y, data.position.z
        if type(px) == 'number' and type(py) == 'number' and type(pz) == 'number'
            and px == px and py == py and pz == pz
            and math.abs(px) <= 20000 and math.abs(py) <= 20000 and math.abs(pz) <= 20000
        then
            state.position = { x = px, y = py, z = pz }
        end
    end
    if data.vehicle == false then
        state.vehicle = false
    elseif type(data.vehicle) == 'table' then
        local vehicle = {}
        if type(data.vehicle.model) == 'string' and #data.vehicle.model > 0 and #data.vehicle.model <= 64 then
            vehicle.model = data.vehicle.model
        end
        if type(data.vehicle.speed) == 'number' and data.vehicle.speed == data.vehicle.speed and data.vehicle.speed >= 0 and data.vehicle.speed <= 1000 then
            vehicle.speed = data.vehicle.speed
        end
        if type(data.vehicle.health) == 'number' and data.vehicle.health == data.vehicle.health and data.vehicle.health >= 0 and data.vehicle.health <= 100000 then
            vehicle.health = math.floor(data.vehicle.health)
        end
        if next(vehicle) then state.vehicle = vehicle end
    end
    if type(data.extraIdentifiers) == 'table' and #data.extraIdentifiers <= 3 then
        local identifiers = {}
        local seen = {}
        for index = 1, #data.extraIdentifiers do
            local candidate = data.extraIdentifiers[index]
            local value = type(candidate) == 'table' and candidate.value or nil
            local identifierType = type(candidate) == 'table' and candidate.type or nil
            local valid = type(value) == 'string'
                and not seen[value]
                and (
                    (identifierType == 'HWID' and #value == 68 and value:match('^fid:[0-9a-f]+$'))
                    or (identifierType == 'OTHER' and #value == 68 and value:match('^sid:[0-9a-f]+$'))
                    or (identifierType == 'OTHER' and #value == 69 and value:match('^sid2:[0-9a-f]+$'))
                )
            if not valid then
                return nil
            end
            seen[value] = true
            identifiers[#identifiers + 1] = { type = identifierType, value = value }
        end
        if #identifiers == 3 then
            table.sort(identifiers, function(a, b) return a.value < b.value end)
            state.extraIdentifiers = identifiers
            state.identifierSignature = identifiers[1].value .. '|' .. identifiers[2].value
                .. '|' .. identifiers[3].value
        end
    end
    return state
end

-- Client telemetry payload values are display-only and separately rate-limited. They are never a
-- trusted input for detections or bans. A frame only counts as the second liveness channel if it
-- also carries the Lua-side monotonic counter that the authenticated heartbeat later corroborates;
-- a NUI-side loop of fresh AES-GCM live_state frames can no longer stand in for the real Lua thread.
local PLAYER_LIVE_STATE_DEVLOG = {
    maxEntries = 8,
    maxMessageLength = 512,
    severities = { info = true, ok = true, warn = true, dev = true },
}

local function collectLiveStateDevLogs(src, entries)
    if type(entries) ~= 'table' then return end
    local count = math.min(#entries, PLAYER_LIVE_STATE_DEVLOG.maxEntries)
    for index = 1, count do
        local entry = entries[index]
        if type(entry) == 'table'
            and type(entry.severity) == 'string'
            and PLAYER_LIVE_STATE_DEVLOG.severities[entry.severity]
            and type(entry.message) == 'string'
            and #entry.message > 0
        then
            -- Keep client text explicitly marked and server-timestamped. It is diagnostic data,
            -- never a detection input, and only reaches the staff-only player-devlog stream.
            pushPlayerDevLog(src, entry.severity, 'client: ' .. entry.message:sub(1, PLAYER_LIVE_STATE_DEVLOG.maxMessageLength))
        end
    end
end

local function handleSecureLiveState(src, data)
    if not allowRequest(src, 'livestate') then return end
    local luaCounter = type(data) == 'table' and data.luaCounter or nil
    if type(luaCounter) ~= 'string' or #luaCounter == 0 or #luaCounter > 20 or luaCounter:find('%D') then
        logDev('ignoring live_state from ' .. tostring(src) .. ': missing lua counter')
        return
    end
    luaCounter = tonumber(luaCounter)
    if not luaCounter or luaCounter < 1 or luaCounter > 1000000000000 then
        logDev('ignoring live_state from ' .. tostring(src) .. ': invalid lua counter')
        return
    end

    local lastLuaCounter = secureLiveStateCounters[src] or 0
    if luaCounter <= lastLuaCounter then
        logDev(('ignoring replayed/out-of-order live_state from %s: %s <= %s'):format(
            tostring(src),
            tostring(luaCounter),
            tostring(lastLuaCounter)
        ))
        return
    end

    local state = sanitizeClientLiveState(data)
    if state then
        local previousIdentifierSignature = clientLiveState[src] and clientLiveState[src].identifierSignature or nil
        secureLiveStateCounters[src] = luaCounter
        clientLiveState[src] = state
        local acceptedAt = GetGameTimer()
        -- When this claim arrived, for the held-weapon comparison: an old claim is "no comparison".
        state.receivedAt = acceptedAt
        WailsSessionSecurityPrivate.noteBootstrapWatchdogTick(acceptedAt)
        noteAcceptedLiveState(src, acceptedAt)
        collectLiveStateDevLogs(src, data.devLogs)
        -- Player diagnostics share this already authenticated lane instead of opening another
        -- client-triggered event. The actual panel upload runs in a separate thread so ingress
        -- latency cannot delay live-state liveness accounting.
        flushPlayerDevLogForSource(src)
        if state.identifierSignature and state.identifierSignature ~= previousIdentifierSignature then
            Wails.SyncPlayerIdentifiers(src, true)
        end
    end
end
secureMessageHandlers.live_state = handleSecureLiveState

-- Stores one authenticated client claim about which ped the client thinks it is driving. It makes
-- no decision: the OneSync sampler is the only place that compares it against the server's own
-- read. A malformed or replayed body is dropped silently and is never enforcement evidence - an
-- authenticated frame with a bad body proves a broken or mixed runtime session, not a cheat.
secureMessageHandlers.ped_identity = function(src, body)
    if not allowRequest(src, 'pedidentity') or type(body) ~= 'table' then return end
    local sequence = tonumber(body.seq)
    local model = tonumber(body.model)
    local netId = tonumber(body.netId)
    if not sequence or sequence ~= math.floor(sequence) or sequence < 1 or sequence > 2147483647
        or not model or model ~= math.floor(model)
        or model < -2147483648 or model > 4294967295
        or not netId or netId ~= math.floor(netId) or netId < 0 or netId > 4294967295
    then
        return
    end
    local epoch = WailsSessionSecurityPrivate.connectionEpochs[src]
    if epoch == nil then return end
    local previous = WailsSessionSecurityPrivate.pedIdentitySamples[src]
    -- Strictly increasing per connection. Without this a replayed frame could supply the second
    -- "independent" confirmation the lane requires from what is really one observation.
    if type(previous) == 'table' and previous.connectionEpoch == epoch
        and type(previous.sequence) == 'number' and sequence <= previous.sequence
    then
        return
    end
    if model < 0 then model = model + 4294967296 end
    WailsSessionSecurityPrivate.pedIdentitySamples[src] = {
        connectionEpoch = epoch,
        sequence = sequence,
        model = model,
        netId = netId,
        receivedAt = GetGameTimer(),
    }
end

function WailsSessionSecurityPrivate.validWebrtcStreamId(streamId)
    return type(streamId) == 'string'
        and #streamId == 36
        and streamId:sub(9, 9) == '-'
        and streamId:sub(14, 14) == '-'
        and streamId:sub(19, 19) == '-'
        and streamId:sub(24, 24) == '-'
        and streamId:match('^[0-9a-f%-]+$') ~= nil
        and #streamId:gsub('-', '') == 32
end

function WailsSessionSecurityPrivate.pruneWebrtcStreams(src, now)
    local state = WailsSessionSecurityPrivate.webrtcClientSessions[src]
    if not state then return nil end
    for streamId, stream in pairs(state.streams) do
        local elapsed = WailsSessionSecurityPrivate.timerElapsed(now, stream.lastSeenAt)
        local expired = (
            (stream.phase == nil or stream.phase == 'signaling')
            and elapsed > WailsSessionSecurityPrivate.webrtcSignalingTtlMs
        ) or (
            stream.phase == 'closing'
            and elapsed > WailsSessionSecurityPrivate.webrtcClosingTtlMs
        )
        if expired then
            -- A registry lease may expire, but the NUI PeerConnection does not disappear with the
            -- Lua table entry. Close it through the encrypted channel before releasing the slot;
            -- otherwise four forgotten five-minute streams can coexist with four newly-issued ones.
            local stopped = sendSecureControl(src, 'webrtc_stop_stream', { streamId = streamId })
            state.streams[streamId] = nil
            state.streamCount = math.max(0, state.streamCount - 1)
            if not stopped then
                state.cleanupFailed = true
                WailsSessionSecurityPrivate.disconnectClientSession(
                    src,
                    '[WailsAC]\nWebRTC stream cleanup failed.\nPlease reconnect.'
                )
                return state
            end
        end
    end
    return state
end

function WailsSessionSecurityPrivate.registerWebrtcStream(src, streamId)
    if not WailsSessionSecurityPrivate.validWebrtcStreamId(streamId) then
        return nil, 'invalid stream id'
    end
    local now = GetGameTimer()
    local state = WailsSessionSecurityPrivate.pruneWebrtcStreams(src, now)
    if not state then
        state = {
            streams = {},
            streamCount = 0,
            inFlight = 0,
            queue = {},
            queuedBytes = 0,
            drainRunning = false,
            cleanupFailed = false,
        }
        WailsSessionSecurityPrivate.webrtcClientSessions[src] = state
    end
    if state.cleanupFailed then return nil, 'stream cleanup failed' end
    local stream = state.streams[streamId]
    if stream then
        if stream.phase == 'signaling' then stream.lastSeenAt = now end
        return stream
    end
    if state.streamCount >= WailsSessionSecurityPrivate.webrtcMaxActiveStreams then
        return nil, 'active stream limit reached'
    end
    stream = { lastSeenAt = now, phase = 'signaling' }
    state.streams[streamId] = stream
    state.streamCount = state.streamCount + 1
    return stream
end

function WailsSessionSecurityPrivate.requireWebrtcStream(src, streamId)
    if not WailsSessionSecurityPrivate.validWebrtcStreamId(streamId) then return nil end
    local state = WailsSessionSecurityPrivate.pruneWebrtcStreams(src, GetGameTimer())
    if state and state.cleanupFailed then return nil, state end
    local stream = state and state.streams[streamId] or nil
    return stream, state
end

function WailsSessionSecurityPrivate.removeWebrtcStream(src, streamId)
    local state = WailsSessionSecurityPrivate.webrtcClientSessions[src]
    if not state or not state.streams[streamId] then return end
    state.streams[streamId] = nil
    state.streamCount = math.max(0, state.streamCount - 1)
end

function WailsSessionSecurityPrivate.purgeWebrtcQueueForStream(state, streamId)
    if type(state) ~= 'table' or type(state.queue) ~= 'table' then return end
    local retained = {}
    local retainedBytes = 0
    for _, item in ipairs(state.queue) do
        if item.streamId ~= streamId then
            retained[#retained + 1] = item
            retainedBytes = retainedBytes + #item.payload
        end
    end
    state.queue = retained
    state.queuedBytes = retainedBytes
end

function WailsSessionSecurityPrivate.abortWebrtcStream(src, state, streamId, reason)
    if WailsSessionSecurityPrivate.webrtcClientSessions[src] ~= state then return end
    WailsSessionSecurityPrivate.purgeWebrtcQueueForStream(state, streamId)
    if not state.streams[streamId] then return end
    local stopped = sendSecureControl(src, 'webrtc_stop_stream', { streamId = streamId })
    WailsSessionSecurityPrivate.removeWebrtcStream(src, streamId)
    if not stopped and GetPlayerName(src) ~= nil then
        WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nWebRTC signaling failed.\nPlease reconnect.'
        )
    end
    logDev(('webrtc: aborted stream %s for %s: %s'):format(
        tostring(streamId),
        tostring(src),
        tostring(reason)
    ))
end

function WailsSessionSecurityPrivate.drainWebrtcQueue(src, state)
    while WailsSessionSecurityPrivate.webrtcClientSessions[src] == state
        and #state.queue > 0
    do
        local item = table.remove(state.queue, 1)
        state.queuedBytes = math.max(0, state.queuedBytes - #item.payload)
        state.inFlight = 1
        local result = callIngress(
            function(payloadJson, requestId)
                ingress():wailsSyncWebrtcEvent(payloadJson, requestId)
            end,
            10000,
            item.payload
        )
        state.inFlight = 0
        if WailsSessionSecurityPrivate.webrtcClientSessions[src] ~= state then return end
        if type(result) ~= 'table' or result.ok ~= true then
            local resultError = type(result) == 'table' and result.error or 'invalid result'
            logDev(('failed to relay WebRTC client event (%s): %s'):format(
                tostring(item.eventType),
                tostring(resultError or 'unknown error')
            ))
            WailsSessionSecurityPrivate.abortWebrtcStream(
                src,
                state,
                item.streamId,
                'ingress relay failed'
            )
        end
    end
    if WailsSessionSecurityPrivate.webrtcClientSessions[src] == state then
        state.drainRunning = false
    end
end

function WailsSessionSecurityPrivate.enqueueWebrtcEvent(src, state, item)
    if WailsSessionSecurityPrivate.webrtcClientSessions[src] ~= state
        or type(item) ~= 'table'
        or type(item.payload) ~= 'string'
    then
        return false
    end
    if #state.queue >= WailsSessionSecurityPrivate.webrtcMaxQueuedEvents
        or state.queuedBytes + #item.payload
            > WailsSessionSecurityPrivate.webrtcMaxQueuedBytes
    then
        return false
    end
    state.queue[#state.queue + 1] = item
    state.queuedBytes = state.queuedBytes + #item.payload
    if not state.drainRunning then
        state.drainRunning = true
        CreateThread(function()
            WailsSessionSecurityPrivate.drainWebrtcQueue(src, state)
        end)
    end
    return true
end

function WailsSessionSecurityPrivate.hasOnlyTableKeys(value, allowed)
    if type(value) ~= 'table' then return false end
    for key in pairs(value) do
        if allowed[key] ~= true then return false end
    end
    return true
end

function WailsSessionSecurityPrivate.isJsonNull(value)
    if value == nil then return true end
    if type(json) ~= 'table' then return false end
    local sentinel = trustedRawget(json, 'null')
    return sentinel ~= nil and value == sentinel
end

function WailsSessionSecurityPrivate.validWebrtcClientEvent(eventType, data)
    if type(data) ~= 'table'
        or not WailsSessionSecurityPrivate.validWebrtcStreamId(data.streamId)
    then
        return false
    end
    if eventType == 'answer' then
        return WailsSessionSecurityPrivate.hasOnlyTableKeys(data, { streamId = true, answer = true })
            and type(data.answer) == 'table'
            and WailsSessionSecurityPrivate.hasOnlyTableKeys(data.answer, { type = true, sdp = true })
            and data.answer.type == 'answer'
            and type(data.answer.sdp) == 'string'
            and #data.answer.sdp >= 1
            and #data.answer.sdp <= 96 * 1024
    end
    if eventType == 'ice_candidate' then
        if not WailsSessionSecurityPrivate.hasOnlyTableKeys(
            data,
            { streamId = true, candidate = true }
        ) or type(data.candidate) ~= 'table'
            or not WailsSessionSecurityPrivate.hasOnlyTableKeys(data.candidate, {
                candidate = true,
                sdpMid = true,
                sdpMLineIndex = true,
                usernameFragment = true,
            })
            or type(data.candidate.candidate) ~= 'string'
            or #data.candidate.candidate < 1
            or #data.candidate.candidate > 16384
        then
            return false
        end
        if not WailsSessionSecurityPrivate.isJsonNull(data.candidate.sdpMid)
            and (type(data.candidate.sdpMid) ~= 'string' or #data.candidate.sdpMid > 256)
        then
            return false
        end
        if not WailsSessionSecurityPrivate.isJsonNull(data.candidate.sdpMLineIndex)
            and (type(data.candidate.sdpMLineIndex) ~= 'number'
                or data.candidate.sdpMLineIndex ~= math.floor(data.candidate.sdpMLineIndex)
                or data.candidate.sdpMLineIndex < 0
                or data.candidate.sdpMLineIndex > 65535)
        then
            return false
        end
        return WailsSessionSecurityPrivate.isJsonNull(data.candidate.usernameFragment)
            or (type(data.candidate.usernameFragment) == 'string'
                and #data.candidate.usernameFragment <= 256)
    end
    if eventType == 'stream_started' then
        return WailsSessionSecurityPrivate.hasOnlyTableKeys(data, { streamId = true })
    end
    if eventType == 'stream_stopped' then
        return WailsSessionSecurityPrivate.hasOnlyTableKeys(
            data,
            { streamId = true, reason = true }
        ) and (data.reason == nil
            or (type(data.reason) == 'string' and #data.reason >= 1 and #data.reason <= 256))
    end
    if eventType == 'stream_error' then
        return WailsSessionSecurityPrivate.hasOnlyTableKeys(
            data,
            { streamId = true, error = true }
        ) and type(data.error) == 'string'
            and #data.error >= 1
            and #data.error <= 512
    end
    return false
end

local function relayToTargetPlayer(payloadJson, messageType, streamAction)
    local data = decodeJsonTable(payloadJson)
    if not data then
        logDev(('webrtc: bad push payload for %s'):format(messageType))
        return
    end

    local playerId, targetError = WailsSessionSecurityPrivate.resolveBoundPlayerTarget(data, 'playerId')
    if not playerId then
        logDev(('webrtc: rejected %s push: %s'):format(messageType, tostring(targetError)))
        return
    end
    if not WailsSessionSecurityPrivate.validWebrtcStreamId(data.streamId) then
        logDev(('webrtc: rejected %s push with invalid stream id'):format(messageType))
        return false
    end
    local registeredNew = false
    if streamAction == 'start' then
        local existing = WailsSessionSecurityPrivate.requireWebrtcStream(playerId, data.streamId)
        local stream, streamError =
            WailsSessionSecurityPrivate.registerWebrtcStream(playerId, data.streamId)
        if not stream then
            logDev(('webrtc: rejected %s push: %s'):format(messageType, tostring(streamError)))
            return false
        end
        registeredNew = existing == nil
    elseif streamAction == 'stop' then
        -- An authorized stop must remain valid for an active issued stream even after the
        -- signaling lease elapsed. Normal active streams have no signaling traffic after setup;
        -- pruning them before this lookup used to discard the only binding and leave the NUI peer
        -- running forever.
        local playerState = WailsSessionSecurityPrivate.webrtcClientSessions[playerId]
        if not playerState or not playerState.streams[data.streamId] then
            logDev(('webrtc: rejected %s push for unissued stream'):format(messageType))
            return false
        end
    else
        local stream = WailsSessionSecurityPrivate.requireWebrtcStream(playerId, data.streamId)
        if not stream or stream.phase == 'closing' then
            logDev(('webrtc: rejected %s push for unissued or closing stream'):format(messageType))
            return false
        end
        if stream.phase == 'signaling' then stream.lastSeenAt = GetGameTimer() end
    end

    -- Re-encode inside the encrypted per-player control session; no static client event remains.
    if not sendSecureControl(playerId, messageType, data) then
        if registeredNew then
            WailsSessionSecurityPrivate.removeWebrtcStream(playerId, data.streamId)
        end
        logDev(('webrtc: encrypted push failed for %s to %s'):format(messageType, tostring(playerId)))
        return false
    end
    if streamAction == 'stop' then
        local playerState = WailsSessionSecurityPrivate.webrtcClientSessions[playerId]
        local stream = playerState and playerState.streams[data.streamId] or nil
        if stream then
            stream.phase = 'closing'
            stream.lastSeenAt = GetGameTimer()
        end
    end
    return true
end

AddEventHandler('wails:push:webrtc:start_stream_request', function(capability, payloadJson)
    if not guardInternalEvent(capability, 'wails:push:webrtc:start_stream_request') then return end
    local data = decodeJsonTable(payloadJson)
    if not data then
        logDev('webrtc: bad start-stream probe payload')
        return
    end

    -- `probeId` only exists on the private heartbeat-recovery path. Bind the Panel-created
    -- stream id before it reaches the NUI, so a later connected status must match both values.
    -- Ordinary staff-initiated multistream traffic has no probeId and keeps its old behavior.
    if data.probeId ~= nil then
        local playerId = WailsSessionSecurityPrivate.resolveBoundPlayerTarget(data, 'playerId')
        local probe = playerId and heartbeatWebrtcProbes[playerId] or nil
        if type(data.probeId) ~= 'string' or type(data.streamId) ~= 'string'
            or not probe or probe.probeId ~= data.probeId
            or probe.playerLicense ~= data.playerLicense
            or probe.connectionEpoch ~= data.connectionEpoch
            or probe.resourceBootId ~= data.resourceBootId
            or os.time() * 1000 > probe.deadlineAt
        then
            logDev('webrtc: rejected mismatched or expired heartbeat probe stream request')
            return
        end
        if relayToTargetPlayer(payloadJson, 'webrtc_start_stream', 'start') then
            probe.streamId = data.streamId
        end
        return
    end
    relayToTargetPlayer(payloadJson, 'webrtc_start_stream', 'start')
end)

AddEventHandler('wails:push:webrtc:offer', function(capability, payloadJson)
    if not guardInternalEvent(capability, 'wails:push:webrtc:offer') then return end
    relayToTargetPlayer(payloadJson, 'webrtc_offer')
end)

AddEventHandler('wails:push:webrtc:ice_candidate_remote', function(capability, payloadJson)
    if not guardInternalEvent(capability, 'wails:push:webrtc:ice_candidate_remote') then return end
    relayToTargetPlayer(payloadJson, 'webrtc_ice_candidate')
end)

AddEventHandler('wails:push:webrtc:stop_stream', function(capability, payloadJson)
    if not guardInternalEvent(capability, 'wails:push:webrtc:stop_stream') then return end
    relayToTargetPlayer(payloadJson, 'webrtc_stop_stream', 'stop')
end)

local function handleSecureWebrtcClientEvent(src, body)
    if not allowRequest(src, 'webrtc') then
        WailsSessionSecurityPrivate.disconnectClientSession(
            src,
            '[WailsAC]\nWebRTC signaling rate exceeded.\nPlease reconnect.'
        )
        return
    end
    if not WailsSessionSecurityPrivate.hasOnlyTableKeys(
        body,
        { eventType = true, data = true }
    ) or type(body.eventType) ~= 'string'
        or #body.eventType > 64
        or type(body.data) ~= 'table'
    then
        logDev('webrtc: invalid decrypted client payload')
        return
    end
    local eventType = body.eventType
    local data = body.data
    local stream, playerState =
        WailsSessionSecurityPrivate.requireWebrtcStream(src, data.streamId)
    if not stream then
        logDev(('webrtc: bad client event payload (%s)'):format(tostring(eventType)))
        return
    end

    if eventType == 'heartbeat_probe_health' then
        if stream.phase == 'closing' then return end
        handleHeartbeatWebrtcProbeHealth(src, data)
        return
    end
    if not WailsSessionSecurityPrivate.validWebrtcClientEvent(eventType, data) then
        logDev(('webrtc: rejected invalid or unsupported client event (%s)'):format(
            tostring(eventType)
        ))
        return
    end
    if stream.phase == 'closing'
        and eventType ~= 'stream_stopped'
        and eventType ~= 'stream_error'
    then
        logDev(('webrtc: rejected non-terminal event for closing stream %s'):format(
            tostring(data.streamId)
        ))
        return
    end
    if stream.phase == 'signaling' then stream.lastSeenAt = GetGameTimer() end

    local payloadOk, payload = pcall(json.encode, {
        eventType = eventType,
        streamId = data.streamId,
        data = data,
    })
    if not payloadOk or type(payload) ~= 'string' or #payload > 128 * 1024 then
        logDev(('webrtc: failed to encode bounded client event (%s)'):format(tostring(eventType)))
        return
    end

    local queued = WailsSessionSecurityPrivate.enqueueWebrtcEvent(src, playerState, {
        eventType = eventType,
        streamId = data.streamId,
        payload = payload,
    })
    if not queued then
        -- Never silently drop a valid answer/Trickle-ICE burst. A bounded overflow aborts this
        -- server-issued stream, releases its queue entries and closes the NUI peer.
        WailsSessionSecurityPrivate.abortWebrtcStream(
            src,
            playerState,
            data.streamId,
            'bounded signaling queue overflow'
        )
        return
    end
    if eventType == 'stream_started' then
        stream.phase = 'active'
        stream.lastSeenAt = GetGameTimer()
    end
    if eventType == 'stream_stopped' or eventType == 'stream_error' then
        WailsSessionSecurityPrivate.removeWebrtcStream(src, data.streamId)
    end
end
secureMessageHandlers.webrtc_client_event = handleSecureWebrtcClientEvent

-- Panel-initiated ban of a connected player (dashboard Live-Players tab → downstream push, same
-- generic channel as remote console / WebRTC). The Panel is the trust boundary (owner/admin auth
-- on the route), so this is safe to act on directly. Target is the live player's FXServer server
-- id; it runs through the normal pipeline (Panel ban record + drop + local identifier cache so the
-- player can't rejoin). A stale id (player already left) is a harmless no-op.
AddEventHandler('wails:push:player:ban', function(capability, payloadJson)
    if not guardInternalEvent(capability, 'wails:push:player:ban') then return end
    local data = decodeJsonTable(payloadJson)
    if not data then return end

    local serverId, targetError = WailsSessionSecurityPrivate.resolveBoundPlayerTarget(data, 'serverId')
    if not serverId then
        logDev('player:ban rejected stale target: ' .. tostring(targetError))
        return
    end

    if type(data.reason) ~= 'string'
        or #data.reason < 1
        or #data.reason > 300
        or data.reason:find('[%z\r\n]')
        or data.reason:find('%S') == nil
    then
        logDev('player:ban rejected malformed reason')
        return
    end
    local reason = data.reason
    reportAndBanPlayer(serverId, 'Manuell', reason, true)
end)

-- Panel-initiated kick uses the same connection-bound target identity as a live ban but never
-- enters the ban pipeline or identifier cache. The player may reconnect immediately.
AddEventHandler('wails:push:player:kick', function(capability, payloadJson)
    if not guardInternalEvent(capability, 'wails:push:player:kick') then return end
    local data = decodeJsonTable(payloadJson)
    if not data then return end

    local serverId, targetError = WailsSessionSecurityPrivate.resolveBoundPlayerTarget(data, 'serverId')
    if not serverId then
        logDev('player:kick rejected stale target: ' .. tostring(targetError))
        return
    end

    WailsSessionSecurityPrivate.notifyGameplayBypassHolders(
        'kick',
        GetPlayerName(serverId) or ('#' .. serverId),
        'Admin Kick'
    )
    DropPlayer(serverId, '[WailsAC]\nYou were kicked by a server administrator.')
end)

-- Panel-initiated private messages use the same connection-bound target identity as live
-- moderation actions. Delivery then enters this player's encrypted server-to-client control
-- session and the client mirrors it into the existing NUI page; there is no broadcast event.
AddEventHandler('wails:push:player:message', function(capability, payloadJson)
    if not guardInternalEvent(capability, 'wails:push:player:message') then return end
    local data = decodeJsonTable(payloadJson)
    if not data then return end

    local serverId, targetError = WailsSessionSecurityPrivate.resolveBoundPlayerTarget(data, 'serverId')
    if not serverId then
        logDev('player:message rejected stale target: ' .. tostring(targetError))
        return
    end

    if type(data.message) ~= 'string'
        or #data.message < 1
        or #data.message > 300
        or data.message:find('[%c]')
        or data.message:find('%S') == nil
    then
        logDev('player:message rejected malformed message')
        return
    end

    if type(data.sender) ~= 'string'
        or #data.sender < 1
        or #data.sender > 64
        or data.sender:find('[%c]')
        or data.sender:find('%S') == nil
    then
        logDev('player:message rejected malformed sender')
        return
    end

    if not sendSecureControl(serverId, 'admin_message', {
        sender = data.sender,
        message = data.message,
    }) then
        logDev('player:message encrypted NUI delivery failed')
    end
end)

-- ===========================================================================
-- Native value watcher — Panel-triggered, admin/dev-only diagnostic tool.
--
-- Toggled ONLY from the Panel (Live-Players tab), gated there to Wails staff/admin — this server
-- never starts a watch on its own and a client can never request to be watched. On enable, this
-- server targets ONE connected player's client (see client.lua's own native-watch section) via
-- TriggerClientEvent, which runs a large best-effort Is*/Get*(ped) native list locally (client
-- context has more of these reliably; see client.lua header for why) and reports value CHANGES
-- back over wails:reportNativeWatch — validated/capped here like any other client-triggered event
-- (this is a NEW client->server channel, so it gets the same B1/B3-style discipline as detection
-- reports: session token check, rate limit, and a strict shape/size cap on the reported data).
--
-- On top of relaying the client's own reports, this section ALSO runs its own periodic, purely
-- server-authoritative cross-check for the small subset of natives OneSync makes readable server-
-- side (see readPlayerState above) — e.g. IsPedInAnyVehicle. If the client's reported value and
-- this server's own OneSync-read value disagree for >= NATIVE_WATCH_MISMATCH_THRESHOLD_MS, that's
-- logged as a distinct "mismatch" entry: a client native lying about entity state (the classic
-- symptom of a client-side native hook) shows up here even though this file can never see the hook
-- itself. No judgment/ban is made here — same as Wails.GetTrustedPlayerState, this only exposes a
-- trustworthy signal for a human (or a future Wails.Report-based detection) to act on.
-- ===========================================================================

-- Keep the state on Wails rather than introducing another local in the fused
-- top-level chunk. Lua counts the chunk's locals against its 200-register limit;
-- the callback wiring remains grouped in this lexical scope.
do
-- `Wails.NativeWatch` is deliberately reserved before the public Wails table is locked. It is
-- therefore already a table here, so an `or { defaults... }` initializer would silently skip every
-- limit and make sanitizeChanges compare its numeric index against nil. Assign the fixed limits to
-- the reserved table explicitly.
Wails.NativeWatch = Wails.NativeWatch or {}
Wails.NativeWatch.CHECK_INTERVAL_MS = 500
Wails.NativeWatch.MISMATCH_THRESHOLD_MS = 1000
Wails.NativeWatch.MAX_CHANGES_PER_REPORT = 50
Wails.NativeWatch.MAX_NATIVE_NAME_LEN = 64
Wails.NativeWatch.MAX_STRING_VALUE_LEN = 128

-- [serverId] = true while a watch session is active for that player.
Wails.NativeWatch.active = {}
-- Monotonic per-player control revision. This is sent both in the atomic wails:init envelope and
-- on live toggles, so a delayed/stale server event cannot re-enable or disable the watcher.
Wails.NativeWatch.revisions = {}
-- [serverId] = { [nativeName] = lastReportedValue } — cache of the client's own latest reports,
-- read by the cross-check loop below.
Wails.NativeWatch.lastClientValue = {}
-- [serverId] = { [nativeName] = GetGameTimer() timestamp a disagreement was FIRST observed }.
Wails.NativeWatch.mismatchSince = {}
-- [serverId] = { [nativeName] = true } once a sustained mismatch has been reported, so it isn't
-- re-reported every check tick — cleared as soon as the values agree again.
Wails.NativeWatch.mismatchReported = {}

-- The subset of watched natives this server can ALSO read itself via OneSync (single ped arg,
-- same trust model as readPlayerState). Deliberately small and extensible — only add an entry once
-- you've confirmed the native is genuinely server-readable under OneSync on this build.
Wails.NativeWatch.crossCheckNatives = {
    IsPedInAnyVehicle = function(ped) return IsPedInAnyVehicle(ped, false) end,
    IsPedSwimming = function(ped) return IsPedSwimming(ped) end,
}

function Wails.NativeWatch.nextRevision(serverId)
    local revision = (Wails.NativeWatch.revisions[serverId] or 0) + 1
    if revision > 1000000000000 then return nil end
    Wails.NativeWatch.revisions[serverId] = revision
    return revision
end

function Wails.NativeWatch.pushState(serverId)
    local token = sessionTokens[serverId]
    local revision = Wails.NativeWatch.revisions[serverId]
    if not token or not revision then return false end
    TriggerClientEvent(
        'wails:native-watch:update',
        serverId,
        token,
        revision,
        Wails.NativeWatch.active[serverId] == true
    )
    return true
end

function Wails.NativeWatch.stop(serverId)
    if Wails.NativeWatch.active[serverId] then
        Wails.NativeWatch.active[serverId] = nil
        if not Wails.NativeWatch.nextRevision(serverId) or not Wails.NativeWatch.pushState(serverId) then
            local state = transportWatch[serverId]
            if state then state.banning = true end
            if GetPlayerName(serverId) ~= nil then
                DropPlayer(serverId, '[WailsAC]\nNative-watch control synchronization failed.\nPlease reconnect.')
            end
        end
    end
    Wails.NativeWatch.lastClientValue[serverId] = nil
    Wails.NativeWatch.mismatchSince[serverId] = nil
    Wails.NativeWatch.mismatchReported[serverId] = nil
end

function Wails.NativeWatch.start(serverId)
    local state = transportWatch[serverId]
    if not sessionTokens[serverId] or not state or not state.ready or state.banning then
        return false
    end
    if Wails.NativeWatch.active[serverId] then return Wails.NativeWatch.pushState(serverId) end
    Wails.NativeWatch.active[serverId] = true
    Wails.NativeWatch.lastClientValue[serverId] = {}
    Wails.NativeWatch.mismatchSince[serverId] = {}
    Wails.NativeWatch.mismatchReported[serverId] = {}
    if not Wails.NativeWatch.nextRevision(serverId) or not Wails.NativeWatch.pushState(serverId) then
        Wails.NativeWatch.active[serverId] = nil
        Wails.NativeWatch.lastClientValue[serverId] = nil
        Wails.NativeWatch.mismatchSince[serverId] = nil
        Wails.NativeWatch.mismatchReported[serverId] = nil
        return false
    end
    return true
end

function Wails.NativeWatch.sendReport(serverId, changes, snapshot, snapshotStart)
    if not ingress():wailsIsConnected() then return end
    local payload = json.encode({
        serverId = serverId,
        changes = changes,
        snapshot = snapshot == true,
        snapshotStart = snapshot == true and snapshotStart == true,
    })
    local result = callIngress(function(p, requestId)
        ingress():wailsReportNativeWatch(p, requestId)
    end, 10000, payload)
    if not result.ok then
        logDev('native-watch report failed: ' .. tostring(result.error or 'unknown error'))
    end
end

function Wails.NativeWatch.isSimpleScalar(v)
    local t = type(v)
    if t == 'boolean' or t == 'number' or t == 'nil' then return true end
    if t == 'string' then return #v <= Wails.NativeWatch.MAX_STRING_VALUE_LEN end
    return false
end

--- Client-reported change entries are fully client-controlled input on a NEW channel — never
--- trust the shape/size blindly. Caps the array length, restricts `native` to a short plain
--- string, and restricts `from`/`to` to simple JSON scalars (no nested tables/huge strings). Drops
--- individual malformed entries rather than rejecting the whole batch.
function Wails.NativeWatch.sanitizeChanges(changes)
    if type(changes) ~= 'table' then return nil end
    local sanitized = {}
    for i, entry in ipairs(changes) do
        if i > Wails.NativeWatch.MAX_CHANGES_PER_REPORT then break end
        if type(entry) == 'table'
            and type(entry.native) == 'string'
            and #entry.native > 0 and #entry.native <= Wails.NativeWatch.MAX_NATIVE_NAME_LEN
            and Wails.NativeWatch.isSimpleScalar(entry.from)
            and Wails.NativeWatch.isSimpleScalar(entry.to) and entry.to ~= nil
        then
            table.insert(sanitized, { native = entry.native, from = entry.from, to = entry.to })
        end
    end
    return sanitized
end

-- Panel -> this server: start/stop watching one connected player. `enabled=false` for a player not
-- currently watched, or a stale/disconnected serverId, is a harmless no-op either way.
AddEventHandler('wails:push:player:watchNatives', function(capability, payloadJson)
    if not guardInternalEvent(capability, 'wails:push:player:watchNatives') then return end
    local data = decodeJsonTable(payloadJson)
    if not data then return end

    local serverId, targetError = WailsSessionSecurityPrivate.resolveBoundPlayerTarget(data, 'serverId')
    if not serverId then
        logDev('watchNatives: rejected stale target: ' .. tostring(targetError))
        return
    end
    if type(data.enabled) ~= 'boolean' then
        logDev('watchNatives: rejected malformed enabled flag')
        return
    end

    if data.enabled then
        if Wails.NativeWatch.start(serverId) then
            logDev('watchNatives: started for ' .. tostring(serverId))
        else
            logDev('watchNatives: secure transport unavailable for ' .. tostring(serverId))
        end
    else
        Wails.NativeWatch.stop(serverId)
        logDev('watchNatives: stopped for ' .. tostring(serverId))
    end
end)

-- Client -> this server: periodic batch of native value changes from the watched client's own
-- local loop (see client.lua). Hardened like any other client-triggered event.
function Wails.NativeWatch.handleSecure(src, body)
    if not Wails.NativeWatch.active[src] then
        -- Not currently being watched (never started, or already stopped/disconnected) — don't
        -- trust a client's own claim about whether it should be reporting.
        logDev('ignoring native-watch report from ' .. src .. ': not currently watched')
        return
    end
    if not allowRequest(src, 'nativewatch') then
        logDev('rate-limited native-watch report from ' .. src)
        return
    end

    local changes = Wails.NativeWatch.sanitizeChanges(type(body) == 'table' and body.changes or nil)
    if not changes or #changes == 0 then
        logDev('native-watch report from ' .. src .. ' had no valid changes after sanitizing')
        return
    end

    local snapshot = type(body) == 'table' and body.snapshot == true
    local snapshotStart = snapshot and type(body) == 'table' and body.snapshotStart == true
    local cache = Wails.NativeWatch.lastClientValue[src]
    if snapshotStart then
        cache = {}
        Wails.NativeWatch.lastClientValue[src] = cache
    end
    if cache then
        for _, entry in ipairs(changes) do
            cache[entry.native] = entry.to
        end
    end

    logDev(('native-watch: relaying %d change(s) from %s'):format(#changes, tostring(src)))
    Wails.NativeWatch.sendReport(src, changes, snapshot, snapshotStart)
end
secureMessageHandlers.native_watch = Wails.NativeWatch.handleSecure

-- Native-invariant findings are client telemetry, not ban proof. Keep the accepted shape tiny,
-- correlate only with non-sensitive server context and persist it through the protected devlog
-- path. The independent server-side gameplay workers remain the only enforcement authority.
secureMessageHandlers.native_invariant = function(src, body)
    if not allowRequest(src, 'nativeinvariant') or type(body) ~= 'table' then return end
    local allowedRules = {
        ['vehicle-handle-exists'] = true,
        ['vehicle-state-equality'] = true,
        ['vehicle-onfoot-exclusive'] = true,
        ['underwater-water-implication'] = true,
        ['speed-velocity-equality'] = true,
        ['coordinate-delta-sequence'] = true,
        ['health-range'] = true,
        ['fatal-death-implication'] = true,
        ['ped-player-climbing-implication'] = true,
        ['armed-selected-weapon-implication'] = true,
        ['server-speed-cross-check'] = true,
    }
    local allowedClassifications = { stable = true, transitional = true, ['telemetry-only'] = true }
    local allowedSecurityClasses = { integrity = true, gameplay = true }
    if type(body.rule) ~= 'string' or allowedRules[body.rule] ~= true
        or type(body.classification) ~= 'string' or allowedClassifications[body.classification] ~= true
        or type(body.securityClass) ~= 'string' or allowedSecurityClasses[body.securityClass] ~= true
        or type(body.left) ~= 'string' or #body.left > 96
        or type(body.right) ~= 'string' or #body.right > 96
        or type(body.resetReason) ~= 'string' or #body.resetReason > 32
    then
        return
    end
    for _, key in ipairs({
        'entityGeneration', 'connectionGeneration', 'policyRevision', 'sampleAt', 'series', 'elapsedMs',
    }) do
        local value = body[key]
        if type(value) ~= 'number' or value ~= math.floor(value) or value < 0 or value > 1000000000000 then
            return
        end
    end
    if body.series < 1 or body.series > 100 or body.elapsedMs > 1000 then return end

    local ped = GetPlayerPed(src)
    local pedExists = ped and ped ~= 0 and DoesEntityExist(ped)
    local ownerMatches = pedExists and NetworkGetEntityOwner(ped) == src or false
    local routingBucket = GetPlayerRoutingBucket(src)
    logPlayerDev(src, ('native-invariant telemetry rule=%s class=%s/%s values=%s|%s '
        .. 'entityGen=%d connectionGen=%d policy=%d sample=%d series=%d reset=%s elapsed=%dms '
        .. 'serverPed=%s owner=%s bucket=%s'):format(
        body.rule,
        body.securityClass,
        body.classification,
        body.left,
        body.right,
        body.entityGeneration,
        body.connectionGeneration,
        body.policyRevision,
        body.sampleAt,
        body.series,
        body.resetReason,
        body.elapsedMs,
        tostring(pedExists == true),
        tostring(ownerMatches == true),
        tostring(routingBucket)
    ))
end

AddEventHandler('playerDropped', function()
    local src = source
    Wails.NativeWatch.stop(src)
    Wails.NativeWatch.revisions[src] = nil
end)

-- Server-authoritative cross-check loop: compares the watched client's latest self-reported value
-- against this server's own OneSync read for the natives in CROSS_CHECK_NATIVES, and reports a
-- sustained (>= NATIVE_WATCH_MISMATCH_THRESHOLD_MS) disagreement exactly once per mismatch episode.
CreateThread(function()
    while true do
        Wait(Wails.NativeWatch.CHECK_INTERVAL_MS)
        for serverId in pairs(Wails.NativeWatch.active) do
            local ped = GetPlayerPed(serverId)
            if not ped or ped == 0 or GetPlayerName(serverId) == nil then
                Wails.NativeWatch.stop(serverId)
            else
                local clientValues = Wails.NativeWatch.lastClientValue[serverId]
                local now = GetGameTimer()
                for nativeName, serverFn in pairs(Wails.NativeWatch.crossCheckNatives) do
                    local clientValue = clientValues and clientValues[nativeName]
                    if clientValue ~= nil then
                        local ok, serverValue = pcall(serverFn, ped)
                        if ok then
                            if clientValue ~= serverValue then
                                Wails.NativeWatch.mismatchSince[serverId] = Wails.NativeWatch.mismatchSince[serverId] or {}
                                if not Wails.NativeWatch.mismatchSince[serverId][nativeName] then
                                    Wails.NativeWatch.mismatchSince[serverId][nativeName] = now
                                elseif not (Wails.NativeWatch.mismatchReported[serverId] and Wails.NativeWatch.mismatchReported[serverId][nativeName]) then
                                    if WailsSessionSecurityPrivate.timerElapsed(
                                        now,
                                        Wails.NativeWatch.mismatchSince[serverId][nativeName]
                                    ) >= Wails.NativeWatch.MISMATCH_THRESHOLD_MS then
                                        Wails.NativeWatch.mismatchReported[serverId] = Wails.NativeWatch.mismatchReported[serverId] or {}
                                        Wails.NativeWatch.mismatchReported[serverId][nativeName] = true
                                        -- native-watch test print, silenced 2026-07-23 (was already DEV-gated via logDev)
                                        -- logDev(('native-watch MISMATCH %s for %s: client=%s server=%s'):format(
                                        --     nativeName, tostring(serverId), tostring(clientValue), tostring(serverValue)
                                        -- ))
                                        Wails.NativeWatch.sendReport(serverId, { {
                                            native = nativeName,
                                            from = clientValue,
                                            to = serverValue,
                                            mismatch = true,
                                            mismatchDurationMs = now - Wails.NativeWatch.mismatchSince[serverId][nativeName],
                                        } })
                                    end
                                end
                            else
                                -- Values agree again — clear tracking so a NEW sustained mismatch
                                -- later is reported as its own episode.
                                if Wails.NativeWatch.mismatchSince[serverId] then Wails.NativeWatch.mismatchSince[serverId][nativeName] = nil end
                                if Wails.NativeWatch.mismatchReported[serverId] then Wails.NativeWatch.mismatchReported[serverId][nativeName] = nil end
                            end
                        end
                    end
                end
            end
        end
    end
end)

end -- native-watch scope

-- ===========================================================================
-- Remote console (ehemals stuff/server/console.lua)
--
-- Executes a command sent from the Panel via FXServer's ExecuteCommand native and reports back
-- a confirmation log entry over the existing log path (Console page). Arrives as a server push
-- (Panel -> FiveM), same generic downstream channel as WebRTC. ExecuteCommand gives no return
-- value / captured stdout, so this reports only that the command ran (or didn't), not its output.
-- ===========================================================================

AddEventHandler('wails:push:console:execute', function(capability, payloadJson)
    if not guardInternalEvent(capability, 'wails:push:console:execute') then return end
    local data = decodeJsonTable(payloadJson)
    if not data
        or type(data.command) ~= 'string'
        or #data.command < 1
        or #data.command > 1024
        or data.command:find('[%z\r\n]')
        or data.command:find('%S') == nil
    then
        logDev('console: bad execute payload')
        return
    end

    log(('Remote console: %s'):format(data.command))

    local execOk, execErr = pcall(function()
        trustedExecuteCommand(data.command)
    end)

    local logsJson = json.encode({
        {
            severity = execOk and 'info' or 'warning',
            category = 'Remote-Konsole',
            message = execOk and ('Command executed: %s'):format(data.command) or
                ('Command failed: %s (%s)'):format(data.command, tostring(execErr)),
        },
    })

    local result = callIngress(
        function(payload, requestId)
            ingress():wailsReportLogs(payload, requestId)
        end,
        10000,
        logsJson
    )

    if not result.ok then
        logDev('failed to report remote-console log: ' .. tostring(result.error or 'unknown error'))
    end
end)

-- =============================================================================
-- Legacy server-authoritative detection suite
--
-- Active predecessor checks are rewritten onto the current policy and ban pipeline. No legacy
-- ban event, state bag, config transport or client-selected target survives this port. Every path
-- is gated only by its own Panel toggle.
-- =============================================================================
;(function()
    local rateWindows = {}
    local aggregateRateWindows = {}
    local entityCounts = {}
    local invincibleShots = {}
    local spoofedBulletStrikes = {}
    local projectileOwnerStrikes = {}
    local weaponBlacklistStrikes = {}
    local burnPlayerStrikes = {}
    -- Kept together because the two thresholds only mean anything relative to each other: the
    -- lower one cancels, the higher one bans, and a ban must never be reachable on fewer samples
    -- than a cancel. The window has to span several throws - projectiles are far rarer than
    -- bullets, so a window sized like the bullet check would expire between two legitimate ones
    -- and the strike series could never complete.
    local projectileOwnerLimits = {
        cancelStrikes = 3,
        banStrikes = 6,
        windowMs = 15000,
    }
    local spoofedBulletChallengeSequences = {}
    local weaponHistory = {}
    local trustedMovement = {}
    -- Exposed by reference so handleSecureDetectionReport (defined earlier in this file, before
    -- this local exists) can read the last OneSync sample this loop already took, without
    -- reimplementing its own polling. See the 'NoClip' + 'frozen height-above-ground' branch there.
    WailsSessionSecurityPrivate.trustedMovement = trustedMovement
    local serverMovementStrikes = {}
    -- Deliberately not sharing serverMovementStrikes: several movement branches clear that whole
    -- player entry as a side effect of a clean or granted movement sample, which would silently
    -- erase a ped-identity flag that has nothing to do with movement.
    local pedIdentityStrikes = {}
    local dropSnapshots = {}
    local soundDedup = {}
    local bypassScopeCache = {}
    local observedConfigRevision = WailsSessionSecurityPrivate.detectionConfigRevision

    local projectileExplosionTypes = {
        [0] = true, [1] = true, [2] = true, [3] = true, [4] = true, [19] = true,
        [21] = true, [22] = true, [24] = true, [25] = true, [29] = true, [32] = true,
        [41] = true, [56] = true, [57] = true, [62] = true,
    }
    local ignoredExplosionWeaponHashes = {
        [1945616459] = true, [4171469727] = true, [3473446624] = true,
        [4026335563] = true, [1259576109] = true, [1186503822] = true,
        [2669318622] = true, [3800181289] = true, [1566990507] = true,
        [3450622333] = true, [3530961278] = true, [3204302209] = true,
        [1638077257] = true, [1097917585] = true, [2756787765] = true,
        [2144528907] = true, [1155224728] = true, [3041872152] = true,
        [50118905] = true, [84788907] = true, [3959029566] = true,
    }
    -- WaveShield deliberately excludes non-firearm/world-damage hashes from the spoofed-bullet
    -- comparison. Without this set, ordinary melee, vehicle, fire and environmental damage can
    -- be compared with the player's selected gun and create false positives.
    local ignoredSpoofedBulletWeapons = {
        [0] = true, [126349499] = true, [600439132] = true, [2725352035] = true,
        [1198879012] = true, [4222310262] = true, [2461879995] = true, [3425972830] = true,
        [133987706] = true, [2741846334] = true, [3452007600] = true, [4194021054] = true,
        [324506233] = true, [2339582971] = true, [2294779575] = true, [28811031] = true,
        [148160082] = true, [1223143800] = true, [4284007675] = true, [1936677264] = true,
        [539292904] = true, [910830060] = true, [3750660587] = true, [341774354] = true,
        [3204302209] = true, [2282558706] = true, [431576697] = true, [2092838988] = true,
        [476907586] = true, [3048454573] = true, [328167896] = true, [190244068] = true,
        [1151689097] = true, [3293463361] = true, [2556895291] = true, [2756453005] = true,
        [1200179045] = true, [525623141] = true, [4148791700] = true, [1000258817] = true,
        [3628350041] = true, [741027160] = true, [3959029566] = true, [1817275304] = true,
        [1338760315] = true, [2722615358] = true, [3936892403] = true, [2600428406] = true,
        [3036244276] = true, [1595421922] = true, [3393648765] = true, [2700898573] = true,
        [3507816399] = true, [1416047217] = true, [1566990507] = true, [1987049393] = true,
        [2011877270] = true, [1331922171] = true, [1226518132] = true, [855547631] = true,
        [785467445] = true, [704686874] = true, [1119518887] = true, [153396725] = true,
        [2861067768] = true, [507170720] = true, [2206953837] = true, [394659298] = true,
        [711953949] = true, [3754621092] = true, [3303022956] = true, [3846072740] = true,
        [3857952303] = true, [3123149825] = true, [4128808778] = true, [3808236382] = true,
        [2220197671] = true, [1198717003] = true, [3708963429] = true, [2786772340] = true,
        [1097917585] = true, [3643944669] = true, [2344076862] = true, [3595383913] = true,
        [3796180438] = true, [1966766321] = true, [3473446624] = true, [1186503822] = true,
        [3800181289] = true, [1638077257] = true, [2456521956] = true, [2467888918] = true,
        [2263283790] = true, [162065050] = true, [3530961278] = true, [3177079402] = true,
        [3878337474] = true, [158495693] = true, [1820910717] = true, [50118905] = true,
        [84788907] = true, [3946965070] = true, [231629074] = true, [3169388763] = true,
        [1371067624] = true, [3450622333] = true, [4171469727] = true, [3355244860] = true,
        [3595964737] = true, [2667462330] = true, [968648323] = true, [955522731] = true,
        [519052682] = true, [1176362416] = true, [3565779982] = true, [3884172218] = true,
        [1744687076] = true, [3670375085] = true, [2656583842] = true, [1015268368] = true,
        [1945616459] = true, [3683206664] = true, [1697521053] = true, [1177935125] = true,
        [2156678476] = true, [341154295] = true, [1192341548] = true, [2966510603] = true,
        [1217122433] = true, [376489128] = true, [1100844565] = true, [3041872152] = true,
        [1155224728] = true, [729375873] = true, [2144528907] = true, [2756787765] = true,
        [4094131943] = true, [1347266149] = true, [2275421702] = true, [1150790720] = true,
        [1741783703] = true, [1392289305] = true, [3940737434] = true, [4161575695] = true,
        [3948829706] = true, [3014743549] = true, [3794660812] = true, [3746472001] = true,
        [3611149825] = true, [3059926651] = true, [2361261192] = true, [1984488269] = true,
        [1790524546] = true, [1599495177] = true, [984313451] = true, [562032424] = true,
        [816319410] = true,
    }
    local requestControlAnimHashes = {
        [274603296] = true, [269768552] = true,
        [789512159] = true, [2178555905] = true, [1050245] = true, [1050677] = true,
        [137702147] = true, [2151786840] = true, [418136066] = true, [134355605] = true,
        [134363797] = true, [134277781] = true, [134271637] = true, [2148346200] = true,
        [2149820760] = true, [2148444504] = true, [3024097374] = true, [3236761604] = true,
        [1049653] = true, [1049717] = true,
    }
    local requestControlCameraHashes = {
        [3918430216] = true, [100666202] = true, [444598280] = true, [444598277] = true,
        [444598281] = true, [173650] = true, [2236392730] = true, [109036198] = true,
    }

    local function enabled(name)
        return WailsSessionSecurityPrivate.authConfigurationReady
            and detectionConfig[name] == true
    end

    local function validPlayer(src)
        src = tonumber(src)
        return src and src > 0 and GetPlayerName(src) ~= nil and src or nil
    end

    -- Scoped to the detection being enforced, so a group exempted from NoClip alone does not
    -- also silence Teleport or SpeedHack coming out of this same lane. Entity/movement hot paths
    -- ask about several scopes per player, so cache each answer for at most one second. Policy
    -- revision and connection-epoch changes invalidate it immediately; the short TTL preserves
    -- live ACE changes without repeating identifier/group scans for every network event.
    -- `nowHint` lets a caller that already holds a GetGameTimer reading for this tick pass it in
    -- instead of making this function take another one. It is only ever a timer value; nothing about
    -- the bypass decision itself can be influenced through it, and an absent or malformed hint
    -- simply falls back to reading the clock here.
    local function bypassed(src, detectionType, nowHint)
        if type(detectionType) ~= 'string' or detectionType == '' then return false end
        local numericSrc = tonumber(src)
        if numericSrc == nil or numericSrc <= 0 then return false end
        local revision = WailsSessionSecurityPrivate.gameplayBypassPolicyGeneration
        local connectionEpoch = WailsSessionSecurityPrivate.connectionEpochs[numericSrc] or 0
        local cached = bypassScopeCache[numericSrc]
        local now = type(nowHint) == 'number' and nowHint or GetGameTimer()
        -- Fast path, and the reason this function was worth touching at all: the entity and damage
        -- handlers ask about several scopes for the SAME player in one event, and the 250ms lane
        -- asks four times per player per tick. Every one of those used to run validPlayer first,
        -- which means a GetPlayerName native call across the Lua/C boundary, before it was allowed
        -- to look at the cache it was going to hit anyway. On 64 slots that alone was roughly 2500
        -- native calls a second spent proving something the cache entry already proves.
        --
        -- An entry that still matches this player's connection epoch and the current policy
        -- revision was necessarily built while they were connected, and it cannot outlive them:
        -- clearPlayerState drops it from playerDropped, and the 250ms lane drops it again for any
        -- source whose ped has gone. So the probe would only ever repeat a proof already in hand.
        if cached ~= nil
            and cached.revision == revision
            and cached.connectionEpoch == connectionEpoch
            and WailsSessionSecurityPrivate.timerElapsed(now, cached.checkedAt) <= 1000
        then
            local fastResult = cached.scopes[detectionType]
            if fastResult ~= nil then return fastResult end
        end
        -- Slow path keeps the full probe: building or refreshing an entry still has to establish
        -- that this source is a real connected player before anything is cached against it.
        src = validPlayer(numericSrc)
        if src == nil then return false end
        if not cached or cached.revision ~= revision or cached.connectionEpoch ~= connectionEpoch
            or WailsSessionSecurityPrivate.timerElapsed(now, cached.checkedAt) > 1000
        then
            cached = {
                revision = revision,
                connectionEpoch = connectionEpoch,
                checkedAt = now,
                scopes = {},
            }
            bypassScopeCache[src] = cached
        end
        local cachedResult = cached.scopes[detectionType]
        if cachedResult ~= nil then return cachedResult end
        local result = WailsSessionSecurityPrivate.hasGameplayBypass(src, detectionType)
        cached.scopes[detectionType] = result == true
        return result == true
    end

    local function activeFor(src, detectionType, nowHint)
        return enabled(detectionType) and not bypassed(src, detectionType, nowHint)
    end

    local function policyNumber(name)
        local value = WailsSessionSecurityPrivate.legacyDetectionPolicy[name]
        return value
    end

    local function policyListContains(name, candidate)
        local values = WailsSessionSecurityPrivate.legacyDetectionPolicy[name]
        if type(values) ~= 'table' then return false, nil end
        for index = 1, #values do
            if values[index] == candidate then return true, values[index] end
        end
        return false, nil
    end

    -- Model names that belong to specific third-party resources, seeded so an owner enabling an
    -- allowlist does not have to enumerate another script's props by hand. Ported from
    -- WaveShield's autoWhiteListTable, minus its own admin resource. A set is only merged while
    -- that exact resource is started, so a server that does not run it gains nothing; the
    -- resource contributes only its presence, never any model of its own choosing, which keeps
    -- this out of the trust boundary. It lives here and not in the policy because ox_inventory
    -- and rcore_casino each exceed the 512-entry wire cap on their own.
    local RESOURCE_MODEL_ALLOWLIST_SEED = {
        WhiteListedObjects = {
            ['default'] = {
                 'p_parachute1_mp_s', 'p_parachute1_mp_dec', 'imp_prop_impexp_para_s', 'prop_roadcone01a',
                 'prop_roadcone02a', 'prop_juicestand', 'xm_prop_x17_tem_control_01', 'prop_npc_phone',
                 'prop_npc_phone_02', 'prop_cs_phone_01', 'prop_amb_phone', 'prop_cs_burger_01',
                 'prop_sandwich_01', 'prop_ld_flow_bottle', 'L1_1',
            },
            ['dpemotes'] = {
                 'ba_prop_battle_hobby_horse', 'ba_prop_battle_hobby_horse', 'ba_prop_battle_hobby_horse',
                 'ng_proc_cigarette01a', 'p_amb_brolly_01', 'hei_prop_heist_box', 'bzzz_prop_cake_birthday_001',
                 'bzzz_prop_cake_baby_001', 'bzzz_prop_cake_casino001', 'bzzz_prop_cake_love_001', 'pata_cake',
                 'pata_cake2', 'pata_cake3', 'prop_single_rose', 'heart_balloon', 'prop_ld_suitcase_01',
                 'prop_security_case_01', 'prop_boombox_01', 'prop_cs_sol_glasses', 'prop_tool_box_04',
                 'imp_prop_tool_box_01a', 'xm3_prop_xm3_tool_box_01a', 'xm3_prop_xm3_tool_box_02a',
                 'prop_cs_street_binbag_01', 'v_ret_ml_beerdus', 'v_ret_ml_beeram', 'v_ret_ml_beerpride',
                 'v_ret_ml_beerbar', 'pata_christmasfood7', 'prop_energy_drink', 'sf_prop_sf_can_01a',
                 'sf_p_sf_grass_gls_s_01a', 'vw_prop_casino_water_bottle_01a', 'natty_lollipop_spin01',
                 'natty_lollipop_spin02', 'natty_lollipop_spin03', 'natty_lollipop_spin04',
                 'natty_lollipop_spin05', 'sf_prop_sf_guitar_case_01a', 'prop_acc_guitar_01',
                 'prop_el_guitar_01', 'prop_el_guitar_02', 'prop_el_guitar_03', 'vw_prop_casino_art_guitar_01a',
                 'sf_prop_sf_el_guitar_02a', 'prop_acc_guitar_01', 'prop_tourist_map_01', 'prop_ing_camera_01',
                 'prop_ld_case_01', 'prop_ld_case_01', 'prop_gun_case_01', 'prop_cs_tablet', 'prop_cs_tablet',
                 'sf_prop_sf_tablet_01a', 'sf_prop_sf_tablet_01a', 'prop_phone_taymckenzienz',
                 'prop_phone_taymckenzienz', 'prop_cs_hand_radio', 'prop_cs_hand_radio', 'prop_cs_hand_radio',
                 'prop_cs_hand_radio', 'prop_sponge_01', 'prop_sponge_01', 'prop_cs_protest_sign_01',
                 'pride_sign_01', 'prop_binoc_01', 'prop_binoc_01', 'prop_tennis_bag_01', 'prop_curl_bar_01',
                 'prop_curl_bar_01', 'w_am_jerrycan', 'w_am_jerrycan', 'w_am_jerrycan', 'prop_sign_road_01a',
                 'prop_sign_road_02a', 'prop_sign_road_03d', 'prop_sign_road_04a', 'prop_sign_road_04w',
                 'prop_sign_road_05a', 'prop_sign_road_05t', 'prop_sign_freewayentrance',
                 'prop_snow_sign_road_01a', 'prop_roadcone02b', 'prop_food_bs_tray_03', 'prop_food_bs_tray_02',
                 'prop_food_cb_tray_02', 'prop_food_tray_02', 'prop_food_tray_03', 'prop_food_bs_tray_02',
                 'prop_food_cb_tray_02', 'prop_food_tray_02', 'prop_food_tray_02', 'prop_food_bs_tray_02',
                 'prop_food_bs_tray_02', 'prop_food_bs_tray_03', 'prop_food_cb_tray_02', 'prop_food_tray_02',
                 'prop_food_tray_02', 'prop_pizza_box_02', 'prop_food_bs_bag_01', 'prop_food_cb_bag_01',
                 'prop_food_bag1', 'prop_cs_spray_can', 'prop_cs_spray_can', 'prop_cs_spray_can',
                 'prop_cs_spray_can', 'prop_cs_spray_can', 'prop_cs_spray_can', 'h4_prop_h4_caviar_tin_01a',
                 'prop_cs_plate_01', 'prop_v_cam_01', 'p_ing_microphonel_01', 'prop_v_bmike_01',
                 'sf_prop_sf_mic_01a', 'sf_prop_sf_mic_01a', 'sf_prop_sf_mic_01a', 'sf_prop_sf_mic_01a',
                 'sf_prop_sf_mic_01a', 'v_ilev_fos_mic', 'v_ilev_fos_mic', 'sf_prop_sf_mic_01a',
                 'sf_prop_sf_mic_01a', 'sf_prop_sf_mic_01a', 'prop_leaf_blower_01', 'prop_fish_slice_01',
                 'prop_veg_crop_03_pump', 'prop_veg_crop_03_pump', 'reh_prop_reh_lantern_pk_01a',
                 'reh_prop_reh_lantern_pk_01b', 'reh_prop_reh_lantern_pk_01c', 'prop_cs_mop_s', 'prop_cs_mop_s',
                 'prop_tool_rake', 'prop_tool_rake', 'prop_tool_rake', 'prop_tool_rake', 'prop_tool_broom',
                 'prop_tool_broom', 'prop_tool_broom', 'prop_tool_broom', 'vw_prop_vw_tray_01a',
                 'prop_toilet_roll_01', 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz',
                 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz',
                 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz',
                 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz',
                 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz',
                 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz',
                 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz',
                 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz',
                 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz',
                 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz',
                 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz',
                 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz', 'v_res_tre_remote', 'p_armchair_01_s',
                 'ba_prop_battle_club_chair_03', 'ba_prop_battle_club_chair_03', 'ba_prop_battle_club_chair_03',
                 'ba_prop_battle_club_chair_03', 'prop_tool_shovel', 'prop_bongos_01',
                 'xm_prop_x17_bag_med_01a', 'bkr_prop_duffel_bag_01a', 'vw_prop_casino_shopping_bag_01a',
                 'prop_shopping_bags02', 'prop_cs_shopping_bag', 'prop_franklin_dl', 'prop_fib_badge',
                 'prop_michael_sec_id', 'prop_trev_sec_id', 'p_ld_id_card_002', 'prop_cs_r_business_card',
                 'prop_michael_sec_id', 'prop_cop_badge', 'bkr_prop_fakeid_singledriverl',
                 'bkr_prop_fakeid_openpassport', 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz',
                 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz',
                 'prop_phone_taymckenzienz', 'prop_wheel_tyre', 'prop_golf_wood_01', 'v_ret_gc_cashreg',
                 'prop_weed_block_01', 'bkr_prop_weed_bigbag_01a', 'bkr_prop_weed_01_small_01c',
                 'bkr_prop_weed_01_small_01b', 'bkr_prop_weed_lrg_01b', 'bkr_prop_weed_bucket_open_01a',
                 'prop_skid_chair_02', 'prop_skid_chair_02', 'prop_skid_chair_02', 'prop_single_rose',
                 'prop_single_rose', 'v_ret_ml_beerben1', 'v_ret_ml_beerbla1', 'v_ret_ml_beerjak1',
                 'v_ret_ml_beerlog1', 'v_ret_ml_beerpis1', 'prop_beer_box_01', 'prop_bin_08open',
                 'prop_cs_bin_01', 'prop_cs_bin_03', 'prop_bin_08a', 'prop_bin_07d', 'prop_parking_wand_01',
                 'prop_parking_wand_01', 'prop_phone_taymckenzienz', 'prop_ld_flow_bottle',
                 'prop_surf_board_01', 'xs_prop_arena_screen_tv_01', 'prop_beach_ring_01',
                 'bkr_prop_biker_case_shut', 'prop_cash_case_01', 'prop_cash_case_02',
                 'ch_prop_ch_security_case_01a', 'prop_suitcase_01c', 'prop_suitcase_03', 'prop_megaphone_01',
                 'prop_megaphone_01', 'prop_megaphone_01', 'bzzz_event_easter_basket_b',
                 'bzzz_event_easter_bunny_a', 'prop_bskball_01', 'prop_bskball_01', 'prop_bskball_01',
                 'prop_bskball_01', 'bzzz_prop_torch_fire001', 'bzzz_prop_torch_fire001', 'prop_beer_am',
                 'apple_1', 'xm3_prop_xm3_pineapple_01a', 'xm3_prop_xm3_present_01a', 'xm3_prop_xm3_papers_01a',
                 'taymckenzienz_skateboard02', 'prop_cs_sol_glasses', 'taymckenzienz_skateboard01',
                 'taymckenzienz_skateboard01', 'prop_cs_sol_glasses', 'taymckenzienz_skateboard02',
                 'taymckenzienz_skateboard02', 'w_pi_revolver_b', 'prop_riot_shield', 'prop_ballistic_shield',
                 'prop_fib_coffee',
            },
            ['esx_basicneeds'] = {
                 'prop_cs_burger_01', 'prop_choc_ego', 'ng_proc_food_ornge1a', 'v_ret_ml_chips4',
                 'prop_sandwich_01', 'prop_ld_flow_bottle', 'prop_ecola_can', 'prop_ld_can_01',
                 'prop_fib_coffee', 'prop_amb_beer_bottle', 'prop_wine_bot_01', 'prop_vodka_bottle',
                 'prop_cs_whiskey_bottle', 'prop_tequila_bottle', 'prop_cs_milk_01', 'prop_rum_bottle',
                 'prop_bottle_cognac', 'prop_wine_white', 'prop_cs_hotdog_01', 'prop_taco_01', 'prop_donut_01',
                 'prop_donut_02', 'prop_food_bs_chips', 'p_amb_coffeecup_01',
            },
            ['lb-phone'] = {
                 'lb_phone_prop',
            },
            ['ox_inventory'] = {
                 'w_am_baseball', 'w_am_brfcase', 'w_am_case', 'w_am_digiscanner', 'w_am_digiscanner_reh',
                 'w_am_fire_exting', 'w_am_flare', 'w_am_jerrycan', 'w_am_jerrycan_sf', 'w_am_papers_xm3',
                 'w_ar_advancedrifle', 'w_ar_advancedrifle_luxe', 'w_ar_advancedrifle_luxe_mag1',
                 'w_ar_advancedrifle_luxe_mag2', 'w_ar_advancedrifle_mag1', 'w_ar_advancedrifle_mag2',
                 'w_ar_assaultrifle', 'w_ar_assaultrifle_boxmag', 'w_ar_assaultrifle_boxmag_luxe',
                 'w_ar_assaultrifle_luxe', 'w_ar_assaultrifle_luxe_mag1', 'w_ar_assaultrifle_luxe_mag2',
                 'w_ar_assaultrifle_mag1', 'w_ar_assaultrifle_mag2', 'w_ar_assaultrifle_smg',
                 'w_ar_assaultrifle_smg_mag1', 'w_ar_assaultrifle_smg_mag2', 'w_ar_assaultriflemk2',
                 'w_ar_assaultriflemk2_mag_ap', 'w_ar_assaultriflemk2_mag_fmj', 'w_ar_assaultriflemk2_mag_inc',
                 'w_ar_assaultriflemk2_mag_tr', 'w_ar_assaultriflemk2_mag1', 'w_ar_assaultriflemk2_mag2',
                 'w_ar_bp_mk2_barrel1', 'w_ar_bp_mk2_barrel2', 'w_ar_bullpuprifle', 'w_ar_bullpuprifle_luxe',
                 'w_ar_bullpuprifle_luxe_mag1', 'w_ar_bullpuprifle_luxe_mag2', 'w_ar_bullpuprifle_mag1',
                 'w_ar_bullpuprifle_mag2', 'w_ar_bullpuprifleh4', 'w_ar_bullpuprifleh4_mag1',
                 'w_ar_bullpuprifleh4_mag2', 'w_ar_bullpuprifleh4_sight', 'w_ar_bullpupriflemk2',
                 'w_ar_bullpupriflemk2_camo_ind1', 'w_ar_bullpupriflemk2_camo1', 'w_ar_bullpupriflemk2_camo10',
                 'w_ar_bullpupriflemk2_camo2', 'w_ar_bullpupriflemk2_camo3', 'w_ar_bullpupriflemk2_camo4',
                 'w_ar_bullpupriflemk2_camo5', 'w_ar_bullpupriflemk2_camo6', 'w_ar_bullpupriflemk2_camo7',
                 'w_ar_bullpupriflemk2_camo8', 'w_ar_bullpupriflemk2_camo9', 'w_ar_bullpupriflemk2_mag_ap',
                 'w_ar_bullpupriflemk2_mag_fmj', 'w_ar_bullpupriflemk2_mag_inc', 'w_ar_bullpupriflemk2_mag_tr',
                 'w_ar_bullpupriflemk2_mag1', 'w_ar_bullpupriflemk2_mag2', 'w_ar_carbinerifle',
                 'w_ar_carbinerifle_boxmag', 'w_ar_carbinerifle_boxmag_luxe', 'w_ar_carbinerifle_luxe',
                 'w_ar_carbinerifle_luxe_mag1', 'w_ar_carbinerifle_luxe_mag2', 'w_ar_carbinerifle_mag1',
                 'w_ar_carbinerifle_mag2', 'w_ar_carbinerifle_reh', 'w_ar_carbineriflemk2',
                 'w_ar_carbineriflemk2_camo_ind1', 'w_ar_carbineriflemk2_camo1', 'w_ar_carbineriflemk2_camo10',
                 'w_ar_carbineriflemk2_camo2', 'w_ar_carbineriflemk2_camo3', 'w_ar_carbineriflemk2_camo4',
                 'w_ar_carbineriflemk2_camo5', 'w_ar_carbineriflemk2_camo6', 'w_ar_carbineriflemk2_camo7',
                 'w_ar_carbineriflemk2_camo8', 'w_ar_carbineriflemk2_camo9', 'w_ar_carbineriflemk2_mag_ap',
                 'w_ar_carbineriflemk2_mag_fmj', 'w_ar_carbineriflemk2_mag_inc', 'w_ar_carbineriflemk2_mag_tr',
                 'w_ar_carbineriflemk2_mag1', 'w_ar_carbineriflemk2_mag2', 'w_ar_heavyrifleh',
                 'w_ar_heavyrifleh_sight', 'w_ar_musket', 'w_ar_railgun', 'w_ar_railgun_mag1',
                 'w_ar_railgun_xm3', 'w_ar_sc_barrel_1', 'w_ar_sc_barrel_2', 'w_ar_specialcarbine',
                 'w_ar_specialcarbine_boxmag', 'w_ar_specialcarbine_boxmag_luxe', 'w_ar_specialcarbine_luxe',
                 'w_ar_specialcarbine_luxe_mag1', 'w_ar_specialcarbine_luxe_mag2', 'w_ar_specialcarbine_mag1',
                 'w_ar_specialcarbine_mag2', 'w_ar_specialcarbinemk2', 'w_ar_specialcarbinemk2_camo_ind',
                 'w_ar_specialcarbinemk2_camo1', 'w_ar_specialcarbinemk2_camo10',
                 'w_ar_specialcarbinemk2_camo2', 'w_ar_specialcarbinemk2_camo3', 'w_ar_specialcarbinemk2_camo4',
                 'w_ar_specialcarbinemk2_camo5', 'w_ar_specialcarbinemk2_camo6', 'w_ar_specialcarbinemk2_camo7',
                 'w_ar_specialcarbinemk2_camo8', 'w_ar_specialcarbinemk2_camo9',
                 'w_ar_specialcarbinemk2_mag_ap', 'w_ar_specialcarbinemk2_mag_fmj',
                 'w_ar_specialcarbinemk2_mag_inc', 'w_ar_specialcarbinemk2_mag_tr',
                 'w_ar_specialcarbinemk2_mag1', 'w_ar_specialcarbinemk2_mag2', 'w_ar_srifle',
                 'w_arena_airmissile_01a', 'w_at_afgrip_2', 'w_at_ar_afgrip', 'w_at_ar_afgrip_luxe',
                 'w_at_ar_barrel_1', 'w_at_ar_barrel_2', 'w_at_ar_flsh', 'w_at_ar_flsh_luxe',
                 'w_at_ar_flsh_pdluxe', 'w_at_ar_flsh_reh', 'w_at_ar_supp', 'w_at_ar_supp_02',
                 'w_at_ar_supp_luxe', 'w_at_ar_supp_luxe_02', 'w_at_armk2_camo_ind1', 'w_at_armk2_camo1',
                 'w_at_armk2_camo10', 'w_at_armk2_camo2', 'w_at_armk2_camo3', 'w_at_armk2_camo4',
                 'w_at_armk2_camo5', 'w_at_armk2_camo6', 'w_at_armk2_camo7', 'w_at_armk2_camo8',
                 'w_at_armk2_camo9', 'w_at_cr_barrel_1', 'w_at_cr_barrel_2', 'w_at_heavysnipermk2_camo_ind1',
                 'w_at_heavysnipermk2_camo1', 'w_at_heavysnipermk2_camo10', 'w_at_heavysnipermk2_camo2',
                 'w_at_heavysnipermk2_camo3', 'w_at_heavysnipermk2_camo4', 'w_at_heavysnipermk2_camo5',
                 'w_at_heavysnipermk2_camo6', 'w_at_heavysnipermk2_camo7', 'w_at_heavysnipermk2_camo8',
                 'w_at_heavysnipermk2_camo9', 'w_at_hrh_camo1', 'w_at_mg_barrel_1', 'w_at_mg_barrel_2',
                 'w_at_muzzle_1', 'w_at_muzzle_2', 'w_at_muzzle_3', 'w_at_muzzle_4', 'w_at_muzzle_5',
                 'w_at_muzzle_6', 'w_at_muzzle_7', 'w_at_muzzle_8', 'w_at_muzzle_8_xm17', 'w_at_muzzle_9',
                 'w_at_pi_comp_1', 'w_at_pi_comp_2', 'w_at_pi_comp_3', 'w_at_pi_flsh', 'w_at_pi_flsh_2',
                 'w_at_pi_flsh_luxe', 'w_at_pi_flsh_pdluxe', 'w_at_pi_rail_1', 'w_at_pi_rail_2',
                 'w_at_pi_snsmk2_flsh_1', 'w_at_pi_supp', 'w_at_pi_supp_2', 'w_at_pi_supp_luxe',
                 'w_at_pi_supp_luxe_2', 'w_at_railcover_01', 'w_at_sb_barrel_1', 'w_at_sb_barrel_2',
                 'w_at_scope_large', 'w_at_scope_large_luxe', 'w_at_scope_macro', 'w_at_scope_macro_02_luxe',
                 'w_at_scope_macro_2', 'w_at_scope_macro_2_mk2', 'w_at_scope_macro_luxe', 'w_at_scope_max',
                 'w_at_scope_max_luxe', 'w_at_scope_medium', 'w_at_scope_medium_2', 'w_at_scope_medium_luxe',
                 'w_at_scope_nv', 'w_at_scope_small', 'w_at_scope_small_02a_luxe', 'w_at_scope_small_2',
                 'w_at_scope_small_luxe', 'w_at_scope_small_mk2', 'w_at_sights_1', 'w_at_sights_smg',
                 'w_at_smgmk2_camo_ind1', 'w_at_smgmk2_camo1', 'w_at_smgmk2_camo10', 'w_at_smgmk2_camo2',
                 'w_at_smgmk2_camo3', 'w_at_smgmk2_camo4', 'w_at_smgmk2_camo5', 'w_at_smgmk2_camo6',
                 'w_at_smgmk2_camo7', 'w_at_smgmk2_camo8', 'w_at_smgmk2_camo9', 'w_at_sr_barrel_1',
                 'w_at_sr_barrel_2', 'w_at_sr_supp', 'w_at_sr_supp_2', 'w_at_sr_supp_luxe', 'w_at_sr_supp3',
                 'w_battle_airmissile_01', 'w_ch_jerrycan', 'w_ex_apmine', 'w_ex_arena_landmine_01b',
                 'w_ex_birdshat', 'w_ex_grenadefrag', 'w_ex_grenadesmoke', 'w_ex_molotov', 'w_ex_pe',
                 'w_ex_pipebomb', 'w_ex_snowball', 'w_ex_vehiclegrenade', 'w_ex_vehiclemine',
                 'w_ex_vehiclemissile_1', 'w_ex_vehiclemissile_2', 'w_ex_vehiclemissile_3',
                 'w_ex_vehiclemissile_4', 'w_ex_vehiclemortar', 'w_lr_40mm', 'w_lr_compactgl',
                 'w_lr_compactgl_mag1', 'w_lr_compactml', 'w_lr_compactml_mag1', 'w_lr_firework',
                 'w_lr_firework_rocket', 'w_lr_grenadelauncher', 'w_lr_homing', 'w_lr_homing_rocket',
                 'w_lr_ml_40mm', 'w_lr_rpg', 'w_lr_rpg_rocket', 'w_me_bat', 'w_me_bat_xm3', 'w_me_bat_xm3_01',
                 'w_me_bat_xm3_02', 'w_me_bat_xm3_03', 'w_me_bat_xm3_04', 'w_me_bat_xm3_05', 'w_me_bat_xm3_06',
                 'w_me_bat_xm3_07', 'w_me_bat_xm3_08', 'w_me_bat_xm3_09', 'w_me_battleaxe', 'w_me_bottle',
                 'w_me_candy_xm3', 'w_me_crowbar', 'w_me_dagger', 'w_me_flashlight', 'w_me_flashlight_flash',
                 'w_me_gclub', 'w_me_hammer', 'w_me_hatchet', 'w_me_knife_01', 'w_me_knife_xm3',
                 'w_me_knife_xm3_01', 'w_me_knife_xm3_02', 'w_me_knife_xm3_03', 'w_me_knife_xm3_04',
                 'w_me_knife_xm3_05', 'w_me_knife_xm3_06', 'w_me_knife_xm3_07', 'w_me_knife_xm3_08',
                 'w_me_knife_xm3_09', 'w_me_knuckle', 'w_me_knuckle_02', 'w_me_knuckle_bg', 'w_me_knuckle_dlr',
                 'w_me_knuckle_dmd', 'w_me_knuckle_ht', 'w_me_knuckle_lv', 'w_me_knuckle_pc',
                 'w_me_knuckle_slg', 'w_me_knuckle_vg', 'w_me_machette_lr', 'w_me_nightstick', 'w_me_poolcue',
                 'w_me_stonehatchet', 'w_me_switchblade', 'w_me_switchblade_b', 'w_me_switchblade_g',
                 'w_me_wrench', 'w_mg_combatmg', 'w_mg_combatmg_luxe', 'w_mg_combatmg_luxe_mag1',
                 'w_mg_combatmg_luxe_mag2', 'w_mg_combatmg_mag1', 'w_mg_combatmg_mag2', 'w_mg_combatmgmk2',
                 'w_mg_combatmgmk2_camo_ind1', 'w_mg_combatmgmk2_camo1', 'w_mg_combatmgmk2_camo10',
                 'w_mg_combatmgmk2_camo2', 'w_mg_combatmgmk2_camo3', 'w_mg_combatmgmk2_camo4',
                 'w_mg_combatmgmk2_camo5', 'w_mg_combatmgmk2_camo6', 'w_mg_combatmgmk2_camo7',
                 'w_mg_combatmgmk2_camo8', 'w_mg_combatmgmk2_camo9', 'w_mg_combatmgmk2_mag_ap',
                 'w_mg_combatmgmk2_mag_fmj', 'w_mg_combatmgmk2_mag_inc', 'w_mg_combatmgmk2_mag_tr',
                 'w_mg_combatmgmk2_mag1', 'w_mg_combatmgmk2_mag2', 'w_mg_mg', 'w_mg_mg_luxe',
                 'w_mg_mg_luxe_mag1', 'w_mg_mg_luxe_mag2', 'w_mg_mg_mag1', 'w_mg_mg_mag2', 'w_mg_minigun',
                 'w_mg_sminigun', 'w_pi_appistol', 'w_pi_appistol_luxe', 'w_pi_appistol_mag1',
                 'w_pi_appistol_mag1_luxe', 'w_pi_appistol_mag2', 'w_pi_appistol_mag2_luxe',
                 'w_pi_appistol_sts', 'w_pi_ceramic_mag1', 'w_pi_ceramic_pistol', 'w_pi_ceramic_supp',
                 'w_pi_combatpistol', 'w_pi_combatpistol_luxe', 'w_pi_combatpistol_luxe_mag1',
                 'w_pi_combatpistol_luxe_mag2', 'w_pi_combatpistol_mag1', 'w_pi_combatpistol_mag2',
                 'w_pi_flaregun', 'w_pi_flaregun_mag1', 'w_pi_flaregun_shell', 'w_pi_heavypistol',
                 'w_pi_heavypistol_luxe', 'w_pi_heavypistol_luxe_mag1', 'w_pi_heavypistol_luxe_mag2',
                 'w_pi_heavypistol_mag1', 'w_pi_heavypistol_mag2', 'w_pi_pistol', 'w_pi_pistol_luxe',
                 'w_pi_pistol_luxe_mag1', 'w_pi_pistol_luxe_mag2', 'w_pi_pistol_mag1', 'w_pi_pistol_mag2',
                 'w_pi_pistol_xm3', 'w_pi_pistol_xm3_mag1', 'w_pi_pistol_xm3_supp', 'w_pi_pistol50',
                 'w_pi_pistol50_luxe', 'w_pi_pistol50_mag1', 'w_pi_pistol50_mag1_luxe', 'w_pi_pistol50_mag2',
                 'w_pi_pistol50_mag2_luxe', 'w_pi_pistolmk2', 'w_pi_pistolmk2_camo_ind1',
                 'w_pi_pistolmk2_camo_sg', 'w_pi_pistolmk2_camo_sl_ind1', 'w_pi_pistolmk2_camo_sl_sg',
                 'w_pi_pistolmk2_camo1', 'w_pi_pistolmk2_camo10', 'w_pi_pistolmk2_camo2',
                 'w_pi_pistolmk2_camo3', 'w_pi_pistolmk2_camo4', 'w_pi_pistolmk2_camo5', 'w_pi_pistolmk2_camo6',
                 'w_pi_pistolmk2_camo7', 'w_pi_pistolmk2_camo8', 'w_pi_pistolmk2_camo9',
                 'w_pi_pistolmk2_mag_fmj', 'w_pi_pistolmk2_mag_hp', 'w_pi_pistolmk2_mag_inc',
                 'w_pi_pistolmk2_mag_tr', 'w_pi_pistolmk2_mag1', 'w_pi_pistolmk2_mag2',
                 'w_pi_pistolmk2_slide_camo1', 'w_pi_pistolmk2_slide_camo10', 'w_pi_pistolmk2_slide_camo2',
                 'w_pi_pistolmk2_slide_camo3', 'w_pi_pistolmk2_slide_camo4', 'w_pi_pistolmk2_slide_camo5',
                 'w_pi_pistolmk2_slide_camo6', 'w_pi_pistolmk2_slide_camo7', 'w_pi_pistolmk2_slide_camo8',
                 'w_pi_pistolmk2_slide_camo9', 'w_pi_raygun', 'w_pi_raygun_ev', 'w_pi_revolver',
                 'w_pi_revolver_b', 'w_pi_revolver_g', 'w_pi_revolver_mag1', 'w_pi_revolvermk2',
                 'w_pi_revolvermk2_camo_ind', 'w_pi_revolvermk2_camo1', 'w_pi_revolvermk2_camo10',
                 'w_pi_revolvermk2_camo2', 'w_pi_revolvermk2_camo3', 'w_pi_revolvermk2_camo4',
                 'w_pi_revolvermk2_camo5', 'w_pi_revolvermk2_camo6', 'w_pi_revolvermk2_camo7',
                 'w_pi_revolvermk2_camo8', 'w_pi_revolvermk2_camo9', 'w_pi_revolvermk2_mag1',
                 'w_pi_revolvermk2_mag2', 'w_pi_revolvermk2_mag3', 'w_pi_revolvermk2_mag4',
                 'w_pi_revolvermk2_mag5', 'w_pi_singleshot', 'w_pi_singleshot_shell', 'w_pi_singleshoth4',
                 'w_pi_singleshoth4_shell', 'w_pi_sns_pistol', 'w_pi_sns_pistol_luxe',
                 'w_pi_sns_pistol_luxe_mag1', 'w_pi_sns_pistol_luxe_mag2', 'w_pi_sns_pistol_mag1',
                 'w_pi_sns_pistol_mag2', 'w_pi_sns_pistolmk2', 'w_pi_sns_pistolmk2_camo_ind1',
                 'w_pi_sns_pistolmk2_camo1', 'w_pi_sns_pistolmk2_camo10', 'w_pi_sns_pistolmk2_camo2',
                 'w_pi_sns_pistolmk2_camo3', 'w_pi_sns_pistolmk2_camo4', 'w_pi_sns_pistolmk2_camo5',
                 'w_pi_sns_pistolmk2_camo6', 'w_pi_sns_pistolmk2_camo7', 'w_pi_sns_pistolmk2_camo8',
                 'w_pi_sns_pistolmk2_camo9', 'w_pi_sns_pistolmk2_mag_fmj', 'w_pi_sns_pistolmk2_mag_hp',
                 'w_pi_sns_pistolmk2_mag_inc', 'w_pi_sns_pistolmk2_mag_tr', 'w_pi_sns_pistolmk2_mag1',
                 'w_pi_sns_pistolmk2_mag2', 'w_pi_sns_pistolmk2_sl_camo_ind1', 'w_pi_sns_pistolmk2_sl_camo1',
                 'w_pi_sns_pistolmk2_sl_camo10', 'w_pi_sns_pistolmk2_sl_camo2', 'w_pi_sns_pistolmk2_sl_camo3',
                 'w_pi_sns_pistolmk2_sl_camo4', 'w_pi_sns_pistolmk2_sl_camo5', 'w_pi_sns_pistolmk2_sl_camo6',
                 'w_pi_sns_pistolmk2_sl_camo7', 'w_pi_sns_pistolmk2_sl_camo8', 'w_pi_sns_pistolmk2_sl_camo9',
                 'w_pi_stungun', 'w_pi_vintage_pistol', 'w_pi_vintage_pistol_mag1', 'w_pi_vintage_pistol_mag2',
                 'w_pi_wep1_gun', 'w_pi_wep1_mag1', 'w_pi_wep2_gun', 'w_pi_wep2_gun_mag1', 'w_sb_assaultsmg',
                 'w_sb_assaultsmg_luxe', 'w_sb_assaultsmg_luxe_mag1', 'w_sb_assaultsmg_luxe_mag2',
                 'w_sb_assaultsmg_mag1', 'w_sb_assaultsmg_mag2', 'w_sb_compactsmg', 'w_sb_compactsmg_boxmag',
                 'w_sb_compactsmg_mag1', 'w_sb_compactsmg_mag2', 'w_sb_gusenberg', 'w_sb_gusenberg_mag1',
                 'w_sb_gusenberg_mag2', 'w_sb_microsmg', 'w_sb_microsmg_las', 'w_sb_microsmg_luxe',
                 'w_sb_microsmg_mag1', 'w_sb_microsmg_mag1_luxe', 'w_sb_microsmg_mag2',
                 'w_sb_microsmg_mag2_luxe', 'w_sb_microsmg_xm3', 'w_sb_minismg', 'w_sb_minismg_mag1',
                 'w_sb_minismg_mag2', 'w_sb_pdw', 'w_sb_pdw_boxmag', 'w_sb_pdw_mag1', 'w_sb_pdw_mag2',
                 'w_sb_smg', 'w_sb_smg_boxmag', 'w_sb_smg_boxmag_luxe', 'w_sb_smg_luxe', 'w_sb_smg_luxe_mag1',
                 'w_sb_smg_luxe_mag2', 'w_sb_smg_mag1', 'w_sb_smg_mag2', 'w_sb_smgmk2', 'w_sb_smgmk2_mag_fmj',
                 'w_sb_smgmk2_mag_hp', 'w_sb_smgmk2_mag_inc', 'w_sb_smgmk2_mag_tr', 'w_sb_smgmk2_mag1',
                 'w_sb_smgmk2_mag2', 'w_sg_assaultshotgun', 'w_sg_assaultshotgun_mag1',
                 'w_sg_assaultshotgun_mag2', 'w_sg_bullpupshotgun', 'w_sg_doublebarrel',
                 'w_sg_doublebarrel_mag1', 'w_sg_heavyshotgun', 'w_sg_heavyshotgun_boxmag',
                 'w_sg_heavyshotgun_mag1', 'w_sg_heavyshotgun_mag2', 'w_sg_pumpshotgun', 'w_sg_pumpshotgun_chs',
                 'w_sg_pumpshotgun_luxe', 'w_sg_pumpshotgun_xm3', 'w_sg_pumpshotgunh4',
                 'w_sg_pumpshotgunh4_mag1', 'w_sg_pumpshotgunmk2', 'w_sg_pumpshotgunmk2_camo_ind1',
                 'w_sg_pumpshotgunmk2_camo1', 'w_sg_pumpshotgunmk2_camo10', 'w_sg_pumpshotgunmk2_camo2',
                 'w_sg_pumpshotgunmk2_camo3', 'w_sg_pumpshotgunmk2_camo4', 'w_sg_pumpshotgunmk2_camo5',
                 'w_sg_pumpshotgunmk2_camo6', 'w_sg_pumpshotgunmk2_camo7', 'w_sg_pumpshotgunmk2_camo8',
                 'w_sg_pumpshotgunmk2_camo9', 'w_sg_pumpshotgunmk2_mag_ap', 'w_sg_pumpshotgunmk2_mag_exp',
                 'w_sg_pumpshotgunmk2_mag_hp', 'w_sg_pumpshotgunmk2_mag_inc', 'w_sg_pumpshotgunmk2_mag1',
                 'w_sg_sawnoff', 'w_sg_sawnoff_luxe', 'w_sg_sweeper', 'w_sg_sweeper_mag1',
                 'w_smug_airmissile_01b', 'w_smug_airmissile_02', 'w_smug_bomb_01', 'w_smug_bomb_02',
                 'w_smug_bomb_03', 'w_smug_bomb_04', 'w_sr_heavysniper', 'w_sr_heavysniper_mag1',
                 'w_sr_heavysnipermk2', 'w_sr_heavysnipermk2_mag_ap', 'w_sr_heavysnipermk2_mag_ap2',
                 'w_sr_heavysnipermk2_mag_fmj', 'w_sr_heavysnipermk2_mag_inc', 'w_sr_heavysnipermk2_mag1',
                 'w_sr_heavysnipermk2_mag2', 'w_sr_marksmanrifle', 'w_sr_marksmanrifle_luxe',
                 'w_sr_marksmanrifle_luxe_mag1', 'w_sr_marksmanrifle_luxe_mag2', 'w_sr_marksmanrifle_mag1',
                 'w_sr_marksmanrifle_mag2', 'w_sr_marksmanriflemk2', 'w_sr_marksmanriflemk2_camo_ind',
                 'w_sr_marksmanriflemk2_camo1', 'w_sr_marksmanriflemk2_camo10', 'w_sr_marksmanriflemk2_camo2',
                 'w_sr_marksmanriflemk2_camo3', 'w_sr_marksmanriflemk2_camo4', 'w_sr_marksmanriflemk2_camo5',
                 'w_sr_marksmanriflemk2_camo6', 'w_sr_marksmanriflemk2_camo7', 'w_sr_marksmanriflemk2_camo8',
                 'w_sr_marksmanriflemk2_camo9', 'w_sr_marksmanriflemk2_mag_ap', 'w_sr_marksmanriflemk2_mag_fmj',
                 'w_sr_marksmanriflemk2_mag_inc', 'w_sr_marksmanriflemk2_mag_tr', 'w_sr_marksmanriflemk2_mag1',
                 'w_sr_marksmanriflemk2_mag2', 'w_sr_mr_mk2_barrel_1', 'w_sr_mr_mk2_barrel_2',
                 'w_sr_precisionrifle_reh', 'w_sr_sniperrifle', 'w_sr_sniperrifle_luxe',
                 'w_sr_sniperrifle_mag1', 'w_sr_sniperrifle_mag1_luxe', 'w_sr_w_sr_precisionrifle_reh_mag1',
            },
            ['rcore_beerpong'] = {
                 'prop_cs_paper_cup', 'prop_plastic_cup_02', 'prop_ping_pong', 'prop_amb_beer_bottle',
            },
            ['rcore_casino'] = {
                 'vw_des_vine_casino_doors_01', 'vw_des_vine_casino_doors_02', 'vw_des_vine_casino_doors_03',
                 'vw_des_vine_casino_doors_04', 'vw_des_vine_casino_doors_05', 'vw_des_vine_casino_doors_end',
                 'vw_prop_animscreen_temp_01', 'vw_prop_art_football_01a', 'vw_prop_art_mic_01a',
                 'vw_prop_art_pug_01a', 'vw_prop_art_pug_01b', 'vw_prop_art_pug_02a', 'vw_prop_art_pug_02b',
                 'vw_prop_art_pug_03a', 'vw_prop_art_pug_03b', 'vw_prop_art_resin_balls_01a',
                 'vw_prop_art_resin_guns_01a', 'vw_prop_art_wall_segment_01a', 'vw_prop_art_wall_segment_02a',
                 'vw_prop_art_wall_segment_02b', 'vw_prop_art_wall_segment_03a', 'vw_prop_art_wings_01a',
                 'vw_prop_art_wings_01b', 'vw_prop_book_stack_01a', 'vw_prop_book_stack_01b',
                 'vw_prop_book_stack_01c', 'vw_prop_book_stack_02a', 'vw_prop_book_stack_02b',
                 'vw_prop_book_stack_02c', 'vw_prop_book_stack_03a', 'vw_prop_book_stack_03b',
                 'vw_prop_book_stack_03c', 'vw_prop_casino_3cardpoker_01', 'vw_prop_casino_3cardpoker_01b',
                 'vw_prop_casino_art_absman_01a', 'vw_prop_casino_art_basketball_01a',
                 'vw_prop_casino_art_basketball_02a', 'vw_prop_casino_art_bird_01a',
                 'vw_prop_casino_art_bottle_01a', 'vw_prop_casino_art_bowling_01a',
                 'vw_prop_casino_art_bowling_01b', 'vw_prop_casino_art_bowling_02a',
                 'vw_prop_casino_art_car_01a', 'vw_prop_casino_art_car_02a', 'vw_prop_casino_art_car_03a',
                 'vw_prop_casino_art_car_04a', 'vw_prop_casino_art_car_05a', 'vw_prop_casino_art_car_06a',
                 'vw_prop_casino_art_car_07a', 'vw_prop_casino_art_car_08a', 'vw_prop_casino_art_car_09a',
                 'vw_prop_casino_art_car_10a', 'vw_prop_casino_art_car_11a', 'vw_prop_casino_art_car_12a',
                 'vw_prop_casino_art_cherries_01a', 'vw_prop_casino_art_concrete_01a',
                 'vw_prop_casino_art_concrete_02a', 'vw_prop_casino_art_console_01a',
                 'vw_prop_casino_art_console_02a', 'vw_prop_casino_art_deer_01a', 'vw_prop_casino_art_dog_01a',
                 'vw_prop_casino_art_egg_01a', 'vw_prop_casino_art_ego_01a', 'vw_prop_casino_art_figurines_01a',
                 'vw_prop_casino_art_figurines_02a', 'vw_prop_casino_art_grenade_01a',
                 'vw_prop_casino_art_grenade_01b', 'vw_prop_casino_art_grenade_01c',
                 'vw_prop_casino_art_grenade_01d', 'vw_prop_casino_art_guitar_01a',
                 'vw_prop_casino_art_gun_01a', 'vw_prop_casino_art_gun_02a', 'vw_prop_casino_art_head_01a',
                 'vw_prop_casino_art_head_01b', 'vw_prop_casino_art_head_01c', 'vw_prop_casino_art_head_01d',
                 'vw_prop_casino_art_horse_01a', 'vw_prop_casino_art_horse_01b', 'vw_prop_casino_art_horse_01c',
                 'vw_prop_casino_art_lampf_01a', 'vw_prop_casino_art_lampm_01a',
                 'vw_prop_casino_art_lollipop_01a', 'vw_prop_casino_art_miniature_05a',
                 'vw_prop_casino_art_miniature_05b', 'vw_prop_casino_art_miniature_05c',
                 'vw_prop_casino_art_miniature_09a', 'vw_prop_casino_art_miniature_09b',
                 'vw_prop_casino_art_miniature_09c', 'vw_prop_casino_art_mod_01a', 'vw_prop_casino_art_mod_02a',
                 'vw_prop_casino_art_mod_03a', 'vw_prop_casino_art_mod_03a_a', 'vw_prop_casino_art_mod_03a_b',
                 'vw_prop_casino_art_mod_03a_c', 'vw_prop_casino_art_mod_03b', 'vw_prop_casino_art_mod_03b_a',
                 'vw_prop_casino_art_mod_03b_b', 'vw_prop_casino_art_mod_03b_c', 'vw_prop_casino_art_mod_04a',
                 'vw_prop_casino_art_mod_04b', 'vw_prop_casino_art_mod_04c', 'vw_prop_casino_art_mod_05a',
                 'vw_prop_casino_art_mod_06a', 'vw_prop_casino_art_panther_01a',
                 'vw_prop_casino_art_panther_01b', 'vw_prop_casino_art_panther_01c',
                 'vw_prop_casino_art_pill_01a', 'vw_prop_casino_art_pill_01b', 'vw_prop_casino_art_pill_01c',
                 'vw_prop_casino_art_plant_01a', 'vw_prop_casino_art_plant_02a', 'vw_prop_casino_art_plant_03a',
                 'vw_prop_casino_art_plant_04a', 'vw_prop_casino_art_plant_05a', 'vw_prop_casino_art_plant_06a',
                 'vw_prop_casino_art_plant_07a', 'vw_prop_casino_art_plant_08a', 'vw_prop_casino_art_plant_09a',
                 'vw_prop_casino_art_plant_10a', 'vw_prop_casino_art_plant_11a', 'vw_prop_casino_art_plant_12a',
                 'vw_prop_casino_art_rocket_01a', 'vw_prop_casino_art_sculpture_01a',
                 'vw_prop_casino_art_sculpture_02a', 'vw_prop_casino_art_sculpture_02b',
                 'vw_prop_casino_art_sh_01a', 'vw_prop_casino_art_skull_01a', 'vw_prop_casino_art_skull_01b',
                 'vw_prop_casino_art_skull_02a', 'vw_prop_casino_art_skull_02b', 'vw_prop_casino_art_skull_03a',
                 'vw_prop_casino_art_skull_03b', 'vw_prop_casino_art_statue_01a',
                 'vw_prop_casino_art_statue_02a', 'vw_prop_casino_art_statue_04a',
                 'vw_prop_casino_art_vase_01a', 'vw_prop_casino_art_vase_02a', 'vw_prop_casino_art_vase_03a',
                 'vw_prop_casino_art_vase_04a', 'vw_prop_casino_art_vase_05a', 'vw_prop_casino_art_vase_06a',
                 'vw_prop_casino_art_vase_07a', 'vw_prop_casino_art_vase_08a', 'vw_prop_casino_art_vase_09a',
                 'vw_prop_casino_art_vase_10a', 'vw_prop_casino_art_vase_11a', 'vw_prop_casino_art_vase_12a',
                 'vw_prop_casino_art_v_01a', 'vw_prop_casino_art_v_01b', 'vw_prop_casino_blckjack_01',
                 'vw_prop_casino_blckjack_01b', 'vw_prop_casino_calc', 'vw_prop_casino_cards_01',
                 'vw_prop_casino_cards_02', 'vw_prop_casino_cards_single', 'vw_prop_casino_chair_01a',
                 'vw_prop_casino_champset', 'vw_prop_casino_chip_tray_01', 'vw_prop_casino_chip_tray_02',
                 'vw_prop_casino_keypad_01', 'vw_prop_casino_keypad_02', 'vw_prop_casino_magazine_01a',
                 'vw_prop_casino_mediaplayer_play', 'vw_prop_casino_mediaplayer_stop',
                 'vw_prop_casino_phone_01a', 'vw_prop_casino_phone_01b', 'vw_prop_casino_phone_01b_handle',
                 'vw_prop_casino_roulette_01', 'vw_prop_casino_roulette_01b', 'vw_prop_casino_schedule_01a',
                 'vw_prop_casino_shopping_bag_01a', 'vw_prop_casino_slot_01a', 'vw_prop_casino_slot_01a_reels',
                 'vw_prop_casino_slot_01b_reels', 'vw_prop_casino_slot_02a', 'vw_prop_casino_slot_02a_reels',
                 'vw_prop_casino_slot_02b_reels', 'vw_prop_casino_slot_03a', 'vw_prop_casino_slot_03a_reels',
                 'vw_prop_casino_slot_03b_reels', 'vw_prop_casino_slot_04a', 'vw_prop_casino_slot_04a_reels',
                 'vw_prop_casino_slot_04b_reels', 'vw_prop_casino_slot_05a', 'vw_prop_casino_slot_05a_reels',
                 'vw_prop_casino_slot_05b_reels', 'vw_prop_casino_slot_06a', 'vw_prop_casino_slot_06a_reels',
                 'vw_prop_casino_slot_06b_reels', 'vw_prop_casino_slot_07a', 'vw_prop_casino_slot_07a_reels',
                 'vw_prop_casino_slot_07b_reels', 'vw_prop_casino_slot_08a', 'vw_prop_casino_slot_08a_reels',
                 'vw_prop_casino_slot_08b_reels', 'vw_prop_casino_slot_betmax', 'vw_prop_casino_slot_betone',
                 'vw_prop_casino_slot_spin', 'vw_prop_casino_stool_02a', 'vw_prop_casino_till',
                 'vw_prop_casino_track_chair_01', 'vw_prop_casino_water_bottle_01a',
                 'vw_prop_casino_wine_glass_01a', 'vw_prop_casino_wine_glass_01b', 'vw_prop_cas_card_club_02',
                 'vw_prop_cas_card_club_03', 'vw_prop_cas_card_club_04', 'vw_prop_cas_card_club_05',
                 'vw_prop_cas_card_club_06', 'vw_prop_cas_card_club_07', 'vw_prop_cas_card_club_08',
                 'vw_prop_cas_card_club_09', 'vw_prop_cas_card_club_10', 'vw_prop_cas_card_club_ace',
                 'vw_prop_cas_card_club_jack', 'vw_prop_cas_card_club_king', 'vw_prop_cas_card_club_queen',
                 'vw_prop_cas_card_dia_02', 'vw_prop_cas_card_dia_03', 'vw_prop_cas_card_dia_04',
                 'vw_prop_cas_card_dia_05', 'vw_prop_cas_card_dia_06', 'vw_prop_cas_card_dia_07',
                 'vw_prop_cas_card_dia_08', 'vw_prop_cas_card_dia_09', 'vw_prop_cas_card_dia_10',
                 'vw_prop_cas_card_dia_ace', 'vw_prop_cas_card_dia_jack', 'vw_prop_cas_card_dia_king',
                 'vw_prop_cas_card_dia_queen', 'vw_prop_cas_card_hrt_02', 'vw_prop_cas_card_hrt_03',
                 'vw_prop_cas_card_hrt_04', 'vw_prop_cas_card_hrt_05', 'vw_prop_cas_card_hrt_06',
                 'vw_prop_cas_card_hrt_07', 'vw_prop_cas_card_hrt_08', 'vw_prop_cas_card_hrt_09',
                 'vw_prop_cas_card_hrt_10', 'vw_prop_cas_card_hrt_ace', 'vw_prop_cas_card_hrt_jack',
                 'vw_prop_cas_card_hrt_king', 'vw_prop_cas_card_hrt_queen', 'vw_prop_cas_card_spd_02',
                 'vw_prop_cas_card_spd_03', 'vw_prop_cas_card_spd_04', 'vw_prop_cas_card_spd_05',
                 'vw_prop_cas_card_spd_06', 'vw_prop_cas_card_spd_07', 'vw_prop_cas_card_spd_08',
                 'vw_prop_cas_card_spd_09', 'vw_prop_cas_card_spd_10', 'vw_prop_cas_card_spd_ace',
                 'vw_prop_cas_card_spd_jack', 'vw_prop_cas_card_spd_king', 'vw_prop_cas_card_spd_queen',
                 'vw_prop_chip_100dollar_st', 'vw_prop_chip_100dollar_x1', 'vw_prop_chip_10dollar_st',
                 'vw_prop_chip_10dollar_x1', 'vw_prop_chip_10kdollar_st', 'vw_prop_chip_10kdollar_x1',
                 'vw_prop_chip_1kdollar_st', 'vw_prop_chip_1kdollar_x1', 'vw_prop_chip_500dollar_st',
                 'vw_prop_chip_500dollar_x1', 'vw_prop_chip_50dollar_st', 'vw_prop_chip_50dollar_x1',
                 'vw_prop_chip_5kdollar_st', 'vw_prop_chip_5kdollar_x1', 'vw_prop_door_country_club_01a',
                 'vw_prop_flowers_potted_01a', 'vw_prop_flowers_potted_02a', 'vw_prop_flowers_potted_03a',
                 'vw_prop_flowers_vase_01a', 'vw_prop_flowers_vase_02a', 'vw_prop_flowers_vase_03a',
                 'vw_prop_garage_control_panel_01a', 'vw_prop_miniature_yacht_01a',
                 'vw_prop_miniature_yacht_01b', 'vw_prop_miniature_yacht_01c', 'vw_prop_notebook_01a',
                 'vw_prop_plaque_01a', 'vw_prop_plaque_02a', 'vw_prop_plaque_02b', 'vw_prop_plaq_10kdollar_st',
                 'vw_prop_plaq_10kdollar_x1', 'vw_prop_plaq_1kdollar_x1', 'vw_prop_plaq_5kdollar_st',
                 'vw_prop_plaq_5kdollar_x1', 'vw_prop_roulette_ball', 'vw_prop_roulette_marker',
                 'vw_prop_roulette_rake', 'vw_prop_toy_sculpture_01a', 'vw_prop_toy_sculpture_02a',
                 'vw_prop_vw_3card_01a', 'vw_prop_vw_aircon_m_01', 'vw_prop_vw_arcade_01a',
                 'vw_prop_vw_arcade_01_screen', 'vw_prop_vw_arcade_02a', 'vw_prop_vw_arcade_02b',
                 'vw_prop_vw_arcade_02b_screen', 'vw_prop_vw_arcade_02c', 'vw_prop_vw_arcade_02c_screen',
                 'vw_prop_vw_arcade_02d', 'vw_prop_vw_arcade_02d_screen', 'vw_prop_vw_arcade_02_screen',
                 'vw_prop_vw_arcade_03a', 'vw_prop_vw_arcade_03b', 'vw_prop_vw_arcade_03c',
                 'vw_prop_vw_arcade_03d', 'vw_prop_vw_arcade_03_screen', 'vw_prop_vw_arcade_04b_screen',
                 'vw_prop_vw_arcade_04c_screen', 'vw_prop_vw_arcade_04d_screen', 'vw_prop_vw_arcade_04_screen',
                 'vw_prop_vw_backpack_01a', 'vw_prop_vw_barrier_rope_01a', 'vw_prop_vw_barrier_rope_01b',
                 'vw_prop_vw_barrier_rope_01c', 'vw_prop_vw_barrier_rope_02a', 'vw_prop_vw_barrier_rope_03a',
                 'vw_prop_vw_barrier_rope_03b', 'vw_prop_vw_bblock_huge_01', 'vw_prop_vw_bblock_huge_02',
                 'vw_prop_vw_bblock_huge_03', 'vw_prop_vw_bblock_huge_04', 'vw_prop_vw_bblock_huge_05',
                 'vw_prop_vw_board_01a', 'vw_prop_vw_box_empty_01a', 'vw_prop_vw_card_case_01a',
                 'vw_prop_vw_casino_bin_01a', 'vw_prop_vw_casino_cards_01', 'vw_prop_vw_casino_door_01a',
                 'vw_prop_vw_casino_door_01b', 'vw_prop_vw_casino_door_01c', 'vw_prop_vw_casino_door_01d',
                 'vw_prop_vw_casino_door_02a', 'vw_prop_vw_casino_door_r_02a', 'vw_prop_vw_casino_podium_01a',
                 'vw_prop_vw_champ_closed', 'vw_prop_vw_champ_cool', 'vw_prop_vw_champ_open',
                 'vw_prop_vw_chips_bag_01a', 'vw_prop_vw_chips_pile_01a', 'vw_prop_vw_chips_pile_02a',
                 'vw_prop_vw_chips_pile_03a', 'vw_prop_vw_cinema_tv_01', 'vw_prop_vw_club_char_02a',
                 'vw_prop_vw_club_char_03a', 'vw_prop_vw_club_char_04a', 'vw_prop_vw_club_char_05a',
                 'vw_prop_vw_club_char_06a', 'vw_prop_vw_club_char_07a', 'vw_prop_vw_club_char_08a',
                 'vw_prop_vw_club_char_09a', 'vw_prop_vw_club_char_10a', 'vw_prop_vw_club_char_a_a',
                 'vw_prop_vw_club_char_j_a', 'vw_prop_vw_club_char_k_a', 'vw_prop_vw_club_char_q_a',
                 'vw_prop_vw_coin_01a', 'vw_prop_vw_colle_alien', 'vw_prop_vw_colle_beast',
                 'vw_prop_vw_colle_imporage', 'vw_prop_vw_colle_pogo', 'vw_prop_vw_colle_prbubble',
                 'vw_prop_vw_colle_rsrcomm', 'vw_prop_vw_colle_rsrgeneric', 'vw_prop_vw_colle_sasquatch',
                 'vw_prop_vw_crate_01a', 'vw_prop_vw_crate_02a', 'vw_prop_vw_dia_char_02a',
                 'vw_prop_vw_dia_char_03a', 'vw_prop_vw_dia_char_04a', 'vw_prop_vw_dia_char_05a',
                 'vw_prop_vw_dia_char_06a', 'vw_prop_vw_dia_char_07a', 'vw_prop_vw_dia_char_08a',
                 'vw_prop_vw_dia_char_09a', 'vw_prop_vw_dia_char_10a', 'vw_prop_vw_dia_char_a_a',
                 'vw_prop_vw_dia_char_j_a', 'vw_prop_vw_dia_char_k_a', 'vw_prop_vw_dia_char_q_a',
                 'vw_prop_vw_door_bath_01a', 'vw_prop_vw_door_ddl_01a', 'vw_prop_vw_door_dd_01a',
                 'vw_prop_vw_door_lounge_01a', 'vw_prop_vw_door_sd_01a', 'vw_prop_vw_door_slide_01a',
                 'vw_prop_vw_elecbox_01a', 'vw_prop_vw_ex_pe_01a', 'vw_prop_vw_garagedoor_01a',
                 'vw_prop_vw_garage_coll_01a', 'vw_prop_vw_headset_01a', 'vw_prop_vw_hrt_char_02a',
                 'vw_prop_vw_hrt_char_03a', 'vw_prop_vw_hrt_char_04a', 'vw_prop_vw_hrt_char_05a',
                 'vw_prop_vw_hrt_char_06a', 'vw_prop_vw_hrt_char_07a', 'vw_prop_vw_hrt_char_08a',
                 'vw_prop_vw_hrt_char_09a', 'vw_prop_vw_hrt_char_10a', 'vw_prop_vw_hrt_char_a_a',
                 'vw_prop_vw_hrt_char_j_a', 'vw_prop_vw_hrt_char_k_a', 'vw_prop_vw_hrt_char_q_a',
                 'vw_prop_vw_ice_bucket_01a', 'vw_prop_vw_ice_bucket_02a', 'vw_prop_vw_jackpot_off',
                 'vw_prop_vw_jackpot_on', 'vw_prop_vw_jo_char_01a', 'vw_prop_vw_jo_char_02a',
                 'vw_prop_vw_key_cabinet_01a', 'vw_prop_vw_key_card_01a', 'vw_prop_vw_lamp_01',
                 'vw_prop_vw_lrggate_05a', 'vw_prop_vw_luckylight_off', 'vw_prop_vw_luckylight_on',
                 'vw_prop_vw_luckywheel_01a', 'vw_prop_vw_lux_card_01a', 'vw_prop_vw_marker_01a',
                 'vw_prop_vw_marker_02a', 'vw_prop_vw_monitor_01', 'vw_prop_vw_offchair_01',
                 'vw_prop_vw_offchair_02', 'vw_prop_vw_offchair_03', 'vw_prop_vw_panel_off_door_01',
                 'vw_prop_vw_panel_off_frame_01', 'vw_prop_vw_ped_business_01a', 'vw_prop_vw_ped_epsilon_01a',
                 'vw_prop_vw_ped_hillbilly_01a', 'vw_prop_vw_ped_hooker_01a', 'vw_prop_vw_planter_01',
                 'vw_prop_vw_planter_02', 'vw_prop_vw_plant_int_03a', 'vw_prop_vw_player_01a',
                 'vw_prop_vw_pogo_gold_01a', 'vw_prop_vw_radiomast_01a', 'vw_prop_vw_roof_door_01a',
                 'vw_prop_vw_roof_door_02a', 'vw_prop_vw_safedoor_office2a_l', 'vw_prop_vw_safedoor_office2a_r',
                 'vw_prop_vw_slot_wheel_04a', 'vw_prop_vw_slot_wheel_04b', 'vw_prop_vw_slot_wheel_08a',
                 'vw_prop_vw_slot_wheel_08b', 'vw_prop_vw_spd_char_02a', 'vw_prop_vw_spd_char_03a',
                 'vw_prop_vw_spd_char_04a', 'vw_prop_vw_spd_char_05a', 'vw_prop_vw_spd_char_06a',
                 'vw_prop_vw_spd_char_07a', 'vw_prop_vw_spd_char_08a', 'vw_prop_vw_spd_char_09a',
                 'vw_prop_vw_spd_char_10a', 'vw_prop_vw_spd_char_a_a', 'vw_prop_vw_spd_char_j_a',
                 'vw_prop_vw_spd_char_k_a', 'vw_prop_vw_spd_char_q_a', 'vw_prop_vw_table_casino_short_01',
                 'vw_prop_vw_table_casino_short_02', 'vw_prop_vw_table_casino_tall_01',
                 'vw_prop_vw_trailer_monitor_01', 'vw_prop_vw_tray_01a', 'vw_prop_vw_trolly_01a',
                 'vw_prop_vw_tv_rt_01a', 'vw_prop_vw_valet_01a', 'vw_prop_vw_v_blueprt_01a',
                 'vw_prop_vw_v_brochure_01a', 'vw_prop_vw_wallart_01a', 'vw_prop_vw_wallart_02a',
                 'vw_prop_vw_wallart_03a', 'vw_prop_vw_wallart_04a', 'vw_prop_vw_wallart_05a',
                 'vw_prop_vw_wallart_06a', 'vw_prop_vw_wallart_07a', 'vw_prop_vw_wallart_08a',
                 'vw_prop_vw_wallart_09a', 'vw_prop_vw_wallart_100a', 'vw_prop_vw_wallart_101a',
                 'vw_prop_vw_wallart_102a', 'vw_prop_vw_wallart_103a', 'vw_prop_vw_wallart_104a',
                 'vw_prop_vw_wallart_105a', 'vw_prop_vw_wallart_106a', 'vw_prop_vw_wallart_107a',
                 'vw_prop_vw_wallart_108a', 'vw_prop_vw_wallart_109a', 'vw_prop_vw_wallart_10a',
                 'vw_prop_vw_wallart_110a', 'vw_prop_vw_wallart_111a', 'vw_prop_vw_wallart_112a',
                 'vw_prop_vw_wallart_113a', 'vw_prop_vw_wallart_114a', 'vw_prop_vw_wallart_115a',
                 'vw_prop_vw_wallart_116a', 'vw_prop_vw_wallart_117a', 'vw_prop_vw_wallart_118a',
                 'vw_prop_vw_wallart_11a', 'vw_prop_vw_wallart_123a', 'vw_prop_vw_wallart_124a',
                 'vw_prop_vw_wallart_125a', 'vw_prop_vw_wallart_126a', 'vw_prop_vw_wallart_127a',
                 'vw_prop_vw_wallart_128a', 'vw_prop_vw_wallart_129a', 'vw_prop_vw_wallart_12a',
                 'vw_prop_vw_wallart_130a', 'vw_prop_vw_wallart_131a', 'vw_prop_vw_wallart_132a',
                 'vw_prop_vw_wallart_133a', 'vw_prop_vw_wallart_134a', 'vw_prop_vw_wallart_135a',
                 'vw_prop_vw_wallart_136a', 'vw_prop_vw_wallart_137a', 'vw_prop_vw_wallart_138a',
                 'vw_prop_vw_wallart_139a', 'vw_prop_vw_wallart_140a', 'vw_prop_vw_wallart_141a',
                 'vw_prop_vw_wallart_142a', 'vw_prop_vw_wallart_143a', 'vw_prop_vw_wallart_144a',
                 'vw_prop_vw_wallart_145a', 'vw_prop_vw_wallart_146a', 'vw_prop_vw_wallart_147a',
                 'vw_prop_vw_wallart_14a', 'vw_prop_vw_wallart_150a', 'vw_prop_vw_wallart_151a',
                 'vw_prop_vw_wallart_151b', 'vw_prop_vw_wallart_151c', 'vw_prop_vw_wallart_151d',
                 'vw_prop_vw_wallart_151e', 'vw_prop_vw_wallart_151f', 'vw_prop_vw_wallart_152a',
                 'vw_prop_vw_wallart_153a', 'vw_prop_vw_wallart_154a', 'vw_prop_vw_wallart_155a',
                 'vw_prop_vw_wallart_156a', 'vw_prop_vw_wallart_157a', 'vw_prop_vw_wallart_158a',
                 'vw_prop_vw_wallart_159a', 'vw_prop_vw_wallart_15a', 'vw_prop_vw_wallart_160a',
                 'vw_prop_vw_wallart_161a', 'vw_prop_vw_wallart_162a', 'vw_prop_vw_wallart_163a',
                 'vw_prop_vw_wallart_164a', 'vw_prop_vw_wallart_165a', 'vw_prop_vw_wallart_166a',
                 'vw_prop_vw_wallart_167a', 'vw_prop_vw_wallart_168a', 'vw_prop_vw_wallart_169a',
                 'vw_prop_vw_wallart_16a', 'vw_prop_vw_wallart_170a', 'vw_prop_vw_wallart_171a',
                 'vw_prop_vw_wallart_172a', 'vw_prop_vw_wallart_173a', 'vw_prop_vw_wallart_174a',
                 'vw_prop_vw_wallart_17a', 'vw_prop_vw_wallart_18a', 'vw_prop_vw_wallart_19a',
                 'vw_prop_vw_wallart_20a', 'vw_prop_vw_wallart_21a', 'vw_prop_vw_wallart_22a',
                 'vw_prop_vw_wallart_23a', 'vw_prop_vw_wallart_24a', 'vw_prop_vw_wallart_25a',
                 'vw_prop_vw_wallart_26a', 'vw_prop_vw_wallart_28a', 'vw_prop_vw_wallart_29a',
                 'vw_prop_vw_wallart_30a', 'vw_prop_vw_wallart_31a', 'vw_prop_vw_wallart_32a',
                 'vw_prop_vw_wallart_33a', 'vw_prop_vw_wallart_34a', 'vw_prop_vw_wallart_35a',
                 'vw_prop_vw_wallart_36a', 'vw_prop_vw_wallart_37a', 'vw_prop_vw_wallart_38a',
                 'vw_prop_vw_wallart_39a', 'vw_prop_vw_wallart_40a', 'vw_prop_vw_wallart_41a',
                 'vw_prop_vw_wallart_42a', 'vw_prop_vw_wallart_43a', 'vw_prop_vw_wallart_44a',
                 'vw_prop_vw_wallart_46a', 'vw_prop_vw_wallart_47a', 'vw_prop_vw_wallart_48a',
                 'vw_prop_vw_wallart_49a', 'vw_prop_vw_wallart_50a', 'vw_prop_vw_wallart_51a',
                 'vw_prop_vw_wallart_52a', 'vw_prop_vw_wallart_53a', 'vw_prop_vw_wallart_54a_01a',
                 'vw_prop_vw_wallart_55a', 'vw_prop_vw_wallart_56a', 'vw_prop_vw_wallart_57a',
                 'vw_prop_vw_wallart_58a', 'vw_prop_vw_wallart_59a', 'vw_prop_vw_wallart_60a',
                 'vw_prop_vw_wallart_61a', 'vw_prop_vw_wallart_62a', 'vw_prop_vw_wallart_63a',
                 'vw_prop_vw_wallart_64a', 'vw_prop_vw_wallart_65a', 'vw_prop_vw_wallart_66a',
                 'vw_prop_vw_wallart_67a', 'vw_prop_vw_wallart_68a', 'vw_prop_vw_wallart_69a',
                 'vw_prop_vw_wallart_70a', 'vw_prop_vw_wallart_71a', 'vw_prop_vw_wallart_72a',
                 'vw_prop_vw_wallart_73a', 'vw_prop_vw_wallart_74a', 'vw_prop_vw_wallart_75a',
                 'vw_prop_vw_wallart_76a', 'vw_prop_vw_wallart_77a', 'vw_prop_vw_wallart_78a',
                 'vw_prop_vw_wallart_79a', 'vw_prop_vw_wallart_80a', 'vw_prop_vw_wallart_81a',
                 'vw_prop_vw_wallart_82a', 'vw_prop_vw_wallart_83a', 'vw_prop_vw_wallart_84a',
                 'vw_prop_vw_wallart_85a', 'vw_prop_vw_wallart_86a', 'vw_prop_vw_wallart_87a',
                 'vw_prop_vw_wallart_88a', 'vw_prop_vw_wallart_89a', 'vw_prop_vw_wallart_90a',
                 'vw_prop_vw_wallart_91a', 'vw_prop_vw_wallart_92a', 'vw_prop_vw_wallart_93a',
                 'vw_prop_vw_wallart_94a', 'vw_prop_vw_wallart_95a', 'vw_prop_vw_wallart_96a',
                 'vw_prop_vw_wallart_97a', 'vw_prop_vw_wallart_98a', 'vw_prop_vw_wallart_99a',
                 'vw_prop_vw_watch_case_01b', 'vw_prop_vw_whousedoor_01a', 'vw_p_para_bag_vine_s',
                 'vw_p_vw_cs_bandana_s',
            },
            ['rcore_pool'] = {
                 'prop_pool_cue', 'prop_poolball_1', 'prop_poolball_10', 'prop_poolball_11', 'prop_poolball_12',
                 'prop_poolball_13', 'prop_poolball_14', 'prop_poolball_15', 'prop_poolball_2',
                 'prop_poolball_3', 'prop_poolball_4', 'prop_poolball_5', 'prop_poolball_6', 'prop_poolball_7',
                 'prop_poolball_8', 'prop_poolball_9', 'prop_poolball_cue',
            },
            ['rcore_spray'] = {
                 'p_loose_rag_01_s', 'ng_proc_spraycan01b',
            },
            ['rcore_tennis'] = {
                 'prop_tennis_rack_01', 'prop_tennis_rack_01b', 'prop_tennis_ball', 'prop_tennis_net_01',
            },
            ['rpemotes'] = {
                 'ba_prop_battle_hobby_horse', 'ba_prop_battle_hobby_horse', 'ba_prop_battle_hobby_horse',
                 'ng_proc_cigarette01a', 'p_amb_brolly_01', 'hei_prop_heist_box', 'bzzz_prop_cake_birthday_001',
                 'bzzz_prop_cake_baby_001', 'bzzz_prop_cake_casino001', 'bzzz_prop_cake_love_001', 'pata_cake',
                 'pata_cake2', 'pata_cake3', 'prop_single_rose', 'heart_balloon', 'prop_ld_suitcase_01',
                 'prop_security_case_01', 'prop_boombox_01', 'prop_cs_sol_glasses', 'prop_tool_box_04',
                 'imp_prop_tool_box_01a', 'xm3_prop_xm3_tool_box_01a', 'xm3_prop_xm3_tool_box_02a',
                 'prop_cs_street_binbag_01', 'v_ret_ml_beerdus', 'v_ret_ml_beeram', 'v_ret_ml_beerpride',
                 'v_ret_ml_beerbar', 'p_amb_coffeecup_01', 'pata_christmasfood7', 'prop_energy_drink',
                 'sf_prop_sf_can_01a', 'sf_p_sf_grass_gls_s_01a', 'vw_prop_casino_water_bottle_01a',
                 'natty_lollipop_spin01', 'natty_lollipop_spin02', 'natty_lollipop_spin03',
                 'natty_lollipop_spin04', 'natty_lollipop_spin05', 'sf_prop_sf_guitar_case_01a',
                 'prop_acc_guitar_01', 'prop_el_guitar_01', 'prop_el_guitar_02', 'prop_el_guitar_03',
                 'vw_prop_casino_art_guitar_01a', 'sf_prop_sf_el_guitar_02a', 'prop_acc_guitar_01',
                 'prop_tourist_map_01', 'prop_ing_camera_01', 'prop_ld_case_01', 'prop_ld_case_01',
                 'prop_gun_case_01', 'prop_cs_tablet', 'prop_cs_tablet', 'sf_prop_sf_tablet_01a',
                 'sf_prop_sf_tablet_01a', 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz',
                 'prop_cs_hand_radio', 'prop_cs_hand_radio', 'prop_cs_hand_radio', 'prop_cs_hand_radio',
                 'prop_sponge_01', 'prop_sponge_01', 'prop_cs_protest_sign_01', 'pride_sign_01',
                 'prop_binoc_01', 'prop_binoc_01', 'prop_tennis_bag_01', 'prop_curl_bar_01', 'prop_curl_bar_01',
                 'w_am_jerrycan', 'w_am_jerrycan', 'w_am_jerrycan', 'prop_sign_road_01a', 'prop_sign_road_02a',
                 'prop_sign_road_03d', 'prop_sign_road_04a', 'prop_sign_road_04w', 'prop_sign_road_05a',
                 'prop_sign_road_05t', 'prop_sign_freewayentrance', 'prop_snow_sign_road_01a',
                 'prop_roadcone02b', 'prop_food_bs_tray_03', 'prop_food_bs_tray_02', 'prop_food_cb_tray_02',
                 'prop_food_tray_02', 'prop_food_tray_03', 'prop_food_bs_tray_02', 'prop_food_cb_tray_02',
                 'prop_food_tray_02', 'prop_food_tray_02', 'prop_food_bs_tray_02', 'prop_food_bs_tray_02',
                 'prop_food_bs_tray_03', 'prop_food_cb_tray_02', 'prop_food_tray_02', 'prop_food_tray_02',
                 'prop_pizza_box_02', 'prop_food_bs_bag_01', 'prop_food_cb_bag_01', 'prop_food_bag1',
                 'prop_cs_spray_can', 'prop_cs_spray_can', 'prop_cs_spray_can', 'prop_cs_spray_can',
                 'prop_cs_spray_can', 'prop_cs_spray_can', 'h4_prop_h4_caviar_tin_01a', 'prop_cs_plate_01',
                 'prop_v_cam_01', 'p_ing_microphonel_01', 'prop_v_bmike_01', 'sf_prop_sf_mic_01a',
                 'sf_prop_sf_mic_01a', 'sf_prop_sf_mic_01a', 'sf_prop_sf_mic_01a', 'sf_prop_sf_mic_01a',
                 'v_ilev_fos_mic', 'v_ilev_fos_mic', 'sf_prop_sf_mic_01a', 'sf_prop_sf_mic_01a',
                 'sf_prop_sf_mic_01a', 'prop_leaf_blower_01', 'prop_fish_slice_01', 'prop_veg_crop_03_pump',
                 'prop_veg_crop_03_pump', 'reh_prop_reh_lantern_pk_01a', 'reh_prop_reh_lantern_pk_01b',
                 'reh_prop_reh_lantern_pk_01c', 'prop_cs_mop_s', 'prop_cs_mop_s', 'prop_tool_rake',
                 'prop_tool_rake', 'prop_tool_rake', 'prop_tool_rake', 'prop_tool_broom', 'prop_tool_broom',
                 'prop_tool_broom', 'prop_tool_broom', 'vw_prop_vw_tray_01a', 'prop_toilet_roll_01',
                 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz',
                 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz',
                 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz',
                 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz',
                 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz',
                 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz',
                 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz',
                 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz',
                 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz',
                 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz',
                 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz',
                 'prop_phone_taymckenzienz', 'v_res_tre_remote', 'p_armchair_01_s',
                 'ba_prop_battle_club_chair_03', 'ba_prop_battle_club_chair_03', 'ba_prop_battle_club_chair_03',
                 'ba_prop_battle_club_chair_03', 'prop_tool_shovel', 'prop_bongos_01',
                 'xm_prop_x17_bag_med_01a', 'bkr_prop_duffel_bag_01a', 'vw_prop_casino_shopping_bag_01a',
                 'prop_shopping_bags02', 'prop_cs_shopping_bag', 'prop_franklin_dl', 'prop_fib_badge',
                 'prop_michael_sec_id', 'prop_trev_sec_id', 'p_ld_id_card_002', 'prop_cs_r_business_card',
                 'prop_michael_sec_id', 'prop_cop_badge', 'bkr_prop_fakeid_singledriverl',
                 'bkr_prop_fakeid_openpassport', 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz',
                 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz', 'prop_phone_taymckenzienz',
                 'prop_phone_taymckenzienz', 'prop_wheel_tyre', 'prop_golf_wood_01', 'v_ret_gc_cashreg',
                 'prop_weed_block_01', 'bkr_prop_weed_bigbag_01a', 'bkr_prop_weed_01_small_01c',
                 'bkr_prop_weed_01_small_01b', 'bkr_prop_weed_lrg_01b', 'bkr_prop_weed_bucket_open_01a',
                 'prop_skid_chair_02', 'prop_skid_chair_02', 'prop_skid_chair_02', 'prop_single_rose',
                 'prop_single_rose', 'v_ret_ml_beerben1', 'v_ret_ml_beerbla1', 'v_ret_ml_beerjak1',
                 'v_ret_ml_beerlog1', 'v_ret_ml_beerpis1', 'prop_beer_box_01', 'prop_bin_08open',
                 'prop_cs_bin_01', 'prop_cs_bin_03', 'prop_bin_08a', 'prop_bin_07d', 'prop_parking_wand_01',
                 'prop_parking_wand_01', 'prop_phone_taymckenzienz', 'prop_ld_flow_bottle',
                 'prop_surf_board_01', 'xs_prop_arena_screen_tv_01', 'prop_beach_ring_01',
                 'bkr_prop_biker_case_shut', 'prop_cash_case_01', 'prop_cash_case_02',
                 'ch_prop_ch_security_case_01a', 'prop_suitcase_01c', 'prop_suitcase_03', 'prop_megaphone_01',
                 'prop_megaphone_01', 'prop_megaphone_01', 'bzzz_event_easter_basket_b',
                 'bzzz_event_easter_bunny_a', 'prop_bskball_01', 'prop_bskball_01', 'prop_bskball_01',
                 'prop_bskball_01', 'bzzz_prop_torch_fire001', 'bzzz_prop_torch_fire001', 'prop_beer_am',
                 'apple_1', 'xm3_prop_xm3_pineapple_01a', 'xm3_prop_xm3_present_01a', 'xm3_prop_xm3_papers_01a',
                 'taymckenzienz_skateboard02', 'prop_cs_sol_glasses', 'taymckenzienz_skateboard01',
                 'taymckenzienz_skateboard01', 'prop_cs_sol_glasses', 'taymckenzienz_skateboard02',
                 'taymckenzienz_skateboard02', 'w_pi_revolver_b', 'prop_riot_shield', 'prop_ballistic_shield',
                 'prop_fib_coffee',
            },
        },
        WhiteListedPeds = {
            ['lb-phone'] = {
                 'S_M_Y_XMech_01',
            },
            ['qs-smartphone'] = {
                 'mp_m_freemode_01', 'mp_f_freemode_01',
            },
        },
        WhiteListedParticles = {
            ['rcore_spray'] = {
                 'scr_recartheft', 'scr_wheel_burnout',
            },
        },
    }

    -- Rebuilt only when the authenticated policy table is replaced or the started-resource set
    -- changes, which are the only two things that can alter what belongs in these sets. The
    -- previous shape hashed every entry on every lookup: with 212 blacklisted objects and 146
    -- blacklisted vehicles that is hundreds of native calls per entity creation. Keyed on the
    -- policy table's identity rather than a revision number because applyPolicySnapshot replaces
    -- the table on every accepted commit, including the ones that do not advance a revision.
    local policyHashSetCache = { policy = nil, resourceGeneration = nil, sets = {} }
    local function policyHashSet(name)
        local policy = WailsSessionSecurityPrivate.legacyDetectionPolicy
        local resourceGeneration = WailsSessionSecurityPrivate.startedResourceGeneration
        if policyHashSetCache.policy ~= policy
            or policyHashSetCache.resourceGeneration ~= resourceGeneration
        then
            policyHashSetCache = { policy = policy, resourceGeneration = resourceGeneration, sets = {} }
        end
        local cached = policyHashSetCache.sets[name]
        if cached then return cached end
        local set = {}
        -- A numeric entry is a raw model hash, not a name to hash. WaveShield's
        -- transformTableValuesInHashKeys makes the same distinction and its Panel tells owners to
        -- paste hashes, so without this every hash an owner enters silently matches nothing: it
        -- would be hashed a second time as the literal string. Server-side collection can only
        -- produce hashes in the first place, since a model name cannot be recovered from one.
        local function add(entry)
            local hash
            if type(entry) == 'number' then
                hash = entry
            elseif type(entry) == 'string' and #entry > 0 then
                local numeric = tonumber(entry)
                if numeric and numeric == math.floor(numeric)
                    and numeric >= -2147483648 and numeric <= 4294967295
                then
                    hash = numeric
                else
                    local hashOk, hashed = pcall(GetHashKey, entry)
                    if not hashOk or type(hashed) ~= 'number' then return end
                    hash = hashed
                end
            else
                return
            end
            if hash ~= math.floor(hash) then return end
            if hash < 0 then hash = hash + 4294967296 end
            if hash < 0 or hash > 4294967295 then return end
            -- First writer wins so an owner's own entry keeps its name in the ban reason even when
            -- a seeded set carries the same model.
            if set[hash] == nil then set[hash] = entry end
        end
        local values = policy[name]
        if type(values) == 'table' then
            for index = 1, #values do add(values[index]) end
        end
        local seeded = RESOURCE_MODEL_ALLOWLIST_SEED[name]
        if seeded then
            for resource, models in pairs(seeded) do
                local started = resource == 'default'
                if not started then
                    local stateOk, state = pcall(GetResourceState, resource)
                    started = stateOk and state == 'started'
                end
                if started then
                    for index = 1, #models do add(models[index]) end
                end
            end
        end
        policyHashSetCache.sets[name] = set
        return set
    end

    local function policyHashContains(name, candidate)
        if type(candidate) ~= 'number' then return false, nil end
        local normalized = candidate
        if normalized < 0 then normalized = normalized + 4294967296 end
        local matched = policyHashSet(name)[normalized]
        if matched == nil then return false, nil end
        return true, matched
    end

    local function ban(src, detectionType, reason)
        src = validPlayer(src)
        if not src or bypassed(src, detectionType) or not enabled(detectionType) then return false end
        reportAndBanPlayer(src, detectionType, reason, false)
        return true
    end

    local function exceedsRate(src, category, limit, windowMs)
        src = validPlayer(src)
        if not src then return false, 0 end
        local now = GetGameTimer()
        local playerRates = rateWindows[src]
        if not playerRates then
            playerRates = {}
            rateWindows[src] = playerRates
        end
        local state = playerRates[category]
        if not state or now < state.startedAt or now - state.startedAt >= windowMs then
            state = { startedAt = now, count = 0 }
            playerRates[category] = state
        end
        state.count = state.count + 1
        return state.count >= limit, state.count
    end

    -- Long-window aggregate guard for distributed low-and-slow abuse. It never bans by itself;
    -- generous limits only cancel the excess operation and write one bounded player devlog. The
    -- category-specific detections below still own all enforcement decisions and their switches.
    local function aggregateRateExceeded(src, family, familyLimit, includeGlobalTotal)
        src = validPlayer(src)
        if not src then return false, 0 end
        local now = GetGameTimer()
        local state = aggregateRateWindows[src]
        if not state or now < state.startedAt or now - state.startedAt >= 60000 then
            state = { startedAt = now, total = 0, families = {}, logged = {} }
            aggregateRateWindows[src] = state
        end
        if includeGlobalTotal ~= false then state.total = state.total + 1 end
        state.families[family] = (state.families[family] or 0) + 1
        local exceeded = (includeGlobalTotal ~= false and state.total > 360)
            or state.families[family] > familyLimit
        if exceeded and state.logged[family] ~= true then
            state.logged[family] = true
            logPlayerDev(src, ('cancelled aggregate low-rate %s spam family=%d total=%d/60s'):format(
                family,
                state.families[family],
                state.total
            ))
        end
        return exceeded, state.families[family]
    end

    local function clearPlayerState(src)
        rateWindows[src] = nil
        aggregateRateWindows[src] = nil
        entityCounts[src] = nil
        invincibleShots[src] = nil
        spoofedBulletStrikes[src] = nil
        projectileOwnerStrikes[src] = nil
        weaponBlacklistStrikes[src] = nil
        spoofedBulletChallengeSequences[src] = nil
        weaponHistory[src] = nil
        trustedMovement[src] = nil
        serverMovementStrikes[src] = nil
        pedIdentityStrikes[src] = nil
        WailsSessionSecurityPrivate.admittedAt[src] = nil
        soundDedup[src] = nil
        bypassScopeCache[src] = nil
        WailsSessionSecurityPrivate.clientMovementWitnesses[src] = nil
        WailsSessionSecurityPrivate.clientAppearanceWitnesses[src] = nil
        WailsSessionSecurityPrivate.clientHealthRefillWitnesses[src] = nil
        WailsSessionSecurityPrivate.pedIdentitySamples[src] = nil
    end

    local function strikeState(storage, src, key, threshold, windowMs)
        local now = GetGameTimer()
        local playerState = storage[src]
        if not playerState then
            playerState = {}
            storage[src] = playerState
        end
        local state = playerState[key]
        if not state or now < state.startedAt or now - state.startedAt > windowMs then
            state = { startedAt = now, count = 0 }
            playerState[key] = state
        end
        state.count = state.count + 1
        if state.count < threshold then return false, state.count end
        playerState[key] = nil
        return true, state.count
    end

    local function captureDropSnapshot(src)
        src = validPlayer(src)
        if not src then return end
        local playerLicense = GetPlayerIdentifierByType(src, 'license')
        if type(playerLicense) ~= 'string' or #playerLicense < 1 then return end
        dropSnapshots[src] = {
            playerLicense = playerLicense,
            playerName = GetPlayerName(src),
            identifiers = Wails.GetPlayerSecurityIdentifiers(src, true),
            connectionEpoch = WailsSessionSecurityPrivate.ensureConnectionEpoch(src),
            suspiciousDropBypass = bypassed(src, 'SuspiciousDropReason'),
        }
    end

    for _, playerId in ipairs(GetPlayers()) do captureDropSnapshot(tonumber(playerId)) end
    AddEventHandler('playerJoining', function() captureDropSnapshot(source) end)

    -- A 250ms server-only weapon history absorbs normal OneSync replication skew between a shot
    -- payload and GetSelectedPedWeapon. Movement judgment remains at one second and uses only the
    -- trusted state reader above; client telemetry never enters these decisions. The one thing this
    -- loop does with it is the held-weapon comparison, where only a contradiction of the client's
    -- claim by the server's own reads can count.
    CreateThread(function()
        local lastMovementAt = 0
        local nextMovementDelayMs = math.random(850, 1150)
        while true do
            Wait(250)
            local revision = WailsSessionSecurityPrivate.detectionConfigRevision
            if observedConfigRevision ~= revision then
                rateWindows = {}
                entityCounts = {}
                invincibleShots = {}
                spoofedBulletStrikes = {}
                projectileOwnerStrikes = {}
                weaponBlacklistStrikes = {}
                burnPlayerStrikes = {}
                spoofedBulletChallengeSequences = {}
                weaponHistory = {}
                trustedMovement = {}
                serverMovementStrikes = {}
                pedIdentityStrikes = {}
                soundDedup = {}
                bypassScopeCache = {}
                observedConfigRevision = revision
            end
            local now = GetGameTimer()
                local sampleMovement = now < lastMovementAt or now - lastMovementAt >= nextMovementDelayMs
                if sampleMovement then
                    lastMovementAt = now
                    nextMovementDelayMs = math.random(850, 1150)
                end
                for _, playerId in ipairs(GetPlayers()) do
                    local src = tonumber(playerId)
                    if src and dropSnapshots[src] then
                        dropSnapshots[src].suspiciousDropBypass =
                            bypassed(src, 'SuspiciousDropReason', now)
                    end
                    local ped = src and GetPlayerPed(src) or 0
                    if src and ped and ped ~= 0 and DoesEntityExist(ped) then
                        local heldWeaponActive = activeFor(src, 'AntiWeaponSpawner', now)
                        if heldWeaponActive or activeFor(src, 'AntiSpoofedBullets', now) then
                            local selected = GetSelectedPedWeapon(ped)
                            local history = weaponHistory[src]
                            if not history or history.current ~= selected then
                                weaponHistory[src] = {
                                    current = selected,
                                    previous = history and history.current or selected,
                                    changedAt = now,
                                    connectionEpoch = WailsSessionSecurityPrivate.connectionEpochs[src],
                                }
                            end
                            -- Client claim against what OneSync replicates; see the held weapon claim
                            -- block. The observer only reports a persistent contradiction. The verdict
                            -- is taken from the server's own vehicle and health reads, never from
                            -- the client's.
                            local heldRecord = weaponHistory[src]
                            if heldWeaponActive
                                and heldRecord.connectionEpoch == WailsSessionSecurityPrivate.connectionEpochs[src]
                            then
                                local observedOk, mismatch = pcall(
                                    WailsSessionSecurityPrivate.observeHeldWeaponClaim,
                                    src,
                                    heldRecord.current,
                                    heldRecord.changedAt,
                                    now
                                )
                                if observedOk and type(mismatch) == 'table' then
                                    local vehicleOk, vehicle = pcall(GetVehiclePedIsIn, ped, false)
                                    local anyOk, anyVehicle = pcall(IsPedInAnyVehicle, ped, false)
                                    local healthOk, health = pcall(GetEntityHealth, ped)
                                    pcall(
                                        WailsSessionSecurityPrivate.judgeHeldWeaponMismatch,
                                        src,
                                        mismatch,
                                        vehicleOk and anyOk and vehicle == 0
                                            and anyVehicle ~= true and anyVehicle ~= 1,
                                        healthOk and type(health) == 'number' and health > 101
                                    )
                                end
                            end
                        end
                        -- WeaponBlacklist, server-authoritative. The client lane removes the weapon
                        -- and reports, but it lives in the client VM: a chunk silenced below the Lua
                        -- level carries any listed weapon untouched. GetSelectedPedWeapon is
                        -- replicated by OneSync and is reachable for a mod menu in another process,
                        -- so this is the same owner-curated policy enforced where it cannot be
                        -- silenced. No new switch: same list, same detection, second path.
                        --
                        -- Strikes rather than one sample because replication can briefly report a
                        -- weapon the player no longer holds, and because this judges possession
                        -- over time - the client lane already handles the immediate removal.
                        -- Only what is HELD is visible here; a listed weapon sitting unused in an
                        -- inventory is invisible to this path and that is accepted.
                        if sampleMovement and activeFor(src, 'WeaponBlacklist', now) then
                            local heldOk, held = pcall(GetSelectedPedWeapon, ped)
                            local listed, listedName = false, nil
                            if heldOk and type(held) == 'number' and held ~= 0 then
                                listed, listedName = policyHashContains('BlackListedWeapons', held)
                            end
                            if listed then
                                local confirmed, evidence = strikeState(
                                    weaponBlacklistStrikes, src, 'held', 3, 15000
                                )
                                logPlayerDev(src, ('server-side blacklisted weapon %s held %d/3'):format(
                                    tostring(listedName or held),
                                    evidence
                                ))
                                -- Same reasoning as the projectile lane above: never run live,
                                -- and a published bundle hits every customer at once. Unlike that
                                -- lane there is nothing to cancel here, so this is purely an
                                -- operator signal for now - the client lane still removes the
                                -- weapon and reports exactly as before, this only covers the case
                                -- where the client has been silenced. Promote to ban once live
                                -- data shows it firing only on real carriers.
                                if confirmed then
                                    WailsSessionSecurityPrivate.emitPanelLog(
                                        'warning',
                                        'Blacklisted weapon',
                                        ('%s is holding blacklisted weapon %s according to the server (not banned)'):format(
                                            tostring(GetPlayerName(src) or ('#' .. tostring(src))),
                                            tostring(listedName or held)
                                        )
                                    )
                                end
                            elseif weaponBlacklistStrikes[src] then
                                weaponBlacklistStrikes[src]['held'] = nil
                            end
                        end
                        -- Client/server ped cross-check. AntiPedModelChange itself runs entirely
                        -- in the client VM, so a native hooked before our bootstrap can keep
                        -- reporting the old model and the detector never observes the swap. This
                        -- compares the client own authenticated claim against what OneSync
                        -- replicates, which a mod menu in another process cannot reach.
                        --
                        -- Two independent flags, each requiring two confirmations:
                        --   identity - the client says it is driving a different networked ped
                        --   model    - same ped, different model
                        --
                        -- Everything below fails open. A missing, stale or already-judged sample,
                        -- an unread server value, a ped that is not networked yet, or any ped or
                        -- model change still settling on the server side clears the flags instead
                        -- of accumulating them. Load-in, respawn and character switch all pass
                        -- through exactly those states, which is what made the original detector
                        -- ban on every join.
                        if activeFor(src, 'AntiPedModelChange') then
                            local flags = pedIdentityStrikes[src]
                            if not flags then
                                flags = {}
                                pedIdentityStrikes[src] = flags
                            end
                            local sample = WailsSessionSecurityPrivate.pedIdentitySamples[src]
                            local epoch = WailsSessionSecurityPrivate.connectionEpochs[src]
                            local serverModel, serverNetId = nil, nil
                            local modelOk, observedModel = pcall(GetEntityModel, ped)
                            if modelOk and type(observedModel) == 'number'
                                and observedModel == math.floor(observedModel)
                            then
                                serverModel = observedModel < 0
                                    and observedModel + 4294967296 or observedModel
                            end
                            local netOk, observedNetId = pcall(NetworkGetNetworkIdFromEntity, ped)
                            if netOk and type(observedNetId) == 'number'
                                and observedNetId == math.floor(observedNetId)
                                and observedNetId >= 0
                            then
                                serverNetId = observedNetId
                            end
                            -- The previous tick server-side reading. A ped or model that is still
                            -- changing on this side cannot produce a meaningful comparison against
                            -- a client sample taken at an unknown point inside that window.
                            local settled = serverModel ~= nil and serverModel ~= 0
                                and serverNetId ~= nil and serverNetId ~= 0
                                and flags.observedModel == serverModel
                                and flags.observedNetId == serverNetId
                                and flags.observedEpoch == epoch
                            flags.observedModel = serverModel
                            flags.observedNetId = serverNetId
                            flags.observedEpoch = epoch
                            local judgeable = settled
                                and type(sample) == 'table'
                                and sample.connectionEpoch == epoch
                                and sample.netId ~= 0
                                and flags.judgedSequence ~= sample.sequence
                                and WailsSessionSecurityPrivate.timerElapsed(now, sample.receivedAt)
                                    <= WailsSessionSecurityPrivate.pedIdentitySampleFreshnessMs
                            if not judgeable then
                                flags.identity = nil
                                flags.model = nil
                            else
                                flags.judgedSequence = sample.sequence
                                if sample.netId ~= serverNetId then
                                    flags.model = nil
                                    local confirmed, count = strikeState(
                                        pedIdentityStrikes, src, 'identity', 2, 30000
                                    )
                                    logPlayerDev(src, ('ped identity mismatch %d/2: client netId %s, server netId %s'):format(
                                        count,
                                        tostring(sample.netId),
                                        tostring(serverNetId)
                                    ))
                                    if confirmed then
                                        ban(src, 'AntiPedModelChange', ('Client reported networked ped %s while the server replicates ped %s'):format(
                                            tostring(sample.netId),
                                            tostring(serverNetId)
                                        ))
                                    end
                                elseif sample.model ~= serverModel then
                                    flags.identity = nil
                                    local confirmed, count = strikeState(
                                        pedIdentityStrikes, src, 'model', 2, 30000
                                    )
                                    logPlayerDev(src, ('ped model mismatch %d/2 on netId %s: client %s, server %s'):format(
                                        count,
                                        tostring(serverNetId),
                                        tostring(sample.model),
                                        tostring(serverModel)
                                    ))
                                    if confirmed then
                                        ban(src, 'AntiPedModelChange', ('Client reported ped model %s while the server replicates %s on the same ped'):format(
                                            tostring(sample.model),
                                            tostring(serverModel)
                                        ))
                                    end
                                else
                                    flags.identity = nil
                                    flags.model = nil
                                end
                            end
                        elseif pedIdentityStrikes[src] then
                            pedIdentityStrikes[src] = nil
                        end
                        local teleportActive = activeFor(src, 'Teleport', now)
                        local speedHackActive = activeFor(src, 'SpeedHack', now)
                        local noClipActive = activeFor(src, 'NoClip', now)
                        -- AntiInfiniteRefill added solely so `current` gets computed for the
                        -- health-telemetry-divergence check below; it does not otherwise
                        -- participate in this block's existing Teleport/SpeedHack/NoClip candidates.
                        local healthTelemetryActive = activeFor(src, 'AntiInfiniteRefill', now)
                        if sampleMovement
                            and (teleportActive or speedHackActive or noClipActive or healthTelemetryActive)
                        then
                            local current = readTrustedPlayerState(src)
                            local previous = trustedMovement[src]
                            if not current or current.status ~= 'ON_FOOT'
                                or current.health <= 0 or not previous
                                or previous.connectionEpoch ~= current.connectionEpoch
                                or previous.ped ~= current.ped or previous.status ~= 'ON_FOOT'
                            then
                                if current then
                                    current.noClipOnFootStableSince = current.status == 'ON_FOOT'
                                        and current.vehicleStateKnown == true and now or nil
                                end
                                trustedMovement[src] = current
                                serverMovementStrikes[src] = nil
                            else
                                if current.vehicleStateKnown == true
                                    and previous.vehicleStateKnown == true
                                then
                                    current.noClipOnFootStableSince =
                                        type(previous.noClipOnFootStableSince) == 'number'
                                        and previous.noClipOnFootStableSince or now
                                else
                                    current.noClipOnFootStableSince = nil
                                end
                                -- A normal post-connect spawn/character-load teleport can resolve
                                -- over several sub-12m/s samples while OneSync-replicated speed
                                -- still reads near zero (streaming-safe placement, ground-snap,
                                -- eased position finalization) - indistinguishable at this layer
                                -- from the slow-creep drift these candidates exist to catch. 10s
                                -- mirrors the weapon-baseline admission grace (admitGraceMs in
                                -- client.lua); unset admittedAt (pre-fix reconnect state after a
                                -- resource restart) does not grant an exemption.
                                local admittedAt = WailsSessionSecurityPrivate.admittedAt[src]
                                local pastAdmissionGrace = type(admittedAt) ~= 'number'
                                    or WailsSessionSecurityPrivate.timerElapsed(now, admittedAt) >= 10000
                                local noClipStableOnFoot =
                                    type(current.noClipOnFootStableSince) == 'number'
                                    and WailsSessionSecurityPrivate.timerElapsed(
                                        now,
                                        current.noClipOnFootStableSince
                                    ) >= 3000
                                    and pastAdmissionGrace
                                local elapsedMs = WailsSessionSecurityPrivate.timerElapsed(now, previous.sampledAt)
                                local elapsed = math.max(0.001, elapsedMs / 1000)
                                local dx = current.position.x - previous.position.x
                                local dy = current.position.y - previous.position.y
                                local dz = current.position.z - previous.position.z
                                local distance = math.sqrt(dx * dx + dy * dy + dz * dz)
                                local movementRate = distance / elapsed
                                local descending = dz < -1.5
                                local fallVelocityObserved = descending
                                    and ((type(current.verticalVelocity) == 'number'
                                            and current.verticalVelocity < -1.5)
                                        or (type(previous.verticalVelocity) == 'number'
                                            and previous.verticalVelocity < -1.5))
                                local descentVelocityInconclusive = descending and not fallVelocityObserved
                                -- A fixed 50m threshold had no time or physics component at all,
                                -- so ordinary free fall qualified: a falling ped keeps status
                                -- ON_FOOT and covers 50-60m per one second sample, which reached
                                -- the two-strike threshold without any teleport. Judge the
                                -- displacement against what the replicated velocity could actually
                                -- have produced instead. Both speeds come from OneSync, never from
                                -- client telemetry.
                                -- The clamp alone was not enough: GetEntitySpeed can still lag behind
                                -- GetEntityCoords during a fall/dive (same OneSync desync noted on
                                -- verticalVelocity above), so a confirmed or inconclusive descent -
                                -- including the moment a ped plunges into water, before IsPedSwimming
                                -- has replicated and status is still ON_FOOT - is excluded outright
                                -- instead of trusting the lagging speed clamp to cover it. Actual
                                -- swimming never reaches this branch at all: it requires
                                -- current.status == 'ON_FOOT' for both samples above, and
                                -- IsPedSwimming flips status to SWIMMING and resets the baseline.
                                local replicatedSpeed = math.max(
                                    type(previous.speed) == 'number'
                                        and math.abs(previous.speed) or 0.0,
                                    type(current.speed) == 'number'
                                        and math.abs(current.speed) or 0.0
                                )
                                local teleportAllowedDistance = math.max(
                                    50.0,
                                    math.min(replicatedSpeed, 90.0) * math.min(elapsed, 2.0) + 25.0
                                )
                                -- A real fall/descent is vertical-dominated; a warp-teleport that
                                -- merely ends >1.5m lower is not. Only the vertical-dominated case
                                -- earns the teleport exemption, so a large horizontal displacement
                                -- with a small downward bias is no longer waved through (the former
                                -- `not (... or descentVelocityInconclusive)` exempted ANY descent,
                                -- which made a downward warp invisible to every movement lane).
                                -- The shared descentVelocityInconclusive is intentionally left
                                -- untouched for the speed ceiling and noclip clear below: narrowing
                                -- it there would drop the 60m/s fall ceiling on a forward glide and
                                -- false-ban it. Residual: a warp steeper than ~45deg down still
                                -- exempts, but it can barely traverse horizontally, and an
                                -- upward/level hop is still caught. horizontalDistance is derived
                                -- from dx/dy (distance already folds in dz).
                                local horizontalDistance = math.sqrt(dx * dx + dy * dy)
                                local descentIsFallShaped = fallVelocityObserved
                                    or (descentVelocityInconclusive
                                        and math.abs(dz) >= horizontalDistance)
                                local teleportCandidate = teleportActive
                                    and distance > teleportAllowedDistance
                                    and not descentIsFallShaped
                                -- Gravity inflates scalar speed with no hack involved: a falling ped
                                -- keeps status ON_FOOT and reaches terminal velocity, so every sample
                                -- of a parachute jump cleared the on-foot ceiling and the four strike
                                -- series banned it. IsPedFalling and GetPedParachuteState do not exist
                                -- server side, so the descent is established from replicated velocity
                                -- exactly like the NoClip branch below. The ceiling is raised, never
                                -- skipped: 60m/s is the same Falling limit the client detector already
                                -- ships, and gravity does not carry an on-foot ped past it.
                                local speedCandidate = speedHackActive and type(current.speed) == 'number'
                                    and current.speed > ((fallVelocityObserved
                                        or descentVelocityInconclusive) and 60 or 15)
                                    and movementRate > 12
                                local verticalNoClipCandidate = noClipActive and noClipStableOnFoot
                                    and type(current.speed) == 'number'
                                    and movementRate > 8 and current.speed < 1.5 and dz > 1.5
                                local horizontalNoClipCandidate = noClipActive and noClipStableOnFoot
                                    and type(current.speed) == 'number'
                                    and distance > 10 and movementRate > 12 and current.speed < 1.5
                                    and math.abs(dz) <= 1.5
                                local movementCandidate = teleportCandidate or speedCandidate
                                    or verticalNoClipCandidate or horizontalNoClipCandidate
                                -- Grants are one-shot capabilities for an actual protected action.
                                -- Do not consume one on a baseline or clean sample before the
                                -- framework's delayed client teleport has replicated to OneSync.
                                local granted = movementCandidate
                                    and WailsSessionSecurityPrivate.hasActionGrant(src, 'movement')
                                if granted then
                                    serverMovementStrikes[src] = nil
                                elseif teleportCandidate then
                                    -- Only the Teleport lane may fall back to the bounded client
                                    -- movement witness. SpeedHack and NoClip keep the server-issued
                                    -- grant as their sole authority, so a forged witness can never
                                    -- silence a replicated velocity contradiction. A consumed
                                    -- witness suppresses this one adjudication and deliberately
                                    -- does not erase an already recorded strike: the two-hop
                                    -- pattern stays detectable across a single forged witness.
                                    if not WailsSessionSecurityPrivate.consumeClientMovementWitness(src) then
                                        local threshold = Wails.RuntimeSettings.TeleportDetectionThreshold or 2
                                        local confirmed = strikeState(serverMovementStrikes, src, 'teleport', threshold, 8000)
                                        if confirmed then
                                            ban(src, 'Teleport', ('Server confirmed repeated %.1fm on-foot displacement'):format(distance))
                                        end
                                    end
                                end
                                if not granted and speedCandidate then
                                    local confirmed = strikeState(serverMovementStrikes, src, 'speed', 4, 8000)
                                    if confirmed then
                                        ban(src, 'SpeedHack', ('Server confirmed sustained on-foot speed %.2fm/s'):format(current.speed))
                                    end
                                elseif not granted and serverMovementStrikes[src] then
                                    serverMovementStrikes[src].speed = nil
                                end
                                -- A downward coordinate delta is never sufficient ban evidence.
                                -- Negative server velocity confirms ordinary gravity; a stale or
                                -- unavailable velocity makes the descent inconclusive. Both cases
                                -- clear vertical strikes instead of accumulating a false NoClip ban.
                                if fallVelocityObserved or descentVelocityInconclusive then
                                    if serverMovementStrikes[src] then
                                        serverMovementStrikes[src].noclip = nil
                                    end
                                elseif not granted and verticalNoClipCandidate then
                                    local confirmed = strikeState(serverMovementStrikes, src, 'noclip', 3, 10000)
                                    if confirmed then
                                        ban(src, 'NoClip', ('Server confirmed movement/replication mismatch %.2fm/s'):format(movementRate))
                                    end
                                elseif not granted and serverMovementStrikes[src] then
                                    serverMovementStrikes[src].noclip = nil
                                end
                                -- A horizontal toggle-and-restore path can keep dz close to zero.
                                -- Repeated large coordinate deltas with nearly stationary replicated
                                -- velocity are a separate server-observed contradiction. Three hits,
                                -- the existing movement-grant gate above and the ordinary NoClip
                                -- switch keep legitimate scripted teleports out of this path.
                                if not granted and horizontalNoClipCandidate then
                                    local confirmed = strikeState(serverMovementStrikes, src, 'noclip-horizontal', 3, 10000)
                                    if confirmed then
                                        ban(src, 'NoClip', ('Server confirmed horizontal movement/replication mismatch %.2fm/s'):format(movementRate))
                                    end
                                elseif not granted and serverMovementStrikes[src] then
                                    serverMovementStrikes[src]['noclip-horizontal'] = nil
                                end
                                current.sampledAt = now
                                trustedMovement[src] = current
                            end
                            if current and current.sampledAt == nil then current.sampledAt = now end
                            -- Vehicle-side sibling of the ped NoClip correlation above. Deliberately
                            -- a separate, parallel block rather than folded into the ON_FOOT-only
                            -- if/else above it: that branch's condition, reset semantics and strike
                            -- keys are load-bearing and already exercised, and mixing vehicle state
                            -- into it risks the exact kind of regression AGENTS.md's "Fünf
                            -- bestätigte Fallen" warns about. current/previous are still the same
                            -- readTrustedPlayerState snapshots from above; current is a table, so
                            -- fields added here are visible through the same trustedMovement[src]
                            -- reference the branch above already stored - no reassignment needed.
                            if current and current.status == 'IN_VEHICLE' and current.vehicle
                                and current.vehicle.position
                                and previous and previous.connectionEpoch == current.connectionEpoch
                                and previous.ped == current.ped and previous.status == 'IN_VEHICLE'
                                and previous.vehicle and previous.vehicle.position
                            then
                                current.vehicleNoClipStableSince =
                                    type(previous.vehicleNoClipStableSince) == 'number'
                                    and previous.vehicleNoClipStableSince or now
                                local vehicleStable = WailsSessionSecurityPrivate.timerElapsed(
                                    now, current.vehicleNoClipStableSince
                                ) >= 3000
                                local vElapsed = math.max(
                                    0.001, WailsSessionSecurityPrivate.timerElapsed(now, previous.sampledAt) / 1000
                                )
                                local vdx = current.vehicle.position.x - previous.vehicle.position.x
                                local vdy = current.vehicle.position.y - previous.vehicle.position.y
                                local vdz = current.vehicle.position.z - previous.vehicle.position.z
                                local vDistance = math.sqrt(vdx * vdx + vdy * vdy + vdz * vdz)
                                local vRate = vDistance / vElapsed
                                local vehicleNoClipCandidate = noClipActive and vehicleStable
                                    and type(current.vehicle.speed) == 'number'
                                    and current.vehicle.speed < 1.5
                                    and vDistance > 10 and vRate > 12
                                if vehicleNoClipCandidate
                                    and WailsSessionSecurityPrivate.hasActionGrant(src, 'vehicle')
                                then
                                    if serverMovementStrikes[src] then
                                        serverMovementStrikes[src]['vehicle-noclip'] = nil
                                    end
                                elseif vehicleNoClipCandidate then
                                    local confirmed = strikeState(serverMovementStrikes, src, 'vehicle-noclip', 3, 10000)
                                    if confirmed then
                                        ban(src, 'NoClip', ('Server confirmed vehicle movement/replication mismatch %.2fm/s (vehicle)'):format(vRate))
                                    end
                                elseif serverMovementStrikes[src] then
                                    serverMovementStrikes[src]['vehicle-noclip'] = nil
                                end
                            elseif current then
                                current.vehicleNoClipStableSince = nil
                            end
                            -- Client-telemetry-vs-OneSync divergence (speed/position/health). See
                            -- "BEGIN client telemetry vs. OneSync divergence" above. Independent of
                            -- the ped/vehicle correlation blocks above it - no previous-sample
                            -- continuity needed, just this tick's current vs. the client's own
                            -- live_state claim - so it runs whenever `current` is available at all.
                            if current then
                                local live = clientLiveState[src]
                                local liveFresh = type(live) == 'table' and type(live.receivedAt) == 'number'
                                    and WailsSessionSecurityPrivate.timerElapsed(now, live.receivedAt)
                                        <= WailsSessionSecurityPrivate.telemetryClaimLimits.freshMs
                                if speedHackActive then
                                    -- Only direction judged: OneSync replicates real speed, the
                                    -- client's own claim about itself says otherwise. The reverse
                                    -- (claim high, OneSync low) is what a stale/laggy claim looks
                                    -- like and is never evidence.
                                    local speedDifferent = liveFresh and type(live.speed) == 'number'
                                        and current.status == 'ON_FOOT' and type(current.speed) == 'number'
                                        and current.speed > 8.0 and live.speed < 2.0
                                        and not WailsSessionSecurityPrivate.hasActionGrant(src, 'movement')
                                    if WailsSessionSecurityPrivate.observeTelemetryDivergence(src, 'speed', speedDifferent, now) then
                                        ban(src, 'SpeedHack', ('Client telemetry claims %.1fm/s while OneSync replicates %.1fm/s'):format(
                                            live.speed, current.speed
                                        ))
                                    end
                                    local vehicleSpeedDifferent = liveFresh and type(live.vehicle) == 'table'
                                        and type(live.vehicle.speed) == 'number'
                                        and current.status == 'IN_VEHICLE' and current.vehicle
                                        and type(current.vehicle.speed) == 'number'
                                        and current.vehicle.speed > 8.0 and live.vehicle.speed < 2.0
                                        and not WailsSessionSecurityPrivate.hasActionGrant(src, 'movement')
                                    if WailsSessionSecurityPrivate.observeTelemetryDivergence(src, 'vehicleSpeed', vehicleSpeedDifferent, now) then
                                        ban(src, 'SpeedHack', ('Client telemetry claims vehicle speed %.1fm/s while OneSync replicates %.1fm/s (vehicle)'):format(
                                            live.vehicle.speed, current.vehicle.speed
                                        ))
                                    end
                                end
                                if teleportActive then
                                    -- Only judged while the server itself sees the player roughly
                                    -- stationary: a fast-moving player naturally has a claim that
                                    -- trails OneSync by this much, which is replication lag, not a
                                    -- lie. Only direction judged: the client's claim stays put while
                                    -- OneSync moved away and stayed there.
                                    local positionDifferent = liveFresh and type(live.position) == 'table'
                                        and current.status == 'ON_FOOT' and type(current.speed) == 'number'
                                        and current.speed < 2.0 and type(current.position) == 'table'
                                        and not WailsSessionSecurityPrivate.hasActionGrant(src, 'movement')
                                        and (function()
                                            local dx = current.position.x - live.position.x
                                            local dy = current.position.y - live.position.y
                                            local dz = current.position.z - live.position.z
                                            return math.sqrt(dx * dx + dy * dy + dz * dz) > 40.0
                                        end)()
                                    if WailsSessionSecurityPrivate.observeTelemetryDivergence(src, 'position', positionDifferent, now) then
                                        ban(src, 'Teleport', 'Client telemetry position persistently contradicts OneSync while the server shows the player stationary')
                                    end
                                end
                                if healthTelemetryActive then
                                    -- live.health is raw (see sanitizeClientLiveState); normalize
                                    -- through the same max(0, raw-100) rule as current.health before
                                    -- comparing. Only direction judged: OneSync shows real damage,
                                    -- the client's own claim says healthy.
                                    local liveHealthNormalized = type(live) == 'table' and type(live.health) == 'number'
                                        and math.max(0, live.health - 100) or nil
                                    local healthDifferent = liveFresh and liveHealthNormalized ~= nil
                                        and current.status == 'ON_FOOT' and type(current.health) == 'number'
                                        and current.health < 30 and liveHealthNormalized > 70
                                        and not WailsSessionSecurityPrivate.hasActionGrant(src, 'protection')
                                    if WailsSessionSecurityPrivate.observeTelemetryDivergence(src, 'health', healthDifferent, now) then
                                        ban(src, 'AntiInfiniteRefill', ('Client telemetry claims healthy while OneSync shows %.0f%% health'):format(current.health))
                                    end
                                end
                            end
                        end
                    elseif src then
                        clearPlayerState(src)
                    end
                end
        end
    end)

    local function foreignPlayerPed(sender, networkId)
        if type(networkId) ~= 'number' then return nil end
        local ped = NetworkGetEntityFromNetworkId(networkId)
        if not ped or ped == 0 or not DoesEntityExist(ped) or not IsPedAPlayer(ped) then return nil end
        local owner = NetworkGetEntityOwner(ped)
        if not owner or owner == tonumber(sender) then return nil end
        return owner, ped
    end

    AddEventHandler('clearPedTasksEvent', function(sender, data)
        if type(data) ~= 'table' then return end
        sender = validPlayer(sender)
        if not sender or not activeFor(sender, 'AntiClearTasks') then return end
        local owner = foreignPlayerPed(sender, data.pedId)
        if not owner then return end
        CancelEvent()
        ban(sender, 'AntiClearTasks', ('Attempted to clear player %s tasks'):format(tostring(owner)))
    end)

    AddEventHandler('giveWeaponEvent', function(sender, data)
        sender = validPlayer(sender)
        if not sender or type(data) ~= 'table' then return end
        local ped = type(data.pedId) == 'number' and NetworkGetEntityFromNetworkId(data.pedId) or 0
        local owner = ped ~= 0 and DoesEntityExist(ped) and IsPedAPlayer(ped)
            and NetworkGetEntityOwner(ped) or nil
        if owner and WailsSessionSecurityPrivate.hasActionGrant(owner, 'weapon') then return end
        if owner == tonumber(sender) and activeFor(sender, 'AntiWeaponSpawner') then
            CancelEvent()
            return ban(sender, 'AntiWeaponSpawner', 'Attempted to give a weapon to the sender ped: ' .. tostring(data.weaponType))
        end
        if not activeFor(sender, 'GiveWeapon') then return end
        owner = foreignPlayerPed(sender, data.pedId)
        if not owner then return end
        CancelEvent()
        ban(sender, 'GiveWeapon', ('Attempted to give weapon %s to player %s'):format(
            tostring(data.weaponType), tostring(owner)
        ))
    end)

    local function handleRemoveWeapon(sender, data)
        if type(data) ~= 'table' then return end
        sender = validPlayer(sender)
        if not sender or not activeFor(sender, 'AntiRemoveWeapons') then return end
        local owner = foreignPlayerPed(sender, data.pedId)
        if not owner then return end
        CancelEvent()
        ban(sender, 'AntiRemoveWeapons', ('Attempted to remove a weapon from player %s'):format(tostring(owner)))
    end
    AddEventHandler('removeWeaponEvent', handleRemoveWeapon)
    AddEventHandler('removeAllWeaponsEvent', handleRemoveWeapon)

    AddEventHandler('startProjectileEvent', function(sender, data)
        sender = validPlayer(sender)
        if not sender or type(data) ~= 'table' then return end
        local projectileWhitelistActive = activeFor(sender, 'ProjectileWhitelist')
        local projectileLimiterActive = activeFor(sender, 'ProjectileLimiter')
        -- Hung on AntiSpoofedBullets rather than a new switch: this is the same judgment that
        -- detection already makes for bullets - the client claims a weapon, OneSync says
        -- otherwise - applied to the projectile carrier. A separate config key would be an
        -- additive schema change for no semantic gain, and the owner has already decided
        -- whether they want this comparison.
        local projectileOwnerActive = activeFor(sender, 'AntiSpoofedBullets')
        local weaponHash = data.weaponHash
        local projectileAllowed = policyHashContains('WhiteListedProjectiles', weaponHash)
        if projectileWhitelistActive and not projectileAllowed then
            CancelEvent()
            return ban(sender, 'ProjectileWhitelist', 'Projectile weapon was not allowlisted: ' .. tostring(weaponHash))
        end
        -- Constant-time allowlist verdict first, guard second: a burst of allowlisted projectiles
        -- must not silence the ban for a non-allowlisted one later in the same window.
        if (projectileWhitelistActive or projectileLimiterActive or projectileOwnerActive)
            and aggregateRateExceeded(sender, 'projectile', 72)
        then
            CancelEvent()
            return
        end
        if projectileLimiterActive then
            local exceeded, count = exceedsRate(
                sender,
                'projectile',
                policyNumber('ProjectilesLimitIn5Seconds'),
                policyNumber('ProjectileWindowMs')
            )
            if exceeded then
                CancelEvent()
                return ban(sender, 'ProjectileLimiter', ('Created %d projectiles in five seconds'):format(count))
            end
        end
        -- Projectile carrier vs replicated weapon. The bullet lane compares these for
        -- weaponDamageEvent; a projectile carries the same claim and had no comparison at all, so
        -- a menu that spawns rockets while holding a pistol was invisible to the server.
        --
        -- Three guards, and every one of them is load-bearing rather than defensive padding:
        --   * vehicles. A jet firing missiles produces projectiles while the ped holds no weapon
        --     at all, so an occupant would fail this comparison on every single shot.
        --   * the 750ms weapon history the bullet lane already maintains. Throwables switch the
        --     ped back to the previous weapon immediately after the throw, so the replicated
        --     weapon at judgment time is routinely the NEXT one, not the thrower.
        --   * an action grant, same as the bullet lane, so a scripted throw is not evidence.
        if projectileOwnerActive and type(weaponHash) == 'number'
            and not WailsSessionSecurityPrivate.hasActionGrant(sender, 'weapon')
        then
            local senderPed = GetPlayerPed(sender)
            -- Two natives and an explicit unknown, both copied from readTrustedPlayerState, which
            -- has been reading this server-side for a long time. GetVehiclePedIsIn alone returns 0
            -- during parts of an entry/exit animation while the ped is very much in the vehicle.
            --
            -- The unknown is the important half. A failed read is not evidence of being on foot,
            -- and treating it as such is the difference between a missed detection and banning
            -- every pilot on a server whose natives answer differently than assumed.
            local onFootKnown = false
            if senderPed and senderPed ~= 0 and DoesEntityExist(senderPed) then
                local vehicleOk, vehicle = pcall(GetVehiclePedIsIn, senderPed, false)
                local anyOk, anyVehicle = pcall(IsPedInAnyVehicle, senderPed, false)
                if vehicleOk and anyOk and type(vehicle) == 'number' then
                    onFootKnown = vehicle == 0 and anyVehicle ~= true and anyVehicle ~= 1
                end
            else
                senderPed = nil
            end
            if senderPed and onFootKnown then
                local selectedOk, selected = pcall(GetSelectedPedWeapon, senderPed)
                -- No `~= 0` exclusion here (see the matching comment on the weaponDamageEvent
                -- bullet lane): an unarmed ped already reads as WEAPON_UNARMED and mismatches any
                -- real carrier hash on its own, and a confirmed literal 0 has no more excuse here
                -- than it does there. This lane is already cancel-and-warn only (see below), so
                -- widening what feeds it does not change its risk profile.
                if selectedOk and type(selected) == 'number' then
                    local normalizedSelected = selected < 0 and selected + 4294967296 or selected
                    local normalizedCarrier = weaponHash < 0 and weaponHash + 4294967296 or weaponHash
                    local history = weaponHistory[sender]
                    local previous = history and history.previous or selected
                    local normalizedPrevious = previous < 0 and previous + 4294967296 or previous
                    local previousFresh = history
                        and history.connectionEpoch == WailsSessionSecurityPrivate.connectionEpochs[sender]
                        and WailsSessionSecurityPrivate.timerElapsed(GetGameTimer(), history.changedAt) <= 750
                    local mismatch = normalizedCarrier ~= normalizedSelected
                        and (not previousFresh or normalizedCarrier ~= normalizedPrevious)
                    if mismatch then
                        local _, evidence = strikeState(
                            projectileOwnerStrikes,
                            sender,
                            'projectile-carrier',
                            projectileOwnerLimits.banStrikes,
                            projectileOwnerLimits.windowMs
                        )
                        if evidence >= projectileOwnerLimits.cancelStrikes then CancelEvent() end
                        -- Prevention now, enforcement later. This lane has never run on a real
                        -- FXServer, and a published bundle reaches the whole fleet at once, so a
                        -- wrong assumption here is a simultaneous mass false ban rather than a
                        -- missed cheat. Cancelling already removes the effect - the projectile
                        -- does not spawn - so holding the ban back costs prevention nothing.
                        --
                        -- Same treatment AntiRequestControl's ownership branch documents for its
                        -- own ambiguous replicated signal. Promote to ban once live data shows the
                        -- warning below firing only on real carriers; that is a one-line change.
                        if evidence >= projectileOwnerLimits.banStrikes then
                            WailsSessionSecurityPrivate.emitPanelLog(
                                'warning',
                                'Projectile carrier',
                                ('%s fired a projectile carried by %s while the server replicates %s (%d samples, blocked, not banned)'):format(
                                    tostring(GetPlayerName(sender) or ('#' .. tostring(sender))),
                                    tostring(normalizedCarrier),
                                    tostring(normalizedSelected),
                                    evidence
                                )
                            )
                            return
                        end
                        logPlayerDev(sender, ('projectile carrier mismatch %d/%d: payload %s, server %s'):format(
                            evidence,
                            projectileOwnerLimits.banStrikes,
                            tostring(normalizedCarrier),
                            tostring(normalizedSelected)
                        ))
                    elseif projectileOwnerStrikes[sender] then
                        projectileOwnerStrikes[sender]['projectile-carrier'] = nil
                    end
                end
            end
        end
        if WailsSessionSecurityPrivate.legacyDetectionPolicy.LogProjectileSpawnsToConsole == true then
            logDev(('legacy projectile weapon=%s source=%s'):format(tostring(weaponHash), tostring(sender)))
        end
    end)

    AddEventHandler('explosionEvent', function(sender, data)
        sender = validPlayer(sender)
        if not sender or type(data) ~= 'table' then return end
        if WailsSessionSecurityPrivate.legacyDetectionPolicy.CancelAllExplosions == true
            and not bypassed(sender, 'CancelAllExplosions')
        then
            CancelEvent()
        end
        local explosionBlacklistActive = activeFor(sender, 'ExplosionBlacklist')
        local invisibleExplosionActive = activeFor(sender, 'InvisibleExplosion')
        local inaudibleExplosionActive = activeFor(sender, 'InaudibleExplosion')
        local explosionLimiterActive = activeFor(sender, 'ExplosionLimiter')
        local spawnExplosionActive = activeFor(sender, 'SpawnExplosion')
        local explosionType = tonumber(data.explosionType)
        if not explosionType then return end
        if tonumber(data.damageScale or 0) <= 0
            or tonumber(data.f210 or 0) ~= 0
            or data.f190 == true
            or data.f240 == true
            or data.f241 == true
            or data.f242 == true
            or data.f243 == true
            or explosionType == 11
        then
            return
        end
        local blacklistedExplosion = policyListContains('BlackListedExplosions', explosionType)
        if explosionBlacklistActive and blacklistedExplosion then
            CancelEvent()
            return ban(sender, 'ExplosionBlacklist', 'Blacklisted explosion type: ' .. tostring(explosionType))
        end
        if invisibleExplosionActive and data.isInvisible == true then
            CancelEvent()
            return ban(sender, 'InvisibleExplosion', 'Invisible explosion type: ' .. tostring(explosionType))
        end
        if inaudibleExplosionActive and data.isAudible == false then
            CancelEvent()
            return ban(sender, 'InaudibleExplosion', 'Inaudible explosion type: ' .. tostring(explosionType))
        end
        -- After the three constant-time payload judgements, never before them: a burst of benign
        -- explosions must not buy immunity from the blacklist for the rest of the window. The
        -- stateful limiter and the provenance-consuming spawn lane below stay behind the guard,
        -- which is what it was built to bound.
        if (explosionBlacklistActive or invisibleExplosionActive or inaudibleExplosionActive
            or explosionLimiterActive or spawnExplosionActive)
            and aggregateRateExceeded(sender, 'explosion', 60)
        then
            CancelEvent()
            return
        end
        if explosionLimiterActive then
            local exceeded, count = exceedsRate(
                sender,
                'explosion',
                policyNumber('ExplosionsLimitIn5Seconds'),
                policyNumber('ExplosionWindowMs')
            )
            if exceeded then
                CancelEvent()
                return ban(sender, 'ExplosionLimiter', ('Created %d explosions in five seconds'):format(count))
            end
        end
        local weaponHash = tonumber(data.f164) or 0
        if weaponHash < 0 then weaponHash = weaponHash + 4294967296 end
        if spawnExplosionActive
            and explosionType ~= 34
            and ignoredExplosionWeaponHashes[weaponHash] ~= true
            and (not projectileExplosionTypes[explosionType] or data.f240 ~= true)
        then
            -- These one-shot capabilities only authorize SpawnExplosion, and only for an event
            -- this lane is actually about to judge. Resolving them any earlier spends the intent
            -- that belongs to the next legitimate spawn on an event that returns benignly
            -- (damageScale, type 11, the ignored weapon hashes) or that a different explosion rule
            -- merely observes. Both sources are consumed together so a stale intent cannot survive
            -- past an event the action grant already authorized.
            local hasExplosionActionGrant = WailsSessionSecurityPrivate.hasActionGrant(sender, 'entity')
            local hasInstalledExplosionIntent =
                WailsSessionSecurityPrivate.consumeInstalledEntityIntent(sender, 'explosion', explosionType)
            if not hasExplosionActionGrant and not hasInstalledExplosionIntent then
                CancelEvent()
                return ban(sender, 'SpawnExplosion', 'Created an unattributed explosion: ' .. tostring(explosionType))
            end
        end
        if WailsSessionSecurityPrivate.legacyDetectionPolicy.LogExplosionSpawnsToConsole == true then
            logDev(('legacy explosion type=%s source=%s'):format(tostring(explosionType), tostring(sender)))
        end
    end)

    AddEventHandler('fireEvent', function(sender, data)
        -- CancelAllFires is the pre-existing, unconditional, owner-controlled global switch. Kept
        -- byte-for-byte the same condition and CancelEvent() call as before (same `sender`
        -- reassignment idiom clearPedTasksEvent/giveWeaponEvent already use below); it just no
        -- longer returns early, so the per-attacker check below still runs when the switch is off
        -- (the default) or when this specific sender is bypassed from it.
        sender = validPlayer(sender)
        if WailsSessionSecurityPrivate.legacyDetectionPolicy.CancelAllFires == true
            and sender and not bypassed(sender, 'CancelAllFires')
        then
            CancelEvent()
        end
        -- AntiBurnPlayer: unlike CancelAllFires (all-or-nothing, defaults off), this attributes a
        -- fire specifically ignited on a player-owned ped the sender does not own - the "burn
        -- player" griefing exploit - the same shape as the existing clearPedTasksEvent/
        -- giveWeaponEvent foreign-ped checks right above, reusing foreignPlayerPed().
        --
        -- Field-name caveat (AGENTS.md Regel Nr. 3): FIRE_EVENT's payload is not officially
        -- documented by CFX; the entity field name is reconstructed from community reverse-
        -- engineering, not verified against a live FXServer. Both plausible names are tried. If
        -- neither is present/numeric, foreignPlayerPed() returns nil and this simply never fires -
        -- the same fail-open behavior every other handler in this file already has for a
        -- malformed/unexpected payload, so a wrong field name costs missed coverage, never a
        -- false ban.
        --
        -- A strike series (not an instant ban like the sibling foreign-ped checks) absorbs that
        -- same uncertainty plus ordinary fire spread from a legitimate throw touching a bystander
        -- once. CancelEvent() still fires immediately on every candidate regardless of the strike
        -- count, protecting the targeted player right away; only the ban is deferred.
        if not sender or not activeFor(sender, 'AntiBurnPlayer') or type(data) ~= 'table' then
            return
        end
        local targetNetId = data.entityId
        if type(targetNetId) ~= 'number' then targetNetId = data.entityGlobalId end
        local owner = foreignPlayerPed(sender, targetNetId)
        if not owner then return end
        CancelEvent()
        local confirmed, count = strikeState(burnPlayerStrikes, sender, 'burn', 3, 15000)
        logPlayerDev(sender, ('fire event ignited foreign player %s %d/3'):format(tostring(owner), count))
        if confirmed then
            ban(sender, 'AntiBurnPlayer', ('Ignited player %s with a fire event %d times without owning that ped'):format(
                tostring(owner), count
            ))
        end
    end)

    AddEventHandler('ptFxEvent', function(sender, data)
        sender = validPlayer(sender)
        if not sender or type(data) ~= 'table' then return end
        local particleWhitelistActive = activeFor(sender, 'ParticleWhitelist')
        local attachedParticleActive = activeFor(sender, 'AttachedParticle')
        local particleScaleActive = activeFor(sender, 'ParticleScale')
        local spawnParticleActive = activeFor(sender, 'SpawnParticle')
        local particleAllowed = policyHashContains('WhiteListedParticles', data.effectHash)
        if particleWhitelistActive and data.effectHash ~= nil and data.assetHash ~= nil
            and not particleAllowed
        then
            CancelEvent()
            return ban(sender, 'ParticleWhitelist', 'Particle was not allowlisted: ' .. tostring(data.effectHash))
        end
        -- The allowlist verdict is a constant-time hash lookup and now precedes the guard, so a
        -- burst of allowlisted particles cannot buy immunity from it. The paths below read network
        -- entities or consume provenance, which is exactly the work the guard exists to bound.
        if (particleWhitelistActive or attachedParticleActive or particleScaleActive
            or spawnParticleActive) and aggregateRateExceeded(sender, 'particle', 90)
        then
            CancelEvent()
            return
        end
        if attachedParticleActive and type(data.entityNetId) == 'number' and data.entityNetId ~= 0 then
            local entity = NetworkGetEntityFromNetworkId(data.entityNetId)
            if entity and entity ~= 0 and DoesEntityExist(entity)
                and NetworkGetEntityOwner(entity) ~= sender
            then
                CancelEvent()
                return ban(sender, 'AttachedParticle', 'Particle was attached to an entity owned by another player')
            end
        end
        local scale = tonumber(data.scale)
        if particleScaleActive and scale and scale > policyNumber('MaxParticleScale') then
            CancelEvent()
            return ban(sender, 'ParticleScale', ('Particle scale exceeded limit: %.2f'):format(scale))
        end
        if spawnParticleActive and not particleAllowed then
            -- As in explosionEvent: resolve provenance only where this lane actually judges. An
            -- allowlisted particle, a rate-cancelled burst or a foreign particle rule must never
            -- spend the one-shot intent belonging to the next legitimate spawn.
            local hasParticleActionGrant = WailsSessionSecurityPrivate.hasActionGrant(sender, 'entity')
            local hasInstalledParticleIntent =
                WailsSessionSecurityPrivate.consumeInstalledEntityIntent(sender, 'particle', data.effectHash)
            if not hasParticleActionGrant and not hasInstalledParticleIntent then
                CancelEvent()
                return ban(sender, 'SpawnParticle', 'Created an unattributed particle: ' .. tostring(data.effectHash))
            end
        end
        if WailsSessionSecurityPrivate.legacyDetectionPolicy.LogParticleSpawnsToConsole == true then
            logDev(('legacy particle hash=%s source=%s'):format(tostring(data.effectHash), tostring(sender)))
        end
    end)

    AddEventHandler('weaponDamageEvent', function(sender, data)
        sender = validPlayer(sender)
        if not sender or type(data) ~= 'table' then return end
        local antiKillActive = activeFor(sender, 'AntiKill')
        local antiSuperPunchActive = activeFor(sender, 'AntiSuperPunch')
        local antiSpoofedBulletsActive = activeFor(sender, 'AntiSpoofedBullets')
        local senderDamageAggregateCounted = antiKillActive or antiSuperPunchActive
            or antiSpoofedBulletsActive
        local weaponType = tonumber(data.weaponType) or 0
        local damage = tonumber(data.weaponDamage) or 0
        local flags = tonumber(data.damageFlags) or 0
        local hitComponent = tonumber(data.hitComponent) or 0
        local damageType = tonumber(data.damageType) or 0
        local actionResult = tonumber(data.actionResultId) or 0
        local parentGlobalId = tonumber(data.parentGlobalId) or -1
        local damageTime = tonumber(data.damageTime) or 0
        local fists = weaponType == 2725352035
        if (weaponType == 539292904
                and WailsSessionSecurityPrivate.legacyDetectionPolicy.CancelAllExplosions == true
                and not bypassed(sender, 'CancelAllExplosions'))
            or (weaponType == 3750660587
                and WailsSessionSecurityPrivate.legacyDetectionPolicy.CancelAllFires == true
                and not bypassed(sender, 'CancelAllFires'))
        then
            CancelEvent()
            return
        end

        if antiKillActive and (
            (data.silenced and damage == 0 and (fists or weaponType == 3452007600))
            or (data.silenced and weaponType == 849905853 and damage == 0 and (flags == 513 or flags == 1))
            or (data.silenced and weaponType == 1003267566 and flags == 1581104)
            or (fists and flags == 454 and damage == 0 and (damageType == 2 or damageType == 3)
                and hitComponent == 0 and actionResult == 0)
            or (fists and flags == 525312 and damage > 0 and hitComponent == 0 and actionResult == 0)
            or (fists and flags == 524288 and damage == 100)
            or (fists and damage >= 200 and flags >= 1500000)
            or (weaponType == 133987706 and damage > 200 and flags == 525312)
            or (fists and flags == 198 and damage == 1)
            or (fists and (flags == 524810 or flags == 8339382) and damage == 0)
            or (parentGlobalId == 0 and (damageType == 3 or damageType == 10) and (
                (weaponType == 2339582971 and damage == 9999 and flags == 525312)
                or (weaponType == 3452007600 and damage >= 512 and flags == 16)
                or (weaponType == 1834887169 and flags == 2642962 and damageTime > 200000)
            ))
        ) then
            CancelEvent()
            return ban(sender, 'AntiKill', ('Illegal damage payload weapon=%s damage=%s flags=%s'):format(
                tostring(weaponType), tostring(damage), tostring(flags)
            ))
        end

        -- The payload signature block above is pure field comparison, so it runs before the guard.
        -- A cheat that first floods 300 ordinary damage events would otherwise be cancel-only for
        -- the rest of the window and never reach its own AntiKill verdict. Everything below this
        -- point reads peds, entities or rate state, which is the work the guard bounds.
        if senderDamageAggregateCounted
            and aggregateRateExceeded(sender, 'damage', 300)
        then
            CancelEvent()
            return
        end

        if antiKillActive and fists and flags == 454 and damage == 0
            and hitComponent == 20 and damageType == 3
        then
            local exceeded = exceedsRate(sender, 'anti-kill:stealth', 3, 5000)
            if exceeded then
                CancelEvent()
                return ban(sender, 'AntiKill', 'Repeated legacy stealth-kill damage tuple')
            end
        end

        local senderPed = GetPlayerPed(sender)
        local hitEntity = type(data.hitGlobalId) == 'number'
            and data.hitGlobalId ~= 0 and NetworkGetEntityFromNetworkId(data.hitGlobalId) or 0
        if data.willKill == true and hitEntity ~= 0 and DoesEntityExist(hitEntity)
            and IsPedAPlayer(hitEntity)
        then
            local targetOwner = validPlayer(NetworkGetEntityOwner(hitEntity))
            if targetOwner and targetOwner ~= sender then
                local victims = WailsSessionSecurityPrivate.deadPlayersByAttacker[sender]
                if type(victims) ~= 'table' then
                    victims = {}
                    WailsSessionSecurityPrivate.deadPlayersByAttacker[sender] = victims
                end
                if #victims >= 32 then table.remove(victims, 1) end
                victims[#victims + 1] = { at = os.time(), target = targetOwner }
            end
        end
        if antiKillActive and fists and flags == 522 and hitEntity ~= 0
            and DoesEntityExist(hitEntity) and senderPed ~= 0
            and #(GetEntityCoords(senderPed) - GetEntityCoords(hitEntity)) > 5.0
        then
            local exceeded = exceedsRate(sender, 'anti-kill:punch-distance', 10, 2500)
            if exceeded then
                CancelEvent()
                return ban(sender, 'AntiKill', 'Repeated impossible-distance unarmed hits')
            end
        end
        if antiSuperPunchActive and fists then
            local impossiblePlayerPunch = parentGlobalId == 0 and damageType == 3 and damage > 500
            local impossibleVehiclePunch = data.hasImpactDir == true and damageType == 1 and damage > 400
                and hitEntity ~= 0 and DoesEntityExist(hitEntity) and GetEntityType(hitEntity) == 2
            if impossiblePlayerPunch or impossibleVehiclePunch then
                CancelEvent()
                return ban(sender, 'AntiSuperPunch', 'Unarmed impact exceeded the legacy entity threshold: ' .. tostring(damage))
            end
        end

        local senderPedExists = senderPed and senderPed ~= 0 and DoesEntityExist(senderPed)
        local selectedWeaponOk, selectedWeapon = false, 0
        if senderPedExists then
            local weaponOk, weaponValue = pcall(GetSelectedPedWeapon, senderPed)
            if weaponOk and type(weaponValue) == 'number' then
                selectedWeaponOk, selectedWeapon = true, weaponValue
            end
        end
        local normalizedSelected = selectedWeapon < 0 and selectedWeapon + 4294967296 or selectedWeapon
        local normalizedPayload = weaponType < 0 and weaponType + 4294967296 or weaponType
        local spoofCandidate = parentGlobalId == 0 and (damageType == 3 or damageType == 10)
            and (flags == 513 or flags == 1 or normalizedPayload == 911657153)
            and data.f133 ~= true and ignoredSpoofedBulletWeapons[normalizedPayload] ~= true
        -- Gated on selectedWeaponOk rather than `selectedWeapon ~= 0`: an unarmed ped already reads
        -- as WEAPON_UNARMED (2725352035, the `fists` hash above), which mismatches any real gun
        -- payload through the ordinary branch below without any change here. What the old
        -- `~= 0` guard actually excluded was a literal 0 read, which this file treats everywhere
        -- else as "read failed / ped unknown" (see onFootKnown in the projectile carrier check
        -- above), not as confirmed-unarmed. A CONFIRMED 0 - pcall succeeded, ped existed - has no
        -- such excuse and is now judged like any other mismatch.
        if antiSpoofedBulletsActive and spoofCandidate and selectedWeaponOk
            and not WailsSessionSecurityPrivate.hasActionGrant(sender, 'weapon')
        then
            local history = weaponHistory[sender]
            local previous = history and history.previous or selectedWeapon
            local normalizedPrevious = previous < 0 and previous + 4294967296 or previous
            local previousFresh = history
                and history.connectionEpoch == WailsSessionSecurityPrivate.connectionEpochs[sender]
                and WailsSessionSecurityPrivate.timerElapsed(GetGameTimer(), history.changedAt) <= 750
            local stableWeaponMismatch = normalizedPayload ~= normalizedSelected
                and (not previousFresh or normalizedPayload ~= normalizedPrevious)
            if stableWeaponMismatch then
                local confirmed, evidenceCount = strikeState(
                    spoofedBulletStrikes,
                    sender,
                    'weapon-mismatch',
                    3,
                    2500
                )
                if confirmed then
                    -- Server-selected weapon replication and the damage event can arrive in a
                    -- different order during a rapid legitimate switch. The third stable server
                    -- mismatch may cancel the shot, but is not permanent ban proof by itself. The
                    -- independently scheduled client sample below must corroborate two consecutive
                    -- candidates before the normal authenticated report path can enforce.
                    CancelEvent()
                end
                if evidenceCount >= 2
                    and (flags ~= 513 or data.willKill == true or hitComponent == 0
                        or normalizedPayload == 911657153)
                then
                    local challengeId = (spoofedBulletChallengeSequences[sender] or 0) + 1
                    if challengeId > 9007199254740991 then challengeId = 1 end
                    spoofedBulletChallengeSequences[sender] = challengeId
                    TriggerClientEvent(
                        'wails:spoofed-bullet:check',
                        sender,
                        sessionTokens[sender],
                        normalizedSelected,
                        normalizedPayload,
                        challengeId
                    )
                end
            else
                spoofedBulletStrikes[sender] = nil
            end
        end

        -- Independent of the weapon-identity check above: even when the replicated weapon and the
        -- payload agree, GTA only produces gun damage from an aim state (drive-by excepted), so a
        -- gun-shaped hit while OneSync reads no free-aim at all is not something ordinary fire
        -- input produces. IsPlayerFreeAiming is not called anywhere else server-side in this
        -- codebase, so whether OneSync keeps it meaningful for a REMOTE ped (as opposed to the
        -- local player it is normally read for) is a plausible assumption, not a verified fact
        -- (AGENTS.md Regel Nr. 3) - same trust level the projectile-carrier lane above already
        -- documents for its own untested signal, so it gets the same treatment: cancel and strike
        -- now, promote the confirmed branch to reportAndBanPlayer only once a live FXServer run
        -- shows it does not fire on ordinary combat. Vehicle occupants are excluded outright:
        -- drive-by has its own aim state this native was never confirmed to represent, and a
        -- misread there would cancel every drive-by shot.
        if antiSpoofedBulletsActive and spoofCandidate and senderPedExists
            and not WailsSessionSecurityPrivate.hasActionGrant(sender, 'weapon')
        then
            local vehicleOk, vehicle = pcall(GetVehiclePedIsIn, senderPed, false)
            local anyOk, anyVehicle = pcall(IsPedInAnyVehicle, senderPed, false)
            local onFootKnown = vehicleOk and anyOk and type(vehicle) == 'number'
                and vehicle == 0 and anyVehicle ~= true and anyVehicle ~= 1
            if onFootKnown then
                local aimOk, aiming = pcall(IsPlayerFreeAiming, sender)
                if aimOk and aiming == false then
                    CancelEvent()
                    local confirmed, evidenceCount = strikeState(
                        spoofedBulletStrikes,
                        sender,
                        'not-aiming',
                        2,
                        4000
                    )
                    if confirmed then
                        WailsSessionSecurityPrivate.emitPanelLog(
                            'warning',
                            'Unaimed shot',
                            ('%s fired a weapon damage event while the server reads no free-aim (%d samples, blocked, not banned - promote once live-verified)'):format(
                                tostring(GetPlayerName(sender) or ('#' .. tostring(sender))),
                                evidenceCount
                            )
                        )
                    end
                end
            end
        end

        if enabled('Anti-Invincible V2') and damage > 0
            and type(data.hitGlobalId) == 'number' and data.hitGlobalId ~= 0
        then
            local targetPed = NetworkGetEntityFromNetworkId(data.hitGlobalId)
            local target = targetPed and targetPed ~= 0 and DoesEntityExist(targetPed)
                and IsPedAPlayer(targetPed) and validPlayer(NetworkGetEntityOwner(targetPed)) or nil
            -- The attacker fully controls data.hitGlobalId, so a cross-map spoofed damage event
            -- could otherwise frame any target as invincible. Require the sender ped to be within a
            -- generous weapon range of the target (both reads are server-authoritative). A failed
            -- read counts as not-plausible and simply does not contribute: missing a far-sniper
            -- godmode is the safe direction, false-banning an innocent target is not.
            local plausibleHit = false
            if target and senderPed and senderPed ~= 0 and DoesEntityExist(senderPed) then
                local okS, sPos = pcall(GetEntityCoords, senderPed)
                local okT, tPos = pcall(GetEntityCoords, targetPed)
                plausibleHit = okS and okT and #(sPos - tPos) <= 250.0
            end
            -- IsEntityDead is client-only (nil server-side). Server ped health is ~0-200 with
            -- 100 = dead (see readTrustedPlayerState), so alive is > 100, not > 0.
            if target and target ~= sender and plausibleHit and GetEntityHealth(targetPed) > 100
                and activeFor(target, 'Anti-Invincible V2')
                and not WailsSessionSecurityPrivate.hasActionGrant(target, 'protection')
            then
                -- This detection belongs to the target, not the attacker. Keep its thread budget
                -- behind the target's exact bypass/grant checks. Count the global total here only
                -- when no active sender-side damage lane already counted this same event.
                if aggregateRateExceeded(
                    sender,
                    'damage:invincible',
                    300,
                    not senderDamageAggregateCounted
                ) then
                    CancelEvent()
                    return
                end
                local before = GetEntityHealth(targetPed) + GetPedArmour(targetPed)
                local targetEpoch = WailsSessionSecurityPrivate.connectionEpochs[target]
                local state = invincibleShots[target]
                if not state or state.connectionEpoch ~= targetEpoch or state.ped ~= targetPed then
                    state = {
                        connectionEpoch = targetEpoch,
                        ped = targetPed,
                        sequence = 0,
                        lastCounted = 0,
                        startedAt = GetGameTimer(),
                        count = 0,
                        senders = {},
                        senderCount = 0,
                    }
                    invincibleShots[target] = state
                end
                state.sequence = state.sequence + 1
                local sequence = state.sequence
                CreateThread(function()
                    Wait(800)
                    if not activeFor(target, 'Anti-Invincible V2')
                        or WailsSessionSecurityPrivate.connectionEpochs[target] ~= targetEpoch
                        or GetPlayerName(target) == nil
                        or not DoesEntityExist(targetPed)
                        or GetEntityHealth(targetPed) <= 100
                        or WailsSessionSecurityPrivate.hasActionGrant(target, 'protection')
                    then
                        return
                    end
                    local after = GetEntityHealth(targetPed) + GetPedArmour(targetPed)
                    local now = GetGameTimer()
                    local currentState = invincibleShots[target]
                    if currentState ~= state or currentState.ped ~= targetPed
                        or sequence <= currentState.lastCounted
                    then
                        return
                    end
                    if after >= before then
                        if now < currentState.startedAt or now - currentState.startedAt > 8000 then
                            currentState.startedAt = now
                            currentState.count = 0
                            currentState.senders = {}
                            currentState.senderCount = 0
                        end
                        currentState.lastCounted = sequence
                        currentState.count = currentState.count + 1
                        -- Require the no-damage observations to come from >= 2 distinct attackers
                        -- before banning. A single griefer/spoofer - or a lone troll shooting a
                        -- legitimately safezoned player - can no longer flag anyone; a real godmode
                        -- cheater on a populated server is shot by many. `sender` is the outer
                        -- handler's authenticated source, captured by this thread closure.
                        currentState.senders = currentState.senders or {}
                        if not currentState.senders[sender] then
                            currentState.senders[sender] = true
                            currentState.senderCount = (currentState.senderCount or 0) + 1
                        end
                        if currentState.count >= 4 and currentState.senderCount >= 2 then
                            invincibleShots[target] = nil
                            ban(
                                target,
                                'Anti-Invincible V2',
                                ('Server observed four damaging events without a health/armour decrease (%d -> %d)'):format(
                                    before,
                                    after
                                )
                            )
                        end
                    else
                        invincibleShots[target] = nil
                    end
                end)
            end
        end
    end)

    local function entityRateExceeded(sender, kind, entity, limit, windowMs)
        local now = GetGameTimer()
        entityCounts[sender] = entityCounts[sender] or {}
        local state = entityCounts[sender][kind]
        if not state or now < state.startedAt or now - state.startedAt >= windowMs then
            state = { startedAt = now, entities = {} }
            entityCounts[sender][kind] = state
        end
        for index = #state.entities, 1, -1 do
            if not DoesEntityExist(state.entities[index]) then table.remove(state.entities, index) end
        end
        state.entities[#state.entities + 1] = entity
        local count = #state.entities
        if count >= limit then
            for index = 1, count do
                local spawnedEntity = state.entities[index]
                if DoesEntityExist(spawnedEntity) then DeleteEntity(spawnedEntity) end
            end
            state.entities = {}
            return true, count
        end
        return false, count
    end

    -- Player/script population (types 6/7) has a different trust model from ambient AI
    -- population (type 5). Keep the normal entity families free of the AIv2 switches so an
    -- independently enabled AI rule cannot sanitize a script entity or consume its one-shot
    -- integration provenance before the dedicated Type-5 branch has even been selected.
    local function playerScriptEntityFamilyActiveFor(sender, entityType)
        if entityType == 2 then
            return activeFor(sender, 'SpawnVehicle')
                or activeFor(sender, 'VehicleBlacklist')
                or activeFor(sender, 'VehicleWhitelist')
                or activeFor(sender, 'VehicleLimiter')
                or activeFor(sender, 'AntiThrowVehicles')
        end
        if entityType == 1 then
            return activeFor(sender, 'SpawnPed')
                or activeFor(sender, 'PedBlacklist')
                or activeFor(sender, 'PedWhitelist')
                or activeFor(sender, 'PedLimiter')
        end
        if entityType == 3 then
            return activeFor(sender, 'SpawnObject')
                or activeFor(sender, 'ObjectBlacklist')
                or activeFor(sender, 'ObjectWhitelist')
                or activeFor(sender, 'ObjectLimiter')
        end
        return entityType == 0 and activeFor(sender, 'AntiPickupSpawn')
    end

    -- A driven or occupied vehicle is never an AntiThrowVehicles candidate. Re-check every seat
    -- before each delayed velocity sample because a player can enter between entityCreating and
    -- the worker tick. An unavailable/failed seat read is inconclusive and therefore also skips
    -- enforcement instead of risking a ban from incomplete OneSync state.
    local function vehicleHasAnyOccupant(vehicle)
        for seat = -1, 31 do
            local readOk, occupant = pcall(GetPedInVehicleSeat, vehicle, seat)
            if not readOk or occupant == nil or occupant ~= 0 then return true end
        end
        return false
    end

    -- Network ownership can migrate after creation. Both AIv2 prevention and AntiThrowVehicles
    -- require current and first owner to remain bound to the same connected player. A failed or
    -- incomplete read is inconclusive and must not cancel an entity.
    local function entityRemainsAttributedToPlayer(entity, sender)
        local currentReadOk, currentOwner = pcall(NetworkGetEntityOwner, entity)
        local firstReadOk, firstOwner = pcall(NetworkGetFirstEntityOwner, entity)
        return currentReadOk and firstReadOk
            and validPlayer(currentOwner) == sender
            and currentOwner == sender
            and firstOwner == sender
    end

    local function vehicleRemainsAttributedToPlayer(vehicle, sender)
        return entityRemainsAttributedToPlayer(vehicle, sender)
    end

    local function nativeResultIsTrue(value)
        return value == true or value == 1
    end

    -- AntiThrowVehicles has two lanes carrying one meaning: an empty, player-attributed vehicle
    -- moving in a way a freshly created vehicle cannot. The delayed lane proves it across four
    -- 200ms samples and can therefore use the lower sustained bar; the creation lane sees exactly
    -- one reading and must stay clearly above it. They live in one table so the instant bar can
    -- never silently drift below the sustained one -- scripts/test-wails-security.mjs pins the
    -- relation between them, not the individual numbers.
    local releasedVehicleLimits = {
        sustainedThrowMps = 24.0,
        creationThrowMps = 50.0,
        -- WaveShield's staged-spawn radius, measured from the spawning player's own ped.
        stagedSpawnRadius = 3.0,
    }

    -- WaveShield's AIv2 vehicle path does not treat population type 5 by itself as malicious. It
    -- additionally requires the entity to have been released by a script and to have been
    -- player-owned. Preserve that stronger shape, add stable owner attribution and fail open
    -- whenever a build-specific native is unavailable. WaveShield's alternative `train` condition
    -- is deliberately omitted because an ordinary ambient train can satisfy it.
    local function hasReleasedPlayerOwnedVehicle(vehicle, sender)
        if not vehicleRemainsAttributedToPlayer(vehicle, sender) then return false end
        local markedReadOk, markedNoLongerNeeded = pcall(HasEntityBeenMarkedAsNoLongerNeeded, vehicle)
        if not markedReadOk or not nativeResultIsTrue(markedNoLongerNeeded) then return false end

        local ownedReadOk, ownedByPlayer = pcall(HasVehicleBeenOwnedByPlayer, vehicle)
        if not ownedReadOk then return false end
        if nativeResultIsTrue(ownedByPlayer) then return true, 'released-player-owned' end
        return false
    end

    -- WaveShield's second AIv2 vehicle branch, which the first port left out entirely: a released
    -- vehicle the player never owned, standing still with the engine off and unlocked doors,
    -- materializing within arm's reach of the spawner. That is the classic menu-spawn shape and is
    -- a genuinely different signature from the released-player-owned one above, which is why
    -- WaveShield keeps both. Every native read fails open, so a build missing one of them simply
    -- produces no evidence rather than a wrong verdict. Prevention-only, like its sibling.
    local function hasStagedVehicleSpawnEvidence(vehicle, sender)
        if not vehicleRemainsAttributedToPlayer(vehicle, sender) then return false end
        local markedReadOk, markedNoLongerNeeded = pcall(HasEntityBeenMarkedAsNoLongerNeeded, vehicle)
        if not markedReadOk or not nativeResultIsTrue(markedNoLongerNeeded) then return false end
        local ownedReadOk, ownedByPlayer = pcall(HasVehicleBeenOwnedByPlayer, vehicle)
        if not ownedReadOk or nativeResultIsTrue(ownedByPlayer) then return false end

        local speedOk, speed = pcall(GetEntitySpeed, vehicle)
        if not speedOk or type(speed) ~= 'number' or speed > 0.0 then return false end
        local engineOk, engineRunning = pcall(GetIsVehicleEngineRunning, vehicle)
        if not engineOk or nativeResultIsTrue(engineRunning) then return false end
        local lockOk, lockStatus = pcall(GetVehicleDoorLockStatus, vehicle)
        if not lockOk or lockStatus ~= 0 then return false end

        local senderPedOk, senderPed = pcall(GetPlayerPed, sender)
        if not senderPedOk or not senderPed or senderPed == 0 then return false end
        local vehicleCoordsOk, vehicleCoords = pcall(GetEntityCoords, vehicle)
        local senderCoordsOk, senderCoords = pcall(GetEntityCoords, senderPed)
        if not vehicleCoordsOk or not senderCoordsOk then return false end
        local distanceOk, distance = pcall(function() return #(vehicleCoords - senderCoords) end)
        if not distanceOk or type(distance) ~= 'number' then return false end
        if distance >= releasedVehicleLimits.stagedSpawnRadius then return false end
        return true, 'released-staged-at-spawner'
    end

    -- WaveShield's ped task branch contains expressly noisy fallbacks, waits inside entityCreating
    -- and even documents that it sometimes deletes legitimate peds. Wails therefore uses only the
    -- stable-owner + released marker here; the handler adds a bounded six-in-one-second threshold
    -- before cancelling. Native failure remains untouched and this branch never bans.
    local function hasPedAiV2Evidence(ped, sender)
        if not entityRemainsAttributedToPlayer(ped, sender) then return false end
        local playerReadOk, playerPed = pcall(IsPedAPlayer, ped)
        if not playerReadOk or nativeResultIsTrue(playerPed) then return false end
        local markedReadOk, markedNoLongerNeeded = pcall(HasEntityBeenMarkedAsNoLongerNeeded, ped)
        return markedReadOk and nativeResultIsTrue(markedNoLongerNeeded)
    end

    local function readAntiThrowVehicleSpeed(vehicle, sender, expectedConnectionEpoch)
        if WailsSessionSecurityPrivate.connectionEpochs[sender] ~= expectedConnectionEpoch
            or not activeFor(sender, 'AntiThrowVehicles') or not DoesEntityExist(vehicle)
            or not vehicleRemainsAttributedToPlayer(vehicle, sender)
            or vehicleHasAnyOccupant(vehicle)
        then
            return nil
        end
        local velocityReadOk, velocity = pcall(GetEntityVelocity, vehicle)
        if not velocityReadOk or velocity == nil then return nil end
        local speedReadOk, speed = pcall(function()
            return #(velocity - vector3(0.0, 0.0, 0.0))
        end)
        if not speedReadOk or type(speed) ~= 'number' or speed ~= speed
            or speed < 0 or speed >= math.huge
        then
            return nil
        end
        return speed
    end

    -- Population type 5 is a vehicle a script has released. WaveShield does not treat that alone
    -- as malicious, but it keeps three separate judgements on this lane and the first port
    -- returned before all of them: the curated model blacklist, an instant AntiThrowVehicles
    -- reading, and the two AIv2 shapes. The blacklist matters most -- spawning a vehicle and
    -- immediately marking it as no longer needed is the standard way to walk a blacklisted model
    -- past a check that only looks at population types 6/7.
    local function handleReleasedVehicleCreation(vehicle, sender, aiV2Active)
        local blacklistActive = activeFor(sender, 'VehicleBlacklist')
        local throwActive = activeFor(sender, 'AntiThrowVehicles')
        if not blacklistActive and not throwActive and not aiV2Active then return end

        local releasedOwned, releasedOwnedKind = hasReleasedPlayerOwnedVehicle(vehicle, sender)
        if releasedOwned then
            local modelReadOk, model = pcall(GetEntityModel, vehicle)
            if blacklistActive and modelReadOk and type(model) == 'number' and model ~= 0 then
                local blacklisted, blacklistedName = policyHashContains('BlackListedVehicles', model)
                if blacklisted then
                    CancelEvent()
                    return ban(sender, 'VehicleBlacklist', (
                        'Blacklisted vehicle released immediately after creation: %s'
                    ):format(tostring(blacklistedName)))
                end
            end
            -- Single-sample lane, so it carries the higher bar and the same attribution and
            -- occupancy guards as the delayed one. An empty vehicle cannot be created already
            -- travelling at this speed without something driving it from outside the game.
            if throwActive then
                local speedReadOk, speed = pcall(GetEntitySpeed, vehicle)
                if speedReadOk and type(speed) == 'number' and speed == speed
                    and speed >= releasedVehicleLimits.creationThrowMps
                    and speed < math.huge
                    and not vehicleHasAnyOccupant(vehicle)
                    and vehicleRemainsAttributedToPlayer(vehicle, sender)
                then
                    CancelEvent()
                    pcall(DeleteEntity, vehicle)
                    return ban(sender, 'AntiThrowVehicles', (
                        'Vehicle was created empty and already moving at %.2fm/s'
                    ):format(speed))
                end
            end
            if aiV2Active and DoesEntityExist(vehicle)
                and entityRemainsAttributedToPlayer(vehicle, sender)
            then
                CancelEvent()
                logPlayerDev(sender, ('blocked vehicle Type-5 AIv2 signature from source=%s evidence=%s'):format(
                    tostring(sender), tostring(releasedOwnedKind)
                ))
            end
            return
        end

        if not aiV2Active then return end
        local staged, stagedKind = hasStagedVehicleSpawnEvidence(vehicle, sender)
        -- Rebind immediately before cancellation: the reads above are an external boundary and
        -- ownership may migrate independently of this handler.
        if staged and DoesEntityExist(vehicle)
            and entityRemainsAttributedToPlayer(vehicle, sender)
        then
            CancelEvent()
            logPlayerDev(sender, ('blocked vehicle Type-5 AIv2 signature from source=%s evidence=%s'):format(
                tostring(sender), tostring(stagedKind)
            ))
        end
    end

    AddEventHandler('entityCreating', function(entity)
        if not entity or entity == 0 or not DoesEntityExist(entity) then return end
        local sender = validPlayer(NetworkGetEntityOwner(entity))
        if not sender then return end
        local entityType = GetEntityType(entity)
        local isPed = entityType == 1
        local isVehicle = entityType == 2
        local spawnVehicleAiActive = isVehicle and activeFor(sender, 'SpawnVehicleAI')
        local spawnPedAiActive = isPed and activeFor(sender, 'SpawnPedAI')
        local disableNpcPopulation = (isPed or isVehicle)
            and WailsSessionSecurityPrivate.legacyDetectionPolicy.DisableNPCPopulation == true
            and not bypassed(sender, 'DisableNPCPopulation')
        local playerScriptFamilyActive = playerScriptEntityFamilyActiveFor(sender, entityType)
        if not playerScriptFamilyActive and not spawnVehicleAiActive and not spawnPedAiActive
            and not disableNpcPopulation
        then
            return
        end
        local populationType = GetEntityPopulationType(entity)
        -- OneSync can briefly assign ambient population to a nearby player or expose an incomplete
        -- population value while entityCreating is running. Types 1-4 are ordinary gameplay
        -- population and never enter player-spawn attribution. Type 5 is isolated below for the
        -- dedicated AIv2 switches before model reads or provenance consumption; it must not leak
        -- into blacklist/whitelist/limiter decisions. Unknown/out-of-range state is inconclusive.
        if isPed or isVehicle then
            if type(populationType) ~= 'number' or populationType < 1 or populationType > 7 then return end
            if populationType <= 4 then
                if disableNpcPopulation then CancelEvent() end
                return
            end
            if populationType == 5 then
                if disableNpcPopulation then
                    CancelEvent()
                    return
                end

                -- Vehicles keep their own released-lane handler because, unlike peds, WaveShield
                -- judges more than the AIv2 switch here: a released vehicle still has to face the
                -- curated model blacklist and the instant AntiThrowVehicles reading.
                if isVehicle then
                    return handleReleasedVehicleCreation(entity, sender, spawnVehicleAiActive)
                end

                if not spawnPedAiActive then return end
                local hasAiEvidence = hasPedAiV2Evidence(entity, sender)
                local evidenceKind
                -- Do not let a migrated/inconclusive sample advance the sender's burst bucket.
                if hasAiEvidence and entityRemainsAttributedToPlayer(entity, sender) then
                    local exceeded, count = exceedsRate(sender, 'entity:ai-ped-marked', 6, 1000)
                    hasAiEvidence = exceeded
                    evidenceKind = ('released-burst-%d'):format(count)
                else
                    hasAiEvidence = false
                end
                -- Rebind immediately before cancellation: although this handler does not yield,
                -- native reads are an external boundary and ownership may migrate independently.
                if hasAiEvidence and DoesEntityExist(entity)
                    and entityRemainsAttributedToPlayer(entity, sender)
                then
                    CancelEvent()
                    logPlayerDev(sender, ('blocked ped Type-5 AIv2 signature from source=%s evidence=%s'):format(
                        tostring(sender),
                        tostring(evidenceKind)
                    ))
                end
                return
            end
            -- AIv2 is Type-5-only. With no normal player/script family active, types 6/7 must
            -- return before model sanitization and before either one-shot provenance source.
            if not playerScriptFamilyActive then return end
        end
        local firstOwner = NetworkGetFirstEntityOwner(entity)
        if firstOwner ~= sender then
            if isPed or isVehicle then return end
            CancelEvent()
            return
        end
        if isPed and IsPedAPlayer(entity) then return end

        local isPlayerOrScriptVehicle = isVehicle and (populationType == 6 or populationType == 7)
        local model = GetEntityModel(entity)
        if model == 0 and entityType ~= 0 then
            CancelEvent()
            return
        end
        -- Consume the exact one-shot installer intent independently from the broader entity grant.
        -- VehicleBlacklist uses only this resource/native/type/model proof; a generic grace cannot
        -- turn into a blacklist bypass. Current and first network owner were already bound to the
        -- same player above, so the intent is also tied to the entity attributed to that player.
        --
        -- Resolved lazily and at most once. Two different orderings need that: an entity cancelled
        -- by the aggregate guard below must not spend the intent belonging to the next legitimate
        -- spawn, and the blacklist verdict genuinely depends on the intent, so it cannot simply be
        -- moved above the guard instead. A memoized resolver satisfies both.
        local entityProvenanceState = nil
        local function resolveEntityProvenance()
            if entityProvenanceState == nil then
                entityProvenanceState = {
                    actionGrant = WailsSessionSecurityPrivate.hasActionGrant(sender, 'entity') == true,
                    installedIntent = WailsSessionSecurityPrivate.consumeInstalledEntityIntent(
                        sender, entityType, model
                    ) == true,
                }
            end
            return entityProvenanceState
        end
        local function hasInstalledEntityIntent()
            return resolveEntityProvenance().installedIntent
        end
        local function hasEntityProvenance()
            local resolved = resolveEntityProvenance()
            return resolved.actionGrant or resolved.installedIntent
        end
        local vehicleLimiterApplies = activeFor(sender, 'VehicleLimiter') and isPlayerOrScriptVehicle
        if (vehicleLimiterApplies or activeFor(sender, 'VehicleBlacklist')
            or activeFor(sender, 'VehicleWhitelist') or activeFor(sender, 'PedLimiter')
            or activeFor(sender, 'PedBlacklist') or activeFor(sender, 'PedWhitelist')
            or activeFor(sender, 'ObjectLimiter') or activeFor(sender, 'ObjectBlacklist')
            or activeFor(sender, 'ObjectWhitelist') or activeFor(sender, 'SpawnVehicle')
            or activeFor(sender, 'SpawnPed') or activeFor(sender, 'SpawnObject'))
            and aggregateRateExceeded(sender, 'entity', 240)
        then
            CancelEvent()
            return
        end

        if entityType == 0 and activeFor(sender, 'AntiPickupSpawn') then
            CancelEvent()
            return ban(sender, 'AntiPickupSpawn', 'Requested a network pickup: ' .. tostring(model))
        end

        if entityType == 2 then
            local vehicleBlacklisted, blacklistedVehicle = policyHashContains('BlackListedVehicles', model)
            local vehicleAllowed = policyHashContains('WhiteListedVehicles', model)
            -- A population vehicle can be network-owned by a nearby player without that player
            -- having created it. Network ownership alone is therefore not ban attribution.
            -- Only population types 6/7 enter the player/script-created blacklist path; ambient
            -- types 1-5 remain untouched by VehicleBlacklist even when their model is listed.
            if activeFor(sender, 'VehicleBlacklist') and vehicleBlacklisted and isPlayerOrScriptVehicle then
                CancelEvent()
                if hasInstalledEntityIntent() then return end
                return ban(sender, 'VehicleBlacklist', 'Blacklisted vehicle: ' .. tostring(blacklistedVehicle))
            end
            if activeFor(sender, 'VehicleWhitelist') and not vehicleAllowed then
                CancelEvent()
                return ban(sender, 'VehicleWhitelist', 'Vehicle was not present in the legacy whitelist: ' .. tostring(model))
            end
            -- VehicleLimiter is a player/script spawn-rate rule. Ambient population types 1-5 may
            -- be assigned to a nearby network owner but are never added to that player's counter.
            if vehicleLimiterApplies then
                local exceeded, count = entityRateExceeded(
                    sender,
                    'vehicle',
                    entity,
                    policyNumber('VehiclesLimitIn5Seconds'),
                    policyNumber('VehicleWindowMs')
                )
                if exceeded then
                    CancelEvent()
                    return ban(sender, 'VehicleLimiter', ('Created %d vehicles in five seconds'):format(count))
                end
            end
            if activeFor(sender, 'AntiThrowVehicles') and vehicleRemainsAttributedToPlayer(entity, sender)
                and not vehicleHasAnyOccupant(entity)
            then
                local senderConnectionEpoch = WailsSessionSecurityPrivate.connectionEpochs[sender]
                if type(senderConnectionEpoch) == 'number' then
                    CreateThread(function()
                        local speeds = {}
                        for sample = 1, 4 do
                            local speed = readAntiThrowVehicleSpeed(
                                entity,
                                sender,
                                senderConnectionEpoch
                            )
                            if speed == nil then return end
                            speeds[sample] = speed
                            if sample < 4 then Wait(200) end
                        end

                        local firstGain = speeds[2] - speeds[1]
                        local secondGain = speeds[3] - speeds[2]
                        local thirdGain = speeds[4] - speeds[3]
                        -- Ordinary momentum after a player exits is safe. A clear slowdown at any
                        -- point disproves sustained acceleration, while small positive corrections
                        -- remain below the repeated-gain threshold.
                        if firstGain <= -3.0 or secondGain <= -3.0 or thirdGain <= -3.0 then return end
                        local repeatedSignificantAcceleration =
                            (firstGain >= 4.0 and secondGain >= 4.0)
                            or (secondGain >= 4.0 and thirdGain >= 4.0)
                        local totalGain = speeds[4] - speeds[1]
                        if repeatedSignificantAcceleration and totalGain >= 10.0
                            and speeds[4] >= releasedVehicleLimits.sustainedThrowMps
                            and WailsSessionSecurityPrivate.connectionEpochs[sender]
                                == senderConnectionEpoch
                            and activeFor(sender, 'AntiThrowVehicles')
                            and DoesEntityExist(entity)
                            and vehicleRemainsAttributedToPlayer(entity, sender)
                            and not vehicleHasAnyOccupant(entity)
                        then
                            DeleteEntity(entity)
                            ban(sender, 'AntiThrowVehicles', (
                                'Empty attributed vehicle repeatedly accelerated %.2fm/s -> %.2fm/s'
                            ):format(
                                speeds[1],
                                speeds[4]
                            ))
                        end
                    end)
                end
            end
            if activeFor(sender, 'SpawnVehicle') and (populationType == 6 or populationType == 7)
                and not hasEntityProvenance()
            then
                CancelEvent()
                return ban(sender, 'SpawnVehicle', 'Created an unattributed player-owned vehicle: ' .. tostring(model))
            end
            if WailsSessionSecurityPrivate.legacyDetectionPolicy.LogVehicleSpawnsToConsole == true then
                logDev(('legacy vehicle model=%s source=%s'):format(tostring(model), tostring(sender)))
            end
        elseif entityType == 1 then
            local pedBlacklisted, blacklistedPed = policyHashContains('BlackListedPeds', model)
            local pedAllowed = policyHashContains('WhiteListedPeds', model)
            if activeFor(sender, 'PedBlacklist') and pedBlacklisted and not pedAllowed then
                CancelEvent()
                return ban(sender, 'PedBlacklist', 'Blacklisted ped: ' .. tostring(blacklistedPed))
            end
            if activeFor(sender, 'PedWhitelist') and not pedAllowed then
                CancelEvent()
                return ban(sender, 'PedWhitelist', 'Ped was not present in the legacy whitelist: ' .. tostring(model))
            end
            if activeFor(sender, 'PedLimiter') then
                local exceeded, count = entityRateExceeded(
                    sender,
                    'ped',
                    entity,
                    policyNumber('PedsLimitIn5Seconds'),
                    policyNumber('PedWindowMs')
                )
                if exceeded then
                    CancelEvent()
                    return ban(sender, 'PedLimiter', ('Created %d peds in five seconds'):format(count))
                end
            end
            if activeFor(sender, 'SpawnPed') and (populationType == 6 or populationType == 7)
                and not hasEntityProvenance()
            then
                CancelEvent()
                return ban(sender, 'SpawnPed', 'Created an unattributed player-owned ped: ' .. tostring(model))
            end
            if WailsSessionSecurityPrivate.legacyDetectionPolicy.LogPedSpawnsToConsole == true then
                logDev(('legacy ped model=%s source=%s'):format(tostring(model), tostring(sender)))
            end
        elseif entityType == 3 then
            local objectBlacklisted, blacklistedObject = policyHashContains('BlackListedObjects', model)
            local objectAllowed = policyHashContains('WhiteListedObjects', model)
            if activeFor(sender, 'ObjectBlacklist') and objectBlacklisted and not objectAllowed then
                CancelEvent()
                return ban(sender, 'ObjectBlacklist', 'Blacklisted object: ' .. tostring(blacklistedObject))
            end
            if activeFor(sender, 'ObjectWhitelist') and not objectAllowed then
                CancelEvent()
                return ban(sender, 'ObjectWhitelist', 'Object was not present in the legacy whitelist: ' .. tostring(model))
            end
            if activeFor(sender, 'ObjectLimiter') then
                local exceeded, count = entityRateExceeded(
                    sender,
                    'object',
                    entity,
                    policyNumber('ObjectsLimitIn5Seconds'),
                    policyNumber('ObjectWindowMs')
                )
                if exceeded then
                    CancelEvent()
                    return ban(sender, 'ObjectLimiter', ('Created %d objects in five seconds'):format(count))
                end
            end
            if activeFor(sender, 'SpawnObject') and not hasEntityProvenance() then
                CancelEvent()
                return ban(sender, 'SpawnObject', ('Created an unattributed player-owned object: %s'):format(
                    tostring(model)
                ))
            end
            if WailsSessionSecurityPrivate.legacyDetectionPolicy.LogObjectSpawnsToConsole == true then
                logDev(('legacy object model=%s source=%s'):format(tostring(model), tostring(sender)))
            end
        end
    end)

    AddEventHandler('startNetworkSyncedSceneEvent', function(sender, data)
        if type(data) ~= 'table' then return end
        sender = validPlayer(sender)
        if not sender or not activeFor(sender, 'AntiRequestControl') then return end
        local pedEntities = data.pedEntities
        if type(pedEntities) ~= 'table' or #pedEntities ~= 1 then return end
        local firstPed = pedEntities[1]
        if type(firstPed) ~= 'table' then return end
        local animation = tonumber(firstPed.animPartialHash) or 0
        local camera = tonumber(data.cameraAnimHash) or 0
        local exactBlacklistedAnimation = requestControlAnimHashes[animation] == true
        local broadAnimationRange = (animation >= 134200000 and animation <= 134500000)
            or (animation >= 2148000000 and animation <= 2159000000)
            or (animation >= 1048000 and animation <= 1051000)
        local exactBlacklistedCamera = requestControlCameraHashes[camera] == true
        local broadCameraRange = camera >= 444598000 and camera <= 444599000
        if exactBlacklistedAnimation or broadAnimationRange
            or exactBlacklistedCamera or broadCameraRange
        then
            CancelEvent()
            return ban(sender, 'AntiRequestControl', ('Blacklisted synced scene animation=%s camera=%s'):format(
                tostring(animation), tostring(camera)
            ))
        end

        local attachBone = tonumber(data.attachEntityBone)
        local rate = tonumber(data.rate) or 0
        if rate >= 1 and data.hasAttachEntity == true and (attachBone == 24 or attachBone == 28)
            and camera > 0
        then
            CancelEvent()
            return
        end

        -- The aggregate guard bounds work under a flood, so it must never run before the two
        -- deterministic signature judgements above. Filling this bucket with benign synced scenes
        -- would otherwise buy permanent immunity from the blacklisted-animation ban for the rest
        -- of the window: every later event, cheat signature included, would only be cancelled.
        -- Both checks above are constant-time table lookups and range compares, so evaluating
        -- them first costs nothing even while a flood is in progress.
        if aggregateRateExceeded(sender, 'control-request', 60) then
            CancelEvent()
            return
        end

        local objectId = tonumber(firstPed.objectId)
        if objectId then
            local entity = NetworkGetEntityFromNetworkId(objectId)
            if entity and entity ~= 0 and DoesEntityExist(entity) and NetworkGetEntityOwner(entity) ~= sender then
                local entityType = GetEntityType(entity)
                if entityType ~= 1 and entityType ~= 2 then return end
                local exceeded, count = exceedsRate(sender, 'request-control', 3, 5000)
                if exceeded then
                    CancelEvent()
                    -- Current network ownership can migrate during legitimate synchronized
                    -- scenes. It is sufficient to prevent and diagnose repeated foreign-control
                    -- requests, but it is not creator/malice evidence for a permanent ban.
                    logPlayerDev(sender, ('blocked %d repeated foreign-owner synced-scene requests'):format(count))
                    return
                end
            end
        end
    end)

    local function handleSoundExploit(sender, data)
        sender = validPlayer(sender)
        if not sender or not activeFor(sender, 'AntiSoundExploits') or type(data) ~= 'table' then return end
        if aggregateRateExceeded(sender, 'sound', 180) then
            CancelEvent()
            return
        end
        local now = GetGameTimer()
        local signature = table.concat({
            tostring(data.soundId),
            tostring(data.networkId),
            tostring(data.nameHash),
            tostring(data.entityNetId),
        }, ':')
        local previous = soundDedup[sender]
        if previous and previous.signature == signature
            and WailsSessionSecurityPrivate.timerElapsed(now, previous.at) <= 75
        then
            return
        end
        soundDedup[sender] = { signature = signature, at = now }
        local exceeded, count = exceedsRate(sender, 'sound', 20, 5000)
        if exceeded then
            CancelEvent()
            ban(sender, 'AntiSoundExploits', ('Created %d networked sounds in five seconds'):format(count))
        end
    end
    AddEventHandler('startNetworkedSoundEvent', handleSoundExploit)
    AddEventHandler('playSoundEvent', handleSoundExploit)

    local function handleBombVehicle(sender, data)
        sender = validPlayer(sender)
        if not sender or not activeFor(sender, 'AntiBombVehicles') then return end
        if WailsSessionSecurityPrivate.hasActionGrant(sender, 'entity') then return end
        CancelEvent()
        local exceeded, count = exceedsRate(sender, 'bomb-vehicle', 2, 5000)
        if exceeded then
            ban(sender, 'AntiBombVehicles', ('Repeated vehicle phone-explosion request %d times'):format(count))
        end
    end
    AddEventHandler('requestPhoneExplosionEvent', handleBombVehicle)
    AddEventHandler('WS_wails_requestPhoneExplosionEvent', handleBombVehicle)

    local function handleRagdollExploit(sender, data)
        sender = validPlayer(sender)
        if not sender or not activeFor(sender, 'AntiRagdollExploit') then return end
        if WailsSessionSecurityPrivate.hasActionGrant(sender, 'entity') then return end
        CancelEvent()
        local exceeded, count = exceedsRate(sender, 'ragdoll-request', 2, 5000)
        if exceeded then
            ban(sender, 'AntiRagdollExploit', ('Repeated remote ragdoll request %d times'):format(count))
        end
    end
    AddEventHandler('ragdollRequestEvent', handleRagdollExploit)
    AddEventHandler('WS_wails_ragdollRequestEvent', handleRagdollExploit)

    local function handleEntityStateChange(sender, data)
        if type(data) ~= 'table' or data.stateChangeName ~= 'SetExclusiveDriver'
        then
            return
        end
        sender = validPlayer(sender)
        if not sender or not activeFor(sender, 'AntiRequestControl') then return end
        if WailsSessionSecurityPrivate.hasActionGrant(sender, 'entity') then return end
        CancelEvent()
        local exceeded, count = exceedsRate(sender, 'exclusive-driver', 2, 5000)
        if exceeded then
            ban(sender, 'AntiRequestControl', ('Repeated exclusive-driver state change %d times'):format(count))
        end
    end
    AddEventHandler('scriptEntityStateChangeEvent', handleEntityStateChange)
    AddEventHandler('WS_wails_scriptEntityStateChangeEvent', handleEntityStateChange)

    local function checkChatCrashPayload(sender, message)
        if type(message) ~= 'string' then return end
        sender = validPlayer(sender)
        if not sender or not activeFor(sender, 'ChatCrashPayload') then return end
        local lowered = string.lower(message)
        local fragments = WailsSessionSecurityPrivate.legacyDetectionPolicy.ChatPayloadFragments
        if type(fragments) ~= 'table' or #fragments == 0 then fragments = { '<', 'img', 'src' } end
        for index = 1, #fragments do
            if not lowered:find(string.lower(fragments[index]), 1, true) then return end
        end
        CancelEvent()
        ban(sender, 'ChatCrashPayload', 'Legacy chat crash/XSS payload was blocked')
    end
    AddEventHandler('chatMessage', function(sender, _, message)
        checkChatCrashPayload(sender, message)
    end)
    RegisterNetEvent('3dme:shareDisplay')
    AddEventHandler('3dme:shareDisplay', function(message)
        checkChatCrashPayload(source, message)
    end)

    AddEventHandler('playerDropped', function(reason)
        local src = tonumber(source)
        if not src then return end
        local snapshot = dropSnapshots[src]
        if detectionConfig.SuspiciousDropReason == true
            and type(reason) == 'string'
        then
            local suspicious = false
            local loweredReason = string.lower(reason)
            local suspiciousReasons = WailsSessionSecurityPrivate.legacyDetectionPolicy.SuspiciousDropReasons
            if type(suspiciousReasons) == 'table' then
                for index = 1, #suspiciousReasons do
                    local candidate = string.lower(suspiciousReasons[index])
                    if #candidate > 0 and loweredReason:find(candidate, 1, true) then
                        suspicious = true
                        break
                    end
                end
            end
            if suspicious and snapshot and snapshot.suspiciousDropBypass ~= true then
                WailsSessionSecurityPrivate.stageDisconnectedBan(
                    snapshot,
                    'SuspiciousDropReason',
                    'Legacy malicious disconnect reason: ' .. reason
                )
            end
        end
        dropSnapshots[src] = nil
        clearPlayerState(src)
    end)
end)()
