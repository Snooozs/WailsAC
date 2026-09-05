const SERVER_PREVENTION_DETECTIONS = new Set([
  "AntiClearTasks", "AntiWeaponSpawner", "GiveWeapon", "AntiRemoveWeapons", "ProjectileWhitelist",
  "ProjectileLimiter", "ExplosionBlacklist", "InvisibleExplosion", "InaudibleExplosion",
  "ExplosionLimiter", "SpawnExplosion", "ParticleWhitelist", "AttachedParticle", "ParticleScale",
  "SpawnParticle", "AntiKill", "AntiSuperPunch", "AntiSpoofedBullets", "Anti-Invincible V2",
  "AntiPickupSpawn", "VehicleBlacklist", "VehicleWhitelist", "VehicleLimiter", "SpawnVehicle",
  "PedBlacklist", "PedWhitelist", "PedLimiter", "SpawnPed", "ObjectBlacklist", "ObjectWhitelist",
  "ObjectLimiter", "SpawnObject", "AntiRequestControl", "AntiSoundExploits", "AntiRagdollExploit",
  "AntiBombVehicles",
]);
const detection = (target) => ({
  status: "ported",
  kind: "detection",
  target,
  effect: SERVER_PREVENTION_DETECTIONS.has(target) ? "cancel-and-ban" : "report-and-ban",
  authority: SERVER_PREVENTION_DETECTIONS.has(target) ? "server-authoritative" : "client-correlated",
  bypass: "Wails.Bypass-gameplay-only",
});
const policy = (target) => ({ status: "ported", kind: "policy", target, effect: "config-only" });
const setting = (target) => ({ status: "retained", kind: "setting", target, effect: "config-only" });
const replaced = (target) => ({ status: "replaced", kind: "security", target, effect: "always-on" });
const retired = (target) => ({ status: "retired", kind: "dead-code", target, effect: "none" });

// Frozen from WaveShield_Panel_v2/config/defaultConfig.json. Keeping this separate from the
// migration matrix prevents a supplemental runtime key from silently replacing a real Panel key
// while the total count happens to stay unchanged.
export const LEGACY_PANEL_V2_DEFAULT_KEYS = Object.freeze(`
E1 E2 E3 E4 E5 E6 AntiRedEngine AntiLuaMenu AntiTeleport AntiNoClip AntiFreeCam AntiSpeedHack
AntiNoRagdoll AntiSpectate AntiInvisible AntiSuperJump AntiInfiniteStamina AntiPedModelChange
AntiNightVisions AntiAFKBypass AntiBlips AntiInputBox AntiInfiniteRefill ClientReviveEvent
AntiOverrideHealthStats AntiInvincible AntiNoCombatDamages AntiTriggerClientEvent AntiTriggerServerEvent
AntiTriggerServerEventAI AntiTriggerClientEventAI AntiResourceStop AntiResourceInjection AntiClearTasks
AntiDevTools IgnoredEvents AntiAimBot AntiWeaponSpawner AddonWeapons AntiGiveWeapons AntiRemoveWeapons
AntiSpoofedBullets AntiKill EnableWeaponsBlackList BlackListedWeapons AntiWeaponComponentModifier
AntiWeaponDamagesModifier AntiAmmoCheating AntiInfiniteAmmo AntiNoReload AntiExplosiveBullets AntiSuperPunch
AntiHitboxModifier AntiNoRecoil EnableProjectilesWhiteList WhiteListedProjectiles EnableProjectilesLimiter
ProjectilesLimitIn5Seconds LogProjectileSpawnsToConsole EnableVehiclesAI EnableVehiclesAIv2
AntiSpawnIsolatedVehicles EnableVehiclesBlackList EnableObjectsBlackList EnablePedsBlackList BlackListedPeds
BlackListedObjects BlackListedVehicles DeleteVehicleOnDestroy AntiThrowVehicles EnableVehiclesLimiter
AntiDeleteVehicles VehiclesLimitIn5Seconds LogVehicleSpawnsToConsole NoCarKill AntiTeleportInVehicle
AntiSpeedModifier AntiHandlingModifier AntiVehicleDamagesModifier EnablePedsAI EnablePedsAIv2
DisableNPCPopulation EnablePedsWhiteList WhiteListedPeds EnablePedsLimiter PedsLimitIn5Seconds
LogPedSpawnsToConsole AntiVehiclePlateChanger EnableObjectsAI EnableObjectsWhiteList WhiteListedObjects
AntiPickupSpawn EnableObjectsLimiter ObjectsLimitIn5Seconds LogObjectSpawnsToConsole EnableExplosionsAI
EnableParticlesAI EnableExplosionsBlackList BlackListedExplosions DetectInvisibleExplosions
DetectInaudibleExplosions EnableExplosionsLimiter ExplosionsLimitIn5Seconds CancelAllExplosions CancelAllFires
LogExplosionSpawnsToConsole EnableParticlesWhiteList WhiteListedParticles DetectParticlesAttachedToEntity
MaxParticleScale LogParticleSpawnsToConsole BlockAllLuaModMenus AntiRequestControl AntiSoundExploits
AntiRagdollExploit AntiBombVehicles DisableAimBot AntiUnisolatedInjection AntiMagneto AntiAttachVehicles
AntiSilentAim EnableDiscordLogs ShowIpAddress MainWebhook EntitiesWebhook ExplosionsWebhook WeaponsWebhook
UnbansWebhook ConnectionsWebhook ScreenshotsWebhook CommunityLogsWebhook EnableBans EnableScreenShots
EnableGameplayRecord BanDuration BanIpAddress BanMessage LogBansToConsole LogUnbansToDiscord
LogConnectionsToDiscord LogConnectionsToConsole LogOnConnect LogOnDisconnect AntiVPN AntiXSSInjections
AntiConnectionDupe RequireDiscord RequireAlphanumericName EnableAntiBackdoors StopServerWhenDetected
CommandPrefix IgnoredScripts
`.trim().split(/\s+/));

