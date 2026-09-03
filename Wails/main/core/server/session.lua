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
    -- may consume one, three per rolling minute is far above any legitimate skin flow, and the TTL
    -- covers the detector's own two-sample confirmation (a transition is observed, then re-checked
    -- up to 5s later) without leaving a standing exemption.
    clientAppearanceWitnesses = {},
    clientAppearanceWitnessTtlMs = 9000,
    clientAppearanceWitnessBudget = 3,
    clientAppearanceWitnessWindowMs = 60000,
    -- Client-observed NUI focus witnesses. Third instance of the construction above and for the
    -- identical structural reason: `SetNuiFocus` exists only in the client VM, so shared.lua's
    -- server-side wrapper never sees it and no `ui` action window can ever be issued for a menu.
    -- Without this, AntiNuiFocus would report every inventory, phone and shop a framework opens.
    -- Only the AntiNuiFocus lane may consume one, and only a SetNuiFocus that actually TAKES focus
    -- records one - the release call is filtered in shared.lua's predicate, so closing a menu
    -- cannot mint a credit for the next one.
    --
    -- Bounds differ from the two above in one direction on purpose: menus are opened far more often
    -- than a player changes skin or gets teleported, so a three-per-minute budget would ban an
    -- ordinary player rather than a cheater. Twelve is still a hard cap - a forged witness before
    -- each menu exhausts it and the lane adjudicates normally again - while sitting far above any
    -- realistic play pattern. The TTL covers the detector's own two-sample confirmation plus the
    -- worker's ~2s cadence, so the observation always has time to arrive before the report does.
    clientNuiFocusWitnesses = {},
    clientNuiFocusWitnessTtlMs = 12000,
    clientNuiFocusWitnessBudget = 12,
    clientNuiFocusWitnessWindowMs = 60000,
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
        AntiNuiFocus = { ui = true },
        AntiLuaMenu = { ui = true }, AntiVoiceExploits = { voice = true },
        AimBot = { camera = true }, SilentAim = { camera = true, weapon = true },
        ExplosiveBullets = { weapon = true }, AntiNoRecoil = { weapon = true },
        AntiAmmoCheating = { weapon = true }, InfiniteAmmo = { weapon = true }, AntiNoReload = { weapon = true },
        AntiWeaponDamagesModifier = { weapon = true }, AntiWeaponComponentModifier = { weapon = true },
        AntiWeaponSpawner = { weapon = true }, AntiSpoofedBullets = { weapon = true },
        AntiSpeedModifier = { vehicle = true }, AntiHandlingModifier = { vehicle = true },
        AntiVehicleRepair = { vehicle = true }, AntiVehicleFuel = { vehicle = true },
        AntiVehicleParachute = { vehicle = true }, AntiBulletproofTires = { vehicle = true },
        AntiRainbowVehicle = { vehicle = true, appearance = true },
        AntiVehicleGodmode = { vehicle = true, protection = true },
        AntiAmmoGive = { weapon = true }, AntiKill = { weapon = true },
        AntiAttachVehicles = { entity = true }, Magneto = { entity = true },
        AntiSpawnIsolatedVehicles = { entity = true },
    },
    installedActionNativeCategories = {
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
        GiveWeaponToPed = 'weapon', RemoveAllPedWeapons = 'weapon', RemoveWeaponFromPed = 'weapon',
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
        SetNuiFocus = 'ui',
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
        ModifyVehicleTopSpeed = { detection = 'AntiSpeedModifier', group = 'top-speed', mode = 'speed-modifier', scope = 'vehicle' },
        SetVehicleEnginePowerMultiplier = { detection = 'AntiSpeedModifier', group = 'engine-power', mode = 'speed-modifier', scope = 'vehicle' },
        SetVehicleCheatPowerIncrease = { detection = 'AntiSpeedModifier', group = 'cheat-power', mode = 'speed-modifier', scope = 'vehicle' },
        SetVehicleEngineTorqueMultiplier = { detection = 'AntiHandlingModifier', group = 'engine-torque', mode = 'speed-modifier', scope = 'vehicle' },
        SetVehicleGravityAmount = { detection = 'AntiHandlingModifier', group = 'gravity', mode = 'gravity', scope = 'vehicle' },
        SetVehicleHandlingFloat = { detection = 'AntiHandlingModifier', group = 'handling-float', mode = 'always', scope = 'vehicle' },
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
                print(('[Wails] Blocked net game event %s for %s.'):format(rule.name, rule.detection))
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
    local delta = WailsSessionSecurityPrivate.timerDelta(later, earlier)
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
                if plan.lookup[key] ~= true then plan = nil end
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
        LogOnConnect = true,
        LogOnDisconnect = true,
        AntiVPN = true,
        AntiXSSInjections = true,
        AntiConnectionDupe = true,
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
    -- 2026-08-30. Deploy order must be resource first, Panel second; this range is what makes a
    -- mistake there survivable instead of fatal.
    if seen < 16 or seen > 21 then return nil end
    if clean.AutoClientLoader == nil then clean.AutoClientLoader = false end
    -- Additive staff switches. An older Panel omits them, so they default here rather than failing
    -- the snapshot: absent means "diagnostics off, updates on", which is the shipped behaviour.
    if clean.DevMode == nil then clean.DevMode = false end
    if clean.AutoUpdate == nil then clean.AutoUpdate = true end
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
    }
    -- Additive keys. This contract is otherwise exact, and during the rollout of an additive field
    -- a newer Resource routinely receives one snapshot from the previous Panel: it carries every
    -- established field but not the new one. Treat exactly that omission as the safe disabled
    -- value. Unknown keys and every other missing field remain fail-closed. BlackListedAnimations
    -- was the first; the set exists because hardcoding a single name meant the second one could
    -- not be added without breaking the first server that was mid-rollout.
    local additiveKeys = { BlackListedAnimations = true, AllowedPedModels = true }
    local absentAdditiveKeys = 0
    for key in pairs(additiveKeys) do
        if rawget(policy, key) == nil then absentAdditiveKeys = absentAdditiveKeys + 1 end
    end
    local clean, seen = {}, 0
    for key, value in pairs(policy) do
        local expected = schema[key]
        if not expected then return nil end
        if expected == 'boolean' then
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
        if clean[key] == nil then clean[key] = {} end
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
local clientLiveState = {} -- [playerSrc] = display-only client telemetry; never used for detections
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
    if nativeName ~= 'GiveWeaponToPed' and nativeName ~= 'RemoveWeaponFromPed'
        and nativeName ~= 'RemoveAllPedWeapons'
    then
        return false
    end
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
function WailsSessionSecurityPrivate.pushResourceCatalog(target)
    if not target or not sessionTokens[target] then return false end
    TriggerClientEvent(
        'wails:resource-catalog:update',
        target,
        sessionTokens[target],
        WailsSessionSecurityPrivate.buildStartedResourceCatalog()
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
-- NUI focus counterpart of the two pairs above. Kept as its own pair for the same reason they are
-- kept apart: the three categories must not be able to spend each other's budget, and this one has
-- a deliberately larger budget that must not leak into the movement or appearance lanes.
function WailsSessionSecurityPrivate.recordClientNuiFocusWitness(target, originResource)
    local epoch = WailsSessionSecurityPrivate.connectionEpochs[target]
    if epoch == nil then return false end
    local now = GetGameTimer()
    local state = WailsSessionSecurityPrivate.clientNuiFocusWitnesses[target]
    if type(state) ~= 'table' or state.connectionEpoch ~= epoch
        or WailsSessionSecurityPrivate.timerElapsed(now, state.windowStartedAt)
            >= WailsSessionSecurityPrivate.clientNuiFocusWitnessWindowMs
    then
        state = { connectionEpoch = epoch, windowStartedAt = now, spent = 0 }
        WailsSessionSecurityPrivate.clientNuiFocusWitnesses[target] = state
    end
    state.expiresAt = (now + WailsSessionSecurityPrivate.clientNuiFocusWitnessTtlMs)
        % WailsSessionSecurityPrivate.timerModulus
    state.resource = type(originResource) == 'string' and originResource:sub(1, 128) or nil
    return true
end
function WailsSessionSecurityPrivate.consumeClientNuiFocusWitness(target)
    local function refuse(reason)
        logPlayerDev(target, 'nui focus witness refused: ' .. reason)
        return false
    end
    local state = WailsSessionSecurityPrivate.clientNuiFocusWitnesses[target]
    if type(state) ~= 'table'
        or state.connectionEpoch ~= WailsSessionSecurityPrivate.connectionEpochs[target]
        or type(state.expiresAt) ~= 'number'
    then
        return refuse('none recorded (the resource taking NUI focus is not shared-instrumented, is on IgnoredScripts/wails_ignore, or is an encrypted .fxap resource)')
    end
    local now = GetGameTimer()
    if WailsSessionSecurityPrivate.timerReached(now, state.expiresAt) then
        state.expiresAt = nil
        return refuse(('expired after %dms TTL'):format(
            WailsSessionSecurityPrivate.clientNuiFocusWitnessTtlMs
        ))
    end
    if type(state.resource) == 'string'
        and not WailsSessionSecurityPrivate.isInstalledIntegrationResource(state.resource)
    then
        state.expiresAt = nil
        return refuse('observing resource ' .. tostring(state.resource) .. ' is no longer instrumented')
    end
    if WailsSessionSecurityPrivate.timerElapsed(now, state.windowStartedAt)
        >= WailsSessionSecurityPrivate.clientNuiFocusWitnessWindowMs
    then
        state.windowStartedAt = now
        state.spent = 0
    end
    if state.spent >= WailsSessionSecurityPrivate.clientNuiFocusWitnessBudget then
        state.expiresAt = nil
        return refuse(('budget exhausted (%d per %dms)'):format(
            WailsSessionSecurityPrivate.clientNuiFocusWitnessBudget,
            WailsSessionSecurityPrivate.clientNuiFocusWitnessWindowMs
        ))
    end
    state.spent = state.spent + 1
    state.expiresAt = nil
    logPlayerDev(target, ('nui focus witness consumed (%d/%d in window, from %s)'):format(
        state.spent,
        WailsSessionSecurityPrivate.clientNuiFocusWitnessBudget,
        tostring(state.resource or 'unknown')
    ))
    return true
end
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
local function logPlayerDev(src, msg) logDev(msg); pushPlayerDevLog(src, 'dev', msg) end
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