export const LEGACY_RUNTIME_SUPPLEMENTAL_KEYS = Object.freeze([
  "AntiInvincibleV2", "AntiTriggerExportAI", "AntiSpoofer", "AntiVoiceExploits",
  "EnableVehiclesWhiteList", "WhiteListedVehicles", "IgnoredExecutionPatterns",
  "DisableBypassesForAdmins", "MaxThreatScore",
]);

export const LEGACY_CONFIG_MATRIX = Object.freeze({
  // The E1-E6 cursor-warp family was removed entirely (2026-08-31, owner decision). E1 and E5 had
  // already been dead branches inherited from WaveShield V4; the four live ones are gone with them,
  // so the whole family is retired rather than mapped to a detection.
  E1: retired("E1-E6 executor cursor family removed"),
  E2: retired("E1-E6 executor cursor family removed"),
  E3: retired("E1-E6 executor cursor family removed"),
  E4: retired("E1-E6 executor cursor family removed"),
  E5: retired("E1-E6 executor cursor family removed"),
  E6: retired("E1-E6 executor cursor family removed"),
  AntiRedEngine: replaced("SuspiciousDropReason poppedRuntime disconnect marker"),
  AntiLuaMenu: detection("AntiLuaMenu"), AntiTeleport: detection("Teleport"),
  AntiNoClip: detection("NoClip"), AntiFreeCam: detection("AntiFreeCam"),
  AntiSpeedHack: detection("SpeedHack"), AntiNoRagdoll: detection("AntiNoRagdoll"),
  AntiSpectate: detection("AntiSpectate"), AntiInvisible: detection("Invisible"),
  AntiSuperJump: detection("AntiSuperJump"), AntiInfiniteStamina: detection("AntiInfiniteStamina"),
  AntiPedModelChange: detection("AntiPedModelChange"), AntiNightVisions: detection("AntiNightVisions"),
  AntiAFKBypass: detection("AntiAFKBypass"), AntiBlips: retired("unused by WaveShield V4 runtime"),
  AntiInputBox: detection("AntiInputBox"),
  AntiInfiniteRefill: detection("AntiInfiniteRefill"),
  ClientReviveEvent: policy("ClientReviveEvent"),
  AntiOverrideHealthStats: detection("AntiOverrideHealthStats"), AntiInvincible: detection("AntiInvincible"),
  AntiInvincibleV2: detection("Anti-Invincible V2"), AntiNoCombatDamages: detection("AntiNoCombatDamages"),
  AntiTriggerClientEvent: replaced("always-on source-checked client event boundary"),
  AntiTriggerServerEvent: replaced("authenticated secure-transport event boundary"),
  AntiTriggerServerEventAI: replaced("authenticated Wails carrier plus permanent installed-resource handler intents"),
  AntiTriggerClientEventAI: replaced("source-checked Wails and installed-resource client net callbacks"),
  AntiTriggerExportAI: replaced("fused chunk and private closure boundaries"),
  AntiResourceStop: detection("AntiResourceStop"), AntiResourceInjection: detection("AntiResourceInjection"),
  AntiClearTasks: detection("AntiClearTasks"), AntiDevTools: detection("AntiDevTools"),
  AntiSpoofer: replaced("server identifier corroboration and ban-evasion enforcement"),
  AntiVoiceExploits: detection("AntiVoiceExploits"),
  IgnoredEvents: policy("IgnoredEvents"),

  AntiAimBot: detection("AimBot"), AntiWeaponSpawner: detection("AntiWeaponSpawner"),
  AddonWeapons: policy("AddonWeapons"), AntiGiveWeapons: detection("GiveWeapon"),
  AntiRemoveWeapons: detection("AntiRemoveWeapons"), AntiSpoofedBullets: detection("AntiSpoofedBullets"),
  AntiKill: detection("AntiKill"), EnableWeaponsBlackList: detection("WeaponBlacklist"),
  BlackListedWeapons: policy("BlackListedWeapons"), AntiWeaponComponentModifier: detection("AntiWeaponComponentModifier"),
  AntiWeaponDamagesModifier: detection("AntiWeaponDamagesModifier"), AntiAmmoCheating: detection("AntiAmmoCheating"),
  AntiInfiniteAmmo: detection("InfiniteAmmo"), AntiNoReload: detection("AntiNoReload"),
  AntiExplosiveBullets: detection("ExplosiveBullets"), AntiSuperPunch: detection("AntiSuperPunch"),
  AntiHitboxModifier: detection("AntiHitboxModifier"), AntiNoRecoil: detection("AntiNoRecoil"),
  EnableProjectilesWhiteList: detection("ProjectileWhitelist"), WhiteListedProjectiles: policy("WhiteListedProjectiles"),
  EnableProjectilesLimiter: detection("ProjectileLimiter"), ProjectilesLimitIn5Seconds: policy("ProjectilesLimitIn5Seconds"),
  LogProjectileSpawnsToConsole: policy("LogProjectileSpawnsToConsole"),

  EnableVehiclesAI: detection("SpawnVehicle"), EnableVehiclesAIv2: detection("SpawnVehicleAI"),
  AntiSpawnIsolatedVehicles: detection("AntiSpawnIsolatedVehicles"), EnableVehiclesBlackList: detection("VehicleBlacklist"),
  EnableObjectsBlackList: detection("ObjectBlacklist"), EnablePedsBlackList: detection("PedBlacklist"),
  BlackListedPeds: policy("BlackListedPeds"), BlackListedObjects: policy("BlackListedObjects"),
  BlackListedVehicles: policy("BlackListedVehicles"), EnableVehiclesWhiteList: detection("VehicleWhitelist"),
  WhiteListedVehicles: policy("WhiteListedVehicles"), DeleteVehicleOnDestroy: policy("DeleteVehicleOnDestroy"),
  AntiThrowVehicles: detection("AntiThrowVehicles"), EnableVehiclesLimiter: detection("VehicleLimiter"),
  AntiDeleteVehicles: retired("commented unattributable entityRemoved handler"),
  VehiclesLimitIn5Seconds: policy("VehiclesLimitIn5Seconds"), LogVehicleSpawnsToConsole: policy("LogVehicleSpawnsToConsole"),
  NoCarKill: policy("NoCarKill"), AntiTeleportInVehicle: detection("AntiTeleportInVehicle"),
  AntiSpeedModifier: retired("replaced by the owner-supplied AntiVehicleModifications sampler"),
  AntiHandlingModifier: retired("replaced by the owner-supplied AntiVehicleModifications sampler"),
  AntiVehicleDamagesModifier: retired("unused by WaveShield V4 runtime"),
  EnablePedsAI: detection("SpawnPed"), EnablePedsAIv2: detection("SpawnPedAI"),
  DisableNPCPopulation: policy("DisableNPCPopulation"), EnablePedsWhiteList: detection("PedWhitelist"),
  WhiteListedPeds: policy("WhiteListedPeds"), EnablePedsLimiter: detection("PedLimiter"),
  PedsLimitIn5Seconds: policy("PedsLimitIn5Seconds"), LogPedSpawnsToConsole: policy("LogPedSpawnsToConsole"),
  AntiVehiclePlateChanger: detection("AntiVehiclePlateChanger"), EnableObjectsAI: detection("SpawnObject"),
  EnableObjectsWhiteList: detection("ObjectWhitelist"), WhiteListedObjects: policy("WhiteListedObjects"),
  AntiPickupSpawn: detection("AntiPickupSpawn"), EnableObjectsLimiter: detection("ObjectLimiter"),
  ObjectsLimitIn5Seconds: policy("ObjectsLimitIn5Seconds"), LogObjectSpawnsToConsole: policy("LogObjectSpawnsToConsole"),

  EnableExplosionsAI: detection("SpawnExplosion"), EnableParticlesAI: detection("SpawnParticle"),
  EnableExplosionsBlackList: detection("ExplosionBlacklist"), BlackListedExplosions: policy("BlackListedExplosions"),
  DetectInvisibleExplosions: detection("InvisibleExplosion"), DetectInaudibleExplosions: detection("InaudibleExplosion"),
  EnableExplosionsLimiter: detection("ExplosionLimiter"), ExplosionsLimitIn5Seconds: policy("ExplosionsLimitIn5Seconds"),
  CancelAllExplosions: policy("CancelAllExplosions"), CancelAllFires: policy("CancelAllFires"),
  LogExplosionSpawnsToConsole: policy("LogExplosionSpawnsToConsole"), EnableParticlesWhiteList: detection("ParticleWhitelist"),
  WhiteListedParticles: policy("WhiteListedParticles"), DetectParticlesAttachedToEntity: detection("AttachedParticle"),
  MaxParticleScale: policy("MaxParticleScale"), LogParticleSpawnsToConsole: policy("LogParticleSpawnsToConsole"),

  BlockAllLuaModMenus: replaced("mandatory anti-tamper plus optional AntiLuaMenu"),
  AntiRequestControl: detection("AntiRequestControl"), AntiSoundExploits: detection("AntiSoundExploits"),
  AntiRagdollExploit: detection("AntiRagdollExploit"), AntiBombVehicles: detection("AntiBombVehicles"),
  DisableAimBot: retired("unused by WaveShield V4 runtime"),
  AntiUnisolatedInjection: replaced("mandatory native call-stack and coroutine validation"),
  IgnoredExecutionPatterns: replaced("mandatory anti-tamper does not accept policy-controlled bypass hashes"), AntiMagneto: detection("Magneto"),
  AntiAttachVehicles: detection("AntiAttachVehicles"), AntiSilentAim: detection("SilentAim"),

  EnableDiscordLogs: setting("EnableDiscordLogs"), ShowIpAddress: setting("ShowIpAddress"),
  MainWebhook: setting("MainWebhook"), EntitiesWebhook: setting("EntitiesWebhook"),
  ExplosionsWebhook: setting("ExplosionsWebhook"), WeaponsWebhook: setting("WeaponsWebhook"),
  UnbansWebhook: setting("UnbansWebhook"), ConnectionsWebhook: setting("ConnectionsWebhook"),
  ScreenshotsWebhook: replaced("Panel-owned evidence storage"),
  CommunityLogsWebhook: setting("CommunityLogsWebhook"), EnableBans: setting("EnableBans"),
  DisableBypassesForAdmins: retired("self-protection is never admin-bypassable or configurable"), EnableScreenShots: setting("EnableScreenShots"),
  EnableGameplayRecord: setting("EnableGameplayRecord"), BanDuration: setting("BanDuration"),
  BanIpAddress: setting("BanIpAddress"), BanMessage: setting("BanMessage"),
  LogBansToConsole: replaced("authenticated Wails command and ban logging"),
  LogUnbansToDiscord: setting("LogUnbansToDiscord"), LogConnectionsToDiscord: setting("LogConnectionsToDiscord"),
  LogConnectionsToConsole: setting("LogConnectionsToConsole"), LogOnConnect: setting("LogOnConnect"),
  LogOnDisconnect: setting("LogOnDisconnect"), MaxThreatScore: retired("replaced by exact per-detection evidence"),
  AntiVPN: setting("AntiVPN"), AntiXSSInjections: setting("AntiXSSInjections"),
  AntiConnectionDupe: setting("AntiConnectionDupe"), RequireDiscord: setting("RequireDiscord"),
  RequireAlphanumericName: setting("RequireAlphanumericName"), EnableAntiBackdoors: setting("EnableAntiBackdoors"),
  StopServerWhenDetected: setting("StopServerWhenDetected"), CommandPrefix: setting("CommandPrefix"),
  IgnoredScripts: setting("IgnoredScripts"),
});

export const LEGACY_SPECIAL_PATH_MATRIX = Object.freeze([
  { old: "Citizen.Bongs / Anti Vanity", status: "ported", target: "AntiVanity" },
  { old: "kekhack and poppedRuntime disconnect markers", status: "ported", target: "SuspiciousDropReason" },
  { old: "chat and 3dme crash payload", status: "ported", target: "ChatCrashPayload server chat boundary" },
  { old: "MTC static executor honeypot and Pastebin upload", status: "replaced", target: "dynamic carrier plus anti-tamper; no exfiltration" },
  { old: "auth.lua Caesar/XOR anti-crack", status: "replaced", target: "AES-GCM/HKDF transport and artifact integrity" },
  { old: "commented entityRemoved AntiDeleteVehicles", status: "retired", target: "no safe actor attribution" },
  { old: "requestPhoneExplosionEvent and WS phone path", status: "ported", target: "AntiBombVehicles with real event source" },
  { old: "ragdollRequestEvent and WS ragdoll path", status: "ported", target: "AntiRagdollExploit with real event source" },
  { old: "SetExclusiveDriver script entity state", status: "ported", target: "AntiRequestControl" },
  { old: "duplicate vehicle-enter hijack event", status: "ported", target: "AntiTeleportInVehicle" },
  { old: "derived PreBlackListedObjects cache", status: "replaced", target: "typed BlackListedObjects policy hashing" },
  { old: "ambient AI entityCreating short-circuit", status: "ported", target: "population types outside player/script ownership" },
  { old: "freecam LastCamEaseTime and LastTeleportedTimer grace", status: "ported", target: "installed-action ten-second grace" },
  { old: "commented E1 and E5 executor branches", status: "retired", target: "no report path" },
  { old: "lib:progressProps replicated crash payload", status: "ported", target: "StateBagCrashPayload without client self-DoS" },
  { old: "CEventShockingExplosion and CEventShockingFire vehicle cleanup", status: "ported", target: "DeleteVehicleOnDestroy" },
]);
